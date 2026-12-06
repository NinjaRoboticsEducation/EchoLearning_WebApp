"""Real-time streaming ASR client powered by Gemini Live API (gemini-4-live)."""

from __future__ import annotations

import asyncio
import logging
import random
from collections.abc import Awaitable, Callable
from typing import Any

from ..config import GEMINI_LIVE_MODEL
from .gemini_client import (
    GeminiQuotaError,
    get_live_genai_client,
    is_rate_limit_error,
)

logger = logging.getLogger(__name__)

# Relaxed end-of-speech VAD silence window (500-800 ms) so learner pauses do not split sentences early
DEFAULT_VAD_SILENCE_MS = 650
MIN_VAD_SILENCE_MS = 500
MAX_VAD_SILENCE_MS = 800


def clamp_vad_silence_ms(value: int | None) -> int:
    """Clamps VAD end-of-speech silence duration to the recommended 500-800 ms window."""
    if value is None:
        return DEFAULT_VAD_SILENCE_MS
    return max(MIN_VAD_SILENCE_MS, min(MAX_VAD_SILENCE_MS, int(value)))


def build_live_connect_config(
    language: str = "en",
    silence_duration_ms: int = DEFAULT_VAD_SILENCE_MS,
) -> Any:
    """Builds a google.genai.types.LiveConnectConfig for silent real-time input transcription.

    - Uses response_modalities=["TEXT"] with a strict silent-listener system instruction so
      gemini-4-live NEVER speaks back over the learner during active shadowing drills.
    - Enables input_audio_transcription=types.AudioTranscriptionConfig() to receive live verbatim
      input_transcription chunks of the learner's speech.
    - Configures VAD automatic activity detection with a relaxed 500-800 ms silence threshold.
    """
    from google.genai import types

    lang_label = "Japanese (日本語)" if language == "ja" else "English"
    clamped_silence = clamp_vad_silence_ms(silence_duration_ms)

    system_instruction = (
        f"You are a silent speech transcription listener for a {lang_label} shadowing drill. "
        "Do NOT converse, coach, interrupt, or speak back to the user while they are shadowing. "
        "If prompted to emit text after a turn, reply only with an empty string."
    )

    config_kwargs: dict[str, Any] = {
        "response_modalities": ["TEXT"],
        "input_audio_transcription": types.AudioTranscriptionConfig(),
        "system_instruction": types.Content(
            role="system",
            parts=[types.Part.from_text(text=system_instruction)],
        ),
    }

    # Attach tuned VAD AutomaticActivityDetection when supported by the installed google-genai SDK
    realtime_cls = getattr(types, "RealtimeInputConfig", None)
    aad_cls = getattr(types, "AutomaticActivityDetection", None)
    if realtime_cls is not None and aad_cls is not None:
        aad_kwargs: dict[str, Any] = {"silence_duration_ms": clamped_silence}
        end_sens_enum = getattr(types, "EndSensitivity", None)
        if end_sens_enum is not None and hasattr(end_sens_enum, "END_SENSITIVITY_LOW"):
            aad_kwargs["end_of_speech_sensitivity"] = end_sens_enum.END_SENSITIVITY_LOW
        try:
            config_kwargs["realtime_input_config"] = realtime_cls(
                automatic_activity_detection=aad_cls(**aad_kwargs)
            )
        except Exception:
            config_kwargs["realtime_input_config"] = realtime_cls(
                automatic_activity_detection=aad_cls(silence_duration_ms=clamped_silence)
            )

    return types.LiveConnectConfig(**config_kwargs)


def extract_input_transcription_text(message: Any) -> str:
    """Safely extracts input_transcription.text from a Gemini Live server message."""
    server_content = getattr(message, "server_content", None)
    if server_content is None and isinstance(message, dict):
        server_content = message.get("server_content") or message.get("serverContent")
    if server_content is None:
        return ""

    transcription = getattr(server_content, "input_transcription", None)
    if transcription is None and isinstance(server_content, dict):
        transcription = server_content.get("input_transcription") or server_content.get("inputTranscription")
    if transcription is None:
        return ""

    if isinstance(transcription, dict):
        return str(transcription.get("text") or "")
    return str(getattr(transcription, "text", "") or "")


def merge_transcription_chunks(existing: str, chunk: str, language: str = "en") -> str:
    """Appends an incremental input_transcription chunk cleanly without duplicate spacing."""
    piece = (chunk or "").strip()
    if not piece:
        return existing
    if not existing:
        return piece
    if language == "ja":
        return f"{existing}{piece}"
    if existing.endswith((" ", "-", "'")) or piece.startswith((".", ",", "!", "?", "'", ";", ":")):
        return f"{existing}{piece}"
    return f"{existing} {piece}"


