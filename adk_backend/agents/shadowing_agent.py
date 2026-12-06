"""Hybrid Shadowing Coach: 100% deterministic 4-pillar acoustics scoring + gemini-4-hydrogen native audio coaching."""

from __future__ import annotations

import asyncio
import json
import logging
import re
from typing import Any

from google.adk.agents import LlmAgent
from pydantic import BaseModel, Field

from ..config import GEMINI_HYDROGEN_MODEL, is_gemini_configured
from ..schemas.shadowing_schemas import (
    AudioCoachingFeedback,
    AudioPhonemeIssue,
    PhonemeFeedbackItem,
)
from ..services.gemini_client import (
    GeminiApiError,
    GeminiConfigError,
    GeminiQuotaError,
    get_genai_client,
    with_gemini_retry,
)
from ..tools.acoustics_tools import (
    evaluate_acoustics_and_alignment,
    transcribe_and_analyze_audio,
)
from . import get_hydrogen_model
from .runner import execute_adk_agent_json

logger = logging.getLogger(__name__)


class CoachingFeedbackOutput(BaseModel):
    """Schema for text-only fallback coaching when no raw audio bytes are available."""

    scoreExplanation: str = ""
    feedback: str = ""
    pronunciationFeedback: list[PhonemeFeedbackItem] = Field(default_factory=list)
    intonationTips: list[str] = Field(default_factory=list)
    improvementSuggestions: list[str] = Field(default_factory=list)
    actionableImprovements: list[str] = Field(default_factory=list)
    recommendedRetryText: str | None = None


ShadowingCoachingNotes = CoachingFeedbackOutput


SHADOWING_AGENT_INSTRUCTION = """You are an expert English and Japanese speech, phonetics, and shadowing coach.
You will receive deterministic acoustic measurements, speech rate, F0 pitch variation (in Hz and Semitones),
and Top 2-3 priority word-level alignment targets that have ALREADY been computed from the learner's recording.

Your ONLY job is to generate concise, encouraging, actionable qualitative coaching grounded in those exact facts.
NEVER alter numeric scores or invent transcript text.
Respond ONLY with a single JSON object matching the requested schema.
"""


def create_shadowing_agent() -> LlmAgent:
    """Creates the ADK 2.x ShadowingAgent backed by gemini-4-hydrogen."""
    return LlmAgent(
        name="shadowing_agent",
        model=get_hydrogen_model(),
        instruction=SHADOWING_AGENT_INSTRUCTION,
        tools=[transcribe_and_analyze_audio],
    )


def create_coaching_agent() -> LlmAgent:
    """Creates a tool-free ADK 2.x LlmAgent backed by gemini-4-hydrogen for text-only coaching fallback."""
    return LlmAgent(
        name="shadowing_coaching_agent",
        model=get_hydrogen_model(),
        instruction=SHADOWING_AGENT_INSTRUCTION,
        tools=[],
    )


def build_audio_coaching_config(*, include_temperature: bool = True) -> Any:
    """Builds GenerateContentConfig for gemini-4-hydrogen native audio coaching.

    Settings:
    - thinking_level="high" (deep phonetic, mora/pitch-accent, vowel reduction, and rhythm analysis)
    - temperature=0.3 (balanced, grounded, encouraging coaching tone; omitted if API rejects)
    - response_mime_type="application/json" + response_schema=AudioCoachingFeedback
    """
    from google.genai import types

    cfg_kwargs: dict[str, Any] = {
        "response_mime_type": "application/json",
        "response_schema": AudioCoachingFeedback,
    }
    if include_temperature:
        cfg_kwargs["temperature"] = 0.3

    thinking_cfg_cls = getattr(types, "ThinkingConfig", None)
    if thinking_cfg_cls is not None:
        thinking_level_enum = getattr(types, "ThinkingLevel", None)
        level_val: Any = "HIGH"
        if thinking_level_enum is not None and hasattr(thinking_level_enum, "HIGH"):
            level_val = thinking_level_enum.HIGH
        try:
            cfg_kwargs["thinking_config"] = thinking_cfg_cls(thinking_level=level_val)
        except Exception:
            try:
                cfg_kwargs["thinking_config"] = thinking_cfg_cls(thinking_level="high")
            except Exception:
                pass

    return types.GenerateContentConfig(**cfg_kwargs)


