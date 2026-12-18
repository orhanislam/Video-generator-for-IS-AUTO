import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type { CarListing } from "../src/shared/types.js";
import {
  buildDeterministicBulgarianScript,
  type ScriptStylePreset,
} from "../src/shared/script-sync.js";
import {
  buildSingleTextDisplayToSpokenMap,
  trimAndCalibrateSpeechPcm,
  type PrebundledTtsClip,
  type RawSpokenWordTiming,
} from "../src/shared/acoustic-subtitle-aligner.js";

const execFileAsync = promisify(execFile);

function normalizeKey(rawText: string): string {
  return String(rawText || "")
    .trim()
    .replace(/\s+/g, " ");
}

/**
 * Synthesizes studio-grade Bulgarian voiceover using `bg-BG-BorislavNeural` (`--rate=-5% --pitch=-2Hz`)
 * + Shure SM7B broadcast EQ + 0ms-calibrated WordBoundary JSON timestamps + dead-tail trimming.
 */
async function synthesizeStudioBorislavPackClip(
  rawText: string,
  cacheDir: string,
): Promise<PrebundledTtsClip> {
  const spoken = buildSingleTextDisplayToSpokenMap(rawText).unifiedSpokenText;
  const hash = crypto
    .createHash("sha1")
    .update(`borislav_pure_bg_v6::${spoken}`)
    .digest("hex")
    .slice(0, 22);
  const cachedMp3 = path.join(cacheDir, `${hash}.mp3`);
  const cachedJson = path.join(cacheDir, `${hash}.json`);

  try {
    const [existingMp3, existingWordsRaw] = await Promise.all([
      fs.readFile(cachedMp3),
      fs.readFile(cachedJson, "utf-8"),
    ]);
    const words = JSON.parse(existingWordsRaw) as RawSpokenWordTiming[];
    if (existingMp3.length > 800 && Array.isArray(words) && words.length > 0) {
      return {
        audio: `data:audio/mpeg;base64,${existingMp3.toString("base64")}`,
        words,
      };
    }
  } catch {
    // Synthesize fresh
  }

  let lastErr: unknown;
  for (let attempt = 0; attempt < 3; attempt++) {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "isauto_borislav_pack_"));
    const txtPath = path.join(tmpDir, "input.txt");
    const rawMp3 = path.join(tmpDir, "raw.mp3");
    const rawJson = path.join(tmpDir, "words.json");
    const rawF32 = path.join(tmpDir, "eq24k.f32");
    const trimF32 = path.join(tmpDir, "trim24k.f32");
    const alignScript = path.resolve(process.cwd(), "scripts", "edge_tts_align.py");

    try {
      await fs.writeFile(txtPath, spoken, "utf-8");
      await execFileAsync(
        "python3",
        [
          alignScript,
          "--text-file",
          txtPath,
          "--voice",
          "bg-BG-BorislavNeural",
          "--rate=-2%",
          "--pitch=-1Hz",
          "--write-media",
          rawMp3,
          "--write-json",
          rawJson,
        ],
        { timeout: 75_000 },
      );

      const sm7bEqOnly =
        "highpass=f=65,equalizer=f=125:t=q:w=1.0:g=2.2,equalizer=f=3200:t=q:w=1.2:g=1.4";

      await execFileAsync(
        "ffmpeg",
        [
          "-y",
          "-nostdin",
          "-protocol_whitelist",
          "file",
          "-i",
          rawMp3,
          "-af",
          sm7bEqOnly,
          "-f",
          "f32le",
          "-ar",
          "24000",
          "-ac",
          "1",
          rawF32,
        ],
        { timeout: 60_000, maxBuffer: 8 * 1024 * 1024 },
      );

      const f32Buf = await fs.readFile(rawF32);
      const pcm = new Float32Array(
        f32Buf.buffer.slice(f32Buf.byteOffset, f32Buf.byteOffset + f32Buf.byteLength),
      );
      const wordsRaw = await fs.readFile(rawJson, "utf-8").catch(() => "[]");
      const rawWords = JSON.parse(wordsRaw) as RawSpokenWordTiming[];

      const trimmed = trimAndCalibrateSpeechPcm({
        pcm,
        sampleRate: 24000,
        nativeSpokenWords: rawWords,
        leadPadSec: 0.025,
        tailPadSec: 0.055,
      });

      // Gentle -1.0 dBTP peak normalization with 0 timeline shift
      let peak = 0.001;
      for (let i = 0; i < trimmed.pcm.length; i++) {
        const a = Math.abs(trimmed.pcm[i]);
        if (a > peak) peak = a;
      }
      const gain = Math.min(2.2, 0.891 / peak);
      const normPcm = new Float32Array(trimmed.pcm.length);
      for (let i = 0; i < trimmed.pcm.length; i++) {
        normPcm[i] = trimmed.pcm[i] * gain;
      }

      await fs.writeFile(
        trimF32,
        Buffer.from(normPcm.buffer, normPcm.byteOffset, normPcm.byteLength),
      );

      await execFileAsync(
        "ffmpeg",
        [
          "-y",
          "-nostdin",
          "-protocol_whitelist",
          "file",
          "-f",
          "f32le",
          "-ar",
          "24000",
          "-ac",
          "1",
          "-i",
          trimF32,
          "-c:a",
          "libmp3lame",
          "-b:a",
          "64k",
          "-write_xing",
          "0",
          cachedMp3,
        ],
        { timeout: 60_000, maxBuffer: 8 * 1024 * 1024 },
      );

      const finalWords = trimmed.calibratedNativeWords || rawWords;
      await fs.writeFile(cachedJson, JSON.stringify(finalWords), "utf-8");
      const mp3Buf = await fs.readFile(cachedMp3);

      return {
        audio: `data:audio/mpeg;base64,${mp3Buf.toString("base64")}`,
        words: finalWords,
      };
    } catch (err) {
      lastErr = err;
      if (attempt < 2) {
        await new Promise((r) => setTimeout(r, 800 * (attempt + 1)));
      }
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error("Failed to synthesize BorislavNeural clip");
}

