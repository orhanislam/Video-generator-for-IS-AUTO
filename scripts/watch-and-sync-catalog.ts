#!/usr/bin/env npx tsx
/**
 * 24/7 Continuous Paginated "БЕЗ ШАТРА" Catalog Watcher & Cloud Sync CLI.
 *
 * Usage:
 *   npx tsx scripts/watch-and-sync-catalog.ts                   # Incremental check across ALL pages for new БЕЗ ШАТРА cars
 *   npx tsx scripts/watch-and-sync-catalog.ts --full            # Full rescan across ALL pages (1..31+) for all БЕЗ ШАТРА cars
 *   npx tsx scripts/watch-and-sync-catalog.ts --hydrate-from-hf --deploy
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
const DEFAULT_HF_STATIC_BASE =
  process.env.HF_STATIC_SPACE_URL || "https://orhanislam-is-auto-varna-studio.static.hf.space";

async function hydrateFromHfIfMissing(): Promise<void> {
  await ensureDataDirs();
  const inv = await readInventory();
  const watcher = await readPersistedWatcherState();

  if (inv.length === 0) {
    try {
      const bootRes = await fetch(
        `${DEFAULT_HF_STATIC_BASE}/static-data/bootstrap.json?t=${Date.now()}`,
        { signal: AbortSignal.timeout(15_000) },
      );
      if (bootRes.ok) {
        const boot = (await bootRes.json()) as any;
        if (Array.isArray(boot?.inventory) && boot.inventory.length > 0) {
          await saveInventory(boot.inventory);
          if (boot.diagnostics) {
            await saveScanDiagnostics(boot.diagnostics);
          }
          console.log(
            `[watch-sync] Hydrated ${boot.inventory.length} existing cars from live HF Space.`,
          );
        }
      }
    } catch (err) {
      console.warn("[watch-sync] Could not hydrate bootstrap.json from HF Space:", err);
    }
  }

  if (Object.keys(watcher.screenedListings || {}).length === 0) {
    try {
      const wsRes = await fetch(
        `${DEFAULT_HF_STATIC_BASE}/static-data/watcher-state.json?t=${Date.now()}`,
        { signal: AbortSignal.timeout(15_000) },
      );
      if (wsRes.ok) {
        const ws = (await wsRes.json()) as any;
        if (ws && typeof ws === "object" && ws.screenedListings) {
          await savePersistedWatcherState({
            ...watcher,
            ...ws,
          });
          console.log(
            `[watch-sync] Hydrated ${Object.keys(ws.screenedListings).length} screened listing records from live HF Space.`,
          );
        }
      }
    } catch (err) {
      console.warn("[watch-sync] Could not hydrate watcher-state.json from HF Space:", err);
    }
  }
}

async function main() {
  const isFull = process.argv.includes("--full");
  const isPricesOnly = process.argv.includes("--sync-prices-only");
  const resetUnverified = process.argv.includes("--reset-unverified-prices");
  const shouldDeploy = process.argv.includes("--deploy");
  const forceDeploy = process.argv.includes("--force-deploy");
  const shouldHydrate = process.argv.includes("--hydrate-from-hf");

  if (shouldHydrate) {
    await hydrateFromHfIfMissing();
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
    if (shouldDeploy) {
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
    `[watch-sync] Starting ${isFull ? "FULL ALL-PAGES" : "INCREMENTAL NEW-LISTINGS"} БЕЗ ШАТРА watch cycle...`,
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
    `[watch-sync] ✔ Newly imported БЕЗ ШАТРА: ${result.newlyImportedCars.length} | Price changes: ${priceChangedList.length} | Skipped под шатра: ${result.diagnostics?.skippedUnderTentCount || 0} | Total БЕЗ ШАТРА in inventory: ${noTentTotal}`,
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

  if (shouldDeploy) {
    const token = (process.env.HF_TOKEN || "").trim();
    if (!token) {
      console.log("[watch-sync] HF_TOKEN not set; skipping Hugging Face Space cloud sync.");
      return;
    }

    const changedCarIds = Array.from(
      new Set([
        ...result.newlyImportedCars.map((c) => c.id),
        ...priceChangedList.map((pc) => pc.car.id),
      ]),
    );

    if (changedCarIds.length === 0 && !forceDeploy && !isFull) {
      console.log(
        "[watch-sync] No newly imported cars or price changes; updating watcher & listing dates on HF Space...",
      );
      await execFileAsync(
        "node",
        ["scripts/deploy-hf-space.mjs", "--incremental", "--only-data", "--skip-tts"],
        { maxBuffer: 25 * 1024 * 1024 },
      );
      return;
    }

    const deployArgs = ["scripts/deploy-hf-space.mjs", "--incremental", "--only-data"];
    if (!isFull && changedCarIds.length > 0) {
      deployArgs.push(`--changed-car-ids=${changedCarIds.join(",")}`);
    }

    console.log(`[watch-sync] Syncing updated БЕЗ ШАТРА catalog & prices to Hugging Face Space...`);
    const { stdout, stderr } = await execFileAsync("node", deployArgs, {
      maxBuffer: 25 * 1024 * 1024,
    });
    if (stdout) console.log(stdout);
    if (stderr) console.error(stderr);
  }

  // Ensure data dir exists cleanly
  await fs.mkdir(DATA_DIR, { recursive: true });
}

main().catch((err) => {
  console.error("[watch-sync] Fatal error:", err);
  process.exit(1);
});
