import assert from "node:assert/strict";
import {
  buildAllClipsTimeline,
  DEFAULT_CAR_SOUND_CONFIG,
  DEFAULT_VOICE_MIX_CONFIG,
  type ClipOpticalSummary,
} from "../../shared/clip-director-engine";
import {
  assignClipToShotRow,
  buildAutoShotPlan,
  isShotPlanInSync,
  joinShotPlanText,
  moveShotPlanRow,
  toEngineShotPlan,
} from "../../shared/shot-plan";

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

testAutoPlanCoversWholeScript();
testUserForcedPlanWins();
testReorderAndEditText();
testEveryClipStillPlays();
console.log("\nAll shot-plan tests passed.");
