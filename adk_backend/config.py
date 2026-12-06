import os
from pathlib import Path

from dotenv import load_dotenv

# Resolve project root relatively from adk_backend/config.py
BACKEND_DIR = Path(__file__).resolve().parent
PROJECT_ROOT = BACKEND_DIR.parent

# Load .env files if present (backend directory first, then project root)
load_dotenv(BACKEND_DIR / ".env")
load_dotenv(PROJECT_ROOT / ".env")


def resolve_project_path(raw_path: str | Path, default_base: Path = PROJECT_ROOT) -> Path:
    """Resolves a relative path against PROJECT_ROOT so external CWDs work reliably."""
    p = Path(raw_path)
    return p if p.is_absolute() else (default_base / p).resolve()


# Google AI Studio Gemini Cloud Model Routing
GEMINI_HYDROGEN_MODEL = os.getenv("GEMINI_HYDROGEN_MODEL", "gemini-4-hydrogen")
GEMINI_LIVE_MODEL = os.getenv("GEMINI_LIVE_MODEL", "gemini-4-live")
GEMINI_FLASH_LITE_MODEL = os.getenv("GEMINI_FLASH_LITE_MODEL", "gemini-3.5-flash-lite")
GEMINI_YOUTUBE_THINKING_LEVEL = os.getenv("GEMINI_YOUTUBE_THINKING_LEVEL", "medium").strip().lower()
if GEMINI_YOUTUBE_THINKING_LEVEL not in ("low", "medium", "high"):
    GEMINI_YOUTUBE_THINKING_LEVEL = "medium"

# HTTP Ports
API_PORT = int(os.getenv("API_PORT", "3000"))
FRONTEND_DEV_PORT = int(os.getenv("FRONTEND_DEV_PORT", "5173"))

# Runtime & Durable Storage Paths
PIDS_DIR = PROJECT_ROOT / ".pids"
LOGS_DIR = PROJECT_ROOT / "logs"
TEMP_AUDIO_DIR = BACKEND_DIR / ".tmp_audio"
TEMP_AUDIO_DIR.mkdir(parents=True, exist_ok=True)


def get_gemini_api_key() -> str:
    """Returns the Gemini API key strictly from environment variables (never logged)."""
    return (os.getenv("GEMINI_API_KEY") or os.getenv("GOOGLE_API_KEY") or "").strip()


def is_gemini_configured() -> bool:
    """Returns True if GEMINI_API_KEY or GOOGLE_API_KEY is present in the environment."""
    return bool(get_gemini_api_key())


def get_data_dir() -> Path:
    """Returns the durable data directory (overrideable via ECHOLEARNING_DATA_DIR)."""
    raw = os.getenv("ECHOLEARNING_DATA_DIR")
    if raw:
        return resolve_project_path(raw)
    return PROJECT_ROOT / "data"


def get_db_path() -> Path:
    """Returns the SQLite database path (overrideable via ECHOLEARNING_DB_PATH for tests)."""
    raw = os.getenv("ECHOLEARNING_DB_PATH")
    if raw:
        return resolve_project_path(raw)
    return get_data_dir() / "echolearning.sqlite3"


def get_audio_dir() -> Path:
    """Returns the durable local audio directory (overrideable via ECHOLEARNING_AUDIO_DIR)."""
    raw = os.getenv("ECHOLEARNING_AUDIO_DIR")
    if raw:
        return resolve_project_path(raw)
    return get_data_dir() / "audio"
