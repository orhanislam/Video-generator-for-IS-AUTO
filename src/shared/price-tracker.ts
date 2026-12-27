import type { CarListing, PriceChangeEntry } from "./types.js";

export const MIN_CONFIRMED_PRICE_CHANGE_EUR = 50;

export type PriceChangeFilterMode =
  | "all"
  | "confirmed_changed"
  | "needs_print"
  | "last_24h"
  | "last_3d"
  | "last_7d"
  | "last_30d"
  | "auto_renew"
  | "older_30d";

export type PriceChangeSortMode =
  | "recent_activity"
  | "biggest_drop"
  | "biggest_increase"
  | "price_desc"
  | "price_asc";

export interface PrintedPriceMarker {
  printedAt: number;
  printedPriceEur: number;
}

export interface CarPriceFreshness {
  hasConfirmedPriceChange: boolean;
  needsNewPrint: boolean;
  isPrintedAtCurrentPrice: boolean;
  isAutoRenewed: boolean;
  hasLiveMirrorBaseline: boolean;
  priceChangedAt: number | null;
  listingUpdatedAt: number | null;
  effectiveDateAt: number;
  effectiveDaysAgo: number | null;
  priceChangedDaysAgo: number | null;
  listingUpdatedDaysAgo: number | null;
  urgency:
    | "price_changed_recent"
    | "price_changed_older"
    | "updated_24h"
    | "updated_3d"
    | "updated_7d"
    | "updated_30d"
    | "auto_renew"
    | "older";
  primaryStatusLabel: string;
  relativeTimeBg: string;
}

const BG_MONTHS: Record<string, number> = {
  януари: 0,
  ян: 0,
  февруари: 1,
  фев: 1,
  март: 2,
  мар: 2,
  април: 3,
  апр: 3,
  май: 4,
  юни: 5,
  юли: 6,
  август: 7,
  авг: 7,
  септември: 8,
  сеп: 8,
  октомври: 9,
  окт: 9,
  ноември: 10,
  ное: 10,
  декември: 11,
  дек: 11,
};

const BG_MONTH_SHORT = [
  "ян.",
  "фев.",
  "мар.",
  "апр.",
  "май",
  "юни",
  "юли",
  "авг.",
  "сеп.",
  "окт.",
  "ное.",
  "дек.",
];

/**
 * Computes Sofia local calendar parts (year, month 0..11, day, hour, minute) for any Unix timestamp.
 */
function getSofiaParts(ms: number): {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
} {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/Sofia",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(new Date(ms));
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value || "0");
  return {
    year: get("year"),
    month: Math.max(0, get("month") - 1),
    day: get("day"),
    hour: get("hour") % 24,
    minute: get("minute"),
  };
}

/**
 * Converts a Europe/Sofia wall-clock date/time into an accurate UTC Unix timestamp (handling EET/EEST DST).
 */
function sofiaWallTimeToUtcMs(
  year: number,
  month0: number,
  day: number,
  hour = 12,
  minute = 0,
): number {
  const targetAsUtc = Date.UTC(year, month0, day, hour, minute, 0);
  let candidateUtc = targetAsUtc;
  for (let pass = 0; pass < 2; pass++) {
    const actual = getSofiaParts(candidateUtc);
    const actualAsUtc = Date.UTC(
      actual.year,
      actual.month,
      actual.day,
      actual.hour,
      actual.minute,
      0,
    );
    const diffMs = targetAsUtc - actualAsUtc;
    if (diffMs === 0) break;
    candidateUtc += diffMs;
  }
  return candidateUtc;
}

/**
 * Formats a Unix timestamp cleanly in Europe/Sofia timezone (e.g. "10 дек. 2026, 01:29 ч." or "08 дек. 2026").
 */
export function formatSofiaDateTime(tsMs: number, includeTime = true): string {
  if (!Number.isFinite(tsMs) || tsMs <= 0) return "";
  const p = getSofiaParts(tsMs);
  const dd = String(p.day).padStart(2, "0");
  const mon = BG_MONTH_SHORT[p.month] || "";
  if (!includeTime) {
    return `${dd} ${mon} ${p.year}`;
  }
  const hh = String(p.hour).padStart(2, "0");
  const mm = String(p.minute).padStart(2, "0");
  return `${dd} ${mon} ${p.year}, ${hh}:${mm} ч.`;
}

/**
 * Formats a EUR integer consistently for Bulgarian UI (`74 900 €`).
 */
