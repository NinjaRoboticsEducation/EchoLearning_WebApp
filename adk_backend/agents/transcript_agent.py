"""Gemini cloud YouTube -> Shadowing Material generation (gemini-4-hydrogen) and transcript helpers."""

from __future__ import annotations

import json
import logging
import re
from typing import Any

from google.adk.agents import LlmAgent

from ..config import GEMINI_HYDROGEN_MODEL, GEMINI_YOUTUBE_THINKING_LEVEL
from ..schemas.transcript_schemas import GeminiYouTubeShadowingMaterial
from ..services.gemini_client import (
    GeminiApiError,
    GeminiQuotaError,
    GeminiYouTubeError,
    get_genai_client,
    is_private_or_unavailable_youtube_error,
    is_youtube_daily_limit_error,
    with_gemini_retry,
)
from . import get_flash_lite_model
from .runner import execute_adk_agent_json

logger = logging.getLogger(__name__)

TRANSCRIPT_AGENT_INSTRUCTION = """You are an expert English and Japanese language curriculum specialist.
Estimate learner difficulty level (Beginner, Intermediate, Advanced) accurately from transcript excerpts.
Always respond with clean, valid JSON matching the user's prompt request.
"""


def create_transcript_agent() -> LlmAgent:
    """Creates the ADK 2.x TranscriptAgent backed by gemini-3.5-flash-lite."""
    return LlmAgent(
        name="transcript_agent",
        model=get_flash_lite_model(),
        instruction=TRANSCRIPT_AGENT_INSTRUCTION,
        tools=[],
    )


def _normalize_thinking_level(level: str | None) -> str:
    candidate = (level or GEMINI_YOUTUBE_THINKING_LEVEL or "medium").strip().lower()
    if candidate not in ("medium", "high"):
        return "medium"
    return candidate


def build_youtube_generation_config(thinking_level: str = "medium", *, include_temperature: bool = True) -> Any:
    """Builds GenerateContentConfig for gemini-4-hydrogen direct YouTube audio transcription.

    Settings:
    - media_resolution="low" (minimizes video frame tokens while preserving full audio accuracy)
    - thinking_level="medium" (or "high" for dense Japanese content)
    - temperature=0.2 (strict verbatim fidelity to spoken words; omitted if API rejects)
    - response_mime_type="application/json" + response_schema=GeminiYouTubeShadowingMaterial
    """
    from google.genai import types

    norm_level = _normalize_thinking_level(thinking_level)
    cfg_kwargs: dict[str, Any] = {
        "response_mime_type": "application/json",
        "response_schema": GeminiYouTubeShadowingMaterial,
    }
    if include_temperature:
        cfg_kwargs["temperature"] = 0.2

    # media_resolution="low"
    media_res_enum = getattr(types, "MediaResolution", None)
    if media_res_enum is not None and hasattr(media_res_enum, "MEDIA_RESOLUTION_LOW"):
        cfg_kwargs["media_resolution"] = media_res_enum.MEDIA_RESOLUTION_LOW
    else:
        cfg_kwargs["media_resolution"] = "low"

    # thinking_config with thinking_level="medium" | "high"
    thinking_cfg_cls = getattr(types, "ThinkingConfig", None)
    if thinking_cfg_cls is not None:
        thinking_level_enum = getattr(types, "ThinkingLevel", None)
        level_val: Any = norm_level.upper()
        if thinking_level_enum is not None and hasattr(thinking_level_enum, norm_level.upper()):
            level_val = getattr(thinking_level_enum, norm_level.upper())
        try:
            cfg_kwargs["thinking_config"] = thinking_cfg_cls(thinking_level=level_val)
        except Exception:
            try:
                cfg_kwargs["thinking_config"] = thinking_cfg_cls(thinking_level=norm_level)
            except Exception:
                pass

    return types.GenerateContentConfig(**cfg_kwargs)


def build_youtube_file_data_part(youtube_url: str) -> Any:
    """Creates a google.genai.types.Part passing the public YouTube URL directly as FileData."""
    from google.genai import types

    file_data_cls = getattr(types, "FileData", None)
    if file_data_cls is not None:
        try:
            return types.Part(file_data=file_data_cls(file_uri=youtube_url))
        except Exception:
            pass
    return types.Part.from_uri(file_uri=youtube_url, mime_type="video/mp4")


