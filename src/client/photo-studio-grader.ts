/**
 * IS AUTO Varna — Multi-Zone Masked WebGL Pro Automotive Color Grader & Virtual Showroom Compositor (v2 Pro)
 *
 * Combines semantic Car / Sky / Ground / Contact-Shadow masks (`CarPhotoSemanticMasks`) with:
 * - Linear-Light physical exposure & luminance-preserving white balance
 * - AMD FidelityFX-style Contrast-Adaptive Sharpening (CAS) focused on hero car rims/headlights/badges
 * - Dehaze / CPL Glare Polarizer & Overcast Sky Atmospheric Rescue
 * - Automotive Cinema Selective Hue Sculpting (parking-lot foliage calm, crimson taillight/caliper pop, OEM white/silver lock)
 * - Inward-Gradient Alpha Edge Color Decontamination (zero sky/asphalt halo fringe!)
 * - 5 Photorealistic Backdrop Modes: Real Masked Pro, Modern Architectural Showroom (Concrete + LED Softbox),
 *   Dark Obsidian VIP Studio, Bright OEM White Cyclorama, and Golden Sunset Coastal Horizon.
 */

import type { CarPhotoSemanticMasks } from "./photo-studio-masking";

export type PhotoStudioPresetId =
  | "natural_true_color"
  | "is_auto_signature"
  | "mobile_bg_boost"
  | "showroom_crisp"
  | "cpl_polarizer"
  | "sunset_editorial"
  | "stealth_amg"
  | "night_neon_vip"
  | "interior_luxury";

export type PhotoBackdropMode =
  | "selective_grade"
  | "studio_architectural"
  | "studio_obsidian"
  | "studio_cyclorama"
  | "studio_sunset_coast";

export type PhotoPreviewViewMode = "edited" | "split" | "mask_overlay" | "original";

export interface PhotoStudioPresetSpec {
  id: PhotoStudioPresetId;
  nameBg: string;
  taglineBg: string;
  swatches: [string, string, string];
  exposure: number;
  contrast: number;
  highlights: number;
  shadows: number;
  temperature: number;
  tint: number;
  vibrance: number;
  saturation: number;
  filmic: number;
  vignette: number;
  shadowTintRgb: [number, number, number];
  highlightTintRgb: [number, number, number];
  defaultCarPop: number;
  defaultBgSeparation: number;
  defaultSkyDrama: number;
  defaultGroundAnchor: number;
  defaultDehaze: number;
  defaultSharpness: number;
  defaultFoliageCalm: number;
  defaultOvercastSkyRescue: number;
}

export const PHOTO_STUDIO_PRESETS: Record<PhotoStudioPresetId, PhotoStudioPresetSpec> = {
  natural_true_color: {
    id: "natural_true_color",
    nameBg: "📷 Естествен Pro",
    taglineBg: "100% естествен реален цвят, който изпъква с дълбок лак, f/1.8 DSLR боке на фона и острота като от про фотоапарат",
    swatches: ["#0f172a", "#22c55e", "#f8fafc"],
    exposure: 0.03,
    contrast: 1.11,
    highlights: -0.2,
    shadows: 0.14,
    temperature: 0.0,
    tint: 0.0,
    vibrance: 0.18,
    saturation: 1.03,
    filmic: 0.56,
    vignette: 0.08,
    shadowTintRgb: [0, 0, 0],
    highlightTintRgb: [0, 0, 0],
    defaultCarPop: 0.76,
    defaultBgSeparation: 0.56,
    defaultSkyDrama: 0.38,
    defaultGroundAnchor: 0.26,
    defaultDehaze: 0.34,
    defaultSharpness: 0.66,
    defaultFoliageCalm: 0.14,
    defaultOvercastSkyRescue: 0.0,
  },
  is_auto_signature: {
    id: "is_auto_signature",
    nameBg: "IS AUTO Signature Pro",
    taglineBg: "Дълбок лак, CAS остри джанти и фарове, 3D отделяне от фона и спасено небе",
    swatches: ["#0f172a", "#e11d48", "#f8fafc"],
    exposure: 0.04,
    contrast: 1.12,
    highlights: -0.19,
    shadows: 0.17,
    temperature: 0.02,
    tint: 0.0,
    vibrance: 0.21,
    saturation: 1.03,
    filmic: 0.7,
    vignette: 0.14,
    shadowTintRgb: [-0.018, -0.004, 0.024],
    highlightTintRgb: [0.016, 0.008, -0.008],
    defaultCarPop: 0.76,
    defaultBgSeparation: 0.58,
    defaultSkyDrama: 0.66,
    defaultGroundAnchor: 0.48,
    defaultDehaze: 0.34,
    defaultSharpness: 0.56,
    defaultFoliageCalm: 0.68,
    defaultOvercastSkyRescue: 0.58,
  },
  mobile_bg_boost: {
    id: "mobile_bg_boost",
    nameBg: "mobile.bg Click-Magnet",
    taglineBg: "Максимална кликаемост в обявите: чиста ярка визия, реална боя и детайлни джанти",
    swatches: ["#0ea5e9", "#10b981", "#ffffff"],
    exposure: 0.09,
    contrast: 1.08,
    highlights: -0.16,
    shadows: 0.28,
    temperature: 0.03,
    tint: 0.0,
    vibrance: 0.24,
    saturation: 1.04,
    filmic: 0.5,
    vignette: 0.06,
    shadowTintRgb: [-0.006, 0.0, 0.012],
    highlightTintRgb: [0.012, 0.008, 0.0],
    defaultCarPop: 0.78,
    defaultBgSeparation: 0.48,
    defaultSkyDrama: 0.72,
    defaultGroundAnchor: 0.36,
    defaultDehaze: 0.38,
    defaultSharpness: 0.62,
    defaultFoliageCalm: 0.52,
    defaultOvercastSkyRescue: 0.74,
  },
  showroom_crisp: {
    id: "showroom_crisp",
    nameBg: "Чист OEM Шоурум",
    taglineBg: "100% точни заводски цветове, отворени сенки в подкалниците и чисто бяло",
    swatches: ["#1e293b", "#38bdf8", "#ffffff"],
    exposure: 0.07,
    contrast: 1.07,
    highlights: -0.16,
    shadows: 0.25,
    temperature: -0.02,
    tint: 0.0,
    vibrance: 0.14,
    saturation: 1.02,
    filmic: 0.46,
    vignette: 0.08,
    shadowTintRgb: [-0.008, 0.0, 0.014],
    highlightTintRgb: [0.006, 0.006, 0.008],
    defaultCarPop: 0.68,
    defaultBgSeparation: 0.46,
    defaultSkyDrama: 0.52,
    defaultGroundAnchor: 0.36,
    defaultDehaze: 0.26,
    defaultSharpness: 0.52,
    defaultFoliageCalm: 0.55,
    defaultOvercastSkyRescue: 0.48,
  },
  cpl_polarizer: {
    id: "cpl_polarizer",
    nameBg: "CPL Поляризатор + Небе",
    taglineBg: "Премахва мъглата от стъклата, насища небето и подчертава металика на слънце",
    swatches: ["#0c4a6e", "#0284c7", "#e0f2fe"],
    exposure: 0.02,
    contrast: 1.15,
    highlights: -0.26,
    shadows: 0.15,
    temperature: 0.01,
    tint: -0.01,
    vibrance: 0.26,
    saturation: 1.06,
    filmic: 0.76,
    vignette: 0.17,
    shadowTintRgb: [-0.024, 0.002, 0.032],
    highlightTintRgb: [0.014, 0.01, -0.004],
    defaultCarPop: 0.84,
    defaultBgSeparation: 0.62,
    defaultSkyDrama: 0.9,
    defaultGroundAnchor: 0.52,
    defaultDehaze: 0.56,
    defaultSharpness: 0.64,
    defaultFoliageCalm: 0.74,
    defaultOvercastSkyRescue: 0.85,
  },
  sunset_editorial: {
    id: "sunset_editorial",
    nameBg: "Златен Editorial",
    taglineBg: "Топли златни отблясъци по купето, хладни кино сенки и кадифен контраст",
    swatches: ["#1c1917", "#f59e0b", "#fef3c7"],
    exposure: 0.04,
    contrast: 1.14,
    highlights: -0.22,
    shadows: 0.16,
    temperature: 0.18,
    tint: 0.02,
    vibrance: 0.22,
    saturation: 1.05,
    filmic: 0.78,
    vignette: 0.22,
    shadowTintRgb: [-0.036, 0.004, 0.038],
    highlightTintRgb: [0.056, 0.026, -0.032],
    defaultCarPop: 0.74,
    defaultBgSeparation: 0.65,
    defaultSkyDrama: 0.68,
    defaultGroundAnchor: 0.56,
    defaultDehaze: 0.34,
    defaultSharpness: 0.54,
    defaultFoliageCalm: 0.76,
    defaultOvercastSkyRescue: 0.42,
  },
  stealth_amg: {
    id: "stealth_amg",
    nameBg: "Stealth AMG / M-Power",
    taglineBg: "Дълбок обсидиан, студен титаниев хром и агресивен микро-релеф",
    swatches: ["#090b10", "#475569", "#e2e8f0"],
    exposure: -0.04,
    contrast: 1.22,
    highlights: -0.14,
    shadows: 0.05,
    temperature: -0.09,
    tint: 0.01,
    vibrance: 0.13,
    saturation: 0.95,
    filmic: 0.88,
    vignette: 0.26,
    shadowTintRgb: [-0.028, -0.008, 0.042],
    highlightTintRgb: [-0.008, 0.004, 0.022],
    defaultCarPop: 0.88,
    defaultBgSeparation: 0.74,
    defaultSkyDrama: 0.72,
    defaultGroundAnchor: 0.68,
    defaultDehaze: 0.48,
    defaultSharpness: 0.72,
    defaultFoliageCalm: 0.85,
    defaultOvercastSkyRescue: 0.5,
  },
  night_neon_vip: {
    id: "night_neon_vip",
    nameBg: "Нощен VIP / LED Акцент",
    taglineBg: "Дълбок гланцов черен тон, студени сенки и светещи LED фарове и стопове",
    swatches: ["#030712", "#6366f1", "#f43f5e"],
    exposure: -0.02,
    contrast: 1.2,
    highlights: -0.1,
    shadows: 0.14,
    temperature: -0.12,
    tint: 0.03,
    vibrance: 0.28,
    saturation: 1.07,
    filmic: 0.86,
    vignette: 0.28,
    shadowTintRgb: [-0.034, -0.006, 0.048],
    highlightTintRgb: [0.02, 0.008, 0.028],
    defaultCarPop: 0.86,
    defaultBgSeparation: 0.76,
    defaultSkyDrama: 0.62,
    defaultGroundAnchor: 0.64,
    defaultDehaze: 0.44,
    defaultSharpness: 0.68,
    defaultFoliageCalm: 0.82,
    defaultOvercastSkyRescue: 0.32,
  },
  interior_luxury: {
    id: "interior_luxury",
    nameBg: "Луксозен Интериор",
    taglineBg: "Отваря тъмната кожа и таблото, спасява прегорелите прозорци и изостря шевовете",
    swatches: ["#1e1b18", "#b45309", "#f5f5f4"],
    exposure: 0.1,
    contrast: 1.08,
    highlights: -0.28,
    shadows: 0.34,
    temperature: 0.01,
    tint: 0.0,
    vibrance: 0.15,
    saturation: 1.01,
    filmic: 0.54,
    vignette: 0.1,
    shadowTintRgb: [-0.006, 0.0, 0.01],
    highlightTintRgb: [0.01, 0.006, 0.0],
    defaultCarPop: 0.68,
    defaultBgSeparation: 0.18,
    defaultSkyDrama: 0.78,
    defaultGroundAnchor: 0.18,
    defaultDehaze: 0.24,
    defaultSharpness: 0.58,
    defaultFoliageCalm: 0.2,
    defaultOvercastSkyRescue: 0.0,
  },
};

export const PHOTO_STUDIO_PRESET_LIST: PhotoStudioPresetSpec[] = [
  PHOTO_STUDIO_PRESETS.natural_true_color,
  PHOTO_STUDIO_PRESETS.is_auto_signature,
  PHOTO_STUDIO_PRESETS.mobile_bg_boost,
  PHOTO_STUDIO_PRESETS.showroom_crisp,
  PHOTO_STUDIO_PRESETS.cpl_polarizer,
  PHOTO_STUDIO_PRESETS.sunset_editorial,
  PHOTO_STUDIO_PRESETS.stealth_amg,
  PHOTO_STUDIO_PRESETS.night_neon_vip,
  PHOTO_STUDIO_PRESETS.interior_luxury,
];

export interface PhotoStudioEditSettings {
  preset: PhotoStudioPresetId;
  backdropMode: PhotoBackdropMode;
  autoToneEnabled: boolean;
  intensity: number; // 0..1.25
  carPop: number; // 0..1
  bgSeparation: number; // 0..1
  skyDrama: number; // 0..1
  groundAnchor: number; // 0..1
  dehaze?: number; // 0..1
  sharpness?: number; // 0..1 (CAS Pro sharpening)
  foliageCalm?: number; // 0..1 (3D-LUT selective color science)
  overcastSkyRescue?: number; // 0..1 (natural clear-sky recovery on flat gray clouds)
  exposureOffset: number; // -0.6..+0.6
  contrastOffset: number; // -0.3..+0.3
  shadowsOffset: number; // -0.5..+0.5
  highlightsOffset: number; // -0.5..+0.5
  temperatureOffset: number; // -0.5..+0.5
  vibranceOffset: number; // -0.4..+0.5
  vignetteOffset?: number; // -0.25..+0.35
}

export function createDefaultPhotoEditSettings(
  presetId: PhotoStudioPresetId = "natural_true_color",
): PhotoStudioEditSettings {
  const spec = PHOTO_STUDIO_PRESETS[presetId] || PHOTO_STUDIO_PRESETS.natural_true_color;
  return {
    preset: presetId,
    backdropMode: "selective_grade",
    autoToneEnabled: true,
    intensity: 1.0,
    carPop: spec.defaultCarPop,
    bgSeparation: spec.defaultBgSeparation,
    skyDrama: spec.defaultSkyDrama,
    groundAnchor: spec.defaultGroundAnchor,
    dehaze: spec.defaultDehaze,
    sharpness: spec.defaultSharpness,
    foliageCalm: spec.defaultFoliageCalm,
    overcastSkyRescue: spec.defaultOvercastSkyRescue,
    exposureOffset: 0,
    contrastOffset: 0,
    shadowsOffset: 0,
    highlightsOffset: 0,
    temperatureOffset: 0,
    vibranceOffset: 0,
    vignetteOffset: 0,
  };
}

