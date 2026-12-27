import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { calculateCarLeasingQuote } from "../../shared/leasing-calculator.js";
import {
  normalizeBulgarianCarTextForStudioTts,
  splitSpokenTextForGeminiTts,
} from "../../shared/bulgarian-tts-normalizer.js";
import { buildDisplayToSpokenMapForSegments } from "../../shared/acoustic-subtitle-aligner.js";
import {
  buildClauseSyncedShotTimeline,
  buildDeterministicBulgarianScript,
  categorizeExtras,
} from "../../shared/script-sync.js";
import type { CarListing, ScriptSegment, WordTiming } from "../../shared/types.js";

async function runTests() {
  // 1. Exact benchmark from uploaded Excel calculator: Калкулатор_(new).xlsm
  // Input L22=33480 (wVAT=1, final price without additional VAT) -> Zpayment=6696, Principal=26784, G30=637.18948743303235
  const excelBench = calculateCarLeasingQuote({
    priceEur: 33480,
    priceText: "33 480 €",
    vatNote: "Освободен от ДДС",
  });
  assert.equal(excelBench.vatMode, "vat_exempt");
  assert.equal(excelBench.downPaymentExactEur, 6696);
  assert.equal(excelBench.financedPrincipalEur, 26784);
  assert.ok(
    Math.abs(excelBench.monthlyInstallmentExactEur - 637.19) < 0.01,
    `Expected Excel G30=637.19, got ${excelBench.monthlyInstallmentExactEur}`,
  );
  console.log("✔ Test 1 passed: 1:1 parity with Калкулатор_(new).xlsm (33 480 € -> 6 696 € down, 637.19 €/mo)");

  // 2. Excl VAT listing (Mercedes CLE 300: 49 900 € Без ДДС):
  // First add +20% VAT -> 59 880 € с ДДС, then 20% down payment = 11 976 €, principal = 47 904 €, monthly = 1 139.63 € (1 140 €)
  const cleQuote = calculateCarLeasingQuote({
    priceEur: 49900,
    priceText: "49 900 €",
    vatNote: "Без ДДС",
  });
  assert.equal(cleQuote.vatMode, "excl_vat");
  assert.equal(cleQuote.grossPriceEur, 59880);
  assert.equal(cleQuote.downPaymentExactEur, 11976);
  assert.equal(cleQuote.downPaymentRoundedEur, 11976);
  assert.equal(cleQuote.financedPrincipalEur, 47904);
  assert.ok(Math.abs(cleQuote.monthlyInstallmentExactEur - 1139.63) < 0.01);
  assert.equal(cleQuote.monthlyInstallmentRoundedEur, 1140);
  assert.equal(cleQuote.downPaymentValueText, "11 976 €");
  assert.equal(cleQuote.monthlyValueText, "1 140 € / мес.");
  assert.equal(cleQuote.priceBadgeText, "49 900 € БЕЗ ДДС");
  assert.ok(!cleQuote.downPaymentValueText.includes("ДДС"));
  assert.ok(!cleQuote.monthlyValueText.includes("ДДС"));
  console.log("✔ Test 2 passed: Без ДДС (+20% ДДС = 59 880 € -> 20% down = 11 976 €, 1 140 €/mo, zero 'с ДДС' on installments)");

  // 3. VAT exempt listings ("Освободен от ДДС" and "Не се начислява ДДС" -> "ОСВОБОДЕН ОТ ДДС" next to price)
  const tacomaQuote = calculateCarLeasingQuote({
    priceEur: 29900,
    priceText: "29 900 €",
    vatNote: "Освободен от ДДС",
  });
  assert.equal(tacomaQuote.vatMode, "vat_exempt");
  assert.equal(tacomaQuote.grossPriceEur, 29900);
  assert.equal(tacomaQuote.downPaymentRoundedEur, 5980);
  assert.equal(tacomaQuote.financedPrincipalEur, 23920);
  assert.equal(tacomaQuote.monthlyInstallmentRoundedEur, 569);
  assert.equal(tacomaQuote.downPaymentValueText, "5 980 €");
  assert.equal(tacomaQuote.monthlyValueText, "569 € / мес.");
  assert.equal(tacomaQuote.priceBadgeText, "29 900 € ОСВОБОДЕН ОТ ДДС");

  const g63Exempt = calculateCarLeasingQuote({
    priceEur: 139900,
    priceText: "139 900 €",
    vatNote: "Не се начислява ДДС",
  });
  assert.equal(g63Exempt.vatMode, "vat_exempt");
  assert.equal(g63Exempt.priceBadgeText, "139 900 € ОСВОБОДЕН ОТ ДДС");
  assert.equal(g63Exempt.vatStatusLabel, "Освободен от ДДС");
  assert.equal(g63Exempt.downPaymentValueText, "27 980 €");
  assert.ok(!g63Exempt.monthlyValueText.includes("ДДС"));
  console.log("✔ Test 3 passed: Не се начислява ДДС / Освободен от ДДС -> price badge shows ОСВОБОДЕН ОТ ДДС");

  // 4. Incl VAT listings ("С ДДС" & "Цената е с включен ДДС")
  const inclVatQuote = calculateCarLeasingQuote({
    priceEur: 59880,
    priceText: "59 880 €",
    vatNote: "С ДДС",
  });
  assert.equal(inclVatQuote.vatMode, "incl_vat");
  assert.equal(inclVatQuote.grossPriceEur, 59880);
  assert.equal(inclVatQuote.downPaymentExactEur, 11976);
  assert.equal(inclVatQuote.monthlyInstallmentRoundedEur, 1140);
  assert.equal(inclVatQuote.priceBadgeText, "59 880 € С ДДС");
  assert.equal(inclVatQuote.downPaymentValueText, "11 976 €");
  assert.equal(inclVatQuote.monthlyValueText, "1 140 € / мес.");

  const inclFullPhrase = calculateCarLeasingQuote({
    priceEur: 59880,
    priceText: "59 880 €",
    vatNote: "Цената е с включен ДДС",
  });
  assert.equal(inclFullPhrase.vatMode, "incl_vat");
  assert.equal(inclFullPhrase.priceBadgeText, "59 880 € С ДДС");
  console.log("✔ Test 4 passed: С ДДС & 'Цената е с включен ДДС' parity verified (zero 'с ДДС' on installments)");

  // 5. Phonetic & Subtitle Aligner parity for "20%" and "ДДС"
  const spokenSample = cleQuote.spokenOfferSentence;
  const fullNorm = normalizeBulgarianCarTextForStudioTts(spokenSample);
  assert.ok(fullNorm.includes("двадесет процента"), `Expected 'двадесет процента' in: ${fullNorm}`);
  assert.ok(fullNorm.includes("Де Де Се"), `Expected 'Де Де Се' in: ${fullNorm}`);

  const segMock: ScriptSegment[] = [
    { id: "s1", order: 0, label: "test", zone: "exterior", text: spokenSample, assignedPhotoIds: [] },
  ];
  const map = buildDisplayToSpokenMapForSegments(segMock);
  const fullCleanWords = fullNorm
    .toLowerCase()
    .replace(/[.,;:!?…—–\-"«»()]/g, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  const mapCleanWords = map.flatSpokenTokens.map((t) => t.clean.toLowerCase());
  assert.deepEqual(mapCleanWords, fullCleanWords);
  console.log("✔ Test 5 passed: 1:1 spoken token parity for '20%' and 'ДДС' subtitle alignment");

  const mkPhoto = (
    id: string,
    index: number,
    zone: "exterior" | "interior",
    shotTag: NonNullable<CarListing["photos"][number]["shotTag"]>,
  ): CarListing["photos"][number] => ({
    id,
    url: `https://isautovarna.mobile.bg/photos/${id}.jpg`,
    index,
    zone,
    zoneConfidence: 0.96,
    zoneReason: "fixture",
    shotTag,
    featureScores: { [shotTag]: 0.94 },
    environment: "outdoor_daylight",
    outdoorScore: 0.92,
    environmentReason: "fixture",
  });
  const mkCar = (
    id: string,
    title: string,
    make: string,
    model: string,
    priceEur: number,
    vatNote = "С ДДС",
  ): CarListing =>
    ({
      id,
      externalId: id,
      source: "isauto_official_sync",
      sourceUrl: `https://isautovarna.mobile.bg/${id}`,
      title,
      priceText: `${priceEur.toString().replace(/\B(?=(\d{3})+(?!\d))/g, " ")} €`,
      priceEur,
      vatNote,
      specs: {
        make,
        model,
        year: 2024,
        fuel: "Бензин",
        powerHp: 258,
        displacementCc: 1999,
        transmission: "Автоматична",
        bodyType: "Купе",
        mileageKm: 28000,
        color: "Син",
        euroStandard: "Euro 6d",
        city: "Варна",
      },
      extras: [
        "4Matic",
        "Алуминиеви джанти",
        "LED фарове",
        "Външни огледала с подгряване",
        "Отопляем волан",
        "Камера 360",
        "Навигация",
        "Амбиентно осветление",
        "Кожен салон",
      ],
      exteriorExtras: ["4Matic", "Алуминиеви джанти", "LED фарове", "Външни огледала с подгряване"],
      interiorExtras: ["Отопляем волан", "Камера 360", "Навигация", "Амбиентно осветление"],
      description: `${title} в перфектно състояние, IS AUTO Варна.`,
      dealerName: "IS AUTO Варна",
      dealerCity: "Варна",
      dealerAddress: "гр. Варна, Бизнес парк сграда Б6",
      dealerPhone: "+359 899 123 456",
      photos: [
        mkPhoto(`${id}_front`, 0, "exterior", "ext_front_34"),
        mkPhoto(`${id}_side`, 1, "exterior", "ext_side_profile"),
        mkPhoto(`${id}_wheel`, 2, "exterior", "ext_wheel"),
        mkPhoto(`${id}_cockpit`, 3, "interior", "int_cockpit"),
        mkPhoto(`${id}_cam360`, 4, "interior", "int_camera_screen"),
        mkPhoto(`${id}_seats`, 5, "interior", "int_front_seats"),
      ],
      isOutdoorDaylight: true,
      outdoorConfidence: 0.94,
    }) as CarListing;

  const defaultFixtures: CarListing[] = [
    mkCar("isauto_1030", "Mercedes-Benz CLE 300 4MATIC", "Mercedes-Benz", "CLE 300", 49900),
    mkCar("isauto_1046", "Porsche Cayenne Coupe 3.0 V6", "Porsche", "Cayenne", 89900),
    mkCar("isauto_1050", "Audi RS6 Avant 4.0 TFSI", "Audi", "RS6", 79900, "Без ДДС"),
    mkCar("isauto_1051", "BMW M4 Competition xDrive", "BMW", "M4", 84900),
    mkCar("isauto_1052", "Mercedes-AMG GT 63 S", "Mercedes-Benz", "AMG GT", 149900),
    mkCar("isauto_1053", "BMW X5 40d M Sport", "BMW", "X5", 69900),
  ];

  // 6. Zero-leak extras categorization on all inventory.json cars (or deterministic 6-car fixture when data/inventory.json is absent)
  const invPath = path.resolve(process.cwd(), "data/inventory.json");
  let inventory: CarListing[];
  try {
    const invRaw = await fs.readFile(invPath, "utf-8");
    const parsed = JSON.parse(invRaw) as CarListing[];
    inventory = Array.isArray(parsed) && parsed.length > 0 ? parsed : defaultFixtures;
    if (inventory.length < 6) {
      const seen = new Set(inventory.map((c) => c.id));
      for (const fc of defaultFixtures) {
        if (!seen.has(fc.id)) inventory.push(fc);
        if (inventory.length >= 6) break;
      }
    }
  } catch {
    inventory = defaultFixtures;
  }
  assert.ok(inventory.length >= 6, "Expected inventory.json cars");

  for (const car of inventory) {
    const clean = categorizeExtras([
      ...(car.extras || []),
      ...(car.exteriorExtras || []),
      ...(car.interiorExtras || []),
    ]);
    for (const ex of clean.exteriorExtras) {
      if (/външни\s+огледала/i.test(ex)) continue;
      assert.ok(
        !/navi|навигац|dsg|\bавтомат\b|android|infinity|floor\s*mats|стелки|седалк|климат|интериор|амбиент|бордови|тахометър|поставки\s+за\s+чаши|педали/i.test(
          ex,
        ),
        `Car ${car.id} exteriorExtra "${ex}" should NOT be in exteriorExtras!`,
      );
    }
    for (const ix of clean.interiorExtras) {
      assert.ok(
        !/външни\s+огледала|задно\s+стъкло|измиване\s+на\s+предното|задна\s+чистачка|автоматично\s+включване\s+на\s+фаровете/i.test(
          ix,
        ),
        `Car ${car.id} interiorExtra "${ix}" should NOT be in interiorExtras!`,
      );
    }

    const scriptSegs = buildDeterministicBulgarianScript(car, "dynamic_reel");
    assert.equal(scriptSegs[0].zone, "exterior");
    assert.equal(scriptSegs[1].zone, "interior");
    assert.equal(scriptSegs[2].zone, "exterior");
    const carQuote = calculateCarLeasingQuote(car);
    if (carQuote.hasPrice) {
      const validOfferTexts = carQuote.spokenOfferVariants?.length
        ? carQuote.spokenOfferVariants
        : [carQuote.spokenOfferSentence];
      assert.ok(
        validOfferTexts.some((v) => scriptSegs[2].text.includes(v)),
        `Expected closing script for ${car.id} to include one of the calculated 20% leasing variants, got: "${scriptSegs[2].text}"`,
      );
    }
  }
  console.log(`✔ Test 6 passed: Zero exterior/interior extra leaks verified across all ${inventory.length} cars`);

  // 7. Clause-level visual zone switch & shotTag matching in buildClauseSyncedShotTimeline
  const sampleCar = inventory.find((c) => c.photos.some((p) => p.zone === "interior"))!;
  const mixedSegs: ScriptSegment[] = [
    {
      id: "seg_mix",
      order: 0,
      label: "Mixed Test",
      zone: "exterior",
      text: "Отвън впечатлява с алуминиеви джанти и спортен профил. Влизаме вътре в интериора при волана, таблото и седалките.",
      assignedPhotoIds: sampleCar.photos.filter((p) => p.zone === "exterior").map((p) => p.id),
      startSec: 0,
      endSec: 8,
    },
  ];
  const fakeWords: WordTiming[] = mixedSegs[0].text.split(/\s+/).map((w, i, arr) => ({
    word: w,
    start: Number(((i / arr.length) * 7.8).toFixed(3)),
    end: Number((((i + 1) / arr.length) * 7.8).toFixed(3)),
    zone: "exterior",
    segmentId: "seg_mix",
  }));

  const timeline = buildClauseSyncedShotTimeline(sampleCar, mixedSegs, fakeWords);
  assert.ok(timeline.length >= 2, `Expected >=2 clause shots, got ${timeline.length}`);
  assert.equal(timeline[0].zone, "exterior");
  assert.ok(
    timeline.some((s) => s.zone === "interior"),
    "Expected interior speech clause inside segment to trigger interior photo!",
  );
  console.log("✔ Test 7 passed: Clause-level Exterior <-> Interior synchronization verified");

  // 8. Full-script Gemini TTS chunking preserves 100% of every word through ending ("сграда Бе шест!")
  const fullScriptSegs = buildDeterministicBulgarianScript(sampleCar, "dynamic_reel");
  const fullNormalized = normalizeBulgarianCarTextForStudioTts(
    fullScriptSegs.map((s) => s.text).join(" "),
  );
  assert.ok(fullNormalized.length > 400, `Expected full normalized script > 400 chars, got ${fullNormalized.length}`);
  const geminiChunks = splitSpokenTextForGeminiTts(fullNormalized, 340);
  assert.ok(geminiChunks.length >= 2, `Expected >=2 Gemini TTS chunks, got ${geminiChunks.length}`);
  for (const chunk of geminiChunks) {
    assert.ok(chunk.length <= 350, `Expected chunk <=350 chars, got ${chunk.length}: ${chunk}`);
  }
  const origWords = fullNormalized.trim().split(/\s+/);
  const chunkWords = geminiChunks.join(" ").trim().split(/\s+/);
  assert.deepEqual(
    chunkWords,
    origWords,
    "Expected splitSpokenTextForGeminiTts to preserve 100% of words in exact order without tail loss",
  );
  assert.ok(
    geminiChunks[geminiChunks.length - 1].includes("Бе шест"),
    `Expected final Gemini TTS chunk to include end address ("Бе шест"), got: ${geminiChunks[geminiChunks.length - 1]}`,
  );
  console.log("✔ Test 8 passed: Full-script Gemini TTS chunking preserves 100% of words through ending");

  // 9. Granular spoken feature -> exact CLIP photo matching ("джанти" -> ext_wheel, "волан" -> int_cockpit, "камера" -> int_screen_console)
  const cleCar =
    inventory.find((c) => c.id === "isauto_1030") ??
    mkCar("isauto_1030", "Mercedes-Benz CLE 300 4MATIC", "Mercedes-Benz", "CLE 300", 49900);
  const cayenneCar =
    inventory.find((c) => c.id === "isauto_1046") ??
    mkCar("isauto_1046", "Porsche Cayenne Coupe 3.0 V6", "Porsche", "Cayenne", 89900);
  assert.ok(cleCar, "Expected isauto_1030 in inventory or fixture");
  assert.ok(cayenneCar, "Expected isauto_1046 in inventory or fixture");

  const cleWheelPhoto = cleCar.photos.find((p) => p.shotTag === "ext_wheel");
  const cayenneWheelPhoto = cayenneCar.photos.find((p) => p.shotTag === "ext_wheel");
  assert.ok(cleWheelPhoto, "Expected isauto_1030 to have ext_wheel photo");
  assert.ok(cayenneWheelPhoto, "Expected isauto_1046 to have ext_wheel photo");
  assert.ok(
    Boolean(
      cleWheelPhoto.localCachePath?.includes("117d34303c15335909b9") ||
        (cleWheelPhoto.url?.includes(".jpg") && (cleWheelPhoto.featureScores?.ext_wheel ?? 1) > 0.7),
    ),
    `Expected verified CLE wheel photo in localCachePath or url, got ${cleWheelPhoto.localCachePath || cleWheelPhoto.url}`,
  );

  const featureSegs: ScriptSegment[] = [
    {
      id: "seg_ext_feat",
      order: 0,
      label: "Екстериор детайли",
      zone: "exterior",
      text: "Отвън впечатлява с 4Matic, алуминиеви джанти, LED фарове.",
      assignedPhotoIds: [],
      startSec: 0,
      endSec: 6.4,
    },
    {
      id: "seg_int_feat",
      order: 1,
      label: "Интериор детайли",
      zone: "interior",
      text: "Вътре има отопляем волан и камера 360.",
      assignedPhotoIds: [],
      startSec: 6.4,
      endSec: 11.2,
    },
  ];

  // Construct deterministic ~0.8s/word timing aligned cleanly to comma/sentence boundaries
  const extTokens = featureSegs[0].text.split(/\s+/);
  const intTokens = featureSegs[1].text.split(/\s+/);
  const featureWords: WordTiming[] = [
    ...extTokens.map((w, i) => ({
      word: w,
      start: Number((i * 0.78).toFixed(3)),
      end: Number(((i + 1) * 0.78 - 0.04).toFixed(3)),
      zone: "exterior" as const,
      segmentId: "seg_ext_feat",
    })),
    ...intTokens.map((w, i) => ({
      word: w,
      start: Number((6.4 + i * 0.65).toFixed(3)),
      end: Number((6.4 + (i + 1) * 0.65 - 0.04).toFixed(3)),
      zone: "interior" as const,
      segmentId: "seg_int_feat",
    })),
  ];

  const cleTimeline = buildClauseSyncedShotTimeline(cleCar, featureSegs, featureWords);
  const cleWheelSlot = cleTimeline.find((s) => /джант/i.test(s.spokenClause));
  assert.ok(cleWheelSlot, "Expected dedicated spoken clause slot for 'алуминиеви джанти'");
  assert.equal(
    cleWheelSlot.shotTag,
    "ext_wheel",
    `Expected ext_wheel when speaking джанти, got ${cleWheelSlot.shotTag} (${cleWheelSlot.photoId})`,
  );
  assert.equal(
    cleWheelSlot.photoId,
    cleWheelPhoto.id,
    "Expected CLE 'джанти' slot to pick the exact AMG wheel photo rather than ext_mirror",
  );

  // Split interior clause naturally at "и" / comma to verify both cockpit and screen lookup
  const intSplitSegs: ScriptSegment[] = [
    {
      id: "seg_int_cockpit",
      order: 0,
      label: "Волан",
      zone: "interior",
      text: "Разполагате с отопляем волан, камера 360.",
      assignedPhotoIds: [],
      startSec: 0,
      endSec: 4.8,
    },
  ];
  const intSplitWords: WordTiming[] = intSplitSegs[0].text.split(/\s+/).map((w, i) => ({
    word: w,
    start: Number((i * 0.78).toFixed(3)),
    end: Number(((i + 1) * 0.78 - 0.04).toFixed(3)),
    zone: "interior" as const,
    segmentId: "seg_int_cockpit",
  }));

  const cleIntTimeline = buildClauseSyncedShotTimeline(cleCar, intSplitSegs, intSplitWords);
  const cleCockpitSlot = cleIntTimeline.find((s) => /волан/i.test(s.spokenClause));
  assert.ok(cleCockpitSlot, "Expected 'волан' clause slot on CLE");
  assert.equal(cleCockpitSlot.shotTag, "int_cockpit");

  const cayenneTimeline = buildClauseSyncedShotTimeline(cayenneCar, intSplitSegs, intSplitWords);
  const cayenneCameraSlot = cayenneTimeline.find((s) => /камера/i.test(s.spokenClause));
  assert.ok(cayenneCameraSlot, "Expected 'камера' clause slot on Cayenne");
  assert.ok(
    cayenneCameraSlot.shotTag === "int_camera_screen" ||
      cayenneCameraSlot.shotTag === "int_screen_console",
    `Expected int_camera_screen or int_screen_console for 'камера 360', got ${cayenneCameraSlot.shotTag}`,
  );

  console.log("✔ Test 9 passed: Granular spoken feature -> photo matching ('джанти' -> ext_wheel, 'волан' -> int_cockpit, 'камера' -> int_screen_console) verified");
}

runTests().catch((err) => {
  console.error("❌ Test failed:", err);
  process.exit(1);
});
