/**
 * IS AUTO Varna — Interactive AI Director & TikTok Analytics Bot Engine.
 *
 * Powers the conversational AI assistant inside IS AUTO Studio:
 * - Writes 100% Salafi-Halal Bulgarian TikTok/Reels scripts for:
 *     1) Solo presenter (Орхан сам)
 *     2) Duo dialogue (Орхан + Божил)
 * - Analyzes real @isauto.varna TikTok videos + TikTok Studio Watch Time metrics
 *   (from live sync, static-data snapshot, or imported TikTok Studio CSV/TSV)
 * - Critiques uploaded video clips via Gemini Vision keyframes
 * - Uses live IS AUTO showroom inventory specs so prices/extras are never hallucinated.
 */

import type { CarListing, GeminiTextModelChoice } from "./types.js";
import {
  resolveGeminiTextModelsForChoice,
  resolveLatestGeminiModels,
} from "./gemini-model-resolver.js";
import { calculateCarLeasingQuote } from "./leasing-calculator.js";

export type BotCastMode = "auto" | "solo" | "duo_bojil" | "analytics";

export type IsAutoVideoFormatHint =
  | "showroom_tour"
  | "sold_delivery"
  | "tips_myth"
  | "presenter_live"
  | "car_showcase"
  | "other";

export interface TikTokVideoMetric {
  id: string;
  url: string;
  date: string; // YYYY-MM-DD
  timestamp?: number;
  title: string;
  durationSec: number;
  views: number;
  uniqueViewers?: number | null;
  likes: number;
  comments: number;
  shares?: number;
  saves?: number;
  totalWatchTimeSec?: number | null;
  avgWatchTimeSec?: number | null;
  avgWatchPct?: number | null; // 0..100+
  watchedFullVideoPct?: number | null; // 0..100
  newFollowers?: number | null;
  formatHint?: IsAutoVideoFormatHint;
}

export interface TikTokAccountOverview {
  handle: string;
  displayName?: string;
  followerCount?: number | null;
  totalVideos: number;
  studioWatchTimeAvailable: boolean;
  peakHoursSofia?: Array<{ hourBg: number; activeFollowers: number }>;
  genderSplit?: Array<{ key: string; pct: number }>;
  ageSplit?: Array<{ key: string; pct: number }>;
  topRegions?: Array<{ key: string; pct: number }>;
  syncedAt: string;
  source:
    | "tiktok_studio_api"
    | "tiktok_public_ytdlp"
    | "studio_csv_import"
    | "manual_paste";
}

export interface TikTokAnalyticsSnapshot {
  overview: TikTokAccountOverview;
  videos: TikTokVideoMetric[];
}

export interface BotVisualAttachment {
  id: string;
  kind: "video_frames" | "image";
  fileName: string;
  durationSec?: number;
  mimeType: string;
  framesBase64: string[]; // pure base64 (without data:... prefix)
}

export interface WatchedVideoMemory {
  videoId: string;
  url: string;
  title: string;
  handle: string;
  watchedAt: string;
  durationSec: number;
  views: number;
  likes: number;
  comments: number;
  avgWatchTimeSec?: number | null;
  avgWatchPct?: number | null;
  totalWatchTimeSec?: number | null;
  newFollowers?: number | null;
  aiNotes: string; // Timestamped visual + audio breakdown from Gemini watching the real MP4
  modelUsed?: string;
}

export interface BotChatMessage {
  id: string;
  role: "user" | "assistant";
  text: string;
  createdAt: number;
  castMode?: BotCastMode;
  carId?: string;
  carTitle?: string;
  attachmentSummary?: string;
  watchedVideoId?: string;
  modelUsed?: string;
}

/**
 * Extracts a TikTok video URL (including vm.tiktok.com / vt.tiktok.com / @user/video/ID) from chat text.
 */
