import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import multer from 'multer';
import {
  GEMINI_FLASH_LITE_MODEL,
  GEMINI_HYDROGEN_MODEL,
  GEMINI_LIVE_MODEL,
  GEMINI_TRANSCRIBE_MODEL,
  GEMINI_TTS_MODEL,
  PROJECT_ROOT,
  SERVER_PORT,
  isGeminiConfigured,
} from './server/config.ts';
import {
  SAFE_ID_REGEX,
  clearHistoryReports,
  clearVocabItems,
  deleteHistoryReport,
  deleteMaterial,
  deleteVocabItem,
  getCachedDictionary,
  getCachedTts,
  getCounts,
  getMaterial,
  getRecordingInfo,
  getSettings,
  importLocalStorage,
  initDb,
  listHistoryReports,
  listMaterials,
  listVocabItems,
  saveAudioRecordingBytes,
  saveHistoryReport,
  saveMaterial,
  saveVocabItem,
  setCachedDictionary,
  setCachedTts,
  updateMaterialSegment,
  updateSettings,
} from './server/db.ts';
import {
  analyzeWavAcoustics,
  evaluateAcousticsAndAlignment,
  mergeAudioCoachingIntoReport,
  normalizeUiLocale,
} from './server/acoustics.ts';
import type { UiLocale, WavAcoustics } from './server/acoustics.ts';
import {
  GeminiApiError,
  GeminiConfigError,
  NATIVE_AUDIO_COACHING_MAX_SEC,
  extractYouTubeId,
  fetchYouTubeOembed,
  generateTieredShadowingCoaching,
  generateYouTubeShadowingMaterial,
  lookupDictionaryWithGemini,
  synthesizePronunciationWav,
  tokenizeSentence,
  transcribeAudioWithGemini,
} from './server/gemini.ts';
import { attachLiveAsrWebSocket } from './server/liveAsr.ts';

// Initialize SQLite WAL database on startup
initDb();

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '20mb' }));
app.use(express.urlencoded({ extended: true, limit: '20mb' }));

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 30 * 1024 * 1024, // 30 MiB cap (within Nginx 32M limit)
    files: 1,
    fieldSize: 5 * 1024 * 1024,
  },
});

function parseClientAcoustics(raw: unknown, fallbackDurationSec: number): WavAcoustics | null {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const clamp = (val: unknown, min: number, max: number, fb: number) => {
      const n = Number(val);
      return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : fb;
    };
    const pitchContour = Array.isArray(parsed.pitchContour)
      ? parsed.pitchContour
          .slice(0, 120)
          .map((v) => clamp(v, 0, 500, 0))
      : [];
    const durationSec = clamp(parsed.durationSec, 0, 7200, fallbackDurationSec);
    const rmsDb = clamp(parsed.rmsDb, -120, 0, -28);
    const isSilent = typeof parsed.isSilent === 'boolean' ? parsed.isSilent : rmsDb < -48;
    return {
      isValidWav: true,
      isSilent,
      durationSec,
      rmsDb,
      energyDb: clamp(parsed.energyDb ?? rmsDb, -120, 0, rmsDb),
      energyDynamicRangeDb: clamp(parsed.energyDynamicRangeDb, 0, 60, 12),
      pauseCount: Math.round(clamp(parsed.pauseCount, 0, 2000, 0)),
      silenceRatio: clamp(parsed.silenceRatio, 0, 1, isSilent ? 1 : 0.25),
      voicedFrames: Math.round(clamp(parsed.voicedFrames, 0, 100000, isSilent ? 0 : 25)),
      f0StdHz: clamp(parsed.f0StdHz, 0, 200, 18),
      f0StdSt: clamp(parsed.f0StdSt, 0, 24, 1.8),
      f0MedianHz: clamp(parsed.f0MedianHz, 0, 500, 165),
      pitchContour,
      peakClipRatio: clamp(parsed.peakClipRatio, 0, 1, 0),
      isClipped: Boolean(parsed.isClipped),
    };
  } catch {
    return null;
  }
}

function isWavBuffer(buf: Buffer): boolean {
  return (
    buf.length >= 44 &&
    buf.toString('ascii', 0, 4) === 'RIFF' &&
    buf.toString('ascii', 8, 12) === 'WAVE'
  );
}

function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function buildSystemStatus(req?: Request) {
  const settings = getSettings();
  const proto = req?.headers['x-forwarded-proto'] || 'http';
  const host = req?.headers.host || `127.0.0.1:${SERVER_PORT}`;
  return {
    geminiConfigured: isGeminiConfigured(),
    models: {
      youtube: GEMINI_HYDROGEN_MODEL,
      liveAsr: GEMINI_LIVE_MODEL,
      coaching: GEMINI_HYDROGEN_MODEL,
      dictionary: GEMINI_FLASH_LITE_MODEL,
      transcribe: GEMINI_TRANSCRIBE_MODEL,
      tts: GEMINI_TTS_MODEL,
    },
    youtubeThinkingLevel: settings.youtube_thinking_level,
    sqliteReady: true,
    tailscale: {
      installed: false,
      running: false,
      ip: '',
      hostname: '',
      enabled: settings.tailscale_enabled,
    },
    mcp: {
      stdioCommand: './scripts/start_mcp.sh',
      httpEndpoint: `${proto}://${host}/mcp`,
      httpEnabled: settings.mcp_http_enabled,
      stdioEnabled: settings.mcp_stdio_enabled,
    },
    counts: getCounts(),
  };
}

