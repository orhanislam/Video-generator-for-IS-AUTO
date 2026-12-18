import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Activity, Compass, Loader2, Pause, Play, Sparkles, Sliders, Video } from "lucide-react";
import {
  VIDEO_STABILIZATION_SPECS,
  type ProEditConfig,
  type VideoStabilizationMode,
} from "../../shared/cinema-pro-fx";
import {
  sampleStabilizedFrameTransform,
  type ClipStabilizationTrajectory,
} from "../../shared/pro-stabilizer";
import type { LoadedDirectorClip } from "../clip-analyzer";
import {
  analyzeAndSolveClipStabilizationInBrowser,
  findBestCachedRawMotionForClip,
  solveSegmentStabilizationFromRaw,
  type CachedRawSegmentMotion,
} from "../video-stabilizer-client";

const STAB_MODES: ReadonlyArray<VideoStabilizationMode> = [
  "off",
  "smooth",
  "gimbal",
  "cinema_pro",
  "tripod_lock",
];

export interface SuperProStabilizerPanelProps {
  proEdit: ProEditConfig;
  onChangeProEdit: (updater: (prev: ProEditConfig) => ProEditConfig) => void;
  activeClip: LoadedDirectorClip | null;
  disabled?: boolean;
  serverHasVidstab?: boolean;
}

