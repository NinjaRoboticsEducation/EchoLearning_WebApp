import {
  GoogleGenAI,
  MediaResolution,
  ThinkingLevel,
  Type,
} from '@google/genai';
import type { Schema } from '@google/genai';
import {
  GEMINI_FLASH_LITE_MODEL,
  GEMINI_HYDROGEN_MODEL,
  GEMINI_TRANSCRIBE_MODEL,
  GEMINI_TTS_MODEL,
  getGeminiApiKey,
} from './config.ts';
import type { AudioCoachingFeedback, AudioPhonemeIssue, UiLocale } from './acoustics.ts';
import { cleanAsrRepetitions, normalizeUiLocale } from './acoustics.ts';

export type { UiLocale };
export { normalizeUiLocale };

function describeOutputLanguage(uiLocale: UiLocale): string {
  switch (uiLocale) {
    case 'zh-Hant':
      return 'Traditional Chinese (繁體中文 / 台灣常用表達). You MUST write ALL explanations, meanings, definitions, translations, part-of-speech labels, pronunciation tips, rhythm/intonation notes, drills, and encouragement strictly in natural Traditional Chinese (繁體中文). NEVER use Simplified Chinese characters.';
    case 'zh-Hans':
      return 'Simplified Chinese (简体中文). You MUST write ALL explanations, meanings, definitions, translations, part-of-speech labels, pronunciation tips, rhythm/intonation notes, drills, and encouragement strictly in natural Simplified Chinese (简体中文).';
    case 'ja':
      return 'Japanese (日本語). You MUST write ALL explanations, meanings, definitions, translations, part-of-speech labels, pronunciation tips, rhythm/intonation notes, drills, and encouragement strictly in natural Japanese (日本語).';
    default:
      return 'English. Write ALL explanations, meanings, definitions, translations, part-of-speech labels, pronunciation tips, rhythm/intonation notes, drills, and encouragement in clear, natural English.';
  }
}

// ---------------------------------------------------------------------------
// Custom Error Hierarchy
// ---------------------------------------------------------------------------

export class GeminiApiError extends Error {
  statusCode: number;
  constructor(message: string, statusCode = 500) {
    super(message);
    this.name = 'GeminiApiError';
    this.statusCode = statusCode === 502 || statusCode === 503 || statusCode === 504 ? 500 : statusCode;
  }
}

export class GeminiConfigError extends GeminiApiError {
  constructor(
    message = 'GEMINI_API_KEY is not configured. Add a secret named GEMINI_API_KEY in Google AI Studio Settings > Secrets (or your local .env).'
  ) {
    super(message, 400);
    this.name = 'GeminiConfigError';
  }
}

export class GeminiQuotaError extends GeminiApiError {
  constructor(message: string) {
    super(message, 429);
    this.name = 'GeminiQuotaError';
  }
}

export class GeminiYouTubeError extends GeminiApiError {
  constructor(message: string, statusCode = 400) {
    super(message, statusCode);
    this.name = 'GeminiYouTubeError';
  }
}

// ---------------------------------------------------------------------------
// Module-Scope Cached GoogleGenAI Clients
// ---------------------------------------------------------------------------

const DEFAULT_HEADERS = { 'User-Agent': 'aistudio-build' };

let cachedKey = '';
let standardClient: GoogleGenAI | null = null;
let v1BetaLiveClient: GoogleGenAI | null = null;
let v1BetaTtsClient: GoogleGenAI | null = null;

function requireApiKey(): string {
  const key = getGeminiApiKey();
  if (!key) {
    throw new GeminiConfigError();
  }
  if (key !== cachedKey) {
    cachedKey = key;
    standardClient = new GoogleGenAI({
      apiKey: key,
      httpOptions: { headers: DEFAULT_HEADERS },
    });
    v1BetaLiveClient = new GoogleGenAI({
      apiKey: key,
      apiVersion: 'v1beta',
      httpOptions: { headers: DEFAULT_HEADERS },
    });
    v1BetaTtsClient = new GoogleGenAI({
      apiKey: key,
      apiVersion: 'v1beta',
      httpOptions: { headers: DEFAULT_HEADERS },
    });
  }
  return key;
}

export function getAi(): GoogleGenAI {
  requireApiKey();
  return standardClient!;
}

export function getLiveAi(): GoogleGenAI {
  requireApiKey();
  return v1BetaLiveClient!;
}

export function getTtsAi(): GoogleGenAI {
  requireApiKey();
  return v1BetaTtsClient!;
}

// ---------------------------------------------------------------------------
// Retry & Error Classification Helpers
// ---------------------------------------------------------------------------

function extractStatusCode(err: unknown): number {
  if (!err || typeof err !== 'object') return 0;
  const rec = err as Record<string, unknown>;
  const code = Number(rec.status ?? rec.statusCode ?? rec.code ?? 0);
  if (Number.isFinite(code) && code >= 100) return code;
  const msg = String(rec.message || '');
  if (/\b429\b|RESOURCE_EXHAUSTED|quota|rate limit/i.test(msg)) return 429;
  if (/\b503\b|UNAVAILABLE|overloaded/i.test(msg)) return 503;
  if (/\b401\b|\b403\b|API_KEY_INVALID|PERMISSION_DENIED/i.test(msg)) return 403;
  if (/\b404\b|NOT_FOUND/i.test(msg)) return 404;
  return 0;
}

export async function withGeminiRetry<T>(
  operation: () => Promise<T>,
  maxAttempts = 3,
  baseDelayMs = 800
): Promise<T> {
  let lastError: unknown = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      return await operation();
    } catch (err) {
      lastError = err;
      const status = extractStatusCode(err);
      const retryable = status === 429 || status === 503 || status === 504;
      if (!retryable || attempt >= maxAttempts) {
        break;
      }
      const jitter = Math.random() * 250;
      const waitMs = Math.min(8000, baseDelayMs * 2 ** (attempt - 1) + jitter);
      await new Promise((resolve) => setTimeout(resolve, waitMs));
    }
  }

  const status = extractStatusCode(lastError);
  const rawMsg =
    lastError instanceof Error ? lastError.message : String(lastError || 'Unknown Gemini error');

  if (lastError instanceof GeminiApiError) {
    throw lastError;
  }
  if (status === 429) {
    throw new GeminiQuotaError(
      'Google AI Studio free-tier rate limit or daily quota reached. Wait a few seconds and try again.'
    );
  }
  if (status === 403 || status === 401) {
    throw new GeminiApiError(
      'Gemini API authentication failed. Verify your GEMINI_API_KEY in Google AI Studio Settings > Secrets.',
      403
    );
  }
  if (/private|unlisted|unavailable|cannot access|video.*not found/i.test(rawMsg)) {
    throw new GeminiYouTubeError(
      'This YouTube video appears private, unlisted, age-restricted, or unavailable to Gemini. Try a public YouTube video.',
      400
    );
  }
  const safeStatus =
    status >= 400 && status !== 502 && status !== 503 && status !== 504 ? status : 500;
  throw new GeminiApiError(`Gemini request failed: ${rawMsg}`, safeStatus);
}

