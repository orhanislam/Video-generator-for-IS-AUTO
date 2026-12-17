import assert from "node:assert/strict";
import type { ClassifiedPhoto, PhotoShotTag, ScriptSegment, WordTiming } from "../../shared/types.js";
import { parseGeminiExactPhotoBatchResponse } from "../../shared/photo-shot-tags.js";
import {
  assignSynchronizedPhotosToSegments,
  buildClauseSyncedShotTimeline,
  buildEstimatedTimelineWordTimings,
  buildPreviewPhotoSyncPlan,
  clearManualTimelineOverrides,
  detectAllVisualFeaturesFromText,
  detectVisualFeatureFromText,
  inferShotTagFromBulgarianLabel,
  mergeClauseWithNextInSegment,
  normalizeClausePinKey,
  removeClauseFromSegment,
  setClauseBadgeOverrideInSegment,
  shiftClauseBoundaryInSegment,
  splitClauseInSegment,
  updateClauseTextInSegment,
} from "../../shared/script-sync.js";

function mkPhoto(
  id: string,
  index: number,
  shotTag: PhotoShotTag,
  extra?: Partial<ClassifiedPhoto>,
): ClassifiedPhoto {
  const zone = shotTag.startsWith("int_") ? "interior" : "exterior";
  return {
    id,
    url: `https://example.com/${id}.jpg`,
    index,
    zone,
    zoneConfidence: 0.96,
    zoneReason: extra?.zoneReason || "test",
    shotTag,
    environment: "outdoor_daylight",
    outdoorScore: 0.92,
    environmentReason: "test",
    ...extra,
  };
}

function mkWords(segId: string, zone: "exterior" | "interior", text: string, startAt = 0, secPerWord = 0.45): WordTiming[] {
  const tokens = text.trim().split(/\s+/).filter(Boolean);
  return tokens.map((word, idx) => ({
    word,
    start: Number((startAt + idx * secPerWord).toFixed(3)),
    end: Number((startAt + (idx + 1) * secPerWord - 0.03).toFixed(3)),
    zone,
    segmentId: segId,
  }));
}

function testPrecedenceAndAllAutomotiveDetailCategories() {
  console.log("1. Testing Bulgarian visual detail recognition & precedence bug fixes...");

  // Previously broken precedence cases:
  assert.equal(
    detectVisualFeatureFromText("задни LED стопове", "exterior").featureKey,
    "taillights",
    "LED стопове must match taillights (ext_taillight), NOT headlights!",
  );
  assert.equal(
    detectVisualFeatureFromText("LED стопове с динамични мигачи", "exterior").preferredTags[0],
    "ext_taillight",
  );
  assert.equal(
    detectVisualFeatureFromText("LED амбиентно осветление в салона", "interior").featureKey,
    "ambient",
    "LED амбиентно осветление must match ambient (int_ambient), NOT headlights!",
  );
  assert.equal(
    detectVisualFeatureFromText("панорамен MBUX Hyperscreen дисплей", "interior").featureKey,
    "screen_media",
    "панорамен MBUX Hyperscreen дисплей must match screen_media (int_screen_console), NOT roof!",
  );
  assert.equal(
    detectVisualFeatureFromText("климатроник отзад за пътниците", "interior").featureKey,
    "climate",
    "климатроник отзад must match climate (int_climate), NOT rear_ext!",
  );
  assert.equal(
    detectVisualFeatureFromText("отзад просторни седалки с ISOFIX", "interior").featureKey,
    "rear_seats",
    "отзад седалки must match rear_seats (int_rear_seats), NOT rear_ext!",
  );
  assert.equal(
    detectVisualFeatureFromText("спортен M пакет волан", "interior").featureKey,
    "cockpit",
    "M пакет волан must match cockpit (int_cockpit), NOT side_profile!",
  );
  assert.equal(
    detectVisualFeatureFromText("виртуален кокпит с километраж", "interior").featureKey,
    "gauges",
  );
  assert.equal(
    detectVisualFeatureFromText("агресивна предна част и предна броня", "exterior").featureKey,
    "front_ext",
  );
  assert.equal(
    detectVisualFeatureFromText("електрически багажник", "exterior").featureKey,
    "trunk",
  );
  assert.equal(
    detectVisualFeatureFromText("карбонови лайсни и алуминиеви педали", "interior").featureKey,
    "int_detail",
  );
  assert.equal(
    detectVisualFeatureFromText("електрически теглич", "exterior").featureKey,
    "ext_detail",
  );
  assert.equal(
    detectVisualFeatureFromText("керамично покритие на боята", "exterior").featureKey,
    null,
    "ceramic paint coating must NOT trigger brakes",
  );

  // Multi-feature detection from a single rich photo description:
  const allFeats = detectAllVisualFeaturesFromText(
    "Широк интериор с волан, дигитален километраж, Head-Up дисплей, Burmester озвучаване и амбиентно осветление",
    "interior",
  );
  const featKeys = new Set(allFeats.map((f) => f.featureKey));
  assert.ok(featKeys.has("cockpit"), "must detect cockpit");
  assert.ok(featKeys.has("gauges"), "must detect gauges");
  assert.ok(featKeys.has("head_up"), "must detect head_up");
  assert.ok(featKeys.has("door_audio_memory"), "must detect Burmester audio");
  assert.ok(featKeys.has("ambient"), "must detect ambient lighting");

  console.log("   ✔ All precedence fixes & multi-feature detection passed.");
}

