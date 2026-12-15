import type {
  BrandingConfig,
  HalalAmbienceMode,
  HalalAudioLevel,
  OutdoorEnvironment,
  PhotoZone,
} from "./types.js";

/**
 * 100% Salafi Halal Natural SFX & Frame/Atmosphere-Aware Natural Background Ambience DSP Engine.
 *
 * STRICT ISLAMIC COMPLIANCE GUARANTEE:
 * - ZERO musical instruments, ZERO melodies, ZERO harmonies/chords, ZERO pitched oscillators/drones/chimes,
 *   ZERO drums/beats/rhythmic percussion.
 * - Every single sound is synthesized purely from aperiodic filtered natural noise and damped physical
 *   mechanical/material foley impulses (natural outdoor breeze, gentle rain, muffled rain on cabin glass,
 *   quiet luxury cabin/showroom air, mechanical DSLR camera shutter, luxury car door close thud + latch,
 *   damped trunk/tailgate close, velocity whip-air transition, soft leather seat brush, and tactile switchgear click).
 * - Preserves exact sample length of narration & master timelines so 100% TTS subtitle sync is never altered.
 */

export type ConcreteHalalAmbienceMode = Exclude<HalalAmbienceMode, "auto">;

export type AtmosphereTone =
  | "bright_daylight"
  | "golden_warm"
  | "cool_overcast_rain"
  | "stealth_moody"
  | "quiet_cabin_showroom";

export type HalalSfxKind =
  | "intro_shutter"
  | "car_door_close"
  | "trunk_hatch_close"
  | "air_whoosh"
  | "whip_air_whoosh"
  | "latch_click"
  | "leather_brush";

export const HALAL_SFX_LABELS_BG: Record<HalalSfxKind, string> = {
  intro_shutter: "Затвор на камера",
  car_door_close: "Затваряне на врата",
  trunk_hatch_close: "Затваряне на багажник",
  air_whoosh: "Плавен въздушен преход",
  whip_air_whoosh: "Whip въздушен преход",
  latch_click: "Тактилен бутон / детайл",
  leather_brush: "Кожен салон / седалки",
};

export const HALAL_AMBIENCE_LABELS_BG: Record<ConcreteHalalAmbienceMode, string> = {
  outdoor_breeze: "Лек външен вятър / открит въздух",
  gentle_rain: "Тих природен дъжд",
  cabin_air: "Тих изолиран салон / шоурум въздух",
  none: "Без фонов шум",
};

export interface HalalAudioConfig {
  sfxEnabled: boolean;
  sfxLevel: HalalAudioLevel;
  ambienceMode: HalalAmbienceMode;
  ambienceLevel: HalalAudioLevel;
  dynamicZoneCrossfade?: boolean;
}

export interface HalalTimelineCue {
  timeSec: number;
  kind: HalalSfxKind;
  gainScale?: number;
  labelBg?: string;
}

export interface TimelineShotForAudio {
  zone: PhotoZone;
  startSec: number;
  endSec: number;
  shotTag?: string;
  transitionIn?: "none" | "fade" | "dissolve" | "whip_zoom";
  speedRamp?: "none" | "hero_reveal" | "cinema_velocity" | "gentle_settle";
  isContinuationCut?: boolean;
  motionScore?: number;
  environment?: OutdoorEnvironment;
}

export interface SfxCueBuildOptions {
  engineWindows?: ReadonlyArray<{ startSec: number; endSec: number }>;
  speechWindows?: ReadonlyArray<{ startSec: number; endSec: number }>;
  outroStartSec?: number | null;
}

export interface ClipAtmosphereOpticalHint {
  included?: boolean;
  zone?: PhotoZone;
  meanLuma?: number;
  meanSaturation?: number;
  warmthBias?: number;
  isMixedWalkaround?: boolean;
  filename?: string;
}

export interface PhotoAtmosphereOpticalHint {
  excluded?: boolean;
  zone?: PhotoZone;
  environment?: OutdoorEnvironment;
  outdoorScore?: number;
}

export interface VideoAtmosphereAnalysis {
  requestedMode: HalalAmbienceMode;
  resolvedExteriorMode: ConcreteHalalAmbienceMode;
  resolvedInteriorMode: ConcreteHalalAmbienceMode;
  tone: AtmosphereTone;
  dynamicZoneCrossfade: boolean;
  exteriorRatio: number;
  interiorRatio: number;
  hasWalkaroundTransition: boolean;
  labelBg: string;
  reasonBg: string;
}

export const DEFAULT_HALAL_AUDIO_CONFIG: HalalAudioConfig = {
  sfxEnabled: true,
  sfxLevel: "medium",
  ambienceMode: "outdoor_breeze",
  ambienceLevel: "medium",
  dynamicZoneCrossfade: true,
};

export function resolveHalalAudioConfig(
  branding?: Partial<BrandingConfig> | null,
): HalalAudioConfig {
  const ambienceMode: HalalAmbienceMode =
    branding?.halalAmbienceMode === "auto" ||
    branding?.halalAmbienceMode === "gentle_rain" ||
    branding?.halalAmbienceMode === "cabin_air" ||
    branding?.halalAmbienceMode === "none" ||
    branding?.halalAmbienceMode === "outdoor_breeze"
      ? branding.halalAmbienceMode
      : DEFAULT_HALAL_AUDIO_CONFIG.ambienceMode;

  const sfxLevel: HalalAudioLevel =
    branding?.halalSfxLevel === "subtle" ? "subtle" : "medium";
  const ambienceLevel: HalalAudioLevel =
    branding?.halalAmbienceLevel === "subtle" ? "subtle" : "medium";

  return {
    sfxEnabled: branding?.halalSfxEnabled !== false,
    sfxLevel,
    ambienceMode,
    ambienceLevel,
    dynamicZoneCrossfade: true,
  };
}

/**
 * Analyzes the video's frames, optical lighting/weather warmth, color grade preset,
 * exterior/interior balance, and active audio tracks to automatically choose the most
 * natural background noise bed and acoustic space transitions.
 */
