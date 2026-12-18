import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Film,
  Flame,
  Gauge,
  Loader2,
  Lock,
  Maximize2,
  Mic,
  MicOff,
  Pause,
  Play,
  Repeat,
  RotateCcw,
  Scissors,
  Sparkles,
  Square,
  Tv,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import {
  buildPreviewCssGradeFilter,
  resolveClipActiveVisionAtTime,
  type ColorGradeConfig,
} from "../../shared/clip-director-engine";
import { formatShortZoneBadge, PHOTO_SHOT_LABELS_BG } from "../../shared/photo-shot-tags";
import {
  clampShotSpeed,
  computeSpeechMatchedTrimWindow,
  formatSpeedLabelBg,
  MAX_SHOT_SPEED,
  MIN_SHOT_SPEED,
} from "../../shared/shot-plan";
import {
  isMobileConstrainedBrowser,
  releaseVideoElementDecoder,
  type LoadedDirectorClip,
} from "../clip-analyzer";
import { LiveSlowMoCanvasSmoother } from "../live-slowmo-smoother";

const MIN_TRIM_SPAN_SEC = 0.3;
const FILMSTRIP_CACHE_MAX = 14;
const filmstripCache = new Map<string, string[]>();

const SPEED_PRESETS: ReadonlyArray<{ label: string; value: number | undefined; kind: "auto" | "slow" | "normal" | "fast" }> = [
  { label: "Авто", value: undefined, kind: "auto" },
  { label: "0.35×", value: 0.35, kind: "slow" },
  { label: "0.5×", value: 0.5, kind: "slow" },
  { label: "0.75×", value: 0.75, kind: "slow" },
  { label: "1.0×", value: 1.0, kind: "normal" },
  { label: "1.5×", value: 1.5, kind: "fast" },
  { label: "2.0×", value: 2.0, kind: "fast" },
  { label: "2.5×", value: 2.5, kind: "fast" },
];

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function round1(v: number): number {
  return Math.round(v * 10) / 10;
}

function round2(v: number): number {
  return Math.round(v * 100) / 100;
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
  isEngineIntro?: boolean;
}

export interface ClipTrimPlayerShotNavigation {
  currentIndex: number;
  totalCount: number;
  hasPrev: boolean;
  hasNext: boolean;
  onPrev: () => void;
  onNext: () => void;
}

export interface ShotNarrationAudioSlice {
  audioBuffer: AudioBuffer;
  startSec: number;
  endSec: number;
  label?: string;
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
  /** Optional user-picked playback speed (0.25x..3.0x); undefined = Automatic cinema speed. */
  speed?: number;
  /** Optional auto-computed speed hint shown when `speed` is undefined. */
  autoSpeed?: number;
  onSpeedChange?: (nextSpeed: number | undefined) => void;
  mode?: "docked" | "modal";
  shotContext?: ClipTrimPlayerShotContext;
  shotNavigation?: ClipTrimPlayerShotNavigation;
  /** Loads the real synthesized Bulgarian AI narrator audio slice for this shot row. */
  onLoadShotNarration?: () => Promise<ShotNarrationAudioSlice | null>;
  /** Opens the full multi-shot preview player for the whole video. */
  onOpenFullPlayer?: () => void;
  /** Called if the live `<video>` element reports a more accurate duration than initial upload analysis. */
  onDurationResolved?: (realDurationSec: number) => void;
  /** Optional active studio Color Grade config so individual clips preview their unique natural filter live. */
  colorGrade?: ColorGradeConfig;
  onClose?: () => void;
  collapsed?: boolean;
  onToggleCollapse?: () => void;
  containerRef?: React.RefObject<HTMLDivElement | null>;
}

type DragTarget = "scrub" | "start" | "end" | "window" | null;

