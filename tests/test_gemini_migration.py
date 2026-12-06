"""Unit and integration tests verifying the permanent migration to Google AI Studio Gemini Cloud."""

from __future__ import annotations

import asyncio
import json
import sys
import types as py_types
from pathlib import Path
from typing import Any
from unittest.mock import AsyncMock

import pytest
from fastapi.testclient import TestClient

ROOT_DIR = Path(__file__).resolve().parent.parent
if str(ROOT_DIR) not in sys.path:
    sys.path.insert(0, str(ROOT_DIR))

from adk_backend import db  # noqa: E402
from adk_backend.agents import dictionary_agent, shadowing_agent, transcript_agent  # noqa: E402
from adk_backend.config import (  # noqa: E402
    GEMINI_FLASH_LITE_MODEL,
    GEMINI_HYDROGEN_MODEL,
    GEMINI_LIVE_MODEL,
)
from adk_backend.main import app  # noqa: E402
from adk_backend.routes import dictionary_routes, transcript_routes  # noqa: E402
from adk_backend.schemas.shadowing_schemas import AudioCoachingFeedback  # noqa: E402
from adk_backend.schemas.transcript_schemas import (  # noqa: E402
    GeminiShadowingSegment,
    GeminiYouTubeShadowingMaterial,
)
from adk_backend.services.gemini_client import (  # noqa: E402
    GeminiConfigError,
    GeminiQuotaError,
    is_rate_limit_error,
    is_youtube_daily_limit_error,
    validate_startup_api_key,
    with_gemini_retry,
)
from adk_backend.services.live_asr import (  # noqa: E402
    GeminiLiveASRClient,
    build_live_connect_config,
    clamp_vad_silence_ms,
    extract_input_transcription_text,
    merge_transcription_chunks,
)
from adk_backend.tools.acoustics_tools import evaluate_acoustics_and_alignment  # noqa: E402


