import React, { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Headphones,
  Info,
  Loader2,
  Mic,
  Pause,
  Play,
  RotateCcw,
  Sparkles,
  Square,
  Volume2,
  X,
} from 'lucide-react';
import {
  DiffToken,
  LanguageCode,
  ShadowingAssessmentReport,
  ShadowingMode,
  TranscribePreviewResult,
  TranscriptSegment,
  UiLocale,
} from '../types';
import {
  blobToBase64,
  cleanRepetitionLoops,
  ClientPcmAcoustics,
  computeFullPcmAcoustics,
  concatFloat32Arrays,
  downsampleTo16kMono,
  encodeWav16kMono,
  float32ToInt16Bytes,
  float32ToPcm16Wav,
} from '../utils/audio';
import { formatTimestamp, YouTubePlayerHandle } from './YouTubePlayer';

export type RecordingSessionState =
  | 'idle'
  | 'permission'
  | 'listening'
  | 'recording'
  | 'paused'
  | 'finalizing'
  | 'ready'
  | 'analyzing'
  | 'reviewed';

export interface TakeSnapshot {
  targetText: string;
  segmentIds: string[];
  targetDurationSec: number;
  mode: ShadowingMode;
  language: LanguageCode;
  startSec: number;
  endSec: number;
}

export interface S05PreviewState {
  sessionState: RecordingSessionState;
  preview: TranscribePreviewResult | null;
  recordedAudioUrl: string | null;
  takeSnapshot: TakeSnapshot | null;
  finalizeError: string | null;
  liveRecognizedText?: string;
  isStreamingChunk?: boolean;
  pendingTranscribeChunks?: number;
  recordingSec?: number;
}

interface ShadowingStudioProps {
  videoId: string;
  videoTitle: string;
  channel: string;
  language: LanguageCode;
  uiLocale?: UiLocale;
  mode: ShadowingMode;
  showFurigana?: boolean;
  allSegments: TranscriptSegment[];
  targetSegments: TranscriptSegment[];
  activeSegment: TranscriptSegment;
  isEvaluating: boolean;
  playerHandleRef: React.MutableRefObject<YouTubePlayerHandle | null>;
  onModeChange: (mode: ShadowingMode) => void;
  onClearLoopSegment: () => void;
  onReportGenerated: (report: ShadowingAssessmentReport) => void;
  onPreviewStateChange?: (state: S05PreviewState) => void;
  onBusyStateChange?: (busy: boolean) => void;
  onEvaluationError?: (error: string | null) => void;
  videoEndedCount?: number;
  latestReport?: ShadowingAssessmentReport | null;
  onAdvanceToNextSegment?: () => TranscriptSegment | null;
  onAdvanceToSegmentIndex?: (
    index: number,
    selectSingle?: boolean
  ) => TranscriptSegment | null;
  triggerAnalyzeRef?: React.MutableRefObject<(() => void) | null>;
  triggerRecordAgainRef?: React.MutableRefObject<(() => void) | null>;
  triggerStartListenRepeatRef?: React.MutableRefObject<
    ((segments: TranscriptSegment[]) => void) | null
  >;
}

const MAX_RECORDING_SEC = 3600;
const LIVE_VAD_SILENCE_MS = 650;
const COMPRESSED_UPLOAD_THRESHOLD_BYTES = 12 * 1024 * 1024;
const INLINE_DATA_URL_MAX_BYTES = 4 * 1024 * 1024;

function computeContinuousSpan(
  segs: TranscriptSegment[]
): { startTime: number; endTime: number } {
  if (!segs || segs.length === 0) {
    return { startTime: 0, endTime: 6 };
  }
  const sorted = [...segs].sort(
    (a, b) => a.index - b.index || a.startTime - b.startTime
  );
  const startTime = Math.max(0, sorted[0].startTime);
  const lastEnd = sorted.reduce(
    (maxEnd, seg) => Math.max(maxEnd, seg.endTime),
    sorted[sorted.length - 1].endTime
  );
  return {
    startTime,
    endTime: Math.max(startTime + 0.4, lastEnd),
  };
}

function pickUploadAudio(
  wavBlob: Blob,
  rawBlob: Blob | null
): { blob: Blob; filename: string; isCompressed: boolean } {
  if (wavBlob.size > COMPRESSED_UPLOAD_THRESHOLD_BYTES && rawBlob && rawBlob.size > 0) {
    const mime = (rawBlob.type || '').toLowerCase();
    const filename = mime.includes('mp4')
      ? 'take.mp4'
      : mime.includes('ogg')
      ? 'take.ogg'
      : 'take.webm';
    return { blob: rawBlob, filename, isCompressed: true };
  }
  return { blob: wavBlob, filename: 'take.wav', isCompressed: false };
}

function describeUnexpectedHtmlResponse(
  status: number,
  redirected: boolean,
  rawText: string
): string {
  if (status === 413) {
    return 'Recording upload exceeded the server payload limit. Try a shorter recording or ensure browser Opus compression is enabled.';
  }
  const titleMatch = rawText.match(/<title[^>]*>([^<]+)<\/title>/i);
  const pageTitle = titleMatch ? titleMatch[1].trim() : '';
  if (redirected || /cookie check|sign in|auth/i.test(pageTitle)) {
    return 'Your AI Studio preview session expired during the long recording. Please refresh the page to renew your session and try analyzing again.';
  }
  if (/starting server|warming up/i.test(pageTitle)) {
    return 'The server proxy timed out or was waking up. Your recording is still ready below—click Analyze Result again in a few seconds.';
  }
  return `Shadowing analysis returned an unexpected non-JSON response (HTTP ${status}${
    pageTitle ? ` · ${pageTitle}` : ''
  }). Please click Analyze Result again.`;
}

function extractChunkWordConfidences(data: Record<string, any>): number[] {
  const confs: number[] = [];
  if (Array.isArray(data.wordConfidences)) {
    for (const item of data.wordConfidences) {
      const prob =
        typeof item === 'number'
          ? item
          : typeof item?.probability === 'number'
          ? item.probability
          : null;
      if (prob !== null && Number.isFinite(prob)) {
        confs.push(Math.max(0, Math.min(1, prob)));
      }
    }
  }
  if (
    confs.length === 0 &&
    typeof data.meanConfidence === 'number' &&
    Number.isFinite(data.meanConfidence)
  ) {
    confs.push(Math.max(0, Math.min(1, data.meanConfidence)));
  }
  return confs;
}

function computeMeanConfidence(confs: number[]): number | undefined {
  if (confs.length === 0) return undefined;
  const total = confs.reduce((sum, val) => sum + val, 0);
  return Number((total / confs.length).toFixed(3));
}

function normalizeReportFromAnalyzeApi(
  data: Record<string, any>,
  snapshot: TakeSnapshot,
  videoId: string,
  videoTitle: string,
  channel: string,
  durationSec: number,
  audioDataUrl?: string
): ShadowingAssessmentReport {
  const rawDiff: any[] = Array.isArray(data.wordDiff)
    ? data.wordDiff
    : Array.isArray(data.wordAnalysis)
    ? data.wordAnalysis
    : [];

  const wordDiff: DiffToken[] = rawDiff.map((t) => ({
    word: String(t.word ?? t.surface ?? ''),
    expectedWord: t.expectedWord ?? t.expected ?? undefined,
    reading: t.reading ?? undefined,
    status: t.status || 'correct',
    explanation: t.explanation ?? undefined,
  }));

  const omittedCount = wordDiff.filter((t) => t.status === 'omitted').length;
  const substitutedCount = wordDiff.filter((t) => t.status === 'substituted').length;
  const uncertainSttCount = wordDiff.filter((t) => t.status === 'stt_uncertain').length;

  const contentAccuracy = Number(
    data.dimensions?.contentAccuracy ?? data.accuracyScore ?? 0
  );
  const pronunciation = Number(
    data.dimensions?.pronunciation ?? data.pronunciationScore ?? 0
  );
  const fluency = Number(
    data.dimensions?.fluency ?? data.fluencyScore ?? 0
  );
  const prosody = Number(
    data.dimensions?.prosody ?? data.prosodyScore ?? data.intonationScore ?? 0
  );

  const recordingId: string | undefined = data.recordingId || undefined;
  const speechRateWpm = Number(
    data.speechRateWpm ?? data.metrics?.speechRateValue ?? data.speechRateValue ?? 0
  );
  const f0StdStRaw = data.f0StdSt ?? data.metrics?.f0StdSt;
  const f0StdSt =
    typeof f0StdStRaw === 'number' && Number.isFinite(f0StdStRaw) ? f0StdStRaw : undefined;
  const unplannedPauseRaw = data.unplannedPauseCount ?? data.metrics?.unplannedPauseCount;
  const unplannedPauseCount =
    typeof unplannedPauseRaw === 'number' && Number.isFinite(unplannedPauseRaw)
      ? unplannedPauseRaw
      : undefined;
  const repairCountRaw = data.repairCount ?? data.metrics?.repairCount;
  const repairCount =
    typeof repairCountRaw === 'number' && Number.isFinite(repairCountRaw)
      ? repairCountRaw
      : wordDiff.filter((t) => t.status === 'self_repair').length;
  const isClipped = Boolean(data.isClipped ?? data.metrics?.isClipped ?? false);
  const durationLatencyRaw = data.durationLatencySec ?? data.metrics?.durationLatencySec;
  const durationLatencySec =
    typeof durationLatencyRaw === 'number' && Number.isFinite(durationLatencyRaw)
      ? durationLatencyRaw
      : undefined;
  const articulationRateRaw =
    data.articulationRateValue ?? data.metrics?.articulationRateValue;
  const articulationRateValue =
    typeof articulationRateRaw === 'number' && Number.isFinite(articulationRateRaw)
      ? articulationRateRaw
      : undefined;
  const assessmentStatus =
    typeof data.assessmentStatus === 'string' ? data.assessmentStatus : undefined;

  return {
    id: data.id || `rep-${Date.now()}`,
    videoId,
    videoTitle,
    channel,
    language: snapshot.language,
    segmentIds: snapshot.segmentIds,
    mode: snapshot.mode,
    createdAt: data.createdAt || new Date().toISOString(),
    targetText: snapshot.targetText,
    recognizedTranscript:
      data.recognizedTranscript ?? data.recognizedText ?? '',
    overallScore: Number(data.overallScore ?? 0),
    assessmentStatus,
    f0StdSt,
    unplannedPauseCount,
    repairCount,
    isClipped,
    durationLatencySec,
    articulationRateValue,
    dimensions: {
      contentAccuracy,
      pronunciation,
      fluency,
      prosody,
    },
    metrics: {
      speechRateValue: speechRateWpm,
      speechRateUnit: snapshot.language === 'ja' ? 'Moras/min' : 'WPM',
      targetRateValue: Number(data.metrics?.targetRateValue ?? data.targetRateValue ?? 135),
      durationSec: Number(data.metrics?.durationSec ?? durationSec),
      targetDurationSec: Number(
        data.metrics?.targetDurationSec ?? snapshot.targetDurationSec
      ),
      omittedCount: Number(data.metrics?.omittedCount ?? omittedCount),
      substitutedCount: Number(data.metrics?.substitutedCount ?? substitutedCount),
      uncertainSttCount: Number(data.metrics?.uncertainSttCount ?? uncertainSttCount),
      f0StdSt,
      unplannedPauseCount,
      repairCount,
      isClipped,
      durationLatencySec,
      articulationRateValue,
    },
    scoreExplanation:
      data.scoreExplanation ||
      data.feedback ||
      'Evaluated across lexical accuracy, acoustic pronunciation, fluency, and prosodic rhythm.',
    wordDiff,
    pronunciationFeedback: Array.isArray(data.pronunciationFeedback)
      ? data.pronunciationFeedback
      : Array.isArray(data.intonationTips)
      ? data.intonationTips.map((tip: any) =>
          typeof tip === 'string'
            ? {
                targetWord: 'Intonation',
                readingOrIpa: '',
                category: 'Prosody & Rhythm',
                observedIssue: tip,
                actionableTip: tip,
                severity: 'medium' as const,
              }
            : tip
        )
      : [],
    improvementSuggestions: Array.isArray(data.improvementSuggestions)
      ? data.improvementSuggestions
      : Array.isArray(data.actionableImprovements)
      ? data.actionableImprovements
      : [],
    recommendedRetryText: data.recommendedRetryText,
    audioCoaching: data.audioCoaching || undefined,
    phoneme_issues: Array.isArray(data.phoneme_issues)
      ? data.phoneme_issues
      : Array.isArray(data.audioCoaching?.phoneme_issues)
      ? data.audioCoaching.phoneme_issues
      : undefined,
    rhythm_and_intonation_notes: Array.isArray(data.rhythm_and_intonation_notes)
      ? data.rhythm_and_intonation_notes
      : Array.isArray(data.audioCoaching?.rhythm_and_intonation_notes)
      ? data.audioCoaching.rhythm_and_intonation_notes
      : undefined,
    top_2_actionable_drills: Array.isArray(data.top_2_actionable_drills)
      ? data.top_2_actionable_drills
      : Array.isArray(data.audioCoaching?.top_2_actionable_drills)
      ? data.audioCoaching.top_2_actionable_drills
      : undefined,
    encouragement:
      typeof data.encouragement === 'string'
        ? data.encouragement
        : typeof data.audioCoaching?.encouragement === 'string'
        ? data.audioCoaching.encouragement
        : undefined,
    coachingSource: typeof data.coachingSource === 'string' ? data.coachingSource : undefined,
    coachingStatus:
      data.coachingStatus === 'pending' ||
      data.coachingStatus === 'loading' ||
      data.coachingStatus === 'complete' ||
      data.coachingStatus === 'failed'
        ? data.coachingStatus
        : undefined,
    coachingTier:
      data.coachingTier === 'native_audio' || data.coachingTier === 'telemetry'
        ? data.coachingTier
        : undefined,
    coachingError: typeof data.coachingError === 'string' ? data.coachingError : undefined,
    audioDataUrl,
    audioUrl: recordingId ? `/api/audio/${encodeURIComponent(recordingId)}` : undefined,
    recordingId,
    pronunciationScore: pronunciation,
    prosodyScore: prosody,
    accuracyScore: contentAccuracy,
    fluencyScore: fluency,
    pitchContour: Array.isArray(data.pitchContour) ? data.pitchContour : undefined,
    referencePitchContour: Array.isArray(data.referencePitchContour)
      ? data.referencePitchContour
      : undefined,
    energyDb: typeof data.energyDb === 'number' ? data.energyDb : undefined,
    speechRateWpm,
    uiLocale:
      data.uiLocale === 'ja' ||
      data.uiLocale === 'zh-Hant' ||
      data.uiLocale === 'zh-Hans' ||
      data.uiLocale === 'en'
        ? data.uiLocale
        : undefined,
    analysisMethod: data.analysisMethod || 'deterministic_acoustics_gemini_coaching',
  };
}