function buildSparklinePath(
  values: ReadonlyArray<number>,
  width: number,
  height: number,
  minV: number,
  maxV: number,
): string {
  if (values.length < 2) return "";
  const span = Math.max(1e-5, maxV - minV);
  const padY = 4;
  const usableH = Math.max(4, height - padY * 2);
  return values
    .map((v, idx) => {
      const x = (idx / (values.length - 1)) * width;
      const norm = (v - minV) / span;
      const y = height - padY - norm * usableH;
      return `${idx === 0 ? "M" : "L"}${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(" ");
}

/**
 * Interactive Super Pro 4-DOF Stabilizer control panel with:
 * - 5 Pro modes (Off / Smooth / DJI Gimbal / Super Pro Lock / Tripod Lock)
 * - Fine sliders (Strength, Max Crop Headroom) + Horizon Lock / Dynamic Zoom / Anti-Jello toggles
 * - Instant re-solving (< 1ms) once a clip's raw motion is analyzed
 * - Dual-curve Raw vs Stabilized SVG trajectory sparkline & Before/After live comparison player
 */
export const SuperProStabilizerPanel: React.FC<SuperProStabilizerPanelProps> = ({
  proEdit,
  onChangeProEdit,
  activeClip,
  disabled = false,
  serverHasVidstab = true,
}) => {
  const [analyzing, setAnalyzing] = useState(false);
  const [analyzePct, setAnalyzePct] = useState(0);
  const [analyzeErr, setAnalyzeErr] = useState("");
  const [rawMotion, setRawMotion] = useState<CachedRawSegmentMotion | null>(null);
  const [compareOpen, setCompareOpen] = useState(false);
  const [comparePlaying, setComparePlaying] = useState(false);
  const [compareShowStab, setCompareShowStab] = useState(true);

  const abortRef = useRef<AbortController | null>(null);
  const compareVideoRef = useRef<HTMLVideoElement | null>(null);
  const compareUrlRef = useRef<string | null>(null);
  const compareRafRef = useRef<number | null>(null);

  const clipStartSec = activeClip ? Math.max(0, activeClip.trimStartSec || 0) : 0;
  const clipEndSec = activeClip
    ? Math.min(
        activeClip.duration || 3,
        Math.max(clipStartSec + 0.5, activeClip.trimEndSec || activeClip.duration || 3),
      )
    : 0;

  // Automatically hydrate raw motion if this clip was already analyzed (and cancel stale analysis on clip switch)
  useEffect(() => {
    try {
      abortRef.current?.abort();
    } catch {}
    abortRef.current = null;
    setAnalyzing(false);
    setAnalyzeErr("");
    if (!activeClip) {
      setRawMotion(null);
      setCompareOpen(false);
      return;
    }
    const cached = findBestCachedRawMotionForClip(activeClip, clipStartSec, clipEndSec);
    setRawMotion(cached);
  }, [activeClip, clipStartSec, clipEndSec]);

  useEffect(() => {
    return () => {
      try {
        abortRef.current?.abort();
      } catch {}
      if (compareRafRef.current != null) cancelAnimationFrame(compareRafRef.current);
      if (compareUrlRef.current) {
        try {
          URL.revokeObjectURL(compareUrlRef.current);
        } catch {}
        compareUrlRef.current = null;
      }
    };
  }, []);

  // Re-solve trajectory instantaneously (< 0.5ms!) whenever user changes mode or drags any Pro slider!
  const solvedTrajectory: ClipStabilizationTrajectory | null = useMemo(() => {
    if (!rawMotion || proEdit.stabilizationMode === "off") return null;
    return solveSegmentStabilizationFromRaw(rawMotion, proEdit, {
      hasHumanSpeech: Boolean(activeClip?.hasHumanSpeech),
    });
  }, [rawMotion, proEdit, activeClip?.hasHumanSpeech]);

  // Smooth CSS `<video>` preview trajectory solved directly for the 9:16 CSS box (`availXFactor = 1.0`)
  // so 16:9 landscape clips NEVER suffer per-frame zoom pumping in Before/After preview!
  const cssPreviewTrajectory: ClipStabilizationTrajectory | null = useMemo(() => {
    if (!rawMotion || proEdit.stabilizationMode === "off") return null;
    return solveSegmentStabilizationFromRaw(rawMotion, proEdit, {
      hasHumanSpeech: Boolean(activeClip?.hasHumanSpeech),
      availXFactor: 1.0,
    });
  }, [rawMotion, proEdit, activeClip?.hasHumanSpeech]);

  const handleAnalyzeActiveClip = useCallback(async () => {
    if (!activeClip || analyzing || disabled) return;
    setAnalyzing(true);
    setAnalyzePct(5);
    setAnalyzeErr("");
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    try {
      const res = await analyzeAndSolveClipStabilizationInBrowser({
        clip: activeClip,
        startSec: clipStartSec,
        endSec: Math.min(clipEndSec, clipStartSec + 6.0),
        proEdit,
        hasHumanSpeech: activeClip.hasHumanSpeech,
        abortSignal: ctrl.signal,
        onProgress: (frac) => {
          if (!ctrl.signal.aborted) {
            setAnalyzePct(Math.max(8, Math.round(frac * 100)));
          }
        },
      });
      if (!ctrl.signal.aborted) {
        if (res) {
          setRawMotion(res.raw);
        } else {
          setAnalyzeErr("Неуспешен анализ на кадрите за този клип.");
        }
      }
    } catch (err: any) {
      if (!ctrl.signal.aborted && err?.message !== "RENDER_ABORTED") {
        setAnalyzeErr("Грешка при оптичен анализ на треперенето.");
      }
    } finally {
      if (abortRef.current === ctrl) {
        abortRef.current = null;
        setAnalyzing(false);
      }
    }
  }, [activeClip, analyzing, clipEndSec, clipStartSec, disabled, proEdit]);

  // Setup & animate Before/After live comparison video
  useEffect(() => {
    if (!compareOpen || !activeClip?.file) {
      setComparePlaying(false);
      if (compareRafRef.current != null) {
        cancelAnimationFrame(compareRafRef.current);
        compareRafRef.current = null;
      }
      if (compareUrlRef.current) {
        try {
          URL.revokeObjectURL(compareUrlRef.current);
        } catch {}
        compareUrlRef.current = null;
      }
      return;
    }

    let cancelled = false;
    const url = URL.createObjectURL(activeClip.file);
    compareUrlRef.current = url;
    const v = compareVideoRef.current;
    let metaApplied = false;
    const onMeta = () => {
      if (cancelled || metaApplied || !v) return;
      metaApplied = true;
      try {
        v.currentTime = clipStartSec;
      } catch {}
      void v.play().then(
        () => {
          if (!cancelled) setComparePlaying(true);
        },
        () => {
          if (!cancelled) setComparePlaying(false);
        },
      );
    };
    if (v) {
      v.addEventListener("loadedmetadata", onMeta);
      v.src = url;
      v.load();
      if (v.readyState >= 1) onMeta();
    }

    return () => {
      cancelled = true;
      if (v) {
        v.removeEventListener("loadedmetadata", onMeta);
        try {
          v.pause();
          v.removeAttribute("src");
          v.load();
        } catch {}
      }
      if (compareUrlRef.current === url) {
        try {
          URL.revokeObjectURL(url);
        } catch {}
        compareUrlRef.current = null;
      }
    };
  }, [compareOpen, activeClip?.clipId, activeClip?.file, clipStartSec, compareShowStab]);

  useEffect(() => {
    if (!compareOpen) return;
    const v = compareVideoRef.current;
    if (!v) return;
    let active = true;
    const loopEnd = rawMotion?.endSec ?? Math.min(clipEndSec, clipStartSec + 6.0);

    const applyAt = (mediaT: number) => {
      if (mediaT >= loopEnd - 0.04 || mediaT < clipStartSec - 0.05) {
        try {
          v.currentTime = clipStartSec;
        } catch {}
      }
      if (compareShowStab && cssPreviewTrajectory) {
        const sample = sampleStabilizedFrameTransform(cssPreviewTrajectory, mediaT);
        const cssZoom = sample.zoom * 1.005;
        const deg = (sample.angleRad * 180) / Math.PI;
        v.style.transform = `scale(${cssZoom.toFixed(4)}) rotate(${deg.toFixed(3)}deg) translate3d(${(sample.txNorm * 100).toFixed(3)}%, ${(sample.tyNorm * 100).toFixed(3)}%, 0)`;
      } else {
        v.style.transform = "none";
      }
    };

    const anyV = v as HTMLVideoElement & {
      requestVideoFrameCallback?: (cb: (now: number, meta: { mediaTime: number }) => void) => number;
      cancelVideoFrameCallback?: (id: number) => void;
    };
    let rvfcId = 0;
    const armRvfc = () => {
      if (!active || typeof anyV.requestVideoFrameCallback !== "function") return;
      if (rvfcId) {
        try {
          anyV.cancelVideoFrameCallback?.(rvfcId);
        } catch {}
        rvfcId = 0;
      }
      const onFrame = (_now: number, meta: { mediaTime: number }) => {
        if (!active) return;
        applyAt(meta.mediaTime);
        rvfcId = anyV.requestVideoFrameCallback!(onFrame);
      };
      rvfcId = anyV.requestVideoFrameCallback(onFrame);
    };

    const onVideoReady = () => {
      if (!active) return;
      if (v.readyState >= 2) applyAt(v.currentTime);
      armRvfc();
    };

    if (typeof anyV.requestVideoFrameCallback === "function") {
      armRvfc();
      v.addEventListener("loadeddata", onVideoReady);
      v.addEventListener("seeked", onVideoReady);
      if (v.readyState >= 2) applyAt(v.currentTime);
    } else {
      const tick = () => {
        if (!active) return;
        if (v.readyState >= 2) applyAt(v.currentTime);
        compareRafRef.current = requestAnimationFrame(tick);
      };
      compareRafRef.current = requestAnimationFrame(tick);
    }

    return () => {
      active = false;
      v.removeEventListener("loadeddata", onVideoReady);
      v.removeEventListener("seeked", onVideoReady);
      if (rvfcId) {
        try {
          anyV.cancelVideoFrameCallback?.(rvfcId);
        } catch {}
      }
      if (compareRafRef.current != null) {
        cancelAnimationFrame(compareRafRef.current);
        compareRafRef.current = null;
      }
    };
  }, [compareOpen, compareShowStab, cssPreviewTrajectory, clipStartSec, clipEndSec, rawMotion?.endSec]);

  const activeSpec = VIDEO_STABILIZATION_SPECS[proEdit.stabilizationMode];

  const sparklinePaths = useMemo(() => {
    const t = solvedTrajectory?.telemetry;
    if (!t || t.sparklineRawY.length < 2) return null;
    const allVals = [...t.sparklineRawY, ...t.sparklineSmoothY];
    const minV = Math.min(...allVals);
    const maxV = Math.max(...allVals);
    const pad = Math.max(0.002, (maxV - minV) * 0.14);
    return {
      raw: buildSparklinePath(t.sparklineRawY, 220, 44, minV - pad, maxV + pad),
      smooth: buildSparklinePath(t.sparklineSmoothY, 220, 44, minV - pad, maxV + pad),
    };
  }, [solvedTrajectory]);

  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        gap: 9,
        padding: "10px 11px",
        borderRadius: 11,
        background: "linear-gradient(135deg, rgba(16, 185, 129, 0.08), rgba(15, 23, 42, 0.55))",
        border: "1px solid rgba(16, 185, 129, 0.28)",
      }}
    >
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8,
          flexWrap: "wrap",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12, fontWeight: 700, color: "#6ee7b7" }}>
          <Compass size={14} />
          <span>Super Pro 4-DOF Стабилизатор (Сървър + Облак + iPhone)</span>
        </div>
        <span
          style={{
            fontSize: 10.5,
            padding: "2px 7px",
            borderRadius: 999,
            background: proEdit.stabilizationMode === "off"
              ? "rgba(148, 163, 184, 0.16)"
              : "rgba(16, 185, 129, 0.18)",
            color: proEdit.stabilizationMode === "off" ? "#94a3b8" : "#6ee7b7",
            fontWeight: 700,
          }}
        >
          {proEdit.stabilizationMode === "off"
            ? "Изключен"
            : serverHasVidstab
              ? "2-Pass VidStab Pro + 4-DOF Optical Flow"
              : "4-DOF Optical Flow + Deshake"}
        </span>
      </div>

      {/* 5 Stabilization Modes */}
      <div style={{ display: "flex", flexWrap: "wrap", gap: 5 }}>
        {STAB_MODES.map((modeId) => {
          const spec = VIDEO_STABILIZATION_SPECS[modeId];
          const active = proEdit.stabilizationMode === modeId;
          return (
            <button
              key={modeId}
              type="button"
              id={`btn-stab-mode-${modeId}`}
              disabled={disabled}
              title={spec.descBg}
              className={`btn btn-sm ${active ? "btn-primary" : "btn-ghost"}`}
              style={{
                fontSize: 11.5,
                padding: "5px 9px",
                borderColor:
                  active && modeId === "cinema_pro"
                    ? "rgba(16, 185, 129, 0.75)"
                    : undefined,
              }}
              onClick={() =>
                onChangeProEdit((prev) => ({
                  ...prev,
                  stabilizationMode: modeId,
                  ...(modeId !== "off"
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
        })}
      </div>

      <div style={{ fontSize: 11, color: "var(--text-muted)", lineHeight: 1.4 }}>
        {activeSpec.descBg}
      </div>

      {/* Pro Fine-Tuning Controls (Visible whenever stabilizer is active) */}
      {proEdit.stabilizationMode !== "off" && (
        <>
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fit, minmax(175px, 1fr))",
              gap: 10,
              paddingTop: 4,
            }}
          >
            <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 11.5 }}>
              <div style={{ display: "flex", justifyContent: "space-between", color: "#e2e8f0" }}>
                <span style={{ display: "flex", alignItems: "center", gap: 4 }}>
                  <Sliders size={11} /> Сила на изглаждане
                </span>
                <strong style={{ color: "#6ee7b7" }}>
                  {Math.round(proEdit.stabilizationStrength * 100)}%
                </strong>
              </div>
              <input
                type="range"
                min={25}
                max={100}
                step={5}
                disabled={disabled}
                value={Math.round(proEdit.stabilizationStrength * 100)}
                onChange={(e) => {
                  const val = Number(e.target.value) / 100;
                  onChangeProEdit((prev) => ({
                    ...prev,
                    stabilizationStrength: Math.max(0.25, Math.min(1.0, val)),
                  }));
                }}
                style={{ accentColor: "#10b981", width: "100%" }}
              />
            </label>

            <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 11.5 }}>
              <div style={{ display: "flex", justifyContent: "space-between", color: "#e2e8f0" }}>
                <span>Макс. кроп (0% черни ръбове)</span>
                <strong style={{ color: "#93c5fd" }}>{proEdit.stabilizationMaxCropPct}%</strong>
              </div>
              <input
                type="range"
                min={4}
                max={18}
                step={1}
                disabled={disabled}
                value={proEdit.stabilizationMaxCropPct}
                onChange={(e) => {
                  const val = Number(e.target.value);
                  onChangeProEdit((prev) => ({
                    ...prev,
                    stabilizationMaxCropPct: Math.max(4, Math.min(18, val)),
                  }));
                }}
                style={{ accentColor: "#38bdf8", width: "100%" }}
              />
            </label>
          </div>

          <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
            <label className="toggle-pill" style={{ fontSize: 11.5, padding: "4px 9px" }}>
              <input
                type="checkbox"
                disabled={disabled}
                checked={proEdit.stabilizationHorizonLock}
                onChange={(e) =>
                  onChangeProEdit((prev) => ({
                    ...prev,
                    stabilizationHorizonLock: e.target.checked,
                  }))
                }
              />
              <span>🧭 Horizon Lock (Нивелиран хоризонт / Roll)</span>
            </label>

            <label className="toggle-pill" style={{ fontSize: 11.5, padding: "4px 9px" }}>
              <input
                type="checkbox"
                disabled={disabled}
                checked={proEdit.stabilizationAdaptiveZoom}
                onChange={(e) =>
                  onChangeProEdit((prev) => ({
                    ...prev,
                    stabilizationAdaptiveZoom: e.target.checked,
                  }))
                }
              />
              <span>🔍 Адаптивен Dynamic Auto-Zoom</span>
            </label>

            <label className="toggle-pill" style={{ fontSize: 11.5, padding: "4px 9px" }}>
              <input
                type="checkbox"
                disabled={disabled}
                checked={proEdit.stabilizationRollingShutter}
                onChange={(e) =>
                  onChangeProEdit((prev) => ({
                    ...prev,
                    stabilizationRollingShutter: e.target.checked,
                  }))
                }
              />
              <span>⚡ Anti-Jello + Острота след warp</span>
            </label>
          </div>

          {/* Live Optical Analysis + Telemetry + Before/After Comparison */}
          {activeClip && (
            <div
              style={{
                display: "flex",
                flexDirection: "column",
                gap: 8,
                paddingTop: 6,
                borderTop: "1px solid rgba(255, 255, 255, 0.08)",
              }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                <button
                  type="button"
                  id="btn-analyze-active-stabilizer"
                  className="btn btn-secondary btn-sm"
                  style={{ fontSize: 11.5 }}
                  disabled={disabled || analyzing}
                  onClick={() => void handleAnalyzeActiveClip()}
                >
                  {analyzing ? (
                    <>
                      <Loader2 size={13} className="spin" /> Анализирам {analyzePct}%...
                    </>
                  ) : (
                    <>
                      <Activity size={13} />{" "}
                      {solvedTrajectory
                        ? "Обнови анализа на клипа"
                        : `Анализирай & Тествай клип #${activeClip.clipIndex + 1}`}
                    </>
                  )}
                </button>

                {solvedTrajectory && (
                  <button
                    type="button"
                    id="btn-toggle-stabilizer-compare"
                    className={`btn btn-sm ${compareOpen ? "btn-primary" : "btn-ghost"}`}
                    style={{ fontSize: 11.5 }}
                    onClick={() => setCompareOpen((v) => !v)}
                  >
                    <Video size={13} />{" "}
                    {compareOpen ? "Скрий Преди / След" : "▶ Сравни Преди / След на живо"}
                  </button>
                )}
              </div>

              {analyzeErr && (
                <div style={{ fontSize: 11, color: "#fca5a5" }}>{analyzeErr}</div>
              )}

              {solvedTrajectory && (
                <div
                  style={{
                    display: "flex",
                    flexDirection: "column",
                    gap: 6,
                    padding: "8px 10px",
                    borderRadius: 9,
                    background: "rgba(2, 6, 23, 0.55)",
                    border: "1px solid rgba(255, 255, 255, 0.09)",
                  }}
                >
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 8, fontSize: 11.5 }}>
                    <span style={{ color: "#6ee7b7", fontWeight: 700 }}>
                      <Sparkles size={11} style={{ display: "inline", marginRight: 3 }} />
                      Обиране: -{solvedTrajectory.telemetry.shakeReductionPct}% треперене
                    </span>
                    <span style={{ color: "#93c5fd" }}>
                      Хоризонт: ±{solvedTrajectory.telemetry.maxRollCorrectionDeg}°
                    </span>
                    <span style={{ color: "#cbd5e1" }}>
                      Кроп: средно {solvedTrajectory.telemetry.avgCropPct}% (макс{" "}
                      {solvedTrajectory.telemetry.maxCropUsedPct}%)
                    </span>
                    {solvedTrajectory.telemetry.walkingBounceSuppressed && (
                      <span
                        style={{
                          fontSize: 10.5,
                          padding: "1px 6px",
                          borderRadius: 999,
                          background: "rgba(16, 185, 129, 0.2)",
                          color: "#a7f3d0",
                        }}
                      >
                        🚶 Гасене на крачки активно
                      </span>
                    )}
                  </div>

                  {sparklinePaths && (
                    <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
                      <svg
                        width={220}
                        height={44}
                        viewBox="0 0 220 44"
                        style={{
                          borderRadius: 6,
                          background: "rgba(15, 23, 42, 0.85)",
                          border: "1px solid rgba(255,255,255,0.08)",
                          flexShrink: 0,
                        }}
                        aria-label="Графика на траекторията на камерата преди и след стабилизация"
                      >
                        <path
                          d={sparklinePaths.raw}
                          fill="none"
                          stroke="#f87171"
                          strokeWidth="1.5"
                          strokeOpacity="0.85"
                        />
                        <path
                          d={sparklinePaths.smooth}
                          fill="none"
                          stroke="#10b981"
                          strokeWidth="2.1"
                        />
                      </svg>
                      <div style={{ fontSize: 10.5, color: "var(--text-muted)", lineHeight: 1.45 }}>
                        <div>
                          <span style={{ color: "#f87171", fontWeight: 700 }}>━━</span> Оригинална камера (треперене)
                        </div>
                        <div>
                          <span style={{ color: "#10b981", fontWeight: 700 }}>━━</span> Super Pro траектория (Minimum-Jerk)
                        </div>
                      </div>
                    </div>
                  )}

                  {compareOpen && (
                    <div
                      style={{
                        display: "flex",
                        flexDirection: "column",
                        alignItems: "center",
                        gap: 6,
                        paddingTop: 6,
                      }}
                    >
                      <div
                        style={{
                          position: "relative",
                          width: 190,
                          aspectRatio: "9 / 16",
                          overflow: "hidden",
                          borderRadius: 12,
                          background: "#020617",
                          border: compareShowStab
                            ? "2px solid rgba(16, 185, 129, 0.85)"
                            : "2px solid rgba(248, 113, 113, 0.75)",
                        }}
                      >
                        <video
                          ref={compareVideoRef}
                          muted
                          playsInline
                          style={{
                            width: "100%",
                            height: "100%",
                            objectFit: "cover",
                            willChange: "transform",
                          }}
                        />
                        <div
                          style={{
                            position: "absolute",
                            top: 8,
                            left: 8,
                            padding: "2px 7px",
                            borderRadius: 999,
                            fontSize: 10,
                            fontWeight: 800,
                            background: compareShowStab
                              ? "rgba(16, 185, 129, 0.9)"
                              : "rgba(239, 68, 68, 0.85)",
                            color: "#fff",
                          }}
                        >
                          {compareShowStab ? "🏆 SUPER PRO СЛЕД" : "ОРИГИНАЛ ПРЕДИ"}
                        </div>
                      </div>

                      <div style={{ display: "flex", gap: 6, flexWrap: "wrap", justifyContent: "center" }}>
                        <button
                          type="button"
                          className={`btn btn-sm ${compareShowStab ? "btn-primary" : "btn-ghost"}`}
                          style={{ fontSize: 11 }}
                          onClick={() => setCompareShowStab(true)}
                        >
                          🏆 След (Super Pro)
                        </button>
                        <button
                          type="button"
                          className={`btn btn-sm ${!compareShowStab ? "btn-primary" : "btn-ghost"}`}
                          style={{ fontSize: 11 }}
                          onClick={() => setCompareShowStab(false)}
                        >
                          Оригинал (Преди)
                        </button>
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          style={{ fontSize: 11 }}
                          onClick={() => {
                            const v = compareVideoRef.current;
                            if (!v) return;
                            if (v.paused) {
                              void v.play().then(() => setComparePlaying(true)).catch(() => {});
                            } else {
                              v.pause();
                              setComparePlaying(false);
                            }
                          }}
                        >
                          {comparePlaying ? <Pause size={12} /> : <Play size={12} />}
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
};
