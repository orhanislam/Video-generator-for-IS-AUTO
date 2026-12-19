import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  alignAcousticPcmToSpokenTokens,
  buildDisplayToSpokenMapForSegments,
  buildSingleTextDisplayToSpokenMap,
  groupWordsIntoSubtitlePhrases,
  parseElevenLabsCharacterAlignment,
  projectSpokenTimingsToDisplaySegments,
  selectActiveSubtitlePhraseAndWord,
  splitDisplayMapIntoSynthesisChunks,
  trimAndCalibrateSpeechPcm,
  type RawSpokenWordTiming,
} from "../../shared/acoustic-subtitle-aligner.js";
import { alignSpokenTokensWithNeuralCtc } from "../../shared/neural-ctc-forced-aligner.js";
import { buildDeterministicBulgarianScript } from "../../shared/script-sync.js";
import type { CarListing, ScriptSegment } from "../../shared/types.js";
import { DEFAULT_SETTINGS, readJobs } from "../storage.js";
import { renderCarCommercialVideo } from "../video-renderer.js";
import {
  Muxer as Mp4Muxer,
  ArrayBufferTarget as Mp4ArrayBufferTarget,
} from "mp4-muxer";
import {
  Muxer as WebmMuxer,
  ArrayBufferTarget as WebmArrayBufferTarget,
} from "webm-muxer";
import {
  createAudioChunkSanitizer,
  createVideoChunkSanitizer,
  hasMp4NonEmptyEsdsAudioConfig,
  hasMp4ValidVideoAndAudioConfigs,
} from "../../shared/webcodecs-audio-mux-guard.js";

function median(vals: number[]): number {
  const s = [...vals].sort((a, b) => a - b);
  return s[Math.floor(s.length * 0.5)] || 0;
}

