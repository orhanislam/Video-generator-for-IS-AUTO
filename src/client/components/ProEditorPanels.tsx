import React, { useEffect, useState } from "react";
import {
  AlertTriangle,
  Bookmark,
  Camera,
  CheckCircle2,
  Copy,
  Download,
  Gauge,
  Keyboard,
  Mic,
  RotateCcw,
  Save,
  Sliders,
  Sparkles,
  Trash2,
  Volume2,
  X,
  XCircle,
} from "lucide-react";
import type {
  CarSoundConfig,
  ColorGradeConfig,
  PerClipGradeOverride,
  VoiceMixConfig,
} from "../../shared/clip-director-engine";
import {
  BUILTIN_PRO_STYLE_PRESETS,
  deleteCustomStylePreset,
  loadCustomStylePresets,
  saveCustomStylePreset,
  type PreExportCheckItem,
  type ProBrandStylePreset,
} from "../../shared/pro-editor-presets";
import type { HalalAmbienceMode, HalalAudioLevel } from "../../shared/types";

/**
 * 1. Rule-of-Thirds 3×3 Composition Grid + Center Crosshair Overlay for 9:16 / 16:9 Stage
 */
export const ProCompositionGridOverlay: React.FC = React.memo(() => (
  <div className="cc-pro-grid-overlay" aria-hidden="true">
    <div className="cc-pro-grid-line v1" />
    <div className="cc-pro-grid-line v2" />
    <div className="cc-pro-grid-line h1" />
    <div className="cc-pro-grid-line h2" />
    <div className="cc-pro-grid-cross" />
  </div>
));

/**
 * 2. Interactive Split-Screen Before/After Curtain Divider (Original vs Graded)
 */
export const ProBeforeAfterHandle: React.FC<{
  splitPct: number;
  onChangeSplitPct: (pct: number) => void;
}> = ({ splitPct, onChangeSplitPct }) => {
  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    const parent = e.currentTarget.parentElement;
    if (!parent) return;
    e.stopPropagation();
    e.preventDefault();

    const update = (clientX: number) => {
      const rect = parent.getBoundingClientRect();
      if (rect.width <= 10) return;
      const pct = Math.max(8, Math.min(92, ((clientX - rect.left) / rect.width) * 100));
      onChangeSplitPct(Math.round(pct));
    };
    update(e.clientX);

    const onMove = (ev: PointerEvent) => update(ev.clientX);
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
      className="cc-pro-ba-layer"
      onPointerDown={handlePointerDown}
      title="Плъзни наляво/надясно за сравнение Оригинал ↔ Кино цвят"
    >
      <span className="cc-pro-ba-pill left">Оригинал</span>
      <span className="cc-pro-ba-pill right">Кино цвят</span>
      <div className="cc-pro-ba-divider" style={{ left: `${splitPct}%` }}>
        <div className="cc-pro-ba-knob">↔</div>
      </div>
    </div>
  );
};

/**
 * 3. Pro Color Grading Lab (Global 8-slider Cinema Color + Optional Per-Clip Override)
 */
interface ColorSliderSpec {
  key: keyof PerClipGradeOverride;
  label: string;
  min: number;
  max: number;
  step: number;
  format: (v: number) => string;
}

