import React, { useCallback, useRef, useState } from "react";
import { ArrowDown, ArrowUp, Car, Move, RotateCcw, ShieldCheck } from "lucide-react";
import {
  DEFAULT_PHOTO_OVERLAY_LAYOUT,
  normalizeVideoOverlayLayout,
  OVERLAY_LAYOUT_PRESETS,
  type CarVisibilityMode,
  type OverlayVerticalPlacement,
  type VideoOverlayLayoutConfig,
} from "../../shared/video-overlay-layout";

export interface OverlayLayoutControlsProps {
  value?: Partial<VideoOverlayLayoutConfig> | null;
  defaultLayout?: VideoOverlayLayoutConfig;
  onChange: (patch: Partial<VideoOverlayLayoutConfig>) => void;
  onReset?: () => void;
  /** Customize labels per studio (e.g. Presenter uses "Горен бадж / Модел" and "Инфо-табелки / Цена"). */
  titleSectionLabel?: string;
  priceSectionLabel?: string;
  subtitleSectionLabel?: string;
  showCarFramingModes?: boolean;
  dragModeActive?: boolean;
  onToggleDragMode?: () => void;
  compact?: boolean;
}

export const OverlayLayoutControls: React.FC<OverlayLayoutControlsProps> = ({
  value,
  defaultLayout = DEFAULT_PHOTO_OVERLAY_LAYOUT,
  onChange,
  onReset,
  titleSectionLabel = "📝 Писания (Заглавие & Модел)",
  priceSectionLabel = "💶 Цени & Лизинг",
  subtitleSectionLabel = "💬 Субтитри",
  showCarFramingModes = true,
  dragModeActive,
  onToggleDragMode,
  compact = false,
}) => {
  const cfg = normalizeVideoOverlayLayout(value, defaultLayout);

  const handleReset = () => {
    if (onReset) {
      onReset();
      return;
    }
    onChange({ ...defaultLayout });
  };

  const renderZoneBlock = (params: {
    label: string;
    placement: OverlayVerticalPlacement;
    yPct: number | null;
    autoYHintPct: number;
    offsetXPct: number;
    onSetPlacement: (p: OverlayVerticalPlacement) => void;
    onSetYPct: (y: number | null) => void;
    onSetXPct: (x: number) => void;
  }) => {
    const effectiveSliderY = params.yPct ?? params.autoYHintPct;
    return (
      <div className="ov-layout-card">
        <div className="ov-layout-card-head">
          <span className="ov-layout-card-title">{params.label}</span>
          <div className="ov-layout-zone-pills">
            <button
              type="button"
              className={`ov-zone-btn ${params.placement === "above" && params.yPct === null ? "active" : params.placement === "above" ? "semi-active" : ""}`}
              onClick={() => {
                params.onSetPlacement("above");
                params.onSetYPct(null);
              }}
              title="Постави над колата"
            >
              <ArrowUp size={12} /> Над колата
            </button>
            <button
              type="button"
              className={`ov-zone-btn ${params.placement === "below" && params.yPct === null ? "active" : params.placement === "below" ? "semi-active" : ""}`}
              onClick={() => {
                params.onSetPlacement("below");
                params.onSetYPct(null);
              }}
              title="Постави под колата"
            >
              <ArrowDown size={12} /> Под колата
            </button>
          </div>
        </div>

        <div className="ov-layout-sliders">
          <div className="ov-slider-row">
            <span className="ov-slider-lbl">
              Височина (Y):{" "}
              <strong>{params.yPct !== null ? `${Math.round(params.yPct)}%` : "Авто"}</strong>
            </span>
            <input
              type="range"
              min={6}
              max={88}
              step={1}
              value={Math.round(effectiveSliderY)}
              onChange={(e) => {
                const nextY = Number(e.target.value);
                params.onSetPlacement(nextY < 48 ? "above" : "below");
                params.onSetYPct(nextY);
              }}
            />
            {params.yPct !== null && (
              <button
                type="button"
                className="ov-mini-reset"
                onClick={() => params.onSetYPct(null)}
                title="Върни автоматично подреждане в избраната зона"
              >
                Авто
              </button>
            )}
          </div>

          <div className="ov-slider-row">
            <span className="ov-slider-lbl">
              Наляво/Надясно:{" "}
              <strong>
                {params.offsetXPct > 0 ? `+${params.offsetXPct}%` : `${params.offsetXPct}%`}
              </strong>
            </span>
            <input
              type="range"
              min={-24}
              max={24}
              step={1}
              value={Math.round(params.offsetXPct)}
              onChange={(e) => params.onSetXPct(Number(e.target.value))}
            />
            {Math.abs(params.offsetXPct) >= 0.5 && (
              <button
                type="button"
                className="ov-mini-reset"
                onClick={() => params.onSetXPct(0)}
                title="Центрирай хоризонтално"
              >
                0%
              </button>
            )}
          </div>
        </div>
      </div>
    );
  };

  return (
    <div className={`ov-layout-panel ${compact ? "is-compact" : ""}`}>
      <div className="ov-layout-header">
        <div className="ov-layout-header-title">
          <Move size={14} />
          <span>Позиции: Кола, Писания, Цени & Субтитри</span>
        </div>
        <div className="ov-layout-header-actions">
          {onToggleDragMode && (
            <button
              type="button"
              className={`ov-drag-toggle-btn ${dragModeActive ? "active" : ""}`}
              onClick={onToggleDragMode}
            >
              ✋ {dragModeActive ? "Местене ВКЛ" : "Мести на екрана"}
            </button>
          )}
          <button
            type="button"
            className="ov-reset-all-btn"
            onClick={handleReset}
            title="Върни фабричните позиции"
          >
            <RotateCcw size={12} /> Нулирай
          </button>
        </div>
      </div>

      {/* 1-Click Quick Layout Presets */}
      <div className="ov-preset-grid">
        {OVERLAY_LAYOUT_PRESETS.map((preset) => {
          const isMatched =
            cfg.titlePlacement === preset.patch.titlePlacement &&
            cfg.pricePlacement === preset.patch.pricePlacement &&
            cfg.subtitlePlacement === preset.patch.subtitlePlacement &&
            cfg.titleYPct === null &&
            cfg.priceYPct === null &&
            cfg.subtitleYPct === null &&
            cfg.carVisibilityMode === preset.patch.carVisibilityMode;
          return (
            <button
              key={preset.id}
              type="button"
              className={`ov-preset-btn ${isMatched ? "active" : ""}`}
              onClick={() => onChange(preset.patch)}
              title={preset.descBg}
            >
              <span>{preset.labelBg}</span>
            </button>
          );
        })}
      </div>

      {/* Car Visibility & Stage Controls */}
      <div className="ov-layout-card car-card">
        <div className="ov-layout-card-head">
          <span className="ov-layout-card-title">
            <Car size={13} style={{ verticalAlign: "-2px", marginRight: 4 }} />
            Видимост и позиция на колата
          </span>
        </div>

        {showCarFramingModes && (
          <div className="ov-car-mode-row">
            {(
              [
                { id: "car_stage", label: "🚗 Цяла кола (Чиста сцена)" },
                { id: "full_bleed", label: "📱 Пълен екран" },
                { id: "auto", label: "✨ Авто" },
              ] as Array<{ id: CarVisibilityMode; label: string }>
            ).map((m) => (
              <button
                key={m.id}
                type="button"
                className={`ov-zone-btn ${cfg.carVisibilityMode === m.id ? "active" : ""}`}
                onClick={() => onChange({ carVisibilityMode: m.id })}
              >
                {m.label}
              </button>
            ))}
          </div>
        )}

        <div className="ov-layout-sliders">
          <div className="ov-slider-row">
            <span className="ov-slider-lbl">
              Кола Нагоре/Надолу:{" "}
              <strong>
                {cfg.carOffsetYPct > 0 ? `+${cfg.carOffsetYPct}%` : `${cfg.carOffsetYPct}%`}
              </strong>
            </span>
            <input
              type="range"
              min={-24}
              max={24}
              step={1}
              value={Math.round(cfg.carOffsetYPct)}
              onChange={(e) => onChange({ carOffsetYPct: Number(e.target.value) })}
            />
            {Math.abs(cfg.carOffsetYPct) >= 0.5 && (
              <button
                type="button"
                className="ov-mini-reset"
                onClick={() => onChange({ carOffsetYPct: 0 })}
              >
                0%
              </button>
            )}
          </div>

          <div className="ov-slider-row">
            <span className="ov-slider-lbl">
              Размер на колата: <strong>{Math.round(cfg.carScale * 100)}%</strong>
            </span>
            <input
              type="range"
              min={75}
              max={125}
              step={1}
              value={Math.round(cfg.carScale * 100)}
              onChange={(e) => onChange({ carScale: Number(e.target.value) / 100 })}
            />
            {Math.abs(cfg.carScale - 1) >= 0.01 && (
              <button
                type="button"
                className="ov-mini-reset"
                onClick={() => onChange({ carScale: 1 })}
              >
                100%
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Individual Element Controls: Above / Below Car + Fine Y & X */}
      {renderZoneBlock({
        label: titleSectionLabel,
        placement: cfg.titlePlacement,
        yPct: cfg.titleYPct,
        autoYHintPct: cfg.titlePlacement === "above" ? 18 : 50,
        offsetXPct: cfg.titleOffsetXPct,
        onSetPlacement: (p) => onChange({ titlePlacement: p }),
        onSetYPct: (y) => onChange({ titleYPct: y }),
        onSetXPct: (x) => onChange({ titleOffsetXPct: x }),
      })}

      {renderZoneBlock({
        label: priceSectionLabel,
        placement: cfg.pricePlacement,
        yPct: cfg.priceYPct,
        autoYHintPct: cfg.pricePlacement === "above" ? 27 : 49,
        offsetXPct: cfg.priceOffsetXPct,
        onSetPlacement: (p) => onChange({ pricePlacement: p }),
        onSetYPct: (y) => onChange({ priceYPct: y }),
        onSetXPct: (x) => onChange({ priceOffsetXPct: x }),
      })}

      {renderZoneBlock({
        label: subtitleSectionLabel,
        placement: cfg.subtitlePlacement,
        yPct: cfg.subtitleYPct,
        autoYHintPct: cfg.subtitlePlacement === "above" ? 26 : 61,
        offsetXPct: cfg.subtitleOffsetXPct,
        onSetPlacement: (p) => onChange({ subtitlePlacement: p }),
        onSetYPct: (y) => onChange({ subtitleYPct: y }),
        onSetXPct: (x) => onChange({ subtitleOffsetXPct: x }),
      })}

      <label className="ov-safezone-row">
        <span>
          <ShieldCheck size={13} style={{ verticalAlign: "-2px", marginRight: 5, color: "#4ade80" }} />
          Пази елементите от бутоните на TikTok / Reels
        </span>
        <input
          type="checkbox"
          checked={cfg.keepInsideSafeZone}
          onChange={(e) => onChange({ keepInsideSafeZone: e.target.checked })}
        />
      </label>
    </div>
  );
};

export type DraggableOverlayTarget = "title" | "price" | "subtitle" | "car";

export interface StageDragHandleItem {
  id: DraggableOverlayTarget;
  label: string;
  /** Current anchor top or center Y in % of stage height (0..100). */
  yPct: number;
  /** Current center X in % of stage width (0..100). */
  centerXPct: number;
  /** Current horizontal offset in % (-28..+28). */
  offsetXPct: number;
  /** Visual box height in % of stage height for easy touch grabbing. */
  heightPct?: number;
  /** Visual box width in % of stage width. */
  widthPct?: number;
  color: string;
}

export interface StageOverlayDragLayerProps {
  active: boolean;
  handles: StageDragHandleItem[];
  carOffsetYPct: number;
  onUpdateLayout: (patch: Partial<VideoOverlayLayoutConfig>) => void;
  onActiveDragChange?: (target: DraggableOverlayTarget | null) => void;
}

/**
 * Interactive Touch & Mouse Drag Layer rendered directly over any 9:16 or 16:9 preview monitor
 * when `✋ Позиции` is toggled ON. Lets the user grab Writings, Prices, Subtitles, or the Car
 * with their finger or mouse and place them anywhere on screen!
 */
export const StageOverlayDragLayer: React.FC<StageOverlayDragLayerProps> = ({
  active,
  handles,
  carOffsetYPct,
  onUpdateLayout,
  onActiveDragChange,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [draggingId, setDraggingId] = useState<DraggableOverlayTarget | null>(null);
  const dragStateRef = useRef<{
    id: DraggableOverlayTarget;
    pointerId: number;
    startClientX: number;
    startClientY: number;
    startYPct: number;
    startOffsetXPct: number;
    startCarOffsetYPct: number;
  } | null>(null);

  const handlePointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>, item: StageDragHandleItem) => {
      e.stopPropagation();
      e.preventDefault();
      e.currentTarget.setPointerCapture(e.pointerId);
      dragStateRef.current = {
        id: item.id,
        pointerId: e.pointerId,
        startClientX: e.clientX,
        startClientY: e.clientY,
        startYPct: item.yPct,
        startOffsetXPct: item.offsetXPct,
        startCarOffsetYPct: carOffsetYPct,
      };
      setDraggingId(item.id);
      onActiveDragChange?.(item.id);
    },
    [carOffsetYPct, onActiveDragChange],
  );

  const handlePointerMove = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      const st = dragStateRef.current;
      const box = containerRef.current;
      if (!st || !box || e.pointerId !== st.pointerId) return;
      e.stopPropagation();
      e.preventDefault();

      const rect = box.getBoundingClientRect();
      if (rect.width < 20 || rect.height < 20) return;

      const dXPct = ((e.clientX - st.startClientX) / rect.width) * 100;
      const dYPct = ((e.clientY - st.startClientY) / rect.height) * 100;

      if (st.id === "car") {
        const nextCarY = Math.round(Math.max(-26, Math.min(26, st.startCarOffsetYPct + dYPct)) * 10) / 10;
        onUpdateLayout({ carOffsetYPct: nextCarY });
        return;
      }

      const nextY = Math.round(Math.max(4, Math.min(90, st.startYPct + dYPct)) * 10) / 10;
      const nextX = Math.round(Math.max(-28, Math.min(28, st.startOffsetXPct + dXPct)) * 10) / 10;
      const inferredZone: OverlayVerticalPlacement = nextY < 48 ? "above" : "below";

      if (st.id === "title") {
        onUpdateLayout({
          titlePlacement: inferredZone,
          titleYPct: nextY,
          titleOffsetXPct: nextX,
        });
      } else if (st.id === "price") {
        onUpdateLayout({
          pricePlacement: inferredZone,
          priceYPct: nextY,
          priceOffsetXPct: nextX,
        });
      } else if (st.id === "subtitle") {
        onUpdateLayout({
          subtitlePlacement: inferredZone,
          subtitleYPct: nextY,
          subtitleOffsetXPct: nextX,
        });
      }
    },
    [onUpdateLayout],
  );

  const handlePointerUp = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      const st = dragStateRef.current;
      if (!st || e.pointerId !== st.pointerId) return;
      e.stopPropagation();
      try {
        e.currentTarget.releasePointerCapture(e.pointerId);
      } catch {}
      dragStateRef.current = null;
      setDraggingId(null);
      onActiveDragChange?.(null);
    },
    [onActiveDragChange],
  );

  if (!active) return null;

  return (
    <div
      ref={containerRef}
      className="ov-stage-drag-layer"
      onClick={(e) => e.stopPropagation()}
    >
      <div className="ov-stage-drag-banner">
        ✋ Хвани и плъзни елементите с пръст или мишка
      </div>
      {handles.map((item) => {
        const isDragging = draggingId === item.id;
        const wPct = item.widthPct ?? (item.id === "car" ? 44 : 66);
        const hPct = item.heightPct ?? (item.id === "car" ? 10 : 8);
        const leftPct = Math.max(2, Math.min(98 - wPct, item.centerXPct - wPct / 2));
        const topPct = Math.max(2, Math.min(96 - hPct, item.yPct));
        return (
          <div
            key={item.id}
            className={`ov-stage-drag-handle ${isDragging ? "is-dragging" : ""}`}
            style={{
              left: `${leftPct.toFixed(1)}%`,
              top: `${topPct.toFixed(1)}%`,
              width: `${wPct.toFixed(1)}%`,
              minHeight: `${hPct.toFixed(1)}%`,
              borderColor: item.color,
            }}
            onPointerDown={(e) => handlePointerDown(e, item)}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerCancel={handlePointerUp}
          >
            <span className="ov-stage-drag-pill" style={{ background: item.color }}>
              <Move size={10} /> {item.label}
            </span>
          </div>
        );
      })}
    </div>
  );
};