function testEverySpokenDetailGetsItsExactMatchingPhoto() {
  console.log("2. Testing full 20+ detail gallery 1:1 spoken-detail -> photo matching...");

  const fullGallery: ClassifiedPhoto[] = [
    mkPhoto("p_front34", 0, "ext_front_34"),
    mkPhoto("p_front_hero", 1, "ext_front_hero"),
    mkPhoto("p_profile", 2, "ext_side_profile"),
    mkPhoto("p_rear", 3, "ext_rear"),
    mkPhoto("p_wheel", 4, "ext_wheel"),
    mkPhoto("p_brakes", 5, "ext_brakes", { exactBadgeBg: "ЕКСТЕРИОР • КЕРАМИЧНИ СПИРАЧКИ" }),
    mkPhoto("p_headlight", 6, "ext_headlight"),
    mkPhoto("p_taillight", 7, "ext_taillight"),
    mkPhoto("p_grille", 8, "ext_grille"),
    mkPhoto("p_mirror", 9, "ext_mirror"),
    mkPhoto("p_roof", 10, "ext_roof"),
    mkPhoto("p_engine", 11, "ext_engine"),
    mkPhoto("p_exhaust", 12, "ext_exhaust"),
    mkPhoto("p_cockpit", 13, "int_cockpit"),
    mkPhoto("p_gauges", 14, "int_gauges"),
    mkPhoto("p_hud", 15, "int_hud"),
    mkPhoto("p_screen", 16, "int_screen_console"),
    mkPhoto("p_360", 17, "int_camera_screen"),
    mkPhoto("p_gear", 18, "int_gear_climate"),
    mkPhoto("p_climate", 19, "int_climate"),
    mkPhoto("p_fseats", 20, "int_front_seats"),
    mkPhoto("p_rseats", 21, "int_rear_seats"),
    mkPhoto("p_door", 22, "int_door_panel"),
    mkPhoto("p_audio", 23, "int_audio", { exactBadgeBg: "ИНТЕРИОР • ОЗВУЧАВАНЕ BURMESTER" }),
    mkPhoto("p_ambient", 24, "int_ambient"),
    mkPhoto("p_sunroof", 25, "int_sunroof"),
    mkPhoto("p_trunk", 26, "int_trunk"),
    mkPhoto("p_keys", 27, "int_key_fob"),
  ];

  const segExt: ScriptSegment = {
    id: "seg_1",
    order: 0,
    label: "Екстериор",
    zone: "exterior",
    text: "Отвън впечатлява с матрични фарове, предна решетка, 21-цолови джанти и керамични спирачки, панорамен покрив, LED стопове и спортни ауспуси.",
    assignedPhotoIds: [],
    startSec: 0,
    endSec: 12,
  };
  const segInt: ScriptSegment = {
    id: "seg_2",
    order: 1,
    label: "Интериор",
    zone: "interior",
    text: "Вътре има кожени седалки с подгрев, спортен волан, дигитален километраж, Head-Up дисплей, 360-градусови камери, навигация, климатроник, скоростен лост, озвучаване Burmester, амбиентно осветление, задни седалки, просторен багажник и два ключа.",
    assignedPhotoIds: [],
    startSec: 12,
    endSec: 32,
  };
  const segSpecs: ScriptSegment = {
    id: "seg_3",
    order: 2,
    label: "Двигател и пробег",
    zone: "exterior",
    text: "Под капака работи мощен 4.0 V8 двигател, реален пробег 62 000 километра. Очаква ви в ИС АУТО Варна.",
    assignedPhotoIds: [],
    startSec: 32,
    endSec: 40,
  };

  const words: WordTiming[] = [
    ...mkWords("seg_1", "exterior", segExt.text, 0, 0.55),
    ...mkWords("seg_2", "interior", segInt.text, 12, 0.55),
    ...mkWords("seg_3", "exterior", segSpecs.text, 32, 0.45),
  ];

  const slots = buildClauseSyncedShotTimeline({ photos: fullGallery }, [segExt, segInt, segSpecs], words);

  const expectClausePhoto = (regex: RegExp, expectedPhotoId: string, desc: string) => {
    const slot = slots.find((s) => regex.test(s.spokenClause));
    assert.ok(slot, `Expected slot matching ${regex} (${desc})`);
    assert.equal(
      slot.photoId,
      expectedPhotoId,
      `Expected "${slot.spokenClause}" (${desc}) -> ${expectedPhotoId}, got ${slot.photoId} (${slot.shotTag})`,
    );
    assert.equal(slot.matchQuality, "exact", `Expected exact matchQuality for ${desc}`);
  };

  expectClausePhoto(/фарове/i, "p_headlight", "headlights");
  expectClausePhoto(/решетка/i, "p_grille", "grille");
  expectClausePhoto(/джанти/i, "p_wheel", "wheels");
  expectClausePhoto(/спирачки/i, "p_brakes", "ceramic brakes");
  expectClausePhoto(/панорамен покрив/i, "p_roof", "panoramic roof");
  expectClausePhoto(/LED стопове/i, "p_taillight", "LED taillights");
  expectClausePhoto(/ауспуси/i, "p_exhaust", "exhaust");
  expectClausePhoto(/кожени седалки/i, "p_fseats", "front seats");
  expectClausePhoto(/волан/i, "p_cockpit", "steering wheel");
  expectClausePhoto(/километраж/i, "p_gauges", "gauges");
  expectClausePhoto(/Head-Up/i, "p_hud", "HUD");
  expectClausePhoto(/360-градусови/i, "p_360", "360 cameras");
  expectClausePhoto(/навигация/i, "p_screen", "multimedia screen");
  expectClausePhoto(/климатроник/i, "p_climate", "climate control");
  expectClausePhoto(/скоростен лост/i, "p_gear", "gear shifter");
  expectClausePhoto(/Burmester/i, "p_audio", "Burmester audio");
  expectClausePhoto(/амбиентно/i, "p_ambient", "ambient lighting");
  expectClausePhoto(/задни седалки/i, "p_rseats", "rear seats");
  expectClausePhoto(/багажник/i, "p_trunk", "trunk");
  expectClausePhoto(/два ключа/i, "p_keys", "keys");
  expectClausePhoto(/двигател/i, "p_engine", "engine bay");
  expectClausePhoto(/пробег 62 000 километра/i, "p_gauges", "mileage odometer -> gauges photo");

  console.log(`   ✔ All 22 spoken exterior & interior details matched their exact photo 1:1 (${slots.length} slots)!`);
}

