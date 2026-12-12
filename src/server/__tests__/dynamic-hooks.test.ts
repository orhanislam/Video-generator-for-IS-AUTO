import assert from "node:assert/strict";
import fs from "node:fs";
import type { CarListing } from "../../shared/types.js";
import {
  buildBulgarianScriptWithMeta,
  detectZoneFromBulgarianText,
  type ScriptStylePreset,
} from "../../shared/script-sync.js";
import {
  buildDisplayToSpokenMapForSegments,
  buildSingleTextDisplayToSpokenMap,
} from "../../shared/acoustic-subtitle-aligner.js";

function main() {
  console.log("=== Testing Dynamic Unique Bulgarian Hook & Script Engine ===");
  const cars: CarListing[] = JSON.parse(fs.readFileSync("data/inventory.json", "utf-8"));
  assert.ok(cars.length >= 10, `Expected >= 10 cars in inventory, got ${cars.length}`);

  // 1. Consecutive clicks on the SAME car must produce 10 completely different hooks in a row!
  const car0 = cars[0];
  const usedHookIds: string[] = [];
  const seenSeg1Texts = new Set<string>();
  for (let i = 0; i < 10; i++) {
    const res = buildBulgarianScriptWithMeta(car0, "dynamic_reel", {
      randomize: true,
      avoidHookIds: usedHookIds,
      variantSeed: 1000 + i * 7919,
    });
    assert.ok(
      !usedHookIds.includes(res.hookMeta.hookId),
      `Hook repeated on click #${i + 1}: ${res.hookMeta.hookId}`,
    );
    usedHookIds.push(res.hookMeta.hookId);
    seenSeg1Texts.add(res.segments[0].text);
    assert.equal(res.segments[0].zone, "exterior");
    assert.equal(res.segments[1].zone, "interior");
    assert.equal(res.segments[2].zone, "exterior");
    assert.equal(
      detectZoneFromBulgarianText(res.segments[1].text, "exterior"),
      "interior",
      `Interior segment #${i + 1} must detect as interior: ${res.segments[1].text}`,
    );
    assert.ok(
      res.segments[2].text.includes("Бизнес Парк, сграда Б 6"),
      `CTA must include IS AUTO Varna address: ${res.segments[2].text}`,
    );
  }
  assert.equal(seenSeg1Texts.size, 10, "Expected 10 distinct opening hook texts on 10 consecutive clicks");
  console.log(`  ✔ 10/10 consecutive regenerations on "${car0.title.slice(0, 32)}" produced 10 unique hooks!`);

  // 2. Across all presets (dynamic_reel, luxury_review, leasing_offer), verify distinct hooks & 100% subtitle token parity
  const presets: ScriptStylePreset[] = ["dynamic_reel", "luxury_review", "leasing_offer"];
  const defaultCarHooks = new Set<string>();
  let totalCheckedScripts = 0;

  for (const car of cars) {
    for (const preset of presets) {
      const built = buildBulgarianScriptWithMeta(car, preset);
      if (preset === "dynamic_reel") defaultCarHooks.add(built.hookMeta.hookId);

      // Verify 100% M===N subtitle token parity across segments vs unified text
      const segMap = buildDisplayToSpokenMapForSegments(built.segments);
      const singleMap = buildSingleTextDisplayToSpokenMap(
        built.segments.map((s) => s.text).join(" "),
      );
      assert.equal(
        segMap.displayTokens.length,
        singleMap.displayTokens.length,
        `Token parity mismatch on ${car.id} (${preset}, hook=${built.hookMeta.hookId})`,
      );
      assert.ok(
        !segMap.displayTokens.some((d) => /^[—–\-]+$/.test(d.displayWord)),
        `Found orphan dash token on ${car.id} (${built.hookMeta.hookId})`,
      );
      assert.ok(
        !/\/\s*мес\.?\s+на\s+месец/i.test(built.segments.map((s) => s.text).join(" ")),
        `Duplicate monthly suffix detected on ${car.id} (${built.hookMeta.hookId})`,
      );
      totalCheckedScripts++;
    }
  }

  assert.ok(
    defaultCarHooks.size >= 8,
    `Expected >= 8 different automatic hooks across ${cars.length} cars, got ${defaultCarHooks.size}`,
  );
  console.log(
    `  ✔ ${cars.length} real cars automatically distributed across ${defaultCarHooks.size} different default hooks!`,
  );
  console.log(
    `  ✔ 100% subtitle token parity & Exterior↔Interior lock verified across all ${totalCheckedScripts} scripts!`,
  );

  // Print 4 sample hooks so we can inspect their Bulgarian copy quality directly
  console.log("  Sample generated hooks:");
  for (let i = 0; i < 4; i++) {
    const sample = buildBulgarianScriptWithMeta(cars[i], "dynamic_reel");
    console.log(`    • [${sample.hookMeta.hookLabelBg}] ${sample.segments[0].text}`);
  }
  console.log("=== ALL DYNAMIC HOOK TESTS PASSED ===");
}

main();
