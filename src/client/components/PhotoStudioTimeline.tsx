import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowLeftRight,
  Check,
  ChevronLeft,
  ChevronRight,
  Link2,
  Pause,
  Pin,
  Play,
  Redo2,
  RotateCcw,
  Scissors,
  Trash2,
  Undo2,
  Volume2,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import type { PhotoShotTag, ScriptSegment } from "../../shared/types";
import type { SyncedTimelineSlot } from "../../shared/script-sync";
import { formatShortZoneBadge, PHOTO_SHOT_LABELS_BG } from "../../shared/photo-shot-tags";
import type { ClientCarPhoto } from "../api";

const EXTERIOR_TAG_OPTIONS: Array<{ tag: PhotoShotTag; shortBg: string }> = (
  Object.entries(PHOTO_SHOT_LABELS_BG) as Array<[PhotoShotTag, string]>
)
  .filter(([tag]) => tag.startsWith("ext_"))
  .map(([tag, full]) => ({ tag, shortBg: full.replace(/^Екстериор\s*•\s*/i, "") }));

const INTERIOR_TAG_OPTIONS: Array<{ tag: PhotoShotTag; shortBg: string }> = (
  Object.entries(PHOTO_SHOT_LABELS_BG) as Array<[PhotoShotTag, string]>
)
  .filter(([tag]) => tag.startsWith("int_"))
  .map(([tag, full]) => ({ tag, shortBg: full.replace(/^Интериор\s*•\s*/i, "") }));

const MIN_PX_PER_SEC = 28;
const MAX_PX_PER_SEC = 180;

function formatTimelineClock(sec: number): string {
  const safe = Math.max(0, Number.isFinite(sec) ? sec : 0);
  const mins = Math.floor(safe / 60);
  const rem = safe - mins * 60;
  return `${mins}:${rem.toFixed(1).padStart(4, "0")}`;
}

function formatShortDur(sec: number): string {
  return `${Math.max(0, Number.isFinite(sec) ? sec : 0).toFixed(1)}s`;
}

function formatSignedShift(sec: number): string {
  if (Math.abs(sec) < 0.02) return "0.0s";
  return `${sec > 0 ? "+" : ""}${sec.toFixed(2)}s`;
}

function buildRulerTicks(totalSec: number, pxPerSec: number): Array<{ sec: number; major: boolean }> {
  const safeTotal = Math.max(1, totalSec);
  const majorStep = pxPerSec >= 95 ? 1 : pxPerSec >= 50 ? 2 : 5;
  const minorStep = majorStep === 1 ? 0.5 : majorStep === 2 ? 1 : 1;
  const ticks: Array<{ sec: number; major: boolean }> = [];
  for (let t = 0; t <= safeTotal + 0.001; t = Number((t + minorStep).toFixed(3))) {
    const isMajor = Math.abs(t / majorStep - Math.round(t / majorStep)) < 0.01;
    ticks.push({ sec: t, major: isMajor });
  }
  return ticks;
}

export interface PhotoStudioTimelineProps {
  photos: ClientCarPhoto[];
  segments: ScriptSegment[];
  slots: SyncedTimelineSlot[];
  totalDurationSec: number;
  currentTimeSec: number;
  isPlaying: boolean;
  hasSyncedVoiceAudio: boolean;
  loadingVoicePreview: boolean;
  selectedSlotIndex: number;
  hasAnyManualOverrides: boolean;
  canUndo: boolean;
  canRedo: boolean;
  getThumbSrc: (photo: ClientCarPhoto) => string;
  onSeek: (timeSec: number) => void;
  onTogglePlay: () => void;
  onPlayWithVoice: () => void;
  onSelectSlot: (slotIndex: number, seekToStart?: boolean) => void;
  onPinSlotPhoto: (segmentId: string, pinKey: string, photoId: string | null) => void;
  onShiftSlotBoundary: (
    segmentId: string,
    pinKey: string,
    nextShiftSec: number,
    options?: { recordUndo?: boolean },
  ) => void;
  onSplitSlot: (segmentId: string, pinKey: string, wordCount: number) => void;
  onMergeSlotWithNext: (
    segmentId: string,
    pinKey: string,
    forcedSplitParentKey?: string,
    nextForcedSplitParentKey?: string,
  ) => void;
  onEditSlotClauseText: (
    segmentId: string,
    oldClauseText: string,
    newClauseText: string,
    forcedSplitParentKey?: string,
  ) => void;
  onRemoveSlotClause: (segmentId: string, clauseText: string) => void;
  onSetSlotBadgeOverride: (segmentId: string, pinKey: string, customBadgeBg: string | null) => void;
  onUpdatePhotoShotTag: (photo: ClientCarPhoto, nextTag: PhotoShotTag) => void;
  onSwapPhotoZone: (photo: ClientCarPhoto) => void;
  onUndo: () => void;
  onRedo: () => void;
  onResetAllManualOverrides: () => void;
}

