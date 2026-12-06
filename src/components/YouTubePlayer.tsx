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

export interface YouTubePlayerHandle {
  seekTo: (seconds: number, allowSeekAhead?: boolean) => void;
  playRange: (startSec: number, endSec: number) => void;
  playRanges?: (ranges: Array<{ startTime: number; endTime: number }>) => void;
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
  autoPauseAtSec: number | null;
  activeSegmentStartTime?: number;
  onTimeUpdate: (timeSec: number) => void;
  onPlayStateChange: (playing: boolean) => void;
  onPlaybackRateChange: (rate: number) => void;
  onToggleLoopSegment: () => void;
  onPrevSegment: () => void;
  onNextSegment: () => void;
  onAutoPauseReached?: () => void;
  onVideoEnded?: () => void;
  playerRefOut: React.MutableRefObject<YouTubePlayerHandle | null>;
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
  autoPauseAtSec,
  activeSegmentStartTime,
  onTimeUpdate,
  onPlayStateChange,
  onPlaybackRateChange,
  onToggleLoopSegment,
  onPrevSegment,
  onNextSegment,
  onAutoPauseReached,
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

  const seekGuardRef = useRef<{
    targetStart: number;
    targetEnd: number;
    armedAtMs: number;
    hasReachedRange: boolean;
    seekAttempts: number;
    lastSeekAtMs: number;
  } | null>(null);

  const rangeQueueRef = useRef<Array<{ startTime: number; endTime: number }>>([]);
  const autoPauseRef = useRef<number | null>(autoPauseAtSec);
  const prevAutoPausePropRef = useRef<number | null>(autoPauseAtSec);

  useEffect(() => {
    if (autoPauseAtSec === prevAutoPausePropRef.current) {
      return;
    }
    prevAutoPausePropRef.current = autoPauseAtSec;
    autoPauseRef.current = autoPauseAtSec;
    if (autoPauseAtSec === null) {
      seekGuardRef.current = null;
      rangeQueueRef.current = [];
    }
  }, [autoPauseAtSec]);

  const onTimeUpdateRef = useRef(onTimeUpdate);
  onTimeUpdateRef.current = onTimeUpdate;

  const onPlayStateChangeRef = useRef(onPlayStateChange);
  onPlayStateChangeRef.current = onPlayStateChange;

  const onAutoPauseReachedRef = useRef(onAutoPauseReached);
  onAutoPauseReachedRef.current = onAutoPauseReached;

