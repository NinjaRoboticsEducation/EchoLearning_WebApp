# EchoLearning — Gemini Cloud Language Shadowing Coach

**Master spoken English & Japanese with real YouTube videos — powered by Google AI Studio's free-tier Gemini models, local SQLite WAL persistence, FastMCP tools, and deterministic 4-pillar acoustic scoring.**

[![Google ADK 2.x](https://img.shields.io/badge/Google_ADK-2.x_Architecture-4285F4?style=flat-square&logo=google)](https://github.com/google/adk-python)
[![Gemini Cloud](https://img.shields.io/badge/AI-Google_AI_Studio_Gemini-1A73E8?style=flat-square&logo=google)](https://aistudio.google.com/apikey)
[![FastMCP](https://img.shields.io/badge/Protocol-FastMCP_2.x-8E24AA?style=flat-square)](https://modelcontextprotocol.io/)
[![SQLite WAL](https://img.shields.io/badge/Storage-SQLite_WAL-003B57?style=flat-square)](https://www.sqlite.org/)
[![License](https://img.shields.io/badge/License-Apache_2.0-blue.svg?style=flat-square)](LICENSE)

---

## Architecture & Gemini Model Routing

EchoLearning runs as a unified **Node.js 22 + TypeScript Express & WebSocket full-stack application (`server.ts`)** powered by the official **`@google/genai`** SDK, **Node built-in `node:sqlite` (WAL mode)**, and a deterministic **4-pillar acoustic scoring engine**—ready to run and share directly in **Google AI Studio Build** and **Cloud Run** with zero local GPU or Python dependencies.

| Feature | Model / Engine | Key Settings & Caching |
| :--- | :--- | :--- |
| **YouTube → Shadowing Material** | `gemini-4-hydrogen` | Direct YouTube URL `fileData` audio transcription, `MEDIA_RESOLUTION_LOW`, configurable `thinkingLevel` (`MEDIUM` / `HIGH`), structured JSON schema. Cached in SQLite so each video is processed once. |
| **Real-Time Shadowing ASR** | `gemini-3.5-transcribe-live` | WebSocket (`/api/shadowing/live`) streaming 16 kHz Int16 PCM frames over `v1beta` Live API with real-time `inputAudioTranscription`. |
| **Post-Recording ASR Fallback** | `gemini-3.5-transcribe` | Used automatically if the Live WebSocket disconnects or returns empty text on voiced audio. |
| **4-Pillar Acoustic Scoring** | Local Deterministic DSP (`server/acoustics.ts`) | 100% deterministic local scoring (Content Accuracy, Pronunciation Clarity, Fluency & Pacing, Prosody & Semitone Intonation) + hard validation gates for silent/short/corrupt takes. |
| **Native Audio Coaching** | `gemini-4-hydrogen` | Receives recorded 16 kHz WAV audio + verified 4-pillar telemetry (`thinkingLevel: HIGH`, structured `AudioCoachingFeedback`). Never modifies deterministic scores; bypassed on hard gates. |
| **Contextual Dictionary & Furigana** | `gemini-3.1-flash-lite` | Fast contextual bilingual dictionary and Japanese Furigana tokenization backed by persistent SQLite `dictionary_cache` checked before any API call. |
| **Pronunciation Audio (TTS)** | `gemini-3.8-flash-lite-tts` | Native reference pronunciation audio (`v1beta`, 24 kHz WAV) cached in SQLite `tts_cache`. |

---

## Quick Start

### Option A: Run & Share on Google AI Studio Build
1. Open the app in **Google AI Studio Build**.
2. Add your API key under **Settings → Secrets** as `GEMINI_API_KEY`.
3. Click **Share** or **Deploy**—when another user opens your shared app, they provide their own `GEMINI_API_KEY` in their AI Studio environment.

### Option B: Local Development (Node.js 22+)
```bash
npm install
cp .env.example .env
# Edit .env and set GEMINI_API_KEY=your_google_ai_studio_api_key

npm run dev
```
Open **`http://localhost:3000`** in your browser.
For production build and startup:
```bash
npm run build
npm start
```

---

## Environment Configuration

All Gemini credentials stay strictly server-side in **Settings → Secrets** or `.env` (never entered in or exposed to the browser):

| Variable | Default | Description |
| :--- | :--- | :--- |
| `GEMINI_API_KEY` | *(required)* | Google AI Studio API key (`GOOGLE_API_KEY` also accepted). |
| `PORT` | `3000` | Unified Express + WebSocket + Frontend server port. |
| `GEMINI_HYDROGEN_MODEL` | `gemini-4-hydrogen` | Model for YouTube transcription and native audio coaching. |
| `GEMINI_LIVE_MODEL` | `gemini-3.5-transcribe-live` | Model for real-time 16 kHz PCM WebSocket speech recognition. |
| `GEMINI_TRANSCRIBE_MODEL` | `gemini-3.5-transcribe` | Post-recording speech transcription fallback. |
| `GEMINI_FLASH_LITE_MODEL` | `gemini-3.1-flash-lite` | Model for fast contextual dictionary lookups and Japanese Furigana. |
| `GEMINI_TTS_MODEL` | `gemini-3.8-flash-lite-tts` | Model for reference word/sentence pronunciation audio. |
| `GEMINI_YOUTUBE_THINKING_LEVEL` | `medium` | Default YouTube analysis depth (`medium` or `high` for dense Japanese). |

### Rate-Limit & Quota Protection
- Every Gemini call is wrapped in exponential backoff with jitter for HTTP `429 RESOURCE_EXHAUSTED` and transient `503` errors.
- YouTube shadowing materials and dictionary entries are cached permanently in SQLite WAL (`data/echolearning.sqlite3`) so repeat visits consume zero API quota and respect Google AI Studio's free-tier 8-hours/day YouTube processing limit.

---

## Connecting AI Assistants via FastMCP

EchoLearning exposes its 13 study tools over both stdio and HTTP (`http://127.0.0.1:3000/mcp`):

```bash
# Claude Code
claude mcp add echolearning /path/to/EchoLearning/scripts/start_mcp.sh
```

---

## Verification & Testing

### Automated Test Suite
```bash
# Python backend & Gemini migration tests (offline-safe via mocks)
./adk_backend/.venv/bin/pytest tests/ adk_backend/tests/ -v

# TypeScript lint & production build
npm run lint
npm run build
```

### Live Gemini Cloud Smoke Test
Once `GEMINI_API_KEY` is configured in `.env`, verify live connectivity across `gemini-3.5-flash-lite`, `gemini-4-hydrogen`, and `gemini-4-live`:

```bash
./adk_backend/.venv/bin/python scripts/smoke_test_gemini.py

# Optional: also verify live YouTube FileData transcription on a public video
./adk_backend/.venv/bin/python scripts/smoke_test_gemini.py \
  --youtube-url "https://www.youtube.com/watch?v=VIDEO_ID" \
  --thinking-level medium
```

---

## Uninstalling

```bash
# Preview cleanup without deleting anything
./uninstall.sh --dry-run --all

# Remove venv, node_modules, and logs while preserving your SQLite study data
./uninstall.sh --all --keep-data

# Full reset (optional backup before removal)
./uninstall.sh --all --backup-dir ~/Desktop
```

---

## License

EchoLearning is open-source software licensed under the **Apache License 2.0**.
