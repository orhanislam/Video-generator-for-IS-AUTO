import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  buildStoreZipBytes,
  computeCrc32,
  deduplicateBatchFilenames,
  sanitizePhotoExportFilename,
} from "../../client/photo-studio-export";
import {
  applyMaskedPhotoGradeCpuRgba,
  createDefaultPhotoEditSettings,
  resolvePhotoStudioUniforms,
} from "../../client/photo-studio-grader";
import {
  guidedFilterRgb,
  segmentCarPhotoFromRgba,
} from "../../client/photo-studio-masking";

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
        // Glossy crimson car paint
        r = 205;
        g = 24;
        b = 42;
        // Enclosed dark tinted windshield inside cabin
        if (nx >= 0.36 && nx <= 0.64 && ny >= 0.37 && ny <= 0.46) {
          r = 38;
          g = 46;
          b = 58;
        }
        // Dark tires at bottom left & bottom right of car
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
      // Dark charcoal leather & dashboard cabin everywhere, with small bright windshield window center-top
      let r = 36;
      let g = 38;
      let b = 42;
      if (ny >= 0.08 && ny <= 0.32 && nx >= 0.26 && nx <= 0.74) {
        // Bright exterior window blowout seen through windshield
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
    // Equi-luminant red foreground vs green background where grayscale luminance alone would fail!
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
        // Sloppy coarse mask shifted by 3 pixels across the true boundary (x=21..27)
        sloppyCoarse[i] = x >= 21 ? 1.0 : 0.0;
      }
    }

    const snapped = guidedFilterRgb(rCh, gCh, bCh, sloppyCoarse, w, h, 5, 0.001);
    // At x=22 (left of true red boundary x=24, still green!), guided filter should pull sloppy 1.0 down sharply
    const bgSideLeak = snapped[24 * w + 22];
    const fgSideSolid = snapped[24 * w + 26];
    assert.ok(
      fgSideSolid - bgSideLeak > 0.45,
      `Expected crisp chromatic edge separation, got fg=${fgSideSolid.toFixed(3)}, bg=${bgSideLeak.toFixed(3)}`,
    );
  }

  console.log("2. Testing Exterior Car + Sky + Ground Semantic Masking & Windshield Hole Filling...");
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

  // Verify sky pixel at top-center has high skyMask and zero carMask
  const topSkyIdx = 8 * extW + Math.floor(extW * 0.5);
  assert.ok(extMasks.skyMask[topSkyIdx] > 0.8, "Top sky pixel must be strongly masked as sky");
  assert.ok(extMasks.carMask[topSkyIdx] < 0.1, "Top sky pixel must not bleed into car mask");

  // Verify car center body pixel has strong carMask
  const carCenterIdx = Math.floor(extH * 0.58) * extW + Math.floor(extW * 0.5);
  assert.ok(
    extMasks.carMask[carCenterIdx] > 0.75,
    `Car center body must be masked > 0.75, got ${extMasks.carMask[carCenterIdx].toFixed(3)}`,
  );

  // Verify under-car contact shadow exists right below carFloorY
  let maxContact = 0;
  for (let i = 0; i < extMasks.contactShadowMask.length; i++) {
    if (extMasks.contactShadowMask[i] > maxContact) maxContact = extMasks.contactShadowMask[i];
  }
  assert.ok(maxContact > 0.35, `Expected grounded tire contact shadow > 0.35, got ${maxContact}`);

  console.log("3. Testing Interior Cabin Auto-Detection & Cutout Protection Guard...");
  const intRgba = createSyntheticInteriorCabinPhoto(120, 90);
  const intMasks = segmentCarPhotoFromRgba(intRgba, 120, 90);
  assert.equal(intMasks.shotZone, "interior", "Dark leather cabin with windshield must classify as interior");
  assert.ok(
    intMasks.telemetry.autoShadows >= 0.18,
    "Interior cabin telemetry must recommend shadow lift for dark leather/dashboard",
  );

  const studioAttemptOnInterior = createDefaultPhotoEditSettings("is_auto_signature");
  studioAttemptOnInterior.backdropMode = "studio_obsidian";
  const intUniforms = resolvePhotoStudioUniforms(studioAttemptOnInterior, intMasks, 1080);
  assert.equal(
    intUniforms.effectiveBackdropCode,
    0,
    "Interior cabin photos must automatically stay protected from exterior showroom floor cutout!",
  );

  console.log("4. Testing Multi-Zone Selective Grade, Split View & Virtual Showroom Compositor...");
  const extSettings = createDefaultPhotoEditSettings("is_auto_signature");
  const extUniforms = resolvePhotoStudioUniforms(extSettings, extMasks, extH);
  const gradedSelective = applyMaskedPhotoGradeCpuRgba(
    extRgba,
    extW,
    extH,
    extMasks,
    extUniforms,
    "edited",
  );
  assert.equal(gradedSelective.length, extRgba.length);

  // Split mode must keep exact original pixels on the left half (x < 0.5 * W)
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

  // Virtual Studio Cyclorama mode must replace blue sky background with bright neutral studio wall (> 210 RGB)
  const cycloramaSettings = {
    ...extSettings,
    backdropMode: "studio_cyclorama" as const,
  };
  const cycloramaUniforms = resolvePhotoStudioUniforms(cycloramaSettings, extMasks, extH);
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

  console.log("5. Testing PKZIP Archive Integrity, Filename Transliteration & Duplicate Disambiguation...");
  const cleanName = sanitizePhotoExportFilename("БМВ Х5 Варна.JPG", "jpeg", "IS_AUTO_pro");
  assert.equal(cleanName, "BMV_H5_Varna_IS_AUTO_pro.jpg");

  const deduped = deduplicateBatchFilenames(["IMG_01.jpg", "IMG_01.jpg", "IMG_01.jpg"]);
  assert.deepEqual(deduped, ["IMG_01.jpg", "IMG_01_2.jpg", "IMG_01_3.jpg"]);

  // Standard IEEE CRC-32 test vector: "123456789" -> 0xCBF43926
  const testVec = new TextEncoder().encode("123456789");
  assert.equal(computeCrc32(testVec), 0xcbf43926);

  const fileA = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 0xff, 0xd9]);
  const fileB = new TextEncoder().encode("IS AUTO Varna Pro Photo Studio Manifest");
  const zipBytes = buildStoreZipBytes([
    { fileName: "IMG_001_pro.jpg", data: fileA },
    { fileName: "IMG_001_pro.jpg", data: fileB }, // duplicate name -> auto-disambiguated!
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

  console.log("ALL CAR PHOTO STUDIO ENGINE TESTS PASSED!");
}

runTests().catch((err) => {
  console.error("Car Photo Studio test failed:", err);
  process.exit(1);
});
