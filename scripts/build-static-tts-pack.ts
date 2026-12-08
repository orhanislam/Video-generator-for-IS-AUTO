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
import { normalizeBulgarianCarTextForStudioTts } from "../src/shared/bulgarian-tts-normalizer.js";
import type { PrebundledTtsClip, RawSpokenWordTiming } from "../src/shared/acoustic-subtitle-aligner.js";

const execFileAsync = promisify(execFile);

function normalizeKey(rawText: string): string {
  return String(rawText || "")
    .trim()
    .replace(/\s+/g, " ");
}

/**
 * Synthesizes studio-grade Bulgarian voiceover using `bg-BG-BorislavNeural` (`--rate=-5% --pitch=-2Hz`)
 * + Shure SM7B broadcast EQ + exact millisecond WordBoundary JSON timestamps (matching `islamicreelsupdated`).
 * Omits `silenceremove` so WordBoundary offsets stay 100% locked to the mastered MP3 samples.
 */
async function synthesizeStudioBorislavPackClip(
  rawText: string,
  cacheDir: string,
): Promise<PrebundledTtsClip> {
  const spoken = normalizeBulgarianCarTextForStudioTts(rawText);
  const hash = crypto
    .createHash("sha1")
    .update(`borislav_v4::${spoken}`)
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

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "isauto_borislav_pack_"));
  const txtPath = path.join(tmpDir, "input.txt");
  const rawMp3 = path.join(tmpDir, "raw.mp3");
  const rawJson = path.join(tmpDir, "words.json");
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
        "--rate=-5%",
        "--pitch=-2Hz",
        "--write-media",
        rawMp3,
        "--write-json",
        rawJson,
      ],
      { timeout: 75_000 },
    );

    const sm7bEqOnly =
      "highpass=f=65,equalizer=f=125:t=q:w=1.0:g=2.2,equalizer=f=3200:t=q:w=1.2:g=1.4";

    await execFileAsync("ffmpeg", [
      "-y",
      "-i",
      rawMp3,
      "-af",
      sm7bEqOnly,
      "-ar",
      "24000",
      "-ac",
      "1",
      "-c:a",
      "libmp3lame",
      "-b:a",
      "48k",
      cachedMp3,
    ]);

    const wordsRaw = await fs.readFile(rawJson, "utf-8").catch(() => "[]");
    const words = JSON.parse(wordsRaw) as RawSpokenWordTiming[];
    await fs.writeFile(cachedJson, JSON.stringify(words), "utf-8");
    const mp3Buf = await fs.readFile(cachedMp3);

    return {
      audio: `data:audio/mpeg;base64,${mp3Buf.toString("base64")}`,
      words,
    };
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}

async function main() {
  const dataDir = path.resolve(process.cwd(), "data");
  const cacheDir = path.join(dataDir, "cache", "tts-packs-borislav-v4");
  const outManifestPath = path.join(dataDir, "cache", "car-tts-packs.json");
  await fs.mkdir(cacheDir, { recursive: true });

  const cars: CarListing[] = JSON.parse(
    await fs.readFile(path.join(dataDir, "inventory.json"), "utf-8"),
  );

  const presets: ScriptStylePreset[] = ["dynamic_reel", "luxury_review", "leasing_offer"];
  const extraCommonTexts = [
    "Вътре в салона се отличават удобните седалки, мултимедията и безупречната поддръжка.",
    "Отвън автомобилът привлича погледа с оригинални джанти и динамичен профил.",
  ];

  const commonPack: Record<string, PrebundledTtsClip> = {};
  for (const txt of extraCommonTexts) {
    const key = normalizeKey(txt);
    commonPack[key] = await synthesizeStudioBorislavPackClip(key, cacheDir);
  }

  const allCarPacks: Record<string, Record<string, PrebundledTtsClip>> = {};

  for (const car of cars) {
    const texts = Array.from(
      new Set(
        presets.flatMap((preset) => {
          const segs = buildDeterministicBulgarianScript(car, preset);
          const list = segs.map((s) => normalizeKey(s.text)).filter(Boolean);
          const full = normalizeKey(segs.map((s) => s.text.trim()).filter(Boolean).join(" "));
          return full ? [...list, full] : list;
        }),
      ),
    );

    const carPack: Record<string, PrebundledTtsClip> = { ...commonPack };
    const concurrency = 2;
    for (let i = 0; i < texts.length; i += concurrency) {
      const slice = texts.slice(i, i + concurrency);
      await Promise.all(
        slice.map(async (txt) => {
          carPack[txt] = await synthesizeStudioBorislavPackClip(txt, cacheDir);
        }),
      );
    }

    allCarPacks[car.id] = carPack;
    console.log(
      `[tts-pack] ✔ ${car.id}: pre-mastered ${Object.keys(carPack).length} BorislavNeural studio clips + WordBoundary JSON`,
    );
  }

  await fs.writeFile(outManifestPath, JSON.stringify(allCarPacks), "utf-8");
}

main().catch((err) => {
  console.error("[tts-pack] Error:", err);
  process.exit(1);
});
