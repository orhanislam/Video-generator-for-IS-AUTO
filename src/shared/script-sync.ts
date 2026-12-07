import type { CarListing, PhotoZone, ScriptSegment } from "./types.js";

export type ScriptStylePreset = "dynamic_reel" | "luxury_review" | "leasing_offer";

const INTERIOR_TEXT_TRIGGERS = [
  "интериор",
  "салон",
  "вътре",
  "отвътре",
  "кабина",
  "купето отвътре",
  "кожа",
  "кожен",
  "алкантара",
  "седалк",
  "подгрев",
  "отопляем",
  "обдухван",
  "вентилац",
  "масаж",
  "волан",
  "табло",
  "дисплей",
  "навигаци",
  "мултимеди",
  "carplay",
  "озвучаван",
  "аудио",
  "bose",
  "burmester",
  "harman",
  "bowers",
  "meridian",
  "bang",
  "амбиент",
  "осветление",
  "климатроник",
  "климатик",
  "зонов",
  "head-up",
  "хед-ъп",
  "хед ъп",
  "дистроник",
  "камера 360",
  "памет на седалк",
  "комфорт",
  "скоростен лост",
  "шибедах отвътре",
];

const EXTERIOR_TEXT_TRIGGERS = [
  "екстериор",
  "външн",
  "отвън",
  "визия",
  "силует",
  "линии",
  "купе",
  "цвят",
  "боя",
  "металик",
  "джанти",
  "фарове",
  "стопове",
  "решетка",
  "броня",
  "спойлер",
  "излъчване",
  "присъствие",
  "двигател",
  "конски сили",
  "мощност",
  "турбо",
  "ускорение",
  "окачване",
  "автокъща",
  "бизнес парк",
  "варна",
  "обадете",
  "очаква ви",
  "лизинг",
  "цена",
];

export function detectZoneFromBulgarianText(
  text: string,
  fallbackZone: PhotoZone = "exterior",
): PhotoZone {
  const low = String(text || "").toLowerCase();
  if (!low.trim()) return fallbackZone;

  let intHits = 0;
  let extHits = 0;

  for (const kw of INTERIOR_TEXT_TRIGGERS) {
    if (low.includes(kw)) intHits += kw.length >= 6 ? 2 : 1.5;
  }
  for (const kw of EXTERIOR_TEXT_TRIGGERS) {
    if (low.includes(kw)) extHits += kw.length >= 6 ? 1.8 : 1.3;
  }

  if (intHits > extHits && intHits >= 1.5) return "interior";
  if (extHits > intHits && extHits >= 1.3) return "exterior";
  return fallbackZone;
}

export function assignSynchronizedPhotosToSegments(
  car: Pick<CarListing, "photos">,
  segments: ScriptSegment[],
): ScriptSegment[] {
  const activePhotos = car.photos.filter((p) => !p.excluded);
  const extPool = activePhotos.filter((p) => p.zone === "exterior");
  const intPool = activePhotos.filter((p) => p.zone === "interior");

  let extCursor = 0;
  let intCursor = 0;

  return segments.map((seg, idx) => {
    const pool =
      seg.zone === "interior"
        ? intPool.length > 0
          ? intPool
          : extPool
        : extPool.length > 0
          ? extPool
          : intPool;

    if (pool.length === 0) {
      return { ...seg, order: idx, assignedPhotoIds: [] };
    }

    const wordCount = seg.text.trim().split(/\s+/).filter(Boolean).length;
    const estSeconds = Math.max(3.2, wordCount * 0.46);
    const desiredCount = Math.max(1, Math.min(4, Math.round(estSeconds / 2.6)));

    const picked: string[] = [];
    for (let k = 0; k < desiredCount; k++) {
      if (seg.zone === "interior") {
        const p = pool[intCursor % pool.length];
        intCursor++;
        if (!picked.includes(p.id)) picked.push(p.id);
      } else {
        const p = pool[extCursor % pool.length];
        extCursor++;
        if (!picked.includes(p.id)) picked.push(p.id);
      }
    }

    return {
      ...seg,
      order: idx,
      assignedPhotoIds: picked,
    };
  });
}

