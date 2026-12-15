import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Film,
  Lock,
  Maximize2,
  Pause,
  Play,
  Repeat,
  RotateCcw,
  Scissors,
  Sparkles,
  Square,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import { resolveClipActiveVisionAtTime } from "../../shared/clip-director-engine";
import { formatShortZoneBadge, PHOTO_SHOT_LABELS_BG } from "../../shared/photo-shot-tags";
import {
  isMobileConstrainedBrowser,
  releaseVideoElementDecoder,
  type LoadedDirectorClip,
} from "../clip-analyzer";

const MIN_TRIM_SPAN_SEC = 0.3;
const FILMSTRIP_CACHE_MAX = 14;
const filmstripCache = new Map<string, string[]>();

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function round1(v: number): number {
  return Math.round(v * 10) / 10;
}

function formatSecClock(sec: number): string {
  const safe = Math.max(0, Number.isFinite(sec) ? sec : 0);
  const mins = Math.floor(safe / 60);
  const rem = safe - mins * 60;
  if (mins > 0) {
    return `${mins}:${rem < 10 ? "0" : ""}${rem.toFixed(1)}`;
  }
  return `${rem.toFixed(1)}s`;
}

function getClipCacheKey(clip: LoadedDirectorClip): string {
  return `${clip.clipId}_${clip.file?.size || 0}_${clip.file?.lastModified || 0}`;
}

/**
 * Lazily samples a lightweight horizontal filmstrip for the scrubber track from `clip.file`,
 * immediately releasing the temporary decoder afterward so iOS Safari / WebKit RAM stays low.
 */
async function extractClipFilmstripThumbs(
  clip: LoadedDirectorClip,
  frameCount: number,
  signal: { cancelled: boolean },
): Promise<string[]> {
  if (!clip.file || clip.file.size < 32 || typeof document === "undefined") return [];
  const cacheKey = getClipCacheKey(clip);
  const cached = filmstripCache.get(cacheKey);
  if (cached && cached.length >= 2) return cached;

  const url = URL.createObjectURL(clip.file);
  const video = document.createElement("video");
  video.muted = true;
  video.defaultMuted = true;
  video.playsInline = true;
  video.preload = "auto";
  video.setAttribute("playsinline", "true");
  video.setAttribute("webkit-playsinline", "true");
  video.src = url;

  const thumbs: string[] = [];
  try {
    await new Promise<void>((resolve, reject) => {
      const tid = window.setTimeout(() => reject(new Error("filmstrip_meta_timeout")), 5000);
      video.onloadedmetadata = () => {
        window.clearTimeout(tid);
        resolve();
      };
      video.onerror = () => {
        window.clearTimeout(tid);
        reject(new Error("filmstrip_meta_error"));
      };
    });

    if (signal.cancelled) return [];
    const dur = Math.max(0.4, Number.isFinite(video.duration) ? video.duration : clip.duration);
    const vw = video.videoWidth || clip.width || 160;
    const vh = video.videoHeight || clip.height || 90;
    const targetH = 64;
    const targetW = Math.max(38, Math.min(120, Math.round((vw / Math.max(1, vh)) * targetH)));

    const canvas = document.createElement("canvas");
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext("2d");
    if (!ctx) return [];

    for (let i = 0; i < frameCount; i++) {
      if (signal.cancelled) return [];
      const ratio = frameCount === 1 ? 0.5 : (i + 0.5) / frameCount;
      const t = clamp(ratio * dur, 0.02, Math.max(0.02, dur - 0.04));
      await new Promise<void>((resolve) => {
        let settled = false;
        const finish = () => {
          if (settled) return;
          settled = true;
          window.clearTimeout(tid);
          video.onseeked = null;
          resolve();
        };
        const tid = window.setTimeout(finish, 900);
        video.onseeked = finish;
        try {
          video.currentTime = t;
        } catch {
          finish();
        }
      });
      if (signal.cancelled) return [];
      try {
        ctx.drawImage(video, 0, 0, targetW, targetH);
        thumbs.push(canvas.toDataURL("image/jpeg", 0.58));
      } catch {
        // Ignore single-frame capture failures cleanly
      }
    }

    if (thumbs.length >= 2) {
      if (filmstripCache.size >= FILMSTRIP_CACHE_MAX) {
        const oldestKey = filmstripCache.keys().next().value;
        if (oldestKey) filmstripCache.delete(oldestKey);
      }
      filmstripCache.set(cacheKey, thumbs);
    }
    return thumbs;
  } catch {
    return [];
  } finally {
    releaseVideoElementDecoder(video, url);
  }
}

export interface ClipTrimPlayerShotContext {
  rowNumber: number;
  narrationText: string;
  estimatedDurationSec: number;
}

export interface ClipTrimPlayerProps {
  clip: LoadedDirectorClip;
  clips?: LoadedDirectorClip[];
  activeClipIndex?: number;
  onSelectClipIndex?: (idx: number) => void;
  trimStartSec: number;
  trimEndSec: number;
  isManualLocked: boolean;
  onTrimChange: (
    nextStartSec: number,
    nextEndSec: number,
    opts: { manualLocked: boolean; autoTrimApplied: boolean },
  ) => void;
  onResetAuto?: () => void;
  mode?: "docked" | "modal";
  shotContext?: ClipTrimPlayerShotContext;
  onClose?: () => void;
  collapsed?: boolean;
  onToggleCollapse?: () => void;
  containerRef?: React.RefObject<HTMLDivElement | null>;
}

type DragTarget = "scrub" | "start" | "end" | "window" | null;