def parse_audio_coaching_response(response: Any) -> AudioCoachingFeedback:
    """Parses and validates a Gemini structured JSON response into AudioCoachingFeedback."""
    parsed = getattr(response, "parsed", None)
    if isinstance(parsed, AudioCoachingFeedback):
        return parsed
    if isinstance(parsed, dict):
        return AudioCoachingFeedback.model_validate(parsed)

    raw_text = (getattr(response, "text", None) or "").strip()
    if not raw_text:
        raise GeminiApiError("Gemini returned empty native audio coaching feedback.", status_code=502)

    cleaned = raw_text
    if cleaned.startswith("```"):
        cleaned = re.sub(r"^```(?:json)?\s*", "", cleaned)
        cleaned = re.sub(r"\s*```$", "", cleaned)

    try:
        data = json.loads(cleaned)
    except json.JSONDecodeError as exc:
        match = re.search(r"\{[\s\S]*\}", cleaned)
        if not match:
            raise GeminiApiError(f"Invalid JSON in audio coaching response: {exc}", status_code=502) from exc
        data = json.loads(match.group(0))

    return AudioCoachingFeedback.model_validate(data)


def _build_phrase_chunk(target_text: str, target_word: str, language: str, token_index: int | None = None) -> str:
    """Extracts a compact 2-3 word local phrase chunk around target_word for 1-1-1 Phrase-Build."""
    if not target_text:
        return target_word
    if language == "ja":
        idx = target_text.find(target_word)
        if idx >= 0:
            start = max(0, idx - 3)
            end = min(len(target_text), idx + len(target_word) + 3)
            return target_text[start:end].strip()
        return target_word
    words = target_text.split()
    if not words:
        return target_word
    pos = token_index if (token_index is not None and 0 <= token_index < len(words)) else None
    if pos is None:
        lower_w = target_word.lower()
        for i, w in enumerate(words):
            if lower_w in w.lower():
                pos = i
                break
    if pos is None:
        return target_word
    lo = max(0, pos - 1)
    hi = min(len(words), pos + 2)
    return " ".join(words[lo:hi])


def _select_priority_errors(det_report: dict[str, Any], limit: int = 3) -> list[dict[str, Any]]:
    """Selects Top 2-3 priority omitted/substituted errors, excluding stt_uncertain and self_repair."""
    priority_tokens = det_report.get("priorityTokens") or []
    ranked = [
        t for t in priority_tokens
        if t.get("status") in ("omitted", "substituted")
    ]
    if ranked:
        return ranked[:limit]
    return [
        w for w in (det_report.get("wordDiff") or [])
        if w.get("status") in ("omitted", "substituted")
    ][:limit]


def _build_recommended_retry_chunk(
    target_text: str,
    language: str,
    priority_errors: list[dict[str, Any]],
) -> str:
    """Returns a compact 2-3 word local phrase chunk around the top priority error word."""
    if priority_errors:
        top = priority_errors[0]
        top_word = str(top.get("expectedWord") or top.get("word") or "").strip()
        if top_word:
            chunk = _build_phrase_chunk(target_text, top_word, language, top.get("index"))
            if chunk:
                max_len = 32 if language == "ja" else 72
                return chunk[:max_len].strip()
    cleaned = (target_text or "").strip()
    if not cleaned:
        return ""
    if language == "ja":
        for sep in ("。", "！", "？", "、", "\n"):
            idx = cleaned.find(sep)
            if 0 < idx <= 24:
                return cleaned[: idx + 1].strip()
        return (cleaned[:24].strip() + "…") if len(cleaned) > 24 else cleaned
    words = cleaned.split()
    if len(words) <= 6 and len(cleaned) <= 72:
        return cleaned
    return " ".join(words[:6])[:72].rstrip() + "…"


