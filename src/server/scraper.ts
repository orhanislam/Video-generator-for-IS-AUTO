import * as cheerio from "cheerio";
import { HttpsProxyAgent } from "https-proxy-agent";
import http from "http";
import https from "https";
import type {
  CarListing,
  CarTechnicalSpecs,
  ScanDiagnostics,
  ScreenedListingRecord,
} from "../shared/types.js";
import {
  classifyCarGalleryPhotos,
  classifyNoTentCanopyBuffer,
  fetchAndCachePhoto,
} from "./photo-classifier.js";
import {
  buildCanonicalCarSignature,
  readInventory,
  readPublishedLedger,
  readSettings,
  findPublishedRecordForCar,
  saveInventory,
  saveScanDiagnostics,
  updateInventoryAtomic,
} from "./storage.js";

import { categorizeExtras } from "../shared/script-sync.js";
import {
  buildUpdatedPriceHistory,
  formatPriceEurBg,
  formatSofiaDateTime,
  getCalendarDaysAgoSofia,
  MIN_CONFIRMED_PRICE_CHANGE_EUR,
  parseBulgarianListingDate,
  parseListingPriceEur,
} from "../shared/price-tracker.js";
import {
  assertSafeExternalHttpUrl,
  assertSafeExternalHttpUrlWithDns,
  readBoundedResponseBuffer,
} from "./security.js";
export { categorizeExtras };

export interface IsAutoCatalogCard {
  index: number;
  pageNumber: number;
  externalId: string;
  slugUrl: string;
  heroImgUrl: string;
  title: string;
  priceEur?: number;
  listingDateText?: string;
  listingUpdatedAt?: number;
  listingUpdatedLabel?: string;
}

export function extractIsAutoExternalId(url: string): string {
  const clean = String(url || "").split("?")[0].replace(/\/+$/, "");
  const m = clean.match(/-(\d+)$/) || clean.match(/\/(\d+)$/);
  if (m) return `isauto_${m[1]}`;
  const slug = clean.split("/").pop() || String(Date.now());
  return `isauto_${slug.slice(-24).replace(/[^a-z0-9_-]/gi, "_")}`;
}

export function extractMobileBgCanonicalId(url: string): string {
  const m = String(url || "").match(/obiava-(\d{14,18})/i) || String(url || "").match(/adv=(\d{14,18})/i);
  return m ? `mobilebg_${m[1]}` : `mobilebg_${Date.now()}`;
}

/**
 * Extracts the canonical 15–18 digit `mobile.bg` ad ID from any `mobile.bg` URL, `mobilebg_<id>`, or `focus.bg/mobile/photosorg/.../<id>_<code>.webp` photo URL/key.
 */
export function extract17DigitMobileId(value?: string): string {
  const m = String(value || "").match(/(\d{15,18})(?:_[a-z0-9]+|(?![0-9]))/i);
  return m ? m[1] : "";
}

/**
 * Extracts a CDN-independent canonical photo key from a `focus.bg`, `mobile.bg`, `bazar.bg`, or `isauto.net` photo URL.
 * Immune to CDN host rotation (`cdn1`/`cdn2`/`mobistatic1..4`), `/big1/` resolution upgrades, or thumbnail size prefixes.
 */
export function extractCanonicalPhotoKey(url?: string): string {
  const raw = String(url || "").trim().split("?")[0].split("#")[0];
  if (!raw) return "";
  const file = raw.split("/").pop()?.toLowerCase() || "";
  if (!file || /(logo|icon|avatar|banner|placeholder|nophoto|houseslogos|housespicts)/i.test(file)) {
    return "";
  }
  return file.replace(/^v\d+x\d+-/i, "");
}

/**
 * Builds an order-preserving gallery photo fingerprint from all photo URLs of a listing
 * so adding, removing, replacing, or reordering any photo (e.g. СЪС шатра -> БЕЗ шатра) is immediately detected.
 */
export function buildGalleryPhotoFingerprint(urls: readonly string[]): string {
  return urls
    .map((u) => extractCanonicalPhotoKey(u))
    .filter(Boolean)
    .join("|");
}

/**
 * Extracts all car listing URLs, cover photo URLs, and detects the highest pagination page number (`/p-N`)
 * from a `mobile.bg` dealer listing page.
 */
