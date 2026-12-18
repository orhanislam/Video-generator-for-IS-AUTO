#!/usr/bin/env node
/**
 * Dev-only E2E runner: renders a real Clip Director video in headless Google Chrome through
 * `e2e/harness.html` and saves the MP4 + a JSON report.
 *
 * Usage:
 *   PLAYWRIGHT_CORE_DIR=/path/to/node_modules/playwright-core \
 *   node e2e/run-clip-render-e2e.mjs --url http://localhost:5199/e2e/harness.html \
 *        --scenario e2e/scenarios/full.json --out /tmp/e2e/full
 *
 * Env: GEMINI_API_KEY (optional, used for Gemini TTS), CHROME_PATH (default /usr/bin/google-chrome),
 *      E2E_MOBILE_UA=1 to emulate an iPhone user agent (exercises the iOS code paths).
 */
import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";

const args = Object.fromEntries(
  process.argv.slice(2).reduce((acc, cur, i, arr) => {
    if (cur.startsWith("--")) acc.push([cur.slice(2), arr[i + 1]]);
    return acc;
  }, []),
);
const require = createRequire(
  process.env.PLAYWRIGHT_CORE_DIR ? path.join(process.env.PLAYWRIGHT_CORE_DIR, "..", "x.js") : import.meta.url,
);
const { chromium } = require("playwright-core");

const url = args.url || "http://localhost:5199/e2e/harness.html";
const outBase = args.out || "/tmp/e2e/run";
fs.mkdirSync(path.dirname(outBase), { recursive: true });
const scenario = JSON.parse(fs.readFileSync(args.scenario, "utf8"));
if (scenario.useGeminiKey && process.env.GEMINI_API_KEY) {
  scenario.geminiApiKey = process.env.GEMINI_API_KEY;
}
delete scenario.useGeminiKey;

const browser = await chromium.launch({
  executablePath: process.env.CHROME_PATH || "/usr/bin/google-chrome",
  headless: true,
  args: [
    "--autoplay-policy=no-user-gesture-required",
    "--no-sandbox",
    "--ignore-gpu-blocklist",
    "--enable-unsafe-swiftshader",
    ...(scenario.hostResolverRules ? [`--host-resolver-rules=${scenario.hostResolverRules}`] : []),
  ],
});
const context = await browser.newContext({
  viewport: { width: 430, height: 932 },
  ...(process.env.E2E_MOBILE_UA === "1"
    ? {
        userAgent:
          "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1",
      }
    : {}),
});
const page = await context.newPage();
const consoleLines = [];
page.on("console", (m) => consoleLines.push(`[${m.type()}] ${m.text()}`));
page.on("pageerror", (e) => consoleLines.push(`[pageerror] ${e.message}`));

let report;
try {
  await page.goto(url, { waitUntil: "load", timeout: 120_000 });
  await page.waitForFunction(() => window.__harnessReady === true, null, { timeout: 120_000 });
  if (scenario.mode === "overlay") {
    const overlay = await page.evaluate((i) => window.__measureOverlaySafeZone(i), {
      title: scenario.customTitle,
      priceEur: scenario.customPriceEur,
    });
    const outro = await page.evaluate((i) => window.__measureOutroText(i), {
      title: scenario.customTitle,
      priceEur: scenario.customPriceEur,
    });
    const failures = [];
    const safe = overlay?.safe || {};
    for (const [key, box] of Object.entries(overlay?.results || {})) {
      if (!box || box.count <= 0) {
        failures.push(`${key}: empty render`);
        continue;
      }
      if ((box.inButtons || 0) > 0) {
        failures.push(`${key}: ${box.inButtons}px inside right TikTok buttons`);
      }
      if (typeof safe.leftSafeX === "number" && box.minX < safe.leftSafeX - 18) {
        failures.push(`${key}: minX=${box.minX} < leftSafeX=${safe.leftSafeX}`);
      }
      if (typeof safe.topSafeY === "number" && box.minY < safe.topSafeY - 12) {
        failures.push(`${key}: minY=${box.minY} < topSafeY=${safe.topSafeY}`);
      }
      if (typeof safe.bottomSafeY === "number" && box.maxY > safe.bottomSafeY + 12) {
        failures.push(`${key}: maxY=${box.maxY} > bottomSafeY=${safe.bottomSafeY}`);
      }
    }
    if (!outro || outro.maxX < 0) {
      failures.push("outro: empty text render");
    } else {
      if ((outro.inButtons || 0) > 0) {
        failures.push(`outro: ${outro.inButtons}px inside right TikTok buttons`);
      }
      if ((outro.inLeftCrop || 0) > 0) {
        failures.push(`outro: ${outro.inLeftCrop}px inside left crop`);
      }
    }
    report = {
      ok: failures.length === 0,
      ...(failures.length > 0 ? { error: failures.join("; "), failures } : {}),
      overlay,
      outro,
    };
  } else {
    const t0 = Date.now();
    report = await page.evaluate(async (cfg) => {
      try {
        return await window.__runE2E(cfg);
      } catch (err) {
        return { ok: false, error: String(err?.message || err), stack: String(err?.stack || "") };
      }
    }, scenario);
    report.wallSec = Math.round((Date.now() - t0) / 1000);
    if (report.ok) {
      const size = await page.evaluate(() => window.__lastBlobSize());
      const chunks = [];
      const CH = 4 * 1024 * 1024;
      for (let off = 0; off < size; off += CH) {
        const b64 = await page.evaluate(([o, s]) => window.__readLastBlobChunk(o, s), [off, CH]);
        chunks.push(Buffer.from(b64, "base64"));
      }
      const outFile = `${outBase}.${report.ext}`;
      fs.writeFileSync(outFile, Buffer.concat(chunks));
      report.outFile = outFile;
    }
  }
} catch (err) {
  report = { ok: false, error: String(err?.message || err) };
} finally {
  fs.writeFileSync(`${outBase}.console.log`, consoleLines.join("\n"));
  fs.writeFileSync(`${outBase}.json`, JSON.stringify(report, null, 2));
  await browser.close();
}
const ok = Boolean(report?.ok);
console.log(JSON.stringify({ ok, error: report?.error, outFile: report?.outFile }, null, 0));
if (!ok) {
  process.exitCode = 1;
}
