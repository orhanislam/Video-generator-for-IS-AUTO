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
import { buildDeterministicBulgarianScript } from "../../shared/script-sync.js";
import type { CarListing, ScriptSegment } from "../../shared/types.js";
import { DEFAULT_SETTINGS, readJobs } from "../storage.js";
import { renderCarCommercialVideo } from "../video-renderer.js";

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

  const cars: CarListing[] = JSON.parse(fs.readFileSync("data/inventory.json", "utf-8"));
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
    `   ✔ All multi-word Bulgarian mappings ('ИС АУТО', 'сграда Б 6!', '49 900', 'Bluetooth') & 100% M===N token parity verified across ${cars.length} real cars.`,
  );

  console.log(
    "2️⃣  Testing real Bulgarian TTS chunked 5ms Viterbi (<55ms), trim+calibration (<15ms), & 1ms zero-flicker...",
  );
  const mercedes = cars.find((c) => c.id === "isauto_1030") || cars[0];
  const fullSegs = buildDeterministicBulgarianScript(mercedes, "dynamic_reel");
  const fullMap = buildDisplayToSpokenMapForSegments(fullSegs);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "isauto_sync_test_"));
  const txtFile = path.join(tmpDir, "script.txt");
  const mp3File = path.join(tmpDir, "speech.mp3");
  const jsonFile = path.join(tmpDir, "gt.json");
  try {
    fs.writeFileSync(txtFile, fullMap.unifiedSpokenText, "utf-8");
    execFileSync("python3", [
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
    ]);

    const gtWords: RawSpokenWordTiming[] = JSON.parse(fs.readFileSync(jsonFile, "utf-8"));
    const pcmBuf = execFileSync(
      "ffmpeg",
      ["-v", "error", "-i", mp3File, "-f", "f32le", "-ac", "1", "-ar", "16000", "pipe:1"],
      { maxBuffer: 32 * 1024 * 1024 },
    );
    const pcm = new Float32Array(
      pcmBuf.buffer.slice(pcmBuf.byteOffset, pcmBuf.byteOffset + pcmBuf.byteLength),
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

    // 2a. Verify Chunked 5ms Viterbi Forced Aligner (<55ms median onset error)
    const chunks = splitDisplayMapIntoSynthesisChunks(fullSegs, fullMap, 240);
    const chunkErrsMs: number[] = [];
    for (let cIdx = 0; cIdx < chunks.length; cIdx++) {
      const ch = chunks[cIdx];
      const chTxt = path.join(tmpDir, `chunk_${cIdx}.txt`);
      const chMp3 = path.join(tmpDir, `chunk_${cIdx}.mp3`);
      const chJson = path.join(tmpDir, `chunk_${cIdx}.json`);
      fs.writeFileSync(chTxt, ch.spokenText, "utf-8");
      execFileSync("python3", [
        "scripts/edge_tts_align.py",
        "--text-file",
        chTxt,
        "--voice",
        "bg-BG-BorislavNeural",
        "--rate=-5%",
        "--pitch=-2Hz",
        "--write-media",
        chMp3,
        "--write-json",
        chJson,
      ]);
      const gtChunk: RawSpokenWordTiming[] = JSON.parse(fs.readFileSync(chJson, "utf-8"));
      const chPcmBuf = execFileSync(
        "ffmpeg",
        ["-v", "error", "-i", chMp3, "-f", "f32le", "-ac", "1", "-ar", "16000", "pipe:1"],
        { maxBuffer: 16 * 1024 * 1024 },
      );
      const chRawPcm = new Float32Array(
        chPcmBuf.buffer.slice(chPcmBuf.byteOffset, chPcmBuf.byteOffset + chPcmBuf.byteLength),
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
      const tokSlice = fullMap.flatSpokenTokens.slice(ch.firstSpokenIdx, ch.lastSpokenIdx + 1);
      assert.equal(tokSlice.length, chCal.length);
      const acChunk = alignAcousticPcmToSpokenTokens(chTrimmed.pcm, 16000, tokSlice);
      assert.equal(acChunk.length, tokSlice.length);
      for (let k = 0; k < acChunk.length; k++) {
        chunkErrsMs.push(Math.abs(acChunk[k].start - chCal[k].start) * 1000);
      }
    }
    const chunkedMedMs = median(chunkErrsMs);
    console.log(
      `   ✔ Chunked 5ms Viterbi Aligner (${chunks.length} chunks, ${chunkErrsMs.length} words): median error = ${chunkedMedMs.toFixed(1)}ms`,
    );
    assert.ok(
      chunkedMedMs < 55,
      `Expected chunked 5ms Viterbi median error < 55ms, got ${chunkedMedMs.toFixed(1)}ms`,
    );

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
    const priceTok = nativeProjected.wordTimings.find((w) => w.word === "49 900");
    assert.ok(priceTok, "Projected timings must include display token '49 900'");
    console.log(
      `   ✔ Calibrated WordBoundary Display Projection ('49 900' -> [${priceTok.start}s, ${priceTok.end}s], trim tail=${tailGap.toFixed(3)}s, err < 15ms).`,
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

  console.log("\n✅ ALL REAL-TIME SUBTITLE SYNC TESTS PASSED!");
}

main().catch((err) => {
  console.error("❌ SUBTITLE SYNC TEST FAILED:", err);
  process.exit(1);
});