async function main() {
  const dataDir = path.resolve(process.cwd(), "data");
  const cacheDir = path.join(dataDir, "cache", "tts-packs-borislav-v5");
  const outManifestPath = path.join(dataDir, "cache", "car-tts-packs.json");
  await fs.mkdir(cacheDir, { recursive: true });

  const onlyIdsArg = process.argv.find((a) => a.startsWith("--only-car-ids="));
  const onlyIdsSet = onlyIdsArg
    ? new Set(
        onlyIdsArg
          .slice("--only-car-ids=".length)
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean),
      )
    : null;
  const onlyPrefixArg = process.argv.find((a) => a.startsWith("--only-prefix="));
  const onlyPrefix = onlyPrefixArg ? onlyPrefixArg.slice("--only-prefix=".length).trim() : "";

  const allInventory: CarListing[] = JSON.parse(
    await fs.readFile(path.join(dataDir, "inventory.json"), "utf-8"),
  );
  // Only pre-master studio TTS packs for БЕЗ ШАТРА (outdoor daylight) cars (or explicitly requested IDs/prefix)
  const cars = allInventory.filter((car) => {
    if (onlyIdsSet) return onlyIdsSet.has(car.id);
    if (onlyPrefix) return car.id.startsWith(onlyPrefix) && car.isOutdoorDaylight !== false;
    return car.isOutdoorDaylight !== false;
  });

  const presets: ScriptStylePreset[] = ["dynamic_reel", "luxury_review", "leasing_offer"];
  const extraCommonTexts = [
    "Вътре в салона се отличават удобните седалки, мултимедията и безупречната поддръжка.",
    "Влизаме вътре в салона — запазен и комфортен интериор с внимание към всеки детайл.",
    "Отвън автомобилът привлича погледа с оригинални джанти и динамичен профил.",
  ];

  const commonPack: Record<string, PrebundledTtsClip> = {};
  for (const txt of extraCommonTexts) {
    const key = normalizeKey(txt);
    commonPack[key] = await synthesizeStudioBorislavPackClip(key, cacheDir);
  }

  let allCarPacks: Record<string, Record<string, PrebundledTtsClip>> = {};
  try {
    allCarPacks = JSON.parse(await fs.readFile(outManifestPath, "utf-8"));
  } catch {
    allCarPacks = {};
  }

  // Also hydrate already-built BorislavNeural clips from `.gh-pages-seed/static-data/cars/<carId>.json`
  // so unchanged segments (e.g. engine/leasing outro) reuse in 0ms while only newly updated exact-color
  // or expanded-feature segments are synthesized!
  const seedArg = process.argv.find((a) => a.startsWith("--seed-dir="));
  const seedRoot = seedArg
    ? path.resolve(process.cwd(), seedArg.slice("--seed-dir=".length).trim())
    : path.resolve(process.cwd(), ".gh-pages-seed");
  const seedCarsDir = path.join(seedRoot, "static-data", "cars");
  for (const car of cars) {
    try {
      const rawSeed = await fs.readFile(path.join(seedCarsDir, `${car.id}.json`), "utf-8");
      const parsedSeed = JSON.parse(rawSeed);
      if (parsedSeed?.tts && typeof parsedSeed.tts === "object") {
        const cur = allCarPacks[car.id] || {};
        for (const [k, v] of Object.entries(parsedSeed.tts as Record<string, PrebundledTtsClip>)) {
          if (
            v &&
            typeof v === "object" &&
            v.audio &&
            Array.isArray(v.words) &&
            v.words.length > 0 &&
            !/метал(?:ическ[аои]|ик|н[аои])\s+боя/iu.test(k)
          ) {
            cur[k] = v;
          }
        }
        allCarPacks[car.id] = cur;
      }
    } catch {
      // Seed file not present locally; synthesize fresh
    }
  }

  // Global pool of already-synthesized valid clips by exact normalized text across all cars
  const existingClipByText = new Map<string, PrebundledTtsClip>();
  for (const pack of Object.values(allCarPacks)) {
    for (const [txt, clip] of Object.entries(pack || {})) {
      if (clip?.audio && Array.isArray(clip.words) && clip.words.length > 0) {
        existingClipByText.set(txt, clip);
      }
    }
  }

  // Deduplicate missing clips by normalized spoken text so parallel workers never race on the same hash file!
  const pendingCars: Array<{ car: CarListing; texts: string[] }> = [];
  const rawTextsBySpoken = new Map<string, string[]>();

  for (const car of cars) {
    const texts = Array.from(
      new Set(
        presets.flatMap((preset) => {
          const segs = buildDeterministicBulgarianScript(car, preset);
          return segs.map((s) => normalizeKey(s.text)).filter(Boolean);
        }),
      ),
    );
    const existingPack = allCarPacks[car.id];
    if (
      existingPack &&
      !onlyIdsSet &&
      texts.every((t) => Boolean(existingPack[t]?.audio && existingPack[t]?.words?.length))
    ) {
      continue;
    }
    pendingCars.push({ car, texts });
    for (const t of texts) {
      if (!existingClipByText.has(t)) {
        const spokenKey = buildSingleTextDisplayToSpokenMap(t).unifiedSpokenText;
        const bucket = rawTextsBySpoken.get(spokenKey);
        if (bucket) {
          if (!bucket.includes(t)) bucket.push(t);
        } else {
          rawTextsBySpoken.set(spokenKey, [t]);
        }
      }
    }
  }

  const uniqueSpokenQueue = Array.from(rawTextsBySpoken.values());
  const clipByText = new Map<string, PrebundledTtsClip>(existingClipByText);
  console.log(
    `[tts-pack] Processing ${pendingCars.length} cars (${uniqueSpokenQueue.length} newly needed unique spoken clips) with 16 parallel workers...`,
  );

  let nextIdx = 0;
  let completed = 0;
  const workerCount = Math.min(16, Math.max(1, uniqueSpokenQueue.length));

  if (uniqueSpokenQueue.length > 0) {
    await Promise.all(
      Array.from({ length: workerCount }, async () => {
        while (true) {
          const idx = nextIdx++;
          if (idx >= uniqueSpokenQueue.length) break;
          const groupTexts = uniqueSpokenQueue[idx];
          const clip = await synthesizeStudioBorislavPackClip(groupTexts[0], cacheDir);
          for (const rawTxt of groupTexts) {
            clipByText.set(rawTxt, clip);
          }
          completed++;
          if (completed % 40 === 0 || completed === uniqueSpokenQueue.length) {
            console.log(
              `[tts-pack]   ✔ Synthesized/loaded ${completed}/${uniqueSpokenQueue.length} unique BorislavNeural clips`,
            );
          }
        }
      }),
    );
  }

  for (const { car, texts } of pendingCars) {
    const carPack: Record<string, PrebundledTtsClip> = { ...commonPack };
    for (const txt of texts) {
      const clip = clipByText.get(txt);
      if (clip) carPack[txt] = clip;
    }
    allCarPacks[car.id] = carPack;
  }
  console.log(
    `[tts-pack] ✔ Assembled BorislavNeural packs for ${pendingCars.length} cars (total in manifest: ${Object.keys(allCarPacks).length})`,
  );

  // Prune any cars no longer in inventory
  const activeIds = new Set(allInventory.map((c) => c.id));
  for (const id of Object.keys(allCarPacks)) {
    if (!activeIds.has(id)) delete allCarPacks[id];
  }

  await fs.writeFile(outManifestPath, JSON.stringify(allCarPacks), "utf-8");
}

main().catch((err) => {
  console.error("[tts-pack] Error:", err);
  process.exit(1);
});
