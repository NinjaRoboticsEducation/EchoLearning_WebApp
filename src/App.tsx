import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Check,
  Copy,
  Download,
  FolderOpen,
  Link2,
  Loader2,
  RefreshCw,
  Server,
  ShieldCheck,
  Sparkles,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import logoImg from './assets/logo.png';
import { extractYouTubeId } from './utils/youtube';
import {
  applyContinuousSegmentSelection,
  resolveContinuousSelection,
} from './utils/segmentSelection';
import {
  DictionaryLookupResult,
  DiffToken,
  LanguageCode,
  SavedMaterial,
  SavedVocabularyItem,
  ShadowingAssessmentReport,
  ShadowingMode,
  SystemStatus,
  ThinkingLevel,
  TranscriptSegment,
  UiLocale,
  VideoMaterial,
  WordToken,
} from './types';
import {
  deleteMaterialFromApi,
  deletePracticeReportApi,
  exportAllStudyDataJson,
  exportVocabularyToCsv,
  fetchHistoryFromApi,
  fetchMaterialByIdApi,
  fetchMaterialsFromApi,
  fetchVocabularyFromApi,
  getCachedDictionaryLookup,
  isDegradedDictionaryEntry,
  loadCustomVideos,
  loadPracticeHistory,
  loadSavedVocabulary,
  migrateLocalStorageToSqlite,
  previewStudyBackup,
  removeVocabularyItemApi,
  restoreStudyBackup,
  saveMaterialToApi,
  savePracticeReportApi,
  saveVocabularyItemApi,
  setCachedDictionaryLookup,
  updateMaterialSegmentApi,
} from './services/storage';
import { YouTubePlayer, YouTubePlayerHandle } from './components/YouTubePlayer';
import { TranscriptReader } from './components/TranscriptReader';
import { DictionaryPopover } from './components/DictionaryPopover';
import {
  RecognizedSpeechPreview,
  S05PreviewState,
  ShadowingStudio,
} from './components/ShadowingStudio';
import { PerformanceReport } from './components/PerformanceReport';
import {
  SessionHistoryView,
  VocabularyVaultView,
} from './components/VocabularyAndHistoryViews';

type ActiveTab = 'home' | 'studio' | 'vocabulary' | 'history' | 'settings';
type SnippetClient = 'claude' | 'codex' | 'antigravity' | 'bots';

const navigation = {
  studio: ['Practice Studio', '練習スタジオ', '練習室', '练习室'],
  vocabulary: ['Vocabulary', '単語帳', '詞彙', '词汇'],
  history: ['History', '履歴', '歷史紀錄', '历史记录'],
  settings: ['Settings', '設定', '設定', '设置'],
} as const;

const uiCopy = {
  homeTitle: [
    'Input the YouTube Link',
    'YouTube リンクを入力',
    '輸入 YouTube 連結',
    '输入 YouTube 链接',
  ],
  homeDesc: [
    'Paste any public English or Japanese YouTube video link below and click Generate Learning Transcript. EchoLearning transcribes audio directly with Gemini, prepares Japanese Furigana, caches lessons in SQLite, and delivers real-time shadowing coaching.',
    '英語または日本語の YouTube 動画リンクを貼り付けて、Gemini による直接音声文字起こし・振り仮名・リアルタイム発音コーチングを作成します。',
    '貼上英文或日文 YouTube 影片連結，即可透過 Gemini 直接轉錄音訊、產生日文振り仮名並進行即時跟讀教練指導。',
    '粘贴英文或日文 YouTube 视频链接，即可通过 Gemini 直接转录音频、生成日文假名注音并进行实时跟读教练指导。',
  ],
  urlLabel: ['YouTube link', 'YouTube リンク', 'YouTube 連結', 'YouTube 链接'],
  thinkingLabel: [
    'Analysis Depth:',
    '解析レベル:',
    '分析深度:',
    '分析深度:',
  ],
  generateBtn: [
    'Generate Learning Transcript',
    '練習用字幕を作成',
    '產生練習逐字稿',
    '生成练习字幕',
  ],
  savedTitle: [
    'Saved Shadowing Materials (Generate Now, Practice Later)',
    '保存済み教材ライブラリ（後で練習）',
    '已儲存的跟讀教材（隨時練習）',
    '已保存的跟读教材（随时练习）',
  ],
  geminiStatusBtn: ['Gemini Cloud', 'Gemini 状態', 'Gemini 狀態', 'Gemini 状态'],
  geminiStatusTitle: [
    'Google AI Studio Gemini Configuration',
    'Google AI Studio Gemini 設定状況',
    'Google AI Studio Gemini 設定狀態',
    'Google AI Studio Gemini 配置状态',
  ],
  close: ['Close', '閉じる', '關閉', '关闭'],
  studyBackupTitle: ['Study backup', '学習データのバックアップ', '學習資料備份', '学习数据备份'],
  studyBackupDesc: [
    'Export or restore vocabulary, transcripts, and session reports from your local SQLite vault.',
    'ローカル SQLite に保存された単語帳・字幕教材・診断履歴をエクスポート／復元します。',
    '匯出或還原本機 SQLite 儲存庫中的詞彙、逐字稿與練習報告。',
    '导出或恢复本地 SQLite 库中的词汇、字幕与练习报告。',
  ],
  privateConnTitle: [
    'Private connections & MCP',
    'プライベート接続・MCP 連携',
    '私有連線與 MCP 代理',
    '私有连接与 MCP 代理',
  ],
};

const locales = ['en', 'ja', 'zh-Hant', 'zh-Hans'] as const;
const localeLabels = ['English', '日本語', '繁體中文', '简体中文'];

function tabFromHash(): ActiveTab {
  const hash = window.location.hash.slice(1);
  return hash === 'studio' || hash === 'vocabulary' || hash === 'history' || hash === 'settings'
    ? hash
    : 'home';
}

