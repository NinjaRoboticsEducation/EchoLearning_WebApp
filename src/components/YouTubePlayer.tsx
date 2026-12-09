import React, { useEffect, useRef, useState } from 'react';
import {
  Pause,
  Play,
  Repeat,
  RotateCcw,
  SkipBack,
  SkipForward,
  Volume2,
  VolumeX,
} from 'lucide-react';

declare global {
  interface Window {
    YT: any;
    onYouTubeIframeAPIReady?: () => void;
  }
}

export type RangeCancelReason =
  | 'manual_pause'
  | 'replaced'
  | 'cancelled'
  | 'unmount'
  | 'error';

export interface RangePlaybackOptions {
  startSec: number;
  endSec: number;
  onComplete: () => void;
  onCancel?: (reason: RangeCancelReason) => void;
}

export interface YouTubePlayerHandle {
  seekTo: (seconds: number, allowSeekAhead?: boolean) => void;
  playSegmentRange: (options: RangePlaybackOptions) => number;
  cancelSegmentRange: (opts?: { pauseVideo?: boolean; silent?: boolean }) => void;
  play: () => void;
  pause: () => void;
  getCurrentTime: () => number;
  getDuration: () => number;
  setPlaybackRate: (rate: number) => void;
}

interface YouTubePlayerProps {
  videoId: string;
  currentTime: number;
  isPlaying: boolean;
  playbackRate: number;
  loopSegment: { startTime: number; endTime: number } | null;
  activeSegmentStartTime?: number;
  onTimeUpdate: (timeSec: number) => void;
  onPlayStateChange: (playing: boolean) => void;
  onPlaybackRateChange: (rate: number) => void;
  onToggleLoopSegment: () => void;
  onPrevSegment: () => void;
  onNextSegment: () => void;
  onVideoEnded?: () => void;
  playerRefOut: React.MutableRefObject<YouTubePlayerHandle | null>;
}

type RangeSessionPhase = 'START_THEN_SEEK' | 'SEEKING' | 'PLAYING_RANGE';

interface RangePlaybackSession {
  id: number;
  startSec: number;
  endSec: number;
  phase: RangeSessionPhase;
  armedAtMs: number;
  lastSeekAtMs: number;
  seekAttempts: number;
  wasMutedBeforeStart: boolean;
  mutedForColdStart: boolean;
  settled: boolean;
  onComplete: () => void;
  onCancel?: (reason: RangeCancelReason) => void;
}

let ytApiPromise: Promise<void> | null = null;

function loadYouTubeIframeApi(): Promise<void> {
  if (window.YT && window.YT.Player) {
    return Promise.resolve();
  }
  if (ytApiPromise) {
    return ytApiPromise;
  }
  ytApiPromise = new Promise<void>((resolve, reject) => {
    const timeoutId = window.setTimeout(() => {
      ytApiPromise = null;
      reject(new Error('YouTube Player API timed out.'));
    }, 10000);

    const existingScript = document.querySelector(
      'script[src="https://www.youtube.com/iframe_api"]'
    );
    const prevCallback = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => {
      window.clearTimeout(timeoutId);
      if (prevCallback) prevCallback();
      resolve();
    };
    if (!existingScript) {
      const tag = document.createElement('script');
      tag.src = 'https://www.youtube.com/iframe_api';
      tag.async = true;
      tag.onerror = () => {
        window.clearTimeout(timeoutId);
        ytApiPromise = null;
        reject(new Error('Failed to load YouTube Player API.'));
      };
      document.head.appendChild(tag);
    }
  });
  return ytApiPromise;
}

