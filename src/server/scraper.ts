import * as cheerio from "cheerio";
import { HttpsProxyAgent } from "https-proxy-agent";
import http from "http";
import https from "https";
import type { CarListing, CarTechnicalSpecs, ScanDiagnostics } from "../shared/types.js";
import {
  classifyCarGalleryPhotos,
  extractPhotoMetrics,
  fetchAndCachePhoto,
} from "./photo-classifier.js";
import {
  buildCanonicalCarSignature,
  readInventory,
  readPublishedLedger,
  findPublishedRecordForCar,
  saveInventory,
  saveScanDiagnostics,
} from "./storage.js";

const EXTERIOR_EXTRA_KEYWORDS = [
  "фарове",
  "led",
  "matrix",
  "ксенон",
  "биксенон",
  "лазер",
  "laser",
  "джанти",
  "панорама",
  "панорамен",
  "шибедах",
  "спойлер",
  "огледала",
  "теглич",
  "парктроник",
  "pdc",
  "4x4",
  "4matic",
  "xdrive",
  "quattro",
  "awd",
  "amg",
  "m-packet",
  "m sport",
  "m-sport",
  "s-line",
  "competition",
  "керамик",
  "въздушно окачване",
  "airmatic",
  "металик",
  "shadow line",
];

const INTERIOR_EXTRA_KEYWORDS = [
  "кожа",
  "кожен",
  "алкантара",
  "alkantar",
  "седалки",
  "подгрев",
  "отопляем",
  "обдухване",
  "вентилация",
  "масаж",
  "памет",
  "memory",
  "волан",
  "мултиволан",
  "навигация",
  "мултимедия",
  "carplay",
  "android auto",
  "озвучаване",
  "bose",
  "burmester",
  "harman",
  "bowers",
  "meridian",
  "bang",
  "амбиент",
  "ambient",
  "климатроник",
  "4-зонов",
  "4zone",
  "head-up",
  "hud",
  "virtual",
  "дигитално табло",
  "камера 360",
  "360",
  "камера",
  "дистроник",
  "distronic",
  "lane assist",
  "side assist",
  "blind spot",
  "мъртва зона",
  "безключов",
  "keyless",
  "вакуум",
  "soft close",
  "хладил",
  "таван",
];

export function categorizeExtras(allExtras: string[]): {
  exteriorExtras: string[];
  interiorExtras: string[];
} {
  const exteriorExtras: string[] = [];
  const interiorExtras: string[] = [];

  for (const raw of allExtras) {
    const clean = raw.trim();
    if (!clean) continue;
    const low = clean.toLowerCase();
    const isInt = INTERIOR_EXTRA_KEYWORDS.some((k) => low.includes(k));
    const isExt = EXTERIOR_EXTRA_KEYWORDS.some((k) => low.includes(k));
    if (isInt && !isExt) {
      interiorExtras.push(clean);
    } else if (isExt && !isInt) {
      exteriorExtras.push(clean);
    } else if (isInt && isExt) {
      interiorExtras.push(clean);
    } else {
      // Default comfortable distribution: technical/safety to exterior, cabin comfort to interior
      if (/възглавниц|асистент|екран|дисплей|радио|телефон|usb|bluetooth/i.test(low)) {
        interiorExtras.push(clean);
      } else {
        exteriorExtras.push(clean);
      }
    }
  }

  return {
    exteriorExtras: exteriorExtras.slice(0, 18),
    interiorExtras: interiorExtras.slice(0, 22),
  };
}