const COLOR_SLIDERS: ColorSliderSpec[] = [
  { key: "exposureOffset", label: "Експозиция", min: -0.4, max: 0.4, step: 0.02, format: (v) => `${v >= 0 ? "+" : ""}${v.toFixed(2)}` },
  { key: "contrastOffset", label: "Контраст", min: -0.25, max: 0.25, step: 0.01, format: (v) => `${v >= 0 ? "+" : ""}${Math.round(v * 100)}%` },
  { key: "shadowsOffset", label: "Сенки", min: -0.45, max: 0.45, step: 0.02, format: (v) => `${v >= 0 ? "+" : ""}${Math.round(v * 100)}%` },
  { key: "highlightsOffset", label: "Светлини", min: -0.45, max: 0.45, step: 0.02, format: (v) => `${v >= 0 ? "+" : ""}${Math.round(v * 100)}%` },
  { key: "temperatureOffset", label: "Температура", min: -0.45, max: 0.45, step: 0.02, format: (v) => (v > 0.02 ? `+${Math.round(v * 100)} Топло` : v < -0.02 ? `${Math.round(v * 100)} Студено` : "0") },
  { key: "vibranceOffset", label: "Наситеност", min: -0.4, max: 0.4, step: 0.02, format: (v) => `${v >= 0 ? "+" : ""}${Math.round(v * 100)}%` },
  { key: "clarityOffset", label: "Острота", min: -0.25, max: 0.35, step: 0.02, format: (v) => `${v >= 0 ? "+" : ""}${Math.round(v * 100)}%` },
  { key: "vignetteOffset", label: "Винетка", min: -0.2, max: 0.3, step: 0.02, format: (v) => `${v >= 0 ? "+" : ""}${Math.round(v * 100)}%` },
];

export const ProColorGradingLab: React.FC<{
  mode: "global" | "clip";
  colorGrade?: ColorGradeConfig;
  clipOverride?: PerClipGradeOverride;
  clipLabel?: string;
  onChangeGlobal?: (patch: Partial<ColorGradeConfig>) => void;
  onChangeClip?: (next: PerClipGradeOverride | undefined) => void;
  onApplyClipToAll?: () => void;
  compareActive?: boolean;
  onToggleCompare?: () => void;
}> = ({
  mode,
  colorGrade,
  clipOverride,
  clipLabel,
  onChangeGlobal,
  onChangeClip,
  onApplyClipToAll,
  compareActive,
  onToggleCompare,
}) => {
  const getVal = (k: keyof PerClipGradeOverride): number => {
    if (mode === "clip") return Number(clipOverride?.[k] ?? 0);
    return Number((colorGrade as unknown as Record<string, number> | undefined)?.[k] ?? 0);
  };

  const setVal = (k: keyof PerClipGradeOverride, val: number) => {
    if (mode === "clip" && onChangeClip) {
      onChangeClip({ ...(clipOverride || {}), [k]: val });
    } else if (mode === "global" && onChangeGlobal) {
      onChangeGlobal({ [k]: val } as Partial<ColorGradeConfig>);
    }
  };

  const resetAll = () => {
    if (mode === "clip" && onChangeClip) {
      onChangeClip(undefined);
    } else if (mode === "global" && onChangeGlobal) {
      onChangeGlobal({
        intensity: 0.9,
        exposureOffset: 0,
        contrastOffset: 0,
        shadowsOffset: 0,
        highlightsOffset: 0,
        temperatureOffset: 0,
        vibranceOffset: 0,
        clarityOffset: 0,
        vignetteOffset: 0,
      });
    }
  };

  return (
    <div className="cc-pro-lab-card">
      <div className="cc-pro-lab-head">
        <span className="cc-pro-lab-title">
          <Sliders size={12} />{" "}
          {mode === "clip" ? `Фини цветове • ${clipLabel || "Клип"}` : "Фини цветови корекции (Pro Lab)"}
        </span>
        <div style={{ display: "flex", gap: 4 }}>
          {onToggleCompare && (
            <button
              type="button"
              className={`cc-pro-mini-chip ${compareActive ? "active" : ""}`}
              onClick={onToggleCompare}
              title="Раздели монитора Оригинал ↔ Кино цвят"
            >
              ◐ Преди/След
            </button>
          )}
          <button
            type="button"
            className="cc-pro-mini-chip"
            onClick={resetAll}
            title="Нулирай цветовите корекции"
          >
            <RotateCcw size={10} /> Нулирай
          </button>
        </div>
      </div>

      {mode === "global" && colorGrade && onChangeGlobal && (
        <label className="cc-pro-slider-row">
          <div className="cc-pro-slider-meta">
            <span>Интензитет на филтъра</span>
            <strong>{Math.round((colorGrade.intensity ?? 0.9) * 100)}%</strong>
          </div>
          <input
            type="range"
            min={0}
            max={1}
            step={0.05}
            value={colorGrade.intensity ?? 0.9}
            onChange={(e) => onChangeGlobal({ intensity: Number(e.target.value) })}
          />
        </label>
      )}

      <div className="cc-pro-slider-grid">
        {COLOR_SLIDERS.map((sl) => {
          const val = getVal(sl.key);
          const modified = Math.abs(val) > 0.005;
          return (
            <label key={sl.key} className={`cc-pro-slider-row ${modified ? "is-modified" : ""}`}>
              <div className="cc-pro-slider-meta">
                <span>{sl.label}</span>
                <strong>{sl.format(val)}</strong>
              </div>
              <input
                type="range"
                min={sl.min}
                max={sl.max}
                step={sl.step}
                value={val}
                onChange={(e) => setVal(sl.key, Number(e.target.value))}
                onDoubleClick={() => setVal(sl.key, 0)}
              />
            </label>
          );
        })}
      </div>

      {mode === "clip" && onApplyClipToAll && (
        <button
          type="button"
          className="cc-pill-btn"
          style={{ width: "100%", justifyContent: "center", marginTop: 6 }}
          onClick={onApplyClipToAll}
        >
          <Copy size={12} /> Приложи тези цветове за всички клипове
        </button>
      )}
    </div>
  );
};