export function analyzeVideoAtmosphereForAudio(params: {
  requestedMode?: HalalAmbienceMode;
  dynamicZoneCrossfade?: boolean;
  clips?: ReadonlyArray<ClipAtmosphereOpticalHint>;
  photos?: ReadonlyArray<PhotoAtmosphereOpticalHint>;
  shots?: ReadonlyArray<TimelineShotForAudio>;
  colorGradePreset?: string | null;
  temperatureOffset?: number;
  contextText?: string;
  hasEngineIntro?: boolean;
  hasHumanSpeech?: boolean;
}): VideoAtmosphereAnalysis {
  const requestedMode: HalalAmbienceMode = params.requestedMode || "auto";
  const wantDynamicCrossfade = params.dynamicZoneCrossfade !== false;

  const activeClips = (params.clips || []).filter((c) => c.included !== false);
  const activePhotos = (params.photos || []).filter((p) => !p.excluded);
  const shots = params.shots || [];

  // 1. Measure Exterior vs Interior temporal/frame ratio
  let extWeight = 0;
  let intWeight = 0;
  let hasWalkaroundTransition = false;

  if (shots.length > 0) {
    for (let i = 0; i < shots.length; i++) {
      const s = shots[i];
      const dur = Math.max(0.2, (s.endSec || 0) - (s.startSec || 0));
      if (s.zone === "interior") intWeight += dur;
      else extWeight += dur;
      if (i > 0 && shots[i - 1].zone !== s.zone) {
        hasWalkaroundTransition = true;
      }
    }
  } else if (activeClips.length > 0) {
    for (const c of activeClips) {
      if (c.isMixedWalkaround) {
        extWeight += 0.55;
        intWeight += 0.45;
        hasWalkaroundTransition = true;
      } else if (c.zone === "interior") {
        intWeight += 1;
      } else {
        extWeight += 1;
      }
    }
    if (extWeight > 0 && intWeight > 0) hasWalkaroundTransition = true;
  } else if (activePhotos.length > 0) {
    for (const p of activePhotos) {
      if (p.zone === "interior") intWeight += 1;
      else extWeight += 1;
    }
    if (extWeight > 0 && intWeight > 0) hasWalkaroundTransition = true;
  } else {
    extWeight = 1;
  }

  const totalZoneWeight = Math.max(0.001, extWeight + intWeight);
  const exteriorRatio = Math.round((extWeight / totalZoneWeight) * 100) / 100;
  const interiorRatio = Math.round((1 - exteriorRatio) * 100) / 100;

  // 2. Measure optical brightness, color saturation, warmth & indoor/outdoor environment
  let avgLuma = 128;
  let avgSat = 52;
  let avgWarmth = 2;
  if (activeClips.length > 0) {
    let lSum = 0;
    let sSum = 0;
    let wSum = 0;
    let cnt = 0;
    for (const c of activeClips) {
      if (typeof c.meanLuma === "number" && Number.isFinite(c.meanLuma)) {
        lSum += c.meanLuma;
        sSum += typeof c.meanSaturation === "number" ? c.meanSaturation : 50;
        wSum += typeof c.warmthBias === "number" ? c.warmthBias : 0;
        cnt++;
      }
    }
    if (cnt > 0) {
      avgLuma = lSum / cnt;
      avgSat = sSum / cnt;
      avgWarmth = wSum / cnt;
    }
  }

  let indoorPhotoRatio = 0;
  if (activePhotos.length > 0) {
    const extPhotos = activePhotos.filter((p) => (p.zone || "exterior") === "exterior");
    const pool = extPhotos.length > 0 ? extPhotos : activePhotos;
    const indoorCount = pool.filter(
      (p) =>
        p.environment === "indoor_showroom" ||
        (typeof p.outdoorScore === "number" && p.outdoorScore < 0.42),
    ).length;
    indoorPhotoRatio = indoorCount / Math.max(1, pool.length);
  }

  const combinedText = [
    params.contextText || "",
    ...activeClips.map((c) => c.filename || ""),
  ]
    .join(" ")
    .toLowerCase();
  const hasExplicitRainHint = /(?:rain|rainy|wet|storm|дъжд|мокро|буря)/i.test(combinedText);
  const hasExplicitShowroomHint = /(?:showroom|garage|indoor|шоурум|гараж|хале)/i.test(
    combinedText,
  );

  const preset = params.colorGradePreset || "";
  const tempOff = params.temperatureOffset || 0;

  // 3. Decide Concrete Exterior Mode + Spectral Atmosphere Tone
  let resolvedExteriorMode: ConcreteHalalAmbienceMode;
  let tone: AtmosphereTone = "bright_daylight";
  let autoReasonBg = "";

  const determineToneForMode = (mode: ConcreteHalalAmbienceMode): AtmosphereTone => {
    if (mode === "gentle_rain") return "cool_overcast_rain";
    if (mode === "cabin_air") {
      return preset === "dark_matte_stealth" || avgLuma < 92
        ? "stealth_moody"
        : "quiet_cabin_showroom";
    }
    if (preset === "golden_sunset_warm" || avgWarmth >= 11 || tempOff >= 0.14) {
      return "golden_warm";
    }
    if (preset === "dark_matte_stealth" || avgLuma < 96) {
      return "stealth_moody";
    }
    return "bright_daylight";
  };

  if (requestedMode !== "auto") {
    resolvedExteriorMode = requestedMode;
    tone = determineToneForMode(requestedMode);
    autoReasonBg =
      requestedMode === "none"
        ? "Фоновият шум е изключен (остават само глас, двигател и SFX)."
        : `Ръчно избран фон: ${HALAL_AMBIENCE_LABELS_BG[requestedMode]}.`;
  } else {
    // AUTOMATIC FRAME & ATMOSPHERE SELECTION
    const isCoolOvercastWet =
      hasExplicitRainHint ||
      (activeClips.length > 0 &&
        exteriorRatio >= 0.25 &&
        avgWarmth <= -8.5 &&
        avgSat <= 42 &&
        avgLuma >= 58 &&
        avgLuma <= 144 &&
        tempOff <= 0.05);

    const isPredominantlyCabinOrShowroom =
      interiorRatio >= 0.75 ||
      indoorPhotoRatio >= 0.6 ||
      hasExplicitShowroomHint ||
      (preset === "dark_matte_stealth" && activeClips.length > 0 && avgLuma < 84) ||
      (preset === "clean_showroom_daylight" &&
        activeClips.length > 0 &&
        avgLuma < 102 &&
        avgSat < 38);

    if (isCoolOvercastWet) {
      resolvedExteriorMode = "gentle_rain";
      tone = "cool_overcast_rain";
      autoReasonBg = hasExplicitRainHint
        ? "Открита е дъждовна/мокра атмосфера в кадрите → избран е тих природен дъжд."
        : "Хладна облачна светлина и ниска наситеност в кадрите → избран е тих природен дъжд.";
    } else if (isPredominantlyCabinOrShowroom) {
      resolvedExteriorMode = "cabin_air";
      tone =
        preset === "dark_matte_stealth" || avgLuma < 92
          ? "stealth_moody"
          : "quiet_cabin_showroom";
      autoReasonBg =
        interiorRatio >= 0.75
          ? "Преобладават вътрешни кадри в салона → избран е тих изолиран въздух в купето."
          : preset === "dark_matte_stealth"
            ? "Тъмна Dark Stealth / студийна атмосфера → избран е дълбок спокоен студиен въздух."
            : "Затворена шоурум / студийна среда → избран е чист шоурум въздух.";
    } else {
      resolvedExteriorMode = "outdoor_breeze";
      tone = determineToneForMode("outdoor_breeze");
      if (tone === "golden_warm") {
        autoReasonBg =
          "Топла слънчева/залезна светлина във външните кадри → избран е мек топъл външен бриз.";
      } else if (tone === "stealth_moody") {
        autoReasonBg =
          "Драматичен кино контраст във външните кадри → избран е плътен спокоен вечерен въздух.";
      } else {
        autoReasonBg =
          "Открити дневни външни кадри → избран е естествен лек външен вятър.";
      }
    }
  }

  const effectiveDynamicCrossfade =
    wantDynamicCrossfade &&
    resolvedExteriorMode !== "none" &&
    resolvedExteriorMode !== "cabin_air" &&
    hasWalkaroundTransition;

  const resolvedInteriorMode: ConcreteHalalAmbienceMode =
    resolvedExteriorMode === "none"
      ? "none"
      : wantDynamicCrossfade
        ? "cabin_air"
        : resolvedExteriorMode;

  let labelBg = HALAL_AMBIENCE_LABELS_BG[resolvedExteriorMode];
  if (effectiveDynamicCrossfade) {
    labelBg =
      resolvedExteriorMode === "gentle_rain"
        ? "Тих дъжд (отвън) ↔ Приглушен дъжд в купето (интериор)"
        : "Лек външен вятър (отвън) ↔ Тих изолиран салон (интериор)";
    autoReasonBg +=
      " При влизане в интериора звукът плавно се изолира зад затворените стъкла на купето.";
  }

  return {
    requestedMode,
    resolvedExteriorMode,
    resolvedInteriorMode,
    tone,
    dynamicZoneCrossfade: effectiveDynamicCrossfade,
    exteriorRatio,
    interiorRatio,
    hasWalkaroundTransition,
    labelBg,
    reasonBg: autoReasonBg,
  };
}

/**
 * Deterministic Xorshift32 PRNG (purely aperiodic noise source — zero periodic oscillators).
 */
function createNoisePrng(seed = 0x51a7f319): () => number {
  let state = seed >>> 0 || 1;
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return ((state >>> 0) / 0xffffffff) * 2 - 1;
  };
}

function isWindowOverlapping(
  tSec: number,
  windows?: ReadonlyArray<{ startSec: number; endSec: number }>,
  padSec = 0.08,
): boolean {
  if (!windows || windows.length === 0) return false;
  for (const w of windows) {
    if (tSec >= w.startSec - padSec && tSec <= w.endSec + padSec) return true;
  }
  return false;
}

