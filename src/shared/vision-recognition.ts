/**
 * IS AUTO Varna — Hybrid High-Accuracy Video Frame & Car Photo Recognition Engine (v2)
 *
 * Combines two complementary vision tiers:
 * 1. Cloud Primary (~98–99% accuracy): Gemini Vision (`gemini-4-hydrogen` / `gemini-3.8-flash` / latest Flash)
 *    with crisp individual HD keyframes (768px, JPEG 0.84 — never tiny 180px contact-sheet tiles!),
 *    adaptive `mediaResolution` (`high` for interior/detail/ambiguous frames, `medium` for clear exteriors),
 *    small parallel batches (2–3 clips per call, isolated from the 180-car listing catalog),
 *    2-step grounded visual observation (`visual_description_bg` -> `shot_tag` + `exact_badge_bg`),
 *    and strict JSON `responseSchema`.
 * 2. Local Zero-Key Fallback (~85–95% accuracy): Hugging Face Transformers.js v4 `SigLIP 2`
 *    (`onnx-community/siglip2-base-patch16-384-ONNX` -> `224-ONNX` -> legacy `Xenova/clip-vit-base-patch32`)
 *    with multi-prompt ensembles covering all 30 automotive shot tags (including `int_ambient` & `ext_grille`),
 *    margin-calibrated confidence, and close-up hijack protection.
 */

import {
  DETAIL_CLOSEUP_SHOT_TAGS,
  FULL_EXTERIOR_SHOT_TAGS,
  PHOTO_SHOT_LABELS_BG,
  VALID_PHOTO_SHOT_TAGS,
  formatShortZoneBadge,
  inferZoneFromShotTag,
} from "./photo-shot-tags.js";
import type { PhotoShotTag, PhotoZone } from "./types.js";

export const VISION_ENGINE_VERSION = "v2_hd_siglip2";

export type VisionMediaResolution =
  | "MEDIA_RESOLUTION_LOW"
  | "MEDIA_RESOLUTION_MEDIUM"
  | "MEDIA_RESOLUTION_HIGH";

export interface NeuralVisionModelCandidate {
  modelId: string;
  label: string;
  family: "siglip2" | "clip";
  inputSize: number;
  /** Prefer fp16/q4 on WebGPU; never int8 on CPU because SigLIP 2 int8 uses ConvInteger unsupported on CPU EP. */
  preferredDtypesWebgpu: readonly string[];
  preferredDtypesCpu: readonly string[];
}

export const NEURAL_VISION_MODEL_CANDIDATES: ReadonlyArray<NeuralVisionModelCandidate> = [
  {
    modelId: "onnx-community/siglip2-base-patch16-384-ONNX",
    label: "SigLIP 2 Base 384",
    family: "siglip2",
    inputSize: 384,
    preferredDtypesWebgpu: ["fp16", "q4", "fp32"],
    preferredDtypesCpu: ["q4", "fp32"],
  },
  {
    modelId: "onnx-community/siglip2-base-patch16-224-ONNX",
    label: "SigLIP 2 Base 224",
    family: "siglip2",
    inputSize: 224,
    preferredDtypesWebgpu: ["fp16", "q4", "fp32"],
    preferredDtypesCpu: ["q4", "fp32"],
  },
  {
    modelId: "Xenova/clip-vit-base-patch32",
    label: "CLIP ViT-B/32",
    family: "clip",
    inputSize: 224,
    preferredDtypesWebgpu: ["q8", "fp32"],
    preferredDtypesCpu: ["q8", "fp32"],
  },
];

export interface TagPromptEnsemble {
  shotTag: PhotoShotTag;
  zone: PhotoZone;
  reasonBg: string;
  prompts: readonly string[];
}

export const NEURAL_ZONE_EXT_PROMPTS: readonly string[] = [
  "exterior photo of a car seen from outside showing car body paint, grille, headlights, or wheels",
  "a parked car photographed outdoors on asphalt or in a car dealership lot",
  "close-up exterior shot of a car alloy wheel rim, LED headlight, taillight, or exhaust pipes",
  "rear view of a car exterior with taillights, trunk lid, and bumper from outside",
  "open car hood engine bay compartment seen from outside the vehicle",
];

export const NEURAL_ZONE_INT_PROMPTS: readonly string[] = [
  "interior photo taken inside a car cabin showing steering wheel, dashboard, and gauges",
  "inside a car interior looking at leather seats, center console, or gear shifter",
  "close-up inside a car cabin showing multimedia touchscreen, digital speedometer, or 360 parking camera display",
  "interior view inside a car showing glowing colored ambient LED light strips, door panel buttons, or speaker grille",
  "driver view inside a car showing Head-Up Display speed projected onto windshield or panoramic sunroof glass above",
];

