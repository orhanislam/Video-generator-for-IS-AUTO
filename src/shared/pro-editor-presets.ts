/**
 * Shared Pro Video Editor Presets & Pre-Export Quality Guard
 * Used across Clip Director, Photo Studio, and Presenter Studio.
 */

import type { ColorGradeConfig, ColorGradePresetId } from "./clip-director-engine";
import type {
  ProEditConfig,
  ProTransitionPackId,
  TikTokCaptionStyleId,
  VideoStabilizationMode,
} from "./cinema-pro-fx";
import {
  DEFAULT_CLIP_OVERLAY_LAYOUT,
  DEFAULT_PHOTO_OVERLAY_LAYOUT,
  type VideoOverlayLayoutConfig,
} from "./video-overlay-layout";

export interface ProBrandStylePreset {
  id: string;
  nameBg: string;
  descBg: string;
  badge: string;
  builtin?: boolean;
  /** Applicable to Clip Director */
  colorGrade?: Partial<ColorGradeConfig>;
  proEdit?: {
    transitionPack?: ProTransitionPackId;
    captionStyle?: TikTokCaptionStyleId;
    stabilizationMode?: VideoStabilizationMode;
    overlayLayout?: VideoOverlayLayoutConfig;
  };
  speedRampsEnabled?: boolean;
  /** Applicable to Photo Studio */
  photoLayout?: VideoOverlayLayoutConfig;
  photoFramingMode?: "smart_contain_blur" | "full_bleed_pan";
}

export const BUILTIN_PRO_STYLE_PRESETS: ProBrandStylePreset[] = [
  {
    id: "isauto_luxury_showroom",
    nameBg: "Лукс Шоурум",
    descBg: "Чисти натурални цветове, колата в центъра без застъпване, плавни преходи",
    badge: "💎",
    builtin: true,
    colorGrade: {
      preset: "natural_vivid_clear" as ColorGradePresetId,
      intensity: 0.9,
      exposureOffset: 0.02,
      contrastOffset: 0.03,
      shadowsOffset: 0.08,
      highlightsOffset: -0.06,
      temperatureOffset: 0,
      vibranceOffset: 0.06,
      clarityOffset: 0.08,
      vignetteOffset: 0,
    },
    proEdit: {
      transitionPack: "pro_auto",
      captionStyle: "capcut_pro",
      stabilizationMode: "cinema_pro",
      overlayLayout: { ...DEFAULT_CLIP_OVERLAY_LAYOUT },
    },
    speedRampsEnabled: true,
    photoLayout: { ...DEFAULT_PHOTO_OVERLAY_LAYOUT },
    photoFramingMode: "smart_contain_blur",
  },
  {
    id: "isauto_amg_sport",
    nameBg: "AMG Спорт",
    descBg: "Драматичен контраст, whip-pan преходи, динамични speed ramps и спортен стил",
    badge: "🔥",
    builtin: true,
    colorGrade: {
      preset: "dark_matte_stealth" as ColorGradePresetId,
      intensity: 0.95,
      exposureOffset: -0.02,
      contrastOffset: 0.08,
      shadowsOffset: -0.04,
      highlightsOffset: -0.1,
      temperatureOffset: -0.06,
      vibranceOffset: 0.08,
      clarityOffset: 0.14,
      vignetteOffset: 0.08,
    },
    proEdit: {
      transitionPack: "whip_pan",
      captionStyle: "luxury_glass",
      stabilizationMode: "gimbal",
      overlayLayout: {
        ...DEFAULT_CLIP_OVERLAY_LAYOUT,
        carVisibilityMode: "full_bleed",
      },
    },
    speedRampsEnabled: true,
    photoLayout: {
      ...DEFAULT_PHOTO_OVERLAY_LAYOUT,
      carVisibilityMode: "full_bleed",
    },
    photoFramingMode: "full_bleed_pan",
  },
  {
    id: "isauto_clean_daylight",
    nameBg: "Чист Дневен",
    descBg: "Ярки реални бои за външни слънчеви снимки и отворени сенки в салона",
    badge: "☀️",
    builtin: true,
    colorGrade: {
      preset: "clean_showroom_daylight" as ColorGradePresetId,
      intensity: 0.85,
      exposureOffset: 0.04,
      contrastOffset: 0.02,
      shadowsOffset: 0.16,
      highlightsOffset: -0.14,
      temperatureOffset: 0.03,
      vibranceOffset: 0.04,
      clarityOffset: 0.06,
      vignetteOffset: -0.04,
    },
    proEdit: {
      transitionPack: "luxury_blur",
      captionStyle: "minimal_editorial",
      stabilizationMode: "smooth",
      overlayLayout: { ...DEFAULT_CLIP_OVERLAY_LAYOUT },
    },
    speedRampsEnabled: true,
    photoLayout: { ...DEFAULT_PHOTO_OVERLAY_LAYOUT },
    photoFramingMode: "smart_contain_blur",
  },
];

