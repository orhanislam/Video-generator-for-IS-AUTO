import assert from "node:assert/strict";
import {
  SHATRA_VISION_PROTOTYPES,
  scoreNoTentCanopyFromEmbeddings,
} from "../../shared/shatra-vision-prototypes.js";
import { classifyNoTentCanopyBuffer, fetchAndCachePhoto } from "../photo-classifier.js";
import {
  extractBazarBgExternalId,
  extractBazarBgPageCards,
  extractIsAutoCatalogPages,
  extractIsAutoExternalId,
  extractMobileBgCanonicalId,
  extractMobileBgListingUrlsAndMaxPage,
  isNonCarListingTitle,
  normalizeCarTitleDedupKey,
} from "../scraper.js";

async function runTests() {
  console.log("=== Testing Multi-Page Pagination & БЕЗ ШАТРА Vision Classifier ===");

  // 1. Test mobile.bg dynamic pagination extraction
  const mockMobileBgHtml = `
    <html><body>
      <a href="//www.mobile.bg/obiava-11793115798774775-audi-a6">Audi A6</a>
      <a href="/obiava-11793115798774776-bmw-x6">BMW X6</a>
      <a href="https://www.mobile.bg/obiava-11793115798774775-audi-a6#top">Audi A6 dup</a>
      <nav class="pagination">
        <a href="/obiavi/avtomobili-dzhipove/p-2">2</a>
        <a href="/obiavi/avtomobili-dzhipove/p-7">7</a>
        <a href="/obiavi/avtomobili-dzhipove/p-14">14</a>
      </nav>
    </body></html>
  `;
  const mbg = extractMobileBgListingUrlsAndMaxPage(mockMobileBgHtml);
  assert.equal(mbg.listingUrls.length, 2, "Should deduplicate mobile.bg listing URLs");
  assert.equal(mbg.maxPageDetected, 14, "Should dynamically detect max pagination page p-14");
  assert.equal(
    extractMobileBgCanonicalId(mbg.listingUrls[0]),
    "mobilebg_11793115798774775",
    "Canonical mobile.bg ID must match",
  );
  console.log("  ✔ mobile.bg dynamic multi-page extraction passed (p-1..p-14)");

  // 1b. Test isautovarna.bazar.bg mirror pagination, non-car filtering & cross-source title dedup
  const mockBazarHtml = `
    <html><body>
      <a href="//bazar.bg/obiava-57227870/mercedes-benz-eqs-53-amg" title="Mercedes-Benz EQS 53 AMG/China Blue">
        <img data-src="https://mobistatic1.focus.bg/mobile/photosorg/447/1/11796730775297447_q9.webp" />
      </a>
      <a href="https://bazar.bg/obiava-57227870/mercedes-benz-eqs-53-amg">Mercedes-Benz EQS 53 AMG/China Blue</a>
      <a href="https://bazar.bg/obiava-50000001/aquabat-sport-boat" title="Моторна лодка Aquabat 21">
        <img src="https://example.com/boat.jpg" />
      </a>
      <a href="https://bazar.bg/obiava-50000002/iveco-stralis-truck" title="Iveco Stralis 460 влекач">
        <img src="https://example.com/truck.jpg" />
      </a>
      <a href="https://isautovarna.bazar.bg/?page=14">14</a>
    </body></html>
  `;
  const baz = extractBazarBgPageCards(mockBazarHtml, 1);
  assert.equal(baz.maxPageDetected, 14, "Should detect ?page=14 on isautovarna.bazar.bg");
  assert.equal(baz.cards.length, 1, "Should deduplicate EQS 53 and exclude boat & truck listings");
  assert.equal(baz.cards[0].externalId, "bazar_57227870");
  assert.equal(
    extractBazarBgExternalId("https://bazar.bg/obiava-57227870/mercedes-benz-eqs-53-amg"),
    "bazar_57227870",
  );
  assert.equal(isNonCarListingTitle("Aquabat Sport Cruiser 21"), true);
  assert.equal(isNonCarListingTitle("Liebherr A914 багер"), true);
  assert.equal(isNonCarListingTitle("Mercedes-Benz EQS 53 AMG/Burmester"), false);
  assert.equal(
    normalizeCarTitleDedupKey("Mercedes-Benz EQS 53 AMG / Burmester"),
    normalizeCarTitleDedupKey("Mercedes EQS 53 AMG Burmester"),
    "Cross-source title dedup key must normalize Mercedes-Benz and Mercedes identically",
  );
  console.log("  ✔ isautovarna.bazar.bg pagination, non-car filtering & title dedup passed");

  // 2. Test isauto.net 12-per-page multi-page slicing
  const cardsHtml = Array.from({ length: 37 }, (_, i) => {
    const id = 2000 - i;
    return `
      <div class="vehicle__container--single">
        <a href="/avtomobili-i-djipove/test-car-${id}">
          <img data-image-source="/uploads/itemphoto/${id}/hero.jpg" />
          <h3>Test Car #${id}</h3>
        </a>
      </div>
    `;
  }).join("\n");
  const mockIsAutoHtml = `
    <div class="vehicles__container--outer js-simple-pagination-container" data-items-per-page="12">
      ${cardsHtml}
      <div class="vehicle__container--single">
        <a href="/avtomobili-i-djipove/test-car-2000">
          <img data-image-source="/uploads/itemphoto/2000/hero.jpg" />
          <h3>Duplicate Car #2000</h3>
        </a>
      </div>
    </div>
  `;
  const sliced = extractIsAutoCatalogPages(mockIsAutoHtml, 12);
  assert.equal(sliced.itemsPerPage, 12, "Should read data-items-per-page=12");
  assert.equal(sliced.cards.length, 37, "Should deduplicate duplicate listing IDs");
  assert.equal(sliced.totalPages, 4, "37 cars / 12 per page must yield 4 pages");
  assert.equal(sliced.pages[0].length, 12);
  assert.equal(sliced.pages[3].length, 1);
  assert.equal(sliced.pages[3][0].pageNumber, 4);
  assert.equal(sliced.pages[0][0].externalId, "isauto_2000");
  assert.equal(
    extractIsAutoExternalId("https://isauto.net/avtomobili-i-djipove/bmw-x6-4-0d-1054?ref=1"),
    "isauto_1054",
  );
  console.log("  ✔ isauto.net multi-page catalog slicing passed (37 cards -> 4 pages)");

  // 3. Test v3 linear probe + multi-prototype vector scoring invariants
  const P = SHATRA_VISION_PROTOTYPES;
  assert.equal(P.version, "shatra_clip_vit_b32_v3");
  const glassRes = scoreNoTentCanopyFromEmbeddings(P.posGlassFull, P.posGlassTop);
  assert.equal(glassRes.isNoTent, true);
  assert.equal(glassRes.category, "no_tent_varna_glass");

  const glassFrontRes = scoreNoTentCanopyFromEmbeddings(P.posGlassFrontFull, P.posGlassFrontTop);
  assert.equal(glassFrontRes.isNoTent, true);
  assert.equal(glassFrontRes.category, "no_tent_varna_glass");

  const openRes = scoreNoTentCanopyFromEmbeddings(P.posOpenFull, P.posOpenTop);
  assert.equal(openRes.isNoTent, true);
  assert.equal(openRes.category, "no_tent_open_sky");

  const shatraRes = scoreNoTentCanopyFromEmbeddings(P.negShatraFull, P.negShatraTop);
  assert.equal(shatraRes.isNoTent, false);
  assert.equal(shatraRes.category, "under_tent_shatra");

  const studioRes = scoreNoTentCanopyFromEmbeddings(P.negStudioFull, P.negStudioTop);
  assert.equal(studioRes.isNoTent, false);
  assert.equal(studioRes.category, "indoor_studio");

  const nonExtRes = scoreNoTentCanopyFromEmbeddings(P.posGlassFull, P.posGlassTop, true);
  assert.equal(nonExtRes.isNonExterior, true);
  assert.equal(nonExtRes.isNoTent, false);
  assert.equal(nonExtRes.category, "non_exterior");
  console.log("  ✔ CLIP v3 linear probe & multi-prototype vector scoring invariants passed");

  // 4. Test real in-memory RawImage + CLIP ViT-B/32 v3 БЕЗ ШАТРА classification on live IS AUTO listings
  const liveRes = await fetch("https://isauto.net/avtomobili-i-djipove", {
    headers: {
      "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
    },
    signal: AbortSignal.timeout(20_000),
  });
  assert.equal(liveRes.ok, true, "Live isauto.net catalog must be reachable");
  const liveHtml = await liveRes.text();
  const liveCatalog = extractIsAutoCatalogPages(liveHtml, 12);
  assert.ok(liveCatalog.totalPages >= 10, `Expected >= 10 pages live, got ${liveCatalog.totalPages}`);
  assert.ok(liveCatalog.cards.length >= 120, `Expected >= 120 live cars, got ${liveCatalog.cards.length}`);

  // Test known real БЕЗ ШАТРА (including newly rescued Varna cars) vs hard ПОД ШАТРА Sofia cars
  const sampleChecks: Array<{
    id: string;
    expectNoTent: boolean;
    expectNonExterior?: boolean;
    label: string;
  }> = [
    { id: "isauto_1054", expectNoTent: true, label: "BMW X6 (Varna glass — БЕЗ шатра)" },
    { id: "isauto_1047", expectNoTent: true, label: "Opel Insignia OPC (Varna glass — БЕЗ шатра)" },
    { id: "isauto_1032", expectNoTent: true, label: "Mercedes ML 250 (Varna glass — БЕЗ шатра)" },
    { id: "isauto_1027", expectNoTent: true, label: "VW Passat 4Motion (Varna glass — БЕЗ шатра)" },
    { id: "isauto_602", expectNoTent: true, label: "Mercedes S350 straight front (Varna glass — БЕЗ шатра)" },
    { id: "isauto_370", expectNoTent: true, label: "BMW X4 straight front (Varna glass — БЕЗ шатра)" },
    { id: "isauto_1053", expectNoTent: false, label: "Audi SQ7 #1053 (Sofia — ПОД шатра)" },
    { id: "isauto_1048", expectNoTent: false, label: "Mercedes EQV #1048 (Sofia — ПОД шатра)" },
    { id: "isauto_591", expectNoTent: false, label: "Mercedes S350 #591 (Hard negative Sofia — ПОД шатра)" },
    { id: "isauto_316", expectNoTent: false, label: "Mercedes S63 Coupe #316 (Hard negative Sofia — ПОД шатра)" },
    { id: "isauto_24", expectNoTent: false, expectNonExterior: true, label: "Audi A8 #24 cover #0 (Interior screen -> non_exterior)" },
    { id: "isauto_578", expectNoTent: false, expectNonExterior: true, label: "Porsche 911 #578 cover #0 (Logo placeholder -> non_exterior)" },
  ];

  let testedReal = 0;
  for (const sc of sampleChecks) {
    const card = liveCatalog.cards.find((c) => c.externalId === sc.id);
    if (!card || !card.heroImgUrl) continue;
    const { buffer } = await fetchAndCachePhoto(card.heroImgUrl, "https://isauto.net/");
    const verdict = await classifyNoTentCanopyBuffer(buffer, { allowGeminiTieBreaker: false });
    console.log(
      `    [${card.externalId}] ${sc.label} -> isNoTent=${verdict.isNoTent} nonExt=${verdict.isNonExterior} (margin=${verdict.margin}, cat=${verdict.category})`,
    );
    assert.equal(
      verdict.isNoTent,
      sc.expectNoTent,
      `Mismatch on ${sc.label}: expected isNoTent=${sc.expectNoTent}, got ${verdict.isNoTent} (margin=${verdict.margin})`,
    );
    if (sc.expectNonExterior !== undefined) {
      assert.equal(
        verdict.isNonExterior,
        sc.expectNonExterior,
        `Mismatch isNonExterior on ${sc.label}: expected ${sc.expectNonExterior}, got ${verdict.isNonExterior}`,
      );
    }
    testedReal++;
  }
  assert.ok(testedReal >= 6, "Expected to verify at least 6 real live listings");

  // 5. Verify live isautovarna.bazar.bg mirror reachability & multi-page structure
  const bazarRes = await fetch("https://isautovarna.bazar.bg/", {
    headers: {
      "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
    },
    signal: AbortSignal.timeout(20_000),
  });
  assert.equal(bazarRes.ok, true, "Live isautovarna.bazar.bg mirror must be reachable (HTTP 200)");
  const bazarPage1 = extractBazarBgPageCards(await bazarRes.text(), 1);
  assert.ok(bazarPage1.cards.length >= 20, `Expected >= 20 listings on bazar.bg page 1, got ${bazarPage1.cards.length}`);
  assert.ok(bazarPage1.maxPageDetected >= 5, `Expected multi-page pagination on bazar.bg, got ${bazarPage1.maxPageDetected}`);
  console.log(
    `  ✔ Live isautovarna.bazar.bg mirror verified (${bazarPage1.cards.length} cars on page 1, >=${bazarPage1.maxPageDetected} pages)!`,
  );

  console.log(
    `  ✔ Real CLIP ViT-B/32 v3 БЕЗ ШАТРА classification verified on ${testedReal} live listings across ${liveCatalog.totalPages} pages!`,
  );
  console.log("=== ALL SHATRA WATCHER TESTS PASSED ===");
}

runTests().catch((err) => {
  console.error("TEST FAILED:", err);
  process.exit(1);
});
