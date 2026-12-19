import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createCanvas, loadImage } from "@napi-rs/canvas";
import {
  computeFramedOutputGeometry,
  mapFramedStageNormToSourceNorm,
  type PhotoFramingConfig,
} from "../../client/photo-studio-overlays.js";
import {
  remapCalloutsAfterJumpCuts,
  type PresenterCallout,
  type SmartKeepInterval,
} from "../../shared/presenter-video-engine.js";
import { renderVideoFrame } from "../video-renderer.js";
import { parseListingPriceEur } from "../../shared/price-tracker.js";
import { parseMobileBgDetailHtml } from "../scraper.js";
import { normalizeBulgarianCarTextForStudioTts } from "../../shared/bulgarian-tts-normalizer.js";
import {
  buildDisplayToSpokenMapForSegments,
  buildSingleTextDisplayToSpokenMap,
} from "../../shared/acoustic-subtitle-aligner.js";
import { buildBulgarianScriptWithMeta } from "../../shared/script-sync.js";
import { escapeFfmpegFilterPathValue } from "../security.js";
import { getNextSofiaSlotInfo } from "../sofia-time.js";
import { DEFAULT_SETTINGS } from "../storage.js";
import type { CarListing, ScriptSegment } from "../../shared/types.js";

async function testFramedStageToSourceInverseMapping(): Promise<void> {
  console.log("1. Testing mapFramedStageNormToSourceNorm exact inverse under crop + rotation + zoom + pan...");
  const srcW = 1600;
  const srcH = 1200;
  const configs: PhotoFramingConfig[] = [
    { aspectRatio: "original", rotationDeg: 0, zoom: 1, panX: 0, panY: 0 },
    { aspectRatio: "9:16", rotationDeg: -4.2, zoom: 1.38, panX: 0.45, panY: -0.35 },
    { aspectRatio: "16:9", rotationDeg: 3.7, zoom: 1.55, panX: -0.6, panY: 0.5 },
    { aspectRatio: "4:5", rotationDeg: -6.0, zoom: 1.25, panX: 0.25, panY: 0.4 },
  ];

  for (const framing of configs) {
    const geom = computeFramedOutputGeometry(srcW, srcH, framing, 4096);
    const drawW = srcW * geom.effectiveScale;
    const drawH = srcH * geom.effectiveScale;
    const cosR = Math.cos(geom.rotationRad);
    const sinR = Math.sin(geom.rotationRad);
    const absCos = Math.abs(cosR);
    const absSin = Math.abs(sinR);
    const needHalfW = (geom.outWidth * absCos + geom.outHeight * absSin) * 0.5;
    const needHalfH = (geom.outWidth * absSin + geom.outHeight * absCos) * 0.5;
    const slackLocalX = Math.max(0, drawW * 0.5 - needHalfW) * 0.98;
    const slackLocalY = Math.max(0, drawH * 0.5 - needHalfH) * 0.98;
    const localPanX = framing.panX * slackLocalX;
    const localPanY = framing.panY * slackLocalY;
    const panOffsetX = localPanX * cosR - localPanY * sinR;
    const panOffsetY = localPanX * sinR + localPanY * cosR;

    // Pick interior stage coordinates and verify forward(inverse(stage)) === stage
    for (const [sx, sy] of [
      [0.5, 0.5],
      [0.22, 0.31],
      [0.78, 0.67],
      [0.35, 0.82],
    ]) {
      const inv = mapFramedStageNormToSourceNorm(sx, sy, srcW, srcH, framing, 4096);
      const localX = (inv.normX - 0.5) * drawW;
      const localY = (inv.normY - 0.5) * drawH;
      const stagePxX = geom.outWidth * 0.5 + panOffsetX + (localX * cosR - localY * sinR);
      const stagePxY = geom.outHeight * 0.5 + panOffsetY + (localX * sinR + localY * cosR);
      const roundTripX = stagePxX / geom.outWidth;
      const roundTripY = stagePxY / geom.outHeight;
      assert.ok(
        Math.abs(roundTripX - sx) < 1e-4 && Math.abs(roundTripY - sy) < 1e-4,
        `Inverse mismatch for ${JSON.stringify(framing)} at (${sx}, ${sy}): got (${roundTripX}, ${roundTripY})`,
      );
    }
  }
  console.log("   ✔ mapFramedStageNormToSourceNorm matches forward drawFramedCanvas transform within < 1e-4.");
}