function sendErrorResponse(res: Response, err: unknown, fallbackMessage: string): void {
  if (err instanceof GeminiApiError) {
    const code =
      err.statusCode === 502 || err.statusCode === 503 || err.statusCode === 504
        ? 500
        : err.statusCode;
    res.status(code).json({ error: err.message, detail: err.message });
    return;
  }
  const message = err instanceof Error ? err.message : fallbackMessage;
  res.status(500).json({ error: message, detail: message });
}

// ---------------------------------------------------------------------------
// Health & System Status
// ---------------------------------------------------------------------------

app.get('/api/health', (_req, res) => {
  res.json({
    status: 'ok',
    runtime: 'nodejs',
    geminiConfigured: isGeminiConfigured(),
    sqliteReady: true,
    models: {
      youtube: GEMINI_HYDROGEN_MODEL,
      liveAsr: GEMINI_LIVE_MODEL,
      coaching: GEMINI_HYDROGEN_MODEL,
      dictionary: GEMINI_FLASH_LITE_MODEL,
      transcribe: GEMINI_TRANSCRIBE_MODEL,
      tts: GEMINI_TTS_MODEL,
    },
  });
});

app.get('/api/system/status', (req, res) => {
  res.json(buildSystemStatus(req));
});

app.get('/api/system/settings', (_req, res) => {
  res.json(getSettings());
});

app.post('/api/system/settings', (req, res) => {
  const body = req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};
  updateSettings(body);
  res.json(buildSystemStatus(req));
});

// ---------------------------------------------------------------------------
// Transcript Fetch (YouTube -> gemini-4-hydrogen, SQLite Cache-First + Async Jobs)
// ---------------------------------------------------------------------------

type TranscriptJobStage = 'queued' | 'metadata' | 'transcribing' | 'saving' | 'complete' | 'error';

interface TranscriptJob {
  videoId: string;
  preferredLanguage: 'en' | 'ja';
  thinkingLevel: 'medium' | 'high';
  stage: TranscriptJobStage;
  progress: number;
  message: string;
  title?: string;
  channel?: string;
  startedAt: number;
  updatedAt: number;
  finishedAt?: number;
  video?: Record<string, unknown>;
  error?: string;
  promise: Promise<Record<string, unknown>>;
}

const TRANSCRIPT_JOB_TTL_MS = 15 * 60 * 1000;
const transcriptJobs = new Map<string, TranscriptJob>();

function pruneFinishedTranscriptJobs(): void {
  const now = Date.now();
  for (const [id, job] of transcriptJobs.entries()) {
    if (
      (job.stage === 'complete' || job.stage === 'error') &&
      job.finishedAt &&
      now - job.finishedAt > TRANSCRIPT_JOB_TTL_MS
    ) {
      transcriptJobs.delete(id);
    }
  }
}

function isJobActive(job: TranscriptJob | undefined): job is TranscriptJob {
  return Boolean(
    job &&
      (job.stage === 'queued' ||
        job.stage === 'metadata' ||
        job.stage === 'transcribing' ||
        job.stage === 'saving')
  );
}

function computeJobDisplayProgress(job: TranscriptJob): number {
  if (job.stage === 'complete') return 100;
  if (job.stage === 'saving') return 92;
  if (job.stage === 'metadata' || job.stage === 'queued') return Math.max(18, job.progress);
  if (job.stage === 'transcribing') {
    const elapsedSec = Math.max(0, (Date.now() - job.startedAt) / 1000);
    // Smooth asymptotic ramp from 42% up to 88% during long High-Thinking jobs
    const ramp = Math.round(46 * (1 - Math.exp(-elapsedSec / 90)));
    return Math.min(88, 42 + ramp);
  }
  return job.progress;
}

function formatJobPayload(job: TranscriptJob, reattached = false): Record<string, unknown> {
  const now = Date.now();
  const elapsedSec = Math.max(0, Math.round(((job.finishedAt || now) - job.startedAt) / 1000));
  if (job.stage === 'complete') {
    return {
      status: 'complete',
      stage: 'complete',
      videoId: job.videoId,
      progress: 100,
      message: job.message,
      title: job.title,
      channel: job.channel,
      thinkingLevel: job.thinkingLevel,
      elapsedSec,
      cached: false,
      video: job.video || getMaterial(job.videoId),
    };
  }
  if (job.stage === 'error') {
    return {
      status: 'error',
      stage: 'error',
      videoId: job.videoId,
      progress: job.progress,
      error: job.error || job.message,
      message: job.error || job.message,
      title: job.title,
      channel: job.channel,
      thinkingLevel: job.thinkingLevel,
      elapsedSec,
    };
  }
  return {
    status: 'processing',
    stage: job.stage,
    videoId: job.videoId,
    progress: computeJobDisplayProgress(job),
    message: job.message,
    title: job.title,
    channel: job.channel,
    thinkingLevel: job.thinkingLevel,
    elapsedSec,
    reattached,
  };
}