/**
 * Interactive Video Clip Player, Dual-Handle Range Trimmer ("От – До сек"), Butter-Smooth
 * Slow-Mo / Fast-Mo Speed Controller, Shot Switcher, and Synchronized Voiceover Audition Player.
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
  speed,
  autoSpeed,
  onSpeedChange,
  mode = "docked",
  shotContext,
  shotNavigation,
  onLoadShotNarration,
  onOpenFullPlayer,
  onDurationResolved,
  colorGrade,
  onClose,
  collapsed = false,
  onToggleCollapse,
  containerRef,
}) => {
  const [previewGradeEnabled, setPreviewGradeEnabled] = useState(true);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const slowMoCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const slowMoSmootherRef = useRef<LiveSlowMoCanvasSmoother | null>(null);
  const lastRvfcWallMsRef = useRef<number>(0);
  const trackRef = useRef<HTMLDivElement | null>(null);
  const rafRef = useRef<number | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const narrationSourceRef = useRef<AudioBufferSourceNode | null>(null);
  const narrationSliceCacheRef = useRef<{ key: string; slice: ShotNarrationAudioSlice } | null>(null);
  const onDurationResolvedRef = useRef(onDurationResolved);
  onDurationResolvedRef.current = onDurationResolved;
  const clipDurationRef = useRef(clip.duration);
  clipDurationRef.current = clip.duration;

  const hideSlowMoOverlay = useCallback((resetBuffer = false) => {
    if (resetBuffer) {
      slowMoSmootherRef.current?.reset();
    }
    const c = slowMoCanvasRef.current;
    if (c) {
      c.style.opacity = "0";
      c.style.visibility = "hidden";
    }
  }, []);

  useEffect(() => {
    return () => {
      slowMoSmootherRef.current?.dispose();
      slowMoSmootherRef.current = null;
    };
  }, []);

  const [videoDuration, setVideoDuration] = useState<number>(Math.max(0.4, clip.duration || 0.4));
  const [currentTime, setCurrentTime] = useState<number>(
    clamp(trimStartSec, 0, Math.max(0, (clip.duration || 0.4) - 0.05)),
  );
  const [playMode, setPlayMode] = useState<"paused" | "range" | "full">("paused");
  const [loopRange, setLoopRange] = useState<boolean>(true);
  const [muted, setMuted] = useState<boolean>(false);
  const [videoLoadError, setVideoLoadError] = useState<string>("");
  const [videoReady, setVideoReady] = useState<boolean>(false);
  const [filmstripThumbs, setFilmstripThumbs] = useState<string[]>([]);
  const [activeDrag, setActiveDrag] = useState<DragTarget>(null);

  // Synchronized AI narrator / engine-intro audio audition state inside the player
  const isEngineIntro = Boolean(shotContext?.isEngineIntro);
  const [narratorEnabled, setNarratorEnabled] = useState<boolean>(Boolean(onLoadShotNarration));
  const userToggledNarratorRef = useRef<boolean>(false);
  const [narratorLoading, setNarratorLoading] = useState<boolean>(false);
  const [narratorPlaying, setNarratorPlaying] = useState<boolean>(false);
  const [narratorError, setNarratorError] = useState<string>("");
  const [narratorSliceDur, setNarratorSliceDur] = useState<number | null>(null);

  useEffect(() => {
    if (onLoadShotNarration && !userToggledNarratorRef.current) {
      setNarratorEnabled(true);
    }
  }, [onLoadShotNarration]);

  // Refs to keep rAF loop, rapid step clicks, and pointer drag handlers reading fresh values synchronously
  const trimStartRef = useRef(trimStartSec);
  const trimEndRef = useRef(trimEndSec);
  const currentTimeRef = useRef(currentTime);
  const durationRef = useRef(videoDuration);
  const playModeRef = useRef(playMode);
  const loopRangeRef = useRef(loopRange);
  const narratorEnabledRef = useRef(narratorEnabled);
  const userResizedHandlesRef = useRef(false);
  const userPositionedWindowRef = useRef(false);
  const isManualLockedRef = useRef(isManualLocked);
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

  // On the Engine Intro row, B-roll audio is muted and replaced by the uploaded car engine sound,
  // so Slow-Mo / Fast-Mo is ALWAYS allowed regardless of the clip's original audio role!
  const isSpeedProtectedClip =
    !isEngineIntro && (clip.audioRole === "car_sound" || clip.hasHumanSpeech);
  const hasManualSpeed =
    !isSpeedProtectedClip &&
    typeof speed === "number" &&
    Number.isFinite(speed) &&
    speed >= MIN_SHOT_SPEED &&
    speed <= MAX_SHOT_SPEED;
  const effectiveSpeed = hasManualSpeed
    ? clampShotSpeed(speed!)
    : !isSpeedProtectedClip && typeof autoSpeed === "number" && Number.isFinite(autoSpeed)
      ? clampShotSpeed(autoSpeed)
      : 1.0;
  const effectiveSpeedRef = useRef(effectiveSpeed);
  effectiveSpeedRef.current = effectiveSpeed;
  const outputSpanSec = selectedSpan / Math.max(0.25, effectiveSpeed);

  const effectiveSpeechDur =
    narratorSliceDur && narratorSliceDur > 0.1
      ? narratorSliceDur
      : shotContext && shotContext.estimatedDurationSec > 0.1
        ? shotContext.estimatedDurationSec
        : null;
  const speechWindowInfo = useMemo(() => {
    if (!effectiveSpeechDur) return null;
    return computeSpeechMatchedTrimWindow({
      clipDurationSec: safeDur,
      speechDurationSec: effectiveSpeechDur,
      speed: effectiveSpeed,
      anchorCenterSec: (clampedStart + clampedEnd) / 2,
      minSpanSec: MIN_TRIM_SPAN_SEC,
    });
  }, [clampedEnd, clampedStart, effectiveSpeechDur, effectiveSpeed, safeDur]);
  const isMatchedToSpeech = Boolean(
    speechWindowInfo && Math.abs(selectedSpan - speechWindowInfo.targetSpanSec) <= 0.16,
  );

  const shotNarrationKey = `${shotContext?.rowNumber ?? -1}:${
    isEngineIntro ? `engine:${shotContext?.estimatedDurationSec ?? 0}` : "spoken"
  }:${shotContext?.narrationText ?? ""}`;

  trimStartRef.current = clampedStart;
  trimEndRef.current = clampedEnd;
  durationRef.current = safeDur;
  playModeRef.current = playMode;
  loopRangeRef.current = loopRange;
  isManualLockedRef.current = isManualLocked;
  narratorEnabledRef.current = narratorEnabled && Boolean(onLoadShotNarration);

  const ensureAudioContextUnlocked = useCallback((): AudioContext | null => {
    if (typeof window === "undefined") return null;
    const AudioCtxCtor =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtxCtor) return null;
    if (!audioCtxRef.current || audioCtxRef.current.state === "closed") {
      audioCtxRef.current = new AudioCtxCtor();
    }
    if (audioCtxRef.current.state === "suspended") {
      void audioCtxRef.current.resume().catch(() => {});
    }
    return audioCtxRef.current;
  }, []);

  const narrationReqGenRef = useRef(0);
  const narrationLoadGenRef = useRef(0);
  const activeShotNarrationKeyRef = useRef(shotNarrationKey);
  activeShotNarrationKeyRef.current = shotNarrationKey;
  const playReqGenRef = useRef(0);

  // Buffered draft strings for exact От / До numeric inputs so Backspace never slams to 0
  const [startInputDraft, setStartInputDraft] = useState(() => String(clampedStart));
  const [endInputDraft, setEndInputDraft] = useState(() => String(clampedEnd));
  const activeTrimInputRef = useRef<"start" | "end" | null>(null);
  useEffect(() => {
    if (activeTrimInputRef.current !== "start") {
      setStartInputDraft(String(clampedStart));
    }
    if (activeTrimInputRef.current !== "end") {
      setEndInputDraft(String(clampedEnd));
    }
  }, [clampedStart, clampedEnd, clip.clipId, shotContext?.rowNumber]);

  const stopNarrationAudio = useCallback(() => {
    narrationReqGenRef.current += 1;
    if (narrationSourceRef.current) {
      try {
        narrationSourceRef.current.onended = null;
        narrationSourceRef.current.stop();
        narrationSourceRef.current.disconnect();
      } catch {}
      narrationSourceRef.current = null;
    }
    setNarratorPlaying(false);
  }, []);

  const loadNarrationSlice = useCallback(async (): Promise<ShotNarrationAudioSlice | null> => {
    if (!onLoadShotNarration) return null;
    const reqKey = shotNarrationKey;
    if (narrationSliceCacheRef.current?.key === reqKey) {
      return narrationSliceCacheRef.current.slice;
    }
    const myLoadGen = ++narrationLoadGenRef.current;
    setNarratorLoading(true);
    setNarratorError("");
    try {
      const slice = await onLoadShotNarration();
      if (narrationLoadGenRef.current !== myLoadGen || activeShotNarrationKeyRef.current !== reqKey) {
        return null;
      }
      if (!slice) {
        setNarratorError(
          isEngineIntro ? "Няма зареден звук на двигателя." : "Няма текст за диктор за този кадър.",
        );
        return null;
      }
      narrationSliceCacheRef.current = { key: reqKey, slice };
      const realSpeechDur = Math.max(0.25, Math.round((slice.endSec - slice.startSec) * 100) / 100);
      setNarratorSliceDur(realSpeechDur);
      // Refine the selection span to the exact measured speech length ONLY when the user explicitly
      // positioned the window (without manually resizing handles) — never clear unlocked shot-plan trims
      // and never shift the user's chosen start timestamp backward/forward!
      if (!userResizedHandlesRef.current && userPositionedWindowRef.current && isManualLockedRef.current) {
        const curStart = trimStartRef.current;
        const curEnd = trimEndRef.current;
        const win = computeSpeechMatchedTrimWindow({
          clipDurationSec: durationRef.current,
          speechDurationSec: realSpeechDur,
          speed: effectiveSpeedRef.current,
          anchorStartSec: curStart,
          minSpanSec: MIN_TRIM_SPAN_SEC,
        });
        if (Math.abs(curEnd - curStart - win.targetSpanSec) > 0.08) {
          trimStartRef.current = win.startSec;
          trimEndRef.current = win.endSec;
          onTrimChange(win.startSec, win.endSec, {
            manualLocked: true,
            autoTrimApplied: false,
          });
        }
      }
      return slice;
    } catch (err) {
      if (narrationLoadGenRef.current !== myLoadGen || activeShotNarrationKeyRef.current !== reqKey) {
        return null;
      }
      const msg =
        err instanceof Error
          ? err.message
          : isEngineIntro
            ? "Грешка при зареждане на звука на двигателя."
            : "Грешка при зареждане на диктора.";
      setNarratorError(msg);
      return null;
    } finally {
      if (narrationLoadGenRef.current === myLoadGen) {
        setNarratorLoading(false);
      }
    }
  }, [isEngineIntro, onLoadShotNarration, onTrimChange, shotNarrationKey]);

  const startNarrationAudioAt = useCallback(
    async (offsetWithinShotSec = 0) => {
      if (!onLoadShotNarration) return;
      const ctx = ensureAudioContextUnlocked();
      if (!ctx) return;
      stopNarrationAudio();
      const myReqGen = ++narrationReqGenRef.current;

      const slice = await loadNarrationSlice();
      if (!slice) return;
      // If user paused/switched/restarted while loading, abort cleanly
      if (narrationReqGenRef.current !== myReqGen || ctx.state === "closed") return;
      if (ctx.state === "suspended") {
        try {
          await ctx.resume();
        } catch {}
      }
      if (narrationReqGenRef.current !== myReqGen || (ctx.state as AudioContextState) === "closed") return;

      const sliceLen = Math.max(0.1, slice.endSec - slice.startSec);
      const safeOffset = clamp(offsetWithinShotSec, 0, Math.max(0, sliceLen - 0.05));
      const playDur = Math.max(0.05, sliceLen - safeOffset);
      try {
        const src = ctx.createBufferSource();
        src.buffer = slice.audioBuffer;
        src.connect(ctx.destination);
        src.onended = () => {
          if (narrationSourceRef.current === src) {
            narrationSourceRef.current = null;
            setNarratorPlaying(false);
          }
        };
        narrationSourceRef.current = src;
        setNarratorPlaying(true);
        src.start(0, slice.startSec + safeOffset, playDur);
      } catch {
        setNarratorPlaying(false);
      }
    },
    [ensureAudioContextUnlocked, loadNarrationSlice, onLoadShotNarration, stopNarrationAudio],
  );

  const startNarrationAudioAtRef = useRef(startNarrationAudioAt);
  startNarrationAudioAtRef.current = startNarrationAudioAt;
  const stopNarrationAudioRef = useRef(stopNarrationAudio);
  stopNarrationAudioRef.current = stopNarrationAudio;

  // Stop narration audio & reset manual resize flag when switching shots/clips or closing
  useEffect(() => {
    narrationLoadGenRef.current += 1;
    setNarratorLoading(false);
    stopNarrationAudio();
    userResizedHandlesRef.current = false;
    userPositionedWindowRef.current = false;
    setNarratorError("");
    setNarratorSliceDur(null);
    if (narrationSliceCacheRef.current?.key !== shotNarrationKey) {
      narrationSliceCacheRef.current = null;
    }
  }, [clip.clipId, shotNarrationKey, stopNarrationAudio]);

  // Clean up Web Audio context on unmount
  useEffect(() => {
    return () => {
      narrationLoadGenRef.current += 1;
      playReqGenRef.current += 1;
      stopNarrationAudio();
      if (audioCtxRef.current) {
        try {
          void audioCtxRef.current.close();
        } catch {}
        audioCtxRef.current = null;
      }
    };
  }, [stopNarrationAudio]);

  // Bind a single active blob URL for the currently watched clip and release immediately on switch/unmount (iOS WebKit safe)
  useEffect(() => {
    stopNarrationAudioRef.current();
    const fallbackDur = Math.max(0.4, clipDurationRef.current || 0.4);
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
      const hasRealDur = Number.isFinite(video.duration) && video.duration > 0.3;
      const realDur = hasRealDur
        ? Math.round(video.duration * 100) / 100
        : fallbackDur;
      durationRef.current = realDur;
      setVideoDuration(realDur);
      setVideoReady(true);
      if (hasRealDur && Math.abs(realDur - (clipDurationRef.current || 0)) > 0.12) {
        onDurationResolvedRef.current?.(realDur);
      }
      const initialSeek = clamp(trimStartRef.current, 0, Math.max(0, realDur - 0.05));
      currentTimeRef.current = initialSeek;
      setCurrentTime(initialSeek);
      try {
        video.playbackRate = effectiveSpeedRef.current;
        (video as unknown as { preservesPitch?: boolean; webkitPreservesPitch?: boolean }).preservesPitch = true;
        (video as unknown as { preservesPitch?: boolean; webkitPreservesPitch?: boolean }).webkitPreservesPitch = true;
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
          video.playbackRate = effectiveSpeedRef.current;
          void video.play().catch(() => {});
          if (narratorEnabledRef.current) {
            void startNarrationAudioAtRef.current(0);
          }
          return;
        } catch {}
      }
      stopNarrationAudioRef.current();
      setPlayMode("paused");
    };

    const onError = () => {
      setVideoLoadError("Браузърът не успя да декодира този видео формат за преглед.");
      stopNarrationAudioRef.current();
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
  }, [clip.clipId, clip.file, collapsed]);

  // Keep <video muted / volume / playbackRate> synchronized live when user adjusts slow-mo/fast-mo or audio!
  useEffect(() => {
    const v = videoRef.current;
    if (!v) return;
    v.muted = muted;
    try {
      v.volume = narratorEnabled && onLoadShotNarration ? (isEngineIntro ? 0 : 0.2) : 1.0;
      v.playbackRate = effectiveSpeed;
      (v as unknown as { preservesPitch?: boolean; webkitPreservesPitch?: boolean }).preservesPitch = true;
      (v as unknown as { preservesPitch?: boolean; webkitPreservesPitch?: boolean }).webkitPreservesPitch = true;
    } catch {}
  }, [muted, effectiveSpeed, isEngineIntro, narratorEnabled, onLoadShotNarration]);

  // When switching between two shot rows that reuse the SAME clip, jump playhead smoothly to the new row's trimStartSec
  useEffect(() => {
    if (!shotContext) return;
    const v = videoRef.current;
    if (v && !v.paused) {
      try {
        v.pause();
      } catch {}
    }
    setPlayMode("paused");
    const target = clamp(trimStartSec, 0, Math.max(0, durationRef.current - 0.05));
    currentTimeRef.current = target;
    setCurrentTime(target);
    if (v && v.readyState >= 1) {
      try {
        v.currentTime = target;
      } catch {}
    }
  }, [shotContext?.rowNumber]);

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

  // Smooth 60fps playhead loop + exact trimEndSec range stop / loop enforcement + 60fps motion-compensated Slow-Mo preview
  useEffect(() => {
    if (playMode === "paused" || collapsed) {
      hideSlowMoOverlay(true);
      if (rafRef.current !== null) {
        window.cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      return;
    }

    const vEl = videoRef.current;
    const anyV = vEl as (HTMLVideoElement & {
      requestVideoFrameCallback?: (cb: (now: number, meta: { mediaTime: number }) => void) => number;
      cancelVideoFrameCallback?: (id: number) => void;
    }) | null;
    let rvfcActive = true;
    let rvfcId = 0;

    if (vEl && anyV && typeof anyV.requestVideoFrameCallback === "function") {
      const onVideoFrame = (nowMs: number, meta: { mediaTime: number }) => {
        if (!rvfcActive) return;
        lastRvfcWallMsRef.current = nowMs;
        if (effectiveSpeedRef.current <= 0.78 && !vEl.paused && vEl.readyState >= 2) {
          if (!slowMoSmootherRef.current) {
            slowMoSmootherRef.current = new LiveSlowMoCanvasSmoother(480);
          }
          slowMoSmootherRef.current.ingestVideoFrame(
            vEl,
            meta.mediaTime,
            effectiveSpeedRef.current,
            nowMs,
          );
        }
        rvfcId = anyV.requestVideoFrameCallback!(onVideoFrame);
      };
      rvfcId = anyV.requestVideoFrameCallback(onVideoFrame);
    }

    let lastUiSyncMs = 0;
    const tick = (nowMs: number) => {
      const v = videoRef.current;
      if (!v) return;
      const t = Number.isFinite(v.currentTime) ? v.currentTime : 0;
      if (playModeRef.current === "range" && t >= trimEndRef.current - 0.025) {
        hideSlowMoOverlay(true);
        if (loopRangeRef.current) {
          try {
            v.currentTime = trimStartRef.current;
            currentTimeRef.current = trimStartRef.current;
            lastUiSyncMs = nowMs;
            setCurrentTime(trimStartRef.current);
            if (narratorEnabledRef.current) {
              void startNarrationAudioAt(0);
            }
          } catch {}
        } else {
          try {
            v.pause();
            v.currentTime = trimEndRef.current;
          } catch {}
          stopNarrationAudio();
          currentTimeRef.current = trimEndRef.current;
          setCurrentTime(trimEndRef.current);
          setPlayMode("paused");
          return;
        }
      } else {
        currentTimeRef.current = t;
        if (nowMs - lastUiSyncMs >= 60) {
          lastUiSyncMs = nowMs;
          setCurrentTime(t);
        }
      }

      if (!v.paused && !v.ended) {
        const speedNow = effectiveSpeedRef.current;
        const slowCanvas = slowMoCanvasRef.current;
        if (speedNow <= 0.78 && slowCanvas && v.readyState >= 2) {
          if (!slowMoSmootherRef.current) {
            slowMoSmootherRef.current = new LiveSlowMoCanvasSmoother(480);
          }
          if (nowMs - lastRvfcWallMsRef.current > 260) {
            slowMoSmootherRef.current.ingestVideoFrame(v, t, speedNow, nowMs);
          }
          const res = slowMoSmootherRef.current.renderAt(slowCanvas, nowMs, 0.62);
          if (res.painted) {
            slowCanvas.style.visibility = "visible";
            slowCanvas.style.opacity = "1";
          } else {
            hideSlowMoOverlay(false);
          }
        } else {
          hideSlowMoOverlay(speedNow > 0.78);
        }
        rafRef.current = window.requestAnimationFrame(tick);
      } else {
        hideSlowMoOverlay(true);
        stopNarrationAudio();
        setPlayMode("paused");
      }
    };

    rafRef.current = window.requestAnimationFrame(tick);
    return () => {
      rvfcActive = false;
      if (rvfcId && anyV) {
        try {
          anyV.cancelVideoFrameCallback?.(rvfcId);
        } catch {}
      }
      hideSlowMoOverlay(true);
      if (rafRef.current !== null) {
        window.cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    };
  }, [playMode, collapsed, hideSlowMoOverlay, startNarrationAudioAt, stopNarrationAudio]);

  // Close modal on Escape key
  useEffect(() => {
    if (mode !== "modal" || !onClose) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        stopNarrationAudio();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [mode, onClose, stopNarrationAudio]);

  const seekTo = useCallback(
    (sec: number) => {
      hideSlowMoOverlay(true);
      const target = clamp(sec, 0, Math.max(0, durationRef.current - 0.02));
      currentTimeRef.current = target;
      setCurrentTime(target);
      const v = videoRef.current;
      if (v) {
        try {
          v.currentTime = target;
        } catch {}
      }
    },
    [hideSlowMoOverlay],
  );

  const pausePlayback = useCallback(() => {
    playReqGenRef.current += 1;
    const v = videoRef.current;
    if (v) {
      try {
        v.pause();
      } catch {}
    }
    stopNarrationAudio();
    setPlayMode("paused");
  }, [stopNarrationAudio]);

  const startPlayback = useCallback(
    async (targetMode: "range" | "full") => {
      const v = videoRef.current;
      if (!v || videoLoadError) return;
      if (playModeRef.current === targetMode && !v.paused) {
        pausePlayback();
        return;
      }
      const myPlayGen = ++playReqGenRef.current;
      // Unlock Web Audio synchronously inside tap/click gesture before any await (critical on iOS Safari!)
      if (narratorEnabledRef.current) {
        ensureAudioContextUnlocked();
      }
      let startPoint = Number.isFinite(v.currentTime) ? v.currentTime : 0;
      if (targetMode === "range") {
        if (startPoint < trimStartRef.current - 0.05 || startPoint >= trimEndRef.current - 0.15) {
          startPoint = trimStartRef.current;
          seekTo(startPoint);
        }
      } else if (v.ended || startPoint >= durationRef.current - 0.06) {
        startPoint = 0;
        seekTo(0);
      }
      setPlayMode(targetMode);
      try {
        v.muted = muted;
        v.volume = narratorEnabledRef.current ? (isEngineIntro ? 0 : 0.2) : 1.0;
        v.playbackRate = effectiveSpeedRef.current;
        await v.play();
        if (playReqGenRef.current !== myPlayGen) return;
        if (narratorEnabledRef.current) {
          const shotOffsetSec =
            targetMode === "range"
              ? Math.max(0, (startPoint - trimStartRef.current) / Math.max(0.25, effectiveSpeedRef.current))
              : 0;
          void startNarrationAudioAt(shotOffsetSec);
        }
      } catch (err) {
        if (
          (err as { name?: string } | null)?.name === "AbortError" ||
          playReqGenRef.current !== myPlayGen
        ) {
          return;
        }
        // Autoplay / audio policy fallback: mute clip video and retry cleanly
        try {
          v.muted = true;
          setMuted(true);
          v.playbackRate = effectiveSpeedRef.current;
          await v.play();
          if (playReqGenRef.current !== myPlayGen) return;
          setPlayMode(targetMode);
          if (narratorEnabledRef.current) {
            const shotOffsetSec =
              targetMode === "range"
                ? Math.max(0, (startPoint - trimStartRef.current) / Math.max(0.25, effectiveSpeedRef.current))
                : 0;
            void startNarrationAudioAt(shotOffsetSec);
          }
        } catch (retryErr) {
          if (
            (retryErr as { name?: string } | null)?.name === "AbortError" ||
            playReqGenRef.current !== myPlayGen
          ) {
            return;
          }
          stopNarrationAudio();
          setPlayMode("paused");
        }
      }
    },
    [
      ensureAudioContextUnlocked,
      isEngineIntro,
      muted,
      pausePlayback,
      seekTo,
      startNarrationAudioAt,
      stopNarrationAudio,
      videoLoadError,
    ],
  );

  const handleToggleAuditionNarrationOnly = useCallback(() => {
    if (narratorPlaying && playModeRef.current === "paused") {
      stopNarrationAudio();
      return;
    }
    ensureAudioContextUnlocked();
    void startNarrationAudioAt(0);
  }, [ensureAudioContextUnlocked, narratorPlaying, startNarrationAudioAt, stopNarrationAudio]);

  const handleNavigateShot = useCallback(
    (dir: -1 | 1) => {
      pausePlayback();
      if (shotNavigation) {
        if (dir < 0 && shotNavigation.hasPrev) shotNavigation.onPrev();
        else if (dir > 0 && shotNavigation.hasNext) shotNavigation.onNext();
      } else if (clips && clips.length > 1 && onSelectClipIndex) {
        const nextIdx = clamp(activeClipIndex + dir, 0, clips.length - 1);
        if (nextIdx !== activeClipIndex) onSelectClipIndex(nextIdx);
      }
    },
    [activeClipIndex, clips, onSelectClipIndex, pausePlayback, shotNavigation],
  );

  const commitManualTrim = useCallback(
    (nextStart: number, nextEnd: number) => {
      const dur = durationRef.current;
      const s = round2(clamp(nextStart, 0, Math.max(0, dur - MIN_TRIM_SPAN_SEC)));
      const e = round2(clamp(nextEnd, Math.min(dur, s + MIN_TRIM_SPAN_SEC), dur));
      trimStartRef.current = s;
      trimEndRef.current = e;
      onTrimChange(s, e, { manualLocked: true, autoTrimApplied: false });
    },
    [onTrimChange],
  );

  const handleSnapToSpeechLength = useCallback(() => {
    if (!effectiveSpeechDur) return;
    pausePlayback();
    userResizedHandlesRef.current = false;
    const curCenter = (trimStartRef.current + trimEndRef.current) / 2;
    const win = computeSpeechMatchedTrimWindow({
      clipDurationSec: durationRef.current,
      speechDurationSec: effectiveSpeechDur,
      speed: effectiveSpeedRef.current,
      anchorCenterSec: curCenter,
      minSpanSec: MIN_TRIM_SPAN_SEC,
    });
    commitManualTrim(win.startSec, win.endSec);
    seekTo(win.startSec);
  }, [commitManualTrim, effectiveSpeechDur, pausePlayback, seekTo]);

  const handleSpeedSelect = useCallback(
    (nextSpeed: number | undefined) => {
      if (!onSpeedChange) return;
      onSpeedChange(nextSpeed);
      if (isSpeedProtectedClip) return;

      // Picking Slow-Mo / Fast-Mo ALWAYS adapts the red selection marker to match the exact speech seconds!
      userResizedHandlesRef.current = false;
      const resolvedSpeed =
        typeof nextSpeed === "number" && Number.isFinite(nextSpeed)
          ? clampShotSpeed(nextSpeed)
          : typeof autoSpeed === "number" && Number.isFinite(autoSpeed)
            ? clampShotSpeed(autoSpeed)
            : 1.0;
      const prevSpeed = Math.max(0.25, effectiveSpeedRef.current);
      const curStart = trimStartRef.current;
      const curEnd = trimEndRef.current;
      const targetOutputDurSec =
        effectiveSpeechDur && effectiveSpeechDur > 0.1
          ? effectiveSpeechDur
          : Math.max(MIN_TRIM_SPAN_SEC, (curEnd - curStart) / prevSpeed);

      const win = computeSpeechMatchedTrimWindow({
        clipDurationSec: durationRef.current,
        speechDurationSec: targetOutputDurSec,
        speed: resolvedSpeed,
        anchorStartSec: curStart,
        minSpanSec: MIN_TRIM_SPAN_SEC,
      });
      commitManualTrim(win.startSec, win.endSec);
      if (currentTimeRef.current < win.startSec || currentTimeRef.current > win.endSec) {
        seekTo(win.startSec);
      }
    },
    [autoSpeed, commitManualTrim, effectiveSpeechDur, isSpeedProtectedClip, onSpeedChange, seekTo],
  );

  const handleMarkStartHere = useCallback(() => {
    userPositionedWindowRef.current = true;
    const dur = durationRef.current;
    const t = round2(clamp(currentTimeRef.current, 0, Math.max(0, dur - MIN_TRIM_SPAN_SEC)));
    let nextEnd = trimEndRef.current;
    // If matched to speech length, sliding IN via "Задай НАЧАЛО" shifts the whole speech-length window cleanly!
    if (effectiveSpeechDur && !userResizedHandlesRef.current) {
      const targetSpan = Math.min(
        dur,
        Math.max(MIN_TRIM_SPAN_SEC, round2(effectiveSpeechDur * effectiveSpeedRef.current)),
      );
      const startClamped = round2(clamp(t, 0, Math.max(0, dur - targetSpan)));
      commitManualTrim(startClamped, round2(Math.min(dur, startClamped + targetSpan)));
      return;
    }
    userResizedHandlesRef.current = true;
    if (nextEnd < t + MIN_TRIM_SPAN_SEC) {
      nextEnd = Math.min(dur, Math.max(t + MIN_TRIM_SPAN_SEC, round1(t + 2.0)));
    }
    commitManualTrim(t, nextEnd);
  }, [commitManualTrim, effectiveSpeechDur]);

  const handleMarkEndHere = useCallback(() => {
    userResizedHandlesRef.current = true;
    userPositionedWindowRef.current = true;
    const dur = durationRef.current;
    const t = round2(clamp(currentTimeRef.current, MIN_TRIM_SPAN_SEC, dur));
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
    userResizedHandlesRef.current = true;
    userPositionedWindowRef.current = true;
    const dur = round2(durationRef.current);
    trimStartRef.current = 0;
    trimEndRef.current = dur;
    onTrimChange(0, dur, { manualLocked: true, autoTrimApplied: false });
    seekTo(0);
  }, [onTrimChange, seekTo]);

  const handleResetToAuto = useCallback(() => {
    userResizedHandlesRef.current = false;
    userPositionedWindowRef.current = false;
    if (onResetAuto) {
      onResetAuto();
      return;
    }
    const dur = durationRef.current;
    if (effectiveSpeechDur) {
      const anchorCenter =
        clip.optimalStartSec != null && clip.optimalEndSec != null
          ? (clip.optimalStartSec + clip.optimalEndSec) / 2
          : undefined;
      const win = computeSpeechMatchedTrimWindow({
        clipDurationSec: dur,
        speechDurationSec: effectiveSpeechDur,
        speed: effectiveSpeedRef.current,
        anchorCenterSec: anchorCenter,
        minSpanSec: MIN_TRIM_SPAN_SEC,
      });
      onTrimChange(win.startSec, win.endSec, { manualLocked: false, autoTrimApplied: true });
      seekTo(win.startSec);
      return;
    }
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
  }, [clip.optimalEndSec, clip.optimalStartSec, effectiveSpeechDur, onResetAuto, onTrimChange, seekTo]);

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
        seekTo(round2(t));
      } else if (target === "start") {
        const nextStart = round2(clamp(t, 0, Math.max(0, trimEndRef.current - MIN_TRIM_SPAN_SEC)));
        commitManualTrim(nextStart, trimEndRef.current);
        seekTo(nextStart);
      } else if (target === "end") {
        const nextEnd = round2(clamp(t, Math.min(dur, trimStartRef.current + MIN_TRIM_SPAN_SEC), dur));
        commitManualTrim(trimStartRef.current, nextEnd);
        seekTo(nextEnd);
      } else if (target === "window") {
        const { offsetSec, spanSec } = windowDragOffsetRef.current;
        const clampedSpan = Math.min(dur, Math.max(MIN_TRIM_SPAN_SEC, spanSec));
        const nextStart = round2(clamp(t - offsetSec, 0, Math.max(0, dur - clampedSpan)));
        const nextEnd = round2(Math.min(dur, nextStart + clampedSpan));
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
      if (target === "start" || target === "end") {
        userResizedHandlesRef.current = true;
        userPositionedWindowRef.current = true;
      } else if (target === "window") {
        userPositionedWindowRef.current = true;
      }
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

  // Global window pointer fallback so touch drags on iOS Safari / Android Chrome never drop when finger drifts off handle
  useEffect(() => {
    if (!activeDrag || typeof window === "undefined") return;
    const onWinMove = (ev: PointerEvent) => {
      if (!dragModeRef.current) return;
      if (ev.cancelable) ev.preventDefault();
      applyPointerAt(dragModeRef.current, ev.clientX);
    };
    const onWinEnd = () => {
      if (!dragModeRef.current) return;
      dragModeRef.current = null;
      setActiveDrag(null);
    };
    window.addEventListener("pointermove", onWinMove, { passive: false });
    window.addEventListener("pointerup", onWinEnd);
    window.addEventListener("pointercancel", onWinEnd);
    return () => {
      window.removeEventListener("pointermove", onWinMove);
      window.removeEventListener("pointerup", onWinEnd);
      window.removeEventListener("pointercancel", onWinEnd);
    };
  }, [activeDrag, applyPointerAt]);

  // Keyboard shortcuts when player has focus (Space = play/pause, I = start, O = end, ←/→ = ±0.1s, [/] = prev/next shot)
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
      } else if (e.key === "[" || (e.altKey && e.key === "ArrowLeft")) {
        e.preventDefault();
        handleNavigateShot(-1);
      } else if (e.key === "]" || (e.altKey && e.key === "ArrowRight")) {
        e.preventDefault();
        handleNavigateShot(1);
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        handleStep(e.shiftKey ? -0.5 : -0.1);
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        handleStep(e.shiftKey ? 0.5 : 0.1);
      }
    },
    [handleMarkEndHere, handleMarkStartHere, handleNavigateShot, handleStep, startPlayback],
  );

  // Live AI recognition label at the current playhead timestamp
  const liveVision = useMemo(
    () => resolveClipActiveVisionAtTime(clip, currentTime),
    [clip, currentTime],
  );

  // Live unique per-clip natural filter preview (mirrors WebGL/FFmpeg grading on this specific shot)
  const liveCssGrade = useMemo(() => {
    if (!colorGrade || !previewGradeEnabled) {
      return { filter: "none", vignetteOpacity: 0, profileBg: undefined };
    }
    return buildPreviewCssGradeFilter(colorGrade, clip, liveVision.zone, liveVision.shotTag);
  }, [colorGrade, previewGradeEnabled, clip, liveVision.zone, liveVision.shotTag]);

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
            {isEngineIntro ? (
              <Flame size={16} style={{ color: "hsl(35, 95%, 58%)", flexShrink: 0 }} />
            ) : (
              <Film size={16} style={{ color: "var(--brand-crimson)", flexShrink: 0 }} />
            )}
            <strong>
              {shotContext
                ? isEngineIntro
                  ? `🔥 Кадър #${shotContext.rowNumber} — Звук на двигателя`
                  : `Кадър #${shotContext.rowNumber} — Плеър, Скорост & Секунди`
                : "Плеър, Скорост & Избор на кадри"}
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
            {hasManualSpeed && (
              <span
                className={`clip-trim-speed-pill ${
                  effectiveSpeed < 0.95 ? "slow" : effectiveSpeed > 1.15 ? "fast" : "normal"
                }`}
              >
                <Gauge size={10} /> {formatSpeedLabelBg(effectiveSpeed)}
              </span>
            )}
          </div>
          <span className="clip-trim-player-subtitle">
            {isEngineIntro
              ? "Гледай интро кадъра със звука на двигателя, нагласи Butter-Smooth Slow-Mo / Fast-Mo и секунди — представянето започва от Кадър #2"
              : "Гледай кадъра със звука на диктора, нагласи Butter-Smooth Slow-Mo / Fast-Mo и премини към следващия кадър"}
          </span>
        </div>

        <div className="clip-trim-header-actions">
          {shotNavigation && shotNavigation.totalCount > 1 && (
            <div className="clip-trim-prevnext">
              <button
                type="button"
                id="btn-header-prev-shot"
                className="btn btn-ghost btn-sm"
                disabled={!shotNavigation.hasPrev}
                onClick={() => handleNavigateShot(-1)}
                title="Предишен кадър ([)"
                aria-label="Предишен кадър"
              >
                <ChevronLeft size={14} />
              </button>
              <span className="clip-trim-counter">
                Кадър {shotNavigation.currentIndex + 1} / {shotNavigation.totalCount}
              </span>
              <button
                type="button"
                id="btn-header-next-shot"
                className="btn btn-ghost btn-sm"
                disabled={!shotNavigation.hasNext}
                onClick={() => handleNavigateShot(1)}
                title="Следващ кадър (])"
                aria-label="Следващ кадър"
              >
                <ChevronRight size={14} />
              </button>
            </div>
          )}

          {mode === "docked" && clips && clips.length > 1 && onSelectClipIndex && (
            <div className="clip-trim-prevnext">
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                disabled={activeClipIndex <= 0}
                onClick={() => handleNavigateShot(-1)}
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
                onClick={() => handleNavigateShot(1)}
                title="Следващ клип"
                aria-label="Следващ клип"
              >
                <ChevronRight size={14} />
              </button>
            </div>
          )}

          {onOpenFullPlayer && (
            <button
              type="button"
              id="btn-player-open-full"
              className="btn btn-secondary btn-sm"
              onClick={() => {
                pausePlayback();
                if (
                  !isManualLockedRef.current &&
                  (userPositionedWindowRef.current || userResizedHandlesRef.current)
                ) {
                  commitManualTrim(trimStartRef.current, trimEndRef.current);
                }
                onOpenFullPlayer();
              }}
              title="Отвори целия плеър за преглед на цялото видео"
            >
              <Tv size={13} /> Цял плеър
            </button>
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
              onClick={() => {
                pausePlayback();
                onClose();
              }}
              aria-label="Затвори плеъра"
            >
              <X size={16} />
            </button>
          )}
        </div>
      </div>

      {/* Shot Narration / Engine-Intro Context Banner + Live Audio Audition Controls */}
      {shotContext && (
        <div
          className="clip-trim-shot-context"
          style={
            isEngineIntro
              ? {
                  borderColor: "hsla(35, 95%, 55%, 0.45)",
                  background: "hsla(35, 95%, 52%, 0.1)",
                }
              : undefined
          }
        >
          <div className="clip-trim-shot-context-copy">
            <span
              className="clip-trim-shot-context-tag"
              style={isEngineIntro ? { color: "hsl(35, 95%, 64%)" } : undefined}
            >
              {isEngineIntro ? "🔥 Звук на двигателя (~" : "Дикторът казва (~"}
              {(narratorSliceDur ?? shotContext.estimatedDurationSec).toFixed(1)}s):
            </span>
            <span className="clip-trim-shot-context-text">
              {isEngineIntro
                ? "Избери точните секунди и Slow-Mo скорост за звука на двигателя. Представянето и субтитрите започват от Кадър #2."
                : `„${shotContext.narrationText}“`}
            </span>
            {narratorError && (
              <span className="clip-trim-shot-context-err">{narratorError}</span>
            )}
          </div>
          {onLoadShotNarration && (
            <div className="clip-trim-shot-audio-actions">
              <button
                type="button"
                id="btn-audition-shot-narration"
                className={`btn btn-sm ${narratorPlaying ? "btn-primary" : "btn-secondary"}`}
                disabled={narratorLoading}
                onClick={handleToggleAuditionNarrationOnly}
                title={
                  isEngineIntro
                    ? "Чуй точно звука на двигателя върху този кадър"
                    : "Чуй точно какво казва дикторът върху този кадър"
                }
              >
                {narratorLoading ? (
                  <>
                    <Loader2 size={13} className="spin" />{" "}
                    {isEngineIntro ? "Зареждам двигателя..." : "Зареждам гласа..."}
                  </>
                ) : narratorPlaying ? (
                  <>
                    <Square size={12} /> {isEngineIntro ? "Спри двигателя" : "Спри диктора"}
                  </>
                ) : isEngineIntro ? (
                  <>
                    <Flame size={13} /> Чуй двигателя
                  </>
                ) : (
                  <>
                    <Mic size={13} /> Чуй говора
                  </>
                )}
              </button>
              <button
                type="button"
                id="btn-toggle-shot-narration-sync"
                className={`btn btn-sm ${narratorEnabled ? "btn-secondary" : "btn-ghost"}`}
                onClick={() => {
                  userToggledNarratorRef.current = true;
                  setNarratorEnabled((prev) => {
                    const next = !prev;
                    if (!next) stopNarrationAudio();
                    return next;
                  });
                }}
                title={
                  isEngineIntro
                    ? "Включи или изключи звука на двигателя докато гледаш видеото в плеъра"
                    : "Включи или изключи гласа на диктора докато гледаш видеото в плеъра"
                }
              >
                {isEngineIntro ? (
                  narratorEnabled ? (
                    <Flame size={12} />
                  ) : (
                    <VolumeX size={12} />
                  )
                ) : narratorEnabled ? (
                  <Mic size={12} />
                ) : (
                  <MicOff size={12} />
                )}
                {isEngineIntro
                  ? narratorEnabled
                    ? "Двигател: ВКЛ"
                    : "Двигател: ИЗКЛ"
                  : narratorEnabled
                    ? "Диктор: ВКЛ"
                    : "Диктор: ИЗКЛ"}
              </button>
            </div>
          )}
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
                onClick={() => {
                  pausePlayback();
                  onSelectClipIndex(idx);
                }}
                title={`Клип #${idx + 1}: ${c.filename} (${c.trimStartSec.toFixed(1)}–${c.trimEndSec.toFixed(1)}s)`}
              >
                <span className="clip-trim-switcher-num">#{idx + 1}</span>
                <span className="clip-trim-switcher-tag">
                  {c.zone === "interior" ? "🛋️" : "☀"} {cLabel}
                </span>
                <span className="clip-trim-switcher-range">
                  {c.trimStartSec.toFixed(1)}–{c.trimEndSec.toFixed(1)}s{cManual ? " 🔒" : ""}
                  {typeof c.customSpeed === "number" ? ` • ${c.customSpeed.toFixed(2).replace(/0$/, "")}×` : ""}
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
              style={liveCssGrade.filter !== "none" ? { filter: liveCssGrade.filter } : undefined}
              onClick={() =>
                void startPlayback(
                  playMode === "range" ? "range" : shotContext ? "range" : "full",
                )
              }
            />
            {/* 60 FPS Motion-Compensated Live Slow-Mo Overlay (active only when previewing < 0.88x) */}
            <canvas
              ref={slowMoCanvasRef}
              aria-hidden="true"
              style={{
                position: "absolute",
                inset: 0,
                width: "100%",
                height: "100%",
                objectFit: "contain",
                pointerEvents: "none",
                opacity: 0,
                visibility: "hidden",
                filter: liveCssGrade.filter !== "none" ? liveCssGrade.filter : undefined,
              }}
            />

            {/* Top HUD inside viewport */}
            <div className="clip-trim-hud-top">
              <span className={`clip-trim-hud-vision ${isInterior ? "interior" : "exterior"}`}>
                {isInterior ? "🛋️" : "☀"} #{clip.clipIndex + 1} • {liveVision.exactBadgeBg || clipBadgeTitle}
              </span>
              <div style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                {colorGrade && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      setPreviewGradeEnabled((v) => !v);
                    }}
                    title={
                      previewGradeEnabled
                        ? `Уникален филтър активен (${liveCssGrade.profileBg || "Естествен Жив & Ясен"}) — кликни за оригинал`
                        : "Показва оригинала без филтър — кликни за уникалния филтър"
                    }
                    style={{
                      background: previewGradeEnabled
                        ? "rgba(16, 185, 129, 0.24)"
                        : "rgba(15, 23, 42, 0.72)",
                      border: `1px solid ${previewGradeEnabled ? "rgba(52, 211, 153, 0.65)" : "rgba(148, 163, 184, 0.4)"}`,
                      color: "#f8fafc",
                      borderRadius: 999,
                      padding: "2px 8px",
                      fontSize: 11,
                      fontWeight: 600,
                      cursor: "pointer",
                      backdropFilter: "blur(6px)",
                    }}
                  >
                    🎨 {previewGradeEnabled ? "Филтър" : "Оригинал"}
                  </button>
                )}
                <span className={`clip-trim-hud-time ${playheadInsideSelection ? "inside" : "outside"}`}>
                  <span className="clip-trim-hud-dot" />
                  {formatSecClock(currentTime)} / {formatSecClock(safeDur)}
                  {Math.abs(effectiveSpeed - 1.0) >= 0.04 ? ` • ${effectiveSpeed.toFixed(2).replace(/\.?0+$/, "")}×` : ""}
                </span>
              </div>
            </div>

            {/* Click-to-Play center cue when paused */}
            {playMode === "paused" && !videoLoadError && (
              <button
                type="button"
                className="clip-trim-center-play"
                onClick={() => void startPlayback(shotContext ? "range" : "full")}
                aria-label="Пусни видеото"
                title={
                  shotContext
                    ? isEngineIntro
                      ? "Пусни кадъра със звука на двигателя (Space)"
                      : "Пусни кадъра с диктора (Space)"
                    : "Пусни / Пауза (Space)"
                }
              >
                <Play size={26} fill="currentColor" />
              </button>
            )}

            {/* Bottom status inside viewport */}
            <div className="clip-trim-hud-bottom">
              <span className="clip-trim-hud-window">
                <Scissors size={11} /> Избран кадър: <strong>{clampedStart.toFixed(1)}s</strong> →{" "}
                <strong>{clampedEnd.toFixed(1)}s</strong> ({selectedSpan.toFixed(1)}s
                {Math.abs(effectiveSpeed - 1.0) >= 0.04
                  ? ` @ ${effectiveSpeed.toFixed(2).replace(/\.?0+$/, "")}× = ${outputSpanSec.toFixed(1)}s`
                  : ""}
                )
              </span>
              <button
                type="button"
                className="clip-trim-hud-mute"
                onClick={(e) => {
                  e.stopPropagation();
                  setMuted((m) => !m);
                }}
                title={muted ? "Включи звука на клипа" : "Заглуши звука на клипа"}
                aria-label={muted ? "Включи звука на клипа" : "Заглуши звука на клипа"}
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

              {/* Selected active range box — grab ANYWHERE inside the red frame to slide it smoothly! */}
              <div
                className={`clip-trim-selection ${activeDrag === "window" ? "is-moving" : ""}`}
                style={{
                  left: `${startPct}%`,
                  width: `${Math.max(0.5, endPct - startPct)}%`,
                }}
              >
                {/* Full-area draggable red body slides the entire selected window left/right */}
                <div
                  id="clip-trim-selection-body"
                  className="clip-trim-selection-body"
                  onPointerDown={(e) => beginDrag("window", e)}
                  onPointerMove={handleDragMove}
                  onPointerUp={endDrag}
                  onPointerCancel={endDrag}
                  title="Хвани червената рамка и я плъзни наляво/надясно, за да избереш точния момент"
                >
                  {endPct - startPct >= 14 && (
                    <span className="clip-trim-selection-drag-hint">
                      ⇄ {activeDrag === "window" ? `${clampedStart.toFixed(1)}–${clampedEnd.toFixed(1)}s` : "Хвани и плъзни"}
                    </span>
                  )}
                </div>

                {/* Top pill also slides the entire selected window left/right */}
                <div
                  className="clip-trim-window-mover"
                  onPointerDown={(e) => beginDrag("window", e)}
                  onPointerMove={handleDragMove}
                  onPointerUp={endDrag}
                  onPointerCancel={endDrag}
                  title="Хвани и плъзни, за да преместиш целия избран интервал"
                >
                  <span>
                    ⇄ {selectedSpan.toFixed(1)}s
                    {isMatchedToSpeech && effectiveSpeechDur
                      ? isEngineIntro
                        ? " • по двигателя"
                        : " • по говора"
                      : ""}
                  </span>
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

            {effectiveSpeechDur && speechWindowInfo && (
              <div className="clip-trim-speech-hint">
                <span>
                  {speechWindowInfo.clampedToClip ? (
                    <>
                      {isEngineIntro ? "🔥 Звукът на двигателя е " : "🎙️ Говоренето е "}
                      <strong>{effectiveSpeechDur.toFixed(1)}s</strong> (клипът е{" "}
                      <strong>{safeDur.toFixed(1)}s</strong> — избран е целият; при Slow-Mo се разтяга).
                    </>
                  ) : (
                    <>
                      ⇄ Хвани <strong>червения прозорец</strong> и го плъзни — дължината е точно колкото{" "}
                      {isEngineIntro ? "звука на двигателя" : "говоренето"} (
                      <strong>{speechWindowInfo.targetSpanSec.toFixed(1)}s</strong>
                      {Math.abs(effectiveSpeed - 1.0) >= 0.04
                        ? ` @ ${effectiveSpeed.toFixed(2).replace(/\.?0+$/, "")}× = ${effectiveSpeechDur.toFixed(1)}s`
                        : ""}
                      ).
                    </>
                  )}
                </span>
              </div>
            )}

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

          {/* Butter-Smooth Slow-Motion & Fast-Motion Speed Control Bar */}
          {onSpeedChange && (
            <div className="clip-trim-speed-bar" aria-label="Контрол за скорост Slow-Mo и Fast-Mo">
              <div className="clip-trim-speed-bar-top">
                <span className="clip-trim-speed-title">
                  <Gauge size={13} /> Скорост на кадъра:
                  <strong>{hasManualSpeed ? formatSpeedLabelBg(effectiveSpeed) : `Авто (${effectiveSpeed.toFixed(2).replace(/\.?0+$/, "")}×)`}</strong>
                </span>
                <span
                  className={`clip-trim-speed-mode-badge ${
                    effectiveSpeed < 0.95 ? "slow" : effectiveSpeed > 1.15 ? "fast" : "normal"
                  }`}
                >
                  {isSpeedProtectedClip
                    ? "🔒 Оригинално аудио (1.0×)"
                    : effectiveSpeed < 0.95
                      ? `✨ Butter-Smooth Optical Slow-Mo • ${outputSpanSec.toFixed(1)}s изход`
                      : effectiveSpeed > 1.15
                        ? `⚡ Butter-Smooth Motion Blur Fast-Mo • ${outputSpanSec.toFixed(1)}s изход`
                        : `🎬 Плавно 60 FPS • ${outputSpanSec.toFixed(1)}s изход`}
                </span>
              </div>

              {!isSpeedProtectedClip && (
                <>
                  <div className="clip-trim-speed-presets" role="group" aria-label="Готови скорости">
                    {SPEED_PRESETS.map((preset) => {
                      const isActive =
                        preset.value === undefined
                          ? !hasManualSpeed
                          : hasManualSpeed && Math.abs(effectiveSpeed - preset.value) < 0.025;
                      return (
                        <button
                          key={preset.label}
                          type="button"
                          className={`clip-trim-speed-chip ${preset.kind} ${isActive ? "active" : ""}`}
                          onClick={() => handleSpeedSelect(preset.value)}
                          title={
                            preset.value === undefined
                              ? "Автоматична скорост според текста"
                              : preset.kind === "slow"
                                ? `Butter-Smooth Slow Motion (${preset.label})`
                                : preset.kind === "fast"
                                  ? `Butter-Smooth Fast Motion (${preset.label})`
                                  : "Нормална скорост (1.0×)"
                          }
                        >
                          {preset.label}
                        </button>
                      );
                    })}
                  </div>

                  <div className="clip-trim-speed-slider-row">
                    <span className="clip-trim-speed-end-label">0.25× Slow</span>
                    <input
                      id="input-player-speed-slider"
                      type="range"
                      min={MIN_SHOT_SPEED}
                      max={MAX_SHOT_SPEED}
                      step={0.05}
                      value={effectiveSpeed}
                      onChange={(e) => {
                        const val = Number(e.target.value);
                        if (Number.isFinite(val)) {
                          handleSpeedSelect(clampShotSpeed(val));
                        }
                      }}
                      className="clip-trim-speed-slider"
                      aria-label="Прецизна скорост на кадъра"
                    />
                    <span className="clip-trim-speed-end-label">3.0× Fast</span>
                  </div>
                </>
              )}
            </div>
          )}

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
                  value={startInputDraft}
                  onFocus={() => {
                    activeTrimInputRef.current = "start";
                  }}
                  onChange={(e) => {
                    const raw = e.target.value;
                    setStartInputDraft(raw);
                    const inputType = (e.nativeEvent as InputEvent | undefined)?.inputType;
                    if (!inputType && raw.trim() !== "") {
                      const val = Number(raw.replace(",", "."));
                      if (Number.isFinite(val)) {
                        userResizedHandlesRef.current = true;
                        userPositionedWindowRef.current = true;
                        const curEnd = trimEndRef.current;
                        const nextS = round2(clamp(val, 0, Math.max(0, curEnd - MIN_TRIM_SPAN_SEC)));
                        commitManualTrim(nextS, curEnd);
                        seekTo(nextS);
                      }
                    }
                  }}
                  onBlur={() => {
                    activeTrimInputRef.current = null;
                    const trimmed = startInputDraft.trim();
                    if (trimmed !== "") {
                      const val = Number(trimmed.replace(",", "."));
                      if (Number.isFinite(val)) {
                        userResizedHandlesRef.current = true;
                        userPositionedWindowRef.current = true;
                        const curEnd = trimEndRef.current;
                        const nextS = round2(clamp(val, 0, Math.max(0, curEnd - MIN_TRIM_SPAN_SEC)));
                        commitManualTrim(nextS, curEnd);
                        seekTo(nextS);
                        setStartInputDraft(String(nextS));
                        return;
                      }
                    }
                    setStartInputDraft(String(clampedStart));
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") e.currentTarget.blur();
                    else if (e.key === "Escape") {
                      activeTrimInputRef.current = null;
                      setStartInputDraft(String(clampedStart));
                      e.currentTarget.blur();
                    }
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
                  value={endInputDraft}
                  onFocus={() => {
                    activeTrimInputRef.current = "end";
                  }}
                  onChange={(e) => {
                    const raw = e.target.value;
                    setEndInputDraft(raw);
                    const inputType = (e.nativeEvent as InputEvent | undefined)?.inputType;
                    if (!inputType && raw.trim() !== "") {
                      const val = Number(raw.replace(",", "."));
                      if (Number.isFinite(val)) {
                        userResizedHandlesRef.current = true;
                        userPositionedWindowRef.current = true;
                        const curStart = trimStartRef.current;
                        const nextE = round2(
                          clamp(val, Math.min(durationRef.current, curStart + MIN_TRIM_SPAN_SEC), durationRef.current),
                        );
                        commitManualTrim(curStart, nextE);
                        seekTo(nextE);
                      }
                    }
                  }}
                  onBlur={() => {
                    activeTrimInputRef.current = null;
                    const trimmed = endInputDraft.trim();
                    if (trimmed !== "") {
                      const val = Number(trimmed.replace(",", "."));
                      if (Number.isFinite(val)) {
                        userResizedHandlesRef.current = true;
                        userPositionedWindowRef.current = true;
                        const curStart = trimStartRef.current;
                        const nextE = round2(
                          clamp(val, Math.min(durationRef.current, curStart + MIN_TRIM_SPAN_SEC), durationRef.current),
                        );
                        commitManualTrim(curStart, nextE);
                        seekTo(nextE);
                        setEndInputDraft(String(nextE));
                        return;
                      }
                    }
                    setEndInputDraft(String(clampedEnd));
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") e.currentTarget.blur();
                    else if (e.key === "Escape") {
                      activeTrimInputRef.current = null;
                      setEndInputDraft(String(clampedEnd));
                      e.currentTarget.blur();
                    }
                  }}
                />
              </label>

              <span className="clip-trim-span-pill">
                Дължина: <strong>{selectedSpan.toFixed(1)}s</strong>
                {Math.abs(effectiveSpeed - 1.0) >= 0.04 ? ` → ${outputSpanSec.toFixed(1)}s` : ""} / {safeDur.toFixed(1)}s
              </span>
            </div>

            <div className="clip-trim-footer-actions">
              {effectiveSpeechDur && speechWindowInfo && (
                <button
                  type="button"
                  id="btn-trim-match-speech"
                  className={`btn btn-sm ${isMatchedToSpeech ? "btn-secondary" : "btn-primary"}`}
                  onClick={handleSnapToSpeechLength}
                  title={
                    isEngineIntro
                      ? "Нагласи червения прозорец точно колкото е дължината на звука на двигателя"
                      : "Нагласи червения прозорец точно колкото е дължината на говоренето за този кадър"
                  }
                >
                  {isEngineIntro ? (
                    <>
                      <Flame size={12} /> По двигателя ({speechWindowInfo.targetSpanSec.toFixed(1)}s)
                    </>
                  ) : (
                    <>
                      <Mic size={12} /> По говора ({speechWindowInfo.targetSpanSec.toFixed(1)}s)
                    </>
                  )}
                </button>
              )}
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
                  className="btn btn-secondary btn-sm"
                  onClick={() => {
                    pausePlayback();
                    if (!isManualLockedRef.current) {
                      commitManualTrim(trimStartRef.current, trimEndRef.current);
                    }
                    onClose();
                  }}
                >
                  <Check size={14} /> Готово ({clampedStart.toFixed(1)}–{clampedEnd.toFixed(1)}s)
                </button>
              )}
            </div>
          </div>

          {/* Dedicated Next / Previous Shot Navigation Bar */}
          {((shotNavigation && shotNavigation.totalCount > 1) ||
            (mode === "docked" && clips && clips.length > 1 && onSelectClipIndex)) && (
            <div className="clip-trim-shot-nav-bar">
              <button
                type="button"
                id="btn-player-prev-shot"
                className="btn btn-secondary btn-sm clip-trim-nav-btn"
                disabled={
                  shotNavigation ? !shotNavigation.hasPrev : activeClipIndex <= 0
                }
                onClick={() => handleNavigateShot(-1)}
              >
                <ChevronLeft size={15} />
                {shotNavigation ? "Предишен кадър" : "Предишен клип"}
              </button>

              <span className="clip-trim-shot-nav-counter">
                {shotNavigation
                  ? `Кадър ${shotNavigation.currentIndex + 1} от ${shotNavigation.totalCount}`
                  : `Клип ${activeClipIndex + 1} от ${clips?.length || 1}`}
              </span>

              <button
                type="button"
                id="btn-player-next-shot"
                className="btn btn-primary btn-sm clip-trim-nav-btn"
                disabled={
                  shotNavigation
                    ? !shotNavigation.hasNext
                    : activeClipIndex >= (clips?.length || 1) - 1
                }
                onClick={() => handleNavigateShot(1)}
              >
                {shotNavigation ? "Следващ кадър" : "Следващ клип"}
                <ChevronRight size={15} />
              </button>
            </div>
          )}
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
        aria-label="Плеър за кадъра"
        onClick={(e) => {
          if (e.target === e.currentTarget && onClose) {
            pausePlayback();
            onClose();
          }
        }}
      >
        {playerBody}
      </div>
    );
    return typeof document !== "undefined" ? createPortal(modalEl, document.body) : modalEl;
  }

  return playerBody;
};