class GeminiLiveASRClient:
    """Manages a resilient WebSocket Live API session against gemini-4-live for 16 kHz PCM ASR."""

    def __init__(
        self,
        *,
        language: str = "en",
        silence_duration_ms: int = DEFAULT_VAD_SILENCE_MS,
        model: str = GEMINI_LIVE_MODEL,
        max_reconnects: int = 3,
        connect_timeout_sec: float = 15.0,
        client_factory: Callable[[], Any] = get_live_genai_client,
        on_transcript: Callable[[str, str, bool], Awaitable[None]] | None = None,
        on_status: Callable[[str, str], Awaitable[None]] | None = None,
    ) -> None:
        self.language = "ja" if language == "ja" else "en"
        self.silence_duration_ms = clamp_vad_silence_ms(silence_duration_ms)
        self.model = model
        self.max_reconnects = max(0, int(max_reconnects))
        self.connect_timeout_sec = float(connect_timeout_sec)
        self._client_factory = client_factory
        self._on_transcript = on_transcript
        self._on_status = on_status

        self._client: Any = None
        self._ctx: Any = None
        self._session: Any = None
        self._recv_task: asyncio.Task[Any] | None = None
        self._closed = False
        self._lock = asyncio.Lock()
        self._reconnect_attempts = 0
        self._transcript_parts: list[str] = []
        self._combined_transcript = ""

    @property
    def transcript(self) -> str:
        return self._combined_transcript.strip()

    async def _emit_status(self, state: str, message: str = "") -> None:
        if self._on_status is not None:
            try:
                await self._on_status(state, message)
            except Exception:
                pass

    async def connect(self) -> None:
        """Opens the gemini-4-live WebSocket session and starts the receive loop."""
        async with self._lock:
            if self._closed:
                return
            await self._open_session_locked()

    async def _open_session_locked(self) -> None:
        config = build_live_connect_config(
            language=self.language,
            silence_duration_ms=self.silence_duration_ms,
        )
        self._client = self._client_factory()
        self._ctx = self._client.aio.live.connect(model=self.model, config=config)
        self._session = await asyncio.wait_for(
            self._ctx.__aenter__(),
            timeout=self.connect_timeout_sec,
        )
        self._recv_task = asyncio.create_task(self._receive_loop())
        await self._emit_status("connected", f"Connected to {self.model}")

    async def _close_session_only(self) -> None:
        recv = self._recv_task
        self._recv_task = None
        if recv is not None and not recv.done() and recv is not asyncio.current_task():
            recv.cancel()
            try:
                await recv
            except (asyncio.CancelledError, Exception):
                pass
        ctx = self._ctx
        self._ctx = None
        self._session = None
        if ctx is not None:
            try:
                await asyncio.wait_for(ctx.__aexit__(None, None, None), timeout=3.0)
            except Exception:
                pass

    async def _receive_loop(self) -> None:
        try:
            while not self._closed and self._session is not None:
                async for message in self._session.receive():
                    if self._closed:
                        break
                    delta = extract_input_transcription_text(message)
                    if delta:
                        self._transcript_parts.append(delta)
                        self._combined_transcript = merge_transcription_chunks(
                            self._combined_transcript,
                            delta,
                            language=self.language,
                        )
                        if self._on_transcript is not None:
                            await self._on_transcript(delta, self._combined_transcript, False)
                    # Model text responses are intentionally ignored so the coach never talks over the learner
                break
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            if self._closed:
                return
            if is_rate_limit_error(exc):
                await self._emit_status(
                    "error",
                    "Google AI Studio free-tier rate limit reached (429). Please wait and try again.",
                )
                return
            logger.warning("Gemini Live ASR receive loop interrupted: %s", exc)
            await self._attempt_reconnect()

    async def _attempt_reconnect(self) -> bool:
        """Auto-reconnects the Live WebSocket session with exponential backoff + jitter."""
        async with self._lock:
            if self._closed or self._reconnect_attempts >= self.max_reconnects:
                await self._emit_status("disconnected", "Live ASR session closed.")
                return False
            self._reconnect_attempts += 1
            delay = random.uniform(0.4, 0.8) * (2 ** (self._reconnect_attempts - 1))
            await self._emit_status(
                "reconnecting",
                f"Reconnecting live speech session ({self._reconnect_attempts}/{self.max_reconnects})...",
            )
            await self._close_session_only()
            await asyncio.sleep(min(delay, 4.0))
            if self._closed:
                return False
            try:
                await self._open_session_locked()
                return True
            except Exception as exc:
                logger.warning("Gemini Live ASR reconnect %d failed: %s", self._reconnect_attempts, exc)
                if self._reconnect_attempts >= self.max_reconnects:
                    await self._emit_status("error", f"Live speech reconnect failed: {exc}")
                return False

    async def send_pcm_chunk(self, pcm_bytes: bytes) -> None:
        """Streams a 16 kHz 16-bit mono PCM audio frame to gemini-4-live."""
        if self._closed or not pcm_bytes:
            return
        if self._session is None:
            await self.connect()
        if self._session is None:
            return

        from google.genai import types

        blob = types.Blob(data=pcm_bytes, mime_type="audio/pcm;rate=16000")
        try:
            await asyncio.wait_for(
                self._session.send_realtime_input(audio=blob),
                timeout=5.0,
            )
        except Exception as exc:
            if is_rate_limit_error(exc):
                raise GeminiQuotaError() from exc
            logger.warning("Gemini Live send_pcm_chunk error: %s", exc)
            reconnected = await self._attempt_reconnect()
            if reconnected and self._session is not None:
                await asyncio.wait_for(
                    self._session.send_realtime_input(audio=blob),
                    timeout=5.0,
                )

    async def finish(self, drain_timeout_sec: float = 1.5) -> str:
        """Signals end of audio stream, drains final input_transcription chunks, and closes cleanly."""
        if self._session is not None and not self._closed:
            try:
                await asyncio.wait_for(
                    self._session.send_realtime_input(audio_stream_end=True),
                    timeout=3.0,
                )
            except Exception:
                pass
            if drain_timeout_sec > 0:
                await asyncio.sleep(min(drain_timeout_sec, 2.0))

        final_text = self.transcript
        if self._on_transcript is not None:
            try:
                await self._on_transcript("", final_text, True)
            except Exception:
                pass
        await self.close()
        return final_text

    async def close(self) -> None:
        """Closes the WebSocket session and cleans up background tasks."""
        async with self._lock:
            self._closed = True
            await self._close_session_only()