// ---------------------------------------------------------------------------
// Strict YouTube URL Validation & oEmbed Metadata (Allowlist only)
// ---------------------------------------------------------------------------

const YOUTUBE_ID_PATTERN = /^[A-Za-z0-9_-]{11}$/;
const ALLOWED_YOUTUBE_HOSTS = new Set([
  'youtube.com',
  'www.youtube.com',
  'm.youtube.com',
  'music.youtube.com',
  'youtu.be',
  'www.youtu.be',
]);

export function extractYouTubeId(input: string): string | null {
  const trimmed = (input || '').trim();
  if (!trimmed) return null;
  if (YOUTUBE_ID_PATTERN.test(trimmed)) return trimmed;

  let url: URL;
  try {
    url = new URL(trimmed.startsWith('http://') || trimmed.startsWith('https://') ? trimmed : `https://${trimmed}`);
  } catch {
    return null;
  }

  const host = url.hostname.toLowerCase();
  if (!ALLOWED_YOUTUBE_HOSTS.has(host)) return null;

  if (host === 'youtu.be' || host === 'www.youtu.be') {
    const seg = url.pathname.split('/').filter(Boolean)[0] || '';
    return YOUTUBE_ID_PATTERN.test(seg) ? seg : null;
  }

  const vParam = url.searchParams.get('v') || '';
  if (YOUTUBE_ID_PATTERN.test(vParam)) return vParam;

  const parts = url.pathname.split('/').filter(Boolean);
  if (parts.length >= 2 && ['shorts', 'embed', 'live', 'v'].includes(parts[0])) {
    return YOUTUBE_ID_PATTERN.test(parts[1]) ? parts[1] : null;
  }
  return null;
}

export function canonicalYouTubeUrl(videoId: string): string {
  if (!YOUTUBE_ID_PATTERN.test(videoId)) {
    throw new GeminiYouTubeError('Invalid YouTube video ID.');
  }
  return `https://www.youtube.com/watch?v=${videoId}`;
}

export async function fetchYouTubeOembed(
  videoId: string
): Promise<{ title: string; channel: string }> {
  const fallback = {
    title: `YouTube Video (${videoId})`,
    channel: 'YouTube Creator',
  };
  if (!YOUTUBE_ID_PATTERN.test(videoId)) return fallback;

  try {
    const watchUrl = canonicalYouTubeUrl(videoId);
    const oembedUrl = `https://www.youtube.com/oembed?url=${encodeURIComponent(watchUrl)}&format=json`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    try {
      const res = await fetch(oembedUrl, {
        signal: controller.signal,
        headers: { 'User-Agent': 'EchoLearning/1.0' },
      });
      if (!res.ok) return fallback;
      const data = (await res.json()) as { title?: string; author_name?: string };
      return {
        title: (data.title || '').trim() || fallback.title,
        channel: (data.author_name || '').trim() || fallback.channel,
      };
    } finally {
      clearTimeout(timer);
    }
  } catch {
    return fallback;
  }
}

// ---------------------------------------------------------------------------
// Deterministic & Gemini Tokenization (EN + JA Furigana)
// ---------------------------------------------------------------------------

export interface ServerWordToken {
  surface: string;
  reading?: string;
  romaji?: string;
  ipa?: string;
  lemma?: string;
  pos?: string;
  isKanji?: boolean;
  meaningHint?: string;
}

const KANJI_RE = /[\u4e00-\u9faf\u3400-\u4dbf]/;
const HIRAGANA_RE = /[\u3040-\u309f]/;

export function tokenizeDeterministic(text: string, language: 'en' | 'ja'): ServerWordToken[] {
  const clean = (text || '').trim();
  if (!clean) return [];

  if (language === 'en') {
    const parts = clean.match(/[A-Za-z0-9]+(?:'[A-Za-z]+)?|[^\sA-Za-z0-9]+|\s+/g) || [];
    return parts
      .filter((p) => p.length > 0 && !/^\s+$/.test(p))
      .map((surface) => ({
        surface,
        lemma: surface.toLowerCase(),
        isKanji: false,
      }));
  }

  // Japanese deterministic fallback segmentation (Kanji runs, Hiragana, Katakana, ASCII, punctuation)
  const parts =
    clean.match(
      /[\u4e00-\u9faf\u3400-\u4dbf々]+|[\u3040-\u309f]+|[\u30a0-\u30ffー]+|[A-Za-z0-9]+|[^\s\u4e00-\u9faf\u3040-\u30ffA-Za-z0-9]+/g
    ) || [];
  return parts.map((surface) => ({
    surface,
    isKanji: KANJI_RE.test(surface),
    reading: HIRAGANA_RE.test(surface) ? surface : undefined,
  }));
}

/**
 * Parse inline ruby syntax like `日本語(にほんご)` or `勉強[べんきょう]` into WordTokens.
 */
export function parseInlineFuriganaTokens(furiganaLine: string, fallbackText: string): ServerWordToken[] {
  const source = (furiganaLine || '').trim();
  if (!source) return tokenizeDeterministic(fallbackText, 'ja');

  const tokens: ServerWordToken[] = [];
  // Matches Kanji(reading) or Kanji[reading]
  const regex = /([\u4e00-\u9faf\u3400-\u4dbf々]+)\s*[([（]([ぁ-んァ-ヶー]+)[)\]）]/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = regex.exec(source)) !== null) {
    if (match.index > lastIndex) {
      const before = source.slice(lastIndex, match.index);
      tokens.push(...tokenizeDeterministic(before, 'ja'));
    }
    const kanjiSurface = match[1];
    const reading = match[2];
    tokens.push({
      surface: kanjiSurface,
      reading,
      isKanji: true,
    });
    lastIndex = match.index + match[0].length;
  }

  if (lastIndex < source.length) {
    tokens.push(...tokenizeDeterministic(source.slice(lastIndex), 'ja'));
  }

  return tokens.length > 0 ? tokens : tokenizeDeterministic(fallbackText, 'ja');
}