export const PhotoStudioTimeline: React.FC<PhotoStudioTimelineProps> = ({
  photos,
  segments,
  slots,
  totalDurationSec,
  currentTimeSec,
  isPlaying,
  hasSyncedVoiceAudio,
  loadingVoicePreview,
  selectedSlotIndex,
  hasAnyManualOverrides,
  canUndo,
  canRedo,
  getThumbSrc,
  onSeek,
  onTogglePlay,
  onPlayWithVoice,
  onSelectSlot,
  onPinSlotPhoto,
  onShiftSlotBoundary,
  onSplitSlot,
  onMergeSlotWithNext,
  onEditSlotClauseText,
  onRemoveSlotClause,
  onSetSlotBadgeOverride,
  onUpdatePhotoShotTag,
  onSwapPhotoZone,
  onUndo,
  onRedo,
  onResetAllManualOverrides,
}) => {
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const [pxPerSec, setPxPerSec] = useState<number>(62);
  const [photoFilter, setPhotoFilter] = useState<"recommended" | "all" | "exterior" | "interior">(
    "recommended",
  );
  const [clauseTextDraft, setClauseTextDraft] = useState<string>("");
  const [badgeDraft, setBadgeDraft] = useState<string>("");
  const [dragCutInfo, setDragCutInfo] = useState<{
    slotIndex: number;
    shiftSec: number;
  } | null>(null);

  const safeTotalDur = Math.max(1, totalDurationSec);
  const safeSelectedIdx =
    slots.length > 0 ? Math.min(slots.length - 1, Math.max(0, selectedSlotIndex)) : -1;
  const selectedSlot = safeSelectedIdx >= 0 ? slots[safeSelectedIdx] : null;
  const nextSlot =
    safeSelectedIdx >= 0 && safeSelectedIdx + 1 < slots.length ? slots[safeSelectedIdx + 1] : null;

  const photoById = useMemo(
    () => new Map<string, ClientCarPhoto>(photos.map((p) => [p.id, p])),
    [photos],
  );
  const activePhotos = useMemo(() => photos.filter((p) => !p.excluded), [photos]);
  const segmentById = useMemo(
    () => new Map<string, ScriptSegment>(segments.map((s) => [s.id, s])),
    [segments],
  );

  const selectedPhoto = selectedSlot ? photoById.get(selectedSlot.photoId) || null : null;
  const selectedSegment = selectedSlot ? segmentById.get(selectedSlot.segmentId) || null : null;

  // Keep inline text/badge editors synced when user clicks another slot on the timeline
  useEffect(() => {
    if (!selectedSlot) {
      setClauseTextDraft("");
      setBadgeDraft("");
      return;
    }
    setClauseTextDraft(selectedSlot.spokenClause);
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

  const activePointerCleanupRef = useRef<(() => void) | null>(null);
  useEffect(() => {
    return () => {
      activePointerCleanupRef.current?.();
      activePointerCleanupRef.current = null;
    };
  }, []);

  // Fit-to-width helper on initial render or Fit button click
  const handleFitTimeline = () => {
    const vp = viewportRef.current;
    if (!vp) return;
    const avail = Math.max(320, vp.clientWidth - 28);
    const nextPps = Math.max(MIN_PX_PER_SEC, Math.min(MAX_PX_PER_SEC, avail / safeTotalDur));
    setPxPerSec(Math.round(nextPps));
  };

  // Gently keep playhead visible while playing
  useEffect(() => {
    if (!isPlaying) return;
    const vp = viewportRef.current;
    if (!vp) return;
    const x = currentTimeSec * pxPerSec;
    const left = vp.scrollLeft;
    const right = left + vp.clientWidth;
    if (x < left + 40 || x > right - 70) {
      vp.scrollLeft = Math.max(0, x - vp.clientWidth * 0.25);
    }
  }, [currentTimeSec, isPlaying, pxPerSec]);

  // Compute grouped scene bars aligned to slot timestamps
  const sceneSpans = useMemo(() => {
    const spans: Array<{
      segmentId: string;
      label: string;
      zone: "exterior" | "interior";
      startSec: number;
      endSec: number;
      orderNum: number;
    }> = [];
    for (const sl of slots) {
      const seg = segmentById.get(sl.segmentId);
      const last = spans[spans.length - 1];
      if (last && last.segmentId === sl.segmentId) {
        last.endSec = sl.endSec;
      } else {
        const segIdx = segments.findIndex((s) => s.id === sl.segmentId);
        spans.push({
          segmentId: sl.segmentId,
          label: seg?.label || sl.segmentLabel,
          zone: seg?.zone || sl.zone,
          startSec: sl.startSec,
          endSec: sl.endSec,
          orderNum: segIdx >= 0 ? segIdx + 1 : spans.length + 1,
        });
      }
    }
    return spans;
  }, [slots, segmentById, segments]);

  const stats = useMemo(() => {
    let exact = 0;
    let manual = 0;
    let needsReview = 0;
    for (const s of slots) {
      if (s.matchQuality === "manual") manual++;
      else if (s.matchQuality === "exact") exact++;
      else if (s.matchQuality === "fallback") needsReview++;
    }
    return { exact, manual, needsReview };
  }, [slots]);

  const handleJumpNextReviewSlot = () => {
    if (slots.length === 0) return;
    const reviewIndices = slots
      .map((s, idx) => (s.matchQuality === "fallback" ? idx : -1))
      .filter((idx) => idx >= 0);
    if (reviewIndices.length === 0) return;
    const afterCurrent = reviewIndices.find((idx) => idx > safeSelectedIdx);
    const target = afterCurrent !== undefined ? afterCurrent : reviewIndices[0];
    onSelectSlot(target, true);
  };

  // Pointer scrubbing on ruler / playhead track
  const scrubFromClientX = (clientX: number) => {
    const vp = viewportRef.current;
    if (!vp) return;
    const rect = vp.getBoundingClientRect();
    const xInsideCanvas = clientX - rect.left + vp.scrollLeft - 12;
    const nextSec = Math.max(0, Math.min(safeTotalDur, xInsideCanvas / pxPerSec));
    onSeek(nextSec);
  };

  const handleRulerPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    activePointerCleanupRef.current?.();
    const target = e.currentTarget;
    try {
      target.setPointerCapture(e.pointerId);
    } catch {}
    scrubFromClientX(e.clientX);

    const onMove = (ev: PointerEvent) => {
      scrubFromClientX(ev.clientX);
    };
    const cleanup = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      try {
        target.releasePointerCapture(e.pointerId);
      } catch {}
      if (activePointerCleanupRef.current === cleanup) {
        activePointerCleanupRef.current = null;
      }
    };
    const onUp = () => {
      cleanup();
    };
    activePointerCleanupRef.current = cleanup;
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  };

  // Dragging cut handle between slot i and slot i+1 inside same segment
  const handleCutBoundaryPointerDown = (
    e: React.PointerEvent<HTMLDivElement>,
    slotIndex: number,
  ) => {
    const leftSlot = slots[slotIndex];
    const rightSlot = slots[slotIndex + 1];
    if (!leftSlot || !rightSlot || leftSlot.segmentId !== rightSlot.segmentId) return;
    const pinKey = leftSlot.clausePinKey || String(leftSlot.slotIndexInSegment ?? slotIndex);
    e.preventDefault();
    e.stopPropagation();
    activePointerCleanupRef.current?.();
    const target = e.currentTarget;
    try {
      target.setPointerCapture(e.pointerId);
    } catch {}

    const startClientX = e.clientX;
    const origShift = leftSlot.endShiftSec || 0;
    let latestShift = origShift;
    let didRecordUndo = false;

    const onMove = (ev: PointerEvent) => {
      const dxPx = ev.clientX - startClientX;
      const deltaSec = dxPx / pxPerSec;
      const candidate = Number(Math.max(-2.5, Math.min(2.5, origShift + deltaSec)).toFixed(2));
      if (Math.abs(candidate - latestShift) < 0.02) return;
      latestShift = candidate;
      setDragCutInfo({ slotIndex, shiftSec: candidate });
      onShiftSlotBoundary(leftSlot.segmentId, pinKey, candidate, {
        recordUndo: !didRecordUndo,
      });
      didRecordUndo = true;
    };

    const cleanup = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      try {
        target.releasePointerCapture(e.pointerId);
      } catch {}
      if (activePointerCleanupRef.current === cleanup) {
        activePointerCleanupRef.current = null;
      }
    };
    const onUp = () => {
      cleanup();
      setDragCutInfo(null);
    };

    activePointerCleanupRef.current = cleanup;
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  };

  // Keyboard shortcuts inside the timeline shell
  const handleShellKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const tag = (e.target as HTMLElement | null)?.tagName?.toLowerCase();
    if (tag === "input" || tag === "textarea" || tag === "select") return;
    if (e.code === "Space") {
      e.preventDefault();
      onTogglePlay();
    } else if (e.key === "ArrowLeft" && safeSelectedIdx > 0) {
      e.preventDefault();
      onSelectSlot(safeSelectedIdx - 1, true);
    } else if (e.key === "ArrowRight" && safeSelectedIdx < slots.length - 1) {
      e.preventDefault();
      onSelectSlot(safeSelectedIdx + 1, true);
    } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z") {
      e.preventDefault();
      if (e.shiftKey) {
        if (canRedo) onRedo();
      } else if (canUndo) {
        onUndo();
      }
    } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "y") {
      e.preventDefault();
      if (canRedo) onRedo();
    }
  };

  // Smart photo list for the Selected Slot Inspector
  const filteredPickerPhotos = useMemo(() => {
    if (!selectedSlot) return activePhotos;
    if (photoFilter === "exterior") return activePhotos.filter((p) => p.zone === "exterior");
    if (photoFilter === "interior") return activePhotos.filter((p) => p.zone === "interior");
    if (photoFilter === "all") return activePhotos;
    // "recommended": same zone first, then matching shotTag/current photo at top
    const targetZone = selectedSlot.zone;
    return [...activePhotos].sort((a, b) => {
      const aScore =
        (a.id === selectedSlot.photoId ? 100 : 0) +
        (a.zone === targetZone ? 40 : 0) +
        (a.visionVerified ? 10 : 0) +
        (a.shotTag && a.shotTag === selectedSlot.shotTag ? 15 : 0);
      const bScore =
        (b.id === selectedSlot.photoId ? 100 : 0) +
        (b.zone === targetZone ? 40 : 0) +
        (b.visionVerified ? 10 : 0) +
        (b.shotTag && b.shotTag === selectedSlot.shotTag ? 15 : 0);
      return bScore - aScore;
    });
  }, [activePhotos, photoFilter, selectedSlot]);

  const canvasWidthPx = Math.max(520, Math.ceil(safeTotalDur * pxPerSec) + 28);
  const rulerTicks = useMemo(
    () => buildRulerTicks(safeTotalDur, pxPerSec),
    [safeTotalDur, pxPerSec],
  );
  const playheadLeftPx = 12 + Math.max(0, Math.min(safeTotalDur, currentTimeSec)) * pxPerSec;

  const isSelectedPinned = Boolean(
    selectedSlot &&
      selectedSegment?.clausePhotoOverrides &&
      selectedSlot.clausePinKey &&
      selectedSegment.clausePhotoOverrides[selectedSlot.clausePinKey],
  );

  const selectedSlotDur = selectedSlot
    ? Math.max(0.1, selectedSlot.endSec - selectedSlot.startSec)
    : 0;
  const selectedCurrentShift = selectedSlot?.endShiftSec || 0;
  const clauseTextChanged = Boolean(
    selectedSlot && clauseTextDraft.trim() && clauseTextDraft.trim() !== selectedSlot.spokenClause,
  );

  if (slots.length === 0) {
    return null;
  }

  return (
    <div
      className="photo-tl-shell"
      tabIndex={0}
      onKeyDown={handleShellKeyDown}
      aria-label="Интерактивен таймлайн за проверка и редакция на кадрите"
    >
      {/* Top Transport, Verification & Undo Toolbar */}
      <div className="photo-tl-toolbar">
        <div className="photo-tl-toolbar-group">
          <button
            type="button"
            className="btn btn-primary btn-sm"
            onClick={onTogglePlay}
            title="Пусни / Пауза на визуалния преглед (Space)"
          >
            {isPlaying ? <Pause size={14} /> : <Play size={14} />}
            {isPlaying ? "Пауза" : "Пусни преглед"}
          </button>

          <button
            type="button"
            className="btn btn-emerald btn-sm"
            disabled={loadingVoicePreview}
            onClick={onPlayWithVoice}
            title="Синтезира и пуска истинския български глас в синхрон с таймлайна и монитора"
          >
            <Volume2 size={14} />
            {loadingVoicePreview
              ? "Синтез..."
              : hasSyncedVoiceAudio
                ? "Пусни с глас"
                : "Чуй с глас"}
          </button>

          <div className="photo-tl-step-group">
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              disabled={safeSelectedIdx <= 0}
              onClick={() => onSelectSlot(Math.max(0, safeSelectedIdx - 1), true)}
              title="Предишен кадър (←)"
            >
              <ChevronLeft size={14} />
            </button>
            <span className="photo-tl-clock" title="Текущо време / Обща дължина">
              {formatTimelineClock(currentTimeSec)} / {formatTimelineClock(safeTotalDur)}
            </span>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              disabled={safeSelectedIdx >= slots.length - 1}
              onClick={() => onSelectSlot(Math.min(slots.length - 1, safeSelectedIdx + 1), true)}
              title="Следващ кадър (→)"
            >
              <ChevronRight size={14} />
            </button>
          </div>

          <span className="photo-tl-counter">
            Кадър <strong>{safeSelectedIdx + 1}</strong> / {slots.length}
          </span>
        </div>

        <div className="photo-tl-toolbar-group">
          <span className="photo-tl-stat exact" title="Автоматично точно съвпадение детайл ↔ снимка">
            ✓ {stats.exact} точни
          </span>
          {stats.manual > 0 && (
            <span className="photo-tl-stat manual" title="Ръчно заключени от Вас снимки">
              📌 {stats.manual} ръчни
            </span>
          )}
          {stats.needsReview > 0 && (
            <button
              type="button"
              className="photo-tl-stat warn clickable"
              onClick={handleJumpNextReviewSlot}
              title="Натиснете, за да прескочите директно към следващия кадър с обща снимка за проверка"
            >
              <AlertTriangle size={12} /> {stats.needsReview} за проверка
            </button>
          )}

          <div className="photo-tl-zoom-group">
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => setPxPerSec((p) => Math.max(MIN_PX_PER_SEC, Math.round(p * 0.8)))}
              title="Намали мащаба"
            >
              <ZoomOut size={13} />
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={handleFitTimeline}
              title="Помести целия таймлайн в прозореца"
              style={{ fontSize: 11, padding: "4px 7px" }}
            >
              Помести
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => setPxPerSec((p) => Math.min(MAX_PX_PER_SEC, Math.round(p * 1.25)))}
              title="Увеличи мащаба"
            >
              <ZoomIn size={13} />
            </button>
          </div>

          <div className="photo-tl-undo-group">
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              disabled={!canUndo}
              onClick={onUndo}
              title="Отмени последната промяна (Ctrl+Z)"
            >
              <Undo2 size={13} />
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              disabled={!canRedo}
              onClick={onRedo}
              title="Върни отменена промяна (Ctrl+Y)"
            >
              <Redo2 size={13} />
            </button>
            {hasAnyManualOverrides && (
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={onResetAllManualOverrides}
                title="Върни всички кадри към автоматичен AI синхрон"
                style={{ fontSize: 11, color: "var(--status-amber)" }}
              >
                <RotateCcw size={12} /> Авто
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Multi-Track Interactive Timeline Viewport */}
      <div className="photo-tl-body">
        <div className="photo-tl-rail">
          <div className="photo-tl-rail-cell ruler">Време</div>
          <div className="photo-tl-rail-cell scenes">Сцени</div>
          <div className="photo-tl-rail-cell photos">🎬 Снимки</div>
          <div className="photo-tl-rail-cell speech">🗣️ Реч</div>
        </div>

        <div className="photo-tl-viewport" ref={viewportRef}>
          <div className="photo-tl-canvas" style={{ width: canvasWidthPx }}>
            {/* Time Ruler (click or drag to scrub) */}
            <div
              className="photo-tl-ruler"
              onPointerDown={handleRulerPointerDown}
              title="Плъзнете или кликнете за преглед в точната секунда"
            >
              {rulerTicks.map((tk) => (
                <div
                  key={tk.sec}
                  className={`photo-tl-tick ${tk.major ? "major" : "minor"}`}
                  style={{ left: 12 + tk.sec * pxPerSec }}
                >
                  {tk.major && <span>{formatTimelineClock(tk.sec)}</span>}
                </div>
              ))}
            </div>

            {/* Track 1: Scene / Zone Spans */}
            <div className="photo-tl-track scenes">
              {sceneSpans.map((sp) => {
                const left = 12 + sp.startSec * pxPerSec;
                const width = Math.max(28, (sp.endSec - sp.startSec) * pxPerSec - 2);
                return (
                  <div
                    key={`${sp.segmentId}_${sp.startSec}`}
                    className={`photo-tl-scene-pill ${sp.zone}`}
                    style={{ left, width }}
                    onClick={() => onSeek(sp.startSec + 0.05)}
                    title={`Сцена ${sp.orderNum}: ${sp.label} (${formatShortDur(sp.endSec - sp.startSec)})`}
                  >
                    <span>
                      {sp.zone === "interior" ? "🔵" : "🔴"} Сцена {sp.orderNum}: {sp.label}
                    </span>
                  </div>
                );
              })}
            </div>

            {/* Track 2: Photo Shot Blocks + Draggable Cut Boundaries */}
            <div className="photo-tl-track photos">
              {slots.map((slot, idx) => {
                const ph = photoById.get(slot.photoId);
                const thumbSrc = ph ? getThumbSrc(ph) : "";
                const left = 12 + slot.startSec * pxPerSec;
                const dur = Math.max(0.25, slot.endSec - slot.startSec);
                const nextStartSec = idx + 1 < slots.length ? slots[idx + 1].startSec : slot.endSec;
                const maxAvailPx = Math.max(10, (nextStartSec - slot.startSec) * pxPerSec - 2);
                const width = Math.min(maxAvailPx, Math.max(14, dur * pxPerSec - 2));
                const isSelected = idx === safeSelectedIdx;
                const isActiveAtPlayhead =
                  currentTimeSec >= slot.startSec &&
                  (currentTimeSec < slot.endSec || idx === slots.length - 1);
                const quality = slot.matchQuality || "related";
                const shortBadge = ph
                  ? formatShortZoneBadge(
                      ph.zone,
                      ph.shotTag,
                      slot.customBadgeBg || ph.exactBadgeBg,
                    ).replace(/^(?:ЕКСТЕРИОР|ИНТЕРИОР)\s*•\s*/i, "")
                  : "Снимка";
                const canDragRightEdge =
                  slot.mergeEligible &&
                  idx + 1 < slots.length &&
                  slots[idx + 1].segmentId === slot.segmentId;

                return (
                  <div
                    key={`${slot.segmentId}_${idx}_${slot.photoId}`}
                    className={`photo-tl-block zone-${slot.zone} match-${quality} ${
                      isSelected ? "selected" : ""
                    } ${isActiveAtPlayhead ? "playing-now" : ""}`}
                    style={{ left, width }}
                    onClick={() => onSelectSlot(idx, true)}
                    title={`#${idx + 1} (${formatTimelineClock(slot.startSec)} – ${formatTimelineClock(
                      slot.endSec,
                    )}) • ${shortBadge}\n„${slot.spokenClause}“\nКликнете за редакция или смяна на снимката`}
                  >
                    {thumbSrc && <img src={thumbSrc} alt={shortBadge} className="photo-tl-block-bg" />}
                    <div className="photo-tl-block-scrim" />
                    <div className="photo-tl-block-top">
                      <span className="photo-tl-block-num">#{idx + 1}</span>
                      <span className={`photo-tl-block-pill ${quality}`}>
                        {quality === "manual"
                          ? "📌"
                          : quality === "exact"
                            ? "✓"
                            : quality === "fallback"
                              ? "⚠"
                              : "•"}
                      </span>
                      <span className="photo-tl-block-dur">{formatShortDur(dur)}</span>
                    </div>
                    <div className="photo-tl-block-label">{shortBadge}</div>

                    {canDragRightEdge && (
                      <div
                        className={`photo-tl-cut-handle ${
                          dragCutInfo?.slotIndex === idx ? "dragging" : ""
                        }`}
                        onPointerDown={(e) => handleCutBoundaryPointerDown(e, idx)}
                        onClick={(e) => e.stopPropagation()}
                        title="Плъзнете наляво/надясно, за да смените точния момент на преход към следващата снимка"
                      >
                        {dragCutInfo?.slotIndex === idx && (
                          <span className="photo-tl-cut-tooltip">
                            {formatSignedShift(dragCutInfo.shiftSec)}
                          </span>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>

            {/* Track 3: Aligned Spoken Phrases / Details */}
            <div className="photo-tl-track speech">
              {slots.map((slot, idx) => {
                const left = 12 + slot.startSec * pxPerSec;
                const dur = Math.max(0.25, slot.endSec - slot.startSec);
                const nextStartSec = idx + 1 < slots.length ? slots[idx + 1].startSec : slot.endSec;
                const maxAvailPx = Math.max(10, (nextStartSec - slot.startSec) * pxPerSec - 2);
                const width = Math.min(maxAvailPx, Math.max(14, dur * pxPerSec - 2));
                const isSelected = idx === safeSelectedIdx;
                const isActiveAtPlayhead =
                  currentTimeSec >= slot.startSec &&
                  (currentTimeSec < slot.endSec || idx === slots.length - 1);
                return (
                  <button
                    key={`speech_${slot.segmentId}_${idx}`}
                    type="button"
                    className={`photo-tl-speech-chip ${isSelected ? "selected" : ""} ${
                      isActiveAtPlayhead ? "playing-now" : ""
                    }`}
                    style={{ left, width }}
                    onClick={() => onSelectSlot(idx, true)}
                    title={`„${slot.spokenClause}“${slot.featureLabelBg ? ` — Детайл: ${slot.featureLabelBg}` : ""}`}
                  >
                    <span className="photo-tl-speech-text">„{slot.spokenClause}“</span>
                    {slot.featureLabelBg && (
                      <span className="photo-tl-speech-feat">🎯 {slot.featureLabelBg}</span>
                    )}
                  </button>
                );
              })}
            </div>

            {/* Playhead Cap & Vertical Line */}
            <div
              className="photo-tl-playhead"
              style={{ left: playheadLeftPx }}
              aria-hidden="true"
            >
              <div className="photo-tl-playhead-cap" />
              <div className="photo-tl-playhead-line" />
            </div>
          </div>
        </div>
      </div>

      {/* Selected Shot Inspector — Fix ANYTHING in 1 click */}
      {selectedSlot && selectedPhoto && (
        <div className="photo-tl-inspector">
          <div className="photo-tl-inspector-head">
            <div className="photo-tl-inspector-title">
              <span className={`zone-pill ${selectedSlot.zone}`} style={{ fontSize: 11, padding: "2px 8px" }}>
                {selectedSlot.zone === "interior" ? "🔵 ИНТЕРИОР" : "🔴 ЕКСТЕРИОР"}
              </span>
              <strong>
                Кадър #{safeSelectedIdx + 1} ({formatTimelineClock(selectedSlot.startSec)} –{" "}
                {formatTimelineClock(selectedSlot.endSec)} • {formatShortDur(selectedSlotDur)})
              </strong>
              {selectedSlot.featureLabelBg && (
                <span className="photo-tl-inspector-feat">🎯 {selectedSlot.featureLabelBg}</span>
              )}
              <span className={`photo-tl-stat ${selectedSlot.matchQuality || "related"}`}>
                {selectedSlot.matchQuality === "manual"
                  ? "📌 Ръчно заключен"
                  : selectedSlot.matchQuality === "exact"
                    ? "✓ Точно съвпадение"
                    : selectedSlot.matchQuality === "fallback"
                      ? "⚠ Обща снимка — сменете при нужда"
                      : "Близък кадър"}
              </span>
            </div>

            <div className="photo-tl-inspector-actions">
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                disabled={!selectedSlot.splitEligible}
                onClick={() =>
                  onSplitSlot(
                    selectedSlot.segmentId,
                    selectedSlot.clausePinKey || "",
                    selectedSlot.wordCount || 2,
                  )
                }
                title="Разделя този кадър на 2 отделни кадъра, за да сложите 2 различни снимки"
              >
                <Scissors size={13} /> Раздели на 2
              </button>

              <button
                type="button"
                className="btn btn-secondary btn-sm"
                disabled={!selectedSlot.mergeEligible}
                onClick={() =>
                  onMergeSlotWithNext(
                    selectedSlot.segmentId,
                    selectedSlot.clausePinKey || "",
                    selectedSlot.forcedSplitParentKey,
                    nextSlot?.forcedSplitParentKey,
                  )
                }
                title="Слива този кадър със следващия, за да стои една и съща снимка по-дълго"
              >
                <Link2 size={13} /> Слей със следващия
              </button>

              {selectedSlot.mergeEligible && (
                <div className="photo-tl-nudge-group" title="Измести момента на смяна към следващата снимка">
                  <span>Смяна:</span>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={() =>
                      onShiftSlotBoundary(
                        selectedSlot.segmentId,
                        selectedSlot.clausePinKey || "",
                        Number((selectedCurrentShift - 0.2).toFixed(2)),
                        { recordUndo: true },
                      )
                    }
                  >
                    -0.2s
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    disabled={Math.abs(selectedCurrentShift) < 0.02}
                    onClick={() =>
                      onShiftSlotBoundary(selectedSlot.segmentId, selectedSlot.clausePinKey || "", 0, {
                        recordUndo: true,
                      })
                    }
                    title="Върни естественото време на смяна"
                  >
                    {formatSignedShift(selectedCurrentShift)}
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={() =>
                      onShiftSlotBoundary(
                        selectedSlot.segmentId,
                        selectedSlot.clausePinKey || "",
                        Number((selectedCurrentShift + 0.2).toFixed(2)),
                        { recordUndo: true },
                      )
                    }
                  >
                    +0.2s
                  </button>
                </div>
              )}

              <button
                type="button"
                className="btn btn-ghost btn-sm"
                style={{ color: "#fca5a5" }}
                onClick={() => onRemoveSlotClause(selectedSlot.segmentId, selectedSlot.spokenClause)}
                title="Премахва тази фраза от сценария (можете да отмените с Ctrl+Z)"
              >
                <Trash2 size={13} /> Изтрий фразата
              </button>
            </div>
          </div>

          <div className="photo-tl-inspector-grid">
            {/* Left Column: Pick Exact Photo for this Timeline Moment */}
            <div className="photo-tl-inspector-col">
              <div className="photo-tl-col-head">
                <strong style={{ fontSize: 12.5, display: "inline-flex", alignItems: "center", gap: 6 }}>
                  <Pin size={13} /> Избери снимка за този момент
                </strong>
                <div className="photo-tl-filter-chips">
                  {(
                    [
                      ["recommended", "⭐ Препоръчани"],
                      ["all", `Всички (${activePhotos.length})`],
                      ["exterior", "🔴 Вън"],
                      ["interior", "🔵 Вътре"],
                    ] as const
                  ).map(([id, lbl]) => (
                    <button
                      key={id}
                      type="button"
                      className={`photo-tl-chip ${photoFilter === id ? "active" : ""}`}
                      onClick={() => setPhotoFilter(id)}
                    >
                      {lbl}
                    </button>
                  ))}
                  {isSelectedPinned && (
                    <button
                      type="button"
                      className="photo-tl-chip reset"
                      onClick={() =>
                        onPinSlotPhoto(
                          selectedSlot.segmentId,
                          selectedSlot.clausePinKey || "",
                          null,
                        )
                      }
                      title="Премахни ръчното заключване и върни автоматичния AI избор"
                    >
                      <RotateCcw size={11} /> Авто (AI)
                    </button>
                  )}
                </div>
              </div>

              <div className="photo-tl-picker-grid">
                {filteredPickerPhotos.map((ph) => {
                  const src = getThumbSrc(ph);
                  const isCurrent = ph.id === selectedSlot.photoId;
                  const shortLbl = formatShortZoneBadge(
                    ph.zone,
                    ph.shotTag,
                    ph.exactBadgeBg,
                  ).replace(/^(?:ЕКСТЕРИОР|ИНТЕРИОР)\s*•\s*/i, "");
                  return (
                    <button
                      key={ph.id}
                      type="button"
                      className={`photo-tl-picker-card ${isCurrent ? "selected" : ""}`}
                      onClick={() =>
                        onPinSlotPhoto(
                          selectedSlot.segmentId,
                          selectedSlot.clausePinKey || "",
                          ph.id,
                        )
                      }
                      title={`${ph.zone === "interior" ? "Интериор" : "Екстериор"} • ${shortLbl}${
                        ph.visualDescriptionBg ? `\n${ph.visualDescriptionBg}` : ""
                      }`}
                    >
                      <div className="photo-tl-picker-thumb">
                        {src && <img src={src} alt={shortLbl} />}
                        {isCurrent && (
                          <span className="photo-tl-picker-active-tag">
                            {isSelectedPinned ? "📌 Избрана" : "✓ Активна"}
                          </span>
                        )}
                      </div>
                      <span className="photo-tl-picker-label">
                        {ph.zone === "interior" ? "🔵 " : "🔴 "}
                        {shortLbl}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Right Column: Edit Spoken Text, HUD Label & Photo Classification */}
            <div className="photo-tl-inspector-col controls">
              <div className="photo-tl-control-box">
                <label className="photo-tl-control-label" htmlFor="photo-tl-clause-text">
                  ✏️ Текст, който се изговаря на този кадър:
                </label>
                <textarea
                  id="photo-tl-clause-text"
                  className="form-textarea"
                  rows={2}
                  value={clauseTextDraft}
                  onChange={(e) => setClauseTextDraft(e.target.value)}
                />
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                  <span style={{ fontSize: 11, color: "var(--text-muted)" }}>
                    Заключената снимка се запазва автоматично при редакция на текста.
                  </span>
                  <button
                    type="button"
                    className="btn btn-emerald btn-sm"
                    disabled={!clauseTextChanged}
                    onClick={() =>
                      onEditSlotClauseText(
                        selectedSlot.segmentId,
                        selectedSlot.spokenClause,
                        clauseTextDraft,
                        selectedSlot.forcedSplitParentKey,
                      )
                    }
                  >
                    <Check size={13} /> Запази текста
                  </button>
                </div>
              </div>

              <div className="photo-tl-control-box">
                <label className="photo-tl-control-label" htmlFor="photo-tl-hud-badge">
                  🏷️ Надпис горе вдясно (HUD) само за този кадър:
                </label>
                <div style={{ display: "flex", gap: 6 }}>
                  <input
                    id="photo-tl-hud-badge"
                    type="text"
                    className="form-input"
                    value={badgeDraft}
                    onChange={(e) => setBadgeDraft(e.target.value)}
                    placeholder="напр. Керамични спирачки, Head-Up дисплей..."
                  />
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() =>
                      onSetSlotBadgeOverride(
                        selectedSlot.segmentId,
                        selectedSlot.clausePinKey || "",
                        badgeDraft,
                      )
                    }
                  >
                    Запази
                  </button>
                  {selectedSlot.customBadgeBg && (
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      onClick={() =>
                        onSetSlotBadgeOverride(
                          selectedSlot.segmentId,
                          selectedSlot.clausePinKey || "",
                          null,
                        )
                      }
                      title="Върни стандартния етикет на снимката"
                    >
                      <RotateCcw size={12} />
                    </button>
                  )}
                </div>
              </div>

              <div className="photo-tl-control-box">
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 8,
                    flexWrap: "wrap",
                  }}
                >
                  <label className="photo-tl-control-label" htmlFor="photo-tl-shot-tag" style={{ marginBottom: 0 }}>
                    📷 Тип на избраната снимка (влияе на AI):
                  </label>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    style={{ fontSize: 11, padding: "2px 8px" }}
                    onClick={() => onSwapPhotoZone(selectedPhoto)}
                    title="Премести снимката между Екстериор и Интериор"
                  >
                    <ArrowLeftRight size={11} />{" "}
                    {selectedPhoto.zone === "interior" ? "Премести в Екстериор" : "Премести в Интериор"}
                  </button>
                </div>
                <select
                  id="photo-tl-shot-tag"
                  className="form-select"
                  value={
                    selectedPhoto.shotTag ||
                    (selectedPhoto.zone === "interior" ? "int_cockpit" : "ext_front_34")
                  }
                  onChange={(e) =>
                    onUpdatePhotoShotTag(selectedPhoto, e.target.value as PhotoShotTag)
                  }
                >
                  <optgroup label="🔴 Екстериор (Външни снимки)">
                    {EXTERIOR_TAG_OPTIONS.map((opt) => (
                      <option key={opt.tag} value={opt.tag}>
                        Екстериор • {opt.shortBg}
                      </option>
                    ))}
                  </optgroup>
                  <optgroup label="🔵 Интериор (Вътрешни снимки)">
                    {INTERIOR_TAG_OPTIONS.map((opt) => (
                      <option key={opt.tag} value={opt.tag}>
                        Интериор • {opt.shortBg}
                      </option>
                    ))}
                  </optgroup>
                </select>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
