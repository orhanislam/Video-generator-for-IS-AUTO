import assert from "node:assert/strict";
import {
  buildPreviewCssGradeFilter,
  COLOR_GRADE_PRESETS,
  computePerClipAutoMatch,
  DEFAULT_COLOR_GRADE_CONFIG,
  hasCustomClipGradeOverride,
  resolveEffectiveColorGrade,
  type ClipOpticalSummary,
} from "../../shared/clip-director-engine.js";
import {
  evaluateCinemaColorScienceRgb,
  generateCinemaCubeLutText,
} from "../../shared/cinema-pro-fx.js";

function rgbToHue(r: number, g: number, b: number): number {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  if (d <= 1e-6) return 0;
  let h = 0;
  if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) / 6;
  else if (max === g) h = ((b - r) / d + 2) / 6;
  else h = ((r - g) / d + 4) / 6;
  return h;
}

function rgbSat(r: number, g: number, b: number): number {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  return max <= 1e-6 ? 0 : (max - min) / max;
}

function makeClip(overrides: Partial<ClipOpticalSummary>): ClipOpticalSummary {
  const base: ClipOpticalSummary = {
    clipIndex: 0,
    clipId: "clip_0",
    filename: "clip_0.mp4",
    duration: 4.0,
    width: 1080,
    height: 1920,
    orientation: "vertical",
    meanLuma: 128,
    stdLuma: 46,
    p5Luma: 16,
    p95Luma: 222,
    meanSaturation: 56,
    warmthBias: 0,
    tintBias: 0,
    chromaticRatio: 0.34,
    sharpnessScore: 24,
    subjectCenterX: 0.5,
    subjectCenterY: 0.52,
    subjectWidthRatio: 0.78,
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
    trimEndSec: 4.0,
    zone: "exterior",
    shotTag: "ext_front_34",
    ...overrides,
  };
  const auto = computePerClipAutoMatch({
    meanLuma: base.meanLuma,
    stdLuma: base.stdLuma,
    p5Luma: base.p5Luma,
    p95Luma: base.p95Luma,
    meanSaturation: base.meanSaturation,
    warmthBias: base.warmthBias,
    tintBias: base.tintBias,
    chromaticRatio: base.chromaticRatio,
    sharpnessScore: base.sharpnessScore,
    zone: base.zone,
    shotTag: base.shotTag,
  });
  return { ...base, ...auto };
}