const TOKENIZE_JA_SCHEMA: Schema = {
  type: Type.OBJECT,
  properties: {
    tokens: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          surface: { type: Type.STRING },
          reading: { type: Type.STRING },
          romaji: { type: Type.STRING },
          lemma: { type: Type.STRING },
          pos: { type: Type.STRING },
        },
        required: ['surface'],
      },
    },
  },
  required: ['tokens'],
};

export async function tokenizeSentence(
  text: string,
  language: 'en' | 'ja'
): Promise<ServerWordToken[]> {
  const clean = (text || '').trim();
  if (!clean) return [];
  if (language !== 'ja' || !KANJI_RE.test(clean) || !getGeminiApiKey()) {
    return tokenizeDeterministic(clean, language);
  }

  try {
    const ai = getAi();
    const res = await withGeminiRetry(
      () =>
        ai.models.generateContent({
          model: GEMINI_FLASH_LITE_MODEL,
          contents: [
            'Segment this Japanese sentence into natural morpheme/word tokens for language shadowing.',
            'Provide accurate Hiragana `reading` for every token containing Kanji (omit reading if pure kana/punctuation), plus optional Hepburn `romaji`, dictionary `lemma`, and concise `pos`.',
            `Sentence: ${clean}`,
          ].join('\n'),
          config: {
            responseMimeType: 'application/json',
            responseSchema: TOKENIZE_JA_SCHEMA,
          },
        }),
      2,
      500
    );

    const parsed = JSON.parse(res.text || '{}') as { tokens?: ServerWordToken[] };
    if (Array.isArray(parsed.tokens) && parsed.tokens.length > 0) {
      return parsed.tokens
        .filter((t) => t && typeof t.surface === 'string' && t.surface.length > 0)
        .map((t) => {
          const isKanji = KANJI_RE.test(t.surface);
          return {
            surface: t.surface,
            reading: isKanji && t.reading ? t.reading : undefined,
            romaji: t.romaji || undefined,
            lemma: t.lemma || t.surface,
            pos: t.pos || undefined,
            isKanji,
          };
        });
    }
  } catch {
    // Fall back cleanly to deterministic JA tokenizer
  }
  return tokenizeDeterministic(clean, 'ja');
}

// ---------------------------------------------------------------------------
// 1. YouTube Video -> Shadowing Material (gemini-4-hydrogen)
// ---------------------------------------------------------------------------

const YOUTUBE_SHADOWING_SCHEMA: Schema = {
  type: Type.OBJECT,
  properties: {
    detected_language: { type: Type.STRING, description: 'Either "en" or "ja"' },
    level: {
      type: Type.STRING,
      description: 'CEFR or JLPT difficulty label, e.g. "Intermediate (B1-B2)" or "JLPT N3"',
    },
    segments: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          start_ms: { type: Type.INTEGER },
          end_ms: { type: Type.INTEGER },
          original_text: { type: Type.STRING },
          furigana: {
            type: Type.STRING,
            description:
              'For Japanese: inline Kanji(hiragana) ruby format like 今日(きょう)は天気(てんき)がいいです. Empty string for English.',
          },
          translation: {
            type: Type.STRING,
            description: 'Concise English translation for Japanese audio, or natural gloss for English.',
          },
          key_vocab: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                term: { type: Type.STRING },
                reading: { type: Type.STRING },
                meaning: { type: Type.STRING },
              },
              required: ['term', 'meaning'],
            },
          },
        },
        required: ['start_ms', 'end_ms', 'original_text'],
      },
    },
  },
  required: ['detected_language', 'level', 'segments'],
};

interface RawYouTubeSegment {
  start_ms?: number;
  end_ms?: number;
  original_text?: string;
  furigana?: string;
  translation?: string;
  key_vocab?: Array<{ term: string; reading?: string; meaning: string }>;
}

interface RawYouTubeMaterial {
  detected_language?: string;
  level?: string;
  segments?: RawYouTubeSegment[];
}