function startOrGetTranscriptJob(params: {
  videoId: string;
  preferredLanguage: 'en' | 'ja';
  thinkingLevel: 'medium' | 'high';
}): { job: TranscriptJob; reattached: boolean } {
  pruneFinishedTranscriptJobs();
  const existing = transcriptJobs.get(params.videoId);
  if (isJobActive(existing)) {
    return { job: existing, reattached: true };
  }

  const now = Date.now();
  let resolveJob!: (val: Record<string, unknown>) => void;
  let rejectJob!: (err: unknown) => void;
  const promise = new Promise<Record<string, unknown>>((resolve, reject) => {
    resolveJob = resolve;
    rejectJob = reject;
  });
  // Prevent unhandled rejection if no caller is actively awaiting the promise
  promise.catch(() => {});

  const job: TranscriptJob = {
    videoId: params.videoId,
    preferredLanguage: params.preferredLanguage,
    thinkingLevel: params.thinkingLevel,
    stage: 'metadata',
    progress: 20,
    message: 'Fetching YouTube video metadata...',
    startedAt: now,
    updatedAt: now,
    promise,
  };

  transcriptJobs.set(params.videoId, job);

  void (async () => {
    try {
      const meta = await fetchYouTubeOembed(params.videoId);
      job.title = meta.title;
      job.channel = meta.channel;
      job.stage = 'transcribing';
      job.progress = 42;
      job.updatedAt = Date.now();
      job.message = `Transcribing audio directly with ${GEMINI_HYDROGEN_MODEL} (${params.thinkingLevel} thinking)...`;

      const generated = await generateYouTubeShadowingMaterial({
        videoId: params.videoId,
        preferredLanguage: params.preferredLanguage,
        thinkingLevel: params.thinkingLevel,
        title: meta.title,
        channel: meta.channel,
      });

      job.stage = 'saving';
      job.progress = 92;
      job.updatedAt = Date.now();
      job.message = 'Caching shadowing segments & Furigana in SQLite...';

      const saved = saveMaterial(generated);
      job.stage = 'complete';
      job.progress = 100;
      job.video = saved;
      job.message = 'Shadowing transcript ready.';
      job.updatedAt = Date.now();
      job.finishedAt = job.updatedAt;
      resolveJob(saved);
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'Failed to generate transcript from YouTube video.';
      console.error(`[EchoLearning] Transcript job failed for ${params.videoId}:`, msg);
      job.stage = 'error';
      job.error = msg;
      job.message = msg;
      job.updatedAt = Date.now();
      job.finishedAt = job.updatedAt;
      rejectJob(err);
    }
  })();

  return { job, reattached: false };
}

app.get('/api/transcript/status/:videoId', (req, res) => {
  pruneFinishedTranscriptJobs();
  const videoId = extractYouTubeId(String(req.params.videoId || ''));
  if (!videoId) {
    res.status(400).json({ status: 'error', error: 'Invalid YouTube video ID.' });
    return;
  }

  const job = transcriptJobs.get(videoId);
  if (job) {
    res.json(formatJobPayload(job));
    return;
  }

  // Fallback to SQLite in case the job finished earlier or server restarted right after saving
  const cached = getMaterial(videoId);
  const cachedSegments = cached && Array.isArray(cached.segments) ? cached.segments : [];
  if (cached && cachedSegments.length > 0) {
    res.json({
      status: 'complete',
      stage: 'complete',
      videoId,
      progress: 100,
      message: 'Loaded cached shadowing transcript from SQLite.',
      cached: true,
      elapsedSec: 0,
      video: cached,
    });
    return;
  }

  res.status(404).json({
    status: 'not_found',
    videoId,
    error: 'No active transcript generation job found for this video.',
  });
});

app.post('/api/transcript/fetch', async (req, res) => {
  const body = req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};
  const urlOrId = String(body.urlOrId || '').trim();
  const preferredLanguage: 'en' | 'ja' = body.preferredLanguage === 'en' ? 'en' : 'ja';
  const settings = getSettings();
  const thinkingLevel: 'medium' | 'high' =
    body.thinkingLevel === 'high'
      ? 'high'
      : body.thinkingLevel === 'medium'
      ? 'medium'
      : settings.youtube_thinking_level;
  const wantAsync = body.async === true;
  const wantStream = body.stream === true && !wantAsync;

  const videoId = extractYouTubeId(urlOrId);
  if (!videoId) {
    res.status(400).json({
      error: 'Please enter a valid public YouTube URL or 11-character video ID.',
      detail: 'Please enter a valid public YouTube URL or 11-character video ID.',
    });
    return;
  }

  // 1. Check SQLite cache first so videos are never processed twice
  const cached = getMaterial(videoId);
  const cachedSegments = cached && Array.isArray(cached.segments) ? cached.segments : [];
  if (cached && cachedSegments.length > 0) {
    if (wantAsync) {
      res.json({
        status: 'complete',
        stage: 'complete',
        videoId,
        progress: 100,
        message: 'Loaded cached shadowing transcript from SQLite.',
        cached: true,
        elapsedSec: 0,
        video: cached,
      });
      return;
    }
    if (wantStream) {
      res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache, no-transform');
      res.setHeader('X-Accel-Buffering', 'no');
      res.write(
        `${JSON.stringify({
          type: 'meta',
          videoId: cached.videoId,
          title: cached.title,
          channel: cached.channel,
          durationSec: cached.durationSec,
          language: cached.language,
        })}\n`
      );
      res.write(
        `${JSON.stringify({
          type: 'progress',
          progress: 95,
          message: 'Loaded cached shadowing transcript from SQLite.',
        })}\n`
      );
      res.write(`${JSON.stringify({ type: 'complete', video: cached, cached: true })}\n`);
      res.end();
      return;
    }
    res.json({ video: cached, cached: true });
    return;
  }

  if (!isGeminiConfigured()) {
    const cfgErr = new GeminiConfigError();
    res.status(cfgErr.statusCode).json({ error: cfgErr.message, detail: cfgErr.message });
    return;
  }

  // 2. Async Background Job mode (immune to proxy idle/300s stream timeouts)
  if (wantAsync) {
    const { job, reattached } = startOrGetTranscriptJob({
      videoId,
      preferredLanguage,
      thinkingLevel,
    });
    res.status(202).json(formatJobPayload(job, reattached));
    return;
  }

  // 3. Legacy NDJSON Stream mode (with 10s keep-alive heartbeats + deduplicated job)
  if (wantStream) {
    res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('X-Accel-Buffering', 'no');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders();

    const writeEvent = (ev: Record<string, unknown>) => {
      if (!res.writableEnded) {
        res.write(`${JSON.stringify(ev)}\n`);
      }
    };

    const { job } = startOrGetTranscriptJob({
      videoId,
      preferredLanguage,
      thinkingLevel,
    });

    let sentMeta = false;
    const emitHeartbeat = () => {
      if (!sentMeta && job.title) {
        sentMeta = true;
        writeEvent({
          type: 'meta',
          videoId,
          title: job.title,
          channel: job.channel || 'YouTube Creator',
          durationSec: 180,
          language: preferredLanguage,
        });
      }
      if (isJobActive(job)) {
        const elapsedSec = Math.max(0, Math.round((Date.now() - job.startedAt) / 1000));
        writeEvent({
          type: 'progress',
          progress: computeJobDisplayProgress(job),
          message: job.message,
          elapsedSec,
        });
      }
    };

    emitHeartbeat();
    const heartbeatTimer = setInterval(emitHeartbeat, 10_000);
    req.on('close', () => clearInterval(heartbeatTimer));

    try {
      const saved = await job.promise;
      clearInterval(heartbeatTimer);
      writeEvent({ type: 'complete', video: saved, cached: false });
    } catch (err) {
      clearInterval(heartbeatTimer);
      const msg =
        err instanceof Error ? err.message : 'Failed to generate transcript from YouTube video.';
      writeEvent({ type: 'error', error: msg, message: msg });
    } finally {
      clearInterval(heartbeatTimer);
      if (!res.writableEnded) {
        res.end();
      }
    }
    return;
  }

  // 4. Synchronous JSON mode (deduplicated)
  try {
    const { job } = startOrGetTranscriptJob({
      videoId,
      preferredLanguage,
      thinkingLevel,
    });
    const saved = await job.promise;
    res.json({ video: saved, cached: false });
  } catch (err) {
    sendErrorResponse(res, err, 'Failed to generate transcript from YouTube video.');
  }
});

