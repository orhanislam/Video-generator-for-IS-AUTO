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
      // Normalize any WebP / PIC / PNG / JPEG to clean high-quality RGB JPEG for uniform CV & rendering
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

      // Check bright horizontal license plate zone on exterior car bumpers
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

/**
 * Scores a single photo on Exterior (+1) vs Interior (-1) based on calibrated automotive metrics
 * plus subtle gallery sequence context.
 */
function scorePhotoExteriorVsInterior(
  m: RawPhotoAnalysisMetrics,
  index: number,
  totalPhotos: number,
): { zone: PhotoZone; confidence: number; reason: string; rawExteriorScore: number } {
  let extScore = 0;
  const reasons: string[] = [];

  // 1. Bottom ground plane vs cabin seats/console/carpet edge complexity
  if (m.botEdge <= 23.5) {
    extScore += 2.2;
    reasons.push("равна настилка/асфалт долу");
  } else if (m.botEdge >= 27.0) {
    extScore -= 2.8;
    reasons.push("висок детайл на седалки/конзола");
  }

  // 2. Upper sky / daylight glass / trees vs dark interior headliner & dashboard
  if (m.topDarkPct >= 54 && Math.abs(m.topBlueMinusRed) < 5.5) {
    extScore -= 2.4;
    reasons.push("тъмно табло/таван горе");
  } else if (m.topGreenFoliagePct >= 8 || m.topBlueMinusRed >= 9.5 || m.topBlueMinusRed <= -8.5) {
    extScore += 1.9;
    reasons.push("външен фон/небе/зеленина");
  }

  // 3. Close-up dashboard/MMI screen or monochromatic door/trunk trim
  if (m.botLuma < 32 && m.allDarkPct > 48) {
    extScore -= 2.6;
    reasons.push("близък план табло/мултимедия");
  }
  if (m.midSat < 0.135 && m.topGreenFoliagePct < 4.5 && index >= Math.floor(totalPhotos * 0.4)) {
    // Monochromatic plastic/leather trim close-up (inner door panel or power-tailgate button)
    extScore -= 2.9;
    reasons.push("вътрешен панел/врата/детайл");
  }

  // 4. Overall dark cabin leather dominance
  if (m.allDarkPct >= 57) {
    extScore -= 1.4;
    reasons.push("тъмен интериорен салон");
  } else if (m.botLuma >= 110 && m.botSat <= 0.15 && m.botEdge <= 21.5 && m.midSat >= 0.11) {
    extScore += 1.4;
    reasons.push("дневна настилка");
  }

  // 5. Sequence prior (automotive listings place 360° exterior walkaround first, cabin & details second)
  const frac = totalPhotos > 1 ? index / (totalPhotos - 1) : 0;
  if (index === 0) {
    extScore += 2.2;
  } else if (frac <= 0.34) {
    extScore += 0.85;
  } else if (frac >= 0.55) {
    extScore -= 1.1;
  }

  const zone: PhotoZone = extScore >= 0 ? "exterior" : "interior";
  const confidence = Math.min(0.99, Math.max(0.56, 0.55 + Math.abs(extScore) * 0.09));
  return {
    zone,
    confidence: Number(confidence.toFixed(2)),
    reason: reasons.slice(0, 2).join(", ") || (zone === "exterior" ? "външен силует" : "интериор"),
    rawExteriorScore: extScore,
  };
}

/**
 * Evaluates whether an EXTERIOR photo was shot Outdoors in Daylight (e.g. IS AUTO Varna Business Park lot)
 * vs Inside a Covered Shed / Indoor Showroom (dark shaded floor, roof rafters, blown-out hall windows / yellow LEDs).
 */
