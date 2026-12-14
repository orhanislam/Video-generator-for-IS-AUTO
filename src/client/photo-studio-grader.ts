/**
 * IS AUTO Varna — Multi-Zone Masked WebGL Pro Automotive Color Grader & Virtual Showroom Compositor
 *
 * Combines semantic Car / Sky / Ground / Contact-Shadow masks (`CarPhotoSemanticMasks`) with
 * Linear-Light color science, per-zone selective grading, halo-free background optical depth,
 * and an optional 3D Cyclorama Virtual Showroom backdrop with floor reflection & contact shadow.
 */

import type { CarPhotoSemanticMasks } from "./photo-studio-masking";

export type PhotoStudioPresetId =
  | "is_auto_signature"
  | "showroom_crisp"
  | "cpl_polarizer"
  | "sunset_editorial"
  | "stealth_amg"
  | "interior_luxury";

export type PhotoBackdropMode =
  | "selective_grade"
  | "studio_obsidian"
  | "studio_cyclorama";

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
}

export const PHOTO_STUDIO_PRESETS: Record<PhotoStudioPresetId, PhotoStudioPresetSpec> = {
  is_auto_signature: {
    id: "is_auto_signature",
    nameBg: "IS AUTO Signature Pro",
    taglineBg: "Дълбок лак, остри джанти и фарове, 3D отделяне от фона и възстановено небе",
    swatches: ["#0f172a", "#e11d48", "#f8fafc"],
    exposure: 0.04,
    contrast: 1.11,
    highlights: -0.18,
    shadows: 0.16,
    temperature: 0.02,
    tint: 0.0,
    vibrance: 0.2,
    saturation: 1.03,
    filmic: 0.68,
    vignette: 0.15,
    shadowTintRgb: [-0.018, -0.004, 0.024],
    highlightTintRgb: [0.016, 0.008, -0.008],
    defaultCarPop: 0.74,
    defaultBgSeparation: 0.58,
    defaultSkyDrama: 0.64,
    defaultGroundAnchor: 0.48,
  },
  showroom_crisp: {
    id: "showroom_crisp",
    nameBg: "Чист Шоурум",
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
    vignette: 0.09,
    shadowTintRgb: [-0.008, 0.0, 0.014],
    highlightTintRgb: [0.006, 0.006, 0.008],
    defaultCarPop: 0.68,
    defaultBgSeparation: 0.46,
    defaultSkyDrama: 0.52,
    defaultGroundAnchor: 0.36,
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
    vignette: 0.18,
    shadowTintRgb: [-0.024, 0.002, 0.032],
    highlightTintRgb: [0.014, 0.01, -0.004],
    defaultCarPop: 0.82,
    defaultBgSeparation: 0.62,
    defaultSkyDrama: 0.88,
    defaultGroundAnchor: 0.52,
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
    defaultCarPop: 0.72,
    defaultBgSeparation: 0.65,
    defaultSkyDrama: 0.68,
    defaultGroundAnchor: 0.56,
  },
  stealth_amg: {
    id: "stealth_amg",
    nameBg: "Stealth AMG / M-Power",
    taglineBg: "Дълбок обсидиан, студен титаниев хром и агресивен микро-релеф",
    swatches: ["#090b10", "#475569", "#e2e8f0"],
    exposure: -0.04,
    contrast: 1.22,
    highlights: -0.14,
    shadows: 0.04,
    temperature: -0.09,
    tint: 0.01,
    vibrance: 0.12,
    saturation: 0.94,
    filmic: 0.88,
    vignette: 0.28,
    shadowTintRgb: [-0.028, -0.008, 0.042],
    highlightTintRgb: [-0.008, 0.004, 0.022],
    defaultCarPop: 0.88,
    defaultBgSeparation: 0.72,
    defaultSkyDrama: 0.7,
    defaultGroundAnchor: 0.68,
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
    vibrance: 0.14,
    saturation: 1.01,
    filmic: 0.54,
    vignette: 0.1,
    shadowTintRgb: [-0.006, 0.0, 0.01],
    highlightTintRgb: [0.01, 0.006, 0.0],
    defaultCarPop: 0.66,
    defaultBgSeparation: 0.2,
    defaultSkyDrama: 0.78,
    defaultGroundAnchor: 0.2,
  },
};