function testRemapCalloutsAfterJumpCuts(): void {
  console.log("2. Testing remapCalloutsAfterJumpCuts drops cut-out callouts and clamps endSec...");
  const keeps: SmartKeepInterval[] = [
    { srcStart: 0, srcEnd: 3.0, outStart: 0, outEnd: 3.0 },
    { srcStart: 6.0, srcEnd: 9.0, outStart: 3.0, outEnd: 6.0 },
  ];
  const callouts: PresenterCallout[] = [
    // Completely inside cut-out silence [3.0, 6.0] -> must be dropped!
    { id: "cut_1", text: "Изрязана пауза", startSec: 3.4, endSec: 5.6 },
    // Partially inside second keep interval, extending past end -> must survive & clamp to outEnd=6.0
    { id: "keep_2", text: "49 900 € С ДДС", startSec: 7.8, endSec: 10.5 },
  ];

  const remapped = remapCalloutsAfterJumpCuts(callouts, keeps);
  assert.equal(remapped.length, 1, "Callout inside removed silence interval must be dropped");
  assert.equal(remapped[0].id, "keep_2");
  assert.ok(Math.abs(remapped[0].startSec - 4.8) < 0.01);
  assert.equal(remapped[0].endSec, 6.0, "Callout endSec must clamp cleanly to maxEditedEnd (6.0s)");
  console.log("   ✔ Cut-out callouts dropped and surviving callout endSec clamped to maxEditedEnd.");
}

