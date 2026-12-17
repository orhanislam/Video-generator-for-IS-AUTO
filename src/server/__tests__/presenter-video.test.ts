import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { trimAndCalibrateSpeechPcm } from "../../shared/acoustic-subtitle-aligner.js";
import {
  alignDisplayWordsWithNeuralCtc,
  expandSingleDisplayWordToSpokenPieces,
  forcedAlignCtcViterbi,
} from "../../shared/neural-ctc-forced-aligner.js";
import {
  alignPresenterWordsToAudioPcm,
  applyIsAutoBulgarianGlossary,
  buildPresenterSubtitleCues,
  buildSubtitleTimelineRulerTicks,
  computeSmartKeepIntervals,
  computeSubtitleTimelineLanes,
  DEFAULT_PRESENTER_EDIT_OPTIONS,
  drawPresenterOverlayFrame,
  evaluatePresenterDiagnostics,
  formatPresenterCuesToSrt,
  mergeProtectedRangesWithCues,
  movePresenterCueOnTimeline,
  parseFlexibleTimestampSec,
  parseGeminiPresenterTranscriptJson,
  parseSrtToPresenterCues,
  planAcousticSpeechChunks,
  realignPresenterCuesWithAlignedWords,
  remapCuesAfterJumpCuts,
  resizePresenterCueOnTimeline,
  resolveEffectivePresenterEdits,
  resolvePresenterOutputSpec,
  resolvePresenterPreviewTimeSec,
  retimeEditedCueWords,
  sanitizeGeminiApiKey,
  scalePresenterCueWordsToRange,
  selectActivePresenterCueAndWord,
  shiftPresenterCuesByOffset,
  shouldAcceptPresenterVideoTimeUpdate,
  splitPresenterCueAtTime,
  type PresenterSubtitleCue,
  type PresenterWordTiming,
} from "../../shared/presenter-video-engine.js";
import { extractMp4AudioTrimOffsetSec } from "../../shared/mp4-aac-extractor.js";
import {
  createPresenterVideoSession,
  getPresenterRenderJob,
  startPresenterVideoRenderJob,
} from "../presenter-video-processor.js";
import { executeCloudJobEnvelope } from "../../../scripts/run-cloud-render-job.js";
import type {
  CloudVaultJobRecord,
  GitHubCloudJobEnvelope,
} from "../../client/github-cloud-render-client.js";

