import assert from "node:assert/strict";
import {
  buildAllClipsTimeline,
  DEFAULT_CAR_SOUND_CONFIG,
  DEFAULT_VOICE_MIX_CONFIG,
  type ClipOpticalSummary,
} from "../../shared/clip-director-engine";
import {
  alignScriptTextToClips,
  assignClipToShotRow,
  buildAutoShotPlan,
  buildShotLockedNarratorSchedule,
  clearShotPlanRowSpeed,
  clearShotPlanRowTrim,
  computeSpeechMatchedTrimWindow,
  duplicateShotPlanRow,
  estimateRowSpeechDurationSec,
  evaluateShotRowMatch,
  findDuplicateShotPlanRowIndices,
  findLiveSegmentForShotRow,
  formatShotPlanAsText,
  formatSpeedLabelBg,
  isEngineIntroRow,
  isShotPlanInSync,
  joinShotPlanText,
  moveShotPlanRow,
  normalizeShotPlanSingleClipPerRow,
  preserveShotPlanUserEdits,
  removeShotPlanRow,
  resolveShotRowNarrationWindow,
  setShotPlanRowSpeed,
  setShotPlanRowSpeedAndResizeTrim,
  setShotPlanRowTrim,
  SHOT_TEMPLATE_SENTENCES_BG,
  syncShotPlanEngineIntroRow,
  toEngineShotPlan,
  type ShotPlanRow,
} from "../../shared/shot-plan";
import { buildServerSpeedRampTimingFilter } from "../clip-director-server-renderer";
import {
  buildClauseSyncedShotTimeline,
  detectVisualFeatureFromText,
} from "../../shared/script-sync";
import type { ClassifiedPhoto, PhotoShotTag, ScriptSegment, WordTiming } from "../../shared/types";

function makeClip(idx: number, overrides: Partial<ClipOpticalSummary> = {}): ClipOpticalSummary {
  return {
    clipIndex: idx,
    clipId: `clip_${idx}`,
    filename: `clip_${idx + 1}.mp4`,
    duration: 5.0,
    width: 1080,
    height: 1920,
    orientation: "vertical",
    meanLuma: 128,
    stdLuma: 48,
    p5Luma: 28,
    p95Luma: 220,
    meanSaturation: 95,
    warmthBias: 2,
    sharpnessScore: 85,
    subjectCenterX: 0.5,
    subjectWidthRatio: 0.65,
    recommendedFraming: "smart_crop",
    autoExposureOffset: 0,
    autoTempOffset: 0,
    autoShadowsLift: 0,
    autoHighlightsRecover: 0,
    hasAudioTrack: true,
    hasHumanSpeech: false,
    speechRatio: 0,
    speechIntervals: [],
    peakAudioDb: -12,
    audioRole: "broll",
    included: true,
    trimStartSec: 0,
    trimEndSec: 5.0,
    ...overrides,
  };
}

const VOICEOVER =
  "Вижте тази перфектна кола отпред. Страхотни джанти и много ярък дизайн. " +
  "Вътре има Head-Up дисплей, който показва скоростта. Седалките са кожени и удобни.";

const clips = [
  makeClip(0, { zone: "exterior", shotTag: "ext_front_hero" }),
  makeClip(1, { zone: "exterior", shotTag: "ext_wheel" }),
  makeClip(2, { zone: "interior", shotTag: "int_hud" }),
  makeClip(3, { zone: "interior", shotTag: "int_front_seats" }),
];

const baseParams = {
  clips,
  voiceConfig: DEFAULT_VOICE_MIX_CONFIG,
  carSoundConfig: DEFAULT_CAR_SOUND_CONFIG,
  ttsDurationSec: 16,
  outroEnabled: false,
  voiceoverText: VOICEOVER,
};

function testAutoPlanCoversWholeScript() {
  console.log("1. Auto shot plan exposes the narration assigned to every clip...");
  const rows = buildAutoShotPlan(baseParams);
  assert.ok(rows.length >= 3, `expected several shot rows, got ${rows.length}`);
  for (const r of rows) {
    assert.ok(r.text.length > 3, "every row carries narration text");
    assert.ok(r.clipIds.length >= 1, "every row has a clip");
  }
  const joined = joinShotPlanText(rows).replace(/[^\p{L}\p{N}]/gu, "").toLowerCase();
  const orig = VOICEOVER.replace(/[^\p{L}\p{N}]/gu, "").toLowerCase();
  assert.equal(joined, orig, "joined plan text must equal the voiceover (no text lost)");
  const hudRow = rows.find((r) => /head-up/i.test(r.text));
  assert.ok(hudRow, "a row contains the Head-Up sentence");
  assert.ok(hudRow!.clipIds.includes("clip_2"), "auto director shows the HUD clip for the HUD text");
  assert.ok(isShotPlanInSync(rows, joinShotPlanText(rows)));
  console.log("   ✔ auto plan complete, HUD text ↔ HUD clip.");
}

function testUserForcedPlanWins() {
  console.log("2. User-confirmed plan forces the chosen clip for its text...");
  const rows = buildAutoShotPlan(baseParams);
  const hudIdx = rows.findIndex((r) => /head-up/i.test(r.text));
  // User decides the seats clip should illustrate the HUD sentence instead.
  const edited = assignClipToShotRow(rows, hudIdx, "clip_3");
  const tl = buildAllClipsTimeline({
    ...baseParams,
    shotPlan: toEngineShotPlan(edited, clips),
  });
  const seg = tl.segments.find((s) => s.narrationText && /head-up/i.test(s.narrationText));
  assert.ok(seg, "a segment is bound to the Head-Up text");
  assert.equal(seg!.clipIndex, 3, "forced clip plays while Head-Up text is spoken");
  console.log("   ✔ forced assignment respected.");
}

function testReorderAndEditText() {
  console.log("3. Reordering rows reorders the script; edited text is what gets bound...");
  const rows = buildAutoShotPlan(baseParams);
  const moved = moveShotPlanRow(rows, rows.length - 1, -1);
  assert.notDeepEqual(
    moved.map((r) => r.id),
    rows.map((r) => r.id),
  );
  assert.equal(moved[rows.length - 2].id, rows[rows.length - 1].id);

  const hudIdx = rows.findIndex((r) => /head-up/i.test(r.text));
  const custom = rows.map((r, i) =>
    i === hudIdx ? { ...r, text: "Огромен Head-Up дисплей с навигация" } : r,
  );
  const text = joinShotPlanText(custom);
  assert.match(text, /Огромен Head-Up дисплей с навигация\./);
  const tl = buildAllClipsTimeline({
    ...baseParams,
    voiceoverText: text,
    shotPlan: toEngineShotPlan(custom, clips),
  });
  const seg = tl.segments.find((s) => s.narrationText && /Огромен/.test(s.narrationText));
  assert.ok(seg, "edited text is bound to a clip");
  assert.equal(seg!.clipId, rows[hudIdx].clipIds[0]);
  assert.ok(!isShotPlanInSync(custom, VOICEOVER), "plan is out of sync with the old voiceover");
  console.log("   ✔ reorder + edit work and sync detection works.");
}

function testEveryClipStillPlays() {
  console.log("4. Every clip of a confirmed plan still appears in the timeline...");
  const rows = buildAutoShotPlan(baseParams);
  const reversed = [...rows].reverse();
  const tl = buildAllClipsTimeline({
    ...baseParams,
    voiceoverText: joinShotPlanText(reversed),
    shotPlan: toEngineShotPlan(reversed, clips),
  });
  assert.deepEqual([...tl.includedClipIndices].sort(), [0, 1, 2, 3]);
  const order = tl.segments.filter((s) => !s.isContinuationCut).map((s) => s.clipId);
  // a clip reused by several rows plays once as primary (later uses are continuation cuts)
  const expected = [...new Set(reversed.flatMap((r) => r.clipIds))];
  assert.deepEqual(order.slice(0, expected.length), expected, "on-screen order follows plan order");
  console.log("   ✔ plan order respected.");
}

