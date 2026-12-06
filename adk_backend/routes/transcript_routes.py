"""YouTube transcript & shadowing material routes powered by gemini-4-hydrogen with SQLite caching."""

from __future__ import annotations

import json
import logging
import re
import time
from collections.abc import AsyncGenerator
from typing import Any
from urllib.parse import parse_qs, urlparse

import httpx
from fastapi import APIRouter, HTTPException
from fastapi.responses import StreamingResponse

from ..agents.transcript_agent import generate_youtube_shadowing_material
from ..config import GEMINI_HYDROGEN_MODEL, GEMINI_YOUTUBE_THINKING_LEVEL
from ..db import get_material, get_settings, save_material, update_material_segment
from ..schemas.transcript_schemas import (
    FetchTranscriptRequest,
    RetokenizeRequest,
    RetokenizeResponse,
    WordToken,
)
from ..services.gemini_client import (
    GeminiApiError,
    GeminiConfigError,
    GeminiQuotaError,
    GeminiYouTubeError,
)
from ..tools.tokenizer_tools import (
    detect_japanese_characters,
    tokenize_sentence,
)

logger = logging.getLogger(__name__)
router = APIRouter()

YOUTUBE_VIDEO_ID_RE = re.compile(r"^[a-zA-Z0-9_-]{11}$")
YOUTUBE_HOSTS = {
    "youtube.com",
    "www.youtube.com",
    "m.youtube.com",
    "music.youtube.com",
    "youtube-nocookie.com",
    "www.youtube-nocookie.com",
    "youtu.be",
    "www.youtu.be",
}


def extract_youtube_id(input_str: str) -> str | None:
    """Extracts 11-character YouTube video ID from a verified public YouTube URL or raw ID."""
    trimmed = (input_str or "").strip()
    if not trimmed:
        return None
    if YOUTUBE_VIDEO_ID_RE.fullmatch(trimmed):
        return trimmed

    candidate = trimmed
    if "://" not in candidate and any(candidate.lower().startswith(h) for h in YOUTUBE_HOSTS):
        candidate = f"https://{candidate}"

    parsed = urlparse(candidate)
    if parsed.scheme not in ("http", "https"):
        return None
    host = (parsed.hostname or "").lower()
    if host not in YOUTUBE_HOSTS:
        return None

    path_parts = [p for p in parsed.path.split("/") if p]
    if host in ("youtu.be", "www.youtu.be"):
        if path_parts and YOUTUBE_VIDEO_ID_RE.fullmatch(path_parts[0]):
            return path_parts[0]
        return None

    qs_v = parse_qs(parsed.query).get("v", [])
    if qs_v and YOUTUBE_VIDEO_ID_RE.fullmatch(qs_v[0]):
        return qs_v[0]

    if len(path_parts) >= 2 and path_parts[0] in ("embed", "shorts", "live", "v"):
        if YOUTUBE_VIDEO_ID_RE.fullmatch(path_parts[1]):
            return path_parts[1]

    return None


async def fetch_youtube_oembed(video_id: str) -> dict[str, Any]:
    """Fetches public title/channel via YouTube oEmbed and flags explicitly private/unavailable videos."""
    try:
        url = f"https://www.youtube.com/oembed?url=https://www.youtube.com/watch?v={video_id}&format=json"
        async with httpx.AsyncClient(timeout=5.0) as client:
            resp = await client.get(
                url,
                headers={"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)"},
            )
            if resp.status_code == 200:
                data = resp.json()
                return {
                    "title": data.get("title") or f"YouTube Video ({video_id})",
                    "authorName": data.get("author_name") or "YouTube Creator",
                    "isAccessible": True,
                    "statusCode": 200,
                }
            if resp.status_code in (401, 403, 404):
                return {
                    "title": f"YouTube Video ({video_id})",
                    "authorName": "YouTube Creator",
                    "isAccessible": False,
                    "statusCode": resp.status_code,
                }
    except Exception:
        pass

    return {
        "title": f"YouTube Video ({video_id})",
        "authorName": "YouTube Creator",
        "isAccessible": True,
        "statusCode": None,
    }


