import React, { useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Award,
  ChevronDown,
  ChevronUp,
  Info,
  Loader2,
  Play,
  RotateCcw,
  Volume2,
} from 'lucide-react';
import { ShadowingAssessmentReport, UiLocale } from '../types';

interface PerformanceReportProps {
  report: ShadowingAssessmentReport;
  locale?: UiLocale;
  onReplayOriginalSegment?: () => void;
  onRetryPractice?: () => void;
  onRetryCoaching?: () => void;
}

interface ReportCopy {
  headerTitle: string;
  modeListenRepeat: string;
  modeSimultaneous: string;
  demoTakeBadge: string;
  replayNativeAudio: string;
  practiceAgain: string;
  tierHallucination: string;
  tierHallucinationNote: string;
  tierTooShort: string;
  tierTooShortNote: string;
  tierNoSpeech: string;
  tierNoSpeechNote: string;
  tierLowQuality: string;
  tierLowQualityNote: string;
  tierHighMastery: string;
  tierHighMasteryNote: string;
  tierSolidFluency: string;
  tierNeedsPractice: string;
  tierZeroFallbackNote: string;
  clippingTitle: string;
  clippingBody: string;
  pillarAccuracy: string;
  pillarAccuracyBasis: string;
  pillarAccuracyDesc: string;
  pillarPronunciation: string;
  pillarPronunciationBasis: string;
  pillarPronunciationDescJa: string;
  pillarPronunciationDescEn: string;
  pillarFluency: string;
  pillarFluencyBasis: string;
  pillarFluencyDesc: (rate: number, target: number, unit: string) => string;
  pillarProsody: string;
  pillarProsodyBasis: string;
  pillarProsodyDescJa: string;
  pillarProsodyDescEn: string;
  telemetryTitle: string;
  speechRateLabel: string;
  articulationLabel: string;
  rmsEnergyLabel: string;
  pitchSpreadLabel: string;
  f0RangeLabel: string;
  unplannedPausesLabel: string;
  trailingLatencyTitle: string;
  trailingLatencyBody: (sec: string) => string;
  pitchContourAria: string;
  methodologySimultaneous: string;
  methodologyListenRepeat: string;
  hideMethodology: string;
  showMethodology: string;
  methodologyDetail: string;
  transcriptComparisonTitle: string;
  hideOriginalTarget: string;
  viewOriginalTarget: string;
  originalTargetLabel: string;
  legendTextSample: string;
  legendMatched: string;
  legendSpokenSample: string;
  legendCorrectSample: string;
  legendSubstituted: (count: number) => string;
  legendWordSample: string;
  legendOmitted: (count: number) => string;
  legendExtraSample: string;
  legendAdded: string;
  legendSelfRepair: string;
  legendSttNote: (count: number) => string;
  noSpokenWords: string;
  tooltipSubstituted: (word: string) => string;
  tooltipOmitted: (word: string) => string;
  tooltipExtra: string;
  tooltipSelfRepair: string;
  tooltipSttUncertain: string;
  replayYourRecording: string;
  recordingUnavailable: string;
  loadingTelemetryCoaching: string;
  loadingNativeCoaching: string;
  geminiNoticeTitle: string;
  showingDeterministicBelow: string;
  retryAiCoaching: string;
  regenerateInLocale: string;
  coachEncouragementTitle: string;
  sourceNativeAudio: string;
  sourceTelemetry: string;
  rhythmNotesTitle: string;
  pronunciationCoachingTitle: string;
  hearModel: string;
  hearInVideoClip: string;
  hearInVideoClipTitle: string;
  priorityLabel: string;
  severityHigh: string;
  severityMedium: string;
  severityLow: string;
  observedLabel: string;
  howToAdjustLabel: string;
  drillTitle: string;
  drillWhyTitle: string;
  drillWhyBody: string;
  drillStep1Title: string;
  drillStep1Prefix: string;
  drillStep1Suffix: string;
  drillStep2Title: string;
  drillStep2Prefix: string;
  drillStep2Suffix: string;
  drillStep3Title: string;
  drillStep3Body: string;
  nextStepsTitle: string;
  applyAndShadowAgain: string;
}

