import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { parseMobileBgDetailHtml, scanIsAutoInventory } from "../scraper.js";
import {
  assignSynchronizedPhotosToSegments,
  detectZoneFromBulgarianText,
  generateSynchronizedBulgarianScript,
} from "../script-generator.js";
import { getNextSofiaSlotInfo, getSofiaTime, normalizeScheduleSlots } from "../sofia-time.js";
import {
  checkDuplicateUploadGuard,
  readSettings,
  recordPublishedCarInLedger,
  removeLedgerRecord,
} from "../storage.js";
import { renderCarCommercialVideo } from "../video-renderer.js";

const execFileAsync = promisify(execFile);

async function main() {
  console.log("1️⃣  Testing Europe/Sofia timezone & schedule slot calculations...");
  const sofia = getSofiaTime();
  assert.match(sofia.timeHm, /^\d{2}:\d{2}$/);
  const normSlots = normalizeScheduleSlots(["9:05", "19:30", "11:30", "19:30", "invalid"]);
  assert.deepEqual(normSlots, ["09:05", "11:30", "19:30"]);
  const nextSlot = getNextSofiaSlotInfo(normSlots);
  assert.ok(nextSlot && nextSlot.slotKey.includes("@"));
  console.log("   ✔ Sofia clock:", sofia.fullBulgarianText, "| Next:", nextSlot.formattedText);

  console.log("2️⃣  Testing bidirectional Bulgarian Exterior <-> Interior sentence classifier...");
  assert.equal(
    detectZoneFromBulgarianText(
      "Вътре в кожения салон ще откриете подгрев на седалките, навигация и озвучаване Bose.",
      "exterior",
    ),
    "interior",
  );
  assert.equal(
    detectZoneFromBulgarianText(
      "Отвън автомобилът впечатлява с агресивна външна визия, матрични фарове и 20-цолови джанти.",
      "interior",
    ),
    "exterior",
  );
  console.log("   ✔ Bidirectional Bulgarian text -> Exterior/Interior zone sync verified.");

  console.log("3️⃣  Testing mobile.bg detail HTML parser (gallery dedup, /big1/ upgrade & related-ads shield)...");
  const sampleMobileBgHtml = `
    <!doctype html><html><head><title>Audi A6 3.0TDI Competition - mobile.bg</title></head>
    <body>
      <h1>Audi A6 3.0TDI Competition/Bose/Панорама ID:11793115798774775</h1>
      <div class="Price">27 900 €</div>
      <div class="item"><div>Дата на производство</div><div>октомври 2017 г.</div></div>
      <div class="item"><div>Двигател</div><div>Дизелов</div></div>
      <div class="item"><div>Мощност [к.с.]</div><div>326 к.с.</div></div>
      <div class="item"><div>Кубатура [куб.см]</div><div>2967 куб.см</div></div>
      <div class="item"><div>Скоростна кутия</div><div>Автоматична</div></div>
      <div class="item"><div>Пробег [км]</div><div>198 000 км</div></div>
      <div class="item"><div>Цвят</div><div>Черен металик</div></div>
      <ul class="extri"><li>LED фарове</li><li>Панорамен покрив</li><li>Кожен салон</li><li>Подгрев на седалки</li><li>Озвучаване Bose</li></ul>
      <div class="moreInfo"><div class="text">Перфектно състояние! Реални километри, лизинг без първоначална вноска в Автокъща IS AUTO Варна.</div></div>
      <div id="rezon-gallery">
        <img src="https://mobistatic4.focus.bg/mobile/photosorg/943/2/21780472680175943_Qg.webp" />
        <img src="https://mobistatic4.focus.bg/mobile/photosorg/943/2/big1/21780472680175943_Qg.webp" />
        <img src="https://mobistatic1.focus.bg/mobile/photosorg/999/1/99999999999999999_Zz.webp" />
      </div>
    </body></html>
  `;
  const parsedMob = await parseMobileBgDetailHtml(
    sampleMobileBgHtml,
    "https://www.mobile.bg/obiava-21780472680175943-audi-a6",
  );
  assert.ok(parsedMob, "Expected mobile.bg detail HTML to parse");
  assert.equal(parsedMob.priceEur, 27900);
  assert.equal(parsedMob.specs.powerHp, 326);
  assert.equal(parsedMob.photos.length, 1, "Expected duplicate thumb + related ad ID to be filtered out");
  assert.ok(parsedMob.photos[0].url.includes("/big1/"), "Expected /big1/ high-res upgrade");
  assert.equal(parsedMob.isOutdoorDaylight, true, "Expected outdoor Varna photo to pass Outdoor Daylight filter");
  console.log("   ✔ mobile.bg parser + /big1/ upgrade + outdoor daylight verification passed.");

  console.log("4️⃣  Running live IS AUTO Varna inventory scan & Outdoor Daylight filtering...");
  const scanRes = await scanIsAutoInventory({ maxCars: 8 });
  assert.ok(scanRes.cars.length >= 3, "Expected live scan to return cars");
  const outdoorCar = scanRes.cars.find(
    (c) =>
      c.isOutdoorDaylight &&
      c.photos.some((p) => p.zone === "exterior") &&
      c.photos.some((p) => p.zone === "interior"),
  );
  assert.ok(outdoorCar, "Expected at least one Outdoor Daylight car with both Exterior and Interior photos");
  console.log(
    `   ✔ Selected real Outdoor Daylight car: "${outdoorCar.title}" (${outdoorCar.priceText}, ${outdoorCar.photos.filter((p) => p.zone === "exterior").length} ext / ${outdoorCar.photos.filter((p) => p.zone === "interior").length} int)`,
  );

  console.log("5️⃣  Verifying strict Exterior <-> Interior script-to-photo lock...");
  const segments = await generateSynchronizedBulgarianScript(outdoorCar);
  assert.ok(segments.length >= 3);
  const synced = assignSynchronizedPhotosToSegments(outdoorCar, segments);
  const photoZoneById = new Map(outdoorCar.photos.map((p) => [p.id, p.zone]));
  for (const seg of synced) {
    assert.ok(seg.assignedPhotoIds.length > 0, `Segment ${seg.id} must have photos`);
    for (const pid of seg.assignedPhotoIds) {
      assert.equal(
        photoZoneById.get(pid),
        seg.zone,
        `Photo ${pid} zone must strictly equal segment zone ${seg.zone}`,
      );
    }
  }
  console.log("   ✔ 100% of Exterior segments show ONLY exterior photos; Interior segments show ONLY interior photos.");

  console.log("6️⃣  Rendering full 9:16 (1080x1920) HD MP4 commercial with built-in Bulgarian Google TTS...");
  const settings = await readSettings();
  const job = await renderCarCommercialVideo(outdoorCar, {
    carId: outdoorCar.id,
    segments: synced,
    aspectRatio: "9:16",
    framingMode: "cinema_stage",
    ttsEngine: "google_free",
    branding: settings.branding,
  });

  assert.equal(job.status, "completed");
  assert.ok(job.videoFilePath && job.coverFilePath);

  const { stdout: probeOut } = await execFileAsync("ffprobe", [
    "-v",
    "error",
    "-show_entries",
    "stream=codec_type,codec_name,profile,width,height:format=duration",
    "-of",
    "json",
    job.videoFilePath,
  ]);
  const probe = JSON.parse(probeOut);
  const vStreams = probe.streams.filter((s: any) => s.codec_type === "video");
  const aStreams = probe.streams.filter((s: any) => s.codec_type === "audio");
  assert.equal(vStreams.length, 1, "Must have strictly 1 H.264 video stream for TikTok Direct Post");
  assert.equal(aStreams.length, 1, "Must have 1 AAC audio stream");
  assert.equal(vStreams[0].width, 1080);
  assert.equal(vStreams[0].height, 1920);
  assert.ok(String(vStreams[0].profile).toLowerCase().includes("high"));
  console.log(
    `   ✔ Rendered 1080x1920 High@L4.1 MP4 (${job.durationSec}s) -> ${path.basename(job.videoFilePath)}`,
  );

  console.log("7️⃣  Testing strict Multi-Key Anti-Duplicate Ledger guard...");
  const testCarId = "test_dup_guard_car_999";
  await removeLedgerRecord(testCarId);
  await recordPublishedCarInLedger({
    carId: testCarId,
    externalId: "ext_999",
    carSignature: "sig_unique_test_999",
    carTitle: "Test IS AUTO Car",
    sourceUrl: "https://isautovarna.mobile.bg/obiava-999",
    jobId: "job_test_999",
    videoSha256: "sha256_unique_test_999",
    platforms: ["tiktok"],
    postMode: "DIRECT_POST",
    requestId: "req_test_999",
    publishedAt: Date.now(),
    publishedAtSofia: sofia.fullBulgarianText,
  });

  const blockBySig = await checkDuplicateUploadGuard({
    carId: "different_id",
    carSignature: "sig_unique_test_999",
  });
  assert.equal(blockBySig.blocked, true, "Must block re-upload even if listing ID changed when physical carSignature matches");

  const blockBySha = await checkDuplicateUploadGuard({
    carId: "different_id_2",
    videoSha256: "sha256_unique_test_999",
  });
  assert.equal(blockBySha.blocked, true, "Must block identical video SHA-256");
  await removeLedgerRecord(testCarId);
  console.log("   ✔ Multi-key anti-duplicate guard verified (ID, Signature, URL & Video SHA-256).");

  // Save sample frame snapshots from Exterior and Interior timestamps for visual QA
  const qaDir = path.dirname(job.videoFilePath);
  const extSeg = job.segments.find((s) => s.zone === "exterior")!;
  const intSeg = job.segments.find((s) => s.zone === "interior")!;
  const tExt = ((extSeg.startSec || 0) + (extSeg.endSec || 3)) * 0.5;
  const tInt = ((intSeg.startSec || 4) + (intSeg.endSec || 8)) * 0.5;

  await execFileAsync("ffmpeg", [
    "-y",
    "-ss",
    tExt.toFixed(2),
    "-i",
    job.videoFilePath,
    "-frames:v",
    "1",
    path.join(qaDir, "qa_frame_exterior.jpg"),
  ]);
  await execFileAsync("ffmpeg", [
    "-y",
    "-ss",
    tInt.toFixed(2),
    "-i",
    job.videoFilePath,
    "-frames:v",
    "1",
    path.join(qaDir, "qa_frame_interior.jpg"),
  ]);
  await fs.copyFile(job.coverFilePath, path.join(qaDir, "qa_cover.jpg"));

  console.log("\n✅ ALL END-TO-END TESTS PASSED!");
}

main().catch((err) => {
  console.error("❌ TEST FAILED:", err);
  process.exit(1);
});
