import React, { useEffect, useRef, useState } from 'react';
import {
  BookOpen,
  BookmarkCheck,
  BookmarkPlus,
  GripHorizontal,
  Loader2,
  MessagesSquare,
  Sparkles,
  Volume2,
  X,
} from 'lucide-react';
import { DictionaryLookupResult, UiLocale } from '../types';

interface DictionaryPopoverProps {
  lookupResult: DictionaryLookupResult | null;
  isLoading: boolean;
  error: string | null;
  selectedWord: string | null;
  anchorRect: { x: number; y: number } | null;
  isSaved: boolean;
  locale?: UiLocale;
  onClose: () => void;
  onSaveWord: (entry: DictionaryLookupResult) => void;
}

const DICT_COPY: Record<
  UiLocale,
  {
    dialogLabel: string;
    title: string;
    closeLabel: string;
    baseLabel: string;
    listen: string;
    save: string;
    saved: string;
    loading: (word: string) => string;
    meaningTitle: string;
    dictTitleJa: string;
    dictTitleEn: string;
    bilingualExamples: string;
    usageExample: string;
    pitchAccent: string;
    stressPattern: string;
    pronunciationTip: string;
    ttsPlayFailed: string;
    ttsUnavailable: string;
  }
> = {
  en: {
    dialogLabel: 'Floating Contextual Dictionary',
    title: 'Live Dictionary',
    closeLabel: 'Close floating dictionary',
    baseLabel: 'Base:',
    listen: 'Listen',
    save: 'Save',
    saved: 'Saved',
    loading: (w) => `Looking up "${w}" in contextual dictionary...`,
    meaningTitle: 'Meaning & Translation',
    dictTitleJa: 'Japanese–English Dictionary',
    dictTitleEn: 'English Dictionary',
    bilingualExamples: 'Bilingual Examples',
    usageExample: 'Usage Example',
    pitchAccent: 'Pitch Accent: ',
    stressPattern: 'Stress Pattern: ',
    pronunciationTip: 'Pronunciation Tip: ',
    ttsPlayFailed: 'Audio playback failed in browser.',
    ttsUnavailable: 'TTS unavailable',
  },
  ja: {
    dialogLabel: 'ライブ辞書ポップアップ',
    title: 'ライブ辞書',
    closeLabel: '辞書ウィンドウを閉じる',
    baseLabel: '基本形：',
    listen: '発音',
    save: '保存',
    saved: '保存済',
    loading: (w) => `「${w}」を文脈辞書で検索しています…`,
    meaningTitle: '文脈での意味・解説',
    dictTitleJa: '日本語辞典・語釈',
    dictTitleEn: '英和辞典・語釈',
    bilingualExamples: '会話例文・対訳',
    usageExample: '使用例',
    pitchAccent: 'ピッチアクセント：',
    stressPattern: 'アクセント・強勢：',
    pronunciationTip: '発音のコツ：',
    ttsPlayFailed: 'ブラウザでの音声再生に失敗しました。',
    ttsUnavailable: '音声合成を利用できません',
  },
  'zh-Hant': {
    dialogLabel: '即時語境詞典視窗',
    title: '即時詞典',
    closeLabel: '關閉即時詞典',
    baseLabel: '原形：',
    listen: '發音',
    save: '收藏',
    saved: '已收藏',
    loading: (w) => `正在查詢「${w}」的語境釋義…`,
    meaningTitle: '語境釋義與翻譯',
    dictTitleJa: '日繁詞典釋義',
    dictTitleEn: '英繁詞典釋義',
    bilingualExamples: '雙語對話例句',
    usageExample: '使用例句',
    pitchAccent: '高低音調：',
    stressPattern: '重音位置：',
    pronunciationTip: '發音技巧：',
    ttsPlayFailed: '瀏覽器音訊播放失敗。',
    ttsUnavailable: '暫時無法播放語音',
  },
  'zh-Hans': {
    dialogLabel: '实时语境词典窗口',
    title: '实时词典',
    closeLabel: '关闭实时词典',
    baseLabel: '原形：',
    listen: '发音',
    save: '收藏',
    saved: '已收藏',
    loading: (w) => `正在查询「${w}」的语境释义…`,
    meaningTitle: '语境释义与翻译',
    dictTitleJa: '日简词典释义',
    dictTitleEn: '英简词典释义',
    bilingualExamples: '双语对话例句',
    usageExample: '使用例句',
    pitchAccent: '高低音调：',
    stressPattern: '重音位置：',
    pronunciationTip: '发音技巧：',
    ttsPlayFailed: '浏览器音频播放失败。',
    ttsUnavailable: '暂时无法播放语音',
  },
};