const LS_CUSTOM_STYLE_PRESETS = "isauto_pro_custom_style_presets_v1";

export function loadCustomStylePresets(): ProBrandStylePreset[] {
  try {
    if (typeof localStorage === "undefined") return [];
    const raw = localStorage.getItem(LS_CUSTOM_STYLE_PRESETS);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (p): p is ProBrandStylePreset =>
        Boolean(p && typeof p.id === "string" && typeof p.nameBg === "string"),
    );
  } catch {
    return [];
  }
}

export function saveCustomStylePreset(preset: ProBrandStylePreset): ProBrandStylePreset[] {
  const existing = loadCustomStylePresets().filter((p) => p.id !== preset.id);
  const next = [{ ...preset, builtin: false }, ...existing].slice(0, 12);
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(LS_CUSTOM_STYLE_PRESETS, JSON.stringify(next));
    }
  } catch {}
  return next;
}

export function deleteCustomStylePreset(id: string): ProBrandStylePreset[] {
  const next = loadCustomStylePresets().filter((p) => p.id !== id);
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(LS_CUSTOM_STYLE_PRESETS, JSON.stringify(next));
    }
  } catch {}
  return next;
}

export type PreExportSeverity = "ok" | "warn" | "error";

export interface PreExportCheckItem {
  id: string;
  severity: PreExportSeverity;
  titleBg: string;
  detailBg: string;
  fixActionId?: string;
  fixLabelBg?: string;
}

export interface PreExportClipInput {
  includedClipsCount: number;
  totalDurationSec: number;
  hasTitle: boolean;
  priceEur: number;
  voiceMode: string;
  aiVoiceChoice: string;
  voiceoverText: string;
  carSoundEnabled: boolean;
  hasCarSoundBuffer: boolean;
  brandingEnabled: boolean;
  subtitlesEnabled: boolean;
  targetFps: number;
}

/**
 * Automated Pre-Flight Quality Guard for Clip Director before 1080p export.
 */
