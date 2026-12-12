import { calculateCarLeasingQuote } from "./leasing-calculator";
import {
  formatShortZoneBadge,
  inferZoneFromShotTag,
  PHOTO_SHOT_LABELS_BG,
} from "./photo-shot-tags";
import { categorizeExtras } from "./script-sync";
import type { CarListing, PhotoShotTag, PhotoZone } from "./types";

export const IS_AUTO_DEALER = {
  name: "IS AUTO Варна",
  address: "Варна, Бизнес парк сграда Б6",
  phone: "0899 266 666",
  website: "isautovarna.mobile.bg",
} as const;

export type ColorGradePresetId =
  | "luxury_auto_cinema"
  | "teal_orange_commercial"
  | "dark_matte_stealth"
  | "clean_showroom_daylight"
  | "golden_sunset_warm"
  | "natural_auto_fix"
  | "none";

export interface ColorGradePresetSpec {
  id: ColorGradePresetId;
  nameBg: string;
  taglineBg: string;
  swatchColors: [string, string, string];
  exposure: number; // -0.5 .. +0.5 stops
  contrast: number; // 0.75 .. 1.45
  highlights: number; // -1 .. +1 (negative recovers bright sky/chrome)
  shadows: number; // -1 .. +1 (positive lifts dark interior/wheels)
  temperature: number; // -1 (cool) .. +1 (warm)
  tint: number; // -1 (green) .. +1 (magenta)
  vibrance: number; // -0.5 .. +0.8 (skin-protected)
  saturation: number; // 0.6 .. 1.5
  clarity: number; // 0 .. 1 (micro-contrast & unsharp mask)
  vignette: number; // 0 .. 0.6
  filmicScurve: number; // 0 .. 1 ACES/Filmic S-curve strength
  shadowTintRgb: [number, number, number]; // -0.15 .. +0.15
  highlightTintRgb: [number, number, number]; // -0.15 .. +0.15
  skinProtection: boolean;
}

export const COLOR_GRADE_PRESETS: Record<ColorGradePresetId, ColorGradePresetSpec> = {
  luxury_auto_cinema: {
    id: "luxury_auto_cinema",
    nameBg: "IS AUTO Cinema",
    taglineBg: "Филмов S-curve, чиста боя, защита на кожа, студийна острота",
    swatchColors: ["#111827", "#dc2626", "#f5d0a9"],
    exposure: 0.04,
    contrast: 1.14,
    highlights: -0.18,
    shadows: 0.16,
    temperature: 0.04,
    tint: 0.01,
    vibrance: 0.22,
    saturation: 1.04,
    clarity: 0.34,
    vignette: 0.22,
    filmicScurve: 0.78,
    shadowTintRgb: [-0.035, -0.008, 0.042],
    highlightTintRgb: [0.028, 0.016, -0.015],
    skinProtection: true,
  },
  teal_orange_commercial: {
    id: "teal_orange_commercial",
    nameBg: "Холивуд Teal & Orange",
    taglineBg: "Хладни кино сенки, топли златни акценти и висок контраст",
    swatchColors: ["#0f4c5c", "#1e293b", "#f59e0b"],
    exposure: 0.02,
    contrast: 1.18,
    highlights: -0.22,
    shadows: 0.12,
    temperature: 0.08,
    tint: -0.02,
    vibrance: 0.28,
    saturation: 1.06,
    clarity: 0.38,
    vignette: 0.26,
    filmicScurve: 0.85,
    shadowTintRgb: [-0.068, 0.014, 0.062],
    highlightTintRgb: [0.058, 0.024, -0.038],
    skinProtection: true,
  },
  dark_matte_stealth: {
    id: "dark_matte_stealth",
    nameBg: "Dark Stealth / AMG",
    taglineBg: "Дълбоко черно, драматичен релеф и метални студени отблясъци",
    swatchColors: ["#090b10", "#334155", "#cbd5e1"],
    exposure: -0.06,
    contrast: 1.24,
    highlights: -0.12,
    shadows: -0.08,
    temperature: -0.1,
    tint: 0.01,
    vibrance: 0.12,
    saturation: 0.92,
    clarity: 0.45,
    vignette: 0.34,
    filmicScurve: 0.9,
    shadowTintRgb: [-0.03, -0.01, 0.045],
    highlightTintRgb: [-0.01, 0.004, 0.024],
    skinProtection: true,
  },
  clean_showroom_daylight: {
    id: "clean_showroom_daylight",
    nameBg: "Чист Шоурум",
    taglineBg: "Реални заводски цветове, отворени сенки в салона и джантите",
    swatchColors: ["#1e293b", "#38bdf8", "#f8fafc"],
    exposure: 0.08,
    contrast: 1.07,
    highlights: -0.15,
    shadows: 0.26,
    temperature: -0.02,
    tint: 0.0,
    vibrance: 0.16,
    saturation: 1.02,
    clarity: 0.26,
    vignette: 0.1,
    filmicScurve: 0.48,
    shadowTintRgb: [-0.01, 0.0, 0.015],
    highlightTintRgb: [0.008, 0.008, 0.008],
    skinProtection: true,
  },
  golden_sunset_warm: {
    id: "golden_sunset_warm",
    nameBg: "Златен Залез",
    taglineBg: "Луксозна топла светлина, меки отблясъци и кадифен контраст",
    swatchColors: ["#291d18", "#d97706", "#fde68a"],
    exposure: 0.05,
    contrast: 1.11,
    highlights: -0.2,
    shadows: 0.18,
    temperature: 0.22,
    tint: 0.03,
    vibrance: 0.2,
    saturation: 1.05,
    clarity: 0.24,
    vignette: 0.24,
    filmicScurve: 0.72,
    shadowTintRgb: [0.022, -0.008, -0.018],
    highlightTintRgb: [0.062, 0.032, -0.03],
    skinProtection: true,
  },
  natural_auto_fix: {
    id: "natural_auto_fix",
    nameBg: "AI Авто Баланс",
    taglineBg: "Коригира само експозиция и баланс на бялото без стилизация",
    swatchColors: ["#334155", "#22c55e", "#e2e8f0"],
    exposure: 0.0,
    contrast: 1.03,
    highlights: -0.08,
    shadows: 0.1,
    temperature: 0.0,
    tint: 0.0,
    vibrance: 0.08,
    saturation: 1.0,
    clarity: 0.16,
    vignette: 0.0,
    filmicScurve: 0.25,
    shadowTintRgb: [0, 0, 0],
    highlightTintRgb: [0, 0, 0],
    skinProtection: true,
  },
  none: {
    id: "none",
    nameBg: "Оригинал (Без grading)",
    taglineBg: "Сурова картина директно от камерата",
    swatchColors: ["#1f2937", "#64748b", "#94a3b8"],
    exposure: 0,
    contrast: 1,
    highlights: 0,
    shadows: 0,
    temperature: 0,
    tint: 0,
    vibrance: 0,
    saturation: 1,
    clarity: 0,
    vignette: 0,
    filmicScurve: 0,
    shadowTintRgb: [0, 0, 0],
    highlightTintRgb: [0, 0, 0],
    skinProtection: false,
  },
};

export interface ColorGradeConfig {
  preset: ColorGradePresetId;
  intensity: number; // 0..1
  autoMatchClips: boolean;
  exposureOffset: number; // user tweak -0.4..+0.4
  contrastOffset: number; // user tweak -0.25..+0.25
  shadowsOffset: number; // user tweak -0.5..+0.5
  highlightsOffset: number; // user tweak -0.5..+0.5
  temperatureOffset: number; // user tweak -0.5..+0.5
  vibranceOffset: number; // user tweak -0.4..+0.4
  clarityOffset: number; // user tweak -0.3..+0.4
  vignetteOffset: number; // user tweak -0.2..+0.3
}

export const DEFAULT_COLOR_GRADE_CONFIG: ColorGradeConfig = {
  preset: "luxury_auto_cinema",
  intensity: 0.88,
  autoMatchClips: true,
  exposureOffset: 0,
  contrastOffset: 0,
  shadowsOffset: 0,
  highlightsOffset: 0,
  temperatureOffset: 0,
  vibranceOffset: 0,
  clarityOffset: 0,
  vignetteOffset: 0,
};

export interface ResolvedColorGradeUniforms {
  enabled: boolean;
  exposure: number;
  contrast: number;
  highlights: number;
  shadows: number;
  temperature: number;
  tint: number;
  vibrance: number;
  saturation: number;
  clarity: number;
  vignette: number;
  filmicScurve: number;
  shadowTintRgb: [number, number, number];
  highlightTintRgb: [number, number, number];
  skinProtection: boolean;
}

export interface SpeechInterval {
  startSec: number;
  endSec: number;
  peakDb: number;
  avgDb: number;
}

export type ClipAudioRole = "speech" | "broll" | "car_sound";

export interface ClipKeyframeVision {
  tSec: number;
  zone: PhotoZone; // "exterior" | "interior"
  shotTag: PhotoShotTag;
  exactBadgeBg: string;
  confidence: number;
}

export interface ClipOpticalSummary {
  clipIndex: number;
  clipId: string;
  filename: string;
  duration: number;
  width: number;
  height: number;
  orientation: "vertical" | "horizontal" | "square";
  meanLuma: number;
  stdLuma: number;
  p5Luma: number;
  p95Luma: number;
  meanSaturation: number;
  warmthBias: number; // > 0 warm/yellow cast, < 0 cool/blue cast
  sharpnessScore: number;
  subjectCenterX: number;
  subjectWidthRatio: number;
  recommendedFraming: "smart_crop" | "blur_bg";
  autoExposureOffset: number;
  autoTempOffset: number;
  autoShadowsLift: number;
  autoHighlightsRecover: number;
  hasAudioTrack: boolean;
  hasHumanSpeech: boolean;
  speechRatio: number;
  speechIntervals: SpeechInterval[];
  peakAudioDb: number;
  audioRole: ClipAudioRole;
  included: boolean;
  trimStartSec: number;
  trimEndSec: number;
  // Video & Interior Vision Recognition fields
  zone?: PhotoZone;
  zoneConfidence?: number;
  shotTag?: PhotoShotTag;
  shotLabelBg?: string;
  exactBadgeBg?: string;
  visionSource?: "heuristic" | "clip_neural" | "gemini_vision" | "manual";
  isMixedWalkaround?: boolean;
  walkaroundTransitionSec?: number | null;
  keyframeVisions?: ClipKeyframeVision[];
  detectedInteriorFeaturesBg?: string[];
  manualZoneOverride?: boolean;
}

export type VoiceMixMode = "smart_human_first" | "human_only" | "ai_narrator_lead";
export type AiVoiceChoice =
  | "borislav"
  | "kalina"
  | "gemini_male"
  | "gemini_female"
  | "elevenlabs_adam"
  | "none";

export interface VoiceMixConfig {
  mode: VoiceMixMode;
  aiVoiceChoice: AiVoiceChoice;
  voiceBoost: number; // 0.7 .. 1.6 (default 1.15)
  noiseReduction: number; // 0 .. 1 (default 0.65)
  clarityEq: boolean;
  autoNormalize: boolean;
  duckBackgroundDb: number; // e.g. -18
  preserveAllSpeech: boolean;
}

export const DEFAULT_VOICE_MIX_CONFIG: VoiceMixConfig = {
  mode: "smart_human_first",
  aiVoiceChoice: "borislav",
  voiceBoost: 1.18,
  noiseReduction: 0.65,
  clarityEq: true,
  autoNormalize: true,
  duckBackgroundDb: -18,
  preserveAllSpeech: true,
};

export type CarSoundPresetId =
  | "clean_studio"
  | "amg_deep_bass"
  | "sport_crackle"
  | "raw_denoised";

export type CarSoundPlacement = "intro_hook" | "auto_smart" | "synced_clip" | "custom_time";

export interface EngineRevMoment {
  startSec: number;
  peakSec: number;
  endSec: number;
  intensity: number; // 0..1 normalized rev power
}

export interface EngineAudioAnalysis {
  activeStartSec: number;
  activeEndSec: number;
  hasStartup: boolean;
  startupSec: number | null;
  ignitionPeakSec: number | null;
  hasThrottleRev: boolean;
  firstGasSec: number | null;
  peakGasSec: number;
  revMoments: EngineRevMoment[];
  recommendedTrimStartSec: number;
  recommendedTrimEndSec: number;
  spliceStartupWindow: { startSec: number; endSec: number } | null;
  spliceRevWindow: { startSec: number; endSec: number } | null;
  summaryBg: string;
}

