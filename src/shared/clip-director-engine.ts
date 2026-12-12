import { calculateCarLeasingQuote } from "./leasing-calculator";
import type { CarListing } from "./types";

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
}

export type VoiceMixMode = "smart_human_first" | "human_only" | "ai_narrator_lead";
export type AiVoiceChoice = "borislav" | "kalina" | "gemini_male" | "gemini_female" | "none";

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
  trimEndSec: 4,
  placement: "auto_smart",
  customStartSec: 0.2,
  showEngineBadge: true,
  duckCompetingAudio: true,
};

export interface DirectorCutSegment {
  idx: number;
  clipIndex: number;
  clipId: string;
  startSec: number;
  endSec: number;
  speed: number;
  framing: "smart_crop" | "blur_bg";
  cropXRatio: number;
  shotLabelBg: string;
  overlayCaption: string | null;
  audioRole: ClipAudioRole;
  hasHumanSpeech: boolean;
  keepOriginalAudio: boolean;
  outStart: number;
  outEnd: number;
  transitionIn: "none" | "fade" | "dissolve";
}

export interface CarSoundSchedule {
  enabled: boolean;
  outStart: number;
  outEnd: number;
  srcTrimStart: number;
  srcTrimEnd: number;
  replacesClipIndex: number | null;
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
    "autoExposureOffset" | "autoTempOffset" | "autoShadowsLift" | "autoHighlightsRecover"
  > | null,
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