const INTERIOR_TECH_TAG_RE =
  /(gauges|screen|camera_screen|gear_climate|climate|audio|door_panel|key_fob)/i;
const INTERIOR_SEAT_TAG_RE = /(front_seats|rear_seats)/i;
const EXTERIOR_CLOSEUP_TAG_RE =
  /(wheel|brakes|headlight|taillight|grille|mirror|engine|exhaust|detail)/i;

/**
 * Builds crisp, frame-matched & sound-aware natural foley cue points strictly synchronized
 * with the visual shot timeline, camera transitions, speed ramps, engine roar, and speech windows:
 * - Opening hero reveal (`t = 0.03s`): soft DSLR camera shutter click (automatically suppressed if
 *   a cold-start car engine roar is playing at `t = 0.0s`, handing off cleanly after the engine rev!)
 * - `Exterior -> Interior` (`int_trunk`): damped tailgate/trunk hatch close + latch
 * - `Exterior -> Interior` (cabin): solid luxury damped car door close + double mechanical latch
 * - `Interior -> Interior` (`int_front_seats` / `int_rear_seats`): warm luxury leather/Alcantara brush
 * - `Interior -> Interior` (`int_gauges` / `int_screen_console` / controls): tactile switchgear click
 * - `whip_zoom` / `cinema_velocity` speed-ramp cuts: dynamic velocity-matched natural air rush
 * - `Interior -> Exterior` & wide smooth cuts: whisper-light unpitched natural air breath
 */
export function buildHalalSfxCuesFromShots(
  shots: readonly TimelineShotForAudio[],
  totalDurationSec: number,
  options?: SfxCueBuildOptions,
): HalalTimelineCue[] {
  if (totalDurationSec <= 0.4) return [];

  const engineWindows = options?.engineWindows || [];
  const speechWindows = options?.speechWindows || [];
  const cues: HalalTimelineCue[] = [];
  let lastCueSec = -10;

  const pushCue = (timeSec: number, kind: HalalSfxKind, baseScale = 1.0) => {
    const clampedT = Math.max(0.02, Math.min(totalDurationSec - 0.18, Number(timeSec.toFixed(3))));
    let scale = baseScale;
    if (isWindowOverlapping(clampedT, engineWindows, 0.05)) {
      scale *= 0.28;
    } else if (isWindowOverlapping(clampedT, speechWindows, 0.04)) {
      scale *= 0.72;
    }
    cues.push({
      timeSec: clampedT,
      kind,
      gainScale: Math.round(scale * 1000) / 1000,
      labelBg: HALAL_SFX_LABELS_BG[kind],
    });
    lastCueSec = clampedT;
  };

  // 1. Opening cue coordinated with engine intro & opening shot zone
  const introEngine = engineWindows.find((w) => w.startSec < 0.38 && w.endSec > 0.5);
  const firstShot = shots[0];
  if (!introEngine) {
    if (firstShot && firstShot.zone === "interior") {
      const openKind: HalalSfxKind =
        firstShot.shotTag && INTERIOR_SEAT_TAG_RE.test(firstShot.shotTag)
          ? "leather_brush"
          : "intro_shutter";
      pushCue(0.03, openKind, openKind === "intro_shutter" ? 0.85 : 0.92);
    } else {
      pushCue(0.03, "intro_shutter", 1.0);
    }
  }

  // 2. Per-shot visual & physical transition cues
  for (let i = 1; i < shots.length; i++) {
    const prev = shots[i - 1];
    const curr = shots[i];
    const t = curr.startSec;
    if (!Number.isFinite(t) || t < 0.32 || t > totalDurationSec - 0.3) continue;

    const isWhip =
      curr.transitionIn === "whip_zoom" || curr.speedRamp === "cinema_velocity";

    if (prev.zone === "exterior" && curr.zone === "interior") {
      // Entering trunk vs entering luxury passenger cabin
      if (t - lastCueSec >= 0.62) {
        const isTrunk = Boolean(curr.shotTag && /int_trunk/i.test(curr.shotTag));
        pushCue(
          Math.max(0.24, t - 0.05),
          isTrunk ? "trunk_hatch_close" : "car_door_close",
          1.0,
        );
      }
    } else if (prev.zone === "interior" && curr.zone === "exterior") {
      // Stepping back outside to exterior / road presence
      if (t - lastCueSec >= 0.68) {
        pushCue(
          Math.max(0.25, t - (isWhip ? 0.05 : 0.06)),
          isWhip ? "whip_air_whoosh" : "air_whoosh",
          1.0,
        );
      }
    } else if (curr.isContinuationCut && prev.zone === curr.zone) {
      // Continuation crop cut of the same clip: only accent intentional whip-zoom punch-ins
      if (isWhip && t - lastCueSec >= 1.15) {
        pushCue(Math.max(0.25, t - 0.045), "whip_air_whoosh", 0.82);
      }
    } else if (curr.zone === "interior" && prev.zone === "interior") {
      // Cabin-to-cabin shot progression: tailor foley to exact interior part!
      const minGap = isWhip ? 0.82 : 0.96;
      if (t - lastCueSec >= minGap) {
        if (curr.shotTag && /int_trunk/i.test(curr.shotTag)) {
          pushCue(Math.max(0.25, t - 0.04), "trunk_hatch_close", 0.92);
        } else if (curr.shotTag && INTERIOR_SEAT_TAG_RE.test(curr.shotTag)) {
          pushCue(Math.max(0.25, t - 0.03), "leather_brush", 0.98);
        } else if (curr.shotTag && INTERIOR_TECH_TAG_RE.test(curr.shotTag)) {
          pushCue(Math.max(0.25, t - 0.012), "latch_click", 0.98);
        } else if (isWhip) {
          pushCue(Math.max(0.25, t - 0.045), "air_whoosh", 0.84);
        } else {
          pushCue(Math.max(0.25, t - 0.025), "leather_brush", 0.88);
        }
      }
    } else {
      // Exterior-to-exterior shot progression
      const minGap = isWhip ? 0.85 : 1.04;
      if (t - lastCueSec >= minGap) {
        const isCloseUp = Boolean(
          curr.shotTag && EXTERIOR_CLOSEUP_TAG_RE.test(curr.shotTag),
        );
        if (isWhip) {
          pushCue(Math.max(0.25, t - 0.05), "whip_air_whoosh", 0.96);
        } else if (isCloseUp) {
          const isStaticMacro =
            typeof curr.motionScore === "number" && curr.motionScore < 0.052;
          pushCue(
            Math.max(0.25, t - 0.015),
            isStaticMacro ? "intro_shutter" : "latch_click",
            isStaticMacro ? 0.78 : 0.95,
          );
        } else {
          pushCue(Math.max(0.25, t - 0.06), "air_whoosh", 0.96);
        }
      }
    }
  }

  // 3. If intro engine roar suppressed opening shutter, place a clean air handoff cue right as engine finishes
  if (
    introEngine &&
    introEngine.endSec > 0.7 &&
    introEngine.endSec < totalDurationSec - 0.75
  ) {
    const handoffSec = introEngine.endSec + 0.05;
    const hasNearbyCue = cues.some((c) => Math.abs(c.timeSec - handoffSec) < 0.42);
    if (!hasNearbyCue) {
      cues.push({
        timeSec: Number(handoffSec.toFixed(3)),
        kind: "air_whoosh",
        gainScale: 0.85,
        labelBg: HALAL_SFX_LABELS_BG.air_whoosh,
      });
    }
  }

  // 4. Gentle air settle entering the final IS AUTO Varna outro card
  if (
    typeof options?.outroStartSec === "number" &&
    options.outroStartSec > 0.8 &&
    options.outroStartSec < totalDurationSec - 0.45
  ) {
    const outroCueSec = Math.max(0.4, options.outroStartSec - 0.06);
    const hasNearbyCue = cues.some((c) => Math.abs(c.timeSec - outroCueSec) < 0.75);
    if (!hasNearbyCue) {
      cues.push({
        timeSec: Number(outroCueSec.toFixed(3)),
        kind: "air_whoosh",
        gainScale: 0.68,
        labelBg: HALAL_SFX_LABELS_BG.air_whoosh,
      });
    }
  }

  cues.sort((a, b) => a.timeSec - b.timeSec);
  return cues;
}