export interface CarSoundConfig {
  enabled: boolean;
  sourceMode: "upload" | "from_clip";
  sourceClipIndex: number | null;
  filename: string;
  durationSec: number;
  preset: CarSoundPresetId;
  noiseCleanup: number; // 0 .. 1
  bassGrowl: number; // 0 .. 1
  clarityBoost: number; // 0 .. 1
  volume: number; // 0.3 .. 1.4
  trimStartSec: number;
  trimEndSec: number;
  placement: CarSoundPlacement;
  customStartSec: number;
  showEngineBadge: boolean;
  duckCompetingAudio: boolean;
  // Auto-detected Engine Startup ("кога стартира колата") & Throttle/Gas ("кога подава газ") metadata
  detectedStartupSec?: number | null;
  detectedIgnitionPeakSec?: number | null;
  detectedFirstGasSec?: number | null;
  detectedPeakGasSec?: number | null;
  detectedRevs?: EngineRevMoment[];
  analysisSummaryBg?: string;
  spliceStartupWindow?: { startSec: number; endSec: number } | null;
  spliceRevWindow?: { startSec: number; endSec: number } | null;
}

export const DEFAULT_CAR_SOUND_CONFIG: CarSoundConfig = {
  enabled: false,
  sourceMode: "upload",
  sourceClipIndex: null,
  filename: "",
  durationSec: 0,
  preset: "clean_studio",
  noiseCleanup: 0.72,
  bassGrowl: 0.62,
  clarityBoost: 0.58,
  volume: 1.0,
  trimStartSec: 0,
  trimEndSec: 4.8,
  placement: "intro_hook",
  customStartSec: 0,
  showEngineBadge: true,
  duckCompetingAudio: true,
};

export type SpeedRampStyle = "none" | "hero_reveal" | "cinema_velocity" | "gentle_settle";

export interface DirectorCutSegment {
  idx: number;
  clipIndex: number;
  clipId: string;
  startSec: number;
  endSec: number;
  speed: number;
  speedRamp?: SpeedRampStyle;
  zone?: PhotoZone;
  shotTag?: PhotoShotTag;
  framing: "smart_crop" | "blur_bg";
  cropXRatio: number;
  shotLabelBg: string;
  overlayCaption: string | null;
  audioRole: ClipAudioRole;
  hasHumanSpeech: boolean;
  keepOriginalAudio: boolean;
  outStart: number;
  outEnd: number;
  transitionIn: "none" | "fade" | "dissolve" | "whip_zoom";
  isContinuationCut?: boolean;
}

export interface CarSoundSchedule {
  enabled: boolean;
  outStart: number;
  outEnd: number;
  srcTrimStart: number;
  srcTrimEnd: number;
  replacesClipIndex: number | null;
  spliceStartupWindow?: { startSec: number; endSec: number } | null;
  spliceRevWindow?: { startSec: number; endSec: number } | null;
  gasPhaseOffsetSec?: number | null;
}

export interface NarratorWindow {
  outStart: number;
  outEnd: number;
}

export interface UnifiedRenderTimeline {
  segments: DirectorCutSegment[];
  bodyDurationSec: number;
  outroDurationSec: number;
  totalDurationSec: number;
  includedClipIndices: number[];
  speechWindows: Array<{ outStart: number; outEnd: number; clipIndex: number }>;
  carSoundSchedule: CarSoundSchedule | null;
  narratorStartSec: number | null;
  narratorDuckWindows: Array<{ startSec: number; endSec: number; gainLinear: number }>;
}