export async function generateYouTubeShadowingMaterial(params: {
  videoId: string;
  preferredLanguage: 'en' | 'ja';
  thinkingLevel: 'medium' | 'high';
  title?: string;
  channel?: string;
}): Promise<Record<string, unknown>> {
  const { videoId, preferredLanguage, thinkingLevel } = params;
  const watchUrl = canonicalYouTubeUrl(videoId);
  const ai = getAi();

  const meta =
    params.title && params.channel
      ? { title: params.title, channel: params.channel }
      : await fetchYouTubeOembed(videoId);

  const resolvedThinking =
    thinkingLevel === 'high' ? ThinkingLevel.HIGH : ThinkingLevel.MEDIUM;

  const prompt = [
    'You are EchoLearning’s verbatim YouTube audio transcriber for language shadowing.',
    'Listen directly to the video’s audio track and produce accurate, verbatim, timestamped shadowing segments.',
    `Preferred target language hint: ${preferredLanguage === 'ja' ? 'Japanese ("ja")' : 'English ("en")'}.`,
    'Rules:',
    '1. Transcribe spoken words verbatim in the spoken language. Do NOT summarize or paraphrase.',
    '2. Split into natural 3–10 second shadowing sentences/clauses with accurate monotonic `start_ms` and `end_ms` timestamps.',
    '3. For Japanese audio: populate `furigana` using `漢字(かんじ)` inline ruby notation for every Kanji word (e.g., `日本語(にほんご)を勉強(べんきょう)します。`) and provide a concise English `translation`.',
    '4. For English audio: leave `furigana` as an empty string and provide a brief learner-friendly `translation` or gloss only when idiomatic.',
    '5. Include 1–3 useful `key_vocab` entries per segment where helpful.',
    '6. Cover the spoken dialogue cleanly across the video.',
  ].join('\n');

  const response = await withGeminiRetry(() =>
    ai.models.generateContent({
      model: GEMINI_HYDROGEN_MODEL,
      contents: [
        {
          role: 'user',
          parts: [
            { fileData: { fileUri: watchUrl } },
            { text: prompt },
          ],
        },
      ],
      config: {
        // NOTE: gemini-4-hydrogen uses default sampling; NEVER pass temperature/topP/topK
        mediaResolution: MediaResolution.MEDIA_RESOLUTION_LOW,
        thinkingConfig: { thinkingLevel: resolvedThinking },
        responseMimeType: 'application/json',
        responseSchema: YOUTUBE_SHADOWING_SCHEMA,
      },
    })
  );

  const rawText = (response.text || '').trim();
  if (!rawText) {
    throw new GeminiApiError(
      'Gemini returned an empty transcript for this video. Make sure the video is public and contains audible speech.',
      502
    );
  }

  let parsed: RawYouTubeMaterial;
  try {
    parsed = JSON.parse(rawText) as RawYouTubeMaterial;
  } catch {
    throw new GeminiApiError('Gemini returned malformed transcript JSON. Please retry.', 502);
  }

  const rawSegments = Array.isArray(parsed.segments) ? parsed.segments : [];
  if (rawSegments.length === 0) {
    throw new GeminiYouTubeError(
      'No spoken dialogue segments were detected in this YouTube video.',
      422
    );
  }

  const detectedLang: 'en' | 'ja' =
    parsed.detected_language === 'ja' || parsed.detected_language === 'en'
      ? parsed.detected_language
      : preferredLanguage;

  let prevEndSec = 0;
  const segments = rawSegments
    .filter((s) => typeof s?.original_text === 'string' && s.original_text.trim().length > 0)
    .map((s, idx) => {
      const startSecRaw = Math.max(0, Number(s.start_ms || 0) / 1000);
      const startTime = Number(Math.max(prevEndSec > startSecRaw + 1 ? startSecRaw : startSecRaw, 0).toFixed(2));
      const endSecRaw = Number(s.end_ms || 0) / 1000;
      const endTime = Number(
        (endSecRaw > startTime + 0.3 ? endSecRaw : startTime + 4.0).toFixed(2)
      );
      prevEndSec = endTime;

      const text = s.original_text!.trim();
      const furigana =
        detectedLang === 'ja' && typeof s.furigana === 'string' && s.furigana.trim()
          ? s.furigana.trim()
          : undefined;

      const tokens =
        detectedLang === 'ja' && furigana
          ? parseInlineFuriganaTokens(furigana, text)
          : tokenizeDeterministic(text, detectedLang);

      return {
        id: `seg-${videoId}-${idx}`,
        index: idx,
        startTime,
        endTime,
        text,
        furigana,
        translation:
          typeof s.translation === 'string' && s.translation.trim()
            ? s.translation.trim()
            : undefined,
        keyVocab: Array.isArray(s.key_vocab)
          ? s.key_vocab
              .filter((k) => k && k.term && k.meaning)
              .map((k) => ({
                term: String(k.term),
                reading: k.reading ? String(k.reading) : undefined,
                meaning: String(k.meaning),
              }))
          : undefined,
        tokens,
      };
    });

  if (segments.length === 0) {
    throw new GeminiYouTubeError('Transcript segments were empty after normalization.', 422);
  }

  const durationSec = Number(
    Math.max(10, segments[segments.length - 1].endTime).toFixed(1)
  );

  return {
    videoId,
    title: meta.title,
    channel: meta.channel,
    language: detectedLang,
    level: (parsed.level || '').trim() || (detectedLang === 'ja' ? 'Intermediate (JLPT N3)' : 'Intermediate (B1-B2)'),
    durationSec,
    captionSource: 'ai_generated',
    captionNote: `Direct YouTube audio transcription via ${GEMINI_HYDROGEN_MODEL} (${thinkingLevel} thinking) · Cached in SQLite.`,
    segments,
  };
}

// ---------------------------------------------------------------------------
// 2. Contextual Dictionary Lookup (gemini-3.1-flash-lite)
// ---------------------------------------------------------------------------

const DICTIONARY_SCHEMA: Schema = {
  type: Type.OBJECT,
  properties: {
    word: { type: Type.STRING },
    lemma: { type: Type.STRING },
    reading: { type: Type.STRING },
    romaji: { type: Type.STRING },
    ipa: { type: Type.STRING },
    pitchAccent: { type: Type.STRING },
    partOfSpeech: { type: Type.STRING },
    contextualMeaning: { type: Type.STRING },
    dictionaryDefinitions: {
      type: Type.ARRAY,
      items: { type: Type.STRING },
    },
    usageExample: { type: Type.STRING },
    usageExampleTranslation: { type: Type.STRING },
    pronunciationTip: { type: Type.STRING },
    conversationExamples: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          sentence: { type: Type.STRING },
          translation: { type: Type.STRING },
        },
        required: ['sentence', 'translation'],
      },
    },
  },
  required: [
    'word',
    'lemma',
    'reading',
    'partOfSpeech',
    'contextualMeaning',
    'dictionaryDefinitions',
    'usageExample',
    'usageExampleTranslation',
    'pronunciationTip',
  ],
};