/**
 * Builds a smooth per-sample `interiorBlend` curve (0 = open exterior air, 1 = insulated cabin interior)
 * with 260ms raised-cosine transitions at every Exterior <-> Interior boundary so there are zero clicks
 * or sudden background-noise jumps when entering or leaving the car!
 */
function buildSmoothInteriorZoneCurve(
  lengthSamples: number,
  sampleRate: number,
  shots: readonly TimelineShotForAudio[],
  enableCrossfade: boolean,
): Float32Array {
  const curve = new Float32Array(lengthSamples);
  if (!enableCrossfade || shots.length === 0 || lengthSamples <= 0) {
    return curve;
  }

  // Fill raw 0/1 zone target per sample
  for (const s of shots) {
    const val = s.zone === "interior" ? 1 : 0;
    if (val === 0) continue;
    const i0 = Math.max(0, Math.min(lengthSamples, Math.round(s.startSec * sampleRate)));
    const i1 = Math.max(i0, Math.min(lengthSamples, Math.round(s.endSec * sampleRate)));
    curve.fill(1, i0, i1);
  }

  // Smooth with a 1-pole bidirectional / causal 240ms envelope follower for natural door-seal transition
  const smoothAlpha = 1 - Math.exp(-1 / Math.max(1, sampleRate * 0.085));
  let state = curve[0] || 0;
  for (let i = 0; i < lengthSamples; i++) {
    state += smoothAlpha * (curve[i] - state);
    curve[i] = state;
  }
  return curve;
}

/**
 * Generates a pure non-musical natural ambient noise bed (no tones, no pitches, no instruments),
 * dynamically shaped to the video's visual atmosphere tone AND smoothly morphing between open-air
 * exterior acoustics and insulated luxury cabin acoustics when `dynamicZoneCrossfade` is active!
 */
function generateNaturalAmbienceBed(params: {
  lengthSamples: number;
  sampleRate: number;
  mode: ConcreteHalalAmbienceMode;
  tone?: AtmosphereTone;
  shots?: readonly TimelineShotForAudio[];
  dynamicZoneCrossfade?: boolean;
  outroStartSec?: number | null;
  seed: number;
}): Float32Array {
  const { lengthSamples, sampleRate, mode, seed } = params;
  const out = new Float32Array(lengthSamples);
  if (mode === "none" || lengthSamples <= 0) return out;

  const tone: AtmosphereTone = params.tone || "bright_daylight";
  const canZoneMorph =
    Boolean(params.dynamicZoneCrossfade) &&
    mode !== "cabin_air" &&
    Boolean(params.shots && params.shots.some((s) => s.zone === "interior") && params.shots.some((s) => s.zone !== "interior"));

  const interiorCurve = canZoneMorph
    ? buildSmoothInteriorZoneCurve(lengthSamples, sampleRate, params.shots || [], true)
    : null;

  const rand = createNoisePrng(seed ^ 0x9e3779b9);

  // Paul Kellet pink-noise approximation state (pure broadband aperiodic spectrum)
  let b0 = 0;
  let b1 = 0;
  let b2 = 0;
  let b3 = 0;
  let b4 = 0;
  let b5 = 0;
  let b6 = 0;

  // One-pole filter states (HPF removes DC/sub-mud; cascaded LPF gives smooth natural air shape)
  let hpPrevIn = 0;
  let hpPrevOut = 0;
  let lp1 = 0;
  let lp2 = 0;

  // Ultra-slow random-walk organic gust modulators (aperiodic — zero periodic LFO!)
  let gustRaw = 0;
  let gustSmooth = 0;
  let cutoffWalk = 0;

  // Rain micro-droplet transient state
  let dropEnv = 0;
  let dropHp = 0;
  let dropLp = 0;

  let airLp = 0;

  const baseHpHz = mode === "gentle_rain" ? 150 : tone === "stealth_moody" ? 58 : 68;
  const hpCoeff = Math.exp((-2 * Math.PI * baseHpHz) / sampleRate);
  const gustRate = 1 / (sampleRate * 1.4);
  const walkRate = 1 / (sampleRate * 0.9);
  const fadeSamples = Math.min(Math.round(sampleRate * 0.35), Math.floor(lengthSamples / 4));
  const outroStartSample =
    typeof params.outroStartSec === "number" && params.outroStartSec > 0
      ? Math.round(params.outroStartSec * sampleRate)
      : lengthSamples;

  // Spectral contour presets matched to optical visual atmosphere (audible on phone speakers & headphones)
  const breezeBaseHz =
    tone === "golden_warm" ? 510 : tone === "stealth_moody" ? 420 : 620;
  const breezeSpanHz =
    tone === "golden_warm" ? 640 : tone === "stealth_moody" ? 490 : 780;
  const breezeGustDepth =
    tone === "stealth_moody" ? 1.15 : tone === "golden_warm" ? 1.55 : 1.85;

  for (let i = 0; i < lengthSamples; i++) {
    const white = rand();
    const intMix = interiorCurve ? interiorCurve[i] : 0; // 0 = outside, 1 = inside closed cabin

    // Broadband pink noise
    b0 = 0.99886 * b0 + white * 0.0555179;
    b1 = 0.99332 * b1 + white * 0.0750759;
    b2 = 0.96900 * b2 + white * 0.1538520;
    b3 = 0.86650 * b3 + white * 0.3104856;
    b4 = 0.55000 * b4 + white * 0.5329522;
    b5 = -0.7616 * b5 - white * 0.0168980;
    const pink = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362) * 0.11;
    b6 = white * 0.115926;

    // Aperiodic slow organic envelope walk
    gustRaw = gustRaw * (1 - gustRate) + rand() * gustRate * 18;
    gustSmooth = gustSmooth * (1 - gustRate * 0.6) + gustRaw * (gustRate * 0.6);
    cutoffWalk = cutoffWalk * (1 - walkRate) + rand() * walkRate * 14;

    let sample = 0;

    if (mode === "outdoor_breeze") {
      // Outside: open-air breeze shaped to daylight/sunset/moody tone with gentle upper-air breath (350..2200 Hz).
      // Inside cabin (intMix -> 1): upper wind breath disappears behind double-glazed glass into quiet cabin_air!
      const extCutHz = Math.max(300, Math.min(1650, breezeBaseHz + cutoffWalk * breezeSpanHz));
      const intCutHz = Math.max(200, Math.min(470, 315 + cutoffWalk * 185));
      const cutHz = extCutHz * (1 - intMix) + intCutHz * intMix;

      const extGust = Math.max(0.58, Math.min(1.45, 0.96 + gustSmooth * breezeGustDepth));
      const gustMod = extGust * (1 - intMix) + 0.96 * intMix;
      const zoneInsulation = 1.0 - intMix * 0.3;

      const a = 1 - Math.exp((-2 * Math.PI * cutHz) / sampleRate);
      lp1 += a * (pink - lp1);
      lp2 += a * (lp1 - lp2);

      const upperAirCutHz = Math.min(2350, extCutHz * 1.55);
      const aAir = 1 - Math.exp((-2 * Math.PI * upperAirCutHz) / sampleRate);
      const airSrc = pink * 0.85 + white * 0.045;
      airLp += aAir * (airSrc - airLp);
      const blendedBreeze = lp2 * 0.78 + airLp * (0.34 * (1 - intMix * 0.9));

      const hpOut = hpCoeff * (hpPrevOut + blendedBreeze - hpPrevIn);
      hpPrevIn = blendedBreeze;
      hpPrevOut = hpOut;
      sample = hpOut * gustMod * 1.45 * zoneInsulation;
    } else if (mode === "gentle_rain") {
      // Outside: soft calm natural rain bed + sparse water micro-droplets.
      // Inside cabin (intMix -> 1): rain becomes muffled (< 580 Hz) through insulated windshield glass!
      const extCutHz = Math.max(1950, Math.min(3650, 2650 + cutoffWalk * 950));
      const intCutHz = Math.max(350, Math.min(660, 500 + cutoffWalk * 175));
      const cutHz = extCutHz * (1 - intMix) + intCutHz * intMix;

      const a = 1 - Math.exp((-2 * Math.PI * cutHz) / sampleRate);
      const bed = pink * (0.8 + intMix * 0.14) + white * (0.09 * (1 - intMix * 0.86));
      lp1 += a * (bed - lp1);
      lp2 += a * (lp1 - lp2);
      const filteredRain = lp1 * (1 - intMix * 0.68) + lp2 * (intMix * 0.68);

      const hpOut = hpCoeff * (hpPrevOut + filteredRain - hpPrevIn);
      hpPrevIn = filteredRain;
      hpPrevOut = hpOut;

      // Occasional tiny soft droplet impulse (muted by 84% when inside closed cabin)
      if (Math.abs(rand()) > 0.9996) {
        dropEnv = Math.min(1, dropEnv + 0.36 + Math.abs(rand()) * 0.36);
      }
      dropEnv *= Math.exp(-1 / (sampleRate * 0.0032));
      const dWhite = rand() * dropEnv;
      dropLp += 0.28 * (dWhite - dropLp);
      dropHp = 0.84 * (dropHp + dropLp - dWhite * 0.15);

      const dropMix = 0.24 * (1 - intMix * 0.84);
      const rainSwell = Math.max(0.82, Math.min(1.18, 1.0 + gustSmooth * 0.8 * (1 - intMix * 0.5)));
      const cabinInsulation = 1.0 - intMix * 0.25;
      sample = (hpOut * 0.82 + dropHp * dropMix) * rainSwell * cabinInsulation;
    } else {
      // "cabin_air": smooth warm natural luxury cabin / showroom air texture (80..860 Hz)
      const baseCabinHz = tone === "stealth_moody" ? 360 : 445;
      const cutHz = Math.max(240, Math.min(860, baseCabinHz + cutoffWalk * 290));
      const a = 1 - Math.exp((-2 * Math.PI * cutHz) / sampleRate);
      lp1 += a * (pink - lp1);
      lp2 += a * (lp1 - lp2);
      const cabinBlended = lp2 * 0.8 + lp1 * 0.24;
      const hpOut = hpCoeff * (hpPrevOut + cabinBlended - hpPrevIn);
      hpPrevIn = cabinBlended;
      hpPrevOut = hpOut;
      sample = hpOut * 1.35;
    }

    // Gentle luxury settle during final outro card (if present) + smooth fade-in/out at video edges
    let edgeGain = 1;
    if (i > outroStartSample && lengthSamples > outroStartSample) {
      const outroProg = (i - outroStartSample) / Math.max(1, lengthSamples - outroStartSample);
      edgeGain *= 1 - 0.38 * Math.min(1, outroProg * 1.4);
    }
    if (fadeSamples > 0) {
      if (i < fadeSamples) edgeGain *= i / fadeSamples;
      else if (i > lengthSamples - fadeSamples) edgeGain *= (lengthSamples - i) / fadeSamples;
    }
    out[i] = sample * edgeGain;
  }

  // Normalize bed RMS to a consistent audible reference (-17.7 dBFS RMS before user level gain)
  let sumSq = 0;
  for (let i = 0; i < out.length; i++) sumSq += out[i] * out[i];
  const rms = Math.sqrt(sumSq / Math.max(1, out.length));
  if (rms > 1e-6) {
    const scale = 0.13 / rms;
    for (let i = 0; i < out.length; i++) out[i] *= scale;
  }

  return out;
}

