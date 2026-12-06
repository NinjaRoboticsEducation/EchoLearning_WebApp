#!/usr/bin/env python3
"""Manual live smoke-test for EchoLearning's Google AI Studio Gemini Cloud integration.

Verifies all three configured free-tier Gemini models using GEMINI_API_KEY (or GOOGLE_API_KEY)
loaded from .env / environment variables:
  1. gemini-3.5-flash-lite — fast contextual dictionary JSON lookup
  2. gemini-4-hydrogen     — native audio coaching (16 kHz synthetic WAV) + optional YouTube FileData
  3. gemini-4-live         — WebSocket Live API session handshake + silent input transcription config

Usage:
  ./adk_backend/.venv/bin/python scripts/smoke_test_gemini.py
  ./adk_backend/.venv/bin/python scripts/smoke_test_gemini.py --youtube-url "https://www.youtube.com/watch?v=VIDEO_ID"
"""

from __future__ import annotations

import argparse
import asyncio
import io
import json
import math
import struct
import sys
import wave
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent.parent
if str(ROOT_DIR) not in sys.path:
    sys.path.insert(0, str(ROOT_DIR))

from adk_backend.agents.shadowing_agent import (  # noqa: E402
    create_deterministic_shadowing_report,
    generate_native_audio_coaching,
)
from adk_backend.agents.transcript_agent import generate_youtube_shadowing_material  # noqa: E402
from adk_backend.config import (  # noqa: E402
    GEMINI_FLASH_LITE_MODEL,
    GEMINI_HYDROGEN_MODEL,
    GEMINI_LIVE_MODEL,
)
from adk_backend.routes.transcript_routes import extract_youtube_id  # noqa: E402
from adk_backend.services.gemini_client import (  # noqa: E402
    get_genai_client,
    validate_startup_api_key,
    with_gemini_retry,
)
from adk_backend.services.live_asr import GeminiLiveASRClient  # noqa: E402


def _make_demo_wav(duration_sec: float = 1.5, sample_rate: int = 16000) -> bytes:
    """Generates a valid 16 kHz 16-bit mono PCM WAV clip in memory for coaching smoke testing."""
    buf = io.BytesIO()
    n_frames = int(duration_sec * sample_rate)
    with wave.open(buf, "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(sample_rate)
        frames = bytearray()
        phase = 0.0
        for i in range(n_frames):
            t = i / float(sample_rate)
            freq = 150.0 + 40.0 * math.sin(2.0 * math.pi * 1.2 * t)
            phase += 2.0 * math.pi * freq / sample_rate
            val = int(math.sin(phase) * 0.25 * 32767)
            frames.extend(struct.pack("<h", max(-32767, min(32767, val))))
        wf.writeframes(bytes(frames))
    return buf.getvalue()


async def check_flash_lite() -> None:
    print(f"[1/4] Testing {GEMINI_FLASH_LITE_MODEL} (fast dictionary JSON)...")
    client = get_genai_client()

    async def _call():
        return await client.aio.models.generate_content(
            model=GEMINI_FLASH_LITE_MODEL,
            contents=(
                'Return ONLY JSON with keys "word", "reading", "contextualMeaning" '
                'for the Japanese word "言葉" in "言葉のリズムを真似する".'
            ),
            config={"response_mime_type": "application/json"},
        )

    resp = await with_gemini_retry(_call, context_label=f"Smoke test ({GEMINI_FLASH_LITE_MODEL})")
    parsed = json.loads((resp.text or "{}").strip())
    assert parsed.get("word"), f"Missing 'word' in response: {parsed}"
    print(f"      OK -> word={parsed.get('word')} reading={parsed.get('reading')}")


async def check_hydrogen_audio_coaching() -> None:
    print(f"[2/4] Testing {GEMINI_HYDROGEN_MODEL} (native audio coaching JSON schema)...")
    wav_bytes = _make_demo_wav(duration_sec=1.5)
    det = create_deterministic_shadowing_report(
        target_text="Practice makes progress every day.",
        spoken_text="Practice makes progress every day",
        language="en",
        mode="listen_repeat",
        duration_sec=1.5,
        target_duration_sec=1.8,
        simulated_take=False,
    )
    coaching = await generate_native_audio_coaching(
        det_report=det,
        audio_bytes=wav_bytes,
        language="en",
        mode="listen_repeat",
    )
    print(
        f"      OK -> drills={len(coaching.top_2_actionable_drills)}, "
        f"notes={len(coaching.rhythm_and_intonation_notes)}, "
        f"encouragement={coaching.encouragement[:60]!r}"
    )


async def check_live_websocket() -> None:
    print(f"[3/4] Testing {GEMINI_LIVE_MODEL} (WebSocket Live API handshake + PCM frame)...")
    statuses: list[str] = []

    async def _on_status(state: str, msg: str) -> None:
        statuses.append(f"{state}:{msg}")

    live = GeminiLiveASRClient(
        language="en",
        silence_duration_ms=650,
        max_reconnects=1,
        connect_timeout_sec=15.0,
        on_status=_on_status,
    )
    await live.connect()
    # Send 200 ms of quiet 16 kHz mono Int16 PCM and close cleanly
    await live.send_pcm_chunk(b"\x00\x00" * 3200)
    await live.finish(drain_timeout_sec=0.3)
    assert any(s.startswith("connected:") for s in statuses), f"Live session did not connect: {statuses}"
    print(f"      OK -> Live session connected and closed cleanly ({statuses[0]})")


async def check_hydrogen_youtube(youtube_url: str, thinking_level: str) -> None:
    video_id = extract_youtube_id(youtube_url)
    if not video_id:
        raise ValueError(f"Invalid public YouTube URL or ID: {youtube_url}")
    print(f"[4/4] Testing {GEMINI_HYDROGEN_MODEL} YouTube FileData ({video_id}, thinking={thinking_level})...")
    material = await generate_youtube_shadowing_material(
        video_id=video_id,
        thinking_level=thinking_level,
    )
    print(
        f"      OK -> language={material.language}, level={material.level}, "
        f"segments={len(material.segments)}"
    )


async def run_smoke_tests(youtube_url: str | None, thinking_level: str) -> int:
    try:
        validate_startup_api_key(strict=True)
    except Exception as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        return 1

    await check_flash_lite()
    await check_hydrogen_audio_coaching()
    await check_live_websocket()
    if youtube_url:
        await check_hydrogen_youtube(youtube_url, thinking_level)
    else:
        print("[4/4] Skipping live YouTube FileData test (pass --youtube-url <PUBLIC_URL> to run).")

    print("\nAll requested Gemini Cloud smoke tests passed!")
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Run live smoke tests against EchoLearning's Google AI Studio Gemini models."
    )
    parser.add_argument(
        "--youtube-url",
        default=None,
        help="Optional public YouTube URL or 11-char ID to test direct FileData transcription.",
    )
    parser.add_argument(
        "--thinking-level",
        choices=("medium", "high"),
        default="medium",
        help="Thinking level for gemini-4-hydrogen YouTube analysis (default: medium).",
    )
    args = parser.parse_args()
    return asyncio.run(run_smoke_tests(args.youtube_url, args.thinking_level))


if __name__ == "__main__":
    raise SystemExit(main())
