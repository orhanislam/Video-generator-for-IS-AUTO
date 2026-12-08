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
  normalizeBulgarianCarTextForTts,
  splitBulgarianTextForGoogleFreeTts,
} from "../src/server/bulgarian-numbers.js";

const execFileAsync = promisify(execFile);

function normalizeKey(rawText: string): string {
  return String(rawText || "")
    .trim()
    .replace(/\s+/g, " ");
}

async function synthesizeCompactGoogleBgMp3(
  rawText: string,
  cacheDir: string,
): Promise<Buffer> {
  const spoken = normalizeBulgarianCarTextForTts(rawText);
  const hash = crypto.createHash("sha1").update(spoken).digest("hex").slice(0, 20);
  const cachedMp3 = path.join(cacheDir, `${hash}.mp3`);

  try {
    const existing = await fs.readFile(cachedMp3);
    if (existing.length > 500) return existing;
  } catch {
    // Synthesize fresh
  }

  const chunks = splitBulgarianTextForGoogleFreeTts(spoken, 175);
  if (chunks.length === 0) throw new Error("Empty spoken text");

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "isauto_hf_tts_"));
  try {
    const chunkFiles: string[] = [];
    for (let i = 0; i < chunks.length; i++) {
      const q = encodeURIComponent(chunks[i]);
      const url = `https://translate.googleapis.com/translate_tts?ie=UTF-8&tl=bg&client=tw-ob&q=${q}`;
      const res = await fetch(url, {
        headers: {
          "User-Agent":
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
          Referer: "https://translate.google.com/",
        },
        signal: AbortSignal.timeout(15_000),
      });
      if (!res.ok) {
        throw new Error(`Google Free TTS HTTP ${res.status}`);
      }
      const buf = Buffer.from(await res.arrayBuffer());
      const cf = path.join(tmpDir, `chunk_${i}.mp3`);
      await fs.writeFile(cf, buf);
      chunkFiles.push(cf);
    }

    const afChain =
      "silenceremove=start_periods=1:start_silence=0.04:start_threshold=-44dB," +
      "areverse,silenceremove=start_periods=1:start_silence=0.05:start_threshold=-44dB,areverse," +
      "atempo=1.06,highpass=f=70,equalizer=f=135:t=q:w=1.0:g=2.1,equalizer=f=3300:t=q:w=1.2:g=1.4";

    if (chunkFiles.length === 1) {
      await execFileAsync("ffmpeg", [
        "-y",
        "-i",
        chunkFiles[0],
        "-af",
        afChain,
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
    } else {
      const cleaned: string[] = [];
      for (let i = 0; i < chunkFiles.length; i++) {
        const cp = path.join(tmpDir, `clean_${i}.mp3`);
        await execFileAsync("ffmpeg", [
          "-y",
          "-i",
          chunkFiles[i],
          "-af",
          afChain,
          "-ar",
          "24000",
          "-ac",
          "1",
          "-c:a",
          "libmp3lame",
          "-b:a",
          "48k",
          cp,
        ]);
        cleaned.push(cp);
      }
      const listFile = path.join(tmpDir, "list.txt");
      await fs.writeFile(
        listFile,
        cleaned.map((f) => `file '${f.replace(/\\/g, "/")}'`).join("\n"),
        "utf-8",
      );
      await execFileAsync("ffmpeg", [
        "-y",
        "-f",
        "concat",
        "-safe",
        "0",
        "-i",
        listFile,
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
    }

    return await fs.readFile(cachedMp3);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}

async function main() {
  const dataDir = path.resolve(process.cwd(), "data");
  const cacheDir = path.join(dataDir, "cache", "tts-packs");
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
    const mp3 = await synthesizeCompactGoogleBgMp3(key, cacheDir);
    commonPack[key] = `data:audio/mpeg;base64,${mp3.toString("base64")}`;
  }

  const allCarPacks: Record<string, Record<string, string>> = {};

  for (const car of cars) {
    const texts = new Set<string>();
    for (const preset of presets) {
      const segs = buildDeterministicBulgarianScript(car, preset);
      for (const s of segs) {
        if (s.text?.trim()) texts.add(normalizeKey(s.text));
      }
      const fullText = segs
        .map((s) => s.text.trim())
        .filter(Boolean)
        .join(" ");
      if (fullText) texts.add(normalizeKey(fullText));
    }

    const carPack: Record<string, string> = { ...commonPack };
    for (const txt of texts) {
      const mp3 = await synthesizeCompactGoogleBgMp3(txt, cacheDir);
      carPack[txt] = `data:audio/mpeg;base64,${mp3.toString("base64")}`;
    }
    allCarPacks[car.id] = carPack;
    console.log(
      `[tts-pack] ✔ ${car.id}: pre-mastered ${Object.keys(carPack).length} Google BG TTS clips`,
    );
  }

  await fs.writeFile(outManifestPath, JSON.stringify(allCarPacks), "utf-8");
}

main().catch((err) => {
  console.error("[tts-pack] Error:", err);
  process.exit(1);
});