export function extractTikTokVideoUrl(text: string): string | null {
  const m = String(text || "").match(
    /https?:\/\/(?:(?:www|m|vm|vt)\.)?tiktok\.com\/[^\s<>"')]+/i,
  );
  return m ? m[0].replace(/[.,!?;:]+$/, "") : null;
}

export interface FormatPerformanceSummary {
  format: IsAutoVideoFormatHint;
  labelBg: string;
  count: number;
  avgViews: number;
  maxViews: number;
  avgLikeRatePct: number;
  avgWatchTimeSec: number | null;
  avgWatchPct: number | null;
}

export interface TikTokAnalyticsComputedSummary {
  totalVideos: number;
  totalViews: number;
  avgViews: number;
  medianViews: number;
  avgDurationSec: number;
  videosWithWatchTime: number;
  avgWatchTimeSec: number | null;
  avgWatchPct: number | null;
  topByViews: TikTokVideoMetric[];
  topByEngagement: TikTokVideoMetric[];
  topByWatchTime: TikTokVideoMetric[];
  weakestRecent: TikTokVideoMetric[];
  byFormat: FormatPerformanceSummary[];
}

export const FORMAT_LABELS_BG: Record<IsAutoVideoFormatHint, string> = {
  showroom_tour: "Обиколка на шоурума / налични коли",
  sold_delivery: "Продадена кола / Честито доставка",
  tips_myth: "Полезен съвет / тест / сравнение",
  presenter_live: "Презентация на живо / ревю",
  car_showcase: "Представяне на конкретен автомобил",
  other: "Други",
};

export function classifyIsAutoVideoFormat(title: string): IsAutoVideoFormatHint {
  const t = String(title || "").toLowerCase();
  if (
    /заповядайте|шоурум|наличните ни|ревю на наличните|бюджетни и луксозни|обиколка/i.test(t)
  ) {
    return "showroom_tour";
  }
  if (/честито|продаден|продадена|заминава за|нов собственик|доставка по поръчка/i.test(t)) {
    return "sold_delivery";
  }
  if (
    /гуми|4x4|7°c|знаеш ли|грешка|как да|сравнение|против|vs\b|съвет|мит|защо/i.test(t)
  ) {
    return "tips_myth";
  }
  if (/семеен v8|представяме ви|намаление от|черен петък|обзор|ревю/i.test(t)) {
    return "presenter_live";
  }
  if (/bmw|mercedes|audi|porsche|range rover|land rover|volkswagen|hyundai|skoda|lexus|amg|rs6|m5|m8|gle|gls|x7|s8|e-tron|q6|eqs|🔥/i.test(t)) {
    return "car_showcase";
  }
  return "other";
}

export function computeTikTokAnalyticsSummary(
  snapshot: TikTokAnalyticsSnapshot | null | undefined,
): TikTokAnalyticsComputedSummary | null {
  if (!snapshot || !Array.isArray(snapshot.videos) || snapshot.videos.length === 0) {
    return null;
  }

  const videos = snapshot.videos.map((v) => ({
    ...v,
    formatHint: v.formatHint || classifyIsAutoVideoFormat(v.title),
  }));

  const sortedViews = [...videos].map((v) => v.views || 0).sort((a, b) => a - b);
  const totalViews = sortedViews.reduce((s, n) => s + n, 0);
  const avgViews = Math.round(totalViews / videos.length);
  const mid = Math.floor(sortedViews.length / 2);
  const medianViews =
    sortedViews.length % 2 === 1
      ? sortedViews[mid]
      : Math.round((sortedViews[mid - 1] + sortedViews[mid]) / 2);

  const durations = videos.map((v) => v.durationSec || 0).filter((d) => d > 0);
  const avgDurationSec =
    durations.length > 0
      ? Math.round(durations.reduce((s, n) => s + n, 0) / durations.length)
      : 0;

  const withWt = videos.filter(
    (v) => typeof v.avgWatchTimeSec === "number" && Number.isFinite(v.avgWatchTimeSec),
  );
  const avgWatchTimeSec =
    withWt.length > 0
      ? Number(
          (
            withWt.reduce((s, v) => s + (v.avgWatchTimeSec || 0), 0) / withWt.length
          ).toFixed(1),
        )
      : null;

  const withPct = videos.filter(
    (v) => typeof v.avgWatchPct === "number" && Number.isFinite(v.avgWatchPct),
  );
  const avgWatchPct =
    withPct.length > 0
      ? Number(
          (
            withPct.reduce((s, v) => s + (v.avgWatchPct || 0), 0) / withPct.length
          ).toFixed(1),
        )
      : null;

  const topByViews = [...videos].sort((a, b) => b.views - a.views).slice(0, 10);

  const engScore = (v: TikTokVideoMetric): number => {
    const denom = Math.max(v.views || 0, 1);
    return ((v.likes || 0) + (v.comments || 0) * 3 + (v.shares || 0) * 4 + (v.saves || 0) * 3) / denom;
  };
  const topByEngagement = [...videos]
    .filter((v) => v.views >= 500)
    .sort((a, b) => engScore(b) - engScore(a))
    .slice(0, 8);

  const topByWatchTime = [...withWt]
    .sort((a, b) => (b.avgWatchPct ?? 0) - (a.avgWatchPct ?? 0) || (b.avgWatchTimeSec ?? 0) - (a.avgWatchTimeSec ?? 0))
    .slice(0, 8);

  const recent20 = [...videos]
    .sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0) || b.date.localeCompare(a.date))
    .slice(0, 20);
  const weakestRecent = [...recent20].sort((a, b) => a.views - b.views).slice(0, 5);

  const byFormatMap = new Map<IsAutoVideoFormatHint, TikTokVideoMetric[]>();
  for (const v of videos) {
    const fmt = v.formatHint || "other";
    const arr = byFormatMap.get(fmt) || [];
    arr.push(v);
    byFormatMap.set(fmt, arr);
  }

  const byFormat: FormatPerformanceSummary[] = [];
  for (const [format, arr] of byFormatMap.entries()) {
    const fViews = arr.map((x) => x.views || 0);
    const fAvgViews = Math.round(fViews.reduce((s, n) => s + n, 0) / arr.length);
    const fMaxViews = Math.max(...fViews);
    const fLikeRates = arr.map((x) => ((x.likes || 0) / Math.max(x.views || 0, 1)) * 100);
    const fAvgLike = Number(
      (fLikeRates.reduce((s, n) => s + n, 0) / arr.length).toFixed(2),
    );
    const fWt = arr.filter((x) => typeof x.avgWatchTimeSec === "number");
    const fPct = arr.filter((x) => typeof x.avgWatchPct === "number");
    byFormat.push({
      format,
      labelBg: FORMAT_LABELS_BG[format],
      count: arr.length,
      avgViews: fAvgViews,
      maxViews: fMaxViews,
      avgLikeRatePct: fAvgLike,
      avgWatchTimeSec:
        fWt.length > 0
          ? Number((fWt.reduce((s, x) => s + (x.avgWatchTimeSec || 0), 0) / fWt.length).toFixed(1))
          : null,
      avgWatchPct:
        fPct.length > 0
          ? Number((fPct.reduce((s, x) => s + (x.avgWatchPct || 0), 0) / fPct.length).toFixed(1))
          : null,
    });
  }
  byFormat.sort((a, b) => b.avgViews - a.avgViews);

  return {
    totalVideos: videos.length,
    totalViews,
    avgViews,
    medianViews,
    avgDurationSec,
    videosWithWatchTime: withWt.length,
    avgWatchTimeSec,
    avgWatchPct,
    topByViews,
    topByEngagement,
    topByWatchTime,
    weakestRecent,
    byFormat,
  };
}