function stampNormalizedAperiodicImpulse(
  target: Float32Array,
  startSample: number,
  impulse: Float32Array,
  targetPeak: number,
): void {
  if (targetPeak <= 0 || impulse.length === 0) return;
  let rawPeak = 0;
  for (let i = 0; i < impulse.length; i++) {
    const a = Math.abs(impulse[i]);
    if (a > rawPeak) rawPeak = a;
  }
  if (rawPeak <= 1e-7) return;
  const scale = targetPeak / rawPeak;
  for (let i = 0; i < impulse.length; i++) {
    const idx = startSample + i;
    if (idx < 0 || idx >= target.length) continue;
    target[idx] += impulse[i] * scale;
  }
}

/**
 * Adds a single pure non-musical natural foley SFX directly into `target` at `startSample`.
 * 100% aperiodic noise + physical damping envelopes — ZERO sinusoidal or pitched oscillators!
 * Each physical impulse is peak-calibrated so `gain = 1.0` delivers `0.80..0.92` true peak
 * with clear mid-band presence on both smartphone speakers and studio headphones.
 */
export function stampHalalFoleySfx(
  target: Float32Array,
  sampleRate: number,
  startSample: number,
  kind: HalalSfxKind,
  gain: number,
  seed: number,
): void {
  if (gain <= 0) return;
  const rand = createNoisePrng(seed);

  if (kind === "intro_shutter") {
    // Crisp authentic DSLR mechanical shutter (mirror flip + curtain tap, 62ms, zero pitch)
    const durSamples = Math.round(sampleRate * 0.062);
    const secondOffset = Math.round(sampleRate * 0.018);
    const imp = new Float32Array(durSamples);
    let lp1 = 0;
    let hp1 = 0;
    let prevIn = 0;
    const hpA = Math.exp((-2 * Math.PI * 820) / sampleRate);
    const lpA = 1 - Math.exp((-2 * Math.PI * 4800) / sampleRate);

    for (let i = 0; i < durSamples; i++) {
      const t1 = i / sampleRate;
      const env1 = Math.min(1, t1 / 0.0014) * Math.exp(-t1 / 0.0072);
      let env2 = 0;
      if (i >= secondOffset) {
        const t2 = (i - secondOffset) / sampleRate;
        env2 = Math.min(1, t2 / 0.0011) * Math.exp(-t2 / 0.0058) * 0.82;
      }

      const raw = rand() * (env1 + env2);
      lp1 += lpA * (raw - lp1);
      hp1 = hpA * (hp1 + lp1 - prevIn);
      prevIn = lp1;
      imp[i] = hp1;
    }
    stampNormalizedAperiodicImpulse(target, startSample, imp, 0.88 * gain);
    return;
  }

  if (kind === "car_door_close") {
    // Solid damped luxury car door close (low-frequency air thud + mid-door panel body + brief double latch, 185ms)
    // Purely aperiodic filtered noise — ZERO sine oscillator / ZERO tonal sub-drop!
    const durSamples = Math.round(sampleRate * 0.185);
    const latch1At = Math.round(sampleRate * 0.011);
    const latch2At = Math.round(sampleRate * 0.031);
    const imp = new Float32Array(durSamples);

    let thudLp1 = 0;
    let thudLp2 = 0;
    let thudHp = 0;
    let thudPrev = 0;
    const thudLpA = 1 - Math.exp((-2 * Math.PI * 165) / sampleRate);
    const thudHpA = Math.exp((-2 * Math.PI * 44) / sampleRate);

    let bodyLp = 0;
    let bodyHp = 0;
    let bodyPrev = 0;
    const bodyLpA = 1 - Math.exp((-2 * Math.PI * 520) / sampleRate);
    const bodyHpA = Math.exp((-2 * Math.PI * 155) / sampleRate);

    let clickLp = 0;
    let clickHp = 0;
    let clickPrev = 0;
    const clickLpA = 1 - Math.exp((-2 * Math.PI * 3600) / sampleRate);
    const clickHpA = Math.exp((-2 * Math.PI * 1200) / sampleRate);

    for (let i = 0; i < durSamples; i++) {
      const t = i / sampleRate;
      const thudEnv = Math.min(1, t / 0.006) * Math.exp(-t / 0.04);
      const nThud = rand() * thudEnv;
      thudLp1 += thudLpA * (nThud - thudLp1);
      thudLp2 += thudLpA * (thudLp1 - thudLp2);
      thudHp = thudHpA * (thudHp + thudLp2 - thudPrev);
      thudPrev = thudLp2;

      const bodyEnv = Math.min(1, t / 0.0035) * Math.exp(-t / 0.024);
      const nBody = rand() * bodyEnv;
      bodyLp += bodyLpA * (nBody - bodyLp);
      bodyHp = bodyHpA * (bodyHp + bodyLp - bodyPrev);
      bodyPrev = bodyLp;

      let clickEnv = 0;
      if (i >= latch1At) {
        const tc1 = (i - latch1At) / sampleRate;
        clickEnv += Math.min(1, tc1 / 0.001) * Math.exp(-tc1 / 0.005) * 0.58;
      }
      if (i >= latch2At) {
        const tc2 = (i - latch2At) / sampleRate;
        clickEnv += Math.min(1, tc2 / 0.001) * Math.exp(-tc2 / 0.006) * 0.42;
      }
      const nClick = rand() * clickEnv;
      clickLp += clickLpA * (nClick - clickLp);
      clickHp = clickHpA * (clickHp + clickLp - clickPrev);
      clickPrev = clickLp;

      imp[i] = thudHp * 2.2 + bodyHp * 1.15 + clickHp * 0.65;
    }
    stampNormalizedAperiodicImpulse(target, startSample, imp, 0.92 * gain);
    return;
  }

  if (kind === "trunk_hatch_close") {
    // Deeper damped SUV/sedan trunk tailgate seal + mid-body thump + mechanical latch lock (210ms, zero pitch)
    const durSamples = Math.round(sampleRate * 0.21);
    const latchAt = Math.round(sampleRate * 0.025);
    const imp = new Float32Array(durSamples);

    let thudLp1 = 0;
    let thudLp2 = 0;
    let thudHp = 0;
    let thudPrev = 0;
    const thudLpA = 1 - Math.exp((-2 * Math.PI * 140) / sampleRate);
    const thudHpA = Math.exp((-2 * Math.PI * 38) / sampleRate);

    let bodyLp = 0;
    let bodyHp = 0;
    let bodyPrev = 0;
    const bodyLpA = 1 - Math.exp((-2 * Math.PI * 450) / sampleRate);
    const bodyHpA = Math.exp((-2 * Math.PI * 140) / sampleRate);

    let latchLp = 0;
    let latchHp = 0;
    let latchPrev = 0;
    const latchLpA = 1 - Math.exp((-2 * Math.PI * 3000) / sampleRate);
    const latchHpA = Math.exp((-2 * Math.PI * 980) / sampleRate);

    for (let i = 0; i < durSamples; i++) {
      const t = i / sampleRate;

      const airSealEnv = Math.min(1, t / 0.008) * Math.exp(-t / 0.048);
      const nThud = rand() * airSealEnv;
      thudLp1 += thudLpA * (nThud - thudLp1);
      thudLp2 += thudLpA * (thudLp1 - thudLp2);
      thudHp = thudHpA * (thudHp + thudLp2 - thudPrev);
      thudPrev = thudLp2;

      const bodyEnv = Math.min(1, t / 0.0045) * Math.exp(-t / 0.028);
      const nBody = rand() * bodyEnv;
      bodyLp += bodyLpA * (nBody - bodyLp);
      bodyHp = bodyHpA * (bodyHp + bodyLp - bodyPrev);
      bodyPrev = bodyLp;

      let latchEnv = 0;
      if (i >= latchAt) {
        const tl = (i - latchAt) / sampleRate;
        latchEnv = Math.min(1, tl / 0.0012) * Math.exp(-tl / 0.0068) * 0.62;
      }
      const nLatch = rand() * latchEnv;
      latchLp += latchLpA * (nLatch - latchLp);
      latchHp = latchHpA * (latchHp + latchLp - latchPrev);
      latchPrev = latchLp;

      imp[i] = thudHp * 2.15 + bodyHp * 1.1 + latchHp * 0.6;
    }
    stampNormalizedAperiodicImpulse(target, startSample, imp, 0.9 * gain);
    return;
  }

  if (kind === "latch_click") {
    // Crisp tactile luxury switchgear / console mechanical click (34ms)
    const durSamples = Math.round(sampleRate * 0.034);
    const imp = new Float32Array(durSamples);
    let lp = 0;
    let hp = 0;
    let prev = 0;
    const lpA = 1 - Math.exp((-2 * Math.PI * 4200) / sampleRate);
    const hpA = Math.exp((-2 * Math.PI * 1150) / sampleRate);

    for (let i = 0; i < durSamples; i++) {
      const t = i / sampleRate;
      const env = Math.min(1, t / 0.0012) * Math.exp(-t / 0.0062);
      const n = rand() * env;
      lp += lpA * (n - lp);
      hp = hpA * (hp + lp - prev);
      prev = lp;
      imp[i] = hp;
    }
    stampNormalizedAperiodicImpulse(target, startSample, imp, 0.8 * gain);
    return;
  }

  if (kind === "leather_brush") {
    // Soft luxury Nappa leather / Alcantara cabin seat brush settle (125ms, warm aperiodic friction)
    const durSamples = Math.round(sampleRate * 0.125);
    const imp = new Float32Array(durSamples);
    let lp1 = 0;
    let lp2 = 0;
    let hp = 0;
    let prev = 0;
    const hpA = Math.exp((-2 * Math.PI * 380) / sampleRate);
    const lpA = 1 - Math.exp((-2 * Math.PI * 2750) / sampleRate);

    for (let i = 0; i < durSamples; i++) {
      const u = i / Math.max(1, durSamples - 1);
      // Fast gentle onset (first 22%), silky organic decay
      const env = Math.pow(Math.sin(Math.PI * Math.pow(u, 0.72)), 1.55);
      const n = rand() * env;
      lp1 += lpA * (n - lp1);
      lp2 += lpA * (lp1 - lp2);
      hp = hpA * (hp + lp2 - prev);
      prev = lp2;
      imp[i] = hp;
    }
    stampNormalizedAperiodicImpulse(target, startSample, imp, 0.8 * gain);
    return;
  }

  if (kind === "whip_air_whoosh") {
    // Dynamic cinema speed-ramp whip air rush (155ms, punchy velocity peak, non-resonant 2-pole air filter)
    const durSamples = Math.round(sampleRate * 0.155);
    const imp = new Float32Array(durSamples);
    let lp1 = 0;
    let lp2 = 0;
    let hp = 0;
    let prev = 0;
    const hpA = Math.exp((-2 * Math.PI * 235) / sampleRate);

    for (let i = 0; i < durSamples; i++) {
      const u = i / Math.max(1, durSamples - 1);
      // Asymmetric velocity curve peaking around 34% of the whip transition
      const skewed = Math.sin(Math.PI * Math.pow(u, 0.68));
      const env = skewed * skewed;
      const cutHz = 360 + 2200 * env;
      const lpA = 1 - Math.exp((-2 * Math.PI * cutHz) / sampleRate);
      const n = rand() * env;
      lp1 += lpA * (n - lp1);
      lp2 += lpA * (lp1 - lp2);
      hp = hpA * (hp + lp2 - prev);
      prev = lp2;
      imp[i] = hp;
    }
    stampNormalizedAperiodicImpulse(target, startSample, imp, 0.88 * gain);
    return;
  }

  // "air_whoosh": smooth unpitched natural air breath (195ms, non-resonant broad envelope)
  const durSamples = Math.round(sampleRate * 0.195);
  const imp = new Float32Array(durSamples);
  let lp1 = 0;
  let lp2 = 0;
  let hp = 0;
  let prev = 0;
  const hpA = Math.exp((-2 * Math.PI * 205) / sampleRate);

  for (let i = 0; i < durSamples; i++) {
    const u = i / Math.max(1, durSamples - 1);
    const bell = Math.sin(Math.PI * u);
    const env = bell * bell;
    const cutHz = 380 + 1480 * env;
    const lpA = 1 - Math.exp((-2 * Math.PI * cutHz) / sampleRate);
    const n = rand() * env;
    lp1 += lpA * (n - lp1);
    lp2 += lpA * (lp1 - lp2);
    hp = hpA * (hp + lp2 - prev);
    prev = lp2;
    imp[i] = hp;
  }
  stampNormalizedAperiodicImpulse(target, startSample, imp, 0.84 * gain);
}

