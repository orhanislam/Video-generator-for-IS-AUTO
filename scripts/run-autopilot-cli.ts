import fs from "node:fs/promises";
import path from "node:path";
import { runAutopilotCycle } from "../src/server/autopilot.js";
import {
  readInventory,
  readPersistedWatcherState,
  readPublishedLedger,
  saveAutopilotConfig,
  saveInventory,
  savePersistedWatcherState,
  savePublishedLedger,
} from "../src/server/storage.js";
import { publishCompletedServerJobToVault } from "./run-cloud-render-job.js";

function parseArg(flag: string): string {
  const prefix = `--${flag}=`;
  const match = process.argv.find((a) => a.startsWith(prefix));
  return match ? match.slice(prefix.length).trim() : "";
}

async function seedInventoryAndWatcherFromGhPagesIfEmpty(seedDir: string): Promise<void> {
  if (!seedDir) return;
  const current = await readInventory();
  if (current.length === 0) {
    try {
      const bootRaw = await fs.readFile(
        path.join(seedDir, "static-data", "bootstrap.json"),
        "utf-8",
      );
      const boot = JSON.parse(bootRaw);
      if (Array.isArray(boot?.inventory) && boot.inventory.length > 0) {
        await saveInventory(boot.inventory);
        console.log(
          `[autopilot-cli] Хидратирани ${boot.inventory.length} автомобила от gh-pages каталога.`,
        );
      }
    } catch {}
  }

  try {
    const curWatcher = await readPersistedWatcherState();
    const curScreenedCount = Object.keys(curWatcher.screenedListings || {}).length;
    if (curScreenedCount === 0) {
      const wRaw = await fs.readFile(
        path.join(seedDir, "static-data", "watcher-state.json"),
        "utf-8",
      );
      const seedWatcher = JSON.parse(wRaw);
      const seedCount = Object.keys(seedWatcher?.screenedListings || {}).length;
      if (seedWatcher && seedCount > 0) {
        await savePersistedWatcherState({
          ...curWatcher,
          ...seedWatcher,
          config: { ...curWatcher.config, ...(seedWatcher.config || {}) },
          screenedListings: seedWatcher.screenedListings,
        });
        console.log(
          `[autopilot-cli] Хидратиран watcher-state.json с ${seedCount} кеширани обяви (избягва пълен CLIP ре-скан).`,
        );
      }
    }
  } catch {}
}

async function hydrateLedgerFromVaultIfPresent(vaultDir: string): Promise<void> {
  if (!vaultDir) return;
  const vaultLedgerPath = path.join(path.resolve(vaultDir), "autopilot-ledger.json");
  try {
    const raw = await fs.readFile(vaultLedgerPath, "utf-8");
    const vaultLedger = JSON.parse(raw);
    if (!Array.isArray(vaultLedger) || vaultLedger.length === 0) return;
    const localLedger = await readPublishedLedger();
    const mergedByKey = new Map<string, (typeof localLedger)[number]>();
    for (const rec of [...vaultLedger, ...localLedger]) {
      if (!rec || typeof rec !== "object") continue;
      const key = String(rec.requestId || rec.carId || rec.videoSha256 || "");
      if (!key) continue;
      const prev = mergedByKey.get(key);
      if (!prev || (rec.publishedAt || 0) >= (prev.publishedAt || 0)) {
        mergedByKey.set(key, rec);
      }
    }
    const merged = Array.from(mergedByKey.values()).sort(
      (a, b) => (b.publishedAt || 0) - (a.publishedAt || 0),
    );
    await savePublishedLedger(merged);
    console.log(
      `[autopilot-cli] Синхронизиран anti-duplicate ledger с ${merged.length} записа от cloud-renders-vault.`,
    );
  } catch {}
}

async function mirrorLedgerToVault(vaultDir: string): Promise<void> {
  if (!vaultDir) return;
  try {
    const resolvedVault = path.resolve(vaultDir);
    await fs.mkdir(resolvedVault, { recursive: true });
    const ledger = await readPublishedLedger();
    if (ledger.length > 0) {
      await fs.writeFile(
        path.join(resolvedVault, "autopilot-ledger.json"),
        JSON.stringify(ledger.slice(0, 500), null, 2),
        "utf-8",
      );
    }
  } catch {}
}

async function main() {
  const seedDir = parseArg("seed-dir");
  const vaultDir = parseArg("vault-dir");

  await seedInventoryAndWatcherFromGhPagesIfEmpty(seedDir);
  await hydrateLedgerFromVaultIfPresent(vaultDir);

  await saveAutopilotConfig({
    enabled: true,
    ...(process.env.UPLOAD_POST_API_KEY
      ? {
          uploadPostEnabled: true,
          uploadPostApiKey: process.env.UPLOAD_POST_API_KEY,
          uploadPostUser: process.env.UPLOAD_POST_USER || "isautovarna",
        }
      : {}),
  });

  console.log("[autopilot-cli] Starting IS AUTO Varna 60 FPS Autopilot cycle...");
  const res = await runAutopilotCycle({
    isManualTrigger: true,
    onEvent: (msg) => console.log("[autopilot-cli]", msg),
  });
  console.log("[autopilot-cli] Result:", res.message);

  if (vaultDir) {
    const resolvedVault = path.resolve(vaultDir);
    for (const job of res.renderedJobs) {
      if (job.status === "completed" && job.videoFilePath) {
        await publishCompletedServerJobToVault({
          completedJob: job,
          vaultDir: resolvedVault,
          targetFps: job.fps || 60,
        });
      }
    }
    await mirrorLedgerToVault(vaultDir);
  }

  if (!res.ok) process.exit(1);
}

main().catch((err) => {
  console.error("[autopilot-cli] Fatal:", err);
  process.exit(1);
});