function testRecencyDoesNotJumpToUnrelatedRearOrTrunk() {
  console.log("3. Testing regression: recency penalty NEVER jumps to rear/trunk when no macro close-up exists...");

  // Car has front 3/4 + rear exterior, and cockpit + trunk interior (NO macro headlight / NO macro climate photo)
  const limitedPhotos: ClassifiedPhoto[] = [
    mkPhoto("p_front34", 0, "ext_front_34"),
    mkPhoto("p_rear", 1, "ext_rear"),
    mkPhoto("p_cockpit", 2, "int_cockpit"),
    mkPhoto("p_trunk", 3, "int_trunk"),
    mkPhoto("p_keys", 4, "int_key_fob"),
  ];

  const segExt: ScriptSegment = {
    id: "seg_e",
    order: 0,
    label: "Екстериор",
    zone: "exterior",
    text: "Представяме ви този уникален BMW X5. Впечатлява с матрични LED фарове.",
    assignedPhotoIds: [],
    startSec: 0,
    endSec: 6,
  };
  const segInt: ScriptSegment = {
    id: "seg_i",
    order: 1,
    label: "Интериор",
    zone: "interior",
    text: "Вътре има спортен волан, четиризонов климатроник и Head-Up дисплей.",
    assignedPhotoIds: [],
    startSec: 6,
    endSec: 12,
  };

  const words = [
    ...mkWords("seg_e", "exterior", segExt.text, 0, 0.5),
    ...mkWords("seg_i", "interior", segInt.text, 6, 0.55),
  ];

  const slots = buildClauseSyncedShotTimeline({ photos: limitedPhotos }, [segExt, segInt], words);
  const headlightSlot = slots.find((s) => /фарове/i.test(s.spokenClause));
  assert.ok(headlightSlot, "Expected headlights slot");
  assert.equal(
    headlightSlot.photoId,
    "p_front34",
    `Headlights without macro photo MUST stay on front 3/4 (p_front34), NEVER jump to unused rear (${headlightSlot.photoId})!`,
  );

  const climateSlot = slots.find((s) => /климатроник/i.test(s.spokenClause));
  assert.ok(climateSlot, "Expected climate slot");
  assert.equal(
    climateSlot.photoId,
    "p_cockpit",
    `Climate without macro photo MUST stay on cockpit (p_cockpit), NEVER jump to unused trunk/keys (${climateSlot.photoId})!`,
  );

  const hudSlot = slots.find((s) => /Head-Up/i.test(s.spokenClause));
  assert.ok(hudSlot, "Expected HUD slot");
  assert.equal(
    hudSlot.photoId,
    "p_cockpit",
    `HUD without macro photo MUST stay on cockpit (p_cockpit), NEVER jump to unused trunk/keys (${hudSlot.photoId})!`,
  );

  console.log("   ✔ Anti-conflict & preferred-tier scoring blocked rear/trunk/keys hijacks 100%.");
}

