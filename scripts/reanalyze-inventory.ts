import fs from "node:fs/promises";
import path from "node:path";
import { DATA_DIR, ensureDataDirs, PHOTO_CACHE_DIR, readInventory, saveInventory } from "../src/server/storage.js";
import {
  classifyCarPhotosExactWithGeminiVision,
  reclassifyCachedCarGalleryPhotos,
} from "../src/server/photo-classifier.js";
import {
  FULL_EXTERIOR_SHOT_TAGS,
  PHOTO_SHOT_LABELS_BG,
  SHOT_TAG_SORT_ORDER,
  formatShortZoneBadge,
} from "../src/shared/photo-shot-tags.js";
import { categorizeExtras } from "../src/shared/script-sync.js";
import { calculateCarLeasingQuote } from "../src/shared/leasing-calculator.js";
import type { CarListing, ClassifiedPhoto } from "../src/shared/types.js";

const DEFAULT_GITHUB_PAGES_BASE =
  process.env.GITHUB_PAGES_URL || "https://orhanislam.github.io/Video-generator-for-IS-AUTO";

function decodeDataUrlToBuffer(dataUrl?: string): Buffer | null {
  if (!dataUrl || !dataUrl.startsWith("data:")) return null;
  const idx = dataUrl.indexOf(",");
  if (idx < 0) return null;
  try {
    return Buffer.from(dataUrl.slice(idx + 1), "base64");
  } catch {
    return null;
  }
}

async function fetchGitHubPagesCarBundle(
  carId: string,
): Promise<{ photos: Record<string, string>; tts: Record<string, any> } | null> {
  const url = `${DEFAULT_GITHUB_PAGES_BASE.replace(/\/+$/, "")}/static-data/cars/${encodeURIComponent(carId)}.json`;
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(20_000) });
    if (!res.ok) return null;
    const raw = (await res.json()) as any;
    if (raw && typeof raw === "object" && ("photos" in raw || "tts" in raw)) {
      return { photos: raw.photos || {}, tts: raw.tts || {} };
    }
    return { photos: raw || {}, tts: {} };
  } catch {
    return null;
  }
}

function sortPhotosWalkaround(photos: ClassifiedPhoto[]): ClassifiedPhoto[] {
  const sortGroup = (items: ClassifiedPhoto[]) =>
    [...items].sort((a, b) => {
      const sa = a.shotTag ? SHOT_TAG_SORT_ORDER[a.shotTag] : 99;
      const sb = b.shotTag ? SHOT_TAG_SORT_ORDER[b.shotTag] : 99;
      if (sa !== sb) return sa - sb;
      return a.index - b.index;
    });
  const fullExt = sortGroup(
    photos.filter((p) => p.zone === "exterior" && p.shotTag && FULL_EXTERIOR_SHOT_TAGS.has(p.shotTag)),
  );
  const detExt = sortGroup(
    photos.filter((p) => p.zone === "exterior" && (!p.shotTag || !FULL_EXTERIOR_SHOT_TAGS.has(p.shotTag))),
  );
  const ints = sortGroup(photos.filter((p) => p.zone === "interior"));
  return [...fullExt, ...detExt, ...ints];
}

