import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  CheckCircle2,
  Cloud,
  Download,
  FileText,
  Film,
  KeyRound,
  Link2,
  Magnet,
  Palette,
  Pause,
  Pencil,
  Play,
  Plus,
  Scissors,
  Sliders,
  Smartphone,
  Sparkles,
  Square,
  Tag,
  Trash2,
  Type,
  Upload,
  Wand2,
} from "lucide-react";
import type { TikTokCaptionStyleId } from "../../shared/cinema-pro-fx";
import {
  computeSubtitleTimelineLanes,
  movePresenterCueOnTimeline,
  resizePresenterCueOnTimeline,
  splitPresenterCueAtTime,
  type PresenterAutoToggle,
  type PresenterCallout,
  type PresenterEditOptions,
  type PresenterSubtitleCase,
  type PresenterSubtitleCue,
  type PresenterTimeRange,
  type PresenterVideoDiagnostics,
} from "../../shared/presenter-video-engine";
import {
  DEFAULT_PRESENTER_OVERLAY_LAYOUT,
  normalizeVideoOverlayLayout,
  resolvePresenterOverlayLayout,
  type VideoOverlayLayoutConfig,
} from "../../shared/video-overlay-layout";
import type { ClientCarListing } from "../api";
import { isMobileConstrainedBrowser } from "../clip-analyzer";
import type { PresenterRenderResult } from "../presenter-video-client";
import { downloadMediaSafely } from "../video-download";
import {
  CapCutCenterTimeline,
  CapCutEditorShell,
  TikTokSafeZoneOverlay,
  formatCapCutTime,
  useCompositionGridGuide,
  type CapCutToolItem,
  type TimelineSnapGuideState,
} from "./CapCutEditorShell";
import {
  ProFilmstripLayer,
  type ProMinimapSegment,
  type ProTimelineTrackDef,
} from "./ProTimelineWidgets";
import {
  ProCompositionGridOverlay,
  ProCoverPickerCard,
  ProPreExportChecklist,
} from "./ProEditorPanels";
import { evaluatePresenterPreExportChecks } from "../../shared/pro-editor-presets";
import { captureProCoverFrame } from "../pro-cover-generator";
import {
  findMagneticSnapTarget,
  type TimelineSnapCandidate,
} from "../../shared/pro-timeline-utils";
import {
  OverlayLayoutControls,
  StageOverlayDragLayer,
  type StageDragHandleItem,
} from "./OverlayLayoutControls";

export interface PresenterCapCutStudioProps {
  runtimeMode: "node_server" | "static_cloud";
  renderLocation: "cloud_24_7" | "local_device";
  sourceUrl: string;
  filename: string;
  uploading: boolean;
  diagnostics: PresenterVideoDiagnostics | null;
  inventory: ClientCarListing[];
  options: PresenterEditOptions;
  cues: PresenterSubtitleCue[];
  selectedCueId: string | null;
  activeCueId: string | null;
  callouts: PresenterCallout[];
  waveformPeaks: number[];
  effectiveDurationSec: number;
  currentTime: number;
  isPlaying: boolean;
  showSafeZoneGuide: boolean;
  syncOffsetSec: number;
  cuesNeuralAligned: boolean;
  hasManualTimingEdits: boolean;
  hasUsableGeminiKey: boolean;
  transcribing: boolean;
  transcribeStatus: string;
  transcribeModel: string;
  aligningNeural: boolean;
  alignStatus: string;
  rendering: boolean;
  renderProgress: number;
  renderStage: string;
  renderResult: PresenterRenderResult | null;
  activeCloudJob: {
    jobId: string;
    title: string;
    progress: number;
    stage: string;
    detached: boolean;
  } | null;
  canPip: boolean;
  pipActive: boolean;
  errorMsg: string;
  inlineGeminiKey: string;
  savingKey: boolean;
  canUndo: boolean;
  canRedo: boolean;
  outputSpecLabelBg: string;
  outputFps: number;
  videoRef: React.RefObject<HTMLVideoElement | null>;
  overlayCanvasRef: React.RefObject<HTMLCanvasElement | null>;
  onSwitchToClassic: () => void;
  onPickVideoFile: () => void;
  onPickSrtFile: () => void;
  onSelectLinkedCar: (carId: string) => void;
  onSetOptions: React.Dispatch<React.SetStateAction<PresenterEditOptions>>;
  onSetShowSafeZoneGuide: (v: boolean) => void;
  onTogglePlay: () => void;
  onSeek: (timeSec: number, opts?: { fromScrub?: boolean }) => void;
  onScrubEnd: () => void;
  onSelectCue: (cueId: string | null) => void;
  onCuesChange: (
    nextCues: PresenterSubtitleCue[],
    opts?: { recordUndoFrom?: PresenterSubtitleCue[] },
  ) => void;
  onCalloutsChange: (nextCallouts: PresenterCallout[]) => void;
  onAddCueAtTime: (startSec?: number) => void;
  onDeleteCue: (cueId: string) => void;
  onEditCueText: (cueId: string, newText: string) => void;
  onAddCallout: () => void;
  onUndo: () => void;
  onRedo: () => void;
  onAutoTranscribe: () => void;
  onNeuralAlign: () => void;
  onApplyGlossary: () => void;
  onDownloadSrt: () => void;
  onShiftSync: (deltaSec: number) => void;
  onResetSync: () => void;
  onSetInlineGeminiKey: (val: string) => void;
  onSaveInlineGeminiKey: () => void;
  onSetRenderLocation: (loc: "cloud_24_7" | "local_device") => void;
  onStartRender: () => void;
  onCancelRender: () => void;
  onTogglePip: () => void;
  onDismissCloudMonitor: (jobId: string) => void;
  onReportError: (msg: string) => void;
}

type PresenterSheetId =
  | "edit_cue"
  | "subtitles"
  | "style"
  | "callouts"
  | "fx"
  | "media"
  | "export"
  | null;

const LANE_H = 38;
const LANE_GAP = 4;

const WaveformCanvas: React.FC<{
  peaks: number[];
  silenceRanges: PresenterTimeRange[];
  durationSec: number;
  widthPx: number;
}> = React.memo(({ peaks, silenceRanges, durationSec, widthPx }) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = Math.max(120, Math.min(8192, Math.round(widthPx)));
    const h = 30;
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    // Silence zones subtle shading
    ctx.fillStyle = "rgba(239, 68, 68, 0.2)";
    for (const sr of silenceRanges) {
      const x1 = (sr.startSec / Math.max(0.5, durationSec)) * w;
      const x2 = (sr.endSec / Math.max(0.5, durationSec)) * w;
      ctx.fillRect(x1, 0, Math.max(2, x2 - x1), h);
    }

    if (peaks.length === 0) {
      ctx.fillStyle = "rgba(52, 211, 153, 0.3)";
      ctx.fillRect(0, h / 2 - 0.5, w, 1);
      return;
    }

    const barCount = Math.max(40, Math.min(peaks.length, Math.floor(w / 3)));
    const barW = Math.max(1.4, w / barCount - 1);
    const midY = h / 2;
    ctx.fillStyle = "#34d399";
    for (let i = 0; i < barCount; i++) {
      const idx = Math.min(peaks.length - 1, Math.floor((i / barCount) * peaks.length));
      const amp = Math.max(0.06, Math.min(1, peaks[idx] || 0));
      const barH = Math.max(2, amp * (h - 6));
      const x = (i / barCount) * w;
      ctx.fillRect(x, midY - barH / 2, barW, barH);
    }
  }, [peaks, silenceRanges, durationSec, widthPx]);

  return (
    <canvas
      ref={canvasRef}
      style={{ width: widthPx, height: 30, display: "block", pointerEvents: "none" }}
    />
  );
});