def parse_youtube_material_response(response: Any) -> GeminiYouTubeShadowingMaterial:
    """Parses and validates a Gemini structured JSON response into GeminiYouTubeShadowingMaterial."""
    parsed = getattr(response, "parsed", None)
    if isinstance(parsed, GeminiYouTubeShadowingMaterial):
        return parsed
    if isinstance(parsed, dict):
        return GeminiYouTubeShadowingMaterial.model_validate(parsed)

    raw_text = (getattr(response, "text", None) or "").strip()
    if not raw_text:
        raise GeminiApiError("Gemini returned an empty shadowing transcript response.", status_code=502)

    cleaned = raw_text
    if cleaned.startswith("```"):
        cleaned = re.sub(r"^```(?:json)?\s*", "", cleaned)
        cleaned = re.sub(r"\s*```$", "", cleaned)

    try:
        data = json.loads(cleaned)
    except json.JSONDecodeError as exc:
        match = re.search(r"\{[\s\S]*\}", cleaned)
        if not match:
            raise GeminiApiError(f"Gemini returned invalid JSON for YouTube transcript: {exc}", status_code=502) from exc
        data = json.loads(match.group(0))

    return GeminiYouTubeShadowingMaterial.model_validate(data)


async def generate_youtube_shadowing_material(
    video_id: str,
    preferred_language: str | None = None,
    thinking_level: str | None = None,
    *,
    client: Any | None = None,
) -> GeminiYouTubeShadowingMaterial:
    """Generates timestamped shadowing material directly from a public YouTube URL via gemini-4-hydrogen."""
    youtube_url = f"https://www.youtube.com/watch?v={video_id}"
    norm_level = _normalize_thinking_level(thinking_level)

    lang_instruction = (
        "The primary spoken language is expected to be Japanese ('ja')."
        if preferred_language == "ja"
        else "The primary spoken language is expected to be English ('en')."
        if preferred_language == "en"
        else "Detect whether the spoken audio is English ('en') or Japanese ('ja')."
    )

    prompt = (
        "You are an expert bilingual English-Japanese speech transcriber and shadowing coach.\n"
        f"{lang_instruction}\n"
        "Transcribe the spoken audio track of this YouTube video STRICTLY VERBATIM into natural, "
        "shadowing-sized sentence segments (typically 2.5 to 10 seconds each) with accurate millisecond timestamps.\n\n"
        "Strict rules:\n"
        "1. Listen directly to the audio track; do NOT omit or paraphrase spoken words.\n"
        "2. Keep timestamps monotonic (start_ms < end_ms) and aligned precisely to when each sentence is spoken.\n"
        "3. For Japanese segments: populate `furigana` with full Hiragana reading for the sentence, "
        "`translation` with natural English translation, and `key_vocab` with 1-3 useful terms.\n"
        "4. For English segments: leave `furigana` empty, populate `translation` with natural Japanese translation, "
        "and `key_vocab` with 1-3 useful idioms or vocabulary terms.\n"
        "5. Estimate the learner difficulty `level` as 'Beginner', 'Intermediate', or 'Advanced'.\n"
        "Return ONLY valid JSON matching the requested schema."
    )

    video_part = build_youtube_file_data_part(youtube_url)

    async def _invoke(include_temperature: bool = True) -> Any:
        genai_client = client if client is not None else get_genai_client()
        config = build_youtube_generation_config(
            thinking_level=norm_level,
            include_temperature=include_temperature,
        )
        return await genai_client.aio.models.generate_content(
            model=GEMINI_HYDROGEN_MODEL,
            contents=[video_part, prompt],
            config=config,
        )

    async def _op() -> Any:
        try:
            return await _invoke(include_temperature=True)
        except Exception as exc:
            if "temperature" in str(exc).lower():
                logger.info("Retrying %s without explicit temperature parameter", GEMINI_HYDROGEN_MODEL)
                return await _invoke(include_temperature=False)
            raise

    try:
        response = await with_gemini_retry(
            _op,
            context_label=f"YouTube shadowing generation ({GEMINI_HYDROGEN_MODEL})",
        )
    except GeminiApiError:
        raise
    except Exception as exc:
        if is_youtube_daily_limit_error(exc):
            raise GeminiQuotaError(
                "You have reached Google AI Studio's free-tier YouTube daily limit "
                "(up to 8 hours of YouTube video per day). Previously cached videos remain available in your library."
            ) from exc
        if is_private_or_unavailable_youtube_error(exc):
            raise GeminiYouTubeError(
                "This YouTube video appears to be private, unlisted, age-restricted, or unavailable. "
                "Please use a public YouTube video URL.",
                status_code=400,
            ) from exc
        raise GeminiApiError(f"Gemini YouTube processing failed: {exc}", status_code=502) from exc

    material = parse_youtube_material_response(response)
    if not material.segments:
        raise GeminiYouTubeError(
            "No spoken segments could be transcribed from this YouTube video. "
            "Verify the video is public and contains clear speech.",
            status_code=422,
        )
    return material


