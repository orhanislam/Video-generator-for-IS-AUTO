import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  decodeHtmlBuffer,
  parseBazarBgDetailHtml,
  parseIsAutoOfficialDetailHtml,
  parseMobileBgDetailHtml,
} from "../scraper.js";
import {
  assertSafeExternalHttpUrl,
  assertSafeIdToken,
  assertSafeMediaExt,
  escapeFfmpegFilterPathValue,
  isPathInsideDir,
  resolvePathInsideDir,
  sanitizeIdToken,
} from "../security.js";
import { buildPresenterHdrTonemapFilter, renderStandaloneServerPresenterJob } from "../presenter-video-processor.js";
import { PHOTO_CACHE_DIR } from "../storage.js";
import { fetchAndCachePhoto } from "../photo-classifier.js";
import {
  executeCloudJobEnvelope,
  parseNtfyQueueLinesForEncryptedEnvelopes,
  parseTextdbQueueJsonForEncryptedEnvelopes,
} from "../../../scripts/run-cloud-render-job.js";
import { pollCloudClipRenderJobToCompletion } from "../../client/cloud-clip-render-client.js";

async function main() {
  console.log("1. Testing UTF-8 vs Windows-1251 HTML decoding (no mojibake on UTF-8 without header)...");
  const bgUtf8Html = "<!doctype html><html><head><title>Автокъща ИС АУТО Варна — BMW X5</title></head><body>Цена: 49 900 €</body></html>";
  const decodedUtf8NoHeader = decodeHtmlBuffer(Buffer.from(bgUtf8Html, "utf-8"), "text/html");
  assert.equal(decodedUtf8NoHeader, bgUtf8Html, "UTF-8 HTML without charset header must stay intact UTF-8");

  // Windows-1251 encoded Cyrillic ("Авто" = 0xC0 0xE2 0xF2 0xEE) without header MUST still auto-detect via \uFFFD
  const cp1251Bytes = Buffer.from([0x3c, 0x70, 0x3e, 0xc0, 0xe2, 0xf2, 0xee, 0x3c, 0x2f, 0x70, 0x3e]);
  const decodedCp1251 = decodeHtmlBuffer(cp1251Bytes, "text/html");
  assert.equal(decodedCp1251, "<p>Авто</p>", "Windows-1251 bytes must auto-decode to Cyrillic");
  console.log("   ✔ UTF-8 & Windows-1251 HTML decoding verified.");

  console.log("2. Testing decimal car price parsing across mobile.bg, isauto.net, and bazar.bg parsers...");
  const mobileHtml = `
    <html><body>
      <h1>Mercedes-Benz E 300 d 4MATIC</h1>
      <div class="Price">66 417.50 € / 129 901.00 лв.</div>
      <div class="item"><div>Година</div><div>2022 г.</div></div>
      <div class="item"><div>Пробег</div><div>54 000 км</div></div>
      <div class="item"><div>Мощност</div><div>265 к.с.</div></div>
    </body></html>`;
  const parsedMobile = await parseMobileBgDetailHtml(mobileHtml, "https://isautovarna.mobile.bg/obiava-11700000000000001");
  assert.ok(parsedMobile, "mobile.bg detail must parse");
  assert.equal(parsedMobile.priceEur, 66418, "mobile.bg decimal EUR price must not be inflated 100x");
  assert.equal(parsedMobile.priceBgn, 129901, "mobile.bg decimal BGN price must not be inflated 100x");

  const isAutoHtml = `
    <html><body>
      <h1>Audi Q7 50 TDI</h1>
      <div>29 900,00</div><div>€</div><div>/ с ДДС /</div>
      <div>Марка:</div><div>Audi</div>
      <div>Модел:</div><div>Q7</div>
      <div>Година:</div><div>2021</div>
      <div>Пробег:</div><div>88 000 км</div>
      <div>Мощност:</div><div>286 к.с.</div>
    </body></html>`;
  const parsedIsAuto = await parseIsAutoOfficialDetailHtml(isAutoHtml, "https://isauto.net/car/audi-q7-1234");
  assert.ok(parsedIsAuto, "isauto.net detail must parse");
  assert.equal(parsedIsAuto.priceEur, 29900, "isauto.net decimal EUR price must not be inflated 100x");

  const bazarHtml = `
    <html><body>
      <h1>BMW 530d xDrive</h1>
      <div class="price">44 500,50 €</div>
      <div class="price-vat-type-content">Цената е с включен ДДС</div>
      <div class="row-fluid productInfo"><div class="span4">Година</div><div class="span8">2023</div></div>
    </body></html>`;
  const parsedBazar = await parseBazarBgDetailHtml(bazarHtml, "https://isautovarna.bazar.bg/obiava-55555555/bmw-530d");
  assert.ok(parsedBazar, "bazar.bg detail must parse");
  assert.equal(parsedBazar.priceEur, 44501, "bazar.bg decimal EUR price must not be inflated 100x");
  console.log("   ✔ Decimal car prices across all 3 detail parsers verified.");

  console.log("3. Testing FFmpeg HDR tonemap filter on untagged 10-bit, HLG, and PQ streams...");
  for (const diag of [
    { colorTransfer: "", colorPrimaries: "" },
    { colorTransfer: "arib-std-b67", colorPrimaries: "" },
    { colorTransfer: "smpte2084", colorPrimaries: "bt2020" },
    { colorTransfer: "bt709", colorPrimaries: "bt709" },
  ]) {
    const vf = buildPresenterHdrTonemapFilter(diag);
    execFileSync(
      "ffmpeg",
      [
        "-hide_banner",
        "-v",
        "error",
        "-f",
        "lavfi",
        "-i",
        "testsrc2=s=160x90:d=0.1",
        "-vf",
        `format=yuv420p10le,${vf},format=yuv420p`,
        "-f",
        "null",
        "-",
      ],
      { stdio: "pipe" },
    );
  }
  console.log("   ✔ FFmpeg HDR tonemap passes with 0 errors across all metadata combinations.");

  console.log("4. Testing FFmpeg mixed concat hard-cut + xfade transition timebase normalization...");
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "isauto_crit_test_"));
  try {
    const outXfade = path.join(tmpDir, "mixed_concat_xfade.mp4");
    execFileSync(
      "ffmpeg",
      [
        "-hide_banner",
        "-v",
        "error",
        "-y",
        "-f", "lavfi", "-i", "color=c=red:s=160x90:r=60:d=0.5",
        "-f", "lavfi", "-i", "color=c=green:s=160x90:r=60:d=0.7",
        "-f", "lavfi", "-i", "color=c=blue:s=160x90:r=60:d=0.5",
        "-filter_complex",
        "[0:v]fps=60,settb=1/60000,setpts=PTS-STARTPTS[s0];[1:v]fps=60,settb=1/60000,setpts=PTS-STARTPTS[s1];[2:v]fps=60,settb=1/60000,setpts=PTS-STARTPTS[s2];[s0][s1]concat=n=2:v=1:a=0,settb=1/60000[m1];[m1][s2]xfade=transition=fade:duration=0.200000:offset=1.000000[vout];[vout]format=yuv420p[vfinal]",
        "-map", "[vfinal]",
        "-an",
        "-frames:v", "90",
        "-r", "60",
        "-c:v", "libx264",
        "-preset", "ultrafast",
        outXfade,
      ],
      { stdio: "pipe" },
    );
    const nbFrames = execFileSync(
      "ffprobe",
      ["-v", "error", "-count_frames", "-select_streams", "v:0", "-show_entries", "stream=nb_read_frames", "-of", "csv=p=0", outXfade],
      { encoding: "utf-8" },
    ).trim();
    assert.equal(Number(nbFrames), 90, "Mixed concat+xfade must preserve exact frame count (90)");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
  console.log("   ✔ Mixed concat + xfade timebase fix verified.");

  console.log("5. Testing path traversal, FFmpeg filter escaping, E2EE queue ID filtering & SSRF guards...");
  assert.equal(assertSafeIdToken("job_gh_bazar_12345-ok", "jobId"), "job_gh_bazar_12345-ok");
  for (const bad of ["../gpu-worker", "a/b", "a\\b", "job'evil", "job:1,scale=1:1", "", ".."]) {
    assert.throws(() => assertSafeIdToken(bad, "jobId"), `Must reject unsafe token: ${bad}`);
  }
  assert.equal(sanitizeIdToken("../../etc/passwd", "car"), "etc_passwd");
  assert.equal(assertSafeMediaExt(".MOV"), ".mov");
  assert.throws(() => assertSafeMediaExt("../../pwn.sh"), "Must reject traversal extension");
  assert.throws(() => resolvePathInsideDir("/tmp/base", "../outside"), "Must reject parent escape");
  assert.equal(isPathInsideDir(PHOTO_CACHE_DIR, "/etc/passwd"), false);
  assert.equal(isPathInsideDir(PHOTO_CACHE_DIR, path.join(PHOTO_CACHE_DIR, "abc.jpg")), true);
  assert.ok(escapeFfmpegFilterPathValue("/tmp/a'b:c,d").includes("\\:"));

  // Verify E2EE queue parsers drop malicious traversal IDs immediately
  const maliciousTextdb = JSON.stringify({
    items: [
      { k: "p256", id: "../gpu-worker", epk: "x", iv: "y", ct: "z" },
      { k: "p256", id: "job_gh_safe_1", epk: "x", iv: "y", ct: "z" },
    ],
  });
  const parsedQueue = await parseTextdbQueueJsonForEncryptedEnvelopes({
    rawText: maliciousTextdb,
    processedIds: new Set(),
  });
  assert.deepEqual(parsedQueue.map((m) => m.id), ["job_gh_safe_1"], "textdb parser must drop traversal IDs");

  const parsedNtfy = await parseNtfyQueueLinesForEncryptedEnvelopes({
    rawLines: [
      JSON.stringify({ event: "message", message: JSON.stringify({ k: "p256", id: "../../evil", epk: "x", iv: "y", ct: "z" }) }),
      JSON.stringify({ event: "message", message: JSON.stringify({ k: "p256", id: "job_gh_safe_2", epk: "x", iv: "y", ct: "z" }) }),
    ],
    processedIds: new Set(),
  });
  assert.deepEqual(parsedNtfy.map((m) => m.id), ["job_gh_safe_2"], "ntfy parser must drop traversal IDs");

  // Verify executeCloudJobEnvelope & renderStandaloneServerPresenterJob reject traversal jobIds before touching disk
  await assert.rejects(
    executeCloudJobEnvelope({
      envelope: { version: 1, kind: "clip_director", jobId: "../../pwn", createdAt: Date.now(), targetFps: 60, mediaSlots: [] } as any,
      vaultDir: os.tmpdir(),
    }),
    /Невалиден идентификатор/,
  );
  await assert.rejects(
    renderStandaloneServerPresenterJob({
      jobId: "bad'id:1",
      sourceFilePath: "/tmp/nonexistent.mp4",
      filename: "x.mp4",
      cues: [],
    }),
    /Невалиден идентификатор/,
  );

  // Verify SSRF guards block loopback, RFC1918, cloud IMDS, IPv6-mapped IPv4, and non-HTTP protocols
  for (const badUrl of [
    "http://127.0.0.1:3030/api/settings",
    "http://localhost/admin",
    "http://169.254.169.254/latest/meta-data/",
    "http://10.0.0.1/internal",
    "http://192.168.1.1/",
    "http://172.16.0.5/",
    "http://[::1]/",
    "http://[::ffff:127.0.0.1]/",
    "http://[::ffff:169.254.169.254]/",
    "http://metadata.google.internal/computeMetadata/v1/",
    "file:///etc/passwd",
  ]) {
    assert.throws(() => assertSafeExternalHttpUrl(badUrl), `SSRF guard must block ${badUrl}`);
  }
  assert.ok(assertSafeExternalHttpUrl("https://isautovarna.mobile.bg/obiava-123"));
  await assert.rejects(fetchAndCachePhoto("http://169.254.169.254/latest/meta-data/"), /Забранен/);
  console.log("   ✔ Path traversal, filter escaping, E2EE ID checks & SSRF guards verified.");

  console.log("6. Testing cloud clip render polling stops immediately on terminal server error...");
  const origFetch = globalThis.fetch;
  let pollCalls = 0;
  globalThis.fetch = (async () => {
    pollCalls++;
    return new Response(
      JSON.stringify({
        ok: true,
        job: {
          id: "clip_job_fail_1",
          status: "failed",
          progress: 40,
          error: "FFmpeg exited with code 1 (Out of memory)",
        },
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
  }) as typeof fetch;
  try {
    await assert.rejects(
      pollCloudClipRenderJobToCompletion({
        serverBaseUrl: "https://example.com",
        jobId: "clip_job_fail_1",
        clipsCountHint: 2,
        hadHumanSpeechHint: true,
        hadCarSoundHint: false,
      }),
      /FFmpeg exited with code 1/,
    );
    assert.equal(pollCalls, 1, `Failed cloud job must abort after 1 poll (got ${pollCalls})`);
  } finally {
    globalThis.fetch = origFetch;
  }
  console.log("   ✔ Cloud clip render polling terminates immediately on failed job.");

  console.log("\n✅ ALL CRITICAL BUGFIX REGRESSION TESTS PASSED!");
}

main().catch((err) => {
  console.error("❌ CRITICAL FIXES TEST FAILED:", err);
  process.exit(1);
});
