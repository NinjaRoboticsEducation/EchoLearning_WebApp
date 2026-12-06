import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import {
  DEFAULT_YOUTUBE_THINKING_LEVEL,
  getAudioDir,
  getDataDir,
  getDbPath,
} from './config.ts';

export const SAFE_ID_REGEX = /^[A-Za-z0-9_-]{4,64}$/;
export const YOUTUBE_ID_REGEX = /^[A-Za-z0-9_-]{11}$/;

let dbInstance: DatabaseSync | null = null;
let initializedDbPath: string | null = null;

function utcNow(): string {
  return new Date().toISOString();
}

function safeJsonParse<T>(raw: unknown, fallback: T): T {
  if (typeof raw !== 'string' || !raw.trim()) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function initDb(customPath?: string): DatabaseSync {
  const targetPath = customPath ? path.resolve(customPath) : getDbPath();
  if (dbInstance && initializedDbPath === targetPath) {
    return dbInstance;
  }
  if (dbInstance) {
    try {
      dbInstance.close();
    } catch {
      // Ignore close errors
    }
    dbInstance = null;
  }

  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  fs.mkdirSync(getDataDir(), { recursive: true });
  fs.mkdirSync(getAudioDir(), { recursive: true });

  const db = new DatabaseSync(targetPath);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    PRAGMA synchronous = NORMAL;

    CREATE TABLE IF NOT EXISTS materials (
      video_id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      channel TEXT NOT NULL DEFAULT 'YouTube Creator',
      language TEXT NOT NULL DEFAULT 'en',
      level TEXT NOT NULL DEFAULT 'Intermediate',
      duration_sec REAL NOT NULL DEFAULT 0,
      caption_source TEXT NOT NULL DEFAULT 'ai_generated',
      caption_note TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS segments (
      id TEXT NOT NULL,
      video_id TEXT NOT NULL,
      seg_index INTEGER NOT NULL,
      start_time REAL NOT NULL,
      end_time REAL NOT NULL,
      text TEXT NOT NULL,
      furigana TEXT,
      translation TEXT,
      key_vocab_json TEXT,
      tokens_json TEXT NOT NULL DEFAULT '[]',
      PRIMARY KEY (video_id, id),
      FOREIGN KEY (video_id) REFERENCES materials(video_id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_segments_video_order
      ON segments (video_id, seg_index);

    CREATE TABLE IF NOT EXISTS vocabulary (
      id TEXT PRIMARY KEY,
      word TEXT NOT NULL,
      lemma TEXT NOT NULL,
      language TEXT NOT NULL,
      reading TEXT NOT NULL DEFAULT '',
      romaji TEXT,
      ipa TEXT,
      pitch_accent TEXT,
      part_of_speech TEXT NOT NULL DEFAULT '',
      contextual_meaning TEXT NOT NULL DEFAULT '',
      definitions_json TEXT NOT NULL DEFAULT '[]',
      source_sentence TEXT NOT NULL DEFAULT '',
      video_id TEXT NOT NULL DEFAULT '',
      video_title TEXT NOT NULL DEFAULT '',
      timestamp_sec REAL NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS history_reports (
      id TEXT PRIMARY KEY,
      video_id TEXT NOT NULL DEFAULT '',
      video_title TEXT NOT NULL DEFAULT '',
      channel TEXT NOT NULL DEFAULT '',
      language TEXT NOT NULL DEFAULT 'en',
      mode TEXT NOT NULL DEFAULT 'listen_repeat',
      target_text TEXT NOT NULL DEFAULT '',
      recognized_transcript TEXT NOT NULL DEFAULT '',
      overall_score REAL NOT NULL DEFAULT 0,
      recording_id TEXT,
      report_json TEXT NOT NULL,
      audio_coaching_json TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS dictionary_cache (
      cache_key TEXT PRIMARY KEY,
      language TEXT NOT NULL,
      word TEXT NOT NULL,
      sentence_hash TEXT NOT NULL,
      result_json TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS tts_cache (
      cache_key TEXT PRIMARY KEY,
      language TEXT NOT NULL,
      text TEXT NOT NULL,
      mime_type TEXT NOT NULL DEFAULT 'audio/wav',
      audio_base64 TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value_json TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
  `);

  // Idempotent column migrations for older SQLite DBs created by adk_backend
  const segCols = new Set(
    (db.prepare('PRAGMA table_info(segments)').all() as Array<{ name: string }>).map((r) => r.name)
  );
  if (!segCols.has('furigana')) {
    db.exec('ALTER TABLE segments ADD COLUMN furigana TEXT');
  }
  if (!segCols.has('translation')) {
    db.exec('ALTER TABLE segments ADD COLUMN translation TEXT');
  }
  if (!segCols.has('key_vocab_json')) {
    db.exec('ALTER TABLE segments ADD COLUMN key_vocab_json TEXT');
  }

  const histCols = new Set(
    (db.prepare('PRAGMA table_info(history_reports)').all() as Array<{ name: string }>).map(
      (r) => r.name
    )
  );
  if (!histCols.has('audio_coaching_json')) {
    db.exec('ALTER TABLE history_reports ADD COLUMN audio_coaching_json TEXT');
  }

  dbInstance = db;
  initializedDbPath = targetPath;
  return db;
}

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

export interface AppSettings {
  tailscale_enabled: boolean;
  mcp_http_enabled: boolean;
  mcp_stdio_enabled: boolean;
  youtube_thinking_level: 'medium' | 'high';
}

export function getSettings(): AppSettings {
  const db = initDb();
  const rows = db.prepare('SELECT key, value_json FROM settings').all() as Array<{
    key: string;
    value_json: string;
  }>;
  const map: Record<string, unknown> = {};
  for (const row of rows) {
    map[row.key] = safeJsonParse(row.value_json, null);
  }
  const tl = String(map.youtube_thinking_level || DEFAULT_YOUTUBE_THINKING_LEVEL).toLowerCase();
  return {
    tailscale_enabled: Boolean(map.tailscale_enabled ?? false),
    mcp_http_enabled: Boolean(map.mcp_http_enabled ?? false),
    mcp_stdio_enabled: Boolean(map.mcp_stdio_enabled ?? false),
    youtube_thinking_level: tl === 'high' ? 'high' : 'medium',
  };
}

export function updateSettings(patch: Record<string, unknown>): AppSettings {
  const db = initDb();
  const now = utcNow();
  const upsert = db.prepare(`
    INSERT INTO settings (key, value_json, updated_at)
    VALUES (?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at
  `);

  const allowed = new Map<string, string>([
    ['tailscale_enabled', 'tailscale_enabled'],
    ['tailscaleEnabled', 'tailscale_enabled'],
    ['mcp_http_enabled', 'mcp_http_enabled'],
    ['mcpHttpEnabled', 'mcp_http_enabled'],
    ['mcp_stdio_enabled', 'mcp_stdio_enabled'],
    ['mcpStdioEnabled', 'mcp_stdio_enabled'],
    ['youtube_thinking_level', 'youtube_thinking_level'],
    ['youtubeThinkingLevel', 'youtube_thinking_level'],
  ]);

  for (const [rawKey, value] of Object.entries(patch)) {
    const col = allowed.get(rawKey);
    if (!col || value === undefined || value === null) continue;
    upsert.run(col, JSON.stringify(value), now);
  }

  return getSettings();
}

export function getCounts(): { materials: number; vocabulary: number; history: number } {
  const db = initDb();
  const m = (db.prepare('SELECT COUNT(*) AS c FROM materials').get() as { c: number })?.c ?? 0;
  const v = (db.prepare('SELECT COUNT(*) AS c FROM vocabulary').get() as { c: number })?.c ?? 0;
  const h =
    (db.prepare('SELECT COUNT(*) AS c FROM history_reports').get() as { c: number })?.c ?? 0;
  return { materials: Number(m), vocabulary: Number(v), history: Number(h) };
}

// ---------------------------------------------------------------------------
// Materials & Segments
// ---------------------------------------------------------------------------

function hydrateMaterial(db: DatabaseSync, row: Record<string, unknown>): Record<string, unknown> {
  const videoId = String(row.video_id);
  const segRows = db
    .prepare(
      `SELECT id, seg_index, start_time, end_time, text, furigana, translation, key_vocab_json, tokens_json
       FROM segments WHERE video_id = ? ORDER BY seg_index ASC`
    )
    .all(videoId) as Array<Record<string, unknown>>;

  const segments = segRows.map((s) => ({
    id: String(s.id),
    index: Number(s.seg_index),
    startTime: Number(s.start_time),
    endTime: Number(s.end_time),
    text: String(s.text),
    furigana: typeof s.furigana === 'string' && s.furigana ? s.furigana : undefined,
    translation: typeof s.translation === 'string' && s.translation ? s.translation : undefined,
    keyVocab: safeJsonParse(s.key_vocab_json, undefined),
    tokens: safeJsonParse(s.tokens_json, []),
  }));

  return {
    videoId,
    title: String(row.title),
    channel: String(row.channel || 'YouTube Creator'),
    language: row.language === 'ja' ? 'ja' : 'en',
    level: String(row.level || 'Intermediate'),
    durationSec: Number(row.duration_sec || 0),
    captionSource: String(row.caption_source || 'ai_generated'),
    captionNote: String(row.caption_note || ''),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
    segments,
  };
}

export function listMaterials(): Array<Record<string, unknown>> {
  const db = initDb();
  const rows = db
    .prepare('SELECT * FROM materials ORDER BY updated_at DESC')
    .all() as Array<Record<string, unknown>>;
  return rows.map((r) => hydrateMaterial(db, r));
}

export function getMaterial(videoId: string): Record<string, unknown> | null {
  if (!videoId) return null;
  const db = initDb();
  const row = db
    .prepare('SELECT * FROM materials WHERE video_id = ?')
    .get(videoId) as Record<string, unknown> | undefined;
  if (!row) return null;
  return hydrateMaterial(db, row);
}

export function saveMaterial(payload: Record<string, unknown>): Record<string, unknown> {
  const videoId = String(payload.videoId || '').trim();
  if (!videoId) {
    throw new Error('videoId is required.');
  }
  const db = initDb();
  const now = utcNow();
  const existing = db
    .prepare('SELECT created_at FROM materials WHERE video_id = ?')
    .get(videoId) as { created_at?: string } | undefined;
  const createdAt = existing?.created_at || String(payload.createdAt || now);

  db.exec('BEGIN');
  try {
    db.prepare(`
      INSERT INTO materials (
        video_id, title, channel, language, level, duration_sec,
        caption_source, caption_note, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(video_id) DO UPDATE SET
        title = excluded.title,
        channel = excluded.channel,
        language = excluded.language,
        level = excluded.level,
        duration_sec = excluded.duration_sec,
        caption_source = excluded.caption_source,
        caption_note = excluded.caption_note,
        updated_at = excluded.updated_at
    `).run(
      videoId,
      String(payload.title || `YouTube Video (${videoId})`),
      String(payload.channel || 'YouTube Creator'),
      payload.language === 'ja' ? 'ja' : 'en',
      String(payload.level || 'Intermediate'),
      Number(payload.durationSec || 0),
      String(payload.captionSource || 'ai_generated'),
      String(payload.captionNote || ''),
      createdAt,
      now
    );

    if (Array.isArray(payload.segments)) {
      db.prepare('DELETE FROM segments WHERE video_id = ?').run(videoId);
      const insertSeg = db.prepare(`
        INSERT INTO segments (
          id, video_id, seg_index, start_time, end_time,
          text, furigana, translation, key_vocab_json, tokens_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      payload.segments.forEach((rawSeg: unknown, idx: number) => {
        if (!rawSeg || typeof rawSeg !== 'object') return;
        const seg = rawSeg as Record<string, unknown>;
        insertSeg.run(
          String(seg.id || `seg-${idx}`),
          videoId,
          Number.isFinite(Number(seg.index)) ? Number(seg.index) : idx,
          Number(seg.startTime || 0),
          Number(seg.endTime || 0),
          String(seg.text || ''),
          typeof seg.furigana === 'string' && seg.furigana ? seg.furigana : null,
          typeof seg.translation === 'string' && seg.translation ? seg.translation : null,
          Array.isArray(seg.keyVocab) ? JSON.stringify(seg.keyVocab) : null,
          JSON.stringify(Array.isArray(seg.tokens) ? seg.tokens : [])
        );
      });
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  return getMaterial(videoId)!;
}

export function updateMaterialSegment(
  videoId: string,
  segmentId: string,
  text: string,
  tokens: unknown[]
): Record<string, unknown> | null {
  const db = initDb();
  const res = db
    .prepare(
      `UPDATE segments SET text = ?, tokens_json = ? WHERE video_id = ? AND id = ?`
    )
    .run(text, JSON.stringify(tokens), videoId, segmentId);
  if (Number(res.changes) === 0) return null;

  db.prepare('UPDATE materials SET updated_at = ? WHERE video_id = ?').run(utcNow(), videoId);
  const row = db
    .prepare(
      `SELECT id, seg_index, start_time, end_time, text, furigana, translation, key_vocab_json, tokens_json
       FROM segments WHERE video_id = ? AND id = ?`
    )
    .get(videoId, segmentId) as Record<string, unknown> | undefined;
  if (!row) return null;
  return {
    id: String(row.id),
    index: Number(row.seg_index),
    startTime: Number(row.start_time),
    endTime: Number(row.end_time),
    text: String(row.text),
    furigana: typeof row.furigana === 'string' ? row.furigana : undefined,
    translation: typeof row.translation === 'string' ? row.translation : undefined,
    keyVocab: safeJsonParse(row.key_vocab_json, undefined),
    tokens: safeJsonParse(row.tokens_json, []),
  };
}

export function deleteMaterial(videoId: string): boolean {
  const db = initDb();
  const res = db.prepare('DELETE FROM materials WHERE video_id = ?').run(videoId);
  return Number(res.changes) > 0;
}

// ---------------------------------------------------------------------------
// Vocabulary
// ---------------------------------------------------------------------------

export function listVocabItems(language?: string): Array<Record<string, unknown>> {
  const db = initDb();
  const rows = (
    language === 'en' || language === 'ja'
      ? db.prepare('SELECT * FROM vocabulary WHERE language = ? ORDER BY created_at DESC').all(language)
      : db.prepare('SELECT * FROM vocabulary ORDER BY created_at DESC').all()
  ) as Array<Record<string, unknown>>;

  return rows.map((r) => ({
    id: String(r.id),
    word: String(r.word),
    lemma: String(r.lemma),
    language: r.language === 'ja' ? 'ja' : 'en',
    reading: String(r.reading || ''),
    romaji: r.romaji ?? null,
    ipa: r.ipa ?? null,
    pitchAccent: r.pitch_accent ?? null,
    partOfSpeech: String(r.part_of_speech || ''),
    contextualMeaning: String(r.contextual_meaning || ''),
    dictionaryDefinitions: safeJsonParse(r.definitions_json, []),
    sourceSentence: String(r.source_sentence || ''),
    videoId: String(r.video_id || ''),
    videoTitle: String(r.video_title || ''),
    timestampSec: Number(r.timestamp_sec || 0),
    createdAt: String(r.created_at),
  }));
}

export function saveVocabItem(payload: Record<string, unknown>): Record<string, unknown> {
  const word = String(payload.word || '').trim();
  if (!word) {
    throw new Error('word is required.');
  }
  const db = initDb();
  const lang = payload.language === 'ja' ? 'ja' : 'en';
  const id = String(payload.id || `vocab-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`);
  const now = String(payload.createdAt || utcNow());

  // Deduplicate by (language, lower(word))
  db.prepare('DELETE FROM vocabulary WHERE language = ? AND lower(word) = lower(?) AND id != ?').run(
    lang,
    word,
    id
  );

  db.prepare(`
    INSERT INTO vocabulary (
      id, word, lemma, language, reading, romaji, ipa, pitch_accent,
      part_of_speech, contextual_meaning, definitions_json, source_sentence,
      video_id, video_title, timestamp_sec, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      word = excluded.word,
      lemma = excluded.lemma,
      reading = excluded.reading,
      romaji = excluded.romaji,
      ipa = excluded.ipa,
      pitch_accent = excluded.pitch_accent,
      part_of_speech = excluded.part_of_speech,
      contextual_meaning = excluded.contextual_meaning,
      definitions_json = excluded.definitions_json,
      source_sentence = excluded.source_sentence,
      video_id = excluded.video_id,
      video_title = excluded.video_title,
      timestamp_sec = excluded.timestamp_sec
  `).run(
    id,
    word,
    String(payload.lemma || word),
    lang,
    String(payload.reading || ''),
    payload.romaji != null ? String(payload.romaji) : null,
    payload.ipa != null ? String(payload.ipa) : null,
    payload.pitchAccent != null ? String(payload.pitchAccent) : null,
    String(payload.partOfSpeech || ''),
    String(payload.contextualMeaning || ''),
    JSON.stringify(Array.isArray(payload.dictionaryDefinitions) ? payload.dictionaryDefinitions : []),
    String(payload.sourceSentence || ''),
    String(payload.videoId || ''),
    String(payload.videoTitle || ''),
    Number(payload.timestampSec || 0),
    now
  );

  return listVocabItems().find((v) => v.id === id) || payload;
}

export function deleteVocabItem(id: string): boolean {
  const db = initDb();
  const res = db.prepare('DELETE FROM vocabulary WHERE id = ?').run(id);
  return Number(res.changes) > 0;
}

export function clearVocabItems(): number {
  const db = initDb();
  const res = db.prepare('DELETE FROM vocabulary').run();
  return Number(res.changes);
}

// ---------------------------------------------------------------------------
// History & Audio Recordings
// ---------------------------------------------------------------------------

const AUDIO_EXT_TO_MIME: Record<string, string> = {
  '.wav': 'audio/wav',
  '.webm': 'audio/webm',
  '.mp4': 'audio/mp4',
  '.m4a': 'audio/mp4',
  '.ogg': 'audio/ogg',
};

function extensionFromMime(mimeType?: string): string {
  const lower = (mimeType || '').toLowerCase();
  if (lower.includes('webm')) return '.webm';
  if (lower.includes('mp4') || lower.includes('m4a')) return '.mp4';
  if (lower.includes('ogg')) return '.ogg';
  return '.wav';
}

export function saveAudioRecordingBytes(audioBytes: Buffer, mimeType = 'audio/wav'): string {
  const audioDir = getAudioDir();
  fs.mkdirSync(audioDir, { recursive: true });
  const ext = extensionFromMime(mimeType);
  const recordingId = `rec_${crypto.randomBytes(8).toString('hex')}`;
  const outPath = path.resolve(audioDir, `${recordingId}${ext}`);
  if (!outPath.startsWith(audioDir + path.sep)) {
    throw new Error('Invalid recording output path.');
  }
  fs.writeFileSync(outPath, audioBytes);
  return recordingId;
}

export function getRecordingInfo(
  recordingId: string
): { filePath: string; mimeType: string } | null {
  if (!SAFE_ID_REGEX.test(recordingId)) return null;
  const audioDir = getAudioDir();
  for (const ext of ['.wav', '.webm', '.mp4', '.ogg']) {
    const candidate = path.resolve(audioDir, `${recordingId}${ext}`);
    if (!candidate.startsWith(audioDir + path.sep)) continue;
    if (fs.existsSync(candidate)) {
      return {
        filePath: candidate,
        mimeType: AUDIO_EXT_TO_MIME[ext] || 'audio/wav',
      };
    }
  }
  return null;
}

export function getRecordingPath(recordingId: string): string | null {
  return getRecordingInfo(recordingId)?.filePath ?? null;
}

export function listHistoryReports(): Array<Record<string, unknown>> {
  const db = initDb();
  const rows = db
    .prepare('SELECT report_json, audio_coaching_json, recording_id FROM history_reports ORDER BY created_at DESC')
    .all() as Array<{
    report_json: string;
    audio_coaching_json: string | null;
    recording_id: string | null;
  }>;

  return rows.map((row) => {
    const parsed = safeJsonParse<Record<string, unknown>>(row.report_json, {});
    if (row.recording_id) {
      parsed.recordingId = row.recording_id;
      parsed.audioUrl = `/api/audio/${row.recording_id}`;
    }
    if (row.audio_coaching_json && !parsed.audioCoaching) {
      parsed.audioCoaching = safeJsonParse(row.audio_coaching_json, undefined);
    }
    return parsed;
  });
}

export function saveHistoryReport(
  payload: Record<string, unknown>,
  audioBytes?: Buffer | null
): Record<string, unknown> {
  const db = initDb();
  const reportCopy: Record<string, unknown> = { ...payload };
  const id = String(reportCopy.id || `rep_${crypto.randomBytes(6).toString('hex')}`);
  reportCopy.id = id;
  const createdAt = String(reportCopy.createdAt || utcNow());
  reportCopy.createdAt = createdAt;

  let recordingId =
    typeof reportCopy.recordingId === 'string' && SAFE_ID_REGEX.test(reportCopy.recordingId)
      ? reportCopy.recordingId
      : null;

  // Support optional data URL audio extraction on direct POST /api/history
  let rawAudio: Buffer | null = audioBytes ?? null;
  if (!rawAudio && typeof reportCopy.audioDataUrl === 'string') {
    const match = /^data:audio\/[a-z0-9.+-]+;base64,([A-Za-z0-9+/=]+)$/i.exec(
      reportCopy.audioDataUrl
    );
    if (match) {
      rawAudio = Buffer.from(match[1], 'base64');
    }
  }
  delete reportCopy.audioDataUrl;

  if (!recordingId && rawAudio && rawAudio.length > 0) {
    recordingId = saveAudioRecordingBytes(rawAudio);
  }
  if (recordingId) {
    reportCopy.recordingId = recordingId;
    reportCopy.audioUrl = `/api/audio/${recordingId}`;
  }

  const audioCoachingJson = reportCopy.audioCoaching
    ? JSON.stringify(reportCopy.audioCoaching)
    : null;

  db.prepare(`
    INSERT INTO history_reports (
      id, video_id, video_title, channel, language, mode,
      target_text, recognized_transcript, overall_score,
      recording_id, report_json, audio_coaching_json, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      overall_score = excluded.overall_score,
      recording_id = COALESCE(excluded.recording_id, history_reports.recording_id),
      report_json = excluded.report_json,
      audio_coaching_json = COALESCE(excluded.audio_coaching_json, history_reports.audio_coaching_json)
  `).run(
    id,
    String(reportCopy.videoId || ''),
    String(reportCopy.videoTitle || ''),
    String(reportCopy.channel || ''),
    reportCopy.language === 'ja' ? 'ja' : 'en',
    reportCopy.mode === 'simultaneous' ? 'simultaneous' : 'listen_repeat',
    String(reportCopy.targetText || ''),
    String(reportCopy.recognizedTranscript || reportCopy.recognizedText || ''),
    Number(reportCopy.overallScore || 0),
    recordingId,
    JSON.stringify(reportCopy),
    audioCoachingJson,
    createdAt
  );

  return reportCopy;
}

export function deleteHistoryReport(id: string): boolean {
  const db = initDb();
  const row = db
    .prepare('SELECT recording_id FROM history_reports WHERE id = ?')
    .get(id) as { recording_id?: string | null } | undefined;
  const res = db.prepare('DELETE FROM history_reports WHERE id = ?').run(id);
  if (Number(res.changes) > 0 && row?.recording_id) {
    const recPath = getRecordingPath(row.recording_id);
    if (recPath) {
      fs.rmSync(recPath, { force: true });
    }
    return true;
  }
  return Number(res.changes) > 0;
}

export function clearHistoryReports(): number {
  const db = initDb();
  const rows = db
    .prepare('SELECT recording_id FROM history_reports WHERE recording_id IS NOT NULL')
    .all() as Array<{ recording_id: string }>;
  const res = db.prepare('DELETE FROM history_reports').run();
  for (const r of rows) {
    const recPath = getRecordingPath(r.recording_id);
    if (recPath) {
      fs.rmSync(recPath, { force: true });
    }
  }
  return Number(res.changes);
}

// ---------------------------------------------------------------------------
// Persistent Dictionary & TTS Caches
// ---------------------------------------------------------------------------

export function getCachedDictionary(cacheKey: string): Record<string, unknown> | null {
  if (!cacheKey) return null;
  const db = initDb();
  const row = db
    .prepare('SELECT result_json FROM dictionary_cache WHERE cache_key = ?')
    .get(cacheKey) as { result_json: string } | undefined;
  if (!row) return null;
  const parsed = safeJsonParse<Record<string, unknown> | null>(row.result_json, null);
  if (parsed && parsed.isDegraded !== true && parsed.source !== 'offline_fallback') {
    return parsed;
  }
  return null;
}

export function setCachedDictionary(
  cacheKey: string,
  language: string,
  word: string,
  sentenceHash: string,
  result: Record<string, unknown>
): void {
  if (!cacheKey || result.isDegraded === true || result.source === 'offline_fallback') return;
  const db = initDb();
  db.prepare(`
    INSERT INTO dictionary_cache (cache_key, language, word, sentence_hash, result_json, created_at)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(cache_key) DO UPDATE SET
      result_json = excluded.result_json,
      created_at = excluded.created_at
  `).run(cacheKey, language, word, sentenceHash, JSON.stringify(result), utcNow());
}

export function getCachedTts(cacheKey: string): { audioBase64: string; mimeType: string } | null {
  if (!cacheKey) return null;
  const db = initDb();
  const row = db
    .prepare('SELECT audio_base64, mime_type FROM tts_cache WHERE cache_key = ?')
    .get(cacheKey) as { audio_base64: string; mime_type: string } | undefined;
  if (!row?.audio_base64) return null;
  return {
    audioBase64: row.audio_base64,
    mimeType: row.mime_type || 'audio/wav',
  };
}

export function setCachedTts(
  cacheKey: string,
  language: string,
  text: string,
  audioBase64: string,
  mimeType = 'audio/wav'
): void {
  if (!cacheKey || !audioBase64) return;
  const db = initDb();
  db.prepare(`
    INSERT INTO tts_cache (cache_key, language, text, mime_type, audio_base64, created_at)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(cache_key) DO UPDATE SET
      audio_base64 = excluded.audio_base64,
      mime_type = excluded.mime_type,
      created_at = excluded.created_at
  `).run(cacheKey, language, text, mimeType, audioBase64, utcNow());
}

// ---------------------------------------------------------------------------
// One-Time localStorage Import
// ---------------------------------------------------------------------------

export function importLocalStorage(payload: Record<string, unknown>) {
  const imported = { materials: 0, vocabulary: 0, history: 0 };
  const skipped = { materials: 0, vocabulary: 0, history: 0 };
  const errors: string[] = [];

  if (Array.isArray(payload.materials)) {
    for (const item of payload.materials) {
      if (item && typeof item === 'object' && typeof (item as Record<string, unknown>).videoId === 'string') {
        try {
          saveMaterial(item as Record<string, unknown>);
          imported.materials += 1;
        } catch (err) {
          skipped.materials += 1;
          errors.push(`material: ${String(err)}`);
        }
      } else {
        skipped.materials += 1;
        errors.push('material missing videoId');
      }
    }
  }

  if (Array.isArray(payload.vocabulary)) {
    for (const item of payload.vocabulary) {
      if (item && typeof item === 'object' && typeof (item as Record<string, unknown>).word === 'string') {
        try {
          saveVocabItem(item as Record<string, unknown>);
          imported.vocabulary += 1;
        } catch (err) {
          skipped.vocabulary += 1;
          errors.push(`vocabulary: ${String(err)}`);
        }
      } else {
        skipped.vocabulary += 1;
        errors.push('vocabulary missing word');
      }
    }
  }

  if (Array.isArray(payload.history)) {
    for (const item of payload.history) {
      if (item && typeof item === 'object' && typeof (item as Record<string, unknown>).id === 'string') {
        try {
          saveHistoryReport(item as Record<string, unknown>);
          imported.history += 1;
        } catch (err) {
          skipped.history += 1;
          errors.push(`history: ${String(err)}`);
        }
      } else {
        skipped.history += 1;
        errors.push('history missing id');
      }
    }
  }

  return {
    imported,
    skipped,
    errors,
    counts: getCounts(),
  };
}