export async function lookupDictionaryWithGemini(params: {
  word: string;
  sentence: string;
  language: 'en' | 'ja';
  uiLocale?: UiLocale;
}): Promise<Record<string, unknown>> {
  const { word, sentence, language } = params;
  const uiLocale = normalizeUiLocale(params.uiLocale);
  const ai = getAi();

  const prompt = [
    'You are EchoLearning’s contextual bilingual dictionary for English and Japanese language learners.',
    `Target word: ${word}`,
    `Studied target language: ${language === 'ja' ? 'Japanese (ja)' : 'English (en)'}`,
    `Source sentence context: ${sentence || '(no sentence context)'}`,
    `Learner UI / explanation output language: ${describeOutputLanguage(uiLocale)}`,
    'Instructions:',
    `- Keep \`word\`, \`lemma\`, \`reading\`, \`romaji\`, \`ipa\`, \`usageExample\`, and each \`conversationExamples[].sentence\` strictly in the studied target language (${language === 'ja' ? 'Japanese' : 'English'}).`,
    `- Write \`partOfSpeech\`, \`contextualMeaning\`, \`dictionaryDefinitions\`, \`usageExampleTranslation\`, each \`conversationExamples[].translation\`, and \`pronunciationTip\` strictly in the learner's UI language (${uiLocale}).`,
    '- Explain `contextualMeaning` specifically as used in the source sentence.',
    '- Provide 2–3 clear `dictionaryDefinitions`.',
    '- For Japanese target words: set `reading` to accurate Hiragana (Furigana), `romaji` to Hepburn Romaji, `pitchAccent` to standard Tokyo pitch accent (e.g. "Heiban [0] (平板型)" or "Nakadaka [2]"), and `ipa` optional.',
    '- For English target words: set `ipa` to General American IPA (e.g. "/ˈʃædoʊɪŋ/"), `reading` to syllable stress guide (e.g. "SHA-dow-ing"), `pitchAccent` to primary stress pattern, and `romaji` to empty string.',
    '- Provide a practical `pronunciationTip` focused on articulation, linking, or mora/stress timing.',
    '- Provide 1–2 short `conversationExamples` with natural translations in the learner’s UI language.',
  ].join('\n');

  const response = await withGeminiRetry(() =>
    ai.models.generateContent({
      model: GEMINI_FLASH_LITE_MODEL,
      contents: prompt,
      config: {
        responseMimeType: 'application/json',
        responseSchema: DICTIONARY_SCHEMA,
      },
    })
  );

  const parsed = JSON.parse(response.text || '{}') as Record<string, unknown>;
  const defaultPos: Record<UiLocale, string> = {
    en: 'expression',
    ja: '表現',
    'zh-Hant': '用語',
    'zh-Hans': '用语',
  };
  return {
    word: String(parsed.word || word),
    lemma: String(parsed.lemma || word),
    language,
    uiLocale,
    reading: String(parsed.reading || ''),
    romaji: parsed.romaji ? String(parsed.romaji) : undefined,
    ipa: parsed.ipa ? String(parsed.ipa) : undefined,
    pitchAccent: parsed.pitchAccent ? String(parsed.pitchAccent) : undefined,
    partOfSpeech: String(parsed.partOfSpeech || defaultPos[uiLocale]),
    contextualMeaning: String(parsed.contextualMeaning || ''),
    dictionaryDefinitions: Array.isArray(parsed.dictionaryDefinitions)
      ? parsed.dictionaryDefinitions.map(String)
      : [],
    usageExample: String(parsed.usageExample || sentence || word),
    usageExampleTranslation: String(parsed.usageExampleTranslation || ''),
    pronunciationTip: String(parsed.pronunciationTip || ''),
    conversationExamples: Array.isArray(parsed.conversationExamples)
      ? parsed.conversationExamples
      : [],
    isDegraded: false,
    source: `gemini:${GEMINI_FLASH_LITE_MODEL}`,
    cached: false,
  };
}

// ---------------------------------------------------------------------------
// Audio Part Helper (Inline for <=10MB, Gemini Files API for >10MB)
// ---------------------------------------------------------------------------

const INLINE_AUDIO_MAX_BYTES = 10 * 1024 * 1024;

function normalizeAudioMimeType(mimeType?: string): string {
  const lower = (mimeType || 'audio/wav').toLowerCase().split(';')[0].trim();
  if (['audio/wav', 'audio/x-wav', 'audio/webm', 'audio/mp4', 'audio/m4a', 'audio/ogg', 'audio/mpeg'].includes(lower)) {
    return lower === 'audio/x-wav' ? 'audio/wav' : lower;
  }
  return 'audio/wav';
}

async function withGeminiAudioPart<T>(
  audioBuffer: Buffer,
  rawMimeType: string | undefined,
  run: (part: { inlineData?: { mimeType: string; data: string }; fileData?: { fileUri: string; mimeType: string } }) => Promise<T>
): Promise<T> {
  const mimeType = normalizeAudioMimeType(rawMimeType);
  if (audioBuffer.length <= INLINE_AUDIO_MAX_BYTES) {
    return run({
      inlineData: {
        mimeType,
        data: audioBuffer.toString('base64'),
      },
    });
  }

  // Use Gemini Files API for large recordings so base64 inlineData never exceeds the 20MB limit
  const ai = getAi();
  const blob = new Blob([new Uint8Array(audioBuffer)], { type: mimeType });
  const uploaded = await withGeminiRetry(() =>
    ai.files.upload({
      file: blob,
      config: { mimeType },
    })
  );

  try {
    if (!uploaded.uri) {
      throw new GeminiApiError('Gemini Files API upload did not return a file URI.', 500);
    }
    return await run({
      fileData: {
        fileUri: uploaded.uri,
        mimeType,
      },
    });
  } finally {
    if (uploaded.name) {
      void ai.files.delete({ name: uploaded.name }).catch(() => {});
    }
  }
}

// ---------------------------------------------------------------------------
// 3. Post-Recording Audio Transcription Fallback (gemini-3.5-transcribe)
// ---------------------------------------------------------------------------

export const NATIVE_AUDIO_COACHING_MAX_SEC = 300; // 5-minute threshold

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const timeoutPromise = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(new GeminiApiError(`${label} timed out after ${Math.round(timeoutMs / 1000)}s.`, 504));
    }, timeoutMs);
  });
  try {
    return await Promise.race([promise, timeoutPromise]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function transcribeAudioWithGemini(
  audioBuffer: Buffer,
  language: 'en' | 'ja',
  mimeType = 'audio/wav'
): Promise<string> {
  const ai = getAi();
  const langLabel = language === 'ja' ? 'Japanese' : 'English';

  const response = await withTimeout(
    withGeminiAudioPart(audioBuffer, mimeType, (audioPart) =>
      withGeminiRetry(
        () =>
          ai.models.generateContent({
            model: GEMINI_TRANSCRIBE_MODEL,
            contents: [
              {
                role: 'user',
                parts: [
                  audioPart,
                  {
                    text: `Transcribe the spoken ${langLabel} speech in this audio verbatim. Return ONLY the exact spoken words with natural punctuation—no commentary, no translation, and if there is only silence or noise return an empty string.`,
                  },
                ],
              },
            ],
          }),
        2,
        600
      )
    ),
    60_000,
    'Audio transcription'
  );

  return cleanAsrRepetitions((response.text || '').trim());
}

// ---------------------------------------------------------------------------
// 4. Tiered Shadowing Pronunciation Coaching
//    - <= 5 min: Native audio coaching via gemini-4-hydrogen (ThinkingLevel.MEDIUM, 60s cap)
//    - > 5 min (or fallback): Fast DSP telemetry + word-diff coaching via gemini-3.1-flash-lite (25s cap)
// ---------------------------------------------------------------------------

const AUDIO_COACHING_SCHEMA: Schema = {
  type: Type.OBJECT,
  properties: {
    phoneme_issues: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          word: { type: Type.STRING },
          phoneme_or_mora: { type: Type.STRING },
          observed_issue: { type: Type.STRING },
          how_to_fix: { type: Type.STRING },
          severity: { type: Type.STRING, description: 'low, medium, or high' },
        },
        required: ['word', 'phoneme_or_mora', 'observed_issue', 'how_to_fix', 'severity'],
      },
    },
    rhythm_and_intonation_notes: {
      type: Type.ARRAY,
      items: { type: Type.STRING },
    },
    top_2_actionable_drills: {
      type: Type.ARRAY,
      items: { type: Type.STRING },
    },
    encouragement: { type: Type.STRING },
  },
  required: [
    'phoneme_issues',
    'rhythm_and_intonation_notes',
    'top_2_actionable_drills',
    'encouragement',
  ],
};

