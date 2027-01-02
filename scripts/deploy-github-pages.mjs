#!/usr/bin/env node
/**
 * Native GitHub Pages Builder & Zero-Bloat Single-Commit `gh-pages` Deployer.
 *
 * Packages the production Vite Web Studio (`dist/` with `base: "./"`, `.nojekyll`, and `404.html` SPA fallback)
 * together with `static-data/bootstrap.json`, `static-data/watcher-state.json`, and `static-data/cars/<carId>.json`
 * (high-clarity 860x645 JPEGs + studio BorislavNeural Bulgarian TTS voice packs), then publishes a single-commit
 * orphan `gh-pages` branch to GitHub so `https://orhanislam.github.io/Video-generator-for-IS-AUTO/` updates
 * automatically every 30 minutes with zero git history bloat!
 */
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const DEFAULT_GITHUB_PAGES_BASE =
  process.env.GITHUB_PAGES_URL || "https://orhanislam.github.io/Video-generator-for-IS-AUTO";

async function pathExists(p) {
  try {
    await fs.access(p);
    return true;
  } catch {
    return false;
  }
}

async function resolveGitOriginAndAuthEnv(cwd, tmpDirForAskpass) {
  const { stdout } = await execFileAsync("git", ["remote", "get-url", "origin"], { cwd });
  const rawUrl = stdout.trim();
  const pat = (process.env.GITHUB_TOKEN || process.env.GH_TOKEN || process.env.NUR_GITHUB_PAT || "").trim();
  if (pat && rawUrl.startsWith("https://github.com/") && process.env.GITHUB_ACTIONS === "true") {
    const askpassScript = path.join(tmpDirForAskpass, `git-askpass-${process.pid}.sh`);
    await fs.writeFile(
      askpassScript,
      "#!/bin/sh\ncase \"$1\" in\n  *Username*) printf '%s\\n' 'x-access-token' ;;\n  *) printf '%s\\n' \"$ISAUTO_GIT_PAT\" ;;\nesac\n",
      { mode: 0o700 },
    );
    return {
      url: rawUrl,
      env: {
        ...process.env,
        GIT_ASKPASS: askpassScript,
        GIT_TERMINAL_PROMPT: "0",
        ISAUTO_GIT_PAT: pat,
      },
    };
  }
  return { url: rawUrl, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } };
}

function redactTokenInError(err) {
  const pat = (process.env.GITHUB_TOKEN || process.env.GH_TOKEN || process.env.NUR_GITHUB_PAT || "").trim();
  const msg = err instanceof Error ? err.stack || err.message : String(err);
  if (!pat) return msg;
  return msg.split(pat).join("***REDACTED***");
}

async function seedExistingGhPagesInto(seedOutDir, repoCwd, tmpRoot) {
  // 1. Check if caller provided --seed-dir=<dir> (e.g. from actions/checkout of gh-pages)
  const seedArg = process.argv.find((a) => a.startsWith("--seed-dir="));
  if (seedArg) {
    const customDir = path.resolve(repoCwd, seedArg.slice("--seed-dir=".length).trim());
    if (await pathExists(customDir)) {
      console.log(`[gh-pages] Using local seed directory: ${customDir}`);
      return customDir;
    }
  }

  // 2. Try shallow-cloning `gh-pages` branch from origin (`--depth=1`)
  const { url: originUrl, env: gitEnv } = await resolveGitOriginAndAuthEnv(repoCwd, tmpRoot);
  try {
    await execFileAsync(
      "git",
      ["clone", "--branch", "gh-pages", "--single-branch", "--depth", "1", originUrl, seedOutDir],
      { cwd: repoCwd, env: gitEnv, timeout: 60_000 },
    );
    await fs.rm(path.join(seedOutDir, ".git"), { recursive: true, force: true }).catch(() => {});
    console.log("[gh-pages] Hydrated existing gh-pages branch (--depth=1) for fast incremental update.");
    return seedOutDir;
  } catch {
    console.log("[gh-pages] No existing gh-pages branch on origin yet (initial GitHub Pages bootstrap).");
    return null;
  }
}

async function carHasAllLocalPhotoFiles(car) {
  const photos = Array.isArray(car?.photos) ? car.photos : [];
  if (photos.length === 0) return false;
  for (const p of photos) {
    if (!p?.localCachePath || !(await pathExists(p.localCachePath))) {
      return false;
    }
  }
  return true;
}

