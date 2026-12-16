import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createCanvas, loadImage } from "@napi-rs/canvas";
import {
  applyIsAutoBulgarianGlossary,
  buildPresenterSubtitleCues,
  computeSmartKeepIntervals,
  DEFAULT_PRESENTER_EDIT_OPTIONS,
  drawPresenterOverlayFrame,
  evaluatePresenterDiagnostics,
  formatPresenterCuesToSrt,
  mergeProtectedRangesWithCues,
  parseFlexibleTimestampSec,
  parseGeminiPresenterTranscriptJson,
  parseSrtToPresenterCues,
  remapCuesAfterJumpCuts,
  resolveEffectivePresenterEdits,
  resolvePresenterOutputSpec,
  retimeEditedCueWords,
  sanitizeGeminiApiKey,
  type PresenterWordTiming,
} from "../../shared/presenter-video-engine.js";
import {
  createPresenterVideoSession,
  getPresenterRenderJob,
  startPresenterVideoRenderJob,
} from "../presenter-video-processor.js";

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

    // Cleanup synthetic test artifacts
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    if (finished?.renderedJob?.videoFilePath) {
      await fs.rm(finished.renderedJob.videoFilePath, { force: true }).catch(() => {});
    }
    if (finished?.renderedJob?.coverFilePath) {
      await fs.rm(finished.renderedJob.coverFilePath, { force: true }).catch(() => {});
    }
  } else {
    console.log("8) Skipping live FFmpeg test (ffmpeg not installed in this shell).");
  }

  console.log("✅ All Presenter Video Studio tests passed!");
}

runTests().catch((err) => {
  console.error("❌ Presenter Video Studio test failed:", err);
  process.exit(1);
});
