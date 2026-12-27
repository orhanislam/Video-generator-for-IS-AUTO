import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeftRight,
  Car,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Copy,
  Download,
  Film,
  Gauge,
  Maximize2,
  Mic,
  Palette,
  Pause,
  Play,
  Plus,
  RotateCcw,
  Scissors,
  Sliders,
  Sparkles,
  Square,
  Trash2,
  Upload,
  Volume2,
  Wand2,
} from "lucide-react";
import type { PhotoShotTag } from "../../shared/types";
import {
  COLOR_GRADE_PRESETS,
  IS_AUTO_DEALER,
  buildPreviewCssGradeFilter,
  evaluateCinemaSpeedRamp,
  type CarSoundConfig,
  type CarSoundPresetId,
  type ColorGradeConfig,
  type ColorGradePresetId,
  type UnifiedRenderTimeline,
  type VoiceMixConfig,
} from "../../shared/clip-director-engine";
import {
  normalizeProEditConfig,
  PRO_TRANSITION_PACK_SPECS,
  TIKTOK_CAPTION_STYLE_SPECS,
  VIDEO_STABILIZATION_SPECS,
  type ProEditConfig,
  type ProTransitionPackId,
  type TikTokCaptionStyleId,
  type VideoStabilizationMode,
} from "../../shared/cinema-pro-fx";
import { calculateCarLeasingQuote } from "../../shared/leasing-calculator";
import { formatShortZoneBadge, PHOTO_SHOT_LABELS_BG } from "../../shared/photo-shot-tags";
import type { ShotPlanRow } from "../../shared/shot-plan";
import {
  DEFAULT_CLIP_OVERLAY_LAYOUT,
  normalizeVideoOverlayLayout,
  resolveClipDirectorOverlayLayout,
  type VideoOverlayLayoutConfig,
} from "../../shared/video-overlay-layout";
import type { ClientCarListing } from "../api";
import type { LoadedDirectorClip } from "../clip-analyzer";
import type { ClipUploadQueueSnapshot } from "../background-clip-upload-queue";
import { downloadMediaSafely } from "../video-download";
import {
  CapCutCenterTimeline,
  CapCutEditorShell,
  TikTokSafeZoneOverlay,
  useCompositionGridGuide,
  useTikTokSafeZoneGuide,
  type CapCutToolItem,
  type TimelineSnapGuideState,
} from "./CapCutEditorShell";
import {
  ProFilmstripLayer,
  ProTransitionDiamond,
  ProWaveformCanvas,
  type ProMinimapSegment,
  type ProTimelineTrackDef,
} from "./ProTimelineWidgets";
import {
  ProAudioMixerPanel,
  ProBeforeAfterHandle,
  ProBrandPresetsPanel,
  ProColorGradingLab,
  ProCompositionGridOverlay,
  ProCoverPickerCard,
  ProPreExportChecklist,
} from "./ProEditorPanels";
import {
  applyPresetToClipColorGrade,
  applyPresetToProEdit,
  evaluateClipPreExportChecks,
  type ProBrandStylePreset,
} from "../../shared/pro-editor-presets";
import { captureProCoverFrame } from "../pro-cover-generator";
import {
  computeClipSplitSourceTime,
  extractWaveformPeaksFromAudioBuffer,
  findMagneticSnapTarget,
  synthesizeTextCadencePeaks,
  type TimelineSnapCandidate,
} from "../../shared/pro-timeline-utils";
import {
  OverlayLayoutControls,
  StageOverlayDragLayer,
  type StageDragHandleItem,
} from "./OverlayLayoutControls";

const PRESET_LIST: ColorGradePresetId[] = [
  "natural_vivid_clear",
  "luxury_auto_cinema",
  "teal_orange_commercial",
  "dark_matte_stealth",
  "clean_showroom_daylight",
  "golden_sunset_warm",
  "natural_auto_fix",
  "none",
];

const ENGINE_PRESETS: Array<{ id: CarSoundPresetId; label: string }> = [
  { id: "iphone_16_pro_crystal", label: "iPhone 16 Pro Кристал" },
  { id: "clean_studio", label: "Чист Студиен" },
  { id: "amg_deep_bass", label: "AMG / V8 Бас" },
  { id: "sport_crackle", label: "Спорт / Crackle" },
  { id: "raw_denoised", label: "Натурален" },
];

const QUICK_SPEEDS: Array<{ label: string; value: number | undefined }> = [
  { label: "Авто", value: undefined },
  { label: "0.5×", value: 0.5 },
  { label: "0.75×", value: 0.75 },
  { label: "1.0×", value: 1.0 },
  { label: "1.25×", value: 1.25 },
  { label: "1.5×", value: 1.5 },
];

const QUICK_SHOT_TAGS: Array<{ tag: PhotoShotTag; label: string }> = (
  Object.entries(PHOTO_SHOT_LABELS_BG) as Array<[PhotoShotTag, string]>
).map(([tag, label]) => ({ tag, label }));

export interface ClipCapCutRenderResultSummary {
  jobId?: string;
  url: string;
  blob?: Blob;
  coverUrl?: string;
  ext: "mp4" | "webm";
  durationSec: number;
  clipsRenderedCount: number;
  fps?: number;
  sizeMb: number | string;
}

export interface ClipCapCutStudioProps {
  selectedCar: ClientCarListing | null;
  inventory: ClientCarListing[];
  customTitle: string;
  customPriceEur: number;
  clips: LoadedDirectorClip[];
  timeline: UnifiedRenderTimeline;
  shotPlan: ShotPlanRow[] | null;
  isShotPlanActive: boolean;
  colorGrade: ColorGradeConfig;
  voiceConfig: VoiceMixConfig;
  voiceoverText: string;
  voiceAuditionState: "idle" | "synthesizing" | "playing";
  generatingAiScript: boolean;
  carSoundConfig: CarSoundConfig;
  carSoundRawBuffer: AudioBuffer | null;
  carSoundLoading: boolean;
  carSoundNotice: string;
  auditionState: "idle" | "raw" | "fx" | "processing" | "startup" | "rev";
  proEdit: ProEditConfig;
  speedRampsEnabled: boolean;
  brandingEnabled: boolean;
  zoneIndicatorEnabled: boolean;
  subtitlesEnabled: boolean;
  outroEnabled: boolean;
  targetFps: 30 | 60;
  smartTrimBusy: boolean;
  matchingCar: boolean;
  uploadQueueSnap: ClipUploadQueueSnapshot;
  rendering: boolean;
  renderPct: number;
  renderStage: string;
  renderError: string;
  isServerDetachedRender: boolean;
  pipSupported: boolean;
  pipActive: boolean;
  renderResult: ClipCapCutRenderResultSummary | null;
  socialCaption: string;
  hashtags: string[];
  copiedCaption: boolean;
  readyDownloadsCount: number;
  embeddedInInventory?: boolean;
  onCollapseInline?: () => void;
  onSwitchToClassic: () => void;
  onSelectCar: (car: ClientCarListing | null) => void;
  onSetCustomTitle: (val: string) => void;
  onSetCustomPriceEur: (val: number) => void;
  onAutoIdentifyCar: () => void;
  onPickClips: () => void;
  onPickCarSound: () => void;
  onSmartAutoTrimAll: () => void;
  onSortExteriorToInterior: () => void;
  onClearAllClips: () => void;
  onToggleClipInclude: (clip: LoadedDirectorClip) => void;
  onToggleClipZone: (clip: LoadedDirectorClip) => void;
  onChangeClipShotTag: (clip: LoadedDirectorClip, nextTag: PhotoShotTag) => void;
  onMoveClip: (idx: number, dir: -1 | 1) => void;
  onReorderClip?: (fromIdx: number, toIdx: number) => void;
  onTrimClip?: (
    clipIdx: number,
    nextStartSec: number,
    nextEndSec: number,
    opts?: { recordUndo?: boolean },
  ) => void;
  onSplitClipAtTime?: (clipIdx: number, splitSrcSec: number) => void;
  onDuplicateClip?: (clipIdx: number) => void;
  onUpdateClipGradeOverride?: (
    clipIdx: number,
    override: LoadedDirectorClip["customGradeOverride"],
  ) => void;
  onApplyClipGradeToAll?: (clipIdx: number) => void;
  onUpdateClipManualCrop?: (
    clipIdx: number,
    cropX: number | undefined,
    cropY: number | undefined,
  ) => void;
  canUndo?: boolean;
  canRedo?: boolean;
  onUndo?: () => void;
  onRedo?: () => void;
  onRemoveClip: (clipIndex: number) => void;
  onChangeClipSpeed: (clipIndex: number, speed: number | undefined) => void;
  onOpenClipTrim: (clipIndex: number) => void;
  onUseClipAsCarSound: (clip: LoadedDirectorClip) => void;
  onOpenFullPlayer: () => void;
  onBuildShotPlan: () => void;
  onAlignTextToClips: () => void;
  onOpenShotTrimModal: (rowIndex: number) => void;
  onSetVoiceConfig: React.Dispatch<React.SetStateAction<VoiceMixConfig>>;
  onEditVoiceover: (text: string) => void;
  onGenerateAiScript: () => void;
  onAuditionVoice: () => void;
  onSetCarSoundConfig: React.Dispatch<React.SetStateAction<CarSoundConfig>>;
  onAuditionCarSound: (mode: "raw" | "fx") => void;
  onSetColorGrade: React.Dispatch<React.SetStateAction<ColorGradeConfig>>;
  onSetProEdit: React.Dispatch<React.SetStateAction<ProEditConfig>>;
  onSetSpeedRampsEnabled: (v: boolean) => void;
  onSetBrandingEnabled: (v: boolean) => void;
  onSetZoneIndicatorEnabled: (v: boolean) => void;
  onSetSubtitlesEnabled: (v: boolean) => void;
  onSetOutroEnabled: (v: boolean) => void;
  onSetTargetFps: (fps: 30 | 60) => void;
  onToggleUploadPip: () => void;
  onCancelUpload: () => void;
  onStartRender: () => void;
  onCancelRender: () => void;
  onToggleBackgroundPip: () => void;
  onResetStudio: () => void;
  onClearAllDownloads: () => void;
  onDeleteRenderedVideo: () => void;
  onCopyCaption: () => void;
}

type ClipSheetId =
  | "clip_edit"
  | "clips"
  | "voice"
  | "mixer"
  | "engine"
  | "style"
  | "car"
  | "export"
  | null;