async function hydrateRemoteCarBundlesIfNeeded(activeCars, staticCarsDir, seedCarsDir, changedCarIds) {
  const missingCars = [];
  for (const car of activeCars) {
    // Only skip hydrating the existing photo/TTS bundle when this car is marked changed AND
    // every photo has a fresh localCachePath file on disk (price-only changes have NO localCachePath!)
    if (changedCarIds && changedCarIds.has(car.id) && (await carHasAllLocalPhotoFiles(car))) {
      continue;
    }
    const targetFile = path.join(staticCarsDir, `${car.id}.json`);
    if (await pathExists(targetFile)) continue;

    if (seedCarsDir) {
      const seedFile = path.join(seedCarsDir, `${car.id}.json`);
      if (await pathExists(seedFile)) {
        await fs.copyFile(seedFile, targetFile);
        continue;
      }
    }
    missingCars.push(car.id);
  }

  if (missingCars.length === 0) return;

  console.log(
    `[gh-pages] Hydrating ${missingCars.length} pre-built car photo/TTS bundles from GitHub Pages cache...`,
  );
  let idx = 0;
  let hydratedCount = 0;
  const bases = [DEFAULT_GITHUB_PAGES_BASE];

  const workers = Array.from({ length: Math.min(12, missingCars.length) }, async () => {
    while (true) {
      const cur = idx++;
      if (cur >= missingCars.length) break;
      const carId = missingCars[cur];
      const targetFile = path.join(staticCarsDir, `${carId}.json`);
      for (const base of bases) {
        try {
          const res = await fetch(
            `${base.replace(/\/+$/, "")}/static-data/cars/${encodeURIComponent(carId)}.json`,
            { signal: AbortSignal.timeout(15_000) },
          );
          if (res.ok) {
            const text = await res.text();
            if (text.startsWith("{") && text.length > 50) {
              await fs.writeFile(targetFile, text, "utf-8");
              hydratedCount++;
              break;
            }
          }
        } catch {
          // Try next base
        }
      }
    }
  });
  await Promise.all(workers);
  console.log(`[gh-pages]   ✔ Hydrated ${hydratedCount}/${missingCars.length} existing car bundles.`);
}

