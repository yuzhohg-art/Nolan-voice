import {
  ChevronLeft,
  ChevronRight,
  Pause,
  Play,
  RotateCcw,
  RotateCw,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { formatTimecode, withMediaToken } from '../lib/api';
import type { DialogueSegment, SubtitleStyle } from '../types';

interface VideoStudioPlayerProps {
  videoUrl: string;
  youtubeId?: string;
  detectedLanguage?: string;
  segments: DialogueSegment[];
  subtitleStyle: SubtitleStyle;
  showSubtitles?: boolean;
  seekToSec?: number | null;
  onTimeUpdate?: (sec: number) => void;
}

interface YTPlayerInstance {
  playVideo: () => void;
  pauseVideo: () => void;
  seekTo: (seconds: number, allowSeekAhead: boolean) => void;
  mute: () => void;
  unMute: () => void;
  setPlaybackRate?: (rate: number) => void;
  getCurrentTime: () => number;
  getDuration: () => number;
  getPlayerState: () => number;
  destroy: () => void;
}

declare global {
  interface Window {
    YT?: {
      Player: new (
        el: HTMLElement | string,
        opts: {
          videoId: string;
          playerVars?: Record<string, string | number>;
          events?: {
            onReady?: (e: { target: YTPlayerInstance }) => void;
            onStateChange?: (e: { data: number; target: YTPlayerInstance }) => void;
          };
        }
      ) => YTPlayerInstance;
      PlayerState?: {
        PLAYING: number;
        PAUSED: number;
        ENDED: number;
      };
    };
    onYouTubeIframeAPIReady?: () => void;
  }
}

let ytApiPromise: Promise<void> | null = null;
function loadYouTubeIframeApi(): Promise<void> {
  if (typeof window === 'undefined') return Promise.resolve();
  if (window.YT?.Player) return Promise.resolve();
  if (ytApiPromise) return ytApiPromise;

  ytApiPromise = new Promise<void>((resolve) => {
    const prev = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => {
      prev?.();
      resolve();
    };
    const script = document.createElement('script');
    script.src = 'https://www.youtube.com/iframe_api';
    script.async = true;
    document.head.appendChild(script);
  });

  return ytApiPromise;
}

const SPEED_OPTIONS = [0.75, 1, 1.25, 1.5, 2];

const NEON_COLORS = new Set(['#22D3EE', '#F472B6', '#38BDF8', '#A855F7']);

function getSubtitleTextShadow(style: SubtitleStyle, isOverlay: boolean): string {
  if (!style.outline) return 'none';
  const upper = style.textColor.toUpperCase();
  const baseOutline = isOverlay
    ? '0 1px 3px rgba(0,0,0,0.95), 0 0 8px rgba(0,0,0,0.85)'
    : '0 1px 2px rgba(0,0,0,0.9)';
  if (NEON_COLORS.has(upper)) {
    return `${baseOutline}, 0 0 14px ${upper}66`;
  }
  return baseOutline;
}

function findActiveSegment(
  sortedSegments: DialogueSegment[],
  t: number
): DialogueSegment | undefined {
  let lo = 0;
  let hi = sortedSegments.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const seg = sortedSegments[mid];
    if (t < seg.startSec) {
      hi = mid - 1;
    } else if (t > seg.endSec) {
      lo = mid + 1;
    } else {
      return seg;
    }
  }
  return undefined;
}

interface TimedWord {
  word: string;
  startSec: number;
  endSec: number;
}

function buildTimedWords(
  text: string,
  startSec: number,
  endSec: number
): TimedWord[] {
  const words = text.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  const totalDur = Math.max(0.3, endSec - startSec);
  const weights = words.map((w) => {
    const coreLen = Math.max(2, w.replace(/[^\p{L}\p{N}]/gu, '').length);
    const pause = /[.!?،؛]$/.test(w) ? 2.5 : /[,;:]$/.test(w) ? 1.2 : 0;
    return coreLen + pause;
  });
  const totalWeight = weights.reduce((acc, n) => acc + n, 0) || words.length;

  let cursor = startSec;
  return words.map((word, idx) => {
    const slice =
      idx === words.length - 1
        ? Math.max(0.08, endSec - cursor)
        : (weights[idx] / totalWeight) * totalDur;
    const item = {
      word,
      startSec: cursor,
      endSec: cursor + slice,
    };
    cursor += slice;
    return item;
  });
}