function testCrossZoneDualFeaturesAndMultiDetailPhotoMetadata() {
  console.log("4. Testing cross-zone panoramic roof / trunk & multi-feature Gemini photo metadata...");

  const photos: ClassifiedPhoto[] = [
    mkPhoto("p_front", 0, "ext_front_34"),
    mkPhoto("p_ext_roof", 1, "ext_roof", { exactBadgeBg: "ЕКСТЕРИОР • ПАНОРАМЕН ПОКРИВ" }),
    mkPhoto("p_cockpit", 2, "int_cockpit", {
      visualDescriptionBg: "Волан, дигитален километраж и голям мултимедиен екран",
      secondaryShotTags: ["int_gauges", "int_screen_console"],
      visibleFeaturesBg: ["дигитален километраж", "мултимедия и навигация"],
      visionVerified: true,
    }),
    mkPhoto("p_door_burmester", 3, "int_door_panel", {
      visualDescriptionBg: "Кора на врата с бутони памет, колонка Burmester и синьо амбиентно осветление",
      secondaryShotTags: ["int_audio", "int_ambient"],
      visibleFeaturesBg: ["озвучаване Burmester", "амбиентно осветление", "памет на седалките"],
      visionVerified: true,
    }),
    mkPhoto("p_rear_seats", 4, "int_rear_seats"),
  ];

  // Interior segment mentions "панорамен покрив" when ONLY ext_roof exists, plus "Burmester" & "амбиентно осветление" visible on p_door_burmester
  const seg: ScriptSegment = {
    id: "seg_int_multi",
    order: 0,
    label: "Интериор",
    zone: "interior",
    text: "Вътре има панорамен покрив, озвучаване Burmester и амбиентно осветление.",
    assignedPhotoIds: [],
    startSec: 0,
    endSec: 7,
  };
  const words = mkWords("seg_int_multi", "interior", seg.text, 0, 0.55);
  const slots = buildClauseSyncedShotTimeline({ photos }, [seg], words);

  const roofSlot = slots.find((s) => /панорамен покрив/i.test(s.spokenClause));
  assert.ok(roofSlot, "Expected panoramic roof slot");
  assert.equal(
    roofSlot.photoId,
    "p_ext_roof",
    `Cross-zone panoramic roof must find ext_roof photo when int_sunroof is absent, got ${roofSlot.photoId}`,
  );

  const audioSlot = slots.find((s) => /Burmester/i.test(s.spokenClause));
  assert.ok(audioSlot, "Expected Burmester slot");
  assert.equal(
    audioSlot.photoId,
    "p_door_burmester",
    `Multi-feature visibleFeaturesBg/secondaryShotTags must match Burmester onto p_door_burmester, got ${audioSlot.photoId}`,
  );

  const ambientSlot = slots.find((s) => /амбиентно/i.test(s.spokenClause));
  assert.ok(ambientSlot, "Expected ambient slot");
  assert.equal(
    ambientSlot.photoId,
    "p_door_burmester",
    `Multi-feature visibleFeaturesBg/secondaryShotTags must match ambient onto p_door_burmester, got ${ambientSlot.photoId}`,
  );

  console.log("   ✔ Cross-zone dual features & multi-detail Gemini metadata matched accurately.");
}