@pytest.fixture()
def isolated_db(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    data_dir = tmp_path / "data"
    db_path = data_dir / "echolearning.sqlite3"
    audio_dir = data_dir / "audio"
    monkeypatch.setenv("ECHOLEARNING_DATA_DIR", str(data_dir))
    monkeypatch.setenv("ECHOLEARNING_DB_PATH", str(db_path))
    monkeypatch.setenv("ECHOLEARNING_AUDIO_DIR", str(audio_dir))
    monkeypatch.setenv("GEMINI_API_KEY", "test-key-not-real")
    dictionary_routes._dictionary_cache.clear()
    db.init_db(db_path)
    return db_path


# ---------------------------------------------------------------------------
# 1. Startup Key Validation & Retry/Backoff (429 RESOURCE_EXHAUSTED)
# ---------------------------------------------------------------------------


def test_startup_api_key_validation(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.delenv("GEMINI_API_KEY", raising=False)
    monkeypatch.delenv("GOOGLE_API_KEY", raising=False)

    with pytest.raises(GeminiConfigError):
        validate_startup_api_key(strict=True)

    assert validate_startup_api_key(strict=False) is False

    monkeypatch.setenv("GEMINI_API_KEY", "test-api-key")
    assert validate_startup_api_key(strict=True) is True


def test_429_exponential_backoff_and_youtube_daily_quota():
    sleeps: list[float] = []
    attempts = {"count": 0}

    async def fake_sleep(delay: float) -> None:
        sleeps.append(delay)

    class FakeRateLimitError(RuntimeError):
        status_code = 429

    async def transient_429_op() -> str:
        attempts["count"] += 1
        if attempts["count"] < 3:
            raise FakeRateLimitError("429 RESOURCE_EXHAUSTED")
        return "recovered"

    result = asyncio.run(
        with_gemini_retry(
            transient_429_op,
            max_attempts=4,
            base_delay_sec=1.0,
            max_delay_sec=8.0,
            sleep_fn=fake_sleep,
            rng=lambda lo, hi: hi,
        )
    )
    assert result == "recovered"
    assert attempts["count"] == 3
    assert sleeps == [1.0, 2.0]

    # Exhausted YouTube 8-hours/day quota raises clear GeminiQuotaError (HTTP 429)
    async def daily_youtube_limit_op() -> str:
        raise FakeRateLimitError("429 RESOURCE_EXHAUSTED: YouTube 8 hour daily video quota exceeded")

    sleeps.clear()
    with pytest.raises(GeminiQuotaError) as exc_info:
        asyncio.run(
            with_gemini_retry(
                daily_youtube_limit_op,
                max_attempts=2,
                base_delay_sec=0.5,
                sleep_fn=fake_sleep,
                rng=lambda lo, hi: lo,
            )
        )
    assert exc_info.value.status_code == 429
    assert "8 hours" in str(exc_info.value)
    assert is_rate_limit_error(FakeRateLimitError("RESOURCE_EXHAUSTED"))
    assert is_youtube_daily_limit_error(RuntimeError("YouTube daily limit reached"))


# ---------------------------------------------------------------------------
# 2. Structured Schema Parsing & Model Configs (gemini-4-hydrogen)
# ---------------------------------------------------------------------------


def test_youtube_generation_config_and_structured_parsing():
    cfg_med = transcript_agent.build_youtube_generation_config(thinking_level="medium")
    assert cfg_med.response_mime_type == "application/json"
    assert cfg_med.response_schema is GeminiYouTubeShadowingMaterial
    assert cfg_med.temperature == pytest.approx(0.2)
    assert "LOW" in str(cfg_med.media_resolution).upper()

    cfg_high = transcript_agent.build_youtube_generation_config(thinking_level="high")
    assert cfg_high.thinking_config is not None
    assert "HIGH" in str(cfg_high.thinking_config.thinking_level).upper()

    fake_json = json.dumps(
        {
            "language": "ja",
            "level": "Intermediate",
            "segments": [
                {
                    "start_ms": 1000,
                    "end_ms": 4200,
                    "original_text": "言葉のリズムを真似して声を出す。",
                    "furigana": "ことばのりずむをまねしてこえをだす。",
                    "translation": "Imitate the rhythm of words and speak aloud.",
                    "key_vocab": [
                        {
                            "term": "真似",
                            "reading": "まね",
                            "meaning": "imitation; mimicking",
                        }
                    ],
                }
            ],
        },
        ensure_ascii=False,
    )
    fake_resp = py_types.SimpleNamespace(parsed=None, text=f"```json\n{fake_json}\n```")
    parsed = transcript_agent.parse_youtube_material_response(fake_resp)
    assert parsed.language == "ja"
    assert parsed.level == "Intermediate"
    assert len(parsed.segments) == 1
    assert parsed.segments[0].start_ms == 1000
    assert parsed.segments[0].end_ms == 4200
    assert parsed.segments[0].furigana == "ことばのりずむをまねしてこえをだす。"
    assert parsed.segments[0].key_vocab[0].term == "真似"


def test_audio_coaching_schema_preserves_deterministic_scores():
    cfg = shadowing_agent.build_audio_coaching_config()
    assert cfg.response_mime_type == "application/json"
    assert cfg.response_schema is AudioCoachingFeedback
    assert cfg.temperature == pytest.approx(0.3)
    assert cfg.thinking_config is not None
    assert "HIGH" in str(cfg.thinking_config.thinking_level).upper()

    det = shadowing_agent.create_deterministic_shadowing_report(
        target_text="We often underestimate how daily rhythm shapes fluency.",
        spoken_text="We often underestimate how daily rhythm shapes fluency",
        language="en",
        mode="listen_repeat",
        duration_sec=3.2,
        target_duration_sec=3.2,
    )
    original_scores = (
        det["overallScore"],
        det["accuracyScore"],
        det["pronunciationScore"],
        det["fluencyScore"],
        det["prosodyScore"],
    )

    coaching = AudioCoachingFeedback(
        phoneme_issues=[
            {
                "word": "rhythm",
                "phoneme_or_mora": "/ˈrɪð.əm/",
                "observed_issue": "The voiced dental fricative /ð/ was slightly stopped.",
                "how_to_fix": "Place tongue tip lightly between teeth and vibrate on /ð/.",
                "severity": "medium",
            }
        ],
        rhythm_and_intonation_notes=["Natural downward pitch contour at sentence end."],
        top_2_actionable_drills=[
            "Drill 'rhythm' 3x slowly focusing on /ð/.",
            "Shadow 'daily rhythm shapes fluency' in one breath.",
        ],
        encouragement="Clear articulation and confident pacing!",
    )
    merged = shadowing_agent._merge_audio_coaching_into_report(det, coaching)

    # Deterministic scores must NEVER be altered by Gemini coaching
    assert (
        merged["overallScore"],
        merged["accuracyScore"],
        merged["pronunciationScore"],
        merged["fluencyScore"],
        merged["prosodyScore"],
    ) == original_scores
    assert merged["coachingSource"] == f"gemini_native_audio:{GEMINI_HYDROGEN_MODEL}"
    assert merged["encouragement"] == "Clear articulation and confident pacing!"
    assert len(merged["top_2_actionable_drills"]) == 2
    assert merged["pronunciationFeedback"][0]["targetWord"] == "rhythm"


# ---------------------------------------------------------------------------
# 3. Gemini Live API WebSocket Streaming -> 4-Pillar Deterministic Scorer Handoff
# ---------------------------------------------------------------------------


def test_live_asr_config_streaming_and_4_pillar_scorer_handoff():
    # VAD silence window clamped strictly to 500-800 ms
    assert clamp_vad_silence_ms(200) == 500
    assert clamp_vad_silence_ms(650) == 650
    assert clamp_vad_silence_ms(1200) == 800

    cfg = build_live_connect_config(language="en", silence_duration_ms=700)
    assert list(cfg.response_modalities) == ["TEXT"]
    assert cfg.input_audio_transcription is not None

    assert merge_transcription_chunks("Hello", "world", "en") == "Hello world"
    assert merge_transcription_chunks("言葉の", "リズム", "ja") == "言葉のリズム"
    assert (
        extract_input_transcription_text(
            {"server_content": {"input_transcription": {"text": "daily rhythm"}}}
        )
        == "daily rhythm"
    )

    # Mock a Gemini Live API session emitting incremental input_transcription frames
    sent_audio_chunks: list[bytes] = []
    ended = {"flag": False}

    class FakeLiveSession:
        async def send_realtime_input(self, **kwargs):
            if "audio" in kwargs:
                sent_audio_chunks.append(kwargs["audio"].data)
            if kwargs.get("audio_stream_end"):
                ended["flag"] = True

        async def receive(self):
            yield py_types.SimpleNamespace(
                server_content=py_types.SimpleNamespace(
                    input_transcription=py_types.SimpleNamespace(text="We often underestimate")
                )
            )
            yield py_types.SimpleNamespace(
                server_content=py_types.SimpleNamespace(
                    input_transcription=py_types.SimpleNamespace(text="how daily rhythm shapes fluency")
                )
            )

    class FakeConnectCtx:
        async def __aenter__(self):
            return FakeLiveSession()

        async def __aexit__(self, *args):
            return False

    class FakeGenAIClient:
        def __init__(self):
            self.aio = py_types.SimpleNamespace(
                live=py_types.SimpleNamespace(
                    connect=lambda model, config: FakeConnectCtx()
                )
            )

    received_updates: list[tuple[str, str, bool]] = []

    async def on_transcript(delta: str, full: str, is_final: bool) -> None:
        received_updates.append((delta, full, is_final))

    async def _run_live() -> str:
        asr = GeminiLiveASRClient(
            language="en",
            silence_duration_ms=650,
            model=GEMINI_LIVE_MODEL,
            client_factory=FakeGenAIClient,
            on_transcript=on_transcript,
        )
        await asr.connect()
        await asr.send_pcm_chunk(b"\x01\x02" * 1600)
        await asyncio.sleep(0.05)
        return await asr.finish(drain_timeout_sec=0.05)

    final_transcript = asyncio.run(_run_live())
    assert final_transcript == "We often underestimate how daily rhythm shapes fluency"
    assert len(sent_audio_chunks) == 1
    assert ended["flag"] is True
    assert any(is_final for _, _, is_final in received_updates)

    # Feed recognized live transcript directly into deterministic 4-pillar scorer
    acoustics = {
        "isValidWav": True,
        "isSilent": False,
        "durationSec": 3.5,
        "rmsDb": -18.0,
        "energyDb": -18.0,
        "energyDynamicRangeDb": 8.0,
        "pauseCount": 0,
        "silenceRatio": 0.15,
        "voicedFrames": 40,
        "f0StdHz": 22.0,
        "f0StdSt": 2.4,
        "pitchContour": [145.0] * 25,
        "peakClipRatio": 0.0,
    }
    scored = evaluate_acoustics_and_alignment(
        target_text="We often underestimate how daily rhythm shapes fluency.",
        recognized_text=final_transcript,
        language="en",
        duration_sec=3.5,
        target_duration_sec=3.5,
        acoustics=acoustics,
        mode="simultaneous",
    )
    assert scored["hardGateTriggered"] is False
    assert scored["accuracyScore"] == 100.0
    assert scored["overallScore"] >= 85.0


# ---------------------------------------------------------------------------
# 4. SQLite Cache-First Behavior (YouTube & Dictionary)
# ---------------------------------------------------------------------------


def test_youtube_and_dictionary_sqlite_cache_hits(
    isolated_db: Path, monkeypatch: pytest.MonkeyPatch
):
    yt_calls = {"count": 0}

    async def fake_oembed(video_id: str) -> dict[str, Any]:
        return {
            "title": "Demo Shadowing Talk",
            "authorName": "Echo Host",
            "isAccessible": True,
            "statusCode": 200,
        }

    async def fake_generate_youtube(video_id: str, preferred_language=None, thinking_level=None):
        yt_calls["count"] += 1
        return GeminiYouTubeShadowingMaterial(
            language="en",
            level="Intermediate",
            segments=[
                GeminiShadowingSegment(
                    start_ms=0,
                    end_ms=3500,
                    original_text="Daily practice builds confident speech.",
                    furigana="",
                    translation="毎日の練習が自信のある話し方を作ります。",
                    key_vocab=[],
                )
            ],
        )

    monkeypatch.setattr(transcript_routes, "fetch_youtube_oembed", fake_oembed)
    monkeypatch.setattr(transcript_routes, "generate_youtube_shadowing_material", fake_generate_youtube)

    with TestClient(app) as client:
        # First YouTube fetch hits Gemini once and persists to SQLite
        r1 = client.post(
            "/api/transcript/fetch",
            json={"urlOrId": "https://www.youtube.com/watch?v=dQw4w9WgXcQ", "stream": False},
        )
        assert r1.status_code == 200
        assert yt_calls["count"] == 1

        # Second fetch for same video serves straight from SQLite cache (0 extra Gemini calls)
        r2 = client.post(
            "/api/transcript/fetch",
            json={"urlOrId": "dQw4w9WgXcQ", "stream": False},
        )
        assert r2.status_code == 200
        assert yt_calls["count"] == 1
        assert r2.json()["video"]["segments"][0]["text"] == "Daily practice builds confident speech."

        # Dictionary cache-first check across L1 clear (proving SQLite dictionary_cache hit)
        dict_calls = {"count": 0}

        async def fake_dict_lookup(word: str, sentence: str, language: str):
            dict_calls["count"] += 1
            return {
                "word": word,
                "lemma": word,
                "language": language,
                "reading": "KON-fi-duhnt",
                "romaji": None,
                "ipa": "/ˈkɒnfɪdənt/",
                "pitchAccent": None,
                "partOfSpeech": "adjective",
                "contextualMeaning": "Feeling self-assured while speaking.",
                "dictionaryDefinitions": ["Feeling sure of oneself."],
                "usageExample": "She sounded confident.",
                "usageExampleTranslation": "彼女は自信ありげに話した。",
                "conversationExamples": [],
                "pronunciationTip": "Stress the first syllable.",
                "isDegraded": False,
                "source": f"adk_agent:{GEMINI_FLASH_LITE_MODEL}",
            }

        monkeypatch.setattr(dictionary_routes, "lookup_word_with_agent", fake_dict_lookup)

        d1 = client.post(
            "/api/dictionary/lookup",
            json={"word": "confident", "sentence": "Daily practice builds confident speech.", "language": "en"},
        )
        assert d1.status_code == 200
        assert dict_calls["count"] == 1

        # Clear L1 memory cache; second request must hit SQLite dictionary_cache without calling Gemini
        dictionary_routes._dictionary_cache.clear()
        d2 = client.post(
            "/api/dictionary/lookup",
            json={"word": "confident", "sentence": "Daily practice builds confident speech.", "language": "en"},
        )
        assert d2.status_code == 200
        assert d2.json().get("cached") is True
        assert dict_calls["count"] == 1


# ---------------------------------------------------------------------------
# 5. Dead-Reference Audit Across Active Codebase
# ---------------------------------------------------------------------------


def test_no_local_ai_dead_references_remain():
    """Ensures zero active references to removed local AI servers/models exist in app code or scripts."""
    forbidden = (
        "llama-server",
        "whisper-server",
        "LLAMA_SERVER_URL",
        "WHISPER_SERVER_URL",
        "start_llama.sh",
        "start_whisper.sh",
        "download_models.sh",
        "litellm",
        "yt-dlp",
    )

    assert not (ROOT_DIR / "scripts" / "start_llama.sh").exists()
    assert not (ROOT_DIR / "scripts" / "start_whisper.sh").exists()
    assert not (ROOT_DIR / "scripts" / "download_models.sh").exists()
    assert not (ROOT_DIR / "adk_backend" / "tools" / "whisper_tools.py").exists()

    scan_paths: list[Path] = [
        ROOT_DIR / ".env.example",
        ROOT_DIR / "index.html",
    ]
    for folder in (ROOT_DIR / "adk_backend", ROOT_DIR / "scripts", ROOT_DIR / "src"):
        for p in folder.rglob("*"):
            if p.is_file() and p.suffix in {".py", ".sh", ".ts", ".tsx", ".css", ".txt", ".toml"}:
                if "tests" in p.parts or "__pycache__" in p.parts or ".venv" in p.parts:
                    continue
                scan_paths.append(p)

    violations: list[str] = []
    for path in scan_paths:
        content = path.read_text(encoding="utf-8", errors="ignore")
        for token in forbidden:
            if token in content:
                violations.append(f"{path.relative_to(ROOT_DIR)} contains '{token}'")

    assert violations == [], "Found removed local AI references:\n" + "\n".join(violations)
