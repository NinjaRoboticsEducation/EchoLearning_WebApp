"""Centralized Google AI Studio Gemini SDK client, startup key validation, and 429 retry logic."""

from __future__ import annotations

import asyncio
import logging
import os
import random
from collections.abc import Awaitable, Callable
from typing import Any, TypeVar

from ..config import get_gemini_api_key, is_gemini_configured

logger = logging.getLogger(__name__)
T = TypeVar("T")


class GeminiApiError(RuntimeError):
    """Base error for Google AI Studio Gemini API failures."""

    def __init__(self, message: str, status_code: int = 502) -> None:
        super().__init__(message)
        self.status_code = status_code


class GeminiConfigError(GeminiApiError):
    """Raised when GEMINI_API_KEY / GOOGLE_API_KEY is missing."""

    def __init__(self, message: str | None = None) -> None:
        super().__init__(
            message
            or (
                "GEMINI_API_KEY (or GOOGLE_API_KEY) is not configured. "
                "Add your free Google AI Studio key to .env (see .env.example) "
                "from https://aistudio.google.com/apikey and restart EchoLearning."
            ),
            status_code=503,
        )


class GeminiQuotaError(GeminiApiError):
    """Raised when Gemini API returns 429 RESOURCE_EXHAUSTED after retries."""

    def __init__(self, message: str | None = None) -> None:
        super().__init__(
            message
            or (
                "Google AI Studio free-tier rate limit reached (429 RESOURCE_EXHAUSTED). "
                "Please wait a moment and try again."
            ),
            status_code=429,
        )


class GeminiYouTubeError(GeminiApiError):
    """Raised when a YouTube video is private, unlisted, unavailable, or hits the daily video limit."""

    def __init__(self, message: str, status_code: int = 400) -> None:
        super().__init__(message, status_code=status_code)


def require_gemini_api_key() -> str:
    """Returns the configured Gemini API key or raises GeminiConfigError (never logs key)."""
    key = get_gemini_api_key()
    if not key:
        raise GeminiConfigError()
    return key


def validate_startup_api_key(*, strict: bool | None = None) -> bool:
    """Validates that GEMINI_API_KEY or GOOGLE_API_KEY is present on backend startup.

    In normal production/dev execution, raises GeminiConfigError fast so operators
    immediately see clear setup instructions. During offline pytest runs (or when
    ECHOLEARNING_ALLOW_MISSING_KEY=1 is set), logs a warning and returns False.
    """
    if is_gemini_configured():
        return True

    if strict is None:
        is_test = bool(os.getenv("PYTEST_CURRENT_TEST"))
        allow_missing = os.getenv("ECHOLEARNING_ALLOW_MISSING_KEY", "").strip() in ("1", "true", "yes")
        strict = not (is_test or allow_missing)

    msg = (
        "Missing GEMINI_API_KEY (or GOOGLE_API_KEY). "
        "Create .env from .env.example and set GEMINI_API_KEY from https://aistudio.google.com/apikey."
    )
    if strict:
        raise GeminiConfigError(msg)
    logger.warning(msg)
    return False


def get_genai_client(*, api_version: str | None = None) -> Any:
    """Creates a configured google-genai Client using GEMINI_API_KEY / GOOGLE_API_KEY."""
    from google import genai

    api_key = require_gemini_api_key()
    if api_version:
        return genai.Client(api_key=api_key, http_options={"api_version": api_version})
    return genai.Client(api_key=api_key)


def get_live_genai_client() -> Any:
    """Creates a google-genai Client pinned to v1beta for gemini-4-live WebSocket sessions."""
    return get_genai_client(api_version="v1beta")


def _extract_status_code(exc: BaseException) -> int | None:
    for attr in ("code", "status_code", "http_status"):
        val = getattr(exc, attr, None)
        if isinstance(val, int):
            return val
    resp = getattr(exc, "response", None)
    if resp is not None:
        code = getattr(resp, "status_code", None)
        if isinstance(code, int):
            return code
    return None