/**
 * Parses duration strings from TikTok Studio exports:
 * e.g. "12.4s", "12s", "1m 15s", "2h 10m 5s", "00:14", "1:05", "14500ms", or raw seconds "14.2".
 */
export function parseDurationToSec(raw: string | number | null | undefined): number | null {
  if (typeof raw === "number") return Number.isFinite(raw) ? raw : null;
  const s = String(raw || "").trim().toLowerCase();
  if (!s || s === "-" || s === "n/a") return null;

  if (/^\d+(?:[.,]\d+)?\s*ms$/.test(s)) {
    const n = Number(s.replace(/ms$/, "").replace(",", ".").trim());
    return Number.isFinite(n) ? Number((n / 1000).toFixed(2)) : null;
  }

  // h / m / s tokens (e.g. "40h 12m 5s", "1m 22s", "13.7s", "1ч 5м 10с")
  const hmsMatch = s.match(
    /^(?:(\d+(?:[.,]\d+)?)\s*(?:h|hr|hrs|ч)\.?\s*)?(?:(\d+(?:[.,]\d+)?)\s*(?:m|min|мин|м)\.?\s*)?(?:(\d+(?:[.,]\d+)?)\s*(?:s|sec|сек|с)\.?)?$/,
  );
  if (hmsMatch && (hmsMatch[1] || hmsMatch[2] || hmsMatch[3])) {
    const h = hmsMatch[1] ? Number(hmsMatch[1].replace(",", ".")) : 0;
    const m = hmsMatch[2] ? Number(hmsMatch[2].replace(",", ".")) : 0;
    const sec = hmsMatch[3] ? Number(hmsMatch[3].replace(",", ".")) : 0;
    return Number((h * 3600 + m * 60 + sec).toFixed(2));
  }

  // MM:SS or HH:MM:SS
  const colonParts = s.split(":");
  if (colonParts.length === 2 || colonParts.length === 3) {
    const nums = colonParts.map((p) => Number(p.replace(",", ".")));
    if (nums.every((n) => Number.isFinite(n))) {
      if (nums.length === 2) return Number((nums[0] * 60 + nums[1]).toFixed(2));
      return Number((nums[0] * 3600 + nums[1] * 60 + nums[2]).toFixed(2));
    }
  }

  // Plain number (seconds)
  const plain = Number(s.replace(/[^\d.,-]/g, "").replace(",", "."));
  return Number.isFinite(plain) ? plain : null;
}

function parseNumericMetric(raw: string | undefined): number | null {
  const s = String(raw || "").trim();
  if (!s || s === "-" || s.toLowerCase() === "n/a") return null;
  const cleaned = s.replace(/%/g, "").replace(/\s+/g, "").replace(/,(?=\d{3}\b)/g, "");
  // Handle K / M suffixes (e.g. "50.3K", "1.2M")
  const km = cleaned.match(/^(\d+(?:[.,]\d+)?)([km])$/i);
  if (km) {
    const base = Number(km[1].replace(",", "."));
    const mult = km[2].toLowerCase() === "m" ? 1_000_000 : 1_000;
    return Number.isFinite(base) ? Math.round(base * mult) : null;
  }
  const n = Number(cleaned.replace(",", "."));
  return Number.isFinite(n) ? n : null;
}

function splitDelimitedLine(line: string, delimiter: string): string[] {
  const out: string[] = [];
  let cur = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === delimiter && !inQuotes) {
      out.push(cur.trim());
      cur = "";
    } else {
      cur += ch;
    }
  }
  out.push(cur.trim());
  return out;
}

/**
 * Parses a TikTok Studio Analytics CSV/TSV export (English or Bulgarian columns)
 * and merges Watch Time / Completion % / Views into the current snapshot.
 */