function formatGroupedInt(n: number): string {
  return String(Math.round(Math.abs(n))).replace(/\B(?=(\d{3})+(?!\d))/g, " ");
}

export function formatPriceEurBg(priceEur: number): string {
  const n = Math.round(Number(priceEur) || 0);
  if (n <= 0) return "По запитване";
  return `${formatGroupedInt(n)} €`;
}

/**
 * Formats a signed EUR price delta (`-10 000 €` or `+3 000 €`).
 */
export function formatPriceDeltaEurBg(deltaEur: number): string {
  const n = Math.round(Number(deltaEur) || 0);
  if (n === 0) return "0 €";
  const sign = n > 0 ? "+" : "-";
  return `${sign}${formatGroupedInt(n)} €`;
}

/**
 * Accurately parses Bulgarian listing prices including decimal cents (`66 417.50 €` -> 66418,
 * `122 659,17 €` -> 122659, `49 900 €` -> 49900, `97 596 лв.` -> 49900).
 */
export function parseListingPriceEur(rawText: string): number {
  const clean = String(rawText || "").replace(/\u00a0/g, " ").trim();
  if (!clean || /договаряне|запитване/i.test(clean)) return 0;

  const hasEur = /(?:€|eur|евро)/i.test(clean);
  const hasBgn = /(?:лв\.?|bgn)/i.test(clean);
  const isBgn = hasBgn && !hasEur;

  // Bounded 1-to-7 digit or thousands-grouped price token so preceding model/year digits
  // (e.g. "Mercedes S 500 2021 74 900 €", "49,900 €", or "125,900.50 EUR") never concatenate into the price.
  const priceTokenPat =
    "(?<![\\d.,])([1-9][ \\t.,]\\d{3}[ \\t.,]\\d{3}(?:[.,]\\d{1,2})?|\\d{1,3}[ \\t.,]\\d{3}(?:[.,]\\d{1,2})?|\\d{1,7}(?:[.,]\\d{1,2})?)(?!\\d)";

  let rawNum: string | null = null;
  if (hasEur) {
    const eurAfterAll = [...clean.matchAll(new RegExp(`${priceTokenPat}\\s*(?:€|eur|евро)`, "gi"))];
    const eurBeforeAll = [...clean.matchAll(new RegExp(`(?:€|eur|евро)\\s*${priceTokenPat}`, "gi"))];
    rawNum = eurAfterAll[0]?.[1] ?? eurBeforeAll[0]?.[1] ?? null;
  } else if (hasBgn) {
    const bgnAfterAll = [...clean.matchAll(new RegExp(`${priceTokenPat}\\s*(?:лв\\.?|bgn)`, "gi"))];
    const bgnBeforeAll = [...clean.matchAll(new RegExp(`(?:лв\\.?|bgn)\\s*${priceTokenPat}`, "gi"))];
    rawNum = bgnAfterAll[0]?.[1] ?? bgnBeforeAll[0]?.[1] ?? null;
  }
  if (!rawNum) {
    const numMatch = clean.match(new RegExp(priceTokenPat));
    rawNum = numMatch?.[1] ?? null;
  }
  if (!rawNum) return 0;

  const token = rawNum.replace(/\s+/g, "");
  // Detect decimal cents suffix like `.50` or `,17` (strictly 2 digits after last separator when thousands grouping is also present, or 1-2 digits otherwise)
  const decMatch = token.match(/^([\d.,]+)[.,](\d{1,2})$/);
  let parsed = 0;
  if (decMatch) {
    const intPart = decMatch[1].replace(/[.,]/g, "");
    const fracPart = decMatch[2];
    parsed = Number(`${intPart}.${fracPart}`);
  } else {
    parsed = Number(token.replace(/[.,]/g, ""));
  }

  if (!Number.isFinite(parsed) || parsed <= 0) return 0;
  return isBgn ? Math.round(parsed / 1.95583) : Math.round(parsed);
}

/**
 * Detects `bazar.bg`'s automated nightly dealer-sync / VIP renewal batch (01:00–01:59 Europe/Sofia),
 * which bumps ~45% of IS AUTO Varna listings every night without any real dealer price or content edit.
 */
export function isBazarNightlyAutoRenew(tsMs: number, hasExplicitTime: boolean): boolean {
  if (!hasExplicitTime || !Number.isFinite(tsMs) || tsMs <= 0) return false;
  const p = getSofiaParts(tsMs);
  return p.hour === 1;
}

