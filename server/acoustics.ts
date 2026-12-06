/**
 * Deterministic 4-pillar shadowing acoustic scorer & hard validation gates (TypeScript port).
 *
 * Preserves EchoLearning's local deterministic DSP math:
 * - Strict RIFF/WAVE header validation (16-bit mono PCM)
 * - Active-speech RMS dB & silence ratio (long-pause tolerant for Simultaneous mode)
 * - 60-400 Hz autocorrelation F0 pitch contour + gender-fair logarithmic Semitone F0 std
 * - EN/JA word/character alignment with 0.5x function-word weighting & self-repair non-penalty
 * - Hard gates for corrupt WAV, silence, short (<0.8s) takes, and ASR hallucination phrases
 * - Mode-adaptive 4-pillar weighting (Listen-and-Repeat 30/30/20/20; Simultaneous 25/20/30/25)
 */

export interface WavAcoustics {
  isValidWav: boolean;
  isSilent: boolean;
  durationSec: number;
  rmsDb: number;
  energyDb: number;
  energyDynamicRangeDb: number;
  pauseCount: number;
  silenceRatio: number;
  voicedFrames: number;
  f0StdHz: number;
  f0StdSt: number;
  f0MedianHz: number;
  pitchContour: number[];
  peakClipRatio: number;
  isClipped: boolean;
  error?: string;
}

export interface AudioPhonemeIssue {
  word: string;
  phoneme_or_mora: string;
  observed_issue: string;
  how_to_fix: string;
  severity: 'low' | 'medium' | 'high';
}

export interface AudioCoachingFeedback {
  phoneme_issues: AudioPhonemeIssue[];
  rhythm_and_intonation_notes: string[];
  top_2_actionable_drills: string[];
  encouragement: string;
}

const EN_FUNCTION_WORDS = new Set([
  'a', 'an', 'the', 'and', 'or', 'but', 'if', 'of', 'in', 'on', 'at', 'to', 'for',
  'with', 'by', 'as', 'is', 'am', 'are', 'was', 'were', 'be', 'been', 'being',
  'have', 'has', 'had', 'do', 'does', 'did', 'that', 'this', 'it', 'its', 'from',
  'into', 'about', 'so', 'than', 'then', 'we', 'you', 'i', 'he', 'she', 'they',
]);

const JA_PARTICLES = new Set([
  'は', 'が', 'を', 'に', 'で', 'と', 'の', 'へ', 'も', 'や', 'か', 'ね', 'よ', 'な', 'さ',
]);

const ASR_BOH_PHRASES = new Set([
  'thank you for watching',
  'thanks for watching',
  'subscribe',
  'please subscribe',
  'like and subscribe',
  'you',
  'thank you',
  'ご視聴ありがとうございました',
  'チャンネル登録お願いします',
]);

export function cleanAsrRepetitions(text: string): string {
  if (!text) return '';
  let s = text.trim();
  // Collapse spurious spaces between CJK characters
  s = s.replace(/(?<=[\u3040-\u30ff\u4e00-\u9faf])\s+(?=[\u3040-\u30ff\u4e00-\u9faf])/g, '');
  // Collapse 3+ consecutive repetitions of short phrases
  s = s.replace(/(.{1,25}?)(?:[、。,\s]*\1){2,}/g, '$1');
  return s.replace(/\s{2,}/g, ' ').trim();
}

