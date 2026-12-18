import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ChevronLeft,
  ChevronRight,
  Crosshair,
  GripVertical,
  Link2,
  Magnet,
  Maximize2,
  Pause,
  Play,
  Plus,
  Redo2,
  Scissors,
  Trash2,
  Undo2,
  Volume2,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import {
  buildSubtitleTimelineRulerTicks,
  computeSubtitleTimelineLanes,
  movePresenterCueOnTimeline,
  resizePresenterCueOnTimeline,
  selectActivePresenterCueAndWord,
  splitPresenterCueAtTime,
  type PresenterCallout,
  type PresenterSubtitleCue,
  type PresenterTimeRange,
  type SubtitleTimelineSnapKind,
} from "../../shared/presenter-video-engine";

export interface SubtitleTimelineEditorProps {
  cues: PresenterSubtitleCue[];
  callouts?: PresenterCallout[];
  durationSec: number;
  currentTime: number;
  isPlaying: boolean;
  selectedCueId: string | null;
  onSelectCue: (cueId: string | null) => void;
  onCuesChange: (
    nextCues: PresenterSubtitleCue[],
    opts?: { recordUndoFrom?: PresenterSubtitleCue[] },
  ) => void;
  onCalloutsChange?: (nextCallouts: PresenterCallout[]) => void;
  onSeek: (timeSec: number, opts?: { fromScrub?: boolean }) => void;
  onScrubEnd?: () => void;
  onTogglePlay: () => void;
  onAddCueAtTime: (startSec: number) => void;
  onDeleteCue: (cueId: string) => void;
  onEditCueText: (cueId: string, newText: string) => void;
  onUndo?: () => void;
  onRedo?: () => void;
  canUndo?: boolean;
  canRedo?: boolean;
  waveformPeaks?: number[];
  silenceRanges?: PresenterTimeRange[];
  hasManualTimingEdits?: boolean;
  timelineKey?: string;
  disabled?: boolean;
}

type DragKind = "move-cue" | "resize-start" | "resize-end" | "move-callout" | "scrub-ruler";

interface ActiveDragState {
  kind: DragKind;
  pointerId: number;
  targetId: string;
  startClientX: number;
  startScrollLeft: number;
  lastClientX: number;
  origStartSec: number;
  origEndSec: number;
  origPlayheadSec: number;
  origCues: PresenterSubtitleCue[];
  origCallouts: PresenterCallout[];
  latestCues?: PresenterSubtitleCue[];
  hasMoved: boolean;
}

interface DragVisualState {
  targetId: string;
  kind: DragKind;
  startSec: number;
  endSec: number;
  deltaSec: number;
  snappedAtSec: number | null;
  snappedKind: SubtitleTimelineSnapKind | null;
}

const LANE_HEIGHT_PX = 56;
const LANE_GAP_PX = 6;
const TRACK_PAD_Y_PX = 8;
const CALLOUT_LANE_HEIGHT_PX = 34;
const MIN_CUE_WIDTH_PX = 34;
const MAX_PX_PER_SEC = 240;
const MIN_PX_PER_SEC = 10;
const DRAG_ACTIVATION_PX = 4;

function formatClockMs(sec: number): string {
  const safe = Math.max(0, Number.isFinite(sec) ? sec : 0);
  const m = Math.floor(safe / 60);
  const rem = safe - m * 60;
  return `${m}:${rem.toFixed(2).padStart(5, "0")}`;
}

function formatShortSec(sec: number): string {
  const safe = Math.max(0, Number.isFinite(sec) ? sec : 0);
  return `${safe.toFixed(2)}s`;
}

function formatSignedDelta(delta: number): string {
  if (Math.abs(delta) < 0.005) return "0.00s";
  return `${delta > 0 ? "+" : ""}${delta.toFixed(2)}s`;
}

