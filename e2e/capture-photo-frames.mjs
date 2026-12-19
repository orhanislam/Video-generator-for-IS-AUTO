// Usage: node e2e/capture-photo-frames.mjs <outDir> [baseUrl]
// Requires puppeteer-core (not a project dependency): NODE_PATH or npm i --no-save puppeteer-core
import fs from "node:fs";
import { createRequire } from "node:module";
const require = createRequire(process.env.PUPPETEER_FROM || import.meta.url);
const puppeteer = require("puppeteer-core");
const out = process.argv[2] || "/tmp/shots";
const base = process.argv[3] || "http://localhost:5173";
fs.mkdirSync(out, { recursive: true });
const b = await puppeteer.launch({ executablePath: process.env.CHROME || "/usr/bin/google-chrome", args: ["--no-sandbox"], headless: "new" });
const p = await b.newPage();
p.on("console", (m) => { if (m.type() === "error") console.log("PAGE:", m.text()); });
p.on("pageerror", (e) => console.log("PAGEERR:", e.message));
await p.goto(`${base}/e2e/photo-frame-harness.html`, { waitUntil: "domcontentloaded" });
await p.waitForFunction("window.harnessReady === true", { timeout: 60000 });
const cases = (process.argv[5] || "v-exterior,v-interior,v-bleed,v-cover,h-exterior,h-cover").split(",");
for (const c of cases) {
  const data = await p.evaluate((n) => window.renderCase(n), c);
  fs.writeFileSync(`${out}/${process.argv[4] || "frame"}-${c}.png`, Buffer.from(data.split(",")[1], "base64"));
  console.log("saved", c);
}
await b.close();