def is_rate_limit_error(exc: BaseException) -> bool:
    """Returns True if exc represents HTTP 429 / RESOURCE_EXHAUSTED."""
    if _extract_status_code(exc) == 429:
        return True
    text = f"{type(exc).__name__} {exc}".upper()
    return (
        "429" in text
        or "RESOURCE_EXHAUSTED" in text
        or "RATE LIMIT" in text
        or "TOO MANY REQUESTS" in text
        or "QUOTA" in text
    )


def is_transient_server_error(exc: BaseException) -> bool:
    """Returns True for retryable 500/503/504/network errors."""
    code = _extract_status_code(exc)
    if code in (500, 502, 503, 504):
        return True
    text = f"{type(exc).__name__} {exc}".upper()
    return "UNAVAILABLE" in text or "DEADLINE_EXCEEDED" in text or "503" in text


def is_youtube_daily_limit_error(exc: BaseException) -> bool:
    """Detects Google AI Studio free-tier 8-hours/day YouTube processing limit errors."""
    text = f"{type(exc).__name__} {exc}".lower()
    return (
        ("youtube" in text and ("limit" in text or "quota" in text or "8 hour" in text or "daily" in text))
        or ("video" in text and "daily" in text and "quota" in text)
    )


def is_private_or_unavailable_youtube_error(exc: BaseException) -> bool:
    """Detects private, unlisted, age-restricted, or unavailable YouTube video errors."""
    text = f"{type(exc).__name__} {exc}".lower()
    return any(
        needle in text
        for needle in (
            "private video",
            "unlisted",
            "video unavailable",
            "cannot access",
            "not accessible",
            "permission_denied",
            "failed_precondition",
            "invalid youtube",
            "unsupported youtube",
        )
    )


async def with_gemini_retry(
    operation: Callable[[], Awaitable[T]],
    *,
    max_attempts: int = 4,
    base_delay_sec: float = 1.0,
    max_delay_sec: float = 16.0,
    context_label: str = "Gemini API",
    sleep_fn: Callable[[float], Awaitable[Any]] = asyncio.sleep,
    rng: Callable[[float, float], float] = random.uniform,
) -> T:
    """Executes an async Gemini API operation with exponential backoff + jitter on 429/503.

    Raises GeminiQuotaError if 429 RESOURCE_EXHAUSTED persists across all retries.
    """
    attempts = max(1, int(max_attempts))
    last_exc: BaseException | None = None

    for attempt in range(1, attempts + 1):
        try:
            return await operation()
        except GeminiApiError:
            raise
        except Exception as exc:
            last_exc = exc
            rate_limited = is_rate_limit_error(exc)
            transient = is_transient_server_error(exc)

            if not (rate_limited or transient):
                raise

            if attempt >= attempts:
                if rate_limited:
                    if is_youtube_daily_limit_error(exc):
                        raise GeminiQuotaError(
                            "You have reached Google AI Studio's free-tier YouTube daily processing limit "
                            "(up to 8 hours of YouTube video per day). Cached lessons remain available offline; "
                            "please try importing new videos again tomorrow."
                        ) from exc
                    raise GeminiQuotaError(
                        f"{context_label} hit the Google AI Studio free-tier rate limit (429 RESOURCE_EXHAUSTED) "
                        f"after {attempts} attempts. Please wait a few seconds and retry."
                    ) from exc
                raise GeminiApiError(
                    f"{context_label} is temporarily unavailable after {attempts} attempts: {exc}",
                    status_code=503,
                ) from exc

            cap = min(max_delay_sec, base_delay_sec * (2 ** (attempt - 1)))
            delay = rng(cap * 0.5, cap)
            logger.warning(
                "%s transient/rate-limit error on attempt %d/%d (%s); retrying in %.2fs",
                context_label,
                attempt,
                attempts,
                type(exc).__name__,
                delay,
            )
            await sleep_fn(delay)

    assert last_exc is not None
    raise last_exc