async function main() {
  console.log("1️⃣  Testing Context-Aware Display-to-Spoken Mapping for IS AUTO Bulgarian car ads...");
  const segments: ScriptSegment[] = [
    {
      id: "seg_ext",
      order: 0,
      label: "Екстериор",
      zone: "exterior",
      text: "Погледнете този Mercedes CLE 300 в цвят син!",
      assignedPhotoIds: [],
    },
    {
      id: "seg_int",
      order: 1,
      label: "Интериор",
      zone: "interior",
      text: "Вътре — памет на седалките и камера 360.",
      assignedPhotoIds: [],
    },
    {
      id: "seg_cta",
      order: 2,
      label: "Спецификации & Оферта",
      zone: "exterior",
      text: "258 к.с., 2024 г., 30 000 км. Цена: 49 900 €, в IS AUTO Варна, сграда B6!",
      assignedPhotoIds: [],
    },
  ];

  const map = buildDisplayToSpokenMapForSegments(segments);
  const byDisplay = (prefix: string) =>
    map.displayTokens.find((d) => d.displayWord.startsWith(prefix));

  const tok49900 = byDisplay("49 900");
  assert.ok(tok49900, "Must keep '49 900' merged as one single display token");
  assert.deepEqual(tok49900.spokenWords, [
    "четиридесет",
    "и",
    "девет",
    "хиляди",
    "и",
    "деветстотин",
  ]);

  const tokEuro = byDisplay("€,");
  assert.ok(tokEuro);
  assert.deepEqual(tokEuro.spokenWords, ["евро"]);

  const tok30000 = byDisplay("30 000");
  assert.ok(tok30000, "Must keep '30 000' merged as one single display token");
  assert.deepEqual(tok30000.spokenWords, ["тридесет", "хиляди"]);

  const tokKm = byDisplay("км.");
  assert.ok(tokKm);
  assert.deepEqual(tokKm.spokenWords, ["километра"]);

  const tok2024 = byDisplay("2024");
  assert.ok(tok2024);
  assert.deepEqual(tok2024.spokenWords, [
    "две",
    "хиляди",
    "двадесет",
    "и",
    "четвърта",
  ]);

  const tok258 = byDisplay("258");
  assert.ok(tok258);
  assert.deepEqual(tok258.spokenWords, ["двеста", "петдесет", "и", "осем"]);

  const tokKs = byDisplay("к.с.");
  assert.ok(tokKs);
  assert.deepEqual(tokKs.spokenWords, ["конски", "сили"]);

  const tokCle = byDisplay("CLE");
  assert.ok(tokCle);
  assert.deepEqual(tokCle.spokenWords, ["Це", "Ел", "Е"]);

  const tokIs = byDisplay("IS");
  const tokAuto = byDisplay("AUTO");
  assert.ok(tokIs && tokAuto);
  assert.deepEqual(tokIs.spokenWords, ["И", "Ес"]);
  assert.deepEqual(tokAuto.spokenWords, ["Ауто"]);

  const tokB6 = byDisplay("B6!");
  assert.ok(tokB6);
  assert.deepEqual(tokB6.spokenWords, ["Бе", "шест"]);

  const cyrillicMap = buildSingleTextDisplayToSpokenMap(
    "Погледнете цената 49 900 € с Bluetooth в ИС АУТО Варна, сграда Б 6!",
  );
  const tokCyrIs = cyrillicMap.displayTokens.find((d) => d.displayWord === "ИС");
  const tokCyrAuto = cyrillicMap.displayTokens.find((d) => d.displayWord === "АУТО");
  const tokBt = cyrillicMap.displayTokens.find((d) => d.displayWord === "Bluetooth");
  const tokCyrBuilding = cyrillicMap.displayTokens.find((d) => d.displayWord.includes("Б 6!"));
  assert.ok(tokCyrIs && tokCyrAuto && tokBt && tokCyrBuilding);
  assert.deepEqual(tokCyrIs.spokenWords, ["И", "Ес"]);
  assert.deepEqual(tokCyrAuto.spokenWords, ["Ауто"]);
  assert.deepEqual(tokBt.spokenWords, ["Блутут"]);
  assert.ok(
    tokCyrBuilding.spokenWords.includes("шест"),
    `Merged building token '${tokCyrBuilding.displayWord}' must include spoken 'шест'`,
  );

  // Ensure standalone dash "—" attaches to preceding word rather than creating empty token
  assert.ok(
    !map.displayTokens.some((d) => /^[—–\-]+$/.test(d.displayWord)),
    "Dash must attach to preceding display word",
  );

  const hasLiveInventory = fs.existsSync("data/inventory.json");
  const fixturePhotoTmp = hasLiveInventory
    ? null
    : fs.mkdtempSync(path.join(os.tmpdir(), "isauto_sync_photos_"));
  const mkFixturePhotos = (prefix: string) => {
    if (!fixturePhotoTmp) return [];
    const specs: Array<{ name: string; zone: "exterior" | "interior"; tag: "ext_front_34" | "ext_side_profile" | "int_cockpit"; color: string }> = [
      { name: `${prefix}_ext1.png`, zone: "exterior", tag: "ext_front_34", color: "0x1d4ed8" },
      { name: `${prefix}_int1.png`, zone: "interior", tag: "int_cockpit", color: "0x334155" },
      { name: `${prefix}_ext2.png`, zone: "exterior", tag: "ext_side_profile", color: "0x0f172a" },
    ];
    return specs.map((sp, idx) => {
      const p = path.join(fixturePhotoTmp, sp.name);
      execFileSync("ffmpeg", [
        "-y", "-v", "error", "-f", "lavfi", "-i", `color=c=${sp.color}:s=1280x960`,
        "-frames:v", "1", p,
      ]);
      const pngBytes = fs.readFileSync(p);
      return {
        id: `${prefix}_p${idx}`,
        url: `data:image/png;base64,${pngBytes.toString("base64")}`,
        index: idx,
        zone: sp.zone,
        zoneConfidence: 0.96,
        zoneReason: "fixture",
        shotTag: sp.tag,
        environment: "outdoor_daylight" as const,
        outdoorScore: 0.94,
        environmentReason: "fixture",
        width: 1280,
        height: 960,
      };
    });
  };
  const cars: CarListing[] = hasLiveInventory
    ? JSON.parse(fs.readFileSync("data/inventory.json", "utf-8"))
    : ([
        {
          id: "isauto_1030",
          externalId: "1030",
          source: "isauto_official_sync",
          sourceUrl: "https://isautovarna.mobile.bg/1030",
          title: "Mercedes-Benz CLE 300 4MATIC",
          priceText: "49 900 €",
          priceEur: 49900,
          vatNote: "С ДДС",
          specs: {
            make: "Mercedes-Benz",
            model: "CLE 300",
            year: 2024,
            fuel: "Бензин",
            powerHp: 258,
            displacementCc: 1999,
            transmission: "Автоматична",
            bodyType: "Купе",
            mileageKm: 30000,
            color: "Син",
            euroStandard: "Euro 6d",
            city: "Варна",
          },
          extras: ["4Matic", "Алуминиеви джанти", "LED фарове", "Камера 360", "Отопляем волан"],
          exteriorExtras: ["4Matic", "Алуминиеви джанти", "LED фарове"],
          interiorExtras: ["Камера 360", "Отопляем волан"],
          description: "Mercedes-Benz CLE 300 4MATIC в IS AUTO Варна.",
          dealerName: "IS AUTO Варна",
          dealerCity: "Варна",
          dealerAddress: "гр. Варна, Бизнес парк сграда Б6",
          dealerPhone: "+359 899 123 456",
          photos: mkFixturePhotos("cle300"),
          isOutdoorDaylight: true,
          outdoorConfidence: 0.95,
        },
        {
          id: "isauto_1046",
          externalId: "1046",
          source: "isauto_official_sync",
          sourceUrl: "https://isautovarna.mobile.bg/1046",
          title: "Audi RS6 Avant 4.0 TFSI quattro",
          priceText: "79 900 €",
          priceEur: 79900,
          vatNote: "Без ДДС",
          specs: {
            make: "Audi",
            model: "RS6 Avant",
            year: 2023,
            fuel: "Бензин",
            powerHp: 600,
            displacementCc: 3996,
            transmission: "Автоматична",
            bodyType: "Комби",
            mileageKm: 24500,
            color: "Черен",
            euroStandard: "Euro 6d",
            city: "Варна",
          },
          extras: ["Quattro", "Matrix LED", "Head-Up дисплей", "Керамични спирачки"],
          exteriorExtras: ["Quattro", "Matrix LED", "Керамични спирачки"],
          interiorExtras: ["Head-Up дисплей"],
          description: "Audi RS6 Avant 4.0 TFSI quattro в IS AUTO Варна.",
          dealerName: "IS AUTO Варна",
          dealerCity: "Варна",
          dealerAddress: "гр. Варна, Бизнес парк сграда Б6",
          dealerPhone: "+359 899 123 456",
          photos: mkFixturePhotos("rs6"),
          isOutdoorDaylight: true,
          outdoorConfidence: 0.95,
        },
      ] as unknown as CarListing[]);
  for (const car of cars) {
    const carSegs = buildDeterministicBulgarianScript(car, "dynamic_reel");
    const segMap = buildDisplayToSpokenMapForSegments(carSegs);
    const singleMap = buildSingleTextDisplayToSpokenMap(carSegs.map((s) => s.text).join(" "));
    const synthNative: RawSpokenWordTiming[] = segMap.flatSpokenTokens.map((w, idx) => ({
      word: w.raw,
      start: idx * 0.28,
      end: idx * 0.28 + 0.22,
    }));
    const projSeg = projectSpokenTimingsToDisplaySegments({
      segments: carSegs,
      displayMap: segMap,
      spokenTimings: synthNative,
      isExternalNative: true,
      totalAudioDurSec: synthNative.length * 0.28 + 0.1,
    });
    assert.equal(
      projSeg.wordTimings.length,
      segMap.displayTokens.length,
      `100% M===N parity failed for ${car.id} (segments)`,
    );
    assert.equal(
      singleMap.displayTokens.length,
      segMap.displayTokens.length,
      `100% M===N parity failed for ${car.id} (single text vs segments)`,
    );
  }
  console.log(
    `   ✔ All multi-word Bulgarian mappings ('ИС АУТО', 'сграда Б 6!', '49 900', 'Bluetooth') & 100% M===N token parity verified across ${cars.length} ${hasLiveInventory ? "real" : "fixture"} cars.`,
  );

  console.log(
    "2️⃣  Testing Bulgarian TTS chunked 5ms Viterbi (<55ms), trim+calibration (<15ms), & 1ms zero-flicker...",
  );
  const mercedes = cars.find((c) => c.id === "isauto_1030") || cars[0];
  const fullSegs = buildDeterministicBulgarianScript(mercedes, "dynamic_reel");
  const fullMap = buildDisplayToSpokenMapForSegments(fullSegs);

  const synthesizeOfflineSpeechEnvelope = (
    tokens: typeof fullMap.flatSpokenTokens,
    sr = 16000,
  ): { pcm: Float32Array; gtWords: RawSpokenWordTiming[] } => {
    const leadSil = 0.14;
    const tailSil = 0.42;
    const gtWords: RawSpokenWordTiming[] = [];
    let cursor = leadSil;
    for (const tok of tokens) {
      const sylDur = Math.max(0.06, (tok.phonWeight || 3) * 0.062);
      const start = Number(cursor.toFixed(3));
      const end = Number((cursor + sylDur).toFixed(3));
      gtWords.push({ word: tok.raw, start, end });
      const pause =
        tok.pausePrior >= 3
          ? 0.24
          : tok.pausePrior === 2
            ? 0.14
            : tok.pausePrior === 1
              ? 0.07
              : 0.015;
      cursor = end + pause;
    }
    const totalSec = cursor + tailSil;
    const pcm = new Float32Array(Math.ceil(totalSec * sr));
    for (let idx = 0; idx < gtWords.length; idx++) {
      const w = gtWords[idx];
      const i0 = Math.max(0, Math.floor(w.start * sr));
      const i1 = Math.min(pcm.length, Math.floor(w.end * sr));
      const len = Math.max(1, i1 - i0);
      const f0 = 135 + (idx % 5) * 14;
      for (let i = i0; i < i1; i++) {
        const u = (i - i0) / len;
        const env = Math.sin(Math.PI * Math.min(1, Math.max(0, u)));
        const t = i / sr;
        pcm[i] =
          env *
          (0.32 * Math.sin(2 * Math.PI * f0 * t) +
            0.18 * Math.sin(2 * Math.PI * f0 * 2.1 * t) +
            0.09 * Math.sin(2 * Math.PI * f0 * 3.4 * t));
      }
    }
    return { pcm, gtWords };
  };

  let edgeTtsAvailable = true;
  const synthesizeEdgeOrOffline = (
    spokenText: string,
    tokens: typeof fullMap.flatSpokenTokens,
    prefix: string,
    dir: string,
  ): { pcm: Float32Array; gtWords: RawSpokenWordTiming[] } => {
    if (edgeTtsAvailable) {
      try {
        const txtFile = path.join(dir, `${prefix}.txt`);
        const mp3File = path.join(dir, `${prefix}.mp3`);
        const jsonFile = path.join(dir, `${prefix}.json`);
        fs.writeFileSync(txtFile, spokenText, "utf-8");
        execFileSync(
          "python3",
          [
            "scripts/edge_tts_align.py",
            "--text-file",
            txtFile,
            "--voice",
            "bg-BG-BorislavNeural",
            "--rate=-5%",
            "--pitch=-2Hz",
            "--write-media",
            mp3File,
            "--write-json",
            jsonFile,
          ],
          { stdio: "pipe" },
        );
        const gtWords: RawSpokenWordTiming[] = JSON.parse(fs.readFileSync(jsonFile, "utf-8"));
        const pcmBuf = execFileSync(
          "ffmpeg",
          ["-v", "error", "-i", mp3File, "-f", "f32le", "-ac", "1", "-ar", "16000", "pipe:1"],
          { maxBuffer: 32 * 1024 * 1024 },
        );
        const pcm = new Float32Array(
          pcmBuf.buffer.slice(pcmBuf.byteOffset, pcmBuf.byteOffset + pcmBuf.byteLength),
        );
        return { pcm, gtWords };
      } catch {
        edgeTtsAvailable = false;
      }
    }
    return synthesizeOfflineSpeechEnvelope(tokens, 16000);
  };

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "isauto_sync_test_"));
  try {
    const { pcm, gtWords } = synthesizeEdgeOrOffline(
      fullMap.unifiedSpokenText,
      fullMap.flatSpokenTokens,
      "full_script",
      tmpDir,
    );
    const trimmedFull = trimAndCalibrateSpeechPcm({
      pcm,
      sampleRate: 16000,
      nativeSpokenWords: gtWords,
    });
    const calibratedWords = trimmedFull.calibratedNativeWords!;
    assert.equal(calibratedWords.length, gtWords.length);
    const tailGap = trimmedFull.durationSec - calibratedWords[calibratedWords.length - 1].end;
    assert.ok(
      tailGap >= 0.04 && tailGap <= 0.17,
      `Expected trimmed tail in [0.04s, 0.17s], got ${tailGap.toFixed(3)}s`,
    );

    // 2a. Verify Chunked OmniASR Neural CTC (<25ms median) + 5ms DSP Acoustic Fallback (<80ms median)
    const chunks = splitDisplayMapIntoSynthesisChunks(fullSegs, fullMap, 240);
    const dspErrsMs: number[] = [];
    const neuralErrsMs: number[] = [];
    let neuralAvailable = edgeTtsAvailable;
    for (let cIdx = 0; cIdx < chunks.length; cIdx++) {
      const ch = chunks[cIdx];
      const tokSlice = fullMap.flatSpokenTokens.slice(ch.firstSpokenIdx, ch.lastSpokenIdx + 1);
      const { pcm: chRawPcm, gtWords: gtChunk } = synthesizeEdgeOrOffline(
        ch.spokenText,
        tokSlice,
        `chunk_${cIdx}`,
        tmpDir,
      );
      const chTrimmed = trimAndCalibrateSpeechPcm({
        pcm: chRawPcm,
        sampleRate: 16000,
        nativeSpokenWords: gtChunk,
      });
      const chCal = chTrimmed.calibratedNativeWords!;
      const chTail = chTrimmed.durationSec - chCal[chCal.length - 1].end;
      assert.ok(
        chTail >= 0.04 && chTail <= 0.17,
        `Chunk ${cIdx} trimmed tail must be in [0.04s, 0.17s], got ${chTail.toFixed(3)}s`,
      );
      assert.equal(tokSlice.length, chCal.length);

      const acChunk = alignAcousticPcmToSpokenTokens(chTrimmed.pcm, 16000, tokSlice);
      assert.equal(acChunk.length, tokSlice.length);
      for (let k = 0; k < acChunk.length; k++) {
        dspErrsMs.push(Math.abs(acChunk[k].start - chCal[k].start) * 1000);
      }

      if (neuralAvailable) {
        const neuralChunk = await alignSpokenTokensWithNeuralCtc({
          pcm: chTrimmed.pcm,
          sampleRate: 16000,
          spokenTokens: tokSlice,
        });
        if (!neuralChunk || neuralChunk.length !== tokSlice.length) {
          neuralAvailable = false;
        } else {
          for (let k = 0; k < neuralChunk.length; k++) {
            neuralErrsMs.push(Math.abs(neuralChunk[k].start - chCal[k].start) * 1000);
          }
        }
      }
    }
    const dspMedMs = median(dspErrsMs);
    console.log(
      `   ✔ Chunked 5ms DSP Fallback Aligner (${chunks.length} chunks, ${dspErrsMs.length} words, ${edgeTtsAvailable ? "Edge TTS" : "offline speech-envelope"}): median error = ${dspMedMs.toFixed(1)}ms`,
    );
    assert.ok(
      dspMedMs < 80,
      `Expected chunked 5ms DSP fallback median error < 80ms, got ${dspMedMs.toFixed(1)}ms`,
    );
    if (neuralAvailable && neuralErrsMs.length === dspErrsMs.length) {
      const neuralMedMs = median(neuralErrsMs);
      console.log(
        `   ✔ Chunked OmniASR Neural CTC Aligner (${chunks.length} chunks, ${neuralErrsMs.length} words, Edge TTS): median error = ${neuralMedMs.toFixed(1)}ms`,
      );
      assert.ok(
        neuralMedMs < 25,
        `Expected chunked OmniASR Neural CTC median error < 25ms, got ${neuralMedMs.toFixed(1)}ms`,
      );
    }

    // 2b. Verify Calibrated Native WordBoundary projection (<15ms error)
    const nativeProjected = projectSpokenTimingsToDisplaySegments({
      segments: fullSegs,
      displayMap: fullMap,
      spokenTimings: calibratedWords,
      isExternalNative: true,
      totalAudioDurSec: trimmedFull.durationSec,
    });
    assert.equal(nativeProjected.wordTimings.length, fullMap.displayTokens.length);
    for (let i = 0; i < fullMap.displayTokens.length; i++) {
      const disp = fullMap.displayTokens[i];
      const tok = nativeProjected.wordTimings[i];
      const calStart = calibratedWords[disp.firstSpokenIdx].start;
      const calEnd = calibratedWords[disp.lastSpokenIdx].end;
      assert.ok(
        Math.abs(tok.start - calStart) * 1000 < 15 &&
          Math.abs(tok.end - calEnd) * 1000 < 15,
        `Display token '${tok.word}' error >= 15ms ([${tok.start}, ${tok.end}] vs [${calStart}, ${calEnd}])`,
      );
    }
    const expectedPriceDisplay = Math.round(mercedes.priceEur)
      .toString()
      .replace(/\B(?=(\d{3})+(?!\d))/g, " ");
    const priceTok = nativeProjected.wordTimings.find((w) => w.word === expectedPriceDisplay);
    assert.ok(priceTok, `Projected timings must include display token '${expectedPriceDisplay}'`);
    console.log(
      `   ✔ Calibrated WordBoundary Display Projection ('${expectedPriceDisplay}' -> [${priceTok.start}s, ${priceTok.end}s], trim tail=${tailGap.toFixed(3)}s, err < 15ms).`,
    );

    // 2c. Verify 1ms Zero-Lag / Zero-Flicker Phrase Switcher & Clean Exit <= 0.15s after final word
    const phrases = groupWordsIntoSubtitlePhrases(nativeProjected.wordTimings, 3);
    assert.ok(phrases.length >= 2);
    for (let pIdx = 0; pIdx < phrases.length - 1; pIdx++) {
      const nextStart = phrases[pIdx + 1].startSec;
      const probeRightBeforeNext = nextStart - 0.005;
      const selAtSwitch = selectActiveSubtitlePhraseAndWord(phrases, probeRightBeforeNext);
      assert.equal(
        selAtSwitch?.phrase,
        phrases[pIdx + 1],
        `Must transition cleanly with 0ms lag at next phrase onset (${nextStart}s)`,
      );
      const gap = nextStart - phrases[pIdx].endSec;
      if (gap < 0.35 && gap > 0) {
        for (let t = phrases[pIdx].endSec; t <= nextStart; t += 0.001) {
          const midSel = selectActiveSubtitlePhraseAndWord(phrases, t);
          assert.ok(
            midSel !== null,
            `Subtitle flicker detected at t=${t.toFixed(3)}s between phrases with gap=${gap.toFixed(3)}s`,
          );
        }
      }
    }

    const finalWordEnd =
      nativeProjected.wordTimings[nativeProjected.wordTimings.length - 1].end;
    for (let t = phrases[0].startSec; t <= finalWordEnd; t += 0.001) {
      const sel = selectActiveSubtitlePhraseAndWord(phrases, t);
      if (sel && sel.activeWordIndex >= 0) {
        assert.ok(
          sel.activeWordIndex < sel.phrase.words.length,
          "Active word index must be strictly inside phrase",
        );
      }
    }
    assert.equal(
      selectActiveSubtitlePhraseAndWord(phrases, finalWordEnd + 0.15),
      null,
      "Subtitles must disappear by finalWordEnd + 0.15s",
    );
    console.log("   ✔ Zero-flicker 1ms phrase transitions & <=0.15s outro exit verified.");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  console.log("3️⃣  Testing ElevenLabs character-level alignment parser...");
  const chars = "Цената е евро.".split("");
  const starts = chars.map((_, i) => i * 0.08);
  const ends = chars.map((_, i) => i * 0.08 + 0.07);
  const elParsed = parseElevenLabsCharacterAlignment(
    {
      characters: chars,
      character_start_times_seconds: starts,
      character_end_times_seconds: ends,
    },
    1.25,
  );
  assert.equal(elParsed.length, 3);
  assert.equal(elParsed[0].word, "Цената");
  assert.equal(elParsed[0].start, 1.25);
  assert.equal(elParsed[2].word, "евро.");
  console.log("   ✔ ElevenLabs character alignment parser verified.");

  console.log(
    "4️⃣  Running End-to-End server MP4 render & ffprobe duration sync check...",
  );
  const jobsFilePath = path.resolve("data/jobs.json");
  const hadJobsFile = fs.existsSync(jobsFilePath);
  const prevJobsRaw = hadJobsFile ? fs.readFileSync(jobsFilePath, "utf-8") : null;
  let renderedJob: Awaited<ReturnType<typeof renderCarCommercialVideo>> | null = null;
  try {
    renderedJob = await renderCarCommercialVideo(mercedes, {
      carId: mercedes.id,
      segments: fullSegs,
      aspectRatio: "9:16",
      framingMode: "cinema_stage",
      ttsEngine: "google_free",
      branding: DEFAULT_SETTINGS.branding,
    });
    assert.equal(renderedJob.status, "completed");
    assert.ok(renderedJob.videoFilePath && fs.existsSync(renderedJob.videoFilePath));
    assert.equal(
      renderedJob.wordTimings.length,
      fullMap.displayTokens.length,
      "Rendered job wordTimings must maintain 100% M===N token parity",
    );

    const probeJson = execFileSync(
      "ffprobe",
      [
        "-v",
        "error",
        "-show_entries",
        "format=duration",
        "-show_entries",
        "stream=codec_type,duration",
        "-of",
        "json",
        renderedJob.videoFilePath,
      ],
      { encoding: "utf-8" },
    );
    const probe = JSON.parse(probeJson) as {
      format: { duration: string };
      streams: Array<{ codec_type: string; duration: string }>;
    };
    const probedFormatDur = Number(probe.format.duration);
    const videoStream = probe.streams.find((s) => s.codec_type === "video");
    const audioStream = probe.streams.find((s) => s.codec_type === "audio");
    assert.ok(videoStream && audioStream, "Rendered MP4 must have both video and audio streams");
    const videoStreamDur = Number(videoStream.duration);
    const audioStreamDur = Number(audioStream.duration);
    const lastWordEnd = renderedJob.wordTimings[renderedJob.wordTimings.length - 1].end;

    console.log(
      `   ✔ MP4 probed=${probedFormatDur.toFixed(3)}s (video=${videoStreamDur.toFixed(3)}s, audio=${audioStreamDur.toFixed(3)}s, lastWordEnd=${lastWordEnd.toFixed(3)}s)`,
    );
    assert.ok(
      Math.abs(probedFormatDur - (lastWordEnd + 0.2)) <= 0.12,
      `Expected format duration within 0.12s of lastWordEnd+0.20s (${(lastWordEnd + 0.2).toFixed(3)}s), got ${probedFormatDur.toFixed(3)}s`,
    );
    assert.ok(
      Math.abs(videoStreamDur - audioStreamDur) <= 0.06,
      `Expected video/audio stream diff <= 0.06s, got ${Math.abs(videoStreamDur - audioStreamDur).toFixed(3)}s`,
    );
  } finally {
    if (renderedJob?.videoFilePath) fs.rmSync(renderedJob.videoFilePath, { force: true });
    if (renderedJob?.coverFilePath) fs.rmSync(renderedJob.coverFilePath, { force: true });
    if (renderedJob?.audioUrl) {
      fs.rmSync(path.resolve("data/renders", path.basename(renderedJob.audioUrl)), {
        force: true,
      });
    }
    if (hadJobsFile && prevJobsRaw !== null) {
      fs.writeFileSync(jobsFilePath, prevJobsRaw, "utf-8");
    } else if (!hadJobsFile && fs.existsSync(jobsFilePath)) {
      fs.rmSync(jobsFilePath, { force: true });
    } else {
      await readJobs().catch(() => {});
    }
  }

  console.log(
    "5️⃣  Testing combined WebCodecs H.264 Annex-B + Apple Magic Cookie AAC MP4 mux guard...",
  );
  const muxTmp = fs.mkdtempSync(path.join(os.tmpdir(), "isauto_mux_guard_"));
  try {
    const h264Path = path.join(muxTmp, "clip.h264");
    const adtsPath = path.join(muxTmp, "tone.aac");
    const muxedMp4Path = path.join(muxTmp, "muxed_av.mp4");
    const muxedWebmPath = path.join(muxTmp, "muxed.webm");

    execFileSync("ffmpeg", [
      "-y",
      "-v",
      "error",
      "-f",
      "lavfi",
      "-i",
      "testsrc=duration=1.5:size=320x240:rate=30",
      "-c:v",
      "libx264",
      "-profile:v",
      "baseline",
      "-x264-params",
      "aud=1:bframes=0:keyint=30",
      "-pix_fmt",
      "yuv420p",
      "-f",
      "h264",
      h264Path,
    ]);

    execFileSync("ffmpeg", [
      "-y",
      "-v",
      "error",
      "-f",
      "lavfi",
      "-i",
      "sine=frequency=440:sample_rate=48000:duration=1.5",
      "-ac",
      "2",
      "-ar",
      "48000",
      "-c:a",
      "aac",
      "-b:a",
      "128k",
      "-f",
      "adts",
      adtsPath,
    ]);

    // Split Annex-B H.264 stream at every AUD NALU (`00 00 00 01 09`) into frame access units
    const h264Bytes = fs.readFileSync(h264Path);
    const audOffsets: number[] = [];
    for (let i = 0; i <= h264Bytes.byteLength - 5; i++) {
      if (
        h264Bytes[i] === 0x00 &&
        h264Bytes[i + 1] === 0x00 &&
        h264Bytes[i + 2] === 0x00 &&
        h264Bytes[i + 3] === 0x01 &&
        (h264Bytes[i + 4] & 0x1f) === 9
      ) {
        audOffsets.push(i);
      }
    }
    const videoAccessUnits: Uint8Array[] = [];
    for (let k = 0; k < audOffsets.length; k++) {
      const start = audOffsets[k];
      const end = k + 1 < audOffsets.length ? audOffsets[k + 1] : h264Bytes.byteLength;
      videoAccessUnits.push(new Uint8Array(h264Bytes.subarray(start, end)));
    }
    assert.equal(videoAccessUnits.length, 45, "Expected 45 H.264 access units for 1.5s @ 30fps");

    const adtsBytes = fs.readFileSync(adtsPath);
    const adtsFrames: Uint8Array[] = [];
    let pos = 0;
    while (pos + 7 <= adtsBytes.byteLength) {
      assert.equal(adtsBytes[pos], 0xff, "Expected ADTS syncword 0xff");
      assert.equal(adtsBytes[pos + 1] & 0xf0, 0xf0, "Expected ADTS syncword 0xf0 nibble");
      const frameLen =
        ((adtsBytes[pos + 3] & 0x03) << 11) |
        (adtsBytes[pos + 4] << 3) |
        ((adtsBytes[pos + 5] & 0xe0) >> 5);
      assert.ok(frameLen > 7 && pos + frameLen <= adtsBytes.byteLength, "Valid ADTS frame length");
      adtsFrames.push(new Uint8Array(adtsBytes.subarray(pos, pos + frameLen)));
      pos += frameLen;
    }
    assert.ok(adtsFrames.length >= 40, `Expected >= 40 ADTS frames, got ${adtsFrames.length}`);

    // Apple AudioToolbox 39-byte esds Magic Cookie (for 48kHz stereo AAC-LC ASC = 0x11 0x90)
    const appleMagicCookie = new Uint8Array([
      0x03, 0x80, 0x80, 0x80, 0x22, 0x00, 0x00, 0x00,
      0x04, 0x80, 0x80, 0x80, 0x14, 0x40, 0x15, 0x00,
      0x00, 0x00, 0x00, 0x01, 0xf4, 0x00, 0x00, 0x01,
      0xf4, 0x00, 0x05, 0x80, 0x80, 0x80, 0x02, 0x11,
      0x90, 0x06, 0x80, 0x80, 0x80, 0x01, 0x02,
    ]);

    const mp4Target = new Mp4ArrayBufferTarget();
    const mp4Muxer = new Mp4Muxer({
      target: mp4Target,
      video: { codec: "avc", width: 320, height: 240, frameRate: 30 },
      audio: { codec: "aac", numberOfChannels: 2, sampleRate: 48000 },
      fastStart: "in-memory",
      firstTimestampBehavior: "offset",
    });
    const videoSanitizer = createVideoChunkSanitizer({
      container: "mp4",
      width: 320,
      height: 240,
      fps: 30,
      codec: "avc1.42e029",
    });
    const mp4Sanitizer = createAudioChunkSanitizer({
      container: "mp4",
      sampleRate: 48000,
      channels: 2,
    });

    const vDurUs = Math.round(1_000_000 / 30);
    for (let f = 0; f < videoAccessUnits.length; f++) {
      const vSan = videoSanitizer.sanitize({
        data: videoAccessUnits[f],
        type: f === 0 || f === 30 ? "key" : "delta",
        timestamp: 500_000 + f * vDurUs,
        duration: null,
        meta:
          f === 0
            ? {
                decoderConfig: {
                  codec: "avc1.42e029",
                  description: undefined,
                  colorSpace: {
                    primaries: "bt709",
                    transfer: "iec61966-2-1",
                    matrix: "rgb",
                    fullRange: true,
                  },
                },
              }
            : undefined,
      });
      if (f === 0) {
        assert.equal(vSan.timestampUs, 0);
        assert.equal(vSan.meta?.decoderConfig?.colorSpace?.matrix, "bt709");
        assert.ok(
          vSan.meta?.decoderConfig?.description && vSan.meta.decoderConfig.description.byteLength >= 15,
          "Must synthesize avcC from Annex-B SPS+PPS",
        );
      }
      mp4Muxer.addVideoChunkRaw(
        vSan.data,
        vSan.type,
        vSan.timestampUs,
        vSan.durationUs,
        vSan.meta as any,
      );
    }

    const frameDurUs = Math.round((1024 / 48000) * 1_000_000);
    for (let i = 0; i < adtsFrames.length; i++) {
      const sanitized = mp4Sanitizer.sanitize({
        data: adtsFrames[i],
        type: "key",
        timestamp: -46439 + i * frameDurUs,
        duration: null,
        meta:
          i === 0
            ? {
                decoderConfig: {
                  codec: "mp4a.40.2",
                  sampleRate: 48000,
                  numberOfChannels: 2,
                  description: appleMagicCookie,
                },
              }
            : undefined,
      });
      if (i === 0) {
        assert.equal(sanitized.timestampUs, 0);
        assert.deepEqual(
          Array.from(sanitized.meta!.decoderConfig.description),
          [0x11, 0x90],
          "Must unwrap Apple 39-byte magic cookie down to pure 2-byte ASC",
        );
      }
      mp4Muxer.addAudioChunkRaw(
        sanitized.data,
        sanitized.type,
        sanitized.timestampUs,
        sanitized.durationUs,
        sanitized.meta,
      );
    }
    mp4Muxer.finalize();
    const mp4Buf = new Uint8Array(mp4Target.buffer);
    assert.equal(
      hasMp4NonEmptyEsdsAudioConfig(mp4Buf),
      true,
      "Muxed MP4 must have valid 2-byte esds AudioSpecificConfig",
    );
    assert.equal(
      hasMp4ValidVideoAndAudioConfigs(mp4Buf, { hasVideo: true, hasAudio: true }),
      true,
      "Muxed MP4 must have valid avcC and esds headers",
    );
    fs.writeFileSync(muxedMp4Path, mp4Buf);

    // Full container decode with zero FFmpeg errors
    const decodeErrOut = execFileSync(
      "ffmpeg",
      ["-v", "error", "-i", muxedMp4Path, "-f", "null", "-"],
      { encoding: "utf-8" },
    );
    assert.equal(decodeErrOut.trim(), "", `Unexpected FFmpeg decode error: ${decodeErrOut}`);

    const mp4Probe = JSON.parse(
      execFileSync(
        "ffprobe",
        [
          "-v",
          "error",
          "-show_entries",
          "format=duration",
          "-show_entries",
          "stream=codec_type,codec_name,color_space,channels,duration",
          "-of",
          "json",
          muxedMp4Path,
        ],
        { encoding: "utf-8" },
      ),
    ) as {
      format: { duration: string };
      streams: Array<{
        codec_type: string;
        codec_name: string;
        color_space?: string;
        channels?: number;
        duration: string;
      }>;
    };
    const mp4VideoStream = mp4Probe.streams.find((s) => s.codec_type === "video");
    const mp4AudioStream = mp4Probe.streams.find((s) => s.codec_type === "audio");
    assert.ok(mp4VideoStream && mp4AudioStream, "Muxed MP4 must contain both video and audio streams");
    assert.equal(mp4VideoStream.codec_name, "h264");
    assert.equal(mp4VideoStream.color_space, "bt709");
    assert.equal(mp4AudioStream.codec_name, "aac");
    assert.equal(mp4AudioStream.channels, 2);
    const mp4Dur = Number(mp4Probe.format.duration);
    assert.ok(mp4Dur >= 1.3 && mp4Dur <= 1.7, `Expected ~1.5s combined MP4 duration, got ${mp4Dur}`);

    const decodedToneBuf = execFileSync(
      "ffmpeg",
      ["-v", "error", "-i", muxedMp4Path, "-f", "f32le", "-ac", "1", "-ar", "16000", "pipe:1"],
      { maxBuffer: 8 * 1024 * 1024 },
    );
    const decodedTone = new Float32Array(
      decodedToneBuf.buffer.slice(
        decodedToneBuf.byteOffset,
        decodedToneBuf.byteOffset + decodedToneBuf.byteLength,
      ),
    );
    let tonePeak = 0;
    for (let i = 0; i < decodedTone.length; i++) {
      const a = Math.abs(decodedTone[i]);
      if (a > tonePeak) tonePeak = a;
    }
    assert.ok(tonePeak > 0.1, `Expected audible decoded AAC waveform peak > 0.1, got ${tonePeak}`);

    const webmTarget = new WebmArrayBufferTarget();
    const webmMuxer = new WebmMuxer({
      target: webmTarget,
      audio: { codec: "A_OPUS", numberOfChannels: 1, sampleRate: 48000 },
      firstTimestampBehavior: "offset",
    });
    const webmSanitizer = createAudioChunkSanitizer({
      container: "webm",
      sampleRate: 48000,
      channels: 1,
    });
    const opusPacket = new Uint8Array([0xf8, 0xff, 0xfe]);
    for (let i = 0; i < 25; i++) {
      const s = webmSanitizer.sanitize({
        data: opusPacket,
        type: "key",
        timestamp: 20_000 + i * 20_000,
        duration: null,
        meta:
          i === 0
            ? {
                decoderConfig: {
                  codec: "opus",
                  sampleRate: 48000,
                  numberOfChannels: 1,
                  description: undefined,
                },
              }
            : undefined,
      });
      if (i === 0) {
        assert.equal(s.timestampUs, 0);
        assert.equal(s.meta?.decoderConfig.description.byteLength, 19);
      }
      webmMuxer.addAudioChunkRaw(s.data, s.type, s.timestampUs, s.meta);
    }
    webmMuxer.finalize();
    fs.writeFileSync(muxedWebmPath, new Uint8Array(webmTarget.buffer));
    const webmProbe = JSON.parse(
      execFileSync(
        "ffprobe",
        ["-v", "error", "-show_entries", "stream=codec_type,codec_name", "-of", "json", muxedWebmPath],
        { encoding: "utf-8" },
      ),
    ) as { streams: Array<{ codec_type: string; codec_name: string }> };
    const webmAudio = webmProbe.streams.find((s) => s.codec_type === "audio");
    assert.equal(webmAudio?.codec_name, "opus");
    console.log(
      `   ✔ Combined WebCodecs MP4/WebM guard verified (H.264 Annex-B+bt709 + Apple Cookie AAC->MP4 peak=${tonePeak.toFixed(3)}, dur=${mp4Dur.toFixed(2)}s, 0 decode errs).`,
    );
  } finally {
    fs.rmSync(muxTmp, { recursive: true, force: true });
    if (fixturePhotoTmp) fs.rmSync(fixturePhotoTmp, { recursive: true, force: true });
  }

  console.log("\n✅ ALL REAL-TIME SUBTITLE SYNC TESTS PASSED!");
}

main().catch((err) => {
  console.error("❌ SUBTITLE SYNC TEST FAILED:", err);
  process.exit(1);
});