function hasFfmpeg(): boolean {
  try {
    execFileSync("ffmpeg", ["-version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

async function runTests(): Promise<void> {
  console.log("1) Testing IS AUTO Bulgarian Automotive Glossary...");
  const corrected = applyIsAutoBulgarianGlossary(
    "Здравейте от ис ауто, ъъъ, това е мерцедес бенц амг фор матик с 340 конски сили, дистроник, бурместър и цена 29900 евро, 2021 година.",
  );
  assert.ok(corrected.includes("IS AUTO"), `Expected IS AUTO, got: ${corrected}`);
  assert.ok(corrected.includes("Mercedes-Benz"), `Expected Mercedes-Benz, got: ${corrected}`);
  assert.ok(corrected.includes("AMG"), `Expected AMG, got: ${corrected}`);
  assert.ok(corrected.includes("4MATIC"), `Expected 4MATIC, got: ${corrected}`);
  assert.ok(corrected.includes("340 к.с."), `Expected 340 к.с., got: ${corrected}`);
  assert.ok(corrected.includes("Distronic"), `Expected Distronic, got: ${corrected}`);
  assert.ok(corrected.includes("Burmester"), `Expected Burmester, got: ${corrected}`);
  assert.ok(corrected.includes("29 900 €"), `Expected 29 900 €, got: ${corrected}`);
  assert.ok(corrected.includes("2021 г."), `Expected 2021 г., got: ${corrected}`);
  assert.ok(!corrected.includes("ъъъ"), `Expected filler removed, got: ${corrected}`);

  console.log("2) Testing Retention-First Subtitle Phrasing & No-Orphan Prepositions...");
  const rawWords: PresenterWordTiming[] = [
    { text: "Днес", startSec: 0.1, endSec: 0.4 },
    { text: "ви", startSec: 0.42, endSec: 0.55 },
    { text: "показваме", startSec: 0.56, endSec: 1.05 },
    { text: "в", startSec: 1.08, endSec: 1.18 },
    { text: "ис", startSec: 1.2, endSec: 1.38 },
    { text: "ауто", startSec: 1.4, endSec: 1.65 },
    { text: "340", startSec: 1.7, endSec: 2.0 },
    { text: "конски", startSec: 2.02, endSec: 2.28 },
    { text: "сили", startSec: 2.3, endSec: 2.55 },
    { text: "за", startSec: 2.58, endSec: 2.7 },
    { text: "29", startSec: 2.72, endSec: 2.95 },
    { text: "900", startSec: 2.96, endSec: 3.2 },
    { text: "евро.", startSec: 3.22, endSec: 3.6 },
  ];
  const cues = buildPresenterSubtitleCues(rawWords, { maxWordsPerCue: 3 });
  assert.ok(cues.length >= 2, `Expected >=2 cues, got ${cues.length}`);
  for (const cue of cues) {
    const lastWord = cue.words[cue.words.length - 1].text.replace(/[.,!?]+$/g, "").toLowerCase();
    assert.notEqual(lastWord, "в", `Orphaned preposition 'в' at end of cue: ${cue.text}`);
    assert.notEqual(lastWord, "за", `Orphaned preposition 'за' at end of cue: ${cue.text}`);
  }
  const allCueText = cues.map((c) => c.text).join(" | ");
  assert.ok(allCueText.includes("29 900 €"), `Expected grouped price '29 900 €', got: ${allCueText}`);

  console.log("3) Testing SRT Export/Import Round-Trip & Manual Edit Retiming...");
  const srt = formatPresenterCuesToSrt(cues);
  assert.ok(srt.includes("-->"), "Expected valid SRT arrow syntax");
  const reparsed = parseSrtToPresenterCues(srt);
  assert.equal(reparsed.length, cues.length);
  const retimed = retimeEditedCueWords(reparsed[0], "Нов автомобил амг с 450 конски сили");
  assert.ok(retimed.text.includes("AMG") && retimed.text.includes("450 к.с."));
  assert.ok(retimed.words.length >= 3);
  assert.equal(retimed.words[0].startSec, retimed.startSec);

  console.log("4) Testing Smart Jump-Cuts & Engine-Sound Protection...");
  const keeps = computeSmartKeepIntervals({
    durationSec: 12.0,
    silenceRanges: [
      { startSec: 0, endSec: 0.8, durationSec: 0.8 }, // leading edge silence -> trim
      { startSec: 3.0, endSec: 4.5, durationSec: 1.5 }, // internal dead pause -> trim
      { startSec: 7.0, endSec: 8.6, durationSec: 1.6 }, // overlaps protected engine rev -> KEEP!
      { startSec: 11.2, endSec: 12.0, durationSec: 0.8 }, // trailing edge silence -> trim
    ],
    protectedRanges: [{ startSec: 6.8, endSec: 9.0 }],
  });
  assert.equal(keeps.length, 2, `Expected 2 keep segments (engine rev protected), got ${keeps.length}`);
  const remapped = remapCuesAfterJumpCuts(
    [
      {
        id: "c1",
        startSec: 1.2,
        endSec: 2.5,
        text: "Тест",
        words: [{ text: "Тест", startSec: 1.2, endSec: 2.5 }],
      },
      {
        id: "c2",
        startSec: 5.0,
        endSec: 6.0,
        text: "След пауза",
        words: [
          { text: "След", startSec: 5.0, endSec: 5.4 },
          { text: "пауза", startSec: 5.45, endSec: 6.0 },
        ],
      },
    ],
    keeps,
  );
  assert.ok(remapped[0].startSec < 1.0, "Leading silence should shift cue #1 earlier");
  assert.ok(remapped[1].startSec < 4.0, "Internal jump-cut should shift cue #2 earlier");

  console.log("5) Testing Diagnostic-First Decision Engine ('Обработвай само ако е нужно')...");
  const cleanDiag = evaluatePresenterDiagnostics(
    {
      width: 1080,
      height: 1920,
      fps: 60,
      durationSec: 25,
      codec: "h264",
      pixFmt: "yuv420p",
      hasAudio: true,
      integratedLufs: -14.2,
      truePeakDbtp: -1.4,
      noiseFloorDb: -52,
      meanLuma: 128,
      contrastStd: 54,
      shakeRmsPx: 1.1,
      silenceRanges: [],
    },
    "9:16",
  );
  const cleanEdits = resolveEffectivePresenterEdits(cleanDiag, DEFAULT_PRESENTER_EDIT_OPTIONS);
  assert.equal(cleanEdits.stabilize, false, "Clean stable footage must skip stabilization");
  assert.equal(cleanEdits.denoise, false, "Clean quiet audio must skip denoise");
  assert.equal(cleanEdits.hdrTonemap, false, "SDR footage must skip HDR tonemap");
  assert.equal(cleanEdits.colorBoost, false, "Well-exposed footage must skip color boost");
  assert.equal(cleanEdits.trimSilences, false, "Tight speech must skip jump-cuts");

  const roughDiag = evaluatePresenterDiagnostics(
    {
      width: 1920,
      height: 1080,
      fps: 30,
      durationSec: 25,
      codec: "hevc",
      pixFmt: "yuv420p10le",
      colorTransfer: "arib-std-b67",
      colorPrimaries: "bt2020",
      hasAudio: true,
      integratedLufs: -23.5,
      truePeakDbtp: -0.1,
      noiseFloorDb: -28,
      meanLuma: 62,
      contrastStd: 24,
      shakeRmsPx: 5.8,
      silenceRanges: [{ startSec: 5.0, endSec: 6.8, durationSec: 1.8 }],
    },
    "9:16",
  );
  const roughEdits = resolveEffectivePresenterEdits(roughDiag, DEFAULT_PRESENTER_EDIT_OPTIONS);
  assert.equal(roughEdits.hdrTonemap, true);
  assert.equal(roughEdits.stabilize, true);
  assert.equal(roughEdits.denoise, true);
  assert.equal(roughEdits.trimSilences, true);
  assert.equal(roughEdits.reframe, true);

  console.log("6) Testing Gemini Transcript JSON Parser...");
  const parsedGemini = parseGeminiPresenterTranscriptJson(
    "```json\n" +
      JSON.stringify({
        words: [
          { text: "Здравейте", startSec: 0.2, endSec: 0.7 },
          { text: "от", startSec: 0.72, endSec: 0.85 },
          { text: "ис ауто", startSec: 0.88, endSec: 1.4 },
          { text: "с", startSec: 1.45, endSec: 1.55 },
          { text: "360 градуса камера", startSec: 1.6, endSec: 2.4 },
        ],
        callouts: [{ startSec: 1.5, endSec: 4.5, text: "360 градуса камера • амг" }],
        engineSoundRanges: [{ startSec: 5.0, endSec: 7.5 }],
      }) +
      "\n```",
    10,
  );
  assert.ok(parsedGemini.fullText.includes("IS AUTO"));
  assert.ok(parsedGemini.fullText.includes("360°"));
  assert.equal(parsedGemini.callouts.length, 1);
  assert.ok(parsedGemini.callouts[0].text.includes("AMG"));
  assert.equal(parsedGemini.engineSoundRanges.length, 1);

  console.log("6b) Testing Regression Guards (Masked API keys, MM:SS/ms timestamps, paused preview, empty-word self-heal, speech-protected jump-cuts)...");
  assert.equal(sanitizeGeminiApiKey("••••••••••••"), "");
  assert.equal(sanitizeGeminiApiKey("********"), "");
  assert.equal(sanitizeGeminiApiKey("AIzaSyRealKey123456"), "AIzaSyRealKey123456");

  assert.equal(parseFlexibleTimestampSec("00:01.25"), 1.25);
  assert.equal(parseFlexibleTimestampSec("01:02:03,500"), 3723.5);
  assert.equal(parseFlexibleTimestampSec("2.4s"), 2.4);

  const parsedMmss = parseGeminiPresenterTranscriptJson(
    JSON.stringify({
      words: [
        { word: "Нов", start_time: "00:00.50", end_time: "00:01.00" },
        { word: "Mercedes", start_time: "00:01.05", end_time: "00:01.80" },
        { word: "340", start_time: "00:01.85", end_time: "00:02.20" },
        { word: "к.с.", start_time: "00:02.22", end_time: "00:02.60" },
      ],
    }),
    10,
  );
  assert.ok(parsedMmss.cues.length >= 1);
  assert.ok(Number.isFinite(parsedMmss.cues[0].startSec));
  assert.equal(parsedMmss.cues[0].startSec, 0.5);
  assert.ok(parsedMmss.fullText.includes("340 к.с."));

  const parsedMillis = parseGeminiPresenterTranscriptJson(
    JSON.stringify([
      { text: "Тест", start: 1200, end: 1800 },
      { text: "видео", start: 1900, end: 2600 },
    ]),
    8,
  );
  assert.equal(parsedMillis.cues[0].startSec, 1.2);
  assert.equal(parsedMillis.cues[0].endSec, 2.6);

  // Cue-protected jump-cuts must NEVER cut out a spoken subtitle cue even if silence detector flagged it
  const protectedWithSpeech = mergeProtectedRangesWithCues([], [
    { id: "s1", startSec: 3.1, endSec: 4.4, text: "Тиха реч", words: [] },
  ]);
  const keepsWithSpeech = computeSmartKeepIntervals({
    durationSec: 10,
    silenceRanges: [{ startSec: 3.0, endSec: 4.6, durationSec: 1.6 }],
    protectedRanges: protectedWithSpeech,
  });
  assert.equal(keepsWithSpeech.length, 1, "Spoken cue must protect interval from being jump-cut");
  assert.equal(keepsWithSpeech[0].srcEnd, 10);

  // Paused preview at t=0 + empty-words self-heal must still draw visible subtitle pixels!
  {
    const cPaused = createCanvas(1080, 1920);
    const ctxPaused = cPaused.getContext("2d");
    drawPresenterOverlayFrame({
      ctx: ctxPaused as any,
      width: 1080,
      height: 1920,
      timeSec: 0,
      cues: [{ id: "late", startSec: 1.8, endSec: 3.2, text: "MERCEDES AMG", words: [] }],
      callouts: [],
      options: DEFAULT_PRESENTER_EDIT_OPTIONS,
      previewFirstWhenPaused: true,
    });
    const dPaused = ctxPaused.getImageData(132, 1072, 830 - 132, 1290 - 1072).data;
    let pausedAlpha = 0;
    for (let i = 3; i < dPaused.length; i += 4) if (dPaused[i] > 20) pausedAlpha++;
    assert.ok(pausedAlpha > 2000, `Paused preview at t=0 must draw first cue, got ${pausedAlpha}px`);
  }

  console.log("7) Testing Pixel-Level TikTok Safe-Zone Audit across all 3 IS AUTO subtitle styles...");
  for (const style of ["capcut_pro", "luxury_glass", "minimal_editorial"] as const) {
    const c = createCanvas(1080, 1920);
    const ctx = c.getContext("2d");
    drawPresenterOverlayFrame({
      ctx: ctx as any,
      width: 1080,
      height: 1920,
      timeSec: 1.0,
      cues: [
        {
          id: "t1",
          startSec: 0.5,
          endSec: 2.5,
          text: "MERCEDES AMG 340 К.С.",
          words: [
            { text: "MERCEDES", startSec: 0.5, endSec: 0.9 },
            { text: "AMG", startSec: 0.92, endSec: 1.3, isHighlight: true },
            { text: "340 к.с.", startSec: 1.35, endSec: 2.5, isHighlight: true },
          ],
        },
      ],
      callouts: [],
      options: {
        ...DEFAULT_PRESENTER_EDIT_OPTIONS,
        captionStyle: style,
        showTopBrandBadge: true,
        carTitle: "Mercedes GLE 400d",
        carPriceText: "64 900 €",
      },
      showSafeZoneGuide: false,
    });
    const imgData = ctx.getImageData(0, 0, 1080, 1920).data;
    let forbiddenPixels = 0;
    let safeSubtitlePixels = 0;
    for (let y = 0; y < 1920; y++) {
      for (let x = 0; x < 1080; x++) {
        const a = imgData[(y * 1080 + x) * 4 + 3];
        if (a <= 10) continue;
        const inTopForbidden = y < 240;
        const inBottomForbidden = y >= 1290;
        const inRightForbidden = y >= 640 && x >= 830;
        if (inTopForbidden || inBottomForbidden || inRightForbidden) {
          forbiddenPixels++;
        }
        if (y >= 1072 && y < 1290 && x >= 132 && x < 830) {
          safeSubtitlePixels++;
        }
      }
    }
    assert.equal(
      forbiddenPixels,
      0,
      `Style ${style} leaked ${forbiddenPixels} pixels into TikTok forbidden UI zone!`,
    );
    assert.ok(
      safeSubtitlePixels > 2000,
      `Style ${style} rendered too few subtitle pixels (${safeSubtitlePixels})`,
    );
  }

  if (hasFfmpeg()) {
    console.log("8) Running Real End-to-End FFmpeg Diagnostic + Render + Burned-In Subtitle Pixel Audit (including non-zero PTS start_time)...");
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "isauto-presenter-test-"));
    const sampleMp4 = path.join(tmpDir, "sample_presenter.mp4");
    // Generate a 4-second dark-navy 720x1280 synthetic presenter video with non-zero start_time (5.0s)
    execFileSync("ffmpeg", [
      "-hide_banner",
      "-v",
      "error",
      "-y",
      "-f",
      "lavfi",
      "-i",
      "color=c=0x102030:s=720x1280:r=30:d=4",
      "-f",
      "lavfi",
      "-i",
      "sine=frequency=440:sample_rate=48000:duration=4",
      "-af",
      "volume='if(lt(t,1.1),0,0.22)':eval=frame",
      "-output_ts_offset",
      "5.0",
      "-c:v",
      "libx264",
      "-pix_fmt",
      "yuv420p",
      "-c:a",
      "aac",
      "-b:a",
      "128k",
      sampleMp4,
    ]);

    const bytes = await fs.readFile(sampleMp4);
    const session = await createPresenterVideoSession({
      bytes,
      filenameHint: "mercedes_walkaround.mp4",
      aspectRatio: "9:16",
    });
    assert.equal(session.diagnostics.isPortrait, true);
    assert.equal(session.diagnostics.hasAudio, true);
    assert.ok(session.diagnostics.durationSec >= 3.8);

    const jobStart = startPresenterVideoRenderJob({
      sessionId: session.sessionId,
      cues: [
        {
          id: "c1",
          startSec: 1.2,
          endSec: 2.4,
          text: "Здравейте от IS AUTO",
          words: [
            { text: "Здравейте", startSec: 1.2, endSec: 1.6 },
            { text: "от", startSec: 1.62, endSec: 1.8 },
            { text: "IS AUTO", startSec: 1.82, endSec: 2.4, isHighlight: true },
          ],
        },
        {
          id: "c2",
          startSec: 2.5,
          endSec: 3.8,
          text: "340 к.с. 4MATIC",
          words: [
            { text: "340 к.с.", startSec: 2.5, endSec: 3.1, isHighlight: true },
            { text: "4MATIC", startSec: 3.15, endSec: 3.8, isHighlight: true },
          ],
        },
      ],
      callouts: [{ id: "co1", startSec: 2.5, endSec: 3.8, text: "340 К.С. • 4MATIC" }],
      options: {
        ...DEFAULT_PRESENTER_EDIT_OPTIONS,
        carTitle: "Mercedes-Benz GLE 400d",
        carPriceText: "64 900 €",
        showTopBrandBadge: true,
        autoTrimSilences: "auto",
      },
    });

    // Wait up to 45s for server render completion
    let finished = getPresenterRenderJob(jobStart.jobId);
    const deadline = Date.now() + 45_000;
    while (finished && finished.status !== "completed" && finished.status !== "failed") {
      if (Date.now() > deadline) throw new Error("Presenter render test timed out");
      await new Promise((r) => setTimeout(r, 300));
      finished = getPresenterRenderJob(jobStart.jobId);
    }
    assert.equal(DEFAULT_PRESENTER_EDIT_OPTIONS.targetFps, 60);
    assert.equal(DEFAULT_PRESENTER_EDIT_OPTIONS.qualityPreset, "max");
    const max916 = resolvePresenterOutputSpec(DEFAULT_PRESENTER_EDIT_OPTIONS, 30);
    assert.equal(max916.width, 1080);
    assert.equal(max916.height, 1920);
    assert.equal(max916.fps, 60);
    assert.equal(max916.ffmpegCrf, 14);
    assert.equal(max916.webCodecsBitrateBps, 24_000_000);
    assert.equal(max916.audioBitrateKbps, 256);
    const max169 = resolvePresenterOutputSpec({ aspectRatio: "16:9", targetFps: 60, qualityPreset: "max" }, 30);
    assert.equal(max169.width, 1920);
    assert.equal(max169.height, 1080);
    const bal30 = resolvePresenterOutputSpec({ aspectRatio: "9:16", targetFps: 30, qualityPreset: "balanced" }, 30);
    assert.equal(bal30.fps, 30);
    assert.equal(bal30.ffmpegCrf, 16);

    assert.equal(finished?.status, "completed", `Render failed: ${finished?.error}`);
    assert.ok(finished?.qaReport?.passed, `QA report did not pass: ${JSON.stringify(finished?.qaReport)}`);
    assert.equal(finished?.qaReport?.resolution, "1080×1920");
    assert.ok(
      (finished?.qaReport?.fps ?? 0) >= 59.5,
      `Expected true 60 FPS output even from 30fps input, got ${finished?.qaReport?.fps}fps`,
    );
    assert.equal(finished?.qaReport?.hasBFrames, 0);
    assert.equal(finished?.qaReport?.pixFmt, "yuv420p");
    assert.equal(finished?.qaReport?.audioSampleRate, 48000);
    assert.ok(
      (finished?.qaReport?.audioBitrateKbps ?? 0) >= 200,
      `Expected high-quality ~256kbps AAC audio, got ${finished?.qaReport?.audioBitrateKbps}kbps`,
    );
    assert.equal(finished?.qaReport?.blackFramesCount, 0);
    assert.equal(finished?.qaReport?.halalCompliant, true);
    assert.ok(finished?.videoUrl?.startsWith("/media/renders/"), `Expected /media/renders/ videoUrl, got ${finished?.videoUrl}`);
    assert.ok(finished?.srtUrl?.startsWith("/media/renders/") && finished?.srtUrl?.endsWith(".srt"));

    // Extract a mid-speech frame from the FINAL rendered MP4 and assert actual bright/red subtitle pixels!
    const renderedMp4 = finished!.renderedJob!.videoFilePath!;
    const framePng = path.join(tmpDir, "rendered_sub_check.png");
    execFileSync("ffmpeg", [
      "-hide_banner",
      "-v",
      "error",
      "-y",
      "-ss",
      "1.2",
      "-i",
      renderedMp4,
      "-frames:v",
      "1",
      framePng,
    ]);
    const frameImg = await loadImage(framePng);
    const fc = createCanvas(frameImg.width, frameImg.height);
    const fctx = fc.getContext("2d");
    fctx.drawImage(frameImg, 0, 0);
    const subBox = fctx.getImageData(132, 1072, 830 - 132, 1290 - 1072).data;
    let brightSubPx = 0;
    let redPillPx = 0;
    for (let i = 0; i < subBox.length; i += 4) {
      if (subBox[i] > 150 && subBox[i + 1] > 150 && subBox[i + 2] > 150) brightSubPx++;
      if (subBox[i] > 160 && subBox[i + 1] < 90 && subBox[i + 2] < 90) redPillPx++;
    }
    assert.ok(
      brightSubPx > 1500 && redPillPx > 1000,
      `Expected burned-in subtitles in rendered MP4 (got bright=${brightSubPx}px, redPill=${redPillPx}px)`,
    );
    console.log(
      `   ✔ End-to-End FFmpeg QA PASS: ${finished?.qaReport?.score}/100 (${finished?.qaReport?.resolution} @ ${finished?.qaReport?.fps}fps, ${finished?.qaReport?.integratedLufs} LUFS, burned-in subtitles: ${brightSubPx} white px + ${redPillPx} crimson pill px)`,
    );

    // Cleanup synthetic test artifacts from step 8
    if (finished?.renderedJob?.videoFilePath) {
      await fs.rm(finished.renderedJob.videoFilePath, { force: true }).catch(() => {});
    }
    if (finished?.renderedJob?.coverFilePath) {
      await fs.rm(finished.renderedJob.coverFilePath, { force: true }).catch(() => {});
    }

    console.log("9) Running End-to-End 24/7 Cloud Envelope Test (kind: 'presenter_video' -> cloud-renders-vault)...");
    const cloudStagingDir = path.join(tmpDir, "cloud_staging");
    const cloudVaultDir = path.join(tmpDir, "cloud_vault");
    await fs.mkdir(path.join(cloudStagingDir, "media"), { recursive: true });
    await fs.mkdir(cloudVaultDir, { recursive: true });

    const halfIdx = Math.floor(bytes.length / 2);
    await fs.writeFile(
      path.join(cloudStagingDir, "media", "presenter_source.mp4.part000"),
      bytes.subarray(0, halfIdx),
    );
    await fs.writeFile(
      path.join(cloudStagingDir, "media", "presenter_source.mp4.part001"),
      bytes.subarray(halfIdx),
    );

    const cloudJobId = `pres_gh_test_${Date.now()}`;
    const cloudEnvelope: GitHubCloudJobEnvelope = {
      version: 1,
      jobId: cloudJobId,
      kind: "presenter_video",
      createdAt: Date.now(),
      targetFps: 60,
      mediaSlots: [
        {
          slot: "presenter_source",
          filename: "iphone_presenter.mp4",
          ext: ".mp4",
          totalBytes: bytes.length,
          partPaths: [
            "media/presenter_source.mp4.part000",
            "media/presenter_source.mp4.part001",
          ],
        },
      ],
      presenterPayload: {
        filename: "iphone_presenter.mp4",
        cues: [
          {
            id: "c1",
            startSec: 1.2,
            endSec: 3.4,
            text: "IS AUTO 24/7 ОБЛАК",
            words: [
              { text: "IS", startSec: 1.2, endSec: 1.5 },
              { text: "AUTO", startSec: 1.52, endSec: 2.0 },
              { text: "24/7", startSec: 2.05, endSec: 2.6, isHighlight: true },
              { text: "ОБЛАК", startSec: 2.65, endSec: 3.4, isHighlight: true },
            ],
          },
        ],
        callouts: [],
        options: {
          ...DEFAULT_PRESENTER_EDIT_OPTIONS,
          carTitle: "BMW X5 M50d",
          carPriceText: "59 900 €",
          autoTrimSilences: "off",
        },
      },
    };

    await executeCloudJobEnvelope({
      envelope: cloudEnvelope,
      vaultDir: cloudVaultDir,
      stagingDir: cloudStagingDir,
      jobIdOverride: cloudJobId,
    });

    const vaultJobJson = JSON.parse(
      await fs.readFile(path.join(cloudVaultDir, "jobs", cloudJobId, "job.json"), "utf-8"),
    ) as CloudVaultJobRecord;
    assert.equal(vaultJobJson.job.status, "completed");
    assert.equal(vaultJobJson.job.cloudProvider, "github_actions");
    assert.ok(vaultJobJson.videoPartPaths.length >= 1, "Expected rendered MP4 part in vault");
    assert.ok(vaultJobJson.srtText?.includes("IS AUTO 24/7 ОБЛАК"), "Expected SRT text stored in vault record");
    assert.ok(vaultJobJson.qaReport?.passed, `Expected cloud QA pass, got ${JSON.stringify(vaultJobJson.qaReport)}`);
    assert.equal(vaultJobJson.qaReport?.resolution, "1080×1920");
    assert.ok((vaultJobJson.qaReport?.fps ?? 0) >= 59.5);
    const vaultMp4Stat = await fs.stat(path.join(cloudVaultDir, vaultJobJson.videoPartPaths[0]));
    assert.ok(vaultMp4Stat.size > 20_000, `Expected non-empty vault MP4, got ${vaultMp4Stat.size} bytes`);
    console.log(
      `   ✔ 24/7 Cloud presenter_video E2E PASS: ${vaultJobJson.qaReport?.resolution} @ ${vaultJobJson.qaReport?.fps}fps, QA ${vaultJobJson.qaReport?.score}/100, ${(vaultMp4Stat.size / 1024).toFixed(0)} KB`,
    );

    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  } else {
    console.log("8) Skipping live FFmpeg test (ffmpeg not installed in this shell).");
  }

  console.log("10) Testing 5ms Acoustic Word Sync, Natural-Pause Chunker, MP4 elst Trim Parser & Live Sync Nudge...");
  // 10a. MP4 edts/elst AAC priming (2112 samples @ 48kHz = 0.044s) & trimmed clip offset (2.0s)
  {
    const makeBox = (type: string, body: Uint8Array): Uint8Array => {
      const out = new Uint8Array(8 + body.length);
      const dv = new DataView(out.buffer);
      dv.setUint32(0, out.length, false);
      for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
      out.set(body, 8);
      return out;
    };
    const concat = (...arrs: Uint8Array[]): Uint8Array => {
      const len = arrs.reduce((s, a) => s + a.length, 0);
      const out = new Uint8Array(len);
      let off = 0;
      for (const a of arrs) {
        out.set(a, off);
        off += a.length;
      }
      return out;
    };
    const buildSynthAudioMp4 = (movieTimescale: number, mediaTimescale: number, mediaTime: number): Uint8Array => {
      // mvhd v0: 4(ver/flags)+4(ctime)+4(mtime)+4(timescale)+4(dur) = 20+ bytes
      const mvhdBody = new Uint8Array(100);
      new DataView(mvhdBody.buffer).setUint32(12, movieTimescale, false);
      // mdhd v0: timescale at offset 12
      const mdhdBody = new Uint8Array(24);
      new DataView(mdhdBody.buffer).setUint32(12, mediaTimescale, false);
      // hdlr: handler_type='soun' at offset 8
      const hdlrBody = new Uint8Array(24);
      hdlrBody[8] = "s".charCodeAt(0);
      hdlrBody[9] = "o".charCodeAt(0);
      hdlrBody[10] = "u".charCodeAt(0);
      hdlrBody[11] = "n".charCodeAt(0);
      // elst v0: 4(ver/flags)+4(entryCount=1)+4(segDur)+4(mediaTime)+4(rate)
      const elstBody = new Uint8Array(20);
      const elstDv = new DataView(elstBody.buffer);
      elstDv.setUint32(4, 1, false);
      elstDv.setUint32(8, movieTimescale * 10, false);
      elstDv.setInt32(12, mediaTime, false);
      elstDv.setUint32(16, 0x00010000, false);
      const edts = makeBox("edts", makeBox("elst", elstBody));
      const mdia = makeBox("mdia", concat(makeBox("mdhd", mdhdBody), makeBox("hdlr", hdlrBody)));
      const trak = makeBox("trak", concat(edts, mdia));
      return makeBox("moov", concat(makeBox("mvhd", mvhdBody), trak));
    };

    const aacPrimingMp4 = buildSynthAudioMp4(1000, 48000, 2112);
    const primingSec = extractMp4AudioTrimOffsetSec(aacPrimingMp4);
    assert.ok(
      Math.abs(primingSec - 0.044) < 0.001,
      `Expected ~0.044s AAC priming trim offset, got ${primingSec}`,
    );

    const trimmedIphoneMp4 = buildSynthAudioMp4(600, 48000, 96000);
    const trimSec = extractMp4AudioTrimOffsetSec(trimmedIphoneMp4);
    assert.ok(
      Math.abs(trimSec - 2.0) < 0.002,
      `Expected 2.0s trimmed clip offset, got ${trimSec}`,
    );
  }

  // 10b. Natural-pause chunk planner on 55s synthetic speech with quiet valleys at 17s & 35s
  {
    const sr = 16000;
    const durSec = 55;
    const pcm = new Float32Array(sr * durSec);
    for (let i = 0; i < pcm.length; i++) {
      const t = i / sr;
      const inValley1 = t >= 16.5 && t <= 17.5;
      const inValley2 = t >= 34.5 && t <= 35.5;
      pcm[i] = inValley1 || inValley2 ? 0 : 0.25 * Math.sin(2 * Math.PI * 260 * t);
    }
    const chunks = planAcousticSpeechChunks(pcm, sr, { targetChunkSec: 16, maxChunkSec: 22 });
    assert.ok(chunks.length >= 3, `Expected >= 3 chunks for 55s audio, got ${chunks.length}`);
    for (const ch of chunks) {
      assert.ok(
        ch.endSec - ch.startSec <= 22.05,
        `Chunk duration ${(ch.endSec - ch.startSec).toFixed(2)}s exceeded maxChunkSec 22s`,
      );
    }
    assert.ok(
      Math.abs(chunks[0].endSec - 17.0) <= 0.7,
      `Expected first chunk boundary inside quiet valley ~17s, got ${chunks[0].endSec.toFixed(2)}s`,
    );
    assert.ok(
      Math.abs(chunks[1].endSec - 35.0) <= 0.7,
      `Expected second chunk boundary inside quiet valley ~35s, got ${chunks[1].endSec.toFixed(2)}s`,
    );
  }

  // 10c. 5ms Acoustic Forced Alignment snaps drifted Gemini timestamps (+0.65s early/late) onto real vocal onsets!
  {
    const sr = 16000;
    const durSec = 8.0;
    const pcm = new Float32Array(sr * durSec);
    const addSpeechBurst = (startSec: number, endSec: number) => {
      const s0 = Math.floor(startSec * sr);
      const s1 = Math.min(pcm.length, Math.floor(endSec * sr));
      for (let i = s0; i < s1; i++) {
        const t = i / sr;
        // Voiced speech formants (220Hz + 660Hz + 1400Hz)
        pcm[i] =
          0.22 * Math.sin(2 * Math.PI * 220 * t) +
          0.14 * Math.sin(2 * Math.PI * 660 * t) +
          0.08 * Math.sin(2 * Math.PI * 1400 * t);
      }
    };
    // Phrase 1 really spoken at 1.40s..3.20s; breath pause 3.20s..4.60s; Phrase 2 really spoken at 4.60s..6.40s
    addSpeechBurst(1.4, 3.2);
    addSpeechBurst(4.6, 6.4);

    // Simulate badly drifted Gemini timestamps (0.65s too early on phrase 1, 0.55s too late on phrase 2!)
    const driftedWords: PresenterWordTiming[] = [
      { text: "Здравейте", startSec: 0.75, endSec: 1.45 },
      { text: "от", startSec: 1.48, endSec: 1.75 },
      { text: "IS AUTO", startSec: 1.8, endSec: 2.55 },
      { text: "Mercedes", startSec: 5.15, endSec: 5.9 },
      { text: "AMG", startSec: 5.95, endSec: 6.95 },
    ];

    const aligned = alignPresenterWordsToAudioPcm({
      words: driftedWords,
      pcm,
      sampleRate: sr,
      chunkOffsetSec: 0,
      totalDurationSec: durSec,
    });

    assert.equal(aligned.length, driftedWords.length);
    assert.ok(
      Math.abs(aligned[0].startSec - 1.4) <= 0.12,
      `Expected word #1 ('Здравейте') snapped near real vocal onset 1.40s, got ${aligned[0].startSec}s`,
    );
    assert.ok(
      Math.abs(aligned[3].startSec - 4.6) <= 0.18,
      `Expected phrase #2 word ('Mercedes') snapped near real vocal onset 4.60s, got ${aligned[3].startSec}s`,
    );
    for (let i = 1; i < aligned.length; i++) {
      assert.ok(
        aligned[i].startSec >= aligned[i - 1].endSec - 0.002,
        `Aligned words must remain strictly monotonic: ${JSON.stringify(aligned)}`,
      );
    }

    // 10d. Live sync nudge helper shifts cues and word timings cleanly
    const builtCues = buildPresenterSubtitleCues(aligned, { maxWordsPerCue: 3 });
    const shifted = shiftPresenterCuesByOffset(builtCues, -0.15, durSec);
    assert.ok(
      Math.abs(shifted[0].startSec - Math.max(0, builtCues[0].startSec - 0.15)) < 0.002,
    );
    assert.ok(
      Math.abs(shifted[0].words[0].startSec - Math.max(0, builtCues[0].words[0].startSec - 0.15)) < 0.002,
    );
  }

  console.log("11) Testing Zero-Lag Switching, Bulgarian Automotive Spoken Expansion, CTC Viterbi & OmniASR Neural CTC (ms) Accuracy...");
  // 11a. Zero-lag word & cue handoff (fixes legacy +45ms switching lag!)
  {
    const testCues: PresenterSubtitleCue[] = [
      {
        id: "c1",
        startSec: 0.5,
        endSec: 1.2,
        text: "Здравейте от IS AUTO",
        words: [
          { text: "Здравейте", startSec: 0.5, endSec: 0.85 },
          { text: "от", startSec: 0.85, endSec: 1.0 },
          { text: "IS AUTO", startSec: 1.0, endSec: 1.2, isHighlight: true },
        ],
      },
      {
        id: "c2",
        startSec: 1.2,
        endSec: 2.1,
        text: "340 к.с. 4MATIC",
        words: [
          { text: "340 к.с.", startSec: 1.2, endSec: 1.65, isHighlight: true },
          { text: "4MATIC", startSec: 1.65, endSec: 2.1, isHighlight: true },
        ],
      },
    ];
    const atW1Start = selectActivePresenterCueAndWord(testCues, 0.85);
    assert.equal(atW1Start?.cue.id, "c1");
    assert.equal(
      atW1Start?.activeWordIndex,
      1,
      `Word #2 ('от') must activate immediately at 0.850s without +45ms lag, got idx=${atW1Start?.activeWordIndex}`,
    );
    const atW2Start = selectActivePresenterCueAndWord(testCues, 1.0);
    assert.equal(atW2Start?.activeWordIndex, 2);
    const atCue2Start = selectActivePresenterCueAndWord(testCues, 1.2);
    assert.equal(
      atCue2Start?.cue.id,
      "c2",
      `Cue #2 must activate immediately at 1.200s handoff without +45ms lag, got ${atCue2Start?.cue.id}`,
    );
    assert.equal(atCue2Start?.activeWordIndex, 0);
    const inSilence = selectActivePresenterCueAndWord(testCues, 2.5);
    assert.equal(inSilence, null, "Silence pause after cue end must hide subtitle cleanly");
  }

  // 11b. Bulgarian automotive display-to-spoken expansion for Neural CTC
  {
    const pricePieces = expandSingleDisplayWordToSpokenPieces({ text: "29 900 €" });
    assert.ok(pricePieces.includes("двадесет") && pricePieces.includes("хиляди") && pricePieces.includes("евро"), `Unexpected price expansion: ${pricePieces.join(" ")}`);
    const hpPieces = expandSingleDisplayWordToSpokenPieces({ text: "340 к.с." });
    assert.ok(hpPieces.includes("триста") && hpPieces.includes("конски") && hpPieces.includes("сили"), `Unexpected hp expansion: ${hpPieces.join(" ")}`);
    const yearPieces = expandSingleDisplayWordToSpokenPieces({ text: "2021 г." });
    assert.ok(yearPieces.includes("две") && yearPieces.includes("хиляди") && yearPieces.includes("година"), `Unexpected year expansion: ${yearPieces.join(" ")}`);
    assert.deepEqual(expandSingleDisplayWordToSpokenPieces({ text: "IS AUTO" }), ["и", "ес", "ауто"]);
    const fourMaticPieces = expandSingleDisplayWordToSpokenPieces({ text: "4MATIC" });
    assert.ok(
      fourMaticPieces.join("").includes("матик") &&
        (fourMaticPieces.join("").includes("фор") || fourMaticPieces.join("").includes("четири")),
      `Unexpected 4MATIC expansion: ${fourMaticPieces.join(" ")}`,
    );
    assert.deepEqual(
      expandSingleDisplayWordToSpokenPieces({ text: "340 к.с.", spoken: "триста и четиридесет коня" }),
      ["триста", "и", "четиридесет", "коня"],
    );
  }

  // 11c. Synthetic CTC Viterbi forced alignment recovers exact frame spans with <star> edges
  {
    const T = 36;
    const C = 6; // 0=blank, 1='а', 2='б', 3='в', 4=sep, 5=<star>
    const emissions = new Float32Array(T * C).fill(-8.0);
    for (let t = 0; t < T; t++) {
      emissions[t * C + 0] = -0.1; // default blank
      emissions[t * C + 5] = -0.35; // edge <star> wildcard
    }
    const paint = (t0: number, t1: number, col: number) => {
      for (let t = t0; t <= t1; t++) {
        emissions[t * C + 0] = -6.0;
        emissions[t * C + col] = -0.02;
      }
    };
    paint(8, 11, 1);
    paint(15, 19, 2);
    paint(24, 27, 3);
    const targets = new Int32Array([5, 1, 2, 3, 5]);
    const { path: vPath } = forcedAlignCtcViterbi(emissions, T, C, targets, 0);
    const firstOf = (col: number) => vPath.indexOf(col);
    const lastOf = (col: number) => vPath.lastIndexOf(col);
    assert.equal(firstOf(1), 8);
    assert.equal(lastOf(1), 11);
    assert.equal(firstOf(2), 15);
    assert.equal(lastOf(2), 19);
    assert.equal(firstOf(3), 24);
    assert.equal(lastOf(3), 27);
  }

  // 11d. realignPresenterCuesWithAlignedWords preserves cue splits/highlights while locking word timestamps
  {
    const origCues: PresenterSubtitleCue[] = [
      {
        id: "custom_1",
        startSec: 0.1,
        endSec: 1.5,
        text: "Нов Mercedes",
        words: [
          { text: "Нов", startSec: 0.1, endSec: 0.6 },
          { text: "Mercedes", startSec: 0.6, endSec: 1.5, isHighlight: true },
        ],
      },
    ];
    const updated = realignPresenterCuesWithAlignedWords(origCues, [
      { text: "Нов", startSec: 0.42, endSec: 0.71 },
      { text: "Mercedes", startSec: 0.74, endSec: 1.38 },
    ]);
    assert.equal(updated[0].id, "custom_1");
    assert.equal(updated[0].startSec, 0.42);
    assert.equal(updated[0].endSec, 1.38);
    assert.equal(updated[0].words[1].isHighlight, true);
  }

  // 11e. Real End-to-End Bulgarian Speech + Noisy Outdoor Engine/Wind OmniASR Neural CTC Benchmark
  if (hasFfmpeg()) {
    const tmpBenchDir = await fs.mkdtemp(path.join(os.tmpdir(), "isauto-neural-ctc-bench-"));
    try {
      const txtPath = path.join(tmpBenchDir, "speech.txt");
      const mp3Path = path.join(tmpBenchDir, "speech.mp3");
      const jsonPath = path.join(tmpBenchDir, "gt.json");
      const pcmPath = path.join(tmpBenchDir, "speech_16k.pcm");
      const scriptText =
        "Здравейте от ИС Ауто Варна! Днес ви представяме страхотен Мерцедес Бенц с триста и четиридесет конски сили, четири матик и цена двадесет и девет хиляди и деветстотин евро.";
      await fs.writeFile(txtPath, scriptText, "utf-8");

      let synthesizedOk = false;
      try {
        execFileSync(
          "python3",
          [
            path.resolve("scripts/edge_tts_align.py"),
            "--text-file",
            txtPath,
            "--voice",
            "bg-BG-BorislavNeural",
            "--rate=-3%",
            "--write-media",
            mp3Path,
            "--write-json",
            jsonPath,
          ],
          { stdio: "pipe", timeout: 45_000 },
        );
        synthesizedOk = true;
      } catch {
        console.log("   ℹ️ Skipping live EdgeTTS neural benchmark (python3/edge-tts offline).");
      }

      if (synthesizedOk) {
        execFileSync("ffmpeg", [
          "-hide_banner",
          "-v",
          "error",
          "-y",
          "-i",
          mp3Path,
          "-ac",
          "1",
          "-ar",
          "16000",
          "-f",
          "s16le",
          pcmPath,
        ]);
        const pcmBuf = await fs.readFile(pcmPath);
        const rawPcm = new Float32Array(Math.floor(pcmBuf.byteLength / 2));
        for (let i = 0; i < rawPcm.length; i++) {
          rawPcm[i] = pcmBuf.readInt16LE(i * 2) / 32768;
        }
        const rawGtWords: Array<{ word: string; start: number; end: number }> = JSON.parse(
          await fs.readFile(jsonPath, "utf-8"),
        );
        // Strip Edge-TTS MP3 encoder priming silence (~80-95ms) so ground-truth timestamps align to waveform sample 0
        const calibrated = trimAndCalibrateSpeechPcm({
          pcm: rawPcm,
          sampleRate: 16000,
          nativeSpokenWords: rawGtWords,
        });
        const cleanPcm = calibrated.pcm;
        const gtWords = calibrated.calibratedNativeWords || rawGtWords;

        const evaluateAccuracy = (
          label: string,
          aligned: Array<{ startSec: number; endSec: number }> | null,
        ) => {
          assert.ok(aligned && aligned.length === gtWords.length, `${label}: neural alignment returned null or wrong length`);
          const startErrsMs = gtWords
            .map((g, i) => Math.abs(aligned[i].startSec - g.start) * 1000)
            .sort((a, b) => a - b);
          const maeMs = startErrsMs.reduce((a, b) => a + b, 0) / startErrsMs.length;
          const medianMs = startErrsMs[Math.floor(startErrsMs.length / 2)];
          const pctLe50 = (startErrsMs.filter((e) => e <= 50).length / startErrsMs.length) * 100;
          console.log(
            `   ✔ OmniASR Neural CTC (${label}): ${gtWords.length} BG words | Start MAE=${maeMs.toFixed(1)}ms | Median=${medianMs.toFixed(1)}ms | ≤50ms: ${pctLe50.toFixed(0)}%`,
          );
          assert.ok(medianMs <= 25, `${label}: expected median start error ≤ 25ms, got ${medianMs.toFixed(1)}ms`);
          assert.ok(maeMs <= 30, `${label}: expected start MAE ≤ 30ms, got ${maeMs.toFixed(1)}ms`);
          assert.ok(pctLe50 >= 90, `${label}: expected ≥90% words ≤ 50ms, got ${pctLe50.toFixed(1)}%`);
        };

        const cleanAligned = await alignDisplayWordsWithNeuralCtc({
          words: gtWords.map((g) => ({ text: g.word })),
          pcm: cleanPcm,
          sampleRate: 16000,
        });
        if (!cleanAligned) {
          console.log("   ℹ️ OmniASR ONNX model unavailable in offline test env; skipped live accuracy assert.");
        } else {
          evaluateAccuracy("Clean BG Speech", cleanAligned);

          // Mix realistic outdoor car lot engine rumble (70Hz/140Hz) + broadband wind noise
          const noisyPcm = new Float32Array(cleanPcm.length);
          let seed = 1337;
          for (let i = 0; i < cleanPcm.length; i++) {
            const t = i / 16000;
            seed = (seed * 1664525 + 1013904223) >>> 0;
            const white = (seed / 0xffffffff) * 2 - 1;
            const engine = 0.032 * Math.sin(2 * Math.PI * 72 * t) + 0.018 * Math.sin(2 * Math.PI * 144 * t);
            noisyPcm[i] = Math.max(-1, Math.min(1, cleanPcm[i] + engine + 0.012 * white));
          }
          const noisyAligned = await alignDisplayWordsWithNeuralCtc({
            words: gtWords.map((g) => ({ text: g.word })),
            pcm: noisyPcm,
            sampleRate: 16000,
          });
          evaluateAccuracy("Noisy Engine+Wind BG Speech", noisyAligned);

          // Non-speech rejection guard: pure 440Hz sine wave must return null instead of bogus timings!
          const sinePcm = new Float32Array(16000 * 3);
          for (let i = 0; i < sinePcm.length; i++) {
            sinePcm[i] = 0.25 * Math.sin((2 * Math.PI * 440 * i) / 16000);
          }
          const sineResult = await alignDisplayWordsWithNeuralCtc({
            words: [{ text: "Мерцедес" }, { text: "АМГ" }, { text: "Варна" }],
            pcm: sinePcm,
            sampleRate: 16000,
          });
          assert.equal(sineResult, null, "Pure non-speech sine wave must be rejected by CTC confidence guard");
          console.log("   ✔ Non-speech CTC confidence guard PASS (pure 440Hz tone cleanly rejected)");
        }
      }
    } finally {
      await fs.rm(tmpBenchDir, { recursive: true, force: true }).catch(() => {});
    }
  }

  console.log("12) Testing Live Player Scrubbing, iOS Safari Deferred Seek & Subtitle Canvas Movement...");
  {
    // 12a. Active scrubbing must follow live displayTimeSec even when iOS Safari keeps video.currentTime at 0
    assert.equal(
      resolvePresenterPreviewTimeSec({
        videoCurrentTime: 0,
        videoPaused: true,
        videoSeeking: true,
        videoReadyState: 0,
        isScrubbing: true,
        displayTimeSec: 34.5,
        pendingSeekSec: 34.5,
      }),
      34.5,
      "Active scrub must advance subtitles to 34.5s even while video.currentTime is 0 and readyState=0",
    );

    // 12b. Pending seek after releasing thumb must NOT snap back to 0.0s before AVPlayer finishes decoding
    assert.equal(
      resolvePresenterPreviewTimeSec({
        videoCurrentTime: 0,
        videoPaused: true,
        videoSeeking: true,
        videoReadyState: 1,
        isScrubbing: false,
        displayTimeSec: 52.0,
        pendingSeekSec: 52.0,
      }),
      52.0,
      "In-flight seek must hold 52.0s instead of reverting to stale 0.0s",
    );

    // 12c. Paused stale-zero Safari guard preserves user seek target if video.currentTime silently stayed 0
    assert.equal(
      resolvePresenterPreviewTimeSec({
        videoCurrentTime: 0,
        videoPaused: true,
        videoSeeking: false,
        videoReadyState: 2,
        isScrubbing: false,
        displayTimeSec: 41.2,
        pendingSeekSec: null,
      }),
      41.2,
      "Paused stale-zero video.currentTime must preserve scrubbed timestamp 41.2s",
    );

    // 12d. Active playback prefers fresh requestVideoFrameCallback mediaTime, falling back to video.currentTime
    assert.equal(
      resolvePresenterPreviewTimeSec({
        videoCurrentTime: 12.1,
        videoPaused: false,
        videoSeeking: false,
        videoReadyState: 4,
        isScrubbing: false,
        displayTimeSec: 12.0,
        pendingSeekSec: null,
        rvfcMediaTimeSec: 12.15,
        rvfcAgeMs: 16,
      }),
      12.15,
    );
    assert.equal(
      resolvePresenterPreviewTimeSec({
        videoCurrentTime: 18.4,
        videoPaused: false,
        videoSeeking: false,
        videoReadyState: 4,
        isScrubbing: false,
        displayTimeSec: 18.0,
        pendingSeekSec: null,
        rvfcMediaTimeSec: 12.15,
        rvfcAgeMs: 900,
      }),
      18.4,
    );

    // 12e. onTimeUpdate guard blocks stale pre-seek events during scrubbing/seeking/priming
    assert.equal(
      shouldAcceptPresenterVideoTimeUpdate({
        videoCurrentTime: 0,
        videoPaused: true,
        videoSeeking: false,
        isScrubbing: true,
        isPriming: false,
        pendingSeekSec: 25.0,
        displayTimeSec: 25.0,
      }),
      false,
    );
    assert.equal(
      shouldAcceptPresenterVideoTimeUpdate({
        videoCurrentTime: 0,
        videoPaused: true,
        videoSeeking: true,
        isScrubbing: false,
        isPriming: false,
        pendingSeekSec: null,
        displayTimeSec: 25.0,
      }),
      false,
    );
    assert.equal(
      shouldAcceptPresenterVideoTimeUpdate({
        videoCurrentTime: 0.02,
        videoPaused: true,
        videoSeeking: false,
        isScrubbing: false,
        isPriming: false,
        pendingSeekSec: null,
        displayTimeSec: 25.0,
      }),
      false,
    );
    assert.equal(
      shouldAcceptPresenterVideoTimeUpdate({
        videoCurrentTime: 25.4,
        videoPaused: false,
        videoSeeking: false,
        isScrubbing: false,
        isPriming: false,
        pendingSeekSec: null,
        displayTimeSec: 25.2,
      }),
      true,
    );

    // 12f. Scrubbing across an 88s multi-cue timeline advances cues cleanly & never wraps back to cue #1 at the end!
    const multiCues: PresenterSubtitleCue[] = Array.from({ length: 65 }, (_, i) => {
      const startSec = Number((0.2 + i * 1.3).toFixed(2));
      const endSec = Number((startSec + 1.1).toFixed(2));
      const text =
        i === 0
          ? "Здравейте, от IS AUTO"
          : i === 64
            ? "Очакваме ви във Варна"
            : `Реплика номер ${i + 1}`;
      return retimeEditedCueWords({ id: `cue_${i + 1}`, startSec, endSec, text, words: [] }, text);
    });
    assert.equal(selectActivePresenterCueAndWord(multiCues, 0.5)?.cue.id, "cue_1");
    assert.equal(selectActivePresenterCueAndWord(multiCues, 20.0)?.cue.id, "cue_16");
    assert.equal(selectActivePresenterCueAndWord(multiCues, 45.0)?.cue.id, "cue_35");
    assert.equal(selectActivePresenterCueAndWord(multiCues, 72.0)?.cue.id, "cue_56");
    const pastEndPaused = selectActivePresenterCueAndWord(multiCues, 87.5, {
      previewFirstWhenPaused: true,
    });
    assert.equal(
      pastEndPaused?.cue.id,
      "cue_65",
      `Scrubbing/pausing past the last cue must stay on cue_65 instead of wrapping back to cue_1, got ${pastEndPaused?.cue.id}`,
    );

    // 12g. Pixel-level verification that overlay canvas visibly changes when scrubbed from 0.5s to 45.0s
    const cEarly = createCanvas(540, 960);
    const ctxEarly = cEarly.getContext("2d");
    drawPresenterOverlayFrame({
      ctx: ctxEarly as any,
      width: 540,
      height: 960,
      timeSec: 0.5,
      cues: multiCues,
      callouts: [],
      options: DEFAULT_PRESENTER_EDIT_OPTIONS,
      previewFirstWhenPaused: false,
    });
    const cMid = createCanvas(540, 960);
    const ctxMid = cMid.getContext("2d");
    drawPresenterOverlayFrame({
      ctx: ctxMid as any,
      width: 540,
      height: 960,
      timeSec: 45.0,
      cues: multiCues,
      callouts: [],
      options: DEFAULT_PRESENTER_EDIT_OPTIONS,
      previewFirstWhenPaused: false,
    });
    const dEarly = ctxEarly.getImageData(0, 500, 540, 200).data;
    const dMid = ctxMid.getImageData(0, 500, 540, 200).data;
    let diffPx = 0;
    for (let i = 0; i < dEarly.length; i += 4) {
      if (
        Math.abs(dEarly[i] - dMid[i]) > 20 ||
        Math.abs(dEarly[i + 1] - dMid[i + 1]) > 20 ||
        Math.abs(dEarly[i + 2] - dMid[i + 2]) > 20 ||
        Math.abs(dEarly[i + 3] - dMid[i + 3]) > 20
      ) {
        diffPx++;
      }
    }
    assert.ok(
      diffPx > 500,
      `Scrubbing overlay canvas from 0.5s to 45.0s must repaint different subtitle pixels, got diffPx=${diffPx}`,
    );
  }

  console.log(
    "13) Testing Interactive Subtitle Timeline (Drag, Magnetic Snap, Ripple, Edge Resize, Split, Lanes & Ruler)...",
  );
  {
    const baseCues: PresenterSubtitleCue[] = [
      {
        id: "t1",
        startSec: 1.0,
        endSec: 2.5,
        text: "Здравейте от IS AUTO",
        words: [
          { text: "Здравейте", startSec: 1.0, endSec: 1.5 },
          { text: "от", startSec: 1.52, endSec: 1.75 },
          { text: "IS AUTO", startSec: 1.78, endSec: 2.5, isHighlight: true },
        ],
      },
      {
        id: "t2",
        startSec: 3.0,
        endSec: 4.5,
        text: "Mercedes AMG 340 к.с.",
        words: [
          { text: "Mercedes", startSec: 3.0, endSec: 3.55 },
          { text: "AMG", startSec: 3.58, endSec: 3.95, isHighlight: true },
          { text: "340 к.с.", startSec: 4.0, endSec: 4.5, isHighlight: true },
        ],
      },
      {
        id: "t3",
        startSec: 5.5,
        endSec: 7.0,
        text: "Цена 29 900 €",
        words: [
          { text: "Цена", startSec: 5.5, endSec: 6.0 },
          { text: "29 900 €", startSec: 6.05, endSec: 7.0, isHighlight: true },
        ],
      },
    ];

    // 13a. Dragging a single tab freely moves it past later tabs, preserves exact duration & shifts word timings 1:1
    const movedPast = movePresenterCueOnTimeline({
      cues: baseCues,
      cueId: "t1",
      targetStartSec: 8.2,
      durationSec: 12.0,
      snapThresholdSec: 0,
    });
    assert.ok(movedPast.movedCue);
    assert.equal(movedPast.movedCue!.startSec, 8.2);
    assert.equal(movedPast.movedCue!.endSec, 9.7);
    assert.equal(movedPast.movedCue!.words[0].startSec, 8.2);
    assert.equal(movedPast.movedCue!.words[2].startSec, 8.98);
    assert.equal(movedPast.movedCue!.words[2].isHighlight, true);
    assert.deepEqual(
      movedPast.cues.map((c) => c.id),
      ["t2", "t3", "t1"],
      "Moving t1 past t3 must keep cues sorted chronologically",
    );

    // 13b. Clamping within [0, durationSec]
    const clampedEnd = movePresenterCueOnTimeline({
      cues: baseCues,
      cueId: "t3",
      targetStartSec: 25.0,
      durationSec: 10.0,
      snapThresholdSec: 0,
    });
    assert.equal(clampedEnd.movedCue?.startSec, 8.5);
    assert.equal(clampedEnd.movedCue?.endSec, 10.0);

    // 13c. Magnetic snap to playhead & neighboring cue edge (leading and trailing)
    const snapPlayhead = movePresenterCueOnTimeline({
      cues: baseCues,
      cueId: "t2",
      targetStartSec: 4.94,
      durationSec: 12.0,
      playheadSec: 5.0,
      snapThresholdSec: 0.12,
    });
    assert.equal(snapPlayhead.movedCue?.startSec, 5.0, "Must snap leading edge to playhead 5.0s");
    assert.equal(snapPlayhead.snappedKind, "playhead");

    const snapNeighborEnd = movePresenterCueOnTimeline({
      cues: baseCues,
      cueId: "t2",
      targetStartSec: 2.57,
      durationSec: 12.0,
      playheadSec: 9.0,
      snapThresholdSec: 0.12,
    });
    assert.equal(
      snapNeighborEnd.movedCue?.startSec,
      2.5,
      "Must snap t2 start cleanly to t1 endSec 2.5s",
    );
    assert.equal(snapNeighborEnd.snappedKind, "cue_end");

    // 13d. Ripple mode moves grabbed tab AND all following tabs together while leaving earlier tabs fixed
    const rippled = movePresenterCueOnTimeline({
      cues: baseCues,
      cueId: "t2",
      targetStartSec: 4.0,
      durationSec: 15.0,
      snapThresholdSec: 0,
      rippleFollowing: true,
    });
    assert.equal(rippled.cues.find((c) => c.id === "t1")?.startSec, 1.0, "Earlier tab t1 stays fixed");
    assert.equal(rippled.cues.find((c) => c.id === "t2")?.startSec, 4.0, "Dragged tab t2 moves +1.0s");
    assert.equal(rippled.cues.find((c) => c.id === "t3")?.startSec, 6.5, "Following tab t3 ripples +1.0s");

    // 13e. Edge resize (trim/stretch) proportionally scales word timings & enforces minDurationSec
    const stretched = resizePresenterCueOnTimeline({
      cues: baseCues,
      cueId: "t2",
      edge: "end",
      targetTimeSec: 6.0,
      durationSec: 12.0,
      snapThresholdSec: 0,
    });
    assert.equal(stretched.resizedCue?.startSec, 3.0);
    assert.equal(stretched.resizedCue?.endSec, 6.0);
    assert.equal(stretched.resizedCue?.words[0].startSec, 3.0);
    assert.equal(stretched.resizedCue?.words[2].endSec, 6.0);
    assert.ok(
      stretched.resizedCue!.words[1].startSec > 4.0 && stretched.resizedCue!.words[1].startSec < 4.5,
      `Middle word should scale proportionally when cue doubles in length, got ${stretched.resizedCue!.words[1].startSec}`,
    );

    const tooShort = resizePresenterCueOnTimeline({
      cues: baseCues,
      cueId: "t2",
      edge: "start",
      targetTimeSec: 4.49,
      durationSec: 12.0,
      minDurationSec: 0.2,
    });
    assert.ok(
      tooShort.resizedCue!.endSec - tooShort.resizedCue!.startSec >= 0.2 - 1e-3,
      "Resize must enforce minimum duration",
    );

    // Direct word-range scaler sanity check
    const scaledDirect = scalePresenterCueWordsToRange(baseCues[0], 0.5, 2.0);
    assert.equal(scaledDirect.words[0].startSec, 0.5);
    assert.equal(scaledDirect.words[scaledDirect.words.length - 1].endSec, 2.0);

    // 13f. Split cue at playhead produces two valid consecutive draggable tabs
    const splitRes = splitPresenterCueAtTime(baseCues, "t2", 3.6);
    assert.ok(splitRes, "Splitting inside cue bounds should succeed");
    assert.equal(splitRes!.cues.length, 4);
    assert.equal(splitRes!.leftCue.startSec, 3.0);
    assert.equal(splitRes!.leftCue.endSec, 3.6);
    assert.equal(splitRes!.rightCue.startSec, 3.6);
    assert.equal(splitRes!.rightCue.endSec, 4.5);
    assert.equal(splitRes!.leftCue.text, "Mercedes");
    assert.equal(splitRes!.rightCue.text, "AMG 340 к.с.");
    assert.equal(splitPresenterCueAtTime(baseCues, "t2", 3.05), null, "Split too close to edge must be rejected");

    // 13g. Lane packing keeps non-overlapping tabs on 1 lane and stacks overlapping tabs on 2 lanes
    const cleanLanes = computeSubtitleTimelineLanes(baseCues);
    assert.equal(cleanLanes.laneCount, 1);
    assert.equal(cleanLanes.overlappingCueIds.size, 0);

    const overlapped = movePresenterCueOnTimeline({
      cues: baseCues,
      cueId: "t2",
      targetStartSec: 1.6,
      durationSec: 12.0,
      snapThresholdSec: 0,
    }).cues;
    const overlapLanes = computeSubtitleTimelineLanes(overlapped);
    assert.equal(overlapLanes.laneCount, 2, "Overlapping tabs must expand cleanly into 2 lanes");
    assert.ok(overlapLanes.overlappingCueIds.has("t1") && overlapLanes.overlappingCueIds.has("t2"));
    assert.notEqual(overlapLanes.laneByCueId["t1"], overlapLanes.laneByCueId["t2"]);

    // 13h. Ruler ticks adapt smoothly across zoomed-out and zoomed-in scales
    const zoomedOutTicks = buildSubtitleTimelineRulerTicks(60, 14);
    const zoomedInTicks = buildSubtitleTimelineRulerTicks(20, 160);
    assert.ok(zoomedOutTicks.filter((t) => t.isMajor).length >= 5);
    assert.ok(
      zoomedInTicks.some((t) => t.isMajor && t.label.includes(".")),
      "High zoom ruler ticks should show sub-second labels (e.g. 0:00.5)",
    );
  }

  console.log("✅ All Presenter Video Studio tests passed!");
}

runTests().catch((err) => {
  console.error("❌ Presenter Video Studio test failed:", err);
  process.exit(1);
});
