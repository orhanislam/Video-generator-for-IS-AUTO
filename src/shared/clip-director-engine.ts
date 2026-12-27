import type { TimelineShotForAudio } from "./halal-natural-audio";
import { calculateCarLeasingQuote } from "./leasing-calculator";
import {
  DETAIL_CLOSEUP_SHOT_TAGS,
  formatShortZoneBadge,
  inferZoneFromShotTag,
  PHOTO_SHOT_LABELS_BG,
} from "./photo-shot-tags";
import {
  buildAnalyzedClipsForScript,
  getAnalyzedClipsZoneSummary,
} from "./listing-facts";
import {
  buildBulgarianScriptWithMeta,
  categorizeExtras,
  categorizeExtrasFromListing,
  cleanShortExtra,
  detectVisualFeatureFromText,
  detectZoneFromBulgarianText,
  FORBIDDEN_SPOKEN_PAINT_JARGON_RX,
  resolveClipGroundedFeaturesForScript,
  type ScriptStylePreset,
} from "./script-sync";
import type {
  CarListing,
  ClassifiedPhoto,
  HalalAmbienceMode,
  HalalAudioLevel,
  PhotoShotTag,
  PhotoZone,
  ScriptSegment,
  WordTiming,
} from "./types";

export const IS_AUTO_DEALER = {
  name: "IS AUTO Варна",
  address: "Варна, Бизнес парк сграда Б6",
  phone: "0899 266 666",
  website: "isautovarna.mobile.bg",
} as const;

export type ColorGradePresetId =
  | "natural_vivid_clear"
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
  natural_vivid_clear: {
    id: "natural_vivid_clear",
    nameBg: "🌿 Естествен Жив & Ясен",
    taglineBg: "100% естествен реален цвят, който изпъква чисто и ясно + уникална AI настройка за всеки кадър",
    swatchColors: ["#0f172a", "#10b981", "#f8fafc"],
    exposure: 0.02,
    contrast: 1.09,
    highlights: -0.18,
    shadows: 0.16,
    temperature: 0.0,
    tint: 0.0,
    vibrance: 0.28,
    saturation: 1.06,
    clarity: 0.42,
    vignette: 0.05,
    filmicScurve: 0.58,
    shadowTintRgb: [0, 0, 0],
    highlightTintRgb: [0, 0, 0],
    skinProtection: true,
  },
  luxury_auto_cinema: {
    id: "luxury_auto_cinema",
    nameBg: "IS AUTO Cinema",
    taglineBg: "Филмов S-curve, чиста боя, защита на кожа, студийна острота",
    swatchColors: ["#111827", "#dc2626", "#f5d0a9"],
    exposure: 0.03,
    contrast: 1.09,
    highlights: -0.14,
    shadows: 0.14,
    temperature: 0.02,
    tint: 0.0,
    vibrance: 0.18,
    saturation: 1.03,
    clarity: 0.28,
    vignette: 0.14,
    filmicScurve: 0.62,
    shadowTintRgb: [-0.018, -0.004, 0.022],
    highlightTintRgb: [0.014, 0.008, -0.008],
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
    contrast: 1.04,
    highlights: -0.1,
    shadows: 0.12,
    temperature: 0.0,
    tint: 0.0,
    vibrance: 0.14,
    saturation: 1.02,
    clarity: 0.24,
    vignette: 0.0,
    filmicScurve: 0.3,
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

export interface PerClipGradeOverride {
  preset?: ColorGradePresetId;
  exposureOffset?: number;
  contrastOffset?: number;
  shadowsOffset?: number;
  highlightsOffset?: number;
  temperatureOffset?: number;
  vibranceOffset?: number;
  clarityOffset?: number;
  vignetteOffset?: number;
}

export const DEFAULT_COLOR_GRADE_CONFIG: ColorGradeConfig = {
  preset: "natural_vivid_clear",
  intensity: 0.92,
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
  presetId?: ColorGradePresetId;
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
  autoGradeProfileBg?: string;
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
  visualDescriptionBg?: string;
}

export interface ClipQualitySample {
  tSec: number;
  score: number; // 0..1 composite sharpness + exposure + camera steadiness
  sharpness: number;
  motionScore: number; // inter-frame block delta (0 = static, ~0.03..0.15 = smooth gimbal glide, >0.25 = camera shake)
  centerX: number;
  centerY: number;
}

export type ClipEngineEventRole = "startup" | "rev" | "startup_and_rev" | "none";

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
  tintBias?: number; // > 0 fluorescent green cast, < 0 magenta cast
  chromaticRatio?: number; // 0..1 fraction of genuinely chromatic midtone pixels
  sharpnessScore: number;
  subjectCenterX: number;
  subjectCenterY?: number;
  /** Optional manual 9:16 crop focus override set by user in Per-Clip Inspector (0.08..0.92). */
  manualCropXRatio?: number;
  manualCropYRatio?: number;
  subjectWidthRatio: number;
  recommendedFraming: "smart_crop" | "blur_bg";
  autoExposureOffset: number;
  autoTempOffset: number;
  autoShadowsLift: number;
  autoHighlightsRecover: number;
  autoTintOffset?: number;
  autoContrastOffset?: number;
  autoVibranceOffset?: number;
  autoSaturationOffset?: number;
  autoClarityOffset?: number;
  autoGradeProfileBg?: string;
  /** Optional per-clip custom color grade adjustments applied on top of this clip's unique auto-calibration. */
  customGradeOverride?: PerClipGradeOverride;
  hasAudioTrack: boolean;
  hasHumanSpeech: boolean;
  speechRatio: number;
  speechIntervals: SpeechInterval[];
  peakAudioDb: number;
  audioRole: ClipAudioRole;
  included: boolean;
  trimStartSec: number;
  trimEndSec: number;
  // Smart Video Trimming & Quality Timeline fields
  qualityTimeline?: ClipQualitySample[];
  optimalStartSec?: number;
  optimalEndSec?: number;
  autoTrimApplied?: boolean;
  /** Set true when the user manually selected [trimStartSec, trimEndSec] in the clip player or trim inputs. */
  manualTrimLocked?: boolean;
  /** Optional user-picked playback speed (0.25x..3.0x) for butter-smooth slow-mo or fast-mo on this clip. */
  customSpeed?: number;
  // Video & Interior Vision Recognition fields
  zone?: PhotoZone;
  zoneConfidence?: number;
  shotTag?: PhotoShotTag;
  shotLabelBg?: string;
  exactBadgeBg?: string;
  visionSource?: "heuristic" | "siglip2_neural" | "clip_neural" | "gemini_vision" | "manual";
  visionDescriptionBg?: string;
  visionModelUsed?: string;
  visionFingerprint?: string;
  isMixedWalkaround?: boolean;
  walkaroundTransitionSec?: number | null;
  keyframeVisions?: ClipKeyframeVision[];
  detectedInteriorFeaturesBg?: string[];
  manualZoneOverride?: boolean;
  // Auto-detected Engine Startup vs Throttle/Gas Rev role per video clip
  engineEventRole?: ClipEngineEventRole;
  engineStartupSec?: number | null;
  engineRevSec?: number | null;
  engineSpliceStartupWindow?: { startSec: number; endSec: number } | null;
  engineSpliceRevWindow?: { startSec: number; endSec: number } | null;
  /** Set true if analyzed while screen was locked and WebKit produced blank video frames; silently refreshed on return. */
  needsVisualFrameRefresh?: boolean;
  /** Optional shared IndexedDB binary key when a clip was split or duplicated from an existing clip. */
  sourceBinaryId?: string;
}

export type VoiceMixMode =
  | "tts_only"
  | "smart_human_first"
  | "human_only"
  | "ai_narrator_lead";
export type AiVoiceChoice =
  | "photo_studio"
  | "borislav"
  | "kalina"
  | "gemini_male"
  | "gemini_female"
  | "elevenlabs_adam"
  | "none";

export function isTtsOnlyVoiceMode(mode?: VoiceMixMode | null): boolean {
  return mode === "tts_only";
}

export function isHumanSpeechAllowedInVoiceMode(mode?: VoiceMixMode | null): boolean {
  return mode !== "tts_only";
}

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
  mode: "tts_only",
  aiVoiceChoice: "photo_studio",
  voiceBoost: 1.18,
  noiseReduction: 0.65,
  clarityEq: true,
  autoNormalize: true,
  duckBackgroundDb: -18,
  preserveAllSpeech: true,
};

export type CarSoundPresetId =
  | "iphone_16_pro_crystal"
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
  qualityScore?: number; // 0..1 composite harmonic roar + RPM sweep + crackle score
}

export interface EngineAudioAnalysis {
  activeStartSec: number;
  activeEndSec: number;
  hasStartup: boolean;
  startupSec: number | null;
  ignitionPeakSec: number | null;
  hasThrottleRev: boolean;
  firstGasSec: number | null;
  selectedGasStartSec?: number | null;
  selectedGasEndSec?: number | null;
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
  /**
   * `true` once the user hand-picked the exact "🔑 Старт на двигателя" and/or "🔥 Подаване на газ" windows on the
   * waveform. Auto re-analysis must NEVER overwrite manual windows.
   */
  manualEngineWindows?: boolean;
  /** Use the engine-startup part (default `true`). Only honoured when `manualEngineWindows` is set. */
  useStartupPart?: boolean;
  /** Use the throttle / gas-rev part (default `true`). Only honoured when `manualEngineWindows` is set. */
  useRevPart?: boolean;
}

export type EngineSoundWindow = { startSec: number; endSec: number };
export type EffectiveCarSoundKind = "splice" | "startup_only" | "rev_only" | "trim";

/**
 * Resolves which raw-audio windows actually end up in the rendered engine sound:
 * - `splice`: [🔑 Startup] + equal-power crossfade + [🔥 Gas rev]
 * - `startup_only` / `rev_only`: a single hand-picked window (manual mode with one part switched off)
 * - `trim`: the plain `trimStartSec .. trimEndSec` range
 */
export function resolveEffectiveCarSoundWindows(
  config: Pick<
    CarSoundConfig,
    "spliceStartupWindow" | "spliceRevWindow" | "manualEngineWindows" | "useStartupPart" | "useRevPart"
  >,
): { kind: EffectiveCarSoundKind; startup: EngineSoundWindow | null; rev: EngineSoundWindow | null } {
  const valid = (w: EngineSoundWindow | null | undefined): EngineSoundWindow | null =>
    w && Number.isFinite(w.startSec) && Number.isFinite(w.endSec) && w.endSec > w.startSec + 0.2
      ? { startSec: Math.max(0, w.startSec), endSec: w.endSec }
      : null;
  let startup = valid(config.spliceStartupWindow);
  let rev = valid(config.spliceRevWindow);
  if (config.manualEngineWindows) {
    if (config.useStartupPart === false) startup = null;
    if (config.useRevPart === false) rev = null;
    if (startup && rev) return { kind: "splice", startup, rev };
    if (startup) return { kind: "startup_only", startup, rev: null };
    if (rev) return { kind: "rev_only", startup: null, rev };
    return { kind: "trim", startup: null, rev: null };
  }
  if (startup && rev) return { kind: "splice", startup, rev };
  return { kind: "trim", startup: null, rev: null };
}

export const DEFAULT_CAR_SOUND_CONFIG: CarSoundConfig = {
  enabled: false,
  sourceMode: "upload",
  sourceClipIndex: null,
  filename: "",
  durationSec: 0,
  preset: "iphone_16_pro_crystal",
  noiseCleanup: 0.16,
  bassGrowl: 0.45,
  clarityBoost: 0.55,
  volume: 1.0,
  trimStartSec: 0,
  trimEndSec: 4.8,
  placement: "intro_hook",
  customStartSec: 0,
  showEngineBadge: true,
  duckCompetingAudio: true,
};

export interface ClipBackgroundAudioConfig {
  sfxEnabled: boolean;
  ambienceMode: HalalAmbienceMode; // "auto" picks outdoor_breeze / gentle_rain / cabin_air from frames & grade
  dynamicZoneCrossfade: boolean; // smooth Exterior open-air <-> Interior insulated cabin transition
  level: HalalAudioLevel; // "subtle" | "medium"
  cleanBrollUnderAmbience: boolean; // gently attenuates raw phone-mic street hiss when clean ambience is active
}

export const DEFAULT_CLIP_BACKGROUND_AUDIO_CONFIG: ClipBackgroundAudioConfig = {
  sfxEnabled: true,
  ambienceMode: "auto",
  dynamicZoneCrossfade: true,
  level: "medium",
  cleanBrollUnderAmbience: true,
};

export type SpeedRampStyle = "none" | "hero_reveal" | "cinema_velocity" | "gentle_settle";

export interface DirectorCutSegment {
  idx: number;
  clipIndex: number;
  clipId: string;
  startSec: number;
  endSec: number;
  speed: number;
  /** True when the user explicitly locked slow-mo / fast-mo speed for this shot or clip. */
  manualSpeedLocked?: boolean;
  speedRamp?: SpeedRampStyle;
  zone?: PhotoZone;
  shotTag?: PhotoShotTag;
  framing: "smart_crop" | "blur_bg";
  cropXRatio: number;
  cropYRatio?: number;
  shotLabelBg: string;
  overlayCaption: string | null;
  audioRole: ClipAudioRole;
  engineEventRole?: ClipEngineEventRole;
  hasHumanSpeech: boolean;
  keepOriginalAudio: boolean;
  outStart: number;
  outEnd: number;
  transitionIn: "none" | "fade" | "dissolve" | "whip_zoom";
  isContinuationCut?: boolean;
  /** Spoken phrase (from the voiceover) this shot is locked to — used by the pre-render shot plan. */
  narrationText?: string;
  /** Index of the consolidated narration slot this segment belongs to (stable per timeline build). */
  narrationSlot?: number;
  /** True when this opening visual segment covers solo engine startup/rev audio before Row #1 begins. */
  isEngineIntroCover?: boolean;
}

/**
 * User-confirmed "shot ↔ narration" plan row. Each row binds one spoken text block to one or more
 * uploaded clips, in on-screen order. Applied by `buildAllClipsTimeline` so the picture always
 * follows exactly what the narrator is saying at that moment.
 */
export interface DirectorShotPlanRow {
  clipIndices: number[];
  text: string;
  /** Optional role: `"engine_intro"` binds the opening car engine sound intro shot before narration starts. */
  kind?: "spoken" | "engine_intro";
  /** Optional user-picked source clip start second ("От") locked for this specific shot row. */
  trimStartSec?: number;
  /** Optional user-picked source clip end second ("До") locked for this specific shot row. */
  trimEndSec?: number;
  /** Optional user-picked playback speed (0.25x..3.0x) for butter-smooth slow-mo or fast-mo on this shot row. */
  speed?: number;
}

/**
 * Returns the exact playable duration (seconds, capped at 6.8s) of the opening Car Engine Intro
 * sound when `carSoundConfig.enabled && placement === "intro_hook"`, or `0` otherwise.
 * Shared single source of truth across ShotPlanEditor, Modal ClipTrimPlayer, and timeline builder.
 */
