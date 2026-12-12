import assert from "node:assert/strict";
import {
  buildGalleryPhotoFingerprint,
  decideCatalogCardAction,
  extractCanonicalPhotoKey,
  extractMobileBgListingUrlsAndMaxPage,
  type IsAutoCatalogCard,
} from "../scraper.js";
import type { CarListing, ScreenedListingRecord } from "../../shared/types.js";

function makeDummyCar(overrides: Partial<CarListing> = {}): CarListing {
  return {
    id: "bazar_57270494",
    externalId: "bazar_57270494",
    source: "bazar_bg_mirror",
    sourceUrl: "https://bazar.bg/obiava-57270494/audi-rs6",
    title: "Audi Rs6 4.0TFSI/Керамика/Bang&Olufsen/HuD",
    priceText: "93 900 €",
    priceEur: 93900,
    specs: {
      make: "Audi",
      model: "RS6",
      year: 2021,
      fuel: "Бензинов",
      powerHp: 600,
      displacementCc: 4000,
      transmission: "Автоматична",
      bodyType: "Комби",
      mileageKm: 79000,
      color: "Черен",
      euroStandard: "Евро 6",
      city: "Варна",
    },
    extras: [],
    exteriorExtras: [],
    interiorExtras: [],
    description: "Audi RS6",
    dealerName: "Автокъща IS AUTO Варна",
    dealerCity: "Варна",
    dealerAddress: "Варна, Бизнес парк сграда Б6",
    dealerPhone: "0899 266 666",
    photos: [
      {
        id: "p1",
        url: "https://cdn2.focus.bg/mobile/photosorg/699/1/big1/11796999485348699_zC.webp",
        index: 0,
        zone: "exterior",
        zoneConfidence: 0.96,
        zoneReason: "CLIP",
        environment: "outdoor_daylight",
        outdoorScore: 0.9,
        environmentReason: "БЕЗ шатра",
      },
    ],
    isOutdoorDaylight: true,
    outdoorConfidence: 0.9,
    outdoorSummary: "Снимана БЕЗ шатра",
    carSignature: "sig_rs6_2021",
    scannedAt: 1_796_900_000_000,
    ...overrides,
  };
}