app.post('/api/transcript/retokenize', async (req, res) => {
  const body = req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};
  const text = String(body.text || '').trim();
  const language: 'en' | 'ja' = body.language === 'ja' ? 'ja' : 'en';
  const videoId = typeof body.videoId === 'string' ? body.videoId.trim() : '';
  const segmentId = typeof body.segmentId === 'string' ? body.segmentId.trim() : '';

  if (!text) {
    res.status(400).json({ error: 'text is required.', detail: 'text is required.' });
    return;
  }
  if (text.length > 2000) {
    res.status(400).json({ error: 'text exceeds maximum length.', detail: 'text exceeds maximum length.' });
    return;
  }

  try {
    const tokens = await tokenizeSentence(text, language);
    if (videoId && segmentId) {
      updateMaterialSegment(videoId, segmentId, text, tokens);
    }
    res.json({ tokens });
  } catch (err) {
    sendErrorResponse(res, err, 'Could not retokenize text.');
  }
});

// ---------------------------------------------------------------------------
// Contextual Dictionary Lookup (SQLite Cache-First -> gemini-3.1-flash-lite)
// ---------------------------------------------------------------------------

app.post('/api/dictionary/lookup', async (req, res) => {
  const body = req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};
  const word = String(body.word || '').trim();
  const sentence = String(body.sentence || '').trim().slice(0, 1500);
  const language: 'en' | 'ja' = body.language === 'ja' ? 'ja' : 'en';
  const uiLocale = normalizeUiLocale(body.uiLocale ?? body.ui_locale);

  if (!word || word.length > 120) {
    res.status(400).json({
      error: 'A valid word (1–120 characters) is required.',
      detail: 'A valid word (1–120 characters) is required.',
    });
    return;
  }

  const normalizedWord = word.normalize('NFC').toLowerCase();
  const sentenceHash = sha256Hex(sentence.normalize('NFC')).slice(0, 16);
  const cacheKey = sha256Hex(`${uiLocale}:${language}:${normalizedWord}:${sentenceHash}`);

  // Always check SQLite cache BEFORE hitting Gemini API
  const cached = getCachedDictionary(cacheKey);
  if (cached) {
    res.json({ ...cached, uiLocale, cached: true });
    return;
  }

  try {
    const result = await lookupDictionaryWithGemini({ word, sentence, language, uiLocale });
    setCachedDictionary(cacheKey, language, word, sentenceHash, result);
    res.json(result);
  } catch (err) {
    sendErrorResponse(res, err, 'Dictionary lookup failed.');
  }
});

// ---------------------------------------------------------------------------
// Pronunciation TTS (SQLite Cache-First -> gemini-3.8-flash-lite-tts)
// ---------------------------------------------------------------------------

app.post('/api/tts/pronounce', async (req, res) => {
  const body = req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};
  const text = String(body.text || '').trim();
  const language: 'en' | 'ja' = body.language === 'ja' ? 'ja' : 'en';

  if (!text || text.length > 400) {
    res.status(400).json({
      error: 'Text to pronounce must be between 1 and 400 characters.',
      detail: 'Text to pronounce must be between 1 and 400 characters.',
    });
    return;
  }

  const cacheKey = sha256Hex(`tts:${language}:${text.normalize('NFC')}`);
  const cached = getCachedTts(cacheKey);
  if (cached) {
    res.json({
      audioBase64: cached.audioBase64,
      mimeType: cached.mimeType,
      cached: true,
    });
    return;
  }

  try {
    const generated = await synthesizePronunciationWav(text, language);
    setCachedTts(cacheKey, language, text, generated.audioBase64, generated.mimeType);
    res.json({
      audioBase64: generated.audioBase64,
      mimeType: generated.mimeType,
      cached: false,
    });
  } catch (err) {
    sendErrorResponse(res, err, 'Could not synthesize pronunciation audio.');
  }
});

