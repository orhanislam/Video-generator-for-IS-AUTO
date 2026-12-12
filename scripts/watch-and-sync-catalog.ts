#!/usr/bin/env npx tsx
/**
 * 24/7 Continuous Paginated "БЕЗ ШАТРА" Catalog Watcher & Native GitHub Pages (+ Cloud Mirror) Sync CLI.
 *
 * Usage:
 *   npx tsx scripts/watch-and-sync-catalog.ts                                    # Incremental check across ALL pages for new & updated БЕЗ ШАТРА cars
 *   npx tsx scripts/watch-and-sync-catalog.ts --full                             # Full rescan across ALL pages (1..31+) for all БЕЗ ШАТРА cars
 *   npx tsx scripts/watch-and-sync-catalog.ts --hydrate-from-cloud --deploy-github --deploy
 */
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { runCatalogWatchCycle } from "../src/server/watcher.js";
import { syncOutdoorCarPricesAndDates } from "../src/server/scraper.js";
import {
  DATA_DIR,
  ensureDataDirs,
  readInventory,
  readPersistedWatcherState,
  saveInventory,
  savePersistedWatcherState,
  saveScanDiagnostics,
} from "../src/server/storage.js";

const execFileAsync = promisify(execFile);
const DEFAULT_GITHUB_PAGES_BASE =
  process.env.GITHUB_PAGES_URL || "https://orhanislam.github.io/Video-generator-for-IS-AUTO";
const DEFAULT_HF_STATIC_BASE =
  process.env.HF_STATIC_SPACE_URL || "https://orhanislam-is-auto-varna-studio.static.hf.space";

async function tryLoadJsonFromLocalOrUrls(
  localPath: string | null,
  urls: string[],
): Promise<{ data: any; source: string } | null> {
  if (localPath) {
    try {
      const txt = await fs.readFile(localPath, "utf-8");
      const parsed = JSON.parse(txt);
      if (parsed) return { data: parsed, source: localPath };
    } catch {
      // Fall back to remote URLs
    }
  }
  for (const u of urls) {
    try {
      const res = await fetch(`${u}?t=${Date.now()}`, {
        signal: AbortSignal.timeout(15_000),
      });
      if (res.ok) {
        const parsed = await res.json();
        if (parsed) return { data: parsed, source: u };
      }
    } catch {
      // Try next URL
    }
  }
  return null;
}

async function hydrateFromCloudIfMissing(seedDir: string | null): Promise<void> {
  await ensureDataDirs();
  const inv = await readInventory();
  const watcher = await readPersistedWatcherState();

  const loaded = await tryLoadJsonFromLocalOrUrls(
    seedDir ? path.join(seedDir, "static-data", "bootstrap.json") : null,
    [
      `${DEFAULT_GITHUB_PAGES_BASE.replace(/\/+$/, "")}/static-data/bootstrap.json`,
      `${DEFAULT_HF_STATIC_BASE.replace(/\/+$/, "")}/static-data/bootstrap.json`,
    ],
  );
  if (Array.isArray(loaded?.data?.inventory) && loaded.data.inventory.length > 0) {
    const cloudCars = loaded.data.inventory;
    if (inv.length < cloudCars.length) {
      const byId = new Map<string, any>();
      for (const c of inv) byId.set(c.id, c);
      let added = 0;
      for (const c of cloudCars) {
        if (!byId.has(c.id)) {
          byId.set(c.id, c);
          added++;
        }
      }
      if (added > 0) {
        await saveInventory(Array.from(byId.values()));
        if (loaded.data.diagnostics && inv.length === 0) {
          await saveScanDiagnostics(loaded.data.diagnostics);
        }
        console.log(
          `[watch-sync] Hydrated +${added} existing cars (total ${byId.size}) from ${loaded.source}.`,
        );
      }
    }
  }

  const existingScreenedCount = Object.keys(watcher.screenedListings || {}).length;
  const loadedWs = await tryLoadJsonFromLocalOrUrls(
    seedDir ? path.join(seedDir, "static-data", "watcher-state.json") : null,
    [
      `${DEFAULT_GITHUB_PAGES_BASE.replace(/\/+$/, "")}/static-data/watcher-state.json`,
      `${DEFAULT_HF_STATIC_BASE.replace(/\/+$/, "")}/static-data/watcher-state.json`,
    ],
  );
  if (loadedWs?.data && typeof loadedWs.data === "object" && loadedWs.data.screenedListings) {
    const cloudScreened = loadedWs.data.screenedListings || {};
    const mergedScreened = {
      ...cloudScreened,
      ...(watcher.screenedListings || {}),
    };
    if (Object.keys(mergedScreened).length > existingScreenedCount || existingScreenedCount === 0) {
      await savePersistedWatcherState({
        ...watcher,
        ...loadedWs.data,
        screenedListings: mergedScreened,
      });
      console.log(
        `[watch-sync] Hydrated ${Object.keys(mergedScreened).length} screened listing records from ${loadedWs.source}.`,
      );
    }
  }
}