/**
 * Parses real Bulgarian update timestamps from `isautovarna.mobile.bg` & `isautovarna.bazar.bg`:
 * - "днес" / "Публикувана/обновена днес в 09:36 ч."
 * - "вчера" / "Публикувана/обновена вчера в 10:29 ч."
 * - "08 декември" / "Публикувана/обновена на 08 декември в 14:47 ч."
 * - "17 октомври 2024г. в 10:12 ч." / "22 декември 2025г."
 * - "10.12.2026 14:30" / "преди 3 дни"
 */
export function parseBulgarianListingDate(
  rawText: string,
  nowMs = Date.now(),
): {
  timestampMs: number;
  label: string;
  hasExplicitTime: boolean;
  isNightlyAutoRenew: boolean;
} | null {
  const raw = String(rawText || "").replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim();
  if (!raw) return null;

  const low = raw.toLowerCase();
  const nowSofia = getSofiaParts(nowMs);
  // Require either "в HH:MM", trailing "ч", leading 2-digit padded hour after date/comma/space,
  // and exclude scale ratios like "мащаб 1:18" / "01:18" unless accompanied by "в" or "ч."!
  const timeMatch =
    low.match(/(?:(?<![а-яa-z0-9])в\s+)([01]?\d|2[0-3]):([0-5]\d)(?:\s*ч\.?)?(?!\d)/i) ||
    low.match(/(?<![а-яa-z0-9:])([01]?\d|2[0-3]):([0-5]\d)\s*ч\.?(?![а-яa-z0-9])/i) ||
    (!/мащаб|scale|съотношение/i.test(low)
      ? low.match(/(?:(?:\d{4}\s*г?\.?|днес|вчера|[а-я]{3,10})[\s,]+)(?:в\s+)?([01]\d|2[0-3]):([0-5]\d)(?![:\d])/i)
      : null);
  const hasExplicitTime = Boolean(timeMatch);
  const hour = timeMatch ? Math.min(23, Number(timeMatch[1])) : 12;
  const minute = timeMatch ? Math.min(59, Number(timeMatch[2])) : 0;

  if (/(?:^|[^а-яёa-z0-9])днес(?:$|[^а-яёa-z0-9])/i.test(low)) {
    const ts = sofiaWallTimeToUtcMs(
      nowSofia.year,
      nowSofia.month,
      nowSofia.day,
      hasExplicitTime ? hour : Math.min(nowSofia.hour, 12),
      hasExplicitTime ? minute : 0,
    );
    const clampedTs = Math.min(ts, nowMs);
    return {
      timestampMs: clampedTs,
      label: hasExplicitTime
        ? `Днес в ${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")} ч.`
        : `Днес (${formatSofiaDateTime(clampedTs, false)})`,
      hasExplicitTime,
      isNightlyAutoRenew: hasExplicitTime && hour === 1,
    };
  }

  if (/(?:^|[^а-яёa-z0-9])вчера(?:$|[^а-яёa-z0-9])/i.test(low)) {
    const yestBase = sofiaWallTimeToUtcMs(nowSofia.year, nowSofia.month, nowSofia.day, 12, 0) - 86_400_000;
    const yParts = getSofiaParts(yestBase);
    const ts = sofiaWallTimeToUtcMs(yParts.year, yParts.month, yParts.day, hour, minute);
    return {
      timestampMs: ts,
      label: hasExplicitTime
        ? `Вчера в ${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")} ч.`
        : `Вчера (${formatSofiaDateTime(ts, false)})`,
      hasExplicitTime,
      isNightlyAutoRenew: hasExplicitTime && hour === 1,
    };
  }

  const agoDaysMatch = low.match(/преди\s+(\d{1,3})\s+(?:ден|дни|дена)/i);
  if (agoDaysMatch) {
    const days = Number(agoDaysMatch[1]) || 0;
    const ts = nowMs - days * 86_400_000;
    return {
      timestampMs: ts,
      label: formatSofiaDateTime(ts, false),
      hasExplicitTime: false,
      isNightlyAutoRenew: false,
    };
  }

  // DD monthName [YYYYг.] [в HH:MM ч.] — scan all matches so leading text like "15 минути" / "VIP 7 дни" does not mask the real date
  for (const bgDateMatch of low.matchAll(/(\d{1,2})\s+([а-я]+)\.?(?:\s+(\d{4})\s*г?\.?)?/gi)) {
    const day = Number(bgDateMatch[1]);
    const monKey = bgDateMatch[2].toLowerCase();
    const month0 = BG_MONTHS[monKey];
    if (month0 !== undefined && day >= 1 && day <= 31) {
      let year = bgDateMatch[3] ? Number(bgDateMatch[3]) : nowSofia.year;
      let ts = sofiaWallTimeToUtcMs(year, month0, day, hour, minute);
      // If no year was given and date appears >2 days in the future, it belongs to the previous calendar year
      if (!bgDateMatch[3] && ts > nowMs + 2 * 86_400_000) {
        year -= 1;
        ts = sofiaWallTimeToUtcMs(year, month0, day, hour, minute);
      }
      return {
        timestampMs: ts,
        label: formatSofiaDateTime(ts, hasExplicitTime),
        hasExplicitTime,
        isNightlyAutoRenew: hasExplicitTime && hour === 1,
      };
    }
  }

  // Numeric DD.MM.YYYY [HH:MM]
  const numDateMatch = low.match(/(\d{1,2})\.(\d{1,2})\.(\d{4})/);
  if (numDateMatch) {
    const day = Number(numDateMatch[1]);
    const month0 = Number(numDateMatch[2]) - 1;
    const year = Number(numDateMatch[3]);
    if (month0 >= 0 && month0 <= 11 && day >= 1 && day <= 31) {
      const ts = sofiaWallTimeToUtcMs(year, month0, day, hour, minute);
      return {
        timestampMs: ts,
        label: formatSofiaDateTime(ts, hasExplicitTime),
        hasExplicitTime,
        isNightlyAutoRenew: hasExplicitTime && hour === 1,
      };
    }
  }

  return null;
}

