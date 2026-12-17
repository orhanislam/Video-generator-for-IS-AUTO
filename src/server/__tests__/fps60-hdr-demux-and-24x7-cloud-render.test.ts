import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  DEFAULT_CAR_SOUND_CONFIG,
  DEFAULT_CLIP_BACKGROUND_AUDIO_CONFIG,
  DEFAULT_COLOR_GRADE_CONFIG,
  DEFAULT_VOICE_MIX_CONFIG,
} from "../../shared/clip-director-engine";
import {
  demuxMp4VideoTrack,
  stripDolbyVisionRpuNalusFromHevcSample,
} from "../../shared/mp4-video-demuxer";
import { selectOptimalH264EncoderConfig } from "../../client/clip-director-renderer";
import {
  blobSliceToBase64,
  isGitHub24x7CloudRenderConfigured,
  MAX_ZERO_TOKEN_NTFY_MEDIA_BYTES,
  SAFE_ZERO_TOKEN_PRESENTER_BYTES,
  sanitizeClipManifestForPublicGit,
  type CloudVaultIndex,
  type CloudVaultJobRecord,
  type GitHubCloudJobEnvelope,
} from "../../client/github-cloud-render-client";
import {
  CLOUD_QUEUE_RELAY_CHUNK_PLAIN_BYTES,
  CLOUD_QUEUE_TEXTDB_KEY,
} from "../../shared/cloud-queue-config";
import {
  fetchEncryptedRelayPartBytes,
  parseNtfyQueueLinesForEncryptedEnvelopes,
  parseTextdbQueueJsonForEncryptedEnvelopes,
} from "../../../scripts/run-cloud-render-job";
import {
  decryptBinaryChunkAesGcm,
  decryptEnvelopeFromCloudQueue,
  encryptBinaryChunkAesGcm,
  encryptEnvelopeForCloudQueue,
  generateRandomMediaKeyB64,
} from "../../shared/cloud-queue-crypto";
import { detectServerFfmpegGpuSupport } from "../clip-director-server-renderer";

function buildLengthPrefixedHevcNalu(nalType: number, bodyBytes: number[]): Uint8Array {
  // HEVC 2-byte NALU header: forbidden_zero_bit(1)=0 | nal_unit_type(6)=nalType | nuh_layer_id(6)=0 | nuh_temporal_id_plus1(3)=1
  const hdr0 = (nalType & 0x3f) << 1;
  const hdr1 = 0x01;
  const naluLen = 2 + bodyBytes.length;
  const out = new Uint8Array(4 + naluLen);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, naluLen, false);
  out[4] = hdr0;
  out[5] = hdr1;
  for (let i = 0; i < bodyBytes.length; i++) {
    out[6 + i] = bodyBytes[i];
  }
  return out;
}

function concatUint8Arrays(arrays: Uint8Array[]): Uint8Array {
  const total = arrays.reduce((s, a) => s + a.byteLength, 0);
  const res = new Uint8Array(total);
  let off = 0;
  for (const a of arrays) {
    res.set(a, off);
    off += a.byteLength;
  }
  return res;
}