/**
 * 4. Unified Pro Audio Mixer Panel (Voice + Engine + Auto-Ducking + Halal Ambience/SFX)
 */
export const ProAudioMixerPanel: React.FC<{
  voiceConfig?: VoiceMixConfig;
  onSetVoiceConfig?: React.Dispatch<React.SetStateAction<VoiceMixConfig>>;
  carSoundConfig?: CarSoundConfig;
  hasCarSound?: boolean;
  onSetCarSoundConfig?: React.Dispatch<React.SetStateAction<CarSoundConfig>>;
  halalAudioEnabled?: boolean;
  halalAudioLevel?: HalalAudioLevel;
  halalAmbienceMode?: HalalAmbienceMode;
  onChangeHalalAudio?: (patch: {
    halalAudioEnabled?: boolean;
    halalAudioLevel?: HalalAudioLevel;
    halalAmbienceMode?: HalalAmbienceMode;
  }) => void;
  onAuditionVoice?: () => void;
  onAuditionEngine?: () => void;
  onPreviewHalal?: () => void;
  voiceBusy?: boolean;
}> = ({
  voiceConfig,
  onSetVoiceConfig,
  carSoundConfig,
  hasCarSound,
  onSetCarSoundConfig,
  halalAudioEnabled,
  halalAudioLevel,
  halalAmbienceMode,
  onChangeHalalAudio,
  onAuditionVoice,
  onAuditionEngine,
  onPreviewHalal,
  voiceBusy,
}) => {
  const voiceDb = voiceConfig
    ? `${voiceConfig.voiceBoost >= 1 ? "+" : ""}${Math.round((voiceConfig.voiceBoost - 1) * 12)} dB`
    : "0 dB";
  const engineDb = carSoundConfig
    ? `${carSoundConfig.volume >= 1 ? "+" : ""}${Math.round((carSoundConfig.volume - 1) * 12)} dB`
    : "0 dB";

  return (
    <div className="cc-pro-mixer-stack">
      {voiceConfig && onSetVoiceConfig && (
        <div className="cc-pro-mixer-ch ch-emerald">
          <div className="cc-pro-mixer-ch-head">
            <span>
              <Mic size={12} /> БГ Диктор & Говор
            </span>
            <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
              <span className="cc-pro-db-pill">{voiceDb}</span>
              {onAuditionVoice && (
                <button
                  type="button"
                  className="cc-pro-mini-chip"
                  disabled={voiceBusy}
                  onClick={onAuditionVoice}
                >
                  <Volume2 size={10} /> Тест
                </button>
              )}
            </div>
          </div>

          <label className="cc-pro-slider-row">
            <div className="cc-pro-slider-meta">
              <span>Сила на гласа</span>
              <strong>{Math.round(voiceConfig.voiceBoost * 100)}%</strong>
            </div>
            <input
              type="range"
              min={0.7}
              max={1.6}
              step={0.05}
              value={voiceConfig.voiceBoost}
              onChange={(e) =>
                onSetVoiceConfig((p) => ({ ...p, voiceBoost: Number(e.target.value) }))
              }
            />
          </label>

          <label className="cc-pro-slider-row">
            <div className="cc-pro-slider-meta">
              <span>Шумопотискане (Вятър/Улица)</span>
              <strong>{Math.round(voiceConfig.noiseReduction * 100)}%</strong>
            </div>
            <input
              type="range"
              min={0}
              max={1}
              step={0.05}
              value={voiceConfig.noiseReduction}
              onChange={(e) =>
                onSetVoiceConfig((p) => ({ ...p, noiseReduction: Number(e.target.value) }))
              }
            />
          </label>

          <label className="cc-pro-slider-row">
            <div className="cc-pro-slider-meta">
              <span>Auto-Ducking (сваля фона при говор)</span>
              <strong>{Math.round(voiceConfig.duckBackgroundDb)} dB</strong>
            </div>
            <input
              type="range"
              min={-26}
              max={-6}
              step={1}
              value={voiceConfig.duckBackgroundDb}
              onChange={(e) =>
                onSetVoiceConfig((p) => ({ ...p, duckBackgroundDb: Number(e.target.value) }))
              }
            />
          </label>

          <div className="cc-pill-row" style={{ marginTop: 4 }}>
            <button
              type="button"
              className={`cc-pill-btn ${voiceConfig.clarityEq ? "active" : ""}`}
              onClick={() => onSetVoiceConfig((p) => ({ ...p, clarityEq: !p.clarityEq }))}
            >
              Студиен EQ
            </button>
            <button
              type="button"
              className={`cc-pill-btn ${voiceConfig.autoNormalize ? "active" : ""}`}
              onClick={() =>
                onSetVoiceConfig((p) => ({ ...p, autoNormalize: !p.autoNormalize }))
              }
            >
              -14 LUFS Нормализация
            </button>
          </div>
        </div>
      )}

      {carSoundConfig && onSetCarSoundConfig && (
        <div className="cc-pro-mixer-ch ch-amber">
          <div className="cc-pro-mixer-ch-head">
            <span>
              <Gauge size={12} /> Звук на двигателя
            </span>
            <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
              <span className="cc-pro-db-pill amber">{engineDb}</span>
              {hasCarSound && onAuditionEngine && (
                <button type="button" className="cc-pro-mini-chip" onClick={onAuditionEngine}>
                  <Volume2 size={10} /> FX Тест
                </button>
              )}
            </div>
          </div>

          <label className="cc-pro-slider-row">
            <div className="cc-pro-slider-meta">
              <span>Сила на двигателя</span>
              <strong>{Math.round(carSoundConfig.volume * 100)}%</strong>
            </div>
            <input
              type="range"
              min={0.3}
              max={1.4}
              step={0.05}
              value={carSoundConfig.volume}
              onChange={(e) =>
                onSetCarSoundConfig((p) => ({ ...p, volume: Number(e.target.value) }))
              }
            />
          </label>

          <label className="cc-pro-slider-row">
            <div className="cc-pro-slider-meta">
              <span>AMG / V8 Дълбок бас</span>
              <strong>{Math.round(carSoundConfig.bassGrowl * 100)}%</strong>
            </div>
            <input
              type="range"
              min={0}
              max={1}
              step={0.05}
              value={carSoundConfig.bassGrowl}
              onChange={(e) =>
                onSetCarSoundConfig((p) => ({ ...p, bassGrowl: Number(e.target.value) }))
              }
            />
          </label>

          <label className="cc-pro-slider-row">
            <div className="cc-pro-slider-meta">
              <span>Почистване на вятър/шум</span>
              <strong>{Math.round(carSoundConfig.noiseCleanup * 100)}%</strong>
            </div>
            <input
              type="range"
              min={0}
              max={1}
              step={0.05}
              value={carSoundConfig.noiseCleanup}
              onChange={(e) =>
                onSetCarSoundConfig((p) => ({ ...p, noiseCleanup: Number(e.target.value) }))
              }
            />
          </label>
        </div>
      )}

      {onChangeHalalAudio && (
        <div className="cc-pro-mixer-ch ch-cyan">
          <div className="cc-pro-mixer-ch-head">
            <span>🌬️ Натурална атмосфера & SFX (100% Халал)</span>
            {onPreviewHalal && (
              <button type="button" className="cc-pro-mini-chip" onClick={onPreviewHalal}>
                <Volume2 size={10} /> Прослушай
              </button>
            )}
          </div>
          <label className="cc-toggle-row">
            <span>Активни натурални звуци (0% музика)</span>
            <input
              type="checkbox"
              checked={Boolean(halalAudioEnabled)}
              onChange={(e) => onChangeHalalAudio({ halalAudioEnabled: e.target.checked })}
            />
          </label>
          {halalAudioEnabled && (
            <>
              <div className="cc-pill-row" style={{ marginTop: 4 }}>
                {(["subtle", "medium"] as HalalAudioLevel[]).map((lvl) => (
                  <button
                    key={lvl}
                    type="button"
                    className={`cc-pill-btn ${halalAudioLevel === lvl ? "active" : ""}`}
                    onClick={() => onChangeHalalAudio({ halalAudioLevel: lvl })}
                  >
                    {lvl === "subtle" ? "Фино" : "Баланс"}
                  </button>
                ))}
              </div>
              <div className="cc-pill-row" style={{ marginTop: 4 }}>
                {(["auto", "outdoor_breeze", "cabin_air", "gentle_rain", "none"] as HalalAmbienceMode[]).map((m) => (
                  <button
                    key={m}
                    type="button"
                    className={`cc-pill-btn ${halalAmbienceMode === m ? "active" : ""}`}
                    onClick={() => onChangeHalalAudio({ halalAmbienceMode: m })}
                  >
                    {m === "auto"
                      ? "Авто"
                      : m === "outdoor_breeze"
                        ? "Открито"
                        : m === "cabin_air"
                          ? "Салон"
                          : m === "gentle_rain"
                            ? "Дъжд"
                            : "Без фон"}
                  </button>
                ))}
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
};

/**
 * 5. Reusable IS AUTO Brand Style Presets (Built-in + User-Saved Templates)
 */
export const ProBrandPresetsPanel: React.FC<{
  onApplyPreset: (preset: ProBrandStylePreset) => void;
  onBuildCurrentSnapshot: (nameBg: string) => ProBrandStylePreset;
}> = ({ onApplyPreset, onBuildCurrentSnapshot }) => {
  const [customPresets, setCustomPresets] = useState<ProBrandStylePreset[]>(() =>
    loadCustomStylePresets(),
  );
  const [newName, setNewName] = useState("");
  const [appliedId, setAppliedId] = useState<string | null>(null);

  const handleApply = (p: ProBrandStylePreset) => {
    onApplyPreset(p);
    setAppliedId(p.id);
    window.setTimeout(() => setAppliedId((cur) => (cur === p.id ? null : cur)), 1600);
  };

  const handleSave = () => {
    const clean = newName.trim() || `Мой стил ${customPresets.length + 1}`;
    const snap = onBuildCurrentSnapshot(clean);
    const updated = saveCustomStylePreset(snap);
    setCustomPresets(updated);
    setNewName("");
  };

  const handleDelete = (id: string) => {
    setCustomPresets(deleteCustomStylePreset(id));
  };

  return (
    <div className="cc-pro-lab-card">
      <div className="cc-pro-lab-head">
        <span className="cc-pro-lab-title">
          <Bookmark size={12} /> IS AUTO Стилови шаблони (1-клик)
        </span>
      </div>

      <div className="cc-pro-preset-grid">
        {BUILTIN_PRO_STYLE_PRESETS.map((p) => (
          <button
            key={p.id}
            type="button"
            className={`cc-pro-preset-tile ${appliedId === p.id ? "is-applied" : ""}`}
            onClick={() => handleApply(p)}
            title={p.descBg}
          >
            <span className="cc-pro-preset-badge">{p.badge}</span>
            <strong>{appliedId === p.id ? "✓ Приложен" : p.nameBg}</strong>
          </button>
        ))}
        {customPresets.map((p) => (
          <div key={p.id} className="cc-pro-preset-custom-wrap">
            <button
              type="button"
              className={`cc-pro-preset-tile custom ${appliedId === p.id ? "is-applied" : ""}`}
              onClick={() => handleApply(p)}
              title={p.descBg}
            >
              <span className="cc-pro-preset-badge">⭐</span>
              <strong>{appliedId === p.id ? "✓ Приложен" : p.nameBg}</strong>
            </button>
            <button
              type="button"
              className="cc-pro-preset-del"
              onClick={() => handleDelete(p.id)}
              title="Изтрий шаблона"
              aria-label={`Изтрий ${p.nameBg}`}
            >
              <Trash2 size={10} />
            </button>
          </div>
        ))}
      </div>

      <div className="cc-pro-preset-save-row">
        <input
          type="text"
          className="cc-input"
          value={newName}
          onChange={(e) => setNewName(e.target.value)}
          placeholder="Име на нов шаблон (напр. BMW M-Pack)..."
          style={{ flex: 1, height: 30, fontSize: 11.5 }}
        />
        <button type="button" className="cc-pill-btn active" onClick={handleSave}>
          <Save size={12} /> Запази
        </button>
      </div>
    </div>
  );
};

/**
 * 6. Pre-Export Quality Guard Checklist
 */
export const ProPreExportChecklist: React.FC<{
  checks: PreExportCheckItem[];
  onFixAction?: (actionId: string) => void;
}> = ({ checks, onFixAction }) => {
  if (checks.length === 0) return null;
  const errCount = checks.filter((c) => c.severity === "error").length;
  const warnCount = checks.filter((c) => c.severity === "warn").length;

  return (
    <div className="cc-pro-preflight">
      <div className="cc-pro-preflight-head">
        <span>
          <Sparkles size={12} /> Проверка преди експорт
        </span>
        <span
          className={`cc-pro-preflight-badge ${
            errCount > 0 ? "err" : warnCount > 0 ? "warn" : "ok"
          }`}
        >
          {errCount > 0
            ? `${errCount} грешки`
            : warnCount > 0
              ? `${warnCount} препоръки`
              : "✓ Готово за TikTok"}
        </span>
      </div>

      <div className="cc-pro-preflight-list">
        {checks.map((item) => (
          <div key={item.id} className={`cc-pro-preflight-row sev-${item.severity}`}>
            <span className="cc-pro-preflight-icon">
              {item.severity === "ok" ? (
                <CheckCircle2 size={13} />
              ) : item.severity === "warn" ? (
                <AlertTriangle size={13} />
              ) : (
                <XCircle size={13} />
              )}
            </span>
            <div className="cc-pro-preflight-text">
              <strong>{item.titleBg}</strong>
              <span>{item.detailBg}</span>
            </div>
            {item.fixActionId && onFixAction && (
              <button
                type="button"
                className="cc-pro-mini-chip"
                onClick={() => onFixAction(item.fixActionId!)}
              >
                {item.fixLabelBg || "Оправи"}
              </button>
            )}
          </div>
        ))}
      </div>
    </div>
  );
};

/**
 * 7. TikTok / Reels Cover Frame Picker Card
 */
export const ProCoverPickerCard: React.FC<{
  coverDataUrl: string | null;
  busy?: boolean;
  onCaptureCurrentFrame: () => void;
  onDownloadCover?: () => void;
}> = ({ coverDataUrl, busy = false, onCaptureCurrentFrame, onDownloadCover }) => (
  <div className="cc-pro-lab-card">
    <div className="cc-pro-lab-head">
      <span className="cc-pro-lab-title">
        <Camera size={12} /> Корица за TikTok / Reels (1080×1920)
      </span>
      <button
        type="button"
        className="cc-pro-mini-chip active"
        disabled={busy}
        onClick={onCaptureCurrentFrame}
      >
        {busy ? "Снима..." : "🖼️ Вземи кадъра на иглата"}
      </button>
    </div>

    {coverDataUrl ? (
      <div className="cc-pro-cover-preview-row">
        <img src={coverDataUrl} alt="TikTok корица" className="cc-pro-cover-thumb" />
        <div className="cc-pro-cover-info">
          <strong>Корицата е готова!</strong>
          <span>Центрирана за TikTok / Instagram профилна решетка с IS AUTO брандинг и цена.</span>
          {onDownloadCover && (
            <button
              type="button"
              className="cc-pill-btn active"
              style={{ marginTop: 6 }}
              onClick={onDownloadCover}
            >
              <Download size={12} /> Свали cover.jpg
            </button>
          )}
        </div>
      </div>
    ) : (
      <p style={{ margin: "4px 0 0", fontSize: 11, color: "#94a3b8" }}>
        Спри иглата на най-атрактивния кадър на колата и натисни бутона за 1-клик корица.
      </p>
    )}
  </div>
);

/**
 * 8. Pro NLE Keyboard Shortcuts Cheat Sheet Modal
 */
const SHORTCUT_ITEMS: Array<{ keys: string; desc: string }> = [
  { keys: "Space / K", desc: "Пусни / Пауза" },
  { keys: "J / L", desc: "Стъпка назад / Скорост на преглед (0.5×–2×)" },
  { keys: "← / →", desc: "Скочи до предишен / следващ разрез" },
  { keys: ", / .  или  Shift+←/→", desc: "Стъпка точно ±1 кадър" },
  { keys: "S / B", desc: "Раздели клип или субтитър под иглата" },
  { keys: "Delete / Backspace", desc: "Изтрий избрания елемент" },
  { keys: "M", desc: "Добави / премахни маркер на иглата" },
  { keys: "N", desc: "Включи / изключи магнитното прилепване" },
  { keys: "I / O  (Alt+X)", desc: "Задай начало / край на Loop (изчисти)" },
  { keys: "+ / - / 0", desc: "Увеличи / Намали / Помести таймлайна" },
  { keys: "Ctrl+Z / Ctrl+Shift+Z", desc: "Назад (Undo) / Напред (Redo)" },
  { keys: "Esc", desc: "Премахни избора / Затвори цял екран" },
];

export const ProShortcutsModal: React.FC<{ open: boolean; onClose: () => void }> = ({
  open,
  onClose,
}) => {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="cc-pro-shortcuts-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Клавишни комбинации на видео редактора"
      onClick={onClose}
    >
      <div className="cc-pro-shortcuts-card" onClick={(e) => e.stopPropagation()}>
        <div className="cc-pro-shortcuts-head">
          <strong>
            <Keyboard size={15} /> NLE Клавишни комбинации (Pro Editor)
          </strong>
          <button
            type="button"
            className="cc-icon-mini-btn"
            onClick={onClose}
            aria-label="Затвори"
          >
            <X size={15} />
          </button>
        </div>
        <div className="cc-pro-shortcuts-list">
          {SHORTCUT_ITEMS.map((item) => (
            <div key={item.keys} className="cc-pro-shortcut-row">
              <kbd>{item.keys}</kbd>
              <span>{item.desc}</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};