def _build_deterministic_coaching(det_report: dict[str, Any], language: str) -> dict[str, Any]:
    """Builds deterministic qualitative coaching baseline and AudioCoachingFeedback fallback."""
    overall = det_report["overallScore"]
    accuracy = det_report["accuracyScore"]
    fluency = det_report["fluencyScore"]
    prosody = det_report["prosodyScore"]
    f0_std = float(det_report.get("f0StdHz", 0.0))
    f0_std_st = float(det_report.get("f0StdSt", 0.0))
    pause_count = int(det_report.get("pauseCount", 0))
    unplanned_pauses = int(det_report.get("unplannedPauseCount", pause_count))
    is_clipped = bool(det_report.get("isClipped", False))
    rate_val = det_report["speechRateValue"]
    target_rate = det_report["targetRateValue"]
    target_text = str(det_report.get("targetText") or "")
    unit = "Moras/min" if language == "ja" else "WPM"

    priority_errors = _select_priority_errors(det_report, limit=3)
    feedback_items: list[dict[str, Any]] = []
    phoneme_issues: list[dict[str, Any]] = []
    for item in priority_errors:
        target_w = item.get("expectedWord") or item.get("word", "")
        chunk = _build_phrase_chunk(target_text, target_w, language, item.get("index"))
        severity = "high" if item.get("isContentWord", True) and item.get("flCategory") else "medium"
        observed = item.get("explanation") or f"Discrepancy on '{target_w}'."
        fix = (
            f"1-1-1 Phrase-Build drill: say '{target_w}' 1x clearly, "
            f"then the chunk '{chunk}' 1x, then the full sentence 1x."
        )
        feedback_items.append(
            {
                "targetWord": target_w,
                "readingOrIpa": item.get("reading") or "",
                "category": "Articulation & Lexical Accuracy",
                "observedIssue": observed,
                "actionableTip": fix,
                "severity": severity,
            }
        )
        phoneme_issues.append(
            {
                "word": target_w,
                "phoneme_or_mora": item.get("reading") or "",
                "observed_issue": observed,
                "how_to_fix": fix,
                "severity": severity,
            }
        )

    uncertain_items = [
        w for w in (det_report.get("wordDiff") or [])
        if w.get("status") == "stt_uncertain"
    ]

    intonation_tips: list[str] = []
    if f0_std_st > 0.0 and f0_std_st < 0.85:
        intonation_tips.append(
            f"Pitch range was narrow ({f0_std_st:.2f} ST / {f0_std:.1f} Hz); exaggerate stressed syllables and phrase-final pitch drops."
        )
    elif f0_std_st == 0.0 and f0_std > 0.0 and f0_std < 8.0:
        intonation_tips.append(
            f"Pitch variation was narrow (F0 std {f0_std:.1f} Hz); exaggerate stressed syllables and pitch drops."
        )
    else:
        intonation_tips.append(
            "Match the speaker's phrase-final rise/fall contour and stressed vowel peaks."
        )

    if unplanned_pauses >= 2:
        intonation_tips.append(
            f"Detected {unplanned_pauses} unplanned mid-clause pauses (>=250ms); aim to link words smoothly across each clause."
        )
    if is_clipped:
        intonation_tips.append(
            "Microphone clipping was detected; lower input gain or step back 15-25 cm for cleaner clarity."
        )

    improvements: list[str] = []
    if feedback_items:
        focus_words = ", ".join(f"'{it['targetWord']}'" for it in feedback_items[:2])
        improvements.append(
            f"Use the 1-1-1 Phrase-Build drill on {focus_words}: 1x isolated word, 1x local phrase chunk, 1x full sentence."
        )
    elif accuracy < 80.0:
        improvements.append("Review omitted or substituted words using 1-1-1 Phrase-Build before your next take.")
    if uncertain_items and not feedback_items:
        unc_w = uncertain_items[0].get("expectedWord") or uncertain_items[0].get("word", "")
        improvements.append(
            f"The speech recognizer may have misheard '{unc_w}'; try articulating that chunk slightly more crisply."
        )
    if fluency < 75.0:
        improvements.append("Reduce unplanned mid-clause hesitations by shadowing one short clause at a time.")
    if prosody < 75.0:
        improvements.append("Listen with headphones and mirror the speaker's pitch contour and rhythm.")
    if not improvements:
        improvements.append("Maintain this clear articulation while increasing shadowing speed slightly.")

    explanation = (
        f"Measured {overall:.1f}% overall: {accuracy:.1f}% accuracy, {fluency:.1f}% fluency, "
        f"{det_report['pronunciationScore']:.1f}% pronunciation, {prosody:.1f}% prosody. "
        f"Speech rate was {rate_val:.1f} {unit} (target {target_rate:.1f} {unit})."
    )
    encouragement = (
        "Strong shadowing take! Keep refining rhythm and phrase-final pitch contours."
        if overall >= 80.0
        else "Solid effort—focus on the top two drills below and try another take right away."
    )

    recommended_chunk = _build_recommended_retry_chunk(target_text, language, priority_errors)
    top_2_drills = improvements[:2]
    audio_coaching = {
        "phoneme_issues": phoneme_issues,
        "rhythm_and_intonation_notes": intonation_tips,
        "top_2_actionable_drills": top_2_drills,
        "encouragement": encouragement,
    }

    return {
        "scoreExplanation": explanation,
        "feedback": explanation,
        "pronunciationFeedback": feedback_items,
        "intonationTips": intonation_tips,
        "improvementSuggestions": improvements,
        "actionableImprovements": improvements,
        "recommendedRetryText": recommended_chunk,
        "audioCoaching": audio_coaching,
        "phoneme_issues": phoneme_issues,
        "rhythm_and_intonation_notes": intonation_tips,
        "top_2_actionable_drills": top_2_drills,
        "encouragement": encouragement,
    }