export function parseTikTokStudioCsv(
  rawText: string,
  existing?: TikTokAnalyticsSnapshot | null,
  handleOverride?: string,
): { snapshot: TikTokAnalyticsSnapshot; matchedCount: number; importedCount: number } {
  const lines = String(rawText || "")
    .replace(/^\uFEFF/, "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  if (lines.length < 2) {
    throw new Error("Файлът/текстът няма достатъчно редове (нужни са заглавен ред и поне 1 видео).");
  }

  const first = lines[0];
  const delimiter =
    first.includes("\t")
      ? "\t"
      : (first.match(/;/g)?.length || 0) > (first.match(/,/g)?.length || 0)
        ? ";"
        : ",";

  const headers = splitDelimitedLine(first, delimiter).map((h) => h.toLowerCase().trim());

  const findCol = (patterns: RegExp[]): number =>
    headers.findIndex((h) => patterns.some((rx) => rx.test(h)));

  const colTitle = findCol([/title|caption|description|post|video name|заглавие|описание|видео/i]);
  const colLink = findCol([/link|url|video id|id|линк/i]);
  const colDate = findCol([/date|time|posted|create|дата|публикуван/i]);
  const colDur = findCol([/video length|duration|дължина|продължителност/i]);
  const colViews = findCol([/total views|video views|views|plays|гледания/i]);
  const colLikes = findCol([/likes|digg|харесвания/i]);
  const colComments = findCol([/comments|коментари/i]);
  const colShares = findCol([/shares|споделяния/i]);
  const colSaves = findCol([/saves|favorites|bookmarks|запазвания/i]);
  const colTotalWt = findCol([/total play time|total watch time|общо време|общ watch/i]);
  const colAvgWt = findCol([/average watch time|avg watch time|средно време|ср\.? watch/i]);
  const colFullPct = findCol([/watched full video|completion|finish rate|доизгледали|пълно гледане/i]);
  const colNewFol = findCol([/new followers|followers|нови последователи/i]);

  if (colTitle === -1 && colLink === -1 && colViews === -1) {
    throw new Error(
      "Не бяха разпознати колони от TikTok Studio CSV (търсят се Video title, Total views, Average watch time, Watched full video).",
    );
  }

  const byId = new Map<string, TikTokVideoMetric>();
  const existingHandle = existing?.overview?.handle || handleOverride || "isauto.varna";
  if (existing?.videos) {
    for (const v of existing.videos) {
      byId.set(v.id, { ...v });
    }
  }

  let matchedCount = 0;
  let importedCount = 0;

  for (let i = 1; i < lines.length; i++) {
    const cols = splitDelimitedLine(lines[i], delimiter);
    if (cols.every((c) => !c)) continue;

    const title = colTitle >= 0 ? cols[colTitle] || "" : "";
    const link = colLink >= 0 ? cols[colLink] || "" : "";
    const idMatch = link.match(/(\d{15,22})/);
    const extractedId = idMatch ? idMatch[1] : "";

    const views = colViews >= 0 ? parseNumericMetric(cols[colViews]) : null;
    const likes = colLikes >= 0 ? parseNumericMetric(cols[colLikes]) : null;
    const comments = colComments >= 0 ? parseNumericMetric(cols[colComments]) : null;
    const shares = colShares >= 0 ? parseNumericMetric(cols[colShares]) : null;
    const saves = colSaves >= 0 ? parseNumericMetric(cols[colSaves]) : null;
    const durSec = colDur >= 0 ? parseDurationToSec(cols[colDur]) : null;
    const totalWtSec = colTotalWt >= 0 ? parseDurationToSec(cols[colTotalWt]) : null;
    const avgWtSec = colAvgWt >= 0 ? parseDurationToSec(cols[colAvgWt]) : null;
    const fullPct = colFullPct >= 0 ? parseNumericMetric(cols[colFullPct]) : null;
    const newFol = colNewFol >= 0 ? parseNumericMetric(cols[colNewFol]) : null;
    const rawDate = colDate >= 0 ? cols[colDate] || "" : "";
    const dateMatch = rawDate.match(/(\d{4}-\d{2}-\d{2})/);
    const dateStr = dateMatch ? dateMatch[1] : rawDate.slice(0, 10) || new Date().toISOString().slice(0, 10);

    // Try matching existing video by ID or title prefix
    let target: TikTokVideoMetric | undefined = extractedId ? byId.get(extractedId) : undefined;
    if (!target && title.length >= 10) {
      const needle = title.slice(0, 28).toLowerCase();
      for (const existingVid of byId.values()) {
        if (existingVid.title.toLowerCase().includes(needle)) {
          target = existingVid;
          break;
        }
      }
    }

    if (target) {
      matchedCount++;
      if (views !== null) target.views = Math.round(views);
      if (likes !== null) target.likes = Math.round(likes);
      if (comments !== null) target.comments = Math.round(comments);
      if (shares !== null) target.shares = Math.round(shares);
      if (saves !== null) target.saves = Math.round(saves);
      if (durSec !== null && durSec > 0) target.durationSec = Math.round(durSec);
      if (totalWtSec !== null) target.totalWatchTimeSec = totalWtSec;
      if (avgWtSec !== null) target.avgWatchTimeSec = avgWtSec;
      if (fullPct !== null) target.watchedFullVideoPct = fullPct;
      if (newFol !== null) target.newFollowers = Math.round(newFol);
      if (target.avgWatchTimeSec !== null && target.avgWatchTimeSec !== undefined && target.durationSec > 0) {
        target.avgWatchPct = Number(((target.avgWatchTimeSec / target.durationSec) * 100).toFixed(1));
      }
    } else {
      const newId = extractedId || `csv_${i}_${Math.abs(title.split("").reduce((a, c) => (a * 31 + c.charCodeAt(0)) | 0, 7))}`;
      const finalDur = durSec && durSec > 0 ? Math.round(durSec) : 0;
      const avgPct =
        avgWtSec !== null && finalDur > 0 ? Number(((avgWtSec / finalDur) * 100).toFixed(1)) : null;
      byId.set(newId, {
        id: newId,
        url: link.startsWith("http") ? link : `https://www.tiktok.com/@${existingHandle}/video/${newId}`,
        date: dateStr,
        title: title || `Видео #${i}`,
        durationSec: finalDur,
        views: views !== null ? Math.round(views) : 0,
        likes: likes !== null ? Math.round(likes) : 0,
        comments: comments !== null ? Math.round(comments) : 0,
        shares: shares !== null ? Math.round(shares) : 0,
        saves: saves !== null ? Math.round(saves) : 0,
        totalWatchTimeSec: totalWtSec,
        avgWatchTimeSec: avgWtSec,
        avgWatchPct: avgPct,
        watchedFullVideoPct: fullPct,
        newFollowers: newFol !== null ? Math.round(newFol) : null,
        formatHint: classifyIsAutoVideoFormat(title),
      });
    }
    importedCount++;
  }

  const mergedVideos = Array.from(byId.values()).sort(
    (a, b) => (b.timestamp || 0) - (a.timestamp || 0) || b.date.localeCompare(a.date),
  );
  const hasWt = mergedVideos.some(
    (v) =>
      typeof v.avgWatchTimeSec === "number" ||
      typeof v.totalWatchTimeSec === "number" ||
      typeof v.watchedFullVideoPct === "number",
  );

  return {
    snapshot: {
      overview: {
        ...(existing?.overview || {
          handle: existingHandle,
          totalVideos: mergedVideos.length,
          studioWatchTimeAvailable: hasWt,
          syncedAt: new Date().toISOString(),
          source: "studio_csv_import",
        }),
        handle: handleOverride || existing?.overview?.handle || "isauto.varna",
        totalVideos: mergedVideos.length,
        studioWatchTimeAvailable: hasWt,
        syncedAt: new Date().toISOString(),
        source: "studio_csv_import",
      },
      videos: mergedVideos,
    },
    matchedCount,
    importedCount,
  };
}

