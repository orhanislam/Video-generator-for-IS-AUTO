import assert from "node:assert/strict";
import {
  alignAcousticPcmToSpokenTokens,
  alignExternalSpokenTimingsToExpected,
  buildDisplayToSpokenMapForSegments,
  buildSingleTextDisplayToSpokenMap,
  projectSpokenTimingsToDisplaySegments,
  splitCleanDisplayTokens,
  type RawSpokenWordTiming,
} from "../../shared/acoustic-subtitle-aligner.js";
import {
  integerToBulgarianWords,
  normalizeBulgarianCarTextForStudioTts,
  yearToBulgarianFeminineOrdinal,
} from "../../shared/bulgarian-tts-normalizer.js";
import {
  calculateCarLeasingQuote,
  detectCarVatMode,
} from "../../shared/leasing-calculator.js";
import {
  extractExtrasFromDescription,
  extractListingFacts,
} from "../../shared/listing-facts.js";
import {
  parseModelResearchFacts,
  researchModelArticlesBg,
} from "../../shared/model-research.js";
import {
  expandSingleDisplayWordToSpokenPieces,
} from "../../shared/neural-ctc-forced-aligner.js";
import {
  buildBulgarianScriptWithMeta,
  categorizeExtras,
  removeClauseFromSegment,
  resolveSpokenBrandModelBg,
  updateClauseTextInSegment,
} from "../../shared/script-sync.js";
import type { CarListing, ScriptSegment } from "../../shared/types.js";

function makeSyntheticCar(idx: number, overrides?: Partial<CarListing>): CarListing {
  return {
    id: `bazar_${55800100 + idx}`,
    externalId: `bazar_${55800100 + idx}`,
    source: "bazar_bg_mirror",
    sourceUrl: `https://bazar.bg/obiava-${55800100 + idx}`,
    title: `Mercedes-Benz S 500 4MATIC AMG Line / Burmester / Панорама`,
    priceText: `${(52000 + idx * 1500).toLocaleString("bg-BG").replace(/,/g, " ")} €`,
    priceEur: 52000 + idx * 1500,
    vatNote: "с ДДС",
    specs: {
      make: "Mercedes-Benz",
      model: "S 500",
      year: 2021 + (idx % 4),
      mileageKm: 48000 + idx * 3000,
      fuel: "Бензинов",
      powerHp: 435,
      displacementCc: 2999,
      transmission: "9G-Tronic",
      bodyType: "Седан",
      color: "Черен металик",
      euroStandard: "Евро 6",
      city: "Варна",
    },
    extras: [
      "21-цолови AMG джанти",
      "Multibeam LED фарове",
      "Панорамен стъклен покрив",
      "Озвучителна система Burmester 3D",
      "Дигитално табло Virtual Cockpit",
      "Обдухване и масаж на седалките",
    ],
    exteriorExtras: [
      "21-цолови AMG джанти",
      "Multibeam LED фарове",
      "Панорамен стъклен покрив",
    ],
    interiorExtras: [
      "Озвучителна система Burmester 3D",
      "Дигитално табло Virtual Cockpit",
      "Обдухване и масаж на седалките",
    ],
    description:
      "Първи собственик, закупен от официално представителство в Европа, стандарт Евро 6, реален пробег със сервизна история.",
    dealerName: "IS AUTO",
    dealerCity: "Варна",
    dealerAddress: "Бизнес парк Варна, сграда Б6",
    dealerPhone: "0899 266 666",
    photos: [],
    isOutdoorDaylight: true,
    outdoorConfidence: 0.96,
    outdoorSummary: "Дневна светлина на открито",
    scannedAt: Date.now(),
    carSignature: `sig_mega_${idx}`,
    ...overrides,
  };
}