async function runGeminiExactPass(inventory: CarListing[]): Promise<void> {
  await ensureDataDirs();
  const geminiKey = (process.env.GEMINI_API_KEY || "").trim();
  if (!geminiKey) {
    throw new Error("GEMINI_API_KEY is required for --gemini-exact mode.");
  }

  const limitArg = process.argv.find((a) => a.startsWith("--limit="));
  const limit = limitArg ? Number(limitArg.slice("--limit=".length)) : inventory.length;
  const forceAll = process.argv.includes("--force");
  const concurrencyArg = process.argv.find((a) => a.startsWith("--concurrency="));
  const concurrency = Math.max(1, Math.min(8, Number(concurrencyArg?.slice("--concurrency=".length)) || 5));

  const targetIndices = inventory
    .map((c, idx) => ({ c, idx }))
    .filter(({ c }) => forceAll || !c.photos.every((p) => p.visionVerified && p.exactBadgeBg))
    .slice(0, limit)
    .map(({ idx }) => idx);

  console.log(
    `[reanalyze:gemini-exact] Processing ${targetIndices.length}/${inventory.length} cars (concurrency=${concurrency})...`,
  );

  // Also cache downloaded TTS packs from GitHub Pages so subsequent deploys keep them warm
  const ttsPacksFile = path.join(DATA_DIR, "cache", "car-tts-packs.json");
  let existingTtsPacks: Record<string, any> = {};
  try {
    existingTtsPacks = JSON.parse(await fs.readFile(ttsPacksFile, "utf-8"));
  } catch {}

  let completed = 0;
  let totalPhotosVerified = 0;
  let nextCursor = 0;

  const worker = async () => {
    while (true) {
      const slot = nextCursor++;
      if (slot >= targetIndices.length) return;
      const invIdx = targetIndices[slot];
      const car = inventory[invIdx];

      const entries: Array<{ id: string; buffer: Buffer }> = [];
      let bundle: { photos: Record<string, string>; tts: Record<string, any> } | null = null;
      let bundleFetched = false;
      const ensureBundle = async () => {
        if (bundleFetched) return bundle;
        bundleFetched = true;
        bundle = await fetchGitHubPagesCarBundle(car.id);
        if (bundle && Object.keys(bundle.tts || {}).length > 0 && !existingTtsPacks[car.id]) {
          existingTtsPacks[car.id] = bundle.tts;
        }
        return bundle;
      };

      for (const p of car.photos) {
        let buf: Buffer | null = null;
        if (p.localCachePath) {
          buf = await fs.readFile(p.localCachePath).catch(() => null);
        }
        if (!buf) {
          const remoteBundle = await ensureBundle();
          if (remoteBundle?.photos?.[p.id]) {
            buf = decodeDataUrlToBuffer(remoteBundle.photos[p.id]);
            if (buf) {
              const cachedPath = path.join(PHOTO_CACHE_DIR, `hf_${car.id}_${p.id}.jpg`);
              await fs.writeFile(cachedPath, buf).catch(() => {});
              p.localCachePath = cachedPath;
            }
          }
        }
        if (!buf && (p as any).localPreviewUrl) {
          buf = decodeDataUrlToBuffer((p as any).localPreviewUrl);
        }
        if (buf && buf.length > 500) {
          entries.push({ id: p.id, buffer: buf });
        }
      }

      if (entries.length > 0) {
        const exactMap = await classifyCarPhotosExactWithGeminiVision(entries, geminiKey);
        if (exactMap.size > 0) {
          const updatedPhotos: ClassifiedPhoto[] = car.photos.map((p) => {
            const hit = exactMap.get(p.id);
            if (!hit) {
              return {
                ...p,
                exactBadgeBg: p.exactBadgeBg || formatShortZoneBadge(p.zone, p.shotTag),
              };
            }
            const nextZone = p.manualOverride ? p.zone : hit.zone;
            const tagOk =
              (nextZone === "exterior" && hit.shotTag.startsWith("ext_")) ||
              (nextZone === "interior" && hit.shotTag.startsWith("int_"));
            const nextTag = tagOk ? hit.shotTag : p.shotTag || (nextZone === "interior" ? "int_detail" : "ext_front_34");
            const nextExact = formatShortZoneBadge(nextZone, nextTag, hit.exactBadgeBg);
            return {
              ...p,
              zone: nextZone,
              zoneConfidence: p.manualOverride ? p.zoneConfidence : 0.97,
              shotTag: nextTag,
              shotLabelBg: PHOTO_SHOT_LABELS_BG[nextTag],
              exactBadgeBg: nextExact,
              ...(hit.visualDescriptionBg ? { visualDescriptionBg: hit.visualDescriptionBg } : {}),
              ...(hit.secondaryShotTags?.length ? { secondaryShotTags: hit.secondaryShotTags } : {}),
              ...(hit.visibleFeaturesBg?.length ? { visibleFeaturesBg: hit.visibleFeaturesBg } : {}),
              zoneReason: hit.visualDescriptionBg
                ? `Gemini Vision: ${hit.visualDescriptionBg}`
                : `Gemini Vision: ${nextExact}`,
              visionVerified: true,
            };
          });
          car.photos = sortPhotosWalkaround(updatedPhotos);
          totalPhotosVerified += exactMap.size;
        }
      }

      // Also normalize dealerAddress to Bulgarian Cyrillic Б6
      car.dealerAddress = "Варна, Бизнес парк сграда Б6";

      completed++;
      if (completed % 10 === 0 || completed === targetIndices.length) {
        console.log(
          `[reanalyze:gemini-exact] ${completed}/${targetIndices.length} cars done (${totalPhotosVerified} photos Gemini-verified)...`,
        );
        await saveInventory(inventory);
        await flushTtsPacksAtomically();
      }
    }
  };

  let ttsPackSaveChain: Promise<void> = Promise.resolve();
  const flushTtsPacksAtomically = () => {
    ttsPackSaveChain = ttsPackSaveChain
      .catch(() => {})
      .then(async () => {
        await fs.mkdir(path.dirname(ttsPacksFile), { recursive: true });
        const tmpFile = `${ttsPacksFile}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 6)}.tmp`;
        try {
          await fs.writeFile(tmpFile, JSON.stringify(existingTtsPacks), "utf-8");
          await fs.rename(tmpFile, ttsPacksFile);
        } catch {
          await fs.unlink(tmpFile).catch(() => {});
        }
      });
    return ttsPackSaveChain;
  };

  await Promise.all(Array.from({ length: concurrency }, () => worker()));
  await saveInventory(inventory);
  await flushTtsPacksAtomically();
  console.log(
    `[reanalyze:gemini-exact] ✔ Completed! ${completed} cars updated, ${totalPhotosVerified} photos tagged with Gemini Vision.`,
  );
}

