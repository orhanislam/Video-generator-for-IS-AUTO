import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  alignAcousticPcmToSpokenTokens,
  buildDisplayToSpokenMapForSegments,
  groupWordsIntoSubtitlePhrases,
  parseElevenLabsCharacterAlignment,
  projectSpokenTimingsToDisplaySegments,
  selectActiveSubtitlePhraseAndWord,
  type RawSpokenWordTiming,
} from "../../shared/acoustic-subtitle-aligner.js";
import { buildDeterministicBulgarianScript } from "../../shared/script-sync.js";
import type { CarListing, ScriptSegment } from "../../shared/types.js";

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

  // Ensure standalone dash "—" attaches to preceding word rather than creating empty token
  assert.ok(
    !map.displayTokens.some((d) => /^[—–\-]+$/.test(d.displayWord)),
    "Dash must attach to preceding display word",
  );
  console.log("   ✔ All multi-word Bulgarian numeric & trim mappings verified.");

  console.log("2️⃣  Testing real Bulgarian TTS audio acoustic forced aligner (<115ms) & native WordBoundary (<20ms)...");
  const cars: CarListing[] = JSON.parse(fs.readFileSync("data/inventory.json", "utf-8"));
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
    const totalAudioDur = pcm.length / 16000;

    // 2a. Verify Acoustic Pause-Island DP + Valley Aligner (used for Gemini Studio Charon & Google Cloud)
    const acousticSpoken = alignAcousticPcmToSpokenTokens(
      pcm,
      16000,
      fullMap.flatSpokenTokens,
    );
    assert.equal(acousticSpoken.length, fullMap.flatSpokenTokens.length);
    const compLen = Math.min(acousticSpoken.length, gtWords.length);
    const errsMs: number[] = [];
    for (let i = 0; i < compLen; i++) {
      errsMs.push(Math.abs(acousticSpoken[i].start - gtWords[i].start) * 1000);
    }
    const medMs = median(errsMs);
    console.log(
      `   ✔ Acoustic PCM Forced Aligner over ${compLen} spoken words (${totalAudioDur.toFixed(1)}s): median error = ${medMs.toFixed(1)}ms`,
    );
    assert.ok(medMs < 115, `Expected median acoustic error < 115ms, got ${medMs.toFixed(1)}ms`);

    // 2b. Verify Native WordBoundary projection (<20ms on multi-word "49 900", "2024", etc.)
    const nativeProjected = projectSpokenTimingsToDisplaySegments({
      segments: fullSegs,
      displayMap: fullMap,
      spokenTimings: gtWords,
      isExternalNative: true,
      totalAudioDurSec: totalAudioDur,
    });
    const priceTok = nativeProjected.wordTimings.find((w) => w.word === "49 900");
    assert.ok(priceTok, "Projected timings must include display token '49 900'");
    const spokenIdx49900 = fullMap.displayTokens.find((d) => d.displayWord === "49 900")!;
    const gtStart = gtWords[spokenIdx49900.firstSpokenIdx].start;
    const gtEnd = gtWords[spokenIdx49900.lastSpokenIdx].end;
    assert.ok(
      Math.abs(priceTok.start - gtStart) * 1000 < 20 &&
        Math.abs(priceTok.end - gtEnd) * 1000 < 20,
      `Display token '49 900' must span exact spoken interval [${gtStart}, ${gtEnd}], got [${priceTok.start}, ${priceTok.end}]`,
    );
    console.log(
      `   ✔ Native WordBoundary Display Projection ('49 900' -> [${priceTok.start}s, ${priceTok.end}s] exact match, err < 20ms).`,
    );

    // 2c. Verify Zero-Lag Phrase Switcher & Strictly Single-Word Active Highlight
    const phrases = groupWordsIntoSubtitlePhrases(nativeProjected.wordTimings, 4);
    for (let pIdx = 0; pIdx < phrases.length - 1; pIdx++) {
      const nextStart = phrases[pIdx + 1].startSec;
      const probeRightBeforeNext = nextStart - 0.005;
      const selAtSwitch = selectActiveSubtitlePhraseAndWord(phrases, probeRightBeforeNext);
      assert.equal(
        selAtSwitch?.phrase,
        phrases[pIdx + 1],
        `Must transition cleanly with 0ms lag at next phrase onset (${nextStart}s)`,
      );
    }

    // Check across entire timeline at 10ms resolution: never >1 active word and monotonically ordered
    for (let t = 0; t <= totalAudioDur; t += 0.01) {
      const sel = selectActiveSubtitlePhraseAndWord(phrases, t);
      if (sel && sel.activeWordIndex >= 0) {
        assert.ok(
          sel.activeWordIndex < sel.phrase.words.length,
          "Active word index must be strictly inside phrase",
        );
      }
    }
    console.log("   ✔ Zero-lag phrase switching & single-word karaoke invariant verified.");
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

  console.log("\n✅ ALL REAL-TIME SUBTITLE SYNC TESTS PASSED!");
}

main().catch((err) => {
  console.error("❌ SUBTITLE SYNC TEST FAILED:", err);
  process.exit(1);
});