function testPunctuationFreeSplittingManualPinsAndPreviewPlan() {
  console.log("5. Testing punctuation-free detail splitting, manual photo pins, preview plan & Gemini parser...");

  const photos: ClassifiedPhoto[] = [
    mkPhoto("p_front", 0, "ext_front_34"),
    mkPhoto("p_wheel", 1, "ext_wheel"),
    mkPhoto("p_brakes", 2, "ext_brakes"),
    mkPhoto("p_headlight", 3, "ext_headlight"),
    mkPhoto("p_cockpit", 4, "int_cockpit"),
    mkPhoto("p_gauges", 5, "int_gauges"),
  ];

  // Punctuation-free consecutive details + empty wordTimings (preview mode!)
  const segNoPunct: ScriptSegment = {
    id: "seg_nopunct",
    order: 0,
    label: "Без запетаи",
    zone: "exterior",
    text: "20-цолови джанти керамични спирачки матрични фарове",
    assignedPhotoIds: [],
  };

  const previewSlots = buildPreviewPhotoSyncPlan({ photos }, [segNoPunct]);
  assert.ok(previewSlots.length >= 3, `Expected >=3 split detail slots without commas, got ${previewSlots.length}`);
  assert.equal(previewSlots[0].photoId, "p_wheel");
  assert.equal(previewSlots[1].photoId, "p_brakes");
  assert.equal(previewSlots[2].photoId, "p_headlight");

  // Manual user pin override must force chosen photo 1:1
  const pinKey = previewSlots[1].clausePinKey || normalizeClausePinKey(previewSlots[1].spokenClause);
  const pinnedSeg: ScriptSegment = {
    ...segNoPunct,
    clausePhotoOverrides: {
      [pinKey]: "p_front",
    },
  };
  const pinnedSlots = buildPreviewPhotoSyncPlan({ photos }, [pinnedSeg]);
  assert.equal(pinnedSlots[1].photoId, "p_front", "Manual pin override must lock slot to p_front");
  assert.equal(pinnedSlots[1].matchQuality, "manual");

  // assignSynchronizedPhotosToSegments keeps strict zone compliance while ordering by spoken details
  const syncedSegs = assignSynchronizedPhotosToSegments({ photos }, [segNoPunct]);
  assert.ok(syncedSegs[0].assignedPhotoIds.includes("p_wheel"));
  assert.ok(syncedSegs[0].assignedPhotoIds.includes("p_brakes"));
  assert.ok(syncedSegs[0].assignedPhotoIds.includes("p_headlight"));

  // inferShotTagFromBulgarianLabel maps edited user badges to exact shotTag & zone
  assert.deepEqual(inferShotTagFromBulgarianLabel("Керамични спирачки", "exterior"), {
    zone: "exterior",
    shotTag: "ext_brakes",
  });
  assert.deepEqual(inferShotTagFromBulgarianLabel("360° Камера", "exterior"), {
    zone: "interior",
    shotTag: "int_camera_screen",
  });
  assert.deepEqual(inferShotTagFromBulgarianLabel("Преден 3/4 изглед", "exterior"), {
    zone: "exterior",
    shotTag: "ext_front_34",
  });

  // parseGeminiExactPhotoBatchResponse preserves secondaryShotTags & visibleFeaturesBg
  const parsedGemini = parseGeminiExactPhotoBatchResponse(
    JSON.stringify([
      {
        index: 0,
        visual_description_bg: "Врата на Mercedes с колонка Burmester и синьо амбиентно осветление",
        zone: "interior",
        shotTag: "int_door_panel",
        exactBadgeBg: "Врата и бутони памет",
        secondaryShotTags: ["int_audio", "int_ambient"],
        visibleFeaturesBg: ["озвучаване Burmester", "амбиентно осветление"],
      },
    ]),
    1,
  );
  assert.equal(parsedGemini.length, 1);
  assert.deepEqual(parsedGemini[0].secondaryShotTags, ["int_audio", "int_ambient"]);
  assert.deepEqual(parsedGemini[0].visibleFeaturesBg, [
    "озвучаване Burmester",
    "амбиентно осветление",
  ]);

  console.log("   ✔ Punctuation-free splitting, manual pins, label inference, and Gemini parser all passed!");
}