/**
 * Computes a smooth voice-activity envelope (0..1) from narration/speech PCM for gentle ambience ducking.
 */
export function computeVoiceActivityEnvelope(
  voicePcm: Float32Array,
  sampleRate: number,
): Float32Array {
  const env = new Float32Array(voicePcm.length);
  const attack = 1 - Math.exp(-1 / (sampleRate * 0.025));
  const release = 1 - Math.exp(-1 / (sampleRate * 0.22));
  let level = 0;

  for (let i = 0; i < voicePcm.length; i++) {
    const a = Math.abs(voicePcm[i]);
    level += (a > level ? attack : release) * (a - level);
    // Map typical voice RMS (0.04..0.22) smoothly to 0..1 activity
    env[i] = Math.min(1, Math.max(0, (level - 0.015) / 0.085));
  }
  return env;
}

/**
 * Builds a smooth engine-roar ducking multiplier curve (1.0 outside engine rev -> ~0.18 inside engine rev)
 * so real car exhaust startup & throttle rev stays 100% pure and front-and-center.
 */
function buildSmoothEngineDuckCurve(
  lengthSamples: number,
  sampleRate: number,
  engineWindows?: ReadonlyArray<{ startSec: number; endSec: number }>,
  duckFloor = 0.18,
): Float32Array | null {
  if (!engineWindows || engineWindows.length === 0 || lengthSamples <= 0) return null;
  const target = new Float32Array(lengthSamples);
  target.fill(1.0);
  let anyActive = false;
  for (const w of engineWindows) {
    const i0 = Math.max(0, Math.min(lengthSamples, Math.floor(w.startSec * sampleRate)));
    const i1 = Math.max(i0, Math.min(lengthSamples, Math.ceil(w.endSec * sampleRate)));
    if (i1 > i0) {
      target.fill(duckFloor, i0, i1);
      anyActive = true;
    }
  }
  if (!anyActive) return null;

  const attack = 1 - Math.exp(-1 / Math.max(1, sampleRate * 0.045));
  const release = 1 - Math.exp(-1 / Math.max(1, sampleRate * 0.18));
  let g = target[0];
  for (let i = 0; i < lengthSamples; i++) {
    const t = target[i];
    g += (t < g ? attack : release) * (t - g);
    target[i] = g;
  }
  return target;
}