/**
 * Computes human-readable Bulgarian calendar-day distance in Europe/Sofia ("днес", "вчера", "преди 4 дни", ...).
 */
export function getCalendarDaysAgoSofia(tsMs: number, nowMs = Date.now()): number {
  if (!Number.isFinite(tsMs) || tsMs <= 0) return 9999;
  const a = getSofiaParts(nowMs);
  const b = getSofiaParts(tsMs);
  const utcA = Date.UTC(a.year, a.month, a.day);
  const utcB = Date.UTC(b.year, b.month, b.day);
  return Math.max(0, Math.round((utcA - utcB) / 86_400_000));
}

export function formatRelativeDaysBg(tsMs: number, nowMs = Date.now()): string {
  const days = getCalendarDaysAgoSofia(tsMs, nowMs);
  if (days === 0) return "днес";
  if (days === 1) return "вчера";
  if (days < 30) return `преди ${days} дни`;
  if (days < 365) {
    const months = Math.min(11, Math.floor(days / 30));
    return months <= 1 ? "преди 1 месец" : `преди ${months} мес.`;
  }
  const years = Math.max(1, Math.floor(days / 365));
  return years === 1 ? "преди 1 год." : `преди ${years} год.`;
}

/**
 * Evaluates a car's price-change status, genuine mobile.bg dealer update recency (excluding nightly 01:xx
 * automated bazar.bg renewals), and whether a new price sheet should be printed.
 */