export function formatTimestamp(sec: number): string {
  const safe = Math.max(0, Number.isFinite(sec) ? sec : 0);
  const mins = Math.floor(safe / 60);
  const secs = Math.floor(safe % 60);
  const tenths = Math.floor((safe % 1) * 10);
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(
    2,
    '0'
  )}.${tenths}`;
}

export const YouTubePlayer: React.FC<YouTubePlayerProps> = ({
  videoId,
  currentTime,
  isPlaying,
  playbackRate,
  loopSegment,
  activeSegmentStartTime,
  onTimeUpdate,
  onPlayStateChange,
  onPlaybackRateChange,
  onToggleLoopSegment,
  onPrevSegment,
  onNextSegment,
  onVideoEnded,
  playerRefOut,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const ytPlayerRef = useRef<any>(null);
  const loadedVideoIdRef = useRef<string | null>(null);
  const lastReportedTimeRef = useRef<number>(-1);

  const [rates, setRates] = useState<number[]>([1]);
  const [isReady, setIsReady] = useState(false);
  const [isMuted, setIsMuted] = useState(false);
  const [playerError, setPlayerError] = useState<string | null>(null);

  const loopSegmentRef = useRef(loopSegment);
  loopSegmentRef.current = loopSegment;

  const sessionSeqRef = useRef<number>(0);
  const rangeSessionRef = useRef<RangePlaybackSession | null>(null);

  const onTimeUpdateRef = useRef(onTimeUpdate);
  onTimeUpdateRef.current = onTimeUpdate;

  const onPlayStateChangeRef = useRef(onPlayStateChange);
  onPlayStateChangeRef.current = onPlayStateChange;

  const onVideoEndedRef = useRef(onVideoEnded);
  onVideoEndedRef.current = onVideoEnded;

  const restoreColdStartMute = (
    session: RangePlaybackSession,
    player: any
  ) => {
    if (!session.mutedForColdStart) return;
    session.mutedForColdStart = false;
    if (!session.wasMutedBeforeStart) {
      try {
        player?.unMute?.();
      } catch {
        // Ignore unMute errors if player is tearing down
      }
    }
  };

  const completeRangeSession = (
    session: RangePlaybackSession,
    player: any
  ) => {
    if (session.settled || rangeSessionRef.current?.id !== session.id) {
      return;
    }
    session.settled = true;
    rangeSessionRef.current = null;
    restoreColdStartMute(session, player);
    try {
      player?.pauseVideo?.();
    } catch {
      // Ignore pause errors
    }
    lastReportedTimeRef.current = session.endSec;
    onTimeUpdateRef.current(session.endSec);
    onPlayStateChangeRef.current(false);
    session.onComplete();
  };

  const cancelRangeSession = (
    reason: RangeCancelReason,
    opts?: { pauseVideo?: boolean; silent?: boolean }
  ) => {
    const session = rangeSessionRef.current;
    if (!session || session.settled) {
      if (opts?.pauseVideo) {
        try {
          ytPlayerRef.current?.pauseVideo?.();
        } catch {
          // Ignore
        }
      }
      return;
    }
    session.settled = true;
    rangeSessionRef.current = null;
    restoreColdStartMute(session, ytPlayerRef.current);
    if (opts?.pauseVideo) {
      try {
        ytPlayerRef.current?.pauseVideo?.();
      } catch {
        // Ignore
      }
    }
    if (!opts?.silent) {
      session.onCancel?.(reason);
    }
  };

  useEffect(() => {
    let isMounted = true;
    setPlayerError(null);
    setIsReady(false);

    loadYouTubeIframeApi()
      .then(() => {
        if (!isMounted || !containerRef.current) return;

        if (
          ytPlayerRef.current &&
          typeof ytPlayerRef.current.loadVideoById === 'function'
        ) {
          if (loadedVideoIdRef.current !== videoId) {
            cancelRangeSession('replaced', { pauseVideo: false, silent: true });
            loadedVideoIdRef.current = videoId;
            ytPlayerRef.current.cueVideoById(videoId);
          }
          return;
        }

        loadedVideoIdRef.current = videoId;
        ytPlayerRef.current = new window.YT.Player(containerRef.current, {
          videoId,
          width: '100%',
          height: '100%',
          playerVars: {
            autoplay: 0,
            controls: 1,
            rel: 0,
            modestbranding: 1,
            playsinline: 1,
            cc_load_policy: 0,
          },
          events: {
            onReady: (event: any) => {
              if (!isMounted) return;
              setIsReady(true);
              setRates(event.target.getAvailablePlaybackRates?.() ?? [1]);
              onPlaybackRateChange(event.target.getPlaybackRate?.() ?? 1);
              playerRefOut.current = {
                seekTo: (seconds: number, allowSeekAhead = true) => {
                  cancelRangeSession('cancelled', { pauseVideo: false });
                  if (ytPlayerRef.current?.seekTo) {
                    ytPlayerRef.current.seekTo(seconds, allowSeekAhead);
                    lastReportedTimeRef.current = seconds;
                    onTimeUpdateRef.current(seconds);
                  }
                },
                playSegmentRange: (options: RangePlaybackOptions): number => {
                  const player = ytPlayerRef.current;
                  cancelRangeSession('replaced', { pauseVideo: false, silent: true });

                  if (!player || typeof player.playVideo !== 'function') {
                    options.onCancel?.('error');
                    return 0;
                  }

                  const rawDuration =
                    typeof player.getDuration === 'function'
                      ? Number(player.getDuration())
                      : 0;
                  let safeStart = Math.max(
                    0,
                    Number.isFinite(options.startSec) ? options.startSec : 0
                  );
                  if (rawDuration > 1 && safeStart >= rawDuration - 0.15) {
                    safeStart = Math.max(0, rawDuration - 1);
                  }
                  const safeEnd = Math.max(
                    safeStart + 0.35,
                    Number.isFinite(options.endSec) ? options.endSec : safeStart + 1
                  );

                  const sessionId = ++sessionSeqRef.current;
                  const now = Date.now();
                  const YTState = window.YT?.PlayerState;
                  const state = player.getPlayerState?.();
                  const isColdStart =
                    safeStart > 0.35 &&
                    (state === undefined ||
                      state === null ||
                      state === -1 ||
                      state === YTState?.UNSTARTED ||
                      state === YTState?.CUED ||
                      state === YTState?.ENDED);

                  if (isColdStart) {
                    const wasMuted = Boolean(player.isMuted?.());
                    if (!wasMuted) {
                      try {
                        player.mute?.();
                      } catch {
                        // Ignore mute errors
                      }
                    }
                    rangeSessionRef.current = {
                      id: sessionId,
                      startSec: safeStart,
                      endSec: safeEnd,
                      phase: 'START_THEN_SEEK',
                      armedAtMs: now,
                      lastSeekAtMs: 0,
                      seekAttempts: 0,
                      wasMutedBeforeStart: wasMuted,
                      mutedForColdStart: !wasMuted,
                      settled: false,
                      onComplete: options.onComplete,
                      onCancel: options.onCancel,
                    };
                    lastReportedTimeRef.current = safeStart;
                    onTimeUpdateRef.current(safeStart);
                    player.playVideo();
                  } else {
                    rangeSessionRef.current = {
                      id: sessionId,
                      startSec: safeStart,
                      endSec: safeEnd,
                      phase: 'SEEKING',
                      armedAtMs: now,
                      lastSeekAtMs: now,
                      seekAttempts: 1,
                      wasMutedBeforeStart: Boolean(player.isMuted?.()),
                      mutedForColdStart: false,
                      settled: false,
                      onComplete: options.onComplete,
                      onCancel: options.onCancel,
                    };
                    lastReportedTimeRef.current = safeStart;
                    onTimeUpdateRef.current(safeStart);
                    player.seekTo?.(safeStart, true);
                    player.playVideo();
                  }

                  return sessionId;
                },
                cancelSegmentRange: (opts?: { pauseVideo?: boolean; silent?: boolean }) => {
                  cancelRangeSession('cancelled', opts);
                },
                play: () => {
                  ytPlayerRef.current?.playVideo?.();
                },
                pause: () => {
                  cancelRangeSession('cancelled', { pauseVideo: false });
                  ytPlayerRef.current?.pauseVideo?.();
                },
                getCurrentTime: () => {
                  return ytPlayerRef.current?.getCurrentTime?.() || 0;
                },
                getDuration: () => {
                  return ytPlayerRef.current?.getDuration?.() || 0;
                },
                setPlaybackRate: (rate: number) => {
                  ytPlayerRef.current?.setPlaybackRate?.(rate);
                },
              };
            },
            onPlaybackRateChange: (event: any) => {
              if (isMounted) onPlaybackRateChange(event.data);
            },
            onStateChange: (event: any) => {
              if (!isMounted) return;
              const YTState = window.YT?.PlayerState;
              if (!YTState) return;

              if (event.data === YTState.CUED || event.data === YTState.PLAYING) {
                setRates(event.target.getAvailablePlaybackRates?.() ?? [1]);
                onPlaybackRateChange(event.target.getPlaybackRate?.() ?? 1);
              }

              const session = rangeSessionRef.current;

              if (event.data === YTState.BUFFERING) {
                if (session && !session.settled && session.phase === 'START_THEN_SEEK') {
                  session.phase = 'SEEKING';
                  session.seekAttempts = 1;
                  session.lastSeekAtMs = Date.now();
                  event.target.seekTo?.(session.startSec, true);
                }
                return;
              }

              if (event.data === YTState.PLAYING) {
                if (session && !session.settled) {
                  if (session.phase === 'START_THEN_SEEK') {
                    session.phase = 'SEEKING';
                    session.seekAttempts = 1;
                    session.lastSeekAtMs = Date.now();
                    event.target.seekTo?.(session.startSec, true);
                  } else if (
                    session.phase === 'SEEKING' &&
                    typeof event.target?.getCurrentTime === 'function'
                  ) {
                    const cur = event.target.getCurrentTime();
                    if (typeof cur === 'number' && !Number.isNaN(cur)) {
                      if (
                        cur >= session.startSec - 1.25 &&
                        cur <= session.endSec - 0.06
                      ) {
                        restoreColdStartMute(session, event.target);
                        session.phase = 'PLAYING_RANGE';
                      } else if (
                        (cur < session.startSec - 1.25 || cur >= session.endSec - 0.06) &&
                        session.seekAttempts < 3 &&
                        Date.now() - session.lastSeekAtMs >= 500
                      ) {
                        session.seekAttempts += 1;
                        session.lastSeekAtMs = Date.now();
                        event.target.seekTo?.(session.startSec, true);
                      }
                    }
                  }
                }
                onPlayStateChangeRef.current(true);
              } else if (event.data === YTState.ENDED) {
                if (session && !session.settled) {
                  completeRangeSession(session, event.target);
                  return;
                }
                onPlayStateChangeRef.current(false);
                if (onVideoEndedRef.current) {
                  onVideoEndedRef.current();
                }
              } else if (event.data === YTState.PAUSED) {
                if (session && !session.settled && session.phase === 'PLAYING_RANGE') {
                  const cur = event.target?.getCurrentTime?.();
                  if (typeof cur === 'number' && cur >= session.endSec - 0.25) {
                    completeRangeSession(session, event.target);
                    return;
                  }
                  cancelRangeSession('manual_pause', { pauseVideo: false });
                }
                onPlayStateChangeRef.current(false);
              } else if (event.data === YTState.CUED) {
                onPlayStateChangeRef.current(false);
              }
            },
            onError: () => {
              if (!isMounted) return;
              cancelRangeSession('error', { pauseVideo: false });
              setPlayerError(
                'This YouTube video restricts embedded playback or is unavailable. You can still use the interactive transcript, dictionary, and shadowing recorder below.'
              );
            },
          },
        });
      })
      .catch(() => {
        if (!isMounted) return;
        setPlayerError(
          'YouTube embed player could not be loaded (offline or blocked). You can still use the interactive transcript, dictionary, and shadowing recorder below.'
        );
      });

    return () => {
      isMounted = false;
      cancelRangeSession('unmount', { pauseVideo: false, silent: true });
      playerRefOut.current = null;
      if (ytPlayerRef.current && typeof ytPlayerRef.current.destroy === 'function') {
        try {
          ytPlayerRef.current.destroy();
        } catch {
          // Ignore cleanup errors
        }
        ytPlayerRef.current = null;
      }
    };
  }, [videoId]);

  useEffect(() => {
    if (!isReady) return;
    const interval = window.setInterval(() => {
      const player = ytPlayerRef.current;
      if (!player || typeof player.getCurrentTime !== 'function') return;
      const YTState = window.YT?.PlayerState;
      const state = player.getPlayerState?.();
      const session = rangeSessionRef.current;

      // Active Listen & Repeat range session state machine
      if (session && !session.settled) {
        const now = Date.now();
        if (state === YTState?.ENDED) {
          completeRangeSession(session, player);
          return;
        }

        if (session.phase === 'START_THEN_SEEK') {
          if (state === YTState?.PLAYING || state === YTState?.BUFFERING) {
            session.phase = 'SEEKING';
            session.seekAttempts = 1;
            session.lastSeekAtMs = now;
            player.seekTo?.(session.startSec, true);
          } else if (now - session.armedAtMs > 1200) {
            session.phase = 'SEEKING';
            session.seekAttempts = 1;
            session.lastSeekAtMs = now;
            player.seekTo?.(session.startSec, true);
            player.playVideo?.();
          }
          return;
        }

        if (state !== YTState?.PLAYING) {
          return;
        }

        const t = player.getCurrentTime();
        if (typeof t !== 'number' || Number.isNaN(t)) return;

        if (session.phase === 'SEEKING') {
          const landedInRange =
            t >= session.startSec - 1.25 && t <= session.endSec - 0.06;

          if (landedInRange) {
            restoreColdStartMute(session, player);
            session.phase = 'PLAYING_RANGE';
            if (Math.abs(t - lastReportedTimeRef.current) >= 0.12) {
              lastReportedTimeRef.current = t;
              onTimeUpdateRef.current(t);
            }
            return;
          }

          if (t >= session.endSec - 0.06) {
            // Playhead may still be reporting stale pre-seek time from an earlier take
            if (now - session.armedAtMs < 2000) {
              if (session.seekAttempts < 3 && now - session.lastSeekAtMs >= 750) {
                session.seekAttempts += 1;
                session.lastSeekAtMs = now;
                player.seekTo?.(session.startSec, true);
              }
              return;
            }
            restoreColdStartMute(session, player);
            completeRangeSession(session, player);
            return;
          }

          // t < session.startSec - 1.25 (e.g., YouTube started near 00:00 or snapped to earlier keyframe)
          if (session.seekAttempts < 3 && now - session.lastSeekAtMs >= 850) {
            session.seekAttempts += 1;
            session.lastSeekAtMs = now;
            player.seekTo?.(session.startSec, true);
            return;
          }

          // Anti-deadlock guarantee: never block auto-pause past 2.6s
          if (now - session.armedAtMs >= 2600) {
            restoreColdStartMute(session, player);
            session.phase = 'PLAYING_RANGE';
            lastReportedTimeRef.current = t;
            onTimeUpdateRef.current(t);
          }
          return;
        }

        // PLAYING_RANGE
        if (Math.abs(t - lastReportedTimeRef.current) >= 0.12) {
          lastReportedTimeRef.current = t;
          onTimeUpdateRef.current(t);
        }

        if (t >= session.endSec - 0.06) {
          completeRangeSession(session, player);
        }
        return;
      }

      // Standard playback / Simultaneous / Loop mode
      if (state === YTState?.PLAYING) {
        const t = player.getCurrentTime();
        if (typeof t === 'number' && !Number.isNaN(t)) {
          if (Math.abs(t - lastReportedTimeRef.current) >= 0.14) {
            lastReportedTimeRef.current = t;
            onTimeUpdateRef.current(t);
          }

          if (
            loopSegmentRef.current &&
            t >= loopSegmentRef.current.endTime - 0.05
          ) {
            player.seekTo(loopSegmentRef.current.startTime, true);
            lastReportedTimeRef.current = loopSegmentRef.current.startTime;
            onTimeUpdateRef.current(loopSegmentRef.current.startTime);
          }
        }
      }
    }, 50);

    return () => window.clearInterval(interval);
  }, [isReady]);

  const handleTogglePlay = () => {
    const player = ytPlayerRef.current;
    if (!player || !isReady) return;
    cancelRangeSession('cancelled', { pauseVideo: false });
    if (isPlaying) {
      player.pauseVideo();
    } else {
      player.playVideo();
    }
  };

  const handleReplaySegment = () => {
    const player = ytPlayerRef.current;
    if (!player || !isReady) return;
    cancelRangeSession('cancelled', { pauseVideo: false });
    const targetTime = loopSegment
      ? loopSegment.startTime
      : typeof activeSegmentStartTime === 'number'
      ? activeSegmentStartTime
      : Math.max(0, currentTime - 4);
    player.seekTo(targetTime, true);
    player.playVideo();
    lastReportedTimeRef.current = targetTime;
    onTimeUpdate(targetTime);
  };

  const handleToggleMute = () => {
    const player = ytPlayerRef.current;
    if (!player || !isReady) return;
    if (isMuted) {
      player.unMute?.();
      setIsMuted(false);
    } else {
      player.mute?.();
      setIsMuted(true);
    }
  };

  const handleRateChange = (rate: number) => {
    ytPlayerRef.current?.setPlaybackRate?.(rate);
  };

  return (
    <div className="bg-[#1d1f29] border border-[#3b494c] rounded-2xl overflow-hidden min-w-0">
      {/* 16:9 Embedded Video Container */}
      <div className="relative aspect-video w-full bg-[#0c0e17]">
        <div ref={containerRef} className="w-full h-full" />
        {playerError && (
          <div className="absolute inset-0 bg-[#0c0e17]/92 flex items-center justify-center p-4 sm:p-6 text-center">
            <p className="text-xs sm:text-sm text-[#e1e1ef] max-w-md">{playerError}</p>
          </div>
        )}
      </div>

      {/* Synchronized Transport & Loop Deck */}
      <div className="px-3.5 sm:px-4 py-3 bg-[#191b25] border-t border-[#3b494c] flex flex-wrap items-center justify-between gap-2.5 min-w-0">
        <div className="flex flex-wrap items-center gap-1.5 min-w-0 max-w-full">
          <button
            type="button"
            onClick={onPrevSegment}
            title="Previous Sentence Segment"
            aria-label="Previous Sentence Segment"
            className="p-2 text-[#bac9cc] hover:text-[#e1e1ef] hover:bg-[#282933] rounded-full transition-colors cursor-pointer shrink-0"
          >
            <SkipBack className="w-4 h-4" />
          </button>

          <button
            type="button"
            onClick={handleTogglePlay}
            className="flex items-center gap-1.5 px-4 py-2 bg-[#00e5ff] hover:bg-[#3beeff] text-[#001f24] text-xs font-bold rounded-full shadow-[0_0_16px_rgba(0,229,255,0.28)] active:scale-95 transition-all whitespace-nowrap shrink-0 cursor-pointer"
          >
            {isPlaying ? (
              <Pause className="w-3.5 h-3.5 fill-current" />
            ) : (
              <Play className="w-3.5 h-3.5 fill-current" />
            )}
            <span>{isPlaying ? 'Pause' : 'Play'}</span>
          </button>

          <button
            type="button"
            onClick={onNextSegment}
            title="Next Sentence Segment"
            aria-label="Next Sentence Segment"
            className="p-2 text-[#bac9cc] hover:text-[#e1e1ef] hover:bg-[#282933] rounded-full transition-colors cursor-pointer shrink-0"
          >
            <SkipForward className="w-4 h-4" />
          </button>

          <button
            type="button"
            onClick={handleReplaySegment}
            title="Replay Current Segment"
            className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#bac9cc] hover:text-[#e1e1ef] hover:bg-[#282933] rounded-full transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span>Replay</span>
          </button>

          <button
            type="button"
            onClick={onToggleLoopSegment}
            aria-pressed={Boolean(loopSegment)}
            className={`flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-full transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              loopSegment
                ? 'bg-[#00e5ff]/20 text-[#c3f5ff] border border-[#00e5ff]/60'
                : 'text-[#bac9cc] hover:text-[#e1e1ef] hover:bg-[#282933]'
            }`}
          >
            <Repeat className="w-3.5 h-3.5" />
            <span>{loopSegment ? 'Looping' : 'Loop'}</span>
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2 sm:gap-3 min-w-0 max-w-full">
          <div className="text-xs font-mono-tabular font-semibold text-[#c3f5ff] shrink-0">
            <span>{formatTimestamp(currentTime)}</span>
          </div>

          <span className="text-[#3b494c] hidden sm:inline" aria-hidden="true">
            ·
          </span>

          {/* Speed Control */}
          <div
            className="flex flex-wrap items-center gap-0.5 bg-[#0c0e17] border border-[#3b494c] p-0.5 rounded-full max-w-full"
            role="group"
            aria-label="Playback speed"
          >
            {rates.map((r) => (
              <button
                key={r}
                type="button"
                aria-pressed={Math.abs(playbackRate - r) < 0.01}
                onClick={() => handleRateChange(r)}
                className={`px-2.5 py-1 text-xs font-mono-tabular rounded-full transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  Math.abs(playbackRate - r) < 0.01
                    ? 'bg-[#282933] text-[#00e5ff] font-semibold border border-[#00e5ff]/50'
                    : 'text-[#bac9cc] hover:text-[#e1e1ef]'
                }`}
              >
                {r}x
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={handleToggleMute}
            aria-pressed={isMuted}
            aria-label={isMuted ? 'Unmute Video' : 'Mute Video'}
            title={
              isMuted
                ? 'Unmute Video'
                : 'Mute Video (For Quiet Shadowing)'
            }
            className="p-2 text-[#bac9cc] hover:text-[#e1e1ef] hover:bg-[#282933] rounded-full transition-colors cursor-pointer shrink-0"
          >
            {isMuted ? (
              <VolumeX className="w-4 h-4 text-[#ffb1c4]" />
            ) : (
              <Volume2 className="w-4 h-4" />
            )}
          </button>
        </div>
      </div>
    </div>
  );
};
