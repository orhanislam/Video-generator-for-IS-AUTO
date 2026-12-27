import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  Bookmark,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Download,
  Keyboard,
  LayoutGrid,
  Magnet,
  Maximize2,
  Minimize2,
  Pause,
  Play,
  Redo2,
  Repeat,
  Scissors,
  SkipBack,
  SkipForward,
  SlidersHorizontal,
  Undo2,
  Upload,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import {
  TIMELINE_MARKER_COLORS,
  buildProRulerTicks,
  formatProTimecode,
  normalizeLoopRange,
  type TimelineLoopRange,
  type TimelineMarker,
  type TimelineTimecodeMode,
} from "../../shared/pro-timeline-utils";
import {
  ProTimelineMinimap,
  ProTrackHeaderRail,
  type ProMinimapSegment,
  type ProTimelineTrackDef,
} from "./ProTimelineWidgets";
import { ProShortcutsModal } from "./ProEditorPanels";

export type StudioUiMode = "capcut" | "classic";

const LS_STUDIO_UI_MODE = "isauto_studio_ui_mode_v1";
const LS_TIKTOK_SAFE_GUIDE = "isauto_tiktok_safe_guide_v1";
const LS_TIMECODE_MODE = "isauto_pro_tc_mode_v1";
const LS_COMP_GRID_GUIDE = "isauto_pro_grid_guide_v1";

export function useStudioUiMode(): [StudioUiMode, (next: StudioUiMode) => void] {
  const [mode, setModeState] = useState<StudioUiMode>(() => {
    try {
      const saved = localStorage.getItem(LS_STUDIO_UI_MODE);
      if (saved === "classic") return "classic";
    } catch {}
    return "capcut";
  });

  const setMode = useCallback((next: StudioUiMode) => {
    setModeState(next);
    try {
      localStorage.setItem(LS_STUDIO_UI_MODE, next);
    } catch {}
  }, []);

  return [mode, setMode];
}

export function useTikTokSafeZoneGuide(): [boolean, (next: boolean | ((prev: boolean) => boolean)) => void] {
  const [enabled, setEnabledState] = useState<boolean>(() => {
    try {
      return localStorage.getItem(LS_TIKTOK_SAFE_GUIDE) === "1";
    } catch {
      return false;
    }
  });

  const setEnabled = useCallback((next: boolean | ((prev: boolean) => boolean)) => {
    setEnabledState((prev) => {
      const resolved = typeof next === "function" ? next(prev) : next;
      try {
        localStorage.setItem(LS_TIKTOK_SAFE_GUIDE, resolved ? "1" : "0");
      } catch {}
      return resolved;
    });
  }, []);

  return [enabled, setEnabled];
}

export function useCompositionGridGuide(): [boolean, (next: boolean | ((prev: boolean) => boolean)) => void] {
  const [enabled, setEnabledState] = useState<boolean>(() => {
    try {
      return localStorage.getItem(LS_COMP_GRID_GUIDE) === "1";
    } catch {
      return false;
    }
  });

  const setEnabled = useCallback((next: boolean | ((prev: boolean) => boolean)) => {
    setEnabledState((prev) => {
      const resolved = typeof next === "function" ? next(prev) : next;
      try {
        localStorage.setItem(LS_COMP_GRID_GUIDE, resolved ? "1" : "0");
      } catch {}
      return resolved;
    });
  }, []);

  return [enabled, setEnabled];
}

export function formatCapCutTime(sec: number, showTenths = true): string {
  const safe = Math.max(0, Number.isFinite(sec) ? sec : 0);
  const mins = Math.floor(safe / 60);
  const rem = safe - mins * 60;
  if (showTenths) {
    const whole = Math.floor(rem);
    const tenths = Math.floor((rem - whole) * 10 + 0.0001) % 10;
    return `${String(mins).padStart(2, "0")}:${String(whole).padStart(2, "0")}.${tenths}`;
  }
  return `${String(mins).padStart(2, "0")}:${String(Math.floor(rem)).padStart(2, "0")}`;
}

export interface CapCutToolItem {
  id: string;
  label: string;
  icon: React.ReactNode;
  badge?: string | number | null;
  active?: boolean;
  accent?: "default" | "primary" | "danger" | "emerald" | "amber";
  disabled?: boolean;
  onClick?: () => void;
}

export interface TimelineSnapGuideState {
  sec: number;
  label?: string | null;
}

export interface CapCutTimelineRenderContext {
  halfW: number;
  pxPerSec: number;
  durationSec: number;
  viewportWidth: number;
  fps: number;
  snapEnabled: boolean;
  markers: TimelineMarker[];
  setDragLock: (locked: boolean) => void;
  setSnapGuide: (guide: TimelineSnapGuideState | null) => void;
  timeToX: (sec: number) => number;
  xToTime: (clientX: number) => number;
}

export interface CapCutCenterTimelineProps {
  durationSec: number;
  currentTimeSec: number;
  isPlaying: boolean;
  onSeek: (timeSec: number, opts?: { fromScrub?: boolean; keepPlaying?: boolean }) => void;
  onScrubEnd?: () => void;
  initialPxPerSec?: number;
  minPxPerSec?: number;
  maxPxPerSec?: number;
  fps?: number;
  timelineKey?: string;
  trackLabels?: Array<{ label: string; heightPx: number; icon?: React.ReactNode }>;
  tracks?: ProTimelineTrackDef[];
  minimapSegments?: ProMinimapSegment[];
  snapEnabled?: boolean;
  onToggleSnap?: () => void;
  showSnapToggle?: boolean;
  onSplitAtPlayhead?: () => void;
  canSplitAtPlayhead?: boolean;
  splitTitle?: string;
  markers?: TimelineMarker[];
  onMarkersChange?: (next: TimelineMarker[]) => void;
  loopRange?: TimelineLoopRange | null;
  onLoopRangeChange?: (next: TimelineLoopRange | null) => void;
  headerLeft?: React.ReactNode;
  headerRight?: React.ReactNode;
  onEmptyTrackTap?: () => void;
  children: (ctx: CapCutTimelineRenderContext) => React.ReactNode;
}

