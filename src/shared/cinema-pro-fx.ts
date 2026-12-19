import type {
  ColorGradePresetId,
  DirectorCutSegment,
  ResolvedColorGradeUniforms,
} from "./clip-director-engine.js";

/**
 * IS AUTO Varna — Pro TikTok Automotive Cinema FX Engine (Shared Client + Server)
 *
 * Unifies:
 * 1. Exact Adobe IRIDAS `.cube` 17x17x17 3D LUT generation with Automotive Selective Color Science
 *    (sky-teal sculpting, crimson taillight/caliper richness, lot-foliage rolloff, skin protection,
 *    and pure white/black point invariance) — identical across FFmpeg `lut3d` and WebGL GPU!
 * 2. Zero-drift dynamic cut transition planning (Whip-Pan, Zoom-Punch, Optical Blur, Exposure Flash,
 *    Luxury Dissolve) that preserves millisecond-exact voiceover, engine rev, and halal SFX sync.
 * 3. Handheld gimbal stabilization (`vidstab`), speed-ramp velocity motion blur, optional Colab T4
 *    RIFE 2x AI slow-motion, and CapCut Pro / Luxury Glass / Minimal Editorial kinetic captions.
 */

export type ProTransitionPackId =
  | "pro_auto"
  | "whip_pan"
  | "zoom_punch"
  | "luxury_blur"
  | "hard_cut";

export type VideoStabilizationMode =
  | "off"
  | "smooth"
  | "gimbal"
  | "cinema_pro"
  | "tripod_lock";

export type VideoMotionBlurMode =
  | "off"
  | "ramps_only"
  | "pro_auto"
  | "cinema_180"
  | "silky_270";

import {
  DEFAULT_CLIP_OVERLAY_LAYOUT,
  normalizeVideoOverlayLayout,
  type VideoOverlayLayoutConfig,
} from "./video-overlay-layout.js";

export type TikTokCaptionStyleId = "capcut_pro" | "luxury_glass" | "minimal_editorial";

export interface ProEditConfig {
  transitionPack: ProTransitionPackId;
  cinemaLutEnabled: boolean;
  stabilizationMode: VideoStabilizationMode;
  /** Fine stabilization intensity 0.25..1.0 (default 0.88 for Super Pro smoothness). */
  stabilizationStrength: number;
  /** Lock camera horizon roll (tilt rotation) during handheld walkarounds. */
  stabilizationHorizonLock: boolean;
  /** Maximum dynamic zoom/crop headroom in percent (4..18, default 10) to keep 0% black borders. */
  stabilizationMaxCropPct: number;
  /** Adaptive dynamic zoom breathes smoothly in/out instead of constant heavy crop. */
  stabilizationAdaptiveZoom: boolean;
  /** High-frequency anti-jello / rolling-shutter damping + post-warp micro-sharpness recovery. */
  stabilizationRollingShutter: boolean;
  /** Legacy toggle mirrored automatically with `motionBlurMode !== "off"`. */
  motionBlurOnRamps: boolean;
  /** Automatic Pro 180°/270° Cinema Motion Blur mode (eliminates choppy low-FPS smartphone look!). */
  motionBlurMode: VideoMotionBlurMode;
  rifeSlowMoEnabled: boolean;
  captionStyle: TikTokCaptionStyleId;
  dynamicCameraMotion: boolean;
  /** User-controlled positioning of car stage, writings, prices/leasing, and subtitles. */
  overlayLayout: VideoOverlayLayoutConfig;
}

export const DEFAULT_PRO_EDIT_CONFIG: ProEditConfig = {
  transitionPack: "pro_auto",
  cinemaLutEnabled: true,
  stabilizationMode: "cinema_pro",
  stabilizationStrength: 0.88,
  stabilizationHorizonLock: true,
  stabilizationMaxCropPct: 10,
  stabilizationAdaptiveZoom: true,
  stabilizationRollingShutter: true,
  motionBlurOnRamps: true,
  motionBlurMode: "pro_auto",
  rifeSlowMoEnabled: true,
  captionStyle: "capcut_pro",
  dynamicCameraMotion: true,
  overlayLayout: { ...DEFAULT_CLIP_OVERLAY_LAYOUT },
};