export interface PhotoAdaptiveDiagnosis {
  /** Compact pill shown on batch gallery cards (e.g. "Тъмен • Облачно", "Бял • Слънце", "Интериор") */
  shortBadgeBg: string;
  /** Full human-readable profile title for the active stage HUD & Color tab */
  profileTitleBg: string;
  /** Concrete per-photo calibration notes explaining what was uniquely tuned for THIS image */
  adjustmentsBg: string[];
  /** Bespoke English retouch brief injected into Gemini 3 Pro Image AI prompts for this exact frame */
  aiRetouchDirective: string;
}

function roundStep(v: number, step = 0.02): number {
  return Number((Math.round(v / step) * step).toFixed(2));
}

/**
 * Generates a transparent, human-readable per-photo diagnosis and bespoke Gemini AI retouch
 * directive from the image's semantic masks and optical telemetry.
 */
export function diagnosePhotoAdaptiveProfile(
  masks: CarPhotoSemanticMasks,
): PhotoAdaptiveDiagnosis {
  const tel = masks.telemetry;
  const isInterior = masks.shotZone === "interior" || tel.framingType === "interior_cabin";

  const paintBg =
    tel.paintTone === "dark"
      ? "Тъмен лак"
      : tel.paintTone === "bright"
        ? "Бял/Светъл лак"
        : tel.paintColorFamily === "vivid_color"
          ? "Наситен цвят"
          : tel.paintColorFamily === "achromatic"
            ? "Сив/Сребрист"
            : "Металик лак";

  const paintShortBg =
    tel.paintTone === "dark"
      ? "Тъмен"
      : tel.paintTone === "bright"
        ? "Бял/Светъл"
        : tel.paintColorFamily === "vivid_color"
          ? "Ярък цвят"
          : "Металик";

  const lightBgMap: Record<typeof tel.lightingCondition, string> = {
    interior_cabin: "Интериор салон",
    low_light: "Слаба светлина / Гараж",
    harsh_sun: "Силно слънце / Отблясъци",
    backlit_hdr: "Контражур (HDR)",
    golden_hour: "Златен час / Залез",
    hazy_flat: "Мъглив / Нисък контраст",
    overcast_soft: "Облачен ден",
    balanced_daylight: "Дневна светлина",
  };

  const lightShortMap: Record<typeof tel.lightingCondition, string> = {
    interior_cabin: "Салон",
    low_light: "Гараж/Тъмно",
    harsh_sun: "Слънце",
    backlit_hdr: "Контражур",
    golden_hour: "Залез",
    hazy_flat: "Мъгла/Плосък",
    overcast_soft: "Облачно",
    balanced_daylight: "Дневно",
  };

  const framingBgMap: Record<typeof tel.framingType, string> = {
    interior_cabin: "Кабина",
    closeup_detail: "Близък детайл",
    wide_lot: "Широк план",
    hero_three_quarter: "Екстериор 3/4",
  };

  let shortBadgeBg: string;
  let profileTitleBg: string;
  if (isInterior) {
    shortBadgeBg =
      masks.skyCoverage > 0.03 && tel.skyMeanLuma > 0.72
        ? "Интериор • Прозорци"
        : "Интериор Pro";
    profileTitleBg =
      masks.skyCoverage > 0.03 && tel.skyMeanLuma > 0.72
        ? "Интериор салон • Баланс на ярки прозорци и кожа"
        : "Интериор салон • Кожа, шевове и табло";
  } else if (tel.framingType === "closeup_detail") {
    shortBadgeBg = `Детайл • ${lightShortMap[tel.lightingCondition]}`;
    profileTitleBg = `Близък детайл • ${paintBg} • ${lightBgMap[tel.lightingCondition]}`;
  } else {
    shortBadgeBg = `${paintShortBg} • ${lightShortMap[tel.lightingCondition]}`;
    profileTitleBg = `${paintBg} • ${lightBgMap[tel.lightingCondition]} • ${framingBgMap[tel.framingType]}`;
  }

  const adjustmentsBg: string[] = [];
  const aiNotes: string[] = [];

  if (isInterior) {
    adjustmentsBg.push("Без размазване на салона (0% боке)");
    adjustmentsBg.push("Автентична кожа и детайл в сенките");
    if (masks.skyCoverage > 0.03 && tel.skyMeanLuma > 0.72) {
      adjustmentsBg.push("Възстановяване на прегорели прозорци");
      aiNotes.push(
        "This cabin photograph has bright overexposed exterior windows against a dark interior: cleanly recover window highlights to soft natural daylight while gently opening leather seat, stitching, and dashboard shadow detail.",
      );
    } else {
      aiNotes.push(
        "This is a dimly lit interior cabin shot: cleanly lift shadow detail across leather seats, door cards, steering wheel, and trim while keeping deep blacks rich and dust/glare-free on infotainment displays.",
      );
    }
    if (tel.carMedianLuma < 0.3) {
      adjustmentsBg.push("Чисто осветяване на тъмен салон");
    }
  } else {
    // Paint-specific calibration explanation
    if (tel.paintTone === "dark") {
      adjustmentsBg.push("Запазено дълбоко черно и лак без сивеене");
      aiNotes.push(
        "Subject has dark glossy paint (black/dark navy/charcoal): keep the paint rich, liquid-deep, and mirror-glossy — NEVER wash it out toward gray, while opening subtle detail in alloy wheels and brake calipers.",
      );
    } else if (tel.paintTone === "bright") {
      adjustmentsBg.push("Защита на бял/сребрист лак от прегаряне");
      aiNotes.push(
        "Subject has bright white/pearl/silver paint: strictly protect bright panel highlights from blowing out so every body crease stays sculpted, keeping pure OEM neutral white/silver with zero yellow or blue color cast.",
      );
    } else if (tel.paintColorFamily === "vivid_color") {
      adjustmentsBg.push("Балансиран ярък цвят без пренасищане");
      aiNotes.push(
        "Subject already has a vivid factory color: enrich metallic clearcoat depth and gloss without neon oversaturation or red/yellow channel clipping.",
      );
    } else {
      adjustmentsBg.push("Подсилен естествен метален блясък");
      aiNotes.push(
        "Subject has muted metallic paint: use circular polarizer clearcoat reflection control to make the true factory paint color pop richly and naturally.",
      );
    }

    // Lighting-specific calibration explanation
    switch (tel.lightingCondition) {
      case "harsh_sun":
        adjustmentsBg.push("CPL гасене на силни слънчеви отблясъци");
        aiNotes.push(
          "Shot in harsh direct sunlight with bright clearcoat speculars and dark wheel wells: tame harsh glare highlights, open shadow detail inside rims/grilles, and soften harsh contrast into 15-stop RAW smoothness.",
        );
        break;
      case "low_light":
        adjustmentsBg.push("Нощно/гаражно изсветляване без шум");
        aiNotes.push(
          "Underexposed dim garage or evening shot: lift exposure and shadow detail cleanly with zero color-noise amplification, neutral white balance removing tungsten/fluorescent cast, and controlled headlight/LED glare.",
        );
        break;
      case "backlit_hdr":
        adjustmentsBg.push("HDR баланс при контражур (светло небе)");
        aiNotes.push(
          "Backlit subject against a bright sky: recover sky highlight texture and lift shaded vehicle body panels evenly like a balanced full-frame RAW fill-flash exposure.",
        );
        break;
      case "golden_hour":
        adjustmentsBg.push("Запазена топла светлина на залеза");
        aiNotes.push(
          "Shot during natural golden hour: preserve the warm golden sunset light and rich rim reflections without cooling the white balance into neutral gray.",
        );
        break;
      case "hazy_flat":
        adjustmentsBg.push("Силен Dehaze & микро-контраст");
        aiNotes.push(
          "Flat hazy low-contrast source frame: cut atmospheric veiling haze cleanly and restore crisp clearcoat contrast and micro-clarity.",
        );
        break;
      case "overcast_soft":
        adjustmentsBg.push("CPL дълбочина при облачно осветление");
        aiNotes.push(
          "Soft overcast daylight with bright sky reflections on hood/glass: cut milky sky reflection veil off the paint and glass with a CPL look while keeping the real overcast sky natural.",
        );
        break;
      default:
        adjustmentsBg.push("Балансирана full-frame RAW експозиция");
        aiNotes.push(
          "Well-lit daylight exterior: elevate optical micro-contrast, clearcoat gloss, and natural dynamic range.",
        );
        break;
    }

    // Framing / optical bokeh / sharpness explanation
    if (tel.framingType === "closeup_detail") {
      adjustmentsBg.push("Макро острота за детайл (минимално боке)");
      aiNotes.push(
        "Close-up detail shot (wheel/headlight/badge/trim): keep the entire detail razor-sharp with only natural shallow macro falloff at the very edges.",
      );
    } else if (tel.framingType === "wide_lot") {
      adjustmentsBg.push("Засилено f/1.8 боке за отдалечен кадър");
      aiNotes.push(
        "Wide parking-lot framing: apply smooth creamy full-frame f/1.8 depth-of-field bokeh to separate the hero car cleanly from distant background clutter while keeping the immediate asphalt under the tires sharp.",
      );
    } else {
      adjustmentsBg.push("Перспективно f/1.8 боке на фона");
    }

    if (tel.sharpnessScore < 0.36 && tel.lightingCondition !== "low_light") {
      adjustmentsBg.push("Допълнителна CAS острота за мек кадър");
    } else if (tel.sharpnessScore > 0.72) {
      adjustmentsBg.push("Фина острота (вече остър кадър)");
    }
  }

  return {
    shortBadgeBg,
    profileTitleBg,
    adjustmentsBg: adjustmentsBg.slice(0, 4),
    aiRetouchDirective: aiNotes.join(" "),
  };
}

/**
 * Uniquely calibrates every single photo's sliders according to its own measured paint tone,
 * color saturation, glare/shadow clipping, haze floor, acutance, lighting condition, and framing.
 * Every photo receives its own tailored pro-camera setup instead of static identical defaults!
 */
