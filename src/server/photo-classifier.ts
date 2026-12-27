import fs from "fs/promises";
import path from "path";
import crypto from "crypto";
import sharp from "sharp";
import type { ClassifiedPhoto, OutdoorEnvironment, PhotoShotTag, PhotoZone } from "../shared/types.js";
import {
  CLIP_EXT_FEATURE_DEFS,
  CLIP_INT_FEATURE_DEFS,
  DETAIL_CLOSEUP_SHOT_TAGS,
  FULL_EXTERIOR_SHOT_TAGS,
  PHOTO_SHOT_LABELS_BG,
  SHOT_TAG_SORT_ORDER,
  buildGeminiExactPhotoBatchPrompt,
  formatShortZoneBadge,
  parseGeminiExactPhotoBatchResponse,
} from "../shared/photo-shot-tags.js";
import {
  SHATRA_VISION_PROTOTYPES,
  normalizeUnitVector,
  scoreNoTentCanopyFromEmbeddings,
  type ShatraScoreBreakdown,
} from "../shared/shatra-vision-prototypes.js";
import {
  GEMINI_PHOTO_VISION_RESPONSE_SCHEMA,
  supportsGeminiMediaResolutionParam,
  supportsGeminiThinkingBudgetZero,
} from "../shared/vision-recognition.js";
import { resolveLatestGeminiModels } from "../shared/gemini-model-resolver.js";
import { assertSafeExternalHttpUrlWithDns, readBoundedResponseBuffer } from "./security.js";
import { PHOTO_CACHE_DIR, ensureDataDirs } from "./storage.js";

export { PHOTO_SHOT_LABELS_BG };
export type { ShatraScoreBreakdown };

export interface RawPhotoAnalysisMetrics {
  width: number;
  height: number;
  topLuma: number;
  topBlueMinusRed: number;
  topGreenFoliagePct: number;
  topBrightGlarePct: number;
  topDarkPct: number;
  topYellowLedPct: number;
  botLuma: number;
  botSat: number;
  botEdge: number;
  midSat: number;
  allDarkPct: number;
  plateWhitePx: number;
}

const CLIP_BINARY_EXT = "a photo of a car seen from the outside";
const CLIP_BINARY_INT = "a photo taken inside a car cabin interior";
const CLIP_REAL_VEHICLE = "a real photograph of a vehicle";
const CLIP_PLAIN_LOGO = "a plain black and red company logo graphic with no vehicle";

interface ClipShotPromptDef {
  label: string;
  zone: PhotoZone;
  shotTag: PhotoShotTag;
  isFullExterior: boolean;
  reasonBg: string;
}

const CLIP_SHOT_PROMPT_DEFS: ClipShotPromptDef[] = [
  {
    label: "front three-quarter exterior view of a whole car showing grille and headlights outdoors",
    zone: "exterior",
    shotTag: "ext_front_hero",
    isFullExterior: true,
    reasonBg: "CLIP Vision: външен изглед отпред / три четвърти",
  },
  {
    label: "side profile exterior view of a whole car showing doors and silhouette outdoors",
    zone: "exterior",
    shotTag: "ext_side_profile",
    isFullExterior: true,
    reasonBg: "CLIP Vision: цял страничен профил на автомобила",
  },
  {
    label: "rear exterior view of a car showing taillights, trunk, and bumper outdoors",
    zone: "exterior",
    shotTag: "ext_rear",
    isFullExterior: true,
    reasonBg: "CLIP Vision: външен изглед отзад и стопове",
  },
  {
    label: "close-up exterior photo of a car alloy wheel, tire, ceramic brake caliper, headlight, or side mirror",
    zone: "exterior",
    shotTag: "ext_detail",
    isFullExterior: false,
    reasonBg: "CLIP Vision: външен детайл (джанта / спирачки / фар / огледало)",
  },
  {
    label: "exterior view of an open pickup truck cargo bed or open trunk from outside",
    zone: "exterior",
    shotTag: "ext_rear",
    isFullExterior: false,
    reasonBg: "CLIP Vision: външна каросерия / багажник отвън",
  },
  {
    label: "interior view inside a car cabin showing steering wheel, dashboard, and gauges",
    zone: "interior",
    shotTag: "int_cockpit",
    isFullExterior: false,
    reasonBg: "CLIP Vision: интериор — волан, табло и уреди",
  },
  {
    label: "close-up interior photo of car infotainment screen, backup camera display, or center console",
    zone: "interior",
    shotTag: "int_screen_console",
    isFullExterior: false,
    reasonBg: "CLIP Vision: интериор — мултимедия, навигация и конзола",
  },
  {
    label: "interior photo of front driver and passenger seats upholstery inside a car cabin",
    zone: "interior",
    shotTag: "int_front_seats",
    isFullExterior: false,
    reasonBg: "CLIP Vision: интериор — предни седалки и салон",
  },
  {
    label: "interior photo of rear passenger back seats bench inside a car cabin",
    zone: "interior",
    shotTag: "int_rear_seats",
    isFullExterior: false,
    reasonBg: "CLIP Vision: интериор — задни седалки",
  },
  {
    label: "close-up interior photo of car door panel buttons, speaker grille, sunroof, or switch",
    zone: "interior",
    shotTag: "int_detail",
    isFullExterior: false,
    reasonBg: "CLIP Vision: интериор — бутони, озвучаване и детайли",
  },
];

const CLIP_EXT_FULL_LABELS = CLIP_SHOT_PROMPT_DEFS.filter(
  (d) => d.zone === "exterior" && d.isFullExterior,
).map((d) => d.label);
const CLIP_EXT_DETAIL_LABELS = CLIP_SHOT_PROMPT_DEFS.filter(
  (d) => d.zone === "exterior" && !d.isFullExterior,
).map((d) => d.label);
const CLIP_ALL_ZONE_LABELS = CLIP_SHOT_PROMPT_DEFS.map((d) => d.label);

const ALL_STATIC_CLIP_PROMPTS = Array.from(
  new Set([
    CLIP_BINARY_EXT,
    CLIP_BINARY_INT,
    CLIP_REAL_VEHICLE,
    CLIP_PLAIN_LOGO,
    ...CLIP_ALL_ZONE_LABELS,
    ...CLIP_EXT_FEATURE_DEFS.map((d) => d.label),
    ...CLIP_INT_FEATURE_DEFS.map((d) => d.label),
  ]),
);

let clipTextEmbMapPromise: Promise<Map<string, number[]> | null> | null = null;
let clipVisionEmbedderPromise: Promise<{
  processor: any;
  visionModel: any;
  RawImage: any;
} | null> | null = null;

async function getClipTextEmbeddingsMap(): Promise<Map<string, number[]> | null> {
  if (!clipTextEmbMapPromise) {
    clipTextEmbMapPromise = (async () => {
      try {
        const { AutoTokenizer, CLIPTextModelWithProjection } = await import(
          "@huggingface/transformers"
        );
        const modelId = "Xenova/clip-vit-base-patch32";
        const [tokenizer, textModel] = await Promise.all([
          AutoTokenizer.from_pretrained(modelId),
          CLIPTextModelWithProjection.from_pretrained(modelId, {
            device: "cpu",
            dtype: "q8",
          }),
        ]);
        const inputs = tokenizer(ALL_STATIC_CLIP_PROMPTS, { padding: true, truncation: true });
        const out = await textModel(inputs);
        const data = out.text_embeds.data as Float32Array;
        const dims = out.text_embeds.dims as number[];
        const dim = dims[dims.length - 1] || 512;
        const map = new Map<string, number[]>();
        for (let i = 0; i < ALL_STATIC_CLIP_PROMPTS.length; i++) {
          const slice = data.subarray(i * dim, (i + 1) * dim);
          map.set(ALL_STATIC_CLIP_PROMPTS[i], normalizeUnitVector(slice));
        }
        return map;
      } catch (err) {
        console.warn("[photo-classifier] CLIP text embeddings unavailable, using pixel fallback:", err);
        clipTextEmbMapPromise = null;
        return null;
      }
    })();
  }
  return clipTextEmbMapPromise;
}

