import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  ChevronLeft,
  ChevronRight,
  Flame,
  Gauge,
  Loader2,
  Mic,
  MicOff,
  Pause,
  Play,
  RotateCcw,
  Scissors,
  SkipBack,
  SkipForward,
  Subtitles,
  Tv,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import {
  buildPreviewCssGradeFilter,
  evaluateCinemaSpeedRamp,
  IS_AUTO_DEALER,
  resolveClipActiveVisionAtTime,
  resolveEffectiveCarSoundWindows,
  type CarSoundConfig,
  type ClipOpticalSummary,
  type ColorGradeConfig,
  type DirectorCutSegment,
  type UnifiedRenderTimeline,
  type VoiceMixConfig,
} from "../../shared/clip-director-engine";
import {
  normalizeProEditConfig,
  resolveProMotionBlurPlan,
  type ProEditConfig,
} from "../../shared/cinema-pro-fx";
import { formatShortZoneBadge, PHOTO_SHOT_LABELS_BG } from "../../shared/photo-shot-tags";
import {
  buildShotLockedNarratorSchedule,
  formatSpeedLabelBg,
  isEngineIntroRow,
  type ShotLockedWordCue,
  type ShotPlanRow,
} from "../../shared/shot-plan";
import type { CarListing, WordTiming } from "../../shared/types";
import { releaseVideoElementDecoder, type LoadedDirectorClip } from "../clip-analyzer";
import { LiveSlowMoCanvasSmoother } from "../live-slowmo-smoother";
import {
  findBestCachedRawMotionForClip,
  prepareTimelineStabilizationMapInBrowser,
  sampleStabilizedFrameTransform,
  solveSegmentStabilizationFromRaw,
  type ClipStabilizationTrajectory,
} from "../video-stabilizer-client";
import { calculateCarLeasingQuote } from "../../shared/leasing-calculator";
import {
  DEFAULT_CLIP_OVERLAY_LAYOUT,
  normalizeVideoOverlayLayout,
  resolveClipDirectorOverlayLayout,
  type VideoOverlayLayoutConfig,
} from "../../shared/video-overlay-layout";
import { TikTokSafeZoneOverlay, useTikTokSafeZoneGuide } from "./CapCutEditorShell";
import {
  StageOverlayDragLayer,
  type StageDragHandleItem,
} from "./OverlayLayoutControls";

export interface FullNarrationBundle {
  audioBuffer: AudioBuffer;
  durationSec: number;
  wordTimings: WordTiming[];
  label: string;
}

export interface FullTimelinePreviewPlayerProps {
  timeline: UnifiedRenderTimeline;
  clips: LoadedDirectorClip[];
  shotPlan?: ShotPlanRow[] | null;
  colorGrade: ColorGradeConfig;
  voiceConfig: VoiceMixConfig;
  voiceoverText: string;
  carSoundConfig: CarSoundConfig;
  carSoundRawBuffer: AudioBuffer | null;
  outroEnabled: boolean;
  customTitle: string;
  customPriceEur: number;
  selectedCar: CarListing | null;
  zoneIndicatorEnabled: boolean;
  subtitlesEnabled: boolean;
  brandingEnabled: boolean;
  proEdit?: Partial<ProEditConfig> | null;
  onUpdateProEdit?: React.Dispatch<React.SetStateAction<ProEditConfig>>;
  /** Pre-synthesized narration bundle if already cached (avoids 0ms wait and keeps timeline 1:1 with TTS). */
  initialNarrationBundle?: FullNarrationBundle | null;
  onLoadFullNarration: () => Promise<FullNarrationBundle | null>;
  onEditShotRow?: (rowIndex: number) => void;
  onEditClip?: (clipIndex: number) => void;
  onClose: () => void;
}

interface VideoSlotMeta {
  clipId: string | null;
  blobUrl: string | null;
  pendingSeekSec: number | null;
  lastSeekTargetSec: number;
  lastSeekIssuedAt: number;
  lastRateChangeAt: number;
  cleanupListeners: (() => void) | null;
}

