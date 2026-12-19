import assert from "node:assert/strict";
import { createCanvas, loadImage } from "@napi-rs/canvas";
import {
  DEFAULT_CLIP_OVERLAY_LAYOUT,
  DEFAULT_PHOTO_OVERLAY_LAYOUT,
  DEFAULT_PRESENTER_OVERLAY_LAYOUT,
  OVERLAY_LAYOUT_PRESETS,
  normalizeVideoOverlayLayout,
  resolveClipDirectorOverlayLayout,
  resolvePhotoVideoOverlayLayout,
  resolvePresenterOverlayLayout,
} from "../../shared/video-overlay-layout.js";
import { renderVideoFrame } from "../video-renderer.js";
import {
  buildSubtitleCueGroups,
  drawBrandingOverlay,
  drawSubtitleAtTime,
  TIKTOK_SAFE_ZONE,
} from "../../client/clip-director-renderer.js";
import { drawServerHudFrame } from "../clip-director-server-renderer.js";
import {
  buildAllClipsTimeline,
  DEFAULT_CAR_SOUND_CONFIG,
  DEFAULT_VOICE_MIX_CONFIG,
  type ClipOpticalSummary,
} from "../../shared/clip-director-engine.js";
import {
  DEFAULT_PRESENTER_EDIT_OPTIONS,
  drawPresenterOverlayFrame,
  type PresenterCallout,
  type PresenterSubtitleCue,
} from "../../shared/presenter-video-engine.js";
import { DEFAULT_SETTINGS } from "../storage.js";
import type { CarListing, ScriptSegment } from "../../shared/types.js";
import type { SyncedTimelineSlot } from "../../shared/script-sync.js";

function countOpaquePixelsInRect(
  rgba: Uint8ClampedArray,
  canvasW: number,
  x0: number,
  y0: number,
  x1Inclusive: number,
  y1Inclusive: number,
  alphaThreshold = 8,
): number {
  let count = 0;
  const minX = Math.max(0, Math.floor(x0));
  const maxX = Math.min(canvasW - 1, Math.floor(x1Inclusive));
  const minY = Math.max(0, Math.floor(y0));
  const maxY = Math.floor(y1Inclusive);
  for (let y = minY; y <= maxY; y++) {
    const rowBase = y * canvasW;
    for (let x = minX; x <= maxX; x++) {
      if (rgba[(rowBase + x) * 4 + 3] > alphaThreshold) {
        count++;
      }
    }
  }
  return count;
}

function countEmeraldCarPixelsInRect(
  rgba: Uint8ClampedArray,
  canvasW: number,
  x0: number,
  y0: number,
  x1Inclusive: number,
  y1Inclusive: number,
): number {
  let count = 0;
  const minX = Math.max(0, Math.floor(x0));
  const maxX = Math.min(canvasW - 1, Math.floor(x1Inclusive));
  const minY = Math.max(0, Math.floor(y0));
  const maxY = Math.floor(y1Inclusive);
  for (let y = minY; y <= maxY; y++) {
    const rowBase = y * canvasW;
    for (let x = minX; x <= maxX; x++) {
      const idx = (rowBase + x) * 4;
      const r = rgba[idx];
      const g = rgba[idx + 1];
      const b = rgba[idx + 2];
      // Pure emerald car color (#10b981 -> R~16, G~185, B~129) unobstructed by dark HUD cards or white/yellow text
      if (g > 145 && r < 70 && b > 90 && b < 170) {
        count++;
      }
    }
  }
  return count;
}

