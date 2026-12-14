import fs from "node:fs/promises";
import path from "node:path";
import { runAutopilotCycle } from "../src/server/autopilot.js";
import { readInventory, saveAutopilotConfig, writeInventory } from "../src/server/storage.js";
import { publishCompletedServerJobToVault } from "./run-cloud-render-job.js";

function parseArg(flag: string): string {
  const prefix = `--${flag}=`;
  const match = process.argv.find((a) => a.startsWith(prefix));
  return match ? match.slice(prefix.length).trim() : "";
}

async function seedInventoryFromGhPagesIfEmpty(seedDir: string): Promise<void> {
  if (!seedDir) return;
  const current = await readInventory();
  if (current.length > 0) return;
  try {
    const bootRaw = await fs.readFile(
      path.join(seedDir, "static-data", "bootstrap.json"),
      "utf-8",
    );
    const boot = JSON.parse(bootRaw);
    if (Array.isArray(boot?.inventory) && boot.inventory.length > 0) {
      await writeInventory(boot.inventory);
      console.log(
        `[autopilot-cli] Хидратирани ${boot.inventory.length} автомобила от gh-pages каталога.`,
      );
    }
  } catch {}
}

async function main() {
  const seedDir = parseArg("seed-dir");
  const vaultDir = parseArg("vault-dir");

  await seedInventoryFromGhPagesIfEmpty(seedDir);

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

  if (vaultDir && res.renderedJobs.length > 0) {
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
  }

  if (!res.ok) process.exit(1);
}

main().catch((err) => {
  console.error("[autopilot-cli] Fatal:", err);
  process.exit(1);
});
