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
import type { CarListing } from "../../shared/types.js";

async function runTests() {
  console.log("=== Testing Price Change Tracker & mobile.bg Update Date Filter ===");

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

  // 2. Bulgarian mobile.bg / bazar.bg listing date parsing (including Cyrillic 'днес'/'вчера'!)
  const fixedNow = Date.UTC(2026, 11, 10, 8, 30, 0); // 10 Dec 2026 10:30 Sofia (EET = UTC+2)
  const todaySimple = parseBulgarianListingDate("днес", fixedNow);
  assert.ok(todaySimple, "Must parse Cyrillic 'днес'");
  assert.equal(todaySimple.hasExplicitTime, false);

  const todayExact = parseBulgarianListingDate("Публикувана/обновена днес в 01:29 ч.", fixedNow);
  assert.ok(todayExact, "Must parse 'Публикувана/обновена днес в 01:29 ч.'");
  assert.equal(todayExact.hasExplicitTime, true);
  assert.equal(todayExact.label, "Днес в 01:29 ч.");

  const yestExact = parseBulgarianListingDate("Публикувана/обновена вчера в 10:29 ч.", fixedNow);
  assert.ok(yestExact, "Must parse 'Публикувана/обновена вчера в 10:29 ч.'");
  assert.equal(yestExact.label, "Вчера в 10:29 ч.");
  assert.ok(todayExact.timestampMs > yestExact.timestampMs, "Today timestamp must be newer than yesterday");

  const dec8 = parseBulgarianListingDate("Публикувана/обновена на 08 декември в 14:47 ч.", fixedNow);
  assert.ok(dec8);
  assert.equal(dec8.label, "08 дек. 2026, 14:47 ч.");

  const old2024 = parseBulgarianListingDate("Публикувана/обновена на 17 октомври 2024г. в 10:12 ч.", fixedNow);
  assert.ok(old2024);
  assert.equal(old2024.label, "17 окт. 2024, 10:12 ч.");
  console.log("  ✔ Bulgarian mobile.bg/bazar.bg date parsing passed (днес/вчера/exact HH:mm/2024г.)");

  // 3. Freshness evaluation, print-invalidation on re-price, and strict БЕЗ ШАТРА filter
  const mockCars: Array<Partial<CarListing> & Pick<CarListing, "id" | "title" | "isOutdoorDaylight" | "priceEur" | "specs">> = [
    {
      id: "outdoor_drop",
      title: "Porsche Cayenne S Coupe",
      isOutdoorDaylight: true,
      priceEur: 49900,
      previousPriceEur: 59900,
      priceDeltaEur: -10000,
      priceChangedAt: todayExact.timestampMs,
      listingUpdatedAt: todayExact.timestampMs,
      listingUpdatedLabel: todayExact.label,
      specs: { make: "Porsche", model: "Cayenne", year: 2020, fuel: "Бензинов", powerHp: 440, displacementCc: 2900, transmission: "Автоматична", bodyType: "Джип", mileageKm: 157000, color: "Черен", euroStandard: "Евро 6", city: "Варна" },
    },
    {
      id: "outdoor_recent_no_diff",
      title: "Mercedes-Benz EQS 53 AMG",
      isOutdoorDaylight: true,
      priceEur: 74900,
      listingUpdatedAt: dec8.timestampMs,
      listingUpdatedLabel: dec8.label,
      specs: { make: "Mercedes-Benz", model: "EQS", year: 2022, fuel: "Електрически", powerHp: 658, displacementCc: 0, transmission: "Автоматична", bodyType: "Седан", mileageKm: 26000, color: "Син", euroStandard: "Евро 6", city: "Варна" },
    },
    {
      id: "outdoor_old",
      title: "BMW M6 V10",
      isOutdoorDaylight: true,
      priceEur: 25514,
      listingUpdatedAt: old2024.timestampMs,
      listingUpdatedLabel: old2024.label,
      specs: { make: "BMW", model: "M6", year: 2006, fuel: "Бензинов", powerHp: 507, displacementCc: 5000, transmission: "Автоматична", bodyType: "Купе", mileageKm: 120000, color: "Бял", euroStandard: "Евро 4", city: "Варна" },
    },
    {
      id: "indoor_shatra_ignored",
      title: "Audi SQ7 Sofia Shatra",
      isOutdoorDaylight: false,
      priceEur: 39900,
      previousPriceEur: 45900,
      priceDeltaEur: -6000,
      priceChangedAt: todayExact.timestampMs,
      listingUpdatedAt: todayExact.timestampMs,
      specs: { make: "Audi", model: "SQ7", year: 2019, fuel: "Дизелов", powerHp: 435, displacementCc: 4000, transmission: "Автоматична", bodyType: "Джип", mileageKm: 150000, color: "Черен", euroStandard: "Евро 6", city: "София" },
    },
  ];

  // Must exclude indoor_shatra_ignored completely!
  const allOutdoor = filterAndSortOutdoorCarsForPrices(mockCars, "all", "recent_activity", "", {}, fixedNow);
  assert.equal(allOutdoor.length, 3, "Must include ONLY БЕЗ ШАТРА outdoor cars");
  assert.equal(allOutdoor[0].car.id, "outdoor_drop", "Confirmed unprinted price change must sort first");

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

  // Filter period assertions
  assert.equal(filterAndSortOutdoorCarsForPrices(mockCars, "confirmed_changed", "recent_activity", "", {}, fixedNow).length, 1);
  assert.equal(filterAndSortOutdoorCarsForPrices(mockCars, "last_24h", "recent_activity", "", {}, fixedNow).length, 1);
  assert.equal(filterAndSortOutdoorCarsForPrices(mockCars, "last_3d", "recent_activity", "", {}, fixedNow).length, 2);
  assert.equal(filterAndSortOutdoorCarsForPrices(mockCars, "older_30d", "recent_activity", "", {}, fixedNow).length, 1);
  console.log("  ✔ Filter periods, print-marker auto-invalidation, and БЕЗ ШАТРА isolation passed");

  // 4. Verify live synced data/inventory.json has real mobile.bg dates across our БЕЗ ШАТРА catalog
  const invPath = path.resolve(process.cwd(), "data/inventory.json");
  if (fs.existsSync(invPath)) {
    const inv: CarListing[] = JSON.parse(fs.readFileSync(invPath, "utf8"));
    const outdoor = inv.filter((c) => c.isOutdoorDaylight);
    const withDates = outdoor.filter((c) => Boolean(c.listingUpdatedAt && c.listingUpdatedLabel));
    const confirmed = outdoor.filter((c) => evaluateCarPriceFreshness(c).hasConfirmedPriceChange);
    assert.ok(withDates.length >= 100, `Expected >= 100 outdoor cars with mobile.bg dates, got ${withDates.length}`);
    console.log(
      `  ✔ Verified live inventory: ${outdoor.length} БЕЗ ШАТРА cars (${withDates.length} with exact mobile.bg update dates, ${confirmed.length} with confirmed price changes)!`,
    );
  }

  console.log("=== ALL PRICE TRACKER TESTS PASSED ===");
}

runTests().catch((err) => {
  console.error("TEST FAILED:", err);
  process.exit(1);
});