async function runTests() {
  console.log("Running СЪС шатра -> БЕЗ шатра photo update sync tests...");

  // 1. Canonical photo key ignores CDN host rotation and /big1/ path differences
  const k1 = extractCanonicalPhotoKey(
    "https://cdn1.focus.bg/mobile/photosorg/699/1/11796999485348699_zC.webp?v=1",
  );
  const k2 = extractCanonicalPhotoKey(
    "https://mobistatic4.focus.bg/mobile/photosorg/699/1/big1/11796999485348699_zC.webp",
  );
  assert.equal(k1, "11796999485348699_zc.webp");
  assert.equal(k1, k2);

  const iso1 = extractCanonicalPhotoKey(
    "https://isauto.net/uploads/itemphoto/000/013/467/image/v1080x1080-9307985d9246d52d4981d85fb96ca72e.jpg",
  );
  const iso2 = extractCanonicalPhotoKey(
    "https://isauto.net/uploads/itemphoto/000/013/467/image/9307985d9246d52d4981d85fb96ca72e.jpg",
  );
  assert.equal(iso1, "9307985d9246d52d4981d85fb96ca72e.jpg");
  assert.equal(iso1, iso2);

  // 2. Gallery fingerprint detects any added, replaced, or reordered photo
  const fpDay1 = buildGalleryPhotoFingerprint([
    "https://cdn2.focus.bg/mobile/photosorg/699/1/big1/11796999485348699_TENT1.webp",
    "https://cdn2.focus.bg/mobile/photosorg/699/1/big1/11796999485348699_INT1.webp",
  ]);
  const fpDay2 = buildGalleryPhotoFingerprint([
    "https://mobistatic1.focus.bg/mobile/photosorg/699/1/big1/11796999485348699_TENT1.webp",
    "https://mobistatic1.focus.bg/mobile/photosorg/699/1/big1/11796999485348699_VARNA1.webp",
    "https://mobistatic1.focus.bg/mobile/photosorg/699/1/big1/11796999485348699_INT1.webp",
  ]);
  assert.notEqual(fpDay1, fpDay2);

  // 3. Scenario A: Listing posted Day 1 WITH tent (`isNoTent: false`), Day 2 cover replaced WITHOUT tent -> MUST screen!
  const cachedTentDay1: ScreenedListingRecord = {
    externalId: "bazar_57270494",
    sourceUrl: "https://bazar.bg/obiava-57270494/audi-rs6",
    title: "Audi Rs6 4.0TFSI",
    heroImgUrl: "https://cdn2.focus.bg/mobile/photosorg/699/1/big1/11796999485348699_TENT1.webp",
    heroPhotoKey: "11796999485348699_tent1.webp",
    galleryFingerprint: fpDay1,
    listingDateText: "10 дек.",
    isNoTent: false,
    category: "under_tent_shatra",
    margin: -0.21,
    confidence: 0.04,
    reasonBg: "Под шатра",
    imported: false,
    pageNumber: 2,
    screenedAt: 1_796_800_000_000,
    detailCheckedAt: 1_796_800_000_000,
  };

  const unchangedOldCard: IsAutoCatalogCard = {
    index: 0,
    pageNumber: 5,
    externalId: "bazar_57270494",
    slugUrl: "https://bazar.bg/obiava-57270494/audi-rs6",
    heroImgUrl:
      "https://mobistatic3.focus.bg/mobile/photosorg/699/1/11796999485348699_TENT1.webp",
    title: "Audi Rs6 4.0TFSI",
    listingDateText: "10 дек.",
  };

  assert.equal(
    decideCatalogCardAction({
      card: unchangedOldCard,
      cached: cachedTentDay1,
      mirrorProvider: "bazar_bg_mirror",
      mode: "watch_new",
      strictNoTentOnly: true,
      nowMs: 1_796_801_000_000,
    }),
    "skip_rejected",
    "Unchanged old tent listing (even across CDN subdomain rotation) should skip vision screening",
  );

  const coverReplacedNoTentCard: IsAutoCatalogCard = {
    ...unchangedOldCard,
    pageNumber: 1,
    heroImgUrl: "https://cdn2.focus.bg/mobile/photosorg/699/1/big1/11796999485348699_zC.webp",
    listingDateText: "днес",
  };

  assert.equal(
    decideCatalogCardAction({
      card: coverReplacedNoTentCard,
      cached: cachedTentDay1,
      mirrorProvider: "bazar_bg_mirror",
      mode: "watch_new",
      strictNoTentOnly: true,
      nowMs: 1_796_886_400_000,
    }),
    "screen",
    "When cover photo changes from tent to outdoor photo, watcher MUST immediately re-screen!",
  );

  // 4. Scenario B: Cover thumbnail CDN still shows old photo, but listing was edited "днес" -> check gallery fingerprint!
  const staleCoverEditedTodayCard: IsAutoCatalogCard = {
    ...unchangedOldCard,
    pageNumber: 1,
    listingDateText: "днес",
  };
  assert.equal(
    decideCatalogCardAction({
      card: staleCoverEditedTodayCard,
      cached: cachedTentDay1,
      mirrorProvider: "bazar_bg_mirror",
      mode: "watch_new",
      strictNoTentOnly: true,
      nowMs: 1_796_886_400_000,
    }),
    "check_gallery_or_screen",
    "When a rejected tent listing jumps to 'днес', watcher MUST check detail gallery fingerprint for newly added outdoor photos!",
  );

  // 5. Scenario C: Already-imported outdoor car gets new photos -> MUST re-screen to refresh gallery!
  const existingCar = makeDummyCar();
  const cachedOutdoor: ScreenedListingRecord = {
    ...cachedTentDay1,
    heroImgUrl: existingCar.photos[0].url,
    heroPhotoKey: extractCanonicalPhotoKey(existingCar.photos[0].url),
    isNoTent: true,
    category: "no_tent_varna_glass",
    imported: true,
  };

  const sameExistingCard: IsAutoCatalogCard = {
    ...coverReplacedNoTentCard,
    heroImgUrl:
      "https://mobistatic2.focus.bg/mobile/photosorg/699/1/11796999485348699_zC.webp",
  };
  assert.equal(
    decideCatalogCardAction({
      card: sameExistingCard,
      existingCar,
      cached: cachedOutdoor,
      mirrorProvider: "bazar_bg_mirror",
      mode: "watch_new",
      strictNoTentOnly: true,
    }),
    "keep_existing",
    "Existing outdoor car with unchanged cover photo key should keep_existing",
  );

  const refreshedPhotosCard: IsAutoCatalogCard = {
    ...coverReplacedNoTentCard,
    heroImgUrl:
      "https://cdn2.focus.bg/mobile/photosorg/699/1/big1/11796999485348699_NEWHERO.webp",
  };
  assert.equal(
    decideCatalogCardAction({
      card: refreshedPhotosCard,
      existingCar,
      cached: cachedOutdoor,
      mirrorProvider: "bazar_bg_mirror",
      mode: "watch_new",
      strictNoTentOnly: true,
    }),
    "screen",
    "Existing outdoor car whose cover photo changed on mobile.bg/bazar.bg MUST re-screen to refresh its gallery!",
  );

  // 6. mobile.bg HTML extractor captures cover image URLs per listing
  const sampleMobileHtml = `
    <div class="ads2023">
      <div class="item">
        <a href="//isautovarna.mobile.bg/obiava-11796999485348699-audi-rs6">
          <img src="//cdn2.focus.bg/mobile/photosorg/699/1/11796999485348699_zC.webp" />
        </a>
      </div>
      <a href="/obiavi/avtomobili-dzhipove/p-4">4</a>
    </div>
  `;
  const mobExtracted = extractMobileBgListingUrlsAndMaxPage(sampleMobileHtml);
  assert.equal(mobExtracted.maxPageDetected, 4);
  assert.equal(mobExtracted.listingUrls.length, 1);
  assert.equal(
    extractCanonicalPhotoKey(mobExtracted.heroImgByUrl[mobExtracted.listingUrls[0]]),
    "11796999485348699_zc.webp",
  );

  console.log("✔ All 6 СЪС шатра -> БЕЗ шатра photo update sync assertions PASSED!");
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