export function normalizeProEditConfig(
  raw?: Partial<ProEditConfig> | null,
): ProEditConfig {
  const validPacks: ProTransitionPackId[] = [
    "pro_auto",
    "whip_pan",
    "zoom_punch",
    "luxury_blur",
    "hard_cut",
  ];
  const validStab: VideoStabilizationMode[] = [
    "off",
    "smooth",
    "gimbal",
    "cinema_pro",
    "tripod_lock",
  ];
  const validBlur: VideoMotionBlurMode[] = [
    "off",
    "ramps_only",
    "pro_auto",
    "cinema_180",
    "silky_270",
  ];
  const validCaptions: TikTokCaptionStyleId[] = [
    "capcut_pro",
    "luxury_glass",
    "minimal_editorial",
  ];

  const rawStrength = Number(raw?.stabilizationStrength);
  const stabilizationStrength = Number.isFinite(rawStrength)
    ? Math.round(Math.max(0.25, Math.min(1.0, rawStrength)) * 100) / 100
    : DEFAULT_PRO_EDIT_CONFIG.stabilizationStrength;

  const rawMaxCrop = Number(raw?.stabilizationMaxCropPct);
  const stabilizationMaxCropPct = Number.isFinite(rawMaxCrop)
    ? Math.round(Math.max(4, Math.min(18, rawMaxCrop)))
    : DEFAULT_PRO_EDIT_CONFIG.stabilizationMaxCropPct;

  const motionBlurMode: VideoMotionBlurMode =
    raw?.motionBlurMode && validBlur.includes(raw.motionBlurMode)
      ? raw.motionBlurMode
      : raw?.motionBlurOnRamps === false
        ? "off"
        : DEFAULT_PRO_EDIT_CONFIG.motionBlurMode;
  const motionBlurOnRamps = motionBlurMode !== "off";

  return {
    transitionPack:
      raw?.transitionPack && validPacks.includes(raw.transitionPack)
        ? raw.transitionPack
        : DEFAULT_PRO_EDIT_CONFIG.transitionPack,
    cinemaLutEnabled:
      typeof raw?.cinemaLutEnabled === "boolean"
        ? raw.cinemaLutEnabled
        : DEFAULT_PRO_EDIT_CONFIG.cinemaLutEnabled,
    stabilizationMode:
      raw?.stabilizationMode && validStab.includes(raw.stabilizationMode)
        ? raw.stabilizationMode
        : DEFAULT_PRO_EDIT_CONFIG.stabilizationMode,
    stabilizationStrength,
    stabilizationHorizonLock:
      typeof raw?.stabilizationHorizonLock === "boolean"
        ? raw.stabilizationHorizonLock
        : DEFAULT_PRO_EDIT_CONFIG.stabilizationHorizonLock,
    stabilizationMaxCropPct,
    stabilizationAdaptiveZoom:
      typeof raw?.stabilizationAdaptiveZoom === "boolean"
        ? raw.stabilizationAdaptiveZoom
        : DEFAULT_PRO_EDIT_CONFIG.stabilizationAdaptiveZoom,
    stabilizationRollingShutter:
      typeof raw?.stabilizationRollingShutter === "boolean"
        ? raw.stabilizationRollingShutter
        : DEFAULT_PRO_EDIT_CONFIG.stabilizationRollingShutter,
    motionBlurOnRamps,
    motionBlurMode,
    rifeSlowMoEnabled:
      typeof raw?.rifeSlowMoEnabled === "boolean"
        ? raw.rifeSlowMoEnabled
        : DEFAULT_PRO_EDIT_CONFIG.rifeSlowMoEnabled,
    captionStyle:
      raw?.captionStyle && validCaptions.includes(raw.captionStyle)
        ? raw.captionStyle
        : DEFAULT_PRO_EDIT_CONFIG.captionStyle,
    dynamicCameraMotion:
      typeof raw?.dynamicCameraMotion === "boolean"
        ? raw.dynamicCameraMotion
        : DEFAULT_PRO_EDIT_CONFIG.dynamicCameraMotion,
    overlayLayout: normalizeVideoOverlayLayout(
      raw?.overlayLayout,
      DEFAULT_CLIP_OVERLAY_LAYOUT,
    ),
  };
}

export interface ProTransitionPackSpec {
  id: ProTransitionPackId;
  nameBg: string;
  descBg: string;
}

export const PRO_TRANSITION_PACK_SPECS: Record<ProTransitionPackId, ProTransitionPackSpec> = {
  pro_auto: {
    id: "pro_auto",
    nameBg: "⚡ Авто Pro Авто-Монтаж",
    descBg: "Умен микс: Whip-Pan, Zoom-Punch на детайли/газ, Optical Blur при Екстериор↔Интериор и светкавица",
  },
  whip_pan: {
    id: "whip_pan",
    nameBg: "💨 Динамичен Whip-Pan",
    descBg: "Бързи хоризонтални плъзгания (ляво/дясно) с motion blur — топ TikTok car edit ритъм",
  },
  zoom_punch: {
    id: "zoom_punch",
    nameBg: "🎯 Zoom-Punch & Flash",
    descBg: "Агресивни zoom-in влизания и кратки оптични светкавици (идеално за AMG / M / RS)",
  },
  luxury_blur: {
    id: "luxury_blur",
    nameBg: "💎 Луксозен Optical Blur",
    descBg: "Меки оптични размазвания и кино преливки за елегантни лимузини и SUV",
  },
  hard_cut: {
    id: "hard_cut",
    nameBg: "✂️ Чисти рязания",
    descBg: "Директни hard cuts без визуално застъпване между клиповете",
  },
};

export interface VideoStabilizationSpec {
  id: VideoStabilizationMode;
  nameBg: string;
  shortBg: string;
  descBg: string;
  recommendedStrength: number;
  recommendedMaxCropPct: number;
  defaultHorizonLock: boolean;
}

export const VIDEO_STABILIZATION_SPECS: Record<
  VideoStabilizationMode,
  VideoStabilizationSpec
> = {
  off: {
    id: "off",
    nameBg: "Изкл.",
    shortBg: "Изкл.",
    descBg: "Оригинална камера без корекция (най-бърз рендер)",
    recommendedStrength: 0,
    recommendedMaxCropPct: 0,
    defaultHorizonLock: false,
  },
  smooth: {
    id: "smooth",
    nameBg: "🎥 Плавен",
    shortBg: "Плавен",
    descBg: "Фино обиране на микро-треперенето от ръка с минимален кроп — запазва естественото движение",
    recommendedStrength: 0.65,
    recommendedMaxCropPct: 6,
    defaultHorizonLock: true,
  },
  gimbal: {
    id: "gimbal",
    nameBg: "🦾 DJI Gimbal",
    shortBg: "DJI Gimbal",
    descBg: "Плавно обикаляне около колата като с кардан — гаси крачките и подравнява хоризонта",
    recommendedStrength: 0.82,
    recommendedMaxCropPct: 10,
    defaultHorizonLock: true,
  },
  cinema_pro: {
    id: "cinema_pro",
    nameBg: "🏆 Super Pro Lock",
    shortBg: "Super Pro",
    descBg: "Флагмански 4-осен стабилизатор (X/Y/Roll/Zoom + Minimum-Jerk траектория + Anti-Jello + 0% черни ръбове) — работи на Сървър, Облак и iPhone/Браузър!",
    recommendedStrength: 0.9,
    recommendedMaxCropPct: 11,
    defaultHorizonLock: true,
  },
  tripod_lock: {
    id: "tripod_lock",
    nameBg: "📐 Статив (Tripod)",
    shortBg: "Статив",
    descBg: "Заключва камерата неподвижно като на карбонов статив — перфектно за детайли, джанти, табло и двигател",
    recommendedStrength: 1.0,
    recommendedMaxCropPct: 14,
    defaultHorizonLock: true,
  },
};