function decodeHtmlBuffer(buf: Buffer, contentType = ""): string {
  const ctLow = contentType.toLowerCase();
  if (ctLow.includes("1251")) {
    return new TextDecoder("windows-1251").decode(buf);
  }
  const utf8 = new TextDecoder("utf-8").decode(buf);
  if (/charset=["']?windows-1251/i.test(utf8) || (utf8.includes("") && !ctLow.includes("utf-8"))) {
    return new TextDecoder("windows-1251").decode(buf);
  }
  return utf8;
}

async function fetchHtmlWithOptionalProxy(
  url: string,
  proxyUrl?: string,
  timeoutMs = 16_000,
): Promise<{ status: number; html: string }> {
  const headers: Record<string, string> = {
    "User-Agent":
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8",
    "Accept-Language": "bg-BG,bg;q=0.95,en-US;q=0.8,en;q=0.7",
    "Upgrade-Insecure-Requests": "1",
  };

  if (proxyUrl && proxyUrl.trim()) {
    const agent = new HttpsProxyAgent(proxyUrl.trim());
    return new Promise((resolve, reject) => {
      const target = new URL(url);
      const lib = target.protocol === "https:" ? https : http;
      const req = lib.get(
        url,
        {
          headers,
          agent: target.protocol === "https:" ? agent : undefined,
          timeout: timeoutMs,
        },
        (res) => {
          if (
            res.statusCode &&
            res.statusCode >= 300 &&
            res.statusCode < 400 &&
            res.headers.location
          ) {
            const nextUrl = new URL(res.headers.location, url).toString();
            fetchHtmlWithOptionalProxy(nextUrl, proxyUrl, timeoutMs).then(resolve, reject);
            return;
          }
          const chunks: Buffer[] = [];
          res.on("data", (c) => chunks.push(Buffer.from(c)));
          res.on("end", () => {
            const buf = Buffer.concat(chunks);
            const html = decodeHtmlBuffer(buf, String(res.headers["content-type"] || ""));
            resolve({ status: res.statusCode || 200, html });
          });
        },
      );
      req.on("error", reject);
      req.on("timeout", () => {
        req.destroy(new Error("Request timeout"));
      });
    });
  }

  let lastErr: unknown;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetch(url, {
        headers,
        redirect: "follow",
        signal: AbortSignal.timeout(timeoutMs),
      });
      const buf = Buffer.from(await res.arrayBuffer());
      const html = decodeHtmlBuffer(buf, res.headers.get("content-type") || "");
      if (res.status >= 502 && attempt === 0) {
        await new Promise((r) => setTimeout(r, 500));
        continue;
      }
      return { status: res.status, html };
    } catch (err) {
      lastErr = err;
      await new Promise((r) => setTimeout(r, 400));
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error(`Network error fetching ${url}`);
}

/**
 * Upgrades any mobile.bg photo URL to its highest-resolution `/big1/` variant and deduplicates
 * gallery images strictly by canonical `<listingId>_<code>.<ext>` filename, avoiding related-ads bleed.
 */
function extractHighResMobileBgGallery(
  $: cheerio.CheerioAPI,
  expectedListingId?: string,
): string[] {
  const candidates: string[] = [];
  const scopes = ["#rezon-gallery", ".owl-carousel", ".newAdImages", ".photoGallery", "main"];
  let root: cheerio.Cheerio<any> | null = null;
  for (const sel of scopes) {
    const found = $(sel).first();
    if (found.length > 0) {
      root = found;
      break;
    }
  }
  const searchScope = root || $.root();

  searchScope.find("img, a[data-src], [data-src-gallery]").each((_, el) => {
    const node = $(el);
    const rawList = [
      node.attr("data-src-gallery"),
      node.attr("data-src"),
      node.attr("src"),
      node.attr("href"),
    ].filter(Boolean) as string[];

    for (let src of rawList) {
      src = src.trim();
      if (!src) continue;
      if (src.startsWith("//")) src = "https:" + src;
      else if (src.startsWith("/")) src = "https://www.mobile.bg" + src;
      const low = src.toLowerCase();
      if (!low.includes("focus.bg") && !low.includes("mobile.bg")) continue;
      if (!/(photosorg|photos|webp|jpg|jpeg|pic)/i.test(low)) continue;
      if (/(logo|houseslogos|housespicts|housesgallery|icon|nophoto|placeholder|avatar|banner)/i.test(low)) {
        continue;
      }
      // Prevent related listings ("Още обяви в mobile.bg") from leaking into this car's gallery
      if (expectedListingId && /\d{15,18}_[a-z0-9]{2}/i.test(src)) {
        if (!src.includes(expectedListingId)) continue;
      }
      // Upgrade `photosorg/<dir>/<sub>/<file>.webp` -> `photosorg/<dir>/<sub>/big1/<file>.webp`
      const upgraded = src.replace(
        /(\/mobile\/photosorg\/\d+\/\d+\/)(?!big\d*\/)([^/?#]+\.(?:webp|jpg|jpeg|pic))/i,
        "$1big1/$2",
      );
      candidates.push(upgraded);
    }
  });

  const bestByFilename = new Map<string, { score: number; url: string }>();
  const order: string[] = [];

  for (const u of candidates) {
    const clean = u.split("?")[0];
    const filename = clean.split("/").pop()?.toLowerCase() || clean.toLowerCase();
    const score = /\/big1\//i.test(u) ? 5 : /\/big\d*\//i.test(u) ? 4 : 2;
    const prev = bestByFilename.get(filename);
    if (!prev) {
      order.push(filename);
      bestByFilename.set(filename, { score, url: u });
    } else if (score > prev.score) {
      bestByFilename.set(filename, { score, url: u });
    }
  }

  return order.map((k) => bestByFilename.get(k)!.url).slice(0, 20);
}

/**
 * Parses a single `mobile.bg/obiava-...` detail HTML page into a structured CarListing.
 */
export async function parseMobileBgDetailHtml(
  html: string,
  url: string,
): Promise<CarListing | null> {
  const $ = cheerio.load(html);

  const idMatch = url.match(/obiava-(\d{14,18})/i) || url.match(/adv=(\d{14,18})/i);
  const externalId = idMatch ? idMatch[1] : String(Date.now());

  let title =
    $("h1").first().text().replace(/\s+/g, " ").trim() ||
    $(".obTitle").first().text().replace(/\s+/g, " ").trim() ||
    $("title").first().text().split("|")[0].split(" - Обява")[0].trim();

  title = title
    .replace(/\s*(?:Обява|ID|No\.?)[:\s]*\d+\s*/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!title || title.toLowerCase() === "mobile.bg") return null;

  const fullText = $.root().text().replace(/\s+/g, " ");

  // Extract price (EUR and/or BGN)
  const priceRaw =
    $(".Price, .price, div[class*='price'], span[class*='Price']")
      .first()
      .text()
      .replace(/\s+/g, " ")
      .trim() || fullText;

  let priceEur = 0;
  let priceBgn: number | undefined;
  let priceText = "По договаряне";

  const eurMatch =
    priceRaw.match(/([\d\s.,]{3,12})\s*(?:€|EUR|евро)/i) ||
    fullText.match(/Цена[:\s]*([\d\s]{3,10})\s*(?:€|EUR|евро)/i);
  const bgnMatch =
    priceRaw.match(/([\d\s.,]{3,12})\s*лв\.?/i) ||
    fullText.match(/Цена[:\s]*([\d\s]{3,10})\s*лв\.?/i);

  if (eurMatch) {
    priceEur = Number(eurMatch[1].replace(/[^\d]/g, "")) || 0;
  }
  if (bgnMatch) {
    priceBgn = Number(bgnMatch[1].replace(/[^\d]/g, "")) || undefined;
    if (!priceEur && priceBgn) {
      priceEur = Math.round(priceBgn / 1.95583);
    }
  }
  if (priceEur > 0) {
    priceText = `${priceEur.toLocaleString("bg-BG").replace(/,/g, " ")} €`;
  } else if (priceBgn && priceBgn > 0) {
    priceText = `${priceBgn.toLocaleString("bg-BG").replace(/,/g, " ")} лв.`;
  }

  // Spec dictionary from modern `div.item` label-value pairs or `.dilarData`
  const specMap: Record<string, string> = {};
  $("div.item").each((_, el) => {
    const kids = $(el).children("div");
    if (kids.length >= 2) {
      const k = $(kids[0]).text().replace(/\[[^\]]*\]/g, "").replace(/[:\s]+/g, " ").trim();
      const v = $(kids[1]).text().replace(/\s+/g, " ").trim();
      if (k && v && k.length < 40) specMap[k.toLowerCase()] = v;
    }
  });

  const parts = title.split(/\s+/);
  const make = parts[0] || "Автомобил";
  const model = parts.slice(1, 3).join(" ") || "";

  const yearStr = specMap["дата на производство"] || specMap["година"] || fullText;
  const yearM = yearStr.match(/\b(19[89]\d|20[0-3]\d)\b/);
  const year = yearM ? Number(yearM[1]) : 0;

  const powerStr = specMap["мощност"] || fullText;
  const powerM = powerStr.match(/(\d{2,4})\s*(?:к\.?\s*с\.?|hp)/i) || (specMap["мощност"] || "").match(/(\d{2,4})/);
  const powerHp = powerM ? Number(powerM[1]) : 0;

  const ccStr = specMap["кубатура"] || specMap["обем"] || fullText;
  const ccM =
    ccStr.match(/(\d{3,4})\s*(?:куб|см|cc)/i) ||
    (specMap["кубатура"] || "").match(/(\d{3,4})/);
  let displacementCc = ccM ? Number(ccM[1]) : 0;
  if (!displacementCc) {
    const litM = title.match(/\b([1-6])\.([0-9])\b/);
    if (litM) displacementCc = Number(`${litM[1]}${litM[2]}00`);
  }

  const kmStr = specMap["пробег"] || fullText;
  const kmM = kmStr.match(/([\d\s]{3,9})\s*км/i) || (specMap["пробег"] || "").match(/([\d\s]{3,9})/);
  const mileageKm = kmM ? Number(kmM[1].replace(/\s+/g, "")) || 0 : 0;

  const fuelRaw = (specMap["двигател"] || specMap["гориво"] || fullText).toLowerCase();
  const fuel = fuelRaw.includes("дизел")
    ? "Дизелов"
    : fuelRaw.includes("хибрид")
      ? "Хибриден"
      : fuelRaw.includes("електр")
        ? "Електрически"
        : fuelRaw.includes("газ")
          ? "Газ / Бензин"
          : "Бензинов";

  const transRaw = (specMap["скоростна кутия"] || fullText).toLowerCase();
  const transmission = transRaw.includes("ръчн") ? "Ръчна" : "Автоматична";

  const bodyType = specMap["категория"] || (/джип|suv|q7|sq7|x5|x6|gl|gle|gls|evoque|f-pace/i.test(title) ? "Джип / SUV" : "Седан");
  const color = specMap["цвят"] || "";
  const euroStandard = specMap["евростандарт"] || "";

  // Extras
  const extrasSet = new Set<string>();
  $(".extri li, .extra_cat li, .check_extra, .extras li, ul.extri span").each((_, el) => {
    const txt = $(el).text().replace(/\s+/g, " ").trim();
    if (txt && txt.length >= 2 && txt.length <= 70) extrasSet.add(txt);
  });
  // Also extract slash-separated feature highlights from title (e.g. "Competition/Exclusive/Side Assist/Bose/Панорама")
  for (const token of title.split("/").slice(1)) {
    const clean = token.trim();
    if (clean.length >= 2 && clean.length <= 45) extrasSet.add(clean);
  }

  // Full text description
  let description =
    $("div.moreInfo div.text").first().text().trim() ||
    $("div.moreInfo").first().text().replace(/^\s*Допълнителна\s+информация\s*/i, "").trim() ||
    $("div.description, [id*='More']").first().text().trim();
  description = description.replace(/\n{3,}/g, "\n\n").trim();

  const extras = Array.from(extrasSet);
  const { exteriorExtras, interiorExtras } = categorizeExtras(extras);
  const photoUrls = extractHighResMobileBgGallery($, idMatch ? idMatch[1] : undefined);

  const galleryAnalysis = await classifyCarGalleryPhotos(photoUrls, {
    referer: "https://isautovarna.mobile.bg/",
  });

  const specs: CarTechnicalSpecs = {
    make,
    model,
    year,
    fuel,
    powerHp,
    displacementCc,
    transmission,
    bodyType,
    mileageKm,
    color,
    euroStandard,
    city: "Варна",
  };

  return {
    id: `mobilebg_${externalId}`,
    externalId,
    source: "mobile_bg",
    sourceUrl: url,
    mobileBgUrl: url,
    title,
    priceText,
    priceEur,
    priceBgn,
    specs,
    extras,
    exteriorExtras,
    interiorExtras,
    description: description || `${title} — наличен в Автокъща IS AUTO Варна.`,
    dealerName: "Автокъща IS AUTO Варна",
    dealerCity: "Варна",
    dealerAddress: "гр. Варна, Бизнес Парк Варна, сграда B6",
    dealerPhone: "0899 266 666",
    photos: galleryAnalysis.photos,
    isOutdoorDaylight: galleryAnalysis.isOutdoorDaylight,
    outdoorConfidence: galleryAnalysis.outdoorConfidence,
    outdoorSummary: galleryAnalysis.outdoorSummary,
    carSignature: buildCanonicalCarSignature({
      make,
      model,
      title,
      year,
      powerHp,
      mileageKm,
      priceEur,
    }),
    scannedAt: Date.now(),
  };
}

/**
 * Parses an official IS AUTO listing page (`https://isauto.net/avtomobili-i-djipove/<slug>`)
 * synced with IS AUTO's inventory when direct `mobile.bg` access is geo-restricted outside Bulgaria.
 */
async function parseIsAutoOfficialDetailHtml(
  html: string,
  url: string,
): Promise<CarListing | null> {
  const mainHtml = html.split("Подобни")[0];
  const $ = cheerio.load(mainHtml);

  const idMatch = url.match(/-(\d+)$/);
  const externalId = idMatch ? `isauto_${idMatch[1]}` : `isauto_${Date.now()}`;

  const title =
    $("h1").first().text().replace(/\s+/g, " ").trim() ||
    $("title").first().text().replace(/\s+/g, " ").trim();
  if (!title) return null;

  // Price & VAT note
  const bodyLines = mainHtml
    .replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, "\n")
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);

  let priceEur = 0;
  let vatNote = "";
  for (let i = 0; i < Math.min(80, bodyLines.length); i++) {
    if (bodyLines[i] === "€" && i > 0 && /^[\d\s.,]{3,10}$/.test(bodyLines[i - 1])) {
      priceEur = Number(bodyLines[i - 1].replace(/[^\d]/g, "")) || 0;
      if (bodyLines[i + 1]?.startsWith("/")) {
        vatNote = bodyLines[i + 1].replace(/^\/|\/$/g, "").trim();
      }
      break;
    }
  }
  const priceText =
    priceEur > 0
      ? `${priceEur.toLocaleString("bg-BG").replace(/,/g, " ")} €`
      : "По запитване";

  // Technical specs table pairs
  const findAfterLabel = (label: string): string => {
    const idx = bodyLines.findIndex((l) => l.toLowerCase().startsWith(label.toLowerCase()));
    if (idx >= 0 && idx + 1 < bodyLines.length) {
      return bodyLines[idx + 1];
    }
    return "";
  };

  const make = findAfterLabel("Марка:") || title.split(/\s+/)[0] || "Автомобил";
  const model = findAfterLabel("Модел:") || title.split(/\s+/).slice(1, 3).join(" ");
  const bodyType = findAfterLabel("Купе:") || "Седан";
  const fuel = findAfterLabel("Тип двигател:") || "Дизелов";
  const transmission = findAfterLabel("Скоростна кутия:") || "Автоматична";
  const mileageKm = Number(findAfterLabel("Пробег:").replace(/[^\d]/g, "")) || 0;
  const year = Number(findAfterLabel("Година:").replace(/[^\d]/g, "")) || 0;
  const powerHp = Number(findAfterLabel("Мощност:").replace(/[^\d]/g, "")) || 0;
  const color = findAfterLabel("Цвят:") || "";

  let displacementCc = 0;
  const litM = title.match(/\b([1-6])\.([0-9])\b/);
  if (litM) displacementCc = Number(`${litM[1]}${litM[2]}00`);

  // Description & extras
  const descIdx = bodyLines.findIndex((l) => l === "Описание");
  const endDescIdx = bodyLines.findIndex(
    (l, idx) => idx > descIdx && (l === "Изпратете запитване" || l === "Шоурум - София"),
  );
  const rawDescLines =
    descIdx >= 0
      ? bodyLines.slice(descIdx + 1, endDescIdx > descIdx ? endDescIdx : descIdx + 45)
      : [];
  const description = rawDescLines.join("\n").trim();

  // Extract rich extras from slash-tokens in title AND comma/tab-separated equipment lines in description
  const extrasSet = new Set<string>();
  for (const tok of title.split("/").slice(1)) {
    const clean = tok.trim();
    if (clean.length >= 2 && clean.length <= 48) extrasSet.add(clean);
  }
  for (const line of rawDescLines) {
    if (/^(наличен|допълнително оборудване|лизинг!|добавяне)/i.test(line)) continue;
    // Handle coded option lines like "413\tПанорамен плъзгащ се стъклен покрив"
    const tabMatch = line.match(/^[A-Z0-9]{2,5}\s+(.{4,75})$/);
    if (tabMatch) {
      extrasSet.add(tabMatch[1].trim());
      continue;
    }
    // Handle comma-separated equipment lists
    if (line.includes(",") && line.length > 30) {
      for (const part of line.split(",")) {
        const p = part.trim();
        if (p.length >= 4 && p.length <= 68 && !/08\d{7,9}|info@/i.test(p)) {
          extrasSet.add(p);
        }
      }
    }
  }

  const extras = Array.from(extrasSet).slice(0, 35);
  const { exteriorExtras, interiorExtras } = categorizeExtras(extras);

  // Full-resolution gallery URLs (exclude v800x800- and v1080x1080- thumbnails)
  const rawPhotoMatches = mainHtml.match(/\/uploads\/itemphoto\/[^"'\s>]+/g) || [];
  const fullResUrls: string[] = [];
  const seenDirs = new Set<string>();

  for (const p of rawPhotoMatches) {
    if (p.includes("/v800x800-") || p.includes("/v1080x1080-")) continue;
    const dirKey = p.split("/image/")[0];
    if (!seenDirs.has(dirKey)) {
      seenDirs.add(dirKey);
      fullResUrls.push(`https://isauto.net${p}`);
    }
  }

  // Fallback if only v1080x1080 URLs exist
  if (fullResUrls.length === 0) {
    for (const p of rawPhotoMatches) {
      if (!p.includes("/v1080x1080-")) continue;
      const dirKey = p.split("/image/")[0];
      if (!seenDirs.has(dirKey)) {
        seenDirs.add(dirKey);
        fullResUrls.push(`https://isauto.net${p}`);
      }
    }
  }

  const galleryAnalysis = await classifyCarGalleryPhotos(fullResUrls, {
    referer: "https://isauto.net/",
  });

  const specs: CarTechnicalSpecs = {
    make,
    model,
    year,
    fuel,
    powerHp,
    displacementCc,
    transmission,
    bodyType,
    mileageKm,
    color,
    euroStandard: year >= 2015 ? "Евро 6" : year >= 2010 ? "Евро 5" : "",
    city: "Варна",
  };

  return {
    id: externalId,
    externalId,
    source: "isauto_official_sync",
    sourceUrl: url,
    mobileBgUrl: "https://isautovarna.mobile.bg",
    title,
    priceText,
    priceEur,
    vatNote,
    specs,
    extras,
    exteriorExtras,
    interiorExtras,
    description: description || `${title} — Автокъща IS AUTO Варна.`,
    dealerName: "Автокъща IS AUTO Варна",
    dealerCity: "Варна",
    dealerAddress: "гр. Варна, Бизнес Парк Варна, сграда B6",
    dealerPhone: "0899 266 666",
    photos: galleryAnalysis.photos,
    isOutdoorDaylight: galleryAnalysis.isOutdoorDaylight,
    outdoorConfidence: galleryAnalysis.outdoorConfidence,
    outdoorSummary: galleryAnalysis.outdoorSummary,
    carSignature: buildCanonicalCarSignature({
      make,
      model,
      title,
      year,
      powerHp,
      mileageKm,
      priceEur,
    }),
    scannedAt: Date.now(),
  };
}

/**
 * Primary Scanner:
 * 1. Connects to `https://isautovarna.mobile.bg` (crawling paginated `/obiavi/avtomobili-dzhipove` pages).
 * 2. If `mobile.bg` returns Cloudflare HTTP 403 geo-block ("В момента изпитваме технически затруднения")
 *    on a non-Bulgarian cloud server IP, transparently syncs from IS AUTO's official inventory (`https://isauto.net/avtomobili-i-djipove`),
 *    rapidly pre-screening hero thumbnails to capture both Outdoor Daylight IS AUTO Varna cars and sample Indoor/Shed cars for filter diagnostics.
 */
export async function scanIsAutoInventory(options?: {
  dealerUrl?: string;
  proxyUrl?: string;
  maxCars?: number;
  onProgress?: (msg: string, pct: number) => void;
}): Promise<{ cars: CarListing[]; diagnostics: ScanDiagnostics }> {
  const startedAt = Date.now();
  const dealerUrl = (options?.dealerUrl || "https://isautovarna.mobile.bg").replace(/\/+$/, "");
  const maxCars = Math.min(40, Math.max(4, options?.maxCars || 16));
  const report = (msg: string, pct: number) => options?.onProgress?.(msg, pct);

  report(`Свързване към ${dealerUrl}...`, 5);

  let mobileBgDirectStatus: ScanDiagnostics["mobileBgDirectStatus"] = "not_tried";
  let mobileBgStatusDetail = "";
  const mobileBgListingUrls: string[] = [];

  // Step 1: Attempt direct (or user-proxied) scan of isautovarna.mobile.bg
  try {
    const pagesToCheck = [
      `${dealerUrl}/obiavi/avtomobili-dzhipove`,
      dealerUrl,
      `${dealerUrl}/obiavi/avtomobili-dzhipove/p-2`,
      `${dealerUrl}/obiavi/avtomobili-dzhipove/p-3`,
    ];

    for (const pageUrl of pagesToCheck) {
      const { status, html } = await fetchHtmlWithOptionalProxy(pageUrl, options?.proxyUrl);
      if (status === 403 || html.includes("технически затруднения")) {
        mobileBgDirectStatus = "geo_blocked_403";
        mobileBgStatusDetail =
          "isautovarna.mobile.bg върна Cloudflare HTTP 403 за не-български сървърен IP адрес. Автоматично активирана синхронизация от официалния каталог на Автокъща IS AUTO (isauto.net) + поддръжка на BG прокси / директен HTML импорт.";
        break;
      }

      if (status >= 200 && status < 400 && html.length > 2500) {
        mobileBgDirectStatus = "ok";
        mobileBgStatusDetail = "Директна връзка с isautovarna.mobile.bg е активна.";
        const $ = cheerio.load(html);
        $("a[href*='obiava-'], a[href*='act=3&adv=']").each((_, a) => {
          let href = $(a).attr("href") || "";
          if (!href) return;
          if (href.startsWith("//")) href = "https:" + href;
          else if (href.startsWith("/")) href = "https://www.mobile.bg" + href;
          if (!mobileBgListingUrls.includes(href)) {
            mobileBgListingUrls.push(href);
          }
        });
      }
      if (mobileBgListingUrls.length >= maxCars) break;
    }
  } catch (err: any) {
    mobileBgDirectStatus = "network_error";
    mobileBgStatusDetail = `Грешка при достъп до mobile.bg: ${err?.message || err}`;
  }

  const scannedCars: CarListing[] = [];
  let totalCandidatesFound = 0;
  let activeSourceUsed: ScanDiagnostics["activeSourceUsed"] = "mobile_bg";

  if (mobileBgDirectStatus === "ok" && mobileBgListingUrls.length > 0) {
    totalCandidatesFound = mobileBgListingUrls.length;
    const targets = mobileBgListingUrls.slice(0, maxCars);
    for (let i = 0; i < targets.length; i++) {
      report(
        `Сканиране на обява ${i + 1}/${targets.length} от isautovarna.mobile.bg...`,
        15 + Math.round(((i + 1) / targets.length) * 80),
      );
      try {
        const { status, html } = await fetchHtmlWithOptionalProxy(targets[i], options?.proxyUrl);
        if (status >= 200 && status < 400 && !html.includes("технически затруднения")) {
          const car = await parseMobileBgDetailHtml(html, targets[i]);
          if (car && car.photos.length > 0) {
            scannedCars.push(car);
          }
        }
        await new Promise((r) => setTimeout(r, 220));
      } catch {
        // Continue with next listing
      }
    }
  } else {
    // Official IS AUTO live catalog sync (https://isauto.net/avtomobili-i-djipove)
    activeSourceUsed = "isauto_official_sync";
    report("Извличане на актуалните налични автомобили от официалния каталог на IS AUTO...", 14);
    const { html: indexHtml } = await fetchHtmlWithOptionalProxy(
      "https://isauto.net/avtomobili-i-djipove",
    );
    const $ = cheerio.load(indexHtml);

    const candidates: Array<{ slugUrl: string; heroImgUrl: string; title: string }> = [];
    const seenUrls = new Set<string>();

    $("div.vehicle__container--single").each((_, card) => {
      const link = $(card).find("a[href*='/avtomobili-i-djipove/']").first().attr("href") || "";
      const img =
        $(card).find("img[data-image-source]").attr("data-image-source") ||
        $(card).find("img").attr("src") ||
        "";
      const title = $(card).find("h3").text().replace(/\s+/g, " ").trim();
      if (!link || seenUrls.has(link)) return;
      seenUrls.add(link);
      const fullLink = link.startsWith("http") ? link : `https://isauto.net${link}`;
      const fullImg = img.startsWith("http") ? img : img ? `https://isauto.net${img}` : "";
      candidates.push({ slugUrl: fullLink, heroImgUrl: fullImg, title });
    });

    totalCandidatesFound = candidates.length;

    // Sample across the inventory (including recent Varna outdoor arrivals + diverse models) and fast-screen hero photos
    const probePool = candidates.slice(0, Math.min(candidates.length, 65));
    const outdoorCandidates: string[] = [];
    const indoorSampleCandidates: string[] = [];

    report(`Бърз визуален анализ на главните снимки (Outdoor Daylight филтър)...`, 24);

    const probeBatch = 5;
    for (let i = 0; i < probePool.length; i += probeBatch) {
      if (outdoorCandidates.length >= Math.max(10, maxCars - 4) && indoorSampleCandidates.length >= 4) {
        break;
      }
      const slice = probePool.slice(i, i + probeBatch);
      const results = await Promise.all(
        slice.map(async (c) => {
          if (!c.heroImgUrl) return { url: c.slugUrl, isOutdoor: false };
          try {
            const { buffer } = await fetchAndCachePhoto(c.heroImgUrl, "https://isauto.net/");
            const m = await extractPhotoMetrics(buffer);
            const likelyOutdoor =
              m.topBrightGlarePct < 7.5 &&
              m.botLuma >= 96 &&
              m.topYellowLedPct < 3.5 &&
              (m.topBlueMinusRed >= 8.0 || m.topGreenFoliagePct >= 6.0 || m.plateWhitePx >= 10);
            return { url: c.slugUrl, isOutdoor: likelyOutdoor };
          } catch {
            return { url: c.slugUrl, isOutdoor: false };
          }
        }),
      );
      for (const r of results) {
        if (r.isOutdoor) {
          outdoorCandidates.push(r.url);
        } else if (indoorSampleCandidates.length < 4) {
          indoorSampleCandidates.push(r.url);
        }
      }
    }

    const finalTargets = [
      ...outdoorCandidates.slice(0, Math.max(8, maxCars - 3)),
      ...indoorSampleCandidates.slice(0, 3),
    ].slice(0, maxCars);

    for (let i = 0; i < finalTargets.length; i++) {
      report(
        `Извличане на детайли и класифициране на снимки (${i + 1}/${finalTargets.length})...`,
        32 + Math.round(((i + 1) / Math.max(1, finalTargets.length)) * 64),
      );
      try {
        const { status, html } = await fetchHtmlWithOptionalProxy(finalTargets[i]);
        if (status >= 200 && status < 400) {
          const car = await parseIsAutoOfficialDetailHtml(html, finalTargets[i]);
          if (car && car.photos.length >= 3) {
            scannedCars.push(car);
          }
        }
        await new Promise((r) => setTimeout(r, 240));
      } catch {
        // Continue politely
      }
    }
  }

  // Sort outdoor daylight cars first by confidence, then indoor cars
  scannedCars.sort((a, b) => {
    if (a.isOutdoorDaylight !== b.isOutdoorDaylight) {
      return a.isOutdoorDaylight ? -1 : 1;
    }
    return b.outdoorConfidence - a.outdoorConfidence;
  });

  // Preserve any manually imported listings from previous state
  const prevInventory = await readInventory();
  const manualCars = prevInventory.filter(
    (c) => c.source === "manual_import" && !scannedCars.some((s) => s.id === c.id),
  );
  const merged = [...manualCars, ...scannedCars];
  await saveInventory(merged);

  const outdoorSelectedCount = scannedCars.filter((c) => c.isOutdoorDaylight).length;
  const indoorRejectedCount = scannedCars.length - outdoorSelectedCount;

  const diagnostics: ScanDiagnostics = {
    startedAt,
    finishedAt: Date.now(),
    primaryTarget: dealerUrl,
    mobileBgDirectStatus,
    mobileBgStatusDetail,
    activeSourceUsed,
    totalCandidatesFound,
    totalAnalyzed: scannedCars.length,
    outdoorSelectedCount,
    indoorRejectedCount,
  };
  await saveScanDiagnostics(diagnostics);

  const ledger = await readPublishedLedger();
  const hydrated = merged.map((c) => ({
    ...c,
    publishedInfo: findPublishedRecordForCar(c, ledger),
  }));

  report("Сканирането завърши успешно!", 100);
  return { cars: hydrated, diagnostics };
}

/**
 * Allows direct import of a single mobile.bg URL or raw pasted mobile.bg HTML page from the user's browser.
 */
export async function importSingleListing(params: {
  url?: string;
  html?: string;
  proxyUrl?: string;
}): Promise<CarListing> {
  let html = (params.html || "").trim();
  const url = (params.url || "https://isautovarna.mobile.bg/manual-import").trim();

  if (!html) {
    if (!params.url) {
      throw new Error("Поставете линк към обява или HTML кода на страницата от mobile.bg.");
    }
    const fetched = await fetchHtmlWithOptionalProxy(url, params.proxyUrl);
    if (fetched.status === 403 || fetched.html.includes("технически затруднения")) {
      throw new Error(
        "Сървърът получи HTTP 403 от mobile.bg (гео-ограничение за чуждестранни сървъри). Отворете обявата във Вашия браузър, натиснете Ctrl+U (View Source) и поставете HTML кода директно в полето по-долу, или задайте българско прокси в Настройки.",
      );
    }
    html = fetched.html;
  }

  let car: CarListing | null = null;
  if (url.includes("isauto.net") && !html.includes("mobile.bg")) {
    car = await parseIsAutoOfficialDetailHtml(html, url);
  } else {
    car = await parseMobileBgDetailHtml(html, url);
  }

  if (!car || car.photos.length === 0) {
    throw new Error("Не бяха открити валидни данни и снимки за автомобил в подадената страница.");
  }

  car.source = params.html ? "manual_import" : car.source;

  const existing = await readInventory();
  const filtered = existing.filter((c) => c.id !== car!.id);
  await saveInventory([car, ...filtered]);

  return car;
}