function scorePhotoOutdoorDaylight(m: RawPhotoAnalysisMetrics): {
  environment: OutdoorEnvironment;
  outdoorScore: number;
  reason: string;
} {
  let score = 0.52;
  const reasons: string[] = [];

  // 1. Blown-out indoor showroom/shed window cutouts & artificial roof LEDs
  if (m.topBrightGlarePct >= 9.0) {
    score -= 0.34;
    reasons.push("преекспонирани прозорци/осветление на закрито хале");
  } else if (m.topBrightGlarePct <= 4.0) {
    score += 0.12;
  }

  if (m.topYellowLedPct >= 3.5) {
    score -= 0.22;
    reasons.push("изкуствено LED осветление на таван");
  }

  // 2. Shaded dark floor inside covered shed vs bright open-sky daylight asphalt
  if (m.botLuma < 62) {
    score -= 0.32;
    reasons.push("тъмна настилка под навес/хале");
  } else if (m.botLuma >= 105 && m.botSat <= 0.16) {
    score += 0.22;
    reasons.push("светъл открит асфалт на дневна светлина");
  }

  // 3. Natural daylight sky / foliage / blue glass reflection
  if (m.topBlueMinusRed >= 9.5 && m.topBrightGlarePct < 6.0) {
    score += 0.18;
    reasons.push("естествен дневен спектър");
  } else if (m.topGreenFoliagePct >= 7.0) {
    score += 0.22;
    reasons.push("открита зеленина и дървета");
  }

  // 4. Crisp daylight reflectance on white IS AUTO license plate (under dark shed roof, white plate stays < 200 luma)
  if (m.plateWhitePx >= 10 && m.topBrightGlarePct < 7.0) {
    score += 0.12;
    reasons.push("ярка дневна осветеност");
  } else if (m.plateWhitePx === 0 && m.botLuma < 90) {
    score -= 0.14;
  }

  const clamped = Math.max(0.04, Math.min(0.98, score));
  const environment: OutdoorEnvironment =
    clamped >= 0.58 ? "outdoor_daylight" : "indoor_showroom";

  return {
    environment,
    outdoorScore: Number(clamped.toFixed(2)),
    reason:
      reasons.slice(0, 2).join("; ") ||
      (environment === "outdoor_daylight"
        ? "открита дневна снимка"
        : "закрито помещение / навес"),
  };
}

/**
 * Classifies all photos of a car listing into Exterior vs Interior AND determines
 * whether the car itself was photographed Outdoors in Daylight ("outdoor дневни снимки").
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

  // Fetch & analyze in polite batches of 4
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

  const initialScores = rawEntries.map((entry, idx) =>
    scorePhotoExteriorVsInterior(entry.metrics, idx, total),
  );

  // Gallery continuity smoothing: avoid isolated single-frame misclassification inside contiguous walkaround
  const smoothedZones: PhotoZone[] = initialScores.map((s) => s.zone);
  for (let i = 1; i < smoothedZones.length - 1; i++) {
    const prev = smoothedZones[i - 1];
    const next = smoothedZones[i + 1];
    if (prev === next && smoothedZones[i] !== prev && Math.abs(initialScores[i].rawExteriorScore) < 2.1) {
      smoothedZones[i] = prev;
    }
  }

  const photos: ClassifiedPhoto[] = rawEntries.map((entry, idx) => {
    const zInfo = initialScores[idx];
    const finalZone = smoothedZones[idx];
    const envInfo =
      finalZone === "exterior"
        ? scorePhotoOutdoorDaylight(entry.metrics)
        : {
            environment: "unknown" as OutdoorEnvironment,
            outdoorScore: 0.5,
            reason: "интериорна снимка",
          };

    return {
      id: `photo_${idx + 1}_${crypto.createHash("md5").update(entry.url).digest("hex").slice(0, 8)}`,
      url: entry.url,
      localCachePath: entry.localPath,
      index: idx,
      zone: finalZone,
      zoneConfidence: zInfo.confidence,
      zoneReason: zInfo.reason,
      environment: envInfo.environment,
      outdoorScore: envInfo.outdoorScore,
      environmentReason: envInfo.reason,
      width: entry.metrics.width,
      height: entry.metrics.height,
    };
  });

  // Ensure at least 1 exterior photo exists if gallery isn't empty (photo 0 is almost always hero exterior)
  if (!photos.some((p) => p.zone === "exterior") && photos.length > 0) {
    photos[0].zone = "exterior";
    const env0 = scorePhotoOutdoorDaylight(rawEntries[0].metrics);
    photos[0].environment = env0.environment;
    photos[0].outdoorScore = env0.outdoorScore;
    photos[0].environmentReason = env0.reason;
  }

  // Evaluate car-level Outdoor Daylight decision from its primary exterior photos (first 5 exterior shots)
  const exteriorPhotos = photos.filter((p) => p.zone === "exterior").slice(0, 5);
  const avgOutdoorScore =
    exteriorPhotos.reduce((sum, p) => sum + p.outdoorScore, 0) /
    Math.max(1, exteriorPhotos.length);
  const outdoorCount = exteriorPhotos.filter((p) => p.environment === "outdoor_daylight").length;

  const isOutdoorDaylight =
    avgOutdoorScore >= 0.59 && outdoorCount >= Math.ceil(exteriorPhotos.length * 0.6);

  const topReason =
    exteriorPhotos.find((p) =>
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