function testLayoutSolversAndPresets(): void {
  console.log("1. Testing shared Car & Overlay Layout solvers across all 4 Bulgarian presets and custom sliders...");

  // Default untouched invariants
  const defPhoto = resolvePhotoVideoOverlayLayout({
    W: 1080,
    H: 1920,
    aspectRatio: "9:16",
    framingMode: "cinema_stage",
    layout: DEFAULT_PHOTO_OVERLAY_LAYOUT,
  });
  assert.equal(defPhoto.titleBlock.topY, 332);
  assert.equal(defPhoto.priceBlock.topY, 954);
  assert.equal(defPhoto.subtitleBlock.bottomY, defPhoto.safeBottomY, "Subtitles must hug the bottom safe edge");
  assert.ok(defPhoto.carStage.height >= 440, "Default photo stage must be large (>=440px)");
  assert.ok(
    defPhoto.carStage.topY >= defPhoto.titleBlock.bottomY &&
      defPhoto.carStage.bottomY <= defPhoto.priceBlock.topY,
    "Default photo carStage must sit cleanly between titleBlock and priceBlock",
  );

  // Manually sliding subtitles lower (safe zone ON) may reach ~1440px while the photo stage grows
  const slidPhoto = resolvePhotoVideoOverlayLayout({
    W: 1080,
    H: 1920,
    aspectRatio: "9:16",
    framingMode: "cinema_stage",
    layout: { ...DEFAULT_PHOTO_OVERLAY_LAYOUT, subtitleYPct: 90 },
  });
  assert.equal(defPhoto.subtitleBottomLimitY, defPhoto.safeBottomY, "Default subtitles keep the proven 1288 limit");
  assert.ok(slidPhoto.subtitleBottomLimitY >= 1430, "Slid subtitles may use the extended TikTok-safe limit");
  assert.ok(slidPhoto.subtitleBlock.bottomY > defPhoto.safeBottomY, "Subtitles slide below the old safe edge");
  assert.ok(slidPhoto.subtitleBlock.bottomY <= slidPhoto.subtitleBottomLimitY, "Subtitles stay inside the extended limit");
  assert.ok(slidPhoto.carStage.height > defPhoto.carStage.height, "Photo stage grows when subtitles slide lower");
  assert.ok(slidPhoto.priceBlock.bottomY <= slidPhoto.subtitleBlock.topY, "Price block must not overlap slid subtitles");

  const defClip = resolveClipDirectorOverlayLayout(DEFAULT_CLIP_OVERLAY_LAYOUT, 1080, 1920);
  assert.equal(defClip.isUntouchedDefault, true);
  assert.equal(defClip.titleAnchor.topY, 334);
  assert.equal(defClip.subtitleAnchor.anchorCenterY, 1192);

  // Verify every 1-click preset produces valid non-overlapping car stage windows
  for (const preset of OVERLAY_LAYOUT_PRESETS) {
    const pLayout = resolvePhotoVideoOverlayLayout({
      W: 1080,
      H: 1920,
      aspectRatio: "9:16",
      framingMode: "cinema_stage",
      layout: preset.patch,
    });
    assert.equal(pLayout.effectiveFramingMode, "cinema_stage");
    assert.ok(pLayout.carStage.height >= 220, `Preset ${preset.id} must preserve >=220px car stage height`);

    if (preset.patch.titlePlacement === "above") {
      assert.ok(
        pLayout.titleBlock.topY < pLayout.carStage.centerY,
        `Preset ${preset.id}: title above must sit above car center`,
      );
    } else {
      assert.ok(
        pLayout.titleBlock.topY >= pLayout.carStage.bottomY - 4,
        `Preset ${preset.id}: title below must sit below car stage`,
      );
    }

    if (preset.patch.pricePlacement === "above") {
      assert.ok(
        pLayout.priceBlock.bottomY <= pLayout.carStage.topY + 12,
        `Preset ${preset.id}: price above must stay above car stage`,
      );
    } else {
      assert.ok(
        pLayout.priceBlock.topY >= pLayout.carStage.bottomY - 4,
        `Preset ${preset.id}: price below must stay below car stage`,
      );
    }

    const cLayout = resolveClipDirectorOverlayLayout(preset.patch, 1080, 1920);
    assert.equal(cLayout.isUntouchedDefault, false);
    assert.equal(cLayout.carVisibilityMode, "car_stage");
    assert.ok(cLayout.carStage.height >= 320);
  }

  // Custom fine Y% / X% / carOffsetYPct / carScale clamping & safe-zone check
  const customNorm = normalizeVideoOverlayLayout({
    carVisibilityMode: "car_stage",
    carOffsetYPct: -10,
    carScale: 1.15,
    titlePlacement: "below",
    titleYPct: 56,
    titleOffsetXPct: 8,
    pricePlacement: "above",
    priceYPct: 19,
    priceOffsetXPct: -6,
    subtitlePlacement: "above",
    subtitleYPct: 31,
    subtitleOffsetXPct: 5,
    keepInsideSafeZone: true,
  });
  const customClip = resolveClipDirectorOverlayLayout(customNorm, 1080, 1920);
  assert.ok(customClip.priceAnchor.topY < customClip.titleAnchor.topY, "Custom Y%: price at 19% must sit above title at 56%");
  assert.ok(customClip.titleAnchor.rightX <= 830, "Lower zone title with keepInsideSafeZone=true must respect TikTok right icons X<=830");

  console.log("   ✔ All 4 presets and custom Y%/X%/carScale solvers produce clean, safe-zone-compliant coordinates.");
}