function parseCoachingResponse(
  rawText: string,
  uiLocale: UiLocale = 'en'
): AudioCoachingFeedback {
  const parsed = JSON.parse(rawText || '{}') as Partial<AudioCoachingFeedback>;
  const issues: AudioPhonemeIssue[] = Array.isArray(parsed.phoneme_issues)
    ? parsed.phoneme_issues
        .filter((i) => i && typeof i.word === 'string')
        .slice(0, 5)
        .map((i) => ({
          word: String(i.word),
          phoneme_or_mora: String(i.phoneme_or_mora || ''),
          observed_issue: String(i.observed_issue || ''),
          how_to_fix: String(i.how_to_fix || ''),
          severity:
            i.severity === 'high' || i.severity === 'low' ? i.severity : 'medium',
        }))
    : [];

  const defaultEncouragement: Record<UiLocale, string> = {
    en: 'Great take—keep practicing the drills above to lock in natural rhythm.',
    ja: '素晴らしい録音です！上の重点ドリルを続けて自然なリズムを定着させましょう。',
    'zh-Hant': '很棒的練習！持續進行上方的重點訓練，就能穩定掌握自然語調與節奏。',
    'zh-Hans': '很棒的练习！持续进行上方的重点训练，就能稳定掌握自然语调与节奏。',
  };

  return {
    phoneme_issues: issues,
    rhythm_and_intonation_notes: Array.isArray(parsed.rhythm_and_intonation_notes)
      ? parsed.rhythm_and_intonation_notes.map(String).slice(0, 4)
      : [],
    top_2_actionable_drills: Array.isArray(parsed.top_2_actionable_drills)
      ? parsed.top_2_actionable_drills.map(String).slice(0, 2)
      : [],
    encouragement:
      typeof parsed.encouragement === 'string' && parsed.encouragement.trim()
        ? parsed.encouragement.trim()
        : defaultEncouragement[uiLocale],
  };
}

function summarizeWordDiffHotspots(detReport: Record<string, unknown>): string {
  const priority = Array.isArray(detReport.priorityTokens)
    ? (detReport.priorityTokens as Array<Record<string, unknown>>)
    : [];
  const diff = Array.isArray(detReport.wordDiff)
    ? (detReport.wordDiff as Array<Record<string, unknown>>)
    : [];

  const source =
    priority.length > 0
      ? priority
      : diff.filter((t) => t && (t.status === 'omitted' || t.status === 'substituted'));

  const items = source.slice(0, 18).map((tok) => {
    const status = String(tok.status || 'discrepancy');
    const expected = String(tok.expectedWord || tok.word || '').trim();
    const spoken = String(tok.word || '').trim();
    if (status === 'substituted' && expected && spoken && expected !== spoken) {
      return `${expected} -> ${spoken} (substituted)`;
    }
    return `${expected || spoken} (${status})`;
  });

  return items.length > 0 ? items.join('; ') : 'None (high lexical match)';
}