function scoreClipZeroShotFromEmbedding(
  imgEmbUnit: readonly number[],
  labels: readonly string[],
  textEmbMap: Map<string, number[]>,
  logitScale = 100.0,
): Array<{ label: string; score: number }> {
  const logits = labels.map((label) => {
    const t = textEmbMap.get(label);
    if (!t) return 0;
    let sum = 0;
    const len = Math.min(imgEmbUnit.length, t.length);
    for (let i = 0; i < len; i++) sum += imgEmbUnit[i] * t[i];
    return sum * logitScale;
  });
  const maxL = Math.max(...logits);
  const exps = logits.map((l) => Math.exp(l - maxL));
  const denom = exps.reduce((a, b) => a + b, 0) || 1;
  return labels
    .map((label, i) => ({ label, score: exps[i] / denom }))
    .sort((a, b) => b.score - a.score);
}

async function getClipVisionEmbedder(): Promise<{
  processor: any;
  visionModel: any;
  RawImage: any;
} | null> {
  if (!clipVisionEmbedderPromise) {
    clipVisionEmbedderPromise = (async () => {
      try {
        const { AutoProcessor, CLIPVisionModelWithProjection, RawImage } = await import(
          "@huggingface/transformers"
        );
        const modelId = "Xenova/clip-vit-base-patch32";
        const [processor, visionModel] = await Promise.all([
          AutoProcessor.from_pretrained(modelId),
          CLIPVisionModelWithProjection.from_pretrained(modelId, {
            device: "cpu",
            dtype: "q8",
          }),
        ]);
        return { processor, visionModel, RawImage };
      } catch (err) {
        console.warn("[photo-classifier] CLIP Vision embedder unavailable:", err);
        clipVisionEmbedderPromise = null;
        return null;
      }
    })();
  }
  return clipVisionEmbedderPromise;
}

async function bufferToClipRawImage(
  buffer: Buffer,
  RawImageCtor: any,
  cropTopRatio?: number,
): Promise<any> {
  let pipeline = sharp(buffer).rotate();
  if (cropTopRatio && cropTopRatio > 0 && cropTopRatio < 1) {
    const meta = await sharp(buffer).rotate().metadata();
    const w = Math.max(16, meta.width || 640);
    const h = Math.max(16, meta.height || 480);
    const cropH = Math.max(32, Math.min(h, Math.round(h * cropTopRatio)));
    pipeline = pipeline.extract({ left: 0, top: 0, width: w, height: cropH });
  }

  const { data, info } = await pipeline
    .resize(256, 256, { fit: "inside", withoutEnlargement: true })
    .removeAlpha()
    .toColorspace("srgb")
    .raw()
    .toBuffer({ resolveWithObject: true });

  return new RawImageCtor(new Uint8ClampedArray(data), info.width, info.height, 3);
}