async function testFullBleedPanVsCinemaStageRender(): Promise<void> {
  console.log("3. Testing 9:16 renderVideoFrame framingMode='full_bleed_pan' vs 'cinema_stage'...");
  // Create a bright emerald landscape test image + dark navy blurred background image
  const sharpSrc = createCanvas(800, 600);
  const sCtx = sharpSrc.getContext("2d");
  sCtx.fillStyle = "#10b981"; // bright emerald green (R=16, G=185, B=129)
  sCtx.fillRect(0, 0, 800, 600);
  const sharpImg = await loadImage(sharpSrc.toBuffer("image/png"));

  const blurSrc = createCanvas(540, 960);
  const bCtx = blurSrc.getContext("2d");
  bCtx.fillStyle = "#1e1b4b"; // dark indigo (R=30, G=27, B=75)
  bCtx.fillRect(0, 0, 540, 960);
  const blurredBgImg = await loadImage(blurSrc.toBuffer("image/png"));

  const testCar: CarListing = {
    id: "test_fb",
    externalId: "fb_1",
    source: "isauto_official_sync",
    sourceUrl: "https://isautovarna.mobile.bg/fb_1",
    title: "Mercedes-Benz GLE 400d 4MATIC",
    priceText: "64 900 €",
    priceEur: 64900,
    vatNote: "С ДДС",
    specs: {
      make: "Mercedes-Benz",
      model: "GLE 400d",
      year: 2023,
      fuel: "Дизел",
      powerHp: 330,
      displacementCc: 2925,
      transmission: "Автоматична",
      bodyType: "Джип / SUV",
      mileageKm: 42000,
      color: "Черен",
      euroStandard: "Euro 6d",
      city: "Варна",
    },
    extras: ["4MATIC", "Панорама"],
    exteriorExtras: ["4MATIC", "Панорама"],
    interiorExtras: [],
    description: "Test",
    dealerName: "IS AUTO Варна",
    dealerCity: "Варна",
    dealerAddress: "гр. Варна, Бизнес Парк, сграда Б6",
    dealerPhone: "0899 266 666",
    photos: [
      {
        id: "p1",
        url: "https://isautovarna.mobile.bg/p1.jpg",
        index: 0,
        zone: "exterior",
        zoneConfidence: 0.99,
        zoneReason: "test",
        shotTag: "ext_front_34",
        environment: "outdoor_daylight",
        outdoorScore: 0.95,
        environmentReason: "test",
      },
    ],
    isOutdoorDaylight: true,
    outdoorConfidence: 0.95,
    outdoorSummary: "БЕЗ ШАТРА",
    carSignature: "sig_fb_1",
    scannedAt: Date.now(),
  };

  const shots: any = [
    {
      slide: { photo: testCar.photos[0], sharpImg, blurredBgImg },
      zone: "exterior",
      startSec: 0,
      endSec: 6,
      motionPreset: 0,
      segmentLabel: "Екстериор",
    },
  ];

  const W = 540;
  const H = 960;
  const stageCanvas = createCanvas(W, H);
  const fullBleedCanvas = createCanvas(W, H);

  renderVideoFrame({
    ctx: stageCanvas.getContext("2d"),
    W,
    H,
    t: 3.2,
    shots,
    phrases: [],
    car: testCar,
    branding: {
      ...DEFAULT_SETTINGS.branding,
      showPriceBadge: false,
      showLeasingBar: false,
      showSpecsBar: false,
      showSubtitles: false,
      showZoneIndicator: false,
    },
    aspectRatio: "9:16",
    framingMode: "cinema_stage",
  });

  renderVideoFrame({
    ctx: fullBleedCanvas.getContext("2d"),
    W,
    H,
    t: 3.2,
    shots,
    phrases: [],
    car: testCar,
    branding: {
      ...DEFAULT_SETTINGS.branding,
      showPriceBadge: false,
      showLeasingBar: false,
      showSpecsBar: false,
      showSubtitles: false,
      showZoneIndicator: false,
    },
    aspectRatio: "9:16",
    framingMode: "full_bleed_pan",
  });

  // Sample pixel at y = 140 (above the centered 4:3 cinema_stage card, inside upper vertical area)
  const stageTopPx = stageCanvas.getContext("2d").getImageData(270, 140, 1, 1).data;
  const bleedTopPx = fullBleedCanvas.getContext("2d").getImageData(270, 140, 1, 1).data;
  assert.ok(
    bleedTopPx[1] > stageTopPx[1] + 60,
    `full_bleed_pan must fill upper vertical viewport with sharp green photo (got G=${bleedTopPx[1]} vs cinema_stage G=${stageTopPx[1]})`,
  );
  console.log("   ✔ 9:16 full_bleed_pan renders genuine full-screen cover pan distinct from cinema_stage.");
}