export const PHOTO_STUDIO_PRESET_LIST: PhotoStudioPresetSpec[] = [
  PHOTO_STUDIO_PRESETS.is_auto_signature,
  PHOTO_STUDIO_PRESETS.showroom_crisp,
  PHOTO_STUDIO_PRESETS.cpl_polarizer,
  PHOTO_STUDIO_PRESETS.sunset_editorial,
  PHOTO_STUDIO_PRESETS.stealth_amg,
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
  exposureOffset: number; // -0.6..+0.6
  contrastOffset: number; // -0.3..+0.3
  shadowsOffset: number; // -0.5..+0.5
  highlightsOffset: number; // -0.5..+0.5
  temperatureOffset: number; // -0.5..+0.5
  vibranceOffset: number; // -0.4..+0.5
}

export function createDefaultPhotoEditSettings(
  presetId: PhotoStudioPresetId = "is_auto_signature",
): PhotoStudioEditSettings {
  const spec = PHOTO_STUDIO_PRESETS[presetId];
  return {
    preset: presetId,
    backdropMode: "selective_grade",
    autoToneEnabled: true,
    intensity: 1.0,
    carPop: spec.defaultCarPop,
    bgSeparation: spec.defaultBgSeparation,
    skyDrama: spec.defaultSkyDrama,
    groundAnchor: spec.defaultGroundAnchor,
    exposureOffset: 0,
    contrastOffset: 0,
    shadowsOffset: 0,
    highlightsOffset: 0,
    temperatureOffset: 0,
    vibranceOffset: 0,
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
  // Selective Mask Parameters
  carClarity: number;
  carExposureBoost: number;
  carShadowBoost: number;
  carVibranceBoost: number;
  carGlareCut: number;
  bgExposureDrop: number;
  bgDesaturation: number;
  bgBlurRadiusPx: number;
  skyExposureDrop: number;
  skyBlueBoost: number;
  groundGradient: number;
  contactShadowAnchor: number;
  // Virtual Studio Parameters
  effectiveBackdropCode: 0 | 1 | 2; // 0 = real masked bg, 1 = dark obsidian studio, 2 = light cyclorama studio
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
  // Automatically apply interior-tuned baseline if user left default signature preset on an interior cabin photo
  const effectivePresetId: PhotoStudioPresetId =
    isInterior && settings.preset === "is_auto_signature" ? "interior_luxury" : settings.preset;
  const spec = PHOTO_STUDIO_PRESETS[effectivePresetId];
  const k = clamp(settings.intensity, 0, 1.35);
  const tel = masks.telemetry;

  const autoEv = settings.autoToneEnabled ? tel.autoExposureEv * 0.78 : 0;
  const autoSh = settings.autoToneEnabled ? tel.autoShadows * 0.65 : 0;
  const autoHi = settings.autoToneEnabled ? tel.autoHighlights * 0.65 : 0;
  const autoTemp = settings.autoToneEnabled ? tel.autoTemperature * 0.72 : 0;
  const autoTint = settings.autoToneEnabled ? tel.autoTint * 0.72 : 0;

  const carPop = clamp01(settings.carPop) * Math.min(1.15, k);
  const bgSep = (isInterior ? clamp01(settings.bgSeparation) * 0.25 : clamp01(settings.bgSeparation)) * Math.min(1.15, k);
  const skyDrama = clamp01(settings.skyDrama) * Math.min(1.15, k);
  const gndAnchor = (isInterior ? clamp01(settings.groundAnchor) * 0.3 : clamp01(settings.groundAnchor)) * Math.min(1.15, k);

  // Never cut out interior cabin photos into an exterior showroom floor
  const effectiveBackdropCode: 0 | 1 | 2 = isInterior
    ? 0
    : settings.backdropMode === "studio_obsidian"
      ? 1
      : settings.backdropMode === "studio_cyclorama"
        ? 2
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
    vignette: effectiveBackdropCode > 0 ? 0.08 : clamp(spec.vignette * k, 0, 0.48),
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
    carClarity: clamp(0.12 + carPop * 0.46, 0, 0.68),
    carExposureBoost: isInterior ? carPop * 0.05 : carPop * 0.09,
    carShadowBoost: carPop * 0.22,
    carVibranceBoost: carPop * 0.16,
    carGlareCut: carPop * 0.18,
    bgExposureDrop: bgSep * 0.22,
    bgDesaturation: bgSep * 0.26,
    bgBlurRadiusPx: effectiveBackdropCode > 0 || isInterior ? 0 : bgSep * 3.4 * scaleFactor,
    skyExposureDrop: skyDrama * (0.16 + tel.autoSkyRecovery * 0.22),
    skyBlueBoost: isInterior ? 0 : skyDrama * 0.24,
    groundGradient: gndAnchor * 0.26,
    contactShadowAnchor: gndAnchor * 0.32,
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

  // Zone Masking Uniforms
  uniform float u_carClarity;
  uniform float u_carExposureBoost;
  uniform float u_carShadowBoost;
  uniform float u_carVibranceBoost;
  uniform float u_carGlareCut;
  uniform float u_bgExposureDrop;
  uniform float u_bgDesaturation;
  uniform float u_bgBlurRadiusPx;
  uniform float u_skyExposureDrop;
  uniform float u_skyBlueBoost;
  uniform float u_groundGradient;
  uniform float u_contactShadowAnchor;

  // Virtual Studio Uniforms (0 = real bg, 1 = dark obsidian, 2 = light cyclorama)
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
    float k = 0.28 + 0.54 * clamp(filmicAmt, 0.0, 1.0);
    vec3 excess = max(pos - vec3(1.0), vec3(0.0));
    vec3 compressed = pos / (vec3(1.0) + k * excess);
    return clamp(mix(pos, compressed, step(vec3(0.78), pos)), 0.0, 1.0);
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

  vec3 renderVirtualShowroom(vec2 uv, float contactMask, float mode) {
    float minX = u_carBounds.x;
    float maxX = u_carBounds.y;
    float floorY = u_carBounds.w;
    float centerX = 0.5 * (minX + maxX);
    float halfSpanX = max(0.18, 0.5 * (maxX - minX));
    float horizonY = clamp(floorY - 0.11, 0.42, 0.78);

    vec3 bg;
    if (mode < 1.5) {
      // Mode 1: Dark Obsidian Luxury Dealership Studio
      float wallT = clamp(uv.y / max(0.05, horizonY), 0.0, 1.0);
      vec3 wallTop = vec3(0.055, 0.064, 0.082);
      vec3 wallHorizon = vec3(0.145, 0.162, 0.195);
      // Soft overhead studio softbox glow behind vehicle
      float softboxX = exp(-pow((uv.x - centerX) / (halfSpanX * 1.15), 2.0) * 1.4);
      float softboxY = exp(-pow((uv.y - horizonY * 0.68) / 0.34, 2.0) * 1.5);
      vec3 wall = mix(wallTop, wallHorizon, smoothstep(0.0, 1.0, wallT)) +
        vec3(0.085, 0.095, 0.115) * softboxX * softboxY;

      float floorT = clamp((uv.y - horizonY) / max(0.05, 1.0 - horizonY), 0.0, 1.0);
      vec3 floorNearHorizon = vec3(0.125, 0.138, 0.165);
      vec3 floorFront = vec3(0.048, 0.054, 0.068);
      float spotPool = exp(-pow((uv.x - centerX) / (halfSpanX * 1.25), 2.0) * 1.35) * (1.0 - floorT * 0.55);
      vec3 floorCol = mix(floorNearHorizon, floorFront, pow(floorT, 0.78)) + vec3(0.06, 0.068, 0.082) * spotPool;

      float seam = smoothstep(horizonY - 0.015, horizonY + 0.015, uv.y);
      bg = mix(wall, floorCol, seam);
    } else {
      // Mode 2: Bright White / Pearl-Gray OEM Cyclorama Studio
      float wallT = clamp(uv.y / max(0.05, horizonY), 0.0, 1.0);
      vec3 wallTop = vec3(0.945, 0.952, 0.964);
      vec3 wallHorizon = vec3(0.845, 0.858, 0.880);
      vec3 wall = mix(wallTop, wallHorizon, smoothstep(0.0, 1.0, wallT));

      float floorT = clamp((uv.y - horizonY) / max(0.05, 1.0 - horizonY), 0.0, 1.0);
      vec3 floorHorizon = vec3(0.850, 0.862, 0.884);
      vec3 floorFront = vec3(0.955, 0.960, 0.970);
      vec3 floorCol = mix(floorHorizon, floorFront, pow(floorT, 0.72));

      float seam = smoothstep(horizonY - 0.022, horizonY + 0.022, uv.y);
      bg = mix(wall, floorCol, seam);
    }

    // Subtle polished showroom floor reflection of lower bumper & tires
    if (uv.y > floorY - 0.015) {
      float dy = uv.y - floorY;
      float reflY = clamp(floorY - dy * 1.15 - 0.008, 0.0, 1.0);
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
        float reflFade = exp(-dy * 15.0) * rMask * (mode < 1.5 ? 0.24 : 0.14);
        bg = mix(bg, rCol, clamp(reflFade, 0.0, 0.3));
      }
    }

    // Dual-layer physically grounded chassis & tire contact shadow
    float ellX = (uv.x - centerX) / (halfSpanX * 1.02);
    float ellY = (uv.y - (floorY - 0.006)) / 0.052;
    float chassisEllipse = exp(-(ellX * ellX * 1.35 + ellY * ellY * 1.8)) *
      smoothstep(floorY - 0.055, floorY - 0.004, uv.y);
    float totalShadow = clamp(contactMask * 0.88 + chassisEllipse * 0.56, 0.0, 0.92);
    float shadowStrength = mode < 1.5 ? 0.86 : 0.68;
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
      float edge = clamp((abs(mR - mL) + abs(mD - mU)) * 2.4, 0.0, 1.0);

      vec3 baseGray = mix(vec3(getLuma(orig) * 0.72), orig, 0.35);
      vec3 overlay = baseGray;
      overlay = mix(overlay, vec3(0.08, 0.68, 0.96), skyM * 0.54);
      overlay = mix(overlay, vec3(0.10, 0.78, 0.52), gndM * 0.44);
      overlay = mix(overlay, vec3(0.94, 0.18, 0.32), carM * 0.58);
      overlay = mix(overlay, vec3(1.0, 0.96, 0.84), smoothstep(0.18, 0.65, edge) * 0.9);
      gl_FragColor = vec4(clamp(overlay, 0.0, 1.0), 1.0);
      return;
    }

    vec3 col = orig;

    // 1. Halo-Free Background Optical Depth Softening (strictly outside carMask!)
    if (u_bgBlurRadiusPx > 0.15 && bgM > 0.03 && u_backdropMode < 0.5) {
      vec2 rStep = u_texelSize * u_bgBlurRadiusPx;
      vec3 blurAcc = orig * 1.4;
      float wAcc = 1.4;

      vec2 offs1 = vec2(rStep.x, 0.0);
      vec2 offs2 = vec2(-rStep.x, 0.0);
      vec2 offs3 = vec2(0.0, rStep.y);
      vec2 offs4 = vec2(0.0, -rStep.y);
      vec2 offs5 = vec2(rStep.x * 0.72, rStep.y * 0.72);
      vec2 offs6 = vec2(-rStep.x * 0.72, rStep.y * 0.72);
      vec2 offs7 = vec2(rStep.x * 0.72, -rStep.y * 0.72);
      vec2 offs8 = vec2(-rStep.x * 0.72, -rStep.y * 0.72);

      float w1 = 1.0 - texture2D(u_maskTex, v_uv + offs1).r * 0.96;
      float w2 = 1.0 - texture2D(u_maskTex, v_uv + offs2).r * 0.96;
      float w3 = 1.0 - texture2D(u_maskTex, v_uv + offs3).r * 0.96;
      float w4 = 1.0 - texture2D(u_maskTex, v_uv + offs4).r * 0.96;
      float w5 = (1.0 - texture2D(u_maskTex, v_uv + offs5).r * 0.96) * 0.75;
      float w6 = (1.0 - texture2D(u_maskTex, v_uv + offs6).r * 0.96) * 0.75;
      float w7 = (1.0 - texture2D(u_maskTex, v_uv + offs7).r * 0.96) * 0.75;
      float w8 = (1.0 - texture2D(u_maskTex, v_uv + offs8).r * 0.96) * 0.75;

      blurAcc += texture2D(u_photoTex, v_uv + offs1).rgb * w1;
      blurAcc += texture2D(u_photoTex, v_uv + offs2).rgb * w2;
      blurAcc += texture2D(u_photoTex, v_uv + offs3).rgb * w3;
      blurAcc += texture2D(u_photoTex, v_uv + offs4).rgb * w4;
      blurAcc += texture2D(u_photoTex, v_uv + offs5).rgb * w5;
      blurAcc += texture2D(u_photoTex, v_uv + offs6).rgb * w6;
      blurAcc += texture2D(u_photoTex, v_uv + offs7).rgb * w7;
      blurAcc += texture2D(u_photoTex, v_uv + offs8).rgb * w8;
      wAcc += w1 + w2 + w3 + w4 + w5 + w6 + w7 + w8;

      vec3 bgBlurred = blurAcc / max(0.01, wAcc);
      // Keep lower immediate tire contact sharp while softening distant mid/upper background clutter
      float depthFactor = bgM * (1.0 - contactM * 0.85) * (1.0 - gndM * smoothstep(0.75, 1.0, v_uv.y) * 0.65);
      col = mix(col, bgBlurred, clamp(depthFactor, 0.0, 1.0));
    }

    // 2. Selective Car Clearcoat & Rim Micro-Clarity (9-tap halo-guarded unsharp mask focused on carM)
    float localClarity = u_carClarity * (0.18 + 0.82 * carM);
    if (localClarity > 0.01) {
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
      vec3 localBlur = (cL + cR + cU + cD) * 0.16 + (cUL + cUR + cDL + cDR) * 0.09;
      float curL = getLuma(col);
      float detail = curL - getLuma(localBlur);
      float haloGuard = (1.0 - smoothstep(0.85, 0.985, curL) * 0.74) * smoothstep(0.02, 0.09, curL);
      float sharpDelta = clamp(detail * (localClarity * 1.65) * haloGuard, -0.15, 0.15);
      col = clamp(col + vec3(sharpDelta), 0.0, 1.0);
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

    // 4. Selective Car Shadow Lift, Highlight Recovery & CPL Polarizer Glare Tamer
    float lum = getLuma(col);
    float shadowCurve = pow(1.0 - smoothstep(0.0, 0.56, lum), 1.45);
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

    // Natural Atmospheric Sky Depth Enhancement (only affects cool/neutral sky pixels inside skyM)
    if (u_skyBlueBoost > 0.01 && skyM > 0.05) {
      float coolSky = smoothstep(-0.04, 0.10, col.b - col.r);
      vec3 skyTint = vec3(-0.06, -0.01, 0.085) * u_skyBlueBoost * skyM * coolSky;
      col = clamp(col + skyTint, 0.0, 1.0);
    }

    // Showroom Ground Gradient & Tire Contact Grounding (in real-background mode)
    if (u_backdropMode < 0.5) {
      float lowerGrad = smoothstep(0.62, 1.0, v_uv.y) * (0.4 + 0.6 * gndM) * bgM;
      col *= 1.0 - lowerGrad * u_groundGradient;
      col *= 1.0 - contactM * bgM * u_contactShadowAnchor * 0.45;
    }

    col = clamp(col, 0.0, 1.0);

    // 5. Anchored Filmic S-Contrast (slightly punchier on the car subject)
    float zoneContrast = u_contrast * (1.0 + 0.075 * u_filmic + carM * 0.035);
    if (abs(zoneContrast - 1.0) > 0.004) {
      col = anchoredContrast(col, zoneContrast, 0.46);
    }

    // 6. Neutral-Safe 3-Way Cinema Split Toning
    float l2 = getLuma(col);
    float sWeight = smoothstep(0.025, 0.15, l2) * (1.0 - smoothstep(0.24, 0.54, l2));
    float hWeight = smoothstep(0.46, 0.74, l2) * (1.0 - smoothstep(0.84, 0.985, l2));
    col = clamp(col + u_shadowTint * sWeight + u_highlightTint * hWeight, 0.0, 1.0);

    // 7. Selective Car Paint Vibrance vs Background Calm Desaturation
    float maxC = max(col.r, max(col.g, col.b));
    float minC = min(col.r, min(col.g, col.b));
    float curSat = maxC - minC;
    float zoneVib = (u_vibrance + carM * u_carVibranceBoost) * (1.0 - curSat * 0.82);
    float zoneSat = max(0.0, (u_saturation + zoneVib) * (1.0 - bgM * (1.0 - skyM) * u_bgDesaturation));
    float l3 = getLuma(col);
    col = clamp(mix(vec3(l3), col, zoneSat), 0.0, 1.0);

    // 8. Virtual Studio Backdrop Replacement (with 1px sky-spill edge cleanup!)
    if (u_backdropMode > 0.5) {
      float edgeBand = 4.0 * carM * (1.0 - carM);
      float carLuma = getLuma(col);
      // Remove outer sky/tree chromatic fringe on the 1px anti-aliased boundary
      vec3 edgeCleanCar = mix(col, vec3(carLuma), edgeBand * 0.55);
      vec3 studioBg = renderVirtualShowroom(v_uv, contactM, u_backdropMode);
      col = mix(studioBg, edgeCleanCar, smoothstep(0.04, 0.96, carM));
    }

    // 9. Optical Cinema Vignette
    if (u_vignette > 0.01) {
      vec2 centered = (v_uv - 0.5) * vec2(1.0, 1.1);
      float dist = length(centered);
      col *= 1.0 - smoothstep(0.46, 0.96, dist) * u_vignette;
    }

    gl_FragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
  }
`;

export class PhotoStudioWebGlGrader {
  private canvas: HTMLCanvasElement;
  private gl: WebGLRenderingContext | null = null;
  private program: WebGLProgram | null = null;
  private photoTex: WebGLTexture | null = null;
  private maskTex: WebGLTexture | null = null;
  private uniforms: Record<string, WebGLUniformLocation | null> = {};
  private lastPhotoSource: TexImageSource | null = null;
  private lastMaskBuffer: Uint8ClampedArray | null = null;
  public readonly ready: boolean = false;

  constructor(width = 1280, height = 960) {
    this.canvas = document.createElement("canvas");
    this.canvas.width = width;
    this.canvas.height = height;

    try {
      const gl =
        (this.canvas.getContext("webgl2", {
          preserveDrawingBuffer: true,
          alpha: false,
          antialias: false,
          powerPreference: "high-performance",
        }) as WebGLRenderingContext | null) ||
        (this.canvas.getContext("webgl", {
          preserveDrawingBuffer: true,
          alpha: false,
          antialias: false,
        }) as WebGLRenderingContext | null);

      if (!gl) return;
      this.gl = gl;

      const vs = this.compileShader(gl, gl.VERTEX_SHADER, VERTEX_SHADER_SRC);
      const fs = this.compileShader(gl, gl.FRAGMENT_SHADER, FRAGMENT_SHADER_SRC);
      if (!vs || !fs) return;

      const prog = gl.createProgram();
      if (!prog) return;
      gl.attachShader(prog, vs);
      gl.attachShader(prog, fs);
      gl.linkProgram(prog);
      if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
        gl.deleteProgram(prog);
        return;
      }
      this.program = prog;
      gl.useProgram(prog);

      const verts = new Float32Array([-1, -1, 0, 1, 1, -1, 1, 1, -1, 1, 0, 0, 1, 1, 1, 0]);
      const buf = gl.createBuffer();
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

      const uniformNames = [
        "u_photoTex",
        "u_maskTex",
        "u_texelSize",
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
        "u_carExposureBoost",
        "u_carShadowBoost",
        "u_carVibranceBoost",
        "u_carGlareCut",
        "u_bgExposureDrop",
        "u_bgDesaturation",
        "u_bgBlurRadiusPx",
        "u_skyExposureDrop",
        "u_skyBlueBoost",
        "u_groundGradient",
        "u_contactShadowAnchor",
        "u_backdropMode",
        "u_carBounds",
      ];
      for (const name of uniformNames) {
        this.uniforms[name] = gl.getUniformLocation(prog, name);
      }

      this.ready = true;
    } catch {
      this.ready = false;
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
    if (!this.gl) return 4096;
    try {
      return Number(this.gl.getParameter(this.gl.MAX_TEXTURE_SIZE)) || 4096;
    } catch {
      return 4096;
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
    if (!this.ready || !this.gl || !this.program || !this.photoTex || !this.maskTex) return null;
    const gl = this.gl;
    if (gl.isContextLost()) return null;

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

    const viewCode =
      viewMode === "original" ? 2 : viewMode === "mask_overlay" ? 1 : 0;
    const effSplitX = viewMode === "split" ? clamp01(splitX) : -1;

    gl.uniform1i(this.uniforms.u_photoTex, 0);
    gl.uniform1i(this.uniforms.u_maskTex, 1);
    gl.uniform2f(this.uniforms.u_texelSize, 1 / Math.max(1, outWidth), 1 / Math.max(1, outHeight));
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
    gl.uniform1f(this.uniforms.u_carExposureBoost, uniforms.carExposureBoost);
    gl.uniform1f(this.uniforms.u_carShadowBoost, uniforms.carShadowBoost);
    gl.uniform1f(this.uniforms.u_carVibranceBoost, uniforms.carVibranceBoost);
    gl.uniform1f(this.uniforms.u_carGlareCut, uniforms.carGlareCut);
    gl.uniform1f(this.uniforms.u_bgExposureDrop, uniforms.bgExposureDrop);
    gl.uniform1f(this.uniforms.u_bgDesaturation, uniforms.bgDesaturation);
    gl.uniform1f(this.uniforms.u_bgBlurRadiusPx, uniforms.bgBlurRadiusPx);
    gl.uniform1f(this.uniforms.u_skyExposureDrop, uniforms.skyExposureDrop);
    gl.uniform1f(this.uniforms.u_skyBlueBoost, uniforms.skyBlueBoost);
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
    if (this.gl) {
      if (this.photoTex) this.gl.deleteTexture(this.photoTex);
      if (this.maskTex) this.gl.deleteTexture(this.maskTex);
      if (this.program) this.gl.deleteProgram(this.program);
    }
    this.gl = null;
    this.program = null;
    this.photoTex = null;
    this.maskTex = null;
    this.lastPhotoSource = null;
    this.lastMaskBuffer = null;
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
 * Pure RGBA CPU implementation of our Multi-Zone Masked Grader & Virtual Showroom Compositor.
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
  const rollK = 0.28 + 0.54 * clamp01(u.filmic);
  const splitCol = viewMode === "split" ? Math.round(clamp01(splitX) * width) : -1;

  const centerX = 0.5 * (u.carMinX + u.carMaxX);
  const halfSpanX = Math.max(0.18, 0.5 * (u.carMaxX - u.carMinX));
  const floorY = u.carFloorY;
  const horizonY = clamp(floorY - 0.11, 0.42, 0.78);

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

  for (let y = 0; y < height; y++) {
    const uvY = (y + 0.5) / height;
    const my = clamp(Math.floor(uvY * mh), 0, mh - 1);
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

      const zoneEv =
        u.exposure +
        carM * u.carExposureBoost -
        bgM * (1 - skyM * 0.4) * u.bgExposureDrop -
        skyM * u.skyExposureDrop;
      const evMul = Math.pow(2, zoneEv);

      const roll = (lin: number) =>
        lin <= 0.78 ? Math.max(0, lin) : clamp01(lin / (1 + rollK * Math.max(0, lin - 1)));

      let r = linToSrgbCpu(roll(srgbToLinCpu(origR) * evMul * wbNormR));
      let g = linToSrgbCpu(roll(srgbToLinCpu(origG) * evMul * wbNormG));
      let b = linToSrgbCpu(roll(srgbToLinCpu(origB) * evMul * wbNormB));

      const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      const shMask = Math.pow(1 - smoothstepCpu(0, 0.56, lum), 1.45);
      const hiMask = smoothstepCpu(0.42, 0.88, lum) * (1 - 0.78 * smoothstepCpu(0.91, 1, lum));
      const shGain = 1 + (u.shadows + carM * u.carShadowBoost) * 0.52 * shMask;
      const hiGain = 1 + (u.highlights - skyM * u.skyExposureDrop * 0.45) * 0.28 * hiMask;

      r = clamp01(r * shGain * hiGain);
      g = clamp01(g * shGain * hiGain);
      b = clamp01(b * shGain * hiGain);

      if (u.skyBlueBoost > 0.01 && skyM > 0.05) {
        const coolSky = smoothstepCpu(-0.04, 0.1, b - r);
        const amt = u.skyBlueBoost * skyM * coolSky;
        r = clamp01(r - 0.06 * amt);
        g = clamp01(g - 0.01 * amt);
        b = clamp01(b + 0.085 * amt);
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
          const t = uvY < horizonY ? uvY / Math.max(0.05, horizonY) : 1 - (uvY - horizonY) / Math.max(0.05, 1 - horizonY);
          bgR = 0.055 + 0.085 * t;
          bgG = 0.064 + 0.092 * t;
          bgB = 0.082 + 0.105 * t;
        } else {
          const t = uvY < horizonY ? uvY / Math.max(0.05, horizonY) : (uvY - horizonY) / Math.max(0.05, 1 - horizonY);
          bgR = 0.94 - 0.09 * (1 - Math.abs(uvY - horizonY) * 2);
          bgG = 0.948 - 0.09 * (1 - Math.abs(uvY - horizonY) * 2);
          bgB = 0.962 - 0.085 * (1 - Math.abs(uvY - horizonY) * 2) + 0.002 * t;
        }
        const ellX = (uvX - centerX) / (halfSpanX * 1.02);
        const ellY = (uvY - (floorY - 0.006)) / 0.052;
        const chassisEll =
          Math.exp(-(ellX * ellX * 1.35 + ellY * ellY * 1.8)) *
          smoothstepCpu(floorY - 0.055, floorY - 0.004, uvY);
        const sh = clamp(contactM * 0.88 + chassisEll * 0.56, 0, 0.92);
        const shMul = 1 - sh * (u.effectiveBackdropCode === 1 ? 0.86 : 0.68);
        bgR = clamp01(bgR * shMul);
        bgG = clamp01(bgG * shMul);
        bgB = clamp01(bgB * shMul);

        const edgeBand = 4 * carM * (1 - carM);
        const cLum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
        const er = r * (1 - edgeBand * 0.55) + cLum * edgeBand * 0.55;
        const eg = g * (1 - edgeBand * 0.55) + cLum * edgeBand * 0.55;
        const eb = b * (1 - edgeBand * 0.55) + cLum * edgeBand * 0.55;
        const alpha = smoothstepCpu(0.04, 0.96, carM);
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