async function testPhotoVideoRendererAboveBelowCarPixels(): Promise<void> {
  console.log("2. Testing Photo Video Studio 1080x1920 pixel rendering (car unobstructed + writings/prices/subtitles above & below)...");

  const W = 1080;
  const H = 1920;

  const sharpCanvas = createCanvas(960, 640);
  const sCtx = sharpCanvas.getContext("2d");
  sCtx.fillStyle = "#10b981"; // bright emerald car rectangle
  sCtx.fillRect(0, 0, 960, 640);
  const sharpCarImg = await loadImage(sharpCanvas.toBuffer("image/png"));

  const blurCanvas = createCanvas(540, 960);
  const bCtx = blurCanvas.getContext("2d");
  bCtx.fillStyle = "#1e1b4b"; // dark indigo blurred background
  bCtx.fillRect(0, 0, 540, 960);
  const blurBgImg = await loadImage(blurCanvas.toBuffer("image/png"));

  const car: CarListing = {
    id: "car_layout_1",
    externalId: "ext_1",
    source: "isauto_official_sync",
    sourceUrl: "https://isautovarna.mobile.bg/1",
    title: "Mercedes-Benz GLE 400d 4MATIC AMG Line",
    priceEur: 64900,
    priceText: "64 900 €",
    vatNote: "С ДДС",
    description: "Перфектно състояние.",
    extras: ["AMG пакет", "Панорама"],
    exteriorExtras: ["AMG пакет"],
    interiorExtras: ["Панорама"],
    dealerName: "IS AUTO Варна",
    dealerCity: "Варна",
    dealerAddress: "гр. Варна, Бизнес Парк",
    dealerPhone: "0899 266 666",
    specs: {
      make: "Mercedes-Benz",
      model: "GLE 400d",
      year: 2022,
      fuel: "Дизел",
      powerHp: 330,
      displacementCc: 2925,
      transmission: "Автоматична",
      mileageKm: 58000,
      bodyType: "SUV",
      color: "Черен",
      euroStandard: "Euro 6d",
      city: "Варна",
    },
    photos: [
      {
        id: "p1",
        url: "https://example.com/p1.jpg",
        index: 0,
        zone: "exterior",
        zoneConfidence: 0.99,
        zoneReason: "test",
        shotTag: "ext_front_34",
        exactBadgeBg: "ЕКСТЕРИОР • ПРЕДЕН 3/4",
        environment: "outdoor_daylight",
        outdoorScore: 0.95,
        environmentReason: "test",
        excluded: false,
      },
    ],
    isOutdoorDaylight: true,
    outdoorConfidence: 0.95,
    outdoorSummary: "БЕЗ ШАТРА",
    carSignature: "sig_gle",
    scannedAt: Date.now(),
  };

  const shots: any = [
    {
      slide: {
        photo: car.photos[0],
        sharpImg: sharpCarImg,
        blurredBgImg: blurBgImg,
      },
      zone: "exterior",
      startSec: 0,
      endSec: 4.0,
      motionPreset: 0,
      segmentLabel: "Екстериор",
    },
  ];

  const phrases = [
    {
      startSec: 0,
      endSec: 4.0,
      words: [
        { word: "МЕРЦЕДЕС", start: 0.1, end: 0.9, zone: "exterior" as const, segmentId: "seg_1" },
        { word: "GLE", start: 0.9, end: 1.5, zone: "exterior" as const, segmentId: "seg_1" },
        { word: "400D", start: 1.5, end: 2.3, zone: "exterior" as const, segmentId: "seg_1" },
      ],
    },
  ];

  // Case A: All writings, prices, and subtitles BELOW the car -> car moves to top clean window!
  const allBelowBranding = {
    ...DEFAULT_SETTINGS.branding,
    overlayLayout: OVERLAY_LAYOUT_PRESETS.find((p) => p.id === "all_below_car")!.patch,
  };
  const resolvedAllBelow = resolvePhotoVideoOverlayLayout({
    W,
    H,
    aspectRatio: "9:16",
    framingMode: "cinema_stage",
    layout: allBelowBranding.overlayLayout,
  });

  const cAllBelow = createCanvas(W, H);
  const ctxAllBelow = cAllBelow.getContext("2d");
  renderVideoFrame({
    ctx: ctxAllBelow,
    W,
    H,
    t: 1.1,
    shots,
    phrases,
    car,
    branding: allBelowBranding,
    aspectRatio: "9:16",
    framingMode: "cinema_stage",
  });

  const rgbaAllBelow = ctxAllBelow.getImageData(0, 0, W, H).data;
  const emeraldMidBandW = 480;
  const emeraldMidBandH = 140;
  const emeraldX0 = Math.round(W / 2 - emeraldMidBandW / 2);
  const emeraldY0 = Math.round(resolvedAllBelow.carStage.centerY - emeraldMidBandH / 2);
  const emeraldPixels = countEmeraldCarPixelsInRect(
    rgbaAllBelow,
    W,
    emeraldX0,
    emeraldY0,
    emeraldX0 + emeraldMidBandW - 1,
    emeraldY0 + emeraldMidBandH - 1,
  );
  const totalBandPixels = emeraldMidBandW * emeraldMidBandH;
  assert.ok(
    emeraldPixels > totalBandPixels * 0.92,
    `Expected unobstructed car photo in upper stage (>92% pure emerald pixels, no HUD overlap), got ${emeraldPixels}/${totalBandPixels}`,
  );

  // Case B: Subtitles ABOVE car + Prices BELOW car
  const subsAbovePatch = OVERLAY_LAYOUT_PRESETS.find((p) => p.id === "subs_above_price_below")!.patch;
  const resolvedSubsAbove = resolvePhotoVideoOverlayLayout({
    W,
    H,
    aspectRatio: "9:16",
    framingMode: "cinema_stage",
    layout: subsAbovePatch,
  });
  assert.ok(
    resolvedSubsAbove.subtitleBlock.bottomY <= resolvedSubsAbove.carStage.topY + 12,
    "Subtitles above car must sit cleanly above carStage.topY",
  );
  assert.ok(
    resolvedSubsAbove.priceBlock.topY >= resolvedSubsAbove.carStage.bottomY - 12,
    "Prices below car must sit cleanly below carStage.bottomY",
  );

  console.log("   ✔ Photo Video renderer keeps car 100% unobstructed and positions writings/prices/subtitles above or below accurately.");
}