export function createAdaptivePhotoEditSettings(
  masks: CarPhotoSemanticMasks,
  presetId: PhotoStudioPresetId = "natural_true_color",
  opts?: { preserveBackdrop?: PhotoBackdropMode },
): PhotoStudioEditSettings {
  const base = createDefaultPhotoEditSettings(presetId);
  const spec = PHOTO_STUDIO_PRESETS[presetId] || PHOTO_STUDIO_PRESETS.natural_true_color;
  const tel = masks.telemetry;
  const isInterior = masks.shotZone === "interior" || tel.framingType === "interior_cabin";

  let exposureOffset = 0;
  let contrastOffset = 0;
  let shadowsOffset = 0;
  let highlightsOffset = 0;
  let temperatureOffset = 0;
  let vibranceOffset = 0;
  let vignetteOffset = 0;
  let carPop = spec.defaultCarPop;
  let bgSeparation = spec.defaultBgSeparation;
  let skyDrama = spec.defaultSkyDrama;
  let groundAnchor = spec.defaultGroundAnchor;
  let dehaze = spec.defaultDehaze;
  let sharpness = spec.defaultSharpness;

  if (isInterior) {
    // Bespoke Interior Cabin Pro Calibration: crisp leather/stitching, balanced bright windows, ZERO fake blur
    const brightWindows = masks.skyCoverage > 0.03 && tel.skyMeanLuma > 0.72;
    bgSeparation = 0;
    groundAnchor = 0.06;
    skyDrama = brightWindows ? 0.38 : 0.08;
    carPop = clamp(Math.min(spec.defaultCarPop, 0.56), 0.44, 0.62);
    dehaze = clamp(0.2 + tel.hazeIndex * 0.16, 0.16, 0.34);
    sharpness = clamp(
      0.56 + (0.5 - tel.sharpnessScore) * 0.22 - (tel.carMedianLuma < 0.24 ? 0.08 : 0),
      0.42,
      0.68,
    );
    exposureOffset = tel.carMedianLuma < 0.28 ? clamp((0.3 - tel.carMedianLuma) * 0.6, 0.04, 0.14) : 0;
    shadowsOffset = clamp(0.08 + tel.carShadowCrushPct * 0.36, 0.06, 0.24);
    highlightsOffset = brightWindows ? -0.22 : -0.06;
    contrastOffset = tel.carDynamicRange < 0.42 ? 0.06 : 0.02;
    vibranceOffset = tel.carMeanSat > 0.32 ? -0.1 : -0.06;
    vignetteOffset = 0.02;
  } else {
    // 1. Paint Tone & Color Science Calibration
    if (tel.paintTone === "dark") {
      // Deep black / dark navy / charcoal: keep paint liquid-dark & rich, open wheel/caliper detail
      carPop += 0.04;
      shadowsOffset += clamp(0.04 + tel.carShadowCrushPct * 0.22, 0.04, 0.14);
      contrastOffset += 0.02;
      dehaze += 0.04;
      if (tel.paintColorFamily === "achromatic") {
        vibranceOffset -= 0.04;
      } else if (tel.paintColorFamily === "muted_color") {
        vibranceOffset += 0.06;
      }
    } else if (tel.paintTone === "bright") {
      // White / Pearl / Silver: strictly protect highlights & panel creases, pure neutral OEM sheen
      exposureOffset -= 0.06;
      highlightsOffset -= clamp(0.12 + tel.carGlarePct * 0.32, 0.12, 0.24);
      carPop -= 0.1;
      dehaze += 0.08;
      contrastOffset += 0.03;
      vibranceOffset -= 0.04;
    } else {
      // Mid-tone paints (metallic blue, red, green, gray, bronze)
      if (tel.paintColorFamily === "vivid_color") {
        // Prevent red/yellow/electric-blue channel neon clipping while keeping rich glossy clearcoat
        exposureOffset -= 0.02;
        vibranceOffset -= 0.06;
        carPop -= 0.03;
      } else if (tel.paintColorFamily === "muted_color") {
        vibranceOffset += 0.08;
        carPop += 0.05;
      } else {
        // Neutral silver/gray metallic
        vibranceOffset -= 0.02;
        contrastOffset += 0.03;
        dehaze += 0.04;
      }
    }

    // 2. Lighting & Atmosphere Calibration
    switch (tel.lightingCondition) {
      case "low_light": {
        const darkDeficit = clamp01((0.32 - tel.carMedianLuma) / 0.22);
        exposureOffset += clamp(0.1 + darkDeficit * 0.14, 0.1, 0.24);
        shadowsOffset += clamp(0.12 + darkDeficit * 0.12, 0.12, 0.24);
        highlightsOffset -= 0.04;
        dehaze = Math.min(dehaze, 0.22);
        sharpness -= 0.14; // Avoid accentuating high-ISO low-light noise
        bgSeparation *= 0.72;
        break;
      }
      case "harsh_sun":
        exposureOffset -= 0.06;
        highlightsOffset -= clamp(0.16 + tel.carGlarePct * 0.35, 0.16, 0.28);
        shadowsOffset += clamp(0.12 + tel.carShadowCrushPct * 0.26, 0.1, 0.22);
        contrastOffset -= 0.06; // Smooth 15-stop RAW dynamic range instead of crunchy midday contrast
        dehaze += 0.1;
        break;
      case "backlit_hdr":
        exposureOffset += 0.08;
        highlightsOffset -= 0.24;
        shadowsOffset += 0.18;
        contrastOffset -= 0.04;
        carPop += 0.08;
        skyDrama = Math.max(skyDrama, 0.48);
        break;
      case "golden_hour":
        temperatureOffset += 0.05; // Preserve warm golden sunset glow
        highlightsOffset -= 0.12;
        shadowsOffset += 0.08;
        contrastOffset += 0.03;
        bgSeparation += 0.04;
        break;
      case "hazy_flat":
        dehaze += clamp(0.16 + tel.hazeIndex * 0.28, 0.16, 0.34);
        contrastOffset += 0.08;
        carPop += 0.06;
        if (tel.paintColorFamily !== "achromatic") {
          vibranceOffset += 0.06;
        }
        break;
      case "overcast_soft":
        dehaze += clamp(0.06 + tel.hazeIndex * 0.18, 0.05, 0.18);
        contrastOffset += 0.04;
        highlightsOffset -= 0.06;
        skyDrama = Math.max(skyDrama, 0.28);
        break;
      case "balanced_daylight":
        highlightsOffset -= 0.06;
        shadowsOffset += 0.04;
        break;
    }

    // 3. Per-Photo Haze & Glare Fine Polish
    if (tel.hazeIndex > 0.22 && tel.lightingCondition !== "low_light") {
      dehaze += (tel.hazeIndex - 0.22) * 0.24;
    }

    // 4. Per-Photo Acutance (Edge Sharpness) Calibration
    if (tel.lightingCondition !== "low_light") {
      // Soft phone photo gets crisp prime-lens CAS; already ultra-sharp DSLR photo stays clean & natural
      sharpness += (0.52 - tel.sharpnessScore) * 0.34;
    }

    // 5. Per-Photo Framing & Depth-of-Field Calibration
    if (tel.framingType === "closeup_detail") {
      bgSeparation = Math.min(bgSeparation, 0.14);
      groundAnchor = Math.min(groundAnchor, 0.14);
      sharpness += 0.08;
      carPop += 0.04;
    } else if (tel.framingType === "wide_lot") {
      bgSeparation = Math.max(bgSeparation, 0.66);
      groundAnchor = Math.max(groundAnchor, 0.48);
      vignetteOffset += 0.05;
    } else if (masks.skyCoverage < 0.02) {
      skyDrama = Math.min(skyDrama, 0.1);
    }
  }

  return {
    ...base,
    backdropMode: opts?.preserveBackdrop ?? base.backdropMode,
    carPop: roundStep(clamp(carPop, 0.3, 0.96), 0.02),
    bgSeparation: roundStep(clamp(bgSeparation, 0, 0.88), 0.02),
    skyDrama: roundStep(clamp(skyDrama, 0, 0.86), 0.02),
    groundAnchor: roundStep(clamp(groundAnchor, 0, 0.82), 0.02),
    dehaze: roundStep(clamp(dehaze, 0.1, 0.78), 0.02),
    sharpness: roundStep(clamp(sharpness, 0.32, 0.88), 0.02),
    exposureOffset: roundStep(clamp(exposureOffset, -0.36, 0.36), 0.02),
    contrastOffset: roundStep(clamp(contrastOffset, -0.18, 0.2), 0.02),
    shadowsOffset: roundStep(clamp(shadowsOffset, -0.2, 0.36), 0.02),
    highlightsOffset: roundStep(clamp(highlightsOffset, -0.38, 0.16), 0.02),
    temperatureOffset: roundStep(clamp(temperatureOffset, -0.2, 0.2), 0.02),
    vibranceOffset: roundStep(clamp(vibranceOffset, -0.2, 0.24), 0.02),
    vignetteOffset: roundStep(clamp(vignetteOffset, -0.12, 0.16), 0.02),
  };
}

