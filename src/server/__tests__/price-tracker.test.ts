import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  evaluateCarPriceFreshness,
  filterAndSortOutdoorCarsForPrices,
  formatPriceDeltaEurBg,
  formatPriceEurBg,
  parseBulgarianListingDate,
  parseListingPriceEur,
} from "../../shared/price-tracker.js";
import {
  applyLiveCardPriceAndDate,
  normalizeCarTitleDedupKey,
  resolveUnambiguousBazarMatches,
  titlesMatchUnambiguously,
  type IsAutoCatalogCard,
} from "../scraper.js";
import type { CarListing } from "../../shared/types.js";

function makeBaseCar(overrides: Partial<CarListing>): CarListing {
  return {
    id: "bazar_1",
    externalId: "bazar_1",
    source: "bazar_bg_mirror",
    sourceUrl: "https://bazar.bg/obiava-1/test",
    mobileBgUrl: "https://isautovarna.mobile.bg/obiava-11700000000000001",
    title: "Test Car",
    priceText: "20 000 €",
    priceEur: 20000,
    priceBaselineSource: "bazar_bg_mirror",
    specs: {
      make: "Test",
      model: "Car",
      year: 2020,
      fuel: "Дизелов",
      powerHp: 250,
      displacementCc: 3000,
      transmission: "Автоматична",
      bodyType: "Джип",
      mileageKm: 100000,
      color: "Черен",
      euroStandard: "Евро 6",
      city: "Варна",
    },
    extras: [],
    exteriorExtras: [],
    interiorExtras: [],
    description: "",
    dealerName: "IS AUTO Варна",
    dealerCity: "Варна",
    dealerAddress: "Варна",
    dealerPhone: "0899 266 666",
    photos: [],
    isOutdoorDaylight: true,
    outdoorConfidence: 0.95,
    outdoorSummary: "БЕЗ шатра",
    carSignature: "sig_1",
    scannedAt: Date.now(),
    ...overrides,
  };
}