async function testPriceParserAndMobileBgScraperFixes(): Promise<void> {
  console.log("4. Testing parseListingPriceEur & parseMobileBgDetailHtml (VAT, multi-word brand, gearbox, JSON-LD)...");
  assert.equal(
    parseListingPriceEur("Mercedes S 500 2021 74 900 €"),
    74900,
    "Must not concatenate model/year digits into price",
  );
  assert.equal(
    parseListingPriceEur("BMW 530 125 900 €"),
    125900,
    "Must not concatenate 3-digit model into 6-digit price",
  );
  assert.equal(parseListingPriceEur("€ 49 900"), 49900);
  assert.equal(
    parseListingPriceEur("74 900 € (месечна вноска 1 420 €)"),
    74900,
    "Must extract primary headline price rather than trailing parenthetical installment",
  );

  const mockMobileBgHtml = `<!doctype html>
  <html>
    <head>
      <title>Land Rover Range Rover Sport 3.0d/Панорама/360 - Обява | mobile.bg</title>
      <script type="application/ld+json">
        {
          "@context": "https://schema.org",
          "@type": "Product",
          "name": "Land Rover Range Rover Sport 3.0d",
          "offers": [
            { "@type": "Offer", "price": "142580", "priceCurrency": "BGN" },
            { "@type": "Offer", "price": "72900", "priceCurrency": "EUR" }
          ]
        }
      </script>
    </head>
    <body>
      <nav class="search-filters">Филтър: Покажи обяви без ДДС | Ръчна търсачка</nav>
      <h1>Land Rover Range Rover Sport 3.0d/Панорама/360</h1>
      <div class="item"><div>Дата на производство</div><div>2022</div></div>
      <div class="item"><div>Мощност</div><div>300 к.с.</div></div>
      <div class="item"><div>Пробег</div><div>58 000 км</div></div>
      <div class="moreInfo">
        <div class="text">Автомобилът разполага с автоматик 8-степенен, ел. ръчна спирачка, 360 камера и панорама.</div>
      </div>
    </body>
  </html>`;

  const parsed = await parseMobileBgDetailHtml(
    mockMobileBgHtml,
    "https://isautovarna.mobile.bg/obiava-11700000009999999-land-rover-range-rover-sport",
  );
  assert.ok(parsed, "parseMobileBgDetailHtml must parse valid listing");
  assert.equal(parsed.priceEur, 72900, "Must extract EUR price from Schema.org Offer[] array");
  assert.notEqual(
    parsed.vatNote,
    "Без ДДС",
    "Search nav 'без ДДС' must NEVER fabricate 'Без ДДС' (+20% phantom VAT)",
  );
  assert.equal(parsed.specs.make, "Land Rover", "Must keep multi-word brand 'Land Rover'");
  assert.equal(parsed.specs.model, "Range Rover", "Must extract 'Range Rover' model after multi-word brand");
  assert.equal(parsed.specs.fuel, "Дизелов", "Must detect diesel from 3.0d title anchor");
  assert.equal(
    parsed.specs.transmission,
    "Автоматична",
    "'ел. ръчна спирачка' in description must NEVER misclassify an Automatic car as 'Ръчна'",
  );
  console.log("   ✔ Price parser, Offer[] JSON-LD, VAT isolation, multi-word brand, and gearbox detection verified.");
}