  const onVideoEndedRef = useRef(onVideoEnded);
  onVideoEndedRef.current = onVideoEnded;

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
                  if (ytPlayerRef.current?.seekTo) {
                    ytPlayerRef.current.seekTo(seconds, allowSeekAhead);
                    lastReportedTimeRef.current = seconds;
                    onTimeUpdateRef.current(seconds);
                  }
                },
                playRange: (startSec: number, endSec: number) => {
                  rangeQueueRef.current = [];
                  autoPauseRef.current = endSec;
                  const now = Date.now();
                  seekGuardRef.current = {
                    targetStart: startSec,
                    targetEnd: endSec,
                    armedAtMs: now,
                    hasReachedRange: false,
                    seekAttempts: 1,
                    lastSeekAtMs: now,
                  };
                  if (ytPlayerRef.current?.seekTo) {
                    ytPlayerRef.current.seekTo(startSec, true);
                    lastReportedTimeRef.current = startSec;
                    onTimeUpdateRef.current(startSec);
                  }
                  ytPlayerRef.current?.playVideo?.();
                },
                playRanges: (ranges: Array<{ startTime: number; endTime: number }>) => {
                  const valid = ranges.filter(
                    (r) =>
                      Number.isFinite(r.startTime) &&
                      Number.isFinite(r.endTime) &&
                      r.endTime > r.startTime + 0.05
                  );
                  if (valid.length === 0) return;
                  const [first, ...rest] = valid;
                  rangeQueueRef.current = rest;
                  autoPauseRef.current = first.endTime;
                  const now = Date.now();
                  seekGuardRef.current = {
                    targetStart: first.startTime,
                    targetEnd: first.endTime,
                    armedAtMs: now,
                    hasReachedRange: false,
                    seekAttempts: 1,
                    lastSeekAtMs: now,
                  };
                  if (ytPlayerRef.current?.seekTo) {
                    ytPlayerRef.current.seekTo(first.startTime, true);
                    lastReportedTimeRef.current = first.startTime;
                    onTimeUpdateRef.current(first.startTime);
                  }
                  ytPlayerRef.current?.playVideo?.();
                },
                play: () => {
                  ytPlayerRef.current?.playVideo?.();
                },
                pause: () => {
                  seekGuardRef.current = null;
                  rangeQueueRef.current = [];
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
              if (event.data === YTState.PLAYING) {
                // Re-enforce seek if YouTube ignored pre-play seekTo on a CUED/UNSTARTED player
                const guard = seekGuardRef.current;
                if (guard && !guard.hasReachedRange && typeof event.target?.getCurrentTime === 'function') {
                  const cur = event.target.getCurrentTime();
                  if (
                    typeof cur === 'number' &&
                    !Number.isNaN(cur) &&
                    (cur < guard.targetStart - 1.2 || cur > guard.targetEnd - 0.12) &&
                    guard.seekAttempts < 4 &&
                    Date.now() - guard.lastSeekAtMs >= 300
                  ) {
                    guard.seekAttempts += 1;
                    guard.lastSeekAtMs = Date.now();
                    event.target.seekTo?.(guard.targetStart, true);
                  }
                }
                onPlayStateChangeRef.current(true);
              } else if (event.data === YTState.ENDED) {
                onPlayStateChangeRef.current(false);
                if (onVideoEndedRef.current) {
                  onVideoEndedRef.current();
                }
              } else if (
                event.data === YTState.PAUSED ||
                event.data === YTState.CUED
              ) {
                onPlayStateChangeRef.current(false);
              }
            },
            onError: () => {
              if (!isMounted) return;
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
      seekGuardRef.current = null;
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
      const state = player.getPlayerState?.();
      if (state === window.YT?.PlayerState?.PLAYING) {
        const t = player.getCurrentTime();
        if (typeof t === 'number' && !Number.isNaN(t)) {
          const guard = seekGuardRef.current;
          if (guard && !guard.hasReachedRange) {
            const now = Date.now();
            const inRange =
              t >= guard.targetStart - 1.5 && t <= guard.targetEnd - 0.12;
            const settledTimeout = now - guard.armedAtMs > 2800;

            if (inRange) {
              guard.hasReachedRange = true;
            } else if (
              (t < guard.targetStart - 1.2 || t > guard.targetEnd - 0.12) &&
              guard.seekAttempts < 4 &&
              now - guard.lastSeekAtMs >= 450
            ) {
              // Retry seek in BOTH directions (before targetStart OR past targetEnd)
              guard.seekAttempts += 1;
              guard.lastSeekAtMs = now;
              player.seekTo(guard.targetStart, true);
              return;
            } else if (settledTimeout && t >= guard.targetStart - 1.5) {
              // Escape hatch: never deadlock auto-pause if playback already reached or passed targetEnd
              guard.hasReachedRange = true;
            } else {
              return;
            }
          }

          if (Math.abs(t - lastReportedTimeRef.current) >= 0.16) {
            lastReportedTimeRef.current = t;
            onTimeUpdateRef.current(t);
          }

          if (
            autoPauseRef.current !== null &&
            t >= autoPauseRef.current - 0.08
          ) {
            // If additional non-contiguous ranges are queued, advance cleanly to the next block
            if (rangeQueueRef.current.length > 0) {
              const nextRange = rangeQueueRef.current.shift()!;
              const now = Date.now();
              autoPauseRef.current = nextRange.endTime;
              seekGuardRef.current = {
                targetStart: nextRange.startTime,
                targetEnd: nextRange.endTime,
                armedAtMs: now,
                hasReachedRange: false,
                seekAttempts: 1,
                lastSeekAtMs: now,
              };
              player.seekTo(nextRange.startTime, true);
              lastReportedTimeRef.current = nextRange.startTime;
              onTimeUpdateRef.current(nextRange.startTime);
              return;
            }

            autoPauseRef.current = null;
            seekGuardRef.current = null;
            player.pauseVideo();
            onPlayStateChangeRef.current(false);
            if (onAutoPauseReachedRef.current) {
              onAutoPauseReachedRef.current();
            }
            return;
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
    }, 80);

    return () => window.clearInterval(interval);
  }, [isReady]);

  const handleTogglePlay = () => {
    const player = ytPlayerRef.current;
    if (!player || !isReady) return;
    seekGuardRef.current = null;
    if (isPlaying) {
      player.pauseVideo();
    } else {
      autoPauseRef.current = null;
      player.playVideo();
    }
  };

  const handleReplaySegment = () => {
    const player = ytPlayerRef.current;
    if (!player || !isReady) return;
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
    <div className="bg-white border border-slate-200 rounded-xl overflow-hidden min-w-0">
      {/* 16:9 Embedded Video Container */}
      <div className="relative aspect-video w-full bg-slate-950">
        <div ref={containerRef} className="w-full h-full" />
        {playerError && (
          <div className="absolute inset-0 bg-slate-900/90 flex items-center justify-center p-4 sm:p-6 text-center">
            <p className="text-xs sm:text-sm text-slate-200 max-w-md">{playerError}</p>
          </div>
        )}
      </div>

      {/* Synchronized Transport & Loop Deck (U01: wraps cleanly at 320px-599px) */}
      <div className="px-3 sm:px-4 py-3 bg-[#151925] border-t border-[#525a6d] flex flex-wrap items-center justify-between gap-2.5 min-w-0">
        <div className="flex flex-wrap items-center gap-1.5 min-w-0 max-w-full">
          <button
            type="button"
            onClick={onPrevSegment}
            title="Previous Sentence Segment"
            aria-label="Previous Sentence Segment"
            className="p-2 text-[#b8c1d4] hover:text-[#eef1fa] hover:bg-[#332b57] rounded-lg transition-colors cursor-pointer shrink-0"
          >
            <SkipBack className="w-4 h-4" />
          </button>

          <button
            type="button"
            onClick={handleTogglePlay}
            className="flex items-center gap-1.5 px-3 sm:px-4 py-2 bg-[#c3bbff] hover:bg-[#d5cfff] text-[#151925] text-xs font-semibold rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            {isPlaying ? (
              <Pause className="w-3.5 h-3.5" />
            ) : (
              <Play className="w-3.5 h-3.5" />
            )}
            <span>{isPlaying ? 'Pause' : 'Play'}</span>
          </button>

          <button
            type="button"
            onClick={onNextSegment}
            title="Next Sentence Segment"
            aria-label="Next Sentence Segment"
            className="p-2 text-[#b8c1d4] hover:text-[#eef1fa] hover:bg-[#332b57] rounded-lg transition-colors cursor-pointer shrink-0"
          >
            <SkipForward className="w-4 h-4" />
          </button>

          <button
            type="button"
            onClick={handleReplaySegment}
            title="Replay Current Segment"
            className="flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-[#b8c1d4] hover:text-[#eef1fa] hover:bg-[#332b57] rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span>Replay</span>
          </button>

          <button
            type="button"
            onClick={onToggleLoopSegment}
            aria-pressed={Boolean(loopSegment)}
            className={`flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              loopSegment
                ? 'bg-[#c3bbff] text-[#151925] border border-[#c3bbff]'
                : 'text-[#b8c1d4] hover:text-[#eef1fa] hover:bg-[#332b57]'
            }`}
          >
            <Repeat className="w-3.5 h-3.5" />
            <span>{loopSegment ? 'Looping' : 'Loop'}</span>
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2 sm:gap-3 min-w-0 max-w-full">
          <div className="text-xs font-mono-tabular text-[#b8c1d4] shrink-0">
            <span>{formatTimestamp(currentTime)}</span>
          </div>

          <span className="text-[#525a6d] hidden sm:inline" aria-hidden="true">
            ·
          </span>

          {/* Speed Control */}
          <div
            className="flex flex-wrap items-center gap-1 bg-[#1e2331] border border-[#525a6d] p-0.5 rounded-lg max-w-full"
            role="group"
            aria-label="Playback speed"
          >
            {rates.map((r) => (
              <button
                key={r}
                type="button"
                aria-pressed={Math.abs(playbackRate - r) < 0.01}
                onClick={() => handleRateChange(r)}
                className={`px-2 py-1 text-xs font-mono-tabular rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  Math.abs(playbackRate - r) < 0.01
                    ? 'bg-[#332b57] text-[#eef1fa] font-semibold border border-[#c3bbff]/50'
                    : 'text-[#b8c1d4] hover:text-[#eef1fa]'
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
            className="p-1.5 text-[#b8c1d4] hover:text-[#eef1fa] rounded-lg transition-colors cursor-pointer shrink-0"
          >
            {isMuted ? (
              <VolumeX className="w-4 h-4 text-amber-400" />
            ) : (
              <Volume2 className="w-4 h-4" />
            )}
          </button>
        </div>
      </div>
    </div>
  );
};