async function askGeminiNoTentTieBreaker(
  buffer: Buffer,
  apiKey: string,
): Promise<{
  isNoTent: boolean;
  category: ShatraScoreBreakdown["category"];
  reasonBg: string;
} | null> {
  const cleanKey = apiKey.trim();
  if (!cleanKey || cleanKey.includes("••••")) return null;

  try {
    const resized = await sharp(buffer)
      .rotate()
      .resize(640, 640, { fit: "inside", withoutEnlargement: true })
      .jpeg({ quality: 78 })
      .toBuffer();

    const prompt = [
      "You are inspecting a car dealership photo from IS AUTO Bulgaria.",
      "Classify strictly whether this car is photographed OUTDOORS WITH NO TENT/CANOPY OVERHEAD ('без шатра') vs UNDER A COVERED TENT/CANOPY/SHED ROOF ('под шатра') or INSIDE A STUDIO/SHOWROOM.",
      "CRITICAL CLUES:",
      "- UNDER TENT/SHATRA (isNoTent = false): metal or wooden canopy trusses/beams/corrugated roof visible at top edge, parallel striped canopy roof reflections across the hood/windshield/roof, covered shade over cobblestone pavers.",
      "- INDOOR STUDIO/SHOWROOM (isNoTent = false): indoor walls, studio ceiling lights, indoor showroom floor, white studio cutout background.",
      "- NON EXTERIOR (isNoTent = false): car interior cabin, logo placeholder, extreme close-up.",
      "- NO TENT / OPEN AIR (isNoTent = true): car photographed outdoors under open sky (e.g. outside a glass office building with IS AUTO / АВТО КЪЩА signage, open parking lot, trees/sky/clouds, NO roof or canopy over the car).",
      'Return strict JSON: {"isNoTent": boolean, "category": "no_tent_varna_glass"|"no_tent_open_sky"|"under_tent_shatra"|"indoor_studio"|"non_exterior", "reasonBg": "short Bulgarian explanation"}',
    ].join("\n");

    const discovered = await resolveLatestGeminiModels(cleanKey, "chat");
    // Prefer full non-lite Flash vision models (highest accuracy on roof reflections vs glass facades)
    const preferredVision = [
      "gemini-3.5-flash",
      ...discovered.filter((m) => /flash/i.test(m) && !/lite|2\.0|2\.5|omni|transcribe/i.test(m)),
      "gemini-flash-latest",
      ...discovered.filter((m) => /flash/i.test(m) && !/2\.0|2\.5|omni|transcribe/i.test(m)),
    ];
    const models = Array.from(new Set(preferredVision)).slice(0, 4);

    const b64 = resized.toString("base64");
    for (const model of models) {
      const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(cleanKey)}`;
      const makeBody = (includeThinkingBudget: boolean) =>
        JSON.stringify({
          contents: [
            {
              parts: [
                { text: prompt },
                { inlineData: { mimeType: "image/jpeg", data: b64 } },
              ],
            },
          ],
          generationConfig: {
            temperature: 0,
            responseMimeType: "application/json",
            ...(includeThinkingBudget ? { thinkingConfig: { thinkingBudget: 0 } } : {}),
          },
        });

      let res = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: AbortSignal.timeout(14_000),
        body: makeBody(true),
      });
      if (res.status === 400) {
        // Retry without thinkingConfig if a model variant does not support thinkingBudget
        res = await fetch(endpoint, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          signal: AbortSignal.timeout(14_000),
          body: makeBody(false),
        });
      }
      if (res.status === 404 || res.status === 400) continue;
      if (!res.ok) continue;

      const json = (await res.json()) as any;
      const rawText = String(json?.candidates?.[0]?.content?.parts?.[0]?.text || "").trim();
      if (!rawText) continue;
      const cleanedJson = rawText.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();
      let parsed: any;
      try {
        parsed = JSON.parse(cleanedJson);
      } catch {
        continue;
      }
      if (typeof parsed?.isNoTent === "boolean") {
        const validCategories = new Set([
          "no_tent_varna_glass",
          "no_tent_open_sky",
          "under_tent_shatra",
          "indoor_studio",
          "non_exterior",
        ]);
        const category = validCategories.has(parsed.category)
          ? (parsed.category as ShatraScoreBreakdown["category"])
          : parsed.isNoTent
            ? "no_tent_open_sky"
            : "under_tent_shatra";
        return {
          isNoTent: parsed.isNoTent,
          category,
          reasonBg:
            typeof parsed.reasonBg === "string" && parsed.reasonBg.trim()
              ? `${parsed.reasonBg.trim()} (Gemini Vision)`
              : parsed.isNoTent
                ? "Потвърдена БЕЗ шатра (открито пространство — Gemini Vision)"
                : "Под шатра / закрито (Gemini Vision)",
        };
      }
    }
  } catch {
    // Graceful fallback to CLIP Vision linear probe decision
  }
  return null;
}

/**
 * Multi-photo Gemini HD Vision exact automotive classifier.
 * Inspects up to 6 crisp 768px photos per request with `MEDIA_RESOLUTION_HIGH`, 2-step grounded
 * observation, and strict JSON schema to return surgical-accuracy `zone`, `shotTag`, and `exactBadgeBg`.
 */
export async function classifyCarPhotosExactWithGeminiVision(
  entries: ReadonlyArray<{ id: string; buffer: Buffer }>,
  geminiApiKey?: string,
): Promise<
  Map<
    string,
    {
      zone: PhotoZone;
      shotTag: PhotoShotTag;
      exactBadgeBg: string;
      visualDescriptionBg?: string;
      secondaryShotTags?: PhotoShotTag[];
      visibleFeaturesBg?: string[];
    }
  >
> {
  const resultMap = new Map<
    string,
    {
      zone: PhotoZone;
      shotTag: PhotoShotTag;
      exactBadgeBg: string;
      visualDescriptionBg?: string;
      secondaryShotTags?: PhotoShotTag[];
      visibleFeaturesBg?: string[];
    }
  >();
  const cleanKey = String(geminiApiKey || "").trim();
  if (!cleanKey || cleanKey.includes("••••") || entries.length === 0) {
    return resultMap;
  }

  let models: string[];
  try {
    const discovered = await resolveLatestGeminiModels(cleanKey, "vision");
    models = Array.from(new Set(discovered)).slice(0, 4);
  } catch {
    models = ["gemini-4-hydrogen", "gemini-3.8-flash", "gemini-2.5-flash", "gemini-flash-latest"];
  }

  const batchSize = 6;
  for (let start = 0; start < entries.length; start += batchSize) {
    const batch = entries.slice(start, start + batchSize);
    let b64Images: string[];
    try {
      b64Images = await Promise.all(
        batch.map(async (item) => {
          const jpg = await sharp(item.buffer)
            .rotate()
            .resize(768, 768, { fit: "inside", withoutEnlargement: true })
            .jpeg({ quality: 84 })
            .toBuffer();
          return jpg.toString("base64");
        }),
      );
    } catch {
      continue;
    }

    const prompt = buildGeminiExactPhotoBatchPrompt(batch.length);

    for (const model of models) {
      const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(cleanKey)}`;
      const usePerPartRes = supportsGeminiMediaResolutionParam(model);
      const makeBody = (cfg: {
        includeSchema: boolean;
        includeMediaResolution: boolean;
        includeThinkingBudget: boolean;
      }) => {
        const parts: Array<Record<string, unknown>> = [{ text: prompt }];
        for (let i = 0; i < b64Images.length; i++) {
          parts.push({ text: `Photo index ${i}:` });
          const imgPart: Record<string, unknown> = {
            inlineData: { mimeType: "image/jpeg", data: b64Images[i] },
          };
          if (cfg.includeMediaResolution && usePerPartRes) {
            imgPart.mediaResolution = { level: "media_resolution_high" };
          }
          parts.push(imgPart);
        }
        const generationConfig: Record<string, unknown> = {
          temperature: 0,
          responseMimeType: "application/json",
        };
        if (cfg.includeSchema) {
          generationConfig.responseSchema = GEMINI_PHOTO_VISION_RESPONSE_SCHEMA;
        }
        if (cfg.includeMediaResolution && !usePerPartRes) {
          generationConfig.mediaResolution = "MEDIA_RESOLUTION_HIGH";
        }
        if (cfg.includeThinkingBudget && supportsGeminiThinkingBudgetZero(model)) {
          generationConfig.thinkingConfig = { thinkingBudget: 0 };
        }
        return JSON.stringify({ contents: [{ parts }], generationConfig });
      };

      const attempts = [
        { includeSchema: true, includeMediaResolution: true, includeThinkingBudget: true },
        { includeSchema: true, includeMediaResolution: false, includeThinkingBudget: false },
        { includeSchema: false, includeMediaResolution: false, includeThinkingBudget: false },
      ];

      let batchSucceeded = false;
      for (const cfg of attempts) {
        try {
          const res = await fetch(endpoint, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            signal: AbortSignal.timeout(28_000),
            body: makeBody(cfg),
          });
          if (res.status === 400) continue;
          if (!res.ok) break;

          const json = (await res.json()) as any;
          const rawText = (json?.candidates?.[0]?.content?.parts || [])
            .map((p: any) => (typeof p?.text === "string" && !p?.thought ? p.text : ""))
            .join("")
            .trim();
          const parsed = parseGeminiExactPhotoBatchResponse(rawText, batch.length);
          if (parsed.length === 0) break;

          for (const item of parsed) {
            const entry = batch[item.index];
            if (!entry) continue;
            resultMap.set(entry.id, {
              zone: item.zone,
              shotTag: item.shotTag,
              exactBadgeBg: item.exactBadgeBg,
              ...(item.visualDescriptionBg ? { visualDescriptionBg: item.visualDescriptionBg } : {}),
              ...(item.secondaryShotTags?.length ? { secondaryShotTags: item.secondaryShotTags } : {}),
              ...(item.visibleFeaturesBg?.length ? { visibleFeaturesBg: item.visibleFeaturesBg } : {}),
            });
          }
          batchSucceeded = true;
          break;
        } catch {
          break;
        }
      }
      if (batchSucceeded) break;
    }
  }

  return resultMap;
}

function detectNonExteriorFromClipEmbedding(
  embFull: readonly number[],
  textEmbMap: Map<string, number[]> | null,
): boolean {
  if (!textEmbMap) return false;
  const binPreds = scoreClipZeroShotFromEmbedding(
    embFull,
    [CLIP_BINARY_EXT, CLIP_BINARY_INT],
    textEmbMap,
  );
  const binExtProb = binPreds.find((p) => p.label === CLIP_BINARY_EXT)?.score ?? 1;
  if (binExtProb < 0.47) return true;

  // Fine-grained zone check catches infotainment/MMI screens that draw a car silhouette graphic
  // (which can nudge binary ext/int near 0.5 while fine-grained interior screen labels dominate).
  if (binExtProb < 0.65) {
    const finePreds = scoreClipZeroShotFromEmbedding(
      embFull,
      CLIP_ALL_ZONE_LABELS,
      textEmbMap,
    );
    let fineExtProb = 0;
    for (const p of finePreds) {
      if (CLIP_EXT_FULL_LABELS.includes(p.label) || CLIP_EXT_DETAIL_LABELS.includes(p.label)) {
        fineExtProb += p.score;
      }
    }
    const ensembleExtProb = binExtProb * 0.55 + fineExtProb * 0.45;
    if (ensembleExtProb < 0.44) return true;
  }

  const logoPreds = scoreClipZeroShotFromEmbedding(
    embFull,
    [CLIP_REAL_VEHICLE, CLIP_PLAIN_LOGO],
    textEmbMap,
  );
  const realCarProb = logoPreds.find((p) => p.label === CLIP_REAL_VEHICLE)?.score ?? 1;
  return realCarProb < 0.035;
}

/**
 * Classifies whether a car photo is taken WITHOUT a tent/canopy ("БЕЗ ШАТРА")
 * using our v3 calibrated CLIP ViT-B/32 Vision L2-Regularized Linear Probe
 * over `[full_image_512, top_36%_crop_512]` + 2-way CLIP non-exterior check,
 * with a dynamic Gemini Flash Vision tie-breaker strictly on narrow borderline margins.
 */