def create_deterministic_shadowing_report(
    target_text: str,
    spoken_text: str,
    language: str,
    mode: str,
    duration_sec: float,
    target_duration_sec: float,
    acoustics: dict[str, Any] | None = None,
    asr_info: dict[str, Any] | None = None,
    ref_comparison: dict[str, Any] | None = None,
    simulated_take: bool = False,
) -> dict[str, Any]:
    """Generates a deterministic, hard-gated 4-pillar assessment report with acoustic & alignment evidence."""
    eff_acoustics = acoustics or {
        "isSilent": not bool((spoken_text or "").strip()),
        "isValidWav": True,
        "durationSec": duration_sec,
        "rmsDb": -18.0 if (spoken_text or "").strip() else -90.0,
        "energyDb": -18.0 if (spoken_text or "").strip() else -90.0,
        "energyDynamicRangeDb": 8.0,
        "pauseCount": 0,
        "silenceRatio": 0.15 if (spoken_text or "").strip() else 1.0,
        "voicedFrames": 25 if (spoken_text or "").strip() else 0,
        "f0StdHz": 18.0 if (spoken_text or "").strip() else 0.0,
        "f0StdSt": 2.4 if (spoken_text or "").strip() else 0.0,
        "pitchContour": [],
    }

    det = evaluate_acoustics_and_alignment(
        target_text=target_text,
        recognized_text=spoken_text,
        language=language,
        duration_sec=duration_sec,
        target_duration_sec=target_duration_sec,
        acoustics=eff_acoustics,
        asr_info=asr_info,
        ref_comparison=ref_comparison,
        simulated_take=simulated_take,
        mode=mode,
    )
    det["mode"] = mode
    det["language"] = language

    if not det.get("hardGateTriggered"):
        coaching = _build_deterministic_coaching(det, language)
        det.update(coaching)

    return det