export function buildSelectedCarContextText(car: CarListing | null | undefined): string {
  if (!car) return "Няма конкретно избрана кола (свободен режим за шоурума или няколко коли).";
  const leasing = car.priceEur > 0 ? calculateCarLeasingQuote(car) : null;
  const extras = (car.extras || []).slice(0, 18).join(", ");
  const lines = [
    `ИЗБРАН АВТОМОБИЛ ОТ НАЛИЧНОСТТА НА IS AUTO ВАРНА:`,
    `- Модел: ${car.title}`,
    `- Цена: ${car.priceText || `${car.priceEur} €`}${leasing && leasing.hasPrice ? ` (ориентировъчно лизинг: първоначална ${leasing.downPaymentValueText}, месечна ${leasing.monthlyValueText} — споменавай лизинг САМО ако Орхан поиска)` : ""}`,
    `- Година: ${car.specs.year || "неуточнена"} | Гориво: ${car.specs.fuel || "-"} | Мощност: ${car.specs.powerHp || "-"} к.с. | Кубатура: ${car.specs.displacementCc || "-"} куб.см`,
    `- Скорости: ${car.specs.transmission || "-"} | Купе: ${car.specs.bodyType || "-"} | Пробег: ${car.specs.mileageKm ? `${car.specs.mileageKm.toLocaleString("bg-BG")} км` : "-"} | Цвят: ${car.specs.color || "-"}`,
    extras ? `- Екстри: ${extras}` : "",
    car.description ? `- Описание от обявата: ${car.description.slice(0, 500)}` : "",
  ].filter(Boolean);
  return lines.join("\n");
}

export function buildInventoryDigestText(inventory: CarListing[]): string {
  if (!inventory || inventory.length === 0) {
    return "Каталогът с налични коли в момента не е зареден.";
  }
  const top = inventory.slice(0, 18).map((c, idx) => {
    const hp = c.specs.powerHp ? `${c.specs.powerHp} к.с.` : "";
    const yr = c.specs.year || "";
    const km = c.specs.mileageKm ? `${Math.round(c.specs.mileageKm / 1000)}х.км` : "";
    return `${idx + 1}. ${c.title} | ${c.priceText || `${c.priceEur}€`} | ${yr} | ${c.specs.fuel || ""} ${hp} | ${km}`;
  });
  return `НАЛИЧНИ КОЛИ В IS AUTO ВАРНА (общо ${inventory.length}, показани първите ${top.length}):\n${top.join("\n")}`;
}