function AnimatedWordCaption({
  text,
  startSec,
  endSec,
  currentTime,
  enabled,
  variant,
}: {
  text: string;
  startSec: number;
  endSec: number;
  currentTime: number;
  enabled: boolean;
  variant: 'somali' | 'original';
}) {
  const timedWords = useMemo(
    () => buildTimedWords(text, startSec, endSec),
    [text, startSec, endSec]
  );

  if (!enabled || timedWords.length <= 1) {
    return <>{text}</>;
  }

  const clampedTime = Math.min(endSec, Math.max(startSec, currentTime));
  let activeIdx = timedWords.findIndex(
    (w) => clampedTime >= w.startSec && clampedTime < w.endSec
  );
  if (activeIdx < 0 && clampedTime >= startSec) {
    activeIdx = timedWords.length - 1;
  }

  return (
    <>
      {timedWords.map((item, idx) => {
        const isActive = idx === activeIdx;
        const isSpoken = idx < activeIdx;
        const activeClass =
          variant === 'somali'
            ? 'caption-word-active inline-block px-1.5 py-0.5 -my-0.5 rounded-md bg-[#7C5CFF]/35 text-white ring-1 ring-[#A78BFA]/80 border-b-2 border-[#C4B5FD] shadow-[0_0_12px_rgba(124,92,255,0.4)]'
            : 'caption-word-active inline-block px-1.5 py-0.5 -my-0.5 rounded-md bg-[#3B82F6]/30 text-white ring-1 ring-[#60A5FA]/75 border-b-2 border-[#93C5FD] shadow-[0_0_10px_rgba(59,130,246,0.32)]';

        const passiveClass = isSpoken
          ? 'inline-block transition-opacity duration-150 opacity-100'
          : 'inline-block transition-opacity duration-150 opacity-50';

        return (
          <span key={`${idx}_${item.word}`}>
            <span className={isActive ? activeClass : passiveClass}>
              {item.word}
            </span>
            {idx < timedWords.length - 1 ? ' ' : ''}
          </span>
        );
      })}
    </>
  );
}