async function main() {
  const inventory = await readInventory();
  console.log(`[reanalyze] Loaded ${inventory.length} cars from inventory.json`);

  if (process.argv.includes("--gemini-exact")) {
    await runGeminiExactPass(inventory);
    return;
  }

  const updated = [];
  for (const car of inventory) {
    console.log(`\n=== ${car.id}: ${car.title.split("/")[0].trim()} ===`);
    const reanalyzed = await reclassifyCachedCarGalleryPhotos(car.photos || [], {
      geminiApiKey: process.env.GEMINI_API_KEY,
      useGeminiExactShotTags: true,
    });
    const mergedExtras = [
      ...(car.extras || []),
      ...(car.exteriorExtras || []),
      ...(car.interiorExtras || []),
    ];
    const cleanCat = categorizeExtras(mergedExtras);
    const quote = calculateCarLeasingQuote(car);

    const extCount = reanalyzed.photos.filter((p) => p.zone === "exterior").length;
    const intCount = reanalyzed.photos.filter((p) => p.zone === "interior").length;
    const tagSummary = reanalyzed.photos
      .map((p) => `${p.exactBadgeBg || p.shotTag}`)
      .join(", ");

    console.log(`Photos: ${extCount} EXT / ${intCount} INT | Outdoor=${reanalyzed.isOutdoorDaylight} (${reanalyzed.outdoorConfidence})`);
    console.log(`Badges: ${tagSummary}`);
    console.log(`Leasing (${quote.vatMode}): Price=${quote.priceBadgeText} | 20% Down=${quote.downPaymentValueText} | Monthly=${quote.monthlyValueText}`);

    updated.push({
      ...car,
      dealerAddress: "Варна, Бизнес парк сграда Б6",
      exteriorExtras: cleanCat.exteriorExtras,
      interiorExtras: cleanCat.interiorExtras,
      photos: reanalyzed.photos,
      isOutdoorDaylight: reanalyzed.isOutdoorDaylight,
      outdoorConfidence: reanalyzed.outdoorConfidence,
      outdoorSummary: reanalyzed.outdoorSummary,
    });
  }

  await saveInventory(updated);
  console.log(`\n[reanalyze] ✔ Saved updated inventory.json (${updated.length} cars).`);
}

main().catch((err) => {
  console.error("[reanalyze] Failed:", err);
  process.exit(1);
});