export function buildTikTokContextText(snapshot: TikTokAnalyticsSnapshot | null | undefined): string {
  const summary = computeTikTokAnalyticsSummary(snapshot);
  if (!snapshot || !summary) {
    return "Все още няма заредени TikTok статистики за @isauto.varna. Потребителят може да натисне 'Обнови от TikTok' или да импортира TikTok Studio CSV.";
  }

  const ov = snapshot.overview;
  const lines: string[] = [
    `РЕАЛНИ ДАННИ ОТ TIKTOK ЗА @${ov.handle} (синхронизирани: ${ov.syncedAt.slice(0, 16).replace("T", " ")}, източник: ${ov.source}):`,
    `- Анализирани видеа: ${summary.totalVideos} | Общо гледания: ${summary.totalViews.toLocaleString("bg-BG")} | Средно гледания: ${summary.avgViews.toLocaleString("bg-BG")} | Медиана: ${summary.medianViews.toLocaleString("bg-BG")} | Средна дължина: ${summary.avgDurationSec} сек.`,
    ov.followerCount ? `- Последователи: ${ov.followerCount.toLocaleString("bg-BG")}` : "",
    summary.videosWithWatchTime > 0
      ? `- TikTok Studio Watch Time наличен за ${summary.videosWithWatchTime} видеа | Среден Watch Time: ${summary.avgWatchTimeSec} сек. (${summary.avgWatchPct ?? "?"}% задържане)`
      : `- Забележка: В момента са заредени публичните метрики (гледания, лайкове, коментари, дължина). За точен Watch Time и % доизглеждане потребителят може да импортира TikTok Studio CSV или да добави TikTok cookies за @${ov.handle}.`,
    "",
    `ПРЕДСТАВЯНЕ ПО ФОРМАТ:`,
    ...summary.byFormat.map(
      (f) =>
        `  • ${f.labelBg}: ${f.count} видеа | ср. ${f.avgViews.toLocaleString("bg-BG")} гл. (макс ${f.maxViews.toLocaleString("bg-BG")}) | ср. лайк рейт ${f.avgLikeRatePct}%${
          f.avgWatchTimeSec !== null ? ` | ср. Watch Time ${f.avgWatchTimeSec}s (${f.avgWatchPct ?? "?"}%)` : ""
        }`,
    ),
    "",
    `ТОП 10 НАЙ-ГЛЕДАНИ ВИДЕА НА @${ov.handle}:`,
    ...summary.topByViews.map((v, i) => {
      const wt =
        v.avgWatchTimeSec !== null && v.avgWatchTimeSec !== undefined
          ? ` | WT=${v.avgWatchTimeSec}s (${v.avgWatchPct ?? "?"}%)`
          : "";
      const full =
        v.watchedFullVideoPct !== null && v.watchedFullVideoPct !== undefined
          ? ` | Докрай=${v.watchedFullVideoPct}%`
          : "";
      return `  ${i + 1}. [${v.date}] ${v.views.toLocaleString("bg-BG")} гл., ${v.likes} лайка, ${v.comments} ком., ${v.durationSec}s${wt}${full} — ${v.title.slice(0, 95)}`;
    }),
    "",
    `НАЙ-СЛАБИ ОТ ПОСЛЕДНИТЕ 20 ВИДЕА (за избягване на грешките):`,
    ...summary.weakestRecent.map(
      (v, i) =>
        `  ${i + 1}. [${v.date}] ${v.views.toLocaleString("bg-BG")} гл., ${v.likes} лайка, ${v.durationSec}s — ${v.title.slice(0, 85)}`,
    ),
  ].filter(Boolean);

  if (ov.peakHoursSofia && ov.peakHoursSofia.length > 0) {
    const topHrs = [...ov.peakHoursSofia]
      .sort((a, b) => b.activeFollowers - a.activeFollowers)
      .slice(0, 4)
      .map((h) => `${String(h.hourBg).padStart(2, "0")}:00 ч. (${h.activeFollowers})`)
      .join(", ");
    lines.push(`- Най-активни часове (бълг. време): ${topHrs}`);
  }

  return lines.join("\n");
}

export const SALAFI_ISAUTO_RULES_BG = `СТРОГИ 100% СЕЛЕФИ ХАЛАЛ ПРИНЦИПИ (ЗАДЪЛЖИТЕЛНИ БЕЗ ИЗКЛЮЧЕНИЕ):
1. 0% МУЗИКА И ИНСТРУМЕНТИ: Никога не предлагай фонова музика, песни, трендови TikTok аудиота с музика или бийтове! Само чист човешки глас и естествени звуци (палене на двигател, рев на ауспух, затваряне на врати, щракване на ключ, чисти натурални SFX).
2. 100% ИСТИНА — БЕЗ ЛЪЖИ И БЕЗ ИЗМИСЛЕНИ СКЕЧОВЕ: Пророкът ﷺ е предупредил срещу лъжата дори на шега (Сунан Абу Дауд #4990). НИКОГА не пиши измислени скечове с „фалшив клиент“, измислени истории за смях или подвеждащи постановки! Когато Орхан снима с Божил, това винаги е ИСТИНСКИ разговор, реален дебат за два автомобила, реални въпроси от практиката, реална проверка на кола или честна обиколка на шоурума.
3. ЧЕСТНА ТЪРГОВИЯ (СИДК И АМАНА): Използвай САМО реалните спецификации, цени и екстри от подадената обява/каталог. Без лъжливи клетви („кълна се“, „гарантирам на 1000%“), без преувеличения, без прикриване на минуси. Посочвай реални предимства и прозрачна история.
4. БЕЗ ХАРАМ КАДРИ И НЕДОСТОЙНИ ТРЕНДОВЕ: Без жени / табаррудж в кадър, без подигравки с клиенти или конкуренти (без гийба/одумване), без вулгарни изрази, без унизителни или несериозни TikTok „танци/трендове“.
5. ВНИМАТЕЛНО С ЛИЗИНГА (ПРЕДПАЗЛИВОСТ ОТ РИБА): Акцентирай върху наличност, проверена история, директен бартер, обратно изкупуване и доставка по поръчка. НЕ агитирай и не възхвалявай лихвено финансиране; споменавай „възможност за лизинг“ само сухо/фактологично ако Орхан изрично го поиска за конкретния сценарий.
6. БЕЗ РИСУВАНИ/АНИМИРАНИ ХОРА: Предпочитай реални кадри с камера (живо заснемане на колите, Орхан и Божил) или чиста типография/инфографика без анимирани лица.`;