function run() {
  console.log("=== Per-clip unique natural vivid & clear filter tests ===");

  // 1. Default preset invariants: natural (zero fake color tint), vivid color pop, crisp clarity
  {
    assert.equal(
      DEFAULT_COLOR_GRADE_CONFIG.preset,
      "natural_vivid_clear",
      "Default preset must be natural_vivid_clear",
    );
    assert.equal(DEFAULT_COLOR_GRADE_CONFIG.autoMatchClips, true);
    const spec = COLOR_GRADE_PRESETS.natural_vivid_clear;
    assert.ok(spec, "natural_vivid_clear preset must exist");
    assert.deepEqual(spec.shadowTintRgb, [0, 0, 0], "Natural filter must have ZERO artificial shadow tint");
    assert.deepEqual(spec.highlightTintRgb, [0, 0, 0], "Natural filter must have ZERO artificial highlight tint");
    assert.equal(spec.temperature, 0, "Natural filter must not wash clips warm or cold by default");
    assert.equal(spec.skinProtection, true);
    assert.ok(spec.vibrance >= 0.25, `Expected strong natural vibrance pop, got ${spec.vibrance}`);
    assert.ok(spec.clarity >= 0.4, `Expected crisp optical clarity, got ${spec.clarity}`);
    assert.ok(spec.vignette <= 0.08, `Natural filter must not darken corners heavily, got ${spec.vignette}`);
  }

  // 2. Natural Vivid & Clear 3D LUT Color Science: neutral lock + true-hue color pop + skin safety
  {
    const natGrade = resolveEffectiveColorGrade(DEFAULT_COLOR_GRADE_CONFIG);
    assert.equal(natGrade.presetId, "natural_vivid_clear");

    // Pure black & pure white remain exact
    assert.deepEqual(
      evaluateCinemaColorScienceRgb(0, 0, 0, natGrade, { presetId: "natural_vivid_clear", cinemaLutEnabled: true }),
      [0, 0, 0],
    );
    assert.deepEqual(
      evaluateCinemaColorScienceRgb(1, 1, 1, natGrade, { presetId: "natural_vivid_clear", cinemaLutEnabled: true }),
      [1, 1, 1],
    );

    // Neutral mid-grey / silver paint stays 100% neutral (zero artificial tint!)
    const [nR, nG, nB] = evaluateCinemaColorScienceRgb(0.5, 0.5, 0.5, natGrade, {
      presetId: "natural_vivid_clear",
      cinemaLutEnabled: true,
    });
    assert.ok(
      Math.max(nR, nG, nB) - Math.min(nR, nG, nB) <= 0.005,
      `Neutral silver/grey must stay cast-free under natural_vivid_clear, got [${nR.toFixed(3)}, ${nG.toFixed(3)}, ${nB.toFixed(3)}]`,
    );

    // Metallic factory blue car paint pops cleanly AND preserves true blue hue (zero fake teal shift!)
    const blueIn: [number, number, number] = [0.16, 0.36, 0.72];
    const [bR, bG, bB] = evaluateCinemaColorScienceRgb(...blueIn, natGrade, {
      presetId: "natural_vivid_clear",
      cinemaLutEnabled: true,
    });
    assert.ok(
      rgbSat(bR, bG, bB) > rgbSat(...blueIn) + 0.05,
      `Blue car paint must pop clearly (${rgbSat(bR, bG, bB).toFixed(3)} vs ${rgbSat(...blueIn).toFixed(3)})`,
    );
    const hueIn = rgbToHue(...blueIn);
    const hueNat = rgbToHue(bR, bG, bB);
    const tealGrade = resolveEffectiveColorGrade({
      ...DEFAULT_COLOR_GRADE_CONFIG,
      preset: "teal_orange_commercial",
    });
    const [tR, tG, tB] = evaluateCinemaColorScienceRgb(...blueIn, tealGrade, {
      presetId: "teal_orange_commercial",
      cinemaLutEnabled: true,
    });
    const hueTeal = rgbToHue(tR, tG, tB);
    assert.ok(
      Math.abs(hueNat - hueIn) < 0.015 && Math.abs(hueNat - hueIn) < Math.abs(hueTeal - hueIn),
      `Natural mode must keep true blue hue without teal shift (in=${hueIn.toFixed(3)}, nat=${hueNat.toFixed(3)}, teal=${hueTeal.toFixed(3)})`,
    );

    // Crimson red brake caliper / taillight pops cleanly
    const redIn: [number, number, number] = [0.72, 0.2, 0.22];
    const [rR, rG, rB] = evaluateCinemaColorScienceRgb(...redIn, natGrade, {
      presetId: "natural_vivid_clear",
      cinemaLutEnabled: true,
    });
    assert.ok(
      rgbSat(rR, rG, rB) > rgbSat(...redIn) + 0.05,
      `Red paint/taillight must pop clearly (${rgbSat(rR, rG, rB).toFixed(3)} vs ${rgbSat(...redIn).toFixed(3)})`,
    );

    // Warm bronze/gold metallic paint pops cleanly while skin stays protected
    const goldIn: [number, number, number] = [0.7, 0.56, 0.2];
    const [goR, goG, goB] = evaluateCinemaColorScienceRgb(...goldIn, natGrade, {
      presetId: "natural_vivid_clear",
      cinemaLutEnabled: true,
    });
    assert.ok(
      rgbSat(goR, goG, goB) > rgbSat(...goldIn) + 0.04,
      `Warm gold/bronze paint must pop cleanly (${rgbSat(goR, goG, goB).toFixed(3)} vs ${rgbSat(...goldIn).toFixed(3)})`,
    );
    const skinIn: [number, number, number] = [0.78, 0.58, 0.48];
    const [skR, skG, skB] = evaluateCinemaColorScienceRgb(...skinIn, natGrade, {
      presetId: "natural_vivid_clear",
      cinemaLutEnabled: true,
    });
    assert.ok(
      rgbSat(skR, skG, skB) - rgbSat(...skinIn) < 0.12,
      `Human skin must stay natural and protected (delta=${(rgbSat(skR, skG, skB) - rgbSat(...skinIn)).toFixed(3)})`,
    );

    // 3D .cube LUT generation succeeds with exact 4,913 entries
    const cubeText = generateCinemaCubeLutText(natGrade, {
      size: 17,
      presetId: "natural_vivid_clear",
      cinemaLutEnabled: true,
    });
    assert.equal(cubeText.trim().split("\n").length, 4 + 17 * 17 * 17);
  }

  // 3. Every distinct clip / shot receives its OWN uniquely tuned natural filter!
  {
    const clips = {
      hazyFlat: makeClip({
        clipIndex: 0,
        clipId: "c_hazy",
        meanLuma: 124,
        stdLuma: 28,
        p5Luma: 34,
        p95Luma: 204,
        meanSaturation: 42,
        warmthBias: -14,
        sharpnessScore: 14,
        zone: "exterior",
        shotTag: "ext_front_34",
      }),
      harshSunWhite: makeClip({
        clipIndex: 1,
        clipId: "c_white_sun",
        meanLuma: 180,
        stdLuma: 68,
        p5Luma: 18,
        p95Luma: 246,
        meanSaturation: 28,
        chromaticRatio: 0.08,
        warmthBias: -2,
        sharpnessScore: 30,
        zone: "exterior",
        shotTag: "ext_side_profile",
      }),
      glossyBlackSun: makeClip({
        clipIndex: 2,
        clipId: "c_black_sun",
        meanLuma: 76,
        stdLuma: 58,
        p5Luma: 8,
        p95Luma: 226,
        meanSaturation: 22,
        chromaticRatio: 0.06,
        warmthBias: 2,
        sharpnessScore: 26,
        zone: "exterior",
        shotTag: "ext_rear_34",
      }),
      wheelBrakesCloseup: makeClip({
        clipIndex: 3,
        clipId: "c_brakes",
        meanLuma: 112,
        stdLuma: 46,
        p5Luma: 12,
        p95Luma: 215,
        meanSaturation: 48,
        chromaticRatio: 0.25,
        warmthBias: 0,
        sharpnessScore: 22,
        zone: "exterior",
        shotTag: "ext_brakes",
      }),
      darkInteriorYellowGreen: makeClip({
        clipIndex: 4,
        clipId: "c_dark_int",
        meanLuma: 60,
        stdLuma: 34,
        p5Luma: 8,
        p95Luma: 162,
        meanSaturation: 36,
        warmthBias: 22,
        tintBias: 14,
        sharpnessScore: 16,
        zone: "interior",
        shotTag: "int_front_seats",
      }),
      ambientHudInterior: makeClip({
        clipIndex: 5,
        clipId: "c_ambient",
        meanLuma: 72,
        stdLuma: 44,
        p5Luma: 6,
        p95Luma: 238,
        meanSaturation: 76,
        warmthBias: -4,
        sharpnessScore: 22,
        zone: "interior",
        shotTag: "int_ambient",
      }),
      vividRedSportsCar: makeClip({
        clipIndex: 6,
        clipId: "c_vivid_red",
        meanLuma: 126,
        stdLuma: 50,
        p5Luma: 14,
        p95Luma: 222,
        meanSaturation: 138,
        chromaticRatio: 0.65,
        warmthBias: 6,
        sharpnessScore: 34,
        zone: "exterior",
        shotTag: "ext_front_34",
      }),
    };

    const gHazy = resolveEffectiveColorGrade(DEFAULT_COLOR_GRADE_CONFIG, clips.hazyFlat);
    const gWhite = resolveEffectiveColorGrade(DEFAULT_COLOR_GRADE_CONFIG, clips.harshSunWhite);
    const gBlack = resolveEffectiveColorGrade(DEFAULT_COLOR_GRADE_CONFIG, clips.glossyBlackSun);
    const gBrakes = resolveEffectiveColorGrade(DEFAULT_COLOR_GRADE_CONFIG, clips.wheelBrakesCloseup);
    const gDarkInt = resolveEffectiveColorGrade(DEFAULT_COLOR_GRADE_CONFIG, clips.darkInteriorYellowGreen);
    const gAmbient = resolveEffectiveColorGrade(DEFAULT_COLOR_GRADE_CONFIG, clips.ambientHudInterior);
    const gVividRed = resolveEffectiveColorGrade(DEFAULT_COLOR_GRADE_CONFIG, clips.vividRedSportsCar);

    // Hazy overcast clip gets Dehaze contrast + stronger color pop + stronger clarity + warm WB correction
    assert.ok(gHazy.contrast > gWhite.contrast + 0.08, `Hazy clip must get dehaze contrast (${gHazy.contrast} > ${gWhite.contrast})`);
    assert.ok(gHazy.vibrance > gVividRed.vibrance + 0.14, `Hazy flat clip must pop more than already-vivid red (${gHazy.vibrance} > ${gVividRed.vibrance})`);
    assert.ok(gHazy.clarity > gDarkInt.clarity + 0.12, `Hazy outdoor clip gets clarity boost while dark cabin guards noise (${gHazy.clarity} > ${gDarkInt.clarity})`);
    assert.ok(gHazy.temperature > 0.08, `Cool overcast cast must be gently neutralized (${gHazy.temperature})`);

    // White car in harsh sun protects highlights & keeps neutral exposure
    assert.ok(gWhite.highlights < gHazy.highlights - 0.1, "Harsh sun white car must recover bright highlights");
    assert.ok(gWhite.contrast < gHazy.contrast, "Harsh midday sun must not over-crunch contrast");

    // Glossy black car keeps deep exposure without washing to grey while opening wheel/tire shadows
    assert.equal(clips.glossyBlackSun.autoExposureOffset, 0);
    assert.ok(gBlack.shadows > gHazy.shadows + 0.1, "Glossy black car opens shadow detail without raising overall exposure");

    // Close-up brake caliper detail gets boosted clarity & chroma accent
    assert.ok(gBrakes.clarity > gVividRed.clarity + 0.08, `Close-up brakes must get crisp acutance (${gBrakes.clarity} > ${gVividRed.clarity})`);
    assert.ok(gBrakes.vibrance > gWhite.vibrance + 0.05, "Brake caliper detail gets vivid accent pop");

    // Dark interior lifts cabin shadows, cools yellow cast, neutralizes fluorescent green tint
    assert.ok(gDarkInt.exposure > gBlack.exposure + 0.15, "Dark interior lifts cabin exposure cleanly");
    assert.ok(gDarkInt.shadows > gBlack.shadows + 0.1, "Dark interior lifts leather shadows cleanly");
    assert.ok(gDarkInt.temperature < -0.1, "Yellow interior cast must be cooled");
    assert.ok(gDarkInt.tint > 0.1, `Fluorescent green cast must be neutralized via tint (${gDarkInt.tint})`);

    // Ambient LED interior guards glowing highlights & keeps vibrant LED pop while capping exposure vs dark seats
    assert.ok(gAmbient.highlights < gDarkInt.highlights - 0.12, "Glowing ambient/HUD highlights must be protected");
    assert.ok(gAmbient.exposure < gDarkInt.exposure - 0.05, "Ambient LED clip must cap exposure so LEDs stay vivid");
    assert.ok(gAmbient.vibrance > gVividRed.vibrance, "Ambient LED shot keeps vivid LED colors");

    // All 7 clips must produce 7 unique resolved parameter signatures & clear Bulgarian diagnostic profiles!
    const allResolved = [gHazy, gWhite, gBlack, gBrakes, gDarkInt, gAmbient, gVividRed];
    const signatures = new Set(
      allResolved.map((g) =>
        [
          g.exposure.toFixed(2),
          g.contrast.toFixed(2),
          g.shadows.toFixed(2),
          g.highlights.toFixed(2),
          g.temperature.toFixed(2),
          g.tint.toFixed(2),
          g.vibrance.toFixed(2),
          g.clarity.toFixed(2),
        ].join("|"),
      ),
    );
    assert.equal(signatures.size, 7, `All 7 distinct clips must yield 7 unique filter setups, got ${signatures.size}`);
    for (const g of allResolved) {
      assert.ok(g.autoGradeProfileBg && g.autoGradeProfileBg.includes("•"), `Missing diagnostic profile: ${g.autoGradeProfileBg}`);
    }
  }

  // 4. Walkaround clip dynamically adapts mid-clip when switching Exterior -> Interior shotTag
  {
    const walkClip = makeClip({
      meanLuma: 118,
      stdLuma: 42,
      p5Luma: 14,
      p95Luma: 224,
      meanSaturation: 52,
      zone: "exterior",
      shotTag: "ext_front_34",
      isMixedWalkaround: true,
    });
    const extFrame = resolveEffectiveColorGrade(DEFAULT_COLOR_GRADE_CONFIG, walkClip, "exterior", "ext_front_34");
    const intFrame = resolveEffectiveColorGrade(DEFAULT_COLOR_GRADE_CONFIG, walkClip, "interior", "int_ambient");
    assert.ok(intFrame.shadows > extFrame.shadows + 0.1, "Interior walkaround frame must lift cabin shadows");
    assert.ok(intFrame.highlights < extFrame.highlights - 0.08, "Interior ambient frame must guard glowing highlights");
    assert.ok(intFrame.vibrance > extFrame.vibrance, "Interior ambient frame boosts LED vibrance");
  }

  // 5. Per-clip customGradeOverride affects ONLY that specific clip + live CSS preview
  {
    const clip1 = makeClip({ clipIndex: 0, clipId: "c1" });
    const clip2 = makeClip({
      clipIndex: 1,
      clipId: "c2",
      customGradeOverride: {
        vibranceOffset: 0.18,
        clarityOffset: 0.15,
        preset: "clean_showroom_daylight",
      },
    });
    assert.equal(hasCustomClipGradeOverride(clip1.customGradeOverride), false);
    assert.equal(hasCustomClipGradeOverride(clip2.customGradeOverride), true);

    const r1 = resolveEffectiveColorGrade(DEFAULT_COLOR_GRADE_CONFIG, clip1);
    const r2 = resolveEffectiveColorGrade(DEFAULT_COLOR_GRADE_CONFIG, clip2);
    assert.equal(r1.presetId, "natural_vivid_clear");
    assert.equal(r2.presetId, "clean_showroom_daylight");
    assert.ok(r2.clarity > r1.clarity + 0.05 || r2.exposure > r1.exposure);

    const css1 = buildPreviewCssGradeFilter(DEFAULT_COLOR_GRADE_CONFIG, clip1, "exterior", "ext_front_34");
    const css2 = buildPreviewCssGradeFilter(DEFAULT_COLOR_GRADE_CONFIG, clip2, "exterior", "ext_front_34");
    assert.notEqual(css1.filter, css2.filter, "Live preview CSS filter must reflect per-clip unique override");
    assert.ok(css1.filter.includes("saturate(") && css1.filter.includes("contrast("));
  }

  console.log("✅ per-clip-unique-natural-grade: all assertions passed");
}

run();