@router.post("/transcript/retokenize", response_model=RetokenizeResponse)
async def retokenize_segment(req: RetokenizeRequest):
    """Retokenizes and updates Furigana when a learner edits a transcript segment inline."""
    clean_text = req.text.strip()
    if not clean_text:
        raise HTTPException(status_code=400, detail="Segment text is required.")

    tokens_raw = tokenize_sentence(clean_text, req.language)
    if req.videoId and req.segmentId:
        try:
            update_material_segment(req.videoId, req.segmentId, clean_text, tokens_raw)
        except Exception as exc:
            logger.debug("SQLite segment persist notice: %s", exc)
    tokens = [WordToken(**t) for t in tokens_raw]
    return RetokenizeResponse(tokens=tokens)


def _resolve_thinking_level(requested_level: str | None) -> str:
    if requested_level in ("medium", "high"):
        return requested_level
    try:
        saved = str(get_settings().get("youtube_thinking_level") or "").strip().lower()
        if saved in ("medium", "high"):
            return saved
    except Exception:
        pass
    return "high" if GEMINI_YOUTUBE_THINKING_LEVEL == "high" else "medium"


async def generate_transcript_stream(
    video_id: str,
    preferred_lang: str | None,
    thinking_level: str | None = None,
) -> AsyncGenerator[str, None]:
    """Streams NDJSON events for /api/transcript/fetch.

    1. Checks SQLite cache first so the same YouTube video is NEVER re-processed via Gemini.
    2. Validates public YouTube URL accessibility via oEmbed.
    3. Passes the public YouTube URL directly to gemini-4-hydrogen (FileData part) with
       media_resolution="low", thinking_level="medium"|"high", temperature=0.2, and structured JSON schema.
    4. Tokenizes and persists the generated shadowing material in SQLite WAL.
    """
    # 1. SQLite Cache-First Check (avoids redundant API calls and protects the 8h/day YouTube quota)
    try:
        cached = get_material(video_id)
    except Exception as exc:
        logger.debug("SQLite cache lookup notice for %s: %s", video_id, exc)
        cached = None

    if cached and cached.get("segments"):
        yield (
            json.dumps(
                {
                    "type": "meta",
                    "videoId": video_id,
                    "title": cached.get("title") or f"YouTube Video ({video_id})",
                    "channel": cached.get("channel") or "YouTube Creator",
                    "durationSec": cached.get("durationSec") or 180,
                    "language": cached.get("language") or preferred_lang or "en",
                    "cached": True,
                }
            )
            + "\n"
        )
        yield json.dumps({"type": "complete", "video": cached, "cached": True}) + "\n"
        return

    # 2. Validate public accessibility and gather title/channel metadata
    oembed_meta = await fetch_youtube_oembed(video_id)
    if not oembed_meta.get("isAccessible", True):
        yield (
            json.dumps(
                {
                    "type": "error",
                    "statusCode": 400,
                    "error": (
                        "This YouTube video appears to be private, unlisted, or unavailable "
                        f"(HTTP {oembed_meta.get('statusCode')}). Please use a public YouTube URL."
                    ),
                }
            )
            + "\n"
        )
        return

    title = oembed_meta.get("title") or f"YouTube Video ({video_id})"
    channel = oembed_meta.get("authorName") or "YouTube Creator"
    inferred_lang = preferred_lang or ("ja" if detect_japanese_characters(title) else "en")
    eff_thinking_level = _resolve_thinking_level(thinking_level)

    yield (
        json.dumps(
            {
                "type": "meta",
                "videoId": video_id,
                "title": title,
                "channel": channel,
                "durationSec": 180,
                "language": inferred_lang,
                "cached": False,
            }
        )
        + "\n"
    )

    yield (
        json.dumps(
            {
                "type": "progress",
                "message": (
                    f"Transcribing YouTube audio directly with {GEMINI_HYDROGEN_MODEL} "
                    f"(thinking: {eff_thinking_level})..."
                ),
                "completedChunks": 0,
                "totalChunks": 2,
            }
        )
        + "\n"
    )

    # 3. Direct YouTube Audio -> Shadowing Material via gemini-4-hydrogen
    try:
        generated = await generate_youtube_shadowing_material(
            video_id=video_id,
            preferred_language=preferred_lang,
            thinking_level=eff_thinking_level,
        )
    except GeminiConfigError as exc:
        yield json.dumps({"type": "error", "statusCode": 503, "error": str(exc)}) + "\n"
        return
    except GeminiQuotaError as exc:
        yield json.dumps({"type": "error", "statusCode": 429, "error": str(exc)}) + "\n"
        return
    except GeminiYouTubeError as exc:
        yield json.dumps({"type": "error", "statusCode": exc.status_code, "error": str(exc)}) + "\n"
        return
    except GeminiApiError as exc:
        yield json.dumps({"type": "error", "statusCode": exc.status_code, "error": str(exc)}) + "\n"
        return
    except Exception as exc:
        logger.warning("Unexpected Gemini YouTube generation error for %s: %s", video_id, exc)
        yield (
            json.dumps(
                {
                    "type": "error",
                    "statusCode": 502,
                    "error": f"Could not generate shadowing material from this YouTube video: {exc}",
                }
            )
            + "\n"
        )
        return

    yield (
        json.dumps(
            {
                "type": "progress",
                "message": "Tokenizing segments, attaching Furigana, and caching to SQLite...",
                "completedChunks": 1,
                "totalChunks": 2,
            }
        )
        + "\n"
    )

    # 4. Build tokenized segments & persist in SQLite
    final_lang = generated.language or inferred_lang
    now_ts = int(time.time())
    final_segments: list[dict[str, Any]] = []
    max_end_sec = 0.0

    for idx, seg in enumerate(generated.segments):
        text = (seg.original_text or "").strip()
        if not text:
            continue
        start_sec = round(max(0.0, seg.start_ms / 1000.0), 2)
        end_sec = round(max(start_sec + 0.5, seg.end_ms / 1000.0), 2)
        max_end_sec = max(max_end_sec, end_sec)

        tokens = tokenize_sentence(text, final_lang)
        key_vocab = [kv.model_dump() for kv in (seg.key_vocab or [])]
        final_segments.append(
            {
                "id": f"yt-{video_id}-{idx}-{now_ts}",
                "index": len(final_segments),
                "startTime": start_sec,
                "endTime": end_sec,
                "text": text,
                "furigana": (seg.furigana or "").strip() or None,
                "translation": (seg.translation or "").strip() or None,
                "keyVocab": key_vocab or None,
                "tokens": tokens,
            }
        )

    if not final_segments:
        yield (
            json.dumps(
                {
                    "type": "error",
                    "statusCode": 422,
                    "error": "Gemini returned no valid spoken segments for this YouTube video.",
                }
            )
            + "\n"
        )
        return

    duration_sec = max(15, int(round(max_end_sec)))
    final_video = {
        "videoId": video_id,
        "title": title,
        "channel": channel,
        "language": final_lang,
        "level": generated.level or "Intermediate",
        "durationSec": duration_sec,
        "captionSource": "ai_generated",
        "captionNote": f"Transcribed directly from YouTube audio via {GEMINI_HYDROGEN_MODEL}",
        "segments": final_segments,
    }

    try:
        final_video = save_material(final_video)
    except Exception as db_exc:
        logger.warning("SQLite save_material notice: %s", db_exc)

    yield json.dumps({"type": "complete", "video": final_video, "cached": False}) + "\n"


