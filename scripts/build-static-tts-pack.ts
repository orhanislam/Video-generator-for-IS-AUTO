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

const execFileAsync = promisify(execFile);

function normalizeKey(rawText: string): string {
  return String(rawText || "")
    .trim()
    .replace(/\s+/g, " ");
}

/**
 * Synthesizes studio-grade Bulgarian voiceover using `bg-BG-BorislavNeural` (`--rate=-5% --pitch=-2Hz`)
 * + Shure SM7B broadcast EQ — exact same rich male voice quality as `islamicreelsupdated`!
 */
async function synthesizeStudioBorislavMp3(
  rawText: string,
  cacheDir: string,
): Promise<Buffer> {
  const spoken = normalizeBulgarianCarTextForStudioTts(rawText);
  const hash = crypto
    .createHash("sha1")
    .update(`borislav_v3::${spoken}`)
    .digest("hex")
    .slice(0, 22);
  const cachedMp3 = path.join(cacheDir, `${hash}.mp3`);

  try {
    const existing = await fs.readFile(cachedMp3);
    if (existing.length > 800) return existing;
  } catch {
    // Synthesize fresh
  }

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "isauto_borislav_pack_"));
  const txtPath = path.join(tmpDir, "input.txt");
  const rawMp3 = path.join(tmpDir, "raw.mp3");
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
      ],
      { timeout: 35_000 },
    );

    const sm7bChain =
      "silenceremove=start_periods=1:start_silence=0.04:start_threshold=-45dB," +
      "areverse,silenceremove=start_periods=1:start_silence=0.05:start_threshold=-45dB,areverse," +
      "highpass=f=65,equalizer=f=125:t=q:w=1.0:g=2.2,equalizer=f=3200:t=q:w=1.2:g=1.4";

    await execFileAsync("ffmpeg", [
      "-y",
      "-i",
      rawMp3,
      "-af",
      sm7bChain,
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

    return await fs.readFile(cachedMp3);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}

async function main() {
  const dataDir = path.resolve(process.cwd(), "data");
  const cacheDir = path.join(dataDir, "cache", "tts-packs-borislav-v3");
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

  const commonPack: Record<string, string> = {};
  for (const txt of extraCommonTexts) {
    const key = normalizeKey(txt);
    const mp3 = await synthesizeStudioBorislavMp3(key, cacheDir);
    commonPack[key] = `data:audio/mpeg;base64,${mp3.toString("base64")}`;
  }

  const allCarPacks: Record<string, Record<string, string>> = {};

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

    const carPack: Record<string, string> = { ...commonPack };
    const concurrency = 2;
    for (let i = 0; i < texts.length; i += concurrency) {
      const slice = texts.slice(i, i + concurrency);
      await Promise.all(
        slice.map(async (txt) => {
          const mp3 = await synthesizeStudioBorislavMp3(txt, cacheDir);
          carPack[txt] = `data:audio/mpeg;base64,${mp3.toString("base64")}`;
        }),
      );
    }

    allCarPacks[car.id] = carPack;
    console.log(
      `[tts-pack] ✔ ${car.id}: pre-mastered ${Object.keys(carPack).length} BorislavNeural studio clips`,
    );
  }

  await fs.writeFile(outManifestPath, JSON.stringify(allCarPacks), "utf-8");
}

main().catch((err) => {
  console.error("[tts-pack] Error:", err);
  process.exit(1);
});