export async function classifyNoTentCanopyBuffer(
  buffer: Buffer,
  options?: { geminiApiKey?: string; allowGeminiTieBreaker?: boolean },
): Promise<ShatraScoreBreakdown & { usedGeminiTieBreaker?: boolean }> {
  const [embedder, textEmbMap] = await Promise.all([
    getClipVisionEmbedder(),
    getClipTextEmbeddingsMap(),
  ]);
  if (!embedder) {
    const m = await extractPhotoMetrics(buffer);
    const fb = scorePhotoOutdoorDaylight(m);
    const isNoTent = fb.environment === "outdoor_daylight";
    return {
      isNoTent,
      isBorderline: false,
      isNonExterior: false,
      confidence: fb.outdoorScore,
      margin: Number(((fb.outdoorScore - 0.58) * 0.2).toFixed(4)),
      sGlass: fb.outdoorScore,
      sOpen: fb.outdoorScore,
      sShatra: 1 - fb.outdoorScore,
      sStudio: 0.5,
      bestPos: fb.outdoorScore,
      bestNeg: 1 - fb.outdoorScore,
      category: isNoTent ? "no_tent_open_sky" : "under_tent_shatra",
      reasonBg: isNoTent
        ? `Снимана БЕЗ шатра (${fb.reason})`
        : `Под шатра / закрито (${fb.reason})`,
    };
  }

  const { processor, visionModel, RawImage } = embedder;
  const [rawFull, rawTop] = await Promise.all([
    bufferToClipRawImage(buffer, RawImage),
    bufferToClipRawImage(buffer, RawImage, SHATRA_VISION_PROTOTYPES.topCropRatio),
  ]);

  const outFull = await visionModel(await processor(rawFull));
  const embFull = normalizeUnitVector(outFull.image_embeds.data as Float32Array);

  const outTop = await visionModel(await processor(rawTop));
  const embTop = normalizeUnitVector(outTop.image_embeds.data as Float32Array);

  const nonExteriorHint = detectNonExteriorFromClipEmbedding(embFull, textEmbMap);
  const baseScore = scoreNoTentCanopyFromEmbeddings(embFull, embTop, nonExteriorHint);

  if (
    baseScore.isBorderline &&
    options?.allowGeminiTieBreaker !== false &&
    options?.geminiApiKey?.trim()
  ) {
    const geminiVerdict = await askGeminiNoTentTieBreaker(buffer, options.geminiApiKey);
    if (geminiVerdict) {
      return {
        ...baseScore,
        isNoTent: geminiVerdict.isNoTent,
        isNonExterior: geminiVerdict.category === "non_exterior",
        confidence: geminiVerdict.isNoTent
          ? Math.max(baseScore.confidence, 0.9)
          : Math.min(baseScore.confidence, 0.12),
        category: geminiVerdict.category,
        reasonBg: geminiVerdict.reasonBg,
        usedGeminiTieBreaker: true,
      };
    }
  }

  return baseScore;
}

export async function fetchAndCachePhoto(
  url: string,
  referer = "https://isautovarna.mobile.bg/",
): Promise<{ localPath: string; buffer: Buffer }> {
  await assertSafeExternalHttpUrlWithDns(url, { label: "URL на снимка" });
  await ensureDataDirs();
  const hash = crypto.createHash("sha1").update(url).digest("hex").slice(0, 20);
  const cachedJpg = path.join(PHOTO_CACHE_DIR, `${hash}.jpg`);

  try {
    const existing = await fs.readFile(cachedJpg);
    if (existing.length > 2000) {
      return { localPath: cachedJpg, buffer: existing };
    }
  } catch {
    // Download fresh
  }

  let lastErr: unknown;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      let currentUrl = url;
      let res: Response | null = null;
      for (let hop = 0; hop <= 5; hop++) {
        await assertSafeExternalHttpUrlWithDns(currentUrl, { label: "URL на снимка" });
        const attemptRes = await fetch(currentUrl, {
          headers: {
            "User-Agent":
              "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
            Accept: "image/avif,image/webp,image/apng,image/*,*/*;q=0.8",
            Referer: referer,
          },
          redirect: "manual",
          signal: AbortSignal.timeout(15_000),
        });
        if (attemptRes.status >= 300 && attemptRes.status < 400) {
          const loc = attemptRes.headers.get("location");
          if (loc) {
            try {
              await attemptRes.body?.cancel();
            } catch {}
            if (hop >= 5) {
              throw new Error(`Твърде много пренасочвания за снимка ${url}`);
            }
            currentUrl = new URL(loc, currentUrl).toString();
            continue;
          }
        }
        res = attemptRes;
        break;
      }
      if (!res || !res.ok) throw new Error(`HTTP ${res?.status ?? 0} fetching image ${url}`);
      const rawBuf = await readBoundedResponseBuffer(res, 25 * 1024 * 1024, "снимка");
      const normalizedJpg = await sharp(rawBuf)
        .rotate()
        .resize({ width: 1920, height: 1920, fit: "inside", withoutEnlargement: true })
        .jpeg({ quality: 92, mozjpeg: true })
        .toBuffer();
      const tmpJpg = `${cachedJpg}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 6)}.tmp`;
      try {
        await fs.writeFile(tmpJpg, normalizedJpg);
        await fs.rename(tmpJpg, cachedJpg);
      } catch (writeErr) {
        await fs.unlink(tmpJpg).catch(() => {});
        throw writeErr;
      }
      return { localPath: cachedJpg, buffer: normalizedJpg };
    } catch (err) {
      if (err instanceof Error && /Забранен|Непозволен|Невалиден|пренасочвания/i.test(err.message)) {
        throw err;
      }
      lastErr = err;
      await new Promise((r) => setTimeout(r, 350));
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error(`Failed to fetch photo ${url}`);
}

export async function extractPhotoMetrics(buffer: Buffer): Promise<RawPhotoAnalysisMetrics> {
  const meta = await sharp(buffer).metadata();
  const W = 96;
  const H = 96;
  const raw = await sharp(buffer).resize(W, H, { fit: "fill" }).removeAlpha().raw().toBuffer();

  const lumaAt = (x: number, y: number) => {
    const i = (y * W + x) * 3;
    return 0.299 * raw[i] + 0.587 * raw[i + 1] + 0.114 * raw[i + 2];
  };

  let topLuma = 0;
  let topBlueMinusRed = 0;
  let topGreenFoliage = 0;
  let topBrightGlare = 0;
  let topDark = 0;
  let topYellowLed = 0;
  let topN = 0;

  let botLuma = 0;
  let botSat = 0;
  let botEdge = 0;
  let botN = 0;

  let midSat = 0;
  let midN = 0;
  let allDark = 0;
  let plateWhitePx = 0;

  const topLimit = Math.floor(H * 0.26);
  const botStart = Math.floor(H * 0.82);
  const midStart = Math.floor(H * 0.28);
  const midEnd = Math.floor(H * 0.78);

  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 3;
      const r = raw[i];
      const g = raw[i + 1];
      const b = raw[i + 2];
      const l = 0.299 * r + 0.587 * g + 0.114 * b;
      const mx = Math.max(r, g, b);
      const mn = Math.min(r, g, b);
      const sat = mx > 0 ? (mx - mn) / mx : 0;

      if (l < 66) allDark++;

      if (y < topLimit) {
        topLuma += l;
        topBlueMinusRed += b - r;
        if (g > r + 6 && g > b + 6 && l > 40 && l < 200) topGreenFoliage++;
        if (l > 236) topBrightGlare++;
        if (l < 58) topDark++;
        if (r > 190 && g > 175 && b < 145 && r - b > 45) topYellowLed++;
        topN++;
      }

      if (y >= midStart && y <= midEnd) {
        midSat += sat;
        midN++;
      }

      if (y >= botStart && x >= 6 && x < W - 6) {
        botLuma += l;
        botSat += sat;
        botN++;
        if (x > 6 && y > botStart) {
          botEdge += Math.abs(l - lumaAt(x - 1, y)) + Math.abs(l - lumaAt(x, y - 1));
        }
      }

      if (
        y >= Math.floor(H * 0.45) &&
        y <= Math.floor(H * 0.84) &&
        x >= Math.floor(W * 0.18) &&
        x <= Math.floor(W * 0.82)
      ) {
        if (l > 215 && sat < 0.12) plateWhitePx++;
      }
    }
  }

  return {
    width: meta.width || 1280,
    height: meta.height || 960,
    topLuma: topLuma / Math.max(1, topN),
    topBlueMinusRed: topBlueMinusRed / Math.max(1, topN),
    topGreenFoliagePct: (topGreenFoliage / Math.max(1, topN)) * 100,
    topBrightGlarePct: (topBrightGlare / Math.max(1, topN)) * 100,
    topDarkPct: (topDark / Math.max(1, topN)) * 100,
    topYellowLedPct: (topYellowLed / Math.max(1, topN)) * 100,
    botLuma: botLuma / Math.max(1, botN),
    botSat: botSat / Math.max(1, botN),
    botEdge: botEdge / Math.max(1, botN),
    midSat: midSat / Math.max(1, midN),
    allDarkPct: (allDark / (W * H)) * 100,
    plateWhitePx,
  };
}