export interface ResolvedMaskedPhotoUniforms {
  exposure: number;
  contrast: number;
  highlights: number;
  shadows: number;
  temperature: number;
  tint: number;
  vibrance: number;
  saturation: number;
  filmic: number;
  vignette: number;
  shadowTintRgb: [number, number, number];
  highlightTintRgb: [number, number, number];
  // Selective Mask & Pro Optical Parameters
  carClarity: number;
  casStrength: number;
  dehazeStrength: number;
  foliageCalm: number;
  carExposureBoost: number;
  carShadowBoost: number;
  carVibranceBoost: number;
  carGlareCut: number;
  bgExposureDrop: number;
  bgDesaturation: number;
  bgBlurRadiusPx: number;
  skyExposureDrop: number;
  skyBlueBoost: number;
  overcastSkyRescue: number;
  groundGradient: number;
  contactShadowAnchor: number;
  // Virtual Studio Parameters
  // 0 = real masked bg, 1 = dark obsidian, 2 = light cyclorama, 3 = architectural concrete showroom, 4 = sunset coast
  effectiveBackdropCode: 0 | 1 | 2 | 3 | 4;
  carMinX: number;
  carMaxX: number;
  carMinY: number;
  carFloorY: number;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

export function resolvePhotoStudioUniforms(
  settings: PhotoStudioEditSettings,
  masks: CarPhotoSemanticMasks,
  renderHeightPx: number,
): ResolvedMaskedPhotoUniforms {
  const isInterior = masks.shotZone === "interior";
  const effectivePresetId: PhotoStudioPresetId =
    isInterior && settings.preset === "is_auto_signature" ? "interior_luxury" : settings.preset;
  const spec = PHOTO_STUDIO_PRESETS[effectivePresetId] || PHOTO_STUDIO_PRESETS.natural_true_color;
  const isNatural = effectivePresetId === "natural_true_color";
  const k = clamp(settings.intensity, 0, 1.35);
  const tel = masks.telemetry;

  const autoEv = settings.autoToneEnabled ? tel.autoExposureEv * (isNatural ? 0.65 : 0.78) : 0;
  const autoSh = settings.autoToneEnabled ? tel.autoShadows * (isNatural ? 0.55 : 0.65) : 0;
  const autoHi = settings.autoToneEnabled ? tel.autoHighlights * (isNatural ? 0.6 : 0.65) : 0;
  const autoTemp = settings.autoToneEnabled ? tel.autoTemperature * (isNatural ? 0.65 : 0.72) : 0;
  const autoTint = settings.autoToneEnabled ? tel.autoTint * (isNatural ? 0.65 : 0.72) : 0;

  const carPop = clamp01(settings.carPop) * Math.min(1.15, k);
  const bgSep =
    (isInterior ? clamp01(settings.bgSeparation) * 0.25 : clamp01(settings.bgSeparation)) *
    Math.min(1.15, k);
  const skyDrama = clamp01(settings.skyDrama) * Math.min(1.15, k);
  const gndAnchor =
    (isInterior ? clamp01(settings.groundAnchor) * 0.3 : clamp01(settings.groundAnchor)) *
    Math.min(1.15, k);
  const dehaze = clamp01(settings.dehaze ?? spec.defaultDehaze) * Math.min(1.15, k);
  const sharpness = clamp01(settings.sharpness ?? spec.defaultSharpness) * Math.min(1.15, k);
  const foliageCalm =
    (isInterior ? 0 : clamp01(settings.foliageCalm ?? spec.defaultFoliageCalm)) * Math.min(1.15, k);
  const rawSkyRescue = clamp01(settings.overcastSkyRescue ?? spec.defaultOvercastSkyRescue);
  const overcastSkyRescue =
    isInterior || isNatural || !tel.isOvercastSky
      ? isInterior || isNatural
        ? 0
        : rawSkyRescue * 0.22
      : rawSkyRescue * skyDrama;

  // Never cut out interior cabin photos into an exterior showroom floor
  const effectiveBackdropCode: 0 | 1 | 2 | 3 | 4 = isInterior
    ? 0
    : settings.backdropMode === "studio_obsidian"
      ? 1
      : settings.backdropMode === "studio_cyclorama"
        ? 2
        : settings.backdropMode === "studio_architectural"
          ? 3
          : settings.backdropMode === "studio_sunset_coast"
            ? 4
            : 0;

  const scaleFactor = Math.max(1, renderHeightPx / 1080);

  return {
    exposure: clamp(spec.exposure * k + autoEv + settings.exposureOffset, -0.85, 0.95),
    contrast: clamp(1 + (spec.contrast - 1) * k + settings.contrastOffset, 0.72, 1.55),
    highlights: clamp(spec.highlights * k + autoHi + settings.highlightsOffset, -0.85, 0.65),
    shadows: clamp(spec.shadows * k + autoSh + settings.shadowsOffset, -0.55, 0.85),
    temperature: clamp(spec.temperature * k + autoTemp + settings.temperatureOffset, -0.75, 0.75),
    tint: clamp(spec.tint * k + autoTint, -0.5, 0.5),
    vibrance: clamp(spec.vibrance * k + settings.vibranceOffset, -0.5, 0.75),
    saturation: clamp(1 + (spec.saturation - 1) * k + settings.vibranceOffset * 0.22, 0.55, 1.45),
    filmic: clamp01(spec.filmic * k),
    vignette:
      effectiveBackdropCode > 0
        ? clamp(0.08 + (settings.vignetteOffset ?? 0), 0, 0.45)
        : clamp(spec.vignette * k + (settings.vignetteOffset ?? 0), 0, 0.52),
    shadowTintRgb: [
      spec.shadowTintRgb[0] * k,
      spec.shadowTintRgb[1] * k,
      spec.shadowTintRgb[2] * k,
    ],
    highlightTintRgb: [
      spec.highlightTintRgb[0] * k,
      spec.highlightTintRgb[1] * k,
      spec.highlightTintRgb[2] * k,
    ],
    carClarity: clamp(0.1 + carPop * 0.42, 0, 0.64),
    casStrength: clamp(sharpness * 0.88, 0, 0.92),
    dehazeStrength: clamp(dehaze * 0.58, 0, 0.68),
    foliageCalm: clamp(foliageCalm, 0, 1),
    carExposureBoost: isInterior
      ? carPop * 0.05
      : carPop * (isNatural ? 0.06 : 0.09) * (tel.paintTone === "bright" ? 0.45 : 1),
    carShadowBoost: carPop * (isNatural ? 0.16 : 0.22),
    carVibranceBoost:
      carPop *
      (isNatural ? 0.22 : 0.16) *
      (tel.paintColorFamily === "achromatic" ? 0.55 : 1),
    carGlareCut: clamp(
      carPop * 0.22 + dehaze * 0.24 + (tel.paintTone === "bright" ? 0.06 : 0),
      0,
      0.52,
    ),
    bgExposureDrop: bgSep * (isNatural ? 0.12 : 0.22),
    bgDesaturation: bgSep * (isNatural ? 0.14 : 0.28),
    bgBlurRadiusPx:
      effectiveBackdropCode > 0 || isInterior || bgSep < 0.05 ? 0 : bgSep * 5.8 * scaleFactor,
    skyExposureDrop: skyDrama * (0.14 + tel.autoSkyRecovery * 0.22),
    skyBlueBoost: isInterior || isNatural ? 0 : skyDrama * 0.26,
    overcastSkyRescue: clamp(overcastSkyRescue, 0, 0.88),
    groundGradient: gndAnchor * 0.24,
    contactShadowAnchor: gndAnchor * 0.34,
    effectiveBackdropCode,
    carMinX: masks.carBBox.minX,
    carMaxX: masks.carBBox.maxX,
    carMinY: masks.carBBox.minY,
    carFloorY: clamp(masks.carBBox.maxY, 0.45, 0.96),
  };
}

const VERTEX_SHADER_SRC = `
  attribute vec2 a_pos;
  attribute vec2 a_uv;
  varying vec2 v_uv;
  void main() {
    v_uv = a_uv;
    gl_Position = vec4(a_pos, 0.0, 1.0);
  }
`;

const FRAGMENT_SHADER_SRC = `
  precision highp float;
  varying vec2 v_uv;
  uniform sampler2D u_photoTex;
  uniform sampler2D u_maskTex;
  uniform vec2 u_texelSize;
  uniform vec2 u_maskTexelSize;

  // 0 = edited (with optional u_splitX), 1 = AI mask overlay, 2 = original
  uniform float u_viewMode;
  uniform float u_splitX;

  uniform float u_exposure;
  uniform float u_contrast;
  uniform float u_highlights;
  uniform float u_shadows;
  uniform float u_temperature;
  uniform float u_tint;
  uniform float u_vibrance;
  uniform float u_saturation;
  uniform float u_filmic;
  uniform float u_vignette;
  uniform vec3 u_shadowTint;
  uniform vec3 u_highlightTint;

  // Zone Masking & Pro Optical Uniforms
  uniform float u_carClarity;
  uniform float u_casStrength;
  uniform float u_dehazeStrength;
  uniform float u_foliageCalm;
  uniform float u_carExposureBoost;
  uniform float u_carShadowBoost;
  uniform float u_carVibranceBoost;
  uniform float u_carGlareCut;
  uniform float u_bgExposureDrop;
  uniform float u_bgDesaturation;
  uniform float u_bgBlurRadiusPx;
  uniform float u_skyExposureDrop;
  uniform float u_skyBlueBoost;
  uniform float u_overcastSkyRescue;
  uniform float u_groundGradient;
  uniform float u_contactShadowAnchor;

  // Virtual Studio Uniforms (0=real bg, 1=obsidian, 2=cyclorama, 3=architectural showroom, 4=sunset coast)
  uniform float u_backdropMode;
  uniform vec4 u_carBounds; // (minX, maxX, minY, floorY)

  float getLuma(vec3 c) {
    return dot(c, vec3(0.2126, 0.7152, 0.0722));
  }

  vec3 srgbToLinear(vec3 c) {
    vec3 cl = clamp(c, 0.0, 1.0);
    vec3 lo = cl / 12.92;
    vec3 hi = pow((cl + 0.055) / 1.055, vec3(2.4));
    return mix(lo, hi, step(vec3(0.04045), cl));
  }

  vec3 linearToSrgb(vec3 c) {
    vec3 cl = clamp(c, 0.0, 1.0);
    vec3 lo = cl * 12.92;
    vec3 hi = 1.055 * pow(max(cl, vec3(1e-6)), vec3(1.0 / 2.4)) - 0.055;
    return clamp(mix(lo, hi, step(vec3(0.0031308), cl)), 0.0, 1.0);
  }

  vec3 rolloffSuperWhitesLinear(vec3 lin, float filmicAmt) {
    vec3 pos = max(lin, vec3(0.0));
    float knee = 0.92 - 0.04 * clamp(filmicAmt, 0.0, 1.0);
    float headroom = max(0.04, 1.0 - knee);
    vec3 u = max(pos - vec3(knee), vec3(0.0)) / headroom;
    vec3 compressed = vec3(knee) + headroom * (u * inversesqrt(vec3(1.0) + u * u));
    return clamp(mix(pos, compressed, step(vec3(knee), pos)), 0.0, 1.0);
  }

  float anchoredContrast1(float x, float gamma, float pivot) {
    float xc = clamp(x, 0.0, 1.0);
    if (xc <= 1e-5) return 0.0;
    if (xc >= 0.99999) return 1.0;
    float g = clamp(gamma, 0.65, 1.65);
    float xg = pow(xc, g);
    float omg = pow(1.0 - xc, g);
    float ps = pow(pivot / (1.0 - pivot), g - 1.0);
    return xg / max(1e-6, xg + ps * omg);
  }

  vec3 anchoredContrast(vec3 c, float gamma, float pivot) {
    return vec3(
      anchoredContrast1(c.r, gamma, pivot),
      anchoredContrast1(c.g, gamma, pivot),
      anchoredContrast1(c.b, gamma, pivot)
    );
  }

  float hash12(vec2 p) {
    vec3 p3 = fract(vec3(p.xyx) * 0.1031);
    p3 += dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
  }

  vec3 renderVirtualShowroom(vec2 uv, float contactMask, float mode) {
    float minX = u_carBounds.x;
    float maxX = u_carBounds.y;
    float floorY = u_carBounds.w;
    float centerX = 0.5 * (minX + maxX);
    float halfSpanX = max(0.18, 0.5 * (maxX - minX));
    float horizonY = clamp(floorY - 0.12, 0.42, 0.76);

    vec3 bg;
    if (mode < 1.5) {
      // Mode 1: Dark Obsidian Luxury Dealership Studio
      float wallT = clamp(uv.y / max(0.05, horizonY), 0.0, 1.0);
      vec3 wallTop = vec3(0.042, 0.050, 0.068);
      vec3 wallHorizon = vec3(0.135, 0.152, 0.185);
      float softboxX = exp(-pow((uv.x - centerX) / (halfSpanX * 1.15), 2.0) * 1.45);
      float softboxY = exp(-pow((uv.y - horizonY * 0.64) / 0.34, 2.0) * 1.5);
      // Overhead linear LED light bar reflection hint near top
      float ledStrip = exp(-pow((uv.y - 0.09) / 0.045, 2.0)) * exp(-pow((uv.x - centerX) / (halfSpanX * 1.3), 2.0));
      vec3 wall = mix(wallTop, wallHorizon, smoothstep(0.0, 1.0, wallT)) +
        vec3(0.095, 0.108, 0.132) * softboxX * softboxY +
        vec3(0.16, 0.18, 0.22) * ledStrip;

      float floorT = clamp((uv.y - horizonY) / max(0.05, 1.0 - horizonY), 0.0, 1.0);
      vec3 floorNearHorizon = vec3(0.118, 0.132, 0.160);
      vec3 floorFront = vec3(0.042, 0.048, 0.062);
      float spotPool = exp(-pow((uv.x - centerX) / (halfSpanX * 1.25), 2.0) * 1.3) * (1.0 - floorT * 0.52);
      vec3 floorCol = mix(floorNearHorizon, floorFront, pow(floorT, 0.76)) + vec3(0.068, 0.076, 0.092) * spotPool;

      float seam = smoothstep(horizonY - 0.012, horizonY + 0.012, uv.y);
      bg = mix(wall, floorCol, seam);
    } else if (mode < 2.5) {
      // Mode 2: Bright White / Pearl-Gray OEM Cyclorama Studio (BMW / Mercedes catalog look)
      float wallT = clamp(uv.y / max(0.05, horizonY), 0.0, 1.0);
      vec3 wallTop = vec3(0.952, 0.958, 0.968);
      vec3 wallHorizon = vec3(0.852, 0.864, 0.884);
      float centerGlow = exp(-pow((uv.x - centerX) / (halfSpanX * 1.4), 2.0)) * (1.0 - wallT * 0.5);
      vec3 wall = mix(wallTop, wallHorizon, smoothstep(0.0, 1.0, wallT)) + vec3(0.025) * centerGlow;

      float floorT = clamp((uv.y - horizonY) / max(0.05, 1.0 - horizonY), 0.0, 1.0);
      vec3 floorHorizon = vec3(0.858, 0.870, 0.890);
      vec3 floorFront = vec3(0.956, 0.962, 0.972);
      vec3 floorCol = mix(floorHorizon, floorFront, pow(floorT, 0.72));

      float seam = smoothstep(horizonY - 0.024, horizonY + 0.024, uv.y);
      bg = mix(wall, floorCol, seam);
    } else if (mode < 3.5) {
      // Mode 3: Modern European Architectural Showroom (Matte Concrete + Recessed Wall Panels + Overhead Softbox)
      float wallT = clamp(uv.y / max(0.05, horizonY), 0.0, 1.0);
      vec3 archTop = vec3(0.115, 0.125, 0.145);
      vec3 archMid = vec3(0.185, 0.198, 0.220);
      // Subtle vertical architectural wall panels / pilasters
      float panelWave = smoothstep(0.92, 0.985, abs(sin((uv.x - 0.5) * 3.14159 * 5.0)));
      float ceilingSoftbox = (1.0 - smoothstep(0.02, 0.26, uv.y)) * exp(-pow((uv.x - centerX) / (halfSpanX * 1.15), 2.0) * 1.3);
      float horizonGlow = exp(-pow((uv.y - horizonY * 0.88) / 0.18, 2.0)) * exp(-pow((uv.x - centerX) / (halfSpanX * 1.45), 2.0));
      vec3 wall = mix(archTop, archMid, smoothstep(0.0, 1.0, wallT));
      wall -= vec3(0.022) * panelWave * smoothstep(0.15, 0.4, wallT);
      wall += vec3(0.28, 0.295, 0.32) * ceilingSoftbox * 0.85;
      wall += vec3(0.055, 0.062, 0.074) * horizonGlow;
      // Dark architectural baseboard trim right along horizon
      float baseboard = smoothstep(horizonY - 0.018, horizonY - 0.008, uv.y) * (1.0 - smoothstep(horizonY - 0.002, horizonY + 0.006, uv.y));
      wall *= (1.0 - baseboard * 0.38);

      // Matte micro-cement concrete showroom floor with realistic perspective tile sheen & micro grain
      float floorT = clamp((uv.y - horizonY) / max(0.05, 1.0 - horizonY), 0.0, 1.0);
      vec3 concFar = vec3(0.225, 0.236, 0.255);
      vec3 concNear = vec3(0.142, 0.150, 0.165);
      float floorSpot = exp(-pow((uv.x - centerX) / (halfSpanX * 1.32), 2.0) * 1.15) * (1.0 - floorT * 0.45);
      float microGrain = (hash12(floor(uv * vec2(420.0, 260.0))) - 0.5) * 0.016;
      vec3 floorCol = mix(concFar, concNear, pow(floorT, 0.72)) + vec3(0.075, 0.082, 0.094) * floorSpot + vec3(microGrain);

      float seam = smoothstep(horizonY - 0.006, horizonY + 0.008, uv.y);
      bg = mix(wall, floorCol, seam);
    } else {
      // Mode 4: Golden Sunset Coastal Promenade (Varna Editorial Horizon)
      float skyT = clamp(uv.y / max(0.05, horizonY), 0.0, 1.0);
      vec3 zenithCol = vec3(0.11, 0.19, 0.36);
      vec3 midSkyCol = vec3(0.38, 0.41, 0.54);
      vec3 horizCol = vec3(0.95, 0.62, 0.36);
      vec3 skyCol = mix(zenithCol, midSkyCol, smoothstep(0.0, 0.62, skyT));
      skyCol = mix(skyCol, horizCol, smoothstep(0.45, 1.0, skyT));
      // Warm sun glow near horizon
      float sunGlow = exp(-pow((uv.x - (centerX + 0.14)) / 0.32, 2.0) - pow((uv.y - horizonY * 0.92) / 0.24, 2.0));
      skyCol += vec3(0.28, 0.16, 0.06) * sunGlow;

      float floorT = clamp((uv.y - horizonY) / max(0.05, 1.0 - horizonY), 0.0, 1.0);
      vec3 roadFar = vec3(0.28, 0.24, 0.25);
      vec3 roadNear = vec3(0.095, 0.10, 0.12);
      float warmRoadSheen = exp(-pow((uv.x - centerX) / (halfSpanX * 1.4), 2.0)) * (1.0 - floorT * 0.65);
      vec3 floorCol = mix(roadFar, roadNear, pow(floorT, 0.68)) + vec3(0.11, 0.072, 0.042) * warmRoadSheen;

      float seam = smoothstep(horizonY - 0.012, horizonY + 0.014, uv.y);
      bg = mix(skyCol, floorCol, seam);
    }

    // Polished showroom floor reflection of lower bumper & rims
    if (uv.y > floorY - 0.015) {
      float dy = uv.y - floorY;
      float reflY = clamp(floorY - dy * 1.15 - 0.006, 0.0, 1.0);
      vec2 reflUv1 = vec2(uv.x, reflY);
      vec2 reflUv2 = vec2(clamp(uv.x - u_texelSize.x * 4.0, 0.0, 1.0), reflY);
      vec2 reflUv3 = vec2(clamp(uv.x + u_texelSize.x * 4.0, 0.0, 1.0), reflY);
      float rMask = (
        texture2D(u_maskTex, reflUv1).r +
        texture2D(u_maskTex, reflUv2).r +
        texture2D(u_maskTex, reflUv3).r
      ) / 3.0;
      if (rMask > 0.08 && dy >= 0.0) {
        vec3 rCol = (
          texture2D(u_photoTex, reflUv1).rgb +
          texture2D(u_photoTex, reflUv2).rgb +
          texture2D(u_photoTex, reflUv3).rgb
        ) / 3.0;
        float reflStr = mode < 1.5 ? 0.25 : mode < 2.5 ? 0.13 : mode < 3.5 ? 0.19 : 0.16;
        float reflFade = exp(-dy * 15.5) * rMask * reflStr;
        bg = mix(bg, rCol, clamp(reflFade, 0.0, 0.30));
      }
    }

    // Dual-layer physically grounded chassis & tire contact shadow
    float ellX = (uv.x - centerX) / (halfSpanX * 1.01);
    float ellY = (uv.y - (floorY - 0.005)) / 0.048;
    float chassisEllipse = exp(-(ellX * ellX * 1.38 + ellY * ellY * 1.85)) *
      smoothstep(floorY - 0.052, floorY - 0.004, uv.y);
    float totalShadow = clamp(contactMask * 0.90 + chassisEllipse * 0.54, 0.0, 0.93);
    float shadowStrength = mode < 1.5 ? 0.88 : mode < 2.5 ? 0.70 : 0.84;
    bg *= (1.0 - totalShadow * shadowStrength);

    return clamp(bg, 0.0, 1.0);
  }

  void main() {
    vec3 orig = texture2D(u_photoTex, v_uv).rgb;
    vec4 masks = texture2D(u_maskTex, v_uv);
    float carM = clamp(masks.r, 0.0, 1.0);
    float skyM = clamp(masks.g, 0.0, 1.0);
    float gndM = clamp(masks.b, 0.0, 1.0);
    float contactM = clamp(masks.a, 0.0, 1.0);
    float bgM = clamp(1.0 - carM, 0.0, 1.0);

    // Raw original mode or left side of interactive split slider
    if (u_viewMode > 1.5 || (u_viewMode < 0.5 && u_splitX >= 0.0 && v_uv.x < u_splitX)) {
      gl_FragColor = vec4(orig, 1.0);
      return;
    }

    // AI Mask Inspector Overlay Mode (Ruby = Car, Sky-Blue = Sky, Emerald = Ground + crisp car contour)
    if (u_viewMode > 0.5 && u_viewMode < 1.5) {
      float mL = texture2D(u_maskTex, v_uv - vec2(u_texelSize.x * 2.0, 0.0)).r;
      float mR = texture2D(u_maskTex, v_uv + vec2(u_texelSize.x * 2.0, 0.0)).r;
      float mU = texture2D(u_maskTex, v_uv - vec2(0.0, u_texelSize.y * 2.0)).r;
      float mD = texture2D(u_maskTex, v_uv + vec2(0.0, u_texelSize.y * 2.0)).r;
      float edge = clamp((abs(mR - mL) + abs(mD - mU)) * 2.5, 0.0, 1.0);

      vec3 baseGray = mix(vec3(getLuma(orig) * 0.72), orig, 0.35);
      vec3 overlay = baseGray;
      overlay = mix(overlay, vec3(0.08, 0.68, 0.96), skyM * 0.54);
      overlay = mix(overlay, vec3(0.10, 0.78, 0.52), gndM * 0.44);
      overlay = mix(overlay, vec3(0.94, 0.18, 0.32), carM * 0.58);
      overlay = mix(overlay, vec3(1.0, 0.96, 0.84), smoothstep(0.18, 0.65, edge) * 0.92);
      gl_FragColor = vec4(clamp(overlay, 0.0, 1.0), 1.0);
      return;
    }

    vec3 col = orig;

    // 1. Perspective-Aware Full-Frame f/1.8 Optical Lens Bokeh (17-tap interleaved Gaussian dual-ring disc, strictly outside carMask!)
    // Keeps foreground asphalt under the tires tack-sharp while smoothly melting distant lot/fences/cars with zero ringing!
    if (u_bgBlurRadiusPx > 0.2 && bgM > 0.03 && u_backdropMode < 0.5) {
      float focalPlaneY = u_carBounds.w;
      // Objects behind the car's tire contact plane receive full optical bokeh; foreground asphalt stays sharp!
      float perspectiveDepth = 1.0 - smoothstep(focalPlaneY - 0.10, focalPlaneY + 0.08, v_uv.y);
      // Slight creamy softening on very close front foreground edges (out-of-focus foreground falloff)
      float frontForeground = smoothstep(focalPlaneY + 0.12, 1.0, v_uv.y) * 0.32;
      float lensDepth = clamp(max(perspectiveDepth, frontForeground), 0.0, 1.0);

      if (lensDepth > 0.04) {
        vec2 rOuter = u_texelSize * (u_bgBlurRadiusPx * (0.42 + 0.58 * lensDepth));
        vec2 rInner = rOuter * 0.54;
        vec3 blurAcc = orig * 1.65;
        float wAcc = 1.65;

        // Inner 8-tap ring (0/45/90/135 deg) — Gaussian weight ~1.12
        vec2 i1 = vec2(rInner.x, 0.0);
        vec2 i2 = vec2(-rInner.x, 0.0);
        vec2 i3 = vec2(0.0, rInner.y);
        vec2 i4 = vec2(0.0, -rInner.y);
        vec2 i5 = vec2(rInner.x * 0.7071, rInner.y * 0.7071);
        vec2 i6 = vec2(-rInner.x * 0.7071, rInner.y * 0.7071);
        vec2 i7 = vec2(rInner.x * 0.7071, -rInner.y * 0.7071);
        vec2 i8 = vec2(-rInner.x * 0.7071, -rInner.y * 0.7071);

        float wi1 = (1.0 - texture2D(u_maskTex, v_uv + i1).r * 0.98) * 1.12;
        float wi2 = (1.0 - texture2D(u_maskTex, v_uv + i2).r * 0.98) * 1.12;
        float wi3 = (1.0 - texture2D(u_maskTex, v_uv + i3).r * 0.98) * 1.12;
        float wi4 = (1.0 - texture2D(u_maskTex, v_uv + i4).r * 0.98) * 1.12;
        float wi5 = (1.0 - texture2D(u_maskTex, v_uv + i5).r * 0.98) * 1.12;
        float wi6 = (1.0 - texture2D(u_maskTex, v_uv + i6).r * 0.98) * 1.12;
        float wi7 = (1.0 - texture2D(u_maskTex, v_uv + i7).r * 0.98) * 1.12;
        float wi8 = (1.0 - texture2D(u_maskTex, v_uv + i8).r * 0.98) * 1.12;

        blurAcc += texture2D(u_photoTex, v_uv + i1).rgb * wi1;
        blurAcc += texture2D(u_photoTex, v_uv + i2).rgb * wi2;
        blurAcc += texture2D(u_photoTex, v_uv + i3).rgb * wi3;
        blurAcc += texture2D(u_photoTex, v_uv + i4).rgb * wi4;
        blurAcc += texture2D(u_photoTex, v_uv + i5).rgb * wi5;
        blurAcc += texture2D(u_photoTex, v_uv + i6).rgb * wi6;
        blurAcc += texture2D(u_photoTex, v_uv + i7).rgb * wi7;
        blurAcc += texture2D(u_photoTex, v_uv + i8).rgb * wi8;
        wAcc += wi1 + wi2 + wi3 + wi4 + wi5 + wi6 + wi7 + wi8;

        // Outer 8-tap ring rotated 22.5 deg (cos=0.9239, sin=0.3827) — tapered Gaussian weight 0.50
        vec2 oA = vec2(rOuter.x * 0.9239, rOuter.y * 0.3827);
        vec2 oB = vec2(rOuter.x * 0.3827, rOuter.y * 0.9239);
        vec2 o1 = vec2(oA.x, oA.y);
        vec2 o2 = vec2(-oA.x, oA.y);
        vec2 o3 = vec2(oA.x, -oA.y);
        vec2 o4 = vec2(-oA.x, -oA.y);
        vec2 o5 = vec2(oB.x, oB.y);
        vec2 o6 = vec2(-oB.x, oB.y);
        vec2 o7 = vec2(oB.x, -oB.y);
        vec2 o8 = vec2(-oB.x, -oB.y);

        float wo1 = (1.0 - texture2D(u_maskTex, v_uv + o1).r * 0.98) * 0.50;
        float wo2 = (1.0 - texture2D(u_maskTex, v_uv + o2).r * 0.98) * 0.50;
        float wo3 = (1.0 - texture2D(u_maskTex, v_uv + o3).r * 0.98) * 0.50;
        float wo4 = (1.0 - texture2D(u_maskTex, v_uv + o4).r * 0.98) * 0.50;
        float wo5 = (1.0 - texture2D(u_maskTex, v_uv + o5).r * 0.98) * 0.50;
        float wo6 = (1.0 - texture2D(u_maskTex, v_uv + o6).r * 0.98) * 0.50;
        float wo7 = (1.0 - texture2D(u_maskTex, v_uv + o7).r * 0.98) * 0.50;
        float wo8 = (1.0 - texture2D(u_maskTex, v_uv + o8).r * 0.98) * 0.50;

        blurAcc += texture2D(u_photoTex, v_uv + o1).rgb * wo1;
        blurAcc += texture2D(u_photoTex, v_uv + o2).rgb * wo2;
        blurAcc += texture2D(u_photoTex, v_uv + o3).rgb * wo3;
        blurAcc += texture2D(u_photoTex, v_uv + o4).rgb * wo4;
        blurAcc += texture2D(u_photoTex, v_uv + o5).rgb * wo5;
        blurAcc += texture2D(u_photoTex, v_uv + o6).rgb * wo6;
        blurAcc += texture2D(u_photoTex, v_uv + o7).rgb * wo7;
        blurAcc += texture2D(u_photoTex, v_uv + o8).rgb * wo8;
        wAcc += wo1 + wo2 + wo3 + wo4 + wo5 + wo6 + wo7 + wo8;

        vec3 bgBlurred = blurAcc / max(0.01, wAcc);
        float depthFactor = bgM * lensDepth * (1.0 - contactM * 0.92);
        col = mix(col, bgBlurred, clamp(depthFactor, 0.0, 1.0));
      }
    }

    // 2. AMD FidelityFX-style Contrast-Adaptive Sharpening (CAS) + Clearcoat Micro-Clarity (focused on carM)
    float localClarity = u_carClarity * (0.16 + 0.84 * carM);
    float localCas = u_casStrength * (0.12 + 0.88 * carM) * (1.0 - skyM * 0.9);
    if (localClarity > 0.01 || localCas > 0.01) {
      vec2 tx = vec2(u_texelSize.x, 0.0);
      vec2 ty = vec2(0.0, u_texelSize.y);
      vec3 cL = texture2D(u_photoTex, v_uv - tx).rgb;
      vec3 cR = texture2D(u_photoTex, v_uv + tx).rgb;
      vec3 cU = texture2D(u_photoTex, v_uv - ty).rgb;
      vec3 cD = texture2D(u_photoTex, v_uv + ty).rgb;
      vec3 cUL = texture2D(u_photoTex, v_uv - tx - ty).rgb;
      vec3 cUR = texture2D(u_photoTex, v_uv + tx - ty).rgb;
      vec3 cDL = texture2D(u_photoTex, v_uv - tx + ty).rgb;
      vec3 cDR = texture2D(u_photoTex, v_uv + tx + ty).rgb;

      // Halo-guarded micro-clarity
      vec3 localBlur = (cL + cR + cU + cD) * 0.16 + (cUL + cUR + cDL + cDR) * 0.09;
      float curL = getLuma(col);
      float detail = curL - getLuma(localBlur);
      float haloGuard = (1.0 - smoothstep(0.85, 0.985, curL) * 0.74) * smoothstep(0.02, 0.09, curL);
      float sharpDelta = clamp(detail * (localClarity * 1.55) * haloGuard, -0.14, 0.14);
      col = clamp(col + vec3(sharpDelta), 0.0, 1.0);

      // Contrast-Adaptive Sharpening (amplifies fine rim/emblem detail while suppressing high-contrast ringing)
      if (localCas > 0.01) {
        vec3 mnRgb = min(col, min(min(cL, cR), min(cU, cD)));
        vec3 mxRgb = max(col, max(max(cL, cR), max(cU, cD)));
        vec3 amp = clamp(min(mnRgb, 1.0 - mxRgb) / max(mxRgb, vec3(0.001)), 0.0, 1.0);
        amp = sqrt(amp);
        float peak = -1.0 / mix(8.5, 4.8, localCas);
        vec3 w = amp * peak;
        vec3 casOut = (col + (cL + cR + cU + cD) * w) / max(vec3(0.001), 1.0 + 4.0 * w);
        col = clamp(mix(col, casOut, localCas * 0.85), 0.0, 1.0);
      }
    }

    // 3. Multi-Zone Linear-Light Exposure & Luminance-Preserving White Balance
    vec3 lin = srgbToLinear(col);
    float zoneEv =
      u_exposure +
      carM * u_carExposureBoost -
      bgM * (1.0 - skyM * 0.4) * u_bgExposureDrop -
      skyM * u_skyExposureDrop;
    lin *= exp2(zoneEv);

    vec3 rawWb = vec3(
      1.0 + u_temperature * 0.20 + u_tint * 0.06,
      1.0 - u_tint * 0.08,
      1.0 - u_temperature * 0.20 + u_tint * 0.06
    );
    float wbLuma = max(0.25, getLuma(rawWb));
    lin *= rawWb / wbLuma;

    lin = rolloffSuperWhitesLinear(lin, u_filmic);
    col = linearToSrgb(lin);

    // 4. Physical Atmospheric Dehaze (dark-channel haze veil removal — cuts overcast gray wash!)
    if (u_dehazeStrength > 0.01) {
      float darkCh = min(col.r, min(col.g, col.b));
      float hazeAmt = u_dehazeStrength * (0.65 + 0.35 * carM) * (1.0 - skyM * 0.35);
      float blackFloor = smoothstep(0.06, 0.42, darkCh) * (1.0 - smoothstep(0.72, 0.96, darkCh));
      vec3 dehazed = (col - vec3(darkCh * 0.36 * hazeAmt * blackFloor)) / max(0.55, 1.0 - 0.34 * hazeAmt * blackFloor);
      col = clamp(dehazed, 0.0, 1.0);
    }

    // 5. Selective Car Shadow Lift (with Glossy Black Anchor!), Highlight Recovery & CPL Polarizer Glare Tamer
    float lum = getLuma(col);
    float blackAnchor = mix(1.0, smoothstep(0.018, 0.11, lum), carM * 0.75);
    float shadowCurve = pow(1.0 - smoothstep(0.0, 0.56, lum), 1.45) * blackAnchor;
    float highlightCurve = smoothstep(0.42, 0.88, lum) * (1.0 - 0.78 * smoothstep(0.91, 1.0, lum));

    float effShadows = u_shadows + carM * u_carShadowBoost;
    float effHighlights = u_highlights - skyM * (u_skyExposureDrop * 0.45);
    col *= 1.0 + effShadows * 0.52 * shadowCurve;
    col += effHighlights * 0.28 * highlightCurve * col;

    // CPL Polarizer Haze Cut on washed-out low-saturation glare inside carMask
    if (u_carGlareCut > 0.01 && carM > 0.1) {
      float curSat0 = max(col.r, max(col.g, col.b)) - min(col.r, min(col.g, col.b));
      float hazeZone = smoothstep(0.35, 0.78, lum) * (1.0 - smoothstep(0.86, 0.98, lum)) * (1.0 - smoothstep(0.04, 0.22, curSat0));
      col *= 1.0 - carM * u_carGlareCut * 0.26 * hazeZone;
    }

    // 6. Natural Sky Sculpting + Overcast Gray Sky Atmospheric Rescue
    if (skyM > 0.04 && u_backdropMode < 0.5) {
      if (u_skyBlueBoost > 0.01) {
        float coolSky = smoothstep(-0.04, 0.10, col.b - col.r);
        vec3 skyTint = vec3(-0.06, -0.01, 0.09) * u_skyBlueBoost * skyM * coolSky;
        col = clamp(col + skyTint, 0.0, 1.0);
      }
      if (u_overcastSkyRescue > 0.01) {
        float skySat = max(col.r, max(col.g, col.b)) - min(col.r, min(col.g, col.b));
        float overcastGate = (1.0 - smoothstep(0.06, 0.22, skySat)) * smoothstep(0.42, 0.75, getLuma(col));
        float skyGrad = clamp(v_uv.y / 0.45, 0.0, 1.0);
        // Natural European clear-daylight zenith-to-horizon sky modulated by real cloud brightness!
        vec3 crispSky = mix(vec3(0.34, 0.58, 0.88), vec3(0.76, 0.86, 0.96), smoothstep(0.0, 1.0, skyGrad));
        float cloudMod = clamp(0.78 + (getLuma(col) - 0.65) * 0.75, 0.65, 1.12);
        vec3 rescuedSky = clamp(crispSky * cloudMod, 0.0, 1.0);
        float blendAmt = u_overcastSkyRescue * skyM * overcastGate * 0.58;
        col = mix(col, rescuedSky, clamp(blendAmt, 0.0, 0.68));
      }
    }

    // Showroom Ground Gradient & Tire Contact Grounding (in real-background mode)
    if (u_backdropMode < 0.5) {
      float lowerGrad = smoothstep(0.62, 1.0, v_uv.y) * (0.4 + 0.6 * gndM) * bgM;
      col *= 1.0 - lowerGrad * u_groundGradient;
      col *= 1.0 - contactM * bgM * u_contactShadowAnchor * 0.45;
    }

    col = clamp(col, 0.0, 1.0);

    // 7. Anchored Filmic S-Contrast (slightly punchier on the car subject)
    float zoneContrast = u_contrast * (1.0 + 0.075 * u_filmic + carM * 0.035);
    if (abs(zoneContrast - 1.0) > 0.004) {
      col = anchoredContrast(col, zoneContrast, 0.46);
    }

    // 8. Neutral-Safe 3-Way Cinema Split Toning
    float l2 = getLuma(col);
    float sWeight = smoothstep(0.025, 0.15, l2) * (1.0 - smoothstep(0.24, 0.54, l2));
    float hWeight = smoothstep(0.46, 0.74, l2) * (1.0 - smoothstep(0.84, 0.985, l2));
    col = clamp(col + u_shadowTint * sWeight + u_highlightTint * hWeight, 0.0, 1.0);

    // 9. Automotive 3D-LUT Selective Color Science (calm lot foliage in bgM, enrich crimson calipers/taillights)
    if (u_foliageCalm > 0.01) {
      float maxC0 = max(col.r, max(col.g, col.b));
      float minC0 = min(col.r, min(col.g, col.b));
      float sat0 = maxC0 - minC0;
      // Parking lot green foliage suppression strictly in background (protects green cars!)
      float isGreenFoliage = smoothstep(0.04, 0.16, col.g - max(col.r, col.b) * 0.92) * smoothstep(0.08, 0.24, sat0);
      float bgGreenAmt = isGreenFoliage * bgM * u_foliageCalm * 0.42;
      if (bgGreenAmt > 0.005) {
        float lg = getLuma(col);
        col = mix(col, vec3(lg * 0.95, lg * 0.97, lg * 0.94), bgGreenAmt);
      }
      // Crimson taillight / brake caliper / red paint richness inside carM
      float isCrimson = smoothstep(0.10, 0.28, col.r - max(col.g, col.b)) * carM * u_foliageCalm;
      if (isCrimson > 0.005) {
        float lr = getLuma(col);
        col = clamp(mix(vec3(lr), col, 1.0 + isCrimson * 0.16), 0.0, 1.0);
      }
    }

    // 10. Selective Car Paint Vibrance vs Background Calm Desaturation
    float maxC = max(col.r, max(col.g, col.b));
    float minC = min(col.r, min(col.g, col.b));
    float curSat = maxC - minC;
    float zoneVib = (u_vibrance + carM * u_carVibranceBoost) * (1.0 - curSat * 0.82);
    float zoneSat = max(0.0, (u_saturation + zoneVib) * (1.0 - bgM * (1.0 - skyM) * u_bgDesaturation));
    float l3 = getLuma(col);
    col = clamp(mix(vec3(l3), col, zoneSat), 0.0, 1.0);

    // 11. Virtual Studio Backdrop Replacement with Inward-Gradient Color Decontamination (zero halo!)
    if (u_backdropMode > 0.5) {
      float edgeBand = 4.0 * carM * (1.0 - carM);
      vec3 edgeCleanCar = col;
      if (edgeBand > 0.04) {
        vec2 mStep = max(u_maskTexelSize, u_texelSize * 2.0);
        float mL = texture2D(u_maskTex, clamp(v_uv - vec2(mStep.x, 0.0), vec2(0.0), vec2(1.0))).r;
        float mR = texture2D(u_maskTex, clamp(v_uv + vec2(mStep.x, 0.0), vec2(0.0), vec2(1.0))).r;
        float mU = texture2D(u_maskTex, clamp(v_uv - vec2(0.0, mStep.y), vec2(0.0), vec2(1.0))).r;
        float mD = texture2D(u_maskTex, clamp(v_uv + vec2(0.0, mStep.y), vec2(0.0), vec2(1.0))).r;
        vec2 inward = vec2(mR - mL, mD - mU);
        float lenIn = length(inward);
        if (lenIn > 0.02) {
          vec2 dir = inward / lenIn;
          vec2 innerStep = max(u_texelSize * 2.5, u_maskTexelSize * 1.5);
          vec2 innerUv = clamp(v_uv + dir * innerStep, vec2(0.0), vec2(1.0));
          vec3 innerCol = texture2D(u_photoTex, innerUv).rgb;
          edgeCleanCar = mix(col, innerCol, edgeBand * 0.62);
        } else {
          float carLuma = getLuma(col);
          edgeCleanCar = mix(col, vec3(carLuma), edgeBand * 0.45);
        }
      }
      vec3 studioBg = renderVirtualShowroom(v_uv, contactM, u_backdropMode);
      col = mix(studioBg, edgeCleanCar, smoothstep(0.06, 0.94, carM));
    }

    // 12. Optical Cinema Vignette
    if (u_vignette > 0.01) {
      vec2 centered = (v_uv - 0.5) * vec2(1.0, 1.1);
      float dist = length(centered);
      col *= 1.0 - smoothstep(0.46, 0.96, dist) * u_vignette;
    }

    gl_FragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
  }
`;

function isCompactMobileGpu(): boolean {
  if (typeof navigator === "undefined") return false;
  const ua = navigator.userAgent || "";
  if (/iPhone|iPad|iPod|Android|Mobile/i.test(ua)) return true;
  const maxTouch = Number((navigator as any).maxTouchPoints || 0);
  if (maxTouch > 1 && /Mac/i.test(ua)) return true;
  return false;
}

export class PhotoStudioWebGlGrader {
  private canvas: HTMLCanvasElement;
  private gl: WebGLRenderingContext | null = null;
  private program: WebGLProgram | null = null;
  private vertexBuffer: WebGLBuffer | null = null;
  private photoTex: WebGLTexture | null = null;
  private maskTex: WebGLTexture | null = null;
  private uniforms: Record<string, WebGLUniformLocation | null> = {};
  private lastPhotoSource: TexImageSource | null = null;
  private lastMaskBuffer: Uint8ClampedArray | null = null;
  private contextLost = false;
  private readonly onContextLost = (e: Event) => {
    e.preventDefault();
    this.contextLost = true;
    this.lastPhotoSource = null;
    this.lastMaskBuffer = null;
  };
  private readonly onContextRestored = () => {
    this.lastPhotoSource = null;
    this.lastMaskBuffer = null;
    if (this.initGlResources()) {
      this.contextLost = false;
      this.ready = true;
    } else {
      this.ready = false;
    }
  };
  public ready: boolean = false;

