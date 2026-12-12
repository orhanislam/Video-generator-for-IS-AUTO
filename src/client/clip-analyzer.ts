/**
 * IS AUTO Varna — Client-Side Video Clip Analyzer, Speech Detector & Car Listing Auto-Matcher
 *
 * Analyzes every uploaded clip locally in the browser:
 * - Optical luminance, contrast, dynamic range, white-balance warmth cast, sharpness & subject center
 * - Decodes original clip audio track & runs real Voice Activity Detection (VAD)
 * - Generates high-res hero frame canvas for live WebGL Before/After Color Grading preview
 * - Matches uploaded clips automatically against ALL 155+ IS AUTO Varna car listings
 *   (instant filename/token matching + optional Gemini Vision multi-clip visual identification!)
 */

import {
  computePerClipAutoMatch,
  detectSpeechIntervalsFromSamples,
  matchCarListingsFromHints,
  type CarListingMatch,
  type ClipOpticalSummary,
} from "../shared/clip-director-engine";
import { resolveLatestGeminiModels } from "../shared/gemini-model-resolver";
import type { ClientCarListing } from "./api";
import { decodeMediaAudioFromFile } from "./audio-fx-engine";

export interface LoadedDirectorClip extends ClipOpticalSummary {
  file: File;
  objectUrl: string;
  videoEl: HTMLVideoElement;
  heroCanvas: HTMLCanvasElement;
  thumbDataUrl: string;
  contactSheetB64: string;
  audioBuffer: AudioBuffer | null;
}

export function loadVideoElementFromFile(
  file: File,
): Promise<{ video: HTMLVideoElement; url: string }> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const video = document.createElement("video");
    video.muted = true;
    video.playsInline = true;
    video.preload = "auto";
    video.crossOrigin = "anonymous";
    video.src = url;

    const timer = window.setTimeout(() => {
      reject(new Error(`Таймаут при зареждане на видео клипа ${file.name}.`));
    }, 20000);

    video.onloadedmetadata = () => {
      window.clearTimeout(timer);
      resolve({ video, url });
    };
    video.onerror = () => {
      window.clearTimeout(timer);
      reject(
        new Error(
          `Браузърът не успя да декодира ${file.name}. Конвертирайте в MP4 (H.264) или опитайте друг клип.`,
        ),
      );
    };
  });
}

export function seekVideoPrecise(video: HTMLVideoElement, targetSec: number): Promise<void> {
  return new Promise((resolve) => {
    const dur = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 1;
    const clamped = Math.max(0, Math.min(targetSec, Math.max(0, dur - 0.04)));
    if (Math.abs(video.currentTime - clamped) < 0.018 && video.readyState >= 2) {
      resolve();
      return;
    }
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      video.removeEventListener("seeked", finish);
      window.clearTimeout(tid);
      requestAnimationFrame(() => resolve());
    };
    const tid = window.setTimeout(finish, 2200);
    video.addEventListener("seeked", finish, { once: true });
    try {
      video.currentTime = clamped;
    } catch {
      finish();
    }
  });
}

function percentile(sorted: number[], p: number): number {
  if (!sorted.length) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.floor((p / 100) * sorted.length)));
  return sorted[idx];
}

function measureFramePixels(img: ImageData) {
  const { width, height, data } = img;
  const total = width * height;
  const lumas = new Float32Array(total);

  let sumL = 0;
  let sumSat = 0;
  let sumWarm = 0;

  for (let i = 0, p = 0; i < data.length; i += 4, p++) {
    const r = data[i];
    const g = data[i + 1];
    const b = data[i + 2];
    const y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    lumas[p] = y;
    sumL += y;
    const mx = r > g ? (r > b ? r : b) : g > b ? g : b;
    const mn = r < g ? (r < b ? r : b) : g < b ? g : b;
    sumSat += mx > 0 ? ((mx - mn) / mx) * 255 : 0;
    sumWarm += r - b;
  }

  const meanL = sumL / Math.max(1, total);
  let varSum = 0;
  const sortedL: number[] = [];
  for (let p = 0; p < total; p++) {
    const diff = lumas[p] - meanL;
    varSum += diff * diff;
    if ((p & 3) === 0) sortedL.push(lumas[p]);
  }
  sortedL.sort((a, b) => a - b);

  // Edge energy for sharpness + horizontal car center estimation
  let sharpSum = 0;
  const colWeights = new Float64Array(width);
  let totalWeight = 0;
  for (let y = 1; y < height - 1; y += 2) {
    const row = y * width;
    for (let x = 1; x < width - 1; x += 2) {
      const gx = Math.abs(lumas[row + x + 1] - lumas[row + x - 1]);
      const gy = Math.abs(lumas[row + x + width] - lumas[row + x - width]);
      const e = gx + gy;
      sharpSum += e;
      if (y >= height * 0.2 && y <= height * 0.85) {
        colWeights[x] += e;
        totalWeight += e;
      }
    }
  }

  let centerX = 0.5;
  let widthRatio = 0.6;
  if (totalWeight > 1) {
    let weightedSum = 0;
    let accum = 0;
    let p15 = 0.2;
    let p85 = 0.8;
    for (let x = 0; x < width; x++) {
      weightedSum += (x / width) * colWeights[x];
      accum += colWeights[x];
      if (accum >= totalWeight * 0.15 && p15 === 0.2) p15 = x / width;
      if (accum >= totalWeight * 0.85 && p85 === 0.8) p85 = x / width;
    }
    centerX = Math.max(0.18, Math.min(0.82, weightedSum / totalWeight));
    widthRatio = Math.max(0.25, Math.min(0.95, p85 - p15));
  }

  return {
    luma: meanL,
    std: Math.sqrt(varSum / Math.max(1, total)),
    p5: percentile(sortedL, 5),
    p95: percentile(sortedL, 95),
    saturation: sumSat / Math.max(1, total),
    warmth: sumWarm / Math.max(1, total),
    sharpness: sharpSum / Math.max(1, (width * height) / 4),
    centerX,
    widthRatio,
  };
}