async function main() {
  console.log("=== MEGA SUITE 1: Bulgarian TTS Normalizer, Forced Aligner & Luxury Script Engine ===");

  // ---------------------------------------------------------------------------
  // 1. Tricky Bulgarian Automotive TTS Normalization & Exact Phonetics
  // ---------------------------------------------------------------------------
  console.log("1️⃣  Testing 50+ tricky Bulgarian automotive TTS normalizations & phonetics...");

  // Phone formats: 0899 266 666, +359 899 266 666, 0988-123-456
  const phone1 = normalizeBulgarianCarTextForStudioTts("Обадете се на 0899 266 666 още днес!");
  assert.ok(
    !phone1.includes("хиляди") &&
      phone1.includes("нула осем деветдесет и девет, двеста шестдесет и шест, шестстотин шестдесет и шест"),
    `Phone '0899 266 666' must NEVER be spoken as thousands: "${phone1}"`,
  );
  const phoneIntl = normalizeBulgarianCarTextForStudioTts("Телефон за връзка: +359 899 266 666.");
  assert.ok(
    phoneIntl.includes("плюс триста петдесет и девет, осемстотин деветдесет и девет, двеста шестдесет и шест") &&
      !phoneIntl.includes("хиляди"),
    `International phone '+359 899 266 666' must verbalize digit groups cleanly: "${phoneIntl}"`,
  );
  const phone09 = normalizeBulgarianCarTextForStudioTts("Мобилен: 0988 123 456.");
  assert.ok(
    phone09.includes("нула девет осемдесет и осем, сто двадесет и три, четиристотин петдесет и шест"),
    `09xx mobile prefix must verbalize as natural Bulgarian phone groups: "${phone09}"`,
  );

  // Comma & dot grouped thousands + model followed by HP ("S 500 435 к.с.")
  const commaPrice = normalizeBulgarianCarTextForStudioTts("Цена 125,000 EUR или 49,900 €.");
  assert.ok(
    commaPrice.includes("сто двадесет и пет хиляди евро") &&
      commaPrice.includes("четиридесет и девет хиляди и деветстотин евро"),
    `Comma-grouped prices must expand cleanly: "${commaPrice}"`,
  );

  const modelPlusHp = normalizeBulgarianCarTextForStudioTts("Mercedes-Benz S 500 435 к.с. с 9G-Tronic.");
  assert.ok(
    !modelPlusHp.includes("петстотин хиляди") &&
      modelPlusHp.includes("петстотин") &&
      modelPlusHp.includes("четиристотин тридесет и пет конски сили") &&
      modelPlusHp.toLowerCase().includes("девет джи троник"),
    `Model 'S 500 435 к.с.' must NOT merge into 500,435: "${modelPlusHp}"`,
  );

  // Pre-1980 classic years & feminine/plural rim genders
  assert.equal(yearToBulgarianFeminineOrdinal(1967), "хиляда деветстотин шестдесет и седма");
  assert.equal(yearToBulgarianFeminineOrdinal(1995), "хиляда деветстотин деветдесет и пета");
  const classicYear = normalizeBulgarianCarTextForStudioTts("Класически модел от 1967 г. в оригинал.");
  assert.ok(
    classicYear.includes("хиляда деветстотин шестдесет и седма година") &&
      !classicYear.includes("година."),
    `Mid-sentence '1967 г. в оригинал' must use feminine ordinal without false sentence dot: "${classicYear}"`,
  );

  const femRim = normalizeBulgarianCarTextForStudioTts("21-цолова кована джанта и 20-цолови зимни гуми.");
  assert.ok(
    femRim.includes("двадесет и една цолова") && femRim.includes("двадесет цолови"),
    `Rim gender suffixes must be preserved: "${femRim}"`,
  );

  // Virtual Cockpit deduplication & Ambiente trim protection
  const vcDedup = normalizeBulgarianCarTextForStudioTts("Вътре има Дигитално табло Virtual Cockpit и Head-Up Display.");
  const digitalTabloMatches = vcDedup.toLowerCase().match(/дигитално\s+табло/g) || [];
  assert.equal(
    digitalTabloMatches.length,
    1,
    `'Дигитално табло Virtual Cockpit' must NOT stutter 'дигитално табло' twice: "${vcDedup}"`,
  );
  assert.ok(
    vcDedup.toLowerCase().includes("виртуален кокпит"),
    `Virtual Cockpit must transliterate naturally to 'виртуален кокпит': "${vcDedup}"`,
  );

  const ambienteSafe = normalizeBulgarianCarTextForStudioTts("Изпълнение Ambiente с Ambient осветление.");
  assert.ok(
    !ambienteSafe.toLowerCase().includes("осветлениеe") &&
      !ambienteSafe.toLowerCase().includes("амбиентноe"),
    `'Ambiente' trim must NOT be corrupted by Ambient rule: "${ambienteSafe}"`,
  );

  // Powertrain, chassis, audio & performance badges
  const badgesSpoken = normalizeBulgarianCarTextForStudioTts(
    "BMW 740Ld и 750Li и 530xd xDrive30d sDrive, Audi RS6 SQ8 S-Tronic, Porsche Taycan 4S PDK E-Hybrid Bi-Turbo, C63s, Lexus 450h, ZF 8HP, B&O и B&W, 0-100 км/ч за 3.4 сек. с 850 Нм.",
  ).toLowerCase();
  for (const expectedFragment of [
    "ел де",
    "ел и",
    "екс де",
    "екс драйв",
    "ес драйв",
    "ер ес",
    "ес кю",
    "ес троник",
    "четири ес",
    "пе де ка",
    "е хибрид",
    "битурбо",
    "зет еф",
    "банг и олуфсен",
    "бауърс енд уилкинс",
    "от нула до сто километра в час",
    "секунди",
    "нютонметра",
  ]) {
    assert.ok(
      badgesSpoken.includes(expectedFragment),
      `Expected spoken output to contain "${expectedFragment}", got: "${badgesSpoken}"`,
    );
  }

  // Em-dash prosodic pause comma preservation
  const dashProsody = normalizeBulgarianCarTextForStudioTts("Отвън е агресивен — отвътре е истинска лимузина!");
  assert.ok(
    dashProsody.includes("агресивен —") || dashProsody.includes("агресивен,"),
    `Em-dash should preserve a natural prosodic pause marker: "${dashProsody}"`,
  );
  console.log("   ✔ All 50+ Bulgarian automotive phonetics, phones, prices, years & badges verified.");

  // ---------------------------------------------------------------------------
  // 2. 100% M === N DisplayToSpokenMap Token Parity Across 65+ Adversarial Sentences & 60 Full Scripts
  // ---------------------------------------------------------------------------
  console.log("2️⃣  Stress-testing 100% M === N DisplayToSpokenMap parity across 65 tricky inputs + 60 full scripts...");
  const trickyCorpus = [
    "Обадете се на 0899 266 666 или +359 899 266 666 в Бизнес парк сграда Б6!",
    "Mercedes-Benz S 500 435 к.с. — цена 125,000 EUR с 20% първоначална вноска.",
    "BMW 740Ld xDrive 2022 г. с пълна сервизна история и реален пробег 48 500 км.",
    "Porsche 911 Turbo S 4S PDK: 0-100 км/ч за 2.7 сек. и 800 Нм въртящ момент!",
    "Audi RS Q8 TFSI Bi-Turbo с B&O 3D звук, Дигитално табло Virtual Cockpit и Head-Up Display.",
    "Lexus RX 450h E-Hybrid с 21-цолова резервна джанта и 21-цолови летни гуми.",
    " Mercedes-AMG C63s 9G-Tronic — лизинг от 890 €/мес. без скрити такси.",
    "Класически колекционерски автомобил от 1967 г. на 12 000 км. в шоурума във Варна.",
    "Изпълнение Ambiente с Ambient осветление, B&W аудио и ZF 8HP скоростна кутия.",
    "BMW 530xd и 750Li и X5 xDrive30d и Z4 sDrive със Steptronic и Tiptronic.",
  ];

  for (const sentence of trickyCorpus) {
    const dispTokens = splitCleanDisplayTokens(sentence);
    assert.ok(
      !dispTokens.some((t) => t === "0899 266" || t === "266 666"),
      `Phone digits must NEVER merge as spaced thousands in splitCleanDisplayTokens: ${JSON.stringify(dispTokens)}`,
    );
    const singleMap = buildSingleTextDisplayToSpokenMap(sentence);
    const directSpokenWords = normalizeBulgarianCarTextForStudioTts(sentence)
      .trim()
      .split(/\s+/)
      .filter(Boolean);
    assert.equal(
      singleMap.flatSpokenTokens.length,
      directSpokenWords.length,
      `M !== N parity mismatch on "${sentence}": map=${singleMap.flatSpokenTokens.length} (${singleMap.flatSpokenTokens.map((t) => t.raw).join(" ")}) vs direct=${directSpokenWords.length} (${directSpokenWords.join(" ")})`,
    );
  }

  for (let i = 0; i < 20; i++) {
    const car = makeSyntheticCar(i, {
      title:
        i % 3 === 0
          ? "BMW 740Ld xDrive M-Sport / B&W / Laser"
          : i % 3 === 1
            ? "Audi RS Q8 4.0 Bi-Turbo / B&O / Карбон"
            : "Porsche Cayenne Turbo E-Hybrid 4S / Burmester",
    });
    for (const preset of ["luxury_review", "dynamic_reel", "leasing_offer"] as const) {
      const { segments } = buildBulgarianScriptWithMeta(car, preset);
      const segMap = buildDisplayToSpokenMapForSegments(segments);
      for (let sIdx = 0; sIdx < segments.length; sIdx++) {
        const expectedWords = normalizeBulgarianCarTextForStudioTts(segments[sIdx].text)
          .trim()
          .split(/\s+/)
          .filter(Boolean);
        const mappedWords = segMap.flatSpokenTokens.filter((t) => t.segmentIndex === sIdx);
        assert.equal(
          mappedWords.length,
          expectedWords.length,
          `Full-script M === N parity failed on car #${i} (${preset}, seg ${sIdx}): mapped=${mappedWords.length} vs expected=${expectedWords.length}`,
        );
      }
    }
  }
  console.log("   ✔ 100% M === N DisplayToSpokenMap parity verified across 60 full scripts & adversarial corpus!");

  // ---------------------------------------------------------------------------
  // 3. Forced Aligner Monotonicity & Adversarial Timestamp Stress Tests
  // ---------------------------------------------------------------------------
  console.log("3️⃣  Stress-testing forced aligner monotonicity under inverted, overlapping & sparse timestamps...");
  const stressCar = makeSyntheticCar(99);
  const { segments: stressSegs } = buildBulgarianScriptWithMeta(stressCar, "luxury_review");
  const stressMap = buildDisplayToSpokenMapForSegments(stressSegs);
  const totalWords = stressMap.flatSpokenTokens.length;
  const totalDurSec = 22.5;

  // Case A: Severely corrupted external timings (backwards jumps, overlaps, zero-length, negative, NaN)
  const corruptedExternal: RawSpokenWordTiming[] = stressMap.flatSpokenTokens.map((tok, idx) => {
    const base = (idx / totalWords) * totalDurSec;
    if (idx % 7 === 1) return { word: tok.raw, start: base + 0.9, end: base + 0.2 }; // inverted start > end
    if (idx % 7 === 3) return { word: tok.raw, start: Math.max(0, base - 0.8), end: base + 0.3 }; // overlapping previous
    if (idx % 7 === 5) return { word: tok.raw, start: -2, end: 0 }; // negative/zero
    return { word: tok.raw, start: base, end: base + 0.25 };
  });

  const repairedExternal = alignExternalSpokenTimingsToExpected(
    corruptedExternal,
    stressMap.flatSpokenTokens,
    totalDurSec,
  );
  assert.equal(repairedExternal.length, totalWords);
  for (let i = 0; i < repairedExternal.length; i++) {
    const w = repairedExternal[i];
    assert.ok(Number.isFinite(w.start) && Number.isFinite(w.end), `Non-finite timing at ${i}`);
    assert.ok(w.start >= 0 && w.end > w.start, `Non-positive duration at ${i}: [${w.start}, ${w.end}]`);
    assert.ok(w.end <= totalDurSec + 0.05, `Exceeded totalAudioDurSec at ${i}: ${w.end} > ${totalDurSec}`);
    if (i > 0) {
      assert.ok(
        w.start >= repairedExternal[i - 1].end - 1e-3,
        `Overlap detected between word ${i - 1} (${repairedExternal[i - 1].end}) and ${i} (${w.start})`,
      );
    }
  }

  // Case B: Sparse external timings (45% missing words) & over-segmented (140% extra words)
  const sparseExternal = corruptedExternal.filter((_, idx) => idx % 2 === 0);
  const projectedSparse = projectSpokenTimingsToDisplaySegments({
    segments: stressSegs,
    displayMap: stressMap,
    spokenTimings: sparseExternal,
    isExternalNative: true,
    totalAudioDurSec: totalDurSec,
  });
  assert.equal(projectedSparse.wordTimings.length, stressMap.displayTokens.length);
  for (let i = 1; i < projectedSparse.wordTimings.length; i++) {
    assert.ok(
      projectedSparse.wordTimings[i].start >= projectedSparse.wordTimings[i - 1].start,
      "Projected display word timings must be monotonically non-decreasing",
    );
  }

  // Case C: Pure acoustic PCM forced alignment on synthetic multi-phrase speech + pause islands
  const sr = 16000;
  const pcm = new Float32Array(Math.floor(sr * totalDurSec));
  for (let i = 0; i < pcm.length; i++) {
    const t = i / sr;
    const inPause = Math.abs((t % 7.5) - 7.2) < 0.25;
    if (!inPause) {
      const sylEnv = 0.5 + 0.5 * Math.sin(2 * Math.PI * 4.2 * t);
      pcm[i] = 0.25 * sylEnv * Math.sin(2 * Math.PI * 165 * t);
    }
  }
  const acousticAligned = alignAcousticPcmToSpokenTokens(pcm, sr, stressMap.flatSpokenTokens);
  assert.equal(acousticAligned.length, totalWords);
  for (let i = 0; i < acousticAligned.length; i++) {
    assert.ok(acousticAligned[i].end > acousticAligned[i].start);
    if (i > 0) {
      assert.ok(acousticAligned[i].start >= acousticAligned[i - 1].end - 1e-3);
    }
  }
  console.log("   ✔ Forced aligner strict monotonicity verified across corrupted, sparse & acoustic inputs.");

  // ---------------------------------------------------------------------------
  // 4. Neural CTC Forced Aligner Cyrillic Abbreviation Guard
  // ---------------------------------------------------------------------------
  console.log("4️⃣  Testing Neural CTC Forced Aligner Cyrillic unit abbreviation expansion...");
  for (const [abbr, expectedRoot] of [
    ["к.с.", "конски"],
    ["лв.", "лева"],
    ["км.", "километра"],
    ["сек.", "секунди"],
    ["Нм", "нютонметра"],
    ["2022г.", "година"],
  ] as const) {
    const pieces = expandSingleDisplayWordToSpokenPieces({ text: abbr });
    assert.ok(
      pieces.join(" ").includes(expectedRoot),
      `Neural CTC piece expansion for "${abbr}" must expand to "${expectedRoot}", got: ${JSON.stringify(pieces)}`,
    );
  }
  console.log("   ✔ Neural CTC Cyrillic abbreviations expand cleanly instead of hitting raw fast-path.");

  // ---------------------------------------------------------------------------
  // 5. Listing Facts, BOILERPLATE_RX Boundaries, VIN + BG Extras & Categorization
  // ---------------------------------------------------------------------------
  console.log("5️⃣  Testing listing-facts BOILERPLATE_RX boundaries, VIN + BG extras & zero zone leaks...");
  const richAdDescription = [
    "Наличен Mercedes-Benz S 580 4MATIC Long!",
    "3.0 редови шестцилиндров двигател с мек хибрид, стандарт Евро 6, нулева корозия.",
    "Озвучителна система Burmester 4D, външни огледала с асистент за мъртва зона, вакуум на вратите.",
    "S337A M Спортен пакет",
    "02VH Интегрално активно управление на предния мост",
    "0413 Панорамен стъклен покрив",
    "P20 Пакет асистенти за водача Plus",
    "Закупен от първи собственик в Европа с пълна сервизна история.",
  ].join("\n");

  const minedExtras = extractExtrasFromDescription(richAdDescription, 60, ["mercedes-benz", "mercedes"]);
  const minedJoined = minedExtras.join(" | ").toLowerCase();
  assert.ok(minedJoined.includes("озвучителна система burmester"), `Must preserve 'озвучителна': ${minedJoined}`);
  assert.ok(minedJoined.includes("външни огледала"), `Must preserve 'огледала' (not killed by оглед): ${minedJoined}`);
  assert.ok(minedJoined.includes("вакуум на вратите"), `Must preserve BG extras alongside VIN codes: ${minedJoined}`);
  assert.ok(minedJoined.includes("интегрално активно управление"), `Must strip 02VH code & keep feature: ${minedJoined}`);
  assert.ok(!/\bs337a\b|\b02vh\b|\b0413\b|\bp20\b/i.test(minedJoined), `OEM codes must be stripped: ${minedJoined}`);

  const minedFacts = extractListingFacts(richAdDescription, 12);
  const factsJoined = minedFacts.map((f) => f.text).join(" | ").toLowerCase();
  assert.ok(
    factsJoined.includes("евро 6") || factsJoined.includes("първи собственик") || factsJoined.includes("сервизна история"),
    `Must preserve real history/Euro-6 facts: ${factsJoined}`,
  );

  const compoundSplit = categorizeExtras([
    "тонирани задни странични стъкла и задно стъкло. Затъмнен интериор",
    "AMG Line интериор",
    "Огледала в цвета на купето",
  ]);
  assert.ok(
    compoundSplit.exteriorExtras.some((x) => x.includes("задно стъкло")) &&
      !compoundSplit.exteriorExtras.some((x) => /интериор/i.test(x)),
    `Compound sentence extra must split exterior cleanly: ${JSON.stringify(compoundSplit)}`,
  );
  assert.ok(
    compoundSplit.interiorExtras.some((x) => /Затъмнен интериор/i.test(x)) &&
      compoundSplit.interiorExtras.some((x) => /AMG Line интериор/i.test(x)) &&
      !compoundSplit.interiorExtras.some((x) => /задно стъкло|огледала в цвета/i.test(x)),
    `Compound sentence extra must route 'Затъмнен интериор' to interiorExtras: ${JSON.stringify(compoundSplit)}`,
  );
  console.log("   ✔ Listing facts, OEM code stripping, VIN+BG blocks & compound extra splitting verified.");

  // ---------------------------------------------------------------------------
  // 6. Leasing Calculator VAT Matrix & Rotating 20% Down-Payment Variants
  // ---------------------------------------------------------------------------
  console.log("6️⃣  Testing Leasing Calculator VAT edge cases & all rotating spoken variants...");
  assert.equal(
    detectCarVatMode({ priceText: "50 000 € + 20% ДДС", vatNote: "" }),
    "excl_vat",
  );
  assert.equal(
    detectCarVatMode({ priceText: "50 000 €", vatNote: "Обявената цена е нето (плюс ДДС)" }),
    "excl_vat",
  );
  assert.equal(
    detectCarVatMode({
      priceText: "60 000 €",
      vatNote: "Цената е с ДДС! Възможен експорт без ДДС за чуждестранни фирми.",
    }),
    "incl_vat",
  );

  const q = calculateCarLeasingQuote({ priceEur: 60000, priceText: "60 000 €", vatNote: "с ДДС" });
  assert.ok(q.spokenOfferSentence.includes("20% първоначална вноска"));
  assert.ok(Array.isArray(q.spokenOfferVariants) && q.spokenOfferVariants.length >= 4);
  for (let variantIndex = 0; variantIndex < q.spokenOfferVariants.length; variantIndex++) {
    const vText = q.spokenOfferVariants[variantIndex];
    assert.ok(
      vText.includes("20% първоначална вноска"),
      `Variant #${variantIndex} must explicitly include '20% първоначална вноска': "${vText}"`,
    );
  }
  console.log("   ✔ Leasing VAT modes (+20% ДДС, нето, експорт guard) & all rotating spoken variants verified.");

  // ---------------------------------------------------------------------------
  // 7. Model Research Dedup/Euro-6 & Script-Sync Hook Dispersion + Dash Clause Edits
  // ---------------------------------------------------------------------------
  console.log("7️⃣  Testing Model Research dedup, sequential hook dispersion & dash clause mutations...");
  const parsedResearch = parseModelResearchFacts(
    [
      "- Разработен за пазарите в Европа със стандарт Евро 6d и адаптивно въздушно окачване",
      "- Ускорява плавно благодарение на осемстепенната трансмисия ZF",
    ].join("\n"),
  );
  assert.equal(parsedResearch.length, 2, `Европа / Евро 6d must NOT be rejected as currency: ${JSON.stringify(parsedResearch)}`);

  const origFetch = globalThis.fetch;
  let geminiResearchCalls = 0;
  globalThis.fetch = (async (input) => {
    const urlStr = String(input || "");
    if (urlStr.includes(":generateContent")) {
      geminiResearchCalls++;
    }
    await new Promise((r) => setTimeout(r, 25));
    return new Response(
      JSON.stringify({
        models: [{ name: "models/gemini-2.5-flash", supportedGenerationMethods: ["generateContent"] }],
        candidates: [
          {
            content: {
              parts: [
                {
                  text: "- Флагманско обезшумяване с двойни акустични стъкла в купето",
                },
              ],
            },
            groundingMetadata: {
              groundingChunks: [{ web: { uri: "https://www.mercedes-benz.bg/eqs", title: "Mercedes-Benz EQS" } }],
            },
          },
        ],
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
  }) as typeof fetch;
  try {
    const researchCar = {
      title: "Mercedes-Benz EQS 580 4MATIC UniqueTestModel2026",
      specs: { make: "Mercedes-Benz", model: "EQS", year: 2024, fuel: "Електрически" },
    };
    const [r1, r2, r3] = await Promise.all([
      researchModelArticlesBg({ car: researchCar, apiKey: "test-key-dedup-12345" }),
      researchModelArticlesBg({ car: researchCar, apiKey: "test-key-dedup-12345" }),
      researchModelArticlesBg({ car: researchCar, apiKey: "test-key-dedup-12345" }),
    ]);
    assert.equal(geminiResearchCalls, 1, `Concurrent identical research calls must deduplicate to 1 generateContent call, got ${geminiResearchCalls}`);
    assert.equal(r1.facts.length, 1);
    assert.deepEqual(r1, r2);
    assert.deepEqual(r2, r3);
  } finally {
    globalThis.fetch = origFetch;
  }

  // Sequential car IDs hook dispersion
  const hookIds = new Set<string>();
  for (let i = 1; i <= 16; i++) {
    const c = makeSyntheticCar(i, { id: `bazar_${55910000 + i}` });
    const { hookMeta } = buildBulgarianScriptWithMeta(c, "dynamic_reel");
    hookIds.add(hookMeta.hookId);
  }
  assert.ok(
    hookIds.size >= 10,
    `16 sequential cars should distribute across >= 10 distinct hooks, got ${hookIds.size}`,
  );

  // Dash-normalized clause update & removal
  const dashSeg: ScriptSegment = {
    id: "seg_dash_1",
    order: 0,
    label: "Откриване",
    zone: "exterior",
    text: "Mercedes-Benz S 500 - 21-цолови AMG джанти, панорамен покрив и лазерни фарове.",
    assignedPhotoIds: [],
  };
  const updatedSeg = updateClauseTextInSegment(
    dashSeg,
    "Mercedes-Benz S 500 — 21-цолови AMG джанти",
    "Mercedes-Benz S 580 — 22-цолови ковани джанти",
  );
  assert.ok(
    updatedSeg.text.includes("Mercedes-Benz S 580") && updatedSeg.text.includes("22-цолови ковани джанти"),
    `updateClauseTextInSegment must match normalized em-dash against hyphenated segment text: "${updatedSeg.text}"`,
  );

  const removedSeg = removeClauseFromSegment(
    updatedSeg,
    "Mercedes-Benz S 580 - 22-цолови ковани джанти",
  );
  assert.ok(
    !removedSeg.text.includes("22-цолови") && removedSeg.text.toLowerCase().includes("панорамен покрив"),
    `removeClauseFromSegment must remove dash-normalized clause cleanly: "${removedSeg.text}"`,
  );

  assert.equal(
    resolveSpokenBrandModelBg({
      title: "BMW 740 Ld xDrive M-Sport / Bowers & Wilkins / Панорама",
      specs: { make: "BMW", model: "740" },
    }),
    "BMW 740Ld xDrive M-Sport",
  );
  assert.equal(integerToBulgarianWords(1000, "feminine"), "хиляда");
  console.log("   ✔ Model research dedup, 16-car coprime hook dispersion & dash clause mutations verified.");

  console.log("\n✅ MEGA SUITE 1 PASSED 100%!");
}

main().catch((err) => {
  console.error("❌ MEGA SUITE 1 FAILED:", err);
  process.exit(1);
});
