import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import {
  buildIsAutoBotSystemPrompt,
  classifyIsAutoVideoFormat,
  computeTikTokAnalyticsSummary,
  extractTikTokVideoUrl,
  parseDurationToSec,
  parseTikTokStudioCsv,
  type TikTokAnalyticsSnapshot,
  type WatchedVideoMemory,
} from "../../shared/isauto-bot-engine.js";
import type { CarListing } from "../../shared/types.js";

async function run() {
  console.log("=== IS AUTO AI Bot & TikTok Studio Analytics Tests ===");

  // 1. Format classification
  assert.equal(
    classifyIsAutoVideoFormat("Заповядайте във Автокъща IS AUTO VARNA. Разполагаме със луксозни и бюджетни"),
    "showroom_tour",
  );
  assert.equal(
    classifyIsAutoVideoFormat("Честито! BMW M5 (G90) по поръчка заминава за Полша."),
    "sold_delivery",
  );
  assert.equal(
    classifyIsAutoVideoFormat("4x4 ти помага да тръгнеш, но спирането под 7°C зависи само от гумите!"),
    "tips_myth",
  );
  assert.equal(
    classifyIsAutoVideoFormat("Семеен V8-мак - BMW M8 Gran Coupe #BMW #M8"),
    "presenter_live",
  );
  assert.equal(
    classifyIsAutoVideoFormat("🔥 BMW X7 M50i/Harman Kardon/SKY Lounge"),
    "car_showcase",
  );
  console.log("  ✔ 1. Video format classification passed");

  // 2. Duration parser
  assert.equal(parseDurationToSec("13.7s"), 13.7);
  assert.equal(parseDurationToSec("1h 2m 5s"), 3725);
  assert.equal(parseDurationToSec("01:15"), 75);
  assert.equal(parseDurationToSec("14500ms"), 14.5);
  assert.equal(parseDurationToSec("25.4"), 25.4);
  assert.equal(parseDurationToSec("-"), null);
  console.log("  ✔ 2. Duration parsing passed");

  // 3. TikTok Studio CSV parser & merge with existing videos
  const baseSnapshot: TikTokAnalyticsSnapshot = {
    overview: {
      handle: "isauto.varna",
      totalVideos: 2,
      studioWatchTimeAvailable: false,
      syncedAt: "2027-01-02T10:00:00.000Z",
      source: "tiktok_public_ytdlp",
    },
    videos: [
      {
        id: "7722944055243459873",
        url: "https://www.tiktok.com/@isauto.varna/video/7722944055243459873",
        date: "2026-12-24",
        title: "Заповядайте във Автокъща IS AUTO VARNA",
        durationSec: 42,
        views: 125000,
        likes: 575,
        comments: 2,
      },
      {
        id: "7725950014966484257",
        url: "https://www.tiktok.com/@isauto.varna/video/7725950014966484257",
        date: "2027-01-01",
        title: "Семеен V8-мак - BMW M8 Gran Coupe",
        durationSec: 63,
        views: 3259,
        likes: 67,
        comments: 0,
      },
    ],
  };

  const sampleCsv = [
    "Video title,Link,Date,Video length,Total views,Likes,Comments,Shares,Total play time,Average watch time,Watched full video,New followers",
    `"Заповядайте във Автокъща IS AUTO VARNA",https://www.tiktok.com/@isauto.varna/video/7722944055243459873,2026-12-24,42s,126500,590,4,48,620h 30m 0s,18.2s,28.5%,142`,
    `"Семеен V8-мак - BMW M8 Gran Coupe",https://www.tiktok.com/@isauto.varna/video/7725950014966484257,2027-01-01,63s,4100,82,2,11,16h 10m 0s,14.5s,19.2%,9`,
    `"Ново тест видео с Божил",https://www.tiktok.com/@isauto.varna/video/7799999999999999999,2027-01-02,48s,8500,210,12,25,41h 0m 0s,19.8s,34.0%,21`,
  ].join("\n");

  const merged = parseTikTokStudioCsv(sampleCsv, baseSnapshot, "isauto.varna");
  assert.equal(merged.matchedCount, 2);
  assert.equal(merged.importedCount, 3);
  assert.equal(merged.snapshot.overview.studioWatchTimeAvailable, true);
  assert.equal(merged.snapshot.videos.length, 3);
  const v125k = merged.snapshot.videos.find((v) => v.id === "7722944055243459873");
  assert.ok(v125k);
  assert.equal(v125k.views, 126500);
  assert.equal(v125k.avgWatchTimeSec, 18.2);
  assert.equal(v125k.watchedFullVideoPct, 28.5);
  assert.equal(v125k.newFollowers, 142);
  assert.ok(v125k.avgWatchPct && v125k.avgWatchPct > 40);
  console.log("  ✔ 3. TikTok Studio CSV parser & Watch Time merge passed");

  // 4. Verify live seeded public/static-data/tiktok-analytics.json
  const seedPath = path.resolve(process.cwd(), "public", "static-data", "tiktok-analytics.json");
  const seedData = JSON.parse(await fs.readFile(seedPath, "utf-8")) as TikTokAnalyticsSnapshot;
  assert.equal(seedData.overview.handle, "isauto.varna");
  assert.ok(seedData.videos.length >= 30, `Expected >=30 seeded @isauto.varna videos, got ${seedData.videos.length}`);
  const summary = computeTikTokAnalyticsSummary(seedData);
  assert.ok(summary);
  assert.ok(summary.avgViews > 1000);
  assert.ok(summary.topByViews[0].views >= 50000);
  assert.ok(summary.byFormat.length >= 3);
  console.log(
    `  ✔ 4. Seeded @isauto.varna snapshot verified (${summary.totalVideos} videos, avg ${summary.avgViews} views, top ${summary.topByViews[0].views})`,
  );

  // 5. System prompt checks (Salafi Halal + Solo + Bojil Duo + Car Context)
  const sampleCar = {
    id: "car_m8",
    externalId: "12345",
    source: "mobile_bg",
    sourceUrl: "https://isautovarna.mobile.bg/obiava-12345",
    title: "BMW M8 Competition Gran Coupe",
    priceText: "81 900 €",
    priceEur: 81900,
    specs: {
      make: "BMW",
      model: "M8",
      year: 2021,
      fuel: "Бензинов",
      powerHp: 625,
      displacementCc: 4395,
      transmission: "Автоматична",
      bodyType: "Купе",
      mileageKm: 54000,
      color: "Бял",
      euroStandard: "Евро 6",
      city: "Варна",
    },
    extras: ["Bowers & Wilkins", "Камера 360", "Head-Up Display", "Карбонов покрив"],
    exteriorExtras: ["Карбонов покрив"],
    interiorExtras: ["Bowers & Wilkins"],
    description: "Перфектно състояние, пълна сервизна история.",
    dealerName: "IS AUTO Варна",
    dealerCity: "Варна",
    dealerAddress: "Бизнес Парк Варна, сграда Б6",
    dealerPhone: "0899 266 666",
    photos: [],
    isOutdoorDaylight: true,
    outdoorConfidence: 0.95,
    outdoorSummary: "Навън",
    carSignature: "sig_m8",
    scannedAt: Date.now(),
  } as CarListing;

  const duoPrompt = buildIsAutoBotSystemPrompt({
    castMode: "duo_bojil",
    selectedCar: sampleCar,
    inventory: [sampleCar],
    tiktokSnapshot: merged.snapshot,
    salafiStrict: true,
  });

  assert.match(duoPrompt, /0% МУЗИКА И ИНСТРУМЕНТИ/);
  assert.match(duoPrompt, /БЕЗ ЛЪЖИ И БЕЗ ИЗМИСЛЕНИ СКЕЧОВЕ/);
  assert.match(duoPrompt, /ОРХАН:/);
  assert.match(duoPrompt, /БОЖИЛ:/);
  assert.match(duoPrompt, /BMW M8 Competition Gran Coupe/);
  assert.match(duoPrompt, /Bowers & Wilkins/);
  assert.match(duoPrompt, /WT=18\.2s/);
  assert.match(duoPrompt, /Докрай=28\.5%/);

  const soloPrompt = buildIsAutoBotSystemPrompt({
    castMode: "solo",
    selectedCar: sampleCar,
    inventory: [sampleCar],
    tiktokSnapshot: merged.snapshot,
    salafiStrict: true,
  });
  assert.match(soloPrompt, /САМО ОРХАН \(СОЛО\)/);
  console.log("  ✔ 5. System prompt verified (Salafi Halal rules + Solo/Bojil Duo + Car + Studio Watch Time)");

  // 6. Real-time TikTok link detection & watched video memory injection
  assert.equal(
    extractTikTokVideoUrl("Виж това https://www.tiktok.com/@isauto.varna/video/7725950014966484257! Какво да оправим?"),
    "https://www.tiktok.com/@isauto.varna/video/7725950014966484257",
  );
  assert.equal(
    extractTikTokVideoUrl("Прати го на https://vm.tiktok.com/ZGe12345/."),
    "https://vm.tiktok.com/ZGe12345/",
  );
  assert.equal(extractTikTokVideoUrl("Напиши ми сценарий с Божил"), null);

  const watchedMem: WatchedVideoMemory[] = [
    {
      videoId: "7725950014966484257",
      url: "https://www.tiktok.com/@isauto.varna/video/7725950014966484257",
      title: "Семеен V8-мак - BMW M8 Gran Coupe",
      handle: "isauto.varna",
      watchedAt: "2027-01-02T12:00:00Z",
      durationSec: 63,
      views: 3259,
      likes: 67,
      comments: 0,
      avgWatchTimeSec: 15.2,
      avgWatchPct: 24.1,
      aiNotes: "0:00–0:03 студен старт на V8 ауспуха, водещият говори спокойно пред шоурума, 0% музика.",
    },
  ];
  const memPrompt = buildIsAutoBotSystemPrompt({
    castMode: "duo_bojil",
    inventory: [sampleCar],
    tiktokSnapshot: merged.snapshot,
    watchedVideos: watchedMem,
    salafiStrict: true,
  });
  assert.match(memPrompt, /НАСКОРО ИЗГЛЕДАНИ ОТ ТЕБ КЛИПОВЕ НА ЖИВО/);
  assert.match(memPrompt, /студен старт на V8 ауспуха/);
  console.log("  ✔ 6. Real-time TikTok link extraction & watched-video memory verified");

  console.log("\n✅ ALL IS AUTO AI BOT & TIKTOK ANALYTICS TESTS PASSED!");
}

run().catch((err) => {
  console.error("❌ TEST FAILED:", err);
  process.exit(1);
});