export function evaluateCarPriceFreshness(
  car: Pick<
    CarListing,
    | "id"
    | "priceEur"
    | "previousPriceEur"
    | "priceDeltaEur"
    | "priceChangedAt"
    | "listingUpdatedAt"
    | "listingUpdatedLabel"
  > &
    Partial<
      Pick<
        CarListing,
        "source" | "linkedBazarId" | "priceBaselineSource" | "priceChangeSource" | "listingUpdateKind"
      >
    >,
  printedMap: Record<string, PrintedPriceMarker> = {},
  nowMs = Date.now(),
): CarPriceFreshness {
  const hasConfirmedPriceChange = Boolean(
    car.priceChangeSource !== "mobile_vs_isauto_diff" &&
      car.priceChangedAt &&
      car.previousPriceEur &&
      car.previousPriceEur > 0 &&
      car.priceEur > 0 &&
      Math.abs(car.priceEur - car.previousPriceEur) >= MIN_CONFIRMED_PRICE_CHANGE_EUR,
  );

  const hasLiveMirrorBaseline = Boolean(
    car.priceBaselineSource === "bazar_bg_mirror" ||
      car.priceBaselineSource === "mobile_bg_live" ||
      car.source === "bazar_bg_mirror" ||
      car.source === "mobile_bg" ||
      Boolean(car.linkedBazarId),
  );

  const isAutoRenewed = Boolean(
    !hasConfirmedPriceChange &&
      (car.listingUpdateKind === "auto_renew" ||
        (!car.listingUpdateKind &&
          car.listingUpdatedLabel &&
          /\b01:\d{2}\b/.test(car.listingUpdatedLabel))),
  );

  const marker = printedMap[car.id];
  const isPrintedAtCurrentPrice = Boolean(
    marker && marker.printedPriceEur === car.priceEur && marker.printedPriceEur > 0,
  );
  const needsNewPrint = hasConfirmedPriceChange && !isPrintedAtCurrentPrice;

  const priceChangedAt = hasConfirmedPriceChange && car.priceChangedAt ? car.priceChangedAt : null;
  const listingUpdatedAt = car.listingUpdatedAt && car.listingUpdatedAt > 0 ? car.listingUpdatedAt : null;
  const genuineDealerUpdatedAt = !isAutoRenewed ? listingUpdatedAt : null;
  const effectiveDateAt = Math.max(priceChangedAt || 0, genuineDealerUpdatedAt || 0);

  const priceChangedDaysAgo = priceChangedAt ? getCalendarDaysAgoSofia(priceChangedAt, nowMs) : null;
  const listingUpdatedDaysAgo = listingUpdatedAt ? getCalendarDaysAgoSofia(listingUpdatedAt, nowMs) : null;
  const effectiveDaysAgo = effectiveDateAt > 0 ? getCalendarDaysAgoSofia(effectiveDateAt, nowMs) : null;

  let urgency: CarPriceFreshness["urgency"] = "older";
  if (hasConfirmedPriceChange) {
    urgency = (priceChangedDaysAgo ?? 999) <= 14 ? "price_changed_recent" : "price_changed_older";
  } else if (isAutoRenewed) {
    urgency = "auto_renew";
  } else if (effectiveDaysAgo !== null) {
    if (effectiveDaysAgo <= 1) urgency = "updated_24h";
    else if (effectiveDaysAgo <= 3) urgency = "updated_3d";
    else if (effectiveDaysAgo <= 7) urgency = "updated_7d";
    else if (effectiveDaysAgo <= 30) urgency = "updated_30d";
  }

  let primaryStatusLabel = hasLiveMirrorBaseline ? "Без скорошна дата" : "Само в isauto.net";
  if (hasConfirmedPriceChange && priceChangedAt) {
    primaryStatusLabel = `Нова цена (${formatRelativeDaysBg(priceChangedAt, nowMs)})`;
  } else if (isAutoRenewed) {
    primaryStatusLabel = "Авто-обновена (без промяна)";
  } else if (genuineDealerUpdatedAt) {
    const rel = formatRelativeDaysBg(genuineDealerUpdatedAt, nowMs);
    primaryStatusLabel =
      rel === "днес" ? "Редакция днес" : rel === "вчера" ? "Редакция вчера" : `Обновена ${rel}`;
  }

  return {
    hasConfirmedPriceChange,
    needsNewPrint,
    isPrintedAtCurrentPrice,
    isAutoRenewed,
    hasLiveMirrorBaseline,
    priceChangedAt,
    listingUpdatedAt,
    effectiveDateAt,
    effectiveDaysAgo,
    priceChangedDaysAgo,
    listingUpdatedDaysAgo,
    urgency,
    primaryStatusLabel,
    relativeTimeBg: effectiveDateAt > 0 ? formatRelativeDaysBg(effectiveDateAt, nowMs) : "—",
  };
}

/**
 * Filters and sorts ONLY БЕЗ ШАТРА (`isOutdoorDaylight`) cars for the Editor's Price-Change & Print view.
 */
export function filterAndSortOutdoorCarsForPrices<
  T extends Pick<
    CarListing,
    | "id"
    | "title"
    | "isOutdoorDaylight"
    | "priceEur"
    | "previousPriceEur"
    | "priceDeltaEur"
    | "priceChangedAt"
    | "listingUpdatedAt"
    | "listingUpdatedLabel"
    | "specs"
  > &
    Partial<
      Pick<
        CarListing,
        "source" | "linkedBazarId" | "priceBaselineSource" | "priceChangeSource" | "listingUpdateKind"
      >
    >,