function fallbackPixelZoneScore(
  m: RawPhotoAnalysisMetrics,
  index: number,
  totalPhotos: number,
): { zone: PhotoZone; confidence: number; reason: string; isFullExterior: boolean } {
  let extScore = 0;
  if (m.botEdge <= 23.5) extScore += 2.0;
  else if (m.botEdge >= 27.0) extScore -= 2.8;
  if (m.topDarkPct >= 54 && Math.abs(m.topBlueMinusRed) < 5.5) extScore -= 2.4;
  else if (m.topGreenFoliagePct >= 8 || m.topBlueMinusRed >= 9.5) extScore += 1.6;
  if (m.botLuma < 32 && m.allDarkPct > 48) extScore -= 2.6;
  if (m.midSat < 0.135 && m.topGreenFoliagePct < 4.5 && index >= Math.floor(totalPhotos * 0.4)) {
    extScore -= 2.9;
  }
  const frac = totalPhotos > 1 ? index / (totalPhotos - 1) : 0;
  if (index === 0) extScore += 2.2;
  else if (frac <= 0.34) extScore += 0.85;
  else if (frac >= 0.55) extScore -= 1.1;

  const zone: PhotoZone = extScore >= 0 ? "exterior" : "interior";
  return {
    zone,
    confidence: Number(Math.min(0.96, 0.55 + Math.abs(extScore) * 0.08).toFixed(2)),
    reason: zone === "exterior" ? "външен кадър" : "интериорен кадър",
    isFullExterior: zone === "exterior" && index < 7,
  };
}

function scorePhotoOutdoorDaylight(
  m: RawPhotoAnalysisMetrics,
  clipOutdoorProb?: number,
): {
  environment: OutdoorEnvironment;
  outdoorScore: number;
  reason: string;
} {
  let pixelScore = 0.52;
  const reasons: string[] = [];

  if (m.topBrightGlarePct >= 9.0) {
    pixelScore -= 0.34;
    reasons.push("преекспонирани прозорци/осветление на закрито хале");
  } else if (m.topBrightGlarePct <= 4.0) {
    pixelScore += 0.12;
  }

  if (m.topYellowLedPct >= 3.5) {
    pixelScore -= 0.22;
    reasons.push("изкуствено LED осветление на таван");
  }

  if (m.botLuma < 62) {
    pixelScore -= 0.32;
    reasons.push("тъмна настилка под навес/хале");
  } else if (m.botLuma >= 105 && m.botSat <= 0.16) {
    pixelScore += 0.22;
    reasons.push("светъл открит асфалт на дневна светлина");
  }

  if (m.topBlueMinusRed >= 9.5 && m.topBrightGlarePct < 6.0) {
    pixelScore += 0.18;
    reasons.push("естествен дневен спектър");
  } else if (m.topGreenFoliagePct >= 7.0) {
    pixelScore += 0.22;
    reasons.push("открита зеленина и дървета");
  }

  if (m.plateWhitePx >= 10 && m.topBrightGlarePct < 7.0) {
    pixelScore += 0.12;
    reasons.push("ярка дневна осветеност");
  } else if (m.plateWhitePx === 0 && m.botLuma < 90) {
    pixelScore -= 0.14;
  }

  const clampedPixel = Math.max(0.04, Math.min(0.98, pixelScore));
  const finalScore =
    clipOutdoorProb !== undefined
      ? Math.max(0.04, Math.min(0.99, clampedPixel * 0.55 + clipOutdoorProb * 0.45))
      : clampedPixel;

  const environment: OutdoorEnvironment =
    finalScore >= 0.58 ? "outdoor_daylight" : "indoor_showroom";

  return {
    environment,
    outdoorScore: Number(finalScore.toFixed(2)),
    reason:
      reasons.slice(0, 2).join("; ") ||
      (environment === "outdoor_daylight"
        ? "открита дневна снимка (CLIP Vision)"
        : "закрито помещение / навес (CLIP Vision)"),
  };
}

const PROMPT_DEF_BY_LABEL = new Map<string, ClipShotPromptDef>(
  CLIP_SHOT_PROMPT_DEFS.map((d) => [d.label, d]),
);