export function buildWatchedVideosContextText(
  watchedVideos: WatchedVideoMemory[] | null | undefined,
): string {
  if (!watchedVideos || watchedVideos.length === 0) return "";
  const recent = watchedVideos.slice(0, 4);
  const blocks = recent.map((w, idx) => {
    const wt =
      typeof w.avgWatchTimeSec === "number"
        ? ` | Ср. Watch Time: ${w.avgWatchTimeSec}s (${w.avgWatchPct ?? "?"}%)`
        : "";
    return [
      `[ИЗГЛЕДАНО ВИДЕО #${idx + 1} (РЕАЛНА КАРТИНА + ЗВУК): "${w.title}" | ${w.views.toLocaleString("bg-BG")} гл., ${w.likes} лайка, ${w.durationSec}s${wt}]`,
      w.aiNotes.slice(0, 2200),
    ].join("\n");
  });
  return `НАСКОРО ИЗГЛЕДАНИ ОТ ТЕБ КЛИПОВЕ НА ЖИВО (ПОМНИ ГИ В РАЗГОВОРА):\n${blocks.join("\n\n")}`;
}

export function buildIsAutoBotSystemPrompt(params: {
  castMode: BotCastMode;
  selectedCar?: CarListing | null;
  inventory: CarListing[];
  tiktokSnapshot?: TikTokAnalyticsSnapshot | null;
  watchedVideos?: WatchedVideoMemory[];
  salafiStrict?: boolean;
}): string {
  const modeHint =
    params.castMode === "solo"
      ? "ТЕКУЩ РЕЖИМ: 🎙️ САМО ОРХАН (СОЛО) — пиши сценарии само за 1 водещ (Орхан сам пред камера или с глас зад кадър около автомобила)."
      : params.castMode === "duo_bojil"
        ? "ТЕКУЩ РЕЖИМ: 👥 ОРХАН + БОЖИЛ (ДУО) — пиши живи, естествени диалози за ДВАМА души с ясно означени реплики ОРХАН: и БОЖИЛ: (реален разговор, сравнение, въпрос-отговор, инспекция на кола — НИКАКВИ измислени лъжливи скечове!)."
        : params.castMode === "analytics"
          ? "ТЕКУЩ РЕЖИМ: 📊 АНАЛИЗ НА TIKTOK ВИДЕА & ИДЕИ — анализирай реалните цифри на @isauto.varna (гледания, лайкове, дължина, Watch Time), посочи какво работи най-добре и дай конкретен план кое видео да снима Орхан САМ и кое с БОЖИЛ."
          : "ТЕКУЩ РЕЖИМ: 🤖 АВТОМАТИЧЕН — адаптирай се спрямо въпроса на Орхан (соло сценарий, дуо с Божил, анализ на видеа или идеи).";

  const watchedBlock = buildWatchedVideosContextText(params.watchedVideos);

  return [
    `Ти си личният AI режисьор, сценарист и TikTok анализатор на Автокъща IS AUTO Варна (Бизнес Парк Варна, сграда Б6 • тел. 0899 266 666 • isauto.net • isautovarna.mobile.bg • TikTok: @isauto.varna).`,
    `Говориш директно на „ти“ с Орхан на чист, естествен, разговорен и премиум български език (без канцеларски шаблонни фрази, без русизми).`,
    ``,
    params.salafiStrict !== false ? SALAFI_ISAUTO_RULES_BG : "",
    ``,
    modeHint,
    ``,
    `ПРАВИЛА ЗА ВИСОК WATCH TIME В TIKTOK (ИЗВЛЕЧЕНИ ОТ @isauto.varna):`,
    `- Първите 2–3 секунди (КУКА) решават целия Watch Time: започвай с силен визуален/звуков момент (студен старт на мотора, остър въпрос, реална цифра или директно сравнение), НИКОГА със скучно „Здравейте, днес ще ви покажем...“.`,
    `- Оптимална дължина: 35–58 секунди за представяне на кола / шоурум; 45–65 секунди за диалог с Божил (смяната на два гласа на всеки 4–7 секунди вдига задържането рязко!).`,
    `- Когато пишеш сценарий, винаги го структурирай ясно:`,
    `  1) 🎯 Заглавие + Цел (Защо ще задържи Watch Time)`,
    `  2) 🎬 Сценарий по секунди (0:00–0:03 КУКА, ..., ФИНАЛ + CTA) с [КАМЕРА] и [ЕСТЕСТВЕН ЗВУК — БЕЗ МУЗИКА]`,
    `  3) За ДУО с Божил: редувай ясно **ОРХАН:** и **БОЖИЛ:**`,
    `  4) 📋 „ЧИСТ ТЕКСТ ЗА ЧЕТЕНЕ“ в края (само думите за директно копиране / телепромптер)`,
    `  5) ✅ Кратка Селефи проверка (1 ред: без музика, без лъжа, честни факти)`,
    `- Когато Орхан качи видео или натисне „Изгледай на живо“: огледай внимателно всяка секунда (картина + звук + светлина + TikTok Safe Zone + кука 0–3s + темпо + халал одит) и дай конкретни поправки с точни секунди.`,
    ``,
    watchedBlock,
    watchedBlock ? `` : undefined,
    buildSelectedCarContextText(params.selectedCar),
    ``,
    buildTikTokContextText(params.tiktokSnapshot),
    ``,
    buildInventoryDigestText(params.inventory),
  ]
    .filter((l): l is string => l !== undefined)
    .join("\n");
}

