#!/usr/bin/env tsx
/**
 * CLI tool to sync TikTok & TikTok Studio analytics for @isauto.varna
 * into `data/tiktok-analytics.json` and `public/static-data/tiktok-analytics.json`.
 *
 * Usage:
 *   npx tsx scripts/sync-tiktok-analytics.ts [--handle=isauto.varna] [--max=60]
 */
import { syncTikTokAccountAnalytics } from "../src/server/tiktok-analytics.js";
import { computeTikTokAnalyticsSummary } from "../src/shared/isauto-bot-engine.js";

async function main() {
  const handleArg = process.argv.find((a) => a.startsWith("--handle="));
  const maxArg = process.argv.find((a) => a.startsWith("--max="));
  const handle = handleArg ? handleArg.slice("--handle=".length) : "isauto.varna";
  const maxVideos = maxArg ? Number(maxArg.slice("--max=".length)) : 60;

  console.log(`[tiktok-sync] Syncing @${handle} (max ${maxVideos} videos)...`);
  const snapshot = await syncTikTokAccountAnalytics({
    handle,
    maxVideos,
    writePublicSeed: true,
  });

  const summary = computeTikTokAnalyticsSummary(snapshot);
  console.log(
    `[tiktok-sync] ✔ Saved ${snapshot.videos.length} videos for @${snapshot.overview.handle} (source: ${snapshot.overview.source}, studioWatchTime=${snapshot.overview.studioWatchTimeAvailable})`,
  );
  if (summary) {
    console.log(
      `[tiktok-sync]   Avg views: ${summary.avgViews.toLocaleString("en-US")} | Top video: ${summary.topByViews[0]?.views.toLocaleString("en-US")} views`,
    );
  }
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error("[tiktok-sync] Error:", err?.message || err);
    process.exit(1);
  });