export interface VideoMotionBlurSpec {
  id: VideoMotionBlurMode;
  nameBg: string;
  shortBg: string;
  descBg: string;
  shutterAngleDeg: number;
}

export const VIDEO_MOTION_BLUR_SPECS: Record<VideoMotionBlurMode, VideoMotionBlurSpec> = {
  off: {
    id: "off",
    nameBg: "Изкл.",
    shortBg: "Изкл.",
    descBg: "Без допълнителен motion blur — 100% суров остър затвор на камерата",
    shutterAngleDeg: 0,
  },
  ramps_only: {
    id: "ramps_only",
    nameBg: "⚡ Само Ramps",
    shortBg: "Ramps",
    descBg: "180° кино blur само при бързите Speed Ramp преходи и Fast-Mo (> 1.15×)",
    shutterAngleDeg: 180,
  },
  pro_auto: {
    id: "pro_auto",
    nameBg: "✨ Авто Pro (180°)",
    shortBg: "Авто Pro",
    descBg: "Автоматичен 180° кино затвор (120fps суб-кадри + оптичен поток) — маха усещането за ниски FPS, пази лицата и статичните кадри 100% остри",
    shutterAngleDeg: 180,
  },
  cinema_180: {
    id: "cinema_180",
    nameBg: "🎬 Кино 180°",
    shortBg: "Кино 180°",
    descBg: "Постоянен Холивудски 180° кино затвор върху всички кадри (идеален баланс между острота и копринено движение)",
    shutterAngleDeg: 180,
  },
  silky_270: {
    id: "silky_270",
    nameBg: "🧈 Ултра-плавно 270°",
    shortBg: "270° Silky",
    descBg: "Максимално маслен 270° TikTok Car Edit motion blur (5-кадрова Гаусова интеграция) — тотално елиминира накъсването при панорами и Slow-Mo",
    shutterAngleDeg: 270,
  },
};

export interface ProMotionBlurPlan {
  active: boolean;
  mode: VideoMotionBlurMode;
  shutterAngleDeg: 0 | 180 | 270;
  /** Number of temporal sub-frames integrated by `tmix` (0 = disabled, 3 = 180°, 5 = 270°, 7 = extreme Fast-Mo). */
  tmixFrames: 0 | 3 | 5 | 7;
  /** Normalized Gaussian shutter kernel weights summing strictly to 1.00. */
  tmixWeights: string;
  /** True when normal/ramp clips should oversample to 2× target FPS (e.g. 120fps) BEFORE `tmix` -> `fps=60` to prevent 30fps double-image ghosting! */
  oversample2xForShutter: boolean;
  /** When true, only apply `tmix` on the fast entry/exit whip-ramp edges (`ramps_only` mode). */
  edgesOnlyOnRamp: boolean;
  /** Normalized strength `[0..1]` for 9-tap WebGL GPU directional motion blur & Live Preview smoother. */
  gpuShutterScale: number;
  labelBg: string;
}

/**
 * Shared cinema shutter physics engine for Server FFmpeg, WebCodecs GPU, and Live Preview.
 * Computes the exact zero-ghosting shutter-angle kernel for any segment speed, source FPS,
 * speech state, and motion profile.
 */