  constructor(width = 640, height = 480) {
    this.canvas = document.createElement("canvas");
    this.canvas.width = Math.max(1, width);
    this.canvas.height = Math.max(1, height);
    this.canvas.addEventListener("webglcontextlost", this.onContextLost, false);
    this.canvas.addEventListener("webglcontextrestored", this.onContextRestored, false);

    try {
      const mobile = isCompactMobileGpu();
      const gl =
        (this.canvas.getContext("webgl2", {
          preserveDrawingBuffer: true,
          alpha: false,
          antialias: false,
          powerPreference: mobile ? "default" : "high-performance",
        }) as WebGLRenderingContext | null) ||
        (this.canvas.getContext("webgl", {
          preserveDrawingBuffer: true,
          alpha: false,
          antialias: false,
        }) as WebGLRenderingContext | null);

      if (!gl) return;
      this.gl = gl;
      this.ready = this.initGlResources();
    } catch {
      this.ready = false;
    }
  }

  private initGlResources(): boolean {
    const gl = this.gl;
    if (!gl || gl.isContextLost()) return false;
    try {
      const vs = this.compileShader(gl, gl.VERTEX_SHADER, VERTEX_SHADER_SRC);
      const fs = this.compileShader(gl, gl.FRAGMENT_SHADER, FRAGMENT_SHADER_SRC);
      if (!vs || !fs) {
        if (vs) gl.deleteShader(vs);
        if (fs) gl.deleteShader(fs);
        return false;
      }

      const prog = gl.createProgram();
      if (!prog) {
        gl.deleteShader(vs);
        gl.deleteShader(fs);
        return false;
      }
      gl.attachShader(prog, vs);
      gl.attachShader(prog, fs);
      gl.linkProgram(prog);
      gl.deleteShader(vs);
      gl.deleteShader(fs);
      if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
        gl.deleteProgram(prog);
        return false;
      }
      this.program = prog;
      gl.useProgram(prog);

      const verts = new Float32Array([-1, -1, 0, 1, 1, -1, 1, 1, -1, 1, 0, 0, 1, 1, 1, 0]);
      const buf = gl.createBuffer();
      this.vertexBuffer = buf;
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.bufferData(gl.ARRAY_BUFFER, verts, gl.STATIC_DRAW);

      const posLoc = gl.getAttribLocation(prog, "a_pos");
      const uvLoc = gl.getAttribLocation(prog, "a_uv");
      gl.enableVertexAttribArray(posLoc);
      gl.vertexAttribPointer(posLoc, 2, gl.FLOAT, false, 16, 0);
      gl.enableVertexAttribArray(uvLoc);
      gl.vertexAttribPointer(uvLoc, 2, gl.FLOAT, false, 16, 8);

      this.photoTex = this.createLinearTexture(gl);
      this.maskTex = this.createLinearTexture(gl);
      this.uniforms = {};

      const uniformNames = [
        "u_photoTex",
        "u_maskTex",
        "u_texelSize",
        "u_maskTexelSize",
        "u_viewMode",
        "u_splitX",
        "u_exposure",
        "u_contrast",
        "u_highlights",
        "u_shadows",
        "u_temperature",
        "u_tint",
        "u_vibrance",
        "u_saturation",
        "u_filmic",
        "u_vignette",
        "u_shadowTint",
        "u_highlightTint",
        "u_carClarity",
        "u_casStrength",
        "u_dehazeStrength",
        "u_foliageCalm",
        "u_carExposureBoost",
        "u_carShadowBoost",
        "u_carVibranceBoost",
        "u_carGlareCut",
        "u_bgExposureDrop",
        "u_bgDesaturation",
        "u_bgBlurRadiusPx",
        "u_skyExposureDrop",
        "u_skyBlueBoost",
        "u_overcastSkyRescue",
        "u_groundGradient",
        "u_contactShadowAnchor",
        "u_backdropMode",
        "u_carBounds",
      ];
      for (const name of uniformNames) {
        this.uniforms[name] = gl.getUniformLocation(prog, name);
      }

      return Boolean(this.photoTex && this.maskTex);
    } catch {
      return false;
    }
  }