/**
 * Fully analyzes a single uploaded video clip:
 * 1. Optical metrics + auto exposure/WB match offsets
 * 2. Hero preview canvas + contact sheet for optional Gemini AI car identification
 * 3. Full original audio track decode + human speech Voice Activity Detection (VAD)
 */
export async function analyzeUploadedClip(
  file: File,
  clipIndex: number,
  onStatus?: (msg: string) => void,
): Promise<LoadedDirectorClip> {
  onStatus?.(`Зареждам и анализирам Клип ${clipIndex + 1} (${file.name})...`);
  const [{ video, url }, decodedAudio] = await Promise.all([
    loadVideoElementFromFile(file),
    decodeMediaAudioFromFile(file),
  ]);

  const w = video.videoWidth || 1080;
  const h = video.videoHeight || 1920;
  const duration = Math.max(0.5, Number.isFinite(video.duration) ? video.duration : 4);
  const orientation: "vertical" | "horizontal" | "square" =
    h > w * 1.05 ? "vertical" : w > h * 1.05 ? "horizontal" : "square";

  // Sample 6 evenly distributed frames for fast, accurate optical + contact sheet analysis
  const sampleCount = 6;
  const sw = 180;
  const sh = Math.max(96, Math.round((sw * h) / Math.max(1, w)));
  const workCanvas = document.createElement("canvas");
  workCanvas.width = sw;
  workCanvas.height = sh;
  const wctx = workCanvas.getContext("2d", { willReadFrequently: true })!;

  // Contact sheet (3x2 grid) for optional Gemini Vision listing matcher
  const tileW = 240;
  const tileH = 156;
  const sheet = document.createElement("canvas");
  sheet.width = tileW * 3 + 16;
  sheet.height = tileH * 2 + 12;
  const sctx = sheet.getContext("2d")!;
  sctx.fillStyle = "#0b0d12";
  sctx.fillRect(0, 0, sheet.width, sheet.height);

  // High-resolution hero frame for real-time WebGL Before/After Color Grading preview
  const heroMax = 720;
  const hScale = heroMax / Math.max(w, h);
  const heroCanvas = document.createElement("canvas");
  heroCanvas.width = Math.max(200, Math.round(w * hScale));
  heroCanvas.height = Math.max(200, Math.round(h * hScale));
  const hctx = heroCanvas.getContext("2d")!;

  const lumas: number[] = [];
  const stds: number[] = [];
  const p5s: number[] = [];
  const p95s: number[] = [];
  const sats: number[] = [];
  const warms: number[] = [];
  const sharps: number[] = [];
  const cxs: number[] = [];
  const wrs: number[] = [];

  let bestHeroScore = -1e9;
  const startT = Math.min(0.25, duration * 0.08);
  const endT = Math.max(startT + 0.1, duration - Math.min(0.25, duration * 0.08));

  for (let i = 0; i < sampleCount; i++) {
    const t = startT + ((endT - startT) * i) / Math.max(1, sampleCount - 1);
    await seekVideoPrecise(video, t);
    wctx.drawImage(video, 0, 0, sw, sh);
    const fm = measureFramePixels(wctx.getImageData(0, 0, sw, sh));
    lumas.push(fm.luma);
    stds.push(fm.std);
    p5s.push(fm.p5);
    p95s.push(fm.p95);
    sats.push(fm.saturation);
    warms.push(fm.warmth);
    sharps.push(fm.sharpness);
    cxs.push(fm.centerX);
    wrs.push(fm.widthRatio);

    // Draw into contact sheet
    const r = Math.floor(i / 3);
    const c = i % 3;
    const x0 = 4 + c * (tileW + 4);
    const y0 = 4 + r * (tileH + 4);
    const fit = Math.min(tileW / w, tileH / h);
    const dw = Math.round(w * fit);
    const dh = Math.round(h * fit);
    sctx.drawImage(video, x0 + Math.floor((tileW - dw) / 2), y0 + Math.floor((tileH - dh) / 2), dw, dh);

    const score = fm.sharpness - Math.abs(fm.luma - 128) * 0.45;
    if (score > bestHeroScore) {
      bestHeroScore = score;
      hctx.drawImage(video, 0, 0, heroCanvas.width, heroCanvas.height);
    }
  }

  const avg = (a: number[]) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0);
  const med = (a: number[]) => {
    if (!a.length) return 0;
    const s = [...a].sort((x, y) => x - y);
    return s[Math.floor(s.length / 2)];
  };

  const meanLuma = Math.round(avg(lumas) * 10) / 10;
  const p5Luma = Math.round(avg(p5s) * 10) / 10;
  const p95Luma = Math.round(avg(p95s) * 10) / 10;
  const warmthBias = Math.round(avg(warms) * 10) / 10;
  const subjectCenterX = Math.round(med(cxs) * 1000) / 1000;
  const subjectWidthRatio = Math.round(med(wrs) * 1000) / 1000;

  const autoMatch = computePerClipAutoMatch({
    meanLuma,
    p5Luma,
    p95Luma,
    warmthBias,
  });

  // Run Voice Activity Detection on decoded clip audio
  const vad = decodedAudio
    ? detectSpeechIntervalsFromSamples(decodedAudio.monoSamples, decodedAudio.sampleRate)
    : { hasHumanSpeech: false, speechRatio: 0, peakAudioDb: -90, intervals: [] };

  // Compact card thumbnail
  const thumbCanvas = document.createElement("canvas");
  thumbCanvas.width = 240;
  thumbCanvas.height = 150;
  const tctx = thumbCanvas.getContext("2d")!;
  const tScale = Math.max(240 / heroCanvas.width, 150 / heroCanvas.height);
  const tw = heroCanvas.width * tScale;
  const th = heroCanvas.height * tScale;
  tctx.drawImage(heroCanvas, (240 - tw) / 2, (150 - th) / 2, tw, th);

  const recommendedFraming: "smart_crop" | "blur_bg" =
    orientation === "horizontal" && subjectWidthRatio > 0.56 ? "blur_bg" : "smart_crop";

  return {
    clipIndex,
    clipId: `clip_${clipIndex}_${Date.now()}`,
    filename: file.name,
    file,
    objectUrl: url,
    videoEl: video,
    heroCanvas,
    thumbDataUrl: thumbCanvas.toDataURL("image/jpeg", 0.78),
    contactSheetB64: sheet.toDataURL("image/jpeg", 0.74).split(",")[1] || "",
    audioBuffer: decodedAudio?.buffer || null,
    duration: Math.round(duration * 100) / 100,
    width: w,
    height: h,
    orientation,
    meanLuma,
    stdLuma: Math.round(avg(stds) * 10) / 10,
    p5Luma,
    p95Luma,
    meanSaturation: Math.round(avg(sats) * 10) / 10,
    warmthBias,
    sharpnessScore: Math.round(med(sharps) * 10) / 10,
    subjectCenterX,
    subjectWidthRatio,
    recommendedFraming,
    ...autoMatch,
    hasAudioTrack: Boolean(decodedAudio),
    hasHumanSpeech: vad.hasHumanSpeech,
    speechRatio: vad.speechRatio,
    speechIntervals: vad.intervals,
    peakAudioDb: vad.peakAudioDb,
    audioRole: vad.hasHumanSpeech ? "speech" : "broll",
    included: true,
    trimStartSec: 0,
    trimEndSec: Math.round(duration * 100) / 100,
  };
}