async def generate_native_audio_coaching(
    det_report: dict[str, Any],
    audio_bytes: bytes,
    language: str,
    mode: str,
    *,
    mime_type: str = "audio/wav",
    client: Any | None = None,
) -> AudioCoachingFeedback:
    """Sends the learner's actual recorded audio clip directly to gemini-4-hydrogen for native audio coaching.

    Always leaves all 4 numeric deterministic scores untouched; returns structured AudioCoachingFeedback.
    """
    from google.genai import types

    lang_focus = (
        "Japanese mora timing (long vowels, geminate っ, moraic ん), Tokyo pitch accent downsteps, and devoiced vowels."
        if language == "ja"
        else "English phoneme clarity (r/l, th, consonant clusters, final stops), vowel reduction/schwa, stress timing, and linking."
    )

    mismatched_words = _select_priority_errors(det_report, limit=3)
    evidence_payload = {
        "language": language,
        "mode": mode,
        "targetScript": str(det_report.get("targetText") or "")[:400],
        "recognizedTranscript": str(det_report.get("recognizedText") or "")[:400],
        "deterministic4PillarScores": {
            "overallScore": det_report["overallScore"],
            "accuracyScore": det_report["accuracyScore"],
            "pronunciationScore": det_report["pronunciationScore"],
            "fluencyScore": det_report["fluencyScore"],
            "prosodyScore": det_report["prosodyScore"],
        },
        "acoustics": {
            "durationSec": det_report.get("durationSec"),
            "rmsDb": det_report.get("rmsDb"),
            "unplannedPauseCount": det_report.get("unplannedPauseCount"),
            "silenceRatio": det_report.get("silenceRatio"),
            "f0StdSt": det_report.get("f0StdSt"),
            "speechRateValue": det_report.get("speechRateValue"),
            "targetRateValue": det_report.get("targetRateValue"),
        },
        "priorityAlignmentTargets": mismatched_words,
    }

    prompt = (
        "You are an expert native-level pronunciation and shadowing coach listening directly to the learner's recorded audio.\n"
        f"Analyze the attached recording carefully for {lang_focus}\n"
        "The 4-pillar deterministic scores below are ALREADY FINAL—do NOT contradict or recompute them.\n"
        "Use BOTH the raw audio you hear AND the verified telemetry below to produce crisp, actionable coaching:\n"
        "1. `phoneme_issues`: Up to 3 specific pronunciation, phoneme, or mora/pitch-accent issues you actually hear in the recording.\n"
        "2. `rhythm_and_intonation_notes`: 1-3 concrete observations about phrasing, pitch contour, tempo, or pauses.\n"
        "3. `top_2_actionable_drills`: Exactly 2 high-impact practice drills (such as 1-1-1 Phrase-Build or minimal-pair drills).\n"
        "4. `encouragement`: 1-2 warm, honest sentences reinforcing what the learner did well.\n\n"
        f"<shadowing_evidence>\n{json.dumps(evidence_payload, ensure_ascii=False)}\n</shadowing_evidence>"
    )

    audio_part = types.Part.from_bytes(data=audio_bytes, mime_type=mime_type)

    async def _invoke(include_temperature: bool = True) -> Any:
        genai_client = client if client is not None else get_genai_client()
        config = build_audio_coaching_config(include_temperature=include_temperature)
        return await genai_client.aio.models.generate_content(
            model=GEMINI_HYDROGEN_MODEL,
            contents=[audio_part, prompt],
            config=config,
        )

    async def _op() -> Any:
        try:
            return await _invoke(include_temperature=True)
        except Exception as exc:
            if "temperature" in str(exc).lower():
                logger.info("Retrying %s audio coaching without temperature", GEMINI_HYDROGEN_MODEL)
                return await _invoke(include_temperature=False)
            raise

    response = await with_gemini_retry(
        _op,
        context_label=f"Native audio coaching ({GEMINI_HYDROGEN_MODEL})",
    )
    return parse_audio_coaching_response(response)


def _merge_audio_coaching_into_report(
    det_report: dict[str, Any],
    coaching: AudioCoachingFeedback,
) -> dict[str, Any]:
    """Merges structured native AudioCoachingFeedback into a deterministic report WITHOUT touching any numeric scores."""
    merged = dict(det_report)
    coaching_dict = coaching.model_dump()
    merged["audioCoaching"] = coaching_dict
    merged["phoneme_issues"] = coaching_dict["phoneme_issues"]
    merged["rhythm_and_intonation_notes"] = coaching_dict["rhythm_and_intonation_notes"]
    merged["top_2_actionable_drills"] = coaching_dict["top_2_actionable_drills"]
    merged["encouragement"] = coaching_dict["encouragement"]

    if coaching.phoneme_issues:
        merged["pronunciationFeedback"] = [
            {
                "targetWord": issue.word,
                "readingOrIpa": issue.phoneme_or_mora,
                "category": "Native Audio Pronunciation",
                "observedIssue": issue.observed_issue,
                "actionableTip": issue.how_to_fix,
                "severity": issue.severity,
            }
            for issue in coaching.phoneme_issues
        ]
    if coaching.rhythm_and_intonation_notes:
        merged["intonationTips"] = list(coaching.rhythm_and_intonation_notes)
    if coaching.top_2_actionable_drills:
        merged["improvementSuggestions"] = list(coaching.top_2_actionable_drills)
        merged["actionableImprovements"] = list(coaching.top_2_actionable_drills)
    if coaching.encouragement:
        merged["feedback"] = coaching.encouragement
        base_summary = str(det_report.get("scoreExplanation") or "").strip()
        merged["scoreExplanation"] = (
            f"{coaching.encouragement} ({base_summary})" if base_summary else coaching.encouragement
        )

    merged["coachingSource"] = f"gemini_native_audio:{GEMINI_HYDROGEN_MODEL}"
    return merged


