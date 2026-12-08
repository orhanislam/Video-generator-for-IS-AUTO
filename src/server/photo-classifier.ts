import fs from "fs/promises";
import path from "path";
import crypto from "crypto";
import sharp from "sharp";
import type { ClassifiedPhoto, OutdoorEnvironment, PhotoShotTag, PhotoZone } from "../shared/types.js";
import {
  CLIP_EXT_FEATURE_DEFS,
  CLIP_INT_FEATURE_DEFS,
  DETAIL_CLOSEUP_SHOT_TAGS,
  PHOTO_SHOT_LABELS_BG,
  SHOT_TAG_SORT_ORDER,
} from "../shared/photo-shot-tags.js";
import { PHOTO_CACHE_DIR, ensureDataDirs } from "./storage.js";

export { PHOTO_SHOT_LABELS_BG };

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
    label: "close-up exterior photo of a car alloy wheel, tire, headlight, or side mirror",
    zone: "exterior",
    shotTag: "ext_detail",
    isFullExterior: false,
    reasonBg: "CLIP Vision: външен детайл (джанта / фар / огледало)",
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
const CLIP_INT_LABELS = CLIP_SHOT_PROMPT_DEFS.filter((d) => d.zone === "interior").map(
  (d) => d.label,
);
const CLIP_ALL_ZONE_LABELS = CLIP_SHOT_PROMPT_DEFS.map((d) => d.label);

const CLIP_OUTDOOR_LABEL =
  "a car parked outdoors in open natural daylight on asphalt in front of a building or trees";
const CLIP_INDOOR_LABEL =
  "a car parked inside a covered garage shed or indoor showroom under a roof ceiling with artificial lights";

let clipClassifierPromise: Promise<any> | null = null;

async function getClipZeroShotClassifier(): Promise<any | null> {
  if (!clipClassifierPromise) {
    clipClassifierPromise = (async () => {
      try {
        const { pipeline } = await import("@huggingface/transformers");
        return await pipeline("zero-shot-image-classification", "Xenova/clip-vit-base-patch32", {
          device: "cpu",
          dtype: "q8",
        });
      } catch (err) {
        console.warn("[photo-classifier] CLIP model unavailable, using pixel fallback:", err);
        return null;
      }
    })();
  }
  return clipClassifierPromise;
}