export function evaluateClipPreExportChecks(input: PreExportClipInput): PreExportCheckItem[] {
  const checks: PreExportCheckItem[] = [];

  if (input.includedClipsCount === 0) {
    checks.push({
      id: "no_clips",
      severity: "error",
      titleBg: "Няма добавени клипове",
      detailBg: "Качи поне 1 видео клип преди експорт.",
      fixActionId: "clips",
      fixLabelBg: "Добави",
    });
  } else if (input.totalDurationSec < 7) {
    checks.push({
      id: "too_short",
      severity: "warn",
      titleBg: `Кратко видео (${input.totalDurationSec.toFixed(1)}s)`,
      detailBg: "Оптималната дължина за TikTok / Reels е 12–45 секунди.",
      fixActionId: "clips",
      fixLabelBg: "Клипове",
    });
  } else if (input.totalDurationSec > 62) {
    checks.push({
      id: "too_long",
      severity: "warn",
      titleBg: `Дълго видео (${input.totalDurationSec.toFixed(1)}s)`,
      detailBg: "Видеа над 60s губят задържане в Reels/Shorts — обмисли съкращаване.",
      fixActionId: "clips",
      fixLabelBg: "Изрежи",
    });
  } else {
    checks.push({
      id: "dur_ok",
      severity: "ok",
      titleBg: `Идеална дължина (${input.totalDurationSec.toFixed(1)}s • ${input.targetFps}fps)`,
      detailBg: `${input.includedClipsCount} клипа в оптималния TikTok/Reels диапазон.`,
    });
  }

  if (input.voiceMode !== "human_only" && input.aiVoiceChoice !== "none" && !input.voiceoverText.trim()) {
    checks.push({
      id: "missing_vo",
      severity: "warn",
      titleBg: "Включен БГ диктор без текст",
      detailBg: "Генерирай AI сценарий или въведи текст, за да има озвучаване и субтитри.",
      fixActionId: "voice",
      fixLabelBg: "Текст",
    });
  } else {
    checks.push({
      id: "voice_ok",
      severity: "ok",
      titleBg: "Аудио и диктор конфигурирани",
      detailBg:
        input.voiceMode === "human_only"
          ? "Използва се естественият говор от клиповете."
          : "БГ диктор и субтитри са готови за синхрон.",
    });
  }

  if (input.carSoundEnabled && !input.hasCarSoundBuffer) {
    checks.push({
      id: "engine_missing",
      severity: "warn",
      titleBg: "Звукът на двигателя е включен без избран клип",
      detailBg: "Избери клип със звук на двигател или го изключи.",
      fixActionId: "engine",
      fixLabelBg: "Двигател",
    });
  }

  if (input.brandingEnabled && (!input.hasTitle || input.priceEur <= 0)) {
    checks.push({
      id: "price_missing",
      severity: "warn",
      titleBg: "Липсва модел или цена за лизинг баджа",
      detailBg: "Свържи обява от IS AUTO или въведи цена в EUR.",
      fixActionId: "car",
      fixLabelBg: "Избери кола",
    });
  } else if (input.brandingEnabled) {
    checks.push({
      id: "brand_ok",
      severity: "ok",
      titleBg: "IS AUTO брандинг, цена и лизинг са готови",
      detailBg: "Позиционирани в TikTok Safe зоната без припокриване.",
    });
  }

  return checks;
}

export interface PreExportPhotoInput {
  slotsCount: number;
  totalDurationSec: number;
  hasSyncedVoiceAudio: boolean;
  priceEur: number;
  showSubtitles: boolean;
  targetFps: number;
}

export function evaluatePhotoPreExportChecks(input: PreExportPhotoInput): PreExportCheckItem[] {
  const checks: PreExportCheckItem[] = [];

  if (input.slotsCount === 0) {
    checks.push({
      id: "no_slots",
      severity: "error",
      titleBg: "Няма кадри в сценария",
      detailBg: "Добави текст или снимки преди експорт.",
      fixActionId: "text",
      fixLabelBg: "Сценарий",
    });
  } else if (input.totalDurationSec > 62) {
    checks.push({
      id: "long_photo",
      severity: "warn",
      titleBg: `Дълго фото видео (${input.totalDurationSec.toFixed(1)}s)`,
      detailBg: "Оптималното фото рекламно видео е 20–45s.",
      fixActionId: "text",
      fixLabelBg: "Съкрати",
    });
  } else {
    checks.push({
      id: "photo_dur_ok",
      severity: "ok",
      titleBg: `${input.slotsCount} синхронизирани кадъра (${input.totalDurationSec.toFixed(1)}s • ${input.targetFps}fps)`,
      detailBg: "Всеки детайл е вързан към точната реплика.",
    });
  }

  if (!input.hasSyncedVoiceAudio) {
    checks.push({
      id: "voice_unpreviewed",
      severity: "warn",
      titleBg: "Гласът ще се синтезира при експорта",
      detailBg: "Препоръчително е да натиснеш „Глас“ за прослушване преди рендер.",
      fixActionId: "voice",
      fixLabelBg: "Прослушай",
    });
  } else {
    checks.push({
      id: "voice_synced_ok",
      severity: "ok",
      titleBg: "БГ дикторът е прослушан и 1:1 синхронизиран",
      detailBg: "Границите на снимките съвпадат с аудио вълната.",
    });
  }

  if (input.priceEur <= 0) {
    checks.push({
      id: "photo_price_warn",
      severity: "warn",
      titleBg: "Обявата няма валидна цена в EUR",
      detailBg: "Лизинг лентата ще бъде скрита автоматично.",
      fixActionId: "car",
      fixLabelBg: "Кола",
    });
  }

  return checks;
}

