import path from 'node:path';
import dotenv from 'dotenv';

dotenv.config();

export const PROJECT_ROOT = path.resolve(import.meta.dirname, '..');

const VALID_GEMINI_MODEL_RE = /^gemini-[a-z0-9._-]{3,64}$/i;

function sanitizeModelId(raw: string | undefined, fallback: string): string {
  const trimmed = (raw || '').trim();
  if (!trimmed || !VALID_GEMINI_MODEL_RE.test(trimmed)) {
    return fallback;
  }
  return trimmed;
}

function parseCliPort(argv: string[]): number | null {
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--port' || arg === '-p') {
      const next = Number(argv[i + 1]);
      if (Number.isInteger(next) && next > 0 && next < 65536) return next;
    } else if (arg.startsWith('--port=')) {
      const next = Number(arg.slice('--port='.length));
      if (Number.isInteger(next) && next > 0 && next < 65536) return next;
    }
  }
  return null;
}

export const SERVER_PORT = (() => {
  const cliPort = parseCliPort(process.argv);
  if (cliPort !== null) return cliPort;

  const nginxPort = Number(process.env.NGINX_PORT || 0);
  const envPort = Number(process.env.PORT || 0);
  const defaultAppPort = Number(process.env.DEFAULT_APP_PORT || process.env.API_PORT || 3000);
  const safeFallback =
    Number.isInteger(defaultAppPort) && defaultAppPort > 0 && defaultAppPort < 65536
      ? defaultAppPort
      : 3000;

  // In AI Studio / Cloud Run dev containers, Nginx owns NGINX_PORT (8080) and proxies to DEFAULT_APP_PORT (3000).
  if (
    envPort > 0 &&
    nginxPort > 0 &&
    envPort === nginxPort &&
    process.env.NODE_ENV !== 'production'
  ) {
    return safeFallback;
  }

  const parsed = envPort || safeFallback;
  return Number.isInteger(parsed) && parsed > 0 && parsed < 65536 ? parsed : 3000;
})();

export const GEMINI_HYDROGEN_MODEL = sanitizeModelId(
  process.env.GEMINI_HYDROGEN_MODEL,
  'gemini-4-hydrogen'
);

export const GEMINI_LIVE_MODEL = sanitizeModelId(
  process.env.GEMINI_LIVE_MODEL,
  'gemini-3.5-transcribe-live'
);

export const GEMINI_TRANSCRIBE_MODEL = sanitizeModelId(
  process.env.GEMINI_TRANSCRIBE_MODEL,
  'gemini-3.5-transcribe'
);

export const GEMINI_FLASH_LITE_MODEL = (() => {
  const sanitized = sanitizeModelId(process.env.GEMINI_FLASH_LITE_MODEL, 'gemini-3.1-flash-lite');
  // Normalize deprecated alias to active Google AI Studio Flash Lite model
  if (sanitized.toLowerCase() === 'gemini-3.5-flash-lite') {
    return 'gemini-3.1-flash-lite';
  }
  return sanitized;
})();

export const GEMINI_TTS_MODEL = sanitizeModelId(
  process.env.GEMINI_TTS_MODEL,
  'gemini-3.8-flash-lite-tts'
);

export const DEFAULT_YOUTUBE_THINKING_LEVEL: 'medium' | 'high' =
  (process.env.GEMINI_YOUTUBE_THINKING_LEVEL || 'medium').trim().toLowerCase() === 'high'
    ? 'high'
    : 'medium';

export function getGeminiApiKey(): string {
  return (process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || '').trim();
}

export function isGeminiConfigured(): boolean {
  return getGeminiApiKey().length > 0;
}

export function getDataDir(): string {
  return path.resolve(process.env.ECHOLEARNING_DATA_DIR || path.join(PROJECT_ROOT, 'data'));
}

export function getDbPath(): string {
  return path.resolve(
    process.env.ECHOLEARNING_DB_PATH || path.join(getDataDir(), 'echolearning.sqlite3')
  );
}

export function getAudioDir(): string {
  return path.resolve(process.env.ECHOLEARNING_AUDIO_DIR || path.join(getDataDir(), 'audio'));
}