// ---------------------------------------------------------------------------
// Shadowing ASR Fallback & Deterministic + Gemini Coaching Assessment
// ---------------------------------------------------------------------------

app.post('/api/shadowing/transcribe', upload.single('audio'), async (req, res) => {
  const audioBuffer = req.file?.buffer;
  const audioMimeType = req.file?.mimetype || 'audio/wav';
  const language: 'en' | 'ja' = req.body?.language === 'ja' ? 'ja' : 'en';
  const fallbackDuration = Number(req.body?.duration_sec || 0) || 0;

  if (!audioBuffer || audioBuffer.length === 0) {
    res.status(400).json({ error: 'Audio file is required.', detail: 'Audio file is required.' });
    return;
  }

  const clientAcoustics = parseClientAcoustics(req.body?.client_acoustics_json, fallbackDuration);
  const acoustics: WavAcoustics = isWavBuffer(audioBuffer)
    ? analyzeWavAcoustics(audioBuffer)
    : clientAcoustics || {
        isValidWav: true,
        isSilent: false,
        durationSec: fallbackDuration,
        rmsDb: -24,
        energyDb: -24,
        energyDynamicRangeDb: 12,
        pauseCount: 0,
        silenceRatio: 0.2,
        voicedFrames: 25,
        f0StdHz: 18,
        f0StdSt: 1.8,
        f0MedianHz: 165,
        pitchContour: [],
        peakClipRatio: 0,
        isClipped: false,
      };

  let recognizedText = '';
  let asrError: string | undefined;

  if (acoustics.isValidWav && !acoustics.isSilent) {
    try {
      recognizedText = await transcribeAudioWithGemini(audioBuffer, language, audioMimeType);
    } catch (err) {
      asrError = err instanceof Error ? err.message : 'Gemini transcription failed.';
    }
  }

  res.json({
    recognizedText,
    isSilent: recognizedText.length > 0 ? false : acoustics.isSilent,
    durationSec: acoustics.durationSec,
    rmsDb: acoustics.rmsDb,
    pauseCount: acoustics.pauseCount,
    silenceRatio: acoustics.silenceRatio,
    pitchContour: acoustics.pitchContour,
    f0StdSt: acoustics.f0StdSt,
    asrError,
    chunkCount: 1,
  });
});

async function runShadowingEvaluation(params: {
  wavBuffer: Buffer | null;
  audioMimeType?: string;
  clientAcoustics?: WavAcoustics | null;
  targetText: string;
  recognizedText: string;
  language: 'en' | 'ja';
  mode: 'listen_repeat' | 'simultaneous';
  durationSec: number;
  targetDurationSec: number;
  meanConfidence?: number | null;
  videoId?: string;
  videoTitle?: string;
  segmentIds?: string[];
  deferCoaching?: boolean;
  uiLocale?: UiLocale;
}): Promise<Record<string, unknown>> {
  const {
    wavBuffer,
    audioMimeType = 'audio/wav',
    clientAcoustics,
    targetText,
    language,
    mode,
    deferCoaching = false,
  } = params;
  const uiLocale = normalizeUiLocale(params.uiLocale);
  let recognizedText = (params.recognizedText || '').trim();

  const hasAudio = Boolean(wavBuffer && wavBuffer.length > 0);
  const acoustics: WavAcoustics =
    hasAudio && isWavBuffer(wavBuffer!)
      ? analyzeWavAcoustics(wavBuffer!)
      : clientAcoustics || {
          isValidWav: true,
          isSilent: false,
          durationSec: params.durationSec || params.targetDurationSec || 2,
          rmsDb: -24,
          energyDb: -24,
          energyDynamicRangeDb: 12,
          pauseCount: 0,
          silenceRatio: 0.15,
          voicedFrames: 25,
          f0StdHz: 18,
          f0StdSt: 1.8,
          f0MedianHz: 165,
          pitchContour: [],
          peakClipRatio: 0,
          isClipped: false,
        };

  // Persist audio bytes FIRST so the learner's recording is never lost even if Gemini is busy
  let recordingId: string | undefined;
  if (hasAudio && wavBuffer!.length > 44) {
    recordingId = saveAudioRecordingBytes(wavBuffer!, audioMimeType);
  }

  // If no live transcript was captured and we have voiced audio, transcribe with Gemini (bounded 60s timeout)
  if (!recognizedText && hasAudio && wavBuffer!.length > 44 && isGeminiConfigured()) {
    if (acoustics.isValidWav && !acoustics.isSilent) {
      try {
        recognizedText = await transcribeAudioWithGemini(wavBuffer!, language, audioMimeType);
      } catch {
        // Proceed cleanly to deterministic scorer
      }
    }
  }

  let report = evaluateAcousticsAndAlignment({
    targetText,
    recognizedText,
    language,
    durationSec: params.durationSec || acoustics.durationSec,
    targetDurationSec: params.targetDurationSec || acoustics.durationSec || 2,
    acoustics,
    mode,
    simulatedTake: !hasAudio,
    uiLocale,
  });

  if (recordingId) {
    report.recordingId = recordingId;
    report.audioUrl = `/api/audio/${recordingId}`;
  }

  const effectiveDurationSec =
    Number(report.durationSec ?? params.durationSec ?? acoustics.durationSec ?? 0) || 0;
  const coachingTier: 'native_audio' | 'telemetry' =
    effectiveDurationSec <= NATIVE_AUDIO_COACHING_MAX_SEC && hasAudio && wavBuffer!.length > 44
      ? 'native_audio'
      : 'telemetry';
  report.coachingTier = coachingTier;

  const canRunAiCoaching = report.hardGateTriggered === false && isGeminiConfigured();

  if (deferCoaching) {
    report.coachingStatus = canRunAiCoaching ? 'pending' : 'complete';
    report.analysisMethod = canRunAiCoaching
      ? 'deterministic_acoustics_pending_coaching'
      : 'deterministic_acoustics_only';
  } else if (canRunAiCoaching) {
    try {
      const tiered = await generateTieredShadowingCoaching({
        detReport: report,
        audioBuffer: hasAudio ? wavBuffer : null,
        audioMimeType,
        language,
        mode,
        durationSec: effectiveDurationSec,
        uiLocale,
      });
      report = mergeAudioCoachingIntoReport(
        report,
        tiered.coaching,
        tiered.modelName,
        tiered.coachingSourcePrefix,
        tiered.categoryLabel
      );
      report.coachingStatus = 'complete';
      report.coachingTier = tiered.tier;
      report.analysisMethod = tiered.analysisMethod;
      if (tiered.fallbackNotice) {
        report.coachingError = tiered.fallbackNotice;
      }
    } catch (err) {
      report.coachingStatus = 'failed';
      report.coachingError =
        err instanceof Error ? err.message : 'AI coaching unavailable for this take.';
      report.analysisMethod = 'deterministic_acoustics_only';
    }
  } else {
    report.coachingStatus = 'complete';
    report.analysisMethod = 'deterministic_acoustics_only';
  }

  if (params.videoId) report.videoId = params.videoId;
  if (params.videoTitle) report.videoTitle = params.videoTitle;
  if (params.segmentIds) report.segmentIds = params.segmentIds;
  report.uiLocale = uiLocale;

  return report;
}

