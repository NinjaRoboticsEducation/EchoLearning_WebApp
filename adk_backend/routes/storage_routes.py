"""Durable SQLite storage, Gemini cloud status, Tailscale/MCP settings routes."""

from __future__ import annotations

import json
import mimetypes
import shutil
import subprocess
from pathlib import Path
from typing import Any

from fastapi import APIRouter, HTTPException, Query
from fastapi.responses import FileResponse
from pydantic import BaseModel

from .. import db
from ..config import (
    API_PORT,
    GEMINI_FLASH_LITE_MODEL,
    GEMINI_HYDROGEN_MODEL,
    GEMINI_LIVE_MODEL,
    GEMINI_YOUTUBE_THINKING_LEVEL,
    PROJECT_ROOT,
    get_data_dir,
    is_gemini_configured,
)
from ..schemas.transcript_schemas import SegmentUpdateRequest
from ..tools.tokenizer_tools import tokenize_sentence

router = APIRouter(prefix="/api", tags=["Storage & System"])


class SystemSettingsPatch(BaseModel):
    tailscale_enabled: bool | None = None
    tailscaleEnabled: bool | None = None
    mcp_http_enabled: bool | None = None
    mcpHttpEnabled: bool | None = None
    mcp_stdio_enabled: bool | None = None
    mcpStdioEnabled: bool | None = None
    youtube_thinking_level: str | None = None
    youtubeThinkingLevel: str | None = None


def _detect_tailscale_status() -> dict[str, Any]:
    ts_bin = shutil.which("tailscale")
    if not ts_bin:
        mac_app_bin = Path("/Applications/Tailscale.app/Contents/MacOS/Tailscale")
        if mac_app_bin.is_file():
            ts_bin = str(mac_app_bin)

    settings = db.get_settings()
    enabled = bool(settings.get("tailscale_enabled", False))
    if not ts_bin:
        return {
            "installed": False,
            "running": False,
            "ip": "",
            "hostname": "",
            "enabled": enabled,
        }

    try:
        out = subprocess.check_output(
            [ts_bin, "status", "--json"],
            stderr=subprocess.DEVNULL,
            text=True,
            timeout=2.0,
        )
        data = json.loads(out)
        backend_state = data.get("BackendState", "")
        self_node = data.get("Self") or {}
        ips = self_node.get("TailscaleIPs") or []
        ipv4 = next((ip for ip in ips if "." in ip), ips[0] if ips else "")
        dns_name = str(self_node.get("DNSName") or "").rstrip(".")
        return {
            "installed": True,
            "running": backend_state == "Running",
            "ip": ipv4,
            "hostname": dns_name,
            "enabled": enabled,
        }
    except Exception:
        return {
            "installed": True,
            "running": False,
            "ip": "",
            "hostname": "",
            "enabled": enabled,
        }


def _build_uninstall_info() -> dict[str, Any]:
    """Builds non-blocking component detection and CLI uninstaller commands."""
    data_dir = get_data_dir()
    return {
        "scriptPath": "./uninstall.sh",
        "components": {
            "venvPresent": (PROJECT_ROOT / "adk_backend" / ".venv").is_dir(),
            "nodeModulesPresent": (PROJECT_ROOT / "node_modules").is_dir(),
            "dataPresent": (data_dir / "echolearning.sqlite3").is_file(),
        },
        "commands": {
            "interactive": "./uninstall.sh",
            "dryRun": "./uninstall.sh --dry-run --all",
            "keepData": "./uninstall.sh --all --keep-data",
            "fullReset": "./uninstall.sh --all",
        },
    }


async def build_system_status() -> dict[str, Any]:
    settings = db.get_settings()
    ts = _detect_tailscale_status()
    counts = db.get_counts()
    gemini_ready = is_gemini_configured()
    thinking_level = str(
        settings.get("youtube_thinking_level") or GEMINI_YOUTUBE_THINKING_LEVEL or "medium"
    ).strip().lower()
    if thinking_level not in ("medium", "high"):
        thinking_level = "medium"

    ts_host = (
        ts["ip"]
        if ts.get("running") and ts.get("ip") and ts.get("enabled")
        else "127.0.0.1"
    )

    return {
        "geminiConfigured": gemini_ready,
        "models": {
            "youtube": GEMINI_HYDROGEN_MODEL,
            "liveAsr": GEMINI_LIVE_MODEL,
            "coaching": GEMINI_HYDROGEN_MODEL,
            "dictionary": GEMINI_FLASH_LITE_MODEL,
        },
        "youtubeThinkingLevel": thinking_level,
        "sqliteReady": True,
        "tailscale": ts,
        "mcp": {
            "stdioEnabled": bool(settings.get("mcp_stdio_enabled", True)),
            "httpEnabled": bool(settings.get("mcp_http_enabled", True)),
            "stdioCommand": "./scripts/start_mcp.sh",
            "httpEndpoint": f"http://{ts_host}:{API_PORT}/mcp",
        },
        "counts": counts,
        "settings": settings,
        "uninstall": _build_uninstall_info(),
    }