export interface CarListingMatch {
  carId: string;
  title: string;
  priceText: string;
  score: number;
  reasonBg: string;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function round2(v: number): number {
  return Math.round(v * 100) / 100;
}

/**
 * Computes per-clip objective optical normalization offsets so mixed outdoor/interior
 * clips match evenly BEFORE the cinema grade preset is applied.
 */
export function computePerClipAutoMatch(optical: {
  meanLuma: number;
  p5Luma: number;
  p95Luma: number;
  warmthBias: number;
}): {
  autoExposureOffset: number;
  autoTempOffset: number;
  autoShadowsLift: number;
  autoHighlightsRecover: number;
} {
  let autoExposureOffset = 0;
  if (optical.meanLuma < 105) {
    autoExposureOffset = clamp((118 - optical.meanLuma) / 180, 0.04, 0.32);
  } else if (optical.meanLuma > 168) {
    autoExposureOffset = -clamp((optical.meanLuma - 150) / 190, 0.04, 0.28);
  }

  let autoShadowsLift = 0;
  if (optical.p5Luma < 24) {
    autoShadowsLift = clamp((28 - optical.p5Luma) / 70, 0.05, 0.34);
  }

  let autoHighlightsRecover = 0;
  if (optical.p95Luma > 232) {
    autoHighlightsRecover = -clamp((optical.p95Luma - 224) / 75, 0.06, 0.35);
  }

  // Neutralize strong color casts gently (warmthBias > 0 means yellow/orange cast -> cool slightly)
  let autoTempOffset = 0;
  if (Math.abs(optical.warmthBias) > 10) {
    autoTempOffset = clamp(-optical.warmthBias / 95, -0.26, 0.26);
  }

  return {
    autoExposureOffset: round2(autoExposureOffset),
    autoTempOffset: round2(autoTempOffset),
    autoShadowsLift: round2(autoShadowsLift),
    autoHighlightsRecover: round2(autoHighlightsRecover),
  };
}

/**
 * Resolves exact shader uniforms combining the chosen cinema preset, intensity,
 * per-clip auto-matching, and manual fine-tune sliders.
 */
export function resolveEffectiveColorGrade(
  config: ColorGradeConfig,
  clipOptical?: Pick<
    ClipOpticalSummary,
    "autoExposureOffset" | "autoTempOffset" | "autoShadowsLift" | "autoHighlightsRecover" | "zone"
  > | null,
  activeFrameZone?: PhotoZone | null,
): ResolvedColorGradeUniforms {
  const preset = COLOR_GRADE_PRESETS[config.preset] || COLOR_GRADE_PRESETS.luxury_auto_cinema;
  const k = clamp(config.intensity, 0, 1);

  const hasUserOffset =
    Math.abs(config.exposureOffset) > 0.005 ||
    Math.abs(config.contrastOffset) > 0.005 ||
    Math.abs(config.shadowsOffset) > 0.005 ||
    Math.abs(config.highlightsOffset) > 0.005 ||
    Math.abs(config.temperatureOffset) > 0.005 ||
    Math.abs(config.vibranceOffset) > 0.005 ||
    Math.abs(config.clarityOffset) > 0.005 ||
    Math.abs(config.vignetteOffset) > 0.005;

  if (config.preset === "none" && !hasUserOffset && !config.autoMatchClips) {
    return {
      enabled: false,
      exposure: 0,
      contrast: 1,
      highlights: 0,
      shadows: 0,
      temperature: 0,
      tint: 0,
      vibrance: 0,
      saturation: 1,
      clarity: 0,
      vignette: 0,
      filmicScurve: 0,
      shadowTintRgb: [0, 0, 0],
      highlightTintRgb: [0, 0, 0],
      skinProtection: false,
    };
  }

  const effectiveZone = activeFrameZone || clipOptical?.zone || null;
  const isInteriorFrame = config.autoMatchClips && effectiveZone === "interior";

  const autoExp =
    (config.autoMatchClips && clipOptical ? clipOptical.autoExposureOffset : 0) +
    (isInteriorFrame ? 0.04 : 0);
  const autoTemp = config.autoMatchClips && clipOptical ? clipOptical.autoTempOffset : 0;
  // Lift dark cabin shadows (black leather, steering wheel buttons, console) & protect bright windows
  const autoShad =
    (config.autoMatchClips && clipOptical ? clipOptical.autoShadowsLift : 0) +
    (isInteriorFrame ? 0.14 : 0);
  const autoHigh =
    (config.autoMatchClips && clipOptical ? clipOptical.autoHighlightsRecover : 0) +
    (isInteriorFrame ? -0.09 : 0);

  return {
    enabled: true,
    exposure: clamp(preset.exposure * k + autoExp + config.exposureOffset, -0.55, 0.55),
    contrast: clamp(1 + (preset.contrast - 1) * k + config.contrastOffset, 0.72, 1.5),
    highlights: clamp(preset.highlights * k + autoHigh + config.highlightsOffset, -1, 1),
    shadows: clamp(preset.shadows * k + autoShad + config.shadowsOffset, -1, 1),
    temperature: clamp(preset.temperature * k + autoTemp + config.temperatureOffset, -0.8, 0.8),
    tint: clamp(preset.tint * k, -0.5, 0.5),
    vibrance: clamp(preset.vibrance * k + config.vibranceOffset, -0.5, 0.9),
    saturation: clamp(1 + (preset.saturation - 1) * k, 0.55, 1.5),
    clarity: clamp(preset.clarity * k + config.clarityOffset, 0, 1),
    vignette: clamp(preset.vignette * k + config.vignetteOffset, 0, 0.65),
    filmicScurve: clamp(preset.filmicScurve * k, 0, 1),
    shadowTintRgb: [
      preset.shadowTintRgb[0] * k,
      preset.shadowTintRgb[1] * k,
      preset.shadowTintRgb[2] * k,
    ],
    highlightTintRgb: [
      preset.highlightTintRgb[0] * k,
      preset.highlightTintRgb[1] * k,
      preset.highlightTintRgb[2] * k,
    ],
    skinProtection: preset.skinProtection,
  };
}

/**
 * Pure DSP Voice Activity Detector (VAD) operating on decoded mono PCM samples.
 * Distinguishes human vocal formants (300-3400Hz + syllabic modulation + realistic ZCR)
 * from steady wind/engine/traffic rumble (<180Hz) so clips with speaking humans are
 * accurately detected and NEVER muted or cut mid-sentence.
 */
export function detectSpeechIntervalsFromSamples(
  samples: Float32Array,
  sampleRate: number,
): {
  hasHumanSpeech: boolean;
  speechRatio: number;
  peakAudioDb: number;
  intervals: SpeechInterval[];
} {
  if (!samples.length || sampleRate < 4000) {
    return { hasHumanSpeech: false, speechRatio: 0, peakAudioDb: -90, intervals: [] };
  }

  // 1-pole HPF (~260Hz) and LPF (~3400Hz) to isolate the human voice formant band
  const dt = 1 / sampleRate;
  const rcHp = 1 / (2 * Math.PI * 260);
  const alphaHp = rcHp / (rcHp + dt);
  const rcLp = 1 / (2 * Math.PI * 3400);
  const alphaLp = dt / (rcLp + dt);

  const rcLow = 1 / (2 * Math.PI * 160);
  const alphaLow = dt / (rcLow + dt);

  const frameSize = Math.max(256, Math.round(sampleRate * 0.05)); // 50ms windows
  const numFrames = Math.floor(samples.length / frameSize);
  if (numFrames <= 0) {
    return { hasHumanSpeech: false, speechRatio: 0, peakAudioDb: -90, intervals: [] };
  }

  let hpPrevY = 0;
  let hpPrevX = 0;
  let lpPrevY = 0;
  let lowPrevY = 0;
  let globalPeak = 1e-6;

  const bandRms = new Float32Array(numFrames);
  const totalRms = new Float32Array(numFrames);
  const lowRms = new Float32Array(numFrames);
  const zcrArr = new Float32Array(numFrames);

  for (let f = 0; f < numFrames; f++) {
    const start = f * frameSize;
    let sumBand = 0;
    let sumTotal = 0;
    let sumLow = 0;
    let zc = 0;
    let prevBand = 0;

    for (let i = 0; i < frameSize; i++) {
      const x = samples[start + i];
      const ax = Math.abs(x);
      if (ax > globalPeak) globalPeak = ax;
      sumTotal += x * x;

      const hp = alphaHp * (hpPrevY + x - hpPrevX);
      hpPrevX = x;
      hpPrevY = hp;

      const bp = lpPrevY + alphaLp * (hp - lpPrevY);
      lpPrevY = bp;
      sumBand += bp * bp;

      if ((bp >= 0 && prevBand < 0) || (bp < 0 && prevBand >= 0)) zc++;
      prevBand = bp;

      const low = lowPrevY + alphaLow * (x - lowPrevY);
      lowPrevY = low;
      sumLow += low * low;
    }

    bandRms[f] = Math.sqrt(sumBand / frameSize);
    totalRms[f] = Math.sqrt(sumTotal / frameSize);
    lowRms[f] = Math.sqrt(sumLow / frameSize);
    zcrArr[f] = zc / frameSize;
  }

  const peakAudioDb = Math.max(-90, round2(20 * Math.log10(globalPeak)));
  if (peakAudioDb < -42) {
    return { hasHumanSpeech: false, speechRatio: 0, peakAudioDb, intervals: [] };
  }

  // Estimate adaptive noise floor (20th percentile of voice-band RMS)
  const sortedBand = Array.from(bandRms).sort((a, b) => a - b);
  const noiseFloor = Math.max(0.0025, sortedBand[Math.floor(sortedBand.length * 0.2)] || 0.0025);
  const speechThresh = Math.max(0.012, noiseFloor * 2.15);

  const isVoiceFrame = new Uint8Array(numFrames);
  for (let f = 0; f < numFrames; f++) {
    const b = bandRms[f];
    const t = Math.max(1e-6, totalRms[f]);
    const l = lowRms[f];
    const z = zcrArr[f];
    const voiceBandDominance = b / t;
    const notPureRumble = b >= l * 0.55;
    // Human voiced/unvoiced ZCR in 300-3400Hz sits cleanly in 0.012..0.28 (at 48kHz/44.1kHz/16kHz)
    const zcrPlausible = z >= 0.006 && z <= 0.36;

    // Check local syllabic dynamics over ±8 frames (0.8s window) so steady fan/AC hum isn't speech
    const wLo = Math.max(0, f - 8);
    const wHi = Math.min(numFrames - 1, f + 8);
    let wMin = b;
    let wMax = b;
    for (let k = wLo; k <= wHi; k++) {
      if (bandRms[k] < wMin) wMin = bandRms[k];
      if (bandRms[k] > wMax) wMax = bandRms[k];
    }
    const dynamicRangeRatio = wMax / Math.max(1e-5, wMin);
    const hasSpeechEnvelope = dynamicRangeRatio >= 1.35 || b >= speechThresh * 2.2;

    if (b >= speechThresh && voiceBandDominance >= 0.28 && notPureRumble && zcrPlausible && hasSpeechEnvelope) {
      isVoiceFrame[f] = 1;
    }
  }

  // Morphological closing: bridge short inter-word pauses up to 0.45s (9 frames)
  const bridged = Uint8Array.from(isVoiceFrame);
  let lastOn = -999;
  for (let f = 0; f < numFrames; f++) {
    if (isVoiceFrame[f]) {
      if (f - lastOn > 1 && f - lastOn <= 9) {
        for (let k = lastOn + 1; k < f; k++) bridged[k] = 1;
      }
      lastOn = f;
    }
  }

  // Extract contiguous intervals >= 0.30s (6 frames)
  const frameSec = frameSize / sampleRate;
  const intervals: SpeechInterval[] = [];
  let runStart = -1;
  for (let f = 0; f <= numFrames; f++) {
    const active = f < numFrames && bridged[f] === 1;
    if (active && runStart < 0) {
      runStart = f;
    } else if (!active && runStart >= 0) {
      const len = f - runStart;
      if (len >= 6) {
        let sumE = 0;
        let maxE = 1e-6;
        for (let k = runStart; k < f; k++) {
          sumE += bandRms[k];
          if (bandRms[k] > maxE) maxE = bandRms[k];
        }
        const avgE = sumE / len;
        intervals.push({
          startSec: round2(runStart * frameSec),
          endSec: round2(f * frameSec),
          peakDb: round2(20 * Math.log10(Math.max(1e-6, maxE))),
          avgDb: round2(20 * Math.log10(Math.max(1e-6, avgE))),
        });
      }
      runStart = -1;
    }
  }

  const totalDur = samples.length / sampleRate;
  const speechDur = intervals.reduce((acc, it) => acc + (it.endSec - it.startSec), 0);
  const speechRatio = totalDur > 0 ? round2(clamp(speechDur / totalDur, 0, 1)) : 0;
  const hasHumanSpeech = intervals.length > 0 && speechDur >= 0.45;

  return { hasHumanSpeech, speechRatio, peakAudioDb, intervals };
}

/**
 * Physics-based Automotive DSP Analyzer for Car Startup ("кога стартира колата")
 * and Throttle / Gas Revs ("кога подава газ"):
 * - Dual-band 25ms envelope analysis:
 *   1) Low Cylinder Combustion & Idle Rumble (45–230 Hz)
 *   2) Upper-Mid Starter Crank, Cold-Start Bark, Throttle Roar & Exhaust Crackles (240–3400 Hz)
 * - Strips leading/trailing dead silence automatically
 * - Detects exact starter/ignition flare (`startupSec`) and pedal-down throttle surges (`revMoments`)
 * - Builds optimal intro window (or dual-window `[Cold Start] + [Throttle Rev]` splice when separated by long idle)
 */
export function analyzeEngineStartupAndRevs(
  samples: Float32Array,
  sampleRate: number,
  maxIntroDurSec = 5.2,
): EngineAudioAnalysis {
  const sr = Math.max(1000, sampleRate);
  const totalSec = samples.length / sr;
  if (samples.length < 256 || totalSec <= 0.35) {
    const end = round2(Math.max(0.2, totalSec));
    return {
      activeStartSec: 0,
      activeEndSec: end,
      hasStartup: false,
      startupSec: null,
      ignitionPeakSec: null,
      hasThrottleRev: false,
      firstGasSec: 0,
      peakGasSec: round2(end * 0.5),
      revMoments: [],
      recommendedTrimStartSec: 0,
      recommendedTrimEndSec: end,
      spliceStartupWindow: null,
      spliceRevWindow: null,
      summaryBg: `Звук на двигателя (${end.toFixed(1)}s) — ПЪРВИ преди AI диктора`,
    };
  }

  // 25ms hop (40 Hz envelope rate)
  const hop = Math.max(128, Math.round(sr * 0.025));
  const numFrames = Math.max(1, Math.floor(samples.length / hop));
  const frameDur = hop / sr;

  const dt = 1 / sr;
  const rcHpLow = 1 / (2 * Math.PI * 45);
  const aHpLow = rcHpLow / (rcHpLow + dt);
  const rcLpLow = 1 / (2 * Math.PI * 230);
  const aLpLow = dt / (rcLpLow + dt);

  const rcHpRoar = 1 / (2 * Math.PI * 240);
  const aHpRoar = rcHpRoar / (rcHpRoar + dt);
  const rcLpRoar = 1 / (2 * Math.PI * 3400);
  const aLpRoar = dt / (rcLpRoar + dt);

  let hpLowY = 0;
  let hpLowX = 0;
  let lpLowY = 0;
  let hpRoarY = 0;
  let hpRoarX = 0;
  let lpRoarY = 0;

  const lowRaw = new Float32Array(numFrames);
  const roarRaw = new Float32Array(numFrames);
  const totRaw = new Float32Array(numFrames);

  for (let f = 0; f < numFrames; f++) {
    const base = f * hop;
    let sumLow = 0;
    let sumRoar = 0;
    for (let i = 0; i < hop; i++) {
      const x = samples[base + i];
      hpLowY = aHpLow * (hpLowY + x - hpLowX);
      hpLowX = x;
      lpLowY = lpLowY + aLpLow * (hpLowY - lpLowY);
      sumLow += lpLowY * lpLowY;

      hpRoarY = aHpRoar * (hpRoarY + x - hpRoarX);
      hpRoarX = x;
      lpRoarY = lpRoarY + aLpRoar * (hpRoarY - lpRoarY);
      sumRoar += lpRoarY * lpRoarY;
    }
    const lRms = Math.sqrt(sumLow / hop);
    const rRms = Math.sqrt(sumRoar / hop);
    lowRaw[f] = lRms;
    roarRaw[f] = rRms;
    totRaw[f] = Math.hypot(lRms, rRms * 1.22);
  }

  // 3-frame (75ms) smoothing to reject isolated handling clicks
  const lowEnv = new Float32Array(numFrames);
  const roarEnv = new Float32Array(numFrames);
  const totEnv = new Float32Array(numFrames);
  for (let f = 0; f < numFrames; f++) {
    const f0 = Math.max(0, f - 1);
    const f2 = Math.min(numFrames - 1, f + 1);
    lowEnv[f] = (lowRaw[f0] + lowRaw[f] + lowRaw[f2]) / 3;
    roarEnv[f] = (roarRaw[f0] + roarRaw[f] + roarRaw[f2]) / 3;
    totEnv[f] = (totRaw[f0] + totRaw[f] + totRaw[f2]) / 3;
  }

  const sortedTot = Array.from(totEnv).sort((a, b) => a - b);
  const noiseFloor = Math.max(1e-5, sortedTot[Math.floor(sortedTot.length * 0.1)] || 1e-5);
  const peak98 = Math.max(
    noiseFloor * 2,
    sortedTot[Math.min(sortedTot.length - 1, Math.floor(sortedTot.length * 0.98))] || 0.05,
  );
  const activeThresh = Math.max(noiseFloor * 2.2, peak98 * 0.085);

  // 1. Strip dead silence at start & end
  let activeStartF = 0;
  for (let f = 0; f < numFrames; f++) {
    const next1 = totEnv[Math.min(numFrames - 1, f + 1)];
    const next2 = totEnv[Math.min(numFrames - 1, f + 2)];
    if (totEnv[f] >= activeThresh && (next1 >= activeThresh * 0.85 || next2 >= activeThresh * 0.85)) {
      activeStartF = f;
      break;
    }
  }
  let activeEndF = numFrames - 1;
  for (let f = numFrames - 1; f >= activeStartF; f--) {
    const prev1 = totEnv[Math.max(0, f - 1)];
    if (totEnv[f] >= activeThresh * 0.75 && prev1 >= activeThresh * 0.75) {
      activeEndF = f;
      break;
    }
  }

  const activeStartSec = round2(Math.max(0, (activeStartF - 2) * frameDur));
  const activeEndSec = round2(Math.min(totalSec, (activeEndF + 4) * frameDur));

  // 2. Detect Car Startup ("кога стартира колата"):
  // Pre-ignition silence/crank followed by steep cold-start ignition bark into sustained engine idle/roar
  let hasStartup = false;
  let startupSec: number | null = null;
  let ignitionPeakSec: number | null = null;
  let ignitionPeakFrame = -1;

  const maxStartupSearchF = Math.min(numFrames - 8, Math.max(12, Math.floor(numFrames * 0.7)));
  for (let f = 0; f <= maxStartupSearchF; f++) {
    const preLook = Math.min(f, 8); // up to 200ms pre-window
    let preMean = totEnv[0];
    if (preLook >= 2) {
      let s = 0;
      for (let k = f - preLook; k < f; k++) s += totEnv[k];
      preMean = s / preLook;
    }
    const quietBefore = preMean <= Math.max(noiseFloor * 2.6, peak98 * 0.16);
    if (!quietBefore) continue;

    // Look ahead up to 0.95s (38 frames) for starter crank -> cold-start ignition flare
    const flareEnd = Math.min(numFrames - 1, f + 38);
    let localPeak = 0;
    let localPeakF = f;
    for (let k = f; k <= flareEnd; k++) {
      if (totEnv[k] > localPeak) {
        localPeak = totEnv[k];
        localPeakF = k;
      }
    }

    const strongFlare =
      localPeak >= Math.max(noiseFloor * 4.5, peak98 * 0.3) &&
      localPeak >= Math.max(1e-5, preMean) * 2.5;
    if (!strongFlare) continue;

    // Confirm engine STAYS running after ignition (at least 0.45s = 18 frames of sustained combustion, not a door slam!)
    const sustainStart = Math.min(numFrames - 1, localPeakF + 2);
    const sustainEnd = Math.min(numFrames - 1, localPeakF + 20);
    if (sustainEnd - sustainStart >= 6) {
      let activeCnt = 0;
      let lowCombustionSum = 0;
      for (let k = sustainStart; k <= sustainEnd; k++) {
        if (totEnv[k] >= activeThresh * 0.9) activeCnt++;
        lowCombustionSum += lowEnv[k];
      }
      const sustainRatio = activeCnt / (sustainEnd - sustainStart + 1);
      const avgLowAfter = lowCombustionSum / (sustainEnd - sustainStart + 1);
      if (sustainRatio >= 0.72 && avgLowAfter >= noiseFloor * 1.4) {
        // Walk back from localPeakF to capture any brief starter-motor crank right before ignition flare
        let crankStartF = f;
        for (let k = localPeakF; k >= Math.max(0, f - 6); k--) {
          if (totEnv[k] <= Math.max(noiseFloor * 1.6, preMean * 1.35)) {
            crankStartF = k;
            break;
          }
        }
        hasStartup = true;
        startupSec = round2(Math.max(0, (crankStartF - 2) * frameDur));
        ignitionPeakFrame = localPeakF;
        ignitionPeakSec = round2(localPeakF * frameDur);
        break;
      }
    }
  }

  // 3. Detect Throttle / Gas Revs ("кога подава газ"):
  // Compare roar-weighted energy against local 35th-percentile idle baseline (±1.5s = ±60 frames)
  const roarWeighted = new Float32Array(numFrames);
  let maxRoarWeighted = 1e-5;
  let globalPeakFrame = activeStartF;
  for (let f = 0; f < numFrames; f++) {
    const rw = roarEnv[f] * 1.28 + lowEnv[f] * 0.72;
    roarWeighted[f] = rw;
    if (rw > maxRoarWeighted) {
      maxRoarWeighted = rw;
      globalPeakFrame = f;
    }
  }

  const isRevFrame = new Uint8Array(numFrames);
  // If cold-start flare was detected, skip its first ~0.75s (30 frames) unless the flare keeps climbing into an immediate rev
  const revScanStartF =
    hasStartup && ignitionPeakFrame >= 0
      ? Math.min(activeEndF, ignitionPeakFrame + 22)
      : activeStartF;

  for (let f = revScanStartF; f <= activeEndF; f++) {
    const w0 = Math.max(activeStartF, f - 56);
    const w1 = Math.min(activeEndF, f + 56);
    const winVals: number[] = [];
    for (let k = w0; k <= w1; k += 2) winVals.push(roarWeighted[k]);
    winVals.sort((a, b) => a - b);
    const localIdle = Math.max(
      activeThresh,
      winVals[Math.floor(winVals.length * 0.35)] || activeThresh,
    );

    const revThresh = Math.max(localIdle * 1.34, maxRoarWeighted * 0.34);
    if (roarWeighted[f] >= revThresh) {
      isRevFrame[f] = 1;
    }
  }

  // Bridge tiny <150ms dips during multi-blip throttle stabs / gear shifts
  let lastRevOn = -999;
  for (let f = revScanStartF; f <= activeEndF; f++) {
    if (isRevFrame[f]) {
      if (f - lastRevOn > 1 && f - lastRevOn <= 6) {
        for (let k = lastRevOn + 1; k < f; k++) isRevFrame[k] = 1;
      }
      lastRevOn = f;
    }
  }

  const revMoments: EngineRevMoment[] = [];
  let rStart = -1;
  for (let f = revScanStartF; f <= activeEndF + 1; f++) {
    const on = f <= activeEndF && isRevFrame[f] === 1;
    if (on && rStart < 0) {
      rStart = f;
    } else if (!on && rStart >= 0) {
      const span = f - rStart;
      if (span >= 5) {
        let pkVal = 0;
        let pkF = rStart;
        for (let k = rStart; k < f; k++) {
          if (roarWeighted[k] > pkVal) {
            pkVal = roarWeighted[k];
            pkF = k;
          }
        }
        // Walk backward up to 0.45s (18 frames) along positive slope to find exact pedal-down onset!
        let onsetF = rStart;
        for (let k = rStart; k > Math.max(activeStartF, rStart - 18); k--) {
          if (roarWeighted[k - 1] <= roarWeighted[k] * 1.03 && roarWeighted[k - 1] > activeThresh) {
            onsetF = k - 1;
          } else {
            break;
          }
        }
        // Walk forward up to 0.55s (22 frames) to include exhaust overrun / crackle decay
        let tailF = f - 1;
        const tailFloor = Math.max(activeThresh * 1.15, pkVal * 0.24);
        for (let k = f; k <= Math.min(activeEndF, f + 22); k++) {
          if (roarWeighted[k] >= tailFloor) tailF = k;
          else break;
        }

        const startSecVal = round2(onsetF * frameDur);
        const endSecVal = round2((tailF + 1) * frameDur);
        const prev = revMoments[revMoments.length - 1];
        if (prev && startSecVal <= prev.endSec + 0.12) {
          // Merge overlapping onset/tail blips cleanly
          if (pkVal / maxRoarWeighted > prev.intensity) {
            prev.peakSec = round2(pkF * frameDur);
            prev.intensity = round2(clamp(pkVal / maxRoarWeighted, 0.1, 1));
          }
          prev.endSec = Math.max(prev.endSec, endSecVal);
        } else {
          revMoments.push({
            startSec: startSecVal,
            peakSec: round2(pkF * frameDur),
            endSec: endSecVal,
            intensity: round2(clamp(pkVal / maxRoarWeighted, 0.1, 1)),
          });
        }
      }
      rStart = -1;
    }
  }

  // Fallback when the entire recording IS a single continuous rev burst (no quiet idle baseline)
  if (revMoments.length === 0 && (!hasStartup || globalPeakFrame > ignitionPeakFrame + 18)) {
    const pkF = globalPeakFrame;
    let onsetF = activeStartF;
    for (let k = pkF; k > activeStartF; k--) {
      if (roarWeighted[k] <= maxRoarWeighted * 0.28) {
        onsetF = k;
        break;
      }
    }
    let tailF = activeEndF;
    for (let k = pkF; k <= activeEndF; k++) {
      if (roarWeighted[k] >= maxRoarWeighted * 0.22) tailF = k;
    }
    if (tailF - onsetF >= 5) {
      revMoments.push({
        startSec: round2(onsetF * frameDur),
        peakSec: round2(pkF * frameDur),
        endSec: round2(Math.min(totalSec, (tailF + 2) * frameDur)),
        intensity: 1,
      });
    }
  }

  const hasThrottleRev = revMoments.length > 0;
  const bestRev =
    revMoments.length > 0
      ? revMoments.reduce((best, cur) => (cur.intensity > best.intensity ? cur : best), revMoments[0])
      : null;

  const firstGasSec = revMoments.length > 0 ? revMoments[0].startSec : null;
  const peakGasSec = bestRev
    ? bestRev.peakSec
    : ignitionPeakSec ?? round2(globalPeakFrame * frameDur);

  // 4. Compute Optimal Intro Window (or Seamless Cold-Start + Throttle-Rev Splice!)
  let recStart = activeStartSec;
  let recEnd = Math.min(activeEndSec, activeStartSec + maxIntroDurSec);
  let spliceStartupWindow: { startSec: number; endSec: number } | null = null;
  let spliceRevWindow: { startSec: number; endSec: number } | null = null;

  if (hasStartup && startupSec !== null && bestRev) {
    const naturalEnd = Math.min(totalSec, bestRev.endSec + 0.32);
    if (naturalEnd - startupSec <= maxIntroDurSec + 0.65) {
      // Both Startup AND Throttle Rev fit naturally in one contiguous take!
      recStart = startupSec;
      recEnd = naturalEnd;
    } else {
      // Long boring idle gap between Startup and Throttle Rev -> splice Startup (~1.75s) + Throttle Rev (~3.2s)!
      const stEnd = round2(
        Math.min(
          totalSec,
          Math.max(startupSec + 1.1, (ignitionPeakSec ?? startupSec + 0.7) + 0.95),
        ),
      );
      const rvStart = round2(Math.max(stEnd, bestRev.startSec - 0.18));
      const rvEnd = round2(
        Math.min(totalSec, Math.min(bestRev.endSec + 0.35, rvStart + 3.45)),
      );
      if (rvEnd - rvStart >= 0.6) {
        spliceStartupWindow = { startSec: startupSec, endSec: stEnd };
        spliceRevWindow = { startSec: rvStart, endSec: rvEnd };
        recStart = startupSec;
        recEnd = rvEnd;
      } else {
        recStart = startupSec;
        recEnd = Math.min(totalSec, startupSec + maxIntroDurSec);
      }
    }
  } else if (bestRev) {
    // Include adjacent throttle blips around bestRev that fit within maxIntroDurSec
    let cStart = Math.max(0, bestRev.startSec - 0.18);
    let cEnd = Math.min(totalSec, bestRev.endSec + 0.34);
    if (cEnd - cStart > maxIntroDurSec) {
      cStart = Math.max(0, bestRev.peakSec - maxIntroDurSec * 0.36);
      cEnd = Math.min(totalSec, cStart + maxIntroDurSec);
    } else {
      for (const rm of revMoments) {
        const candStart = Math.min(cStart, Math.max(0, rm.startSec - 0.16));
        const candEnd = Math.max(cEnd, Math.min(totalSec, rm.endSec + 0.3));
        if (candEnd - candStart <= maxIntroDurSec + 0.25) {
          cStart = candStart;
          cEnd = candEnd;
        }
      }
    }
    recStart = round2(cStart);
    recEnd = round2(cEnd);
  } else if (hasStartup && startupSec !== null) {
    recStart = startupSec;
    recEnd = round2(Math.min(totalSec, startupSec + Math.min(maxIntroDurSec, 4.4)));
  } else {
    // Fallback energy window within active non-silent range
    const span = activeEndSec - activeStartSec;
    if (span <= maxIntroDurSec + 0.25) {
      recStart = activeStartSec;
      recEnd = activeEndSec;
    } else {
      recStart = round2(Math.max(activeStartSec, peakGasSec - maxIntroDurSec * 0.35));
      recEnd = round2(Math.min(activeEndSec, recStart + maxIntroDurSec));
    }
  }

  if (recEnd - recStart < 0.45) {
    recStart = Math.max(0, Math.min(recStart, totalSec - 0.45));
    recEnd = round2(Math.min(totalSec, recStart + Math.min(maxIntroDurSec, totalSec)));
  }

  // 5. Build clear Bulgarian diagnostic summary for the UI banner & timeline
  let summaryBg: string;
  if (hasStartup && startupSec !== null && hasThrottleRev && firstGasSec !== null) {
    const spliceNote = spliceStartupWindow ? " • изрязан празен ход" : "";
    summaryBg = `🔑 Старт на колата: ${startupSec.toFixed(1)}s → 🔥 Подаване на газ: ${firstGasSec.toFixed(1)}s (пик ${peakGasSec.toFixed(1)}s${spliceNote}) — ПЪРВО Двигател, ПОСЛЕ AI Глас`;
  } else if (hasThrottleRev && firstGasSec !== null) {
    const multi = revMoments.length > 1 ? `, ${revMoments.length} подавания на газ` : "";
    summaryBg = `🔥 Подаване на газ на ${firstGasSec.toFixed(1)}s (пик ${peakGasSec.toFixed(1)}s${multi}) — ПЪРВО Двигател, ПОСЛЕ AI Глас`;
  } else if (hasStartup && startupSec !== null) {
    summaryBg = `🔑 Старт на колата на ${startupSec.toFixed(1)}s (пик ${(ignitionPeakSec ?? startupSec).toFixed(1)}s) — ПЪРВО Двигател, ПОСЛЕ AI Глас`;
  } else {
    summaryBg = `🏎️ Пик на двигателя на ${peakGasSec.toFixed(1)}s — ПЪРВО Двигател, ПОСЛЕ AI Глас`;
  }

  return {
    activeStartSec,
    activeEndSec,
    hasStartup,
    startupSec,
    ignitionPeakSec,
    hasThrottleRev,
    firstGasSec,
    peakGasSec,
    revMoments,
    recommendedTrimStartSec: round2(recStart),
    recommendedTrimEndSec: round2(recEnd),
    spliceStartupWindow,
    spliceRevWindow,
    summaryBg,
  };
}

/**
 * Finds the punchiest engine/rev burst window in an uploaded car sound file
 * so the user gets an instant ideal default trim window.
 */
export function findPeakEngineWindow(
  samples: Float32Array,
  sampleRate: number,
  desiredDurSec = 4.0,
): { startSec: number; endSec: number; peakSec: number } {
  const analysis = analyzeEngineStartupAndRevs(samples, sampleRate, desiredDurSec);
  const totalSec = samples.length / Math.max(1, sampleRate);
  if (
    !analysis.spliceStartupWindow &&
    analysis.recommendedTrimEndSec - analysis.recommendedTrimStartSec <= desiredDurSec + 0.7
  ) {
    return {
      startSec: analysis.recommendedTrimStartSec,
      endSec: analysis.recommendedTrimEndSec,
      peakSec: analysis.peakGasSec,
    };
  }
  let startSec = Math.max(0, analysis.peakGasSec - desiredDurSec * 0.35);
  let endSec = startSec + desiredDurSec;
  if (endSec > totalSec) {
    endSec = totalSec;
    startSec = Math.max(0, totalSec - desiredDurSec);
  }
  return {
    startSec: round2(startSec),
    endSec: round2(endSec),
    peakSec: analysis.peakGasSec,
  };
}

/**
 * Transliterates common Latin/Cyrillic car search tokens so users or filenames like
 * "bmw_x5_2021.mp4", "Mercedes GLE 53", or "Порше Кайен" match IS AUTO listings reliably.
 */
function normalizeMatchText(raw: string): string {
  const cyrToLat: Record<string, string> = {
    а: "a", б: "b", в: "v", г: "g", д: "d", е: "e", ж: "zh", з: "z",
    и: "i", й: "y", к: "k", л: "l", м: "m", н: "n", о: "o", п: "p",
    р: "r", с: "s", т: "t", у: "u", ф: "f", х: "h", ц: "ts", ч: "ch",
    ш: "sh", щ: "sht", ъ: "a", ь: "", ю: "yu", я: "ya",
  };
  const lower = String(raw || "").toLowerCase();
  let out = "";
  for (const ch of lower) {
    out += cyrToLat[ch] ?? ch;
  }
  return out
    .replace(/mercedes[\s-]*benz/g, "mercedes")
    .replace(/\bmerc\b/g, "mercedes")
    .replace(/\bbmw\b/g, "bmw")
    .replace(/\bvw\b/g, "volkswagen")
    .replace(/\bporsche\b|\bporshe\b/g, "porsche")
    .replace(/\bmercedess\b/g, "mercedes")
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const STOP_TOKENS = new Set([
  "mp4", "mov", "webm", "avi", "mkv", "img", "vid", "video", "clip", "klip",
  "car", "kola", "auto", "isauto", "varna", "reel", "reels", "tiktok",
  "final", "raw", "new", "edit", "trimmed", "copy", "iphone", "whatsapp",
  "pxl", "dji", "gopro", "hd", "4k", "1080p",
]);

/**
 * Matches uploaded clip hints (filenames, Gemini-identified make/model/year/color, or query)
 * against ALL IS AUTO Varna listings and returns ranked matches.
 */
export function matchCarListingsFromHints(
  inventory: ReadonlyArray<Pick<CarListing, "id" | "title" | "priceText" | "priceEur" | "specs" | "extras">>,
  hints: {
    queryText?: string;
    filenames?: string[];
    detectedMake?: string;
    detectedModel?: string;
    detectedYear?: number | null;
    detectedColor?: string;
  },
  limit = 6,
): CarListingMatch[] {
  const combinedSource = [
    hints.queryText || "",
    ...(hints.filenames || []),
    hints.detectedMake || "",
    hints.detectedModel || "",
    hints.detectedYear ? String(hints.detectedYear) : "",
    hints.detectedColor || "",
  ].join(" ");

  const tokens = normalizeMatchText(combinedSource)
    .split(" ")
    .filter((t) => t.length >= 2 && !STOP_TOKENS.has(t) && !/^\d{6,}$/.test(t));

  const normMake = normalizeMatchText(hints.detectedMake || "");
  const normModel = normalizeMatchText(hints.detectedModel || "");
  const normColor = normalizeMatchText(hints.detectedColor || "");

  if (tokens.length === 0 && !normMake && !normModel) {
    return [];
  }

  const scored: CarListingMatch[] = [];

  for (const car of inventory) {
    const carTitleNorm = normalizeMatchText(car.title);
    const carMakeNorm = normalizeMatchText(car.specs.make || "");
    const carModelNorm = normalizeMatchText(car.specs.model || "");
    const carColorNorm = normalizeMatchText(car.specs.color || "");
    const carHay = `${carTitleNorm} ${carMakeNorm} ${carModelNorm} ${car.specs.year || ""} ${carColorNorm} ${normalizeMatchText(car.specs.fuel || "")} ${car.specs.powerHp || ""}`;
    const hayTokens = new Set(carHay.split(" ").filter(Boolean));

    let score = 0;
    const reasons: string[] = [];

    if (normMake && (carMakeNorm.includes(normMake) || carTitleNorm.includes(normMake))) {
      score += 42;
      reasons.push(`марка ${car.specs.make || normMake}`);
    }
    if (normModel) {
      const modelParts = normModel.split(" ").filter(Boolean);
      let modelHits = 0;
      for (const mp of modelParts) {
        if (carModelNorm.includes(mp) || carTitleNorm.includes(mp)) modelHits++;
      }
      if (modelHits > 0) {
        score += Math.round((modelHits / modelParts.length) * 48);
        reasons.push(`модел ${car.specs.model || normModel}`);
      }
    }
    if (hints.detectedYear && car.specs.year > 0) {
      const diff = Math.abs(car.specs.year - hints.detectedYear);
      if (diff === 0) {
        score += 20;
        reasons.push(`${car.specs.year} г.`);
      } else if (diff === 1) {
        score += 10;
      }
    }
    if (normColor && carColorNorm && (carColorNorm.includes(normColor) || normColor.includes(carColorNorm))) {
      score += 14;
      reasons.push(`цвят ${car.specs.color}`);
    }

    let tokenHits = 0;
    for (const tok of tokens) {
      if (hayTokens.has(tok)) {
        score += tok.length >= 4 ? 16 : 11;
        tokenHits++;
      } else if (tok.length >= 3 && carHay.includes(tok)) {
        score += 7;
        tokenHits++;
      }
    }

    if (score >= 16) {
      if (!reasons.length && tokenHits > 0) {
        reasons.push(`${tokenHits} съвпадения по име/данни`);
      }
      scored.push({
        carId: car.id,
        title: car.title,
        priceText: car.priceText || (car.priceEur ? `${car.priceEur} €` : ""),
        score: Math.min(100, score),
        reasonBg: reasons.join(" • "),
      });
    }
  }

  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, limit);
}

/**
 * Closed-form C1-smooth Cinema Speed Ramp Evaluator (`Fast Entry Whip -> Silky Hero Slow-Mo -> Fast Exit Whip`).
 *
 * Mathematical guarantees:
 * 1. Exact analytical antiderivative `R(u) = \int_0^u r(\tau) d\tau` normalized by `R(1)`:
 *    - `u = 0` -> `srcT === seg.startSec` (exact start, zero offset)
 *    - `u = 1` -> `srcT === seg.endSec` (exact end, zero drift or overshoot)
 * 2. Strictly positive velocity `r(u) >= 0.74 > 0` everywhere -> 100% monotonically increasing `srcT`
 *    (forward-only GOP hardware decoding on iOS VideoToolbox, zero backward seeks!).
 * 3. Velocity-matched cut boundaries (`~1.88x` exit velocity matching `~1.88x` next-clip entry velocity)
 *    coupled with `0.74x` buttery showcase slow-motion across the middle 56% of every B-roll shot.
 */
export function evaluateCinemaSpeedRamp(
  seg: Pick<
    DirectorCutSegment,
    "startSec" | "endSec" | "outStart" | "outEnd" | "speed" | "speedRamp" | "hasHumanSpeech" | "audioRole"
  >,
  localT: number,
): {
  srcT: number;
  normalizedProgress: number;
  instantaneousVelocity: number;
  whipIntensity: number;
} {
  const outDur = Math.max(0.12, seg.outEnd - seg.outStart);
  const srcSpan = Math.max(0.04, seg.endSec - seg.startSec);
  const u = clamp(localT / outDur, 0, 1);

  const style = seg.speedRamp || "none";
  if (
    style === "none" ||
    seg.hasHumanSpeech ||
    seg.audioRole === "car_sound" ||
    outDur < 1.1 ||
    srcSpan < 0.85
  ) {
    const linearSrc = clamp(seg.startSec + localT * seg.speed, seg.startSec, seg.endSec);
    return {
      srcT: linearSrc,
      normalizedProgress: u,
      instantaneousVelocity: seg.speed,
      whipIntensity: 0,
    };
  }

  const alpha = 0.22; // 22% entry whip, 56% slow-mo hero plateau, 22% exit whip
  const vIn = style === "hero_reveal" ? 1.06 : 1.88;
  const vMid = 0.74;
  const vOut = style === "gentle_settle" ? 0.94 : 1.88;

  const rAlpha = 0.5 * (vIn + vMid) * alpha;
  const rOneMinusAlpha = rAlpha + vMid * (1 - 2 * alpha);
  const rTotal = rOneMinusAlpha + 0.5 * (vOut + vMid) * alpha;

  let rCur: number;
  let integralCur: number;

  if (u <= alpha) {
    const theta = (Math.PI * u) / alpha;
    rCur = vMid + (vIn - vMid) * 0.5 * (1 + Math.cos(theta));
    integralCur =
      vMid * u + 0.5 * (vIn - vMid) * (u + (alpha / Math.PI) * Math.sin(theta));
  } else if (u <= 1 - alpha) {
    rCur = vMid;
    integralCur = rAlpha + vMid * (u - alpha);
  } else {
    const xi = u - (1 - alpha);
    const theta = (Math.PI * xi) / alpha;
    rCur = vMid + (vOut - vMid) * 0.5 * (1 - Math.cos(theta));
    integralCur =
      rOneMinusAlpha +
      vMid * xi +
      0.5 * (vOut - vMid) * (xi - (alpha / Math.PI) * Math.sin(theta));
  }

  const p = clamp(integralCur / Math.max(1e-6, rTotal), 0, 1);
  const srcT = clamp(seg.startSec + srcSpan * p, seg.startSec, seg.endSec);
  const normVel = rCur / Math.max(1e-6, rTotal);
  const whipIntensity = clamp((normVel - 1.04) / 0.85, 0, 1);

  return {
    srcT,
    normalizedProgress: p,
    instantaneousVelocity: round2(normVel * seg.speed),
    whipIntensity: round2(whipIntensity),
  };
}

/**
 * Builds the guaranteed ALL-CLIPS render timeline.
 *
 * Key invariants enforced by construction:
 * 1. EVERY included clip (`0 .. N-1`) is GUARANTEED to appear in `segments` — ZERO dropped clips!
 * 2. Any clip with human speech (`audioRole === "speech"` or `hasHumanSpeech`) keeps its full
 *    spoken range at `speed = 1.0` so the person is NEVER cut off or pitch-shifted!
 * 3. Non-speech B-roll clips receive automatic head/tail camera-shake trimming, rhythmic manual-edit
 *    pacing, and analytical Cinema Speed Ramps (`hero_reveal` -> `cinema_velocity` -> `gentle_settle`).
 * 4. If a car engine sound is enabled, it is cleanly scheduled (intro hook, synced to its source clip,
 *    custom time, or smartest non-speech window) with automatic ducking windows for competing audio.
 */
export function buildAllClipsTimeline(params: {
  clips: ReadonlyArray<ClipOpticalSummary>;
  voiceConfig: VoiceMixConfig;
  carSoundConfig: CarSoundConfig;
  ttsDurationSec: number;
  outroEnabled: boolean;
  speedRampsEnabled?: boolean;
  aiSuggestions?: ReadonlyArray<{
    clipIndex: number;
    startSec: number;
    endSec: number;
    speed?: number;
    framing?: "smart_crop" | "blur_bg";
    cropXRatio?: number;
    shotLabelBg?: string;
    overlayCaption?: string | null;
  }>;
}): UnifiedRenderTimeline {
  const enabledClips = params.clips.filter((c) => c.included && c.duration > 0.2);
  if (enabledClips.length === 0) {
    return {
      segments: [],
      bodyDurationSec: 0,
      outroDurationSec: 0,
      totalDurationSec: 0,
      includedClipIndices: [],
      speechWindows: [],
      carSoundSchedule: null,
      narratorStartSec: null,
      narratorDuckWindows: [],
    };
  }

  const useSpeedRamps = params.speedRampsEnabled !== false;
  const aiByClip = new Map<number, NonNullable<typeof params.aiSuggestions>[number]>();
  for (const s of params.aiSuggestions || []) {
    if (!aiByClip.has(s.clipIndex)) {
      aiByClip.set(s.clipIndex, s);
    }
  }

  // Build ordered segments guaranteeing 100% of enabled clips are present!
  const rawSegments: Array<Omit<DirectorCutSegment, "idx" | "outStart" | "outEnd">> = [];

  // Target rhythmic B-roll window length based on clip count (like a manual human car Reels editor)
  const idealBrollSpanSec =
    enabledClips.length >= 10
      ? 2.4
      : enabledClips.length >= 6
        ? 3.2
        : enabledClips.length >= 4
          ? 3.8
          : 4.8;

  for (const clip of enabledClips) {
    const ai = aiByClip.get(clip.clipIndex);
    const clipIsSpeech =
      clip.audioRole === "speech" ||
      (clip.hasHumanSpeech && clip.audioRole !== "car_sound" && params.voiceConfig.preserveAllSpeech);
    const clipIsCarSound =
      clip.audioRole === "car_sound" ||
      (params.carSoundConfig.enabled &&
        params.carSoundConfig.sourceMode === "from_clip" &&
        params.carSoundConfig.sourceClipIndex === clip.clipIndex);

    const userMinStart = clamp(clip.trimStartSec, 0, Math.max(0, clip.duration - 0.4));
    const userMaxEnd = clamp(
      clip.trimEndSec > userMinStart + 0.3 ? clip.trimEndSec : clip.duration,
      userMinStart + 0.3,
      clip.duration,
    );
    const userUntouchedTrim =
      clip.trimStartSec <= 0.03 && Math.abs(userMaxEnd - clip.duration) <= 0.06;

    let startSec = userMinStart;
    let endSec = userMaxEnd;
    let speed = 1.0;

    if (clipIsSpeech) {
      // NEVER cut a speaking person off and NEVER speed-shift their voice!
      if (clip.speechIntervals.length > 0 && params.voiceConfig.preserveAllSpeech) {
        const firstSpeech = clip.speechIntervals[0].startSec;
        const lastSpeech = clip.speechIntervals[clip.speechIntervals.length - 1].endSec;
        startSec = Math.max(userMinStart, Math.min(startSec, Math.max(0, firstSpeech - 0.25)));
        endSec = Math.min(userMaxEnd, Math.max(endSec, Math.min(clip.duration, lastSpeech + 0.35)));
      }
      speed = 1.0;
    } else if (clipIsCarSound) {
      // Keep the trimmed car sound window intact at real 1.0x speed so engine pitch stays real!
      if (
        params.carSoundConfig.enabled &&
        params.carSoundConfig.sourceMode === "from_clip" &&
        params.carSoundConfig.sourceClipIndex === clip.clipIndex
      ) {
        startSec = clamp(params.carSoundConfig.trimStartSec, 0, Math.max(0, clip.duration - 0.4));
        endSec = clamp(
          params.carSoundConfig.trimEndSec,
          startSec + 0.5,
          clip.duration,
        );
      }
      speed = 1.0;
    } else if (ai) {
      // Non-speech B-roll clip: respect AI's best range within user's trim bounds
      startSec = clamp(ai.startSec, userMinStart, Math.max(userMinStart, userMaxEnd - 0.6));
      endSec = clamp(ai.endSec, startSec + 0.6, userMaxEnd);
      speed = clamp(ai.speed ?? 1.0, 0.85, 1.25);
    } else {
      // Manual-editor B-roll cut: trim initial/final phone button-press camera shake and keep the steadiest sweet spot!
      const span = userMaxEnd - userMinStart;
      if (userUntouchedTrim && span > idealBrollSpanSec + 0.75) {
        const headShakeTrim = Math.min(0.32, (span - idealBrollSpanSec) * 0.25);
        startSec = userMinStart + headShakeTrim;
        endSec = Math.min(userMaxEnd - 0.15, startSec + idealBrollSpanSec);
      } else if (userUntouchedTrim && span > 2.6) {
        // Gentle micro-trim of 0.16s start / 0.12s end shake on medium raw phone clips
        startSec = userMinStart + 0.16;
        endSec = Math.max(startSec + 1.4, userMaxEnd - 0.12);
      }
      speed = 1.0;
    }

    if (endSec - startSec < 0.4) {
      startSec = 0;
      endSec = Math.max(0.4, clip.duration);
    }

    const keepOriginalAudio =
      clip.hasAudioTrack &&
      (clipIsSpeech ||
        params.voiceConfig.mode === "human_only" ||
        params.voiceConfig.mode === "smart_human_first" ||
        clipIsCarSound);

    rawSegments.push({
      clipIndex: clip.clipIndex,
      clipId: clip.clipId,
      startSec: round2(startSec),
      endSec: round2(endSec),
      speed: round2(speed),
      zone: clip.zone || "exterior",
      shotTag: clip.shotTag,
      framing: ai?.framing || clip.recommendedFraming,
      cropXRatio: clamp(ai?.cropXRatio ?? clip.subjectCenterX, 0.12, 0.88),
      shotLabelBg:
        ai?.shotLabelBg ||
        (clipIsSpeech
          ? `Клип ${clip.clipIndex + 1} • Говор`
          : clipIsCarSound
            ? `Клип ${clip.clipIndex + 1} • Звук двигател`
            : `Клип ${clip.clipIndex + 1}`),
      overlayCaption: ai?.overlayCaption ?? null,
      audioRole: clipIsCarSound ? "car_sound" : clipIsSpeech ? "speech" : "broll",
      hasHumanSpeech: clipIsSpeech,
      keepOriginalAudio,
      transitionIn:
        rawSegments.length === 0
          ? "none"
          : clipIsSpeech
            ? "fade"
            : useSpeedRamps
              ? "whip_zoom"
              : "dissolve",
    });
  }

  // Compute expected intro engine duration up-front so video body reserves room for:
  // [0.0s .. engineEnd: ENGINE STARTUP & GAS REV SOLO] -> [engineEnd + 0.22s .. end: AI NARRATOR VOICE]
  const calcRawEngineSoundDur = (): number => {
    if (!params.carSoundConfig.enabled || params.carSoundConfig.durationSec <= 0.2) return 0;
    const spStart = params.carSoundConfig.spliceStartupWindow;
    const spRev = params.carSoundConfig.spliceRevWindow;
    if (
      spStart &&
      spRev &&
      spStart.endSec > spStart.startSec + 0.2 &&
      spRev.endSec > spRev.startSec + 0.2
    ) {
      return Math.max(
        0.6,
        spStart.endSec - spStart.startSec + (spRev.endSec - spRev.startSec) - 0.13,
      );
    }
    const s0 = clamp(
      params.carSoundConfig.trimStartSec,
      0,
      Math.max(0, params.carSoundConfig.durationSec - 0.3),
    );
    const s1 = clamp(
      params.carSoundConfig.trimEndSec > s0 + 0.3
        ? params.carSoundConfig.trimEndSec
        : params.carSoundConfig.durationSec,
      s0 + 0.3,
      params.carSoundConfig.durationSec,
    );
    return Math.max(0.5, s1 - s0);
  };

  const rawEngineDur = calcRawEngineSoundDur();
  const isEngineFirstIntro =
    rawEngineDur > 0 && params.carSoundConfig.placement === "intro_hook";
  const engineIntroReserveSec = isEngineFirstIntro ? Math.min(6.8, rawEngineDur) + 0.22 : 0;

  // If AI narrator (and/or intro engine hook) is longer than the sum of clips, extend ONLY non-speech B-roll
  // clips (1: full clip trim, 2: smooth >=0.74x cinema slow-mo, 3: punch-in B-roll continuation cuts)
  // so 100% of Engine Startup/Gas FIRST + 100% of AI Narrator AFTER plays over real car video!
  const calcBodyDur = () =>
    rawSegments.reduce((sum, s) => sum + Math.max(0.4, (s.endSec - s.startSec) / s.speed), 0);

  const wantTtsExtension =
    params.voiceConfig.mode !== "human_only" &&
    params.voiceConfig.aiVoiceChoice !== "none" &&
    params.ttsDurationSec > 0.5;

  const targetBody = wantTtsExtension
    ? engineIntroReserveSec + params.ttsDurationSec + 0.42
    : engineIntroReserveSec > 0
      ? Math.max(calcBodyDur(), engineIntroReserveSec + 0.5)
      : 0;

  if (targetBody > 0) {
    let deficit = targetBody - calcBodyDur();

    // Pass 1: Extend non-speech B-roll trims up to their full natural duration
    if (deficit > 0.25) {
      for (const seg of rawSegments) {
        if (deficit <= 0.1) break;
        if (seg.hasHumanSpeech || seg.audioRole === "car_sound") continue;
        const clip = enabledClips.find((c) => c.clipIndex === seg.clipIndex);
        if (!clip) continue;
        const availEnd = Math.max(0, clip.duration - seg.endSec);
        const addEnd = Math.min(availEnd, deficit * seg.speed);
        seg.endSec = round2(seg.endSec + addEnd);
        deficit -= addEnd / seg.speed;
        if (deficit > 0.1 && seg.startSec > 0) {
          const addStart = Math.min(seg.startSec, deficit * seg.speed);
          seg.startSec = round2(seg.startSec - addStart);
          deficit -= addStart / seg.speed;
        }
      }
    }

    // Pass 2: Smooth luxury slow-motion (down to 0.74x) on non-speech B-roll if extra seconds needed
    deficit = targetBody - calcBodyDur();
    if (deficit > 0.25) {
      for (const seg of rawSegments) {
        if (deficit <= 0.1) break;
        if (seg.hasHumanSpeech || seg.audioRole === "car_sound") continue;
        const rawSpan = Math.max(0.4, seg.endSec - seg.startSec);
        const curDur = rawSpan / seg.speed;
        const minSpeed = 0.74;
        if (seg.speed > minSpeed) {
          const maxDurAtSlowMo = rawSpan / minSpeed;
          const neededDur = Math.min(maxDurAtSlowMo, curDur + deficit);
          seg.speed = round2(clamp(rawSpan / neededDur, minSpeed, seg.speed));
          deficit = targetBody - calcBodyDur();
        }
      }
    }

    // Pass 3: If user uploaded very short clip(s) (e.g. 1x 5s clip) while Engine + AI Voice needs 14s,
    // append seamless closer-detail B-roll continuation cuts so footage NEVER ends mid-voiceover!
    deficit = targetBody - calcBodyDur();
    if (deficit > 0.35) {
      const brollPool = enabledClips.filter(
        (c) =>
          !(
            c.audioRole === "speech" ||
            (c.hasHumanSpeech && c.audioRole !== "car_sound" && params.voiceConfig.preserveAllSpeech)
          ),
      );
      const fallbackPool = brollPool.length > 0 ? brollPool : enabledClips;
      let passIdx = 0;
      while (deficit > 0.3 && passIdx < 12 && fallbackPool.length > 0) {
        const srcClip = fallbackPool[passIdx % fallbackPool.length];
        const maxClipSpan = Math.max(0.6, srcClip.duration);
        const speed = 0.86;
        const takeDurOut = Math.min(maxClipSpan / speed, Math.max(1.2, deficit));
        const takeSpanSrc = Math.min(maxClipSpan, round2(takeDurOut * speed));
        const altCrop = clamp(
          srcClip.subjectCenterX + (passIdx % 2 === 0 ? 0.08 : -0.08),
          0.16,
          0.84,
        );
        rawSegments.push({
          clipIndex: srcClip.clipIndex,
          clipId: srcClip.clipId,
          startSec: 0,
          endSec: Math.max(0.5, takeSpanSrc),
          speed,
          zone: srcClip.zone || "exterior",
          shotTag: srcClip.shotTag,
          framing: srcClip.recommendedFraming,
          cropXRatio: altCrop,
          shotLabelBg: `Клип ${srcClip.clipIndex + 1} • Детайл`,
          overlayCaption: null,
          audioRole: "broll",
          hasHumanSpeech: false,
          keepOriginalAudio: false,
          transitionIn: useSpeedRamps ? "whip_zoom" : "dissolve",
          isContinuationCut: true,
        });
        passIdx++;
        deficit = targetBody - calcBodyDur();
      }
    }
  }

  // Assign velocity-matched Cinema Speed Ramp curves across B-roll segments & finalize output timestamps
  let cursor = 0;
  const totalSegCount = rawSegments.length;
  const segments: DirectorCutSegment[] = rawSegments.map((seg, idx) => {
    const dur = Math.max(0.4, (seg.endSec - seg.startSec) / seg.speed);
    const outStart = round2(cursor);
    const outEnd = round2(cursor + dur);
    cursor = outEnd;

    let speedRamp: SpeedRampStyle = "none";
    if (
      useSpeedRamps &&
      !seg.hasHumanSpeech &&
      seg.audioRole !== "car_sound" &&
      dur >= 1.15 &&
      seg.endSec - seg.startSec >= 0.9
    ) {
      if (idx === 0) {
        speedRamp = totalSegCount === 1 ? "gentle_settle" : "hero_reveal";
      } else if (idx === totalSegCount - 1) {
        speedRamp = "gentle_settle";
      } else {
        speedRamp = "cinema_velocity";
      }
    }

    return { ...seg, speedRamp, idx, outStart, outEnd };
  });

  const bodyDurationSec = round2(cursor);
  const outroDurationSec = params.outroEnabled ? 2.4 : 0;
  const totalDurationSec = round2(bodyDurationSec + outroDurationSec);

  // Map human speech windows onto output timeline coordinates
  const speechWindows: Array<{ outStart: number; outEnd: number; clipIndex: number }> = [];
  for (const seg of segments) {
    if (!seg.hasHumanSpeech) continue;
    const clip = enabledClips.find((c) => c.clipIndex === seg.clipIndex);
    if (clip && clip.speechIntervals.length > 0) {
      for (const iv of clip.speechIntervals) {
        const clippedStart = Math.max(seg.startSec, iv.startSec);
        const clippedEnd = Math.min(seg.endSec, iv.endSec);
        if (clippedEnd - clippedStart >= 0.2) {
          speechWindows.push({
            clipIndex: seg.clipIndex,
            outStart: round2(seg.outStart + (clippedStart - seg.startSec) / seg.speed),
            outEnd: round2(seg.outStart + (clippedEnd - seg.startSec) / seg.speed),
          });
        }
      }
    } else {
      speechWindows.push({
        clipIndex: seg.clipIndex,
        outStart: seg.outStart,
        outEnd: seg.outEnd,
      });
    }
  }

  // Schedule cleaned car engine sound onto output timeline
  let carSoundSchedule: CarSoundSchedule | null = null;
  if (params.carSoundConfig.enabled && params.carSoundConfig.durationSec > 0.2) {
    const srcStart = clamp(
      params.carSoundConfig.trimStartSec,
      0,
      Math.max(0, params.carSoundConfig.durationSec - 0.3),
    );
    const srcEnd = clamp(
      params.carSoundConfig.trimEndSec > srcStart + 0.3
        ? params.carSoundConfig.trimEndSec
        : params.carSoundConfig.durationSec,
      srcStart + 0.3,
      params.carSoundConfig.durationSec,
    );
    const soundDur = Math.min(Math.max(0.5, rawEngineDur), Math.max(0.8, bodyDurationSec));

    let outStart = 0;
    let replacesClipIndex: number | null = null;

    if (params.carSoundConfig.placement === "intro_hook") {
      // Engine sound plays FIRST right from 0.00s (startup + throttle rev solo!)
      outStart = 0;
    } else if (
      params.carSoundConfig.placement === "synced_clip" &&
      params.carSoundConfig.sourceClipIndex !== null
    ) {
      const targetSeg = segments.find((s) => s.clipIndex === params.carSoundConfig.sourceClipIndex);
      if (targetSeg) {
        outStart = targetSeg.outStart;
        replacesClipIndex = targetSeg.clipIndex;
      }
    } else if (params.carSoundConfig.placement === "custom_time") {
      outStart = clamp(params.carSoundConfig.customStartSec, 0, Math.max(0, bodyDurationSec - 0.5));
    } else {
      // auto_smart: prefer synced car_sound clip, else largest non-speech B-roll gap, else intro 0.0s
      const carSeg = segments.find((s) => s.audioRole === "car_sound");
      if (carSeg) {
        outStart = carSeg.outStart;
        replacesClipIndex = carSeg.clipIndex;
      } else {
        const nonSpeechSegs = segments.filter((s) => !s.hasHumanSpeech);
        if (nonSpeechSegs.length > 0) {
          const bestNonSpeech = nonSpeechSegs.reduce((a, b) =>
            b.outEnd - b.outStart > a.outEnd - a.outStart ? b : a,
          );
          outStart = bestNonSpeech.outStart;
        } else {
          outStart = 0;
        }
      }
    }

    const outEnd = round2(Math.min(bodyDurationSec, outStart + soundDur));
    const spStart = params.carSoundConfig.spliceStartupWindow || null;
    const spRev = params.carSoundConfig.spliceRevWindow || null;

    // Exact offset within the scheduled engine sound where throttle/gas rev begins (for live HUD badge!)
    let gasPhaseOffsetSec: number | null = null;
    if (spStart && spRev) {
      gasPhaseOffsetSec = round2(Math.max(0, spStart.endSec - spStart.startSec - 0.08));
    } else if (
      params.carSoundConfig.detectedFirstGasSec != null &&
      params.carSoundConfig.detectedFirstGasSec >= srcStart
    ) {
      gasPhaseOffsetSec = round2(
        Math.max(0, params.carSoundConfig.detectedFirstGasSec - srcStart),
      );
    }

    carSoundSchedule = {
      enabled: true,
      outStart: round2(outStart),
      outEnd,
      srcTrimStart: round2(srcStart),
      srcTrimEnd: round2(Math.min(srcEnd, srcStart + (outEnd - outStart))),
      replacesClipIndex,
      spliceStartupWindow: spStart,
      spliceRevWindow: spRev,
      gasPhaseOffsetSec,
    };
  }

  // Compute narrator start & ducking windows so AI voice NEVER overlaps or drowns out engine rev or human speech
  const duckGain = Math.pow(10, clamp(params.voiceConfig.duckBackgroundDb, -30, -6) / 20);
  const narratorDuckWindows: Array<{ startSec: number; endSec: number; gainLinear: number }> = [];

  for (const sw of speechWindows) {
    // In smart_human_first, duck AI narrator almost silent (-26 dB) when the human speaks!
    const speechDuckGain = params.voiceConfig.mode === "smart_human_first" ? 0.05 : duckGain;
    narratorDuckWindows.push({
      startSec: Math.max(0, round2(sw.outStart - 0.12)),
      endSec: round2(sw.outEnd + 0.18),
      gainLinear: speechDuckGain,
    });
  }

  if (carSoundSchedule && params.carSoundConfig.duckCompetingAudio) {
    narratorDuckWindows.push({
      startSec: Math.max(0, round2(carSoundSchedule.outStart - 0.08)),
      endSec: round2(carSoundSchedule.outEnd + 0.18),
      gainLinear: 0.04,
    });
  }

  // Pick cleanest start time for AI narrator (if enabled):
  // RULE 1 (Engine First -> AI Voice After!): Whenever engine sound is scheduled at the start (outStart < 1.0s),
  // ALWAYS let the full car startup + throttle rev finish FIRST, then start the AI Narrator at outEnd + 0.22s!
  let narratorStartSec: number | null = null;
  if (params.voiceConfig.mode !== "human_only" && params.voiceConfig.aiVoiceChoice !== "none") {
    if (carSoundSchedule && carSoundSchedule.outStart < 1.0) {
      let afterEngine = carSoundSchedule.outEnd + 0.22;
      if (
        params.voiceConfig.mode === "smart_human_first" &&
        speechWindows.length > 0 &&
        speechWindows[0].outStart <= afterEngine + 0.5
      ) {
        const afterSpeech = speechWindows[0].outEnd + 0.25;
        if (afterSpeech < bodyDurationSec - 1.0) {
          afterEngine = Math.max(afterEngine, afterSpeech);
        }
      }
      narratorStartSec = round2(
        Math.min(Math.max(0.2, bodyDurationSec - 0.4), Math.max(0.2, afterEngine)),
      );
    } else if (
      params.voiceConfig.mode === "smart_human_first" &&
      speechWindows.length > 0 &&
      speechWindows[0].outStart < 1.2
    ) {
      // Wait until the human finishes speaking their opening before starting narrator, if room exists!
      const afterFirstSpeech = speechWindows[0].outEnd + 0.25;
      narratorStartSec = afterFirstSpeech < bodyDurationSec - 1.5 ? round2(afterFirstSpeech) : 0.1;
    } else {
      narratorStartSec = 0.1;
    }
  }

  const includedClipIndices = Array.from(new Set(segments.map((s) => s.clipIndex)));

  return {
    segments,
    bodyDurationSec,
    outroDurationSec,
    totalDurationSec,
    includedClipIndices,
    speechWindows,
    carSoundSchedule,
    narratorStartSec,
    narratorDuckWindows,
  };
}

export interface VideoFrameSpatialStats {
  meanLuma: number;
  topBandLuma: number; // upper 24% of frame (bright sky outdoors vs dark headliner indoors)
  midBandLuma: number; // middle 46% of frame
  botBandLuma: number; // lower 30% of frame (asphalt outdoors vs dark dashboard/seats indoors)
  topSkyBlueRatio: number; // 0..1 fraction of pixels in top band with blue/bright sky signature
  darkCabinShadowRatio: number; // 0..1 fraction of frame in deep cabin shadow (< 46 luma)
  centerScreenGlowRatio: number; // 0..1 bright neutral/blue infotainment screen or gauge cluster pixels inside dark surround
  meanSaturation: number;
}

/**
 * Fast (< 2ms) deterministic optical + filename classifier distinguishing Exterior vs Interior
 * car video frames, providing an instant zero-latency baseline before neural CLIP / Gemini Vision runs.
 */
export function classifyVideoFrameOpticalInterior(
  stats: VideoFrameSpatialStats,
  filenameHint = "",
): {
  zone: PhotoZone;
  shotTag: PhotoShotTag;
  exactBadgeBg: string;
  confidence: number;
} {
  const fn = filenameHint.toLowerCase();

  // Explicit filename cues if present (e.g. "clip2_interior.mp4", "salon.mov", "volan.mp4", "exterior.mp4")
  const fnInterior =
    /(?:interior|int_|inside|cabin|salon|салон|интериор|волан|volan|tablo|табло|sedalk|седалк|cockpit|screen|екран)/i.test(
      fn,
    );
  const fnExterior =
    /(?:exterior|ext_|outside|outdoor|екстериор|външ|front|rear|side|profile|wheel|джант|фар|двигател|exhaust)/i.test(
      fn,
    );

  // Compute optical interior probability from spatial luminance & sky/headliner geometry:
  // Outdoor car shots almost always have bright sky/daylight in top 24% (topBandLuma >> midBandLuma)
  // and blue/cyan sky pixels; indoor cabin shots have darker headliner/pillars, high dark shadow enclosure,
  // and lower mean saturation (black/grey/brown leather, carbon, plastic trim).
  let intScore = 0.44;

  if (stats.topSkyBlueRatio > 0.18 && stats.topBandLuma > 130) {
    intScore -= 0.32;
  } else if (stats.topSkyBlueRatio < 0.05 && stats.topBandLuma < 96) {
    intScore += 0.16;
  }

  if (stats.topBandLuma < stats.midBandLuma - 6) {
    // Dark car roof headliner above brighter side-window/dashboard center -> classic cabin signature
    intScore += 0.16;
  } else if (stats.topBandLuma > stats.midBandLuma + 14) {
    // Sky/overcast clouds brighter than car body -> outdoor exterior signature
    intScore -= 0.18;
  }

  if (stats.darkCabinShadowRatio > 0.4) {
    intScore += 0.15;
  } else if (stats.darkCabinShadowRatio < 0.16 && stats.meanLuma > 120) {
    intScore -= 0.15;
  }

  if (stats.meanSaturation < 45 && stats.darkCabinShadowRatio > 0.32) {
    // Low-saturation charcoal/black leather & dashboard plastics
    intScore += 0.08;
  }

  if (stats.centerScreenGlowRatio > 0.045 && stats.darkCabinShadowRatio > 0.3) {
    intScore += 0.15;
  }

  // Clamp pure optical score so explicit filename cues (if present) always resolve cleanly
  intScore = clamp(intScore, 0.14, 0.84);
  if (fnInterior && !fnExterior) intScore += 0.42;
  if (fnExterior && !fnInterior) intScore -= 0.42;

  const probInt = clamp(intScore, 0.04, 0.97);
  const zone: PhotoZone = probInt >= 0.52 ? "interior" : "exterior";
  const confidence = round2(zone === "interior" ? probInt : 1 - probInt);

  let shotTag: PhotoShotTag;
  if (zone === "interior") {
    if (/(?:sedalk|седалк|seat)/i.test(fn)) {
      shotTag = /(?:rear|задн)/i.test(fn) ? "int_rear_seats" : "int_front_seats";
    } else if (/(?:screen|екран|мултимед|display|navi)/i.test(fn) || stats.centerScreenGlowRatio > 0.07) {
      shotTag = "int_screen_console";
    } else if (stats.botBandLuma > stats.topBandLuma + 12 && stats.darkCabinShadowRatio > 0.42) {
      shotTag = "int_front_seats";
    } else {
      shotTag = "int_cockpit";
    }
  } else {
    if (/(?:wheel|джант|rim|tire)/i.test(fn)) {
      shotTag = "ext_wheel";
    } else if (/(?:rear|задн|back|exhaust|ауспух)/i.test(fn)) {
      shotTag = "ext_rear";
    } else if (/(?:side|профил|profile)/i.test(fn)) {
      shotTag = "ext_side_profile";
    } else if (/(?:engine|двигател|motor)/i.test(fn)) {
      shotTag = "ext_engine";
    } else {
      shotTag = "ext_front_34";
    }
  }

  return {
    zone,
    shotTag,
    exactBadgeBg: formatShortZoneBadge(zone, shotTag),
    confidence,
  };
}

/**
 * Aggregates multi-keyframe vision predictions across a video clip:
 * - Resolves dominant Exterior vs Interior zone and exact Bulgarian shot label
 * - Detects continuous walkaround transitions (`ЕКСТЕРИОР → ИНТЕРИОР` or `ИНТЕРИОР → ЕКСТЕРИОР`)
 *   with exact transition timestamp!
 */
export function summarizeClipKeyframesVision(keyframes: ReadonlyArray<ClipKeyframeVision>): {
  zone: PhotoZone;
  zoneConfidence: number;
  shotTag: PhotoShotTag;
  shotLabelBg: string;
  exactBadgeBg: string;
  isMixedWalkaround: boolean;
  walkaroundTransitionSec: number | null;
} {
  if (!keyframes.length) {
    const fallbackTag: PhotoShotTag = "ext_front_34";
    return {
      zone: "exterior",
      zoneConfidence: 0.75,
      shotTag: fallbackTag,
      shotLabelBg: PHOTO_SHOT_LABELS_BG[fallbackTag],
      exactBadgeBg: formatShortZoneBadge("exterior", fallbackTag),
      isMixedWalkaround: false,
      walkaroundTransitionSec: null,
    };
  }

  const ordered = [...keyframes].sort((a, b) => a.tSec - b.tSec);
  let extWeight = 0;
  let intWeight = 0;
  for (const kf of ordered) {
    if (kf.zone === "interior") intWeight += Math.max(0.5, kf.confidence);
    else extWeight += Math.max(0.5, kf.confidence);
  }

  const dominantZone: PhotoZone = intWeight > extWeight ? "interior" : "exterior";
  const matchingFrames = ordered.filter((k) => k.zone === dominantZone);
  const bestFrame =
    matchingFrames.reduce((best, cur) => (cur.confidence > best.confidence ? cur : best), matchingFrames[0]) ||
    ordered[0];

  // Detect genuine walkaround transition (e.g. first frame(s) exterior -> later frame(s) interior)
  let isMixedWalkaround = false;
  let walkaroundTransitionSec: number | null = null;
  if (ordered.length >= 2) {
    const firstZone = ordered[0].zone;
    for (let i = 1; i < ordered.length; i++) {
      if (
        ordered[i].zone !== firstZone &&
        ordered[i].confidence >= 0.56 &&
        ordered[0].confidence >= 0.56
      ) {
        isMixedWalkaround = true;
        walkaroundTransitionSec = round2((ordered[i - 1].tSec + ordered[i].tSec) / 2);
        break;
      }
    }
  }

  const avgConf =
    matchingFrames.reduce((s, k) => s + k.confidence, 0) / Math.max(1, matchingFrames.length);

  return {
    zone: dominantZone,
    zoneConfidence: round2(clamp(avgConf, 0.5, 0.99)),
    shotTag: bestFrame.shotTag,
    shotLabelBg: PHOTO_SHOT_LABELS_BG[bestFrame.shotTag] || bestFrame.exactBadgeBg,
    exactBadgeBg:
      bestFrame.exactBadgeBg || formatShortZoneBadge(dominantZone, bestFrame.shotTag),
    isMixedWalkaround,
    walkaroundTransitionSec,
  };
}

/**
 * Resolves the live active Exterior / Interior zone and exact HUD badge at timestamp `srcTimeSec`
 * inside a video clip (supporting real-time switching during walkaround videos!).
 */
export function resolveClipActiveVisionAtTime(
  clip: Pick<
    ClipOpticalSummary,
    "zone" | "shotTag" | "exactBadgeBg" | "keyframeVisions" | "manualZoneOverride"
  >,
  srcTimeSec: number,
): {
  zone: PhotoZone;
  shotTag: PhotoShotTag;
  exactBadgeBg: string;
} {
  const fallbackZone: PhotoZone =
    clip.zone || inferZoneFromShotTag(clip.shotTag) || "exterior";
  const fallbackTag: PhotoShotTag =
    clip.shotTag || (fallbackZone === "interior" ? "int_cockpit" : "ext_front_34");
  const fallbackBadge =
    clip.exactBadgeBg || formatShortZoneBadge(fallbackZone, fallbackTag);

  if (clip.manualZoneOverride || !clip.keyframeVisions || clip.keyframeVisions.length <= 1) {
    return {
      zone: fallbackZone,
      shotTag: fallbackTag,
      exactBadgeBg: fallbackBadge,
    };
  }

  // Pick nearest sampled keyframe to `srcTimeSec`
  let nearest = clip.keyframeVisions[0];
  let bestDist = Math.abs(srcTimeSec - nearest.tSec);
  for (let i = 1; i < clip.keyframeVisions.length; i++) {
    const kf = clip.keyframeVisions[i];
    const dist = Math.abs(srcTimeSec - kf.tSec);
    if (dist < bestDist) {
      bestDist = dist;
      nearest = kf;
    }
  }

  return {
    zone: nearest.zone,
    shotTag: nearest.shotTag,
    exactBadgeBg:
      nearest.exactBadgeBg || formatShortZoneBadge(nearest.zone, nearest.shotTag),
  };
}

const SHOT_TAG_ORDER_PRIORITY: Partial<Record<PhotoShotTag, number>> = {
  ext_front_hero: 1,
  ext_front_34: 2,
  ext_grille: 3,
  ext_headlight: 4,
  ext_side_profile: 5,
  ext_wheel: 6,
  ext_rear_34: 7,
  ext_rear: 8,
  ext_taillight: 9,
  ext_exhaust: 10,
  ext_engine: 11,
  ext_roof: 12,
  ext_detail: 13,
  int_cockpit: 20,
  int_gauges: 21,
  int_screen_console: 22,
  int_camera_screen: 23,
  int_gear_climate: 24,
  int_front_seats: 25,
  int_door_panel: 26,
  int_audio: 27,
  int_sunroof: 28,
  int_rear_seats: 29,
  int_trunk: 30,
  int_detail: 31,
};

/**
 * Orders all uploaded video clips into a natural cinematic automotive walkaround:
 * 1. Exterior clips (Front -> Profile -> Rear -> Wheels/Engine)
 * 2. Continuous Exterior -> Interior walkaround transition clips
 * 3. Interior cabin clips (Steering & Cockpit -> Multimedia -> Seats -> Rear/Trunk)
 * Preserves 100% of clips without dropping a single one!
 */
export function sortClipsExteriorThenInterior<T extends Pick<ClipOpticalSummary, "clipIndex" | "zone" | "shotTag" | "isMixedWalkaround" | "keyframeVisions">>(
  clips: ReadonlyArray<T>,
): T[] {
  return [...clips]
    .sort((a, b) => {
      const rankGroup = (c: T): number => {
        const firstZone = c.keyframeVisions?.[0]?.zone || c.zone || "exterior";
        if (c.isMixedWalkaround) {
          return firstZone === "exterior" ? 1 : 2;
        }
        return (c.zone || "exterior") === "exterior" ? 0 : 3;
      };
      const ga = rankGroup(a);
      const gb = rankGroup(b);
      if (ga !== gb) return ga - gb;

      const pa = (a.shotTag && SHOT_TAG_ORDER_PRIORITY[a.shotTag]) || 15;
      const pb = (b.shotTag && SHOT_TAG_ORDER_PRIORITY[b.shotTag]) || 15;
      if (pa !== pb) return pa - pb;
      return a.clipIndex - b.clipIndex;
    })
    .map((c, idx) => ({ ...c, clipIndex: idx }));
}

/**
 * Generates authentic Bulgarian script, on-screen badges, and social media post
 * from a real IS AUTO Varna car listing (or custom car title/price), dynamically synchronized
 * with recognized Exterior & Interior video clips and detected cabin features!
 */
export function buildListingAutoScript(
  car: Pick<CarListing, "title" | "priceEur" | "priceText" | "specs" | "extras" | "description" | "vatNote"> | null,
  fallbackTitle = "",
  fallbackPriceEur = 0,
  recognizedClips?: ReadonlyArray<
    Pick<ClipOpticalSummary, "included" | "zone" | "shotTag" | "isMixedWalkaround" | "detectedInteriorFeaturesBg">
  >,
): {
  onScreenTitle: string;
  onScreenSubtitle: string;
  voiceoverText: string;
  socialCaptionBg: string;
  hashtags: string[];
} {
  const cleanTitle = (car?.title || fallbackTitle || "IS AUTO ВАРНА • ПРЕМИУМ АВТОМОБИЛ")
    .split("/")[0]
    .trim();
  const quote = car
    ? calculateCarLeasingQuote(car)
    : calculateCarLeasingQuote({
        priceEur: fallbackPriceEur,
        priceText: fallbackPriceEur > 0 ? `${fallbackPriceEur} €` : "",
      });

  const specBits: string[] = [];
  if (car?.specs.year) specBits.push(`${car.specs.year} година`);
  if (car?.specs.powerHp) specBits.push(`${car.specs.powerHp} конски сили`);
  if (car?.specs.fuel) specBits.push(car.specs.fuel.toLowerCase());
  if (car?.specs.transmission) specBits.push(car.specs.transmission.toLowerCase());

  const activeClips = (recognizedClips || []).filter((c) => c.included !== false);
  const hasInteriorVideo = activeClips.some(
    (c) => c.zone === "interior" || c.isMixedWalkaround,
  );

  // Collect visual interior features recognized in the videos + interior extras from the listing
  const visualInteriorFeatures = Array.from(
    new Set(
      activeClips.flatMap((c) => c.detectedInteriorFeaturesBg || []).filter(Boolean),
    ),
  );
  const categorized = categorizeExtras(car?.extras || []);
  const extExtras = categorized.exteriorExtras
    .filter((e) => e.length >= 3 && e.length <= 36)
    .slice(0, 2);
  const intExtras = Array.from(
    new Set([
      ...visualInteriorFeatures,
      ...categorized.interiorExtras.filter((e) => e.length >= 3 && e.length <= 36),
    ]),
  ).slice(0, 3);

  let vo = `Вижте отблизо ${cleanTitle} в Автокъща ИС АУТО Варна! `;
  if (specBits.length > 0) {
    vo += `${specBits.join(", ")}. `;
  }
  if (extExtras.length > 0) {
    vo += `Отвън впечатлява с ${extExtras.join(" и ")}. `;
  }
  if (intExtras.length > 0) {
    vo += `В интериора ви очакват ${intExtras.join(", ")}. `;
  } else if (hasInteriorVideo) {
    vo += `Запазен и комфортен интериор с внимание към всеки детайл. `;
  } else {
    const topExtras = (car?.extras || []).filter((e) => e.length >= 3 && e.length <= 36).slice(0, 3);
    if (topExtras.length > 0) {
      vo += `Оборудван с ${topExtras.join(", ")}. `;
    }
  }

  if (quote.hasPrice) {
    vo += `Цена ${quote.priceBadgeText}, или на гъвкав лизинг с 20 процента първоначална вноска и около ${quote.monthlyInstallmentRoundedEur} евро на месец. `;
  } else {
    vo += `Предлага се с гъвкав лизинг, бързо одобрение и възможност за бартер. `;
  }
  vo += `Очакваме ви във Варна, Бизнес парк сграда Б6!`;

  const subtitle = quote.hasPrice
    ? `${quote.priceBadgeText} • ~${quote.monthlyValueText}`
    : IS_AUTO_DEALER.name;

  const captionLines = [
    `🔥 ${car?.title || cleanTitle}`,
    specBits.length ? `⚙️ ${specBits.join(" • ")}` : "",
    intExtras.length ? `🛋️ Интериор: ${intExtras.join(" • ")}` : "",
    quote.hasPrice
      ? `💶 Цена: ${quote.priceBadgeText}\n💳 Лизинг: 20% (${quote.downPaymentValueText}) • ~${quote.monthlyValueText} (${quote.termMonths} мес.)`
      : "💳 Гъвкав лизинг • Бързо одобрение • Бартер",
    `📍 ${IS_AUTO_DEALER.address}`,
    `📞 ${IS_AUTO_DEALER.phone}`,
    `🌐 ${IS_AUTO_DEALER.website}`,
  ].filter(Boolean);

  const makeTag = car?.specs.make
    ? `#${car.specs.make.toLowerCase().replace(/[^a-z0-9а-я]/gi, "")}`
    : "";

  return {
    onScreenTitle: cleanTitle.slice(0, 44),
    onScreenSubtitle: subtitle.slice(0, 56),
    voiceoverText: vo.trim(),
    socialCaptionBg: captionLines.join("\n"),
    hashtags: Array.from(
      new Set(
        [
          "#isauto",
          "#isautovarna",
          "#варна",
          "#автокъща",
          "#лизинг",
          "#автомобили",
          makeTag,
        ].filter(Boolean),
      ),
    ),
  };
}
