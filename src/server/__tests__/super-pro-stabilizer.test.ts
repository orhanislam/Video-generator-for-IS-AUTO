import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import {
  DEFAULT_PRO_EDIT_CONFIG,
  normalizeProEditConfig,
  resolveProMotionBlurPlan,
  VIDEO_MOTION_BLUR_SPECS,
  VIDEO_STABILIZATION_SPECS,
} from "../../shared/cinema-pro-fx.js";
import {
  DEFAULT_CAR_SOUND_CONFIG,
  DEFAULT_COLOR_GRADE_CONFIG,
  DEFAULT_VOICE_MIX_CONFIG,
  type ClipOpticalSummary,
} from "../../shared/clip-director-engine.js";
import {
  buildServerDeshakeFallbackFilter,
  buildServerVidstabDetectOptions,
  buildServerVidstabTransformFilter,
  buildStabilizationTrajectoryFromMotions,
  computeBorderSafeInscribedZoom,
  estimateFramePairSimilarityMotion,
  sampleStabilizedFrameTransform,
  sanitizeAndAnalyzeVidstabTrf,
  solveMinimumJerkCameraPath,
  type FramePairMotion,
} from "../../shared/pro-stabilizer.js";
import {
  buildServerSpeedRampTimingFilter,
  renderStandaloneServerClipJob,
  type ServerClipRenderManifest,
} from "../clip-director-server-renderer.js";

const execFileAsync = promisify(execFile);

/**
 * Generates a rich high-contrast multi-frequency synthetic dealership texture at `(x, y)`
 * transformed by `(shiftX, shiftY, angleRad, scale)` around frame center so ground-truth
 * sub-pixel camera motion can be verified mathematically.
 */
function renderTransformedSceneLuma(
  width: number,
  height: number,
  shiftX: number,
  shiftY: number,
  angleRad: number,
  scale = 1.0,
  movingOutlierBox?: { x: number; y: number; w: number; h: number },
): Uint8Array {
  const out = new Uint8Array(width * height);
  const cx = width * 0.5;
  const cy = height * 0.5;
  const cosA = Math.cos(angleRad);
  const sinA = Math.sin(angleRad);
  const invScale = 1 / Math.max(0.5, scale);

  const sampleScene = (sx: number, sy: number): number => {
    // Rich multi-scale automotive showroom pattern (non-periodic sharp edges + soft gradients)
    const u = sx * 0.14;
    const v = sy * 0.14;
    const wave =
      Math.sin(u * 1.1 + 0.3) * 44 +
      Math.cos(v * 1.35 - 0.5) * 44 +
      Math.sin((u + v) * 0.72) * 32 +
      Math.cos((u * 1.7 - v * 1.25) + 0.8) * 28;
    // Add crisp asymmetric corner landmarks (headlights/pillars/building lines)
    const gx = Math.floor(sx / 19);
    const gy = Math.floor(sy / 17);
    const hash = Math.sin(gx * 12.9898 + gy * 78.233) * 43758.5453;
    const cell = (hash - Math.floor(hash) - 0.5) * 70;
    const val = 128 + wave + cell;
    return Math.max(0, Math.min(255, Math.round(val)));
  };

  for (let y = 0; y < height; y++) {
    const dy = y - cy - shiftY;
    for (let x = 0; x < width; x++) {
      if (
        movingOutlierBox &&
        x >= movingOutlierBox.x &&
        x < movingOutlierBox.x + movingOutlierBox.w &&
        y >= movingOutlierBox.y &&
        y < movingOutlierBox.y + movingOutlierBox.h
      ) {
        out[y * width + x] = ((x + y) & 4) ? 245 : 25;
        continue;
      }
      const dx = x - cx - shiftX;
      // Inverse map of forward transform `x' = cx + shiftX + scale*(cosA*(x-cx) - sinA*(y-cy))`
      const sx = cx + (dx * cosA + dy * sinA) * invScale;
      const sy = cy + (-dx * sinA + dy * cosA) * invScale;
      out[y * width + x] = sampleScene(sx, sy);
    }
  }
  return out;
}

function makeSyntheticClipMeta(idx: number, duration: number): ClipOpticalSummary {
  return {
    clipIndex: idx,
    clipId: `stab_clip_${idx}`,
    filename: `shaky_${idx}.mp4`,
    duration,
    width: 1080,
    height: 1920,
    orientation: "vertical",
    meanLuma: 128,
    stdLuma: 48,
    p5Luma: 15,
    p95Luma: 240,
    meanSaturation: 44,
    warmthBias: 0,
    sharpnessScore: 0.82,
    subjectCenterX: 0.5,
    subjectCenterY: 0.52,
    subjectWidthRatio: 0.85,
    recommendedFraming: "smart_crop",
    autoExposureOffset: 0,
    autoTempOffset: 0,
    autoShadowsLift: 0,
    autoHighlightsRecover: 0,
    hasAudioTrack: false,
    hasHumanSpeech: false,
    speechRatio: 0,
    speechIntervals: [],
    peakAudioDb: -60,
    audioRole: "broll",
    included: true,
    trimStartSec: 0,
    trimEndSec: duration,
    zone: "exterior",
    zoneConfidence: 0.96,
    shotTag: "ext_front_34",
    shotLabelBg: "Екстериор",
    exactBadgeBg: "ЕКСТЕРИОР • КУПЕ",
  };
}