export const CapCutCenterTimeline: React.FC<CapCutCenterTimelineProps> = ({
  durationSec,
  currentTimeSec,
  isPlaying,
  onSeek,
  onScrubEnd,
  initialPxPerSec = 68,
  minPxPerSec = 20,
  maxPxPerSec = 360,
  fps = 30,
  timelineKey,
  tracks,
  minimapSegments,
  snapEnabled: controlledSnapEnabled,
  onToggleSnap,
  showSnapToggle = true,
  onSplitAtPlayhead,
  canSplitAtPlayhead = false,
  splitTitle = "Раздели точно на иглата (S)",
  markers: controlledMarkers,
  onMarkersChange,
  loopRange: controlledLoopRange,
  onLoopRangeChange,
  headerLeft,
  headerRight,
  onEmptyTrackTap,
  children,
}) => {
  const safeDuration = Math.max(0.5, Number.isFinite(durationSec) ? durationSec : 1);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const [viewportWidth, setViewportWidth] = useState<number>(390);
  const [pxPerSec, setPxPerSec] = useState<number>(initialPxPerSec);
  const [scrubbingSec, setScrubbingSec] = useState<number | null>(null);
  const [hoverSec, setHoverSec] = useState<number | null>(null);
  const [snapGuide, setSnapGuideState] = useState<TimelineSnapGuideState | null>(null);

  const [internalSnapEnabled, setInternalSnapEnabled] = useState<boolean>(true);
  const [internalMarkers, setInternalMarkers] = useState<TimelineMarker[]>([]);
  const [internalLoopRange, setInternalLoopRange] = useState<TimelineLoopRange | null>(null);

  const snapEnabled =
    typeof controlledSnapEnabled === "boolean" ? controlledSnapEnabled : internalSnapEnabled;
  const markers = controlledMarkers ?? internalMarkers;
  const rawLoopRange = controlledLoopRange !== undefined ? controlledLoopRange : internalLoopRange;
  const loopRange = useMemo(
    () => normalizeLoopRange(rawLoopRange, safeDuration),
    [rawLoopRange, safeDuration],
  );

  const setMarkers = useCallback(
    (next: TimelineMarker[] | ((prev: TimelineMarker[]) => TimelineMarker[])) => {
      const resolved = typeof next === "function" ? next(markers) : next;
      if (onMarkersChange) onMarkersChange(resolved);
      else setInternalMarkers(resolved);
    },
    [markers, onMarkersChange],
  );

  const setLoopRange = useCallback(
    (next: TimelineLoopRange | null) => {
      const normalized = normalizeLoopRange(next, safeDuration);
      if (onLoopRangeChange) onLoopRangeChange(normalized);
      else setInternalLoopRange(normalized);
    },
    [safeDuration, onLoopRangeChange],
  );

  const handleToggleSnap = useCallback(() => {
    if (onToggleSnap) onToggleSnap();
    else setInternalSnapEnabled((v) => !v);
  }, [onToggleSnap]);

  const isUserScrollingRef = useRef<boolean>(false);
  const userInteractionActiveRef = useRef<boolean>(false);
  const dragLockRef = useRef<boolean>(false);
  const lastProgrammaticAtRef = useRef<number>(0);
  const lastProgrammaticScrollLeftRef = useRef<number | null>(null);
  const prevCurrentTimeRef = useRef<number>(currentTimeSec);
  const scrollSettleTimerRef = useRef<number | null>(null);
  const scrollSeekRafRef = useRef<number>(0);
  const pendingSeekSecRef = useRef<number | null>(null);
  const pinchRef = useRef<{ dist: number; startPps: number; anchorTime: number } | null>(null);
  const touchTapRef = useRef<{ startX: number; startY: number; moved: boolean; onRuler: boolean } | null>(null);
  const mousePanCleanupRef = useRef<(() => void) | null>(null);

  const currentTimeRef = useRef(currentTimeSec);
  const pxPerSecRef = useRef(pxPerSec);
  const safeDurationRef = useRef(safeDuration);
  const onSeekRef = useRef(onSeek);
  const onScrubEndRef = useRef(onScrubEnd);
  currentTimeRef.current = currentTimeSec;
  pxPerSecRef.current = pxPerSec;
  safeDurationRef.current = safeDuration;
  onSeekRef.current = onSeek;
  onScrubEndRef.current = onScrubEnd;

  useEffect(() => {
    const el = viewportRef.current;
    if (!el) return;
    const measure = () => {
      const w = Math.round(el.clientWidth);
      if (w > 60) setViewportWidth(w);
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

  useEffect(() => {
    const vp = viewportRef.current;
    if (vp) {
      lastProgrammaticAtRef.current = performance.now();
      lastProgrammaticScrollLeftRef.current = 0;
      vp.scrollLeft = 0;
    }
    setInternalMarkers([]);
    setInternalLoopRange(null);
    setSnapGuideState(null);
  }, [timelineKey]);

  const lastLoopWrapAtRef = useRef<number>(0);

  // Automatic Loop In / Out playback wrap-around (keeps playing seamlessly!)
  useEffect(() => {
    if (!isPlaying || !loopRange || !loopRange.enabled) return;
    if (currentTimeSec >= loopRange.outSec - 0.04) {
      const now = performance.now();
      if (now - lastLoopWrapAtRef.current < 150) return;
      lastLoopWrapAtRef.current = now;
      onSeekRef.current(loopRange.inSec, { fromScrub: false, keepPlaying: true });
    }
  }, [isPlaying, currentTimeSec, loopRange]);

  useEffect(() => {
    return () => {
      if (scrollSettleTimerRef.current !== null) {
        window.clearTimeout(scrollSettleTimerRef.current);
      }
      if (scrollSeekRafRef.current) {
        window.cancelAnimationFrame(scrollSeekRafRef.current);
      }
      mousePanCleanupRef.current?.();
    };
  }, []);

  const halfW = Math.max(90, Math.floor(viewportWidth / 2));
  const contentWidthPx = Math.ceil(safeDuration * pxPerSec);
  const totalCanvasWidthPx = contentWidthPx + halfW * 2;

  const setDragLock = useCallback((locked: boolean) => {
    dragLockRef.current = locked;
    if (locked) {
      isUserScrollingRef.current = false;
      userInteractionActiveRef.current = false;
      setScrubbingSec(null);
    } else {
      setSnapGuideState(null);
    }
  }, []);

  const setSnapGuide = useCallback((guide: TimelineSnapGuideState | null) => {
    setSnapGuideState((prev) => {
      if (!guide && !prev) return prev;
      if (guide && prev && Math.abs(guide.sec - prev.sec) < 0.002 && guide.label === prev.label) {
        return prev;
      }
      return guide;
    });
  }, []);

  const handleToggleMarkerAtPlayhead = useCallback(() => {
    const now = Number(Math.max(0, Math.min(safeDurationRef.current, currentTimeRef.current)).toFixed(2));
    const existing = markers.find((m) => Math.abs(m.sec - now) < 0.25);
    if (existing) {
      setMarkers(markers.filter((m) => m.id !== existing.id));
      return;
    }
    const color = TIMELINE_MARKER_COLORS[markers.length % TIMELINE_MARKER_COLORS.length];
    const nextMarker: TimelineMarker = {
      id: `mk_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      sec: now,
      label: `М${markers.length + 1}`,
      color,
    };
    setMarkers([...markers, nextMarker].sort((a, b) => a.sec - b.sec));
  }, [markers, setMarkers]);

  const handleSetLoopPoint = useCallback(
    (edge: "in" | "out" | "toggle" | "clear") => {
      const dur = safeDurationRef.current;
      const now = Number(Math.max(0, Math.min(dur, currentTimeRef.current)).toFixed(2));
      if (edge === "clear") {
        setLoopRange(null);
        return;
      }
      if (edge === "toggle") {
        if (loopRange?.enabled) {
          setLoopRange({ ...loopRange, enabled: false });
        } else if (loopRange) {
          setLoopRange({ ...loopRange, enabled: true });
        } else {
          const inSec = Math.max(0, now);
          const outSec = Math.min(dur, Math.max(inSec + 1.5, Math.min(dur, inSec + 4)));
          setLoopRange({ inSec, outSec, enabled: true });
        }
        return;
      }
      if (edge === "in") {
        const outSec =
          loopRange && loopRange.outSec > now + 0.3
            ? loopRange.outSec
            : Math.min(dur, Math.max(now + 1.5, dur));
        setLoopRange({ inSec: now, outSec, enabled: true });
      } else {
        const inSec =
          loopRange && loopRange.inSec < now - 0.3
            ? loopRange.inSec
            : Math.max(0, now - 3);
        setLoopRange({ inSec, outSec: Math.max(inSec + 0.3, now), enabled: true });
      }
    },
    [loopRange, setLoopRange],
  );

  // Keep fixed center playhead aligned with currentTimeSec whenever playing or externally sought
  useEffect(() => {
    const prevT = prevCurrentTimeRef.current;
    prevCurrentTimeRef.current = currentTimeSec;
    const vp = viewportRef.current;
    if (!vp) return;
    if (!isPlaying && !userInteractionActiveRef.current && Math.abs(currentTimeSec - prevT) > 0.12) {
      isUserScrollingRef.current = false;
    }
    if (isUserScrollingRef.current || userInteractionActiveRef.current || dragLockRef.current) return;
    const targetLeft = Math.max(
      0,
      Math.min(contentWidthPx, Math.round(Math.max(0, Math.min(safeDuration, currentTimeSec)) * pxPerSec)),
    );
    if (Math.abs(vp.scrollLeft - targetLeft) > 1.5) {
      lastProgrammaticAtRef.current = performance.now();
      lastProgrammaticScrollLeftRef.current = targetLeft;
      vp.scrollLeft = targetLeft;
    }
  }, [currentTimeSec, pxPerSec, halfW, contentWidthPx, safeDuration, isPlaying]);

  const flushScheduledSeek = useCallback(() => {
    scrollSeekRafRef.current = 0;
    const nextSec = pendingSeekSecRef.current;
    if (nextSec === null) return;
    pendingSeekSecRef.current = null;
    setScrubbingSec(nextSec);
    onSeekRef.current(nextSec, { fromScrub: true });
  }, []);

  const handleViewportScroll = useCallback(() => {
    const vp = viewportRef.current;
    if (!vp) return;
    if (dragLockRef.current) return;
    if (!userInteractionActiveRef.current) {
      if (
        lastProgrammaticScrollLeftRef.current !== null &&
        Math.abs(vp.scrollLeft - lastProgrammaticScrollLeftRef.current) <= 2.5
      ) {
        return;
      }
      if (performance.now() - lastProgrammaticAtRef.current < 90) return;
    }

    isUserScrollingRef.current = true;
    lastProgrammaticScrollLeftRef.current = null;
    const nextSec = Math.max(
      0,
      Math.min(safeDurationRef.current, vp.scrollLeft / Math.max(1, pxPerSecRef.current)),
    );
    pendingSeekSecRef.current = nextSec;
    if (!scrollSeekRafRef.current) {
      scrollSeekRafRef.current = window.requestAnimationFrame(flushScheduledSeek);
    }

    if (scrollSettleTimerRef.current !== null) {
      window.clearTimeout(scrollSettleTimerRef.current);
    }
    scrollSettleTimerRef.current = window.setTimeout(() => {
      scrollSettleTimerRef.current = null;
      if (!userInteractionActiveRef.current) {
        isUserScrollingRef.current = false;
        setScrubbingSec(null);
        onScrubEndRef.current?.();
      }
    }, 170);
  }, [flushScheduledSeek]);

  const applyZoom = useCallback(
    (nextRaw: number) => {
      const clamped = Math.max(minPxPerSec, Math.min(maxPxPerSec, Math.round(nextRaw)));
      const anchorTime = currentTimeRef.current;
      setPxPerSec(clamped);
      window.requestAnimationFrame(() => {
        const vp = viewportRef.current;
        if (!vp) return;
        const target = Math.round(Math.max(0, Math.min(safeDurationRef.current, anchorTime)) * clamped);
        lastProgrammaticAtRef.current = performance.now();
        lastProgrammaticScrollLeftRef.current = target;
        vp.scrollLeft = target;
      });
    },
    [minPxPerSec, maxPxPerSec],
  );

  const handleFitZoom = useCallback(() => {
    const usable = Math.max(180, viewportWidth - 48);
    applyZoom(usable / safeDurationRef.current);
  }, [viewportWidth, applyZoom]);

  // Listen for NLE keyboard events dispatched from CapCutEditorShell (zoom, marker, loop, snap)
  useEffect(() => {
    const rootEl = rootRef.current;
    if (!rootEl) return;
    const shellEl = rootEl.closest(".cc-shell") || rootEl;
    const onShellCmd = (ev: Event) => {
      const detail = (ev as CustomEvent<{ cmd: string }>).detail;
      if (!detail) return;
      if (detail.cmd === "zoom-in") applyZoom(pxPerSecRef.current * 1.28);
      else if (detail.cmd === "zoom-out") applyZoom(pxPerSecRef.current * 0.78);
      else if (detail.cmd === "zoom-fit") handleFitZoom();
      else if (detail.cmd === "toggle-snap") handleToggleSnap();
      else if (detail.cmd === "toggle-marker") handleToggleMarkerAtPlayhead();
      else if (detail.cmd === "loop-in") handleSetLoopPoint("in");
      else if (detail.cmd === "loop-out") handleSetLoopPoint("out");
      else if (detail.cmd === "loop-clear") handleSetLoopPoint("clear");
    };
    shellEl.addEventListener("cc-pro-timeline-cmd", onShellCmd);
    return () => shellEl.removeEventListener("cc-pro-timeline-cmd", onShellCmd);
  }, [applyZoom, handleFitZoom, handleToggleSnap, handleToggleMarkerAtPlayhead, handleSetLoopPoint]);

  // Attach wheel listener with { passive: false } so Ctrl/Cmd+Wheel timeline zoom can preventDefault cleanly
  useEffect(() => {
    const vp = viewportRef.current;
    if (!vp) return;
    const onNativeWheel = (e: WheelEvent) => {
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        const factor = e.deltaY < 0 ? 1.18 : 0.85;
        applyZoom(pxPerSecRef.current * factor);
        return;
      }
      if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
        const maxScroll = Math.ceil(safeDurationRef.current * pxPerSecRef.current);
        const nextLeft = Math.max(0, Math.min(maxScroll, vp.scrollLeft + e.deltaY * 0.75));
        if (nextLeft !== vp.scrollLeft) {
          e.preventDefault();
          userInteractionActiveRef.current = true;
          isUserScrollingRef.current = true;
          lastProgrammaticScrollLeftRef.current = null;
          vp.scrollLeft = nextLeft;
          window.setTimeout(() => {
            userInteractionActiveRef.current = false;
          }, 120);
        }
      }
    };
    vp.addEventListener("wheel", onNativeWheel, { passive: false });
    return () => vp.removeEventListener("wheel", onNativeWheel);
  }, [applyZoom]);

  const handleTouchStart = useCallback((e: React.TouchEvent<HTMLDivElement>) => {
    if (e.touches.length === 2) {
      touchTapRef.current = null;
      userInteractionActiveRef.current = true;
      const dx = e.touches[0].clientX - e.touches[1].clientX;
      const dy = e.touches[0].clientY - e.touches[1].clientY;
      pinchRef.current = {
        dist: Math.max(10, Math.hypot(dx, dy)),
        startPps: pxPerSecRef.current,
        anchorTime: currentTimeRef.current,
      };
      return;
    }
    if (e.touches.length === 1) {
      const target = e.target as HTMLElement | null;
      const isInteractive = Boolean(target?.closest('[data-capcut-interactive="true"]'));
      if (!isInteractive) {
        userInteractionActiveRef.current = true;
        touchTapRef.current = {
          startX: e.touches[0].clientX,
          startY: e.touches[0].clientY,
          moved: false,
          onRuler: Boolean(target?.closest(".cc-tl-ruler")),
        };
      } else {
        touchTapRef.current = null;
      }
    }
  }, []);

  const handleTouchMove = useCallback(
    (e: React.TouchEvent<HTMLDivElement>) => {
      if (e.touches.length === 2 && pinchRef.current) {
        touchTapRef.current = null;
        const dx = e.touches[0].clientX - e.touches[1].clientX;
        const dy = e.touches[0].clientY - e.touches[1].clientY;
        const dist = Math.max(10, Math.hypot(dx, dy));
        const ratio = dist / pinchRef.current.dist;
        const next = Math.max(minPxPerSec, Math.min(maxPxPerSec, Math.round(pinchRef.current.startPps * ratio)));
        if (Math.abs(next - pxPerSecRef.current) >= 2) {
          setPxPerSec(next);
          const vp = viewportRef.current;
          if (vp) {
            const target = Math.round(pinchRef.current.anchorTime * next);
            lastProgrammaticAtRef.current = performance.now();
            lastProgrammaticScrollLeftRef.current = target;
            vp.scrollLeft = target;
          }
        }
        return;
      }
      if (e.touches.length === 1 && touchTapRef.current) {
        const dx = e.touches[0].clientX - touchTapRef.current.startX;
        const dy = e.touches[0].clientY - touchTapRef.current.startY;
        if (Math.hypot(dx, dy) > 7) {
          touchTapRef.current.moved = true;
          isUserScrollingRef.current = true;
        }
      }
    },
    [minPxPerSec, maxPxPerSec],
  );

  const handleTouchEnd = useCallback(
    (e: React.TouchEvent<HTMLDivElement>) => {
      if (e.touches.length < 2) {
        pinchRef.current = null;
      }
      if (e.touches.length === 0) {
        const tap = touchTapRef.current;
        touchTapRef.current = null;
        userInteractionActiveRef.current = false;
        if (tap && !tap.moved) {
          const vp = viewportRef.current;
          if (tap.onRuler && vp) {
            const rect = vp.getBoundingClientRect();
            const canvasX = tap.startX - rect.left + vp.scrollLeft;
            const clickedSec = Math.max(
              0,
              Math.min(safeDurationRef.current, (canvasX - halfW) / Math.max(1, pxPerSecRef.current)),
            );
            onSeekRef.current(clickedSec, { fromScrub: false });
          } else {
            onEmptyTrackTap?.();
          }
        } else if (isUserScrollingRef.current) {
          if (scrollSettleTimerRef.current !== null) {
            window.clearTimeout(scrollSettleTimerRef.current);
          }
          scrollSettleTimerRef.current = window.setTimeout(() => {
            scrollSettleTimerRef.current = null;
            if (!userInteractionActiveRef.current) {
              isUserScrollingRef.current = false;
              setScrubbingSec(null);
              onScrubEndRef.current?.();
            }
          }, 180);
        }
      }
    },
    [halfW, onEmptyTrackTap],
  );

  // Desktop mouse drag-to-scrub on ruler / empty track space
  const handleViewportPointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (e.pointerType !== "mouse" || e.button !== 0) return;
      const target = e.target as HTMLElement | null;
      if (target?.closest('[data-capcut-interactive="true"]')) return;
      const vp = viewportRef.current;
      if (!vp) return;

      mousePanCleanupRef.current?.();
      const startX = e.clientX;
      const startScrollLeft = vp.scrollLeft;
      const startedOnRuler = Boolean(target?.closest(".cc-tl-ruler"));
      let moved = false;

      const onMove = (ev: PointerEvent) => {
        const dx = ev.clientX - startX;
        if (!moved && Math.abs(dx) > 3) {
          moved = true;
          userInteractionActiveRef.current = true;
        }
        if (!moved) return;
        isUserScrollingRef.current = true;
        const nextLeft = Math.max(
          0,
          Math.min(safeDurationRef.current * pxPerSecRef.current, startScrollLeft - dx),
        );
        lastProgrammaticAtRef.current = performance.now();
        lastProgrammaticScrollLeftRef.current = nextLeft;
        vp.scrollLeft = nextLeft;
        const nextSec = nextLeft / Math.max(1, pxPerSecRef.current);
        setScrubbingSec(nextSec);
        onSeekRef.current(nextSec, { fromScrub: true });
      };

      const cleanup = () => {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        window.removeEventListener("pointercancel", onUp);
        userInteractionActiveRef.current = false;
        mousePanCleanupRef.current = null;
      };

      const onUp = (ev: PointerEvent) => {
        cleanup();
        if (moved) {
          isUserScrollingRef.current = false;
          setScrubbingSec(null);
          onScrubEndRef.current?.();
        } else if (startedOnRuler) {
          const rect = vp.getBoundingClientRect();
          const canvasX = ev.clientX - rect.left + vp.scrollLeft;
          const clickedSec = Math.max(
            0,
            Math.min(safeDurationRef.current, (canvasX - halfW) / Math.max(1, pxPerSecRef.current)),
          );
          onSeekRef.current(clickedSec, { fromScrub: false });
        } else {
          onEmptyTrackTap?.();
        }
      };

      mousePanCleanupRef.current = cleanup;
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointercancel", onUp);
    },
    [halfW, onEmptyTrackTap],
  );

  const handleRulerPointerMove = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (e.pointerType !== "mouse" || dragLockRef.current) return;
      const vp = viewportRef.current;
      if (!vp) return;
      const rect = vp.getBoundingClientRect();
      const canvasX = e.clientX - rect.left + vp.scrollLeft;
      const sec = (canvasX - halfW) / Math.max(1, pxPerSecRef.current);
      if (sec >= 0 && sec <= safeDurationRef.current) {
        setHoverSec(sec);
      } else {
        setHoverSec(null);
      }
    },
    [halfW],
  );

  const startLoopHandleDrag = (e: React.PointerEvent<HTMLDivElement>, edge: "in" | "out") => {
    if (!loopRange) return;
    e.stopPropagation();
    e.preventDefault();
    const startX = e.clientX;
    const origIn = loopRange.inSec;
    const origOut = loopRange.outSec;
    setDragLock(true);

    const onMove = (ev: PointerEvent) => {
      const dt = (ev.clientX - startX) / Math.max(12, pxPerSecRef.current);
      if (edge === "in") {
        setLoopRange({ inSec: Math.min(origOut - 0.3, Math.max(0, origIn + dt)), outSec: origOut, enabled: true });
      } else {
        setLoopRange({
          inSec: origIn,
          outSec: Math.max(origIn + 0.3, Math.min(safeDurationRef.current, origOut + dt)),
          enabled: true,
        });
      }
    };
    const cleanup = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", cleanup);
      window.removeEventListener("pointercancel", cleanup);
      setDragLock(false);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", cleanup);
    window.addEventListener("pointercancel", cleanup);
  };

  const rulerTicks = useMemo(
    () => buildProRulerTicks(safeDuration, pxPerSec),
    [safeDuration, pxPerSec],
  );

  const timeToX = useCallback((sec: number) => halfW + sec * pxPerSec, [halfW, pxPerSec]);
  const xToTime = useCallback(
    (clientX: number) => {
      const vp = viewportRef.current;
      if (!vp) return currentTimeRef.current;
      const rect = vp.getBoundingClientRect();
      const canvasX = clientX - rect.left + vp.scrollLeft;
      return Math.max(0, Math.min(safeDurationRef.current, (canvasX - halfW) / Math.max(1, pxPerSecRef.current)));
    },
    [halfW],
  );

  const renderCtx = useMemo<CapCutTimelineRenderContext>(
    () => ({
      halfW,
      pxPerSec,
      durationSec: safeDuration,
      viewportWidth,
      fps,
      snapEnabled,
      markers,
      setDragLock,
      setSnapGuide,
      timeToX,
      xToTime,
    }),
    [
      halfW,
      pxPerSec,
      safeDuration,
      viewportWidth,
      fps,
      snapEnabled,
      markers,
      setDragLock,
      setSnapGuide,
      timeToX,
      xToTime,
    ],
  );

  const hasTrackRail = Boolean(tracks && tracks.length > 0);
  const zoomPct = Math.round(((pxPerSec - minPxPerSec) / Math.max(1, maxPxPerSec - minPxPerSec)) * 100);

  return (
    <div ref={rootRef} className="cc-timeline-wrap">
      <div className="cc-tl-subbar">
        <div className="cc-tl-subbar-left">
          {headerLeft}
          <div className="cc-pro-tl-tools">
            {onSplitAtPlayhead && (
              <button
                type="button"
                className={`cc-pro-tool-pill ${canSplitAtPlayhead ? "is-ready" : ""}`}
                disabled={!canSplitAtPlayhead}
                onClick={onSplitAtPlayhead}
                title={splitTitle}
              >
                <Scissors size={11} />
                <span className="cc-pro-hide-xs">Раздели</span>
              </button>
            )}
            {showSnapToggle && (
              <button
                type="button"
                className={`cc-pro-tool-pill ${snapEnabled ? "is-active-cyan" : ""}`}
                onClick={handleToggleSnap}
                title={snapEnabled ? "Магнитно прилепване: ВКЛ (N)" : "Магнитно прилепване: ИЗКЛ (N)"}
              >
                <Magnet size={11} />
                <span className="cc-pro-hide-sm">Магнит</span>
              </button>
            )}
            <button
              type="button"
              className={`cc-pro-tool-pill ${markers.length > 0 ? "is-active-amber" : ""}`}
              onClick={handleToggleMarkerAtPlayhead}
              title="Добави или премахни маркер на иглата (M)"
            >
              <Bookmark size={11} />
              <span className="cc-pro-hide-sm">
                {markers.length > 0 ? `M (${markers.length})` : "Маркер"}
              </span>
            </button>
            <button
              type="button"
              className={`cc-pro-tool-pill ${loopRange?.enabled ? "is-active-emerald" : ""}`}
              onClick={() => handleSetLoopPoint("toggle")}
              onContextMenu={(e) => {
                e.preventDefault();
                handleSetLoopPoint("clear");
              }}
              title="Цикличен Loop диапазон (I = начало, O = край, десен клик = изчисти)"
            >
              <Repeat size={11} />
              <span className="cc-pro-hide-sm">
                {loopRange?.enabled
                  ? `${formatCapCutTime(loopRange.inSec, false)}–${formatCapCutTime(loopRange.outSec, false)}`
                  : "Loop"}
              </span>
            </button>
          </div>
        </div>

        <div className="cc-tl-subbar-right">
          {headerRight}
          <div className="cc-tl-zoom-pills">
            <button
              type="button"
              className="cc-icon-mini-btn"
              onClick={() => applyZoom(pxPerSec * 0.78)}
              title="Намали мащаба (-)"
              aria-label="Намали мащаба"
            >
              <ZoomOut size={13} />
            </button>
            <input
              type="range"
              className="cc-pro-zoom-slider"
              min={minPxPerSec}
              max={maxPxPerSec}
              step={2}
              value={pxPerSec}
              onChange={(e) => applyZoom(Number(e.target.value))}
              aria-label="Мащаб на таймлайна"
              title={`Мащаб: ${zoomPct}% (${pxPerSec} px/s)`}
            />
            <button
              type="button"
              className="cc-icon-mini-btn"
              onClick={handleFitZoom}
              title="Помести целия таймлайн (0)"
              aria-label="Помести целия таймлайн"
            >
              <Maximize2 size={12} />
            </button>
            <button
              type="button"
              className="cc-icon-mini-btn"
              onClick={() => applyZoom(pxPerSec * 1.28)}
              title="Увеличи мащаба (+)"
              aria-label="Увеличи мащаба"
            >
              <ZoomIn size={13} />
            </button>
          </div>
        </div>
      </div>

      <div className={`cc-pro-tl-body ${hasTrackRail ? "has-rail" : ""}`}>
        {hasTrackRail && tracks && <ProTrackHeaderRail tracks={tracks} rulerHeightPx={26} />}

        <div className="cc-tl-viewport-frame">
          {/* Signature Fixed White Center Playhead Needle + Live Scrub Bubble */}
          <div className="cc-tl-center-needle" aria-hidden="true">
            {scrubbingSec !== null && (
              <div className="cc-tl-scrub-bubble">{formatProTimecode(scrubbingSec, "tenths", fps)}</div>
            )}
            <div className="cc-tl-center-needle-head" />
            <div className="cc-tl-center-needle-line" />
          </div>

          <div
            ref={viewportRef}
            className="cc-tl-scroll"
            onScroll={handleViewportScroll}
            onPointerDown={handleViewportPointerDown}
            onTouchStart={handleTouchStart}
            onTouchMove={handleTouchMove}
            onTouchEnd={handleTouchEnd}
            onTouchCancel={handleTouchEnd}
            onPointerLeave={() => setHoverSec(null)}
          >
            <div className="cc-tl-canvas" style={{ width: totalCanvasWidthPx }}>
              {/* Precision Adaptive Time Ruler */}
              <div
                className="cc-tl-ruler"
                onPointerMove={handleRulerPointerMove}
                onPointerLeave={() => setHoverSec(null)}
              >
                {/* Loop In/Out Range Overlay */}
                {loopRange && (
                  <div
                    data-capcut-interactive="true"
                    className={`cc-pro-loop-band ${loopRange.enabled ? "is-enabled" : ""}`}
                    style={{
                      left: halfW + loopRange.inSec * pxPerSec,
                      width: Math.max(12, (loopRange.outSec - loopRange.inSec) * pxPerSec),
                    }}
                    title={`Loop: ${formatCapCutTime(loopRange.inSec)} → ${formatCapCutTime(loopRange.outSec)}`}
                  >
                    <div
                      data-capcut-interactive="true"
                      className="cc-pro-loop-handle left"
                      onPointerDown={(e) => startLoopHandleDrag(e, "in")}
                    />
                    <div
                      data-capcut-interactive="true"
                      className="cc-pro-loop-handle right"
                      onPointerDown={(e) => startLoopHandleDrag(e, "out")}
                    />
                  </div>
                )}

                {rulerTicks.map((tk) => (
                  <div
                    key={tk.sec}
                    className={`cc-tl-tick ${tk.level === "major" ? "major" : tk.level === "medium" ? "medium" : "minor"}`}
                    style={{ left: halfW + tk.sec * pxPerSec }}
                  >
                    {tk.level === "major" ? (
                      <>
                        <span className="cc-tl-tick-label">{tk.label}</span>
                        <span className="cc-tl-tick-stem major" />
                      </>
                    ) : tk.level === "medium" ? (
                      <span className="cc-tl-tick-stem medium" />
                    ) : (
                      <span className="cc-tl-tick-dot" />
                    )}
                  </div>
                ))}

                {/* Clickable Timeline Markers */}
                {markers.map((mk) => (
                  <button
                    key={mk.id}
                    type="button"
                    data-capcut-interactive="true"
                    className="cc-pro-marker-flag"
                    style={{
                      left: halfW + mk.sec * pxPerSec,
                      ["--mk-color" as string]: mk.color,
                    }}
                    onClick={(e) => {
                      e.stopPropagation();
                      onSeekRef.current(mk.sec, { fromScrub: false });
                    }}
                    onDoubleClick={(e) => {
                      e.stopPropagation();
                      setMarkers(markers.filter((m) => m.id !== mk.id));
                    }}
                    title={`Маркер ${mk.label} (${formatCapCutTime(mk.sec)}) • Клик = скок • Двоен клик = изтрий`}
                  >
                    <span className="cc-pro-marker-head" />
                  </button>
                ))}
              </div>

              {/* Desktop Hover Ghost Playhead */}
              {hoverSec !== null && scrubbingSec === null && (
                <div
                  className="cc-pro-hover-needle"
                  style={{ left: halfW + hoverSec * pxPerSec }}
                  aria-hidden="true"
                >
                  <span className="cc-pro-hover-tc">{formatProTimecode(hoverSec, "tenths", fps)}</span>
                </div>
              )}

              {/* Global Vertical Magnetic Snap Laser Line */}
              {snapGuide && (
                <div
                  className="cc-pro-snap-laser"
                  style={{ left: halfW + snapGuide.sec * pxPerSec }}
                  aria-hidden="true"
                >
                  {snapGuide.label && (
                    <span className="cc-pro-snap-tag">
                      🧲 {snapGuide.label} {formatCapCutTime(snapGuide.sec)}
                    </span>
                  )}
                </div>
              )}

              {/* Studio-specific Tracks */}
              <div className="cc-tl-tracks-stack">{children(renderCtx)}</div>
            </div>
          </div>
        </div>
      </div>

      {/* Sequence Overview Minimap Scrubber */}
      {minimapSegments && minimapSegments.length > 0 && (
        <ProTimelineMinimap
          durationSec={safeDuration}
          currentTimeSec={currentTimeSec}
          viewportWidthPx={viewportWidth}
          pxPerSec={pxPerSec}
          segments={minimapSegments}
          markers={markers}
          loopRange={loopRange}
          onSeek={(sec) => onSeekRef.current(sec, { fromScrub: false })}
        />
      )}
    </div>
  );
};

export function isEditableKeyboardTarget(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el) return false;
  const tag = (el.tagName || "").toUpperCase();
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  if (el.isContentEditable) return true;
  if (typeof el.closest === "function" && el.closest('input, textarea, select, [contenteditable="true"]')) {
    return true;
  }
  return false;
}

export interface CapCutEditorShellProps {
  title: string;
  subtitle?: string;
  onTitleClick?: () => void;
  qualityPill?: string;
  onQualityClick?: () => void;
  exportLabel?: string;
  exportBusy?: boolean;
  exportProgress?: number;
  exportDisabled?: boolean;
  onExportClick: () => void;
  onSwitchToClassic: () => void;
  statusBanner?: React.ReactNode;
  stage: React.ReactNode;
  stageFloatingRight?: React.ReactNode;
  stageFloatingLeft?: React.ReactNode;
  transport: {
    currentTimeSec: number;
    durationSec: number;
    isPlaying: boolean;
    onTogglePlay: () => void;
    playDisabled?: boolean;
    fps?: number;
    onStepFrame?: (dir: -1 | 1) => void;
    onJumpPrevCut?: () => void;
    onJumpNextCut?: () => void;
    canJumpPrev?: boolean;
    canJumpNext?: boolean;
    onSplitAtPlayhead?: () => void;
    canSplitAtPlayhead?: boolean;
    onDeleteSelected?: () => void;
    canDeleteSelected?: boolean;
    playbackRate?: number;
    onCyclePlaybackRate?: () => void;
    canUndo?: boolean;
    canRedo?: boolean;
    onUndo?: () => void;
    onRedo?: () => void;
    extraLeft?: React.ReactNode;
    extraRight?: React.ReactNode;
  };
  timeline: React.ReactNode;
  primaryTools: CapCutToolItem[];
  contextualTools?: CapCutToolItem[] | null;
  selectionLabel?: string;
  onClearSelection?: () => void;
  activeSheetId: string | null;
  activeSheetTitle?: string;
  onSelectSheet: (sheetId: string | null) => void;
  sheetContent: React.ReactNode;
}

export const CapCutEditorShell: React.FC<CapCutEditorShellProps> = ({
  title,
  subtitle,
  onTitleClick,
  qualityPill,
  onQualityClick,
  exportLabel = "Експорт",
  exportBusy = false,
  exportProgress,
  exportDisabled = false,
  onExportClick,
  onSwitchToClassic,
  statusBanner,
  stage,
  stageFloatingRight,
  stageFloatingLeft,
  transport,
  timeline,
  primaryTools,
  contextualTools,
  selectionLabel,
  onClearSelection,
  activeSheetId,
  activeSheetTitle,
  onSelectSheet,
  sheetContent,
}) => {
  const shellRef = useRef<HTMLDivElement | null>(null);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [timecodeMode, setTimecodeMode] = useState<TimelineTimecodeMode>(() => {
    try {
      return localStorage.getItem(LS_TIMECODE_MODE) === "smpte" ? "smpte" : "tenths";
    } catch {
      return "tenths";
    }
  });

  const toggleTimecodeMode = useCallback(() => {
    setTimecodeMode((prev) => {
      const next: TimelineTimecodeMode = prev === "smpte" ? "tenths" : "smpte";
      try {
        localStorage.setItem(LS_TIMECODE_MODE, next);
      } catch {}
      return next;
    });
  }, []);

  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const shortcutsOpenRef = useRef(false);
  shortcutsOpenRef.current = shortcutsOpen;

  const showContextual = Boolean(contextualTools && contextualTools.length > 0 && !activeSheetId);
  const activeTools = showContextual ? contextualTools! : primaryTools;
  const transportRef = useRef(transport);
  transportRef.current = transport;
  const onClearSelectionRef = useRef(onClearSelection);
  onClearSelectionRef.current = onClearSelection;

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      const shellEl = shellRef.current;
      // Never intercept shortcuts when this studio tab is hidden (`display: none`)!
      if (!shellEl || shellEl.getClientRects().length === 0) return;
      // While the Shortcuts Modal is open, block all underlying NLE shortcuts (Escape closes ONLY the modal)
      if (shortcutsOpenRef.current) {
        if (e.key === "Escape") {
          e.preventDefault();
          setShortcutsOpen(false);
        }
        return;
      }
      // Never intercept shortcuts underneath an open modal dialog (e.g. FullTimelinePreviewPlayer / ClipTrimPlayer)!
      const openModal = document.querySelector('[role="dialog"][aria-modal="true"]');
      if (openModal && !shellEl.contains(openModal)) return;
      if (isEditableKeyboardTarget(e.target)) {
        return;
      }
      const tr = transportRef.current;
      const noMods = !e.metaKey && !e.ctrlKey && !e.altKey;
      const lower = e.key.toLowerCase();
      const code = e.code || "";
      const isKey = (letter: string, keyCode: string) => lower === letter || code === keyCode;

      if (e.key === "?" && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault();
        setShortcutsOpen((v) => !v);
        return;
      }

      const dispatchTimelineCmd = (cmd: string) => {
        shellEl.dispatchEvent(new CustomEvent("cc-pro-timeline-cmd", { detail: { cmd } }));
      };

      if ((e.code === "Space" || (isKey("k", "KeyK") && !e.shiftKey)) && noMods) {
        if (!tr.playDisabled) {
          e.preventDefault();
          tr.onTogglePlay();
        }
        return;
      }
      if (isKey("j", "KeyJ") && noMods && !e.shiftKey && tr.onStepFrame) {
        e.preventDefault();
        tr.onStepFrame(-1);
        return;
      }
      if (isKey("l", "KeyL") && noMods && !e.shiftKey) {
        if (tr.isPlaying && tr.onCyclePlaybackRate) {
          e.preventDefault();
          tr.onCyclePlaybackRate();
          return;
        }
        if (!tr.isPlaying && !tr.playDisabled) {
          e.preventDefault();
          tr.onTogglePlay();
          return;
        }
      }
      if (
        (((e.key === "," || code === "Comma") && !e.shiftKey) || (e.key === "ArrowLeft" && e.shiftKey)) &&
        noMods &&
        tr.onStepFrame
      ) {
        e.preventDefault();
        tr.onStepFrame(-1);
        return;
      }
      if (
        (((e.key === "." || code === "Period") && !e.shiftKey) || (e.key === "ArrowRight" && e.shiftKey)) &&
        noMods &&
        tr.onStepFrame
      ) {
        e.preventDefault();
        tr.onStepFrame(1);
        return;
      }
      if (
        e.key === "ArrowLeft" &&
        !e.shiftKey &&
        noMods &&
        tr.onJumpPrevCut &&
        tr.canJumpPrev !== false
      ) {
        e.preventDefault();
        tr.onJumpPrevCut();
        return;
      }
      if (
        e.key === "ArrowRight" &&
        !e.shiftKey &&
        noMods &&
        tr.onJumpNextCut &&
        tr.canJumpNext !== false
      ) {
        e.preventDefault();
        tr.onJumpNextCut();
        return;
      }
      if (
        (isKey("s", "KeyS") || isKey("b", "KeyB")) &&
        noMods &&
        !e.shiftKey &&
        tr.onSplitAtPlayhead &&
        tr.canSplitAtPlayhead
      ) {
        e.preventDefault();
        tr.onSplitAtPlayhead();
        return;
      }
      if ((e.key === "Delete" || e.key === "Backspace") && noMods && tr.onDeleteSelected && tr.canDeleteSelected) {
        e.preventDefault();
        tr.onDeleteSelected();
        return;
      }
      if (isKey("m", "KeyM") && noMods && !e.shiftKey) {
        e.preventDefault();
        dispatchTimelineCmd("toggle-marker");
        return;
      }
      if (isKey("n", "KeyN") && noMods && !e.shiftKey) {
        e.preventDefault();
        dispatchTimelineCmd("toggle-snap");
        return;
      }
      if (isKey("i", "KeyI") && noMods && !e.shiftKey) {
        e.preventDefault();
        dispatchTimelineCmd("loop-in");
        return;
      }
      if (isKey("o", "KeyO") && noMods && !e.shiftKey) {
        e.preventDefault();
        dispatchTimelineCmd("loop-out");
        return;
      }
      if (isKey("x", "KeyX") && e.altKey) {
        e.preventDefault();
        dispatchTimelineCmd("loop-clear");
        return;
      }
      if ((e.key === "=" || e.key === "+") && noMods) {
        e.preventDefault();
        dispatchTimelineCmd("zoom-in");
        return;
      }
      if (e.key === "-" && noMods) {
        e.preventDefault();
        dispatchTimelineCmd("zoom-out");
        return;
      }
      if (e.key === "0" && noMods) {
        e.preventDefault();
        dispatchTimelineCmd("zoom-fit");
        return;
      }
      if (e.key === "Escape" && noMods && onClearSelectionRef.current) {
        onClearSelectionRef.current();
        return;
      }
      if ((e.metaKey || e.ctrlKey) && !e.altKey) {
        if (isKey("z", "KeyZ") && !e.shiftKey && tr.onUndo && tr.canUndo) {
          e.preventDefault();
          tr.onUndo();
        } else if (
          ((isKey("z", "KeyZ") && e.shiftKey) || isKey("y", "KeyY")) &&
          tr.onRedo &&
          tr.canRedo
        ) {
          e.preventDefault();
          tr.onRedo();
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  useEffect(() => {
    if (!isFullscreen) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !shortcutsOpenRef.current) setIsFullscreen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener("keydown", onKey);
    };
  }, [isFullscreen]);

  const activeFps = transport.fps || 30;

  return (
    <div
      ref={shellRef}
      className={[
        "cc-shell",
        activeSheetId ? "has-sheet-open" : "",
        isFullscreen ? "is-fullscreen" : "",
      ]
        .filter(Boolean)
        .join(" ")}
    >
      {/* 1. CapCut Compact Top Bar */}
      <div className="cc-topbar">
        <div className="cc-topbar-left">
          <button
            type="button"
            className="cc-project-btn"
            onClick={onTitleClick}
            disabled={!onTitleClick}
            title={title}
          >
            <span className="cc-project-title">{title}</span>
            {subtitle && <span className="cc-project-sub">{subtitle}</span>}
            {onTitleClick && <ChevronDown size={14} className="cc-project-caret" />}
          </button>
        </div>

        <div className="cc-topbar-right">
          {qualityPill && (
            <button
              type="button"
              className="cc-quality-pill"
              onClick={onQualityClick}
              title="Настройки на резолюция и FPS"
            >
              {qualityPill}
            </button>
          )}

          <button
            type="button"
            className="cc-classic-toggle cc-pro-hide-xs"
            onClick={() => setShortcutsOpen(true)}
            title="Клавишни комбинации на видео редактора (?)"
            aria-label="Клавишни комбинации"
          >
            <Keyboard size={13} />
          </button>

          <button
            type="button"
            className="cc-classic-toggle"
            onClick={() => setIsFullscreen((v) => !v)}
            title={isFullscreen ? "Излез от цял екран (Esc)" : "Отвори CapCut редактора на цял екран"}
            aria-label={isFullscreen ? "Излез от цял екран" : "Цял екран"}
          >
            {isFullscreen ? <Minimize2 size={13} /> : <Maximize2 size={13} />}
          </button>

          <button
            type="button"
            className="cc-classic-toggle"
            onClick={onSwitchToClassic}
            title="Превключи към пълния класически панел с всички разширени опции"
          >
            <LayoutGrid size={13} />
            <span>Класически</span>
          </button>

          <button
            type="button"
            className={`cc-export-btn ${exportBusy ? "is-busy" : ""}`}
            disabled={exportDisabled}
            onClick={onExportClick}
            title="Експортирай / Рендирай готовото видео"
          >
            {exportBusy ? (
              <>
                <Download size={14} />
                <span>{typeof exportProgress === "number" ? `${Math.round(exportProgress)}%` : exportLabel}</span>
              </>
            ) : (
              <>
                <Upload size={14} />
                <span>{exportLabel}</span>
              </>
            )}
          </button>
        </div>
      </div>

      {/* Optional Slim Status Banner (Cloud render / Upload queue / Ready video / Error) */}
      {statusBanner && <div className="cc-status-strip">{statusBanner}</div>}

      {/* 2. Main Visual Workspace: Always-visible Video Stage + Desktop Side Inspector Drawer */}
      <div className="cc-workspace">
        <div className="cc-stage-area">
          {(stageFloatingLeft || stageFloatingRight) && (
            <div className="cc-stage-meta-bar">
              {stageFloatingLeft && <div className="cc-stage-float-left">{stageFloatingLeft}</div>}
              {stageFloatingRight && <div className="cc-stage-float-right">{stageFloatingRight}</div>}
            </div>
          )}
          <div className="cc-stage-frame-wrap">{stage}</div>
        </div>

        {/* Sleek CapCut Drawer: Side Panel on Desktop (>= 960px), Slide-up Bottom Sheet on Mobile */}
        {activeSheetId && (
          <div className="cc-sheet-panel" role="dialog" aria-label={activeSheetTitle || "Инструмент"}>
            <div className="cc-sheet-grabber" aria-hidden="true" />
            <div className="cc-sheet-header">
              <strong className="cc-sheet-title">{activeSheetTitle || "Настройки"}</strong>
              <button
                type="button"
                className="cc-sheet-done-btn"
                onClick={() => onSelectSheet(null)}
                aria-label="Затвори панела"
              >
                <Check size={14} />
                <span>Готово</span>
              </button>
            </div>
            <div className="cc-sheet-body">{sheetContent}</div>
          </div>
        )}
      </div>

      {/* 3. Pro NLE Transport Strip */}
      <div className="cc-transport">
        <div className="cc-transport-left">
          <button
            type="button"
            className="cc-timecode cc-timecode-btn"
            onClick={toggleTimecodeMode}
            title={
              timecodeMode === "smpte"
                ? `SMPTE таймкод (${activeFps}fps) — кликни за десети от секундата`
                : `Таймкод — кликни за SMPTE кадри (${activeFps}fps)`
            }
          >
            <span className="cc-timecode-now">
              {formatProTimecode(transport.currentTimeSec, timecodeMode, activeFps)}
            </span>
            <span className="cc-timecode-sep">/</span>
            <span className="cc-timecode-dur">
              {formatProTimecode(transport.durationSec, timecodeMode, activeFps)}
            </span>
          </button>
          {transport.extraLeft}
        </div>

        <div className="cc-play-cluster">
          {transport.onJumpPrevCut && (
            <button
              type="button"
              className="cc-step-btn"
              disabled={transport.canJumpPrev === false}
              onClick={transport.onJumpPrevCut}
              aria-label="Предишен кадър"
              title="Предишен разрез (←)"
            >
              <SkipBack size={13} />
            </button>
          )}
          {transport.onStepFrame && (
            <button
              type="button"
              className="cc-step-btn cc-pro-hide-xs"
              disabled={transport.playDisabled}
              onClick={() => transport.onStepFrame?.(-1)}
              aria-label="Назад 1 кадър"
              title="Назад 1 кадър (, или Shift+←)"
            >
              <ChevronLeft size={13} />
            </button>
          )}
          <button
            type="button"
            className="cc-play-circle"
            disabled={transport.playDisabled}
            onClick={transport.onTogglePlay}
            aria-label={transport.isPlaying ? "Пауза" : "Пусни"}
            title={transport.isPlaying ? "Пауза (Space / K)" : "Пусни (Space / K)"}
          >
            {transport.isPlaying ? <Pause size={18} /> : <Play size={18} style={{ marginLeft: 2 }} />}
          </button>
          {transport.onStepFrame && (
            <button
              type="button"
              className="cc-step-btn cc-pro-hide-xs"
              disabled={transport.playDisabled}
              onClick={() => transport.onStepFrame?.(1)}
              aria-label="Напред 1 кадър"
              title="Напред 1 кадър (. или Shift+→)"
            >
              <ChevronRight size={13} />
            </button>
          )}
          {transport.onJumpNextCut && (
            <button
              type="button"
              className="cc-step-btn"
              disabled={transport.canJumpNext === false}
              onClick={transport.onJumpNextCut}
              aria-label="Следващ кадър"
              title="Следващ разрез (→)"
            >
              <SkipForward size={13} />
            </button>
          )}
        </div>

        <div className="cc-transport-right">
          {transport.onCyclePlaybackRate && (
            <button
              type="button"
              className={`cc-pro-rate-btn ${(transport.playbackRate || 1) !== 1 ? "is-custom" : ""}`}
              onClick={transport.onCyclePlaybackRate}
              title="Скорост на прегледа (L)"
            >
              {(transport.playbackRate || 1).toFixed(transport.playbackRate && transport.playbackRate % 1 !== 0 ? 1 : 0)}×
            </button>
          )}
          {transport.extraRight}
          {transport.onUndo && (
            <button
              type="button"
              className="cc-transport-icon-btn"
              disabled={!transport.canUndo}
              onClick={transport.onUndo}
              title="Назад (Ctrl+Z)"
              aria-label="Назад"
            >
              <Undo2 size={15} />
            </button>
          )}
          {transport.onRedo && (
            <button
              type="button"
              className="cc-transport-icon-btn"
              disabled={!transport.canRedo}
              onClick={transport.onRedo}
              title="Напред (Ctrl+Y)"
              aria-label="Напред"
            >
              <Redo2 size={15} />
            </button>
          )}
        </div>
      </div>

      {/* 4. CapCut Interactive Multi-Track Timeline (hidden on mobile while a tool sheet covers it) */}
      <div className={`cc-timeline-dock ${activeSheetId ? "mobile-covered" : ""}`}>{timeline}</div>

      {/* 5. CapCut Bottom Icon Toolbar */}
      <div className="cc-bottom-bar" role="toolbar" aria-label="Инструменти за монтаж">
        {showContextual && onClearSelection && (
          <button
            type="button"
            className="cc-tool-btn cc-tool-back"
            onClick={onClearSelection}
            title={selectionLabel ? `Затвори избора (${selectionLabel})` : "Назад към всички инструменти"}
          >
            <span className="cc-tool-icon">
              <ArrowLeft size={18} />
            </span>
            <span className="cc-tool-label">Назад</span>
          </button>
        )}

        <div className="cc-tool-scroll">
          {activeTools.map((tool) => {
            const isOpen = activeSheetId === tool.id || tool.active;
            return (
              <button
                key={tool.id}
                type="button"
                disabled={tool.disabled}
                className={[
                  "cc-tool-btn",
                  isOpen ? "is-active" : "",
                  tool.accent && tool.accent !== "default" ? `accent-${tool.accent}` : "",
                ]
                  .filter(Boolean)
                  .join(" ")}
                onClick={() => {
                  if (tool.onClick) {
                    tool.onClick();
                  } else {
                    onSelectSheet(activeSheetId === tool.id ? null : tool.id);
                  }
                }}
              >
                <span className="cc-tool-icon">
                  {tool.icon}
                  {tool.badge !== undefined && tool.badge !== null && tool.badge !== "" && (
                    <span className="cc-tool-badge">{tool.badge}</span>
                  )}
                </span>
                <span className="cc-tool-label">{tool.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      <ProShortcutsModal open={shortcutsOpen} onClose={() => setShortcutsOpen(false)} />
    </div>
  );
};

export const CapCutClassicBanner: React.FC<{
  studioName: string;
  onSwitchToCapCut: () => void;
}> = ({ studioName, onSwitchToCapCut }) => (
  <div className="cc-classic-return-bar">
    <div style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12.5, color: "var(--text-secondary)" }}>
      <SlidersHorizontal size={14} />
      <span>
        Класически изглед ({studioName}) — показва всички разширени панели.
      </span>
    </div>
    <button type="button" className="cc-export-btn" onClick={onSwitchToCapCut}>
      ⚡ Върни лесен CapCut изглед
    </button>
  </div>
);

/**
 * Visual Zoom-Aware TikTok / Reels / Shorts Safe-Zone guide (1080×1920):
 * - Top bar (Following/For You/Search): 0..17.2% (Y < 330px)
 * - Right buttons (Avatar/Like/Comment/Save/Share + 20:9 zoom crop): right 23.15% below 33.3% (X > 830px, Y >= 640px)
 * - Left 20:9 zoom-crop safety margin: left 12.2% (X < 132px)
 * - Bottom @username / caption / audio / nav bar: bottom 32.8% (Y > 1290px)
 */
export const TikTokSafeZoneOverlay: React.FC = () => (
  <div className="cc-tiktok-safe-overlay" aria-hidden="true">
    <div className="cc-tt-zone cc-tt-top">
      <span className="cc-tt-label">TikTok горен бар</span>
    </div>
    <div className="cc-tt-zone cc-tt-left" />
    <div className="cc-tt-zone cc-tt-right">
      <span className="cc-tt-icon">♡</span>
      <span className="cc-tt-icon">💬</span>
      <span className="cc-tt-icon">🔖</span>
      <span className="cc-tt-icon">↗</span>
    </div>
    <div className="cc-tt-zone cc-tt-bottom">
      <span className="cc-tt-label">TikTok описание, бутони и меню</span>
    </div>
    <div className="cc-tt-safe-badge">✓ TikTok Safe</div>
  </div>
);