export function resolveProMotionBlurPlan(params: {
  mode?: VideoMotionBlurMode | null;
  legacyMotionBlurOnRamps?: boolean;
  effSpeed: number;
  sourceFps?: number;
  targetFps?: number;
  canRamp?: boolean;
  hasHumanSpeech?: boolean;
  isMostlyStatic?: boolean;
  isOpticalFlowSlowMo?: boolean;
}): ProMotionBlurPlan {
  const mode: VideoMotionBlurMode =
    params.mode ??
    (params.legacyMotionBlurOnRamps === false ? "off" : DEFAULT_PRO_EDIT_CONFIG.motionBlurMode);

  const inactive: ProMotionBlurPlan = {
    active: false,
    mode,
    shutterAngleDeg: 0,
    tmixFrames: 0,
    tmixWeights: "",
    oversample2xForShutter: false,
    edgesOnlyOnRamp: false,
    gpuShutterScale: 0,
    labelBg: "",
  };

  if (mode === "off" || params.hasHumanSpeech) {
    return inactive;
  }

  const speed = Number.isFinite(params.effSpeed) ? params.effSpeed : 1.0;
  const srcFps = Number.isFinite(params.sourceFps) && (params.sourceFps || 0) > 5 ? params.sourceFps! : 30;
  const tgtFps = Number.isFinite(params.targetFps) && (params.targetFps || 0) > 5 ? params.targetFps! : 60;
  const isSlowMo = speed <= 0.88;
  const isFastMo = speed > 1.15;
  const isRamp = Boolean(params.canRamp);

  // `ramps_only`: preserve legacy behavior (blur ONLY on Fast-Mo or fast Speed Ramp edges)
  if (mode === "ramps_only") {
    if (isFastMo) {
      const f5 = speed >= 2.15;
      return {
        active: true,
        mode,
        shutterAngleDeg: 180,
        tmixFrames: f5 ? 5 : 3,
        tmixWeights: f5 ? "0.10 0.22 0.36 0.22 0.10" : "0.22 0.56 0.22",
        oversample2xForShutter: false,
        edgesOnlyOnRamp: false,
        gpuShutterScale: f5 ? 0.85 : 0.65,
        labelBg: "Ramp Blur 180°",
      };
    }
    if (isRamp) {
      return {
        active: true,
        mode,
        shutterAngleDeg: 180,
        tmixFrames: 3,
        tmixWeights: "0.22 0.56 0.22",
        oversample2xForShutter: false,
        edgesOnlyOnRamp: true,
        gpuShutterScale: 0.65,
        labelBg: "Ramp Blur 180°",
      };
    }
    return inactive;
  }

  // `pro_auto`: skip stationary tripod/gimbal normal-speed shots to preserve 100% tack-sharp detail
  if (mode === "pro_auto" && params.isMostlyStatic && !isSlowMo && !isFastMo && !isRamp) {
    return inactive;
  }

  const isSilky270 = mode === "silky_270";
  const shutterAngleDeg: 180 | 270 = isSilky270 ? 270 : 180;

  // 1) Fast-Mo (> 1.15×): pre-decimation shutter integration BEFORE `fps=${targetFps}`
  if (isFastMo) {
    if (isSilky270) {
      const f7 = speed >= 2.05;
      return {
        active: true,
        mode,
        shutterAngleDeg: 270,
        tmixFrames: f7 ? 7 : 5,
        tmixWeights: f7
          ? "0.06 0.11 0.19 0.28 0.19 0.11 0.06"
          : "0.10 0.22 0.36 0.22 0.10",
        oversample2xForShutter: false,
        edgesOnlyOnRamp: false,
        gpuShutterScale: f7 ? 1.0 : 0.92,
        labelBg: "Pro Blur 270°",
      };
    }
    const f5 = speed >= 2.15;
    return {
      active: true,
      mode,
      shutterAngleDeg: 180,
      tmixFrames: f5 ? 5 : 3,
      tmixWeights: f5 ? "0.10 0.22 0.36 0.22 0.10" : "0.22 0.56 0.22",
      oversample2xForShutter: false,
      edgesOnlyOnRamp: false,
      gpuShutterScale: f5 ? 0.85 : 0.68,
      labelBg: "Pro Blur 180°",
    };
  }

  // 2) Slow-Mo (<= 0.88×): post-optical-flow shutter integration directly on synthesized 60 FPS sub-frames
  //    (zero double-image ghosting because frames are already motion-compensated along optical flow!)
  if (isSlowMo) {
    return {
      active: true,
      mode,
      shutterAngleDeg,
      tmixFrames: isSilky270 ? 5 : 3,
      tmixWeights: isSilky270
        ? "0.10 0.22 0.36 0.22 0.10"
        : "0.20 0.60 0.20",
      oversample2xForShutter: !params.isOpticalFlowSlowMo && tgtFps >= 50,
      edgesOnlyOnRamp: false,
      gpuShutterScale: isSilky270 ? 0.94 : mode === "cinema_180" ? 0.72 : 0.64,
      labelBg: isSilky270 ? "Pro Blur 270°" : "Pro Blur 180°",
    };
  }

  // 3) Speed Ramps & Normal-Speed (24-30 FPS -> 60 FPS):
  //    Oversample via multi-core SIMD `framerate=fps=120:flags=0` BEFORE `tmix` -> `fps=60` so moving edges
  //    integrate 8.3ms sub-frames (ZERO 30fps triple-ghosting!) while static car/background stays 100% sharp!
  const needs2xOversample = srcFps < tgtFps * 0.9 || isRamp || isSilky270;
  return {
    active: true,
    mode,
    shutterAngleDeg,
    tmixFrames: isSilky270 ? 5 : 3,
    tmixWeights: isSilky270
      ? "0.10 0.22 0.36 0.22 0.10"
      : "0.22 0.56 0.22",
    oversample2xForShutter: needs2xOversample,
    edgesOnlyOnRamp: false,
    gpuShutterScale: isSilky270 ? 0.96 : isRamp ? 0.74 : mode === "cinema_180" ? 0.68 : 0.56,
    labelBg: isSilky270 ? "Pro Blur 270°" : "Pro Blur 180°",
  };
}

export const TIKTOK_CAPTION_STYLE_SPECS: Record<
  TikTokCaptionStyleId,
  { id: TikTokCaptionStyleId; nameBg: string; descBg: string }
> = {
  capcut_pro: {
    id: "capcut_pro",
    nameBg: "🔥 CapCut Pro Glow & Pop",
    descBg: "Чисти плаващи букви без тежка кутия + spring-pop акцент върху активната дума",
  },
  luxury_glass: {
    id: "luxury_glass",
    nameBg: "🖤 Луксозна Glass Карта",
    descBg: "Тъмен стъклен панел с горен светлинен ръб и ярко червено подчертаване",
  },
  minimal_editorial: {
    id: "minimal_editorial",
    nameBg: "✨ Минимал Editorial",
    descBg: "Тънка кино типография с червена underline лента като в реклама на BMW/Porsche",
  },
};

export type FfmpegXfadeName =
  | "none"
  | "zoomin"
  | "smoothleft"
  | "smoothright"
  | "hblur"
  | "fadewhite"
  | "dissolve"
  | "fade"
  | "fadeblack";

export type ClientTransitionEffectKind =
  | "none"
  | "whip_pan_left"
  | "whip_pan_right"
  | "zoom_punch"
  | "flash_bloom"
  | "optical_blur"
  | "dissolve";