const REPORT_COPY: Record<UiLocale, ReportCopy> = {
  en: {
    headerTitle: 'AI Shadowing Evaluation',
    modeListenRepeat: 'Listen-Then-Repeat',
    modeSimultaneous: 'Simultaneous Mode',
    demoTakeBadge: 'Demo Take (Not Saved to Real Progress)',
    replayNativeAudio: 'Replay Native Audio',
    practiceAgain: 'Practice Again',
    tierHallucination: '⚠ Background Noise / Hallucination Filtered',
    tierHallucinationNote:
      'Speech recognition picked up background noise or a non-speech artifact instead of your target lines. Move closer to your mic and try again.',
    tierTooShort: '⚠ Recording Too Short',
    tierTooShortNote:
      'The recorded clip was shorter than the minimum target duration. Keep speaking through the full phrase before finishing.',
    tierNoSpeech: '✕ No Speech Detected',
    tierNoSpeechNote:
      'No clear voice signal was captured. Check your microphone input/permissions and speak at normal conversational volume.',
    tierLowQuality: '⚠ Low Audio Quality',
    tierLowQualityNote:
      'The audio stream could not be decoded cleanly. Check your microphone connection and try another take.',
    tierHighMastery: '✓ High Mastery · Strong Task Match',
    tierHighMasteryNote:
      'Strong reproduction and rhythm on this practice clip (task-specific checkpoint, not a generalized proficiency level).',
    tierSolidFluency: '● Solid Developing Fluency',
    tierNeedsPractice: '▲ Needs Targeted Practice',
    tierZeroFallbackNote:
      'No clear speech was detected in this recording. Check your microphone and try again.',
    clippingTitle: 'Microphone Clipping Detected:',
    clippingBody:
      'Your input signal peaked too high. Lower your microphone gain or step back 15–25 cm for cleaner acoustic scoring.',
    pillarAccuracy: 'Content Accuracy',
    pillarAccuracyBasis: 'Weighted Transcript Match',
    pillarAccuracyDesc:
      'Measures exact spoken words/morphemes against the script (unstressed function words weighted 0.5×; self-repairs unpenalized).',
    pillarPronunciation: 'Pronunciation',
    pillarPronunciationBasis: 'ASR- & Phonetic-Based Clarity',
    pillarPronunciationDescJa:
      'Evaluates kana articulation, long vowels (長音), double consonants (っ), and phonetic alignment clarity.',
    pillarPronunciationDescEn:
      'Evaluates Functional-Load and onset-weighted phoneme alignment clarity.',
    pillarFluency: 'Fluency & Pacing',
    pillarFluencyBasis: 'Articulation Rate + Continuity',
    pillarFluencyDesc: (rate, target, unit) =>
      `Your pace: ${rate} ${unit} (Target: ${target} ${unit}).`,
    pillarProsody: 'Prosody & Rhythm',
    pillarProsodyBasis: 'Semitone (ST) F0 & Rhythm Analysis',
    pillarProsodyDescJa:
      'Evaluates mora-timed cadence and speaker-normalized Semitone (ST) pitch movement.',
    pillarProsodyDescEn:
      'Evaluates speaker-normalized Semitone (ST) intonation spread, energy dynamics, and phrasing.',
    telemetryTitle: 'Acoustic Pitch (F0) & Energy Telemetry',
    speechRateLabel: 'Speech Rate:',
    articulationLabel: 'Articulation:',
    rmsEnergyLabel: 'RMS Energy:',
    pitchSpreadLabel: 'Pitch Spread:',
    f0RangeLabel: 'F0 Range:',
    unplannedPausesLabel: 'Unplanned Pauses:',
    trailingLatencyTitle: 'Trailing Duration Latency:',
    trailingLatencyBody: (sec) =>
      `Recording ran +${sec}s past the target clip span (factored into Fluency & Pacing).`,
    pitchContourAria: 'Pitch intonation contour bars',
    methodologySimultaneous:
      'Weighted composite (Simultaneous): 25% Content Accuracy · 20% Pronunciation · 30% Fluency · 25% Prosody',
    methodologyListenRepeat:
      'Weighted composite (Listen-Then-Repeat): 30% Content Accuracy · 30% Pronunciation · 20% Fluency · 20% Prosody',
    hideMethodology: 'Hide Assessment Notes',
    showMethodology: 'Assessment Methodology',
    methodologyDetail:
      'All four numeric scores are computed 100% deterministically from 16 kHz PCM acoustic telemetry (60–450 Hz Semitone F0 contour, RMS energy, syllable-normalized unplanned pauses, pure articulation rate), Functional Load word alignment, and mora segmentation. Qualitative pronunciation coaching is then generated asynchronously by Gemini (native audio listening for <= 5 min takes, or fast telemetry coaching for > 5 min takes).',
    transcriptComparisonTitle: 'Transcript Comparison',
    hideOriginalTarget: 'Hide Original Target',
    viewOriginalTarget: 'View Original Target',
    originalTargetLabel: 'Original Target: ',
    legendTextSample: 'text',
    legendMatched: 'Matched',
    legendSpokenSample: 'spoken',
    legendCorrectSample: '↑correct',
    legendSubstituted: (count) => `Substituted (${count}) · click`,
    legendWordSample: '↑word',
    legendOmitted: (count) => `Omitted (${count}) · click`,
    legendExtraSample: 'extra',
    legendAdded: 'Added',
    legendSelfRepair: 'Self-repair',
    legendSttNote: (count) => `STT Note (${count})`,
    noSpokenWords: 'No spoken words captured for comparison.',
    tooltipSubstituted: (w) => `Expected "${w}" — click to hear pronunciation`,
    tooltipOmitted: (w) => `Omitted "${w}" — click to hear pronunciation`,
    tooltipExtra: 'Extra word spoken',
    tooltipSelfRepair: 'Self-correction (no accuracy penalty)',
    tooltipSttUncertain: 'Possible STT artifact',
    replayYourRecording: 'Replay Your Recording:',
    recordingUnavailable: 'Recording audio unavailable for this session.',
    loadingTelemetryCoaching:
      'Generating fast Gemini Flash Lite coaching from your acoustic telemetry & word-diff hot spots (>5 min take)...',
    loadingNativeCoaching:
      'Listening to your audio with Gemini for phoneme, pitch accent & intonation drills...',
    geminiNoticeTitle: 'Gemini Coaching Notice:',
    showingDeterministicBelow: ' Showing deterministic acoustic coaching below.',
    retryAiCoaching: 'Retry AI Coaching',
    regenerateInLocale: 'Regenerate in English',
    coachEncouragementTitle: 'Coach Encouragement',
    sourceNativeAudio: 'Native Audio Listening (gemini-4-hydrogen)',
    sourceTelemetry: 'Fast Telemetry Coaching (gemini-3.1-flash-lite)',
    rhythmNotesTitle: 'Rhythm & Intonation Notes',
    pronunciationCoachingTitle: 'Specific Pronunciation & Articulation Coaching',
    hearModel: 'Hear Model',
    hearInVideoClip: 'Hear in Video Clip',
    hearInVideoClipTitle:
      'Hear this phrase in the original video clip for connected-speech coarticulation',
    priorityLabel: 'Priority:',
    severityHigh: 'HIGH',
    severityMedium: 'MEDIUM',
    severityLow: 'LOW',
    observedLabel: 'Observed: ',
    howToAdjustLabel: 'How to Adjust: ',
    drillTitle: '1-1-1 Phrase-Build Retry Drill (Recommended)',
    drillWhyTitle: 'Why this helps:',
    drillWhyBody:
      'Shadowing a long passage at full speed often repeats the same articulation slip. This 3-step micro-drill isolates your top missed word, connects it to its neighboring sounds (coarticulation), and then locks it back into natural sentence rhythm.',
    drillStep1Title: 'Isolated word (1×):',
    drillStep1Prefix: 'Click Hear Model and say the target word',
    drillStep1Suffix: 'clearly on its own.',
    drillStep2Title: 'Local phrase chunk (1×):',
    drillStep2Prefix: 'Say the short surrounding phrase',
    drillStep2Suffix: 'to practice smooth transitions into and out of the word.',
    drillStep3Title: 'Full sentence (1×):',
    drillStep3Body:
      'Click Hear in Video Clip and re-shadow the complete sentence smoothly at natural pace.',
    nextStepsTitle: 'Personalized Next Steps for Shadowing Fluency',
    applyAndShadowAgain: 'Apply Feedback & Shadow Again',
  },
  ja: {
    headerTitle: 'AI シャドーイング評価レポート',
    modeListenRepeat: 'リッスン＆リピート',
    modeSimultaneous: '同時シャドーイング',
    demoTakeBadge: 'デモ録音（学習履歴には保存されません）',
    replayNativeAudio: 'お手本音声を再生',
    practiceAgain: 'もう一度練習する',
    tierHallucination: '⚠ 背景ノイズ・誤認識を検出',
    tierHallucinationNote:
      'お手本の発話ではなく背景ノイズや無関係な音が認識されました。マイクに近づいて静かな環境で再試行してください。',
    tierTooShort: '⚠ 録音が短すぎます',
    tierTooShortNote:
      '録音が目標の最短時間より短かったです。フレーズ全体を最後まで発話してから停止してください。',
    tierNoSpeech: '✕ 音声が検出されませんでした',
    tierNoSpeechNote:
      '明瞭な音声信号が取得できませんでした。マイクの入力設定と権限を確認し、通常の声量で話してください。',
    tierLowQuality: '⚠ 音声品質が低すぎます',
    tierLowQualityNote:
      '録音データを正常に解析できませんでした。マイクの接続を確認して再度録音してください。',
    tierHighMastery: '✓ 高い完成度・お手本に非常に近い再現',
    tierHighMasteryNote:
      'この練習区間での再現性とリズムが非常に優れています（課題単位の指標であり、総合語学力ではありません）。',
    tierSolidFluency: '● 安定した流暢さ（着実に上達中）',
    tierNeedsPractice: '▲ 重点練習をおすすめ',
    tierZeroFallbackNote:
      '明瞭な発話が検出されませんでした。マイクを確認してもう一度お試しください。',
    clippingTitle: 'マイクの音割れ（クリッピング）を検出：',
    clippingBody:
      '入力音量が大きすぎます。マイク感度を少し下げるか、15〜25cm離れて話すと音響スコアがより正確になります。',
    pillarAccuracy: '内容の正確さ',
    pillarAccuracyBasis: '重み付きスクリプト一致率',
    pillarAccuracyDesc:
      'お手本との語句・形態素の一致度を評価します（機能語は0.5倍、自然な言い直しは減点なし）。',
    pillarPronunciation: '発音の明瞭さ',
    pillarPronunciationBasis: '音声認識・音素アライメント評価',
    pillarPronunciationDescJa:
      '仮名の調音、長音、促音（っ）、および音素の明瞭さを評価します。',
    pillarPronunciationDescEn:
      '機能負担量と語頭子音を重視した音素アライメントの明瞭さを評価します。',
    pillarFluency: '流暢さ・ペース',
    pillarFluencyBasis: '発話速度＋連続性',
    pillarFluencyDesc: (rate, target, unit) =>
      `あなたの速度：${rate} ${unit}（目標：${target} ${unit}）`,
    pillarProsody: '韻律・リズム',
    pillarProsodyBasis: '半音（ST）F0・リズム解析',
    pillarProsodyDescJa: 'モーラ拍のリズムと個人差を補正した半音（ST）ピッチ変化を評価します。',
    pillarProsodyDescEn:
      '個人差を補正した半音（ST）イントネーション幅、強弱変化、区切りを評価します。',
    telemetryTitle: '音響ピッチ（F0）・エネルギー計測',
    speechRateLabel: '発話速度：',
    articulationLabel: '調音速度：',
    rmsEnergyLabel: 'RMS 音量：',
    pitchSpreadLabel: '音程幅：',
    f0RangeLabel: 'F0 範囲：',
    unplannedPausesLabel: '意図しない停止：',
    trailingLatencyTitle: '終了時の遅延：',
    trailingLatencyBody: (sec) =>
      `お手本区間より +${sec}秒 長く録音されました（流暢さ・ペースに反映されています）。`,
    pitchContourAria: 'ピッチイントネーション波形バー',
    methodologySimultaneous:
      '加重配分（同時シャドーイング）：内容 25%・発音 20%・流暢さ 30%・韻律 25%',
    methodologyListenRepeat:
      '加重配分（リッスン＆リピート）：内容 30%・発音 30%・流暢さ 20%・韻律 20%',
    hideMethodology: '評価ロジックを閉じる',
    showMethodology: '評価ロジックを見る',
    methodologyDetail:
      '4つの数値スコアはすべて16 kHz PCM音響データ（60〜450 Hz 半音F0推移、RMS音量、意図しない停止回数、純粋調音速度）と語句アライメントから100%決定論的に算出されます。その後、Geminiが発音コーチングを非同期生成します（5分以下は音声直接リスニング、5分超は高速音響データ分析）。',
    transcriptComparisonTitle: 'スクリプト比較',
    hideOriginalTarget: 'お手本全文を隠す',
    viewOriginalTarget: 'お手本全文を表示',
    originalTargetLabel: 'お手本テキスト：',
    legendTextSample: '語句',
    legendMatched: '一致',
    legendSpokenSample: '発話',
    legendCorrectSample: '↑正解',
    legendSubstituted: (count) => `言い間違い（${count}）・クリックで再生`,
    legendWordSample: '↑抜け',
    legendOmitted: (count) => `抜け（${count}）・クリックで再生`,
    legendExtraSample: '余分',
    legendAdded: '追加',
    legendSelfRepair: '言い直し',
    legendSttNote: (count) => `認識揺れ（${count}）`,
    noSpokenWords: '比較できる発話テキストが取得されませんでした。',
    tooltipSubstituted: (w) => `正解は「${w}」— クリックで発音を聞く`,
    tooltipOmitted: (w) => `「${w}」が抜けています — クリックで発音を聞く`,
    tooltipExtra: '余分な語が含まれています',
    tooltipSelfRepair: '自然な言い直し（減点なし）',
    tooltipSttUncertain: '音声認識の揺れの可能性',
    replayYourRecording: '自分の録音を再生：',
    recordingUnavailable: 'このセッションの録音音声は利用できません。',
    loadingTelemetryCoaching:
      '音響データと語句のズレから Gemini Flash Lite の高速指導を生成中（5分超セッション）…',
    loadingNativeCoaching:
      'Gemini が録音音声を直接聴き、音素・アクセント・抑揚の指導を作成中…',
    geminiNoticeTitle: 'Gemini 指導のお知らせ：',
    showingDeterministicBelow: ' 下に音響データに基づく基本指導を表示しています。',
    retryAiCoaching: 'AI 指導を再試行',
    regenerateInLocale: '日本語で再生成',
    coachEncouragementTitle: 'コーチからの一言',
    sourceNativeAudio: '音声直接リスニング指導 (gemini-4-hydrogen)',
    sourceTelemetry: '高速音響データ指導 (gemini-3.1-flash-lite)',
    rhythmNotesTitle: 'リズム・イントネーションのポイント',
    pronunciationCoachingTitle: '発音・調音の個別コーチング',
    hearModel: 'お手本を聞く',
    hearInVideoClip: '動画クリップで聞く',
    hearInVideoClipTitle: '元の動画クリップ内で自然な音のつながりを確認する',
    priorityLabel: '優先度：',
    severityHigh: '高',
    severityMedium: '中',
    severityLow: '低',
    observedLabel: '観察ポイント：',
    howToAdjustLabel: '改善のコツ：',
    drillTitle: '1-1-1 フレーズ構築リトライ練習（おすすめ）',
    drillWhyTitle: 'この練習が効果的な理由：',
    drillWhyBody:
      '長い文を最初から通常速度で繰り返すと、同じ発音ミスを反復しがちです。この3ステップ練習で、つまずいた語を単独で確認→前後の音のつながりを定着→文全体のリズムに戻します。',
    drillStep1Title: '単語単体（1回）：',
    drillStep1Prefix: '「お手本を聞く」を押し、対象語',
    drillStep1Suffix: 'をはっきり単体で発音します。',
    drillStep2Title: '前後の短い塊（1回）：',
    drillStep2Prefix: '周囲の短いフレーズ',
    drillStep2Suffix: 'を続け、前後の音のつながりを滑らかにします。',
    drillStep3Title: '文全体（1回）：',
    drillStep3Body:
      '「動画クリップで聞く」を再生し、自然なスピードで文全体をもう一度シャドーイングしましょう。',
    nextStepsTitle: '次のステップ（流暢さアップの提案）',
    applyAndShadowAgain: '改善点を意識してもう一度録音',
  },
  'zh-Hant': {
    headerTitle: 'AI 跟讀評估分析報告',
    modeListenRepeat: '聽完複誦模式',
    modeSimultaneous: '同步跟讀模式',
    demoTakeBadge: '示範錄音（不計入正式學習進度）',
    replayNativeAudio: '重播原音片段',
    practiceAgain: '再次練習',
    tierHallucination: '⚠ 已過濾背景噪音／誤辨識內容',
    tierHallucinationNote:
      '語音辨識擷取到的是背景雜音或非目標語句。請靠近麥克風並在較安靜的環境下重新錄製。',
    tierTooShort: '⚠ 錄音時間過短',
    tierTooShortNote: '錄音長度短於目標句的最短時間，請完整唸完該片段後再結束錄音。',
    tierNoSpeech: '✕ 未偵測到清晰人聲',
    tierNoSpeechNote:
      '未收到清晰的語音訊號。請檢查麥克風輸入裝置與權限，並以自然交談音量朗讀。',
    tierLowQuality: '⚠ 音訊品質不佳',
    tierLowQualityNote: '無法正常解析這段錄音，請確認麥克風連線後再重新錄製一次。',
    tierHighMastery: '✓ 高度掌握・與原音極為貼近',
    tierHighMasteryNote:
      '本次練習片段的還原度與節奏表現相當出色（此為單次任務檢核分數，非整體語言檢定等級）。',
    tierSolidFluency: '● 流暢度穩步提升中',
    tierNeedsPractice: '▲ 建議針對弱項加強練習',
    tierZeroFallbackNote: '這段錄音未偵測到清晰語音，請檢查麥克風後重試。',
    clippingTitle: '偵測到麥克風爆音（削波）：',
    clippingBody:
      '輸入音量峰值過高，建議調低麥克風增益或保持約 15–25 公分距離，讓聲學評分更準確。',
    pillarAccuracy: '內容準確度',
    pillarAccuracyBasis: '加權逐字稿比對',
    pillarAccuracyDesc:
      '比對實際唸出的字詞與原稿差異（虛詞權重 0.5 倍；自然自我修正不扣分）。',
    pillarPronunciation: '發音清晰度',
    pillarPronunciationBasis: '語音辨識與音素清晰評估',
    pillarPronunciationDescJa:
      '評估假名咬字、長音、促音（っ）與語音對齊清晰度。',
    pillarPronunciationDescEn: '評估核心音素負荷與字首輔音的咬字清晰度。',
    pillarFluency: '流暢度與語速',
    pillarFluencyBasis: '發音速率＋連貫度',
    pillarFluencyDesc: (rate, target, unit) =>
      `你的語速：${rate} ${unit}（目標：${target} ${unit}）。`,
    pillarProsody: '語調與節奏',
    pillarProsodyBasis: '半音（ST）基頻與節奏分析',
    pillarProsodyDescJa: '評估拍節（Mora）均勻度與跨性別標準化的半音（ST）音高變化。',
    pillarProsodyDescEn: '評估標準化半音（ST）語調起伏、音量動態與意群斷句。',
    telemetryTitle: '聲學基頻（F0）與能量指標',
    speechRateLabel: '語速：',
    articulationLabel: '純發音速率：',
    rmsEnergyLabel: 'RMS 音量：',
    pitchSpreadLabel: '音高變化幅：',
    f0RangeLabel: 'F0 音域：',
    unplannedPausesLabel: '非預期停頓：',
    trailingLatencyTitle: '句尾延遲時間：',
    trailingLatencyBody: (sec) =>
      `錄音比目標片段多延續了 +${sec} 秒（已計入流暢度與語速評估）。`,
    pitchContourAria: '音高語調曲線圖',
    methodologySimultaneous:
      '加權比例（同步跟讀）：內容準確 25% · 發音清晰 20% · 流暢度 30% · 語調節奏 25%',
    methodologyListenRepeat:
      '加權比例（聽完複誦）：內容準確 30% · 發音清晰 30% · 流暢度 20% · 語調節奏 20%',
    hideMethodology: '收合評分說明',
    showMethodology: '查看評分方法',
    methodologyDetail:
      '四項數值分數均由 16 kHz PCM 聲學指標（60–450 Hz 半音 F0 曲線、RMS 能量、非預期停頓與純發音速率）及字詞對齊 100% 確定性計算；定性發音指導則由 Gemini 非同步生成（5 分鐘以內直接聆聽原音，超過 5 分鐘則以聲學指標快速分析）。',
    transcriptComparisonTitle: '逐字稿比對',
    hideOriginalTarget: '隱藏原文對照',
    viewOriginalTarget: '顯示原文對照',
    originalTargetLabel: '目標原文：',
    legendTextSample: '字詞',
    legendMatched: '吻合',
    legendSpokenSample: '唸成',
    legendCorrectSample: '↑原詞',
    legendSubstituted: (count) => `替換／誤唸（${count}）· 點擊聽發音`,
    legendWordSample: '↑漏詞',
    legendOmitted: (count) => `漏唸（${count}）· 點擊聽發音`,
    legendExtraSample: '多唸',
    legendAdded: '多出字詞',
    legendSelfRepair: '自我修正',
    legendSttNote: (count) => `辨識待確認（${count}）`,
    noSpokenWords: '尚未擷取到可供比對的語音文字。',
    tooltipSubstituted: (w) => `原詞應為「${w}」— 點擊聆聽示範發音`,
    tooltipOmitted: (w) => `漏唸「${w}」— 點擊聆聽示範發音`,
    tooltipExtra: '多唸的字詞',
    tooltipSelfRepair: '自然自我修正（不扣分）',
    tooltipSttUncertain: '可能為語音辨識誤差',
    replayYourRecording: '回放你的錄音：',
    recordingUnavailable: '此筆練習紀錄無法播放錄音檔。',
    loadingTelemetryCoaching:
      '正在透過 Gemini Flash Lite 依據聲學指標與差異詞生成快速指導（超過 5 分鐘錄音）…',
    loadingNativeCoaching:
      'Gemini 正在直接聆聽你的錄音，分析音素、重音／高低音調與語調細節…',
    geminiNoticeTitle: 'Gemini 指導提示：',
    showingDeterministicBelow: ' 下方已先為你顯示聲學基礎指導。',
    retryAiCoaching: '重試 AI 指導',
    regenerateInLocale: '以繁體中文重新生成指導',
    coachEncouragementTitle: '教練鼓勵與總評',
    sourceNativeAudio: '原生音訊聆聽指導 (gemini-4-hydrogen)',
    sourceTelemetry: '快速聲學指標指導 (gemini-3.1-flash-lite)',
    rhythmNotesTitle: '節奏與語調重點觀察',
    pronunciationCoachingTitle: '個別字詞發音與咬字指導',
    hearModel: '聽示範發音',
    hearInVideoClip: '聽原片語境',
    hearInVideoClipTitle: '在原影片片段中聆聽此短語的自然連音與語調',
    priorityLabel: '優先級：',
    severityHigh: '高',
    severityMedium: '中',
    severityLow: '低',
    observedLabel: '觀察到的問題：',
    howToAdjustLabel: '調整方式：',
    drillTitle: '1-1-1 短語建構重練法（推薦）',
    drillWhyTitle: '為什麼這招有效：',
    drillWhyBody:
      '整段直接原速重唸往往會重複同一個發音失誤。這套 3 步驟微訓練先單獨修正最常漏唸或誤唸的字，再接上前後字練習連音，最後放回完整句子鎖定自然節奏。',
    drillStep1Title: '單字定位（1 次）：',
    drillStep1Prefix: '點擊「聽示範發音」，清楚單唸目標字',
    drillStep1Suffix: '一次。',
    drillStep2Title: '局部短語（1 次）：',
    drillStep2Prefix: '唸出前後相連的短語片段',
    drillStep2Suffix: '，練習進出該字的流暢連音。',
    drillStep3Title: '完整句子（1 次）：',
    drillStep3Body: '點擊「聽原片語境」，再以自然語速順暢重唸整句。',
    nextStepsTitle: '個人化跟讀流暢度精進建議',
    applyAndShadowAgain: '套用建議並再練一次',
  },
  'zh-Hans': {
    headerTitle: 'AI 跟读评估分析报告',
    modeListenRepeat: '听完复诵模式',
    modeSimultaneous: '同步跟读模式',
    demoTakeBadge: '示范录音（不计入正式学习进度）',
    replayNativeAudio: '重播原音片段',
    practiceAgain: '再次练习',
    tierHallucination: '⚠ 已过滤背景噪音／误识别内容',
    tierHallucinationNote:
      '语音识别捕获到的是背景杂音或非目标语句。请靠近麦克风并在较安静的环境下重新录制。',
    tierTooShort: '⚠ 录音时间过短',
    tierTooShortNote: '录音长度短于目标句的最短时间，请完整读完该片段后再结束录音。',
    tierNoSpeech: '✕ 未检测到清晰人声',
    tierNoSpeechNote:
      '未收到清晰的语音信号。请检查麦克风输入设备与权限，并以自然交谈音量朗读。',
    tierLowQuality: '⚠ 音频质量不佳',
    tierLowQualityNote: '无法正常解析这段录音，请确认麦克风连接后再重新录制一次。',
    tierHighMastery: '✓ 高度掌握・与原音极为贴近',
    tierHighMasteryNote:
      '本次练习片段的还原度与节奏表现相当出色（此为单次任务检核分数，非整体语言水平等级）。',
    tierSolidFluency: '● 流畅度稳步提升中',
    tierNeedsPractice: '▲ 建议针对弱项加强练习',
    tierZeroFallbackNote: '这段录音未检测到清晰语音，请检查麦克风后重试。',
    clippingTitle: '检测到麦克风爆音（削波）：',
    clippingBody:
      '输入音量峰值过高，建议调低麦克风增益或保持约 15–25 厘米距离，让声学评分更准确。',
    pillarAccuracy: '内容准确度',
    pillarAccuracyBasis: '加权逐字稿比对',
    pillarAccuracyDesc:
      '比对实际读出的字词与原稿差异（虚词权重 0.5 倍；自然自我修正不扣分）。',
    pillarPronunciation: '发音清晰度',
    pillarPronunciationBasis: '语音识别与音素清晰评估',
    pillarPronunciationDescJa: '评估假名咬字、长音、促音（っ）与语音对齐清晰度。',
    pillarPronunciationDescEn: '评估核心音素负荷与字首辅音的咬字清晰度。',
    pillarFluency: '流畅度与语速',
    pillarFluencyBasis: '发音速率＋连贯度',
    pillarFluencyDesc: (rate, target, unit) =>
      `你的语速：${rate} ${unit}（目标：${target} ${unit}）。`,
    pillarProsody: '语调与节奏',
    pillarProsodyBasis: '半音（ST）基频与节奏分析',
    pillarProsodyDescJa: '评估拍节（Mora）均匀度与跨性别标准化的半音（ST）音高变化。',
    pillarProsodyDescEn: '评估标准化半音（ST）语调起伏、音量动态与意群断句。',
    telemetryTitle: '声学基频（F0）与能量指标',
    speechRateLabel: '语速：',
    articulationLabel: '纯发音速率：',
    rmsEnergyLabel: 'RMS 音量：',
    pitchSpreadLabel: '音高变化幅：',
    f0RangeLabel: 'F0 音域：',
    unplannedPausesLabel: '非预期停顿：',
    trailingLatencyTitle: '句尾延迟时间：',
    trailingLatencyBody: (sec) =>
      `录音比目标片段多延续了 +${sec} 秒（已计入流畅度与语速评估）。`,
    pitchContourAria: '音高语调曲线图',
    methodologySimultaneous:
      '加权比例（同步跟读）：内容准确 25% · 发音清晰 20% · 流畅度 30% · 语调节奏 25%',
    methodologyListenRepeat:
      '加权比例（听完复诵）：内容准确 30% · 发音清晰 30% · 流畅度 20% · 语调节奏 20%',
    hideMethodology: '收起评分说明',
    showMethodology: '查看评分方法',
    methodologyDetail:
      '四项数值分数均由 16 kHz PCM 声学指标（60–450 Hz 半音 F0 曲线、RMS 能量、非预期停顿与纯发音速率）及字词对齐 100% 确定性计算；定性发音指导则由 Gemini 异步生成（5 分钟以内直接聆听原音，超过 5 分钟则以声学指标快速分析）。',
    transcriptComparisonTitle: '逐字稿比对',
    hideOriginalTarget: '隐藏原文对照',
    viewOriginalTarget: '显示原文对照',
    originalTargetLabel: '目标原文：',
    legendTextSample: '字词',
    legendMatched: '吻合',
    legendSpokenSample: '读成',
    legendCorrectSample: '↑原词',
    legendSubstituted: (count) => `替换／误读（${count}）· 点击听发音`,
    legendWordSample: '↑漏词',
    legendOmitted: (count) => `漏读（${count}）· 点击听发音`,
    legendExtraSample: '多读',
    legendAdded: '多出字词',
    legendSelfRepair: '自我修正',
    legendSttNote: (count) => `识别待确认（${count}）`,
    noSpokenWords: '尚未捕获到可供比对的语音文字。',
    tooltipSubstituted: (w) => `原词应为「${w}」— 点击聆听示范发音`,
    tooltipOmitted: (w) => `漏读「${w}」— 点击聆听示范发音`,
    tooltipExtra: '多读的字词',
    tooltipSelfRepair: '自然自我修正（不扣分）',
    tooltipSttUncertain: '可能为语音识别误差',
    replayYourRecording: '回放你的录音：',
    recordingUnavailable: '此条练习记录无法播放录音文件。',
    loadingTelemetryCoaching:
      '正在通过 Gemini Flash Lite 依据声学指标与差异词生成快速指导（超过 5 分钟录音）…',
    loadingNativeCoaching:
      'Gemini 正在直接聆听你的录音，分析音素、重音／高低音调与语调细节…',
    geminiNoticeTitle: 'Gemini 指导提示：',
    showingDeterministicBelow: ' 下方已先为你显示声学基础指导。',
    retryAiCoaching: '重试 AI 指导',
    regenerateInLocale: '以简体中文重新生成指导',
    coachEncouragementTitle: '教练鼓励与总评',
    sourceNativeAudio: '原生音频聆听指导 (gemini-4-hydrogen)',
    sourceTelemetry: '快速声学指标指导 (gemini-3.1-flash-lite)',
    rhythmNotesTitle: '节奏与语调重点观察',
    pronunciationCoachingTitle: '个别字词发音与咬字指导',
    hearModel: '听示范发音',
    hearInVideoClip: '听原片语境',
    hearInVideoClipTitle: '在原视频片段中聆听此短语的自然连读与语调',
    priorityLabel: '优先级：',
    severityHigh: '高',
    severityMedium: '中',
    severityLow: '低',
    observedLabel: '观察到的问题：',
    howToAdjustLabel: '调整方式：',
    drillTitle: '1-1-1 短语构建重练法（推荐）',
    drillWhyTitle: '为什么这招有效：',
    drillWhyBody:
      '整段直接原速重读往往会重复同一个发音失误。这套 3 步骤微训练先单独修正最常漏读或误读的字，再接上前后字练习连读，最后放回完整句子锁定自然节奏。',
    drillStep1Title: '单词定位（1 次）：',
    drillStep1Prefix: '点击「听示范发音」，清楚单读目标字',
    drillStep1Suffix: '一次。',
    drillStep2Title: '局部短语（1 次）：',
    drillStep2Prefix: '读出前后相连的短语片段',
    drillStep2Suffix: '，练习进出该字的流畅连读。',
    drillStep3Title: '完整句子（1 次）：',
    drillStep3Body: '点击「听原片语境」，再以自然语速顺畅重读整句。',
    nextStepsTitle: '个性化跟读流畅度精进建议',
    applyAndShadowAgain: '应用建议并再练一次',
  },
};

