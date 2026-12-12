#!/usr/bin/env node
/**
 * Automated Free Public Cloud Deployer to Hugging Face Static Spaces (`sdk: "static"`, 100% Free for all accounts).
 * Packages the built Vite Web Studio + real scanned IS AUTO Varna cars and CORS-clean JSON photo packs
 * (`static-data/bootstrap.json` + `static-data/cars/<carId>.json`), containing strictly UTF-8 text/JSON files
 * so Hugging Face's inline commit API accepts 100% of assets without LFS/Xet binary rejections!
 */
import fs from "node:fs/promises";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const SPACE_SLUG = process.env.HF_SPACE_NAME || "is-auto-varna-studio";

async function collectTextFilesRecursive(dir, baseDir = dir) {
  const entries = await fs.readdir(dir, { withFileTypes: true });
  const results = [];
  for (const e of entries) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) {
      results.push(...(await collectTextFilesRecursive(full, baseDir)));
    } else if (/\.(html|js|css|json|md|svg|txt)$/i.test(e.name)) {
      results.push({
        fullPath: full,
        relPath: path.relative(baseDir, full).replace(/\\/g, "/"),
      });
    }
  }
  return results;
}

async function main() {
  const token = (process.env.HF_TOKEN || "").trim();
  if (!token) {
    console.error("Missing HF_TOKEN environment variable.");
    process.exit(1);
  }

  const authHeaders = { Authorization: `Bearer ${token}` };

  // 1. Resolve Hugging Face username
  const whoRes = await fetch("https://huggingface.co/api/whoami-v2", { headers: authHeaders });
  if (!whoRes.ok) {
    throw new Error(`whoami-v2 HTTP ${whoRes.status}: ${await whoRes.text()}`);
  }
  const who = await whoRes.json();
  const username = who.name;
  const repoId = `${username}/${SPACE_SLUG}`;
  console.log(`[hf-deploy] Authenticated as "${username}". Target Free Space: ${repoId}`);

  const isIncremental = process.argv.includes("--incremental");
  const isOnlyData = process.argv.includes("--only-data");
  const isOnlyUi = process.argv.includes("--only-ui");
  if (isOnlyData && isOnlyUi) {
    throw new Error("Cannot pass both --only-data and --only-ui together.");
  }
  const changedArg = process.argv.find((a) => a.startsWith("--changed-car-ids="));
  const changedCarIds = changedArg
    ? new Set(
        changedArg
          .slice("--changed-car-ids=".length)
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean),
      )
    : null;

  // 2. Clean & build fresh production frontend bundle (`dist/`) unless --only-data
  const distDir = path.resolve(process.cwd(), "dist");
  if (!isOnlyData) {
    await fs.rm(distDir, { recursive: true, force: true }).catch(() => {});
    console.log("[hf-deploy] Building production Web Studio bundle...");
    await execFileAsync("npm", ["run", "build"]);
  } else {
    await fs.mkdir(distDir, { recursive: true });
  }

  const staticDataDir = path.join(distDir, "static-data");
  const staticCarsDir = path.join(staticDataDir, "cars");
  await fs.rm(staticDataDir, { recursive: true, force: true }).catch(() => {});

  let exportedCars = [];
  if (!isOnlyUi) {
  const { default: sharp } = await import("sharp");
  await fs.mkdir(staticCarsDir, { recursive: true });

  // 3. Pre-synthesize real Bulgarian BorislavNeural TTS MP3 packs for БЕЗ ШАТРА cars
  if (!process.argv.includes("--skip-tts")) {
    console.log("[hf-deploy] Pre-synthesizing real Bulgarian BorislavNeural TTS voiceover packs...");
    const ttsArgs = ["scripts/build-static-tts-pack.ts"];
    if (changedCarIds && changedCarIds.size > 0) {
      ttsArgs.push(`--only-car-ids=${Array.from(changedCarIds).join(",")}`);
    }
    await execFileAsync("./node_modules/.bin/tsx", ttsArgs, { maxBuffer: 25 * 1024 * 1024 });
  }

  // 4. Package real CLIP-classified IS AUTO Varna inventory + JSON photo & TTS bundles + watcher state
  const dataDir = path.resolve(process.cwd(), "data");
  const rawInv = JSON.parse(
    await fs.readFile(path.join(dataDir, "inventory.json"), "utf-8").catch(() => "[]"),
  );
  const rawDiag = JSON.parse(
    await fs.readFile(path.join(dataDir, "scan-diagnostics.json"), "utf-8").catch(() => "null"),
  );
  const rawWatcherPersisted = JSON.parse(
    await fs.readFile(path.join(dataDir, "watcher-state.json"), "utf-8").catch(() => "null"),
  );
  const carTtsPacks = JSON.parse(
    await fs
      .readFile(path.join(dataDir, "cache", "car-tts-packs.json"), "utf-8")
      .catch(() => "{}"),
  );

  // Check already-uploaded car bundles on HF Space when running in --incremental mode
  const existingRemoteCarFiles = new Set();
  if (isIncremental) {
    try {
      const treeRes = await fetch(
        `https://huggingface.co/api/spaces/${repoId}/tree/main/static-data/cars`,
        { headers: authHeaders },
      );
      if (treeRes.ok) {
        const treeItems = await treeRes.json();
        for (const item of treeItems || []) {
          if (item?.path) existingRemoteCarFiles.add(item.path);
        }
      }
    } catch {}
  }

  exportedCars = [];
  for (const car of rawInv) {
    const relCarPath = `static-data/cars/${car.id}.json`;
    const shouldWriteCarBundle =
      !isIncremental ||
      !existingRemoteCarFiles.has(relCarPath) ||
      Boolean(changedCarIds && changedCarIds.has(car.id));

    const carPhotoPack = {};
    const newPhotos = [];
    const heroPhoto =
      (car.photos || []).find((p) => p.zone === "exterior" && !p.excluded) ||
      (car.photos || [])[0];

    for (const p of car.photos || []) {
      let heroDataUrl = p.localPreviewUrl || p.url;
      if (p.localCachePath) {
        try {
          if (shouldWriteCarBundle || (heroPhoto && p.id === heroPhoto.id)) {
            const srcBuf = await fs.readFile(p.localCachePath);
            if (shouldWriteCarBundle) {
              // High-clarity 860x645 JPEG for Studio trays & 1080p Canvas Video Renderer
              const hiBuf = await sharp(srcBuf)
                .resize({ width: 860, height: 645, fit: "inside", withoutEnlargement: true })
                .jpeg({ quality: 76, mozjpeg: true })
                .toBuffer();
              carPhotoPack[p.id] = `data:image/jpeg;base64,${hiBuf.toString("base64")}`;
            }

            // Compact 420x280 card cover for fast bootstrap.json across 150+ БЕЗ ШАТРА cars
            if (heroPhoto && p.id === heroPhoto.id) {
              const cardBuf = await sharp(srcBuf)
                .resize({ width: 420, height: 280, fit: "cover" })
                .jpeg({ quality: 66, mozjpeg: true })
                .toBuffer();
              heroDataUrl = `data:image/jpeg;base64,${cardBuf.toString("base64")}`;
            } else if (carPhotoPack[p.id]) {
              heroDataUrl = carPhotoPack[p.id];
            }
          }
        } catch {}
      }

      newPhotos.push({
        ...p,
        localCachePath: undefined,
        localPreviewUrl: heroPhoto && p.id === heroPhoto.id ? heroDataUrl : p.url,
      });
    }

    if (shouldWriteCarBundle) {
      await fs.writeFile(
        path.join(staticCarsDir, `${car.id}.json`),
        JSON.stringify({
          photos: carPhotoPack,
          tts: carTtsPacks[car.id] || {},
        }),
        "utf-8",
      );
    }

    exportedCars.push({ ...car, photos: newPhotos });
  }

  const screenedValues = Object.values(rawWatcherPersisted?.screenedListings || {});
  const watcherSnapshot = {
    enabled: rawWatcherPersisted?.config?.enabled ?? true,
    intervalMinutes: rawWatcherPersisted?.config?.intervalMinutes ?? 30,
    strictNoTentOnly: rawWatcherPersisted?.config?.strictNoTentOnly ?? true,
    scanAllPages: rawWatcherPersisted?.config?.scanAllPages ?? true,
    useGeminiTieBreaker: rawWatcherPersisted?.config?.useGeminiTieBreaker ?? true,
    running: false,
    currentPage: rawWatcherPersisted?.lastRunPagesCrawled || rawDiag?.pagesCrawled || 0,
    totalPages: rawWatcherPersisted?.totalPages || rawDiag?.totalPages || 0,
    progress: 100,
    message:
      rawWatcherPersisted?.message ||
      `Синхронизирани ${exportedCars.filter((c) => c.isOutdoorDaylight).length} коли БЕЗ шатра.`,
    lastCheckedAt: rawWatcherPersisted?.lastCheckedAt || rawDiag?.finishedAt || Date.now(),
    lastCheckedSofia: rawWatcherPersisted?.lastCheckedSofia || undefined,
    nextCheckAt: rawWatcherPersisted?.nextCheckAt || undefined,
    totalScreenedCached: screenedValues.length,
    totalNoTentKnown: screenedValues.filter((r) => r.isNoTent).length,
    totalUnderTentSkipped: screenedValues.filter((r) => !r.isNoTent).length,
    lastRunNewImported: rawWatcherPersisted?.lastRunNewImported ?? rawDiag?.newlyImportedCount ?? 0,
    lastRunSkippedTent: rawWatcherPersisted?.lastRunSkippedTent ?? rawDiag?.skippedUnderTentCount ?? 0,
    lastRunPagesCrawled: rawWatcherPersisted?.lastRunPagesCrawled ?? rawDiag?.pagesCrawled ?? 0,
    recentEvents: (rawWatcherPersisted?.recentEvents || []).slice(0, 30),
  };

  const bootstrapSeed = {
    ok: true,
    sofiaClock: {
      dateYmd: new Date().toISOString().slice(0, 10),
      timeHm: "12:00",
      timeHms: "12:00:00",
      fullBulgarianText: "Europe/Sofia",
    },
    scanState: { running: false, message: watcherSnapshot.message, progress: 100 },
    autopilotBusy: false,
    watcher: watcherSnapshot,
    settings: {
      dealerUrl: "https://isautovarna.mobile.bg",
      mobileBgProxyUrl: "",
      maxScanCars: 0,
      strictOutdoorOnly: true,
      ttsEngine: "google_free",
      googleCloudTtsApiKey: "",
      googleCloudVoiceName: "bg-BG-Standard-A",
      geminiApiKey: "",
      geminiVoiceName: "Charon",
      elevenLabsApiKey: "",
      elevenLabsVoiceId: "pNInz6obpgDQGcFmaJgB",
      defaultAspectRatio: "9:16",
      defaultFramingMode: "cinema_stage",
      branding: {
        dealerTitle: "IS AUTO ВАРНА",
        dealerSubtitle: "ВНОС • ПРОДАЖБА • ЛИЗИНГ • БАРТЕР",
        cityAndAddress: "Варна, Бизнес парк сграда Б6",
        phone: "0899 266 666",
        showPriceBadge: true,
        showSpecsBar: true,
        showZoneIndicator: true,
        showSubtitles: true,
        accentColor: "#e62e3d",
        halalSfxEnabled: true,
        halalSfxLevel: "subtle",
        halalAmbienceMode: "outdoor_breeze",
        halalAmbienceLevel: "subtle",
      },
    },
    autopilot: {
      enabled: false,
      timezone: "Europe/Sofia",
      scheduleTimes: ["11:30", "16:30", "19:30"],
      videosPerSlot: 1,
      autoScanBeforeRun: true,
      aspectRatio: "9:16",
      framingMode: "cinema_stage",
      ttsEngine: "google_free",
      uploadPostEnabled: true,
      uploadPostApiKey: "",
      uploadPostUser: "isautovarna",
      uploadPostPlatforms: ["tiktok", "instagram", "youtube"],
      postMode: "DIRECT_POST",
      antiSpamCooldownMinutes: 60,
      completedScheduleSlots: [],
      lastRunStatus: "idle",
      lastRunMessage: "Готов за автоматично генериране и публикуване по график (Europe/Sofia).",
      totalAutopilotVideos: 0,
      historyLog: [],
      nextScheduledSlotText: "11:30 ч. / 16:30 ч. / 19:30 ч. (Europe/Sofia)",
    },
    inventory: exportedCars,
    diagnostics: rawDiag,
    jobs: [],
    ledger: [],
  };

  await fs.writeFile(
    path.join(staticDataDir, "bootstrap.json"),
    JSON.stringify(bootstrapSeed),
    "utf-8",
  );

  // Also persist full watcher-state.json so 24/7 GitHub Actions can hydrate screenedListings cache even on a cold runner!
  if (rawWatcherPersisted) {
    await fs.writeFile(
      path.join(staticDataDir, "watcher-state.json"),
      JSON.stringify(rawWatcherPersisted),
      "utf-8",
    );
  }
  } // end if (!isOnlyUi)

  // Write Hugging Face Static Space README.md inside distDir
  if (!isOnlyData) {
    const hfReadme = [
      "---",
      "title: IS AUTO Varna Video Studio",
      "emoji: 🚗",
      "colorFrom: red",
      "colorTo: gray",
      "sdk: static",
      "app_file: index.html",
      "pinned: false",
      "---",
      "",
      "# Автокъща IS AUTO Варна — Видео Студио & Автопилот",
      "Уеб студио с постоянен многостраничен скенер за нови коли БЕЗ шатра от IS AUTO Варна, синхронизация Екстериор/Интериор, български BorislavNeural TTS и Upload-Post публикуване.",
    ].join("\n");
    await fs.writeFile(path.join(distDir, "README.md"), hfReadme, "utf-8");
  }

  // 4. Ensure Free Static Space exists on Hugging Face
  const createRes = await fetch("https://huggingface.co/api/repos/create", {
    method: "POST",
    headers: { ...authHeaders, "Content-Type": "application/json" },
    body: JSON.stringify({
      type: "space",
      name: SPACE_SLUG,
      sdk: "static",
      private: false,
    }),
  });

  if (!createRes.ok && createRes.status !== 409) {
    const txt = await createRes.text();
    if (!txt.includes("already created") && !txt.includes("You already created")) {
      throw new Error(`repos/create HTTP ${createRes.status}: ${txt}`);
    }
  }
  console.log(`[hf-deploy] ✔ Free Static Space ready: https://huggingface.co/spaces/${repoId}`);

  // 5. Upload strictly text/JSON files in clean <= 3.5 MB NDJSON commit batches
  const allTextFiles = (await collectTextFilesRecursive(distDir)).filter((f) => {
    if (isOnlyData) return f.relPath.startsWith("static-data/");
    if (isOnlyUi) return !f.relPath.startsWith("static-data/");
    return true;
  });
  console.log(`[hf-deploy] Uploading ${allTextFiles.length} UTF-8 text/JSON files...`);

  let batch = [];
  let batchBytes = 0;
  let batchNum = 0;

  const flushBatch = async () => {
    if (batch.length === 0) return;
    batchNum++;
    const lines = [
      JSON.stringify({
        key: "header",
        value: {
          summary: isOnlyData
            ? `Auto-watch sync IS AUTO БЕЗ шатра (${exportedCars.length} cars, batch ${batchNum})`
            : isOnlyUi
              ? `Deploy IS AUTO Varna Studio UI update (batch ${batchNum})`
              : `Deploy IS AUTO Varna Studio (${exportedCars.length} БЕЗ шатра cars, batch ${batchNum})`,
        },
      }),
      ...batch,
    ];
    const commitRes = await fetch(`https://huggingface.co/api/spaces/${repoId}/commit/main`, {
      method: "POST",
      headers: { ...authHeaders, "Content-Type": "application/x-ndjson" },
      body: lines.join("\n") + "\n",
    });
    if (!commitRes.ok) {
      throw new Error(
        `commit/main batch ${batchNum} HTTP ${commitRes.status}: ${await commitRes.text()}`,
      );
    }
    console.log(
      `[hf-deploy]   ✔ Uploaded batch ${batchNum} (${batch.length} files, ${(batchBytes / 1024 / 1024).toFixed(2)} MB)`,
    );
    batch = [];
    batchBytes = 0;
  };

  allTextFiles.sort((a, b) => {
    const aCars = a.relPath.includes("/cars/") ? 1 : 0;
    const bCars = b.relPath.includes("/cars/") ? 1 : 0;
    return aCars - bCars;
  });

  for (const f of allTextFiles) {
    const rawBuf = await fs.readFile(f.fullPath);
    if (batch.length > 0 && batchBytes + rawBuf.length > 3_200_000) {
      await flushBatch();
    }
    batch.push(
      JSON.stringify({
        key: "file",
        value: {
          content: rawBuf.toString("base64"),
          path: f.relPath,
          encoding: "base64",
        },
      }),
    );
    batchBytes += rawBuf.length;
  }
  await flushBatch();

  const subdomain = `${username}-${SPACE_SLUG}`.toLowerCase().replace(/[^a-z0-9-]+/g, "-");
  const staticDirectUrl = `https://${subdomain}.static.hf.space`;
  const spaceViewerUrl = `https://huggingface.co/spaces/${repoId}`;

  console.log("\n==========================================================");
  console.log("✅ ДЕПЛОЙНАТО УСПЕШНО НА HUGGING FACE (100% БЕЗПЛАТНО)!");
  console.log(`🌐 Директен адрес на студиото: ${staticDirectUrl}`);
  console.log(`🤗 Hugging Face Space адрес:   ${spaceViewerUrl}`);
  console.log("==========================================================");
}

main().catch((err) => {
  console.error("[hf-deploy] Deployment error:", err);
  process.exit(1);
});