export interface ResolvedCutBoundaryTransition {
  /** Boundary index `i` sits between segment `i` and segment `i+1` (or outro). */
  boundaryIndex: number;
  xfade: FfmpegXfadeName;
  clientKind: ClientTransitionEffectKind;
  durationSec: number;
  /** Exact timeline timestamp where incoming clip begins (`nextSeg.outStart` or `bodyDurationSec`). */
  offsetSec: number;
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / Math.max(1e-6, edge1 - edge0));
  return t * t * (3 - 2 * t);
}

/**
 * Resolves the exact zero-drift visual transition between outgoing segment `prevSeg` and incoming
 * segment `nextSeg` (or `null` when transitioning into the final IS AUTO Outro card).
 */
export function resolveCutBoundaryTransition(params: {
  boundaryIndex: number;
  prevSeg: Pick<
    DirectorCutSegment,
    "outStart" | "outEnd" | "zone" | "hasHumanSpeech" | "audioRole" | "isContinuationCut"
  >;
  nextSeg: Pick<
    DirectorCutSegment,
    | "outStart"
    | "outEnd"
    | "zone"
    | "hasHumanSpeech"
    | "audioRole"
    | "engineEventRole"
    | "transitionIn"
    | "isContinuationCut"
    | "shotTag"
  > | null;
  outroDurationSec?: number;
  pack: ProTransitionPackId;
  speedRampsEnabled: boolean;
}): ResolvedCutBoundaryTransition {
  const { boundaryIndex, prevSeg, nextSeg, pack, speedRampsEnabled } = params;
  const prevDur = Math.max(0.15, prevSeg.outEnd - prevSeg.outStart);

  // Transition into the final IS AUTO Outro card
  if (!nextSeg) {
    const outroDur = Math.max(0, params.outroDurationSec ?? 0);
    if (pack === "hard_cut" || outroDur < 0.8 || prevDur < 0.65) {
      return {
        boundaryIndex,
        xfade: "none",
        clientKind: "none",
        durationSec: 0,
        offsetSec: prevSeg.outEnd,
      };
    }
    const dur = Math.min(0.28, prevDur * 0.28, outroDur * 0.22);
    return {
      boundaryIndex,
      xfade: "fadeblack",
      clientKind: "dissolve",
      durationSec: Number(dur.toFixed(3)),
      offsetSec: prevSeg.outEnd,
    };
  }

  const nextDur = Math.max(0.15, nextSeg.outEnd - nextSeg.outStart);
  const maxSafeDur = Math.min(0.28, prevDur * 0.28, nextDur * 0.28);

  if (pack === "hard_cut" || maxSafeDur < 0.1) {
    return {
      boundaryIndex,
      xfade: "none",
      clientKind: "none",
      durationSec: 0,
      offsetSec: nextSeg.outStart,
    };
  }

  // Keep transitions calm and natural whenever a human speaker is on screen
  if (prevSeg.hasHumanSpeech || nextSeg.hasHumanSpeech) {
    const dur = Math.min(0.22, maxSafeDur);
    return {
      boundaryIndex,
      xfade: "dissolve",
      clientKind: "dissolve",
      durationSec: Number(dur.toFixed(3)),
      offsetSec: nextSeg.outStart,
    };
  }

  const isZoneSwitch = Boolean(prevSeg.zone && nextSeg.zone && prevSeg.zone !== nextSeg.zone);
  const isEngineMoment =
    nextSeg.audioRole === "car_sound" ||
    Boolean(nextSeg.engineEventRole && nextSeg.engineEventRole !== "none");
  const isDetailShot = Boolean(
    nextSeg.shotTag &&
      /wheel|headlight|taillight|dashboard|steering|screen|emblem|exhaust|engine|caliper/i.test(
        nextSeg.shotTag,
      ),
  );

  if (pack === "luxury_blur") {
    const dur = Math.min(isZoneSwitch ? 0.26 : 0.22, maxSafeDur);
    return {
      boundaryIndex,
      xfade: isZoneSwitch ? "hblur" : "dissolve",
      clientKind: isZoneSwitch ? "optical_blur" : "dissolve",
      durationSec: Number(dur.toFixed(3)),
      offsetSec: nextSeg.outStart,
    };
  }

  if (pack === "whip_pan") {
    const dirLeft = boundaryIndex % 2 === 0;
    const dur = Math.min(0.2, maxSafeDur);
    return {
      boundaryIndex,
      xfade: dirLeft ? "smoothleft" : "smoothright",
      clientKind: dirLeft ? "whip_pan_left" : "whip_pan_right",
      durationSec: Number(dur.toFixed(3)),
      offsetSec: nextSeg.outStart,
    };
  }

  if (pack === "zoom_punch") {
    if (isEngineMoment || boundaryIndex === 0) {
      const dur = Math.min(0.16, maxSafeDur);
      return {
        boundaryIndex,
        xfade: "fadewhite",
        clientKind: "flash_bloom",
        durationSec: Number(dur.toFixed(3)),
        offsetSec: nextSeg.outStart,
      };
    }
    const dur = Math.min(0.2, maxSafeDur);
    return {
      boundaryIndex,
      xfade: "zoomin",
      clientKind: "zoom_punch",
      durationSec: Number(dur.toFixed(3)),
      offsetSec: nextSeg.outStart,
    };
  }

  // Default: "pro_auto" — editorial automotive reel rhythm
  if (!speedRampsEnabled && nextSeg.transitionIn === "none") {
    const dur = Math.min(0.22, maxSafeDur);
    return {
      boundaryIndex,
      xfade: "dissolve",
      clientKind: "dissolve",
      durationSec: Number(dur.toFixed(3)),
      offsetSec: nextSeg.outStart,
    };
  }

  if (isEngineMoment) {
    // Crisp high-impact white-flash cut right into engine startup / exhaust rev!
    const dur = Math.min(0.16, maxSafeDur);
    return {
      boundaryIndex,
      xfade: "fadewhite",
      clientKind: "flash_bloom",
      durationSec: Number(dur.toFixed(3)),
      offsetSec: nextSeg.outStart,
    };
  }

  if (isZoneSwitch) {
    // Silky optical horizontal blur dissolve when stepping from Exterior -> Interior (or back)
    const dur = Math.min(0.24, maxSafeDur);
    return {
      boundaryIndex,
      xfade: "hblur",
      clientKind: "optical_blur",
      durationSec: Number(dur.toFixed(3)),
      offsetSec: nextSeg.outStart,
    };
  }

  if (isDetailShot || boundaryIndex % 3 === 1) {
    // Punchy zoom-in cut into headlights, rims, grille, or steering wheel detail
    const dur = Math.min(0.2, maxSafeDur);
    return {
      boundaryIndex,
      xfade: "zoomin",
      clientKind: "zoom_punch",
      durationSec: Number(dur.toFixed(3)),
      offsetSec: nextSeg.outStart,
    };
  }

  // Alternating directional whip-pan on walkaround / body shots
  const dirLeft = boundaryIndex % 2 === 0;
  const dur = Math.min(0.2, maxSafeDur);
  return {
    boundaryIndex,
    xfade: dirLeft ? "smoothleft" : "smoothright",
    clientKind: dirLeft ? "whip_pan_left" : "whip_pan_right",
    durationSec: Number(dur.toFixed(3)),
    offsetSec: nextSeg.outStart,
  };
}