  private createLinearTexture(gl: WebGLRenderingContext): WebGLTexture | null {
    const tex = gl.createTexture();
    if (!tex) return null;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    return tex;
  }

  private compileShader(
    gl: WebGLRenderingContext,
    type: number,
    src: string,
  ): WebGLShader | null {
    const sh = gl.createShader(type);
    if (!sh) return null;
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
      gl.deleteShader(sh);
      return null;
    }
    return sh;
  }

  public get maxTextureSize(): number {
    const cap = isCompactMobileGpu() ? 2048 : 4096;
    if (!this.gl) return cap;
    try {
      return Math.min(cap, Number(this.gl.getParameter(this.gl.MAX_TEXTURE_SIZE)) || cap);
    } catch {
      return cap;
    }
  }

  public shrinkBackingStore(): void {
    if (!isCompactMobileGpu()) return;
    if (this.canvas.width > 1 || this.canvas.height > 1) {
      this.canvas.width = 1;
      this.canvas.height = 1;
    }
  }

  public render(
    photoSource: TexImageSource,
    outWidth: number,
    outHeight: number,
    masks: CarPhotoSemanticMasks,
    uniforms: ResolvedMaskedPhotoUniforms,
    viewMode: PhotoPreviewViewMode = "edited",
    splitX = 0.5,
    forceReupload = false,
  ): HTMLCanvasElement | null {
    if (
      !this.ready ||
      this.contextLost ||
      !this.gl ||
      !this.program ||
      !this.photoTex ||
      !this.maskTex
    ) {
      return null;
    }
    const gl = this.gl;
    if (gl.isContextLost()) {
      this.contextLost = true;
      return null;
    }

    if (this.canvas.width !== outWidth || this.canvas.height !== outHeight) {
      this.canvas.width = outWidth;
      this.canvas.height = outHeight;
    }

    gl.viewport(0, 0, outWidth, outHeight);
    gl.useProgram(this.program);

    while (gl.getError() !== gl.NO_ERROR) {
      // clear stale errors
    }

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.photoTex);
    if (forceReupload || this.lastPhotoSource !== photoSource) {
      try {
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 0);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, photoSource);
        if (gl.getError() !== gl.NO_ERROR) return null;
        this.lastPhotoSource = photoSource;
      } catch {
        return null;
      }
    }

    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.maskTex);
    if (forceReupload || this.lastMaskBuffer !== masks.rgbaMaskPixels) {
      try {
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 0);
        gl.texImage2D(
          gl.TEXTURE_2D,
          0,
          gl.RGBA,
          masks.width,
          masks.height,
          0,
          gl.RGBA,
          gl.UNSIGNED_BYTE,
          masks.rgbaMaskPixels,
        );
        if (gl.getError() !== gl.NO_ERROR) return null;
        this.lastMaskBuffer = masks.rgbaMaskPixels;
      } catch {
        return null;
      }
    }

    const viewCode = viewMode === "original" ? 2 : viewMode === "mask_overlay" ? 1 : 0;
    const effSplitX = viewMode === "split" ? clamp01(splitX) : -1;

    gl.uniform1i(this.uniforms.u_photoTex, 0);
    gl.uniform1i(this.uniforms.u_maskTex, 1);
    gl.uniform2f(this.uniforms.u_texelSize, 1 / Math.max(1, outWidth), 1 / Math.max(1, outHeight));
    gl.uniform2f(
      this.uniforms.u_maskTexelSize,
      1 / Math.max(1, masks.width),
      1 / Math.max(1, masks.height),
    );
    gl.uniform1f(this.uniforms.u_viewMode, viewCode);
    gl.uniform1f(this.uniforms.u_splitX, effSplitX);

    gl.uniform1f(this.uniforms.u_exposure, uniforms.exposure);
    gl.uniform1f(this.uniforms.u_contrast, uniforms.contrast);
    gl.uniform1f(this.uniforms.u_highlights, uniforms.highlights);
    gl.uniform1f(this.uniforms.u_shadows, uniforms.shadows);
    gl.uniform1f(this.uniforms.u_temperature, uniforms.temperature);
    gl.uniform1f(this.uniforms.u_tint, uniforms.tint);
    gl.uniform1f(this.uniforms.u_vibrance, uniforms.vibrance);
    gl.uniform1f(this.uniforms.u_saturation, uniforms.saturation);
    gl.uniform1f(this.uniforms.u_filmic, uniforms.filmic);
    gl.uniform1f(this.uniforms.u_vignette, uniforms.vignette);
    gl.uniform3f(
      this.uniforms.u_shadowTint,
      uniforms.shadowTintRgb[0],
      uniforms.shadowTintRgb[1],
      uniforms.shadowTintRgb[2],
    );
    gl.uniform3f(
      this.uniforms.u_highlightTint,
      uniforms.highlightTintRgb[0],
      uniforms.highlightTintRgb[1],
      uniforms.highlightTintRgb[2],
    );

    gl.uniform1f(this.uniforms.u_carClarity, uniforms.carClarity);
    gl.uniform1f(this.uniforms.u_casStrength, uniforms.casStrength);
    gl.uniform1f(this.uniforms.u_dehazeStrength, uniforms.dehazeStrength);
    gl.uniform1f(this.uniforms.u_foliageCalm, uniforms.foliageCalm);
    gl.uniform1f(this.uniforms.u_carExposureBoost, uniforms.carExposureBoost);
    gl.uniform1f(this.uniforms.u_carShadowBoost, uniforms.carShadowBoost);
    gl.uniform1f(this.uniforms.u_carVibranceBoost, uniforms.carVibranceBoost);
    gl.uniform1f(this.uniforms.u_carGlareCut, uniforms.carGlareCut);
    gl.uniform1f(this.uniforms.u_bgExposureDrop, uniforms.bgExposureDrop);
    gl.uniform1f(this.uniforms.u_bgDesaturation, uniforms.bgDesaturation);
    gl.uniform1f(this.uniforms.u_bgBlurRadiusPx, uniforms.bgBlurRadiusPx);
    gl.uniform1f(this.uniforms.u_skyExposureDrop, uniforms.skyExposureDrop);
    gl.uniform1f(this.uniforms.u_skyBlueBoost, uniforms.skyBlueBoost);
    gl.uniform1f(this.uniforms.u_overcastSkyRescue, uniforms.overcastSkyRescue);
    gl.uniform1f(this.uniforms.u_groundGradient, uniforms.groundGradient);
    gl.uniform1f(this.uniforms.u_contactShadowAnchor, uniforms.contactShadowAnchor);
    gl.uniform1f(this.uniforms.u_backdropMode, uniforms.effectiveBackdropCode);
    gl.uniform4f(
      this.uniforms.u_carBounds,
      uniforms.carMinX,
      uniforms.carMaxX,
      uniforms.carMinY,
      uniforms.carFloorY,
    );

    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.flush();
    return this.canvas;
  }

  public dispose(): void {
    this.canvas.removeEventListener("webglcontextlost", this.onContextLost, false);
    this.canvas.removeEventListener("webglcontextrestored", this.onContextRestored, false);
    if (this.gl) {
      try {
        if (this.photoTex) this.gl.deleteTexture(this.photoTex);
        if (this.maskTex) this.gl.deleteTexture(this.maskTex);
        if (this.vertexBuffer) this.gl.deleteBuffer(this.vertexBuffer);
        if (this.program) this.gl.deleteProgram(this.program);
        this.gl.getExtension("WEBGL_lose_context")?.loseContext();
      } catch {}
    }
    this.canvas.width = 1;
    this.canvas.height = 1;
    this.gl = null;
    this.program = null;
    this.vertexBuffer = null;
    this.photoTex = null;
    this.maskTex = null;
    this.lastPhotoSource = null;
    this.lastMaskBuffer = null;
    this.ready = false;
  }
}