export async function generateNativeAudioCoaching(params: {
  detReport: Record<string, unknown>;
  wavBuffer: Buffer;
  audioMimeType?: string;
  language: 'en' | 'ja';
  mode: 'listen_repeat' | 'simultaneous';
  uiLocale?: UiLocale;
}): Promise<AudioCoachingFeedback> {
  const { detReport, wavBuffer, audioMimeType, language, mode } = params;
  const uiLocale = normalizeUiLocale(params.uiLocale);
  const ai = getAi();

  const dims = (detReport.dimensions || {}) as Record<string, unknown>;
  const metrics = (detReport.metrics || {}) as Record<string, unknown>;
  const rawTarget = String(detReport.targetText || '');
  const rawRecognized = String(detReport.recognizedTranscript || detReport.recognizedText || '');
  const targetSample =
    rawTarget.length > 2600 ? `${rawTarget.slice(0, 1600)} ... ${rawTarget.slice(-800)}` : rawTarget;
  const recognizedSample =
    rawRecognized.length > 2600
      ? `${rawRecognized.slice(0, 1600)} ... ${rawRecognized.slice(-800)}`
      : rawRecognized;

  const speechRateVal = detReport.speechRateValue ?? metrics.speechRateValue ?? 0;
  const speechRateUnit = detReport.speechRateUnit ?? metrics.speechRateUnit ?? (language === 'ja' ? 'Moras/min' : 'WPM');
  const targetRateVal = detReport.targetRateValue ?? metrics.targetRateValue ?? 0;
  const f0StdSt = detReport.f0StdSt ?? metrics.f0StdSt ?? 0;
  const pauses = detReport.unplannedPauseCount ?? metrics.unplannedPauseCount ?? 0;

  const prompt = [
    'You are an expert English/Japanese shadowing pronunciation coach listening directly to the learner’s raw audio recording.',
    'Numeric scores were already computed deterministically—DO NOT invent or contradict numeric scores. Focus purely on specific audible phonetic, mora/stress, rhythm, and intonation coaching.',
    `Studied target language: ${language === 'ja' ? 'Japanese' : 'English'}`,
    `Coaching feedback output language: ${describeOutputLanguage(uiLocale)}`,
    `Mode: ${mode}`,
    `Target text: ${targetSample}`,
    `Recognized transcript: ${recognizedSample}`,
    `Deterministic telemetry: overall=${detReport.overallScore}%, accuracy=${dims.contentAccuracy}%, pronunciation=${dims.pronunciation}%, fluency=${dims.fluency}%, prosody=${dims.prosody}%, speechRate=${speechRateVal} ${speechRateUnit} (target ${targetRateVal}), F0_std=${f0StdSt} ST, unplannedPauses=${pauses}.`,
    'Instructions:',
    `- Keep each \`phoneme_issues[].word\` as the exact target-language word from the target text and \`phoneme_or_mora\` as its phonetic/IPA/Hiragana cue.`,
    `- Write \`observed_issue\`, \`how_to_fix\`, \`rhythm_and_intonation_notes\`, \`top_2_actionable_drills\`, and \`encouragement\` strictly in the coaching feedback output language (${uiLocale}). Keep \`severity\` strictly one of "low", "medium", or "high".`,
    language === 'ja'
      ? '- Inspect audible Japanese pitch accent drops (高低アクセント), long vowels (長音), geminate stops (促音 っ), flap /r/, and mora evenness.'
      : '- Inspect audible English vowel reduction, consonant clusters, final stops, word stress, linking, and phrase-final intonation.',
    '- Return up to 4 specific `phoneme_issues` anchored to actual words in the target text.',
    '- Return 2–3 concise `rhythm_and_intonation_notes`.',
    '- Return exactly 2 concrete `top_2_actionable_drills` the learner can run immediately.',
    '- Return one warm, specific 1–2 sentence `encouragement`.',
  ].join('\n');

  const response = await withTimeout(
    withGeminiAudioPart(wavBuffer, audioMimeType, (audioPart) =>
      withGeminiRetry(
        () =>
          ai.models.generateContent({
            model: GEMINI_HYDROGEN_MODEL,
            contents: [
              {
                role: 'user',
                parts: [audioPart, { text: prompt }],
              },
            ],
            config: {
              // NOTE: gemini-4-hydrogen uses default sampling; NEVER pass temperature/topP/topK
              // Use MEDIUM thinking so native audio coaching stays fast and well inside proxy timeouts
              thinkingConfig: { thinkingLevel: ThinkingLevel.MEDIUM },
              responseMimeType: 'application/json',
              responseSchema: AUDIO_COACHING_SCHEMA,
            },
          }),
        2,
        700
      )
    ),
    60_000,
    'Native audio coaching'
  );

  return parseCoachingResponse(response.text || '{}', uiLocale);
}

export async function generateTelemetryCoaching(params: {
  detReport: Record<string, unknown>;
  language: 'en' | 'ja';
  mode: 'listen_repeat' | 'simultaneous';
  uiLocale?: UiLocale;
}): Promise<AudioCoachingFeedback> {
  const { detReport, language, mode } = params;
  const uiLocale = normalizeUiLocale(params.uiLocale);
  const ai = getAi();

  const dims = (detReport.dimensions || {}) as Record<string, unknown>;
  const metrics = (detReport.metrics || {}) as Record<string, unknown>;
  const rawTarget = String(detReport.targetText || '');
  const rawRecognized = String(detReport.recognizedTranscript || detReport.recognizedText || '');
  const targetSample =
    rawTarget.length > 2400 ? `${rawTarget.slice(0, 1400)} ... ${rawTarget.slice(-800)}` : rawTarget;
  const recognizedSample =
    rawRecognized.length > 2400
      ? `${rawRecognized.slice(0, 1400)} ... ${rawRecognized.slice(-800)}`
      : rawRecognized;

  const speechRateVal = detReport.speechRateValue ?? metrics.speechRateValue ?? 0;
  const speechRateUnit = detReport.speechRateUnit ?? metrics.speechRateUnit ?? (language === 'ja' ? 'Moras/min' : 'WPM');
  const targetRateVal = detReport.targetRateValue ?? metrics.targetRateValue ?? 0;
  const f0StdSt = detReport.f0StdSt ?? metrics.f0StdSt ?? 0;
  const pauses = detReport.unplannedPauseCount ?? metrics.unplannedPauseCount ?? 0;
  const durationSec = detReport.durationSec ?? metrics.durationSec ?? 0;
  const omittedCount = metrics.omittedCount ?? 0;
  const substitutedCount = metrics.substitutedCount ?? 0;
  const hotspots = summarizeWordDiffHotspots(detReport);

  const prompt = [
    'You are an expert English/Japanese shadowing coach reviewing a long shadowing session via acoustic DSP telemetry and word-by-word ASR alignment.',
    'Numeric scores were already computed deterministically—DO NOT invent or contradict numeric scores. Base every piece of feedback strictly on the observed word-diff discrepancies and acoustic metrics below.',
    `Studied target language: ${language === 'ja' ? 'Japanese' : 'English'}`,
    `Coaching feedback output language: ${describeOutputLanguage(uiLocale)}`,
    `Mode: ${mode}`,
    `Recording duration: ${durationSec}s`,
    `Deterministic scores: overall=${detReport.overallScore}%, accuracy=${dims.contentAccuracy}%, pronunciation=${dims.pronunciation}%, fluency=${dims.fluency}%, prosody=${dims.prosody}%.`,
    `Acoustic DSP telemetry: speechRate=${speechRateVal} ${speechRateUnit} (target ${targetRateVal}), F0_pitch_variation=${f0StdSt} ST, unplannedPauses=${pauses}, omitted=${omittedCount}, substituted=${substitutedCount}, clipped=${Boolean(detReport.isClipped ?? metrics.isClipped)}.`,
    `Top word-diff discrepancies: ${hotspots}`,
    `Target transcript excerpt: ${targetSample}`,
    `Recognized speech excerpt: ${recognizedSample}`,
    'Instructions:',
    `- Keep each \`phoneme_issues[].word\` as the exact target-language word from the target text and \`phoneme_or_mora\` as its phonetic/IPA/Hiragana cue.`,
    `- Write \`observed_issue\`, \`how_to_fix\`, \`rhythm_and_intonation_notes\`, \`top_2_actionable_drills\`, and \`encouragement\` strictly in the coaching feedback output language (${uiLocale}). Keep \`severity\` strictly one of "low", "medium", or "high".`,
    language === 'ja'
      ? '- Anchor up to 4 `phoneme_issues` to actual omitted/substituted words above, noting their Hiragana reading, pitch accent/mora timing, long vowels (長音), or geminates (促音).'
      : '- Anchor up to 4 `phoneme_issues` to actual omitted/substituted words above, noting IPA/stress, consonant clusters, linking, or vowel reduction.',
    '- Return 2–3 concise `rhythm_and_intonation_notes` referencing the measured pace, pauses, and pitch variation.',
    '- Return exactly 2 concrete `top_2_actionable_drills` tailored for this session.',
    '- Return one warm, specific 1–2 sentence `encouragement`.',
  ].join('\n');

  const response = await withTimeout(
    withGeminiRetry(
      () =>
        ai.models.generateContent({
          model: GEMINI_FLASH_LITE_MODEL,
          contents: prompt,
          config: {
            responseMimeType: 'application/json',
            responseSchema: AUDIO_COACHING_SCHEMA,
          },
        }),
      2,
      600
    ),
    25_000,
    'Telemetry shadowing coaching'
  );

  return parseCoachingResponse(response.text || '{}', uiLocale);
}