async function main() {
  const repoCwd = process.cwd();
  const isIncremental = process.argv.includes("--incremental");
  const isOnlyData = process.argv.includes("--only-data");
  const isOnlyUi = process.argv.includes("--only-ui");
  const skipPush = process.argv.includes("--no-push");
  const skipTts = process.argv.includes("--skip-tts");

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

  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), "isauto-gh-pages-"));

  try {
    const seedDir = await seedExistingGhPagesInto(path.join(tmpRoot, "seed"), repoCwd, tmpRoot);
    const seedCarsDir = seedDir ? path.join(seedDir, "static-data", "cars") : null;
    const distDir = path.resolve(repoCwd, "dist");

    // 1. Build UI (`dist/`) or reuse UI files from `seedDir` when `--only-data` is passed
    if (!isOnlyData || !seedDir || !(await pathExists(path.join(seedDir, "index.html")))) {
      await fs.rm(distDir, { recursive: true, force: true }).catch(() => {});
      console.log("[gh-pages] Building production Vite Web Studio bundle (base: './')...");
      await execFileAsync("npm", ["run", "build"], { cwd: repoCwd });
    } else {
      await fs.rm(distDir, { recursive: true, force: true }).catch(() => {});
      await fs.mkdir(distDir, { recursive: true });
      const entries = await fs.readdir(seedDir);
      for (const name of entries) {
        if (name === "static-data" || name === ".git") continue;
        await fs.cp(path.join(seedDir, name), path.join(distDir, name), { recursive: true });
      }
      console.log("[gh-pages] Reused existing built UI assets from gh-pages (--only-data).");
    }

    // Ensure GitHub Pages serves everything raw without Jekyll filtering and supports SPA fallback
    await fs.writeFile(path.join(distDir, ".nojekyll"), "", "utf-8");
    const indexHtmlPath = path.join(distDir, "index.html");
    if (await pathExists(indexHtmlPath)) {
      await fs.copyFile(indexHtmlPath, path.join(distDir, "404.html"));
    }

    const staticDataDir = path.join(distDir, "static-data");
    const staticCarsDir = path.join(staticDataDir, "cars");

    if (isOnlyUi && seedDir && (await pathExists(path.join(seedDir, "static-data")))) {
      await fs.rm(staticDataDir, { recursive: true, force: true }).catch(() => {});
      await fs.cp(path.join(seedDir, "static-data"), staticDataDir, { recursive: true });
      // Ensure freshest tiktok-analytics.json from data/ or public/static-data/ is included
      const dataTt = path.resolve(repoCwd, "data", "tiktok-analytics.json");
      const pubTt = path.resolve(repoCwd, "public", "static-data", "tiktok-analytics.json");
      if (await pathExists(dataTt)) {
        await fs.copyFile(dataTt, path.join(staticDataDir, "tiktok-analytics.json"));
      } else if (await pathExists(pubTt) && !(await pathExists(path.join(staticDataDir, "tiktok-analytics.json")))) {
        await fs.copyFile(pubTt, path.join(staticDataDir, "tiktok-analytics.json"));
      }
      console.log("[gh-pages] Preserved existing static-data/ catalog (--only-ui).");
    } else if (!isOnlyUi) {
      await fs.rm(staticDataDir, { recursive: true, force: true }).catch(() => {});
      await fs.mkdir(staticCarsDir, { recursive: true });

      const { default: sharp } = await import("sharp");

      // 2. Pre-synthesize Bulgarian BorislavNeural TTS MP3 packs for new/changed БЕЗ ШАТРА cars
      if (!skipTts) {
        console.log("[gh-pages] Pre-synthesizing Bulgarian BorislavNeural TTS voiceover packs...");
        const ttsArgs = ["scripts/build-static-tts-pack.ts"];
        if (seedDir) {
          ttsArgs.push(`--seed-dir=${seedDir}`);
        }
        if (isIncremental && changedCarIds && changedCarIds.size > 0) {
          ttsArgs.push(`--only-car-ids=${Array.from(changedCarIds).join(",")}`);
        }
        await execFileAsync("./node_modules/.bin/tsx", ttsArgs, {
          cwd: repoCwd,
          maxBuffer: 25 * 1024 * 1024,
        });
      }

      const dataDir = path.resolve(repoCwd, "data");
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

      // Copy or hydrate already-built unchanged car bundles first
      if (isIncremental) {
        await hydrateRemoteCarBundlesIfNeeded(rawInv, staticCarsDir, seedCarsDir, changedCarIds);
      } else if (seedCarsDir) {
        await hydrateRemoteCarBundlesIfNeeded(rawInv, staticCarsDir, seedCarsDir, changedCarIds);
      } else {
        await hydrateRemoteCarBundlesIfNeeded(rawInv, staticCarsDir, null, changedCarIds);
      }

      const exportedCars = [];
      for (const car of rawInv) {
        const targetBundlePath = path.join(staticCarsDir, `${car.id}.json`);
        const hasHydratedBundle = await pathExists(targetBundlePath);
        const shouldBuildCarBundle =
          !hasHydratedBundle ||
          !isIncremental ||
          Boolean(changedCarIds && changedCarIds.has(car.id));

        let existingBundleObj = null;
        if (hasHydratedBundle) {
          try {
            existingBundleObj = JSON.parse(await fs.readFile(targetBundlePath, "utf-8"));
          } catch {
            existingBundleObj = null;
          }
        }

        const activePhotoIds = new Set((car.photos || []).map((p) => p?.id).filter(Boolean));
        const carPhotoPack = {};
        for (const [pid, dataUrl] of Object.entries(existingBundleObj?.photos || {})) {
          if (activePhotoIds.has(pid) && typeof dataUrl === "string") {
            carPhotoPack[pid] = dataUrl;
          }
        }
        const newPhotos = [];
        const heroPhoto =
          (car.photos || []).find((p) => p.zone === "exterior" && !p.excluded) ||
          (car.photos || [])[0];

        for (const p of car.photos || []) {
          let heroDataUrl = p.localPreviewUrl || p.url;
          if (p.localCachePath && (await pathExists(p.localCachePath))) {
            try {
              if (shouldBuildCarBundle || !carPhotoPack[p.id] || (heroPhoto && p.id === heroPhoto.id)) {
                const srcBuf = await fs.readFile(p.localCachePath);
                if (shouldBuildCarBundle || !carPhotoPack[p.id]) {
                  const hiBuf = await sharp(srcBuf)
                    .resize({ width: 860, height: 645, fit: "inside", withoutEnlargement: true })
                    .jpeg({ quality: 76, mozjpeg: true })
                    .toBuffer();
                  carPhotoPack[p.id] = `data:image/jpeg;base64,${hiBuf.toString("base64")}`;
                }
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
          } else if (heroPhoto && p.id === heroPhoto.id && !String(heroDataUrl).startsWith("data:")) {
            // If hydrated from cloud bootstrap.json where localPreviewUrl was already base64, keep it;
            // otherwise derive compact card cover from hydrated carPhotoPack if available
            if (carPhotoPack[p.id]?.startsWith("data:image/")) {
              try {
                const b64Part = carPhotoPack[p.id].split(",")[1];
                if (b64Part) {
                  const cardBuf = await sharp(Buffer.from(b64Part, "base64"))
                    .resize({ width: 420, height: 280, fit: "cover" })
                    .jpeg({ quality: 66, mozjpeg: true })
                    .toBuffer();
                  heroDataUrl = `data:image/jpeg;base64,${cardBuf.toString("base64")}`;
                }
              } catch {}
            }
          }

          newPhotos.push({
            ...p,
            localCachePath: undefined,
            localPreviewUrl: heroPhoto && p.id === heroPhoto.id ? heroDataUrl : p.url,
          });
        }

        const rawExistingTts = existingBundleObj?.tts || {};
        const cleanedExistingTts = {};
        for (const [k, v] of Object.entries(rawExistingTts)) {
          if (!/метал(?:ическ[аои]|ик|н[аои])\s+боя/iu.test(k)) {
            cleanedExistingTts[k] = v;
          }
        }
        const mergedTts = {
          ...cleanedExistingTts,
          ...(carTtsPacks[car.id] || {}),
        };

        if (
          shouldBuildCarBundle ||
          !hasHydratedBundle ||
          Object.keys(carTtsPacks[car.id] || {}).length > 0 ||
          Object.keys(cleanedExistingTts).length !== Object.keys(rawExistingTts).length
        ) {
          await fs.writeFile(
            targetBundlePath,
            JSON.stringify({
              photos: carPhotoPack,
              tts: mergedTts,
            }),
            "utf-8",
          );
        }

        exportedCars.push({ ...car, photos: newPhotos });
      }

      const screenedValues = Object.values(rawWatcherPersisted?.screenedListings || {});
      const outdoorCount = exportedCars.filter((c) => c.isOutdoorDaylight).length;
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
          `Синхронизирани ${outdoorCount} коли БЕЗ шатра (GitHub 24/7 Auto-Sync).`,
        lastCheckedAt: rawWatcherPersisted?.lastCheckedAt || rawDiag?.finishedAt || Date.now(),
        lastCheckedSofia: rawWatcherPersisted?.lastCheckedSofia || undefined,
        nextCheckAt: rawWatcherPersisted?.nextCheckAt || undefined,
        totalScreenedCached: screenedValues.length,
        totalNoTentKnown: Math.max(outdoorCount, screenedValues.filter((r) => r.isNoTent).length),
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
          geminiTextModel: "auto_pro",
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

      if (rawWatcherPersisted) {
        await fs.writeFile(
          path.join(staticDataDir, "watcher-state.json"),
          JSON.stringify(rawWatcherPersisted),
          "utf-8",
        );
      }

      // Preserve or copy TikTok analytics snapshot for IS AUTO AI Bot
      const ttCandidates = [
        path.join(dataDir, "tiktok-analytics.json"),
        path.resolve(repoCwd, "public", "static-data", "tiktok-analytics.json"),
        seedDir ? path.join(seedDir, "static-data", "tiktok-analytics.json") : "",
      ].filter(Boolean);
      for (const cand of ttCandidates) {
        if (await pathExists(cand)) {
          await fs.copyFile(cand, path.join(staticDataDir, "tiktok-analytics.json"));
          break;
        }
      }

      console.log(
        `[gh-pages] ✔ Packaged ${exportedCars.length} cars (${outdoorCount} БЕЗ шатра) into dist/static-data/.`,
      );
    }

    if (skipPush) {
      console.log("[gh-pages] --no-push specified; dist/ is ready locally.");
      return;
    }

    // 3. Publish `dist/` as a single-commit orphan `gh-pages` branch (zero history bloat!)
    const publishGitDir = path.join(tmpRoot, "publish");
    await fs.cp(distDir, publishGitDir, { recursive: true });
    const { url: pushUrl, env: gitEnv } = await resolveGitOriginAndAuthEnv(repoCwd, tmpRoot);

    await execFileAsync("git", ["init", "-b", "gh-pages"], { cwd: publishGitDir });
    await execFileAsync("git", ["config", "user.name", "IS AUTO GitHub Sync Bot"], {
      cwd: publishGitDir,
    });
    await execFileAsync("git", ["config", "user.email", "actions@github.com"], {
      cwd: publishGitDir,
    });
    await execFileAsync("git", ["add", "-A"], { cwd: publishGitDir });
    await execFileAsync(
      "git",
      ["commit", "-m", `Deploy IS AUTO Varna Studio & Catalog (${new Date().toISOString()})`],
      { cwd: publishGitDir, maxBuffer: 25 * 1024 * 1024 },
    );
    console.log("[gh-pages] Pushing single-commit orphan branch to origin/gh-pages...");
    await execFileAsync("git", ["push", "--force", pushUrl, "gh-pages:gh-pages"], {
      cwd: publishGitDir,
      env: gitEnv,
      timeout: 180_000,
      maxBuffer: 25 * 1024 * 1024,
    });

    console.log("\n==========================================================");
    console.log("✅ ДЕПЛОЙНАТО УСПЕШНО В GITHUB PAGES!");
    console.log(`🌐 GitHub адрес на студиото: ${DEFAULT_GITHUB_PAGES_BASE}/`);
    console.log("==========================================================");
  } finally {
    await fs.rm(tmpRoot, { recursive: true, force: true }).catch(() => {});
  }
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error("[gh-pages] Deployment error:", redactTokenInError(err));
    process.exit(1);
  });