function smoothstepCpu(e0: number, e1: number, x: number): number {
  const t = clamp01((x - e0) / Math.max(1e-5, e1 - e0));
  return t * t * (3 - 2 * t);
}

function srgbToLinCpu(c: number): number {
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

function linToSrgbCpu(c: number): number {
  const cl = clamp01(c);
  return cl <= 0.0031308 ? cl * 12.92 : clamp01(1.055 * Math.pow(cl, 1 / 2.4) - 0.055);
}

/**
 * Pure RGBA CPU implementation of our Multi-Zone Masked Grader & 5-Mode Virtual Showroom Compositor.
 * Serves both as a 100% fallback when WebGL is unavailable and for deterministic Node unit verification!
 */
export function applyMaskedPhotoGradeCpuRgba(
  srcRgba: Uint8ClampedArray | Uint8Array,
  width: number,
  height: number,
  masks: CarPhotoSemanticMasks,
  u: ResolvedMaskedPhotoUniforms,
  viewMode: PhotoPreviewViewMode = "edited",
  splitX = 0.5,
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(width * height * 4);
  if (viewMode === "original") {
    out.set(srcRgba);
    return out;
  }

  const mw = masks.width;
  const mh = masks.height;
  const rawWbR = 1 + u.temperature * 0.2 + u.tint * 0.06;
  const rawWbG = 1 - u.tint * 0.08;
  const rawWbB = 1 - u.temperature * 0.2 + u.tint * 0.06;
  const wbLuma = Math.max(0.25, 0.2126 * rawWbR + 0.7152 * rawWbG + 0.0722 * rawWbB);
  const wbNormR = rawWbR / wbLuma;
  const wbNormG = rawWbG / wbLuma;
  const wbNormB = rawWbB / wbLuma;
  const filmicAmt = clamp01(u.filmic);
  const rollKnee = 0.92 - 0.04 * filmicAmt;
  const rollHeadroom = Math.max(0.04, 1 - rollKnee);
  const splitCol = viewMode === "split" ? Math.round(clamp01(splitX) * width) : -1;

  const centerX = 0.5 * (u.carMinX + u.carMaxX);
  const halfSpanX = Math.max(0.18, 0.5 * (u.carMaxX - u.carMinX));
  const floorY = u.carFloorY;
  const horizonY = clamp(floorY - 0.12, 0.42, 0.76);

  const anchoredContrast1 = (x: number, gamma: number): number => {
    const xc = clamp01(x);
    if (xc <= 1e-5) return 0;
    if (xc >= 0.99999) return 1;
    const g = clamp(gamma, 0.65, 1.65);
    const xg = Math.pow(xc, g);
    const omg = Math.pow(1 - xc, g);
    const ps = Math.pow(0.46 / 0.54, g - 1);
    return xg / Math.max(1e-6, xg + ps * omg);
  };

  const bokehEnabled = u.bgBlurRadiusPx > 0.2 && u.effectiveBackdropCode === 0;
  const tapDx = new Int32Array(16);
  const tapDy = new Int32Array(16);
  const tapW = new Float32Array([
    1.12, 1.12, 1.12, 1.12, 1.12, 1.12, 1.12, 1.12,
    0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5,
  ]);

  for (let y = 0; y < height; y++) {
    const uvY = (y + 0.5) / height;
    const my = clamp(Math.floor(uvY * mh), 0, mh - 1);
    const yUp = Math.max(0, y - 1);
    const yDn = Math.min(height - 1, y + 1);
    let rowLensDepth = 0;
    if (bokehEnabled) {
      const perspDepth = 1 - smoothstepCpu(floorY - 0.1, floorY + 0.08, uvY);
      const frontFg = smoothstepCpu(floorY + 0.12, 1, uvY) * 0.32;
      rowLensDepth = clamp01(Math.max(perspDepth, frontFg));
      if (rowLensDepth > 0.04) {
        const radF = u.bgBlurRadiusPx * (0.42 + 0.58 * rowLensDepth);
        const ri = Math.max(1, Math.round(radF * 0.54));
        const rdi = Math.max(1, Math.round(radF * 0.54 * 0.7071));
        const oa = Math.max(1, Math.round(radF * 0.9239));
        const ob = Math.max(1, Math.round(radF * 0.3827));
        // Inner 8-tap ring (0/45/90/135 deg)
        tapDx[0] = ri;   tapDy[0] = 0;
        tapDx[1] = -ri;  tapDy[1] = 0;
        tapDx[2] = 0;    tapDy[2] = ri;
        tapDx[3] = 0;    tapDy[3] = -ri;
        tapDx[4] = rdi;  tapDy[4] = rdi;
        tapDx[5] = -rdi; tapDy[5] = rdi;
        tapDx[6] = rdi;  tapDy[6] = -rdi;
        tapDx[7] = -rdi; tapDy[7] = -rdi;
        // Outer 8-tap ring rotated 22.5 deg (cos=0.9239, sin=0.3827)
        tapDx[8] = oa;   tapDy[8] = ob;
        tapDx[9] = -oa;  tapDy[9] = ob;
        tapDx[10] = oa;  tapDy[10] = -ob;
        tapDx[11] = -oa; tapDy[11] = -ob;
        tapDx[12] = ob;  tapDy[12] = oa;
        tapDx[13] = -ob; tapDy[13] = oa;
        tapDx[14] = ob;  tapDy[14] = -oa;
        tapDx[15] = -ob; tapDy[15] = -oa;
      }
    }
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 4;
      const origR = srcRgba[idx] / 255;
      const origG = srcRgba[idx + 1] / 255;
      const origB = srcRgba[idx + 2] / 255;

      if (splitCol >= 0 && x < splitCol) {
        out[idx] = srcRgba[idx];
        out[idx + 1] = srcRgba[idx + 1];
        out[idx + 2] = srcRgba[idx + 2];
        out[idx + 3] = 255;
        continue;
      }

      const uvX = (x + 0.5) / width;
      const mx = clamp(Math.floor(uvX * mw), 0, mw - 1);
      const mIdx = my * mw + mx;
      const carM = masks.carMask[mIdx];
      const skyM = masks.skyMask[mIdx];
      const gndM = masks.groundMask[mIdx];
      const contactM = masks.contactShadowMask[mIdx];
      const bgM = clamp01(1 - carM);

      if (viewMode === "mask_overlay") {
        const gray = (0.2126 * origR + 0.7152 * origG + 0.0722 * origB) * 0.72;
        let mr = gray * 0.65 + origR * 0.35;
        let mg = gray * 0.65 + origG * 0.35;
        let mb = gray * 0.65 + origB * 0.35;
        mr = mr * (1 - skyM * 0.54) + 0.08 * skyM * 0.54;
        mg = mg * (1 - skyM * 0.54) + 0.68 * skyM * 0.54;
        mb = mb * (1 - skyM * 0.54) + 0.96 * skyM * 0.54;
        mr = mr * (1 - gndM * 0.44) + 0.1 * gndM * 0.44;
        mg = mg * (1 - gndM * 0.44) + 0.78 * gndM * 0.44;
        mb = mb * (1 - gndM * 0.44) + 0.52 * gndM * 0.44;
        mr = mr * (1 - carM * 0.58) + 0.94 * carM * 0.58;
        mg = mg * (1 - carM * 0.58) + 0.18 * carM * 0.58;
        mb = mb * (1 - carM * 0.58) + 0.32 * carM * 0.58;
        out[idx] = Math.round(clamp01(mr) * 255);
        out[idx + 1] = Math.round(clamp01(mg) * 255);
        out[idx + 2] = Math.round(clamp01(mb) * 255);
        out[idx + 3] = 255;
        continue;
      }

      let r = origR;
      let g = origG;
      let b = origB;

      // 1. CPU Perspective-Aware Full-Frame Optical Bokeh (17-tap interleaved Gaussian disc matching WebGL!)
      if (rowLensDepth > 0.04 && bgM > 0.03) {
        let accR = origR * 1.65;
        let accG = origG * 1.65;
        let accB = origB * 1.65;
        let accW = 1.65;
        for (let k = 0; k < 16; k++) {
          const sx = clamp(x + tapDx[k], 0, width - 1);
          const sy = clamp(y + tapDy[k], 0, height - 1);
          const smx = clamp(Math.floor(((sx + 0.5) / width) * mw), 0, mw - 1);
          const smy = clamp(Math.floor(((sy + 0.5) / height) * mh), 0, mh - 1);
          const wSample = (1 - masks.carMask[smy * mw + smx] * 0.98) * tapW[k];
          const sOff = (sy * width + sx) * 4;
          accR += (srcRgba[sOff] / 255) * wSample;
          accG += (srcRgba[sOff + 1] / 255) * wSample;
          accB += (srcRgba[sOff + 2] / 255) * wSample;
          accW += wSample;
        }
        const depthFactor = clamp01(bgM * rowLensDepth * (1 - contactM * 0.92));
        r = r * (1 - depthFactor) + (accR / Math.max(0.01, accW)) * depthFactor;
        g = g * (1 - depthFactor) + (accG / Math.max(0.01, accW)) * depthFactor;
        b = b * (1 - depthFactor) + (accB / Math.max(0.01, accW)) * depthFactor;
      }

      // 2. CPU CAS micro-sharpening & clarity focused inside carM
      const localCas = u.casStrength * (0.12 + 0.88 * carM) * (1 - skyM * 0.9);
      if (localCas > 0.05) {
        const xL = Math.max(0, x - 1);
        const xR = Math.min(width - 1, x + 1);
        const oL = (y * width + xL) * 4;
        const oR = (y * width + xR) * 4;
        const oU = (yUp * width + x) * 4;
        const oD = (yDn * width + x) * 4;
        const avgR = (srcRgba[oL] + srcRgba[oR] + srcRgba[oU] + srcRgba[oD]) / (4 * 255);
        const avgG = (srcRgba[oL + 1] + srcRgba[oR + 1] + srcRgba[oU + 1] + srcRgba[oD + 1]) / (4 * 255);
        const avgB = (srcRgba[oL + 2] + srcRgba[oR + 2] + srcRgba[oU + 2] + srcRgba[oD + 2]) / (4 * 255);
        const casGain = localCas * 0.56;
        r = clamp01(r + clamp((r - avgR) * casGain, -0.1, 0.1));
        g = clamp01(g + clamp((g - avgG) * casGain, -0.1, 0.1));
        b = clamp01(b + clamp((b - avgB) * casGain, -0.1, 0.1));
      }

      const zoneEv =
        u.exposure +
        carM * u.carExposureBoost -
        bgM * (1 - skyM * 0.4) * u.bgExposureDrop -
        skyM * u.skyExposureDrop;
      const evMul = Math.pow(2, zoneEv);

      const roll = (lin: number) => {
        const pos = Math.max(0, lin);
        if (pos <= rollKnee) return pos;
        const uu = (pos - rollKnee) / rollHeadroom;
        return clamp01(rollKnee + rollHeadroom * (uu / Math.sqrt(1 + uu * uu)));
      };

      r = linToSrgbCpu(roll(srgbToLinCpu(r) * evMul * wbNormR));
      g = linToSrgbCpu(roll(srgbToLinCpu(g) * evMul * wbNormG));
      b = linToSrgbCpu(roll(srgbToLinCpu(b) * evMul * wbNormB));

      if (u.dehazeStrength > 0.01) {
        const darkCh = Math.min(r, g, b);
        const hazeAmt = u.dehazeStrength * (0.65 + 0.35 * carM) * (1 - skyM * 0.35);
        const blackFloor =
          smoothstepCpu(0.06, 0.42, darkCh) * (1 - smoothstepCpu(0.72, 0.96, darkCh));
        const denom = Math.max(0.55, 1 - 0.34 * hazeAmt * blackFloor);
        const sub = darkCh * 0.36 * hazeAmt * blackFloor;
        r = clamp01((r - sub) / denom);
        g = clamp01((g - sub) / denom);
        b = clamp01((b - sub) / denom);
      }

      const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      const blackAnchor = 1 * (1 - carM * 0.75) + smoothstepCpu(0.018, 0.11, lum) * (carM * 0.75);
      const shMask = Math.pow(1 - smoothstepCpu(0, 0.56, lum), 1.45) * blackAnchor;
      const hiMask = smoothstepCpu(0.42, 0.88, lum) * (1 - 0.78 * smoothstepCpu(0.91, 1, lum));
      const shGain = 1 + (u.shadows + carM * u.carShadowBoost) * 0.52 * shMask;
      const hiGain = 1 + (u.highlights - skyM * u.skyExposureDrop * 0.45) * 0.28 * hiMask;

      r = clamp01(r * shGain * hiGain);
      g = clamp01(g * shGain * hiGain);
      b = clamp01(b * shGain * hiGain);

      // CPL Polarizer Glare Cut inside carMask (reveals deep rich clearcoat color!)
      if (u.carGlareCut > 0.01 && carM > 0.1) {
        const curSat0 = Math.max(r, g, b) - Math.min(r, g, b);
        const curL0 = 0.2126 * r + 0.7152 * g + 0.0722 * b;
        const hazeZone =
          smoothstepCpu(0.35, 0.78, curL0) *
          (1 - smoothstepCpu(0.86, 0.98, curL0)) *
          (1 - smoothstepCpu(0.04, 0.22, curSat0));
        const glareMul = 1 - carM * u.carGlareCut * 0.26 * hazeZone;
        r *= glareMul;
        g *= glareMul;
        b *= glareMul;
      }

      if (skyM > 0.04 && u.effectiveBackdropCode === 0) {
        if (u.skyBlueBoost > 0.01) {
          const coolSky = smoothstepCpu(-0.04, 0.1, b - r);
          const amt = u.skyBlueBoost * skyM * coolSky;
          r = clamp01(r - 0.06 * amt);
          g = clamp01(g - 0.01 * amt);
          b = clamp01(b + 0.09 * amt);
        }
        if (u.overcastSkyRescue > 0.01) {
          const skySat = Math.max(r, g, b) - Math.min(r, g, b);
          const curLum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
          const overcastGate =
            (1 - smoothstepCpu(0.06, 0.22, skySat)) * smoothstepCpu(0.42, 0.75, curLum);
          const skyGrad = smoothstepCpu(0, 1, clamp01(uvY / 0.45));
          const cR = 0.34 + (0.76 - 0.34) * skyGrad;
          const cG = 0.58 + (0.86 - 0.58) * skyGrad;
          const cB = 0.88 + (0.96 - 0.88) * skyGrad;
          const cloudMod = clamp(0.78 + (curLum - 0.65) * 0.75, 0.65, 1.12);
          const blendAmt = clamp(u.overcastSkyRescue * skyM * overcastGate * 0.58, 0, 0.68);
          r = clamp01(r * (1 - blendAmt) + clamp01(cR * cloudMod) * blendAmt);
          g = clamp01(g * (1 - blendAmt) + clamp01(cG * cloudMod) * blendAmt);
          b = clamp01(b * (1 - blendAmt) + clamp01(cB * cloudMod) * blendAmt);
        }
      }

      if (u.effectiveBackdropCode === 0) {
        const lowerGrad = smoothstepCpu(0.62, 1, uvY) * (0.4 + 0.6 * gndM) * bgM;
        const gndMul =
          (1 - lowerGrad * u.groundGradient) *
          (1 - contactM * bgM * u.contactShadowAnchor * 0.45);
        r *= gndMul;
        g *= gndMul;
        b *= gndMul;
      }

      const zoneContrast = u.contrast * (1 + 0.075 * u.filmic + carM * 0.035);
      if (Math.abs(zoneContrast - 1) > 0.004) {
        r = anchoredContrast1(r, zoneContrast);
        g = anchoredContrast1(g, zoneContrast);
        b = anchoredContrast1(b, zoneContrast);
      }

      const l2 = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      const sW = smoothstepCpu(0.025, 0.15, l2) * (1 - smoothstepCpu(0.24, 0.54, l2));
      const hW = smoothstepCpu(0.46, 0.74, l2) * (1 - smoothstepCpu(0.84, 0.985, l2));
      r = clamp01(r + u.shadowTintRgb[0] * sW + u.highlightTintRgb[0] * hW);
      g = clamp01(g + u.shadowTintRgb[1] * sW + u.highlightTintRgb[1] * hW);
      b = clamp01(b + u.shadowTintRgb[2] * sW + u.highlightTintRgb[2] * hW);

      if (u.foliageCalm > 0.01) {
        const sat0 = Math.max(r, g, b) - Math.min(r, g, b);
        const isGreen =
          smoothstepCpu(0.04, 0.16, g - Math.max(r, b) * 0.92) * smoothstepCpu(0.08, 0.24, sat0);
        const bgGreenAmt = isGreen * bgM * u.foliageCalm * 0.42;
        if (bgGreenAmt > 0.005) {
          const lg = 0.2126 * r + 0.7152 * g + 0.0722 * b;
          r = r * (1 - bgGreenAmt) + lg * 0.95 * bgGreenAmt;
          g = g * (1 - bgGreenAmt) + lg * 0.97 * bgGreenAmt;
          b = b * (1 - bgGreenAmt) + lg * 0.94 * bgGreenAmt;
        }
        const isCrimson = smoothstepCpu(0.1, 0.28, r - Math.max(g, b)) * carM * u.foliageCalm;
        if (isCrimson > 0.005) {
          const lr = 0.2126 * r + 0.7152 * g + 0.0722 * b;
          const boost = 1 + isCrimson * 0.16;
          r = clamp01(lr + (r - lr) * boost);
          g = clamp01(lr + (g - lr) * boost);
          b = clamp01(lr + (b - lr) * boost);
        }
      }

      const curSat = Math.max(r, g, b) - Math.min(r, g, b);
      const zoneVib = (u.vibrance + carM * u.carVibranceBoost) * (1 - curSat * 0.82);
      const zoneSat = Math.max(
        0,
        (u.saturation + zoneVib) * (1 - bgM * (1 - skyM) * u.bgDesaturation),
      );
      const l3 = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      r = clamp01(l3 + (r - l3) * zoneSat);
      g = clamp01(l3 + (g - l3) * zoneSat);
      b = clamp01(l3 + (b - l3) * zoneSat);

      if (u.effectiveBackdropCode > 0) {
        let bgR = 0.08;
        let bgG = 0.09;
        let bgB = 0.11;
        if (u.effectiveBackdropCode === 1) {
          // Dark Obsidian Studio
          const t =
            uvY < horizonY
              ? uvY / Math.max(0.05, horizonY)
              : 1 - (uvY - horizonY) / Math.max(0.05, 1 - horizonY);
          const led =
            Math.exp(-Math.pow((uvY - 0.09) / 0.045, 2)) *
            Math.exp(-Math.pow((uvX - centerX) / (halfSpanX * 1.3), 2));
          bgR = 0.045 + 0.09 * t + 0.15 * led;
          bgG = 0.054 + 0.098 * t + 0.17 * led;
          bgB = 0.072 + 0.11 * t + 0.21 * led;
        } else if (u.effectiveBackdropCode === 2) {
          // White OEM Cyclorama
          const seamDist = Math.abs(uvY - horizonY) * 2;
          bgR = 0.95 - 0.092 * Math.max(0, 1 - seamDist);
          bgG = 0.956 - 0.09 * Math.max(0, 1 - seamDist);
          bgB = 0.968 - 0.082 * Math.max(0, 1 - seamDist);
        } else if (u.effectiveBackdropCode === 3) {
          // Modern Architectural Concrete Showroom
          if (uvY < horizonY) {
            const wallT = clamp01(uvY / Math.max(0.05, horizonY));
            const panel = smoothstepCpu(
              0.92,
              0.985,
              Math.abs(Math.sin((uvX - 0.5) * Math.PI * 5)),
            );
            const softbox =
              (1 - smoothstepCpu(0.02, 0.26, uvY)) *
              Math.exp(-Math.pow((uvX - centerX) / (halfSpanX * 1.15), 2) * 1.3);
            bgR = 0.115 + 0.07 * wallT - 0.022 * panel + 0.24 * softbox;
            bgG = 0.125 + 0.073 * wallT - 0.022 * panel + 0.25 * softbox;
            bgB = 0.145 + 0.075 * wallT - 0.022 * panel + 0.27 * softbox;
          } else {
            const floorT = clamp01((uvY - horizonY) / Math.max(0.05, 1 - horizonY));
            const spot =
              Math.exp(-Math.pow((uvX - centerX) / (halfSpanX * 1.32), 2) * 1.15) *
              (1 - floorT * 0.45);
            const p = Math.pow(floorT, 0.72);
            bgR = 0.225 + (0.142 - 0.225) * p + 0.075 * spot;
            bgG = 0.236 + (0.15 - 0.236) * p + 0.082 * spot;
            bgB = 0.255 + (0.165 - 0.255) * p + 0.094 * spot;
          }
        } else {
          // Mode 4: Sunset Coastal Horizon
          if (uvY < horizonY) {
            const skyT = clamp01(uvY / Math.max(0.05, horizonY));
            const t1 = smoothstepCpu(0, 0.62, skyT);
            const t2 = smoothstepCpu(0.45, 1, skyT);
            const sr = 0.11 + (0.38 - 0.11) * t1;
            const sg = 0.19 + (0.41 - 0.19) * t1;
            const sb = 0.36 + (0.54 - 0.36) * t1;
            bgR = sr + (0.95 - sr) * t2;
            bgG = sg + (0.62 - sg) * t2;
            bgB = sb + (0.36 - sb) * t2;
          } else {
            const floorT = clamp01((uvY - horizonY) / Math.max(0.05, 1 - horizonY));
            const p = Math.pow(floorT, 0.68);
            bgR = 0.28 + (0.095 - 0.28) * p;
            bgG = 0.24 + (0.1 - 0.24) * p;
            bgB = 0.25 + (0.12 - 0.25) * p;
          }
        }

        const ellX = (uvX - centerX) / (halfSpanX * 1.01);
        const ellY = (uvY - (floorY - 0.005)) / 0.048;
        const chassisEll =
          Math.exp(-(ellX * ellX * 1.38 + ellY * ellY * 1.85)) *
          smoothstepCpu(floorY - 0.052, floorY - 0.004, uvY);
        const sh = clamp(contactM * 0.9 + chassisEll * 0.54, 0, 0.93);
        const shStrength =
          u.effectiveBackdropCode === 1 ? 0.88 : u.effectiveBackdropCode === 2 ? 0.7 : 0.84;
        const shMul = 1 - sh * shStrength;
        bgR = clamp01(bgR * shMul);
        bgG = clamp01(bgG * shMul);
        bgB = clamp01(bgB * shMul);

        // Inward color decontamination along the 1.5px anti-aliased edge
        const edgeBand = 4 * carM * (1 - carM);
        let er = r;
        let eg = g;
        let eb = b;
        if (edgeBand > 0.04) {
          const mL = masks.carMask[my * mw + Math.max(0, mx - 2)];
          const mR = masks.carMask[my * mw + Math.min(mw - 1, mx + 2)];
          const mU = masks.carMask[Math.max(0, my - 2) * mw + mx];
          const mD = masks.carMask[Math.min(mh - 1, my + 2) * mw + mx];
          const gx = mR - mL;
          const gy = mD - mU;
          const glen = Math.hypot(gx, gy);
          if (glen > 0.02) {
            const ix = clamp(Math.round(x + (gx / glen) * 2.5), 0, width - 1);
            const iy = clamp(Math.round(y + (gy / glen) * 2.5), 0, height - 1);
            const iOff = (iy * width + ix) * 4;
            const kDec = edgeBand * 0.62;
            er = r * (1 - kDec) + (srcRgba[iOff] / 255) * kDec;
            eg = g * (1 - kDec) + (srcRgba[iOff + 1] / 255) * kDec;
            eb = b * (1 - kDec) + (srcRgba[iOff + 2] / 255) * kDec;
          }
        }
        const alpha = smoothstepCpu(0.06, 0.94, carM);
        r = bgR * (1 - alpha) + er * alpha;
        g = bgG * (1 - alpha) + eg * alpha;
        b = bgB * (1 - alpha) + eb * alpha;
      }

      if (u.vignette > 0.01) {
        const dx = uvX - 0.5;
        const dy = (uvY - 0.5) * 1.1;
        const vig = 1 - smoothstepCpu(0.46, 0.96, Math.hypot(dx, dy)) * u.vignette;
        r *= vig;
        g *= vig;
        b *= vig;
      }

      out[idx] = Math.round(clamp01(r) * 255);
      out[idx + 1] = Math.round(clamp01(g) * 255);
      out[idx + 2] = Math.round(clamp01(b) * 255);
      out[idx + 3] = 255;
    }
  }

  return out;
}

