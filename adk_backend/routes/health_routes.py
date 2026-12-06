"""Health check router reporting FastAPI, Google AI Studio Gemini configuration, and SQLite status."""

from __future__ import annotations

from fastapi import APIRouter

from .. import db
from ..config import (
    GEMINI_FLASH_LITE_MODEL,
    GEMINI_HYDROGEN_MODEL,
    GEMINI_LIVE_MODEL,
    is_gemini_configured,
)

router = APIRouter()


@router.get("/health")
async def health_check():
    """Checks the health of FastAPI, Google AI Studio Gemini API configuration, and SQLite."""
    sqlite_ready = False
    try:
        db.init_db()
        sqlite_ready = True
    except Exception:
        pass

    gemini_configured = is_gemini_configured()
    services = {
        "fastapi": "ok",
        "gemini": "configured" if gemini_configured else "missing_key",
        "sqlite": "ok" if sqlite_ready else "offline",
        "mcp": "ok",
    }

    return {
        "status": "ok",
        "ready": gemini_configured and sqlite_ready,
        "framework": "Google ADK 2.x",
        "geminiConfigured": gemini_configured,
        "sqliteReady": sqlite_ready,
        "mcpReady": True,
        "models": {
            "youtube": GEMINI_HYDROGEN_MODEL,
            "liveAsr": GEMINI_LIVE_MODEL,
            "coaching": GEMINI_HYDROGEN_MODEL,
            "dictionary": GEMINI_FLASH_LITE_MODEL,
        },
        "services": services,
    }