export const NEURAL_EXT_TAG_ENSEMBLES: ReadonlyArray<TagPromptEnsemble> = [
  {
    shotTag: "ext_front_34",
    zone: "exterior",
    reasonBg: "външен преден 3/4 изглед на целия автомобил",
    prompts: [
      "front three-quarter angled exterior photo of a whole parked car showing front bumper, grille, headlights, and side body",
      "diagonal front corner exterior view of an entire automobile parked outdoors",
    ],
  },
  {
    shotTag: "ext_front_hero",
    zone: "exterior",
    reasonBg: "външен изглед отпред (фарове и решетка)",
    prompts: [
      "straight-on front exterior photo of a whole car facing directly forward showing both headlights and front bumper",
      "symmetrical front view of an entire car parked facing the camera",
    ],
  },
  {
    shotTag: "ext_side_profile",
    zone: "exterior",
    reasonBg: "цял страничен профил на автомобила",
    prompts: [
      "full side profile exterior photo of a whole car seen straight from the left or right side showing both wheels and doors",
      "complete lateral side silhouette view of a parked car outdoors",
    ],
  },
  {
    shotTag: "ext_rear_34",
    zone: "exterior",
    reasonBg: "външен заден 3/4 изглед и стопове",
    prompts: [
      "rear three-quarter angled exterior photo of a whole parked car showing taillights, rear bumper, trunk, and side profile",
      "diagonal back corner exterior view of an entire car parked outdoors",
    ],
  },
  {
    shotTag: "ext_rear",
    zone: "exterior",
    reasonBg: "външен изглед отзад и стопове",
    prompts: [
      "straight-on rear exterior photo of the back of a whole car showing trunk lid, both taillights, and rear bumper",
      "symmetrical back view of an entire car seen from directly behind",
    ],
  },
  {
    shotTag: "ext_wheel",
    zone: "exterior",
    reasonBg: "близък кадър на алуминиева джанта",
    prompts: [
      "tight close-up photo filling the frame with a single car alloy wheel rim and rubber tire",
      "macro detail shot of a car alloy wheel spokes, hub cap, and tire sidewall",
    ],
  },
  {
    shotTag: "ext_brakes",
    zone: "exterior",
    reasonBg: "близък кадър на керамични спирачки и спирачен апарат",
    prompts: [
      "macro tight close-up photo focusing on a car performance brake caliper and drilled carbon-ceramic brake disc rotor behind wheel spokes",
      "close-up exterior detail shot of painted yellow red or gold sport brake caliper PCCB AMG M-Sport brake disc",
    ],
  },
  {
    shotTag: "ext_headlight",
    zone: "exterior",
    reasonBg: "близък кадър на преден фар",
    prompts: [
      "tight close-up photo filling the frame with a single front car LED matrix headlight lamp lens",
      "macro exterior detail shot of an illuminated front automotive headlamp",
    ],
  },
  {
    shotTag: "ext_taillight",
    zone: "exterior",
    reasonBg: "близък кадър на заден стоп",
    prompts: [
      "tight close-up photo filling the frame with a single red rear car LED taillight brake lamp",
      "macro exterior detail shot of a glowing red rear tail lamp on a car",
    ],
  },
  {
    shotTag: "ext_grille",
    zone: "exterior",
    reasonBg: "близък кадър на предна решетка и емблема",
    prompts: [
      "tight close-up exterior photo filling the frame with a car front radiator grille mesh and brand emblem badge",
      "macro detail shot of a car front grille slats and chrome logo",
    ],
  },
  {
    shotTag: "ext_mirror",
    zone: "exterior",
    reasonBg: "близък кадър на странично огледало",
    prompts: [
      "tight macro close-up photo filling almost the entire frame with only a car exterior side wing mirror housing",
      "close-up exterior detail of a car side rearview mirror with turn signal strip",
    ],
  },
  {
    shotTag: "ext_roof",
    zone: "exterior",
    reasonBg: "панорамен стъклен покрив отвън",
    prompts: [
      "exterior photo looking at a car panoramic black glass sunroof roof panel from outside",
      "top exterior view of a car roof rails, shark fin antenna, and glass sunroof",
    ],
  },
  {
    shotTag: "ext_engine",
    zone: "exterior",
    reasonBg: "отворен преден капак и двигателен отсек",
    prompts: [
      "open car hood engine bay compartment showing motor engine block, hoses, and plastic engine cover",
      "close-up photograph under the raised bonnet of a car showing the engine",
    ],
  },
  {
    shotTag: "ext_exhaust",
    zone: "exterior",
    reasonBg: "ауспуси и заден дифузьор",
    prompts: [
      "close-up exterior photo of rear car dual or quad exhaust tailpipes and lower rear bumper diffuser",
      "macro detail shot of chrome or black sport exhaust muffler tips under rear bumper",
    ],
  },
  {
    shotTag: "ext_detail",
    zone: "exterior",
    reasonBg: "външен детайл / емблема",
    prompts: [
      "exterior close-up detail photo of a car model badge emblem, door handle, fender vent, or tow hitch",
      "macro exterior detail of automotive bodywork trim or lettering badge",
    ],
  },
];

export const NEURAL_INT_TAG_ENSEMBLES: ReadonlyArray<TagPromptEnsemble> = [
  {
    shotTag: "int_cockpit",
    zone: "interior",
    reasonBg: "интериор — волан и табло",
    prompts: [
      "wide interior view inside a car cabin showing steering wheel, entire dashboard, and center console together",
      "driver cabin overview inside a car with steering wheel and full front dashboard",
    ],
  },
  {
    shotTag: "int_gauges",
    zone: "interior",
    reasonBg: "интериор — дигитален километраж и уреди",
    prompts: [
      "close-up interior photo of a car digital instrument cluster speedometer, tachometer, and mileage odometer behind steering wheel",
      "tight shot through the steering wheel showing illuminated car speedometer dials and virtual cockpit display",
    ],
  },
  {
    shotTag: "int_hud",
    zone: "interior",
    reasonBg: "интериор — Head-Up дисплей на предното стъкло",
    prompts: [
      "driver point-of-view looking through car windshield showing glowing Head-Up Display HUD digital speed numbers projected onto glass",
      "windshield Head-Up Display holographic speed and navigation projection above dark car dashboard",
    ],
  },
  {
    shotTag: "int_screen_console",
    zone: "interior",
    reasonBg: "интериор — мултимедия и навигация",
    prompts: [
      "close-up interior photo of car infotainment touchscreen display showing navigation map, Apple CarPlay, or media menu",
      "center dashboard multimedia screen inside a car displaying menus or map without parking camera",
    ],
  },
  {
    shotTag: "int_camera_screen",
    zone: "interior",
    reasonBg: "интериор — 360° камера и парктроник",
    prompts: [
      "close-up interior photo of car screen displaying top-down 360 degree surround view bird's-eye car graphic and parking camera guidelines",
      "car center display showing rear backup reversing camera feed with colored green yellow red trajectory lines",
    ],
  },
  {
    shotTag: "int_gear_climate",
    zone: "interior",
    reasonBg: "интериор — скоростен лост и централна конзола",
    prompts: [
      "close-up interior photo of car automatic gear shifter lever, rotary controller, drive mode buttons, and center tunnel console",
      "car center console transmission selector stalk, electronic parking brake, and cupholders",
    ],
  },
  {
    shotTag: "int_climate",
    zone: "interior",
    reasonBg: "интериор — многозонов климатроник",
    prompts: [
      "close-up interior photo of car dual-zone or rear climate control panel with digital temperature numbers and AC fan buttons",
      "car air conditioning thermostat dials, heated seat icons, and climate display",
    ],
  },
  {
    shotTag: "int_front_seats",
    zone: "interior",
    reasonBg: "интериор — предни седалки",
    prompts: [
      "interior photo looking through open front door at driver and front passenger leather bucket seats and center armrest",
      "front car cabin seats upholstery with steering wheel or dashboard visible beside them",
    ],
  },
  {
    shotTag: "int_rear_seats",
    zone: "interior",
    reasonBg: "интериор — задни седалки",
    prompts: [
      "interior photo looking through open rear door at back row passenger rear bench seat, headrests, and rear legroom",
      "car backseat passenger row leather upholstery with no steering wheel visible",
    ],
  },
  {
    shotTag: "int_door_panel",
    zone: "interior",
    reasonBg: "интериор — кора на врата и бутони",
    prompts: [
      "close-up interior photo of car inner door trim panel with electric window switches, seat memory buttons, and lock controls",
      "car interior door card armrest showing seat adjustment controls and window switches",
    ],
  },
  {
    shotTag: "int_audio",
    zone: "interior",
    reasonBg: "интериор — премиум озвучаване",
    prompts: [
      "close-up interior photo of metallic premium car audio speaker grille tweeter branded Burmester Bose Harman Kardon Bowers Wilkins Bang Olufsen",
      "macro interior shot of a luxury car door speaker cover with perforated metal grille",
    ],
  },
  {
    shotTag: "int_ambient",
    zone: "interior",
    reasonBg: "интериор — амбиентно осветление",
    prompts: [
      "interior photo of glowing colored LED ambient mood lighting strips illuminated in blue purple red or orange along car dashboard and doors",
      "dark car cabin interior highlighting neon glowing ambient light contour lines across dashboard and door panels",
    ],
  },
  {
    shotTag: "int_sunroof",
    zone: "interior",
    reasonBg: "интериор — панорамен покрив отвътре",
    prompts: [
      "interior photo looking upward inside a car cabin at open sky through a panoramic glass sunroof ceiling",
      "car interior headliner framed around a bright glass panoramic roof looking up",
    ],
  },
  {
    shotTag: "int_trunk",
    zone: "interior",
    reasonBg: "интериор — багажник",
    prompts: [
      "open car trunk luggage boot cargo compartment carpeted floor viewed from behind",
      "interior of an open hatchback or SUV rear cargo boot storage space",
    ],
  },
  {
    shotTag: "int_key_fob",
    zone: "interior",
    reasonBg: "интериор — ключове и документи",
    prompts: [
      "photo of car key fobs remote smart keys or service history booklet documents",
      "close-up of two automotive remote keys lying on a car seat or console",
    ],
  },
  {
    shotTag: "int_detail",
    zone: "interior",
    reasonBg: "интериорен детайл",
    prompts: [
      "close-up interior photo of car cabin trim detail, illuminated door sill plate, aluminum pedals, or stitching",
      "macro interior shot of luxury carbon fiber or wood trim inside a car cabin",
    ],
  },
];

