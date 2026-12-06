# EchoLearning — Gemini Cloud Language Shadowing Coach

**Master spoken English & Japanese with real YouTube videos — powered by Google AI Studio's free-tier Gemini models, local SQLite WAL persistence, FastMCP tools, and deterministic 4-pillar acoustic scoring.**

[![Google ADK 2.x](https://img.shields.io/badge/Google_ADK-2.x_Architecture-4285F4?style=flat-square&logo=google)](https://github.com/google/adk-python)
[![Gemini Cloud](https://img.shields.io/badge/AI-Google_AI_Studio_Gemini-1A73E8?style=flat-square&logo=google)](https://aistudio.google.com/apikey)
[![FastMCP](https://img.shields.io/badge/Protocol-FastMCP_2.x-8E24AA?style=flat-square)](https://modelcontextprotocol.io/)
[![SQLite WAL](https://img.shields.io/badge/Storage-SQLite_WAL-003B57?style=flat-square)](https://www.sqlite.org/)
[![License](https://img.shields.io/badge/License-Apache_2.0-blue.svg?style=flat-square)](LICENSE)

---

## Architecture & Gemini Model Routing

EchoLearning pairs **Google AI Studio's free-tier Gemini models** (via the official `google-genai` Python SDK and Google ADK 2.x) with **local deterministic DSP acoustics** and **SQLite WAL** storage so your lessons, vocabulary, practice history, and recordings stay durable and fast with zero local GPU/GGUF overhead.

| Feature | Model / Engine | Key Settings & Caching |
| :--- | :--- | :--- |
| **YouTube → Shadowing Material** | `gemini-4-hydrogen` | Direct YouTube URL `FileData` audio transcription, `media_resolution="low"`, `thinking_level="medium"` (configurable to `"high"` for dense Japanese), `temperature=0.2`, structured JSON schema. Cached in SQLite so each video is processed once. |
| **Real-Time Shadowing ASR** | `gemini-4-live` | WebSocket (`/api/shadowing/live`) streaming 16 kHz Int16 PCM frames, `input_audio_transcription`, `response_modalities=["TEXT"]` silent-listener prompt, tuned 500–800 ms VAD silence window, auto-reconnect. |
| **4-Pillar Acoustic Scoring** | Local Deterministic DSP | 100% deterministic local scoring (Content Accuracy, Pronunciation Clarity, Fluency & Pacing, Prosody & Semitone Intonation) + hard validation gates for silent/short/corrupt takes. |
| **Native Audio Coaching** | `gemini-4-hydrogen` | Receives actual recorded 16 kHz WAV audio + verified 4-pillar telemetry (`thinking_level="high"`, `temperature=0.3`, structured `AudioCoachingFeedback`). Never modifies deterministic scores; bypassed on hard gates. |
| **Contextual Dictionary & Furigana** | `gemini-3.5-flash-lite` + Fugashi/UniDic | Fast ADK 2.x `DictionaryAgent` backed by persistent SQLite `dictionary_cache` checked before any API call. |

```mermaid
flowchart TD
    subgraph S1 ["1. Content Ingestion (SQLite Cache-First)"]
        YT["Public YouTube URL"] --> CACHE{"Cached in SQLite?"}
        CACHE -- Yes --> DB[("SQLite WAL\n(data/echolearning.sqlite3)")]
        CACHE -- No --> HYD["gemini-4-hydrogen\n(FileData + media_resolution=low)"]
        HYD --> TOK["Fugashi / UniDic\n(Japanese Furigana & Tokens)"]
        TOK --> DB
    end

    subgraph S2 ["2. Practice Studio"]
        DB --> STUDIO["Listen-and-Repeat / Simultaneous Studio"]
        STUDIO --> DICT["gemini-3.5-flash-lite\n(SQLite dictionary_cache)"]
        STUDIO --> MIC["16 kHz PCM Microphone Stream"]
    end

    subgraph S3 ["3. Hybrid Assessment"]
        MIC --> LIVE["gemini-4-live WebSocket\n(/api/shadowing/live)"]
        LIVE --> DSP["Deterministic 4-Pillar\nAcoustic Scorer + Hard Gates"]
        DSP --> COACH["gemini-4-hydrogen\n(Native Audio Coaching)"]
        COACH --> DB
    end
```

---

## Quick Start

### 1. Prerequisites
- **Python 3.11+**
- **Node.js 20+** and **npm**
- **ffmpeg** (for non-WAV audio fallback conversion and pronunciation WAV encoding)
- A free **Google AI Studio API key** from [https://aistudio.google.com/apikey](https://aistudio.google.com/apikey)

### 2. Setup Environment & Dependencies
```bash
git clone https://github.com/NinjaRoboticsEducation/EchoLearning.git
cd EchoLearning

# Create .env from template and add your free Google AI Studio key
cp .env.example .env
# Edit .env and set:
#   GEMINI_API_KEY=your_google_ai_studio_api_key

# Install Python venv + Node dependencies and build frontend
./setup.sh
```

### 3. Start EchoLearning
```bash
./scripts/start_all.sh
```

Open **`http://localhost:5173`** in your browser.
- FastAPI backend & WebSocket Live ASR run on port **`3000`** (`API_PORT`).
- Vite frontend runs on port **`5173`** (`FRONTEND_DEV_PORT`).
- To stop both services cleanly: `./scripts/stop.sh`.

---

## Environment Configuration (`.env`)

All Gemini credentials stay strictly server-side in `.env` (never entered in or exposed to the browser):

| Variable | Default | Description |
| :--- | :--- | :--- |
| `GEMINI_API_KEY` | *(required)* | Google AI Studio API key (`GOOGLE_API_KEY` also accepted). |
| `API_PORT` | `3000` | FastAPI backend & `/api/shadowing/live` WebSocket port. |
| `FRONTEND_DEV_PORT` | `5173` | Vite frontend dev server port. |
| `GEMINI_HYDROGEN_MODEL` | `gemini-4-hydrogen` | Model for YouTube FileData transcription and native audio coaching. |
| `GEMINI_LIVE_MODEL` | `gemini-4-live` | Model for real-time 16 kHz PCM WebSocket speech recognition. |
| `GEMINI_FLASH_LITE_MODEL` | `gemini-3.5-flash-lite` | Model for fast contextual dictionary lookups and difficulty estimation. |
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