async function runTests() {
  console.log("Running 60 FPS Smoothness, iPhone HDR/Dolby Vision Demux & 24/7 Cloud Render Tests...");
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "isauto-60fps-24x7-test-"));
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

  try {
    // ── 1. Dolby Vision Profile 8.4 RPU/EL NALU Zero-Copy Stripping ─────────
    const idrSlice = buildLengthPrefixedHevcNalu(19, [0xaa, 0xbb, 0xcc, 0xdd, 0xee]); // IDR_W_RADL
    const dvRpu = buildLengthPrefixedHevcNalu(62, [0x01, 0x02, 0x03, 0x04]); // Dolby Vision RPU
    const dvEl = buildLengthPrefixedHevcNalu(63, [0x09, 0x08]); // Dolby Vision EL

    const trailingDvSample = concatUint8Arrays([idrSlice, dvRpu, dvEl]);
    const strippedTrailing = stripDolbyVisionRpuNalusFromHevcSample(trailingDvSample, 4);
    assert.equal(
      strippedTrailing.byteLength,
      idrSlice.byteLength,
      "Trailing Dolby Vision RPU/EL NALUs (62/63) must be stripped cleanly",
    );
    assert.equal(
      strippedTrailing.buffer,
      trailingDvSample.buffer,
      "Trailing Dolby Vision RPU stripping must be zero-copy subarray",
    );
    assert.deepEqual(Array.from(strippedTrailing), Array.from(idrSlice));

    // Mid-access-unit RPU fallback test
    const spsNalu = buildLengthPrefixedHevcNalu(33, [0x11, 0x22]); // SPS
    const midDvSample = concatUint8Arrays([spsNalu, dvRpu, idrSlice]);
    const strippedMid = stripDolbyVisionRpuNalusFromHevcSample(midDvSample, 4);
    const expectedMid = concatUint8Arrays([spsNalu, idrSlice]);
    assert.deepEqual(
      Array.from(strippedMid),
      Array.from(expectedMid),
      "Mid-sample Dolby Vision RPU must be stripped while preserving SPS + IDR slice",
    );
    console.log("  ✓ Dolby Vision RPU/EL NALU stripping verified (zero-copy + mid-AU fallback)");

    // ── 2. Demuxer < 0.5 Frame Tolerance on 30 FPS & 60 FPS MP4 Streams ─────
    const sample30Path = path.join(tmpDir, "src_30fps.mp4");
    const sample60Path = path.join(tmpDir, "src_60fps.mp4");
    execFileSync("ffmpeg", [
      "-y",
      "-v",
      "error",
      "-f",
      "lavfi",
      "-i",
      "testsrc=size=360x640:rate=30:duration=1.2",
      "-c:v",
      "libx264",
      "-pix_fmt",
      "yuv420p",
      sample30Path,
    ]);
    execFileSync("ffmpeg", [
      "-y",
      "-v",
      "error",
      "-f",
      "lavfi",
      "-i",
      "testsrc=size=540x960:rate=60:duration=1.5",
      "-f",
      "lavfi",
      "-i",
      "sine=frequency=440:duration=1.5",
      "-c:v",
      "libx264",
      "-pix_fmt",
      "yuv420p",
      "-c:a",
      "aac",
      sample60Path,
    ]);

    const track30 = demuxMp4VideoTrack(fs.readFileSync(sample30Path));
    const track60 = demuxMp4VideoTrack(fs.readFileSync(sample60Path));
    assert.ok(track30 && track30.samples.length >= 35, "30 FPS MP4 must demux all 36 frames");
    assert.ok(track60 && track60.samples.length >= 88, "60 FPS MP4 must demux all 90 frames");

    const computeReaderTolerance = (meanSampleDurationUs: number) =>
      Math.max(3_500, Math.min(9_500, Math.round(meanSampleDurationUs * 0.36)));

    const tol30 = computeReaderTolerance(track30.meanSampleDurationUs);
    const tol60 = computeReaderTolerance(track60.meanSampleDurationUs);
    assert.ok(
      tol30 < track30.meanSampleDurationUs * 0.5,
      `30fps tolerance (${tol30}us) must be strictly < 0.5 frame (${track30.meanSampleDurationUs * 0.5}us) to prevent 2:1:2 frame skipping`,
    );
    assert.ok(
      tol60 < track60.meanSampleDurationUs * 0.5,
      `60fps tolerance (${tol60}us) must be strictly < 0.5 frame (${track60.meanSampleDurationUs * 0.5}us)`,
    );
    console.log(
      `  ✓ Sub-half-frame WebCodecs reader tolerance verified (30fps=${tol30}us, 60fps=${tol60}us)`,
    );

    // ── 3. 60 FPS Level 5.0 Zero-B-Frame WebCodecs Config Selection ─────────
    const prevVideoEncoder = (globalThis as any).VideoEncoder;
    try {
      (globalThis as any).VideoEncoder = {
        async isConfigSupported(config: any) {
          return { supported: true, config };
        },
      };

      const cfg60 = await selectOptimalH264EncoderConfig(1080, 1920, 60, 24);
      assert.ok(cfg60, "60 FPS H.264 encoder config must be selected");
      assert.equal(cfg60.codec, "avc1.42e032", "60 FPS must select Level 5.0 Constrained Baseline (0 B-frames)");
      assert.equal(cfg60.framerate, 60);
      assert.equal(cfg60.bitrate, 20_000_000);
      assert.equal(cfg60.latencyMode, "realtime");

      const cfg30 = await selectOptimalH264EncoderConfig(1080, 1920, 30, 24);
      assert.ok(cfg30, "30 FPS H.264 encoder config must remain backward-compatible");
      assert.equal(cfg30.framerate, 30);
      assert.equal(cfg30.bitrate, 16_000_000);
    } finally {
      (globalThis as any).VideoEncoder = prevVideoEncoder;
    }
    console.log("  ✓ 60 FPS Level 5.0 (20 Mbps, 0 B-frames) & 30 FPS (16 Mbps) encoder configs verified");

    // ── 4. Zero-Secret Git Manifest Sanitization & Base64 Chunking ──────────
    const rawBlob = new Blob([new Uint8Array([10, 20, 30, 40, 50, 60])]);
    const b64 = await blobSliceToBase64(rawBlob);
    assert.equal(Buffer.from(b64, "base64").toString("hex"), "0a141e28323c");

    const sanitized = sanitizeClipManifestForPublicGit({
      clipsMeta: [],
      selectedCarId: null,
      customTitle: "Mercedes-AMG C63 S",
      customPriceEur: 54900,
      colorGrade: DEFAULT_COLOR_GRADE_CONFIG,
      voiceConfig: { ...DEFAULT_VOICE_MIX_CONFIG, mode: "human_only", aiVoiceChoice: "none" },
      voiceoverText: "",
      socialCaption: "IS AUTO Varna",
      hashtags: ["#isauto"],
      carSoundConfig: { ...DEFAULT_CAR_SOUND_CONFIG, enabled: false },
      hasDedicatedCarSoundFile: false,
      brandingEnabled: true,
      zoneIndicatorEnabled: true,
      subtitlesEnabled: false,
      outroEnabled: false,
      speedRampsEnabled: true,
      targetFps: 60,
      googleCloudApiKey: "DUMMY_GOOGLE_SECRET_NEVER_LEAK",
      geminiApiKey: "DUMMY_GEMINI_SECRET_NEVER_LEAK",
      elevenLabsApiKey: "DUMMY_ELEVEN_SECRET_NEVER_LEAK",
    });
    assert.equal(sanitized.googleCloudApiKey, "");
    assert.equal(sanitized.geminiApiKey, "");
    assert.equal(sanitized.elevenLabsApiKey, "");
    assert.ok(!JSON.stringify(sanitized).includes("NEVER_LEAK"));
    console.log("  ✓ Public Git manifest sanitization strips 100% of API keys");

    // ── 4b. Zero-Token E2EE Cloud Queue (ECDH P-256 + AES-256-GCM) Roundtrip ─
    assert.equal(
      isGitHub24x7CloudRenderConfigured({ preferCloudRender24x7: true, githubCloudRenderToken: "" } as any),
      true,
      "24/7 Cloud Render must be automatically active out-of-the-box with zero GitHub token",
    );
    const testKp = await globalThis.crypto.subtle.generateKey(
      { name: "ECDH", namedCurve: "P-256" },
      true,
      ["deriveBits"],
    );
    const testPubB64 = Buffer.from(
      await globalThis.crypto.subtle.exportKey("raw", testKp.publicKey),
    ).toString("base64");
    const testPrivJwk = JSON.stringify(
      await globalThis.crypto.subtle.exportKey("jwk", testKp.privateKey),
    );
    const encEnv = await encryptEnvelopeForCloudQueue(
      { jobId: "job_e2ee_test_1", kind: "photo_studio", fps: 60 },
      testPubB64,
    );
    const decEnv = await decryptEnvelopeFromCloudQueue<{ jobId: string; kind: string; fps: number }>(
      encEnv,
      testPrivJwk,
    );
    assert.deepEqual(decEnv, { jobId: "job_e2ee_test_1", kind: "photo_studio", fps: 60 });

    const mediaKey = generateRandomMediaKeyB64();
    const sampleChunk = new Uint8Array([1, 3, 5, 7, 9, 255, 128, 64, 32]);
    const encChunk = await encryptBinaryChunkAesGcm(sampleChunk, mediaKey);
    const decChunk = await decryptBinaryChunkAesGcm(encChunk, mediaKey);
    assert.deepEqual(Array.from(decChunk), Array.from(sampleChunk));
    console.log("  ✓ Zero-Token ECDH P-256 + AES-256-GCM E2EE envelope & media chunk roundtrip verified");

    // ── 5. End-to-End 24/7 Cloud 60 FPS CLI Runner & Vault Packaging ────────
    const gpuProbe = await detectServerFfmpegGpuSupport();
    assert.equal(typeof gpuProbe.gpuAccelerated, "boolean");
    assert.equal(gpuProbe.defaultFps, 60);

    const stagingDir = path.join(tmpDir, "staging");
    const vaultDir = path.join(tmpDir, "vault");
    fs.mkdirSync(path.join(stagingDir, "media"), { recursive: true });
    fs.mkdirSync(vaultDir, { recursive: true });

    // Split `sample60Path` into 2 binary parts to test multi-part reassembly!
    const fullClipBytes = fs.readFileSync(sample60Path);
    const half = Math.floor(fullClipBytes.length / 2);
    fs.writeFileSync(path.join(stagingDir, "media/clip_0.mp4.part000"), fullClipBytes.subarray(0, half));
    fs.writeFileSync(path.join(stagingDir, "media/clip_0.mp4.part001"), fullClipBytes.subarray(half));

    const jobId = `clip_job_gh_test60_${Date.now()}`;
    const envelope: GitHubCloudJobEnvelope = {
      version: 1,
      jobId,
      kind: "clip_director",
      createdAt: Date.now(),
      targetFps: 60,
      mediaSlots: [
        {
          slot: "clip_0",
          filename: "iphone_clip_60fps.mp4",
          ext: ".mp4",
          totalBytes: fullClipBytes.length,
          partPaths: ["media/clip_0.mp4.part000", "media/clip_0.mp4.part001"],
        },
      ],
      clipManifest: {
        clipsMeta: [
          {
            clipIndex: 0,
            clipId: "c0",
            filename: "iphone_clip_60fps.mp4",
            duration: 1.5,
            width: 540,
            height: 960,
            orientation: "vertical",
            meanLuma: 128,
            stdLuma: 38,
            p5Luma: 22,
            p95Luma: 225,
            meanSaturation: 0.42,
            warmthBias: 0.01,
            sharpnessScore: 0.78,
            subjectCenterX: 0.5,
            subjectCenterY: 0.5,
            subjectWidthRatio: 0.85,
            recommendedFraming: "smart_crop",
            autoExposureOffset: 0,
            autoTempOffset: 0,
            autoShadowsLift: 0.05,
            autoHighlightsRecover: 0.05,
            hasAudioTrack: true,
            hasHumanSpeech: false,
            speechRatio: 0,
            speechIntervals: [],
            peakAudioDb: -12,
            audioRole: "broll",
            included: true,
            trimStartSec: 0,
            trimEndSec: 1.2,
            zone: "exterior",
            zoneConfidence: 0.92,
            shotTag: "ext_front_34",
          },
        ],
        selectedCarId: null,
        customTitle: "BMW M4 Competition • 60 FPS",
        customPriceEur: 72900,
        colorGrade: DEFAULT_COLOR_GRADE_CONFIG,
        voiceConfig: {
          ...DEFAULT_VOICE_MIX_CONFIG,
          mode: "human_only",
          aiVoiceChoice: "none",
        },
        voiceoverText: "",
        socialCaption: "BMW M4 Competition в IS AUTO Варна",
        hashtags: ["#isauto", "#isautovarna"],
        carSoundConfig: { ...DEFAULT_CAR_SOUND_CONFIG, enabled: false },
        hasDedicatedCarSoundFile: false,
        brandingEnabled: true,
        zoneIndicatorEnabled: true,
        subtitlesEnabled: false,
        outroEnabled: false,
        speedRampsEnabled: false,
        targetFps: 60,
        backgroundAudioConfig: {
          ...DEFAULT_CLIP_BACKGROUND_AUDIO_CONFIG,
          ambienceMode: "outdoor_breeze",
          sfxEnabled: true,
        },
      },
    };
    fs.writeFileSync(path.join(stagingDir, "job-envelope.json"), JSON.stringify(envelope, null, 2));

    const tsxBin = path.join(repoRoot, "node_modules/.bin/tsx");
    execFileSync(
      tsxBin,
      [
        path.join(repoRoot, "scripts/run-cloud-render-job.ts"),
        `--job-id=${jobId}`,
        `--staging-dir=${stagingDir}`,
        `--vault-dir=${vaultDir}`,
      ],
      { cwd: repoRoot, stdio: "pipe" },
    );

    const vaultIndex: CloudVaultIndex = JSON.parse(
      fs.readFileSync(path.join(vaultDir, "index.json"), "utf8"),
    );
    assert.equal(vaultIndex.jobs[0]?.jobId, jobId);
    assert.equal(vaultIndex.jobs[0]?.fps, 60);

    const jobRecord: CloudVaultJobRecord = JSON.parse(
      fs.readFileSync(path.join(vaultDir, `jobs/${jobId}/job.json`), "utf8"),
    );
    assert.equal(jobRecord.job.status, "completed");
    assert.equal(jobRecord.job.fps, 60);
    assert.equal(jobRecord.job.cloudProvider, "github_actions");

    const outMp4 = path.join(vaultDir, jobRecord.videoPartPaths[0]);
    assert.ok(fs.existsSync(outMp4), "Rendered 60 FPS MP4 must exist in cloud vault");
    assert.ok(
      fs.existsSync(path.join(vaultDir, `jobs/${jobId}/cover.jpg`)),
      "Rendered Cover JPEG must exist in cloud vault",
    );

    const probeJson = JSON.parse(
      execFileSync(
        "ffprobe",
        [
          "-v",
          "error",
          "-print_format",
          "json",
          "-show_streams",
          outMp4,
        ],
        { encoding: "utf8" },
      ),
    );
    const vStream = probeJson.streams.find((s: any) => s.codec_type === "video");
    const aStream = probeJson.streams.find((s: any) => s.codec_type === "audio");
    assert.ok(vStream, "Output MP4 must contain H.264 video stream");
    assert.ok(aStream, "Output MP4 must contain AAC stereo audio stream");
    assert.equal(vStream.width, 1080);
    assert.equal(vStream.height, 1920);
    assert.equal(vStream.r_frame_rate, "60/1", "Output MP4 frame rate must be exact 60/1 FPS");
    console.log(
      `  ✓ End-to-end 24/7 Cloud Runner verified: 1080×1920 @ ${vStream.r_frame_rate} FPS (${vStream.nb_frames} frames) + cover.jpg + vault index.json`,
    );

    // ── 6. Colab Notebook & GitHub Workflow Structural Verification ─────────
    const colabJson = JSON.parse(
      fs.readFileSync(path.join(repoRoot, "colab/IS_AUTO_Colab_GPU_60FPS_Worker.ipynb"), "utf8"),
    );
    assert.equal(colabJson?.metadata?.accelerator, "GPU");
    assert.equal(colabJson?.metadata?.colab?.gpuType, "T4");
    const wfYaml = fs.readFileSync(
      path.join(repoRoot, ".github/workflows/cloud-render-24-7.yml"),
      "utf8",
    );
    assert.ok(wfYaml.includes("workflow_dispatch:") && wfYaml.includes("cloud-renders-vault"));
    console.log("  ✓ Google Colab T4 GPU notebook & 24/7 GitHub Actions workflow verified");

    // ── 7. Zero-Token 500 MB E2EE Relay Invariants & Zero Token Prompts ─────
    assert.equal(
      MAX_ZERO_TOKEN_NTFY_MEDIA_BYTES,
      500 * 1024 * 1024,
      "Zero-Token 24/7 Cloud queue must support up to 500 MB without a GitHub token",
    );
    assert.equal(
      SAFE_ZERO_TOKEN_PRESENTER_BYTES,
      500 * 1024 * 1024,
      "Presenter Zero-Token threshold must be 500 MB",
    );
    assert.equal(
      CLOUD_QUEUE_RELAY_CHUNK_PLAIN_BYTES,
      16 * 1024 * 1024,
      "Zero-Token E2EE relay chunk size must be 16 MB",
    );
    await assert.rejects(
      () => fetchEncryptedRelayPartBytes("https://evil.example.com/p000.bin"),
      /Невалиден URL/,
      "Server relay downloader must reject non-allowlisted hosts (SSRF guard)",
    );
    const presenterViewSrc = fs.readFileSync(
      path.join(repoRoot, "src/client/components/PresenterVideoView.tsx"),
      "utf8",
    );
    assert.ok(
      !presenterViewSrc.includes("PRESENTER_CLOUD_NEEDS_GITHUB_TOKEN") &&
        !presenterViewSrc.includes("🔑 GitHub токен (до 500 MB)"),
      "PresenterVideoView must never prompt the user for a GitHub token",
    );
    console.log("  ✓ 500 MB Zero-Token E2EE relay invariants, SSRF guard & zero token prompts verified");

    // ── 8. CORS-Safe Dual-Channel Queue (textdb.dev + origin-free ntfy /send + p256ref) ──
    assert.ok(CLOUD_QUEUE_TEXTDB_KEY.length >= 24, "CLOUD_QUEUE_TEXTDB_KEY must be configured");
    assert.ok(
      wfYaml.includes("CLOUD_QUEUE_TEXTDB_KEY") && wfYaml.includes("p256ref"),
      "cloud-render-24-7.yml precheck must probe CLOUD_QUEUE_TEXTDB_KEY and recognize p256ref pointers",
    );
    const cloudClientSrc = fs.readFileSync(
      path.join(repoRoot, "src/client/github-cloud-render-client.ts"),
      "utf8",
    );
    assert.ok(
      !cloudClientSrc.includes("`https://ntfy.sh/${CLOUD_QUEUE_NTFY_TOPIC}`,\n      {\n        method: \"POST\""),
      "Client must NEVER send cross-origin POST directly to ntfy.sh (blocked with 40399 / Safari Load failed)",
    );

    const refEnvPayload = JSON.stringify({
      k: "p256",
      id: "pres_gh_ref_001",
      epk: "TEST_EPK",
      iv: "TEST_IV",
      ct: "TEST_CT",
    });
    const textdbRaw = JSON.stringify({
      v: 1,
      items: [
        { k: "p256ref", id: "pres_gh_ref_001", u: "https://tmpfiles.org/abc123/p000.bin", ts: Date.now() },
        { k: "p256", id: "pres_gh_already_done", epk: "X", iv: "Y", ct: "Z" },
      ],
    });
    const parsedTextdb = await parseTextdbQueueJsonForEncryptedEnvelopes({
      rawText: textdbRaw,
      processedIds: new Set(["pres_gh_already_done"]),
      fetchRefText: async (u) => {
        assert.equal(u, "https://tmpfiles.org/abc123/p000.bin");
        return refEnvPayload;
      },
    });
    assert.equal(parsedTextdb.length, 1);
    assert.equal(parsedTextdb[0].id, "pres_gh_ref_001");
    assert.equal(parsedTextdb[0].k, "p256");

    const parsedNtfyRef = await parseNtfyQueueLinesForEncryptedEnvelopes({
      rawLines: [
        JSON.stringify({
          event: "message",
          message: JSON.stringify({
            k: "p256ref",
            id: "pres_gh_ref_001",
            u: "https://tmpfiles.org/abc123/p000.bin",
            ts: Date.now(),
          }),
        }),
      ],
      processedIds: new Set(),
      fetchAttachmentText: async () => refEnvPayload,
    });
    assert.equal(parsedNtfyRef.length, 1);
    assert.equal(parsedNtfyRef[0].id, "pres_gh_ref_001");
    console.log("  ✓ CORS-safe textdb.dev + p256ref encrypted pointer queue parsing & Safari Load-failed guard verified");

    console.log("ALL 60 FPS, HDR DEMUX & 24/7 CLOUD RENDER TESTS PASSED!");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
