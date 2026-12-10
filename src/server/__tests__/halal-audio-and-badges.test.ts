import assert from "node:assert/strict";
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
}

runTests().catch((err) => {
  console.error("❌ Test failed:", err);
  process.exit(1);
});