export async function fetchAndCachePhoto(
  url: string,
  referer = "https://isautovarna.mobile.bg/",
): Promise<{ localPath: string; buffer: Buffer }> {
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
      const res = await fetch(url, {
        headers: {
          "User-Agent":
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
          Accept: "image/avif,image/webp,image/apng,image/*,*/*;q=0.8",
          Referer: referer,
        },
        signal: AbortSignal.timeout(15_000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status} fetching image ${url}`);
      const rawBuf = Buffer.from(await res.arrayBuffer());
      const normalizedJpg = await sharp(rawBuf)
        .rotate()
        .resize({ width: 1920, height: 1920, fit: "inside", withoutEnlargement: true })
        .jpeg({ quality: 92, mozjpeg: true })
        .toBuffer();
      await fs.writeFile(cachedJpg, normalizedJpg);
      return { localPath: cachedJpg, buffer: normalizedJpg };
    } catch (err) {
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
    index: number;
    metrics: RawPhotoAnalysisMetrics;
    manualZone?: PhotoZone;
    excluded?: boolean;
  }>,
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

  const clip = await getClipZeroShotClassifier();

  const classifiedItems: Array<{
    photo: ClassifiedPhoto;
    isFullExterior: boolean;
  }> = [];

  for (let idx = 0; idx < rawEntries.length; idx++) {
    const entry = rawEntries[idx];
    let zone: PhotoZone = entry.manualZone || "exterior";
    let confidence = 0.85;
    let reason = "";
    let shotTag: PhotoShotTag = zone === "exterior" ? "ext_front_hero" : "int_cockpit";
    let featureScores: Partial<Record<PhotoShotTag, number>> = {};
    let isFullExterior = zone === "exterior";
    let clipOutdoorProb: number | undefined;

    if (clip) {
      try {
        const [binPreds, finePreds]: [
          Array<{ label: string; score: number }>,
          Array<{ label: string; score: number }>,
        ] = await Promise.all([
          clip(entry.localPath, [CLIP_BINARY_EXT, CLIP_BINARY_INT]),
          clip(entry.localPath, CLIP_ALL_ZONE_LABELS),
        ]);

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

        // Stage 2: Fine-grained 16-tag automotive feature identification within the verified zone
        const featureDefs = zone === "exterior" ? CLIP_EXT_FEATURE_DEFS : CLIP_INT_FEATURE_DEFS;
        const featurePreds: Array<{ label: string; score: number }> = await clip(
          entry.localPath,
          featureDefs.map((d) => d.label),
        );
        const featByLabel = new Map(featureDefs.map((d) => [d.label, d]));
        for (const fp of featurePreds) {
          const def = featByLabel.get(fp.label);
          if (!def) continue;
          const prev = featureScores[def.shotTag] ?? 0;
          featureScores[def.shotTag] = Math.max(prev, Number(fp.score.toFixed(3)));
        }

        const bestFeatDef = featurePreds[0] ? featByLabel.get(featurePreds[0].label) : undefined;
        const matchingZonePred = finePreds.find((p) => {
          const def = PROMPT_DEF_BY_LABEL.get(p.label);
          return def?.zone === zone;
        });
        const bestDef = matchingZonePred ? PROMPT_DEF_BY_LABEL.get(matchingZonePred.label) : undefined;

        shotTag =
          bestFeatDef?.shotTag ||
          bestDef?.shotTag ||
          (zone === "exterior" ? (extDetailScore > extFullScore ? "ext_detail" : "ext_front_hero") : "int_cockpit");

        // Keep listing cover image #0 as front hero if CLIP saw exterior full body
        if (
          zone === "exterior" &&
          entry.index === 0 &&
          DETAIL_CLOSEUP_SHOT_TAGS.has(shotTag) &&
          extFullScore >= 0.28
        ) {
          shotTag = "ext_front_hero";
        }

        isFullExterior =
          zone === "exterior" &&
          !DETAIL_CLOSEUP_SHOT_TAGS.has(shotTag) &&
          binaryExtScore >= 0.62 &&
          extDetailScore < 0.58;

        reason =
          bestFeatDef?.reasonBg ||
          bestDef?.reasonBg ||
          (zone === "exterior" ? "CLIP Vision: Екстериор" : "CLIP Vision: Интериор");

        // Evaluate CLIP outdoor vs indoor on the first 4 full exterior shots
        if (zone === "exterior" && isFullExterior && idx < 5) {
          const envPreds: Array<{ label: string; score: number }> = await clip(entry.localPath, [
            CLIP_OUTDOOR_LABEL,
            CLIP_INDOOR_LABEL,
          ]);
          const outPred = envPreds.find((x) => x.label === CLIP_OUTDOOR_LABEL);
          if (outPred) clipOutdoorProb = outPred.score;
        }
      } catch {
        const fb = fallbackPixelZoneScore(entry.metrics, idx, total);
        if (!entry.manualZone) zone = fb.zone;
        confidence = fb.confidence;
        reason = fb.reason;
        isFullExterior = zone === "exterior" && fb.isFullExterior;
        shotTag = zone === "exterior" ? (isFullExterior ? "ext_front_hero" : "ext_detail") : "int_cockpit";
      }
    } else {
      const fb = fallbackPixelZoneScore(entry.metrics, idx, total);
      if (!entry.manualZone) zone = fb.zone;
      confidence = fb.confidence;
      reason = fb.reason;
      isFullExterior = zone === "exterior" && fb.isFullExterior;
      shotTag = zone === "exterior" ? (isFullExterior ? "ext_front_hero" : "ext_detail") : "int_cockpit";
    }

    const envInfo =
      zone === "exterior" && isFullExterior
        ? scorePhotoOutdoorDaylight(entry.metrics, clipOutdoorProb)
        : zone === "exterior"
          ? scorePhotoOutdoorDaylight(entry.metrics)
          : {
              environment: "unknown" as OutdoorEnvironment,
              outdoorScore: 0.5,
              reason: "интериорна снимка",
            };

    classifiedItems.push({
      isFullExterior,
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

  // Sort exterior photos in walkaround order (Front -> Profile -> Rear -> Detail)
  // and interior photos in cabin tour order (Cockpit -> Screen/Console -> Front Seats -> Rear Seats -> Detail)
  const sortGroup = (items: ClassifiedPhoto[]) =>
    items.sort((a, b) => {
      const sa = a.shotTag ? SHOT_TAG_SORT_ORDER[a.shotTag] : 99;
      const sb = b.shotTag ? SHOT_TAG_SORT_ORDER[b.shotTag] : 99;
      if (sa !== sb) return sa - sb;
      return a.index - b.index;
    });

  const fullExteriors = sortGroup(
    classifiedItems.filter((x) => x.photo.zone === "exterior" && x.isFullExterior).map((x) => x.photo),
  );
  const detailExteriors = sortGroup(
    classifiedItems.filter((x) => x.photo.zone === "exterior" && !x.isFullExterior).map((x) => x.photo),
  );
  const interiors = sortGroup(
    classifiedItems.filter((x) => x.photo.zone === "interior").map((x) => x.photo),
  );

  const photos = [...fullExteriors, ...detailExteriors, ...interiors];

  if (!photos.some((p) => p.zone === "exterior") && photos.length > 0) {
    photos[0].zone = "exterior";
    photos[0].shotTag = "ext_front_hero";
    photos[0].shotLabelBg = PHOTO_SHOT_LABELS_BG.ext_front_hero;
  }

  const primaryExteriors = (
    fullExteriors.length > 0 ? fullExteriors : photos.filter((p) => p.zone === "exterior")
  ).slice(0, 5);
  const avgOutdoorScore =
    primaryExteriors.reduce((sum, p) => sum + p.outdoorScore, 0) /
    Math.max(1, primaryExteriors.length);
  const outdoorCount = primaryExteriors.filter((p) => p.environment === "outdoor_daylight").length;

  const isOutdoorDaylight =
    avgOutdoorScore >= 0.58 && outdoorCount >= Math.ceil(primaryExteriors.length * 0.6);

  const topReason =
    primaryExteriors.find((p) =>
      isOutdoorDaylight
        ? p.environment === "outdoor_daylight"
        : p.environment === "indoor_showroom",
    )?.environmentReason || "";

  const outdoorSummary = isOutdoorDaylight
    ? `Снимана навън (дневна светлина — ${Math.round(avgOutdoorScore * 100)}% увереност${topReason ? `: ${topReason}` : ""})`
    : `Закрито хале / навес (${Math.round((1 - avgOutdoorScore) * 100)}% закрито${topReason ? `: ${topReason}` : ""})`;

  return {
    photos,
    isOutdoorDaylight,
    outdoorConfidence: Number(avgOutdoorScore.toFixed(2)),
    outdoorSummary,
  };
}

/**
 * Classifies all photos of a car listing into Exterior vs Interior + 9 fine-grained automotive shot angles
 * using our 2-Stage Neural CLIP Vision Ensemble (`Xenova/clip-vit-base-patch32`) + Outdoor Daylight check.
 */
export async function classifyCarGalleryPhotos(
  photoUrls: string[],
  options?: { referer?: string; maxPhotos?: number },
): Promise<{
  photos: ClassifiedPhoto[];
  isOutdoorDaylight: boolean;
  outdoorConfidence: number;
  outdoorSummary: string;
}> {
  const urls = photoUrls.slice(0, options?.maxPhotos || 18);
  const rawEntries: Array<{
    url: string;
    localPath: string;
    index: number;
    metrics: RawPhotoAnalysisMetrics;
  }> = [];

  const batchSize = 4;
  for (let i = 0; i < urls.length; i += batchSize) {
    const slice = urls.slice(i, i + batchSize);
    const settled = await Promise.all(
      slice.map(async (url, offset) => {
        const idx = i + offset;
        try {
          const { localPath, buffer } = await fetchAndCachePhoto(url, options?.referer);
          const metrics = await extractPhotoMetrics(buffer);
          return { url, localPath, index: idx, metrics };
        } catch {
          return null;
        }
      }),
    );
    for (const item of settled) {
      if (item) rawEntries.push(item);
    }
  }

  return analyzePreparedEntries(rawEntries);
}

/**
 * Re-runs fine-grained CLIP semantic shotTag analysis on already-cached photos without re-downloading.
 */
export async function reclassifyCachedCarGalleryPhotos(
  existingPhotos: ClassifiedPhoto[],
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
        buffer = await fs.readFile(localPath).catch(() => null);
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
        index: typeof p.index === "number" ? p.index : i,
        metrics,
        manualZone: p.manualOverride ? p.zone : undefined,
        excluded: p.excluded,
      });
    } catch {
      // Skip unreadable photos only if unreachable
    }
  }

  return analyzePreparedEntries(rawEntries);
}
