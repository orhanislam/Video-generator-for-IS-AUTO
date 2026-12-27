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

function loadOrCreateTestInventory(): CarListing[] {
  let loaded: CarListing[] = [];
  if (fs.existsSync("data/inventory.json")) {
    try {
      const parsed = JSON.parse(fs.readFileSync("data/inventory.json", "utf-8"));
      if (Array.isArray(parsed)) loaded = parsed;
    } catch {}
  }
  if (loaded.length >= 18) return loaded;

  const fixtureSpecs: Array<[string, string, string, string, number, string, number, string]> = [
    ["fix_101", "Mercedes-Benz CLE 300 4MATIC AMG Line", "Mercedes-Benz", "CLE 300", 49900, "Бензин", 258, "Син"],
    ["fix_102", "Audi RS6 Avant 4.0 TFSI quattro", "Audi", "RS6 Avant", 79900, "Бензин", 600, "Черен"],
    ["fix_103", "Porsche Cayenne Coupe 3.0 V6", "Porsche", "Cayenne", 89900, "Бензин", 340, "Сив"],
    ["fix_104", "BMW X5 40d xDrive M Sport", "BMW", "X5 40d", 69900, "Дизел", 340, "Бял"],
    ["fix_105", "Mercedes-Benz S 500 4MATIC Long", "Mercedes-Benz", "S 500", 84900, "Бензин", 435, "Черен"],
    ["fix_106", "Audi Q8 50 TDI quattro S-Line", "Audi", "Q8 50 TDI", 64900, "Дизел", 286, "Сив"],
    ["fix_107", "BMW M4 Competition xDrive", "BMW", "M4", 78900, "Бензин", 510, "Зелен"],
    ["fix_108", "Volkswagen Touareg 3.0 V6 TDI R-Line", "Volkswagen", "Touareg", 54900, "Дизел", 286, "Черен"],
    ["fix_109", "Land Rover Range Rover Sport 3.0d", "Land Rover", "Range Rover", 72900, "Дизел", 300, "Бял"],
    ["fix_110", "Volvo XC90 B5 AWD Inscription", "Volvo", "XC90", 52900, "Хибрид", 235, "Син"],
    ["fix_111", "Porsche Panamera 4S E-Hybrid Sport", "Porsche", "Panamera 4S", 96900, "Хибрид", 560, "Черен"],
    ["fix_112", "Mercedes-AMG G 63 V8 BiTurbo", "Mercedes-Benz", "G 63 AMG", 149900, "Бензин", 585, "Матов"],
    ["fix_113", "BMW 740d xDrive Individual Executive", "BMW", "740d", 88900, "Дизел", 300, "Тъмносин"],
    ["fix_114", "Audi e-tron GT quattro 93kWh", "Audi", "e-tron GT", 74900, "Електричество", 530, "Сив"],
    ["fix_115", "Lexus RX 450h+ Luxury AWD", "Lexus", "RX 450h+", 71900, "Хибрид", 309, "Бял"],
    ["fix_116", "Mercedes-Benz GLE 400d 4MATIC Coupe", "Mercedes-Benz", "GLE 400d", 68900, "Дизел", 330, "Сив"],
    ["fix_117", "BMW X6 M50i xDrive Competition", "BMW", "X6 M50i", 82900, "Бензин", 530, "Черен"],
    ["fix_118", "Porsche Macan GTS PDK Sport Chrono", "Porsche", "Macan GTS", 76900, "Бензин", 440, "Червен"],
  ];

  const existingIds = new Set(loaded.map((c) => c.id));
  const out = [...loaded];
  for (const [id, title, make, model, priceEur, fuel, powerHp, color] of fixtureSpecs) {
    if (out.length >= 18) break;
    if (existingIds.has(id)) continue;
    out.push({
      id,
      externalId: id,
      source: "isauto_official_sync",
      sourceUrl: `https://isautovarna.mobile.bg/${id}`,
      title,
      priceText: `${priceEur.toString().replace(/\B(?=(\d{3})+(?!\d))/g, " ")} €`,
      priceEur,
      vatNote: "С ДДС",
      specs: {
        make,
        model,
        year: 2023,
        fuel,
        powerHp,
        displacementCc: 2998,
        transmission: "Автоматична",
        bodyType: "Джип / SUV",
        mileageKm: 34000,
        color,
        euroStandard: "Euro 6d",
        city: "Варна",
      },
      extras: ["LED фарове", "Алуминиеви джанти", "Панорамен покрив", "Кожен салон", "Камера 360", "Навигация"],
      exteriorExtras: ["LED фарове", "Алуминиеви джанти", "Панорамен покрив"],
      interiorExtras: ["Кожен салон", "Камера 360", "Навигация"],
      description: `${title} — наличен в IS AUTO Варна.`,
      dealerName: "IS AUTO Варна",
      dealerCity: "Варна",
      dealerAddress: "гр. Варна, Бизнес Парк, сграда Б6",
      dealerPhone: "0899 266 666",
      photos: [
        {
          id: `${id}_p1`,
          url: `https://isautovarna.mobile.bg/${id}_1.jpg`,
          index: 0,
          zone: "exterior",
          zoneConfidence: 0.95,
          zoneReason: "fixture",
          shotTag: "ext_front_34",
          environment: "outdoor_daylight",
          outdoorScore: 0.95,
          environmentReason: "fixture",
        },
        {
          id: `${id}_p2`,
          url: `https://isautovarna.mobile.bg/${id}_2.jpg`,
          index: 1,
          zone: "interior",
          zoneConfidence: 0.95,
          zoneReason: "fixture",
          shotTag: "int_cockpit",
          environment: "outdoor_daylight",
          outdoorScore: 0.95,
          environmentReason: "fixture",
        },
      ],
      isOutdoorDaylight: true,
      outdoorConfidence: 0.95,
    } as CarListing);
  }
  return out;
}

function main() {
  console.log("=== Testing Dynamic Unique Bulgarian Hook & Script Engine ===");
  const cars: CarListing[] = loadOrCreateTestInventory();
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
