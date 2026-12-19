import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  Check,
  ChevronDown,
  Download,
  LayoutGrid,
  Maximize2,
  Minimize2,
  Pause,
  Play,
  Redo2,
  SkipBack,
  SkipForward,
  SlidersHorizontal,
  Undo2,
  Upload,
  ZoomIn,
  ZoomOut,
} from "lucide-react";

export type StudioUiMode = "capcut" | "classic";

const LS_STUDIO_UI_MODE = "isauto_studio_ui_mode_v1";
const LS_TIKTOK_SAFE_GUIDE = "isauto_tiktok_safe_guide_v1";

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

export interface CapCutTimelineRenderContext {
  halfW: number;
  pxPerSec: number;
  durationSec: number;
  viewportWidth: number;
  setDragLock: (locked: boolean) => void;
  timeToX: (sec: number) => number;
  xToTime: (clientX: number) => number;
}

export interface CapCutCenterTimelineProps {
  durationSec: number;
  currentTimeSec: number;
  isPlaying: boolean;
  onSeek: (timeSec: number, opts?: { fromScrub?: boolean }) => void;
  onScrubEnd?: () => void;
  initialPxPerSec?: number;
  minPxPerSec?: number;
  maxPxPerSec?: number;
  timelineKey?: string;
  trackLabels?: Array<{ label: string; heightPx: number; icon?: React.ReactNode }>;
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
  initialPxPerSec = 58,
  minPxPerSec = 22,
  maxPxPerSec = 210,
  timelineKey,
  headerLeft,
  headerRight,
  onEmptyTrackTap,
  children,
}) => {
  const safeDuration = Math.max(0.5, Number.isFinite(durationSec) ? durationSec : 1);
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const [viewportWidth, setViewportWidth] = useState<number>(390);
  const [pxPerSec, setPxPerSec] = useState<number>(initialPxPerSec);
  const [scrubbingSec, setScrubbingSec] = useState<number | null>(null);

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
  }, [timelineKey]);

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

  const halfW = Math.max(100, Math.floor(viewportWidth / 2));
  const contentWidthPx = Math.ceil(safeDuration * pxPerSec);
  const totalCanvasWidthPx = contentWidthPx + halfW * 2;

  const setDragLock = useCallback((locked: boolean) => {
    dragLockRef.current = locked;
    if (locked) {
      isUserScrollingRef.current = false;
      userInteractionActiveRef.current = false;
      setScrubbingSec(null);
    }
  }, []);

  // Keep fixed center playhead aligned with currentTimeSec whenever playing or externally sought
  useEffect(() => {
    const prevT = prevCurrentTimeRef.current;
    prevCurrentTimeRef.current = currentTimeSec;
    const vp = viewportRef.current;
    if (!vp) return;
    // If paused and an explicit jump occurred (e.g. Jump Prev/Next Cut within 170ms of a scroll), unlock immediately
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

  // Desktop mouse drag-to-scrub on ruler / empty track space (just like finger-dragging on phone!)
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

  const rulerTicks = useMemo(() => {
    const majorStep = pxPerSec >= 115 ? 1 : pxPerSec >= 52 ? 2 : pxPerSec >= 28 ? 5 : 10;
    const minorStep = majorStep === 1 ? 0.5 : majorStep === 2 ? 1 : majorStep === 5 ? 1 : 2;
    const ticks: Array<{ sec: number; major: boolean }> = [];
    for (let t = 0; t <= safeDuration + 0.001; t = Number((t + minorStep).toFixed(3))) {
      const isMajor = Math.abs(t / majorStep - Math.round(t / majorStep)) < 0.015;
      ticks.push({ sec: t, major: isMajor });
    }
    return ticks;
  }, [safeDuration, pxPerSec]);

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
      setDragLock,
      timeToX,
      xToTime,
    }),
    [halfW, pxPerSec, safeDuration, viewportWidth, setDragLock, timeToX, xToTime],
  );

  return (
    <div className="cc-timeline-wrap">
      {(headerLeft || headerRight) && (
        <div className="cc-tl-subbar">
          <div className="cc-tl-subbar-left">{headerLeft}</div>
          <div className="cc-tl-subbar-right">
            {headerRight}
            <div className="cc-tl-zoom-pills">
              <button
                type="button"
                className="cc-icon-mini-btn"
                onClick={() => applyZoom(pxPerSec * 0.78)}
                title="Намали мащаба"
                aria-label="Намали мащаба"
              >
                <ZoomOut size={13} />
              </button>
              <button
                type="button"
                className="cc-icon-mini-btn"
                onClick={handleFitZoom}
                title="Помести целия таймлайн"
                aria-label="Помести целия таймлайн"
              >
                <Maximize2 size={12} />
              </button>
              <button
                type="button"
                className="cc-icon-mini-btn"
                onClick={() => applyZoom(pxPerSec * 1.28)}
                title="Увеличи мащаба"
                aria-label="Увеличи мащаба"
              >
                <ZoomIn size={13} />
              </button>
            </div>
          </div>
        </div>
      )}

      <div className="cc-tl-viewport-frame">
        {/* Signature Fixed White Center Playhead Needle + Live Scrub Bubble */}
        <div className="cc-tl-center-needle" aria-hidden="true">
          {scrubbingSec !== null && (
            <div className="cc-tl-scrub-bubble">{formatCapCutTime(scrubbingSec)}</div>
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
        >
          <div className="cc-tl-canvas" style={{ width: totalCanvasWidthPx }}>
            {/* Time Ruler */}
            <div className="cc-tl-ruler">
              {rulerTicks.map((tk) => (
                <div
                  key={tk.sec}
                  className={`cc-tl-tick ${tk.major ? "major" : "minor"}`}
                  style={{ left: halfW + tk.sec * pxPerSec }}
                >
                  {tk.major ? (
                    <span className="cc-tl-tick-label">{formatCapCutTime(tk.sec, false)}</span>
                  ) : (
                    <span className="cc-tl-tick-dot" />
                  )}
                </div>
              ))}
            </div>

            {/* Studio-specific Tracks */}
            <div className="cc-tl-tracks-stack">{children(renderCtx)}</div>
          </div>
        </div>
      </div>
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
    onJumpPrevCut?: () => void;
    onJumpNextCut?: () => void;
    canJumpPrev?: boolean;
    canJumpNext?: boolean;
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
  const showContextual = Boolean(contextualTools && contextualTools.length > 0 && !activeSheetId);
  const activeTools = showContextual ? contextualTools! : primaryTools;
  const transportRef = useRef(transport);
  transportRef.current = transport;

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      const shellEl = shellRef.current;
      // Never intercept shortcuts when this studio tab is hidden (`display: none`)!
      if (!shellEl || shellEl.getClientRects().length === 0) return;
      // Never intercept shortcuts underneath an open modal dialog (e.g. FullTimelinePreviewPlayer / ClipTrimPlayer)!
      const openModal = document.querySelector('[role="dialog"][aria-modal="true"]');
      if (openModal && !shellEl.contains(openModal)) return;
      if (isEditableKeyboardTarget(e.target)) {
        return;
      }
      const tr = transportRef.current;
      if (e.code === "Space" && !e.metaKey && !e.ctrlKey && !e.altKey) {
        if (!tr.playDisabled) {
          e.preventDefault();
          tr.onTogglePlay();
        }
        return;
      }
      if (
        e.key === "ArrowLeft" &&
        !e.shiftKey &&
        !e.metaKey &&
        !e.ctrlKey &&
        !e.altKey &&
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
        !e.metaKey &&
        !e.ctrlKey &&
        !e.altKey &&
        tr.onJumpNextCut &&
        tr.canJumpNext !== false
      ) {
        e.preventDefault();
        tr.onJumpNextCut();
        return;
      }
      if ((e.metaKey || e.ctrlKey) && !e.altKey) {
        const lower = e.key.toLowerCase();
        if (lower === "z" && !e.shiftKey && tr.onUndo && tr.canUndo) {
          e.preventDefault();
          tr.onUndo();
        } else if (
          ((lower === "z" && e.shiftKey) || lower === "y") &&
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
      if (e.key === "Escape") setIsFullscreen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener("keydown", onKey);
    };
  }, [isFullscreen]);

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

      {/* 3. CapCut Transport Strip */}
      <div className="cc-transport">
        <div className="cc-transport-left">
          <span className="cc-timecode">
            <span className="cc-timecode-now">{formatCapCutTime(transport.currentTimeSec)}</span>
            <span className="cc-timecode-sep">/</span>
            <span className="cc-timecode-dur">{formatCapCutTime(transport.durationSec)}</span>
          </span>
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
              title="Предишен кадър (←)"
            >
              <SkipBack size={13} />
            </button>
          )}
          <button
            type="button"
            className="cc-play-circle"
            disabled={transport.playDisabled}
            onClick={transport.onTogglePlay}
            aria-label={transport.isPlaying ? "Пауза" : "Пусни"}
            title={transport.isPlaying ? "Пауза (Space)" : "Пусни (Space)"}
          >
            {transport.isPlaying ? <Pause size={18} /> : <Play size={18} style={{ marginLeft: 2 }} />}
          </button>
          {transport.onJumpNextCut && (
            <button
              type="button"
              className="cc-step-btn"
              disabled={transport.canJumpNext === false}
              onClick={transport.onJumpNextCut}
              aria-label="Следващ кадър"
              title="Следващ кадър (→)"
            >
              <SkipForward size={13} />
            </button>
          )}
        </div>

        <div className="cc-transport-right">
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

