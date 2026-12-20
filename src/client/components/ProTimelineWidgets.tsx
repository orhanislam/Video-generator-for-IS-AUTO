import React, { useEffect, useRef } from "react";
import { Eye, EyeOff, Lock, Sparkles, Unlock, Volume2, VolumeX } from "lucide-react";
import {
  computeTimelineMinimapWindow,
  type TimelineLoopRange,
  type TimelineMarker,
} from "../../shared/pro-timeline-utils";

export interface ProTimelineTrackDef {
  id: string;
  badge: string; // e.g. "V1", "T", "A1", "A2", "FX"
  label: string;
  kind: "video" | "subtitle" | "audio" | "engine" | "callout";
  heightPx: number;
  muted?: boolean;
  locked?: boolean;
  onToggleMute?: () => void;
  onToggleLock?: () => void;
}

export interface ProMinimapSegment {
  startSec: number;
  endSec: number;
  color: string;
  selected?: boolean;
}

export const ProTrackHeaderRail: React.FC<{
  tracks: ProTimelineTrackDef[];
  rulerHeightPx?: number;
}> = React.memo(({ tracks, rulerHeightPx = 28 }) => {
  if (tracks.length === 0) return null;
  return (
    <div className="cc-pro-track-rail" aria-label="Пътечки на таймлайна">
      <div className="cc-pro-rail-corner" style={{ height: rulerHeightPx }}>
        <span>TRACK</span>
      </div>
      <div className="cc-pro-rail-list">
        {tracks.map((tr) => {
          const isAudio = tr.kind === "audio" || tr.kind === "engine";
          return (
            <div
              key={tr.id}
              className={[
                "cc-pro-track-hdr",
                `kind-${tr.kind}`,
                tr.muted ? "is-muted" : "",
                tr.locked ? "is-locked" : "",
              ]
                .filter(Boolean)
                .join(" ")}
              style={{ height: tr.heightPx }}
              title={`${tr.badge} • ${tr.label}`}
            >
              <div className="cc-pro-track-hdr-main">
                <span className={`cc-pro-track-badge kind-${tr.kind}`}>{tr.badge}</span>
                <span className="cc-pro-track-name">{tr.label}</span>
              </div>
              {(tr.onToggleMute || tr.onToggleLock) && (
                <div className="cc-pro-track-hdr-actions">
                  {tr.onToggleMute && (
                    <button
                      type="button"
                      className={`cc-pro-rail-btn ${tr.muted ? "is-active-warn" : ""}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        tr.onToggleMute?.();
                      }}
                      title={
                        isAudio
                          ? tr.muted
                            ? `Включи звука (${tr.label})`
                            : `Заглуши (${tr.label})`
                          : tr.muted
                            ? `Покажи (${tr.label})`
                            : `Скрий (${tr.label})`
                      }
                      aria-label={tr.muted ? `Активирай ${tr.label}` : `Скрий ${tr.label}`}
                    >
                      {isAudio ? (
                        tr.muted ? (
                          <VolumeX size={11} />
                        ) : (
                          <Volume2 size={11} />
                        )
                      ) : tr.muted ? (
                        <EyeOff size={11} />
                      ) : (
                        <Eye size={11} />
                      )}
                    </button>
                  )}
                  {tr.onToggleLock && (
                    <button
                      type="button"
                      className={`cc-pro-rail-btn ${tr.locked ? "is-active-lock" : ""}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        tr.onToggleLock?.();
                      }}
                      title={
                        tr.locked
                          ? `Отключи пътечка ${tr.label}`
                          : `Заключи пътечка ${tr.label} срещу случайно местене`
                      }
                      aria-label={tr.locked ? `Отключи ${tr.label}` : `Заключи ${tr.label}`}
                    >
                      {tr.locked ? <Lock size={10} /> : <Unlock size={10} />}
                    </button>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
});

export interface ProWaveformCanvasProps {
  peaks: number[];
  durationSec: number;
  widthPx: number;
  heightPx?: number;
  accent?: "emerald" | "amber" | "cyan" | "violet";
  silenceRanges?: Array<{ startSec: number; endSec: number }>;
  isEstimated?: boolean;
  muted?: boolean;
}

const WAVE_PALETTES: Record<
  NonNullable<ProWaveformCanvasProps["accent"]>,
  { top: string; mid: string; baseline: string }
> = {
  emerald: { top: "#6ee7b7", mid: "#10b981", baseline: "rgba(52, 211, 153, 0.3)" },
  amber: { top: "#fde68a", mid: "#f59e0b", baseline: "rgba(251, 191, 36, 0.3)" },
  cyan: { top: "#7dd3fc", mid: "#0ea5e9", baseline: "rgba(56, 189, 248, 0.3)" },
  violet: { top: "#d8b4fe", mid: "#a855f7", baseline: "rgba(192, 132, 252, 0.3)" },
};

export const ProWaveformCanvas: React.FC<ProWaveformCanvasProps> = React.memo(
  ({
    peaks,
    durationSec,
    widthPx,
    heightPx = 30,
    accent = "emerald",
    silenceRanges = [],
    isEstimated = false,
    muted = false,
  }) => {
    const canvasRef = useRef<HTMLCanvasElement | null>(null);

    useEffect(() => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const w = Math.max(48, Math.min(8192, Math.round(widthPx)));
      const h = Math.max(18, Math.round(heightPx));
      if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
        canvas.width = Math.round(w * dpr);
        canvas.height = Math.round(h * dpr);
      }
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);

      const palette = WAVE_PALETTES[accent];

      // Draw silence zones shading
      if (silenceRanges.length > 0 && durationSec > 0.1) {
        ctx.fillStyle = "rgba(239, 68, 68, 0.22)";
        for (const sr of silenceRanges) {
          const x1 = (sr.startSec / Math.max(0.5, durationSec)) * w;
          const x2 = (sr.endSec / Math.max(0.5, durationSec)) * w;
          ctx.fillRect(x1, 0, Math.max(2, x2 - x1), h);
        }
      }

      // Subtle center baseline
      ctx.fillStyle = palette.baseline;
      ctx.fillRect(0, h / 2 - 0.5, w, 1);

      if (peaks.length === 0) return;

      const barCount = Math.max(24, Math.min(peaks.length, Math.floor(w / 2.6)));
      const step = w / barCount;
      const barW = Math.max(1.2, step - 0.9);
      const midY = h / 2;

      const grad = ctx.createLinearGradient(0, 2, 0, h - 2);
      grad.addColorStop(0, palette.top);
      grad.addColorStop(0.5, palette.mid);
      grad.addColorStop(1, palette.top);
      ctx.fillStyle = muted ? "rgba(148, 163, 184, 0.35)" : grad;
      ctx.globalAlpha = isEstimated ? 0.58 : muted ? 0.45 : 0.94;

      for (let i = 0; i < barCount; i++) {
        const idx = Math.min(peaks.length - 1, Math.floor((i / barCount) * peaks.length));
        const amp = Math.max(0.05, Math.min(1, peaks[idx] || 0));
        const barH = Math.max(2, amp * (h - 6));
        const x = i * step;
        ctx.fillRect(x, midY - barH / 2, barW, barH);
      }
      ctx.globalAlpha = 1;
    }, [peaks, durationSec, widthPx, heightPx, accent, silenceRanges, isEstimated, muted]);

    return (
      <canvas
        ref={canvasRef}
        style={{
          width: widthPx,
          height: heightPx,
          display: "block",
          pointerEvents: "none",
        }}
      />
    );
  },
);

export const ProTimelineMinimap: React.FC<{
  durationSec: number;
  currentTimeSec: number;
  viewportWidthPx: number;
  pxPerSec: number;
  segments: ProMinimapSegment[];
  markers?: TimelineMarker[];
  loopRange?: TimelineLoopRange | null;
  onSeek: (sec: number) => void;
}> = React.memo(
  ({
    durationSec,
    currentTimeSec,
    viewportWidthPx,
    pxPerSec,
    segments,
    markers = [],
    loopRange = null,
    onSeek,
  }) => {
    const barRef = useRef<HTMLDivElement | null>(null);
    const safeDur = Math.max(0.5, durationSec);
    const win = computeTimelineMinimapWindow(safeDur, currentTimeSec, viewportWidthPx, pxPerSec);

    const seekFromClientX = (clientX: number) => {
      const el = barRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      if (rect.width <= 4) return;
      const frac = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
      onSeek(Number((frac * safeDur).toFixed(3)));
    };

    const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
      e.preventDefault();
      e.stopPropagation();
      seekFromClientX(e.clientX);

      const onMove = (ev: PointerEvent) => seekFromClientX(ev.clientX);
      const cleanup = () => {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", cleanup);
        window.removeEventListener("pointercancel", cleanup);
      };
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", cleanup);
      window.addEventListener("pointercancel", cleanup);
    };

    return (
      <div
        ref={barRef}
        className="cc-pro-minimap"
        onPointerDown={handlePointerDown}
        title="Обща карта на проекта — кликни или плъзни за бърза навигация"
        role="slider"
        aria-label="Навигационна карта на таймлайна"
        aria-valuemin={0}
        aria-valuemax={Number(safeDur.toFixed(1))}
        aria-valuenow={Number(currentTimeSec.toFixed(1))}
      >
        <div className="cc-pro-minimap-segs">
          {segments.map((seg, idx) => {
            const leftPct = Math.max(0, Math.min(100, (seg.startSec / safeDur) * 100));
            const widthPct = Math.max(
              0.8,
              Math.min(100 - leftPct, ((seg.endSec - seg.startSec) / safeDur) * 100),
            );
            return (
              <span
                key={idx}
                className={`cc-pro-minimap-seg ${seg.selected ? "is-selected" : ""}`}
                style={{
                  left: `${leftPct}%`,
                  width: `${widthPct}%`,
                  background: seg.color,
                }}
              />
            );
          })}
        </div>

        {loopRange && loopRange.outSec > loopRange.inSec && (
          <div
            className={`cc-pro-minimap-loop ${loopRange.enabled ? "is-enabled" : ""}`}
            style={{
              left: `${(loopRange.inSec / safeDur) * 100}%`,
              width: `${((loopRange.outSec - loopRange.inSec) / safeDur) * 100}%`,
            }}
          />
        )}

        {markers.map((m) => (
          <span
            key={m.id}
            className="cc-pro-minimap-marker"
            style={{
              left: `${Math.max(0, Math.min(100, (m.sec / safeDur) * 100))}%`,
              background: m.color,
            }}
          />
        ))}

        <div
          className="cc-pro-minimap-viewport"
          style={{ left: `${win.leftPct}%`, width: `${win.widthPct}%` }}
        />
        <div
          className="cc-pro-minimap-playhead"
          style={{ left: `${win.playheadPct}%` }}
        />
      </div>
    );
  },
);

export const ProFilmstripLayer: React.FC<{
  frames: Array<{ tSec: number; dataUrl: string }>;
  fallbackThumb?: string;
  srcStart?: number;
  srcEnd?: number;
  widthPx: number;
  alt?: string;
}> = React.memo(({ frames, fallbackThumb, srcStart = 0, srcEnd = 0, widthPx, alt = "" }) => {
  // Choose up to 10 evenly spaced frames from the active trimmed window to keep DOM ultra-light
  const desiredCount = Math.max(1, Math.min(10, Math.ceil(widthPx / 52)));
  const selectedUrls: string[] = [];

  if (frames && frames.length > 0) {
    const inWindow =
      srcEnd > srcStart + 0.05
        ? frames.filter((f) => f.tSec >= srcStart - 0.35 && f.tSec <= srcEnd + 0.35)
        : frames;
    const pool = inWindow.length > 0 ? inWindow : frames;
    for (let i = 0; i < desiredCount; i++) {
      const idx =
        desiredCount === 1
          ? Math.floor(pool.length / 2)
          : Math.min(pool.length - 1, Math.round((i / (desiredCount - 1)) * (pool.length - 1)));
      const url = pool[idx]?.dataUrl;
      if (url) selectedUrls.push(url);
    }
  }

  if (selectedUrls.length === 0 && fallbackThumb) {
    return <img src={fallbackThumb} alt={alt} className="cc-clip-bg" draggable={false} />;
  }
  if (selectedUrls.length === 0) return null;

  return (
    <div className="cc-pro-filmstrip" aria-hidden="true">
      {selectedUrls.map((url, idx) => (
        <img
          key={idx}
          src={url}
          alt=""
          className="cc-pro-filmstrip-frame"
          draggable={false}
        />
      ))}
    </div>
  );
});

export const ProTransitionDiamond: React.FC<{
  leftPx: number;
  label?: string;
  active?: boolean;
  onClick?: () => void;
}> = React.memo(({ leftPx, label = "Преход", active = false, onClick }) => (
  <button
    type="button"
    data-capcut-interactive="true"
    className={`cc-pro-trans-diamond ${active ? "is-active" : ""}`}
    style={{ left: leftPx }}
    onClick={(e) => {
      e.stopPropagation();
      onClick?.();
    }}
    title={`Преход: ${label} — кликни за смяна`}
    aria-label={`Преход: ${label}`}
  >
    <Sparkles size={9} />
  </button>
));