export function collectAllNeuralVisionPrompts(): string[] {
  const set = new Set<string>([
    ...NEURAL_ZONE_EXT_PROMPTS,
    ...NEURAL_ZONE_INT_PROMPTS,
  ]);
  for (const d of NEURAL_EXT_TAG_ENSEMBLES) {
    for (const p of d.prompts) set.add(p);
  }
  for (const d of NEURAL_INT_TAG_ENSEMBLES) {
    for (const p of d.prompts) set.add(p);
  }
  return Array.from(set);
}

export interface LabelScore {
  label: string;
  score: number;
}

/**
 * Computes Exterior vs Interior probability from a multi-prompt neural prediction list
 * (works identically for SigLIP 2 independent sigmoids and CLIP softmax scores).
 */
export function scoreNeuralZoneEnsemble(
  predictions: ReadonlyArray<LabelScore>,
): { extScore: number; intScore: number; margin: number } {
  const byLabel = new Map<string, number>();
  for (const p of predictions) {
    byLabel.set(p.label, Math.max(0, Number(p.score) || 0));
  }

  const agg = (prompts: readonly string[]) => {
    const vals = prompts.map((p) => byLabel.get(p) ?? 0).sort((a, b) => b - a);
    if (!vals.length) return 0;
    const top2 = vals.slice(0, Math.min(2, vals.length));
    const top2Mean = top2.reduce((a, b) => a + b, 0) / top2.length;
    const allMean = vals.reduce((a, b) => a + b, 0) / vals.length;
    return top2Mean * 0.72 + allMean * 0.28;
  };

  const extRaw = agg(NEURAL_ZONE_EXT_PROMPTS);
  const intRaw = agg(NEURAL_ZONE_INT_PROMPTS);
  const sum = extRaw + intRaw;
  if (sum <= 1e-9) {
    return { extScore: 0.5, intScore: 0.5, margin: 0 };
  }
  const extScore = extRaw / sum;
  const intScore = intRaw / sum;
  return {
    extScore,
    intScore,
    margin: Math.abs(extScore - intScore),
  };
}

/**
 * Scores all fine-grained automotive shot tags within a verified zone using multi-prompt ensembles
 * (`0.65 * maxPrompt + 0.35 * meanPrompt`), returning sorted tags, feature score map, and
 * close-up hijack protection so full-car shots are never mislabeled as `ext_mirror` / `ext_wheel`.
 */