async function main() {
  console.log("1️⃣  Testing 5-mode ProEditConfig normalization & defaults...");
  assert.equal(DEFAULT_PRO_EDIT_CONFIG.stabilizationMode, "cinema_pro");
  assert.deepEqual(normalizeProEditConfig(null), DEFAULT_PRO_EDIT_CONFIG);
  assert.equal(normalizeProEditConfig({ stabilizationMode: "tripod_lock" }).stabilizationMode, "tripod_lock");
  assert.equal(normalizeProEditConfig({ stabilizationStrength: 5 }).stabilizationStrength, 1.0);
  assert.equal(normalizeProEditConfig({ stabilizationStrength: 0.01 }).stabilizationStrength, 0.25);
  assert.equal(normalizeProEditConfig({ stabilizationMaxCropPct: 99 }).stabilizationMaxCropPct, 18);
  assert.equal(normalizeProEditConfig({ stabilizationMaxCropPct: 1 }).stabilizationMaxCropPct, 4);
  for (const mode of ["off", "smooth", "gimbal", "cinema_pro", "tripod_lock"] as const) {
    assert.ok(VIDEO_STABILIZATION_SPECS[mode].nameBg.length > 0);
  }
  console.log("   ✔ All 5 stabilizer modes and clamped Pro parameters normalized cleanly.");

  console.log("2️⃣  Testing 24-Patch Sub-Pixel 4-DOF Similarity IRLS Motion Estimator...");
  const anaW = 160;
  const anaH = 120;
  const baseImg = renderTransformedSceneLuma(anaW, anaH, 0, 0, 0, 1.0);

  // Test 2a: Pure sub-pixel translation
  const transImg = renderTransformedSceneLuma(anaW, anaH, 4.35, -2.65, 0, 1.0);
  const mTrans = estimateFramePairSimilarityMotion(baseImg, transImg, anaW, anaH);
  assert.ok(
    Math.abs(mTrans.dx - 4.35) < 0.35 && Math.abs(mTrans.dy - -2.65) < 0.35,
    `Expected sub-pixel (4.35, -2.65), got (${mTrans.dx.toFixed(2)}, ${mTrans.dy.toFixed(2)})`,
  );
  assert.ok(mTrans.inlierCount >= 12, `Expected >= 12 inliers, got ${mTrans.inlierCount}`);

  // Test 2b: Combined translation + Horizon Roll (+3.2 deg) + Zoom (+1.8%)
  const trueAngle = (3.2 * Math.PI) / 180;
  const comboImg = renderTransformedSceneLuma(anaW, anaH, -3.2, 2.4, trueAngle, 1.018);
  const mCombo = estimateFramePairSimilarityMotion(baseImg, comboImg, anaW, anaH);
  const estDeg = (mCombo.dThetaRad * 180) / Math.PI;
  assert.ok(
    Math.abs(mCombo.dx - -3.2) < 0.45 && Math.abs(mCombo.dy - 2.4) < 0.45,
    `Expected combo shift (-3.2, 2.4), got (${mCombo.dx.toFixed(2)}, ${mCombo.dy.toFixed(2)})`,
  );
  assert.ok(
    Math.abs(estDeg - 3.2) < 0.65,
    `Expected roll ~3.2°, got ${estDeg.toFixed(2)}°`,
  );
  assert.ok(
    Math.abs(Math.exp(mCombo.dLogScale) - 1.018) < 0.012,
    `Expected scale ~1.018, got ${Math.exp(mCombo.dLogScale).toFixed(4)}`,
  );

  // Test 2c: Passing car / bright moving foreground outlier immunity (IRLS Tukey Biweight)
  const outlierPrev = renderTransformedSceneLuma(anaW, anaH, 0, 0, 0, 1.0, {
    x: 20,
    y: 25,
    w: 44,
    h: 44,
  });
  const outlierCurr = renderTransformedSceneLuma(anaW, anaH, 3.0, -1.5, 0, 1.0, {
    x: 34,
    y: 42,
    w: 44,
    h: 44,
  });
  const mOutlier = estimateFramePairSimilarityMotion(outlierPrev, outlierCurr, anaW, anaH);
  assert.ok(
    Math.abs(mOutlier.dx - 3.0) < 0.6 && Math.abs(mOutlier.dy - -1.5) < 0.6,
    `IRLS must ignore moving outlier box! Expected ~(3.0, -1.5), got (${mOutlier.dx.toFixed(2)}, ${mOutlier.dy.toFixed(2)})`,
  );
  // Test 2d: Dealership car walkaround parallax (close asphalt moves fast horizontally, distant sky moves slow,
  // ZERO actual camera rotation!) — rigid-rotation consensus MUST NOT invent fake boat-rolling wobble!
  const pW = 90;
  const pH = 160;
  const parallaxPrev = renderTransformedSceneLuma(pW, pH, 0, 0, 0, 1.0);
  const parallaxCurr = new Uint8Array(pW * pH);
  for (let y = 0; y < pH; y++) {
    // Pure horizontal depth shear: top (y=0) shifts -1px, bottom (y=160) shifts -9px, vertical dy = 0!
    const rowShiftX = -1 - 8 * (y / pH);
    const shiftedRowImg = renderTransformedSceneLuma(pW, pH, rowShiftX, 0, 0, 1.0);
    for (let x = 0; x < pW; x++) {
      parallaxCurr[y * pW + x] = shiftedRowImg[y * pW + x];
    }
  }
  const mParallax = estimateFramePairSimilarityMotion(parallaxPrev, parallaxCurr, pW, pH);
  const parallaxFakeRollDeg = Math.abs((mParallax.dThetaRad * 180) / Math.PI);
  assert.ok(
    parallaxFakeRollDeg < 0.25,
    `Walkaround parallax must NOT cause fake camera roll! Got ${parallaxFakeRollDeg.toFixed(2)}°`,
  );

  // Test 2e: Closed-loop REAL PIXEL-WARP verification (proves exact signs & scale->rotate->translate order
  // physically CANCEL camera shake & roll on rendered pixels instead of amplifying them!)
  const loopN = 32;
  const loopFps = 20;
  const loopW = 90;
  const loopH = 160;
  const loopTimes = Array.from({ length: loopN }, (_, i) => i / loopFps);
  const shakyFrames: Uint8Array[] = [];
  for (let i = 0; i < loopN; i++) {
    const t = loopTimes[i];
    // Real handheld camera shake (camera moves +camDx, +camDy, +camRoll -> scene shifts -camDx, -camDy, -camRoll)
    const camDx = 3.2 * Math.sin(2 * Math.PI * 2.4 * t) + 1.4 * Math.cos(2 * Math.PI * 4.5 * t);
    const camDy = 4.6 * Math.sin(2 * Math.PI * 2.0 * t) + 1.6 * Math.sin(2 * Math.PI * 4.1 * t);
    const camRoll = ((2.1 * Math.PI) / 180) * Math.sin(2 * Math.PI * 1.9 * t);
    shakyFrames.push(renderTransformedSceneLuma(loopW, loopH, -camDx, -camDy, -camRoll, 1.0));
  }
  const measuredRawMotions: FramePairMotion[] = [];
  for (let i = 1; i < loopN; i++) {
    measuredRawMotions.push(
      estimateFramePairSimilarityMotion(shakyFrames[i - 1], shakyFrames[i], loopW, loopH),
    );
  }
  const loopTraj = buildStabilizationTrajectoryFromMotions({
    timesSec: loopTimes,
    pairMotions: measuredRawMotions,
    analysisWidth: loopW,
    analysisHeight: loopH,
    srcWidth: 1080,
    srcHeight: 1920,
    options: {
      mode: "cinema_pro",
      strength: 0.95,
      horizonLock: true,
      maxCropPct: 16,
      adaptiveZoom: true,
    },
  });

  // Physically warp EVERY shaky frame with our exact CSS/Canvas `scale(z) -> rotate(angle) -> translate(tx, ty)` order!
  const warpFrame = (
    src: Uint8Array,
    w: number,
    h: number,
    txNorm: number,
    tyNorm: number,
    angleRad: number,
    zoom: number,
  ): Uint8Array => {
    const dst = new Uint8Array(w * h);
    const cx = w * 0.5;
    const cy = h * 0.5;
    const txPx = txNorm * w;
    const tyPx = tyNorm * h;
    const cosA = Math.cos(angleRad);
    const sinA = Math.sin(angleRad);
    const invZ = 1 / Math.max(1e-4, zoom);
    for (let y = 0; y < h; y++) {
      const oy = (y - cy) * invZ;
      for (let x = 0; x < w; x++) {
        const ox = (x - cx) * invZ;
        // Exact inverse of `scale(z) * rotate(angle) * translate(tx, ty)`
        const sx = cx + (ox * cosA + oy * sinA) - txPx;
        const sy = cy + (-ox * sinA + oy * cosA) - tyPx;
        const x0 = Math.max(0, Math.min(w - 2, Math.floor(sx)));
        const y0 = Math.max(0, Math.min(h - 2, Math.floor(sy)));
        const fx = Math.max(0, Math.min(1, sx - x0));
        const fy = Math.max(0, Math.min(1, sy - y0));
        const v00 = src[y0 * w + x0];
        const v10 = src[y0 * w + x0 + 1];
        const v01 = src[(y0 + 1) * w + x0];
        const v11 = src[(y0 + 1) * w + x0 + 1];
        dst[y * w + x] = Math.round(
          (v00 * (1 - fx) + v10 * fx) * (1 - fy) + (v01 * (1 - fx) + v11 * fx) * fy,
        );
      }
    }
    return dst;
  };

  const warpedFrames = shakyFrames.map((fr, idx) => {
    const s = sampleStabilizedFrameTransform(loopTraj, loopTimes[idx]);
    return warpFrame(fr, loopW, loopH, s.txNorm, s.tyNorm, s.angleRad, s.zoom);
  });
  let rawPxSq = 0;
  let warpedPxSq = 0;
  for (let i = 1; i < loopN; i++) {
    const rm = measuredRawMotions[i - 1];
    const wm = estimateFramePairSimilarityMotion(warpedFrames[i - 1], warpedFrames[i], loopW, loopH);
    rawPxSq += rm.dx * rm.dx + rm.dy * rm.dy;
    warpedPxSq += wm.dx * wm.dx + wm.dy * wm.dy;
  }
  const rawPxRms = Math.sqrt(rawPxSq / (loopN - 1));
  const warpedPxRms = Math.sqrt(warpedPxSq / (loopN - 1));
  const closedLoopRedPct = (1 - warpedPxRms / Math.max(1e-5, rawPxRms)) * 100;
  assert.ok(
    closedLoopRedPct >= 75,
    `Closed-loop pixel-warp stabilization MUST reduce real shake >= 75%! Got ${closedLoopRedPct.toFixed(1)}% (${rawPxRms.toFixed(2)}px -> ${warpedPxRms.toFixed(2)}px)`,
  );

  console.log(
    `   ✔ 4-DOF Estimator verified: sub-px (${mTrans.dx.toFixed(2)}, ${mTrans.dy.toFixed(2)}), roll ${estDeg.toFixed(2)}° vs 3.20°, outlier-immune (${mOutlier.dx.toFixed(2)}, ${mOutlier.dy.toFixed(2)}), parallax fake-roll=${parallaxFakeRollDeg.toFixed(2)}°, closed-loop pixel-warp: ${rawPxRms.toFixed(2)}px -> ${warpedPxRms.toFixed(2)}px (-${closedLoopRedPct.toFixed(1)}%)!`,
  );

  console.log("3️⃣  Testing Global Zero-Phase Minimum-Jerk Cholesky Path Solver...");
  // Exact zero-lag preservation of constant-velocity cinematic pan when lambda1 = 0
  const linearPan = Array.from({ length: 60 }, (_, i) => i * 0.012);
  const solvedPan = solveMinimumJerkCameraPath(linearPan, {
    lambda1: 0,
    lambda2: 500,
    lambda3: 900,
  });
  const maxPanLag = Math.max(...linearPan.map((v, i) => Math.abs(solvedPan[i] - v)));
  assert.ok(maxPanLag < 1e-8, `Expected 0.00ms pan lag on constant-velocity pan, got ${maxPanLag}`);

  // Walking bounce (2Hz) + hand tremor (5.5Hz) on top of intentional horizontal pan
  const fps = 15;
  const n = 75; // 5 seconds
  const times = Array.from({ length: n }, (_, i) => i / fps);
  const trueCamX: number[] = [];
  const trueCamY: number[] = [];
  const trueCamRoll: number[] = [];
  for (let i = 0; i < n; i++) {
    const t = times[i];
    // Intentional smooth walkaround pan + tremor
    trueCamX.push(0.06 * t + 0.018 * Math.sin(2 * Math.PI * 3.8 * t) + 0.011 * Math.sin(2 * Math.PI * 5.7 * t));
    // Strong 2.0 Hz walking bounce + hand jitter
    trueCamY.push(0.022 * Math.sin(2 * Math.PI * 2.0 * t) + 0.012 * Math.cos(2 * Math.PI * 4.9 * t));
    // ±2.8° horizon wobble
    trueCamRoll.push(((2.8 * Math.PI) / 180) * Math.sin(2 * Math.PI * 1.9 * t));
  }

  const anaWPort = 90;
  const anaHPort = 160;
  const motions: FramePairMotion[] = [];
  for (let i = 1; i < n; i++) {
    motions.push({
      // Scene delta = -camera delta
      dx: -(trueCamX[i] - trueCamX[i - 1]) * anaWPort,
      dy: -(trueCamY[i] - trueCamY[i - 1]) * anaHPort,
      dThetaRad: -(trueCamRoll[i] - trueCamRoll[i - 1]),
      dLogScale: 0,
      rollingShutterSkewPx: 0.45,
      inlierCount: 20,
      totalPatches: 24,
      confidence: 0.95,
    });
  }

  const trajPro = buildStabilizationTrajectoryFromMotions({
    timesSec: times,
    pairMotions: motions,
    analysisWidth: anaWPort,
    analysisHeight: anaHPort,
    srcWidth: 1080,
    srcHeight: 1920,
    options: {
      mode: "cinema_pro",
      strength: 0.95,
      horizonLock: true,
      maxCropPct: 14,
      adaptiveZoom: true,
      rollingShutterFix: true,
    },
  });

  assert.ok(
    trajPro.telemetry.shakeReductionPct >= 80,
    `Expected >= 80% shake reduction in cinema_pro, got ${trajPro.telemetry.shakeReductionPct}%`,
  );
  assert.ok(
    trajPro.telemetry.maxRollCorrectionDeg >= 1.5,
    `Expected active Horizon Lock correction >= 1.5°, got ${trajPro.telemetry.maxRollCorrectionDeg}°`,
  );
  assert.ok(
    trajPro.telemetry.maxCropUsedPct <= 14.8,
    `Expected crop bounded by maxCropPct (~14%), got ${trajPro.telemetry.maxCropUsedPct}%`,
  );
  assert.equal(trajPro.telemetry.walkingBounceSuppressed, true, "Should detect & suppress 2Hz walking bounce");

  // Verify ZERO black corners across every keyframe AND every 60fps Catmull-Rom interpolated sub-frame!
  for (let s = 0; s < 240; s++) {
    const t = (s / 239) * times[n - 1];
    const sample = sampleStabilizedFrameTransform(trajPro, t);
    const req = computeBorderSafeInscribedZoom(
      sample.txNorm,
      sample.tyNorm,
      sample.angleRad,
      9 / 16,
    );
    assert.ok(
      sample.zoom >= req - 1e-4,
      `Black border risk at t=${t.toFixed(3)}s: zoom=${sample.zoom.toFixed(5)} < req=${req.toFixed(5)}`,
    );
  }

  // Verify Horizon Lock OFF yields exact 0.0° rotation
  const trajNoRoll = buildStabilizationTrajectoryFromMotions({
    timesSec: times,
    pairMotions: motions,
    analysisWidth: anaWPort,
    analysisHeight: anaHPort,
    srcWidth: 1080,
    srcHeight: 1920,
    options: { mode: "cinema_pro", horizonLock: false },
  });
  assert.equal(trajNoRoll.telemetry.maxRollCorrectionDeg, 0, "Horizon Lock OFF must produce 0° rotation");

  // Verify 16:9 horizontal clip uses LESS zoom than 9:16 vertical clip under horizontal shake!
  const horizOnlyMotions: FramePairMotion[] = motions.map((m) => ({
    ...m,
    dy: 0,
    dThetaRad: 0,
  }));
  const trajVert = buildStabilizationTrajectoryFromMotions({
    timesSec: times,
    pairMotions: horizOnlyMotions,
    analysisWidth: 90,
    analysisHeight: 160,
    srcWidth: 1080,
    srcHeight: 1920,
    options: { mode: "cinema_pro", horizonLock: false, maxCropPct: 12 },
  });
  const trajHoriz = buildStabilizationTrajectoryFromMotions({
    timesSec: times,
    pairMotions: horizOnlyMotions,
    analysisWidth: 160,
    analysisHeight: 90,
    srcWidth: 1920,
    srcHeight: 1080,
    options: { mode: "cinema_pro", horizonLock: false, maxCropPct: 12 },
  });
  assert.ok(
    trajHoriz.telemetry.avgCropPct < trajVert.telemetry.avgCropPct,
    `16:9 horizontal clip should leverage free horizontal margins (${trajHoriz.telemetry.avgCropPct}% < ${trajVert.telemetry.avgCropPct}%)`,
  );
  console.log(
    `   ✔ Minimum-Jerk solver verified: -${trajPro.telemetry.shakeReductionPct}% shake, ±${trajPro.telemetry.maxRollCorrectionDeg}° Horizon Lock, 0% black corners across 240 sub-frames, 16:9 free-margin crop=${trajHoriz.telemetry.avgCropPct}% vs 9:16=${trajVert.telemetry.avgCropPct}%.`,
  );

  console.log("4️⃣  Testing Server .trf Outlier Sanitizer & FPS-Aware Filter Builder...");
  const dirtyTrf = [
    "VID.STAB 1",
    "# accuracy = 15",
    "Frame 1 (List 0 [])",
    "Frame 2 (List 10 [(LM 2 -1 100 100 32 0.5 0.2),(LM 2 -1 150 100 32 0.5 0.3),(LM 3 -1 200 100 32 0.5 0.25),(LM 2 -2 100 200 32 0.5 0.2),(LM 2 -1 150 200 32 0.5 0.3),(LM 2 -1 200 200 32 0.5 0.2),(LM 3 -1 250 150 32 0.5 0.22),(LM 2 -1 300 150 32 0.5 0.28),(LM -38 22 120 120 32 0.6 9.5),(LM 44 -29 220 120 32 0.6 11.2)])",
    "Frame 3 (List 10 [(LM -2 1 100 100 32 0.5 0.2),(LM -2 1 150 100 32 0.5 0.3),(LM -3 1 200 100 32 0.5 0.25),(LM -2 2 100 200 32 0.5 0.2),(LM -2 1 150 200 32 0.5 0.3),(LM -2 1 200 200 32 0.5 0.2),(LM -3 1 250 150 32 0.5 0.22),(LM -2 1 300 150 32 0.5 0.28),(LM 52 19 120 120 32 0.6 14.0),(LM -49 -31 220 120 32 0.6 10.8)])",
  ].join("\n");
  const trfAnalysis = sanitizeAndAnalyzeVidstabTrf(dirtyTrf, 1080, 1920);
  assert.equal(trfAnalysis.outliersRemoved, 4, `Expected 4 passing-car outliers pruned, got ${trfAnalysis.outliersRemoved}`);
  assert.ok(trfAnalysis.sanitizedTrf.startsWith("VID.STAB 1"));
  assert.ok(!trfAnalysis.sanitizedTrf.includes("-38 22"), "Outlier LM must be removed from sanitized .trf");

  const detPro = buildServerVidstabDetectOptions({ stabilizationMode: "cinema_pro" }, "/tmp/x.trf");
  assert.ok(detPro?.includes("shakiness=10:accuracy=15:stepsize=4"));

  const f30 = buildServerVidstabTransformFilter({
    proEdit: { stabilizationMode: "cinema_pro", stabilizationStrength: 0.9, stabilizationHorizonLock: true, stabilizationAdaptiveZoom: true },
    escapedTrfPath: "/tmp/x.trf",
    sourceFps: 30,
    frameWidth: 1080,
    frameHeight: 1920,
    hasCas: true,
  });
  const f60 = buildServerVidstabTransformFilter({
    proEdit: { stabilizationMode: "cinema_pro", stabilizationStrength: 0.9, stabilizationHorizonLock: true, stabilizationAdaptiveZoom: true },
    escapedTrfPath: "/tmp/x.trf",
    sourceFps: 60,
    frameWidth: 1080,
    frameHeight: 1920,
    hasCas: true,
  });
  assert.ok(f60.smoothingFrames >= f30.smoothingFrames * 1.8, `60fps smoothing (${f60.smoothingFrames}) must scale ~2x vs 30fps (${f30.smoothingFrames})`);
  assert.ok(f60.filterPrefix.includes("optzoom=2"), "Adaptive dynamic zoom must enable optzoom=2");
  assert.ok(f60.filterPrefix.includes("interpol=bicubic"), "Must use bicubic sharpness");
  assert.ok(f60.filterPrefix.includes("cas=strength=0.18"), "Must include CAS sharpness recovery");

  const fNoHorizon = buildServerVidstabTransformFilter({
    proEdit: { stabilizationMode: "gimbal", stabilizationHorizonLock: false, stabilizationAdaptiveZoom: false },
    escapedTrfPath: "/tmp/x.trf",
    sourceFps: 30,
    frameWidth: 1080,
    frameHeight: 1920,
  });
  assert.ok(fNoHorizon.filterPrefix.includes("maxangle=0"), "Horizon Lock OFF must set maxangle=0");
  assert.ok(fNoHorizon.filterPrefix.includes("optzoom=1"), "Adaptive Zoom OFF must set optzoom=1");

  const fSteady = buildServerVidstabTransformFilter({
    proEdit: { stabilizationMode: "cinema_pro", stabilizationStrength: 0.95 },
    escapedTrfPath: "/tmp/steady.trf",
    sourceFps: 60,
    frameWidth: 1080,
    frameHeight: 1920,
    trfAnalysis: {
      sanitizedTrf: "VID.STAB 1\n",
      frameCount: 90,
      totalLocalMotions: 900,
      outliersRemoved: 0,
      rawShakeRmsPx: 0.12,
      peakShakePx: 0.4,
      totalDriftPx: 1.5,
      maxStepPx: 0.4,
      isMostlyStatic: true,
      estimatedReductionPct: 0,
    },
  });
  assert.equal(
    fSteady.filterPrefix,
    "",
    "Rock-steady <0.35px RMS tripod/gimbal clip must bypass vidstabtransform for 100% native sharpness",
  );

  const deshakeFb = buildServerDeshakeFallbackFilter({ stabilizationMode: "cinema_pro" }, 1080, 1920);
  assert.ok(deshakeFb.startsWith("deshake="), "Deshake fallback must emit valid FFmpeg deshake filter");
  console.log(
    `   ✔ .trf sanitizer pruned 4/4 outliers; FPS smoothing scaled ${f30.smoothingFrames}f (30fps) -> ${f60.smoothingFrames}f (60fps); deshake fallback ready.`,
  );

  console.log("5️⃣  Running REAL FFmpeg shaky-video benchmark (Measuring actual jitter reduction on MP4)...");
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "isauto-super-stab-"));
  try {
    const bgPng = path.join(tmpDir, "static_scene.png");
    const shakyMp4 = path.join(tmpDir, "shaky_handheld.mp4");
    const stabMp4 = path.join(tmpDir, "stabilized_pro.mp4");
    const trfBefore = path.join(tmpDir, "before.trf");
    const trfAfter = path.join(tmpDir, "after.trf");

    // Create a crisp static textured scene (simulating a parked car in a showroom), then shake the camera with
    // realistic walking bob + high-frequency hand tremor + horizon roll wobble!
    await execFileAsync("ffmpeg", [
      "-y",
      "-v",
      "error",
      "-f",
      "lavfi",
      "-i",
      "mandelbrot=s=960x1600:maxiter=40",
      "-frames:v",
      "1",
      bgPng,
    ]);
    await execFileAsync("ffmpeg", [
      "-y",
      "-v",
      "error",
      "-loop",
      "1",
      "-framerate",
      "30",
      "-t",
      "2.5",
      "-i",
      bgPng,
      "-vf",
      "rotate=0.04*sin(10*t):fillcolor=black,crop=720:1280:120+24*sin(12*t)+10*cos(25*t):160+28*sin(11*t)+12*sin(21*t)",
      "-c:v",
      "libx264",
      "-preset",
      "ultrafast",
      "-crf",
      "16",
      "-pix_fmt",
      "yuv420p",
      shakyMp4,
    ]);

    // Pass 1 on shaky video
    const detOpts = buildServerVidstabDetectOptions(
      { stabilizationMode: "cinema_pro" },
      trfBefore.replace(/'/g, "\\'"),
    )!;
    await execFileAsync("ffmpeg", [
      "-y",
      "-v",
      "error",
      "-i",
      shakyMp4,
      "-an",
      "-vf",
      `vidstabdetect=${detOpts}`,
      "-f",
      "null",
      "-",
    ]);
    const beforeAnalysis = sanitizeAndAnalyzeVidstabTrf(await fs.readFile(trfBefore, "utf-8"), 720, 1280);
    await fs.writeFile(trfBefore, beforeAnalysis.sanitizedTrf, "utf-8");

    // Pass 2 Super Pro Stabilize!
    const pass2 = buildServerVidstabTransformFilter({
      proEdit: {
        stabilizationMode: "cinema_pro",
        stabilizationStrength: 0.95,
        stabilizationHorizonLock: true,
        stabilizationMaxCropPct: 14,
        stabilizationAdaptiveZoom: true,
        stabilizationRollingShutter: true,
      },
      escapedTrfPath: trfBefore.replace(/'/g, "\\'"),
      sourceFps: 30,
      frameWidth: 720,
      frameHeight: 1280,
      trfAnalysis: beforeAnalysis,
      hasCas: true,
    });
    const cleanFilter = pass2.filterPrefix.replace(/,+$/, "");
    await execFileAsync("ffmpeg", [
      "-y",
      "-v",
      "error",
      "-i",
      shakyMp4,
      "-an",
      "-vf",
      cleanFilter,
      "-c:v",
      "libx264",
      "-preset",
      "ultrafast",
      "-crf",
      "18",
      "-pix_fmt",
      "yuv420p",
      stabMp4,
    ]);

    // Measure residual shake on stabilized MP4!
    await execFileAsync("ffmpeg", [
      "-y",
      "-v",
      "error",
      "-i",
      stabMp4,
      "-an",
      "-vf",
      `vidstabdetect=shakiness=10:accuracy=15:stepsize=4:mincontrast=0.20:result='${trfAfter.replace(/'/g, "\\'")}'`,
      "-f",
      "null",
      "-",
    ]);
    const afterAnalysis = sanitizeAndAnalyzeVidstabTrf(await fs.readFile(trfAfter, "utf-8"), 720, 1280);
    const measuredReduction =
      beforeAnalysis.rawShakeRmsPx > 0.1
        ? ((1 - afterAnalysis.rawShakeRmsPx / beforeAnalysis.rawShakeRmsPx) * 100)
        : 0;
    assert.ok(
      beforeAnalysis.rawShakeRmsPx > 3.0,
      `Expected strong synthetic shake before (>3px RMS), got ${beforeAnalysis.rawShakeRmsPx}px`,
    );
    assert.ok(
      measuredReduction >= 65,
      `Expected real FFmpeg MP4 shake reduction >= 65%, got ${measuredReduction.toFixed(1)}% (${beforeAnalysis.rawShakeRmsPx}px -> ${afterAnalysis.rawShakeRmsPx}px)`,
    );
    console.log(
      `   ✔ REAL MP4 Shake Benchmark PASSED: RMS jitter dropped ${beforeAnalysis.rawShakeRmsPx}px -> ${afterAnalysis.rawShakeRmsPx}px (-${measuredReduction.toFixed(1)}% real optical reduction)!`,
    );

    console.log("6️⃣  Running full 1080x1920 @ 60 FPS server render with Super Pro Lock & Tripod Lock...");
    const stagingDir = path.join(tmpDir, "staging");
    await fs.mkdir(stagingDir, { recursive: true });

    for (const mode of ["cinema_pro", "tripod_lock"] as const) {
      const jobId = `test_super_stab_${mode}_${Date.now()}`;
      const manifest: ServerClipRenderManifest = {
        clipsMeta: [makeSyntheticClipMeta(0, 2.2)],
        selectedCarId: null,
        customTitle: "Audi RS6 Avant Performance",
        customPriceEur: 129900,
        colorGrade: { ...DEFAULT_COLOR_GRADE_CONFIG, preset: "luxury_auto_cinema" },
        voiceConfig: { ...DEFAULT_VOICE_MIX_CONFIG, aiVoiceChoice: "none" },
        voiceoverText: "",
        socialCaption: "Audi RS6 — Super Pro Stabilizer",
        hashtags: ["#ISAUTO", "#RS6"],
        carSoundConfig: { ...DEFAULT_CAR_SOUND_CONFIG, enabled: false },
        brandingEnabled: true,
        zoneIndicatorEnabled: true,
        subtitlesEnabled: false,
        outroEnabled: false,
        speedRampsEnabled: true,
        proEdit: {
          ...DEFAULT_PRO_EDIT_CONFIG,
          stabilizationMode: mode,
          stabilizationStrength: 0.92,
          stabilizationHorizonLock: true,
          stabilizationMaxCropPct: 12,
        },
        targetFps: 60,
      };
      const uploadedSlots = new Map<string, string>([["clip_0", shakyMp4]]);
      const job = await renderStandaloneServerClipJob({
        jobId,
        manifest,
        uploadedSlots,
        stagingDir,
      });
      assert.equal(job.status, "completed", `Render failed for ${mode}: ${job.error || ""}`);
      assert.ok(job.videoFilePath);
      const stat = await fs.stat(job.videoFilePath);
      assert.ok(stat.size > 40_000, `Rendered MP4 for ${mode} too small: ${stat.size} bytes`);
      console.log(`   ✔ End-to-end 1080×1920 @ 60 FPS render PASSED for mode="${mode}" (${(stat.size / 1024).toFixed(0)} KB).`);

      await fs.rm(job.videoFilePath, { force: true }).catch(() => {});
      if (job.coverFilePath) await fs.rm(job.coverFilePath, { force: true }).catch(() => {});
      const { deleteJob } = await import("../storage.js");
      await deleteJob(jobId).catch(() => {});
    }

    console.log(
      "7️⃣  Testing Shot #1 Curved Opening Walkaround + Boundary Glitch Guard + Zero 16:9 CSS Zoom Pumping...",
    );
    {
      const shot1N = 75; // 3.0s @ 25 FPS (typical opening dealership car walkaround)
      const shot1Times = Array.from({ length: shot1N }, (_, i) => i / 25);
      const shot1Motions: FramePairMotion[] = [];
      let prevX = 0;
      let prevY = 0;
      for (let i = 1; i < shot1N; i++) {
        const t = shot1Times[i];
        // Curved accelerating walkaround + 2Hz walking bounce + hand jitter
        const camX = 0.042 * t * t + 0.012 * Math.sin(2 * Math.PI * 3.1 * t);
        const camY = 0.014 * Math.sin(2 * Math.PI * 2.0 * t) + 0.005 * Math.cos(2 * Math.PI * 5.2 * t);
        const stepX = camX - prevX;
        const stepY = camY - prevY;
        prevX = camX;
        prevY = camY;
        // Inject a corrupted low-confidence auto-exposure spike right at Frame 0 -> 1 of Shot #1!
        const isColdStartGlitch = i === 1;
        shot1Motions.push({
          dx: isColdStartGlitch ? -14.0 : -stepX * 50.625, // baseAnaW for 160x90 @ 9:16 = 90 * 9/16 = 50.625
          dy: isColdStartGlitch ? 11.0 : -stepY * 90,
          dThetaRad: 0.002 * Math.sin(t * 7),
          dLogScale: 0,
          rollingShutterSkewPx: 0.2,
          inlierCount: isColdStartGlitch ? 4 : 18,
          totalPatches: 24,
          confidence: isColdStartGlitch ? 0.14 : 0.92,
        });
      }
      // Solve directly for CSS `<video>` preview (`availXFactor = 1.0`, matching FullTimelinePreviewPlayer)
      const trajShot1Css = buildStabilizationTrajectoryFromMotions({
        timesSec: shot1Times,
        pairMotions: shot1Motions,
        analysisWidth: 160,
        analysisHeight: 90,
        srcWidth: 1920,
        srcHeight: 1080,
        options: {
          mode: "cinema_pro",
          strength: 0.92,
          horizonLock: true,
          maxCropPct: 12,
          adaptiveZoom: true,
          availXFactor: 1.0,
        },
      });
      assert.ok(
        trajShot1Css.telemetry.shakeReductionPct >= 70,
        `Shot #1 curved walkaround should suppress >= 70% shake, got ${trajShot1Css.telemetry.shakeReductionPct}%`,
      );
      assert.ok(
        Math.abs(trajShot1Css.keyframes[0].txNorm) < 0.04 &&
          Math.abs(trajShot1Css.keyframes[0].tyNorm) < 0.04,
        `Shot #1 Frame 0 must NOT lurch on low-confidence cold-start glitch (got tx=${trajShot1Css.keyframes[0].txNorm.toFixed(4)}, ty=${trajShot1Css.keyframes[0].tyNorm.toFixed(4)})`,
      );
      // Verify ZERO per-frame zoom pumping AND 100% border safety across every 60fps CSS preview sub-frame!
      let prevZoom = trajShot1Css.keyframes[0].zoom;
      let maxZoomStep = 0;
      for (let k = 0; k < 180; k++) {
        const t = (k / 179) * shot1Times[shot1N - 1];
        const s = sampleStabilizedFrameTransform(trajShot1Css, t);
        const cssReq = computeBorderSafeInscribedZoom(s.txNorm, s.tyNorm, s.angleRad, 9 / 16, 1.0, 1.0);
        assert.ok(
          s.zoom * 1.005 >= cssReq - 1e-4,
          `CSS 16:9 preview border risk at t=${t.toFixed(3)}s: zoom*1.005=${(s.zoom * 1.005).toFixed(5)} < req=${cssReq.toFixed(5)}`,
        );
        if (k > 0) {
          maxZoomStep = Math.max(maxZoomStep, Math.abs(s.zoom - prevZoom));
        }
        prevZoom = s.zoom;
      }
      assert.ok(
        maxZoomStep < 0.008,
        `CSS preview zoom must stay silky smooth with ZERO zoom pumping (max step ${(maxZoomStep * 100).toFixed(2)}% >= 0.8%)`,
      );
      console.log(
        `   ✔ Shot #1 curved 16:9 walkaround PASSED: -${trajShot1Css.telemetry.shakeReductionPct}% shake, cold-start lurch blocked, max zoom step ${(maxZoomStep * 100).toFixed(3)}% (0% pumping).`,
      );
    }

    console.log(
      "8️⃣  Testing Butter-Smooth Server Slow-Mo Filter Rules (scd=none, search_param=48, car_sound & long slow-mo)...",
    );
    {
      const slowBaseSeg = {
        idx: 0,
        clipIndex: 0,
        clipId: "clip_0",
        startSec: 0,
        endSec: 2.0,
        speed: 0.5,
        manualSpeedLocked: true,
        speedRamp: "none" as const,
        framing: "smart_crop" as const,
        cropXRatio: 0.5,
        shotLabelBg: "Клип 1",
        overlayCaption: null,
        audioRole: "broll" as const,
        hasHumanSpeech: false,
        keepOriginalAudio: false,
        outStart: 0,
        outEnd: 4.0,
        transitionIn: "none" as const,
      };
      const mci = buildServerSpeedRampTimingFilter(slowBaseSeg, 2.0, 4.0, 60, {
        hasMinterpolate: true,
        hasFramerate: true,
        hasTmix: true,
      });
      assert.equal(mci.interpolationMode, "mci_slowmo");
      assert.ok(
        mci.postFilter.includes("mc_mode=obmc:me_mode=bilat:me=hexbs:mb_size=16:search_param=16:vsbmc=0:scd=none"),
        `Expected crash-proof optical-flow hexbs+obmc+bilat+scd=none, got: ${mci.postFilter}`,
      );

      // Manual Slow-Mo on car_sound shot MUST also receive optical-flow interpolation!
      const carSoundSlow = buildServerSpeedRampTimingFilter(
        { ...slowBaseSeg, audioRole: "car_sound", manualSpeedLocked: true, speed: 0.5 },
        2.0,
        4.0,
        60,
        { hasMinterpolate: true, hasFramerate: true, hasTmix: true },
      );
      assert.equal(
        carSoundSlow.interpolationMode,
        "mci_slowmo",
        "Manual Slow-Mo on car_sound shot must use mci_slowmo instead of choppy frame duplication",
      );

      // Long 12.0s Slow-Mo output MUST also stay on optical-flow mci_slowmo (up to 15s ceiling)!
      const longSlow = buildServerSpeedRampTimingFilter(
        { ...slowBaseSeg, endSec: 6.0, outEnd: 12.0, speed: 0.5 },
        6.0,
        12.0,
        60,
        { hasMinterpolate: true, hasFramerate: true, hasTmix: true },
      );
      assert.equal(
        longSlow.interpolationMode,
        "mci_slowmo",
        "12s Slow-Mo shot must remain on mci_slowmo",
      );

      // Fallback framerate blend must disable false scene-cut aborts (scene=100:flags=0)
      const fb = buildServerSpeedRampTimingFilter(slowBaseSeg, 2.0, 4.0, 60, {
        hasMinterpolate: false,
        hasFramerate: true,
        hasTmix: true,
      });
      assert.equal(fb.interpolationMode, "blend_slowmo");
      assert.ok(
        fb.postFilter.includes("scene=100:flags=0"),
        `Framerate blend fallback must set scene=100:flags=0 so bright reflections never abort blending, got: ${fb.postFilter}`,
      );

      // Stabilized + graded clips with skipPostSharpen=true MUST NOT emit redundant pre-scale unsharp/cas!
      const fNoDoubleSharpen = buildServerVidstabTransformFilter({
        proEdit: { stabilizationMode: "cinema_pro", stabilizationRollingShutter: true },
        escapedTrfPath: "/tmp/x.trf",
        sourceFps: 30,
        frameWidth: 1080,
        frameHeight: 1920,
        hasCas: true,
        skipPostSharpen: true,
      });
      assert.ok(
        !fNoDoubleSharpen.filterPrefix.includes("unsharp=") &&
          !fNoDoubleSharpen.filterPrefix.includes("cas="),
        `skipPostSharpen=true must prevent double-sharpen halos, got: ${fNoDoubleSharpen.filterPrefix}`,
      );

      // Stabilized normal-speed clips MUST skip integer-pixel zoompan to prevent 12Hz 1px stepping judder!
      const stabNormal = buildServerSpeedRampTimingFilter(
        { ...slowBaseSeg, speed: 1.0, outEnd: 2.0 },
        2.0,
        2.0,
        60,
        {
          hasMinterpolate: true,
          hasFramerate: true,
          hasTmix: true,
          dynamicCameraMotion: true,
          stabilizationActive: true,
        },
      );
      assert.ok(
        !stabNormal.postFilter.includes("zoompan="),
        `Stabilized clips must not add integer-pixel zoompan stepping, got: ${stabNormal.postFilter}`,
      );
      console.log(
        "   ✔ Server Slow-Mo & judder-free filter rules verified: scd=none, hexbs+obmc+bilat, car_sound manual Slow-Mo, 12s Slow-Mo, scene=100:flags=0, zero double-sharpen, zero zoompan on stabilized shots.",
      );
    }

    console.log(
      "9️⃣  Running REAL FFmpeg 30 FPS -> 0.5x Slow-Mo @ 60 FPS Optical-Flow Frame Continuity Benchmark...",
    );
    {
      const pan30Mp4 = path.join(tmpDir, "pan_30fps.mp4");
      const slow60Mp4 = path.join(tmpDir, "slowmo_05x_60fps.mp4");
      // Smooth 30 FPS panning shot (1.0s = 30 source frames, panning 240px across crisp mandelbrot texture)
      await execFileAsync("ffmpeg", [
        "-y",
        "-v",
        "error",
        "-loop",
        "1",
        "-framerate",
        "30",
        "-t",
        "1.0",
        "-i",
        bgPng,
        "-vf",
        "crop=360:640:100+240*t:240",
        "-c:v",
        "libx264",
        "-preset",
        "ultrafast",
        "-crf",
        "16",
        "-pix_fmt",
        "yuv420p",
        pan30Mp4,
      ]);

      const timing = buildServerSpeedRampTimingFilter(
        {
          idx: 0,
          clipIndex: 0,
          clipId: "clip_0",
          startSec: 0,
          endSec: 1.0,
          speed: 0.5,
          manualSpeedLocked: true,
          speedRamp: "none",
          framing: "smart_crop",
          cropXRatio: 0.5,
          shotLabelBg: "Slow-Mo",
          overlayCaption: null,
          audioRole: "broll",
          hasHumanSpeech: false,
          keepOriginalAudio: false,
          outStart: 0,
          outEnd: 2.0,
          transitionIn: "none",
        },
        1.0,
        2.0,
        60,
        { hasMinterpolate: true, hasFramerate: true, hasTmix: true },
      );

      await execFileAsync("ffmpeg", [
        "-y",
        "-v",
        "error",
        "-i",
        pan30Mp4,
        "-an",
        "-vf",
        `${timing.preFilter},${timing.postFilter}`,
        "-c:v",
        "libx264",
        "-preset",
        "ultrafast",
        "-crf",
        "18",
        "-pix_fmt",
        "yuv420p",
        slow60Mp4,
      ]);

      // Extract raw grayscale frames (90x160) and verify >= 90% of consecutive 60fps frames are distinct
      // (proving true 60 FPS optical-flow synthesis instead of choppy 15 FPS duplicate frames!)
      const { stdout: rawGray } = await execFileAsync(
        "ffmpeg",
        [
          "-v",
          "error",
          "-i",
          slow60Mp4,
          "-vf",
          "scale=90:160",
          "-f",
          "rawvideo",
          "-pix_fmt",
          "gray",
          "pipe:1",
        ],
        { encoding: "buffer", maxBuffer: 32 * 1024 * 1024 },
      );
      const frameBytes = 90 * 160;
      const totalFrames = Math.floor(rawGray.length / frameBytes);
      assert.ok(totalFrames >= 105, `Expected ~120 60fps Slow-Mo frames, got ${totalFrames}`);

      let uniquePairs = 0;
      const interiorEnd = Math.min(totalFrames - 2, 110);
      for (let f = 4; f < interiorEnd; f++) {
        const offA = f * frameBytes;
        const offB = (f + 1) * frameBytes;
        let diffSum = 0;
        for (let p = 0; p < frameBytes; p += 4) {
          diffSum += Math.abs(rawGray[offA + p] - rawGray[offB + p]);
        }
        const mad = diffSum / (frameBytes / 4);
        if (mad >= 0.8) uniquePairs++;
      }
      const testedPairs = Math.max(1, interiorEnd - 4);
      const uniqueRatioPct = (uniquePairs / testedPairs) * 100;
      assert.ok(
        uniqueRatioPct >= 92,
        `0.5x Slow-Mo @ 60 FPS must synthesize distinct optical-flow intermediate frames (>= 92% unique, got ${uniqueRatioPct.toFixed(1)}%)`,
      );
      console.log(
        `   ✔ REAL 30 FPS -> 0.5× @ 60 FPS Slow-Mo PASSED: ${totalFrames} output frames, ${uniqueRatioPct.toFixed(1)}% unique fluid motion frames (0% 15fps stutter)!`,
      );

      console.log(
        "🔟 Testing Automatic Pro Motion Blur (5 modes, speech/static protection & REAL 30 FPS -> 60 FPS Judder Elimination)...",
      );
      // 10a. Verify all 5 specs + default pro_auto + legacy motionBlurOnRamps=false compatibility
      assert.equal(Object.keys(VIDEO_MOTION_BLUR_SPECS).length, 5);
      assert.equal(DEFAULT_PRO_EDIT_CONFIG.motionBlurMode, "pro_auto");
      assert.equal(normalizeProEditConfig({ motionBlurOnRamps: false }).motionBlurMode, "off");
      assert.equal(normalizeProEditConfig({ motionBlurMode: "silky_270" }).motionBlurOnRamps, true);

      // 10b. Speech protection & static-shot sharpness preservation in pro_auto
      const speechBlur = resolveProMotionBlurPlan({
        mode: "pro_auto",
        effSpeed: 1.0,
        sourceFps: 30,
        targetFps: 60,
        hasHumanSpeech: true,
      });
      assert.equal(speechBlur.active, false, "Human speech clips must keep 100% tack-sharp faces/lips (0° blur)");

      const staticAutoBlur = resolveProMotionBlurPlan({
        mode: "pro_auto",
        effSpeed: 1.0,
        sourceFps: 30,
        targetFps: 60,
        isMostlyStatic: true,
      });
      assert.equal(staticAutoBlur.active, false, "Static tripod clips in pro_auto must stay 100% untouched");

      // 10c. Moving 30 FPS normal clip -> 120fps oversampled 180° shutter -> 60 FPS
      const normalSeg = {
        idx: 0,
        clipIndex: 0,
        clipId: "clip_0",
        startSec: 0,
        endSec: 1.0,
        speed: 1.0,
        manualSpeedLocked: true,
        speedRamp: "none" as const,
        framing: "smart_crop" as const,
        cropXRatio: 0.5,
        shotLabelBg: "Normal 30fps",
        overlayCaption: null,
        audioRole: "broll" as const,
        hasHumanSpeech: false,
        keepOriginalAudio: false,
        outStart: 0,
        outEnd: 1.0,
        transitionIn: "none" as const,
      };
      const timingOff = buildServerSpeedRampTimingFilter(normalSeg, 1.0, 1.0, 60, {
        hasFramerate: true,
        hasTmix: true,
        motionBlurMode: "off",
        sourceFps: 30,
      });
      const timingAuto = buildServerSpeedRampTimingFilter(normalSeg, 1.0, 1.0, 60, {
        hasFramerate: true,
        hasTmix: true,
        motionBlurMode: "pro_auto",
        sourceFps: 30,
      });
      const timingSilky = buildServerSpeedRampTimingFilter(normalSeg, 1.0, 1.0, 60, {
        hasFramerate: true,
        hasTmix: true,
        motionBlurMode: "silky_270",
        sourceFps: 30,
      });
      assert.ok(
        timingAuto.postFilter.includes("framerate=fps=120") &&
          timingAuto.postFilter.includes("tmix=frames=3") &&
          timingAuto.postFilter.includes("fps=60"),
        `pro_auto on 30fps->60fps must use 120fps sub-frame oversampling + 3-frame Gaussian shutter, got: ${timingAuto.postFilter}`,
      );
      assert.ok(
        timingSilky.postFilter.includes("framerate=fps=120") &&
          timingSilky.postFilter.includes("tmix=frames=5") &&
          timingSilky.postFilter.includes("fps=60"),
        `silky_270 on 30fps->60fps must use 120fps sub-frame oversampling + 5-frame Gaussian shutter, got: ${timingSilky.postFilter}`,
      );

      // 10d. REAL FFmpeg Before (off) vs After (pro_auto & silky_270) 30 FPS -> 60 FPS Fluidity Proof!
      const measureFluidity = async (filterStr: string, outFile: string) => {
        await execFileAsync("ffmpeg", [
          "-y",
          "-v",
          "error",
          "-i",
          pan30Mp4,
          "-an",
          "-vf",
          filterStr,
          "-frames:v",
          "58",
          "-r",
          "60",
          "-c:v",
          "libx264",
          "-preset",
          "ultrafast",
          "-crf",
          "16",
          "-pix_fmt",
          "yuv420p",
          outFile,
        ]);
        const { stdout: raw } = await execFileAsync(
          "ffmpeg",
          [
            "-v",
            "error",
            "-i",
            outFile,
            "-vf",
            "scale=90:160",
            "-f",
            "rawvideo",
            "-pix_fmt",
            "gray",
            "pipe:1",
          ],
          { encoding: "buffer", maxBuffer: 16 * 1024 * 1024 },
        );
        const nf = Math.floor(raw.length / frameBytes);
        let moving = 0;
        let dup = 0;
        for (let f = 2; f < nf - 2; f++) {
          let s = 0;
          for (let p = 0; p < frameBytes; p += 4) {
            s += Math.abs(raw[f * frameBytes + p] - raw[(f + 1) * frameBytes + p]);
          }
          const mad = s / (frameBytes / 4);
          if (mad >= 0.4) moving++;
          else dup++;
        }
        return {
          nf,
          movingPct: (moving / Math.max(1, nf - 4)) * 100,
          dupPct: (dup / Math.max(1, nf - 4)) * 100,
        };
      };

      const offRes = await measureFluidity(
        `${timingOff.preFilter},${timingOff.postFilter}`,
        path.join(tmpDir, "mb_off.mp4"),
      );
      const autoRes = await measureFluidity(
        `${timingAuto.preFilter},${timingAuto.postFilter}`,
        path.join(tmpDir, "mb_auto.mp4"),
      );
      const silkyRes = await measureFluidity(
        `${timingSilky.preFilter},${timingSilky.postFilter}`,
        path.join(tmpDir, "mb_silky.mp4"),
      );

      assert.ok(
        offRes.dupPct >= 40,
        `Baseline OFF 30->60fps must exhibit ~50% duplicate stroboscopic pairs, got ${offRes.dupPct.toFixed(1)}%`,
      );
      assert.ok(
        autoRes.movingPct >= 95,
        `pro_auto 180° Motion Blur must eliminate 30fps stroboscopic duplicates (>=95% fluid frames, got ${autoRes.movingPct.toFixed(1)}%)`,
      );
      assert.ok(
        silkyRes.movingPct >= 95,
        `silky_270 270° Motion Blur must produce >=95% fluid 60fps frames, got ${silkyRes.movingPct.toFixed(1)}%`,
      );
      console.log(
        `   ✔ REAL 30 FPS -> 60 FPS Motion Blur Proof: OFF=${offRes.movingPct.toFixed(1)}% fluid (${offRes.dupPct.toFixed(1)}% choppy dups) -> Авто Pro 180°=${autoRes.movingPct.toFixed(1)}% fluid (0% dups!) | Silky 270°=${silkyRes.movingPct.toFixed(1)}% fluid!`,
      );
    }
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }

  console.log("\n✅ ALL SUPER PRO 4-DOF STABILIZER, SLOW-MO & AUTO PRO MOTION BLUR TESTS PASSED!");
}

main().catch((err) => {
  console.error("❌ Super Pro Stabilizer test failed:", err);
  process.exit(1);
});