/**
 * Computes the complete boundary transition table and per-segment outgoing `tailPadSec` so that
 * chaining `xfade` at `offset = nextSeg.outStart` preserves 100.00% exact timeline duration and
 * millisecond-locked audio/subtitle synchronization (0.000s drift).
 */
export function buildZeroDriftTransitionSchedule(params: {
  segments: ReadonlyArray<DirectorCutSegment>;
  outroDurationSec: number;
  pack: ProTransitionPackId;
  speedRampsEnabled: boolean;
}): {
  boundaries: ResolvedCutBoundaryTransition[];
  segmentTailPadSec: number[];
} {
  const { segments, outroDurationSec, pack, speedRampsEnabled } = params;
  const boundaries: ResolvedCutBoundaryTransition[] = [];
  const segmentTailPadSec = new Array<number>(segments.length).fill(0);

  for (let i = 0; i < segments.length; i++) {
    const prevSeg = segments[i];
    const nextSeg = i + 1 < segments.length ? segments[i + 1] : null;
    if (!nextSeg && outroDurationSec <= 0) continue;

    const tr = resolveCutBoundaryTransition({
      boundaryIndex: i,
      prevSeg,
      nextSeg,
      outroDurationSec: nextSeg ? 0 : outroDurationSec,
      pack,
      speedRampsEnabled,
    });
    boundaries.push(tr);
    segmentTailPadSec[i] = tr.xfade !== "none" && tr.durationSec > 0 ? tr.durationSec : 0;
  }

  return { boundaries, segmentTailPadSec };
}

// ============================================================================
// EXACT CINEMA 3D `.cube` LUT GENERATOR (Matches WebGL Shader + Auto Selective Color)
// ============================================================================

function srgbToLinear1(c: number): number {
  const clamped = clamp01(c);
  return clamped <= 0.04045 ? clamped / 12.92 : Math.pow((clamped + 0.055) / 1.055, 2.4);
}

function linearToSrgb1(c: number): number {
  const clamped = clamp01(c);
  return clamped <= 0.0031308
    ? clamped * 12.92
    : clamp01(1.055 * Math.pow(Math.max(clamped, 1e-6), 1 / 2.4) - 0.055);
}

function anchoredContrast1(x: number, gamma: number, pivot: number): number {
  const xc = clamp01(x);
  if (xc <= 1e-5) return 0;
  if (xc >= 0.99999) return 1;
  const g = Math.max(0.65, Math.min(1.65, gamma));
  const xg = Math.pow(xc, g);
  const oneMinusXg = Math.pow(1 - xc, g);
  const pivotScale = Math.pow(pivot / (1 - pivot), g - 1);
  return xg / Math.max(1e-6, xg + pivotScale * oneMinusXg);
}

function rgbToHsv(r: number, g: number, b: number): [number, number, number] {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  let h = 0;
  if (d > 1e-6) {
    if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) / 6;
    else if (max === g) h = ((b - r) / d + 2) / 6;
    else h = ((r - g) / d + 4) / 6;
  }
  const s = max > 1e-6 ? d / max : 0;
  return [h, s, max];
}

function hsvToRgb(h: number, s: number, v: number): [number, number, number] {
  const hh = ((h % 1) + 1) % 1;
  const i = Math.floor(hh * 6);
  const f = hh * 6 - i;
  const p = v * (1 - s);
  const q = v * (1 - f * s);
  const t = v * (1 - (1 - f) * s);
  switch (i % 6) {
    case 0:
      return [v, t, p];
    case 1:
      return [q, v, p];
    case 2:
      return [p, v, t];
    case 3:
      return [p, q, v];
    case 4:
      return [t, p, v];
    default:
      return [v, p, q];
  }
}

function circularHueDistance(h1: number, h2: number): number {
  const d = Math.abs(h1 - h2);
  return Math.min(d, 1 - d);
}

/**
 * Evaluates a single RGB pixel `[0..1, 0..1, 0..1]` through IS AUTO's Cinema Color Science +
 * Automotive Selective Hue Sculpting (sky cyan-teal refinement, lot-foliage rolloff, metallic
 * crimson brake-caliper/taillight richness, skin protection, exact 0->0 and 1->1 white-point lock).
 */