export const PresenterCapCutStudio: React.FC<PresenterCapCutStudioProps> = (props) => {
  const {
    runtimeMode,
    renderLocation,
    sourceUrl,
    filename,
    uploading,
    diagnostics,
    inventory,
    options,
    cues,
    selectedCueId,
    activeCueId,
    callouts,
    waveformPeaks,
    effectiveDurationSec,
    currentTime,
    isPlaying,
    showSafeZoneGuide,
    syncOffsetSec,
    cuesNeuralAligned,
    hasManualTimingEdits,
    hasUsableGeminiKey,
    transcribing,
    transcribeStatus,
    transcribeModel,
    aligningNeural,
    alignStatus,
    rendering,
    renderProgress,
    renderStage,
    renderResult,
    activeCloudJob,
    canPip,
    pipActive,
    errorMsg,
    inlineGeminiKey,
    savingKey,
    canUndo,
    canRedo,
    outputSpecLabelBg,
    outputFps,
    videoRef,
    overlayCanvasRef,
  } = props;

  const [activeSheet, setActiveSheet] = useState<PresenterSheetId>(null);
  const [snapEnabled, setSnapEnabled] = useState<boolean>(true);
  const [rippleMode, setRippleMode] = useState<boolean>(false);
  const [showRenderedMonitor, setShowRenderedMonitor] = useState<boolean>(false);
  const [showGridGuide, setShowGridGuide] = useCompositionGridGuide();
  const [capturedCover, setCapturedCover] = useState<{
    dataUrl: string;
    blob: Blob;
    filename: string;
  } | null>(null);
  const [capturingCover, setCapturingCover] = useState<boolean>(false);
  const [playbackRate, setPlaybackRate] = useState<number>(1);
  const [subsTrackLocked, setSubsTrackLocked] = useState<boolean>(false);
  const [calloutsTrackLocked, setCalloutsTrackLocked] = useState<boolean>(false);
  const [audioTrackMuted, setAudioTrackMuted] = useState<boolean>(false);
  const [selectedCalloutId, setSelectedCalloutId] = useState<string | null>(null);
  const [filmstripFrames, setFilmstripFrames] = useState<Array<{ tSec: number; dataUrl: string }>>([]);
  const [dragInfo, setDragInfo] = useState<{
    cueId: string;
    startSec: number;
    endSec: number;
    deltaSec: number;
  } | null>(null);
  const [calloutDragInfo, setCalloutDragInfo] = useState<{
    calloutId: string;
    startSec: number;
    endSec: number;
  } | null>(null);
  const activeDragCleanupRef = useRef<(() => void) | null>(null);
  const cuesRef = useRef(cues);
  const calloutsRef = useRef(callouts);
  const currentTimeRef = useRef(currentTime);
  cuesRef.current = cues;
  calloutsRef.current = callouts;
  currentTimeRef.current = currentTime;

  useEffect(() => {
    return () => {
      activeDragCleanupRef.current?.();
    };
  }, []);

  useEffect(() => {
    if (!renderResult) setShowRenderedMonitor(false);
  }, [renderResult]);

  // Keep video playbackRate and mute state synchronized with Pro Timeline controls
  useEffect(() => {
    const vid = videoRef.current;
    if (!vid) return;
    try {
      vid.playbackRate = playbackRate;
      vid.muted = audioTrackMuted;
    } catch {}
  }, [playbackRate, audioTrackMuted, videoRef, sourceUrl]);

  // Lightweight async video filmstrip extraction for V1 track (low-memory 96px thumbnails, auto-disposes decoder;
  // skipped on constrained mobile/iOS Safari to avoid allocating a second simultaneous 4K hardware video decoder)
  useEffect(() => {
    if (!sourceUrl || effectiveDurationSec < 0.5 || isMobileConstrainedBrowser()) {
      setFilmstripFrames([]);
      return;
    }
    let cancelled = false;
    const sampleCount = Math.max(6, Math.min(14, Math.ceil(effectiveDurationSec / 2.2)));
    const vid = document.createElement("video");
    vid.muted = true;
    vid.playsInline = true;
    vid.preload = "auto";
    vid.crossOrigin = "anonymous";
    vid.src = sourceUrl;

    const extract = async () => {
      try {
        await new Promise<void>((resolve, reject) => {
          const t = window.setTimeout(() => reject(new Error("timeout")), 4000);
          vid.onloadeddata = () => {
            window.clearTimeout(t);
            resolve();
          };
          vid.onerror = () => {
            window.clearTimeout(t);
            reject(new Error("video error"));
          };
        });
        if (cancelled) return;
        const canvas = document.createElement("canvas");
        const aspect = vid.videoWidth && vid.videoHeight ? vid.videoWidth / vid.videoHeight : 9 / 16;
        const h = 72;
        const w = Math.max(40, Math.min(128, Math.round(h * aspect)));
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext("2d");
        if (!ctx) return;

        const out: Array<{ tSec: number; dataUrl: string }> = [];
        for (let i = 0; i < sampleCount; i++) {
          if (cancelled) return;
          const tSec = Number(
            Math.min(
              Math.max(0.05, effectiveDurationSec - 0.1),
              ((i + 0.5) / sampleCount) * effectiveDurationSec,
            ).toFixed(2),
          );
          await new Promise<void>((resolve) => {
            const to = window.setTimeout(resolve, 650);
            vid.onseeked = () => {
              window.clearTimeout(to);
              resolve();
            };
            try {
              vid.currentTime = tSec;
            } catch {
              window.clearTimeout(to);
              resolve();
            }
          });
          if (cancelled) return;
          try {
            ctx.drawImage(vid, 0, 0, w, h);
            out.push({ tSec, dataUrl: canvas.toDataURL("image/jpeg", 0.55) });
          } catch {}
        }
        if (!cancelled && out.length > 0) {
          setFilmstripFrames(out);
        }
      } catch {
        // Non-fatal: timeline works cleanly without filmstrip frames
      } finally {
        try {
          vid.pause();
          vid.removeAttribute("src");
          vid.load();
        } catch {}
      }
    };

    void extract();
    return () => {
      cancelled = true;
      try {
        vid.pause();
        vid.removeAttribute("src");
        vid.load();
      } catch {}
    };
  }, [sourceUrl, effectiveDurationSec]);

  const laneLayout = useMemo(() => computeSubtitleTimelineLanes(cues), [cues]);
  const subsTrackHeight = Math.max(
    42,
    laneLayout.laneCount * LANE_H + Math.max(0, laneLayout.laneCount - 1) * LANE_GAP + 6,
  );

  const selectedCue = useMemo(
    () => (selectedCueId ? cues.find((c) => c.id === selectedCueId) || null : null),
    [cues, selectedCueId],
  );
  const selectedCueIndex = useMemo(
    () => (selectedCue ? cues.findIndex((c) => c.id === selectedCue.id) : -1),
    [cues, selectedCue],
  );

  const activeOrSelectedCue = useMemo(() => {
    if (selectedCue) return selectedCue;
    if (activeCueId) return cues.find((c) => c.id === activeCueId) || null;
    return cues.find((c) => currentTime >= c.startSec && currentTime <= c.endSec) || null;
  }, [selectedCue, activeCueId, cues, currentTime]);

  const canSplitSelectedCue = useMemo(() => {
    if (!selectedCue || subsTrackLocked) return false;
    const words = selectedCue.text.trim().split(/\s+/).filter(Boolean);
    if (words.length < 2) return false;
    return selectedCue.endSec - selectedCue.startSec >= 0.35;
  }, [selectedCue, subsTrackLocked]);

  const canSplitPlayheadCue = useMemo(() => {
    if (!activeOrSelectedCue || subsTrackLocked) return false;
    const words = activeOrSelectedCue.text.trim().split(/\s+/).filter(Boolean);
    if (words.length < 2) return false;
    return activeOrSelectedCue.endSec - activeOrSelectedCue.startSec >= 0.35;
  }, [activeOrSelectedCue, subsTrackLocked]);

  const handleSplitSelectedCue = () => {
    const targetCue = activeOrSelectedCue;
    if (!targetCue || subsTrackLocked) return;
    const splitAt =
      currentTime > targetCue.startSec + 0.12 && currentTime < targetCue.endSec - 0.12
        ? currentTime
        : Number(((targetCue.startSec + targetCue.endSec) / 2).toFixed(2));
    const res = splitPresenterCueAtTime(cues, targetCue.id, splitAt);
    if (res) {
      props.onCuesChange(res.cues, { recordUndoFrom: cues });
      props.onSelectCue(res.rightCue.id);
    }
  };

  const beginCueDrag = (
    e: React.PointerEvent<HTMLDivElement>,
    kind: "move" | "resize-start" | "resize-end",
    cue: PresenterSubtitleCue,
    pxPerSec: number,
    setDragLock: (locked: boolean) => void,
    setSnapGuide: (guide: TimelineSnapGuideState | null) => void,
  ) => {
    if (rendering || subsTrackLocked) return;
    e.stopPropagation();
    e.preventDefault();
    activeDragCleanupRef.current?.();

    const startX = e.clientX;
    const origCues = cuesRef.current;
    const origStart = cue.startSec;
    const origEnd = cue.endSec;
    let moved = false;
    let latestCues: PresenterSubtitleCue[] | null = null;
    const snapSec = snapEnabled ? Math.min(0.28, Math.max(0.06, 12 / Math.max(18, pxPerSec))) : 0;

    setDragLock(true);
    setSelectedCalloutId(null);
    const wasAlreadySelected = selectedCueId === cue.id;
    props.onSelectCue(cue.id);

    const onMove = (ev: PointerEvent) => {
      const dx = ev.clientX - startX;
      if (!moved && Math.abs(dx) < 4) return;
      moved = true;
      const deltaSec = dx / Math.max(18, pxPerSec);

      if (kind === "move") {
        const res = movePresenterCueOnTimeline({
          cues: origCues,
          cueId: cue.id,
          targetStartSec: origStart + deltaSec,
          durationSec: effectiveDurationSec,
          playheadSec: currentTimeRef.current,
          snapThresholdSec: snapSec,
          rippleFollowing: rippleMode,
          sortByTime: false,
        });
        latestCues = res.cues;
        const mStart = res.movedCue?.startSec ?? origStart;
        const mEnd = res.movedCue?.endSec ?? origEnd;
        setSnapGuide(
          res.snappedAtSec !== null
            ? {
                sec: res.snappedAtSec,
                label: res.snappedKind === "playhead" ? "Игла" : "Субтитър",
              }
            : null,
        );
        setDragInfo({
          cueId: cue.id,
          startSec: mStart,
          endSec: mEnd,
          deltaSec: mStart - origStart,
        });
        props.onCuesChange(res.cues);
      } else {
        const edge = kind === "resize-start" ? "start" : "end";
        const target = edge === "start" ? origStart + deltaSec : origEnd + deltaSec;
        const res = resizePresenterCueOnTimeline({
          cues: origCues,
          cueId: cue.id,
          edge,
          targetTimeSec: target,
          durationSec: effectiveDurationSec,
          playheadSec: currentTimeRef.current,
          snapThresholdSec: snapSec,
          sortByTime: false,
        });
        latestCues = res.cues;
        const rStart = res.resizedCue?.startSec ?? origStart;
        const rEnd = res.resizedCue?.endSec ?? origEnd;
        setSnapGuide(
          res.snappedAtSec !== null
            ? {
                sec: res.snappedAtSec,
                label: res.snappedKind === "playhead" ? "Игла" : "Субтитър",
              }
            : null,
        );
        setDragInfo({
          cueId: cue.id,
          startSec: rStart,
          endSec: rEnd,
          deltaSec: edge === "start" ? rStart - origStart : rEnd - origEnd,
        });
        props.onCuesChange(res.cues);
      }
    };

    const cleanup = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      setDragLock(false);
      setSnapGuide(null);
      setDragInfo(null);
      activeDragCleanupRef.current = null;
    };

    const onUp = () => {
      cleanup();
      if (moved && latestCues) {
        const sorted = [...latestCues].sort((a, b) => a.startSec - b.startSec);
        props.onCuesChange(sorted, { recordUndoFrom: origCues });
      } else if (!moved && kind === "move") {
        props.onSeek(Math.min(effectiveDurationSec, origStart + 0.03));
        if (wasAlreadySelected) {
          setActiveSheet("edit_cue");
        }
      }
    };

    activeDragCleanupRef.current = cleanup;
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  };

  const beginCalloutDrag = (
    e: React.PointerEvent<HTMLDivElement>,
    kind: "move" | "resize-start" | "resize-end",
    co: PresenterCallout,
    pxPerSec: number,
    markers: Array<{ sec: number; label: string }>,
    setDragLock: (locked: boolean) => void,
    setSnapGuide: (guide: TimelineSnapGuideState | null) => void,
  ) => {
    if (rendering || calloutsTrackLocked) return;
    e.stopPropagation();
    e.preventDefault();
    activeDragCleanupRef.current?.();

    const startX = e.clientX;
    const origStart = co.startSec;
    const origEnd = co.endSec;
    const origDur = Math.max(0.4, origEnd - origStart);
    let moved = false;

    const snapCandidates: TimelineSnapCandidate[] = [
      { sec: currentTimeRef.current, kind: "playhead", label: "Игла" },
      ...markers.map((m) => ({ sec: m.sec, kind: "marker" as const, label: m.label })),
      ...cuesRef.current.flatMap((c) => [
        { sec: c.startSec, kind: "cue" as const, label: "Субтитър" },
        { sec: c.endSec, kind: "cue" as const, label: "Субтитър" },
      ]),
    ];

    setDragLock(true);
    props.onSelectCue(null);
    setSelectedCalloutId(co.id);

    const onMove = (ev: PointerEvent) => {
      const dx = ev.clientX - startX;
      if (!moved && Math.abs(dx) < 4) return;
      moved = true;
      const dt = dx / Math.max(18, pxPerSec);
      let nextStart = origStart;
      let nextEnd = origEnd;
      let snapHit: { sec: number; label?: string | null } | null = null;

      if (kind === "move") {
        const rawStart = Math.max(0, Math.min(effectiveDurationSec - origDur, origStart + dt));
        const sn = findMagneticSnapTarget(rawStart, snapCandidates, pxPerSec, {
          enabled: snapEnabled,
          thresholdPx: 9,
          minSec: 0,
          maxSec: Math.max(0, effectiveDurationSec - origDur),
        });
        nextStart = Number(sn.sec.toFixed(2));
        nextEnd = Number(Math.min(effectiveDurationSec, nextStart + origDur).toFixed(2));
        if (sn.snapped && sn.targetSec !== null) snapHit = { sec: sn.targetSec, label: sn.label };
      } else if (kind === "resize-start") {
        const sn = findMagneticSnapTarget(origStart + dt, snapCandidates, pxPerSec, {
          enabled: snapEnabled,
          thresholdPx: 9,
          minSec: 0,
          maxSec: Math.max(0, origEnd - 0.4),
        });
        nextStart = Number(sn.sec.toFixed(2));
        if (sn.snapped && sn.targetSec !== null) snapHit = { sec: sn.targetSec, label: sn.label };
      } else {
        const sn = findMagneticSnapTarget(origEnd + dt, snapCandidates, pxPerSec, {
          enabled: snapEnabled,
          thresholdPx: 9,
          minSec: origStart + 0.4,
          maxSec: effectiveDurationSec,
        });
        nextEnd = Number(sn.sec.toFixed(2));
        if (sn.snapped && sn.targetSec !== null) snapHit = { sec: sn.targetSec, label: sn.label };
      }

      setSnapGuide(snapHit);
      setCalloutDragInfo({ calloutId: co.id, startSec: nextStart, endSec: nextEnd });
      props.onCalloutsChange(
        calloutsRef.current.map((item) =>
          item.id === co.id ? { ...item, startSec: nextStart, endSec: nextEnd } : item,
        ),
      );
    };

    const cleanup = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      setDragLock(false);
      setSnapGuide(null);
      setCalloutDragInfo(null);
      activeDragCleanupRef.current = null;
    };

    const onUp = () => {
      const wasMoved = moved;
      cleanup();
      if (!wasMoved && kind === "move") {
        props.onSeek(Math.min(effectiveDurationSec, origStart + 0.05));
        setActiveSheet("callouts");
      }
    };

    activeDragCleanupRef.current = cleanup;
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  };

  // Primary Bottom Bar
  const primaryTools: CapCutToolItem[] = [
    {
      id: "subtitles",
      label: "Субтитри",
      icon: <Type size={19} />,
      badge: cues.length || null,
      accent: cues.length === 0 ? "primary" : "default",
    },
    {
      id: "style",
      label: "Стил",
      icon: <Palette size={19} />,
    },
    {
      id: "callouts",
      label: "Табелки",
      icon: <Tag size={19} />,
      badge: callouts.length || null,
    },
    {
      id: "fx",
      label: "Обработка",
      icon: <Sliders size={19} />,
    },
    {
      id: "media",
      label: "Видео",
      icon: <Upload size={19} />,
    },
    {
      id: "export",
      label: "Експорт",
      icon: <Download size={19} />,
      accent: renderResult ? "emerald" : "primary",
    },
  ];

  // Contextual Bar when a Subtitle Block is selected on the timeline
  const contextualTools: CapCutToolItem[] | null =
    selectedCue && sourceUrl
      ? [
          {
            id: "ctx_edit",
            label: "Текст",
            icon: <Pencil size={19} />,
            accent: "primary",
            disabled: subsTrackLocked || rendering,
            onClick: () => {
              if (!subsTrackLocked) setActiveSheet("edit_cue");
            },
          },
          {
            id: "ctx_split",
            label: "Раздели",
            icon: <Scissors size={19} />,
            disabled: subsTrackLocked || !canSplitSelectedCue || rendering,
            onClick: handleSplitSelectedCue,
          },
          {
            id: "ctx_add",
            label: "+ Тук",
            icon: <Plus size={19} />,
            disabled: subsTrackLocked || rendering,
            onClick: () => {
              if (!subsTrackLocked) props.onAddCueAtTime(Number(currentTime.toFixed(2)));
            },
          },
          {
            id: "ctx_ripple",
            label: rippleMode ? "+ Следващи" : "Само таба",
            icon: <Link2 size={19} />,
            active: rippleMode,
            disabled: subsTrackLocked,
            onClick: () => {
              if (!subsTrackLocked) setRippleMode((v) => !v);
            },
          },
          {
            id: "ctx_delete",
            label: "Изтрий",
            icon: <Trash2 size={19} />,
            accent: "danger",
            disabled: subsTrackLocked || rendering,
            onClick: () => {
              if (!subsTrackLocked) props.onDeleteCue(selectedCue.id);
            },
          },
        ]
      : null;

  const sheetTitleMap: Record<Exclude<PresenterSheetId, null>, string> = {
    edit_cue: selectedCueIndex >= 0 ? `Субтитър #${selectedCueIndex + 1}` : "Редакция на субтитър",
    subtitles: `БГ Субтитри (${cues.length})`,
    style: "Стил субтитри & IS AUTO Бадж",
    callouts: `Инфо-табелки (${callouts.length})`,
    fx: "Умна обработка на видео & глас",
    media: "Видео файл & Свързана обява",
    export: "Експорт 1080p MP4 & .SRT",
  };

  // Status banner
  const statusBanner = rendering ? (
    <>
      <span style={{ color: "#38bdf8", fontWeight: 700 }}>
        {renderStage || `Обработка (${renderProgress}%)...`}
      </span>
      <div style={{ display: "flex", gap: 6 }}>
        {canPip && (
          <button
            type="button"
            className="cc-pill-btn"
            style={{ padding: "4px 8px", fontSize: 11 }}
            onClick={props.onTogglePip}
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
  ) : errorMsg ? (
    <span style={{ color: "#fca5a5", fontWeight: 600 }}>⚠️ {errorMsg}</span>
  ) : transcribing || aligningNeural ? (
    <span style={{ color: "#38bdf8", fontWeight: 700 }}>
      ⏳ {transcribing ? transcribeStatus || "AI генерира БГ субтитри..." : alignStatus || "Neural CTC синхрон..."}
    </span>
  ) : activeCloudJob ? (
    <>
      <span style={{ color: "#38bdf8", fontWeight: 700 }}>
        ☁️ 24/7 Облак ({activeCloudJob.progress}%): {activeCloudJob.title}
      </span>
      <button
        type="button"
        className="cc-pill-btn"
        style={{ padding: "4px 8px", fontSize: 11 }}
        onClick={() => props.onDismissCloudMonitor(activeCloudJob.jobId)}
      >
        ✕ Скрий
      </button>
    </>
  ) : null;

  useEffect(() => {
    if (showRenderedMonitor && renderResult) {
      try {
        videoRef.current?.pause();
      } catch {}
    }
  }, [showRenderedMonitor, renderResult, videoRef]);

  const [dragLayoutMode, setDragLayoutMode] = useState(false);

  const stageW = options.aspectRatio === "16:9" ? 1920 : 1080;
  const stageH = options.aspectRatio === "16:9" ? 1080 : 1920;

  const normOverlayLayout = useMemo(
    () => normalizeVideoOverlayLayout(options.overlayLayout, DEFAULT_PRESENTER_OVERLAY_LAYOUT),
    [options.overlayLayout],
  );

  const resolvedPresenterLayout = useMemo(
    () =>
      resolvePresenterOverlayLayout({
        width: stageW,
        height: stageH,
        faceProtectionShift: options.faceProtectionShift,
        layout: options.overlayLayout,
      }),
    [stageW, stageH, options.faceProtectionShift, options.overlayLayout],
  );

  const updateOverlayLayout = (patch: Partial<VideoOverlayLayoutConfig>) => {
    props.onSetOptions((prev) => {
      const merged = normalizeVideoOverlayLayout(
        { ...(prev.overlayLayout || {}), ...patch },
        DEFAULT_PRESENTER_OVERLAY_LAYOUT,
      );
      const enableBadge =
        patch.titlePlacement !== undefined ||
        patch.titleYPct !== undefined ||
        patch.titleOffsetXPct !== undefined;
      return {
        ...prev,
        ...(enableBadge && !prev.showTopBrandBadge ? { showTopBrandBadge: true } : {}),
        overlayLayout: merged,
      };
    });
  };

  const presenterDragHandles = useMemo<StageDragHandleItem[]>(() => {
    const items: StageDragHandleItem[] = [
      {
        id: "car",
        label: "Видео / Кола (Нагоре/Надолу)",
        yPct:
          ((resolvedPresenterLayout.carStage.topY + resolvedPresenterLayout.carStage.height * 0.4) /
            stageH) *
          100,
        centerXPct: 50,
        offsetXPct: 0,
        widthPct: 50,
        heightPct: 11,
        color: "#0ea5e9",
      },
      {
        id: "title",
        label: "Бадж IS AUTO / Цена",
        yPct: (resolvedPresenterLayout.brandBadgeTopY / stageH) * 100,
        centerXPct: (resolvedPresenterLayout.brandBadgeCenterX / stageW) * 100,
        offsetXPct: normOverlayLayout.titleOffsetXPct,
        widthPct: 68,
        heightPct: 6.5,
        color: "#3b82f6",
      },
      {
        id: "price",
        label: "Инфо-табелки (Callouts)",
        yPct: (resolvedPresenterLayout.calloutTopY / stageH) * 100,
        centerXPct: (resolvedPresenterLayout.calloutCenterX / stageW) * 100,
        offsetXPct: normOverlayLayout.priceOffsetXPct,
        widthPct: 64,
        heightPct: 6.5,
        color: "#e62e3d",
      },
    ];
    if (options.subtitlesEnabled) {
      items.push({
        id: "subtitle",
        label: "Субтитри",
        yPct: Math.max(4, ((resolvedPresenterLayout.subtitleCenterY - 52) / stageH) * 100),
        centerXPct: (resolvedPresenterLayout.subtitleCenterX / stageW) * 100,
        offsetXPct: normOverlayLayout.subtitleOffsetXPct,
        widthPct: 72,
        heightPct: 7.5,
        color: "#eab308",
      });
    }
    return items;
  }, [resolvedPresenterLayout, stageW, stageH, normOverlayLayout, options.subtitlesEnabled]);

  // Stage (empty picker OR live video + 60fps canvas overlay — kept mounted across monitor toggle!)
  const showingRendered = Boolean(showRenderedMonitor && renderResult?.videoUrl);

  const presenterVideoStyle = useMemo<React.CSSProperties | undefined>(() => {
    if (showingRendered) return { display: "none" };
    if (normOverlayLayout.carVisibilityMode === "car_stage") {
      return {
        position: "absolute",
        left: `${((resolvedPresenterLayout.carStage.leftX / stageW) * 100).toFixed(2)}%`,
        top: `${((resolvedPresenterLayout.carStage.topY / stageH) * 100).toFixed(2)}%`,
        width: `${((resolvedPresenterLayout.carStage.width / stageW) * 100).toFixed(2)}%`,
        height: `${((resolvedPresenterLayout.carStage.height / stageH) * 100).toFixed(2)}%`,
        objectFit: "contain",
      };
    }
    if (
      Math.abs(normOverlayLayout.carOffsetYPct) >= 0.2 ||
      Math.abs(normOverlayLayout.carScale - 1) >= 0.01
    ) {
      return {
        transform: `translateY(${normOverlayLayout.carOffsetYPct.toFixed(1)}%) scale(${Math.max(
          1,
          normOverlayLayout.carScale,
        ).toFixed(3)})`,
      };
    }
    return undefined;
  }, [showingRendered, normOverlayLayout, resolvedPresenterLayout.carStage, stageW, stageH]);

  const stage = !sourceUrl ? (
    <div className="cc-empty-stage">
      <Upload size={32} style={{ color: "#e62e3d" }} />
      <h3>Качи видео с презентатор</h3>
      <p>
        Системата генерира точни БГ субтитри и ти дава лесен CapCut таймлайн за 1-клик корекция и експорт.
      </p>
      <button
        type="button"
        className="cc-cta-btn"
        disabled={uploading}
        onClick={props.onPickVideoFile}
      >
        <Upload size={16} />
        {uploading ? "Зареждане и диагностика..." : "Избери видео (MP4 / MOV / iPhone)"}
      </button>
      {renderResult && (
        <button
          type="button"
          className="cc-cta-btn emerald"
          onClick={() => setActiveSheet("export")}
        >
          <CheckCircle2 size={15} /> Готово облачно видео — Изтегли
        </button>
      )}
    </div>
  ) : (
    <div
      className={`cc-stage-frame ${options.aspectRatio === "16:9" ? "ratio-16-9" : ""}`}
      onClick={() => {
        if (!showingRendered && !dragLayoutMode) props.onTogglePlay();
      }}
    >
      {showingRendered && renderResult && (
        <video
          key={renderResult.videoUrl}
          src={renderResult.videoUrl}
          poster={renderResult.coverUrl}
          controls
          playsInline
          onClick={(e) => e.stopPropagation()}
        />
      )}
      <video
        ref={videoRef}
        src={sourceUrl}
        playsInline
        preload="auto"
        className="presenter-stage-video"
        style={presenterVideoStyle}
      />
      <canvas
        ref={overlayCanvasRef}
        className="presenter-stage-overlay"
        style={showingRendered ? { display: "none" } : undefined}
      />
      {!showingRendered && !dragLayoutMode && (
        <div className={`cc-stage-play-hint ${!isPlaying ? "visible" : ""}`}>
          <div className="cc-stage-play-badge">
            {isPlaying ? <Pause size={22} /> : <Play size={22} style={{ marginLeft: 3 }} />}
          </div>
        </div>
      )}
      {showGridGuide && <ProCompositionGridOverlay />}
      {showSafeZoneGuide && showingRendered && options.aspectRatio === "9:16" && (
        <TikTokSafeZoneOverlay />
      )}
      <StageOverlayDragLayer
        active={dragLayoutMode && !showingRendered && Boolean(sourceUrl)}
        handles={presenterDragHandles}
        carOffsetYPct={normOverlayLayout.carOffsetYPct}
        onUpdateLayout={updateOverlayLayout}
      />
    </div>
  );

  const stageFloatingRight = sourceUrl ? (
    <>
      {!showingRendered && (
        <button
          type="button"
          className={`cc-stage-chip ${dragLayoutMode ? "active" : ""}`}
          onClick={() => setDragLayoutMode((v) => !v)}
          title="Мести с пръст или мишка баджа, табелките, субтитрите и колата"
        >
          ✋ {dragLayoutMode ? "Готово" : "Позиции"}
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
      <button
        type="button"
        className="cc-stage-chip"
        onClick={() =>
          props.onSetOptions((p) => ({
            ...p,
            aspectRatio: p.aspectRatio === "9:16" ? "16:9" : "9:16",
          }))
        }
      >
        {options.aspectRatio}
      </button>
      <button
        type="button"
        className={`cc-stage-chip ${showSafeZoneGuide ? "active" : ""}`}
        onClick={() => props.onSetShowSafeZoneGuide(!showSafeZoneGuide)}
        title="Покажи TikTok / Reels Safe-Zone"
      >
        📐 Safe
      </button>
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
  ) : null;

  const presenterTrackDefs = useMemo<ProTimelineTrackDef[]>(() => {
    const list: ProTimelineTrackDef[] = [];
    if (filmstripFrames.length > 0) {
      list.push({
        id: "v1_presenter",
        badge: "V1",
        label: "Видео",
        kind: "video",
        heightPx: 42,
      });
    }
    list.push({
      id: "a1_voice",
      badge: "A1",
      label: "Глас",
      kind: "audio",
      heightPx: 30,
      muted: audioTrackMuted,
      onToggleMute: () => setAudioTrackMuted((v) => !v),
    });
    list.push({
      id: "t1_cues",
      badge: "T",
      label: "Субтитри",
      kind: "subtitle",
      heightPx: subsTrackHeight,
      locked: subsTrackLocked,
      onToggleLock: () => setSubsTrackLocked((v) => !v),
    });
    if (callouts.length > 0) {
      list.push({
        id: "fx_callouts",
        badge: "🏷️",
        label: "Табелки",
        kind: "callout",
        heightPx: 30,
        locked: calloutsTrackLocked,
        onToggleLock: () => setCalloutsTrackLocked((v) => !v),
      });
    }
    return list;
  }, [
    filmstripFrames.length,
    audioTrackMuted,
    subsTrackHeight,
    subsTrackLocked,
    callouts.length,
    calloutsTrackLocked,
  ]);

  const presenterMinimapSegments = useMemo<ProMinimapSegment[]>(() => {
    const segs: ProMinimapSegment[] = cues.map((c) => ({
      startSec: c.startSec,
      endSec: c.endSec,
      color: "#f59e0b",
      selected: c.id === selectedCueId,
    }));
    for (const sr of diagnostics?.silenceRanges || []) {
      segs.push({
        startSec: sr.startSec,
        endSec: sr.endSec,
        color: "rgba(239, 68, 68, 0.72)",
      });
    }
    return segs;
  }, [cues, selectedCueId, diagnostics?.silenceRanges]);

  // Timeline (CapCut Pro fixed center needle + V1 filmstrip + audio waveform + draggable/resizable subtitles & callouts)
  const timeline = sourceUrl ? (
    <CapCutCenterTimeline
      durationSec={effectiveDurationSec}
      currentTimeSec={currentTime}
      isPlaying={isPlaying}
      fps={outputFps}
      tracks={presenterTrackDefs}
      minimapSegments={presenterMinimapSegments}
      snapEnabled={snapEnabled}
      onToggleSnap={() => setSnapEnabled((v) => !v)}
      onSplitAtPlayhead={handleSplitSelectedCue}
      canSplitAtPlayhead={canSplitPlayheadCue}
      splitTitle="Раздели субтитъра на иглата (S)"
      onSeek={(t, opts) => {
        props.onSeek(t, opts);
        if (opts?.keepPlaying && videoRef.current?.paused) {
          void videoRef.current.play().catch(() => {});
        }
      }}
      onScrubEnd={props.onScrubEnd}
      timelineKey={sourceUrl}
      onEmptyTrackTap={() => {
        props.onSelectCue(null);
        setSelectedCalloutId(null);
      }}
      headerLeft={
        <span className="cc-pro-tl-count">
          <strong style={{ color: "#fff" }}>{cues.length}</strong> субт.
        </span>
      }
      headerRight={
        <button
          type="button"
          className="cc-icon-mini-btn"
          style={{
            width: "auto",
            padding: "0 6px",
            fontSize: 10.5,
            gap: 3,
            color: rippleMode ? "#f59e0b" : "#94a3b8",
          }}
          onClick={() => setRippleMode((v) => !v)}
          title="Ripple режим — местенето на субтитър измества и следващите"
        >
          <Magnet size={11} /> Ripple
        </button>
      }
    >
      {({ halfW, pxPerSec, markers, setDragLock, setSnapGuide }) => (
        <>
          {/* Track 0 (V1): Lightweight Presenter Video Filmstrip */}
          {filmstripFrames.length > 0 && (
            <div className="cc-track-row presenter-video-track">
              <div
                className="cc-presenter-filmstrip-box"
                style={{
                  left: halfW,
                  width: Math.max(80, Math.round(effectiveDurationSec * pxPerSec)),
                }}
              >
                <ProFilmstripLayer
                  frames={filmstripFrames}
                  srcStart={0}
                  srcEnd={effectiveDurationSec}
                  widthPx={Math.max(80, Math.round(effectiveDurationSec * pxPerSec))}
                />
                <div className="cc-presenter-filmstrip-scrim" />
              </div>
            </div>
          )}

          {/* Track 1 (A1): Audio Waveform + Clickable Silence Zones */}
          <div className={`cc-track-row audio-track ${audioTrackMuted ? "is-muted-track" : ""}`}>
            <div
              className="cc-wave-track-box"
              style={{ left: halfW, width: Math.max(80, Math.round(effectiveDurationSec * pxPerSec)) }}
            >
              <WaveformCanvas
                peaks={waveformPeaks}
                silenceRanges={diagnostics?.silenceRanges || []}
                durationSec={effectiveDurationSec}
                widthPx={Math.max(80, Math.round(effectiveDurationSec * pxPerSec))}
              />
              {(diagnostics?.silenceRanges || []).map((sr, sIdx) => {
                const sLeft = sr.startSec * pxPerSec;
                const sWidth = Math.max(8, (sr.endSec - sr.startSec) * pxPerSec);
                if (sWidth < 14) return null;
                return (
                  <button
                    key={`sil_${sIdx}`}
                    type="button"
                    data-capcut-interactive="true"
                    className="cc-pro-silence-hit"
                    style={{ left: sLeft, width: sWidth }}
                    onClick={(e) => {
                      e.stopPropagation();
                      props.onSeek(sr.startSec);
                    }}
                    title={`Пауза ${(sr.endSec - sr.startSec).toFixed(1)}s (${formatCapCutTime(sr.startSec)}) — кликни за скок`}
                  />
                );
              })}
            </div>
          </div>

          {/* Track 2 (T): Draggable & Resizable Subtitle Blocks */}
          <div
            className={`cc-track-row ${subsTrackLocked ? "is-locked-track" : ""}`}
            style={{ height: subsTrackHeight }}
          >
            {cues.map((cue, idx) => {
              const left = halfW + cue.startSec * pxPerSec;
              const lane = laneLayout.laneByCueId[cue.id] ?? 0;
              const rawW = Math.max(12, (cue.endSec - cue.startSec) * pxPerSec - 2);
              const nextSameLane = cues.slice(idx + 1).find((c2) => (laneLayout.laneByCueId[c2.id] ?? 0) === lane);
              const maxNonOverlapPx = nextSameLane
                ? Math.max(12, (nextSameLane.startSec - cue.startSec) * pxPerSec - 2)
                : rawW;
              const width = Math.min(maxNonOverlapPx, rawW);
              const top = 3 + lane * (LANE_H + LANE_GAP);
              const isSelected = cue.id === selectedCueId;
              const isActiveNow = cue.id === activeCueId;
              const isDraggingThis = dragInfo?.cueId === cue.id;

              return (
                <div
                  key={cue.id}
                  data-capcut-interactive="true"
                  className={[
                    "cc-sub-block",
                    isActiveNow ? "is-active-now" : "",
                    isSelected ? "is-selected" : "",
                  ]
                    .filter(Boolean)
                    .join(" ")}
                  style={{ left, width, top, height: LANE_H }}
                  onPointerDown={(e) =>
                    beginCueDrag(e, "move", cue, pxPerSec, setDragLock, setSnapGuide)
                  }
                  onDoubleClick={() => {
                    props.onSelectCue(cue.id);
                    setActiveSheet("edit_cue");
                  }}
                >
                  {isDraggingThis && dragInfo && (
                    <span className="cc-drag-pill">
                      {formatCapCutTime(dragInfo.startSec)} → {formatCapCutTime(dragInfo.endSec)}
                    </span>
                  )}

                  {isSelected && !subsTrackLocked && (
                    <div
                      data-capcut-interactive="true"
                      className="cc-trim-handle left"
                      onPointerDown={(e) =>
                        beginCueDrag(e, "resize-start", cue, pxPerSec, setDragLock, setSnapGuide)
                      }
                      onClick={(e) => e.stopPropagation()}
                    />
                  )}

                  <span className="cc-sub-idx">#{idx + 1}</span>
                  <span className="cc-sub-text">{cue.text}</span>

                  {isSelected && !subsTrackLocked && (
                    <div
                      data-capcut-interactive="true"
                      className="cc-trim-handle right"
                      onPointerDown={(e) =>
                        beginCueDrag(e, "resize-end", cue, pxPerSec, setDragLock, setSnapGuide)
                      }
                      onClick={(e) => e.stopPropagation()}
                    />
                  )}
                </div>
              );
            })}

            {/* CapCut Quick '+' Button at end of track to add subtitle */}
            <button
              type="button"
              data-capcut-interactive="true"
              className="cc-add-tile"
              style={{ left: halfW + effectiveDurationSec * pxPerSec + 10, top: 3, height: LANE_H, bottom: "auto" }}
              onClick={() => props.onAddCueAtTime(Number(currentTime.toFixed(2)))}
              title="Добави нов субтитър на текущата секунда"
            >
              <Plus size={18} />
            </button>
          </div>

          {/* Track 3 (🏷️): Draggable & Resizable Callouts */}
          {callouts.length > 0 && (
            <div className={`cc-track-row callout-track ${calloutsTrackLocked ? "is-locked-track" : ""}`}>
              {callouts.map((co) => {
                const isCoSelected = selectedCalloutId === co.id;
                const isCoDragging = calloutDragInfo?.calloutId === co.id;
                return (
                  <div
                    key={co.id}
                    data-capcut-interactive="true"
                    className={`cc-callout-block ${isCoSelected ? "is-selected" : ""}`}
                    style={{
                      left: halfW + co.startSec * pxPerSec,
                      width: Math.max(46, (co.endSec - co.startSec) * pxPerSec),
                    }}
                    onPointerDown={(e) =>
                      beginCalloutDrag(e, "move", co, pxPerSec, markers, setDragLock, setSnapGuide)
                    }
                    onDoubleClick={(e) => {
                      e.stopPropagation();
                      setActiveSheet("callouts");
                    }}
                    title={`${co.text} (${formatCapCutTime(co.startSec)} → ${formatCapCutTime(co.endSec)}) • Влачи за местене`}
                  >
                    {isCoDragging && calloutDragInfo && (
                      <span className="cc-drag-pill">
                        {formatCapCutTime(calloutDragInfo.startSec)} →{" "}
                        {formatCapCutTime(calloutDragInfo.endSec)}
                      </span>
                    )}
                    {isCoSelected && !calloutsTrackLocked && (
                      <div
                        data-capcut-interactive="true"
                        className="cc-trim-handle left"
                        onPointerDown={(e) =>
                          beginCalloutDrag(
                            e,
                            "resize-start",
                            co,
                            pxPerSec,
                            markers,
                            setDragLock,
                            setSnapGuide,
                          )
                        }
                        onClick={(e) => e.stopPropagation()}
                      />
                    )}
                    <span className="cc-callout-text">🏷️ {co.text}</span>
                    {isCoSelected && !calloutsTrackLocked && (
                      <div
                        data-capcut-interactive="true"
                        className="cc-trim-handle right"
                        onPointerDown={(e) =>
                          beginCalloutDrag(
                            e,
                            "resize-end",
                            co,
                            pxPerSec,
                            markers,
                            setDragLock,
                            setSnapGuide,
                          )
                        }
                        onClick={(e) => e.stopPropagation()}
                      />
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </>
      )}
    </CapCutCenterTimeline>
  ) : (
    <div style={{ padding: "14px 16px", textAlign: "center", fontSize: 12, color: "#64748b" }}>
      Качи видео по-горе, за да се появи CapCut таймлайнът със звук и субтитри.
    </div>
  );

  // Sheet Contents
  const renderSheetContent = () => {
    if (activeSheet === "edit_cue" && selectedCue) {
      return (
        <>
          <div className="cc-sheet-section">
            <div className="cc-sheet-label">
              <span>Текст на репликата</span>
              <span style={{ fontFamily: "var(--font-mono)" }}>
                {formatCapCutTime(selectedCue.startSec)} → {formatCapCutTime(selectedCue.endSec)}
              </span>
            </div>
            <textarea
              className="cc-textarea"
              rows={3}
              value={selectedCue.text}
              onChange={(e) => props.onEditCueText(selectedCue.id, e.target.value)}
              placeholder="Напиши текста на субтитъра..."
            />
            <div className="cc-pill-row">
              <button
                type="button"
                className="cc-pill-btn"
                disabled={!canSplitSelectedCue}
                onClick={handleSplitSelectedCue}
              >
                <Scissors size={13} /> Раздели на курсора
              </button>
              <button
                type="button"
                className="cc-pill-btn"
                onClick={() => {
                  const res = movePresenterCueOnTimeline({
                    cues,
                    cueId: selectedCue.id,
                    targetStartSec: currentTime,
                    durationSec: effectiveDurationSec,
                    snapThresholdSec: 0,
                    rippleFollowing: rippleMode,
                    sortByTime: true,
                  });
                  props.onCuesChange(res.cues, { recordUndoFrom: cues });
                }}
              >
                Премести на бялата линия
              </button>
              <button
                type="button"
                className="cc-pill-btn"
                style={{ color: "#fca5a5" }}
                onClick={() => {
                  props.onDeleteCue(selectedCue.id);
                  setActiveSheet(null);
                }}
              >
                <Trash2 size={13} /> Изтрий
              </button>
            </div>
          </div>
        </>
      );
    }

    if (activeSheet === "subtitles") {
      return (
        <>
          <div className="cc-sheet-section">
            <button
              type="button"
              className="cc-cta-btn"
              disabled={transcribing || !sourceUrl || !diagnostics?.hasAudio}
              onClick={props.onAutoTranscribe}
            >
              <Sparkles size={16} />
              {transcribing ? "AI генерира БГ субтитри..." : "✨ Авто БГ Субтитри (AI)"}
            </button>

            <div className="cc-pill-row">
              <button
                type="button"
                className="cc-pill-btn"
                disabled={!sourceUrl}
                onClick={() => props.onAddCueAtTime(Number(currentTime.toFixed(2)))}
              >
                <Plus size={13} /> Субтитър тук
              </button>
              <button type="button" className="cc-pill-btn" onClick={props.onPickSrtFile}>
                📥 Импорт .SRT
              </button>
              {cues.length > 0 && (
                <>
                  <button
                    type="button"
                    className="cc-pill-btn"
                    disabled={aligningNeural || transcribing}
                    onClick={props.onNeuralAlign}
                  >
                    🎯 {aligningNeural ? "Синхрон..." : "Neural Синхрон"}
                  </button>
                  <button type="button" className="cc-pill-btn" onClick={props.onApplyGlossary}>
                    🔧 Авто Речник
                  </button>
                  <button type="button" className="cc-pill-btn" onClick={props.onDownloadSrt}>
                    📤 .SRT
                  </button>
                </>
              )}
            </div>

            {transcribeModel && (
              <div style={{ fontSize: 11.5, color: "#4ade80" }}>
                ✅ {transcribeModel} • {cues.length} реплики
              </div>
            )}
          </div>

          {!hasUsableGeminiKey && (
            <div className="cc-sheet-section">
              <div className="cc-sheet-label">
                <span style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
                  <KeyRound size={13} /> Gemini API ключ за AI субтитри
                </span>
              </div>
              <div style={{ display: "flex", gap: 6 }}>
                <input
                  type="password"
                  className="cc-input"
                  placeholder="AIzaSy..."
                  value={inlineGeminiKey}
                  onChange={(e) => props.onSetInlineGeminiKey(e.target.value)}
                />
                <button
                  type="button"
                  className="cc-pill-btn active"
                  disabled={savingKey}
                  onClick={props.onSaveInlineGeminiKey}
                >
                  {savingKey ? "..." : "Запази"}
                </button>
              </div>
            </div>
          )}

          {cues.length > 0 && (
            <div className="cc-sheet-section">
              <div className="cc-sheet-label">
                <span>Синхрон на всички субтитри</span>
                <span style={{ color: "#38bdf8", fontFamily: "var(--font-mono)" }}>
                  {hasManualTimingEdits
                    ? "Ръчен"
                    : syncOffsetSec === 0
                      ? cuesNeuralAligned
                        ? "Neural ms"
                        : "Авто"
                      : `${syncOffsetSec > 0 ? "+" : ""}${syncOffsetSec.toFixed(2)}s`}
                </span>
              </div>
              <div className="cc-pill-row">
                <button type="button" className="cc-pill-btn" onClick={() => props.onShiftSync(-0.25)}>
                  -0.25s
                </button>
                <button type="button" className="cc-pill-btn" onClick={() => props.onShiftSync(-0.05)}>
                  -0.05s
                </button>
                <button type="button" className="cc-pill-btn" onClick={() => props.onShiftSync(0.05)}>
                  +0.05s
                </button>
                <button type="button" className="cc-pill-btn" onClick={() => props.onShiftSync(0.25)}>
                  +0.25s
                </button>
                {syncOffsetSec !== 0 && (
                  <button type="button" className="cc-pill-btn active" onClick={props.onResetSync}>
                    ↺ 0.00s
                  </button>
                )}
              </div>

              <div className="cc-sheet-label" style={{ marginTop: 4 }}>
                <span>Реплики (натисни за редакция)</span>
              </div>
              <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                {cues.map((c, idx) => (
                  <div
                    key={c.id}
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: 6,
                      padding: "6px 8px",
                      borderRadius: 8,
                      background: c.id === selectedCueId ? "#252b38" : "#161920",
                      border:
                        c.id === selectedCueId
                          ? "1px solid rgba(255,255,255,0.45)"
                          : "1px solid rgba(255,255,255,0.06)",
                    }}
                  >
                    <button
                      type="button"
                      className="cc-pill-btn"
                      style={{ padding: "3px 6px", fontSize: 10.5 }}
                      onClick={() => {
                        props.onSelectCue(c.id);
                        props.onSeek(c.startSec + 0.03);
                      }}
                    >
                      #{idx + 1}
                    </button>
                    <input
                      type="text"
                      className="cc-input"
                      style={{ padding: "5px 8px", fontSize: 12 }}
                      value={c.text}
                      onFocus={() => {
                        props.onSelectCue(c.id);
                        props.onSeek(c.startSec + 0.03);
                      }}
                      onChange={(e) => props.onEditCueText(c.id, e.target.value)}
                    />
                    <button
                      type="button"
                      className="cc-icon-mini-btn"
                      style={{ color: "#fca5a5" }}
                      onClick={() => props.onDeleteCue(c.id)}
                    >
                      <Trash2 size={13} />
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}
        </>
      );
    }

    if (activeSheet === "style") {
      return (
        <>
          <div className="cc-sheet-section">
            <div className="cc-sheet-label">Стил на субтитрите</div>
            <div className="cc-pill-row">
              {(
                [
                  { id: "capcut_pro", label: "🔥 Pro Pop" },
                  { id: "luxury_glass", label: "💎 Luxury Glass" },
                  { id: "minimal_editorial", label: "🎬 Minimal" },
                ] as Array<{ id: TikTokCaptionStyleId; label: string }>
              ).map((s) => (
                <button
                  key={s.id}
                  type="button"
                  className={`cc-pill-btn ${options.captionStyle === s.id ? "active" : ""}`}
                  onClick={() => props.onSetOptions((p) => ({ ...p, captionStyle: s.id }))}
                >
                  {s.label}
                </button>
              ))}
            </div>
          </div>

          <div className="cc-sheet-section">
            <div className="cc-sheet-label">Регистър на буквите</div>
            <div className="cc-pill-row">
              {(
                [
                  { id: "upper", label: "ГЛАВНИ" },
                  { id: "smart", label: "Умен" },
                  { id: "sentence", label: "Нормален" },
                ] as Array<{ id: PresenterSubtitleCase; label: string }>
              ).map((m) => (
                <button
                  key={m.id}
                  type="button"
                  className={`cc-pill-btn ${options.subtitleCase === m.id ? "active" : ""}`}
                  onClick={() => props.onSetOptions((p) => ({ ...p, subtitleCase: m.id }))}
                >
                  {m.label}
                </button>
              ))}
            </div>
          </div>

          <div className="cc-sheet-section">
            <label className="cc-toggle-row">
              <span>Вгради субтитрите във видеото</span>
              <input
                type="checkbox"
                checked={options.subtitlesEnabled}
                onChange={(e) =>
                  props.onSetOptions((p) => ({ ...p, subtitlesEnabled: e.target.checked }))
                }
              />
            </label>
            <label className="cc-toggle-row">
              <span>Защита на лицето (по-ниско)</span>
              <input
                type="checkbox"
                checked={options.faceProtectionShift}
                onChange={(e) =>
                  props.onSetOptions((p) => ({ ...p, faceProtectionShift: e.target.checked }))
                }
              />
            </label>
            <label className="cc-toggle-row">
              <span>Горен бадж „IS AUTO • ВАРНА“</span>
              <input
                type="checkbox"
                checked={options.showTopBrandBadge}
                onChange={(e) =>
                  props.onSetOptions((p) => ({ ...p, showTopBrandBadge: e.target.checked }))
                }
              />
            </label>
            {options.showTopBrandBadge && (
              <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                <input
                  type="text"
                  className="cc-input"
                  placeholder="Модел (напр. Mercedes GLE 400d)"
                  value={options.carTitle}
                  onChange={(e) => props.onSetOptions((p) => ({ ...p, carTitle: e.target.value }))}
                />
                <input
                  type="text"
                  className="cc-input"
                  placeholder="Цена (напр. 64 900 €)"
                  value={options.carPriceText}
                  onChange={(e) =>
                    props.onSetOptions((p) => ({ ...p, carPriceText: e.target.value }))
                  }
                />
              </div>
            )}
          </div>

          <div className="cc-sheet-section">
            <OverlayLayoutControls
              value={options.overlayLayout}
              defaultLayout={DEFAULT_PRESENTER_OVERLAY_LAYOUT}
              onChange={updateOverlayLayout}
              onReset={() => updateOverlayLayout({ ...DEFAULT_PRESENTER_OVERLAY_LAYOUT })}
              titleSectionLabel="🏷️ Бадж (IS AUTO • Модел & Цена)"
              priceSectionLabel="📌 Инфо-табелки (Callouts)"
              subtitleSectionLabel="💬 Субтитри"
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

    if (activeSheet === "callouts") {
      return (
        <div className="cc-sheet-section">
          <button
            type="button"
            className="cc-cta-btn secondary"
            disabled={!sourceUrl}
            onClick={props.onAddCallout}
          >
            <Plus size={15} /> Добави табелка на {formatCapCutTime(currentTime)}
          </button>
          {callouts.length === 0 ? (
            <div style={{ fontSize: 12, color: "#94a3b8", textAlign: "center", padding: 10 }}>
              Няма инфо-табелки. Добави цена, пробег или „БЕЗ УДАР“ в точната секунда.
            </div>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              {callouts.map((co) => (
                <div
                  key={co.id}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 6,
                    padding: 7,
                    borderRadius: 8,
                    background: "#161920",
                  }}
                >
                  <input
                    type="text"
                    className="cc-input"
                    style={{ padding: "5px 8px", fontSize: 12 }}
                    value={co.text}
                    onChange={(e) =>
                      props.onCalloutsChange(
                        callouts.map((x) => (x.id === co.id ? { ...x, text: e.target.value } : x)),
                      )
                    }
                  />
                  <button
                    type="button"
                    className="cc-icon-mini-btn"
                    style={{ color: "#fca5a5" }}
                    onClick={() => props.onCalloutsChange(callouts.filter((x) => x.id !== co.id))}
                  >
                    <Trash2 size={13} />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      );
    }

    if (activeSheet === "fx") {
      const triToggle = (
        label: string,
        val: PresenterAutoToggle,
        onChange: (v: PresenterAutoToggle) => void,
      ) => (
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 8,
            padding: "8px 10px",
            borderRadius: 10,
            background: "#181b22",
          }}
        >
          <span style={{ fontSize: 12, fontWeight: 600 }}>{label}</span>
          <div style={{ display: "flex", gap: 4 }}>
            {(["auto", "on", "off"] as PresenterAutoToggle[]).map((m) => (
              <button
                key={m}
                type="button"
                className={`cc-pill-btn ${val === m ? "active" : ""}`}
                style={{ padding: "4px 7px", fontSize: 11 }}
                onClick={() => onChange(m)}
              >
                {m === "auto" ? "Авто" : m === "on" ? "Вкл" : "Изкл"}
              </button>
            ))}
          </div>
        </div>
      );

      return (
        <div className="cc-sheet-section">
          <div className="cc-sheet-label">Умна обработка (100% Халал • 0% музика)</div>
          <label className="cc-toggle-row">
            <span>Ясен студиен глас (Speech EQ & -14 LUFS)</span>
            <input
              type="checkbox"
              checked={options.audioMastering}
              onChange={(e) =>
                props.onSetOptions((p) => ({ ...p, audioMastering: e.target.checked }))
              }
            />
          </label>
          {triToggle("Изрежи паузи (Jump-Cuts)", options.autoTrimSilences, (v) =>
            props.onSetOptions((p) => ({ ...p, autoTrimSilences: v })),
          )}
          {triToggle("Чисти вятър / шум", options.autoDenoise, (v) =>
            props.onSetOptions((p) => ({ ...p, autoDenoise: v })),
          )}
          {triToggle("Стабилизация", options.autoStabilize, (v) =>
            props.onSetOptions((p) => ({ ...p, autoStabilize: v })),
          )}
          {triToggle("HDR → SDR & Цветове", options.autoColorAndHdr, (v) =>
            props.onSetOptions((p) => ({ ...p, autoColorAndHdr: v })),
          )}
        </div>
      );
    }

    if (activeSheet === "media") {
      return (
        <>
          <div className="cc-sheet-section">
            <button
              type="button"
              className="cc-cta-btn secondary"
              disabled={uploading || rendering}
              onClick={props.onPickVideoFile}
            >
              <Upload size={15} /> {filename ? "Смени видео файла" : "Избери видео файл"}
            </button>
            {filename && (
              <div style={{ fontSize: 11.5, color: "#94a3b8" }}>Текущ файл: {filename}</div>
            )}
          </div>
          <div className="cc-sheet-section">
            <div className="cc-sheet-label">Свържи с обява от IS AUTO (по избор)</div>
            <select
              className="cc-select"
              value={inventory.find((c) => c.title === options.carTitle)?.id || ""}
              onChange={(e) => props.onSelectLinkedCar(e.target.value)}
            >
              <option value="">— Без обява (свободно видео) —</option>
              {inventory.slice(0, 80).map((c) => (
                <option key={c.id} value={c.id}>
                  {c.title} {c.priceText ? `(${c.priceText})` : ""}
                </option>
              ))}
            </select>
          </div>
        </>
      );
    }

    if (activeSheet === "export") {
      const presenterChecks = evaluatePresenterPreExportChecks({
        hasVideo: Boolean(sourceUrl),
        durationSec: effectiveDurationSec,
        cuesCount: cues.length,
        cuesNeuralAligned,
        hasLinkedCar: Boolean(options.carTitle?.trim()),
        outputFps,
      });

      const handleCapturePresenterCover = async () => {
        if (capturingCover) return;
        setCapturingCover(true);
        try {
          const res = await captureProCoverFrame({
            mediaEl: videoRef.current,
            carTitle: options.carTitle || filename || "IS AUTO Варна",
            priceText: options.carPriceText || undefined,
            aspect: options.aspectRatio === "16:9" ? "16:9" : "9:16",
          });
          if (res) setCapturedCover(res);
        } finally {
          setCapturingCover(false);
        }
      };

      return (
        <>
          <div className="cc-sheet-section">
            <ProPreExportChecklist
              checks={presenterChecks}
              onFixAction={(id) => setActiveSheet(id as PresenterSheetId)}
            />
          </div>

          {sourceUrl && (
            <div className="cc-sheet-section">
              <ProCoverPickerCard
                coverDataUrl={capturedCover?.dataUrl || null}
                busy={capturingCover}
                onCaptureCurrentFrame={() => void handleCapturePresenterCover()}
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
          )}

          {runtimeMode === "static_cloud" && (
            <div className="cc-sheet-section">
              <div className="cc-sheet-label">Къде да се рендира</div>
              <div className="cc-pill-row">
                <button
                  type="button"
                  className={`cc-pill-btn ${renderLocation === "cloud_24_7" ? "active" : ""}`}
                  disabled={rendering}
                  onClick={() => props.onSetRenderLocation("cloud_24_7")}
                >
                  <Cloud size={13} /> 24/7 Облак
                </button>
                <button
                  type="button"
                  className={`cc-pill-btn ${renderLocation === "local_device" ? "active" : ""}`}
                  disabled={rendering}
                  onClick={() => props.onSetRenderLocation("local_device")}
                >
                  <Smartphone size={13} /> На телефона
                </button>
              </div>
            </div>
          )}

          <div className="cc-sheet-section">
            <div className="cc-sheet-label">Качество ({outputSpecLabelBg})</div>
            <div className="cc-pill-row">
              <button
                type="button"
                className={`cc-pill-btn ${options.targetFps === 60 ? "active" : ""}`}
                disabled={rendering}
                onClick={() => props.onSetOptions((p) => ({ ...p, targetFps: 60 }))}
              >
                ⚡ 60 FPS
              </button>
              <button
                type="button"
                className={`cc-pill-btn ${options.targetFps === 30 ? "active" : ""}`}
                disabled={rendering}
                onClick={() => props.onSetOptions((p) => ({ ...p, targetFps: 30 }))}
              >
                30 FPS
              </button>
              <button
                type="button"
                className={`cc-pill-btn ${options.qualityPreset === "max" ? "active" : ""}`}
                disabled={rendering}
                onClick={() => props.onSetOptions((p) => ({ ...p, qualityPreset: "max" }))}
              >
                💎 Макс
              </button>
              <button
                type="button"
                className={`cc-pill-btn ${options.qualityPreset === "balanced" ? "active" : ""}`}
                disabled={rendering}
                onClick={() => props.onSetOptions((p) => ({ ...p, qualityPreset: "balanced" }))}
              >
                Балансиран
              </button>
            </div>
          </div>

          <div className="cc-sheet-section">
            <button
              type="button"
              className="cc-cta-btn"
              disabled={!sourceUrl || rendering || transcribing}
              onClick={props.onStartRender}
            >
              {runtimeMode === "static_cloud" && renderLocation === "cloud_24_7" ? (
                <Cloud size={16} />
              ) : (
                <Film size={16} />
              )}
              {rendering
                ? `Обработка (${renderProgress}%)...`
                : runtimeMode === "static_cloud" && renderLocation === "cloud_24_7"
                  ? `Рендирай в 24/7 Облака (${outputFps} FPS)`
                  : `Експортирай 1080p • ${outputFps} FPS MP4`}
            </button>
            {rendering && (
              <button type="button" className="cc-cta-btn danger" onClick={props.onCancelRender}>
                <Square size={14} /> Откажи
              </button>
            )}
          </div>

          {renderResult && (
            <div className="cc-sheet-section">
              <div className="cc-sheet-label" style={{ color: "#4ade80" }}>
                <span style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
                  <CheckCircle2 size={14} /> Готово видео
                  {renderResult.qaReport ? ` • QA ${renderResult.qaReport.score}/100` : ""}
                </span>
              </div>
              <button
                type="button"
                className="cc-cta-btn emerald"
                onClick={(e) => {
                  const isWebm = Boolean(renderResult.videoMimeType?.includes("webm"));
                  const actualFps = Math.round(renderResult.qaReport?.fps || options.targetFps || 60);
                  void downloadMediaSafely(
                    {
                      kind: "video",
                      jobId: renderResult.jobId,
                      blob: renderResult.videoBlob,
                      url: renderResult.videoUrl,
                      ext: isWebm ? "webm" : "mp4",
                      mimeType:
                        renderResult.videoMimeType || (isWebm ? "video/webm" : "video/mp4"),
                      fileName: `IS_AUTO_Presenter_${options.carTitle || filename || renderResult.jobId}_1080p_${actualFps}fps`,
                    },
                    e,
                  ).then((dl) => {
                    if (!dl.ok && dl.error) props.onReportError(dl.error);
                  });
                }}
              >
                <Download size={15} /> Изтегли{" "}
                {renderResult.videoMimeType?.includes("webm") ? "WEBM" : "1080p MP4"}
              </button>
              <button
                type="button"
                className="cc-cta-btn secondary"
                onClick={() => {
                  if (renderResult.srtUrl) {
                    const a = document.createElement("a");
                    a.href = renderResult.srtUrl;
                    a.download = `IS_AUTO_${(options.carTitle || renderResult.jobId).replace(/[^\p{L}\p{N}_-]+/gu, "_")}.srt`;
                    a.click();
                  } else {
                    props.onDownloadSrt();
                  }
                }}
              >
                <FileText size={14} /> Изтегли .SRT субтитри
              </button>
            </div>
          )}
        </>
      );
    }

    return null;
  };

  return (
    <CapCutEditorShell
      title={options.carTitle || filename || "Презентатор & Субтитри"}
      subtitle={sourceUrl ? `${cues.length} реплики` : "Качи видео"}
      onTitleClick={() => setActiveSheet(activeSheet === "media" ? null : "media")}
      qualityPill={`1080p • ${outputFps}`}
      onQualityClick={() => setActiveSheet("export")}
      exportLabel={rendering ? `${renderProgress}%` : "Експорт"}
      exportBusy={rendering}
      exportProgress={renderProgress}
      exportDisabled={!sourceUrl || transcribing}
      onExportClick={() => setActiveSheet("export")}
      onSwitchToClassic={props.onSwitchToClassic}
      statusBanner={statusBanner}
      stage={stage}
      stageFloatingRight={stageFloatingRight}
      transport={{
        currentTimeSec: currentTime,
        durationSec: effectiveDurationSec,
        isPlaying,
        onTogglePlay: props.onTogglePlay,
        playDisabled: !sourceUrl,
        fps: outputFps,
        onStepFrame: (dir) => {
          const step = 1 / Math.max(24, outputFps || 30);
          const next = Math.max(
            0,
            Math.min(effectiveDurationSec, Number((currentTime + dir * step).toFixed(3))),
          );
          props.onSeek(next);
        },
        playbackRate,
        onCyclePlaybackRate: () => {
          const rates = [0.5, 1, 1.5, 2];
          const idx = rates.indexOf(playbackRate);
          setPlaybackRate(rates[(idx + 1) % rates.length]);
        },
        onSplitAtPlayhead: handleSplitSelectedCue,
        canSplitAtPlayhead: canSplitPlayheadCue,
        onDeleteSelected:
          selectedCue && !subsTrackLocked
            ? () => {
                props.onDeleteCue(selectedCue.id);
                props.onSelectCue(null);
              }
            : selectedCalloutId && !calloutsTrackLocked
              ? () => {
                  props.onCalloutsChange(callouts.filter((c) => c.id !== selectedCalloutId));
                  setSelectedCalloutId(null);
                }
              : undefined,
        canDeleteSelected: Boolean(
          (selectedCue && !subsTrackLocked) || (selectedCalloutId && !calloutsTrackLocked),
        ),
        onJumpPrevCut:
          sourceUrl && cues.length > 0
            ? () => {
                const prevCue = [...cues].reverse().find((c) => c.startSec < currentTime - 0.15);
                if (prevCue) {
                  props.onSelectCue(prevCue.id);
                  props.onSeek(prevCue.startSec + 0.02);
                } else {
                  props.onSeek(0);
                }
              }
            : undefined,
        onJumpNextCut:
          sourceUrl && cues.length > 0
            ? () => {
                const nextCue = cues.find((c) => c.startSec > currentTime + 0.15);
                if (nextCue) {
                  props.onSelectCue(nextCue.id);
                  props.onSeek(nextCue.startSec + 0.02);
                }
              }
            : undefined,
        canJumpPrev: currentTime > 0.08,
        canJumpNext: cues.some((c) => c.startSec > currentTime + 0.15),
        canUndo,
        canRedo,
        onUndo: props.onUndo,
        onRedo: props.onRedo,
        extraLeft:
          sourceUrl && cues.length === 0 ? (
            <button
              type="button"
              className="cc-stage-chip active"
              style={{ height: 26, fontSize: 11 }}
              disabled={transcribing || !diagnostics?.hasAudio}
              onClick={props.onAutoTranscribe}
            >
              <Wand2 size={12} /> {transcribing ? "AI..." : "AI Субтитри"}
            </button>
          ) : null,
      }}
      timeline={timeline}
      primaryTools={primaryTools}
      contextualTools={contextualTools}
      selectionLabel={selectedCueIndex >= 0 ? `Субтитър #${selectedCueIndex + 1}` : undefined}
      onClearSelection={() => props.onSelectCue(null)}
      activeSheetId={activeSheet}
      activeSheetTitle={activeSheet ? sheetTitleMap[activeSheet] : undefined}
      onSelectSheet={(id) => setActiveSheet(id as PresenterSheetId)}
      sheetContent={renderSheetContent()}
    />
  );
};