function testSpokenFeatureMatching() {
  console.log("5. Spoken feature ↔ matching clip (HUD, 360°, wheels, horsepower = closest-up)...");
  const mc = [
    makeClip(0, { zone: "exterior", shotTag: "ext_front_34", subjectWidthRatio: 0.7 }),
    makeClip(1, { zone: "exterior", shotTag: "ext_side_profile", subjectWidthRatio: 0.8 }),
    makeClip(2, { zone: "exterior", shotTag: "ext_wheel", subjectWidthRatio: 0.95 }),
    makeClip(3, { zone: "exterior", shotTag: "ext_headlight", subjectWidthRatio: 0.97 }),
    makeClip(4, { zone: "interior", shotTag: "int_cockpit", subjectWidthRatio: 0.6 }),
    makeClip(5, { zone: "interior", shotTag: "int_hud", subjectWidthRatio: 0.9 }),
    makeClip(6, { zone: "interior", shotTag: "int_camera_screen", subjectWidthRatio: 0.9 }),
  ];
  const text =
    "Представяме ви този автомобил. Двигателят развива 286 конски сили. " +
    "Колата е обута на 19 цола джанти. Вътре има Head-Up дисплей. " +
    "Системата за 360 градуса улеснява паркирането.";
  const rows = buildAutoShotPlan({
    clips: mc,
    voiceConfig: DEFAULT_VOICE_MIX_CONFIG,
    carSoundConfig: DEFAULT_CAR_SOUND_CONFIG,
    ttsDurationSec: 22,
    outroEnabled: false,
    voiceoverText: text,
  });
  const tagOf = (re: RegExp) => {
    const row = rows.find((r) => re.test(r.text));
    assert.ok(row, `row for ${re}`);
    return mc.find((c) => c.clipId === row!.clipIds[0])!.shotTag;
  };
  assert.equal(tagOf(/джанти/), "ext_wheel", "wheels spoken → wheel clip");
  assert.equal(tagOf(/Head-Up/), "int_hud", "head-up spoken → HUD clip");
  assert.equal(tagOf(/360/), "int_camera_screen", "360 spoken → 360° camera clip");
  assert.equal(tagOf(/конски сили/), "ext_headlight", "horsepower → closest-up remaining shot");
  assert.ok(
    ["ext_front_34", "ext_side_profile"].includes(tagOf(/Представяме/) as string),
    "generic intro stays on an exterior shot (never an interior cockpit)",
  );
  for (const r of rows) {
    assert.notEqual(evaluateShotRowMatch(r, mc).status, "mismatch", `row "${r.text}" matches its clip`);
  }
  // A deliberately wrong clip is flagged
  const wrong = evaluateShotRowMatch(
    { text: "Вътре има Head-Up дисплей.", clipIds: ["clip_0"], zone: "interior" },
    mc,
  );
  assert.equal(wrong.status, "mismatch");
  // Horsepower on a wide shot is flagged; on the closest shot it is accepted
  assert.equal(
    evaluateShotRowMatch({ text: "286 конски сили.", clipIds: ["clip_1"] }, mc).status,
    "mismatch",
  );
  assert.equal(
    evaluateShotRowMatch({ text: "286 конски сили.", clipIds: ["clip_3"] }, mc).status,
    "match",
  );
  const exported = formatShotPlanAsText(rows, mc);
  assert.ok(/\[Кадър 1 — /.test(exported) && exported.includes("Head-Up"), "plain-text export");
  console.log("   ✔ every spoken feature gets its own clip; mismatches are flagged.");
}

function testAlignTextToClipsAndAmbientSlowMo() {
  console.log("6. Text follows the clips; ambient lighting stays on screen (slow motion) while it is spoken...");
  const ac = [
    makeClip(0, { zone: "exterior", shotTag: "ext_front_34", subjectWidthRatio: 0.7 }),
    makeClip(1, { zone: "exterior", shotTag: "ext_wheel", subjectWidthRatio: 0.95 }),
    makeClip(2, { zone: "interior", shotTag: "int_hud", subjectWidthRatio: 0.9, duration: 3, trimEndSec: 3 }),
    makeClip(3, { zone: "interior", shotTag: "int_ambient", subjectWidthRatio: 0.85, duration: 2.2, trimEndSec: 2.2 }),
    makeClip(4, { zone: "interior", shotTag: "int_front_seats", subjectWidthRatio: 0.6 }),
  ];
  const script =
    "Представяме ви тази кола. Системата с 360 градуса камери улеснява паркирането. " +
    "Красиви джанти. Вътре има Head-Up дисплей. Седалките са кожени.";
  const res = alignScriptTextToClips({
    clips: ac,
    voiceConfig: DEFAULT_VOICE_MIX_CONFIG,
    carSoundConfig: DEFAULT_CAR_SOUND_CONFIG,
    ttsDurationSec: 30,
    outroEnabled: false,
    voiceoverText: script,
  });
  assert.equal(res.removed.length, 1, "the 360° sentence has no clip → removed");
  assert.ok(/360/.test(res.removed[0]));
  assert.ok(res.added.some((t) => /Амбиентн/.test(t)), "ambient clip gets its own sentence");
  assert.ok(!/360/.test(res.voiceoverText), "text no longer mentions what is not shown");
  assert.equal(res.mismatches, 0, "no row says one thing and shows another");
  const ambRow = res.rows.find((r) => /Амбиентн/.test(r.text))!;
  assert.equal(ambRow.clipIds[0], "clip_3", "ambient sentence ↔ ambient clip");

  const tl = buildAllClipsTimeline({
    clips: ac,
    voiceConfig: DEFAULT_VOICE_MIX_CONFIG,
    carSoundConfig: DEFAULT_CAR_SOUND_CONFIG,
    ttsDurationSec: 30,
    outroEnabled: false,
    voiceoverText: res.voiceoverText,
    shotPlan: toEngineShotPlan(res.rows, ac),
  });
  const ambSegs = tl.segments.filter((s) => s.narrationText && /Амбиентн/.test(s.narrationText));
  assert.ok(ambSegs.length >= 1);
  assert.ok(
    ambSegs.every((s) => s.clipId === "clip_3"),
    "while ambient lighting is spoken only the ambient clip is on screen (no padding with other clips)",
  );
  const shown = ambSegs.reduce((a, s) => a + (s.outEnd - s.outStart), 0);
  const source = ambSegs.reduce((a, s) => a + (s.endSec - s.startSec), 0);
  assert.ok(source <= 2.3 * ambSegs.length, "uses the ambient clip footage only");
  assert.ok(shown >= source, "slowed down / extended to cover the sentence");
  assert.ok(ambSegs.every((s) => s.speed >= 0.45 - 1e-6));
  console.log("   ✔ removed", res.removed.length, "· added", res.added.length, "· slow-mo covers speech.");
}

function testCeramicBrakesAndPerDetailShotChanges() {
  console.log("7. Ceramic brakes recognition & per-detail shot switching (no missed Bulgarian stems)...");
  assert.equal(detectVisualFeatureFromText("керамични спирачки").featureKey, "brakes");
  assert.equal(detectVisualFeatureFromText("керамичните спирачки").featureKey, "brakes");
  assert.equal(detectVisualFeatureFromText("карбон-керамични дискове").featureKey, "brakes");
  assert.equal(detectVisualFeatureFromText("керамичните").featureKey, "brakes");
  assert.equal(
    detectVisualFeatureFromText("керамично покритие на боята").featureKey,
    null,
    "paint ceramic coating must NOT be mistaken for brakes",
  );
  assert.equal(
    detectVisualFeatureFromText("Вътре в салона разполагате с Burmester озвучаване").featureKey,
    "door_audio_memory",
    "generic 'в салона' must NOT steal Burmester audio from int_audio",
  );

  const detailClips = [
    makeClip(0, { zone: "exterior", shotTag: "ext_front_34" }),
    makeClip(1, { zone: "exterior", shotTag: "ext_headlight" }),
    makeClip(2, { zone: "exterior", shotTag: "ext_wheel" }),
    makeClip(3, { zone: "exterior", shotTag: "ext_brakes", exactBadgeBg: "ЕКСТЕРИОР • КЕРАМИЧНИ СПИРАЧКИ" }),
    makeClip(4, { zone: "interior", shotTag: "int_hud" }),
    makeClip(5, { zone: "interior", shotTag: "int_front_seats" }),
  ];
  const script =
    "Представяме ви този уникален Porsche 911. Отвън впечатлява с матрични LED фарове, " +
    "21-цолови джанти и керамични спирачки. Вътре има Head-Up дисплей и кожени седалки.";

  const rows = buildAutoShotPlan({
    clips: detailClips,
    voiceConfig: DEFAULT_VOICE_MIX_CONFIG,
    carSoundConfig: DEFAULT_CAR_SOUND_CONFIG,
    ttsDurationSec: 20,
    outroEnabled: false,
    voiceoverText: script,
  });

  const tagFor = (re: RegExp) => {
    const row = rows.find((r) => re.test(r.text));
    assert.ok(row, `expected separate shot row matching ${re}`);
    return detailClips.find((c) => c.clipId === row!.clipIds[0])?.shotTag;
  };
  assert.equal(tagFor(/фарове/), "ext_headlight", "headlights spoken → headlight clip");
  assert.equal(tagFor(/джанти/), "ext_wheel", "wheels spoken → wheel clip");
  assert.equal(tagFor(/керамични спирачки/), "ext_brakes", "ceramic brakes spoken → ceramic brakes clip");
  assert.equal(tagFor(/Head-Up/), "int_hud", "HUD spoken → HUD clip");
  assert.equal(tagFor(/седалки/), "int_front_seats", "seats spoken → seats clip");
  for (const r of rows) {
    assert.notEqual(
      evaluateShotRowMatch(r, detailClips).status,
      "mismatch",
      `row "${r.text}" must match its clip`,
    );
  }
  console.log("   ✔ ceramic brakes & every spoken detail trigger their own matching shot.");
}

function testClipDuplicationForEveryDetail() {
  console.log("8. Automatic clip duplication (repeated details + wheel↔ceramic brakes reuse + row helpers)...");
  // Case A: Ceramic brakes & headlights spoken TWICE with only 1 clip each → MUST duplicate those clips!
  const dupClips = [
    makeClip(0, { zone: "exterior", shotTag: "ext_front_34", duration: 5.5, trimEndSec: 5.5 }),
    makeClip(1, { zone: "exterior", shotTag: "ext_headlight", duration: 5.5, trimEndSec: 5.5 }),
    makeClip(2, { zone: "exterior", shotTag: "ext_brakes", duration: 5.5, trimEndSec: 5.5 }),
    makeClip(3, { zone: "interior", shotTag: "int_front_seats", duration: 5.0, trimEndSec: 5.0 }),
  ];
  const repeatedScript =
    "Представяме ви този спортен автомобил. Отвън има матрични фарове и керамични спирачки. " +
    "Вътре са кожени седалки. Отново виждаме керамичните спирачки и матричните фарове.";

  const tl = buildAllClipsTimeline({
    clips: dupClips,
    voiceConfig: DEFAULT_VOICE_MIX_CONFIG,
    carSoundConfig: DEFAULT_CAR_SOUND_CONFIG,
    ttsDurationSec: 22,
    outroEnabled: false,
    voiceoverText: repeatedScript,
  });

  const brakeSegs = tl.segments.filter((s) => s.narrationText && /керамич/i.test(s.narrationText));
  const headlightSegs = tl.segments.filter((s) => s.narrationText && /фаров/i.test(s.narrationText));
  assert.ok(brakeSegs.length >= 2, `expected >=2 duplicated brake segments, got ${brakeSegs.length}`);
  assert.ok(
    brakeSegs.every((s) => s.clipId === "clip_2"),
    "EVERY ceramic brakes mention must show the ceramic brakes clip (duplicated when needed)",
  );
  assert.notEqual(
    brakeSegs[0].startSec,
    brakeSegs[1].startSec,
    "duplicated 5.5s brake clip should pick a fresh subwindow on its second appearance",
  );
  assert.ok(headlightSegs.length >= 2, `expected >=2 duplicated headlight segments, got ${headlightSegs.length}`);
  assert.ok(
    headlightSegs.every((s) => s.clipId === "clip_1"),
    "EVERY headlight mention must show the headlight clip (duplicated when needed)",
  );

  // Case B: Only ext_wheel exists (no separate ext_brakes clip) and script says "21-цолови джанти с керамични спирачки"
  const wheelOnlyClips = [
    makeClip(0, { zone: "exterior", shotTag: "ext_front_34", duration: 5.0, trimEndSec: 5.0 }),
    makeClip(1, { zone: "exterior", shotTag: "ext_wheel", duration: 5.0, trimEndSec: 5.0 }),
    makeClip(2, { zone: "exterior", shotTag: "ext_rear", duration: 5.0, trimEndSec: 5.0 }),
  ];
  const wheelBrakeRows = buildAutoShotPlan({
    clips: wheelOnlyClips,
    voiceConfig: DEFAULT_VOICE_MIX_CONFIG,
    carSoundConfig: DEFAULT_CAR_SOUND_CONFIG,
    ttsDurationSec: 12,
    outroEnabled: false,
    voiceoverText: "Представяме ви колата. Отвън има 21-цолови джанти с керамични спирачки.",
  });
  const wheelRow = wheelBrakeRows.find((r) => /джанти/i.test(r.text));
  const brakeRow = wheelBrakeRows.find((r) => /керамични спирачки/i.test(r.text));
  assert.ok(wheelRow && brakeRow, "phrase with 'с' must split wheels and ceramic brakes into two rows");
  assert.notEqual(wheelRow!.id, brakeRow!.id, "wheels and ceramic brakes must be distinct shot rows");
  assert.equal(wheelRow!.clipIds[0], "clip_1", "wheels row uses wheel clip");
  assert.equal(
    brakeRow!.clipIds[0],
    "clip_1",
    "ceramic brakes row duplicates wheel clip instead of showing unrelated rear/front clip",
  );
  assert.equal(evaluateShotRowMatch(brakeRow!, wheelOnlyClips).status, "match");

  // Case C: Manual row duplication & removal helpers in ShotPlanEditor
  const duplicatedRows = duplicateShotPlanRow(wheelBrakeRows, 0);
  assert.equal(duplicatedRows.length, wheelBrakeRows.length + 1);
  assert.notEqual(duplicatedRows[0].id, duplicatedRows[1].id);
  assert.deepEqual(duplicatedRows[0].clipIds, duplicatedRows[1].clipIds);
  const removedRows = removeShotPlanRow(duplicatedRows, 1);
  assert.equal(removedRows.length, wheelBrakeRows.length);
  console.log("   ✔ clips duplicate cleanly with fresh slices; 'с' splits details; row helpers verified.");
}

function testPhotoStudioPerDetailAndDuplication() {
  console.log("9. Photo Studio timeline splits details & duplicates matching photos instead of showing wrong shot...");
  const mkPhoto = (
    id: string,
    index: number,
    shotTag: ClassifiedPhoto["shotTag"],
    exactBadgeBg?: string,
  ): ClassifiedPhoto => ({
    id,
    index,
    url: `https://example.com/${id}.jpg`,
    zone: shotTag?.startsWith("int_") ? "interior" : "exterior",
    zoneConfidence: 0.95,
    zoneReason: "test",
    shotTag,
    exactBadgeBg,
    environment: "outdoor_daylight",
    outdoorScore: 0.9,
    environmentReason: "test",
  });

  const seg: ScriptSegment = {
    id: "seg_ext",
    order: 0,
    label: "Екстериор",
    zone: "exterior",
    text: "Отвън впечатлява с 21-цолови джанти и керамични спирачки.",
    assignedPhotoIds: [],
    startSec: 0,
    endSec: 4.0,
  };
  const words: WordTiming[] = [
    { word: "Отвън", start: 0.0, end: 0.4, segmentId: "seg_ext", zone: "exterior" },
    { word: "впечатлява", start: 0.4, end: 0.95, segmentId: "seg_ext", zone: "exterior" },
    { word: "с", start: 0.95, end: 1.05, segmentId: "seg_ext", zone: "exterior" },
    { word: "21-цолови", start: 1.05, end: 1.75, segmentId: "seg_ext", zone: "exterior" },
    { word: "джанти", start: 1.75, end: 2.3, segmentId: "seg_ext", zone: "exterior" },
    { word: "и", start: 2.35, end: 2.45, segmentId: "seg_ext", zone: "exterior" },
    { word: "керамични", start: 2.45, end: 3.15, segmentId: "seg_ext", zone: "exterior" },
    { word: "спирачки.", start: 3.15, end: 3.95, segmentId: "seg_ext", zone: "exterior" },
  ];

  // With both ext_wheel and ext_brakes photos → switches straight from wheel to ceramic brakes
  const photosBoth = [
    mkPhoto("p_front", 0, "ext_front_34"),
    mkPhoto("p_wheel", 1, "ext_wheel"),
    mkPhoto("p_brakes", 2, "ext_brakes", "ЕКСТЕРИОР • КЕРАМИЧНИ СПИРАЧКИ"),
    mkPhoto("p_rear", 3, "ext_rear"),
  ];
  const slotsBoth = buildClauseSyncedShotTimeline({ photos: photosBoth }, [seg], words);
  assert.ok(slotsBoth.length >= 2, `expected >=2 detail slots, got ${slotsBoth.length}`);
  assert.equal(slotsBoth[0].photoId, "p_wheel", "first detail shows wheel photo");
  assert.equal(slotsBoth[1].photoId, "p_brakes", "second detail switches to ceramic brakes photo");

  // With ONLY ext_wheel (no separate ext_brakes photo) → DUPLICATES p_wheel rather than showing p_rear!
  const photosWheelOnly = [
    mkPhoto("p_front", 0, "ext_front_34"),
    mkPhoto("p_wheel", 1, "ext_wheel"),
    mkPhoto("p_rear", 2, "ext_rear"),
  ];
  const slotsDup = buildClauseSyncedShotTimeline({ photos: photosWheelOnly }, [seg], words);
  assert.ok(slotsDup.length >= 2);
  assert.equal(slotsDup[0].photoId, "p_wheel");
  assert.equal(
    slotsDup[1].photoId,
    "p_wheel",
    "ceramic brakes must duplicate the wheel photo instead of falling back to rear/front",
  );

  // With an exactBadgeBg-labeled ext_detail photo ("Керамични спирачки") → matches that exact photo!
  const photosExactBadge = [
    mkPhoto("p_front", 0, "ext_front_34"),
    mkPhoto("p_wheel", 1, "ext_wheel"),
    mkPhoto("p_detail_ceramic", 2, "ext_detail", "ЕКСТЕРИОР • КЕРАМИЧНИ СПИРАЧКИ"),
  ];
  const slotsBadge = buildClauseSyncedShotTimeline({ photos: photosExactBadge }, [seg], words);
  assert.equal(
    slotsBadge[1].photoId,
    "p_detail_ceramic",
    "exactBadgeBg 'Керамични спирачки' must lock directly onto ceramic brakes clause",
  );
  console.log("   ✔ Photo Studio splits details, matches exactBadgeBg, and duplicates when needed.");
}

function testManualClipAndPerRowTrimLocks() {
  console.log("10. Manual per-clip trim lock & per-shot-row trim windows on duplicated clip...");

  // Case A: User manually trimmed a 10s clip to [2.3s .. 4.9s] — even with long voiceover and
  // keyframes at 0.5s & 8.5s, the engine MUST NEVER bleed outside [2.3s .. 4.9s]!
  const manualClip = makeClip(0, {
    duration: 10.0,
    trimStartSec: 2.3,
    trimEndSec: 4.9,
    autoTrimApplied: false,
    manualTrimLocked: true,
    zone: "exterior",
    shotTag: "ext_headlight",
    keyframeVisions: [
      { tSec: 0.5, zone: "exterior", shotTag: "ext_front_hero", exactBadgeBg: "ПРЕДНА ЧАСТ", confidence: 0.9 },
      { tSec: 3.5, zone: "exterior", shotTag: "ext_headlight", exactBadgeBg: "ФАРОВЕ", confidence: 0.95 },
      { tSec: 8.5, zone: "exterior", shotTag: "ext_wheel", exactBadgeBg: "ДЖАНТИ", confidence: 0.92 },
    ],
  });
  const tlManual = buildAllClipsTimeline({
    clips: [manualClip],
    voiceConfig: DEFAULT_VOICE_MIX_CONFIG,
    carSoundConfig: DEFAULT_CAR_SOUND_CONFIG,
    ttsDurationSec: 12,
    outroEnabled: false,
    voiceoverText: "Уникални матрични фарове и невероятен спортен силует, който грабва погледа.",
  });
  assert.ok(tlManual.segments.length >= 1);
  for (const seg of tlManual.segments) {
    assert.ok(
      seg.startSec >= 2.29 && seg.endSec <= 4.91,
      `Manual clip trim [2.3..4.9] must stay locked even under TTS extension; got [${seg.startSec}..${seg.endSec}]`,
    );
  }

  // Case B: User explicitly clicked "Цял клип" (0.0 .. 8.5s, manualTrimLocked: true) — engine must keep [0 .. 8.5]
  const fullLockedClip = makeClip(0, {
    duration: 8.5,
    trimStartSec: 0,
    trimEndSec: 8.5,
    autoTrimApplied: false,
    manualTrimLocked: true,
    zone: "exterior",
    shotTag: "ext_front_34",
  });
  const tlFull = buildAllClipsTimeline({
    clips: [fullLockedClip],
    voiceConfig: { ...DEFAULT_VOICE_MIX_CONFIG, aiVoiceChoice: "none" },
    carSoundConfig: DEFAULT_CAR_SOUND_CONFIG,
    ttsDurationSec: 0,
    outroEnabled: false,
  });
  assert.equal(tlFull.segments[0].startSec, 0, "Full-clip manual lock starts at 0.0s");
  assert.equal(tlFull.segments[0].endSec, 8.5, "Full-clip manual lock ends at 8.5s");

  // Case C: One 12s walkaround clip duplicated into TWO shot-plan rows with DIFFERENT exact [От, До] ranges!
  const walkClip = makeClip(0, {
    duration: 12.0,
    trimStartSec: 0,
    trimEndSec: 12.0,
    zone: "exterior",
    shotTag: "ext_front_34",
  });
  const otherClip = makeClip(1, {
    duration: 6.0,
    trimStartSec: 0,
    trimEndSec: 6.0,
    zone: "interior",
    shotTag: "int_cockpit",
  });
  let rows: ShotPlanRow[] = [
    {
      id: "r1",
      clipIds: ["clip_0"],
      text: "Вижте предните фарове отблизо.",
      autoText: "Вижте предните фарове отблизо.",
      zone: "exterior",
    },
    {
      id: "r2",
      clipIds: ["clip_0"],
      text: "А сега вижте джантите и профила.",
      autoText: "А сега вижте джантите и профила.",
      zone: "exterior",
    },
  ];
  rows = setShotPlanRowTrim(rows, 0, 1.1, 3.4);
  rows = setShotPlanRowTrim(rows, 1, 6.2, 8.7);
  const enginePlan = toEngineShotPlan(rows, [walkClip, otherClip]);
  assert.equal(enginePlan[0].trimStartSec, 1.1);
  assert.equal(enginePlan[0].trimEndSec, 3.4);
  assert.equal(enginePlan[1].trimStartSec, 6.2);
  assert.equal(enginePlan[1].trimEndSec, 8.7);

  const tlRows = buildAllClipsTimeline({
    clips: [walkClip, otherClip],
    voiceConfig: DEFAULT_VOICE_MIX_CONFIG,
    carSoundConfig: DEFAULT_CAR_SOUND_CONFIG,
    ttsDurationSec: 12,
    outroEnabled: false,
    voiceoverText: joinShotPlanText(rows),
    shotPlan: enginePlan,
  });
  const segRow1 = tlRows.segments.find((s) => s.narrationText && /фарове/.test(s.narrationText));
  const segRow2 = tlRows.segments.find((s) => s.narrationText && /джантите/.test(s.narrationText));
  assert.ok(segRow1 && segRow2, "both shot plan rows exist in timeline");
  assert.equal(segRow1!.startSec, 1.1, "Row 1 starts at exact 1.1s");
  assert.equal(segRow1!.endSec, 3.4, "Row 1 ends at exact 3.4s");
  assert.equal(segRow2!.startSec, 6.2, "Row 2 (same clip!) starts at exact 6.2s");
  assert.equal(segRow2!.endSec, 8.7, "Row 2 (same clip!) ends at exact 8.7s");

  // Switching clip on row 0 clears stale trim; clearShotPlanRowTrim clears row 1 trim
  const swapped = assignClipToShotRow(rows, 0, "clip_1");
  assert.equal(swapped[0].trimStartSec, undefined, "Swapping clip clears old row trimStartSec");
  assert.equal(swapped[0].trimEndSec, undefined, "Swapping clip clears old row trimEndSec");
  const cleared = clearShotPlanRowTrim(swapped, 1);
  assert.equal(cleared[1].trimStartSec, undefined, "clearShotPlanRowTrim clears row trimStartSec");
  assert.equal(cleared[1].trimEndSec, undefined, "clearShotPlanRowTrim clears row trimEndSec");
  console.log("   ✔ Manual per-clip and per-shot-row [От–До] locks strictly honored across all timeline passes.");
}

function testNoDuplicateSentencesAndProperNarrativeOrder() {
  console.log("11. Zero duplicate texts across multiple rear clips + proper Exterior → Interior → Closing order + idempotency...");
  const multiRearClips = [
    makeClip(0, { zone: "exterior", shotTag: "ext_front_34" }),
    makeClip(1, { zone: "exterior", shotTag: "ext_front_hero" }),
    makeClip(2, { zone: "exterior", shotTag: "ext_rear" }),
    makeClip(3, { zone: "exterior", shotTag: "ext_rear" }),
    makeClip(4, { zone: "exterior", shotTag: "ext_wheel" }),
    makeClip(5, { zone: "exterior", shotTag: "ext_rear_34" }),
    makeClip(6, { zone: "exterior", shotTag: "ext_rear" }),
    makeClip(7, { zone: "interior", shotTag: "int_cockpit" }),
    makeClip(8, { zone: "interior", shotTag: "int_front_seats" }),
    makeClip(9, { zone: "interior", shotTag: "int_ambient" }),
  ];

  const fullScript =
    "Спрете да скролвате за секунда — вижте какво току-що паркира пред ИС АУТО Варна: Audi RS6 в черен металик! " +
    "Отвън впечатлява с панорамен покрив и 22-цолови алуминиеви джанти.\n\n" +
    "Влизаме вътре в интериора, където комфортът е на първо място — разполагате с Head-Up дисплей, кожен салон, мултифункционален волан и 360-градусови камери.\n\n" +
    "Под капака и на пътя получавате бензинов двигател, 600 конски сили, 2022 година. " +
    "Цена: 115 000 евро. Очакваме ви в Автокъща ИС АУТО Варна, Бизнес Парк, сграда Б 6!";

  const res = alignScriptTextToClips({
    clips: multiRearClips,
    voiceConfig: DEFAULT_VOICE_MIX_CONFIG,
    carSoundConfig: DEFAULT_CAR_SOUND_CONFIG,
    ttsDurationSec: 28,
    outroEnabled: false,
    voiceoverText: fullScript,
  });

  // 1) Zero duplicate rows and AT MOST ONE "Отзад..." sentence despite 4 rear clips!
  assert.equal(findDuplicateShotPlanRowIndices(res.rows).length, 0, "no duplicate rows allowed");
  const rearRows = res.rows.filter((r) => /отзад/i.test(r.text));
  assert.equal(rearRows.length, 1, `expected exactly 1 rear sentence across 4 rear clips, got ${rearRows.length}`);

  // 2) Unsupported features cleanly pruned without losing the rest of the sentence!
  assert.ok(!/панорам/i.test(res.voiceoverText), "unsupported panoramic roof pruned from exterior list");
  assert.ok(/джанти/i.test(res.voiceoverText), "supported wheels kept in exterior list");
  assert.ok(!/head-up|360/i.test(res.voiceoverText), "unsupported HUD & 360° pruned from interior list");
  assert.ok(/кожен салон/i.test(res.voiceoverText), "supported leather seats kept in interior list");
  assert.ok(/волан/i.test(res.voiceoverText), "supported steering wheel kept in interior list");
  assert.ok(/амбиентн/i.test(res.voiceoverText), "uncovered ambient clip gets its sentence");

  // 3) Proper narrative order: Opening Hook → Exterior (Wheels, Rear) → Interior (Seats/Steering, Ambient) → Specs → Price → CTA (LAST!)
  const idxHook = res.voiceoverText.search(/Спрете да скролвате/i);
  const idxWheels = res.voiceoverText.search(/джанти/i);
  const idxRear = res.voiceoverText.search(/Отзад/i);
  const idxInterior = res.voiceoverText.search(/Влизаме вътре/i);
  const idxAmbient = res.voiceoverText.search(/Амбиентното/i);
  const idxSpecs = res.voiceoverText.search(/Под капака/i);
  const idxPrice = res.voiceoverText.search(/Цена:/i);
  const idxCta = res.voiceoverText.search(/Очакваме ви/i);
  assert.ok(
    idxHook >= 0 &&
      idxHook < idxWheels &&
      idxWheels < idxRear &&
      idxRear < idxInterior &&
      idxInterior < idxAmbient &&
      idxAmbient < idxSpecs &&
      idxSpecs < idxPrice &&
      idxPrice < idxCta,
    `Expected Opening < Wheels < Rear < Interior < Ambient < Specs < Price < CTA, got:\n${res.voiceoverText}`,
  );
  assert.equal(res.voiceoverText.split("\n\n").length, 3, "preserves 3-scene paragraph separation");
  assert.equal(res.mismatches, 0, "zero mismatches after alignment");

  // 4) Idempotency: clicking Align a second time changes NOTHING and adds 0 duplicates!
  const res2 = alignScriptTextToClips({
    clips: multiRearClips,
    voiceConfig: DEFAULT_VOICE_MIX_CONFIG,
    carSoundConfig: DEFAULT_CAR_SOUND_CONFIG,
    ttsDurationSec: 28,
    outroEnabled: false,
    voiceoverText: res.voiceoverText,
  });
  assert.equal(res2.added.length, 0, "second align adds nothing");
  assert.equal(res2.removed.length, 0, "second align removes nothing");
  assert.equal(res2.deduplicated.length, 0, "second align finds zero duplicates");
  assert.equal(res2.reordered, false, "second align does not reorder");
  assert.equal(res2.voiceoverText, res.voiceoverText, "alignScriptTextToClips must be idempotent");
  console.log("   ✔ 4 rear clips → 1 rear sentence, clean clause pruning, exact Exterior → Interior → CTA order, idempotent.");
}

function testHealPreviouslyDuplicatedAndScrambledScript() {
  console.log("12. Healing a previously duplicated & scrambled script (exact screenshot scenario)...");
  const clipsScenario = [
    makeClip(0, { zone: "exterior", shotTag: "ext_front_34" }),
    makeClip(1, { zone: "exterior", shotTag: "ext_rear" }),
    makeClip(2, { zone: "exterior", shotTag: "ext_rear" }),
    makeClip(3, { zone: "exterior", shotTag: "ext_rear_34" }),
    makeClip(4, { zone: "exterior", shotTag: "ext_rear" }),
    makeClip(5, { zone: "interior", shotTag: "int_cockpit" }),
  ];

  // Simulates an already-broken saved script where CTA came before 4 duplicated rear sentences + interior after rear
  const brokenScript =
    "Погледнете отблизо този Audi RS6! " +
    "Очакваме ви в Автокъща ИС АУТО Варна, Бизнес Парк, сграда Б 6! " +
    "Отзад колата изглежда също толкова внушително. " +
    "Отзад линиите са завършени и добре балансирани. " +
    "Отзад линиите са завършени и добре балансирани. " +
    "Отзад колата изглежда също толкова внушително. " +
    "Вътре ви посреща удобен волан и модерно табло.";

  const healed = alignScriptTextToClips({
    clips: clipsScenario,
    voiceConfig: DEFAULT_VOICE_MIX_CONFIG,
    carSoundConfig: DEFAULT_CAR_SOUND_CONFIG,
    ttsDurationSec: 20,
    outroEnabled: false,
    voiceoverText: brokenScript,
  });

  assert.equal(healed.deduplicated.length, 3, "all 3 duplicate/redundant rear sentences cleaned up");
  assert.equal(healed.reordered, true, "scrambled script is flagged as reordered");
  assert.equal(findDuplicateShotPlanRowIndices(healed.rows).length, 0, "zero duplicate rows remain");
  const idxHook = healed.voiceoverText.search(/Погледнете/i);
  const idxRear = healed.voiceoverText.search(/Отзад/i);
  const idxInt = healed.voiceoverText.search(/волан/i);
  const idxCta = healed.voiceoverText.search(/Очакваме ви/i);
  assert.ok(
    idxHook < idxRear && idxRear < idxInt && idxInt < idxCta,
    `Expected Hook < Rear < Interior < CTA after healing, got:\n${healed.voiceoverText}`,
  );
  assert.equal(healed.mismatches, 0);
  console.log("   ✔ previously duplicated & scrambled script healed cleanly.");
}

function testEveryShotTemplateMatchesItsOwnTagAndMidSentenceJoin() {
  console.log("13. Every SHOT_TEMPLATE_SENTENCES_BG entry matches its own tag & joinShotPlanText preserves split clauses...");
  for (const [tag, sentence] of Object.entries(SHOT_TEMPLATE_SENTENCES_BG) as Array<[PhotoShotTag, string]>) {
    const zone = tag.startsWith("int_") ? "interior" : "exterior";
    const c = makeClip(0, { zone, shotTag: tag });
    const match = evaluateShotRowMatch({ text: sentence, clipIds: [c.clipId], zone }, [c]);
    assert.notEqual(
      match.status,
      "mismatch",
      `Template for ${tag} ("${sentence}") must NOT mismatch its own clip!`,
    );
    const detected = detectVisualFeatureFromText(sentence, "exterior");
    assert.equal(
      detected.zone,
      zone,
      `Template for ${tag} ("${sentence}") must detect zone=${zone}, got ${detected.zone}`,
    );
  }

  // Mid-sentence split rows must NOT receive an artificial period before lowercase connector
  const splitRows: ShotPlanRow[] = [
    { id: "a", clipIds: ["clip_0"], text: "Отвън има 21-цолови джанти", autoText: "", zone: "exterior" },
    { id: "b", clipIds: ["clip_1"], text: "с керамични спирачки.", autoText: "", zone: "exterior" },
    { id: "c", clipIds: ["clip_2"], text: "Вътре има кожен салон", autoText: "", zone: "interior" },
  ];
  const joined = joinShotPlanText(splitRows);
  assert.equal(
    joined,
    "Отвън има 21-цолови джанти с керамични спирачки.\n\nВътре има кожен салон.",
  );
  console.log("   ✔ all 31 shot templates match their own tag/zone; split-clause join verified.");
}

function testButterSmoothSlowMoAndFastMoTimelineLocks() {
  console.log("14. Per-shot Slow-Mo (0.5x) & Fast-Mo (2.0x) speed locks survive all timeline passes...");

  const clipA = makeClip(0, { duration: 8.0, zone: "exterior", shotTag: "ext_front_34" });
  const clipB = makeClip(1, { duration: 8.0, zone: "interior", shotTag: "int_cockpit" });
  const clipC = makeClip(2, { duration: 6.0, zone: "exterior", shotTag: "ext_wheel", customSpeed: 0.4 });

  let rows: ShotPlanRow[] = [
    {
      id: "s1",
      clipIds: ["clip_0"],
      text: "Погледнете агресивната предна част на този автомобил.",
      autoText: "Погледнете агресивната предна част на този автомобил.",
      zone: "exterior",
    },
    {
      id: "s2",
      clipIds: ["clip_1"],
      text: "Влизаме в луксозния кожен салон с дигитално табло.",
      autoText: "Влизаме в луксозния кожен салон с дигитално табло.",
      zone: "interior",
    },
    {
      id: "s3",
      clipIds: ["clip_2"],
      text: "Джантите подчертават спортния характер.",
      autoText: "Джантите подчертават спортния характер.",
      zone: "exterior",
    },
  ];

  // Clamp out-of-range inputs cleanly to [0.25 .. 3.0]
  rows = setShotPlanRowSpeed(rows, 0, 0.05);
  assert.equal(rows[0].speed, 0.25, "speed below 0.25 clamps to 0.25");
  rows = setShotPlanRowSpeed(rows, 0, 0.5);
  rows = setShotPlanRowSpeed(rows, 1, 9.9);
  assert.equal(rows[1].speed, 3.0, "speed above 3.0 clamps to 3.0");
  rows = setShotPlanRowSpeed(rows, 1, 2.0);
  rows = setShotPlanRowTrim(rows, 0, 1.0, 2.5); // 1.5s src @ 0.5x -> 3.0s out
  rows = setShotPlanRowTrim(rows, 1, 0.5, 4.5); // 4.0s src @ 2.0x -> 2.0s out

  assert.equal(formatSpeedLabelBg(0.5), "0.5× Slow-Mo");
  assert.equal(formatSpeedLabelBg(2.0), "2.0× Fast-Mo");
  assert.equal(formatSpeedLabelBg(undefined), "Авто");

  const enginePlan = toEngineShotPlan(rows, [clipA, clipB, clipC]);
  assert.equal(enginePlan[0].speed, 0.5);
  assert.equal(enginePlan[1].speed, 2.0);
  assert.equal(enginePlan[2].speed, undefined);

  const tl = buildAllClipsTimeline({
    clips: [clipA, clipB, clipC],
    voiceConfig: DEFAULT_VOICE_MIX_CONFIG,
    carSoundConfig: DEFAULT_CAR_SOUND_CONFIG,
    ttsDurationSec: 15, // intentionally longer so Pass 2 slow-mo deficit runs and MUST NOT overwrite manualSpeedLocked
    outroEnabled: false,
    speedRampsEnabled: true,
    voiceoverText: joinShotPlanText(rows),
    shotPlan: enginePlan,
  });

  const seg0 = tl.segments.find((s) => s.clipId === "clip_0");
  const seg1 = tl.segments.find((s) => s.clipId === "clip_1");
  const seg2 = tl.segments.find((s) => s.clipId === "clip_2");
  assert.ok(seg0 && seg1 && seg2, "all 3 clips must be present");

  assert.equal(seg0!.speed, 0.5, "Row 0 manual 0.5x Slow-Mo must stay locked at 0.5x");
  assert.equal(seg0!.manualSpeedLocked, true);
  assert.equal(seg0!.speedRamp, "none", "Manual slow-mo stays constant butter-smooth speed (no uneven speedRamp)");
  assert.ok(
    Math.abs(seg0!.outEnd - seg0!.outStart - 3.0) < 0.05,
    `1.5s trim at 0.5x must last 3.0s on timeline, got ${(seg0!.outEnd - seg0!.outStart).toFixed(2)}s`,
  );

  assert.equal(seg1!.speed, 2.0, "Row 1 manual 2.0x Fast-Mo must stay locked at 2.0x (never slowed by Pass 2)");
  assert.equal(seg1!.manualSpeedLocked, true);
  assert.equal(seg1!.speedRamp, "none");
  assert.ok(
    Math.abs(seg1!.outEnd - seg1!.outStart - 2.0) < 0.05,
    `4.0s trim at 2.0x must last 2.0s on timeline, got ${(seg1!.outEnd - seg1!.outStart).toFixed(2)}s`,
  );

  assert.equal(seg2!.speed, 0.4, "Clip-level customSpeed (0.4x) applies when row has no speed override");
  assert.equal(seg2!.manualSpeedLocked, true);

  const cleared = clearShotPlanRowSpeed(rows, 0);
  assert.equal(cleared[0].speed, undefined, "clearShotPlanRowSpeed resets row back to Auto");
  console.log("   ✔ Manual Slow-Mo, Fast-Mo, and clip customSpeed stay strictly locked across all passes.");
}

function testPerShotNarrationWindowSlicing() {
  console.log("15. Per-shot voiceover audio window slicing (TTS wordTimings + proportional fallback)...");

  const rows: Array<Pick<ShotPlanRow, "text">> = [
    { text: "Вижте този черен Mercedes." },
    { text: "Отвън има матрични фарове и джанти." },
    { text: "Вътре ви очаква кожен салон." },
  ];

  const wordTimings: WordTiming[] = [
    { word: "Вижте", start: 0.0, end: 0.45, zone: "exterior", segmentId: "s0" },
    { word: "този", start: 0.46, end: 0.8, zone: "exterior", segmentId: "s0" },
    { word: "черен", start: 0.82, end: 1.25, zone: "exterior", segmentId: "s0" },
    { word: "Mercedes.", start: 1.28, end: 1.95, zone: "exterior", segmentId: "s0" },
    { word: "Отвън", start: 2.2, end: 2.65, zone: "exterior", segmentId: "s1" },
    { word: "има", start: 2.68, end: 2.95, zone: "exterior", segmentId: "s1" },
    { word: "матрични", start: 2.98, end: 3.6, zone: "exterior", segmentId: "s1" },
    { word: "фарове", start: 3.62, end: 4.15, zone: "exterior", segmentId: "s1" },
    { word: "и", start: 4.18, end: 4.3, zone: "exterior", segmentId: "s1" },
    { word: "джанти.", start: 4.32, end: 4.95, zone: "exterior", segmentId: "s1" },
    { word: "Вътре", start: 5.2, end: 5.65, zone: "interior", segmentId: "s2" },
    { word: "ви", start: 5.68, end: 5.88, zone: "interior", segmentId: "s2" },
    { word: "очаква", start: 5.9, end: 6.42, zone: "interior", segmentId: "s2" },
    { word: "кожен", start: 6.45, end: 6.9, zone: "interior", segmentId: "s2" },
    { word: "салон.", start: 6.92, end: 7.6, zone: "interior", segmentId: "s2" },
  ];

  const w0 = resolveShotRowNarrationWindow(rows, 0, 7.8, wordTimings);
  const w1 = resolveShotRowNarrationWindow(rows, 1, 7.8, wordTimings);
  const w2 = resolveShotRowNarrationWindow(rows, 2, 7.8, wordTimings);
  assert.ok(w0 && w1 && w2, "all 3 rows resolve narration windows");
  assert.equal(w0!.matchedByTimings, true);
  assert.equal(w1!.matchedByTimings, true);
  assert.equal(w2!.matchedByTimings, true);
  assert.ok(w0!.startSec <= 0.05 && w0!.endSec >= 1.95 && w0!.endSec <= 2.25);
  assert.ok(w1!.startSec >= 2.1 && w1!.startSec <= 2.25 && w1!.endSec >= 4.95 && w1!.endSec <= 5.25);
  assert.ok(w2!.startSec >= 5.1 && w2!.startSec <= 5.25 && w2!.endSec >= 7.6 && w2!.endSec <= 7.8);

  // Proportional fallback when no wordTimings exist
  const fb0 = resolveShotRowNarrationWindow(rows, 0, 9.0);
  const fb1 = resolveShotRowNarrationWindow(rows, 1, 9.0);
  const fb2 = resolveShotRowNarrationWindow(rows, 2, 9.0);
  assert.ok(fb0 && fb1 && fb2);
  assert.equal(fb0!.matchedByTimings, false);
  assert.ok(
    fb0!.startSec === 0 &&
      fb0!.endSec < fb1!.endSec &&
      fb1!.startSec >= fb0!.endSec - 0.02 &&
      fb2!.endSec === 9.0,
    "proportional fallback partitions [0 .. totalAudioDurSec] monotonically",
  );
  console.log("   ✔ Per-shot voiceover window slicer verified for both TTS wordTimings and fallback.");
}

function testButterSmoothServerFfmpegFilters() {
  console.log("16. Butter-Smooth FFmpeg optical-flow Slow-Mo (minterpolate) & shutter-blur Fast-Mo (tmix)...");

  const baseSeg = {
    idx: 0,
    clipIndex: 0,
    clipId: "clip_0",
    startSec: 1.0,
    endSec: 3.0,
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

  // Manual 0.5x Slow-Mo with minterpolate available -> crash-proof optical-flow MCI + OBMC + hexbs
  const slowMci = buildServerSpeedRampTimingFilter(baseSeg, 2.0, 4.0, 60, {
    hasMinterpolate: true,
    hasFramerate: true,
    hasTmix: true,
  });
  assert.equal(slowMci.interpolationMode, "mci_slowmo");
  assert.ok(
    slowMci.postFilter.includes("minterpolate=fps=60:mi_mode=mci:mc_mode=obmc:me_mode=bilat:me=hexbs"),
    `Expected optical-flow minterpolate filter, got: ${slowMci.postFilter}`,
  );
  assert.ok(slowMci.preFilter.includes("setpts=2.00000*(PTS-STARTPTS)"));

  // Manual 0.5x Slow-Mo fallback when minterpolate is unavailable -> full-range framerate blend
  const slowBlend = buildServerSpeedRampTimingFilter(baseSeg, 2.0, 4.0, 60, {
    hasMinterpolate: false,
    hasFramerate: true,
    hasTmix: true,
  });
  assert.equal(slowBlend.interpolationMode, "blend_slowmo");
  assert.ok(
    slowBlend.postFilter.includes("framerate=fps=60:interp_start=0:interp_end=255"),
    `Expected full-range framerate blend fallback, got: ${slowBlend.postFilter}`,
  );

  // Manual 2.5x Fast-Mo -> 5-frame tmix cinema shutter blur BEFORE fps=60 decimation
  const fastSeg = { ...baseSeg, startSec: 0, endSec: 5.0, speed: 2.5, outEnd: 2.0 };
  const fastBlur = buildServerSpeedRampTimingFilter(fastSeg, 5.0, 2.0, 60, {
    hasMinterpolate: true,
    hasFramerate: true,
    hasTmix: true,
  });
  assert.equal(fastBlur.interpolationMode, "blur_fastmo");
  assert.ok(
    fastBlur.postFilter.includes("tmix=frames=5") &&
      fastBlur.postFilter.indexOf("tmix=frames=5") < fastBlur.postFilter.indexOf("fps=60"),
    `Expected 5-frame tmix BEFORE fps=60 decimation, got: ${fastBlur.postFilter}`,
  );
  assert.ok(fastBlur.preFilter.includes("setpts=0.40000*(PTS-STARTPTS)"));

  // Manual 1.6x Fast-Mo -> 3-frame tmix cinema shutter blur BEFORE fps=60 decimation
  const medFast = buildServerSpeedRampTimingFilter(
    { ...baseSeg, startSec: 0, endSec: 3.2, speed: 1.6, outEnd: 2.0 },
    3.2,
    2.0,
    60,
    { hasTmix: true, hasFramerate: true },
  );
  assert.equal(medFast.interpolationMode, "blur_fastmo");
  assert.ok(medFast.postFilter.includes("tmix=frames=3"));
  console.log("   ✔ FFmpeg optical-flow Slow-Mo & pre-decimation shutter-blur Fast-Mo filters verified.");
}

function testSpeechMatchedDefaultTrimWindows() {
  console.log("17. Default red trim window matches exact speech duration (1x, Slow-Mo, Fast-Mo, short clips)...");

  // 1.0x: 3.0s speech on 10.0s clip centered around 5.0s -> [3.5s .. 6.5s] (span = 3.0s)
  const w1x = computeSpeechMatchedTrimWindow({
    clipDurationSec: 10.0,
    speechDurationSec: 3.0,
    speed: 1.0,
    anchorCenterSec: 5.0,
  });
  assert.equal(w1x.clampedToClip, false);
  assert.equal(w1x.targetSpanSec, 3.0);
  assert.equal(w1x.startSec, 3.5);
  assert.equal(w1x.endSec, 6.5);

  // 0.5x Slow-Mo: 3.0s speech only needs 1.5s source footage -> [4.25s .. 5.75s] (1.5s / 0.5 = 3.0s)
  const wSlow = computeSpeechMatchedTrimWindow({
    clipDurationSec: 10.0,
    speechDurationSec: 3.0,
    speed: 0.5,
    anchorCenterSec: 5.0,
  });
  assert.equal(wSlow.clampedToClip, false);
  assert.equal(wSlow.targetSpanSec, 1.5);
  assert.equal(wSlow.startSec, 4.25);
  assert.equal(wSlow.endSec, 5.75);

  // 2.0x Fast-Mo: 3.0s speech needs 6.0s source footage -> [2.0s .. 8.0s] (6.0s / 2.0 = 3.0s)
  const wFast = computeSpeechMatchedTrimWindow({
    clipDurationSec: 10.0,
    speechDurationSec: 3.0,
    speed: 2.0,
    anchorCenterSec: 5.0,
  });
  assert.equal(wFast.clampedToClip, false);
  assert.equal(wFast.targetSpanSec, 6.0);
  assert.equal(wFast.startSec, 2.0);
  assert.equal(wFast.endSec, 8.0);

  // Short clip (2.2s) with 3.5s speech at 1.0x -> clamps cleanly to [0 .. 2.2s]
  const wShort = computeSpeechMatchedTrimWindow({
    clipDurationSec: 2.2,
    speechDurationSec: 3.5,
    speed: 1.0,
  });
  assert.equal(wShort.clampedToClip, true);
  assert.equal(wShort.startSec, 0);
  assert.equal(wShort.endSec, 2.2);

  // buildAutoShotPlan defaults autoTrimStartSec/autoTrimEndSec to exact speech length on long clips!
  const longClip = makeClip(0, { duration: 12.0, zone: "exterior", shotTag: "ext_front_34" });
  const shortLine = "Вижте агресивната предна част."; // 4 words -> ~1.63s speech
  const plan = buildAutoShotPlan({
    clips: [longClip],
    voiceConfig: DEFAULT_VOICE_MIX_CONFIG,
    carSoundConfig: DEFAULT_CAR_SOUND_CONFIG,
    ttsDurationSec: 4,
    outroEnabled: false,
    voiceoverText: shortLine,
  });
  assert.ok(plan.length >= 1);
  const expectedSpeech = estimateRowSpeechDurationSec(plan[0].text);
  const autoSpan = (plan[0].autoTrimEndSec ?? 0) - (plan[0].autoTrimStartSec ?? 0);
  assert.ok(
    Math.abs(autoSpan - expectedSpeech) < 0.05,
    `Expected default autoTrim span (${autoSpan.toFixed(2)}s) to equal exact speech duration (${expectedSpeech.toFixed(2)}s), NOT full 12s clip`,
  );

  // Choosing 0.75x Slow-Mo / 0.5x Slow-Mo / 1.5x Fast-Mo automatically resizes red marker to exact speech seconds while keeping startSec anchored!
  let speedRows: ShotPlanRow[] = [
    {
      id: "sp1",
      clipIds: ["clip_0"],
      text: "Погледнете агресивната предна част на този автомобил.",
      autoText: "Погледнете агресивната предна част на този автомобил.",
      trimStartSec: 2.0,
      trimEndSec: 6.0, // user previously had 4.0s selected for 4.0s speech
    },
  ];
  speedRows = setShotPlanRowSpeedAndResizeTrim(speedRows, 0, 0.75, 10.0, 4.0);
  assert.equal(speedRows[0].speed, 0.75);
  assert.equal(speedRows[0].trimStartSec, 2.0, "start second stays anchored at 2.0s");
  assert.equal(speedRows[0].trimEndSec, 5.0, "0.75x Slow-Mo shrinks 4.0s marker to 3.0s (2.0..5.0s -> 3.0/0.75 = 4.0s speech)");

  speedRows = setShotPlanRowSpeedAndResizeTrim(speedRows, 0, 0.5, 10.0, 4.0);
  assert.equal(speedRows[0].speed, 0.5);
  assert.equal(speedRows[0].trimStartSec, 2.0);
  assert.equal(speedRows[0].trimEndSec, 4.0, "0.5x Slow-Mo shrinks marker to 2.0s (2.0..4.0s -> 2.0/0.5 = 4.0s speech)");

  speedRows = setShotPlanRowSpeedAndResizeTrim(speedRows, 0, 1.5, 10.0, 4.0);
  assert.equal(speedRows[0].speed, 1.5);
  assert.equal(speedRows[0].trimStartSec, 2.0);
  assert.equal(speedRows[0].trimEndSec, 8.0, "1.5x Fast-Mo expands marker to 6.0s (2.0..8.0s -> 6.0/1.5 = 4.0s speech)");

  // If 2.0x Fast-Mo needs 8.0s and start was at 5.0s on 10.0s clip -> shifts start back cleanly to 2.0s..10.0s
  speedRows = setShotPlanRowTrim(speedRows, 0, 5.0, 9.0);
  speedRows = setShotPlanRowSpeedAndResizeTrim(speedRows, 0, 2.0, 10.0, 4.0);
  assert.equal(speedRows[0].trimStartSec, 2.0);
  assert.equal(speedRows[0].trimEndSec, 10.0);

  // Resetting speed to Auto (undefined -> 1.0x) returns marker to exact 4.0s speech length
  speedRows = setShotPlanRowSpeedAndResizeTrim(speedRows, 0, undefined, 10.0, 4.0);
  assert.equal(speedRows[0].speed, undefined);
  assert.equal(speedRows[0].trimStartSec, 2.0);
  assert.equal(speedRows[0].trimEndSec, 6.0);

  console.log("   ✔ Speech-matched default & speed-adaptive red trim windows verified.");
}

function testShotPlanMarkedTrimsSurviveRealTtsWordExpansionAndEngineTags() {
  console.log("18. Regression: marked shotPlan trims/speeds survive TTS number/price expansion & engine-tag auto-overrides...");

  const clips = [
    makeClip(0, {
      duration: 12.0,
      zone: "exterior",
      shotTag: "ext_front_hero",
      audioRole: "car_sound",
      engineEventRole: "rev",
      engineRevSec: 0.4,
      trimStartSec: 0,
      trimEndSec: 12.0,
    }),
    makeClip(1, {
      duration: 10.0,
      zone: "exterior",
      shotTag: "ext_wheel",
      trimStartSec: 0,
      trimEndSec: 10.0,
    }),
    makeClip(2, {
      duration: 11.0,
      zone: "interior",
      shotTag: "int_cockpit",
      trimStartSec: 0,
      trimEndSec: 11.0,
    }),
    makeClip(3, {
      duration: 9.0,
      zone: "exterior",
      shotTag: "ext_rear",
      trimStartSec: 0,
      trimEndSec: 9.0,
    }),
  ];

  // User explicitly marked exact frames and speeds across all 4 rows (including the rev-tagged clip 0!)
  const rows: ShotPlanRow[] = [
    {
      id: "r_eng",
      clipIds: ["clip_0"],
      text: "Чуйте звука на двигателя на този Mercedes!",
      autoText: "Чуйте звука на двигателя на този Mercedes!",
      zone: "exterior",
      trimStartSec: 5.2,
      trimEndSec: 7.8,
    },
    {
      id: "r_wheel",
      clipIds: ["clip_1"],
      text: "Отвън впечатлява с 21-цолови джанти и 360° камери.",
      autoText: "Отвън впечатлява с 21-цолови джанти и 360° камери.",
      zone: "exterior",
      trimStartSec: 3.1,
      trimEndSec: 5.5,
      speed: 0.6,
    },
    {
      id: "r_int",
      clipIds: ["clip_2"],
      text: "Интериорът е с кожен салон и дигитален кокпит.",
      autoText: "Интериорът е с кожен салон и дигитален кокпит.",
      zone: "interior",
      trimStartSec: 6.4,
      trimEndSec: 8.9,
      speed: 1.5,
    },
    {
      id: "r_price",
      clipIds: ["clip_3"],
      text: "Цена: 59 880 € с 20% първоначална вноска в ИС АУТО Варна!",
      autoText: "Цена: 59 880 € с 20% първоначална вноска в ИС АУТО Варна!",
      zone: "exterior",
      trimStartSec: 4.0,
      trimEndSec: 6.6,
    },
  ];
  const fullVo = joinShotPlanText(rows);
  const enginePlan = toEngineShotPlan(rows, clips);

  // Real TTS returns ONLY 2 coarse timedSegments and expanded Bulgarian spoken words for "360°", "59 880 €", "20%"!
  const ttsWords: WordTiming[] = [
    { word: "Чуйте", start: 0.0, end: 0.35, segmentId: "tts_0", zone: "exterior" },
    { word: "звука", start: 0.35, end: 0.7, segmentId: "tts_0", zone: "exterior" },
    { word: "на", start: 0.7, end: 0.85, segmentId: "tts_0", zone: "exterior" },
    { word: "двигателя", start: 0.85, end: 1.45, segmentId: "tts_0", zone: "exterior" },
    { word: "на", start: 1.45, end: 1.6, segmentId: "tts_0", zone: "exterior" },
    { word: "този", start: 1.6, end: 1.9, segmentId: "tts_0", zone: "exterior" },
    { word: "Мерцедес", start: 1.9, end: 2.5, segmentId: "tts_0", zone: "exterior" },
    { word: "Отвън", start: 2.6, end: 3.0, segmentId: "tts_0", zone: "exterior" },
    { word: "впечатлява", start: 3.0, end: 3.6, segmentId: "tts_0", zone: "exterior" },
    { word: "с", start: 3.6, end: 3.7, segmentId: "tts_0", zone: "exterior" },
    { word: "двадесет", start: 3.7, end: 4.1, segmentId: "tts_0", zone: "exterior" },
    { word: "и", start: 4.1, end: 4.2, segmentId: "tts_0", zone: "exterior" },
    { word: "един", start: 4.2, end: 4.5, segmentId: "tts_0", zone: "exterior" },
    { word: "цолови", start: 4.5, end: 4.9, segmentId: "tts_0", zone: "exterior" },
    { word: "джанти", start: 4.9, end: 5.3, segmentId: "tts_0", zone: "exterior" },
    { word: "и", start: 5.3, end: 5.4, segmentId: "tts_0", zone: "exterior" },
    { word: "триста", start: 5.4, end: 5.75, segmentId: "tts_0", zone: "exterior" },
    { word: "и", start: 5.75, end: 5.85, segmentId: "tts_0", zone: "exterior" },
    { word: "шестдесет", start: 5.85, end: 6.3, segmentId: "tts_0", zone: "exterior" },
    { word: "градусови", start: 6.3, end: 6.8, segmentId: "tts_0", zone: "exterior" },
    { word: "камери", start: 6.8, end: 7.2, segmentId: "tts_0", zone: "exterior" },
    { word: "Интериорът", start: 7.4, end: 8.1, segmentId: "tts_1", zone: "interior" },
    { word: "е", start: 8.1, end: 8.2, segmentId: "tts_1", zone: "interior" },
    { word: "с", start: 8.2, end: 8.3, segmentId: "tts_1", zone: "interior" },
    { word: "кожен", start: 8.3, end: 8.7, segmentId: "tts_1", zone: "interior" },
    { word: "салон", start: 8.7, end: 9.1, segmentId: "tts_1", zone: "interior" },
    { word: "и", start: 9.1, end: 9.2, segmentId: "tts_1", zone: "interior" },
    { word: "дигитален", start: 9.2, end: 9.75, segmentId: "tts_1", zone: "interior" },
    { word: "кокпит", start: 9.75, end: 10.2, segmentId: "tts_1", zone: "interior" },
    { word: "Цена", start: 10.4, end: 10.8, segmentId: "tts_1", zone: "exterior" },
    { word: "петдесет", start: 10.8, end: 11.2, segmentId: "tts_1", zone: "exterior" },
    { word: "и", start: 11.2, end: 11.3, segmentId: "tts_1", zone: "exterior" },
    { word: "девет", start: 11.3, end: 11.6, segmentId: "tts_1", zone: "exterior" },
    { word: "хиляди", start: 11.6, end: 12.0, segmentId: "tts_1", zone: "exterior" },
    { word: "осемстотин", start: 12.0, end: 12.5, segmentId: "tts_1", zone: "exterior" },
    { word: "и", start: 12.5, end: 12.6, segmentId: "tts_1", zone: "exterior" },
    { word: "осемдесет", start: 12.6, end: 13.1, segmentId: "tts_1", zone: "exterior" },
    { word: "евро", start: 13.1, end: 13.45, segmentId: "tts_1", zone: "exterior" },
    { word: "с", start: 13.45, end: 13.55, segmentId: "tts_1", zone: "exterior" },
    { word: "двадесет", start: 13.55, end: 13.95, segmentId: "tts_1", zone: "exterior" },
    { word: "процента", start: 13.95, end: 14.4, segmentId: "tts_1", zone: "exterior" },
    { word: "първоначална", start: 14.4, end: 15.0, segmentId: "tts_1", zone: "exterior" },
    { word: "вноска", start: 15.0, end: 15.4, segmentId: "tts_1", zone: "exterior" },
    { word: "в", start: 15.4, end: 15.5, segmentId: "tts_1", zone: "exterior" },
    { word: "ИС", start: 15.5, end: 15.7, segmentId: "tts_1", zone: "exterior" },
    { word: "АУТО", start: 15.7, end: 16.0, segmentId: "tts_1", zone: "exterior" },
    { word: "Варна", start: 16.0, end: 16.5, segmentId: "tts_1", zone: "exterior" },
  ];

  const tl = buildAllClipsTimeline({
    clips,
    voiceConfig: DEFAULT_VOICE_MIX_CONFIG,
    carSoundConfig: DEFAULT_CAR_SOUND_CONFIG,
    ttsDurationSec: 16.5,
    outroEnabled: false,
    voiceoverText: fullVo,
    shotPlan: enginePlan,
    wordTimings: ttsWords,
    timedSegments: [
      {
        id: "tts_0",
        order: 0,
        label: "Екстериор",
        zone: "exterior",
        text: `${rows[0].text} ${rows[1].text}`,
        assignedPhotoIds: [],
        startSec: 0,
        endSec: 7.2,
      },
      {
        id: "tts_1",
        order: 1,
        label: "Интериор",
        zone: "interior",
        text: `${rows[2].text} ${rows[3].text}`,
        assignedPhotoIds: [],
        startSec: 7.4,
        endSec: 16.5,
      },
    ],
  });

  // Verify ALL 4 user-marked rows appear with EXACT [startSec, endSec] and requested speeds!
  const byClip = (cid: string) => tl.segments.find((s) => s.clipId === cid);
  const s0 = byClip("clip_0");
  const s1 = byClip("clip_1");
  const s2 = byClip("clip_2");
  const s3 = byClip("clip_3");
  assert.ok(s0 && s1 && s2 && s3, `All 4 shotPlan rows must be rendered; got ${tl.segments.map((s) => s.clipId).join(",")}`);
  assert.equal(s0!.startSec, 5.2, "Engine-tagged clip_0 must honor exact shotPlan startSec=5.2 (not auto-rev 0.4s!)");
  assert.equal(s0!.endSec, 7.8, "Engine-tagged clip_0 must honor exact shotPlan endSec=7.8");
  assert.equal(s1!.startSec, 3.1, "clip_1 must honor exact shotPlan startSec=3.1 despite 360° word expansion");
  assert.equal(s1!.endSec, 5.5, "clip_1 must honor exact shotPlan endSec=5.5");
  assert.ok(Math.abs(s1!.speed - 0.6) < 0.05, `clip_1 speed should be ~0.6x, got ${s1!.speed}`);
  assert.equal(s2!.startSec, 6.4, "clip_2 must honor exact shotPlan startSec=6.4");
  assert.equal(s2!.endSec, 8.9, "clip_2 must honor exact shotPlan endSec=8.9");
  assert.ok(Math.abs(s2!.speed - 1.5) < 0.08, `clip_2 speed should be ~1.5x, got ${s2!.speed}`);
  assert.equal(s3!.startSec, 4.0, "clip_3 must honor exact shotPlan startSec=4.0 despite 59 880 € + 20% expansion");
  assert.equal(s3!.endSec, 6.6, "clip_3 must honor exact shotPlan endSec=6.6");

  // Also verify manualTrimLocked on a carSoundConfig source clip beats spliceStartupWindow auto-override!
  const manualEngineClip = makeClip(0, {
    duration: 10.0,
    audioRole: "car_sound",
    engineEventRole: "startup_and_rev",
    engineStartupSec: 0.3,
    engineRevSec: 1.8,
    trimStartSec: 4.2,
    trimEndSec: 6.8,
    manualTrimLocked: true,
    autoTrimApplied: false,
  });
  const tlEngineManual = buildAllClipsTimeline({
    clips: [manualEngineClip],
    voiceConfig: { ...DEFAULT_VOICE_MIX_CONFIG, aiVoiceChoice: "none" },
    carSoundConfig: {
      ...DEFAULT_CAR_SOUND_CONFIG,
      enabled: true,
      sourceMode: "from_clip",
      sourceClipIndex: 0,
      spliceStartupWindow: { startSec: 0.1, endSec: 2.0 },
      spliceRevWindow: { startSec: 1.5, endSec: 3.5 },
    },
    ttsDurationSec: 0,
    outroEnabled: false,
  });
  assert.equal(tlEngineManual.segments.length, 1);
  assert.equal(tlEngineManual.segments[0].startSec, 4.2, "manualTrimLocked clip beats carSoundConfig spliceStartupWindow startSec");
  assert.equal(tlEngineManual.segments[0].endSec, 6.8, "manualTrimLocked clip beats carSoundConfig spliceStartupWindow endSec");

  console.log("   ✔ All marked trims/speeds survived real TTS expansion & engine-tag auto-overrides!");
}

function testNearEndTrimNeverResetsToZeroAndShot6StaysAtEnd() {
  console.log("19. Regression: near-end 0.3s IEEE-754 trims & Shot #6 near-end trim stay anchored (never reset to 0.0s)...");

  // 19A: IEEE-754 float trap — 9.7 - 9.4 = 0.29999999999999893 < 0.3 previously slammed startSec back to 0!
  const floatTrapPairs: Array<[number, number]> = [
    [9.4, 9.7],
    [8.9, 9.2],
    [7.1, 7.4],
  ];
  for (const [s, e] of floatTrapPairs) {
    const c = makeClip(0, {
      duration: 10.0,
      trimStartSec: s,
      trimEndSec: e,
      manualTrimLocked: true,
      autoTrimApplied: false,
    });
    const tl = buildAllClipsTimeline({
      clips: [c],
      voiceConfig: { ...DEFAULT_VOICE_MIX_CONFIG, aiVoiceChoice: "none" },
      carSoundConfig: DEFAULT_CAR_SOUND_CONFIG,
      ttsDurationSec: 0,
      outroEnabled: false,
    });
    assert.equal(tl.segments.length, 1);
    assert.equal(tl.segments[0].startSec, s, `Trim [${s}..${e}] must NEVER reset startSec to 0`);
    assert.equal(tl.segments[0].endSec, e, `Trim [${s}..${e}] must preserve endSec`);
  }

  // 19B: 8-shot shotPlan where Shot #6 (index 5) is set toward the end of an 11.0s clip (8.2..10.8)
  const eightClips = Array.from({ length: 8 }, (_, idx) =>
    makeClip(idx, {
      duration: 11.0,
      zone: idx < 4 ? "exterior" : "interior",
      shotTag: idx < 4 ? "ext_front_34" : "int_cockpit",
      trimStartSec: 0,
      trimEndSec: 11.0,
    }),
  );
  const eightRows: ShotPlanRow[] = [
    { id: "s1", clipIds: ["clip_0"], text: "Вижте този впечатляващ автомобил.", autoText: "Вижте този впечатляващ автомобил.", zone: "exterior" },
    { id: "s2", clipIds: ["clip_1"], text: "Спортен дизайн отпред.", autoText: "Спортен дизайн отпред.", zone: "exterior" },
    { id: "s3", clipIds: ["clip_2"], text: "Динамична странична линия.", autoText: "Динамична странична линия.", zone: "exterior" },
    { id: "s4", clipIds: ["clip_3"], text: "Агресивна задна част.", autoText: "Агресивна задна част.", zone: "exterior" },
    { id: "s5", clipIds: ["clip_4"], text: "Премиум интериор с кожа.", autoText: "Премиум интериор с кожа.", zone: "interior" },
    {
      id: "s6",
      clipIds: ["clip_5"],
      text: "Дигитален кокпит и амбиентно осветление.",
      autoText: "Дигитален кокпит и амбиентно осветление.",
      zone: "interior",
      trimStartSec: 8.2,
      trimEndSec: 10.8,
      speed: 0.75,
    },
    { id: "s7", clipIds: ["clip_6"], text: "Просторни задни седалки.", autoText: "Просторни задни седалки.", zone: "interior" },
    { id: "s8", clipIds: ["clip_7"], text: "Очакваме ви в ИС АУТО Варна.", autoText: "Очакваме ви в ИС АУТО Варна.", zone: "interior" },
  ];
  const fullText = joinShotPlanText(eightRows);
  const enginePlan = toEngineShotPlan(eightRows, eightClips);

  // Preview timeline (before real TTS wordTimings)
  const previewTl = buildAllClipsTimeline({
    clips: eightClips,
    voiceConfig: DEFAULT_VOICE_MIX_CONFIG,
    carSoundConfig: DEFAULT_CAR_SOUND_CONFIG,
    ttsDurationSec: 20.0,
    outroEnabled: false,
    voiceoverText: fullText,
    shotPlan: enginePlan,
  });
  const shot6PreviewSeg = findLiveSegmentForShotRow(previewTl.segments, eightRows, 5);
  assert.ok(shot6PreviewSeg, "findLiveSegmentForShotRow must resolve Shot #6");
  assert.equal(shot6PreviewSeg!.clipId, "clip_5");
  assert.equal(shot6PreviewSeg!.startSec, 8.2, "Shot #6 preview must start at 8.2s, NOT 0.0s");
  assert.equal(shot6PreviewSeg!.endSec, 10.8, "Shot #6 preview must end at 10.8s");
  assert.equal(shot6PreviewSeg!.speed, 0.75, "Shot #6 preview must preserve 0.75x speed");

  // Render timeline (with real TTS wordTimings)
  const words = fullText.split(/\s+/).filter(Boolean);
  const mockWordTimings = words.map((w, wi) => ({
    word: w,
    start: wi * 0.45,
    end: (wi + 1) * 0.45,
    segmentId: `tts_${wi < 12 ? 0 : 1}`,
    zone: (wi < 12 ? "exterior" : "interior") as "exterior" | "interior",
  }));
  const renderTl = buildAllClipsTimeline({
    clips: eightClips,
    voiceConfig: DEFAULT_VOICE_MIX_CONFIG,
    carSoundConfig: DEFAULT_CAR_SOUND_CONFIG,
    ttsDurationSec: words.length * 0.45,
    outroEnabled: false,
    voiceoverText: fullText,
    wordTimings: mockWordTimings,
    shotPlan: enginePlan,
  });
  const shot6RenderSeg = findLiveSegmentForShotRow(renderTl.segments, eightRows, 5);
  assert.ok(shot6RenderSeg, "findLiveSegmentForShotRow must resolve Shot #6 in render timeline");
  assert.equal(shot6RenderSeg!.clipId, "clip_5");
  assert.equal(shot6RenderSeg!.startSec, 8.2, "Shot #6 render must start at 8.2s, NOT 0.0s");
  assert.equal(shot6RenderSeg!.endSec, 10.8, "Shot #6 render must end at 10.8s");
  assert.equal(shot6RenderSeg!.speed, 0.75, "Shot #6 render must preserve 0.75x speed");

  // 19C: preserveShotPlanUserEdits keeps Shot #6's near-end trim & speed when plan is rebuilt
  const freshRebuiltRows: ShotPlanRow[] = eightRows.map((r) => ({
    id: `rebuilt_${r.id}`,
    clipIds: [...r.clipIds],
    text: r.text,
    autoText: r.autoText,
    zone: r.zone,
  }));
  const merged = preserveShotPlanUserEdits(eightRows, freshRebuiltRows);
  assert.equal(merged[5].trimStartSec, 8.2, "Rebuilt shotPlan must preserve Shot #6 trimStartSec=8.2");
  assert.equal(merged[5].trimEndSec, 10.8, "Rebuilt shotPlan must preserve Shot #6 trimEndSec=10.8");
  assert.equal(merged[5].speed, 0.75, "Rebuilt shotPlan must preserve Shot #6 speed=0.75");

  console.log("   ✔ IEEE-754 near-end trims, Shot #6 preview/render alignment, and rebuild preservation verified!");
}

function testShotLockedNarratorSchedulePreventsOneShotAheadSubtitleDrift() {
  console.log("20. Regression: shot-locked narrator & subtitles NEVER drift 1 shot ahead of user-marked shots...");

  // 6 shots where the user marked ~3.4s per shot (e.g. via custom trim or 0.75x Slow-Mo),
  // while real TTS speaks each sentence in only ~2.0s (total 12.0s vs ~20.4s video)!
  // Previously, continuous narrator playback made Shots 4-6 speak 1-2 FULL SHOTS AHEAD of the picture!
  const clips = Array.from({ length: 6 }, (_, idx) =>
    makeClip(idx, {
      duration: 10.0,
      zone: idx < 3 ? "exterior" : "interior",
      shotTag: idx < 3 ? "ext_front_34" : "int_cockpit",
      trimStartSec: 0,
      trimEndSec: 10.0,
    }),
  );

  const rows: ShotPlanRow[] = [
    { id: "d1", clipIds: ["clip_0"], text: "Представяме ви уникален автомобил.", autoText: "Представяме ви уникален автомобил.", trimStartSec: 1.0, trimEndSec: 4.4, speed: 1.0 },
    { id: "d2", clipIds: ["clip_1"], text: "Спортен дизайн и матрични фарове.", autoText: "Спортен дизайн и матрични фарове.", trimStartSec: 2.0, trimEndSec: 5.4, speed: 1.0 },
    { id: "d3", clipIds: ["clip_2"], text: "Алуминиеви джанти и керамични спирачки.", autoText: "Алуминиеви джанти и керамични спирачки.", trimStartSec: 3.0, trimEndSec: 6.4, speed: 1.0 },
    { id: "d4", clipIds: ["clip_3"], text: "Луксозен кожен салон с памет.", autoText: "Луксозен кожен салон с памет.", trimStartSec: 4.0, trimEndSec: 6.55, speed: 0.75 },
    { id: "d5", clipIds: ["clip_4"], text: "Дигитален кокпит и амбиентно осветление.", autoText: "Дигитален кокпит и амбиентно осветление.", trimStartSec: 5.0, trimEndSec: 8.4, speed: 1.0 },
    { id: "d6", clipIds: ["clip_5"], text: "Очакваме ви в ИС АУТО Варна.", autoText: "Очакваме ви в ИС АУТО Варна.", trimStartSec: 6.0, trimEndSec: 9.4, speed: 1.0 },
  ];

  // Build real TTS word timings where each sentence takes ~1.9s + 0.1s natural silence gap (total = 12.0s)
  const wordTimings: WordTiming[] = [];
  let ttsCursor = 0.05;
  for (let ri = 0; ri < rows.length; ri++) {
    const words = rows[ri].text.split(/\s+/).filter(Boolean);
    const wordDur = 1.8 / words.length;
    for (const w of words) {
      wordTimings.push({
        word: w,
        start: Number(ttsCursor.toFixed(3)),
        end: Number((ttsCursor + wordDur * 0.92).toFixed(3)),
        zone: ri < 3 ? "exterior" : "interior",
        segmentId: `tts_${ri}`,
      });
      ttsCursor += wordDur;
    }
    ttsCursor += 0.2;
  }
  const realTtsDur = Number(ttsCursor.toFixed(2));

  const tl = buildAllClipsTimeline({
    clips,
    voiceConfig: DEFAULT_VOICE_MIX_CONFIG,
    carSoundConfig: DEFAULT_CAR_SOUND_CONFIG,
    ttsDurationSec: realTtsDur,
    outroEnabled: false,
    voiceoverText: joinShotPlanText(rows),
    wordTimings,
    shotPlan: toEngineShotPlan(rows, clips),
  });

  const schedule = buildShotLockedNarratorSchedule({
    segments: tl.segments,
    narratorStartSec: tl.narratorStartSec,
    totalAudioDurSec: realTtsDur,
    wordTimings,
    shotPlanRows: rows,
  });

  assert.equal(schedule.alignedToShots, true, "Schedule must align to spoken shots");
  assert.equal(
    schedule.wordCues.length,
    wordTimings.length,
    "Every single TTS word must be preserved with zero drops or duplicates",
  );

  // Verify EVERY shot 0..5 starts speaking AT/AFTER its own `seg.outStart` (NEVER during the previous shot!)
  for (let ri = 0; ri < rows.length; ri++) {
    const seg = findLiveSegmentForShotRow(tl.segments, rows, ri)!;
    assert.ok(seg, `Expected live segment for shot #${ri + 1}`);
    const slotCues = schedule.wordCues.filter((c) => c.slotIndex === ri);
    assert.ok(slotCues.length > 0, `Expected word cues for shot #${ri + 1}`);
    const firstWordStart = slotCues[0].startSec;
    assert.ok(
      firstWordStart >= seg.outStart - 0.02,
      `Shot #${ri + 1} subtitles started prematurely at ${firstWordStart}s BEFORE shot cut at ${seg.outStart}s!`,
    );
    assert.ok(
      firstWordStart <= seg.outStart + 0.35,
      `Shot #${ri + 1} subtitles started too late (${firstWordStart}s vs cut ${seg.outStart}s)!`,
    );
    const firstWord = rows[ri].text.split(/\s+/)[0];
    assert.equal(
      slotCues[0].text,
      firstWord,
      `Shot #${ri + 1} first subtitle word must be "${firstWord}", got "${slotCues[0].text}"`,
    );
  }

  // Verify contiguous shots that ALREADY match TTS duration merge into a single seamless placement (no unneeded splices)
  const tightRows: ShotPlanRow[] = [
    { id: "t1", clipIds: ["clip_0"], text: "Първи кадър на автомобила.", autoText: "Първи кадър на автомобила.", trimStartSec: 0, trimEndSec: 2.0, speed: 1.0 },
    { id: "t2", clipIds: ["clip_1"], text: "Втори кадър на салона.", autoText: "Втори кадър на салона.", trimStartSec: 0, trimEndSec: 2.0, speed: 1.0 },
  ];
  const tightTimings: WordTiming[] = [
    { word: "Първи", start: 0.0, end: 0.45, zone: "exterior", segmentId: "s0" },
    { word: "кадър", start: 0.45, end: 0.9, zone: "exterior", segmentId: "s0" },
    { word: "на", start: 0.9, end: 1.2, zone: "exterior", segmentId: "s0" },
    { word: "автомобила.", start: 1.2, end: 1.9, zone: "exterior", segmentId: "s0" },
    { word: "Втори", start: 2.0, end: 2.45, zone: "interior", segmentId: "s1" },
    { word: "кадър", start: 2.45, end: 2.9, zone: "interior", segmentId: "s1" },
    { word: "на", start: 2.9, end: 3.2, zone: "interior", segmentId: "s1" },
    { word: "салона.", start: 3.2, end: 3.9, zone: "interior", segmentId: "s1" },
  ];
  const tightTl = buildAllClipsTimeline({
    clips: clips.slice(0, 2),
    voiceConfig: DEFAULT_VOICE_MIX_CONFIG,
    carSoundConfig: DEFAULT_CAR_SOUND_CONFIG,
    ttsDurationSec: 4.0,
    outroEnabled: false,
    voiceoverText: joinShotPlanText(tightRows),
    wordTimings: tightTimings,
    shotPlan: toEngineShotPlan(tightRows, clips.slice(0, 2)),
  });
  const tightSched = buildShotLockedNarratorSchedule({
    segments: tightTl.segments,
    narratorStartSec: tightTl.narratorStartSec,
    totalAudioDurSec: 4.0,
    wordTimings: tightTimings,
    shotPlanRows: tightRows,
  });
  assert.equal(
    tightSched.placements.length,
    1,
    `Contiguous shots matching TTS duration should merge into 1 seamless placement, got ${tightSched.placements.length}`,
  );

  console.log("   ✔ Shot-locked narrator & subtitles stayed locked to every cut (Shots 1..6) and merged seamless contiguous shots!");
}

function testNoUnmarkedOrSilentShotsInConfirmedShotPlan() {
  console.log("21. Regression: confirmed shotPlan NEVER injects unmarked/duplicate silent shots & every shot gets audible TTS...");

  // 21A: User uploaded 8 clips, confirmed a 5-row shotPlan with explicit [От, До] trims (some shorter than est TTS!),
  // leaving 3 clips NOT in the plan. Full Player / timeline MUST show ONLY the 5 marked shots — ZERO uninvited
  // Pass B clips, ZERO duplicate continuation cuts, and ZERO unmarked Pass 3 tail clips!
  const allClips = Array.from({ length: 8 }, (_, idx) =>
    makeClip(idx, {
      duration: 10.0,
      zone: idx < 4 ? "exterior" : "interior",
      shotTag: idx < 4 ? "ext_front_34" : "int_cockpit",
      trimStartSec: 0,
      trimEndSec: 10.0,
    }),
  );
  const confirmedRows: ShotPlanRow[] = [
    { id: "c1", clipIds: ["clip_0"], text: "Спортен автомобил с агресивна линия и LED фарове.", autoText: "Спортен автомобил с агресивна линия и LED фарове.", trimStartSec: 1.5, trimEndSec: 3.3, speed: 1.0 },
    { id: "c2", clipIds: ["clip_1"], text: "С джанти и керамични спирачки в перфектно състояние.", autoText: "С джанти и керамични спирачки в перфектно състояние.", trimStartSec: 4.0, trimEndSec: 6.2, speed: 1.0 },
    { id: "c3", clipIds: ["clip_4"], text: "В салона с кожа и амбиентно осветление.", autoText: "В салона с кожа и амбиентно осветление.", trimStartSec: 2.5, trimEndSec: 4.3, speed: 1.0 },
    { id: "c4", clipIds: ["clip_5"], text: "С дигитален кокпит и 360 градуса камери.", autoText: "С дигитален кокпит и 360 градуса камери.", trimStartSec: 6.5, trimEndSec: 8.8, speed: 1.0 },
    { id: "c5", clipIds: ["clip_6"], text: "Цена 59 880 € в ИС АУТО Варна.", autoText: "Цена 59 880 € в ИС АУТО Варна.", trimStartSec: 5.0, trimEndSec: 7.5, speed: 1.0 },
  ];

  // Even when estTtsDur (22s) is way longer than sum of locked trims (~10.6s), NO uninvited silent clips may be injected!
  const tl = buildAllClipsTimeline({
    clips: allClips,
    voiceConfig: DEFAULT_VOICE_MIX_CONFIG,
    carSoundConfig: DEFAULT_CAR_SOUND_CONFIG,
    ttsDurationSec: 22.0,
    outroEnabled: false,
    voiceoverText: joinShotPlanText(confirmedRows),
    shotPlan: toEngineShotPlan(confirmedRows, allClips),
  });

  assert.equal(
    tl.segments.length,
    confirmedRows.length,
    `Expected exact 1:1 (${confirmedRows.length}) segments for confirmed shotPlan, got ${tl.segments.length} (${tl.segments.map((s) => `${s.clipId}[${s.startSec}-${s.endSec}]`).join(", ")})`,
  );
  for (let i = 0; i < confirmedRows.length; i++) {
    assert.equal(tl.segments[i].clipId, confirmedRows[i].clipIds[0], `Segment #${i + 1} clipId must match plan row`);
    assert.equal(tl.segments[i].startSec, confirmedRows[i].trimStartSec, `Segment #${i + 1} startSec must match user mark`);
    assert.equal(tl.segments[i].endSec, confirmedRows[i].trimEndSec, `Segment #${i + 1} endSec must match user mark`);
    assert.notEqual(tl.segments[i].narrationSlot, undefined, `Segment #${i + 1} must carry a spoken narrationSlot`);
  }

  // 21B: Repeated short Bulgarian words ("с", "и", "в") + expanded price ("59 880 €" -> 7 spoken words!)
  // must NEVER overshoot word alignment or leave ANY shot with 0s TTS!
  const spokenTokens = [
    "Спортен", "автомобил", "с", "агресивна", "линия", "и", "лед", "фарове.",
    "С", "джанти", "и", "керамични", "спирачки", "в", "перфектно", "състояние.",
    "В", "салона", "с", "кожа", "и", "амбиентно", "осветление.",
    "С", "дигитален", "кокпит", "и", "триста", "и", "шестдесет", "градуса", "камери.",
    "Цена", "петдесет", "и", "девет", "хиляди", "осемстотин", "и", "осемдесет", "евро", "в", "ис", "ауто", "варна.",
  ];
  const expandedTimings: WordTiming[] = spokenTokens.map((word, idx) => ({
    word,
    start: Number((0.05 + idx * 0.28).toFixed(3)),
    end: Number((0.05 + idx * 0.28 + 0.24).toFixed(3)),
    zone: idx < 16 ? "exterior" : "interior",
    segmentId: "tts_all",
  }));
  const realDur = Number((0.05 + spokenTokens.length * 0.28 + 0.15).toFixed(2));

  const sched = buildShotLockedNarratorSchedule({
    segments: tl.segments,
    narratorStartSec: tl.narratorStartSec,
    totalAudioDurSec: realDur,
    wordTimings: expandedTimings,
    shotPlanRows: confirmedRows,
  });

  assert.equal(sched.alignedToShots, true);
  assert.equal(sched.wordCues.length, expandedTimings.length, "Zero words dropped across all 5 shots");
  for (let i = 0; i < confirmedRows.length; i++) {
    const slotCues = sched.wordCues.filter((c) => c.slotIndex === i);
    assert.ok(slotCues.length >= 3, `Shot #${i + 1} must have audible words (got ${slotCues.length})`);
    const slotSpan = slotCues[slotCues.length - 1].endSec - slotCues[0].startSec;
    assert.ok(slotSpan >= 0.5, `Shot #${i + 1} must have non-zero spoken duration (got ${slotSpan.toFixed(2)}s)`);
  }

  console.log("   ✔ Confirmed shotPlan emitted exact 5/5 marked shots with zero silent/unmarked extras and 100% audible TTS!");
}

function testNoHiddenSecondaryClipsAndEngineIntroPreservesRow1Subtitles() {
  console.log("22. Hidden secondary clips never leak into Full Player & Engine Intro never strips Row #1 subtitles...");

  const clips = Array.from({ length: 8 }, (_, idx) =>
    makeClip(idx, {
      duration: 11.0,
      zone: idx < 5 ? "exterior" : "interior",
      shotTag:
        idx === 0
          ? "ext_front_hero"
          : idx === 1
            ? "ext_brakes"
            : idx === 2
              ? "ext_rear_34"
              : idx === 3
                ? "ext_rear"
                : idx === 4
                  ? "ext_wheel"
                  : "int_cockpit",
      trimStartSec: 0,
      trimEndSec: 11.0,
    }),
  );

  // 22A: buildAutoShotPlan with MORE clips (8) than sentences (4) must keep strictly ONE clipId per row
  const shortScript =
    "Агресивната визия отпред веднага привлича погледа. " +
    "Спортните спирачки и апарати подчертават високата сигурност и характер. " +
    "Отзад колата изглежда също толкова внушително. " +
    "В салона ви посреща дигитален кокпит.";
  const autoRows = buildAutoShotPlan({
    clips,
    voiceConfig: DEFAULT_VOICE_MIX_CONFIG,
    carSoundConfig: DEFAULT_CAR_SOUND_CONFIG,
    ttsDurationSec: 16.0,
    outroEnabled: false,
    voiceoverText: shortScript,
  });
  assert.ok(autoRows.length >= 4, `Expected >=4 auto rows, got ${autoRows.length}`);
  for (const r of autoRows) {
    assert.equal(
      r.clipIds.length,
      1,
      `Every ShotPlanRow must own strictly 1 clip (row "${r.text}" had ${r.clipIds.join(",")})`,
    );
  }

  // Legacy saved IndexedDB session where Row #2 had a hidden 2nd clip ("clip_4" = Алуминиева джанта)
  const legacySavedRows: ShotPlanRow[] = [
    {
      id: "r1",
      clipIds: ["clip_0"],
      text: "Агресивната визия отпред веднага привлича погледа.",
      autoText: "Агресивната визия отпред веднага привлича погледа.",
      trimStartSec: 1.0,
      trimEndSec: 2.4,
      speed: 0.35,
    },
    {
      id: "r2",
      clipIds: ["clip_1", "clip_4"], // hidden secondary clip_4 from older buildAutoShotPlan!
      text: "Спортните спирачки и апарати подчертават високата сигурност и характер.",
      autoText: "Спортните спирачки и апарати подчертават високата сигурност и характер.",
      trimStartSec: 0.0,
      trimEndSec: 1.7,
      speed: 0.35,
    },
    {
      id: "r3",
      clipIds: ["clip_2"],
      text: "Отзад колата изглежда също толкова внушително.",
      autoText: "Отзад колата изглежда също толкова внушително.",
      trimStartSec: 9.4,
      trimEndSec: 10.5,
      speed: 0.35,
    },
    {
      id: "r4",
      clipIds: ["clip_5", "clip_6"], // another hidden secondary clip!
      text: "В салона ви посреща дигитален кокпит.",
      autoText: "В салона ви посреща дигитален кокпит.",
      trimStartSec: 2.0,
      trimEndSec: 3.4,
      speed: 0.5,
    },
  ];

  // normalizeShotPlanSingleClipPerRow heals legacy saved rows immediately
  const healedRows = normalizeShotPlanSingleClipPerRow(legacySavedRows);
  for (const r of healedRows) {
    assert.equal(r.clipIds.length, 1, `Normalized row ${r.id} must have strictly 1 clipId`);
  }
  assert.equal(healedRows[1].clipIds[0], "clip_1");
  assert.equal(healedRows[3].clipIds[0], "clip_5");

  // Even calling toEngineShotPlan directly on unsanitized legacy rows MUST drop hidden clipIds[1+]!
  const enginePlanFromLegacy = toEngineShotPlan(legacySavedRows, clips);
  assert.equal(enginePlanFromLegacy.length, 4);
  for (const row of enginePlanFromLegacy) {
    assert.equal(row.clipIndices.length, 1, "toEngineShotPlan must pass strictly 1 clipIndex per row");
  }

  // Build synthetic TTS word timings matching all 4 sentences
  const wordsPerRow = legacySavedRows.map((r) => r.text.split(/\s+/).filter(Boolean));
  const wordTimings: WordTiming[] = [];
  let wtCur = 0.05;
  for (let ri = 0; ri < wordsPerRow.length; ri++) {
    for (const w of wordsPerRow[ri]) {
      wordTimings.push({
        word: w,
        start: Number(wtCur.toFixed(3)),
        end: Number((wtCur + 0.36).toFixed(3)),
        zone: ri < 3 ? "exterior" : "interior",
        segmentId: "tts_all",
      });
      wtCur += 0.42;
    }
    wtCur += 0.2;
  }
  const realTtsDur = Number((wtCur + 0.1).toFixed(2));

  // 22B: Engine Intro ON (`placement: "intro_hook"`) + confirmed shotPlan:
  // - Engine Intro Cover is Bar #0 (`isEngineIntroCover: true`, `narrationSlot: undefined`)
  // - Row #1 is Bar #1 (NEVER swallowed into `isCover: true`!), keeping its `narrationSlot` & exact trim!
  // - Row #2 is Bar #2 (`clip_1` ONLY — NO hidden `clip_4`!)
  // - Row #3 is Bar #3 (`clip_2`, `9.4-10.5s @ 0.35x`)
  // - Row #4 is Bar #4 (`clip_5` ONLY — NO hidden `clip_6`!)
  // - Subtitles for Row #1 play DURING Row #1, Row #2 DURING Row #2, Row #3 DURING Row #3!
  const tlIntro = buildAllClipsTimeline({
    clips,
    voiceConfig: DEFAULT_VOICE_MIX_CONFIG,
    carSoundConfig: {
      ...DEFAULT_CAR_SOUND_CONFIG,
      enabled: true,
      placement: "intro_hook",
      durationSec: 5.5,
      trimStartSec: 0.4,
      trimEndSec: 4.6, // 4.2s engine startup + rev
      detectedStartupSec: 0.4,
      detectedFirstGasSec: 2.2,
    },
    ttsDurationSec: realTtsDur,
    outroEnabled: false,
    voiceoverText: joinShotPlanText(legacySavedRows),
    shotPlan: enginePlanFromLegacy,
    wordTimings,
  });

  const introCoverSegs = tlIntro.segments.filter((s) => s.isEngineIntroCover);
  const spokenSegs = tlIntro.segments.filter((s) => !s.isEngineIntroCover);
  assert.equal(introCoverSegs.length, 1, `Expected 1 Engine Intro cover shot, got ${introCoverSegs.length}`);
  assert.equal(
    spokenSegs.length,
    4,
    `Expected exact 4 spoken shots (NO hidden clip_4/clip_6!), got ${spokenSegs.length}: ${spokenSegs.map((s) => s.clipId).join(", ")}`,
  );
  assert.equal(tlIntro.segments[0].isEngineIntroCover, true, "Segment 0 must be Engine Intro cover");
  assert.equal(tlIntro.segments[0].narrationSlot, undefined, "Engine Intro cover must have no narrationSlot");
  assert.equal(spokenSegs[0].clipId, "clip_0", "Spoken Shot #1 must be clip_0");
  assert.equal(spokenSegs[1].clipId, "clip_1", "Spoken Shot #2 must be clip_1 (NO hidden clip_4)");
  assert.equal(spokenSegs[2].clipId, "clip_2", "Spoken Shot #3 must be clip_2");
  assert.equal(spokenSegs[3].clipId, "clip_5", "Spoken Shot #4 must be clip_5 (NO hidden clip_6)");
  assert.ok(
    !spokenSegs.some((s) => s.clipId === "clip_4" || s.clipId === "clip_6"),
    "Hidden secondary clips clip_4 / clip_6 must NEVER appear in timeline",
  );
  for (let i = 0; i < 4; i++) {
    assert.notEqual(
      spokenSegs[i].narrationSlot,
      undefined,
      `Spoken Shot #${i + 1} MUST preserve its narrationSlot (never stripped by Pass C merge!)`,
    );
  }

  const schedIntro = buildShotLockedNarratorSchedule({
    segments: tlIntro.segments,
    narratorStartSec: tlIntro.narratorStartSec,
    totalAudioDurSec: realTtsDur,
    wordTimings,
    shotPlanRows: healedRows,
  });
  assert.equal(schedIntro.alignedToShots, true);
  // Row #1 words ("Агресивната ... погледа.") MUST start inside Row #1 (`spokenSegs[0]`), NOT Row #2!
  const row1Cues = schedIntro.wordCues.filter((c) => c.slotIndex === 0);
  const row2Cues = schedIntro.wordCues.filter((c) => c.slotIndex === 1);
  const row3Cues = schedIntro.wordCues.filter((c) => c.slotIndex === 2);
  assert.ok(row1Cues[0].text.startsWith("Агресивната"), `Row #1 cue must start with Row #1 word, got ${row1Cues[0].text}`);
  assert.ok(
    row1Cues[0].startSec >= spokenSegs[0].outStart - 0.1 && row1Cues[0].startSec < spokenSegs[0].outEnd,
    `Row #1 subtitle (${row1Cues[0].startSec}s) must start inside Row #1 [${spokenSegs[0].outStart}..${spokenSegs[0].outEnd}s]`,
  );
  assert.ok(row2Cues[0].text.startsWith("Спортните"), `Row #2 cue must start with Row #2 word, got ${row2Cues[0].text}`);
  assert.ok(
    row2Cues[0].startSec >= spokenSegs[1].outStart - 0.1 && row2Cues[0].startSec < spokenSegs[1].outEnd,
    `Row #2 subtitle (${row2Cues[0].startSec}s) must start inside Row #2 [${spokenSegs[1].outStart}..${spokenSegs[1].outEnd}s]`,
  );
  assert.ok(row3Cues[0].text.startsWith("Отзад"), `Row #3 cue must start with Row #3 word, got ${row3Cues[0].text}`);
  assert.ok(
    row3Cues[0].startSec >= spokenSegs[2].outStart - 0.1 && row3Cues[0].startSec < spokenSegs[2].outEnd,
    `Row #3 subtitle (${row3Cues[0].startSec}s) must start inside Row #3 [${spokenSegs[2].outStart}..${spokenSegs[2].outEnd}s]`,
  );

  // 22C: Non-intro placement (`auto_smart`) + confirmed shotPlan:
  // No engine cover slot is created -> Row #1 starts at 0.0s -> narratorStartSec MUST stay 0.1s (NOT delayed to ~4.7s!)
  const tlAutoSmart = buildAllClipsTimeline({
    clips,
    voiceConfig: DEFAULT_VOICE_MIX_CONFIG,
    carSoundConfig: {
      ...DEFAULT_CAR_SOUND_CONFIG,
      enabled: true,
      placement: "auto_smart",
      durationSec: 4.5,
      trimStartSec: 0,
      trimEndSec: 4.5,
    },
    ttsDurationSec: realTtsDur,
    outroEnabled: false,
    voiceoverText: joinShotPlanText(healedRows),
    shotPlan: toEngineShotPlan(healedRows, clips),
    wordTimings,
  });
  assert.equal(tlAutoSmart.segments.length, 4, "auto_smart + 4-row plan emits exact 4 segments");
  assert.equal(tlAutoSmart.segments[0].outStart, 0);
  assert.ok(
    tlAutoSmart.narratorStartSec !== null && tlAutoSmart.narratorStartSec <= 0.25,
    `auto_smart over spoken Row #1 must start narrator immediately (~0.1s), got ${tlAutoSmart.narratorStartSec}`,
  );

  console.log("   ✔ Zero hidden secondary clips, Engine Intro keeps Row #1..#4 1:1 synced, and auto_smart starts narrator on Row #1!");
}

function testEngineIntroCoverLockShortShotPacingAndHyphenSafeSubtitles() {
  console.log("23. Engine Intro cover ignores per-row clip trim/speed, short shots never cascade-lag subtitles & hyphen/symbol words stay 1:1...");

  // 23A: All exterior clips carry user per-row manual trim (9.4-10.5s = 1.1s) + 0.35x Slow-Mo (= 3.14s),
  // while Engine Intro sound is 4.5s (`narratorStartSec = 4.72s`).
  // Engine Intro Cover (`segments[0]`) MUST ignore those per-row clip overrides and end RIGHT at `narratorStartSec` (~4.72s)!
  const manualTrimmedClips = Array.from({ length: 4 }, (_, idx) =>
    makeClip(idx, {
      duration: 10.5,
      zone: idx < 3 ? "exterior" : "interior",
      shotTag: idx === 0 ? "ext_front_hero" : idx === 1 ? "ext_wheel" : idx === 2 ? "ext_rear_34" : "int_hud",
      trimStartSec: 9.4,
      trimEndSec: 10.5,
      manualTrimLocked: true,
      customSpeed: 0.35,
    }),
  );

  // Hyphenated + symbol automotive rows ("21-цолови", "Head-Up", "360-градусови", "59 880 €")
  const rows: ShotPlanRow[] = [
    {
      id: "h1",
      clipIds: ["clip_0"],
      text: "Агресивната S-Line визия отпред веднага привлича погледа.",
      autoText: "Агресивната S-Line визия отпред веднага привлича погледа.",
      trimStartSec: 0.5,
      trimEndSec: 3.5, // 3.0s marked shot
      speed: 1.0,
    },
    {
      id: "h2",
      clipIds: ["clip_1"],
      text: "21-цолови джанти и керамични спирачки подчертават спортния характер.",
      autoText: "21-цолови джанти и керамични спирачки подчертават спортния характер.",
      trimStartSec: 1.0,
      trimEndSec: 2.26, // 1.26 / 0.35 = 3.6s marked shot
      speed: 0.35,
    },
    {
      id: "h3",
      clipIds: ["clip_2"],
      text: "Отзад с 360-градусови камери колата изглежда внушително.",
      autoText: "Отзад с 360-градусови камери колата изглежда внушително.",
      trimStartSec: 7.0,
      trimEndSec: 9.8, // 2.8s marked shot
      speed: 1.0,
    },
    {
      id: "h4",
      clipIds: ["clip_3"],
      text: "Head-Up дисплей, 4-зонов климатроник — цена 59 880 €.",
      autoText: "Head-Up дисплей, 4-зонов климатроник — цена 59 880 €.",
      trimStartSec: 2.0,
      trimEndSec: 5.2, // 3.2s marked shot
      speed: 1.0,
    },
  ];

  // Build display-projected wordTimings where EVERY sentence is ~25% LONGER than its marked shot
  // (3.85s, 4.45s, 3.50s, 3.90s vs marked 3.0s, 3.6s, 2.8s, 3.2s) + 0.24s inter-sentence silence!
  const targetSpeechDurs = [3.85, 4.45, 3.5, 3.9];
  const wordTimings: WordTiming[] = [];
  let wtCur = 0.06;
  for (let ri = 0; ri < rows.length; ri++) {
    const rawWords = rows[ri].text.split(/\s+/).filter(Boolean);
    const step = targetSpeechDurs[ri] / rawWords.length;
    for (const w of rawWords) {
      wordTimings.push({
        word: w,
        start: Number(wtCur.toFixed(3)),
        end: Number((wtCur + step * 0.88).toFixed(3)),
        zone: ri < 3 ? "exterior" : "interior",
        segmentId: "tts_all",
      });
      wtCur += step;
    }
    wtCur += 0.24;
  }
  const realTtsDur = Number((wtCur + 0.1).toFixed(2));

  const tl = buildAllClipsTimeline({
    clips: manualTrimmedClips,
    voiceConfig: DEFAULT_VOICE_MIX_CONFIG,
    carSoundConfig: {
      ...DEFAULT_CAR_SOUND_CONFIG,
      enabled: true,
      placement: "intro_hook",
      durationSec: 6.0,
      trimStartSec: 0.5,
      trimEndSec: 5.0, // 4.5s engine startup + rev -> narratorStartSec = 4.72s
      detectedStartupSec: 0.5,
      detectedFirstGasSec: 2.5,
    },
    ttsDurationSec: realTtsDur,
    outroEnabled: false,
    voiceoverText: joinShotPlanText(rows),
    shotPlan: toEngineShotPlan(rows, manualTrimmedClips),
    wordTimings,
  });

  assert.equal(tl.segments.length, 5, "Expected 1 Engine Intro cover + 4 marked shots");
  assert.equal(tl.segments[0].isEngineIntroCover, true, "Segment 0 must be Engine Intro cover");
  assert.ok(tl.narratorStartSec !== null && tl.narratorStartSec >= 4.65);
  assert.ok(
    Math.abs(tl.segments[0].outEnd - tl.narratorStartSec!) <= 0.12,
    `Engine Intro cover outEnd (${tl.segments[0].outEnd}s) must align tightly with narratorStartSec (${tl.narratorStartSec}s), NOT inherit 3.14s clip trim!`,
  );

  // 23B & 23C: Verify EVERY shot's voice & subtitles stay strictly INSIDE its marked `[outStart, outEnd]`
  // with zero bleed into the next shot and exact hyphen/symbol word ownership!
  const sched = buildShotLockedNarratorSchedule({
    segments: tl.segments,
    narratorStartSec: tl.narratorStartSec,
    totalAudioDurSec: realTtsDur,
    wordTimings,
    shotPlanRows: rows,
  });
  assert.equal(sched.alignedToShots, true);
  assert.equal(sched.wordCues.length, wordTimings.length, "All words incl. hyphenated & € preserved");
  assert.ok(
    sched.placements.some((p) => (p.playbackRate ?? 1.0) > 1.02 && (p.playbackRate ?? 1.0) <= 1.45),
    "Shorter marked shots should engage subtle playbackRate micro-pacing (<=1.45x)",
  );

  const spokenSegs = tl.segments.filter((s) => !s.isEngineIntroCover);
  for (let ri = 0; ri < rows.length; ri++) {
    const seg = spokenSegs[ri];
    const cues = sched.wordCues.filter((c) => c.slotIndex === ri);
    assert.ok(cues.length > 0, `Shot #${ri + 1} must have word cues`);
    const expectedFirst = rows[ri].text.split(/\s+/)[0];
    const expectedLast = rows[ri].text.split(/\s+/).slice(-1)[0];
    assert.equal(cues[0].text, expectedFirst, `Shot #${ri + 1} first word mismatch`);
    assert.equal(cues[cues.length - 1].text, expectedLast, `Shot #${ri + 1} last word mismatch`);
    assert.ok(
      cues[0].startSec >= seg.outStart - 0.05 && cues[0].startSec <= seg.outStart + 0.25,
      `Shot #${ri + 1} subtitle start (${cues[0].startSec}s) must lock to shot cut (${seg.outStart}s)!`,
    );
    assert.ok(
      cues[cues.length - 1].endSec <= seg.outEnd + 0.05,
      `Shot #${ri + 1} subtitle end (${cues[cues.length - 1].endSec}s) must finish inside shot end (${seg.outEnd}s) without bleeding!`,
    );

    // Also verify Modal Trimmer resolveShotRowNarrationWindow stays exact on hyphenated/symbol rows
    const modalWin = resolveShotRowNarrationWindow(rows, ri, realTtsDur, wordTimings);
    assert.ok(modalWin && modalWin.matchedByTimings, `Modal window for row #${ri + 1} must match by timings`);
  }

  // 23D: Pre-TTS preview mode (`wordTimings: []`) must STILL keep every shot's preview subtitles inside `[outStart, outEnd]`!
  const previewSched = buildShotLockedNarratorSchedule({
    segments: tl.segments,
    narratorStartSec: tl.narratorStartSec,
    totalAudioDurSec: Math.max(1.5, tl.bodyDurationSec - (tl.narratorStartSec ?? 0.1) - 0.25),
    wordTimings: [],
    shotPlanRows: rows,
  });
  assert.equal(previewSched.alignedToShots, true);
  for (let ri = 0; ri < rows.length; ri++) {
    const seg = spokenSegs[ri];
    const cues = previewSched.wordCues.filter((c) => c.slotIndex === ri);
    assert.ok(cues.length > 0);
    assert.ok(
      cues[0].startSec >= seg.outStart - 0.05 && cues[cues.length - 1].endSec <= seg.outEnd + 0.05,
      `Pre-TTS preview Shot #${ri + 1} [${cues[0].startSec}..${cues[cues.length - 1].endSec}s] must stay strictly inside [${seg.outStart}..${seg.outEnd}s]`,
    );
  }

  console.log("   ✔ Engine Intro cover, short-shot micro-pacing, hyphen/symbol word alignment & pre-TTS preview sync verified!");
}

function testEngineIntroEditableRowInShotPlanAndSync() {
  console.log("24. Regression: editable 🔥 Engine Intro Row #1 in shotPlan (clip/trim/speed lock + sync + zero-drift presentation)...");

  const testClips = [
    makeClip(0, { duration: 10.0, zone: "exterior", shotTag: "ext_front_hero", trimStartSec: 0, trimEndSec: 10.0 }),
    makeClip(1, { duration: 10.0, zone: "exterior", shotTag: "ext_wheel", trimStartSec: 0, trimEndSec: 10.0 }),
    makeClip(2, { duration: 10.0, zone: "exterior", shotTag: "ext_exhaust", audioRole: "car_sound", trimStartSec: 0, trimEndSec: 10.0 }),
    makeClip(3, { duration: 10.0, zone: "interior", shotTag: "int_cockpit", trimStartSec: 0, trimEndSec: 10.0 }),
  ];

  const engineCfg = {
    ...DEFAULT_CAR_SOUND_CONFIG,
    enabled: true,
    placement: "intro_hook" as const,
    durationSec: 5.5,
    trimStartSec: 0.5,
    trimEndSec: 4.7, // 4.2s effective engine sound
    detectedStartupSec: 0.5,
    detectedFirstGasSec: 2.2,
  };

  // 24A: buildAutoShotPlan with intro_hook engine sound emits Row #0 as kind:"engine_intro"
  const autoRows = buildAutoShotPlan({
    clips: testClips,
    voiceConfig: DEFAULT_VOICE_MIX_CONFIG,
    carSoundConfig: engineCfg,
    ttsDurationSec: 14,
    outroEnabled: false,
    voiceoverText: VOICEOVER,
  });
  assert.ok(autoRows.length >= 2, "Expected engine_intro row + spoken rows");
  assert.equal(isEngineIntroRow(autoRows[0]), true, "Row #0 MUST be engine_intro when intro_hook is ON");
  assert.equal(autoRows[0].text, "", "Engine intro row text must be empty");
  assert.ok(
    Math.abs((autoRows[0].engineSoundDurationSec ?? 0) - 4.2) < 0.05,
    `Expected engineSoundDurationSec=4.2, got ${autoRows[0].engineSoundDurationSec}`,
  );
  assert.equal(
    isShotPlanInSync(autoRows, VOICEOVER),
    true,
    "joinShotPlanText must exclude engine_intro so isShotPlanInSync stays true!",
  );
  assert.equal(
    resolveShotRowNarrationWindow(autoRows, 0, 14),
    null,
    "Engine intro row must have no spoken narrator slice",
  );
  assert.equal(evaluateShotRowMatch(autoRows[0], testClips).status, "generic");
  // Row #0 stays pinned at index 0 & cannot be duplicated/deleted
  assert.equal(isEngineIntroRow(moveShotPlanRow(autoRows, 0, 1)[0]), true);
  assert.equal(isEngineIntroRow(moveShotPlanRow(autoRows, 1, -1)[0]), true);
  assert.equal(duplicateShotPlanRow(autoRows, 0).length, autoRows.length);
  assert.equal(removeShotPlanRow(autoRows, 0).length, autoRows.length);

  // 24B: syncShotPlanEngineIntroRow auto-heals legacy saved plans, stays referentially stable, and drops when OFF (no car_sound clips)
  const brollOnlyClips = testClips.map((c) => ({ ...c, audioRole: "broll" as const }));
  const legacyRows = autoRows.slice(1);
  assert.equal(isEngineIntroRow(legacyRows[0]), false);
  const healed = syncShotPlanEngineIntroRow(legacyRows, testClips, engineCfg);
  assert.equal(isEngineIntroRow(healed[0]), true, "Legacy plan must automatically gain Row #0 engine_intro");
  assert.equal(healed.length, legacyRows.length + 1);
  const sameRef = syncShotPlanEngineIntroRow(healed, testClips, engineCfg);
  assert.strictEqual(sameRef, healed, "In-sync plan must return the exact same array reference");
  const dropped = syncShotPlanEngineIntroRow(healed, brollOnlyClips, { ...engineCfg, enabled: false });
  assert.equal(dropped.length, legacyRows.length, "Disabling engine sound with no car_sound clips must remove Row #0");
  assert.equal(dropped.some((r) => isEngineIntroRow(r)), false);

  // 24C: User chooses a SPECIFIC clip (clip_2), exact trim [3.0..4.5s] and Slow-Mo 0.35x (~4.29s) on Row #0
  let edited = assignClipToShotRow(autoRows, 0, "clip_2");
  edited = setShotPlanRowTrim(edited, 0, 3.0, 4.5);
  edited = setShotPlanRowSpeed(edited, 0, 0.35);

  // Verify preserveShotPlanUserEdits preserves Row #0 user clip/trim/speed across rebuilds
  const preserved = preserveShotPlanUserEdits(edited, autoRows);
  assert.equal(preserved[0].clipIds[0], "clip_2");
  assert.equal(preserved[0].trimStartSec, 3.0);
  assert.equal(preserved[0].trimEndSec, 4.5);
  assert.equal(preserved[0].speed, 0.35);

  // Build real TTS word timings for the spoken presentation rows (indices 1..N)
  const spokenRows = edited.slice(1);
  const wordTimings: WordTiming[] = [];
  let wt = 0.05;
  for (let ri = 0; ri < spokenRows.length; ri++) {
    const ws = spokenRows[ri].text.split(/\s+/).filter(Boolean);
    const step = 2.4 / Math.max(1, ws.length);
    for (const w of ws) {
      wordTimings.push({
        word: w,
        start: Number(wt.toFixed(3)),
        end: Number((wt + step * 0.88).toFixed(3)),
        zone: ri < 2 ? "exterior" : "interior",
        segmentId: `s_${ri}`,
      });
      wt += step;
    }
    wt += 0.18;
  }
  const realTtsDur = Number((wt + 0.1).toFixed(2));

  const tl = buildAllClipsTimeline({
    clips: testClips,
    voiceConfig: DEFAULT_VOICE_MIX_CONFIG,
    carSoundConfig: engineCfg,
    ttsDurationSec: realTtsDur,
    outroEnabled: false,
    voiceoverText: joinShotPlanText(edited),
    shotPlan: toEngineShotPlan(edited, testClips),
    wordTimings,
  });

  assert.equal(
    tl.segments.length,
    edited.length,
    `Timeline must have exact 1:1 segment count (${edited.length}), got ${tl.segments.length}`,
  );
  const seg0 = tl.segments[0];
  assert.equal(seg0.isEngineIntroCover, true, "segments[0] must be Engine Intro cover");
  assert.equal(seg0.clipId, "clip_2", "segments[0] MUST honor user-chosen clip_2");
  assert.equal(seg0.startSec, 3.0, "segments[0] MUST honor user startSec=3.0");
  assert.equal(seg0.endSec, 4.5, "segments[0] MUST honor user endSec=4.5");
  assert.equal(seg0.speed, 0.35, "segments[0] MUST honor user 0.35x Slow-Mo");
  assert.equal(seg0.keepOriginalAudio, false, "Engine intro cover must mute original B-roll audio");
  assert.ok(
    Math.abs(seg0.outEnd - 4.29) <= 0.04,
    `Expected 1.5s / 0.35x = 4.29s output on segments[0], got ${seg0.outEnd}s`,
  );
  assert.ok(tl.carSoundSchedule?.enabled, "carSoundSchedule must be active");
  assert.equal(tl.carSoundSchedule!.outStart, 0);
  assert.ok(
    tl.carSoundSchedule!.outEnd <= seg0.outEnd + 0.01,
    `carSoundSchedule.outEnd (${tl.carSoundSchedule!.outEnd}s) must fit inside segments[0].outEnd (${seg0.outEnd}s)`,
  );
  assert.ok(
    tl.narratorStartSec !== null && Math.abs(tl.narratorStartSec - (seg0.outEnd + 0.04)) <= 0.05,
    `narratorStartSec (${tl.narratorStartSec}s) must start right at segments[0].outEnd + 0.04 (${seg0.outEnd + 0.04}s)`,
  );

  // findLiveSegmentForShotRow maps Row #0 -> segments[0] and Row #1 -> segments[1]
  assert.strictEqual(findLiveSegmentForShotRow(tl.segments, edited, 0), tl.segments[0]);
  assert.strictEqual(findLiveSegmentForShotRow(tl.segments, edited, 1), tl.segments[1]);

  // Subtitles for Presentation Shot #1 (Кадър #2) start RIGHT on segments[1].outStart!
  const sched = buildShotLockedNarratorSchedule({
    segments: tl.segments,
    narratorStartSec: tl.narratorStartSec,
    totalAudioDurSec: realTtsDur,
    wordTimings,
    shotPlanRows: edited,
  });
  assert.equal(sched.alignedToShots, true);
  const firstPresCues = sched.wordCues.filter((c) => c.slotIndex === 0);
  assert.ok(firstPresCues.length > 0);
  assert.ok(
    firstPresCues[0].startSec >= tl.segments[1].outStart - 0.02 &&
      firstPresCues[0].startSec <= tl.segments[1].outStart + 0.2,
    `Presentation Shot #1 (Кадър #2) subtitle start (${firstPresCues[0].startSec}s) must lock to cut (${tl.segments[1].outStart}s)`,
  );

  // 24D: Short user trim on Row #0 (2.5s @ 1.0x when engine sound is 4.2s) caps carSoundSchedule.outEnd cleanly!
  let shortIntro = setShotPlanRowTrim(edited, 0, 1.0, 3.5);
  shortIntro = setShotPlanRowSpeed(shortIntro, 0, 1.0);
  const tlShort = buildAllClipsTimeline({
    clips: testClips,
    voiceConfig: DEFAULT_VOICE_MIX_CONFIG,
    carSoundConfig: engineCfg,
    ttsDurationSec: realTtsDur,
    outroEnabled: false,
    voiceoverText: joinShotPlanText(shortIntro),
    shotPlan: toEngineShotPlan(shortIntro, testClips),
    wordTimings,
  });
  assert.equal(tlShort.segments[0].outEnd, 2.5, "Short user trim on Row #0 must produce exact 2.5s cover");
  assert.equal(
    tlShort.carSoundSchedule!.outEnd,
    2.5,
    "carSoundSchedule.outEnd must cap cleanly at user's 2.5s Engine Intro cut!",
  );
  assert.equal(
    tlShort.narratorStartSec,
    2.54,
    "Narrator must start right at 2.54s (exact cut to Кадър #2)!",
  );

  // 24E: Unplanned opening car_sound video clip (even with carSoundConfig.enabled=false) STILL auto-creates
  // editable Row #0 so ShotPlan and Full Player stay 1:1 with zero hidden extra opening shots!
  const rawClipHealed = syncShotPlanEngineIntroRow(legacyRows, testClips, {
    ...DEFAULT_CAR_SOUND_CONFIG,
    enabled: false,
  });
  assert.equal(
    isEngineIntroRow(rawClipHealed[0]),
    true,
    "Unplanned opening car_sound video clip must auto-create Row #0 engine_intro",
  );
  assert.equal(rawClipHealed[0].clipIds[0], "clip_2");
  const rawClipEdited = setShotPlanRowTrim(rawClipHealed, 0, 2.0, 5.0);
  const tlRawClip = buildAllClipsTimeline({
    clips: testClips,
    voiceConfig: DEFAULT_VOICE_MIX_CONFIG,
    carSoundConfig: { ...DEFAULT_CAR_SOUND_CONFIG, enabled: false },
    ttsDurationSec: realTtsDur,
    outroEnabled: false,
    voiceoverText: joinShotPlanText(rawClipEdited),
    shotPlan: toEngineShotPlan(rawClipEdited, testClips),
    wordTimings,
  });
  assert.equal(
    tlRawClip.segments.length,
    rawClipEdited.length,
    "Raw car_sound video clip intro must stay 1:1 with shotPlan rows",
  );
  assert.equal(tlRawClip.segments[0].isEngineIntroCover, true);
  assert.equal(tlRawClip.segments[0].keepOriginalAudio, true, "Raw car_sound intro clip keeps its own engine audio");
  assert.equal(tlRawClip.segments[0].outEnd, 3.0);
  assert.equal(tlRawClip.narratorStartSec, 3.04);

  console.log("   ✔ Editable Engine Intro Row #1 (clip/trim/speed lock, raw car_sound clip sync, short-cap & zero-drift presentation) verified!");
}

testAutoPlanCoversWholeScript();
testUserForcedPlanWins();
testReorderAndEditText();
testEveryClipStillPlays();
testSpokenFeatureMatching();
testAlignTextToClipsAndAmbientSlowMo();
testCeramicBrakesAndPerDetailShotChanges();
testClipDuplicationForEveryDetail();
testPhotoStudioPerDetailAndDuplication();
testManualClipAndPerRowTrimLocks();
testNoDuplicateSentencesAndProperNarrativeOrder();
testHealPreviouslyDuplicatedAndScrambledScript();
testEveryShotTemplateMatchesItsOwnTagAndMidSentenceJoin();
testButterSmoothSlowMoAndFastMoTimelineLocks();
testPerShotNarrationWindowSlicing();
testButterSmoothServerFfmpegFilters();
testSpeechMatchedDefaultTrimWindows();
testShotPlanMarkedTrimsSurviveRealTtsWordExpansionAndEngineTags();
testNearEndTrimNeverResetsToZeroAndShot6StaysAtEnd();
testShotLockedNarratorSchedulePreventsOneShotAheadSubtitleDrift();
testNoUnmarkedOrSilentShotsInConfirmedShotPlan();
testNoHiddenSecondaryClipsAndEngineIntroPreservesRow1Subtitles();
testEngineIntroCoverLockShortShotPacingAndHyphenSafeSubtitles();
testEngineIntroEditableRowInShotPlanAndSync();
console.log("\nAll shot-plan tests passed.");