export function evaluateCinemaColorScienceRgb(
  rIn: number,
  gIn: number,
  bIn: number,
  grade: ResolvedColorGradeUniforms,
  options?: {
    presetId?: ColorGradePresetId;
    cinemaLutEnabled?: boolean;
    lutStrength?: number;
  },
): [number, number, number] {
  if (!grade.enabled) {
    return [clamp01(rIn), clamp01(gIn), clamp01(bIn)];
  }

  // Exact neutral endpoints preserve pure black bars & pure white reflections
  if (rIn <= 1e-5 && gIn <= 1e-5 && bIn <= 1e-5) return [0, 0, 0];
  if (rIn >= 0.99999 && gIn >= 0.99999 && bIn >= 0.99999) return [1, 1, 1];

  // 1. Linear-Light Physical Exposure (EV stops) & Luminance-Preserving White Balance
  let lr = srgbToLinear1(rIn);
  let lg = srgbToLinear1(gIn);
  let lb = srgbToLinear1(bIn);

  const expMul = Math.pow(2, grade.exposure);
  lr *= expMul;
  lg *= expMul;
  lb *= expMul;

  const rawWbR = 1 + grade.temperature * 0.2 + grade.tint * 0.06;
  const rawWbG = 1 - grade.tint * 0.08;
  const rawWbB = 1 - grade.temperature * 0.2 + grade.tint * 0.06;
  const wbLuma = Math.max(0.25, 0.2126 * rawWbR + 0.7152 * rawWbG + 0.0722 * rawWbB);
  lr *= rawWbR / wbLuma;
  lg *= rawWbG / wbLuma;
  lb *= rawWbB / wbLuma;

  // 2. Smooth C2 Linear-Light Super-White Filmic Shoulder Roll-Off -> Perceptual sRGB
  const filmicAmt = clamp01(grade.filmicScurve);
  const knee = 0.92 - 0.04 * filmicAmt;
  const headroom = Math.max(0.04, 1 - knee);
  const roll = (v: number): number => {
    const pos = Math.max(0, v);
    if (pos <= knee) return pos;
    const u = (pos - knee) / headroom;
    return clamp01(knee + headroom * (u / Math.sqrt(1 + u * u)));
  };
  let r = linearToSrgb1(roll(lr));
  let g = linearToSrgb1(roll(lg));
  let b = linearToSrgb1(roll(lb));

  // 3. Zero-Crush Multiplicative Shadow Toe Lift & White-Point-Safe Mid-Highlight Recovery
  const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  const shadowMask = Math.pow(1 - smoothstep(0, 0.56, lum), 1.45);
  const highlightMask =
    smoothstep(0.42, 0.88, lum) * (1 - 0.78 * smoothstep(0.91, 1.0, lum));
  const shadowFactor = 1 + grade.shadows * 0.52 * shadowMask;
  const highlightFactor = 1 + grade.highlights * 0.28 * highlightMask;
  const toneGain = shadowFactor * highlightFactor;
  r = clamp01(r * toneGain);
  g = clamp01(g * toneGain);
  b = clamp01(b * toneGain);

  // 4. White-Point-Normalized Anchored Filmic S-Contrast (0->0, 0.46->0.46, 1->1)
  const effectiveContrast = grade.contrast * (1 + 0.075 * clamp01(grade.filmicScurve));
  if (Math.abs(effectiveContrast - 1) > 0.004) {
    r = anchoredContrast1(r, effectiveContrast, 0.46);
    g = anchoredContrast1(g, effectiveContrast, 0.46);
    b = anchoredContrast1(b, effectiveContrast, 0.46);
  }

  // 5. Neutral-Safe 3-Way Cinema Split Toning (rolls smoothly to 0 at pure black & specular white)
  const l2 = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  const sWeight = smoothstep(0.025, 0.15, l2) * (1 - smoothstep(0.24, 0.54, l2));
  const hWeight = smoothstep(0.46, 0.74, l2) * (1 - smoothstep(0.84, 0.985, l2));
  r = clamp01(r + grade.shadowTintRgb[0] * sWeight + grade.highlightTintRgb[0] * hWeight);
  g = clamp01(g + grade.shadowTintRgb[1] * sWeight + grade.highlightTintRgb[1] * hWeight);
  b = clamp01(b + grade.shadowTintRgb[2] * sWeight + grade.highlightTintRgb[2] * hWeight);

  // 6. Skin-Tone Protected Vibrance + Saturation
  const maxC = Math.max(r, g, b);
  const minC = Math.min(r, g, b);
  const curSat = maxC - minC;
  let skinMask = 0;
  if (grade.skinProtection) {
    const rg = smoothstep(0.02, 0.14, r - g);
    const gb = smoothstep(0.01, 0.12, g - b);
    const lumRange = smoothstep(0.14, 0.3, l2) * (1 - smoothstep(0.75, 0.92, l2));
    skinMask = rg * gb * lumRange;
  }
  const vibScale = grade.vibrance * (1 - curSat * 0.85) * (1 - skinMask * 0.72);
  const totalSat = Math.max(0, grade.saturation + vibScale);
  const l3 = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  r = clamp01(l3 + (r - l3) * totalSat);
  g = clamp01(l3 + (g - l3) * totalSat);
  b = clamp01(l3 + (b - l3) * totalSat);

  // 7. Automotive Cinema & Natural Vivid 3D-LUT Selective Hue Sculpting (impossible with 1D FFmpeg curves!)
  const resolvedPresetId: ColorGradePresetId =
    options?.presetId || grade.presetId || "natural_vivid_clear";
  const useCinemaSculpt = options?.cinemaLutEnabled !== false && resolvedPresetId !== "none";
  if (useCinemaSculpt) {
    const isNaturalPreset =
      resolvedPresetId === "natural_vivid_clear" || resolvedPresetId === "natural_auto_fix";
    const lutAmt = clamp01(
      options?.lutStrength ??
        (resolvedPresetId === "natural_vivid_clear"
          ? 0.72
          : resolvedPresetId === "natural_auto_fix"
            ? 0.42
            : resolvedPresetId === "clean_showroom_daylight"
              ? 0.55
              : 0.85),
    );
    const [h, s, v] = rgbToHsv(r, g, b);
    // Only sculpt genuinely chromatic pixels so white/silver/grey/black car paint stays 100% true!
    const chromaGate = smoothstep(0.14, 0.36, s) * smoothstep(0.08, 0.22, v) * (1 - skinMask * 0.85);
    if (chromaGate > 0.005) {
      let nh = h;
      let ns = s;
      let nv = v;

      // (a) Dealership parking-lot foliage/grass rolloff (gentler in natural mode so greens stay fresh, never neon)
      const greenMask = Math.max(0, 1 - circularHueDistance(h, 0.31) / 0.13) * chromaGate;
      if (greenMask > 0.005) {
        const greenSatCut = isNaturalPreset ? 0.14 : 0.22;
        const greenValCut = isNaturalPreset ? 0.03 : 0.06;
        const greenHueNudge = isNaturalPreset ? 0.008 : 0.015;
        ns *= 1 - greenSatCut * lutAmt * greenMask;
        nv *= 1 - greenValCut * lutAmt * greenMask;
        nh += greenHueNudge * lutAmt * greenMask;
      }

      // (b) Sky & metallic blue clarity (ZERO fake teal hue shift in natural mode so factory blue stays true blue!)
      const blueMask = Math.max(0, 1 - circularHueDistance(h, 0.61) / 0.11) * chromaGate;
      if (blueMask > 0.005) {
        const tealShift = isNaturalPreset
          ? 0
          : resolvedPresetId === "teal_orange_commercial"
            ? -0.048
            : resolvedPresetId === "dark_matte_stealth"
              ? -0.022
              : -0.018;
        const blueSatBoost =
          resolvedPresetId === "dark_matte_stealth" ? -0.1 : isNaturalPreset ? 0.12 : 0.08;
        const blueValDepth = isNaturalPreset ? 0.03 : 0.05;
        nh += tealShift * lutAmt * blueMask;
        ns = clamp01(ns * (1 + blueSatBoost * lutAmt * blueMask));
        nv *= 1 - blueValDepth * lutAmt * blueMask;
      }

      // (c) Crimson LED taillight / brake-caliper / metallic red richness (hue ~0.97..0.04)
      const redMask = Math.max(0, 1 - circularHueDistance(h, 0.0) / 0.075) * chromaGate;
      if (redMask > 0.005) {
        const redBoost = isNaturalPreset ? 0.15 : 0.12;
        ns = clamp01(ns * (1 + redBoost * lutAmt * redMask));
      }

      // (d) Natural warm metallic / gold / bronze / yellow paint luster (strictly outside human skin!)
      if (isNaturalPreset) {
        const warmMask =
          Math.max(0, 1 - circularHueDistance(h, 0.11) / 0.065) *
          chromaGate *
          (1 - skinMask * 0.92);
        if (warmMask > 0.005) {
          ns = clamp01(ns * (1 + 0.1 * lutAmt * warmMask));
        }
      }

      // (e) Metallic specular punch in dark stealth look (subtle deep shadow rolloff)
      if (resolvedPresetId === "dark_matte_stealth" && v < 0.28) {
        const lowGate = smoothstep(0.03, 0.14, v) * (1 - smoothstep(0.18, 0.28, v));
        ns *= 1 - 0.18 * lutAmt * lowGate;
      }

      const [sr, sg, sb] = hsvToRgb(nh, clamp01(ns), clamp01(nv));
      r = clamp01(sr);
      g = clamp01(sg);
      b = clamp01(sb);
    }
  }

  return [r, g, b];
}