async def generate_coaching_and_merge(
    det_report: dict[str, Any],
    language: str,
    mode: str,
    audio_bytes: bytes | None = None,
    audio_mime_type: str = "audio/wav",
) -> dict[str, Any]:
    """Runs gemini-4-hydrogen native audio coaching (when WAV bytes are present) while strictly preserving numeric scores.

    If hardGateTriggered is True, Gemini is bypassed completely.
    """
    if det_report.get("hardGateTriggered"):
        return det_report

    if not is_gemini_configured():
        merged = dict(det_report)
        merged["coachingSource"] = "deterministic_fallback"
        merged["status"] = "partial_coaching"
        return merged

    # Primary hybrid path: send actual recorded audio clip directly to gemini-4-hydrogen
    if audio_bytes:
        try:
            audio_coaching = await asyncio.wait_for(
                generate_native_audio_coaching(
                    det_report=det_report,
                    audio_bytes=audio_bytes,
                    language=language,
                    mode=mode,
                    mime_type=audio_mime_type,
                ),
                timeout=35.0,
            )
            return _merge_audio_coaching_into_report(det_report, audio_coaching)
        except GeminiQuotaError as exc:
            logger.warning("Gemini native audio coaching rate limited: %s", exc)
            merged = dict(det_report)
            merged["coachingSource"] = "deterministic_fallback"
            merged["status"] = "rate_limited_coaching"
            merged["coachingError"] = str(exc)
            return merged
        except (GeminiConfigError, GeminiApiError, Exception) as exc:
            logger.info("Native audio coaching fallback triggered: %s", exc)
            merged = dict(det_report)
            merged["coachingSource"] = "deterministic_fallback"
            merged["status"] = "partial_coaching"
            return merged

    # Text-only simulated take fallback via ADK 2.x agent (gemini-4-hydrogen)
    mismatched_words = _select_priority_errors(det_report, limit=3)
    prompt_payload = {
        "language": language,
        "mode": mode,
        "targetText": str(det_report.get("targetText") or "")[:240],
        "recognizedText": str(det_report.get("recognizedText") or "")[:240],
        "deterministicScores": {
            "overallScore": det_report["overallScore"],
            "accuracyScore": det_report["accuracyScore"],
            "fluencyScore": det_report["fluencyScore"],
            "pronunciationScore": det_report["pronunciationScore"],
            "prosodyScore": det_report["prosodyScore"],
        },
        "mismatchedWords": mismatched_words,
    }
    prompt = (
        "Evaluate the following verified shadowing telemetry and return ONLY qualitative coaching JSON.\n"
        f"<shadowing_evidence>\n{json.dumps(prompt_payload, ensure_ascii=False)}\n</shadowing_evidence>"
    )

    try:
        agent = create_coaching_agent()
        coaching = await asyncio.wait_for(
            execute_adk_agent_json(
                agent=agent,
                prompt=prompt,
                initial_state={},
                schema_model=ShadowingCoachingNotes,
            ),
            timeout=15.0,
        )
        merged = dict(det_report)
        if coaching.get("scoreExplanation"):
            merged["scoreExplanation"] = coaching["scoreExplanation"]
        if coaching.get("feedback"):
            merged["feedback"] = coaching["feedback"]
        if coaching.get("pronunciationFeedback"):
            merged["pronunciationFeedback"] = coaching["pronunciationFeedback"]
        if coaching.get("intonationTips"):
            merged["intonationTips"] = coaching["intonationTips"]
        if coaching.get("improvementSuggestions"):
            merged["improvementSuggestions"] = coaching["improvementSuggestions"]
            merged["actionableImprovements"] = coaching["improvementSuggestions"]
        merged["coachingSource"] = f"adk_agent:{GEMINI_HYDROGEN_MODEL}"
        return merged
    except Exception as exc:
        logger.info("ShadowingAgent qualitative coaching fallback triggered: %s", exc)
        merged = dict(det_report)
        merged["coachingSource"] = "deterministic_fallback"
        merged["status"] = "partial_coaching"
        return merged