app.post('/api/shadowing/analyze', upload.single('audio'), async (req, res) => {
  try {
    const body = (req.body || {}) as Record<string, unknown>;
    const targetText = String(body.target_text || body.targetText || '').trim();
    if (!targetText) {
      res.status(400).json({ error: 'target_text is required.', detail: 'target_text is required.' });
      return;
    }

    const language: 'en' | 'ja' = body.language === 'ja' ? 'ja' : 'en';
    const mode: 'listen_repeat' | 'simultaneous' =
      body.mode === 'simultaneous' ? 'simultaneous' : 'listen_repeat';
    const uiLocale = normalizeUiLocale(body.ui_locale ?? body.uiLocale);
    const recognizedText = String(body.recognized_text || body.recognizedText || '').trim();
    const durationSec = Number(body.duration_sec ?? body.durationSec ?? 0) || 0;
    const targetDurationSec = Number(body.target_duration_sec ?? body.targetDurationSec ?? 0) || 0;
    const meanConfRaw = body.mean_confidence ?? body.meanConfidence;
    const meanConfidence =
      meanConfRaw !== undefined && meanConfRaw !== null && meanConfRaw !== ''
        ? Number(meanConfRaw)
        : null;
    const clientAcoustics = parseClientAcoustics(body.client_acoustics_json, durationSec);
    const deferCoaching =
      body.defer_coaching === 'true' ||
      body.defer_coaching === true ||
      body.deferCoaching === 'true' ||
      body.deferCoaching === true;

    let segmentIds: string[] | undefined;
    if (typeof body.segment_ids === 'string' && body.segment_ids.trim()) {
      try {
        const parsed = JSON.parse(body.segment_ids);
        if (Array.isArray(parsed)) segmentIds = parsed.map(String);
      } catch {
        segmentIds = body.segment_ids
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);
      }
    } else if (Array.isArray(body.segmentIds)) {
      segmentIds = body.segmentIds.map(String);
    }

    const report = await runShadowingEvaluation({
      wavBuffer: req.file?.buffer ?? null,
      audioMimeType: req.file?.mimetype || 'audio/wav',
      clientAcoustics,
      targetText,
      recognizedText,
      language,
      mode,
      durationSec,
      targetDurationSec,
      meanConfidence: Number.isFinite(meanConfidence as number) ? meanConfidence : null,
      videoId: typeof body.video_id === 'string' ? body.video_id : undefined,
      videoTitle: typeof body.video_title === 'string' ? body.video_title : undefined,
      segmentIds,
      deferCoaching,
      uiLocale,
    });

    res.json(report);
  } catch (err) {
    sendErrorResponse(res, err, 'Shadowing analysis failed.');
  }
});