export default function App() {
  const [storageError, setStorageError] = useState<string | null>(null);
  const [backup, setBackup] = useState<Awaited<ReturnType<typeof previewStudyBackup>> | null>(null);
  const [backupStatus, setBackupStatus] = useState('');
  const [backupError, setBackupError] = useState('');
  const backupGeneration = useRef(0);

  const [activeTab, setTab] = useState<ActiveTab>(tabFromHash);
  const [locale, setLocale] = useState<UiLocale>(() => {
    try {
      return locales.find((value) => value === localStorage.getItem('echo_ui_locale')) ?? 'en';
    } catch {
      return 'en';
    }
  });
  const localeIndex = Math.max(0, locales.findIndex((value) => value === locale));

  const setActiveTab = (tab: ActiveTab) => {
    window.location.hash = tab;
    setTab(tab);
  };

  useEffect(() => {
    const sync = () => setTab(tabFromHash());
    window.addEventListener('hashchange', sync);
    return () => window.removeEventListener('hashchange', sync);
  }, []);

  useEffect(() => {
    document.documentElement.lang = locale;
    try {
      localStorage.setItem('echo_ui_locale', locale);
    } catch {
      // Ignore
    }
  }, [locale]);

  // Persistent Data & Materials
  const [customVideos, setCustomVideos] = useState<SavedMaterial[]>(() => loadCustomVideos());
  const [savedVocabulary, setSavedVocabulary] = useState<SavedVocabularyItem[]>(() =>
    loadSavedVocabulary()
  );
  const [practiceHistory, setPracticeHistory] = useState<ShadowingAssessmentReport[]>(() =>
    loadPracticeHistory()
  );

  // Gemini Cloud System Status & Preferences
  const [youtubeThinkingLevel, setYoutubeThinkingLevel] = useState<ThinkingLevel>('medium');
  const [systemStatus, setSystemStatus] = useState<SystemStatus | null>(null);
  const [isUpdatingSettings, setIsUpdatingSettings] = useState(false);
  const [settingsError, setSettingsError] = useState<string | null>(null);
  const [activeSnippetTab, setActiveSnippetTab] = useState<SnippetClient>('claude');
  const [copiedSnippet, setCopiedSnippet] = useState(false);

  // Current Studio Material & Import State
  const [currentVideo, setCurrentVideo] = useState<VideoMaterial | null>(null);
  const [urlInput, setUrlInput] = useState('');
  const [preferredFetchLang, setPreferredFetchLang] = useState<LanguageCode>('ja');
  const [isLoadingTranscript, setIsLoadingTranscript] = useState(false);
  const [transcriptProgressMsg, setTranscriptProgressMsg] = useState<string | null>(null);
  const [transcriptProgressPct, setTranscriptProgressPct] = useState<number>(20);
  const [urlError, setUrlError] = useState<string | null>(null);
  const transcriptPollTokenRef = useRef<number>(0);

  useEffect(() => {
    return () => {
      transcriptPollTokenRef.current += 1;
    };
  }, []);

  // Playback & Sync State
  const playerHandleRef = useRef<YouTubePlayerHandle | null>(null);
  const [currentTime, setCurrentTime] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [playbackRate, setPlaybackRate] = useState(1.0);
  const [activeSegmentIndex, setActiveSegmentIndex] = useState(0);
  const [selectedSegmentIds, setSelectedSegmentIds] = useState<string[]>([]);
  const selectionAnchorIndexRef = useRef<number>(0);
  const [loopSegment, setLoopSegment] = useState<{
    id: string;
    startTime: number;
    endTime: number;
  } | null>(null);
  const [videoEndedCount, setVideoEndedCount] = useState(0);

  // Transcript Reader Preferences
  const [showFurigana, setShowFurigana] = useState(true);
  const [autoScroll, setAutoScroll] = useState(true);

  // Floating Dictionary State (C05 request ID + AbortController)
  const [selectedWord, setSelectedWord] = useState<string | null>(null);
  const [selectedWordSentence, setSelectedWordSentence] = useState<string>('');
  const [selectedWordTimestamp, setSelectedWordTimestamp] = useState<number>(0);
  const [dictAnchorRect, setDictAnchorRect] = useState<{ x: number; y: number } | null>(null);
  const [dictionaryResult, setDictionaryResult] = useState<DictionaryLookupResult | null>(null);
  const [isLoadingDict, setIsLoadingDict] = useState(false);
  const [dictError, setDictError] = useState<string | null>(null);
  const dictRequestSeq = useRef(0);
  const dictAbortRef = useRef<AbortController | null>(null);

  // Shadowing & S05/S06 State
  const [shadowingMode, setShadowingMode] = useState<ShadowingMode>('listen_repeat');
  const [isShadowingBusy, setIsShadowingBusy] = useState(false);
  const [evaluationError, setEvaluationError] = useState<string | null>(null);
  const [latestReport, setLatestReport] = useState<ShadowingAssessmentReport | null>(null);
  const [activeDiffMap, setActiveDiffMap] = useState<Record<string, DiffToken[]>>({});
  const [activeDiffSegmentIds, setActiveDiffSegmentIds] = useState<string[]>([]);
  const [s05PreviewState, setS05PreviewState] = useState<S05PreviewState>({
    sessionState: 'idle',
    preview: null,
    recordedAudioUrl: null,
    takeSnapshot: null,
    finalizeError: null,
  });
  const triggerAnalyzeRef = useRef<(() => void) | null>(null);
  const triggerRecordAgainRef = useRef<(() => void) | null>(null);
  const triggerStartListenRepeatRef = useRef<
    ((segments: TranscriptSegment[]) => void) | null
  >(null);
  const coachingReqSeqRef = useRef(0);
  const coachingAbortRef = useRef<AbortController | null>(null);

  // Gemini Cloud Status Dialog
  const [showGeminiStatus, setShowGeminiStatus] = useState(false);

  const reportSectionRef = useRef<HTMLDivElement | null>(null);

  const loadSystemStatus = useCallback(async () => {
    try {
      const res = await fetch('/api/system/status');
      if (!res.ok) return;
      const data = (await res.json()) as SystemStatus;
      setSystemStatus(data);
      if (data.youtubeThinkingLevel === 'medium' || data.youtubeThinkingLevel === 'high') {
        setYoutubeThinkingLevel(data.youtubeThinkingLevel);
      }
    } catch {
      // Ignore transient offline errors
    }
  }, []);

  // Initial migration & SQLite sync
  useEffect(() => {
    let active = true;
    (async () => {
      await migrateLocalStorageToSqlite();
      const [mats, vocs, hist] = await Promise.all([
        fetchMaterialsFromApi(),
        fetchVocabularyFromApi(),
        fetchHistoryFromApi(),
      ]);
      if (!active) return;
      setCustomVideos(mats);
      setSavedVocabulary(vocs);
      setPracticeHistory(hist);
      await loadSystemStatus();
    })();
    return () => {
      active = false;
    };
  }, [loadSystemStatus]);

  // Refresh system status when opening Settings
  useEffect(() => {
    if (activeTab === 'settings') {
      void loadSystemStatus();
    }
  }, [activeTab, loadSystemStatus]);

  // Synchronize activeSegmentIndex with currentTime
  useEffect(() => {
    if (!currentVideo) return;
    const segs = currentVideo.segments;
    if (!segs || segs.length === 0) return;

    const foundIdx = segs.findIndex(
      (s, idx) =>
        currentTime >= s.startTime - 0.15 &&
        (currentTime < s.endTime || idx === segs.length - 1)
    );

    if (foundIdx !== -1 && foundIdx !== activeSegmentIndex) {
      setActiveSegmentIndex(foundIdx);
    }
  }, [currentTime, currentVideo, activeSegmentIndex]);

  const handleLoadVideoMaterial = (video: VideoMaterial) => {
    playerHandleRef.current?.cancelSegmentRange({ pauseVideo: false, silent: true });
    setCurrentVideo(video);
    setCurrentTime(0);
    setActiveSegmentIndex(0);
    selectionAnchorIndexRef.current = 0;
    setLoopSegment(null);
    setSelectedSegmentIds(
      shadowingMode === 'simultaneous'
        ? video.segments.map((s) => s.id)
        : video.segments.length > 0
        ? [video.segments[0].id]
        : []
    );
    setSelectedWord(null);
    setDictionaryResult(null);
    setLatestReport(null);
    setActiveDiffMap({});
    setActiveDiffSegmentIds([]);
    setUrlError(null);
    setActiveTab('studio');
  };

  const handleOpenSavedMaterial = async (mat: SavedMaterial) => {
    if (mat.segments && mat.segments.length > 0) {
      handleLoadVideoMaterial(mat);
      return;
    }
    const full = await fetchMaterialByIdApi(mat.videoId);
    if (full) {
      handleLoadVideoMaterial(full);
    } else {
      handleLoadVideoMaterial(mat);
    }
  };

  const handleThinkingLevelChange = async (nextLevel: ThinkingLevel) => {
    setYoutubeThinkingLevel(nextLevel);
    try {
      await fetch('/api/system/settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ youtube_thinking_level: nextLevel }),
      });
    } catch {
      // Non-fatal; selected value is still sent per request
    }
  };

  const handleModeChange = (nextMode: ShadowingMode) => {
    setShadowingMode(nextMode);
    playerHandleRef.current?.cancelSegmentRange({ pauseVideo: false, silent: true });
    if (nextMode === 'simultaneous') {
      setLoopSegment(null);
      if (currentVideo && currentVideo.segments.length > 0) {
        setSelectedSegmentIds(currentVideo.segments.map((s) => s.id));
        selectionAnchorIndexRef.current = 0;
        setActiveSegmentIndex(0);
        setCurrentTime(0);
        playerHandleRef.current?.pause();
        playerHandleRef.current?.seekTo(0, true);
      }
    } else if (currentVideo && currentVideo.segments.length > 0) {
      const isAtVideoEnd =
        currentVideo.segments.length > 1 &&
        activeSegmentIndex >= currentVideo.segments.length - 1;
      const targetSeg = isAtVideoEnd
        ? currentVideo.segments[0]
        : currentVideo.segments[activeSegmentIndex] || currentVideo.segments[0];
      if (isAtVideoEnd) {
        setActiveSegmentIndex(0);
        setCurrentTime(0);
        playerHandleRef.current?.pause();
        playerHandleRef.current?.seekTo(0, true);
      }
      selectionAnchorIndexRef.current = targetSeg.index;
      setSelectedSegmentIds([targetSeg.id]);
    }
  };

  const handleUrlSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setUrlError(null);

    const extractedId = extractYouTubeId(urlInput);
    if (!extractedId) {
      setUrlError(
        'Please enter a valid YouTube video URL (e.g., https://www.youtube.com/watch?v=...) or 11-character video ID.'
      );
      return;
    }

    const pollToken = transcriptPollTokenRef.current + 1;
    transcriptPollTokenRef.current = pollToken;

    setIsLoadingTranscript(true);
    setTranscriptProgressMsg('Checking SQLite cache & preparing Gemini YouTube analysis...');
    setTranscriptProgressPct(18);

    const formatElapsed = (sec?: number) => {
      if (typeof sec !== 'number' || !Number.isFinite(sec) || sec < 1) return '';
      const mins = Math.floor(sec / 60);
      const rem = Math.floor(sec % 60);
      return mins > 0 ? ` (${mins}m ${String(rem).padStart(2, '0')}s)` : ` (${rem}s)`;
    };

    const formatJobMessage = (payload: any) => {
      const baseMsg =
        typeof payload?.message === 'string' && payload.message.trim()
          ? payload.message.trim()
          : 'Transcribing YouTube audio with Gemini...';
      const titlePrefix =
        typeof payload?.title === 'string' &&
        payload.title.trim() &&
        !payload.title.startsWith('YouTube Video (') &&
        !baseMsg.includes(payload.title)
          ? `“${payload.title.trim()}” — `
          : '';
      return `${titlePrefix}${baseMsg}${formatElapsed(payload?.elapsedSec)}`;
    };

    const pollTranscriptJobUntilDone = async (targetVideoId: string): Promise<VideoMaterial> => {
      const POLL_INTERVAL_MS = 3000;
      const MAX_POLL_DURATION_MS = 20 * 60 * 1000; // 20 minutes max for very long High-Thinking podcasts
      const MAX_CONSECUTIVE_TRANSIENT_ERRORS = 8;
      const startedWaitingAt = Date.now();
      let consecutiveTransientErrors = 0;

      while (Date.now() - startedWaitingAt < MAX_POLL_DURATION_MS) {
        await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
        if (transcriptPollTokenRef.current !== pollToken) {
          throw new Error('__POLL_CANCELLED__');
        }

        try {
          const statusRes = await fetch(
            `/api/transcript/status/${encodeURIComponent(targetVideoId)}`,
            { cache: 'no-store' }
          );
          const statusContentType = statusRes.headers.get('content-type') || '';

          if (!statusContentType.includes('application/json')) {
            consecutiveTransientErrors += 1;
            if (consecutiveTransientErrors >= MAX_CONSECUTIVE_TRANSIENT_ERRORS) {
              throw new Error(
                'Lost connection to the server while checking transcript progress. Refresh the page to see if generation finished.'
              );
            }
            continue;
          }

          const statusData = await statusRes.json();
          if (statusRes.status === 404 && statusData?.status === 'not_found') {
            throw new Error(
              'The background transcript job could not be found (the server may have restarted). Please try importing again.'
            );
          }
          if (!statusRes.ok && statusData?.status !== 'error') {
            consecutiveTransientErrors += 1;
            if (consecutiveTransientErrors >= MAX_CONSECUTIVE_TRANSIENT_ERRORS) {
              throw new Error(
                statusData?.error ||
                  statusData?.detail ||
                  'Failed to check transcript generation status.'
              );
            }
            continue;
          }

          consecutiveTransientErrors = 0;

          if (statusData?.status === 'complete' && statusData.video) {
            setTranscriptProgressPct(100);
            setTranscriptProgressMsg('Shadowing transcript ready.');
            return statusData.video as VideoMaterial;
          }

          if (statusData?.status === 'error') {
            throw new Error(
              statusData.error ||
                statusData.message ||
                'Failed to generate transcript from YouTube video.'
            );
          }

          if (typeof statusData?.progress === 'number') {
            setTranscriptProgressPct(Math.max(18, Math.min(96, Math.round(statusData.progress))));
          }
          setTranscriptProgressMsg(formatJobMessage(statusData));
        } catch (pollErr: any) {
          if (pollErr?.message === '__POLL_CANCELLED__') throw pollErr;
          // Distinguish hard job errors from transient network hiccups
          const isNetworkError =
            pollErr instanceof TypeError ||
            /network|fetch|failed to fetch|load failed/i.test(String(pollErr?.message || ''));
          if (isNetworkError && consecutiveTransientErrors < MAX_CONSECUTIVE_TRANSIENT_ERRORS) {
            consecutiveTransientErrors += 1;
            continue;
          }
          throw pollErr;
        }
      }

      throw new Error(
        'Transcript generation is still taking longer than expected. Refresh in a couple of minutes to check if it finished caching.'
      );
    };

    try {
      const response = await fetch('/api/transcript/fetch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          urlOrId: extractedId,
          preferredLanguage: preferredFetchLang,
          thinkingLevel: youtubeThinkingLevel,
          async: true,
        }),
      });

      if (!response.ok) {
        let errText = 'Could not generate video transcript.';
        try {
          const errJson = await response.json();
          if (typeof errJson?.detail === 'string') errText = errJson.detail;
          else if (errJson?.error) errText = errJson.error;
        } catch {
          // Ignore
        }
        throw new Error(errText);
      }

      const contentType = response.headers.get('content-type') || '';
      if (contentType.includes('application/x-ndjson') && response.body) {
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        let streamMeta = {
          videoId: extractedId,
          title: `YouTube Video (${extractedId})`,
          channel: 'YouTube Creator',
          durationSec: 180,
          language: preferredFetchLang,
        };
        let hasInitializedPreview = false;
        let completed = false;

        const processNdjsonLine = async (rawLine: string) => {
          const trimmed = rawLine.trim();
          if (!trimmed) return;
          let event: any;
          try {
            event = JSON.parse(trimmed);
          } catch {
            return;
          }

          if (event.type === 'meta') {
            streamMeta = {
              videoId: event.videoId || extractedId,
              title: event.title || streamMeta.title,
              channel: event.channel || streamMeta.channel,
              durationSec: event.durationSec || 180,
              language: event.language || preferredFetchLang,
            };
            setTranscriptProgressPct(35);
          } else if (event.type === 'progress') {
            setTranscriptProgressMsg(event.message || 'Transcribing video...');
            setTranscriptProgressPct((prev) =>
              typeof event.progress === 'number'
                ? Math.round(event.progress)
                : Math.min(90, prev + 12)
            );
          } else if (event.type === 'partial_segments') {
            setTranscriptProgressMsg(event.message || 'Generating segments...');
            setTranscriptProgressPct(70);

            const partialSegments: TranscriptSegment[] = event.segments || [];
            if (partialSegments.length > 0) {
              const progressiveVideo: VideoMaterial = {
                videoId: streamMeta.videoId,
                title: streamMeta.title,
                channel: streamMeta.channel,
                language: event.language || streamMeta.language,
                level: event.level || 'Intermediate',
                durationSec: streamMeta.durationSec,
                captionSource: 'ai_generated',
                captionNote:
                  event.message ||
                  `Transcribing complete video (${partialSegments.length} segments ready so far)...`,
                segments: partialSegments,
              };

              if (!hasInitializedPreview) {
                hasInitializedPreview = true;
                handleLoadVideoMaterial(progressiveVideo);
              } else {
                setCurrentVideo(progressiveVideo);
                if (shadowingMode === 'simultaneous') {
                  setSelectedSegmentIds(partialSegments.map((s) => s.id));
                }
              }
            }
          } else if (event.type === 'complete' && event.video) {
            completed = true;
            setTranscriptProgressPct(100);
            const updatedCustom = await saveMaterialToApi(event.video);
            setCustomVideos(updatedCustom);
            if (!hasInitializedPreview) {
              handleLoadVideoMaterial(event.video);
            } else {
              setCurrentVideo(event.video);
              if (shadowingMode === 'simultaneous') {
                setSelectedSegmentIds(
                  event.video.segments.map((s: TranscriptSegment) => s.id)
                );
              }
            }
            setUrlInput('');
          } else if (event.type === 'error') {
            throw new Error(
              event.error || event.message || 'Failed to generate complete transcript.'
            );
          }
        };

        while (true) {
          const { value, done } = await reader.read();
          if (done) {
            const tail = buffer + decoder.decode();
            if (tail.trim()) {
              await processNdjsonLine(tail);
            }
            break;
          }
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split('\n');
          buffer = lines.pop() || '';
          for (const rawLine of lines) {
            await processNdjsonLine(rawLine);
          }
        }
        if (!completed) {
          // Stream dropped mid-generation: seamlessly switch to polling the background job
          const recoveredVideo = await pollTranscriptJobUntilDone(extractedId);
          const updatedCustom = await saveMaterialToApi(recoveredVideo);
          setCustomVideos(updatedCustom);
          handleLoadVideoMaterial(recoveredVideo);
          setUrlInput('');
        }
      } else {
        if (!contentType.includes('application/json')) {
          throw new Error(
            'The server returned an unexpected response while starting up. Please refresh and try again.'
          );
        }
        const data = await response.json();

        let finalVideo: VideoMaterial | null = null;
        if (data?.status === 'processing') {
          if (typeof data.progress === 'number') {
            setTranscriptProgressPct(Math.max(18, Math.round(data.progress)));
          }
          setTranscriptProgressMsg(formatJobMessage(data));
          finalVideo = await pollTranscriptJobUntilDone(data.videoId || extractedId);
        } else if (data?.status === 'error') {
          throw new Error(
            data.error || data.message || 'Could not generate video transcript.'
          );
        } else if (data?.video) {
          finalVideo = data.video as VideoMaterial;
        }

        if (!finalVideo) {
          throw new Error(data?.error || 'Could not generate video transcript.');
        }

        setTranscriptProgressPct(100);
        const updatedCustom = await saveMaterialToApi(finalVideo);
        setCustomVideos(updatedCustom);
        handleLoadVideoMaterial(finalVideo);
        setUrlInput('');
      }
    } catch (err: any) {
      if (err?.message === '__POLL_CANCELLED__') return;
      setUrlError(err?.message || 'Failed to generate transcript from YouTube video.');
    } finally {
      if (transcriptPollTokenRef.current === pollToken) {
        setIsLoadingTranscript(false);
        setTranscriptProgressMsg(null);
        setTranscriptProgressPct(0);
      }
    }
  };

  async function persistTranscript(video: VideoMaterial): Promise<boolean> {
    try {
      const updated = await saveMaterialToApi(video);
      setCustomVideos(updated);
      setCurrentVideo(video);
      setStorageError(null);
      return true;
    } catch {
      setStorageError('The transcript change could not be saved.');
      return false;
    }
  }

  // Inline Transcript Editing Handlers (persisted to SQLite)
  const handleUpdateSegment = (updatedSegment: TranscriptSegment) => {
    if (!currentVideo) return;
    const newSegments = currentVideo.segments.map((seg) =>
      seg.id === updatedSegment.id ? updatedSegment : seg
    );
    const updatedVideo: VideoMaterial = {
      ...currentVideo,
      segments: newSegments,
      captionNote: 'Transcript edited inline — Furigana and timestamps are synchronized.',
    };
    setCurrentVideo(updatedVideo);
    void updateMaterialSegmentApi(currentVideo.videoId, updatedSegment.id, {
      text: updatedSegment.text,
      tokens: updatedSegment.tokens,
      startTime: updatedSegment.startTime,
      endTime: updatedSegment.endTime,
    });
    void persistTranscript(updatedVideo);
  };

  const handleAddSegmentAfter = (index: number) => {
    if (!currentVideo) return;
    const refSeg = currentVideo.segments[index];
    const startTime = refSeg ? refSeg.endTime : 0;
    const endTime = startTime + 5;
    const newSeg: TranscriptSegment = {
      id: `seg-${currentVideo.videoId}-${Date.now()}`,
      index: index + 1,
      startTime,
      endTime,
      text:
        currentVideo.language === 'ja'
          ? '新しい文をここに入力してください。'
          : 'Enter your new transcript line here.',
      tokens: [],
    };
    const nextSegments = [
      ...currentVideo.segments.slice(0, index + 1),
      newSeg,
      ...currentVideo.segments.slice(index + 1),
    ].map((s, idx) => ({ ...s, index: idx }));

    void persistTranscript({ ...currentVideo, segments: nextSegments });
  };

  const handleDeleteSegment = (segmentId: string) => {
    if (!currentVideo || currentVideo.segments.length <= 1) return;
    const nextSegments = currentVideo.segments
      .filter((s) => s.id !== segmentId)
      .map((s, idx) => ({ ...s, index: idx }));
    const updatedVideo: VideoMaterial = {
      ...currentVideo,
      segments: nextSegments,
    };
    void persistTranscript(updatedVideo);
    setSelectedSegmentIds((prev) => {
      const remaining = prev.filter((id) => id !== segmentId);
      const normalized = resolveContinuousSelection(nextSegments, remaining, 0);
      selectionAnchorIndexRef.current = Math.max(0, normalized.startIndex);
      return normalized.ids;
    });
  };

  const handleSelectSegmentToSeek = (segment: TranscriptSegment) => {
    setActiveSegmentIndex(segment.index);
    setCurrentTime(segment.startTime);
    playerHandleRef.current?.cancelSegmentRange({ pauseVideo: false });
    if (shadowingMode === 'listen_repeat' && selectedSegmentIds.length <= 1) {
      selectionAnchorIndexRef.current = segment.index;
      setSelectedSegmentIds([segment.id]);
    }
    playerHandleRef.current?.seekTo(segment.startTime, true);
    playerHandleRef.current?.play();
  };

  const handlePrevSegment = () => {
    if (!currentVideo) return;
    const nextIdx = Math.max(0, activeSegmentIndex - 1);
    const seg = currentVideo.segments[nextIdx];
    if (seg) handleSelectSegmentToSeek(seg);
  };

  const handleNextSegment = () => {
    if (!currentVideo) return;
    const nextIdx = Math.min(currentVideo.segments.length - 1, activeSegmentIndex + 1);
    const seg = currentVideo.segments[nextIdx];
    if (seg) handleSelectSegmentToSeek(seg);
  };

  const handleToggleLoopSegment = (segment?: TranscriptSegment) => {
    if (!currentVideo) return;
    const target = segment || currentVideo.segments[activeSegmentIndex];
    if (!target) return;
    if (loopSegment && loopSegment.id === target.id) {
      setLoopSegment(null);
    } else {
      setLoopSegment({
        id: target.id,
        startTime: target.startTime,
        endTime: target.endTime,
      });
      playerHandleRef.current?.seekTo(target.startTime, true);
      playerHandleRef.current?.play();
    }
  };

  const handleToggleSegmentSelection = (
    segmentId: string,
    options?: { shiftKey?: boolean }
  ) => {
    if (!currentVideo) return;
    const result = applyContinuousSegmentSelection(
      currentVideo.segments,
      selectedSegmentIds,
      segmentId,
      selectionAnchorIndexRef.current,
      Boolean(options?.shiftKey)
    );
    selectionAnchorIndexRef.current = result.anchorIndex;
    setSelectedSegmentIds(result.ids);
  };

  const handleSelectActiveOnly = () => {
    if (!currentVideo) return;
    const currentSeg =
      currentVideo.segments[activeSegmentIndex] || currentVideo.segments[0];
    if (currentSeg) {
      selectionAnchorIndexRef.current = currentSeg.index;
      setSelectedSegmentIds([currentSeg.id]);
    }
  };

  const handleSelectAllSegments = () => {
    if (!currentVideo) return;
    if (selectedSegmentIds.length === currentVideo.segments.length) {
      const currentSeg =
        currentVideo.segments[activeSegmentIndex] || currentVideo.segments[0];
      if (currentSeg) {
        selectionAnchorIndexRef.current = currentSeg.index;
        setSelectedSegmentIds([currentSeg.id]);
      }
    } else {
      selectionAnchorIndexRef.current = 0;
      setSelectedSegmentIds(currentVideo.segments.map((s) => s.id));
      if (shadowingMode === 'simultaneous') {
        setActiveSegmentIndex(0);
        setCurrentTime(0);
        playerHandleRef.current?.pause();
        playerHandleRef.current?.seekTo(0, true);
      }
    }
  };

  const handleStartShadowingSegment = (segment: TranscriptSegment) => {
    setActiveSegmentIndex(segment.index);
    selectionAnchorIndexRef.current = segment.index;
    setSelectedSegmentIds([segment.id]);
    setShadowingMode('listen_repeat');
    setLoopSegment(null);
    if (triggerStartListenRepeatRef.current) {
      triggerStartListenRepeatRef.current([segment]);
    } else {
      playerHandleRef.current?.seekTo(segment.startTime, true);
      playerHandleRef.current?.play();
    }
  };

  // Dictionary Lookup with C05 request identity + AbortController & C11 degraded check
  const handleWordClick = async (
    word: string,
    sentence: string,
    segment: TranscriptSegment,
    anchorRect: { x: number; y: number },
    _token?: WordToken
  ) => {
    if (!currentVideo) return;
    const cleanWord =
      word.replace(/[.,!?;:"'()「」『』、。！？—-]+/g, '').trim() || word.trim();
    if (!cleanWord) return;

    const reqId = ++dictRequestSeq.current;
    dictAbortRef.current?.abort();
    const controller = new AbortController();
    dictAbortRef.current = controller;

    setSelectedWord(cleanWord);
    setSelectedWordSentence(sentence);
    setSelectedWordTimestamp(segment.startTime);
    setDictAnchorRect(anchorRect);
    setDictError(null);

    const cacheKey = `${locale}:${currentVideo.language}:${cleanWord}:${sentence.trim()}`;
    const cached = getCachedDictionaryLookup(cacheKey);
    if (cached) {
      setIsLoadingDict(false);
      setDictionaryResult(cached);
      return;
    }

    setDictionaryResult(null);
    setIsLoadingDict(true);

    try {
      const response = await fetch('/api/dictionary/lookup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          word: cleanWord,
          sentence,
          language: currentVideo.language,
          uiLocale: locale,
        }),
        signal: controller.signal,
      });
      const data = (await response.json()) as DictionaryLookupResult & { error?: string; detail?: string };
      if (reqId !== dictRequestSeq.current) return;
      if (!response.ok) {
        throw new Error(data.detail || data.error || 'Could not look up word.');
      }
      setDictionaryResult({ ...data, uiLocale: data.uiLocale || locale });
      if (!isDegradedDictionaryEntry(data)) {
        setCachedDictionaryLookup(cacheKey, { ...data, uiLocale: data.uiLocale || locale });
      }
    } catch (err: any) {
      if (err?.name === 'AbortError' || reqId !== dictRequestSeq.current) return;
      setDictError(err?.message || 'Dictionary lookup failed.');
    } finally {
      if (reqId === dictRequestSeq.current) {
        setIsLoadingDict(false);
      }
    }
  };

  // Automatically re-fetch an open Live Dictionary entry when the user switches UI language
  useEffect(() => {
    if (!selectedWord || !currentVideo || isLoadingDict || !dictionaryResult) return;
    if ((dictionaryResult.uiLocale || 'en') === locale) return;
    const reqId = ++dictRequestSeq.current;
    dictAbortRef.current?.abort();
    const controller = new AbortController();
    dictAbortRef.current = controller;

    const cacheKey = `${locale}:${currentVideo.language}:${selectedWord}:${selectedWordSentence.trim()}`;
    const cached = getCachedDictionaryLookup(cacheKey);
    if (cached) {
      setDictionaryResult(cached);
      return;
    }

    setIsLoadingDict(true);
    setDictError(null);
    void (async () => {
      try {
        const response = await fetch('/api/dictionary/lookup', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            word: selectedWord,
            sentence: selectedWordSentence,
            language: currentVideo.language,
            uiLocale: locale,
          }),
          signal: controller.signal,
        });
        const data = (await response.json()) as DictionaryLookupResult & { error?: string; detail?: string };
        if (reqId !== dictRequestSeq.current) return;
        if (!response.ok) {
          throw new Error(data.detail || data.error || 'Could not look up word.');
        }
        const localized = { ...data, uiLocale: data.uiLocale || locale };
        setDictionaryResult(localized);
        if (!isDegradedDictionaryEntry(localized)) {
          setCachedDictionaryLookup(cacheKey, localized);
        }
      } catch (err: any) {
        if (err?.name === 'AbortError' || reqId !== dictRequestSeq.current) return;
        setDictError(err?.message || 'Dictionary lookup failed.');
      } finally {
        if (reqId === dictRequestSeq.current) {
          setIsLoadingDict(false);
        }
      }
    })();
  }, [locale]);

  const handleCloseDictionary = () => {
    dictRequestSeq.current += 1;
    dictAbortRef.current?.abort();
    setSelectedWord(null);
    setDictionaryResult(null);
    setIsLoadingDict(false);
    setDictError(null);
  };

  const handleAdvanceToNextSegment = (): TranscriptSegment | null => {
    if (!currentVideo || currentVideo.segments.length === 0) return null;
    const nextIndex = activeSegmentIndex + 1;
    if (nextIndex < currentVideo.segments.length) {
      setActiveSegmentIndex(nextIndex);
      return currentVideo.segments[nextIndex];
    }
    return null;
  };

  const handleAdvanceToSegmentIndex = (
    targetIndex: number,
    selectSingle = false
  ): TranscriptSegment | null => {
    if (!currentVideo || currentVideo.segments.length === 0) return null;
    const clampedIndex = Math.max(0, Math.min(targetIndex, currentVideo.segments.length - 1));
    const seg = currentVideo.segments[clampedIndex];
    setActiveSegmentIndex(clampedIndex);
    if (selectSingle && seg) {
      selectionAnchorIndexRef.current = clampedIndex;
      setSelectedSegmentIds([seg.id]);
    }
    return seg;
  };

  const handleSaveVocabularyWord = async (entry: DictionaryLookupResult) => {
    if (!currentVideo) return;
    const newItem: SavedVocabularyItem = {
      id: `vocab-${Date.now()}`,
      word: entry.word,
      lemma: entry.lemma || entry.word,
      language: currentVideo.language,
      reading: entry.reading,
      romaji: entry.romaji,
      ipa: entry.ipa,
      pitchAccent: entry.pitchAccent,
      partOfSpeech: entry.partOfSpeech,
      contextualMeaning: entry.contextualMeaning,
      dictionaryDefinitions: entry.dictionaryDefinitions || [],
      sourceSentence: selectedWordSentence,
      videoId: currentVideo.videoId,
      videoTitle: currentVideo.title,
      timestampSec: selectedWordTimestamp,
      createdAt: new Date().toISOString(),
    };
    try {
      const updated = await saveVocabularyItemApi(newItem);
      setSavedVocabulary(updated);
      setStorageError(null);
    } catch {
      setStorageError('The word could not be saved.');
    }
  };

  const runBackgroundCoaching = async (baseReport: ShadowingAssessmentReport) => {
    const reqId = ++coachingReqSeqRef.current;
    coachingAbortRef.current?.abort();
    const controller = new AbortController();
    coachingAbortRef.current = controller;

    setLatestReport((prev) =>
      prev && prev.id === baseReport.id
        ? { ...prev, coachingStatus: 'loading', coachingError: undefined }
        : prev
    );

    try {
      // Strip inline audioDataUrl so the Phase 2 JSON body stays tiny & fast
      const { audioDataUrl: _omitAudio, ...reportPayload } = baseReport;
      const res = await fetch('/api/shadowing/coach', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          recordingId: baseReport.recordingId,
          language: baseReport.language,
          uiLocale: locale,
          mode: baseReport.mode,
          durationSec: baseReport.metrics?.durationSec ?? 0,
          report: reportPayload,
        }),
        signal: controller.signal,
      });

      if (reqId !== coachingReqSeqRef.current) return;

      const contentType = res.headers.get('content-type') || '';
      if (!contentType.includes('application/json')) {
        const rawText = await res.text().catch(() => '');
        const titleMatch = rawText.match(/<title[^>]*>([^<]+)<\/title>/i);
        const pageTitle = titleMatch ? titleMatch[1].trim() : '';
        const sessionExpiredMsg = [
          'Preview session expired during AI coaching. Refresh the page or click Retry AI Coaching.',
          'AIコーチング中にプレビューセッションが期限切れになりました。ページを再読み込みするか、再試行をクリックしてください。',
          'AI 指導分析期間預覽工作階段已過期，請重新整理頁面或點擊「重試 AI 指導」。',
          'AI 指导分析期间预览会话已过期，请刷新页面或点击“重试 AI 指导”。',
        ][localeIndex];
        const proxyTimeoutMsg = [
          'AI coaching proxy timed out. Click Retry AI Coaching to try again.',
          'AIコーチングの通信がタイムアウトしました。「AI指導を再試行」をクリックしてください。',
          'AI 指導連線逾時，請點擊「重試 AI 指導」再試一次。',
          'AI 指导连接超时，请点击“重试 AI 指导”再试一次。',
        ][localeIndex];
        const friendlyMsg =
          res.redirected || /cookie check|sign in|auth/i.test(pageTitle)
            ? sessionExpiredMsg
            : proxyTimeoutMsg;
        setLatestReport((prev) =>
          prev && prev.id === baseReport.id
            ? { ...prev, coachingStatus: 'failed', coachingError: friendlyMsg }
            : prev
        );
        return;
      }

      const data = await res.json();
      if (reqId !== coachingReqSeqRef.current) return;

      if (!res.ok) {
        const errMsg =
          typeof data?.detail === 'string'
            ? data.detail
            : data?.error || `AI coaching failed (HTTP ${res.status}).`;
        setLatestReport((prev) =>
          prev && prev.id === baseReport.id
            ? { ...prev, coachingStatus: 'failed', coachingError: errMsg }
            : prev
        );
        return;
      }

      const enrichedReport: ShadowingAssessmentReport = {
        ...baseReport,
        uiLocale: data.uiLocale || locale,
        coachingStatus:
          data.coachingStatus === 'failed' ? 'failed' : 'complete',
        coachingTier:
          data.coachingTier === 'native_audio' || data.coachingTier === 'telemetry'
            ? data.coachingTier
            : baseReport.coachingTier,
        coachingSource:
          typeof data.coachingSource === 'string'
            ? data.coachingSource
            : baseReport.coachingSource,
        coachingError:
          typeof data.coachingError === 'string' && data.coachingError.trim()
            ? data.coachingError
            : undefined,
        analysisMethod:
          typeof data.analysisMethod === 'string'
            ? data.analysisMethod
            : baseReport.analysisMethod,
        audioCoaching: data.audioCoaching || baseReport.audioCoaching,
        phoneme_issues: Array.isArray(data.phoneme_issues)
          ? data.phoneme_issues
          : baseReport.phoneme_issues,
        rhythm_and_intonation_notes: Array.isArray(data.rhythm_and_intonation_notes)
          ? data.rhythm_and_intonation_notes
          : baseReport.rhythm_and_intonation_notes,
        top_2_actionable_drills: Array.isArray(data.top_2_actionable_drills)
          ? data.top_2_actionable_drills
          : baseReport.top_2_actionable_drills,
        encouragement:
          typeof data.encouragement === 'string'
            ? data.encouragement
            : baseReport.encouragement,
        pronunciationFeedback: Array.isArray(data.pronunciationFeedback)
          ? data.pronunciationFeedback
          : baseReport.pronunciationFeedback,
        improvementSuggestions: Array.isArray(data.improvementSuggestions)
          ? data.improvementSuggestions
          : baseReport.improvementSuggestions,
        scoreExplanation:
          typeof data.scoreExplanation === 'string'
            ? data.scoreExplanation
            : baseReport.scoreExplanation,
      };

      setLatestReport((prev) =>
        prev && prev.id === baseReport.id ? enrichedReport : prev
      );

      if (!enrichedReport.isDemo) {
        const updatedHistory = await savePracticeReportApi(enrichedReport);
        if (reqId === coachingReqSeqRef.current) {
          setPracticeHistory(updatedHistory);
        }
      }
    } catch (err: any) {
      if (err?.name === 'AbortError' || reqId !== coachingReqSeqRef.current) return;
      setLatestReport((prev) =>
        prev && prev.id === baseReport.id
          ? {
              ...prev,
              coachingStatus: 'failed',
              coachingError:
                err?.message || 'AI coaching request failed. Deterministic feedback is shown below.',
            }
          : prev
      );
    }
  };

  const handleReportGenerated = async (report: ShadowingAssessmentReport) => {
    coachingReqSeqRef.current += 1;
    coachingAbortRef.current?.abort();

    setLatestReport(report);
    setActiveDiffMap({ latest: report.wordDiff });
    setActiveDiffSegmentIds(report.segmentIds);

    // R08: Demo takes never pollute real SQLite progress averages
    if (!report.isDemo) {
      const updatedHistory = await savePracticeReportApi(report);
      setPracticeHistory(updatedHistory);
    }

    setTimeout(() => {
      reportSectionRef.current?.scrollIntoView({
        behavior: 'smooth',
        block: 'start',
      });
    }, 120);

    // Phase 2: Non-blocking tiered Gemini coaching (<= 5 min: native audio; > 5 min: fast Flash Lite telemetry)
    if (!report.isDemo && report.coachingStatus === 'pending') {
      void runBackgroundCoaching(report);
    }
  };

  const handleToggleSetting = async (patch: Record<string, boolean | string>) => {
    setIsUpdatingSettings(true);
    setSettingsError(null);
    try {
      const res = await fetch('/api/system/settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(
          typeof data?.detail === 'string'
            ? data.detail
            : data?.error || 'Failed to update settings.'
        );
      }
      setSystemStatus(data as SystemStatus);
    } catch (err: any) {
      setSettingsError(err?.message || 'Could not update system settings.');
    } finally {
      setIsUpdatingSettings(false);
    }
  };

  const originHost =
    systemStatus?.tailscale?.running && systemStatus?.tailscale?.ip
      ? `http://${systemStatus.tailscale.ip}:3000`
      : typeof window !== 'undefined'
      ? window.location.origin
      : 'http://127.0.0.1:3000';

  const mcpHttpUrl = systemStatus?.mcp?.httpEndpoint || `${originHost}/mcp`;
  const mcpStdioCmd = systemStatus?.mcp?.stdioCommand || './scripts/start_mcp.sh';

  const snippetMap: Record<SnippetClient, string> = {
    claude: `# Claude Code — add EchoLearning local MCP server\nclaude mcp add echolearning --transport http ${mcpHttpUrl}\n# Or stdio locally:\nclaude mcp add echolearning -- ${mcpStdioCmd}`,
    codex: `# OpenAI Codex CLI (~/.codex/config.toml)\n[mcp_servers.echolearning]\nurl = "${mcpHttpUrl}"\n# Or local stdio:\n# command = "${mcpStdioCmd}"`,
    antigravity: `{\n  "mcpServers": {\n    "echolearning": {\n      "serverUrl": "${mcpHttpUrl}"\n    }\n  }\n}`,
    bots: `# Personal AI Bots (Grok Bot / Muse Bot) — Streamable HTTP MCP or REST\n# MCP Endpoint: ${mcpHttpUrl}\ncurl -X POST ${originHost}/api/transcript/fetch \\\n  -H "Content-Type: application/json" \\\n  -d '{"urlOrId": "https://youtu.be/VIDEO_ID", "preferredLanguage": "ja", "stream": false}'`,
  };

  const handleCopySnippet = async () => {
    try {
      await navigator.clipboard.writeText(snippetMap[activeSnippetTab]);
      setCopiedSnippet(true);
      setTimeout(() => setCopiedSnippet(false), 1800);
    } catch {
      // Ignore clipboard failure
    }
  };

  const activeSegment = currentVideo
    ? currentVideo.segments[activeSegmentIndex] || currentVideo.segments[0]
    : null;

  const targetPracticeSegments = currentVideo
    ? resolveContinuousSelection(
        currentVideo.segments,
        selectedSegmentIds,
        activeSegmentIndex
      ).segments
    : [];

  const isCurrentWordSaved = Boolean(
    currentVideo &&
      dictionaryResult &&
      savedVocabulary.some(
        (v) =>
          v.word.toLowerCase() === dictionaryResult.word.toLowerCase() &&
          v.language === currentVideo.language
      )
  );

  const geminiConfigured = systemStatus?.geminiConfigured;

  return (
    <div className="echo-app">
      <a
        className="skip-link"
        href="#main-content"
        onClick={(event) => {
          event.preventDefault();
          document.getElementById('main-content')?.focus();
        }}
      >
        Skip to content
      </a>

      <header className="echo-header">
        <a href="#home" className="echo-brand">
          <img src={logoImg} alt="" className="w-8 h-8 shrink-0 object-contain" />
          <span className="truncate">EchoLearning</span>
        </a>

        <nav aria-label="Main navigation">
          {Object.entries(navigation).map(([tab, labels]) => (
            <a
              key={tab}
              href={`#${tab}`}
              aria-current={activeTab === tab ? 'page' : undefined}
            >
              {labels[localeIndex]}
            </a>
          ))}
        </nav>

        <div className="echo-header-actions">
          <select
            aria-label="Interface language"
            value={locale}
            onChange={(event) => {
              const next = locales.find((v) => v === event.target.value) ?? 'en';
              setLocale(next);
            }}
          >
            {locales.map((value, index) => (
              <option key={value} value={value} lang={value}>
                {localeLabels[index]}
              </option>
            ))}
          </select>

          <button
            type="button"
            onClick={() => {
              void loadSystemStatus();
              setShowGeminiStatus(true);
            }}
            aria-label="Gemini Cloud API status"
            className={`px-3.5 py-1.5 rounded-full border transition-all cursor-pointer whitespace-nowrap flex items-center gap-1.5 ${
              geminiConfigured === false
                ? 'bg-[#b20055]/25 border-[#ffb1c4]/45 text-[#ffb1c4] hover:bg-[#b20055]/35'
                : 'bg-[#282933] border-[#3b494c] text-[#e1e1ef] hover:border-[#00e5ff]/60 hover:bg-[#32343f]'
            }`}
          >
            <Sparkles
              aria-hidden="true"
              className={`w-4 h-4 ${
                geminiConfigured === false ? 'text-[#ffb1c4]' : 'text-[#00e5ff]'
              }`}
            />
            <span className="status-label font-semibold text-xs">
              {geminiConfigured === false
                ? 'API Key Needed'
                : uiCopy.geminiStatusBtn[localeIndex]}
            </span>
          </button>
        </div>
      </header>

      {showGeminiStatus && (
        <dialog
          ref={(node) => {
            if (node && !node.open) node.showModal();
          }}
          aria-labelledby="gemini-status-title"
          onCancel={() => setShowGeminiStatus(false)}
        >
          <h2 id="gemini-status-title" className="text-lg font-bold font-display flex items-center gap-2 text-[#e1e1ef]">
            <span className="w-8 h-8 rounded-xl bg-[#00e5ff]/15 border border-[#00e5ff]/40 flex items-center justify-center shrink-0">
              <Sparkles className="w-4 h-4 text-[#00e5ff]" />
            </span>
            <span>{uiCopy.geminiStatusTitle[localeIndex]}</span>
          </h2>
          <div className="space-y-3 mt-3 text-xs sm:text-sm">
            <div className="p-3.5 rounded-xl bg-[#0c0e17] border border-[#3b494c] space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[#bac9cc]">Server API Key Status</span>
                <span
                  className={`px-2.5 py-0.5 rounded-full text-[11px] font-semibold border ${
                    geminiConfigured
                      ? 'bg-[#92e700]/15 text-[#c2ff77] border-[#92e700]/40'
                      : 'bg-[#b20055]/25 text-[#ffb1c4] border-[#ffb1c4]/40'
                  }`}
                >
                  {geminiConfigured
                    ? 'Configured (Server Environment)'
                    : 'Not Configured'}
                </span>
              </div>
              <p className="text-xs text-[#bac9cc] leading-relaxed">
                For security, API keys are loaded strictly server-side from{' '}
                <code className="text-[#c3f5ff]">GEMINI_API_KEY</code> (or <code className="text-[#c3f5ff]">GOOGLE_API_KEY</code>) via Google AI Studio{' '}
                <strong className="text-[#e1e1ef]">Settings &gt; Secrets</strong> or your local <code className="text-[#c3f5ff]">.env</code> file, and are never entered in or exposed to the browser.
              </p>
            </div>

            <div className="p-3.5 rounded-xl bg-[#0c0e17] border border-[#3b494c] space-y-1.5 font-mono-tabular text-xs">
              <div className="text-[#00e5ff] font-sans font-semibold text-[11px] uppercase tracking-wider mb-1">
                Active Gemini Cloud Model Routing
              </div>
              <div className="text-[#bac9cc] flex items-center justify-between gap-2">
                <span>YouTube &amp; Audio Coaching</span>
                <strong className="text-[#e1e1ef]">
                  {systemStatus?.models?.youtube || 'gemini-4-hydrogen'}
                </strong>
              </div>
              <div className="text-[#bac9cc] flex items-center justify-between gap-2">
                <span>Live Voice Recognition</span>
                <strong className="text-[#e1e1ef]">
                  {systemStatus?.models?.liveAsr || 'gemini-3.5-transcribe-live'}
                </strong>
              </div>
              <div className="text-[#bac9cc] flex items-center justify-between gap-2">
                <span>Dictionary &amp; Furigana</span>
                <strong className="text-[#e1e1ef]">
                  {systemStatus?.models?.dictionary || 'gemini-3.1-flash-lite'}
                </strong>
              </div>
            </div>
          </div>
          <div className="flex flex-wrap justify-end gap-2 mt-5">
            <button
              type="button"
              onClick={() => void loadSystemStatus()}
              className="px-4 py-2 text-xs bg-[#282933] hover:bg-[#373943] text-[#e1e1ef] border border-[#3b494c] rounded-full cursor-pointer flex items-center gap-1.5"
            >
              <RefreshCw className="w-3.5 h-3.5 text-[#00e5ff]" />
              <span>Refresh</span>
            </button>
            <button
              autoFocus
              type="button"
              onClick={() => setShowGeminiStatus(false)}
              className="echo-primary text-xs cursor-pointer"
            >
              {uiCopy.close[localeIndex]}
            </button>
          </div>
        </dialog>
      )}

      {/* Non-blocking Floating Dictionary Window (S04) */}
      <DictionaryPopover
        lookupResult={dictionaryResult}
        isLoading={isLoadingDict}
        error={dictError}
        selectedWord={selectedWord}
        anchorRect={dictAnchorRect}
        isSaved={isCurrentWordSaved}
        locale={locale}
        onClose={handleCloseDictionary}
        onSaveWord={handleSaveVocabularyWord}
      />

      <main className="echo-main" id="main-content" tabIndex={-1}>
        {storageError && (
          <p className="echo-error mb-3 px-4 py-2.5 rounded-xl bg-[#93000a]/30 border border-[#ffb4ab]/35" role="alert">
            {storageError}
          </p>
        )}

        {/* HOME PAGE */}
        {(activeTab === 'home' || (activeTab === 'studio' && !currentVideo && !latestReport)) && (
          <div className="space-y-10">
            <section className="echo-home">
              <h1>{uiCopy.homeTitle[localeIndex]}</h1>
              <p>{uiCopy.homeDesc[localeIndex]}</p>

              <form className="echo-panel echo-import stitch-glow-cyan" onSubmit={handleUrlSubmit}>
                <div className="space-y-1.5">
                  <label htmlFor="video-url">{uiCopy.urlLabel[localeIndex]}</label>
                  <div className="relative flex items-center">
                    <Link2 className="w-4 h-4 text-[#00e5ff] absolute left-3.5 pointer-events-none" />
                    <input
                      id="video-url"
                      value={urlInput}
                      onChange={(event) => setUrlInput(event.target.value)}
                      placeholder="https://youtu.be/..."
                      required
                      disabled={isLoadingTranscript}
                      className="pl-10 pr-10 py-3 text-sm bg-[#0c0e17] border border-[#3b494c] rounded-xl text-[#e1e1ef] placeholder:text-[#849396]"
                    />
                    {urlInput && !isLoadingTranscript && (
                      <button
                        type="button"
                        onClick={() => setUrlInput('')}
                        aria-label="Clear URL"
                        className="absolute right-2.5 p-1.5 rounded-full text-[#bac9cc] hover:text-[#e1e1ef] hover:bg-[#282933] cursor-pointer"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                </div>

                <div className="echo-choice grid grid-cols-1 sm:grid-cols-2" role="group" aria-label="Content language">
                  {(['ja', 'en'] as const).map((language) => (
                    <button
                      key={language}
                      type="button"
                      aria-pressed={preferredFetchLang === language}
                      disabled={isLoadingTranscript}
                      onClick={() => setPreferredFetchLang(language)}
                      className="cursor-pointer text-xs sm:text-sm flex items-center justify-center gap-2 py-2.5"
                    >
                      <span>{language === 'ja' ? '日本語コンテンツ' : 'English Content'}</span>
                    </button>
                  ))}
                </div>

                {/* Gemini YouTube Analysis Depth (thinking_level) */}
                <div className="flex flex-wrap items-center gap-2.5 pt-0.5">
                  <label htmlFor="thinking-level-select" className="shrink-0">
                    {uiCopy.thinkingLabel[localeIndex]}
                  </label>
                  <div className="flex-1 min-w-[200px] flex items-center gap-2">
                    <select
                      id="thinking-level-select"
                      value={youtubeThinkingLevel}
                      disabled={isLoadingTranscript}
                      onChange={(e) =>
                        void handleThinkingLevelChange(
                          e.target.value === 'high' ? 'high' : 'medium'
                        )
                      }
                      className="text-xs sm:text-sm"
                    >
                      <option value="medium">
                        Standard (gemini-4-hydrogen · Medium Thinking)
                      </option>
                      <option value="high">
                        Deep Japanese / Complex Audio (gemini-4-hydrogen · High Thinking)
                      </option>
                    </select>
                  </div>
                </div>
                {geminiConfigured === false && (
                  <p role="status" className="echo-error px-3 py-2 rounded-xl bg-[#93000a]/25 border border-[#ffb4ab]/35">
                    Server GEMINI_API_KEY is not configured. Add GEMINI_API_KEY under Google AI Studio Settings &gt; Secrets (or .env locally) before importing new videos.
                  </p>
                )}

                {isLoadingTranscript && (
                  <div className="space-y-2.5 pt-1">
                    <div role="status" className="echo-progress justify-between">
                      <span className="flex items-center gap-2 min-w-0">
                        <Loader2 className="size-4 animate-spin text-[#00e5ff] shrink-0" />
                        <span className="truncate">{transcriptProgressMsg}</span>
                      </span>
                      <span className="font-mono-tabular font-semibold text-[#00e5ff] shrink-0">
                        {transcriptProgressPct}%
                      </span>
                    </div>
                    <div className="w-full h-2 bg-[#0c0e17] border border-[#3b494c]/70 rounded-full overflow-hidden">
                      <div
                        className="h-full bg-gradient-to-r from-[#00e5ff] to-[#c2ff77] rounded-full transition-all duration-300"
                        style={{ width: `${Math.max(8, transcriptProgressPct)}%` }}
                      />
                    </div>
                  </div>
                )}

                {urlError && (
                  <p role="alert" className="echo-error px-3 py-2 rounded-xl bg-[#93000a]/25 border border-[#ffb4ab]/35">
                    {urlError}
                  </p>
                )}

                <button
                  className="echo-primary cursor-pointer text-sm py-3 font-bold tracking-tight flex items-center justify-center gap-2"
                  type="submit"
                  disabled={isLoadingTranscript}
                >
                  <Sparkles className="w-4 h-4" />
                  <span>{uiCopy.generateBtn[localeIndex]}</span>
                </button>
              </form>
            </section>

            {/* Saved Shadowing Materials Library (Generate Now, Practice Later) */}
            {customVideos.length > 0 && (
              <section className="max-w-3xl mx-auto space-y-4">
                <div className="flex items-center justify-between gap-2 px-0.5">
                  <h2 className="text-base font-bold font-display text-[#e1e1ef] flex items-center gap-2">
                    <FolderOpen className="w-4 h-4 text-[#00e5ff]" />
                    <span>{uiCopy.savedTitle[localeIndex]}</span>
                  </h2>
                  <button
                    type="button"
                    onClick={async () => setCustomVideos(await fetchMaterialsFromApi())}
                    className="px-3 py-1 rounded-full bg-[#191b25] border border-[#3b494c] hover:border-[#00e5ff]/60 text-xs text-[#bac9cc] hover:text-[#e1e1ef] flex items-center gap-1.5 transition-colors cursor-pointer"
                  >
                    <RefreshCw className="w-3 h-3 text-[#00e5ff]" />
                    <span>Refresh</span>
                  </button>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                  {customVideos.map((video) => (
                    <div
                      key={video.videoId}
                      className="bg-[#191b25] border border-[#3b494c] hover:border-[#00e5ff]/60 hover:bg-[#1d1f29] rounded-2xl p-4 flex items-start justify-between gap-3 transition-all group"
                    >
                      <button
                        type="button"
                        disabled={isLoadingTranscript}
                        onClick={() => handleOpenSavedMaterial(video)}
                        className="text-left min-w-0 flex-1 space-y-2 cursor-pointer"
                      >
                        <div className="text-xs text-[#bac9cc] flex items-center gap-2">
                          <span
                            className={`px-2 py-0.5 rounded-full text-[11px] font-bold uppercase tracking-wide border ${
                              video.language === 'ja'
                                ? 'bg-[#92e700]/15 text-[#c2ff77] border-[#92e700]/40'
                                : 'bg-[#00e5ff]/15 text-[#c3f5ff] border-[#00e5ff]/40'
                            }`}
                          >
                            {video.language === 'ja' ? 'JA 日本語' : 'EN'}
                          </span>
                          <span className="font-mono-tabular text-[11px] text-[#bac9cc]">
                            {video.segments?.length || 0} lines
                          </span>
                        </div>
                        <div className="text-sm font-bold font-display text-[#e1e1ef] group-hover:text-[#c3f5ff] transition-colors line-clamp-2 break-words">
                          {video.title}
                        </div>
                        <div className="text-xs text-[#bac9cc] truncate">
                          {video.channel}
                        </div>
                      </button>

                      <button
                        type="button"
                        aria-label={`Delete saved material ${video.title}`}
                        onClick={async () =>
                          setCustomVideos(await deleteMaterialFromApi(video.videoId))
                        }
                        className="p-2 text-[#bac9cc] hover:text-[#ffb4ab] hover:bg-[#93000a]/30 rounded-full transition-colors cursor-pointer shrink-0"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  ))}
                </div>
              </section>
            )}
          </div>
        )}

        {/* STUDIO REPORT FALLBACK WHEN MATERIAL DELETED */}
        {activeTab === 'studio' && !currentVideo && latestReport && (
          <section ref={reportSectionRef} className="space-y-3">
            <p role="status" className="echo-progress">
              The original material is unavailable. You can still review this report.
            </p>
            <PerformanceReport report={latestReport} locale={locale} />
          </section>
        )}

        {/* PRACTICE STUDIO */}
        {activeTab === 'studio' && currentVideo && (
          <div className="space-y-4">
            {/* Video Metadata Header Card */}
            <div className="bg-[#1d1f29] border border-[#3b494c] rounded-2xl px-4 sm:px-5 py-3.5 flex flex-wrap items-center justify-between gap-3">
              <div className="min-w-0 flex-1 space-y-1.5">
                <h1 className="echo-video-title text-[#e1e1ef] break-words mb-0">
                  {currentVideo.title}
                </h1>
                <div className="flex flex-wrap items-center gap-2 text-xs text-[#bac9cc]">
                  <span className="font-medium text-[#e1e1ef]">{currentVideo.channel}</span>
                  <span aria-hidden="true" className="text-[#3b494c]">·</span>
                  <span
                    className={`px-2 py-0.5 rounded-full text-[11px] font-semibold border ${
                      currentVideo.language === 'ja'
                        ? 'bg-[#92e700]/15 text-[#c2ff77] border-[#92e700]/35'
                        : 'bg-[#00e5ff]/15 text-[#c3f5ff] border-[#00e5ff]/35'
                    }`}
                  >
                    {currentVideo.language === 'ja' ? 'Japanese (日本語)' : 'English (EN)'}
                  </span>
                  {currentVideo.level && (
                    <span className="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-[#282933] text-[#e1e1ef] border border-[#3b494c]">
                      {currentVideo.level}
                    </span>
                  )}
                  <span className="font-mono-tabular text-[11px] text-[#bac9cc]">
                    {currentVideo.segments.length} segments
                  </span>
                </div>
              </div>
            </div>

            <div className="echo-studio">
              {/* LEFT COLUMN: Synchronized Interactive Transcript Reader */}
              <div className="echo-reader">
                <TranscriptReader
                  language={currentVideo.language}
                  locale={locale}
                  segments={currentVideo.segments}
                  activeSegmentIndex={activeSegmentIndex}
                  selectedSegmentIds={selectedSegmentIds}
                  loopSegmentId={loopSegment?.id || null}
                  showFurigana={showFurigana}
                  autoScroll={autoScroll}
                  activeDiffMap={activeDiffMap}
                  activeDiffSegmentIds={activeDiffSegmentIds}
                  disabledControls={isShadowingBusy}
                  onSelectSegmentToSeek={handleSelectSegmentToSeek}
                  onToggleSegmentSelection={handleToggleSegmentSelection}
                  onSelectAllSegments={handleSelectAllSegments}
                  onResetToActiveSegment={handleSelectActiveOnly}
                  onToggleLoopSegment={handleToggleLoopSegment}
                  onStartShadowingSegment={handleStartShadowingSegment}
                  onWordClick={handleWordClick}
                  onToggleFurigana={() => setShowFurigana((v) => !v)}
                  onToggleAutoScroll={() => setAutoScroll((v) => !v)}
                  onUpdateSegment={handleUpdateSegment}
                  onAddSegmentAfter={handleAddSegmentAfter}
                  onDeleteSegment={handleDeleteSegment}
                />
              </div>

              {/* RIGHT COLUMN: Video Player + AI Shadowing Practice */}
              <div className="echo-media space-y-3">
                <YouTubePlayer
                  key={`player-${currentVideo.videoId}`}
                  videoId={currentVideo.videoId}
                  currentTime={currentTime}
                  isPlaying={isPlaying}
                  playbackRate={playbackRate}
                  loopSegment={loopSegment}
                  activeSegmentStartTime={activeSegment?.startTime}
                  onTimeUpdate={setCurrentTime}
                  onPlayStateChange={setIsPlaying}
                  onPlaybackRateChange={setPlaybackRate}
                  onToggleLoopSegment={() => handleToggleLoopSegment()}
                  onPrevSegment={handlePrevSegment}
                  onNextSegment={handleNextSegment}
                  onVideoEnded={() => setVideoEndedCount((c) => c + 1)}
                  playerRefOut={playerHandleRef}
                />

                {activeSegment && (
                  <ShadowingStudio
                    key={`studio-${currentVideo.videoId}`}
                    videoId={currentVideo.videoId}
                    videoTitle={currentVideo.title}
                    channel={currentVideo.channel}
                    language={currentVideo.language}
                    uiLocale={locale}
                    mode={shadowingMode}
                    showFurigana={showFurigana}
                    allSegments={currentVideo.segments}
                    targetSegments={targetPracticeSegments}
                    activeSegment={activeSegment}
                    isEvaluating={isShadowingBusy}
                    playerHandleRef={playerHandleRef}
                    onModeChange={handleModeChange}
                    onClearLoopSegment={() => setLoopSegment(null)}
                    onReportGenerated={handleReportGenerated}
                    onPreviewStateChange={setS05PreviewState}
                    onBusyStateChange={setIsShadowingBusy}
                    onEvaluationError={setEvaluationError}
                    videoEndedCount={videoEndedCount}
                    latestReport={latestReport}
                    onAdvanceToNextSegment={handleAdvanceToNextSegment}
                    onAdvanceToSegmentIndex={handleAdvanceToSegmentIndex}
                    triggerAnalyzeRef={triggerAnalyzeRef}
                    triggerRecordAgainRef={triggerRecordAgainRef}
                    triggerStartListenRepeatRef={triggerStartListenRepeatRef}
                  />
                )}

                {evaluationError && (
                  <div
                    role="alert"
                    className="p-3.5 bg-[#93000a]/30 border border-[#ffb4ab]/40 rounded-xl text-xs text-[#ffb4ab]"
                  >
                    {evaluationError}
                  </div>
                )}
              </div>
            </div>

            {/* FULL-WIDTH S05: Post-Recording Live Gemini Speech Preview */}
            <RecognizedSpeechPreview
              state={s05PreviewState}
              onAnalyzeResult={() => triggerAnalyzeRef.current?.()}
              onRecordAgain={() => triggerRecordAgainRef.current?.()}
            />

            {/* FULL-WIDTH S06: AI Shadowing Evaluation Report */}
            {latestReport && (
              <div ref={reportSectionRef} className="pt-1">
                <PerformanceReport
                  report={latestReport}
                  locale={locale}
                  onRetryCoaching={
                    !latestReport.isDemo
                      ? () => void runBackgroundCoaching(latestReport)
                      : undefined
                  }
                  onReplayOriginalSegment={() => {
                    const firstSeg =
                      currentVideo.segments.find((s) =>
                        latestReport.segmentIds.includes(s.id)
                      ) || activeSegment;
                    if (firstSeg) {
                      handleSelectSegmentToSeek(firstSeg);
                    }
                  }}
                  onRetryPractice={() => {
                    const normalized = resolveContinuousSelection(
                      currentVideo.segments,
                      latestReport.segmentIds,
                      activeSegmentIndex
                    );
                    const matchedSegs = normalized.segments;
                    const firstSeg = matchedSegs[0] || activeSegment;
                    if (firstSeg) {
                      if (matchedSegs.length > 1 && latestReport.mode === 'listen_repeat') {
                        setActiveSegmentIndex(firstSeg.index);
                        selectionAnchorIndexRef.current = firstSeg.index;
                        setSelectedSegmentIds(normalized.ids);
                        setShadowingMode('listen_repeat');
                        setLoopSegment(null);
                        if (triggerStartListenRepeatRef.current) {
                          triggerStartListenRepeatRef.current(matchedSegs);
                        } else {
                          playerHandleRef.current?.seekTo(firstSeg.startTime, true);
                          playerHandleRef.current?.play();
                        }
                      } else {
                        handleStartShadowingSegment(firstSeg);
                      }
                      window.scrollTo({ top: 0, behavior: 'smooth' });
                    }
                  }}
                />
              </div>
            )}
          </div>
        )}

        {/* VOCABULARY VAULT */}
        {activeTab === 'vocabulary' && (
          <VocabularyVaultView
            items={savedVocabulary}
            localeIndex={localeIndex}
            onRemoveItem={async (id) => {
              try {
                setSavedVocabulary(await removeVocabularyItemApi(id));
                setStorageError(null);
              } catch {
                setStorageError('The word could not be removed. Try again.');
              }
            }}
            onExportCsv={() => exportVocabularyToCsv(savedVocabulary)}
            onJumpToVideoSegment={async (videoId, timestampSec) => {
              const targetVid =
                customVideos.find((v) => v.videoId === videoId) ||
                (await fetchMaterialByIdApi(videoId));
              if (targetVid) {
                handleLoadVideoMaterial(targetVid);
                setTimeout(() => {
                  playerHandleRef.current?.seekTo(timestampSec, true);
                  playerHandleRef.current?.play();
                }, 400);
              }
            }}
          />
        )}

        {/* SESSION HISTORY */}
        {activeTab === 'history' && (
          <SessionHistoryView
            reports={practiceHistory}
            localeIndex={localeIndex}
            onDeleteReport={async (id) => {
              try {
                setPracticeHistory(await deletePracticeReportApi(id));
                setStorageError(null);
              } catch {
                setStorageError('The report could not be removed. Try again.');
              }
            }}
            onSelectReportForReview={async (rep) => {
              const targetVid =
                customVideos.find((v) => v.videoId === rep.videoId) ||
                (await fetchMaterialByIdApi(rep.videoId));
              if (targetVid) {
                handleLoadVideoMaterial(targetVid);
                setShadowingMode(rep.mode);
                const normalized = resolveContinuousSelection(
                  targetVid.segments,
                  rep.segmentIds,
                  0
                );
                if (normalized.segments.length > 0) {
                  setActiveSegmentIndex(normalized.segments[0].index);
                  selectionAnchorIndexRef.current = normalized.startIndex;
                  setCurrentTime(normalized.segments[0].startTime);
                  setSelectedSegmentIds(normalized.ids);
                }
              } else {
                setCurrentVideo(null);
              }
              setLatestReport(rep);
              setActiveDiffMap({ latest: rep.wordDiff });
              setActiveDiffSegmentIds(rep.segmentIds);
              setActiveTab('studio');
              setTimeout(() => {
                reportSectionRef.current?.scrollIntoView({
                  behavior: 'smooth',
                  block: 'start',
                });
              }, 150);
            }}
          />
        )}

        {/* SETTINGS */}
        {activeTab === 'settings' && (
          <section className="space-y-5">
            <h1 className="echo-page-title text-[#e1e1ef]">{navigation.settings[localeIndex]}</h1>

            <div className="echo-settings">
              {/* Left Card: Study Backup */}
              <section className="echo-panel space-y-4">
                <h2 className="text-[#e1e1ef] mb-1">{uiCopy.studyBackupTitle[localeIndex]}</h2>
                <p className="text-xs sm:text-sm text-[#bac9cc] leading-relaxed">{uiCopy.studyBackupDesc[localeIndex]}</p>

                <div className="echo-restore">
                  <label htmlFor="backup-file" className="text-xs font-semibold text-[#bac9cc] uppercase tracking-wider">
                    Backup JSON
                  </label>
                  <input
                    id="backup-file"
                    type="file"
                    accept=".json,application/json"
                    className="w-full px-3.5 py-3 text-xs bg-[#0c0e17] text-[#e1e1ef] border border-dashed border-[#3b494c] hover:border-[#00e5ff]/60 rounded-xl file:mr-3 file:py-1.5 file:px-3.5 file:rounded-full file:border-0 file:text-xs file:font-semibold file:bg-[#282933] file:text-[#c3f5ff] hover:file:bg-[#00e5ff] hover:file:text-[#001f24] transition-colors cursor-pointer"
                    onChange={async (event) => {
                      const file = event.currentTarget.files?.[0];
                      event.currentTarget.value = '';
                      const generation = ++backupGeneration.current;
                      setBackup(null);
                      setBackupError('');
                      setBackupStatus('');
                      if (!file) return;
                      try {
                        const preview = await previewStudyBackup(file);
                        if (generation === backupGeneration.current) setBackup(preview);
                      } catch (error) {
                        if (generation === backupGeneration.current) {
                          setBackupError(
                            error instanceof SyntaxError
                              ? 'Choose a valid JSON backup.'
                              : error instanceof Error
                              ? error.message
                              : 'Unable to read the backup.'
                          );
                        }
                      }
                    }}
                  />

                  <div className="flex flex-wrap items-center gap-2.5 pt-1">
                    <button
                      type="button"
                      className="echo-primary text-xs flex items-center gap-1.5 cursor-pointer"
                      onClick={() => {
                        try {
                          exportAllStudyDataJson(
                            savedVocabulary,
                            practiceHistory,
                            customVideos
                          );
                          setBackupError('');
                        } catch {
                          setBackupError('The backup could not be generated.');
                        }
                      }}
                    >
                      <Download className="w-3.5 h-3.5" />
                      <span>Generate backup</span>
                    </button>

                    <label
                      htmlFor="backup-file"
                      className="px-4 py-2 text-xs font-semibold bg-[#282933] text-[#e1e1ef] border border-[#3b494c] hover:border-[#00e5ff]/60 hover:bg-[#373943] rounded-full transition-colors cursor-pointer inline-flex items-center gap-1.5"
                    >
                      <Upload className="w-3.5 h-3.5 text-[#00e5ff]" />
                      <span>Restore backup</span>
                    </label>
                  </div>

                  {backup && (
                    <div className="p-3.5 bg-[#0c0e17] border border-[#00e5ff]/40 rounded-xl space-y-2.5 text-xs text-[#e1e1ef]">
                      <p className="text-[#e1e1ef]">
                        {backup.vocabulary.length} words, {backup.materials.length} materials,{' '}
                        {backup.history.length} reports ready to merge.
                      </p>
                      <div className="flex flex-wrap gap-2">
                        <button
                          className="echo-primary cursor-pointer text-xs"
                          type="button"
                          onClick={async () => {
                            try {
                              const restored = await restoreStudyBackup(backup);
                              setSavedVocabulary(restored.vocabulary);
                              setPracticeHistory(restored.history);
                              setCustomVideos(restored.materials);
                              setBackup(null);
                              setBackupError('');
                              setBackupStatus('Backup merged into local SQLite vault.');
                            } catch {
                              setBackupError('The backup could not be saved.');
                            }
                          }}
                        >
                          Merge backup
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setBackup(null);
                            setBackupError('');
                          }}
                          className="px-4 py-2 bg-[#282933] hover:bg-[#373943] text-[#e1e1ef] border border-[#3b494c] rounded-full cursor-pointer"
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
                  )}
                  {backupError && (
                    <p className="echo-error" role="alert">
                      {backupError}
                    </p>
                  )}
                  {backupStatus && <p role="status" className="text-xs font-medium text-[#c2ff77]">{backupStatus}</p>}
                </div>
              </section>

              {/* Right Card: Private Connections, Tailscale & MCP Agents */}
              <section className="echo-panel space-y-4">
                <div className="flex items-center justify-between gap-2">
                  <h2 className="mb-0 flex items-center gap-2 text-[#e1e1ef]">
                    <ShieldCheck className="w-5 h-5 text-[#00e5ff]" />
                    <span>{uiCopy.privateConnTitle[localeIndex]}</span>
                  </h2>
                  <button
                    type="button"
                    onClick={() => void loadSystemStatus()}
                    className="px-3 py-1.5 text-xs text-[#e1e1ef] bg-[#282933] border border-[#3b494c] hover:border-[#00e5ff]/60 hover:bg-[#373943] rounded-full flex items-center gap-1.5 transition-colors cursor-pointer"
                  >
                    <RefreshCw className="w-3.5 h-3.5 text-[#00e5ff]" />
                    <span>Refresh</span>
                  </button>
                </div>

                {/* Live Service Readiness Badges */}
                <div className="flex flex-wrap gap-2 text-xs">
                  <span
                    className={`px-3 py-1 rounded-full font-semibold border flex items-center gap-1.5 ${
                      systemStatus?.geminiConfigured
                        ? 'bg-[#92e700]/15 text-[#c2ff77] border-[#92e700]/40'
                        : 'bg-[#b20055]/25 text-[#ffb1c4] border-[#ffb1c4]/40'
                    }`}
                  >
                    <Sparkles className="w-3.5 h-3.5" />
                    <span>
                      Gemini API: {systemStatus?.geminiConfigured ? 'Configured' : 'Key Missing'}
                    </span>
                  </span>
                  <span className="px-3 py-1 rounded-full font-semibold bg-[#00e5ff]/12 text-[#c3f5ff] border border-[#00e5ff]/35 flex items-center gap-1.5">
                    <Server className="w-3.5 h-3.5 text-[#00e5ff]" />
                    <span>
                      SQLite: {systemStatus?.sqliteReady ? 'Connected' : 'Local Cache'}
                    </span>
                  </span>
                </div>

                {/* Tailscale Remote Access */}
                <div className="p-3.5 bg-[#0c0e17] border border-[#3b494c] rounded-xl space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm font-semibold text-[#e1e1ef]">Tailscale access</span>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={Boolean(systemStatus?.tailscale?.enabled)}
                      disabled={isUpdatingSettings}
                      onClick={() =>
                        handleToggleSetting({
                          tailscale_enabled: !systemStatus?.tailscale?.enabled,
                        })
                      }
                      className={`px-4 py-1.5 rounded-full text-xs font-bold transition-all cursor-pointer ${
                        systemStatus?.tailscale?.enabled
                          ? 'bg-[#00e5ff] text-[#001f24] shadow-[0_0_14px_rgba(0,229,255,0.28)]'
                          : 'bg-[#282933] text-[#bac9cc] border border-[#3b494c] hover:border-[#00e5ff]/60'
                      }`}
                    >
                      {systemStatus?.tailscale?.enabled ? 'ON' : 'OFF'}
                    </button>
                  </div>
                  <div className="text-xs text-[#bac9cc] space-y-1 font-mono-tabular">
                    {systemStatus?.tailscale?.running && systemStatus.tailscale.ip ? (
                      <>
                        <div>
                          Web UI:{' '}
                          <strong className="text-[#c3f5ff]">
                            http://{systemStatus.tailscale.ip}:5173
                          </strong>
                        </div>
                        <div>
                          API &amp; MCP:{' '}
                          <strong className="text-[#c3f5ff]">
                            http://{systemStatus.tailscale.ip}:3000/mcp
                          </strong>
                        </div>
                        {systemStatus.tailscale.hostname && (
                          <div>Hostname: {systemStatus.tailscale.hostname}</div>
                        )}
                      </>
                    ) : systemStatus?.tailscale?.installed ? (
                      <div>Tailscale installed — sign in / start Tailscale to view your 100.x.y.z IP.</div>
                    ) : (
                      <div>Tailscale CLI not detected on this Mac. Install Tailscale for private mobile access.</div>
                    )}
                  </div>
                </div>

                {/* MCP Agents Toggles */}
                <div className="p-3.5 bg-[#0c0e17] border border-[#3b494c] rounded-xl space-y-2.5">
                  <div className="text-sm font-semibold text-[#e1e1ef]">MCP agents</div>
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <button
                      type="button"
                      role="switch"
                      aria-checked={Boolean(systemStatus?.mcp?.httpEnabled ?? true)}
                      disabled={isUpdatingSettings}
                      onClick={() =>
                        handleToggleSetting({
                          mcp_http_enabled: !(systemStatus?.mcp?.httpEnabled ?? true),
                        })
                      }
                      className={`px-3.5 py-1.5 rounded-full font-semibold transition-all cursor-pointer ${
                        systemStatus?.mcp?.httpEnabled ?? true
                          ? 'bg-[#00e5ff] text-[#001f24] shadow-[0_0_14px_rgba(0,229,255,0.22)]'
                          : 'bg-[#282933] text-[#bac9cc] border border-[#3b494c] hover:border-[#00e5ff]/60'
                      }`}
                    >
                      HTTP /mcp: {systemStatus?.mcp?.httpEnabled ?? true ? 'ON' : 'OFF'}
                    </button>

                    <button
                      type="button"
                      role="switch"
                      aria-checked={Boolean(systemStatus?.mcp?.stdioEnabled ?? true)}
                      disabled={isUpdatingSettings}
                      onClick={() =>
                        handleToggleSetting({
                          mcp_stdio_enabled: !(systemStatus?.mcp?.stdioEnabled ?? true),
                        })
                      }
                      className={`px-3.5 py-1.5 rounded-full font-semibold transition-all cursor-pointer ${
                        systemStatus?.mcp?.stdioEnabled ?? true
                          ? 'bg-[#00e5ff] text-[#001f24] shadow-[0_0_14px_rgba(0,229,255,0.22)]'
                          : 'bg-[#282933] text-[#bac9cc] border border-[#3b494c] hover:border-[#00e5ff]/60'
                      }`}
                    >
                      Stdio MCP: {systemStatus?.mcp?.stdioEnabled ?? true ? 'ON' : 'OFF'}
                    </button>
                  </div>
                </div>

                {settingsError && (
                  <p className="echo-error" role="alert">
                    {settingsError}
                  </p>
                )}

                {/* Copyable Configuration Snippets */}
                <div className="space-y-2.5">
                  <div className="flex flex-wrap gap-1.5 text-xs">
                    {(
                      [
                        ['claude', 'Claude Code'],
                        ['codex', 'OpenAI Codex'],
                        ['antigravity', 'Antigravity'],
                        ['bots', 'Grok / Muse Bots'],
                      ] as const
                    ).map(([key, label]) => (
                      <button
                        key={key}
                        type="button"
                        onClick={() => setActiveSnippetTab(key)}
                        className={`px-3.5 py-1.5 rounded-full font-semibold transition-all cursor-pointer ${
                          activeSnippetTab === key
                            ? 'bg-[#00e5ff] text-[#001f24]'
                            : 'bg-[#0c0e17] text-[#bac9cc] border border-[#3b494c] hover:border-[#00e5ff]/60 hover:text-[#e1e1ef]'
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>

                  <div className="relative">
                    <pre className="p-3.5 pr-11 rounded-xl bg-[#0c0e17] border border-[#3b494c] text-[11px] font-mono-tabular text-[#c3f5ff] overflow-x-auto whitespace-pre-wrap break-all leading-relaxed">
                      {snippetMap[activeSnippetTab]}
                    </pre>
                    <button
                      type="button"
                      onClick={handleCopySnippet}
                      aria-label="Copy MCP snippet"
                      className="absolute top-2.5 right-2.5 p-1.5 rounded-full bg-[#282933] border border-[#3b494c] hover:border-[#00e5ff] text-[#e1e1ef] transition-colors cursor-pointer"
                    >
                      {copiedSnippet ? (
                        <Check className="w-3.5 h-3.5 text-[#c2ff77]" />
                      ) : (
                        <Copy className="w-3.5 h-3.5 text-[#00e5ff]" />
                      )}
                    </button>
                  </div>
                </div>
              </section>
            </div>
          </section>
        )}
      </main>
    </div>
  );
}