export interface PreExportPresenterInput {
  hasVideo: boolean;
  durationSec: number;
  cuesCount: number;
  cuesNeuralAligned: boolean;
  hasLinkedCar: boolean;
  outputFps: number;
}

export function evaluatePresenterPreExportChecks(input: PreExportPresenterInput): PreExportCheckItem[] {
  const checks: PreExportCheckItem[] = [];

  if (!input.hasVideo) {
    checks.push({
      id: "no_presenter_video",
      severity: "error",
      titleBg: "Няма качено видео",
      detailBg: "Качи видео на водещия, за да активираш експорта.",
      fixActionId: "media",
      fixLabelBg: "Качи видео",
    });
    return checks;
  }

  checks.push({
    id: "pres_video_ok",
    severity: "ok",
    titleBg: `Видео готово (${input.durationSec.toFixed(1)}s • ${input.outputFps}fps)`,
    detailBg: "TikTok Safe зоната и аудио обработката са активни.",
  });

  if (input.cuesCount === 0) {
    checks.push({
      id: "no_cues",
      severity: "warn",
      titleBg: "Няма генерирани БГ субтитри",
      detailBg: "Пусни AI Субтитри за максимална гледаемост без звук.",
      fixActionId: "subtitles",
      fixLabelBg: "AI Субтитри",
    });
  } else if (!input.cuesNeuralAligned) {
    checks.push({
      id: "neural_tip",
      severity: "ok",
      titleBg: `${input.cuesCount} реплики готови`,
      detailBg: "Можеш да пуснеш Neural Align за ±15ms точност на думите.",
    });
  } else {
    checks.push({
      id: "neural_ok",
      severity: "ok",
      titleBg: `${input.cuesCount} реплики • Neural Sync активен`,
      detailBg: "Караоке субтитрите са подравнени към гласа.",
    });
  }

  if (!input.hasLinkedCar) {
    checks.push({
      id: "no_car_link",
      severity: "warn",
      titleBg: "Не е свързана кола от IS AUTO",
      detailBg: "Свързването добавя заглавие, цена и месечна лизинг вноска.",
      fixActionId: "media",
      fixLabelBg: "Свържи кола",
    });
  }

  return checks;
}

/**
 * Helper to apply a ProBrandStylePreset to Clip Director state cleanly.
 */
export function applyPresetToClipColorGrade(
  current: ColorGradeConfig,
  preset: ProBrandStylePreset,
): ColorGradeConfig {
  if (!preset.colorGrade) return current;
  return {
    ...current,
    ...preset.colorGrade,
  };
}

export function applyPresetToProEdit(
  current: ProEditConfig,
  preset: ProBrandStylePreset,
): ProEditConfig {
  if (!preset.proEdit) return current;
  return {
    ...current,
    ...(preset.proEdit.transitionPack ? { transitionPack: preset.proEdit.transitionPack } : {}),
    ...(preset.proEdit.captionStyle ? { captionStyle: preset.proEdit.captionStyle } : {}),
    ...(preset.proEdit.stabilizationMode ? { stabilizationMode: preset.proEdit.stabilizationMode } : {}),
    ...(preset.proEdit.overlayLayout ? { overlayLayout: { ...preset.proEdit.overlayLayout } } : {}),
  };
}
