import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeftRight,
  Car,
  Check,
  CheckCircle2,
  Cloud,
  Copy,
  Cpu,
  Download,
  Film,
  Image as ImageIcon,
  Link2,
  Mic,
  Pause,
  Pencil,
  Play,
  RefreshCw,
  RotateCcw,
  Scissors,
  Send,
  Sliders,
  Sparkles,
  Square,
  Trash2,
  Type,
  Volume2,
  Wind,
} from "lucide-react";
import type {
  BrandingConfig,
  GeminiTextModelChoice,
  HalalAmbienceMode,
  HalalAudioLevel,
  PhotoShotTag,
  PhotoZone,
  RenderedVideoJob,
  ScriptSegment,
  StudioSettings,
  TtsEngineType,
  VideoAspectRatio,
  VideoFramingMode,
} from "../../shared/types";
import type { ScriptHookMeta, ScriptStylePreset, SyncedTimelineSlot } from "../../shared/script-sync";
import {
  formatBulgarianVideoAddress,
  formatShortZoneBadge,
  PHOTO_SHOT_LABELS_BG,
} from "../../shared/photo-shot-tags";
import { calculateCarLeasingQuote } from "../../shared/leasing-calculator";
import {
  DEFAULT_PHOTO_OVERLAY_LAYOUT,
  normalizeVideoOverlayLayout,
  resolvePhotoVideoOverlayLayout,
  type VideoOverlayLayoutConfig,
} from "../../shared/video-overlay-layout";
import type { ClientCarListing, ClientCarPhoto } from "../api";
import type { PendingLocalGitHubCloudJob } from "../github-cloud-render-client";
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
  ProTransitionDiamond,
  ProWaveformCanvas,
  type ProMinimapSegment,
  type ProTimelineTrackDef,
} from "./ProTimelineWidgets";
import {
  ProBrandPresetsPanel,
  ProCompositionGridOverlay,
  ProCoverPickerCard,
  ProPreExportChecklist,
} from "./ProEditorPanels";
import {
  evaluatePhotoPreExportChecks,
  type ProBrandStylePreset,
} from "../../shared/pro-editor-presets";
import { captureProCoverFrame } from "../pro-cover-generator";
import {
  computeSlotSplitWordCountAtTime,
  findMagneticSnapTarget,
  synthesizeTextCadencePeaks,
  type TimelineSnapCandidate,
} from "../../shared/pro-timeline-utils";
import {
  OverlayLayoutControls,
  StageOverlayDragLayer,
  type StageDragHandleItem,
} from "./OverlayLayoutControls";

const EXTERIOR_TAGS: Array<{ tag: PhotoShotTag; shortBg: string }> = (
  Object.entries(PHOTO_SHOT_LABELS_BG) as Array<[PhotoShotTag, string]>
)
  .filter(([tag]) => tag.startsWith("ext_"))
  .map(([tag, full]) => ({ tag, shortBg: full.replace(/^Екстериор\s*•\s*/i, "") }));

const INTERIOR_TAGS: Array<{ tag: PhotoShotTag; shortBg: string }> = (
  Object.entries(PHOTO_SHOT_LABELS_BG) as Array<[PhotoShotTag, string]>
)
  .filter(([tag]) => tag.startsWith("int_"))
  .map(([tag, full]) => ({ tag, shortBg: full.replace(/^Интериор\s*•\s*/i, "") }));

export interface PhotoCapCutStudioProps {
  car: ClientCarListing;
  allCars: ClientCarListing[];
  settings: StudioSettings;
  segments: ScriptSegment[];
  slots: SyncedTimelineSlot[];
  totalDurationSec: number;
  currentTimeSec: number;
  isPlaying: boolean;
  hasSyncedVoiceAudio: boolean;
  voiceWaveformPeaks?: number[];
  voicePreviewMuted?: boolean;
  loadingVoicePreview: boolean;
  selectedSlotIndex: number;
  activeMonitorSlot: SyncedTimelineSlot | null;
  activeMonitorPhotoSrc: string;
  activeMonitorBadgeText: string;
  monitorKenBurnsScale: number;
  activeSubtitlePhrase: { startSec: number; endSec: number; words: Array<{ word: string; start: number; end: number }> } | null;
  aspectRatio: VideoAspectRatio;
  framingMode: VideoFramingMode;
  targetFps: 30 | 60;
  ttsEngine: TtsEngineType;
  geminiVoiceName: string;
  elevenLabsVoiceId: string;
  branding: BrandingConfig;
  activePreset: ScriptStylePreset;
  activeHookMeta?: ScriptHookMeta | null;
  loadingScript: boolean;
  reanalyzingPhotos: boolean;
  hasAnyManualOverrides: boolean;
  canUndo: boolean;
  canRedo: boolean;
  rendering: boolean;
  renderPct: number;
  renderStatusMsg: string;
  renderLocation: "cloud_24_7" | "local_device";
  cloud24x7Ready: boolean;
  cloudDetachedSafely: boolean;
  pendingCloudPhotoJobs: PendingLocalGitHubCloudJob[];
  checkingCloudNow: boolean;
  activeJob: RenderedVideoJob | null;
  showRenderedVideoInMonitor: boolean;
  publishing: boolean;
  feedback: { type: "success" | "error" | "info"; text: string } | null;
  apiKeyDraft: string;
  editingApiKey: boolean;
  readyDownloadsCount: number;
  getThumbSrc: (photo: ClientCarPhoto) => string;
  onSwitchToClassic: () => void;
  onSelectCar: (car: ClientCarListing) => void;
  onSetMonitorMode: (mode: "timeline" | "rendered") => void;
  onSeek: (timeSec: number, opts?: { fromScrub?: boolean; keepPlaying?: boolean }) => void;
  onTogglePlay: () => void;
  onPlayWithVoice: () => void;
  onToggleVoicePreviewMute?: () => void;
  onSelectSlot: (slotIndex: number, seekToStart?: boolean) => void;
  onPinSlotPhoto: (segmentId: string, pinKey: string, photoId: string | null) => void;
  onShiftSlotBoundary: (segmentId: string, pinKey: string, nextShiftSec: number, opts?: { recordUndo?: boolean }) => void;
  onSplitSlot: (segmentId: string, pinKey: string, wordCount: number, splitWordIndex?: number) => void;
  onMergeSlotWithNext: (segmentId: string, pinKey: string, parentKey?: string, nextParentKey?: string) => void;
  onEditSlotClauseText: (segmentId: string, oldText: string, newText: string, parentKey?: string) => void;
  onRemoveSlotClause: (segmentId: string, clauseText: string) => void;
  onSetSlotBadgeOverride: (segmentId: string, pinKey: string, badge: string | null) => void;
  onUpdatePhotoShotTag: (photo: ClientCarPhoto, nextTag: PhotoShotTag) => void;
  onSwapPhotoZone: (photo: ClientCarPhoto) => void;
  onTogglePhotoExclude: (photo: ClientCarPhoto) => void;
  onReanalyzePhotosExact: () => void;
  onRegenerateScript: (preset: ScriptStylePreset, modelOverride?: GeminiTextModelChoice) => void;
  onAddSegment: (zone: PhotoZone) => void;
  onSegmentTextChange: (segId: string, newText: string) => void;
  onUndo: () => void;
  onRedo: () => void;
  onResetAllManualOverrides: () => void;
  onSetAspectRatio: (ar: VideoAspectRatio) => void;
  onSetFramingMode: (fm: VideoFramingMode) => void;
  onSetTargetFps: (fps: 30 | 60) => void;
  onChangeTtsEngine: (engine: TtsEngineType) => void;
  onChangeGeminiVoice: (voice: string) => void;
  onChangeElevenLabsVoice: (voiceId: string) => void;
  onSetApiKeyDraft: (val: string) => void;
  onSetEditingApiKey: (editing: boolean) => void;
  onSaveInlineApiKey: () => void;
  onUpdateBranding: (patch: Partial<BrandingConfig>) => void;
  onPreviewHalalAudio: () => void;
  onSetRenderLocation: (loc: "cloud_24_7" | "local_device") => void;
  onCheckCloudNow: () => void;
  onRenderVideo: () => void;
  onCancelRender: () => void;
  onPublishActiveJob: () => void;
  onDeleteActiveJob?: () => void;
  onResetStudio?: () => void;
  onClearAllDownloads?: () => void;
}

type PhotoSheetId =
  | "replace_photo"
  | "text"
  | "voice"
  | "style"
  | "car"
  | "export"
  | null;