function testBulgarianTtsNormalizerParityAndFuelGrammar(): void {
  console.log("5. Testing Bulgarian TTS normalizer + 100% DisplayToSpokenMap parity + fuel grammar...");

  const paritySentences = [
    "Кожен Cалон, Aвтоматик и черен Mеталик в Bарна.",
    "Mercedes C220d, GLE400d, BMW 330e, X5 35d, 300de, Volvo XC90 и Toyota RAV4.",
    "Камера 360 и 360° изглед с месечна вноска от 360 на месец и 360 евро.",
    "Alfa Romeo Stelvio, Aston Martin DBX, Lexus RX и Mercedes B 200.",
  ];

  for (const raw of paritySentences) {
    const direct = normalizeBulgarianCarTextForStudioTts(raw);
    const singleMap = buildSingleTextDisplayToSpokenMap(raw);
    assert.equal(
      singleMap.unifiedSpokenText,
      direct,
      `100% unifiedSpokenText parity failed on "${raw}":\n  map:    "${singleMap.unifiedSpokenText}"\n  direct: "${direct}"`,
    );
  }

  const homoglyphNorm = normalizeBulgarianCarTextForStudioTts("Кожен Cалон и Aвтоматик.");
  assert.ok(homoglyphNorm.includes("Салон"), `Expected 'Салон' (no 'Це алон' split), got: "${homoglyphNorm}"`);
  assert.ok(!homoglyphNorm.includes("Це "), `Must NOT split Latin C inside Cyrillic word: "${homoglyphNorm}"`);

  const badgesNorm = normalizeBulgarianCarTextForStudioTts(
    "Mercedes C220d, GLE400d, BMW 330e, X5 35d, 300de, Volvo XC90 и Toyota RAV4.",
  );
  for (const expected of [
    "Це двеста и двадесет Де",
    "Ге Ел Е четиристотин Де",
    "триста и тридесет Е",
    "тридесет и пет Де",
    "триста Де Е",
    "Волво Екс Си деветдесет",
    "Тойота Рав четири",
  ]) {
    assert.ok(badgesNorm.includes(expected), `Expected "${expected}" inside "${badgesNorm}"`);
  }

  const degNorm = normalizeBulgarianCarTextForStudioTts(
    "Камера 360 с месечна вноска от 360 на месец.",
  );
  assert.ok(
    degNorm.includes("Камера триста и шестдесет градуса"),
    `Expected 'триста и шестдесет градуса' after Камера, got: "${degNorm}"`,
  );
  assert.ok(
    degNorm.includes("триста и шестдесет на месец"),
    `Expected plain 'триста и шестдесет на месец' for installment (no 'градуса'), got: "${degNorm}"`,
  );

  const segs: ScriptSegment[] = paritySentences.map((text, idx) => ({
    id: `p3_${idx}`,
    order: idx,
    label: `Сцена ${idx + 1}`,
    zone: idx % 2 === 0 ? "exterior" : "interior",
    text,
    assignedPhotoIds: [],
  }));
  const segMap = buildDisplayToSpokenMapForSegments(segs);
  for (let i = 0; i < segs.length; i++) {
    assert.equal(segMap.segmentSpokenTexts[i], normalizeBulgarianCarTextForStudioTts(segs[i].text));
  }

  // Verify grammatical Bulgarian fuel engine phrases in buildBulgarianScriptWithMeta
  const fuelChecks: Array<[string, string, string]> = [
    ["Бензин", "бензинов двигател", "бензин двигател"],
    ["Дизел", "дизелов двигател", "дизел двигател"],
    ["Електричество", "електрически двигател", "електричество двигател"],
    ["Газ / Бензин", "двигател на газ и бензин", "газ / бензин двигател"],
    ["Хибрид", "хибриден двигател", "хибрид двигател"],
  ];
  for (const [rawFuel, expectedPhrase, forbiddenPhrase] of fuelChecks) {
    const carMock: CarListing = {
      id: `fuel_${rawFuel}`,
      externalId: "f1",
      source: "isauto_official_sync",
      sourceUrl: "https://isautovarna.mobile.bg/f1",
      title: "BMW X5 xDrive",
      priceText: "59 900 €",
      priceEur: 59900,
      vatNote: "С ДДС",
      specs: {
        make: "BMW",
        model: "X5",
        year: 2023,
        fuel: rawFuel,
        powerHp: 340,
        displacementCc: 2998,
        transmission: "Автоматична",
        bodyType: "Джип / SUV",
        mileageKm: 35000,
        color: "Черен",
        euroStandard: "Euro 6d",
        city: "Варна",
      },
      extras: ["LED фарове", "Кожен салон"],
      exteriorExtras: ["LED фарове"],
      interiorExtras: ["Кожен салон"],
      description: "IS AUTO Варна",
      dealerName: "IS AUTO Варна",
      dealerCity: "Варна",
      dealerAddress: "гр. Варна, Бизнес Парк, сграда Б6",
      dealerPhone: "0899 266 666",
      photos: [],
      isOutdoorDaylight: true,
      outdoorConfidence: 0.95,
      outdoorSummary: "БЕЗ ШАТРА",
      carSignature: "sig_fuel_1",
      scannedAt: Date.now(),
    };
    const built = buildBulgarianScriptWithMeta(carMock, "dynamic_reel", { variantSeed: 42 });
    const seg3 = built.segments[2].text;
    assert.ok(seg3.includes(expectedPhrase), `Fuel '${rawFuel}' must produce '${expectedPhrase}' in: ${seg3}`);
    assert.ok(!seg3.includes(forbiddenPhrase), `Fuel '${rawFuel}' must NOT produce broken '${forbiddenPhrase}'`);
  }

  console.log("   ✔ Bulgarian TTS homoglyphs, engine badges, context-aware 360, M===N parity, and fuel grammar verified.");
}