function testInteractiveTimelineManualEditingControls() {
  console.log("6. Testing interactive Photo Studio timeline edits (split, merge, cut shifts, badges, inline text)...");
  const photos: ClassifiedPhoto[] = [
    mkPhoto("p_front", 0, "ext_front_34"),
    mkPhoto("p_wheel", 1, "ext_wheel"),
    mkPhoto("p_brakes", 2, "ext_brakes"),
    mkPhoto("p_headlight", 3, "ext_headlight"),
    mkPhoto("p_cockpit", 4, "int_cockpit"),
    mkPhoto("p_hud", 5, "int_hud"),
  ];

  const baseSeg: ScriptSegment = {
    id: "seg_edit",
    order: 0,
    label: "Екстериор",
    zone: "exterior",
    text: "Отвън впечатлява с 21-цолови джанти и керамични спирачки, а отпред светят матрични фарове.",
    assignedPhotoIds: [],
  };

  const baseSlots = buildPreviewPhotoSyncPlan({ photos }, [baseSeg]);
  assert.ok(baseSlots.length >= 3, `Expected >=3 timeline slots, got ${baseSlots.length}`);

  // 6a. Manual cut-boundary shift moves transition smoothly with zero gap/overlap and clamps >= 0.35s
  const cutKey = baseSlots[0].clausePinKey!;
  const origCut = baseSlots[0].endSec;
  const shiftedSeg = shiftClauseBoundaryInSegment(baseSeg, cutKey, 0.45);
  const shiftedSlots = buildPreviewPhotoSyncPlan({ photos }, [shiftedSeg]);
  assert.ok(
    shiftedSlots[0].endSec > origCut + 0.1,
    `Expected boundary shift to move endSec later (orig=${origCut}, shifted=${shiftedSlots[0].endSec})`,
  );
  assert.equal(
    shiftedSlots[0].endSec,
    shiftedSlots[1].startSec,
    "Shifted cut boundary must remain 100% contiguous with zero gap/overlap",
  );
  assert.ok(
    shiftedSlots[1].endSec - shiftedSlots[1].startSec >= 0.34,
    "Neighbor shot duration must never drop below minimum clamp",
  );

  // Also works identically with real TTS wordTimings!
  const realSeg: ScriptSegment = { ...shiftedSeg, startSec: 0, endSec: 6.0, durationSec: 6.0 };
  const realWords = buildEstimatedTimelineWordTimings([realSeg]);
  const realShiftedSlots = buildClauseSyncedShotTimeline({ photos }, [realSeg], realWords);
  assert.equal(
    realShiftedSlots[0].endSec,
    realShiftedSlots[1].startSec,
    "Real TTS timeline with manual boundary shift must remain gapless",
  );
  assert.ok(
    typeof realShiftedSlots[0].endShiftSec === "number" && realShiftedSlots[0].endShiftSec > 0,
    "Real TTS timeline must report active endShiftSec",
  );

  // 6b. Manual split divides 1 slot into 2 independently pinnable shots, and merge cleanly restores it
  const targetSlot = baseSlots[0];
  assert.equal(targetSlot.splitEligible, true);
  const splitSeg = splitClauseInSegment(baseSeg, targetSlot.clausePinKey!, targetSlot.wordCount || 3);
  const splitSlots = buildPreviewPhotoSyncPlan({ photos }, [splitSeg]);
  assert.equal(
    splitSlots.length,
    baseSlots.length + 1,
    `Expected forced split to add +1 shot (${baseSlots.length} -> ${splitSlots.length})`,
  );
  assert.equal(
    splitSlots[0].forcedSplitParentKey,
    splitSlots[1].forcedSplitParentKey,
    "Split halves must share forcedSplitParentKey so merge cleanly un-splits them",
  );

  // Pin each half of the split to a different photo
  const pinnedSplitSeg: ScriptSegment = {
    ...splitSeg,
    clausePhotoOverrides: {
      [splitSlots[0].clausePinKey!]: "p_front",
      [splitSlots[1].clausePinKey!]: "p_hud",
    },
  };
  const pinnedSplitSlots = buildPreviewPhotoSyncPlan({ photos }, [pinnedSplitSeg]);
  assert.equal(pinnedSplitSlots[0].photoId, "p_front");
  assert.equal(pinnedSplitSlots[1].photoId, "p_hud");

  // Merging the two split halves restores original shot count cleanly
  const unsplitSeg = mergeClauseWithNextInSegment(
    splitSeg,
    splitSlots[0].clausePinKey!,
    splitSlots[0].forcedSplitParentKey,
    splitSlots[1].forcedSplitParentKey,
  );
  const unsplitSlots = buildPreviewPhotoSyncPlan({ photos }, [unsplitSeg]);
  assert.equal(unsplitSlots.length, baseSlots.length, "Merging forced-split halves must restore original count");

  // Merging two normal adjacent slots combines them into 1 continuous shot
  const mergedNormalSeg = mergeClauseWithNextInSegment(baseSeg, baseSlots[0].clausePinKey!);
  const mergedNormalSlots = buildPreviewPhotoSyncPlan({ photos }, [mergedNormalSeg]);
  assert.equal(
    mergedNormalSlots.length,
    baseSlots.length - 1,
    "Merging two adjacent slots must reduce shot count by 1",
  );

  // 6c. Per-slot custom HUD badge override + inline clause text edit preserving manual pin & badge
  const slot1Key = baseSlots[1].clausePinKey!;
  const pinnedAndBadgedSeg = setClauseBadgeOverrideInSegment(
    {
      ...baseSeg,
      clausePhotoOverrides: { [slot1Key]: "p_brakes" },
    },
    slot1Key,
    "Карбон-керамика AMG",
  );
  const badgedSlots = buildPreviewPhotoSyncPlan({ photos }, [pinnedAndBadgedSeg]);
  assert.equal(badgedSlots[1].customBadgeBg, "Карбон-керамика AMG");

  const editedTextSeg = updateClauseTextInSegment(
    pinnedAndBadgedSeg,
    baseSlots[1].spokenClause,
    "спортни карбонови спирачки",
  );
  assert.ok(editedTextSeg.text.includes("спортни карбонови спирачки"));
  const editedSlots = buildPreviewPhotoSyncPlan({ photos }, [editedTextSeg]);
  const editedMatch = editedSlots.find((s) => s.spokenClause.includes("карбонови спирачки"));
  assert.ok(editedMatch, "Edited clause must appear in timeline");
  assert.equal(editedMatch!.photoId, "p_brakes", "Manual photo pin must survive inline clause text edit");
  assert.equal(editedMatch!.customBadgeBg, "Карбон-керамика AMG", "Custom badge must survive inline clause text edit");

  // 6d. Removing an unwanted clause removes it cleanly from segment text
  const removedSeg = removeClauseFromSegment(baseSeg, baseSlots[1].spokenClause);
  assert.ok(!removedSeg.text.includes(baseSlots[1].spokenClause));
  assert.ok(removedSeg.text.includes("матрични фарове"));

  // 6e. Clear all manual overrides resets back to AI auto-sync
  const cleared = clearManualTimelineOverrides([pinnedAndBadgedSeg]);
  assert.equal(cleared[0].clausePhotoOverrides, undefined);
  assert.equal(cleared[0].clauseBadgeOverrides, undefined);
  assert.equal(cleared[0].clauseEndShiftSec, undefined);
  assert.equal(cleared[0].clauseForcedSplits, undefined);
  assert.equal(cleared[0].clauseMergedWithNext, undefined);

  // 6f. Audio-scaled preview timeline & estimated word timings match exact voice duration
  const scaledSlots = buildPreviewPhotoSyncPlan({ photos }, [baseSeg], 12.5);
  const scaledWords = buildEstimatedTimelineWordTimings([baseSeg], 12.5);
  assert.equal(scaledSlots[scaledSlots.length - 1].endSec, 12.5);
  assert.ok(scaledWords.length >= 10);
  assert.ok(Math.abs(scaledWords[scaledWords.length - 1].end - 12.5) < 0.05);

  console.log("   ✔ Split, merge, cut shifts, per-slot HUD badges, inline text edits & scaled preview all passed!");
}

testPrecedenceAndAllAutomotiveDetailCategories();
testEverySpokenDetailGetsItsExactMatchingPhoto();
testRecencyDoesNotJumpToUnrelatedRearOrTrunk();
testCrossZoneDualFeaturesAndMultiDetailPhotoMetadata();
testPunctuationFreeSplittingManualPinsAndPreviewPlan();
testInteractiveTimelineManualEditingControls();
console.log("\n✅ ALL PHOTO STUDIO DETAIL-TO-PHOTO SYNC TESTS PASSED!");
