import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import {
  extractAdtsAacFromMp4Buffer,
  isLikelyMp4Container,
} from "../../shared/mp4-aac-extractor.js";

const execFileAsync = promisify(execFile);

async function verifyAdtsDecodesWithFfmpeg(adtsBytes: Uint8Array, tmpDir: string, tag: string) {
  assert.ok(adtsBytes.length > 500, `${tag}: expected ADTS output > 500 bytes, got ${adtsBytes.length}`);
  assert.equal(adtsBytes[0], 0xff, `${tag}: ADTS sync byte 0`);
  assert.equal(adtsBytes[1] & 0xf0, 0xf0, `${tag}: ADTS sync byte 1`);

  const aacPath = path.join(tmpDir, `${tag}.aac`);
  const pcmPath = path.join(tmpDir, `${tag}.f32`);
  await fs.writeFile(aacPath, adtsBytes);

  await execFileAsync("ffmpeg", [
    "-y",
    "-i",
    aacPath,
    "-f",
    "f32le",
    "-ar",
    "48000",
    "-ac",
    "1",
    pcmPath,
  ]);

  const pcmBuf = await fs.readFile(pcmPath);
  const f32 = new Float32Array(
    pcmBuf.buffer.slice(pcmBuf.byteOffset, pcmBuf.byteOffset + pcmBuf.byteLength),
  );
  const durSec = f32.length / 48000;
  let peak = 0;
  for (let i = 0; i < f32.length; i++) {
    const a = Math.abs(f32[i]);
    if (a > peak) peak = a;
  }
  assert.ok(durSec >= 1.8 && durSec <= 2.5, `${tag}: expected ~2.0s audio, got ${durSec.toFixed(2)}s`);
  assert.ok(peak > 0.1, `${tag}: expected audible engine tone peak > 0.1, got ${peak}`);
}

async function runTests() {
  console.log("Running MPEG-4 (M4A / fMP4 / MP4 / extensionless 'rs6 sound') extractor tests...");
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "isauto_mpeg4_test_"));

  try {
    // 1. Standard Apple MPEG-4 Audio (.m4a)
    const m4aStd = path.join(tmpDir, "rs6_std.m4a");
    await execFileAsync("ffmpeg", [
      "-y",
      "-f",
      "lavfi",
      "-i",
      "sine=frequency=110:duration=2.0",
      "-c:a",
      "aac",
      "-b:a",
      "128k",
      m4aStd,
    ]);
    const bufStd = await fs.readFile(m4aStd);
    assert.ok(isLikelyMp4Container(bufStd));
    const adtsStd = extractAdtsAacFromMp4Buffer(bufStd);
    assert.ok(adtsStd, "Expected ADTS stream from standard .m4a");
    await verifyAdtsDecodesWithFfmpeg(adtsStd!, tmpDir, "std_m4a");

    // 2. Fragmented MPEG-4 Audio (iOS Voice Memo / DASH fMP4 with moof + trun + mdat)
    const m4aFrag = path.join(tmpDir, "rs6_frag.m4a");
    await execFileAsync("ffmpeg", [
      "-y",
      "-f",
      "lavfi",
      "-i",
      "sine=frequency=140:duration=2.0",
      "-c:a",
      "aac",
      "-b:a",
      "128k",
      "-movflags",
      "frag_keyframe+empty_moov+default_base_moof",
      m4aFrag,
    ]);
    const bufFrag = await fs.readFile(m4aFrag);
    assert.ok(isLikelyMp4Container(bufFrag));
    const adtsFrag = extractAdtsAacFromMp4Buffer(bufFrag);
    assert.ok(adtsFrag, "Expected ADTS stream from fragmented fMP4 .m4a");
    await verifyAdtsDecodesWithFfmpeg(adtsFrag!, tmpDir, "frag_m4a");

    // 3. Video + Audio MPEG-4 (.mp4) + Extensionless copy named "rs6 sound"
    const mp4Vid = path.join(tmpDir, "rs6_video.mp4");
    const extless = path.join(tmpDir, "rs6 sound");
    await execFileAsync("ffmpeg", [
      "-y",
      "-f",
      "lavfi",
      "-i",
      "color=c=black:s=320x240:d=2.0",
      "-f",
      "lavfi",
      "-i",
      "sine=frequency=95:duration=2.0",
      "-c:v",
      "libx264",
      "-pix_fmt",
      "yuv420p",
      "-c:a",
      "aac",
      "-b:a",
      "128k",
      mp4Vid,
    ]);
    await fs.copyFile(mp4Vid, extless);
    const bufExtless = await fs.readFile(extless);
    assert.ok(isLikelyMp4Container(bufExtless));
    const adtsExtless = extractAdtsAacFromMp4Buffer(bufExtless);
    assert.ok(adtsExtless, "Expected ADTS stream from extensionless MPEG-4 'rs6 sound'");
    await verifyAdtsDecodesWithFfmpeg(adtsExtless!, tmpDir, "extless_rs6_sound");

    console.log("✔ All MPEG-4 (.m4a, fragmented fMP4, .mp4, and extensionless 'rs6 sound') tests PASSED!");
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