export function countEnglishSyllables(text: string): number {
  const words = (text.toLowerCase().match(/[a-z']+/g) || []).filter(Boolean);
  let total = 0;
  for (const w of words) {
    const clean = w.replace(/'/g, '');
    if (clean.length <= 3) {
      total += 1;
      continue;
    }
    const stripped = clean.replace(/(?:[^laeiouy]es|ed|[^laeiouy]e)$/, '').replace(/^y/, '');
    const groups = stripped.match(/[aeiouy]{1,2}/g);
    total += Math.max(1, groups ? groups.length : 1);
  }
  return Math.max(1, total);
}

export function countJapaneseMoras(text: string): number {
  const clean = text.replace(/[\s、。！？「」『』.,!?\-()（）]/g, '');
  if (!clean) return 1;
  const smallKana = /[ゃゅょぁぃぅぇぉャュョァィゥェォ]/;
  let moras = 0;
  for (const ch of clean) {
    if (smallKana.test(ch)) continue;
    // Kanji averages ~1.8 moras when reading isn't expanded
    if (/[\u4e00-\u9faf]/.test(ch)) {
      moras += 1.8;
    } else {
      moras += 1;
    }
  }
  return Math.max(1, Math.round(moras));
}

export function getMinDurationSec(targetText: string, language: string): number {
  const clean = (targetText || '').trim();
  if (!clean) return 0.8;
  const units = language === 'ja' ? countJapaneseMoras(clean) : clean.split(/\s+/).length;
  return units <= 2 ? 0.5 : 0.8;
}

function parsePcm16MonoWav(buf: Buffer): {
  valid: boolean;
  sampleRate: number;
  samples: Int16Array;
  error?: string;
} {
  if (!buf || buf.length < 44) {
    return { valid: false, sampleRate: 0, samples: new Int16Array(0), error: 'WAV buffer too short.' };
  }
  if (buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') {
    return { valid: false, sampleRate: 0, samples: new Int16Array(0), error: 'Invalid RIFF/WAVE header.' };
  }

  let offset = 12;
  let audioFormat = 0;
  let numChannels = 0;
  let sampleRate = 0;
  let bitsPerSample = 0;
  let dataOffset = -1;
  let dataSize = 0;

  while (offset + 8 <= buf.length) {
    const chunkId = buf.toString('ascii', offset, offset + 4);
    const chunkSize = buf.readUInt32LE(offset + 4);
    const chunkStart = offset + 8;

    if (chunkId === 'fmt ' && chunkStart + 16 <= buf.length) {
      audioFormat = buf.readUInt16LE(chunkStart);
      numChannels = buf.readUInt16LE(chunkStart + 2);
      sampleRate = buf.readUInt32LE(chunkStart + 4);
      bitsPerSample = buf.readUInt16LE(chunkStart + 14);
    } else if (chunkId === 'data') {
      dataOffset = chunkStart;
      dataSize = Math.min(chunkSize, buf.length - chunkStart);
      break;
    }
    offset = chunkStart + chunkSize + (chunkSize % 2);
  }

  if (audioFormat !== 1) {
    return { valid: false, sampleRate: 0, samples: new Int16Array(0), error: `Unsupported WAV format=${audioFormat}` };
  }
  if (numChannels !== 1) {
    return { valid: false, sampleRate: 0, samples: new Int16Array(0), error: `Expected mono WAV (nchannels=${numChannels})` };
  }
  if (bitsPerSample !== 16) {
    return { valid: false, sampleRate: 0, samples: new Int16Array(0), error: `Expected 16-bit PCM WAV (bits=${bitsPerSample})` };
  }
  if (dataOffset < 0 || dataSize < 2 || sampleRate <= 0) {
    return { valid: false, sampleRate: 0, samples: new Int16Array(0), error: 'Missing PCM audio data chunk.' };
  }

  const count = Math.floor(dataSize / 2);
  const samples = new Int16Array(count);
  for (let i = 0; i < count; i += 1) {
    samples[i] = buf.readInt16LE(dataOffset + i * 2);
  }
  return { valid: true, sampleRate, samples };
}

function extractPitchContour(samples: Int16Array, sampleRate: number): {
  voicedFrames: number;
  f0MedianHz: number;
  f0StdHz: number;
  f0StdSt: number;
  pitchContour: number[];
} {
  const frameLen = Math.max(256, Math.round(sampleRate * 0.04)); // 40ms
  const totalFrames = Math.floor((samples.length - frameLen) / Math.max(1, Math.round(sampleRate * 0.02)));
  const maxEvalFrames = 200;
  const hop =
    totalFrames > maxEvalFrames
      ? Math.max(1, Math.floor((samples.length - frameLen) / maxEvalFrames))
      : Math.max(1, Math.round(sampleRate * 0.02));

  const minLag = Math.max(2, Math.floor(sampleRate / 400)); // 400 Hz ceiling
  const maxLag = Math.min(frameLen - 2, Math.ceil(sampleRate / 60)); // 60 Hz floor (preserves low male voices)

  const f0Values: number[] = [];

  for (let start = 0; start + frameLen <= samples.length && f0Values.length < maxEvalFrames; start += hop) {
    let energy = 0;
    for (let i = 0; i < frameLen; i += 1) {
      const v = samples[start + i] / 32768;
      energy += v * v;
    }
    const rms = Math.sqrt(energy / frameLen);
    if (rms < 0.012) continue;

    let bestLag = 0;
    let bestCorr = 0;
    for (let lag = minLag; lag <= maxLag; lag += 1) {
      let sum = 0;
      let normA = 0;
      let normB = 0;
      const limit = frameLen - lag;
      for (let i = 0; i < limit; i += 2) {
        const a = samples[start + i] / 32768;
        const b = samples[start + i + lag] / 32768;
        sum += a * b;
        normA += a * a;
        normB += b * b;
      }
      const denom = Math.sqrt(normA * normB);
      if (denom > 1e-9) {
        const corr = sum / denom;
        if (corr > bestCorr) {
          bestCorr = corr;
          bestLag = lag;
        }
      }
    }

    if (bestCorr >= 0.48 && bestLag > 0) {
      const f0 = sampleRate / bestLag;
      if (f0 >= 60 && f0 <= 400) {
        f0Values.push(Number(f0.toFixed(1)));
      }
    }
  }

  if (f0Values.length === 0) {
    return { voicedFrames: 0, f0MedianHz: 0, f0StdHz: 0, f0StdSt: 0, pitchContour: [] };
  }

  const sorted = [...f0Values].sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)];
  const mean = f0Values.reduce((s, v) => s + v, 0) / f0Values.length;
  const stdHz = Math.sqrt(
    f0Values.reduce((s, v) => s + (v - mean) * (v - mean), 0) / f0Values.length
  );

  // Gender-fair logarithmic Semitone scale relative to speaker's own median F0
  const stVals = f0Values.map((f) => 12 * Math.log2(f / Math.max(40, median)));
  const stMean = stVals.reduce((s, v) => s + v, 0) / stVals.length;
  const stdSt = Math.sqrt(
    stVals.reduce((s, v) => s + (v - stMean) * (v - stMean), 0) / stVals.length
  );

  // Downsample contour to <= 120 points for UI rendering
  const contour =
    f0Values.length <= 120
      ? f0Values
      : Array.from({ length: 120 }, (_, i) => {
          const idx = Math.floor((i * f0Values.length) / 120);
          return f0Values[idx];
        });

  return {
    voicedFrames: f0Values.length,
    f0MedianHz: Number(median.toFixed(1)),
    f0StdHz: Number(stdHz.toFixed(2)),
    f0StdSt: Number(stdSt.toFixed(2)),
    pitchContour: contour,
  };
}

export function analyzeWavAcoustics(wavBuffer: Buffer): WavAcoustics {
  const parsed = parsePcm16MonoWav(wavBuffer);
  if (!parsed.valid) {
    return {
      isValidWav: false,
      isSilent: true,
      durationSec: 0,
      rmsDb: -90,
      energyDb: -90,
      energyDynamicRangeDb: 0,
      pauseCount: 0,
      silenceRatio: 1,
      voicedFrames: 0,
      f0StdHz: 0,
      f0StdSt: 0,
      f0MedianHz: 0,
      pitchContour: [],
      peakClipRatio: 0,
      isClipped: false,
      error: parsed.error,
    };
  }

  const { samples, sampleRate } = parsed;
  const durationSec = Number((samples.length / sampleRate).toFixed(2));
  const winLen = Math.max(160, Math.round(sampleRate * 0.05)); // 50ms windows
  let windowCount = 0;
  let activeWindows = 0;
  let totalRmsSq = 0;
  let activeRmsSq = 0;
  let clippedSamples = 0;
  let silentRun = 0;
  let pauseCount = 0;
  let seenSpeech = false;
  const windowDbs: number[] = [];

  for (let i = 0; i < samples.length; i += 1) {
    if (Math.abs(samples[i]) >= 32400) clippedSamples += 1;
  }

  for (let start = 0; start < samples.length; start += winLen) {
    const end = Math.min(samples.length, start + winLen);
    let sq = 0;
    for (let i = start; i < end; i += 1) {
      const v = samples[i] / 32768;
      sq += v * v;
    }
    const rms = Math.sqrt(sq / Math.max(1, end - start));
    const dbVal = 20 * Math.log10(Math.max(1e-6, rms));
    windowDbs.push(dbVal);
    totalRmsSq += rms * rms;
    windowCount += 1;

    if (dbVal >= -42) {
      if (seenSpeech && silentRun >= 5) {
        // >= 250ms pause between speech segments
        pauseCount += 1;
      }
      seenSpeech = true;
      silentRun = 0;
      activeWindows += 1;
      activeRmsSq += rms * rms;
    } else if (seenSpeech) {
      silentRun += 1;
    }
  }

  const overallRms = Math.sqrt(totalRmsSq / Math.max(1, windowCount));
  const activeRms = activeWindows > 0 ? Math.sqrt(activeRmsSq / activeWindows) : overallRms;
  const rmsDb = Number(
    (20 * Math.log10(Math.max(1e-6, activeWindows >= 4 ? activeRms : overallRms))).toFixed(1)
  );
  const silenceRatio = Number(
    ((windowCount - activeWindows) / Math.max(1, windowCount)).toFixed(2)
  );

  const sortedDbs = [...windowDbs].sort((a, b) => a - b);
  const p90 = sortedDbs[Math.min(sortedDbs.length - 1, Math.floor(sortedDbs.length * 0.9))] ?? -90;
  const p20 = sortedDbs[Math.floor(sortedDbs.length * 0.2)] ?? -90;
  const dynamicRangeDb = Number(Math.max(0, p90 - p20).toFixed(1));

  const pitch = extractPitchContour(samples, sampleRate);
  const peakClipRatio = Number((clippedSamples / Math.max(1, samples.length)).toFixed(4));
  const isSilent =
    rmsDb < -46 || (activeWindows < 3 && pitch.voicedFrames < 5);

  return {
    isValidWav: true,
    isSilent,
    durationSec,
    rmsDb,
    energyDb: rmsDb,
    energyDynamicRangeDb: dynamicRangeDb,
    pauseCount,
    silenceRatio,
    voicedFrames: pitch.voicedFrames,
    f0StdHz: pitch.f0StdHz,
    f0StdSt: pitch.f0StdSt,
    f0MedianHz: pitch.f0MedianHz,
    pitchContour: pitch.pitchContour,
    peakClipRatio,
    isClipped: peakClipRatio > 0.015,
  };
}

function normalizeToken(token: string, language: string): string {
  const cleaned = token
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[.,!?;:'"()「」『』、。！？—\-…]+/g, '')
    .trim();
  if (language === 'ja') {
    // Convert katakana to hiragana for fair reading comparison
    return cleaned.replace(/[\u30a1-\u30f6]/g, (ch) =>
      String.fromCharCode(ch.charCodeAt(0) - 0x60)
    );
  }
  return cleaned;
}

function splitTokensForAlignment(text: string, language: string): string[] {
  const cleaned = (text || '').trim();
  if (!cleaned) return [];
  if (language === 'ja') {
    // Segment Japanese into compact lexical runs (kanji/kana/alphanumeric chunks)
    const chunks =
      cleaned.match(/[\u4e00-\u9faf]+|[\u3040-\u309f]{1,3}|[\u30a0-\u30ff]+|[A-Za-z0-9]+/g) || [];
    return chunks.filter((c) => normalizeToken(c, 'ja').length > 0);
  }
  return cleaned
    .split(/\s+/)
    .map((w) => w.replace(/^[^A-Za-z0-9']+|[^A-Za-z0-9']+$/g, ''))
    .filter(Boolean);
}

function levenshtein(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  const prev = new Array<number>(n + 1);
  const curr = new Array<number>(n + 1);
  for (let j = 0; j <= n; j += 1) prev[j] = j;
  for (let i = 1; i <= m; i += 1) {
    curr[0] = i;
    for (let j = 1; j <= n; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
    }
    for (let j = 0; j <= n; j += 1) prev[j] = curr[j];
  }
  return prev[n];
}

export function computeDeterministicWordDiff(
  targetText: string,
  recognizedText: string,
  language: string
) {
  const tRaw = splitTokensForAlignment(targetText, language);
  const sRaw = splitTokensForAlignment(cleanAsrRepetitions(recognizedText), language);
  const tNorm = tRaw.map((w) => normalizeToken(w, language));
  const sNorm = sRaw.map((w) => normalizeToken(w, language));

  // DP edit alignment: exact O(m*n) for short/medium takes; memory-bounded banded DP for long (>10 min) transcripts
  const m = tNorm.length;
  const n = sNorm.length;
  type AlignOp = { op: 'match' | 'sub' | 'del' | 'ins'; ti?: number; si?: number };
  const ops: AlignOp[] = [];

  if (m * n <= 250_000) {
    const dp: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0));
    for (let i = 0; i <= m; i += 1) dp[i][0] = i;
    for (let j = 0; j <= n; j += 1) dp[0][j] = j;

    for (let i = 1; i <= m; i += 1) {
      for (let j = 1; j <= n; j += 1) {
        const subCost = tNorm[i - 1] === sNorm[j - 1] ? 0 : 1;
        dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + subCost);
      }
    }

    let i = m;
    let j = n;
    while (i > 0 || j > 0) {
      if (i > 0 && j > 0 && tNorm[i - 1] === sNorm[j - 1] && dp[i][j] === dp[i - 1][j - 1]) {
        ops.push({ op: 'match', ti: i - 1, si: j - 1 });
        i -= 1;
        j -= 1;
      } else if (i > 0 && j > 0 && dp[i][j] === dp[i - 1][j - 1] + 1) {
        ops.push({ op: 'sub', ti: i - 1, si: j - 1 });
        i -= 1;
        j -= 1;
      } else if (i > 0 && dp[i][j] === dp[i - 1][j] + 1) {
        ops.push({ op: 'del', ti: i - 1 });
        i -= 1;
      } else {
        ops.push({ op: 'ins', si: j - 1 });
        j -= 1;
      }
    }
    ops.reverse();
  } else {
    // Banded DP along diagonal ratio (handles 10-60 min transcripts in <25ms and <4MB RAM)
    const INF = 1e9;
    const ratio = m > 0 ? n / m : 1;
    const halfBand = Math.min(260, Math.max(80, Math.round(Math.abs(m - n) * 0.25) + 90));
    const width = halfBand * 2 + 1;
    const dpFlat = new Int32Array((m + 1) * width).fill(INF);
    const colStart = new Int32Array(m + 1);

    for (let i = 0; i <= m; i += 1) {
      const center = Math.round(i * ratio);
      const start = Math.max(0, center - halfBand);
      colStart[i] = start;
      const end = Math.min(n, start + width - 1);
      for (let j = start; j <= end; j += 1) {
        const idx = i * width + (j - start);
        if (i === 0) {
          dpFlat[idx] = j;
        } else if (j === 0) {
          dpFlat[idx] = i;
        } else {
          const prevStart = colStart[i - 1];
          const upOff = j - prevStart;
          const up = upOff >= 0 && upOff < width ? dpFlat[(i - 1) * width + upOff] : INF;
          const diagOff = j - 1 - prevStart;
          const diag = diagOff >= 0 && diagOff < width ? dpFlat[(i - 1) * width + diagOff] : INF;
          const leftOff = j - 1 - start;
          const left = leftOff >= 0 && leftOff < width ? dpFlat[i * width + leftOff] : INF;
          const subCost = tNorm[i - 1] === sNorm[j - 1] ? 0 : 1;
          dpFlat[idx] = Math.min(up + 1, left + 1, diag + subCost);
        }
      }
    }

    const getCell = (r: number, c: number): number => {
      if (r < 0 || c < 0 || r > m || c > n) return INF;
      const off = c - colStart[r];
      if (off < 0 || off >= width) return INF;
      return dpFlat[r * width + off];
    };

    let i = m;
    let j = n;
    while (i > 0 || j > 0) {
      const cur = getCell(i, j);
      if (cur >= INF) {
        // Fallback step toward diagonal if outside band boundary
        if (i > 0 && j > 0) {
          if (tNorm[i - 1] === sNorm[j - 1]) {
            ops.push({ op: 'match', ti: i - 1, si: j - 1 });
          } else {
            ops.push({ op: 'sub', ti: i - 1, si: j - 1 });
          }
          i -= 1;
          j -= 1;
        } else if (i > 0) {
          ops.push({ op: 'del', ti: i - 1 });
          i -= 1;
        } else {
          ops.push({ op: 'ins', si: j - 1 });
          j -= 1;
        }
        continue;
      }
      if (i > 0 && j > 0 && tNorm[i - 1] === sNorm[j - 1] && cur === getCell(i - 1, j - 1)) {
        ops.push({ op: 'match', ti: i - 1, si: j - 1 });
        i -= 1;
        j -= 1;
      } else if (i > 0 && j > 0 && cur === getCell(i - 1, j - 1) + 1) {
        ops.push({ op: 'sub', ti: i - 1, si: j - 1 });
        i -= 1;
        j -= 1;
      } else if (i > 0 && cur === getCell(i - 1, j) + 1) {
        ops.push({ op: 'del', ti: i - 1 });
        i -= 1;
      } else if (j > 0) {
        ops.push({ op: 'ins', si: j - 1 });
        j -= 1;
      } else {
        ops.push({ op: 'del', ti: i - 1 });
        i -= 1;
      }
    }
    ops.reverse();
  }

  const wordDiff: Array<Record<string, unknown>> = [];
  const wordAnalysis: Array<Record<string, unknown>> = [];
  const priorityTokens: Array<Record<string, unknown>> = [];

  let totalWeight = 0;
  let matchedWeight = 0;
  let omittedCount = 0;
  let substitutedCount = 0;
  let insertedCount = 0;
  let uncertainCount = 0;
  let repairCount = 0;

  for (let k = 0; k < ops.length; k += 1) {
    const item = ops[k];
    if (item.op === 'match' && item.ti !== undefined) {
      const word = tRaw[item.ti];
      const norm = tNorm[item.ti];
      const isFunc = language === 'ja' ? JA_PARTICLES.has(norm) : EN_FUNCTION_WORDS.has(norm);
      const weight = isFunc ? 0.5 : 1.0;
      totalWeight += weight;
      matchedWeight += weight;
      wordDiff.push({ word, status: 'correct' });
      wordAnalysis.push({ word, status: 'correct', expectedWord: word });
    } else if (item.op === 'del' && item.ti !== undefined) {
      const word = tRaw[item.ti];
      const norm = tNorm[item.ti];
      const isFunc = language === 'ja' ? JA_PARTICLES.has(norm) : EN_FUNCTION_WORDS.has(norm);
      totalWeight += isFunc ? 0.5 : 1.0;
      omittedCount += 1;
      const entry = {
        word,
        expectedWord: word,
        status: 'omitted',
        isContentWord: !isFunc,
        index: item.ti,
        explanation: `Omitted '${word}' from the target script.`,
      };
      wordDiff.push(entry);
      wordAnalysis.push({ word, expectedWord: word, status: 'missing' });
      priorityTokens.push(entry);
    } else if (item.op === 'ins' && item.si !== undefined) {
      const spoken = sRaw[item.si];
      const spokenNorm = sNorm[item.si];
      // Self-repair check: partial prefix immediately before matching word -> 0 penalty
      const nextOp = ops[k + 1];
      const nextTargetNorm =
        nextOp && nextOp.op === 'match' && nextOp.ti !== undefined ? tNorm[nextOp.ti] : '';
      if (
        nextTargetNorm &&
        spokenNorm.length >= 2 &&
        spokenNorm.length < nextTargetNorm.length &&
        nextTargetNorm.startsWith(spokenNorm)
      ) {
        repairCount += 1;
        wordDiff.push({
          word: spoken,
          status: 'self_repair',
          explanation: `Natural self-repair before '${tRaw[nextOp.ti!]}'.`,
        });
      } else {
        insertedCount += 1;
        wordDiff.push({ word: spoken, status: 'added', explanation: `Extra word '${spoken}'.` });
      }
    } else if (item.op === 'sub' && item.ti !== undefined && item.si !== undefined) {
      const expected = tRaw[item.ti];
      const spoken = sRaw[item.si];
      const expNorm = tNorm[item.ti];
      const spkNorm = sNorm[item.si];
      const isFunc = language === 'ja' ? JA_PARTICLES.has(expNorm) : EN_FUNCTION_WORDS.has(expNorm);
      const weight = isFunc ? 0.5 : 1.0;
      totalWeight += weight;

      const dist = levenshtein(expNorm, spkNorm);
      const maxLen = Math.max(1, expNorm.length, spkNorm.length);
      const sim = 1 - dist / maxLen;

      if (sim >= 0.65) {
        uncertainCount += 1;
        matchedWeight += weight * 0.7;
        wordDiff.push({
          word: spoken,
          expectedWord: expected,
          status: 'stt_uncertain',
          explanation: `Close match ('${spoken}' vs '${expected}'); check crisp articulation.`,
        });
        wordAnalysis.push({ word: spoken, expectedWord: expected, status: 'uncertain' });
      } else {
        substitutedCount += 1;
        const entry = {
          word: spoken,
          expectedWord: expected,
          status: 'substituted',
          isContentWord: !isFunc,
          index: item.ti,
          explanation: `Heard '${spoken}' instead of '${expected}'.`,
        };
        wordDiff.push(entry);
        wordAnalysis.push({ word: spoken, expectedWord: expected, status: 'substituted' });
        priorityTokens.push(entry);
      }
    }
  }

  // Sort content-word errors ahead of function-word errors
  priorityTokens.sort((a, b) => Number(Boolean(b.isContentWord)) - Number(Boolean(a.isContentWord)));

  const baseAcc = totalWeight > 0 ? (matchedWeight / totalWeight) * 100 : 0;
  const insertionPenalty = m > 0 ? Math.min(25, (insertedCount / Math.max(1, m)) * 35) : 0;
  const contentAccuracyEstimate = Number(Math.max(0, Math.min(100, baseAcc - insertionPenalty)).toFixed(1));

  return {
    wordDiff,
    wordAnalysis,
    priorityTokens,
    targetTokenCount: m,
    spokenTokenCount: n,
    omittedCount,
    substitutedCount,
    insertedCount,
    uncertainSttCount: uncertainCount,
    repairCount,
    contentAccuracyEstimate,
  };
}