async function analyzePreparedEntries(
  rawEntries: Array<{
    id?: string;
    url: string;
    localPath: string;
    buffer: Buffer;
    index: number;
    metrics: RawPhotoAnalysisMetrics;
    manualZone?: PhotoZone;
    excluded?: boolean;
  }>,
  options?: {
    geminiApiKey?: string;
    allowGeminiTieBreaker?: boolean;
    useGeminiExactShotTags?: boolean;
  },
): Promise<{
  photos: ClassifiedPhoto[];
  isOutdoorDaylight: boolean;
  outdoorConfidence: number;
  outdoorSummary: string;
}> {
  const total = rawEntries.length;
  if (total === 0) {
    return {
      photos: [],
      isOutdoorDaylight: false,
      outdoorConfidence: 0,
      outdoorSummary: "Няма достъпни снимки за анализ",
    };
  }

  const [embedder, textEmbMap] = await Promise.all([
    getClipVisionEmbedder(),
    getClipTextEmbeddingsMap(),
  ]);

  const classifiedItems: Array<{
    photo: ClassifiedPhoto;
    isFullExterior: boolean;
    buffer: Buffer;
    shatraScore?: ShatraScoreBreakdown;
  }> = [];

  let shatraEvaluatedCount = 0;

  for (let idx = 0; idx < rawEntries.length; idx++) {
    const entry = rawEntries[idx];
    let zone: PhotoZone = entry.manualZone || "exterior";
    let confidence = 0.85;
    let reason = "";
    let shotTag: PhotoShotTag = zone === "exterior" ? "ext_front_hero" : "int_cockpit";
    let featureScores: Partial<Record<PhotoShotTag, number>> = {};
    let isFullExterior = zone === "exterior";
    let shatraScore: ShatraScoreBreakdown | undefined;
    let embFull: number[] | null = null;

    if (embedder && textEmbMap) {
      try {
        const rawFull = await bufferToClipRawImage(entry.buffer, embedder.RawImage);
        const outFull = await embedder.visionModel(await embedder.processor(rawFull));
        embFull = normalizeUnitVector(outFull.image_embeds.data as Float32Array);

        const binPreds = scoreClipZeroShotFromEmbedding(
          embFull,
          [CLIP_BINARY_EXT, CLIP_BINARY_INT],
          textEmbMap,
        );
        const finePreds = scoreClipZeroShotFromEmbedding(
          embFull,
          CLIP_ALL_ZONE_LABELS,
          textEmbMap,
        );

        const binaryExtScore = binPreds.find((p) => p.label === CLIP_BINARY_EXT)?.score ?? 0.5;

        let extFullScore = 0;
        let extDetailScore = 0;

        for (const p of finePreds) {
          if (CLIP_EXT_FULL_LABELS.includes(p.label)) extFullScore += p.score;
          else if (CLIP_EXT_DETAIL_LABELS.includes(p.label)) extDetailScore += p.score;
        }

        const fineExtScore = extFullScore + extDetailScore;
        const ensembleExtScore = binaryExtScore * 0.55 + fineExtScore * 0.45;
        const ensembleIntScore = 1 - ensembleExtScore;

        if (!entry.manualZone) {
          zone = ensembleExtScore >= 0.5 ? "exterior" : "interior";
        }
        confidence = entry.manualZone
          ? 0.99
          : Number(Math.max(ensembleExtScore, ensembleIntScore).toFixed(2));

        // Stage 2: Fine-grained 16-tag automotive feature identification within the verified zone (0.05ms cosine dot!)
        const featureDefs = zone === "exterior" ? CLIP_EXT_FEATURE_DEFS : CLIP_INT_FEATURE_DEFS;
        const featurePreds = scoreClipZeroShotFromEmbedding(
          embFull,
          featureDefs.map((d) => d.label),
          textEmbMap,
        );
        const featByLabel = new Map(featureDefs.map((d) => [d.label, d]));
        for (const fp of featurePreds) {
          const def = featByLabel.get(fp.label);
          if (!def) continue;
          const prev = featureScores[def.shotTag] ?? 0;
          featureScores[def.shotTag] = Math.max(prev, Number(fp.score.toFixed(3)));
        }

        const bestFeatPred = featurePreds[0];
        const bestFeatDef = bestFeatPred ? featByLabel.get(bestFeatPred.label) : undefined;
        const bestFeatScore = bestFeatPred?.score ?? 0;
        const matchingZonePred = finePreds.find((p) => {
          const def = PROMPT_DEF_BY_LABEL.get(p.label);
          return def?.zone === zone;
        });
        const bestDef = matchingZonePred ? PROMPT_DEF_BY_LABEL.get(matchingZonePred.label) : undefined;

        shotTag =
          bestFeatDef?.shotTag ||
          bestDef?.shotTag ||
          (zone === "exterior" ? (extDetailScore > extFullScore ? "ext_detail" : "ext_front_34") : "int_cockpit");

        // Never let a close-up feature tag (especially ext_mirror on glossy cars) hijack a full-car exterior shot.
        const isCoverExteriorHero =
          zone === "exterior" &&
          entry.index === 0 &&
          !detectNonExteriorFromClipEmbedding(embFull, textEmbMap);
        const mirrorFalsePositive =
          shotTag === "ext_mirror" && (bestFeatScore < 0.68 || extDetailScore <= extFullScore);
        const closeUpHijack =
          zone === "exterior" &&
          DETAIL_CLOSEUP_SHOT_TAGS.has(shotTag) &&
          (isCoverExteriorHero ||
            mirrorFalsePositive ||
            (extFullScore >= extDetailScore && bestFeatScore < 0.62) ||
            (bestDef?.isFullExterior && extFullScore >= extDetailScore));

        if (closeUpHijack) {
          const bestFullExtFeat = featurePreds
            .map((fp) => featByLabel.get(fp.label))
            .find((d) => d && FULL_EXTERIOR_SHOT_TAGS.has(d.shotTag));
          shotTag =
            bestFullExtFeat?.shotTag ||
            (isCoverExteriorHero
              ? "ext_front_34"
              : bestDef?.isFullExterior
                ? bestDef.shotTag
                : "ext_front_34");
        }

        isFullExterior =
          isCoverExteriorHero ||
          (zone === "exterior" &&
            (FULL_EXTERIOR_SHOT_TAGS.has(shotTag) ||
              (!DETAIL_CLOSEUP_SHOT_TAGS.has(shotTag) || extFullScore >= extDetailScore)) &&
            binaryExtScore >= 0.6 &&
            extDetailScore < 0.58);

        reason =
          (closeUpHijack ? `CLIP Vision: ${PHOTO_SHOT_LABELS_BG[shotTag]}` : bestFeatDef?.reasonBg) ||
          bestDef?.reasonBg ||
          (zone === "exterior" ? "CLIP Vision: Екстериор" : "CLIP Vision: Интериор");
      } catch {
        const fb = fallbackPixelZoneScore(entry.metrics, idx, total);
        if (!entry.manualZone) zone = fb.zone;
        confidence = fb.confidence;
        reason = fb.reason;
        isFullExterior = zone === "exterior" && fb.isFullExterior;
        shotTag = zone === "exterior" ? (isFullExterior ? "ext_front_34" : "ext_detail") : "int_cockpit";
      }
    } else {
      const fb = fallbackPixelZoneScore(entry.metrics, idx, total);
      if (!entry.manualZone) zone = fb.zone;
      confidence = fb.confidence;
      reason = fb.reason;
      isFullExterior = zone === "exterior" && fb.isFullExterior;
      shotTag = zone === "exterior" ? (isFullExterior ? "ext_front_34" : "ext_detail") : "int_cockpit";
    }

    // Evaluate v3 CLIP Vision "БЕЗ ШАТРА" linear probe on up to 5 exterior shots (reusing embFull!).
    // Do NOT gate exclusively on `isFullExterior` because shiny dark SUVs (e.g. Mercedes ML 250)
    // can trigger detail subtags like `ext_mirror` on full-body hero shots #0-#4; the v3 probe
    // already rejects non-exterior / close-up shots via `nonExteriorHint`.
    if (
      zone === "exterior" &&
      (isFullExterior || entry.index < 6) &&
      !entry.excluded &&
      shatraEvaluatedCount < 5
    ) {
      shatraEvaluatedCount++;
      try {
        if (embedder && embFull) {
          const rawTop = await bufferToClipRawImage(
            entry.buffer,
            embedder.RawImage,
            SHATRA_VISION_PROTOTYPES.topCropRatio,
          );
          const outTop = await embedder.visionModel(await embedder.processor(rawTop));
          const embTop = normalizeUnitVector(outTop.image_embeds.data as Float32Array);
          const nonExteriorHint = detectNonExteriorFromClipEmbedding(embFull, textEmbMap);
          shatraScore = scoreNoTentCanopyFromEmbeddings(embFull, embTop, nonExteriorHint);
        } else {
          shatraScore = await classifyNoTentCanopyBuffer(entry.buffer, {
            allowGeminiTieBreaker: false,
          });
        }
      } catch {
        shatraScore = undefined;
      }
    }

    let envInfo: {
      environment: OutdoorEnvironment;
      outdoorScore: number;
      reason: string;
    };
    if (shatraScore && !shatraScore.isNonExterior) {
      envInfo = {
        environment: shatraScore.isNoTent ? "outdoor_daylight" : "indoor_showroom",
        outdoorScore: Number(shatraScore.confidence.toFixed(2)),
        reason: shatraScore.reasonBg,
      };
    } else if (zone === "exterior") {
      envInfo = scorePhotoOutdoorDaylight(entry.metrics);
    } else {
      envInfo = {
        environment: "unknown",
        outdoorScore: 0.5,
        reason: "интериорна снимка",
      };
    }

    classifiedItems.push({
      isFullExterior,
      buffer: entry.buffer,
      shatraScore,
      photo: {
        id:
          entry.id ||
          `photo_${idx + 1}_${crypto.createHash("md5").update(entry.url).digest("hex").slice(0, 8)}`,
        url: entry.url,
        localCachePath: entry.localPath,
        index: entry.index,
        zone,
        zoneConfidence: confidence,
        zoneReason: reason,
        shotTag,
        shotLabelBg: PHOTO_SHOT_LABELS_BG[shotTag],
        exactBadgeBg: formatShortZoneBadge(zone, shotTag),
        ...(Object.keys(featureScores).length > 0 ? { featureScores } : {}),
        environment: envInfo.environment,
        outdoorScore: envInfo.outdoorScore,
        environmentReason: envInfo.reason,
        width: entry.metrics.width,
        height: entry.metrics.height,
        ...(entry.excluded ? { excluded: true } : {}),
        ...(entry.manualZone ? { manualOverride: true } : {}),
      },
    });
  }

  // Stage 3: High-precision Gemini Flash Vision multi-photo verification (replaces coarse CLIP guesses with ~99% exact Bulgarian HUD labels)
  const geminiKey = String(options?.geminiApiKey || process.env.GEMINI_API_KEY || "").trim();
  if (options?.useGeminiExactShotTags !== false && geminiKey && !geminiKey.includes("••••")) {
    try {
      const exactMap = await classifyCarPhotosExactWithGeminiVision(
        classifiedItems.map((item) => ({ id: item.photo.id, buffer: item.buffer })),
        geminiKey,
      );
      for (const item of classifiedItems) {
        const hit = exactMap.get(item.photo.id);
        if (!hit) continue;
        if (!item.photo.manualOverride) {
          item.photo.zone = hit.zone;
          item.photo.zoneConfidence = 0.97;
        }
        const effectiveZone = item.photo.zone;
        const tagMatchesZone =
          (effectiveZone === "exterior" && hit.shotTag.startsWith("ext_")) ||
          (effectiveZone === "interior" && hit.shotTag.startsWith("int_"));
        if (tagMatchesZone) {
          item.photo.shotTag = hit.shotTag;
          item.photo.shotLabelBg = PHOTO_SHOT_LABELS_BG[hit.shotTag];
          item.photo.exactBadgeBg = formatShortZoneBadge(
            effectiveZone,
            hit.shotTag,
            hit.exactBadgeBg,
          );
          if (hit.visualDescriptionBg) {
            item.photo.visualDescriptionBg = hit.visualDescriptionBg;
          }
          if (hit.secondaryShotTags?.length) {
            item.photo.secondaryShotTags = hit.secondaryShotTags;
          }
          if (hit.visibleFeaturesBg?.length) {
            item.photo.visibleFeaturesBg = hit.visibleFeaturesBg;
          }
          item.photo.zoneReason = hit.visualDescriptionBg
            ? `Gemini Vision: ${hit.visualDescriptionBg}`
            : `Gemini Vision: ${item.photo.exactBadgeBg}`;
          item.photo.visionVerified = true;
          item.isFullExterior =
            effectiveZone === "exterior" && FULL_EXTERIOR_SHOT_TAGS.has(hit.shotTag);
        }
      }
    } catch {
      // Graceful fallback to upgraded CLIP labels
    }
  }

  // Sort exterior photos in walkaround order (Front -> Profile -> Rear -> Detail)
  // and interior photos in cabin tour order (Cockpit -> Screen/Console -> Front Seats -> Rear Seats -> Detail)
  const sortGroup = <T extends { photo: ClassifiedPhoto }>(items: T[], preferOutdoorFirst = false) =>
    items.sort((a, b) => {
      if (preferOutdoorFirst && a.photo.environment !== b.photo.environment) {
        if (a.photo.environment === "outdoor_daylight") return -1;
        if (b.photo.environment === "outdoor_daylight") return 1;
      }
      const sa = a.photo.shotTag ? SHOT_TAG_SORT_ORDER[a.photo.shotTag] : 99;
      const sb = b.photo.shotTag ? SHOT_TAG_SORT_ORDER[b.photo.shotTag] : 99;
      if (sa !== sb) return sa - sb;
      return a.photo.index - b.photo.index;
    });

  const fullExteriorItems = sortGroup(
    classifiedItems.filter((x) => x.photo.zone === "exterior" && x.isFullExterior),
  );
  const detailExteriorItems = sortGroup(
    classifiedItems.filter((x) => x.photo.zone === "exterior" && !x.isFullExterior),
  );
  const interiorItems = sortGroup(classifiedItems.filter((x) => x.photo.zone === "interior"));

  // Aggregate multi-photo "БЕЗ ШАТРА" decision across evaluated exterior photos (front/early exterior shots prioritized).
  // Uses top-2 exterior margins so genuine Varna glass-building cars whose rear shots face trees/walls
  // (or listings updated from СЪС шатра -> БЕЗ шатра with newly added outdoor photos) are never falsely killed,
  // while covered Sofia shatra cars stay cleanly rejected across all angles.
  const evaluatedExteriorItems = [...fullExteriorItems, ...detailExteriorItems]
    .filter((x) => x.shatraScore && !x.shatraScore.isNonExterior)
    .sort((a, b) => a.photo.index - b.photo.index)
    .slice(0, 5);

  let isOutdoorDaylight = false;
  let finalConfidence = 0.5;
  let topReason = "";

  if (evaluatedExteriorItems.length > 0) {
    const sortedByMarginDesc = [...evaluatedExteriorItems].sort(
      (a, b) => b.shatraScore!.margin - a.shatraScore!.margin,
    );
    const noTentVotes = evaluatedExteriorItems.filter((x) => x.shatraScore!.isNoTent).length;
    const indexZeroItem = evaluatedExteriorItems.find((x) => x.photo.index === 0);
    // If >=2 exterior photos are БЕЗ шатра while photo #0 is an older tent shot, inspect the best БЕЗ шатра exterior photo!
    const heroItem =
      (noTentVotes >= 2 && indexZeroItem && !indexZeroItem.shatraScore!.isNoTent
        ? sortedByMarginDesc[0]
        : indexZeroItem) ||
      evaluatedExteriorItems.find((x) => x.photo.shotTag === "ext_front_hero") ||
      sortedByMarginDesc[0] ||
      evaluatedExteriorItems[0];
    const top2Items = sortedByMarginDesc.slice(0, Math.min(2, sortedByMarginDesc.length));
    const top2AvgMargin =
      top2Items.reduce((sum, x) => sum + x.shatraScore!.margin, 0) / top2Items.length;
    const avgMargin =
      evaluatedExteriorItems.reduce((sum, x) => sum + x.shatraScore!.margin, 0) /
      evaluatedExteriorItems.length;
    const maxMargin = sortedByMarginDesc[0].shatraScore!.margin;
    const top2AvgConf =
      top2Items.reduce((sum, x) => sum + x.shatraScore!.confidence, 0) / top2Items.length;
    const avgConf =
      evaluatedExteriorItems.reduce((sum, x) => sum + x.shatraScore!.confidence, 0) /
      evaluatedExteriorItems.length;
    const strongUnderTentVotes = evaluatedExteriorItems.filter(
      (x) => x.shatraScore!.margin <= -0.06,
    ).length;

    isOutdoorDaylight =
      (top2AvgMargin >= SHATRA_VISION_PROTOTYPES.acceptMarginThreshold &&
        noTentVotes >= Math.ceil(evaluatedExteriorItems.length * 0.5)) ||
      (noTentVotes >= 2 && top2AvgMargin >= 0.04) ||
      (avgMargin >= SHATRA_VISION_PROTOTYPES.acceptMarginThreshold && noTentVotes >= 1) ||
      (maxMargin >= 0.08 && strongUnderTentVotes === 0);

    finalConfidence = isOutdoorDaylight
      ? Math.max(avgConf, top2AvgConf * 0.96)
      : Math.min(avgConf, top2AvgConf);

    const aggregateBorderline =
      (top2AvgMargin >= -0.08 && top2AvgMargin <= 0.05) ||
      (noTentVotes > 0 && strongUnderTentVotes > 0);

    if (
      aggregateBorderline &&
      options?.allowGeminiTieBreaker !== false &&
      options?.geminiApiKey?.trim()
    ) {
      const geminiVerdict = await askGeminiNoTentTieBreaker(heroItem.buffer, options.geminiApiKey);
      if (geminiVerdict) {
        isOutdoorDaylight = geminiVerdict.isNoTent;
        finalConfidence = isOutdoorDaylight
          ? Math.max(top2AvgConf, 0.9)
          : Math.min(avgConf, 0.12);
        topReason = geminiVerdict.reasonBg;
      }
    }

    if (!topReason) {
      topReason =
        sortedByMarginDesc.find((x) => x.shatraScore!.isNoTent === isOutdoorDaylight)
          ?.shatraScore?.reasonBg || sortedByMarginDesc[0].shatraScore!.reasonBg;
    }
  } else {
    const tempPhotos = [
      ...fullExteriorItems.map((x) => x.photo),
      ...detailExteriorItems.map((x) => x.photo),
    ];
    const primaryExteriors = (
      fullExteriorItems.length > 0
        ? fullExteriorItems.map((x) => x.photo)
        : tempPhotos.filter((p) => p.zone === "exterior")
    ).slice(0, 5);
    finalConfidence =
      primaryExteriors.reduce((sum, p) => sum + p.outdoorScore, 0) /
      Math.max(1, primaryExteriors.length);
    const outdoorCount = primaryExteriors.filter(
      (p) => p.environment === "outdoor_daylight",
    ).length;
    isOutdoorDaylight =
      finalConfidence >= 0.58 && outdoorCount >= Math.ceil(primaryExteriors.length * 0.6);
    topReason =
      primaryExteriors.find((p) =>
        isOutdoorDaylight
          ? p.environment === "outdoor_daylight"
          : p.environment === "indoor_showroom",
      )?.environmentReason || "";
  }

  // If accepted as БЕЗ ШАТРА, promote clean outdoor_daylight exterior shots ahead of any leftover indoor/tent shots
  if (isOutdoorDaylight) {
    sortGroup(fullExteriorItems, true);
    sortGroup(detailExteriorItems, true);
  }

  const photos = [
    ...fullExteriorItems.map((x) => x.photo),
    ...detailExteriorItems.map((x) => x.photo),
    ...interiorItems.map((x) => x.photo),
  ];

  if (!photos.some((p) => p.zone === "exterior") && photos.length > 0) {
    photos[0].zone = "exterior";
    photos[0].shotTag = "ext_front_hero";
    photos[0].shotLabelBg = PHOTO_SHOT_LABELS_BG.ext_front_hero;
    photos[0].exactBadgeBg = formatShortZoneBadge("exterior", "ext_front_hero");
  }

  const outdoorSummary = isOutdoorDaylight
    ? `Снимана БЕЗ шатра (${Math.round(finalConfidence * 100)}% увереност${topReason ? ` — ${topReason}` : ""})`
    : `Под шатра / Закрито (${Math.round((1 - finalConfidence) * 100)}% увереност${topReason ? ` — ${topReason}` : ""})`;

  return {
    photos,
    isOutdoorDaylight,
    outdoorConfidence: Number(finalConfidence.toFixed(2)),
    outdoorSummary,
  };
}