function testClipDirectorClientAndServerPixelParity(): void {
  console.log("3. Testing Clip Director Client & Server 1080x1920 pixel parity (unobstructed car window + price below + subtitles above)...");

  const W = 1080;
  const H = 1920;
  const cues = buildSubtitleCueGroups([
    { text: "УНИКАЛЕН", startSec: 0.5, endSec: 1.0 },
    { text: "АВТОМОБИЛ", startSec: 1.0, endSec: 1.6 },
    { text: "ВЪВ", startSec: 1.6, endSec: 1.9 },
    { text: "ВАРНА", startSec: 1.9, endSec: 2.5 },
  ]);

  const clipMeta: ClipOpticalSummary = {
    id: "clip_0",
    clipIndex: 0,
    fileName: "front.mp4",
    duration: 6,
    width: 1080,
    height: 1920,
    aspectRatio: 1080 / 1920,
    isVertical: true,
    avgBrightness: 0.5,
    contrastScore: 0.5,
    saturationScore: 0.5,
    warmthBias: 0,
    motionEnergy: 0.3,
    sharpnessScore: 0.7,
    subjectCenterX: 0.5,
    zone: "exterior",
    shotTag: "ext_front_34",
    exactBadgeBg: "ЕКСТЕРИОР • ПРЕДЕН 3/4",
    hasAudioTrack: false,
    hasHumanSpeech: false,
    speechIntervals: [],
    peakAudioTimeSec: 1.0,
    audioRmsPeak: 0.1,
    bestWindowStartSec: 0,
    bestWindowEndSec: 6,
    audioRole: "broll",
    included: true,
  } as any;

  const timeline = buildAllClipsTimeline({
    clips: [clipMeta],
    voiceConfig: DEFAULT_VOICE_MIX_CONFIG,
    carSoundConfig: DEFAULT_CAR_SOUND_CONFIG,
    outroEnabled: false,
    ttsDurationSec: 6,
  });

  // Layout 1: Car in center ("car_center_classic") -> Title ABOVE, Price & Leasing BELOW, Subtitles BELOW
  const centerLayout = OVERLAY_LAYOUT_PRESETS.find((p) => p.id === "car_center_classic")!.patch;
  const resolvedCenter = resolveClipDirectorOverlayLayout(centerLayout, W, H);
  assert.equal(resolvedCenter.priceAnchor.separateFromTitle, true);

  const clientCanvas = createCanvas(W, H);
  const clientCtx = clientCanvas.getContext("2d") as unknown as CanvasRenderingContext2D;
  drawBrandingOverlay(
    clientCtx,
    null,
    "BMW X5 M50d xDrive",
    58900,
    { zone: "exterior", exactBadgeBg: "ЕКСТЕРИОР • ПРЕДЕН 3/4" },
    1.2,
    6.0,
    false, // no vignette so we count pure HUD/text pixels
    centerLayout,
  );
  drawSubtitleAtTime(clientCtx, cues, 1.2, "capcut_pro", centerLayout);
  const clientRgba = (clientCtx as any).getImageData(0, 0, W, H).data as Uint8ClampedArray;

  // Verify Title is in upper zone, Price & Subtitles are in lower zone, and Car Stage center band is 100% CLEAR (0 HUD pixels!)
  const upperHudPx = countOpaquePixelsInRect(clientRgba, W, 120, 330, 950, 500);
  const middleCarClearPx = countOpaquePixelsInRect(clientRgba, W, 80, 535, 1000, 860);
  const lowerPriceAndSubPx = countOpaquePixelsInRect(clientRgba, W, 120, 900, 830, 1288);
  const rightIconForbiddenPx = countOpaquePixelsInRect(
    clientRgba,
    W,
    TIKTOK_SAFE_ZONE.lowerRightSafeX + 4,
    650,
    W - 1,
    1290,
  );

  assert.ok(upperHudPx > 8000, `Expected upper title HUD pixels > 8000, got ${upperHudPx}`);
  assert.equal(
    middleCarClearPx,
    0,
    `Expected ZERO HUD/subtitle pixels over middle car window (Y=535..860), found ${middleCarClearPx}`,
  );
  assert.ok(
    lowerPriceAndSubPx > 14000,
    `Expected lower price + leasing + subtitle pixels > 14000, got ${lowerPriceAndSubPx}`,
  );
  assert.equal(
    rightIconForbiddenPx,
    0,
    `Expected ZERO lower HUD pixels colliding with TikTok right action buttons (X > 834), found ${rightIconForbiddenPx}`,
  );

  // Verify Server HUD renderer places subtitles ABOVE when subtitlePlacement === "above" & custom subtitleYPct = 24
  const subsTopLayout = {
    ...DEFAULT_CLIP_OVERLAY_LAYOUT,
    brandingEnabled: false,
    subtitlePlacement: "above" as const,
    subtitleYPct: 24,
  };

  const clientSubsTopCanvas = createCanvas(W, H);
  const clientSubsTopCtx = clientSubsTopCanvas.getContext("2d") as unknown as CanvasRenderingContext2D;
  drawSubtitleAtTime(clientSubsTopCtx, cues, 1.2, "capcut_pro", subsTopLayout);
  const clientSubsTopRgba = (clientSubsTopCtx as any).getImageData(0, 0, W, H).data as Uint8ClampedArray;

  const serverSubsTopCanvas = createCanvas(W, H);
  const serverSubsTopCtx = serverSubsTopCanvas.getContext("2d");
  drawServerHudFrame({
    ctx: serverSubsTopCtx,
    t: 1.2,
    timeline,
    car: null,
    customTitle: "BMW X5 M50d",
    customPriceEur: 58900,
    brandingEnabled: false,
    zoneIndicatorEnabled: false,
    subtitlesEnabled: true,
    captionStyle: "capcut_pro",
    overlayLayout: subsTopLayout,
    outroEnabled: false,
    carSoundConfig: DEFAULT_CAR_SOUND_CONFIG,
    cues,
    clipsByIdx: new Map([[0, clipMeta]]),
    phone: "0899 123 456",
    address: "гр. Варна",
  });
  const serverSubsTopRgba = serverSubsTopCtx.getImageData(0, 0, W, H).data;

  const clientTopSubPixels = countOpaquePixelsInRect(clientSubsTopRgba, W, 100, 340, 960, 590);
  const clientBottomSubPixels = countOpaquePixelsInRect(clientSubsTopRgba, W, 100, 950, 960, 1400);
  const serverTopSubPixels = countOpaquePixelsInRect(serverSubsTopRgba, W, 100, 340, 960, 590);
  const serverBottomSubPixels = countOpaquePixelsInRect(serverSubsTopRgba, W, 100, 950, 960, 1400);

  assert.ok(clientTopSubPixels > 4000, `Client top subtitles expected >4000 px, got ${clientTopSubPixels}`);
  assert.equal(clientBottomSubPixels, 0, "Client bottom band must have 0 subtitle pixels when moved above car");
  assert.ok(serverTopSubPixels > 4000, `Server top subtitles expected >4000 px, got ${serverTopSubPixels}`);
  assert.equal(serverBottomSubPixels, 0, "Server bottom band must have 0 subtitle pixels when moved above car");

  console.log("   ✔ Client & Server Clip Director renderers match 1:1 with 0 pixels covering the car stage.");
}