export function evaluateAcousticsAndAlignment(params: {
  targetText: string;
  recognizedText: string;
  language: 'en' | 'ja';
  durationSec: number;
  targetDurationSec: number;
  acoustics: WavAcoustics;
  mode?: 'listen_repeat' | 'simultaneous';
  simulatedTake?: boolean;
}): Record<string, unknown> {
  const {
    targetText,
    language,
    acoustics,
    mode = 'listen_repeat',
    simulatedTake = false,
  } = params;
  const cleanSpoken = cleanAsrRepetitions(params.recognizedText || '');
  const effDur = Math.max(0.1, params.durationSec || acoustics.durationSec || 0.1);
  const effTargetDur = Math.max(0.5, params.targetDurationSec || effDur);
  const minDur = getMinDurationSec(targetText, language);

  // Hard Validation Gates (0-score fast fail, Gemini coaching bypassed)
  const buildHardGateReport = (reason: string, status: string) => {
    const targetTokens = splitTokensForAlignment(targetText, language);
    return {
      assessmentStatus: status,
      hardGateTriggered: true,
      isValidWav: acoustics.isValidWav,
      isSilent: acoustics.isSilent,
      overallScore: 0,
      accuracyScore: 0,
      pronunciationScore: 0,
      fluencyScore: 0,
      prosodyScore: 0,
      intonationScore: 0,
      rhythmScore: 0,
      targetText,
      recognizedText: cleanSpoken,
      recognizedTranscript: cleanSpoken,
      durationSec: effDur,
      targetDurationSec: effTargetDur,
      rmsDb: acoustics.rmsDb,
      pauseCount: acoustics.pauseCount,
      unplannedPauseCount: 0,
      silenceRatio: acoustics.silenceRatio,
      voicedFrames: acoustics.voicedFrames,
      f0StdHz: acoustics.f0StdHz,
      f0StdSt: acoustics.f0StdSt,
      pitchContour: acoustics.pitchContour,
      isClipped: acoustics.isClipped,
      speechRateValue: 0,
      targetRateValue: 0,
      speechRateUnit: language === 'ja' ? 'moras/min' : 'wpm',
      wordDiff: targetTokens.map((w) => ({ word: w, expectedWord: w, status: 'omitted' })),
      wordAnalysis: targetTokens.map((w) => ({ word: w, expectedWord: w, status: 'missing' })),
      priorityTokens: [],
      dimensions: { contentAccuracy: 0, pronunciation: 0, fluency: 0, prosody: 0 },
      metrics: {
        speechRateValue: 0,
        targetRateValue: 0,
        speechRateUnit: language === 'ja' ? 'moras/min' : 'wpm',
        durationSec: effDur,
        targetDurationSec: effTargetDur,
        omittedCount: targetTokens.length,
        substitutedCount: 0,
        uncertainSttCount: 0,
      },
      scoreExplanation: reason,
      feedback: reason,
      pronunciationFeedback: [],
      intonationTips: [reason],
      improvementSuggestions: ['Check microphone input level and speak the full target sentence clearly.'],
      actionableImprovements: ['Check microphone input level and speak the full target sentence clearly.'],
      coachingSource: 'hard_gate',
    };
  };

  if (!simulatedTake) {
    if (!acoustics.isValidWav) {
      return buildHardGateReport(
        acoustics.error || 'Recorded audio could not be decoded as valid 16-bit mono WAV.',
        'invalid_audio'
      );
    }
    if (acoustics.isSilent) {
      return buildHardGateReport(
        'No clear speech detected in the recording (audio was silent or below microphone threshold).',
        'silent_recording'
      );
    }
    if (effDur < minDur) {
      return buildHardGateReport(
        `Recording was too short (${effDur.toFixed(1)}s). Speak the full target phrase and try again.`,
        'too_short'
      );
    }
  }

  if (!cleanSpoken) {
    return buildHardGateReport(
      'No recognizable speech transcript was captured. Try speaking closer to the microphone.',
      'no_speech_detected'
    );
  }

  const diff = computeDeterministicWordDiff(targetText, cleanSpoken, language);

  // Hallucination filter: known boilerplate phrase with 0% overlap with target
  const normSpokenLower = cleanSpoken.toLowerCase().replace(/[!.?,。！？]/g, '').trim();
  if (
    ASR_BOH_PHRASES.has(normSpokenLower) &&
    diff.contentAccuracyEstimate === 0
  ) {
    return buildHardGateReport(
      'Background noise triggered a non-target ASR artifact. Please retry in a quieter spot.',
      'hallucination_filtered'
    );
  }

  // Pillar 1: Content Accuracy
  const accuracyScore = diff.contentAccuracyEstimate;

  // Pillar 2: Pronunciation Clarity
  const totalTarget = Math.max(1, diff.targetTokenCount);
  const subRatio = diff.substitutedCount / totalTarget;
  const uncRatio = diff.uncertainSttCount / totalTarget;
  const clipPenalty = acoustics.isClipped ? 6 : 0;
  const pronunciationScore = Number(
    Math.max(
      0,
      Math.min(100, accuracyScore * 0.65 + (100 - subRatio * 90 - uncRatio * 35) * 0.35 - clipPenalty)
    ).toFixed(1)
  );

  // Pillar 3: Fluency & Pacing
  const clauseBoundaries = (targetText.match(/[,;:.!?、。！？]/g) || []).length;
  const unplannedPauseCount = Math.max(0, acoustics.pauseCount - clauseBoundaries);
  const activeTimeSec = Math.max(0.4, effDur * Math.max(0.25, 1 - acoustics.silenceRatio));
  const spokenUnits =
    language === 'ja' ? countJapaneseMoras(cleanSpoken) : Math.max(1, diff.spokenTokenCount);
  const targetUnits =
    language === 'ja' ? countJapaneseMoras(targetText) : Math.max(1, diff.targetTokenCount);
  const speechRateValue = Number(((spokenUnits / activeTimeSec) * 60).toFixed(1));
  const targetRateValue = Number(((targetUnits / effTargetDur) * 60).toFixed(1));

  const rateRatio = targetRateValue > 0 ? speechRateValue / targetRateValue : 1;
  const rateDev = Math.abs(1 - rateRatio);
  const rateScore = Math.max(40, 100 - rateDev * 75);
  const pausePenalty = Math.min(35, unplannedPauseCount * 5.5);
  const durationLatencySec = Math.max(0, effDur - effTargetDur);
  const latencyPenalty =
    mode === 'simultaneous' && durationLatencySec > 5
      ? Math.min(25, (durationLatencySec - 5) * 1.4)
      : 0;
  const fluencyScore = Number(
    Math.max(0, Math.min(100, rateScore - pausePenalty - latencyPenalty)).toFixed(1)
  );

  // Pillar 4: Prosody & Intonation (Semitone gender-fair scale)
  const st = acoustics.f0StdSt;
  let prosodyScore: number;
  if (st <= 0) {
    prosodyScore = simulatedTake ? 78 : 55;
  } else if (st < 0.85) {
    // Monotone penalty
    prosodyScore = 45 + (st / 0.85) * 20;
  } else if (st <= 4.2) {
    // Natural expressive range (~1.5 - 3.5 ST optimal)
    const distFromIdeal = Math.abs(st - 2.4);
    prosodyScore = Math.max(72, 96 - distFromIdeal * 8);
  } else {
    prosodyScore = Math.max(68, 90 - (st - 4.2) * 5);
  }
  const dynBonus = acoustics.energyDynamicRangeDb >= 5 ? 3 : -3;
  prosodyScore = Number(Math.max(0, Math.min(100, prosodyScore + dynBonus)).toFixed(1));

  // Mode-adaptive composite weights
  const overallScore = Number(
    (mode === 'simultaneous'
      ? 0.25 * accuracyScore + 0.20 * pronunciationScore + 0.30 * fluencyScore + 0.25 * prosodyScore
      : 0.30 * accuracyScore + 0.30 * pronunciationScore + 0.20 * fluencyScore + 0.20 * prosodyScore
    ).toFixed(1)
  );

  const unit = language === 'ja' ? 'Moras/min' : 'WPM';
  const priorityTop = diff.priorityTokens.slice(0, 3);
  const pronunciationFeedback = priorityTop.map((pt) => {
    const word = String(pt.expectedWord || pt.word || '');
    return {
      targetWord: word,
      readingOrIpa: '',
      category: 'Articulation & Lexical Accuracy',
      observedIssue: String(pt.explanation || `Discrepancy on '${word}'.`),
      actionableTip: `1-1-1 Phrase-Build drill: say '${word}' 1x clearly, then the surrounding 3-word phrase 1x, then the full sentence 1x.`,
      severity: pt.isContentWord ? 'high' : 'medium',
    };
  });

  const intonationTips: string[] = [];
  if (st > 0 && st < 0.85) {
    intonationTips.push(
      `Pitch variation was narrow (${st.toFixed(2)} ST); lean into stressed syllables and phrase-final pitch movement.`
    );
  } else {
    intonationTips.push('Mirror the speaker’s phrase-final rise/fall contour and stressed vowel peaks.');
  }
  if (unplannedPauseCount >= 2) {
    intonationTips.push(
      `Detected ${unplannedPauseCount} unplanned mid-clause pauses (>=250ms); link words smoothly across each clause.`
    );
  }
  if (acoustics.isClipped) {
    intonationTips.push('Microphone clipping detected; step back slightly for cleaner acoustic capture.');
  }

  const improvements: string[] = [];
  if (pronunciationFeedback.length > 0) {
    const focus = pronunciationFeedback
      .slice(0, 2)
      .map((f) => `'${f.targetWord}'`)
      .join(', ');
    improvements.push(`Run a 1-1-1 Phrase-Build drill on ${focus}: 1x word, 1x short phrase, 1x full sentence.`);
  }
  if (fluencyScore < 75) {
    improvements.push('Shadow one short clause at a time to eliminate mid-clause hesitations.');
  }
  if (prosodyScore < 75) {
    improvements.push('Listen closely with headphones and exaggerate the speaker’s pitch movement.');
  }
  if (improvements.length === 0) {
    improvements.push('Great clarity and rhythm—try shadowing the next segment continuously at 1.0x speed.');
  }

  const explanation = `Measured ${overallScore.toFixed(1)}% overall: ${accuracyScore.toFixed(
    1
  )}% accuracy, ${pronunciationScore.toFixed(1)}% pronunciation, ${fluencyScore.toFixed(
    1
  )}% fluency, ${prosodyScore.toFixed(1)}% prosody. Speech rate was ${speechRateValue.toFixed(
    1
  )} ${unit} (target ${targetRateValue.toFixed(1)} ${unit}).`;

  const encouragement =
    overallScore >= 80
      ? 'Strong shadowing take! Keep refining rhythm and phrase-final pitch contours.'
      : 'Solid effort—focus on the top two drills below and try another take right away.';

  const audioCoaching: AudioCoachingFeedback = {
    phoneme_issues: pronunciationFeedback.map((f) => ({
      word: f.targetWord,
      phoneme_or_mora: f.readingOrIpa,
      observed_issue: f.observedIssue,
      how_to_fix: f.actionableTip,
      severity: f.severity as 'low' | 'medium' | 'high',
    })),
    rhythm_and_intonation_notes: intonationTips,
    top_2_actionable_drills: improvements.slice(0, 2),
    encouragement,
  };

  return {
    assessmentStatus: 'scored',
    hardGateTriggered: false,
    isValidWav: acoustics.isValidWav,
    isSilent: acoustics.isSilent,
    mode,
    language,
    overallScore,
    accuracyScore,
    pronunciationScore,
    fluencyScore,
    prosodyScore,
    intonationScore: prosodyScore,
    rhythmScore: fluencyScore,
    targetText,
    recognizedText: cleanSpoken,
    recognizedTranscript: cleanSpoken,
    durationSec: effDur,
    targetDurationSec: effTargetDur,
    durationLatencySec: Number(durationLatencySec.toFixed(2)),
    rmsDb: acoustics.rmsDb,
    pauseCount: acoustics.pauseCount,
    unplannedPauseCount,
    silenceRatio: acoustics.silenceRatio,
    voicedFrames: acoustics.voicedFrames,
    f0StdHz: acoustics.f0StdHz,
    f0StdSt: acoustics.f0StdSt,
    pitchContour: acoustics.pitchContour,
    isClipped: acoustics.isClipped,
    speechRateValue,
    targetRateValue,
    speechRateUnit: language === 'ja' ? 'moras/min' : 'wpm',
    wordDiff: diff.wordDiff,
    wordAnalysis: diff.wordAnalysis,
    priorityTokens: diff.priorityTokens,
    dimensions: {
      contentAccuracy: accuracyScore,
      pronunciation: pronunciationScore,
      fluency: fluencyScore,
      prosody: prosodyScore,
    },
    metrics: {
      speechRateValue,
      targetRateValue,
      speechRateUnit: language === 'ja' ? 'moras/min' : 'wpm',
      durationSec: effDur,
      targetDurationSec: effTargetDur,
      omittedCount: diff.omittedCount,
      substitutedCount: diff.substitutedCount,
      uncertainSttCount: diff.uncertainSttCount,
    },
    scoreExplanation: explanation,
    feedback: explanation,
    pronunciationFeedback,
    intonationTips,
    improvementSuggestions: improvements,
    actionableImprovements: improvements,
    audioCoaching,
    phoneme_issues: audioCoaching.phoneme_issues,
    rhythm_and_intonation_notes: audioCoaching.rhythm_and_intonation_notes,
    top_2_actionable_drills: audioCoaching.top_2_actionable_drills,
    encouragement,
    coachingSource: 'deterministic_baseline',
  };
}