function createEmptySlotMeta(): VideoSlotMeta {
  return {
    clipId: null,
    blobUrl: null,
    pendingSeekSec: null,
    lastSeekTargetSec: -1,
    lastSeekIssuedAt: 0,
    lastRateChangeAt: 0,
    cleanupListeners: null,
  };
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function formatClock(sec: number): string {
  const safe = Math.max(0, Number.isFinite(sec) ? sec : 0);
  const m = Math.floor(safe / 60);
  const s = safe - m * 60;
  return `${m}:${s < 10 ? "0" : ""}${s.toFixed(1)}`;
}

function buildCssGradeFilter(
  grade: ColorGradeConfig,
  clip: LoadedDirectorClip | undefined,
  zone: "exterior" | "interior",
  shotTag?: ClipOpticalSummary["shotTag"] | null,
): { filter: string; vignetteOpacity: number } {
  return buildPreviewCssGradeFilter(grade, clip ?? null, zone, shotTag);
}

function findActiveSubtitleChunk(
  cues: ReadonlyArray<ShotLockedWordCue>,
  timelineSec: number,
  opts?: {
    activeSlotOrdinal?: number | null;
    suppressSubtitles?: boolean;
    previewFirstWhenPaused?: boolean;
  },
): { words: string[]; activeWordIdx: number } | null {
  if (opts?.suppressSubtitles || cues.length === 0) return null;

  // When cues are shot-locked (`slotIndex !== undefined`) and we know which spoken shot is currently
  // on screen (`activeSlotOrdinal`), restrict strictly to THAT shot's cues so trailing words from the
  // previous shot NEVER bleed across a cut (even at `seg.outStart + 0.01s` when clicking a shot card!).
  const hasSlotTags = cues[0].slotIndex !== undefined;
  let searchStart = 0;
  let searchEnd = cues.length;
  if (hasSlotTags && typeof opts?.activeSlotOrdinal === "number") {
    const targetSlot = opts.activeSlotOrdinal;
    let firstIdx = -1;
    let lastIdx = -1;
    for (let i = 0; i < cues.length; i++) {
      if (cues[i].slotIndex === targetSlot) {
        if (firstIdx < 0) firstIdx = i;
        lastIdx = i;
      } else if (firstIdx >= 0) {
        break;
      }
    }
    if (firstIdx < 0) return null;
    searchStart = firstIdx;
    searchEnd = lastIdx + 1;
  }

  const chunkSize = 4;
  if (timelineSec < cues[searchStart].startSec - 0.06) {
    if (opts?.previewFirstWhenPaused) {
      const chunkEnd = Math.min(searchEnd, searchStart + chunkSize);
      return {
        words: cues.slice(searchStart, chunkEnd).map((w) => w.text),
        activeWordIdx: 0,
      };
    }
    return null;
  }
  const lastEnd = cues[searchEnd - 1].endSec;
  if (timelineSec > lastEnd + 0.25) return null;

  let activeIdx = -1;
  for (let i = searchStart; i < searchEnd; i++) {
    if (timelineSec >= cues[i].startSec - 0.04) {
      activeIdx = i;
    } else {
      break;
    }
  }
  if (activeIdx < 0) return null;

  // Hide cleanly during breath pauses between shots so previous shot's text doesn't linger
  // and next shot's text never appears prematurely before the shot cuts!
  const activeCue = cues[activeIdx];
  const nextCue = activeIdx + 1 < searchEnd ? cues[activeIdx + 1] : undefined;
  const isSlotTail =
    !nextCue ||
    (activeCue.slotIndex !== undefined &&
      nextCue.slotIndex !== undefined &&
      nextCue.slotIndex !== activeCue.slotIndex);
  if (isSlotTail && timelineSec > activeCue.endSec + 0.22) {
    return null;
  }

  // Group into 4-word chunks strictly within the same shot slot so chunks never bleed across shot cuts
  const slotId = activeCue.slotIndex;
  let slotStart = activeIdx;
  while (slotStart > searchStart && cues[slotStart - 1].slotIndex === slotId) {
    slotStart--;
  }
  let slotEnd = activeIdx + 1;
  while (slotEnd < searchEnd && cues[slotEnd].slotIndex === slotId) {
    slotEnd++;
  }

  const posInSlot = activeIdx - slotStart;
  const chunkStart = slotStart + Math.floor(posInSlot / chunkSize) * chunkSize;
  const chunkEnd = Math.min(slotEnd, chunkStart + chunkSize);
  return {
    words: cues.slice(chunkStart, chunkEnd).map((w) => w.text),
    activeWordIdx: activeIdx - chunkStart,
  };
}

/**
 * Complete Full-Timeline Reels Preview Player.
 *
 * Plays ALL assembled shots in exact timeline order with chosen trims, butter-smooth Slow-Mo /
 * Fast-Mo playback speeds, live color grade approximation, HUD badges, animated word-synced
 * subtitles, IS AUTO Outro card, AND synchronized Web Audio AI Narrator + Car Engine audio —
 * while capping active `<video>` decoders to 2 (active + preloaded next) for iOS Safari RAM safety.
 */
export const FullTimelinePreviewPlayer: React.FC<FullTimelinePreviewPlayerProps> = ({
  timeline,
  clips,
  shotPlan,
  colorGrade,
  voiceConfig,
  voiceoverText,
  carSoundConfig,
  carSoundRawBuffer,
  outroEnabled,
  customTitle,
  customPriceEur,
  selectedCar,
  zoneIndicatorEnabled,
  subtitlesEnabled,
  brandingEnabled,
  proEdit,
  onUpdateProEdit,
  initialNarrationBundle = null,
  onLoadFullNarration,
  onEditShotRow,
  onEditClip,
  onClose,
}) => {
  const effProEdit = useMemo(() => normalizeProEditConfig(proEdit), [proEdit]);
  const [dragLayoutMode, setDragLayoutMode] = useState(false);
  const normOverlayLayout = useMemo(
    () => normalizeVideoOverlayLayout(effProEdit.overlayLayout, DEFAULT_CLIP_OVERLAY_LAYOUT),
    [effProEdit.overlayLayout],
  );
  const resolvedClipLayout = useMemo(
    () => resolveClipDirectorOverlayLayout(effProEdit.overlayLayout, 1080, 1920),
    [effProEdit.overlayLayout],
  );
  const updateOverlayLayout = useCallback(
    (patch: Partial<VideoOverlayLayoutConfig>) => {
      if (!onUpdateProEdit) return;
      onUpdateProEdit((prev) =>
        normalizeProEditConfig({
          ...prev,
          overlayLayout: {
            ...(prev.overlayLayout || DEFAULT_CLIP_OVERLAY_LAYOUT),
            ...patch,
          },
        }),
      );
    },
    [onUpdateProEdit],
  );
  const [liveStabEnabled, setLiveStabEnabled] = useState(
    () => normalizeProEditConfig(proEdit).stabilizationMode !== "off",
  );
  const [showSafeZoneGuide, setShowSafeZoneGuide] = useTikTokSafeZoneGuide();
  const [stabAnalyzing, setStabAnalyzing] = useState(false);
  const [stabAnalyzeText, setStabAnalyzeText] = useState("");
  const [liveStabMap, setLiveStabMap] = useState<Map<number, ClipStabilizationTrajectory>>(
    () => new Map(),
  );
  const stabAbortRef = useRef<AbortController | null>(null);
  const videoARef = useRef<HTMLVideoElement | null>(null);
  const videoBRef = useRef<HTMLVideoElement | null>(null);
  const slowMoCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const slowMoSmootherRef = useRef<LiveSlowMoCanvasSmoother | null>(null);
  const slowMoOverlayActiveRef = useRef<boolean>(false);
  const activeSegIsTrueSlowMoRef = useRef<boolean>(false);
  const lastRvfcMediaTimeRef = useRef<[number, number]>([-1, -1]);
  const lastRvfcWallMsRef = useRef<[number, number]>([0, 0]);
  const applyLiveVideoTransformRef = useRef<(slot: 0 | 1, mediaTimeOverrideSec?: number) => void>(
    () => {},
  );
  const slotMetaRef = useRef<[VideoSlotMeta, VideoSlotMeta]>([
    createEmptySlotMeta(),
    createEmptySlotMeta(),
  ]);
  const activeSlotRef = useRef<0 | 1>(0);
  const activeSegIdxRef = useRef<number>(-1);

  const hideSlowMoOverlay = useCallback((resetBuffer = false) => {
    slowMoOverlayActiveRef.current = false;
    if (resetBuffer) {
      slowMoSmootherRef.current?.reset();
    }
    const c = slowMoCanvasRef.current;
    if (c) {
      c.style.opacity = "0";
      c.style.visibility = "hidden";
    }
  }, []);

  const scrubberRef = useRef<HTMLDivElement | null>(null);
  const playheadElRef = useRef<HTMLDivElement | null>(null);
  const stripCardRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const rafRef = useRef<number | null>(null);
  const lastFrameWallMsRef = useRef<number>(0);
  const playbackAnchorTimelineSecRef = useRef<number>(0);
  const playbackAnchorWallMsRef = useRef<number>(0);
  const lastUiTimeSyncMsRef = useRef<number>(0);

  const audioCtxRef = useRef<AudioContext | null>(null);
  const activeAudioNodesRef = useRef<AudioBufferSourceNode[]>([]);
  const narrationBundleRef = useRef<FullNarrationBundle | null>(initialNarrationBundle);

  const [activeSlot, setActiveSlot] = useState<0 | 1>(0);
  const [currentTime, setCurrentTime] = useState<number>(0);
  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const [isScrubbing, setIsScrubbing] = useState<boolean>(false);
  const [narrationLoading, setNarrationLoading] = useState<boolean>(false);
  const [narrationBundle, setNarrationBundle] = useState<FullNarrationBundle | null>(
    initialNarrationBundle,
  );
  const [narrationError, setNarrationError] = useState<string>("");

  useEffect(() => {
    if (initialNarrationBundle && initialNarrationBundle !== narrationBundleRef.current) {
      narrationBundleRef.current = initialNarrationBundle;
      setNarrationBundle(initialNarrationBundle);
    }
  }, [initialNarrationBundle]);

  const hasNarrationOption =
    voiceConfig.mode !== "human_only" &&
    voiceConfig.aiVoiceChoice !== "none" &&
    voiceoverText.trim().length > 0;
  const hasEngineOption = Boolean(
    carSoundConfig.enabled && carSoundRawBuffer && timeline.carSoundSchedule,
  );

  const [narratorAudioOn, setNarratorAudioOn] = useState<boolean>(hasNarrationOption);
  const [engineAudioOn, setEngineAudioOn] = useState<boolean>(hasEngineOption);
  const [clipAudioOn, setClipAudioOn] = useState<boolean>(true);
  const [showSubtitles, setShowSubtitles] = useState<boolean>(subtitlesEnabled);

  useEffect(() => {
    setShowSubtitles(subtitlesEnabled);
  }, [subtitlesEnabled]);

  const currentTimeRef = useRef(currentTime);
  const isPlayingRef = useRef(isPlaying);
  const narrationLoadingRef = useRef(narrationLoading);
  const isScrubbingRef = useRef(isScrubbing);
  const narratorAudioOnRef = useRef(narratorAudioOn);
  const engineAudioOnRef = useRef(engineAudioOn);
  const clipAudioOnRef = useRef(clipAudioOn);
  const playSessionIdRef = useRef(0);
  const stabRunGenRef = useRef(0);

  currentTimeRef.current = currentTime;
  isPlayingRef.current = isPlaying;
  narrationLoadingRef.current = narrationLoading;
  isScrubbingRef.current = isScrubbing;
  narratorAudioOnRef.current = narratorAudioOn;
  engineAudioOnRef.current = engineAudioOn;
  clipAudioOnRef.current = clipAudioOn;

  const clipById = useMemo(() => new Map(clips.map((c) => [c.clipId, c] as const)), [clips]);
  const totalDuration = Math.max(0.4, timeline.totalDurationSec || timeline.bodyDurationSec || 0.4);
  const segments = timeline.segments;

  const findSegmentIndexAt = useCallback(
    (t: number): number => {
      if (segments.length === 0) return -1;
      if (outroEnabled && timeline.outroDurationSec > 0 && t >= timeline.bodyDurationSec) {
        return segments.length; // Outro pseudo-index
      }
      for (let i = 0; i < segments.length; i++) {
        if (t >= segments[i].outStart && t < segments[i].outEnd) return i;
      }
      return t < segments[0].outStart ? 0 : segments.length - 1;
    },
    [outroEnabled, segments, timeline.bodyDurationSec, timeline.outroDurationSec],
  );

  const activeSegIdx = findSegmentIndexAt(currentTime);
  const isOutroActive =
    outroEnabled &&
    timeline.outroDurationSec > 0 &&
    currentTime >= timeline.bodyDurationSec &&
    segments.length > 0;
  const activeSeg: DirectorCutSegment | null =
    !isOutroActive && activeSegIdx >= 0 && activeSegIdx < segments.length
      ? segments[activeSegIdx]
      : null;
  const activeClip = activeSeg ? clipById.get(activeSeg.clipId) : undefined;

  const getVideoEl = useCallback((slot: 0 | 1): HTMLVideoElement | null => {
    return slot === 0 ? videoARef.current : videoBRef.current;
  }, []);

  const issueSlotSeek = useCallback(
    (
      slot: 0 | 1,
      video: HTMLVideoElement,
      targetSec: number,
      clipDuration: number,
      force = false,
    ) => {
      const meta = slotMetaRef.current[slot];
      const dur =
        Number.isFinite(video.duration) && video.duration > 0.2 ? video.duration : clipDuration;
      const clampedTarget = clamp(targetSec, 0, Math.max(0, dur - 0.04));
      const now = performance.now();

      if (!force) {
        // NEVER cancel an in-flight hardware seek toward the same neighborhood on every 16ms rAF tick!
        if (
          video.seeking &&
          meta.lastSeekTargetSec >= 0 &&
          Math.abs(clampedTarget - meta.lastSeekTargetSec) < 0.9 &&
          now - meta.lastSeekIssuedAt < 1800
        ) {
          return;
        }
        if (
          !video.seeking &&
          video.readyState >= 1 &&
          Math.abs(video.currentTime - clampedTarget) <= 0.35
        ) {
          meta.pendingSeekSec = null;
          return;
        }
      }

      meta.pendingSeekSec = clampedTarget;
      meta.lastSeekTargetSec = clampedTarget;
      meta.lastSeekIssuedAt = now;
      if (video.readyState >= 1) {
        try {
          video.currentTime = clampedTarget;
        } catch {}
      }
    },
    [],
  );

  const loadClipIntoSlot = useCallback(
    (
      slot: 0 | 1,
      clip: LoadedDirectorClip | undefined,
      initialSeekSec: number,
      isStandbyPreload = false,
    ) => {
      const video = getVideoEl(slot);
      const meta = slotMetaRef.current[slot];
      if (!video || !clip || !clip.file) return;

      if (meta.clipId === clip.clipId && meta.blobUrl) {
        // Already loaded in this slot:
        // - For standby preload, seek ONCE if the upcoming segment's startSec differs (never cancel on every rAF tick!).
        // - For the active slot, `syncVideosForTime` manages seeking cleanly below.
        if (
          isStandbyPreload &&
          (meta.lastSeekTargetSec < 0 || Math.abs(meta.lastSeekTargetSec - initialSeekSec) > 0.22)
        ) {
          issueSlotSeek(slot, video, initialSeekSec, clip.duration, false);
        }
        return;
      }

      // Cleanly detach previous listeners & release previous blob URL for iOS WebKit RAM safety
      meta.cleanupListeners?.();
      if (meta.blobUrl) {
        try {
          video.pause();
          video.removeAttribute("src");
          video.load();
        } catch {}
        try {
          URL.revokeObjectURL(meta.blobUrl);
        } catch {}
      }

      const nextUrl = URL.createObjectURL(clip.file);
      const effectiveDur = Math.max(clip.duration || 0, initialSeekSec + 0.05);
      const targetSeek = clamp(initialSeekSec, 0, Math.max(0, effectiveDur - 0.04));
      const nextMeta: VideoSlotMeta = {
        clipId: clip.clipId,
        blobUrl: nextUrl,
        pendingSeekSec: targetSeek,
        lastSeekTargetSec: targetSeek,
        lastSeekIssuedAt: performance.now(),
        lastRateChangeAt: 0,
        cleanupListeners: null,
      };
      slotMetaRef.current[slot] = nextMeta;
      try {
        (video as unknown as { preservesPitch?: boolean; webkitPreservesPitch?: boolean }).preservesPitch = true;
        (video as unknown as { preservesPitch?: boolean; webkitPreservesPitch?: boolean }).webkitPreservesPitch = true;
      } catch {}

      const revealIfDecoded = () => {
        if (video.readyState >= 2 && video.style.visibility !== "visible") {
          video.style.visibility = "visible";
        }
      };

      const tryStartActivePlaybackIfReady = () => {
        revealIfDecoded();
        if (
          slot === activeSlotRef.current &&
          isPlayingRef.current &&
          video.paused &&
          video.readyState >= 2
        ) {
          void video.play().catch((err) => {
            if (
              (err as { name?: string } | null)?.name === "AbortError" ||
              !isPlayingRef.current ||
              slot !== activeSlotRef.current
            ) {
              return;
            }
            try {
              video.muted = true;
              void video.play().catch(() => {});
            } catch {}
          });
        }
      };

      const applyPendingSeek = () => {
        const curMeta = slotMetaRef.current[slot];
        if (curMeta.blobUrl !== nextUrl) return;
        const desired = curMeta.pendingSeekSec;
        if (desired === null) {
          tryStartActivePlaybackIfReady();
          return;
        }
        const dur =
          Number.isFinite(video.duration) && video.duration > 0.2
            ? video.duration
            : Math.max(clip.duration || 0, desired + 0.05);
        const clampedTarget = clamp(desired, 0, Math.max(0, dur - 0.04));
        if (Math.abs(video.currentTime - clampedTarget) > 0.22) {
          const now = performance.now();
          if (!video.seeking || now - curMeta.lastSeekIssuedAt > 1400) {
            curMeta.lastSeekTargetSec = clampedTarget;
            curMeta.lastSeekIssuedAt = now;
            try {
              video.currentTime = clampedTarget;
            } catch {}
          }
        } else if (video.readyState >= 2) {
          curMeta.pendingSeekSec = null;
          lastRvfcMediaTimeRef.current[slot] = video.currentTime;
          if (slot === activeSlotRef.current) {
            applyLiveVideoTransformRef.current(slot, video.currentTime);
          }
          tryStartActivePlaybackIfReady();
        }
      };

      let retriedStaleZeroSeek = false;
      const onSeeked = () => {
        const curMeta = slotMetaRef.current[slot];
        if (curMeta.blobUrl !== nextUrl) return;
        const desired = curMeta.pendingSeekSec;
        if (desired === null) {
          tryStartActivePlaybackIfReady();
          return;
        }
        const dur =
          Number.isFinite(video.duration) && video.duration > 0.2
            ? video.duration
            : Math.max(clip.duration || 0, desired + 0.05);
        const clampedTarget = clamp(desired, 0, Math.max(0, dur - 0.04));
        // Only retry ONCE if iOS Safari fired a stale `seeked` at 0.0s when targeting > 0.6s;
        // otherwise ACCEPT the landed hardware frame immediately so 4K clips NEVER enter an infinite seek freeze!
        const isStaleIosZeroSeek =
          !retriedStaleZeroSeek && clampedTarget > 0.6 && video.currentTime < 0.15;
        if (isStaleIosZeroSeek && !video.seeking) {
          retriedStaleZeroSeek = true;
          curMeta.lastSeekTargetSec = clampedTarget;
          curMeta.lastSeekIssuedAt = performance.now();
          try {
            video.currentTime = clampedTarget;
          } catch {}
          return;
        }
        curMeta.pendingSeekSec = null;
        lastRvfcMediaTimeRef.current[slot] = video.currentTime;
        if (slot === activeSlotRef.current) {
          hideSlowMoOverlay(true);
          applyLiveVideoTransformRef.current(slot, video.currentTime);
        }
        tryStartActivePlaybackIfReady();
      };

      lastRvfcMediaTimeRef.current[slot] = -1;
      lastRvfcWallMsRef.current[slot] = 0;

      // Keep blank/reloading video hidden until readyState >= 2 so the clip thumbnail backdrop shows cleanly instead of black!
      video.style.visibility = "hidden";

      video.addEventListener("loadedmetadata", applyPendingSeek);
      video.addEventListener("loadeddata", applyPendingSeek);
      video.addEventListener("canplay", applyPendingSeek);
      video.addEventListener("seeked", onSeeked);

      video.src = nextUrl;
      video.load();

      // CRITICAL: Bind `requestVideoFrameCallback` AFTER `video.load()` (because `video.load()`
      // cancels any pre-existing rVFC callbacks on Shot #1 in Safari/Chrome!).
      const anyVideo = video as HTMLVideoElement & {
        requestVideoFrameCallback?: (cb: (now: number, meta: { mediaTime: number }) => void) => number;
        cancelVideoFrameCallback?: (id: number) => void;
      };
      let rvfcCancelled = false;
      let rvfcHandleId = 0;
      if (typeof anyVideo.requestVideoFrameCallback === "function") {
        const onRvfcFrame = (nowMs: number, meta: { mediaTime: number }) => {
          if (rvfcCancelled || slotMetaRef.current[slot].blobUrl !== nextUrl) return;
          revealIfDecoded();
          lastRvfcMediaTimeRef.current[slot] = meta.mediaTime;
          lastRvfcWallMsRef.current[slot] = nowMs;
          if (slot === activeSlotRef.current) {
            if (isPlayingRef.current && activeSegIsTrueSlowMoRef.current && !video.paused) {
              if (!slowMoSmootherRef.current) {
                slowMoSmootherRef.current = new LiveSlowMoCanvasSmoother(480);
              }
              slowMoSmootherRef.current.ingestVideoFrame(
                video,
                meta.mediaTime,
                video.playbackRate,
                nowMs,
              );
            }
            if (!slowMoOverlayActiveRef.current) {
              applyLiveVideoTransformRef.current(slot, meta.mediaTime);
            }
          }
          rvfcHandleId = anyVideo.requestVideoFrameCallback!(onRvfcFrame);
        };
        rvfcHandleId = anyVideo.requestVideoFrameCallback(onRvfcFrame);
      }

      nextMeta.cleanupListeners = () => {
        rvfcCancelled = true;
        if (rvfcHandleId) {
          try {
            anyVideo.cancelVideoFrameCallback?.(rvfcHandleId);
          } catch {}
        }
        video.removeEventListener("loadedmetadata", applyPendingSeek);
        video.removeEventListener("loadeddata", applyPendingSeek);
        video.removeEventListener("canplay", applyPendingSeek);
        video.removeEventListener("seeked", onSeeked);
      };

      if (video.readyState >= 1) {
        applyPendingSeek();
      }
    },
    [getVideoEl, hideSlowMoOverlay, issueSlotSeek],
  );

  const syncVideosForTime = useCallback(
    (t: number, shouldPlay: boolean, explicitSeek = false) => {
      const segIdx = findSegmentIndexAt(t);
      const inOutro =
        outroEnabled &&
        timeline.outroDurationSec > 0 &&
        t >= timeline.bodyDurationSec &&
        segments.length > 0;

      const vA = videoARef.current;
      const vB = videoBRef.current;

      if (inOutro || segIdx < 0 || segIdx >= segments.length) {
        try {
          vA?.pause();
          vB?.pause();
        } catch {}
        activeSegIsTrueSlowMoRef.current = false;
        hideSlowMoOverlay(true);
        activeSegIdxRef.current = segIdx;
        return;
      }

      const seg = segments[segIdx];
      const clip = clipById.get(seg.clipId);
      if (!clip) return;

      const segChanged = activeSegIdxRef.current !== segIdx;
      activeSegIdxRef.current = segIdx;

      const localT = Math.max(0, t - seg.outStart);
      const ramp = evaluateCinemaSpeedRamp(seg, localT);
      const effectiveClipDur = Math.max(clip.duration || 0, seg.endSec || 0);
      const targetSrcT = clamp(ramp.srcT, 0, Math.max(0, effectiveClipDur - 0.03));
      const targetRate = clamp(ramp.instantaneousVelocity, 0.25, 3.0);
      // Activate 60 FPS motion-compensated Slow-Mo canvas ONLY for genuine Slow-Mo clips
      // (`seg.speed <= 0.78`, e.g. 0.35x/0.5x/0.75x) — NEVER toggle it on/off mid-clip during
      // normal 1.0x speed ramps (which otherwise creates a 1-frame jump & GPU readback hitch)!
      const isTrueSlowMo = seg.speed <= 0.78 && targetRate < 0.82;
      activeSegIsTrueSlowMoRef.current = isTrueSlowMo;

      // Check whether this clip is already preloaded in the standby slot for 0ms cut swap!
      let curSlot = activeSlotRef.current;
      const standbySlot: 0 | 1 = curSlot === 0 ? 1 : 0;
      let swappedSlot = false;
      if (
        slotMetaRef.current[curSlot].clipId !== clip.clipId &&
        slotMetaRef.current[standbySlot].clipId === clip.clipId
      ) {
        curSlot = standbySlot;
        activeSlotRef.current = curSlot;
        setActiveSlot(curSlot);
        swappedSlot = true;
      }

      const nextStandby: 0 | 1 = curSlot === 0 ? 1 : 0;
      const activeVideo = getVideoEl(curSlot);
      const standbyVideo = getVideoEl(nextStandby);

      loadClipIntoSlot(curSlot, clip, targetSrcT, false);
      if (swappedSlot) {
        applyLiveVideoTransformRef.current(curSlot);
      }

      // Pause standby video immediately so only 1 hardware decoder plays audio/frames
      if (standbyVideo && !standbyVideo.paused) {
        try {
          standbyVideo.pause();
        } catch {}
      }

      // CRITICAL: Defer preloading the NEXT clip into `nextStandby` until `activeVideo` is already
      // decoded and smoothly playing (`readyState >= 2 && !seeking` and >= 0.28s into the shot, or paused)!
      // Preloading a 2nd 4K HEVC stream at the exact millisecond of a cut stalls the GPU decoder
      // and wipes the old slot to black while the newly active slot is still warming up!
      const nextSeg = segments[segIdx + 1];
      const safeToPreloadStandby =
        !shouldPlay ||
        (Boolean(activeVideo) &&
          activeVideo!.readyState >= 2 &&
          !activeVideo!.seeking &&
          localT >= 0.28);
      if (safeToPreloadStandby && nextSeg && nextSeg.clipId !== clip.clipId) {
        const nextClip = clipById.get(nextSeg.clipId);
        if (nextClip) {
          loadClipIntoSlot(nextStandby, nextClip, nextSeg.startSec, true);
        }
      }

      if (activeVideo) {
        if (activeVideo.readyState >= 2 && activeVideo.style.visibility !== "visible") {
          activeVideo.style.visibility = "visible";
        }
        const now = performance.now();
        const curMeta = slotMetaRef.current[curSlot];

        // Only write muted/volume when changed so WebKit/Chromium audio pipelines stay glitch-free!
        const wantsRawAudio =
          clipAudioOnRef.current &&
          clip.hasAudioTrack &&
          (seg.keepOriginalAudio || seg.hasHumanSpeech || seg.audioRole === "car_sound" || !narratorAudioOnRef.current);
        const wantMuted = !wantsRawAudio;
        if (activeVideo.muted !== wantMuted) {
          activeVideo.muted = wantMuted;
        }
        const wantVol =
          seg.hasHumanSpeech || seg.audioRole === "car_sound"
            ? 1.0
            : narratorAudioOnRef.current
              ? 0.16
              : 0.72;
        if (Math.abs(activeVideo.volume - wantVol) > 0.01) {
          try {
            activeVideo.volume = wantVol;
          } catch {}
        }

        let desiredRate = targetRate;

        if (segChanged || explicitSeek) {
          hideSlowMoOverlay(true);
          const alreadyNearTarget =
            activeVideo.readyState >= 2 &&
            !activeVideo.seeking &&
            Math.abs(activeVideo.currentTime - targetSrcT) <= 0.38;
          if (alreadyNearTarget && !explicitSeek) {
            // 0ms preloaded cut: DO NOT re-seek — play straight from the preloaded ready frame!
            curMeta.pendingSeekSec = null;
          } else if (!alreadyNearTarget) {
            const farFromTarget =
              activeVideo.readyState < 2 || Math.abs(activeVideo.currentTime - targetSrcT) > 0.55;
            if (farFromTarget && !activeVideo.paused) {
              try {
                activeVideo.pause();
              } catch {}
            }
            issueSlotSeek(curSlot, activeVideo, targetSrcT, effectiveClipDur, farFromTarget || explicitSeek);
          }
          try {
            if (Math.abs(activeVideo.playbackRate - desiredRate) > 0.02) {
              activeVideo.playbackRate = desiredRate;
              curMeta.lastRateChangeAt = now;
            }
          } catch {}
        } else if (!shouldPlay) {
          hideSlowMoOverlay(true);
          // Paused or scrubbing: seek cleanly without aborting an in-flight seek toward the same position
          issueSlotSeek(curSlot, activeVideo, targetSrcT, effectiveClipDur, false);
        } else {
          // Playing continuously: NEVER move `curMeta.pendingSeekSec` forward while a 4K seek is in flight
          // (moving the goalpost caused infinite seek retries & total freeze on 4K HEVC clips!).
          if (curMeta.pendingSeekSec !== null) {
            const seekLanded =
              activeVideo.readyState >= 2 &&
              !activeVideo.seeking &&
              (Math.abs(activeVideo.currentTime - curMeta.pendingSeekSec) <= 0.85 ||
                now - curMeta.lastSeekIssuedAt > 900);
            if (seekLanded) {
              curMeta.pendingSeekSec = null;
            } else if (
              activeVideo.readyState >= 1 &&
              !activeVideo.seeking &&
              now - curMeta.lastSeekIssuedAt > 650
            ) {
              issueSlotSeek(curSlot, activeVideo, targetSrcT, effectiveClipDur, false);
            }
          } else if (activeVideo.readyState >= 2 && !activeVideo.seeking) {
            const signedDrift = targetSrcT - activeVideo.currentTime;
            const absDrift = Math.abs(signedDrift);
            if (absDrift > 1.25 && now - curMeta.lastSeekIssuedAt > 1600) {
              // Only hard-seek mid-clip on huge desync (> 1.25s); moderate drift catches up smoothly via rate nudge!
              issueSlotSeek(curSlot, activeVideo, targetSrcT, effectiveClipDur, false);
            } else if (absDrift > 0.18 && !isTrueSlowMo) {
              desiredRate = clamp(targetRate + clamp(signedDrift * 0.42, -0.16, 0.16), 0.25, 3.0);
            }
          }

          // Quantize live `playbackRate` mutations (`> 0.14` and `>= 140ms` cooldown) so speed ramps
          // NEVER flush the browser's hardware media resampler every 32ms (zero micro-lag)!
          if (
            Math.abs(activeVideo.playbackRate - desiredRate) > 0.14 &&
            now - curMeta.lastRateChangeAt > 140
          ) {
            try {
              activeVideo.playbackRate = desiredRate;
              curMeta.lastRateChangeAt = now;
            } catch {}
          }
        }

        // Only hold play while the hardware decoder is actively seeking or has no decoded frame yet
        const waitingForTargetSeek =
          activeVideo.readyState < 2 ||
          (curMeta.pendingSeekSec !== null &&
            activeVideo.seeking &&
            now - curMeta.lastSeekIssuedAt < 1100);

        if (shouldPlay && !waitingForTargetSeek) {
          if (activeVideo.paused) {
            void activeVideo.play().catch((err) => {
              if (
                (err as { name?: string } | null)?.name === "AbortError" ||
                !isPlayingRef.current ||
                curSlot !== activeSlotRef.current
              ) {
                return;
              }
              try {
                activeVideo.muted = true;
                void activeVideo.play().catch(() => {});
              } catch {}
            });
          }

          // Butter-smooth 60 FPS GPU-accelerated Slow-Mo canvas synthesis ONLY for genuine Slow-Mo clips
          const slowCanvas = slowMoCanvasRef.current;
          if (isTrueSlowMo && slowCanvas && !activeVideo.paused && activeVideo.readyState >= 2) {
            if (!slowMoSmootherRef.current) {
              slowMoSmootherRef.current = new LiveSlowMoCanvasSmoother(480);
            }
            // Fallback ingest for browsers without requestVideoFrameCallback
            if (now - lastRvfcWallMsRef.current[curSlot] > 260) {
              slowMoSmootherRef.current.ingestVideoFrame(
                activeVideo,
                activeVideo.currentTime,
                targetRate,
                now,
              );
            }
            const liveBlurPlan = resolveProMotionBlurPlan({
              mode: effProEdit.motionBlurMode,
              legacyMotionBlurOnRamps: effProEdit.motionBlurOnRamps,
              effSpeed: seg.speed,
              hasHumanSpeech: seg.hasHumanSpeech,
            });
            const res = slowMoSmootherRef.current.renderAt(
              slowCanvas,
              now,
              liveBlurPlan.active ? liveBlurPlan.gpuShutterScale : 0,
            );
            if (res.painted) {
              slowMoOverlayActiveRef.current = true;
              slowCanvas.style.visibility = "visible";
              slowCanvas.style.opacity = "1";
              applyLiveVideoTransformRef.current(curSlot, res.visualMediaTimeSec);
            } else {
              hideSlowMoOverlay(false);
            }
          } else {
            hideSlowMoOverlay(!isTrueSlowMo);
          }
        } else {
          hideSlowMoOverlay(true);
          if (!shouldPlay && !activeVideo.paused) {
            try {
              activeVideo.pause();
            } catch {}
          }
        }
      }
    },
    [
      clipById,
      effProEdit.motionBlurMode,
      effProEdit.motionBlurOnRamps,
      findSegmentIndexAt,
      getVideoEl,
      hideSlowMoOverlay,
      issueSlotSeek,
      loadClipIntoSlot,
      outroEnabled,
      segments,
      timeline.bodyDurationSec,
      timeline.outroDurationSec,
    ],
  );

  // Web Audio helpers for synchronized Narrator + Car Engine tracks
  const ensureAudioCtx = useCallback((): AudioContext | null => {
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

  const stopScheduledAudio = useCallback(() => {
    for (const node of activeAudioNodesRef.current) {
      try {
        node.stop();
        node.disconnect();
      } catch {}
    }
    activeAudioNodesRef.current = [];
  }, []);

  const computeNarratorSchedule = useCallback(
    (bundle: FullNarrationBundle | null) => {
      if (!hasNarrationOption) {
        return { placements: [], wordCues: [], lastNarratorEndSec: 0, alignedToShots: false };
      }
      const narStart = timeline.narratorStartSec ?? 0.1;
      const realDur = bundle?.durationSec || bundle?.audioBuffer?.duration || 0;
      const effDur =
        realDur > 0.1 ? realDur : Math.max(1.5, timeline.bodyDurationSec - narStart - 0.25);
      const blockedWindows =
        voiceConfig.mode === "smart_human_first"
          ? timeline.speechWindows.map((sw) => ({ outStart: sw.outStart, outEnd: sw.outEnd }))
          : [];
      return buildShotLockedNarratorSchedule({
        segments,
        narratorStartSec: narStart,
        totalAudioDurSec: effDur,
        wordTimings: bundle?.wordTimings || [],
        shotPlanRows: shotPlan,
        blockedWindows,
      });
    },
    [
      hasNarrationOption,
      segments,
      shotPlan,
      timeline.bodyDurationSec,
      timeline.narratorStartSec,
      timeline.speechWindows,
      voiceConfig.mode,
    ],
  );

  const narratorSchedule = useMemo(
    () => computeNarratorSchedule(narrationBundle),
    [computeNarratorSchedule, narrationBundle],
  );

  const scheduleAudioTracksFrom = useCallback(
    (startTimelineSec: number, bundle: FullNarrationBundle | null) => {
      stopScheduledAudio();
      const ctx = ensureAudioCtx();
      if (!ctx || ctx.state === "closed") return;
      const nowCtx = ctx.currentTime;

      // 1. Schedule AI Narrator audio locked 1:1 to each shot's exact `[outStart, outEnd]` on the timeline!
      if (narratorAudioOnRef.current && bundle?.audioBuffer) {
        const narBuf = bundle.audioBuffer;
        const schedule = computeNarratorSchedule(bundle);
        const boostGain = clamp(voiceConfig.voiceBoost || 1.15, 0.6, 1.5);
        for (const pl of schedule.placements) {
          const srcStart = clamp(pl.srcStartSec, 0, Math.max(0, narBuf.duration - 0.02));
          const srcEnd = clamp(pl.srcEndSec, srcStart, narBuf.duration);
          const pieceDur = srcEnd - srcStart;
          if (pieceDur <= 0.03) continue;
          const rate = pl.playbackRate && pl.playbackRate > 0 ? clamp(pl.playbackRate, 0.5, 1.5) : 1.0;
          const pieceOutDur = pieceDur / rate;
          const pieceOutEnd = pl.outStartSec + pieceOutDur;
          if (startTimelineSec >= pieceOutEnd - 0.03) continue;
          try {
            const src = ctx.createBufferSource();
            src.buffer = narBuf;
            src.playbackRate.value = rate;
            const gain = ctx.createGain();
            if (startTimelineSec <= pl.outStartSec) {
              const when = nowCtx + (pl.outStartSec - startTimelineSec);
              const fade = Math.min(0.006, pieceOutDur * 0.25);
              gain.gain.setValueAtTime(0.001, when);
              gain.gain.linearRampToValueAtTime(boostGain, when + fade);
              gain.gain.setValueAtTime(boostGain, when + Math.max(fade, pieceOutDur - fade));
              gain.gain.linearRampToValueAtTime(0.001, when + pieceOutDur);
              src.start(when, srcStart);
              src.stop(when + pieceOutDur);
            } else {
              const outOffset = startTimelineSec - pl.outStartSec;
              const remOutDur = Math.max(0.04, pieceOutDur - outOffset);
              const srcOffset = clamp(srcStart + outOffset * rate, srcStart, Math.max(srcStart, srcEnd - 0.02));
              const fade = Math.min(0.006, remOutDur * 0.25);
              gain.gain.setValueAtTime(boostGain, nowCtx);
              gain.gain.setValueAtTime(boostGain, nowCtx + Math.max(0.002, remOutDur - fade));
              gain.gain.linearRampToValueAtTime(0.001, nowCtx + remOutDur);
              src.start(nowCtx, srcOffset);
              src.stop(nowCtx + remOutDur);
            }
            src.connect(gain);
            gain.connect(ctx.destination);
            activeAudioNodesRef.current.push(src);
          } catch {}
        }
      }

      // 2. Schedule Car Engine / Exhaust audio at exact `timeline.carSoundSchedule`
      if (engineAudioOnRef.current && carSoundRawBuffer && timeline.carSoundSchedule?.enabled) {
        const sched = timeline.carSoundSchedule;
        const effWin = resolveEffectiveCarSoundWindows(carSoundConfig);
        const engineGainVal = clamp(carSoundConfig.volume || 1.0, 0.25, 1.4);

        const schedulePiece = (
          outStartSec: number,
          srcStartSec: number,
          srcEndSec: number,
        ) => {
          const maxAllowed = sched.outEnd - outStartSec;
          if (maxAllowed <= 0.04) return;
          const pieceDur = Math.max(0.05, Math.min(srcEndSec - srcStartSec, maxAllowed));
          const pieceOutEnd = outStartSec + pieceDur;
          if (startTimelineSec >= pieceOutEnd - 0.04) return;
          try {
            const src = ctx.createBufferSource();
            src.buffer = carSoundRawBuffer;
            const gain = ctx.createGain();
            gain.gain.value = engineGainVal;
            src.connect(gain);
            gain.connect(ctx.destination);
            if (startTimelineSec <= outStartSec) {
              src.start(nowCtx + (outStartSec - startTimelineSec), srcStartSec, pieceDur);
            } else {
              const delta = startTimelineSec - outStartSec;
              src.start(nowCtx, srcStartSec + delta, Math.max(0.05, pieceDur - delta));
            }
            activeAudioNodesRef.current.push(src);
          } catch {}
        };

        if (effWin.kind === "splice" && effWin.startup && effWin.rev) {
          const stDur = Math.max(0.2, effWin.startup.endSec - effWin.startup.startSec);
          schedulePiece(sched.outStart, effWin.startup.startSec, effWin.startup.endSec);
          schedulePiece(
            sched.outStart + Math.max(0.1, stDur - 0.12),
            effWin.rev.startSec,
            effWin.rev.endSec,
          );
        } else {
          schedulePiece(sched.outStart, sched.srcTrimStart, sched.srcTrimEnd);
        }
      }
    },
    [
      carSoundConfig,
      carSoundRawBuffer,
      computeNarratorSchedule,
      ensureAudioCtx,
      stopScheduledAudio,
      timeline.carSoundSchedule,
      voiceConfig.voiceBoost,
    ],
  );

  const pauseFullPlayback = useCallback(() => {
    playSessionIdRef.current++;
    isPlayingRef.current = false;
    stopScheduledAudio();
    hideSlowMoOverlay(true);
    try {
      videoARef.current?.pause();
      videoBRef.current?.pause();
    } catch {}
    setIsPlaying(false);
  }, [hideSlowMoOverlay, stopScheduledAudio]);

  const startFullPlayback = useCallback(
    async (fromSec?: number) => {
      const startAt =
        fromSec !== undefined
          ? clamp(fromSec, 0, Math.max(0, totalDuration - 0.05))
          : currentTimeRef.current >= totalDuration - 0.12
            ? 0
            : currentTimeRef.current;

      const mySession = ++playSessionIdRef.current;
      // Unlock Web Audio synchronously inside click/tap gesture (critical for iOS Safari!)
      const ctx = ensureAudioCtx();

      let bundle = narrationBundleRef.current;
      if (narratorAudioOnRef.current && hasNarrationOption && !bundle) {
        setNarrationLoading(true);
        setNarrationError("");
        try {
          bundle = await onLoadFullNarration();
          if (bundle) {
            narrationBundleRef.current = bundle;
            setNarrationBundle(bundle);
          }
        } catch (err) {
          setNarrationError(
            err instanceof Error ? err.message : "Грешка при зареждане на гласа на диктора.",
          );
        } finally {
          setNarrationLoading(false);
        }
      }

      if (playSessionIdRef.current !== mySession) return;
      if (ctx && ctx.state === "suspended") {
        try {
          await ctx.resume();
        } catch {}
      }
      if (playSessionIdRef.current !== mySession) return;

      const startWallMs = performance.now();
      currentTimeRef.current = startAt;
      setCurrentTime(startAt);
      playbackAnchorTimelineSecRef.current = startAt;
      playbackAnchorWallMsRef.current = startWallMs;
      lastFrameWallMsRef.current = startWallMs;
      isPlayingRef.current = true;
      setIsPlaying(true);
      syncVideosForTime(startAt, true, false);
      scheduleAudioTracksFrom(startAt, bundle);
    },
    [
      ensureAudioCtx,
      hasNarrationOption,
      onLoadFullNarration,
      scheduleAudioTracksFrom,
      syncVideosForTime,
      totalDuration,
    ],
  );

  const seekFullTimeline = useCallback(
    (targetSec: number, keepPlayingState = isPlayingRef.current, skipAudioSchedule = false) => {
      const clamped = clamp(targetSec, 0, totalDuration);
      const seekWallMs = performance.now();
      currentTimeRef.current = clamped;
      setCurrentTime(clamped);
      playbackAnchorTimelineSecRef.current = clamped;
      playbackAnchorWallMsRef.current = seekWallMs;
      lastFrameWallMsRef.current = seekWallMs;
      if (keepPlayingState) {
        syncVideosForTime(clamped, !skipAudioSchedule, true);
        if (skipAudioSchedule) {
          stopScheduledAudio();
        } else {
          scheduleAudioTracksFrom(clamped, narrationBundleRef.current);
        }
      } else {
        stopScheduledAudio();
        syncVideosForTime(clamped, false, true);
      }
    },
    [scheduleAudioTracksFrom, stopScheduledAudio, syncVideosForTime, totalDuration],
  );

  const jumpToSegment = useCallback(
    (targetIdx: number) => {
      if (segments.length === 0) return;
      const maxIdx = outroEnabled && timeline.outroDurationSec > 0 ? segments.length : segments.length - 1;
      const clampedIdx = clamp(targetIdx, 0, maxIdx);
      const targetSec =
        clampedIdx >= segments.length ? timeline.bodyDurationSec + 0.02 : segments[clampedIdx].outStart + 0.01;
      seekFullTimeline(targetSec, isPlayingRef.current);
    },
    [outroEnabled, seekFullTimeline, segments, timeline.bodyDurationSec, timeline.outroDurationSec],
  );

  // Initial mount / timeline sync: prime active & next clip frames cleanly at current position
  useEffect(() => {
    syncVideosForTime(currentTimeRef.current, isPlayingRef.current, true);
  }, [syncVideosForTime]);

  // Cleanup blob URLs, decoders, timers & AudioContext on unmount
  useEffect(() => {
    return () => {
      playSessionIdRef.current++;
      if (rafRef.current !== null) {
        window.cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      stopScheduledAudio();
      slowMoSmootherRef.current?.dispose();
      slowMoSmootherRef.current = null;
      if (audioCtxRef.current) {
        try {
          void audioCtxRef.current.close();
        } catch {}
        audioCtxRef.current = null;
      }
      const [mA, mB] = slotMetaRef.current;
      mA.cleanupListeners?.();
      mB.cleanupListeners?.();
      if (videoARef.current) releaseVideoElementDecoder(videoARef.current, mA.blobUrl ?? undefined);
      else if (mA.blobUrl) URL.revokeObjectURL(mA.blobUrl);
      if (videoBRef.current) releaseVideoElementDecoder(videoBRef.current, mB.blobUrl ?? undefined);
      else if (mB.blobUrl) URL.revokeObjectURL(mB.blobUrl);
      slotMetaRef.current = [createEmptySlotMeta(), createEmptySlotMeta()];
    };
  }, [stopScheduledAudio]);

  // Master 60fps playback clock (updates playhead DOM at 60fps directly; throttles React UI state to ~12Hz to prevent re-render micro-lag!)
  useEffect(() => {
    if (!isPlaying) {
      if (rafRef.current !== null) {
        window.cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      return;
    }

    const startWallMs = performance.now();
    playbackAnchorTimelineSecRef.current = currentTimeRef.current;
    playbackAnchorWallMsRef.current = startWallMs;
    lastFrameWallMsRef.current = startWallMs;
    lastUiTimeSyncMsRef.current = startWallMs;
    const tick = (nowMs: number) => {
      if (isScrubbingRef.current) {
        playbackAnchorTimelineSecRef.current = currentTimeRef.current;
        playbackAnchorWallMsRef.current = nowMs;
        lastFrameWallMsRef.current = nowMs;
        rafRef.current = window.requestAnimationFrame(tick);
        return;
      }
      lastFrameWallMsRef.current = nowMs;
      const prevSegIdx = activeSegIdxRef.current;
      const elapsedSec = Math.max(0, (nowMs - playbackAnchorWallMsRef.current) / 1000);
      const nextT = playbackAnchorTimelineSecRef.current + elapsedSec;
      if (nextT >= totalDuration) {
        currentTimeRef.current = totalDuration;
        if (playheadElRef.current) {
          playheadElRef.current.style.left = "100%";
        }
        setCurrentTime(totalDuration);
        pauseFullPlayback();
        return;
      }
      currentTimeRef.current = nextT;
      if (playheadElRef.current) {
        playheadElRef.current.style.left = `${clamp((nextT / totalDuration) * 100, 0, 100).toFixed(3)}%`;
      }
      syncVideosForTime(nextT, true);
      const segChangedNow = activeSegIdxRef.current !== prevSegIdx;
      if (segChangedNow || nowMs - lastUiTimeSyncMsRef.current >= 85) {
        lastUiTimeSyncMsRef.current = nowMs;
        setCurrentTime(nextT);
      }
      rafRef.current = window.requestAnimationFrame(tick);
    };

    rafRef.current = window.requestAnimationFrame(tick);
    return () => {
      if (rafRef.current !== null) {
        window.cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    };
  }, [isPlaying, pauseFullPlayback, syncVideosForTime, totalDuration]);

  // Re-sync live audio immediately if user toggles Narrator / Engine / Clip Audio while playing
  // (preserves the live timeline playhead when loading narration mid-playback instead of rewinding!)
  useEffect(() => {
    if (!isPlayingRef.current || isScrubbingRef.current) return;
    if (narratorAudioOn && hasNarrationOption && !narrationBundleRef.current) {
      let cancelled = false;
      const mySession = playSessionIdRef.current;
      setNarrationLoading(true);
      setNarrationError("");
      void (async () => {
        try {
          const bundle = await onLoadFullNarration();
          if (cancelled || playSessionIdRef.current !== mySession) return;
          if (bundle) {
            narrationBundleRef.current = bundle;
            setNarrationBundle(bundle);
            if (isPlayingRef.current && !isScrubbingRef.current) {
              scheduleAudioTracksFrom(currentTimeRef.current, bundle);
              syncVideosForTime(currentTimeRef.current, true);
            }
          }
        } catch (err) {
          if (!cancelled && playSessionIdRef.current === mySession) {
            setNarrationError(
              err instanceof Error ? err.message : "Грешка при зареждане на гласа на диктора.",
            );
          }
        } finally {
          if (!cancelled && playSessionIdRef.current === mySession) {
            setNarrationLoading(false);
          }
        }
      })();
      return () => {
        cancelled = true;
      };
    } else {
      scheduleAudioTracksFrom(currentTimeRef.current, narrationBundleRef.current);
      syncVideosForTime(currentTimeRef.current, true);
    }
  }, [
    narratorAudioOn,
    engineAudioOn,
    clipAudioOn,
    hasNarrationOption,
    onLoadFullNarration,
    scheduleAudioTracksFrom,
    syncVideosForTime,
  ]);

  // Auto-scroll active shot card into view cleanly
  useEffect(() => {
    const card = stripCardRefs.current[activeSegIdx];
    if (card && typeof card.scrollIntoView === "function") {
      try {
        card.scrollIntoView({ behavior: "smooth", inline: "center", block: "nearest" });
      } catch {}
    }
  }, [activeSegIdx]);

  // Keyboard shortcuts (Escape = close, Space = play/pause, ←/→ = prev/next shot)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target?.isContentEditable) return;
      if (e.key === "Escape") {
        e.preventDefault();
        pauseFullPlayback();
        onClose();
      } else if (e.code === "Space" && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault();
        if (narrationLoadingRef.current || segments.length === 0) return;
        if (isPlayingRef.current) pauseFullPlayback();
        else void startFullPlayback();
      } else if (e.key === "ArrowLeft" && !e.altKey && !e.metaKey && !e.ctrlKey) {
        e.preventDefault();
        jumpToSegment(Math.max(0, activeSegIdxRef.current - 1));
      } else if (e.key === "ArrowRight" && !e.altKey && !e.metaKey && !e.ctrlKey) {
        e.preventDefault();
        jumpToSegment(activeSegIdxRef.current + 1);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [jumpToSegment, onClose, pauseFullPlayback, segments.length, startFullPlayback]);

  // Pointer scrubbing on multi-shot timeline bar (defers WebAudio rebuild until pointerup!)
  const clientXToTimelineSec = useCallback(
    (clientX: number): number => {
      const el = scrubberRef.current;
      if (!el) return 0;
      const rect = el.getBoundingClientRect();
      const ratio = clamp((clientX - rect.left) / Math.max(1, rect.width), 0, 1);
      return ratio * totalDuration;
    },
    [totalDuration],
  );

  const handleScrubDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    isScrubbingRef.current = true;
    setIsScrubbing(true);
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {}
    seekFullTimeline(clientXToTimelineSec(e.clientX), isPlayingRef.current, true);
  };

  const handleScrubMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isScrubbingRef.current) return;
    e.preventDefault();
    seekFullTimeline(clientXToTimelineSec(e.clientX), isPlayingRef.current, true);
  };

  const handleScrubUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isScrubbingRef.current) return;
    isScrubbingRef.current = false;
    setIsScrubbing(false);
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {}
    if (isPlayingRef.current) {
      seekFullTimeline(currentTimeRef.current, true, false);
    }
  };

  // Resolve visual overlays for current frame
  const activeRamp = useMemo(() => {
    if (!activeSeg) return null;
    return evaluateCinemaSpeedRamp(activeSeg, Math.max(0, currentTime - activeSeg.outStart));
  }, [activeSeg, currentTime]);

  const activeVision = useMemo(() => {
    if (!activeSeg || !activeClip) return null;
    return resolveClipActiveVisionAtTime(activeClip, activeRamp?.srcT ?? activeSeg.startSec);
  }, [activeClip, activeRamp, activeSeg]);

  const activeZone: "exterior" | "interior" =
    activeVision?.zone === "interior" || activeSeg?.zone === "interior" ? "interior" : "exterior";

  const activeShotTag = activeVision?.shotTag || activeSeg?.shotTag || null;
  const cssGrade = useMemo(
    () => buildCssGradeFilter(colorGrade, activeClip, activeZone, activeShotTag),
    [activeClip, activeZone, activeShotTag, colorGrade],
  );

  // Compute the 0-based spoken slot ordinal matching `buildShotLockedNarratorSchedule`'s `slotIndex`
  const activeSpokenSlotOrdinal = useMemo(() => {
    if (!activeSeg || activeSeg.isEngineIntroCover || typeof activeSeg.narrationSlot !== "number") {
      return null;
    }
    const seen = new Set<number>();
    let ordinal = 0;
    for (const s of segments) {
      if (typeof s.narrationSlot !== "number") continue;
      if (seen.has(s.narrationSlot)) continue;
      const text = (s.narrationText || "").replace(/\s+/g, " ").trim();
      if (!text) continue;
      if (s.narrationSlot === activeSeg.narrationSlot) return ordinal;
      seen.add(s.narrationSlot);
      ordinal++;
    }
    return null;
  }, [activeSeg, segments]);

  const activeSubtitleChunk = useMemo(() => {
    if (!showSubtitles || isOutroActive || !hasNarrationOption) return null;
    return findActiveSubtitleChunk(narratorSchedule.wordCues, currentTime, {
      activeSlotOrdinal: activeSpokenSlotOrdinal,
      suppressSubtitles: Boolean(activeSeg?.isEngineIntroCover),
      previewFirstWhenPaused: !isPlaying && activeSpokenSlotOrdinal !== null,
    });
  }, [
    activeSeg?.isEngineIntroCover,
    activeSpokenSlotOrdinal,
    currentTime,
    hasNarrationOption,
    isOutroActive,
    isPlaying,
    narratorSchedule.wordCues,
    showSubtitles,
  ]);

  // Hydrate any already-analyzed clips from the shared raw-motion cache instantly (< 1ms)
  useEffect(() => {
    if (effProEdit.stabilizationMode === "off") {
      setLiveStabMap(new Map());
      return;
    }
    const hydrated = new Map<number, ClipStabilizationTrajectory>();
    for (const seg of segments) {
      // ALWAYS match by `seg.clipId` first so Shot #1 / Engine Intro / reordered clips NEVER grab the wrong clip!
      const clip =
        clipById.get(seg.clipId) ?? clips.find((c) => c.clipIndex === seg.clipIndex);
      if (!clip) continue;
      const raw = findBestCachedRawMotionForClip(clip, seg.startSec, seg.endSec);
      if (raw) {
        hydrated.set(
          seg.idx,
          solveSegmentStabilizationFromRaw(raw, effProEdit, {
            hasHumanSpeech: seg.hasHumanSpeech,
            // CSS `<video>` is clipped to its 9:16 box -> solve border-safe zoom smoothly at availX=1.0 (zero zoom pumping!)
            availXFactor: 1.0,
          }),
        );
      }
    }
    setLiveStabMap(hydrated);
  }, [clipById, clips, effProEdit, segments]);

  useEffect(() => {
    return () => {
      stabRunGenRef.current += 1;
      try {
        stabAbortRef.current?.abort();
      } catch {}
    };
  }, []);

  const handleAnalyzeLiveStabilizer = useCallback(async () => {
    if (stabAnalyzing || effProEdit.stabilizationMode === "off") return;
    if (isPlayingRef.current) {
      pauseFullPlayback();
    }
    const myGen = ++stabRunGenRef.current;
    setStabAnalyzing(true);
    setStabAnalyzeText("Анализирам треперенето...");
    const ctrl = new AbortController();
    stabAbortRef.current = ctrl;
    try {
      const map = await prepareTimelineStabilizationMapInBrowser({
        segments,
        clips,
        proEdit: effProEdit,
        availXFactor: 1.0,
        abortSignal: ctrl.signal,
        onProgress: (idx, total) => {
          if (ctrl.signal.aborted || stabRunGenRef.current !== myGen) return;
          setStabAnalyzeText(`Стабилизатор ${idx + 1}/${total}...`);
        },
      });
      if (!ctrl.signal.aborted && stabRunGenRef.current === myGen) {
        setLiveStabMap(map);
        setLiveStabEnabled(true);
      }
    } catch {
      // ignore abort
    } finally {
      if (stabRunGenRef.current === myGen) {
        setStabAnalyzing(false);
        setStabAnalyzeText("");
      }
    }
  }, [clips, effProEdit, pauseFullPlayback, segments, stabAnalyzing]);

  const activeStabTraj =
    liveStabEnabled && effProEdit.stabilizationMode !== "off" && activeSeg
      ? liveStabMap.get(activeSeg.idx) ?? null
      : null;

  // Refs for zero-latency hardware frame callback (`requestVideoFrameCallback`) sync
  const liveStabMapRef = useRef(liveStabMap);
  liveStabMapRef.current = liveStabMap;
  const liveStabEnabledRef = useRef(liveStabEnabled);
  liveStabEnabledRef.current = liveStabEnabled;
  const effProEditRef = useRef(effProEdit);
  effProEditRef.current = effProEdit;
  const segmentsRef = useRef(segments);
  segmentsRef.current = segments;

  const applyLiveVideoTransformToDom = useCallback(
    (slot: 0 | 1, mediaTimeOverrideSec?: number) => {
      const el = slot === 0 ? videoARef.current : videoBRef.current;
      if (!el) return;
      const slowCanvas = slot === activeSlotRef.current ? slowMoCanvasRef.current : null;

      if (activeSlotRef.current !== slot) {
        el.style.transform = "none";
        return;
      }

      const curSegIdx = activeSegIdxRef.current;
      const seg = curSegIdx >= 0 ? segmentsRef.current[curSegIdx] ?? null : null;
      if (!seg) {
        el.style.transform = "none";
        if (slowCanvas) slowCanvas.style.transform = "none";
        return;
      }

      const proCfg = effProEditRef.current;
      const traj =
        liveStabEnabledRef.current && proCfg.stabilizationMode !== "off"
          ? liveStabMapRef.current.get(seg.idx) ?? null
          : null;

      // Without active stabilization trajectory, keep `transform: none` so `<video>` composites at
      // pure zero-copy hardware 60 FPS with ZERO synthetic zoom-lag or whip-zoom stutter!
      if (!traj) {
        el.style.transform = "none";
        if (slowCanvas) slowCanvas.style.transform = "none";
        return;
      }

      // CRITICAL: While playing, NEVER slide a frozen 30fps / Slow-Mo video frame using continuous
      // `el.currentTime` between decoded frames! Lock strictly to the exact hardware-painted frame's
      // `lastRvfcMediaTimeRef` (or explicit `mediaTimeOverrideSec` from rVFC / Slow-Mo synthesizer).
      const now = performance.now();
      const rvfcAlive =
        isPlayingRef.current &&
        lastRvfcMediaTimeRef.current[slot] >= 0 &&
        now - lastRvfcWallMsRef.current[slot] < 480;
      const localT = Math.max(0, currentTimeRef.current - seg.outStart);
      const exactFrameT =
        typeof mediaTimeOverrideSec === "number" && Number.isFinite(mediaTimeOverrideSec)
          ? mediaTimeOverrideSec
          : rvfcAlive
            ? lastRvfcMediaTimeRef.current[slot]
            : Number.isFinite(el.currentTime) && el.readyState >= 1
              ? el.currentTime
              : evaluateCinemaSpeedRamp(seg, localT).srcT;
      const s = sampleStabilizedFrameTransform(traj, exactFrameT);
      // Trajectory was solved directly for CSS `availXFactor = 1.0`, so `s.zoom` is already
      // smoothly enveloped & border-safe with ZERO per-frame zoom pumping or synthetic zoom lag!
      const totalScale = s.zoom * 1.005;
      const deg = (s.angleRad * 180) / Math.PI;
      // Exact scale -> rotate -> translate3d order cancels pixel shake 100% regardless of zoom factor!
      const tf = `scale(${totalScale.toFixed(4)}) rotate(${deg.toFixed(3)}deg) translate3d(${(s.txNorm * 100).toFixed(3)}%, ${(s.tyNorm * 100).toFixed(3)}%, 0)`;
      el.style.transform = tf;
      if (slowCanvas) slowCanvas.style.transform = tf;
    },
    [],
  );

  applyLiveVideoTransformRef.current = applyLiveVideoTransformToDom;

  // Immediate DOM transform sync on shot switch, slot swap, pause/play, or Before/After toggle
  useEffect(() => {
    if (isPlayingRef.current && slowMoOverlayActiveRef.current) return;
    applyLiveVideoTransformToDom(0);
    applyLiveVideoTransformToDom(1);
  }, [applyLiveVideoTransformToDom, activeSlot, activeSegIdx, isPlaying, liveStabEnabled, liveStabMap]);

  // Scrubbing / paused / non-rVFC fallback transform sync (never fights active hardware rVFC during playback!)
  useEffect(() => {
    if (isPlayingRef.current) {
      if (slowMoOverlayActiveRef.current) return;
      const slot = activeSlotRef.current;
      if (
        lastRvfcMediaTimeRef.current[slot] >= 0 &&
        performance.now() - lastRvfcWallMsRef.current[slot] < 480
      ) {
        return;
      }
    }
    applyLiveVideoTransformToDom(0);
    applyLiveVideoTransformToDom(1);
  }, [applyLiveVideoTransformToDom, currentTime]);

  const videoObjectPos = activeSeg
    ? `${Math.round(clamp(activeSeg.cropXRatio ?? 0.5, 0.1, 0.9) * 100)}% ${Math.round(
        clamp((activeSeg.cropYRatio ?? 0.52) - normOverlayLayout.carOffsetYPct / 100, 0.08, 0.92) *
          100,
      )}%`
    : "50% 50%";

  const effCarStageMode =
    normOverlayLayout.carVisibilityMode === "car_stage" ||
    (normOverlayLayout.carVisibilityMode === "auto" && activeSeg?.framing === "blur_bg");
  const isVerticalSourceClip = activeSeg?.framing !== "blur_bg";
  const videoFitMode: React.CSSProperties["objectFit"] = effCarStageMode
    ? normOverlayLayout.carVisibilityMode === "car_stage" && isVerticalSourceClip
      ? "cover"
      : "contain"
    : "cover";

  const leasingQuote = useMemo(() => {
    if (customPriceEur > 0) {
      return calculateCarLeasingQuote({
        ...(selectedCar || ({} as CarListing)),
        priceEur: customPriceEur,
        priceText: `${Math.round(customPriceEur).toLocaleString("bg-BG")} €`,
      } as CarListing);
    }
    return selectedCar ? calculateCarLeasingQuote(selectedCar) : null;
  }, [customPriceEur, selectedCar]);

  const playerDragHandles = useMemo<StageDragHandleItem[]>(() => {
    const items: StageDragHandleItem[] = [
      {
        id: "car",
        label: "Кола (Нагоре/Надолу)",
        yPct:
          ((resolvedClipLayout.carStage.topY + resolvedClipLayout.carStage.height * 0.38) / 1920) *
          100,
        centerXPct: 50,
        offsetXPct: 0,
        widthPct: 50,
        heightPct: 11,
        color: "#0ea5e9",
      },
    ];
    if (brandingEnabled || zoneIndicatorEnabled) {
      items.push({
        id: "title",
        label: "Писания / Заглавие",
        yPct: (resolvedClipLayout.titleAnchor.topY / 1920) * 100,
        centerXPct:
          ((resolvedClipLayout.titleAnchor.leftX + resolvedClipLayout.titleAnchor.maxWidth * 0.5) /
            1080) *
          100,
        offsetXPct: normOverlayLayout.titleOffsetXPct,
        widthPct: Math.min(82, (resolvedClipLayout.titleAnchor.maxWidth / 1080) * 100),
        heightPct: 7.5,
        color: "#3b82f6",
      });
    }
    if (brandingEnabled) {
      items.push({
        id: "price",
        label: "Цени & Лизинг",
        yPct: (resolvedClipLayout.priceAnchor.topY / 1920) * 100,
        centerXPct:
          ((resolvedClipLayout.priceAnchor.leftX + resolvedClipLayout.priceAnchor.maxWidth * 0.5) /
            1080) *
          100,
        offsetXPct: normOverlayLayout.priceOffsetXPct,
        widthPct: Math.min(76, (resolvedClipLayout.priceAnchor.maxWidth / 1080) * 100),
        heightPct: 8,
        color: "#e62e3d",
      });
    }
    if (subtitlesEnabled) {
      items.push({
        id: "subtitle",
        label: "Субтитри",
        yPct: Math.max(4, ((resolvedClipLayout.subtitleAnchor.anchorCenterY - 56) / 1920) * 100),
        centerXPct: (resolvedClipLayout.subtitleAnchor.centerX / 1080) * 100,
        offsetXPct: normOverlayLayout.subtitleOffsetXPct,
        widthPct: Math.min(72, (resolvedClipLayout.subtitleAnchor.maxOuterW / 1080) * 100),
        heightPct: 7.5,
        color: "#eab308",
      });
    }
    return items;
  }, [
    resolvedClipLayout,
    normOverlayLayout,
    brandingEnabled,
    zoneIndicatorEnabled,
    subtitlesEnabled,
  ]);

  const playheadPct = clamp((currentTime / totalDuration) * 100, 0, 100);
  const totalShotCount = segments.length + (outroEnabled && timeline.outroDurationSec > 0 ? 1 : 0);

  const planIncludesEngineIntro = useMemo(
    () => Boolean(shotPlan?.some((r) => isEngineIntroRow(r))),
    [shotPlan],
  );

  // Map current segment back to ShotPlan row index (including Row #0 engine_intro when present!)
  const activeShotPlanRowIdx = useMemo(() => {
    if (!activeSeg || !shotPlan || shotPlan.length === 0) return -1;
    if (activeSeg.isEngineIntroCover) {
      const introIdx = shotPlan.findIndex((r) => isEngineIntroRow(r));
      return introIdx >= 0 ? introIdx : -1;
    }
    if (typeof activeSeg.narrationSlot === "number") {
      const distinctSlots: number[] = [];
      for (const s of segments) {
        if (typeof s.narrationSlot === "number" && !distinctSlots.includes(s.narrationSlot)) {
          distinctSlots.push(s.narrationSlot);
        }
      }
      const spokenOrdinal = distinctSlots.indexOf(activeSeg.narrationSlot);
      if (spokenOrdinal >= 0) {
        let nonEmptyCount = 0;
        for (let i = 0; i < shotPlan.length; i++) {
          if (!isEngineIntroRow(shotPlan[i]) && shotPlan[i].text.trim().length > 0) {
            if (nonEmptyCount === spokenOrdinal) return i;
            nonEmptyCount++;
          }
        }
      }
    }
    return shotPlan.findIndex((r) => !isEngineIntroRow(r) && r.clipIds.includes(activeSeg.clipId));
  }, [activeSeg, segments, shotPlan]);

  // Keep shot numbering 1..N aligned 1:1 with Shot Plan / Modal Trimmer!
  // When Shot Plan includes Row #1 ("🔥 Звук на двигателя"), Engine Intro IS #1 and presentation starts at #2.
  const engineIntroCount = useMemo(
    () => segments.filter((s) => s.isEngineIntroCover).length,
    [segments],
  );
  const regularShotCount = Math.max(0, segments.length - engineIntroCount);
  const segDisplayNumbers = useMemo(() => {
    let n = 0;
    return segments.map((s) => {
      if (planIncludesEngineIntro) return ++n;
      return s.isEngineIntroCover ? null : ++n;
    });
  }, [planIncludesEngineIntro, segments]);
  const activeDisplayNum =
    activeSegIdx >= 0 && activeSegIdx < segDisplayNumbers.length
      ? segDisplayNumbers[activeSegIdx]
      : null;

  const displayTitle = customTitle.trim() || selectedCar?.title || IS_AUTO_DEALER.name;
  const displayPrice =
    customPriceEur > 0
      ? `${Math.round(customPriceEur).toLocaleString("bg-BG")} €`
      : selectedCar?.priceEur
        ? `${Math.round(selectedCar.priceEur).toLocaleString("bg-BG")} €`
        : "";

  const modalContent = (
    <div
      id="full-timeline-player-backdrop"
      className="full-player-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Цял видео плеър — преглед на цялото видео"
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          pauseFullPlayback();
          onClose();
        }
      }}
    >
      <div id="full-timeline-player-card" className="full-player-card">
        {/* Top Header */}
        <div className="full-player-header">
          <div className="full-player-title-group">
            <div className="full-player-title">
              <Tv size={16} style={{ color: "var(--brand-crimson)", flexShrink: 0 }} />
              <strong>Цял видео плеър — Пълен преглед</strong>
              <span className="full-player-meta-pill">
                {planIncludesEngineIntro
                  ? `${segments.length} кадъра (вкл. 🔥 Двигател) • ${totalDuration.toFixed(1)}s`
                  : engineIntroCount > 0
                    ? `${regularShotCount} кадъра + интро двигател • ${totalDuration.toFixed(1)}s`
                    : `${segments.length} кадъра • ${totalDuration.toFixed(1)}s`}
              </span>
            </div>
            <span className="full-player-subtitle">
              Всички кадри, Slow-Mo / Fast-Mo, цветове, субтитри и глас на диктора в реално време
            </span>
          </div>

          <div className="full-player-header-actions">
            {effProEdit.stabilizationMode !== "off" && segments.length > 0 && (() => {
              const hasMissingStabSegs = segments.some((s) => !liveStabMap.has(s.idx));
              const fullyAnalyzed = !hasMissingStabSegs && liveStabMap.size > 0;
              return (
                <button
                  type="button"
                  id="btn-full-player-stabilizer-preview"
                  className={`btn btn-sm ${
                    liveStabMap.size > 0 && liveStabEnabled ? "btn-primary" : "btn-secondary"
                  }`}
                  disabled={stabAnalyzing}
                  onClick={() => {
                    if (hasMissingStabSegs) {
                      void handleAnalyzeLiveStabilizer();
                    } else {
                      setLiveStabEnabled((v) => !v);
                    }
                  }}
                  title={
                    liveStabMap.size === 0
                      ? "Анализирай кадрите и пусни Super Pro Стабилизатора в реално време"
                      : hasMissingStabSegs
                        ? "Доанализирай новите или променените кадри със Super Pro Стабилизатор"
                        : "Превключи Преди / След Super Pro Стабилизатор"
                  }
                >
                  {stabAnalyzing ? (
                    <>
                      <Loader2 size={13} className="spin" /> {stabAnalyzeText || "Анализирам..."}
                    </>
                  ) : liveStabMap.size === 0 ? (
                    "🏆 Тест Стабилизатор"
                  ) : !fullyAnalyzed ? (
                    `🏆 Анализирай нови (${liveStabMap.size}/${segments.length})`
                  ) : liveStabEnabled ? (
                    `🏆 Стабилизатор ВКЛ${activeStabTraj ? ` (-${activeStabTraj.telemetry.shakeReductionPct}%)` : ""}`
                  ) : (
                    "Оригинал (Преди)"
                  )}
                </button>
              );
            })()}
            {activeSeg && (onEditShotRow || onEditClip) && (
              <button
                type="button"
                id="btn-full-player-edit-active-shot"
                className="btn btn-secondary btn-sm"
                onClick={() => {
                  pauseFullPlayback();
                  onClose();
                  if (activeShotPlanRowIdx >= 0 && onEditShotRow) {
                    onEditShotRow(activeShotPlanRowIdx);
                  } else if (onEditClip) {
                    onEditClip(activeSeg.clipIndex);
                  }
                }}
                title="Отвори този кадър за фина настройка на секунди и скорост"
              >
                <Scissors size={13} />{" "}
                {activeSeg.isEngineIntroCover
                  ? planIncludesEngineIntro
                    ? "Редактирай кадър #1 (🔥 Двигател)"
                    : "Редактирай интро клипа"
                  : `Редактирай кадър #${activeDisplayNum ?? activeSeg.idx + 1}`}
              </button>
            )}
            {onUpdateProEdit && (
              <button
                type="button"
                className={`btn btn-sm ${dragLayoutMode ? "btn-primary" : "btn-secondary"}`}
                onClick={() => setDragLayoutMode((v) => !v)}
                title="Мести с пръст или мишка колата, писанията, цените и субтитрите"
              >
                ✋ {dragLayoutMode ? "Готово" : "Позиции"}
              </button>
            )}
            <button
              type="button"
              className={`btn btn-sm ${showSafeZoneGuide ? "btn-primary" : "btn-secondary"}`}
              onClick={() => setShowSafeZoneGuide((v) => !v)}
              title="Покажи TikTok / Reels бутони и безопасна зона"
            >
              📐 TikTok
            </button>
            <button
              type="button"
              id="btn-close-full-player"
              className="btn btn-ghost btn-sm"
              onClick={() => {
                pauseFullPlayback();
                onClose();
              }}
              aria-label="Затвори целия плеър"
            >
              <X size={16} />
            </button>
          </div>
        </div>

        {/* Main 9:16 Reels Viewport + Side/Bottom Controls */}
        <div className="full-player-body">
          <div className="full-player-stage-col">
            <div
              className="full-player-viewport"
              onClick={() => {
                if (dragLayoutMode || narrationLoadingRef.current || segments.length === 0) return;
                if (isPlaying) pauseFullPlayback();
                else void startFullPlayback();
              }}
            >
              {/* Blurred stage backdrop when car_stage / blur_bg framing is active */}
              {effCarStageMode && activeClip?.thumbDataUrl && !isOutroActive && (
                <img
                  src={activeClip.thumbDataUrl}
                  alt=""
                  aria-hidden="true"
                  className="live-stage-blur-bg"
                  style={{ filter: `blur(18px) brightness(0.52) ${cssGrade.filter}` }}
                />
              )}

              {/* Static Color-Grade Wrapper: keeps CSS filter off transforming <video> layers so GPU never re-rasterizes 4K filters during zoom/stabilization! */}
              <div
                className="full-player-grade-layer"
                style={{
                  filter: cssGrade.filter,
                  opacity: isOutroActive ? 0 : 1,
                  ...(effCarStageMode
                    ? {
                        inset: "auto",
                        position: "absolute",
                        left: `${((resolvedClipLayout.carStage.leftX / 1080) * 100).toFixed(2)}%`,
                        top: `${((resolvedClipLayout.carStage.topY / 1920) * 100).toFixed(2)}%`,
                        width: `${((resolvedClipLayout.carStage.width / 1080) * 100).toFixed(2)}%`,
                        height: `${((resolvedClipLayout.carStage.height / 1920) * 100).toFixed(2)}%`,
                        borderRadius:
                          normOverlayLayout.carVisibilityMode === "car_stage" &&
                          isVerticalSourceClip
                            ? 10
                            : 0,
                        overflow: "hidden",
                        boxShadow:
                          normOverlayLayout.carVisibilityMode === "car_stage" &&
                          isVerticalSourceClip
                            ? "0 8px 22px rgba(0,0,0,0.58)"
                            : undefined,
                        border:
                          normOverlayLayout.carVisibilityMode === "car_stage" &&
                          isVerticalSourceClip
                            ? "1px solid rgba(255,255,255,0.2)"
                            : undefined,
                      }
                    : normOverlayLayout.carScale > 1.005
                      ? { transform: `scale(${normOverlayLayout.carScale.toFixed(3)})` }
                      : {}),
                }}
              >
                {/* Instant clip thumbnail backdrop prevents any black frame while a cold 4K clip seeks */}
                {activeClip?.thumbDataUrl && (
                  <img
                    src={activeClip.thumbDataUrl}
                    alt=""
                    aria-hidden="true"
                    className="full-player-video"
                    style={{
                      zIndex: 0,
                      opacity: 1,
                      objectFit: videoFitMode,
                      objectPosition: videoObjectPos,
                    }}
                  />
                )}
                {/* Dual-Video Pool (max 2 hardware decoders for iOS Safari safety) */}
                <video
                  ref={videoARef}
                  className="full-player-video"
                  playsInline
                  preload="auto"
                  style={{
                    opacity: activeSlot === 0 ? 1 : 0,
                    zIndex: activeSlot === 0 ? 2 : 1,
                    objectFit: videoFitMode,
                    objectPosition: videoObjectPos,
                  }}
                />
                <video
                  ref={videoBRef}
                  className="full-player-video"
                  playsInline
                  preload="auto"
                  style={{
                    opacity: activeSlot === 1 ? 1 : 0,
                    zIndex: activeSlot === 1 ? 2 : 1,
                    objectFit: videoFitMode,
                    objectPosition: videoObjectPos,
                  }}
                />
                {/* 60 FPS Motion-Compensated Live Slow-Mo Overlay (active only on genuine Slow-Mo <= 0.78x) */}
                <canvas
                  ref={slowMoCanvasRef}
                  className="full-player-video"
                  aria-hidden="true"
                  style={{
                    opacity: 0,
                    visibility: "hidden",
                    zIndex: 3,
                    pointerEvents: "none",
                    objectFit: videoFitMode,
                    objectPosition: videoObjectPos,
                  }}
                />
              </div>

              {/* Cinema Vignette */}
              {!isOutroActive && cssGrade.vignetteOpacity > 0.02 && (
                <div
                  className="full-player-vignette"
                  style={{
                    background: `radial-gradient(circle at center, transparent 52%, rgba(0,0,0,${cssGrade.vignetteOpacity.toFixed(2)}) 100%)`,
                  }}
                />
              )}

              {/* IS AUTO Outro Card Preview */}
              {isOutroActive && (
                <div className="full-player-outro">
                  <span className="full-player-outro-brand">{IS_AUTO_DEALER.name}</span>
                  <h3 className="full-player-outro-title">{displayTitle}</h3>
                  {displayPrice && <div className="full-player-outro-price">{displayPrice}</div>}
                  <div className="full-player-outro-divider" />
                  <div className="full-player-outro-contact">{IS_AUTO_DEALER.phone}</div>
                  <div className="full-player-outro-addr">{IS_AUTO_DEALER.address}</div>
                </div>
              )}

              {/* Title / Brand / Zone HUD inside 9:16 frame (positioned 1:1 with resolvedClipLayout.titleAnchor) */}
              {!isOutroActive && activeSeg && (
                <div
                  className="full-player-hud-top"
                  style={{
                    top: `${((resolvedClipLayout.titleAnchor.topY / 1920) * 100).toFixed(2)}%`,
                    left: `${((resolvedClipLayout.titleAnchor.leftX / 1080) * 100).toFixed(2)}%`,
                    right: `${(((1080 - resolvedClipLayout.titleAnchor.rightX) / 1080) * 100).toFixed(2)}%`,
                    flexDirection: "column",
                    alignItems: "stretch",
                    gap: 4,
                  }}
                >
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 6 }}>
                    <div className="full-player-hud-left">
                      {brandingEnabled && (
                        <span className="full-player-brand-pill">IS AUTO</span>
                      )}
                      {brandingEnabled &&
                        !resolvedClipLayout.priceAnchor.separateFromTitle &&
                        (leasingQuote?.priceBadgeText || displayPrice) && (
                          <span className="live-stage-price-pill">
                            {leasingQuote?.priceBadgeText || displayPrice}
                          </span>
                        )}
                      {zoneIndicatorEnabled && (
                        <span className={`full-player-zone-pill ${activeZone}`}>
                          {activeZone === "interior" ? "🛋️" : "☀"}{" "}
                          {activeVision?.exactBadgeBg ||
                            formatShortZoneBadge(activeZone, activeSeg.shotTag)}
                        </span>
                      )}
                    </div>
                    <div className="full-player-hud-right">
                      <span className="full-player-shot-pill">
                        {activeSeg.isEngineIntroCover
                          ? planIncludesEngineIntro
                            ? `🔥 1/${segments.length}`
                            : "🔥 Интро"
                          : `${activeDisplayNum ?? activeSegIdx + 1}/${
                              planIncludesEngineIntro
                                ? segments.length
                                : engineIntroCount > 0
                                  ? regularShotCount
                                  : segments.length
                            }`}
                      </span>
                      {activeRamp && Math.abs(activeRamp.instantaneousVelocity - 1.0) >= 0.08 && (
                        <span
                          className={`full-player-speed-hud ${
                            activeRamp.instantaneousVelocity < 0.95 ? "slow" : "fast"
                          }`}
                        >
                          {formatSpeedLabelBg(activeRamp.instantaneousVelocity)}
                        </span>
                      )}
                    </div>
                  </div>
                  {brandingEnabled && displayTitle && (
                    <div className="live-stage-car-title">{displayTitle.slice(0, 44)}</div>
                  )}
                  {brandingEnabled &&
                    !resolvedClipLayout.priceAnchor.separateFromTitle &&
                    leasingQuote?.hasPrice && (
                      <div className="live-stage-leasing-bar">
                        <span>20%: {leasingQuote.downPaymentValueText}</span>
                        <strong>• {leasingQuote.monthlyValueText}</strong>
                      </div>
                    )}
                </div>
              )}

              {/* Separate Price & Leasing HUD when placed below/independently of Title */}
              {!isOutroActive &&
                brandingEnabled &&
                resolvedClipLayout.priceAnchor.separateFromTitle && (
                  <div
                    className="live-stage-bottom-hud"
                    style={{
                      zIndex: 6,
                      top: `${((resolvedClipLayout.priceAnchor.topY / 1920) * 100).toFixed(2)}%`,
                      bottom: "auto",
                      left: `${((resolvedClipLayout.priceAnchor.leftX / 1080) * 100).toFixed(2)}%`,
                      right: `${(((1080 - resolvedClipLayout.priceAnchor.rightX) / 1080) * 100).toFixed(2)}%`,
                    }}
                  >
                    <div className="live-stage-offer-row">
                      {(leasingQuote?.priceBadgeText || displayPrice) && (
                        <span className="live-stage-crimson-price">
                          {leasingQuote?.priceBadgeText || displayPrice}
                        </span>
                      )}
                      <span className="live-stage-contact-pill">
                        <strong>{IS_AUTO_DEALER.phone}</strong>
                        <span>{IS_AUTO_DEALER.address}</span>
                      </span>
                    </div>
                    {leasingQuote?.hasPrice && (
                      <div className="live-stage-leasing-bar">
                        <span>20%: {leasingQuote.downPaymentValueText}</span>
                        <strong>• {leasingQuote.monthlyValueText}</strong>
                      </div>
                    )}
                  </div>
                )}

              {/* Live Animated Reels Subtitles (positioned 1:1 with resolvedClipLayout.subtitleAnchor) */}
              {subtitlesEnabled && (activeSubtitleChunk || dragLayoutMode) && (
                <div
                  className="full-player-subtitles"
                  aria-live="polite"
                  style={{
                    top: `${((resolvedClipLayout.subtitleAnchor.anchorCenterY / 1920) * 100).toFixed(2)}%`,
                    bottom: "auto",
                    left: `${((resolvedClipLayout.subtitleAnchor.safeLeft / 1080) * 100).toFixed(2)}%`,
                    right: `${(((1080 - resolvedClipLayout.subtitleAnchor.safeRight) / 1080) * 100).toFixed(2)}%`,
                    transform: "translateY(-50%)",
                  }}
                >
                  {activeSubtitleChunk ? (
                    activeSubtitleChunk.words.map((w, wi) => (
                      <span
                        key={`${w}-${wi}`}
                        className={
                          wi === activeSubtitleChunk.activeWordIdx
                            ? "full-player-sub-word active"
                            : "full-player-sub-word"
                        }
                      >
                        {w}
                      </span>
                    ))
                  ) : (
                    <>
                      <span className="full-player-sub-word active">ПОЗИЦИЯ</span>
                      <span className="full-player-sub-word">НА</span>
                      <span className="full-player-sub-word">СУБТИТРИТЕ</span>
                    </>
                  )}
                </div>
              )}

              {/* Center Play / Loading Overlay */}
              {!isPlaying && !narrationLoading && !dragLayoutMode && (
                <button
                  type="button"
                  className="full-player-center-play"
                  onClick={(e) => {
                    e.stopPropagation();
                    void startFullPlayback();
                  }}
                  aria-label="Пусни цялото видео"
                >
                  <Play size={30} fill="currentColor" />
                </button>
              )}

              {narrationLoading && (
                <div className="full-player-loading-badge">
                  <Loader2 size={15} className="spin" /> Синтезирам гласа на диктора...
                </div>
              )}

              {(showSafeZoneGuide || dragLayoutMode) && <TikTokSafeZoneOverlay />}
              {onUpdateProEdit && (
                <StageOverlayDragLayer
                  active={dragLayoutMode && !isOutroActive}
                  handles={playerDragHandles}
                  carOffsetYPct={normOverlayLayout.carOffsetYPct}
                  onUpdateLayout={updateOverlayLayout}
                />
              )}
            </div>
          </div>

          {/* Right / Bottom Timeline, Controls & Clickable Shot Strip */}
          <div className="full-player-controls-col">
            {/* Active Shot Info Card */}
            <div className="full-player-now-playing">
              <div className="full-player-now-row">
                <span className="full-player-now-label">
                  {isOutroActive
                    ? "🏁 Финална визитка IS AUTO"
                    : activeSeg
                      ? activeSeg.isEngineIntroCover
                        ? planIncludesEngineIntro
                          ? `🔥 Кадър #1 • Звук двигател (${activeSeg.startSec.toFixed(1)}–${activeSeg.endSec.toFixed(1)}s)`
                          : `${activeSeg.shotLabelBg} (${activeSeg.startSec.toFixed(1)}–${activeSeg.endSec.toFixed(1)}s)`
                        : `🎬 Кадър #${activeDisplayNum ?? activeSeg.idx + 1} • ${activeSeg.shotLabelBg} (${activeSeg.startSec.toFixed(1)}–${activeSeg.endSec.toFixed(1)}s)`
                      : "Готов за преглед"}
                </span>
                <span className="full-player-clock">
                  {formatClock(currentTime)} / {formatClock(totalDuration)}
                </span>
              </div>
              {activeSeg?.narrationText ? (
                <p className="full-player-now-narration">„{activeSeg.narrationText}“</p>
              ) : activeSeg?.isEngineIntroCover ? (
                <p className="full-player-now-narration">
                  {planIncludesEngineIntro
                    ? "Звук от двигателя (Кадър #1) — дикторът и представянето започват веднага от Кадър #2."
                    : "Звук от двигателя (интро) — дикторът и Кадър #1 започват веднага след него."}
                </p>
              ) : null}
              {narrationError && <p className="full-player-err">{narrationError}</p>}
            </div>

            {/* Proportional Color-Coded Multi-Shot Timeline Scrubber */}
            <div className="full-player-scrubber-wrap">
              <div
                ref={scrubberRef}
                id="full-player-timeline-scrubber"
                className={`full-player-scrubber ${isScrubbing ? "dragging" : ""}`}
                onPointerDown={handleScrubDown}
                onPointerMove={handleScrubMove}
                onPointerUp={handleScrubUp}
                onPointerCancel={handleScrubUp}
                role="slider"
                aria-label="Времева линия на цялото видео"
                aria-valuemin={0}
                aria-valuemax={Math.round(totalDuration * 10) / 10}
                aria-valuenow={Math.round(currentTime * 10) / 10}
              >
                {segments.map((seg, i) => {
                  const leftPct = (seg.outStart / totalDuration) * 100;
                  const widthPct = Math.max(1.2, ((seg.outEnd - seg.outStart) / totalDuration) * 100);
                  const kind =
                    seg.audioRole === "car_sound" || seg.isEngineIntroCover
                      ? "engine"
                      : seg.zone === "interior"
                        ? "interior"
                        : "exterior";
                  const isActiveSeg = !isOutroActive && activeSeg?.idx === seg.idx;
                  const dispNum = segDisplayNumbers[i];
                  return (
                    <div
                      key={`${seg.idx}-${seg.clipId}`}
                      className={`full-player-seg-block ${kind} ${isActiveSeg ? "active" : ""}`}
                      style={{ left: `${leftPct}%`, width: `${widthPct}%` }}
                      title={
                        seg.isEngineIntroCover
                          ? planIncludesEngineIntro
                            ? `#1 🔥 Звук двигател (${seg.outStart.toFixed(1)}–${seg.outEnd.toFixed(1)}s • ${seg.speed}×)`
                            : `${seg.shotLabelBg} (${seg.outStart.toFixed(1)}–${seg.outEnd.toFixed(1)}s • ${seg.speed}×)`
                          : `#${dispNum ?? seg.idx + 1} ${seg.shotLabelBg} (${seg.outStart.toFixed(1)}–${seg.outEnd.toFixed(1)}s • ${seg.speed}×)`
                      }
                    >
                      <span>
                        {seg.isEngineIntroCover
                          ? planIncludesEngineIntro
                            ? "🔥1"
                            : "🔥"
                          : (dispNum ?? seg.idx + 1)}
                      </span>
                    </div>
                  );
                })}
                {outroEnabled && timeline.outroDurationSec > 0 && (
                  <div
                    className={`full-player-seg-block outro ${isOutroActive ? "active" : ""}`}
                    style={{
                      left: `${(timeline.bodyDurationSec / totalDuration) * 100}%`,
                      width: `${Math.max(2, (timeline.outroDurationSec / totalDuration) * 100)}%`,
                    }}
                    title="IS AUTO Визитка"
                  >
                    <span>END</span>
                  </div>
                )}
                <div
                  ref={playheadElRef}
                  className="full-player-playhead"
                  style={{ left: `${playheadPct}%` }}
                >
                  <span className="full-player-playhead-dot" />
                </div>
              </div>
            </div>

            {/* Primary Transport Row with Prev/Next Shot */}
            <div className="full-player-transport">
              <button
                type="button"
                id="btn-full-player-restart"
                className="btn btn-ghost btn-sm"
                onClick={() => seekFullTimeline(0, isPlaying)}
                title="Върни от началото (0:00)"
              >
                <RotateCcw size={14} />
              </button>

              <button
                type="button"
                id="btn-full-player-prev-shot"
                className="btn btn-secondary btn-sm"
                disabled={activeSegIdx <= 0}
                onClick={() => jumpToSegment(activeSegIdx - 1)}
                title="Предишен кадър (←)"
              >
                <SkipBack size={14} /> Предишен
              </button>

              <button
                type="button"
                id="btn-full-player-play-toggle"
                className="btn btn-primary btn-sm full-player-play-btn"
                disabled={narrationLoading || segments.length === 0}
                onClick={() => {
                  if (isPlaying) pauseFullPlayback();
                  else void startFullPlayback();
                }}
              >
                {narrationLoading ? (
                  <>
                    <Loader2 size={15} className="spin" /> Зареждам...
                  </>
                ) : isPlaying ? (
                  <>
                    <Pause size={15} /> Пауза
                  </>
                ) : (
                  <>
                    <Play size={15} fill="currentColor" /> Пусни цялото видео
                  </>
                )}
              </button>

              <button
                type="button"
                id="btn-full-player-next-shot"
                className="btn btn-secondary btn-sm"
                disabled={activeSegIdx >= totalShotCount - 1}
                onClick={() => jumpToSegment(activeSegIdx + 1)}
                title="Следващ кадър (→)"
              >
                Следващ <SkipForward size={14} />
              </button>
            </div>

            {/* Audio & Overlay Track Toggles */}
            <div className="full-player-audio-toggles">
              {hasNarrationOption && (
                <button
                  type="button"
                  className={`btn btn-sm ${narratorAudioOn ? "btn-secondary" : "btn-ghost"}`}
                  onClick={() => setNarratorAudioOn((v) => !v)}
                  title="Включи/изключи гласа на AI диктора"
                >
                  {narratorAudioOn ? <Mic size={13} /> : <MicOff size={13} />}
                  Диктор: {narratorAudioOn ? "ВКЛ" : "ИЗКЛ"}
                </button>
              )}

              {hasEngineOption && (
                <button
                  type="button"
                  className={`btn btn-sm ${engineAudioOn ? "btn-secondary" : "btn-ghost"}`}
                  onClick={() => setEngineAudioOn((v) => !v)}
                  title="Включи/изключи звука на двигателя"
                >
                  <Flame size={13} />
                  Двигател: {engineAudioOn ? "ВКЛ" : "ИЗКЛ"}
                </button>
              )}

              <button
                type="button"
                className={`btn btn-sm ${clipAudioOn ? "btn-secondary" : "btn-ghost"}`}
                onClick={() => setClipAudioOn((v) => !v)}
                title="Включи/изключи оригиналния звук на клиповете"
              >
                {clipAudioOn ? <Volume2 size={13} /> : <VolumeX size={13} />}
                Клип звук: {clipAudioOn ? "ВКЛ" : "ИЗКЛ"}
              </button>

              {hasNarrationOption && (
                <button
                  type="button"
                  className={`btn btn-sm ${showSubtitles ? "btn-secondary" : "btn-ghost"}`}
                  onClick={() => setShowSubtitles((v) => !v)}
                  title="Покажи/скрий субтитрите в прегледа"
                >
                  <Subtitles size={13} />
                  Субтитри: {showSubtitles ? "ВКЛ" : "ИЗКЛ"}
                </button>
              )}
            </div>

            {/* Scrollable Interactive Shot Cards Strip */}
            <div className="full-player-strip-wrap">
              <div className="full-player-strip-header">
                <span>
                  {engineIntroCount > 0
                    ? `Кадри във видеото (${regularShotCount} + интро двигател) — кликни за скок:`
                    : `Кадри във видеото (${segments.length}) — кликни за скок:`}
                </span>
                <div className="full-player-strip-arrows">
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    disabled={activeSegIdx <= 0}
                    onClick={() => jumpToSegment(activeSegIdx - 1)}
                    aria-label="Предишен кадър"
                  >
                    <ChevronLeft size={13} />
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    disabled={activeSegIdx >= totalShotCount - 1}
                    onClick={() => jumpToSegment(activeSegIdx + 1)}
                    aria-label="Следващ кадър"
                  >
                    <ChevronRight size={13} />
                  </button>
                </div>
              </div>

              <div className="full-player-shot-strip">
                {segments.map((seg, i) => {
                  const cl = clipById.get(seg.clipId);
                  const isActive = !isOutroActive && activeSegIdx === i;
                  const speedText =
                    seg.manualSpeedLocked || Math.abs(seg.speed - 1.0) >= 0.08
                      ? formatSpeedLabelBg(seg.speed)
                      : null;
                  const dispNum = segDisplayNumbers[i];
                  const tagText = seg.isEngineIntroCover
                    ? "🔥 Звук двигател (Интро)"
                    : seg.shotTag
                      ? PHOTO_SHOT_LABELS_BG[seg.shotTag]
                      : `Клип #${seg.clipIndex + 1}`;
                  return (
                    <button
                      key={`${seg.idx}-${seg.clipId}`}
                      ref={(el) => {
                        stripCardRefs.current[i] = el;
                      }}
                      type="button"
                      className={`full-player-shot-card ${isActive ? "active" : ""}`}
                      onClick={() => jumpToSegment(i)}
                      title={
                        seg.isEngineIntroCover
                          ? planIncludesEngineIntro
                            ? `Кадър #1 (${tagText}) • Във видеото: ${seg.outStart.toFixed(1)}–${seg.outEnd.toFixed(1)}s • От клипа: ${seg.startSec.toFixed(1)}–${seg.endSec.toFixed(1)}s`
                            : `Интро двигател (${tagText}) • Във видеото: ${seg.outStart.toFixed(1)}–${seg.outEnd.toFixed(1)}s • От клипа: ${seg.startSec.toFixed(1)}–${seg.endSec.toFixed(1)}s`
                          : `Кадър #${dispNum ?? i + 1} (${tagText}) • Във видеото: ${seg.outStart.toFixed(1)}–${seg.outEnd.toFixed(1)}s • От клипа: ${seg.startSec.toFixed(1)}–${seg.endSec.toFixed(1)}s`
                      }
                    >
                      <div className="full-player-shot-thumb-wrap">
                        {cl?.thumbDataUrl && (
                          <img src={cl.thumbDataUrl} alt="" className="full-player-shot-thumb" />
                        )}
                        <span className="full-player-shot-num">
                          {seg.isEngineIntroCover
                            ? planIncludesEngineIntro
                              ? "🔥 #1"
                              : "🔥 Интро"
                            : `#${dispNum ?? i + 1}`}
                        </span>
                        {speedText && (
                          <span
                            className={`full-player-shot-speed ${
                              seg.speed < 0.95 ? "slow" : seg.speed > 1.15 ? "fast" : "normal"
                            }`}
                          >
                            <Gauge size={9} /> {speedText.replace(" Slow-Mo", "").replace(" Fast-Mo", "")}
                          </span>
                        )}
                      </div>
                      <div className="full-player-shot-meta">
                        <span className="full-player-shot-tag">{tagText}</span>
                        <span className="full-player-shot-time">
                          {seg.outStart.toFixed(1)}–{seg.outEnd.toFixed(1)}s • клип {seg.startSec.toFixed(1)}–{seg.endSec.toFixed(1)}s
                        </span>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );

  return typeof document !== "undefined" ? createPortal(modalContent, document.body) : modalContent;
};
