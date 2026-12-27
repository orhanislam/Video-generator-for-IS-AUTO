#!/usr/bin/env node
import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");
const testsDir = path.join(repoRoot, "src", "server", "__tests__");

/**
 * Suites that perform multi-pass 1080p/60fps FFmpeg video encoding & pixel-by-pixel video frame audits.
 * Included in `--full` (`npm run test:all`), skipped in `--fast` (`npm run test:unit`).
 */
const HEAVY_FFMPEG_SUITES = new Set([
  "audio-video-sync-e2e.test.ts",
  "background-and-4pct-safari-close.test.ts",
  "cinema-pro-fx.test.ts",
  "cinema-reel-quality.test.ts",
  "fps60-hdr-demux-and-24x7-cloud-render.test.ts",
  "full-video-vision-audio-grade-and-hud.test.ts",
  "iphone-safari-hdr-and-audio-e2e.test.ts",
  "pass2-audit-fixes.test.ts",
  "photo-studio-pro.test.ts",
  "presenter-video.test.ts",
  "pro-clip-director-upgrade.test.ts",
  "subtitle-sync.test.ts",
  "super-pro-stabilizer.test.ts",
]);

/**
 * Suites that scrape live external websites (`isautovarna.bazar.bg` / `mobistatic4.focus.bg`).
 * Run only when `--live` is passed explicitly.
 */
const LIVE_NETWORK_SUITES = new Set(["studio-pipeline.test.ts"]);

/**
 * Suites that mutate shared files inside `data/` (`settings.json`, `jobs.json`, `inventory.json`, etc.)
 * and therefore execute serially after parallel pure suites finish.
 */
const SERIAL_DATA_DIR_SUITES = new Set([
  "critical-fixes.test.ts",
  "mega-media-demux-mux-stabilizer-and-backend.test.ts",
  "studio-pipeline.test.ts",
]);

function parseArgs(argv) {
  let mode = "fast";
  let includeLive = false;
  let filter = "";
  let concurrency = Math.max(2, Math.min(4, os.cpus().length));

  for (const arg of argv) {
    if (arg === "--full" || arg === "--all") mode = "full";
    else if (arg === "--fast" || arg === "--unit") mode = "fast";
    else if (arg === "--live") includeLive = true;
    else if (arg.startsWith("--filter=")) filter = arg.slice("--filter=".length).trim();
    else if (arg.startsWith("--concurrency=")) {
      const n = Number.parseInt(arg.slice("--concurrency=".length), 10);
      if (Number.isFinite(n) && n >= 1 && n <= 16) concurrency = n;
    }
  }
  return { mode, includeLive, filter, concurrency };
}

function runSingleSuite(fileName, timeoutMs) {
  const relPath = path.join("src", "server", "__tests__", fileName);
  const tsxBin = path.join(repoRoot, "node_modules", ".bin", "tsx");
  const startedAt = Date.now();

  return new Promise((resolve) => {
    const child = spawn(tsxBin, [relPath], {
      cwd: repoRoot,
      env: { ...process.env, FORCE_COLOR: "0" },
      stdio: ["ignore", "pipe", "pipe"],
    });

    let stdout = "";
    let stderr = "";
    let timedOut = false;

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGTERM");
      setTimeout(() => child.kill("SIGKILL"), 3000).unref();
    }, timeoutMs);

    child.stdout.on("data", (chunk) => {
      stdout += chunk.toString();
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString();
    });

    child.on("close", (code, signal) => {
      clearTimeout(timer);
      const durationMs = Date.now() - startedAt;
      const ok = !timedOut && code === 0;
      resolve({
        fileName,
        ok,
        code: timedOut ? -1 : (code ?? 1),
        signal,
        timedOut,
        durationMs,
        stdout,
        stderr,
      });
    });
  });
}

async function runPool(files, concurrency, timeoutMs) {
  const results = [];
  let cursor = 0;

  async function worker() {
    while (cursor < files.length) {
      const idx = cursor++;
      const file = files[idx];
      const res = await runSingleSuite(file, timeoutMs);
      const sec = (res.durationMs / 1000).toFixed(2);
      if (res.ok) {
        console.log(`  PASS  ${file.padEnd(56)} ${sec.padStart(6)}s`);
      } else {
        const reason = res.timedOut ? "TIMEOUT" : `EXIT ${res.code}`;
        console.error(`  FAIL  ${file.padEnd(56)} ${sec.padStart(6)}s  [${reason}]`);
      }
      results.push(res);
    }
  }

  const workers = Array.from({ length: Math.min(concurrency, Math.max(1, files.length)) }, () =>
    worker(),
  );
  await Promise.all(workers);
  return results;
}

async function main() {
  const { mode, includeLive, filter, concurrency } = parseArgs(process.argv.slice(2));
  const entries = (await fs.readdir(testsDir))
    .filter((f) => f.endsWith(".test.ts"))
    .sort((a, b) => a.localeCompare(b));

  const selected = entries.filter((f) => {
    if (filter && !f.toLowerCase().includes(filter.toLowerCase())) return false;
    if (!includeLive && LIVE_NETWORK_SUITES.has(f) && !filter) return false;
    if (mode === "fast" && HEAVY_FFMPEG_SUITES.has(f) && !filter) return false;
    return true;
  });

  if (selected.length === 0) {
    console.error("No test suites matched selection.");
    process.exit(1);
  }

  const parallelSuites = selected.filter(
    (f) => !SERIAL_DATA_DIR_SUITES.has(f) && !HEAVY_FFMPEG_SUITES.has(f),
  );
  const heavySuites = selected.filter(
    (f) => HEAVY_FFMPEG_SUITES.has(f) && !SERIAL_DATA_DIR_SUITES.has(f),
  );
  const serialSuites = selected.filter((f) => SERIAL_DATA_DIR_SUITES.has(f));

  console.log(
    `\n=== IS AUTO Video Studio Test Runner (${mode.toUpperCase()} mode | ${selected.length} suites | concurrency=${concurrency}) ===\n`,
  );

  const t0 = Date.now();
  const allResults = [];

  if (parallelSuites.length > 0) {
    allResults.push(...(await runPool(parallelSuites, concurrency, 120_000)));
  }
  if (heavySuites.length > 0) {
    // Run heavy FFmpeg suites with max concurrency 2 so CPU encoders do not starve each other
    allResults.push(...(await runPool(heavySuites, Math.min(2, concurrency), 480_000)));
  }
  if (serialSuites.length > 0) {
    allResults.push(...(await runPool(serialSuites, 1, 240_000)));
  }

  const totalSec = ((Date.now() - t0) / 1000).toFixed(2);
  const passed = allResults.filter((r) => r.ok);
  const failed = allResults.filter((r) => !r.ok);

  console.log(`\n------------------------------------------------------------------------`);
  console.log(
    `Summary: ${passed.length}/${allResults.length} suites PASSED, ${failed.length} FAILED in ${totalSec}s`,
  );
  console.log(`------------------------------------------------------------------------`);

  if (failed.length > 0) {
    for (const f of failed) {
      console.error(`\n❌ FAILURE DETAILS — ${f.fileName}:`);
      const combined = `${f.stdout}\n${f.stderr}`.trim().split("\n");
      console.error(combined.slice(-35).join("\n"));
    }
    process.exit(1);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