/**
 * Generates an Adobe IRIDAS `.cube` 3D LUT file string (default 17x17x17 = 4,913 entries, < 130 KB)
 * ready for FFmpeg `lut3d=file='...':interp=tetrahedral`.
 *
 * Follows Adobe Cube LUT Spec 1.0 loop ordering: Red varies fastest, then Green, then Blue.
 */
export function generateCinemaCubeLutText(
  grade: ResolvedColorGradeUniforms,
  options?: {
    size?: 17 | 25 | 33;
    presetId?: ColorGradePresetId;
    cinemaLutEnabled?: boolean;
    title?: string;
  },
): string {
  const size = options?.size ?? 17;
  const denom = size - 1;
  const title = (options?.title || "IS_AUTO_Cinema_3DLUT").replace(/[^a-zA-Z0-9 _-]/g, "");
  const lines: string[] = [
    `TITLE "${title}"`,
    `LUT_3D_SIZE ${size}`,
    "DOMAIN_MIN 0.000000 0.000000 0.000000",
    "DOMAIN_MAX 1.000000 1.000000 1.000000",
  ];

  for (let bIdx = 0; bIdx < size; bIdx++) {
    const bIn = bIdx / denom;
    for (let gIdx = 0; gIdx < size; gIdx++) {
      const gIn = gIdx / denom;
      for (let rIdx = 0; rIdx < size; rIdx++) {
        const rIn = rIdx / denom;
        const [rOut, gOut, bOut] = evaluateCinemaColorScienceRgb(rIn, gIn, bIn, grade, {
          presetId: options?.presetId,
          cinemaLutEnabled: options?.cinemaLutEnabled,
        });
        lines.push(`${rOut.toFixed(6)} ${gOut.toFixed(6)} ${bOut.toFixed(6)}`);
      }
    }
  }

  return lines.join("\n") + "\n";
}