export const PerformanceReport: React.FC<PerformanceReportProps> = ({
  report,
  locale = 'en',
  onReplayOriginalSegment,
  onRetryPractice,
  onRetryCoaching,
}) => {
  const copy = REPORT_COPY[locale] || REPORT_COPY.en;
  const [playingWord, setPlayingWord] = useState<string | null>(null);
  const [showMethodology, setShowMethodology] = useState(false);
  const [showOriginalTarget, setShowOriginalTarget] = useState(false);

  const handlePlayWordTts = async (word: string) => {
    if (playingWord) return;
    setPlayingWord(word);
    try {
      const res = await fetch('/api/tts/pronounce', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: word, language: report.language }),
      });
      const data = await res.json();
      if (res.ok && data.audioBase64) {
        const audio = new Audio(`data:${data.mimeType || 'audio/wav'};base64,${data.audioBase64}`);
        audio.onended = () => setPlayingWord(null);
        audio.onerror = () => setPlayingWord(null);
        await audio.play();
      } else {
        setPlayingWord(null);
      }
    } catch {
      if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
        try {
          const u = new SpeechSynthesisUtterance(word);
          u.lang = report.language === 'ja' ? 'ja-JP' : 'en-US';
          u.onend = () => setPlayingWord(null);
          u.onerror = () => setPlayingWord(null);
          window.speechSynthesis.speak(u);
          return;
        } catch {
          // Ignore
        }
      }
      setPlayingWord(null);
    }
  };

  const assessmentStatus = report.assessmentStatus;
  const isClipped = Boolean(report.isClipped ?? report.metrics?.isClipped);
  const f0StdSt = report.f0StdSt ?? report.metrics?.f0StdSt;
  const durationLatencySec =
    report.durationLatencySec ?? report.metrics?.durationLatencySec;
  const articulationRateValue =
    report.articulationRateValue ?? report.metrics?.articulationRateValue;
  const unplannedPauseCount =
    report.unplannedPauseCount ?? report.metrics?.unplannedPauseCount;
  const repairCount =
    report.repairCount ??
    report.metrics?.repairCount ??
    report.wordDiff.filter((t) => t.status === 'self_repair').length;

  const getScoreTierLabel = (score: number, status?: string) => {
    if (status === 'hallucination_filtered') {
      return {
        text: copy.tierHallucination,
        color: 'text-[#ffb1c4] bg-[#b20055]/25 border-[#ffb1c4]/40',
        note: copy.tierHallucinationNote,
      };
    }
    if (status === 'too_short') {
      return {
        text: copy.tierTooShort,
        color: 'text-[#ffb1c4] bg-[#b20055]/25 border-[#ffb1c4]/40',
        note: copy.tierTooShortNote,
      };
    }
    if (status === 'no_speech' || status === 'no_speech_detected' || status === 'silent_recording') {
      return {
        text: copy.tierNoSpeech,
        color: 'text-[#ffb4ab] bg-[#93000a]/30 border-[#ffb4ab]/40',
        note: copy.tierNoSpeechNote,
      };
    }
    if (status === 'decode_error' || status === 'low_audio_quality' || status === 'invalid_audio') {
      return {
        text: copy.tierLowQuality,
        color: 'text-[#ffb1c4] bg-[#b20055]/25 border-[#ffb1c4]/40',
        note: copy.tierLowQualityNote,
      };
    }
    if (score >= 88) {
      return {
        text: copy.tierHighMastery,
        color: 'text-[#c2ff77] bg-[#92e700]/15 border-[#92e700]/45',
        note: copy.tierHighMasteryNote,
      };
    }
    if (score >= 72) {
      return {
        text: copy.tierSolidFluency,
        color: 'text-[#c3f5ff] bg-[#00e5ff]/15 border-[#00e5ff]/45',
        note: undefined,
      };
    }
    if (score > 0) {
      return {
        text: copy.tierNeedsPractice,
        color: 'text-[#ffb1c4] bg-[#b20055]/25 border-[#ffb1c4]/40',
        note: undefined,
      };
    }
    return {
      text: copy.tierNoSpeech,
      color: 'text-[#ffb4ab] bg-[#93000a]/30 border-[#ffb4ab]/40',
      note: copy.tierZeroFallbackNote,
    };
  };

  const tier = getScoreTierLabel(report.overallScore, assessmentStatus);
  const isDiagnosticHardGate =
    Boolean(
      assessmentStatus &&
        [
          'hallucination_filtered',
          'too_short',
          'no_speech',
          'no_speech_detected',
          'silent_recording',
          'decode_error',
          'low_audio_quality',
          'invalid_audio',
        ].includes(assessmentStatus)
    ) || report.overallScore <= 0;
  const replayAudioSrc =
    report.audioDataUrl ||
    report.audioUrl ||
    (report.recordingId ? `/api/audio/${encodeURIComponent(report.recordingId)}` : undefined);

  const pillars = [
    {
      label: copy.pillarAccuracy,
      score: report.accuracyScore ?? report.dimensions.contentAccuracy,
      basis: copy.pillarAccuracyBasis,
      desc: copy.pillarAccuracyDesc,
    },
    {
      label: copy.pillarPronunciation,
      score: report.pronunciationScore ?? report.dimensions.pronunciation,
      basis: copy.pillarPronunciationBasis,
      desc:
        report.language === 'ja'
          ? copy.pillarPronunciationDescJa
          : copy.pillarPronunciationDescEn,
    },
    {
      label: copy.pillarFluency,
      score: report.fluencyScore ?? report.dimensions.fluency,
      basis: copy.pillarFluencyBasis,
      desc: copy.pillarFluencyDesc(
        Math.round(report.speechRateWpm ?? report.metrics.speechRateValue),
        Math.round(report.metrics.targetRateValue),
        report.metrics.speechRateUnit
      ),
    },
    {
      label: copy.pillarProsody,
      score: report.prosodyScore ?? report.dimensions.prosody,
      basis: copy.pillarProsodyBasis,
      desc:
        report.language === 'ja'
          ? copy.pillarProsodyDescJa
          : copy.pillarProsodyDescEn,
    },
  ];

  const formatRetryChunk = (): string | null => {
    const raw = (report.recommendedRetryText || '').trim();
    if (!raw) return null;
    const isJa = report.language === 'ja';
    const maxLen = isJa ? 36 : 80;
    if (raw.length <= maxLen) return raw;

    const topWord = report.pronunciationFeedback?.[0]?.targetWord?.trim();
    if (topWord) {
      if (isJa) {
        const idx = raw.indexOf(topWord);
        if (idx >= 0) {
          const start = Math.max(0, idx - 3);
          const end = Math.min(raw.length, idx + topWord.length + 3);
          return raw.slice(start, end).trim();
        }
        return topWord;
      }
      const words = raw.split(/\s+/);
      const pos = words.findIndex((w) => w.toLowerCase().includes(topWord.toLowerCase()));
      if (pos >= 0) {
        return words.slice(Math.max(0, pos - 1), Math.min(words.length, pos + 2)).join(' ');
      }
      return topWord;
    }

    if (isJa) {
      return `${raw.slice(0, 24).trim()}…`;
    }
    const words = raw.split(/\s+/);
    return `${words.slice(0, 6).join(' ').slice(0, maxLen).trim()}…`;
  };

  const retryChunk = formatRetryChunk();
  const topDrillWord = report.pronunciationFeedback?.[0]?.targetWord?.trim();

  // Normalize pitchContour bars (max 48 bars for clean rendering)
  const contourValues = (report.pitchContour || []).filter(
    (v) => typeof v === 'number' && Number.isFinite(v) && v > 0
  );
  const sampledContour =
    contourValues.length > 48
      ? Array.from({ length: 48 }, (_, i) =>
          contourValues[Math.floor((i / 48) * contourValues.length)]
        )
      : contourValues;
  const maxPitch = sampledContour.length > 0 ? Math.max(...sampledContour, 1) : 1;
  const minPitch = sampledContour.length > 0 ? Math.min(...sampledContour) : 0;
  const pitchRange = Math.max(10, maxPitch - minPitch);

  const severityLabel = (sev?: string) => {
    if (sev === 'high') return copy.severityHigh;
    if (sev === 'low') return copy.severityLow;
    return copy.severityMedium;
  };

  const canRegenerateInSelectedLocale = Boolean(
    onRetryCoaching &&
      !isDiagnosticHardGate &&
      report.coachingStatus !== 'pending' &&
      report.coachingStatus !== 'loading' &&
      (report.uiLocale || 'en') !== locale
  );

  return (
    <div className="bg-[#1d1f29] border border-[#3b494c] rounded-2xl p-5 sm:p-6 space-y-5">
      {/* Section A: Overall Performance Score & Next Steps */}
      <div className="flex flex-wrap items-start justify-between gap-4 pb-5 border-b border-[#3b494c]/80">
        <div className="space-y-2 min-w-0">
          <div className="flex flex-wrap items-center gap-2 text-xs text-[#bac9cc]">
            <Award className="w-4 h-4 text-[#00e5ff] shrink-0" />
            <span className="font-semibold text-[#e1e1ef]">{copy.headerTitle}</span>
            <span aria-hidden="true" className="text-[#3b494c]">·</span>
            <span className="px-2.5 py-0.5 rounded-full bg-[#282933] border border-[#3b494c] text-[11px] font-medium text-[#c3f5ff]">
              {report.mode === 'listen_repeat'
                ? copy.modeListenRepeat
                : copy.modeSimultaneous}
            </span>
            {report.isDemo && (
              <span className="px-2.5 py-0.5 rounded-full bg-[#b20055]/25 text-[#ffb1c4] border border-[#ffb1c4]/40 font-semibold text-[11px]">
                {copy.demoTakeBadge}
              </span>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <span className="text-4xl font-bold font-display font-mono-tabular text-[#00e5ff] tracking-tight">
              {Math.round(report.overallScore)}
              <span className="text-lg font-normal text-[#849396] ml-0.5">/100</span>
            </span>
            <span
              className={`px-3 py-1 rounded-full border text-xs font-bold ${tier.color}`}
              title={tier.note}
            >
              {tier.text}
            </span>
          </div>
          {tier.note && !isDiagnosticHardGate && (
            <p className="text-[11px] text-[#c2ff77] font-medium">{tier.note}</p>
          )}
          <p className="text-xs text-[#bac9cc] max-w-2xl leading-relaxed">
            {report.scoreExplanation}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={onReplayOriginalSegment}
            disabled={!onReplayOriginalSegment}
            className="flex items-center gap-1.5 px-4 py-2 text-xs font-semibold bg-[#282933] hover:bg-[#373943] text-[#e1e1ef] border border-[#3b494c] hover:border-[#00e5ff]/60 rounded-full transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Play className="w-3.5 h-3.5 text-[#00e5ff] fill-current" />
            <span>{copy.replayNativeAudio}</span>
          </button>

          <button
            type="button"
            onClick={onRetryPractice}
            disabled={!onRetryPractice}
            className="echo-primary flex items-center gap-1.5 text-xs font-bold whitespace-nowrap shrink-0 cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span>{copy.practiceAgain}</span>
          </button>
        </div>
      </div>

      {/* Step 0 Diagnostics & Microphone Gain Warnings */}
      {isDiagnosticHardGate && tier.note && (
        <div
          role="status"
          className="p-3.5 bg-[#b20055]/20 border border-[#ffb1c4]/40 rounded-xl flex items-start gap-2.5 text-xs text-[#ffc0cf]"
        >
          <AlertTriangle className="w-4 h-4 text-[#ffb1c4] shrink-0 mt-0.5" />
          <div className="space-y-0.5">
            <div className="font-semibold text-[#ffb1c4]">{tier.text}</div>
            <p>{tier.note}</p>
          </div>
        </div>
      )}

      {isClipped && (
        <div
          role="status"
          className="p-3.5 bg-[#b20055]/20 border border-[#ffb1c4]/40 rounded-xl flex items-start gap-2.5 text-xs text-[#ffc0cf]"
        >
          <AlertTriangle className="w-4 h-4 text-[#ffb1c4] shrink-0 mt-0.5" />
          <div>
            <strong className="text-[#ffb1c4]">{copy.clippingTitle}</strong> {copy.clippingBody}
          </div>
        </div>
      )}

      {/* 4 Evaluation Dimensions Grid */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
        {pillars.map((p) => {
          const scoreTone =
            p.score >= 85
              ? 'text-[#c2ff77]'
              : p.score >= 70
              ? 'text-[#00e5ff]'
              : 'text-[#ffb1c4]';
          const barTone =
            p.score >= 85
              ? 'bg-[#92e700]'
              : p.score >= 70
              ? 'bg-[#00e5ff]'
              : 'bg-[#ffb1c4]';
          return (
            <div
              key={p.label}
              className="p-4 bg-[#0c0e17] border border-[#3b494c] rounded-xl flex flex-col justify-between"
            >
              <div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-bold font-display text-[#e1e1ef]">{p.label}</span>
                  <span className={`text-lg font-bold font-mono-tabular ${scoreTone}`}>
                    {Math.round(p.score)}%
                  </span>
                </div>
                <div className="text-[11px] text-[#00e5ff] font-medium mt-0.5">{p.basis}</div>
                <p className="text-xs text-[#bac9cc] mt-1.5 leading-snug">{p.desc}</p>
              </div>
              <div className="mt-3.5 w-full h-1.5 bg-[#282933] rounded-full overflow-hidden">
                <div
                  className={`h-full rounded-full ${barTone}`}
                  style={{ width: `${Math.min(100, Math.max(4, p.score))}%` }}
                />
              </div>
            </div>
          );
        })}
      </div>

      {/* Acoustic Telemetry & Pitch/Intonation Contour */}
      {(sampledContour.length > 0 || typeof report.energyDb === 'number') && (
        <div className="p-4 bg-[#0c0e17] border border-[#3b494c] rounded-xl space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex items-center gap-1.5 font-bold font-display text-[#e1e1ef]">
              <Activity className="w-4 h-4 text-[#00e5ff]" />
              <span>{copy.telemetryTitle}</span>
            </div>
            <div className="flex flex-wrap items-center gap-3 font-mono-tabular text-[#bac9cc]">
              <span>
                {copy.speechRateLabel}{' '}
                <strong className="text-[#e1e1ef]">{Math.round(report.speechRateWpm ?? report.metrics.speechRateValue)}</strong>{' '}
                {report.metrics.speechRateUnit}
              </span>
              {typeof articulationRateValue === 'number' && Number.isFinite(articulationRateValue) && (
                <span>
                  {copy.articulationLabel} <strong className="text-[#e1e1ef]">{Math.round(articulationRateValue)}</strong>{' '}
                  {report.language === 'ja' ? 'moras/min' : 'syl/min'}
                </span>
              )}
              {typeof report.energyDb === 'number' && (
                <span>
                  {copy.rmsEnergyLabel} <strong className="text-[#c3f5ff]">{report.energyDb.toFixed(1)}</strong> dBFS
                </span>
              )}
              {typeof f0StdSt === 'number' && Number.isFinite(f0StdSt) && (
                <span>
                  {copy.pitchSpreadLabel} <strong className="text-[#c2ff77]">{f0StdSt.toFixed(2)} ST</strong>
                </span>
              )}
              {sampledContour.length > 0 && (
                <span>
                  {copy.f0RangeLabel}{' '}
                  <strong className="text-[#e1e1ef]">
                    {Math.round(minPitch)}–{Math.round(maxPitch)} Hz
                  </strong>
                </span>
              )}
              {typeof unplannedPauseCount === 'number' && Number.isFinite(unplannedPauseCount) && (
                <span>
                  {copy.unplannedPausesLabel} <strong className="text-[#ffb1c4]">{unplannedPauseCount}</strong>
                </span>
              )}
            </div>
          </div>

          {typeof durationLatencySec === 'number' && durationLatencySec > 0.5 && (
            <div className="px-3 py-2 bg-[#b20055]/20 border border-[#ffb1c4]/35 rounded-lg text-xs text-[#ffc0cf]">
              <strong className="text-[#ffb1c4]">{copy.trailingLatencyTitle}</strong>{' '}
              {copy.trailingLatencyBody(durationLatencySec.toFixed(1))}
            </div>
          )}

          {sampledContour.length > 0 && (
            <div
              className="flex items-end gap-1 h-16 pt-2 px-2 pb-1 bg-[#11131c] border border-[#3b494c]/70 rounded-xl"
              aria-label={copy.pitchContourAria}
            >
              {sampledContour.map((hz, i) => {
                const pct = Math.max(
                  15,
                  Math.min(100, Math.round(((hz - minPitch) / pitchRange) * 80 + 20))
                );
                const barColor =
                  pct >= 80
                    ? 'bg-[#ffb1c4]'
                    : pct >= 55
                    ? 'bg-[#c2ff77]'
                    : 'bg-[#00e5ff]';
                return (
                  <div
                    key={i}
                    title={`${Math.round(hz)} Hz`}
                    className={`flex-1 ${barColor} rounded-t-sm min-w-[2px] opacity-90 hover:opacity-100 transition-opacity`}
                    style={{ height: `${pct}%` }}
                  />
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Methodology Toggle */}
      <div className="bg-[#0c0e17] border border-[#3b494c] rounded-xl px-4 py-2.5 text-xs text-[#bac9cc]">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 font-medium text-[#e1e1ef]">
            <Info className="w-3.5 h-3.5 text-[#00e5ff] shrink-0" />
            <span>
              {report.mode === 'simultaneous'
                ? copy.methodologySimultaneous
                : copy.methodologyListenRepeat}
            </span>
          </div>
          <button
            type="button"
            onClick={() => setShowMethodology(!showMethodology)}
            className="text-[#00e5ff] hover:text-[#c3f5ff] underline underline-offset-2 font-semibold whitespace-nowrap shrink-0 cursor-pointer"
          >
            {showMethodology ? copy.hideMethodology : copy.showMethodology}
          </button>
        </div>
        {showMethodology && (
          <p className="mt-2.5 text-[#bac9cc] leading-relaxed border-t border-[#3b494c]/70 pt-2.5">
            {copy.methodologyDetail}
          </p>
        )}
      </div>

      {/* Section B: Transcript Comparison */}
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2.5">
            <h3 className="text-xs font-bold font-display uppercase tracking-wider text-[#e1e1ef]">
              {copy.transcriptComparisonTitle}
            </h3>
            <button
              type="button"
              onClick={() => setShowOriginalTarget((prev) => !prev)}
              aria-expanded={showOriginalTarget}
              className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold text-[#c3f5ff] hover:text-[#001f24] bg-[#00e5ff]/12 hover:bg-[#00e5ff] border border-[#00e5ff]/35 rounded-full transition-colors cursor-pointer"
            >
              <span>
                {showOriginalTarget ? copy.hideOriginalTarget : copy.viewOriginalTarget}
              </span>
              {showOriginalTarget ? (
                <ChevronUp className="w-3 h-3" />
              ) : (
                <ChevronDown className="w-3 h-3" />
              )}
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-[#bac9cc]">
            <span className="inline-flex items-center gap-1">
              <span className="text-[#e1e1ef] font-medium">{copy.legendTextSample}</span>
              <span>{copy.legendMatched}</span>
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="underline decoration-[#ffb1c4] decoration-wavy underline-offset-2 text-[#ffb1c4] font-medium">
                {copy.legendSpokenSample}
              </span>
              <span className="text-[#c2ff77] font-semibold">{copy.legendCorrectSample}</span>
              <span>{copy.legendSubstituted(report.metrics.substitutedCount)}</span>
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="text-[#ffb4ab] font-semibold">⌄</span>
              <span className="text-[#ffb4ab] font-semibold">{copy.legendWordSample}</span>
              <span>{copy.legendOmitted(report.metrics.omittedCount)}</span>
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="text-[#849396] line-through decoration-[#849396]/70">
                {copy.legendExtraSample}
              </span>
              <span>{copy.legendAdded}</span>
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="text-[#c3f5ff] italic">uh-</span>
              <span>
                {copy.legendSelfRepair}
                {repairCount > 0 ? ` (${repairCount})` : ''}
              </span>
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="underline decoration-[#849396] decoration-dotted underline-offset-2">
                {copy.legendTextSample}
              </span>
              <span>{copy.legendSttNote(report.metrics.uncertainSttCount)}</span>
            </span>
          </div>
        </div>

        <div className="p-4 bg-[#0c0e17] border border-[#3b494c] rounded-xl space-y-3">
          {showOriginalTarget && (
            <div className="p-3 bg-[#191b25] border border-[#3b494c] rounded-xl text-xs text-[#bac9cc] leading-relaxed">
              <span className="font-semibold text-[#c3f5ff]">{copy.originalTargetLabel}</span>
              <span className="text-[#e1e1ef]">{report.targetText}</span>
            </div>
          )}

          <div className="max-h-[420px] overflow-y-auto transcript-scroll text-[15px] leading-[2.8] text-[#e1e1ef] break-words">
            {report.wordDiff.length === 0 ? (
              <span className="text-xs text-[#bac9cc]">
                {report.recognizedTranscript || copy.noSpokenWords}
              </span>
            ) : (
              report.wordDiff.map((tok, idx) => {
                const spacer = idx > 0 && report.language !== 'ja' ? ' ' : '';

                if (tok.status === 'correct') {
                  return (
                    <React.Fragment key={idx}>
                      {spacer}
                      <span>{tok.word}</span>
                    </React.Fragment>
                  );
                }

                if (tok.status === 'substituted') {
                  const hasExpected = Boolean(
                    tok.expectedWord && tok.expectedWord !== tok.word
                  );
                  return (
                    <React.Fragment key={idx}>
                      {spacer}
                      <button
                        type="button"
                        onClick={() => handlePlayWordTts(tok.expectedWord || tok.word)}
                        title={
                          tok.explanation ||
                          copy.tooltipSubstituted(tok.expectedWord || tok.word)
                        }
                        aria-label={copy.tooltipSubstituted(tok.expectedWord || tok.word)}
                        className="inline bg-transparent border-0 p-0 m-0 text-inherit align-baseline cursor-pointer group focus:outline-none focus-visible:ring-2 focus-visible:ring-[#00e5ff] rounded-sm"
                      >
                        <ruby className="bg-[#b20055]/25 group-hover:bg-[#b20055]/45 rounded-sm px-1 transition-colors">
                          <span className="text-[#ffc0cf] underline decoration-[#ffb1c4] decoration-wavy underline-offset-4">
                            {tok.word}
                          </span>
                          {hasExpected && (
                            <>
                              <rp>(</rp>
                              <rt className="text-[11px] font-semibold text-[#c2ff77] leading-none select-none">
                                {tok.expectedWord}
                              </rt>
                              <rp>)</rp>
                            </>
                          )}
                        </ruby>
                      </button>
                    </React.Fragment>
                  );
                }

                if (tok.status === 'omitted') {
                  return (
                    <React.Fragment key={idx}>
                      {spacer}
                      <button
                        type="button"
                        onClick={() => handlePlayWordTts(tok.word)}
                        title={tok.explanation || copy.tooltipOmitted(tok.word)}
                        aria-label={copy.tooltipOmitted(tok.word)}
                        className="inline bg-transparent border-0 p-0 m-0 text-inherit align-baseline cursor-pointer group focus:outline-none focus-visible:ring-2 focus-visible:ring-[#ffb4ab] rounded-sm"
                      >
                        <ruby className="px-0.5 rounded-sm group-hover:bg-[#93000a]/40 transition-colors">
                          <span
                            className="text-[#ffb4ab] font-semibold text-xs leading-none"
                            aria-hidden="true"
                          >
                            ⌄
                          </span>
                          <rp>(</rp>
                          <rt className="text-[11px] font-semibold text-[#ffb4ab] leading-none select-none">
                            {tok.word}
                          </rt>
                          <rp>)</rp>
                        </ruby>
                      </button>
                    </React.Fragment>
                  );
                }

                if (tok.status === 'inserted') {
                  return (
                    <React.Fragment key={idx}>
                      {spacer}
                      <span
                        className="text-[#849396] line-through decoration-[#849396]/70"
                        title={tok.explanation || copy.tooltipExtra}
                      >
                        {tok.word}
                      </span>
                    </React.Fragment>
                  );
                }

                if (tok.status === 'self_repair') {
                  return (
                    <React.Fragment key={idx}>
                      {spacer}
                      <span
                        className="text-[#c3f5ff]/90 italic"
                        title={tok.explanation || copy.tooltipSelfRepair}
                      >
                        {tok.word}
                      </span>
                    </React.Fragment>
                  );
                }

                if (tok.status === 'stt_uncertain') {
                  const hasHint = Boolean(
                    tok.expectedWord && tok.expectedWord !== tok.word
                  );
                  return (
                    <React.Fragment key={idx}>
                      {spacer}
                      {hasHint ? (
                        <ruby
                          title={tok.explanation || copy.tooltipSttUncertain}
                          className="align-baseline"
                        >
                          <span className="text-[#bac9cc] underline decoration-[#849396] decoration-dotted underline-offset-4">
                            {tok.word}
                          </span>
                          <rp>(</rp>
                          <rt className="text-[10px] font-medium text-[#849396] leading-none select-none">
                            {tok.expectedWord}
                          </rt>
                          <rp>)</rp>
                        </ruby>
                      ) : (
                        <span
                          title={tok.explanation || copy.tooltipSttUncertain}
                          className="text-[#bac9cc] underline decoration-[#849396] decoration-dotted underline-offset-4"
                        >
                          {tok.word}
                        </span>
                      )}
                    </React.Fragment>
                  );
                }

                return (
                  <React.Fragment key={idx}>
                    {spacer}
                    <span className="text-[#849396] line-through decoration-[#849396]/70">
                      {tok.word}
                    </span>
                  </React.Fragment>
                );
              })
            )}
          </div>

          {replayAudioSrc ? (
            <div className="pt-3 border-t border-[#3b494c]/70 flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-semibold text-[#e1e1ef]">
                {copy.replayYourRecording}
              </span>
              <audio controls src={replayAudioSrc} className="h-9 max-w-[260px]" />
            </div>
          ) : (
            <div className="pt-3 border-t border-[#3b494c]/70 text-xs text-[#849396]">
              {copy.recordingUnavailable}
            </div>
          )}
        </div>
      </div>

      {/* Section C: Actionable Pronunciation & Native Audio Coaching */}
      {(report.coachingStatus === 'pending' || report.coachingStatus === 'loading') &&
        !isDiagnosticHardGate && (
          <div
            role="status"
            className="p-3.5 bg-[#00e5ff]/10 border border-[#00e5ff]/35 rounded-xl flex items-center gap-2.5 text-xs text-[#c3f5ff]"
          >
            <Loader2 className="w-4 h-4 animate-spin text-[#00e5ff] shrink-0" />
            <span>
              {report.coachingTier === 'telemetry'
                ? copy.loadingTelemetryCoaching
                : copy.loadingNativeCoaching}
            </span>
          </div>
        )}

      {report.coachingError && (
        <div
          role="status"
          className="p-3.5 bg-[#b20055]/20 border border-[#ffb1c4]/40 rounded-xl flex flex-wrap items-center justify-between gap-2 text-xs text-[#ffc0cf]"
        >
          <span className="min-w-0 flex-1">
            <strong className="text-[#ffb1c4]">{copy.geminiNoticeTitle}</strong> {report.coachingError}
            {report.coachingStatus === 'failed' ? copy.showingDeterministicBelow : ''}
          </span>
          {onRetryCoaching && report.coachingStatus === 'failed' && (
            <button
              type="button"
              onClick={onRetryCoaching}
              className="px-3 py-1.5 text-xs font-bold bg-[#00e5ff] hover:bg-[#3beeff] text-[#001f24] rounded-full cursor-pointer whitespace-nowrap shrink-0"
            >
              {copy.retryAiCoaching}
            </button>
          )}
        </div>
      )}

      {(report.encouragement || report.audioCoaching?.encouragement) && !isDiagnosticHardGate && (
        <div className="p-4 bg-[#92e700]/10 border border-[#92e700]/35 rounded-xl text-xs text-[#e1e1ef] leading-relaxed space-y-1.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <strong className="text-[#c2ff77] font-display text-sm">{copy.coachEncouragementTitle}</strong>
            <div className="flex flex-wrap items-center gap-2">
              {report.coachingSource && report.coachingSource !== 'deterministic_baseline' && (
                <span className="px-2.5 py-0.5 rounded-full bg-[#0c0e17]/70 border border-[#92e700]/30 text-[11px] font-mono-tabular text-[#c2ff77]">
                  {report.coachingSource.startsWith('gemini_native_audio')
                    ? copy.sourceNativeAudio
                    : report.coachingSource.startsWith('gemini_telemetry')
                    ? copy.sourceTelemetry
                    : report.coachingSource}
                </span>
              )}
              {canRegenerateInSelectedLocale && onRetryCoaching && (
                <button
                  type="button"
                  onClick={onRetryCoaching}
                  className="px-3 py-1 text-[11px] font-bold bg-[#00e5ff] hover:bg-[#3beeff] text-[#001f24] rounded-full cursor-pointer whitespace-nowrap"
                >
                  {copy.regenerateInLocale}
                </button>
              )}
            </div>
          </div>
          <p className="text-[#e1e1ef]">{report.encouragement || report.audioCoaching?.encouragement}</p>
        </div>
      )}

      {(report.rhythm_and_intonation_notes?.length ||
        report.audioCoaching?.rhythm_and_intonation_notes?.length) ? (
        <div className="p-4 bg-[#0c0e17] border border-[#3b494c] rounded-xl space-y-2">
          <h3 className="text-xs font-bold font-display uppercase tracking-wider text-[#c3f5ff]">{copy.rhythmNotesTitle}</h3>
          <ul className="list-disc list-inside text-xs text-[#e1e1ef] space-y-1.5 leading-relaxed">
            {(
              report.rhythm_and_intonation_notes ||
              report.audioCoaching?.rhythm_and_intonation_notes ||
              []
            ).map((note, idx) => (
              <li key={idx}>{note}</li>
            ))}
          </ul>
        </div>
      ) : null}

      {report.pronunciationFeedback?.length > 0 && (
        <div className="space-y-3">
          <h3 className="text-xs font-bold font-display uppercase tracking-wider text-[#e1e1ef]">
            {copy.pronunciationCoachingTitle}
          </h3>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
            {report.pronunciationFeedback.map((item, idx) => (
              <div
                key={idx}
                className="p-4 bg-[#191b25] border border-[#3b494c] hover:border-[#00e5ff]/50 rounded-xl flex flex-col justify-between gap-3 transition-colors"
              >
                <div>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-baseline gap-2">
                      <span className="text-base font-bold font-display text-[#e1e1ef]">
                        {item.targetWord}
                      </span>
                      {item.readingOrIpa && (
                        <span className="text-xs font-mono-tabular text-[#00e5ff]">
                          {item.readingOrIpa}
                        </span>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => handlePlayWordTts(item.targetWord)}
                        disabled={playingWord === item.targetWord}
                        className="flex items-center gap-1 px-2.5 py-1 text-xs font-semibold bg-[#282933] hover:bg-[#373943] text-[#e1e1ef] border border-[#3b494c] hover:border-[#00e5ff]/60 rounded-full transition-colors cursor-pointer whitespace-nowrap shrink-0"
                      >
                        {playingWord === item.targetWord ? (
                          <Loader2 className="w-3 h-3 animate-spin text-[#00e5ff]" />
                        ) : (
                          <Volume2 className="w-3 h-3 text-[#00e5ff]" />
                        )}
                        <span>{copy.hearModel}</span>
                      </button>
                      {onReplayOriginalSegment && (
                        <button
                          type="button"
                          onClick={onReplayOriginalSegment}
                          title={copy.hearInVideoClipTitle}
                          className="flex items-center gap-1 px-2.5 py-1 text-xs font-semibold bg-[#00e5ff]/12 hover:bg-[#00e5ff]/25 text-[#c3f5ff] border border-[#00e5ff]/35 rounded-full transition-colors cursor-pointer whitespace-nowrap shrink-0"
                        >
                          <Play className="w-3 h-3 text-[#00e5ff] fill-current" />
                          <span>{copy.hearInVideoClip}</span>
                        </button>
                      )}
                    </div>
                  </div>
                  <div className="text-[11px] text-[#bac9cc] mt-1">
                    {item.category} · {copy.priorityLabel}{' '}
                    <span className="text-[#ffb1c4] font-semibold">{severityLabel(item.severity)}</span>
                  </div>
                  <p className="text-xs text-[#bac9cc] mt-2 leading-relaxed">
                    <strong className="text-[#e1e1ef]">{copy.observedLabel}</strong>
                    {item.observedIssue}
                  </p>
                </div>
                <div className="p-2.5 bg-[#00e5ff]/10 border border-[#00e5ff]/25 rounded-lg text-xs text-[#e1e1ef] leading-relaxed">
                  <strong className="text-[#c3f5ff]">{copy.howToAdjustLabel}</strong>
                  {item.actionableTip}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* 1-1-1 Phrase-Build Guided Retry Drill */}
      {report.overallScore > 0 &&
        (report.pronunciationFeedback?.length > 0 || retryChunk) && (
          <div className="p-4 bg-[#00e5ff]/8 border border-[#00e5ff]/30 rounded-xl space-y-2.5 text-xs text-[#e1e1ef]">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-bold font-display text-sm text-[#c3f5ff]">{copy.drillTitle}</span>
              {onReplayOriginalSegment && (
                <button
                  type="button"
                  onClick={onReplayOriginalSegment}
                  className="inline-flex items-center gap-1.5 px-3 py-1 bg-[#282933] hover:bg-[#373943] text-[#e1e1ef] border border-[#00e5ff]/40 rounded-full font-semibold cursor-pointer transition-colors"
                >
                  <Play className="w-3 h-3 text-[#00e5ff] fill-current" />
                  <span>{copy.hearInVideoClip}</span>
                </button>
              )}
            </div>
            <p className="text-[#bac9cc] leading-relaxed">
              <strong className="text-[#e1e1ef]">{copy.drillWhyTitle}</strong> {copy.drillWhyBody}
            </p>
            <ol className="list-decimal list-inside space-y-1.5 text-[#e1e1ef] leading-relaxed">
              <li>
                <strong className="text-[#c3f5ff]">{copy.drillStep1Title}</strong> {copy.drillStep1Prefix}
                {topDrillWord ? (
                  <>
                    {' '}
                    (<span className="font-semibold text-[#c2ff77]">"{topDrillWord}"</span>)
                  </>
                ) : null}{' '}
                {copy.drillStep1Suffix}
              </li>
              <li>
                <strong className="text-[#c3f5ff]">{copy.drillStep2Title}</strong> {copy.drillStep2Prefix}
                {retryChunk ? (
                  <>
                    {' '}
                    (<span className="font-semibold text-[#c2ff77]">"{retryChunk}"</span>)
                  </>
                ) : null}{' '}
                {copy.drillStep2Suffix}
              </li>
              <li>
                <strong className="text-[#c3f5ff]">{copy.drillStep3Title}</strong> {copy.drillStep3Body}
              </li>
            </ol>
          </div>
        )}

      {/* Section D: Personalized Improvement Suggestions */}
      {report.improvementSuggestions?.length > 0 && (
        <div className="pt-4 border-t border-[#3b494c]/80 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="space-y-1.5">
            <h3 className="text-xs font-bold font-display uppercase tracking-wider text-[#c3f5ff]">{copy.nextStepsTitle}</h3>
            <ul className="list-disc list-inside text-xs text-[#bac9cc] space-y-1 leading-relaxed">
              {report.improvementSuggestions.map((sug, i) => (
                <li key={i}>{sug}</li>
              ))}
            </ul>
          </div>

          <button
            type="button"
            onClick={onRetryPractice}
            disabled={!onRetryPractice}
            className="echo-primary flex items-center gap-2 text-xs font-bold whitespace-nowrap shrink-0 cursor-pointer self-start sm:self-center"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span>{copy.applyAndShadowAgain}</span>
          </button>
        </div>
      )}
    </div>
  );
};