async function main() {
  const isFull = process.argv.includes("--full");
  const isPricesOnly = process.argv.includes("--sync-prices-only");
  const resetUnverified = process.argv.includes("--reset-unverified-prices");
  const shouldDeployHf = process.argv.includes("--deploy");
  const shouldDeployGithub =
    process.argv.includes("--deploy-github") ||
    (shouldDeployHf && process.env.GITHUB_ACTIONS === "true");
  const forceDeploy = process.argv.includes("--force-deploy");
  const shouldHydrate =
    process.argv.includes("--hydrate-from-cloud") || process.argv.includes("--hydrate-from-hf");
  const seedArg = process.argv.find((a) => a.startsWith("--seed-dir="));
  const seedDir = seedArg ? path.resolve(process.cwd(), seedArg.slice("--seed-dir=".length).trim()) : null;

  if (shouldHydrate) {
    await hydrateFromCloudIfMissing(seedDir);
  }

  if (isPricesOnly) {
    console.log(
      `[watch-sync] Running fast price & mobile.bg date sync (resetUnverified=${resetUnverified})...`,
    );
    const res = await syncOutdoorCarPricesAndDates({
      fetchExactTimeForRecent: true,
      resetUnverifiedPriceChanges: resetUnverified,
    });
    console.log(
      `[watch-sync] ✔ Matched ${res.matchedOutdoorCount} БЕЗ ШАТРА cars on isautovarna.bazar.bg | Confirmed price changes: ${res.priceChangedCars.length}`,
    );
    for (const pc of res.priceChangedCars) {
      console.log(
        `  💰 [${pc.car.id}] ${pc.car.title}: ${pc.previousPriceEur} € → ${pc.newPriceEur} € (${pc.deltaEur > 0 ? "+" : ""}${pc.deltaEur} €)`,
      );
    }
    if (shouldDeployGithub) {
      const ghArgs = ["scripts/deploy-github-pages.mjs", "--incremental", "--only-data", "--skip-tts"];
      if (seedDir) ghArgs.push(`--seed-dir=${seedDir}`);
      const { stdout, stderr } = await execFileAsync("node", ghArgs, {
        maxBuffer: 25 * 1024 * 1024,
      });
      if (stdout) console.log(stdout);
      if (stderr) console.error(stderr);
    }
    if (shouldDeployHf && (process.env.HF_TOKEN || "").trim()) {
      const deployArgs = ["scripts/deploy-hf-space.mjs", "--incremental", "--only-data", "--skip-tts"];
      const { stdout, stderr } = await execFileAsync("node", deployArgs, {
        maxBuffer: 25 * 1024 * 1024,
      });
      if (stdout) console.log(stdout);
      if (stderr) console.error(stderr);
    }
    return;
  }

  console.log(
    `[watch-sync] Starting ${isFull ? "FULL ALL-PAGES" : "INCREMENTAL NEW & UPDATED LISTINGS"} БЕЗ ШАТРА watch cycle...`,
  );

  let lastLoggedPage = -1;
  const result = await runCatalogWatchCycle({
    mode: isFull ? "full_all_pages" : "watch_new",
    strictNoTentOnly: true,
    trigger: "cli",
    onProgress: (msg, pct, meta) => {
      const p = meta?.currentPage ?? -1;
      if (p !== lastLoggedPage || pct === 100 || msg.includes("импортиране БЕЗ шатра")) {
        lastLoggedPage = p;
        console.log(`[watch-sync] [${String(pct).padStart(3)}%] ${msg}`);
      }
    },
  });

  if (!result.ok) {
    console.error(`[watch-sync] Cycle failed: ${result.error}`);
    process.exit(1);
  }

  const noTentTotal = result.cars.filter((c) => c.isOutdoorDaylight).length;
  console.log("----------------------------------------------------------");
  console.log(
    `[watch-sync] ✔ Done! Pages crawled: ${result.diagnostics?.pagesCrawled || 0}/${result.diagnostics?.totalPages || 0}`,
  );
  const priceChangedList = result.priceChangedCars || [];
  console.log(
    `[watch-sync] ✔ Newly imported / photo-updated БЕЗ ШАТРА: ${result.newlyImportedCars.length} | Price changes: ${priceChangedList.length} | Skipped под шатра: ${result.diagnostics?.skippedUnderTentCount || 0} | Total БЕЗ ШАТРА in inventory: ${noTentTotal}`,
  );
  if (result.newlyImportedCars.length > 0) {
    for (const c of result.newlyImportedCars) {
      console.log(`  + [${c.id}] ${c.title} (${c.priceText}) — ${c.outdoorSummary}`);
    }
  }
  if (priceChangedList.length > 0) {
    for (const pc of priceChangedList) {
      console.log(
        `  💰 [${pc.car.id}] ${pc.car.title}: ${pc.previousPriceEur} € → ${pc.newPriceEur} € (${pc.deltaEur > 0 ? "+" : ""}${pc.deltaEur} €)`,
      );
    }
  }
  console.log("----------------------------------------------------------");

  const changedCarIds = Array.from(
    new Set([
      ...result.newlyImportedCars.map((c) => c.id),
      ...priceChangedList.map((pc) => pc.car.id),
    ]),
  );

  // 1. Deploy directly to GitHub Pages (`gh-pages` branch -> https://orhanislam.github.io/Video-generator-for-IS-AUTO/)
  if (shouldDeployGithub) {
    const ghArgs = ["scripts/deploy-github-pages.mjs", "--incremental", "--only-data"];
    if (seedDir) ghArgs.push(`--seed-dir=${seedDir}`);
    if (changedCarIds.length === 0 && !forceDeploy && !isFull) {
      ghArgs.push("--skip-tts");
    } else if (!isFull && changedCarIds.length > 0) {
      ghArgs.push(`--changed-car-ids=${changedCarIds.join(",")}`);
    }
    console.log("[watch-sync] Publishing updated БЕЗ ШАТРА catalog & voice packs to GitHub Pages...");
    const { stdout, stderr } = await execFileAsync("node", ghArgs, {
      maxBuffer: 25 * 1024 * 1024,
    });
    if (stdout) console.log(stdout);
    if (stderr) console.error(stderr);
  }

  // 2. Optionally also mirror to Hugging Face Static Space if HF_TOKEN is configured
  if (shouldDeployHf) {
    const token = (process.env.HF_TOKEN || "").trim();
    if (!token) {
      console.log("[watch-sync] HF_TOKEN not set; skipping optional Hugging Face mirror sync.");
    } else if (changedCarIds.length === 0 && !forceDeploy && !isFull) {
      console.log(
        "[watch-sync] No newly imported cars or price changes; updating watcher & listing dates on HF mirror...",
      );
      await execFileAsync(
        "node",
        ["scripts/deploy-hf-space.mjs", "--incremental", "--only-data", "--skip-tts"],
        { maxBuffer: 25 * 1024 * 1024 },
      );
    } else {
      const deployArgs = ["scripts/deploy-hf-space.mjs", "--incremental", "--only-data"];
      if (!isFull && changedCarIds.length > 0) {
        deployArgs.push(`--changed-car-ids=${changedCarIds.join(",")}`);
      }
      console.log("[watch-sync] Syncing updated БЕЗ ШАТРА catalog & prices to HF mirror...");
      const { stdout, stderr } = await execFileAsync("node", deployArgs, {
        maxBuffer: 25 * 1024 * 1024,
      });
      if (stdout) console.log(stdout);
      if (stderr) console.error(stderr);
    }
  }

  await fs.mkdir(DATA_DIR, { recursive: true });
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error("[watch-sync] Fatal error:", err);
    process.exit(1);
  });