export const PhotoCapCutStudio: React.FC<PhotoCapCutStudioProps> = (props) => {
  const {
    car,
    allCars,
    settings,
    segments,
    slots,
    totalDurationSec,
    currentTimeSec,
    isPlaying,
    hasSyncedVoiceAudio,
    voiceWaveformPeaks = [],
    loadingVoicePreview,
    selectedSlotIndex,
    activeMonitorSlot,
    activeMonitorPhotoSrc,
    activeMonitorBadgeText,
    monitorKenBurnsScale,
    activeSubtitlePhrase,
    aspectRatio,
    framingMode,
    targetFps,
    ttsEngine,
    geminiVoiceName,
    elevenLabsVoiceId,
    branding,
    activePreset,
    activeHookMeta,
    loadingScript,
    reanalyzingPhotos,
    hasAnyManualOverrides,
    canUndo,
    canRedo,
    rendering,
    renderPct,
    renderStatusMsg,
    renderLocation,
    cloud24x7Ready,
    cloudDetachedSafely,
    pendingCloudPhotoJobs,
    checkingCloudNow,
    activeJob,
    showRenderedVideoInMonitor,
    publishing,
    feedback,
    apiKeyDraft,
    editingApiKey,
    readyDownloadsCount,
    getThumbSrc,
  } = props;

  const [activeSheet, setActiveSheet] = useState<PhotoSheetId>(null);
  const [explicitSelection, setExplicitSelection] = useState<boolean>(false);
  const [showSafeZoneGuide, setShowSafeZoneGuide] = useTikTokSafeZoneGuide();
  const [showGridGuide, setShowGridGuide] = useCompositionGridGuide();
  const [dragLayoutMode, setDragLayoutMode] = useState<boolean>(false);
  const [photoTrackLocked, setPhotoTrackLocked] = useState<boolean>(false);
  const [localVoiceMuted, setLocalVoiceMuted] = useState<boolean>(false);
  const effectiveVoiceMuted = props.voicePreviewMuted ?? localVoiceMuted;
  const handleToggleVoiceMute = () => {
    if (props.onToggleVoicePreviewMute) {
      props.onToggleVoicePreviewMute();
    } else {
      setLocalVoiceMuted((v) => !v);
    }
  };
  const stagePhotoImgRef = useRef<HTMLImageElement | null>(null);
  const [capturedCover, setCapturedCover] = useState<{
    dataUrl: string;
    blob: Blob;
    filename: string;
  } | null>(null);
  const [capturingCover, setCapturingCover] = useState<boolean>(false);
  const [copiedCaption, setCopiedCaption] = useState<boolean>(false);
  const [photoFilter, setPhotoFilter] = useState<"all" | "exterior" | "interior">("all");
  const [carSearch, setCarSearch] = useState<string>("");
  const [clauseDraft, setClauseDraft] = useState<string>("");
  const [badgeDraft, setBadgeDraft] = useState<string>("");
  const [dragShiftInfo, setDragShiftInfo] = useState<{ idx: number; shiftSec: number } | null>(null);
  const activeDragCleanupRef = useRef<(() => void) | null>(null);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      activeDragCleanupRef.current?.();
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const photoById = useMemo(
    () => new Map<string, ClientCarPhoto>(car.photos.map((p) => [p.id, p])),
    [car.photos],
  );
  const segmentById = useMemo(
    () => new Map<string, ScriptSegment>(segments.map((s) => [s.id, s])),
    [segments],
  );

  const safeIdx = slots.length > 0 ? Math.min(slots.length - 1, Math.max(0, selectedSlotIndex)) : -1;
  const selectedSlot = safeIdx >= 0 ? slots[safeIdx] : null;
  const nextSlot = safeIdx >= 0 && safeIdx + 1 < slots.length ? slots[safeIdx + 1] : null;
  const selectedPhoto = selectedSlot ? photoById.get(selectedSlot.photoId) || null : null;
  const selectedSegment = selectedSlot ? segmentById.get(selectedSlot.segmentId) || null : null;

  useEffect(() => {
    if (!selectedSlot) {
      setClauseDraft("");
      setBadgeDraft("");
      return;
    }
    setClauseDraft(selectedSlot.spokenClause);
    const shortDefault = selectedPhoto
      ? formatShortZoneBadge(
          selectedPhoto.zone,
          selectedPhoto.shotTag,
          selectedSlot.customBadgeBg || selectedPhoto.exactBadgeBg,
        ).replace(/^(?:ЕКСТЕРИОР|ИНТЕРИОР)\s*•\s*/i, "")
      : "";
    setBadgeDraft(selectedSlot.customBadgeBg || shortDefault);
  }, [
    selectedSlot?.segmentId,
    selectedSlot?.clausePinKey,
    selectedSlot?.spokenClause,
    selectedSlot?.photoId,
    selectedSlot?.customBadgeBg,
    selectedPhoto?.zone,
    selectedPhoto?.shotTag,
    selectedPhoto?.exactBadgeBg,
  ]);

  const leasingQuote = useMemo(() => calculateCarLeasingQuote(car), [car]);
  const shortPreviewTitle = useMemo(
    () => car.title.split("/").slice(0, 2).join(" • ").trim(),
    [car.title],
  );
  const specsPreviewLine = useMemo(
    () =>
      [
        car.specs.year ? `${car.specs.year} г.` : "",
        car.specs.powerHp ? `${car.specs.powerHp} к.с.` : "",
        car.specs.fuel || "",
        car.specs.transmission === "Автоматична" ? "Автоматик" : car.specs.transmission,
      ]
        .filter(Boolean)
        .join(" • "),
    [car.specs.year, car.specs.powerHp, car.specs.fuel, car.specs.transmission],
  );
  const bgAddress = useMemo(
    () => formatBulgarianVideoAddress(branding.cityAndAddress),
    [branding.cityAndAddress],
  );
  const tiktokCaptionText = useMemo(() => {
    const lines: string[] = [`🔥 ${shortPreviewTitle}`];
    if (specsPreviewLine) lines.push(`🚘 ${specsPreviewLine}`);
    if (leasingQuote.priceBadgeText) lines.push(`💶 Цена: ${leasingQuote.priceBadgeText}`);
    if (leasingQuote.hasPrice) {
      lines.push(
        `✅ Лизинг 20% (${leasingQuote.downPaymentValueText}) • Месечна вноска: ${leasingQuote.monthlyValueText}`,
      );
    }
    lines.push(`📞 ${branding.phone} • 📍 ${bgAddress}`);
    const makeTag = (car.specs.make || "")
      .toLowerCase()
      .replace(/[^a-zа-я0-9]+/gi, "");
    const tags = [
      "#isauto",
      "#varna",
      "#avtokashta",
      "#avtomobili",
      "#lizing",
      "#carsbg",
      makeTag ? `#${makeTag}` : "",
    ].filter(Boolean);
    lines.push(tags.join(" "));
    return lines.join("\n");
  }, [shortPreviewTitle, specsPreviewLine, leasingQuote, branding.phone, bgAddress, car.specs.make]);

  const handleCopyTikTokCaption = async () => {
    let copied = false;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(tiktokCaptionText);
        copied = true;
      }
    } catch {}
    if (!copied) {
      try {
        const ta = document.createElement("textarea");
        ta.value = tiktokCaptionText;
        ta.style.position = "fixed";
        ta.style.opacity = "0";
        document.body.appendChild(ta);
        ta.select();
        copied = document.execCommand("copy");
        document.body.removeChild(ta);
      } catch {}
    }
    if (copied) {
      setCopiedCaption(true);
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => {
        copyTimerRef.current = null;
        setCopiedCaption(false);
      }, 2000);
    }
  };

  const activePhotos = useMemo(() => car.photos.filter((p) => !p.excluded), [car.photos]);
  const filteredPhotos = useMemo(() => {
    const base =
      photoFilter === "exterior"
        ? activePhotos.filter((p) => p.zone === "exterior")
        : photoFilter === "interior"
          ? activePhotos.filter((p) => p.zone === "interior")
          : activePhotos;
    return base;
  }, [activePhotos, photoFilter]);

  const filteredCars = useMemo(() => {
    const q = carSearch.trim().toLowerCase();
    if (!q) return allCars.slice(0, 60);
    return allCars
      .filter((c) => `${c.title} ${c.priceText || ""} ${c.specs.year || ""}`.toLowerCase().includes(q))
      .slice(0, 60);
  }, [allCars, carSearch]);

  const startBoundaryDrag = (
    e: React.PointerEvent<HTMLDivElement>,
    idx: number,
    pxPerSec: number,
    snapEnabled: boolean,
    markers: Array<{ sec: number; label: string }>,
    setDragLock: (locked: boolean) => void,
    setSnapGuide: (guide: TimelineSnapGuideState | null) => void,
  ) => {
    if (photoTrackLocked) return;
    e.stopPropagation();
    e.preventDefault();
    const slot = slots[idx];
    if (!slot || !slot.clausePinKey) return;
    const seg = segmentById.get(slot.segmentId);
    const initialShift = seg?.clauseEndShiftSec?.[slot.clausePinKey] ?? 0;
    const origBoundarySec = slot.endSec;
    const startX = e.clientX;
    let lastShift = initialShift;
    let recordedInitialUndo = false;

    const snapCandidates: TimelineSnapCandidate[] = [
      { sec: currentTimeSec, kind: "playhead", label: "Игла" },
      ...markers.map((m) => ({ sec: m.sec, kind: "marker" as const, label: m.label })),
    ];

    activeDragCleanupRef.current?.();
    setDragLock(true);
    setDragShiftInfo({ idx, shiftSec: initialShift });

    const onMove = (ev: PointerEvent) => {
      const dx = ev.clientX - startX;
      const rawDeltaSec = dx / Math.max(18, pxPerSec);
      const rawBoundarySec = origBoundarySec + rawDeltaSec;
      const snapRes = findMagneticSnapTarget(rawBoundarySec, snapCandidates, pxPerSec, {
        enabled: snapEnabled,
        thresholdPx: 9,
      });
      const effectiveDelta = snapRes.snapped ? snapRes.sec - origBoundarySec : rawDeltaSec;
      const nextShift = Number(Math.max(-3.0, Math.min(3.0, initialShift + effectiveDelta)).toFixed(2));
      setSnapGuide(
        snapRes.snapped && snapRes.targetSec !== null
          ? { sec: snapRes.targetSec, label: snapRes.label }
          : null,
      );
      if (Math.abs(nextShift - lastShift) < 0.02) return;
      lastShift = nextShift;
      setDragShiftInfo({ idx, shiftSec: nextShift });
      props.onShiftSlotBoundary(slot.segmentId, slot.clausePinKey!, nextShift, {
        recordUndo: !recordedInitialUndo,
      });
      recordedInitialUndo = true;
    };

    const cleanup = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", cleanup);
      window.removeEventListener("pointercancel", cleanup);
      setDragLock(false);
      setSnapGuide(null);
      setDragShiftInfo(null);
      activeDragCleanupRef.current = null;
    };

    activeDragCleanupRef.current = cleanup;
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", cleanup);
    window.addEventListener("pointercancel", cleanup);
  };

  const activePlayheadSlot = useMemo(() => {
    if (slots.length === 0) return null;
    return (
      slots.find(
        (s, i) => currentTimeSec >= s.startSec && (currentTimeSec < s.endSec || i === slots.length - 1),
      ) || slots[safeIdx] || null
    );
  }, [slots, currentTimeSec, safeIdx]);

  const canSplitAtPlayhead = Boolean(
    !photoTrackLocked && activePlayheadSlot && activePlayheadSlot.splitEligible && activePlayheadSlot.clausePinKey,
  );

  const handleSplitSlotAtPlayhead = () => {
    if (!canSplitAtPlayhead || !activePlayheadSlot || !activePlayheadSlot.clausePinKey) return;
    const totalWords = activePlayheadSlot.wordCount || 2;
    const splitWords = computeSlotSplitWordCountAtTime({
      playheadSec: currentTimeSec,
      slotStartSec: activePlayheadSlot.startSec,
      slotEndSec: activePlayheadSlot.endSec,
      wordCount: totalWords,
    });
    props.onSplitSlot(
      activePlayheadSlot.segmentId,
      activePlayheadSlot.clausePinKey,
      totalWords,
      splitWords,
    );
  };

  // Primary Bottom Bar (CapCut clean 6-icon strip)
  const primaryTools: CapCutToolItem[] = [
    {
      id: "replace_photo",
      label: "Снимки",
      icon: <ImageIcon size={19} />,
      badge: activePhotos.length,
    },
    {
      id: "text",
      label: "Текст",
      icon: <Type size={19} />,
      badge: segments.length,
    },
    {
      id: "voice",
      label: "Глас",
      icon: <Mic size={19} />,
    },
    {
      id: "style",
      label: "Стил",
      icon: <Sliders size={19} />,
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
      accent: activeJob?.videoUrl ? "emerald" : "primary",
    },
  ];

  // Contextual Bottom Bar when user taps a specific photo block on the timeline
  const contextualTools: CapCutToolItem[] | null =
    explicitSelection && selectedSlot
      ? [
          {
            id: "ctx_replace",
            label: "Смяна",
            icon: <ImageIcon size={19} />,
            accent: "primary",
            disabled: photoTrackLocked,
            onClick: () => {
              if (!photoTrackLocked) setActiveSheet("replace_photo");
            },
          },
          {
            id: "ctx_split",
            label: "Раздели",
            icon: <Scissors size={19} />,
            disabled: photoTrackLocked || !selectedSlot.splitEligible,
            onClick: () => {
              if (!photoTrackLocked) {
                props.onSplitSlot(
                  selectedSlot.segmentId,
                  selectedSlot.clausePinKey || "",
                  selectedSlot.wordCount || 2,
                );
              }
            },
          },
          {
            id: "ctx_merge",
            label: "Слей",
            icon: <Link2 size={19} />,
            disabled: photoTrackLocked || !selectedSlot.mergeEligible,
            onClick: () => {
              if (!photoTrackLocked) {
                props.onMergeSlotWithNext(
                  selectedSlot.segmentId,
                  selectedSlot.clausePinKey || "",
                  selectedSlot.forcedSplitParentKey,
                  nextSlot?.forcedSplitParentKey,
                );
              }
            },
          },
          {
            id: "ctx_text",
            label: "Текст",
            icon: <Pencil size={19} />,
            onClick: () => setActiveSheet("text"),
          },
          {
            id: "ctx_delete",
            label: "Изтрий",
            icon: <Trash2 size={19} />,
            accent: "danger",
            disabled: photoTrackLocked,
            onClick: () => {
              if (!photoTrackLocked) {
                props.onRemoveSlotClause(selectedSlot.segmentId, selectedSlot.spokenClause);
                setExplicitSelection(false);
              }
            },
          },
        ]
      : null;

  const sheetTitleMap: Record<Exclude<PhotoSheetId, null>, string> = {
    replace_photo: selectedSlot ? `Снимка за кадър #${safeIdx + 1}` : "Снимки на автомобила",
    text: selectedSlot ? `Текст за кадър #${safeIdx + 1} & Сценарий` : "Текст & Сценарий",
    voice: "БГ Диктор & Натурално Аудио",
    style: "Формат, Субтитри & Брандинг",
    car: `Избери кола (${allCars.length})`,
    export: "Експорт & 24/7 Облачен Рендер",
  };

  // Status banner (only shown when something needs attention: error, active render, ready video, or cloud pending)
  const statusBanner = rendering ? (
    <>
      <span style={{ color: cloudDetachedSafely ? "#4ade80" : "#38bdf8", fontWeight: 700 }}>
        {cloudDetachedSafely
          ? `✅ В 24/7 Облака е (${renderPct}%) — можеш да затвориш Safari!`
          : renderStatusMsg || `Рендиране (${renderPct}%)...`}
      </span>
      <button
        type="button"
        className="cc-pill-btn"
        style={{ padding: "4px 9px", fontSize: 11, color: "#fecaca", borderColor: "rgba(239,68,68,0.45)" }}
        onClick={props.onCancelRender}
      >
        <Square size={11} /> Спри
      </button>
    </>
  ) : feedback ? (
    <span
      style={{
        color:
          feedback.type === "error"
            ? "#fca5a5"
            : feedback.type === "success"
              ? "#4ade80"
              : "#93c5fd",
        fontWeight: 600,
      }}
    >
      {feedback.text}
    </span>
  ) : pendingCloudPhotoJobs.length > 0 ? (
    <>
      <span style={{ color: "#38bdf8", fontWeight: 700 }}>
        ☁️ 24/7 Облак рендира: {pendingCloudPhotoJobs[0].title}
      </span>
      <button
        type="button"
        className="cc-pill-btn"
        style={{ padding: "4px 9px", fontSize: 11 }}
        disabled={checkingCloudNow}
        onClick={props.onCheckCloudNow}
      >
        <RefreshCw size={11} /> {checkingCloudNow ? "..." : "Провери"}
      </button>
    </>
  ) : null;

  const updateOverlayLayout = (patch: Partial<VideoOverlayLayoutConfig>) => {
    const merged = normalizeVideoOverlayLayout(
      { ...(branding.overlayLayout || {}), ...patch },
      DEFAULT_PHOTO_OVERLAY_LAYOUT,
    );
    props.onUpdateBranding({ overlayLayout: merged });
    if (patch.carVisibilityMode === "car_stage") {
      props.onSetFramingMode("cinema_stage");
    } else if (patch.carVisibilityMode === "full_bleed") {
      props.onSetFramingMode("full_bleed_pan");
    }
  };

  const normOverlayLayout = useMemo(
    () => normalizeVideoOverlayLayout(branding.overlayLayout, DEFAULT_PHOTO_OVERLAY_LAYOUT),
    [branding.overlayLayout],
  );

  const stageW = aspectRatio === "9:16" ? 1080 : 1920;
  const stageH = aspectRatio === "9:16" ? 1920 : 1080;
  const resolvedPhotoLayout = useMemo(() => {
    const hasPriceRow = Boolean((branding.showPriceBadge && leasingQuote.priceBadgeText) || branding.phone);
    const hasLeaseRow = Boolean(branding.showLeasingBar !== false && leasingQuote.hasPrice);
    const priceH = (hasPriceRow ? 64 : 0) + (hasPriceRow && hasLeaseRow ? 8 : 0) + (hasLeaseRow ? 124 : 0);
    const titleEstH = 60 + (shortPreviewTitle.length > 26 ? 90 : 45) + (branding.showSpecsBar && specsPreviewLine ? 46 : 6);
    return resolvePhotoVideoOverlayLayout({
      W: stageW,
      H: stageH,
      aspectRatio,
      framingMode,
      layout: branding.overlayLayout,
      titleBlockHeightPx: aspectRatio === "9:16" ? titleEstH : undefined,
      priceBlockHeightPx: aspectRatio === "9:16" ? priceH : undefined,
      subtitleBlockHeightPx: branding.showSubtitles ? 152 : 0,
    });
  }, [
    stageW,
    stageH,
    aspectRatio,
    framingMode,
    branding,
    leasingQuote,
    shortPreviewTitle,
    specsPreviewLine,
  ]);

  const effCinemaStage =
    aspectRatio === "16:9" || resolvedPhotoLayout.effectiveFramingMode === "cinema_stage";

  const dragHandles = useMemo<StageDragHandleItem[]>(() => {
    const items: StageDragHandleItem[] = [
      {
        id: "title",
        label: "Писания / Заглавие",
        yPct: (resolvedPhotoLayout.titleBlock.topY / stageH) * 100,
        centerXPct: (resolvedPhotoLayout.titleBlock.centerX / stageW) * 100,
        offsetXPct: normOverlayLayout.titleOffsetXPct,
        widthPct: Math.min(84, (resolvedPhotoLayout.titleBlock.width / stageW) * 100),
        heightPct: Math.max(7, (resolvedPhotoLayout.titleBlock.height / stageH) * 100),
        color: "#3b82f6",
      },
      {
        id: "car",
        label: "Кола (Нагоре/Надолу)",
        yPct: ((resolvedPhotoLayout.carStage.topY + resolvedPhotoLayout.carStage.height * 0.36) / stageH) * 100,
        centerXPct: 50,
        offsetXPct: 0,
        widthPct: 50,
        heightPct: 11,
        color: "#0ea5e9",
      },
    ];
    if (branding.showPriceBadge || branding.showLeasingBar !== false) {
      items.push({
        id: "price",
        label: "Цени & Лизинг",
        yPct: (resolvedPhotoLayout.priceBlock.topY / stageH) * 100,
        centerXPct: (resolvedPhotoLayout.priceBlock.centerX / stageW) * 100,
        offsetXPct: normOverlayLayout.priceOffsetXPct,
        widthPct: Math.min(78, (resolvedPhotoLayout.priceBlock.width / stageW) * 100),
        heightPct: Math.max(7.5, (resolvedPhotoLayout.priceBlock.height / stageH) * 100),
        color: "#e62e3d",
      });
    }
    if (branding.showSubtitles) {
      items.push({
        id: "subtitle",
        label: "Субтитри",
        yPct: (resolvedPhotoLayout.subtitleBlock.topY / stageH) * 100,
        centerXPct: (resolvedPhotoLayout.subtitleBlock.centerX / stageW) * 100,
        offsetXPct: normOverlayLayout.subtitleOffsetXPct,
        widthPct: Math.min(74, (resolvedPhotoLayout.subtitleBlock.width / stageW) * 100),
        heightPct: 7.5,
        color: "#eab308",
      });
    }
    return items;
  }, [resolvedPhotoLayout, stageW, stageH, normOverlayLayout, branding.showPriceBadge, branding.showLeasingBar, branding.showSubtitles]);

  // Live Video Preview Stage
  const stage = (
    <div
      className={`cc-stage-frame ${aspectRatio === "16:9" ? "ratio-16-9" : ""}`}
      onClick={() => {
        if (!showRenderedVideoInMonitor && !dragLayoutMode) {
          props.onTogglePlay();
        }
      }}
    >
      {showRenderedVideoInMonitor && activeJob?.videoUrl ? (
        <video
          key={activeJob.videoUrl}
          src={activeJob.videoUrl}
          poster={activeJob.coverUrl}
          controls
          playsInline
          preload="auto"
          onClick={(e) => e.stopPropagation()}
          onLoadedMetadata={(e) => {
            e.currentTarget.muted = false;
            if (e.currentTarget.volume === 0) e.currentTarget.volume = 1;
          }}
        />
      ) : activeMonitorSlot && activeMonitorPhotoSrc ? (
        <div
          className={`live-stage-monitor ${effCinemaStage ? "cinema-stage" : "full-bleed"} ${
            activeSheet === "style" || dragLayoutMode ? "layout-preview-visible" : ""
          }`}
        >
          {effCinemaStage ? (
            <>
              <img src={activeMonitorPhotoSrc} alt="" className="live-stage-blur-bg" aria-hidden="true" />
              <div
                className="live-stage-car-window with-frame"
                style={{
                  left: `${((resolvedPhotoLayout.carStage.leftX / stageW) * 100).toFixed(2)}%`,
                  top: `${((resolvedPhotoLayout.carStage.topY / stageH) * 100).toFixed(2)}%`,
                  width: `${((resolvedPhotoLayout.carStage.width / stageW) * 100).toFixed(2)}%`,
                  height: `${((resolvedPhotoLayout.carStage.height / stageH) * 100).toFixed(2)}%`,
                }}
              >
                <img
                  ref={stagePhotoImgRef}
                  src={activeMonitorPhotoSrc}
                  alt={activeMonitorBadgeText}
                  style={{ transform: `scale(${monitorKenBurnsScale.toFixed(4)})` }}
                />
              </div>
            </>
          ) : (
            <img
              ref={stagePhotoImgRef}
              src={activeMonitorPhotoSrc}
              alt={activeMonitorBadgeText}
              className="live-stage-photo"
              style={{
                transform: `translateY(${normOverlayLayout.carOffsetYPct.toFixed(1)}%) scale(${(
                  monitorKenBurnsScale * Math.max(1, normOverlayLayout.carScale)
                ).toFixed(4)})`,
              }}
            />
          )}
          <div className="live-stage-vignette" />

          {/* Writings / Title & Specs Block (positioned 1:1 with resolvedPhotoLayout.titleBlock) */}
          <div
            className="live-stage-top-hud is-wysiwyg"
            style={{
              top: `${((resolvedPhotoLayout.titleBlock.topY / stageH) * 100).toFixed(2)}%`,
              left: `${((resolvedPhotoLayout.titleBlock.leftX / stageW) * 100).toFixed(2)}%`,
              right: `${(((stageW - resolvedPhotoLayout.titleBlock.rightX) / stageW) * 100).toFixed(2)}%`,
            }}
          >
            <div className="live-stage-top-row">
              <div className="live-stage-brand-col">
                <span className="live-stage-brand-pill">IS AUTO ВАРНА</span>
                {aspectRatio === "16:9" && branding.showPriceBadge && leasingQuote.priceBadgeText && (
                  <span className="live-stage-price-pill">{leasingQuote.priceBadgeText}</span>
                )}
              </div>
              {branding.showZoneIndicator && activeMonitorBadgeText && (
                <span className={`live-stage-zone-pill ${activeMonitorSlot.zone}`}>
                  {activeMonitorBadgeText}
                </span>
              )}
            </div>
            {shortPreviewTitle && (
              <div className="live-stage-car-title">{shortPreviewTitle}</div>
            )}
            {aspectRatio === "9:16" && branding.showSpecsBar && specsPreviewLine && (
              <div className="live-stage-specs-pill">{specsPreviewLine}</div>
            )}
          </div>

          {/* Price, Contact & Leasing Block (positioned independently Above or Below Car) */}
          <div
            className="live-stage-bottom-hud"
            style={{
              top: `${((resolvedPhotoLayout.priceBlock.topY / stageH) * 100).toFixed(2)}%`,
              bottom: "auto",
              left: `${((resolvedPhotoLayout.priceBlock.leftX / stageW) * 100).toFixed(2)}%`,
              right: `${(((stageW - resolvedPhotoLayout.priceBlock.rightX) / stageW) * 100).toFixed(2)}%`,
            }}
          >
            {aspectRatio === "9:16" && (
              <div className="live-stage-offer-row">
                {branding.showPriceBadge && leasingQuote.priceBadgeText && (
                  <span className="live-stage-crimson-price">{leasingQuote.priceBadgeText}</span>
                )}
                <span className="live-stage-contact-pill">
                  <strong>{branding.phone}</strong>
                  <span>{bgAddress}</span>
                </span>
              </div>
            )}

            {branding.showLeasingBar !== false && leasingQuote.hasPrice && (
              <div className="live-stage-leasing-bar">
                <span>20%: {leasingQuote.downPaymentValueText}</span>
                <strong>• {leasingQuote.monthlyValueText}</strong>
              </div>
            )}

            {aspectRatio === "16:9" && (
              <div className="live-stage-specs-pill">
                {[branding.showSpecsBar ? specsPreviewLine : "", `${branding.phone} • ${bgAddress}`]
                  .filter(Boolean)
                  .join("  |  ")}
              </div>
            )}
          </div>

          {/* Subtitles Block (positioned independently Above or Below Car) */}
          {branding.showSubtitles && (activeSubtitlePhrase || dragLayoutMode || activeSheet === "style") && (
            <div
              style={{
                position: "absolute",
                zIndex: 5,
                pointerEvents: "none",
                top: `${((resolvedPhotoLayout.subtitleBlock.topY / stageH) * 100).toFixed(2)}%`,
                left: `${((resolvedPhotoLayout.subtitleBlock.leftX / stageW) * 100).toFixed(2)}%`,
                width: `${((resolvedPhotoLayout.subtitleBlock.width / stageW) * 100).toFixed(2)}%`,
                display: "flex",
                justifyContent: "center",
              }}
            >
              <div className="live-stage-subtitles">
                {activeSubtitlePhrase ? (
                  activeSubtitlePhrase.words.map((w, wi) => {
                    const isSpokenNow =
                      currentTimeSec >= w.start - 0.04 && currentTimeSec <= w.end + 0.08;
                    return (
                      <span
                        key={`${w.start}_${wi}`}
                        className={isSpokenNow ? "live-sub-word active" : "live-sub-word"}
                      >
                        {w.word}
                      </span>
                    );
                  })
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

          {!dragLayoutMode && (
            <div className={`cc-stage-play-hint ${!isPlaying ? "visible" : ""}`}>
              <div className="cc-stage-play-badge">
                {isPlaying ? <Pause size={22} /> : <Play size={22} style={{ marginLeft: 3 }} />}
              </div>
            </div>
          )}
        </div>
      ) : (
        <div className="cc-empty-stage">
          <Film size={28} />
          <h3>Готов за преглед</h3>
          <p>Изберете снимки или генерирайте сценарий от долната лента.</p>
        </div>
      )}
      {showGridGuide && <ProCompositionGridOverlay />}
      {aspectRatio === "9:16" && (showSafeZoneGuide || dragLayoutMode) && <TikTokSafeZoneOverlay />}
      <StageOverlayDragLayer
        active={dragLayoutMode && !showRenderedVideoInMonitor && Boolean(activeMonitorSlot)}
        handles={dragHandles}
        carOffsetYPct={normOverlayLayout.carOffsetYPct}
        onUpdateLayout={updateOverlayLayout}
      />
    </div>
  );

  // Floating stage chips (toggle between Live Edit, Interactive Drag Mode, Grid, Safe-Zone, and Ready Video)
  const stageFloatingRight = (
    <>
      <button
        type="button"
        className="cc-stage-chip"
        onClick={() => props.onSetAspectRatio(aspectRatio === "9:16" ? "16:9" : "9:16")}
        title="Смени формата 9:16 / 16:9"
      >
        {aspectRatio}
      </button>
      {!showRenderedVideoInMonitor && activeMonitorSlot && (
        <button
          type="button"
          className={`cc-stage-chip ${dragLayoutMode ? "active" : ""}`}
          onClick={() => setDragLayoutMode((v) => !v)}
          title="Мести с пръст или мишка заглавието, цената, субтитрите и колата"
        >
          ✋ Позиции
        </button>
      )}
      <button
        type="button"
        className={`cc-stage-chip ${showGridGuide ? "active" : ""}`}
        onClick={() => setShowGridGuide((v) => !v)}
        title="Композиционна решетка 3×3 (Rule of Thirds)"
      >
        ⊞ 3×3
      </button>
      {aspectRatio === "9:16" && (
        <button
          type="button"
          className={`cc-stage-chip ${showSafeZoneGuide ? "active" : ""}`}
          onClick={() => setShowSafeZoneGuide((v) => !v)}
          title="Покажи TikTok / Reels бутони и безопасна зона"
        >
          📐 TikTok
        </button>
      )}
      {activeJob?.status === "completed" && activeJob.videoUrl && (
        <button
          type="button"
          className={`cc-stage-chip ${showRenderedVideoInMonitor ? "active" : ""}`}
          onClick={() =>
            props.onSetMonitorMode(showRenderedVideoInMonitor ? "timeline" : "rendered")
          }
        >
          {showRenderedVideoInMonitor ? "🎬 Редактор" : "✅ Готово видео"}
        </button>
      )}
    </>
  );

  const fullSpokenScript = useMemo(
    () => slots.map((s) => s.spokenClause).filter(Boolean).join(" "),
    [slots],
  );

  const effectiveVoicePeaks = useMemo(() => {
    if (voiceWaveformPeaks.length > 0) return voiceWaveformPeaks;
    return synthesizeTextCadencePeaks(fullSpokenScript, 180);
  }, [voiceWaveformPeaks, fullSpokenScript]);

  const photoTrackDefs = useMemo<ProTimelineTrackDef[]>(
    () => [
      {
        id: "v1_photos",
        badge: "V1",
        label: "Снимки",
        kind: "video",
        heightPx: 62,
        locked: photoTrackLocked,
        onToggleLock: () => setPhotoTrackLocked((v) => !v),
      },
      {
        id: "t1_subs",
        badge: "T",
        label: "Субтитри",
        kind: "subtitle",
        heightPx: 34,
        muted: !branding.showSubtitles,
        onToggleMute: () => props.onUpdateBranding({ showSubtitles: !branding.showSubtitles }),
      },
      {
        id: "a1_voice",
        badge: "A1",
        label: "Глас",
        kind: "audio",
        heightPx: 30,
        muted: effectiveVoiceMuted,
        onToggleMute: handleToggleVoiceMute,
      },
    ],
    [photoTrackLocked, branding.showSubtitles, effectiveVoiceMuted, props.onUpdateBranding, props.onToggleVoicePreviewMute],
  );

  const photoMinimapSegments = useMemo<ProMinimapSegment[]>(
    () =>
      slots.map((slot, idx) => ({
        startSec: slot.startSec,
        endSec: slot.endSec,
        color: slot.zone === "interior" ? "#38bdf8" : "#e2e8f0",
        selected: explicitSelection && idx === safeIdx,
      })),
    [slots, explicitSelection, safeIdx],
  );

  // CapCut Pro Center-Playhead Multi-Track Timeline (Photos + Subtitles + Real Voice Waveform)
  const timeline = (
    <CapCutCenterTimeline
      durationSec={totalDurationSec}
      currentTimeSec={currentTimeSec}
      isPlaying={isPlaying}
      fps={targetFps}
      initialPxPerSec={78}
      tracks={photoTrackDefs}
      minimapSegments={photoMinimapSegments}
      onSplitAtPlayhead={handleSplitSlotAtPlayhead}
      canSplitAtPlayhead={canSplitAtPlayhead}
      splitTitle="Раздели кадъра точно на иглата (S)"
      onSeek={props.onSeek}
      timelineKey={car.id}
      onEmptyTrackTap={() => setExplicitSelection(false)}
      headerLeft={
        <span className="cc-pro-tl-count">
          Кадър <strong style={{ color: "#fff" }}>{safeIdx + 1}</strong>/{slots.length}
        </span>
      }
      headerRight={
        hasAnyManualOverrides ? (
          <button
            type="button"
            className="cc-icon-mini-btn"
            style={{ width: "auto", padding: "0 7px", fontSize: 10.5, color: "#fbbf24", gap: 3 }}
            onClick={props.onResetAllManualOverrides}
            title="Върни автоматичния AI синхрон"
          >
            <RotateCcw size={11} /> Авто
          </button>
        ) : null
      }
    >
      {({ halfW, pxPerSec, snapEnabled, markers, setDragLock, setSnapGuide }) => (
        <>
          {/* Track 1 (V1): Photo Filmstrip with CapCut White Trim Handles & Transition Diamonds */}
          <div className={`cc-track-row main-media ${photoTrackLocked ? "is-locked-track" : ""}`}>
            {slots.map((slot, idx) => {
              const ph = photoById.get(slot.photoId);
              const seg = segmentById.get(slot.segmentId);
              const thumb = ph ? getThumbSrc(ph) : "";
              const left = halfW + slot.startSec * pxPerSec;
              const dur = Math.max(0.05, slot.endSec - slot.startSec);
              const nextStartSec = idx + 1 < slots.length ? slots[idx + 1].startSec : slot.endSec;
              const maxNonOverlapPx = Math.max(8, (nextStartSec - slot.startSec) * pxPerSec - 2);
              const width = Math.min(maxNonOverlapPx, Math.max(8, dur * pxPerSec - 2));
              const isSelected = explicitSelection && idx === safeIdx;
              const isActiveNow =
                currentTimeSec >= slot.startSec &&
                (currentTimeSec < slot.endSec || idx === slots.length - 1);
              const isPinned = Boolean(
                seg && slot.clausePinKey && seg.clausePhotoOverrides?.[slot.clausePinKey],
              );
              const hasManualShift = Boolean(
                seg &&
                  slot.clausePinKey &&
                  Math.abs(seg.clauseEndShiftSec?.[slot.clausePinKey] ?? 0) > 0.03,
              );
              const shortBadge = ph
                ? formatShortZoneBadge(
                    ph.zone,
                    ph.shotTag,
                    slot.customBadgeBg || ph.exactBadgeBg,
                  ).replace(/^(?:ЕКСТЕРИОР|ИНТЕРИОР)\s*•\s*/i, "")
                : "Снимка";
              const canDragRight =
                !photoTrackLocked &&
                slot.mergeEligible &&
                idx + 1 < slots.length &&
                slots[idx + 1].segmentId === slot.segmentId;

              return (
                <React.Fragment key={`${slot.segmentId}_${idx}_${slot.photoId}`}>
                  <div
                    data-capcut-interactive="true"
                    className={[
                      "cc-clip-block",
                      `zone-${slot.zone}`,
                      isActiveNow ? "is-active-now" : "",
                      isSelected ? "is-selected" : "",
                    ]
                      .filter(Boolean)
                      .join(" ")}
                    style={{ left, width }}
                    onClick={(e) => {
                      e.stopPropagation();
                      setExplicitSelection(true);
                      props.onSelectSlot(idx, true);
                    }}
                    onDoubleClick={(e) => {
                      e.stopPropagation();
                      setExplicitSelection(true);
                      props.onSelectSlot(idx, true);
                      if (!photoTrackLocked) {
                        setActiveSheet("replace_photo");
                      }
                    }}
                  >
                    <div className="cc-clip-inner">
                      {thumb && (
                        <img src={thumb} alt={shortBadge} className="cc-clip-bg" draggable={false} />
                      )}
                      <div className="cc-clip-scrim" />
                      <div className="cc-clip-top">
                        <span>
                          #{idx + 1}
                          {isPinned ? " 📌" : ""}
                          {hasManualShift ? " ⏱" : ""}
                        </span>
                        {width >= 52 && <span className="cc-clip-dur">{dur.toFixed(1)}s</span>}
                      </div>
                      {width >= 36 && <div className="cc-clip-bottom">{shortBadge}</div>}
                    </div>

                    {isSelected && canDragRight && (
                      <div
                        data-capcut-interactive="true"
                        className={`cc-trim-handle right ${dragShiftInfo?.idx === idx ? "dragging" : ""}`}
                        onPointerDown={(e) =>
                          startBoundaryDrag(
                            e,
                            idx,
                            pxPerSec,
                            snapEnabled,
                            markers,
                            setDragLock,
                            setSnapGuide,
                          )
                        }
                        onClick={(e) => e.stopPropagation()}
                        title="Плъзни за смяна на точния момент на преход"
                      >
                        {dragShiftInfo?.idx === idx && (
                          <span className="cc-drag-pill">
                            {dragShiftInfo.shiftSec >= 0 ? "+" : ""}
                            {dragShiftInfo.shiftSec.toFixed(2)}s
                          </span>
                        )}
                      </div>
                    )}
                  </div>

                  {idx + 1 < slots.length && width >= 24 && (
                    <ProTransitionDiamond
                      leftPx={halfW + slots[idx + 1].startSec * pxPerSec}
                      label="Плавен преход"
                      active={activeSheet === "style"}
                      onClick={() => setActiveSheet("style")}
                    />
                  )}
                </React.Fragment>
              );
            })}
          </div>

          {/* Track 2 (T): Aligned Spoken Text / Subtitles */}
          <div
            className={`cc-track-row sub-track compact ${!branding.showSubtitles ? "is-muted-track" : ""}`}
          >
            {slots.map((slot, idx) => {
              const left = halfW + slot.startSec * pxPerSec;
              const dur = Math.max(0.05, slot.endSec - slot.startSec);
              const nextStartSec = idx + 1 < slots.length ? slots[idx + 1].startSec : slot.endSec;
              const maxNonOverlapPx = Math.max(8, (nextStartSec - slot.startSec) * pxPerSec - 2);
              const width = Math.min(maxNonOverlapPx, Math.max(8, dur * pxPerSec - 2));
              const isSelected = explicitSelection && idx === safeIdx;
              const isActiveNow =
                currentTimeSec >= slot.startSec &&
                (currentTimeSec < slot.endSec || idx === slots.length - 1);
              return (
                <div
                  key={`speech_${slot.segmentId}_${idx}`}
                  data-capcut-interactive="true"
                  className={[
                    "cc-sub-block",
                    isActiveNow ? "is-active-now" : "",
                    isSelected ? "is-selected" : "",
                  ]
                    .filter(Boolean)
                    .join(" ")}
                  style={{ left, width, top: 2, bottom: 2, padding: width < 38 ? "0 4px" : "0 8px" }}
                  onClick={(e) => {
                    e.stopPropagation();
                    setExplicitSelection(true);
                    props.onSelectSlot(idx, true);
                  }}
                  onDoubleClick={(e) => {
                    e.stopPropagation();
                    setExplicitSelection(true);
                    props.onSelectSlot(idx, true);
                    setActiveSheet("text");
                  }}
                  title={`${slot.spokenClause} • Двоен клик за редакция`}
                >
                  <span className="cc-sub-idx">Т{idx + 1}</span>
                  {width >= 44 && <span className="cc-sub-text">{slot.spokenClause}</span>}
                </div>
              );
            })}
          </div>

          {/* Track 3 (A1): Real Bulgarian Voice Waveform (aligned 1:1 to photo cuts) */}
          <div className={`cc-track-row audio-track ${effectiveVoiceMuted ? "is-muted-track" : ""}`}>
            <div
              data-capcut-interactive="true"
              className="cc-wave-track-box is-clickable"
              style={{
                left: halfW,
                width: Math.max(80, Math.round(totalDurationSec * pxPerSec)),
              }}
              onClick={() => {
                if (!hasSyncedVoiceAudio && !loadingVoicePreview) {
                  props.onPlayWithVoice();
                } else {
                  setActiveSheet("voice");
                }
              }}
              title={
                hasSyncedVoiceAudio
                  ? "Реална аудио вълна на БГ диктора — кликни за гласови настройки"
                  : "Приблизителен ритъм на речта — кликни за генериране на реалния БГ глас"
              }
            >
              <ProWaveformCanvas
                peaks={effectiveVoicePeaks}
                durationSec={totalDurationSec}
                widthPx={Math.max(80, Math.round(totalDurationSec * pxPerSec))}
                heightPx={30}
                accent="emerald"
                isEstimated={voiceWaveformPeaks.length === 0}
                muted={effectiveVoiceMuted}
              />
              <span className="cc-pro-wave-tag">
                {voiceWaveformPeaks.length > 0 ? "🎙️ БГ Глас (реален)" : "🎙️ БГ Глас"}
              </span>
            </div>
          </div>
        </>
      )}
    </CapCutCenterTimeline>
  );

  // Sheet Content (1 focused tool at a time!)
  const renderSheetContent = () => {
    if (activeSheet === "replace_photo") {
      const isPinned = Boolean(
        selectedSegment &&
          selectedSlot?.clausePinKey &&
          selectedSegment.clausePhotoOverrides?.[selectedSlot.clausePinKey],
      );
      return (
        <>
          <div className="cc-sheet-section">
            <div className="cc-sheet-label">
              <span>Избери снимка с 1 докосване</span>
              <button
                type="button"
                className="cc-pill-btn"
                style={{ padding: "4px 8px", fontSize: 11 }}
                disabled={reanalyzingPhotos}
                onClick={props.onReanalyzePhotosExact}
              >
                <Sparkles size={12} /> {reanalyzingPhotos ? "AI анализ..." : "AI Разпознай"}
              </button>
            </div>
            <div className="cc-pill-row">
              {(
                [
                  ["all", `Всички (${activePhotos.length})`],
                  ["exterior", "🔴 Външни"],
                  ["interior", "🔵 Интериор"],
                ] as const
              ).map(([id, lbl]) => (
                <button
                  key={id}
                  type="button"
                  className={`cc-pill-btn ${photoFilter === id ? "active" : ""}`}
                  onClick={() => setPhotoFilter(id)}
                >
                  {lbl}
                </button>
              ))}
              {isPinned && selectedSlot && (
                <button
                  type="button"
                  className="cc-pill-btn"
                  style={{ color: "#fbbf24" }}
                  onClick={() =>
                    props.onPinSlotPhoto(selectedSlot.segmentId, selectedSlot.clausePinKey || "", null)
                  }
                >
                  <RotateCcw size={12} /> Авто AI
                </button>
              )}
            </div>

            <div className="cc-photo-grid">
              {filteredPhotos.map((ph) => {
                const src = getThumbSrc(ph);
                const isCur = selectedSlot?.photoId === ph.id;
                const lbl = formatShortZoneBadge(ph.zone, ph.shotTag, ph.exactBadgeBg).replace(
                  /^(?:ЕКСТЕРИОР|ИНТЕРИОР)\s*•\s*/i,
                  "",
                );
                return (
                  <button
                    key={ph.id}
                    type="button"
                    className={`cc-photo-tile ${isCur ? "selected" : ""}`}
                    onClick={() => {
                      if (selectedSlot) {
                        props.onPinSlotPhoto(
                          selectedSlot.segmentId,
                          selectedSlot.clausePinKey || "",
                          ph.id,
                        );
                      }
                    }}
                  >
                    {src && <img src={src} alt={lbl} className="cc-photo-tile-img" />}
                    {isCur && <span className="cc-photo-tile-tag">✓ Избрана</span>}
                    <span className="cc-photo-tile-caption">
                      {ph.zone === "interior" ? "🔵 " : "🔴 "}
                      {lbl}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {selectedPhoto && (
            <div className="cc-sheet-section">
              <div className="cc-sheet-label">
                <span>Тип на текущата снимка</span>
                <button
                  type="button"
                  className="cc-pill-btn"
                  style={{ padding: "4px 8px", fontSize: 11 }}
                  onClick={() => props.onSwapPhotoZone(selectedPhoto)}
                >
                  <ArrowLeftRight size={11} />{" "}
                  {selectedPhoto.zone === "interior" ? "Към Екстериор" : "Към Интериор"}
                </button>
              </div>
              <select
                className="cc-select"
                value={
                  selectedPhoto.shotTag ||
                  (selectedPhoto.zone === "interior" ? "int_cockpit" : "ext_front_34")
                }
                onChange={(e) =>
                  props.onUpdatePhotoShotTag(selectedPhoto, e.target.value as PhotoShotTag)
                }
              >
                <optgroup label="🔴 Екстериор">
                  {EXTERIOR_TAGS.map((opt) => (
                    <option key={opt.tag} value={opt.tag}>
                      Екстериор • {opt.shortBg}
                    </option>
                  ))}
                </optgroup>
                <optgroup label="🔵 Интериор">
                  {INTERIOR_TAGS.map((opt) => (
                    <option key={opt.tag} value={opt.tag}>
                      Интериор • {opt.shortBg}
                    </option>
                  ))}
                </optgroup>
              </select>
            </div>
          )}
        </>
      );
    }

    if (activeSheet === "text") {
      return (
        <>
          {selectedSlot && (
            <div className="cc-sheet-section">
              <div className="cc-sheet-label">
                <span>Текст на кадър #{safeIdx + 1}</span>
                <span style={{ color: "#fbbf24" }}>{selectedSlot.zone === "interior" ? "Интериор" : "Екстериор"}</span>
              </div>
              <textarea
                className="cc-textarea"
                rows={3}
                value={clauseDraft}
                onChange={(e) => setClauseDraft(e.target.value)}
              />
              <button
                type="button"
                className="cc-cta-btn emerald"
                disabled={clauseDraft.trim() === selectedSlot.spokenClause.trim()}
                onClick={() =>
                  props.onEditSlotClauseText(
                    selectedSlot.segmentId,
                    selectedSlot.spokenClause,
                    clauseDraft,
                    selectedSlot.forcedSplitParentKey,
                  )
                }
              >
                <Check size={15} /> Запази текста на кадъра
              </button>

              <div className="cc-sheet-label" style={{ marginTop: 6 }}>
                <span>Надпис горе вдясно (HUD)</span>
                {selectedSlot.customBadgeBg && (
                  <button
                    type="button"
                    className="cc-pill-btn"
                    style={{ padding: "2px 7px", fontSize: 10.5, color: "#fbbf24" }}
                    onClick={() =>
                      props.onSetSlotBadgeOverride(
                        selectedSlot.segmentId,
                        selectedSlot.clausePinKey || "",
                        null,
                      )
                    }
                  >
                    <RotateCcw size={10} /> Авто
                  </button>
                )}
              </div>
              <div style={{ display: "flex", gap: 6 }}>
                <input
                  type="text"
                  className="cc-input"
                  value={badgeDraft}
                  onChange={(e) => setBadgeDraft(e.target.value)}
                  placeholder="напр. Панорамен покрив, 360° камера..."
                />
                <button
                  type="button"
                  className="cc-pill-btn active"
                  onClick={() =>
                    props.onSetSlotBadgeOverride(
                      selectedSlot.segmentId,
                      selectedSlot.clausePinKey || "",
                      badgeDraft.trim() || null,
                    )
                  }
                >
                  Запази
                </button>
              </div>
            </div>
          )}

          <div className="cc-sheet-section">
            <div className="cc-sheet-label">
              <span>Нов AI сценарий (уникални екстри + статии)</span>
              {loadingScript && <span style={{ color: "#38bdf8" }}>Търси статии & пише...</span>}
            </div>
            <div className="cc-pill-row">
              {(
                [
                  ["luxury_review", "💎 Луксозно ревю"],
                  ["dynamic_reel", "⚡ Динамичен Reel"],
                  ["leasing_offer", "💳 Лизинг оферта"],
                ] satisfies ReadonlyArray<[ScriptStylePreset, string]>
              ).map(([presetId, label]) => (
                <button
                  key={presetId}
                  type="button"
                  disabled={loadingScript}
                  className={`cc-pill-btn ${activePreset === presetId ? "active" : ""}`}
                  onClick={() => props.onRegenerateScript(presetId)}
                >
                  {label}
                </button>
              ))}
            </div>
            {activeHookMeta?.articleSources && activeHookMeta.articleSources.length > 0 && (
              <div
                style={{
                  display: "flex",
                  flexWrap: "wrap",
                  alignItems: "center",
                  gap: 6,
                  marginTop: 6,
                  fontSize: 11,
                  color: "#94a3b8",
                }}
              >
                <span style={{ color: "#38bdf8", fontWeight: 600 }}>
                  📰 Статии ({activeHookMeta.articleSources.length}):
                </span>
                {activeHookMeta.articleSources.slice(0, 4).map((src, idx) => (
                  <a
                    key={`${src.url}_${idx}`}
                    href={src.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    style={{
                      padding: "2px 7px",
                      borderRadius: 999,
                      border: "1px solid rgba(56, 189, 248, 0.35)",
                      color: "#7dd3fc",
                      textDecoration: "none",
                      fontSize: 10.5,
                    }}
                  >
                    {src.title}
                  </a>
                ))}
              </div>
            )}
            <div className="cc-pill-row">
              <button
                type="button"
                className="cc-pill-btn"
                onClick={() => props.onAddSegment("exterior")}
              >
                + Външна сцена
              </button>
              <button
                type="button"
                className="cc-pill-btn"
                onClick={() => props.onAddSegment("interior")}
              >
                + Вътрешна сцена
              </button>
            </div>
          </div>
        </>
      );
    }

    if (activeSheet === "voice") {
      return (
        <>
          <div className="cc-sheet-section">
            <div className="cc-sheet-label">
              <span>Български диктор (TTS)</span>
              <button
                type="button"
                className="cc-pill-btn active"
                disabled={loadingVoicePreview}
                onClick={props.onPlayWithVoice}
              >
                <Volume2 size={13} /> {loadingVoicePreview ? "Синтез..." : "Чуй гласа"}
              </button>
            </div>
            <select
              className="cc-select"
              value={ttsEngine}
              onChange={(e) => props.onChangeTtsEngine(e.target.value as TtsEngineType)}
            >
              <option value="gemini_studio">Google AI Studio — Charon (Препоръчан)</option>
              <option value="elevenlabs">ElevenLabs v2 — Adam</option>
              <option value="google_free">Борислав Neural (Без ключ)</option>
              <option value="google_cloud">Google Cloud TTS</option>
            </select>

            {ttsEngine === "gemini_studio" && (
              <select
                className="cc-select"
                value={geminiVoiceName}
                onChange={(e) => props.onChangeGeminiVoice(e.target.value)}
              >
                <option value="Charon">Charon (Дълбок мъжки)</option>
                <option value="Orus">Orus (Плътен рекламен)</option>
                <option value="Fenrir">Fenrir (Енергичен)</option>
                <option value="Puck">Puck (Динамичен)</option>
                <option value="Kore">Kore (Женски ясен)</option>
                <option value="Aoede">Aoede (Женски топъл)</option>
              </select>
            )}

            {ttsEngine === "elevenlabs" && (
              <select
                className="cc-select"
                value={elevenLabsVoiceId}
                onChange={(e) => props.onChangeElevenLabsVoice(e.target.value)}
              >
                <option value="pNInz6obpgDQGcFmaJgB">Adam (Дълбок реалистичен)</option>
                <option value="nPczCjzI2devNBz1zQrb">Brian (Кинематографичен)</option>
                <option value="onwK4e9ZLuTAKqWW03F9">Daniel (Авторитетен)</option>
              </select>
            )}

            {(ttsEngine === "gemini_studio" || ttsEngine === "elevenlabs" || ttsEngine === "google_cloud") &&
              (!(
                (ttsEngine === "gemini_studio" && settings.hasGeminiApiKey) ||
                (ttsEngine === "elevenlabs" && settings.hasElevenLabsApiKey) ||
                (ttsEngine === "google_cloud" && settings.hasGoogleCloudTtsApiKey)
              ) ||
                editingApiKey) && (
                <div style={{ display: "flex", gap: 6 }}>
                  <input
                    type="password"
                    className="cc-input"
                    placeholder={ttsEngine === "elevenlabs" ? "sk_..." : "AIzaSy..."}
                    value={apiKeyDraft}
                    onChange={(e) => props.onSetApiKeyDraft(e.target.value)}
                  />
                  <button type="button" className="cc-pill-btn active" onClick={props.onSaveInlineApiKey}>
                    Запази
                  </button>
                </div>
              )}
          </div>

          <div className="cc-sheet-section">
            <div className="cc-sheet-label">
              <span style={{ color: "#34d399", display: "inline-flex", alignItems: "center", gap: 5 }}>
                <Wind size={13} /> Халал натурално аудио (0% музика)
              </span>
              <button type="button" className="cc-pill-btn" onClick={props.onPreviewHalalAudio}>
                <Volume2 size={12} /> Пример
              </button>
            </div>
            <label className="cc-toggle-row">
              <span>Натурални SFX (камера, врата, въздух)</span>
              <input
                type="checkbox"
                checked={branding.halalSfxEnabled !== false}
                onChange={(e) => props.onUpdateBranding({ halalSfxEnabled: e.target.checked })}
              />
            </label>
            <select
              className="cc-select"
              value={branding.halalAmbienceMode || "outdoor_breeze"}
              onChange={(e) =>
                props.onUpdateBranding({ halalAmbienceMode: e.target.value as HalalAmbienceMode })
              }
            >
              <option value="auto">🤖 Автоматично (Вън ↔ Салон)</option>
              <option value="outdoor_breeze">Лек външен вятър</option>
              <option value="gentle_rain">Тих природен дъжд</option>
              <option value="cabin_air">Тих въздух в купето</option>
              <option value="none">Без фонов шум</option>
            </select>
            <div className="cc-pill-row">
              {(
                [
                  ["subtle", "Деликатно"],
                  ["medium", "Умерено"],
                ] as Array<[HalalAudioLevel, string]>
              ).map(([lvl, label]) => (
                <button
                  key={lvl}
                  type="button"
                  className={`cc-pill-btn ${(branding.halalAmbienceLevel || "subtle") === lvl ? "active" : ""}`}
                  onClick={() => props.onUpdateBranding({ halalAmbienceLevel: lvl, halalSfxLevel: lvl })}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
        </>
      );
    }

    if (activeSheet === "style") {
      return (
        <>
          <div className="cc-sheet-section">
            <ProBrandPresetsPanel
              onApplyPreset={(preset: ProBrandStylePreset) => {
                if (preset.photoLayout) {
                  updateOverlayLayout(preset.photoLayout);
                }
                if (preset.photoFramingMode) {
                  props.onSetFramingMode(
                    preset.photoFramingMode === "full_bleed_pan"
                      ? "full_bleed_pan"
                      : "cinema_stage",
                  );
                }
              }}
              onBuildCurrentSnapshot={(nameBg) => ({
                id: `custom_photo_${Date.now().toString(36)}`,
                nameBg,
                descBg: "Потребителски Photo Studio шаблон",
                badge: "⭐",
                photoLayout: { ...normOverlayLayout },
                photoFramingMode: framingMode === "full_bleed_pan" ? "full_bleed_pan" : "smart_contain_blur",
              })}
            />
          </div>

          <div className="cc-sheet-section">
            <div className="cc-sheet-label">Формат & Кадриране</div>
            <div className="cc-pill-row">
              <button
                type="button"
                className={`cc-pill-btn ${aspectRatio === "9:16" ? "active" : ""}`}
                onClick={() => props.onSetAspectRatio("9:16")}
              >
                9:16 TikTok / Reels
              </button>
              <button
                type="button"
                className={`cc-pill-btn ${aspectRatio === "16:9" ? "active" : ""}`}
                onClick={() => props.onSetAspectRatio("16:9")}
              >
                16:9 YouTube
              </button>
            </div>
            {aspectRatio === "9:16" && (
              <div className="cc-pill-row">
                <button
                  type="button"
                  className={`cc-pill-btn ${framingMode === "cinema_stage" ? "active" : ""}`}
                  onClick={() => {
                    props.onSetFramingMode("cinema_stage");
                    if (normOverlayLayout.carVisibilityMode === "full_bleed") {
                      updateOverlayLayout({ carVisibilityMode: "car_stage" });
                    }
                  }}
                >
                  Цяла кола (Cinema Stage)
                </button>
                <button
                  type="button"
                  className={`cc-pill-btn ${framingMode === "full_bleed_pan" ? "active" : ""}`}
                  onClick={() => {
                    props.onSetFramingMode("full_bleed_pan");
                    if (normOverlayLayout.carVisibilityMode === "car_stage") {
                      updateOverlayLayout({ carVisibilityMode: "full_bleed" });
                    }
                  }}
                >
                  Пълен екран (Pan)
                </button>
              </div>
            )}
          </div>

          <div className="cc-sheet-section">
            <div className="cc-sheet-label">Елементи върху видеото</div>
            <label className="cc-toggle-row">
              <span>Динамични БГ субтитри</span>
              <input
                type="checkbox"
                checked={branding.showSubtitles}
                onChange={(e) => props.onUpdateBranding({ showSubtitles: e.target.checked })}
              />
            </label>
            <label className="cc-toggle-row">
              <span>Цена и ДДС бадж</span>
              <input
                type="checkbox"
                checked={branding.showPriceBadge}
                onChange={(e) => props.onUpdateBranding({ showPriceBadge: e.target.checked })}
              />
            </label>
            <label className="cc-toggle-row">
              <span>Лизинг лента (20% + месечна)</span>
              <input
                type="checkbox"
                checked={branding.showLeasingBar !== false}
                onChange={(e) => props.onUpdateBranding({ showLeasingBar: e.target.checked })}
              />
            </label>
            <label className="cc-toggle-row">
              <span>Горен индикатор (Екстериор / Интериор)</span>
              <input
                type="checkbox"
                checked={branding.showZoneIndicator}
                onChange={(e) => props.onUpdateBranding({ showZoneIndicator: e.target.checked })}
              />
            </label>
            <label className="cc-toggle-row">
              <span>Лента с характеристики (година, к.с., гориво)</span>
              <input
                type="checkbox"
                checked={branding.showSpecsBar !== false}
                onChange={(e) => props.onUpdateBranding({ showSpecsBar: e.target.checked })}
              />
            </label>
          </div>

          <div className="cc-sheet-section">
            <OverlayLayoutControls
              value={branding.overlayLayout}
              defaultLayout={DEFAULT_PHOTO_OVERLAY_LAYOUT}
              onChange={updateOverlayLayout}
              onReset={() => {
                props.onUpdateBranding({ overlayLayout: { ...DEFAULT_PHOTO_OVERLAY_LAYOUT } });
                props.onSetFramingMode("cinema_stage");
              }}
              dragModeActive={dragLayoutMode}
              onToggleDragMode={() => setDragLayoutMode((v) => !v)}
              compact
            />
          </div>
        </>
      );
    }

    if (activeSheet === "car") {
      return (
        <div className="cc-sheet-section">
          <input
            type="text"
            className="cc-input"
            placeholder="Търси автомобил (BMW, Mercedes, 2022)..."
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
                  disabled={rendering}
                  className={`cc-car-item ${c.id === car.id ? "selected" : ""}`}
                  onClick={() => {
                    props.onSelectCar(c);
                    setActiveSheet(null);
                  }}
                >
                  {cover && (
                    <img
                      src={cover.localPreviewUrl || cover.url}
                      alt=""
                      className="cc-car-thumb"
                    />
                  )}
                  <div className="cc-car-info">
                    <div className="cc-car-name">{c.title}</div>
                    <div className="cc-car-price">
                      {c.priceText} {c.specs.year ? `• ${c.specs.year} г.` : ""}
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      );
    }

    if (activeSheet === "export") {
      const photoChecks = evaluatePhotoPreExportChecks({
        slotsCount: slots.length,
        totalDurationSec,
        hasSyncedVoiceAudio,
        priceEur: car.priceEur || 0,
        showSubtitles: branding.showSubtitles,
        targetFps,
      });

      const handleCapturePhotoCover = async () => {
        if (capturingCover) return;
        setCapturingCover(true);
        let tempObjectUrl: string | null = null;
        try {
          const activePhotoObj = activeMonitorSlot ? photoById.get(activeMonitorSlot.photoId) : null;
          const candidateSrcs = Array.from(
            new Set(
              [
                activePhotoObj?.localPreviewUrl || "",
                activeMonitorPhotoSrc || "",
                activePhotoObj ? getThumbSrc(activePhotoObj) : "",
              ].filter(Boolean),
            ),
          );

          const tryLoadCorsImg = (src: string, useCrossOrigin: boolean) =>
            new Promise<HTMLImageElement | null>((resolve) => {
              const img = new Image();
              if (useCrossOrigin && !src.startsWith("data:") && !src.startsWith("blob:")) {
                img.crossOrigin = "anonymous";
              }
              img.onload = () => resolve(img);
              img.onerror = () => resolve(null);
              img.src = src;
            });

          let imgEl: HTMLImageElement | null = null;
          for (const src of candidateSrcs) {
            imgEl = await tryLoadCorsImg(src, true);
            if (imgEl && imgEl.naturalWidth > 0) break;
            // Secondary CORS blob fetch fallback (handles some CDNs that reject img.crossOrigin cache reuse)
            if (/^https?:\/\//i.test(src)) {
              try {
                const resp = await fetch(src, { mode: "cors" });
                if (resp.ok) {
                  const blob = await resp.blob();
                  tempObjectUrl = URL.createObjectURL(blob);
                  imgEl = await tryLoadCorsImg(tempObjectUrl, false);
                  if (imgEl && imgEl.naturalWidth > 0) break;
                }
              } catch {}
            }
          }

          // Final fallback: already-loaded monitor <img> element (verified taint-safe inside captureProCoverFrame)
          if (
            (!imgEl || imgEl.naturalWidth === 0) &&
            stagePhotoImgRef.current &&
            stagePhotoImgRef.current.complete &&
            stagePhotoImgRef.current.naturalWidth > 0
          ) {
            imgEl = stagePhotoImgRef.current;
          }

          const quote = calculateCarLeasingQuote(car);
          const res = await captureProCoverFrame({
            mediaEl: imgEl,
            carTitle: car.title,
            priceText: quote.priceBadgeText || car.priceText,
            leasingLine: quote.hasPrice
              ? `20%: ${quote.downPaymentValueText} • ${quote.monthlyValueText}`
              : undefined,
            zoneLabel: activeMonitorBadgeText || undefined,
            aspect: aspectRatio === "16:9" ? "16:9" : "9:16",
          });
          if (res) setCapturedCover(res);
        } finally {
          if (tempObjectUrl) {
            try {
              URL.revokeObjectURL(tempObjectUrl);
            } catch {}
          }
          setCapturingCover(false);
        }
      };

      return (
        <>
          <div className="cc-sheet-section">
            <ProPreExportChecklist
              checks={photoChecks}
              onFixAction={(id) => setActiveSheet(id as PhotoSheetId)}
            />
          </div>

          <div className="cc-sheet-section">
            <ProCoverPickerCard
              coverDataUrl={capturedCover?.dataUrl || null}
              busy={capturingCover}
              onCaptureCurrentFrame={() => void handleCapturePhotoCover()}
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
            <div className="cc-sheet-label">Качество & FPS</div>
            <div className="cc-pill-row">
              <button
                type="button"
                className={`cc-pill-btn ${targetFps === 60 ? "active" : ""}`}
                disabled={rendering}
                onClick={() => props.onSetTargetFps(60)}
              >
                ⚡ 60 FPS (Най-гладко)
              </button>
              <button
                type="button"
                className={`cc-pill-btn ${targetFps === 30 ? "active" : ""}`}
                disabled={rendering}
                onClick={() => props.onSetTargetFps(30)}
              >
                30 FPS Standard
              </button>
            </div>
          </div>

          {cloud24x7Ready && (
            <div className="cc-sheet-section">
              <div className="cc-sheet-label">Къде да се рендира</div>
              <div className="cc-pill-row">
                <button
                  type="button"
                  className={`cc-pill-btn ${renderLocation === "cloud_24_7" ? "active" : ""}`}
                  disabled={rendering}
                  onClick={() => props.onSetRenderLocation("cloud_24_7")}
                >
                  <Cloud size={13} /> 24/7 Облак (може да заключиш телефона)
                </button>
                <button
                  type="button"
                  className={`cc-pill-btn ${renderLocation === "local_device" ? "active" : ""}`}
                  disabled={rendering}
                  onClick={() => props.onSetRenderLocation("local_device")}
                >
                  <Cpu size={13} /> На устройството (~15s)
                </button>
              </div>
            </div>
          )}

          <div className="cc-sheet-section">
            <button
              type="button"
              className="cc-cta-btn"
              disabled={rendering || segments.length === 0}
              onClick={props.onRenderVideo}
            >
              {renderLocation === "cloud_24_7" && cloud24x7Ready ? <Cloud size={16} /> : <Film size={16} />}
              {rendering
                ? `Рендиране (${renderPct}%)...`
                : renderLocation === "cloud_24_7" && cloud24x7Ready
                  ? `Рендирай в 24/7 Облака (${targetFps} FPS)`
                  : `Рендирай 1080p • ${targetFps} FPS`}
            </button>

            {rendering && (
              <button type="button" className="cc-cta-btn danger" onClick={props.onCancelRender}>
                <Square size={14} />{" "}
                {cloudDetachedSafely ? "Затвори изчакването (облакът продължава)" : "Спри рендирането"}
              </button>
            )}
          </div>

          {activeJob?.status === "completed" && activeJob.videoUrl && (
            <div className="cc-sheet-section">
              <div className="cc-sheet-label" style={{ color: "#4ade80" }}>
                <span style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
                  <CheckCircle2 size={14} /> Готово видео ({activeJob.durationSec.toFixed(1)}s)
                </span>
              </div>
              <button
                type="button"
                className="cc-cta-btn emerald"
                onClick={(e) =>
                  void downloadMediaSafely(
                    {
                      kind: "video",
                      jobId: activeJob.id,
                      url: activeJob.videoUrl,
                      ext: activeJob.videoMimeType?.includes("webm") ? "webm" : "mp4",
                      mimeType: activeJob.videoMimeType,
                      fileName: `IS_AUTO_${car.title || car.id}`,
                    },
                    e,
                  )
                }
              >
                <Download size={15} /> Изтегли {activeJob.videoMimeType?.includes("webm") ? "WEBM" : "MP4"}
              </button>
              <button
                type="button"
                className="cc-cta-btn secondary"
                disabled={publishing || Boolean(activeJob.uploadPostPublished)}
                onClick={props.onPublishActiveJob}
              >
                <Send size={14} />{" "}
                {activeJob.uploadPostPublished
                  ? "Качено в социалните мрежи"
                  : publishing
                    ? "Качване..."
                    : "Публикувай (Upload-Post)"}
              </button>
              {props.onDeleteActiveJob && (
                <button type="button" className="cc-cta-btn danger" onClick={props.onDeleteActiveJob}>
                  <Trash2 size={14} /> Изтрий това видео
                </button>
              )}
            </div>
          )}

          <div className="cc-sheet-section">
            <div className="cc-sheet-label">Описание и хаштагове за TikTok / Reels</div>
            <textarea
              className="cc-textarea"
              readOnly
              rows={5}
              value={tiktokCaptionText}
              style={{ fontSize: 11.5, lineHeight: 1.4, opacity: 0.92 }}
            />
            <button
              type="button"
              className="cc-cta-btn secondary"
              style={{ fontSize: 12.5, padding: "8px 12px" }}
              onClick={handleCopyTikTokCaption}
            >
              {copiedCaption ? <Check size={14} /> : <Copy size={14} />}
              {copiedCaption ? "Копирано за TikTok!" : "Копирай описание за TikTok"}
            </button>
          </div>

          <div className="cc-sheet-section">
            <div style={{ display: "flex", gap: 6 }}>
              {props.onResetStudio && (
                <button
                  type="button"
                  className="cc-cta-btn secondary"
                  style={{ fontSize: 12, padding: "8px 10px" }}
                  onClick={props.onResetStudio}
                >
                  <RotateCcw size={13} /> Нулирай
                </button>
              )}
              {props.onClearAllDownloads && readyDownloadsCount > 0 && (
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
      title={car.title}
      subtitle={car.priceText}
      onTitleClick={() => setActiveSheet(activeSheet === "car" ? null : "car")}
      qualityPill={`1080p • ${targetFps}`}
      onQualityClick={() => setActiveSheet("export")}
      exportLabel={rendering ? `${renderPct}%` : "Експорт"}
      exportBusy={rendering}
      exportProgress={renderPct}
      exportDisabled={segments.length === 0}
      onExportClick={() => setActiveSheet("export")}
      onSwitchToClassic={props.onSwitchToClassic}
      statusBanner={statusBanner}
      stage={stage}
      stageFloatingRight={stageFloatingRight}
      transport={{
        currentTimeSec,
        durationSec: totalDurationSec,
        isPlaying,
        onTogglePlay: props.onTogglePlay,
        fps: targetFps,
        onStepFrame: (dir) => {
          const step = 1 / Math.max(24, targetFps || 30);
          const next = Math.max(0, Math.min(totalDurationSec, Number((currentTimeSec + dir * step).toFixed(3))));
          props.onSeek(next);
        },
        onSplitAtPlayhead: handleSplitSlotAtPlayhead,
        canSplitAtPlayhead,
        onDeleteSelected:
          explicitSelection && selectedSlot && !photoTrackLocked
            ? () => {
                props.onRemoveSlotClause(selectedSlot.segmentId, selectedSlot.spokenClause);
                setExplicitSelection(false);
              }
            : undefined,
        canDeleteSelected: Boolean(explicitSelection && selectedSlot && !photoTrackLocked),
        onJumpPrevCut:
          slots.length > 1
            ? () => {
                const target = Math.max(0, safeIdx - 1);
                props.onSelectSlot(target, true);
              }
            : undefined,
        onJumpNextCut:
          slots.length > 1
            ? () => {
                const target = Math.min(slots.length - 1, safeIdx + 1);
                props.onSelectSlot(target, true);
              }
            : undefined,
        canJumpPrev: safeIdx > 0,
        canJumpNext: safeIdx >= 0 && safeIdx < slots.length - 1,
        canUndo,
        canRedo,
        onUndo: props.onUndo,
        onRedo: props.onRedo,
        extraLeft: (
          <button
            type="button"
            className="cc-stage-chip"
            style={{ height: 26, fontSize: 11 }}
            disabled={loadingVoicePreview}
            onClick={props.onPlayWithVoice}
            title="Пусни прегледа с българския диктор"
          >
            <Volume2 size={12} />{" "}
            {loadingVoicePreview ? "..." : hasSyncedVoiceAudio ? "С глас" : "Глас"}
          </button>
        ),
      }}
      timeline={timeline}
      primaryTools={primaryTools}
      contextualTools={contextualTools}
      selectionLabel={selectedSlot ? `Кадър #${safeIdx + 1}` : undefined}
      onClearSelection={() => setExplicitSelection(false)}
      activeSheetId={activeSheet}
      activeSheetTitle={activeSheet ? sheetTitleMap[activeSheet] : undefined}
      onSelectSheet={(id) => setActiveSheet(id as PhotoSheetId)}
      sheetContent={renderSheetContent()}
    />
  );
};