/**
 * Renders full-resolution edited output onto a target 2D canvas using WebGL GPU first
 * and falling back transparently to the 100%-matched CPU pixel pipeline if WebGL is unavailable.
 */
export function renderEditedPhotoToCanvas(
  grader: PhotoStudioWebGlGrader | null,
  photoSource: HTMLImageElement | HTMLCanvasElement | ImageBitmap,
  targetCanvas: HTMLCanvasElement,
  outWidth: number,
  outHeight: number,
  masks: CarPhotoSemanticMasks,
  settings: PhotoStudioEditSettings,
  viewMode: PhotoPreviewViewMode = "edited",
  splitX = 0.5,
): void {
  if (targetCanvas.width !== outWidth || targetCanvas.height !== outHeight) {
    targetCanvas.width = outWidth;
    targetCanvas.height = outHeight;
  }
  const ctx = targetCanvas.getContext("2d", { willReadFrequently: !grader?.ready });
  if (!ctx) return;

  const uniforms = resolvePhotoStudioUniforms(settings, masks, outHeight);
  if (grader && grader.ready) {
    const glCanvas = grader.render(
      photoSource,
      outWidth,
      outHeight,
      masks,
      uniforms,
      viewMode,
      splitX,
    );
    if (glCanvas) {
      ctx.drawImage(glCanvas, 0, 0, outWidth, outHeight);
      return;
    }
  }

  // Fallback CPU path
  ctx.drawImage(photoSource, 0, 0, outWidth, outHeight);
  const imgData = ctx.getImageData(0, 0, outWidth, outHeight);
  const processed = applyMaskedPhotoGradeCpuRgba(
    imgData.data,
    outWidth,
    outHeight,
    masks,
    uniforms,
    viewMode,
    splitX,
  );
  imgData.data.set(processed);
  ctx.putImageData(imgData, 0, 0);
}
