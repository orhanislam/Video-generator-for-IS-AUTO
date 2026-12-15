import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import {
  buildStoreZipBytes,
  computeCrc32,
  deduplicateBatchFilenames,
  resolveExportMaxDimension,
  sanitizePhotoExportFilename,
} from "../../client/photo-studio-export";
import {
  applyMaskedPhotoGradeCpuRgba,
  createAdaptivePhotoEditSettings,
  createDefaultPhotoEditSettings,
  diagnosePhotoAdaptiveProfile,
  PHOTO_STUDIO_PRESET_LIST,
  resolvePhotoStudioUniforms,
  type PhotoBackdropMode,
} from "../../client/photo-studio-grader";
import {
  applyManualMaskBrushStroke,
  computeMaskedPhotoAutoTelemetry,
  fillEnclosedVehicleSilhouetteHoles,
  guidedFilterRgb,
  isolateHeroCarComponent,
  pruneThinVerticalProtrusions,
  resetManualMaskEdits,
  segmentCarPhotoFromRgba,
} from "../../client/photo-studio-masking";
import {
  computeFramedOutputGeometry,
  computeRgbaHistogram,
  createDefaultPhotoFraming,
} from "../../client/photo-studio-overlays";
import { rankGeminiModels } from "../../shared/gemini-model-resolver";
import {
  buildPhotoStudioAiPrompt,
  PHOTO_STUDIO_AI_SCENE_LIST,
} from "../../shared/photo-studio-ai";

function createSyntheticExteriorCarPhoto(w: number, h: number): Uint8ClampedArray {
  const rgba = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    const ny = y / h;
    for (let x = 0; x < w; x++) {
      const nx = x / w;
      const o = (y * w + x) * 4;

      // Default background: top sky, mid trees/wall, bottom gray asphalt road
      let r = 95;
      let g = 100;
      let b = 104;

      if (ny < 0.36) {
        // Bright blue daylight sky
        r = 115;
        g = 178;
        b = 238;
      } else if (ny >= 0.72) {
        // Asphalt road
        r = 74;
        g = 76;
        b = 80;
      }

      // Centered crimson sports car silhouette (x: 0.20..0.80, y: 0.38..0.76) with dark windshield & tires
      const inCarBody = nx >= 0.2 && nx <= 0.8 && ny >= 0.44 && ny <= 0.75;
      const inCarCabin = nx >= 0.31 && nx <= 0.69 && ny >= 0.34 && ny < 0.45;
      if (inCarBody || inCarCabin) {
        r = 205;
        g = 24;
        b = 42;
        if (nx >= 0.36 && nx <= 0.64 && ny >= 0.37 && ny <= 0.46) {
          r = 38;
          g = 46;
          b = 58;
        }
        const leftTire = Math.hypot((nx - 0.31) * 1.2, (ny - 0.73) * 1.6) < 0.085;
        const rightTire = Math.hypot((nx - 0.69) * 1.2, (ny - 0.73) * 1.6) < 0.085;
        if (leftTire || rightTire) {
          r = 20;
          g = 22;
          b = 26;
        }
      }

      rgba[o] = r;
      rgba[o + 1] = g;
      rgba[o + 2] = b;
      rgba[o + 3] = 255;
    }
  }
  return rgba;
}

function createSyntheticInteriorCabinPhoto(w: number, h: number): Uint8ClampedArray {
  const rgba = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    const ny = y / h;
    for (let x = 0; x < w; x++) {
      const nx = x / w;
      const o = (y * w + x) * 4;
      let r = 36;
      let g = 38;
      let b = 42;
      if (ny >= 0.08 && ny <= 0.32 && nx >= 0.26 && nx <= 0.74) {
        r = 236;
        g = 240;
        b = 244;
      }
      rgba[o] = r;
      rgba[o + 1] = g;
      rgba[o + 2] = b;
      rgba[o + 3] = 255;
    }
  }
  return rgba;
}