export const DictionaryPopover: React.FC<DictionaryPopoverProps> = ({
  lookupResult,
  isLoading,
  error,
  selectedWord,
  anchorRect,
  isSaved,
  locale = 'en',
  onClose,
  onSaveWord,
}) => {
  const copy = DICT_COPY[locale] || DICT_COPY.en;
  const [isPlayingTts, setIsPlayingTts] = useState(false);
  const [ttsError, setTtsError] = useState<string | null>(null);
  const [isMobileViewport, setIsMobileViewport] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerWidth < 600 : false
  );
  const [position, setPosition] = useState<{ left: number; top: number }>({
    left: 24,
    top: 96,
  });
  const [isDragging, setIsDragging] = useState(false);
  const dragOffsetRef = useRef<{ dx: number; dy: number }>({ dx: 0, dy: 0 });
  const cardRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const updateViewport = () => {
      setIsMobileViewport(window.innerWidth < 600);
    };
    window.addEventListener('resize', updateViewport);
    return () => window.removeEventListener('resize', updateViewport);
  }, []);

  // Position floating window near clicked word (clamped within viewport) on desktop/tablet
  useEffect(() => {
    if (!anchorRect) return;
    const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
    const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
    const cardWidth = Math.min(400, vw - 32);
    const cardHeight = 360;

    let left = anchorRect.x - cardWidth / 2;
    let top = anchorRect.y + 22;

    if (left + cardWidth > vw - 16) {
      left = vw - cardWidth - 16;
    }
    if (left < 16) {
      left = 16;
    }
    if (top + cardHeight > vh - 16) {
      top = Math.max(72, anchorRect.y - cardHeight - 16);
    }

    setPosition({ left, top });
  }, [anchorRect]);

  useEffect(() => {
    if (!isDragging || isMobileViewport) return;
    const handleMouseMove = (e: MouseEvent) => {
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const newLeft = Math.max(12, Math.min(vw - 360, e.clientX - dragOffsetRef.current.dx));
      const newTop = Math.max(60, Math.min(vh - 120, e.clientY - dragOffsetRef.current.dy));
      setPosition({ left: newLeft, top: newTop });
    };
    const handleMouseUp = () => {
      setIsDragging(false);
    };
    window.addEventListener('mousemove', handleMouseMove);
    window.addEventListener('mouseup', handleMouseUp);
    return () => {
      window.removeEventListener('mousemove', handleMouseMove);
      window.removeEventListener('mouseup', handleMouseUp);
    };
  }, [isDragging, isMobileViewport]);

  // Escape key closes dictionary popover (U05)
  useEffect(() => {
    if (!selectedWord && !isLoading && !lookupResult) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [selectedWord, isLoading, lookupResult, onClose]);

  if (!selectedWord && !isLoading && !lookupResult) {
    return null;
  }

  const handleMouseDownHeader = (e: React.MouseEvent) => {
    if (isMobileViewport) return;
    setIsDragging(true);
    dragOffsetRef.current = {
      dx: e.clientX - position.left,
      dy: e.clientY - position.top,
    };
  };

  const handlePlayReferenceAudio = async (textToSpeak: string, lang: 'en' | 'ja') => {
    if (isPlayingTts) return;
    setIsPlayingTts(true);
    setTtsError(null);
    try {
      const response = await fetch('/api/tts/pronounce', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: textToSpeak, language: lang }),
      });
      const data = await response.json();
      if (!response.ok || !data.audioBase64) {
        throw new Error(data.error || copy.ttsUnavailable);
      }
      const audio = new Audio(
        `data:${data.mimeType || 'audio/wav'};base64,${data.audioBase64}`
      );
      audio.onended = () => setIsPlayingTts(false);
      audio.onerror = () => {
        setIsPlayingTts(false);
        setTtsError(copy.ttsPlayFailed);
      };
      await audio.play();
    } catch (err: any) {
      if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
        try {
          const u = new SpeechSynthesisUtterance(textToSpeak);
          u.lang = lang === 'ja' ? 'ja-JP' : 'en-US';
          u.onend = () => setIsPlayingTts(false);
          u.onerror = () => setIsPlayingTts(false);
          window.speechSynthesis.speak(u);
          return;
        } catch {
          // Ignore
        }
      }
      setIsPlayingTts(false);
      setTtsError(err?.message || copy.ttsUnavailable);
    }
  };

  const hasGenuinePitchAccent = Boolean(
    lookupResult?.pitchAccent &&
      lookupResult.pitchAccent !== 'Standard Accent' &&
      lookupResult.pitchAccent !== 'Primary Stress'
  );

  return (
    <div
      ref={cardRef}
      style={
        isMobileViewport
          ? undefined
          : {
              left: `${position.left}px`,
              top: `${position.top}px`,
            }
      }
      role="dialog"
      aria-label={copy.dialogLabel}
      className={
        isMobileViewport
          ? 'fixed inset-x-0 bottom-0 z-50 rounded-t-2xl max-h-[70vh] overflow-y-auto transcript-scroll bg-[#191b25] text-[#e1e1ef] border-t border-[#00e5ff]/55 shadow-[0_-16px_48px_rgba(0,0,0,0.75)] p-4'
          : 'fixed z-50 w-[360px] sm:w-[410px] max-h-[82vh] overflow-y-auto transcript-scroll bg-[#191b25] text-[#e1e1ef] border border-[#00e5ff]/50 rounded-2xl shadow-[0_20px_54px_rgba(0,0,0,0.75),0_0_24px_rgba(0,229,255,0.14)] p-4 transition-opacity'
      }
    >
      {isMobileViewport && (
        <div className="w-10 h-1 rounded-full bg-[#3b494c] mx-auto mb-3" aria-hidden="true" />
      )}

      {/* Draggable Floating Header Bar */}
      <div
        onMouseDown={handleMouseDownHeader}
        className={`flex items-center justify-between gap-2 pb-2.5 mb-3 border-b border-[#3b494c]/70 select-none ${
          isMobileViewport ? '' : 'cursor-move'
        }`}
      >
        <div className="flex items-center gap-1.5 text-xs text-[#bac9cc] min-w-0">
          {!isMobileViewport && <GripHorizontal className="w-3.5 h-3.5 text-[#849396] shrink-0" />}
          <span className="font-bold font-display text-[#e1e1ef]">{copy.title}</span>
          {lookupResult && (
            <>
              <span aria-hidden="true" className="text-[#3b494c]">·</span>
              <span className="font-semibold text-[#00e5ff] truncate">{lookupResult.partOfSpeech}</span>
            </>
          )}
        </div>

        <button
          type="button"
          onClick={onClose}
          aria-label={copy.closeLabel}
          className="p-1.5 text-[#bac9cc] hover:text-[#e1e1ef] hover:bg-[#282933] rounded-full transition-colors cursor-pointer shrink-0"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* Word Title & Action Buttons */}
      <div className="flex flex-wrap items-start justify-between gap-3 mb-3.5">
        <div className="min-w-0">
          <h3 className="text-xl font-bold font-display text-[#e1e1ef] flex flex-wrap items-baseline gap-1.5 break-words">
            <span>{lookupResult?.word || selectedWord}</span>
            {lookupResult?.reading && lookupResult.reading !== lookupResult.word && (
              <span className="text-sm font-medium text-[#00e5ff]">
                【{lookupResult.reading}】
              </span>
            )}
          </h3>
          <div className="flex flex-wrap items-center gap-2 text-xs text-[#bac9cc] mt-1">
            {lookupResult?.ipa && (
              <span className="font-mono-tabular text-[#c3f5ff] bg-[#0c0e17] border border-[#3b494c] px-2 py-0.5 rounded-full">
                {lookupResult.ipa}
              </span>
            )}
            {lookupResult?.romaji && (
              <span className="font-mono-tabular">({lookupResult.romaji})</span>
            )}
            {lookupResult?.lemma && lookupResult.lemma !== lookupResult.word && (
              <span>
                {copy.baseLabel} {lookupResult.lemma}
              </span>
            )}
          </div>
        </div>

        {lookupResult && (
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() =>
                handlePlayReferenceAudio(lookupResult.word, lookupResult.language)
              }
              disabled={isPlayingTts}
              className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold bg-[#282933] hover:bg-[#373943] text-[#e1e1ef] border border-[#3b494c] hover:border-[#00e5ff]/60 rounded-full transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
            >
              {isPlayingTts ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin text-[#00e5ff]" />
              ) : (
                <Volume2 className="w-3.5 h-3.5 text-[#00e5ff]" />
              )}
              <span>{copy.listen}</span>
            </button>

            <button
              type="button"
              onClick={() => onSaveWord(lookupResult)}
              className={`flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold rounded-full transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                isSaved
                  ? 'bg-[#92e700]/18 text-[#c2ff77] border border-[#92e700]/45'
                  : 'bg-[#00e5ff] hover:bg-[#3beeff] text-[#001f24]'
              }`}
            >
              {isSaved ? (
                <>
                  <BookmarkCheck className="w-3.5 h-3.5" />
                  <span>{copy.saved}</span>
                </>
              ) : (
                <>
                  <BookmarkPlus className="w-3.5 h-3.5" />
                  <span>{copy.save}</span>
                </>
              )}
            </button>
          </div>
        )}
      </div>

      {isLoading && (
        <div className="py-6 flex items-center justify-center gap-2 text-xs text-[#bac9cc]">
          <Loader2 className="w-4 h-4 animate-spin text-[#00e5ff]" />
          <span>{copy.loading(selectedWord || '')}</span>
        </div>
      )}

      {error && !isLoading && (
        <div role="alert" className="py-2 text-xs text-[#ffb4ab]">
          {error}
        </div>
      )}

      {ttsError && <div className="mb-2 text-xs text-[#ffb1c4]">{ttsError}</div>}

      {lookupResult && !isLoading && (
        <div className="space-y-3 text-xs">
          {lookupResult.contextualMeaning && (
            <div className="p-3 bg-[#00e5ff]/10 border border-[#00e5ff]/30 rounded-xl">
              <div className="font-semibold text-[#c3f5ff] mb-1 flex items-center gap-1.5">
                <Sparkles className="w-3.5 h-3.5 text-[#00e5ff]" />
                <span>{copy.meaningTitle}</span>
              </div>
              <p className="text-[#e1e1ef] leading-relaxed">
                {lookupResult.contextualMeaning}
              </p>
            </div>
          )}

          {lookupResult.dictionaryDefinitions?.length > 0 && (
            <div className="p-3 bg-[#0c0e17] border border-[#3b494c] rounded-xl">
              <div className="font-semibold text-[#e1e1ef] mb-1.5 flex items-center gap-1.5">
                <BookOpen className="w-3.5 h-3.5 text-[#00e5ff]" />
                <span>
                  {lookupResult.language === 'ja' ? copy.dictTitleJa : copy.dictTitleEn}
                </span>
              </div>
              <ul className="list-disc list-inside space-y-1 text-[#bac9cc]">
                {lookupResult.dictionaryDefinitions.map((def, i) => (
                  <li key={i} className="leading-relaxed">
                    {def}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {lookupResult.conversationExamples && lookupResult.conversationExamples.length > 0 ? (
            <div className="p-3 bg-[#0c0e17] border border-[#3b494c] rounded-xl">
              <div className="font-semibold text-[#c3f5ff] mb-1.5 flex items-center gap-1.5">
                <MessagesSquare className="w-3.5 h-3.5 text-[#00e5ff]" />
                <span>{copy.bilingualExamples}</span>
              </div>
              <div className="space-y-2.5">
                {lookupResult.conversationExamples.map((ex, i) => (
                  <div key={i} className="text-[#e1e1ef] pl-2.5 border-l-2 border-[#00e5ff]">
                    <div className="font-medium text-[#e1e1ef] leading-snug">
                      {ex.sentence}
                    </div>
                    {ex.translation && (
                      <div className="text-[11px] text-[#bac9cc] mt-0.5">
                        {ex.translation}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>
          ) : lookupResult.usageExample ? (
            <div className="p-3 bg-[#0c0e17] border border-[#3b494c] rounded-xl">
              <div className="font-semibold text-[#c3f5ff] mb-1 flex items-center gap-1.5">
                <MessagesSquare className="w-3.5 h-3.5 text-[#00e5ff]" />
                <span>{copy.usageExample}</span>
              </div>
              <div className="font-medium text-[#e1e1ef] leading-snug">
                {lookupResult.usageExample}
              </div>
              {lookupResult.usageExampleTranslation && (
                <div className="text-[11px] text-[#bac9cc] mt-0.5">
                  {lookupResult.usageExampleTranslation}
                </div>
              )}
            </div>
          ) : null}

          {(hasGenuinePitchAccent || lookupResult.pronunciationTip) && (
            <div className="p-3 bg-[#0c0e17] border border-[#3b494c] rounded-xl space-y-1.5 text-[11px]">
              {hasGenuinePitchAccent && (
                <div>
                  <span className="text-[#bac9cc] font-medium">
                    {lookupResult.language === 'ja' ? copy.pitchAccent : copy.stressPattern}
                  </span>
                  <span className="text-[#c2ff77] font-semibold">
                    {lookupResult.pitchAccent}
                  </span>
                </div>
              )}
              {lookupResult.pronunciationTip && (
                <div className="text-[#e1e1ef]">
                  <span className="text-[#bac9cc] font-medium">{copy.pronunciationTip}</span>
                  {lookupResult.pronunciationTip}
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
