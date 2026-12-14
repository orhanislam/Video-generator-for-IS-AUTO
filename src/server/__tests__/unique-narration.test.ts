import assert from "node:assert/strict";
import {
  buildClipShotLabelsBg,
  extractListingFacts,
} from "../../shared/listing-facts.js";
import {
  buildBulgarianScriptWithMeta,
  buildGeminiBulgarianScriptPrompt,
} from "../../shared/script-sync.js";

const DESCRIPTION = `🔥 BMW 320d xDrive 🔥
Първи собственик, пълна сервизна история в BMW сервиз, всички фактури налични.
Автомобилът е с нови гуми Michelin и сменени предни накладки и дискове.
Салонът е гаражиран, непушач, без забележки по кожата на седалките.
Двигателят работи безупречно, без разход на масло.
Лизинг! За повече информация се обадете на 0899 266 666.
Цена 25 900 EUR, възможен бартер. www.isauto.net`;

function makeCar(description: string, id = "t_car") {
  return {
    id,
    title: "BMW 320d xDrive",
    priceText: "25 900 EUR",
    priceEur: 25900,
    vatNote: "",
    description,
    specs: {
      make: "BMW",
      model: "320d",
      year: 2019,
      fuel: "Дизел",
      powerHp: 190,
      displacementCc: 1995,
      transmission: "Автоматична",
      bodyType: "Седан",
      mileageKm: 118000,
      color: "Черен",
      euroStandard: "Euro 6",
      city: "Варна",
    },
    extras: [],
    exteriorExtras: ["LED фарове", "алуминиеви джанти 18"],
    interiorExtras: ["кожен салон", "подгрев на седалките"],
    photos: [],
  };
}

function main() {
  console.log("=== Unique narration from listing description + clips ===");

  const facts = extractListingFacts(DESCRIPTION);
  const joined = facts.map((f) => f.text).join(" | ");
  assert.ok(facts.length >= 3, `expected >=3 facts, got: ${joined}`);
  assert.ok(facts.some((f) => /собственик/i.test(f.text)), "owner/history fact missing");
  assert.ok(facts.some((f) => /гуми/i.test(f.text)), "tyres fact missing");
  assert.ok(!/0899|www|isauto\.net|EUR|бартер|лизинг|🔥/i.test(joined), `noise leaked: ${joined}`);

  const car = makeCar(DESCRIPTION);
  const withDesc = buildBulgarianScriptWithMeta(car, "dynamic_reel", { variantSeed: 42 });
  const allText = withDesc.segments.map((s) => s.text).join(" ");
  assert.ok(
    /собственик|гуми|сервиз|гаражиран|непушач|масло|накладки/i.test(allText),
    `no description fact in narration: ${allText}`,
  );
  assert.ok(!/0899 266 666.*0899/.test(allText));

  // Different descriptions → different narration, even with the same seed
  const other = buildBulgarianScriptWithMeta(
    makeCar("Редки екстри: спортно окачване M, нов ангренаж сменен миналия месец, един собственик от Германия."),
    "dynamic_reel",
    { variantSeed: 42 },
  );
  assert.notEqual(
    other.segments.map((s) => s.text).join(" "),
    allText,
    "different descriptions must give different narration",
  );

  // Default (unseeded) generation depends on the clips shown in the video
  const a = buildBulgarianScriptWithMeta(car, "dynamic_reel", {
    clipShotTags: ["ext_front_34", "ext_wheel", "ext_headlight", "int_cockpit"],
  });
  const b = buildBulgarianScriptWithMeta(car, "dynamic_reel", {
    clipShotTags: ["ext_rear", "ext_exhaust", "int_hud", "int_front_seats"],
  });
  assert.notEqual(a.hookMeta.seed, b.hookMeta.seed, "clip content must change the seed");
  // Deterministic for the very same inputs
  const a2 = buildBulgarianScriptWithMeta(car, "dynamic_reel", {
    clipShotTags: ["ext_front_34", "ext_wheel", "ext_headlight", "int_cockpit"],
  });
  assert.equal(
    a.segments.map((s) => s.text).join("|"),
    a2.segments.map((s) => s.text).join("|"),
  );

  // Gemini prompt receives description facts + ordered clip content + nonce
  const labels = buildClipShotLabelsBg([
    { shotTag: "ext_front_34" },
    { shotTag: "int_hud" },
    { included: false, shotTag: "ext_rear" },
  ]);
  assert.equal(labels.length, 2);
  const prompt = buildGeminiBulgarianScriptPrompt(car, "dynamic_reel", "ъгъл", undefined, undefined, labels);
  assert.ok(prompt.includes("Първи собственик"), "prompt must carry the description");
  assert.ok(prompt.includes(labels[0]) && prompt.includes(labels[1]), "prompt must list clip shots");
  assert.ok(!/0899 266 666|www\.isauto/.test(prompt.split("ПРАВИЛА ЗА УНИКАЛНОСТ")[0].split("Пълно описание")[1] || ""));
  assert.ok(/уникален/i.test(prompt));
  assert.ok(/БМВ/.test(prompt) && /забранени/.test(prompt), "prompt must forbid cyrillic brand names");
  assert.ok(/не прехвърляй факт/i.test(prompt), "prompt must forbid mixing facts between items");

  console.log("✅ unique-narration-from-description-and-clips: all assertions passed");
}

main();