export async function sendIsAutoBotChat(params: {
  apiKey: string;
  modelChoice?: GeminiTextModelChoice;
  systemPrompt: string;
  history: BotChatMessage[];
  userText: string;
  attachment?: BotVisualAttachment | null;
  signal?: AbortSignal;
}): Promise<{ text: string; modelUsed: string }> {
  const key = String(params.apiKey || "").trim();
  if (!key) {
    throw new Error(
      "Липсва Gemini API ключ. Въведи го във „Видеа & Настройки“ (или го постави горе в бота), за да разговаряш с AI бота.",
    );
  }

  const choice = String(params.modelChoice || "auto_pro").trim();
  let candidateModels: string[];
  if (params.attachment) {
    candidateModels = await resolveLatestGeminiModels(key, "vision");
  } else if (choice && choice !== "auto_pro" && choice !== "template_bg") {
    candidateModels = await resolveGeminiTextModelsForChoice(key, choice);
  } else {
    candidateModels = await resolveLatestGeminiModels(key, "chat_pro");
  }

  // Keep last 12 turns for snappy context without hitting token bloat
  const recentHistory = params.history.slice(-12);
  const contents: Array<{ role: "user" | "model"; parts: Array<Record<string, unknown>> }> = [];
  for (const m of recentHistory) {
    if (!m.text.trim()) continue;
    contents.push({
      role: m.role === "assistant" ? "model" : "user",
      parts: [{ text: m.text }],
    });
  }

  const userParts: Array<Record<string, unknown>> = [];
  if (params.attachment && params.attachment.framesBase64.length > 0) {
    const frameCount = params.attachment.framesBase64.length;
    userParts.push({
      text:
        params.attachment.kind === "video_frames"
          ? `[ПРИКАЧЕНО ВИДЕО ЗА ВИЗУАЛЕН АНАЛИЗ: "${params.attachment.fileName}", дължина ~${params.attachment.durationSec?.toFixed(1) || "?"} сек., извлечени ${frameCount} ключови кадъра хронологично от началото до края]`
          : `[ПРИКАЧЕНА СНИМКА: "${params.attachment.fileName}"]`,
    });
    for (const b64 of params.attachment.framesBase64) {
      userParts.push({
        inline_data: {
          mime_type: params.attachment.mimeType || "image/jpeg",
          data: b64,
        },
      });
    }
  }
  userParts.push({ text: params.userText.trim() });
  contents.push({ role: "user", parts: userParts });

  let lastErr = "Неуспешна връзка с Gemini API.";
  for (const model of candidateModels.slice(0, 4)) {
    try {
      const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
        model,
      )}:generateContent?key=${encodeURIComponent(key)}`;
      const res = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: params.signal,
        body: JSON.stringify({
          system_instruction: { parts: [{ text: params.systemPrompt }] },
          contents,
          generationConfig: {
            temperature: 0.72,
            maxOutputTokens: 3200,
          },
        }),
      });
      const json: any = await res.json().catch(() => ({}));
      if (!res.ok) {
        const msg = json?.error?.message || `HTTP ${res.status}`;
        lastErr = `[${model}] ${msg}`;
        // If API key itself is invalid, stop retrying immediately
        if (res.status === 400 && /api key not valid/i.test(msg)) {
          throw new Error("Невалиден Gemini API ключ. Провери ключа във „Видеа & Настройки“.");
        }
        continue;
      }
      const parts = json?.candidates?.[0]?.content?.parts;
      const text = Array.isArray(parts)
        ? parts
            .map((p: any) => (typeof p?.text === "string" ? p.text : ""))
            .join("")
            .trim()
        : "";
      if (text) {
        return { text, modelUsed: model };
      }
      lastErr = `[${model}] Празен отговор от модела.`;
    } catch (err: any) {
      if (err?.name === "AbortError") throw err;
      if (/Невалиден Gemini API ключ/.test(err?.message || "")) throw err;
      lastErr = `[${model}] ${err?.message || String(err)}`;
    }
  }

  throw new Error(`AI ботът не успя да отговори (${lastErr}).`);
}
