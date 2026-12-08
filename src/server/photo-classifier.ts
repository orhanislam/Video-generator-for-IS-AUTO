import fs from "fs/promises";
import path from "path";
import crypto from "crypto";
import sharp from "sharp";
import type { ClassifiedPhoto, OutdoorEnvironment, PhotoZone } from "../shared/types.js";
import { PHOTO_CACHE_DIR, ensureDataDirs } from "./storage.js";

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

const CLIP_EXT_FULL_LABELS = [
  "exterior photo of a whole car, sedan, coupe, SUV, or pickup truck parked outside",
  "front, side, or rear exterior view of a car with license plate outside a building",
];
const CLIP_EXT_DETAIL_LABELS = [
  "close-up exterior photo of a car wheel, tire, alloy rim, headlight, or side mirror",
  "exterior view of an open pickup truck cargo bed or car trunk from outside",
];
const CLIP_INT_LABELS = [
  "interior view inside a car cabin showing steering wheel, dashboard, and gauges",
  "interior photo of car front seats or rear passenger seats upholstery inside cabin",
  "close-up interior photo of car infotainment screen, backup camera display, or gear shifter",
  "close-up interior photo of car door panel buttons, speaker grille, sunroof, or trunk switch",
];
const CLIP_ALL_ZONE_LABELS = [
  ...CLIP_EXT_FULL_LABELS,
  ...CLIP_EXT_DETAIL_LABELS,
  ...CLIP_INT_LABELS,
];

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

const BULGARIAN_CLIP_REASON_MAP: Record<string, string> = {
  [CLIP_EXT_FULL_LABELS[0]]: "CLIP Vision: цял външен изглед на автомобила",
  [CLIP_EXT_FULL_LABELS[1]]: "CLIP Vision: външен изглед (отпред / профил / отзад)",
  [CLIP_EXT_DETAIL_LABELS[0]]: "CLIP Vision: външен детайл (джанта / фар / огледало)",
  [CLIP_EXT_DETAIL_LABELS[1]]: "CLIP Vision: външна каросерия / багажник отвън",
  [CLIP_INT_LABELS[0]]: "CLIP Vision: интериор — волан, табло и уреди",
  [CLIP_INT_LABELS[1]]: "CLIP Vision: интериор — предни / задни седалки и салон",
  [CLIP_INT_LABELS[2]]: "CLIP Vision: интериор — мултимедия, камера и скоростен лост",
  [CLIP_INT_LABELS[3]]: "CLIP Vision: интериор — бутони на врата, озвучаване и детайли",
};

/**
 * Classifies all photos of a car listing into Exterior vs Interior using a 2-Stage Neural CLIP Vision
 * Ensemble (`Xenova/clip-vit-base-patch32`: Binary Outside-vs-Inside + 8-Class Automotive Anatomy)
 * + Outdoor Daylight verification. Orders full-car exterior angles ahead of close-up wheel/mirror details.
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
    let zone: PhotoZone = "exterior";
    let confidence = 0.85;
    let reason = "";
    let isFullExterior = false;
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
        let intFineScore = 0;

        for (const p of finePreds) {
          if (CLIP_EXT_FULL_LABELS.includes(p.label)) extFullScore += p.score;
          else if (CLIP_EXT_DETAIL_LABELS.includes(p.label)) extDetailScore += p.score;
          else intFineScore += p.score;
        }

        const fineExtScore = extFullScore + extDetailScore;
        const ensembleExtScore = binaryExtScore * 0.55 + fineExtScore * 0.45;
        const ensembleIntScore = 1 - ensembleExtScore;

        zone = ensembleExtScore >= 0.5 ? "exterior" : "interior";
        confidence = Number(Math.max(ensembleExtScore, ensembleIntScore).toFixed(2));
        isFullExterior =
          zone === "exterior" && (binaryExtScore >= 0.72 && extDetailScore < 0.55);

        const matchingZonePred = finePreds.find((p) =>
          zone === "exterior"
            ? CLIP_EXT_FULL_LABELS.includes(p.label) || CLIP_EXT_DETAIL_LABELS.includes(p.label)
            : CLIP_INT_LABELS.includes(p.label),
        );
        reason =
          (matchingZonePred && BULGARIAN_CLIP_REASON_MAP[matchingZonePred.label]) ||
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
        zone = fb.zone;
        confidence = fb.confidence;
        reason = fb.reason;
        isFullExterior = fb.isFullExterior;
      }
    } else {
      const fb = fallbackPixelZoneScore(entry.metrics, idx, total);
      zone = fb.zone;
      confidence = fb.confidence;
      reason = fb.reason;
      isFullExterior = fb.isFullExterior;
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
        id: `photo_${idx + 1}_${crypto.createHash("md5").update(entry.url).digest("hex").slice(0, 8)}`,
        url: entry.url,
        localCachePath: entry.localPath,
        index: idx,
        zone,
        zoneConfidence: confidence,
        zoneReason: reason,
        environment: envInfo.environment,
        outdoorScore: envInfo.outdoorScore,
        environmentReason: envInfo.reason,
        width: entry.metrics.width,
        height: entry.metrics.height,
      },
    });
  }

  // Sort exterior photos so full-car angles come before close-up wheel/mirror detail shots,
  // preserving natural walkaround order within each group.
  const fullExteriors = classifiedItems
    .filter((x) => x.photo.zone === "exterior" && x.isFullExterior)
    .map((x) => x.photo);
  const detailExteriors = classifiedItems
    .filter((x) => x.photo.zone === "exterior" && !x.isFullExterior)
    .map((x) => x.photo);
  const interiors = classifiedItems
    .filter((x) => x.photo.zone === "interior")
    .map((x) => x.photo);

  const photos = [...fullExteriors, ...detailExteriors, ...interiors];

  if (!photos.some((p) => p.zone === "exterior") && photos.length > 0) {
    photos[0].zone = "exterior";
  }

  const primaryExteriors = (fullExteriors.length > 0 ? fullExteriors : photos.filter((p) => p.zone === "exterior")).slice(0, 5);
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