function cleanShortExtra(extra: string): string {
  return extra
    .replace(/\([^)]*\)/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function extractDescriptionHighlights(description: string): string[] {
  const lines = String(description || "")
    .split(/\n+/)
    .map((l) => l.trim())
    .filter(
      (l) =>
        l.length >= 12 &&
        !/^(допълнително оборудване|наличен|добавяне|лизинг!?\s*за повече|08\d{7})/i.test(l) &&
        !/^[A-Z0-9]{2,5}\s+/i.test(l),
    );
  return lines.slice(0, 3);
}

/**
 * Deterministic instant Bulgarian automotive script builder usable both client-side (0ms) and server-side.
 */
export function buildDeterministicBulgarianScript(
  car: Pick<
    CarListing,
    "title" | "priceText" | "priceEur" | "specs" | "exteriorExtras" | "interiorExtras" | "description" | "photos"
  >,
  preset: ScriptStylePreset = "dynamic_reel",
): ScriptSegment[] {
  const { specs } = car;
  const cleanBrandModel =
    specs.make && specs.model
      ? `${specs.make} ${specs.model}`
      : car.title.split("/")[0].trim();

  const extHighlights = car.exteriorExtras
    .map(cleanShortExtra)
    .filter((e) => e.length >= 3 && e.length <= 42)
    .slice(0, 4);

  const intHighlights = car.interiorExtras
    .map(cleanShortExtra)
    .filter((e) => e.length >= 3 && e.length <= 46)
    .slice(0, 5);

  const descHighlights = extractDescriptionHighlights(car.description);

  const colorPhrase = specs.color ? ` в елегантен цвят ${specs.color.toLowerCase()}` : "";
  const extPackPhrase =
    extHighlights.length > 0
      ? ` Отвън впечатлява с ${extHighlights.slice(0, 3).join(", ")}.`
      : " Външната визия съчетава спортен силует, прецизни линии и безупречно присъствие на пътя.";

  let seg1Text = "";
  if (preset === "leasing_offer") {
    seg1Text = `Търсите проверен премиум автомобил във Варна? Автокъща ИС АУТО представя ${cleanBrandModel}${colorPhrase}.${extPackPhrase}`;
  } else if (preset === "luxury_review") {
    seg1Text = `Безупречен стил и класа от първия поглед — това е ${cleanBrandModel}${colorPhrase}, наличен в Автокъща ИС АУТО Варна.${extPackPhrase}`;
  } else {
    seg1Text = `Погледнете външната визия на този ${cleanBrandModel}${colorPhrase}!${extPackPhrase}`;
  }

  const defaultIntFallback =
    "комфортен салон, мултифункционален волан, климатроник и богата мултимедийна система";
  const intListPhrase =
    intHighlights.length > 0 ? intHighlights.slice(0, 4).join(", ") : defaultIntFallback;
  const extraDescNote =
    descHighlights.length > 0 && descHighlights[0].length <= 110 ? ` ${descHighlights[0]}` : "";

  const seg2Text = `Влизаме вътре в интериора, където комфортът е на първо място — разполагате с ${intListPhrase}.${extraDescNote}`.trim();

  const engineBits: string[] = [];
  if (specs.fuel) engineBits.push(`${specs.fuel.toLowerCase()} двигател`);
  if (specs.powerHp > 0) engineBits.push(`${specs.powerHp} конски сили`);
  if (specs.transmission) engineBits.push(`${specs.transmission.toLowerCase()} скоростна кутия`);
  if (specs.year > 0) engineBits.push(`${specs.year} година`);
  if (specs.mileageKm > 0) engineBits.push(`реален пробег ${specs.mileageKm} километра`);

  const specsSentence =
    engineBits.length > 0
      ? `Под капака и на пътя получавате ${engineBits.join(", ")}.`
      : `Автомобилът предлага отлична динамика, сигурност и безупречно техническо състояние.`;

  const priceSentence =
    car.priceEur > 0
      ? `Цена: ${car.priceText}, с гъвкави условия за лизинг и възможност за замяна.`
      : `Предлага се с гъвкави условия за лизинг и възможност за бартер.`;

  const seg3Text = `${specsSentence} ${priceSentence} Очакваме ви в Автокъща ИС АУТО Варна, Бизнес Парк, сграда Б 6!`;

  const rawSegments: ScriptSegment[] = [
    {
      id: "seg_ext_hook",
      order: 0,
      label: "Външна визия и екстериор",
      zone: "exterior",
      zoneAutoDetected: true,
      text: seg1Text,
      assignedPhotoIds: [],
    },
    {
      id: "seg_int_cabin",
      order: 1,
      label: "Интериор, салон и вътрешни екстри",
      zone: "interior",
      zoneAutoDetected: true,
      text: seg2Text,
      assignedPhotoIds: [],
    },
    {
      id: "seg_ext_specs_cta",
      order: 2,
      label: "Двигател, цена и ИС АУТО Варна",
      zone: "exterior",
      zoneAutoDetected: true,
      text: seg3Text,
      assignedPhotoIds: [],
    },
  ];

  return assignSynchronizedPhotosToSegments(car, rawSegments);
}