async function runTests() {
  console.log("=== Testing Price Change Tracker & Anti-False-Positive Guards ===");

  // 1. Decimal-safe EUR & BGN price parsing
  assert.equal(parseListingPriceEur("74 900 €"), 74900);
  assert.equal(parseListingPriceEur("66 417.50 €"), 66418, "Must round decimal cents instead of concatenating");
  assert.equal(parseListingPriceEur("122 659,17 €"), 122659);
  assert.equal(parseListingPriceEur("49 900 EUR"), 49900);
  assert.equal(parseListingPriceEur("97 596 лв."), 49900);
  assert.equal(parseListingPriceEur("По запитване"), 0);
  assert.equal(parseListingPriceEur("Договаряне"), 0);
  assert.equal(formatPriceDeltaEurBg(-10000), "-10 000 €");
  assert.equal(formatPriceDeltaEurBg(3000), "+3 000 €");
  assert.equal(formatPriceEurBg(74900), "74 900 €");
  console.log("  ✔ Decimal-safe EUR/BGN price parsing & formatting passed");

  // 2. Bulgarian mobile.bg / bazar.bg listing date parsing & nightly 01:xx auto-renew detection
  const fixedNow = Date.UTC(2026, 11, 10, 8, 30, 0); // 10 Dec 2026 10:30 Sofia (EET = UTC+2)
  const todaySimple = parseBulgarianListingDate("днес", fixedNow);
  assert.ok(todaySimple, "Must parse Cyrillic 'днес'");
  assert.equal(todaySimple.hasExplicitTime, false);
  assert.equal(todaySimple.isNightlyAutoRenew, false);

  const todayNightAuto = parseBulgarianListingDate("Публикувана/обновена днес в 01:29 ч.", fixedNow);
  assert.ok(todayNightAuto, "Must parse 'Публикувана/обновена днес в 01:29 ч.'");
  assert.equal(todayNightAuto.hasExplicitTime, true);
  assert.equal(todayNightAuto.label, "Днес в 01:29 ч.");
  assert.equal(todayNightAuto.isNightlyAutoRenew, true, "01:29 AM must be flagged as bazar.bg nightly auto-renew");

  const todayDayEdit = parseBulgarianListingDate("Публикувана/обновена днес в 09:36 ч.", fixedNow);
  assert.ok(todayDayEdit);
  assert.equal(todayDayEdit.isNightlyAutoRenew, false, "09:36 AM is a genuine daytime dealer edit");

  const yestExact = parseBulgarianListingDate("Публикувана/обновена вчера в 10:29 ч.", fixedNow);
  assert.ok(yestExact, "Must parse 'Публикувана/обновена вчера в 10:29 ч.'");
  assert.equal(yestExact.label, "Вчера в 10:29 ч.");
  assert.equal(yestExact.isNightlyAutoRenew, false);
  assert.ok(todayDayEdit.timestampMs > yestExact.timestampMs, "Today timestamp must be newer than yesterday");

  const dec8 = parseBulgarianListingDate("Публикувана/обновена на 08 декември в 14:47 ч.", fixedNow);
  assert.ok(dec8);
  assert.equal(dec8.label, "08 дек. 2026, 14:47 ч.");

  const old2024 = parseBulgarianListingDate("Публикувана/обновена на 17 октомври 2024г. в 10:12 ч.", fixedNow);
  assert.ok(old2024);
  assert.equal(old2024.label, "17 окт. 2024, 10:12 ч.");
  console.log("  ✔ Bulgarian date parsing & nightly 01:xx auto-renew detection passed");

  // 3. Anti-collision: distinct Audi Q6 & Audi A8 listings must NEVER share a key or match each other!
  assert.notEqual(
    normalizeCarTitleDedupKey("Audi Q6 100kWh/Quattro/Sline/Камера 360/Distronic/"),
    normalizeCarTitleDedupKey("Audi Q6 100kWh/Quattro/Sline/Distronic/Камера 360/Дисп.Пас"),
    "Two distinct Audi Q6 listings must NEVER collide",
  );
  assert.notEqual(
    normalizeCarTitleDedupKey("Audi A8 4.2TDI/Quattro/Обдухване/Подгрев/Камера/"),
    normalizeCarTitleDedupKey("Audi A8 4.2TDI/QUATTRO/Обдухване/Камера/Bose/Distronic"),
    "Two distinct Audi A8 4.2TDI listings must NEVER collide",
  );
  assert.equal(
    titlesMatchUnambiguously(
      "Jaguar F-PACE 3.0d/Virtual/HuD/Камера/Панорама/Меридиан/Lane Assist",
      "Jaguar F-PACE 3.0d/Virtual/HuD/Камера/Панорама/Меридиан/Lane Ass",
    ),
    true,
    "Full prefix match must link bazar.bg truncated title to isauto.net full title",
  );

  const q6A = makeBaseCar({
    id: "bazar_51620754",
    externalId: "bazar_51620754",
    title: "Audi Q6 100kWh/Quattro/Sline/Камера 360/Distronic/",
    priceEur: 66418,
  });
  const a8A = makeBaseCar({
    id: "bazar_52048244",
    externalId: "bazar_52048244",
    title: "Audi A8 4.2TDI/Quattro/Обдухване/Подгрев/Камера/",
    priceEur: 24900,
  });
  const jagLegacy = makeBaseCar({
    id: "isauto_937",
    externalId: "isauto_937",
    source: "isauto_official_sync",
    priceBaselineSource: "isauto_net",
    title: "Jaguar F-PACE 3.0d/Virtual/HuD/Камера/Панорама/Меридиан/Lane Assist",
    priceEur: 16900,
    priceText: "16 900 €",
  });

  const liveCards: IsAutoCatalogCard[] = [
    {
      index: 0,
      pageNumber: 1,
      externalId: "bazar_51620754",
      slugUrl: "https://bazar.bg/obiava-51620754/audi-q6",
      heroImgUrl: "",
      title: "Audi Q6 100kWh/Quattro/Sline/Камера 360/Distronic/",
      priceEur: 66418,
    },
    {
      index: 1,
      pageNumber: 6,
      externalId: "bazar_56874866",
      slugUrl: "https://bazar.bg/obiava-56874866/audi-q6-other",
      heroImgUrl: "",
      title: "Audi Q6 100kWh/Quattro/Sline/Distronic/Камера 360/Дисп.Пас",
      priceEur: 66900,
    },
    {
      index: 2,
      pageNumber: 10,
      externalId: "bazar_55836712",
      slugUrl: "https://bazar.bg/obiava-55836712/audi-a8-other",
      heroImgUrl: "",
      title: "Audi A8 4.2TDI/QUATTRO/Обдухване/Камера/Bose/Distronic",
      priceEur: 23900,
    },
    {
      index: 3,
      pageNumber: 12,
      externalId: "bazar_52048244",
      slugUrl: "https://bazar.bg/obiava-52048244/audi-a8",
      heroImgUrl: "",
      title: "Audi A8 4.2TDI/Quattro/Обдухване/Подгрев/Камера/",
      priceEur: 24900,
    },
    {
      index: 4,
      pageNumber: 4,
      externalId: "bazar_55678298",
      slugUrl: "https://bazar.bg/obiava-55678298/jaguar-f-pace",
      heroImgUrl: "",
      title: "Jaguar F-PACE 3.0d/Virtual/HuD/Камера/Панорама/Меридиан/Lane Ass",
      priceEur: 19900,
    },
  ];

  const { cardByCarId, carByBazarId } = resolveUnambiguousBazarMatches([q6A, a8A, jagLegacy], liveCards);
  assert.equal(cardByCarId.get("bazar_51620754")?.externalId, "bazar_51620754");
  assert.equal(carByBazarId.get("bazar_56874866"), undefined, "Distinct Audi Q6 must NOT match bazar_51620754");
  assert.equal(carByBazarId.get("bazar_55836712"), undefined, "Distinct Audi A8 must NOT match bazar_52048244");
  assert.equal(cardByCarId.get("isauto_937")?.externalId, "bazar_55678298");
  console.log("  ✔ Strict 1-to-1 bazar matching prevented Audi Q6 & Audi A8 cross-car collisions");

  // 4. Regression: Jaguar F-PACE legacy isauto.net (16 900 €) -> live bazar.bg (19 900 €) must NOT fire a fake price change!
  const jagFirstAlign = applyLiveCardPriceAndDate(jagLegacy, liveCards[4], fixedNow);
  assert.equal(jagFirstAlign.priceChange, undefined, "First-time alignment from stale isauto.net must NEVER fabricate a price change");
  assert.equal(jagFirstAlign.updatedCar.priceEur, 19900, "Must silently align price to real mobile.bg/bazar.bg price");
  assert.equal(jagFirstAlign.updatedCar.linkedBazarId, "bazar_55678298");
  assert.equal(jagFirstAlign.updatedCar.priceBaselineSource, "bazar_bg_mirror");
  assert.equal(evaluateCarPriceFreshness(jagFirstAlign.updatedCar, {}, fixedNow).hasConfirmedPriceChange, false);

  // 5. Tiny 1 EUR rounding drift must NOT fire a price change
  const jagRounding = applyLiveCardPriceAndDate(
    jagFirstAlign.updatedCar,
    { ...liveCards[4], priceEur: 19901 },
    fixedNow + 60_000,
  );
  assert.equal(jagRounding.priceChange, undefined, "1 EUR rounding drift must NOT fire a price change");
  assert.equal(jagRounding.updatedCar.priceEur, 19901);

  // 6. Genuine subsequent mobile.bg price drop (>= 50 EUR) on the EXACT SAME linked listing MUST fire!
  const jagRealDrop = applyLiveCardPriceAndDate(
    jagFirstAlign.updatedCar,
    { ...liveCards[4], priceEur: 18500 },
    fixedNow + 3_600_000,
  );
  assert.ok(jagRealDrop.priceChange, "Real subsequent price drop on same bazar listing MUST trigger confirmed price change");
  assert.equal(jagRealDrop.priceChange.previousPriceEur, 19900);
  assert.equal(jagRealDrop.priceChange.newPriceEur, 18500);
  assert.equal(jagRealDrop.priceChange.deltaEur, -1400);
  assert.equal(evaluateCarPriceFreshness(jagRealDrop.updatedCar, {}, fixedNow + 3_600_000).hasConfirmedPriceChange, true);
  console.log("  ✔ Jaguar F-PACE baseline alignment, 1 EUR rounding guard, and genuine live drop detection passed");

  // 7. Freshness evaluation, nightly auto-renew isolation, print-invalidation, and strict БЕЗ ШАТРА filter
  const mockCars: Array<Partial<CarListing> & Pick<CarListing, "id" | "title" | "isOutdoorDaylight" | "priceEur" | "specs">> = [
    {
      id: "outdoor_drop",
      title: "Porsche Cayenne S Coupe",
      isOutdoorDaylight: true,
      priceEur: 49900,
      previousPriceEur: 59900,
      priceDeltaEur: -10000,
      priceChangeSource: "detected_live_diff",
      priceChangedAt: todayDayEdit.timestampMs,
      listingUpdatedAt: todayDayEdit.timestampMs,
      listingUpdatedLabel: "10 дек. 2026, 09:36 ч.",
      listingUpdateKind: "dealer_edit",
      specs: { make: "Porsche", model: "Cayenne", year: 2020, fuel: "Бензинов", powerHp: 440, displacementCc: 2900, transmission: "Автоматична", bodyType: "Джип", mileageKm: 157000, color: "Черен", euroStandard: "Евро 6", city: "Варна" },
    },
    {
      id: "outdoor_recent_no_diff",
      title: "Mercedes-Benz EQS 53 AMG",
      isOutdoorDaylight: true,
      priceEur: 74900,
      listingUpdatedAt: dec8.timestampMs,
      listingUpdatedLabel: dec8.label,
      listingUpdateKind: "dealer_edit",
      specs: { make: "Mercedes-Benz", model: "EQS", year: 2022, fuel: "Електрически", powerHp: 658, displacementCc: 0, transmission: "Автоматична", bodyType: "Седан", mileageKm: 26000, color: "Син", euroStandard: "Евро 6", city: "Варна" },
    },
    {
      id: "outdoor_night_autorenew",
      title: "Jaguar F-PACE 3.0d",
      isOutdoorDaylight: true,
      priceEur: 19900,
      listingUpdatedAt: todayNightAuto.timestampMs,
      listingUpdatedLabel: "10 дек. 2026, 01:29 ч.",
      listingUpdateKind: "auto_renew",
      specs: { make: "Jaguar", model: "F-PACE", year: 2016, fuel: "Дизелов", powerHp: 300, displacementCc: 3000, transmission: "Автоматична", bodyType: "Джип", mileageKm: 179000, color: "Син", euroStandard: "Евро 6", city: "Варна" },
    },
    {
      id: "outdoor_old",
      title: "BMW M6 V10",
      isOutdoorDaylight: true,
      priceEur: 25514,
      listingUpdatedAt: old2024.timestampMs,
      listingUpdatedLabel: old2024.label,
      listingUpdateKind: "dealer_edit",
      specs: { make: "BMW", model: "M6", year: 2006, fuel: "Бензинов", powerHp: 507, displacementCc: 5000, transmission: "Автоматична", bodyType: "Купе", mileageKm: 120000, color: "Бял", euroStandard: "Евро 4", city: "Варна" },
    },
    {
      id: "indoor_shatra_ignored",
      title: "Audi SQ7 Sofia Shatra",
      isOutdoorDaylight: false,
      priceEur: 39900,
      previousPriceEur: 45900,
      priceDeltaEur: -6000,
      priceChangedAt: todayDayEdit.timestampMs,
      listingUpdatedAt: todayDayEdit.timestampMs,
      specs: { make: "Audi", model: "SQ7", year: 2019, fuel: "Дизелов", powerHp: 435, displacementCc: 4000, transmission: "Автоматична", bodyType: "Джип", mileageKm: 150000, color: "Черен", euroStandard: "Евро 6", city: "София" },
    },
  ];

  // Must exclude indoor_shatra_ignored completely!
  const allOutdoor = filterAndSortOutdoorCarsForPrices(mockCars, "all", "recent_activity", "", {}, fixedNow);
  assert.equal(allOutdoor.length, 4, "Must include ONLY БЕЗ ШАТРА outdoor cars");
  assert.equal(allOutdoor[0].car.id, "outdoor_drop", "Confirmed unprinted price change must sort first");

  // Nightly 01:29 auto-renew must NOT pollute last_24h / last_3d / last_7d, and MUST appear in auto_renew
  assert.equal(filterAndSortOutdoorCarsForPrices(mockCars, "confirmed_changed", "recent_activity", "", {}, fixedNow).length, 1);
  assert.equal(filterAndSortOutdoorCarsForPrices(mockCars, "last_24h", "recent_activity", "", {}, fixedNow).length, 1, "Must exclude 01:29 auto-renew from Днес / Вчера");
  assert.equal(filterAndSortOutdoorCarsForPrices(mockCars, "last_3d", "recent_activity", "", {}, fixedNow).length, 2, "Must exclude 01:29 auto-renew from Последни 3 дни");
  assert.equal(filterAndSortOutdoorCarsForPrices(mockCars, "auto_renew", "recent_activity", "", {}, fixedNow).length, 1, "Must isolate 01:29 auto-renew into Авто-обновени");
  assert.equal(filterAndSortOutdoorCarsForPrices(mockCars, "older_30d", "recent_activity", "", {}, fixedNow).length, 1);

  // Legacy cross-site diff must NEVER evaluate as confirmed price change
  const poisoned = evaluateCarPriceFreshness(
    {
      ...mockCars[2],
      previousPriceEur: 16900,
      priceDeltaEur: 3000,
      priceChangedAt: todayNightAuto.timestampMs,
      priceChangeSource: "mobile_vs_isauto_diff",
    },
    {},
    fixedNow,
  );
  assert.equal(poisoned.hasConfirmedPriceChange, false, "Cross-site mobile_vs_isauto_diff must NEVER count as confirmed price change");

  // Print tracking + auto-reopen on future price edit
  const fBeforePrint = evaluateCarPriceFreshness(mockCars[0], {}, fixedNow);
  assert.equal(fBeforePrint.needsNewPrint, true);
  const fAfterPrint = evaluateCarPriceFreshness(
    mockCars[0],
    { outdoor_drop: { printedAt: fixedNow, printedPriceEur: 49900 } },
    fixedNow,
  );
  assert.equal(fAfterPrint.isPrintedAtCurrentPrice, true);
  assert.equal(fAfterPrint.needsNewPrint, false);

  const rePricedCar = { ...mockCars[0], previousPriceEur: 49900, priceEur: 47900, priceDeltaEur: -2000 };
  const fAfterSecondDrop = evaluateCarPriceFreshness(
    rePricedCar,
    { outdoor_drop: { printedAt: fixedNow, printedPriceEur: 49900 } },
    fixedNow,
  );
  assert.equal(
    fAfterSecondDrop.needsNewPrint,
    true,
    "Must automatically flip back to 'За печат' when price changes again after printing!",
  );
  console.log("  ✔ Filter periods, nightly auto-renew isolation, print-marker auto-invalidation, and БЕЗ ШАТРА isolation passed");

  // 8. Verify live synced data/inventory.json has clean prices, zero false positives on Jaguar F-PACE, and real mobile.bg dates
  const invPath = path.resolve(process.cwd(), "data/inventory.json");
  if (fs.existsSync(invPath)) {
    const inv: CarListing[] = JSON.parse(fs.readFileSync(invPath, "utf8"));
    const outdoor = inv.filter((c) => c.isOutdoorDaylight);
    const withDates = outdoor.filter((c) => Boolean(c.listingUpdatedAt && c.listingUpdatedLabel));
    const confirmed = outdoor.filter((c) => evaluateCarPriceFreshness(c).hasConfirmedPriceChange);
    const autoRenewed = outdoor.filter((c) => evaluateCarPriceFreshness(c).isAutoRenewed);
    const jaguar = outdoor.find((c) => /jaguar\s+f-pace/i.test(c.title));
    const minDates = outdoor.length >= 130 ? 130 : Math.max(1, Math.floor(outdoor.length * 0.85));
    const minObiava = outdoor.length >= 130 ? 100 : Math.max(1, Math.floor(outdoor.length * 0.7));
    assert.ok(
      withDates.length >= minDates,
      `Expected >= ${minDates} outdoor cars with mobile.bg dates (out of ${outdoor.length}), got ${withDates.length}`,
    );
    const withObiava = outdoor.filter((c) => c.mobileBgUrl && c.mobileBgUrl.includes("obiava-"));
    assert.ok(
      withObiava.length >= minObiava,
      `Expected >= ${minObiava} outdoor cars linked to real mobile.bg obiava- URLs (out of ${outdoor.length}), got ${withObiava.length}`,
    );
    if (jaguar) {
      assert.equal(
        evaluateCarPriceFreshness(jaguar).hasConfirmedPriceChange,
        false,
        "Jaguar F-PACE must NOT show a false price change",
      );
      assert.ok(
        Boolean(
          (jaguar.mobileBgUrl && jaguar.mobileBgUrl.includes("isautovarna.mobile.bg")) ||
            (jaguar.sourceUrl && jaguar.sourceUrl.includes("isauto.net")),
        ),
        "Jaguar F-PACE must be linked to its real IS AUTO Varna listing URL",
      );
    }
    console.log(
      `  ✔ Verified live inventory: ${outdoor.length} БЕЗ ШАТРА cars (${withDates.length} synced with mobile.bg, ${autoRenewed.length} nightly auto-renewed, ${confirmed.length} confirmed price changes)!`,
    );
  }

  console.log("=== ALL PRICE TRACKER TESTS PASSED ===");
}

runTests().catch((err) => {
  console.error("TEST FAILED:", err);
  process.exit(1);
});
