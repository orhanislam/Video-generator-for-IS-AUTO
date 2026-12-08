import { runAutopilotCycle } from "../src/server/autopilot.js";
import { saveAutopilotConfig } from "../src/server/storage.js";

async function main() {
  if (process.env.UPLOAD_POST_API_KEY) {
    await saveAutopilotConfig({
      enabled: true,
      uploadPostEnabled: true,
      uploadPostApiKey: process.env.UPLOAD_POST_API_KEY,
      uploadPostUser: process.env.UPLOAD_POST_USER || "isautovarna",
    });
  }

  console.log("[autopilot-cli] Starting IS AUTO Varna Autopilot cycle...");
  const res = await runAutopilotCycle({
    isManualTrigger: true,
    onEvent: (msg) => console.log("[autopilot-cli]", msg),
  });
  console.log("[autopilot-cli] Result:", res.message);
  if (!res.ok) process.exit(1);
}

main().catch((err) => {
  console.error("[autopilot-cli] Fatal:", err);
  process.exit(1);
});