async def evaluate_shadowing_with_agent(
    target_text: str,
    language: str,
    mode: str,
    duration_sec: float,
    target_duration_sec: float,
    audio_base64: str | None = None,
    mime_type: str | None = None,
    web_speech_transcript: str | None = None,
) -> dict[str, Any]:
    """Evaluates shadowing attempt: deterministic 4-pillar acoustics FIRST, then gemini-4-hydrogen native audio coaching."""
    import base64
    import uuid

    from ..config import TEMP_AUDIO_DIR
    from ..tools.acoustics_tools import (
        analyze_wav_acoustics,
        convert_to_16khz_mono_wav,
        inspect_wav_header,
        transcribe_audio_with_gemini,
    )

    if not audio_base64:
        spoken = (web_speech_transcript or "").strip()
        det = create_deterministic_shadowing_report(
            target_text=target_text,
            spoken_text=spoken,
            language=language,
            mode=mode,
            duration_sec=duration_sec,
            target_duration_sec=target_duration_sec,
            simulated_take=True,
        )
        return await generate_coaching_and_merge(det, language=language, mode=mode)

    file_id = uuid.uuid4().hex[:10]
    ext = ".wav" if mime_type and "wav" in mime_type else (".mp4" if mime_type and "mp4" in mime_type else ".webm")
    raw_path = TEMP_AUDIO_DIR / f"eval_{file_id}{ext}"
    wav_path = TEMP_AUDIO_DIR / f"eval_{file_id}_16k.wav"

    try:
        raw_path.write_bytes(base64.b64decode(audio_base64))
        hdr = inspect_wav_header(raw_path) if ext == ".wav" else {"isValidWav": False}
        if (
            hdr.get("isValidWav")
            and hdr.get("nchannels") == 1
            and hdr.get("sampwidth") == 2
            and hdr.get("framerate") == 16000
        ):
            acoustics = analyze_wav_acoustics(raw_path)
        elif ext == ".wav" and hdr.get("isValidWav") and (hdr.get("nchannels") != 1 or hdr.get("sampwidth") != 2):
            acoustics = analyze_wav_acoustics(raw_path)
        else:
            try:
                convert_to_16khz_mono_wav(raw_path, wav_path)
                acoustics = analyze_wav_acoustics(wav_path)
            except Exception as conv_exc:
                acoustics = {
                    "isSilent": True,
                    "isValidWav": False,
                    "error": f"Audio decode/conversion error: {conv_exc}",
                    "durationSec": 0.0,
                    "rmsDb": -90.0,
                    "energyDb": -90.0,
                    "pauseCount": 0,
                    "silenceRatio": 1.0,
                    "voicedFrames": 0,
                    "pitchContour": [],
                    "f0StdHz": 0.0,
                }
        eval_wav = wav_path if wav_path.exists() else raw_path
        wav_bytes = eval_wav.read_bytes() if eval_wav.exists() and acoustics.get("isValidWav") else None
        asr_info: dict[str, Any] = {"text": "", "words": [], "meanConfidence": None}
        spoken = (web_speech_transcript or "").strip()

        if acoustics.get("isValidWav", False) and not acoustics.get("isSilent", True) and not spoken:
            asr_info = await transcribe_audio_with_gemini(eval_wav, language=language)
            if (asr_info.get("text") or "").strip():
                spoken = asr_info["text"].strip()

        det = create_deterministic_shadowing_report(
            target_text=target_text,
            spoken_text=spoken,
            language=language,
            mode=mode,
            duration_sec=float(acoustics.get("durationSec") or duration_sec),
            target_duration_sec=target_duration_sec,
            acoustics=acoustics,
            asr_info=asr_info,
            simulated_take=False,
        )
        return await generate_coaching_and_merge(
            det,
            language=language,
            mode=mode,
            audio_bytes=wav_bytes,
            audio_mime_type="audio/wav",
        )
    finally:
        raw_path.unlink(missing_ok=True)
        wav_path.unlink(missing_ok=True)