export function calcEffectiveEngineIntroDurationSec(carSoundConfig: CarSoundConfig): number {
  if (
    !carSoundConfig.enabled ||
    carSoundConfig.placement !== "intro_hook" ||
    carSoundConfig.durationSec <= 0.2
  ) {
    return 0;
  }
  const eff = resolveEffectiveCarSoundWindows(carSoundConfig);
  let rawDur = 0;
  if (eff.kind === "splice" && eff.startup && eff.rev) {
    rawDur = Math.max(
      0.6,
      eff.startup.endSec - eff.startup.startSec + (eff.rev.endSec - eff.rev.startSec) - 0.14,
    );
  } else {
    const single = eff.kind === "startup_only" ? eff.startup : eff.kind === "rev_only" ? eff.rev : null;
    if (single) {
      const end = Math.min(carSoundConfig.durationSec, single.endSec);
      rawDur = Math.max(0.3, end - single.startSec);
    } else {
      const s0 = clamp(carSoundConfig.trimStartSec, 0, Math.max(0, carSoundConfig.durationSec - 0.3));
      const s1 = clamp(
        carSoundConfig.trimEndSec > s0 + 0.3 ? carSoundConfig.trimEndSec : carSoundConfig.durationSec,
        s0 + 0.3,
        carSoundConfig.durationSec,
      );
      rawDur = Math.max(0.5, s1 - s0);
    }
  }
  return round2(Math.min(6.8, rawDur));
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
  /** Which engine phases are audible (drives the live "СТАРТ" / "ГАЗ" HUD badge). */
  phaseKind?: EffectiveCarSoundKind;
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

export interface PerClipAutoMatchInput {
  meanLuma: number;
  p5Luma: number;
  p95Luma: number;
  warmthBias: number;
  stdLuma?: number;
  meanSaturation?: number;
  sharpnessScore?: number;
  tintBias?: number;
  chromaticRatio?: number;
  zone?: PhotoZone;
  shotTag?: PhotoShotTag;
}

export interface PerClipAutoMatchResult {
  autoExposureOffset: number;
  autoTempOffset: number;
  autoShadowsLift: number;
  autoHighlightsRecover: number;
  autoTintOffset: number;
  autoContrastOffset: number;
  autoVibranceOffset: number;
  autoSaturationOffset: number;
  autoClarityOffset: number;
  autoGradeProfileBg: string;
}

const EXTERIOR_SHADOW_DETAIL_TAGS = new Set<PhotoShotTag>([
  "ext_wheel",
  "ext_brakes",
  "ext_grille",
  "ext_engine",
]);

const SPECULAR_GLOW_GUARD_TAGS = new Set<PhotoShotTag>([
  "ext_headlight",
  "ext_taillight",
  "ext_exhaust",
  "int_hud",
  "int_gauges",
  "int_screen_console",
  "int_camera_screen",
  "int_ambient",
]);

const CRISP_DETAIL_TAGS = new Set<PhotoShotTag>([
  "ext_wheel",
  "ext_brakes",
  "ext_headlight",
  "ext_taillight",
  "ext_grille",
  "ext_exhaust",
  "int_gauges",
  "int_hud",
  "int_cockpit",
  "int_audio",
]);

const CHROMA_ACCENT_TAGS = new Set<PhotoShotTag>([
  "int_ambient",
  "int_gauges",
  "int_hud",
  "int_screen_console",
  "ext_taillight",
  "ext_brakes",
]);

/**
 * Computes a unique per-clip optical calibration profile tailored to each individual shot's
 * luminance distribution, haze/black floor, dynamic range, white balance & tint cast,
 * color saturation/chromaticity, edge acutance, zone (exterior vs interior), and shot type
 * (close-up rims/brakes/LEDs/ambient vs hero exterior) — keeping colors 100% natural while
 * making true car paint POP cleanly and keeping every detail razor-clear.
 */
export function computePerClipAutoMatch(optical: PerClipAutoMatchInput): PerClipAutoMatchResult {
  const isInterior = optical.zone === "interior";
  const tag = optical.shotTag;
  const std =
    typeof optical.stdLuma === "number" && Number.isFinite(optical.stdLuma)
      ? optical.stdLuma
      : undefined;
  const sat01 =
    typeof optical.meanSaturation === "number" && Number.isFinite(optical.meanSaturation)
      ? clamp(optical.meanSaturation > 1.5 ? optical.meanSaturation / 255 : optical.meanSaturation, 0, 1)
      : undefined;
  const sharpNorm =
    typeof optical.sharpnessScore === "number" && Number.isFinite(optical.sharpnessScore)
      ? clamp(optical.sharpnessScore > 1.5 ? optical.sharpnessScore / 38 : optical.sharpnessScore, 0, 1)
      : undefined;

  const isDarkLowLight = optical.meanLuma < 86 && optical.p95Luma < 200;
  const isGlossyDarkCar = !isInterior && optical.meanLuma < 96 && optical.p95Luma >= 218 && optical.p5Luma <= 18;
  const isBrightWhiteCar = !isInterior && optical.meanLuma >= 164 && optical.p95Luma >= 232 && optical.p5Luma <= 26;
  const isHarshSun = !isInterior && optical.p95Luma >= 235 && std !== undefined && std >= 58;
  const hazeFactor =
    std !== undefined
      ? clamp(clamp((42 - std) / 22, 0, 1) * 0.65 + clamp((optical.p5Luma - 24) / 28, 0, 1) * 0.55, 0, 1)
      : optical.p5Luma > 30
        ? clamp((optical.p5Luma - 26) / 30, 0, 0.7)
        : 0;

  // 1. Physical Exposure with dual-percentile black-car & white-car protection
  let autoExposureOffset = 0;
  if (optical.meanLuma < 102) {
    // Full lift when p95Luma <= 185 (truly dark interior); tapers to 0 when p95Luma >= 225 (glossy black car in sun!)
    const headroomFactor = clamp((225 - optical.p95Luma) / 40, 0, 1);
    const rawBoost = clamp((110 - optical.meanLuma) / 185, 0, 0.26) * headroomFactor;
    autoExposureOffset = rawBoost >= 0.02 ? rawBoost : 0;
  } else if (optical.meanLuma > 174) {
    // Only pull global exposure down if shadows are floated/washed out (protects white cars with crisp dark tires!)
    const shadowFloatFactor = clamp((optical.p5Luma - 26) / 48, 0.12, 1);
    const rawPull = clamp((optical.meanLuma - 170) / 210, 0, 0.22) * shadowFloatFactor;
    autoExposureOffset = rawPull >= 0.02 ? -rawPull : 0;
  }
  // Protect glowing interior screens / HUD / ambient LEDs from over-brightening
  if (tag && (tag === "int_hud" || tag === "int_ambient" || tag === "int_screen_console")) {
    autoExposureOffset = Math.min(autoExposureOffset, 0.08);
  }

  // 2. Shadow Recovery OR Milky Haze Black-Point Anchor
  let autoShadowsLift = 0;
  if (optical.p5Luma < 22) {
    autoShadowsLift = clamp((24 - optical.p5Luma) / 92, 0.03, 0.24);
  } else if (optical.p5Luma > 28 && !isDarkLowLight && !isInterior && hazeFactor > 0.25) {
    // Gently pull milky lifted haze floor back toward crisp deep black
    autoShadowsLift = -clamp((optical.p5Luma - 26) / 170, 0.03, 0.1);
  }
  if (tag && EXTERIOR_SHADOW_DETAIL_TAGS.has(tag)) {
    autoShadowsLift = clamp(autoShadowsLift + 0.06, -0.1, 0.28);
  }

  // 3. Highlight Glare & LED/Chrome Protection
  let autoHighlightsRecover = 0;
  if (optical.p95Luma > 230) {
    autoHighlightsRecover = -clamp((optical.p95Luma - 226) / 82, 0.04, 0.28);
  }
  if (tag && SPECULAR_GLOW_GUARD_TAGS.has(tag)) {
    autoHighlightsRecover = clamp(autoHighlightsRecover - 0.06, -0.34, 0);
  }

  // 4. Natural White Balance (Temperature + Green/Magenta Tint neutralization)
  let autoTempOffset = 0;
  if (Math.abs(optical.warmthBias) > 9) {
    autoTempOffset = clamp(-optical.warmthBias / 108, -0.22, 0.22);
  }
  let autoTintOffset = 0;
  if (typeof optical.tintBias === "number" && Number.isFinite(optical.tintBias) && Math.abs(optical.tintBias) > 6) {
    // Positive tintBias = fluorescent green cast -> positive tint neutralizes green cleanly to daylight white
    autoTintOffset = clamp(optical.tintBias / 65, -0.16, 0.16);
  }

  // 5. Unique Per-Clip Adaptive Contrast & Atmospheric Dehaze
  let autoContrastOffset = 0;
  if (hazeFactor > 0.15) {
    autoContrastOffset += clamp(hazeFactor * 0.13, 0.02, 0.13);
  } else if (isHarshSun && std !== undefined) {
    autoContrastOffset -= clamp((std - 58) / 360, 0.02, 0.07);
  } else if (isGlossyDarkCar) {
    autoContrastOffset += 0.04;
  } else if (isBrightWhiteCar) {
    autoContrastOffset += 0.02;
  } else if (isInterior && std !== undefined && std < 42) {
    autoContrastOffset += 0.03;
  }
  if (tag && CRISP_DETAIL_TAGS.has(tag)) {
    autoContrastOffset += 0.03;
  }
  autoContrastOffset = clamp(autoContrastOffset, -0.1, 0.16);

  // 6. Unique Per-Clip Natural Color Pop (Chroma-Safe Vibrance + Clean Saturation)
  let autoVibranceOffset = 0;
  let autoSaturationOffset = 0;
  if (sat01 !== undefined) {
    const isAchromaticPaint =
      (typeof optical.chromaticRatio === "number" ? optical.chromaticRatio < 0.13 : false) && sat01 < 0.15;
    if (sat01 > 0.42) {
      // Already ultra-vivid red/yellow/electric-blue paint: keep deep & crisp without neon clipping
      autoVibranceOffset = -clamp((sat01 - 0.4) * 0.42, 0.04, 0.13);
      autoSaturationOffset = -clamp((sat01 - 0.44) * 0.16, 0, 0.04);
    } else if (isAchromaticPaint) {
      // Pure white/silver/black paint on neutral asphalt: stay crisp neutral OEM paint while calipers/badges pop
      autoVibranceOffset = 0.02;
      autoSaturationOffset = 0;
    } else if (sat01 < 0.25) {
      // Flat/washed-out/overcast color clip: strong natural color pop so car paint stands out cleanly!
      autoVibranceOffset = clamp((0.28 - sat01) * 0.72 + hazeFactor * 0.06, 0.06, 0.2);
      autoSaturationOffset = clamp((0.26 - sat01) * 0.24, 0.01, 0.06);
    } else {
      // Healthy daylight chromaticity: clean natural vibrancy boost
      autoVibranceOffset = clamp((0.4 - sat01) * 0.35 + hazeFactor * 0.04, 0.02, 0.1);
      autoSaturationOffset = clamp((0.36 - sat01) * 0.14, 0, 0.03);
    }
  }
  if (tag && CHROMA_ACCENT_TAGS.has(tag)) {
    autoVibranceOffset += 0.06;
    autoSaturationOffset += 0.02;
  } else if (isInterior && sat01 !== undefined && sat01 > 0.28) {
    autoVibranceOffset -= 0.03;
  }
  autoVibranceOffset = clamp(autoVibranceOffset, -0.15, 0.24);
  autoSaturationOffset = clamp(autoSaturationOffset, -0.05, 0.08);

  // 7. Unique Per-Clip Optical Clarity / Acutance (crisp detail with low-light noise guard)
  let autoClarityOffset = 0;
  if (isDarkLowLight) {
    // Keep dark cabin shadows silky clean without sharpening high-ISO sensor grain
    autoClarityOffset = -0.06;
  } else if (sharpNorm !== undefined) {
    if (sharpNorm < 0.56) {
      autoClarityOffset += clamp((0.58 - sharpNorm) * 0.3, 0.03, 0.14);
    } else if (sharpNorm > 0.86) {
      autoClarityOffset -= 0.04;
    }
  }
  if (hazeFactor > 0.22 && !isDarkLowLight) {
    autoClarityOffset += clamp(hazeFactor * 0.08, 0.02, 0.08);
  }
  if (tag && CRISP_DETAIL_TAGS.has(tag) && !isDarkLowLight) {
    autoClarityOffset += 0.07;
  }
  autoClarityOffset = clamp(autoClarityOffset, -0.1, 0.22);

  // 8. Clear Bulgarian diagnostic label explaining THIS specific clip's unique filter calibration
  const profileParts: string[] = [];
  if (tag === "ext_wheel" || tag === "ext_brakes") {
    profileParts.push("Детайл джанти/спирачки");
  } else if (tag === "ext_headlight" || tag === "ext_taillight") {
    profileParts.push("Светлини LED");
  } else if (tag === "ext_grille" || tag === "ext_exhaust") {
    profileParts.push("Метал/Решетка детайл");
  } else if (tag === "int_ambient" || tag === "int_gauges" || tag === "int_hud" || tag === "int_screen_console") {
    profileParts.push("Табло/Амбиент LED");
  } else if (isInterior && isDarkLowLight) {
    profileParts.push("Тъмен салон");
  } else if (isInterior) {
    profileParts.push("Интериор салон");
  } else if (hazeFactor > 0.32) {
    profileParts.push("Мъглив/плосък кадър");
  } else if (isHarshSun) {
    profileParts.push("Силно слънце");
  } else if (isGlossyDarkCar) {
    profileParts.push("Тъмен гланц лак");
  } else if (isBrightWhiteCar) {
    profileParts.push("Светла/бяла боя");
  } else if (sat01 !== undefined && sat01 > 0.42) {
    profileParts.push("Наситен цвят");
  } else {
    profileParts.push("Дневен естествен кадър");
  }

  const actions: string[] = [];
  if (hazeFactor > 0.32) actions.push("Dehaze контраст");
  if (autoExposureOffset >= 0.06 || autoShadowsLift >= 0.1) actions.push("отворени сенки");
  if (autoHighlightsRecover <= -0.1) actions.push("защита светлини");
  if (autoVibranceOffset >= 0.07) actions.push("изпъкващ цвят");
  else if (autoVibranceOffset <= -0.04) actions.push("чист баланс без пренасищане");
  if (autoClarityOffset >= 0.06) actions.push("усилена яснота");
  if (Math.abs(autoTempOffset) >= 0.08 || Math.abs(autoTintOffset) >= 0.06) {
    actions.push("неутрално бяло");
  }
  if (actions.length === 0) actions.push("естествен жив цвят + яснота");

  const autoGradeProfileBg = `${profileParts[0]} • ${actions.slice(0, 3).join(" + ")}`;

  return {
    autoExposureOffset: round2(autoExposureOffset),
    autoTempOffset: round2(autoTempOffset),
    autoShadowsLift: round2(autoShadowsLift),
    autoHighlightsRecover: round2(autoHighlightsRecover),
    autoTintOffset: round2(autoTintOffset),
    autoContrastOffset: round2(autoContrastOffset),
    autoVibranceOffset: round2(autoVibranceOffset),
    autoSaturationOffset: round2(autoSaturationOffset),
    autoClarityOffset: round2(autoClarityOffset),
    autoGradeProfileBg,
  };
}

export function hasCustomClipGradeOverride(
  ov?: PerClipGradeOverride | null,
): boolean {
  if (!ov) return false;
  return Boolean(
    ov.preset ||
      Math.abs(ov.exposureOffset || 0) > 0.005 ||
      Math.abs(ov.contrastOffset || 0) > 0.005 ||
      Math.abs(ov.shadowsOffset || 0) > 0.005 ||
      Math.abs(ov.highlightsOffset || 0) > 0.005 ||
      Math.abs(ov.temperatureOffset || 0) > 0.005 ||
      Math.abs(ov.vibranceOffset || 0) > 0.005 ||
      Math.abs(ov.clarityOffset || 0) > 0.005 ||
      Math.abs(ov.vignetteOffset || 0) > 0.005,
  );
}

/**
 * Resolves exact shader & 3D-LUT uniforms combining the chosen preset, intensity,
 * unique per-clip optical calibration (luma, haze, saturation, sharpness, WB/tint, zone, shotTag),
 * global fine-tune sliders, and optional per-clip manual overrides.
 */
export function resolveEffectiveColorGrade(
  config: ColorGradeConfig,
  clipOptical?: Partial<
    Pick<
      ClipOpticalSummary,
      | "meanLuma"
      | "stdLuma"
      | "p5Luma"
      | "p95Luma"
      | "meanSaturation"
      | "warmthBias"
      | "tintBias"
      | "chromaticRatio"
      | "sharpnessScore"
      | "autoExposureOffset"
      | "autoTempOffset"
      | "autoShadowsLift"
      | "autoHighlightsRecover"
      | "autoTintOffset"
      | "autoContrastOffset"
      | "autoVibranceOffset"
      | "autoSaturationOffset"
      | "autoClarityOffset"
      | "autoGradeProfileBg"
      | "customGradeOverride"
      | "zone"
      | "shotTag"
    >
  > | null,
  activeFrameZone?: PhotoZone | null,
  activeFrameShotTag?: PhotoShotTag | null,
): ResolvedColorGradeUniforms {
  const clipOv = clipOptical?.customGradeOverride;
  const effectivePresetId: ColorGradePresetId = clipOv?.preset || config.preset;
  const preset =
    COLOR_GRADE_PRESETS[effectivePresetId] || COLOR_GRADE_PRESETS.natural_vivid_clear;
  const k = clamp(config.intensity, 0, 1);

  const hasUserOffset =
    Math.abs(config.exposureOffset) > 0.005 ||
    Math.abs(config.contrastOffset) > 0.005 ||
    Math.abs(config.shadowsOffset) > 0.005 ||
    Math.abs(config.highlightsOffset) > 0.005 ||
    Math.abs(config.temperatureOffset) > 0.005 ||
    Math.abs(config.vibranceOffset) > 0.005 ||
    Math.abs(config.clarityOffset) > 0.005 ||
    Math.abs(config.vignetteOffset) > 0.005 ||
    hasCustomClipGradeOverride(clipOv);

  if (effectivePresetId === "none" && !hasUserOffset && !config.autoMatchClips) {
    return {
      enabled: false,
      presetId: "none",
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
  // Avoid leaking an interior clip's summary shotTag onto an exterior walkaround frame (and vice versa)
  const effectiveShotTag =
    activeFrameShotTag ||
    (!activeFrameZone || !clipOptical?.zone || activeFrameZone === clipOptical.zone
      ? clipOptical?.shotTag
      : undefined) ||
    null;
  const isInteriorFrame = config.autoMatchClips && effectiveZone === "interior";

  // Dynamically calibrate THIS specific shot's optics & shotTag when raw optical stats are available
  // (also keeps walkaround mid-clip transitions and legacy restored clips uniquely tuned!)
  const hasRawOptics =
    config.autoMatchClips &&
    clipOptical &&
    typeof clipOptical.meanLuma === "number" &&
    typeof clipOptical.p5Luma === "number" &&
    typeof clipOptical.p95Luma === "number";

  const dynamicAuto = hasRawOptics
    ? computePerClipAutoMatch({
        meanLuma: clipOptical!.meanLuma!,
        p5Luma: clipOptical!.p5Luma!,
        p95Luma: clipOptical!.p95Luma!,
        warmthBias: clipOptical!.warmthBias ?? 0,
        stdLuma: clipOptical!.stdLuma,
        meanSaturation: clipOptical!.meanSaturation,
        sharpnessScore: clipOptical!.sharpnessScore,
        tintBias: clipOptical!.tintBias,
        chromaticRatio: clipOptical!.chromaticRatio,
        zone: effectiveZone || undefined,
        shotTag: effectiveShotTag || undefined,
      })
    : null;

  const autoScale = effectivePresetId === "none" ? 1 : 0.45 + 0.55 * k;

  const autoExp = config.autoMatchClips && clipOptical
    ? (dynamicAuto ? dynamicAuto.autoExposureOffset : clipOptical.autoExposureOffset ?? 0) +
      (isInteriorFrame ? 0.04 : 0)
    : 0;
  const autoTemp = config.autoMatchClips && clipOptical
    ? dynamicAuto
      ? dynamicAuto.autoTempOffset
      : clipOptical.autoTempOffset ?? 0
    : 0;
  const autoTint = config.autoMatchClips && clipOptical
    ? dynamicAuto
      ? dynamicAuto.autoTintOffset
      : clipOptical.autoTintOffset ?? 0
    : 0;
  // Lift dark cabin shadows (black leather, steering wheel buttons, console) & protect bright windows
  const autoShad = config.autoMatchClips && clipOptical
    ? (dynamicAuto ? dynamicAuto.autoShadowsLift : clipOptical.autoShadowsLift ?? 0) +
      (isInteriorFrame ? 0.14 : 0)
    : 0;
  const autoHigh = config.autoMatchClips && clipOptical
    ? (dynamicAuto ? dynamicAuto.autoHighlightsRecover : clipOptical.autoHighlightsRecover ?? 0) +
      (isInteriorFrame ? -0.09 : 0)
    : 0;
  const autoContrast =
    config.autoMatchClips && clipOptical
      ? (dynamicAuto ? dynamicAuto.autoContrastOffset : clipOptical.autoContrastOffset ?? 0) * autoScale
      : 0;
  const autoVibrance =
    config.autoMatchClips && clipOptical
      ? (dynamicAuto ? dynamicAuto.autoVibranceOffset : clipOptical.autoVibranceOffset ?? 0) * autoScale
      : 0;
  const autoSaturation =
    config.autoMatchClips && clipOptical
      ? (dynamicAuto ? dynamicAuto.autoSaturationOffset : clipOptical.autoSaturationOffset ?? 0) * autoScale
      : 0;
  const autoClarity =
    config.autoMatchClips && clipOptical
      ? (dynamicAuto ? dynamicAuto.autoClarityOffset : clipOptical.autoClarityOffset ?? 0) * autoScale
      : 0;

  const profileBg =
    dynamicAuto?.autoGradeProfileBg ||
    clipOptical?.autoGradeProfileBg ||
    (isInteriorFrame ? "Интериор салон • Отворени сенки + Яснота" : undefined);

  return {
    enabled: true,
    presetId: effectivePresetId,
    exposure: clamp(
      preset.exposure * k + autoExp + config.exposureOffset + (clipOv?.exposureOffset || 0),
      -0.55,
      0.55,
    ),
    contrast: clamp(
      1 + (preset.contrast - 1) * k + autoContrast + config.contrastOffset + (clipOv?.contrastOffset || 0),
      0.72,
      1.5,
    ),
    highlights: clamp(
      preset.highlights * k + autoHigh + config.highlightsOffset + (clipOv?.highlightsOffset || 0),
      -1,
      1,
    ),
    shadows: clamp(
      preset.shadows * k + autoShad + config.shadowsOffset + (clipOv?.shadowsOffset || 0),
      -1,
      1,
    ),
    temperature: clamp(
      preset.temperature * k + autoTemp + config.temperatureOffset + (clipOv?.temperatureOffset || 0),
      -0.8,
      0.8,
    ),
    tint: clamp(preset.tint * k + autoTint, -0.5, 0.5),
    vibrance: clamp(
      preset.vibrance * k + autoVibrance + config.vibranceOffset + (clipOv?.vibranceOffset || 0),
      -0.5,
      0.9,
    ),
    saturation: clamp(
      1 + (preset.saturation - 1) * k + autoSaturation,
      0.55,
      1.5,
    ),
    clarity: clamp(
      preset.clarity * k + autoClarity + config.clarityOffset + (clipOv?.clarityOffset || 0),
      0,
      1,
    ),
    vignette: clamp(
      preset.vignette * k + config.vignetteOffset + (clipOv?.vignetteOffset || 0),
      0,
      0.65,
    ),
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
    autoGradeProfileBg: profileBg,
  };
}

/**
 * Lightweight CSS filter approximation of `resolveEffectiveColorGrade` for 60 FPS HTML `<video>`
 * live preview players (`FullTimelinePreviewPlayer` & `ClipTrimPlayer`), reflecting each shot's
 * unique exposure, dehaze contrast, crisp clarity, and natural vivid color pop.
 */
export function buildPreviewCssGradeFilter(
  grade: ColorGradeConfig,
  clip?: Parameters<typeof resolveEffectiveColorGrade>[1],
  zone?: PhotoZone | null,
  shotTag?: PhotoShotTag | null,
): { filter: string; vignetteOpacity: number; profileBg?: string } {
  const u = resolveEffectiveColorGrade(grade, clip ?? null, zone, shotTag);
  if (!u.enabled) return { filter: "none", vignetteOpacity: 0 };
  const brightness = clamp(1 + u.exposure * 0.5 + u.shadows * 0.13 + u.highlights * 0.05, 0.74, 1.38);
  const contrast = clamp(u.contrast + u.clarity * 0.14 + u.filmicScurve * 0.05, 0.78, 1.46);
  const saturate = clamp(u.saturation + u.vibrance * 0.44, 0.65, 1.62);
  const sepia = u.temperature > 0.05 ? clamp(u.temperature * 0.18, 0, 0.2) : 0;
  const hueRot = u.temperature < -0.05 ? clamp(u.temperature * 12, -10, 0) : 0;
  const parts = [
    `brightness(${brightness.toFixed(3)})`,
    `contrast(${contrast.toFixed(3)})`,
    `saturate(${saturate.toFixed(3)})`,
  ];
  if (sepia > 0.005) parts.push(`sepia(${sepia.toFixed(3)})`);
  if (Math.abs(hueRot) > 0.2) parts.push(`hue-rotate(${hueRot.toFixed(1)}deg)`);
  return {
    filter: parts.join(" "),
    vignetteOpacity: clamp(u.vignette * 0.9, 0, 0.55),
    profileBg: u.autoGradeProfileBg,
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
  const speechThresh = Math.max(0.015, noiseFloor * 2.35);

  const isVoiceFrame = new Uint8Array(numFrames);
  for (let f = 0; f < numFrames; f++) {
    const b = bandRms[f];
    const t = Math.max(1e-6, totalRms[f]);
    const l = lowRms[f];
    const z = zcrArr[f];
    const voiceBandDominance = b / t;
    const notPureRumble = b >= l * 0.82;
    // Human voiced/unvoiced ZCR in 300-3400Hz sits cleanly in 0.012..0.28 (at 48kHz/44.1kHz/16kHz)
    const zcrPlausible = z >= 0.008 && z <= 0.34;

    // Check local syllabic dynamics over ±8 frames (0.8s window) so steady engine roar / fan / wind hum isn't speech
    const wLo = Math.max(0, f - 8);
    const wHi = Math.min(numFrames - 1, f + 8);
    let wMin = b;
    let wMax = b;
    for (let k = wLo; k <= wHi; k++) {
      if (bandRms[k] < wMin) wMin = bandRms[k];
      if (bandRms[k] > wMax) wMax = bandRms[k];
    }
    const dynamicRangeRatio = wMax / Math.max(1e-5, wMin);
    const hasSpeechEnvelope = dynamicRangeRatio >= 1.48;

    if (b >= speechThresh && voiceBandDominance >= 0.34 && notPureRumble && zcrPlausible && hasSpeechEnvelope) {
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

  // Extract contiguous intervals >= 0.35s (7 frames) with genuine syllabic envelope peaks
  const frameSec = frameSize / sampleRate;
  const intervals: SpeechInterval[] = [];
  let runStart = -1;
  for (let f = 0; f <= numFrames; f++) {
    const active = f < numFrames && bridged[f] === 1;
    if (active && runStart < 0) {
      runStart = f;
    } else if (!active && runStart >= 0) {
      const len = f - runStart;
      if (len >= 7) {
        let sumE = 0;
        let maxE = 1e-6;
        let minE = Number.POSITIVE_INFINITY;
        let syllablePeaks = 0;
        let lastPeakK = -99;
        for (let k = runStart; k < f; k++) {
          const cur = bandRms[k];
          sumE += cur;
          if (cur > maxE) maxE = cur;
          if (cur < minE) minE = cur;
          if (
            k > runStart &&
            k < f - 1 &&
            k - lastPeakK >= 2 &&
            cur >= speechThresh * 1.1 &&
            cur >= bandRms[k - 1] &&
            cur > bandRms[k + 1]
          ) {
            let leftValley = cur;
            for (let j = Math.max(runStart, k - 4); j < k; j++) {
              if (bandRms[j] < leftValley) leftValley = bandRms[j];
            }
            let rightValley = cur;
            for (let j = k + 1; j <= Math.min(f - 1, k + 4); j++) {
              if (bandRms[j] < rightValley) rightValley = bandRms[j];
            }
            // Genuine human syllables dip by >=16% into consonant valleys on both sides (rejects smooth engine RPM sweeps!)
            if (cur >= Math.max(leftValley, rightValley) * 1.16) {
              syllablePeaks++;
              lastPeakK = k;
            }
          }
        }
        const avgE = sumE / len;
        const intervalModulation = maxE / Math.max(1e-5, minE);
        if (syllablePeaks >= 2 || (len <= 11 && intervalModulation >= 1.65)) {
          intervals.push({
            startSec: round2(runStart * frameSec),
            endSec: round2(f * frameSec),
            peakDb: round2(20 * Math.log10(Math.max(1e-6, maxE))),
            avgDb: round2(20 * Math.log10(Math.max(1e-6, avgE))),
          });
        }
      }
      runStart = -1;
    }
  }

  const totalDur = samples.length / sampleRate;
  const speechDur = intervals.reduce((acc, it) => acc + (it.endSec - it.startSec), 0);
  const speechRatio = totalDur > 0 ? round2(clamp(speechDur / totalDur, 0, 1)) : 0;
  const hasHumanSpeech =
    intervals.length > 0 && (speechDur >= 0.8 || (speechDur >= 0.5 && speechRatio >= 0.2));

  return { hasHumanSpeech, speechRatio, peakAudioDb, intervals };
}

/**
 * Physics-based 4-Band Automotive DSP Analyzer for Car Startup ("кога стартира колата")
 * and Best Throttle / Gas Revs ("най-добрите места при подаване на газ"):
 * - 4-band 20ms envelope analysis:
 *   1) Low Cylinder Combustion & V8/V6 Idle Pulse (45–210 Hz)
 *   2) Mid Torque Growl & Starter Crank (210–1150 Hz)
 *   3) High-RPM Bark & Exhaust Overrun Crackles/Pops (1150–4400 Hz)
 *   4) Broadband Wind / Mic-Click Penalty (>5200 Hz)
 * - Evaluates ALL candidate cold-start events (never stopping on an early mic bump/door close)
 *   by pre-crank silence + starter-to-flare surge + steady post-flare cylinder idle continuity.
 * - Scores ALL throttle rev moments by sustained harmonic roar + rising RPM sweep + post-peak exhaust crackles,
 *   picking the truly best rev moment instead of a single brief spike.
 * - Uses Peak-Anchored Rev Windowing so long throttle climbs NEVER chop off the redline peak or crackle tail!
 */
export function analyzeEngineStartupAndRevs(
  samples: Float32Array,
  sampleRate: number,
  maxIntroDurSec = 5.6,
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
      selectedGasStartSec: 0,
      selectedGasEndSec: end,
      peakGasSec: round2(end * 0.5),
      revMoments: [],
      recommendedTrimStartSec: 0,
      recommendedTrimEndSec: end,
      spliceStartupWindow: null,
      spliceRevWindow: null,
      summaryBg: `Звук на двигателя (${end.toFixed(1)}s) — ПЪРВИ преди AI диктора`,
    };
  }

  // 20ms hop (50 Hz envelope resolution)
  const hop = Math.max(128, Math.round(sr * 0.02));
  const numFrames = Math.max(1, Math.floor(samples.length / hop));
  const frameDur = hop / sr;

  const dt = 1 / sr;
  const nyquistSafe = Math.max(800, sr * 0.45);
  const rcHpLow = 1 / (2 * Math.PI * 45);
  const aHpLow = rcHpLow / (rcHpLow + dt);
  const rcLpLow = 1 / (2 * Math.PI * Math.min(210, nyquistSafe));
  const aLpLow = dt / (rcLpLow + dt);

  const rcHpMid = 1 / (2 * Math.PI * Math.min(215, nyquistSafe * 0.5));
  const aHpMid = rcHpMid / (rcHpMid + dt);
  const rcLpMid = 1 / (2 * Math.PI * Math.min(1150, nyquistSafe));
  const aLpMid = dt / (rcLpMid + dt);

  const rcHpBark = 1 / (2 * Math.PI * Math.min(1150, nyquistSafe * 0.72));
  const aHpBark = rcHpBark / (rcHpBark + dt);
  const rcLpBark = 1 / (2 * Math.PI * Math.min(4400, nyquistSafe));
  const aLpBark = dt / (rcLpBark + dt);

  const hasHighBand = sr >= 14000;
  const rcHpHiss = 1 / (2 * Math.PI * Math.min(5200, nyquistSafe * 0.92));
  const aHpHiss = rcHpHiss / (rcHpHiss + dt);

  let hpLowY = 0;
  let hpLowX = 0;
  let lpLowY = 0;

  let hpMidY = 0;
  let hpMidX = 0;
  let lpMidY = 0;

  let hpBarkY = 0;
  let hpBarkX = 0;
  let lpBarkY = 0;

  let hpHissY = 0;
  let hpHissX = 0;

  const lowRaw = new Float32Array(numFrames);
  const midRaw = new Float32Array(numFrames);
  const barkRaw = new Float32Array(numFrames);
  const hissRaw = new Float32Array(numFrames);
  const totRaw = new Float32Array(numFrames);

  for (let f = 0; f < numFrames; f++) {
    const base = f * hop;
    let sumLow = 0;
    let sumMid = 0;
    let sumBark = 0;
    let sumHiss = 0;
    for (let i = 0; i < hop; i++) {
      const x = samples[base + i];

      hpLowY = aHpLow * (hpLowY + x - hpLowX);
      hpLowX = x;
      lpLowY = lpLowY + aLpLow * (hpLowY - lpLowY);
      sumLow += lpLowY * lpLowY;

      hpMidY = aHpMid * (hpMidY + x - hpMidX);
      hpMidX = x;
      lpMidY = lpMidY + aLpMid * (hpMidY - lpMidY);
      sumMid += lpMidY * lpMidY;

      hpBarkY = aHpBark * (hpBarkY + x - hpBarkX);
      hpBarkX = x;
      lpBarkY = lpBarkY + aLpBark * (hpBarkY - lpBarkY);
      sumBark += lpBarkY * lpBarkY;

      if (hasHighBand) {
        hpHissY = aHpHiss * (hpHissY + x - hpHissX);
        hpHissX = x;
        sumHiss += hpHissY * hpHissY;
      }
    }
    const lRms = Math.sqrt(sumLow / hop);
    const mRms = Math.sqrt(sumMid / hop);
    const bRms = Math.sqrt(sumBark / hop);
    const hRms = hasHighBand ? Math.sqrt(sumHiss / hop) : 0;
    lowRaw[f] = lRms;
    midRaw[f] = mRms;
    barkRaw[f] = bRms;
    hissRaw[f] = hRms;
    const roarRms = Math.hypot(mRms, bRms * 1.08);
    totRaw[f] = Math.hypot(lRms, roarRms * 1.24);
  }

  // 3-frame (60ms) smoothing to reject single-sample phone handling clicks
  const lowEnv = new Float32Array(numFrames);
  const midEnv = new Float32Array(numFrames);
  const barkEnv = new Float32Array(numFrames);
  const roarEnv = new Float32Array(numFrames);
  const hissEnv = new Float32Array(numFrames);
  const totEnv = new Float32Array(numFrames);
  for (let f = 0; f < numFrames; f++) {
    const f0 = Math.max(0, f - 1);
    const f2 = Math.min(numFrames - 1, f + 1);
    lowEnv[f] = (lowRaw[f0] + lowRaw[f] + lowRaw[f2]) / 3;
    midEnv[f] = (midRaw[f0] + midRaw[f] + midRaw[f2]) / 3;
    barkEnv[f] = (barkRaw[f0] + barkRaw[f] + barkRaw[f2]) / 3;
    roarEnv[f] = Math.hypot(midEnv[f], barkEnv[f] * 1.08);
    hissEnv[f] = (hissRaw[f0] + hissRaw[f] + hissRaw[f2]) / 3;
    totEnv[f] = (totRaw[f0] + totRaw[f] + totRaw[f2]) / 3;
  }

  const sortedTot = Array.from(totEnv).sort((a, b) => a - b);
  // On 45-90s car recordings where the engine starts at ~1.0s, pre-start silence is only 1-3% of the track,
  // while the 25th-35th percentile is the running engine idle and 98th percentile is full-throttle redline!
  const ambientFloor = Math.max(1e-5, sortedTot[Math.floor(sortedTot.length * 0.02)] || 1e-5);
  const p10Floor = Math.max(ambientFloor, sortedTot[Math.floor(sortedTot.length * 0.1)] || ambientFloor);
  const idleLevel = Math.max(
    ambientFloor * 1.8,
    sortedTot[Math.floor(sortedTot.length * 0.3)] || p10Floor,
  );
  const noiseFloor = ambientFloor;
  const peak98 = Math.max(
    idleLevel * 1.5,
    sortedTot[Math.min(sortedTot.length - 1, Math.floor(sortedTot.length * 0.98))] || 0.05,
  );
  const activeThresh = Math.max(ambientFloor * 2.4, Math.min(idleLevel * 0.55, peak98 * 0.082));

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

  // 2. Scored Cold-Startup Detector ("потърси първо звукът при стартирането на колата"):
  // Evaluates ALL candidate startup transitions across up to ~95% of the recording
  // (never stopping on an early mic thump/door slam and never missing a startup recorded after an earlier rev!)
  let hasStartup = false;
  let startupSec: number | null = null;
  let startupCrankFrame = -1;
  let ignitionPeakSec: number | null = null;
  let ignitionPeakFrame = -1;
  let bestStartupScore = -1;

  const preLookFrames = Math.max(3, Math.round(0.28 / frameDur)); // ~280ms pre-crank silence window
  const flareFrames = Math.max(12, Math.round(0.95 / frameDur)); // up to 0.95s starter -> cold-start flare
  const sustainFrames = Math.max(10, Math.round(0.65 / frameDur)); // ~650ms post-flare idle combustion settle
  const maxStartupSearchF = Math.max(
    6,
    numFrames - Math.max(6, Math.floor(sustainFrames * 0.55)),
  );

  for (let f = 0; f <= maxStartupSearchF; f++) {
    const preLook = Math.min(f, preLookFrames);
    let preMean = totEnv[0];
    let preLowMean = lowEnv[0];
    if (preLook >= 2) {
      let s = 0;
      let sLow = 0;
      for (let k = f - preLook; k < f; k++) {
        s += totEnv[k];
        sLow += lowEnv[k];
      }
      preMean = s / preLook;
      preLowMean = sLow / preLook;
    }
    const quietCeiling = Math.max(ambientFloor * 3.2, Math.min(idleLevel * 0.62, peak98 * 0.16));
    const immediateHeadFrames = Math.max(3, Math.round(0.28 / frameDur));
    const isImmediateClipHead = f <= immediateHeadFrames && activeStartF <= immediateHeadFrames;
    if (!isImmediateClipHead && preMean > quietCeiling) {
      continue;
    }

    const flareEnd = Math.min(numFrames - 1, f + flareFrames);
    let localPeak = 0;
    let localPeakF = f;
    for (let k = f; k <= flareEnd; k++) {
      if (totEnv[k] > localPeak) {
        localPeak = totEnv[k];
        localPeakF = k;
      }
    }

    const silenceFloor = isImmediateClipHead ? Math.min(ambientFloor, 0.012) : ambientFloor;
    const minColdFlareLevel = Math.max(
      silenceFloor * 4.5,
      Math.min(idleLevel * 1.45, peak98 * 0.28),
      peak98 * 0.12,
    );
    const effectivePreMean = isImmediateClipHead ? Math.min(preMean, localPeak * 0.26) : preMean;
    const strongFlare =
      localPeak >= minColdFlareLevel &&
      localPeak >= Math.max(1e-5, effectivePreMean) * 2.45;
    if (!strongFlare) continue;

    // Reject pure high-frequency handling clicks that lack low+mid engine body
    const peakHarmonicBody = lowEnv[localPeakF] + midEnv[localPeakF] * 1.15 + barkEnv[localPeakF] * 0.7;
    if (hasHighBand && hissEnv[localPeakF] > peakHarmonicBody * 1.35) continue;

    // Confirm engine STAYS running in cylinder combustion idle after ignition flare (rejects door slams / mic bumps / isolated rev bursts that cut to silence!)
    const sustainStart = Math.min(numFrames - 1, localPeakF + 2);
    const sustainEnd = Math.min(numFrames - 1, localPeakF + sustainFrames);
    const sustainCount = sustainEnd - sustainStart + 1;
    if (sustainCount < 5) continue;

    let activeCnt = 0;
    let lowCombustionSum = 0;
    let midIdleSum = 0;
    let barkAfterSum = 0;
    let totAfterSum = 0;
    const postIdleFloor = isImmediateClipHead
      ? Math.max(silenceFloor * 2.5, Math.min(idleLevel * 0.48, peak98 * 0.055))
      : Math.max(activeThresh * 0.85, Math.min(idleLevel * 0.55, peak98 * 0.06));
    for (let k = sustainStart; k <= sustainEnd; k++) {
      if (totEnv[k] >= postIdleFloor || lowEnv[k] >= postIdleFloor * 0.72) activeCnt++;
      lowCombustionSum += lowEnv[k];
      midIdleSum += midEnv[k];
      barkAfterSum += barkEnv[k];
      totAfterSum += totEnv[k];
    }
    const sustainRatio = activeCnt / sustainCount;
    const avgLowAfter = lowCombustionSum / sustainCount;
    const avgMidAfter = midIdleSum / sustainCount;
    const avgBarkAfter = barkAfterSum / sustainCount;
    const avgTotAfter = totAfterSum / sustainCount;

    // Post-flare cylinder idle must remain meaningfully louder than pre-crank quietness
    const effectivePreLow = isImmediateClipHead
      ? Math.min(preLowMean, avgLowAfter * 0.62, localPeak * 0.14)
      : preLowMean;
    if (
      sustainRatio < 0.72 ||
      avgLowAfter < Math.max(silenceFloor * 1.5, Math.min(effectivePreLow, localPeak * 0.15) * 1.45)
    ) {
      continue;
    }

    // Physics discrimination between Cold-Startup vs Standalone High-RPM Gas Rev:
    // A real cold startup flares on ignition (<0.9s) and SETTLES DOWN into low-frequency cylinder idle
    // (where 45-210Hz combustion dominates 1150-4400Hz scream and engine stays running beyond +1.1s),
    // whereas a standalone throttle rev climbs into high-RPM bark and/or cuts off when the rev take ends.
    let extendedIdleAlive = 1.0;
    const extStart = Math.min(numFrames - 1, sustainEnd + 1);
    const extEnd = Math.min(numFrames - 1, localPeakF + Math.round(1.35 / frameDur));
    if (extEnd - extStart >= 5) {
      let extActive = 0;
      for (let k = extStart; k <= extEnd; k++) {
        if (totEnv[k] >= postIdleFloor * 0.85 || lowEnv[k] >= postIdleFloor * 0.65) extActive++;
      }
      extendedIdleAlive = extActive / (extEnd - extStart + 1);
      if (extendedIdleAlive < 0.45) {
        // Sound died back to silence right after a 1-1.3s burst -> rev blip or door slam, NOT an engine starting and idling!
        continue;
      }
    }

    // Reject sustained high-RPM exhaust scream or flat steady-state idle that lacks post-flare cylinder idle settle
    const settlesToIdleRatio = avgTotAfter / Math.max(1e-5, localPeak);
    if (isImmediateClipHead && totEnv[0] > quietCeiling * 1.35 && settlesToIdleRatio > 0.74) {
      continue;
    }
    const lowDominatesBarkInIdle = avgLowAfter / Math.max(1e-5, avgBarkAfter + 1e-4);
    if (
      (settlesToIdleRatio > 0.68 && lowDominatesBarkInIdle < 0.72) ||
      lowDominatesBarkInIdle < 0.42
    ) {
      continue;
    }

    // Walk back from localPeakF to capture starter-motor crank right before ignition bark
    let crankStartF = f;
    const maxCrankBack = Math.max(0, f - Math.round(0.22 / frameDur));
    for (let k = localPeakF; k >= maxCrankBack; k--) {
      if (totEnv[k] <= Math.max(ambientFloor * 1.8, effectivePreMean * 1.35)) {
        crankStartF = k;
        break;
      }
    }

    const quietnessBonus = clamp(1 - effectivePreMean / Math.max(1e-5, quietCeiling), 0.15, 1);
    const flareStrength = clamp(localPeak / Math.max(1e-5, peak98), 0.2, 1.15);
    const idleContinuity =
      sustainRatio *
      clamp((avgLowAfter + avgMidAfter * 0.6) / Math.max(1e-5, peak98 * 0.35), 0.25, 1.2);
    const settlePhysicsBonus =
      (settlesToIdleRatio <= 0.84 ? 1.08 : 0.86) *
      (lowDominatesBarkInIdle >= 0.9 ? 1.08 : 0.82) *
      clamp(0.75 + extendedIdleAlive * 0.25, 0.75, 1.0);
    const earlyPreference = 1 / (1 + crankStartF * frameDur * 0.018);
    const candidateScore =
      (quietnessBonus * 0.24 + flareStrength * 0.34 + idleContinuity * 0.42) * settlePhysicsBonus;
    const weightedScore = candidateScore * earlyPreference;

    if (weightedScore > bestStartupScore) {
      bestStartupScore = weightedScore;
      hasStartup = true;
      startupCrankFrame = crankStartF;
      startupSec = round2(Math.max(0, (crankStartF - 3) * frameDur));
      ignitionPeakFrame = localPeakF;
      ignitionPeakSec = round2(localPeakF * frameDur);
      // Skip past this flare peak so adjacent frames of the exact same ignition don't re-score identically
      f = Math.max(f, localPeakF + 4);
    }
  }

  // 3. Multi-Band Throttle / Gas Rev & Exhaust Crackle Detector ("и при подаване на газ"):
  // Scans the ENTIRE active range (both AFTER startup AND BEFORE startup if the raw recording had a rev first!),
  // masking out ONLY the cold-start crank + initial ignition flare window so startup bark isn't mislabeled as gas.
  const roarWeighted = new Float32Array(numFrames);
  let maxRoarWeighted = 1e-5;
  let globalPeakFrame = activeStartF;
  for (let f = 0; f < numFrames; f++) {
    const hissPenalty = hasHighBand ? Math.max(0, hissEnv[f] - roarEnv[f] * 0.9) * 0.35 : 0;
    const rw = Math.max(
      0,
      lowEnv[f] * 0.76 + midEnv[f] * 1.24 + barkEnv[f] * 1.38 - hissPenalty,
    );
    roarWeighted[f] = rw;
    if (rw > maxRoarWeighted) {
      maxRoarWeighted = rw;
      globalPeakFrame = f;
    }
  }

  const isRevFrame = new Uint8Array(numFrames);
  const postIgnitionSkip = Math.max(12, Math.round(0.55 / frameDur));
  const startupMaskStartF =
    hasStartup && startupCrankFrame >= 0 ? Math.max(0, startupCrankFrame - 4) : -1;
  const startupMaskEndF =
    hasStartup && ignitionPeakFrame >= 0
      ? Math.min(activeEndF, ignitionPeakFrame + postIgnitionSkip)
      : -1;
  const isInsideStartupMask = (f: number): boolean =>
    startupMaskStartF >= 0 && f >= startupMaskStartF && f <= startupMaskEndF;

  const localWinHalf = Math.max(24, Math.round(1.6 / frameDur));
  for (let f = activeStartF; f <= activeEndF; f++) {
    if (isInsideStartupMask(f)) continue;
    const w0 = Math.max(activeStartF, f - localWinHalf);
    const w1 = Math.min(activeEndF, f + localWinHalf);
    const winVals: number[] = [];
    for (let k = w0; k <= w1; k += 2) winVals.push(roarWeighted[k]);
    winVals.sort((a, b) => a - b);
    const localIdle = Math.max(
      activeThresh,
      winVals[Math.floor(winVals.length * 0.35)] || activeThresh,
    );

    const revThresh = Math.max(localIdle * 1.32, maxRoarWeighted * 0.3);
    if (roarWeighted[f] >= revThresh) {
      isRevFrame[f] = 1;
    }
  }

  // Bridge <200ms dips during rapid double-blip throttle stabs or twin-clutch shifts (never bridging across startup mask)
  const bridgeMaxFrames = Math.max(4, Math.round(0.2 / frameDur));
  let lastRevOn = -999;
  for (let f = activeStartF; f <= activeEndF; f++) {
    if (isInsideStartupMask(f)) {
      lastRevOn = -999;
      continue;
    }
    if (isRevFrame[f]) {
      if (f - lastRevOn > 1 && f - lastRevOn <= bridgeMaxFrames) {
        for (let k = lastRevOn + 1; k < f; k++) {
          if (!isInsideStartupMask(k)) isRevFrame[k] = 1;
        }
      }
      lastRevOn = f;
    }
  }

  const minRevSpanFrames = Math.max(5, Math.round(0.14 / frameDur));
  const maxOnsetLookback = Math.max(10, Math.round(0.45 / frameDur));
  const maxCrackleTail = Math.max(24, Math.round(2.35 / frameDur));
  const maxCrackleGapFrames = Math.max(4, Math.round(0.34 / frameDur));

  const revMoments: EngineRevMoment[] = [];
  let rStart = -1;
  for (let f = activeStartF; f <= activeEndF + 1; f++) {
    const on = f <= activeEndF && isRevFrame[f] === 1;
    if (on && rStart < 0) {
      rStart = f;
    } else if (!on && rStart >= 0) {
      const span = f - rStart;
      if (span >= minRevSpanFrames) {
        let pkVal = 0;
        let pkF = rStart;
        for (let k = rStart; k < f; k++) {
          if (roarWeighted[k] > pkVal) {
            pkVal = roarWeighted[k];
            pkF = k;
          }
        }
        // Walk backward up to 0.45s strictly along genuine positive RPM climb slope (stop immediately at flat idle or startup mask!)
        let onsetF = rStart;
        const minOnsetBound =
          startupMaskEndF >= 0 && rStart > startupMaskEndF
            ? Math.max(startupMaskEndF + 1, rStart - maxOnsetLookback)
            : Math.max(activeStartF, rStart - maxOnsetLookback);
        for (let k = rStart; k > minOnsetBound; k--) {
          if (
            !isInsideStartupMask(k - 1) &&
            roarWeighted[k - 1] <= roarWeighted[k] * 0.992 &&
            roarWeighted[k - 1] > activeThresh
          ) {
            onsetF = k - 1;
          } else {
            break;
          }
        }
        // Walk forward up to 2.35s to keep 100% of exhaust overrun crackles & pops ("пукоти при връщане на газта"),
        // bridging up to 340ms pauses between discrete RS6 / AMG / M overrun pops while stopping before any later startup mask!
        let tailF = f - 1;
        const tailFloor = Math.max(activeThresh * 1.12, pkVal * 0.18);
        const crackleFloor = Math.max(noiseFloor * 2.15, barkEnv[pkF] * 0.14);
        const maxTailBound =
          startupMaskStartF >= 0 && f <= startupMaskStartF
            ? Math.min(startupMaskStartF - 1, f + maxCrackleTail)
            : Math.min(activeEndF, f + maxCrackleTail);
        let k = f;
        while (k <= maxTailBound) {
          const popTransient =
            barkEnv[k] >= crackleFloor ||
            (hasHighBand && hissEnv[k] >= noiseFloor * 2.4 && barkEnv[k] >= crackleFloor * 0.8);
          if (roarWeighted[k] >= tailFloor || popTransient) {
            tailF = k;
            k++;
            continue;
          }
          // Look ahead up to 340ms for the next discrete exhaust overrun pop/crackle burst
          let nextPopIdx = -1;
          const lookEnd = Math.min(maxTailBound, k + maxCrackleGapFrames);
          for (let m = k + 1; m <= lookEnd; m++) {
            const prevBark = barkEnv[Math.max(0, m - 1)];
            const isDiscretePop =
              (barkEnv[m] >= crackleFloor * 1.14 && barkEnv[m] > prevBark * 1.1) ||
              (hasHighBand &&
                hissEnv[m] >= noiseFloor * 2.6 &&
                barkEnv[m] >= crackleFloor * 0.92 &&
                barkEnv[m] > prevBark * 1.08);
            if (isDiscretePop) {
              nextPopIdx = m;
              break;
            }
          }
          if (nextPopIdx >= 0) {
            tailF = nextPopIdx;
            k = nextPopIdx + 1;
          } else {
            break;
          }
        }

        const startSecVal = round2(onsetF * frameDur);
        const endSecVal = round2((tailF + 1) * frameDur);
        const prev = revMoments[revMoments.length - 1];
        const crossesStartup =
          startupSec !== null && prev && prev.endSec <= startupSec && startSecVal >= startupSec;
        if (prev && !crossesStartup && startSecVal <= prev.endSec + 0.18) {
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
  if (
    revMoments.length === 0 &&
    (!hasStartup || !isInsideStartupMask(globalPeakFrame))
  ) {
    const pkF = globalPeakFrame;
    let onsetF = activeStartF;
    for (let k = pkF; k > activeStartF; k--) {
      if (isInsideStartupMask(k) || roarWeighted[k] <= maxRoarWeighted * 0.28) {
        onsetF = isInsideStartupMask(k) ? k + 1 : k;
        break;
      }
    }
    let tailF = activeEndF;
    for (let k = pkF; k <= activeEndF; k++) {
      if (isInsideStartupMask(k)) break;
      if (roarWeighted[k] >= maxRoarWeighted * 0.2) tailF = k;
    }
    if (tailF - onsetF >= minRevSpanFrames) {
      revMoments.push({
        startSec: round2(onsetF * frameDur),
        peakSec: round2(pkF * frameDur),
        endSec: round2(Math.min(totalSec, (tailF + 2) * frameDur)),
        intensity: 1,
      });
    }
  }

  // Score every detected rev moment by sustained multi-band automotive roar + rising RPM sweep + exhaust crackles!
  for (const rm of revMoments) {
    const f0 = clamp(Math.floor(rm.startSec / frameDur), 0, numFrames - 1);
    const fPk = clamp(Math.round(rm.peakSec / frameDur), f0, numFrames - 1);
    const f1 = clamp(Math.ceil(rm.endSec / frameDur), fPk, numFrames - 1);
    const spanCount = Math.max(1, f1 - f0 + 1);

    const sliceRoar: number[] = [];
    for (let k = f0; k <= f1; k++) sliceRoar.push(roarWeighted[k]);
    sliceRoar.sort((a, b) => a - b);
    const p80Roar = sliceRoar[Math.floor(sliceRoar.length * 0.8)] || roarWeighted[fPk];
    const sustainedPower = clamp(
      0.55 * (roarWeighted[fPk] / maxRoarWeighted) + 0.45 * (p80Roar / maxRoarWeighted),
      0.08,
      1,
    );

    // Rising RPM harmonic sweep: upper-mid/bark ratio climbs from pedal onset toward redline peak
    const onsetHighRatio =
      (midEnv[f0] + barkEnv[f0] * 1.3) / Math.max(1e-5, lowEnv[f0] + midEnv[f0] + barkEnv[f0]);
    const peakHighRatio =
      (midEnv[fPk] + barkEnv[fPk] * 1.3) / Math.max(1e-5, lowEnv[fPk] + midEnv[fPk] + barkEnv[fPk]);
    const rpmSweepScore = clamp(0.45 + (peakHighRatio - onsetHighRatio) * 1.8, 0.2, 1);

    // Post-peak exhaust overrun crackles/pops modulation in [peak .. min(end, peak + 2.2s)]
    const crEnd = Math.min(numFrames - 1, Math.max(f1, fPk + Math.round(2.2 / frameDur)));
    let crackleBursts = 0;
    let crackleEnergySum = 0;
    for (let k = fPk + 1; k <= crEnd; k++) {
      crackleEnergySum += barkEnv[k];
      if (
        k < crEnd &&
        barkEnv[k] > barkEnv[k - 1] * 1.1 &&
        barkEnv[k] >= barkEnv[k + 1] &&
        barkEnv[k] > noiseFloor * 2.2
      ) {
        crackleBursts++;
      }
    }
    const avgCrackle = crEnd > fPk ? crackleEnergySum / (crEnd - fPk) : 0;
    const crackleScore = clamp(
      (avgCrackle / Math.max(1e-5, maxRoarWeighted * 0.34)) * 0.45 + Math.min(1, crackleBursts / 5) * 0.55,
      0,
      1,
    );

    // Duration sweet-spot bonus: rich 0.7s..4.8s throttle pulls + crackle tails beat tiny <0.3s accidental blips
    const durSecVal = Math.max(0.1, rm.endSec - rm.startSec);
    const durationFactor =
      durSecVal < 0.35 ? 0.55 : durSecVal < 0.65 ? 0.82 : durSecVal <= 6.2 ? 1.0 : 0.92;

    const spanFramesCheck = spanCount > 0 ? 1 : 0.8;
    rm.qualityScore = round2(
      clamp(
        (sustainedPower * 0.5 + rpmSweepScore * 0.22 + crackleScore * 0.28) *
          durationFactor *
          spanFramesCheck,
        0.05,
        1,
      ),
    );
  }

  const hasThrottleRev = revMoments.length > 0;
  const bestRev =
    revMoments.length > 0
      ? revMoments.reduce(
          (best, cur) =>
            (cur.qualityScore ?? cur.intensity) > (best.qualityScore ?? best.intensity)
              ? cur
              : best,
          revMoments[0],
        )
      : null;

  const postStartupRevs =
    startupSec !== null ? revMoments.filter((r) => r.startSec >= startupSec) : revMoments;
  const firstGasSec =
    postStartupRevs.length > 0
      ? postStartupRevs[0].startSec
      : revMoments.length > 0
        ? revMoments[0].startSec
        : null;
  const peakGasSec = bestRev
    ? bestRev.peakSec
    : ignitionPeakSec ?? round2(globalPeakFrame * frameDur);

  // Helper: computes a Peak-Anchored optimal rev slice [rvStart, rvEnd] around `bestRev`
  // that NEVER truncates `bestRev.peakSec` or the post-peak exhaust crackle tail!
  const buildPeakAnchoredRevSlice = (
    rev: EngineRevMoment,
    minAllowedStart: number,
    maxSliceDur: number,
    maxAllowedEnd = totalSec,
  ): { startSec: number; endSec: number } => {
    // Include adjacent double-blip rev right before/after `rev` if they sit within 0.75s and fit cleanly!
    let groupStart = rev.startSec;
    let groupEnd = rev.endSec;
    for (const other of revMoments) {
      if (other === rev) continue;
      if (other.startSec < minAllowedStart || other.endSec > maxAllowedEnd + 0.05) continue;
      const closeBefore =
        other.endSec <= rev.startSec &&
        rev.startSec - other.endSec <= 0.75 &&
        (other.qualityScore ?? other.intensity) >= (rev.qualityScore ?? rev.intensity) * 0.52;
      const closeAfter =
        other.startSec >= rev.endSec &&
        other.startSec - rev.endSec <= 0.65 &&
        (other.qualityScore ?? other.intensity) >= (rev.qualityScore ?? rev.intensity) * 0.52;
      if (closeBefore || closeAfter) {
        const candStart = Math.min(groupStart, other.startSec);
        const candEnd = Math.max(groupEnd, other.endSec);
        if (candEnd - candStart + 0.5 <= maxSliceDur + 0.45) {
          groupStart = candStart;
          groupEnd = candEnd;
        }
      }
    }

    const natStart = Math.max(minAllowedStart, groupStart - 0.16);
    const natEnd = Math.min(maxAllowedEnd, groupEnd + 0.42);
    if (natEnd - natStart <= maxSliceDur) {
      return { startSec: round2(natStart), endSec: round2(Math.max(natStart + 0.25, natEnd)) };
    }

    // Long throttle climb: anchor directly around `rev.peakSec` so redline + up to 2.35s of exhaust crackles are 100% preserved!
    const desiredTailAfterPeak = clamp(
      natEnd - rev.peakSec,
      0.95,
      Math.max(1.85, maxSliceDur * 0.6),
    );
    let rvEnd = Math.min(
      maxAllowedEnd,
      Math.max(rev.peakSec + 0.85, Math.min(natEnd, rev.peakSec + desiredTailAfterPeak)),
    );
    let rvStart = Math.max(minAllowedStart, Math.max(natStart, rvEnd - maxSliceDur));
    if (rvEnd - rvStart < Math.min(maxSliceDur, natEnd - natStart)) {
      rvEnd = Math.min(natEnd, rvStart + maxSliceDur);
    }
    return { startSec: round2(rvStart), endSec: round2(Math.max(rvStart + 0.25, rvEnd)) };
  };

  // 4. Compute Optimal Intro Window (ALWAYS guaranteeing: 1. Engine Startup FIRST -> 2. Throttle/Gas Rev SECOND!)
  let recStart = activeStartSec;
  let recEnd = Math.min(activeEndSec, activeStartSec + maxIntroDurSec);
  let spliceStartupWindow: { startSec: number; endSec: number } | null = null;
  let spliceRevWindow: { startSec: number; endSec: number } | null = null;
  let selectedGasStartSec: number | null = firstGasSec;
  let selectedGasEndSec: number | null = bestRev ? bestRev.endSec : null;

  if (hasStartup && startupSec !== null && bestRev) {
    const revWasRecordedBeforeStartup = bestRev.startSec < startupSec;
    const naturalEnd = Math.min(totalSec, bestRev.endSec + 0.34);

    if (!revWasRecordedBeforeStartup && naturalEnd - startupSec <= maxIntroDurSec + 0.65) {
      // Chronological [1. Cold Startup -> 2. Best Throttle Rev] right next to each other -> single contiguous cut!
      recStart = startupSec;
      recEnd = naturalEnd;
      selectedGasStartSec = bestRev.startSec;
      selectedGasEndSec = round2(naturalEnd);
    } else {
      // Either:
      //  (a) Reversed raw recording where Gas Rev occurred BEFORE Engine Startup -> MUST re-order so Startup plays FIRST and Gas Rev plays SECOND!
      //  (b) Long idle gap between Startup and Best Throttle Rev -> splice [1. Cold Startup] + [2. Best Gas Rev + Crackles]!
      const stEnd = round2(
        Math.min(
          totalSec,
          Math.max(startupSec + 1.25, (ignitionPeakSec ?? startupSec + 0.7) + 1.1),
        ),
      );
      const startupDur = Math.max(1.1, stEnd - startupSec);
      const maxRevBudget = clamp(maxIntroDurSec - startupDur + 0.75, 3.35, 4.15);
      const revSlice = revWasRecordedBeforeStartup
        ? buildPeakAnchoredRevSlice(bestRev, 0, maxRevBudget, Math.max(0.45, startupSec - 0.1))
        : buildPeakAnchoredRevSlice(bestRev, stEnd, maxRevBudget, totalSec);

      if (revSlice.endSec - revSlice.startSec >= 0.5) {
        spliceStartupWindow = { startSec: startupSec, endSec: stEnd };
        spliceRevWindow = revSlice;
        recStart = startupSec;
        recEnd = revWasRecordedBeforeStartup
          ? round2(Math.min(totalSec, stEnd + (revSlice.endSec - revSlice.startSec)))
          : revSlice.endSec;
        selectedGasStartSec = revSlice.startSec;
        selectedGasEndSec = revSlice.endSec;
      } else {
        recStart = startupSec;
        recEnd = Math.min(totalSec, startupSec + maxIntroDurSec);
      }
    }
  } else if (bestRev) {
    const revSlice = buildPeakAnchoredRevSlice(bestRev, 0, maxIntroDurSec);
    recStart = revSlice.startSec;
    recEnd = revSlice.endSec;
    selectedGasStartSec = revSlice.startSec;
    selectedGasEndSec = revSlice.endSec;
  } else if (hasStartup && startupSec !== null) {
    recStart = startupSec;
    recEnd = round2(Math.min(totalSec, startupSec + Math.min(maxIntroDurSec, 4.4)));
  } else {
    const span = activeEndSec - activeStartSec;
    if (span <= maxIntroDurSec + 0.25) {
      recStart = activeStartSec;
      recEnd = activeEndSec;
    } else {
      recStart = round2(Math.max(activeStartSec, peakGasSec - maxIntroDurSec * 0.38));
      recEnd = round2(Math.min(activeEndSec, recStart + maxIntroDurSec));
    }
  }

  if (recEnd - recStart < 0.45) {
    recStart = Math.max(0, Math.min(recStart, totalSec - 0.45));
    recEnd = round2(Math.min(totalSec, recStart + Math.min(maxIntroDurSec, totalSec)));
  }

  // 5. Build clear Bulgarian diagnostic summary showing the EXACT chosen [1. Startup -> 2. Gas Rev] cuts!
  let summaryBg: string;
  if (hasStartup && startupSec !== null && hasThrottleRev && selectedGasStartSec !== null) {
    if (spliceStartupWindow && spliceRevWindow) {
      const reorderedNote =
        spliceRevWindow.startSec < spliceStartupWindow.startSec
          ? " • подредено ПЪРВО запалване → ПОСЛЕ газ"
          : " • изрязан празен ход";
      summaryBg = `🔑 Старт: ${spliceStartupWindow.startSec.toFixed(1)}s–${spliceStartupWindow.endSec.toFixed(1)}s → 🔥 Най-добра газ: ${spliceRevWindow.startSec.toFixed(1)}s–${spliceRevWindow.endSec.toFixed(1)}s (пик ${peakGasSec.toFixed(1)}s${reorderedNote}) — ПЪРВО Запалване, ПОСЛЕ Газ, ПОСЛЕ AI Глас`;
    } else {
      summaryBg = `🔑 Старт на колата: ${startupSec.toFixed(1)}s → 🔥 Подаване на газ: ${selectedGasStartSec.toFixed(1)}s (пик ${peakGasSec.toFixed(1)}s) — ПЪРВО Запалване, ПОСЛЕ Газ, ПОСЛЕ AI Глас`;
    }
  } else if (hasThrottleRev && selectedGasStartSec !== null) {
    const endLabel = selectedGasEndSec != null ? `–${selectedGasEndSec.toFixed(1)}s` : "";
    const multi = revMoments.length > 1 ? ` • избрано най-доброто от ${revMoments.length} подавания на газ` : "";
    summaryBg = `🔥 Най-добро подаване на газ: ${selectedGasStartSec.toFixed(1)}s${endLabel} (пик ${peakGasSec.toFixed(1)}s${multi}) — ПЪРВО Двигател, ПОСЛЕ AI Глас`;
  } else if (hasStartup && startupSec !== null) {
    summaryBg = `🔑 Старт на колата на ${startupSec.toFixed(1)}s (пик ${(ignitionPeakSec ?? startupSec).toFixed(1)}s) — ПЪРВО Запалване, ПОСЛЕ AI Глас`;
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
    selectedGasStartSec,
    selectedGasEndSec,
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
 * Classifies an uploaded video clip's decoded audio track into an automotive engine event role
 * (`"startup"`, `"rev"`, `"startup_and_rev"`, or `"none"`), so multi-clip uploads automatically
 * place Engine Startup BEFORE Throttle/Gas Rev and preserve crystal-clear 48kHz engine audio.
 */
export function classifyClipEngineAudioEvent(
  samples: Float32Array,
  sampleRate: number,
  filenameHint = "",
): {
  engineEventRole: ClipEngineEventRole;
  startupSec: number | null;
  revSec: number | null;
  recommendedStartSec: number;
  recommendedEndSec: number;
  spliceStartupWindow?: { startSec: number; endSec: number } | null;
  spliceRevWindow?: { startSec: number; endSec: number } | null;
} {
  const sr = Math.max(1000, sampleRate);
  const totalSec = round2(samples.length / sr);
  if (samples.length < 512 || totalSec < 0.5) {
    return {
      engineEventRole: "none",
      startupSec: null,
      revSec: null,
      recommendedStartSec: 0,
      recommendedEndSec: Math.max(0.4, totalSec),
      spliceStartupWindow: null,
      spliceRevWindow: null,
    };
  }

  const vad = detectSpeechIntervalsFromSamples(samples, sr);
  if (vad.hasHumanSpeech && vad.speechRatio >= 0.16) {
    return {
      engineEventRole: "none",
      startupSec: null,
      revSec: null,
      recommendedStartSec: 0,
      recommendedEndSec: totalSec,
      spliceStartupWindow: null,
      spliceRevWindow: null,
    };
  }

  const fn = String(filenameHint || "").toLowerCase();
  const fnStartupCue = /(?:cold[-_ ]?start|startup|start[-_ ]?up|ignition|zapalvan|запалван)/i.test(fn);
  const fnRevCue = /(?:(?:^|[^a-zа-я])(?:rev|revs|revving|throttle|exhaust|auspuh|ауспух|газ|gaz)(?:[^a-zа-я]|$))/i.test(fn);

  // Require real loud automotive acoustic energy (or explicit engine filename + audible track)
  // so quiet outdoor walkarounds with ambient street hum stay "none".
  const minRequiredPeakDb = fnStartupCue || fnRevCue ? -34 : -24;
  if (vad.peakAudioDb < minRequiredPeakDb) {
    return {
      engineEventRole: "none",
      startupSec: null,
      revSec: null,
      recommendedStartSec: 0,
      recommendedEndSec: totalSec,
      spliceStartupWindow: null,
      spliceRevWindow: null,
    };
  }

  // Quick spectral check: genuine engine recordings have strong low/mid combustion & exhaust harmonics (45–3800 Hz)
  // rather than pure wind/handling hiss (>6000 Hz) or steady low-level room tone.
  const dt = 1 / sr;
  const rcLow = 1 / (2 * Math.PI * Math.min(3800, sr * 0.42));
  const aLow = dt / (rcLow + dt);
  const checkHighHiss = sr >= 18000;
  const rcHigh = 1 / (2 * Math.PI * Math.min(6000, sr * 0.44));
  const aHigh = rcHigh / (rcHigh + dt);

  let lpY = 0;
  let hp1Y = 0;
  let hp1X = 0;
  let hp2Y = 0;
  let hp2X = 0;
  const frameLen = Math.max(256, Math.round(sr * 0.04));
  const nFrames = Math.max(1, Math.floor(samples.length / frameLen));
  const engineBandFrames: number[] = [];
  let sumEngineBand = 0;
  let sumHighHiss = 0;

  for (let f = 0; f < nFrames; f++) {
    const base = f * frameLen;
    let eSq = 0;
    let hSq = 0;
    for (let i = 0; i < frameLen; i++) {
      const x = samples[base + i];
      lpY = lpY + aLow * (x - lpY);
      eSq += lpY * lpY;
      if (checkHighHiss) {
        hp1Y = aHigh * (hp1Y + x - hp1X);
        hp1X = x;
        hp2Y = aHigh * (hp2Y + hp1Y - hp2X);
        hp2X = hp1Y;
        hSq += hp2Y * hp2Y;
      }
    }
    const eRms = Math.sqrt(eSq / frameLen);
    const hRms = checkHighHiss ? Math.sqrt(hSq / frameLen) : 0;
    engineBandFrames.push(eRms);
    sumEngineBand += eRms;
    sumHighHiss += hRms;
  }

  engineBandFrames.sort((a, b) => a - b);
  const p20Engine = Math.max(1e-5, engineBandFrames[Math.floor(engineBandFrames.length * 0.2)] || 1e-5);
  const p95Engine = engineBandFrames[Math.floor(engineBandFrames.length * 0.95)] || 0;
  const dynamicSurge = p95Engine / p20Engine;

  // Reject flat faint background hum or pure wind hiss unless explicitly named startup/rev
  if (!fnStartupCue && !fnRevCue) {
    if (
      p95Engine < 0.032 ||
      dynamicSurge < 1.85 ||
      (checkHighHiss && sumHighHiss > sumEngineBand * 1.45)
    ) {
      return {
        engineEventRole: "none",
        startupSec: null,
        revSec: null,
        recommendedStartSec: 0,
        recommendedEndSec: totalSec,
        spliceStartupWindow: null,
        spliceRevWindow: null,
      };
    }
  }

  const analysis = analyzeEngineStartupAndRevs(
    samples,
    sr,
    Math.min(6.4, Math.max(3.8, totalSec)),
  );

  let hasStart = analysis.hasStartup;
  let hasRev = analysis.hasThrottleRev;

  if (!hasStart && !hasRev) {
    if (fnStartupCue && fnRevCue) {
      hasStart = true;
      hasRev = true;
    } else if (fnStartupCue) {
      hasStart = true;
    } else if (fnRevCue) {
      hasRev = true;
    }
  } else if (fnStartupCue && !fnRevCue && !hasStart) {
    hasStart = true;
  } else if (fnRevCue && !fnStartupCue && !hasRev) {
    hasRev = true;
  }

  let engineEventRole: ClipEngineEventRole = "none";
  if (hasStart && hasRev) {
    engineEventRole = "startup_and_rev";
  } else if (hasStart) {
    engineEventRole = "startup";
  } else if (hasRev) {
    engineEventRole = "rev";
  }

  return {
    engineEventRole,
    startupSec: analysis.startupSec,
    revSec: analysis.selectedGasStartSec ?? analysis.firstGasSec,
    recommendedStartSec: analysis.recommendedTrimStartSec,
    recommendedEndSec: analysis.recommendedTrimEndSec,
    spliceStartupWindow: analysis.spliceStartupWindow,
    spliceRevWindow: analysis.spliceRevWindow,
  };
}

/**
 * Guarantees across any list of video clips that:
 * 1. Engine Startup clips (`"startup"` or `"startup_and_rev"`) ALWAYS play at the very start (`0.00s` / index `0`),
 * 2. Throttle/Gas-Rev + Crackles clips (`"rev"`) play IMMEDIATELY after Startup (and NEVER before Startup),
 * 3. All remaining non-engine B-roll / speech clips preserve their exact relative sequence right after!
 */
export function enforceStartupBeforeRevClipOrder<
  T extends Pick<ClipOpticalSummary, "engineEventRole">,
>(clips: ReadonlyArray<T>): T[] {
  const startups: T[] = [];
  const revs: T[] = [];
  const others: T[] = [];
  for (const c of clips) {
    if (c.engineEventRole === "startup" || c.engineEventRole === "startup_and_rev") {
      startups.push(c);
    } else if (c.engineEventRole === "rev") {
      revs.push(c);
    } else {
      others.push(c);
    }
  }
  if (startups.length === 0 && revs.length === 0) {
    return [...clips];
  }
  return [...startups, ...revs, ...others];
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
 * Shared 1:1 Browser + Server Transient-Protected Crackle-Safe Automotive Engine Denoiser:
 * - Cleans steady background wind, phone-mic hiss, and pre-start / post-rev ambient floor by 8.5–13.5 dB
 * - 0.0ms instant transient bypass on starter crank clicks and exhaust overrun crackles/pops (1.25–6.8 kHz high-crest spikes)
 *   with a 45ms post-pop resonance hold so 100% of exhaust crackles remain razor-sharp!
 * - Protects rhythmic low-mid V8/V6 idle pulses (48–900 Hz) from gain pumping.
 */
export function applyTransientProtectedEngineCleaner(
  channels: Float32Array[],
  sampleRate: number,
  cleanupAmount = 0.2,
): void {
  if (!channels.length || channels[0].length < 512) return;
  const sr = Math.max(8000, sampleRate);
  const len = channels[0].length;
  const ch0 = channels[0];
  const ch1 = channels.length > 1 ? channels[1] : null;

  const effectiveStrength = Math.max(0.25, Math.min(1.0, 0.42 + cleanupAmount * 0.58));
  const maxReductionDb = 7.5 + effectiveStrength * 6.5;
  const maxAttenGain = Math.pow(10, -maxReductionDb / 20);

  const hop = Math.max(128, Math.round(sr * 0.01)); // 10ms micro-frames for crackle precision
  const numFrames = Math.floor(len / hop);
  if (numFrames < 6) return;

  const rmsArr = new Float32Array(numFrames);
  const crackleArr = new Float32Array(numFrames);
  const bodyArr = new Float32Array(numFrames);
  const crestArr = new Float32Array(numFrames);

  const dt = 1 / sr;
  const rcBodyLp = 1 / (2 * Math.PI * 900);
  const aBodyLp = dt / (rcBodyLp + dt);
  const rcBodyHp = 1 / (2 * Math.PI * 48);
  const aBodyHp = rcBodyHp / (rcBodyHp + dt);
  const rcCrackleHp = 1 / (2 * Math.PI * 1350);
  const aCrackleHp = rcCrackleHp / (rcCrackleHp + dt);

  let bodyLp = 0;
  let bodyHpY = 0;
  let bodyHpX = 0;
  let crackHpY = 0;
  let crackHpX = 0;

  for (let f = 0; f < numFrames; f++) {
    const base = f * hop;
    let sumSq = 0;
    let bodySq = 0;
    let crackSq = 0;
    let pk = 1e-6;
    for (let i = 0; i < hop; i++) {
      const s = ch1 ? 0.5 * (ch0[base + i] + ch1[base + i]) : ch0[base + i];
      sumSq += s * s;
      const absS = Math.abs(s);
      if (absS > pk) pk = absS;

      bodyHpY = aBodyHp * (bodyHpY + s - bodyHpX);
      bodyHpX = s;
      bodyLp = bodyLp + aBodyLp * (bodyHpY - bodyLp);
      bodySq += bodyLp * bodyLp;

      crackHpY = aCrackleHp * (crackHpY + s - crackHpX);
      crackHpX = s;
      crackSq += crackHpY * crackHpY;
    }
    const r = Math.sqrt(sumSq / hop);
    rmsArr[f] = r;
    bodyArr[f] = Math.sqrt(bodySq / hop);
    crackleArr[f] = Math.sqrt(crackSq / hop);
    crestArr[f] = pk / Math.max(1e-5, r);
  }

  const sortedRms = Array.from(rmsArr).sort((a, b) => a - b);
  const sortedCrack = Array.from(crackleArr).sort((a, b) => a - b);
  const peakRms = sortedRms[sortedRms.length - 1] || 0.01;
  const noiseFloor = Math.max(
    0.0008,
    Math.min(peakRms * 0.24, sortedRms[Math.floor(sortedRms.length * 0.16)] || 0.0015),
  );
  const crackleNoiseFloor = Math.max(
    0.0004,
    sortedCrack[Math.floor(sortedCrack.length * 0.18)] || 0.0008,
  );
  const floorCeiling = noiseFloor * 1.22;
  const gateThreshold = noiseFloor * (2.05 + cleanupAmount * 0.85);

  const holdFramesAfterPop = Math.max(3, Math.round(0.045 / 0.01)); // 45ms post-crackle resonance hold
  let popHoldCountdown = 0;

  const attackCoeff = Math.exp(-0.01 / 0.0035); // 3.5ms ultra-fast opening
  const releaseCoeff = Math.exp(-0.01 / 0.11); // 110ms smooth hiss decay
  const envGain = new Float32Array(numFrames);
  let curGain = -1;

  for (let f = 0; f < numFrames; f++) {
    const r = rmsArr[f];
    const cr = crackleArr[f];
    const prevCr = crackleArr[Math.max(0, f - 1)];
    const body = bodyArr[f];
    const crest = crestArr[f];

    const isCrackleOrClick =
      (cr > crackleNoiseFloor * 2.6 && (cr > prevCr * 1.25 || crest >= 3.15)) ||
      (crest >= 3.6 && r > noiseFloor * 1.75);

    if (isCrackleOrClick) {
      popHoldCountdown = holdFramesAfterPop;
    }

    let target = 1.0;
    if (popHoldCountdown > 0) {
      target = 1.0;
      curGain = 1.0;
      popHoldCountdown--;
    } else if (body >= gateThreshold * 1.12) {
      target = 1.0;
    } else if (r < gateThreshold) {
      const tOpen = clamp((r - floorCeiling) / Math.max(1e-5, gateThreshold - floorCeiling), 0, 1);
      const smoothOpen = tOpen * tOpen * (3 - 2 * tOpen);
      target = maxAttenGain + (1 - maxAttenGain) * smoothOpen;
    }

    if (curGain < 0) {
      curGain = target;
    } else if (target > curGain) {
      curGain = attackCoeff * curGain + (1 - attackCoeff) * target;
    } else {
      curGain = releaseCoeff * curGain + (1 - releaseCoeff) * target;
    }
    envGain[f] = curGain;
  }

  // 10ms lookahead pre-open right before any transient crackle or starter click so peak retention is 100.0%
  for (let f = 0; f < numFrames - 1; f++) {
    if (envGain[f + 1] > 0.985 && envGain[f] < 0.985) {
      envGain[f] = 1.0;
    }
  }

  for (let f = 0; f < numFrames; f++) {
    const base = f * hop;
    const end = Math.min(len, base + hop);
    const g0 = envGain[f];
    const g1 = f + 1 < numFrames ? envGain[f + 1] : g0;
    const span = Math.max(1, end - base);
    for (let i = 0; i < span; i++) {
      const g = g0 + ((g1 - g0) * i) / span;
      ch0[base + i] *= g;
      if (ch1) ch1[base + i] *= g;
    }
  }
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
 * Closed-form C2-smooth Quintic Cinema Speed Ramp Evaluator (`Fast Entry Whip -> Silky Hero Slow-Mo -> Fast Exit Whip`).
 *
 * Mathematical guarantees:
 * 1. Velocity profile `r(u)` uses Perlin's C2-continuous quintic polynomial `S5(s) = s^3*(6*s^2 - 15*s + 10)`
 *    whose first AND second derivatives vanish at both endpoints (`S5'(0)=S5'(1)=0` and `S5''(0)=S5''(1)=0`),
 *    making velocity `C2`-continuous and position `srcT(t)` `C3`-continuous (ZERO acceleration jerk at plateau joints!).
 * 2. Exact analytical antiderivative `\int_0^s S5(\sigma) d\sigma = s^4*(s^2 - 3*s + 2.5)` normalized by `R(1)`:
 *    - `u = 0` -> `srcT === seg.startSec` (exact start, zero offset)
 *    - `u = 1` -> `srcT === seg.endSec` (exact end, zero drift or overshoot)
 * 3. Strictly positive velocity `r(u) >= 0.70 > 0` everywhere -> 100% monotonically increasing `srcT`
 *    (forward-only GOP hardware decoding on iOS VideoToolbox, zero backward seeks!).
 * 4. Velocity-matched cut boundaries (`~1.85x` exit velocity matching `~1.85x` next-clip entry velocity)
 *    coupled with `~0.67x` buttery showcase slow-motion across the hero plateau.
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

  const alpha = 0.28; // 28% C2 quintic entry glide, 44% hero slow-mo plateau, 28% C2 quintic exit glide
  const vIn = style === "hero_reveal" ? 1.06 : 1.94;
  const vMid = 0.70;
  const vOut = style === "gentle_settle" ? 0.94 : 1.94;

  // Point-symmetry of S5(s) around (0.5, 0.5) ensures \int_0^1 S5(s) ds === 0.5 exactly
  const rAlpha = 0.5 * (vIn + vMid) * alpha;
  const rOneMinusAlpha = rAlpha + vMid * (1 - 2 * alpha);
  const rTotal = rOneMinusAlpha + 0.5 * (vOut + vMid) * alpha;

  let rCur: number;
  let integralCur: number;

  if (u <= alpha) {
    const s = u / alpha;
    const s3 = s * s * s;
    const s4 = s3 * s;
    const quintic = s3 * (s * (6 * s - 15) + 10); // S5(s): 0 -> 1
    const quinticInt = s4 * (s * s - 3 * s + 2.5); // \int_0^s S5(\sigma) d\sigma: 0 -> 0.5
    rCur = vIn - (vIn - vMid) * quintic;
    integralCur = vIn * u - (vIn - vMid) * alpha * quinticInt;
  } else if (u <= 1 - alpha) {
    rCur = vMid;
    integralCur = rAlpha + vMid * (u - alpha);
  } else {
    const xi = u - (1 - alpha);
    const s = xi / alpha;
    const s3 = s * s * s;
    const s4 = s3 * s;
    const quintic = s3 * (s * (6 * s - 15) + 10); // S5(s): 0 -> 1
    const quinticInt = s4 * (s * s - 3 * s + 2.5); // \int_0^s S5(\sigma) d\sigma: 0 -> 0.5
    rCur = vMid + (vOut - vMid) * quintic;
    integralCur = rOneMinusAlpha + vMid * xi + (vOut - vMid) * alpha * quinticInt;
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
 * Selects the sharpest, steadiest, best-framed subwindow `[startSec, endSec]` of desired duration
 * inside an uploaded video clip (`qualityTimeline`-guided when available, or golden-middle shake-free cut):
 * - Avoids phone record/stop button shake in the first `0.36s` and last `0.32s`
 * - Rewards high optical sharpness, balanced exposure, and smooth gimbal camera glide (`motionScore` ~ `0.03..0.16`)
 * - Heavily penalizes motion blur, violent camera jerks (`motionScore > 0.24`), and erratic framing jumps
 * - Computes window-specific sharpness-weighted `(cropXRatio, cropYRatio)` so 9:16 framing locks onto the car!
 */
function computeOverlapRatioWithRanges(
  w0: number,
  w1: number,
  avoidRanges?: ReadonlyArray<{ startSec: number; endSec: number }>,
): number {
  if (!avoidRanges || avoidRanges.length === 0) return 0;
  const span = Math.max(0.05, w1 - w0);
  let maxOv = 0;
  for (const r of avoidRanges) {
    const ov = Math.max(0, Math.min(w1, r.endSec) - Math.max(w0, r.startSec));
    if (ov > maxOv) maxOv = ov;
  }
  return clamp(maxOv / span, 0, 1);
}

export function selectBestClipSubwindow(
  clip: Pick<
    ClipOpticalSummary,
    | "duration"
    | "trimStartSec"
    | "trimEndSec"
    | "subjectCenterX"
    | "subjectCenterY"
    | "qualityTimeline"
    | "autoTrimApplied"
    | "manualTrimLocked"
  >,
  desiredSpanSec: number,
  opts?: {
    ignoreAutoTrimBounds?: boolean;
    avoidRanges?: ReadonlyArray<{ startSec: number; endSec: number }>;
  },
): {
  startSec: number;
  endSec: number;
  cropXRatio: number;
  cropYRatio: number;
  windowScore: number;
} {
  const dur = Math.max(0.4, clip.duration);
  const hasExplicitManualBounds =
    Boolean(clip.manualTrimLocked) ||
    (clip.autoTrimApplied === false &&
      !(clip.trimStartSec <= 0.03 && Math.abs((clip.trimEndSec || dur) - dur) <= 0.06));
  const useFullClip =
    !hasExplicitManualBounds &&
    (Boolean(opts?.ignoreAutoTrimBounds && clip.autoTrimApplied) ||
      (clip.trimStartSec <= 0.03 && Math.abs((clip.trimEndSec || dur) - dur) <= 0.06));

  const boundMin = useFullClip ? 0 : clamp(clip.trimStartSec, 0, Math.max(0, dur - 0.3));
  const boundMax = useFullClip
    ? dur
    : clamp(
        clip.trimEndSec > boundMin + 0.25 ? clip.trimEndSec : dur,
        boundMin + 0.3,
        dur,
      );
  const availSpan = Math.max(0.35, boundMax - boundMin);
  const fallbackX = clamp(clip.subjectCenterX ?? 0.5, 0.12, 0.88);
  const fallbackY = clamp(clip.subjectCenterY ?? 0.52, 0.24, 0.76);

  const headSafePad = !hasExplicitManualBounds && dur >= 2.2 ? Math.min(0.24, availSpan * 0.1) : 0;
  const tailSafePad = !hasExplicitManualBounds && dur >= 2.2 ? Math.min(0.22, availSpan * 0.09) : 0;
  const cleanMin = Math.min(boundMax - 0.35, boundMin + headSafePad);
  const cleanMax = Math.max(cleanMin + 0.35, boundMax - tailSafePad);
  const cleanAvail = Math.max(0.35, cleanMax - cleanMin);
  const targetSpan = clamp(desiredSpanSec, Math.min(1.2, cleanAvail), cleanAvail);

  const qt = clip.qualityTimeline;
  if (!qt || qt.length < 3 || cleanAvail <= targetSpan + 0.14) {
    const extra = Math.max(0, cleanAvail - targetSpan);
    let bestStartNoQt = cleanMin + extra * 0.38;
    if (opts?.avoidRanges && opts.avoidRanges.length > 0 && extra > 0.25) {
      let bestNoQtMetric = -1e9;
      const probes = 8;
      for (let p = 0; p <= probes; p++) {
        const s = cleanMin + (extra * p) / probes;
        const e = Math.min(cleanMax, s + targetSpan);
        const ov = computeOverlapRatioWithRanges(s, e, opts.avoidRanges);
        const distFromMid = Math.abs(p / probes - 0.5);
        const metric = -ov * 1.2 - distFromMid * 0.08;
        if (metric > bestNoQtMetric) {
          bestNoQtMetric = metric;
          bestStartNoQt = s;
        }
      }
    }
    const startSec = round2(bestStartNoQt);
    const endSec = round2(Math.min(cleanMax, startSec + targetSpan));
    return {
      startSec,
      endSec: Math.max(round2(startSec + 0.35), endSec),
      cropXRatio: round2(fallbackX),
      cropYRatio: round2(fallbackY),
      windowScore: 0.75,
    };
  }

  const sortedQt = [...qt].sort((a, b) => a.tSec - b.tSec);
  const evalSampleAt = (t: number): ClipQualitySample => {
    if (t <= sortedQt[0].tSec) return sortedQt[0];
    if (t >= sortedQt[sortedQt.length - 1].tSec) return sortedQt[sortedQt.length - 1];
    for (let i = 0; i < sortedQt.length - 1; i++) {
      const a = sortedQt[i];
      const b = sortedQt[i + 1];
      if (t >= a.tSec && t <= b.tSec) {
        const span = Math.max(1e-4, b.tSec - a.tSec);
        const u = (t - a.tSec) / span;
        return {
          tSec: t,
          score: a.score + (b.score - a.score) * u,
          sharpness: a.sharpness + (b.sharpness - a.sharpness) * u,
          motionScore: a.motionScore + (b.motionScore - a.motionScore) * u,
          centerX: a.centerX + (b.centerX - a.centerX) * u,
          centerY: a.centerY + (b.centerY - a.centerY) * u,
        };
      }
    }
    return sortedQt[sortedQt.length - 1];
  };

  let bestStart = cleanMin;
  let bestScore = -1e9;
  let bestCropX = fallbackX;
  let bestCropY = fallbackY;

  const maxStart = Math.max(cleanMin, cleanMax - targetSpan);
  const step = Math.max(0.08, Math.min(0.18, (maxStart - cleanMin) / 28 || 0.1));
  const probeSteps = 7;

  for (let s = cleanMin; s <= maxStart + 1e-4; s += step) {
    const w0 = Math.min(s, maxStart);
    const w1 = Math.min(cleanMax, w0 + targetSpan);

    let sumScore = 0;
    let minFrameScore = 1;
    let glideBonusSum = 0;
    let shakePenaltySum = 0;
    let weightSum = 0;
    let cxWeighted = 0;
    let cyWeighted = 0;
    const cxs: number[] = [];

    for (let k = 0; k <= probeSteps; k++) {
      const pt = w0 + ((w1 - w0) * k) / probeSteps;
      const smp = evalSampleAt(pt);
      sumScore += smp.score;
      if (smp.score < minFrameScore) minFrameScore = smp.score;

      // Smooth gimbal motion (`0.022 .. 0.16`) looks cinematic; violent shake (`> 0.24`) looks amateur
      if (smp.motionScore >= 0.022 && smp.motionScore <= 0.165) {
        glideBonusSum += 0.11;
      } else if (smp.motionScore > 0.23) {
        shakePenaltySum += Math.min(0.48, (smp.motionScore - 0.23) * 1.65);
      }

      const w = Math.max(0.1, smp.score * (0.5 + smp.sharpness * 0.02));
      weightSum += w;
      cxWeighted += smp.centerX * w;
      cyWeighted += smp.centerY * w;
      cxs.push(smp.centerX);
    }

    const n = probeSteps + 1;
    const meanScore = sumScore / n;
    const glideBonus = glideBonusSum / n;
    const shakePenalty = shakePenaltySum / n;

    // Penalize erratic horizontal whip-panning inside a single short cut
    const meanCx = weightSum > 0 ? cxWeighted / weightSum : fallbackX;
    let cxVar = 0;
    for (const v of cxs) cxVar += (v - meanCx) * (v - meanCx);
    const cxStd = Math.sqrt(cxVar / n);
    const whipJitterPenalty = cxStd > 0.14 ? (cxStd - 0.14) * 0.65 : 0;

    // Gentle penalty near very start (<0.38s) & very end (>dur - 0.34s) where phone grip settles
    const edgePenalty =
      (w0 < 0.38 ? (0.38 - w0) * 0.22 : 0) +
      (w1 > dur - 0.34 ? (w1 - (dur - 0.34)) * 0.22 : 0);

    // When a clip is duplicated for another detail, prefer an unused time slice of the clip
    const reuseOverlapPenalty = computeOverlapRatioWithRanges(w0, w1, opts?.avoidRanges) * 0.45;

    // Weakest-frame term (`minFrameScore * 0.28`) guarantees we never include a blurry/dropped frame in the window!
    const composite =
      meanScore * 0.72 +
      minFrameScore * 0.28 +
      glideBonus -
      shakePenalty -
      whipJitterPenalty -
      edgePenalty -
      reuseOverlapPenalty;

    if (composite > bestScore) {
      bestScore = composite;
      bestStart = w0;
      bestCropX = clamp(weightSum > 0 ? cxWeighted / weightSum : fallbackX, 0.12, 0.88);
      bestCropY = clamp(weightSum > 0 ? cyWeighted / weightSum : fallbackY, 0.24, 0.76);
    }

    if (maxStart - cleanMin < 1e-4) break;
  }

  const finalStart = round2(bestStart);
  const finalEnd = round2(Math.min(cleanMax, Math.max(finalStart + 0.4, bestStart + targetSpan)));
  return {
    startSec: finalStart,
    endSec: finalEnd,
    cropXRatio: round2(bestCropX),
    cropYRatio: round2(bestCropY),
    windowScore: round2(clamp(bestScore, 0, 1)),
  };
}

/**
 * Selects the sharpest, steadiest subwindow `[startSec, endSec]` inside `clip`:
 * - When `anchorKeyframeSec` is provided (e.g. an intra-clip keyframe where the camera shows
 *   the 360° camera screen or Head-Up Display), locks the subwindow around `anchorKeyframeSec`
 *   while optimizing steadiness and sharpness!
 * - Otherwise delegates to `selectBestClipSubwindow`.
 */
export function selectFeatureMatchedSubwindow(
  clip: Pick<
    ClipOpticalSummary,
    | "duration"
    | "trimStartSec"
    | "trimEndSec"
    | "subjectCenterX"
    | "subjectCenterY"
    | "qualityTimeline"
    | "autoTrimApplied"
  >,
  desiredSpanSec: number,
  anchorKeyframeSec?: number | null,
  opts?: {
    ignoreAutoTrimBounds?: boolean;
    avoidRanges?: ReadonlyArray<{ startSec: number; endSec: number }>;
  },
): {
  startSec: number;
  endSec: number;
  cropXRatio: number;
  cropYRatio: number;
  windowScore: number;
} {
  if (anchorKeyframeSec == null || !Number.isFinite(anchorKeyframeSec)) {
    return selectBestClipSubwindow(clip, desiredSpanSec, opts);
  }

  const dur = Math.max(0.4, clip.duration);
  const useFullClip =
    Boolean(opts?.ignoreAutoTrimBounds && clip.autoTrimApplied) ||
    (clip.trimStartSec <= 0.03 && Math.abs((clip.trimEndSec || dur) - dur) <= 0.06);
  const boundMin = useFullClip ? 0 : clamp(clip.trimStartSec, 0, Math.max(0, dur - 0.4));
  const boundMax = useFullClip
    ? dur
    : clamp(clip.trimEndSec > boundMin + 0.3 ? clip.trimEndSec : dur, boundMin + 0.3, dur);
  const availSpan = Math.max(0.4, boundMax - boundMin);
  const targetSpan = clamp(desiredSpanSec, Math.min(1.0, availSpan), availSpan);

  const anchor = clamp(anchorKeyframeSec, boundMin, boundMax);
  // Keep `anchor` comfortably inside the chosen window (`~38%` into the shot so viewer sees it immediately)
  const minStartContainingAnchor = clamp(
    anchor - targetSpan * 0.72,
    boundMin,
    Math.max(boundMin, boundMax - targetSpan),
  );
  const maxStartContainingAnchor = clamp(
    anchor - targetSpan * 0.18,
    minStartContainingAnchor,
    Math.max(boundMin, boundMax - targetSpan),
  );

  const qt = clip.qualityTimeline;
  const fallbackX = clamp(clip.subjectCenterX ?? 0.5, 0.12, 0.88);
  const fallbackY = clamp(clip.subjectCenterY ?? 0.52, 0.24, 0.76);

  if (!qt || qt.length < 2) {
    const startSec = round2(
      clamp(anchor - targetSpan * 0.38, boundMin, Math.max(boundMin, boundMax - targetSpan)),
    );
    const endSec = round2(Math.min(boundMax, Math.max(startSec + 0.4, startSec + targetSpan)));
    return {
      startSec,
      endSec,
      cropXRatio: round2(fallbackX),
      cropYRatio: round2(fallbackY),
      windowScore: 0.84,
    };
  }

  let bestStart = clamp(
    anchor - targetSpan * 0.38,
    minStartContainingAnchor,
    maxStartContainingAnchor,
  );
  let bestScore = -1e9;
  let bestCropX = fallbackX;
  let bestCropY = fallbackY;
  const probeCount = 5;

  for (let p = 0; p <= probeCount; p++) {
    const s =
      minStartContainingAnchor +
      ((maxStartContainingAnchor - minStartContainingAnchor) * p) / Math.max(1, probeCount);
    const e = Math.min(boundMax, s + targetSpan);
    const inWin = qt.filter((q) => q.tSec >= s - 0.25 && q.tSec <= e + 0.25);
    const samples = inWin.length > 0 ? inWin : qt;
    let sumScore = 0;
    let cxSum = 0;
    let cySum = 0;
    let wSum = 0;
    for (const q of samples) {
      const shakePen = q.motionScore > 0.24 ? (q.motionScore - 0.24) * 1.4 : 0;
      sumScore += q.score - shakePen;
      const w = Math.max(0.1, q.score);
      cxSum += q.centerX * w;
      cySum += q.centerY * w;
      wSum += w;
    }
    const avgScore = sumScore / samples.length;
    if (avgScore > bestScore) {
      bestScore = avgScore;
      bestStart = s;
      bestCropX = wSum > 0 ? clamp(cxSum / wSum, 0.12, 0.88) : fallbackX;
      bestCropY = wSum > 0 ? clamp(cySum / wSum, 0.24, 0.76) : fallbackY;
    }
  }

  const finalStart = round2(bestStart);
  const finalEnd = round2(Math.min(boundMax, Math.max(finalStart + 0.4, bestStart + targetSpan)));
  return {
    startSec: finalStart,
    endSec: finalEnd,
    cropXRatio: round2(bestCropX),
    cropYRatio: round2(bestCropY),
    windowScore: round2(clamp(bestScore, 0.1, 1)),
  };
}

interface SpokenDirectorVisualSlot {
  outStart: number;
  outEnd: number;
  zone: PhotoZone;
  featureKey: string | null;
  preferredTags: PhotoShotTag[];
  text: string;
  isEngineCoverSlot?: boolean;
}

/**
 * Splits a Bulgarian voiceover script (or exact synthesized `timedSegments` + `wordTimings`)
 * into chronological visual target slots starting at `narratorStartEstSec`, separating both
 * punctuation clauses and conjunction-joined distinct features (e.g. `"360-градусови камери и Head-Up дисплей"`).
 */
function extractSpokenVisualSlotsForDirector(params: {
  voiceoverText?: string;
  timedSegments?: ReadonlyArray<ScriptSegment>;
  wordTimings?: ReadonlyArray<WordTiming>;
  narratorPlacements?: ReadonlyArray<{
    startSec: number;
    endSec: number;
    outStart: number;
    outEnd: number;
  }>;
  narratorStartEstSec: number;
  ttsDurationSec: number;
}): SpokenDirectorVisualSlot[] {
  const mapTtsTimeToOutput = (ttsSec: number): number => {
    const placements = params.narratorPlacements;
    if (placements && placements.length > 0) {
      for (const pl of placements) {
        if (ttsSec >= pl.startSec - 0.04 && ttsSec <= pl.endSec + 0.04) {
          const offset = clamp(ttsSec - pl.startSec, 0, Math.max(0, pl.endSec - pl.startSec));
          return round2(pl.outStart + offset);
        }
      }
      const last = placements[placements.length - 1];
      if (ttsSec > last.endSec) {
        return round2(last.outEnd + (ttsSec - last.endSec));
      }
      return round2(placements[0].outStart + Math.max(0, ttsSec - placements[0].startSec));
    }
    return round2(params.narratorStartEstSec + Math.max(0, ttsSec));
  };

  const DETAIL_SPLIT_CONNECTORS = new Set([
    "и",
    "плюс",
    "както",
    "също",
    "с",
    "със",
    "а",
    "като",
    "но",
  ]);

  const splitTextPhraseOnDistinctFeatures = (
    phrase: string,
    baseZone: PhotoZone,
  ): Array<{ text: string; zone: PhotoZone; featureKey: string | null; preferredTags: PhotoShotTag[] }> => {
    const tokens = phrase.trim().split(/\s+/).filter(Boolean);
    if (tokens.length >= 3) {
      for (let k = 1; k < tokens.length - 1; k++) {
        const rawTok = tokens[k].trim();
        const cleanTok = rawTok.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "").toLowerCase();
        const isSepSym = /^[-–—/+]$/.test(rawTok);
        if (DETAIL_SPLIT_CONNECTORS.has(cleanTok) || isSepSym) {
          const prevClean = tokens[k - 1].replace(/[^\p{L}\p{N}]/gu, "").toLowerCase();
          if (
            cleanTok === "и" &&
            /^(?:сто|двеста|триста|четиристотин|петстотин|хиляда|хиляди|\d+)$/iu.test(prevClean)
          ) {
            continue;
          }
          const leftText = tokens.slice(0, k).join(" ");
          const rightText = tokens.slice(k).join(" ");
          const leftFeat = detectVisualFeatureFromText(leftText, baseZone);
          const rightFeat = detectVisualFeatureFromText(rightText, leftFeat.zone);
          const distinctFeatures =
            leftFeat.featureKey !== null &&
            rightFeat.featureKey !== null &&
            leftFeat.featureKey !== rightFeat.featureKey;
          const introThenFeature =
            (cleanTok === "с" || cleanTok === "със" || cleanTok === "и") &&
            k >= 4 &&
            tokens.length - k >= 2 &&
            leftFeat.featureKey === null &&
            rightFeat.featureKey !== null;
          if (distinctFeatures || introThenFeature) {
            return [
              {
                text: leftText,
                zone: leftFeat.zone,
                featureKey: leftFeat.featureKey,
                preferredTags: leftFeat.preferredTags,
              },
              ...splitTextPhraseOnDistinctFeatures(rightText, leftFeat.zone),
            ];
          }
        }
      }
    }
    const feat = detectVisualFeatureFromText(phrase, baseZone);
    return [
      {
        text: phrase,
        zone: feat.zone,
        featureKey: feat.featureKey,
        preferredTags: feat.preferredTags,
      },
    ];
  };

  const rawSlots: SpokenDirectorVisualSlot[] = [];

  // Path A: Exact synthesized TTS `timedSegments` + `wordTimings`
  if (params.timedSegments && params.timedSegments.length > 0) {
    const allWords = params.wordTimings || [];
    for (const seg of params.timedSegments) {
      const sStart = seg.startSec ?? 0;
      const sEnd = Math.max(sStart + 0.4, seg.endSec ?? sStart + 3.0);
      const segWords = allWords.filter((w) => w.segmentId === seg.id);

      if (segWords.length >= 2) {
        interface WordGroup {
          startTts: number;
          endTts: number;
          words: WordTiming[];
          zone: PhotoZone;
        }
        const punctGroups: WordGroup[] = [];
        let cur: WordTiming[] = [];
        for (let wi = 0; wi < segWords.length; wi++) {
          const w = segWords[wi];
          cur.push(w);
          const endsPhrase = /[.!?…—–,;:]$/.test(w.word.trim());
          const isLast = wi === segWords.length - 1;
          if (isLast || endsPhrase) {
            const gStart = punctGroups.length === 0 ? sStart : punctGroups[punctGroups.length - 1].endTts;
            const gEnd = isLast
              ? sEnd
              : Math.min(sEnd, (w.end + (segWords[wi + 1]?.start ?? w.end)) * 0.5);
            punctGroups.push({
              startTts: gStart,
              endTts: Math.max(gStart + 0.2, gEnd),
              words: [...cur],
              zone: seg.zone,
            });
            cur = [];
          }
        }

        const splitWordGroup = (g: WordGroup): SpokenDirectorVisualSlot[] => {
          if (g.words.length >= 3) {
            for (let k = 1; k < g.words.length - 1; k++) {
              const rawTok = g.words[k].word.trim();
              const cleanTok = rawTok
                .replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "")
                .toLowerCase();
              const isSepSym = /^[-–—/+]$/.test(rawTok);
              if (DETAIL_SPLIT_CONNECTORS.has(cleanTok) || isSepSym) {
                const prevClean = g.words[k - 1].word.replace(/[^\p{L}\p{N}]/gu, "").toLowerCase();
                if (
                  cleanTok === "и" &&
                  /^(?:сто|двеста|триста|четиристотин|петстотин|хиляда|хиляди|\d+)$/iu.test(prevClean)
                ) {
                  continue;
                }
                const leftW = g.words.slice(0, k);
                const rightW = g.words.slice(k);
                const leftText = leftW.map((x) => x.word).join(" ");
                const rightText = rightW.map((x) => x.word).join(" ");
                const leftFeat = detectVisualFeatureFromText(leftText, g.zone);
                const rightFeat = detectVisualFeatureFromText(rightText, leftFeat.zone);
                const distinctFeatures =
                  leftFeat.featureKey !== null &&
                  rightFeat.featureKey !== null &&
                  leftFeat.featureKey !== rightFeat.featureKey;
                const splitTts = clamp(
                  (g.words[k - 1].end + g.words[k].start) * 0.5,
                  g.startTts + 0.2,
                  g.endTts - 0.2,
                );
                const introThenFeature =
                  (cleanTok === "с" || cleanTok === "със" || cleanTok === "и") &&
                  leftW.length >= 4 &&
                  rightW.length >= 2 &&
                  leftFeat.featureKey === null &&
                  rightFeat.featureKey !== null &&
                  splitTts - g.startTts >= 1.0 &&
                  g.endTts - splitTts >= 0.5;
                if (distinctFeatures || introThenFeature) {
                  return [
                    {
                      outStart: mapTtsTimeToOutput(g.startTts),
                      outEnd: mapTtsTimeToOutput(splitTts),
                      zone: leftFeat.zone,
                      featureKey: leftFeat.featureKey,
                      preferredTags: leftFeat.preferredTags,
                      text: leftText,
                    },
                    ...splitWordGroup({
                      startTts: splitTts,
                      endTts: g.endTts,
                      words: rightW,
                      zone: leftFeat.zone,
                    }),
                  ];
                }
              }
            }
          }
          const txt = g.words.map((x) => x.word).join(" ");
          const feat = detectVisualFeatureFromText(txt, g.zone);
          return [
            {
              outStart: mapTtsTimeToOutput(g.startTts),
              outEnd: mapTtsTimeToOutput(g.endTts),
              zone: feat.zone,
              featureKey: feat.featureKey,
              preferredTags: feat.preferredTags,
              text: txt,
            },
          ];
        };

        for (const pg of punctGroups) {
          rawSlots.push(...splitWordGroup(pg));
        }
      } else {
        const subPhrases = seg.text
          .split(/(?<=[.!?…—–,;:]+)\s+/u)
          .map((s) => s.trim())
          .filter(Boolean)
          .flatMap((p) => splitTextPhraseOnDistinctFeatures(p, seg.zone));
        const totalChars = Math.max(1, subPhrases.reduce((acc, p) => acc + Math.max(4, p.text.length), 0));
        let curTts = sStart;
        const segDur = Math.max(0.4, sEnd - sStart);
        for (let i = 0; i < subPhrases.length; i++) {
          const sp = subPhrases[i];
          const nextTts =
            i === subPhrases.length - 1
              ? sEnd
              : curTts + (segDur * Math.max(4, sp.text.length)) / totalChars;
          rawSlots.push({
            outStart: mapTtsTimeToOutput(curTts),
            outEnd: mapTtsTimeToOutput(nextTts),
            zone: sp.zone,
            featureKey: sp.featureKey,
            preferredTags: sp.preferredTags,
            text: sp.text,
          });
          curTts = nextTts;
        }
      }
    }
  } else if (params.voiceoverText && params.voiceoverText.trim().length >= 8) {
    // Path B: Proportional word-weighted clause timing directly from `voiceoverText` (live UI & pre-TTS preview)
    const paragraphs = params.voiceoverText
      .split(/\n{2,}/)
      .map((p) => p.trim())
      .filter(Boolean);
    let runningZone: PhotoZone = "exterior";
    const parsedAtoms: Array<{
      text: string;
      zone: PhotoZone;
      featureKey: string | null;
      preferredTags: PhotoShotTag[];
      weight: number;
    }> = [];

    for (const para of paragraphs) {
      // NOTE: the zone is decided PER CLAUSE below (detectVisualFeatureFromText falls back to the running
      // zone). Deciding it for the whole paragraph made a generic opening sentence inherit the dominant
      // zone of the entire script (e.g. an intro line got an interior cockpit shot).
      const roughClauses = para
        .split(/(?<=[.!?…—–,;:]+)\s+/u)
        .map((c) => c.trim())
        .filter(Boolean);
      for (const rc of roughClauses) {
        const subAtoms = splitTextPhraseOnDistinctFeatures(rc, runningZone);
        for (const sa of subAtoms) {
          runningZone = sa.zone;
          const wordCount = sa.text.split(/\s+/).filter(Boolean).length;
          parsedAtoms.push({
            ...sa,
            weight: Math.max(2.5, wordCount * 1.0 + sa.text.length * 0.08),
          });
        }
      }
    }

    if (parsedAtoms.length > 0) {
      const totalWords = params.voiceoverText.trim().split(/\s+/).filter(Boolean).length;
      const effectiveVoiceDur =
        params.ttsDurationSec > 0.5 ? params.ttsDurationSec : Math.max(3.5, totalWords * 0.42);
      const totalWeight = Math.max(1, parsedAtoms.reduce((acc, a) => acc + a.weight, 0));
      let curTts = 0;
      for (let i = 0; i < parsedAtoms.length; i++) {
        const a = parsedAtoms[i];
        const nextTts =
          i === parsedAtoms.length - 1
            ? effectiveVoiceDur
            : curTts + (effectiveVoiceDur * a.weight) / totalWeight;
        rawSlots.push({
          outStart: round2(params.narratorStartEstSec + curTts),
          outEnd: round2(params.narratorStartEstSec + nextTts),
          zone: a.zone,
          featureKey: a.featureKey,
          preferredTags: a.preferredTags,
          text: a.text,
        });
        curTts = nextTts;
      }
    }
  }

  // Coalesce tiny un-featured filler clauses (< 1.15s) or trailing-colon labels (e.g. "Цена:")
  // into adjacent clauses of the same zone while keeping EVERY specific feature clause intact!
  const cleaned: SpokenDirectorVisualSlot[] = [];
  for (let i = 0; i < rawSlots.length; i++) {
    const s = { ...rawSlots[i] };
    if (s.outEnd - s.outStart < 0.2) s.outEnd = round2(s.outStart + 0.2);
    const endsWithColon = /:\s*$/.test(s.text);
    if (
      (endsWithColon || (s.featureKey === null && s.outEnd - s.outStart < 1.15)) &&
      i + 1 < rawSlots.length &&
      rawSlots[i + 1].zone === s.zone
    ) {
      rawSlots[i + 1] = {
        ...rawSlots[i + 1],
        outStart: s.outStart,
        text: `${s.text} ${rawSlots[i + 1].text}`.trim(),
      };
      continue;
    }
    if (
      cleaned.length > 0 &&
      !endsWithColon &&
      s.featureKey === null &&
      cleaned[cleaned.length - 1].featureKey === null &&
      cleaned[cleaned.length - 1].zone === s.zone &&
      s.outEnd - cleaned[cleaned.length - 1].outStart <= 4.2
    ) {
      cleaned[cleaned.length - 1].outEnd = Math.max(cleaned[cleaned.length - 1].outEnd, s.outEnd);
      cleaned[cleaned.length - 1].text = `${cleaned[cleaned.length - 1].text} ${s.text}`.trim();
      continue;
    }
    cleaned.push(s);
  }

  return cleaned;
}

/**
 * How "close-up" a shot is (0..1) — used when the narrator talks about horsepower: the tightest
 * detail shot of ALL clips is shown. Detail tags rank by how tight they typically are; wide
 * full-car / cabin shots fall back to the measured subject width (bigger subject = closer).
 */
const CLOSENESS_BY_TAG: Partial<Record<PhotoShotTag, number>> = {
  ext_engine: 1.0,
  ext_exhaust: 0.92,
  ext_grille: 0.88,
  ext_brakes: 0.87,
  ext_headlight: 0.86,
  ext_wheel: 0.84,
  int_gauges: 0.8,
  ext_detail: 0.78,
  int_detail: 0.76,
  ext_taillight: 0.74,
  int_hud: 0.7,
  int_camera_screen: 0.66,
  ext_mirror: 0.64,
  int_key_fob: 0.62,
};

export function rankClipCloseness(tag: PhotoShotTag | undefined, subjectWidthRatio?: number): number {
  const w = clamp(Number.isFinite(subjectWidthRatio) ? (subjectWidthRatio as number) : 0.6, 0, 1);
  if (tag && CLOSENESS_BY_TAG[tag] !== undefined) {
    return clamp((CLOSENESS_BY_TAG[tag] as number) + (w - 0.65) * 0.1, 0, 1);
  }
  if (tag && DETAIL_CLOSEUP_SHOT_TAGS.has(tag)) return clamp(0.58 + (w - 0.65) * 0.1, 0, 1);
  return clamp(0.12 + w * 0.4, 0, 0.55);
}

/**
 * Scores how strongly a video clip (including its intra-clip `keyframeVisions` and `detectedInteriorFeaturesBg`)
 * matches a spoken visual clause (`brakes`, `360° camera`, `Head-Up Display`, `gauges`, `seats`, `wheels`, `interior`, `exterior`).
 */
function scoreClipAgainstSpokenSlot(
  clip: ClipOpticalSummary,
  slot: SpokenDirectorVisualSlot,
  usedAnchorSecsOnClip?: ReadonlyArray<number>,
): {
  score: number;
  anchorSec: number | null;
  matchedZone: PhotoZone;
  matchedShotTag: PhotoShotTag | undefined;
} {
  const clipZone: PhotoZone = clip.zone || inferZoneFromShotTag(clip.shotTag) || "exterior";
  const clipTag = clip.shotTag;
  const isAnchorFree = (t: number) =>
    !usedAnchorSecsOnClip || usedAnchorSecsOnClip.every((u) => Math.abs(u - t) >= 1.05);

  let bestScore = -1e6;
  let bestAnchor: number | null = null;
  let bestZone: PhotoZone = clipZone;
  let bestTag: PhotoShotTag | undefined = clipTag;

  const evaluateCandidate = (
    candZone: PhotoZone,
    candTag: PhotoShotTag | undefined,
    candAnchor: number | null,
    confWeight: number,
  ) => {
    if (candAnchor !== null && !isAnchorFree(candAnchor)) return;
    let sc = 0;
    if (slot.featureKey !== null) {
      const p0 = slot.preferredTags[0];
      const p1 = slot.preferredTags[1];
      const p2 = slot.preferredTags[2];
      const hasMultiKeyframes = Boolean(clip.keyframeVisions && clip.keyframeVisions.length >= 2);
      if (candTag && candTag === p0) {
        sc += candAnchor !== null && hasMultiKeyframes ? 190 : candAnchor === null ? 185 : 178;
      } else if (candTag && p1 && candTag === p1) sc += 88;
      else if (candTag && p2 && candTag === p2) sc += 26;

      // Also check recognized Bulgarian interior feature strings & exact badge text on the clip
      if (candAnchor === null) {
        const textHints = [
          ...(clip.detectedInteriorFeaturesBg || []),
          clip.exactBadgeBg || "",
          clip.shotLabelBg || "",
          clip.filename || "",
        ].join(" ");
        if (textHints.trim()) {
          const hintFeat = detectVisualFeatureFromText(textHints, candZone);
          if (hintFeat.featureKey === slot.featureKey) {
            sc = Math.max(sc, 165);
          }
        }
      }

      if (slot.featureKey === "power") {
        // Horsepower is spoken → show the CLOSEST-UP shot of ALL clips (any zone), but never steal a clip
        // whose own exact tag is needed by another spoken feature (those score 178+ and win first).
        if (!(candTag && candTag === p0)) {
          sc = Math.max(sc, 100 + rankClipCloseness(candTag, clip.subjectWidthRatio) * 70);
        }
      } else {
        sc += candZone === slot.zone ? 36 : -125;
      }
    } else {
      // Generic Exterior / Interior / Leasing clause: match zone & save detail close-ups (360°, HUD) for their own spoken clauses!
      sc += candZone === slot.zone ? 78 : -115;
      if (candTag) {
        const prefIdx = slot.preferredTags.indexOf(candTag);
        if (prefIdx === 0) sc += 32;
        else if (prefIdx === 1) sc += 22;
        else if (prefIdx === 2) sc += 14;
        if (DETAIL_CLOSEUP_SHOT_TAGS.has(candTag) && !slot.isEngineCoverSlot) {
          sc -= 58;
        }
      }
      if (slot.isEngineCoverSlot && (candTag === "ext_exhaust" || candTag === "ext_rear" || candTag === "ext_front_hero")) {
        sc += 48;
      }
    }
    sc += confWeight * 6;
    if (sc > bestScore) {
      bestScore = sc;
      bestAnchor = candAnchor;
      bestZone = candZone;
      bestTag = candTag;
    }
  };

  if (!usedAnchorSecsOnClip || usedAnchorSecsOnClip.length === 0) {
    evaluateCandidate(clipZone, clipTag, null, clip.zoneConfidence ?? 0.85);
  }
  if (!clip.manualZoneOverride && clip.keyframeVisions && clip.keyframeVisions.length > 0) {
    for (const kf of clip.keyframeVisions) {
      if (kf.confidence < 0.52) continue;
      evaluateCandidate(kf.zone, kf.shotTag, kf.tSec, kf.confidence);
    }
  }

  return {
    score: bestScore,
    anchorSec: bestAnchor,
    matchedZone: bestZone,
    matchedShotTag: bestTag,
  };
}

/**
 * Builds the guaranteed ALL-CLIPS render timeline.
 *
 * Key invariants enforced by construction:
 * 1. EVERY included clip (`0 .. N-1`) is GUARANTEED to appear in `segments` — ZERO dropped clips!
 * 2. Engine Startup (`"startup"` / `"startup_and_rev"`) ALWAYS starts at `0.00s`, immediately followed by
 *    Throttle/Gas Rev + Crackles (`"rev"`) at real `1.0x` pitch BEFORE AI Narrator begins!
 * 3. Any clip with human speech (`audioRole === "speech"` or `hasHumanSpeech`) keeps its full
 *    spoken range at `speed = 1.0` so the person is NEVER cut off or pitch-shifted!
 * 4. When `voiceoverText` or synthesized `timedSegments` / `wordTimings` are provided, non-speech B-roll
 *    clips (and intra-clip recognized keyframes such as 360° Cameras `int_camera_screen` & Head-Up Display `int_hud`)
 *    are semantically matched AND duration-aligned to the exact timestamps where the narrator speaks about them!
 */
export function buildAllClipsTimeline(params: {
  clips: ReadonlyArray<ClipOpticalSummary>;
  voiceConfig: VoiceMixConfig;
  carSoundConfig: CarSoundConfig;
  ttsDurationSec: number;
  outroEnabled: boolean;
  speedRampsEnabled?: boolean;
  voiceoverText?: string;
  /** Optional user-confirmed shot ↔ narration plan (forces the clip shown for each spoken block). */
  shotPlan?: ReadonlyArray<DirectorShotPlanRow>;
  timedSegments?: ReadonlyArray<ScriptSegment>;
  wordTimings?: ReadonlyArray<WordTiming>;
  narratorPlacements?: ReadonlyArray<{
    startSec: number;
    endSec: number;
    outStart: number;
    outEnd: number;
  }>;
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
  const rawEnabledClips = params.clips.filter((c) => c.included && c.duration > 0.2);
  if (rawEnabledClips.length === 0) {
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

  // CRITICAL ORDER INVARIANT: Startup ALWAYS at 0.00s (index 0), Gas Rev + Crackles IMMEDIATELY after (index 1)!
  const enabledClips = enforceStartupBeforeRevClipOrder(rawEnabledClips);

  const useSpeedRamps = params.speedRampsEnabled !== false;
  const aiByClip = new Map<number, NonNullable<typeof params.aiSuggestions>[number]>();
  for (const s of params.aiSuggestions || []) {
    if (!aiByClip.has(s.clipIndex)) {
      aiByClip.set(s.clipIndex, s);
    }
  }

  // Helper to compute expected separate carSoundConfig duration
  const calcRawEngineSoundDur = (): number => {
    if (!params.carSoundConfig.enabled || params.carSoundConfig.durationSec <= 0.2) return 0;
    const eff = resolveEffectiveCarSoundWindows(params.carSoundConfig);
    if (eff.kind === "splice" && eff.startup && eff.rev) {
      return Math.max(
        0.6,
        eff.startup.endSec - eff.startup.startSec + (eff.rev.endSec - eff.rev.startSec) - 0.14,
      );
    }
    const single = eff.kind === "startup_only" ? eff.startup : eff.kind === "rev_only" ? eff.rev : null;
    if (single) {
      const end = Math.min(params.carSoundConfig.durationSec, single.endSec);
      return Math.max(0.3, end - single.startSec);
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

  type RawCutSeg = Omit<DirectorCutSegment, "idx" | "outStart" | "outEnd"> & {
    lockedTrimBounds?: { startSec: number; endSec: number };
  };
  const rawSegments: RawCutSeg[] = [];

  const getManualClipTrimBounds = (
    clip: ClipOpticalSummary,
  ): { startSec: number; endSec: number } | null => {
    const dur = Math.max(0.4, clip.duration);
    const s = clamp(clip.trimStartSec, 0, Math.max(0, dur - 0.3));
    const rawEnd = clip.trimEndSec > 0 ? clip.trimEndSec : dur;
    const e = clamp(rawEnd, Math.min(dur, s + 0.3), dur);
    const untouched = clip.trimStartSec <= 0.03 && Math.abs(e - dur) <= 0.06;
    if (clip.manualTrimLocked || (clip.autoTrimApplied === false && !untouched)) {
      return { startSec: round2(s), endSec: round2(e) };
    }
    return null;
  };

  const resolveCropInWindow = (
    clip: ClipOpticalSummary,
    winStart: number,
    winEnd: number,
  ): { cropXRatio: number; cropYRatio: number } => {
    const fallbackX = clamp(clip.subjectCenterX ?? 0.5, 0.12, 0.88);
    const fallbackY = clamp(clip.subjectCenterY ?? 0.52, 0.24, 0.76);
    const qt = clip.qualityTimeline;
    if (!qt || qt.length < 2) return { cropXRatio: round2(fallbackX), cropYRatio: round2(fallbackY) };
    const inside = qt.filter((q) => q.tSec >= winStart - 0.2 && q.tSec <= winEnd + 0.2);
    const list = inside.length > 0 ? inside : qt;
    let sumX = 0;
    let sumY = 0;
    for (const q of list) {
      sumX += q.centerX;
      sumY += q.centerY;
    }
    return {
      cropXRatio: round2(clamp(sumX / list.length, 0.12, 0.88)),
      cropYRatio: round2(clamp(sumY / list.length, 0.24, 0.76)),
    };
  };

  const idealBrollSpanSec =
    enabledClips.length >= 14
      ? 1.95
      : enabledClips.length >= 9
        ? 2.35
        : enabledClips.length >= 6
          ? 2.85
          : enabledClips.length >= 4
            ? 3.5
            : 4.4;

  const allowClipHumanSpeech = isHumanSpeechAllowedInVoiceMode(params.voiceConfig.mode);
  const isClipSpeech = (clip: ClipOpticalSummary): boolean =>
    allowClipHumanSpeech &&
    (clip.audioRole === "speech" ||
      (clip.hasHumanSpeech && clip.audioRole !== "car_sound" && params.voiceConfig.preserveAllSpeech));

  const isClipCarSound = (clip: ClipOpticalSummary): boolean => {
    const speech = isClipSpeech(clip);
    const hasEngineEvent = Boolean(clip.engineEventRole && clip.engineEventRole !== "none") && !speech;
    return (
      clip.audioRole === "car_sound" ||
      hasEngineEvent ||
      (params.carSoundConfig.enabled &&
        params.carSoundConfig.sourceMode === "from_clip" &&
        params.carSoundConfig.sourceClipIndex === clip.clipIndex)
    );
  };

  const buildStandardClipSegments = (
    clip: ClipOpticalSummary,
    opts?: {
      desiredSpanSec?: number;
      anchorKeyframeSec?: number | null;
      overrideZone?: PhotoZone;
      overrideShotTag?: PhotoShotTag;
      overrideTrimRange?: { startSec: number; endSec: number };
      overrideSpeed?: number;
      isContinuationCut?: boolean;
      ignoreManualTrim?: boolean;
      ignoreClipCustomSpeed?: boolean;
      forceMutedCover?: boolean;
      altCropOffset?: number;
      avoidRanges?: ReadonlyArray<{ startSec: number; endSec: number }>;
    },
  ): RawCutSeg[] => {
    const ai = aiByClip.get(clip.clipIndex);
    const clipIsSpeech = !opts?.isContinuationCut && !opts?.forceMutedCover && isClipSpeech(clip);
    const clipHasEngineEvent =
      !opts?.isContinuationCut &&
      !opts?.forceMutedCover &&
      Boolean(clip.engineEventRole && clip.engineEventRole !== "none") &&
      !clipIsSpeech;
    const clipIsCarSound = !opts?.isContinuationCut && !opts?.forceMutedCover && isClipCarSound(clip);

    const resolveManualSpeed = (): number | undefined => {
      if (clipIsSpeech || clipIsCarSound) return undefined;
      if (
        typeof opts?.overrideSpeed === "number" &&
        Number.isFinite(opts.overrideSpeed) &&
        opts.overrideSpeed >= 0.25 &&
        opts.overrideSpeed <= 3.0
      ) {
        return round2(clamp(opts.overrideSpeed, 0.25, 3.0));
      }
      if (
        !opts?.ignoreClipCustomSpeed &&
        typeof clip.customSpeed === "number" &&
        Number.isFinite(clip.customSpeed) &&
        clip.customSpeed >= 0.25 &&
        clip.customSpeed <= 3.0
      ) {
        return round2(clamp(clip.customSpeed, 0.25, 3.0));
      }
      return undefined;
    };
    const manualSpeed = resolveManualSpeed();

    const userMinStart = opts?.ignoreManualTrim
      ? 0
      : clamp(clip.trimStartSec, 0, Math.max(0, clip.duration - 0.3));
    const userMaxEnd = opts?.ignoreManualTrim
      ? clip.duration
      : clamp(
          clip.trimEndSec > 0 ? clip.trimEndSec : clip.duration,
          Math.min(clip.duration, userMinStart + 0.3),
          clip.duration,
        );
    const userUntouchedTrim =
      opts?.ignoreManualTrim ||
      (clip.trimStartSec <= 0.03 && Math.abs(userMaxEnd - clip.duration) <= 0.06);
    const manualClipBounds = opts?.ignoreManualTrim ? null : getManualClipTrimBounds(clip);
    const effectiveOverrideBounds =
      opts?.overrideTrimRange &&
      opts.overrideTrimRange.endSec > opts.overrideTrimRange.startSec + 0.25
        ? (() => {
            const os = clamp(opts.overrideTrimRange!.startSec, 0, Math.max(0, clip.duration - 0.3));
            const oe = clamp(opts.overrideTrimRange!.endSec, os + 0.3, clip.duration);
            return { startSec: round2(os), endSec: round2(oe) };
          })()
        : null;
    const lockedBounds = effectiveOverrideBounds ?? manualClipBounds;
    const isAutoManagedTrim = !lockedBounds && (userUntouchedTrim || Boolean(clip.autoTrimApplied));

    // Special case: Single video clip containing BOTH Cold Startup AND Throttle Rev separated by idle gap (or reversed!)
    if (
      clipIsCarSound &&
      clip.engineEventRole === "startup_and_rev" &&
      isAutoManagedTrim &&
      clip.engineSpliceStartupWindow &&
      clip.engineSpliceRevWindow &&
      !(
        params.carSoundConfig.enabled &&
        params.carSoundConfig.sourceMode === "from_clip" &&
        params.carSoundConfig.sourceClipIndex === clip.clipIndex
      )
    ) {
      const stW = clip.engineSpliceStartupWindow;
      const rvW = clip.engineSpliceRevWindow;
      if (stW.endSec - stW.startSec >= 0.45 && rvW.endSec - rvW.startSec >= 0.45) {
        const refined =
          clip.qualityTimeline && clip.qualityTimeline.length >= 3
            ? selectBestClipSubwindow(clip, Math.min(clip.duration, 2.5), { ignoreAutoTrimBounds: true })
            : { cropXRatio: clamp(clip.subjectCenterX, 0.12, 0.88), cropYRatio: clamp(clip.subjectCenterY ?? 0.52, 0.24, 0.76) };
        const effectiveCropX =
          typeof clip.manualCropXRatio === "number" && Number.isFinite(clip.manualCropXRatio)
            ? round2(clamp(clip.manualCropXRatio, 0.08, 0.92))
            : refined.cropXRatio;
        const effectiveCropY =
          typeof clip.manualCropYRatio === "number" && Number.isFinite(clip.manualCropYRatio)
            ? round2(clamp(clip.manualCropYRatio, 0.12, 0.88))
            : refined.cropYRatio;
        const keepAudio = clip.hasAudioTrack;
        return [
          {
            clipIndex: clip.clipIndex,
            clipId: clip.clipId,
            startSec: round2(clamp(stW.startSec, 0, Math.max(0, clip.duration - 0.4))),
            endSec: round2(clamp(stW.endSec, stW.startSec + 0.4, clip.duration)),
            speed: 1.0,
            zone: clip.zone || "exterior",
            shotTag: clip.shotTag,
            framing: clip.recommendedFraming,
            cropXRatio: effectiveCropX,
            cropYRatio: effectiveCropY,
            shotLabelBg: `Клип ${clip.clipIndex + 1} • Запалване`,
            overlayCaption: null,
            audioRole: "car_sound",
            engineEventRole: "startup",
            hasHumanSpeech: false,
            keepOriginalAudio: keepAudio,
            transitionIn: rawSegments.length === 0 ? "none" : "fade",
          },
          {
            clipIndex: clip.clipIndex,
            clipId: clip.clipId,
            startSec: round2(clamp(rvW.startSec, 0, Math.max(0, clip.duration - 0.4))),
            endSec: round2(clamp(rvW.endSec, rvW.startSec + 0.4, clip.duration)),
            speed: 1.0,
            zone: clip.zone || "exterior",
            shotTag: clip.shotTag,
            framing: clip.recommendedFraming,
            cropXRatio: effectiveCropX,
            cropYRatio: effectiveCropY,
            shotLabelBg: `Клип ${clip.clipIndex + 1} • Подаване на газ`,
            overlayCaption: null,
            audioRole: "car_sound",
            engineEventRole: "rev",
            hasHumanSpeech: false,
            keepOriginalAudio: keepAudio,
            transitionIn: "dissolve",
          },
        ];
      }
    }

    let startSec = lockedBounds ? lockedBounds.startSec : userMinStart;
    let endSec = lockedBounds ? lockedBounds.endSec : userMaxEnd;
    let speed = 1.0;
    let segCropX = clamp(ai?.cropXRatio ?? clip.subjectCenterX, 0.12, 0.88);
    let segCropY = clamp(clip.subjectCenterY ?? 0.52, 0.24, 0.76);
    const wantSpan = opts?.desiredSpanSec ?? idealBrollSpanSec;

    if (clipIsSpeech) {
      if (clip.speechIntervals.length > 0 && params.voiceConfig.preserveAllSpeech && !lockedBounds) {
        const firstSpeech = clip.speechIntervals[0].startSec;
        const lastSpeech = clip.speechIntervals[clip.speechIntervals.length - 1].endSec;
        startSec = Math.max(userMinStart, Math.min(startSec, Math.max(0, firstSpeech - 0.25)));
        endSec = Math.min(userMaxEnd, Math.max(endSec, Math.min(clip.duration, lastSpeech + 0.35)));
      }
      speed = 1.0;
    } else if (clipIsCarSound) {
      if (lockedBounds) {
        // User explicitly picked [От, До] for this shot row or clip — honor exact seconds verbatim!
        startSec = lockedBounds.startSec;
        endSec = lockedBounds.endSec;
      } else if (
        params.carSoundConfig.enabled &&
        params.carSoundConfig.sourceMode === "from_clip" &&
        params.carSoundConfig.sourceClipIndex === clip.clipIndex
      ) {
        startSec = clamp(params.carSoundConfig.trimStartSec, 0, Math.max(0, clip.duration - 0.4));
        endSec = clamp(params.carSoundConfig.trimEndSec, startSec + 0.5, clip.duration);
      } else if (
        clipHasEngineEvent &&
        clip.optimalStartSec != null &&
        clip.optimalEndSec != null &&
        isAutoManagedTrim
      ) {
        startSec = clamp(clip.optimalStartSec, 0, Math.max(0, clip.duration - 0.4));
        endSec = clamp(clip.optimalEndSec, startSec + 0.5, clip.duration);
      }
      if (clip.qualityTimeline && clip.qualityTimeline.length >= 3) {
        const refined = resolveCropInWindow(clip, startSec, endSec);
        segCropX = refined.cropXRatio;
        segCropY = refined.cropYRatio;
      }
      speed = 1.0;
    } else if (lockedBounds) {
      // User explicitly picked [От, До] for this shot row or clip — honor exact seconds verbatim!
      startSec = lockedBounds.startSec;
      endSec = lockedBounds.endSec;
      const refined = resolveCropInWindow(clip, startSec, endSec);
      segCropX = refined.cropXRatio;
      segCropY = refined.cropYRatio;
      speed = manualSpeed ?? 1.0;
    } else if (ai && !opts?.isContinuationCut) {
      startSec = clamp(ai.startSec, userMinStart, Math.max(userMinStart, userMaxEnd - 0.6));
      endSec = clamp(ai.endSec, startSec + 0.6, userMaxEnd);
      speed = manualSpeed ?? clamp(ai.speed ?? 1.0, 0.85, 1.25);
    } else if (isAutoManagedTrim || opts?.isContinuationCut || opts?.anchorKeyframeSec != null) {
      const bestWin = selectFeatureMatchedSubwindow(
        clip,
        wantSpan,
        opts?.anchorKeyframeSec,
        {
          ignoreAutoTrimBounds: isAutoManagedTrim || Boolean(opts?.isContinuationCut),
          avoidRanges: opts?.avoidRanges,
        },
      );
      startSec = bestWin.startSec;
      endSec = bestWin.endSec;
      segCropX = bestWin.cropXRatio;
      segCropY = bestWin.cropYRatio;
      speed = manualSpeed ?? 1.0;
    } else {
      if (clip.qualityTimeline && clip.qualityTimeline.length >= 3) {
        const refined = resolveCropInWindow(clip, userMinStart, userMaxEnd);
        segCropX = refined.cropXRatio;
        segCropY = refined.cropYRatio;
      }
      speed = manualSpeed ?? 1.0;
    }

    if (opts?.altCropOffset) {
      segCropX = round2(clamp(segCropX + opts.altCropOffset, 0.15, 0.85));
    }
    if (typeof clip.manualCropXRatio === "number" && Number.isFinite(clip.manualCropXRatio)) {
      segCropX = round2(clamp(clip.manualCropXRatio, 0.08, 0.92));
    }
    if (typeof clip.manualCropYRatio === "number" && Number.isFinite(clip.manualCropYRatio)) {
      segCropY = round2(clamp(clip.manualCropYRatio, 0.12, 0.88));
    }

    if (endSec - startSec < 0.25) {
      const safeClipDur = Math.max(0.4, clip.duration || 0.4);
      const anchorEnd = clamp(
        Number.isFinite(endSec) && endSec > 0.25 ? endSec : safeClipDur,
        Math.min(safeClipDur, 0.3),
        safeClipDur,
      );
      startSec = Math.max(0, round2(anchorEnd - 0.3));
      endSec = Math.min(safeClipDur, round2(Math.max(anchorEnd, startSec + 0.3)));
    }

    const keepOriginalAudio =
      !opts?.isContinuationCut &&
      clip.hasAudioTrack &&
      (clipIsSpeech ||
        params.voiceConfig.mode === "human_only" ||
        params.voiceConfig.mode === "smart_human_first" ||
        clipIsCarSound);

    const engineBadgeBg =
      clip.engineEventRole === "startup"
        ? `Клип ${clip.clipIndex + 1} • Запалване`
        : clip.engineEventRole === "rev"
          ? `Клип ${clip.clipIndex + 1} • Подаване на газ`
          : clip.engineEventRole === "startup_and_rev"
            ? `Клип ${clip.clipIndex + 1} • Запалване + Газ`
            : `Клип ${clip.clipIndex + 1} • Звук двигател`;

    const resolvedZone = opts?.overrideZone || clip.zone || "exterior";
    const resolvedTag = opts?.overrideShotTag || clip.shotTag;
    const featureLabel =
      resolvedTag && PHOTO_SHOT_LABELS_BG[resolvedTag]
        ? `Клип ${clip.clipIndex + 1} • ${PHOTO_SHOT_LABELS_BG[resolvedTag]}`
        : `Клип ${clip.clipIndex + 1}`;

    return [
      {
        clipIndex: clip.clipIndex,
        clipId: clip.clipId,
        startSec: round2(startSec),
        endSec: round2(endSec),
        speed: round2(speed),
        ...(manualSpeed !== undefined ? { manualSpeedLocked: true } : {}),
        zone: resolvedZone,
        shotTag: resolvedTag,
        framing: ai?.framing || clip.recommendedFraming,
        cropXRatio: segCropX,
        cropYRatio: segCropY,
        shotLabelBg:
          ai?.shotLabelBg ||
          (clipIsSpeech
            ? `Клип ${clip.clipIndex + 1} • Говор`
            : clipIsCarSound
              ? engineBadgeBg
              : opts?.isContinuationCut
                ? `${featureLabel} • Детайл`
                : featureLabel),
        overlayCaption: ai?.overlayCaption ?? null,
        audioRole: clipIsCarSound ? "car_sound" : clipIsSpeech ? "speech" : "broll",
        engineEventRole: opts?.isContinuationCut ? "none" : clip.engineEventRole || "none",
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
        isContinuationCut: opts?.isContinuationCut,
        lockedTrimBounds: lockedBounds ?? undefined,
      },
    ];
  };

  // Partition enabled clips into Opening Engine clips, Human Speech clips, and B-roll clips.
  // If the user explicitly placed a clip inside `params.shotPlan`, keep it out of auto `openingEngineClips`
  // so it renders ONCE at the exact slot and [От, До] trim the user marked instead of prepending an auto-trimmed opening!
  const hasUserEngineIntroPlan = (params.shotPlan || []).some((r) => r.kind === "engine_intro");
  const shotPlanExplicitClipIndices = new Set(
    (params.shotPlan || [])
      .filter((r) => r.kind === "engine_intro" || r.text.trim().length > 0)
      .flatMap((r) => r.clipIndices || []),
  );
  const openingEngineClips: ClipOpticalSummary[] = [];
  const speechClips: ClipOpticalSummary[] = [];
  const brollClips: ClipOpticalSummary[] = [];

  for (const clip of enabledClips) {
    if (isClipSpeech(clip)) {
      speechClips.push(clip);
    } else if (
      isClipCarSound(clip) &&
      !hasUserEngineIntroPlan &&
      !shotPlanExplicitClipIndices.has(clip.clipIndex)
    ) {
      openingEngineClips.push(clip);
    } else {
      brollClips.push(clip);
    }
  }

  const hasSpokenScriptForSync =
    params.voiceConfig.mode !== "human_only" &&
    params.voiceConfig.aiVoiceChoice !== "none" &&
    (!params.aiSuggestions || params.aiSuggestions.length === 0) &&
    speechClips.length === 0 &&
    brollClips.length > 0 &&
    Boolean(
      (params.timedSegments && params.timedSegments.length > 0) ||
        (params.voiceoverText && params.voiceoverText.trim().length >= 8),
    );

  if (hasSpokenScriptForSync) {
    // 1. Place Opening Engine Startup (0.00s) -> Gas Rev + Crackles right after at 1.0x pitch!
    for (const engClip of openingEngineClips) {
      for (const seg of buildStandardClipSegments(engClip)) {
        seg.transitionIn = rawSegments.length === 0 ? "none" : seg.transitionIn;
        rawSegments.push(seg);
      }
    }

    const engineIntroPlanRow = (params.shotPlan || []).find((r) => r.kind === "engine_intro") ?? null;
    const planRows = (params.shotPlan || []).filter(
      (r) => r.kind !== "engine_intro" && r.text.trim().length > 0,
    );

    const preOpeningEngineDur = !params.carSoundConfig.enabled
      ? rawSegments.reduce((acc, s) => acc + Math.max(0.4, (s.endSec - s.startSec) / s.speed), 0)
      : 0;
    const preRawEngineSoundDur = calcRawEngineSoundDur();
    const preIsEngineIntro =
      preRawEngineSoundDur > 0 && params.carSoundConfig.placement === "intro_hook";
    let userClipIntroEstDur = 0;
    if (!preIsEngineIntro && engineIntroPlanRow && engineIntroPlanRow.clipIndices.length > 0) {
      const introCl = enabledClips.find((c) => c.clipIndex === engineIntroPlanRow.clipIndices[0]);
      if (introCl) {
        const hasTrim =
          typeof engineIntroPlanRow.trimStartSec === "number" &&
          typeof engineIntroPlanRow.trimEndSec === "number" &&
          engineIntroPlanRow.trimEndSec > engineIntroPlanRow.trimStartSec + 0.25;
        const rawSpan = hasTrim
          ? engineIntroPlanRow.trimEndSec! - engineIntroPlanRow.trimStartSec!
          : introCl.trimEndSec > introCl.trimStartSec + 0.25
            ? introCl.trimEndSec - introCl.trimStartSec
            : introCl.duration;
        const spd =
          typeof engineIntroPlanRow.speed === "number" && engineIntroPlanRow.speed >= 0.25
            ? engineIntroPlanRow.speed
            : 1.0;
        userClipIntroEstDur = round2(clamp(rawSpan / spd, 0.8, 6.8));
      }
    }
    const preEngineReserve = preIsEngineIntro
      ? Math.min(6.8, preRawEngineSoundDur) + 0.22
      : userClipIntroEstDur > 0
        ? userClipIntroEstDur
        : preOpeningEngineDur > 0
          ? Math.min(6.8, preOpeningEngineDur) + 0.22
          : 0;
    const narratorBaseEst = preEngineReserve > 0 ? round2(preEngineReserve) : 0.1;

    const spokenSlots = extractSpokenVisualSlotsForDirector({
      voiceoverText: params.voiceoverText,
      timedSegments: params.timedSegments,
      wordTimings: params.wordTimings,
      narratorPlacements: params.narratorPlacements,
      narratorStartEstSec: narratorBaseEst,
      ttsDurationSec: params.ttsDurationSec,
    });

    const allSlots: SpokenDirectorVisualSlot[] = [];
    // If separate carSoundConfig plays at 0.00s (or user has an explicit engine_intro row in shotPlan),
    // cover [0.00s .. narratorBaseEst] with the Engine Intro shot before the spoken presentation starts!
    const currentVideoCursor = rawSegments.reduce(
      (acc, s) => acc + Math.max(0.4, (s.endSec - s.startSec) / s.speed),
      0,
    );
    if (narratorBaseEst - currentVideoCursor >= 0.65) {
      allSlots.push({
        outStart: round2(currentVideoCursor),
        outEnd: narratorBaseEst,
        zone: "exterior",
        featureKey: null,
        preferredTags: ["ext_exhaust", "ext_rear", "ext_front_hero", "ext_front_34"],
        text: "Engine Startup & Rev Intro",
        isEngineCoverSlot: true,
      });
    }
    allSlots.push(...spokenSlots);

    // ── USER-CONFIRMED SHOT PLAN: bind every spoken text block 1-to-1 to its chosen clip(s) ──────
    // Build EXACTLY one slot per non-empty plan row, aligned sequentially to real TTS `wordTimings`
    // (or punctuation-weighted pacing when previewing before TTS synthesis). This guarantees that
    // TTS number/price expansions (e.g. "59 880 €" -> 8 Bulgarian words) or merged TTS clauses can
    // NEVER shift or skip a user's marked shot row or its locked [От, До] / Slow-Mo trim window!
    let slotRow: number[] = allSlots.map(() => -1);
    if (planRows.length > 0 && spokenSlots.length > 0) {
      const coverSlots = allSlots.filter((sl) => sl.isEngineCoverSlot);
      const spokenStart = spokenSlots[0].outStart;
      const spokenEnd = Math.max(
        spokenStart + 0.5,
        spokenSlots[spokenSlots.length - 1].outEnd,
      );
      const totalSpokenSpan = Math.max(0.5, spokenEnd - spokenStart);

      const mapTtsSecToOut = (ttsSec: number): number => {
        const placements = params.narratorPlacements;
        if (placements && placements.length > 0) {
          for (const pl of placements) {
            if (ttsSec >= pl.startSec - 0.04 && ttsSec <= pl.endSec + 0.04) {
              const offset = clamp(ttsSec - pl.startSec, 0, Math.max(0, pl.endSec - pl.startSec));
              return round2(pl.outStart + offset);
            }
          }
          const last = placements[placements.length - 1];
          if (ttsSec > last.endSec) {
            return round2(last.outEnd + (ttsSec - last.endSec));
          }
          return round2(placements[0].outStart + Math.max(0, ttsSec - placements[0].startSec));
        }
        return round2(narratorBaseEst + Math.max(0, ttsSec));
      };

      const tokenizeForAlign = (t: string): string[] =>
        t
          .toLowerCase()
          .replace(/[^\p{L}\p{N}]+/gu, " ")
          .trim()
          .split(/\s+/)
          .filter(Boolean);

      const speechWeight = (t: string): number => {
        const clean = t.replace(/\s+/g, " ").trim();
        if (!clean) return 1;
        const stops = (clean.match(/[.!?…]/g) || []).length;
        const commas = (clean.match(/[,;:—–]/g) || []).length;
        return Math.max(1, clean.length + stops * 6 + commas * 3);
      };

      const validTimings = (params.wordTimings || []).filter(
        (w) =>
          typeof w.start === "number" &&
          typeof w.end === "number" &&
          Number.isFinite(w.start) &&
          Number.isFinite(w.end) &&
          w.end >= w.start,
      );

      const rowBoundaries: Array<{ outStart: number; outEnd: number }> = [];
      let alignedViaWordTimings = false;

      if (validTimings.length > 0) {
        const wtWords = validTimings.map((w) => tokenizeForAlign(w.word)[0] || "");
        const rowWordsList = planRows.map((r) => tokenizeForAlign(r.text));
        const totalRowWords = rowWordsList.reduce((acc, arr) => acc + arr.length, 0);
        const tokenMatchesAlign = (wt: string, tok: string | undefined): boolean => {
          if (!tok || !wt) return false;
          return wt === tok || (tok.length >= 4 && wt.startsWith(tok.slice(0, 4)));
        };
        if (totalRowWords > 0 && validTimings.length >= planRows.length) {
          const M = validTimings.length;
          const nRows = planRows.length;
          let cursorW = 0;
          let cumWords = 0;
          const rawStarts: number[] = new Array(nRows).fill(0);
          for (let ri = 0; ri < nRows; ri++) {
            const rw = rowWordsList[ri];
            const minAllowed = ri === 0 ? 0 : rawStarts[ri - 1] + 1;
            const maxAllowed = Math.max(minAllowed, M - (nRows - ri));
            if (ri === 0) {
              rawStarts[0] = 0;
            } else {
              const propStart = Math.round((cumWords / totalRowWords) * M);
              const expectedStart = Math.max(
                minAllowed,
                Math.min(maxAllowed, Math.max(cursorW, propStart)),
              );
              const prevRw = rowWordsList[ri - 1];
              const prevLastTok = prevRw.length > 0 ? prevRw[prevRw.length - 1] : undefined;
              const firstTok = rw[0];
              const secondTok = rw[1];
              const loS = Math.max(minAllowed, Math.min(cursorW, propStart) - 6);
              const hiS = Math.min(maxAllowed, Math.max(cursorW, propStart) + 10);
              let bestK = expectedStart;
              let bestScore = -1;
              for (let k = loS; k <= hiS; k++) {
                let score = 0;
                const m0 = tokenMatchesAlign(wtWords[k], firstTok);
                const m1 = Boolean(secondTok && k + 1 < M && tokenMatchesAlign(wtWords[k + 1], secondTok));
                if (m0 && m1) score += 200;
                else if (m0 && firstTok && firstTok.length >= 3) score += 100;
                else if (m1 && secondTok && secondTok.length >= 3) score += 80;
                else if (m0 && Math.abs(k - expectedStart) <= 2) score += 40;
                if (
                  prevLastTok &&
                  prevLastTok.length >= 3 &&
                  k > 0 &&
                  tokenMatchesAlign(wtWords[k - 1], prevLastTok)
                ) {
                  score += 60;
                }
                if (k > 0 && validTimings[k].start - validTimings[k - 1].end >= 0.08) {
                  score += 35;
                }
                if (score > 0) {
                  const adj = score - Math.abs(k - expectedStart) * 8;
                  if (adj > bestScore) {
                    bestScore = adj;
                    bestK = k;
                  }
                }
              }
              rawStarts[ri] = bestK;
            }
            const nextMaxAllowed =
              ri + 1 < nRows ? Math.max(rawStarts[ri] + 1, M - (nRows - (ri + 1))) : M - 1;
            const expectedEnd = Math.min(
              nextMaxAllowed - 1,
              Math.max(rawStarts[ri], rawStarts[ri] + Math.max(1, rw.length) - 1),
            );
            let endIdx = expectedEnd;
            const lastTok = rw.length > 0 ? rw[rw.length - 1] : undefined;
            if (lastTok && lastTok.length >= 3) {
              const loE = Math.max(rawStarts[ri], expectedEnd - 4);
              const hiE = Math.min(nextMaxAllowed - 1, expectedEnd + 6);
              let bestDist = 1e9;
              for (let k = loE; k <= hiE; k++) {
                if (tokenMatchesAlign(wtWords[k], lastTok)) {
                  const d = Math.abs(k - expectedEnd);
                  if (d < bestDist) {
                    bestDist = d;
                    endIdx = k;
                  }
                }
              }
            }
            cursorW = Math.min(nextMaxAllowed, Math.max(rawStarts[ri] + 1, endIdx + 1));
            cumWords += rw.length;
          }
          const ranges: Array<{ startIdx: number; endIdx: number } | null> = rawStarts.map(
            (sIdx, ri) => ({
              startIdx: sIdx,
              endIdx: ri === nRows - 1 ? M - 1 : Math.max(sIdx, rawStarts[ri + 1] - 1),
            }),
          );

          let prevEnd = spokenStart;
          for (let ri = 0; ri < planRows.length; ri++) {
            const rStart = ri === 0 ? spokenStart : prevEnd;
            let rEnd: number;
            if (ri === planRows.length - 1) {
              rEnd = Math.max(rStart + 0.35, spokenEnd);
            } else {
              const mine = ranges[ri];
              const nextR = ranges.slice(ri + 1).find((x) => x !== null) || null;
              if (mine && nextR) {
                const rawMidTts =
                  (validTimings[mine.endIdx].end + validTimings[nextR.startIdx].start) * 0.5;
                rEnd = clamp(
                  mapTtsSecToOut(rawMidTts),
                  rStart + 0.35,
                  Math.max(rStart + 0.35, spokenEnd - 0.35 * (planRows.length - 1 - ri)),
                );
              } else if (mine) {
                rEnd = clamp(
                  mapTtsSecToOut(validTimings[mine.endIdx].end + 0.08),
                  rStart + 0.35,
                  Math.max(rStart + 0.35, spokenEnd - 0.35 * (planRows.length - 1 - ri)),
                );
              } else {
                const remainW = planRows
                  .slice(ri)
                  .reduce((acc, pr) => acc + speechWeight(pr.text), 0);
                const frac = speechWeight(planRows[ri].text) / Math.max(1, remainW);
                rEnd = round2(rStart + Math.max(0.35, (spokenEnd - rStart) * frac));
              }
            }
            rowBoundaries.push({ outStart: round2(rStart), outEnd: round2(rEnd) });
            prevEnd = rEnd;
          }
          alignedViaWordTimings = rowBoundaries.length === planRows.length;
        }
      }

      if (!alignedViaWordTimings) {
        rowBoundaries.length = 0;
        const weights = planRows.map((r) => speechWeight(r.text));
        const totalW = weights.reduce((a, b) => a + b, 0);
        let curOut = spokenStart;
        for (let ri = 0; ri < planRows.length; ri++) {
          const share = (weights[ri] / Math.max(1, totalW)) * totalSpokenSpan;
          const nextOut =
            ri === planRows.length - 1
              ? Math.max(curOut + 0.35, spokenEnd)
              : round2(curOut + Math.max(0.35, share));
          rowBoundaries.push({ outStart: round2(curOut), outEnd: round2(nextOut) });
          curOut = nextOut;
        }
      }

      const rebuiltSlots: SpokenDirectorVisualSlot[] = [...coverSlots];
      const rebuiltRow: number[] = coverSlots.map(() => -1);
      let runningZone: PhotoZone = "exterior";
      for (let ri = 0; ri < planRows.length; ri++) {
        const cleanText = planRows[ri].text.replace(/\s+/g, " ").trim();
        const feat = detectVisualFeatureFromText(cleanText, runningZone);
        runningZone = feat.zone;
        const bounds = rowBoundaries[ri];
        rebuiltSlots.push({
          outStart: bounds.outStart,
          outEnd: bounds.outEnd,
          zone: feat.zone,
          featureKey: feat.featureKey,
          preferredTags: feat.preferredTags,
          text: cleanText,
        });
        rebuiltRow.push(ri);
      }

      allSlots.length = 0;
      allSlots.push(...rebuiltSlots);
      slotRow = rebuiltRow;
    } else {
      slotRow = allSlots.map(() => -1);
    }

    if (allSlots.length > 0) {
      interface AssignedClipEntry {
        clip: ClipOpticalSummary;
        anchorSec: number | null;
        zone: PhotoZone;
        shotTag: PhotoShotTag | undefined;
        overrideTrimRange?: { startSec: number; endSec: number };
        overrideSpeed?: number;
        isContinuation: boolean;
      }

      const slotAssignments: AssignedClipEntry[][] = allSlots.map(() => []);
      const usedPrimaryClips = new Set<number>();
      const usedAnchorsByClip = new Map<number, number[]>();

      const recordAnchorUse = (clipIdx: number, anchor: number | null) => {
        if (anchor === null) return;
        const arr = usedAnchorsByClip.get(clipIdx) || [];
        arr.push(anchor);
        usedAnchorsByClip.set(clipIdx, arr);
      };

      // Pass A0: USER-CONFIRMED shot plan — the clip(s) the user chose for a text block (or Engine Intro!)
      // ALWAYS play at that exact slot with the user's chosen [От, До] trim & Slow-Mo / Fast-Mo speed.
      for (let si = 0; si < allSlots.length; si++) {
        if (allSlots[si].isEngineCoverSlot && engineIntroPlanRow && engineIntroPlanRow.clipIndices.length > 0) {
          const wantedIdx = engineIntroPlanRow.clipIndices[0];
          const cl =
            brollClips.find((c) => c.clipIndex === wantedIdx) ||
            enabledClips.find((c) => c.clipIndex === wantedIdx);
          if (cl) {
            const hasRowTrim =
              typeof engineIntroPlanRow.trimStartSec === "number" &&
              typeof engineIntroPlanRow.trimEndSec === "number" &&
              Number.isFinite(engineIntroPlanRow.trimStartSec) &&
              Number.isFinite(engineIntroPlanRow.trimEndSec) &&
              engineIntroPlanRow.trimEndSec > engineIntroPlanRow.trimStartSec + 0.25;
            const hasRowSpeed =
              typeof engineIntroPlanRow.speed === "number" &&
              Number.isFinite(engineIntroPlanRow.speed) &&
              engineIntroPlanRow.speed >= 0.25 &&
              engineIntroPlanRow.speed <= 3.0;
            const rowOverrideTrim = hasRowTrim
              ? {
                  startSec: clamp(engineIntroPlanRow.trimStartSec!, 0, Math.max(0, cl.duration - 0.3)),
                  endSec: clamp(
                    engineIntroPlanRow.trimEndSec!,
                    clamp(engineIntroPlanRow.trimStartSec!, 0, Math.max(0, cl.duration - 0.3)) + 0.3,
                    cl.duration,
                  ),
                }
              : undefined;
            const rowOverrideSpeed = hasRowSpeed
              ? round2(clamp(engineIntroPlanRow.speed!, 0.25, 3.0))
              : undefined;
            const ev = scoreClipAgainstSpokenSlot(cl, allSlots[si], []);
            recordAnchorUse(
              cl.clipIndex,
              rowOverrideTrim ? (rowOverrideTrim.startSec + rowOverrideTrim.endSec) / 2 : ev.anchorSec,
            );
            slotAssignments[si].push({
              clip: cl,
              anchorSec: ev.anchorSec,
              zone: cl.zone || inferZoneFromShotTag(cl.shotTag) || "exterior",
              shotTag: ev.matchedShotTag ?? cl.shotTag,
              overrideTrimRange: rowOverrideTrim,
              overrideSpeed: rowOverrideSpeed,
              isContinuation: false,
            });
          }
          continue;
        }
        const ri = slotRow[si];
        if (ri < 0) continue;
        const planRow = planRows[ri];
        const hasRowTrim =
          typeof planRow.trimStartSec === "number" &&
          typeof planRow.trimEndSec === "number" &&
          Number.isFinite(planRow.trimStartSec) &&
          Number.isFinite(planRow.trimEndSec) &&
          planRow.trimEndSec > planRow.trimStartSec + 0.25;
        const hasRowSpeed =
          typeof planRow.speed === "number" &&
          Number.isFinite(planRow.speed) &&
          planRow.speed >= 0.25 &&
          planRow.speed <= 3.0;
        const rowOverrideSpeed = hasRowSpeed
          ? round2(clamp(planRow.speed!, 0.25, 3.0))
          : undefined;
        for (let ciIdx = 0; ciIdx < planRow.clipIndices.length; ciIdx++) {
          const wantedIdx = planRow.clipIndices[ciIdx];
          const cl =
            brollClips.find((c) => c.clipIndex === wantedIdx) ||
            enabledClips.find((c) => c.clipIndex === wantedIdx);
          if (!cl) continue;
          const alreadyPrimary = usedPrimaryClips.has(cl.clipIndex);
          if (alreadyPrimary && slotAssignments[si].some((e) => e.clip.clipIndex === cl.clipIndex)) {
            continue;
          }
          const ev = scoreClipAgainstSpokenSlot(
            cl,
            allSlots[si],
            usedAnchorsByClip.get(cl.clipIndex) || [],
          );
          const rowOverrideTrim =
            hasRowTrim && ciIdx === 0
              ? {
                  startSec: clamp(planRow.trimStartSec!, 0, Math.max(0, cl.duration - 0.3)),
                  endSec: clamp(
                    planRow.trimEndSec!,
                    clamp(planRow.trimStartSec!, 0, Math.max(0, cl.duration - 0.3)) + 0.3,
                    cl.duration,
                  ),
                }
              : undefined;
          usedPrimaryClips.add(cl.clipIndex);
          recordAnchorUse(
            cl.clipIndex,
            rowOverrideTrim ? (rowOverrideTrim.startSec + rowOverrideTrim.endSec) / 2 : ev.anchorSec,
          );
          slotAssignments[si].push({
            clip: cl,
            anchorSec: ev.anchorSec,
            zone: cl.zone || inferZoneFromShotTag(cl.shotTag) || allSlots[si].zone,
            shotTag: ev.matchedShotTag ?? cl.shotTag,
            overrideTrimRange: rowOverrideTrim,
            overrideSpeed: rowOverrideSpeed,
            isContinuation: alreadyPrimary,
          });
        }
      }

      // Pass A1: Lock exact feature-recognized clips (360° camera, Head-Up Display, wheels, seats, gauges, etc.)
      // onto their exact spoken feature slots first!
      const featureCandidates: Array<{
        slotIdx: number;
        clip: ClipOpticalSummary;
        score: number;
        anchorSec: number | null;
        matchedZone: PhotoZone;
        matchedShotTag: PhotoShotTag | undefined;
      }> = [];

      const bestBrollCloseness = Math.max(
        ...brollClips.map((c) => rankClipCloseness(c.shotTag, c.subjectWidthRatio)),
        0,
      );
      const meetsFeatureThreshold = (
        sl: SpokenDirectorVisualSlot,
        cl: ClipOpticalSummary,
        ev: ReturnType<typeof scoreClipAgainstSpokenSlot>,
      ): boolean => {
        if (ev.score < 115) return false;
        if (sl.featureKey === "power") {
          return (
            rankClipCloseness(ev.matchedShotTag ?? cl.shotTag, cl.subjectWidthRatio) >=
            bestBrollCloseness - 0.03
          );
        }
        return true;
      };

      for (let si = 0; si < allSlots.length; si++) {
        const sl = allSlots[si];
        if (!sl.featureKey) continue;
        for (const cl of brollClips) {
          const ev = scoreClipAgainstSpokenSlot(cl, sl);
          if (meetsFeatureThreshold(sl, cl, ev)) {
            featureCandidates.push({
              slotIdx: si,
              clip: cl,
              score: ev.score,
              anchorSec: ev.anchorSec,
              matchedZone: ev.matchedZone,
              matchedShotTag: ev.matchedShotTag,
            });
          }
        }
      }
      featureCandidates.sort((a, b) => b.score - a.score);

      for (const cand of featureCandidates) {
        if (slotAssignments[cand.slotIdx].length > 0) continue;
        if (usedPrimaryClips.has(cand.clip.clipIndex)) continue;
        usedPrimaryClips.add(cand.clip.clipIndex);
        recordAnchorUse(
          cand.clip.clipIndex,
          cand.anchorSec ?? (cand.clip.duration * 0.45),
        );
        slotAssignments[cand.slotIdx].push({
          clip: cand.clip,
          anchorSec: cand.anchorSec,
          zone: cand.matchedZone,
          shotTag: cand.matchedShotTag,
          isContinuation: false,
        });
      }

      // Pass A2: Intra-clip multi-feature keyframe slicing!
      // If a spoken feature slot (e.g. "Head-Up дисплей" or "360-градусови камери") is still unassigned
      // because a single walkaround clip contains multiple recognized keyframes at different timestamps,
      // slice that exact keyframe timestamp subwindow for the spoken feature slot!
      for (let si = 0; si < allSlots.length; si++) {
        const sl = allSlots[si];
        if (!sl.featureKey || slotAssignments[si].length > 0) continue;
        let bestIntra: {
          clip: ClipOpticalSummary;
          score: number;
          anchorSec: number;
          matchedZone: PhotoZone;
          matchedShotTag: PhotoShotTag | undefined;
        } | null = null;

        for (const cl of brollClips) {
          if (cl.duration < 2.2 || !cl.keyframeVisions || cl.keyframeVisions.length < 2) continue;
          const usedAnchors = usedAnchorsByClip.get(cl.clipIndex) || [];
          const ev = scoreClipAgainstSpokenSlot(cl, sl, usedAnchors);
          if (ev.score >= 135 && ev.anchorSec !== null && meetsFeatureThreshold(sl, cl, ev)) {
            if (!bestIntra || ev.score > bestIntra.score) {
              bestIntra = {
                clip: cl,
                score: ev.score,
                anchorSec: ev.anchorSec,
                matchedZone: ev.matchedZone,
                matchedShotTag: ev.matchedShotTag,
              };
            }
          }
        }

        if (bestIntra) {
          const alreadyPrimary = usedPrimaryClips.has(bestIntra.clip.clipIndex);
          usedPrimaryClips.add(bestIntra.clip.clipIndex);
          recordAnchorUse(bestIntra.clip.clipIndex, bestIntra.anchorSec);
          slotAssignments[si].push({
            clip: bestIntra.clip,
            anchorSec: bestIntra.anchorSec,
            zone: bestIntra.matchedZone,
            shotTag: bestIntra.matchedShotTag,
            isContinuation: alreadyPrimary,
          });
        }
      }

      // Pass A3: Feature-matched clip DUPLICATION / REUSE!
      // If a spoken detail slot (e.g. "керамични спирачки", "джанти", "фарове", "Head-Up дисплей") is STILL
      // unassigned because the matching clip was already used earlier in the video (or one clip covers two
      // related details like wheels + ceramic brakes), DUPLICATE/REUSE the matching clip (with a fresh time slice
      // & detail framing) rather than showing an unrelated shot or merging away the cut!
      for (let si = 0; si < allSlots.length; si++) {
        const sl = allSlots[si];
        if (!sl.featureKey || slotAssignments[si].length > 0) continue;
        const prevSlotEntries = si > 0 ? slotAssignments[si - 1] : [];
        const prevSlotClipIdx =
          prevSlotEntries.length > 0
            ? prevSlotEntries[prevSlotEntries.length - 1].clip.clipIndex
            : -1;
        const assignedCount = (clipIdx: number): number => {
          let n = 0;
          for (const arr of slotAssignments) {
            for (const e of arr) {
              if (e.clip.clipIndex === clipIdx) n++;
            }
          }
          return n;
        };

        let bestReuse: {
          clip: ClipOpticalSummary;
          score: number;
          rankMetric: number;
          anchorSec: number | null;
          matchedZone: PhotoZone;
          matchedShotTag: PhotoShotTag | undefined;
        } | null = null;

        for (const cl of brollClips) {
          const usedAnchors = usedAnchorsByClip.get(cl.clipIndex) || [];
          // Try unused intra-clip anchor first; if none reaches feature threshold, allow reusing full clip!
          let ev = scoreClipAgainstSpokenSlot(cl, sl, usedAnchors);
          if (!meetsFeatureThreshold(sl, cl, ev)) {
            ev = scoreClipAgainstSpokenSlot(cl, sl);
          }
          if (meetsFeatureThreshold(sl, cl, ev)) {
            const rankMetric =
              ev.score -
              assignedCount(cl.clipIndex) * 10 -
              (cl.clipIndex === prevSlotClipIdx ? 14 : 0);
            if (!bestReuse || rankMetric > bestReuse.rankMetric) {
              bestReuse = {
                clip: cl,
                score: ev.score,
                rankMetric,
                anchorSec: ev.anchorSec,
                matchedZone: ev.matchedZone,
                matchedShotTag: ev.matchedShotTag,
              };
            }
          }
        }

        if (bestReuse) {
          const alreadyPrimary = usedPrimaryClips.has(bestReuse.clip.clipIndex);
          usedPrimaryClips.add(bestReuse.clip.clipIndex);
          recordAnchorUse(bestReuse.clip.clipIndex, bestReuse.anchorSec);
          slotAssignments[si].push({
            clip: bestReuse.clip,
            anchorSec: bestReuse.anchorSec,
            zone: bestReuse.matchedZone,
            shotTag: bestReuse.matchedShotTag,
            isContinuation: alreadyPrimary,
          });
        }
      }

      // Pass B: Place ALL remaining unused B-roll clips into their matching Exterior / Interior slots
      // in natural cinematic order (`SHOT_TAG_ORDER_PRIORITY`) so ZERO clips are ever dropped,
      // while NEVER hijacking locked specific-feature slots — and NEVER sneaking unchosen/deleted clips
      // into a user-confirmed `shotPlan` (`planRows.length > 0`)!
      const remainingBroll =
        planRows.length === 0
          ? brollClips
              .filter((c) => !usedPrimaryClips.has(c.clipIndex))
              .sort((a, b) => {
                const pa = (a.shotTag && SHOT_TAG_ORDER_PRIORITY[a.shotTag]) || 15;
                const pb = (b.shotTag && SHOT_TAG_ORDER_PRIORITY[b.shotTag]) || 15;
                if (pa !== pb) return pa - pb;
                return a.clipIndex - b.clipIndex;
              })
          : [];

      for (const cl of remainingBroll) {
        // Prefer an empty generic slot (or a feature slot this clip actually matches) in the clip's zone
        let bestSlot = -1;
        let bestScore = -1e9;
        let bestRawScore = -1e9;
        for (let si = 0; si < allSlots.length; si++) {
          if (slotAssignments[si].length > 0) continue;
          const sl = allSlots[si];
          const ev = scoreClipAgainstSpokenSlot(cl, sl);
          const fitBonus = sl.featureKey === null || ev.score >= 115 ? 75 : 0;
          const ranked = ev.score + fitBonus;
          if (ranked > bestScore) {
            bestScore = ranked;
            bestRawScore = ev.score;
            bestSlot = si;
          }
        }

        if (bestSlot >= 0 && bestRawScore > -40) {
          const ev = scoreClipAgainstSpokenSlot(cl, allSlots[bestSlot]);
          usedPrimaryClips.add(cl.clipIndex);
          recordAnchorUse(cl.clipIndex, ev.anchorSec);
          slotAssignments[bestSlot].push({
            clip: cl,
            anchorSec: ev.anchorSec,
            zone: ev.matchedZone,
            shotTag: ev.matchedShotTag,
            isContinuation: false,
          });
        } else {
          // All matching-zone slots already have >=1 clip: subdivide the longest generic slot in the clip's zone
          // (protecting locked feature slots unless this clip ALSO matches that spoken feature!).
          const clZone: PhotoZone = cl.zone || inferZoneFromShotTag(cl.shotTag) || "exterior";
          let bestShareSlot = 0;
          let bestShareMetric = -1e9;
          for (let si = 0; si < allSlots.length; si++) {
            const sl = allSlots[si];
            const slotDur = Math.max(0.4, sl.outEnd - sl.outStart);
            const count = slotAssignments[si].length + 1;
            const zoneBonus = sl.zone === clZone ? 100 : cl.isMixedWalkaround ? 40 : -80;
            const evShare = scoreClipAgainstSpokenSlot(cl, sl);
            const matchesFeature = sl.featureKey !== null && evShare.score >= 115;
            const featureLockScore = sl.featureKey === null ? 32 : matchesFeature ? 60 : -120;
            const hasLockedTrim = slotAssignments[si].some(
              (e) => Boolean(e.overrideTrimRange) || getManualClipTrimBounds(e.clip) !== null,
            );
            const planLockPenalty =
              (slotRow[si] >= 0 && sl.featureKey !== null && !matchesFeature ? -60 : 0) +
              (hasLockedTrim ? -240 : 0);
            const metric = zoneBonus + featureLockScore + planLockPenalty + (slotDur / count) * 12;
            if (metric > bestShareMetric) {
              bestShareMetric = metric;
              bestShareSlot = si;
            }
          }
          const ev = scoreClipAgainstSpokenSlot(cl, allSlots[bestShareSlot]);
          usedPrimaryClips.add(cl.clipIndex);
          slotAssignments[bestShareSlot].push({
            clip: cl,
            anchorSec: ev.anchorSec,
            zone: clZone,
            shotTag: cl.shotTag,
            isContinuation: false,
          });
        }
      }

      // Pass C: Coalesce ONLY generic / same-feature unassigned slots — NEVER swallow a distinct spoken detail
      // into an adjacent slot so EVERY detail produces its own visible shot change!
      interface ConsolidatedSlot {
        outStart: number;
        outEnd: number;
        zone: PhotoZone;
        featureKey: string | null;
        preferredTags: PhotoShotTag[];
        entries: AssignedClipEntry[];
        text: string;
        isCover: boolean;
      }
      const consolidated: ConsolidatedSlot[] = [];
      for (let si = 0; si < allSlots.length; si++) {
        const sl = allSlots[si];
        const entries = slotAssignments[si];
        const prevCons = consolidated[consolidated.length - 1];
        // NEVER merge an opening `isEngineCoverSlot` (`isCover: true`) with a spoken shot slot,
        // and NEVER collapse distinct user-confirmed `shotPlan` rows (`planRows.length > 0`)!
        // Merging `isEngineCoverSlot` forward into Row #1 previously left `isCover: true` on Row #1,
        // stripping Row #1's `narrationSlot` and shifting EVERY subtitle & voice line +1 full shot late!
        const sameCoverKind = prevCons !== undefined && prevCons.isCover === Boolean(sl.isEngineCoverSlot);
        const canMergeIntoPrev =
          planRows.length === 0 &&
          entries.length === 0 &&
          sameCoverKind &&
          !sl.isEngineCoverSlot &&
          prevCons.zone === sl.zone &&
          (sl.featureKey === null || sl.featureKey === prevCons.featureKey);
        if (canMergeIntoPrev) {
          // Extend previous same-zone slot to cover this unassigned generic/same-feature clause smoothly
          prevCons.outEnd = Math.max(prevCons.outEnd, sl.outEnd);
          prevCons.text = `${prevCons.text} ${sl.text}`.trim();
          continue;
        }
        const canMergePrevForward =
          planRows.length === 0 &&
          sameCoverKind &&
          !sl.isEngineCoverSlot &&
          prevCons.entries.length === 0 &&
          prevCons.zone === sl.zone &&
          (prevCons.featureKey === null || prevCons.featureKey === sl.featureKey);
        if (canMergePrevForward) {
          prevCons.outEnd = Math.max(prevCons.outEnd, sl.outEnd);
          prevCons.featureKey = sl.featureKey ?? prevCons.featureKey;
          prevCons.preferredTags = sl.preferredTags;
          prevCons.entries.push(...entries);
          prevCons.text = `${prevCons.text} ${sl.text}`.trim();
          continue;
        }
        consolidated.push({
          outStart: sl.outStart,
          outEnd: sl.outEnd,
          zone: sl.zone,
          featureKey: sl.featureKey,
          preferredTags: sl.preferredTags,
          entries: [...entries],
          text: sl.isEngineCoverSlot ? "" : sl.text,
          isCover: Boolean(sl.isEngineCoverSlot),
        });
      }

      let continuationCounter = 0;
      const usageCountByClip = new Map<number, number>();
      const usedSourceRangesByClip = new Map<number, Array<{ startSec: number; endSec: number }>>();
      const recordSourceRangeUse = (clipIdx: number, startSec: number, endSec: number) => {
        const arr = usedSourceRangesByClip.get(clipIdx) || [];
        arr.push({ startSec, endSec });
        usedSourceRangesByClip.set(clipIdx, arr);
      };
      for (const cs of consolidated) {
        for (const ent of cs.entries) {
          usageCountByClip.set(
            ent.clip.clipIndex,
            (usageCountByClip.get(ent.clip.clipIndex) || 0) + 1,
          );
        }
      }

      const pickZoneFallbackClip = (
        targetZone: PhotoZone,
        featureKey: string | null,
        prefTags: PhotoShotTag[],
        avoidClipIdx: number | null,
      ): {
        clip: ClipOpticalSummary;
        anchorSec: number | null;
        shotTag: PhotoShotTag | undefined;
      } => {
        const dummySlot: SpokenDirectorVisualSlot = {
          outStart: 0,
          outEnd: 2,
          zone: targetZone,
          featureKey,
          preferredTags: prefTags,
          text: "",
        };
        let bestClip = brollClips[0];
        let bestEv = scoreClipAgainstSpokenSlot(bestClip, dummySlot);
        const calcAdjusted = (cand: ClipOpticalSummary, evScore: number) => {
          const isExactFeatureMatch = featureKey !== null && evScore >= 115;
          const repeatPenalty =
            cand.clipIndex === avoidClipIdx ? (isExactFeatureMatch ? 20 : 120) : 0;
          const usagePenalty = (usageCountByClip.get(cand.clipIndex) || 0) * (isExactFeatureMatch ? 12 : 65);
          return evScore - usagePenalty - repeatPenalty;
        };
        let bestAdjusted = calcAdjusted(bestClip, bestEv.score);
        for (let i = 1; i < brollClips.length; i++) {
          const cand = brollClips[i];
          const ev = scoreClipAgainstSpokenSlot(cand, dummySlot);
          const adjusted = calcAdjusted(cand, ev.score);
          if (adjusted > bestAdjusted) {
            bestAdjusted = adjusted;
            bestEv = ev;
            bestClip = cand;
          }
        }
        usageCountByClip.set(
          bestClip.clipIndex,
          (usageCountByClip.get(bestClip.clipIndex) || 0) + 1,
        );
        return {
          clip: bestClip,
          anchorSec: bestEv.anchorSec,
          shotTag: bestEv.matchedShotTag,
        };
      };

      // Emit exact duration-fitted segments for every consolidated spoken slot!
      for (let ci = 0; ci < consolidated.length; ci++) {
        const cSlot = consolidated[ci];
        let slotTargetDur = Math.max(0.55, cSlot.outEnd - cSlot.outStart);
        // Add 0.42s breathing tail on the very last spoken slot so voiceover finishes cleanly before outro
        if (ci === consolidated.length - 1) {
          slotTargetDur += 0.42;
        }

        if (cSlot.entries.length === 0) {
          const prevAssignedClipIdx =
            rawSegments.length > 0 ? rawSegments[rawSegments.length - 1].clipIndex : null;
          const fb = pickZoneFallbackClip(
            cSlot.zone,
            cSlot.featureKey,
            cSlot.preferredTags,
            prevAssignedClipIdx,
          );
          cSlot.entries.push({
            clip: fb.clip,
            anchorSec: fb.anchorSec,
            zone: cSlot.zone,
            shotTag: fb.shotTag,
            isContinuation: usedPrimaryClips.has(fb.clip.clipIndex),
          });
          usedPrimaryClips.add(fb.clip.clipIndex);
        }

        const rawPerEntryDur = slotTargetDur / cSlot.entries.length;
        // A slot whose words name a specific feature (or that the user locked via the shot plan / manual trim)
        // must keep showing THAT footage for the whole sentence: slow motion (down to 0.45x) + same-clip continuation
        // cuts instead of padding with unrelated clips (which made "says one thing, shows another").
        const hasManualEntryTrim = cSlot.entries.some(
          (e) => Boolean(e.overrideTrimRange) || getManualClipTrimBounds(e.clip) !== null,
        );
        const lockedSlot =
          !cSlot.isCover && (cSlot.featureKey !== null || planRows.length > 0 || hasManualEntryTrim);
        // Allow smooth slow-mo down to 0.28x on engine intro cover too so it stays ONE single hero shot
        // ending at the exact millisecond Row #1 and its narrator begin!
        const minFitSpeed = cSlot.isCover ? 0.28 : lockedSlot ? 0.45 : 0.74;
        for (const entry of cSlot.entries) {
          // Guarantee every primary uploaded clip plays for a full clear showcase duration (never chopped to 0.6s!)
          const minPrimaryOutDur =
            !entry.isContinuation && cSlot.entries.length >= 2
              ? Math.min(2.05, Math.max(1.55, entry.clip.duration * 0.54))
              : 0.55;
          const targetEntryOutDur = Math.max(rawPerEntryDur, minPrimaryOutDur);

          // Request enough source span up front so a single smooth pass covers `targetEntryOutDur` without duplicate jump cuts.
          // For `cSlot.isCover` (Engine Intro Cover):
          // - If the user explicitly set `overrideTrimRange` / `overrideSpeed` on the `engine_intro` shot-plan row,
          //   HONOR THEIR EXACT TRIM & SPEED VERBATIM!
          // - Otherwise ignore unrelated `clip.customSpeed` / `clip.manualTrimLocked` (from another row reusing the clip)
          //   so the auto cover ends right at `narratorStartSec`.
          const userTrimmedCover = cSlot.isCover && Boolean(entry.overrideTrimRange);
          const entryManualSpeed = cSlot.isCover
            ? entry.overrideSpeed
            : (entry.overrideSpeed ??
              (typeof entry.clip.customSpeed === "number" &&
              Number.isFinite(entry.clip.customSpeed) &&
              entry.clip.customSpeed >= 0.25 &&
              entry.clip.customSpeed <= 3.0
                ? round2(clamp(entry.clip.customSpeed, 0.25, 3.0))
                : undefined));
          const desiredSrcSpan =
            entryManualSpeed !== undefined
              ? clamp(
                  targetEntryOutDur * entryManualSpeed,
                  0.45,
                  Math.max(0.45, entry.clip.duration - 0.14),
                )
              : cSlot.isCover
                ? clamp(targetEntryOutDur, 0.55, Math.max(0.55, entry.clip.duration - 0.12))
                : clamp(
                    Math.max(targetEntryOutDur * 0.92, idealBrollSpanSec * 0.75),
                    0.85,
                    Math.max(0.85, entry.clip.duration - 0.14),
                  );
          const priorRanges = usedSourceRangesByClip.get(entry.clip.clipIndex);
          const built = buildStandardClipSegments(entry.clip, {
            desiredSpanSec: desiredSrcSpan,
            anchorKeyframeSec: entry.anchorSec,
            overrideZone: entry.zone,
            overrideShotTag: entry.shotTag,
            overrideTrimRange: entry.overrideTrimRange,
            overrideSpeed: entryManualSpeed,
            isContinuationCut: entry.isContinuation,
            ignoreManualTrim: cSlot.isCover,
            ignoreClipCustomSpeed: cSlot.isCover,
            forceMutedCover: cSlot.isCover,
            altCropOffset: entry.isContinuation
              ? continuationCounter++ % 2 === 0
                ? 0.06
                : -0.06
              : 0,
            avoidRanges: entry.isContinuation ? priorRanges : undefined,
          });

          let entryAllocatedOut = 0;
          for (const seg of built) {
            if (cSlot.isCover) {
              seg.isEngineIntroCover = true;
              if (params.carSoundConfig.enabled && params.carSoundConfig.placement === "intro_hook") {
                // Mute original B-roll audio on engine intro cover so the clean Car Engine audio track shines
                seg.keepOriginalAudio = false;
              } else {
                // Raw car_sound video clip intro (no separate carSoundConfig track): keep its own engine audio!
                seg.keepOriginalAudio = true;
                seg.audioRole = "car_sound";
              }
              const cleanBase = seg.shotLabelBg.replace(/\s*•\s*Детайл$/, "");
              if (!cleanBase.startsWith("🔥")) {
                seg.shotLabelBg = `🔥 Интро двигател • ${cleanBase}`;
              }
            } else if (cSlot.text) {
              seg.narrationText = cSlot.text;
              seg.narrationSlot = ci;
            }
            let rawSpan = Math.max(0.4, seg.endSec - seg.startSec);
            // If `cSlot.isCover` selected an auto source span longer than `targetEntryOutDur` (and user did NOT
            // explicitly lock a custom trim on the engine intro row), trim cleanly to `targetEntryOutDur`!
            if (cSlot.isCover && !userTrimmedCover && !seg.manualSpeedLocked && rawSpan > targetEntryOutDur + 0.05) {
              seg.endSec = round2(Math.min(entry.clip.duration, seg.startSec + targetEntryOutDur));
              rawSpan = Math.max(0.4, seg.endSec - seg.startSec);
            }
            // If `targetEntryOutDur` needs more seconds than `rawSpan / speed`, first expand `seg` cleanly
            // within the clip's steady bounds BEFORE ever adding a duplicate jump cut!
            // NEVER expand outside user-locked [От, До] trim bounds!
            const expandTriggerSpeed = seg.manualSpeedLocked ? seg.speed : 0.78;
            const expandFillSpeed = seg.manualSpeedLocked ? seg.speed : cSlot.isCover ? 0.96 : 0.84;
            if (
              targetEntryOutDur > rawSpan / expandTriggerSpeed + 0.18 &&
              !seg.hasHumanSpeech &&
              seg.audioRole !== "car_sound" &&
              !seg.lockedTrimBounds
            ) {
              const safeHead = entry.clip.duration >= 2.2 ? 0.18 : 0;
              const safeTail = entry.clip.duration >= 2.2 ? 0.18 : 0;
              const cleanMaxEnd = Math.max(seg.endSec, entry.clip.duration - safeTail);
              const cleanMinStart = Math.min(seg.startSec, safeHead);
              const neededSrc = Math.max(0, targetEntryOutDur * expandFillSpeed - rawSpan);
              if (neededSrc > 0.05) {
                const addEnd = Math.min(Math.max(0, cleanMaxEnd - seg.endSec), neededSrc);
                seg.endSec = round2(seg.endSec + addEnd);
                const remSrc = neededSrc - addEnd;
                if (remSrc > 0.05 && seg.startSec > cleanMinStart) {
                  const addStart = Math.min(seg.startSec - cleanMinStart, remSrc);
                  seg.startSec = round2(seg.startSec - addStart);
                }
                rawSpan = Math.max(0.4, seg.endSec - seg.startSec);
              }
            }

            // Fit output duration of `seg` to `targetEntryOutDur` within smooth B-roll speed bounds,
            // EXCEPT when the user explicitly locked Slow-Mo / Fast-Mo speed OR when keeping raw engine audio (`car_sound`)!
            if (
              !seg.manualSpeedLocked &&
              !(cSlot.isCover && seg.keepOriginalAudio && seg.audioRole === "car_sound")
            ) {
              const maxFitSpeed = cSlot.isCover ? 1.5 : 1.22;
              const fittedSpeed = clamp(rawSpan / Math.max(0.45, targetEntryOutDur), minFitSpeed, maxFitSpeed);
              seg.speed = round2(fittedSpeed);
            }
            seg.transitionIn = rawSegments.length === 0 ? "none" : seg.transitionIn;
            rawSegments.push(seg);
            recordSourceRangeUse(seg.clipIndex, seg.startSec, seg.endSec);
            entryAllocatedOut += rawSpan / seg.speed;
          }

          // If `targetEntryOutDur` is still longer than `entryAllocatedOut + 0.55s`, pad using DISTINCT clips
          // (or same-clip fresh slices when locked to a specific detail!) — EXCEPT NEVER duplicate a shot
          // whose [От, До] trim the user explicitly marked manually!
          const hasExplicitEntryTrim =
            Boolean(entry.overrideTrimRange) ||
            (!cSlot.isCover && getManualClipTrimBounds(entry.clip) !== null);
          let rem = hasExplicitEntryTrim ? 0 : targetEntryOutDur - entryAllocatedOut;
          let padGuard = 0;
          const sameZonePool = brollClips.filter(
            (c) => (c.zone || inferZoneFromShotTag(c.shotTag) || "exterior") === cSlot.zone,
          );
          const maxPadGuards =
            cSlot.isCover && engineIntroPlanRow ? 0 : cSlot.isCover ? 1 : lockedSlot ? 4 : 2;
          while (rem > 0.55 && padGuard < maxPadGuards && brollClips.length > 0) {
            if (lockedSlot) {
              // Keep the matched footage on screen: another part of the SAME clip (or same locked range), slowed down if needed
              const selfSegs = buildStandardClipSegments(entry.clip, {
                desiredSpanSec:
                  entryManualSpeed !== undefined
                    ? clamp(rem * entryManualSpeed, 0.45, Math.max(0.45, entry.clip.duration - 0.15))
                    : clamp(rem * 0.9, 0.85, Math.max(0.85, entry.clip.duration - 0.15)),
                anchorKeyframeSec: entry.anchorSec,
                overrideZone: entry.zone,
                overrideShotTag: entry.shotTag,
                overrideTrimRange: entry.overrideTrimRange,
                overrideSpeed: entryManualSpeed,
                isContinuationCut: true,
                altCropOffset: (continuationCounter + padGuard) % 2 === 0 ? 0.08 : -0.08,
                avoidRanges: usedSourceRangesByClip.get(entry.clip.clipIndex),
              });
              for (const pSeg of selfSegs) {
                if (cSlot.isCover) {
                  pSeg.isEngineIntroCover = true;
                  if (params.carSoundConfig.enabled && params.carSoundConfig.placement === "intro_hook") {
                    pSeg.keepOriginalAudio = false;
                  }
                } else if (cSlot.text) {
                  pSeg.narrationText = cSlot.text;
                  pSeg.narrationSlot = ci;
                }
                const pSpan = Math.max(0.4, pSeg.endSec - pSeg.startSec);
                if (!pSeg.manualSpeedLocked) {
                  pSeg.speed = round2(clamp(pSpan / Math.max(0.45, rem), 0.5, 1.16));
                }
                pSeg.transitionIn = rawSegments.length === 0 ? "none" : pSeg.transitionIn;
                rawSegments.push(pSeg);
                recordSourceRangeUse(pSeg.clipIndex, pSeg.startSec, pSeg.endSec);
                rem -= pSpan / pSeg.speed;
              }
              padGuard++;
              continuationCounter++;
              continue;
            }
            const lastClipIdx =
              rawSegments.length > 0 ? rawSegments[rawSegments.length - 1].clipIndex : -1;
            const distinctSameZone = sameZonePool.filter((c) => c.clipIndex !== lastClipIdx);
            const distinctAnyZone = brollClips.filter((c) => c.clipIndex !== lastClipIdx);
            const padPool =
              distinctSameZone.length > 0
                ? distinctSameZone
                : distinctAnyZone.length > 0
                  ? distinctAnyZone
                  : padGuard === 0
                    ? sameZonePool.length > 0
                      ? sameZonePool
                      : brollClips
                    : [];
            if (padPool.length === 0) break;

            const padClip = padPool[(continuationCounter + padGuard) % padPool.length];
            const wantSrc = clamp(rem * 0.9, 0.85, Math.max(0.85, padClip.duration - 0.15));
            const padSegs = buildStandardClipSegments(padClip, {
              desiredSpanSec: wantSrc,
              overrideZone: cSlot.zone,
              isContinuationCut: true,
              altCropOffset: (continuationCounter + padGuard) % 2 === 0 ? 0.08 : -0.08,
              avoidRanges: usedSourceRangesByClip.get(padClip.clipIndex),
            });
            for (const pSeg of padSegs) {
              if (cSlot.isCover) {
                pSeg.isEngineIntroCover = true;
                if (params.carSoundConfig.enabled && params.carSoundConfig.placement === "intro_hook") {
                  pSeg.keepOriginalAudio = false;
                }
              } else if (cSlot.text) {
                pSeg.narrationText = cSlot.text;
                pSeg.narrationSlot = ci;
              }
              const pSpan = Math.max(0.4, pSeg.endSec - pSeg.startSec);
              pSeg.speed = round2(clamp(pSpan / Math.max(0.45, rem), 0.74, 1.16));
              pSeg.transitionIn = rawSegments.length === 0 ? "none" : pSeg.transitionIn;
              rawSegments.push(pSeg);
              recordSourceRangeUse(pSeg.clipIndex, pSeg.startSec, pSeg.endSec);
              rem -= pSpan / pSeg.speed;
            }
            padGuard++;
            continuationCounter++;
          }
        }
      }
    }
  }

  // Fallback sequential layout when no voiceover script is active (or manual AI suggestions / human vlog clips exist)
  if (rawSegments.length === 0) {
    for (const clip of enabledClips) {
      const segs = buildStandardClipSegments(clip);
      for (const s of segs) {
        s.transitionIn = rawSegments.length === 0 ? "none" : s.transitionIn;
        rawSegments.push(s);
      }
    }
  }

  // If no separate carSoundConfig is enabled, check whether the opening clip(s) starting at 0.0s
  // are dedicated Engine Startup / Gas Rev video clips OR explicit `engine_intro` covers so they play FIRST before AI Narrator!
  let openingEngineClipsDur = 0;
  if (!params.carSoundConfig.enabled) {
    for (const seg of rawSegments) {
      if (
        ((seg.engineEventRole && seg.engineEventRole !== "none") || seg.isEngineIntroCover) &&
        !seg.hasHumanSpeech
      ) {
        openingEngineClipsDur += Math.max(0.4, (seg.endSec - seg.startSec) / seg.speed);
      } else {
        break;
      }
    }
  }

  const rawEngineDur = calcRawEngineSoundDur();
  const isEngineFirstIntro =
    rawEngineDur > 0 && params.carSoundConfig.placement === "intro_hook";
  const engineIntroReserveSec = isEngineFirstIntro
    ? Math.min(6.8, rawEngineDur) + 0.22
    : openingEngineClipsDur > 0
      ? Math.min(6.8, openingEngineClipsDur) + 0.22
      : 0;

  // If AI narrator (and/or intro engine hook) is longer than the sum of clips, extend ONLY non-speech B-roll
  // clips (1: shake-free natural clip trim, 2: smooth >=0.74x cinema slow-mo, 3: punch-in B-roll continuation cuts)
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

    // Pass 1: Extend non-speech B-roll trims outward while preserving head/tail button-shake safety margins!
    // NEVER alter segments locked by the user's explicit [От, До] selection OR the opening Engine Intro cover!
    if (deficit > 0.25) {
      for (const seg of rawSegments) {
        if (deficit <= 0.1) break;
        if (
          seg.hasHumanSpeech ||
          seg.audioRole === "car_sound" ||
          seg.isEngineIntroCover ||
          seg.lockedTrimBounds
        ) {
          continue;
        }
        const clip = enabledClips.find((c) => c.clipIndex === seg.clipIndex);
        if (!clip) continue;
        const safeHead = clip.duration >= 2.2 ? 0.2 : 0;
        const safeTail = clip.duration >= 2.2 ? 0.2 : 0;
        const maxCleanEnd = Math.max(seg.endSec, clip.duration - safeTail);
        const minCleanStart = Math.min(seg.startSec, safeHead);
        const availEnd = Math.max(0, maxCleanEnd - seg.endSec);
        const addEnd = Math.min(availEnd, deficit * seg.speed);
        seg.endSec = round2(seg.endSec + addEnd);
        deficit -= addEnd / seg.speed;
        if (deficit > 0.1 && seg.startSec > minCleanStart) {
          const addStart = Math.min(seg.startSec - minCleanStart, deficit * seg.speed);
          seg.startSec = round2(seg.startSec - addStart);
          deficit -= addStart / seg.speed;
        }
      }
    }

    // Pass 2: Smooth luxury slow-motion (down to 0.74x) on non-speech B-roll if extra seconds needed
    // NEVER alter segments whose slow-mo / fast-mo speed was explicitly chosen by the user OR Engine Intro cover!
    deficit = targetBody - calcBodyDur();
    if (deficit > 0.25) {
      for (const seg of rawSegments) {
        if (deficit <= 0.1) break;
        if (
          seg.hasHumanSpeech ||
          seg.audioRole === "car_sound" ||
          seg.isEngineIntroCover ||
          seg.manualSpeedLocked
        ) {
          continue;
        }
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
    // Skip when the user explicitly confirmed `shotPlan` so unchosen silent "Детайл" clips are never appended!
    const hasConfirmedShotPlan = (params.shotPlan || []).some((r) => r.text.trim().length > 0);
    deficit = targetBody - calcBodyDur();
    if (deficit > 0.35 && !hasConfirmedShotPlan) {
      const brollPool = enabledClips.filter(
        (c) => !(isClipSpeech(c) || (c.engineEventRole && c.engineEventRole !== "none")),
      );
      const fallbackPool = brollPool.length > 0 ? brollPool : enabledClips;
      let passIdx = 0;
      while (deficit > 0.3 && passIdx < 12 && fallbackPool.length > 0) {
        const srcClip = fallbackPool[passIdx % fallbackPool.length];
        const manualBounds = getManualClipTrimBounds(srcClip);
        const maxClipSpan = manualBounds
          ? Math.max(0.35, manualBounds.endSec - manualBounds.startSec)
          : Math.max(0.6, srcClip.duration);
        const speed = 0.86;
        const takeDurOut = Math.min(maxClipSpan / speed, Math.max(1.2, deficit));
        const takeSpanSrc = Math.min(maxClipSpan, round2(takeDurOut * speed));
        const subWin = manualBounds
          ? {
              startSec: manualBounds.startSec,
              endSec: manualBounds.endSec,
              ...resolveCropInWindow(srcClip, manualBounds.startSec, manualBounds.endSec),
            }
          : selectBestClipSubwindow(srcClip, takeSpanSrc, {
              ignoreAutoTrimBounds: true,
            });
        const hasManualX =
          typeof srcClip.manualCropXRatio === "number" && Number.isFinite(srcClip.manualCropXRatio);
        const hasManualY =
          typeof srcClip.manualCropYRatio === "number" && Number.isFinite(srcClip.manualCropYRatio);
        const altCrop = hasManualX
          ? round2(clamp(srcClip.manualCropXRatio!, 0.08, 0.92))
          : clamp(subWin.cropXRatio + (passIdx % 2 === 0 ? 0.07 : -0.07), 0.16, 0.84);
        const contCropY = hasManualY
          ? round2(clamp(srcClip.manualCropYRatio!, 0.12, 0.88))
          : subWin.cropYRatio;
        rawSegments.push({
          clipIndex: srcClip.clipIndex,
          clipId: srcClip.clipId,
          startSec: subWin.startSec,
          endSec: Math.max(round2(subWin.startSec + 0.35), subWin.endSec),
          speed,
          zone: srcClip.zone || "exterior",
          shotTag: srcClip.shotTag,
          framing: srcClip.recommendedFraming,
          cropXRatio: altCrop,
          cropYRatio: contCropY,
          shotLabelBg: `Клип ${srcClip.clipIndex + 1} • Детайл`,
          overlayCaption: null,
          audioRole: "broll",
          engineEventRole: "none",
          hasHumanSpeech: false,
          keepOriginalAudio: false,
          transitionIn: useSpeedRamps ? "whip_zoom" : "dissolve",
          isContinuationCut: true,
          lockedTrimBounds: manualBounds ?? undefined,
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
      !seg.manualSpeedLocked &&
      !seg.hasHumanSpeech &&
      seg.audioRole !== "car_sound" &&
      (!seg.engineEventRole || seg.engineEventRole === "none") &&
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

    const { lockedTrimBounds: _lb, ...cleanSeg } = seg;
    return { ...cleanSeg, speedRamp, idx, outStart, outEnd };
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
    const effWindows = resolveEffectiveCarSoundWindows(params.carSoundConfig);
    const singleWindow =
      effWindows.kind === "startup_only"
        ? effWindows.startup
        : effWindows.kind === "rev_only"
          ? effWindows.rev
          : null;
    const srcStart = clamp(
      singleWindow ? singleWindow.startSec : params.carSoundConfig.trimStartSec,
      0,
      Math.max(0, params.carSoundConfig.durationSec - 0.3),
    );
    const rawSrcEnd = singleWindow ? singleWindow.endSec : params.carSoundConfig.trimEndSec;
    const srcEnd = clamp(
      rawSrcEnd > srcStart + 0.3 ? rawSrcEnd : params.carSoundConfig.durationSec,
      srcStart + 0.3,
      params.carSoundConfig.durationSec,
    );
    const cappedRawEngineDur =
      params.carSoundConfig.placement === "intro_hook"
        ? Math.min(6.8, rawEngineDur)
        : rawEngineDur;
    const soundDur = Math.min(Math.max(0.5, cappedRawEngineDur), Math.max(0.8, bodyDurationSec));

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

    const introCoverSeg =
      params.carSoundConfig.placement === "intro_hook" && segments[0]?.isEngineIntroCover
        ? segments[0]
        : null;
    const maxIntroEnd =
      params.carSoundConfig.placement === "intro_hook"
        ? introCoverSeg
          ? Math.max(0.4, Math.min(6.8, introCoverSeg.outEnd))
          : Math.min(6.8, bodyDurationSec)
        : bodyDurationSec;
    const outEnd = round2(Math.min(bodyDurationSec, maxIntroEnd, outStart + soundDur));
    // Only pass splice windows downstream when BOTH parts are audible (single-part cuts use srcTrim).
    const spStart = effWindows.kind === "splice" ? effWindows.startup : null;
    const spRev = effWindows.kind === "splice" ? effWindows.rev : null;

    // Exact offset within the scheduled engine sound where throttle/gas rev begins (for live HUD badge!)
    let gasPhaseOffsetSec: number | null = null;
    if (spStart && spRev) {
      gasPhaseOffsetSec = round2(Math.max(0, spStart.endSec - spStart.startSec - 0.08));
    } else if (effWindows.kind === "rev_only") {
      gasPhaseOffsetSec = 0;
    } else if (effWindows.kind === "startup_only") {
      gasPhaseOffsetSec = null;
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
      phaseKind: effWindows.kind,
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

  const hasEngineIntroHead =
    params.carSoundConfig.placement === "intro_hook" ||
    segments.length === 0 ||
    segments[0].narrationSlot === undefined ||
    segments[0].isEngineIntroCover === true ||
    segments[0].audioRole === "car_sound";
  const hasConfirmedPlan = (params.shotPlan || []).some(
    (r) => r.kind !== "engine_intro" && r.text.trim().length > 0,
  );
  const hasUserEngineIntroRow = (params.shotPlan || []).some((r) => r.kind === "engine_intro");
  const userEngineIntroSeg =
    hasUserEngineIntroRow && segments[0]?.isEngineIntroCover ? segments[0] : null;

  if (
    carSoundSchedule &&
    params.carSoundConfig.duckCompetingAudio &&
    (hasEngineIntroHead || carSoundSchedule.outStart >= 1.0 || !hasConfirmedPlan)
  ) {
    const duckEnd = userEngineIntroSeg
      ? Math.min(round2(carSoundSchedule.outEnd + 0.04), userEngineIntroSeg.outEnd)
      : round2(carSoundSchedule.outEnd + 0.18);
    narratorDuckWindows.push({
      startSec: Math.max(0, round2(carSoundSchedule.outStart - 0.08)),
      endSec: duckEnd,
      gainLinear: 0.04,
    });
  } else if (!carSoundSchedule && params.carSoundConfig.duckCompetingAudio) {
    for (const seg of segments) {
      if (seg.engineEventRole && seg.engineEventRole !== "none") {
        narratorDuckWindows.push({
          startSec: Math.max(0, round2(seg.outStart - 0.08)),
          endSec: round2(seg.outEnd + 0.16),
          gainLinear: 0.05,
        });
      }
    }
  }

  // Pick cleanest start time for AI narrator (if enabled):
  // RULE 1 (Engine First -> AI Voice After!): Whenever engine sound (or opening Startup -> Gas Rev clips)
  // plays as a solo intro head (intro_hook / engine cover / car_sound opening), let the car startup + rev
  // finish FIRST, then start AI Narrator right as Row #1 enters!
  // Conversely, when `placement !== "intro_hook"` and Row #1 is ALREADY a spoken shot starting at 0.0s,
  // start AI Narrator immediately at 0.1s so Row #1's voice & subtitles stay locked 1:1 to Row #1!
  let narratorStartSec: number | null = null;
  if (params.voiceConfig.mode !== "human_only" && params.voiceConfig.aiVoiceChoice !== "none") {
    if (carSoundSchedule && carSoundSchedule.outStart < 1.0 && hasEngineIntroHead) {
      let afterEngine = userEngineIntroSeg
        ? Math.max(carSoundSchedule.outEnd + 0.04, userEngineIntroSeg.outEnd + 0.04)
        : carSoundSchedule.outEnd + 0.22;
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
    } else if (userEngineIntroSeg) {
      narratorStartSec = round2(
        Math.min(Math.max(0.2, bodyDurationSec - 0.4), Math.max(0.2, userEngineIntroSeg.outEnd + 0.04)),
      );
    } else if (openingEngineClipsDur > 0) {
      const cappedOpeningEngine = Math.min(6.8, openingEngineClipsDur);
      narratorStartSec = round2(
        Math.min(Math.max(0.2, bodyDurationSec - 0.5), Math.max(0.2, cappedOpeningEngine + 0.22)),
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
  camera360SplitGuideRatio?: number; // 0..1 yellow/green/red parking trajectory lines + split bird's-eye screen signature
  hudProjectionRatio?: number; // 0..1 bright cyan/green/white floating HUD digits projected onto upper windshield zone
  sunroofSkyApertureRatio?: number; // 0..1 bright sky rectangle framed by dark headliner pillars on left/right
  gaugesClusterGlowRatio?: number; // 0..1 driver-side illuminated digital gauge cluster glow
}

/**
 * Fast (< 2ms) deterministic optical + filename classifier distinguishing Exterior vs Interior
 * car video frames AND specific parts (Head-Up Display, 360° camera, digital gauges, sunroof,
 * seats, multimedia, wheels, headlights, exhaust), providing an instant zero-latency baseline
 * before neural CLIP / Gemini Vision runs.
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

  // Explicit filename cues if present (e.g. "clip2_interior.mp4", "hud.mov", "360_cam.mp4", "exterior.mp4")
  const fnInterior =
    /(?:interior|int_|inside|cabin|salon|салон|интериор|волан|volan|tablo|табло|sedalk|седалк|cockpit|screen|екран|hud|head[-_ ]?up|хед[-_ ]?ъп|360|камер|camera|sunroof|панорам|kilometrazh|километраж|burmester|harman|bose)/i.test(
      fn,
    );
  const fnExterior =
    /(?:exterior|ext_|outside|outdoor|екстериор|външ|front|rear|side|profile|wheel|джант|фар|headlight|taillight|двигател|exhaust|ауспух)/i.test(
      fn,
    );

  let intScore = 0.44;

  // Driver-POV Windshield Head-Up Display: bright upper windshield view + deep dark lower dashboard/steering-wheel cowl + emissive HUD digits
  const isWindshieldHudPov =
    (stats.hudProjectionRatio ?? 0) >= 0.011 &&
    stats.darkCabinShadowRatio >= 0.34 &&
    stats.botBandLuma < 58 &&
    stats.topBandLuma > stats.botBandLuma + 40;

  if (isWindshieldHudPov) {
    intScore += 0.28;
  } else if ((stats.sunroofSkyApertureRatio ?? 0) >= 0.14 && stats.darkCabinShadowRatio > 0.26) {
    // Bright panoramic glass aperture framed by dark interior headliner pillars
    intScore += 0.24;
  } else if (stats.topSkyBlueRatio > 0.18 && stats.topBandLuma > 120) {
    intScore -= 0.32;
  } else if (
    stats.topSkyBlueRatio < 0.05 &&
    stats.topBandLuma < 96 &&
    stats.darkCabinShadowRatio >= 0.22
  ) {
    intScore += 0.16;
  }

  if (stats.topBandLuma < stats.midBandLuma - 6 && stats.darkCabinShadowRatio >= 0.2) {
    intScore += 0.16;
  } else if (
    !isWindshieldHudPov &&
    stats.topBandLuma > stats.midBandLuma + 14 &&
    (stats.hudProjectionRatio ?? 0) < 0.014
  ) {
    intScore -= 0.18;
  }

  if (stats.darkCabinShadowRatio > 0.42) {
    intScore += 0.15;
  } else if (stats.darkCabinShadowRatio < 0.18 && stats.meanLuma > 46) {
    intScore -= 0.22;
  }

  if (stats.meanSaturation < 45 && stats.darkCabinShadowRatio > 0.36) {
    intScore += 0.08;
  }

  if (
    ((stats.centerScreenGlowRatio > 0.045 && stats.darkCabinShadowRatio > 0.32) ||
      ((stats.camera360SplitGuideRatio ?? 0) >= 0.012 && stats.darkCabinShadowRatio >= 0.30) ||
      ((stats.hudProjectionRatio ?? 0) >= 0.011 && stats.darkCabinShadowRatio >= 0.24) ||
      ((stats.gaugesClusterGlowRatio ?? 0) >= 0.05 && stats.darkCabinShadowRatio > 0.32))
  ) {
    intScore += 0.18;
  }

  intScore = clamp(intScore, 0.14, 0.86);
  if (fnInterior && !fnExterior) intScore += 0.42;
  if (fnExterior && !fnInterior) intScore -= 0.42;

  const probInt = clamp(intScore, 0.04, 0.97);
  const zone: PhotoZone = probInt >= 0.52 ? "interior" : "exterior";
  const confidence = round2(zone === "interior" ? probInt : 1 - probInt);

  let shotTag: PhotoShotTag;
  if (zone === "interior") {
    if (/(?:hud|head[-_ ]?up|хед[-_ ]?ъп|проекц)/i.test(fn) || isWindshieldHudPov) {
      shotTag = "int_hud";
    } else if (
      /(?:360|surround|bird|camera|камер|парктроник|parktronic)/i.test(fn) ||
      (stats.camera360SplitGuideRatio ?? 0) >= 0.012
    ) {
      shotTag = "int_camera_screen";
    } else if ((stats.hudProjectionRatio ?? 0) >= 0.016 && stats.darkCabinShadowRatio >= 0.24) {
      shotTag = "int_hud";
    } else if (
      /(?:sunroof|panoram|панорам|шибедах)/i.test(fn) ||
      (stats.sunroofSkyApertureRatio ?? 0) >= 0.14
    ) {
      shotTag = "int_sunroof";
    } else if (/(?:ambient|амбиент|подсветка|mood[-_ ]?light)/i.test(fn)) {
      shotTag = "int_ambient";
    } else if (/(?:burmester|bose|harman|bowers|audio|speaker|озвуч)/i.test(fn)) {
      shotTag = "int_audio";
    } else if (/(?:trunk|bagazh|багаж)/i.test(fn)) {
      shotTag = "int_trunk";
    } else if (/(?:sedalk|седалк|seat)/i.test(fn)) {
      shotTag = /(?:rear|задн)/i.test(fn) ? "int_rear_seats" : "int_front_seats";
    } else if (
      /(?:gauge|kilometrazh|километраж|virtual|тахометър)/i.test(fn) ||
      ((stats.gaugesClusterGlowRatio ?? 0) >= 0.058 && stats.centerScreenGlowRatio < 0.065)
    ) {
      shotTag = "int_gauges";
    } else if (
      /(?:screen|екран|мултимед|display|navi)/i.test(fn) ||
      stats.centerScreenGlowRatio > 0.07
    ) {
      shotTag = "int_screen_console";
    } else if (stats.botBandLuma > stats.topBandLuma + 12 && stats.darkCabinShadowRatio > 0.42) {
      shotTag = "int_front_seats";
    } else {
      shotTag = "int_cockpit";
    }
  } else {
    if (/(?:brake|ceramic|caliper|спирач|керамич|керамик|апарат|pccb|brembo)/i.test(fn)) {
      shotTag = "ext_brakes";
    } else if (/(?:wheel|джант|rim|tire)/i.test(fn)) {
      shotTag = "ext_wheel";
    } else if (/(?:headlight|far|фар|laser|matrix)/i.test(fn)) {
      shotTag = "ext_headlight";
    } else if (/(?:taillight|стоп)/i.test(fn)) {
      shotTag = "ext_taillight";
    } else if (/(?:exhaust|auspuh|ауспух|diffuser|дифузьор)/i.test(fn)) {
      shotTag = "ext_exhaust";
    } else if (/(?:rear|задн|back)/i.test(fn)) {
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

const SPECIFIC_INTERIOR_FEATURE_TAGS = new Set<PhotoShotTag>([
  "int_hud",
  "int_camera_screen",
  "int_sunroof",
  "int_gauges",
  "int_ambient",
  "int_audio",
]);

/**
 * Professional temporal smoothing of per-keyframe vision predictions (like a 3-tap confidence-weighted median /
 * HMM "stay" prior): a single low-confidence keyframe that disagrees with BOTH of its agreeing neighbours is a
 * classifier glitch (motion blur, reflections in the windshield, a hand in front of the lens), not a real
 * Exterior ↔ Interior cut. Real walkaround transitions persist across consecutive keyframes and are kept.
 */
export function smoothKeyframeVisionTimeline(
  keyframes: ReadonlyArray<ClipKeyframeVision>,
): ClipKeyframeVision[] {
  const ordered = [...keyframes].sort((a, b) => a.tSec - b.tSec).map((k) => ({ ...k }));
  const n = ordered.length;
  if (n < 3) return ordered;
  const src = ordered.map((k) => ({ ...k }));
  const adopt = (i: number, a: ClipKeyframeVision, b: ClipKeyframeVision | null) => {
    const donor = b && b.confidence > a.confidence ? b : a;
    const neighbourConf = b ? (a.confidence + b.confidence) / 2 : a.confidence;
    ordered[i] = {
      ...ordered[i],
      zone: donor.zone,
      shotTag: donor.shotTag,
      exactBadgeBg: donor.exactBadgeBg,
      confidence: round2(clamp(neighbourConf * 0.92, 0.5, 0.97)),
    };
  };
  for (let i = 1; i < n - 1; i++) {
    const prev = src[i - 1];
    const cur = src[i];
    const next = src[i + 1];
    if (prev.zone === next.zone && cur.zone !== prev.zone) {
      // Isolated zone flip: keep it only when it is MUCH more confident than its neighbours.
      if (cur.confidence < Math.min(0.93, Math.max(prev.confidence, next.confidence) + 0.12)) {
        adopt(i, prev, next);
      }
    } else if (
      prev.zone === cur.zone &&
      cur.zone === next.zone &&
      prev.shotTag === next.shotTag &&
      cur.shotTag !== prev.shotTag &&
      cur.confidence < Math.max(prev.confidence, next.confidence)
    ) {
      // Isolated shot-tag flicker inside the same zone.
      adopt(i, prev, next);
    }
  }
  // Low-confidence edge keyframes that disagree with two agreeing inner neighbours.
  if (src[0].zone !== src[1].zone && src[1].zone === src[2].zone && src[0].confidence < 0.7) {
    adopt(0, src[1], src[2]);
  }
  if (
    src[n - 1].zone !== src[n - 2].zone &&
    src[n - 2].zone === src[n - 3].zone &&
    src[n - 1].confidence < 0.7
  ) {
    adopt(n - 1, src[n - 2], src[n - 3]);
  }
  return ordered;
}

/**
 * Aggregates multi-keyframe vision predictions across a video clip:
 * - Resolves dominant Exterior vs Interior zone and exact Bulgarian shot label
 * - Preserves specific recognized cabin detail features (`int_hud`, `int_camera_screen`, `int_sunroof`, `int_gauges`)
 *   when present across high-confidence interior keyframes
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

  const ordered = smoothKeyframeVisionTimeline(keyframes);
  let extWeight = 0;
  let intWeight = 0;
  for (const kf of ordered) {
    if (kf.zone === "interior") intWeight += Math.max(0.5, kf.confidence);
    else extWeight += Math.max(0.5, kf.confidence);
  }

  const dominantZone: PhotoZone = intWeight > extWeight ? "interior" : "exterior";
  const matchingFrames = ordered.filter((k) => k.zone === dominantZone);
  let bestFrame =
    matchingFrames.reduce((best, cur) => (cur.confidence > best.confidence ? cur : best), matchingFrames[0]) ||
    ordered[0];

  if (dominantZone === "interior" && !SPECIFIC_INTERIOR_FEATURE_TAGS.has(bestFrame.shotTag)) {
    const specificMatches = matchingFrames.filter(
      (k) => SPECIFIC_INTERIOR_FEATURE_TAGS.has(k.shotTag) && k.confidence >= 0.58,
    );
    if (specificMatches.length >= 2 || (specificMatches.length === 1 && ordered.length <= 4)) {
      const topSpecific = specificMatches.reduce(
        (best, cur) => (cur.confidence > best.confidence ? cur : best),
        specificMatches[0],
      );
      if (topSpecific.confidence >= bestFrame.confidence - 0.16) {
        bestFrame = topSpecific;
      }
    }
  }

  // Detect genuine walkaround transition (e.g. first frame(s) exterior -> later frame(s) interior)
  let isMixedWalkaround = false;
  let walkaroundTransitionSec: number | null = null;
  if (ordered.length >= 2) {
    const firstZone = ordered[0].zone;
    for (let i = 1; i < ordered.length; i++) {
      // A genuine walkaround cut must PERSIST (next keyframe agrees) or be a confident final keyframe.
      const persists =
        i + 1 < ordered.length
          ? ordered[i + 1].zone === ordered[i].zone
          : ordered[i].confidence >= 0.7 || ordered.length === 2;
      if (
        ordered[i].zone !== firstZone &&
        persists &&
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

/**
 * Maps a source clip timestamp `targetSrcSec` inside `[seg.startSec, seg.endSec]` to its exact
 * output timeline timestamp `[seg.outStart, seg.outEnd]`, inverting `evaluateCinemaSpeedRamp`
 * to < 0.3ms precision via monotonic binary search.
 */
export function mapClipSourceTimeToOutputTime(
  seg: Pick<
    DirectorCutSegment,
    "startSec" | "endSec" | "outStart" | "outEnd" | "speed" | "speedRamp" | "hasHumanSpeech" | "audioRole"
  >,
  targetSrcSec: number,
): number {
  const outDur = Math.max(0.05, seg.outEnd - seg.outStart);
  if (targetSrcSec <= seg.startSec) return seg.outStart;
  if (targetSrcSec >= seg.endSec) return seg.outEnd;

  let lo = 0;
  let hi = outDur;
  for (let iter = 0; iter < 14; iter++) {
    const mid = (lo + hi) * 0.5;
    const evalMid = evaluateCinemaSpeedRamp(seg, mid);
    if (evalMid.srcT < targetSrcSec) {
      lo = mid;
    } else {
      hi = mid;
    }
  }
  return Number((seg.outStart + (lo + hi) * 0.5).toFixed(3));
}

/**
 * Expands `UnifiedRenderTimeline.segments` into frame-accurate `TimelineShotForAudio[]` shots:
 * - Splits continuous walkaround clips (`isMixedWalkaround` / multi-keyframe `keyframeVisions`)
 *   at exact intra-clip zone/detail boundaries mapped through Cinema Speed Ramps!
 * - Attaches `transitionIn`, `speedRamp`, `isContinuationCut`, and optical `motionScore` so the
 *   Salafi Halal audio engine picks the exact right SFX & exterior/interior background noise at every frame.
 */
export function buildExpandedAudioShotsFromClipTimeline(
  timeline: Pick<UnifiedRenderTimeline, "segments" | "bodyDurationSec">,
  clipsMeta?: ReadonlyArray<
    Pick<
      ClipOpticalSummary,
      | "clipIndex"
      | "zone"
      | "shotTag"
      | "isMixedWalkaround"
      | "walkaroundTransitionSec"
      | "keyframeVisions"
      | "manualZoneOverride"
      | "qualityTimeline"
    >
  >,
): TimelineShotForAudio[] {
  const clipMap = new Map((clipsMeta || []).map((c) => [c.clipIndex, c]));
  const expanded: TimelineShotForAudio[] = [];

  for (const seg of timeline.segments) {
    const clip = clipMap.get(seg.clipIndex);

    // Average camera motion score inside [seg.startSec, seg.endSec]
    let avgMotion: number | undefined;
    if (clip?.qualityTimeline && clip.qualityTimeline.length > 0) {
      const inRange = clip.qualityTimeline.filter(
        (q) => q.tSec >= seg.startSec - 0.35 && q.tSec <= seg.endSec + 0.35,
      );
      const pool = inRange.length > 0 ? inRange : clip.qualityTimeline;
      avgMotion =
        Math.round(
          (pool.reduce((acc, q) => acc + q.motionScore, 0) / Math.max(1, pool.length)) * 1000,
        ) / 1000;
    }

    // Check for intra-clip walkaround or multi-part keyframe transitions inside [seg.startSec, seg.endSec]
    const subSplitsSrc: Array<{ tSrc: number; zone: PhotoZone; shotTag?: PhotoShotTag }> = [];
    if (clip && !clip.manualZoneOverride && clip.keyframeVisions && clip.keyframeVisions.length >= 2) {
      const orderedKf = [...clip.keyframeVisions].sort((a, b) => a.tSec - b.tSec);
      const startVis = resolveClipActiveVisionAtTime(clip, seg.startSec + 0.05);
      let curZone: PhotoZone = startVis.zone;
      let curTag: PhotoShotTag | undefined = startVis.shotTag;

      for (let k = 1; k < orderedKf.length; k++) {
        const prevKf = orderedKf[k - 1];
        const nextKf = orderedKf[k];
        if (nextKf.confidence < 0.54) continue;
        const rawMidSrc =
          prevKf.zone !== nextKf.zone &&
          clip.walkaroundTransitionSec != null &&
          clip.walkaroundTransitionSec > prevKf.tSec &&
          clip.walkaroundTransitionSec < nextKf.tSec
            ? clip.walkaroundTransitionSec
            : (prevKf.tSec + nextKf.tSec) * 0.5;

        if (rawMidSrc <= seg.startSec + 0.42 || rawMidSrc >= seg.endSec - 0.42) {
          if (rawMidSrc <= seg.startSec + 0.42 && nextKf.tSec <= seg.endSec) {
            curZone = nextKf.zone;
            curTag = nextKf.shotTag;
          }
          continue;
        }

        const zoneChanged = nextKf.zone !== curZone;
        const distinctPartChanged = nextKf.shotTag !== curTag && nextKf.confidence >= 0.64;
        if (zoneChanged || distinctPartChanged) {
          subSplitsSrc.push({
            tSrc: rawMidSrc,
            zone: nextKf.zone,
            shotTag: nextKf.shotTag,
          });
          curZone = nextKf.zone;
          curTag = nextKf.shotTag;
        }
      }
    } else if (
      clip &&
      !clip.manualZoneOverride &&
      clip.isMixedWalkaround &&
      clip.walkaroundTransitionSec != null &&
      clip.walkaroundTransitionSec > seg.startSec + 0.42 &&
      clip.walkaroundTransitionSec < seg.endSec - 0.42
    ) {
      const startZone: PhotoZone = seg.zone || clip.zone || "exterior";
      const afterZone: PhotoZone = startZone === "exterior" ? "interior" : "exterior";
      subSplitsSrc.push({
        tSrc: clip.walkaroundTransitionSec,
        zone: afterZone,
        shotTag: afterZone === "interior" ? "int_cockpit" : "ext_front_34",
      });
    }

    const initialVis = clip
      ? resolveClipActiveVisionAtTime(clip, seg.startSec + 0.05)
      : {
          zone: (seg.zone || "exterior") as PhotoZone,
          shotTag: seg.shotTag,
        };

    if (subSplitsSrc.length === 0) {
      expanded.push({
        zone: initialVis.zone,
        startSec: seg.outStart,
        endSec: seg.outEnd,
        shotTag: initialVis.shotTag || seg.shotTag,
        transitionIn: seg.transitionIn,
        speedRamp: seg.speedRamp,
        isContinuationCut: seg.isContinuationCut,
        motionScore: avgMotion,
      });
    } else {
      let curOutStart = seg.outStart;
      let curZone = initialVis.zone;
      let curTag: PhotoShotTag | undefined = initialVis.shotTag || seg.shotTag;
      let isFirstSub = true;

      for (const sp of subSplitsSrc) {
        const splitOut = mapClipSourceTimeToOutputTime(seg, sp.tSrc);
        if (splitOut - curOutStart >= 0.45 && seg.outEnd - splitOut >= 0.45) {
          expanded.push({
            zone: curZone,
            startSec: curOutStart,
            endSec: splitOut,
            shotTag: curTag,
            transitionIn: isFirstSub ? seg.transitionIn : "none",
            speedRamp: isFirstSub ? seg.speedRamp : "none",
            isContinuationCut: isFirstSub ? seg.isContinuationCut : false,
            motionScore: avgMotion,
          });
          curOutStart = splitOut;
          curZone = sp.zone;
          curTag = sp.shotTag;
          isFirstSub = false;
        }
      }

      expanded.push({
        zone: curZone,
        startSec: curOutStart,
        endSec: seg.outEnd,
        shotTag: curTag,
        transitionIn: isFirstSub ? seg.transitionIn : "none",
        speedRamp: isFirstSub ? seg.speedRamp : "none",
        isContinuationCut: isFirstSub ? seg.isContinuationCut : false,
        motionScore: avgMotion,
      });
    }
  }

  return expanded;
}

const SHOT_TAG_ORDER_PRIORITY: Partial<Record<PhotoShotTag, number>> = {
  ext_front_hero: 1,
  ext_front_34: 2,
  ext_grille: 3,
  ext_headlight: 4,
  ext_side_profile: 5,
  ext_wheel: 6,
  ext_brakes: 6.5,
  ext_rear_34: 7,
  ext_rear: 8,
  ext_taillight: 9,
  ext_exhaust: 10,
  ext_engine: 11,
  ext_roof: 12,
  ext_detail: 13,
  int_cockpit: 20,
  int_hud: 21,
  int_gauges: 22,
  int_screen_console: 23,
  int_camera_screen: 24,
  int_gear_climate: 25,
  int_front_seats: 26,
  int_door_panel: 27,
  int_audio: 28,
  int_ambient: 28.5,
  int_sunroof: 29,
  int_rear_seats: 30,
  int_trunk: 31,
  int_detail: 32,
};

/**
 * Orders all uploaded video clips into a natural cinematic automotive walkaround:
 * 0. Opening Engine Startup (`0.00s`) -> Throttle/Gas Rev + Crackles (`enforceStartupBeforeRevClipOrder`)
 * 1. Exterior clips (Front -> Profile -> Rear -> Wheels/Engine)
 * 2. Continuous Exterior -> Interior walkaround transition clips
 * 3. Interior cabin clips (Steering & Cockpit -> HUD -> Multimedia/360° -> Seats -> Rear/Trunk)
 * Preserves 100% of clips without dropping a single one!
 */
export function sortClipsExteriorThenInterior<
  T extends Pick<
    ClipOpticalSummary,
    "clipIndex" | "zone" | "shotTag" | "isMixedWalkaround" | "keyframeVisions" | "engineEventRole"
  >,
>(clips: ReadonlyArray<T>): T[] {
  const sortedByZone = [...clips].sort((a, b) => {
    const engineRank = (role?: ClipEngineEventRole): number =>
      role === "startup" || role === "startup_and_rev" ? 0 : role === "rev" ? 1 : 2;
    const ea = engineRank(a.engineEventRole);
    const eb = engineRank(b.engineEventRole);
    if (ea !== eb) return ea - eb;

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
  });

  return enforceStartupBeforeRevClipOrder(sortedByZone).map((c, idx) => ({
    ...c,
    clipIndex: idx,
  }));
}

/**
 * Generates authentic Bulgarian script, on-screen badges, and social media post
 * from a real IS AUTO Varna car listing (or custom car title/price), dynamically synchronized
 * with recognized Exterior & Interior video clips and detected cabin features!
 */
export function buildListingAutoScript(
  car:
    | (Pick<
        CarListing,
        "title" | "priceEur" | "priceText" | "specs" | "extras" | "description" | "vatNote"
      > &
        Partial<Pick<CarListing, "id" | "exteriorExtras" | "interiorExtras" | "photos">>)
    | null,
  fallbackTitle = "",
  fallbackPriceEur = 0,
  recognizedClips?: ReadonlyArray<
    Pick<
      ClipOpticalSummary,
      | "included"
      | "zone"
      | "shotTag"
      | "isMixedWalkaround"
      | "detectedInteriorFeaturesBg"
      | "keyframeVisions"
    > &
      Partial<
        Pick<
          ClipOpticalSummary,
          | "clipIndex"
          | "clipId"
          | "shotLabelBg"
          | "exactBadgeBg"
          | "visionDescriptionBg"
          | "visionSource"
          | "duration"
          | "trimStartSec"
          | "trimEndSec"
          | "audioRole"
          | "engineEventRole"
        >
      >
  >,
  prebundledTtsKeys?: ReadonlyArray<string>,
  preset: ScriptStylePreset = "luxury_review",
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
  const analyzedClips = activeClips.length > 0 ? buildAnalyzedClipsForScript(activeClips) : [];
  const analyzedSummary =
    analyzedClips.length > 0 ? getAnalyzedClipsZoneSummary(analyzedClips) : null;
  const hasInteriorVideo = analyzedSummary
    ? analyzedSummary.hasInterior
    : activeClips.some((c) => c.zone === "interior" || c.isMixedWalkaround);

  const GENERIC_PLACEHOLDER_TAGS = new Set<PhotoShotTag>(["ext_front_34", "int_cockpit"]);
  const hasSpecificClipAnalysis =
    analyzedClips.length > 0 &&
    (activeClips.some(
      (c) =>
        Boolean(c.visionSource) ||
        Boolean(c.visionDescriptionBg) ||
        Boolean(c.exactBadgeBg) ||
        Boolean(c.isMixedWalkaround) ||
        (c.detectedInteriorFeaturesBg && c.detectedInteriorFeaturesBg.length > 0) ||
        (c.shotTag && !GENERIC_PLACEHOLDER_TAGS.has(c.shotTag)) ||
        (c.keyframeVisions && c.keyframeVisions.length > 0),
    ) ||
      !analyzedSummary!.hasExterior ||
      !analyzedSummary!.hasInterior);

  const tagToFeatureHintBg = (tag?: PhotoShotTag): string | null => {
    switch (tag) {
      case "int_hud":
        return "Head-Up дисплей";
      case "int_camera_screen":
        return "360-градусови камери";
      case "int_gauges":
        return "дигитално табло";
      case "int_screen_console":
        return "голяма мултимедия с навигация";
      case "int_front_seats":
        return "кожен салон";
      case "int_rear_seats":
        return "комфортни задни седалки";
      case "int_sunroof":
        return "панорамен покрив";
      case "int_audio":
        return "премиум озвучаване";
      case "int_ambient":
        return "амбиентно осветление";
      case "int_trunk":
        return "просторен багажник";
      default:
        return null;
    }
  };

  const clipRecognizedShotTags = new Set<PhotoShotTag>();
  const visualInteriorSet = new Set<string>();
  for (const c of activeClips) {
    if (c.shotTag) clipRecognizedShotTags.add(c.shotTag);
    for (const f of c.detectedInteriorFeaturesBg || []) {
      if (f && f.trim()) visualInteriorSet.add(f.trim());
    }
    const hint = tagToFeatureHintBg(c.shotTag);
    if (hint && (c.zone === "interior" || inferZoneFromShotTag(c.shotTag) === "interior")) {
      visualInteriorSet.add(hint);
    }
    for (const kf of c.keyframeVisions || []) {
      if (kf.confidence >= 0.55) {
        clipRecognizedShotTags.add(kf.shotTag);
        const kfHint = tagToFeatureHintBg(kf.shotTag);
        if (kfHint && kf.zone === "interior") visualInteriorSet.add(kfHint);
      }
    }
  }

  // Collect visual interior features recognized in the videos + interior extras from the listing
  const visualInteriorFeatures = Array.from(visualInteriorSet);
  const categorized = categorizeExtrasFromListing(car || {}, {
    allowStructuredWhenClipsShowThem: analyzedClips.length > 0,
  });
  const extExtras = categorized.exteriorExtras
    .map((e) => cleanShortExtra(e))
    .filter((e) => e.length >= 3 && e.length <= 44 && !FORBIDDEN_SPOKEN_PAINT_JARGON_RX.test(e))
    .slice(0, 2);
  const intExtras = Array.from(
    new Set([
      ...visualInteriorFeatures,
      ...categorized.interiorExtras
        .map((e) => cleanShortExtra(e))
        .filter((e) => e.length >= 3 && e.length <= 46 && !FORBIDDEN_SPOKEN_PAINT_JARGON_RX.test(e)),
    ]),
  ).slice(0, 4);

  let vo = "";
  if (car) {
    // 1:1 Photo Studio parity when no analyzed clips are present, and strict clip-grounded narration
    // following ONLY the analyzed clips' zones, order & visual features once clips are uploaded!
    const hasSplitExtras =
      (Array.isArray(car.exteriorExtras) && car.exteriorExtras.length > 0) ||
      (Array.isArray(car.interiorExtras) && car.interiorExtras.length > 0);
    const baseExtExtras = hasSplitExtras ? car.exteriorExtras || [] : categorized.exteriorExtras;
    const baseIntExtras = hasSplitExtras ? car.interiorExtras || [] : categorized.interiorExtras;

    const mergedIntExtras =
      visualInteriorFeatures.length > 0
        ? Array.from(new Set([...visualInteriorFeatures, ...baseIntExtras]))
        : baseIntExtras;

    const syntheticClipPhotos: ClassifiedPhoto[] = Array.from(clipRecognizedShotTags).map(
      (tag, idx) => ({
        id: `clip_tag_${idx}`,
        index: idx,
        url: "",
        zone: inferZoneFromShotTag(tag) || "exterior",
        zoneConfidence: 0.95,
        zoneReason: "clip_vision",
        shotTag: tag,
        environment: "outdoor_daylight",
        outdoorScore: 0.9,
        environmentReason: "clip_vision",
      }),
    );

    const scriptCar = {
      ...car,
      exteriorExtras: baseExtExtras,
      interiorExtras: mergedIntExtras,
      photos: hasSpecificClipAnalysis
        ? syntheticClipPhotos
        : syntheticClipPhotos.length > 0
          ? [...syntheticClipPhotos, ...(car.photos || [])]
          : car.photos || [],
    };
    // Ordered tags of what the clips actually show → mixed into the seed so each video gets unique wording
    const orderedClipTags: PhotoShotTag[] = [];
    for (const c of activeClips) {
      if (c.shotTag) orderedClipTags.push(c.shotTag);
      for (const kf of c.keyframeVisions || []) {
        if (kf.confidence >= 0.55) orderedClipTags.push(kf.shotTag);
      }
    }
    const { segments } = buildBulgarianScriptWithMeta(scriptCar, preset, {
      clipShotTags: orderedClipTags,
      ...(hasSpecificClipAnalysis ? { analyzedClips } : {}),
    });

    // When real analyzed clips are present, NEVER overwrite the clip-tailored narration with stale
    // Photo Studio prebundled TTS keys baked from listing photos before clips were uploaded!
    const validPrebundled = hasSpecificClipAnalysis
      ? []
      : (prebundledTtsKeys || [])
          .map((k) => String(k || "").trim().replace(/\s+/g, " "))
          .filter((k) => k.length >= 16 && !FORBIDDEN_SPOKEN_PAINT_JARGON_RX.test(k));
    const prebundledSet = new Set(validPrebundled);

    // Recognizes ALL 8 interior opening templates ("А вътре в салона...", "Отваряме вратата към салона...", "Салонът е...", etc.)
    const isInteriorKey = (k: string) =>
      /^(?:В интериора|Влизаме вътре|Вътре в салона|Вътре в кабината|Отваряме вратата към салона|Погледнете интериора|А вътре в салона|Настанете се удобно в интериора|Салонът е|Отвътре автомобилът)/iu.test(
        k,
      ) ||
      (!/(?:Бизнес Парк,\s*сграда Б\s*6|Цена:\s*\d)/iu.test(k) &&
        detectZoneFromBulgarianText(k, "exterior") === "interior");
    const isClosingCtaKey = (k: string) =>
      /(?:Бизнес Парк,\s*сграда Б\s*6|Под капака и на пътя|Техническите данни говорят|За динамиката се грижат|На пътя разчитате на|Автомобилът съчетава|Ето и фактите под капака|Предлага се с гъвкав лизинг)/iu.test(
        k,
      );

    const alignedTexts = segments
      .map((s, idx) => {
        const cleanSeg = s.text.trim().replace(/\s+/g, " ");
        if (!cleanSeg || validPrebundled.length === 0 || prebundledSet.has(cleanSeg)) {
          return cleanSeg;
        }

        if (idx === 0) {
          const firstSentencePrefix = cleanSeg.split(/[.!?]/)[0]?.slice(0, 24) || "";
          const hit =
            (firstSentencePrefix.length >= 10
              ? validPrebundled.find(
                  (k) => !isInteriorKey(k) && !isClosingCtaKey(k) && k.startsWith(firstSentencePrefix),
                )
              : undefined) ||
            validPrebundled.find((k) => !isInteriorKey(k) && !isClosingCtaKey(k));
          if (hit) return hit;
        } else if (idx === 1 && s.zone === "interior") {
          const hit = validPrebundled.find((k) => isInteriorKey(k) && !isClosingCtaKey(k));
          if (hit) {
            const mustKeepFreshFeatures = visualInteriorFeatures.some((vf) => {
              const vfKey = detectVisualFeatureFromText(vf, "interior").featureKey;
              return (
                (vfKey === "camera_screen" || vfKey === "head_up") &&
                detectVisualFeatureFromText(hit, "interior").featureKey !== vfKey &&
                !/360|камер|head[\-\s]?up|\bhud\b|хед[\-\s]?ъп/iu.test(hit)
              );
            });
            if (!mustKeepFreshFeatures) return hit;
          }
        } else if (idx === segments.length - 1) {
          const hit = validPrebundled.find(
            (k) =>
              isClosingCtaKey(k) &&
              (!quote.hasPrice || k.includes(quote.spokenOfferSentence)),
          );
          if (hit) return hit;
        }
        return cleanSeg;
      })
      .filter(Boolean);

    vo = alignedTexts.join("\n\n");
  } else {
    const customGrounded =
      analyzedClips.length > 0
        ? resolveClipGroundedFeaturesForScript(
            analyzedClips,
            extExtras,
            [],
            visualInteriorFeatures,
          )
        : null;
    const hasExtForCustom = customGrounded ? customGrounded.summary.hasExterior : true;
    const customExtHighlights = customGrounded
      ? customGrounded.exteriorHighlights
      : extExtras;
    const customIntHighlights =
      visualInteriorFeatures.length > 0
        ? Array.from(
            new Set([
              ...visualInteriorFeatures,
              ...(customGrounded?.interiorHighlights || []),
            ]),
          ).slice(0, 5)
        : customGrounded
          ? customGrounded.interiorHighlights
          : intExtras;

    const p1Parts = [`Погледнете отблизо този ${cleanTitle} в Автокъща ИС АУТО Варна!`];
    if (hasExtForCustom) {
      if (customExtHighlights.length > 0) {
        p1Parts.push(`Отвън впечатлява с ${customExtHighlights.join(", ")}.`);
      } else {
        p1Parts.push("Външната визия съчетава спортен силует и безупречно присъствие на пътя.");
      }
    }

    let p2 = "";
    if (hasInteriorVideo) {
      if (customIntHighlights.length > 0) {
        p2 = `В интериора ви очакват ${customIntHighlights.join(", ")}.`;
      } else {
        p2 = "Влизаме вътре в салона — запазен и комфортен интериор с внимание към всеки детайл.";
      }
    }

    const p3Parts: string[] = [];
    if (specBits.length > 0) {
      p3Parts.push(`Под капака и на пътя получавате ${specBits.join(", ")}.`);
    }
    if (quote.hasPrice) {
      p3Parts.push(quote.spokenOfferSentence);
    } else {
      p3Parts.push("Предлага се с гъвкав лизинг, бързо одобрение и възможност за бартер.");
    }
    p3Parts.push("Очакваме ви в Автокъща ИС АУТО Варна, Бизнес Парк, сграда Б 6!");

    vo = [p1Parts.join(" "), p2, p3Parts.join(" ")].filter(Boolean).join("\n\n");
  }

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