function testSecurityEscapingAndSofiaDstSlot(): void {
  console.log("6. Testing FFmpeg single-quote filter path escaping & 25-hour Sofia autumn DST tomorrow slot...");
  const escaped = escapeFfmpegFilterPathValue("/tmp/car's_sub:1,2.ass");
  assert.ok(escaped.includes("'\\\\\\''"), `Expected av_get_token quote break-out in: ${escaped}`);
  assert.ok(escaped.includes("\\:") && escaped.includes("\\,"), `Expected escaped colon/comma in: ${escaped}`);

  // 2026-10-25 is Europe/Sofia's 25-hour autumn DST fallback Sunday.
  // At 2026-10-24T21:30:00Z -> Sofia local time is 2026-10-25 00:30 EEST (UTC+3).
  // Adding a naive +24h (2026-10-25T21:30:00Z) is STILL 2026-10-25 23:30 EET (UTC+2)!
  // Verify getNextSofiaSlotInfo(["00:10"]) after 00:10 returns tomorrow 2026-10-26@00:10, NEVER 2026-10-25@00:10!
  const dstFallbackNight = new Date("2026-10-24T21:30:00.000Z"); // 2026-10-25 00:30 Europe/Sofia
  const nextSlot = getNextSofiaSlotInfo(["00:10"], dstFallbackNight);
  assert.ok(nextSlot);
  assert.equal(
    nextSlot.slotKey,
    "2026-10-26@00:10",
    `Tomorrow slot on 25h autumn DST night must advance to 2026-10-26, got ${nextSlot.slotKey}`,
  );
  console.log("   ✔ FFmpeg av_get_token escaping and 25h Sofia autumn DST tomorrow slot verified.");
}

function testCapCutAndCloudStructuralGuards(): void {
  console.log("7. Verifying CapCut Studio & Cloud Queue structural regression guards...");
  const root = process.cwd();
  const shellSrc = fs.readFileSync(path.join(root, "src/client/components/CapCutEditorShell.tsx"), "utf-8");
  assert.ok(
    shellSrc.includes('[role="dialog"][aria-modal="true"]') && shellSrc.includes("getClientRects().length === 0"),
    "CapCutEditorShell must guard global shortcuts when tab is hidden or a modal dialog is open",
  );
  assert.ok(
    shellSrc.includes("lastProgrammaticScrollLeftRef"),
    "CapCutEditorShell must distinguish programmatic playhead follow scroll from user drag scroll",
  );

  const photoStudioSrc = fs.readFileSync(path.join(root, "src/client/components/PhotoCapCutStudio.tsx"), "utf-8");
  assert.ok(
    !photoStudioSrc.includes('"tech_detail"') && !photoStudioSrc.includes('"fast_sale"'),
    "PhotoCapCutStudio must only use valid ScriptStylePreset values ('dynamic_reel', 'luxury_review', 'leasing_offer')",
  );

  const clipStudioSrc = fs.readFileSync(path.join(root, "src/client/components/ClipCapCutStudio.tsx"), "utf-8");
  assert.ok(
    clipStudioSrc.includes("evaluateCinemaSpeedRamp") && !clipStudioSrc.includes("key={activeClipVideoUrl}"),
    "ClipCapCutStudio must reuse <video> element across cuts and apply evaluateCinemaSpeedRamp",
  );

  const browserRendererSrc = fs.readFileSync(path.join(root, "src/client/browser-video-renderer.ts"), "utf-8");
  assert.ok(
    browserRendererSrc.includes('framingMode === "full_bleed_pan"'),
    "browser-video-renderer must implement 9:16 full_bleed_pan parity with live preview & server renderer",
  );
  console.log("   ✔ CapCut Studio & browser/cloud structural regression guards verified.");
}

async function main(): Promise<void> {
  console.log("=== Running Pass 3 Deep Audit Regression Suite ===");
  await testFramedStageToSourceInverseMapping();
  testRemapCalloutsAfterJumpCuts();
  await testFullBleedPanVsCinemaStageRender();
  await testPriceParserAndMobileBgScraperFixes();
  testBulgarianTtsNormalizerParityAndFuelGrammar();
  testSecurityEscapingAndSofiaDstSlot();
  testCapCutAndCloudStructuralGuards();
  console.log("✅ ALL PASS 3 AUDIT FIXES VERIFIED!");
}

main().catch((err) => {
  console.error("❌ Pass 3 audit test failed:", err);
  process.exit(1);
});