export function mergeAudioCoachingIntoReport(
  detReport: Record<string, unknown>,
  coaching: AudioCoachingFeedback,
  modelName: string
): Record<string, unknown> {
  const merged: Record<string, unknown> = { ...detReport };
  merged.audioCoaching = coaching;
  merged.phoneme_issues = coaching.phoneme_issues;
  merged.rhythm_and_intonation_notes = coaching.rhythm_and_intonation_notes;
  merged.top_2_actionable_drills = coaching.top_2_actionable_drills;
  merged.encouragement = coaching.encouragement;

  if (coaching.phoneme_issues.length > 0) {
    merged.pronunciationFeedback = coaching.phoneme_issues.map((issue) => ({
      targetWord: issue.word,
      readingOrIpa: issue.phoneme_or_mora,
      category: 'Native Audio Pronunciation',
      observedIssue: issue.observed_issue,
      actionableTip: issue.how_to_fix,
      severity: issue.severity,
    }));
  }
  if (coaching.rhythm_and_intonation_notes.length > 0) {
    merged.intonationTips = coaching.rhythm_and_intonation_notes;
  }
  if (coaching.top_2_actionable_drills.length > 0) {
    merged.improvementSuggestions = coaching.top_2_actionable_drills;
    merged.actionableImprovements = coaching.top_2_actionable_drills;
  }
  if (coaching.encouragement) {
    merged.feedback = coaching.encouragement;
    const baseSummary = String(detReport.scoreExplanation || '').trim();
    merged.scoreExplanation = baseSummary
      ? `${coaching.encouragement} (${baseSummary})`
      : coaching.encouragement;
  }
  merged.coachingSource = `gemini_native_audio:${modelName}`;
  return merged;
}
