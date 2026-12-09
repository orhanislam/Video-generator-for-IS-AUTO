import assert from "node:assert/strict";
import {
  SHATRA_VISION_PROTOTYPES,
  scoreNoTentCanopyFromEmbeddings,
} from "../../shared/shatra-vision-prototypes.js";
import { classifyNoTentCanopyBuffer, fetchAndCachePhoto } from "../photo-classifier.js";
import {
  extractIsAutoCatalogPages,
  extractIsAutoExternalId,
  extractMobileBgCanonicalId,
  extractMobileBgListingUrlsAndMaxPage,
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

  // 3. Test prototype cosine scoring math
  const P = SHATRA_VISION_PROTOTYPES;
  const glassRes = scoreNoTentCanopyFromEmbeddings(P.posGlassFull, P.posGlassTop);
  assert.equal(glassRes.isNoTent, true);
  assert.equal(glassRes.category, "no_tent_varna_glass");

  const openRes = scoreNoTentCanopyFromEmbeddings(P.posOpenFull, P.posOpenTop);
  assert.equal(openRes.isNoTent, true);
  assert.equal(openRes.category, "no_tent_open_sky");

  const shatraRes = scoreNoTentCanopyFromEmbeddings(P.negShatraFull, P.negShatraTop);
  assert.equal(shatraRes.isNoTent, false);
  assert.equal(shatraRes.category, "under_tent_shatra");

  const studioRes = scoreNoTentCanopyFromEmbeddings(P.negStudioFull, P.negStudioTop);
  assert.equal(studioRes.isNoTent, false);
  assert.equal(studioRes.category, "indoor_studio");
  console.log("  ✔ CLIP multi-prototype vector scoring invariants passed");

  // 4. Test real in-memory RawImage + CLIP ViT-B/32 БЕЗ ШАТРА classification on live IS AUTO listings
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

  // Test known real БЕЗ ШАТРА vs ПОД ШАТРА cars from live catalog
  const sampleChecks: Array<{ id: string; expectNoTent: boolean; label: string }> = [
    { id: "isauto_1054", expectNoTent: true, label: "BMW X6 (Varna glass — БЕЗ шатра)" },
    { id: "isauto_1047", expectNoTent: true, label: "Opel Insignia (Varna glass — БЕЗ шатра)" },
    { id: "isauto_1046", expectNoTent: true, label: "Porsche Cayenne (Varna glass — БЕЗ шатра)" },
    { id: "isauto_1040", expectNoTent: true, label: "Toyota Tacoma (Varna glass — БЕЗ шатра)" },
    { id: "isauto_1053", expectNoTent: false, label: "Audi SQ7 #1053 (Sofia — ПОД шатра)" },
    { id: "isauto_1052", expectNoTent: false, label: "Audi SQ7 #1052 (Sofia — ПОД шатра)" },
    { id: "isauto_1044", expectNoTent: false, label: "Porsche Macan #1044 (Sofia — ПОД шатра)" },
  ];

  let testedReal = 0;
  for (const sc of sampleChecks) {
    const card = liveCatalog.cards.find((c) => c.externalId === sc.id);
    if (!card || !card.heroImgUrl) continue;
    const { buffer } = await fetchAndCachePhoto(card.heroImgUrl, "https://isauto.net/");
    const verdict = await classifyNoTentCanopyBuffer(buffer, { allowGeminiTieBreaker: false });
    console.log(
      `    [${card.externalId}] ${sc.label} -> isNoTent=${verdict.isNoTent} (margin=${verdict.margin}, cat=${verdict.category})`,
    );
    assert.equal(
      verdict.isNoTent,
      sc.expectNoTent,
      `Mismatch on ${sc.label}: expected isNoTent=${sc.expectNoTent}, got ${verdict.isNoTent} (margin=${verdict.margin})`,
    );
    testedReal++;
  }
  assert.ok(testedReal >= 2, "Expected to verify at least 2 real live listings");
  console.log(
    `  ✔ Real CLIP ViT-B/32 БЕЗ ШАТРА classification verified on ${testedReal} live listings across ${liveCatalog.totalPages} pages!`,
  );
  console.log("=== ALL SHATRA WATCHER TESTS PASSED ===");
}

runTests().catch((err) => {
  console.error("TEST FAILED:", err);
  process.exit(1);
});
