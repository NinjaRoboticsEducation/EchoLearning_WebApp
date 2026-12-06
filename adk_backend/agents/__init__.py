"""Google ADK 2.x Gemini model helpers (zero local inference dependencies)."""

from __future__ import annotations

import os

from ..config import (
    GEMINI_FLASH_LITE_MODEL,
    GEMINI_HYDROGEN_MODEL,
    get_gemini_api_key,
)


def get_gemini_adk_model(model_name: str | None = None) -> str:
    """Returns the Gemini model ID for Google ADK 2.x LlmAgent and ensures env keys are synced."""
    api_key = get_gemini_api_key()
    if api_key:
        if not os.getenv("GOOGLE_API_KEY"):
            os.environ["GOOGLE_API_KEY"] = api_key
        if not os.getenv("GEMINI_API_KEY"):
            os.environ["GEMINI_API_KEY"] = api_key
    return (model_name or GEMINI_FLASH_LITE_MODEL).strip()


def get_flash_lite_model() -> str:
    """Returns the fast Gemini Flash-Lite model ID for inline dictionary & Furigana agents."""
    return get_gemini_adk_model(GEMINI_FLASH_LITE_MODEL)


def get_hydrogen_model() -> str:
    """Returns the Gemini Hydrogen model ID for high-accuracy multimodal reasoning."""
    return get_gemini_adk_model(GEMINI_HYDROGEN_MODEL)