export function VideoStudioPlayer({
  videoUrl,
  youtubeId,
  detectedLanguage,
  segments,
  subtitleStyle,
  showSubtitles = true,
  seekToSec,
  onTimeUpdate,
}: VideoStudioPlayerProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const ytContainerRef = useRef<HTMLDivElement | null>(null);
  const ytPlayerRef = useRef<YTPlayerInstance | null>(null);
  const mutedRef = useRef(false);
  const playbackRateRef = useRef(1);
  const ytSyncRef = useRef<{ time: number; wallMs: number }>({
    time: 0,
    wallMs: 0,
  });

  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [muted, setMuted] = useState(false);
  const [playbackRate, setPlaybackRate] = useState(1);

  const sortedSegments = useMemo(
    () => [...segments].sort((a, b) => a.startSec - b.startSec),
    [segments]
  );

  useEffect(() => {
    mutedRef.current = muted;
  }, [muted]);

  useEffect(() => {
    playbackRateRef.current = playbackRate;
  }, [playbackRate]);

  // Smooth 60fps clock during active playback for accurate word-by-word caption markers
  useEffect(() => {
    if (!isPlaying) return;
    let rafId = 0;

    const tick = () => {
      if (youtubeId) {
        const elapsed =
          ((performance.now() - ytSyncRef.current.wallMs) / 1000) *
          playbackRateRef.current;
        const est = ytSyncRef.current.time + Math.max(0, elapsed);
        const bounded = duration > 0 ? Math.min(duration, est) : est;
        setCurrentTime(bounded);
      } else if (videoRef.current) {
        const t = videoRef.current.currentTime;
        setCurrentTime(t);
      }
      rafId = window.requestAnimationFrame(tick);
    };

    rafId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(rafId);
  }, [isPlaying, youtubeId, duration]);

  // Mount YouTube IFrame Player when youtubeId is provided
  useEffect(() => {
    if (!youtubeId) return;
    let cancelled = false;
    let pollTimer: number | null = null;

    setCurrentTime(0);
    setDuration(0);
    setIsPlaying(false);
    ytSyncRef.current = { time: 0, wallMs: performance.now() };

    void loadYouTubeIframeApi().then(() => {
      if (cancelled || !ytContainerRef.current || !window.YT?.Player) return;
      ytContainerRef.current.innerHTML = '';
      const mountEl = document.createElement('div');
      mountEl.className = 'w-full h-full';
      ytContainerRef.current.appendChild(mountEl);

      ytPlayerRef.current = new window.YT.Player(mountEl, {
        videoId: youtubeId,
        playerVars: {
          rel: 0,
          modestbranding: 1,
          playsinline: 1,
          origin: window.location.origin,
        },
        events: {
          onReady: (ev) => {
            if (cancelled) return;
            const dur = ev.target.getDuration();
            if (dur > 0) setDuration(dur);
            if (mutedRef.current) {
              ev.target.mute();
            } else {
              ev.target.unMute();
            }
          },
          onStateChange: (ev) => {
            if (cancelled) return;
            const playing = ev.data === 1;
            const t = ev.target.getCurrentTime?.();
            if (Number.isFinite(t)) {
              ytSyncRef.current = { time: t, wallMs: performance.now() };
              setCurrentTime(t);
            }
            setIsPlaying(playing);
            const dur = ev.target.getDuration();
            if (dur > 0) setDuration(dur);
          },
        },
      });

      pollTimer = window.setInterval(() => {
        const player = ytPlayerRef.current;
        if (!player || typeof player.getCurrentTime !== 'function') return;
        const t = player.getCurrentTime();
        if (Number.isFinite(t)) {
          ytSyncRef.current = { time: t, wallMs: performance.now() };
          setCurrentTime(t);
          onTimeUpdate?.(t);
        }
      }, 150);
    });

    return () => {
      cancelled = true;
      if (pollTimer !== null) window.clearInterval(pollTimer);
      try {
        ytPlayerRef.current?.destroy();
      } catch {
        // Ignore teardown issues
      }
      ytPlayerRef.current = null;
    };
  }, [youtubeId]);

  // External seek requests (e.g., clicking a subtitle row)
  useEffect(() => {
    if (seekToSec === null || seekToSec === undefined) return;
    ytSyncRef.current = { time: seekToSec, wallMs: performance.now() };
    if (youtubeId && ytPlayerRef.current) {
      ytPlayerRef.current.seekTo(seekToSec, true);
      setCurrentTime(seekToSec);
    } else if (videoRef.current) {
      videoRef.current.currentTime = seekToSec;
      setCurrentTime(seekToSec);
    }
  }, [seekToSec, youtubeId]);

  // Synchronize mute & playback speed
  useEffect(() => {
    if (youtubeId && ytPlayerRef.current) {
      if (muted) {
        ytPlayerRef.current.mute();
      } else {
        ytPlayerRef.current.unMute();
      }
      ytPlayerRef.current.setPlaybackRate?.(playbackRate);
    } else if (videoRef.current) {
      videoRef.current.muted = muted;
      videoRef.current.playbackRate = playbackRate;
    }
  }, [muted, playbackRate, youtubeId]);

  const togglePlay = () => {
    if (youtubeId && ytPlayerRef.current) {
      const state = ytPlayerRef.current.getPlayerState?.();
      if (state !== 1) {
        ytPlayerRef.current.playVideo();
        setIsPlaying(true);
      } else {
        ytPlayerRef.current.pauseVideo();
        setIsPlaying(false);
      }
      return;
    }

    const video = videoRef.current;
    if (!video) return;

    if (video.paused) {
      void video.play();
      setIsPlaying(true);
    } else {
      video.pause();
      setIsPlaying(false);
    }
  };

  const handleScrub = (nextTime: number) => {
    const safe = Math.max(0, duration > 0 ? Math.min(duration, nextTime) : nextTime);
    if (youtubeId && ytPlayerRef.current) {
      ytPlayerRef.current.seekTo(safe, true);
    } else if (videoRef.current) {
      videoRef.current.currentTime = safe;
    }
    setCurrentTime(safe);
    onTimeUpdate?.(safe);
  };

  const jumpRelativeCue = (dir: -1 | 1) => {
    if (sortedSegments.length === 0) return;
    if (dir === -1) {
      const prev = [...sortedSegments]
        .reverse()
        .find((s) => s.startSec < currentTime - 0.35);
      handleScrub((prev ?? sortedSegments[0]).startSec + 0.01);
    } else {
      const next = sortedSegments.find((s) => s.startSec > currentTime + 0.15);
      if (next) handleScrub(next.startSec + 0.01);
    }
  };

  const activeSegment = useMemo(
    () => findActiveSegment(sortedSegments, currentTime),
    [sortedSegments, currentTime]
  );

  const isOverlayMode = subtitleStyle.subtitlePlacement === 'overlay';
  const showOriginal = subtitleStyle.showOriginalText !== false;
  const wordHighlight = subtitleStyle.wordHighlight !== false;
  const sourceLangLabel = detectedLanguage?.trim() || 'Original';
  const cueProgressRatio = activeSegment
    ? Math.min(
        1,
        Math.max(
          0,
          (currentTime - activeSegment.startSec) /
            Math.max(0.25, activeSegment.endSec - activeSegment.startSec)
        )
      )
    : 0;
  const positionClass =
    subtitleStyle.position === 'top'
      ? 'top-6'
      : subtitleStyle.position === 'middle'
      ? 'top-1/2 -translate-y-1/2'
      : 'bottom-7';

  return (
    <div className="rounded-xl border border-white/10 bg-[#0D0F17] overflow-hidden">
      {/* Clean Unobstructed Video Frame */}
      <div className="relative aspect-video bg-black flex items-center justify-center">
        {youtubeId ? (
          <div ref={ytContainerRef} className="w-full h-full" />
        ) : (
          <video
            ref={videoRef}
            src={withMediaToken(videoUrl)}
            playsInline
            onLoadedMetadata={(e) => {
              setDuration(e.currentTarget.duration || 0);
              e.currentTarget.playbackRate = playbackRate;
            }}
            onTimeUpdate={(e) => {
              const t = e.currentTarget.currentTime;
              setCurrentTime(t);
              onTimeUpdate?.(t);
            }}
            onPlay={() => setIsPlaying(true)}
            onPause={() => setIsPlaying(false)}
            onEnded={() => setIsPlaying(false)}
            onClick={togglePlay}
            className="w-full h-full object-contain cursor-pointer"
          />
        )}

        {/* Animated Bilingual Overlay Subtitle Inside Video */}
        {showSubtitles && isOverlayMode && activeSegment && (
          <div
            className={`pointer-events-none absolute left-4 right-4 flex justify-center px-4 ${positionClass}`}
          >
            <div
              key={activeSegment.id}
              className="caption-cue-enter max-w-[90%] px-4 py-2 rounded-lg text-center space-y-1.5 backdrop-blur-[2px]"
              style={{
                backgroundColor: `rgba(6, 8, 14, ${Math.max(0.4, subtitleStyle.backgroundOpacity)})`,
              }}
            >
              <div
                dir="auto"
                className="leading-snug text-balance"
                style={{
                  fontFamily: subtitleStyle.fontFamily,
                  fontSize: `${Math.max(15, Math.round(subtitleStyle.fontSize * 0.72))}px`,
                  color: subtitleStyle.textColor,
                  fontWeight: subtitleStyle.bold ? 700 : 400,
                  textShadow: getSubtitleTextShadow(subtitleStyle, true),
                }}
              >
                <AnimatedWordCaption
                  text={activeSegment.somaliText}
                  startSec={activeSegment.startSec}
                  endSec={activeSegment.endSec}
                  currentTime={currentTime}
                  enabled={wordHighlight}
                  variant="somali"
                />
              </div>

              {showOriginal && activeSegment.originalText && (
                <div
                  dir="auto"
                  className="caption-line-reveal pt-1.5 border-t border-white/15 leading-snug text-[#D6DDF0]"
                  style={{
                    fontFamily: subtitleStyle.fontFamily,
                    fontSize: `${Math.max(12, Math.round(subtitleStyle.fontSize * 0.5))}px`,
                    textShadow: subtitleStyle.outline
                      ? '0 1px 2px rgba(0,0,0,0.92)'
                      : 'none',
                  }}
                >
                  <AnimatedWordCaption
                    text={activeSegment.originalText}
                    startSec={activeSegment.startSec}
                    endSec={activeSegment.endSec}
                    currentTime={currentTime}
                    enabled={wordHighlight}
                    variant="original"
                  />
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Dedicated Animated Bilingual Caption Stage Below Video */}
      {showSubtitles && !isOverlayMode && (
        <div
          className="relative border-t border-white/10 px-6 py-5 min-h-[152px] flex flex-col items-center justify-center text-center transition-colors"
          style={{
            backgroundColor: `rgba(8, 9, 15, ${Math.max(0.84, subtitleStyle.backgroundOpacity)})`,
          }}
        >
          {/* Live Cue Progress Line */}
          <div className="absolute top-0 left-0 right-0 h-[2px] bg-white/5 overflow-hidden">
            {activeSegment && (
              <div
                className="h-full w-full origin-left bg-[#7C5CFF] transition-transform duration-100 ease-linear"
                style={{ transform: `scaleX(${cueProgressRatio})` }}
              />
            )}
          </div>

          {activeSegment ? (
            <div key={activeSegment.id} className="caption-cue-enter w-full max-w-3xl space-y-3">
              {/* Quiet Cue Metadata Header */}
              <div className="text-[11px] font-mono tabular-nums text-[#8B7BFF] flex flex-wrap items-center justify-center gap-2">
                <span>#{activeSegment.index}</span>
                <span aria-hidden="true">·</span>
                <span>{activeSegment.speakerLabel}</span>
                <span aria-hidden="true">·</span>
                <span>
                  {formatTimecode(activeSegment.startSec)} –{' '}
                  {formatTimecode(activeSegment.endSec)}
                </span>
              </div>

              {/* Primary Somali Translation with Word-by-Word Marker */}
              <div className="space-y-1.5">
                <div className="text-[11px] font-medium text-[#8D95B0]">
                  Turjumaada · Somali
                </div>
                <p
                  dir="auto"
                  className="leading-relaxed text-balance px-2"
                  style={{
                    fontFamily: subtitleStyle.fontFamily,
                    fontSize: `${Math.max(17, Math.round(subtitleStyle.fontSize * 0.8))}px`,
                    color: subtitleStyle.textColor,
                    fontWeight: subtitleStyle.bold ? 700 : 400,
                    textShadow: getSubtitleTextShadow(subtitleStyle, false),
                  }}
                >
                  <AnimatedWordCaption
                    text={activeSegment.somaliText}
                    startSec={activeSegment.startSec}
                    endSec={activeSegment.endSec}
                    currentTime={currentTime}
                    enabled={wordHighlight}
                    variant="somali"
                  />
                </p>
              </div>

              {/* Original Video Language Underneath with Word-by-Word Marker */}
              {showOriginal && activeSegment.originalText && (
                <div className="caption-line-reveal pt-2.5 border-t border-white/10 space-y-1.5">
                  <div className="text-[11px] font-medium text-[#7F87A3]">
                    Luuqadda Muuqaalka · {sourceLangLabel}
                  </div>
                  <p
                    dir="auto"
                    className="text-sm sm:text-[15px] leading-relaxed text-[#CBD2E6] max-w-2xl mx-auto text-balance"
                  >
                    <AnimatedWordCaption
                      text={activeSegment.originalText}
                      startSec={activeSegment.startSec}
                      endSec={activeSegment.endSec}
                      currentTime={currentTime}
                      enabled={wordHighlight}
                      variant="original"
                    />
                  </p>
                </div>
              )}
            </div>
          ) : (
            <div className="text-xs text-[#7F87A3] max-w-md leading-relaxed">
              {segments.length > 0
                ? 'Luuqadda muuqaalka iyo turjumaada Soomaaliga ah waxay si toos ah uga soo muuqan doonaan halkan.'
                : 'No Somali subtitles generated for this video yet.'}
            </div>
          )}
        </div>
      )}

      {/* Precision Subtitle Transport Bar */}
      <div className="px-4 py-3 border-t border-white/10 bg-[#11131D] space-y-2.5">
        <div className="relative flex items-center">
          <input
            type="range"
            min={0}
            max={duration || 100}
            step={0.05}
            value={currentTime}
            onChange={(e) => handleScrub(Number(e.target.value))}
            aria-label="Video playback timeline"
            className="w-full h-1.5 bg-white/10 rounded-full appearance-none cursor-pointer accent-[#7C5CFF]"
          />
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={togglePlay}
              className="inline-flex items-center justify-center w-9 h-9 rounded-lg bg-[#7C5CFF] hover:bg-[#6A48F5] text-white transition-colors"
              aria-label={isPlaying ? 'Pause video' : 'Play video'}
            >
              {isPlaying ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4 ml-0.5" />}
            </button>

            <button
              type="button"
              onClick={() => handleScrub(currentTime - 2)}
              title="Back 2s"
              aria-label="Back 2 seconds"
              className="inline-flex items-center justify-center h-9 px-2 rounded-lg border border-white/10 bg-[#181B28] hover:bg-white/10 text-[#C6CBE0] text-xs font-mono tabular-nums gap-1"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              2s
            </button>

            <button
              type="button"
              onClick={() => handleScrub(currentTime + 2)}
              title="Forward 2s"
              aria-label="Forward 2 seconds"
              className="inline-flex items-center justify-center h-9 px-2 rounded-lg border border-white/10 bg-[#181B28] hover:bg-white/10 text-[#C6CBE0] text-xs font-mono tabular-nums gap-1"
            >
              2s
              <RotateCw className="w-3.5 h-3.5" />
            </button>

            <button
              type="button"
              onClick={() => setMuted((m) => !m)}
              className="inline-flex items-center justify-center w-9 h-9 rounded-lg border border-white/10 bg-[#181B28] hover:bg-white/10 text-[#C6CBE0] transition-colors"
              aria-label={muted ? 'Unmute audio' : 'Mute audio'}
            >
              {muted ? <VolumeX className="w-4 h-4" /> : <Volume2 className="w-4 h-4" />}
            </button>

            <span className="font-mono text-xs text-[#A5ACC4] tabular-nums ml-1">
              {formatTimecode(currentTime)} / {formatTimecode(duration)}
            </span>
          </div>

          <div className="flex items-center gap-2">
            {sortedSegments.length > 0 && (
              <div className="flex items-center gap-1 rounded-lg border border-white/10 bg-[#090A0F] p-0.5">
                <button
                  type="button"
                  onClick={() => jumpRelativeCue(-1)}
                  className="inline-flex items-center gap-0.5 px-2 py-1 rounded text-xs text-[#B5BDD6] hover:text-white hover:bg-white/10 whitespace-nowrap"
                >
                  <ChevronLeft className="w-3.5 h-3.5" />
                  Prev
                </button>
                <button
                  type="button"
                  onClick={() => jumpRelativeCue(1)}
                  className="inline-flex items-center gap-0.5 px-2 py-1 rounded text-xs text-[#B5BDD6] hover:text-white hover:bg-white/10 whitespace-nowrap"
                >
                  Next
                  <ChevronRight className="w-3.5 h-3.5" />
                </button>
              </div>
            )}

            <select
              value={playbackRate}
              onChange={(e) => setPlaybackRate(Number(e.target.value))}
              aria-label="Playback speed"
              className="px-2 py-1.5 rounded-lg border border-white/10 bg-[#090A0F] text-xs font-mono text-white tabular-nums"
            >
              {SPEED_OPTIONS.map((rate) => (
                <option key={rate} value={rate}>
                  {rate}x
                </option>
              ))}
            </select>
          </div>
        </div>
      </div>
    </div>
  );
}