export const ClipCapCutStudio: React.FC<ClipCapCutStudioProps> = (props) => {
  const {
    selectedCar,
    inventory,
    customTitle,
    customPriceEur,
    clips,
    timeline,
    shotPlan,
    isShotPlanActive,
    colorGrade,
    voiceConfig,
    voiceoverText,
    voiceAuditionState,
    generatingAiScript,
    carSoundConfig,
    carSoundRawBuffer,
    carSoundLoading,
    carSoundNotice,
    auditionState,
    proEdit,
    speedRampsEnabled,
    brandingEnabled,
    zoneIndicatorEnabled,
    subtitlesEnabled,
    outroEnabled,
    targetFps,
    smartTrimBusy,
    matchingCar,
    uploadQueueSnap,
    rendering,
    renderPct,
    renderStage,
    renderError,
    isServerDetachedRender,
    pipSupported,
    pipActive,
    renderResult,
    socialCaption,
    hashtags,
    copiedCaption,
    readyDownloadsCount,
  } = props;

  const [activeSheet, setActiveSheet] = useState<ClipSheetId>(null);
  const [playheadSec, setPlayheadSec] = useState<number>(0);
  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const [selectedSegIdx, setSelectedSegIdx] = useState<number | null>(null);
  const [carSearch, setCarSearch] = useState<string>("");
  const [showRenderedMonitor, setShowRenderedMonitor] = useState<boolean>(false);
  const [showSafeZoneGuide, setShowSafeZoneGuide] = useTikTokSafeZoneGuide();
  const [showGridGuide, setShowGridGuide] = useCompositionGridGuide();
  const [compareBeforeAfter, setCompareBeforeAfter] = useState<boolean>(false);
  const [compareSplitPct, setCompareSplitPct] = useState<number>(50);
  const [capturedCover, setCapturedCover] = useState<{
    dataUrl: string;
    blob: Blob;
    filename: string;
  } | null>(null);
  const [capturingCover, setCapturingCover] = useState<boolean>(false);
  const [playbackRate, setPlaybackRate] = useState<number>(1);
  const [videoTrackLocked, setVideoTrackLocked] = useState<boolean>(false);
  const [voiceTrackMuted, setVoiceTrackMuted] = useState<boolean>(false);
  const [clipTrimDrag, setClipTrimDrag] = useState<{
    segIdx: number;
    edge: "left" | "right";
    durSec: number;
    deltaSec: number;
  } | null>(null);
  const [clipReorderDrag, setClipReorderDrag] = useState<{
    fromArrIdx: number;
    targetInsertIdx: number;
  } | null>(null);

  const stageVideoRef = useRef<HTMLVideoElement | null>(null);
  const renderedVideoRef = useRef<HTMLVideoElement | null>(null);
  const activeClipUrlRef = useRef<{ clipId: string; url: string } | null>(null);
  const activeTimelineDragCleanupRef = useRef<(() => void) | null>(null);
  const playheadRef = useRef<number>(0);
  const isPlayingRef = useRef<boolean>(false);
  const playbackRateRef = useRef<number>(1);
  playheadRef.current = playheadSec;
  isPlayingRef.current = isPlaying;
  playbackRateRef.current = playbackRate;
  const [activeClipVideoUrl, setActiveClipVideoUrl] = useState<string>("");

  useEffect(() => {
    return () => {
      activeTimelineDragCleanupRef.current?.();
    };
  }, []);

  const includedClipsCount = useMemo(() => clips.filter((c) => c.included).length, [clips]);
  const totalDurSec = Math.max(0.5, timeline.totalDurationSec || 0.5);
  const bodyDurSec = Math.max(0.2, timeline.bodyDurationSec || totalDurSec);
  const isOutroAtPlayhead = Boolean(
    outroEnabled &&
      timeline.outroDurationSec > 0.05 &&
      timeline.segments.length > 0 &&
      playheadSec >= bodyDurSec - 0.02,
  );

  useEffect(() => {
    if (!renderResult) setShowRenderedMonitor(false);
  }, [renderResult]);

  useEffect(() => {
    if (playheadSec > totalDurSec) {
      playheadRef.current = 0;
      setPlayheadSec(0);
    }
  }, [totalDurSec, playheadSec]);

  // Active segment under the center white playhead
  const activeSegIndex = useMemo(() => {
    if (timeline.segments.length === 0) return -1;
    if (isOutroAtPlayhead) return timeline.segments.length - 1;
    const found = timeline.segments.findIndex(
      (s, i) =>
        playheadSec >= s.outStart &&
        (playheadSec < s.outEnd || i === timeline.segments.length - 1),
    );
    return found >= 0 ? found : 0;
  }, [timeline.segments, playheadSec, isOutroAtPlayhead]);

  const activeSeg = activeSegIndex >= 0 ? timeline.segments[activeSegIndex] : null;
  const activeClip = useMemo(
    () => (activeSeg ? clips.find((c) => c.clipIndex === activeSeg.clipIndex) || null : clips[0] || null),
    [activeSeg, clips],
  );

  const selectedSeg =
    selectedSegIdx !== null && timeline.segments[selectedSegIdx]
      ? timeline.segments[selectedSegIdx]
      : null;
  const selectedClip = useMemo(
    () => (selectedSeg ? clips.find((c) => c.clipIndex === selectedSeg.clipIndex) || null : null),
    [selectedSeg, clips],
  );
  const selectedClipArrayPos = useMemo(
    () => (selectedClip ? clips.findIndex((c) => c.clipId === selectedClip.clipId) : -1),
    [clips, selectedClip],
  );

  // Hydrate ONLY the single currently visible clip into a lightweight objectUrl (iOS Safari safe!)
  useEffect(() => {
    const clipId = activeClip?.clipId || "";
    const file = activeClip?.file || null;
    if (!clipId || !file || showRenderedMonitor) {
      if (activeClipUrlRef.current) {
        URL.revokeObjectURL(activeClipUrlRef.current.url);
        activeClipUrlRef.current = null;
        setActiveClipVideoUrl("");
      }
      return;
    }
    if (activeClipUrlRef.current?.clipId === clipId) return;
    if (activeClipUrlRef.current) {
      URL.revokeObjectURL(activeClipUrlRef.current.url);
    }
    const url = URL.createObjectURL(file);
    activeClipUrlRef.current = { clipId, url };
    setActiveClipVideoUrl(url);
  }, [activeClip?.clipId, activeClip?.file, showRenderedMonitor]);

  useEffect(() => {
    return () => {
      if (activeClipUrlRef.current) {
        URL.revokeObjectURL(activeClipUrlRef.current.url);
        activeClipUrlRef.current = null;
      }
    };
  }, []);

  const syncStageVideoToTime = useCallback(
    (forceSeek = false) => {
      const vid = stageVideoRef.current;
      if (!vid || !activeSeg || !activeClipVideoUrl || showRenderedMonitor || isOutroAtPlayhead) return;
      const localElapsed = Math.max(0, playheadRef.current - activeSeg.outStart);
      const ramp = speedRampsEnabled
        ? evaluateCinemaSpeedRamp(activeSeg, localElapsed)
        : {
            srcT: Math.max(
              activeSeg.startSec,
              Math.min(activeSeg.endSec, activeSeg.startSec + localElapsed * Math.max(0.25, activeSeg.speed || 1)),
            ),
            instantaneousVelocity: Math.max(0.25, activeSeg.speed || 1),
          };
      const targetSrcSec = Math.max(activeSeg.startSec, Math.min(activeSeg.endSec, ramp.srcT));
      if (vid.readyState >= 1) {
        const drift = Math.abs(vid.currentTime - targetSrcSec);
        if (forceSeek || drift > (isPlayingRef.current ? 0.28 : 0.05)) {
          try {
            vid.currentTime = targetSrcSec;
          } catch {}
        }
        try {
          vid.playbackRate = Math.max(
            0.25,
            Math.min(4.0, ramp.instantaneousVelocity * playbackRateRef.current),
          );
        } catch {}
      }
      vid.muted = voiceTrackMuted || !activeSeg.hasHumanSpeech;
      if (isPlayingRef.current && vid.paused) {
        void vid.play().catch(() => {});
      }
    },
    [
      activeSeg,
      activeClipVideoUrl,
      showRenderedMonitor,
      isOutroAtPlayhead,
      speedRampsEnabled,
      playbackRate,
      voiceTrackMuted,
    ],
  );

  // Seek lightweight preview <video> to match playhead within active segment
  useEffect(() => {
    syncStageVideoToTime(false);
  }, [playheadSec, syncStageVideoToTime]);

  // Live pixel-for-pixel ungraded Before/After canvas (draws active <video> frame with filter:none — 0 extra decoders!)
  const beforeAfterCanvasRef = useRef<HTMLCanvasElement | null>(null);
  useEffect(() => {
    if (!compareBeforeAfter || showRenderedMonitor || isOutroAtPlayhead) return;
    let rafId = 0;
    const paint = () => {
      const canvas = beforeAfterCanvasRef.current;
      const vid = stageVideoRef.current;
      if (canvas && vid && vid.videoWidth > 0 && vid.videoHeight > 0) {
        const targetW = 360;
        const targetH = 640;
        if (canvas.width !== targetW || canvas.height !== targetH) {
          canvas.width = targetW;
          canvas.height = targetH;
        }
        const ctx = canvas.getContext("2d");
        if (ctx) {
          ctx.clearRect(0, 0, targetW, targetH);
          const vAspect = vid.videoWidth / vid.videoHeight;
          const cAspect = targetW / targetH;
          const cx = Math.max(0.08, Math.min(0.92, activeSeg?.cropXRatio ?? 0.5));
          const cy = Math.max(0.12, Math.min(0.88, activeSeg?.cropYRatio ?? 0.52));
          let sx = 0;
          let sy = 0;
          let sw = vid.videoWidth;
          let sh = vid.videoHeight;
          if (vAspect > cAspect) {
            sw = vid.videoHeight * cAspect;
            sx = Math.max(0, Math.min(vid.videoWidth - sw, cx * vid.videoWidth - sw / 2));
          } else {
            sh = vid.videoWidth / cAspect;
            sy = Math.max(0, Math.min(vid.videoHeight - sh, cy * vid.videoHeight - sh / 2));
          }
          try {
            ctx.drawImage(vid, sx, sy, sw, sh, 0, 0, targetW, targetH);
          } catch {}
        }
      }
      if (isPlayingRef.current) {
        rafId = window.requestAnimationFrame(paint);
      }
    };
    paint();
    const vid = stageVideoRef.current;
    const onSeeked = () => paint();
    vid?.addEventListener("seeked", onSeeked);
    vid?.addEventListener("loadeddata", onSeeked);
    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
      vid?.removeEventListener("seeked", onSeeked);
      vid?.removeEventListener("loadeddata", onSeeked);
    };
  }, [compareBeforeAfter, showRenderedMonitor, isOutroAtPlayhead, playheadSec, isPlaying, activeSeg, activeClipVideoUrl]);

  // Smooth rAF playback across all timeline segments (auto-resuming across clip transitions!)
  useEffect(() => {
    const vid = stageVideoRef.current;
    if (!isPlaying || timeline.segments.length === 0 || showRenderedMonitor) {
      try {
        vid?.pause();
      } catch {}
      return;
    }
    if (vid && isOutroAtPlayhead) {
      try {
        vid.pause();
      } catch {}
    } else if (vid && activeClipVideoUrl) {
      vid.muted = voiceTrackMuted || !activeSeg?.hasHumanSpeech;
      void vid.play().catch(() => {});
    }
    let rafId = 0;
    let lastTs = performance.now();
    let lastCommitTs = lastTs;
    let currentOutEnd = activeSeg?.outEnd ?? totalDurSec;
    const tick = (now: number) => {
      // Auto-pause if studio tab was hidden with display:none
      if (vid && vid.getClientRects().length === 0 && !isOutroAtPlayhead) {
        setIsPlaying(false);
        return;
      }
      const dt = Math.min(0.08, Math.max(0, (now - lastTs) / 1000)) * playbackRateRef.current;
      lastTs = now;
      const next = playheadRef.current + dt;
      if (next >= totalDurSec) {
        playheadRef.current = totalDurSec;
        setPlayheadSec(totalDurSec);
        setIsPlaying(false);
        return;
      }
      playheadRef.current = next;
      const crossedBoundary = next >= currentOutEnd;
      if (crossedBoundary || now - lastCommitTs >= 40) {
        lastCommitTs = now;
        setPlayheadSec(next);
        if (crossedBoundary) {
          const nextSeg = timeline.segments.find((s) => next >= s.outStart && next < s.outEnd);
          currentOutEnd = nextSeg ? nextSeg.outEnd : totalDurSec;
        }
      }
      rafId = window.requestAnimationFrame(tick);
    };
    rafId = window.requestAnimationFrame(tick);
    return () => {
      window.cancelAnimationFrame(rafId);
      try {
        stageVideoRef.current?.pause();
      } catch {}
    };
  }, [
    isPlaying,
    timeline.segments,
    totalDurSec,
    showRenderedMonitor,
    activeClipVideoUrl,
    activeSegIndex,
    activeSeg?.hasHumanSpeech,
    isOutroAtPlayhead,
  ]);

  // Synchronized 4-word karaoke subtitle chunk for live stage preview (matches exported 9:16 MP4)
  const liveSubtitleChunk = useMemo((): { words: string[]; activeIdx: number } | null => {
    if (!subtitlesEnabled || isOutroAtPlayhead || activeSeg?.isEngineIntroCover) return null;
    if (voiceConfig.mode === "human_only") return null;

    // 1. Prefer segment-locked narrationText when shot plan / timeline locked text per shot
    if (activeSeg?.narrationText && activeSeg.narrationText.trim()) {
      const segWords = activeSeg.narrationText.trim().split(/\s+/).filter(Boolean);
      if (segWords.length === 0) return null;
      const segDur = Math.max(0.2, activeSeg.outEnd - activeSeg.outStart);
      const frac = Math.max(0, Math.min(0.999, (playheadSec - activeSeg.outStart) / segDur));
      const wordPos = Math.min(segWords.length - 1, Math.floor(frac * segWords.length));
      const chunkStart = Math.floor(wordPos / 4) * 4;
      return {
        words: segWords.slice(chunkStart, chunkStart + 4),
        activeIdx: wordPos - chunkStart,
      };
    }

    // 2. Fallback to proportional words across [narratorStartSec, bodyDurationSec]
    const fullText = voiceoverText.trim();
    if (!fullText || timeline.narratorStartSec === null) return null;
    const startAt = Math.max(0, timeline.narratorStartSec);
    if (playheadSec < startAt - 0.05 || playheadSec > bodyDurSec + 0.05) return null;
    const allWords = fullText.split(/\s+/).filter(Boolean);
    if (allWords.length === 0) return null;
    const span = Math.max(0.5, bodyDurSec - startAt);
    const frac = Math.max(0, Math.min(0.999, (playheadSec - startAt) / span));
    const wordPos = Math.min(allWords.length - 1, Math.floor(frac * allWords.length));
    const chunkStart = Math.floor(wordPos / 4) * 4;
    return {
      words: allWords.slice(chunkStart, chunkStart + 4),
      activeIdx: wordPos - chunkStart,
    };
  }, [
    subtitlesEnabled,
    isOutroAtPlayhead,
    activeSeg,
    voiceConfig.mode,
    voiceoverText,
    timeline.narratorStartSec,
    bodyDurSec,
    playheadSec,
  ]);

  const handleTogglePlay = () => {
    if (timeline.segments.length === 0) return;
    if (!isPlaying && playheadSec >= totalDurSec - 0.12) {
      playheadRef.current = 0;
      setPlayheadSec(0);
    }
    setIsPlaying((v) => !v);
  };

  const cssGrade = useMemo(
    () =>
      buildPreviewCssGradeFilter(
        colorGrade,
        activeClip ?? null,
        activeClip?.zone || "exterior",
        activeClip?.shotTag,
      ),
    [colorGrade, activeClip],
  );

  const leasingQuote = useMemo(() => {
    if (selectedCar) return calculateCarLeasingQuote(selectedCar);
    if (customPriceEur > 0) {
      return calculateCarLeasingQuote({
        id: "custom",
        title: customTitle,
        priceEur: customPriceEur,
        priceText: `${customPriceEur.toLocaleString("bg-BG")} €`,
        description: "",
      } as any);
    }
    return null;
  }, [selectedCar, customPriceEur, customTitle]);

  const filteredCars = useMemo(() => {
    const q = carSearch.trim().toLowerCase();
    if (!q) return inventory.slice(0, 50);
    return inventory
      .filter((c) => `${c.title} ${c.priceText || ""} ${c.specs.year || ""}`.toLowerCase().includes(q))
      .slice(0, 50);
  }, [inventory, carSearch]);

  const handleCaptureClipCover = async () => {
    if (capturingCover) return;
    setCapturingCover(true);
    try {
      const res = await captureProCoverFrame({
        mediaEl: stageVideoRef.current || renderedVideoRef.current,
        cssFilter: showRenderedMonitor && renderResult ? undefined : cssGrade.filter,
        carTitle: customTitle || selectedCar?.title || IS_AUTO_DEALER.name,
        priceText: leasingQuote?.priceBadgeText || selectedCar?.priceText || undefined,
        leasingLine: leasingQuote?.hasPrice
          ? `20%: ${leasingQuote.downPaymentValueText} • ${leasingQuote.monthlyValueText}`
          : undefined,
        zoneLabel: activeClip
          ? formatShortZoneBadge(activeClip.zone || "exterior", activeClip.shotTag, activeClip.exactBadgeBg)
          : undefined,
        cropXRatio: showRenderedMonitor && renderResult ? 0.5 : (activeSeg?.cropXRatio ?? 0.5),
        cropYRatio: showRenderedMonitor && renderResult ? 0.5 : (activeSeg?.cropYRatio ?? 0.52),
        aspect: "9:16",
      });
      if (res) setCapturedCover(res);
    } finally {
      setCapturingCover(false);
    }
  };

  const handleApplyBrandPreset = (preset: ProBrandStylePreset) => {
    props.onSetColorGrade((cur) => applyPresetToClipColorGrade(cur, preset));
    props.onSetProEdit((cur) => applyPresetToProEdit(cur, preset));
    if (typeof preset.speedRampsEnabled === "boolean") {
      props.onSetSpeedRampsEnabled(preset.speedRampsEnabled);
    }
  };

  // Primary Bottom Bar (CapCut Pro 7-icon strip with Audio Mixer)
  const primaryTools: CapCutToolItem[] = [
    {
      id: "clips",
      label: "Клипове",
      icon: <Film size={19} />,
      badge: clips.length || null,
      accent: clips.length === 0 ? "primary" : "default",
    },
    {
      id: "voice",
      label: "Глас",
      icon: <Mic size={19} />,
    },
    {
      id: "mixer",
      label: "Миксер",
      icon: <Volume2 size={19} />,
    },
    {
      id: "engine",
      label: "Двигател",
      icon: <Gauge size={19} />,
      accent: carSoundRawBuffer && carSoundConfig.enabled ? "amber" : "default",
    },
    {
      id: "style",
      label: "Цвят & FX",
      icon: <Palette size={19} />,
    },
    {
      id: "car",
      label: "Кола",
      icon: <Car size={19} />,
    },
    {
      id: "export",
      label: "Експорт",
      icon: <Download size={19} />,
      accent: renderResult ? "emerald" : "primary",
    },
  ];

  // Contextual Bar when user taps a specific video clip on the timeline
  const contextualTools: CapCutToolItem[] | null = selectedClip
    ? [
        {
          id: "ctx_trim",
          label: "Изрежи",
          icon: <Scissors size={19} />,
          accent: "primary",
          disabled: videoTrackLocked,
          onClick: () => {
            if (!videoTrackLocked) props.onOpenClipTrim(selectedClip.clipIndex);
          },
        },
        {
          id: "ctx_edit",
          label: "Инспектор",
          icon: <Sliders size={19} />,
          onClick: () => setActiveSheet("clip_edit"),
        },
        ...(props.onDuplicateClip
          ? [
              {
                id: "ctx_dup",
                label: "Дублирай",
                icon: <Copy size={19} />,
                disabled: videoTrackLocked,
                onClick: () => {
                  if (!videoTrackLocked) props.onDuplicateClip?.(selectedClip.clipIndex);
                },
              },
            ]
          : []),
        {
          id: "ctx_zone",
          label: selectedClip.zone === "interior" ? "Интериор" : "Екстериор",
          icon: <ArrowLeftRight size={19} />,
          disabled: videoTrackLocked,
          onClick: () => {
            if (!videoTrackLocked) props.onToggleClipZone(selectedClip);
          },
        },
        {
          id: "ctx_left",
          label: "Наляво",
          icon: <ChevronLeft size={19} />,
          disabled: videoTrackLocked || selectedClipArrayPos <= 0,
          onClick: () => {
            if (!videoTrackLocked && selectedClipArrayPos > 0) {
              props.onMoveClip(selectedClipArrayPos, -1);
            }
          },
        },
        {
          id: "ctx_right",
          label: "Надясно",
          icon: <ChevronRight size={19} />,
          disabled:
            videoTrackLocked ||
            selectedClipArrayPos < 0 ||
            selectedClipArrayPos >= clips.length - 1,
          onClick: () => {
            if (
              !videoTrackLocked &&
              selectedClipArrayPos >= 0 &&
              selectedClipArrayPos < clips.length - 1
            ) {
              props.onMoveClip(selectedClipArrayPos, 1);
            }
          },
        },
        {
          id: "ctx_del",
          label: "Изтрий",
          icon: <Trash2 size={19} />,
          accent: "danger",
          disabled: videoTrackLocked,
          onClick: () => {
            if (!videoTrackLocked) {
              props.onRemoveClip(selectedClip.clipIndex);
              setSelectedSegIdx(null);
            }
          },
        },
      ]
    : null;

  const sheetTitleMap: Record<Exclude<ClipSheetId, null>, string> = {
    clip_edit: selectedClip ? `Клип #${selectedClip.clipIndex + 1} — Pro Инспектор` : "Настройки на клипа",
    clips: `Видео клипове (${includedClipsCount}/${clips.length})`,
    voice: "БГ Диктор & Текст",
    mixer: "Pro Аудио Миксер (Глас & Двигател)",
    engine: "Звук на двигателя FX",
    style: "Цветове (Pro Lab), Шаблони & FX",
    car: `Кола от IS AUTO (${inventory.length})`,
    export: "Експорт 1080×1920 MP4 & Корица",
  };

  // Status banner
  const statusBanner = rendering ? (
    <>
      <span style={{ color: "#38bdf8", fontWeight: 700 }}>
        {renderStage || `Рендиране (${renderPct}%)...`}
      </span>
      <div style={{ display: "flex", gap: 6 }}>
        {!isServerDetachedRender && pipSupported && (
          <button
            type="button"
            className="cc-pill-btn"
            style={{ padding: "4px 8px", fontSize: 11 }}
            onClick={props.onToggleBackgroundPip}
          >
            📺 {pipActive ? "PiP ON" : "PiP"}
          </button>
        )}
        <button
          type="button"
          className="cc-pill-btn"
          style={{ padding: "4px 8px", fontSize: 11, color: "#fecaca", borderColor: "rgba(239,68,68,0.45)" }}
          onClick={props.onCancelRender}
        >
          <Square size={11} /> Спри
        </button>
      </div>
    </>
  ) : uploadQueueSnap.active ? (
    <>
      <span style={{ color: uploadQueueSnap.allStagedOnDisk ? "#4ade80" : "#38bdf8", fontWeight: 700 }}>
        {uploadQueueSnap.allStagedOnDisk
          ? `✅ Запазени (${uploadQueueSnap.overallPct}%) — качват се във фон`
          : `💾 Качване ${uploadQueueSnap.stagedOnDiskCount}/${uploadQueueSnap.totalCount} (${uploadQueueSnap.overallPct}%)`}
      </span>
      <div style={{ display: "flex", gap: 6 }}>
        {uploadQueueSnap.canTogglePip && (
          <button
            type="button"
            className="cc-pill-btn"
            style={{ padding: "4px 8px", fontSize: 11 }}
            onClick={props.onToggleUploadPip}
          >
            📺 {uploadQueueSnap.pipActive ? "PiP ON" : "PiP"}
          </button>
        )}
        <button
          type="button"
          className="cc-pill-btn"
          style={{ padding: "4px 8px", fontSize: 11, color: "#fecaca" }}
          onClick={props.onCancelUpload}
        >
          Спри
        </button>
      </div>
    </>
  ) : renderError ? (
    <span style={{ color: "#fca5a5", fontWeight: 600 }}>⚠️ {renderError}</span>
  ) : carSoundNotice ? (
    <span style={{ color: "#4ade80", fontWeight: 600 }}>{carSoundNotice}</span>
  ) : null;

  const [dragLayoutMode, setDragLayoutMode] = useState(false);

  const updateOverlayLayout = useCallback(
    (patch: Partial<VideoOverlayLayoutConfig>) => {
      props.onSetProEdit((prev) =>
        normalizeProEditConfig({
          ...prev,
          overlayLayout: {
            ...(prev.overlayLayout || DEFAULT_CLIP_OVERLAY_LAYOUT),
            ...patch,
          },
        }),
      );
    },
    [props.onSetProEdit],
  );

  const normClipOverlayLayout = useMemo(
    () => normalizeVideoOverlayLayout(proEdit.overlayLayout, DEFAULT_CLIP_OVERLAY_LAYOUT),
    [proEdit.overlayLayout],
  );

  const resolvedClipLayout = useMemo(
    () => resolveClipDirectorOverlayLayout(proEdit.overlayLayout, 1080, 1920),
    [proEdit.overlayLayout],
  );

  const shortClipTitle = useMemo(() => {
    const raw = (customTitle || selectedCar?.title || "").replace(/\s+/g, " ").trim();
    return raw.slice(0, 44);
  }, [customTitle, selectedCar?.title]);

  const effCarStageMode =
    normClipOverlayLayout.carVisibilityMode === "car_stage" ||
    (normClipOverlayLayout.carVisibilityMode === "auto" && activeSeg?.framing === "blur_bg");
  const isVerticalSourceClip = activeSeg?.framing !== "blur_bg";

  const clipDragHandles = useMemo<StageDragHandleItem[]>(() => {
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
        offsetXPct: normClipOverlayLayout.titleOffsetXPct,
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
        offsetXPct: normClipOverlayLayout.priceOffsetXPct,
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
        offsetXPct: normClipOverlayLayout.subtitleOffsetXPct,
        widthPct: Math.min(72, (resolvedClipLayout.subtitleAnchor.maxOuterW / 1080) * 100),
        heightPct: 7.5,
        color: "#eab308",
      });
    }
    return items;
  }, [
    resolvedClipLayout,
    normClipOverlayLayout,
    brandingEnabled,
    zoneIndicatorEnabled,
    subtitlesEnabled,
  ]);

  // Always-visible Live Video Preview Stage
  const stage =
    clips.length === 0 ? (
      <div className="cc-empty-stage">
        <Film size={32} style={{ color: "#e62e3d" }} />
        <h3>Добави видео клипове на колата</h3>
        <p>
          Избери няколко кратки клипа (външни и интериор) — системата ги подрежда и синхронизира с
          български диктор и звук на двигателя.
        </p>
        <button type="button" className="cc-cta-btn" onClick={props.onPickClips}>
          <Upload size={16} /> Избери видео клипове
        </button>
        <div className="cc-pill-row" style={{ justifyContent: "center" }}>
          <button type="button" className="cc-pill-btn" onClick={props.onPickCarSound}>
            <Gauge size={13} /> {carSoundLoading ? "Зарежда..." : "Качи звук двигател"}
          </button>
          <button type="button" className="cc-pill-btn" onClick={() => setActiveSheet("car")}>
            <Car size={13} /> {selectedCar ? "Смени кола" : "Избери кола"}
          </button>
        </div>
      </div>
    ) : (
      <div
        className="cc-stage-frame"
        onClick={() => {
          if (!showRenderedMonitor && !dragLayoutMode) handleTogglePlay();
        }}
      >
        {showRenderedMonitor && renderResult ? (
          <video
            ref={renderedVideoRef}
            key={renderResult.url}
            src={renderResult.url}
            poster={renderResult.coverUrl || activeClip?.thumbDataUrl}
            controls
            playsInline
            onClick={(e) => e.stopPropagation()}
          />
        ) : (
          <div
            className={`live-stage-monitor ${effCarStageMode ? "cinema-stage" : "full-bleed"} ${
              activeSheet === "style" || dragLayoutMode ? "layout-preview-visible" : ""
            }`}
            style={{ width: "100%", height: "100%" }}
          >
            {effCarStageMode && activeClip?.thumbDataUrl && !isOutroAtPlayhead && (
              <img
                src={activeClip.thumbDataUrl}
                alt=""
                className="live-stage-blur-bg"
                aria-hidden="true"
                style={{ filter: `blur(18px) brightness(0.52) ${cssGrade.filter}` }}
              />
            )}
            {effCarStageMode ? (
              <div
                className={`live-stage-car-window ${
                  normClipOverlayLayout.carVisibilityMode === "car_stage" && isVerticalSourceClip
                    ? "with-frame"
                    : ""
                }`}
                style={{
                  left: `${((resolvedClipLayout.carStage.leftX / 1080) * 100).toFixed(2)}%`,
                  top: `${((resolvedClipLayout.carStage.topY / 1920) * 100).toFixed(2)}%`,
                  width: `${((resolvedClipLayout.carStage.width / 1080) * 100).toFixed(2)}%`,
                  height: `${((resolvedClipLayout.carStage.height / 1920) * 100).toFixed(2)}%`,
                }}
              >
                {activeClipVideoUrl ? (
                  <video
                    ref={stageVideoRef}
                    src={activeClipVideoUrl}
                    poster={activeClip?.thumbDataUrl}
                    playsInline
                    muted={!activeSeg?.hasHumanSpeech}
                    preload="auto"
                    onLoadedMetadata={() => syncStageVideoToTime(true)}
                    onCanPlay={() => syncStageVideoToTime(false)}
                    style={{
                      width: "100%",
                      height: "100%",
                      objectFit:
                        normClipOverlayLayout.carVisibilityMode === "car_stage" &&
                        isVerticalSourceClip
                          ? "cover"
                          : "contain",
                      objectPosition: `${((activeSeg?.cropXRatio ?? 0.5) * 100).toFixed(1)}% ${((activeSeg?.cropYRatio ?? 0.52) * 100).toFixed(1)}%`,
                      filter: cssGrade.filter,
                      opacity: isOutroAtPlayhead ? 0.18 : 1,
                    }}
                  />
                ) : activeClip?.thumbDataUrl ? (
                  <img
                    src={activeClip.thumbDataUrl}
                    alt=""
                    style={{
                      width: "100%",
                      height: "100%",
                      objectFit:
                        normClipOverlayLayout.carVisibilityMode === "car_stage" &&
                        isVerticalSourceClip
                          ? "cover"
                          : "contain",
                      filter: cssGrade.filter,
                      opacity: isOutroAtPlayhead ? 0.18 : 1,
                    }}
                  />
                ) : null}
              </div>
            ) : activeClipVideoUrl ? (
              <video
                ref={stageVideoRef}
                src={activeClipVideoUrl}
                poster={activeClip?.thumbDataUrl}
                playsInline
                muted={!activeSeg?.hasHumanSpeech}
                preload="auto"
                onLoadedMetadata={() => syncStageVideoToTime(true)}
                onCanPlay={() => syncStageVideoToTime(false)}
                style={{
                  width: "100%",
                  height: "100%",
                  objectFit: "cover",
                  objectPosition: `${((activeSeg?.cropXRatio ?? 0.5) * 100).toFixed(1)}% ${(
                    Math.max(
                      0.08,
                      Math.min(
                        0.92,
                        (activeSeg?.cropYRatio ?? 0.52) -
                          normClipOverlayLayout.carOffsetYPct / 100,
                      ),
                    ) * 100
                  ).toFixed(1)}%`,
                  transform:
                    normClipOverlayLayout.carScale > 1.005
                      ? `scale(${normClipOverlayLayout.carScale.toFixed(3)})`
                      : undefined,
                  filter: cssGrade.filter,
                  opacity: isOutroAtPlayhead ? 0.18 : 1,
                }}
              />
            ) : activeClip?.thumbDataUrl ? (
              <img
                src={activeClip.thumbDataUrl}
                alt=""
                className="live-stage-photo"
                style={{
                  transform: `translateY(${normClipOverlayLayout.carOffsetYPct.toFixed(1)}%) scale(${Math.max(
                    1,
                    normClipOverlayLayout.carScale,
                  ).toFixed(3)})`,
                  filter: cssGrade.filter,
                  opacity: isOutroAtPlayhead ? 0.18 : 1,
                }}
              />
            ) : null}

            <div className="live-stage-vignette" />

            {isOutroAtPlayhead ? (
              <div
                style={{
                  position: "absolute",
                  inset: "18% 12% 33%",
                  zIndex: 6,
                  display: "flex",
                  flexDirection: "column",
                  alignItems: "center",
                  justifyContent: "center",
                  gap: 6,
                  padding: "12px 10px",
                  borderRadius: 14,
                  background: "rgba(9, 11, 18, 0.92)",
                  border: "1.5px solid rgba(230, 46, 61, 0.65)",
                  textAlign: "center",
                  pointerEvents: "none",
                }}
              >
                <span className="live-stage-brand-pill" style={{ fontSize: 10 }}>
                  IS AUTO ВАРНА
                </span>
                <strong style={{ color: "#fff", fontSize: 11.5, lineHeight: 1.2 }}>
                  {customTitle || selectedCar?.title || IS_AUTO_DEALER.name}
                </strong>
                {leasingQuote?.priceBadgeText && (
                  <span className="live-stage-crimson-price" style={{ flex: "0 0 auto", padding: "3px 8px" }}>
                    {leasingQuote.priceBadgeText}
                  </span>
                )}
                <span style={{ color: "#fde68a", fontSize: 10, fontWeight: 800 }}>
                  {IS_AUTO_DEALER.phone}
                </span>
                <span style={{ color: "#cbd5e1", fontSize: 8.5 }}>
                  {IS_AUTO_DEALER.address}
                </span>
              </div>
            ) : (
              <>
                {(brandingEnabled || zoneIndicatorEnabled) && (
                  <div
                    className="live-stage-top-hud is-wysiwyg"
                    style={{
                      top: `${((resolvedClipLayout.titleAnchor.topY / 1920) * 100).toFixed(2)}%`,
                      left: `${((resolvedClipLayout.titleAnchor.leftX / 1080) * 100).toFixed(2)}%`,
                      right: `${(((1080 - resolvedClipLayout.titleAnchor.rightX) / 1080) * 100).toFixed(2)}%`,
                    }}
                  >
                    <div className="live-stage-top-row">
                      <div className="live-stage-brand-col">
                        {brandingEnabled && (
                          <>
                            <span className="live-stage-brand-pill">IS AUTO ВАРНА</span>
                            {!resolvedClipLayout.priceAnchor.separateFromTitle &&
                              leasingQuote?.priceBadgeText && (
                                <span className="live-stage-price-pill">
                                  {leasingQuote.priceBadgeText}
                                </span>
                              )}
                          </>
                        )}
                      </div>
                      {zoneIndicatorEnabled && activeClip && (
                        <span className={`live-stage-zone-pill ${activeClip.zone || "exterior"}`}>
                          {formatShortZoneBadge(
                            activeClip.zone || "exterior",
                            activeClip.shotTag,
                            activeClip.exactBadgeBg,
                          )}
                        </span>
                      )}
                    </div>
                    {brandingEnabled && shortClipTitle && (
                      <div className="live-stage-car-title">{shortClipTitle}</div>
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

                {brandingEnabled && resolvedClipLayout.priceAnchor.separateFromTitle && (
                  <div
                    className="live-stage-bottom-hud"
                    style={{
                      top: `${((resolvedClipLayout.priceAnchor.topY / 1920) * 100).toFixed(2)}%`,
                      bottom: "auto",
                      left: `${((resolvedClipLayout.priceAnchor.leftX / 1080) * 100).toFixed(2)}%`,
                      right: `${(((1080 - resolvedClipLayout.priceAnchor.rightX) / 1080) * 100).toFixed(2)}%`,
                    }}
                  >
                    <div className="live-stage-offer-row">
                      {leasingQuote?.priceBadgeText && (
                        <span className="live-stage-crimson-price">{leasingQuote.priceBadgeText}</span>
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

                {subtitlesEnabled &&
                  (liveSubtitleChunk || dragLayoutMode || activeSheet === "style") && (
                    <div
                      style={{
                        position: "absolute",
                        zIndex: 5,
                        pointerEvents: "none",
                        top: `${((resolvedClipLayout.subtitleAnchor.anchorCenterY / 1920) * 100).toFixed(2)}%`,
                        left: `${((resolvedClipLayout.subtitleAnchor.safeLeft / 1080) * 100).toFixed(2)}%`,
                        width: `${((resolvedClipLayout.subtitleAnchor.maxOuterW / 1080) * 100).toFixed(2)}%`,
                        transform: "translateY(-50%)",
                        display: "flex",
                        justifyContent: "center",
                      }}
                    >
                      <div className="live-stage-subtitles">
                        {liveSubtitleChunk ? (
                          liveSubtitleChunk.words.map((word, wIdx) => (
                            <span
                              key={`${activeSegIndex}_${wIdx}_${word}`}
                              className={
                                wIdx === liveSubtitleChunk.activeIdx
                                  ? "live-sub-word active"
                                  : "live-sub-word"
                              }
                            >
                              {word}
                            </span>
                          ))
                        ) : (
                          <>
                            <span className="live-sub-word active">ПОЗИЦИЯ</span>
                            <span className="live-sub-word">НА</span>
                            <span className="live-sub-word">СУБТИТРИТЕ</span>
                          </>
                        )}
                      </div>
                    </div>
                  )}
              </>
            )}

            {!dragLayoutMode && (
              <div className={`cc-stage-play-hint ${!isPlaying ? "visible" : ""}`}>
                <div className="cc-stage-play-badge">
                  {isPlaying ? <Pause size={22} /> : <Play size={22} style={{ marginLeft: 3 }} />}
                </div>
              </div>
            )}
          </div>
        )}
        {compareBeforeAfter && !showRenderedMonitor && activeClip && !isOutroAtPlayhead && (
          <>
            <canvas
              ref={beforeAfterCanvasRef}
              aria-hidden="true"
              className="cc-pro-ba-raw-layer"
              style={{
                clipPath: `inset(0 ${100 - compareSplitPct}% 0 0)`,
              }}
            />
            <ProBeforeAfterHandle
              splitPct={compareSplitPct}
              onChangeSplitPct={setCompareSplitPct}
            />
          </>
        )}
        {showGridGuide && <ProCompositionGridOverlay />}
        {(showSafeZoneGuide || dragLayoutMode) && <TikTokSafeZoneOverlay />}
        <StageOverlayDragLayer
          active={dragLayoutMode && !showRenderedMonitor && clips.length > 0 && !isOutroAtPlayhead}
          handles={clipDragHandles}
          carOffsetYPct={normClipOverlayLayout.carOffsetYPct}
          onUpdateLayout={updateOverlayLayout}
        />
      </div>
    );

  const stageFloatingRight = (
    <>
      {includedClipsCount > 0 && !showRenderedMonitor && (
        <button
          type="button"
          className={`cc-stage-chip ${dragLayoutMode ? "active" : ""}`}
          onClick={() => setDragLayoutMode((v) => !v)}
          title="Мести с пръст или мишка колата, писанията, цените и субтитрите"
        >
          ✋ {dragLayoutMode ? "Готово" : "Позиции"}
        </button>
      )}
      {includedClipsCount > 0 && !showRenderedMonitor && (
        <button
          type="button"
          className={`cc-stage-chip ${compareBeforeAfter ? "active" : ""}`}
          onClick={() => setCompareBeforeAfter((v) => !v)}
          title="Сравни на живо Оригинал ↔ Кино цвят"
        >
          ◐ Сравни
        </button>
      )}
      {includedClipsCount > 0 && (
        <button
          type="button"
          className={`cc-stage-chip ${showGridGuide ? "active" : ""}`}
          onClick={() => setShowGridGuide((v) => !v)}
          title="Композиционна решетка 3×3 (Rule of Thirds)"
        >
          ⊞ 3×3
        </button>
      )}
      {includedClipsCount > 0 && (
        <button
          type="button"
          className={`cc-stage-chip ${showSafeZoneGuide ? "active" : ""}`}
          onClick={() => setShowSafeZoneGuide((v) => !v)}
          title="Покажи TikTok / Reels бутони и безопасна зона"
        >
          📐 TikTok
        </button>
      )}
      {includedClipsCount > 0 && timeline.segments.length > 0 && (
        <button
          type="button"
          className="cc-stage-chip"
          onClick={props.onOpenFullPlayer}
          title="Отвори пълния синхронизиран плеър със звук и субтитри"
        >
          <Maximize2 size={12} /> Цял плеър
        </button>
      )}
      {renderResult && (
        <button
          type="button"
          className={`cc-stage-chip ${showRenderedMonitor ? "active" : ""}`}
          onClick={() => setShowRenderedMonitor((v) => !v)}
        >
          {showRenderedMonitor ? "🎬 Редактор" : "✅ Готово"}
        </button>
      )}
    </>
  );

  // Pro NLE Timeline Computed Data: Waveforms, Subtitle Phrase Blocks, Split Eligibility, Track Headers & Minimap
  const engineWaveformPeaks = useMemo(
    () => extractWaveformPeaksFromAudioBuffer(carSoundRawBuffer, 260),
    [carSoundRawBuffer],
  );

  const narratorCadencePeaks = useMemo(
    () => synthesizeTextCadencePeaks(voiceoverText, 160),
    [voiceoverText],
  );

  const hasEngineTrack = Boolean(carSoundRawBuffer);
  const engineDisplaySchedule = useMemo(() => {
    if (timeline.carSoundSchedule) return timeline.carSoundSchedule;
    const estDur = Math.min(
      totalDurSec,
      Math.max(1.2, Math.min(6.8, carSoundRawBuffer?.duration || 4.0)),
    );
    return { outStart: 0, outEnd: estDur };
  }, [timeline.carSoundSchedule, totalDurSec, carSoundRawBuffer]);
  const hasVoiceTrack = Boolean(
    voiceConfig.mode !== "human_only" &&
      voiceConfig.aiVoiceChoice !== "none" &&
      timeline.narratorStartSec !== null,
  );

  const clipSubtitleBlocks = useMemo(() => {
    const blocks: Array<{
      id: string;
      startSec: number;
      endSec: number;
      text: string;
      indexLabel: string;
    }> = [];
    if (!hasVoiceTrack) return blocks;

    // Prefer per-segment narrationText when Shot Plan / synced narration exists
    const segsWithText = timeline.segments.filter(
      (s) => !s.isEngineIntroCover && s.narrationText && s.narrationText.trim().length > 0,
    );
    if (segsWithText.length > 0) {
      segsWithText.forEach((s, i) => {
        blocks.push({
          id: `seg_txt_${s.clipId}_${i}`,
          startSec: s.outStart,
          endSec: s.outEnd,
          text: s.narrationText!.trim(),
          indexLabel: `Т${i + 1}`,
        });
      });
      return blocks;
    }

    // Fallback: split full voiceover into readable timeline phrases across [narratorStartSec..bodyDurSec]
    const fullText = voiceoverText.trim();
    const startAt = Math.max(0, timeline.narratorStartSec ?? 0);
    const span = Math.max(0.8, bodyDurSec - startAt);
    if (!fullText) {
      blocks.push({
        id: "empty_vo",
        startSec: startAt,
        endSec: Math.max(startAt + 1.5, bodyDurSec),
        text: "Натисни, за да добавиш дикторски текст",
        indexLabel: "🎙️ БГ",
      });
      return blocks;
    }
    const rawClauses = fullText
      .split(/(?<=[.!?,;])\s+/)
      .map((s) => s.trim())
      .filter(Boolean);
    const clauses = rawClauses.length > 0 ? rawClauses : [fullText];
    const totalChars = Math.max(1, clauses.reduce((acc, c) => acc + c.length, 0));
    let cursor = startAt;
    clauses.forEach((clause, idx) => {
      const share = (clause.length / totalChars) * span;
      const end = idx === clauses.length - 1 ? bodyDurSec : Math.min(bodyDurSec, cursor + Math.max(0.4, share));
      blocks.push({
        id: `vo_clause_${idx}`,
        startSec: cursor,
        endSec: Math.max(cursor + 0.25, end),
        text: clause,
        indexLabel: `Т${idx + 1}`,
      });
      cursor = end;
    });
    return blocks;
  }, [hasVoiceTrack, timeline.segments, timeline.narratorStartSec, voiceoverText, bodyDurSec]);

  const splitCandidate = useMemo(() => {
    if (!props.onSplitClipAtTime || videoTrackLocked || isOutroAtPlayhead || !activeSeg) return null;
    const clip = clips.find((c) => c.clipIndex === activeSeg.clipIndex);
    if (!clip) return null;
    let splitSrc: number | null = null;
    if (speedRampsEnabled && activeSeg.outEnd - activeSeg.outStart > 0.1) {
      const rel = (playheadSec - activeSeg.outStart) / (activeSeg.outEnd - activeSeg.outStart);
      if (rel > 0.02 && rel < 0.98) {
        const rampedSrc = evaluateCinemaSpeedRamp(
          activeSeg,
          Math.max(0, playheadSec - activeSeg.outStart),
        ).srcT;
        if (
          rampedSrc - activeSeg.startSec >= 0.35 &&
          activeSeg.endSec - rampedSrc >= 0.35
        ) {
          splitSrc = Number(rampedSrc.toFixed(3));
        }
      }
    } else {
      splitSrc = computeClipSplitSourceTime({
        playheadSec,
        segOutStart: activeSeg.outStart,
        segOutEnd: activeSeg.outEnd,
        srcStart: activeSeg.startSec,
        srcEnd: activeSeg.endSec,
        minFragmentSec: 0.35,
      });
    }
    if (splitSrc === null) return null;
    return { clipIndex: clip.clipIndex, splitSrcSec: splitSrc };
  }, [
    props.onSplitClipAtTime,
    videoTrackLocked,
    isOutroAtPlayhead,
    activeSeg,
    clips,
    playheadSec,
    speedRampsEnabled,
  ]);

  const handleSplitPlayheadClip = useCallback(() => {
    if (!splitCandidate || !props.onSplitClipAtTime) return;
    setIsPlaying(false);
    props.onSplitClipAtTime(splitCandidate.clipIndex, splitCandidate.splitSrcSec);
  }, [splitCandidate, props.onSplitClipAtTime]);

  const activeTransitionLabel = useMemo(() => {
    const packId: ProTransitionPackId = proEdit.transitionPack || "pro_auto";
    return PRO_TRANSITION_PACK_SPECS[packId]?.nameBg || "Кино преход";
  }, [proEdit.transitionPack]);

  const clipTrackDefs = useMemo<ProTimelineTrackDef[]>(() => {
    const list: ProTimelineTrackDef[] = [
      {
        id: "v1",
        badge: "V1",
        label: "Видео",
        kind: "video",
        heightPx: 62,
        locked: videoTrackLocked,
        onToggleLock: () => setVideoTrackLocked((v) => !v),
      },
    ];
    if (hasVoiceTrack) {
      list.push({
        id: "t1",
        badge: "T",
        label: "Текст",
        kind: "subtitle",
        heightPx: 34,
        muted: !subtitlesEnabled,
        onToggleMute: () => props.onSetSubtitlesEnabled(!subtitlesEnabled),
      });
      list.push({
        id: "a1",
        badge: "A1",
        label: "Глас",
        kind: "audio",
        heightPx: 30,
        muted: voiceTrackMuted,
        onToggleMute: () => setVoiceTrackMuted((v) => !v),
      });
    }
    if (hasEngineTrack) {
      list.push({
        id: "a2",
        badge: "A2",
        label: "Двигател",
        kind: "engine",
        heightPx: 32,
        muted: !carSoundConfig.enabled,
        onToggleMute: () => {
          props.onSetCarSoundConfig((prev) => ({ ...prev, enabled: !prev.enabled }));
        },
      });
    }
    return list;
  }, [
    videoTrackLocked,
    hasVoiceTrack,
    hasEngineTrack,
    subtitlesEnabled,
    voiceTrackMuted,
    carSoundConfig.enabled,
    props.onSetSubtitlesEnabled,
    props.onSetCarSoundConfig,
  ]);

  const clipMinimapSegments = useMemo<ProMinimapSegment[]>(() => {
    const segs: ProMinimapSegment[] = timeline.segments.map((seg, idx) => {
      const clip = clips.find((c) => c.clipIndex === seg.clipIndex);
      return {
        startSec: seg.outStart,
        endSec: seg.outEnd,
        color: clip?.zone === "interior" ? "#38bdf8" : "#e2e8f0",
        selected: selectedSegIdx === idx,
      };
    });
    if (outroEnabled && timeline.outroDurationSec > 0.05) {
      segs.push({
        startSec: bodyDurSec,
        endSec: totalDurSec,
        color: "#e62e3d",
      });
    }
    return segs;
  }, [timeline.segments, clips, selectedSegIdx, outroEnabled, timeline.outroDurationSec, bodyDurSec, totalDurSec]);

  const startClipEdgeTrim = (
    e: React.PointerEvent<HTMLDivElement>,
    segIdx: number,
    edge: "left" | "right",
    pxPerSec: number,
    snapEnabled: boolean,
    markers: Array<{ sec: number; label: string }>,
    setDragLock: (locked: boolean) => void,
    setSnapGuide: (guide: TimelineSnapGuideState | null) => void,
  ) => {
    if (videoTrackLocked || !props.onTrimClip) return;
    const seg = timeline.segments[segIdx];
    const clip = seg ? clips.find((c) => c.clipIndex === seg.clipIndex) : null;
    if (!seg || !clip) return;

    e.stopPropagation();
    e.preventDefault();
    setIsPlaying(false);
    activeTimelineDragCleanupRef.current?.();

    const startClientX = e.clientX;
    const speed = Math.max(0.25, seg.speed || clip.customSpeed || 1);
    const origSrcStart = Math.max(0, clip.trimStartSec ?? seg.startSec);
    const origSrcEnd = Math.min(
      clip.duration,
      clip.trimEndSec > origSrcStart + 0.1 ? clip.trimEndSec : seg.endSec,
    );
    const origOutEdge = edge === "left" ? seg.outStart : seg.outEnd;
    let recordedUndo = false;

    const snapCandidates: TimelineSnapCandidate[] = [
      { sec: playheadRef.current, kind: "playhead", label: "Игла" },
      ...markers.map((m) => ({ sec: m.sec, kind: "marker" as const, label: m.label })),
    ];
    if (timeline.narratorStartSec !== null) {
      snapCandidates.push({ sec: timeline.narratorStartSec, kind: "cut", label: "Диктор" });
    }
    if (timeline.carSoundSchedule) {
      snapCandidates.push({ sec: timeline.carSoundSchedule.outEnd, kind: "cut", label: "Двигател" });
    }

    setDragLock(true);
    setClipTrimDrag({
      segIdx,
      edge,
      durSec: (origSrcEnd - origSrcStart) / speed,
      deltaSec: 0,
    });

    const onMove = (ev: PointerEvent) => {
      const dxPx = ev.clientX - startClientX;
      const rawOutDeltaSec = dxPx / Math.max(14, pxPerSec);
      const rawOutEdge = origOutEdge + rawOutDeltaSec;
      const snapRes = findMagneticSnapTarget(rawOutEdge, snapCandidates, pxPerSec, {
        enabled: snapEnabled,
        thresholdPx: 9,
      });
      const outDeltaSec = snapRes.snapped ? snapRes.sec - origOutEdge : rawOutDeltaSec;
      const srcDeltaSec = outDeltaSec * speed;

      let nextSrcStart = origSrcStart;
      let nextSrcEnd = origSrcEnd;
      if (edge === "left") {
        nextSrcStart = Number(
          Math.max(0, Math.min(origSrcEnd - 0.35, origSrcStart + srcDeltaSec)).toFixed(2),
        );
      } else {
        nextSrcEnd = Number(
          Math.max(origSrcStart + 0.35, Math.min(clip.duration, origSrcEnd + srcDeltaSec)).toFixed(2),
        );
      }

      setSnapGuide(snapRes.snapped && snapRes.targetSec !== null ? { sec: snapRes.targetSec, label: snapRes.label } : null);
      setClipTrimDrag({
        segIdx,
        edge,
        durSec: Math.max(0.1, (nextSrcEnd - nextSrcStart) / speed),
        deltaSec: edge === "left" ? nextSrcStart - origSrcStart : nextSrcEnd - origSrcEnd,
      });
      props.onTrimClip?.(clip.clipIndex, nextSrcStart, nextSrcEnd, { recordUndo: !recordedUndo });
      recordedUndo = true;
    };

    const cleanup = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", cleanup);
      window.removeEventListener("pointercancel", cleanup);
      setDragLock(false);
      setSnapGuide(null);
      setClipTrimDrag(null);
      activeTimelineDragCleanupRef.current = null;
    };

    activeTimelineDragCleanupRef.current = cleanup;
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", cleanup);
    window.addEventListener("pointercancel", cleanup);
  };

  const startClipBlockPointerDown = (
    e: React.PointerEvent<HTMLDivElement>,
    segIdx: number,
    clipArrIdx: number,
    pxPerSec: number,
    setDragLock: (locked: boolean) => void,
  ) => {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    const seg = timeline.segments[segIdx];
    if (!seg) return;

    const isTouch = e.pointerType !== "mouse";
    if (!isTouch) {
      e.stopPropagation();
    }

    const startX = e.clientX;
    const startY = e.clientY;
    let draggingReorder = false;
    let movedBeforeLongPress = false;
    let touchLongPressArmed = false;
    let latestTargetIdx = clipArrIdx;
    let latestTargetSegIdx = segIdx;
    let longPressTimer: number | null = null;

    const selectAndSeek = () => {
      setIsPlaying(false);
      setSelectedSegIdx(segIdx);
      const nextT = seg.outStart + 0.04;
      playheadRef.current = nextT;
      setPlayheadSec(nextT);
    };

    if (videoTrackLocked || !props.onReorderClip || clips.length < 2 || clipArrIdx < 0) {
      if (!isTouch) {
        selectAndSeek();
        return;
      }
      // On touch, only select on clean tap (don't block native horizontal scroll!)
      const onTouchUp = (ev: PointerEvent) => {
        window.removeEventListener("pointerup", onTouchUp);
        window.removeEventListener("pointercancel", onTouchCancel);
        if (Math.hypot(ev.clientX - startX, ev.clientY - startY) < 8) {
          selectAndSeek();
        }
      };
      const onTouchCancel = () => {
        window.removeEventListener("pointerup", onTouchUp);
        window.removeEventListener("pointercancel", onTouchCancel);
      };
      window.addEventListener("pointerup", onTouchUp);
      window.addEventListener("pointercancel", onTouchCancel);
      return;
    }

    activeTimelineDragCleanupRef.current?.();

    if (isTouch) {
      longPressTimer = window.setTimeout(() => {
        longPressTimer = null;
        if (!movedBeforeLongPress) {
          touchLongPressArmed = true;
          draggingReorder = true;
          setIsPlaying(false);
          setDragLock(true);
          setClipReorderDrag({ fromArrIdx: clipArrIdx, targetInsertIdx: clipArrIdx });
        }
      }, 280);
    }

    const onMove = (ev: PointerEvent) => {
      const dx = ev.clientX - startX;
      const dy = ev.clientY - startY;
      if (!draggingReorder) {
        if (isTouch) {
          if (Math.hypot(dx, dy) > 8) {
            movedBeforeLongPress = true;
            if (longPressTimer !== null) {
              window.clearTimeout(longPressTimer);
              longPressTimer = null;
            }
          }
          return;
        }
        if (Math.abs(dx) > 10 && Math.abs(dx) > Math.abs(dy) * 1.1) {
          draggingReorder = true;
          setIsPlaying(false);
          setDragLock(true);
          setClipReorderDrag({ fromArrIdx: clipArrIdx, targetInsertIdx: clipArrIdx });
        } else {
          return;
        }
      }
      if (isTouch && !touchLongPressArmed) return;

      // Compute insertion index based on timeline segment midpoints
      const approxSec = seg.outStart + (seg.outEnd - seg.outStart) / 2 + dx / Math.max(16, pxPerSec);
      let insertAt = timeline.segments.length - 1;
      for (let i = 0; i < timeline.segments.length; i++) {
        const s = timeline.segments[i];
        const mid = (s.outStart + s.outEnd) / 2;
        if (approxSec < mid) {
          insertAt = i;
          break;
        }
      }
      latestTargetSegIdx = insertAt;
      const targetSegClip = timeline.segments[insertAt];
      const mappedArrIdx = targetSegClip
        ? clips.findIndex((c) => c.clipIndex === targetSegClip.clipIndex)
        : clipArrIdx;
      latestTargetIdx = mappedArrIdx >= 0 ? mappedArrIdx : clipArrIdx;
      setClipReorderDrag({ fromArrIdx: clipArrIdx, targetInsertIdx: latestTargetIdx });
    };

    const cleanup = () => {
      if (longPressTimer !== null) {
        window.clearTimeout(longPressTimer);
        longPressTimer = null;
      }
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
      activeTimelineDragCleanupRef.current = null;
      setDragLock(false);
      setClipReorderDrag(null);
    };

    const onCancel = () => cleanup();

    const onUp = () => {
      const wasReorder = draggingReorder;
      const wasScrolled = movedBeforeLongPress;
      const dest = latestTargetIdx;
      const destSegIdx = latestTargetSegIdx;
      cleanup();
      if (wasReorder) {
        if (dest !== clipArrIdx) {
          props.onReorderClip?.(clipArrIdx, dest);
          setSelectedSegIdx(destSegIdx);
        }
      } else if (!wasScrolled) {
        selectAndSeek();
      }
    };

    activeTimelineDragCleanupRef.current = cleanup;
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
  };

  // CapCut Pro Multi-Track Filmstrip & Waveform Timeline
  const timelineNode =
    timeline.segments.length > 0 ? (
      <CapCutCenterTimeline
        durationSec={totalDurSec}
        currentTimeSec={playheadSec}
        isPlaying={isPlaying}
        fps={targetFps}
        tracks={clipTrackDefs}
        minimapSegments={clipMinimapSegments}
        onSplitAtPlayhead={props.onSplitClipAtTime ? handleSplitPlayheadClip : undefined}
        canSplitAtPlayhead={Boolean(splitCandidate)}
        splitTitle="Раздели клипа точно под иглата (S)"
        onSeek={(t, opts) => {
          if (!opts?.keepPlaying) {
            setIsPlaying(false);
          }
          playheadRef.current = t;
          setPlayheadSec(t);
        }}
        timelineKey={selectedCar?.id || "clip_director"}
        onEmptyTrackTap={() => setSelectedSegIdx(null)}
        headerLeft={
          <span className="cc-pro-tl-count">
            <strong style={{ color: "#fff" }}>{timeline.segments.length}</strong> клипа
          </span>
        }
        headerRight={
          clips.length >= 2 ? (
            <button
              type="button"
              className="cc-icon-mini-btn"
              style={{ width: "auto", padding: "0 6px", fontSize: 10.5, gap: 3, color: "#38bdf8" }}
              onClick={props.onSortExteriorToInterior}
              title="Подреди автоматично: първо Екстериор, после Интериор"
            >
              <Sparkles size={11} /> Авто-ред
            </button>
          ) : null
        }
      >
        {({ halfW, pxPerSec, snapEnabled, markers, setDragLock, setSnapGuide }) => (
          <>
            {/* Track 1 (V1): Video Clip Filmstrip + Direct Trim Handles + Transition Diamonds + Outro + '+' Tile */}
            <div className={`cc-track-row main-media ${videoTrackLocked ? "is-locked-track" : ""}`}>
              {timeline.segments.map((seg, idx) => {
                const clip = clips.find((c) => c.clipIndex === seg.clipIndex);
                const clipArrIdx = clip ? clips.findIndex((c) => c.clipId === clip.clipId) : -1;
                const left = halfW + seg.outStart * pxPerSec;
                const dur = Math.max(0.05, seg.outEnd - seg.outStart);
                const nextStart =
                  idx + 1 < timeline.segments.length ? timeline.segments[idx + 1].outStart : seg.outEnd;
                const maxNonOverlapPx = Math.max(10, (nextStart - seg.outStart) * pxPerSec - 2);
                const width = Math.min(maxNonOverlapPx, Math.max(10, dur * pxPerSec - 2));
                const isSelected = selectedSegIdx === idx;
                const isActiveNow = !isOutroAtPlayhead && activeSegIndex === idx;
                const isDraggingThisReorder =
                  clipReorderDrag !== null && clipReorderDrag.fromArrIdx === clipArrIdx;
                const showDropBefore =
                  clipReorderDrag !== null &&
                  clipReorderDrag.targetInsertIdx === clipArrIdx &&
                  clipReorderDrag.fromArrIdx !== clipArrIdx;
                const shortLbl = clip
                  ? formatShortZoneBadge(clip.zone || "exterior", clip.shotTag, clip.exactBadgeBg).replace(
                      /^(?:ЕКСТЕРИОР|ИНТЕРИОР)\s*•\s*/i,
                      "",
                    )
                  : `Клип ${seg.clipIndex + 1}`;
                const speedVal = seg.speed || 1;
                const hasSpeedRamp = speedRampsEnabled || Math.abs(speedVal - 1) > 0.05;
                const trimDelta = clipTrimDrag?.segIdx === idx ? clipTrimDrag : null;

                return (
                  <React.Fragment key={`${seg.clipId}_${idx}`}>
                    {showDropBefore && (
                      <div className="cc-pro-reorder-indicator" style={{ left: left - 2 }} />
                    )}

                    <div
                      data-capcut-interactive="true"
                      className={[
                        "cc-clip-block",
                        `zone-${clip?.zone || "exterior"}`,
                        isActiveNow ? "is-active-now" : "",
                        isSelected ? "is-selected" : "",
                        isDraggingThisReorder ? "is-reordering" : "",
                      ]
                        .filter(Boolean)
                        .join(" ")}
                      style={{ left, width }}
                      onPointerDown={(e) =>
                        startClipBlockPointerDown(e, idx, clipArrIdx, pxPerSec, setDragLock)
                      }
                    >
                      <div className="cc-clip-inner">
                        <ProFilmstripLayer
                          frames={clip?.keyframeAssets || []}
                          fallbackThumb={clip?.thumbDataUrl}
                          srcStart={seg.startSec}
                          srcEnd={seg.endSec}
                          widthPx={width}
                          alt={shortLbl}
                        />
                        <div className="cc-clip-scrim" />

                        {hasSpeedRamp && width >= 42 && (
                          <svg
                            className="cc-pro-speed-curve"
                            viewBox="0 0 100 18"
                            preserveAspectRatio="none"
                            aria-hidden="true"
                          >
                            <path
                              d="M 2 14 C 22 14, 34 4, 50 4 C 66 4, 78 14, 98 14"
                              fill="none"
                              stroke="rgba(251, 191, 36, 0.85)"
                              strokeWidth="1.8"
                            />
                          </svg>
                        )}

                        <div className="cc-clip-top">
                          <span>
                            К{seg.clipIndex + 1}
                            {width >= 66 && Math.abs(speedVal - 1) > 0.05
                              ? ` • ${speedVal.toFixed(1)}×`
                              : ""}
                          </span>
                          {width >= 50 && <span className="cc-clip-dur">{dur.toFixed(1)}s</span>}
                        </div>
                        {width >= 38 && (
                          <div className="cc-clip-bottom">
                            {clip?.zone === "interior" ? "🛋️ " : "☀ "}
                            {shortLbl}
                          </div>
                        )}
                      </div>

                      {/* Direct Left & Right Pro Trim Handles when selected */}
                      {isSelected && !videoTrackLocked && props.onTrimClip && (
                        <>
                          <div
                            data-capcut-interactive="true"
                            className={`cc-trim-handle left ${trimDelta?.edge === "left" ? "dragging" : ""}`}
                            onPointerDown={(e) =>
                              startClipEdgeTrim(
                                e,
                                idx,
                                "left",
                                pxPerSec,
                                snapEnabled,
                                markers,
                                setDragLock,
                                setSnapGuide,
                              )
                            }
                            onClick={(e) => e.stopPropagation()}
                            title="Плъзни за изрязване началото на клипа"
                          >
                            {trimDelta?.edge === "left" && (
                              <span className="cc-drag-pill">
                                {trimDelta.durSec.toFixed(2)}s ({trimDelta.deltaSec >= 0 ? "+" : ""}
                                {trimDelta.deltaSec.toFixed(2)}s)
                              </span>
                            )}
                          </div>
                          <div
                            data-capcut-interactive="true"
                            className={`cc-trim-handle right ${trimDelta?.edge === "right" ? "dragging" : ""}`}
                            onPointerDown={(e) =>
                              startClipEdgeTrim(
                                e,
                                idx,
                                "right",
                                pxPerSec,
                                snapEnabled,
                                markers,
                                setDragLock,
                                setSnapGuide,
                              )
                            }
                            onClick={(e) => e.stopPropagation()}
                            title="Плъзни за изрязване края на клипа"
                          >
                            {trimDelta?.edge === "right" && (
                              <span className="cc-drag-pill">
                                {trimDelta.durSec.toFixed(2)}s ({trimDelta.deltaSec >= 0 ? "+" : ""}
                                {trimDelta.deltaSec.toFixed(2)}s)
                              </span>
                            )}
                          </div>
                        </>
                      )}
                    </div>

                    {/* Interactive Transition Diamond between consecutive clips */}
                    {idx + 1 < timeline.segments.length && width >= 26 && (
                      <ProTransitionDiamond
                        leftPx={halfW + timeline.segments[idx + 1].outStart * pxPerSec}
                        label={activeTransitionLabel}
                        active={activeSheet === "style"}
                        onClick={() => setActiveSheet("style")}
                      />
                    )}
                  </React.Fragment>
                );
              })}

              {outroEnabled && timeline.outroDurationSec > 0.05 && (
                <div
                  data-capcut-interactive="true"
                  className={`cc-clip-block zone-exterior ${isOutroAtPlayhead ? "is-active-now" : ""}`}
                  style={{
                    left: halfW + bodyDurSec * pxPerSec,
                    width: Math.max(24, timeline.outroDurationSec * pxPerSec - 2),
                  }}
                  onClick={(e) => {
                    e.stopPropagation();
                    setIsPlaying(false);
                    setSelectedSegIdx(null);
                    const nextT = Math.min(totalDurSec, bodyDurSec + 0.05);
                    playheadRef.current = nextT;
                    setPlayheadSec(nextT);
                  }}
                  title="Финална карта IS AUTO Варна"
                >
                  <div className="cc-clip-inner">
                    <div className="cc-clip-scrim" />
                    <div className="cc-clip-top">
                      <span>🏁 Outro</span>
                    </div>
                    <div className="cc-clip-bottom">IS AUTO Варна</div>
                  </div>
                </div>
              )}

              {/* CapCut '+' Add Clips Tile */}
              <button
                type="button"
                data-capcut-interactive="true"
                className="cc-add-tile"
                style={{ left: halfW + totalDurSec * pxPerSec + 8 }}
                onClick={props.onPickClips}
                title="Добави още видео клипове"
              >
                <Plus size={18} />
              </button>
            </div>

            {/* Track 2 (T): Segmented Bulgarian Subtitles / Narration Clauses */}
            {hasVoiceTrack && (
              <div
                className={`cc-track-row sub-track compact ${!subtitlesEnabled ? "is-muted-track" : ""}`}
              >
                {clipSubtitleBlocks.map((blk, bIdx) => {
                  const left = halfW + blk.startSec * pxPerSec;
                  const nextStart =
                    bIdx + 1 < clipSubtitleBlocks.length
                      ? clipSubtitleBlocks[bIdx + 1].startSec
                      : blk.endSec;
                  const rawW = Math.max(12, (blk.endSec - blk.startSec) * pxPerSec - 2);
                  const maxW = Math.max(12, (nextStart - blk.startSec) * pxPerSec - 2);
                  const width = Math.min(maxW, rawW);
                  const isNow = playheadSec >= blk.startSec && playheadSec < blk.endSec;
                  return (
                    <div
                      key={blk.id}
                      data-capcut-interactive="true"
                      className={`cc-sub-block ${isNow ? "is-active-now" : ""}`}
                      style={{ left, width, top: 2, bottom: 2, padding: width < 38 ? "0 4px" : "0 7px" }}
                      onClick={(e) => {
                        e.stopPropagation();
                        setIsPlaying(false);
                        playheadRef.current = blk.startSec + 0.02;
                        setPlayheadSec(blk.startSec + 0.02);
                        setActiveSheet("voice");
                      }}
                      title={blk.text}
                    >
                      <span className="cc-sub-idx">{blk.indexLabel}</span>
                      {width >= 44 && <span className="cc-sub-text">{blk.text}</span>}
                    </div>
                  );
                })}
              </div>
            )}

            {/* Track 3 (A1): Bulgarian Narrator Audio Waveform Envelope */}
            {hasVoiceTrack && timeline.narratorStartSec !== null && (
              <div className={`cc-track-row audio-track ${voiceTrackMuted ? "is-muted-track" : ""}`}>
                <div
                  data-capcut-interactive="true"
                  className="cc-wave-track-box is-clickable"
                  style={{
                    left: halfW + timeline.narratorStartSec * pxPerSec,
                    width: Math.max(
                      64,
                      Math.max(1.0, bodyDurSec - timeline.narratorStartSec) * pxPerSec,
                    ),
                  }}
                  onClick={() => setActiveSheet("voice")}
                  title="БГ Диктор — кликни за редакция на гласа и текста"
                >
                  <ProWaveformCanvas
                    peaks={narratorCadencePeaks}
                    durationSec={Math.max(1.0, bodyDurSec - timeline.narratorStartSec)}
                    widthPx={Math.max(
                      64,
                      Math.round(Math.max(1.0, bodyDurSec - timeline.narratorStartSec) * pxPerSec),
                    )}
                    heightPx={28}
                    accent="emerald"
                    isEstimated
                    muted={voiceTrackMuted}
                  />
                  <span className="cc-pro-wave-tag">🎙️ БГ Глас</span>
                </div>
              </div>
            )}

            {/* Track 4 (A2): Real Decoded Car Engine Sound Waveform */}
            {hasEngineTrack && engineDisplaySchedule && (
              <div
                className={`cc-track-row audio-track engine-track ${
                  !carSoundConfig.enabled ? "is-muted-track" : ""
                }`}
              >
                <div
                  data-capcut-interactive="true"
                  className="cc-engine-block cc-engine-wave-box"
                  style={{
                    left: halfW + engineDisplaySchedule.outStart * pxPerSec,
                    width: Math.max(
                      58,
                      (engineDisplaySchedule.outEnd - engineDisplaySchedule.outStart) *
                        pxPerSec,
                    ),
                  }}
                  onClick={() => setActiveSheet("engine")}
                  title="Реален звук на двигателя — кликни за FX и настройки"
                >
                  <ProWaveformCanvas
                    peaks={engineWaveformPeaks}
                    durationSec={Math.max(
                      0.5,
                      engineDisplaySchedule.outEnd - engineDisplaySchedule.outStart,
                    )}
                    widthPx={Math.max(
                      58,
                      Math.round(
                        (engineDisplaySchedule.outEnd - engineDisplaySchedule.outStart) *
                          pxPerSec,
                      ),
                    )}
                    heightPx={30}
                    accent="amber"
                    muted={!carSoundConfig.enabled}
                  />
                  <span className="cc-pro-wave-tag amber">
                    🏎️ Двигател (
                    {(engineDisplaySchedule.outEnd - engineDisplaySchedule.outStart).toFixed(
                      1,
                    )}
                    s)
                  </span>
                </div>
              </div>
            )}
          </>
        )}
      </CapCutCenterTimeline>
    ) : (
      <div style={{ padding: "14px 16px", textAlign: "center", fontSize: 12, color: "#64748b" }}>
        Добави видео клипове, за да се появи CapCut таймлайнът.
      </div>
    );

  // Sheet Contents (1 clean focused panel at a time)
  const renderSheetContent = () => {
    if (activeSheet === "clip_edit" && selectedClip) {
      const curCropX = selectedClip.manualCropXRatio ?? selectedClip.subjectCenterX ?? 0.5;
      const curCropY = selectedClip.manualCropYRatio ?? selectedClip.subjectCenterY ?? 0.52;
      const hasManualCrop =
        typeof selectedClip.manualCropXRatio === "number" ||
        typeof selectedClip.manualCropYRatio === "number";

      return (
        <>
          <div className="cc-sheet-section">
            <div className="cc-sheet-label">
              <span>Скорост на Клип #{selectedClip.clipIndex + 1}</span>
              <span style={{ color: "#fbbf24" }}>
                {selectedClip.customSpeed ? `${selectedClip.customSpeed.toFixed(2)}×` : "Авто"}
              </span>
            </div>
            <div className="cc-pill-row">
              {QUICK_SPEEDS.map((sp) => {
                const active =
                  sp.value === undefined
                    ? selectedClip.customSpeed === undefined
                    : selectedClip.customSpeed === sp.value;
                return (
                  <button
                    key={sp.label}
                    type="button"
                    className={`cc-pill-btn ${active ? "active" : ""}`}
                    onClick={() => props.onChangeClipSpeed(selectedClip.clipIndex, sp.value)}
                  >
                    {sp.label}
                  </button>
                );
              })}
            </div>
            <label className="cc-pro-slider-row" style={{ marginTop: 6 }}>
              <div className="cc-pro-slider-meta">
                <span>Плавна скорост (0.35× – 2.50×)</span>
                <strong>{(selectedClip.customSpeed ?? 1).toFixed(2)}×</strong>
              </div>
              <input
                type="range"
                min={0.35}
                max={2.5}
                step={0.05}
                value={selectedClip.customSpeed ?? 1}
                onChange={(e) =>
                  props.onChangeClipSpeed(selectedClip.clipIndex, Number(e.target.value))
                }
              />
            </label>
          </div>

          {props.onUpdateClipManualCrop && (
            <div className="cc-sheet-section">
              <div className="cc-pro-lab-card">
                <div className="cc-pro-lab-head">
                  <span className="cc-pro-lab-title">🎯 9:16 Кадриране (Pan X / Y)</span>
                  {hasManualCrop && (
                    <button
                      type="button"
                      className="cc-pro-mini-chip"
                      onClick={() =>
                        props.onUpdateClipManualCrop?.(selectedClip.clipIndex, undefined, undefined)
                      }
                    >
                      <RotateCcw size={10} /> Авто AI
                    </button>
                  )}
                </div>
                <div className="cc-pro-slider-grid">
                  <label className="cc-pro-slider-row">
                    <div className="cc-pro-slider-meta">
                      <span>Хоризонтално (X)</span>
                      <strong>{Math.round(curCropX * 100)}%</strong>
                    </div>
                    <input
                      type="range"
                      min={0.08}
                      max={0.92}
                      step={0.02}
                      value={curCropX}
                      onChange={(e) =>
                        props.onUpdateClipManualCrop?.(
                          selectedClip.clipIndex,
                          Number(e.target.value),
                          curCropY,
                        )
                      }
                    />
                  </label>
                  <label className="cc-pro-slider-row">
                    <div className="cc-pro-slider-meta">
                      <span>Вертикално (Y)</span>
                      <strong>{Math.round(curCropY * 100)}%</strong>
                    </div>
                    <input
                      type="range"
                      min={0.12}
                      max={0.88}
                      step={0.02}
                      value={curCropY}
                      onChange={(e) =>
                        props.onUpdateClipManualCrop?.(
                          selectedClip.clipIndex,
                          curCropX,
                          Number(e.target.value),
                        )
                      }
                    />
                  </label>
                </div>
              </div>
            </div>
          )}

          {props.onUpdateClipGradeOverride && (
            <div className="cc-sheet-section">
              <ProColorGradingLab
                mode="clip"
                clipOverride={selectedClip.customGradeOverride}
                clipLabel={`Клип #${selectedClip.clipIndex + 1}`}
                onChangeClip={(nextOv) =>
                  props.onUpdateClipGradeOverride?.(selectedClip.clipIndex, nextOv)
                }
                onApplyClipToAll={
                  props.onApplyClipGradeToAll
                    ? () => props.onApplyClipGradeToAll?.(selectedClip.clipIndex)
                    : undefined
                }
                compareActive={compareBeforeAfter}
                onToggleCompare={() => setCompareBeforeAfter((v) => !v)}
              />
            </div>
          )}

          <div className="cc-sheet-section">
            <div className="cc-sheet-label">Какво се вижда в клипа (HUD надпис)</div>
            <select
              className="cc-select"
              value={
                selectedClip.shotTag ||
                (selectedClip.zone === "interior" ? "int_cockpit" : "ext_front_34")
              }
              onChange={(e) =>
                props.onChangeClipShotTag(selectedClip, e.target.value as PhotoShotTag)
              }
            >
              {QUICK_SHOT_TAGS.map((opt) => (
                <option key={opt.tag} value={opt.tag}>
                  {opt.label}
                </option>
              ))}
            </select>
            <label className="cc-toggle-row" style={{ marginTop: 4 }}>
              <span>Включен във финалния монтаж</span>
              <input
                type="checkbox"
                checked={selectedClip.included}
                onChange={() => props.onToggleClipInclude(selectedClip)}
              />
            </label>
            <div className="cc-pill-row">
              <button
                type="button"
                className="cc-pill-btn active"
                onClick={() => props.onOpenClipTrim(selectedClip.clipIndex)}
              >
                <Scissors size={13} /> Отвори точен тример
              </button>
              {props.onDuplicateClip && (
                <button
                  type="button"
                  className="cc-pill-btn"
                  onClick={() => props.onDuplicateClip?.(selectedClip.clipIndex)}
                >
                  <Copy size={13} /> Дублирай
                </button>
              )}
              <button
                type="button"
                className="cc-pill-btn"
                onClick={() => props.onUseClipAsCarSound(selectedClip)}
              >
                <Gauge size={13} /> Използвай звука като двигател
              </button>
            </div>
          </div>
        </>
      );
    }

    if (activeSheet === "mixer") {
      return (
        <div className="cc-sheet-section">
          <ProAudioMixerPanel
            voiceConfig={voiceConfig}
            onSetVoiceConfig={props.onSetVoiceConfig}
            carSoundConfig={carSoundConfig}
            hasCarSound={Boolean(carSoundRawBuffer)}
            onSetCarSoundConfig={props.onSetCarSoundConfig}
            onAuditionVoice={props.onAuditionVoice}
            onAuditionEngine={() => props.onAuditionCarSound("fx")}
            voiceBusy={voiceAuditionState === "synthesizing"}
          />
        </div>
      );
    }

    if (activeSheet === "clips") {
      return (
        <>
          <div className="cc-sheet-section">
            <button type="button" className="cc-cta-btn" onClick={props.onPickClips}>
              <Upload size={15} /> + Добави видео клипове
            </button>
            {clips.length > 0 && (
              <div className="cc-pill-row">
                <button
                  type="button"
                  className="cc-pill-btn"
                  disabled={smartTrimBusy}
                  onClick={props.onSmartAutoTrimAll}
                >
                  <Scissors size={13} /> {smartTrimBusy ? "Реже..." : "Авто-изрежи най-доброто"}
                </button>
                {clips.length >= 2 && (
                  <button
                    type="button"
                    className="cc-pill-btn"
                    onClick={props.onSortExteriorToInterior}
                  >
                    <Sparkles size={13} /> Екст. → Инт.
                  </button>
                )}
                <button
                  type="button"
                  className="cc-pill-btn"
                  style={{ color: "#fca5a5" }}
                  onClick={props.onClearAllClips}
                >
                  <Trash2 size={13} /> Изчисти
                </button>
              </div>
            )}
          </div>

          {clips.length > 0 && (
            <div className="cc-sheet-section">
              <div className="cc-sheet-label">Всички клипове ({clips.length})</div>
              <div className="cc-car-list">
                {clips.map((c, idx) => (
                  <div key={c.clipId} className="cc-car-item" style={{ opacity: c.included ? 1 : 0.45 }}>
                    {c.thumbDataUrl && <img src={c.thumbDataUrl} alt="" className="cc-car-thumb" />}
                    <div className="cc-car-info">
                      <div className="cc-car-name">
                        #{idx + 1} • {c.zone === "interior" ? "🛋️ Интериор" : "☀ Екстериор"}
                      </div>
                      <div className="cc-car-price">
                        {c.trimStartSec.toFixed(1)}s–{c.trimEndSec.toFixed(1)}s •{" "}
                        {c.exactBadgeBg || c.filename}
                      </div>
                    </div>
                    <button
                      type="button"
                      className="cc-pill-btn"
                      style={{ padding: "5px 7px", fontSize: 11 }}
                      onClick={() => props.onOpenClipTrim(c.clipIndex)}
                    >
                      <Scissors size={12} />
                    </button>
                    <button
                      type="button"
                      className="cc-pill-btn"
                      style={{ padding: "5px 7px", fontSize: 11 }}
                      onClick={() => props.onToggleClipInclude(c)}
                    >
                      {c.included ? "✓" : "✕"}
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}
        </>
      );
    }

    if (activeSheet === "voice") {
      return (
        <>
          <div className="cc-sheet-section">
            <div className="cc-sheet-label">Режим на озвучаване</div>
            <div className="cc-pill-row">
              {(
                [
                  ["tts_only", "🎙️ Премиум БГ TTS"],
                  ["smart_human_first", "🤖 Авто (TTS + Човек)"],
                  ["human_only", "🗣️ Само човек от видеото"],
                ] as const
              ).map(([m, lbl]) => (
                <button
                  key={m}
                  type="button"
                  className={`cc-pill-btn ${voiceConfig.mode === m ? "active" : ""}`}
                  onClick={() => props.onSetVoiceConfig((p) => ({ ...p, mode: m }))}
                >
                  {lbl}
                </button>
              ))}
            </div>
          </div>

          {voiceConfig.mode !== "human_only" && (
            <div className="cc-sheet-section">
              <div className="cc-sheet-label">
                <span>Дикторски текст</span>
                <div style={{ display: "flex", gap: 5 }}>
                  <button
                    type="button"
                    className="cc-pill-btn"
                    style={{ padding: "4px 8px", fontSize: 11 }}
                    disabled={generatingAiScript || rendering}
                    onClick={props.onGenerateAiScript}
                  >
                    <Wand2 size={12} /> {generatingAiScript ? "Пише..." : "✨ AI Текст"}
                  </button>
                  <button
                    type="button"
                    className={`cc-pill-btn ${voiceAuditionState === "playing" ? "active" : ""}`}
                    style={{ padding: "4px 8px", fontSize: 11 }}
                    disabled={voiceAuditionState === "synthesizing" || !voiceoverText.trim()}
                    onClick={props.onAuditionVoice}
                  >
                    <Volume2 size={12} />{" "}
                    {voiceAuditionState === "synthesizing"
                      ? "..."
                      : voiceAuditionState === "playing"
                        ? "Спри"
                        : "Чуй"}
                  </button>
                </div>
              </div>
              <textarea
                className="cc-textarea"
                rows={5}
                value={voiceoverText}
                onChange={(e) => props.onEditVoiceover(e.target.value)}
                placeholder="Напиши или генерирай с AI дикторския текст..."
              />
              {includedClipsCount > 0 && (
                <div className="cc-pill-row">
                  <button
                    type="button"
                    className="cc-pill-btn"
                    disabled={!voiceoverText.trim()}
                    onClick={props.onAlignTextToClips}
                  >
                    <Sparkles size={12} /> Подравни към клиповете
                  </button>
                  <button
                    type="button"
                    className="cc-pill-btn"
                    disabled={!voiceoverText.trim()}
                    onClick={props.onBuildShotPlan}
                  >
                    🎬 {isShotPlanActive && shotPlan ? `План (${shotPlan.length})` : "Сценарий по кадри"}
                  </button>
                </div>
              )}
              {isShotPlanActive && shotPlan && shotPlan.length > 0 && (
                <div style={{ display: "flex", flexDirection: "column", gap: 5, marginTop: 4 }}>
                  {shotPlan.map((row, rIdx) => (
                    <button
                      key={rIdx}
                      type="button"
                      className="cc-car-item"
                      onClick={() => props.onOpenShotTrimModal(rIdx)}
                    >
                      <div className="cc-car-info">
                        <div className="cc-car-name">Кадър #{rIdx + 1}</div>
                        <div className="cc-car-price" style={{ whiteSpace: "normal" }}>
                          {row.text || "🏎️ Звук на двигателя"}
                        </div>
                      </div>
                      <Scissors size={13} style={{ color: "#94a3b8" }} />
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
        </>
      );
    }

    if (activeSheet === "engine") {
      return (
        <>
          <div className="cc-sheet-section">
            <button
              type="button"
              className="cc-cta-btn secondary"
              disabled={carSoundLoading}
              onClick={props.onPickCarSound}
            >
              <Gauge size={15} />{" "}
              {carSoundLoading
                ? "Зареждане на звука..."
                : carSoundRawBuffer
                  ? "Смени аудиото на двигателя"
                  : "Качи звук на двигателя (MP4/M4A/WAV)"}
            </button>
            {carSoundRawBuffer && (
              <>
                <label className="cc-toggle-row">
                  <span>Включи звук на двигателя в началото</span>
                  <input
                    type="checkbox"
                    checked={carSoundConfig.enabled}
                    onChange={(e) =>
                      props.onSetCarSoundConfig((p) => ({ ...p, enabled: e.target.checked }))
                    }
                  />
                </label>
                <div className="cc-pill-row">
                  <button
                    type="button"
                    className={`cc-pill-btn ${auditionState === "fx" ? "active" : ""}`}
                    onClick={() => props.onAuditionCarSound("fx")}
                  >
                    <Volume2 size={13} /> {auditionState === "fx" ? "Спри FX" : "Чуй FX звук"}
                  </button>
                  <button
                    type="button"
                    className={`cc-pill-btn ${auditionState === "raw" ? "active" : ""}`}
                    onClick={() => props.onAuditionCarSound("raw")}
                  >
                    Чуй оригинал
                  </button>
                </div>
                <div className="cc-sheet-label">Звуков пресет</div>
                <div className="cc-pill-row">
                  {ENGINE_PRESETS.map((pr) => (
                    <button
                      key={pr.id}
                      type="button"
                      className={`cc-pill-btn ${carSoundConfig.preset === pr.id ? "active" : ""}`}
                      onClick={() =>
                        props.onSetCarSoundConfig((p) => ({ ...p, preset: pr.id }))
                      }
                    >
                      {pr.label}
                    </button>
                  ))}
                </div>
              </>
            )}
          </div>
        </>
      );
    }

    if (activeSheet === "style") {
      return (
        <>
          <div className="cc-sheet-section">
            <ProBrandPresetsPanel
              onApplyPreset={handleApplyBrandPreset}
              onBuildCurrentSnapshot={(nameBg) => ({
                id: `custom_${Date.now().toString(36)}`,
                nameBg,
                descBg: "Потребителски IS AUTO видео шаблон",
                badge: "⭐",
                colorGrade: { ...colorGrade },
                proEdit: {
                  transitionPack: proEdit.transitionPack,
                  captionStyle: proEdit.captionStyle,
                  stabilizationMode: proEdit.stabilizationMode,
                  overlayLayout: { ...normClipOverlayLayout },
                },
                speedRampsEnabled,
              })}
            />
          </div>

          <div className="cc-sheet-section">
            <div className="cc-sheet-label">Цветови филтър (Pro Color Grading)</div>
            <div className="cc-pill-row">
              {PRESET_LIST.map((pid) => {
                const spec = COLOR_GRADE_PRESETS[pid];
                return (
                  <button
                    key={pid}
                    type="button"
                    className={`cc-pill-btn ${colorGrade.preset === pid ? "active" : ""}`}
                    onClick={() => props.onSetColorGrade((p) => ({ ...p, preset: pid }))}
                  >
                    {spec?.nameBg || pid}
                  </button>
                );
              })}
            </div>
            <div style={{ marginTop: 8 }}>
              <ProColorGradingLab
                mode="global"
                colorGrade={colorGrade}
                onChangeGlobal={(patch) => props.onSetColorGrade((p) => ({ ...p, ...patch }))}
                compareActive={compareBeforeAfter}
                onToggleCompare={() => setCompareBeforeAfter((v) => !v)}
              />
            </div>
          </div>

          <div className="cc-sheet-section">
            <div className="cc-sheet-label">Стабилизатор на видеото</div>
            <div className="cc-pill-row">
              {(["off", "smooth", "gimbal", "cinema_pro", "tripod_lock"] as VideoStabilizationMode[]).map(
                (m) => {
                  const spec = VIDEO_STABILIZATION_SPECS[m];
                  return (
                    <button
                      key={m}
                      type="button"
                      className={`cc-pill-btn ${proEdit.stabilizationMode === m ? "active" : ""}`}
                      onClick={() =>
                        props.onSetProEdit((prev) => ({
                          ...prev,
                          stabilizationMode: m,
                          ...(m !== "off"
                            ? {
                                stabilizationStrength: spec.recommendedStrength,
                                stabilizationMaxCropPct: spec.recommendedMaxCropPct,
                                stabilizationHorizonLock: spec.defaultHorizonLock,
                              }
                            : {}),
                        }))
                      }
                    >
                      {spec.nameBg}
                    </button>
                  );
                },
              )}
            </div>
          </div>

          <div className="cc-sheet-section">
            <div className="cc-sheet-label">Преходи & Стил субтитри</div>
            <div className="cc-pill-row">
              {(Object.keys(PRO_TRANSITION_PACK_SPECS) as ProTransitionPackId[]).map((tid) => (
                <button
                  key={tid}
                  type="button"
                  className={`cc-pill-btn ${proEdit.transitionPack === tid ? "active" : ""}`}
                  onClick={() => props.onSetProEdit((p) => ({ ...p, transitionPack: tid }))}
                >
                  {PRO_TRANSITION_PACK_SPECS[tid].nameBg}
                </button>
              ))}
            </div>
            <div className="cc-pill-row">
              {(Object.keys(TIKTOK_CAPTION_STYLE_SPECS) as TikTokCaptionStyleId[]).map((cid) => (
                <button
                  key={cid}
                  type="button"
                  className={`cc-pill-btn ${proEdit.captionStyle === cid ? "active" : ""}`}
                  onClick={() => props.onSetProEdit((p) => ({ ...p, captionStyle: cid }))}
                >
                  {TIKTOK_CAPTION_STYLE_SPECS[cid].nameBg}
                </button>
              ))}
            </div>
          </div>

          <div className="cc-sheet-section">
            <div className="cc-sheet-label">Елементи във видеото</div>
            <label className="cc-toggle-row">
              <span>⚡ Cinema Speed Ramps & преходи</span>
              <input
                type="checkbox"
                checked={speedRampsEnabled}
                onChange={(e) => props.onSetSpeedRampsEnabled(e.target.checked)}
              />
            </label>
            <label className="cc-toggle-row">
              <span>Динамични БГ субтитри</span>
              <input
                type="checkbox"
                checked={subtitlesEnabled}
                onChange={(e) => props.onSetSubtitlesEnabled(e.target.checked)}
              />
            </label>
            <label className="cc-toggle-row">
              <span>IS AUTO брандинг, цена & лизинг</span>
              <input
                type="checkbox"
                checked={brandingEnabled}
                onChange={(e) => props.onSetBrandingEnabled(e.target.checked)}
              />
            </label>
            <label className="cc-toggle-row">
              <span>Горен индикатор (Екстериор / Интериор)</span>
              <input
                type="checkbox"
                checked={zoneIndicatorEnabled}
                onChange={(e) => props.onSetZoneIndicatorEnabled(e.target.checked)}
              />
            </label>
            <label className="cc-toggle-row">
              <span>Финално IS AUTO Outro</span>
              <input
                type="checkbox"
                checked={outroEnabled}
                onChange={(e) => props.onSetOutroEnabled(e.target.checked)}
              />
            </label>
          </div>

          <div className="cc-sheet-section">
            <OverlayLayoutControls
              value={proEdit.overlayLayout}
              defaultLayout={DEFAULT_CLIP_OVERLAY_LAYOUT}
              onChange={updateOverlayLayout}
              onReset={() => updateOverlayLayout({ ...DEFAULT_CLIP_OVERLAY_LAYOUT })}
              dragModeActive={dragLayoutMode}
              onToggleDragMode={() => {
                setDragLayoutMode((v) => !v);
                setActiveSheet(null);
              }}
            />
          </div>
        </>
      );
    }

    if (activeSheet === "car") {
      return (
        <>
          <div className="cc-sheet-section">
            <button
              type="button"
              className="cc-cta-btn secondary"
              disabled={matchingCar || clips.length === 0}
              onClick={props.onAutoIdentifyCar}
            >
              <Wand2 size={14} /> {matchingCar ? "AI анализира..." : "✨ AI Разпознай колата от клиповете"}
            </button>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 110px", gap: 6 }}>
              <input
                type="text"
                className="cc-input"
                placeholder="Модел (напр. BMW X5)"
                value={customTitle}
                onChange={(e) => props.onSetCustomTitle(e.target.value)}
              />
              <input
                type="number"
                className="cc-input"
                placeholder="Цена €"
                value={customPriceEur || ""}
                onChange={(e) => props.onSetCustomPriceEur(Number(e.target.value) || 0)}
              />
            </div>
          </div>

          <div className="cc-sheet-section">
            <input
              type="text"
              className="cc-input"
              placeholder={`Търси кола сред ${inventory.length} обяви...`}
              value={carSearch}
              onChange={(e) => setCarSearch(e.target.value)}
            />
            <div className="cc-car-list">
              {filteredCars.map((c) => {
                const cover = c.photos.find((p) => p.zone === "exterior" && !p.excluded) || c.photos[0];
                return (
                  <button
                    key={c.id}
                    type="button"
                    className={`cc-car-item ${selectedCar?.id === c.id ? "selected" : ""}`}
                    onClick={() => {
                      props.onSelectCar(c);
                      setActiveSheet(null);
                    }}
                  >
                    {cover && (
                      <img src={cover.localPreviewUrl || cover.url} alt="" className="cc-car-thumb" />
                    )}
                    <div className="cc-car-info">
                      <div className="cc-car-name">{c.title}</div>
                      <div className="cc-car-price">{c.priceText}</div>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        </>
      );
    }

    if (activeSheet === "export") {
      const preExportChecks = evaluateClipPreExportChecks({
        includedClipsCount,
        totalDurationSec: totalDurSec,
        hasTitle: Boolean((customTitle || selectedCar?.title || "").trim()),
        priceEur: customPriceEur || selectedCar?.priceEur || 0,
        voiceMode: voiceConfig.mode,
        aiVoiceChoice: voiceConfig.aiVoiceChoice,
        voiceoverText,
        carSoundEnabled: carSoundConfig.enabled,
        hasCarSoundBuffer: Boolean(carSoundRawBuffer),
        brandingEnabled,
        subtitlesEnabled,
        targetFps,
      });

      return (
        <>
          <div className="cc-sheet-section">
            <ProPreExportChecklist
              checks={preExportChecks}
              onFixAction={(id) => setActiveSheet(id as ClipSheetId)}
            />
          </div>

          <div className="cc-sheet-section">
            <ProCoverPickerCard
              coverDataUrl={capturedCover?.dataUrl || null}
              busy={capturingCover}
              onCaptureCurrentFrame={() => void handleCaptureClipCover()}
              onDownloadCover={
                capturedCover
                  ? () =>
                      void downloadMediaSafely({
                        kind: "cover",
                        blob: capturedCover.blob,
                        url: capturedCover.dataUrl,
                        fileName: capturedCover.filename,
                        ext: "jpg",
                        mimeType: "image/jpeg",
                      })
                  : undefined
              }
            />
          </div>

          <div className="cc-sheet-section">
            <div className="cc-sheet-label">Качество 1080×1920</div>
            <div className="cc-pill-row">
              <button
                type="button"
                className={`cc-pill-btn ${targetFps === 60 ? "active" : ""}`}
                disabled={rendering}
                onClick={() => props.onSetTargetFps(60)}
              >
                ⚡ 60 FPS Cinema
              </button>
              <button
                type="button"
                className={`cc-pill-btn ${targetFps === 30 ? "active" : ""}`}
                disabled={rendering}
                onClick={() => props.onSetTargetFps(30)}
              >
                30 FPS HD
              </button>
            </div>
          </div>

          <div className="cc-sheet-section">
            <button
              type="button"
              className="cc-cta-btn"
              disabled={rendering || includedClipsCount === 0 || timeline.segments.length === 0}
              onClick={props.onStartRender}
            >
              <Film size={16} />
              {rendering
                ? `Рендиране (${renderPct}%)...`
                : `Експортирай 1080×1920 • ${targetFps} FPS (${includedClipsCount} клипа)`}
            </button>
            {rendering && (
              <button type="button" className="cc-cta-btn danger" onClick={props.onCancelRender}>
                <Square size={14} /> Спри рендирането
              </button>
            )}
          </div>

          {renderResult && (
            <div className="cc-sheet-section">
              <div className="cc-sheet-label" style={{ color: "#4ade80" }}>
                <span style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
                  <CheckCircle2 size={14} /> Готово ({renderResult.durationSec.toFixed(1)}s •{" "}
                  {renderResult.sizeMb} MB)
                </span>
              </div>
              <button
                type="button"
                className="cc-cta-btn emerald"
                onClick={(e) =>
                  void downloadMediaSafely(
                    {
                      kind: "video",
                      jobId: renderResult.jobId,
                      blob: renderResult.blob,
                      url: renderResult.url,
                      ext: renderResult.ext,
                      mimeType: renderResult.ext === "webm" ? "video/webm" : "video/mp4",
                      fileName: `IS_AUTO_${customTitle || "video"}`,
                    },
                    e,
                  )
                }
              >
                <Download size={15} /> Изтегли {renderResult.ext.toUpperCase()}
              </button>
              {socialCaption && (
                <button
                  type="button"
                  className="cc-cta-btn secondary"
                  onClick={props.onCopyCaption}
                >
                  {copiedCaption ? <Check size={14} /> : <Copy size={14} />}
                  {copiedCaption ? "Копиран пост за TikTok/Reels!" : "Копирай TikTok / Reels пост"}
                </button>
              )}
              <button
                type="button"
                className="cc-cta-btn danger"
                onClick={props.onDeleteRenderedVideo}
              >
                <Trash2 size={14} /> Изтрий това видео
              </button>
            </div>
          )}

          <div className="cc-sheet-section">
            <div style={{ display: "flex", gap: 6 }}>
              <button
                type="button"
                className="cc-cta-btn secondary"
                style={{ fontSize: 12, padding: "8px 10px" }}
                onClick={props.onResetStudio}
              >
                <RotateCcw size={13} /> Нулирай
              </button>
              {readyDownloadsCount > 0 && (
                <button
                  type="button"
                  className="cc-cta-btn danger"
                  style={{ fontSize: 12, padding: "8px 10px" }}
                  onClick={props.onClearAllDownloads}
                >
                  <Trash2 size={13} /> Изчисти ({readyDownloadsCount})
                </button>
              )}
            </div>
          </div>
        </>
      );
    }

    return null;
  };

  return (
    <CapCutEditorShell
      title={customTitle || selectedCar?.title || "Нов видео монтаж"}
      subtitle={
        includedClipsCount > 0
          ? `${includedClipsCount} клипа • ${totalDurSec.toFixed(1)}s`
          : "Добави клипове"
      }
      onTitleClick={() => setActiveSheet(activeSheet === "car" ? null : "car")}
      qualityPill={`1080p • ${targetFps}`}
      onQualityClick={() => setActiveSheet("export")}
      exportLabel={rendering ? `${renderPct}%` : "Експорт"}
      exportBusy={rendering}
      exportProgress={renderPct}
      exportDisabled={includedClipsCount === 0 || timeline.segments.length === 0}
      onExportClick={() => setActiveSheet("export")}
      onSwitchToClassic={props.onSwitchToClassic}
      statusBanner={statusBanner}
      stage={stage}
      stageFloatingRight={stageFloatingRight}
      transport={{
        currentTimeSec: playheadSec,
        durationSec: totalDurSec,
        isPlaying,
        onTogglePlay: handleTogglePlay,
        playDisabled: timeline.segments.length === 0,
        fps: targetFps,
        onStepFrame: (dir) => {
          setIsPlaying(false);
          const step = 1 / Math.max(24, targetFps || 30);
          const next = Math.max(0, Math.min(totalDurSec, Number((playheadRef.current + dir * step).toFixed(3))));
          playheadRef.current = next;
          setPlayheadSec(next);
        },
        playbackRate,
        onCyclePlaybackRate: () => {
          const rates = [0.5, 1, 1.5, 2];
          const idx = rates.indexOf(playbackRate);
          setPlaybackRate(rates[(idx + 1) % rates.length]);
        },
        onSplitAtPlayhead: props.onSplitClipAtTime ? handleSplitPlayheadClip : undefined,
        canSplitAtPlayhead: Boolean(splitCandidate),
        onDeleteSelected: selectedClip
          ? () => {
              props.onRemoveClip(selectedClip.clipIndex);
              setSelectedSegIdx(null);
            }
          : undefined,
        canDeleteSelected: Boolean(selectedClip && !videoTrackLocked),
        canUndo: Boolean(props.canUndo),
        canRedo: Boolean(props.canRedo),
        onUndo: props.onUndo,
        onRedo: props.onRedo,
        onJumpPrevCut:
          timeline.segments.length > 0
            ? () => {
                setIsPlaying(false);
                if (isOutroAtPlayhead) {
                  const lastIdx = timeline.segments.length - 1;
                  const seg = timeline.segments[lastIdx];
                  if (seg) {
                    setSelectedSegIdx(lastIdx);
                    const nextT = seg.outStart + 0.02;
                    playheadRef.current = nextT;
                    setPlayheadSec(nextT);
                  }
                  return;
                }
                const curSeg = activeSeg;
                const targetIdx =
                  curSeg && playheadSec - curSeg.outStart > 0.4
                    ? activeSegIndex
                    : Math.max(0, activeSegIndex - 1);
                const seg = timeline.segments[targetIdx];
                if (seg) {
                  setSelectedSegIdx(targetIdx);
                  const nextT = seg.outStart + 0.02;
                  playheadRef.current = nextT;
                  setPlayheadSec(nextT);
                }
              }
            : undefined,
        onJumpNextCut:
          timeline.segments.length > 1
            ? () => {
                setIsPlaying(false);
                const targetIdx = Math.min(timeline.segments.length - 1, activeSegIndex + 1);
                const seg = timeline.segments[targetIdx];
                if (seg) {
                  setSelectedSegIdx(targetIdx);
                  const nextT = seg.outStart + 0.02;
                  playheadRef.current = nextT;
                  setPlayheadSec(nextT);
                }
              }
            : undefined,
        canJumpPrev: isOutroAtPlayhead || activeSegIndex > 0 || (activeSeg ? playheadSec - activeSeg.outStart > 0.4 : false),
        canJumpNext: !isOutroAtPlayhead && activeSegIndex >= 0 && activeSegIndex < timeline.segments.length - 1,
        extraLeft:
          voiceoverText.trim() && voiceConfig.mode !== "human_only" ? (
            <button
              type="button"
              className="cc-stage-chip"
              style={{ height: 26, fontSize: 11 }}
              disabled={voiceAuditionState === "synthesizing"}
              onClick={props.onAuditionVoice}
            >
              <Volume2 size={12} />{" "}
              {voiceAuditionState === "synthesizing"
                ? "..."
                : voiceAuditionState === "playing"
                  ? "Спри"
                  : "Глас"}
            </button>
          ) : null,
        extraRight:
          includedClipsCount > 0 ? (
            <button
              type="button"
              className="cc-transport-icon-btn"
              onClick={props.onOpenFullPlayer}
              title="Отвори целия синхронизиран плеър"
            >
              <Maximize2 size={15} />
            </button>
          ) : null,
      }}
      timeline={timelineNode}
      primaryTools={primaryTools}
      contextualTools={contextualTools}
      selectionLabel={selectedClip ? `Клип #${selectedClip.clipIndex + 1}` : undefined}
      onClearSelection={() => setSelectedSegIdx(null)}
      activeSheetId={activeSheet}
      activeSheetTitle={activeSheet ? sheetTitleMap[activeSheet] : undefined}
      onSelectSheet={(id) => setActiveSheet(id as ClipSheetId)}
      sheetContent={renderSheetContent()}
    />
  );
};