export const SubtitleTimelineEditor: React.FC<SubtitleTimelineEditorProps> = ({
  cues,
  callouts = [],
  durationSec,
  currentTime,
  isPlaying,
  selectedCueId,
  onSelectCue,
  onCuesChange,
  onCalloutsChange,
  onSeek,
  onScrubEnd,
  onTogglePlay,
  onAddCueAtTime,
  onDeleteCue,
  onEditCueText,
  onUndo,
  onRedo,
  canUndo = false,
  canRedo = false,
  waveformPeaks = [],
  silenceRanges = [],
  hasManualTimingEdits = false,
  timelineKey,
  disabled = false,
}) => {
  const safeDuration = Math.max(0.5, Number.isFinite(durationSec) ? durationSec : 10);

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const waveformCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);

  const [viewportWidth, setViewportWidth] = useState<number>(640);
  const [pxPerSec, setPxPerSec] = useState<number>(58);
  const [hasCustomZoom, setHasCustomZoom] = useState<boolean>(false);
  const [snapEnabled, setSnapEnabled] = useState<boolean>(true);
  const [rippleMode, setRippleMode] = useState<boolean>(false);
  const [dragVisual, setDragVisual] = useState<DragVisualState | null>(null);

  // Live refs so high-frequency pointermove and auto-scroll rAF never read stale closures
  const cuesRef = useRef(cues);
  const calloutsRef = useRef(callouts);
  const currentTimeRef = useRef(currentTime);
  const pxPerSecRef = useRef(pxPerSec);
  const safeDurationRef = useRef(safeDuration);
  const snapEnabledRef = useRef(snapEnabled);
  const rippleModeRef = useRef(rippleMode);
  const dragRef = useRef<ActiveDragState | null>(null);
  const autoScrollRafRef = useRef<number>(0);
  const lastDragSeekMsRef = useRef<number>(0);
  const lastDragEndMsRef = useRef<number>(0);

  cuesRef.current = cues;
  calloutsRef.current = callouts;
  currentTimeRef.current = currentTime;
  pxPerSecRef.current = pxPerSec;
  safeDurationRef.current = safeDuration;
  snapEnabledRef.current = snapEnabled;
  rippleModeRef.current = rippleMode;

  useEffect(() => {
    setHasCustomZoom(false);
    if (scrollRef.current) scrollRef.current.scrollLeft = 0;
  }, [timelineKey]);

  const fitPxPerSec = useMemo(() => {
    const usable = Math.max(220, viewportWidth - 44);
    return Math.max(MIN_PX_PER_SEC, Math.min(MAX_PX_PER_SEC, usable / safeDuration));
  }, [viewportWidth, safeDuration]);

  // Measure timeline viewport width responsively
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const measure = () => {
      const w = Math.round(el.clientWidth);
      if (w > 40) setViewportWidth(w);
    };
    measure();
    if (typeof ResizeObserver === "function") {
      const ro = new ResizeObserver(measure);
      ro.observe(el);
      return () => ro.disconnect();
    }
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, []);

  // Auto-select a comfortable readable zoom whenever a new video loads (unless user zoomed manually)
  useEffect(() => {
    if (hasCustomZoom) return;
    const comfortable = Math.max(fitPxPerSec, Math.min(92, Math.max(54, fitPxPerSec)));
    setPxPerSec(Number(comfortable.toFixed(2)));
  }, [fitPxPerSec, hasCustomZoom]);

  const trackWidthPx = useMemo(
    () => Math.max(viewportWidth, Math.ceil(safeDuration * pxPerSec) + 46),
    [viewportWidth, safeDuration, pxPerSec],
  );

  const rulerTicks = useMemo(
    () => buildSubtitleTimelineRulerTicks(safeDuration, pxPerSec),
    [safeDuration, pxPerSec],
  );

  const laneLayout = useMemo(() => computeSubtitleTimelineLanes(cues), [cues]);
  const subtitleTrackHeightPx = useMemo(
    () =>
      TRACK_PAD_Y_PX * 2 +
      laneLayout.laneCount * LANE_HEIGHT_PX +
      Math.max(0, laneLayout.laneCount - 1) * LANE_GAP_PX,
    [laneLayout.laneCount],
  );

  const activeCueId = useMemo(() => {
    const sel = selectActivePresenterCueAndWord(cues, currentTime);
    return sel?.cue.id || null;
  }, [cues, currentTime]);

  // Resolve inspected cue (explicit selection first, else active cue at playhead, else first cue)
  const inspectedCue = useMemo(() => {
    if (selectedCueId) {
      const found = cues.find((c) => c.id === selectedCueId);
      if (found) return found;
    }
    if (activeCueId) {
      const found = cues.find((c) => c.id === activeCueId);
      if (found) return found;
    }
    return cues[0] || null;
  }, [cues, selectedCueId, activeCueId]);

  const inspectedCueIndex = useMemo(
    () => (inspectedCue ? cues.findIndex((c) => c.id === inspectedCue.id) : -1),
    [cues, inspectedCue],
  );

  // Buffered draft strings for inspector start/end inputs so Backspace never slams empty text to 0
  const [startDraft, setStartDraft] = useState("");
  const [endDraft, setEndDraft] = useState("");
  const activeTimeInputRef = useRef<"start" | "end" | null>(null);

  useEffect(() => {
    if (!inspectedCue) {
      setStartDraft("");
      setEndDraft("");
      return;
    }
    if (activeTimeInputRef.current !== "start") {
      setStartDraft(String(Number(inspectedCue.startSec.toFixed(2))));
    }
    if (activeTimeInputRef.current !== "end") {
      setEndDraft(String(Number(inspectedCue.endSec.toFixed(2))));
    }
  }, [inspectedCue?.id, inspectedCue?.startSec, inspectedCue?.endSec]);

  // Keep playhead in view during active playback
  useEffect(() => {
    if (!isPlaying || dragRef.current) return;
    const scroller = scrollRef.current;
    if (!scroller) return;
    const playheadX = currentTime * pxPerSec;
    const viewLeft = scroller.scrollLeft;
    const viewRight = viewLeft + scroller.clientWidth;
    if (playheadX > viewRight - 64 || playheadX < viewLeft + 24) {
      scroller.scrollLeft = Math.max(0, playheadX - scroller.clientWidth * 0.25);
    }
  }, [currentTime, isPlaying, pxPerSec]);

  // Draw real voice waveform onto the crisp audio reference lane
  useEffect(() => {
    const canvas = waveformCanvasRef.current;
    if (!canvas) return;
    const targetCssW = Math.max(200, Math.round(safeDuration * pxPerSec));
    const targetCssH = 28;
    // Cap backing store safely below iOS Safari 4096px GPU texture limit
    const maxBackingW = 4096;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const backingW = Math.min(maxBackingW, Math.max(200, Math.round(targetCssW * dpr)));
    const backingH = Math.round(targetCssH * dpr);
    if (canvas.width !== backingW || canvas.height !== backingH) {
      canvas.width = backingW;
      canvas.height = backingH;
    }
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.clearRect(0, 0, backingW, backingH);

    // Subtle silence zones tint
    if (silenceRanges.length > 0) {
      ctx.fillStyle = "rgba(245, 158, 11, 0.14)";
      for (const sr of silenceRanges) {
        const x0 = (sr.startSec / safeDuration) * backingW;
        const x1 = (sr.endSec / safeDuration) * backingW;
        if (x1 > x0) ctx.fillRect(x0, 0, Math.max(2, x1 - x0), backingH);
      }
    }

    // Center reference hair-line
    ctx.fillStyle = "rgba(148, 163, 184, 0.14)";
    ctx.fillRect(0, Math.floor(backingH * 0.5), backingW, Math.max(1, Math.round(dpr * 0.75)));

    if (!waveformPeaks || waveformPeaks.length === 0) return;

    const midY = backingH * 0.5;
    const maxHalfH = backingH * 0.44;
    const barStep = Math.max(2 * dpr, backingW / waveformPeaks.length);
    const barW = Math.max(1.2 * dpr, barStep * 0.68);
    const barCount = Math.min(waveformPeaks.length, Math.floor(backingW / Math.max(1.5, barStep)));

    const grad = ctx.createLinearGradient(0, 0, 0, backingH);
    grad.addColorStop(0, "rgba(56, 189, 248, 0.72)");
    grad.addColorStop(0.5, "rgba(125, 211, 252, 0.92)");
    grad.addColorStop(1, "rgba(56, 189, 248, 0.72)");
    ctx.fillStyle = grad;

    for (let i = 0; i < barCount; i++) {
      const peakIdx = Math.min(
        waveformPeaks.length - 1,
        Math.floor((i / Math.max(1, barCount)) * waveformPeaks.length),
      );
      const amp = Math.max(0.05, Math.min(1, waveformPeaks[peakIdx] || 0));
      const h = Math.max(2 * dpr, amp * maxHalfH * 2);
      const x = (i / Math.max(1, barCount)) * backingW;
      ctx.fillRect(x, midY - h * 0.5, barW, h);
    }
  }, [waveformPeaks, silenceRanges, safeDuration, pxPerSec]);

  const stopAutoScroll = useCallback(() => {
    if (autoScrollRafRef.current) {
      cancelAnimationFrame(autoScrollRafRef.current);
      autoScrollRafRef.current = 0;
    }
  }, []);

  useEffect(() => () => stopAutoScroll(), [stopAutoScroll]);

  const applyZoomCentered = useCallback(
    (nextPps: number, anchorTimeSec?: number) => {
      const clamped = Math.max(MIN_PX_PER_SEC, Math.min(MAX_PX_PER_SEC, Number(nextPps.toFixed(2))));
      const scroller = scrollRef.current;
      const oldPps = pxPerSecRef.current;
      const anchor =
        typeof anchorTimeSec === "number" && Number.isFinite(anchorTimeSec)
          ? anchorTimeSec
          : currentTimeRef.current;
      const prevAnchorOffsetInView = scroller
        ? anchor * oldPps - scroller.scrollLeft
        : viewportWidth * 0.4;

      setHasCustomZoom(true);
      setPxPerSec(clamped);

      if (scroller) {
        requestAnimationFrame(() => {
          const targetScroll = Math.max(0, anchor * clamped - prevAnchorOffsetInView);
          scroller.scrollLeft = targetScroll;
        });
      }
    },
    [viewportWidth],
  );

  const handleFitZoom = useCallback(() => {
    setHasCustomZoom(false);
    setPxPerSec(Number(fitPxPerSec.toFixed(2)));
    if (scrollRef.current) scrollRef.current.scrollLeft = 0;
  }, [fitPxPerSec]);

  const clientXToTimelineSec = useCallback((clientX: number): number => {
    const scroller = scrollRef.current;
    if (!scroller) return 0;
    const rect = scroller.getBoundingClientRect();
    const contentX = clientX - rect.left + scroller.scrollLeft;
    const rawSec = contentX / Math.max(1, pxPerSecRef.current);
    return Math.max(0, Math.min(safeDurationRef.current, rawSec));
  }, []);

  const throttledDragSeek = useCallback(
    (targetSec: number, force = false) => {
      const now = performance.now();
      if (!force && now - lastDragSeekMsRef.current < 55) return;
      lastDragSeekMsRef.current = now;
      onSeek(targetSec, { fromScrub: true });
    },
    [onSeek],
  );

  const applyDragAtClientX = useCallback(
    (clientX: number) => {
      const drag = dragRef.current;
      const scroller = scrollRef.current;
      if (!drag || !scroller) return;

      drag.lastClientX = clientX;
      const scrollDelta = scroller.scrollLeft - drag.startScrollLeft;
      const dxPx = clientX - drag.startClientX + scrollDelta;

      if (!drag.hasMoved && Math.abs(dxPx) >= DRAG_ACTIVATION_PX) {
        drag.hasMoved = true;
      }

      if (drag.kind === "scrub-ruler") {
        const sec = clientXToTimelineSec(clientX);
        onSeek(sec, { fromScrub: true });
        return;
      }

      if (!drag.hasMoved) return;

      const pps = Math.max(1, pxPerSecRef.current);
      const dtSec = dxPx / pps;
      // ~9px magnetic snap window on screen regardless of zoom level
      const snapThresholdSec = snapEnabledRef.current ? Math.min(0.22, Math.max(0.035, 9 / pps)) : 0;

      if (drag.kind === "move-cue") {
        const targetStart = drag.origStartSec + dtSec;
        const result = movePresenterCueOnTimeline({
          cues: drag.origCues,
          cueId: drag.targetId,
          targetStartSec: targetStart,
          durationSec: safeDurationRef.current,
          playheadSec: drag.origPlayheadSec,
          snapThresholdSec,
          rippleFollowing: rippleModeRef.current,
          sortByTime: true,
        });
        if (result.movedCue) {
          drag.latestCues = result.cues;
          onCuesChange(result.cues);
          setDragVisual({
            targetId: drag.targetId,
            kind: drag.kind,
            startSec: result.movedCue.startSec,
            endSec: result.movedCue.endSec,
            deltaSec: result.movedCue.startSec - drag.origStartSec,
            snappedAtSec: result.snappedAtSec,
            snappedKind: result.snappedKind,
          });
          throttledDragSeek(Math.min(safeDurationRef.current, result.movedCue.startSec + 0.04));
        }
        return;
      }

      if (drag.kind === "resize-start" || drag.kind === "resize-end") {
        const edge = drag.kind === "resize-start" ? "start" : "end";
        const targetTime = (edge === "start" ? drag.origStartSec : drag.origEndSec) + dtSec;
        const result = resizePresenterCueOnTimeline({
          cues: drag.origCues,
          cueId: drag.targetId,
          edge,
          targetTimeSec: targetTime,
          durationSec: safeDurationRef.current,
          playheadSec: drag.origPlayheadSec,
          snapThresholdSec,
          sortByTime: true,
        });
        if (result.resizedCue) {
          drag.latestCues = result.cues;
          onCuesChange(result.cues);
          setDragVisual({
            targetId: drag.targetId,
            kind: drag.kind,
            startSec: result.resizedCue.startSec,
            endSec: result.resizedCue.endSec,
            deltaSec:
              edge === "start"
                ? result.resizedCue.startSec - drag.origStartSec
                : result.resizedCue.endSec - drag.origEndSec,
            snappedAtSec: result.snappedAtSec,
            snappedKind: result.snappedKind,
          });
          const previewT =
            edge === "start"
              ? result.resizedCue.startSec + 0.04
              : Math.max(result.resizedCue.startSec, result.resizedCue.endSec - 0.05);
          throttledDragSeek(previewT);
        }
        return;
      }

      if (drag.kind === "move-callout" && onCalloutsChange) {
        const span = Math.max(0.5, drag.origEndSec - drag.origStartSec);
        const maxStart = Math.max(0, safeDurationRef.current - span);
        const nextStart = Number(
          Math.max(0, Math.min(maxStart, drag.origStartSec + dtSec)).toFixed(2),
        );
        const nextEnd = Number(Math.min(safeDurationRef.current, nextStart + span).toFixed(2));
        const nextCallouts = drag.origCallouts
          .map((co) =>
            co.id === drag.targetId ? { ...co, startSec: nextStart, endSec: nextEnd } : co,
          )
          .sort((a, b) => a.startSec - b.startSec);
        onCalloutsChange(nextCallouts);
        setDragVisual({
          targetId: drag.targetId,
          kind: drag.kind,
          startSec: nextStart,
          endSec: nextEnd,
          deltaSec: nextStart - drag.origStartSec,
          snappedAtSec: null,
          snappedKind: null,
        });
        throttledDragSeek(nextStart + 0.05);
      }
    },
    [clientXToTimelineSec, onCalloutsChange, onCuesChange, onSeek, throttledDragSeek],
  );

  // Smooth edge auto-scroll while dragging near viewport edges
  const ensureAutoScrollLoop = useCallback(() => {
    if (autoScrollRafRef.current) return;
    const step = () => {
      const drag = dragRef.current;
      const scroller = scrollRef.current;
      if (!drag || !scroller || !drag.hasMoved) {
        autoScrollRafRef.current = 0;
        return;
      }
      const rect = scroller.getBoundingClientRect();
      const edgeZone = 48;
      let speed = 0;
      if (drag.lastClientX > rect.right - edgeZone) {
        const ratio = Math.min(1, (drag.lastClientX - (rect.right - edgeZone)) / edgeZone);
        speed = Math.ceil(4 + ratio * 14);
      } else if (drag.lastClientX < rect.left + edgeZone) {
        const ratio = Math.min(1, (rect.left + edgeZone - drag.lastClientX) / edgeZone);
        speed = -Math.ceil(4 + ratio * 14);
      }
      if (speed !== 0) {
        const prev = scroller.scrollLeft;
        scroller.scrollLeft = Math.max(
          0,
          Math.min(scroller.scrollWidth - scroller.clientWidth, prev + speed),
        );
        if (scroller.scrollLeft !== prev) {
          applyDragAtClientX(drag.lastClientX);
        }
      }
      autoScrollRafRef.current = requestAnimationFrame(step);
    };
    autoScrollRafRef.current = requestAnimationFrame(step);
  }, [applyDragAtClientX]);

  const finishDrag = useCallback(() => {
    const drag = dragRef.current;
    if (!drag) return;
    dragRef.current = null;
    if (drag.hasMoved) {
      lastDragEndMsRef.current = performance.now();
    }
    stopAutoScroll();
    setDragVisual(null);

    if (drag.kind === "scrub-ruler") {
      onScrubEnd?.();
      return;
    }

    if (drag.kind === "move-cue" || drag.kind === "resize-start" || drag.kind === "resize-end") {
      if (drag.hasMoved) {
        // Commit a single clean Undo snapshot for the completed drag gesture
        onCuesChange(drag.latestCues ?? cuesRef.current, { recordUndoFrom: drag.origCues });
        onScrubEnd?.();
      } else {
        // Clean tap/click without dragging -> select tab & seek playhead straight to its start!
        onSelectCue(drag.targetId);
        onSeek(Math.min(safeDurationRef.current, drag.origStartSec + 0.04));
      }
      return;
    }

    if (drag.kind === "move-callout") {
      if (drag.hasMoved) {
        onScrubEnd?.();
      } else {
        onSeek(Math.min(safeDurationRef.current, drag.origStartSec + 0.05));
      }
    }
  }, [onCuesChange, onScrubEnd, onSeek, onSelectCue, stopAutoScroll]);

  // Global window pointer listeners while dragging (bulletproof even when pointer leaves viewport)
  useEffect(() => {
    const onWinMove = (e: PointerEvent) => {
      const drag = dragRef.current;
      if (!drag || e.pointerId !== drag.pointerId) return;
      applyDragAtClientX(e.clientX);
      if (drag.hasMoved) {
        ensureAutoScrollLoop();
      }
    };
    const onWinUp = (e: PointerEvent) => {
      const drag = dragRef.current;
      if (!drag || e.pointerId !== drag.pointerId) return;
      finishDrag();
    };
    window.addEventListener("pointermove", onWinMove, { passive: true });
    window.addEventListener("pointerup", onWinUp);
    window.addEventListener("pointercancel", onWinUp);
    return () => {
      window.removeEventListener("pointermove", onWinMove);
      window.removeEventListener("pointerup", onWinUp);
      window.removeEventListener("pointercancel", onWinUp);
    };
  }, [applyDragAtClientX, ensureAutoScrollLoop, finishDrag]);

  const beginDrag = (
    e: React.PointerEvent<HTMLElement>,
    kind: DragKind,
    targetId: string,
    origStartSec: number,
    origEndSec: number,
  ) => {
    if (disabled) return;
    if (e.pointerType === "mouse" && e.button !== 0) return;
    e.stopPropagation();
    const scroller = scrollRef.current;
    if (!scroller) return;

    if (kind === "move-cue" || kind === "resize-start" || kind === "resize-end") {
      onSelectCue(targetId);
    }

    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {}

    dragRef.current = {
      kind,
      pointerId: e.pointerId,
      targetId,
      startClientX: e.clientX,
      startScrollLeft: scroller.scrollLeft,
      lastClientX: e.clientX,
      origStartSec,
      origEndSec,
      origPlayheadSec: currentTimeRef.current,
      origCues: cuesRef.current,
      origCallouts: calloutsRef.current,
      hasMoved: kind === "scrub-ruler",
    };

    if (kind === "scrub-ruler") {
      const sec = clientXToTimelineSec(e.clientX);
      onSeek(sec, { fromScrub: true });
    }
  };

  // Precision actions for the selected subtitle tab
  const handleMoveSelectedToPlayhead = () => {
    if (!inspectedCue || disabled) return;
    const prev = cuesRef.current;
    const result = movePresenterCueOnTimeline({
      cues: prev,
      cueId: inspectedCue.id,
      targetStartSec: currentTime,
      durationSec: safeDuration,
      snapThresholdSec: 0,
      rippleFollowing: rippleMode,
      sortByTime: true,
    });
    if (result.movedCue) {
      onSelectCue(result.movedCue.id);
      onCuesChange(result.cues, { recordUndoFrom: prev });
      onSeek(Math.min(safeDuration, result.movedCue.startSec + 0.03));
    }
  };

  const handleSetSelectedEndToPlayhead = () => {
    if (!inspectedCue || disabled) return;
    if (currentTime <= inspectedCue.startSec + 0.15) return;
    const prev = cuesRef.current;
    const result = resizePresenterCueOnTimeline({
      cues: prev,
      cueId: inspectedCue.id,
      edge: "end",
      targetTimeSec: currentTime,
      durationSec: safeDuration,
      snapThresholdSec: 0,
      sortByTime: true,
    });
    if (result.resizedCue) {
      onCuesChange(result.cues, { recordUndoFrom: prev });
    }
  };

  const handleNudgeSelected = (deltaSec: number) => {
    if (!inspectedCue || disabled) return;
    const prev = cuesRef.current;
    const result = movePresenterCueOnTimeline({
      cues: prev,
      cueId: inspectedCue.id,
      targetStartSec: inspectedCue.startSec + deltaSec,
      durationSec: safeDuration,
      snapThresholdSec: 0,
      rippleFollowing: rippleMode,
      sortByTime: true,
    });
    if (result.movedCue) {
      onSelectCue(result.movedCue.id);
      onCuesChange(result.cues, { recordUndoFrom: prev });
      onSeek(Math.min(safeDuration, result.movedCue.startSec + 0.03));
    }
  };

  const handleResizeSelectedField = (edge: "start" | "end", val: number) => {
    if (!inspectedCue || disabled || !Number.isFinite(val) || val < 0) return;
    const prev = cuesRef.current;
    const result = resizePresenterCueOnTimeline({
      cues: prev,
      cueId: inspectedCue.id,
      edge,
      targetTimeSec: val,
      durationSec: safeDuration,
      snapThresholdSec: 0,
      sortByTime: true,
    });
    if (result.resizedCue) {
      onCuesChange(result.cues, { recordUndoFrom: prev });
    }
  };

  const canSplitInspected = Boolean(
    inspectedCue &&
      currentTime > inspectedCue.startSec + 0.16 &&
      currentTime < inspectedCue.endSec - 0.16,
  );

  const handleSplitSelectedAtPlayhead = () => {
    if (!inspectedCue || disabled || !canSplitInspected) return;
    const prev = cuesRef.current;
    const split = splitPresenterCueAtTime(prev, inspectedCue.id, currentTime);
    if (split) {
      onCuesChange(split.cues, { recordUndoFrom: prev });
      onSelectCue(split.rightCue.id);
    }
  };

  // Scroll selected cue into view when user clicks a cue from the list outside the timeline
  const scrollCueIntoView = useCallback(
    (cueId: string) => {
      const scroller = scrollRef.current;
      if (!scroller || dragRef.current) return;
      const target = cuesRef.current.find((c) => c.id === cueId);
      if (!target) return;
      const x = target.startSec * pxPerSecRef.current;
      const viewLeft = scroller.scrollLeft;
      const viewRight = viewLeft + scroller.clientWidth;
      if (x < viewLeft + 24 || x > viewRight - 90) {
        scroller.scrollTo({
          left: Math.max(0, x - scroller.clientWidth * 0.28),
          behavior: "smooth",
        });
      }
    },
    [],
  );

  useEffect(() => {
    if (selectedCueId) scrollCueIntoView(selectedCueId);
  }, [selectedCueId, scrollCueIntoView]);

  // Keyboard shortcuts when timeline root is focused (never hijack text inputs)
  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (disabled) return;
    const tag = (e.target as HTMLElement | null)?.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z") {
      e.preventDefault();
      if (e.shiftKey) onRedo?.();
      else onUndo?.();
      return;
    }
    if (e.code === "Space") {
      e.preventDefault();
      onTogglePlay();
      return;
    }
    if (e.key === "ArrowLeft" && inspectedCue) {
      e.preventDefault();
      handleNudgeSelected(e.shiftKey ? -0.25 : -0.05);
      return;
    }
    if (e.key === "ArrowRight" && inspectedCue) {
      e.preventDefault();
      handleNudgeSelected(e.shiftKey ? 0.25 : 0.05);
    }
  };

  const handleWheelZoom = (e: React.WheelEvent<HTMLDivElement>) => {
    if (!e.ctrlKey && !e.metaKey) return;
    e.preventDefault();
    const factor = e.deltaY < 0 ? 1.2 : 0.84;
    const anchor = clientXToTimelineSec(e.clientX);
    applyZoomCentered(pxPerSec * factor, anchor);
  };

  const playheadX = Math.max(0, Math.min(safeDuration, currentTime)) * pxPerSec;
  const zoomRatioLabel = `${Math.max(0.5, pxPerSec / Math.max(1, fitPxPerSec)).toFixed(1)}×`;
  const overlapCount = laneLayout.overlappingCueIds.size;

  return (
    <div
      ref={rootRef}
      className="panel sub-timeline-shell"
      tabIndex={0}
      onKeyDown={handleKeyDown}
      aria-label="Интерактивен таймлайн за субтитри"
    >
      {/* Top Studio Header & Transport Toolbar */}
      <div className="sub-timeline-toolbar">
        <div className="sub-timeline-toolbar-group">
          <div className="sub-timeline-title-wrap">
            <span className="sub-timeline-title">Таймлайн на субтитрите</span>
            <span className="sub-timeline-hint">
              Хвани всеки таб и го премести точно на мястото му • краищата разтягат дължината
            </span>
          </div>
        </div>

        <div className="sub-timeline-toolbar-actions">
          <button
            type="button"
            className="btn btn-secondary btn-sm sub-tl-play-btn"
            onClick={onTogglePlay}
            disabled={disabled}
            title="Пусни / Пауза (Space)"
          >
            {isPlaying ? <Pause size={14} /> : <Play size={14} />}
            <span>{isPlaying ? "Пауза" : "Пусни"}</span>
          </button>

          <div className="sub-tl-clock" title="Точна позиция на курсора">
            <span className="sub-tl-clock-now">{formatClockMs(currentTime)}</span>
            <span className="sub-tl-clock-sep">/</span>
            <span className="sub-tl-clock-dur">{formatClockMs(safeDuration)}</span>
          </div>

          <div className="sub-tl-divider" />

          {/* Single-Tab vs Ripple-Following Drag Mode */}
          <div
            className="sub-tl-segmented"
            role="group"
            aria-label="Режим на местене"
            title="Избери дали да местиш само хванатия таб или него заедно със следващите"
          >
            <button
              type="button"
              className={`sub-tl-seg-btn ${!rippleMode ? "active" : ""}`}
              onClick={() => setRippleMode(false)}
            >
              Само таба
            </button>
            <button
              type="button"
              className={`sub-tl-seg-btn ${rippleMode ? "active" : ""}`}
              onClick={() => setRippleMode(true)}
            >
              <Link2 size={12} /> + следващите
            </button>
          </div>

          <button
            type="button"
            className={`btn btn-sm ${snapEnabled ? "btn-primary" : "btn-ghost"}`}
            onClick={() => setSnapEnabled((v) => !v)}
            title="Магнитно прилепване към курсора и съседните субтитри"
          >
            <Magnet size={13} />
            <span className="sub-tl-btn-label">Магнит</span>
          </button>

          <div className="sub-tl-zoom-group">
            <button
              type="button"
              className="btn btn-ghost btn-sm sub-tl-icon-btn"
              onClick={() => applyZoomCentered(pxPerSec * 0.74)}
              title="Намали мащаба"
              aria-label="Намали мащаба"
            >
              <ZoomOut size={14} />
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-sm sub-tl-zoom-readout"
              onClick={handleFitZoom}
              title="Побиране на цялото видео в екрана"
            >
              <Maximize2 size={12} /> {zoomRatioLabel}
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-sm sub-tl-icon-btn"
              onClick={() => applyZoomCentered(pxPerSec * 1.35)}
              title="Увеличи мащаба за по-точна позиция"
              aria-label="Увеличи мащаба"
            >
              <ZoomIn size={14} />
            </button>
          </div>

          {(onUndo || onRedo) && (
            <div className="sub-tl-undo-group">
              <button
                type="button"
                className="btn btn-ghost btn-sm sub-tl-icon-btn"
                disabled={!canUndo || disabled}
                onClick={onUndo}
                title="Назад (Ctrl+Z)"
                aria-label="Назад"
              >
                <Undo2 size={14} />
              </button>
              <button
                type="button"
                className="btn btn-ghost btn-sm sub-tl-icon-btn"
                disabled={!canRedo || disabled}
                onClick={onRedo}
                title="Напред (Ctrl+Shift+Z)"
                aria-label="Напред"
              >
                <Redo2 size={14} />
              </button>
            </div>
          )}

          <button
            type="button"
            className="btn btn-secondary btn-sm"
            disabled={disabled}
            onClick={() => onAddCueAtTime(Number(currentTime.toFixed(2)))}
            title="Добави нов таб на текущата позиция на курсора"
          >
            <Plus size={13} /> Субтитър тук
          </button>
        </div>
      </div>

      {/* Main Scrollable Multi-Lane Timeline Canvas */}
      <div className="sub-timeline-body">
        {/* Left Fixed Track Labels Rail */}
        <div className="sub-timeline-rail" aria-hidden="true">
          <div className="sub-tl-rail-cell sub-tl-rail-ruler">Време</div>
          <div className="sub-tl-rail-cell sub-tl-rail-wave">
            <Volume2 size={12} />
            <span>Глас</span>
          </div>
          <div
            className="sub-tl-rail-cell sub-tl-rail-subs"
            style={{ height: subtitleTrackHeightPx }}
          >
            <span>Субтитри</span>
            <small>{cues.length}</small>
          </div>
          {callouts.length > 0 && (
            <div
              className="sub-tl-rail-cell sub-tl-rail-callouts"
              style={{ height: CALLOUT_LANE_HEIGHT_PX + 10 }}
            >
              <span>Табелки</span>
            </div>
          )}
        </div>

        {/* Scrollable Track Viewport */}
        <div
          ref={scrollRef}
          className="sub-timeline-viewport"
          onWheel={handleWheelZoom}
        >
          <div className="sub-timeline-canvas" style={{ width: trackWidthPx }}>
            {/* 1. Interactive Time Ruler (Click/Drag Anywhere to Scrub Playhead) */}
            <div
              className="sub-tl-ruler"
              onPointerDown={(e) => beginDrag(e, "scrub-ruler", "__ruler__", currentTime, currentTime)}
              title="Кликни или плъзни, за да преместиш курсора"
            >
              {rulerTicks.map((tick) => {
                const x = tick.timeSec * pxPerSec;
                return (
                  <div
                    key={tick.timeSec}
                    className={`sub-tl-tick ${tick.isMajor ? "major" : "minor"}`}
                    style={{ left: x }}
                  >
                    {tick.isMajor && <span className="sub-tl-tick-label">{tick.label}</span>}
                  </div>
                );
              })}

              {/* Playhead Cap on Ruler */}
              <div
                className="sub-tl-playhead-cap"
                style={{ left: playheadX }}
                aria-hidden="true"
              />
            </div>

            {/* 2. Audio Waveform Guide Track (shows exact voice onset peaks!) */}
            <div
              className="sub-tl-wave-lane"
              onClick={(e) => {
                if (
                  disabled ||
                  dragRef.current ||
                  performance.now() - lastDragEndMsRef.current < 140
                ) {
                  return;
                }
                onSeek(clientXToTimelineSec(e.clientX));
              }}
            >
              <canvas
                ref={waveformCanvasRef}
                className="sub-tl-wave-canvas"
                style={{ width: Math.max(200, Math.round(safeDuration * pxPerSec)), height: 28 }}
              />
              {waveformPeaks.length === 0 && (
                <div className="sub-tl-wave-empty">
                  Аудио ориентир — кликни тук за превъртане
                </div>
              )}
            </div>

            {/* 3. Draggable Subtitle Tabs Track */}
            <div
              className="sub-tl-subs-lane"
              style={{ height: subtitleTrackHeightPx }}
              onClick={(e) => {
                if (
                  disabled ||
                  e.target !== e.currentTarget ||
                  dragRef.current ||
                  performance.now() - lastDragEndMsRef.current < 140
                ) {
                  return;
                }
                onSeek(clientXToTimelineSec(e.clientX));
              }}
            >
              {/* Subtle vertical grid lines aligned to major ruler ticks */}
              {rulerTicks
                .filter((t) => t.isMajor)
                .map((t) => (
                  <div
                    key={`grid_${t.timeSec}`}
                    className="sub-tl-grid-line"
                    style={{ left: t.timeSec * pxPerSec }}
                    aria-hidden="true"
                  />
                ))}

              {cues.length === 0 ? (
                <div className="sub-tl-empty-track">
                  <span>
                    Все още няма субтитри — генерирай ги с <strong>AI</strong>, импортирай{" "}
                    <code>.SRT</code> или натисни <strong>„+ Субтитър тук“</strong>.
                  </span>
                </div>
              ) : (
                cues.map((cue, idx) => {
                  const leftPx = cue.startSec * pxPerSec;
                  const rawWidthPx = (cue.endSec - cue.startSec) * pxPerSec;
                  const widthPx = Math.max(MIN_CUE_WIDTH_PX, rawWidthPx);
                  const laneIdx = laneLayout.laneByCueId[cue.id] ?? 0;
                  const topPx = TRACK_PAD_Y_PX + laneIdx * (LANE_HEIGHT_PX + LANE_GAP_PX);
                  const isActive = cue.id === activeCueId;
                  const isSelected = inspectedCue?.id === cue.id;
                  const isDraggingThis = dragVisual?.targetId === cue.id;
                  const isOverlapping = laneLayout.overlappingCueIds.has(cue.id);
                  const durSec = Math.max(0.1, cue.endSec - cue.startSec);

                  return (
                    <div
                      key={cue.id}
                      data-cue-id={cue.id}
                      className={[
                        "sub-tl-block",
                        isActive ? "is-active" : "",
                        isSelected ? "is-selected" : "",
                        isDraggingThis ? "is-dragging" : "",
                        isOverlapping ? "is-overlapping" : "",
                      ]
                        .filter(Boolean)
                        .join(" ")}
                      style={{
                        left: leftPx,
                        width: widthPx,
                        top: topPx,
                        height: LANE_HEIGHT_PX,
                      }}
                      onPointerDown={(e) =>
                        beginDrag(e, "move-cue", cue.id, cue.startSec, cue.endSec)
                      }
                      title={`#${idx + 1} (${formatClockMs(cue.startSec)} → ${formatClockMs(cue.endSec)}) — ${cue.text}\nХвани и плъзни за точно поставяне`}
                    >
                      {/* Floating Live Millisecond HUD while Dragging */}
                      {isDraggingThis && dragVisual && (
                        <div className="sub-tl-drag-hud">
                          <span>
                            {formatClockMs(dragVisual.startSec)} → {formatClockMs(dragVisual.endSec)}
                          </span>
                          <span className="sub-tl-drag-delta">
                            {formatSignedDelta(dragVisual.deltaSec)}
                          </span>
                          {dragVisual.snappedKind && (
                            <span className="sub-tl-snap-pill">
                              {dragVisual.snappedKind === "playhead"
                                ? "🧲 курсор"
                                : dragVisual.snappedKind === "bound"
                                  ? "🧲 край"
                                  : "🧲 съсед"}
                            </span>
                          )}
                        </div>
                      )}

                      {/* Left Resize Handle (Start Time) */}
                      <div
                        className="sub-tl-handle sub-tl-handle-left"
                        onPointerDown={(e) =>
                          beginDrag(e, "resize-start", cue.id, cue.startSec, cue.endSec)
                        }
                        title="Плъзни левия край за точно начало"
                      >
                        <span className="sub-tl-handle-bar" />
                      </div>

                      {/* Center Draggable Body */}
                      <div className="sub-tl-block-body">
                        <div className="sub-tl-block-top">
                          <span className="sub-tl-block-idx">
                            <GripVertical size={11} className="sub-tl-grip-icon" />#{idx + 1}
                          </span>
                          <span className="sub-tl-block-dur">{durSec.toFixed(1)}s</span>
                        </div>
                        <div className="sub-tl-block-text">{cue.text || "(празен субтитър)"}</div>
                      </div>

                      {/* Right Resize Handle (End Time) */}
                      <div
                        className="sub-tl-handle sub-tl-handle-right"
                        onPointerDown={(e) =>
                          beginDrag(e, "resize-end", cue.id, cue.startSec, cue.endSec)
                        }
                        title="Плъзни десния край за точен край"
                      >
                        <span className="sub-tl-handle-bar" />
                      </div>
                    </div>
                  );
                })
              )}
            </div>

            {/* 4. Optional Callouts Lane (shown only when user has added callouts) */}
            {callouts.length > 0 && (
              <div
                className="sub-tl-callouts-lane"
                style={{ height: CALLOUT_LANE_HEIGHT_PX + 10 }}
              >
                {callouts.map((co) => {
                  const leftPx = co.startSec * pxPerSec;
                  const widthPx = Math.max(46, (co.endSec - co.startSec) * pxPerSec);
                  const isDraggingCo = dragVisual?.targetId === co.id;
                  return (
                    <div
                      key={co.id}
                      className={`sub-tl-callout-block ${isDraggingCo ? "is-dragging" : ""}`}
                      style={{
                        left: leftPx,
                        width: widthPx,
                        height: CALLOUT_LANE_HEIGHT_PX,
                      }}
                      onPointerDown={(e) =>
                        beginDrag(e, "move-callout", co.id, co.startSec, co.endSec)
                      }
                      title={`Табелка (${formatClockMs(co.startSec)} → ${formatClockMs(co.endSec)}) — хвани и премести`}
                    >
                      <GripVertical size={11} />
                      <span>{co.text}</span>
                    </div>
                  );
                })}
              </div>
            )}

            {/* Magnetic Snap Alignment Guide Line */}
            {dragVisual?.snappedAtSec !== null && dragVisual?.snappedAtSec !== undefined && (
              <div
                className={`sub-tl-snap-guide kind-${dragVisual.snappedKind || "cue"}`}
                style={{ left: dragVisual.snappedAtSec * pxPerSec }}
                aria-hidden="true"
              />
            )}

            {/* Vertical Red Playhead Needle across ALL lanes */}
            <div
              className="sub-tl-playhead-line"
              style={{ left: playheadX }}
              aria-hidden="true"
            />
          </div>
        </div>
      </div>

      {/* Bottom Selected Subtitle Tab Precision Inspector */}
      {inspectedCue && (
        <div className="sub-timeline-inspector">
          <div className="sub-tl-insp-left">
            <span className="sub-tl-insp-badge">Таб #{inspectedCueIndex + 1}</span>
            <input
              type="text"
              className="sub-tl-insp-text"
              aria-label="Текст на избрания субтитър"
              value={inspectedCue.text}
              disabled={disabled}
              onChange={(e) => onEditCueText(inspectedCue.id, e.target.value)}
            />
          </div>

          <div className="sub-tl-insp-timing">
            <label className="sub-tl-time-field" title="Точно начало (секунди)">
              <span>От</span>
              <input
                type="number"
                step="0.05"
                min="0"
                max={safeDuration}
                disabled={disabled}
                value={startDraft}
                onFocus={() => {
                  activeTimeInputRef.current = "start";
                }}
                onChange={(e) => {
                  const raw = e.target.value;
                  setStartDraft(raw);
                  const inputType = (e.nativeEvent as InputEvent | undefined)?.inputType;
                  if (!inputType && raw.trim() !== "") {
                    const parsed = Number(raw.replace(",", "."));
                    if (Number.isFinite(parsed) && parsed >= 0) {
                      handleResizeSelectedField("start", parsed);
                    }
                  }
                }}
                onBlur={() => {
                  activeTimeInputRef.current = null;
                  const trimmed = startDraft.trim();
                  if (trimmed !== "") {
                    const parsed = Number(trimmed.replace(",", "."));
                    if (Number.isFinite(parsed) && parsed >= 0) {
                      handleResizeSelectedField("start", parsed);
                      return;
                    }
                  }
                  setStartDraft(String(Number(inspectedCue.startSec.toFixed(2))));
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.currentTarget.blur();
                  } else if (e.key === "Escape") {
                    activeTimeInputRef.current = null;
                    setStartDraft(String(Number(inspectedCue.startSec.toFixed(2))));
                    e.currentTarget.blur();
                  }
                }}
              />
            </label>
            <span className="sub-tl-time-arrow">→</span>
            <label className="sub-tl-time-field" title="Точен край (секунди)">
              <span>До</span>
              <input
                type="number"
                step="0.05"
                min="0.15"
                max={safeDuration}
                disabled={disabled}
                value={endDraft}
                onFocus={() => {
                  activeTimeInputRef.current = "end";
                }}
                onChange={(e) => {
                  const raw = e.target.value;
                  setEndDraft(raw);
                  const inputType = (e.nativeEvent as InputEvent | undefined)?.inputType;
                  if (!inputType && raw.trim() !== "") {
                    const parsed = Number(raw.replace(",", "."));
                    if (Number.isFinite(parsed) && parsed >= 0) {
                      handleResizeSelectedField("end", parsed);
                    }
                  }
                }}
                onBlur={() => {
                  activeTimeInputRef.current = null;
                  const trimmed = endDraft.trim();
                  if (trimmed !== "") {
                    const parsed = Number(trimmed.replace(",", "."));
                    if (Number.isFinite(parsed) && parsed >= 0) {
                      handleResizeSelectedField("end", parsed);
                      return;
                    }
                  }
                  setEndDraft(String(Number(inspectedCue.endSec.toFixed(2))));
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.currentTarget.blur();
                  } else if (e.key === "Escape") {
                    activeTimeInputRef.current = null;
                    setEndDraft(String(Number(inspectedCue.endSec.toFixed(2))));
                    e.currentTarget.blur();
                  }
                }}
              />
            </label>
            <span className="sub-tl-dur-chip">
              {formatShortSec(Math.max(0.1, inspectedCue.endSec - inspectedCue.startSec))}
            </span>
          </div>

          <div className="sub-tl-insp-actions">
            <button
              type="button"
              className="btn btn-primary btn-sm"
              disabled={disabled}
              onClick={handleMoveSelectedToPlayhead}
              title="Премести началото на този таб точно на червения курсор"
            >
              <Crosshair size={13} /> Сложи на курсора
            </button>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              disabled={disabled || currentTime <= inspectedCue.startSec + 0.15}
              onClick={handleSetSelectedEndToPlayhead}
              title="Отрежи края на този таб до червения курсор"
            >
              Край тук
            </button>
            <div className="sub-tl-nudge-group">
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                disabled={disabled}
                onClick={() => handleNudgeSelected(-0.1)}
                title="Измести само този таб с 0.10 сек. наляво"
              >
                <ChevronLeft size={13} /> -0.1s
              </button>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                disabled={disabled}
                onClick={() => handleNudgeSelected(0.1)}
                title="Измести само този таб с 0.10 сек. надясно"
              >
                +0.1s <ChevronRight size={13} />
              </button>
            </div>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              disabled={disabled || !canSplitInspected}
              onClick={handleSplitSelectedAtPlayhead}
              title="Раздели таба на две части на позицията на червения курсор"
            >
              <Scissors size={13} /> Раздели
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              disabled={disabled}
              onClick={() => onDeleteCue(inspectedCue.id)}
              title="Изтрий този таб"
              aria-label="Изтрий избрания субтитър"
            >
              <Trash2 size={13} />
            </button>
          </div>
        </div>
      )}

      {/* Subtle Footer Status Badges (Manual Lock / Overlap Alert) */}
      {(hasManualTimingEdits || overlapCount > 0) && (
        <div className="sub-timeline-footer-bar">
          {hasManualTimingEdits && (
            <span className="sub-tl-status-chip locked">
              ✋ Ръчно подредени позиции — ще се запазят 1:1 при рендер (локално и в 24/7 Облака)
            </span>
          )}
          {overlapCount > 0 && (
            <span className="sub-tl-status-chip warn">
              ⚠️ {overlapCount} таба се застъпват по време (подредени на 2 реда, за да можеш да ги хванеш лесно)
            </span>
          )}
        </div>
      )}
    </div>
  );
};