// Phase 2: Non-blocking Tiered AI Coaching (<= 5 min: native audio via gemini-4-hydrogen w/ fallback; > 5 min: fast Flash Lite telemetry)
app.post('/api/shadowing/coach', async (req, res) => {
  try {
    const body = req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};
    const baseReport =
      body.report && typeof body.report === 'object'
        ? (body.report as Record<string, unknown>)
        : null;

    if (!baseReport) {
      res.status(400).json({ error: 'report payload is required.', detail: 'report payload is required.' });
      return;
    }

    const uiLocale = normalizeUiLocale(body.uiLocale ?? body.ui_locale ?? baseReport.uiLocale);

    if (!isGeminiConfigured()) {
      const noKeyMsg: Record<UiLocale, string> = {
        en: 'GEMINI_API_KEY is not configured. Showing deterministic acoustic coaching.',
        ja: 'GEMINI_API_KEY が未設定のため、音響データに基づく基本指導を表示しています。',
        'zh-Hant': '尚未設定 GEMINI_API_KEY，目前顯示聲學基礎分析指導。',
        'zh-Hans': '尚未设置 GEMINI_API_KEY，目前显示声学基础分析指导。',
      };
      res.json({
        coachingStatus: 'failed',
        coachingError: noKeyMsg[uiLocale],
        uiLocale,
      });
      return;
    }

    const language: 'en' | 'ja' = (body.language ?? baseReport.language) === 'ja' ? 'ja' : 'en';
    const mode: 'listen_repeat' | 'simultaneous' =
      (body.mode ?? baseReport.mode) === 'simultaneous' ? 'simultaneous' : 'listen_repeat';
    const metricsObj = (baseReport.metrics || {}) as Record<string, unknown>;
    const durationSec =
      Number(body.durationSec ?? baseReport.durationSec ?? metricsObj.durationSec ?? 0) || 0;
    const recordingId = String(body.recordingId ?? baseReport.recordingId ?? '').trim();

    let audioBuffer: Buffer | null = null;
    let audioMimeType = 'audio/wav';
    // Only load saved audio from disk when within the 5-minute native audio coaching threshold
    if (
      durationSec <= NATIVE_AUDIO_COACHING_MAX_SEC &&
      recordingId &&
      SAFE_ID_REGEX.test(recordingId)
    ) {
      const info = getRecordingInfo(recordingId);
      if (info && fs.existsSync(info.filePath)) {
        try {
          audioBuffer = fs.readFileSync(info.filePath);
          audioMimeType = info.mimeType;
        } catch {
          audioBuffer = null;
        }
      }
    }

    try {
      const tiered = await generateTieredShadowingCoaching({
        detReport: baseReport,
        audioBuffer,
        audioMimeType,
        language,
        mode,
        durationSec,
        uiLocale,
      });
      const merged = mergeAudioCoachingIntoReport(
        baseReport,
        tiered.coaching,
        tiered.modelName,
        tiered.coachingSourcePrefix,
        tiered.categoryLabel
      );
      res.json({
        uiLocale,
        coachingStatus: 'complete',
        coachingTier: tiered.tier,
        coachingSource: merged.coachingSource,
        coachingError: tiered.fallbackNotice || undefined,
        analysisMethod: tiered.analysisMethod,
        audioCoaching: merged.audioCoaching,
        phoneme_issues: merged.phoneme_issues,
        rhythm_and_intonation_notes: merged.rhythm_and_intonation_notes,
        top_2_actionable_drills: merged.top_2_actionable_drills,
        encouragement: merged.encouragement,
        pronunciationFeedback: merged.pronunciationFeedback,
        improvementSuggestions: merged.improvementSuggestions,
        scoreExplanation: merged.scoreExplanation,
      });
    } catch (coachErr) {
      const errMsg =
        coachErr instanceof Error ? coachErr.message : 'AI pronunciation coaching unavailable.';
      res.json({
        uiLocale,
        coachingStatus: 'failed',
        coachingTier: durationSec <= NATIVE_AUDIO_COACHING_MAX_SEC ? 'native_audio' : 'telemetry',
        coachingError: errMsg,
        analysisMethod: 'deterministic_acoustics_only',
      });
    }
  } catch (err) {
    sendErrorResponse(res, err, 'Shadowing coaching failed.');
  }
});

app.post('/api/shadowing/evaluate', async (req, res) => {
  try {
    const body = (req.body || {}) as Record<string, unknown>;
    const targetText = String(body.targetText || body.target_text || '').trim();
    if (!targetText) {
      res.status(400).json({ error: 'targetText is required.', detail: 'targetText is required.' });
      return;
    }

    const language: 'en' | 'ja' = body.language === 'ja' ? 'ja' : 'en';
    const mode: 'listen_repeat' | 'simultaneous' =
      body.mode === 'simultaneous' ? 'simultaneous' : 'listen_repeat';
    const uiLocale = normalizeUiLocale(body.uiLocale ?? body.ui_locale);
    const recognizedText = String(
      body.webSpeechTranscript || body.recognizedText || body.recognized_text || ''
    ).trim();
    const durationSec = Number(body.durationSec || 0) || 0;
    const targetDurationSec = Number(body.targetDurationSec || 0) || 0;

    let wavBuffer: Buffer | null = null;
    if (typeof body.audioBase64 === 'string' && body.audioBase64.trim()) {
      const stripped = body.audioBase64.replace(/^data:audio\/[a-z0-9.+-]+;base64,/i, '');
      wavBuffer = Buffer.from(stripped, 'base64');
    }

    const report = await runShadowingEvaluation({
      wavBuffer,
      targetText,
      recognizedText,
      language,
      mode,
      durationSec,
      targetDurationSec,
      uiLocale,
    });

    res.json(report);
  } catch (err) {
    sendErrorResponse(res, err, 'Shadowing evaluation failed.');
  }
});

// ---------------------------------------------------------------------------
// Persistent SQLite Storage Routes (Materials, Vocabulary, History, Audio)
// ---------------------------------------------------------------------------

app.get('/api/materials', (_req, res) => {
  res.json({ materials: listMaterials() });
});

app.get('/api/materials/:videoId', (req, res) => {
  const material = getMaterial(req.params.videoId);
  if (!material) {
    res.status(404).json({ error: 'Material not found.' });
    return;
  }
  res.json({ material });
});

app.post('/api/materials', (req, res) => {
  try {
    const body = req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};
    const saved = saveMaterial(body);
    res.json({ material: saved });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid material payload.' });
  }
});

app.put('/api/materials/:videoId/segments/:segmentId', async (req, res) => {
  const { videoId, segmentId } = req.params;
  const body = req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};
  const text = String(body.text || '').trim();
  if (!text) {
    res.status(400).json({ error: 'text is required.' });
    return;
  }

  const existingMaterial = getMaterial(videoId);
  const lang: 'en' | 'ja' = existingMaterial?.language === 'ja' ? 'ja' : 'en';
  const tokens = Array.isArray(body.tokens) ? body.tokens : await tokenizeSentence(text, lang);
  const updated = updateMaterialSegment(videoId, segmentId, text, tokens);
  if (!updated) {
    res.status(404).json({ error: 'Segment not found.' });
    return;
  }
  res.json({ segment: updated });
});

