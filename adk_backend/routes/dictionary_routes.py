"""Contextual dictionary lookup routes with persistent SQLite caching and gemini-3.5-flash-lite routing."""

from __future__ import annotations

import hashlib
import logging
import re
from typing import Any

from fastapi import APIRouter, HTTPException

from .. import db
from ..agents.dictionary_agent import lookup_word_with_agent
from ..schemas.dictionary_schemas import DictionaryRequest
from ..services.gemini_client import GeminiConfigError, GeminiQuotaError

logger = logging.getLogger(__name__)
router = APIRouter()

# Fast hot L1 in-memory cache layered in front of persistent SQLite dictionary_cache
_dictionary_cache: dict[str, dict[str, Any]] = {}
PUNCT_STRIP_REGEX = re.compile(r"[.,!?;:\"'()「」『』、。！？—\-/?#%&\\]+")


def build_dictionary_cache_key(word: str, sentence: str, language: str) -> str:
    context = hashlib.sha256((sentence or "").strip().encode("utf-8")).hexdigest()
    return f"{language}:{word.strip().lower()}:{context}"


@router.post("/dictionary/lookup")
async def dictionary_lookup(req: DictionaryRequest):
    """Contextual Dictionary Lookup powered by ADK 2.x DictionaryAgent (gemini-3.5-flash-lite).

    Checks L1 memory and persistent SQLite dictionary_cache BEFORE calling Gemini so repeated
    word lookups return immediately without consuming API quota.
    """
    raw_word = req.word.strip()
    if not raw_word:
        raise HTTPException(status_code=400, detail="Word is required for lookup.")

    clean_word = PUNCT_STRIP_REGEX.sub("", raw_word).strip()
    if not clean_word:
        raise HTTPException(status_code=400, detail="Word contains only punctuation or unsafe characters.")

    sentence_hash = hashlib.sha256((req.sentence or "").strip().encode("utf-8")).hexdigest()
    cache_key = build_dictionary_cache_key(clean_word, req.sentence, req.language)

    # 1. Hot L1 cache
    cached = _dictionary_cache.get(cache_key)
    if cached and not cached.get("isDegraded", False):
        return {**cached, "cached": True}

    # 2. Persistent SQLite dictionary_cache (checked BEFORE any Gemini API call)
    try:
        db_cached = db.get_cached_dictionary(cache_key)
        if db_cached and not db_cached.get("isDegraded", False):
            _dictionary_cache[cache_key] = db_cached
            return {**db_cached, "cached": True}
    except Exception as exc:
        logger.debug("SQLite dictionary cache read notice: %s", exc)

    # 3. Cache miss -> invoke ADK DictionaryAgent (gemini-3.5-flash-lite)
    try:
        result = await lookup_word_with_agent(
            word=clean_word,
            sentence=req.sentence,
            language=req.language,
        )
        # Never cache degraded/offline fallback entries
        if not result.get("isDegraded", False) and result.get("source") != "offline_fallback":
            if len(_dictionary_cache) >= 500:
                _dictionary_cache.pop(next(iter(_dictionary_cache)))
            _dictionary_cache[cache_key] = result
            try:
                db.set_cached_dictionary(
                    cache_key=cache_key,
                    language=req.language,
                    word=clean_word,
                    sentence_hash=sentence_hash,
                    result=result,
                )
            except Exception as db_exc:
                logger.warning("SQLite dictionary cache write failed: %s", db_exc)
        return result
    except GeminiQuotaError as exc:
        raise HTTPException(status_code=429, detail=str(exc))
    except GeminiConfigError as exc:
        raise HTTPException(status_code=503, detail=str(exc))
    except Exception as exc:
        raise HTTPException(
            status_code=500,
            detail=f"Dictionary lookup failed: {exc!s}",
        )