/**
 * Interactive Video Clip Player & Dual-Handle Range Trimmer ("От – До сек").
 *
 * Lets the user watch every uploaded clip in real time, scrub frame-by-frame across a visual
 * filmstrip + AI-recognized keyframe markers, drag start/end handles (mouse + touch) or click
 * "Задай НАЧАЛО" / "Задай КРАЙ" at the exact live frame, and audition only the trimmed window.
 */
export const ClipTrimPlayer: React.FC<ClipTrimPlayerProps> = ({
  clip,
  clips,
  activeClipIndex = 0,
  onSelectClipIndex,
  trimStartSec,
  trimEndSec,
  isManualLocked,
  onTrimChange,
  onResetAuto,
  mode = "docked",
  shotContext,
  onClose,
  collapsed = false,
  onToggleCollapse,
  containerRef,
}) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const trackRef = useRef<HTMLDivElement | null>(null);
  const rafRef = useRef<number | null>(null);

  const [videoDuration, setVideoDuration] = useState<number>(Math.max(0.4, clip.duration || 0.4));
  const [currentTime, setCurrentTime] = useState<number>(clamp(trimStartSec, 0, Math.max(0, (clip.duration || 0.4) - 0.05)));
  const [playMode, setPlayMode] = useState<"paused" | "range" | "full">("paused");
  const [loopRange, setLoopRange] = useState<boolean>(true);
  const [muted, setMuted] = useState<boolean>(false);
  const [videoLoadError, setVideoLoadError] = useState<string>("");
  const [videoReady, setVideoReady] = useState<boolean>(false);
  const [filmstripThumbs, setFilmstripThumbs] = useState<string[]>([]);
  const [activeDrag, setActiveDrag] = useState<DragTarget>(null);

  // Refs to keep rAF loop, rapid step clicks, and pointer drag handlers reading fresh values synchronously
  const trimStartRef = useRef(trimStartSec);
  const trimEndRef = useRef(trimEndSec);
  const currentTimeRef = useRef(currentTime);
  const durationRef = useRef(videoDuration);
  const playModeRef = useRef(playMode);
  const loopRangeRef = useRef(loopRange);
  const dragModeRef = useRef<DragTarget>(null);
  const windowDragOffsetRef = useRef<{ offsetSec: number; spanSec: number }>({
    offsetSec: 0,
    spanSec: 1,
  });

  const safeDur = Math.max(0.4, videoDuration);
  const clampedStart = clamp(trimStartSec, 0, Math.max(0, safeDur - MIN_TRIM_SPAN_SEC));
  const clampedEnd = clamp(
    trimEndSec > clampedStart + MIN_TRIM_SPAN_SEC ? trimEndSec : safeDur,
    Math.min(safeDur, clampedStart + MIN_TRIM_SPAN_SEC),
    safeDur,
  );
  const selectedSpan = Math.max(0.1, clampedEnd - clampedStart);

  trimStartRef.current = clampedStart;
  trimEndRef.current = clampedEnd;
  durationRef.current = safeDur;
  playModeRef.current = playMode;
  loopRangeRef.current = loopRange;

  // Bind a single active blob URL for the currently watched clip and release immediately on switch/unmount (iOS WebKit safe)
  useEffect(() => {
    const fallbackDur = Math.max(0.4, clip.duration || 0.4);
    const startGuess = clamp(trimStartRef.current, 0, Math.max(0, fallbackDur - 0.05));
    setVideoDuration(fallbackDur);
    durationRef.current = fallbackDur;
    currentTimeRef.current = startGuess;
    setCurrentTime(startGuess);
    setPlayMode("paused");
    setVideoLoadError("");
    setVideoReady(false);

    if (collapsed) return;
    const video = videoRef.current;
    if (!video) return;

    if (!clip.file || clip.file.size < 32) {
      setVideoLoadError("Видео файлът не е наличен за директно пускане (можете да въведете секундите ръчно).");
      return;
    }

    let metaApplied = false;
    const onLoadedMeta = () => {
      if (metaApplied) return;
      metaApplied = true;
      const realDur =
        Number.isFinite(video.duration) && video.duration > 0.3
          ? Math.round(video.duration * 100) / 100
          : fallbackDur;
      durationRef.current = realDur;
      setVideoDuration(realDur);
      setVideoReady(true);
      const initialSeek = clamp(trimStartRef.current, 0, Math.max(0, realDur - 0.05));
      currentTimeRef.current = initialSeek;
      setCurrentTime(initialSeek);
      try {
        video.currentTime = initialSeek;
      } catch {
        // Ignore seek-before-ready on strict browsers
      }
    };

    const onLoadedData = () => {
      setVideoReady(true);
      if (!metaApplied && video.readyState >= 1) onLoadedMeta();
    };

    const onEnded = () => {
      if (playModeRef.current === "range" && loopRangeRef.current) {
        try {
          video.currentTime = trimStartRef.current;
          currentTimeRef.current = trimStartRef.current;
          setCurrentTime(trimStartRef.current);
          void video.play();
          return;
        } catch {}
      }
      setPlayMode("paused");
    };

    const onError = () => {
      setVideoLoadError("Браузърът не успя да декодира този видео формат за преглед.");
      setPlayMode("paused");
    };

    // Register listeners BEFORE assigning src & calling load() so fast local blob metadata events are never missed!
    video.addEventListener("loadedmetadata", onLoadedMeta);
    video.addEventListener("loadeddata", onLoadedData);
    video.addEventListener("canplay", onLoadedData);
    video.addEventListener("ended", onEnded);
    video.addEventListener("error", onError);

    const blobUrl = URL.createObjectURL(clip.file);
    video.src = blobUrl;
    video.load();
    if (video.readyState >= 1) {
      onLoadedMeta();
    }

    return () => {
      video.removeEventListener("loadedmetadata", onLoadedMeta);
      video.removeEventListener("loadeddata", onLoadedData);
      video.removeEventListener("canplay", onLoadedData);
      video.removeEventListener("ended", onEnded);
      video.removeEventListener("error", onError);
      try {
        video.pause();
        video.removeAttribute("src");
        video.load();
      } catch {}
      try {
        URL.revokeObjectURL(blobUrl);
      } catch {}
    };
  }, [clip.clipId, clip.file, clip.duration, collapsed]);

  // Keep <video muted> attribute synchronized
  useEffect(() => {
    const v = videoRef.current;
    if (v) v.muted = muted;
  }, [muted]);

  // Populate scrubber filmstrip instantly from keyframeAssets, then upgrade lazily with evenly spaced frames
  useEffect(() => {
    if (collapsed) return;
    const instant =
      clip.keyframeAssets && clip.keyframeAssets.length >= 2
        ? clip.keyframeAssets.map((k) => k.dataUrl)
        : clip.thumbDataUrl
          ? [clip.thumbDataUrl]
          : [];
    const cached = filmstripCache.get(getClipCacheKey(clip));
    if (cached && cached.length >= 2) {
      setFilmstripThumbs(cached);
      return;
    }
    setFilmstripThumbs(instant);

    // On constrained mobile devices, keep keyframeAssets if already ≥ 3 to avoid dual VideoToolbox decoder load
    const isMobile = isMobileConstrainedBrowser();
    if (isMobile && instant.length >= 3) return;

    const signal = { cancelled: false };
    const timer = window.setTimeout(() => {
      void extractClipFilmstripThumbs(clip, isMobile ? 5 : 8, signal).then((frames) => {
        if (!signal.cancelled && frames.length >= 2) {
          setFilmstripThumbs(frames);
        }
      });
    }, 180);

    return () => {
      signal.cancelled = true;
      window.clearTimeout(timer);
    };
  }, [clip.clipId, clip.file, clip.thumbDataUrl, clip.keyframeAssets, collapsed]);

  // Smooth 60fps playhead loop + exact trimEndSec range stop / loop enforcement
  useEffect(() => {
    if (playMode === "paused" || collapsed) {
      if (rafRef.current !== null) {
        window.cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      return;
    }

    const tick = () => {
      const v = videoRef.current;
      if (!v) return;
      const t = Number.isFinite(v.currentTime) ? v.currentTime : 0;
      if (playModeRef.current === "range" && t >= trimEndRef.current - 0.025) {
        if (loopRangeRef.current) {
          try {
            v.currentTime = trimStartRef.current;
            currentTimeRef.current = trimStartRef.current;
            setCurrentTime(trimStartRef.current);
          } catch {}
        } else {
          try {
            v.pause();
            v.currentTime = trimEndRef.current;
          } catch {}
          currentTimeRef.current = trimEndRef.current;
          setCurrentTime(trimEndRef.current);
          setPlayMode("paused");
          return;
        }
      } else {
        currentTimeRef.current = t;
        setCurrentTime(t);
      }
      if (!v.paused && !v.ended) {
        rafRef.current = window.requestAnimationFrame(tick);
      } else {
        setPlayMode("paused");
      }
    };

    rafRef.current = window.requestAnimationFrame(tick);
    return () => {
      if (rafRef.current !== null) {
        window.cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    };
  }, [playMode, collapsed]);

  // Close modal on Escape key
  useEffect(() => {
    if (mode !== "modal" || !onClose) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [mode, onClose]);

  const seekTo = useCallback((sec: number) => {
    const target = clamp(sec, 0, Math.max(0, durationRef.current - 0.02));
    currentTimeRef.current = target;
    setCurrentTime(target);
    const v = videoRef.current;
    if (v) {
      try {
        v.currentTime = target;
      } catch {}
    }
  }, []);

  const pausePlayback = useCallback(() => {
    const v = videoRef.current;
    if (v) {
      try {
        v.pause();
      } catch {}
    }
    setPlayMode("paused");
  }, []);

  const startPlayback = useCallback(
    async (targetMode: "range" | "full") => {
      const v = videoRef.current;
      if (!v || videoLoadError) return;
      if (playModeRef.current === targetMode && !v.paused) {
        pausePlayback();
        return;
      }
      if (targetMode === "range") {
        const cur = Number.isFinite(v.currentTime) ? v.currentTime : 0;
        if (cur < trimStartRef.current - 0.05 || cur >= trimEndRef.current - 0.15) {
          seekTo(trimStartRef.current);
        }
      } else if (v.ended || v.currentTime >= durationRef.current - 0.06) {
        seekTo(0);
      }
      setPlayMode(targetMode);
      try {
        v.muted = muted;
        await v.play();
      } catch {
        // Autoplay / audio policy fallback: mute and retry cleanly
        try {
          v.muted = true;
          setMuted(true);
          await v.play();
        } catch {
          setPlayMode("paused");
        }
      }
    },
    [muted, pausePlayback, seekTo, videoLoadError],
  );

  const commitManualTrim = useCallback(
    (nextStart: number, nextEnd: number) => {
      const dur = durationRef.current;
      const s = round1(clamp(nextStart, 0, Math.max(0, dur - MIN_TRIM_SPAN_SEC)));
      const e = round1(clamp(nextEnd, Math.min(dur, s + MIN_TRIM_SPAN_SEC), dur));
      trimStartRef.current = s;
      trimEndRef.current = e;
      onTrimChange(s, e, { manualLocked: true, autoTrimApplied: false });
    },
    [onTrimChange],
  );

  const handleMarkStartHere = useCallback(() => {
    const dur = durationRef.current;
    const t = round1(clamp(currentTimeRef.current, 0, Math.max(0, dur - MIN_TRIM_SPAN_SEC)));
    let nextEnd = trimEndRef.current;
    if (nextEnd < t + MIN_TRIM_SPAN_SEC) {
      nextEnd = Math.min(dur, Math.max(t + MIN_TRIM_SPAN_SEC, round1(t + 2.0)));
    }
    commitManualTrim(t, nextEnd);
  }, [commitManualTrim]);

  const handleMarkEndHere = useCallback(() => {
    const dur = durationRef.current;
    const t = round1(clamp(currentTimeRef.current, MIN_TRIM_SPAN_SEC, dur));
    let nextStart = trimStartRef.current;
    if (nextStart > t - MIN_TRIM_SPAN_SEC) {
      nextStart = Math.max(0, Math.min(t - MIN_TRIM_SPAN_SEC, round1(t - 2.0)));
    }
    commitManualTrim(nextStart, t);
  }, [commitManualTrim]);

  const handleStep = useCallback(
    (deltaSec: number) => {
      pausePlayback();
      seekTo(round1(currentTimeRef.current + deltaSec));
    },
    [pausePlayback, seekTo],
  );

  const handleSelectFullClip = useCallback(() => {
    const dur = round1(durationRef.current);
    onTrimChange(0, dur, { manualLocked: true, autoTrimApplied: false });
    seekTo(0);
  }, [onTrimChange, seekTo]);

  const handleResetToAuto = useCallback(() => {
    if (onResetAuto) {
      onResetAuto();
      return;
    }
    const dur = durationRef.current;
    const optS = clip.optimalStartSec != null ? clamp(clip.optimalStartSec, 0, Math.max(0, dur - MIN_TRIM_SPAN_SEC)) : 0;
    const optE =
      clip.optimalEndSec != null && clip.optimalEndSec > optS + MIN_TRIM_SPAN_SEC
        ? clamp(clip.optimalEndSec, optS + MIN_TRIM_SPAN_SEC, dur)
        : dur;
    onTrimChange(round1(optS), round1(optE), {
      manualLocked: false,
      autoTrimApplied: clip.optimalStartSec != null && clip.optimalEndSec != null,
    });
    seekTo(round1(optS));
  }, [clip.optimalEndSec, clip.optimalStartSec, onResetAuto, onTrimChange, seekTo]);

  // Pointer drag handlers for scrubber track, left handle ("От"), right handle ("До"), and window drag
  const clientXToSec = useCallback((clientX: number): number => {
    const el = trackRef.current;
    if (!el) return 0;
    const rect = el.getBoundingClientRect();
    const ratio = clamp((clientX - rect.left) / Math.max(1, rect.width), 0, 1);
    return ratio * durationRef.current;
  }, []);

  const applyPointerAt = useCallback(
    (target: DragTarget, clientX: number) => {
      if (!target) return;
      const t = clientXToSec(clientX);
      const dur = durationRef.current;
      if (target === "scrub") {
        seekTo(round1(t));
      } else if (target === "start") {
        const nextStart = round1(clamp(t, 0, Math.max(0, trimEndRef.current - MIN_TRIM_SPAN_SEC)));
        commitManualTrim(nextStart, trimEndRef.current);
        seekTo(nextStart);
      } else if (target === "end") {
        const nextEnd = round1(clamp(t, Math.min(dur, trimStartRef.current + MIN_TRIM_SPAN_SEC), dur));
        commitManualTrim(trimStartRef.current, nextEnd);
        seekTo(nextEnd);
      } else if (target === "window") {
        const { offsetSec, spanSec } = windowDragOffsetRef.current;
        const nextStart = round1(clamp(t - offsetSec, 0, Math.max(0, dur - spanSec)));
        const nextEnd = round1(Math.min(dur, nextStart + spanSec));
        commitManualTrim(nextStart, nextEnd);
        seekTo(nextStart);
      }
    },
    [clientXToSec, commitManualTrim, seekTo],
  );

  const beginDrag = useCallback(
    (target: DragTarget, e: React.PointerEvent<HTMLElement>) => {
      e.preventDefault();
      e.stopPropagation();
      pausePlayback();
      dragModeRef.current = target;
      setActiveDrag(target);
      if (target === "window") {
        const t = clientXToSec(e.clientX);
        windowDragOffsetRef.current = {
          offsetSec: t - trimStartRef.current,
          spanSec: Math.max(MIN_TRIM_SPAN_SEC, trimEndRef.current - trimStartRef.current),
        };
      }
      try {
        (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
      } catch {}
      applyPointerAt(target, e.clientX);
    },
    [applyPointerAt, clientXToSec, pausePlayback],
  );

  const handleDragMove = useCallback(
    (e: React.PointerEvent<HTMLElement>) => {
      if (!dragModeRef.current) return;
      e.preventDefault();
      applyPointerAt(dragModeRef.current, e.clientX);
    },
    [applyPointerAt],
  );

  const endDrag = useCallback((e: React.PointerEvent<HTMLElement>) => {
    if (!dragModeRef.current) return;
    dragModeRef.current = null;
    setActiveDrag(null);
    try {
      (e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId);
    } catch {}
  }, []);

  // Keyboard shortcuts when player has focus (Space = play/pause, I = start, O = end, ←/→ = ±0.1s)
  const handlePlayerKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLDivElement>) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if (e.code === "Space") {
        e.preventDefault();
        void startPlayback(playModeRef.current === "range" ? "range" : "full");
      } else if (e.key === "i" || e.key === "I" || e.key === "и" || e.key === "И") {
        e.preventDefault();
        handleMarkStartHere();
      } else if (e.key === "o" || e.key === "O" || e.key === "о" || e.key === "О") {
        e.preventDefault();
        handleMarkEndHere();
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        handleStep(e.shiftKey ? -0.5 : -0.1);
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        handleStep(e.shiftKey ? 0.5 : 0.1);
      }
    },
    [handleMarkEndHere, handleMarkStartHere, handleStep, startPlayback],
  );

  // Live AI recognition label at the current playhead timestamp
  const liveVision = useMemo(
    () => resolveClipActiveVisionAtTime(clip, currentTime),
    [clip, currentTime],
  );

  // Distinct AI-recognized keyframe jump moments inside this clip (shown when the clip actually transitions across ≥2 different shots/zones)
  const keyframeJumpPoints = useMemo(() => {
    const kfs = clip.keyframeVisions || [];
    if (kfs.length <= 1) return [];
    const distinct: Array<{ tSec: number; label: string; isInterior: boolean }> = [];
    for (const kf of kfs) {
      const rawLabel =
        kf.exactBadgeBg ||
        (kf.shotTag && PHOTO_SHOT_LABELS_BG[kf.shotTag]) ||
        formatShortZoneBadge(kf.zone, kf.shotTag);
      const label = rawLabel.replace(/^(ЕКСТЕРИОР|ИНТЕРИОР)\s*•\s*/i, "");
      const prev = distinct[distinct.length - 1];
      if (!prev || prev.label !== label || prev.isInterior !== (kf.zone === "interior")) {
        distinct.push({
          tSec: round1(clamp(kf.tSec, 0, safeDur)),
          label,
          isInterior: kf.zone === "interior",
        });
      }
    }
    const uniqueLabels = new Set(distinct.map((d) => `${d.isInterior ? "i" : "e"}:${d.label}`));
    return uniqueLabels.size >= 2 ? distinct.slice(0, 6) : [];
  }, [clip.keyframeVisions, safeDur]);

  const startPct = (clampedStart / safeDur) * 100;
  const endPct = (clampedEnd / safeDur) * 100;
  const playheadPct = clamp((currentTime / safeDur) * 100, 0, 100);
  const playheadInsideSelection =
    currentTime >= clampedStart - 0.06 && currentTime <= clampedEnd + 0.06;

  const isInterior = liveVision.zone === "interior";
  const clipBadgeTitle =
    clip.exactBadgeBg || formatShortZoneBadge(clip.zone || "exterior", clip.shotTag);

  const playerBody = (
    <div
      id={mode === "modal" ? "shot-trim-player-modal-card" : "clip-trim-player"}
      ref={containerRef}
      className={`clip-trim-player ${mode === "modal" ? "is-modal-card" : "is-docked"}`}
      tabIndex={0}
      onKeyDown={handlePlayerKeyDown}
    >
      {/* Header Bar */}
      <div className="clip-trim-player-header">
        <div className="clip-trim-player-title-group">
          <div className="clip-trim-player-title">
            <Film size={16} style={{ color: "var(--brand-crimson)", flexShrink: 0 }} />
            <strong>
              {shotContext
                ? `Кадър #${shotContext.rowNumber} — Избор на секунди (От – До)`
                : "Плеър и избор на кадри (От – До сек)"}
            </strong>
            <span className={`clip-trim-lock-badge ${isManualLocked ? "manual" : "auto"}`}>
              {isManualLocked ? (
                <>
                  <Lock size={10} /> Ръчно {clampedStart.toFixed(1)}–{clampedEnd.toFixed(1)}s
                </>
              ) : (
                <>
                  <Sparkles size={10} /> Авто {clampedStart.toFixed(1)}–{clampedEnd.toFixed(1)}s
                </>
              )}
            </span>
          </div>
          <span className="clip-trim-player-subtitle">
            Гледай клипа, превърти до точния момент и избери от коя до коя секунда да влезе във видеото
          </span>
        </div>

        <div className="clip-trim-header-actions">
          {mode === "docked" && clips && clips.length > 1 && onSelectClipIndex && (
            <div className="clip-trim-prevnext">
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                disabled={activeClipIndex <= 0}
                onClick={() => onSelectClipIndex(Math.max(0, activeClipIndex - 1))}
                title="Предишен клип"
                aria-label="Предишен клип"
              >
                <ChevronLeft size={14} />
              </button>
              <span className="clip-trim-counter">
                {activeClipIndex + 1} / {clips.length}
              </span>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                disabled={activeClipIndex >= clips.length - 1}
                onClick={() => onSelectClipIndex(Math.min(clips.length - 1, activeClipIndex + 1))}
                title="Следващ клип"
                aria-label="Следващ клип"
              >
                <ChevronRight size={14} />
              </button>
            </div>
          )}

          {mode === "docked" && onToggleCollapse && (
            <button
              type="button"
              id="btn-toggle-clip-trim-player"
              className="btn btn-ghost btn-sm"
              onClick={onToggleCollapse}
              title={collapsed ? "Покажи плеъра за изрязване" : "Свий плеъра"}
            >
              {collapsed ? (
                <>
                  <ChevronDown size={14} /> Отвори плеъра
                </>
              ) : (
                <>
                  <ChevronUp size={14} /> Свий
                </>
              )}
            </button>
          )}

          {mode === "modal" && onClose && (
            <button
              type="button"
              id="btn-close-shot-trim-modal"
              className="btn btn-ghost btn-sm"
              onClick={onClose}
              aria-label="Затвори плеъра"
            >
              <X size={16} />
            </button>
          )}
        </div>
      </div>

      {/* Shot Narration Context Banner (when opened from ShotPlanEditor) */}
      {shotContext && (
        <div className="clip-trim-shot-context">
          <span className="clip-trim-shot-context-tag">
            Дикторът казва (~{shotContext.estimatedDurationSec.toFixed(1)}s):
          </span>
          <span className="clip-trim-shot-context-text">„{shotContext.narrationText}“</span>
        </div>
      )}

      {/* Clip Switcher Strip (Docked Mode when multiple clips are uploaded) */}
      {!collapsed && mode === "docked" && clips && clips.length > 1 && onSelectClipIndex && (
        <div className="clip-trim-switcher" role="tablist" aria-label="Избор на клип в плеъра">
          {clips.map((c, idx) => {
            const active = idx === activeClipIndex;
            const cManual = Boolean(c.manualTrimLocked) || c.autoTrimApplied === false;
            const cLabel = c.shotTag ? PHOTO_SHOT_LABELS_BG[c.shotTag] : c.filename;
            return (
              <button
                key={c.clipId}
                type="button"
                role="tab"
                aria-selected={active}
                className={`clip-trim-switcher-pill ${active ? "active" : ""} ${!c.included ? "excluded" : ""}`}
                onClick={() => onSelectClipIndex(idx)}
                title={`Клип #${idx + 1}: ${c.filename} (${c.trimStartSec.toFixed(1)}–${c.trimEndSec.toFixed(1)}s)`}
              >
                <span className="clip-trim-switcher-num">#{idx + 1}</span>
                <span className="clip-trim-switcher-tag">
                  {c.zone === "interior" ? "🛋️" : "☀"} {cLabel}
                </span>
                <span className="clip-trim-switcher-range">
                  {c.trimStartSec.toFixed(1)}–{c.trimEndSec.toFixed(1)}s{cManual ? " 🔒" : ""}
                </span>
              </button>
            );
          })}
        </div>
      )}

      {!collapsed && (
        <>
          {/* Live Video Stage */}
          <div className="clip-trim-stage">
            <video
              ref={videoRef}
              className="clip-trim-video"
              playsInline
              preload="metadata"
              poster={clip.thumbDataUrl || undefined}
              onClick={() => void startPlayback(playMode === "range" ? "range" : "full")}
            />

            {/* Top HUD inside viewport */}
            <div className="clip-trim-hud-top">
              <span className={`clip-trim-hud-vision ${isInterior ? "interior" : "exterior"}`}>
                {isInterior ? "🛋️" : "☀"} #{clip.clipIndex + 1} • {liveVision.exactBadgeBg || clipBadgeTitle}
              </span>
              <span className={`clip-trim-hud-time ${playheadInsideSelection ? "inside" : "outside"}`}>
                <span className="clip-trim-hud-dot" />
                {formatSecClock(currentTime)} / {formatSecClock(safeDur)}
              </span>
            </div>

            {/* Click-to-Play center cue when paused */}
            {playMode === "paused" && !videoLoadError && (
              <button
                type="button"
                className="clip-trim-center-play"
                onClick={() => void startPlayback("full")}
                aria-label="Пусни видеото"
                title="Пусни / Пауза (Space)"
              >
                <Play size={26} fill="currentColor" />
              </button>
            )}

            {/* Bottom status inside viewport */}
            <div className="clip-trim-hud-bottom">
              <span className="clip-trim-hud-window">
                <Scissors size={11} /> Избран кадър: <strong>{clampedStart.toFixed(1)}s</strong> →{" "}
                <strong>{clampedEnd.toFixed(1)}s</strong> ({selectedSpan.toFixed(1)}s)
              </span>
              <button
                type="button"
                className="clip-trim-hud-mute"
                onClick={(e) => {
                  e.stopPropagation();
                  setMuted((m) => !m);
                }}
                title={muted ? "Включи звука на клипа" : "Заглуши звука на клипа"}
                aria-label={muted ? "Включи звука" : "Заглуши звука"}
              >
                {muted ? <VolumeX size={14} /> : <Volume2 size={14} />}
              </button>
            </div>

            {videoLoadError && <div className="clip-trim-error-overlay">{videoLoadError}</div>}
            {!videoReady && !videoLoadError && (
              <div className="clip-trim-loading-pill">Зареждам кадрите...</div>
            )}
          </div>

          {/* Interactive Dual-Handle Filmstrip Timeline Scrubber */}
          <div className="clip-trim-timeline-wrap">
            <div className="clip-trim-ruler">
              <span>0.0s</span>
              <span>{(safeDur * 0.25).toFixed(1)}s</span>
              <span>{(safeDur * 0.5).toFixed(1)}s</span>
              <span>{(safeDur * 0.75).toFixed(1)}s</span>
              <span>{safeDur.toFixed(1)}s</span>
            </div>

            <div
              ref={trackRef}
              id="clip-trim-scrubber-track"
              className={`clip-trim-track ${activeDrag ? "is-dragging" : ""}`}
              onPointerDown={(e) => beginDrag("scrub", e)}
              onPointerMove={handleDragMove}
              onPointerUp={endDrag}
              onPointerCancel={endDrag}
              role="group"
              aria-label="Времева линия за избор от коя до коя секунда"
            >
              {/* Filmstrip thumbnails background */}
              <div className="clip-trim-filmstrip" aria-hidden="true">
                {(filmstripThumbs.length > 0 ? filmstripThumbs : [clip.thumbDataUrl]).map(
                  (src, idx) =>
                    src ? (
                      <img key={idx} src={src} alt="" className="clip-trim-filmstrip-frame" draggable={false} />
                    ) : null,
                )}
              </div>

              {/* Dimmed regions outside [От, До] */}
              <div className="clip-trim-dim left" style={{ width: `${startPct}%` }} />
              <div className="clip-trim-dim right" style={{ width: `${Math.max(0, 100 - endPct)}%` }} />

              {/* Selected active range box */}
              <div
                className="clip-trim-selection"
                style={{
                  left: `${startPct}%`,
                  width: `${Math.max(0.5, endPct - startPct)}%`,
                }}
              >
                {/* Top bar slides the entire selected window left/right */}
                <div
                  className="clip-trim-window-mover"
                  onPointerDown={(e) => beginDrag("window", e)}
                  onPointerMove={handleDragMove}
                  onPointerUp={endDrag}
                  onPointerCancel={endDrag}
                  title="Плъзни, за да преместиш целия избран интервал"
                >
                  <span>{selectedSpan.toFixed(1)}s</span>
                </div>

                {/* Left trim handle ("От") */}
                <div
                  id="clip-trim-handle-start"
                  className={`clip-trim-handle start ${activeDrag === "start" ? "dragging" : ""}`}
                  role="slider"
                  tabIndex={0}
                  aria-label="Начална секунда (От)"
                  aria-valuemin={0}
                  aria-valuemax={round1(Math.max(0, clampedEnd - MIN_TRIM_SPAN_SEC))}
                  aria-valuenow={clampedStart}
                  onPointerDown={(e) => beginDrag("start", e)}
                  onPointerMove={handleDragMove}
                  onPointerUp={endDrag}
                  onPointerCancel={endDrag}
                  title={`Начало (От): ${clampedStart.toFixed(1)}s — плъзни наляво/надясно`}
                >
                  <span className="clip-trim-handle-grip" />
                  <span className="clip-trim-handle-tip">{clampedStart.toFixed(1)}s</span>
                </div>

                {/* Right trim handle ("До") */}
                <div
                  id="clip-trim-handle-end"
                  className={`clip-trim-handle end ${activeDrag === "end" ? "dragging" : ""}`}
                  role="slider"
                  tabIndex={0}
                  aria-label="Крайна секунда (До)"
                  aria-valuemin={round1(Math.min(safeDur, clampedStart + MIN_TRIM_SPAN_SEC))}
                  aria-valuemax={round1(safeDur)}
                  aria-valuenow={clampedEnd}
                  onPointerDown={(e) => beginDrag("end", e)}
                  onPointerMove={handleDragMove}
                  onPointerUp={endDrag}
                  onPointerCancel={endDrag}
                  title={`Край (До): ${clampedEnd.toFixed(1)}s — плъзни наляво/надясно`}
                >
                  <span className="clip-trim-handle-grip" />
                  <span className="clip-trim-handle-tip">{clampedEnd.toFixed(1)}s</span>
                </div>
              </div>

              {/* Live Playhead Needle */}
              <div className="clip-trim-playhead" style={{ left: `${playheadPct}%` }}>
                <span className="clip-trim-playhead-knob" />
              </div>
            </div>

            {/* AI-Recognized Keyframe Moment Jump Chips */}
            {keyframeJumpPoints.length > 1 && (
              <div className="clip-trim-keyframes-row">
                <span className="clip-trim-keyframes-label">AI моменти в клипа:</span>
                {keyframeJumpPoints.map((pt, idx) => (
                  <button
                    key={`${pt.tSec}-${idx}`}
                    type="button"
                    className={`clip-trim-kf-chip ${pt.isInterior ? "interior" : "exterior"} ${
                      Math.abs(currentTime - pt.tSec) <= 0.4 ? "active" : ""
                    }`}
                    onClick={() => {
                      pausePlayback();
                      seekTo(pt.tSec);
                    }}
                    title={`Скочи на ${pt.tSec.toFixed(1)}s (${pt.label})`}
                  >
                    <strong>{pt.tSec.toFixed(1)}s</strong> {pt.isInterior ? "🛋️" : "☀"} {pt.label}
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Transport + Fine Step Controls */}
          <div className="clip-trim-transport-row">
            <div className="clip-trim-transport-primary">
              <button
                type="button"
                id="btn-play-trimmed-range"
                className={`btn btn-sm ${playMode === "range" ? "btn-primary" : "btn-secondary"}`}
                disabled={Boolean(videoLoadError)}
                onClick={() => void startPlayback("range")}
                title="Пусни само избрания интервал от началната до крайната секунда"
              >
                {playMode === "range" ? <Square size={13} /> : <Play size={13} />}
                {playMode === "range"
                  ? "Спри избраното"
                  : `Пусни избраното (${clampedStart.toFixed(1)}–${clampedEnd.toFixed(1)}s)`}
              </button>

              <button
                type="button"
                id="btn-play-full-clip"
                className={`btn btn-sm ${playMode === "full" ? "btn-primary" : "btn-ghost"}`}
                disabled={Boolean(videoLoadError)}
                onClick={() => void startPlayback("full")}
                title="Пусни или спри целия клип (Space)"
              >
                {playMode === "full" ? <Pause size={13} /> : <Play size={13} />}
                {playMode === "full" ? "Пауза" : "Цял клип"}
              </button>

              <button
                type="button"
                className={`btn btn-sm ${loopRange ? "btn-secondary" : "btn-ghost"}`}
                onClick={() => setLoopRange((v) => !v)}
                title="Повтаряй избрания интервал автоматично"
              >
                <Repeat size={13} /> {loopRange ? "Повтаряй: ВКЛ" : "Повтаряй: ИЗКЛ"}
              </button>
            </div>

            <div className="clip-trim-step-group" aria-label="Точно превъртане по секунди">
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => handleStep(-0.5)}
                title="Назад 0.5 сек (Shift + ←)"
              >
                −0.5s
              </button>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => handleStep(-0.1)}
                title="Назад 0.1 сек (←)"
              >
                −0.1s
              </button>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => handleStep(0.1)}
                title="Напред 0.1 сек (→)"
              >
                +0.1s
              </button>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => handleStep(0.5)}
                title="Напред 0.5 сек (Shift + →)"
              >
                +0.5s
              </button>
            </div>
          </div>

          {/* One-Tap Mark IN ("От") & Mark OUT ("До") Action Row */}
          <div className="clip-trim-mark-row">
            <button
              type="button"
              id="btn-mark-trim-start"
              className="clip-trim-mark-btn start"
              onClick={handleMarkStartHere}
              title="Задай текущата секунда от плеъра като НАЧАЛО (От) — клавиш I"
            >
              <span className="clip-trim-mark-bracket">[</span>
              <span>
                Задай <strong>НАЧАЛО (От)</strong> на <code>{currentTime.toFixed(1)}s</code>
              </span>
            </button>

            <button
              type="button"
              id="btn-mark-trim-end"
              className="clip-trim-mark-btn end"
              onClick={handleMarkEndHere}
              title="Задай текущата секунда от плеъра като КРАЙ (До) — клавиш O"
            >
              <span>
                Задай <strong>КРАЙ (До)</strong> на <code>{currentTime.toFixed(1)}s</code>
              </span>
              <span className="clip-trim-mark-bracket">]</span>
            </button>
          </div>

          {/* Exact Numeric Inputs + Quick Reset Row */}
          <div className="clip-trim-footer-row">
            <div className="clip-trim-exact-inputs">
              <label>
                <span>От (сек)</span>
                <input
                  id="input-player-trim-start"
                  type="number"
                  step="0.1"
                  min={0}
                  max={round1(Math.max(0, clampedEnd - MIN_TRIM_SPAN_SEC))}
                  value={clampedStart}
                  onChange={(e) => {
                    const val = Number(e.target.value);
                    if (!Number.isFinite(val)) return;
                    const curEnd = trimEndRef.current;
                    const nextS = round1(clamp(val, 0, Math.max(0, curEnd - MIN_TRIM_SPAN_SEC)));
                    commitManualTrim(nextS, curEnd);
                    seekTo(nextS);
                  }}
                />
              </label>

              <span className="clip-trim-dash">→</span>

              <label>
                <span>До (сек)</span>
                <input
                  id="input-player-trim-end"
                  type="number"
                  step="0.1"
                  min={round1(Math.min(safeDur, clampedStart + MIN_TRIM_SPAN_SEC))}
                  max={round1(safeDur)}
                  value={clampedEnd}
                  onChange={(e) => {
                    const val = Number(e.target.value);
                    if (!Number.isFinite(val)) return;
                    const curStart = trimStartRef.current;
                    const nextE = round1(
                      clamp(val, Math.min(durationRef.current, curStart + MIN_TRIM_SPAN_SEC), durationRef.current),
                    );
                    commitManualTrim(curStart, nextE);
                    seekTo(nextE);
                  }}
                />
              </label>

              <span className="clip-trim-span-pill">
                Дължина: <strong>{selectedSpan.toFixed(1)}s</strong> / {safeDur.toFixed(1)}s
              </span>
            </div>

            <div className="clip-trim-footer-actions">
              <button
                type="button"
                id="btn-trim-full-clip"
                className="btn btn-ghost btn-sm"
                onClick={handleSelectFullClip}
                title="Включи целия клип от 0.0s до края"
              >
                <Maximize2 size={12} /> Цял клип
              </button>
              <button
                type="button"
                id="btn-trim-reset-auto"
                className="btn btn-ghost btn-sm"
                onClick={handleResetToAuto}
                title="Върни автоматичния AI избор на най-стабилния момент"
              >
                <RotateCcw size={12} /> Авто-момент
              </button>
              {mode === "modal" && onClose && (
                <button
                  type="button"
                  id="btn-confirm-shot-trim"
                  className="btn btn-primary btn-sm"
                  onClick={onClose}
                >
                  <Check size={14} /> Готово ({clampedStart.toFixed(1)}–{clampedEnd.toFixed(1)}s)
                </button>
              )}
            </div>
          </div>
        </>
      )}
    </div>
  );

  if (mode === "modal") {
    const modalEl = (
      <div
        id="shot-trim-player-modal-backdrop"
        className="clip-trim-modal-backdrop"
        role="dialog"
        aria-modal="true"
        aria-label="Плеър за избор на секунди за кадъра"
        onClick={(e) => {
          if (e.target === e.currentTarget && onClose) onClose();
        }}
      >
        {playerBody}
      </div>
    );
    return typeof document !== "undefined" ? createPortal(modalEl, document.body) : modalEl;
  }

  return playerBody;
};