/**
 * Mixes 100% Salafi Halal natural background ambience + natural mechanical/air foley SFX
 * directly onto a normalized narration PCM buffer without altering its sample count or timing.
 * Supports `"auto"` atmosphere detection and smooth Exterior <-> Interior cabin insulation!
 */
export function mixHalalNaturalAudioIntoNarration(params: {
  voicePcm: Float32Array;
  sampleRate: number;
  shots: readonly TimelineShotForAudio[];
  config?: Partial<HalalAudioConfig>;
  photos?: ReadonlyArray<PhotoAtmosphereOpticalHint>;
  contextText?: string;
  seed?: number;
}): Float32Array {
  const { voicePcm, sampleRate, shots } = params;
  const cfg: HalalAudioConfig = {
    ...DEFAULT_HALAL_AUDIO_CONFIG,
    ...(params.config || {}),
  };

  const atmosphere = analyzeVideoAtmosphereForAudio({
    requestedMode: cfg.ambienceMode,
    dynamicZoneCrossfade: cfg.dynamicZoneCrossfade !== false,
    photos: params.photos,
    shots,
    contextText: params.contextText,
  });

  if (
    voicePcm.length === 0 ||
    (!cfg.sfxEnabled && atmosphere.resolvedExteriorMode === "none")
  ) {
    return new Float32Array(voicePcm);
  }

  const seed = params.seed ?? 0x2026b615;
  const out = new Float32Array(voicePcm);
  const totalDurationSec = voicePcm.length / sampleRate;
  const voiceEnv = computeVoiceActivityEnvelope(voicePcm, sampleRate);

  // 1. Subtle natural background ambience with zone-aware cabin insulation & voice-activity ducking
  if (atmosphere.resolvedExteriorMode !== "none") {
    const bed = generateNaturalAmbienceBed({
      lengthSamples: voicePcm.length,
      sampleRate,
      mode: atmosphere.resolvedExteriorMode,
      tone: atmosphere.tone,
      shots,
      dynamicZoneCrossfade: atmosphere.dynamicZoneCrossfade,
      seed,
    });
    const baseAmbGain = cfg.ambienceLevel === "medium" ? 0.66 : 0.44;
    for (let i = 0; i < out.length; i++) {
      const duck = 1 - voiceEnv[i] * 0.3;
      out[i] += bed[i] * baseAmbGain * duck;
    }
  }

  // 2. Crisp Salafi Halal natural foley SFX locked to exact visual transitions
  if (cfg.sfxEnabled) {
    const sfxLayer = new Float32Array(voicePcm.length);
    const cues = buildHalalSfxCuesFromShots(shots, totalDurationSec);
    const baseSfxGain = cfg.sfxLevel === "medium" ? 0.54 : 0.38;

    for (let i = 0; i < cues.length; i++) {
      const cue = cues[i];
      const startSample = Math.max(
        0,
        Math.min(voicePcm.length - 1, Math.round(cue.timeSec * sampleRate)),
      );
      stampHalalFoleySfx(
        sfxLayer,
        sampleRate,
        startSample,
        cue.kind,
        baseSfxGain * (cue.gainScale ?? 1),
        (seed + i * 7919) >>> 0,
      );
    }

    for (let i = 0; i < out.length; i++) {
      const duck = 1 - voiceEnv[i] * 0.18;
      out[i] += sfxLayer[i] * duck;
    }
  }

  // 3. Transparent broadcast soft-ceiling limiter (<= -1.0 dBFS / 0.891)
  const ceiling = 0.891;
  for (let i = 0; i < out.length; i++) {
    const x = out[i];
    if (Math.abs(x) > ceiling) {
      out[i] =
        Math.sign(x) *
        (ceiling + (1 - ceiling) * Math.tanh((Math.abs(x) - ceiling) / (1 - ceiling)));
      if (out[i] > 0.96) out[i] = 0.96;
      else if (out[i] < -0.96) out[i] = -0.96;
    }
  }

  return out;
}

/**
 * Synthesizes a dedicated 48kHz Mid/Side mono-compatible Stereo Atmosphere + Frame-Matched SFX track
 * for the Unified Video & Clip Director Renderer (used identically on iOS/Desktop WebAudio AND Node FFmpeg server!):
 * - Adapts background noise to the video's visual frames & color-grade atmosphere
 * - Smoothly shifts acoustic space from open outdoor breeze/rain into quiet insulated cabin air when entering interior frames
 * - Ducks smoothly under BOTH Human Speech, AI Narrator, and Car Engine Startup/Gas Revs!
 */