export function extractMobileBgListingUrlsAndMaxPage(
  html: string,
  dealerHost?: string,
): {
  listingUrls: string[];
  heroImgByUrl: Record<string, string>;
  maxPageDetected: number;
} {
  const $ = cheerio.load(html);
  const listingUrls: string[] = [];
  const heroImgByUrl: Record<string, string> = {};
  const seen = new Set<string>();
  let maxPageDetected = 1;
  const cleanDealerHost = (dealerHost || "").trim().toLowerCase();
  const enforceDealerSubdomain =
    cleanDealerHost.endsWith(".mobile.bg") && cleanDealerHost !== "www.mobile.bg";

  // Pre-index exact first `focus.bg/mobile/photosorg/.../<17digitId>_<code>.webp` cover URL per 17-digit ad ID
  const firstPhotoByMob17 = new Map<string, string>();
  const photoMatches =
    html.match(/(?:https?:)?\/\/[^"'\s<>]+focus\.bg\/mobile\/photosorg\/[^"'\s<>]+\.(?:webp|jpg|jpeg|pic)/gi) ||
    [];
  for (const rawMatch of photoMatches) {
    const mob17 = extract17DigitMobileId(rawMatch);
    if (!mob17 || firstPhotoByMob17.has(mob17)) continue;
    const full = rawMatch.startsWith("//") ? `https:${rawMatch}` : rawMatch;
    const upgraded = full.replace(
      /(\/mobile\/photosorg\/\d+\/\d+\/)(?!big\d*\/)([^/?#]+\.(?:webp|jpg|jpeg|pic))/i,
      "$1big1/$2",
    );
    firstPhotoByMob17.set(mob17, upgraded);
  }

  $("a[href*='obiava-'], a[href*='act=3&adv=']").each((_, a) => {
    let href = $(a).attr("href") || "";
    if (!href) return;
    if (href.startsWith("//")) href = "https:" + href;
    else if (href.startsWith("/")) {
      href = `https://${enforceDealerSubdomain ? cleanDealerHost : "www.mobile.bg"}${href}`;
    }
    if (enforceDealerSubdomain) {
      try {
        if (new URL(href).hostname.toLowerCase() !== cleanDealerHost) return;
      } catch {
        return;
      }
    }
    const cleanKey = href.split("#")[0];
    if (!seen.has(cleanKey)) {
      seen.add(cleanKey);
      listingUrls.push(cleanKey);
    }
    if (!heroImgByUrl[cleanKey]) {
      const mob17 = extract17DigitMobileId(cleanKey);
      const indexedPhoto = mob17 ? firstPhotoByMob17.get(mob17) : undefined;
      if (indexedPhoto) {
        heroImgByUrl[cleanKey] = indexedPhoto;
      } else {
        const imgNode =
          $(a).find("img").first().length > 0
            ? $(a).find("img").first()
            : $(a).closest(".item, .ads2023, tr, article, div").find("img").first();
        let imgRaw = imgNode.attr("data-src") || imgNode.attr("src") || "";
        if (imgRaw.startsWith("//")) imgRaw = "https:" + imgRaw;
        else if (imgRaw.startsWith("/")) imgRaw = "https://www.mobile.bg" + imgRaw;
        if (imgRaw && /(focus\.bg|mobile\.bg)/i.test(imgRaw) && extractCanonicalPhotoKey(imgRaw)) {
          heroImgByUrl[cleanKey] = imgRaw;
        }
      }
    }
  });

  $("a[href*='/p-'], a[href*='page=']").each((_, a) => {
    const href = $(a).attr("href") || "";
    const m = href.match(/\/p-(\d+)/i) || href.match(/[?&]page=(\d+)/i);
    if (m) {
      const p = Number(m[1]);
      if (Number.isFinite(p) && p > maxPageDetected && p <= 200) {
        maxPageDetected = p;
      }
    }
  });

  return { listingUrls, heroImgByUrl, maxPageDetected };
}

/**
 * Extracts ALL car cards from `isauto.net/avtomobili-i-djipove` and slices them into
 * explicit catalog pages matching the site's `data-items-per-page` pagination structure (12 cars/page).
 */
export function extractIsAutoCatalogPages(
  html: string,
  defaultPerPage = 12,
): {
  cards: IsAutoCatalogCard[];
  itemsPerPage: number;
  totalPages: number;
  pages: IsAutoCatalogCard[][];
} {
  const $ = cheerio.load(html);
  const perPageAttr = Number(
    $("[data-items-per-page]").first().attr("data-items-per-page") || defaultPerPage,
  );
  const itemsPerPage = Number.isFinite(perPageAttr) && perPageAttr >= 4 && perPageAttr <= 60
    ? perPageAttr
    : defaultPerPage;

  const cards: IsAutoCatalogCard[] = [];
  const seenIds = new Set<string>();

  $("div.vehicle__container--single").each((_, card) => {
    const link = $(card).find("a[href*='/avtomobili-i-djipove/']").first().attr("href") || "";
    if (!link) return;
    const fullLink = link.startsWith("http") ? link : `https://isauto.net${link}`;
    const externalId = extractIsAutoExternalId(fullLink);
    if (seenIds.has(externalId)) return;
    seenIds.add(externalId);

    const img =
      $(card).find("img[data-image-source]").attr("data-image-source") ||
      $(card).find("img").attr("src") ||
      "";
    const fullImg = img.startsWith("http") ? img : img ? `https://isauto.net${img}` : "";
    const title = $(card).find("h3").text().replace(/\s+/g, " ").trim();
    const cardPriceMatch = $(card).text().replace(/\s+/g, " ").match(/(\d[\d\s.,]{2,11})\s*(?:€|EUR)/i);
    const priceEur = cardPriceMatch ? parseListingPriceEur(cardPriceMatch[0]) : 0;
    const index = cards.length;
    const pageNumber = Math.floor(index / itemsPerPage) + 1;

    cards.push({
      index,
      pageNumber,
      externalId,
      slugUrl: fullLink,
      heroImgUrl: fullImg,
      title,
      priceEur: priceEur || undefined,
    });
  });

  const pages: IsAutoCatalogCard[][] = [];
  for (let i = 0; i < cards.length; i += itemsPerPage) {
    pages.push(cards.slice(i, i + itemsPerPage));
  }

  return {
    cards,
    itemsPerPage,
    totalPages: pages.length,
    pages,
  };
}

const NON_CAR_LISTING_RE =
  /(?:^|[\s/,-])(лодка|надуваема\s+лодка|яхта|моторна\s+яхта|камион|влекач|багер|трактор|скутер|мотоциклет|джет|ремарке|автовоз|самосвал|iveco\s+stralis|man\s+tgs|liebherr|aquabat|pershing)(?:$|[\s/,-])/i;

export function isNonCarListingTitle(title: string): boolean {
  return NON_CAR_LISTING_RE.test(String(title || "").trim());
}

export function normalizeCarTitleDedupKey(title: string): string {
  return String(title || "")
    .toLowerCase()
    .replace(/mercedes[\s-]*benz/g, "mercedes")
    .replace(/land[\s-]*rover[\s-]*range[\s-]*rover/g, "rangerover")
    .replace(/[^a-zа-я0-9]+/gi, "");
}

/**
 * Checks whether two car titles refer to the exact same listing across `isauto.net` and `bazar.bg`
 * (allowing bazar.bg's ~60-char right-truncation, while NEVER colliding distinct trims/options).
 */
export function titlesMatchUnambiguously(titleA: string, titleB: string): boolean {
  const a = normalizeCarTitleDedupKey(titleA);
  const b = normalizeCarTitleDedupKey(titleB);
  const minLen = Math.min(a.length, b.length);
  if (minLen < 18) return a.length > 0 && a === b;
  return a === b || a.startsWith(b) || b.startsWith(a);
}

export function extractBazarBgExternalId(url: string): string {
  const m = String(url || "").match(/obiava-(\d+)/i);
  return m ? `bazar_${m[1]}` : `bazar_${Date.now()}`;
}

/**
 * Extracts all passenger car / SUV listing cards (including live EUR price and update date)
 * and detects max pagination page (`?page=N`) from IS AUTO Varna's official mobile.bg mirror (`https://isautovarna.bazar.bg`).
 */
export function extractBazarBgPageCards(
  html: string,
  pageNumber = 1,
): {
  cards: IsAutoCatalogCard[];
  maxPageDetected: number;
} {
  const $ = cheerio.load(html);
  const cards: IsAutoCatalogCard[] = [];
  const byId = new Map<string, IsAutoCatalogCard>();
  let maxPageDetected = pageNumber;
  const nowMs = Date.now();

  $("a[href*='page=']").each((_, el) => {
    const href = $(el).attr("href") || "";
    const m = href.match(/[?&]page=(\d+)/i);
    if (m) {
      const p = Number(m[1]);
      if (Number.isFinite(p) && p > maxPageDetected && p <= 80) {
        maxPageDetected = p;
      }
    }
  });

  // First extract structured price + date metadata from each .listItemContainer wrapper
  const metaById = new Map<
    string,
    { priceEur?: number; listingDateText?: string; listingUpdatedAt?: number; listingUpdatedLabel?: string }
  >();
  $(".listItemContainer").each((_, container) => {
    const href = $(container).find("a[href*='/obiava-']").first().attr("href") || "";
    if (!href) return;
    const externalId = extractBazarBgExternalId(href);
    if (!/^bazar_\d+$/.test(externalId) || metaById.has(externalId)) return;

    const priceNode = $(container).find(".price").first().clone();
    priceNode.find("del, s, strike, .old-price, [class*='old'], [class*='lease'], [class*='lizing']").remove();
    const priceRaw = priceNode
      .text()
      .replace(/\b\d[\d\s.,]*\s*(?:€|eur|евро|лв\.?|bgn)\s*\/\s*мес\.?/gi, " ")
      .replace(/\s+/g, " ")
      .trim();
    const priceEur = parseListingPriceEur(priceRaw);
    const dateRaw = $(container).find(".date").first().text().replace(/\s+/g, " ").trim();
    const parsedDate = parseBulgarianListingDate(dateRaw, nowMs);

    metaById.set(externalId, {
      priceEur: priceEur > 0 ? priceEur : undefined,
      listingDateText: dateRaw || undefined,
      listingUpdatedAt: parsedDate?.timestampMs,
      listingUpdatedLabel: parsedDate?.label || dateRaw || undefined,
    });
  });

  $("a[href*='/obiava-']").each((_, el) => {
    let href = $(el).attr("href") || "";
    if (!href) return;
    if (href.startsWith("//")) href = "https:" + href;
    else if (href.startsWith("/")) href = "https://bazar.bg" + href;
    const cleanUrl = href.split("#")[0];
    const externalId = extractBazarBgExternalId(cleanUrl);
    if (!/^bazar_\d+$/.test(externalId)) return;

    const rawTitle = ($(el).attr("title") || $(el).text()).replace(/\s+/g, " ").trim();
    const imgRaw = $(el).find("img").attr("data-src") || $(el).find("img").attr("src") || "";
    const heroImgUrl = imgRaw.startsWith("//")
      ? "https:" + imgRaw
      : imgRaw.startsWith("/")
        ? "https://bazar.bg" + imgRaw
        : imgRaw;

    const existing = byId.get(externalId);
    if (existing) {
      if (!existing.heroImgUrl && heroImgUrl) existing.heroImgUrl = heroImgUrl;
      if (rawTitle.length > existing.title.length && !isNonCarListingTitle(rawTitle)) {
        existing.title = rawTitle;
      }
      return;
    }

    if (rawTitle.length < 5) return;
    if (isNonCarListingTitle(rawTitle)) return;

    const meta = metaById.get(externalId);
    const card: IsAutoCatalogCard = {
      index: cards.length,
      pageNumber,
      externalId,
      slugUrl: cleanUrl,
      heroImgUrl,
      title: rawTitle,
      priceEur: meta?.priceEur,
      listingDateText: meta?.listingDateText,
      listingUpdatedAt: meta?.listingUpdatedAt,
      listingUpdatedLabel: meta?.listingUpdatedLabel,
    };
    byId.set(externalId, card);
    cards.push(card);
  });

  return { cards, maxPageDetected };
}

export function decodeHtmlBuffer(buf: Buffer, contentType = ""): string {
  const ctLow = contentType.toLowerCase();
  if (ctLow.includes("1251")) {
    return new TextDecoder("windows-1251").decode(buf);
  }
  const utf8 = new TextDecoder("utf-8").decode(buf);
  if (ctLow.includes("utf-8") && !utf8.includes("\uFFFD")) {
    return utf8;
  }
  if (
    (/charset=["']?windows-1251/i.test(utf8) && !ctLow.includes("utf-8")) ||
    (utf8.includes("\uFFFD") && !ctLow.includes("utf-8"))
  ) {
    return new TextDecoder("windows-1251").decode(buf);
  }
  return utf8;
}

const MAX_SCRAPER_REDIRECTS = 6;

async function fetchHtmlWithOptionalProxy(
  url: string,
  proxyUrl?: string,
  timeoutMs = 16_000,
  redirectDepth = 0,
): Promise<{ status: number; html: string }> {
  if (redirectDepth > MAX_SCRAPER_REDIRECTS) {
    throw new Error(`Твърде много пренасочвания (>${MAX_SCRAPER_REDIRECTS}) за ${url}`);
  }

  const headers: Record<string, string> = {
    "User-Agent":
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8",
    "Accept-Language": "bg-BG,bg;q=0.95,en-US;q=0.8,en;q=0.7",
    "Upgrade-Insecure-Requests": "1",
  };

  const MAX_HTML_BYTES = 15 * 1024 * 1024;

  if (proxyUrl && proxyUrl.trim()) {
    assertSafeExternalHttpUrl(url, { label: "URL за сканиране" });
    await assertSafeExternalHttpUrlWithDns(proxyUrl.trim(), {
      label: "Proxy URL",
      allowCredentials: true,
    });
    const agent = new HttpsProxyAgent(proxyUrl.trim());
    return new Promise((resolve, reject) => {
      let settled = false;
      const failOnce = (err: unknown) => {
        if (settled) return;
        settled = true;
        reject(err instanceof Error ? err : new Error(String(err)));
      };
      const target = new URL(url);
      const lib = target.protocol === "https:" ? https : http;
      const req = lib.get(
        url,
        {
          headers,
          agent,
          timeout: timeoutMs,
        },
        (res) => {
          res.on("error", failOnce);
          if (
            res.statusCode &&
            res.statusCode >= 300 &&
            res.statusCode < 400 &&
            res.headers.location
          ) {
            res.resume();
            let nextUrl: string;
            try {
              nextUrl = new URL(res.headers.location, url).toString();
            } catch {
              failOnce(new Error(`Невалиден Location header при пренасочване от ${url}`));
              return;
            }
            fetchHtmlWithOptionalProxy(nextUrl, proxyUrl, timeoutMs, redirectDepth + 1).then(
              (val) => {
                if (!settled) {
                  settled = true;
                  resolve(val);
                }
              },
              failOnce,
            );
            return;
          }
          const chunks: Buffer[] = [];
          let totalBytes = 0;
          res.on("data", (c) => {
            if (settled) return;
            const bufChunk = Buffer.from(c);
            totalBytes += bufChunk.byteLength;
            if (totalBytes > MAX_HTML_BYTES) {
              req.destroy();
              res.destroy();
              failOnce(new Error(`HTML отговорът надвишава лимита от 15 MB за ${url}`));
              return;
            }
            chunks.push(bufChunk);
          });
          res.on("end", () => {
            if (settled) return;
            settled = true;
            const buf = Buffer.concat(chunks);
            const html = decodeHtmlBuffer(buf, String(res.headers["content-type"] || ""));
            resolve({ status: res.statusCode || 200, html });
          });
        },
      );
      req.on("error", failOnce);
      req.on("timeout", () => {
        req.destroy(new Error("Request timeout"));
      });
    });
  }

  let currentUrl = url;
  let lastErr: unknown;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      currentUrl = url;
      for (let hop = 0; hop <= MAX_SCRAPER_REDIRECTS; hop++) {
        await assertSafeExternalHttpUrlWithDns(currentUrl, { label: "URL за сканиране" });
        const res = await fetch(currentUrl, {
          headers,
          redirect: "manual",
          signal: AbortSignal.timeout(timeoutMs),
        });
        if (res.status >= 300 && res.status < 400) {
          const loc = res.headers.get("location");
          if (loc) {
            try {
              await res.body?.cancel();
            } catch {}
            if (hop >= MAX_SCRAPER_REDIRECTS) {
              throw new Error(`Твърде много пренасочвания (>${MAX_SCRAPER_REDIRECTS}) за ${url}`);
            }
            try {
              currentUrl = new URL(loc, currentUrl).toString();
            } catch {
              throw new Error(`Невалиден Location header при пренасочване от ${currentUrl}`);
            }
            continue;
          }
        }
        const buf = await readBoundedResponseBuffer(res, MAX_HTML_BYTES, "HTML страница");
        const html = decodeHtmlBuffer(buf, res.headers.get("content-type") || "");
        if (res.status >= 502 && attempt === 0) {
          await new Promise((r) => setTimeout(r, 500));
          break;
        }
        return { status: res.status, html };
      }
    } catch (err) {
      if (err instanceof Error && /Забранен|Непозволен|Невалиден|пренасочвания|надвишава лимита/i.test(err.message)) {
        throw err;
      }
      lastErr = err;
      await new Promise((r) => setTimeout(r, 400));
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error(`Network error fetching ${currentUrl}`);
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
  options?: { geminiApiKey?: string; allowGeminiTieBreaker?: boolean },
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

  // Extract price (EUR and/or BGN) from prioritized price elements (never fall back priceRaw to fullText)
  const priceSelectors = [
    ".Price",
    ".price",
    ".cena",
    "div[class*='Price']",
    "span[class*='Price']",
    "div[class*='price']",
    "span[class*='price']",
  ];
  let priceRaw = "";
  for (const sel of priceSelectors) {
    let matchedText = "";
    $(sel).each((_, el) => {
      if (matchedText) return;
      const txt = $(el).text().replace(/\s+/g, " ").trim();
      if (txt && txt.length <= 160 && parseListingPriceEur(txt) > 0) {
        matchedText = txt;
      }
    });
    if (matchedText) {
      priceRaw = matchedText;
      break;
    }
  }

  let priceEur = priceRaw ? parseListingPriceEur(priceRaw) : 0;
  let priceBgn: number | undefined;
  let priceText = "По договаряне";

  const eurMatch =
    (priceRaw && priceRaw.match(/([\d\s.,]{3,14})\s*(?:€|EUR|евро)/i)) ||
    fullText.match(/Цена[:\s]*([\d\s.,]{3,14})\s*(?:€|EUR|евро)/i);
  const bgnMatch =
    (priceRaw && priceRaw.match(/([\d\s.,]{3,14})\s*лв\.?/i)) ||
    fullText.match(/Цена[:\s]*([\d\s.,]{3,14})\s*лв\.?/i);

  if (!priceEur && eurMatch) {
    priceEur = parseListingPriceEur(`${eurMatch[1]} €`);
  }
  if (bgnMatch) {
    priceBgn = parseListingPriceEur(bgnMatch[1]) || undefined;
    if (!priceEur && priceBgn) {
      priceEur = Math.round(priceBgn / 1.95583);
    }
  }

  // Structured Schema.org JSON-LD fallback (supports both single Offer and Offer[] arrays)
  if (!priceEur) {
    $("script[type='application/ld+json']").each((_, el) => {
      if (priceEur > 0) return;
      try {
        const parsed = JSON.parse($(el).text() || "{}");
        const nodes = Array.isArray(parsed) ? parsed : [parsed];
        for (const node of nodes) {
          const rawOffers = node?.offers;
          const offerList = Array.isArray(rawOffers)
            ? rawOffers
            : rawOffers && typeof rawOffers === "object"
              ? [rawOffers]
              : [];
          const eurOffer = offerList.find(
            (o: any) => String(o?.priceCurrency || "").toUpperCase() === "EUR" && Number(o?.price) > 0,
          );
          const bgnOffer = offerList.find(
            (o: any) => String(o?.priceCurrency || "").toUpperCase() === "BGN" && Number(o?.price) > 0,
          );
          if (eurOffer) {
            priceEur = Math.round(Number(eurOffer.price));
            break;
          } else if (bgnOffer) {
            priceBgn = Math.round(Number(bgnOffer.price));
            priceEur = Math.round(priceBgn / 1.95583);
            break;
          }
        }
      } catch {}
    });
  }

  if (priceEur > 0) {
    priceText = `${priceEur.toLocaleString("bg-BG").replace(/,/g, " ")} €`;
  } else if (priceBgn && priceBgn > 0) {
    priceText = `${priceBgn.toLocaleString("bg-BG").replace(/,/g, " ")} лв.`;
  }

  // Restrict VAT context strictly to price & VAT elements — never scan fullText header filters!
  const vatContext = `${priceRaw} ${$(".price-vat-type-content, .priceInfo, .cena, [class*='vat'], [class*='dds']").text()}`
    .replace(/\s+/g, " ")
    .trim();
  const vatNote = /без\s*ддс|\+\s*ддс/i.test(vatContext)
    ? "Без ДДС"
    : /не\s+се\s+начислява\s*ддс|освободен\s+от\s*ддс/i.test(vatContext)
      ? "Не се начислява ДДС"
      : /цената\s+е\s+с\s+включен\s+ддс|включен\s*ддс|с\s*ддс|вкл\.?\s*ддс/i.test(vatContext)
        ? "С ДДС"
        : "";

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

  const cleanHeadlineTitle = title.split("/")[0].trim() || title;
  const multiWordBrandMatch = cleanHeadlineTitle.match(
    /^(Land\s+Rover|Alfa\s+Romeo|Aston\s+Martin|Rolls[\s-]+Royce|Mercedes[\s-]+Benz|Mercedes[\s-]+AMG|Great\s+Wall)\b/i,
  );
  let make = "Автомобил";
  let model = "";
  if (multiWordBrandMatch) {
    make = multiWordBrandMatch[1].replace(/\s+/g, " ").trim();
    const restParts = cleanHeadlineTitle
      .slice(multiWordBrandMatch[0].length)
      .trim()
      .split(/\s+/)
      .filter(Boolean);
    model = restParts.slice(0, 2).join(" ");
  } else {
    const parts = cleanHeadlineTitle.split(/\s+/).filter(Boolean);
    make = parts[0] || "Автомобил";
    model = parts.slice(1, 3).join(" ") || "";
  }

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
  if (!displacementCc && !/\bID\.\d\b/i.test(title)) {
    const cleanedForLiters = title.replace(/\b(?:Bluetooth|USB|CarPlay|Android|Wi-?Fi|HDMI|Версия|Version)\s*[1-9]\.\d\b/gi, " ");
    const litM = cleanedForLiters.match(/(?<![A-Za-zА-Яа-я.])([1-6])\.([0-9])\b/);
    if (litM) displacementCc = Number(`${litM[1]}${litM[2]}00`);
  }

  const kmStr = specMap["пробег"] || fullText;
  const kmM = kmStr.match(/([\d\s]{3,9})\s*км/i) || (specMap["пробег"] || "").match(/([\d\s]{3,9})/);
  const mileageKm = kmM ? Number(kmM[1].replace(/\s+/g, "")) || 0 : 0;

  const explicitFuelRaw = (specMap["двигател"] || specMap["гориво"] || "").toLowerCase();
  const fallbackFuelText = `${title} ${fullText}`.toLowerCase();
  const detectFuel = (src: string, strictAnchors: boolean): string | null => {
    if (strictAnchors) {
      if (
        /(?:двигател|гориво)[:\s]*дизел|\b(?:bitdi|tdi|cdi|hdi|dci|bluetec)\b|\b(?:[1-6][.,]\d\s*d|\d{2,3}d)\b/iu.test(
          src,
        )
      )
        return "Дизелов";
      if (/(?:двигател|гориво)[:\s]*хибрид|\bхибрид(?:ен)?\b|\bhybrid\b/iu.test(src)) return "Хибриден";
      if (/(?:двигател|гориво)[:\s]*електр|\b\d{2,3}\s*kwh\b|\be-tron\b|\bелектрически\b/iu.test(src)) return "Електрически";
      if (/(?:двигател|гориво)[:\s]*газ|\bгазов\s+инжекцион\b|\blpg\b/iu.test(src)) return "Газ / Бензин";
      if (/(?:двигател|гориво)[:\s]*бензин|\b(?:tfsi|tsi|fsi|cgi)\b/iu.test(src)) return "Бензинов";
      return null;
    }
    if (src.includes("дизел")) return "Дизелов";
    if (src.includes("хибрид")) return "Хибриден";
    if (src.includes("електр")) return "Електрически";
    if (src.includes("газ")) return "Газ / Бензин";
    if (src.includes("бензин")) return "Бензинов";
    return null;
  };
  const fuel =
    (explicitFuelRaw ? detectFuel(explicitFuelRaw, false) : null) ||
    detectFuel(fallbackFuelText, true) ||
    "Бензинов";

  const explicitTransRaw = (specMap["скоростна кутия"] || "").toLowerCase();
  let transmission = "Автоматична";
  if (explicitTransRaw) {
    transmission =
      explicitTransRaw.includes("ръчн") && !explicitTransRaw.includes("автомат")
        ? "Ръчна"
        : "Автоматична";
  } else {
    // Strip brake/mode false positives ("ел. ръчна спирачка", "ръчен режим") before checking fallback text
    const sanitizedTransFallback = fullText
      .toLowerCase()
      .replace(/ръчн\p{L}*\s+(?:спирачк|режим)\p{L}*/gu, " ");
    if (
      !/автоматичн|автоматик|tiptronic|steptronic|stronic|s-tronic|7g-tronic|9g-tronic|\bdsg\b|\bpdk\b/iu.test(
        sanitizedTransFallback,
      ) &&
      /(?:скоростна\s+кутия[:\s]*ръчна|\bръчна\s+скоростна\s+кутия\b|\bръчни\s+скорости\b)/iu.test(
        sanitizedTransFallback,
      )
    ) {
      transmission = "Ръчна";
    }
  }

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
    geminiApiKey: options?.geminiApiKey,
    allowGeminiTieBreaker: options?.allowGeminiTieBreaker,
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
    vatNote: vatNote || undefined,
    priceBaselineSource: "mobile_bg_live",
    specs,
    extras,
    exteriorExtras,
    interiorExtras,
    description: description || `${title} — наличен в Автокъща IS AUTO Варна.`,
    dealerName: "Автокъща IS AUTO Варна",
    dealerCity: "Варна",
    dealerAddress: "Варна, Бизнес парк сграда Б6",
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
export async function parseIsAutoOfficialDetailHtml(
  html: string,
  url: string,
  options?: { geminiApiKey?: string; allowGeminiTieBreaker?: boolean },
): Promise<CarListing | null> {
  const mainHtml = html.split("Подобни")[0];
  const $ = cheerio.load(mainHtml);

  const externalId = extractIsAutoExternalId(url);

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
    if (bodyLines[i] === "€" && i > 0 && /^[\d\s.,]{3,14}$/.test(bodyLines[i - 1])) {
      priceEur = parseListingPriceEur(`${bodyLines[i - 1]} €`);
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
  if (!/\bID\.\d\b/i.test(title)) {
    const cleanedForLiters = title.replace(/\b(?:Bluetooth|USB|CarPlay|Android|Wi-?Fi|HDMI|Версия|Version)\s*[1-9]\.\d\b/gi, " ");
    const litM = cleanedForLiters.match(/(?<![A-Za-zА-Яа-я.])([1-6])\.([0-9])\b/);
    if (litM) displacementCc = Number(`${litM[1]}${litM[2]}00`);
  }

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
    geminiApiKey: options?.geminiApiKey,
    allowGeminiTieBreaker: options?.allowGeminiTieBreaker,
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
    priceBaselineSource: "isauto_net",
    specs,
    extras,
    exteriorExtras,
    interiorExtras,
    description: description || `${title} — Автокъща IS AUTO Варна.`,
    dealerName: "Автокъща IS AUTO Варна",
    dealerCity: "Варна",
    dealerAddress: "Варна, Бизнес парк сграда Б6",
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

function extractBazarDetailGalleryUrls(html: string, $: cheerio.CheerioAPI): string[] {
  const urls: string[] = [];
  const seen = new Set<string>();
  const pushClean = (raw: string) => {
    let u = String(raw || "").trim();
    if (!u) return;
    if (u.startsWith("//")) u = "https:" + u;
    if (!/^https?:\/\//i.test(u)) return;
    if (/(logo|icon|avatar|banner|placeholder|nophoto)/i.test(u)) return;
    u = u.replace(
      /(\/mobile\/photosorg\/\d+\/\d+\/)(?!big\d*\/)([^/?#]+\.(?:webp|jpg|jpeg|pic))/i,
      "$1big1/$2",
    );
    const key = u.split("?")[0].split("/").pop()?.toLowerCase() || u.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      urls.push(u);
    }
  };

  // 1. Prefer exact JSON-LD "@type":"Car" image array (0 related-ad bleed!)
  $("script[type='application/ld+json']").each((_, el) => {
    try {
      const parsed = JSON.parse($(el).text());
      const arr = Array.isArray(parsed) ? parsed : [parsed];
      for (const obj of arr) {
        if (obj && (obj["@type"] === "Car" || obj["@type"] === "Vehicle") && Array.isArray(obj.image)) {
          for (const img of obj.image) {
            if (typeof img === "string") pushClean(img);
          }
        }
      }
    } catch {
      // Ignore malformed JSON-LD blocks
    }
  });

  if (urls.length > 0) return urls.slice(0, 20);

  // 2. Fallback: largest mobile.bg listing ID photo cluster in HTML (excludes 1-photo related ads)
  const focusMatches = html.match(/https?:\/\/[^"'\s<>]+focus\.bg\/mobile\/photosorg\/[^"'\s<>]+/gi) || [];
  const groups = new Map<string, string[]>();
  for (const raw of focusMatches) {
    const m = raw.match(/(\d{15,18})_[a-z0-9]+/i);
    if (!m) continue;
    const gid = m[1];
    if (!groups.has(gid)) groups.set(gid, []);
    groups.get(gid)!.push(raw);
  }
  const bestGroup = Array.from(groups.values()).sort((a, b) => b.length - a.length)[0] || [];
  for (const u of bestGroup) pushClean(u);
  return urls.slice(0, 20);
}

/**
 * Parses a listing page from IS AUTO Varna's official `mobile.bg` mirror (`https://isautovarna.bazar.bg`),
 * reading structured schema.org Car JSON-LD, `productInfo` spec rows, exact VAT status (`price-vat-type-content`),
 * and scoped high-res `focus.bg/mobile/photosorg/.../big1/` photos with zero Cloudflare geo-blocking.
 */
export async function parseBazarBgDetailHtml(
  html: string,
  url: string,
  options?: { geminiApiKey?: string; allowGeminiTieBreaker?: boolean },
): Promise<CarListing | null> {
  const $ = cheerio.load(html);
  const externalId = extractBazarBgExternalId(url);

  let carLd: any = null;
  $("script[type='application/ld+json']").each((_, el) => {
    if (carLd) return;
    try {
      const parsed = JSON.parse($(el).text());
      const arr = Array.isArray(parsed) ? parsed : [parsed];
      const found = arr.find(
        (obj) => obj && (obj["@type"] === "Car" || obj["@type"] === "Vehicle" || obj["@type"] === "Product"),
      );
      if (found) carLd = found;
    } catch {
      // Ignore invalid JSON-LD
    }
  });

  const rawH1 = $("h1")
    .first()
    .text()
    .replace(/→\s*Обява\s*\d+/gi, "")
    .replace(/\s+/g, " ")
    .trim();
  const title = String(carLd?.name || rawH1 || "").replace(/\s+/g, " ").trim();
  if (!title || isNonCarListingTitle(title)) return null;

  // Structured spec rows: <div class="row-fluid productInfo"><div class="span4">Label</div><div class="span8">Value</div></div>
  const specMap: Record<string, string> = {};
  $("div.productInfo").each((_, el) => {
    const k = $(el).find(".span4").first().text().replace(/[:\s]+/g, " ").trim().toLowerCase();
    const v = $(el).find(".span8").first().text().replace(/\s+/g, " ").trim();
    if (k && v) specMap[k] = v;
  });

  // Price & exact VAT note (critical for IS AUTO 20% leasing calculator!)
  let priceEur = 0;
  let priceBgn: number | undefined;
  const offerPrice = Number(carLd?.offers?.price || 0);
  const offerCurr = String(carLd?.offers?.priceCurrency || "").toUpperCase();
  if (offerPrice > 0) {
    if (offerCurr === "BGN") {
      priceBgn = Math.round(offerPrice);
      priceEur = Math.round(offerPrice / 1.95583);
    } else {
      priceEur = Math.round(offerPrice);
    }
  }
  if (!priceEur) {
    const priceDom = $(".price, .adPrice, [class*='price']").first().text().replace(/\s+/g, " ").trim();
    const eurM = priceDom.match(/([\d\s.,]{3,14})\s*(?:€|EUR|евро)/i);
    const bgnM = priceDom.match(/([\d\s.,]{3,14})\s*лв\.?/i);
    if (eurM) priceEur = parseListingPriceEur(`${eurM[1]} €`);
    else if (bgnM) {
      priceBgn = parseListingPriceEur(bgnM[1]) || undefined;
      if (priceBgn) priceEur = Math.round(priceBgn / 1.95583);
    }
  }
  const priceText =
    priceEur > 0
      ? `${priceEur.toLocaleString("bg-BG").replace(/,/g, " ")} €`
      : "По запитване";

  const vatRaw = $(".price-vat-type-content").first().text().replace(/\s+/g, " ").trim();
  const vatNote = /без\s+ддс/i.test(vatRaw)
    ? "без ДДС"
    : /не\s+се\s+начислява\s+ддс|освободен/i.test(vatRaw)
      ? "Не се начислява ДДС"
      : /с\s+ддс/i.test(vatRaw)
        ? "с ДДС"
        : vatRaw;

  const titleParts = title.split(/\s+/);
  const make = String(carLd?.brand?.name || titleParts[0] || "Автомобил").trim();
  const model =
    String(carLd?.model || "").trim() ||
    title.replace(new RegExp(`^${make.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*`, "i"), "").split("/")[0].trim().split(/\s+/).slice(0, 2).join(" ");

  const yearStr = specMap["година"] || String(carLd?.vehicleModelDate || "");
  const yearM = yearStr.match(/\b(19[89]\d|20[0-3]\d)\b/);
  const year = yearM ? Number(yearM[1]) : 0;

  const mileageRaw = specMap["пробег"] || String(carLd?.mileageFromOdometer?.value || "");
  const mileageKm = Number(mileageRaw.replace(/[^\d]/g, "")) || 0;

  const powerRaw = specMap["мощност"] || "";
  const powerM = powerRaw.match(/(\d{2,4})/);
  const powerHp = powerM ? Number(powerM[1]) : 0;

  const ccRaw = specMap["кубатура"] || "";
  const ccM = ccRaw.match(/(\d{3,4})/);
  let displacementCc = ccM ? Number(ccM[1]) : 0;
  if (!displacementCc && !/\bID\.\d\b/i.test(title)) {
    const cleanedForLiters = title.replace(/\b(?:Bluetooth|USB|CarPlay|Android|Wi-?Fi|HDMI|Версия|Version)\s*[1-9]\.\d\b/gi, " ");
    const litM = cleanedForLiters.match(/(?<![A-Za-zА-Яа-я.])([1-6])\.([0-9])\b/);
    if (litM) displacementCc = Number(`${litM[1]}${litM[2]}00`);
  }

  const fuelRaw = (specMap["двигател"] || String(carLd?.vehicleEngine?.fuelType || "") || title).toLowerCase();
  const fuel = fuelRaw.includes("дизел")
    ? "Дизелов"
    : fuelRaw.includes("хибрид") || fuelRaw.includes("plug-in") || fuelRaw.includes("phev")
      ? "Хибриден"
      : fuelRaw.includes("електр") || /\beqs\b|\beqe\b|\beqc\b|\beqv\b|\bi3\b|\bix\b|e-tron/i.test(title)
        ? "Електрически"
        : fuelRaw.includes("газ") || fuelRaw.includes("lpg")
          ? "Газ / Бензин"
          : "Бензинов";

  const transRaw = (specMap["ск. кутия"] || specMap["скоростна кутия"] || String(carLd?.vehicleTransmission || "")).toLowerCase();
  const transmission = transRaw.includes("ръчн") ? "Ръчна" : "Автоматична";

  const bodyType =
    specMap["тип"] ||
    specMap["категория"] ||
    (/джип|suv|q3|q5|q6|q7|q8|sq7|sq8|rsq8|x1|x3|x4|x5|x6|x7|glc|gle|gls|g\s*63|g\s*500|ml|cayenne|macan|touareg|velar|evoque|range rover|tundra|tacoma/i.test(title)
      ? "Джип / SUV"
      : "Седан");
  const color = specMap["цвят"] || "";
  const euroStandard = specMap["евростандарт"] || (year >= 2015 ? "Евро 6" : year >= 2010 ? "Евро 5" : "");

  const description = String(
    carLd?.description ||
      $(".description, #adDescription, [itemprop='description']").first().text() ||
      "",
  )
    .replace(/\s+/g, " ")
    .trim();

  // Extract rich extras from title slash-tokens + description comma-separated equipment
  const extrasSet = new Set<string>();
  for (const tok of title.split("/").slice(1)) {
    const clean = tok.trim();
    if (clean.length >= 2 && clean.length <= 48) extrasSet.add(clean);
  }
  for (const part of description.split(/[,;\n]/)) {
    const p = part.replace(/^Допълнително\s+оборудване[:\s]*/i, "").trim();
    if (
      p.length >= 4 &&
      p.length <= 68 &&
      !/^(наличен|лизинг|за повече информация|08\d|e-?mail|info@)/i.test(p)
    ) {
      extrasSet.add(p);
    }
  }
  const extras = Array.from(extrasSet).slice(0, 35);
  const { exteriorExtras, interiorExtras } = categorizeExtras(extras);

  const photoUrls = extractBazarDetailGalleryUrls(html, $);
  const mobileIdMatch = photoUrls[0]?.match(/(\d{15,18})_[a-z0-9]+/i);
  const mobileBgUrl = mobileIdMatch
    ? `https://isautovarna.mobile.bg/obiava-${mobileIdMatch[1]}`
    : "https://isautovarna.mobile.bg";

  const galleryAnalysis = await classifyCarGalleryPhotos(photoUrls, {
    referer: "https://bazar.bg/",
    geminiApiKey: options?.geminiApiKey,
    allowGeminiTieBreaker: options?.allowGeminiTieBreaker,
  });

  const adDateRaw = $(".adDate").first().text().replace(/\s+/g, " ").trim();
  const parsedAdDate = parseBulgarianListingDate(adDateRaw, Date.now());
  const nowMs = Date.now();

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
    id: externalId,
    externalId,
    source: "bazar_bg_mirror",
    sourceUrl: url,
    mobileBgUrl,
    title,
    priceText,
    priceEur,
    priceBgn,
    vatNote: vatNote || undefined,
    linkedBazarId: externalId,
    priceBaselineSource: "bazar_bg_mirror",
    listingUpdatedAt: parsedAdDate?.timestampMs,
    listingUpdatedLabel: parsedAdDate
      ? formatSofiaDateTime(parsedAdDate.timestampMs, parsedAdDate.hasExplicitTime)
      : undefined,
    listingUpdateKind: parsedAdDate
      ? parsedAdDate.isNightlyAutoRenew
        ? "auto_renew"
        : "dealer_edit"
      : undefined,
    priceLastCheckedAt: nowMs,
    priceHistory:
      priceEur > 0
        ? [
            {
              priceEur,
              detectedAt: parsedAdDate?.timestampMs || nowMs,
              detectedAtSofia: formatSofiaDateTime(parsedAdDate?.timestampMs || nowMs, Boolean(parsedAdDate?.hasExplicitTime)),
              source: "initial_snapshot",
              note: "Първоначална цена при импорт",
            },
          ]
        : [],
    specs,
    extras,
    exteriorExtras,
    interiorExtras,
    description: description || `${title} — Автокъща IS AUTO Варна.`,
    dealerName: "Автокъща IS AUTO Варна",
    dealerCity: "Варна",
    dealerAddress: "Варна, Бизнес парк сграда Б6",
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
    scannedAt: nowMs,
  };
}

export interface ScanProgressMeta {
  currentPage?: number;
  totalPages?: number;
  newlyImported?: number;
  skippedTent?: number;
}

export interface DetectedPriceChangeInfo {
  car: CarListing;
  previousPriceEur: number;
  newPriceEur: number;
  deltaEur: number;
  pageNumber?: number;
}

export interface ScanInventoryOptions {
  dealerUrl?: string;
  proxyUrl?: string;
  maxCars?: number; // 0 or omitted = unlimited (import ALL БЕЗ ШАТРА cars across all pages)
  mode?: "watch_new" | "full_all_pages";
  strictNoTentOnly?: boolean; // default true: import ONLY cars photographed WITHOUT tent/shatra
  maxPages?: number;
  geminiApiKey?: string;
  useGeminiTieBreaker?: boolean;
  screenedCache?: Record<string, ScreenedListingRecord>;
  onProgress?: (msg: string, pct: number, meta?: ScanProgressMeta) => void;
  onCarImported?: (car: CarListing, pageNumber: number) => void;
  onPriceChanged?: (info: DetectedPriceChangeInfo) => void;
  onCarSkippedTent?: (record: ScreenedListingRecord) => void;
  onPageCheckpoint?: (checkpoint: {
    pageNumber: number;
    totalPages: number;
    updatedScreenedCache: Record<string, ScreenedListingRecord>;
    newlyImportedCount: number;
    skippedUnderTentCount: number;
  }) => Promise<void> | void;
}

function mergeManualPhotoOverrides(fresh: CarListing, existing?: CarListing): CarListing {
  if (!existing) return fresh;
  const overridesByKey = new Map<string, CarListing["photos"][number]>();
  for (const p of existing.photos) {
    if (!p.manualOverride && !p.excluded) continue;
    overridesByKey.set(p.url, p);
    const canon = extractCanonicalPhotoKey(p.url);
    if (canon) overridesByKey.set(`canon:${canon}`, p);
  }
  if (overridesByKey.size === 0) return fresh;
  return {
    ...fresh,
    photos: fresh.photos.map((p) => {
      const canon = extractCanonicalPhotoKey(p.url);
      const ov = overridesByKey.get(p.url) || (canon ? overridesByKey.get(`canon:${canon}`) : undefined);
      if (!ov) return p;
      return {
        ...p,
        ...(ov.manualOverride
          ? {
              zone: ov.zone,
              ...(ov.shotTag ? { shotTag: ov.shotTag } : {}),
              ...(ov.exactBadgeBg ? { exactBadgeBg: ov.exactBadgeBg } : {}),
              manualOverride: true,
              zoneConfidence: 1,
              zoneReason: ov.zoneReason || "Ръчен избор",
            }
          : {}),
        ...(ov.excluded ? { excluded: true } : {}),
      };
    }),
  };
}

function extractNumericListingId(id: string): number {
  const m = String(id || "").match(/(\d+)$/);
  return m ? Number(m[1]) || 0 : 0;
}

export interface BazarDetailLiveMeta {
  adDate: {
    timestampMs: number;
    label: string;
    hasExplicitTime: boolean;
    isNightlyAutoRenew: boolean;
  } | null;
  priceEur?: number;
  vatNote?: string;
  mobileBgUrl?: string;
}

/**
 * Fetches exact `Публикувана/обновена ...` timestamp (with hour:minute precision and nightly auto-renew detection),
 * canonical JSON-LD EUR price, VAT note, and exact `isautovarna.mobile.bg/obiava-...` URL from a bazar.bg detail page.
 */
async function fetchExactBazarDetailMeta(
  url: string,
  nowMs = Date.now(),
): Promise<BazarDetailLiveMeta | null> {
  if (!url || !url.includes("bazar.bg")) return null;
  try {
    const { status, html } = await fetchHtmlWithOptionalProxy(url, undefined, 14_000);
    if (status < 200 || status >= 400) return null;
    const $ = cheerio.load(html);
    const rawDate = $(".adDate").first().text().replace(/\s+/g, " ").trim();
    const adDate = parseBulgarianListingDate(rawDate, nowMs);

    let priceEur: number | undefined;
    $("script[type='application/ld+json']").each((_, el) => {
      if (priceEur) return;
      try {
        const parsed = JSON.parse($(el).text());
        const arr = Array.isArray(parsed) ? parsed : [parsed];
        const carLd = arr.find(
          (obj) => obj && (obj["@type"] === "Car" || obj["@type"] === "Vehicle" || obj["@type"] === "Product"),
        );
        const offerPrice = Number(carLd?.offers?.price || 0);
        const offerCurr = String(carLd?.offers?.priceCurrency || "").toUpperCase();
        if (offerPrice > 0) {
          priceEur =
            offerCurr === "BGN" ? Math.round(offerPrice / 1.95583) : Math.round(offerPrice);
        }
      } catch {
        // Ignore malformed JSON-LD
      }
    });

    const vatRaw = $(".price-vat-type-content").first().text().replace(/\s+/g, " ").trim();
    const vatNote = /без\s+ддс/i.test(vatRaw)
      ? "без ДДС"
      : /не\s+се\s+начислява\s+ддс|освободен/i.test(vatRaw)
        ? "Не се начислява ДДС"
        : /с\s+ддс/i.test(vatRaw)
          ? "с ДДС"
          : vatRaw || undefined;

    const photoUrls = extractBazarDetailGalleryUrls(html, $);
    const mobileIdMatch = photoUrls[0]?.match(/(\d{15,18})_[a-z0-9]+/i);
    const mobileBgUrl = mobileIdMatch
      ? `https://isautovarna.mobile.bg/obiava-${mobileIdMatch[1]}`
      : undefined;

    return {
      adDate,
      priceEur,
      vatNote,
      mobileBgUrl,
    };
  } catch {
    return null;
  }
}

/**
 * Strips any legacy/unverified price-change fields (e.g. from cross-site `isauto.net` vs `bazar.bg` diffs)
 * while keeping the car's current price intact.
 */
export function clearPriceChangeFields(car: CarListing, baselinePriceEur?: number): CarListing {
  const effectivePrice = baselinePriceEur && baselinePriceEur > 0 ? baselinePriceEur : car.priceEur;
  const cleaned: CarListing = {
    ...car,
    priceEur: effectivePrice,
    priceText: effectivePrice > 0 ? formatPriceEurBg(effectivePrice) : car.priceText,
  };
  delete cleaned.previousPriceEur;
  delete cleaned.priceDeltaEur;
  delete cleaned.priceChangedAt;
  delete cleaned.priceChangedAtSofia;
  delete cleaned.priceChangeSource;
  if (effectivePrice > 0) {
    cleaned.priceHistory = [
      {
        priceEur: effectivePrice,
        detectedAt: cleaned.priceLastCheckedAt || Date.now(),
        detectedAtSofia: formatSofiaDateTime(cleaned.priceLastCheckedAt || Date.now(), true),
        source: "initial_snapshot",
        note: "Базова цена от isautovarna.mobile.bg",
      },
    ];
  } else {
    cleaned.priceHistory = [];
  }
  return cleaned;
}

/**
 * Applies live price and `mobile.bg`/`bazar.bg` update-date metadata from a catalog card onto an existing
 * `CarListing`.
 *
 * Strict anti-false-positive guarantees:
 * 1. NEVER fabricates a price change when aligning a legacy `isauto.net` record to its `mobile.bg`/`bazar.bg`
 *    baseline for the first time — silently sets the true `mobile.bg`/`bazar.bg` baseline instead.
 * 2. Records a confirmed price change ONLY when the exact same `bazar_<id>` listing already had a verified
 *    `mobile.bg`/`bazar.bg` baseline price AND its live price changed by >= `MIN_CONFIRMED_PRICE_CHANGE_EUR` (50 €).
 * 3. Preserves explicit `HH:mm` timestamps and `listingUpdateKind` on the same Sofia calendar day.
 */
export function applyLiveCardPriceAndDate(
  existingCar: CarListing,
  liveCard: IsAutoCatalogCard,
  nowMs = Date.now(),
): {
  updatedCar: CarListing;
  priceChange?: DetectedPriceChangeInfo;
  needsDetailMeta: boolean;
} {
  let baseCar = existingCar;
  if (baseCar.priceChangeSource === "mobile_vs_isauto_diff") {
    baseCar = clearPriceChangeFields(baseCar);
  }

  let nextListingUpdatedAt = baseCar.listingUpdatedAt;
  let nextListingUpdatedLabel = baseCar.listingUpdatedLabel;
  let nextListingUpdateKind = baseCar.listingUpdateKind;
  let dateChangedOrMissingExactTime = false;

  if (liveCard.listingUpdatedAt && liveCard.listingUpdatedAt > 0) {
    const existingHasExplicitTime = Boolean(
      baseCar.listingUpdatedLabel && /\d{1,2}:\d{2}/.test(baseCar.listingUpdatedLabel),
    );
    const sameSofiaDay = Boolean(
      baseCar.listingUpdatedAt &&
        getCalendarDaysAgoSofia(baseCar.listingUpdatedAt, nowMs) ===
          getCalendarDaysAgoSofia(liveCard.listingUpdatedAt, nowMs),
    );
    // Preserve exact HH:mm and auto_renew/dealer_edit kind if it's the same Sofia calendar day
    if (existingHasExplicitTime && sameSofiaDay) {
      // Ensure absolute Sofia date label (never stale "Днес"/"Вчера" strings)
      nextListingUpdatedLabel = formatSofiaDateTime(baseCar.listingUpdatedAt!, true);
      if (!nextListingUpdateKind) {
        nextListingUpdateKind = /\b01:\d{2}\b/.test(nextListingUpdatedLabel)
          ? "auto_renew"
          : "dealer_edit";
      }
    } else {
      nextListingUpdatedAt = liveCard.listingUpdatedAt;
      nextListingUpdatedLabel = formatSofiaDateTime(liveCard.listingUpdatedAt, false);
      nextListingUpdateKind = undefined;
      dateChangedOrMissingExactTime = true;
    }
  }

  const sameBazarListing =
    baseCar.id === liveCard.externalId || baseCar.linkedBazarId === liveCard.externalId;
  const hasVerifiedMirrorBaseline = Boolean(
    sameBazarListing &&
      (baseCar.priceBaselineSource === "bazar_bg_mirror" ||
        baseCar.priceBaselineSource === "mobile_bg_live" ||
        baseCar.source === "bazar_bg_mirror" ||
        baseCar.source === "mobile_bg"),
  );

  let updatedCar: CarListing = {
    ...baseCar,
    linkedBazarId: liveCard.externalId,
    priceBaselineSource: "bazar_bg_mirror",
    listingUpdatedAt: nextListingUpdatedAt,
    listingUpdatedLabel: nextListingUpdatedLabel,
    listingUpdateKind: nextListingUpdateKind,
    priceLastCheckedAt: nowMs,
  };

  let priceChange: DetectedPriceChangeInfo | undefined;
  const livePrice = liveCard.priceEur || 0;
  const prevPrice = baseCar.priceEur || 0;

  if (!hasVerifiedMirrorBaseline) {
    // First-time baseline alignment from legacy isauto.net -> live mobile.bg/bazar.bg mirror:
    // NEVER fabricate a fake price change from cross-site staleness!
    if (livePrice > 0) {
      updatedCar = clearPriceChangeFields(updatedCar, livePrice);
      updatedCar.linkedBazarId = liveCard.externalId;
      updatedCar.priceBaselineSource = "bazar_bg_mirror";
      updatedCar.priceLastCheckedAt = nowMs;
    }
  } else if (livePrice > 0 && prevPrice > 0) {
    const absDiff = Math.abs(livePrice - prevPrice);
    if (absDiff >= MIN_CONFIRMED_PRICE_CHANGE_EUR) {
      const deltaEur = livePrice - prevPrice;
      const canUseListingEditTs = Boolean(
        nextListingUpdatedAt &&
          nextListingUpdateKind === "dealer_edit" &&
          getCalendarDaysAgoSofia(nextListingUpdatedAt, nowMs) <= 1,
      );
      const changeTs = canUseListingEditTs ? nextListingUpdatedAt! : nowMs;
      const changeSofia = formatSofiaDateTime(changeTs, true);
      const nextHistory = buildUpdatedPriceHistory(baseCar.priceHistory, {
        priceEur: livePrice,
        previousPriceEur: prevPrice,
        deltaEur,
        detectedAt: changeTs,
        detectedAtSofia: changeSofia,
        source: "bazar_bg_mirror",
        note: `Засечена промяна в isautovarna.mobile.bg: ${formatPriceEurBg(prevPrice)} → ${formatPriceEurBg(livePrice)}`,
      });

      updatedCar = {
        ...updatedCar,
        previousPriceEur: prevPrice,
        priceEur: livePrice,
        priceText: formatPriceEurBg(livePrice),
        priceDeltaEur: deltaEur,
        priceChangedAt: changeTs,
        priceChangedAtSofia: changeSofia,
        priceChangeSource: "detected_live_diff",
        priceHistory: nextHistory,
      };

      priceChange = {
        car: updatedCar,
        previousPriceEur: prevPrice,
        newPriceEur: livePrice,
        deltaEur,
        pageNumber: liveCard.pageNumber,
      };
    } else if (livePrice !== prevPrice) {
      // Silent 1–49 € rounding alignment (e.g. BGN/EUR cent rounding) without firing a false price-change alert
      updatedCar = {
        ...updatedCar,
        priceEur: livePrice,
        priceText: formatPriceEurBg(livePrice),
      };
    }
  }

  const missingMobileBgUrl = !updatedCar.mobileBgUrl || !updatedCar.mobileBgUrl.includes("obiava-");
  const isRecentListing = Boolean(
    nextListingUpdatedAt && getCalendarDaysAgoSofia(nextListingUpdatedAt, nowMs) <= 14,
  );
  const needsDetailMeta = Boolean(
    priceChange ||
      missingMobileBgUrl ||
      !hasVerifiedMirrorBaseline ||
      (isRecentListing && (dateChangedOrMissingExactTime || !nextListingUpdateKind)),
  );

  return { updatedCar, priceChange, needsDetailMeta };
}

/**
 * Resolves strict 1-to-1 matches between existing outdoor `CarListing` records and live `isautovarna.bazar.bg`
 * cards:
 * - Same-source `bazar_*` cars match ONLY by exact `id` (NEVER colliding two distinct `bazar_*` cars by title!).
 * - Already-linked legacy `isauto_*` cars match ONLY by exact `linkedBazarId`.
 * - Unlinked legacy `isauto_*` cars match ONLY when a single unclaimed `bazar_*` card uniquely matches their
 *   full normalized title prefix (0 ambiguity).
 */
export function resolveUnambiguousBazarMatches(
  inventory: CarListing[],
  bazarCards: IsAutoCatalogCard[],
): {
  cardByCarId: Map<string, IsAutoCatalogCard>;
  carByBazarId: Map<string, CarListing>;
} {
  const bazarById = new Map<string, IsAutoCatalogCard>(bazarCards.map((c) => [c.externalId, c]));
  const cardByCarId = new Map<string, IsAutoCatalogCard>();
  const carByBazarId = new Map<string, CarListing>();

  // Pass 1: Exact `bazar_<id>` match (id === externalId)
  for (const car of inventory) {
    const exact = bazarById.get(car.id);
    if (exact && !carByBazarId.has(exact.externalId)) {
      cardByCarId.set(car.id, exact);
      carByBazarId.set(exact.externalId, car);
    }
  }

  // Pass 2: Explicit `linkedBazarId` match for previously linked legacy `isauto_*` cars
  for (const car of inventory) {
    if (cardByCarId.has(car.id) || !car.linkedBazarId) continue;
    const linked = bazarById.get(car.linkedBazarId);
    if (linked && !carByBazarId.has(linked.externalId)) {
      cardByCarId.set(car.id, linked);
      carByBazarId.set(linked.externalId, car);
    }
  }

  // Pass 3: Strictly unambiguous 1-to-1 full-title-prefix match ONLY for unlinked legacy `isauto_*` cars
  const unclaimedBazar = bazarCards.filter((b) => !carByBazarId.has(b.externalId));
  const unlinkedLegacyCars = inventory.filter(
    (c) => c.isOutdoorDaylight && c.source === "isauto_official_sync" && !cardByCarId.has(c.id),
  );

  const candidateByCarId = new Map<string, IsAutoCatalogCard>();
  const bazarClaimCount = new Map<string, number>();

  for (const car of unlinkedLegacyCars) {
    const matches = unclaimedBazar.filter((b) => titlesMatchUnambiguously(car.title, b.title));
    if (matches.length === 1) {
      const m = matches[0];
      candidateByCarId.set(car.id, m);
      bazarClaimCount.set(m.externalId, (bazarClaimCount.get(m.externalId) || 0) + 1);
    }
  }

  for (const car of unlinkedLegacyCars) {
    const m = candidateByCarId.get(car.id);
    if (m && bazarClaimCount.get(m.externalId) === 1 && !carByBazarId.has(m.externalId)) {
      cardByCarId.set(car.id, m);
      carByBazarId.set(m.externalId, car);
    }
  }

  return { cardByCarId, carByBazarId };
}

export type CatalogCardScreeningAction =
  | "keep_existing"
  | "skip_rejected"
  | "check_gallery_or_screen"
  | "screen";

/**
 * Determines whether a catalog card can be kept/skipped from cache or MUST be re-screened:
 * 1. If a listing was previously rejected as "под шатра" (`isNoTent: false`), ANY change in its
 *    canonical cover photo key (`heroPhotoKey`) — or missing cover photo key — IMMEDIATELY triggers `"screen"`.
 * 2. Even if the catalog card thumbnail CDN still shows the same cover photo URL, if a previously-rejected
 *    listing shows a recent edit (`"днес"` / `"вчера"`, changed `listingDateText`, or `listingUpdatedAt > screenedAt`),
 *    returns `"check_gallery_or_screen"` (with a 90-min detail-HTML check cooldown) so newly added/replaced
 *    outdoor "БЕЗ шатра" photos inside the detail gallery are caught immediately!
 * 3. For an ALREADY-IMPORTED outdoor car (`existingCar.isOutdoorDaylight === true`), if the dealer replaces
 *    its cover photo with a brand-new photo not present in `cached` or `existingCar.photos`, returns `"screen"`
 *    so the car's gallery, title, specs, and TTS pack are refreshed automatically!
 */
export function decideCatalogCardAction(params: {
  card: IsAutoCatalogCard;
  existingCar?: CarListing;
  cached?: ScreenedListingRecord;
  mirrorProvider?: "bazar_bg_mirror" | "isauto_official_sync";
  mode: "watch_new" | "full_all_pages";
  strictNoTentOnly: boolean;
  nowMs?: number;
}): CatalogCardScreeningAction {
  const { card, existingCar, cached, mirrorProvider, mode, strictNoTentOnly } = params;
  const nowMs = params.nowMs ?? Date.now();
  const cardHeroKey = extractCanonicalPhotoKey(card.heroImgUrl);
  const cachedHeroKey = cached?.heroPhotoKey || extractCanonicalPhotoKey(cached?.heroImgUrl);

  // 1. Existing verified БЕЗ ШАТРА car in inventory: keep unless its cover photo changed to a brand-new photo!
  if (existingCar && existingCar.isOutdoorDaylight) {
    const existingPhotoKeys = new Set(
      (existingCar.photos || []).map((p) => extractCanonicalPhotoKey(p.url)).filter(Boolean),
    );
    const samePhotoDomain =
      !mirrorProvider ||
      existingCar.source === mirrorProvider ||
      (mirrorProvider === "bazar_bg_mirror" &&
        (existingCar.photos || []).some((p) => /(focus\.bg|mobile\.bg)/i.test(p.url)));

    if (cardHeroKey && samePhotoDomain) {
      const heroChangedVsCache = Boolean(cachedHeroKey && cachedHeroKey !== cardHeroKey);
      const heroMissingFromGallery = Boolean(
        !cachedHeroKey && existingPhotoKeys.size > 0 && !existingPhotoKeys.has(cardHeroKey),
      );
      if (heroChangedVsCache || heroMissingFromGallery) {
        return "screen";
      }
    }
    return "keep_existing";
  }

  // 2. Full rescan mode: screen everything not already kept as verified outdoor car
  if (mode === "full_all_pages") {
    return "screen";
  }

  // 3. Incremental watch_new mode:
  if (!cached) {
    return "screen";
  }

  // If cache says БЕЗ шатра (`isNoTent: true`) yet car is missing from outdoor inventory, re-import it!
  if (cached.isNoTent) {
    return "screen";
  }

  if (!strictNoTentOnly) {
    return "screen";
  }

  // Previously rejected as ПОД ШАТРА (`cached.isNoTent === false`):
  // Re-screen IMMEDIATELY if cover photo key is missing or changed (`СЪС шатра -> БЕЗ шатра` cover swap!)
  if (!cardHeroKey || !cachedHeroKey || cardHeroKey !== cachedHeroKey) {
    return "screen";
  }

  // Even if catalog thumbnail URL hasn't changed yet, check detail gallery fingerprint on recently edited ads!
  const isRecentEditBadge = /(?:^|\s)(днес|вчера)(?:$|\s|,)/i.test(card.listingDateText || "");
  const dateTextChanged = Boolean(
    card.listingDateText && cached.listingDateText && card.listingDateText !== cached.listingDateText,
  );
  const updatedAfterScreen = Boolean(
    card.listingUpdatedAt && cached.screenedAt && card.listingUpdatedAt > cached.screenedAt + 60_000,
  );
  const lastDetailCheck = cached.detailCheckedAt || cached.screenedAt || 0;
  const detailCooldownElapsed = nowMs - lastDetailCheck >= 90 * 60_000;

  if (
    dateTextChanged ||
    updatedAfterScreen ||
    (isRecentEditBadge && (!cached.galleryFingerprint || detailCooldownElapsed))
  ) {
    return "check_gallery_or_screen";
  }

  return "skip_rejected";
}

function extractMirrorGalleryUrlsFromHtml(
  detailHtml: string,
  mirrorProvider: "bazar_bg_mirror" | "isauto_official_sync",
): string[] {
  if (mirrorProvider === "bazar_bg_mirror") {
    const $det = cheerio.load(detailHtml);
    return extractBazarDetailGalleryUrls(detailHtml, $det);
  }
  const mainPart = detailHtml.split("Подобни")[0];
  const rawMatches = mainPart.match(/\/uploads\/itemphoto\/[^"'\s>]+/g) || [];
  const urls: string[] = [];
  const seenDir = new Set<string>();
  for (const p of rawMatches) {
    if (p.includes("/v800x800-") || p.includes("/v1080x1080-")) continue;
    const dirKey = p.split("/image/")[0];
    if (!seenDir.has(dirKey)) {
      seenDir.add(dirKey);
      urls.push(`https://isauto.net${p}`);
    }
  }
  return urls;
}

/**
 * Primary Multi-Page Scanner & Incremental "БЕЗ ШАТРА" Watcher:
 * 1. Connects to `https://isautovarna.mobile.bg` and flips dynamically through ALL paginated `/obiavi/avtomobili-dzhipove/p-N` pages.
 * 2. If `mobile.bg` returns Cloudflare HTTP 403 geo-block on a non-Bulgarian cloud server IP, transparently flips through
 *    ALL pages (`1..14+`) of IS AUTO Varna's official 1:1 mirror (`https://isautovarna.bazar.bg`), falling back to `isauto.net`.
 * 3. Uses our calibrated CLIP ViT-B/32 Vision Multi-Prototype classifier (+ optional Gemini Vision borderline tie-breaker)
 *    to recognize ONLY cars photographed WITHOUT the tent/canopy ("БЕЗ ШАТРА") and automatically imports them.
 * 4. Detects `СЪС ШАТРА -> БЕЗ ШАТРА` photo replacements on existing listings as well as live price & date updates!
 */
export async function scanIsAutoInventory(options?: ScanInventoryOptions): Promise<{
  cars: CarListing[];
  newlyImportedCars: CarListing[];
  priceChangedCars: DetectedPriceChangeInfo[];
  diagnostics: ScanDiagnostics;
  updatedScreenedCache: Record<string, ScreenedListingRecord>;
}> {
  const startedAt = Date.now();
  const dealerUrl = (options?.dealerUrl || "https://isautovarna.mobile.bg").replace(/\/+$/, "");
  const mode: "watch_new" | "full_all_pages" = options?.mode || "watch_new";
  const strictNoTentOnly = options?.strictNoTentOnly !== false;
  const maxCarsCap = options?.maxCars && options.maxCars > 0 ? Math.min(250, options.maxCars) : 0;
  const maxPages = Math.min(80, Math.max(1, options?.maxPages || 60));
  const geminiApiKey = (options?.geminiApiKey || process.env.GEMINI_API_KEY || "").trim();
  const allowGeminiTieBreaker = options?.useGeminiTieBreaker !== false && geminiApiKey.length > 0;

  const updatedScreenedCache: Record<string, ScreenedListingRecord> = {
    ...(options?.screenedCache || {}),
  };

  const prevInventory = await readInventory();
  const prevById = new Map<string, CarListing>(prevInventory.map((c) => [c.id, c]));

  let newlyImportedCount = 0;
  let alreadyKnownCount = 0;
  let skippedUnderTentCount = 0;
  let pagesCrawled = 0;
  let totalPages = 1;
  let totalCandidatesFound = 0;
  let totalAnalyzed = 0;

  const report = (msg: string, pct: number, meta?: ScanProgressMeta) =>
    options?.onProgress?.(msg, pct, {
      currentPage: meta?.currentPage ?? pagesCrawled,
      totalPages: meta?.totalPages ?? totalPages,
      newlyImported: meta?.newlyImported ?? newlyImportedCount,
      skippedTent: meta?.skippedTent ?? skippedUnderTentCount,
    });

  report(`Свързване към ${dealerUrl}...`, 4);

  let mobileBgDirectStatus: ScanDiagnostics["mobileBgDirectStatus"] = "not_tried";
  let mobileBgStatusDetail = "";
  const mobileBgDiscovered: Array<{
    url: string;
    externalId: string;
    pageNumber: number;
    heroImgUrl?: string;
  }> = [];
  const seenMobileIds = new Set<string>();

  const preferBazarMirrorForConsistentIds =
    !options?.proxyUrl?.trim() &&
    dealerUrl.includes("isautovarna.mobile.bg") &&
    prevInventory.some((c) => c.source === "bazar_bg_mirror");
  let expectedDealerHost = "";
  try {
    expectedDealerHost = new URL(dealerUrl).hostname.toLowerCase();
  } catch {}

  // Step 1: Attempt direct (or BG-proxied) dynamic multi-page crawl of isautovarna.mobile.bg
  // (Skipped when canonical inventory already uses the 1:1 `isautovarna.bazar.bg` mirror IDs, which provides
  // structured EUR prices, `"днес"`/`"вчера"` edit dates, 0 third-party promo ads, and ~50s full 14-page scans!)
  if (!preferBazarMirrorForConsistentIds) {
    try {
      let detectedMaxMobilePages = 1;
      for (let pageNum = 1; pageNum <= maxPages; pageNum++) {
        const pageUrl =
          pageNum === 1
            ? `${dealerUrl}/obiavi/avtomobili-dzhipove`
            : `${dealerUrl}/obiavi/avtomobili-dzhipove/p-${pageNum}`;

        const { status, html } = await fetchHtmlWithOptionalProxy(pageUrl, options?.proxyUrl);
        if (status === 403 || html.includes("технически затруднения")) {
          mobileBgDirectStatus = "geo_blocked_403";
          mobileBgStatusDetail =
            "isautovarna.mobile.bg върна Cloudflare HTTP 403 за не-български сървърен IP адрес. Автоматично прелистване през официалния каталог на IS AUTO (isauto.net — всички страници) + поддръжка на BG прокси.";
          break;
        }

        if (status >= 200 && status < 400 && html.length > 2500) {
          mobileBgDirectStatus = "ok";
          mobileBgStatusDetail = "Директно многостранично прелистване на isautovarna.mobile.bg е активно.";
          const extracted = extractMobileBgListingUrlsAndMaxPage(html, expectedDealerHost);
          if (extracted.maxPageDetected > detectedMaxMobilePages) {
            detectedMaxMobilePages = Math.min(maxPages, extracted.maxPageDetected);
          }
          pagesCrawled = pageNum;
          totalPages = detectedMaxMobilePages;

          let newOnPage = 0;
          for (const u of extracted.listingUrls) {
            const cid = extractMobileBgCanonicalId(u);
            if (!seenMobileIds.has(cid)) {
              seenMobileIds.add(cid);
              mobileBgDiscovered.push({
                url: u,
                externalId: cid,
                pageNumber: pageNum,
                heroImgUrl: extracted.heroImgByUrl[u],
              });
              newOnPage++;
            }
          }

          // Fallback check root dealerUrl on page 1 if /obiavi/ returned 0 links
          if (pageNum === 1 && newOnPage === 0) {
            const rootRes = await fetchHtmlWithOptionalProxy(dealerUrl, options?.proxyUrl);
            if (rootRes.status >= 200 && rootRes.status < 400 && !rootRes.html.includes("технически затруднения")) {
              const rootExt = extractMobileBgListingUrlsAndMaxPage(rootRes.html, expectedDealerHost);
            for (const u of rootExt.listingUrls) {
              const cid = extractMobileBgCanonicalId(u);
              if (!seenMobileIds.has(cid)) {
                seenMobileIds.add(cid);
                mobileBgDiscovered.push({
                  url: u,
                  externalId: cid,
                  pageNumber: 1,
                  heroImgUrl: rootExt.heroImgByUrl[u],
                });
                newOnPage++;
              }
            }
          }
        }

        report(
          `mobile.bg: прелистена страница ${pageNum}/${totalPages} (${mobileBgDiscovered.length} обяви)...`,
          Math.min(25, 6 + Math.round((pageNum / Math.max(1, totalPages)) * 18)),
          { currentPage: pageNum, totalPages },
        );

        if (newOnPage === 0 && pageNum > 1) break;
        if (pageNum >= detectedMaxMobilePages && detectedMaxMobilePages > 1) break;
        if (pageNum === 1 && detectedMaxMobilePages === 1 && newOnPage < 15) break;
        await new Promise((r) => setTimeout(r, 180));
      } else {
        break;
      }
    }
    } catch (err: any) {
      mobileBgDirectStatus = "network_error";
      mobileBgStatusDetail = `Грешка при достъп до mobile.bg: ${err?.message || err}`;
    }
  } else {
    mobileBgStatusDetail =
      "Директно синхронизиране през официалното 1:1 огледало isautovarna.bazar.bg (100% IS AUTO Варна обяви, live цени в € и детектор СЪС шатра -> БЕЗ шатра).";
  }

  const newlyImportedCars: CarListing[] = [];
  const keptExistingCars: CarListing[] = [];
  const priceChangedCars: DetectedPriceChangeInfo[] = [];
  let activeSourceUsed: ScanDiagnostics["activeSourceUsed"] = "mobile_bg";

  if (mobileBgDirectStatus === "ok" && mobileBgDiscovered.length > 0) {
    totalCandidatesFound = mobileBgDiscovered.length;

    // Build cross-source 17-digit mobile.bg ID indexes so `bazar_*` cars & cached records match `mobilebg_*` 1-to-1!
    const prevByMob17 = new Map<string, CarListing>();
    for (const c of prevInventory) {
      const mId =
        extract17DigitMobileId(c.id) ||
        extract17DigitMobileId(c.mobileBgUrl) ||
        extract17DigitMobileId(c.photos?.[0]?.url);
      if (mId && !prevByMob17.has(mId)) {
        prevByMob17.set(mId, c);
      }
    }

    const cachedByMob17 = new Map<string, ScreenedListingRecord>();
    for (const rec of Object.values(updatedScreenedCache)) {
      const mId =
        extract17DigitMobileId(rec.externalId) ||
        extract17DigitMobileId(rec.heroPhotoKey) ||
        extract17DigitMobileId(rec.heroImgUrl);
      if (mId && !cachedByMob17.has(mId)) {
        cachedByMob17.set(mId, rec);
      }
    }

    const mobileToScreen: Array<{
      url: string;
      externalId: string;
      pageNumber: number;
      heroImgUrl?: string;
      existingCar?: CarListing;
      cachedKey: string;
    }> = [];

    for (let i = 0; i < mobileBgDiscovered.length; i++) {
      const item = mobileBgDiscovered[i];
      const mob17 = extract17DigitMobileId(item.externalId);
      const existingCar = prevById.get(item.externalId) || (mob17 ? prevByMob17.get(mob17) : undefined);
      const cached =
        updatedScreenedCache[item.externalId] || (mob17 ? cachedByMob17.get(mob17) : undefined);
      const cachedKey = cached?.externalId || existingCar?.id || item.externalId;

      const action = decideCatalogCardAction({
        card: {
          index: i,
          pageNumber: item.pageNumber,
          externalId: cachedKey,
          slugUrl: item.url,
          heroImgUrl: item.heroImgUrl || "",
          title: existingCar?.title || cached?.title || item.externalId,
        },
        existingCar,
        cached,
        mode,
        strictNoTentOnly,
      });

      if (action === "keep_existing" && existingCar) {
        alreadyKnownCount++;
        keptExistingCars.push(existingCar);
        if (!updatedScreenedCache[cachedKey] && item.heroImgUrl) {
          updatedScreenedCache[cachedKey] = {
            externalId: cachedKey,
            sourceUrl: item.url,
            title: existingCar.title,
            heroImgUrl: item.heroImgUrl,
            heroPhotoKey: extractCanonicalPhotoKey(item.heroImgUrl) || undefined,
            isNoTent: existingCar.isOutdoorDaylight,
            category: "no_tent_varna_glass",
            margin: Number(((existingCar.outdoorConfidence - 0.5) * 0.12).toFixed(4)),
            confidence: existingCar.outdoorConfidence,
            reasonBg: existingCar.outdoorSummary,
            imported: true,
            pageNumber: item.pageNumber,
            screenedAt: Date.now(),
          };
        }
        continue;
      }
      if (action === "skip_rejected") {
        alreadyKnownCount++;
        continue;
      }

      mobileToScreen.push({ ...item, existingCar, cachedKey });
    }

    // Stage 1: Fast 6-parallel cover thumbnail CLIP screening before fetching full 16-photo detail pages
    const mobileAccepted: typeof mobileToScreen = [];
    const batchSize = 6;
    for (let b = 0; b < mobileToScreen.length; b += batchSize) {
      const slice = mobileToScreen.slice(b, b + batchSize);
      const fetchedCovers = await Promise.all(
        slice.map(async (item) => {
          if (!item.heroImgUrl) return { item, buffer: null as Buffer | null };
          try {
            const { buffer } = await fetchAndCachePhoto(item.heroImgUrl, "https://isautovarna.mobile.bg/");
            return { item, buffer };
          } catch {
            return { item, buffer: null as Buffer | null };
          }
        }),
      );

      for (const { item, buffer } of fetchedCovers) {
        totalAnalyzed++;
        if (!buffer) {
          // Missing cover on list card -> inspect detail page directly
          mobileAccepted.push(item);
          continue;
        }
        const score = await classifyNoTentCanopyBuffer(buffer, {
          geminiApiKey,
          allowGeminiTieBreaker,
        });
        if (score.isNoTent || score.isNonExterior || !strictNoTentOnly) {
          mobileAccepted.push(item);
        } else {
          const rec: ScreenedListingRecord = {
            externalId: item.cachedKey,
            sourceUrl: item.url,
            title: item.existingCar?.title || item.externalId,
            heroImgUrl: item.heroImgUrl,
            heroPhotoKey: extractCanonicalPhotoKey(item.heroImgUrl) || undefined,
            isNoTent: false,
            category: score.category,
            margin: score.margin,
            confidence: score.confidence,
            reasonBg: score.reasonBg,
            imported: false,
            pageNumber: item.pageNumber,
            screenedAt: Date.now(),
          };
          updatedScreenedCache[item.cachedKey] = rec;
          skippedUnderTentCount++;
          options?.onCarSkippedTent?.(rec);
        }
      }
    }

    // Stage 2: Parse full detail gallery ONLY for БЕЗ ШАТРА (or non-exterior cover) candidates
    for (let i = 0; i < mobileAccepted.length; i++) {
      if (maxCarsCap > 0 && newlyImportedCars.length + keptExistingCars.length >= maxCarsCap) {
        break;
      }
      const item = mobileAccepted[i];
      report(
        `Анализ на обява БЕЗ шатра ${i + 1}/${mobileAccepted.length} (стр. ${item.pageNumber}/${totalPages})...`,
        25 + Math.round(((i + 1) / Math.max(1, mobileAccepted.length)) * 70),
        { currentPage: item.pageNumber, totalPages },
      );

      try {
        const { status, html } = await fetchHtmlWithOptionalProxy(item.url, options?.proxyUrl);
        if (status >= 200 && status < 400 && !html.includes("технически затруднения")) {
          const parsed = await parseMobileBgDetailHtml(html, item.url, {
            geminiApiKey,
            allowGeminiTieBreaker,
          });
          if (parsed && parsed.photos.length > 0) {
            // Preserve canonical ID & price history if refreshing an existing bazar_* car's updated photos
            const idPreserved: CarListing = item.existingCar
              ? {
                  ...parsed,
                  id: item.existingCar.id,
                  linkedBazarId: item.existingCar.linkedBazarId || parsed.linkedBazarId,
                  previousPriceEur: item.existingCar.previousPriceEur,
                  priceDeltaEur: item.existingCar.priceDeltaEur,
                  priceChangedAt: item.existingCar.priceChangedAt,
                  priceChangedAtSofia: item.existingCar.priceChangedAtSofia,
                  priceChangeSource: item.existingCar.priceChangeSource,
                  priceHistory: item.existingCar.priceHistory,
                }
              : parsed;
            const car = mergeManualPhotoOverrides(idPreserved, item.existingCar);
            const heroUrl = item.heroImgUrl || car.photos[0]?.url || "";
            const recKey = car.id;
            const rec: ScreenedListingRecord = {
              externalId: recKey,
              sourceUrl: item.url,
              title: car.title,
              heroImgUrl: heroUrl,
              heroPhotoKey: extractCanonicalPhotoKey(heroUrl) || undefined,
              galleryFingerprint: buildGalleryPhotoFingerprint(car.photos.map((p) => p.url)),
              detailCheckedAt: Date.now(),
              isNoTent: car.isOutdoorDaylight,
              category: car.isOutdoorDaylight ? "no_tent_open_sky" : "under_tent_shatra",
              margin: Number(((car.outdoorConfidence - 0.5) * 0.1).toFixed(4)),
              confidence: car.outdoorConfidence,
              reasonBg: car.outdoorSummary,
              imported: !strictNoTentOnly || car.isOutdoorDaylight,
              pageNumber: item.pageNumber,
              screenedAt: Date.now(),
            };
            updatedScreenedCache[recKey] = rec;

            if (!strictNoTentOnly || car.isOutdoorDaylight) {
              newlyImportedCars.push(car);
              newlyImportedCount++;
              options?.onCarImported?.(car, item.pageNumber);
            } else {
              skippedUnderTentCount++;
              options?.onCarSkippedTent?.(rec);
            }
          }
        }
        await new Promise((r) => setTimeout(r, 150));
      } catch {
        // Continue politely with next listing
      }
    }
  } else {
    // Path B: Primary Cloud Mirror — paginate dynamically through ALL pages of `https://isautovarna.bazar.bg`
    // (official 1:1 mirror of `isautovarna.mobile.bg` with the exact same `focus.bg/mobile/photosorg/.../big1/`
    // Varna photos and zero Cloudflare geo-blocking), falling back to `isauto.net` only if unreachable.
    let catalogPages: IsAutoCatalogCard[][] = [];
    let mirrorProvider: "bazar_bg_mirror" | "isauto_official_sync" = "bazar_bg_mirror";

    try {
      report("Зареждане на официалния каталог на IS AUTO Варна (mobile.bg / bazar.bg — всички страници)...", 8);
      const bazarSeenIds = new Set<string>();
      let detectedMaxBazarPages = 1;

      for (let pNum = 1; pNum <= Math.min(maxPages, 35); pNum++) {
        const pageUrl =
          pNum === 1
            ? "https://isautovarna.bazar.bg/"
            : `https://isautovarna.bazar.bg/?page=${pNum}`;
        const { status: bStatus, html: bHtml } = await fetchHtmlWithOptionalProxy(
          pageUrl,
          undefined,
          20_000,
        );
        if (bStatus < 200 || bStatus >= 400 || bHtml.length < 2000) {
          break;
        }
        const extracted = extractBazarBgPageCards(bHtml, pNum);
        if (extracted.maxPageDetected > detectedMaxBazarPages) {
          detectedMaxBazarPages = Math.min(maxPages, extracted.maxPageDetected);
        }
        const uniqueOnPage: IsAutoCatalogCard[] = [];
        for (const c of extracted.cards) {
          if (!bazarSeenIds.has(c.externalId)) {
            bazarSeenIds.add(c.externalId);
            uniqueOnPage.push(c);
          }
        }
        if (uniqueOnPage.length === 0) break;
        catalogPages.push(uniqueOnPage);
        if (pNum >= detectedMaxBazarPages && detectedMaxBazarPages > 1 && pNum >= 14) {
          // Continue until an empty page or hard cap so pages beyond visible pagination window (e.g. 11..14+) are crawled!
        }
        await new Promise((r) => setTimeout(r, 120));
      }
    } catch {
      catalogPages = [];
    }

    if (catalogPages.length > 0) {
      mirrorProvider = "bazar_bg_mirror";
      activeSourceUsed = "bazar_bg_mirror";
      if (mobileBgDirectStatus === "geo_blocked_403") {
        mobileBgStatusDetail =
          "isautovarna.mobile.bg върна Cloudflare HTTP 403 за не-български IP. Автоматично прелистване през официалното 1:1 огледало isautovarna.bazar.bg (всички страници + оригинални focus.bg/mobile.bg снимки).";
      }
    } else {
      mirrorProvider = "isauto_official_sync";
      activeSourceUsed = "isauto_official_sync";
      report("Зареждане на официалния каталог на IS AUTO (isauto.net — всички страници)...", 10);

      const { status: catalogStatus, html: indexHtml } = await fetchHtmlWithOptionalProxy(
        "https://isauto.net/avtomobili-i-djipove",
        undefined,
        25_000,
      );
      if (catalogStatus < 200 || catalogStatus >= 400 || indexHtml.length < 2000) {
        throw new Error(`Неуспешно зареждане на каталога на IS AUTO (HTTP ${catalogStatus}).`);
      }

      const catalog = extractIsAutoCatalogPages(indexHtml, 12);
      catalogPages = catalog.pages;
    }

    totalCandidatesFound = catalogPages.reduce((sum, p) => sum + p.length, 0);
    totalPages = Math.max(1, catalogPages.length);
    const pagesLimit = Math.min(catalogPages.length, maxPages);
    const photoReferer = mirrorProvider === "bazar_bg_mirror" ? "https://bazar.bg/" : "https://isauto.net/";

    const allFlatCards = catalogPages.flat();
    const { carByBazarId } =
      mirrorProvider === "bazar_bg_mirror"
        ? resolveUnambiguousBazarMatches(prevInventory, allFlatCards)
        : { carByBazarId: new Map<string, CarListing>() };

    const findMatchingExistingCar = (card: IsAutoCatalogCard): CarListing | undefined => {
      if (mirrorProvider === "bazar_bg_mirror") {
        // Strict 1-to-1 match: exact bazar_<id> / linkedBazarId, or unambiguous legacy isauto_* title prefix ONLY
        return carByBazarId.get(card.externalId);
      }
      return prevById.get(card.externalId);
    };

    let detailMetaFetchesUsed = 0;

    for (let pageIdx = 0; pageIdx < pagesLimit; pageIdx++) {
      if (maxCarsCap > 0 && newlyImportedCars.length + keptExistingCars.length >= maxCarsCap) {
        break;
      }

      const pageNum = pageIdx + 1;
      pagesCrawled = pageNum;
      const pageCards = catalogPages[pageIdx] || [];
      const pagePct = 12 + Math.round(((pageIdx + 0.2) / Math.max(1, pagesLimit)) * 84);

      report(
        `Прелистване на страница ${pageNum}/${totalPages} (${pageCards.length} обяви) • Нови БЕЗ шатра: ${newlyImportedCount}`,
        pagePct,
        { currentPage: pageNum, totalPages },
      );

      const cardsToScreen: IsAutoCatalogCard[] = [];
      const galleryCheckCards: IsAutoCatalogCard[] = [];
      const prefetchedDetailHtmlByCardId = new Map<string, string>();
      const galleryUrlsByCardId = new Map<string, string[]>();
      const forceGalleryProbeCardIds = new Set<string>();

      for (const card of pageCards) {
        const existingCar = findMatchingExistingCar(card);
        const cached = updatedScreenedCache[card.externalId];
        const action = decideCatalogCardAction({
          card,
          existingCar,
          cached,
          mirrorProvider,
          mode,
          strictNoTentOnly,
        });
        if (action === "keep_existing" && existingCar) {
          alreadyKnownCount++;
          let refreshedCar = existingCar;
          if (mirrorProvider === "bazar_bg_mirror") {
            const nowMs = Date.now();
            const applied = applyLiveCardPriceAndDate(existingCar, card, nowMs);
            refreshedCar = applied.updatedCar;
            const shouldFetchDetail =
              applied.priceChange || (applied.needsDetailMeta && detailMetaFetchesUsed < 40);
            if (shouldFetchDetail) {
              detailMetaFetchesUsed++;
              const detail = await fetchExactBazarDetailMeta(card.slugUrl, nowMs);
              if (detail) {
                const exactDate = detail.adDate;
                const nextKind = exactDate
                  ? exactDate.isNightlyAutoRenew
                    ? "auto_renew"
                    : "dealer_edit"
                  : refreshedCar.listingUpdateKind;
                const nextLabel = exactDate
                  ? formatSofiaDateTime(exactDate.timestampMs, exactDate.hasExplicitTime)
                  : refreshedCar.listingUpdatedLabel;
                const useDetailTsForPriceChange = Boolean(
                  applied.priceChange &&
                    exactDate &&
                    !exactDate.isNightlyAutoRenew &&
                    getCalendarDaysAgoSofia(exactDate.timestampMs, nowMs) <= 1,
                );
                const finalChangeTs = useDetailTsForPriceChange
                  ? exactDate!.timestampMs
                  : refreshedCar.priceChangedAt;
                const finalChangeSofia = finalChangeTs
                  ? formatSofiaDateTime(finalChangeTs, true)
                  : refreshedCar.priceChangedAtSofia;

                refreshedCar = {
                  ...refreshedCar,
                  ...(detail.mobileBgUrl ? { mobileBgUrl: detail.mobileBgUrl } : {}),
                  ...(detail.vatNote ? { vatNote: detail.vatNote } : {}),
                  ...(exactDate
                    ? {
                        listingUpdatedAt: exactDate.timestampMs,
                        listingUpdatedLabel: nextLabel,
                        listingUpdateKind: nextKind,
                      }
                    : {}),
                  ...(applied.priceChange && finalChangeTs && finalChangeSofia
                    ? {
                        priceChangedAt: finalChangeTs,
                        priceChangedAtSofia: finalChangeSofia,
                        priceHistory: (refreshedCar.priceHistory || []).map((h, idx) =>
                          idx === 0
                            ? { ...h, detectedAt: finalChangeTs, detectedAtSofia: finalChangeSofia }
                            : h,
                        ),
                      }
                    : {}),
                };
              }
            }
            if (applied.priceChange) {
              const pcInfo: DetectedPriceChangeInfo = {
                ...applied.priceChange,
                car: refreshedCar,
              };
              priceChangedCars.push(pcInfo);
              options?.onPriceChanged?.(pcInfo);
            }
          }
          keptExistingCars.push(refreshedCar);
          const heroKey = extractCanonicalPhotoKey(card.heroImgUrl);
          if (!updatedScreenedCache[card.externalId] || !updatedScreenedCache[card.externalId].heroPhotoKey) {
            updatedScreenedCache[card.externalId] = {
              ...(updatedScreenedCache[card.externalId] || {}),
              externalId: card.externalId,
              sourceUrl: card.slugUrl,
              title: refreshedCar.title,
              heroImgUrl: card.heroImgUrl,
              heroPhotoKey: heroKey || updatedScreenedCache[card.externalId]?.heroPhotoKey,
              listingDateText: card.listingDateText,
              listingUpdatedAt: card.listingUpdatedAt,
              isNoTent: refreshedCar.isOutdoorDaylight,
              category: "no_tent_varna_glass",
              margin: Number(((refreshedCar.outdoorConfidence - 0.5) * 0.12).toFixed(4)),
              confidence: refreshedCar.outdoorConfidence,
              reasonBg: refreshedCar.outdoorSummary,
              imported: true,
              pageNumber: pageNum,
              screenedAt: updatedScreenedCache[card.externalId]?.screenedAt || Date.now(),
            };
          }
        } else if (action === "skip_rejected") {
          alreadyKnownCount++;
        } else if (action === "check_gallery_or_screen") {
          galleryCheckCards.push(card);
        } else {
          cardsToScreen.push(card);
        }
      }

      // Lightweight detail-HTML gallery fingerprint check for recently edited "под шатра" listings:
      // detects `СЪС шатра -> БЕЗ шатра` photo replacements/additions even when the catalog card thumbnail CDN is stale
      // or when outdoor photos were added inside the gallery while photo #0 stayed unchanged!
      for (let g = 0; g < galleryCheckCards.length; g += 6) {
        const gSlice = galleryCheckCards.slice(g, g + 6);
        await Promise.all(
          gSlice.map(async (card) => {
            const cached = updatedScreenedCache[card.externalId];
            try {
              const detRes = await fetchHtmlWithOptionalProxy(card.slugUrl, undefined, 14_000);
              if (detRes.status >= 200 && detRes.status < 400) {
                const gUrls = extractMirrorGalleryUrlsFromHtml(detRes.html, mirrorProvider);
                const newFp = buildGalleryPhotoFingerprint(gUrls);
                const cachedHeroKey =
                  cached?.heroPhotoKey || extractCanonicalPhotoKey(cached?.heroImgUrl);
                const detailCoverKey = extractCanonicalPhotoKey(gUrls[0]);

                if (cached?.galleryFingerprint && newFp && cached.galleryFingerprint === newFp) {
                  // Gallery is 100% unchanged -> update timestamp & skip vision inference!
                  updatedScreenedCache[card.externalId] = {
                    ...cached,
                    heroPhotoKey: cachedHeroKey || undefined,
                    listingDateText: card.listingDateText ?? cached.listingDateText,
                    listingUpdatedAt: card.listingUpdatedAt ?? cached.listingUpdatedAt,
                    detailCheckedAt: Date.now(),
                  };
                  alreadyKnownCount++;
                  return;
                }

                // If legacy cached entry had no galleryFingerprint yet AND detail cover #0 still matches cachedHeroKey,
                // record the baseline galleryFingerprint now; if galleryFingerprint actually changed OR detail cover #0
                // already changed ahead of the catalog thumbnail CDN, re-screen the full gallery!
                const galleryActuallyChanged = Boolean(
                  (cached?.galleryFingerprint && newFp && cached.galleryFingerprint !== newFp) ||
                    (detailCoverKey && cachedHeroKey && detailCoverKey !== cachedHeroKey),
                );
                if (!galleryActuallyChanged && cached && detailCoverKey === cachedHeroKey && newFp) {
                  updatedScreenedCache[card.externalId] = {
                    ...cached,
                    heroPhotoKey: cachedHeroKey,
                    galleryFingerprint: newFp,
                    listingDateText: card.listingDateText ?? cached.listingDateText,
                    listingUpdatedAt: card.listingUpdatedAt ?? cached.listingUpdatedAt,
                    detailCheckedAt: Date.now(),
                  };
                  alreadyKnownCount++;
                  return;
                }

                prefetchedDetailHtmlByCardId.set(card.slugUrl, detRes.html);
                if (gUrls.length > 0) {
                  galleryUrlsByCardId.set(card.externalId, gUrls);
                  if (gUrls[0]) card.heroImgUrl = gUrls[0];
                }
                forceGalleryProbeCardIds.add(card.externalId);
                cardsToScreen.push(card);
                return;
              }
            } catch {
              // On transient network error, keep previous cache record for next cycle
            }
            alreadyKnownCount++;
          }),
        );
      }

      if (cardsToScreen.length === 0) {
        continue;
      }

      // Stage 1: Fast parallel thumbnail fetch + CLIP ViT-B/32 v3 БЕЗ ШАТРА cover screening
      const batchSize = 6;
      const acceptedOnPage: Array<{
        card: IsAutoCatalogCard;
        prefetchedDetailHtml?: string;
      }> = [];

      for (let b = 0; b < cardsToScreen.length; b += batchSize) {
        const slice = cardsToScreen.slice(b, b + batchSize);
        const fetchedCovers = await Promise.all(
          slice.map(async (card) => {
            if (!card.heroImgUrl) return { card, buffer: null as Buffer | null };
            try {
              const { buffer } = await fetchAndCachePhoto(card.heroImgUrl, photoReferer);
              return { card, buffer };
            } catch {
              return { card, buffer: null as Buffer | null };
            }
          }),
        );

        for (const item of fetchedCovers) {
          const { card, buffer } = item;
          totalAnalyzed++;
          if (!buffer) {
            const rec: ScreenedListingRecord = {
              externalId: card.externalId,
              sourceUrl: card.slugUrl,
              title: card.title,
              heroImgUrl: card.heroImgUrl,
              heroPhotoKey: extractCanonicalPhotoKey(card.heroImgUrl) || undefined,
              listingDateText: card.listingDateText,
              listingUpdatedAt: card.listingUpdatedAt,
              isNoTent: false,
              category: "non_exterior",
              margin: -0.5,
              confidence: 0,
              reasonBg: "Липсваща главна снимка",
              imported: false,
              pageNumber: pageNum,
              screenedAt: Date.now(),
            };
            updatedScreenedCache[card.externalId] = rec;
            skippedUnderTentCount++;
            continue;
          }

          let score = await classifyNoTentCanopyBuffer(buffer, {
            geminiApiKey,
            allowGeminiTieBreaker,
          });
          let prefetchedDetailHtml = prefetchedDetailHtmlByCardId.get(card.slugUrl);
          let knownGalleryUrls = galleryUrlsByCardId.get(card.externalId);
          const mustProbeGallery =
            score.isNonExterior || (!score.isNoTent && forceGalleryProbeCardIds.has(card.externalId));

          // Probe across the gallery when cover #0 is non-exterior OR when gallery photos were newly edited
          // (e.g. dealer added outdoor БЕЗ шатра photos #1..#5 before removing an old tent cover #0!)
          if (mustProbeGallery) {
            try {
              if (!prefetchedDetailHtml) {
                const detRes = await fetchHtmlWithOptionalProxy(card.slugUrl);
                if (detRes.status >= 200 && detRes.status < 400) {
                  prefetchedDetailHtml = detRes.html;
                }
              }
              if (prefetchedDetailHtml) {
                const altUrls =
                  knownGalleryUrls ||
                  extractMirrorGalleryUrlsFromHtml(prefetchedDetailHtml, mirrorProvider);
                knownGalleryUrls = altUrls;
                const nAlt = altUrls.length;
                const probeOrder = Array.from(
                  new Set(
                    [
                      1,
                      2,
                      nAlt - 1,
                      Math.floor(nAlt / 2),
                      3,
                      nAlt - 2,
                      Math.floor(nAlt * 0.75),
                      4,
                    ].filter((idx) => idx >= 1 && idx < nAlt),
                  ),
                ).slice(0, 8);

                for (const altIdx of probeOrder) {
                  const altUrl = altUrls[altIdx];
                  try {
                    const altPhoto = await fetchAndCachePhoto(altUrl, photoReferer);
                    const altScore = await classifyNoTentCanopyBuffer(altPhoto.buffer, {
                      geminiApiKey,
                      allowGeminiTieBreaker,
                    });
                    if (score.isNonExterior && !altScore.isNonExterior) {
                      score = altScore;
                      break;
                    }
                    if (!score.isNonExterior && altScore.isNoTent) {
                      score = altScore;
                      break;
                    }
                  } catch {
                    // Try next photo
                  }
                }
              }
            } catch {
              // Keep cover verdict
            }
          }

          if (score.isNoTent || !strictNoTentOnly) {
            acceptedOnPage.push({ card, prefetchedDetailHtml });
          } else {
            const rec: ScreenedListingRecord = {
              externalId: card.externalId,
              sourceUrl: card.slugUrl,
              title: card.title,
              heroImgUrl: card.heroImgUrl,
              heroPhotoKey: extractCanonicalPhotoKey(card.heroImgUrl) || undefined,
              galleryFingerprint: knownGalleryUrls
                ? buildGalleryPhotoFingerprint(knownGalleryUrls)
                : undefined,
              listingDateText: card.listingDateText,
              listingUpdatedAt: card.listingUpdatedAt,
              detailCheckedAt: knownGalleryUrls ? Date.now() : undefined,
              isNoTent: false,
              category: score.category,
              margin: score.margin,
              confidence: score.confidence,
              reasonBg: score.reasonBg,
              imported: false,
              pageNumber: pageNum,
              screenedAt: Date.now(),
            };
            updatedScreenedCache[card.externalId] = rec;
            skippedUnderTentCount++;
            options?.onCarSkippedTent?.(rec);
          }
        }
      }

      // Stage 2: Fetch full detail page & classify complete photo gallery ONLY for verified БЕЗ ШАТРА candidates!
      for (const hit of acceptedOnPage) {
        if (maxCarsCap > 0 && newlyImportedCars.length + keptExistingCars.length >= maxCarsCap) {
          break;
        }
        const { card } = hit;
        report(
          `Стр. ${pageNum}/${totalPages}: импортиране БЕЗ шатра — ${card.title.slice(0, 40)}...`,
          12 + Math.round(((pageIdx + 0.75) / Math.max(1, pagesLimit)) * 84),
          { currentPage: pageNum, totalPages },
        );

        try {
          let detailHtml = hit.prefetchedDetailHtml;
          if (!detailHtml) {
            const detRes = await fetchHtmlWithOptionalProxy(card.slugUrl);
            if (detRes.status >= 200 && detRes.status < 400) {
              detailHtml = detRes.html;
            }
          }
          if (!detailHtml) continue;

          const rawGalleryUrls = extractMirrorGalleryUrlsFromHtml(detailHtml, mirrorProvider);
          const galleryFp = buildGalleryPhotoFingerprint(rawGalleryUrls);

          const parsed =
            mirrorProvider === "bazar_bg_mirror"
              ? await parseBazarBgDetailHtml(detailHtml, card.slugUrl, {
                  geminiApiKey,
                  allowGeminiTieBreaker,
                })
              : await parseIsAutoOfficialDetailHtml(detailHtml, card.slugUrl, {
                  geminiApiKey,
                  allowGeminiTieBreaker,
                });
          if (!parsed || parsed.photos.length < 2) continue;

          const existingCar = findMatchingExistingCar(card) || prevById.get(parsed.id);
          // Preserve verified price history when refreshing an already-imported car's updated photos
          const mergedWithHistory: CarListing =
            existingCar && existingCar.priceHistory && existingCar.priceHistory.length > 0
              ? {
                  ...parsed,
                  previousPriceEur: existingCar.previousPriceEur,
                  priceDeltaEur: existingCar.priceDeltaEur,
                  priceChangedAt: existingCar.priceChangedAt,
                  priceChangedAtSofia: existingCar.priceChangedAtSofia,
                  priceChangeSource: existingCar.priceChangeSource,
                  priceHistory: existingCar.priceHistory,
                }
              : parsed;
          const car = mergeManualPhotoOverrides(mergedWithHistory, existingCar);

          // Multi-photo gallery verification guard: reject if multi-photo analysis detects covered tent/studio!
          if (strictNoTentOnly && !car.isOutdoorDaylight) {
            const rec: ScreenedListingRecord = {
              externalId: card.externalId,
              sourceUrl: card.slugUrl,
              title: car.title,
              heroImgUrl: card.heroImgUrl,
              heroPhotoKey: extractCanonicalPhotoKey(card.heroImgUrl) || undefined,
              galleryFingerprint: galleryFp || undefined,
              listingDateText: card.listingDateText,
              listingUpdatedAt: card.listingUpdatedAt,
              detailCheckedAt: Date.now(),
              isNoTent: false,
              category: "under_tent_shatra",
              margin: Number(((car.outdoorConfidence - 0.5) * 0.1).toFixed(4)),
              confidence: car.outdoorConfidence,
              reasonBg: car.outdoorSummary,
              imported: false,
              pageNumber: pageNum,
              screenedAt: Date.now(),
            };
            updatedScreenedCache[card.externalId] = rec;
            skippedUnderTentCount++;
            options?.onCarSkippedTent?.(rec);
            continue;
          }

          const rec: ScreenedListingRecord = {
            externalId: card.externalId,
            sourceUrl: card.slugUrl,
            title: car.title,
            heroImgUrl: card.heroImgUrl,
            heroPhotoKey: extractCanonicalPhotoKey(card.heroImgUrl) || undefined,
            galleryFingerprint: galleryFp || undefined,
            listingDateText: card.listingDateText,
            listingUpdatedAt: card.listingUpdatedAt,
            detailCheckedAt: Date.now(),
            isNoTent: car.isOutdoorDaylight,
            category: car.isOutdoorDaylight ? "no_tent_varna_glass" : "under_tent_shatra",
            margin: Number(((car.outdoorConfidence - 0.5) * 0.12).toFixed(4)),
            confidence: car.outdoorConfidence,
            reasonBg: car.outdoorSummary,
            imported: true,
            pageNumber: pageNum,
            screenedAt: Date.now(),
          };
          updatedScreenedCache[card.externalId] = rec;

          newlyImportedCars.push(car);
          newlyImportedCount++;
          options?.onCarImported?.(car, pageNum);
          await new Promise((r) => setTimeout(r, 80));
        } catch {
          // Continue politely with next car
        }
      }

      // Per-page durable checkpoint: persist newly imported БЕЗ ШАТРА cars & screenedCache immediately!
      if (cardsToScreen.length > 0 || galleryCheckCards.length > 0) {
        if (newlyImportedCars.length > 0) {
          const snapById = new Map<string, CarListing>();
          const snapBazarIds = new Set<string>();
          for (const c of newlyImportedCars) {
            snapById.set(c.id, c);
            if (c.id.startsWith("bazar_")) snapBazarIds.add(c.id);
            if (c.linkedBazarId) snapBazarIds.add(c.linkedBazarId);
          }
          for (const c of keptExistingCars) {
            if (snapById.has(c.id)) continue;
            if (c.linkedBazarId && snapBazarIds.has(c.linkedBazarId)) continue;
            if (strictNoTentOnly && !c.isOutdoorDaylight) continue;
            snapById.set(c.id, c);
            if (c.id.startsWith("bazar_")) snapBazarIds.add(c.id);
            if (c.linkedBazarId) snapBazarIds.add(c.linkedBazarId);
          }
          for (const c of prevInventory) {
            if (snapById.has(c.id)) continue;
            if (c.linkedBazarId && snapBazarIds.has(c.linkedBazarId)) continue;
            if (strictNoTentOnly && !c.isOutdoorDaylight && c.source !== "manual_import") continue;
            snapById.set(c.id, c);
          }
          const snapList = Array.from(snapById.values()).sort((a, b) => {
            if (a.isOutdoorDaylight !== b.isOutdoorDaylight) return a.isOutdoorDaylight ? -1 : 1;
            const numDiff = extractNumericListingId(b.id) - extractNumericListingId(a.id);
            return numDiff !== 0 ? numDiff : b.scannedAt - a.scannedAt;
          });
          await updateInventoryAtomic((latestOnDisk) => {
            const latestById = new Map(latestOnDisk.map((c) => [c.id, c]));
            const mergedSnap = snapList.map((car) => {
              const live = latestById.get(car.id);
              return live ? mergeManualPhotoOverrides(car, live) : car;
            });
            const mergedIds = new Set(mergedSnap.map((c) => c.id));
            for (const live of latestOnDisk) {
              if (live.source === "manual_import" && !mergedIds.has(live.id)) {
                mergedSnap.unshift(live);
                mergedIds.add(live.id);
              }
            }
            return { cars: mergedSnap, result: mergedSnap };
          });
        }
        await options?.onPageCheckpoint?.({
          pageNumber: pageNum,
          totalPages,
          updatedScreenedCache,
          newlyImportedCount,
          skippedUnderTentCount,
        });
      }
    }
  }

  // Merge inventory cleanly preserving manual imports, unique existing outdoor cars, and newly imported cars
  const byId = new Map<string, CarListing>();
  const seenBazarIds = new Set<string>();
  const seenSignatures = new Set<string>();
  const seenTitleBySource = new Map<string, Set<string>>();
  const seenPhysicalSpecs = new Map<string, { source: string; priceEur: number }>();

  const buildPhysicalSpecKey = (c: CarListing): string => {
    const make4 = String(c.specs?.make || "")
      .toLowerCase()
      .replace(/[^a-z0-9]/g, "")
      .slice(0, 4);
    const yr = c.specs?.year || 0;
    const km = c.specs?.mileageKm || 0;
    const hp = c.specs?.powerHp || 0;
    if (make4.length < 3 || yr < 1990 || km <= 0 || hp <= 0) return "";
    return `${make4}|${yr}|${km}|${hp}`;
  };

  const registerCar = (c: CarListing) => {
    if (byId.has(c.id)) return;
    const canonicalBazarId = c.id.startsWith("bazar_") ? c.id : c.linkedBazarId;
    if (canonicalBazarId && seenBazarIds.has(canonicalBazarId)) return;
    if (c.carSignature && seenSignatures.has(c.carSignature)) return;

    // Cross-source title dedup ONLY (never collide two distinct bazar_<id> listings by title!)
    const tKey = normalizeCarTitleDedupKey(c.title);
    if (tKey.length >= 20) {
      for (const [otherSrc, keySet] of seenTitleBySource.entries()) {
        if (otherSrc === c.source) continue;
        for (const existingKey of keySet) {
          if (existingKey === tKey || existingKey.startsWith(tKey) || tKey.startsWith(existingKey)) {
            return;
          }
        }
      }
    }

    const pKey = buildPhysicalSpecKey(c);
    if (pKey) {
      const prevSpec = seenPhysicalSpecs.get(pKey);
      if (
        prevSpec &&
        prevSpec.source !== c.source &&
        Math.abs((prevSpec.priceEur || 0) - (c.priceEur || 0)) <= 500
      ) {
        return;
      }
    }

    byId.set(c.id, c);
    if (canonicalBazarId) seenBazarIds.add(canonicalBazarId);
    if (c.carSignature) seenSignatures.add(c.carSignature);
    if (tKey.length >= 20) {
      if (!seenTitleBySource.has(c.source)) seenTitleBySource.set(c.source, new Set());
      seenTitleBySource.get(c.source)!.add(tKey);
    }
    if (pKey && !seenPhysicalSpecs.has(pKey)) {
      seenPhysicalSpecs.set(pKey, { source: c.source, priceEur: c.priceEur || 0 });
    }
  };

  if (mode === "watch_new") {
    for (const c of newlyImportedCars) registerCar(c);
    for (const c of keptExistingCars) registerCar(c);
    for (const c of prevInventory) registerCar(c);
  } else {
    // full_all_pages: keep manual imports, kept live cars, newly imported cars, and unique verified outdoor cars from complementary source
    for (const c of prevInventory) {
      if (c.source === "manual_import") registerCar(c);
    }
    for (const c of keptExistingCars) {
      if (!strictNoTentOnly || c.isOutdoorDaylight) registerCar(c);
    }
    for (const c of newlyImportedCars) {
      if (!strictNoTentOnly || c.isOutdoorDaylight) registerCar(c);
    }
    // Preserve unique verified БЕЗ ШАТРА cars from isauto.net not present on bazar.bg mirror
    for (const c of prevInventory) {
      if (c.isOutdoorDaylight && c.source === "isauto_official_sync") {
        registerCar(c);
      }
    }
  }

  const merged = Array.from(byId.values()).sort((a, b) => {
    if (a.isOutdoorDaylight !== b.isOutdoorDaylight) {
      return a.isOutdoorDaylight ? -1 : 1;
    }
    const numDiff = extractNumericListingId(b.id) - extractNumericListingId(a.id);
    if (numDiff !== 0) return numDiff;
    return b.scannedAt - a.scannedAt;
  });

  const finalMerged = await updateInventoryAtomic((latestOnDisk) => {
    const latestById = new Map(latestOnDisk.map((c) => [c.id, c]));
    const withConcurrentOverrides = merged.map((car) => {
      const live = latestById.get(car.id);
      return live ? mergeManualPhotoOverrides(car, live) : car;
    });
    // Also preserve any manual_import added concurrently while scan was running
    const mergedIds = new Set(withConcurrentOverrides.map((c) => c.id));
    for (const live of latestOnDisk) {
      if (live.source === "manual_import" && !mergedIds.has(live.id)) {
        withConcurrentOverrides.push(live);
      }
    }
    return { cars: withConcurrentOverrides, result: withConcurrentOverrides };
  });

  const outdoorSelectedCount = finalMerged.filter((c) => c.isOutdoorDaylight).length;
  const indoorRejectedCount = skippedUnderTentCount;

  const diagnostics: ScanDiagnostics = {
    startedAt,
    finishedAt: Date.now(),
    primaryTarget: dealerUrl,
    mobileBgDirectStatus,
    mobileBgStatusDetail,
    activeSourceUsed,
    totalCandidatesFound,
    totalAnalyzed,
    outdoorSelectedCount,
    indoorRejectedCount,
    pagesCrawled,
    totalPages,
    newlyImportedCount,
    alreadyKnownCount,
    skippedUnderTentCount,
    priceChangesCount: priceChangedCars.length,
    mode,
  };
  await saveScanDiagnostics(diagnostics);

  const ledger = await readPublishedLedger();
  const hydrated = finalMerged.map((c) => ({
    ...c,
    publishedInfo: findPublishedRecordForCar(c, ledger),
  }));

  const priceSuffix =
    priceChangedCars.length > 0 ? ` • Променени цени: ${priceChangedCars.length}` : "";
  report(
    newlyImportedCount > 0
      ? `Готово! Прелистени ${pagesCrawled}/${totalPages} страници — импортирани ${newlyImportedCount} нови коли БЕЗ шатра${priceSuffix}.`
      : `Готово! Прелистени ${pagesCrawled}/${totalPages} страници — няма нови обяви БЕЗ шатра (общо ${outdoorSelectedCount} в автопарка${priceSuffix}).`,
    100,
    { currentPage: pagesCrawled, totalPages },
  );

  return { cars: hydrated, newlyImportedCars, priceChangedCars, diagnostics, updatedScreenedCache };
}

/**
 * Fast live price-change & `isautovarna.mobile.bg` update-date synchronizer for ALL БЕЗ ШАТРА cars (~6–10s).
 * Crawls all live pages of IS AUTO Varna's 1:1 `mobile.bg` mirror (`isautovarna.bazar.bg`), matches each
 * outdoor car strictly 1-to-1 by exact listing ID (never colliding distinct trims or comparing stale `isauto.net`
 * prices), fetches exact `HH:mm` timestamps to separate real daytime dealer edits from nightly `01:xx` automated
 * renewals, and saves updated inventory.
 */
export async function syncOutdoorCarPricesAndDates(options?: {
  fetchExactTimeForRecent?: boolean;
  resetUnverifiedPriceChanges?: boolean;
}): Promise<{
  cars: CarListing[];
  priceChangedCars: DetectedPriceChangeInfo[];
  matchedOutdoorCount: number;
  checkedAt: number;
}> {
  const nowMs = Date.now();
  const prevInventory = await readInventory();
  const bazarCards: IsAutoCatalogCard[] = [];
  const seenBazar = new Set<string>();

  // 1. Crawl all live pages of isautovarna.bazar.bg (1:1 mirror of isautovarna.mobile.bg)
  for (let pNum = 1; pNum <= 35; pNum++) {
    const pageUrl =
      pNum === 1 ? "https://isautovarna.bazar.bg/" : `https://isautovarna.bazar.bg/?page=${pNum}`;
    try {
      const { status, html } = await fetchHtmlWithOptionalProxy(pageUrl, undefined, 20_000);
      if (status < 200 || status >= 400 || html.length < 2000) break;
      const { cards } = extractBazarBgPageCards(html, pNum);
      let added = 0;
      for (const card of cards) {
        if (!seenBazar.has(card.externalId)) {
          seenBazar.add(card.externalId);
          bazarCards.push(card);
          added++;
        }
      }
      if (added === 0) break;
      await new Promise((r) => setTimeout(r, 80));
    } catch {
      break;
    }
  }

  // 2. Strict 1-to-1 matching (ZERO cross-car title collisions!)
  const { cardByCarId } = resolveUnambiguousBazarMatches(prevInventory, bazarCards);

  const priceChangedCars: DetectedPriceChangeInfo[] = [];
  const detailTasks: Array<{ idx: number; url: string; isPriceChanged: boolean }> = [];
  let matchedOutdoorCount = 0;

  const updatedList: CarListing[] = prevInventory.map((rawCar, idx) => {
    if (!rawCar.isOutdoorDaylight) return rawCar;

    const car = options?.resetUnverifiedPriceChanges ? clearPriceChangeFields(rawCar) : rawCar;
    const liveCard = cardByCarId.get(car.id);

    if (!liveCard) {
      return {
        ...car,
        priceBaselineSource:
          car.priceBaselineSource ||
          (car.source === "isauto_official_sync" ? "isauto_net" : "bazar_bg_mirror"),
        priceLastCheckedAt: nowMs,
      };
    }
    matchedOutdoorCount++;

    const applied = applyLiveCardPriceAndDate(car, liveCard, nowMs);
    const nextCar = applied.updatedCar;

    if (applied.priceChange) {
      priceChangedCars.push(applied.priceChange);
      detailTasks.push({ idx, url: liveCard.slugUrl, isPriceChanged: true });
    } else if (
      options?.fetchExactTimeForRecent !== false &&
      (applied.needsDetailMeta || options?.resetUnverifiedPriceChanges)
    ) {
      detailTasks.push({ idx, url: liveCard.slugUrl, isPriceChanged: false });
    }

    return nextCar;
  });

  // 3. Fetch exact HH:mm `Публикувана/обновена` timestamps, VAT notes, and canonical mobile.bg listing URLs
  const tasksToRun = detailTasks.slice(0, 160);
  for (let i = 0; i < tasksToRun.length; i += 8) {
    const batch = tasksToRun.slice(i, i + 8);
    await Promise.all(
      batch.map(async (t) => {
        const detail = await fetchExactBazarDetailMeta(t.url, nowMs);
        if (!detail) return;
        const cur = updatedList[t.idx];
        const exactDate = detail.adDate;
        const exactSofia = exactDate
          ? formatSofiaDateTime(exactDate.timestampMs, exactDate.hasExplicitTime)
          : cur.listingUpdatedLabel;
        const nextKind: CarListing["listingUpdateKind"] = exactDate
          ? exactDate.isNightlyAutoRenew
            ? "auto_renew"
            : "dealer_edit"
          : cur.listingUpdateKind;

        const useDetailTsForPriceChange = Boolean(
          t.isPriceChanged &&
            exactDate &&
            !exactDate.isNightlyAutoRenew &&
            getCalendarDaysAgoSofia(exactDate.timestampMs, nowMs) <= 1,
        );
        const finalChangeTs = useDetailTsForPriceChange
          ? exactDate!.timestampMs
          : cur.priceChangedAt;
        const finalChangeSofia = finalChangeTs
          ? formatSofiaDateTime(finalChangeTs, true)
          : cur.priceChangedAtSofia;

        const patched: CarListing = {
          ...cur,
          ...(detail.mobileBgUrl ? { mobileBgUrl: detail.mobileBgUrl } : {}),
          ...(detail.vatNote ? { vatNote: detail.vatNote } : {}),
          ...(detail.priceEur && detail.priceEur > 0 && Math.abs(detail.priceEur - cur.priceEur) < MIN_CONFIRMED_PRICE_CHANGE_EUR
            ? { priceEur: detail.priceEur, priceText: formatPriceEurBg(detail.priceEur) }
            : {}),
          ...(exactDate
            ? {
                listingUpdatedAt: exactDate.timestampMs,
                listingUpdatedLabel: exactSofia,
                listingUpdateKind: nextKind,
              }
            : {}),
          ...(t.isPriceChanged && finalChangeTs && finalChangeSofia
            ? {
                priceChangedAt: finalChangeTs,
                priceChangedAtSofia: finalChangeSofia,
                priceHistory: (cur.priceHistory || []).map((h, hIdx) =>
                  hIdx === 0
                    ? { ...h, detectedAt: finalChangeTs, detectedAtSofia: finalChangeSofia }
                    : h,
                ),
              }
            : {}),
        };
        updatedList[t.idx] = patched;
        const pcIdx = priceChangedCars.findIndex((p) => p.car.id === cur.id);
        if (pcIdx >= 0) priceChangedCars[pcIdx] = { ...priceChangedCars[pcIdx], car: patched };
      }),
    );
  }

  const persistedUpdatedList = await updateInventoryAtomic((latestCars) => {
    const updatedById = new Map(updatedList.map((c) => [c.id, c]));
    const mergedLatest = latestCars.map((existing) => {
      const updated = updatedById.get(existing.id);
      if (!updated) return existing;
      // Preserve any concurrent manual photo overrides applied while price sync was running
      const withOverrides = mergeManualPhotoOverrides(updated, existing);
      return withOverrides;
    });
    // Include any cars present in updatedList that weren't in latestCars (rare)
    const latestIds = new Set(latestCars.map((c) => c.id));
    for (const c of updatedList) {
      if (!latestIds.has(c.id)) mergedLatest.push(c);
    }
    return { cars: mergedLatest, result: mergedLatest };
  });

  const ledger = await readPublishedLedger();
  const hydrated = persistedUpdatedList.map((c) => ({
    ...c,
    publishedInfo: findPublishedRecordForCar(c, ledger),
  }));

  return {
    cars: hydrated,
    priceChangedCars,
    matchedOutdoorCount,
    checkedAt: nowMs,
  };
}

/**
 * Allows direct import of a single mobile.bg / bazar.bg / isauto.net URL or raw pasted HTML page from the user's browser.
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

  const settings = await readSettings().catch(() => null);
  const geminiApiKey = String(settings?.geminiApiKey || process.env.GEMINI_API_KEY || "").trim();
  const parseOpts = {
    geminiApiKey: geminiApiKey || undefined,
    allowGeminiTieBreaker: Boolean(geminiApiKey),
  };

  let car: CarListing | null = null;
  if (url.includes("bazar.bg")) {
    car = await parseBazarBgDetailHtml(html, url, parseOpts);
  } else if (url.includes("isauto.net") && !html.includes("mobile.bg")) {
    car = await parseIsAutoOfficialDetailHtml(html, url, parseOpts);
  } else {
    car = await parseMobileBgDetailHtml(html, url, parseOpts);
  }

  if (!car || car.photos.length === 0) {
    throw new Error("Не бяха открити валидни данни и снимки за автомобил в подадената страница.");
  }

  car.source = params.html ? "manual_import" : car.source;

  const finalCar = await updateInventoryAtomic((existing) => {
    const prevSame = existing.find((c) => c.id === car!.id);
    const mergedCar = prevSame ? mergeManualPhotoOverrides(car!, prevSame) : car!;
    const filtered = existing.filter((c) => c.id !== mergedCar.id);
    return { cars: [mergedCar, ...filtered], result: mergedCar };
  });

  return finalCar;
}