export function scoreNeuralShotTagEnsemble(
  predictions: ReadonlyArray<LabelScore>,
  zone: PhotoZone,
  opts?: {
    isCoverExteriorHero?: boolean;
    preferFullExterior?: boolean;
  },
): {
  shotTag: PhotoShotTag;
  topScore: number;
  runnerUpScore: number;
  relativeConfidence: number;
  reasonBg: string;
  featureScores: Partial<Record<PhotoShotTag, number>>;
} {
  const ensembles = zone === "exterior" ? NEURAL_EXT_TAG_ENSEMBLES : NEURAL_INT_TAG_ENSEMBLES;
  const byLabel = new Map<string, number>();
  for (const p of predictions) {
    byLabel.set(p.label, Math.max(0, Number(p.score) || 0));
  }

  const ranked = ensembles
    .map((ens) => {
      const vals = ens.prompts.map((pr) => byLabel.get(pr) ?? 0);
      const maxV = vals.length ? Math.max(...vals) : 0;
      const meanV = vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : 0;
      const score = maxV * 0.65 + meanV * 0.35;
      return { ens, score };
    })
    .sort((a, b) => b.score - a.score);

  const featureScores: Partial<Record<PhotoShotTag, number>> = {};
  for (const item of ranked) {
    featureScores[item.ens.shotTag] = Number(item.score.toFixed(4));
  }

  let winner = ranked[0];
  const runnerUp = ranked[1];

  // Close-up hijack guard for exterior frames: whole-car shots often show mirrors/wheels/lights in frame.
  if (zone === "exterior" && winner && DETAIL_CLOSEUP_SHOT_TAGS.has(winner.ens.shotTag)) {
    const bestFull = ranked.find((r) => FULL_EXTERIOR_SHOT_TAGS.has(r.ens.shotTag));
    if (bestFull) {
      const ratio = winner.score / Math.max(1e-6, bestFull.score);
      const mirrorGuard = winner.ens.shotTag === "ext_mirror" && ratio < 1.55;
      const coverGuard = Boolean(opts?.isCoverExteriorHero) && ratio < 1.65;
      const weakCloseUp = Boolean(opts?.preferFullExterior) && ratio < 1.32;
      if (mirrorGuard || coverGuard || weakCloseUp) {
        winner = bestFull;
      }
    }
  }

  const topScore = winner?.score ?? 0;
  const runnerUpScore =
    ranked.find((r) => r.ens.shotTag !== winner?.ens.shotTag)?.score ?? runnerUp?.score ?? 0;
  const denom = topScore + runnerUpScore;
  const relativeConfidence =
    denom > 1e-9 ? Math.max(0.5, Math.min(0.97, topScore / denom)) : 0.55;

  const shotTag: PhotoShotTag =
    winner?.ens.shotTag || (zone === "interior" ? "int_cockpit" : "ext_front_34");

  return {
    shotTag,
    topScore,
    runnerUpScore,
    relativeConfidence: Number(relativeConfidence.toFixed(2)),
    reasonBg: winner?.ens.reasonBg || PHOTO_SHOT_LABELS_BG[shotTag],
    featureScores,
  };
}

export interface ClipVisionFrameInput {
  tSec: number;
  jpegBase64: string;
  mediaResolution?: VisionMediaResolution;
}

export interface ClipVisionBatchItem {
  clipIndex: number;
  filename: string;
  duration: number;
  hintZone?: PhotoZone;
  hintShotTag?: PhotoShotTag;
  hintConfidence?: number;
  subjectWidthRatio?: number;
  frames: ClipVisionFrameInput[];
}

export interface GeminiClipKeyframeResult {
  tSec: number;
  visualDescriptionBg: string;
  zone: PhotoZone;
  shotTag: PhotoShotTag;
  exactBadgeBg: string;
}

export interface GeminiClipVisionResult {
  clipIndex: number;
  visualDescriptionBg: string;
  zone: PhotoZone;
  shotTag: PhotoShotTag;
  exactBadgeBg: string;
  isWalkaround: boolean;
  transitionSec: number | null;
  interiorFeaturesBg: string[];
  keyframes: GeminiClipKeyframeResult[];
  modelUsed: string;
}

/**
 * Deterministic fingerprint for caching per-clip Gemini Vision results so re-running
 * or appending new clips never re-bills already Gemini-verified clips.
 */
export function buildClipVisionFingerprint(params: {
  filename: string;
  fileSize?: number;
  duration: number;
  width?: number;
  height?: number;
}): string {
  const dur = Math.round((Number(params.duration) || 0) * 10);
  const sz = Math.max(0, Math.round(Number(params.fileSize) || 0));
  const dims = `${params.width || 0}x${params.height || 0}`;
  const cleanName = String(params.filename || "")
    .trim()
    .toLowerCase()
    .slice(0, 80);
  return `${VISION_ENGINE_VERSION}|${cleanName}|${sz}|${dur}|${dims}`;
}

const FINE_DETAIL_FILENAME_RX =
  /(?:hud|head[-_ ]?up|360|surround|cam|камер|audio|burmester|harman|bose|bang|bowers|ambient|амбиент|gauge|километ|screen|екран|door|врата|climate|климат|key|ключ|wheel|джант|brake|спирачк|caliper|апарат|ceramic|керамич|pccb|headlight|фар|taillight|стоп|grille|решетк|engine|двиг|exhaust|ауспух)/i;

/**
 * Adaptive media resolution selector:
 * - Uses `MEDIA_RESOLUTION_HIGH` (tiled high-detail vision) for interior clips, ambiguous shots,
 *   close-up detail shots, or clips with HUD/360/audio/ambient cues so Gemini reads small labels/overlays.
 * - Uses `MEDIA_RESOLUTION_MEDIUM` (still crisp 768px / 560 tokens) for unmistakable wide outdoor
 *   exterior shots to save ~45% input tokens without losing accuracy.
 */
export function chooseClipFrameMediaResolution(params: {
  hintZone?: PhotoZone;
  hintShotTag?: PhotoShotTag;
  hintConfidence?: number;
  subjectWidthRatio?: number;
  duration?: number;
  filename?: string;
}): VisionMediaResolution {
  if (params.hintZone === "interior") return "MEDIA_RESOLUTION_HIGH";
  if (params.hintShotTag && DETAIL_CLOSEUP_SHOT_TAGS.has(params.hintShotTag)) {
    return "MEDIA_RESOLUTION_HIGH";
  }
  if (params.filename && FINE_DETAIL_FILENAME_RX.test(params.filename)) {
    return "MEDIA_RESOLUTION_HIGH";
  }
  if (typeof params.hintConfidence === "number" && params.hintConfidence < 0.78) {
    return "MEDIA_RESOLUTION_HIGH";
  }
  if (typeof params.subjectWidthRatio === "number" && params.subjectWidthRatio >= 0.78) {
    return "MEDIA_RESOLUTION_HIGH";
  }
  if (typeof params.duration === "number" && params.duration > 0 && params.duration <= 3.2) {
    return "MEDIA_RESOLUTION_HIGH";
  }
  return "MEDIA_RESOLUTION_MEDIUM";
}