export function synthesizeHalalStudioAtmosphereStereo(params: {
  totalSamples: number;
  sampleRate: number;
  shots: readonly TimelineShotForAudio[];
  atmosphere: VideoAtmosphereAnalysis;
  sfxEnabled: boolean;
  level: HalalAudioLevel;
  voiceReferencePcm?: Float32Array | null;
  engineWindows?: ReadonlyArray<{ startSec: number; endSec: number }>;
  speechWindows?: ReadonlyArray<{ startSec: number; endSec: number }>;
  outroStartSec?: number | null;
  seed?: number;
}): {
  left: Float32Array;
  right: Float32Array;
  cues: HalalTimelineCue[];
  hasOutput: boolean;
} {
  const { totalSamples, sampleRate, shots, atmosphere } = params;
  const left = new Float32Array(totalSamples);
  const right = new Float32Array(totalSamples);

  if (
    totalSamples <= 0 ||
    (!params.sfxEnabled && atmosphere.resolvedExteriorMode === "none")
  ) {
    return { left, right, cues: [], hasOutput: false };
  }

  const seed = params.seed ?? 0x2026c119;
  const totalDurationSec = totalSamples / sampleRate;
  const voiceEnv =
    params.voiceReferencePcm && params.voiceReferencePcm.length > 0
      ? computeVoiceActivityEnvelope(params.voiceReferencePcm, sampleRate)
      : null;
  const engineDuck = buildSmoothEngineDuckCurve(
    totalSamples,
    sampleRate,
    params.engineWindows,
    0.0,
  );

  let hasOutput = false;

  // 1. Mid/Side Mono-Compatible Stereo Natural Atmosphere Bed
  // L = Mid * 0.96 + Side * 0.24, R = Mid * 0.96 - Side * 0.24
  // When collapsed to mono on phone speakers: (L + R)/2 = Mid * 0.96 (100% zero phase cancellation!)
  if (atmosphere.resolvedExteriorMode !== "none") {
    const midBed = generateNaturalAmbienceBed({
      lengthSamples: totalSamples,
      sampleRate,
      mode: atmosphere.resolvedExteriorMode,
      tone: atmosphere.tone,
      shots,
      dynamicZoneCrossfade: atmosphere.dynamicZoneCrossfade,
      outroStartSec: params.outroStartSec,
      seed,
    });
    const sideBed = generateNaturalAmbienceBed({
      lengthSamples: totalSamples,
      sampleRate,
      mode: atmosphere.resolvedExteriorMode,
      tone: atmosphere.tone,
      shots,
      dynamicZoneCrossfade: atmosphere.dynamicZoneCrossfade,
      outroStartSec: params.outroStartSec,
      seed: (seed ^ 0x6a09e667) >>> 0,
    });

    const baseAmbGain = params.level === "medium" ? 0.66 : 0.44;
    for (let i = 0; i < totalSamples; i++) {
      const vEnv = voiceEnv && i < voiceEnv.length ? voiceEnv[i] : 0;
      const vDuck = 1 - vEnv * 0.32;
      const eDuck = engineDuck ? engineDuck[i] : 1.0;
      const g = baseAmbGain * vDuck * eDuck;
      const m = midBed[i] * 0.96 * g;
      const s = sideBed[i] * 0.24 * g;
      left[i] += m + s;
      right[i] += m - s;
    }
    hasOutput = true;
  }

  // 2. Frame-Synchronized Natural Foley SFX with Subtle Stereo Micro-Placement
  let cues: HalalTimelineCue[] = [];
  if (params.sfxEnabled) {
    cues = buildHalalSfxCuesFromShots(shots, totalDurationSec, {
      engineWindows: params.engineWindows,
      speechWindows: params.speechWindows,
      outroStartSec: params.outroStartSec,
    });

    if (cues.length > 0) {
      const sfxL = new Float32Array(totalSamples);
      const sfxR = new Float32Array(totalSamples);
      const baseSfxGain = params.level === "medium" ? 0.54 : 0.38;

      for (let i = 0; i < cues.length; i++) {
        const cue = cues[i];
        const startSample = Math.max(
          0,
          Math.min(totalSamples - 1, Math.round(cue.timeSec * sampleRate)),
        );
        const effGain = baseSfxGain * (cue.gainScale ?? 1);
        // Subtle natural pan movement on air transitions (+/- 10%), dead-center anchor on mechanical door/trunk thuds
        const isAir = cue.kind === "air_whoosh" || cue.kind === "whip_air_whoosh";
        const panBias = isAir ? (i % 2 === 0 ? 0.09 : -0.09) : 0;
        const tmpMono = new Float32Array(
          Math.min(totalSamples - startSample, Math.round(sampleRate * 0.24)),
        );
        stampHalalFoleySfx(tmpMono, sampleRate, 0, cue.kind, effGain, (seed + i * 7919) >>> 0);

        const gL = 1 - panBias;
        const gR = 1 + panBias;
        for (let k = 0; k < tmpMono.length; k++) {
          const dst = startSample + k;
          if (dst >= totalSamples) break;
          const vEnv = voiceEnv && dst < voiceEnv.length ? voiceEnv[dst] : 0;
          const vDuck = 1 - vEnv * 0.18;
          const s = tmpMono[k] * vDuck;
          sfxL[dst] += s * gL;
          sfxR[dst] += s * gR;
        }
      }

      for (let i = 0; i < totalSamples; i++) {
        left[i] += sfxL[i];
        right[i] += sfxR[i];
      }
      hasOutput = true;
    }
  }

  return { left, right, cues, hasOutput };
}

/**
 * Generates a short 3.2-second WAV demo (ArrayBuffer) for instant in-Studio audition of
 * the selected Salafi Halal natural ambience + frame-matched SFX cues
 * (Exterior open air -> Car door close -> Insulated interior cabin -> Whip/Air transition).
 */
export function buildHalalAudioPreviewWav(
  config: Partial<HalalAudioConfig>,
  sampleRate = 44100,
  previewContext?: {
    shots?: readonly TimelineShotForAudio[];
    clips?: ReadonlyArray<ClipAtmosphereOpticalHint>;
    colorGradePreset?: string | null;
  },
): ArrayBuffer {
  const durationSec = 3.2;
  const totalSamples = Math.round(durationSec * sampleRate);
  const silentBase = new Float32Array(totalSamples);
  const demoShots: TimelineShotForAudio[] =
    previewContext?.shots && previewContext.shots.length >= 2
      ? previewContext.shots
          .slice(0, 4)
          .map((s, idx, arr) => {
            const segSpan = durationSec / arr.length;
            return {
              ...s,
              startSec: Number((idx * segSpan).toFixed(2)),
              endSec: Number(((idx + 1) * segSpan).toFixed(2)),
            };
          })
      : [
          { zone: "exterior", startSec: 0, endSec: 1.15, shotTag: "ext_front_34" },
          { zone: "interior", startSec: 1.15, endSec: 2.25, shotTag: "int_cockpit" },
          {
            zone: "exterior",
            startSec: 2.25,
            endSec: 3.2,
            shotTag: "ext_wheel",
            transitionIn: "whip_zoom",
          },
        ];

  const atmosphere = analyzeVideoAtmosphereForAudio({
    requestedMode: config.ambienceMode ?? "outdoor_breeze",
    dynamicZoneCrossfade: config.dynamicZoneCrossfade !== false,
    clips: previewContext?.clips,
    shots: demoShots,
    colorGradePreset: previewContext?.colorGradePreset,
  });

  const mixed = mixHalalNaturalAudioIntoNarration({
    voicePcm: silentBase,
    sampleRate,
    shots: demoShots,
    config: {
      ...config,
      ambienceMode: atmosphere.resolvedExteriorMode,
      dynamicZoneCrossfade: atmosphere.dynamicZoneCrossfade,
    },
    seed: 0x15a07001,
  });

  // Gentle preview boost so standalone ambience & foley audition matches full broadcast loudness
  const boost = 1.22;
  const numBytes = mixed.length * 2;
  const buf = new ArrayBuffer(44 + numBytes);
  const view = new DataView(buf);
  const writeStr = (off: number, s: string) => {
    for (let i = 0; i < s.length; i++) view.setUint8(off + i, s.charCodeAt(i));
  };
  writeStr(0, "RIFF");
  view.setUint32(4, 36 + numBytes, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, "data");
  view.setUint32(40, numBytes, true);

  let off = 44;
  for (let i = 0; i < mixed.length; i++) {
    const s = Math.max(-0.95, Math.min(0.95, mixed[i] * boost));
    view.setInt16(off, s < 0 ? Math.round(s * 0x8000) : Math.round(s * 0x7fff), true);
    off += 2;
  }
  return buf;
}