/**
 * Classifies all photos of a car listing into Exterior vs Interior + 16 fine-grained automotive shot angles
 * using our 2-Stage Neural CLIP Vision Ensemble (`Xenova/clip-vit-base-patch32`) + calibrated БЕЗ ШАТРА check.
 */
export async function classifyCarGalleryPhotos(
  photoUrls: string[],
  options?: {
    referer?: string;
    maxPhotos?: number;
    geminiApiKey?: string;
    allowGeminiTieBreaker?: boolean;
    useGeminiExactShotTags?: boolean;
  },
): Promise<{
  photos: ClassifiedPhoto[];
  isOutdoorDaylight: boolean;
  outdoorConfidence: number;
  outdoorSummary: string;
}> {
  const urls = photoUrls.slice(0, options?.maxPhotos || 16);
  const rawEntries: Array<{
    url: string;
    localPath: string;
    buffer: Buffer;
    index: number;
    metrics: RawPhotoAnalysisMetrics;
  }> = [];

  const batchSize = 6;
  for (let i = 0; i < urls.length; i += batchSize) {
    const slice = urls.slice(i, i + batchSize);
    const settled = await Promise.all(
      slice.map(async (url, offset) => {
        const idx = i + offset;
        try {
          const { localPath, buffer } = await fetchAndCachePhoto(url, options?.referer);
          const metrics = await extractPhotoMetrics(buffer);
          return { url, localPath, buffer, index: idx, metrics };
        } catch {
          return null;
        }
      }),
    );
    for (const item of settled) {
      if (item) rawEntries.push(item);
    }
  }

  return analyzePreparedEntries(rawEntries, {
    geminiApiKey: options?.geminiApiKey,
    allowGeminiTieBreaker: options?.allowGeminiTieBreaker,
    useGeminiExactShotTags: options?.useGeminiExactShotTags,
  });
}