# ---------------------------------------------------------------------------
# Materials Endpoints
# ---------------------------------------------------------------------------


@router.get("/materials")
async def api_list_materials():
    return {"materials": db.list_materials()}


@router.get("/materials/{video_id}")
async def api_get_material(video_id: str):
    mat = db.get_material(video_id)
    if not mat:
        raise HTTPException(status_code=404, detail="Material not found.")
    return mat


@router.post("/materials")
async def api_save_material(payload: dict[str, Any]):
    try:
        saved = db.save_material(payload)
        return saved
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@router.put("/materials/{video_id}/segments/{segment_id}")
async def api_update_material_segment(
    video_id: str,
    segment_id: str,
    req: SegmentUpdateRequest,
):
    mat = db.get_material(video_id)
    if not mat:
        raise HTTPException(status_code=404, detail="Material not found.")
    clean_text = req.text.strip()
    if not clean_text:
        raise HTTPException(status_code=400, detail="Segment text is required.")

    tokens_list: list[dict[str, Any]] | None
    if req.tokens is not None:
        tokens_list = [t.model_dump() for t in req.tokens]
    else:
        tokens_list = tokenize_sentence(clean_text, mat.get("language", "en"))

    updated = db.update_material_segment(video_id, segment_id, clean_text, tokens_list)
    if not updated:
        raise HTTPException(status_code=404, detail="Segment not found.")
    return updated


@router.delete("/materials/{video_id}")
async def api_delete_material(video_id: str):
    if not db.delete_material(video_id):
        raise HTTPException(status_code=404, detail="Material not found.")
    return {"status": "deleted", "videoId": video_id}


# ---------------------------------------------------------------------------
# Vocabulary Endpoints
# ---------------------------------------------------------------------------


@router.get("/vocabulary")
async def api_list_vocabulary(language: str = Query(default="")):
    return {"vocabulary": db.list_vocab_items(language)}


@router.post("/vocabulary")
async def api_save_vocabulary(payload: dict[str, Any]):
    try:
        return db.save_vocab_item(payload)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@router.delete("/vocabulary/{item_id}")
async def api_delete_vocabulary_item(item_id: str):
    if not db.delete_vocab_item(item_id):
        raise HTTPException(status_code=404, detail="Vocabulary item not found.")
    return {"status": "deleted", "id": item_id}


@router.delete("/vocabulary")
async def api_clear_vocabulary():
    count = db.clear_vocab_items()
    return {"status": "cleared", "deletedCount": count}


# ---------------------------------------------------------------------------
# History & Audio Endpoints
# ---------------------------------------------------------------------------


@router.get("/history")
async def api_list_history():
    return {"history": db.list_history_reports()}


@router.post("/history")
async def api_save_history(payload: dict[str, Any]):
    try:
        return db.save_history_report(payload)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@router.delete("/history/{report_id}")
async def api_delete_history_report(report_id: str):
    if not db.delete_history_report(report_id):
        raise HTTPException(status_code=404, detail="History report not found.")
    return {"status": "deleted", "id": report_id}


@router.delete("/history")
async def api_clear_history():
    count = db.clear_history_reports()
    return {"status": "cleared", "deletedCount": count}


@router.get("/audio/{recording_id}")
async def api_get_audio_recording(recording_id: str):
    if not db.SAFE_ID_REGEX.match(recording_id):
        raise HTTPException(status_code=400, detail="Invalid recording ID.")
    audio_path = db.get_recording_path(recording_id)
    if not audio_path:
        raise HTTPException(status_code=404, detail="Audio recording not found.")
    media_type, _ = mimetypes.guess_type(str(audio_path))
    return FileResponse(path=str(audio_path), media_type=media_type or "audio/wav")


# ---------------------------------------------------------------------------
# One-Time localStorage Migration
# ---------------------------------------------------------------------------


@router.post("/v1/localStorage-import")
async def api_import_local_storage(payload: dict[str, Any]):
    return db.import_local_storage(payload)


# ---------------------------------------------------------------------------
# System Status & Settings
# ---------------------------------------------------------------------------


@router.get("/system/status")
async def api_system_status():
    return await build_system_status()


@router.get("/system/settings")
async def api_get_system_settings():
    return await build_system_status()


@router.post("/system/settings")
async def api_update_system_settings(req: SystemSettingsPatch):
    patch = req.model_dump(exclude_none=True)
    if "youtubeThinkingLevel" in patch and "youtube_thinking_level" not in patch:
        patch["youtube_thinking_level"] = patch.pop("youtubeThinkingLevel")
    if "youtube_thinking_level" in patch:
        val = str(patch["youtube_thinking_level"]).strip().lower()
        if val not in ("medium", "high"):
            raise HTTPException(status_code=400, detail="youtube_thinking_level must be 'medium' or 'high'.")
        patch["youtube_thinking_level"] = val
    db.update_settings(patch)
    return await build_system_status()