export interface TieredCoachingResult {
  coaching: AudioCoachingFeedback;
  modelName: string;
  coachingSourcePrefix: string;
  categoryLabel: string;
  analysisMethod: string;
  tier: 'native_audio' | 'telemetry';
  fallbackNotice?: string;
}

export async function generateTieredShadowingCoaching(params: {
  detReport: Record<string, unknown>;
  audioBuffer?: Buffer | null;
  audioMimeType?: string;
  language: 'en' | 'ja';
  mode: 'listen_repeat' | 'simultaneous';
  durationSec: number;
  uiLocale?: UiLocale;
}): Promise<TieredCoachingResult> {
  const { detReport, audioBuffer, audioMimeType, language, mode, durationSec } = params;
  const uiLocale = normalizeUiLocale(params.uiLocale);
  const eligibleForNativeAudio =
    durationSec <= NATIVE_AUDIO_COACHING_MAX_SEC && Boolean(audioBuffer && audioBuffer.length > 44);

  const labels: Record<
    UiLocale,
    { nativeCategory: string; telemetryCategory: string; fallback: (msg: string) => string }
  > = {
    en: {
      nativeCategory: 'Native Audio Pronunciation',
      telemetryCategory: 'Telemetry & Lexical Coaching',
      fallback: (msg) =>
        `Native audio model was busy (${msg}); generated fast telemetry coaching instead.`,
    },
    ja: {
      nativeCategory: '音声直接リスニング発音指導',
      telemetryCategory: '音響データ・語彙コーチング',
      fallback: (msg) =>
        `音声解析モデルが混雑していたため（${msg}）、高速な音響データ指導に切り替えました。`,
    },
    'zh-Hant': {
      nativeCategory: '原生音訊發音指導',
      telemetryCategory: '聲學指標與字詞指導',
      fallback: (msg) =>
        `原生音訊分析模型忙碌中（${msg}），已自動切換為快速聲學指標指導。`,
    },
    'zh-Hans': {
      nativeCategory: '原生音频发音指导',
      telemetryCategory: '声学指标与字词指导',
      fallback: (msg) =>
        `原生音频分析模型繁忙（${msg}），已自动切换为快速声学指标指导。`,
    },
  };
  const locLabels = labels[uiLocale];

  if (eligibleForNativeAudio && audioBuffer) {
    try {
      const coaching = await generateNativeAudioCoaching({
        detReport,
        wavBuffer: audioBuffer,
        audioMimeType,
        language,
        mode,
        uiLocale,
      });
      return {
        coaching,
        modelName: GEMINI_HYDROGEN_MODEL,
        coachingSourcePrefix: 'gemini_native_audio',
        categoryLabel: locLabels.nativeCategory,
        analysisMethod: 'deterministic_acoustics_gemini_coaching',
        tier: 'native_audio',
      };
    } catch (nativeErr) {
      const nativeMsg =
        nativeErr instanceof Error ? nativeErr.message : 'Native audio coaching unavailable.';
      // Seamless automatic fallback to fast Flash Lite telemetry coaching
      const fallbackCoaching = await generateTelemetryCoaching({
        detReport,
        language,
        mode,
        uiLocale,
      });
      return {
        coaching: fallbackCoaching,
        modelName: GEMINI_FLASH_LITE_MODEL,
        coachingSourcePrefix: 'gemini_telemetry_fallback',
        categoryLabel: locLabels.telemetryCategory,
        analysisMethod: 'deterministic_acoustics_telemetry_coaching',
        tier: 'telemetry',
        fallbackNotice: locLabels.fallback(nativeMsg),
      };
    }
  }

  const coaching = await generateTelemetryCoaching({
    detReport,
    language,
    mode,
    uiLocale,
  });
  return {
    coaching,
    modelName: GEMINI_FLASH_LITE_MODEL,
    coachingSourcePrefix: 'gemini_telemetry',
    categoryLabel: locLabels.telemetryCategory,
    analysisMethod: 'deterministic_acoustics_telemetry_coaching',
    tier: 'telemetry',
  };
}

// ---------------------------------------------------------------------------
// 5. Reference Pronunciation Audio TTS (gemini-3.8-flash-lite-tts on v1beta)
// ---------------------------------------------------------------------------

export async function synthesizePronunciationWav(
  text: string,
  language: 'en' | 'ja'
): Promise<{ audioBase64: string; mimeType: string }> {
  const ttsAi = getTtsAi();
  const voiceName = language === 'ja' ? 'Aoede' : 'Kore';

  const response = await withGeminiRetry(() =>
    ttsAi.models.generateContent({
      model: GEMINI_TTS_MODEL,
      contents: [{ role: 'user', parts: [{ text }] }],
      config: {
        responseModalities: ['AUDIO'],
        speechConfig: {
          voiceConfig: {
            prebuiltVoiceConfig: { voiceName },
          },
        },
      },
    })
  );

  const parts = response.candidates?.[0]?.content?.parts || [];
  for (const part of parts) {
    if (part.inlineData?.data) {
      return {
        audioBase64: part.inlineData.data,
        mimeType: part.inlineData.mimeType || 'audio/wav',
      };
    }
  }

  throw new GeminiApiError('Gemini TTS did not return audio data.', 502);
}