app.delete('/api/materials/:videoId', (req, res) => {
  const deleted = deleteMaterial(req.params.videoId);
  if (!deleted) {
    res.status(404).json({ error: 'Material not found.' });
    return;
  }
  res.json({ deleted: true });
});

app.get('/api/vocabulary', (req, res) => {
  const lang = typeof req.query.language === 'string' ? req.query.language : undefined;
  res.json({ items: listVocabItems(lang) });
});

app.post('/api/vocabulary', (req, res) => {
  try {
    const body = req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};
    const saved = saveVocabItem(body);
    res.json({ item: saved });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid vocabulary payload.' });
  }
});

app.delete('/api/vocabulary/:id', (req, res) => {
  const deleted = deleteVocabItem(req.params.id);
  if (!deleted) {
    res.status(404).json({ error: 'Vocabulary item not found.' });
    return;
  }
  res.json({ deleted: true });
});

app.delete('/api/vocabulary', (_req, res) => {
  res.json({ deletedCount: clearVocabItems() });
});

app.get('/api/history', (_req, res) => {
  res.json({ items: listHistoryReports() });
});

app.post('/api/history', (req, res) => {
  try {
    const body = req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};
    const saved = saveHistoryReport(body);
    res.json({ item: saved });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid history payload.' });
  }
});

app.delete('/api/history/:id', (req, res) => {
  const deleted = deleteHistoryReport(req.params.id);
  if (!deleted) {
    res.status(404).json({ error: 'History report not found.' });
    return;
  }
  res.json({ deleted: true });
});

app.delete('/api/history', (_req, res) => {
  res.json({ deletedCount: clearHistoryReports() });
});

app.get('/api/audio/:recordingId', (req, res) => {
  const { recordingId } = req.params;
  if (!SAFE_ID_REGEX.test(recordingId)) {
    res.status(400).json({ error: 'Invalid recording ID.' });
    return;
  }
  const info = getRecordingInfo(recordingId);
  if (!info) {
    res.status(404).json({ error: 'Recording not found.' });
    return;
  }
  res.setHeader('Content-Type', info.mimeType);
  res.setHeader('Cache-Control', 'private, max-age=3600');
  res.sendFile(info.filePath);
});

app.post('/api/v1/localStorage-import', (req, res) => {
  const body = req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};
  const result = importLocalStorage(body);
  res.json(result);
});

// JSON 404 fallback for unknown /api routes (prevents returning HTML to API callers)
app.use('/api', (_req, res) => {
  res.status(404).json({ error: 'API endpoint not found.' });
});

// Express JSON error middleware for /api/* (catches Multer LIMIT_FILE_SIZE & malformed JSON cleanly)
app.use('/api', (err: unknown, _req: Request, res: Response, _next: NextFunction) => {
  if (err && typeof err === 'object' && 'code' in err && (err as { code?: string }).code === 'LIMIT_FILE_SIZE') {
    res.status(413).json({
      error: 'Uploaded audio exceeds the 30 MB server limit. Please retry with compressed audio.',
      detail: 'Uploaded audio exceeds the 30 MB server limit. Please retry with compressed audio.',
    });
    return;
  }
  const msg = err instanceof Error ? err.message : 'Unexpected server error.';
  res.status(400).json({ error: msg, detail: msg });
});

// ---------------------------------------------------------------------------
// Frontend Serving (Vite Middleware in Dev, Static dist/ in Production)
// ---------------------------------------------------------------------------

async function startServer() {
  const httpServer = http.createServer(app);
  // Disable Node's default 300s requestTimeout so long-running Gemini streams/uploads never abort early
  httpServer.requestTimeout = 0;
  attachLiveAsrWebSocket(httpServer);

  const distDir = path.join(PROJECT_ROOT, 'dist');
  const isProduction =
    process.env.NODE_ENV === 'production' ||
    (process.env.NODE_ENV !== 'development' && fs.existsSync(distDir));

  let viteServer: { close: () => Promise<void> } | null = null;

  if (!isProduction) {
    const hmrDisabled = process.env.DISABLE_HMR === 'true';
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: !hmrDisabled,
        ws: hmrDisabled ? false : undefined,
        watch: hmrDisabled ? null : {},
      },
      appType: 'spa',
    });
    viteServer = vite;
    app.use(vite.middlewares);
  } else if (fs.existsSync(distDir)) {
    app.use(express.static(distDir));
    app.get('/{*splat}', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  let shuttingDown = false;
  const shutdown = (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[EchoLearning] Received ${signal}, shutting down cleanly...`);
    httpServer.close(() => {
      void (viteServer ? viteServer.close() : Promise.resolve()).finally(() => {
        process.exit(0);
      });
    });
    setTimeout(() => process.exit(0), 1500).unref();
  };
  process.once('SIGTERM', () => shutdown('SIGTERM'));
  process.once('SIGINT', () => shutdown('SIGINT'));

  httpServer.listen(SERVER_PORT, '0.0.0.0', () => {
    console.log(
      `[EchoLearning] Full-stack server running on http://0.0.0.0:${SERVER_PORT} (mode=${
        isProduction ? 'production' : 'development'
      }, geminiConfigured=${isGeminiConfigured()})`
    );
  });
}

startServer().catch((err) => {
  console.error('[EchoLearning] Fatal startup error:', err);
  process.exit(1);
});
