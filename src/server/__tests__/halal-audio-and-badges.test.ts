import assert from "node:assert/strict";
import { createCanvas, loadImage } from "@napi-rs/canvas";
import {
  DEFAULT_IS_AUTO_ADDRESS_BG,
  formatBulgarianVideoAddress,
  formatShortZoneBadge,
  parseGeminiExactPhotoBatchResponse,
} from "../../shared/photo-shot-tags.js";
import {
  buildHalalAudioPreviewWav,
  buildHalalSfxCuesFromShots,
  mixHalalNaturalAudioIntoNarration,
  resolveHalalAudioConfig,
} from "../../shared/halal-natural-audio.js";
import { calculateCarLeasingQuote } from "../../shared/leasing-calculator.js";
import { renderVideoFrame } from "../video-renderer.js";

function computeRms(buf: Float32Array): number {
  let s = 0;
  for (let i = 0; i < buf.length; i++) s += buf[i] * buf[i];
  return Math.sqrt(s / Math.max(1, buf.length));
}

function computePeak(buf: Float32Array): number {
  let p = 0;
  for (let i = 0; i < buf.length; i++) {
    const a = Math.abs(buf[i]);
    if (a > p) p = a;
  }
  return p;
}

async function runTests() {
  // 1. Bulgarian Cyrillic address formatting next to phone
  assert.equal(
    formatBulgarianVideoAddress("гр. Варна, Бизнес Парк Варна, сграда B6"),
    "Варна, Бизнес парк сграда Б6",
  );
  assert.equal(formatBulgarianVideoAddress(""), DEFAULT_IS_AUTO_ADDRESS_BG);
  assert.equal(formatBulgarianVideoAddress("Варна, Бизнес парк сграда Б6"), "Варна, Бизнес парк сграда Б6");
  assert.ok(!formatBulgarianVideoAddress("гр. Варна, Бизнес Парк Варна, сграда B6").includes("B6"));
  console.log("✔ Test 1 passed: Bulgarian Cyrillic address formatting ('Варна, Бизнес парк сграда Б6')");

  // 2. High-precision top zone badge formatting
  assert.equal(
    formatShortZoneBadge("exterior", "ext_front_34", "Преден 3/4 изглед"),
    "ЕКСТЕРИОР • ПРЕДЕН 3/4 ИЗГЛЕД",
  );
  assert.equal(
    formatShortZoneBadge("interior", "int_rear_seats", "Интериор • Задни кожени седалки"),
    "ИНТЕРИОР • ЗАДНИ КОЖЕНИ СЕДАЛКИ",
  );
  assert.equal(
    formatShortZoneBadge("interior", "int_gauges"),
    "ИНТЕРИОР • КИЛОМЕТРАЖ И УРЕДИ",
  );
  assert.equal(
    formatShortZoneBadge("interior", "int_door_panel"),
    "ИНТЕРИОР • ВРАТА И БУТОНИ",
  );
  assert.equal(
    formatShortZoneBadge("exterior", "ext_rear_34"),
    "ЕКСТЕРИОР • ЗАДЕН 3/4 ИЗГЛЕД",
  );
  console.log("✔ Test 2 passed: High-precision Exterior/Interior badge formatting");

  // 3. Gemini Vision JSON batch response parser & zone/tag coherence
  const mockGeminiJson = `\`\`\`json
  [
    {"index": 0, "zone": "exterior", "shotTag": "ext_front_34", "exactBadgeBg": "Преден 3/4 изглед"},
    {"index": 1, "zone": "interior", "shotTag": "int_audio", "exactBadgeBg": "Озвучаване Burmester"},
    {"index": 2, "zone": "interior", "shotTag": "int_rear_seats", "exactBadgeBg": "Интериор • Задни седалки"}
  ]
  \`\`\``;
  const parsed = parseGeminiExactPhotoBatchResponse(mockGeminiJson, 3);
  assert.equal(parsed.length, 3);
  assert.equal(parsed[0].exactBadgeBg, "ЕКСТЕРИОР • ПРЕДЕН 3/4 ИЗГЛЕД");
  assert.equal(parsed[1].shotTag, "int_audio");
  assert.equal(parsed[1].exactBadgeBg, "ИНТЕРИОР • ОЗВУЧАВАНЕ BURMESTER");
  assert.equal(parsed[2].exactBadgeBg, "ИНТЕРИОР • ЗАДНИ СЕДАЛКИ");
  console.log("✔ Test 3 passed: Gemini Flash Vision batch response parsing & coherence");

  // 4. VAT & Installments display rules
  const exempt = calculateCarLeasingQuote({
    priceEur: 69900,
    priceText: "69 900 €",
    vatNote: "Не се начислява ДДС",
  });
  assert.equal(exempt.priceBadgeText, "69 900 € ОСВОБОДЕН ОТ ДДС");
  assert.equal(exempt.downPaymentValueText, "13 980 €");
  assert.equal(exempt.monthlyValueText, "1 330 € / мес.");
  assert.ok(!exempt.downPaymentValueText.includes("ДДС"));
  assert.ok(!exempt.monthlyValueText.includes("ДДС"));

  const excl = calculateCarLeasingQuote({
    priceEur: 49900,
    priceText: "49 900 €",
    vatNote: "без ДДС",
  });
  assert.equal(excl.priceBadgeText, "49 900 € БЕЗ ДДС");
  assert.equal(excl.downPaymentValueText, "11 976 €");
  assert.equal(excl.monthlyValueText, "1 140 € / мес.");
  assert.ok(!excl.downPaymentShortLabel.includes("ДДС"));
  console.log("✔ Test 4 passed: VAT badge ('ОСВОБОДЕН ОТ ДДС') & VAT-free installment text");

  // 5. Salafi Halal Natural SFX & Natural Ambience DSP mixer
  const sr = 44100;
  const durSec = 6.0;
  const totalSamples = Math.round(sr * durSec);
  const fakeVoice = new Float32Array(totalSamples);
  // Populate speech-like envelope bursts in seconds 0.4..2.0 and 2.5..5.5 (leaving pauses to verify ambience)
  for (let i = 0; i < totalSamples; i++) {
    const t = i / sr;
    const inSpeech = (t >= 0.4 && t <= 2.0) || (t >= 2.5 && t <= 5.5);
    fakeVoice[i] = inSpeech ? Math.sin(2 * Math.PI * 180 * t) * 0.25 : 0;
  }

  const shots = [
    { zone: "exterior" as const, startSec: 0, endSec: 2.1, shotTag: "ext_front_34" },
    { zone: "interior" as const, startSec: 2.1, endSec: 4.3, shotTag: "int_cockpit" },
    { zone: "exterior" as const, startSec: 4.3, endSec: 6.0, shotTag: "ext_rear_34" },
  ];

  const cues = buildHalalSfxCuesFromShots(shots, durSec);
  assert.ok(cues.some((c) => c.kind === "intro_shutter"), "Expected intro_shutter cue");
  assert.ok(cues.some((c) => c.kind === "car_door_close"), "Expected car_door_close cue at Exterior -> Interior");

  // Default config resolves cleanly
  const defCfg = resolveHalalAudioConfig(undefined);
  assert.equal(defCfg.sfxEnabled, true);
  assert.equal(defCfg.ambienceMode, "outdoor_breeze");

  // Disabled returns identical copy
  const untouched = mixHalalNaturalAudioIntoNarration({
    voicePcm: fakeVoice,
    sampleRate: sr,
    shots,
    config: { sfxEnabled: false, ambienceMode: "none" },
  });
  assert.equal(untouched.length, fakeVoice.length);
  assert.equal(computeRms(untouched.subarray(Math.round(2.1 * sr), Math.round(2.4 * sr))), 0);

  // All 3 ambience modes + SFX preserve length, avoid clipping, and add gentle natural energy in silent gaps
  for (const mode of ["outdoor_breeze", "gentle_rain", "cabin_air"] as const) {
    const mixed = mixHalalNaturalAudioIntoNarration({
      voicePcm: fakeVoice,
      sampleRate: sr,
      shots,
      config: { sfxEnabled: true, sfxLevel: "subtle", ambienceMode: mode, ambienceLevel: "subtle" },
    });
    assert.equal(mixed.length, fakeVoice.length, `Length must stay sample-exact for ${mode}`);
    const peak = computePeak(mixed);
    assert.ok(peak <= 0.96, `Peak ${peak} must stay below clipping for ${mode}`);
    const gapRms = computeRms(mixed.subarray(Math.round(5.6 * sr), Math.round(5.85 * sr)));
    assert.ok(gapRms > 0.005 && gapRms < 0.08, `Expected gentle subtle ambience RMS for ${mode}, got ${gapRms}`);
  }

  // Verify pure ambience bed has zero narrow sinusoidal musical pitch (autocorrelation check at musical periods 100Hz..800Hz)
  const pureBed = mixHalalNaturalAudioIntoNarration({
    voicePcm: new Float32Array(sr * 2),
    sampleRate: sr,
    shots: [],
    config: { sfxEnabled: false, ambienceMode: "outdoor_breeze", ambienceLevel: "medium" },
  });
  const slice = pureBed.subarray(Math.round(sr * 0.5), Math.round(sr * 1.5));
  const e0 = slice.reduce((acc, v) => acc + v * v, 0) || 1;
  let maxMusicalCorr = 0;
  for (const hz of [110, 220, 330, 440, 523.25, 659.25]) {
    const lag = Math.round(sr / hz);
    let dot = 0;
    for (let i = 0; i < slice.length - lag; i++) dot += slice[i] * slice[i + lag];
    const corr = Math.abs(dot / e0);
    if (corr > maxMusicalCorr) maxMusicalCorr = corr;
  }
  assert.ok(
    maxMusicalCorr < 0.35,
    `Ambience bed must be aperiodic natural noise with zero musical pitch (corr=${maxMusicalCorr})`,
  );

  // Preview WAV builder produces valid RIFF WAVE header
  const previewWav = buildHalalAudioPreviewWav({
    sfxEnabled: true,
    ambienceMode: "outdoor_breeze",
    sfxLevel: "subtle",
    ambienceLevel: "subtle",
  });
  assert.ok(previewWav.byteLength > 44 + 44100 * 2 * 2, "Expected 3s 16-bit PCM WAV preview");
  const hdr = new TextDecoder().decode(new Uint8Array(previewWav, 0, 4));
  assert.equal(hdr, "RIFF");
  console.log("✔ Test 5 passed: Salafi Halal natural SFX & ambience DSP verified (aperiodic, non-musical, sample-exact, zero clipping)");

  // 6. Strict Zoom-Aware 9:16 TikTok / Reels / Shorts Safe-Zone pixel audit:
  // Top bar (Y < 330), Left 20:9 zoom crop (X < 132), Right TikTok buttons (X > 830 for lower HUD Y >= 900),
  // and Bottom @username / caption / nav bar (Y > 1290) MUST have ZERO bright HUD/text pixels!
  const dummyPhotoCanvas = createCanvas(800, 600);
  const dctx = dummyPhotoCanvas.getContext("2d");
  dctx.fillStyle = "#161920";
  dctx.fillRect(0, 0, 800, 600);
  const dummyImg = await loadImage(dummyPhotoCanvas.toBuffer("image/png"));

  for (const testCase of [
    { priceEur: 64900, priceText: "64 900 €", vatNote: "Без ДДС", label: "BMW 740 d (15 576 € / 1 482 €)" },
    { priceEur: 299900, priceText: "299 900 €", vatNote: "Без ДДС", label: "High-price stress (71 976 € / 6 849 €)" },
  ]) {
    const frameCanvas = createCanvas(1080, 1920);
    const fctx = frameCanvas.getContext("2d");
    renderVideoFrame({
      ctx: fctx,
      W: 1080,
      H: 1920,
      t: 1.2,
      shots: [
        {
          slide: {
            photo: {
              id: "p1",
              url: "",
              index: 0,
              zone: "exterior",
              zoneConfidence: 0.99,
              zoneReason: "test",
              shotTag: "ext_front_34",
              environment: "outdoor_daylight",
              outdoorScore: 0.99,
              environmentReason: "test",
              excluded: false,
            },
            sharpImg: dummyImg,
            blurredBgImg: dummyImg,
          },
          zone: "exterior",
          startSec: 0,
          endSec: 5,
          motionPreset: 0,
          segmentLabel: "Екстериор",
        },
      ],
      phrases: [
        {
          startSec: 0,
          endSec: 4,
          words: [
            { word: "Уникален", start: 0.0, end: 0.6, zone: "exterior", segmentId: "seg_1" },
            { word: "BMW", start: 0.6, end: 1.0, zone: "exterior", segmentId: "seg_1" },
            { word: "740d", start: 1.0, end: 1.5, zone: "exterior", segmentId: "seg_1" },
            { word: "xDrive", start: 1.5, end: 2.0, zone: "exterior", segmentId: "seg_1" },
            { word: "с", start: 2.0, end: 2.2, zone: "exterior", segmentId: "seg_1" },
            { word: "гарантиран", start: 2.2, end: 2.9, zone: "exterior", segmentId: "seg_1" },
            { word: "произход", start: 2.9, end: 3.5, zone: "exterior", segmentId: "seg_1" },
            { word: "и", start: 3.5, end: 3.7, zone: "exterior", segmentId: "seg_1" },
            { word: "лизинг", start: 3.7, end: 4.0, zone: "exterior", segmentId: "seg_1" },
          ],
        },
      ],
      car: {
        id: "test_car",
        externalId: "test_car",
        source: "mobile_bg",
        sourceUrl: "",
        title: "BMW 740 d/xDrive M-Sport Individual",
        priceEur: testCase.priceEur,
        priceText: testCase.priceText,
        vatNote: testCase.vatNote,
        specs: {
          make: "BMW",
          model: "740 d",
          year: 2023,
          powerHp: 300,
          displacementCc: 2993,
          fuel: "Дизелов",
          transmission: "Автоматична",
          bodyType: "Седан",
          mileageKm: 45000,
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
        dealerAddress: "Варна, Бизнес парк сграда Б6",
        dealerPhone: "0899 266 666",
        isOutdoorDaylight: true,
        outdoorConfidence: 0.99,
        outdoorSummary: "outdoor",
        carSignature: "bmw-740d-test",
        photos: [],
        scannedAt: Date.now(),
      },
      branding: {
        dealerTitle: "IS AUTO ВАРНА",
        dealerSubtitle: "",
        cityAndAddress: "Варна, Бизнес парк сграда Б6",
        phone: "0899 266 666",
        showPriceBadge: true,
        showSpecsBar: true,
        showZoneIndicator: true,
        showSubtitles: true,
        showLeasingBar: true,
        accentColor: "#e62e3d",
      },
      aspectRatio: "9:16",
      framingMode: "cinema_stage",
    });

    const data = fctx.getImageData(0, 0, 1080, 1920).data;

    // Helper: count pixels clearly brighter than the dark ambient backdrop (lum > 75 or vivid crimson/green HUD)
    const countBrightPixels = (x0: number, y0: number, x1: number, y1: number) => {
      let count = 0;
      for (let y = y0; y <= y1; y++) {
        for (let x = x0; x <= x1; x++) {
          const idx = (y * 1080 + x) * 4;
          const r = data[idx];
          const g = data[idx + 1];
          const b = data[idx + 2];
          const lum = (r + g + b) / 3;
          if (lum > 75 || r > 120 || g > 120) count++;
        }
      }
      return count;
    };

    // 6a. Forbidden TOP TikTok bar (Y = 0..329): ZERO HUD pixels
    const topForbidden = countBrightPixels(0, 0, 1079, 329);
    assert.equal(topForbidden, 0, `${testCase.label}: found ${topForbidden} bright pixels in TikTok TOP bar (Y < 330)`);

    // 6b. Forbidden BOTTOM TikTok caption/menu bar (Y = 1291..1919): ZERO HUD/subtitle pixels
    const bottomForbidden = countBrightPixels(0, 1291, 1079, 1919);
    assert.equal(bottomForbidden, 0, `${testCase.label}: found ${bottomForbidden} bright pixels in TikTok BOTTOM zone (Y > 1290)`);

    // 6c. Forbidden LEFT 20:9 zoom-crop strip (X = 0..131): ZERO HUD pixels
    const leftForbidden = countBrightPixels(0, 0, 131, 1919);
    assert.equal(leftForbidden, 0, `${testCase.label}: found ${leftForbidden} bright pixels in TikTok LEFT crop zone (X < 132)`);

    // 6d. Forbidden RIGHT TikTok Like/Comment/Bookmark/Share column for ALL lower HUD (price, contact, leasing, subtitles: Y = 900..1290, X = 831..1079): ZERO HUD pixels
    const rightLowerForbidden = countBrightPixels(831, 900, 1079, 1290);
    assert.equal(
      rightLowerForbidden,
      0,
      `${testCase.label}: found ${rightLowerForbidden} bright pixels in TikTok RIGHT buttons zone (X > 830, Y >= 900)`,
    );

    // 6e. Forbidden RIGHT 20:9 zoom-crop strip in header (X = 949..1079, Y = 330..899): ZERO HUD pixels
    const rightHeaderForbidden = countBrightPixels(949, 330, 1079, 899);
    assert.equal(
      rightHeaderForbidden,
      0,
      `${testCase.label}: found ${rightHeaderForbidden} bright pixels in TikTok RIGHT header crop zone (X > 948)`,
    );

    // 6f. Positive check: confirm leasing green text AND subtitles actually rendered cleanly INSIDE the safe corridor!
    let leasingGreenCount = 0;
    for (let y = 1036; y <= 1094; y++) {
      for (let x = 132; x <= 830; x++) {
        const idx = (y * 1080 + x) * 4;
        if (data[idx + 1] > 150 && data[idx + 1] > data[idx] + 40) leasingGreenCount++;
      }
    }
    assert.ok(leasingGreenCount > 200, `${testCase.label}: expected monthly installment text inside safe corridor X=132..830, Y=1036..1094`);

    const subtitleBright = countBrightPixels(132, 1110, 830, 1288);
    assert.ok(subtitleBright > 500, `${testCase.label}: expected karaoke subtitles inside safe corridor X=132..830, Y=1110..1288`);
  }
  console.log("✔ Test 6 passed: 9:16 Photo Slideshow HUD, Leasing & Subtitles strictly inside Zoom-Aware TikTok Safe Zone (Y=330..1290, X=132..830 lower / 132..948 top)");
}

runTests().catch((err) => {
  console.error("❌ Test failed:", err);
  process.exit(1);
});