>(
  cars: T[],
  filter: PriceChangeFilterMode,
  sort: PriceChangeSortMode,
  searchQuery = "",
  printedMap: Record<string, PrintedPriceMarker> = {},
  nowMs = Date.now(),
): Array<{ car: T; freshness: CarPriceFreshness }> {
  const q = searchQuery.trim().toLowerCase();

  const outdoorWithFreshness = cars
    .filter((c) => c.isOutdoorDaylight)
    .map((car) => ({
      car,
      freshness: evaluateCarPriceFreshness(car, printedMap, nowMs),
    }))
    .filter(({ car, freshness }) => {
      if (q) {
        const hay = `${car.title} ${car.specs?.make || ""} ${car.specs?.model || ""} ${car.specs?.year || ""} ${car.priceEur}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }

      switch (filter) {
        case "confirmed_changed":
          return freshness.hasConfirmedPriceChange;
        case "needs_print":
          return freshness.needsNewPrint;
        case "last_24h":
          return freshness.effectiveDaysAgo !== null && freshness.effectiveDaysAgo <= 1;
        case "last_3d":
          return freshness.effectiveDaysAgo !== null && freshness.effectiveDaysAgo <= 3;
        case "last_7d":
          return freshness.effectiveDaysAgo !== null && freshness.effectiveDaysAgo <= 7;
        case "last_30d":
          return freshness.effectiveDaysAgo !== null && freshness.effectiveDaysAgo <= 30;
        case "auto_renew":
          return freshness.isAutoRenewed;
        case "older_30d":
          return (
            !freshness.isAutoRenewed &&
            (freshness.effectiveDaysAgo === null || freshness.effectiveDaysAgo > 30)
          );
        case "all":
        default:
          return true;
      }
    });

  const getEffectiveDelta = (car: T): number =>
    car.priceDeltaEur ??
    (car.previousPriceEur && car.previousPriceEur > 0 ? car.priceEur - car.previousPriceEur : 0);

  outdoorWithFreshness.sort((a, b) => {
    if (sort === "biggest_drop") {
      const da = a.freshness.hasConfirmedPriceChange ? getEffectiveDelta(a.car) : 1e9;
      const db = b.freshness.hasConfirmedPriceChange ? getEffectiveDelta(b.car) : 1e9;
      if (da !== db) return da - db;
      return b.freshness.effectiveDateAt - a.freshness.effectiveDateAt;
    }
    if (sort === "biggest_increase") {
      const da = a.freshness.hasConfirmedPriceChange ? getEffectiveDelta(a.car) : -1e9;
      const db = b.freshness.hasConfirmedPriceChange ? getEffectiveDelta(b.car) : -1e9;
      if (da !== db) return db - da;
      return b.freshness.effectiveDateAt - a.freshness.effectiveDateAt;
    }
    if (sort === "price_desc") {
      return (b.car.priceEur || 0) - (a.car.priceEur || 0);
    }
    if (sort === "price_asc") {
      return (a.car.priceEur || 0) - (b.car.priceEur || 0);
    }
    // Default `recent_activity`: unprinted confirmed price changes -> confirmed price changes -> newest genuine dealer edit -> auto-renewed/older
    if (a.freshness.needsNewPrint !== b.freshness.needsNewPrint) {
      return a.freshness.needsNewPrint ? -1 : 1;
    }
    if (a.freshness.hasConfirmedPriceChange !== b.freshness.hasConfirmedPriceChange) {
      return a.freshness.hasConfirmedPriceChange ? -1 : 1;
    }
    if (b.freshness.effectiveDateAt !== a.freshness.effectiveDateAt) {
      return b.freshness.effectiveDateAt - a.freshness.effectiveDateAt;
    }
    return (b.car.priceEur || 0) - (a.car.priceEur || 0);
  });

  return outdoorWithFreshness;
}

/**
 * Merges a newly detected price into a car's existing price history without duplicate consecutive entries.
 */
export function buildUpdatedPriceHistory(
  existing: PriceChangeEntry[] | undefined,
  nextEntry: PriceChangeEntry,
): PriceChangeEntry[] {
  const list = Array.isArray(existing) ? [...existing] : [];
  const last = list[0];
  if (
    last &&
    last.priceEur === nextEntry.priceEur &&
    last.previousPriceEur === nextEntry.previousPriceEur &&
    Math.abs(last.detectedAt - nextEntry.detectedAt) < 12 * 3_600_000
  ) {
    return list;
  }
  return [nextEntry, ...list].slice(0, 20);
}