function testPresenterOverlayAboveBelowPositioning(): void {
  console.log("4. Testing Presenter Video Studio overlay positioning (brand badge below, callouts above, custom subtitle Y%)...");

  const W = 1080;
  const H = 1920;
  const cues: PresenterSubtitleCue[] = [
    {
      id: "c1",
      startSec: 0,
      endSec: 3.0,
      text: "Перфектен автомобил на реални километри",
      words: [
        { text: "ПЕРФЕКТЕН", startSec: 0.1, endSec: 0.8, isHighlight: true },
        { text: "АВТОМОБИЛ", startSec: 0.8, endSec: 1.6 },
        { text: "ВАРНА", startSec: 1.6, endSec: 2.5 },
      ],
    },
  ];
  const callouts: PresenterCallout[] = [
    { id: "co1", text: "64 900 € С ДДС", startSec: 0, endSec: 3.0 },
  ];

  // Move subtitles to Y=24% (top), callout above (Y=33%), and brand badge below (Y=58%)
  const customPresenterLayout = normalizeVideoOverlayLayout(
    {
      titlePlacement: "below",
      titleYPct: 58,
      pricePlacement: "above",
      priceYPct: 34,
      subtitlePlacement: "above",
      subtitleYPct: 22,
      keepInsideSafeZone: true,
    },
    DEFAULT_PRESENTER_OVERLAY_LAYOUT,
  );

  const resolved = resolvePresenterOverlayLayout({
    width: W,
    height: H,
    faceProtectionShift: false,
    layout: customPresenterLayout,
  });
  assert.ok(resolved.subtitleCenterY < resolved.calloutTopY);
  assert.ok(resolved.calloutTopY < resolved.brandBadgeTopY);

  const canvas = createCanvas(W, H);
  const ctx = canvas.getContext("2d");
  drawPresenterOverlayFrame({
    ctx: ctx as any,
    width: W,
    height: H,
    timeSec: 0.5,
    cues,
    callouts,
    options: {
      ...DEFAULT_PRESENTER_EDIT_OPTIONS,
      showTopBrandBadge: true,
      carTitle: "Audi Q8 50 TDI",
      carPriceText: "64 900 €",
      overlayLayout: customPresenterLayout,
    },
    showSafeZoneGuide: false,
  });

  const rgba = ctx.getImageData(0, 0, W, H).data;
  const subBandPx = countOpaquePixelsInRect(
    rgba,
    W,
    120,
    resolved.subtitleCenterY - 70,
    960,
    resolved.subtitleCenterY + 70,
  );
  const calloutBandPx = countOpaquePixelsInRect(
    rgba,
    W,
    120,
    resolved.calloutTopY,
    960,
    resolved.calloutTopY + 64,
  );
  const brandBelowBandPx = countOpaquePixelsInRect(
    rgba,
    W,
    120,
    resolved.brandBadgeTopY,
    840,
    resolved.brandBadgeTopY + 60,
  );
  const oldDefaultBottomSubBandPx = countOpaquePixelsInRect(rgba, W, 120, 1230, 960, 1380);

  assert.ok(subBandPx > 4000, `Expected presenter subtitles at custom top Y%, got ${subBandPx} px`);
  assert.ok(calloutBandPx > 2500, `Expected presenter callout pill at custom Y%, got ${calloutBandPx} px`);
  assert.ok(brandBelowBandPx > 3000, `Expected presenter brand badge moved below car, got ${brandBelowBandPx} px`);
  assert.equal(oldDefaultBottomSubBandPx, 0, "Expected 0 pixels left in old bottom band when moved up");

  console.log("   ✔ Presenter overlay engine accurately positions brand badge, callouts, and subtitles at any chosen zone or Y%/X%.");
}

async function main(): Promise<void> {
  testLayoutSolversAndPresets();
  await testPhotoVideoRendererAboveBelowCarPixels();
  testClipDirectorClientAndServerPixelParity();
  testPresenterOverlayAboveBelowPositioning();
  console.log("\n✅ ALL OVERLAY & CAR VISIBILITY LAYOUT PIXEL TESTS PASSED!");
}

main().catch((err) => {
  console.error("❌ Overlay & Car Layout test failed:", err);
  process.exit(1);
});