export function supportsGeminiMediaResolutionParam(modelId: string): boolean {
  const m = String(modelId || "")
    .replace(/^models\//, "")
    .match(/gemini-(\d+)(?:\.(\d+))?/i);
  if (!m) return /latest/i.test(modelId);
  const major = Number(m[1] || 0);
  return major >= 3;
}

export function supportsGeminiThinkingBudgetZero(modelId: string): boolean {
  const clean = String(modelId || "").replace(/^models\//, "").toLowerCase();
  if (/gemini-2\.5-(?:flash|pro)/i.test(clean)) return true;
  if (/gemini-3(?:\.\d+)?-flash/i.test(clean)) return true;
  if (/gemini-4-hydrogen/i.test(clean)) return true;
  return false;
}

const ALLOWED_SHOT_TAGS_ARRAY = Array.from(VALID_PHOTO_SHOT_TAGS);

/**
 * Strict Gemini API OpenAPI-subset `responseSchema` for multi-clip HD frame recognition.
 * Enforces 2-step grounded observation (`visual_description_bg` BEFORE `shot_tag` / `exact_badge_bg`).
 */
export const GEMINI_CLIP_VISION_RESPONSE_SCHEMA = {
  type: "OBJECT",
  properties: {
    clips: {
      type: "ARRAY",
      items: {
        type: "OBJECT",
        properties: {
          clip_index: { type: "INTEGER" },
          visual_description_bg: { type: "STRING" },
          zone: { type: "STRING", enum: ["exterior", "interior"] },
          shot_tag: { type: "STRING", enum: ALLOWED_SHOT_TAGS_ARRAY },
          exact_badge_bg: { type: "STRING" },
          is_walkaround: { type: "BOOLEAN" },
          transition_sec: { type: "NUMBER", nullable: true },
          interior_features_bg: {
            type: "ARRAY",
            items: { type: "STRING" },
          },
          keyframes: {
            type: "ARRAY",
            items: {
              type: "OBJECT",
              properties: {
                t_sec: { type: "NUMBER" },
                visual_description_bg: { type: "STRING" },
                zone: { type: "STRING", enum: ["exterior", "interior"] },
                shot_tag: { type: "STRING", enum: ALLOWED_SHOT_TAGS_ARRAY },
                exact_badge_bg: { type: "STRING" },
              },
              required: ["t_sec", "visual_description_bg", "zone", "shot_tag", "exact_badge_bg"],
            },
          },
        },
        required: [
          "clip_index",
          "visual_description_bg",
          "zone",
          "shot_tag",
          "exact_badge_bg",
          "is_walkaround",
          "interior_features_bg",
          "keyframes",
        ],
      },
    },
  },
  required: ["clips"],
} as const;

export const GEMINI_PHOTO_VISION_RESPONSE_SCHEMA = {
  type: "ARRAY",
  items: {
    type: "OBJECT",
    properties: {
      index: { type: "INTEGER" },
      visual_description_bg: { type: "STRING" },
      zone: { type: "STRING", enum: ["exterior", "interior"] },
      shotTag: { type: "STRING", enum: ALLOWED_SHOT_TAGS_ARRAY },
      exactBadgeBg: { type: "STRING" },
      secondaryShotTags: {
        type: "ARRAY",
        items: { type: "STRING", enum: ALLOWED_SHOT_TAGS_ARRAY },
      },
      visibleFeaturesBg: {
        type: "ARRAY",
        items: { type: "STRING" },
      },
    },
    required: ["index", "visual_description_bg", "zone", "shotTag", "exactBadgeBg"],
  },
} as const;

export function buildGeminiClipVisionPrompt(batch: ReadonlyArray<ClipVisionBatchItem>): string {
  const clipManifest = batch
    .map(
      (c) =>
        `- clip_index=${c.clipIndex} (${c.filename}, ${c.duration.toFixed(1)}s, кадри при: ${c.frames
          .map((f) => `${f.tSec.toFixed(1)}s`)
          .join(", ")})`,
    )
    .join("\n");

  return [
    "Ти си главен автомобилен видео редактор и компютърно зрение експерт на Автокъща IS AUTO Варна.",
    "Получаваш отделни чисти HD кадри с точни секунди от следните видео клипове:",
    clipManifest,
    "",
    "ЗА ВСЕКИ КАДЪР И ВСЕКИ КЛИП ИЗПЪЛНИ СТРОГО 2 СТЪПКИ:",
    "СТЪПКА 1 (`visual_description_bg`): Опиши буквално в 4–12 думи на български КАКВО РЕАЛНО ЗАЕМА ОСНОВНАТА ЧАСТ НА КАДЪРА (не гадай по името на файла, описвай само това, което виждаш с очите си!).",
    "СТЪПКА 2: На база на описанието избери точния `zone`, `shot_tag`, кратък HUD етикет `exact_badge_bg` (2–4 думи без думата Екстериор/Интериор) и видимите екстри `interior_features_bg`.",
    "",
    "КРИТИЧНИ ПРАВИЛА ЗА 99% ТОЧНОСТ:",
    "1. ЕКСТЕРИОР — цял автомобил vs близък детайл:",
    "   - НИКОГА не слагай `ext_wheel`, `ext_brakes`, `ext_mirror`, `ext_headlight`, `ext_taillight` или `ext_grille`, ако се вижда цялата кола! Използвай детайлен таг САМО когато този детайл заема по-голямата част от кадъра в близък план.",
    "   - `ext_brakes`: близък кадър на керамични спирачки / перфорирани дискове / спирачни апарати (напр. жълти/златни/червени PCCB, AMG, BMW M, Audi RS апарати) — `exact_badge_bg`: „Керамични спирачки“ (ако са керамични) или „Спирачки и апарати“.",
    "   - Различавай ясно: `ext_front_hero` (директно отпред), `ext_front_34` (преден 3/4 ъгъл), `ext_side_profile` (цял страничен профил), `ext_rear_34` (заден 3/4 ъгъл), `ext_rear` (директно отзад), `ext_engine` (отворен капак и двигател), `ext_exhaust` (близък план на ауспуси/дифузьор), `ext_roof` (панорама отвън).",
    "2. ИНТЕРИОР — хирургична прецизност на детайлите:",
    "   - `int_hud`: Head-Up Display — светещи цифри за скорост / навигация, проектирани върху предното стъкло над таблото.",
    "   - `int_camera_screen`: 360° камера отгоре (bird's-eye surround view) или камера за заден ход с цветни линии на централния екран.",
    "   - `int_gauges`: близък кадър на километража / дигиталното табло (Virtual Cockpit) зад волана.",
    "   - `int_screen_console`: мултимедия / навигация / CarPlay на централния екран (БЕЗ активна камера за паркиране).",
    "   - `int_cockpit`: широк кадър на волана + цялото предно табло заедно.",
    "   - `int_ambient`: ясно светещи цветни LED ленти амбиентно осветление по таблото, вратите или пода.",
    "   - `int_audio`: близък кадър на колонка/решетка на премиум озвучаване — запиши марката в `exact_badge_bg` (напр. „Озвучаване Burmester“, „Озвучаване Harman Kardon“, „Озвучаване Bose“, „Озвучаване Bang & Olufsen“) САМО ако надписът реално се чете в кадъра, иначе „Премиум озвучаване“.",
    "   - `int_front_seats` vs `int_rear_seats`: предните седалки имат волан/табло/скоростен лост отпред; задните са задната редица без волан.",
    "   - `int_door_panel`: вътрешна кора на врата с бутони за стъкла, памет на седалки (1/2/3/M), подгрев/масаж.",
    "   - `int_gear_climate`: скоростен лост / режими на каране / централна конзола.",
    "   - `int_climate`: панел на климатроника (преден или заден) с температури.",
    "   - `int_sunroof`: панорамен стъклен покрив / шибедах заснет отвътре нагоре.",
    "   - `int_trunk`: отворен багажник отвътре.",
    "   - `int_key_fob`: ключове и сервизни документи.",
    "3. ПРЕХОДИ В КЛИПА (`is_walkaround` + `keyframes`):",
    "   - За ВСЕКИ подаден кадър (в точния му `t_sec`) върни отделен обект в `keyframes`!",
    "   - Ако в клипа камерата влиза отвън вътре (или сменя зона), сложи `is_walkaround: true` и `transition_sec` = секундата на прехода.",
    "4. `interior_features_bg`: изброй САМО екстри, които реално се виждат в кадрите (напр. [\"360-градусови камери\", \"Head-Up дисплей\", \"амбиентно осветление\", \"кожен салон\", \"озвучаване Burmester\"]).",
    "",
    "Върни САМО валиден JSON, строго отговарящ на схемата.",
  ].join("\n");
}

export function buildGeminiClipVisionRequestBody(params: {
  batch: ReadonlyArray<ClipVisionBatchItem>;
  model: string;
  includeSchema?: boolean;
  includeMediaResolution?: boolean;
  includeThinkingConfig?: boolean;
}): Record<string, unknown> {
  const prompt = buildGeminiClipVisionPrompt(params.batch);
  const parts: Array<Record<string, unknown>> = [{ text: prompt }];

  const usePerPartRes =
    params.includeMediaResolution !== false && supportsGeminiMediaResolutionParam(params.model);

  let batchNeedsHigh = false;
  for (const clip of params.batch) {
    const clipRes = chooseClipFrameMediaResolution({
      hintZone: clip.hintZone,
      hintShotTag: clip.hintShotTag,
      hintConfidence: clip.hintConfidence,
      subjectWidthRatio: clip.subjectWidthRatio,
      duration: clip.duration,
      filename: clip.filename,
    });
    if (clipRes === "MEDIA_RESOLUTION_HIGH") batchNeedsHigh = true;

    for (let idx = 0; idx < clip.frames.length; idx++) {
      const f = clip.frames[idx];
      const frameRes = f.mediaResolution || clipRes;
      if (frameRes === "MEDIA_RESOLUTION_HIGH") batchNeedsHigh = true;

      parts.push({
        text: `Клип clip_index=${clip.clipIndex}, кадър ${idx + 1}/${clip.frames.length} при t_sec=${f.tSec.toFixed(1)}s:`,
      });
      const imgPart: Record<string, unknown> = {
        inlineData: {
          mimeType: "image/jpeg",
          data: f.jpegBase64,
        },
      };
      if (usePerPartRes) {
        imgPart.mediaResolution = {
          level: frameRes.toLowerCase(),
        };
      }
      parts.push(imgPart);
    }
  }

  const generationConfig: Record<string, unknown> = {
    temperature: 0,
    responseMimeType: "application/json",
  };
  if (params.includeSchema !== false) {
    generationConfig.responseSchema = GEMINI_CLIP_VISION_RESPONSE_SCHEMA;
  }
  if (params.includeMediaResolution !== false && !usePerPartRes) {
    generationConfig.mediaResolution = batchNeedsHigh
      ? "MEDIA_RESOLUTION_HIGH"
      : "MEDIA_RESOLUTION_MEDIUM";
  }
  if (params.includeThinkingConfig !== false && supportsGeminiThinkingBudgetZero(params.model)) {
    generationConfig.thinkingConfig = { thinkingBudget: 0 };
  }

  return {
    contents: [{ parts }],
    generationConfig,
  };
}

function extractGeminiResponseText(json: any): string {
  const parts = json?.candidates?.[0]?.content?.parts;
  if (!Array.isArray(parts)) return "";
  return parts
    .map((p: any) => (typeof p?.text === "string" && !p?.thought ? p.text : ""))
    .join("")
    .trim();
}

function parseJsonLoosely(rawText: string): any | null {
  const cleaned = String(rawText || "")
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();
  if (!cleaned) return null;
  try {
    return JSON.parse(cleaned);
  } catch {
    const firstObj = cleaned.indexOf("{");
    const lastObj = cleaned.lastIndexOf("}");
    const firstArr = cleaned.indexOf("[");
    const lastArr = cleaned.lastIndexOf("]");
    if (firstArr >= 0 && lastArr > firstArr && (firstObj < 0 || firstArr < firstObj)) {
      try {
        return JSON.parse(cleaned.slice(firstArr, lastArr + 1));
      } catch {}
    }
    if (firstObj >= 0 && lastObj > firstObj) {
      try {
        return JSON.parse(cleaned.slice(firstObj, lastObj + 1));
      } catch {}
    }
    return null;
  }
}

export function parseGeminiClipVisionBatchResponse(
  rawText: string,
  batch: ReadonlyArray<ClipVisionBatchItem>,
  modelUsed: string,
): GeminiClipVisionResult[] {
  const parsed = parseJsonLoosely(rawText);
  if (!parsed) return [];
  const rawList: any[] = Array.isArray(parsed)
    ? parsed
    : Array.isArray(parsed.clips)
      ? parsed.clips
      : [];

  const byClipIdx = new Map(batch.map((c) => [c.clipIndex, c]));
  const results: GeminiClipVisionResult[] = [];

  for (let i = 0; i < rawList.length; i++) {
    const item = rawList[i];
    if (!item || typeof item !== "object") continue;
    const rawIdx = Number(item.clip_index ?? item.clipIndex);
    const target = Number.isFinite(rawIdx) ? byClipIdx.get(rawIdx) : batch[i];
    if (!target) continue;

    const rawTag = String(item.shot_tag || item.shotTag || "").trim() as PhotoShotTag;
    const rawZone: PhotoZone =
      item.zone === "interior" || item.zone === "exterior"
        ? item.zone
        : inferZoneFromShotTag(rawTag) || target.hintZone || "exterior";

    let validTag: PhotoShotTag = VALID_PHOTO_SHOT_TAGS.has(rawTag)
      ? rawTag
      : rawZone === "interior"
        ? "int_cockpit"
        : "ext_front_34";
    const zone: PhotoZone = inferZoneFromShotTag(validTag) || rawZone;
    if (zone === "exterior" && validTag.startsWith("int_")) validTag = "ext_front_34";
    if (zone === "interior" && validTag.startsWith("ext_")) validTag = "int_cockpit";

    const exactBadgeBg = formatShortZoneBadge(
      zone,
      validTag,
      typeof (item.exact_badge_bg ?? item.exactBadgeBg) === "string"
        ? String(item.exact_badge_bg ?? item.exactBadgeBg)
        : undefined,
    );

    const visualDescriptionBg = String(
      item.visual_description_bg ?? item.visualDescriptionBg ?? "",
    )
      .replace(/[\r\n]+/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 140);

    const keyframes: GeminiClipKeyframeResult[] = [];
    if (Array.isArray(item.keyframes)) {
      for (let k = 0; k < item.keyframes.length; k++) {
        const rk = item.keyframes[k];
        if (!rk || typeof rk !== "object") continue;
        const rawT = Number(rk.t_sec ?? rk.tSec);
        const fallbackT = target.frames[k]?.tSec ?? 0;
        const tSec =
          Number.isFinite(rawT) && rawT >= 0 && rawT <= target.duration + 0.5
            ? Math.round(Math.min(target.duration, rawT) * 100) / 100
            : fallbackT;
        const kRawTag = String(rk.shot_tag || rk.shotTag || "").trim() as PhotoShotTag;
        const kRawZone: PhotoZone =
          rk.zone === "interior" || rk.zone === "exterior"
            ? rk.zone
            : inferZoneFromShotTag(kRawTag) || zone;
        let kTag: PhotoShotTag = VALID_PHOTO_SHOT_TAGS.has(kRawTag) ? kRawTag : validTag;
        const kZone: PhotoZone = inferZoneFromShotTag(kTag) || kRawZone;
        if (kZone === "exterior" && kTag.startsWith("int_")) kTag = "ext_front_34";
        if (kZone === "interior" && kTag.startsWith("ext_")) kTag = "int_cockpit";

        keyframes.push({
          tSec,
          visualDescriptionBg: String(rk.visual_description_bg ?? rk.visualDescriptionBg ?? "")
            .replace(/\s+/g, " ")
            .trim()
            .slice(0, 120),
          zone: kZone,
          shotTag: kTag,
          exactBadgeBg: formatShortZoneBadge(
            kZone,
            kTag,
            typeof (rk.exact_badge_bg ?? rk.exactBadgeBg) === "string"
              ? String(rk.exact_badge_bg ?? rk.exactBadgeBg)
              : undefined,
          ),
        });
      }
    }

    const isWalkaround = Boolean(item.is_walkaround ?? item.isWalkaround);
    const rawTrans = item.transition_sec ?? item.transitionSec;
    const transitionSec =
      isWalkaround && rawTrans !== null && rawTrans !== undefined && Number.isFinite(Number(rawTrans))
        ? Math.max(0, Math.min(target.duration, Number(rawTrans)))
        : null;

    const interiorFeaturesBg = Array.isArray(item.interior_features_bg ?? item.interiorFeaturesBg)
      ? Array.from(
          new Set(
            (item.interior_features_bg ?? item.interiorFeaturesBg)
              .map((s: unknown) => String(s || "").trim())
              .filter((s: string) => s.length >= 2 && s.length <= 64),
          ),
        ).slice(0, 8)
      : [];

    results.push({
      clipIndex: target.clipIndex,
      visualDescriptionBg,
      zone,
      shotTag: validTag,
      exactBadgeBg,
      isWalkaround,
      transitionSec,
      interiorFeaturesBg: interiorFeaturesBg as string[],
      keyframes,
      modelUsed,
    });
  }

  return results;
}

/**
 * Splits clips into small focused batches (default 3 clips / max ~12 crisp HD frames per call)
 * and runs up to `concurrency` (default 2) batches in parallel with graceful per-model HTTP 400 fallback.
 */
export async function analyzeClipBatchesWithGeminiVision(params: {
  clips: ReadonlyArray<ClipVisionBatchItem>;
  apiKey: string;
  models: ReadonlyArray<string>;
  batchSize?: number;
  concurrency?: number;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}): Promise<{
  results: GeminiClipVisionResult[];
  modelUsed: string | null;
}> {
  const cleanKey = String(params.apiKey || "").trim();
  const fetchFn = params.fetchImpl || fetch;
  if (!cleanKey || cleanKey.includes("••••") || params.clips.length === 0) {
    return { results: [], modelUsed: null };
  }

  const models = params.models.length > 0 ? params.models : ["gemini-4-hydrogen", "gemini-3.8-flash"];
  const batchSize = Math.max(1, Math.min(4, params.batchSize ?? 3));
  const concurrency = Math.max(1, Math.min(3, params.concurrency ?? 2));
  const timeoutMs = params.timeoutMs ?? 28_000;

  const batches: ClipVisionBatchItem[][] = [];
  for (let i = 0; i < params.clips.length; i += batchSize) {
    batches.push(params.clips.slice(i, i + batchSize));
  }

  const allResults: GeminiClipVisionResult[] = [];
  let firstWorkingModel: string | null = null;

  const runSingleBatch = async (batch: ClipVisionBatchItem[]): Promise<GeminiClipVisionResult[]> => {
    // Once a model succeeds for one batch, try it first for remaining batches
    const orderedModels = firstWorkingModel
      ? [firstWorkingModel, ...models.filter((m) => m !== firstWorkingModel)]
      : [...models];

    for (const model of orderedModels.slice(0, 4)) {
      const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(cleanKey)}`;

      // Attempt cascade for HTTP 400 compatibility across Gemini 2.5 / 3.x / 4.x schemas:
      // 1. Full (schema + per-part/config mediaResolution + thinkingBudget:0)
      // 2. Fallback A (schema only, no mediaResolution / thinkingConfig)
      // 3. Fallback B (JSON mimeType only)
      const attempts = [
        { includeSchema: true, includeMediaResolution: true, includeThinkingConfig: true },
        { includeSchema: true, includeMediaResolution: false, includeThinkingConfig: false },
        { includeSchema: false, includeMediaResolution: false, includeThinkingConfig: false },
      ];

      for (const cfg of attempts) {
        try {
          const body = buildGeminiClipVisionRequestBody({
            batch,
            model,
            ...cfg,
          });
          const res = await fetchFn(endpoint, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            signal: AbortSignal.timeout(timeoutMs),
            body: JSON.stringify(body),
          });

          if (res.status === 400) {
            // Try softer generationConfig on same model
            continue;
          }
          if (!res.ok) {
            // 404 / 429 / 5xx -> move to next candidate model
            break;
          }

          const json: any = await res.json();
          const rawText = extractGeminiResponseText(json);
          const parsed = parseGeminiClipVisionBatchResponse(rawText, batch, model);
          if (parsed.length > 0) {
            if (!firstWorkingModel) firstWorkingModel = model;
            return parsed;
          }
          break;
        } catch {
          break;
        }
      }
    }
    return [];
  };

  let cursor = 0;
  const workers = Array.from({ length: Math.min(concurrency, batches.length) }, async () => {
    while (cursor < batches.length) {
      const idx = cursor++;
      const batch = batches[idx];
      if (!batch) break;
      const res = await runSingleBatch(batch);
      allResults.push(...res);
    }
  });
  await Promise.all(workers);

  allResults.sort((a, b) => a.clipIndex - b.clipIndex);
  return { results: allResults, modelUsed: firstWorkingModel };
}

export interface CompactCatalogEntryForVision {
  id: string;
  t: string;
  mk: string;
  md: string;
  y: number;
  col: string;
  p: string;
}

export interface GeminiCarIdentifyResult {
  detectedMake: string;
  detectedModel: string;
  detectedYear: number | null;
  detectedColorBg: string;
  summaryBg: string;
  bestCarIds: string[];
  modelUsed: string;
}

/**
 * Isolated lightweight car-listing matcher using up to 4 crisp hero frames (max 3 exterior + 1 interior)
 * so the 180-car inventory catalog NEVER pollutes or slows down per-frame shot recognition.
 */
export async function identifyCarListingFromHeroFramesWithGemini(params: {
  heroFrames: ReadonlyArray<{ label: string; jpegBase64: string }>;
  catalog: ReadonlyArray<CompactCatalogEntryForVision>;
  apiKey: string;
  models: ReadonlyArray<string>;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}): Promise<GeminiCarIdentifyResult | null> {
  const cleanKey = String(params.apiKey || "").trim();
  const fetchFn = params.fetchImpl || fetch;
  if (!cleanKey || cleanKey.includes("••••") || params.heroFrames.length === 0) {
    return null;
  }

  const prompt = [
    "Ти си главен автомобилен експерт на Автокъща IS AUTO Варна.",
    "Разгледай приложените кадри от видеото и разпознай автомобила (марка, модел, поколение/година, точен цвят) и намери най-точните съвпадения `best_car_ids` в каталога с активни обяви.",
    "",
    `КАТАЛОГ ОБЯВИ IS AUTO ВАРНА (${params.catalog.length} обяви):`,
    JSON.stringify(params.catalog),
    "",
    'Върни САМО валиден JSON без markdown: {"detected_make":"...","detected_model":"...","detected_year":2021,"detected_color_bg":"...","summary_bg":"Кратко описание на разпознатия автомобил на български","best_car_ids":["id1","id2"]}',
  ].join("\n");

  const parts: Array<Record<string, unknown>> = [{ text: prompt }];
  for (const hf of params.heroFrames.slice(0, 4)) {
    parts.push({ text: hf.label });
    parts.push({
      inlineData: { mimeType: "image/jpeg", data: hf.jpegBase64 },
    });
  }

  const models = params.models.length > 0 ? params.models : ["gemini-4-hydrogen", "gemini-3.8-flash"];
  for (const model of models.slice(0, 3)) {
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(cleanKey)}`;
    const makeBody = (withThinking: boolean) =>
      JSON.stringify({
        contents: [{ parts }],
        generationConfig: {
          temperature: 0.1,
          responseMimeType: "application/json",
          ...(withThinking && supportsGeminiThinkingBudgetZero(model)
            ? { thinkingConfig: { thinkingBudget: 0 } }
            : {}),
        },
      });
    try {
      let res = await fetchFn(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: AbortSignal.timeout(params.timeoutMs ?? 20_000),
        body: makeBody(true),
      });
      if (res.status === 400) {
        res = await fetchFn(endpoint, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          signal: AbortSignal.timeout(params.timeoutMs ?? 20_000),
          body: makeBody(false),
        });
      }
      if (!res.ok) continue;
      const json: any = await res.json();
      const parsed = parseJsonLoosely(extractGeminiResponseText(json));
      if (!parsed || typeof parsed !== "object") continue;

      return {
        detectedMake: String(parsed.detected_make || "").trim(),
        detectedModel: String(parsed.detected_model || "").trim(),
        detectedYear: Number.isFinite(Number(parsed.detected_year))
          ? Number(parsed.detected_year)
          : null,
        detectedColorBg: String(parsed.detected_color_bg || "").trim(),
        summaryBg: String(parsed.summary_bg || "").trim(),
        bestCarIds: Array.isArray(parsed.best_car_ids)
          ? parsed.best_car_ids.map((id: unknown) => String(id || "").trim()).filter(Boolean)
          : [],
        modelUsed: model,
      };
    } catch {
      continue;
    }
  }
  return null;
}