async function runTests() {
  console.log("1. Testing 3-Channel Variance-Weighted RGB Edge-Preserving Guided Filter...");
  {
    const w = 64;
    const h = 48;
    const n = w * h;
    const rCh = new Float32Array(n);
    const gCh = new Float32Array(n);
    const bCh = new Float32Array(n);
    const sloppyCoarse = new Float32Array(n);

    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = y * w + x;
        const trueFg = x >= 24;
        rCh[i] = trueFg ? 0.85 : 0.15;
        gCh[i] = trueFg ? 0.15 : 0.85;
        bCh[i] = 0.2;
        sloppyCoarse[i] = x >= 21 ? 1.0 : 0.0;
      }
    }

    const snapped = guidedFilterRgb(rCh, gCh, bCh, sloppyCoarse, w, h, 5, 0.001);
    const bgSideLeak = snapped[24 * w + 22];
    const fgSideSolid = snapped[24 * w + 26];
    assert.ok(
      fgSideSolid - bgSideLeak > 0.45,
      `Expected crisp chromatic edge separation, got fg=${fgSideSolid.toFixed(3)}, bg=${bgSideLeak.toFixed(3)}`,
    );
  }

  console.log("2. Testing Hero-Car Component Isolation, Lamppost Pruning & Exact Hole Filling...");
  {
    const w = 120;
    const h = 90;
    const mask = new Float32Array(w * h);
    const sky = new Float32Array(w * h);

    // Main hero car body (x: 24..96, y: 38..72)
    for (let y = 38; y <= 72; y++) {
      for (let x = 24; x <= 96; x++) {
        mask[y * w + x] = 1;
      }
    }
    // Enclosed dark air intake hole inside bumper (x: 34..46, y: 60..68)
    for (let y = 60; y <= 68; y++) {
      for (let x = 34; x <= 46; x++) {
        mask[y * w + x] = 0;
      }
    }
    // Thin street lamppost sticking straight up from roof (x: 59..61, y: 10..37)
    for (let y = 10; y < 38; y++) {
      for (let x = 59; x <= 61; x++) {
        mask[y * w + x] = 1;
      }
    }
    // Distant background parked car on far left edge (x: 2..14, y: 32..42)
    for (let y = 32; y <= 42; y++) {
      for (let x = 2; x <= 14; x++) {
        mask[y * w + x] = 1;
      }
    }

    const isolated = isolateHeroCarComponent(mask, w, h);
    assert.equal(isolated[36 * w + 8], 0, "Distant parked background car must be isolated out");
    assert.equal(isolated[55 * w + 60], 1, "Hero car center must be preserved");

    const pruned = pruneThinVerticalProtrusions(isolated, w, h);
    assert.equal(pruned[18 * w + 60], 0, "Thin vertical lamppost above roof must be shaved off");
    assert.equal(pruned[55 * w + 60], 1, "Main car body below roof must stay solid");

    const filled = fillEnclosedVehicleSilhouetteHoles(pruned, sky, w, h);
    assert.ok(
      filled[64 * w + 40] >= 0.9,
      `Enclosed bumper air intake hole must be filled >= 0.9, got ${filled[64 * w + 40]}`,
    );
  }

  console.log("3. Testing Exterior Car + Sky + Ground Semantic Masking & Real BMW M5 Asphalt Tolerance...");
  const extW = 160;
  const extH = 120;
  const extRgba = createSyntheticExteriorCarPhoto(extW, extH);
  const extMasks = segmentCarPhotoFromRgba(extRgba, extW, extH);

  assert.equal(extMasks.shotZone, "exterior", "Outdoor car photo must classify as exterior");
  assert.ok(
    extMasks.skyCoverage > 0.18 && extMasks.skyCoverage < 0.5,
    `Expected clean sky coverage ~0.25..0.40, got ${extMasks.skyCoverage.toFixed(3)}`,
  );
  assert.ok(
    extMasks.carBBox.coverage > 0.12 && extMasks.carBBox.coverage < 0.65,
    `Expected car bbox coverage in [0.12..0.65], got ${extMasks.carBBox.coverage.toFixed(3)}`,
  );

  const topSkyIdx = 8 * extW + Math.floor(extW * 0.5);
  assert.ok(extMasks.skyMask[topSkyIdx] > 0.8, "Top sky pixel must be strongly masked as sky");
  assert.ok(extMasks.carMask[topSkyIdx] < 0.1, "Top sky pixel must not bleed into car mask");

  const carCenterIdx = Math.floor(extH * 0.58) * extW + Math.floor(extW * 0.5);
  assert.ok(
    extMasks.carMask[carCenterIdx] > 0.75,
    `Car center body must be masked > 0.75, got ${extMasks.carMask[carCenterIdx].toFixed(3)}`,
  );

  let maxContact = 0;
  for (let i = 0; i < extMasks.contactShadowMask.length; i++) {
    if (extMasks.contactShadowMask[i] > maxContact) maxContact = extMasks.contactShadowMask[i];
  }
  assert.ok(maxContact > 0.35, `Expected grounded tire contact shadow > 0.35, got ${maxContact}`);

  // Real BMW M5 outdoor photo regression test (must detect textured asphalt > 20% and overcast sky!)
  const demoPhotoPath = path.resolve(
    process.cwd(),
    "src/client/assets/sample-car-demo.jpg",
  );
  if (fs.existsSync(demoPhotoPath)) {
    const { data: realBuf, info: realInfo } = await sharp(demoPhotoPath)
      .resize({ width: 320 })
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    const realRgba = new Uint8ClampedArray(realBuf.buffer, realBuf.byteOffset, realBuf.byteLength);
    const realMasks = segmentCarPhotoFromRgba(realRgba, realInfo.width, realInfo.height);
    assert.equal(realMasks.shotZone, "exterior");
    assert.ok(
      realMasks.groundCoverage > 0.2,
      `Real textured asphalt must achieve groundCoverage > 0.20, got ${realMasks.groundCoverage.toFixed(3)}`,
    );
    assert.equal(
      realMasks.telemetry.isOvercastSky,
      true,
      "Gray overcast sky on BMW M5 demo photo must trigger isOvercastSky telemetry",
    );
    assert.ok(
      realMasks.carBBox.minX > 0.05 && realMasks.carBBox.maxX < 0.96,
      `Hero car bbox must not swallow full frame width, got [${realMasks.carBBox.minX.toFixed(2)}..${realMasks.carBBox.maxX.toFixed(2)}]`,
    );
  }

  console.log("4. Testing Interactive Manual Mask Brush & Reset...");
  {
    const painted = applyManualMaskBrushStroke(extMasks, {
      normX: 0.1,
      normY: 0.2,
      radiusNorm: 0.06,
      mode: "add",
      strength: 1.0,
    });
    assert.equal(painted.manuallyRefined, true);
    const sampleIdx = Math.floor(0.2 * extH) * extW + Math.floor(0.1 * extW);
    assert.ok(painted.carMask[sampleIdx] > 0.8, "Add brush must lift carMask at painted stroke");

    const erased = applyManualMaskBrushStroke(painted, {
      normX: 0.1,
      normY: 0.2,
      radiusNorm: 0.06,
      mode: "erase",
      strength: 1.0,
    });
    assert.ok(erased.carMask[sampleIdx] < 0.2, "Erase brush must clear carMask at erased stroke");

    const reset = resetManualMaskEdits(painted);
    assert.equal(reset.manuallyRefined, false);
    assert.ok(
      Math.abs(reset.carMask[sampleIdx] - extMasks.carMask[sampleIdx]) < 0.001,
      "Reset must restore exact original AI mask",
    );
  }

  console.log("5. Testing Interior Cabin Auto-Detection & Cutout Protection Guard...");
  const intRgba = createSyntheticInteriorCabinPhoto(120, 90);
  const intMasks = segmentCarPhotoFromRgba(intRgba, 120, 90);
  assert.equal(intMasks.shotZone, "interior", "Dark leather cabin with windshield must classify as interior");
  assert.ok(
    intMasks.telemetry.autoShadows >= 0.18,
    "Interior cabin telemetry must recommend shadow lift for dark leather/dashboard",
  );

  const studioAttemptOnInterior = createDefaultPhotoEditSettings("is_auto_signature");
  studioAttemptOnInterior.backdropMode = "studio_architectural";
  const intUniforms = resolvePhotoStudioUniforms(studioAttemptOnInterior, intMasks, 1080);
  assert.equal(
    intUniforms.effectiveBackdropCode,
    0,
    "Interior cabin photos must automatically stay protected from exterior showroom floor cutout!",
  );

  console.log("6. Testing Natural True-Color Filter, All 9 Presets, 5 Showrooms & Live Histogram...");
  assert.equal(PHOTO_STUDIO_PRESET_LIST.length, 9, "Must provide all 9 curated automotive presets including Natural True-Color");
  assert.equal(
    PHOTO_STUDIO_PRESET_LIST[0].id,
    "natural_true_color",
    "Natural True-Color (Естествен Цвят) must be the #1 first preset",
  );
  const natDefault = createDefaultPhotoEditSettings();
  assert.equal(natDefault.preset, "natural_true_color", "Default Photo Studio preset must be natural_true_color");
  const natUniforms = resolvePhotoStudioUniforms(natDefault, extMasks, extH);
  assert.deepEqual(natUniforms.shadowTintRgb, [0, 0, 0], "Natural Pro filter must apply zero artificial shadow color tint");
  assert.deepEqual(natUniforms.highlightTintRgb, [0, 0, 0], "Natural Pro filter must apply zero artificial highlight color tint");
  assert.equal(natUniforms.overcastSkyRescue, 0, "Natural Pro filter must not paint artificial sky color");
  assert.equal(natUniforms.skyBlueBoost, 0, "Natural Pro filter must not add fake blue tint to sky");
  assert.ok(natUniforms.bgBlurRadiusPx > 3.0, `Natural Pro filter must apply full-frame f/1.8 background bokeh > 3px, got ${natUniforms.bgBlurRadiusPx}`);
  assert.ok(natUniforms.carVibranceBoost >= 0.14, `Natural Pro filter must make car paint color pop richly, got ${natUniforms.carVibranceBoost}`);
  assert.ok(natUniforms.casStrength >= 0.5, `Natural Pro filter must apply crisp prime-lens CAS sharpness, got ${natUniforms.casStrength}`);

  const natOut = applyMaskedPhotoGradeCpuRgba(extRgba, extW, extH, extMasks, natUniforms, "edited");
  assert.equal(natOut.length, extRgba.length);

  const allBackdrops: PhotoBackdropMode[] = [
    "selective_grade",
    "studio_architectural",
    "studio_obsidian",
    "studio_cyclorama",
    "studio_sunset_coast",
  ];
  for (const backdrop of allBackdrops) {
    const s = createDefaultPhotoEditSettings("mobile_bg_boost");
    s.backdropMode = backdrop;
    const u = resolvePhotoStudioUniforms(s, extMasks, extH);
    const out = applyMaskedPhotoGradeCpuRgba(extRgba, extW, extH, extMasks, u, "edited");
    assert.equal(out.length, extRgba.length);
  }

  const extSettings = createDefaultPhotoEditSettings("is_auto_signature");
  const extUniforms = resolvePhotoStudioUniforms(extSettings, extMasks, extH);

  // Split mode must keep exact original pixels on the left half
  const splitOut = applyMaskedPhotoGradeCpuRgba(
    extRgba,
    extW,
    extH,
    extMasks,
    extUniforms,
    "split",
    0.5,
  );
  const leftSampleOffset = (20 * extW + 10) * 4;
  assert.equal(splitOut[leftSampleOffset], extRgba[leftSampleOffset]);
  assert.equal(splitOut[leftSampleOffset + 1], extRgba[leftSampleOffset + 1]);
  assert.equal(splitOut[leftSampleOffset + 2], extRgba[leftSampleOffset + 2]);

  // White OEM Cyclorama replaces blue sky with bright studio wall
  const cycloramaUniforms = resolvePhotoStudioUniforms(
    { ...extSettings, backdropMode: "studio_cyclorama" },
    extMasks,
    extH,
  );
  assert.equal(cycloramaUniforms.effectiveBackdropCode, 2);
  const cycloramaOut = applyMaskedPhotoGradeCpuRgba(
    extRgba,
    extW,
    extH,
    extMasks,
    cycloramaUniforms,
    "edited",
  );
  const skyOff = topSkyIdx * 4;
  assert.ok(
    cycloramaOut[skyOff] > 205 && cycloramaOut[skyOff + 1] > 205 && cycloramaOut[skyOff + 2] > 210,
    `Expected white cyclorama studio wall replacing sky, got RGB(${cycloramaOut[skyOff]}, ${cycloramaOut[skyOff + 1]}, ${cycloramaOut[skyOff + 2]})`,
  );

  // Architectural Concrete Showroom resolves code 3 & renders matte architectural tones
  const archUniforms = resolvePhotoStudioUniforms(
    { ...extSettings, backdropMode: "studio_architectural" },
    extMasks,
    extH,
  );
  assert.equal(archUniforms.effectiveBackdropCode, 3);

  // Live RGB Histogram returns 64 normalized bins
  const hist = computeRgbaHistogram(cycloramaOut, 2);
  assert.equal(hist.r.length, 64);
  assert.equal(hist.luma.length, 64);
  assert.ok(hist.luma.some((v) => v > 0.5), "Histogram must contain populated tonal bins");

  console.log("7. Testing Crop Aspect Geometry, Horizon Rotation Auto-Zoom & Gemini 3 Pro Image Resolver...");
  {
    const f43 = { ...createDefaultPhotoFraming(), aspectRatio: "4:3" as const, rotationDeg: 4 };
    const geom = computeFramedOutputGeometry(1920, 1080, f43, 1920);
    assert.ok(
      Math.abs(geom.outWidth / geom.outHeight - 4 / 3) < 0.02,
      `4:3 crop geometry must match 1.333, got ${(geom.outWidth / geom.outHeight).toFixed(3)}`,
    );
    assert.ok(
      geom.effectiveScale > 1.08,
      "Horizon rotation must auto-zoom past 1.0 to eliminate empty black corner triangles",
    );

    const rankedPro = rankGeminiModels(
      ["models/gemini-2.5-flash-image", "models/gemini-3.1-flash-image", "models/gemini-3-pro-image"],
      "image_pro",
    );
    assert.equal(rankedPro[0], "gemini-3-pro-image", "image_pro must prioritize gemini-3-pro-image");

    const rankedFast = rankGeminiModels(
      ["models/gemini-2.5-flash-image", "models/gemini-3.1-flash-image", "models/gemini-3-pro-image"],
      "image_fast",
    );
    assert.equal(
      rankedFast[0],
      "gemini-3.1-flash-image",
      "image_fast must prioritize gemini-3.1-flash-image",
    );

    assert.equal(PHOTO_STUDIO_AI_SCENE_LIST.length, 7);
    assert.equal(PHOTO_STUDIO_AI_SCENE_LIST[0].id, "natural_color_pro");
    const pNatural = buildPhotoStudioAiPrompt({
      sceneId: "natural_color_pro",
      shotZone: "exterior",
    });
    assert.ok(pNatural.includes("do NOT replace the background"));

    const pExterior = buildPhotoStudioAiPrompt({
      sceneId: "dealership_luxury_showroom",
      shotZone: "exterior",
      replaceLicensePlate: true,
      plateText: "IS AUTO",
    });
    assert.ok(pExterior.includes("STRICT FIDELITY RULE"));
    assert.ok(pExterior.includes("IS AUTO"));

    // Interior safeguard: never places an interior cabin shot onto an exterior showroom floor
    const pInterior = buildPhotoStudioAiPrompt({
      sceneId: "dealership_luxury_showroom",
      shotZone: "interior",
    });
    assert.ok(pInterior.includes("automotive interior HDR retouch"));
  }

  console.log("8. Testing WebP/JPG/PNG Filenames, Resolution Presets & PKZIP Archive Integrity...");
  assert.equal(sanitizePhotoExportFilename("БМВ Х5 Варна.JPG", "jpeg", "IS_AUTO_pro"), "BMV_H5_Varna_IS_AUTO_pro.jpg");
  assert.equal(sanitizePhotoExportFilename("Mercedes S500.png", "webp", "IS_AUTO_pro"), "Mercedes_S500_IS_AUTO_pro.webp");
  assert.equal(resolveExportMaxDimension("full_4k"), 4096);
  assert.equal(resolveExportMaxDimension("mobile_bg_hd"), 1920);
  assert.equal(resolveExportMaxDimension("web_social"), 1600);

  const deduped = deduplicateBatchFilenames(["IMG_01.jpg", "IMG_01.jpg", "IMG_01.jpg"]);
  assert.deepEqual(deduped, ["IMG_01.jpg", "IMG_01_2.jpg", "IMG_01_3.jpg"]);

  const testVec = new TextEncoder().encode("123456789");
  assert.equal(computeCrc32(testVec), 0xcbf43926);

  const fileA = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 0xff, 0xd9]);
  const fileB = new TextEncoder().encode("IS AUTO Varna Pro Photo Studio Manifest");
  const zipBytes = buildStoreZipBytes([
    { fileName: "IMG_001_pro.jpg", data: fileA },
    { fileName: "IMG_001_pro.jpg", data: fileB },
  ]);

  const tmpZipPath = path.join(os.tmpdir(), `is_auto_photo_test_${Date.now()}.zip`);
  fs.writeFileSync(tmpZipPath, zipBytes);
  try {
    const pyCheck = execFileSync(
      "python3",
      [
        "-c",
        `
import zipfile, sys
with zipfile.ZipFile(sys.argv[1], 'r') as zf:
    bad = zf.testzip()
    assert bad is None, f"Corrupt entry: {bad}"
    names = zf.namelist()
    assert names == ["IMG_001_pro.jpg", "IMG_001_pro_2.jpg"], f"Unexpected names: {names}"
    assert len(zf.read("IMG_001_pro.jpg")) == 10
    assert zf.read("IMG_001_pro_2.jpg").decode("utf-8") == "IS AUTO Varna Pro Photo Studio Manifest"
print("ZIP_VERIFIED_OK")
        `,
        tmpZipPath,
      ],
      { encoding: "utf8" },
    );
    assert.ok(pyCheck.includes("ZIP_VERIFIED_OK"));
  } finally {
    fs.rmSync(tmpZipPath, { force: true });
  }

  console.log(
    "9. Testing Unique Per-Photo Adaptive Calibration across 6 Distinct Automotive Scenarios...",
  );
  {
    const makeScenarioMasks = (opts: {
      w?: number;
      h?: number;
      shotZone: "exterior" | "interior";
      carRgb: [number, number, number];
      bgRgb: [number, number, number];
      skyRgb: [number, number, number];
      carCoverage: number;
      skyCoverage: number;
      groundCoverage: number;
      glareFraction?: number;
      shadowFraction?: number;
      textureAmp?: number;
    }) => {
      const w = opts.w ?? 64;
      const h = opts.h ?? 48;
      const n = w * h;
      const rCh = new Float32Array(n);
      const gCh = new Float32Array(n);
      const bCh = new Float32Array(n);
      const luma = new Float32Array(n);
      const carMask = new Float32Array(n);
      const skyMask = new Float32Array(n);
      const groundMask = new Float32Array(n);
      const contactShadowMask = new Float32Array(n);

      const skyRows = Math.round(h * opts.skyCoverage);
      const carCountTarget = Math.round(n * opts.carCoverage);
      let carCount = 0;

      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const i = y * w + x;
          let r = opts.bgRgb[0];
          let g = opts.bgRgb[1];
          let b = opts.bgRgb[2];

          if (y < skyRows) {
            skyMask[i] = 1;
            r = opts.skyRgb[0];
            g = opts.skyRgb[1];
            b = opts.skyRgb[2];
          } else if (carCount < carCountTarget) {
            carMask[i] = 1;
            const frac = carCount / Math.max(1, carCountTarget);
            carCount++;
            if (opts.glareFraction && frac < opts.glareFraction) {
              r = 0.96;
              g = 0.96;
              b = 0.96;
            } else if (opts.shadowFraction && frac > 1 - opts.shadowFraction) {
              r = 0.05;
              g = 0.05;
              b = 0.05;
            } else {
              const amp = opts.textureAmp ?? 0.03;
              const delta = ((x + y) % 2 === 0 ? 1 : -1) * amp;
              r = Math.min(1, Math.max(0, opts.carRgb[0] + delta));
              g = Math.min(1, Math.max(0, opts.carRgb[1] + delta));
              b = Math.min(1, Math.max(0, opts.carRgb[2] + delta));
            }
          } else {
            groundMask[i] = opts.groundCoverage > 0.02 ? 1 : 0;
          }
          rCh[i] = r;
          gCh[i] = g;
          bCh[i] = b;
          luma[i] = 0.2126 * r + 0.7152 * g + 0.0722 * b;
        }
      }

      const telemetry = computeMaskedPhotoAutoTelemetry(
        rCh,
        gCh,
        bCh,
        luma,
        carMask,
        skyMask,
        opts.shotZone,
        {
          width: w,
          height: h,
          carCoverage: opts.carCoverage,
          groundCoverage: opts.groundCoverage,
        },
      );

      return {
        ...extMasks,
        width: w,
        height: h,
        carMask,
        originalCarMask: new Float32Array(carMask),
        skyMask,
        groundMask,
        contactShadowMask,
        shotZone: opts.shotZone,
        skyCoverage: opts.skyCoverage,
        groundCoverage: opts.groundCoverage,
        carBBox: { ...extMasks.carBBox, coverage: opts.carCoverage },
        telemetry,
      };
    };

    // Scenario A: Bright white/pearl car in harsh direct sun
    const whiteSunMasks = makeScenarioMasks({
      shotZone: "exterior",
      carRgb: [0.82, 0.83, 0.84],
      bgRgb: [0.46, 0.45, 0.44],
      skyRgb: [0.65, 0.78, 0.94],
      carCoverage: 0.42,
      skyCoverage: 0.22,
      groundCoverage: 0.36,
      glareFraction: 0.22,
      shadowFraction: 0.14,
    });
    const whiteSunSettings = createAdaptivePhotoEditSettings(whiteSunMasks, "natural_true_color");
    const whiteSunDiag = diagnosePhotoAdaptiveProfile(whiteSunMasks);
    assert.equal(whiteSunMasks.telemetry.paintTone, "bright");
    assert.equal(whiteSunMasks.telemetry.lightingCondition, "harsh_sun");
    assert.ok(whiteSunSettings.exposureOffset <= -0.1, `White harsh-sun car must lower EV, got ${whiteSunSettings.exposureOffset}`);
    assert.ok(whiteSunSettings.highlightsOffset <= -0.28, `White harsh-sun car must pull highlights, got ${whiteSunSettings.highlightsOffset}`);
    assert.ok(whiteSunDiag.aiRetouchDirective.includes("white/pearl/silver"));

    // Scenario B: Dim underexposed garage / evening shot
    const lowLightMasks = makeScenarioMasks({
      shotZone: "exterior",
      carRgb: [0.16, 0.17, 0.2],
      bgRgb: [0.15, 0.15, 0.16],
      skyRgb: [0.12, 0.14, 0.18],
      carCoverage: 0.44,
      skyCoverage: 0.08,
      groundCoverage: 0.48,
      shadowFraction: 0.25,
    });
    const lowLightSettings = createAdaptivePhotoEditSettings(lowLightMasks, "natural_true_color");
    assert.equal(lowLightMasks.telemetry.lightingCondition, "low_light");
    assert.ok(lowLightSettings.exposureOffset >= 0.12, `Low-light garage shot must boost EV, got ${lowLightSettings.exposureOffset}`);
    assert.ok(lowLightSettings.shadowsOffset >= 0.18, `Low-light garage shot must lift shadows, got ${lowLightSettings.shadowsOffset}`);
    assert.ok((lowLightSettings.sharpness ?? 1) < 0.58, `Low-light shot must restrain sharpness to avoid noise, got ${lowLightSettings.sharpness}`);

    // Scenario C: Flat hazy washed-out phone shot
    const hazyMasks = makeScenarioMasks({
      shotZone: "exterior",
      carRgb: [0.42, 0.46, 0.54],
      bgRgb: [0.45, 0.45, 0.46],
      skyRgb: [0.76, 0.77, 0.78],
      carCoverage: 0.4,
      skyCoverage: 0.2,
      groundCoverage: 0.4,
      textureAmp: 0.01,
    });
    const hazySettings = createAdaptivePhotoEditSettings(hazyMasks, "natural_true_color");
    assert.equal(hazyMasks.telemetry.lightingCondition, "hazy_flat");
    assert.ok((hazySettings.dehaze ?? 0) >= 0.5, `Hazy flat shot must boost Dehaze >= 0.50, got ${hazySettings.dehaze}`);
    assert.ok(hazySettings.contrastOffset >= 0.08, `Hazy flat shot must add contrast, got ${hazySettings.contrastOffset}`);

    // Scenario D: Interior cabin with bright windows
    const interiorAdaptive = createAdaptivePhotoEditSettings(intMasks, "natural_true_color");
    const interiorDiag = diagnosePhotoAdaptiveProfile(intMasks);
    assert.equal(interiorAdaptive.bgSeparation, 0, "Interior cabin must have 0% fake background bokeh");
    assert.ok(interiorAdaptive.shadowsOffset >= 0.06, "Interior cabin must lift leather shadows");
    assert.ok(interiorDiag.shortBadgeBg.includes("Интериор"));

    // Scenario E: Close-up detail shot (alloy rim / headlight macro)
    const closeupMasks = makeScenarioMasks({
      shotZone: "exterior",
      carRgb: [0.4, 0.42, 0.46],
      bgRgb: [0.35, 0.35, 0.35],
      skyRgb: [0.5, 0.5, 0.5],
      carCoverage: 0.76,
      skyCoverage: 0,
      groundCoverage: 0.02,
      shadowFraction: 0.15,
    });
    const closeupSettings = createAdaptivePhotoEditSettings(closeupMasks, "natural_true_color");
    assert.equal(closeupMasks.telemetry.framingType, "closeup_detail");
    assert.ok(closeupSettings.bgSeparation <= 0.14, `Close-up detail shot must keep bokeh minimal <= 0.14, got ${closeupSettings.bgSeparation}`);
    assert.ok((closeupSettings.sharpness ?? 0) >= 0.68, `Close-up detail shot must maximize macro sharpness, got ${closeupSettings.sharpness}`);

    // Scenario F: Wide distant car in busy parking lot
    const wideLotMasks = makeScenarioMasks({
      shotZone: "exterior",
      carRgb: [0.18, 0.24, 0.38],
      bgRgb: [0.52, 0.52, 0.52],
      skyRgb: [0.76, 0.77, 0.78],
      carCoverage: 0.2,
      skyCoverage: 0.25,
      groundCoverage: 0.55,
      shadowFraction: 0.15,
    });
    const wideLotSettings = createAdaptivePhotoEditSettings(wideLotMasks, "natural_true_color");
    assert.equal(wideLotMasks.telemetry.framingType, "wide_lot");
    assert.ok(wideLotSettings.bgSeparation >= 0.66, `Wide parking lot shot must increase f/1.8 bokeh >= 0.66, got ${wideLotSettings.bgSeparation}`);

    // Verify all 6 photos received genuinely unique tailored parameter sets
    const signatures = new Set([
      JSON.stringify(whiteSunSettings),
      JSON.stringify(lowLightSettings),
      JSON.stringify(hazySettings),
      JSON.stringify(interiorAdaptive),
      JSON.stringify(closeupSettings),
      JSON.stringify(wideLotSettings),
    ]);
    assert.equal(signatures.size, 6, "Every distinct photo scenario must produce a unique calibrated settings profile!");

    // Verify Gemini AI prompt cleanly embeds per-photo diagnosis directive
    const customAiPrompt = buildPhotoStudioAiPrompt({
      sceneId: "natural_color_pro",
      shotZone: "exterior",
      photoDiagnosisPrompt: whiteSunDiag.aiRetouchDirective,
    });
    assert.ok(customAiPrompt.includes("UNIQUE PER-PHOTO CALIBRATION FOR THIS EXACT FRAME:"));
    assert.ok(customAiPrompt.includes("white/pearl/silver"));
  }

  console.log("ALL CAR PHOTO STUDIO PRO v2 TESTS PASSED!");
}

runTests().catch((err) => {
  console.error("Car Photo Studio test failed:", err);
  process.exit(1);
});
