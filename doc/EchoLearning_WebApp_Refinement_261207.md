# EchoLearning WebApp — New Features, Refinements & Implementation Overview

**Document Date:** 2026-12-07  
**Target Application:** `EchoLearning_WebApp`  
**Upstream Baseline Repository:** [`https://github.com/NinjaRoboticsEducation/EchoLearning.git`](https://github.com/NinjaRoboticsEducation/EchoLearning.git) (baseline commit `921ce7a`, *"refine the simultaneous shadowing experience"*)

---

## Executive Summary

After importing the original local-first **EchoLearning** native desktop/CLI repository into `EchoLearning_WebApp`, the application was re-architected from a multi-daemon local inference stack (`llama.cpp` + `whisper.cpp` + `yt-dlp` + FastAPI/Uvicorn + Vite proxy) into a **unified Node.js/TypeScript full-stack web application** backed by **Google AI Studio Gemini Cloud models**, **built-in Node SQLite persistence**, and **deterministic client/server acoustic DSP**.

Alongside the cloud-native web port, targeted architectural refinements were implemented to solve real-world shadowing failure modes:

- **Hybrid Two-Phase + 5-Minute Tiered Shadowing Analysis** that eliminates reverse-proxy gateway timeouts while providing instant deterministic scoring and asynchronous Gemini coaching (native audio listening for `<= 5 min` takes; fast telemetry coaching for `> 5 min` takes).
- **End-to-End Multi-Lingual Support (`en`, `ja`, `zh-Hant`, `zh-Hans`)** across both the Live Contextual Dictionary and the Shadowing Performance Report (UI chrome, deterministic feedback, and Gemini coaching).
- **Robust Listen & Repeat Range Playback** powered by continuous-only sentence selection, a deterministic YouTube range state machine, and gesture-safe microphone pre-warming.
- **Long-Form (10–60+ Minute) Simultaneous Shadowing Reliability** via compressed Opus uploads, client-side PCM acoustics, memory-bounded banded DP alignment, WebSocket Live ASR auto-rollover, and keep-alive heartbeats.

Compared against the upstream repository baseline (`921ce7a`), the codebase delta comprises **13 added files**, **5 removed files**, and **44 modified files**.

---

## 1. New Features and Functions

### 1.1 Unified Node.js / TypeScript Full-Stack WebApp Server
- **Files:** `server.ts`, `server/config.ts`, `server/db.ts`, `server/gemini.ts`, `server/acoustics.ts`, `server/liveAsr.ts`
- Replaces the multi-process local daemon architecture with a single Express 5 HTTP + WebSocket server running on port `3000`.
- In development (`npm run dev`), Express mounts `vite.middlewares` directly (`middlewareMode: true`) so frontend assets, REST endpoints (`/api/*`), and WebSocket ASR (`/api/shadowing/live`) share one port without proxy hops.
- In production (`npm run build && npm start`), Express serves the compiled static SPA from `dist/` alongside the full API and WebSocket layer.

### 1.2 Google AI Studio Gemini Cloud Multi-Model Routing
- **Files:** `server/config.ts`, `server/gemini.ts`
- Replaces local GGUF (`Qwen3.5-9B`) and Whisper (`ggml-large-v3-turbo`) models with purpose-matched Gemini models invoked strictly server-side using `GEMINI_API_KEY` (or `GOOGLE_API_KEY`) via `@google/genai`:

| Capability | Default Model ID | API Version / Mode | Notes |
| --- | --- | --- | --- |
| Direct YouTube Audio Transcription, Furigana & Key Vocab | `gemini-4-hydrogen` | Default SDK (`MEDIA_RESOLUTION_LOW`) | Configurable `ThinkingLevel` (`medium` / `high`) |
| Real-Time Streaming ASR (Simultaneous Shadowing) | `gemini-3.5-transcribe-live` | `v1beta` Live API WebSocket | Streams 16 kHz mono PCM16 with VAD |
| Batch Post-Recording Audio Transcription | `gemini-3.5-transcribe` | Default SDK (`generateContent`) | 60s timeout; Gemini Files API for `> 10 MB` |
| Native-Audio Shadowing Coaching (`<= 5 min`) | `gemini-4-hydrogen` | Default SDK (`ThinkingLevel.MEDIUM`) | Listens directly to learner audio; 60s timeout |
| Contextual Dictionary & Fast Telemetry Coaching (`> 5 min` / fallback) | `gemini-3.1-flash-lite` | Default SDK (JSON schema output) | Auto-normalizes deprecated `gemini-3.5-flash-lite` |
| Reference Word Pronunciation TTS | `gemini-3.8-flash-lite-tts` | `v1beta` (`responseModalities: ['AUDIO']`) | Prebuilt voices: `Aoede` (`ja`), `Kore` (`en`) |

- Includes exponential backoff retry handling (`withGeminiRetry`), structured typed error classes (`GeminiConfigError`, `GeminiQuotaError`, `GeminiYouTubeError`, `GeminiApiError`), and automatic Gemini Files API upload + remote file deletion (`finally`) when audio payloads exceed `10 MB`.

### 1.3 Direct YouTube Audio Transcription with NDJSON Streaming & Thinking Depth
- **Endpoint:** `POST /api/transcript/fetch` (`server.ts`, `server/gemini.ts`)
- Eliminates `yt-dlp` and local Whisper decoding by passing validated YouTube URLs directly to `gemini-4-hydrogen` as multimodal `fileData` (`video/mp4`) with `MEDIA_RESOLUTION_LOW`.
- Enforces a strict YouTube hostname allowlist (`youtube.com`, `www.youtube.com`, `m.youtube.com`, `youtu.be`, `music.youtube.com`) and resolves real titles/authors via YouTube oEmbed.
- Streams real-time stage progress events (`validating`, `analyzing`, `complete`, `error`) as newline-delimited JSON (`application/x-ndjson`) and supports cache-first SQLite retrieval (`force_refresh` bypasses cache).
- Supports runtime switching of YouTube transcription reasoning depth (`medium` vs. `high`) via `PUT /api/system/settings` and the header settings dialog.
- Generates Japanese Furigana (`<ruby>` markup), contextual translations, and per-segment `keyVocab` highlights.

### 1.4 Real-Time Gemini Live ASR WebSocket Bridge with Session Rollover
- **Endpoint:** `WS /api/shadowing/live` (`server/liveAsr.ts`, `src/components/ShadowingStudio.tsx`)
- Bridges browser 16 kHz mono PCM16 audio streams over WebSocket to Gemini Live API (`gemini-3.5-transcribe-live`) with configurable `language` and `silence_ms` VAD parameters.
- Emits `ready`, `transcript` (interim & final), `final`, `warning`, and `error` messages back to the browser.
- Implements **automatic Live session rollover** (`MAX_SESSION_ROLLOVERS = 8`): when a Gemini Live WebSocket session approaches its time limit during long simultaneous shadowing, the server transparently commits accumulated text and opens a fresh Live session so 60+ minute shadowing runs continue uninterrupted.
- Includes repetition-loop sanitization (`cleanLiveRepetition`) and falls back gracefully to the browser Web Speech API if Live ASR is unavailable.

### 1.5 Hybrid Two-Phase + 5-Minute Tiered Shadowing Analysis
- **Endpoints:** `POST /api/shadowing/analyze` (Phase 1) and `POST /api/shadowing/coach` (Phase 2) (`server.ts`, `server/acoustics.ts`, `server/gemini.ts`, `src/App.tsx`, `src/components/ShadowingStudio.tsx`, `src/components/PerformanceReport.tsx`)
- Decouples fast deterministic acoustic evaluation from slower LLM coaching to eliminate HTTP gateway timeouts:
  - **Phase 1 — Instant Deterministic Evaluation (`defer_coaching=true`):**
    - Transcribes audio when needed via `gemini-3.5-transcribe` (or reuses high-coverage Live ASR transcript).
    - Computes deterministic 4-pillar scores (`Content Accuracy`, `Pronunciation`, `Fluency & Pacing`, `Prosody & Rhythm`) using mode-adaptive weights (Listen & Repeat: `30/30/20/20`; Simultaneous: `25/20/30/25`), hard diagnostic validation gates (`no_speech`, `too_short`, `hallucination_filtered`, `decode_error`), clipping warnings, speaker-normalized semitone pitch spread (`f0StdSt`), and word-diff alignment.
    - Persists the audio recording and baseline report to SQLite and returns immediately with `coachingStatus: "pending"` and `coachingTier: "native_audio" | "telemetry"`.
  - **Phase 2 — Background Tiered AI Coaching (`POST /api/shadowing/coach`):**
    - Triggered automatically by the frontend after Phase 1 renders, using a **5-minute (`300s`) threshold** (`NATIVE_AUDIO_COACHING_MAX_SEC = 300`):
      - **Takes `<= 5 minutes` (`native_audio` tier):** Sends the saved audio recording to `gemini-4-hydrogen` (`ThinkingLevel.MEDIUM`, 60s timeout) for direct phoneme, pitch-accent, and intonation coaching. If native audio coaching fails or times out, the server automatically falls back to `gemini-3.1-flash-lite` telemetry coaching and returns a localized fallback notice.
      - **Takes `> 5 minutes` (`telemetry` tier):** Routes directly to `gemini-3.1-flash-lite` (25s timeout) using acoustic telemetry and top word-diff hot spots for fast, reliable coaching without uploading multi-megabyte audio for LLM listening.
    - Merges coaching into the persisted SQLite history record (`audio_coaching_json`) and updates the report live. If Phase 2 fails, the deterministic baseline remains usable with an inline **Retry AI Coaching** button.

### 1.6 Multi-Lingual Live Dictionary & Shadowing Analysis Report
- **Supported Locales (`UiLocale`):** English (`en`), Japanese (`ja`), Traditional Chinese (`zh-Hant`), Simplified Chinese (`zh-Hans`).
- **Live Contextual Dictionary (`src/components/DictionaryPopover.tsx`, `server/gemini.ts`, `server.ts`, `src/App.tsx`):**
  - All popover labels, section headers, buttons, and status messages are localized via `DICT_COPY`.
  - `POST /api/dictionary/lookup` accepts `uiLocale` and instructs `gemini-3.1-flash-lite` to output `contextualMeaning`, `definitions`, `notes`, and `pitchAccentOrStress` in the user's selected UI language while keeping target-language forms (`word`, `lemma`, `reading`, `ipa`) intact.
  - Persistent SQLite cache keys include `uiLocale` (`${language}:${word}:${uiLocale}:${sentenceHash}`) so language variants never overwrite each other.
  - Switching the UI language while a dictionary popover is open automatically re-fetches the active word in the newly selected language.
- **Shadowing Analysis Report (`src/components/PerformanceReport.tsx`, `server/acoustics.ts`, `server/gemini.ts`, `src/App.tsx`):**
  - All report headings, pillar descriptions, telemetry labels, diff legends/tooltips, methodology notes, 1-1-1 drill instructions, and coaching notices are localized via `REPORT_COPY`.
  - Deterministic acoustic feedback, hard-gate explanations, and baseline drills in `server/acoustics.ts` are generated directly in `uiLocale`.
  - Both native-audio and telemetry Gemini coaching prompts enforce output in `uiLocale`.
  - If a user switches UI language while viewing an existing report generated in another locale, a **"Regenerate in [Language]"** button appears to re-run Phase 2 coaching in the newly selected language.

### 1.7 Gemini TTS Reference Pronunciation & SQLite Audio Cache
- **Endpoint:** `POST /api/tts/pronounce` (`server.ts`, `server/gemini.ts`, `server/db.ts`)
- Synthesizes reference word/phrase audio using `gemini-3.8-flash-lite-tts` (`Aoede` for Japanese, `Kore` for English) and caches base64 audio + MIME type in SQLite (`tts_cache`) keyed by `(language, normalized_text)`.
- Integrated into `DictionaryPopover` ("Listen") and `PerformanceReport` (clicking substituted/omitted words in the transcript diff or "Hear Model" on pronunciation cards), with automatic browser `window.speechSynthesis` fallback if TTS is offline.

### 1.8 Continuous-Only Sentence Range Selection
- **Files:** `src/utils/segmentSelection.ts`, `src/components/TranscriptReader.tsx`, `src/App.tsx`
- Implements a pure state reducer (`resolveContinuousSelection`, `applyContinuousSegmentSelection`) guaranteeing that Listen & Repeat practice targets always form a single contiguous sentence block:
  - Clicking an unselected adjacent sentence extends the range (`min - 1` or `max + 1`).
  - `Shift+Click` spans a contiguous range from the anchor sentence to the clicked sentence.
  - Clicking a non-adjacent sentence starts a fresh single-sentence selection anchored there.
  - Clicking either boundary of a multi-sentence range shrinks it; clicking an interior sentence trims the range to `[start..clicked]` (or collapses to a single sentence when only one is selected).
- Displays a localized continuous-selection scope badge (`00:19.5 – 00:44.5 · N sentences`) and helper guidance in `TranscriptReader`.

### 1.9 Zero-Native-Build SQLite Persistence (`node:sqlite`)
- **File:** `server/db.ts`
- Uses Node.js 22+ built-in `node:sqlite` (`DatabaseSync`) in WAL mode—requiring zero C++ native addon compilation—while remaining schema-compatible with `adk_backend/db.py`.
- Stores `materials`, `segments` (including `furigana`, `translation`, `key_vocab_json`), `vocabulary`, `history_reports` (including `audio_coaching_json`), `dictionary_cache`, `tts_cache`, and `settings`.
- Performs idempotent `ALTER TABLE` schema migrations at startup, validates recording IDs against `SAFE_ID_REGEX` to block path traversal, supports multi-format recordings (`.wav`, `.webm`, `.mp4`, `.ogg`), and provides `POST /api/v1/localStorage-import` for one-time migration of legacy browser data.

### 1.10 Gemini Cloud Status & Runtime Settings Dialog
- **Endpoints:** `GET /api/system/status`, `PUT /api/system/settings` (`server.ts`, `src/App.tsx`)
- Replaces local Llama/Whisper process monitoring and server shutdown controls with a Gemini Cloud status dialog showing live API key configuration state, active model assignments across all 5 Gemini roles, SQLite readiness, and a Thinking Depth selector (`medium` / `high`).

---

## 2. Implemented Refinements

### 2.1 Listen & Repeat Shadowing Overhaul
Investigated and resolved multiple compounding issues that caused Listen & Repeat to play from `00:00`, skip selected sentences, fail to stop at the end boundary, or fail to start recording automatically:

1. **Eliminated Non-Contiguous Gaps & Hidden `00:00` Default:**
   - Replaced free-form multi-select toggling with `applyContinuousSegmentSelection`, preventing disjoint ranges (e.g., sentences 2 and 5) from producing unintended middle playback.
   - Auto-initializes the default active range to the first transcript segment (`segments[0]`) whenever a material loads, preventing silent fallback to `00:00`.
2. **Deterministic Single-Source-of-Truth YouTube Range Playback (`YouTubePlayer.tsx`):**
   - Removed the split `autoPauseAtSec` / `autoPauseTriggerCount` prop-driven effect that suffered from React render-cycle races and stale boundary checks.
   - Introduced an imperative `playSegmentRange(startSec, endSec, onComplete)` handle backed by an internal `RangePlaybackSession` state machine (`START_THEN_SEEK` → `SEEKING` → `PLAYING_RANGE`).
   - **Cold-Start Unstarted Video Fix:** When the YouTube IFrame is in `UNSTARTED` or `CUED` state (`-1` / `5`), calling `seekTo()` before playback begins can deadlock or reset to `0`. The state machine mutes briefly during `START_THEN_SEEK`, calls `playVideo()`, waits for playback initialization, performs the exact `seekTo(startSec, true)`, restores the user's mute state, and only arms the end-boundary check once the playhead settles inside `[startSec - 0.5, endSec]`.
   - **50 ms High-Precision Stop & Completion:** Polls `getCurrentTime()` every `50 ms` while `PLAYING_RANGE` is active, pauses cleanly at `endSec - 0.04` (or on `YTState.ENDED`), cancels cleanly on manual pause or unload, and includes an anti-deadlock escape guard.
3. **Gesture-Safe Microphone & `AudioContext` Pre-Warming (`ShadowingStudio.tsx`):**
   - Browsers reject `navigator.mediaDevices.getUserMedia()` and suspend `AudioContext` if invoked asynchronously several seconds after a user click (i.e., after the target YouTube clip finishes playing).
   - Clicking **"Record Yourself"** in Listen & Repeat mode now acquires the microphone stream (`prewarmedStreamRef`) and unlocks `AudioContext` (`prewarmedAudioCtxRef`) immediately inside the click gesture, then hands off to `playSegmentRange(...)`. When the video stops at `endSec`, recording begins automatically and reliably without permission or autoplay failures.

### 2.2 Long-Form (10–60+ Minute) Simultaneous Shadowing Reliability
1. **Compressed Audio Upload & Client-Side DSP Telemetry (`src/utils/audio.ts`, `src/components/ShadowingStudio.tsx`):**
   - Uncompressed 16 kHz mono WAV grows at ~1.92 MB/min (~58 MB for 30 min), exceeding upload/proxy ceilings.
   - Added `computeFullPcmAcoustics()` in `src/utils/audio.ts` to compute exact RMS energy, clipping ratio, pause counts, and bounded 60–400 Hz autocorrelation F0 pitch contours (`f0StdSt`, `pitchContour`) directly from in-browser PCM buffers.
   - When the WAV payload would exceed `12 MB`, the client automatically uploads the compact `MediaRecorder` WebM/Opus (or MP4/Ogg) blob alongside the serialized `client_acoustics_json`, keeping 30–60 minute sessions well under the `30 MiB` Multer limit while preserving exact acoustic scoring.
2. **Memory-Bounded Banded DP Word Alignment (`server/acoustics.ts`):**
   - Exact Levenshtein alignment (`O(m × n)`) scales poorly on multi-thousand-word transcripts.
   - `alignWords()` uses exact DP for `m × n <= 250,000` and automatically switches to **banded DP backed by flat `Int32Array` buffers** (`band = max(48, abs(m - n) + 40)`), aligning 10–60 minute transcripts in `< 25 ms` and `< 4 MB` RAM.
3. **Upload Limits, Keep-Alive Heartbeat & Proxy Timeout Diagnostics:**
   - Raised Multer upload ceiling to `30 MiB` with structured JSON `413` responses (`LIMIT_FILE_SIZE`) and added JSON `404` / `500` error middleware for all `/api/*` routes so API errors never leak HTML error pages.
   - Added a 3-minute `GET /api/health` keep-alive heartbeat during active simultaneous recording to prevent idle container/proxy sleep.
   - Hardened `ShadowingStudio.tsx` response parsing to detect non-JSON/HTML proxy timeout pages (`<!doctype html>`) and surface clear actionable diagnostics instead of cryptic JSON parse crashes.

### 2.3 Server Runtime, Port Routing & AI Studio Compatibility
- **AI Studio Port Guard (`server/config.ts`):** AI Studio preview proxies inject `PORT=8080` while expecting the Node dev server to listen on `3000`. `resolveServerPort()` guards against `PORT=8080` (defaulting to `3000`) while honoring explicit `--port <N>` CLI flags or `APP_PORT`.
- **Vite Configuration Cleanup (`vite.config.ts`):** Removed the legacy `/api` and `/mcp` dev proxy rules (now served directly by Express) and added `ws: false` when `DISABLE_HMR=true`.
- **TypeScript & Packaging (`package.json`, `tsconfig.json`):** Updated `npm run dev` to `NODE_ENV=development tsx server.ts`, `npm start` to `node server.ts`, added `"node"` to `tsconfig.json` `types`, and installed `@google/genai`, `express`, `multer`, `ws`, `dotenv`, `tsx`, and corresponding `@types/*`.

### 2.4 Frontend Stability, Rendering & Metadata Fixes
- **Duplicate React Key Fix (`src/services/storage.ts`, `src/App.tsx`):** Resolved the React console error (`Encountered two children with the same key ... BKVDdL1InsA`) by adding `dedupeMaterialsById()` on both `loadCustomVideos()` and `saveCustomVideos()` plus state deduplication when adding/loading materials.
- **NDJSON Stream Trailing-Buffer Flush (`src/App.tsx`):** Added final buffer flushing after `reader.read()` ends in `/api/transcript/fetch` so the closing `complete` JSON line is always processed even without a trailing newline.
- **Responsive Header & HTML Meta (`index.html`, `src/index.css`):** Updated `<title>`, `<meta name="description">`, and OpenGraph tags to reflect Gemini Cloud architecture; renamed `.shutdown-label` to `.status-label` in `src/index.css` to match the updated header status button.

### 2.5 Python ADK Backend & Operational Script Modernization
- Retained and modernized the `adk_backend/` package and shell scripts for standalone Python/FastMCP usage:
  - Replaced local `litellm`, `yt-dlp`, `llama-server`, and `whisper-server` integrations with `google-genai` and `websockets`.
  - Ported deterministic acoustics into `adk_backend/tools/acoustics_tools.py`, centralized Gemini SDK retry/client logic in `adk_backend/services/gemini_client.py`, and added Gemini Live ASR in `adk_backend/services/live_asr.py`.
  - Added automated migration tests (`tests/test_gemini_migration.py`) and a live verification script (`scripts/smoke_test_gemini.py`).
  - Removed obsolete local-model download and daemon startup scripts and updated `README.md` and `.env.example`.

---

## 3. Code and File Modifications

### 3.1 Added Files (13 Files)

| File Path | Layer | Purpose & Key Contents |
| --- | --- | --- |
| `server.ts` | WebApp Server | Express 5 + Vite dev middleware / static SPA production entry point; Multer 30 MiB uploads; all `/api/*` REST routes, JSON error/404 handlers, WebSocket Live ASR attachment, and graceful shutdown. |
| `server/config.ts` | WebApp Server | Environment/CLI port resolution (with AI Studio `8080 -> 3000` guard), Gemini model ID defaults & deprecated alias normalization, API key resolution, and SQLite/audio data path helpers. |
| `server/db.ts` | WebApp Server | Zero-native-build `node:sqlite` (`DatabaseSync`) WAL-mode persistence layer; schema initialization & idempotent migrations; CRUD for materials, segments, vocabulary, history reports, dictionary/TTS caches, settings, and multi-format audio files. |
| `server/gemini.ts` | WebApp Server | `@google/genai` client pool (`standard`, `v1beta` Live, `v1beta` TTS), retry/error classes, YouTube allowlist & oEmbed, direct YouTube audio transcription (`gemini-4-hydrogen`), multi-lingual dictionary (`gemini-3.1-flash-lite`), Gemini Files API upload/cleanup, batch ASR (`gemini-3.5-transcribe`), tiered native-audio (`<=5m`) vs. telemetry (`>5m`) coaching, and TTS synthesis (`gemini-3.8-flash-lite-tts`). |
| `server/acoustics.ts` | WebApp Server | TypeScript deterministic 4-pillar DSP scorer: 16-bit WAV parser, 60–400 Hz F0 pitch contour & semitone `f0StdSt`, active-speech RMS/pause/clipping metrics, exact + banded `Int32Array` DP word alignment, hard validation gates, 4-locale feedback templates, and `mergeAudioCoachingIntoReport`. |
| `server/liveAsr.ts` | WebApp Server | WebSocket server (`/api/shadowing/live`) bridging browser 16 kHz PCM16 streams to Gemini Live API (`gemini-3.5-transcribe-live`) with VAD config, repetition cleaning, and 8-rollover session continuity. |
| `src/utils/segmentSelection.ts` | Frontend | Pure continuous-only sentence range selection reducer (`resolveContinuousSelection`, `applyContinuousSegmentSelection`) preventing disjoint selection gaps for Listen & Repeat. |
| `adk_backend/services/__init__.py` | Python Backend | Package initializer for shared Gemini cloud services. |
| `adk_backend/services/gemini_client.py` | Python Backend | Centralized Python Google AI Studio `google-genai` client, API key validation, and 429 retry logic. |
| `adk_backend/services/live_asr.py` | Python Backend | Python WebSocket streaming ASR client for Gemini Live API. |
| `adk_backend/tools/acoustics_tools.py` | Python Backend | Python deterministic 4-pillar acoustic analysis and alignment toolset replacing Whisper-coupled heuristics. |
| `scripts/smoke_test_gemini.py` | Scripts | Manual live smoke test verifying Gemini Cloud model connectivity using `GEMINI_API_KEY`. |
| `tests/test_gemini_migration.py` | Tests | Offline-safe unit & integration test suite verifying the Gemini Cloud migration. |

### 3.2 Removed Files (5 Files)

| File Path | Reason for Removal |
| --- | --- |
| `adk_backend/tools/whisper_tools.py` | Replaced by Gemini Cloud ASR (`gemini-3.5-transcribe` / Live API) and deterministic `acoustics_tools.py`. |
| `scripts/download_models.sh` | No longer needed after removing local GGUF (`Qwen3.5-9B`) and Whisper (`ggml-large-v3-turbo`) model weights. |
| `scripts/start_llama.sh` | Local `llama.cpp` inference server eliminated. |
| `scripts/start_whisper.sh` | Local `whisper.cpp` ASR server eliminated. |
| `package-lock.json` | Cleaned during Node.js dependency modernization (`package.json` / `bun.lock`). |

### 3.3 Modified Files (44 Files)

#### Frontend Application (10 Files)

| File Path | Key Changes |
| --- | --- |
| `src/App.tsx` | Added Gemini Cloud status & Thinking Depth modal; wired continuous-only sentence selection + anchor tracking and default segment auto-selection; replaced split `autoPauseAtSec` props with `playerRef.playSegmentRange(...)`; implemented Phase 2 async `/api/shadowing/coach` background enrichment + retry/regenerate-in-locale handler; propagated `uiLocale` across dictionary & reports with auto re-fetch on locale switch; deduplicated materials; fixed NDJSON trailing-buffer flush. |
| `src/components/YouTubePlayer.tsx` | Added imperative `playSegmentRange(startSec, endSec, onComplete)` backed by deterministic `RangePlaybackSession` state machine (`START_THEN_SEEK` → `SEEKING` → `PLAYING_RANGE`), cold-start muted seek protection, 50 ms end-boundary stop, `YTState.ENDED` completion, anti-deadlock guard, and manual-pause cancellation. |
| `src/components/ShadowingStudio.tsx` | Integrated Gemini Live ASR WebSocket streaming + Web Speech fallback; added `computeFullPcmAcoustics` + automatic compressed WebM/Opus upload for `> 12 MB` WAV takes; added 3-min `/api/health` keep-alive; switched to Phase 1 `defer_coaching=true` uploads with HTML/proxy error diagnostics; implemented gesture-safe mic & `AudioContext` pre-warming (`prewarmedStreamRef` / `prewarmedAudioCtxRef`) for Listen & Repeat auto-recording; propagated `ui_locale`. |
| `src/components/TranscriptReader.tsx` | Updated selection UX to continuous-only range highlighting (`border-l-4`), Shift+Click range spanning, localized Practice Scope timestamp pill (`00:19.5 – 00:44.5 · N sentences`), and 4-locale helper hints/tooltips. |
| `src/components/DictionaryPopover.tsx` | Added full 4-locale UI localization (`DICT_COPY` for `en`, `ja`, `zh-Hant`, `zh-Hans`), Gemini TTS `/api/tts/pronounce` playback with `speechSynthesis` fallback, Escape-key handling, and responsive mobile bottom-sheet behavior. |
| `src/components/PerformanceReport.tsx` | Added full 4-locale report localization (`REPORT_COPY`), Phase 2 coaching loading/completed/failed states with **Retry AI Coaching** and **Regenerate in [Language]** buttons, native-audio vs. telemetry coaching source badges, Gemini TTS clickable word-diff & "Hear Model" playback, and localized 1-1-1 drill guidance. |
| `src/utils/audio.ts` | Added client-side PCM acoustic DSP (`computeFullPcmAcoustics`: RMS, clipping, pause counts, 60–400 Hz autocorrelation F0 & semitone `f0StdSt`), `float32ToInt16Bytes` for Live ASR streaming, and WAV/base64 encoding utilities. |
| `src/services/storage.ts` | Added `dedupeMaterialsById()` to `loadCustomVideos()` and `saveCustomVideos()` to prevent duplicate material keys in React lists. |
| `src/types.ts` | Added `UiLocale`, `ThinkingLevel`, `GeminiModelsConfig`, `KeyVocabItem`, `AudioPhonemeIssue`, `AudioCoachingFeedback`, and report fields (`coachingStatus`, `coachingTier`, `coachingError`, `coachingSource`, `uiLocale`, `audioCoaching`, `phoneme_issues`, `rhythm_and_intonation_notes`, `top_2_actionable_drills`, `encouragement`). |
| `src/index.css` | Renamed responsive header class `.shutdown-label` → `.status-label`. |

#### Root Configuration & Documentation (7 Files)

| File Path | Key Changes |
| --- | --- |
| `package.json` | Updated `dev` (`NODE_ENV=development tsx server.ts`) and `start` (`node server.ts`); added `@google/genai`, `express`, `multer`, `ws`, `dotenv`, `tsx`, and `@types/express`, `@types/multer`, `@types/ws`. |
| `vite.config.ts` | Removed legacy `/api` and `/mcp` dev proxies (now handled directly by `server.ts`); added `ws: false` when `DISABLE_HMR=true`. |
| `tsconfig.json` | Added `"node"` to compiler `types` for server-side TypeScript support. |
| `index.html` | Updated `<title>`, `<meta name="description">`, `og:title`, and `og:description` to reflect Google AI Studio Gemini Cloud capabilities. |
| `.env.example` | Replaced local Llama/Whisper URLs and model paths with `GEMINI_API_KEY` and optional Gemini model / thinking-level / port overrides. |
| `README.md` | Replaced legacy local-model documentation with concise Gemini Cloud architecture, AI Studio Build / Node.js 22+ quick start, rate-limit protection, FastMCP, and verification docs. |
| `bun.lock` | Updated lockfile to match modernized Node.js dependencies. |

#### Python `adk_backend/` (19 Files)

| File Path(s) | Key Changes |
| --- | --- |
| `adk_backend/config.py`, `adk_backend/requirements.txt`, `adk_backend/pyproject.toml` | Replaced `LLAMA_*` / `WHISPER_*` / `MODELS_DIR` config and `litellm`/`yt-dlp` dependencies with `GEMINI_*` model routing, `get_gemini_api_key()`, and `websockets`. |
| `adk_backend/agents/__init__.py`, `runner.py`, `dictionary_agent.py`, `shadowing_agent.py`, `transcript_agent.py` | Migrated all ADK agents from local Llama/Whisper calls to Google AI Studio Gemini models and structured outputs. |
| `adk_backend/routes/health_routes.py`, `dictionary_routes.py`, `shadowing_routes.py`, `storage_routes.py`, `transcript_routes.py` | Updated health checks to report Gemini + SQLite status; added persistent SQLite L2 caching on dictionary lookups; migrated transcript fetch to direct YouTube multimodal ingestion; streamlined storage routes; wired Gemini coaching and Live ASR routes. |
| `adk_backend/db.py`, `main.py`, `mcp_server.py` | Extended SQLite schema for `dictionary_cache`, `audio_coaching_json`, and `key_vocab_json`; updated startup/lifespan checks and FastMCP tool definitions for Gemini Cloud. |
| `adk_backend/models/schemas.py`, `adk_backend/schemas/shadowing_schemas.py`, `adk_backend/schemas/transcript_schemas.py` | Added Pydantic fields for Gemini audio coaching, key vocabulary, and thinking depth. |
| `adk_backend/tests/test_integration.py` | Updated backend integration tests for Gemini Cloud configuration. |

#### Scripts & Test Suite (8 Files)

| File Path(s) | Key Changes |
| --- | --- |
| `scripts/install.sh`, `setup.sh`, `start.sh`, `stop.sh`, `uninstall.sh` | Removed local `llama.cpp` / `whisper.cpp` installation, model downloads, and daemon management; updated workflows for Gemini API key setup and clean startup/teardown. |
| `tests/test_acoustics_mcp.py`, `tests/test_backend_core.py` | Updated deterministic acoustics, storage, and route unit tests to align with the Gemini Cloud backend and removed local-server assumptions. |

---

## 4. Implementation Overview

### 4.1 System Architecture

```text
+-------------------------------------------------------------------------+
|                    Browser React SPA (Vite + Tailwind)                  |
|  App.tsx · YouTubePlayer · TranscriptReader · ShadowingStudio           |
|  DictionaryPopover · PerformanceReport · segmentSelection · audio DSP   |
+---------------------+----------------------------+----------------------+
                      | REST (/api/*, NDJSON)      | WS (/api/shadowing/live)
                      v                            v
+-------------------------------------------------------------------------+
|               Unified Node.js Server (server.ts, Port 3000)             |
|  Express 5 · Vite Middleware (dev) / dist/ (prod) · Multer (30 MiB)     |
|                                                                         |
|  +-----------------+  +--------------------+  +----------------------+  |
|  | server/db.ts    |  | server/acoustics.ts|  | server/liveAsr.ts    |  |
|  | node:sqlite WAL |  | 4-Pillar DSP +     |  | 16kHz PCM16 Bridge + |  |
|  | + Audio Storage |  | Banded DP Aligner  |  | 8x Session Rollover  |  |
|  +-----------------+  +--------------------+  +-----------+----------+  |
|                                                           |             |
|  +--------------------------------------------------------+----------+  |
|  |                     server/gemini.ts (@google/genai)              |  |
|  |  Retry Policy · Files API (>10 MB) · Multi-Locale Prompts         |  |
|  +-------------------------------------------------------------------+  |
+------------------------------------+------------------------------------+
                                     | Server-Side GEMINI_API_KEY
                                     v
+-------------------------------------------------------------------------+
|                   Google AI Studio Gemini Cloud API                     |
|  gemini-4-hydrogen            (YouTube Transcript + <=5m Audio Coach)   |
|  gemini-3.5-transcribe-live   (Real-Time Simultaneous ASR WebSocket)    |
|  gemini-3.5-transcribe        (Batch Audio Transcription)               |
|  gemini-3.1-flash-lite        (Dictionary + >5m Telemetry Coach)        |
|  gemini-3.8-flash-lite-tts    (Reference Pronunciation Audio)           |
+-------------------------------------------------------------------------+
```

### 4.2 Hybrid Two-Phase + 5-Minute Tiered Shadowing Analysis Flow

```text
User stops recording (ShadowingStudio.tsx)
  │
  ├─► Compute client PCM acoustics (computeFullPcmAcoustics)
  ├─► If WAV > 12 MB: upload compressed WebM/Opus + client_acoustics_json
  │   Else: upload 16 kHz mono WAV
  │
  ▼  [Phase 1: POST /api/shadowing/analyze (defer_coaching=true, ui_locale)]
  ├─► Batch ASR (gemini-3.5-transcribe) if needed; else reuse Live ASR text
  ├─► Deterministic 4-pillar DSP + Banded DP Word Diff (server/acoustics.ts)
  ├─► Save audio file + baseline report to SQLite (server/db.ts)
  └─► Return immediately (<2s) with coachingStatus="pending" & coachingTier
        │
        ▼  (Report renders immediately in PerformanceReport.tsx)
        │
  ▼  [Phase 2: POST /api/shadowing/coach (recordingId, report, uiLocale)]
  ├─► durationSec <= 300s (5 min) AND audio file present?
  │     ├─ YES ──► gemini-4-hydrogen (Native Audio, ThinkingLevel.MEDIUM, 60s)
  │     │            └─ On timeout/error ──► Auto-fallback to gemini-3.1-flash-lite
  │     └─ NO  ──► gemini-3.1-flash-lite (Fast Telemetry + Word-Diff Hot Spots, 25s)
  ├─► Merge coaching into report & update SQLite history_reports.audio_coaching_json
  └─► Frontend updates report live (or shows Retry AI Coaching on error)
```

### 4.3 Listen & Repeat Playback & Auto-Recording State Machine

```text
1. Selection (TranscriptReader.tsx + segmentSelection.ts)
   User clicks / Shift+Clicks transcript rows
     └─► applyContinuousSegmentSelection() enforces single contiguous span [startSec..endSec]

2. Trigger ("Record Yourself" in ShadowingStudio.tsx)
   Inside click user gesture:
     ├─► Pre-warm getUserMedia() stream  (prewarmedStreamRef)
     ├─► Unlock AudioContext             (prewarmedAudioCtxRef)
     └─► Call playerRef.playSegmentRange(startSec, endSec, onComplete)

3. YouTubePlayer.tsx RangePlaybackSession State Machine
   ├─► If player UNSTARTED/CUED (-1 / 5):
   │     START_THEN_SEEK (mute -> playVideo -> wait active -> seekTo(startSec) -> restore mute)
   ├─► Else:
   │     SEEKING (seekTo(startSec, true) -> playVideo)
   └─► Once playhead in [startSec - 0.5, endSec]:
         PLAYING_RANGE (50 ms interval)
           ├─► Playhead >= endSec - 0.04 OR YTState.ENDED
           │     └─► pauseVideo() -> fire onComplete() ONCE
           └─► Manual user pause / unmount
                 └─► Cancel session (release pre-warmed mic, do NOT auto-record)

4. Automatic Recording Handoff (onComplete)
   └─► ShadowingStudio starts MediaRecorder + PCM capture immediately using pre-warmed mic
```

### 4.4 Multi-Lingual Data & Cache Architecture

- **Frontend Locale State:** `uiLocale` (`'en' | 'ja' | 'zh-Hant' | 'zh-Hans'`) is persisted in user preferences and passed down to `TranscriptReader`, `DictionaryPopover`, `ShadowingStudio`, and `PerformanceReport`.
- **Dictionary Cache Isolation:** `server.ts` computes `dictionary_cache.cache_key` as:
  ```text
  ${language}:${normalizedWord}:${uiLocale}:${sha256(sentence)}
  ```
  Ensuring cached Traditional Chinese, Simplified Chinese, Japanese, and English definitions coexist cleanly without collisions.
- **Report Re-Localization:** Each report records its `uiLocale`. When `report.uiLocale !== currentUiLocale`, `PerformanceReport` renders all static UI elements in the new locale immediately and surfaces a **Regenerate in [Language]** action that calls `POST /api/shadowing/coach` with the new `uiLocale` and updates the saved SQLite report.

### 4.5 Node.js Server API & WebSocket Surface (`server.ts`, `server/liveAsr.ts`)

| Method / Protocol | Path | Purpose |
| --- | --- | --- |
| `GET` | `/api/health` | Liveness, Gemini key status, SQLite readiness, active models, and `thinkingLevel` |
| `GET` | `/api/system/status` | Detailed Gemini Cloud & database configuration status for header dialog |
| `PUT` | `/api/system/settings` | Persist runtime settings (e.g., `thinkingLevel`: `medium` \| `high`) |
| `POST` | `/api/transcript/fetch` | Cache-first YouTube audio transcription + Furigana + key vocab (NDJSON stream) |
| `POST` | `/api/transcript/retokenize` | Re-tokenize edited transcript segments |
| `POST` | `/api/dictionary/lookup` | Multi-lingual contextual dictionary lookup with SQLite L2 cache |
| `POST` | `/api/tts/pronounce` | Gemini TTS reference pronunciation with SQLite `tts_cache` |
| `WS` | `/api/shadowing/live` | Real-time 16 kHz PCM16 streaming ASR via Gemini Live API (with auto-rollover) |
| `POST` | `/api/shadowing/transcribe` | Standalone batch audio transcription (`gemini-3.5-transcribe`) |
| `POST` | `/api/shadowing/analyze` | Phase 1 deterministic 4-pillar DSP scoring + audio persistence (optional inline or deferred coaching) |
| `POST` | `/api/shadowing/coach` | Phase 2 tiered Gemini coaching (`<=5m` native audio w/ fallback; `>5m` fast telemetry) |
| `POST` | `/api/shadowing/evaluate` | Legacy/compatibility evaluation endpoint |
| `GET / POST / DELETE` | `/api/materials`, `/api/materials/:videoId` | Persistent YouTube study library CRUD |
| `GET / POST / DELETE` | `/api/vocabulary`, `/api/vocabulary/:id` | Saved vocabulary deck CRUD |
| `GET / POST / DELETE` | `/api/history`, `/api/history/:id` | Shadowing session history & reports CRUD |
| `GET` | `/api/audio/:recordingId` | Safe multi-format audio playback streaming (`.wav`, `.webm`, `.mp4`, `.ogg`) |
| `POST` | `/api/v1/localStorage-import` | One-time import of legacy browser `localStorage` data into SQLite |

### 4.6 SQLite Schema Summary (`server/db.ts`)

| Table | Purpose |
| --- | --- |
| `materials` | Saved YouTube videos (`video_id`, metadata, language, duration, timestamps) |
| `segments` | Time-aligned transcript rows (`start_sec`, `end_sec`, `text`, `furigana`, `translation`, `key_vocab_json`) |
| `vocabulary` | Saved learner words (`word`, `lemma`, `reading`, `ipa`, `meaning`, context sentence, source video) |
| `history_reports` | Full shadowing assessment records (`recording_id`, 4-pillar scores, full `report_json`, `audio_coaching_json`) |
| `dictionary_cache` | Persistent locale-segmented contextual dictionary cache (`cache_key`, `response_json`) |
| `tts_cache` | Persistent Gemini TTS pronunciation cache (`cache_key`, `audio_base64`, `mime_type`) |
| `settings` | Key-value runtime preferences (including `thinking_level` and `localStorage` import marker) |