/**
 * Automatically identifies which car from IS AUTO Varna's 155+ live listings appears in the
 * uploaded video clips! Uses:
 * 1. Instant local filename & token matcher (works offline / without API key)
 * 2. Gemini Vision visual car recognition matched directly against the compact live catalog
 *    when a Gemini API key is configured!
 */
export async function autoIdentifyCarFromClips(
  clips: ReadonlyArray<LoadedDirectorClip>,
  inventory: ReadonlyArray<ClientCarListing>,
  geminiApiKey?: string,
): Promise<{
  matches: CarListingMatch[];
  detectedSummaryBg: string;
  usedGeminiVision: boolean;
}> {
  if (!clips.length || !inventory.length) {
    return { matches: [], detectedSummaryBg: "", usedGeminiVision: false };
  }

  const filenames = clips.map((c) => c.filename);
  const localMatches = matchCarListingsFromHints(inventory, { filenames }, 6);

  const cleanKey = (geminiApiKey || "").trim();
  if (cleanKey.length < 12) {
    return {
      matches: localMatches,
      detectedSummaryBg: localMatches.length
        ? `Намерено по име на файл: ${localMatches[0].title}`
        : "Добавете Gemini ключ в Настройки за визуално разпознаване от кадрите или изберете колата директно от списъка.",
      usedGeminiVision: false,
    };
  }

  try {
    const models = await resolveLatestGeminiModels(cleanKey, "chat");
    const catalogCompact = inventory.slice(0, 180).map((c) => ({
      id: c.id,
      t: c.title.slice(0, 62),
      mk: c.specs.make,
      md: c.specs.model,
      y: c.specs.year,
      col: c.specs.color,
      p: c.priceText,
    }));

    const parts: Array<Record<string, unknown>> = [
      {
        text: `Ти си автомобилен експерт на Автокъща IS AUTO Варна.
Разгледай кадрите от качените видео клипове и разпознай точната кола (марка, модел, цвят, поколение, купе).
След това я намери в каталога от активни обяви на IS AUTO Варна по-долу и върни ТОЧНИЯ car_id ако съвпада!

КАТАЛОГ ОБЯВИ IS AUTO ВАРНА:
${JSON.stringify(catalogCompact)}

Върни САМО валиден JSON без markdown:
{
  "detected_make": "...",
  "detected_model": "...",
  "detected_year": 2021,
  "detected_color_bg": "...",
  "summary_bg": "Кратко описание на разпознатия автомобил на български",
  "best_car_ids": ["id1", "id2"]
}`,
      },
    ];

    // Attach up to 3 clip contact sheets (lightweight ~35KB each)
    clips.slice(0, 3).forEach((clip, i) => {
      if (clip.contactSheetB64) {
        parts.push({ text: `Клип ${i + 1} (${clip.filename}):` });
        parts.push({
          inline_data: { mime_type: "image/jpeg", data: clip.contactSheetB64 },
        });
      }
    });

    for (const model of models.slice(0, 3)) {
      const res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(cleanKey)}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            contents: [{ parts }],
            generationConfig: {
              temperature: 0.15,
              responseMimeType: "application/json",
            },
          }),
        },
      );
      if (!res.ok) continue;
      const json: any = await res.json();
      const rawText = json?.candidates?.[0]?.content?.parts?.[0]?.text || "";
      const cleaned = rawText.replace(/^```json\s*/i, "").replace(/```$/i, "").trim();
      const parsed = JSON.parse(cleaned);

      const visionMatches = matchCarListingsFromHints(
        inventory,
        {
          filenames,
          detectedMake: parsed.detected_make,
          detectedModel: parsed.detected_model,
          detectedYear: Number(parsed.detected_year) || null,
          detectedColor: parsed.detected_color_bg,
        },
        6,
      );

      // Prioritize exact car_ids explicitly returned by Gemini Vision
      const merged: CarListingMatch[] = [];
      const seen = new Set<string>();
      const bestIds: string[] = Array.isArray(parsed.best_car_ids) ? parsed.best_car_ids : [];
      for (const cid of bestIds) {
        const car = inventory.find((c) => c.id === cid);
        if (car && !seen.has(car.id)) {
          seen.add(car.id);
          merged.push({
            carId: car.id,
            title: car.title,
            priceText: car.priceText,
            score: 96,
            reasonBg: `AI Визуално съвпадение (${parsed.detected_make || ""} ${parsed.detected_model || ""})`.trim(),
          });
        }
      }
      for (const m of [...visionMatches, ...localMatches]) {
        if (!seen.has(m.carId)) {
          seen.add(m.carId);
          merged.push(m);
        }
      }

      return {
        matches: merged.slice(0, 6),
        detectedSummaryBg: String(
          parsed.summary_bg ||
            `Разпознат автомобил: ${parsed.detected_make || ""} ${parsed.detected_model || ""}`.trim(),
        ),
        usedGeminiVision: true,
      };
    }
  } catch {
    // Graceful fallback to local filename matcher
  }

  return {
    matches: localMatches,
    detectedSummaryBg: localMatches.length
      ? `Локално съвпадение: ${localMatches[0].title}`
      : "Изберете колата от търсачката с обяви по-горе.",
    usedGeminiVision: false,
  };
}
