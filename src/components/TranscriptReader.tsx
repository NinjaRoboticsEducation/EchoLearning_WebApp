import React, { useEffect, useRef, useState } from 'react';
import {
  BookOpen,
  Check,
  Edit3,
  Loader2,
  Mic,
  Play,
  Plus,
  Repeat,
  Trash2,
  X,
} from 'lucide-react';
import {
  DiffToken,
  LanguageCode,
  TranscriptSegment,
  UiLocale,
  WordToken,
} from '../types';
import { resolveContinuousSelection } from '../utils/segmentSelection';
import { formatTimestamp } from './YouTubePlayer';

interface TranscriptReaderProps {
  language: LanguageCode;
  locale?: UiLocale;
  segments: TranscriptSegment[];
  activeSegmentIndex: number;
  selectedSegmentIds: string[];
  loopSegmentId: string | null;
  showFurigana: boolean;
  autoScroll: boolean;
  activeDiffMap: Record<string, DiffToken[]>;
  activeDiffSegmentIds: string[];
  disabledControls?: boolean;
  onSelectSegmentToSeek: (segment: TranscriptSegment) => void;
  onToggleSegmentSelection: (
    segmentId: string,
    options?: { shiftKey?: boolean }
  ) => void;
  onSelectAllSegments: () => void;
  onResetToActiveSegment?: () => void;
  onToggleLoopSegment: (segment: TranscriptSegment) => void;
  onStartShadowingSegment: (segment: TranscriptSegment) => void;
  onWordClick: (
    word: string,
    sentence: string,
    segment: TranscriptSegment,
    anchorRect: { x: number; y: number },
    token?: WordToken
  ) => void;
  onToggleFurigana: () => void;
  onToggleAutoScroll: () => void;
  onUpdateSegment: (updatedSegment: TranscriptSegment) => void;
  onAddSegmentAfter: (index: number) => void;
  onDeleteSegment: (segmentId: string) => void;
}

const CONTINUOUS_SELECTION_COPY: Record<
  UiLocale,
  {
    scopeLabel: string;
    fullVideo: (count: number) => string;
    sentenceCount: (count: number) => string;
    continuousHint: string;
    extendTip: string;
    moveTip: string;
    shrinkTip: string;
  }
> = {
  en: {
    scopeLabel: 'Practice Scope:',
    fullVideo: (n) => `Full Video (${n} sentences)`,
    sentenceCount: (n) => (n === 1 ? '1 sentence' : `${n} sentences`),
    continuousHint:
      'Continuous sentences only · Click adjacent lines or Shift+Click to span a range',
    extendTip: 'Click to extend continuous range',
    moveTip: 'Click to select this sentence (or Shift+Click to span range)',
    shrinkTip: 'Click to adjust continuous range',
  },
  ja: {
    scopeLabel: '練習範囲:',
    fullVideo: (n) => `動画全体（${n}文）`,
    sentenceCount: (n) => `${n}文`,
    continuousHint:
      '連続した文のみ選択可能 · 隣接行をクリック、または Shift+クリックで範囲選択',
    extendTip: 'クリックして連続範囲を広げる',
    moveTip: 'クリックしてこの文を選択（Shift+クリックで範囲選択）',
    shrinkTip: 'クリックして選択範囲を調整',
  },
  'zh-Hant': {
    scopeLabel: '練習範圍：',
    fullVideo: (n) => `完整影片（${n} 句）`,
    sentenceCount: (n) => `${n} 句`,
    continuousHint:
      '僅支援連續句子 · 點擊相鄰句子或按住 Shift 點擊選取範圍',
    extendTip: '點擊以延伸連續範圍',
    moveTip: '點擊選取此句（或按住 Shift 點擊選取連續範圍）',
    shrinkTip: '點擊以調整連續範圍',
  },
  'zh-Hans': {
    scopeLabel: '练习范围：',
    fullVideo: (n) => `完整视频（${n} 句）`,
    sentenceCount: (n) => `${n} 句`,
    continuousHint:
      '仅支持连续句子 · 点击相邻句子或按住 Shift 点击选取范围',
    extendTip: '点击以延伸连续范围',
    moveTip: '点击选取此句（或按住 Shift 点击选取连续范围）',
    shrinkTip: '点击以调整连续范围',
  },
};