/**
 * Re-runs fine-grained CLIP semantic shotTag + Gemini Vision exact labeling + БЕЗ ШАТРА analysis on already-cached photos without re-downloading.
 */
export async function reclassifyCachedCarGalleryPhotos(
  existingPhotos: ClassifiedPhoto[],
  options?: {
    geminiApiKey?: string;
    allowGeminiTieBreaker?: boolean;
    useGeminiExactShotTags?: boolean;
  },
): Promise<{
  photos: ClassifiedPhoto[];
  isOutdoorDaylight: boolean;
  outdoorConfidence: number;
  outdoorSummary: string;
}> {
  const sortedByOriginalIndex = [...existingPhotos].sort((a, b) => a.index - b.index);
  const rawEntries: Array<{
    id?: string;
    url: string;
    localPath: string;
    buffer: Buffer;
    index: number;
    metrics: RawPhotoAnalysisMetrics;
    manualZone?: PhotoZone;
    excluded?: boolean;
  }> = [];

  for (let i = 0; i < sortedByOriginalIndex.length; i++) {
    const p = sortedByOriginalIndex[i];
    try {
      let localPath = p.localCachePath || "";
      let buffer: Buffer | null = null;
      if (localPath) {
        const resolvedBase = path.resolve(PHOTO_CACHE_DIR);
        const resolvedLocal = path.resolve(localPath);
        const rel = path.relative(resolvedBase, resolvedLocal);
        if (rel && !rel.startsWith("..") && !path.isAbsolute(rel)) {
          buffer = await fs.readFile(resolvedLocal).catch(() => null);
        } else {
          localPath = "";
        }
      }
      if (!buffer) {
        const fetched = await fetchAndCachePhoto(p.url);
        localPath = fetched.localPath;
        buffer = fetched.buffer;
      }
      const metrics = await extractPhotoMetrics(buffer);
      rawEntries.push({
        id: p.id,
        url: p.url,
        localPath,
        buffer,
        index: typeof p.index === "number" ? p.index : i,
        metrics,
        manualZone: p.manualOverride ? p.zone : undefined,
        excluded: p.excluded,
      });
    } catch {
      // Skip unreadable photos only if unreachable
    }
  }

  return analyzePreparedEntries(rawEntries, options);
}