@router.post("/transcript/fetch")
async def fetch_transcript(req: FetchTranscriptRequest):
    """Generates or returns cached YouTube shadowing material via gemini-4-hydrogen.

    Supports streaming NDJSON (stream: True) with 'meta', 'progress', 'complete', and 'error' events.
    """
    video_id = extract_youtube_id(req.urlOrId)
    if not video_id:
        raise HTTPException(
            status_code=400,
            detail="Please enter a valid public YouTube video URL or 11-character video ID.",
        )

    if req.stream:
        return StreamingResponse(
            generate_transcript_stream(video_id, req.preferredLanguage, req.thinkingLevel),
            media_type="application/x-ndjson; charset=utf-8",
            headers={
                "Cache-Control": "no-cache, no-transform",
                "Connection": "keep-alive",
                "X-Accel-Buffering": "no",
            },
        )

    final_video: dict[str, Any] | None = None
    err_msg: str | None = None
    err_status = 400

    async for line in generate_transcript_stream(video_id, req.preferredLanguage, req.thinkingLevel):
        trimmed = line.strip()
        if not trimmed:
            continue
        try:
            ev = json.loads(trimmed)
            if ev.get("type") == "complete":
                final_video = ev.get("video")
            elif ev.get("type") == "error":
                err_msg = ev.get("error")
                err_status = int(ev.get("statusCode") or 400)
        except Exception:
            pass

    if final_video:
        return {"video": final_video}
    raise HTTPException(status_code=err_status, detail=err_msg or "Could not fetch transcript.")