function tokenizeFallback(text: string, language: LanguageCode): WordToken[] {
  if (typeof Intl !== 'undefined' && (Intl as any).Segmenter) {
    const segmenter = new (Intl as any).Segmenter(language, { granularity: 'word' });
    const rawSegments = Array.from(segmenter.segment(text)) as Array<{
      segment: string;
      isWordLike?: boolean;
    }>;
    return rawSegments
      .filter((item) => item.segment && !/^\s+$/.test(item.segment))
      .map((item) => ({
        surface: item.segment,
        isKanji: /[\u4e00-\u9faf]/.test(item.segment),
      }));
  }
  if (language === 'ja') {
    return text.split('').map((ch) => ({
      surface: ch,
      isKanji: /[\u4e00-\u9faf]/.test(ch),
    }));
  }
  return text
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => ({ surface: w }));
}

export const TranscriptReader: React.FC<TranscriptReaderProps> = ({
  language,
  locale = 'en',
  segments,
  activeSegmentIndex,
  selectedSegmentIds,
  loopSegmentId,
  showFurigana,
  autoScroll,
  disabledControls = false,
  onSelectSegmentToSeek,
  onToggleSegmentSelection,
  onSelectAllSegments,
  onResetToActiveSegment,
  onToggleLoopSegment,
  onStartShadowingSegment,
  onWordClick,
  onToggleFurigana,
  onToggleAutoScroll,
  onUpdateSegment,
  onAddSegmentAfter,
  onDeleteSegment,
}) => {
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const segmentRefs = useRef<Record<number, HTMLDivElement | null>>({});
  const pendingShiftKeyRef = useRef(false);

  const selectionCopy = CONTINUOUS_SELECTION_COPY[locale] || CONTINUOUS_SELECTION_COPY.en;
  const continuousRange = resolveContinuousSelection(
    segments,
    selectedSegmentIds,
    activeSegmentIndex
  );
  const selectedStartSeg =
    continuousRange.startIndex >= 0 ? segments[continuousRange.startIndex] : null;
  const selectedEndSeg =
    continuousRange.endIndex >= 0 ? segments[continuousRange.endIndex] : null;

  const [editingSegmentId, setEditingSegmentId] = useState<string | null>(null);
  const [draftText, setDraftText] = useState('');
  const [draftStartTime, setDraftStartTime] = useState('0');
  const [draftEndTime, setDraftEndTime] = useState('5');
  const [editError, setEditError] = useState<string | null>(null);
  const [isRetokenizing, setIsRetokenizing] = useState(false);

  useEffect(() => {
    if (!autoScroll || activeSegmentIndex < 0 || editingSegmentId) return;
    const activeEl = segmentRefs.current[activeSegmentIndex];
    const container = scrollContainerRef.current;
    if (activeEl && container) {
      const containerRect = container.getBoundingClientRect();
      const activeRect = activeEl.getBoundingClientRect();
      const offset = activeRect.top - containerRect.top - containerRect.height * 0.28;
      const reducedMotion =
        typeof window !== 'undefined' &&
        window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
      container.scrollBy({
        top: offset,
        behavior: reducedMotion ? 'auto' : 'smooth',
      });
    }
  }, [activeSegmentIndex, autoScroll, editingSegmentId]);

  const handleStartEdit = (segment: TranscriptSegment) => {
    setEditingSegmentId(segment.id);
    setDraftText(segment.text);
    setDraftStartTime(segment.startTime.toFixed(1));
    setDraftEndTime(segment.endTime.toFixed(1));
    setEditError(null);
  };

  const handleCancelEdit = () => {
    setEditingSegmentId(null);
    setEditError(null);
  };

  const handleSaveEdit = async (segment: TranscriptSegment) => {
    const cleanedText = draftText.trim();
    if (!cleanedText) {
      setEditError('Transcript text cannot be empty.');
      return;
    }

    const newStart = parseFloat(draftStartTime);
    const newEnd = parseFloat(draftEndTime);
    if (!Number.isFinite(newStart) || !Number.isFinite(newEnd) || newStart < 0 || newEnd <= newStart) {
      setEditError('End time must be greater than start time (and both >= 0).');
      return;
    }

    setEditError(null);

    if (cleanedText !== segment.text) {
      setIsRetokenizing(true);
      try {
        const res = await fetch('/api/transcript/retokenize', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ text: cleanedText, language }),
        });
        if (res.ok) {
          const data = await res.json();
          onUpdateSegment({
            ...segment,
            startTime: newStart,
            endTime: newEnd,
            text: cleanedText,
            tokens:
              data.tokens && data.tokens.length > 0
                ? data.tokens
                : tokenizeFallback(cleanedText, language),
          });
          setEditingSegmentId(null);
          setIsRetokenizing(false);
          return;
        }
      } catch {
        // Fallback to local tokenization
      }
      setIsRetokenizing(false);
    }

    onUpdateSegment({
      ...segment,
      startTime: newStart,
      endTime: newEnd,
      text: cleanedText,
      tokens:
        cleanedText !== segment.text
          ? tokenizeFallback(cleanedText, language)
          : segment.tokens,
    });
    setEditingSegmentId(null);
  };

  return (
    <div className="bg-[#1d1f29] border border-[#3b494c] rounded-2xl flex flex-col h-[540px] overflow-hidden min-w-0">
      {/* Reader Header & Display Controls */}
      <div className="px-4 py-3 bg-[#191b25] border-b border-[#3b494c] flex flex-wrap items-center justify-between gap-2 min-w-0 shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <BookOpen className="w-4 h-4 text-[#00e5ff] shrink-0" />
          <h2 className="text-sm font-bold font-display text-[#e1e1ef] truncate">
            Transcript Reader ({segments.length})
          </h2>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {language === 'ja' && (
            <button
              type="button"
              aria-pressed={showFurigana}
              onClick={onToggleFurigana}
              className={`px-3 py-1 text-xs font-semibold rounded-full transition-all whitespace-nowrap shrink-0 cursor-pointer ${
                showFurigana
                  ? 'bg-[#00e5ff] text-[#001f24] shadow-[0_0_12px_rgba(0,229,255,0.22)]'
                  : 'bg-[#0c0e17] text-[#bac9cc] border border-[#3b494c] hover:border-[#00e5ff]/60 hover:text-[#e1e1ef]'
              }`}
            >
              振り仮名 Furigana
            </button>
          )}
          <button
            type="button"
            aria-pressed={autoScroll}
            onClick={onToggleAutoScroll}
            className={`px-3 py-1 text-xs font-semibold rounded-full transition-all whitespace-nowrap shrink-0 cursor-pointer ${
              autoScroll
                ? 'bg-[#92e700]/20 text-[#c2ff77] border border-[#92e700]/50'
                : 'bg-[#0c0e17] text-[#bac9cc] border border-[#3b494c] hover:border-[#00e5ff]/60 hover:text-[#e1e1ef]'
            }`}
          >
            Auto-Sync
          </button>
        </div>
      </div>

      {/* Sub-bar: Continuous Segment Range Selection */}
      <div className="px-4 py-2.5 bg-[#0c0e17] border-b border-[#3b494c] space-y-1 text-xs text-[#bac9cc] shrink-0">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2 min-w-0">
            <span>
              {selectionCopy.scopeLabel}{' '}
              <strong className="text-[#c3f5ff] font-mono-tabular">
                {continuousRange.segments.length === segments.length
                  ? selectionCopy.fullVideo(segments.length)
                  : selectedStartSeg && selectedEndSeg
                  ? `${formatTimestamp(selectedStartSeg.startTime)} – ${formatTimestamp(
                      selectedEndSeg.endTime
                    )} · ${selectionCopy.sentenceCount(continuousRange.segments.length)}`
                  : `${selectedSegmentIds.length} / ${segments.length}`}
              </strong>
            </span>
          </div>
          <div className="flex items-center gap-3 shrink-0">
            {continuousRange.segments.length > 1 &&
              continuousRange.segments.length < segments.length &&
              onResetToActiveSegment && (
                <button
                  type="button"
                  onClick={onResetToActiveSegment}
                  disabled={disabledControls}
                  title="Reset selection to only the currently active segment"
                  className="text-[#bac9cc] hover:text-[#e1e1ef] font-medium underline underline-offset-2 cursor-pointer whitespace-nowrap shrink-0 disabled:opacity-50"
                >
                  Reset to Active
                </button>
              )}
            <button
              type="button"
              onClick={onSelectAllSegments}
              disabled={disabledControls}
              className="text-[#00e5ff] hover:text-[#c3f5ff] font-semibold underline underline-offset-2 cursor-pointer whitespace-nowrap shrink-0 disabled:opacity-50"
            >
              {continuousRange.segments.length === segments.length
                ? 'Select Active Only'
                : 'Select All Segments'}
            </button>
          </div>
        </div>
        <div className="text-[11px] text-[#849396] leading-snug">
          {selectionCopy.continuousHint}
        </div>
      </div>

      {/* Scrollable Synchronized Segments */}
      <div
        ref={scrollContainerRef}
        className="flex-1 min-h-0 overflow-y-auto transcript-scroll divide-y divide-[#3b494c]/55 pb-2"
      >
        {segments.map((segment, idx) => {
          const isActive = idx === activeSegmentIndex;
          const isSelectedForPractice =
            continuousRange.startIndex !== -1 &&
            idx >= continuousRange.startIndex &&
            idx <= continuousRange.endIndex;
          const isAdjacentToSelection =
            continuousRange.startIndex !== -1 &&
            (idx === continuousRange.startIndex - 1 ||
              idx === continuousRange.endIndex + 1);
          const isLooping = loopSegmentId === segment.id;
          const isEditingThis = editingSegmentId === segment.id;

          const tokens =
            segment.tokens && segment.tokens.length > 0
              ? segment.tokens
              : tokenizeFallback(segment.text, language);

          const textFieldId = `seg-text-${segment.id}`;
          const startFieldId = `seg-start-${segment.id}`;
          const endFieldId = `seg-end-${segment.id}`;

          const checkboxTitle = isSelectedForPractice
            ? selectionCopy.shrinkTip
            : isAdjacentToSelection
            ? selectionCopy.extendTip
            : selectionCopy.moveTip;

          return (
            <div
              key={segment.id}
              ref={(el) => {
                segmentRefs.current[idx] = el;
              }}
              className={`p-3.5 sm:p-4 transition-colors min-w-0 border-l-[3px] ${
                isSelectedForPractice
                  ? 'border-l-[#00e5ff]'
                  : isAdjacentToSelection
                  ? 'border-l-transparent hover:border-l-[#00e5ff]/45'
                  : 'border-l-transparent'
              } ${
                isActive
                  ? 'bg-[#282933] shadow-[inset_0_0_24px_rgba(0,229,255,0.07)]'
                  : isSelectedForPractice
                  ? 'bg-[#191b25] hover:bg-[#222533]'
                  : 'bg-[#0c0e17]/40 opacity-85 hover:opacity-100 hover:bg-[#191b25]'
              }`}
            >
              {/* Segment Top Meta & Quick Actions */}
              <div className="flex flex-wrap items-center justify-between gap-2 mb-2 min-w-0">
                <div className="flex flex-wrap items-center gap-2 text-xs text-[#bac9cc] min-w-0">
                  <input
                    type="checkbox"
                    checked={isSelectedForPractice}
                    disabled={disabledControls}
                    title={checkboxTitle}
                    onClick={(e) => {
                      pendingShiftKeyRef.current = e.shiftKey;
                    }}
                    onChange={() => {
                      const shiftKey = pendingShiftKeyRef.current;
                      pendingShiftKeyRef.current = false;
                      onToggleSegmentSelection(segment.id, { shiftKey });
                    }}
                    aria-label={`Include segment ${idx + 1} in continuous shadowing range`}
                    className="w-3.5 h-3.5 rounded accent-[#00e5ff] cursor-pointer"
                  />
                  <button
                    type="button"
                    onClick={() => onSelectSegmentToSeek(segment)}
                    className="font-mono-tabular font-semibold text-[#00e5ff] hover:text-[#c3f5ff] hover:underline flex items-center gap-1 cursor-pointer whitespace-nowrap"
                  >
                    <Play className="w-3 h-3 shrink-0 fill-current" />
                    <span>
                      {formatTimestamp(segment.startTime)} – {formatTimestamp(segment.endTime)}
                    </span>
                  </button>
                  {isActive && (
                    <span className="px-2 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wide bg-[#92e700]/18 text-[#c2ff77] border border-[#92e700]/40">
                      Playing
                    </span>
                  )}
                  {isLooping && (
                    <span className="px-2 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wide bg-[#b20055]/30 text-[#ffb1c4] border border-[#ffb1c4]/40">
                      Looping
                    </span>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    disabled={disabledControls}
                    onClick={() =>
                      isEditingThis ? handleCancelEdit() : handleStartEdit(segment)
                    }
                    title="Edit or correct this transcript line"
                    className={`px-2.5 py-1 text-xs font-medium rounded-full transition-colors flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50 ${
                      isEditingThis
                        ? 'bg-[#00e5ff]/20 text-[#c3f5ff] border border-[#00e5ff]/50'
                        : 'text-[#bac9cc] hover:text-[#e1e1ef] hover:bg-[#32343f]'
                    }`}
                  >
                    <Edit3 className="w-3 h-3" />
                    <span>{isEditingThis ? 'Editing' : 'Edit'}</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => onToggleLoopSegment(segment)}
                    aria-pressed={isLooping}
                    className={`px-2.5 py-1 text-xs font-medium rounded-full transition-colors flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer ${
                      isLooping
                        ? 'bg-[#b20055]/30 text-[#ffb1c4] border border-[#ffb1c4]/45'
                        : 'text-[#bac9cc] hover:text-[#e1e1ef] hover:bg-[#32343f]'
                    }`}
                  >
                    <Repeat className="w-3 h-3" />
                    <span>{isLooping ? 'Looping' : 'Loop'}</span>
                  </button>

                  <button
                    type="button"
                    disabled={disabledControls}
                    onClick={() => onStartShadowingSegment(segment)}
                    className="px-3 py-1 text-xs font-bold bg-[#00e5ff] hover:bg-[#3beeff] text-[#001f24] rounded-full transition-colors flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
                  >
                    <Mic className="w-3 h-3" />
                    <span>Shadow</span>
                  </button>
                </div>
              </div>

              {/* Inline Transcript Editor Mode vs. Interactive Reader Mode */}
              {isEditingThis ? (
                <div className="mt-2 p-3.5 bg-[#0c0e17] border border-[#00e5ff]/50 rounded-xl space-y-3">
                  <div>
                    <label
                      htmlFor={textFieldId}
                      className="block text-[11px] font-semibold text-[#bac9cc] mb-1"
                    >
                      Transcript Line ({language === 'ja' ? 'Japanese · 日本語' : 'English'})
                    </label>
                    <textarea
                      id={textFieldId}
                      rows={2}
                      value={draftText}
                      onChange={(e) => setDraftText(e.target.value)}
                      className="w-full p-2.5 text-sm bg-[#191b25] text-[#e1e1ef] border border-[#3b494c] rounded-xl focus:outline-none focus:border-[#00e5ff]"
                    />
                  </div>

                  <div className="grid grid-cols-2 gap-2.5 max-w-xs">
                    <div>
                      <label
                        htmlFor={startFieldId}
                        className="block text-[11px] font-semibold text-[#bac9cc] mb-1"
                      >
                        Start (s)
                      </label>
                      <input
                        id={startFieldId}
                        type="number"
                        step="0.1"
                        min="0"
                        value={draftStartTime}
                        onChange={(e) => setDraftStartTime(e.target.value)}
                        className="w-full px-2.5 py-1.5 text-xs font-mono-tabular bg-[#191b25] text-[#e1e1ef] border border-[#3b494c] rounded-xl focus:outline-none focus:border-[#00e5ff]"
                      />
                    </div>
                    <div>
                      <label
                        htmlFor={endFieldId}
                        className="block text-[11px] font-semibold text-[#bac9cc] mb-1"
                      >
                        End (s)
                      </label>
                      <input
                        id={endFieldId}
                        type="number"
                        step="0.1"
                        min="0.5"
                        value={draftEndTime}
                        onChange={(e) => setDraftEndTime(e.target.value)}
                        className="w-full px-2.5 py-1.5 text-xs font-mono-tabular bg-[#191b25] text-[#e1e1ef] border border-[#3b494c] rounded-xl focus:outline-none focus:border-[#00e5ff]"
                      />
                    </div>
                  </div>

                  {editError && (
                    <p role="alert" className="text-xs text-[#ffb4ab]">
                      {editError}
                    </p>
                  )}

                  <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => onAddSegmentAfter(idx)}
                        className="flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-[#bac9cc] hover:text-[#e1e1ef] hover:bg-[#282933] rounded-full cursor-pointer"
                      >
                        <Plus className="w-3 h-3" />
                        <span>Insert Line Below</span>
                      </button>
                      {segments.length > 1 && (
                        <button
                          type="button"
                          onClick={() => {
                            setEditingSegmentId(null);
                            onDeleteSegment(segment.id);
                          }}
                          className="flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-[#ffb4ab] hover:bg-[#93000a]/35 rounded-full cursor-pointer"
                        >
                          <Trash2 className="w-3 h-3" />
                          <span>Delete Line</span>
                        </button>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        onClick={handleCancelEdit}
                        className="flex items-center gap-1 px-3 py-1.5 text-xs font-medium bg-[#282933] hover:bg-[#373943] text-[#e1e1ef] rounded-full cursor-pointer"
                      >
                        <X className="w-3 h-3" />
                        <span>Cancel</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => handleSaveEdit(segment)}
                        disabled={isRetokenizing}
                        className="flex items-center gap-1 px-3.5 py-1.5 text-xs font-bold bg-[#00e5ff] hover:bg-[#3beeff] text-[#001f24] rounded-full cursor-pointer disabled:opacity-50"
                      >
                        {isRetokenizing ? (
                          <>
                            <Loader2 className="w-3 h-3 animate-spin" />
                            <span>Updating...</span>
                          </>
                        ) : (
                          <>
                            <Check className="w-3 h-3" />
                            <span>Save Correction</span>
                          </>
                        )}
                      </button>
                    </div>
                  </div>
                </div>
              ) : (
                <div
                  className={`leading-relaxed break-words ${
                    language === 'ja' ? 'text-lg tracking-wide' : 'text-[17px]'
                  } text-[#e1e1ef] flex flex-wrap items-baseline gap-x-1 gap-y-1.5`}
                >
                  {tokens.map((tok, tIdx) => {
                    const isPunctuationOnly = /^[.,!?;:"'()「」『』、。！？—-]+$/.test(
                      tok.surface
                    );
                    if (isPunctuationOnly) {
                      return (
                        <span key={tIdx} className="text-[#849396] mr-0.5">
                          {tok.surface}
                        </span>
                      );
                    }

                    const shouldRenderRuby =
                      language === 'ja' &&
                      showFurigana &&
                      tok.reading &&
                      tok.reading !== tok.surface &&
                      /[\u4e00-\u9faf]/.test(tok.surface);

                    return (
                      <button
                        key={tIdx}
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          const rect = e.currentTarget.getBoundingClientRect();
                          onWordClick(
                            tok.surface,
                            segment.text,
                            segment,
                            { x: rect.left + rect.width / 2, y: rect.bottom },
                            tok
                          );
                        }}
                        className="group relative inline-flex flex-col items-center px-1.5 py-0.5 rounded-lg hover:bg-[#00e5ff] focus-visible:outline-2 focus-visible:outline-[#00e5ff] transition-colors cursor-pointer text-left"
                      >
                        {shouldRenderRuby ? (
                          <ruby className="font-medium text-[#e1e1ef] group-hover:text-[#001f24]!">
                            {tok.surface}
                            <rt className="text-[11px] text-[#bac9cc] group-hover:text-[#001f24]!">
                              {tok.reading}
                            </rt>
                          </ruby>
                        ) : (
                          <span className="font-medium text-[#e1e1ef] group-hover:text-[#001f24]! border-b border-transparent group-hover:border-[#001f24]/40">
                            {tok.surface}
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
};