export const ShadowingStudio: React.FC<ShadowingStudioProps> = ({
  videoId,
  videoTitle,
  channel,
  language,
  uiLocale = 'en',
  mode,
  showFurigana = true,
  allSegments,
  targetSegments,
  activeSegment,
  isEvaluating,
  playerHandleRef,
  onModeChange,
  onClearLoopSegment,
  onReportGenerated,
  onPreviewStateChange,
  onBusyStateChange,
  onEvaluationError,
  videoEndedCount = 0,
  latestReport,
  onAdvanceToNextSegment,
  onAdvanceToSegmentIndex,
  triggerAnalyzeRef,
  triggerRecordAgainRef,
  triggerStartListenRepeatRef,
}) => {
  const [sessionState, setSessionState] = useState<RecordingSessionState>('idle');
  const sessionStateRef = useRef<RecordingSessionState>('idle');
  const updateSessionState = (next: RecordingSessionState) => {
    sessionStateRef.current = next;
    setSessionState(next);
  };
  const [micError, setMicError] = useState<string | null>(null);
  const [finalizeError, setFinalizeError] = useState<string | null>(null);
  const [recordingSec, setRecordingSec] = useState(0);
  const [recordedAudioUrl, setRecordedAudioUrl] = useState<string | null>(null);
  const [recordedWavBlob, setRecordedWavBlob] = useState<Blob | null>(null);
  const [previewResult, setPreviewResult] = useState<TranscribePreviewResult | null>(null);
  const [takeSnapshot, setTakeSnapshot] = useState<TakeSnapshot | null>(null);
  const [liveRecognizedText, setLiveRecognizedText] = useState<string>('');
  const [isStreamingChunk, setIsStreamingChunk] = useState<boolean>(false);
  const [pendingTranscribeChunks, setPendingTranscribeChunks] = useState<number>(0);

  const simultaneousStartVideoSecRef = useRef<number>(0);
  const simultaneousMinVideoSecRef = useRef<number | null>(null);
  const simultaneousMaxVideoSecRef = useRef<number | null>(null);
  const [capturedSimultaneousSegments, setCapturedSimultaneousSegments] =
    useState<TranscriptSegment[] | null>(null);
  const [videoEndedDuringRecording, setVideoEndedDuringRecording] = useState(false);
  const videoEndedAtStartRef = useRef<number>(0);
  const videoEndedCountRef = useRef<number>(videoEndedCount);
  videoEndedCountRef.current = videoEndedCount;
  const [consecutiveTakeState, setConsecutiveTakeState] = useState<{
    segmentKey: string;
    count: number;
  }>({ segmentKey: '', count: 0 });
  const [dismissedNudgeKey, setDismissedNudgeKey] = useState<string>('');

  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);
  const recordedRawBlobRef = useRef<Blob | null>(null);
  const recordedAcousticsRef = useRef<ClientPcmAcoustics | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const audioContextRef = useRef<AudioContext | null>(null);
  const prewarmedStreamRef = useRef<MediaStream | null>(null);
  const prewarmedAudioCtxRef = useRef<AudioContext | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const scriptProcessorRef = useRef<ScriptProcessorNode | null>(null);
  const silentGainRef = useRef<GainNode | null>(null);
  const animFrameRef = useRef<number | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const timerIntervalRef = useRef<number | null>(null);
  const startTimeMsRef = useRef<number>(0);
  const recordingSecRef = useRef<number>(0);
  const captureGeneration = useRef(0);
  const activeUrlRef = useRef<string | null>(null);
  const pendingSnapshotRef = useRef<TakeSnapshot | null>(null);

  const pcmChunksRef = useRef<Float32Array[]>([]);
  const liveWsRef = useRef<WebSocket | null>(null);
  const liveAsrTextRef = useRef<string>('');
  const liveAsrErrorRef = useRef<string | null>(null);
  const liveCompleteResolveRef = useRef<((text: string) => void) | null>(null);
  const streamAbortControllersRef = useRef<Set<AbortController>>(new Set());
  const speechRecognitionRef = useRef<any>(null);
  const webSpeechFinalRef = useRef<string>('');
  const webSpeechInterimRef = useRef<string>('');
  const webSpeechLiveRef = useRef<string>('');

  const effectiveSegments =
    mode === 'listen_repeat'
      ? targetSegments.length > 0
        ? targetSegments
        : [activeSegment]
      : capturedSimultaneousSegments && capturedSimultaneousSegments.length > 0
      ? capturedSimultaneousSegments
      : targetSegments.length > 1
      ? targetSegments
      : allSegments.length > 0
      ? allSegments.slice(Math.max(0, activeSegment.index))
      : [activeSegment];
  const effectiveSegmentKey = effectiveSegments.map((s) => s.id).join(',');

  const targetText = effectiveSegments
    .map((s) => s.text)
    .join(language === 'ja' ? '' : ' ');
  const span = computeContinuousSpan(effectiveSegments);
  const startSec = span.startTime;
  const endSec = span.endTime;
  const targetDurationSec = Math.max(2, endSec - startSec);

  const isBusy = [
    'permission',
    'listening',
    'recording',
    'paused',
    'finalizing',
    'analyzing',
  ].includes(sessionState);

  useEffect(() => {
    onBusyStateChange?.(isBusy);
  }, [isBusy, onBusyStateChange]);

  useEffect(() => {
    onPreviewStateChange?.({
      sessionState,
      preview: previewResult,
      recordedAudioUrl,
      takeSnapshot,
      finalizeError,
      liveRecognizedText,
      isStreamingChunk,
      pendingTranscribeChunks,
      recordingSec,
    });
  }, [
    sessionState,
    previewResult,
    recordedAudioUrl,
    takeSnapshot,
    finalizeError,
    liveRecognizedText,
    isStreamingChunk,
    pendingTranscribeChunks,
    recordingSec,
    onPreviewStateChange,
  ]);

  const computeCombinedLiveText = (): string => {
    const geminiLiveText = liveAsrTextRef.current.trim();
    if (geminiLiveText) return geminiLiveText;
    return webSpeechLiveRef.current.trim();
  };

  const closeLiveAsrSocket = () => {
    const ws = liveWsRef.current;
    liveWsRef.current = null;
    if (liveCompleteResolveRef.current) {
      const resolve = liveCompleteResolveRef.current;
      liveCompleteResolveRef.current = null;
      resolve(liveAsrTextRef.current.trim());
    }
    if (ws) {
      try {
        ws.onopen = null;
        ws.onmessage = null;
        ws.onerror = null;
        ws.onclose = null;
        if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
          ws.close();
        }
      } catch {
        // Ignore
      }
    }
  };

  const openLiveAsrSocket = (lang: LanguageCode, generation: number) => {
    closeLiveAsrSocket();
    if (typeof window === 'undefined' || typeof WebSocket === 'undefined') return;
    try {
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const url = `${proto}//${window.location.host}/api/shadowing/live?language=${encodeURIComponent(
        lang
      )}&silence_ms=${LIVE_VAD_SILENCE_MS}`;
      const ws = new WebSocket(url);
      ws.binaryType = 'arraybuffer';
      liveWsRef.current = ws;

      ws.onopen = () => {
        if (generation !== captureGeneration.current) {
          ws.close();
          return;
        }
        setIsStreamingChunk(true);
      };

      ws.onmessage = (event) => {
        if (generation !== captureGeneration.current) return;
        if (typeof event.data !== 'string') return;
        let msg: any;
        try {
          msg = JSON.parse(event.data);
        } catch {
          return;
        }
        if (msg.type === 'transcript') {
          const full = cleanRepetitionLoops(String(msg.text || ''));
          if (full) {
            liveAsrTextRef.current = full;
            setLiveRecognizedText(computeCombinedLiveText());
          }
        } else if (msg.type === 'complete') {
          const full = cleanRepetitionLoops(String(msg.text || liveAsrTextRef.current || ''));
          if (full) {
            liveAsrTextRef.current = full;
            setLiveRecognizedText(full);
          }
          if (liveCompleteResolveRef.current) {
            const resolve = liveCompleteResolveRef.current;
            liveCompleteResolveRef.current = null;
            resolve(full);
          }
        } else if (msg.type === 'status') {
          if (msg.state === 'error' && msg.message) {
            liveAsrErrorRef.current = String(msg.message);
            setIsStreamingChunk(false);
          } else if (msg.state === 'connected') {
            setIsStreamingChunk(true);
          } else if (msg.state === 'disconnected') {
            setIsStreamingChunk(false);
          }
        }
      };

      ws.onerror = () => {
        if (generation === captureGeneration.current) {
          setIsStreamingChunk(false);
        }
      };

      ws.onclose = () => {
        if (liveWsRef.current === ws) {
          liveWsRef.current = null;
        }
        if (generation === captureGeneration.current) {
          setIsStreamingChunk(false);
        }
        if (liveCompleteResolveRef.current) {
          const resolve = liveCompleteResolveRef.current;
          liveCompleteResolveRef.current = null;
          resolve(liveAsrTextRef.current.trim());
        }
      };
    } catch {
      // Fall back gracefully to post-recording Gemini transcription
    }
  };

  const finishLiveAsrSocket = async (): Promise<string> => {
    const ws = liveWsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) {
      closeLiveAsrSocket();
      return liveAsrTextRef.current.trim();
    }
    return new Promise<string>((resolve) => {
      const timer = window.setTimeout(() => {
        liveCompleteResolveRef.current = null;
        closeLiveAsrSocket();
        resolve(liveAsrTextRef.current.trim());
      }, 2800);

      liveCompleteResolveRef.current = (finalText: string) => {
        window.clearTimeout(timer);
        closeLiveAsrSocket();
        resolve(finalText);
      };

      try {
        ws.send(JSON.stringify({ type: 'stop' }));
      } catch {
        window.clearTimeout(timer);
        liveCompleteResolveRef.current = null;
        closeLiveAsrSocket();
        resolve(liveAsrTextRef.current.trim());
      }
    });
  };

  const revokeActiveAudioUrl = () => {
    if (activeUrlRef.current) {
      URL.revokeObjectURL(activeUrlRef.current);
      activeUrlRef.current = null;
    }
  };

  const abortPendingTranscriptions = () => {
    closeLiveAsrSocket();
    streamAbortControllersRef.current.forEach((controller) => {
      try {
        controller.abort();
      } catch {
        // Ignore
      }
    });
    streamAbortControllersRef.current.clear();
  };

  const resetStreamingState = () => {
    abortPendingTranscriptions();
    pcmChunksRef.current = [];
    liveAsrTextRef.current = '';
    liveAsrErrorRef.current = null;
    webSpeechFinalRef.current = '';
    webSpeechInterimRef.current = '';
    webSpeechLiveRef.current = '';
    setLiveRecognizedText('');
    setIsStreamingChunk(false);
    setPendingTranscribeChunks(0);
  };

  const releasePrewarmedResources = () => {
    if (prewarmedStreamRef.current) {
      prewarmedStreamRef.current.getTracks().forEach((t) => t.stop());
      prewarmedStreamRef.current = null;
    }
    if (prewarmedAudioCtxRef.current) {
      prewarmedAudioCtxRef.current.close().catch(() => {});
      prewarmedAudioCtxRef.current = null;
    }
  };

  const consumePrewarmedResources = (): {
    stream: MediaStream;
    audioCtx: AudioContext;
  } | null => {
    const stream = prewarmedStreamRef.current;
    const audioCtx = prewarmedAudioCtxRef.current;
    prewarmedStreamRef.current = null;
    prewarmedAudioCtxRef.current = null;

    const hasLiveTrack = Boolean(
      stream && stream.getAudioTracks().some((t) => t.readyState === 'live')
    );
    if (hasLiveTrack && stream && audioCtx && audioCtx.state !== 'closed') {
      return { stream, audioCtx };
    }
    if (stream) {
      stream.getTracks().forEach((t) => t.stop());
    }
    if (audioCtx && audioCtx.state !== 'closed') {
      audioCtx.close().catch(() => {});
    }
    return null;
  };

  const stopAllCaptureResources = () => {
    if (timerIntervalRef.current) {
      window.clearInterval(timerIntervalRef.current);
      timerIntervalRef.current = null;
    }
    if (animFrameRef.current) {
      cancelAnimationFrame(animFrameRef.current);
      animFrameRef.current = null;
    }
    if (speechRecognitionRef.current) {
      try {
        speechRecognitionRef.current.onresult = null;
        speechRecognitionRef.current.onerror = null;
        speechRecognitionRef.current.onend = null;
        speechRecognitionRef.current.stop();
      } catch {
        // Ignore
      }
      speechRecognitionRef.current = null;
    }
    if (scriptProcessorRef.current) {
      scriptProcessorRef.current.onaudioprocess = null;
      try {
        scriptProcessorRef.current.disconnect();
      } catch {
        // Ignore
      }
      scriptProcessorRef.current = null;
    }
    if (silentGainRef.current) {
      try {
        silentGainRef.current.disconnect();
      } catch {
        // Ignore
      }
      silentGainRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    if (audioContextRef.current) {
      audioContextRef.current.close().catch(() => {});
      audioContextRef.current = null;
    }
    analyserRef.current = null;
  };

  useEffect(() => {
    return () => {
      captureGeneration.current += 1;
      playerHandleRef.current?.cancelSegmentRange({ pauseVideo: false, silent: true });
      abortPendingTranscriptions();
      releasePrewarmedResources();
      stopAllCaptureResources();
      revokeActiveAudioUrl();
    };
  }, []);

  // Draw live waveform AFTER recording state mounts <canvas> (R03)
  useEffect(() => {
    if (sessionState !== 'recording') return;
    const canvas = canvasRef.current;
    const analyser = analyserRef.current;
    if (!canvas || !analyser) return;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const bufferLength = analyser.frequencyBinCount;
    const dataArray = new Uint8Array(bufferLength);

    const renderFrame = () => {
      animFrameRef.current = requestAnimationFrame(renderFrame);
      analyser.getByteFrequencyData(dataArray);

      ctx.clearRect(0, 0, canvas.width, canvas.height);
      const barCount = 36;
      const step = Math.max(1, Math.floor(bufferLength / barCount));
      const barWidth = Math.max(2, Math.floor(canvas.width / barCount) - 2);

      for (let i = 0; i < barCount; i++) {
        const val = dataArray[i * step] || 0;
        const normalized = Math.max(0.1, val / 255);
        const barHeight = normalized * (canvas.height - 6);
        const x = i * (barWidth + 2);
        const y = (canvas.height - barHeight) / 2;

        ctx.fillStyle =
          val > 205
            ? '#ffb1c4'
            : val > 145
            ? '#c2ff77'
            : val > 65
            ? '#00e5ff'
            : 'rgba(0, 229, 255, 0.38)';
        ctx.beginPath();
        ctx.roundRect(x, y, barWidth, barHeight, 2);
        ctx.fill();
      }
    };

    renderFrame();
    return () => {
      if (animFrameRef.current) {
        cancelAnimationFrame(animFrameRef.current);
        animFrameRef.current = null;
      }
    };
  }, [sessionState]);

  // Handle YouTube ENDED event during Simultaneous recording (never auto-stops simultaneous mode)
  useEffect(() => {
    if (videoEndedCount <= 0 || videoEndedCount <= videoEndedAtStartRef.current) {
      return;
    }
    const activeMode = pendingSnapshotRef.current?.mode || mode;
    if (
      activeMode === 'simultaneous' &&
      (sessionStateRef.current === 'recording' || sessionStateRef.current === 'paused')
    ) {
      videoEndedAtStartRef.current = videoEndedCount;
      setVideoEndedDuringRecording(true);
    }
  }, [videoEndedCount]);

  // Reset ready/reviewed preview back to idle when checked segments change
  useEffect(() => {
    if (sessionState !== 'ready' && sessionState !== 'reviewed') return;
    const snapshotKey = takeSnapshot?.segmentIds.join(',') || '';
    if (effectiveSegmentKey && snapshotKey && effectiveSegmentKey !== snapshotKey) {
      setCapturedSimultaneousSegments(null);
      setFinalizeError(null);
      setPreviewResult(null);
      setRecordedWavBlob(null);
      recordedRawBlobRef.current = null;
      recordedAcousticsRef.current = null;
      revokeActiveAudioUrl();
      setRecordedAudioUrl(null);
      setTakeSnapshot(null);
      resetStreamingState();
      updateSessionState('idle');
    }
  }, [effectiveSegmentKey, sessionState, takeSnapshot]);

  // Auto-stop recording at 3600s (60-minute) ceiling
  useEffect(() => {
    if (sessionState === 'recording' && recordingSec >= MAX_RECORDING_SEC) {
      handleFinishRecording();
    }
  }, [recordingSec, sessionState]);

  // Keep AI Studio Nginx auth token cache warm during long recordings (every 3 minutes)
  useEffect(() => {
    const isLongActive =
      sessionState === 'listening' ||
      sessionState === 'recording' ||
      sessionState === 'paused' ||
      sessionState === 'finalizing';
    if (!isLongActive) return;
    const keepAliveId = window.setInterval(() => {
      void fetch('/api/health', { method: 'GET', cache: 'no-store' }).catch(() => {});
    }, 180_000);
    return () => window.clearInterval(keepAliveId);
  }, [sessionState]);

  const createSnapshot = (segs: TranscriptSegment[], currentMode: ShadowingMode): TakeSnapshot => {
    const { startTime: sStart, endTime: sEnd } = computeContinuousSpan(segs);
    const totalDur = Math.max(2, sEnd - sStart);
    return {
      targetText: segs.map((s) => s.text).join(language === 'ja' ? '' : ' '),
      segmentIds: segs.map((s) => s.id),
      targetDurationSec: totalDur,
      mode: currentMode,
      language,
      startSec: sStart,
      endSec: sEnd,
    };
  };

  const startRecordingTimer = (snapshot: TakeSnapshot, generation: number) => {
    if (timerIntervalRef.current) {
      window.clearInterval(timerIntervalRef.current);
      timerIntervalRef.current = null;
    }
    timerIntervalRef.current = window.setInterval(() => {
      if (generation !== captureGeneration.current) return;
      const elapsed = (Date.now() - startTimeMsRef.current) / 1000;
      recordingSecRef.current = elapsed;
      setRecordingSec(elapsed);

      const activeSnapshot = pendingSnapshotRef.current || snapshot;
      const activeMode = activeSnapshot.mode;
      if (
        activeMode === 'simultaneous' &&
        sessionStateRef.current === 'recording' &&
        elapsed >= 0.75 &&
        playerHandleRef.current
      ) {
        const vidSec = playerHandleRef.current.getCurrentTime();
        if (typeof vidSec === 'number' && Number.isFinite(vidSec) && vidSec >= 0) {
          if (
            simultaneousMinVideoSecRef.current === null ||
            vidSec < simultaneousMinVideoSecRef.current
          ) {
            simultaneousMinVideoSecRef.current = vidSec;
          }
          if (
            simultaneousMaxVideoSecRef.current === null ||
            vidSec > simultaneousMaxVideoSecRef.current
          ) {
            simultaneousMaxVideoSecRef.current = vidSec;
          }
        }
      }
    }, 150);
  };

  const finalizeRecordedAudio = async (
    rawBlob: Blob,
    snapshot: TakeSnapshot,
    generation: number,
    durationFallback: number
  ) => {
    updateSessionState('finalizing');
    setFinalizeError(null);

    try {
      // Drain final input_transcription from gemini-4-live WebSocket
      const liveFinalText = await finishLiveAsrSocket();
      if (generation !== captureGeneration.current) return;

      recordedRawBlobRef.current = rawBlob && rawBlob.size > 0 ? rawBlob : null;
      recordedAcousticsRef.current = null;

      let fullWavBlob: Blob;
      let durationSec = durationFallback;
      let rmsDb = -60;
      let isSilent = true;
      let silenceRatio = 1.0;
      let pauseCount = 0;
      let pitchContour: number[] | undefined;

      if (pcmChunksRef.current.length > 0) {
        let fullPcm = concatFloat32Arrays(pcmChunksRef.current);
        if (
          rawBlob.size > 0 &&
          fullPcm.length / 16000 < Math.max(1.5, recordingSecRef.current * 0.75)
        ) {
          try {
            const recovered = await encodeWav16kMono(rawBlob);
            if (generation !== captureGeneration.current) return;
            if (recovered.durationSec > fullPcm.length / 16000) {
              const buf = await recovered.wavBlob.arrayBuffer();
              if (generation !== captureGeneration.current) return;
              if (buf.byteLength > 44) {
                const view = new DataView(buf, 44);
                const sampleCount = Math.floor((buf.byteLength - 44) / 2);
                const recoveredPcm = new Float32Array(sampleCount);
                for (let i = 0; i < sampleCount; i += 1) {
                  recoveredPcm[i] = view.getInt16(i * 2, true) / 32768;
                }
                fullPcm = recoveredPcm;
              }
            }
          } catch {
            // Keep captured PCM if MediaRecorder decoding fails
          }
        }

        const fullAcoustics = computeFullPcmAcoustics(fullPcm, 16000);
        recordedAcousticsRef.current = fullAcoustics;
        fullWavBlob = float32ToPcm16Wav(fullPcm, 16000);
        durationSec =
          fullAcoustics.durationSec > 0 ? fullAcoustics.durationSec : durationFallback;
        rmsDb = fullAcoustics.rmsDb;
        isSilent = fullAcoustics.isSilent;
        silenceRatio = fullAcoustics.silenceRatio;
        pauseCount = fullAcoustics.pauseCount;
        if (fullAcoustics.pitchContour.length > 0) {
          pitchContour = fullAcoustics.pitchContour;
        }
      } else {
        const encoded = await encodeWav16kMono(rawBlob);
        if (generation !== captureGeneration.current) return;
        fullWavBlob = encoded.wavBlob;
        durationSec = encoded.durationSec || durationFallback;
        rmsDb = encoded.rmsDb;
        isSilent = rmsDb < -48;
        silenceRatio = isSilent ? 1.0 : 0.2;
      }

      revokeActiveAudioUrl();
      const playbackUrl = URL.createObjectURL(fullWavBlob);
      activeUrlRef.current = playbackUrl;
      setRecordedAudioUrl(playbackUrl);
      setRecordedWavBlob(fullWavBlob);

      let recognizedText = cleanRepetitionLoops(
        liveFinalText || liveAsrTextRef.current.trim()
      );
      let asrError = liveAsrErrorRef.current || undefined;
      let wordConfidences: number[] = [];
      let meanConfidence: number | undefined;

      // Fallback to /api/shadowing/transcribe if Live WebSocket returned empty text on voiced audio
      if (!recognizedText && !isSilent) {
        const controller = new AbortController();
        streamAbortControllersRef.current.add(controller);
        const timeoutId = window.setTimeout(() => controller.abort(), 120000);
        try {
          const upload = pickUploadAudio(fullWavBlob, recordedRawBlobRef.current);
          const form = new FormData();
          form.append('audio', upload.blob, upload.filename);
          form.append('language', snapshot.language);
          form.append('target_text', snapshot.targetText);
          form.append('duration_sec', String(durationSec));
          if (recordedAcousticsRef.current) {
            form.append(
              'client_acoustics_json',
              JSON.stringify(recordedAcousticsRef.current)
            );
          }

          const res = await fetch('/api/shadowing/transcribe', {
            method: 'POST',
            body: form,
            signal: controller.signal,
          });
          if (generation !== captureGeneration.current) return;
          const contentType = res.headers.get('content-type') || '';
          const data = contentType.includes('application/json')
            ? await res.json().catch(() => ({}))
            : {};
          if (generation !== captureGeneration.current) return;

          if (!res.ok) {
            asrError =
              typeof data?.detail === 'string'
                ? data.detail
                : data?.error ||
                  `Gemini speech transcription failed (HTTP ${res.status}).`;
          } else {
            recognizedText = cleanRepetitionLoops(String(data.recognizedText ?? ''));
            isSilent = Boolean(data.isSilent);
            durationSec = Number(data.durationSec ?? durationSec);
            rmsDb = Number(data.rmsDb ?? rmsDb);
            pauseCount = Number(data.pauseCount ?? pauseCount);
            silenceRatio = Number(data.silenceRatio ?? silenceRatio);
            if (Array.isArray(data.pitchContour) && data.pitchContour.length > 0) {
              pitchContour = data.pitchContour;
            }
            wordConfidences = extractChunkWordConfidences(data);
            meanConfidence = computeMeanConfidence(wordConfidences);
            if (data.asrError) {
              asrError = String(data.asrError);
            }
          }
        } catch (err: any) {
          if (generation !== captureGeneration.current) return;
          asrError =
            err?.name === 'AbortError'
              ? 'Gemini speech transcription timed out.'
              : err?.message || 'Gemini speech transcription failed.';
        } finally {
          window.clearTimeout(timeoutId);
          streamAbortControllersRef.current.delete(controller);
        }
      }

      if (!recognizedText) {
        recognizedText = cleanRepetitionLoops(webSpeechLiveRef.current.trim());
      }
      if (recognizedText.length > 0) {
        isSilent = false;
      }

      const preview: TranscribePreviewResult = {
        recognizedText,
        isSilent,
        durationSec,
        rmsDb,
        pauseCount,
        silenceRatio,
        pitchContour,
        wordConfidences: wordConfidences.length > 0 ? wordConfidences : undefined,
        meanConfidence,
        asrError,
        chunkCount: 1,
      };

      setPreviewResult(preview);
      setTakeSnapshot(snapshot);
      updateSessionState('ready');
    } catch (err: any) {
      if (generation !== captureGeneration.current) return;
      setFinalizeError(
        err?.message || 'Could not finalize or transcribe recorded audio.'
      );
      updateSessionState('ready');
    }
  };

  const prewarmMicrophone = async (
    generation: number
  ): Promise<{ stream: MediaStream; audioCtx: AudioContext } | null> => {
    releasePrewarmedResources();
    updateSessionState('permission');

    try {
      if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
        throw new Error('Microphone API unavailable in this browser context.');
      }

      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });

      if (generation !== captureGeneration.current) {
        stream.getTracks().forEach((t) => t.stop());
        return null;
      }

      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      const audioCtx = new AudioCtx();
      await audioCtx.resume().catch(() => {});

      if (generation !== captureGeneration.current) {
        stream.getTracks().forEach((t) => t.stop());
        audioCtx.close().catch(() => {});
        return null;
      }

      // Keep mic muted/dormant during model playback so zero YouTube speaker audio is captured
      stream.getAudioTracks().forEach((track) => {
        track.enabled = false;
      });

      prewarmedStreamRef.current = stream;
      prewarmedAudioCtxRef.current = audioCtx;
      return { stream, audioCtx };
    } catch (err: any) {
      if (generation !== captureGeneration.current) return null;
      releasePrewarmedResources();
      updateSessionState('idle');
      setMicError(
        err?.name === 'NotAllowedError' || err?.name === 'PermissionDeniedError'
          ? 'Microphone access was denied. Please allow microphone permissions in your browser address bar, or run a Demo Take below.'
          : 'No microphone was detected or audio capture failed. Connect a microphone or run a Demo Take below.'
      );
      return null;
    }
  };

  const startMicrophoneCapture = async (
    explicitSnapshot?: TakeSnapshot,
    prewarmed?: { stream: MediaStream; audioCtx: AudioContext } | null
  ): Promise<boolean> => {
    setMicError(null);
    setFinalizeError(null);
    setPreviewResult(null);
    setVideoEndedDuringRecording(false);
    videoEndedAtStartRef.current = videoEndedCount;
    onEvaluationError?.(null);
    setRecordingSec(0);
    recordingSecRef.current = 0;
    resetStreamingState();

    const snapshot = explicitSnapshot || createSnapshot(effectiveSegments, mode);
    pendingSnapshotRef.current = snapshot;
    setTakeSnapshot(snapshot);
    if (snapshot.mode === 'simultaneous') {
      simultaneousMinVideoSecRef.current = simultaneousStartVideoSecRef.current;
      simultaneousMaxVideoSecRef.current = simultaneousStartVideoSecRef.current;
    } else {
      simultaneousMinVideoSecRef.current = null;
      simultaneousMaxVideoSecRef.current = null;
    }

    const readyPrewarmed = prewarmed ?? consumePrewarmedResources();
    const generation = ++captureGeneration.current;
    if (!readyPrewarmed) {
      updateSessionState('permission');
    }
    audioChunksRef.current = [];

    try {
      let stream: MediaStream;
      let audioCtx: AudioContext;

      if (readyPrewarmed) {
        stream = readyPrewarmed.stream;
        audioCtx = readyPrewarmed.audioCtx;
        stream.getAudioTracks().forEach((track) => {
          track.enabled = true;
        });
        if (audioCtx.state === 'suspended') {
          await audioCtx.resume().catch(() => {});
        }
      } else {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: {
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
          },
        });
        if (generation !== captureGeneration.current) {
          stream.getTracks().forEach((track) => track.stop());
          return false;
        }
        const AudioCtx =
          window.AudioContext ||
          (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
        audioCtx = new AudioCtx();
        await audioCtx.resume().catch(() => {});
      }

      if (generation !== captureGeneration.current) {
        stream.getTracks().forEach((track) => track.stop());
        audioCtx.close().catch(() => {});
        return false;
      }

      streamRef.current = stream;
      audioContextRef.current = audioCtx;
      const source = audioCtx.createMediaStreamSource(stream);
      const analyser = audioCtx.createAnalyser();
      analyser.fftSize = 256;
      source.connect(analyser);
      analyserRef.current = analyser;

      // Open real-time Gemini Live ASR WebSocket (/api/shadowing/live -> gemini-4-live)
      openLiveAsrSocket(snapshot.language, generation);

      if (
        typeof audioCtx.createScriptProcessor === 'function' &&
        typeof audioCtx.createGain === 'function'
      ) {
        const processor = audioCtx.createScriptProcessor(4096, 1, 1);
        const silentGain = audioCtx.createGain();
        silentGain.gain.value = 0;

        processor.onaudioprocess = (event) => {
          if (generation !== captureGeneration.current || sessionStateRef.current !== 'recording') {
            return;
          }
          const rawChannel = event.inputBuffer.getChannelData(0);
          const downsampled = downsampleTo16kMono(rawChannel, audioCtx.sampleRate);
          if (downsampled.length === 0) return;

          pcmChunksRef.current.push(downsampled);
          const ws = liveWsRef.current;
          if (ws && ws.readyState === WebSocket.OPEN) {
            try {
              ws.send(float32ToInt16Bytes(downsampled));
            } catch {
              // Ignore transient WebSocket frame send errors
            }
          }
        };

        source.connect(processor);
        processor.connect(silentGain);
        silentGain.connect(audioCtx.destination);
        scriptProcessorRef.current = processor;
        silentGainRef.current = silentGain;
      }

      if (typeof window !== 'undefined') {
        const SpeechRec =
          (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
        if (SpeechRec) {
          try {
            const rec = new SpeechRec();
            rec.continuous = true;
            rec.interimResults = true;
            rec.lang = snapshot.language === 'ja' ? 'ja-JP' : 'en-US';
            rec.onresult = (event: any) => {
              if (generation !== captureGeneration.current) return;
              const sep = snapshot.language === 'ja' ? '' : ' ';
              let interim = '';
              for (let i = event.resultIndex; i < event.results.length; i += 1) {
                const piece = String(event.results[i]?.[0]?.transcript || '');
                if (event.results[i]?.isFinal) {
                  webSpeechFinalRef.current += piece + sep;
                } else {
                  interim += piece;
                }
              }
              webSpeechInterimRef.current = interim;
              webSpeechLiveRef.current = cleanRepetitionLoops(
                (webSpeechFinalRef.current + interim).trim()
              );
              setLiveRecognizedText(computeCombinedLiveText());
            };
            rec.onerror = () => {
              // Non-fatal; Gemini Live ASR WebSocket remains primary
            };
            rec.onend = () => {
              if (
                generation === captureGeneration.current &&
                sessionStateRef.current === 'recording' &&
                speechRecognitionRef.current
              ) {
                try {
                  speechRecognitionRef.current.start();
                } catch {
                  // Ignore restart race
                }
              }
            };
            rec.start();
            speechRecognitionRef.current = rec;
          } catch {
            // Browser SpeechRecognition unavailable or blocked
          }
        }
      }

      const preferredMime = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
        ? 'audio/webm;codecs=opus'
        : MediaRecorder.isTypeSupported('audio/mp4')
        ? 'audio/mp4'
        : '';

      const recorder = preferredMime
        ? new MediaRecorder(stream, { mimeType: preferredMime })
        : new MediaRecorder(stream);

      recorder.ondataavailable = (e) => {
        if (e.data && e.data.size > 0) {
          audioChunksRef.current.push(e.data);
        }
      };

      recorder.onstop = () => {
        if (generation !== captureGeneration.current) return;
        const rawBlob = new Blob(audioChunksRef.current, {
          type: recorder.mimeType || 'audio/webm',
        });
        const finalSnapshot = pendingSnapshotRef.current || snapshot;
        void finalizeRecordedAudio(
          rawBlob,
          finalSnapshot,
          generation,
          recordingSecRef.current
        );
      };

      mediaRecorderRef.current = recorder;
      recorder.start(250);
      updateSessionState('recording');
      startTimeMsRef.current = Date.now();
      startRecordingTimer(snapshot, generation);

      return true;
    } catch (err: any) {
      if (generation !== captureGeneration.current) return false;
      releasePrewarmedResources();
      stopAllCaptureResources();
      updateSessionState('idle');
      setMicError(
        err?.name === 'NotAllowedError' || err?.name === 'PermissionDeniedError'
          ? 'Microphone access was denied. Please allow microphone permissions in your browser address bar, or run a Demo Take below.'
          : 'No microphone was detected or audio capture failed. Connect a microphone or run a Demo Take below.'
      );
      return false;
    }
  };

  const handleCancelActiveTake = () => {
    captureGeneration.current += 1;
    setVideoEndedDuringRecording(false);
    playerHandleRef.current?.cancelSegmentRange({ pauseVideo: true, silent: true });
    playerHandleRef.current?.pause();
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      try {
        mediaRecorderRef.current.onstop = null;
        mediaRecorderRef.current.stop();
      } catch {
        // Ignore
      }
    }
    releasePrewarmedResources();
    stopAllCaptureResources();
    resetStreamingState();
    updateSessionState('idle');
  };

  const startListenRepeatForSegments = async (practiceSegs: TranscriptSegment[]) => {
    const validSegs = practiceSegs.length > 0 ? practiceSegs : [activeSegment];
    if (!validSegs[0]) return;

    // Cancel any active playback/capture before arming a new Listen & Repeat take
    const generation = ++captureGeneration.current;
    playerHandleRef.current?.cancelSegmentRange({ pauseVideo: true, silent: true });
    releasePrewarmedResources();
    stopAllCaptureResources();
    resetStreamingState();
    setMicError(null);
    setFinalizeError(null);
    setPreviewResult(null);
    setRecordedWavBlob(null);
    recordedRawBlobRef.current = null;
    recordedAcousticsRef.current = null;
    revokeActiveAudioUrl();
    setRecordedAudioUrl(null);
    setCapturedSimultaneousSegments(null);
    setVideoEndedDuringRecording(false);
    videoEndedAtStartRef.current = videoEndedCountRef.current;

    const sortedSegs = [...validSegs].sort(
      (a, b) => a.index - b.index || a.startTime - b.startTime
    );
    const firstSeg = sortedSegs[0];
    onAdvanceToSegmentIndex?.(firstSeg.index);

    const snap = createSnapshot(sortedSegs, 'listen_repeat');
    pendingSnapshotRef.current = snap;
    setTakeSnapshot(snap);

    // Pre-warm microphone & AudioContext inside the user click gesture so auto-recording starts immediately upon video stop
    const prewarmed = await prewarmMicrophone(generation);
    if (!prewarmed || generation !== captureGeneration.current) {
      return;
    }

    if (playerHandleRef.current) {
      onClearLoopSegment();
      updateSessionState('listening');
      playerHandleRef.current.playSegmentRange({
        startSec: snap.startSec,
        endSec: snap.endSec,
        onComplete: () => {
          if (
            generation !== captureGeneration.current ||
            sessionStateRef.current !== 'listening'
          ) {
            return;
          }
          const ready = consumePrewarmedResources();
          void startMicrophoneCapture(snap, ready);
        },
        onCancel: (reason) => {
          if (
            generation !== captureGeneration.current ||
            sessionStateRef.current !== 'listening'
          ) {
            return;
          }
          if (reason === 'manual_pause' || reason === 'cancelled' || reason === 'error') {
            releasePrewarmedResources();
            updateSessionState('idle');
          }
        },
      });
    } else {
      const ready = consumePrewarmedResources();
      await startMicrophoneCapture(snap, ready);
    }
  };

  const handleStartSession = async () => {
    setMicError(null);
    setFinalizeError(null);
    setPreviewResult(null);
    setRecordedWavBlob(null);
    recordedRawBlobRef.current = null;
    recordedAcousticsRef.current = null;
    revokeActiveAudioUrl();
    setRecordedAudioUrl(null);
    setCapturedSimultaneousSegments(null);
    setVideoEndedDuringRecording(false);
    videoEndedAtStartRef.current = videoEndedCountRef.current;

    if (mode === 'listen_repeat') {
      const practiceSegs = targetSegments.length > 0 ? targetSegments : [activeSegment];
      await startListenRepeatForSegments(practiceSegs);
    } else {
      playerHandleRef.current?.cancelSegmentRange({ pauseVideo: false, silent: true });
      releasePrewarmedResources();
      onClearLoopSegment();

      let startAt = activeSegment?.startTime || 0;
      const isSimultaneousEvaluated = Boolean(
        latestReport &&
          !latestReport.isDemo &&
          latestReport.mode === 'simultaneous' &&
          latestReport.segmentIds &&
          latestReport.segmentIds.length > 0
      );

      if (isSimultaneousEvaluated && latestReport) {
        const lastEvaluatedId =
          latestReport.segmentIds[latestReport.segmentIds.length - 1];
        const lastIdx = allSegments.findIndex((s) => s.id === lastEvaluatedId);
        if (lastIdx !== -1 && lastIdx + 1 < allSegments.length) {
          const nextSeg = onAdvanceToSegmentIndex
            ? onAdvanceToSegmentIndex(lastIdx + 1)
            : allSegments[lastIdx + 1];
          if (nextSeg) {
            startAt = nextSeg.startTime;
          }
        }
      } else if (targetSegments.length > 0 && targetSegments.length < allSegments.length) {
        startAt = targetSegments[0].startTime;
      } else if (
        targetSegments.length === allSegments.length &&
        allSegments.length > 0 &&
        activeSegment?.index === 0
      ) {
        startAt = allSegments[0].startTime;
      } else if (playerHandleRef.current) {
        const curTime = playerHandleRef.current.getCurrentTime();
        if (curTime > 0.5 && Math.abs(curTime - (activeSegment?.startTime || 0)) < 3.0) {
          startAt = curTime;
        }
      }

      simultaneousStartVideoSecRef.current = startAt;
      const initialSegs =
        targetSegments.length > 1
          ? targetSegments
          : allSegments.filter((s) => s.endTime > startAt);
      const snap = createSnapshot(
        initialSegs.length > 0 ? initialSegs : [activeSegment],
        'simultaneous'
      );

      const micStarted = await startMicrophoneCapture(snap);
      if (!micStarted) return;

      if (playerHandleRef.current) {
        const currentVidTime = playerHandleRef.current.getCurrentTime();
        if (Math.abs(currentVidTime - startAt) > 0.5) {
          playerHandleRef.current.seekTo(startAt, true);
        }
        playerHandleRef.current.play();
      }
    }
  };

  const handleNextSentenceSession = async () => {
    const practiceSegs = targetSegments.length > 0 ? targetSegments : [activeSegment];
    const lastSeg = practiceSegs[practiceSegs.length - 1];
    const nextIdx = lastSeg ? lastSeg.index + 1 : activeSegment.index + 1;
    if (nextIdx >= allSegments.length) return;

    const nextSeg =
      (onAdvanceToSegmentIndex ? onAdvanceToSegmentIndex(nextIdx, true) : null) ||
      allSegments[nextIdx];
    if (!nextSeg) return;

    await startListenRepeatForSegments([nextSeg]);
  };

  const handleRecordImmediately = async () => {
    playerHandleRef.current?.cancelSegmentRange({ pauseVideo: true, silent: true });
    playerHandleRef.current?.pause();
    const snap = pendingSnapshotRef.current || createSnapshot(effectiveSegments, mode);
    const ready = consumePrewarmedResources();
    await startMicrophoneCapture(snap, ready);
  };

  const handlePauseOrResumeRecording = () => {
    const recorder = mediaRecorderRef.current;
    if (!recorder) return;
    if (sessionState === 'recording' && recorder.state === 'recording') {
      recorder.pause();
      playerHandleRef.current?.pause();
      if (timerIntervalRef.current) {
        window.clearInterval(timerIntervalRef.current);
        timerIntervalRef.current = null;
      }
      updateSessionState('paused');
    } else if (sessionState === 'paused' && recorder.state === 'paused') {
      recorder.resume();
      if (mode === 'simultaneous') {
        playerHandleRef.current?.play();
      }
      startTimeMsRef.current = Date.now() - recordingSecRef.current * 1000;
      updateSessionState('recording');
      const resumeSnapshot =
        pendingSnapshotRef.current || takeSnapshot || createSnapshot(effectiveSegments, mode);
      startRecordingTimer(resumeSnapshot, captureGeneration.current);
    }
  };

  const handleFinishRecording = () => {
    if (sessionState !== 'recording' && sessionState !== 'paused') {
      if (sessionState === 'permission' || sessionState === 'listening') {
        handleCancelActiveTake();
      }
      return;
    }

    const rawCurrentSec = playerHandleRef.current?.getCurrentTime?.() ?? 0;
    const playerDurationSec = playerHandleRef.current?.getDuration?.() ?? 0;
    const stopVideoSec =
      rawCurrentSec > 0
        ? rawCurrentSec
        : simultaneousStartVideoSecRef.current + recordingSecRef.current;
    playerHandleRef.current?.pause();

    if (mode === 'simultaneous' && allSegments.length > 0) {
      const trackedMin = simultaneousMinVideoSecRef.current;
      const trackedMax = simultaneousMaxVideoSecRef.current;
      const startWin =
        trackedMin !== null
          ? Math.min(simultaneousStartVideoSecRef.current, trackedMin)
          : simultaneousStartVideoSecRef.current;
      const effectiveStopSec =
        trackedMax !== null ? Math.max(stopVideoSec, trackedMax) : stopVideoSec;
      const initialSnap = pendingSnapshotRef.current;
      const isExplicitSubset =
        targetSegments.length > 1 && targetSegments.length < allSegments.length;
      const scopePool = isExplicitSubset ? targetSegments : allSegments;
      const scopeLastEnd =
        scopePool[scopePool.length - 1]?.endTime ?? allSegments[allSegments.length - 1].endTime;
      const targetScopeEnd = initialSnap?.endSec ?? scopeLastEnd;
      const reachedEnd =
        videoEndedDuringRecording ||
        (playerDurationSec > 0 && effectiveStopSec >= playerDurationSec - 0.75) ||
        effectiveStopSec >= targetScopeEnd - 0.75;
      const endWin = reachedEnd
        ? Math.max(startWin + 2, effectiveStopSec, targetScopeEnd, scopeLastEnd)
        : Math.max(startWin + 2, effectiveStopSec);

      const covered = scopePool.filter(
        (s) => s.endTime > startWin + 0.3 && s.startTime < endWin + 0.5
      );
      if (covered.length > 0) {
        setCapturedSimultaneousSegments(covered);
        const updatedSnap = createSnapshot(covered, 'simultaneous');
        pendingSnapshotRef.current = updatedSnap;
        setTakeSnapshot(updatedSnap);
      }
    }

    setVideoEndedDuringRecording(false);
    updateSessionState('finalizing');
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      mediaRecorderRef.current.stop();
    } else {
      updateSessionState('idle');
    }
    stopAllCaptureResources();
  };

  const handleAnalyzeShadowing = async () => {
    if (!recordedWavBlob || !takeSnapshot || sessionState === 'analyzing') return;
    updateSessionState('analyzing');
    onEvaluationError?.(null);

    try {
      const trueDurationSec =
        previewResult?.durationSec && previewResult.durationSec > 0
          ? previewResult.durationSec
          : Math.max(1, recordingSecRef.current);

      const upload = pickUploadAudio(recordedWavBlob, recordedRawBlobRef.current);
      const form = new FormData();
      form.append('audio', upload.blob, upload.filename);
      form.append('target_text', takeSnapshot.targetText);
      form.append('language', takeSnapshot.language);
      form.append('ui_locale', uiLocale);
      form.append('mode', takeSnapshot.mode);
      form.append('video_id', videoId);
      form.append('segment_ids', JSON.stringify(takeSnapshot.segmentIds));
      form.append('duration_sec', String(trueDurationSec));
      form.append('target_duration_sec', String(takeSnapshot.targetDurationSec));
      form.append('start_sec', String(takeSnapshot.startSec));
      form.append('end_sec', String(takeSnapshot.endSec));
      form.append('audio_start_sec', String(takeSnapshot.startSec));
      form.append('audio_end_sec', String(takeSnapshot.endSec));
      // Phase 1 returns instant deterministic 4-pillar scores & saves audio; Phase 2 runs tiered AI coaching asynchronously
      form.append('defer_coaching', 'true');
      if (recordedAcousticsRef.current) {
        form.append('client_acoustics_json', JSON.stringify(recordedAcousticsRef.current));
      }
      if (previewResult?.recognizedText) {
        form.append('recognized_text', previewResult.recognizedText);
      }
      if (
        typeof previewResult?.meanConfidence === 'number' &&
        Number.isFinite(previewResult.meanConfidence)
      ) {
        form.append('mean_confidence', String(previewResult.meanConfidence));
      }

      const res = await fetch('/api/shadowing/analyze', {
        method: 'POST',
        body: form,
      });

      const contentType = res.headers.get('content-type') || '';
      let data: any = null;
      if (contentType.includes('application/json')) {
        data = await res.json();
      } else {
        const rawText = await res.text().catch(() => '');
        throw new Error(describeUnexpectedHtmlResponse(res.status, res.redirected, rawText));
      }

      if (!res.ok) {
        throw new Error(
          typeof data?.detail === 'string'
            ? data.detail
            : data?.error || `Shadowing analysis failed (HTTP ${res.status}).`
        );
      }

      let inlineAudioUrl: string | undefined = recordedAudioUrl || undefined;
      if (recordedWavBlob.size <= INLINE_DATA_URL_MAX_BYTES) {
        const { dataUrl } = await blobToBase64(recordedWavBlob).catch(() => ({
          dataUrl: recordedAudioUrl || '',
        }));
        inlineAudioUrl = dataUrl || recordedAudioUrl || undefined;
      }

      const report = normalizeReportFromAnalyzeApi(
        data,
        takeSnapshot,
        videoId,
        videoTitle,
        channel,
        trueDurationSec,
        inlineAudioUrl
      );

      const snapKey = takeSnapshot.segmentIds.join(',');
      setConsecutiveTakeState((prev) => ({
        segmentKey: snapKey,
        count: prev.segmentKey === snapKey ? prev.count + 1 : 1,
      }));
      setDismissedNudgeKey('');

      updateSessionState('reviewed');
      onReportGenerated(report);
    } catch (err: any) {
      updateSessionState('ready');
      onEvaluationError?.(
        err?.message || 'Failed to analyze shadowing performance.'
      );
    }
  };

  const handleRecordAgain = () => {
    setCapturedSimultaneousSegments(null);
    setVideoEndedDuringRecording(false);
    setFinalizeError(null);
    setPreviewResult(null);
    setRecordedWavBlob(null);
    recordedRawBlobRef.current = null;
    recordedAcousticsRef.current = null;
    revokeActiveAudioUrl();
    setRecordedAudioUrl(null);
    setTakeSnapshot(null);
    resetStreamingState();
    updateSessionState('idle');
  };

  useEffect(() => {
    if (triggerAnalyzeRef) {
      triggerAnalyzeRef.current = () => {
        void handleAnalyzeShadowing();
      };
    }
    if (triggerRecordAgainRef) {
      triggerRecordAgainRef.current = handleRecordAgain;
    }
    if (triggerStartListenRepeatRef) {
      triggerStartListenRepeatRef.current = (segments: TranscriptSegment[]) => {
        void startListenRepeatForSegments(segments);
      };
    }
  });

  // R08: Demo take clearly flagged with isDemo: true so it never pollutes SQLite history averages
  const handleSimulateDemoTake = async () => {
    const sampleSegs =
      mode === 'simultaneous'
        ? effectiveSegments.slice(0, Math.min(3, effectiveSegments.length))
        : effectiveSegments;
    const snap = createSnapshot(sampleSegs, mode);
    const words = snap.targetText.split(' ');
    const simulatedSpeech =
      language === 'ja'
        ? snap.targetText.slice(0, Math.max(4, snap.targetText.length - 3))
        : words.length > 4
        ? words.filter((_, i) => i !== 2).join(' ')
        : snap.targetText;

    updateSessionState('analyzing');
    onEvaluationError?.(null);

    try {
      const res = await fetch('/api/shadowing/evaluate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          targetText: snap.targetText,
          language: snap.language,
          uiLocale,
          mode: snap.mode,
          webSpeechTranscript: simulatedSpeech,
          durationSec: Number((snap.targetDurationSec * 1.05).toFixed(1)),
          targetDurationSec: snap.targetDurationSec,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(
          typeof data?.detail === 'string' ? data.detail : data?.error || 'Demo take failed.'
        );
      }
      const report = normalizeReportFromAnalyzeApi(
        data,
        snap,
        videoId,
        videoTitle,
        channel,
        Number((snap.targetDurationSec * 1.05).toFixed(1))
      );
      report.isDemo = true;
      setTakeSnapshot(snap);
      updateSessionState('reviewed');
      onReportGenerated(report);
    } catch (err: any) {
      updateSessionState('idle');
      onEvaluationError?.(err?.message || 'Demo assessment failed.');
    }
  };

  return (
    <div className="bg-[#1d1f29] border border-[#3b494c] rounded-2xl p-4 sm:p-5 space-y-4 min-w-0">
      {/* Header & Mode Switcher */}
      <div className="flex flex-wrap items-center justify-between gap-3 pb-3.5 border-b border-[#3b494c]/70">
        <div className="min-w-0">
          <h2 className="text-sm font-bold font-display text-[#e1e1ef] flex items-center gap-2">
            <Mic className="w-4 h-4 text-[#00e5ff] shrink-0" />
            <span>AI Shadowing Practice</span>
          </h2>
          <p className="text-xs text-[#bac9cc] mt-0.5">
            {mode === 'listen_repeat'
              ? 'Listen to the segment, auto-pause, then record your repetition.'
              : 'Video plays continuously without pausing. Wear headphones so your mic captures only your voice.'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-1 p-1 bg-[#0c0e17] border border-[#3b494c] rounded-full">
          <button
            type="button"
            aria-pressed={mode === 'listen_repeat'}
            disabled={isBusy || isEvaluating}
            onClick={() => {
              playerHandleRef.current?.cancelSegmentRange({ pauseVideo: false, silent: true });
              releasePrewarmedResources();
              setCapturedSimultaneousSegments(null);
              onModeChange('listen_repeat');
              handleRecordAgain();
            }}
            className={`px-3.5 py-1.5 text-xs font-semibold rounded-full transition-all whitespace-nowrap shrink-0 cursor-pointer ${
              mode === 'listen_repeat'
                ? 'bg-[#00e5ff] text-[#001f24] shadow-[0_0_14px_rgba(0,229,255,0.22)]'
                : 'text-[#bac9cc] hover:text-[#e1e1ef]'
            }`}
          >
            Listen and repeat
          </button>
          <button
            type="button"
            aria-pressed={mode === 'simultaneous'}
            disabled={isBusy || isEvaluating}
            onClick={() => {
              playerHandleRef.current?.cancelSegmentRange({ pauseVideo: false, silent: true });
              releasePrewarmedResources();
              onClearLoopSegment();
              setCapturedSimultaneousSegments(null);
              onModeChange('simultaneous');
              handleRecordAgain();
            }}
            className={`px-3.5 py-1.5 text-xs font-semibold rounded-full transition-all whitespace-nowrap shrink-0 cursor-pointer ${
              mode === 'simultaneous'
                ? 'bg-[#00e5ff] text-[#001f24] shadow-[0_0_14px_rgba(0,229,255,0.22)]'
                : 'text-[#bac9cc] hover:text-[#e1e1ef]'
            }`}
          >
            Simultaneous
          </button>
        </div>
      </div>

      {/* Headphone Advisory for Simultaneous Mode */}
      {mode === 'simultaneous' && (
        <div className="px-3.5 py-2.5 bg-[#0c0e17] border border-[#00e5ff]/30 rounded-xl flex flex-wrap items-center justify-between gap-2 text-xs text-[#bac9cc]">
          <div className="flex items-center gap-2 min-w-0">
            <Headphones className="w-4 h-4 text-[#00e5ff] shrink-0" />
            <span>
              <strong className="text-[#e1e1ef]">Continuous Simultaneous Mode:</strong> Wear headphones so your mic captures only your voice.
            </span>
          </div>
          <span className="font-mono-tabular text-[#c3f5ff] shrink-0">
            {formatTimestamp(startSec)} – {formatTimestamp(endSec)}
          </span>
        </div>
      )}

      {/* Target Script Preview Box (with Japanese Furigana <ruby> support — U03) */}
      <div className="p-3.5 bg-[#0c0e17] border border-[#3b494c] rounded-xl">
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#bac9cc] mb-1.5">
          <span className="font-semibold text-[#c3f5ff]">
            {mode === 'listen_repeat'
              ? effectiveSegments.length > 1
                ? `Selected Sentences Target (${effectiveSegments.length} sentences)`
                : 'Active Sentence Target'
              : `Continuous Scope (${effectiveSegments.length} Segments)`}
          </span>
          <span className="font-mono-tabular text-[#00e5ff]">
            {mode === 'listen_repeat'
              ? `${formatTimestamp(startSec)} – ${formatTimestamp(endSec)} · ${targetDurationSec.toFixed(1)}s`
              : `${targetDurationSec.toFixed(1)}s`}
          </span>
        </div>
        <div className="text-sm sm:text-base font-medium text-[#e1e1ef] leading-relaxed max-h-28 overflow-y-auto transcript-scroll break-words">
          {language === 'ja' &&
          showFurigana &&
          (mode === 'simultaneous'
            ? Boolean(activeSegment.tokens && activeSegment.tokens.length > 0)
            : effectiveSegments.some((s) => s.tokens && s.tokens.length > 0)) ? (
            <span className="inline-flex flex-wrap items-baseline gap-x-0.5">
              {(mode === 'simultaneous' ? activeSegment.tokens || [] : effectiveSegments.flatMap((s) => s.tokens && s.tokens.length > 0 ? s.tokens : [{ surface: s.text }])).map((tok, i) => {
                const useRuby =
                  tok.reading &&
                  tok.reading !== tok.surface &&
                  /[\u4e00-\u9faf]/.test(tok.surface);
                return useRuby ? (
                  <ruby key={i} className="mr-0.5">
                    {tok.surface}
                    <rt>{tok.reading}</rt>
                  </ruby>
                ) : (
                  <span key={i}>{tok.surface}</span>
                );
              })}
            </span>
          ) : (
            <span>{mode === 'simultaneous' ? activeSegment.text : targetText}</span>
          )}
        </div>
      </div>

      {/* Non-blocking 5-Repetition Ceiling Nudge */}
      {consecutiveTakeState.segmentKey === effectiveSegmentKey &&
        consecutiveTakeState.count >= 5 &&
        dismissedNudgeKey !== effectiveSegmentKey && (
          <div
            role="status"
            className="p-3.5 bg-[#00e5ff]/10 border border-[#00e5ff]/35 rounded-xl flex items-start justify-between gap-2 text-xs text-[#e1e1ef]"
          >
            <div className="flex items-start gap-2 min-w-0">
              <Info className="w-4 h-4 text-[#00e5ff] shrink-0 mt-0.5" />
              <span>
                <strong className="text-[#c3f5ff]">Tip ({consecutiveTakeState.count} takes on this selection):</strong>{' '}
                Pronunciation gains often plateau after 4–5 repetitions on the same clip. Try{' '}
                <strong className="text-[#c2ff77]">blind shadowing</strong> (look away from the transcript) or advance to the next sentences!
              </span>
            </div>
            <button
              type="button"
              onClick={() => setDismissedNudgeKey(effectiveSegmentKey)}
              aria-label="Dismiss repetition tip"
              className="text-[#bac9cc] hover:text-[#e1e1ef] p-1 rounded-full hover:bg-[#282933] cursor-pointer shrink-0"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

      {/* Active Capture / Permission / Listening / Finalizing Status */}
      {(sessionState === 'permission' ||
        sessionState === 'listening' ||
        sessionState === 'recording' ||
        sessionState === 'paused' ||
        sessionState === 'finalizing') && (
        <div className="p-3.5 bg-[#00e5ff]/8 border border-[#00e5ff]/35 rounded-xl space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs font-semibold text-[#e1e1ef]">
              {sessionState === 'permission' ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin text-[#00e5ff]" />
                  <span>Requesting microphone access...</span>
                </>
              ) : sessionState === 'listening' ? (
                <>
                  <Volume2 className="w-4 h-4 text-[#00e5ff]" />
                  <span>Listening to Native Speaker (mic starts at pause)</span>
                </>
              ) : sessionState === 'paused' ? (
                <>
                  <Pause className="w-4 h-4 text-[#ffb1c4]" />
                  <span>Recording Paused</span>
                </>
              ) : sessionState === 'finalizing' ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin text-[#00e5ff]" />
                  <span>
                    Finalizing 16 kHz WAV &amp; syncing Gemini Live transcript...
                  </span>
                </>
              ) : (
                <>
                  <Mic className="w-4 h-4 text-[#ffb1c4] animate-pulse" />
                  <span>
                    {mode === 'simultaneous'
                      ? 'Simultaneously Recording (Gemini Live ASR)'
                      : 'Recording Your Voice (Gemini Live ASR)'}
                  </span>
                </>
              )}
            </div>
            <span className="text-xs font-mono-tabular font-semibold text-[#c3f5ff]">
              {recordingSec.toFixed(1)}s / {targetDurationSec.toFixed(1)}s
            </span>
          </div>

          {sessionState === 'listening' && (
            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              <span className="text-xs text-[#bac9cc] font-mono-tabular">
                {`Playing ${formatTimestamp(
                  pendingSnapshotRef.current?.startSec ?? takeSnapshot?.startSec ?? startSec
                )} – ${formatTimestamp(
                  pendingSnapshotRef.current?.endSec ?? takeSnapshot?.endSec ?? endSec
                )} · mic starts automatically when video stops`}
              </span>
              <button
                type="button"
                onClick={handleRecordImmediately}
                className="px-3.5 py-1.5 text-xs font-bold bg-[#00e5ff] text-[#001f24] rounded-full hover:bg-[#3beeff] cursor-pointer whitespace-nowrap shrink-0"
              >
                Skip Listen &amp; Record Now
              </button>
            </div>
          )}

          {(sessionState === 'recording' || sessionState === 'paused') &&
            mode === 'simultaneous' &&
            videoEndedDuringRecording && (
              <div
                role="status"
                className="px-3 py-2 bg-[#b20055]/25 border border-[#ffb1c4]/40 rounded-xl text-xs text-[#ffc0cf] flex items-center gap-1.5"
              >
                <Info className="w-3.5 h-3.5 text-[#ffb1c4] shrink-0" />
                <span>Video ended — finish speaking and click Finish Recording</span>
              </div>
            )}

          {(sessionState === 'recording' || sessionState === 'paused') && (
            <>
              <canvas
                ref={canvasRef}
                width={520}
                height={46}
                className="w-full h-11 bg-[#0c0e17] border border-[#3b494c] rounded-xl"
              />
              {(mode === 'simultaneous' || liveRecognizedText || isStreamingChunk) && (
                <div className="p-3 bg-[#0c0e17] border border-[#3b494c] rounded-xl space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-semibold uppercase tracking-wider text-[#00e5ff]">
                      Live Gemini Recognition (gemini-4-live)
                    </span>
                    {isStreamingChunk && (
                      <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-[#92e700]/15 text-[#c2ff77] border border-[#92e700]/40 text-[11px] font-semibold">
                        <span className="w-2 h-2 rounded-full bg-[#c2ff77] animate-pulse" />
                        <span>Streaming 16 kHz PCM</span>
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-[#e1e1ef] leading-relaxed max-h-20 overflow-y-auto transcript-scroll break-words">
                    {liveRecognizedText || 'Listening for speech...'}
                  </p>
                </div>
              )}
            </>
          )}
        </div>
      )}

      {/* Microphone Error Banner */}
      {micError && (
        <div role="alert" className="p-3.5 bg-[#b20055]/20 border border-[#ffb1c4]/40 rounded-xl flex items-start gap-2.5 text-xs text-[#ffc0cf]">
          <AlertCircle className="w-4 h-4 text-[#ffb1c4] shrink-0 mt-0.5" />
          <div className="space-y-2">
            <p>{micError}</p>
            <button
              type="button"
              onClick={handleSimulateDemoTake}
              className="px-3.5 py-1.5 bg-[#00e5ff] hover:bg-[#3beeff] text-[#001f24] font-bold rounded-full transition-colors cursor-pointer"
            >
              Start Demo Take
            </button>
          </div>
        </div>
      )}

      {/* Primary Action Controls */}
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-2">
          {sessionState === 'idle' || sessionState === 'ready' || sessionState === 'reviewed' ? (
            <>
              {(() => {
                const practiceSegs =
                  mode === 'listen_repeat'
                    ? effectiveSegments
                    : [activeSegment];
                const lastPracticeSeg =
                  practiceSegs[practiceSegs.length - 1] || activeSegment;
                const hasNextSentence =
                  lastPracticeSeg.index + 1 < allSegments.length;

                return (
                  <>
                    <button
                      type="button"
                      onClick={handleStartSession}
                      disabled={isEvaluating}
                      className="flex items-center gap-2 px-5 py-2.5 bg-[#00e5ff] hover:bg-[#3beeff] text-[#001f24] text-xs font-bold rounded-full shadow-[0_0_20px_rgba(0,229,255,0.28)] active:scale-95 transition-all whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
                    >
                      <Mic className="w-4 h-4" />
                      <span>
                        {sessionState === 'ready' || sessionState === 'reviewed'
                          ? 'Record Again'
                          : 'Record Yourself'}
                      </span>
                    </button>

                    {mode === 'listen_repeat' &&
                      sessionState === 'reviewed' &&
                      hasNextSentence && (
                        <button
                          type="button"
                          onClick={handleNextSentenceSession}
                          disabled={isEvaluating}
                          className="flex items-center gap-1.5 px-4 py-2.5 bg-[#282933] hover:bg-[#373943] text-[#e1e1ef] border border-[#3b494c] hover:border-[#00e5ff]/60 text-xs font-semibold rounded-full transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
                        >
                          <span>Next Sentence</span>
                          <ArrowRight className="w-3.5 h-3.5 text-[#00e5ff]" />
                        </button>
                      )}
                  </>
                );
              })()}

              {mode === 'listen_repeat' && sessionState === 'idle' && (
                <button
                  type="button"
                  onClick={handleRecordImmediately}
                  disabled={isEvaluating}
                  className="flex items-center gap-1.5 px-4 py-2.5 bg-[#282933] hover:bg-[#373943] text-[#e1e1ef] border border-[#3b494c] hover:border-[#00e5ff]/60 text-xs font-medium rounded-full transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
                >
                  <Mic className="w-3.5 h-3.5 text-[#00e5ff]" />
                  <span>Record Immediately</span>
                </button>
              )}
            </>
          ) : sessionState === 'permission' ||
            sessionState === 'listening' ||
            sessionState === 'finalizing' ? (
            <button
              type="button"
              onClick={handleCancelActiveTake}
              className="flex items-center gap-2 px-4 py-2.5 bg-[#282933] hover:bg-[#373943] text-[#e1e1ef] border border-[#3b494c] text-xs font-semibold rounded-full transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
              <span>Cancel</span>
            </button>
          ) : sessionState === 'recording' || sessionState === 'paused' ? (
            <>
              <button
                type="button"
                onClick={handleFinishRecording}
                className="flex items-center gap-2 px-5 py-2.5 bg-[#b20055] hover:bg-[#cc0062] text-[#ffc0cf] border border-[#ffb1c4]/40 text-xs font-bold rounded-full stitch-glow-coral active:scale-95 transition-all whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Square className="w-3.5 h-3.5 fill-current" />
                <span>Finish Recording</span>
              </button>

              <button
                type="button"
                onClick={handlePauseOrResumeRecording}
                className="flex items-center gap-1.5 px-4 py-2.5 bg-[#282933] hover:bg-[#373943] text-[#e1e1ef] border border-[#3b494c] text-xs font-medium rounded-full transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                {sessionState === 'paused' ? (
                  <>
                    <Play className="w-3.5 h-3.5 text-[#00e5ff]" />
                    <span>Resume Recording</span>
                  </>
                ) : (
                  <>
                    <Pause className="w-3.5 h-3.5 text-[#ffb1c4]" />
                    <span>Pause Recording</span>
                  </>
                )}
              </button>
            </>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {sessionState === 'idle' && (
            <button
              type="button"
              onClick={handleSimulateDemoTake}
              disabled={isEvaluating}
              title="Run a demo take without speaking into a microphone (excluded from real progress)"
              className="px-3.5 py-2 text-xs font-medium text-[#bac9cc] hover:text-[#e1e1ef] hover:bg-[#282933] rounded-full transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
            >
              Start demo take
            </button>
          )}
        </div>
      </div>
    </div>
  );
};

// ---------------------------------------------------------------------------
// S05 Full-Width Gemini Live Speech Preview Card (Rendered below .echo-studio)
// ---------------------------------------------------------------------------

interface RecognizedSpeechPreviewProps {
  state: S05PreviewState;
  onPlayRecordedAudio?: () => void;
  onRecordAgain: () => void;
  onAnalyzeResult: () => void;
}

export const RecognizedSpeechPreview: React.FC<RecognizedSpeechPreviewProps> = ({
  state,
  onRecordAgain,
  onAnalyzeResult,
}) => {
  const { sessionState, preview, recordedAudioUrl, finalizeError } = state;
  const audioRef = useRef<HTMLAudioElement | null>(null);

  if (
    sessionState !== 'recording' &&
    sessionState !== 'paused' &&
    sessionState !== 'finalizing' &&
    sessionState !== 'ready' &&
    sessionState !== 'analyzing'
  ) {
    return null;
  }

  const isLiveSession = sessionState === 'recording' || sessionState === 'paused';
  const hasSpeech = Boolean(
    preview && !preview.isSilent && preview.recognizedText.trim().length > 0
  );

  return (
    <section
      aria-label="AI Recognized Speech Preview"
      className="bg-[#1d1f29] border border-[#3b494c] rounded-2xl p-5 space-y-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-base font-bold font-display text-[#e1e1ef]">
          AI Recognized Speech:
        </h2>

        {isLiveSession ? (
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full font-semibold bg-[#00e5ff]/12 text-[#c3f5ff] border border-[#00e5ff]/40">
              {state.isStreamingChunk ? (
                <span className="w-2 h-2 rounded-full bg-[#c2ff77] animate-pulse" />
              ) : (
                <span className="w-2 h-2 rounded-full bg-[#ffb1c4] animate-pulse" />
              )}
              <span className="font-mono-tabular">
                Gemini Live ASR · {(state.recordingSec ?? 0).toFixed(1)}s
              </span>
            </span>
          </div>
        ) : (
          preview && (
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span
                className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full font-semibold border ${
                  hasSpeech
                    ? 'bg-[#92e700]/15 text-[#c2ff77] border-[#92e700]/40'
                    : 'bg-[#b20055]/25 text-[#ffb1c4] border-[#ffb1c4]/40'
                }`}
              >
                {hasSpeech ? (
                  <CheckCircle2 className="w-3.5 h-3.5" />
                ) : (
                  <AlertTriangle className="w-3.5 h-3.5" />
                )}
                <span className="font-mono-tabular">
                  Audio Ready · {preview.durationSec.toFixed(1)}s · {preview.rmsDb.toFixed(1)} dBFS
                </span>
              </span>
            </div>
          )
        )}
      </div>

      {isLiveSession && (
        <p className="text-sm sm:text-base text-[#e1e1ef] leading-relaxed bg-[#0c0e17] border border-[#3b494c] rounded-xl p-4">
          {state.liveRecognizedText?.trim() ||
            'Listening and transcribing your speech in real time with Gemini Live...'}
        </p>
      )}

      {sessionState === 'finalizing' && (
        <div className="space-y-3 py-2">
          <div className="flex items-center gap-2 text-sm text-[#c3f5ff]">
            <Loader2 className="w-4 h-4 animate-spin text-[#00e5ff]" />
            <span>
              Finalizing your recording and Gemini Live transcript...
            </span>
          </div>
          {state.liveRecognizedText?.trim() && (
            <p className="text-sm sm:text-base text-[#e1e1ef] leading-relaxed bg-[#0c0e17] border border-[#3b494c] rounded-xl p-4">
              {state.liveRecognizedText}
            </p>
          )}
        </div>
      )}

      {finalizeError && (
        <div role="alert" className="p-3.5 bg-[#93000a]/30 border border-[#ffb4ab]/40 rounded-xl text-xs text-[#ffb4ab]">
          {finalizeError}
        </div>
      )}

      {preview && !isLiveSession && sessionState !== 'finalizing' && (
        <>
          {!hasSpeech ? (
            <div
              role="status"
              className="p-3.5 bg-[#b20055]/20 border border-[#ffb1c4]/40 rounded-xl flex items-start gap-2.5 text-xs sm:text-sm text-[#ffc0cf]"
            >
              <AlertTriangle className="w-4 h-4 text-[#ffb1c4] shrink-0 mt-0.5" />
              <span>
                {preview.asrError || (!preview.isSilent && preview.rmsDb > -45) || !preview.isSilent
                  ? preview.asrError ||
                    'Audio was recorded clearly, but Gemini speech recognition returned empty text — you can still click Analyze Shadowing Result or Record Again.'
                  : 'No clear speech detected in recording — please check your microphone or record again.'}
              </span>
            </div>
          ) : (
            <p className="text-sm sm:text-base text-[#e1e1ef] leading-relaxed bg-[#0c0e17] border border-[#3b494c] rounded-xl p-4">
              {preview.recognizedText}
            </p>
          )}
        </>
      )}

      {!isLiveSession && (
        <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              onClick={onAnalyzeResult}
              disabled={
                sessionState !== 'ready' || Boolean(finalizeError)
              }
              className="echo-primary flex items-center gap-2 text-xs sm:text-sm font-bold whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
            >
              {sessionState === 'analyzing' ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>Analyzing Shadowing Result...</span>
                </>
              ) : (
                <>
                  <Sparkles className="w-4 h-4" />
                  <span>Analyze Shadowing Result</span>
                </>
              )}
            </button>

            {recordedAudioUrl && (
              <button
                type="button"
                onClick={() => {
                  if (audioRef.current) {
                    audioRef.current.currentTime = 0;
                    audioRef.current.play().catch(() => {});
                  }
                }}
                className="flex items-center gap-1.5 px-4 py-2.5 bg-[#282933] hover:bg-[#373943] text-[#e1e1ef] border border-[#3b494c] hover:border-[#00e5ff]/60 text-xs font-semibold rounded-full transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Play className="w-3.5 h-3.5 text-[#00e5ff]" />
                <span>Play Recorded Audio</span>
              </button>
            )}

            <button
              type="button"
              onClick={onRecordAgain}
              disabled={sessionState === 'analyzing'}
              className="flex items-center gap-1.5 px-4 py-2.5 bg-[#282933] hover:bg-[#373943] text-[#e1e1ef] border border-[#3b494c] hover:border-[#00e5ff]/60 text-xs font-semibold rounded-full transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
            >
              <RotateCcw className="w-3.5 h-3.5 text-[#bac9cc]" />
              <span>Record Again</span>
            </button>
          </div>

          {recordedAudioUrl && (
            <audio
              ref={audioRef}
              controls
              src={recordedAudioUrl}
              className="h-9 max-w-[260px]"
            />
          )}
        </div>
      )}
    </section>
  );
};