  const autoExp = config.autoMatchClips && clipOptical ? clipOptical.autoExposureOffset : 0;
  const autoTemp = config.autoMatchClips && clipOptical ? clipOptical.autoTempOffset : 0;
  const autoShad = config.autoMatchClips && clipOptical ? clipOptical.autoShadowsLift : 0;
  const autoHigh = config.autoMatchClips && clipOptical ? clipOptical.autoHighlightsRecover : 0;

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
 * Finds the punchiest engine/rev burst window in an uploaded car sound file
 * so the user gets an instant ideal default trim window.
 */
export function findPeakEngineWindow(
  samples: Float32Array,
  sampleRate: number,
  desiredDurSec = 4.0,
): { startSec: number; endSec: number; peakSec: number } {
  const totalSec = samples.length / Math.max(1, sampleRate);
  if (totalSec <= desiredDurSec + 0.25) {
    return { startSec: 0, endSec: round2(totalSec), peakSec: round2(totalSec / 2) };
  }

  const step = Math.max(256, Math.round(sampleRate * 0.1));
  const numSteps = Math.floor(samples.length / step);
  const env = new Float32Array(numSteps);
  let maxVal = 0;
  let maxIdx = 0;

  for (let i = 0; i < numSteps; i++) {
    let sum = 0;
    const base = i * step;
    for (let j = 0; j < step; j++) {
      const s = samples[base + j];
      sum += s * s;
    }
    const rms = Math.sqrt(sum / step);
    env[i] = rms;
    if (rms > maxVal) {
      maxVal = rms;
      maxIdx = i;
    }
  }

  const peakSec = (maxIdx * step) / sampleRate;
  // Position peak ~35% into the window so cold-start buildup + rev decay are both captured
  let startSec = Math.max(0, peakSec - desiredDurSec * 0.35);
  let endSec = startSec + desiredDurSec;
  if (endSec > totalSec) {
    endSec = totalSec;
    startSec = Math.max(0, totalSec - desiredDurSec);
  }
  return {
    startSec: round2(startSec),
    endSec: round2(endSec),
    peakSec: round2(peakSec),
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
 * Builds the guaranteed ALL-CLIPS render timeline.
 *
 * Key invariants enforced by construction:
 * 1. EVERY included clip (`0 .. N-1`) is GUARANTEED to appear in `segments` — ZERO dropped clips!
 * 2. Any clip with human speech (`audioRole === "speech"` or `hasHumanSpeech`) keeps its full
 *    spoken range at `speed = 1.0` so the person is NEVER cut off or pitch-shifted!
 * 3. If a car engine sound is enabled, it is cleanly scheduled (intro hook, synced to its source clip,
 *    custom time, or smartest non-speech window) with automatic ducking windows for competing audio.
 */
export function buildAllClipsTimeline(params: {
  clips: ReadonlyArray<ClipOpticalSummary>;
  voiceConfig: VoiceMixConfig;
  carSoundConfig: CarSoundConfig;
  ttsDurationSec: number;
  outroEnabled: boolean;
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

  const aiByClip = new Map<number, NonNullable<typeof params.aiSuggestions>[number]>();
  for (const s of params.aiSuggestions || []) {
    if (!aiByClip.has(s.clipIndex)) {
      aiByClip.set(s.clipIndex, s);
    }
  }

  // Build ordered segments guaranteeing 100% of enabled clips are present!
  const rawSegments: Array<Omit<DirectorCutSegment, "idx" | "outStart" | "outEnd">> = [];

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
      // Smart default B-roll trim: keep clip lively while preserving the core footage
      const span = userMaxEnd - userMinStart;
      if (enabledClips.length >= 4 && span > 6.5) {
        // Trim only gentle 0.25s camera shake at start if clip is very long, keeping up to 6.5s
        startSec = Math.min(userMinStart + 0.2, Math.max(userMinStart, userMaxEnd - 6.5));
        endSec = Math.min(userMaxEnd, startSec + 6.5);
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
      transitionIn: rawSegments.length === 0 ? "none" : clipIsSpeech ? "fade" : "dissolve",
    });
  }

  // If AI narrator is active and longer than the sum of clips, gently extend ONLY non-speech B-roll
  // clips within their real remaining duration (NEVER cutting speech clips and NEVER dropping clips!).
  const calcBodyDur = () =>
    rawSegments.reduce((sum, s) => sum + Math.max(0.4, (s.endSec - s.startSec) / s.speed), 0);

  const wantTtsExtension =
    params.voiceConfig.mode !== "human_only" &&
    params.voiceConfig.aiVoiceChoice !== "none" &&
    params.ttsDurationSec > 0.5;

  if (wantTtsExtension) {
    const targetBody = params.ttsDurationSec + 0.45;
    let deficit = targetBody - calcBodyDur();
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
  }

  // Compute exact sequential timeline positions
  let cursor = 0;
  const segments: DirectorCutSegment[] = rawSegments.map((seg, idx) => {
    const dur = Math.max(0.4, (seg.endSec - seg.startSec) / seg.speed);
    const outStart = round2(cursor);
    const outEnd = round2(cursor + dur);
    cursor = outEnd;
    return { ...seg, idx, outStart, outEnd };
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
    const soundDur = Math.min(Math.max(0.5, srcEnd - srcStart), Math.max(0.8, bodyDurationSec));

    let outStart = 0.15;
    let replacesClipIndex: number | null = null;

    if (params.carSoundConfig.placement === "intro_hook") {
      outStart = 0.15;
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
      // auto_smart: prefer synced car_sound clip, else largest non-speech B-roll gap, else intro 0.15s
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
          outStart = 0.15;
        }
      }
    }

    const outEnd = round2(Math.min(bodyDurationSec, outStart + soundDur));
    carSoundSchedule = {
      enabled: true,
      outStart: round2(outStart),
      outEnd,
      srcTrimStart: round2(srcStart),
      srcTrimEnd: round2(Math.min(srcEnd, srcStart + (outEnd - outStart))),
      replacesClipIndex,
    };
  }

  // Compute narrator start & ducking windows so AI voice NEVER drowns out human speech or engine rev
  const duckGain = Math.pow(10, clamp(params.voiceConfig.duckBackgroundDb, -30, -6) / 20);
  const narratorDuckWindows: Array<{ startSec: number; endSec: number; gainLinear: number }> = [];

  for (const sw of speechWindows) {
    // In smart_human_first, duck AI narrator almost silent (-24 dB) when the human speaks!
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
      endSec: round2(carSoundSchedule.outEnd + 0.15),
      gainLinear: 0.16,
    });
  }

  // Pick cleanest start time for AI narrator (if enabled):
  // If intro hook car sound is at 0.15s and brief (< 3.5s) and we have room, let the rev breathe 1.2s first!
  let narratorStartSec: number | null = null;
  if (params.voiceConfig.mode !== "human_only" && params.voiceConfig.aiVoiceChoice !== "none") {
    if (
      carSoundSchedule &&
      carSoundSchedule.outStart < 0.6 &&
      carSoundSchedule.outEnd <= 3.6 &&
      bodyDurationSec - carSoundSchedule.outEnd >= Math.min(4, params.ttsDurationSec * 0.7)
    ) {
      narratorStartSec = round2(Math.max(0.2, carSoundSchedule.outEnd - 0.35));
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

/**
 * Generates authentic Bulgarian script, on-screen badges, and social media post
 * from a real IS AUTO Varna car listing (or custom car title/price).
 */
export function buildListingAutoScript(
  car: Pick<CarListing, "title" | "priceEur" | "priceText" | "specs" | "extras" | "description" | "vatNote"> | null,
  fallbackTitle = "",
  fallbackPriceEur = 0,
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

  const topExtras = (car?.extras || [])
    .filter((e) => e.length >= 3 && e.length <= 36)
    .slice(0, 3);

  let vo = `Вижте отблизо ${cleanTitle} в Автокъща ИС АУТО Варна! `;
  if (specBits.length > 0) {
    vo += `${specBits.join(", ")}. `;
  }
  if (topExtras.length > 0) {
    vo += `Оборудван с ${topExtras.join(", ")}. `;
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