async def estimate_transcript_level(
    sample_text: str,
    language: str,
) -> str:
    """Estimates difficulty level for a transcript excerpt (Beginner / Intermediate / Advanced)."""
    if not sample_text.strip():
        return "Intermediate"

    prompt = (
        f"Language: {language}\n"
        f'Sample text: "{sample_text[:500]}"\n'
        "Estimate the learner difficulty level for this material. "
        'Respond ONLY with a JSON object: {"level": "Beginner" | "Intermediate" | "Advanced"}'
    )

    try:
        agent = create_transcript_agent()
        res = await execute_adk_agent_json(agent=agent, prompt=prompt)
        level = res.get("level")
        if level in ("Beginner", "Intermediate", "Advanced"):
            return level
    except Exception as exc:
        logger.debug("estimate_transcript_level fallback: %s", exc)

    words = sample_text.split() if language == "en" else list(sample_text)
    if len(words) < 20:
        return "Beginner"
    if any(len(w) > 9 for w in words):
        return "Advanced"
    return "Intermediate"


def merge_caption_lines_into_complete_segments(
    raw_lines: list[dict[str, Any]],
    language: str,
) -> list[dict[str, Any]]:
    """Deterministically merges short timed lines into natural grammatical sentences."""
    if not raw_lines:
        return []

    is_ja = language == "ja"
    max_chars = 58 if is_ja else 130
    max_dur = 10.5
    min_dur = 2.2
    terminator_re = re.compile(r"[。！？.?!]$")

    segments: list[dict[str, Any]] = []
    current_text = ""
    start_time = float(raw_lines[0].get("start", 0.0))
    current_end = start_time + float(raw_lines[0].get("dur", 2.5))

    for line in raw_lines:
        txt = (line.get("text") or "").strip()
        if not txt:
            continue
        line_start = float(line.get("start", 0.0))
        line_dur = float(line.get("dur", 2.5))
        line_end = line_start + line_dur

        if not current_text:
            current_text = txt
            start_time = line_start
            current_end = line_end
            continue

        accum_dur = line_end - start_time
        accum_len = len(current_text) + (0 if is_ja else 1) + len(txt)
        has_terminator = bool(terminator_re.search(current_text))

        should_split = (
            (has_terminator and accum_dur >= min_dur)
            or accum_dur >= max_dur
            or (accum_len >= max_chars and accum_dur >= min_dur)
        )

        if should_split:
            segments.append(
                {
                    "startTime": round(start_time, 2),
                    "endTime": round(current_end, 2),
                    "text": current_text,
                }
            )
            current_text = txt
            start_time = line_start
            current_end = line_end
        else:
            sep = "" if is_ja else " "
            current_text = f"{current_text}{sep}{txt}"
            current_end = max(current_end, line_end)

    if current_text:
        segments.append(
            {
                "startTime": round(start_time, 2),
                "endTime": round(current_end, 2),
                "text": current_text,
            }
        )

    return segments
