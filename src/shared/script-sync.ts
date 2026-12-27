import type {
  CarListing,
  ClassifiedPhoto,
  GeminiTextModelChoice,
  PhotoShotTag,
  PhotoZone,
  ScriptSegment,
  WordTiming,
} from "./types.js";
import { splitCleanDisplayTokens } from "./acoustic-subtitle-aligner.js";
import { resolveGeminiTextModelsForChoice } from "./gemini-model-resolver.js";
import { calculateCarLeasingQuote } from "./leasing-calculator.js";
import { researchModelArticlesBg } from "./model-research.js";
import { DETAIL_CLOSEUP_SHOT_TAGS, PHOTO_SHOT_LABELS_BG } from "./photo-shot-tags.js";
import {
  buildAnalyzedClipsSignature,
  buildClipDetailMentionsBg,
  buildClipSignature,
  cleanDescriptionForPrompt,
  ensureSentenceEnd,
  extractExtrasFromDescription,
  extractListingFacts,
  formatAnalyzedClipsManifestForPromptBg,
  getAnalyzedClipsZoneSummary,
  getFactConnectorsBg,
  getNaturalClipPhraseBg,
  lowerFirstIfPlainWord,
  pickListingFactsForScenes,
  type AnalyzedClipForScript,
  type AnalyzedClipsZoneSummary,
} from "./listing-facts.js";

export type { AnalyzedClipForScript };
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
  "обдухван",
  "вентилац",
  "масаж",
  "волан",
  "мултиволан",
  "табло",
  "арматурно",
  "дисплей",
  "навигаци",
  "мултимеди",
  "carplay",
  "android",
  "озвучаван",
  "аудио",
  "bose",
  "burmester",
  "harman",
  "bowers",
  "meridian",
  "bang",
  "infinity",
  "амбиент",
  "климатроник",
  "климатик",
  "зонов",
  "head-up",
  "head up",
  "headup",
  "hud",
  "хед-ъп",
  "хед ъп",
  "хедъп",
  "проекция на предното",
  "проекция на стъклото",
  "дистроник",
  "камера",
  "камери",
  "360-градусов",
  "360 градусов",
  "360°",
  "surround view",
  "памет на седалк",
  "скоростен лост",
  "автомат",
  "dsg",
  "стелки",
  "педали",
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
  "гуми",
  "спирачки",
  "спирачн",
  "керамичн",
  "керамик",
  "фарове",
  "стопове",
  "решетка",
  "броня",
  "спойлер",
  "ауспух",
  "ауспуси",
  "панорам",
  "огледала",
  "излъчване",
  "присъствие",
  "двигател",
  "конски сили",
  "мощност",
  "турбо",
  "ускорение",
  "окачване",
  "пробег",
  "километра",
  "година",
  "автокъща",
  "бизнес парк",
  "варна",
  "обадете",
  "очаква ви",
  "лизинг",
  "вноска",
  "първоначална",
  "месечна",
  "цена",
  "евро",
  "без ддс",
];

const EXPLICIT_EXTERIOR_GLASS_MIRROR_RX =
  /външн[ио]\s+огледал|сгъваеми.*огледал|огледал\p{L}*\s+в\s+цвета|задно\s+стъкло|предното\s+стъкло|предно\s+стъкло|странични\s+стъкла|задна\s+чистачка|чистачк|измиване\s+на\s+предното|измиване\s+на\s+фаров|автоматично\s+(?:включване|активиране|регулиране)[^,]*фаров|капак\s+на\s+багажното|тониран[иа]|ламиниран[иа]\s+стъкл|топлоотразяващ/iu;

const EXPLICIT_INTERIOR_RX =
  /интериор|\binterior\b|салон|кожа|кожен|leather|nappa|merino|veganza|алкантар|alkantar|dinamica|designo|manufaktur|велур|velours|стелки|floor\s*mats|седалк|\bseat|лумбал|lumbar|мултиконтурн|multicontour|chauffeur|energizing|warmth\s+comfort|air\s+balance|пречистване\s+на\s+въздуха|подгрев|отопляем|обдухван|вентилац|масаж|памет|\bmemory\b|isofix|изофикс|подлакът|поставки\s+за\s+чаш|cup\s*hold|педали|волан|мултиволан|steering\s+wheel|табло|арматурн|бордови\s*компют|тахометър|virtual|head[\-\s]?up|\bhud\b|хед[\-\s]?ъп|mbux|hyperscreen|hyper\s*screen|natural\s+interaction|live\s+operating|навигац|\bnavi\b|мултимеди|екран|дисплей|carplay|android|app[\-\s]?connect|bluetooth|usb|aux|cd\/dvd|твърд\s+диск|радио|dab\+|аудио|\baudio\b|озвуч|infinity|bose|burmester|harman|bowers|meridian|bang|гласово\s+управлени|климатик|климатроник|air\s+condition|зонов|йонизатор|амбиент|ambient|вътрешно\s+огледало|огледало\s+за\s+обратно|mirror\s+with\s+automatic|fine[\-\s]?wood|fineline|махагон|таван|щора|sun[\-\s]?blind|багажното\s+отделение|съхранение|скоростна\s+кутия|скоростна|gearbox|автомат|automatic|\bdsg\b|tiptronic|\bf1\b|камер[аи]|camera|surround\s+view|parkassist|parking\s+assistant|дистанционно\s+паркиране|дистроник|distronic|driving\s+assistant|active\s+guard|pre[\-\s]?safe|пътни\s+ленти|lane\s+assist|side\s+ass|blind\s+spot|мъртва\s+зона|безключов|keyless|вакуум|soft\s*close|start\s*\/\s*stop|старт[\s\/]*стоп|\beco\b|въздушн[аи]\s+възглавниц|airbag|аварийно\s+спиране|remote\s+control|прагове|смартфон|индуктивн|пожарогасител|парково\s+отопление|допълнително\s+отопление|sport\s+chrono|chrono|облегалки\s+за\s+глава|задни\s+забавления|rse\b|innovation\s+package|night\s+vision|нощно\s+виждане/i;

const EXPLICIT_EXTERIOR_RX =
  /фаров|\bled\b|matrix|multibeam|digital\s+light|ксенон|xenon|биксенон|лазер|laser|стоп|дневни\s+светлини|leaving\s+home|coming\s+home|светлини\s+при\s+изход|светлини\s+за\s+влизане|джант|алуминиев|гуми|tyres|runflat|спирач|керамич|керамик|pccb|brembo|панорам|шибедах|спойлер|теглич|ремарке|парктроник|\bpdc\b|сензори\s+за\s+паркиран|4x4|4matic|xdrive|quattro|4motion|awd|\bamg\b|m[\s\-]*pack|mpack|m[\s\-]*sport|opc|s[\-\s]?line|competition|нощен\s+пакет|окачван|амортисьори|suspension|airmatic|pasm|integral\s+active|завиващ\s+заден|металик|метален|перлен|боя|shadow\s+line|преден\s+капак|резервоар|цифрово\s+осветление|magic\s+vision\s+control|карбон|carbon/i;

const FRAGMENT_OR_NOISE_EXTRA_RX =
  /^(?:bluetooth\)|port|порт|двуцветен|боядисани в черно|електрически регулируеми|мигачи|leaving home|пакет видимост|пакет за видимост|пакет за съхранение|активно|стандартна)$/i;

/**
 * Cleanly separates real automotive extras into Exterior vs Interior without ever
 * pushing interior cabin features (Navi, DSG, Android, Floor mats, Seats, Audio, A/C)
 * into exteriorExtras or exterior mirrors/windshield into interiorExtras.
 */
export function categorizeExtras(allExtras: string[]): {
  exteriorExtras: string[];
  interiorExtras: string[];
} {
  const exteriorExtras: string[] = [];
  const interiorExtras: string[] = [];
  const seen = new Set<string>();

  for (const rawEntry of allExtras) {
    const subParts = String(rawEntry || "")
      .split(/(?<!(?<![\p{L}])(?:г|лв|км|бр|см|ч|мин|сек))\.\s+(?=[\p{Lu}])/u)
      .map((p) => p.replace(/[.]+$/u, "").trim())
      .filter(Boolean);
    for (const raw of subParts) {
      const rawTrimmed = raw;
      if (
        rawTrimmed.length < 3 ||
        FRAGMENT_OR_NOISE_EXTRA_RX.test(rawTrimmed) ||
        /^0[0-9A-Z]{3}$/i.test(rawTrimmed) ||
        FORBIDDEN_SPOKEN_PAINT_JARGON_RX.test(rawTrimmed)
      ) {
        continue;
      }
      const clean =
        /\d\s*x\s*(1[6-9]|2[0-4])\b/i.test(rawTrimmed) || /\([^)]*$/.test(rawTrimmed)
          ? cleanShortExtra(rawTrimmed)
          : rawTrimmed;
      if (clean.length < 3 || FORBIDDEN_SPOKEN_PAINT_JARGON_RX.test(clean)) continue;
      const dedupeKey = clean.toLowerCase();
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);

      // 1. Explicit interior-word override (e.g. "AMG Line интериор" / "Затъмнен интериор" must NEVER land in exterior).
      //    Note: JS `\b` is ASCII-only, so Cyrillic "интериор" must NOT use `\b`.
      if (/интериор|\binterior\b|салон/iu.test(clean)) {
        interiorExtras.push(clean);
        continue;
      }

      // 2. Explicit exterior glass/mirror/wiper/tailgate override
      //    (prevents "отопляем*" interior stem from pulling heated mirrors/rear window inside)
      if (EXPLICIT_EXTERIOR_GLASS_MIRROR_RX.test(clean)) {
        exteriorExtras.push(clean);
        continue;
      }

      const isInt = EXPLICIT_INTERIOR_RX.test(clean);
      const isExt = EXPLICIT_EXTERIOR_RX.test(clean);

      if (isInt && !isExt) {
        interiorExtras.push(clean);
      } else if (isExt && !isInt) {
        exteriorExtras.push(clean);
      } else if (isInt && isExt) {
        interiorExtras.push(clean);
      }
      // Neutral safety/chassis items (ABS, ESP, ASR, etc.) stay in car.extras without polluting spoken zones
    }
  }

  return {
    exteriorExtras: exteriorExtras.slice(0, 40),
    interiorExtras: interiorExtras.slice(0, 56),
  };
}

/**
 * Resolves a complete, natural luxury model name (e.g. "Mercedes-Benz EQS 53 AMG", "BMW 740d",
 * "Mercedes-Benz G 63 AMG Stronger Than Time", "Porsche Macan") without dropping key trim/edition
 * tokens from the title or leaking extra acronyms like "BOSE" or "HuD".
 */
export function resolveSpokenBrandModelBg(
  car: Pick<CarListing, "title"> & { specs?: Partial<CarListing["specs"]> },
): string {
  const make = String(car.specs?.make || "").trim();
  const model = String(car.specs?.model || "").trim();
  const rawHead = String(car.title || "")
    .split("/")[0]
    .replace(/\s+/g, " ")
    .trim();

  // Strip trailing feature tags sometimes glued before the first "/" (e.g. "Porsche Macan BOSE", "Audi Q8 панорама")
  const cleanedHead = rawHead
    .replace(
      /\s+(?:bose|burmester|burm\.?|harman|bowers|bang|meridian|hud|head[\-\s]?up|панорам\p{L}*|пано\.?|камер\p{L}*|дистроник|обдухван\p{L}*|подгрев|алкантар\p{L}*|шибедах|ambient|амбиент\p{L}*|rse|hyper\s*screen|chrono|вакуум|керамик\p{L}*|navi)(?![\p{L}\p{N}]).*$/iu,
      "",
    )
    .replace(/\b(\d{3})\s+(L?[diex]|de)\b/gi, "$1$2")
    .trim();

  if (make && model) {
    const base = `${make} ${model}`.replace(/\b(\d{3})\s+(L?[diex]|de)\b/gi, "$1$2").trim();
    if (
      cleanedHead.length > base.length &&
      cleanedHead.length <= base.length + 42 &&
      cleanedHead.toLowerCase().startsWith(base.toLowerCase())
    ) {
      return cleanedHead;
    }
    return base;
  }
  return cleanedHead || rawHead;
}

/**
 * Plain "automatic"/"manual" is obvious for a luxury car and is never spoken; only named or
 * otherwise distinctive gearboxes (DSG, ZF 8HP, PDK, 9G-Tronic, 7-степенна…) are returned.
 */
export function distinctiveTransmissionBg(raw: string | undefined | null): string {
  const t = String(raw || "").trim();
  if (!t) return "";
  if (/dsg|s[\s-]?tronic|tiptronic|steptronic|multitronic|powershift|pdk|\bzf\b|8hp|9g|7g|g[\s-]?tronic|speedshift|dct|cvt|f1|sequential|\d+\s*[-–]?\s*степенн|\d+\s*[-–]?\s*speed|двуспойк|робот/i.test(t)) {
    return t;
  }
  return "";
}

/**
 * Single source of truth for which extras a narration may speak about: ONLY the extras that are
 * written in the ad description. Structured/scraped extras lists are used solely as a last-resort
 * fallback when the description contains no recognizable equipment at all.
 */
export function categorizeExtrasFromListing(
  car: Partial<Pick<CarListing, "description" | "extras" | "exteriorExtras" | "interiorExtras" | "title">> & {
    specs?: Partial<CarListing["specs"]>;
  },
  options?: {
    /**
     * Video clips are visual proof of what the car really has, so when clips drive the script the
     * structured equipment list may add extras (description extras still come first). Without clips
     * the narration stays strictly description-only.
     */
    allowStructuredWhenClipsShowThem?: boolean;
  },
): { exteriorExtras: string[]; interiorExtras: string[] } {
  const brandWords = [
    car.specs?.make || "",
    String(car.specs?.make || "").split(/[\s-]+/)[0] || "",
    String(car.title || "").split(/[\s/]+/)[0] || "",
  ];
  const descriptionItems = extractExtrasFromDescription(car.description, 80, brandWords);
  const structured = [
    ...(car.exteriorExtras || []),
    ...(car.interiorExtras || []),
    ...(car.extras || []),
  ];
  if (options?.allowStructuredWhenClipsShowThem) {
    return categorizeExtras([...descriptionItems, ...structured]);
  }
  const fromDescription = categorizeExtras(descriptionItems);
  const hasRealDescExtras =
    fromDescription.exteriorExtras.some((e) => !MUNDANE_EXTRA_FILTER_RX.test(e)) ||
    fromDescription.interiorExtras.some((e) => !MUNDANE_EXTRA_FILTER_RX.test(e));
  if (hasRealDescExtras) {
    return fromDescription;
  }
  return categorizeExtras(structured);
}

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
    if (low.includes(kw)) extHits += kw.length >= 6 ? 1.9 : 1.4;
  }

  if (intHits > extHits && intHits >= 1.5) return "interior";
  if (extHits > intHits && extHits >= 1.4) return "exterior";
  return fallbackZone;
}

export function normalizeClausePinKey(text: string): string {
  return String(text || "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .replace(/^[\p{P}\s]+|[\p{P}\s]+$/gu, "")
    .trim();
}

export interface SyncedTimelineSlot {
  photoId: string;
  zone: PhotoZone;
  shotTag?: PhotoShotTag;
  startSec: number;
  endSec: number;
  segmentId: string;
  segmentLabel: string;
  spokenClause: string;
  featureKey?: string | null;
  featureLabelBg?: string;
  matchQuality?: "exact" | "related" | "fallback" | "manual";
  clausePinKey?: string;
  slotIndexInSegment?: number;
  totalSlotsInSegment?: number;
  wordCount?: number;
  splitEligible?: boolean;
  mergeEligible?: boolean;
  endShiftSec?: number;
  customBadgeBg?: string;
  forcedSplitParentKey?: string;
}

export interface DetectedVisualFeature {
  featureKey: string | null;
  zone: PhotoZone;
  preferredTags: PhotoShotTag[];
}

export const VISUAL_FEATURE_LABELS_BG: Record<string, string> = {
  brakes: "Керамични спирачки / Апарати",
  wheels: "Алуминиеви джанти",
  head_up: "Head-Up дисплей",
  camera_screen: "360° Камери / Парктроник",
  ambient: "Амбиентно осветление",
  taillights: "Задни стопове",
  power: "Мощност / Двигател",
  headlights: "Предни фарове",
  grille: "Предна решетка",
  mirrors: "Странични огледала",
  roof: "Панорамен покрив",
  sunroof_interior: "Панорама отвътре",
  engine: "Двигател",
  exhaust: "Ауспуси и дифузьор",
  gauges: "Километраж и уреди",
  mileage_odometer: "Реален пробег / Километраж",
  screen_media: "Мултимедия и екран",
  cockpit: "Волан и табло",
  climate: "Климатроник",
  gear_climate: "Скоростен лост и конзола",
  door_audio_memory: "Премиум озвучаване",
  door_panel: "Врата и бутони",
  trunk: "Багажник",
  keys: "Ключове и документи",
  rear_seats: "Задни седалки",
  front_seats: "Предни седалки / Салон",
  int_detail: "Интериорен детайл",
  front_ext: "Предна част",
  rear_ext: "Задна част",
  ext_detail: "Външен детайл",
  side_profile: "Страничен профил",
};

export function getVisualFeatureLabelBg(featureKey?: string | null): string {
  if (!featureKey) return "Общ изглед";
  return VISUAL_FEATURE_LABELS_BG[featureKey] || featureKey;
}

interface VisualFeatureRule {
  featureKey: string;
  match: (low: string, fallbackZone: PhotoZone) => DetectedVisualFeature | null;
}

const CERAMIC_PAINT_COATING_RX =
  /керамич\p{L}*\s+(?:покрити|защит|лак|боя)|керамик\p{L}*\s+(?:покрити|защит|лак|боя|на\s+боята)/iu;
const PANORAMIC_SCREEN_GUARD_RX =
  /панорам\p{L}*\s+(?:mbux|hyperscreen|екран|дисплей|кокпит|табло)/iu;
const INTERIOR_OVERRIDE_FOR_EXT_PACKAGE_RX =
  /волан|седалк|салон|интериор|\binterior\b|табло|екран|дисплей|климатроник|озвуч|амбиент|багажник|врата|врати/iu;

const VISUAL_FEATURE_RULES: ReadonlyArray<VisualFeatureRule> = [
  // 1. Ceramic / performance brakes (dedicated feature so "керамични спирачки" gets its own brake shot
  // and splits cleanly from "джанти" when both are spoken; falls back to ext_wheel if no dedicated brake shot exists)
  {
    featureKey: "brakes",
    match: (low) => {
      if (
        /спирач|карбон[\-\s]*керамич|\bpccb\b|\bbrembo\b|перфориран\p{L}*\s+диск|спирачн\p{L}*\s+апарат|(?:червен|жълт|злат|син|оранжев|зелен)\p{L}*\s+апарат/iu.test(
          low,
        ) ||
        (!CERAMIC_PAINT_COATING_RX.test(low) && /(?:керамич\p{L}*|керамик\p{L}*)/iu.test(low))
      ) {
        return {
          featureKey: "brakes",
          zone: "exterior",
          preferredTags: ["ext_brakes", "ext_wheel", "ext_side_profile", "ext_front_34"],
        };
      }
      return null;
    },
  },
  // 2. Alloy wheels & tires
  {
    featureKey: "wheels",
    match: (low) =>
      /джант|алуфелг|гуми|(?<![\p{L}])гума(?![\p{L}])|колел|runflat|цола|цолов|инча|инчов/iu.test(low)
        ? {
            featureKey: "wheels",
            zone: "exterior",
            preferredTags: ["ext_wheel", "ext_brakes", "ext_side_profile", "ext_front_34"],
          }
        : null,
  },
  // 3. Head-Up Display (windshield projection)
  {
    featureKey: "head_up",
    match: (low) =>
      /head[\-\s]?up|\bhud\b|хед[\-\s]?ъп|хедъп|проекцион\p{L}*\s+дисплей|(?:проекци\p{L}*|дисплей\p{L}*)\s+(?:на|върху|по)\s+(?:предното\s+|челното\s+)?стъкло/iu.test(
        low,
      )
        ? {
            featureKey: "head_up",
            zone: "interior",
            preferredTags: ["int_hud", "int_gauges", "int_cockpit", "int_screen_console"],
          }
        : null,
  },
  // 4. 360° surround / backup parking camera
  {
    featureKey: "camera_screen",
    match: (low) =>
      /(?<!\d)360(?!\d)|триста\s+и\s+шестдесет|камер[аи]|surround\s*view|bird'?s?[\-\s]*eye|птичи\s+поглед|кръгова\s+видимост|кръгов\p{L}*\s+обзор|парк(?:инг)?\s+асистент|автоматично\s+паркиран/iu.test(
        low,
      )
        ? {
            featureKey: "camera_screen",
            zone: "interior",
            preferredTags: ["int_camera_screen", "int_screen_console", "int_cockpit", "int_gear_climate"],
          }
        : null,
  },
  // 5. Cabin ambient LED lighting (checked BEFORE headlights so "LED амбиентно осветление" never hits ext_headlight!)
  {
    featureKey: "ambient",
    match: (low) =>
      /амбиент|ambient|атмосферно\s+осветление|настроение\s+осветление|(?:led|лед)\s+лент|интериорн\p{L}*\s+осветлени|осветлени\p{L}*\s+(?:на|в)\s+(?:салон|интериор|прагов)|подсветк|64\s+цвят|светещ\p{L}*\s+прагов/iu.test(
        low,
      )
        ? {
            featureKey: "ambient",
            zone: "interior",
            preferredTags: ["int_ambient", "int_detail", "int_door_panel", "int_cockpit"],
          }
        : null,
  },
  // 6. Rear taillights (checked BEFORE headlights so "LED стопове" / "задни LED светлини" never hit ext_headlight!)
  {
    featureKey: "taillights",
    match: (low) =>
      /стопов|(?<!старт[\s\-/])(?<![\p{L}])стоп(?![\p{L}])|задн\p{L}*\s+(?:(?:led|лед|oled|матрич\p{L}*)\s+)?(?:светлин|фар|стоп)|(?:led|лед|oled)\s+стоп|динамичн\p{L}*\s+мигач|светлинн\p{L}*\s+лент\p{L}*\s+отзад/iu.test(
        low,
      )
        ? {
            featureKey: "taillights",
            zone: "exterior",
            preferredTags: ["ext_taillight", "ext_rear_34", "ext_rear", "ext_exhaust"],
          }
        : null,
  },
  // 7. Horsepower / performance wording → closest-up shot (engine bay first, then exhaust / grille / headlight)
  {
    featureKey: "power",
    match: (low) =>
      /конски\s+сили|конска\s+сила|(?<![\p{L}\p{N}])к\.?\s?с\.?(?![\p{L}\p{N}])|(?<![\p{L}\p{N}])(?:hp|bhp|ps|nm|kw)(?![\p{L}\p{N}])|мощност|мощен\s+двигател|нютон|въртящ\s+момент|ускорение|0\s*[-–]\s*100|киловат/iu.test(
        low,
      )
        ? {
            featureKey: "power",
            zone: "exterior",
            preferredTags: ["ext_engine", "ext_exhaust", "ext_grille", "ext_headlight"],
          }
        : null,
  },
  // 8. Front headlights (Matrix / Multibeam / LED / Laser / Xenon)
  {
    featureKey: "headlights",
    match: (low) =>
      /фаров|(?<![\p{L}])фар(?![\p{L}])|\bled\b(?!\s+(?:лент|стоп|амбиент|подсвет))|лед\s+(?:фар|светл)|matrix|матрич|multibeam|digital\s+light|laserlight|iq\.?\s*light|ксенон|xenon|биксенон|bi[\-\s]?xenon|лазерн|дневни\s+светлин|адаптивн\p{L}*\s+(?:фар|светлин)|цифрово\s+осветление/iu.test(
        low,
      )
        ? {
            featureKey: "headlights",
            zone: "exterior",
            preferredTags: ["ext_headlight", "ext_front_hero", "ext_front_34", "ext_grille"],
          }
        : null,
  },
  // 9. Front radiator grille & brand emblem
  {
    featureKey: "grille",
    match: (low) =>
      /решетк|бъбрец|panamericana|диамантен\p{L}*\s+решетк|предна\p{L}*\s+емблем|предно\p{L}*\s+лого/iu.test(
        low,
      )
        ? {
            featureKey: "grille",
            zone: "exterior",
            preferredTags: ["ext_grille", "ext_front_hero", "ext_front_34", "ext_headlight"],
          }
        : null,
  },
  // 10. Exterior side wing mirrors & blind-spot indicators
  {
    featureKey: "mirrors",
    match: (low) =>
      !/обратно\s+виждане|вътрешно/i.test(low) &&
      /(?:външн[ио]|страничн[ио]|сгъваеми|асферично|карбонов[ио]|отопляем\p{L}*)[^.!?,;]*огледал|външни\s+огледала|странични\s+огледала|мъртва\s+зона|blind\s*spot|side\s*ass/iu.test(
        low,
      )
        ? {
            featureKey: "mirrors",
            zone: "exterior",
            preferredTags: ["ext_mirror", "ext_front_34", "ext_side_profile", "ext_front_hero"],
          }
        : null,
  },
  // 11. Panoramic glass roof / sunroof (guarded against "панорамен MBUX Hyperscreen дисплей"!)
  {
    featureKey: "roof",
    match: (low, fallbackZone) => {
      if (PANORAMIC_SCREEN_GUARD_RX.test(low)) return null;
      if (
        /панорам|шибедах|(?<![\p{L}])люк(?![\p{L}])|стъклен\s+покрив|карбонов\s+покрив|черен\s+таван|таван\s+(?:с|от)\s+алкантар/iu.test(
          low,
        )
      ) {
        if (
          fallbackZone === "interior" ||
          /интериор|салон|отвътре|вътре|черен\s+таван|таван\s+(?:с|от)\s+алкантар/iu.test(low)
        ) {
          return {
            featureKey: "sunroof_interior",
            zone: "interior",
            preferredTags: ["int_sunroof", "ext_roof", "int_cockpit", "int_front_seats"],
          };
        }
        return {
          featureKey: "roof",
          zone: "exterior",
          preferredTags: ["ext_roof", "int_sunroof", "ext_front_34", "ext_side_profile"],
        };
      }
      return null;
    },
  },
  // 12. Engine bay / motor
  {
    featureKey: "engine",
    match: (low) =>
      /под\s+(?:предния\s+)?капак|двигател|двигателен\s+отсек|(?<![\p{L}])мотор(?![\p{L}])|турбо|битурбо|кубика|куб\.?\s*см|агрегат|\bv(?:6|8|10|12)\b|\bw12\b|\b(?:tsi|tdi|tfsi|cdi|dci)\b|електромотор/iu.test(
        low,
      )
        ? {
            featureKey: "engine",
            zone: "exterior",
            preferredTags: ["ext_engine", "ext_front_34", "ext_front_hero", "ext_side_profile"],
          }
        : null,
  },
  // 13. Exhaust tailpipes & rear diffuser
  {
    featureKey: "exhaust",
    match: (low) =>
      /ауспух|ауспуси|ауспухн|генераци|дифузьор|изпуск|накрайниц|akrapovic|акрапович/i.test(low)
        ? {
            featureKey: "exhaust",
            zone: "exterior",
            preferredTags: ["ext_exhaust", "ext_rear_34", "ext_rear", "ext_taillight"],
          }
        : null,
  },
  // 14. Digital instrument cluster / odometer gauges
  {
    featureKey: "gauges",
    match: (low) =>
      /километраж|скоростомер|уреди|бордови|тахометър|virtual|дигиталн\p{L}*\s+(?:табло|кокпит|уреди|километраж)|виртуалн\p{L}*\s+(?:табло|кокпит)|приборн\p{L}*\s+табло/iu.test(
        low,
      )
        ? {
            featureKey: "gauges",
            zone: "interior",
            preferredTags: ["int_gauges", "int_cockpit", "int_hud", "int_screen_console"],
          }
        : null,
  },
  // 15. Infotainment screen / navigation / CarPlay / MBUX (checked before generic cockpit/dashboard)
  {
    featureKey: "screen_media",
    match: (low) =>
      /навигац|\bnavi\b|мултимеди|екран|дисплей|тъчскрийн|сензор\p{L}*\s+(?:екран|дисплей|панел)|инфотейнмънт|carplay|android|waze|app[\-\s]?connect|mbux|hyperscreen|idrive|\bmmi\b|bluetooth|радио|\bdab\b/iu.test(
        low,
      )
        ? {
            featureKey: "screen_media",
            zone: "interior",
            preferredTags: ["int_screen_console", "int_camera_screen", "int_cockpit", "int_gear_climate"],
          }
        : null,
  },
  // 16. Steering wheel, cockpit & driver assists
  {
    featureKey: "cockpit",
    match: (low) =>
      /волан|мултиволан|пера\s+за\s+превключв|f1\s+пера|табло|арматур|дистроник|адаптивен\s+автопилот|круиз\s+контрол|автопилот|кокпит/iu.test(
        low,
      )
        ? {
            featureKey: "cockpit",
            zone: "interior",
            preferredTags: ["int_cockpit", "int_gauges", "int_screen_console", "int_gear_climate"],
          }
        : null,
  },
  // 17. Climate control (front & rear — checked BEFORE rear_ext so "заден климатроник" / "климатроник отзад" stays interior!)
  {
    featureKey: "climate",
    match: (low) =>
      /климатроник|климатик|зонов|йонизатор|air\s+balance|ароматизатор|термостат/iu.test(low)
        ? {
            featureKey: "climate",
            zone: "interior",
            preferredTags: ["int_climate", "int_gear_climate", "int_screen_console", "int_cockpit"],
          }
        : null,
  },
  // 18. Gear shifter, transmission, drive modes & center console
  {
    featureKey: "gear_climate",
    match: (low) =>
      /скоростна\s+кутия|скоростен\s+лост|автоматичн\p{L}*\s+(?:скорост\p{L}*\s+)?кути|автоматик|(?<![\p{L}])автомат(?![\p{L}])|\bdsg\b|s[\-\s]?tronic|tiptronic|steptronic|[79]g[\-\s]?tronic|\bpdk\b|старт[\s\/\-]*стоп|безключов|keyless|sport\s+chrono|централн\p{L}*\s+конзол|режими\s+на\s+(?:каране|шофиране)|drive\s+select|dynamic\s+select|безжично\s+зареждан|индуктивно\s+заряд|подлакътник|поставки\s+за\s+чаши/iu.test(
        low,
      )
        ? {
            featureKey: "gear_climate",
            zone: "interior",
            preferredTags: ["int_gear_climate", "int_climate", "int_screen_console", "int_cockpit"],
          }
        : null,
  },
  // 19. Premium audio system & speaker grilles
  {
    featureKey: "door_audio_memory",
    match: (low) =>
      /озвуч|аудио|тонколон|колонк|високоговорител|субуфер|говорител|burmester|bose|harman|kardon|bowers|wilkins|meridian|bang|olufsen|dynaudio|naim|focal|canton|mark\s+levinson|infinity|\bjbl\b|\bbeats\b|sonos|\bakg\b|mcintosh|b&o|b&w/iu.test(
        low,
      )
        ? {
            featureKey: "door_audio_memory",
            zone: "interior",
            preferredTags: ["int_audio", "int_door_panel", "int_detail", "int_front_seats"],
          }
        : null,
  },
  // 20. Inner door panel, memory buttons & soft-close doors
  {
    featureKey: "door_panel",
    match: (low) =>
      /вакуум|soft\s*close|кора\s+на\s+врат|кори\s+на\s+врат|бутон\p{L}*\s+(?:на|по)\s+врат|безрамкови\s+врати|ел\.?\s*стъкла|електрически\s+стъкла/iu.test(
        low,
      )
        ? {
            featureKey: "door_panel",
            zone: "interior",
            preferredTags: ["int_door_panel", "int_front_seats", "int_detail", "int_cockpit"],
          }
        : null,
  },
  // 21. Trunk / cargo compartment (checked BEFORE rear_ext)
  {
    featureKey: "trunk",
    match: (low) =>
      /багажник|багажно|товарно\s+пространство|обем\p{L}*\s+на\s+багаж/iu.test(low)
        ? {
            featureKey: "trunk",
            zone: "interior",
            preferredTags: ["int_trunk", "ext_rear", "ext_rear_34", "int_rear_seats"],
          }
        : null,
  },
  // 22. Car keys & service booklet
  {
    featureKey: "keys",
    match: (low) =>
      /два\s+ключа|2\s+ключа|ключове|резервен\s+ключ|смарт\s+ключ|сервизн\p{L}*\s+книжк/iu.test(low)
        ? {
            featureKey: "keys",
            zone: "interior",
            preferredTags: ["int_key_fob", "int_detail", "int_cockpit", "int_screen_console"],
          }
        : null,
  },
  // 23. Rear passenger seats & rear cabin space (checked BEFORE rear_ext so "отзад ... седалки" stays interior!)
  {
    featureKey: "rear_seats",
    match: (low) =>
      /задн\p{L}*\s+седалк|задната\s+редица|втори\s+ред|трети\s+ред|7\s+места|седемместен|isofix|изофикс|задна.*щора|задни\s+щори|(?:място|простор)\s+отзад|пътниците\s+отзад|отзад[^.!?,;]*седалк/iu.test(
        low,
      )
        ? {
            featureKey: "rear_seats",
            zone: "interior",
            preferredTags: ["int_rear_seats", "int_front_seats", "int_door_panel", "int_cockpit"],
          }
        : null,
  },
  // 24. Front seats, leather/alcantara upholstery, heating/ventilation/massage/memory
  {
    featureKey: "front_seats",
    match: (low) =>
      /седалк|кожа|кожен|напа|\bnappa\b|алкантар|велур|подгрев|отопляем|обдухван|вентилац|масаж|лумбал|памет|\bmemory\b|рекаро|корита|(?:кожен|спортен|луксозен|алкантара|велурен|двуцветен|светъл|тъмен|черен|бял|кафяв|червен|комфортен)\s+салон|салон\s+(?:от|с)\s+(?:кожа|алкантар)/iu.test(
        low,
      )
        ? {
            featureKey: "front_seats",
            zone: "interior",
            preferredTags: ["int_front_seats", "int_door_panel", "int_rear_seats", "int_cockpit"],
          }
        : null,
  },
  // 25. Interior trim details (carbon/wood trim, aluminum pedals, door sills, mats)
  {
    featureKey: "int_detail",
    match: (low) =>
      /карбонов\p{L}*\s+(?:лайсн|детайл|интериор|вложк|декор)|дървен\p{L}*\s+(?:лайсн|детайл|декор)|махагон|пиано\s+лак|педали|прагов|контраст\p{L}*\s+шев|стелки|аналогов\p{L}*\s+часовник/iu.test(
        low,
      )
        ? {
            featureKey: "int_detail",
            zone: "interior",
            preferredTags: ["int_detail", "int_cockpit", "int_door_panel", "int_gear_climate"],
          }
        : null,
  },
  // 26. Front exterior stance / bumper / hood
  {
    featureKey: "front_ext",
    match: (low) =>
      /отпред|предн\p{L}*\s+(?:част|броня|визия|сплитер)|предница|лицето\s+на|(?<!под\s)(?<!под\sпредния\s)преден\s+капак/iu.test(
        low,
      )
        ? {
            featureKey: "front_ext",
            zone: "exterior",
            preferredTags: ["ext_front_hero", "ext_front_34", "ext_grille", "ext_headlight"],
          }
        : null,
  },
  // 27. Rear exterior view / bumper / spoiler / parking sensors
  {
    featureKey: "rear_ext",
    match: (low) =>
      !/камер[аи]|360|surround|седалк|климатроник|багажник/iu.test(low) &&
      /отзад|задн\p{L}*\s+(?:част|броня|визия)|спойлер|крило|тониран|задно\s+стъкло|сензори\s+за\s+паркиран|парктроник|\bpdc\b/iu.test(
        low,
      )
        ? {
            featureKey: "rear_ext",
            zone: "exterior",
            preferredTags: ["ext_rear_34", "ext_rear", "ext_taillight", "ext_exhaust"],
          }
        : null,
  },
  // 28. Exterior specific details (tow hitch, badges, exterior carbon trim)
  {
    featureKey: "ext_detail",
    match: (low) =>
      /теглич|ремарке|карбонов\p{L}*\s+сплитер|въздухозаборник|емблем/iu.test(
        low,
      )
        ? {
            featureKey: "ext_detail",
            zone: "exterior",
            preferredTags: ["ext_detail", "ext_rear_34", "ext_front_34", "ext_rear"],
          }
        : null,
  },
  // 29. Side profile, suspension, AWD & exterior sport styling packages (guarded against interior lines)
  {
    featureKey: "side_profile",
    match: (low) =>
      !INTERIOR_OVERRIDE_FOR_EXT_PACKAGE_RX.test(low) &&
      /профил|силует|страничн\p{L}*\s+(?:лини|изглед)|отстрани|окачван|suspension|airmatic|pasm|4x4|4matic|xdrive|quattro|4motion|awd|shadow\s+line|нощен\s+пакет|night\s+пакет|black\s+пакет|m\s+пакет|mpack|s[\-\s]?line|amg\s+line|r[\-\s]?line|gt\s+line/iu.test(
        low,
      )
        ? {
            featureKey: "side_profile",
            zone: "exterior",
            preferredTags: ["ext_side_profile", "ext_front_34", "ext_rear_34", "ext_front_hero"],
          }
        : null,
  },
];

export function detectVisualFeatureFromText(
  text: string,
  fallbackZone: PhotoZone = "exterior",
): DetectedVisualFeature {
  const low = String(text || "").toLowerCase();
  if (low.trim()) {
    for (const rule of VISUAL_FEATURE_RULES) {
      const hit = rule.match(low, fallbackZone);
      if (hit) return hit;
    }
  }

  const inferredZone = detectZoneFromBulgarianText(low, fallbackZone);
  return {
    featureKey: null,
    zone: inferredZone,
    preferredTags:
      inferredZone === "interior"
        ? ["int_cockpit", "int_front_seats", "int_screen_console", "int_rear_seats"]
        : ["ext_front_34", "ext_front_hero", "ext_side_profile", "ext_rear_34", "ext_rear"],
  };
}

/**
 * Extracts ALL visual automotive features present in a text (such as a photo's rich
 * Gemini Vision description + exactBadgeBg + visibleFeaturesBg) without earlier rules
 * masking other clearly visible details in the same frame!
 */
export function detectAllVisualFeaturesFromText(
  text: string,
  fallbackZone: PhotoZone = "exterior",
): DetectedVisualFeature[] {
  const low = String(text || "").toLowerCase();
  if (!low.trim()) return [];
  const results: DetectedVisualFeature[] = [];
  const seen = new Set<string>();
  for (const rule of VISUAL_FEATURE_RULES) {
    const hit = rule.match(low, fallbackZone);
    if (hit && hit.featureKey && !seen.has(hit.featureKey)) {
      seen.add(hit.featureKey);
      results.push(hit);
    }
  }
  return results;
}

/**
 * Infers the most accurate PhotoShotTag & zone from a Bulgarian manual/AI photo label
 * (e.g. "Керамични спирачки" -> ext_brakes, "360° Камера" -> int_camera_screen, "Преден 3/4" -> ext_front_34).
 */
export function inferShotTagFromBulgarianLabel(
  labelText: string,
  fallbackZone: PhotoZone = "exterior",
): { zone: PhotoZone; shotTag: PhotoShotTag } | null {
  const low = String(labelText || "").toLowerCase().trim();
  if (low.length < 2) return null;

  if (/преден\s*3\s*\/\s*4|три[\-\s]*четвърти\s*отпред/iu.test(low)) {
    return { zone: "exterior", shotTag: "ext_front_34" };
  }
  if (/заден\s*3\s*\/\s*4|три[\-\s]*четвърти\s*отзад/iu.test(low)) {
    return { zone: "exterior", shotTag: "ext_rear_34" };
  }
  if (/външен\s+детайл/iu.test(low)) {
    return { zone: "exterior", shotTag: "ext_detail" };
  }
  if (/интериорен\s+детайл/iu.test(low)) {
    return { zone: "interior", shotTag: "int_detail" };
  }

  const feat = detectVisualFeatureFromText(low, fallbackZone);
  if (feat.featureKey && feat.preferredTags.length > 0) {
    return { zone: feat.zone, shotTag: feat.preferredTags[0] };
  }
  return null;
}

const MILEAGE_ODOMETER_CLAUSE_RX =
  /(?:реал(?:ен|ни)\s+)?пробег|реални\s+километр|\d[\d\s.]*\s*(?:хиляди\s+)?километр|\d[\d\s.]*\s*км(?![\p{L}])/iu;

function photoMatchesOdometerGauges(p: ClassifiedPhoto): boolean {
  if (p.shotTag === "int_gauges") return true;
  if (p.secondaryShotTags?.includes("int_gauges")) return true;
  const meta = `${p.exactBadgeBg || ""} ${p.visualDescriptionBg || ""} ${(p.visibleFeaturesBg || []).join(" ")} ${p.zoneReason || ""}`;
  return /километраж|скоростомер|пробег|уреди|virtual\s+cockpit|дигиталн\p{L}*\s+табло/iu.test(meta);
}

const FRONT_EXT_ONLY_TAGS = new Set<PhotoShotTag>([
  "ext_front_hero",
  "ext_headlight",
  "ext_grille",
  "ext_engine",
]);
const REAR_EXT_ONLY_TAGS = new Set<PhotoShotTag>([
  "ext_rear",
  "ext_rear_34",
  "ext_taillight",
  "ext_exhaust",
]);
const FRONT_EXT_FEATURES = new Set(["headlights", "grille", "front_ext", "engine"]);
const REAR_EXT_FEATURES = new Set(["taillights", "exhaust", "rear_ext"]);
const FRONT_CABIN_FEATURES = new Set([
  "head_up",
  "camera_screen",
  "gauges",
  "mileage_odometer",
  "cockpit",
  "screen_media",
  "climate",
  "gear_climate",
  "front_seats",
  "ambient",
  "door_audio_memory",
  "door_panel",
]);
const REAR_CABIN_FEATURES = new Set(["rear_seats", "trunk"]);

function getPhotoMetadataFeatureKeys(p: ClassifiedPhoto): Set<string> {
  const meta = [
    p.exactBadgeBg || "",
    p.visualDescriptionBg || "",
    ...(p.visibleFeaturesBg || []),
    p.shotLabelBg || "",
    p.zoneReason || "",
  ]
    .join(" ")
    .trim();
  if (!meta) return new Set();
  const feats = detectAllVisualFeaturesFromText(meta, p.zone);
  return new Set(feats.map((f) => f.featureKey).filter((k): k is string => Boolean(k)));
}

function getPhotoExactBadgeFeatureKeys(p: ClassifiedPhoto): Set<string> {
  const badge = [p.exactBadgeBg || "", ...(p.visibleFeaturesBg || [])].join(" ").trim();
  if (!badge) return new Set();
  const feats = detectAllVisualFeaturesFromText(badge, p.zone);
  return new Set(feats.map((f) => f.featureKey).filter((k): k is string => Boolean(k)));
}

function pickBestPhotoForClause(params: {
  zone: PhotoZone;
  preferredTags: PhotoShotTag[];
  featureKey?: string | null;
  hasSpecificFeature: boolean;
  preferredIds: string[];
  pool: ClassifiedPhoto[];
  fallbackPool: ClassifiedPhoto[];
  recentlyUsedIds: string[];
  clauseText?: string;
}): { photo: ClassifiedPhoto; matchQuality: "exact" | "related" | "fallback" } | undefined {
  const {
    preferredTags,
    featureKey,
    hasSpecificFeature,
    preferredIds,
    pool,
    fallbackPool,
    recentlyUsedIds,
    clauseText = "",
  } = params;

  // Cross-zone expansion: if `preferredTags` explicitly contains tags from the other zone
  // (e.g. `ext_roof` when speaking about panoramic roof in interior, `int_sunroof` in exterior,
  // `ext_rear` for trunk, `int_gauges` for odometer mileage), include those exact cross-zone matches!
  const crossZonePreferredTags = new Set<PhotoShotTag>(
    preferredTags.filter(
      (tag) =>
        (params.zone === "interior" && tag.startsWith("ext_")) ||
        (params.zone === "exterior" && tag.startsWith("int_")),
    ),
  );
  const crossZoneExtras: ClassifiedPhoto[] = [];
  if (hasSpecificFeature && crossZonePreferredTags.size > 0 && fallbackPool.length > 0) {
    for (const fp of fallbackPool) {
      const hasTagMatch =
        (fp.shotTag && crossZonePreferredTags.has(fp.shotTag)) ||
        (fp.secondaryShotTags?.some((t) => crossZonePreferredTags.has(t)) ?? false);
      const hasFeatMatch =
        Boolean(featureKey) && getPhotoMetadataFeatureKeys(fp).has(featureKey!);
      if (hasTagMatch || hasFeatMatch) {
        crossZoneExtras.push(fp);
      }
    }
  }

  const basePool = pool.length > 0 ? pool : fallbackPool;
  if (basePool.length === 0 && crossZoneExtras.length === 0) return undefined;
  const searchPool: ClassifiedPhoto[] =
    crossZoneExtras.length > 0
      ? [
          ...basePool,
          ...crossZoneExtras.filter((extra) => !basePool.some((bp) => bp.id === extra.id)),
        ]
      : basePool;

  const preferredSet = new Set(preferredIds);
  const preferredTagSet = new Set(preferredTags);
  const lastId = recentlyUsedIds[recentlyUsedIds.length - 1];
  const recentSet = new Set(recentlyUsedIds.slice(-3));
  const clauseMentionsRearClimate =
    featureKey === "climate" && /задн\p{L}*\s+климатроник|климатроник\s+отзад/iu.test(clauseText);

  let best: ClassifiedPhoto = searchPool[0];
  let bestScore = -1e9;
  let bestQuality: "exact" | "related" | "fallback" = "fallback";

  for (let i = 0; i < searchPool.length; i++) {
    const p = searchPool[i];
    let score = 0;
    let quality: "exact" | "related" | "fallback" = hasSpecificFeature ? "fallback" : "related";

    if (hasSpecificFeature) {
      const primaryTag = preferredTags[0];
      const secondaryTag = preferredTags[1];
      const tertiaryTag = preferredTags[2];
      const fourthTag = preferredTags[3];

      const secTags = p.secondaryShotTags || [];
      const metaFeatKeys = featureKey ? getPhotoMetadataFeatureKeys(p) : new Set<string>();
      const badgeFeatKeys = featureKey ? getPhotoExactBadgeFeatureKeys(p) : new Set<string>();
      const hasBadgeFeatureMatch = Boolean(featureKey && badgeFeatKeys.has(featureKey));
      const hasMetaFeatureMatch = Boolean(featureKey && metaFeatKeys.has(featureKey));
      const hasSecondaryPrimaryTag = Boolean(primaryTag && secTags.includes(primaryTag));
      const hasSecondaryAnyPrefTag = secTags.some((t) => preferredTagSet.has(t));

      // Strong deterministic lock onto the matching spoken feature's exact photo —
      // intentionally dominates recency penalties across ALL preferred tag tiers so a matching
      // or related photo is ALWAYS chosen over an unrelated unused shot (like rear/trunk/key fob)!
      if (p.shotTag === primaryTag) {
        score += 320;
        quality = "exact";
      } else if (hasBadgeFeatureMatch) {
        score += p.visionVerified || p.manualOverride ? 335 : 305;
        quality = "exact";
      } else if (hasSecondaryPrimaryTag) {
        score += 255;
        quality = "exact";
      } else if (secondaryTag && p.shotTag === secondaryTag) {
        score += 210;
        quality = "related";
      } else if (hasMetaFeatureMatch) {
        score += 205;
        quality = "exact";
      } else if (tertiaryTag && p.shotTag === tertiaryTag) {
        score += 155;
        quality = "related";
      } else if (fourthTag && p.shotTag === fourthTag) {
        score += 115;
        quality = "related";
      } else if (hasSecondaryAnyPrefTag) {
        score += 125;
        quality = "related";
      }

      // Also boost when both primaryTag AND verified badge agree (e.g. ext_brakes + "Керамични спирачки")
      if (p.shotTag === primaryTag && hasBadgeFeatureMatch) {
        score += 35;
      }

      // CLIP / SigLIP continuous visual feature similarity bonus
      const primaryClipScore = primaryTag ? (p.featureScores?.[primaryTag] ?? 0) : 0;
      score += primaryClipScore * 110;
      if (secondaryTag) {
        score += (p.featureScores?.[secondaryTag] ?? 0) * 35;
      }
      if (quality === "fallback" && primaryClipScore >= 0.45) {
        quality = "exact";
      }

      // Strong anti-conflict penalties: NEVER let an unrelated close-up or opposite-end shot steal a detail!
      const isDirectlyMatched = quality !== "fallback";
      if (!isDirectlyMatched && p.shotTag) {
        if (DETAIL_CLOSEUP_SHOT_TAGS.has(p.shotTag)) {
          score -= 135;
        }
        if (featureKey && FRONT_EXT_FEATURES.has(featureKey) && REAR_EXT_ONLY_TAGS.has(p.shotTag)) {
          score -= 150;
        } else if (
          featureKey &&
          REAR_EXT_FEATURES.has(featureKey) &&
          FRONT_EXT_ONLY_TAGS.has(p.shotTag)
        ) {
          score -= 150;
        } else if (featureKey && FRONT_CABIN_FEATURES.has(featureKey)) {
          if (p.shotTag === "int_trunk" || p.shotTag === "int_key_fob") {
            score -= 150;
          } else if (p.shotTag === "int_rear_seats" && !clauseMentionsRearClimate) {
            score -= 110;
          }
        } else if (featureKey && REAR_CABIN_FEATURES.has(featureKey)) {
          if (p.shotTag === "int_key_fob" || p.shotTag === "int_hud" || p.shotTag === "int_gauges") {
            score -= 135;
          }
        }
      }

      // Mild tie-breaker favoring segment-assigned photos
      if (preferredSet.has(p.id)) score += 8;

      // Prefer a different angle if MULTIPLE photos show the same detail, while ALWAYS reusing
      // the single matching / related photo rather than jumping to an unrelated part of the car!
      if (p.id === lastId && searchPool.length > 1) score -= 40;
      else if (recentSet.has(p.id)) score -= 15;
      else if (!recentlyUsedIds.includes(p.id)) score += 12;
    } else {
      // Generic intro / transition / pricing clause: prefer wide whole-car / whole-cabin shots over close-ups
      if (p.shotTag) {
        const tagIdx = preferredTags.indexOf(p.shotTag);
        if (tagIdx === 0) {
          score += 52;
          quality = "exact";
        } else if (tagIdx === 1) {
          score += 38;
          quality = "exact";
        } else if (tagIdx === 2) {
          score += 24;
          quality = "related";
        }
        if (DETAIL_CLOSEUP_SHOT_TAGS.has(p.shotTag)) {
          score -= 75;
          quality = "fallback";
        }
      }

      if (preferredSet.has(p.id)) score += 12;

      if (p.id === lastId && searchPool.length > 1) score -= 90;
      else if (recentSet.has(p.id)) score -= 35;
      else if (!recentlyUsedIds.includes(p.id)) score += 18;
    }

    score += (p.zoneConfidence || 0.8) * 6 - i * 0.15;

    if (score > bestScore) {
      bestScore = score;
      best = p;
      bestQuality = quality;
    }
  }

  return { photo: best, matchQuality: bestQuality };
}

/**
 * Estimates proportional word-level timings directly from a segment's text when exact TTS
 * wordTimings are not yet available (used for instant 0ms UI preview & sparse-TTS fallback).
 */
function buildEstimatedWordTimingsForSegment(
  seg: ScriptSegment,
  startSec: number,
  endSec: number,
): WordTiming[] {
  const tokens = splitCleanDisplayTokens(String(seg.text || "").trim());
  if (tokens.length === 0) return [];
  const totalDur = Math.max(0.4, endSec - startSec);
  const weights = tokens.map((tok) => {
    const cleanLen = Math.max(2, tok.replace(/[^\p{L}\p{N}]/gu, "").length);
    const punctPause = /[.!?…]$/.test(tok) ? 3.2 : /[,;:—–]$/.test(tok) ? 1.8 : 0;
    return cleanLen + 2.2 + punctPause;
  });
  const sumW = Math.max(1, weights.reduce((a, b) => a + b, 0));
  const out: WordTiming[] = [];
  let cursor = startSec;
  for (let i = 0; i < tokens.length; i++) {
    const next = i === tokens.length - 1 ? endSec : cursor + (totalDur * weights[i]) / sumW;
    out.push({
      word: tokens[i],
      start: Number(cursor.toFixed(3)),
      end: Number(Math.max(cursor + 0.05, next).toFixed(3)),
      zone: seg.zone,
      segmentId: seg.id,
    });
    cursor = next;
  }
  return out;
}

/**
 * Finds an exact internal word boundary inside a punctuation-free clause when TWO OR MORE
 * distinct visual details are spoken consecutively (even without commas or "и"/"с" connectors,
 * e.g. "20-цолови джанти керамични спирачки" or "зад волана е дигиталният километраж").
 */
function findImplicitMultiFeatureSplitIndex(
  words: WordTiming[],
  baseZone: PhotoZone,
): { splitIdx: number; leftFeat: DetectedVisualFeature; rightFeat: DetectedVisualFeature } | null {
  if (words.length < 4) return null;

  // Precompute single-word & 2-word feature anchors in spoken order
  const tokenFeatures: Array<string | null> = words.map((w, idx) => {
    const single = detectVisualFeatureFromText(w.word, baseZone);
    if (single.featureKey) return single.featureKey;
    if (idx + 1 < words.length) {
      const pair = detectVisualFeatureFromText(`${w.word} ${words[idx + 1].word}`, baseZone);
      if (pair.featureKey) return pair.featureKey;
    }
    return null;
  });

  // Find the first transition from one concrete feature to a DIFFERENT concrete feature
  let firstFeatKey: string | null = null;
  for (let i = 0; i < words.length; i++) {
    const fk = tokenFeatures[i];
    if (!fk) continue;
    if (!firstFeatKey) {
      firstFeatKey = fk;
      continue;
    }
    if (fk !== firstFeatKey) {
      // Back up 1 word if the preceding word is a short modifier/adjective/preposition (e.g. "дигиталният километраж", "керамични спирачки", "матрични фарове")
      let splitIdx = i;
      if (splitIdx >= 2 && tokenFeatures[splitIdx - 1] === null) {
        const prevClean = words[splitIdx - 1].word.replace(/[^\p{L}\p{N}-]/gu, "").toLowerCase();
        const isModifierOrPrep =
          /^(?:с|със|и|а|на|по|от|до|пред|зад|при|във|в|матричн\p{L}*|лазерн\p{L}*|адаптивн\p{L}*|спортн\p{L}*|кожен\p{L}*|дигиталн\p{L}*|виртуалн\p{L}*|алуминиев\p{L}*|керамич\p{L}*|панорам\p{L}*|премиум|оригинал\p{L}*|електрическ\p{L}*|предн\p{L}*|задн\p{L}*|външн\p{L}*|вътрешн\p{L}*|двузонов\p{L}*|тризонов\p{L}*|четиризонов\p{L}*|многозонов\p{L}*|автоматичн\p{L}*|голям\p{L}*|широк\p{L}*|\d+-?цолов\p{L}*|\d+°?)$/iu.test(
            prevClean,
          );
        if (isModifierOrPrep && splitIdx - 1 >= 1) {
          splitIdx = splitIdx - 1;
        }
      }
      if (splitIdx >= 1 && splitIdx <= words.length - 1) {
        const leftText = words
          .slice(0, splitIdx)
          .map((w) => w.word)
          .join(" ");
        const rightText = words
          .slice(splitIdx)
          .map((w) => w.word)
          .join(" ");
        const leftFeat = detectVisualFeatureFromText(leftText, baseZone);
        const rightFeat = detectVisualFeatureFromText(rightText, leftFeat.zone);
        if (
          leftFeat.featureKey !== null &&
          rightFeat.featureKey !== null &&
          leftFeat.featureKey !== rightFeat.featureKey
        ) {
          return { splitIdx, leftFeat, rightFeat };
        }
      }
    }
  }
  return null;
}

/**
 * Builds a clause-level & feature-matched Exterior <-> Interior visual timeline locked to exact TTS word timings:
 * - Splits at punctuation, conjunctions/prepositions, intro verbs, AND punctuation-free consecutive details
 *   so EVERY spoken detail ("керамични спирачки", "алуминиеви джанти", "LED стопове", "волан", "360° камери",
 *   "Head-Up дисплей", "амбиентно осветление", "багажник", "реален пробег", etc.) triggers its matching photo.
 * - Uses primary `shotTag`, `secondaryShotTags`, `exactBadgeBg`, `visualDescriptionBg`, `visibleFeaturesBg`,
 *   and CLIP/SigLIP `featureScores`, plus anti-conflict penalties so an unrelated photo NEVER steals a detail.
 * - Honors manual user-pinned photo overrides (`seg.clausePhotoOverrides`) 1:1 across preview and render.
 * - Generic intro/leasing/CTA clauses stay on wide/full views so close-ups are saved for when their feature is spoken.
 */
export function buildClauseSyncedShotTimeline(
  car: Pick<CarListing, "photos">,
  timedSegments: ScriptSegment[],
  wordTimings: WordTiming[],
): SyncedTimelineSlot[] {
  const activePhotos = car.photos.filter((p) => !p.excluded);
  if (activePhotos.length === 0) return [];

  const photoById = new Map<string, ClassifiedPhoto>(activePhotos.map((p) => [p.id, p]));
  const extPool = activePhotos.filter((p) => p.zone === "exterior");
  const intPool = activePhotos.filter((p) => p.zone === "interior");
  const hasOdometerPhoto = activePhotos.some(photoMatchesOdometerGauges);

  const slots: SyncedTimelineSlot[] = [];
  const usedIds: string[] = [];

  for (let segIdx = 0; segIdx < timedSegments.length; segIdx++) {
    const seg = timedSegments[segIdx];
    const wordEstDur = Math.max(
      2.6,
      seg.text.trim().split(/\s+/).filter(Boolean).length * 0.44,
    );
    const sStart = seg.startSec ?? (slots.length > 0 ? slots[slots.length - 1].endSec : 0);
    const sEnd = Math.max(sStart + 0.4, seg.endSec ?? sStart + wordEstDur);
    const rawSegWords = wordTimings.filter((w) => w.segmentId === seg.id);
    const segWords =
      rawSegWords.length >= 2
        ? rawSegWords
        : buildEstimatedWordTimingsForSegment(seg, sStart, sEnd);

    interface RawClause {
      startSec: number;
      endSec: number;
      words: WordTiming[];
      text: string;
      zone: PhotoZone;
      feat: DetectedVisualFeature;
      forcedSplitParentKey?: string;
    }

    const detectClauseFeatureWithMileage = (
      clauseText: string,
      fallbackZone: PhotoZone,
    ): DetectedVisualFeature => {
      const base = detectVisualFeatureFromText(clauseText, fallbackZone);
      if (
        base.featureKey === null &&
        hasOdometerPhoto &&
        MILEAGE_ODOMETER_CLAUSE_RX.test(clauseText)
      ) {
        return {
          featureKey: "mileage_odometer",
          zone: "interior",
          preferredTags: ["int_gauges", "int_cockpit"],
        };
      }
      return base;
    };

    const rawPunctChunks: RawClause[] = [];
    if (segWords.length >= 2) {
      let curWords: WordTiming[] = [];
      for (let wi = 0; wi < segWords.length; wi++) {
        const w = segWords[wi];
        curWords.push(w);
        const endsPhrase = /[.!?…—–,;:]$/.test(w.word.trim());
        const isLastWord = wi === segWords.length - 1;

        if (isLastWord || endsPhrase) {
          const text = curWords.map((cw) => cw.word).join(" ");
          const cStart =
            rawPunctChunks.length === 0 ? sStart : rawPunctChunks[rawPunctChunks.length - 1].endSec;
          const cEnd = isLastWord
            ? sEnd
            : Math.min(sEnd, (w.end + (segWords[wi + 1]?.start ?? w.end)) * 0.5);
          const feat = detectClauseFeatureWithMileage(text, seg.zone);

          rawPunctChunks.push({
            startSec: cStart,
            endSec: Math.max(cStart + 0.2, cEnd),
            words: [...curWords],
            text,
            zone: feat.zone,
            feat,
          });
          curWords = [];
        }
      }
    }

    // Split conjunction/preposition/verb-joined multi-feature phrases (e.g. "21-цолови джанти и керамични спирачки",
    // "360-градусови камери и Head-Up дисплей", "спортни джанти с керамични спирачки",
    // "Този Mercedes-Benz E-Class 2022 има панорамен покрив") plus punctuation-free consecutive details!
    const DETAIL_SPLIT_CONNECTORS = new Set([
      "и",
      "плюс",
      "както",
      "също",
      "с",
      "със",
      "а",
      "като",
      "но",
    ]);
    const INTRO_VERB_SPLITTERS = new Set([
      "има",
      "предлага",
      "разполага",
      "включва",
      "добавя",
      "получавате",
      "виждаме",
      "крие",
    ]);

    const splitConjunctionChunk = (chunk: RawClause, depth = 0): RawClause[] => {
      if (depth > 8 || chunk.words.length < 3) return [chunk];
      for (let k = 1; k < chunk.words.length - 1; k++) {
        const rawTok = chunk.words[k].word.trim();
        const cleanTok = rawTok.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "").toLowerCase();
        const isSepSym = /^[-–—/+]$/.test(rawTok);
        const isConnector = DETAIL_SPLIT_CONNECTORS.has(cleanTok) || isSepSym;
        const isIntroVerb = INTRO_VERB_SPLITTERS.has(cleanTok);

        if (isConnector || isIntroVerb) {
          // Avoid splitting numeric phrases like "триста и шестдесет"
          const prevClean = chunk.words[k - 1].word.replace(/[^\p{L}\p{N}]/gu, "").toLowerCase();
          if (
            cleanTok === "и" &&
            /^(?:сто|двеста|триста|четиристотин|петстотин|хиляда|хиляди|\d+)$/iu.test(prevClean)
          ) {
            continue;
          }
          const leftWords = chunk.words.slice(0, k);
          const rightWords = chunk.words.slice(k);
          const leftText = leftWords.map((w) => w.word).join(" ");
          const rightText = rightWords.map((w) => w.word).join(" ");
          const leftFeat = detectClauseFeatureWithMileage(leftText, chunk.zone);
          const rightFeat = detectClauseFeatureWithMileage(rightText, leftFeat.zone);
          const distinctFeatures =
            isConnector &&
            leftFeat.featureKey !== null &&
            rightFeat.featureKey !== null &&
            leftFeat.featureKey !== rightFeat.featureKey;
          const splitT = Math.max(
            chunk.startSec + 0.22,
            Math.min(
              chunk.endSec - 0.22,
              (chunk.words[k - 1].end + chunk.words[k].start) * 0.5,
            ),
          );
          const introThenFeature =
            (cleanTok === "с" || cleanTok === "със" || cleanTok === "и" || isIntroVerb) &&
            leftWords.length >= (isIntroVerb ? 5 : 4) &&
            rightWords.length >= 2 &&
            leftFeat.featureKey === null &&
            rightFeat.featureKey !== null &&
            splitT - chunk.startSec >= 1.0 &&
            chunk.endSec - splitT >= 0.5;
          if (distinctFeatures || introThenFeature) {
            const leftChunk: RawClause = {
              startSec: chunk.startSec,
              endSec: splitT,
              words: leftWords,
              text: leftText,
              zone: leftFeat.zone,
              feat: leftFeat,
            };
            const rightChunk: RawClause = {
              startSec: splitT,
              endSec: chunk.endSec,
              words: rightWords,
              text: rightText,
              zone: rightFeat.zone,
              feat: rightFeat,
            };
            return [leftChunk, ...splitConjunctionChunk(rightChunk, depth + 1)];
          }
        }
      }

      // Fallback: detect consecutive distinct features without commas/connectors
      const implicitSplit = findImplicitMultiFeatureSplitIndex(chunk.words, chunk.zone);
      if (implicitSplit) {
        const { splitIdx, leftFeat, rightFeat } = implicitSplit;
        const leftWords = chunk.words.slice(0, splitIdx);
        const rightWords = chunk.words.slice(splitIdx);
        const splitT = Math.max(
          chunk.startSec + 0.24,
          Math.min(
            chunk.endSec - 0.24,
            (chunk.words[splitIdx - 1].end + chunk.words[splitIdx].start) * 0.5,
          ),
        );
        if (splitT - chunk.startSec >= 0.35 && chunk.endSec - splitT >= 0.35) {
          const leftChunk: RawClause = {
            startSec: chunk.startSec,
            endSec: splitT,
            words: leftWords,
            text: leftWords.map((w) => w.word).join(" "),
            zone: leftFeat.zone,
            feat: leftFeat,
          };
          const rightChunk: RawClause = {
            startSec: splitT,
            endSec: chunk.endSec,
            words: rightWords,
            text: rightWords.map((w) => w.word).join(" "),
            zone: rightFeat.zone,
            feat: rightFeat,
          };
          return [leftChunk, ...splitConjunctionChunk(rightChunk, depth + 1)];
        }
      }

      return [chunk];
    };

    const atomicChunks: RawClause[] = rawPunctChunks.flatMap((c) => splitConjunctionChunk(c, 0));

    // Smart merge: coalesce short un-featured intro phrases forward & keep EVERY distinct detail separate
    const mergedClauses: RawClause[] = [];
    for (let i = 0; i < atomicChunks.length; i++) {
      const chunk = atomicChunks[i];
      const dur = chunk.endSec - chunk.startSec;

      if (
        chunk.feat.featureKey === null &&
        dur < 1.35 &&
        i + 1 < atomicChunks.length &&
        (slots.length > 0 || mergedClauses.length > 0)
      ) {
        const next = atomicChunks[i + 1];
        const combinedText = `${chunk.text} ${next.text}`;
        const combinedFeat = detectClauseFeatureWithMileage(combinedText, next.zone);
        const resolvedFeat = next.feat.featureKey ? next.feat : combinedFeat;
        atomicChunks[i + 1] = {
          startSec: chunk.startSec,
          endSec: next.endSec,
          words: [...chunk.words, ...next.words],
          text: combinedText,
          zone: resolvedFeat.zone,
          feat: resolvedFeat,
        };
        continue;
      }

      const prev = mergedClauses[mergedClauses.length - 1];
      const sameFeatureCanMerge =
        prev !== undefined &&
        prev.feat.featureKey !== null &&
        chunk.feat.featureKey === prev.feat.featureKey &&
        chunk.endSec - prev.startSec <= 3.8;

      const shortNeutralTrailing =
        prev !== undefined &&
        chunk.feat.featureKey === null &&
        dur < 1.15 &&
        prev.zone === chunk.zone;

      const tinyDistinctFeature =
        prev !== undefined &&
        chunk.feat.featureKey !== null &&
        chunk.feat.featureKey !== prev.feat.featureKey &&
        dur < 0.24 &&
        prev.zone === chunk.zone;

      if (sameFeatureCanMerge || shortNeutralTrailing || tinyDistinctFeature) {
        prev.endSec = chunk.endSec;
        prev.words = [...prev.words, ...chunk.words];
        prev.text = `${prev.text} ${chunk.text}`;
        if (prev.feat.featureKey === null && chunk.feat.featureKey !== null) {
          prev.feat = chunk.feat;
          prev.zone = chunk.zone;
        }
      } else {
        mergedClauses.push(chunk);
      }
    }

    if (mergedClauses.length === 0) {
      const feat = detectClauseFeatureWithMileage(seg.text, seg.zone);
      mergedClauses.push({
        startSec: sStart,
        endSec: sEnd,
        words: segWords,
        text: seg.text,
        zone: feat.zone,
        feat,
      });
    }

    // Apply any user-requested manual merges between adjacent clauses in this segment
    const mergedWithNextSet = new Set(
      (seg.clauseMergedWithNext || []).map((k) => normalizeClausePinKey(k)).filter(Boolean),
    );
    const mergeTwoClauses = (cur: RawClause, nxt: RawClause): RawClause & { userMerged?: boolean } => {
      const combinedText = `${cur.text} ${nxt.text}`.replace(/\s+/g, " ").trim();
      const combinedFeat =
        cur.feat.featureKey !== null
          ? cur.feat
          : nxt.feat.featureKey !== null
            ? nxt.feat
            : detectClauseFeatureWithMileage(combinedText, cur.zone);
      return {
        startSec: cur.startSec,
        endSec: Math.max(cur.endSec, nxt.endSec),
        words: [...cur.words, ...nxt.words],
        text: combinedText,
        zone: combinedFeat.zone,
        feat: combinedFeat,
        userMerged: true,
      };
    };

    const userMergedClauses: Array<RawClause & { userMerged?: boolean }> = [];
    for (let mi = 0; mi < mergedClauses.length; mi++) {
      let cur: RawClause & { userMerged?: boolean } = mergedClauses[mi];
      while (
        mi + 1 < mergedClauses.length &&
        mergedWithNextSet.has(normalizeClausePinKey(cur.text))
      ) {
        cur = mergeTwoClauses(cur, mergedClauses[mi + 1]);
        mi++;
      }
      userMergedClauses.push(cur);
    }

    // Apply user-forced manual splits + automatic splits of long clauses (>= 4.6s, unless explicitly merged by user)
    const forcedSplits = seg.clauseForcedSplits || {};
    const splitResultClauses: Array<RawClause & { userMerged?: boolean }> = [];
    const splitQueue: Array<RawClause & { userMerged?: boolean }> = [...userMergedClauses];
    let splitGuard = 0;
    while (splitQueue.length > 0 && splitGuard < 48) {
      splitGuard++;
      const c = splitQueue.shift()!;
      const cPinKey = normalizeClausePinKey(c.text);
      const manualSplitAt = forcedSplits[cPinKey];
      const hasValidManualSplit =
        typeof manualSplitAt === "number" &&
        Number.isFinite(manualSplitAt) &&
        c.words.length >= 2 &&
        Math.round(manualSplitAt) >= 1 &&
        Math.round(manualSplitAt) < c.words.length;
      const dur = c.endSec - c.startSec;
      const autoLongSplit = !hasValidManualSplit && !c.userMerged && dur >= 4.6 && c.words.length >= 6;

      if (hasValidManualSplit || autoLongSplit) {
        const splitIdx = hasValidManualSplit
          ? Math.min(c.words.length - 1, Math.max(1, Math.round(manualSplitAt)))
          : Math.floor(c.words.length / 2);
        const w1 = c.words.slice(0, splitIdx);
        const w2 = c.words.slice(splitIdx);
        const span = Math.max(0, c.endSec - c.startSec);
        const pad = Math.min(0.3, Math.max(0.04, span * 0.25));
        const rawMid = (w1[w1.length - 1].end + w2[0].start) * 0.5;
        const midSec =
          span <= pad * 2
            ? c.startSec + span * 0.5
            : Math.min(c.endSec - pad, Math.max(c.startSec + pad, rawMid));
        const text1 = w1.map((w) => w.word).join(" ");
        const text2 = w2.map((w) => w.word).join(" ");
        const feat1 = detectClauseFeatureWithMileage(text1, c.zone);
        const feat2 = detectClauseFeatureWithMileage(text2, c.zone);
        const parentKey = hasValidManualSplit ? cPinKey : c.forcedSplitParentKey;
        const leftClause: RawClause = {
          startSec: c.startSec,
          endSec: midSec,
          words: w1,
          text: text1,
          zone: feat1.zone,
          feat: feat1,
          ...(parentKey ? { forcedSplitParentKey: parentKey } : {}),
        };
        const rightClause: RawClause = {
          startSec: midSec,
          endSec: c.endSec,
          words: w2,
          text: text2,
          zone: feat2.zone,
          feat: feat2,
          ...(parentKey ? { forcedSplitParentKey: parentKey } : {}),
        };
        if (hasValidManualSplit) {
          // Re-queue so nested user splits on either half are honored cleanly
          splitQueue.unshift(leftClause, rightClause);
        } else {
          splitResultClauses.push(leftClause, rightClause);
        }
      } else {
        splitResultClauses.push(c);
      }
    }

    // Second merge pass after splitting so user merges work across auto-split slots and right-halves of manual splits!
    const balancedClauses: RawClause[] = [];
    for (let bi = 0; bi < splitResultClauses.length; bi++) {
      let cur: RawClause = splitResultClauses[bi];
      while (
        bi + 1 < splitResultClauses.length &&
        mergedWithNextSet.has(normalizeClausePinKey(cur.text))
      ) {
        cur = mergeTwoClauses(cur, splitResultClauses[bi + 1]);
        bi++;
      }
      balancedClauses.push(cur);
    }

    const assignedForZone = (seg.assignedPhotoIds || [])
      .map((id) => photoById.get(id))
      .filter((p): p is ClassifiedPhoto => Boolean(p))
      .map((p) => p.id);

    const overrides = seg.clausePhotoOverrides || {};
    const endShifts = seg.clauseEndShiftSec || {};
    const badgeOverrides = seg.clauseBadgeOverrides || {};
    const segSlots: SyncedTimelineSlot[] = [];

    for (let cIdx = 0; cIdx < balancedClauses.length; cIdx++) {
      const clause = balancedClauses[cIdx];
      const pinKey = normalizeClausePinKey(clause.text);
      const pinnedPhotoId = overrides[pinKey] || overrides[String(cIdx)];
      const pinnedPhoto = pinnedPhotoId ? photoById.get(pinnedPhotoId) : undefined;

      let chosen: ClassifiedPhoto | undefined;
      let matchQuality: "exact" | "related" | "fallback" | "manual" = "fallback";

      if (pinnedPhoto) {
        chosen = pinnedPhoto;
        matchQuality = "manual";
      } else {
        const zonePool = clause.zone === "interior" ? intPool : extPool;
        const fallbackPool = clause.zone === "interior" ? extPool : intPool;
        const forceHeroOpener =
          slots.length === 0 &&
          segSlots.length === 0 &&
          clause.zone === "exterior" &&
          !clause.feat.featureKey;
        const preferredTags: PhotoShotTag[] = forceHeroOpener
          ? ["ext_front_34", "ext_front_hero", "ext_side_profile", "ext_rear_34"]
          : clause.feat.preferredTags;

        const picked = pickBestPhotoForClause({
          zone: clause.zone,
          preferredTags,
          featureKey: clause.feat.featureKey,
          hasSpecificFeature: clause.feat.featureKey !== null,
          preferredIds: clause.zone === seg.zone ? assignedForZone : [],
          pool: zonePool,
          fallbackPool,
          recentlyUsedIds: usedIds,
          clauseText: clause.text,
        });
        if (picked) {
          chosen = picked.photo;
          matchQuality = picked.matchQuality;
        }
      }

      if (!chosen) continue;
      usedIds.push(chosen.id);

      const prevEnd =
        segSlots.length > 0
          ? segSlots[segSlots.length - 1].endSec
          : slots.length > 0
            ? slots[slots.length - 1].endSec
            : sStart;
      const slotStart = prevEnd;
      const remainingAfter = balancedClauses.length - 1 - cIdx;
      const remainBudget = Math.max(0, sEnd - slotStart);
      const minStep = Math.min(0.3, Math.max(0.05, remainBudget / (remainingAfter + 1)));
      const maxAllowedEnd = Math.max(slotStart + 0.04, sEnd - remainingAfter * Math.min(0.08, minStep));
      const slotEnd =
        cIdx === balancedClauses.length - 1
          ? Math.max(slotStart + 0.04, sEnd)
          : Math.min(maxAllowedEnd, Math.max(slotStart + minStep, clause.endSec));
      const rawCustomBadge = badgeOverrides[pinKey] || badgeOverrides[String(cIdx)];
      const cleanCustomBadge = rawCustomBadge ? rawCustomBadge.trim() : undefined;
      const wordCount =
        clause.words.length > 0
          ? clause.words.length
          : clause.text.trim().split(/\s+/).filter(Boolean).length;

      segSlots.push({
        photoId: chosen.id,
        zone: chosen.zone,
        shotTag: chosen.shotTag,
        startSec: slotStart,
        endSec: slotEnd,
        segmentId: seg.id,
        segmentLabel: seg.label,
        spokenClause: clause.text,
        featureKey: clause.feat.featureKey,
        featureLabelBg: getVisualFeatureLabelBg(clause.feat.featureKey),
        matchQuality,
        clausePinKey: pinKey,
        wordCount,
        splitEligible: wordCount >= 2,
        ...(cleanCustomBadge ? { customBadgeBg: cleanCustomBadge } : {}),
        ...(clause.forcedSplitParentKey
          ? { forcedSplitParentKey: clause.forcedSplitParentKey }
          : {}),
      });
    }

    // Apply user cut-boundary timing shifts cleanly inside this segment (zero gaps, zero overlaps, >=0.35s per shot)
    const minSlotSec = 0.35;
    for (let i = 0; i < segSlots.length; i++) {
      segSlots[i].slotIndexInSegment = i;
      segSlots[i].totalSlotsInSegment = segSlots.length;
      segSlots[i].mergeEligible = i < segSlots.length - 1;
      if (i < segSlots.length - 1) {
        const key = segSlots[i].clausePinKey || "";
        const rawShift = endShifts[key] ?? endShifts[String(i)] ?? 0;
        if (typeof rawShift === "number" && Number.isFinite(rawShift) && Math.abs(rawShift) >= 0.005) {
          const naturalBoundary = segSlots[i].endSec;
          const minBound = segSlots[i].startSec + minSlotSec;
          const maxBound = segSlots[i + 1].endSec - minSlotSec;
          if (maxBound > minBound + 0.01) {
            const clamped = Number(
              Math.min(maxBound, Math.max(minBound, naturalBoundary + rawShift)).toFixed(3),
            );
            segSlots[i].endSec = clamped;
            segSlots[i + 1].startSec = clamped;
            segSlots[i].endShiftSec = Number((clamped - naturalBoundary).toFixed(3));
          }
        }
      }
    }

    slots.push(...segSlots);
  }

  if (
    slots.length > 0 &&
    timedSegments.length > 0 &&
    timedSegments[timedSegments.length - 1].endSec !== undefined
  ) {
    const finalTargetEnd = timedSegments[timedSegments.length - 1].endSec!;
    const rawLastEnd = slots[slots.length - 1].endSec;
    if (
      finalTargetEnd > 0.05 &&
      (rawLastEnd > finalTargetEnd + 0.001 || slots[slots.length - 1].startSec >= finalTargetEnd - 0.02)
    ) {
      const originStart = slots[0].startSec;
      const rawSpan = Math.max(0.05, rawLastEnd - originStart);
      const targetSpan = Math.max(0.05, finalTargetEnd - originStart);
      const scale = targetSpan / rawSpan;
      for (let i = 0; i < slots.length; i++) {
        slots[i].startSec =
          i === 0 ? originStart : slots[i - 1].endSec;
        slots[i].endSec =
          i === slots.length - 1
            ? finalTargetEnd
            : Number((originStart + (slots[i].endSec - originStart) * scale).toFixed(3));
      }
    } else {
      slots[slots.length - 1].endSec = finalTargetEnd;
    }
  }

  return slots;
}

function buildScaledPreviewSegments(
  segments: ScriptSegment[],
  overrideTotalDurationSec?: number,
): ScriptSegment[] {
  const estStarts: number[] = [];
  const estEnds: number[] = [];
  let cursor = 0;
  for (const seg of segments) {
    const wordEstDur = Math.max(
      2.6,
      seg.text.trim().split(/\s+/).filter(Boolean).length * 0.44,
    );
    const sStart = seg.startSec ?? cursor;
    const sEnd = Math.max(sStart + 0.4, seg.endSec ?? sStart + wordEstDur);
    estStarts.push(sStart);
    estEnds.push(sEnd);
    cursor = sEnd;
  }
  const baseTotal = estEnds.length > 0 ? estEnds[estEnds.length - 1] : 0;
  if (
    typeof overrideTotalDurationSec !== "number" ||
    !Number.isFinite(overrideTotalDurationSec) ||
    overrideTotalDurationSec <= 0.5 ||
    baseTotal <= 0.1
  ) {
    return segments;
  }
  const scale = overrideTotalDurationSec / baseTotal;
  return segments.map((seg, i) => ({
    ...seg,
    startSec: Number((estStarts[i] * scale).toFixed(3)),
    endSec: Number(
      (i === segments.length - 1 ? overrideTotalDurationSec : estEnds[i] * scale).toFixed(3),
    ),
    durationSec: Number(Math.max(0.4, (estEnds[i] - estStarts[i]) * scale).toFixed(3)),
  }));
}

/**
 * Builds an instant 0ms preview of the exact clause-by-clause detail-to-photo mapping
 * using the exact same `buildClauseSyncedShotTimeline` engine as final 1080p video rendering.
 * Optionally scales timestamps to `overrideTotalDurationSec` (e.g. live synthesized preview audio).
 */
export function buildPreviewPhotoSyncPlan(
  car: Pick<CarListing, "photos">,
  segments: ScriptSegment[],
  overrideTotalDurationSec?: number,
): SyncedTimelineSlot[] {
  const scaled = buildScaledPreviewSegments(segments, overrideTotalDurationSec);
  return buildClauseSyncedShotTimeline(car, scaled, []);
}

/**
 * Builds estimated word-level timings aligned 1:1 with `buildPreviewPhotoSyncPlan`
 * so the Live Timeline Monitor can highlight active Bulgarian karaoke subtitles before rendering.
 */
export function buildEstimatedTimelineWordTimings(
  segments: ScriptSegment[],
  overrideTotalDurationSec?: number,
): WordTiming[] {
  const scaled = buildScaledPreviewSegments(segments, overrideTotalDurationSec);
  const allWords: WordTiming[] = [];
  let cursor = 0;
  for (const seg of scaled) {
    const wordEstDur = Math.max(
      2.6,
      seg.text.trim().split(/\s+/).filter(Boolean).length * 0.44,
    );
    const sStart = seg.startSec ?? cursor;
    const sEnd = Math.max(sStart + 0.4, seg.endSec ?? sStart + wordEstDur);
    allWords.push(...buildEstimatedWordTimingsForSegment(seg, sStart, sEnd));
    cursor = sEnd;
  }
  return allWords;
}

function escapeRegexLiteral(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function migrateSegmentClauseKey(
  seg: ScriptSegment,
  oldPinKey: string,
  newPinKey: string,
): ScriptSegment {
  if (!oldPinKey || oldPinKey === newPinKey) return seg;

  const migrateRecord = <T>(rec?: Record<string, T>): Record<string, T> | undefined => {
    if (!rec || !(oldPinKey in rec)) return rec;
    const next = { ...rec };
    const val = next[oldPinKey];
    delete next[oldPinKey];
    if (newPinKey) next[newPinKey] = val;
    return Object.keys(next).length > 0 ? next : undefined;
  };

  let nextMerged = seg.clauseMergedWithNext;
  if (nextMerged && nextMerged.includes(oldPinKey)) {
    const mapped = nextMerged
      .map((k) => (k === oldPinKey ? newPinKey : k))
      .filter(Boolean);
    nextMerged = mapped.length > 0 ? Array.from(new Set(mapped)) : undefined;
  }

  return {
    ...seg,
    clausePhotoOverrides: migrateRecord(seg.clausePhotoOverrides),
    clauseEndShiftSec: migrateRecord(seg.clauseEndShiftSec),
    clauseForcedSplits: migrateRecord(seg.clauseForcedSplits),
    clauseBadgeOverrides: migrateRecord(seg.clauseBadgeOverrides),
    clauseMergedWithNext: nextMerged,
  };
}

/**
 * Replaces a single spoken clause's text inside its parent ScriptSegment and preserves
 * any manual photo pin, cut shift, forced split, or custom HUD badge attached to that clause.
 */
export function updateClauseTextInSegment(
  seg: ScriptSegment,
  oldClauseText: string,
  newClauseText: string,
  autoDetectZone = false,
  forcedSplitParentKey?: string,
): ScriptSegment {
  const cleanOld = String(oldClauseText || "").trim();
  const cleanNew = String(newClauseText || "").replace(/\s+/g, " ").trim();
  if (!cleanOld || cleanOld === cleanNew) return seg;

  // Preserve trailing clause punctuation (e.g. "," or ".") if user edited the wording without re-typing punctuation
  const trailingPunctMatch = cleanOld.match(/[,.;!?…—–]+$/);
  const effectiveNew =
    trailingPunctMatch && !/[,.;!?…—–]$/.test(cleanNew)
      ? `${cleanNew}${trailingPunctMatch[0]}`
      : cleanNew;

  // If the original clause started with a split conjunction ("и ", "а ", "плюс ") and the user removed it,
  // insert a clean comma separator if the preceding text doesn't already end with punctuation so the clause boundary stays intact.
  const oldStartedWithConnector = /^(?:и|а|плюс|както)\s+/i.test(cleanOld);
  const newStartsWithConnector = /^(?:и|а|но|или|плюс|както|с|със)\s+/i.test(effectiveNew);
  const buildReplacement = (beforeSlice: string): string => {
    const trimmedBefore = beforeSlice.trimEnd();
    if (
      oldStartedWithConnector &&
      !newStartsWithConnector &&
      trimmedBefore.length > 0 &&
      !/[,.;!?…—–:-]$/.test(trimmedBefore)
    ) {
      return `, ${effectiveNew}`;
    }
    return effectiveNew;
  };

  let nextText = seg.text;
  const tokens = cleanOld.split(/\s+/).filter(Boolean);
  const tokenPattern = tokens
    .map((t) => (/^[—–-]+$/.test(t) ? "[—–-]+" : escapeRegexLiteral(t).replace(/[—–-]+/g, "[—–-]+")))
    .join("\\s+");
  let replaced = false;
  if (tokens.length > 0) {
    // Prefer a boundary-anchored match so short clauses never match inside a longer unrelated word
    const boundaryRx = new RegExp(
      `(^|[\\s(„"«'\\[,;—–-])(${tokenPattern})(?=[\\s,.;!?…)”"»'\\]—–-]|$)`,
      "iu",
    );
    const bm = boundaryRx.exec(nextText);
    if (bm && bm.index !== undefined) {
      const matchStart = bm.index + bm[1].length;
      const before = nextText.slice(0, matchStart);
      const rep = buildReplacement(before);
      nextText = before + rep + nextText.slice(matchStart + bm[2].length);
      replaced = true;
    }
  }
  if (!replaced) {
    const exactIdx = nextText.indexOf(cleanOld);
    if (exactIdx >= 0) {
      const before = nextText.slice(0, exactIdx);
      const rep = buildReplacement(before);
      nextText = before + rep + nextText.slice(exactIdx + cleanOld.length);
    } else if (tokens.length > 0) {
      const rx = new RegExp(tokenPattern, "i");
      const m = rx.exec(nextText);
      if (m && m.index !== undefined) {
        const before = nextText.slice(0, m.index);
        const rep = buildReplacement(before);
        nextText = before + rep + nextText.slice(m.index + m[0].length);
      }
    }
  }

  nextText = nextText
    .replace(/\s*,\s*,+/g, ", ")
    .replace(/,\s*([.!?])/g, "$1")
    .replace(/([,.;!?])\1+/g, "$1")
    .replace(/\s+([,.;!?])/g, "$1")
    .replace(/\s{2,}/g, " ")
    .trim();

  const oldPinKey = normalizeClausePinKey(cleanOld);
  const newPinKey = normalizeClausePinKey(effectiveNew);
  let migrated = migrateSegmentClauseKey(seg, oldPinKey, newPinKey);

  // If this slot was produced by a manual split (`clauseForcedSplits[parentKey]`),
  // migrate that parent split key & word index so editing text on a split half never collapses the split!
  if (migrated.clauseForcedSplits && oldPinKey && newPinKey && oldPinKey !== newPinKey) {
    const nextSplits: Record<string, number> = { ...migrated.clauseForcedSplits };
    const candidateParentKeys = forcedSplitParentKey
      ? [normalizeClausePinKey(forcedSplitParentKey)]
      : Object.keys(nextSplits);
    let splitsChanged = false;
    const oldWordCount = cleanOld.split(/\s+/).filter(Boolean).length;
    const newWordCount = effectiveNew.split(/\s+/).filter(Boolean).length;
    const wordDelta = newWordCount - oldWordCount;

    for (const parentKey of candidateParentKeys) {
      if (!(parentKey in nextSplits)) continue;
      const splitIdx = nextSplits[parentKey];
      if (parentKey === oldPinKey) continue;
      const parentWords = parentKey.split(" ").filter(Boolean);
      const leftHalfRaw = parentWords.slice(0, splitIdx).join(" ");
      const rightHalfRaw = parentWords.slice(splitIdx).join(" ");
      const leftHalfKey = normalizeClausePinKey(leftHalfRaw);
      const rightHalfKey = normalizeClausePinKey(rightHalfRaw);
      let updatedParentKey = "";
      let updatedSplitIdx = splitIdx;
      if (leftHalfKey === oldPinKey) {
        updatedParentKey = normalizeClausePinKey(`${newPinKey} ${rightHalfRaw}`);
        updatedSplitIdx = Math.max(1, splitIdx + wordDelta);
      } else if (rightHalfKey === oldPinKey) {
        updatedParentKey = normalizeClausePinKey(`${leftHalfRaw} ${newPinKey}`);
      } else if (parentKey.includes(oldPinKey)) {
        updatedParentKey = normalizeClausePinKey(parentKey.replace(oldPinKey, newPinKey));
      }
      if (updatedParentKey && updatedParentKey !== parentKey) {
        delete nextSplits[parentKey];
        nextSplits[updatedParentKey] = updatedSplitIdx;
        splitsChanged = true;
      }
    }
    if (splitsChanged) {
      migrated = {
        ...migrated,
        clauseForcedSplits: Object.keys(nextSplits).length > 0 ? nextSplits : undefined,
      };
    }
  }

  const nextZone = autoDetectZone
    ? detectZoneFromBulgarianText(nextText, migrated.zone)
    : migrated.zone;

  return {
    ...migrated,
    text: nextText,
    zone: nextZone,
  };
}

/**
 * Removes an unwanted spoken clause cleanly from its parent ScriptSegment text
 * and cleans up any stale manual overrides keyed to that clause.
 */
export function removeClauseFromSegment(
  seg: ScriptSegment,
  clauseText: string,
): ScriptSegment {
  const cleanOld = String(clauseText || "").trim();
  if (!cleanOld) return seg;

  const tokens = cleanOld.split(/\s+/).filter(Boolean);
  const removeTokenPattern = tokens
    .map((t) => (/^[—–-]+$/.test(t) ? "[—–-]+" : escapeRegexLiteral(t).replace(/[—–-]+/g, "[—–-]+")))
    .join("\\s+");
  let nextText = seg.text;
  if (tokens.length > 0) {
    const rx = new RegExp(
      `(^|[\\s(„"«'\\[,;—–-])(${removeTokenPattern})[,;]?\\s*(?=[\\s,.;!?…)”"»'\\]—–-]|$)`,
      "iu",
    );
    nextText = nextText.replace(rx, "$1");
  }

  const origEndPunct = seg.text.trim().match(/([.!?])$/)?.[1] || "";

  nextText = nextText
    .replace(/\(\s*\)|\[\s*\]|„\s*“|"\s*"|«\s*»/g, " ")
    .replace(/\s*,\s*,+/g, ", ")
    .replace(/\s+([,.;!?])/g, "$1")
    .replace(/^[\s,;:.—–-]+/, "")
    .replace(/,\s*([.!?])$/, "$1")
    // Strip dangling trailing conjunction left behind when the second half of "X и Y." is deleted
    .replace(/\s+(?:и|с|със|плюс|а|както|но|или)\s*([.!?])?$/iu, "$1")
    .replace(/,\s*([.!?])$/, "$1")
    .replace(/([,.;!?])\1+/g, "$1")
    .replace(/\s{2,}/g, " ")
    .trim();

  if (nextText && origEndPunct && !/[.!?…]$/.test(nextText)) {
    nextText = `${nextText.replace(/[,;:\s]+$/, "")}${origEndPunct}`;
  }

  const oldPinKey = normalizeClausePinKey(cleanOld);
  let migrated = migrateSegmentClauseKey(seg, oldPinKey, "");
  // Clean up any parent clauseForcedSplits whose left or right half was this deleted clause
  if (migrated.clauseForcedSplits && oldPinKey) {
    const nextSplits: Record<string, number> = { ...migrated.clauseForcedSplits };
    let changed = false;
    for (const parentKey of Object.keys(nextSplits)) {
      const splitIdx = nextSplits[parentKey];
      const parentWords = parentKey.split(" ").filter(Boolean);
      const leftHalfKey = normalizeClausePinKey(parentWords.slice(0, splitIdx).join(" "));
      const rightHalfKey = normalizeClausePinKey(parentWords.slice(splitIdx).join(" "));
      if (parentKey === oldPinKey || leftHalfKey === oldPinKey || rightHalfKey === oldPinKey) {
        delete nextSplits[parentKey];
        changed = true;
      }
    }
    if (changed) {
      migrated = {
        ...migrated,
        clauseForcedSplits: Object.keys(nextSplits).length > 0 ? nextSplits : undefined,
      };
    }
  }
  return {
    ...migrated,
    text: nextText,
  };
}

/**
 * Forces a single spoken clause on the timeline to split cleanly into 2 independent shots
 * at its midpoint (or custom `splitWordIndex`), honored 1:1 in preview & final render.
 */
export function splitClauseInSegment(
  seg: ScriptSegment,
  pinKey: string,
  wordCount: number,
  splitWordIndex?: number,
): ScriptSegment {
  const cleanKey = normalizeClausePinKey(pinKey);
  if (!cleanKey || wordCount < 2) return seg;
  const idx =
    typeof splitWordIndex === "number" && Number.isFinite(splitWordIndex)
      ? Math.min(wordCount - 1, Math.max(1, Math.round(splitWordIndex)))
      : Math.max(1, Math.floor(wordCount / 2));

  const nextSplits = { ...(seg.clauseForcedSplits || {}), [cleanKey]: idx };
  const nextMerged = (seg.clauseMergedWithNext || []).filter(
    (k) => normalizeClausePinKey(k) !== cleanKey,
  );
  return {
    ...seg,
    clauseForcedSplits: nextSplits,
    clauseMergedWithNext: nextMerged.length > 0 ? nextMerged : undefined,
  };
}

/**
 * Merges a clause with the immediately following clause in the same segment so one photo spans both
 * (or cleanly undoes a previous manual split if both halves came from the same `forcedSplitParentKey`).
 */
export function mergeClauseWithNextInSegment(
  seg: ScriptSegment,
  pinKey: string,
  forcedSplitParentKey?: string,
  nextForcedSplitParentKey?: string,
): ScriptSegment {
  const cleanKey = normalizeClausePinKey(pinKey);
  if (!cleanKey) return seg;

  if (
    forcedSplitParentKey &&
    nextForcedSplitParentKey &&
    forcedSplitParentKey === nextForcedSplitParentKey &&
    seg.clauseForcedSplits &&
    forcedSplitParentKey in seg.clauseForcedSplits
  ) {
    const nextSplits = { ...seg.clauseForcedSplits };
    delete nextSplits[forcedSplitParentKey];
    return {
      ...seg,
      clauseForcedSplits: Object.keys(nextSplits).length > 0 ? nextSplits : undefined,
    };
  }

  const nextMerged = Array.from(
    new Set([
      ...(seg.clauseMergedWithNext || []).map((k) => normalizeClausePinKey(k)).filter(Boolean),
      cleanKey,
    ]),
  );
  return {
    ...seg,
    clauseMergedWithNext: nextMerged,
  };
}

/**
 * Shifts the cut boundary after a clause by `shiftSec` seconds (clamped to [-2.5, +2.5]s).
 * Passing 0 resets that boundary back to natural word timing.
 */
export function shiftClauseBoundaryInSegment(
  seg: ScriptSegment,
  pinKey: string,
  shiftSec: number,
): ScriptSegment {
  const cleanKey = normalizeClausePinKey(pinKey);
  if (!cleanKey) return seg;
  const clamped = Number(Math.max(-2.5, Math.min(2.5, shiftSec)).toFixed(2));
  const nextShifts = { ...(seg.clauseEndShiftSec || {}) };
  if (Math.abs(clamped) < 0.02) {
    delete nextShifts[cleanKey];
  } else {
    nextShifts[cleanKey] = clamped;
  }
  return {
    ...seg,
    clauseEndShiftSec: Object.keys(nextShifts).length > 0 ? nextShifts : undefined,
  };
}

/**
 * Sets or clears a per-slot custom top-right HUD badge override on a segment.
 */
export function setClauseBadgeOverrideInSegment(
  seg: ScriptSegment,
  pinKey: string,
  customBadgeBg: string | null,
): ScriptSegment {
  const cleanKey = normalizeClausePinKey(pinKey);
  if (!cleanKey) return seg;
  const nextBadges = { ...(seg.clauseBadgeOverrides || {}) };
  const cleanVal = customBadgeBg ? customBadgeBg.trim() : "";
  if (cleanVal) {
    nextBadges[cleanKey] = cleanVal;
  } else {
    delete nextBadges[cleanKey];
  }
  return {
    ...seg,
    clauseBadgeOverrides: Object.keys(nextBadges).length > 0 ? nextBadges : undefined,
  };
}

/**
 * Clears all manual timeline overrides (pins, shifts, forced splits, merges, per-slot badges)
 * across all segments, returning to 100% AI auto-sync.
 */
export function clearManualTimelineOverrides(segments: ScriptSegment[]): ScriptSegment[] {
  return segments.map((s) => ({
    ...s,
    clausePhotoOverrides: undefined,
    clauseEndShiftSec: undefined,
    clauseForcedSplits: undefined,
    clauseMergedWithNext: undefined,
    clauseBadgeOverrides: undefined,
  }));
}

/**
 * Assigns detail-matched photos (strictly adhering to each segment's zone when photos of that zone exist)
 * so every segment's `assignedPhotoIds` reflects the actual spoken details in that segment rather than
 * blind round-robin rotation.
 */
export function assignSynchronizedPhotosToSegments(
  car: Pick<CarListing, "photos">,
  segments: ScriptSegment[],
): ScriptSegment[] {
  const activePhotos = car.photos.filter((p) => !p.excluded);
  const extPool = activePhotos.filter((p) => p.zone === "exterior");
  const intPool = activePhotos.filter((p) => p.zone === "interior");
  const photoById = new Map<string, ClassifiedPhoto>(activePhotos.map((p) => [p.id, p]));

  // Compute live detail-matched timeline once across all segments
  const previewSlots = buildClauseSyncedShotTimeline(car, segments, []);
  const slotsBySegId = new Map<string, SyncedTimelineSlot[]>();
  for (const sl of previewSlots) {
    const arr = slotsBySegId.get(sl.segmentId) || [];
    arr.push(sl);
    slotsBySegId.set(sl.segmentId, arr);
  }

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

    const segHasSameZonePool =
      (seg.zone === "interior" && intPool.length > 0) ||
      (seg.zone === "exterior" && extPool.length > 0);

    const picked: string[] = [];
    const segSlots = slotsBySegId.get(seg.id) || [];
    for (const sl of segSlots) {
      const ph = photoById.get(sl.photoId);
      if (!ph) continue;
      if (segHasSameZonePool && ph.zone !== seg.zone) continue;
      if (!picked.includes(ph.id)) picked.push(ph.id);
    }

    // Guarantee at least 1 zone-matched photo even if all clauses in a segment crossed zones
    if (picked.length === 0) {
      const wordCount = seg.text.trim().split(/\s+/).filter(Boolean).length;
      const estSeconds = Math.max(3.2, wordCount * 0.46);
      const desiredCount = Math.max(1, Math.min(5, Math.round(estSeconds / 2.4)));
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
    }

    return {
      ...seg,
      order: idx,
      assignedPhotoIds: picked.slice(0, 8),
    };
  });
}

export const FORBIDDEN_SPOKEN_PAINT_JARGON_RX =
  /метал(?:ическ[аои]|ик|н[аои])\s+боя|плътно\s+боядис|боядисване\s*-\s*защита|боя\s+с\s+(?:метален|перлен|минерален)|специалн[ао]\s+боя(?:дисване)?|боядисана\s+ре\s*ar|^боядисване$|^боя$/iu;

const ENGLISH_TO_BG_EXTRA_MAP: Array<[RegExp, string]> = [
  [/^adaptive\s+suspension$/i, "адаптивно окачване"],
  [/^xenon\s+light$/i, "ксенонови фарове"],
  [/^high\s+gloss\s+shadow\s+line$/i, "спортен пакет Shadow Line"],
  [/^(?:tyres\s+with\s+runflat\s+properties|гуми\s+run[\-\s]?flat)$/i, "Runflat гуми"],
  [/^sport\s+automatic\s+gearbox$/i, "спортна автоматична скоростна кутия"],
  [/^(?:reversing\s+camera|камера|кам\.?|камер)$/iu, "камера за заден ход"],
  [/^(?:floor\s+mats\s+velours|велурени\s+стелки(?:\s+за\s+пода)?)$/iu, "велурени стелки"],
  [/^designo\s+стелки(?:\s+за\s+пода)?$/iu, "оригинални стелки Designo"],
  [/^(?:lumbar\s+support,?\s*driver\s+and\s+passenger|лумбална\s+опора(?:\s+отпред)?)$/iu, "електрическа лумбална опора"],
  [/^automatic\s+air\s+conditioning$/i, "автоматичен климатроник"],
  [/^(?:ambient\s+interior\s+light|ambient\+?|амбиент)$/iu, "амбиентно интериорно осветление"],
  [/^sun-blind,?\s*rear$/i, "задна слънцезащитна щора"],
  [/^(?:memory|мемори|памет)$/iu, "електрически седалки с памет"],
  [/^side\s*ass(?:i|\.|ist)?$/i, "асистент за мъртва зона"],
  [/^lane\s*assist$/i, "асистент за следене на пътната лента"],
  [/^virtual$/i, "дигитално табло"],
  [/^navi$/i, "навигационна система"],
  [/^(?:m[\s\-]*pack(?:et)?|mpack|m\s+пакет)$/iu, "оригинален M пакет"],
  [/^(?:s[\s\-]*line|sline)$/iu, "спортен пакет S-Line"],
  [/^amg\s+line$/i, "спортен пакет AMG Line"],
  [/^amg\s+advanced\s+plus$/i, "пакет AMG Advanced Plus"],
  [/^m\s+leather\s+steering\s+wheel$/i, "спортен кожен M волан"],
  [/^surround\s+view$/i, "360-градусови камери"],
  [/^(?:360\s*°?\s*(?:camera|cameras|view|кам\p{L}*)|камера\s*360\s*°?|360камера|камера360)$/iu, "360-градусови камери"],
  [/^3d\s*камера$/iu, "3D 360-градусова камера"],
  [/^(?:head[\-\s]?up(?:\s+display)?|hud|head[\-\s]?up\s+дисплей)$/iu, "Head-Up дисплей на предното стъкло"],
  [/^сервизна\s+система:\s*mbux\s+augmented\s+reality\s+head[\-\s]?up\s+дисплей$/iu, "MBUX Head-Up дисплей с добавена реалност"],
  [/^(?:burmester|burm\.?)$/iu, "премиум озвучаване Burmester"],
  [/^(?:bose|озвучителна\s+система\s+bose)$/iu, "премиум озвучаване Bose"],
  [/^harman\s*kardon$/i, "озвучителна система Harman Kardon"],
  [/^bower[s]?\s*&\s*wilkins$/i, "премиум озвучаване Bowers & Wilkins"],
  [/^bang\s*(?:&|&amp;)\s*olufsen$/i, "премиум озвучаване Bang & Olufsen"],
  [/^meridian$/i, "премиум озвучаване Meridian"],
  [/^dab\+?$/i, "цифрово радио DAB"],
  [/^park\s+distance\s+control(?:\s*\(pdc\))?$/i, "парктроник сензори"],
  [/^multifunction\s+f\s+steering\s+wheel$/i, "мултифункционален волан"],
  [/^blind\s+spot(?:\s+(?:assist|detection|monitor))?$/i, "асистент за мъртва зона"],
  [/^seat\s+heating(?:,\s*front(?:\s+and\s+rear)?)?$/i, "подгрев на седалките"],
  [/^interior\s*\/?\s*outside\s+mirror\s+with\s+auto\s+dip$/i, "автоматично затъмняващи се огледала"],
  [/^sports?\s+exhaust\s+system$/i, "спортна изпускателна система"],
  [/^styling[\-\s]*paket$/i, "спортен стайлинг пакет"],
  [/^(?:distronic|dist\.?|дистр\.?|дистроник)$/iu, "дистроник адаптивен автопилот"],
  [/^(?:обдухване|обдух\.?|предни\s+седалки:\s*климатик|вентилирани\s+предни\s+седалки)$/iu, "обдухване на седалките"],
  [/^(?:подгрев|отопляеми\s+предни\s+седалки(?:\s+plus)?)$/iu, "подгрев на седалките"],
  [/^(?:алкантар|алк\.?|алкантара)$/iu, "салон с алкантара"],
  [/^(?:панорама|пано\.?|двукомпонентен\s+електрически\s+панорамен\s+люк)$/iu, "панорамен стъклен покрив"],
  [/^шибедах$/iu, "електрически шибедах"],
  [/^(?:4matic|4m)$/i, "задвижване 4Matic 4x4"],
  [/^quattro$/i, "задвижване Quattro 4x4"],
  [/^xdrive$/i, "задвижване xDrive 4x4"],
  [/^4motion$/i, "задвижване 4Motion 4x4"],
  [/^(?:4x4|awd)$/i, "задвижване 4x4"],
  [/^(?:керамика|ceramic)$/iu, "керамични спирачки"],
  [/^(?:hyper\s*screen|hyperscreen)$/i, "панорамен MBUX Hyperscreen дисплей"],
  [/^rse$/i, "мултимедийни екрани за задните седалки"],
  [/^(?:chrono|sport\s+chrono)$/i, "пакет Sport Chrono"],
  [/^(?:вакуум|soft\s*close)$/iu, "вакуум на вратите"],
  [/^(?:keyless|безключово)$/iu, "безключов достъп и старт"],
  [/^pdc$/i, "парктроник сензори"],
  [/^multibeam\s+led$/i, "матрични Multibeam LED фарове"],
  [/^пакет\s+airmatic\s+agility$/iu, "въздушно окачване Airmatic"],
  [/^integral\s+active\s+front\s+steering$/i, "завиващ заден мост Integral Active Steering"],
  [/^bmw\s+natural\s+interaction$/i, "управление с жестове BMW Natural Interaction"],
  [/^bmw\s+live\s+operating\s+area\s+professional$/i, "дигитален кокпит BMW Live Cockpit Professional"],
  [/^driving\s+assistant\s+professional$/i, "асистент за шофиране Driving Assistant Professional"],
  [/^parking\s+assistant\s+professional$/i, "автоматично паркиране Parking Assistant Professional"],
  [/^active\s+guard\s+professional$/i, "система за безопасност Active Guard Professional"],
  [/^innovation\s+package$/i, "пакет Innovation"],
  [/^m\s+sports?\s+package$/i, "оригинален M Sport пакет"],
  [/^m\s+sport\s+(?:interior\s+equipment|exterieurumfaenge)$/i, "оригинален M Sport пакет"],
  [/^high\s+gloss\s+shadow\s+line$/i, "пакет Shadow Line в черен гланц"],
  [/^fine\s+wood\s+fineline.*$/i, "интериорни детайли от фино дърво Fineline"],
  [/^multifunction\s+seat.*$/i, "мултифункционални комфортни седалки"],
  [/^leather\s+veganza.*$/i, "кожен салон Veganza"],
  [/^адаптивна\s+система\s+за\s+чистачки.*magic\s+vision\s+control.*$/iu, "интелигентни чистачки Magic Vision Control с подгрев"],
  [/^пакет\s+активни\s+мултиконтурни\s+седалки$/iu, "активни мултиконтурни седалки с масаж"],
  [/^пакет\s+оборудване\s+energizing.*$/iu, "пакет Energizing за релакс на предните седалки"],
  [/^преден\s+енергизиращ\s+пакет$/iu, "пакет Energizing за релакс в салона"],
  [/^пакет\s+warmth\s+comfort$/iu, "пакет Warmth Comfort с подгрев на волана и подлакътниците"],
  [/^пакет\s+air\s+balance$/iu, "пакет Air Balance с йонизация и ароматизатор"],
  [/^пакет\s+chauffeur$/iu, "пакет Chauffeur за бизнес комфорт отзад"],
  [/^система\s+pre[\-\s]?safe\s+impulse$/iu, "система за активна защита PRE-SAFE Impulse"],
  [/^amg\s+track\s+пакет$/iu, "пакет AMG Track"],
  [/^amg\s+пакет\s+за\s+водача$/iu, "пакет AMG Driver's с повишена максимална скорост"],
  [/^g\s+manufaktur\s+interior\s+plus\s+designo\s+dinamica\s+таван$/iu, "таван G Manufaktur designo Dinamica от алкантара"],
  [/^светлини\s+за\s+влизане\s+с\s+led\s+проектор\s+и\s+лого\s+на\s+porsche$/iu, "LED проекция с логото на Porsche при отваряне на вратите"],
  [/^система\s+за\s+амортисьори\s+на\s+окачването.*$/iu, "адаптивно окачване с режими Comfort и Sport"],
  [/^система\s+за\s+подпомагане\s+на\s+водача:\s*parkassist.*surround\s+view$/iu, "ParkAssist и 360-градусови камери Surround View"],
  [/^система\s+за\s+подпомагане\s+на\s+водача:\s*parkassist.*$/iu, "система за паркиране ParkAssist отпред и отзад"],
  [/^включително\s+камера\s+за\s+заден\s+ход\s+и\s+surround\s+view$/iu, "360-градусови камери Surround View"],
  [/^включително\s+14-посочно\s+регулиране\s+на\s+седалките\s+и\s+пакет\s+memory$/iu, "14-посочни електрически седалки с памет"],
  [/^пакет\s+черен\s+кожен\s+салон\s+с\s+контрастни\s+шевове$/iu, "черен кожен салон с контрастни шевове"],
  [/^отопляем\s+волан\s*\(gt\s*sport.*$/iu, "спортен отопляем волан GT Sport"],
  [/^облегалки\s+за\s+глава.*емблемата\s+на\s+porsche$/iu, "облегалки за глава с релефната емблема на Porsche"],
  [/^допълнително\s+отопление\s*\(парково\s+отопление\)$/iu, "автономно парково отопление"],
  [/^пакет\s+за\s+дистанционно\s+паркиране$/iu, "дистанционно паркиране през смартфон"],
];

const MUNDANE_EXTRA_FILTER_RX =
  /^(?:външни\s+огледала|електрически\s+външни\s+огледала|задна\s+чистачка|пожарогасител|бордови\s+компютър|led\s+мигачи(?:\s+с\s+последователно\s+осветление)?|адаптивн[аи]\s+стоп\s+светлин[аи]|двуцветно\s+табло|поставки\s+за\s+чаши|велурени\s+стелки|електрическа\s+ръчна\s+спирачка|електрически\s+стъкла(?:\s+отпред\s+и\s+отзад)?|автоматично\s+активиране\s+на\s+фаровете|отопляемо\s+задно\s+стъкло|хромирани\s+външни\s+огледала|безрамково\s+вътрешно\s+огледало|пакет\s+за\s+пушачи|пакет\s+за\s+съхранение|отделение\s+за\s+смартфон|заключване\s+на\s+колелата|резервна\s+гума.*|двойни\s+сенници.*|слушалки.*|кабел\s+за\s+зареждане.*|мултифункционална\s+телефония|пакет\s+оборудване\s+usb\s+plus|пакет\s+против\s+кражба.*|дизайнерски\s+катарами.*|кожени\s+дръжки.*|осветени\s+лайсни.*|боядисани\s+спирачни\s+апарати|функция\s+за\s+офис.*|dab\s+тунер.*|цифрово\s+радио.*|homelink.*|предавател\s+за\s+отваряне\s+на\s+гаражна\s+врата.*|система\s+за\s+отопление\s+на\s+предното\s+стъкло|тонирани\s+задни.*|предно\s+стъкло\s+с\s+горно\s+тониране|черна\s+облицовка\s+на\s+прозорците|цветни\s+капаци\s+на\s+главините.*|настройка\s+на\s+автомобила.*|наблюдение\s+на\s+автомобила.*|контрол\s+на\s+сцеплението.*|подготовка\s+за\s+покривни.*|интегрирани\s+мигачи.*|чистачка\s+на.*|двойни\s+поставки\s+за\s+чаши.*|тапицерия\s+в\s+цвета\s+на\s+каросерията|комфортни\s+предни\s+облегалки\s+за\s+глава.*|sport\s+automatic\s+gearbox|headlining\s+anthracite|roller\s+sun\s+visor.*|connected\s+package\s+professional|dab\s+tuner|porsche\s+car\s+connect|connect\s+plus.*|система\s+за\s+гласово\s+управление|led\s+задни\s+светлини|интериор:\s*стандартна.*)$|външн[ио]\s+огледал\p{L}*\s+(?:в\s+цв(?:ета|ят)|с\s+амбиентно|с\s+асистент)|(?:електрически\s+(?:регулируеми|сгъваеми)\s+)?външни\s+огледала|външни\/вътрешни\s+огледала\s+с\s+автоматично|(?:асферично|изпъкнало)\s+външно\s+огледало|активен\s+преден\s+капак|резервоар\s+за\s+гориво|комплект\s+за\s+ремонт\s+на\s+гуми|integrated\s+universal\s+remote|деактивиране\s+на|въздушн[аи]\s+възглавниц|покривало\/ролетна\s+щора|програма\s+за\s+стабилизиране\s+на\s+ремарке|подготовка\s+за\s+(?:теглич|навигаци)|магазин\s+за\s+приложения|isofix\s+крепежни|поставки\s+за\s+предпазни\s+колани|спирачка\s+за\s+многократна|live\s+traffic|защита\s+при\s+преобръщане|диференциал\s*\(abd\)|метал(?:ическ[аои]|ик|н[аои])\s+боя|^металик$|перлен[ао]?\s*(?:боя|ефект|лак|покритие)|боя\s+с\s+(?:метален|перлен|минерален)|специалн[ао]\s+боя(?:дисване)?|боя\s+manufaktur|плътно\s+боядис|контрастно\s+боядис|боядисване\s*(?:-|в\s+цвят)|^цвят\s*:|боядисан[аио]?\s+(?:външни|решетки|надпис|ре\s*ar|в\s+)|интериорна\s+облицовка:\s*метална\s+конструкция|слонова\s+слонова|\b0[0-9a-z]{3}\b/iu;

const BASE_BG_COLOR_STEMS: Array<[RegExp, string]> = [
  [/тъмно\s*син/iu, "тъмносин"],
  [/светло\s*син/iu, "светлосин"],
  [/тъмно\s*сив/iu, "тъмносив"],
  [/светло\s*сив/iu, "светлосив"],
  [/тъмно\s*зелен/iu, "тъмнозелен"],
  [/черно[\-\s]*сапфир/iu, "черен сапфир"],
  [/брилянт\p{L}*\s+сребър\p{L}*/iu, "сребрист"],
  [/сребр\p{L}*/iu, "сребрист"],
  [/черн\p{L}*|черен/iu, "черен"],
  [/бял\p{L}*|бел\p{L}*/iu, "бял"],
  [/сив\p{L}*/iu, "сив"],
  [/син\p{L}*/iu, "син"],
  [/червен\p{L}*/iu, "червен"],
  [/зелен\p{L}*/iu, "зелен"],
  [/кафяв\p{L}*/iu, "кафяв"],
  [/бежов\p{L}*/iu, "бежов"],
  [/бронз\p{L}*/iu, "бронзов"],
  [/злат\p{L}*/iu, "златист"],
  [/оранж\p{L}*/iu, "оранжев"],
  [/жълт\p{L}*/iu, "жълт"],
  [/бордо/iu, "бордо"],
  [/антрацит/iu, "антрацит"],
];

/**
 * Resolves the exact natural Bulgarian spoken color of a car (e.g. "син металик", "черен металик",
 * "тъмносин металик", "бял перлен", "сив") without EVER emitting unnatural VIN-decoder phrases
 * like "металическа боя", "металик боя", or truncated "мет.".
 */
export function resolveExactSpokenCarColorBg(
  car: Pick<CarListing, "specs"> &
    Partial<Pick<CarListing, "title" | "extras" | "exteriorExtras" | "description">>,
): string {
  const rawSpecColor = String(car.specs?.color || "").trim();
  const allExtrasText = [...(car.exteriorExtras || []), ...(car.extras || [])].join(" | ");
  const titleText = String(car.title || "");

  // Check for explicit named factory colors in extras/title when helpful
  if (/черно[\-\s]*сапфир\p{L}*\s*металик/iu.test(allExtrasText)) {
    return "черен сапфир металик";
  }
  if (/брилянт\p{L}*\s+сребър\p{L}*\s+металик/iu.test(allExtrasText)) {
    return "сребрист металик";
  }

  let hasMetallic =
    /(?:^|[^\p{L}\p{N}])мет\.?(?=$|[^\p{L}\p{N}])|металик|метал(?:ическ[аои]|н[аои])\s+боя|боя\s+с\s+метален/iu.test(
      `${rawSpecColor} | ${allExtrasText} | ${car.description || ""}`,
    );
  const hasMatte = /(?:^|[^\p{L}\p{N}])(?:magno|мат(?:ов)?)(?=$|[^\p{L}\p{N}])/iu.test(
    `${rawSpecColor} | ${allExtrasText}`,
  );
  const hasPearl = /перлен[ао]?\s*(?:боя|ефект|лак|покритие)|diamond\s+white/iu.test(
    `${rawSpecColor} | ${allExtrasText}`,
  );
  if (hasMatte) hasMetallic = false;

  let baseColor = "";
  if (rawSpecColor) {
    const cleanedSpec = rawSpecColor
      .replace(/(?:^|[^\p{L}\p{N}])мет\.?(?=$|[^\p{L}\p{N}])/giu, " ")
      .replace(/(?:^|[^\p{L}\p{N}])метал(?:ик|ическ\p{L}*|ен)?(?=$|[^\p{L}\p{N}])/giu, " ")
      .replace(/(?:^|[^\p{L}\p{N}])перл\p{L}*(?=$|[^\p{L}\p{N}])/giu, " ")
      .replace(/(?:^|[^\p{L}\p{N}])боя(?=$|[^\p{L}\p{N}])/giu, " ")
      .replace(/\s+/g, " ")
      .trim();
    for (const [rx, canonical] of BASE_BG_COLOR_STEMS) {
      if (rx.test(cleanedSpec)) {
        baseColor = canonical;
        break;
      }
    }
    if (!baseColor && cleanedSpec.length >= 3) {
      baseColor = cleanedSpec.toLowerCase();
    }
  }

  // Fallback: infer exact base color from explicit "Цвят: ..." / factory color in extras, title, or "<цвят> металик" in description
  if (!baseColor) {
    const explicitColorExtra = [...(car.exteriorExtras || []), ...(car.extras || [])].find((e) =>
      /^(?:цвят\s*:|боядисване\s+в\s+цвят|специално\s+боядисване|черен\s+металик)/iu.test(e.trim()),
    );
    const descMatch = String(car.description || "").match(
      /(?:цвят\s*[:\-]?\s*|(?:тъмно|светло)?(?:син|черен|черн|сив|бял|бел|червен|зелен|кафяв|бежов|сребрист|бронзов|златист|бордо|антрацит)\p{L}*\s+металик)/iu,
    );
    const probe = `${explicitColorExtra || ""} ${titleText} ${descMatch ? descMatch[0] : ""}`;
    if (/china\s+blue/i.test(probe)) baseColor = "син";
    else if (/alpine\s+white|polar\s+white|candy\s+white|diamond\s+white/i.test(probe)) {
      baseColor = "бял";
    } else if (probe.trim()) {
      for (const [rx, canonical] of BASE_BG_COLOR_STEMS) {
        if (rx.test(probe)) {
          baseColor = canonical;
          break;
        }
      }
    }
  }

  if (!baseColor) return "";

  if (hasMatte) return `${baseColor} мат`;
  if (hasPearl) return `${baseColor} перлен цвят`;
  if (hasMetallic) return `${baseColor} металик`;
  return baseColor;
}

/**
 * Formats the exact car color into a smooth, natural Bulgarian hook phrase:
 * - "син металик" -> " в син металик"
 * - "бял перлен цвят" -> " в бял перлен цвят"
 * - "сив" -> " в сив цвят"
 */
export function formatNaturalSpokenColorPhraseBg(
  car: Pick<CarListing, "specs"> &
    Partial<Pick<CarListing, "title" | "extras" | "exteriorExtras" | "description">>,
): string {
  const exact = resolveExactSpokenCarColorBg(car);
  if (!exact) return "";
  if (/(?:металик|мат|цвят|бордо|антрацит)$/iu.test(exact)) {
    return ` в ${exact}`;
  }
  return ` в ${exact} цвят`;
}

function getExtraConceptKey(cleanText: string): string {
  const low = cleanText.toLowerCase();
  if (/^pdc$|парктроник|сензори\s+за\s+паркиран/i.test(low)) return "pdc_sensors";
  if (/навигац|^navi$/i.test(low)) return "navigation";
  if (/head[\-\s]?up|\bhud\b|хед[\-\s]?ъп|проекци/i.test(low)) return "head_up_display";
  if (/камер[аи]|surround\s+view|360/i.test(low)) return "camera";
  if (/амбиент/i.test(low)) return "ambient_light";
  if (/мултиволан|контроли\s+на\s+волана/i.test(low)) return "mf_steering";
  if (/burmester|bose|harman|bowers|озвуч/i.test(low)) return "premium_audio";
  if (/обдухван|вентилиран|климатизиран/i.test(low)) return "seat_ventilation";
  if (/подгрев|отопляем\p{L}*\s+(?:предни\s+)?седалк/iu.test(low)) return "seat_heating";
  if (/памет\s+на\s+седалк|седалки\s+с\s+памет|^memory$/iu.test(low)) return "seat_memory";
  if (/алкантар/iu.test(low)) return "alcantara";
  if (/панорам|шибедах/iu.test(low)) return "panoramic_roof";
  if (/дистроник|distronic/iu.test(low)) return "distronic";
  if (/4matic|quattro|xdrive|4motion|4x4/i.test(low)) return "awd_4x4";
  if (/джант/iu.test(low)) return "alloy_wheels";
  return low;
}

export function cleanShortExtra(extra: string): string {
  const raw = String(extra || "").trim();
  if (!raw) return "";

  // Convert technical wheel dimension tables ("алуминиеви джанти отпред/отзад: 9. 5x20 / 10x20 (AMG" or "9. 5x20 / 10x20 (AMG")
  // into crisp spoken Bulgarian ("20-цолови AMG алуминиеви джанти" / "алуминиеви джанти")
  if (
    (/джант/iu.test(raw) && (/\d\s*x\s*(1[7-9]|2[0-3])\b/i.test(raw) || /отпред\/отзад/iu.test(raw))) ||
    /\d\s*x\s*(1[7-9]|2[0-3])\s*\/\s*\d[\d.\s]*x\s*(1[7-9]|2[0-3])\b/i.test(raw)
  ) {
    const rimMatch = raw.match(/x\s*(1[7-9]|2[0-3])\b/i);
    const isAmg = /\bamg\b/i.test(raw);
    const isM = /\bm[\s\-]*(?:sport|pack|пакет)\b/iu.test(raw);
    const brandTag = isAmg ? " AMG" : isM ? " M" : "";
    return rimMatch
      ? `${rimMatch[1]}-цолови${brandTag} алуминиеви джанти`
      : `оригинални${brandTag} алуминиеви джанти`;
  }

  for (const [rx, bg] of ENGLISH_TO_BG_EXTRA_MAP) {
    if (rx.test(raw)) {
      return bg;
    }
  }

  let clean = raw
    // Strip closed (...) AND unclosed trailing "(" fragments from truncated VIN scrapes
    .replace(/\([^)]*\)/g, "")
    .replace(/\([^)]*$/g, "")
    .replace(/^[^()]*\)\s*/g, "")
    // Strip glued multi-item VIN suffixes like ". Допълнително оборудване: ..."
    .replace(/\.\s*Допълнително\s+оборудване:.*$/iu, "")
    .replace(/^тапицерия\s+на\s+седалките:\s*/iu, "")
    .replace(/^калъф\/тапицерия\s+на\s+седалк\p{L}*:\s*/iu, "")
    .replace(/^аудио\s+навигационна\s+система:?\s*/iu, "навигационна система ")
    .replace(/^интериорна\s+облицовка:\s*/iu, "интериорни детайли ")
    .replace(/\s+/g, " ")
    .replace(/[.,;:]+$/, "")
    .trim();

  for (const [rx, bg] of ENGLISH_TO_BG_EXTRA_MAP) {
    if (rx.test(clean)) {
      clean = bg;
      break;
    }
  }
  return clean;
}

/** Everyday equipment every car has — spoken only after the car's distinctive extras. */
const COMMON_EXTRA_RX =
  /^(?:abs|esp|asr|bas|ebd|eds|климатик|клима|ел\.?\s*стъкла|електрически\s+стъкла|електрически\s+огледала|централно\s+заключване|ц\.?\s*з\.?|круиз\s+контрол|сервоуправление|bluetooth|usb|aux|радио|cd|мултиволан|мултифункционален\s+волан|борд\w*\s+компютър|ел\.?\s*огледала|isofix|airbag|въздушни\s+възглавници|парктроник\s+сензори|навигационна\s+система|камера\s+за\s+заден\s+ход|автоматичен\s+климатроник|цифрово\s+радио\s+dab)$/iu;

/**
 * Flagship signature luxury features (tier 3) vs strong premium features (tier 2) vs ordinary items.
 * Ensures rare/distinctive equipment (Burmester, Bowers & Wilkins, Hyperscreen, Magic Vision Control,
 * Chauffeur, Energizing, Air Balance, Sport Chrono, Ceramic Brakes, Integral Active Steering,
 * MANUFAKTUR/designo Dinamica/Nappa, Rear-Seat Entertainment, Airmatic, Massage, AR Head-Up, etc.)
 * always headlines the narration instead of generic everyday features.
 */
const FLAGSHIP_LUXURY_EXTRA_RX =
  /burmester|bowers\s*&\s*wilkins|bang\s*&\s*olufsen|bose|harman\s*kardon|meridian|naim|focal|hyperscreen|hyper\s*screen|augmented\s+reality|добавена\s+реалност|head[\-\s]?up|хед[\-\s]?ъп|задни\s+забавления|екрани\s+за\s+задните|масаж|мултиконтурн|chauffeur|energizing|air\s+balance|magic\s+vision|pre[\-\s]?safe\s+impulse|sport\s+chrono|керамичн\p{L}*\s+спирач|pccb|airmatic|въздушно\s+окачване|адаптивно\s+окачване|integral\s+active|завиващ\s+заден|natural\s+interaction|нощно\s+виждане|night\s+vision|вакуум\s+на\s+вратите|soft\s*close|manufaktur|designo|dinamica|nappa|merino|алкантар|amg\s+track|amg\s+driver|stronger\s+than\s+time|digital\s+light|лазерн\p{L}*\s+фаров|матричн\p{L}*|multibeam|панорам\p{L}*\s+(?:стъклен\s+)?(?:покрив|люк)|2[0-3]-цолови|карбон|carbon/iu;

const STRONG_PREMIUM_EXTRA_RX =
  /360-градусов|surround\s+view|дистроник|distronic|driving\s+assistant\s+professional|parking\s+assistant\s+professional|дистанционно\s+паркиране|warmth\s+comfort|обдухване|вентилиран|14-посочн|с\s+памет|амбиентн\p{L}*|m\s+sport|amg\s+line|s-?line|shadow\s+line|фино\s+дърво|fineline|парково\s+отопление|led\s+проекция|gt\s+sport|емблемата\s+на\s+porsche|live\s+cockpit|дигитално\s+табло|4matic|quattro|xdrive|шибедах|кожен\s+салон|подгрев\s+на\s+седалките|отопляем\s+волан/iu;

function scoreLuxurySignatureExtra(clean: string): number {
  if (COMMON_EXTRA_RX.test(clean)) return 0;
  if (FLAGSHIP_LUXURY_EXTRA_RX.test(clean)) return 3;
  if (STRONG_PREMIUM_EXTRA_RX.test(clean)) return 2;
  return 1;
}

function selectSpokenHighlights(
  items: string[],
  maxLen: number,
  maxCount: number,
  preferredShotTags?: Set<PhotoShotTag>,
  zone: PhotoZone = "exterior",
): string[] {
  const candidates: Array<{
    clean: string;
    hasPhotoMatch: boolean;
    luxuryTier: number;
    isCommon: boolean;
    order: number;
  }> = [];
  const seenConcepts = new Set<string>();
  for (let i = 0; i < items.length; i++) {
    const rawItem = String(items[i] || "").trim();
    if (!rawItem || MUNDANE_EXTRA_FILTER_RX.test(rawItem)) continue;
    const clean = cleanShortExtra(rawItem);
    if (clean.length < 3 || clean.length > maxLen) continue;
    if (MUNDANE_EXTRA_FILTER_RX.test(clean) || FORBIDDEN_SPOKEN_PAINT_JARGON_RX.test(clean)) continue;
    const concept = getExtraConceptKey(clean);
    if (seenConcepts.has(concept)) continue;
    seenConcepts.add(concept);

    let hasPhotoMatch = false;
    if (preferredShotTags && preferredShotTags.size > 0) {
      const feat = detectVisualFeatureFromText(clean, zone);
      hasPhotoMatch =
        feat.featureKey !== null &&
        preferredShotTags.has(feat.preferredTags[0]);
    }
    const luxuryTier = scoreLuxurySignatureExtra(clean);
    candidates.push({
      clean,
      hasPhotoMatch,
      luxuryTier,
      isCommon: luxuryTier === 0,
      order: candidates.length,
    });
  }

  candidates.sort((a, b) => {
    // Flagship luxury signature features always outrank generic/ordinary features;
    // within the same quality tier, prefer features that actually have a matching photo.
    if (a.isCommon !== b.isCommon) return a.isCommon ? 1 : -1;
    if (a.luxuryTier !== b.luxuryTier) return b.luxuryTier - a.luxuryTier;
    if (a.hasPhotoMatch !== b.hasPhotoMatch) return a.hasPhotoMatch ? -1 : 1;
    return a.order - b.order;
  });

  return candidates.slice(0, maxCount).map((c) => c.clean);
}

function extractDescriptionHighlights(description: string): string[] {
  const lines = String(description || "")
    .split(/\n+/)
    .map((l) => l.trim())
    .filter(
      (l) =>
        l.length >= 12 &&
        !/^(допълнително оборудване|наличен|добавяне|лизинг!?\s*за повече|08\d{7})/i.test(l) &&
        !/^[A-Z0-9]{2,5}\s+/i.test(l) &&
        !FORBIDDEN_SPOKEN_PAINT_JARGON_RX.test(l) &&
        !MUNDANE_EXTRA_FILTER_RX.test(l),
    );
  return lines.slice(0, 4);
}

export interface ScriptHookMeta {
  hookId: string;
  hookLabelBg: string;
  preset: ScriptStylePreset;
  seed: number;
  usedGemini?: boolean;
  articleSources?: Array<{ title: string; url: string }>;
  articleFacts?: string[];
}

export interface ScriptVariationOptions {
  /** Explicit seed for reproducible variation. When omitted (and randomize is falsy), derives a car-specific seed so different cars get different hooks automatically. */
  variantSeed?: number | string;
  /** Recently used hook IDs to avoid repeating back-to-back. */
  avoidHookIds?: string[];
  /** When true, generates a fresh randomized variation every call while avoiding recent hooks. */
  randomize?: boolean;
  /**
   * Ordered shot tags actually present in the uploaded clips/photos. Used (a) to mix the clip
   * content into the seed so every video gets its own wording and (b) to mention details that are
   * really visible on screen.
   */
  clipShotTags?: ReadonlyArray<PhotoShotTag>;
  /**
   * Full per-clip visual & audio analysis manifest from uploaded clips.
   * When present, the generated script strictly follows ONLY the zones and visual details
   * present in the analyzed clips in their exact on-screen order.
   */
  analyzedClips?: ReadonlyArray<AnalyzedClipForScript>;
}

export const CREATIVE_HOOK_ANGLES_BG = [
  "Престиж и първо впечатление (изтънчен тон — присъствието на автомобила още от пръв поглед)",
  "Инженерство и характер (започни с най-впечатляващата техническа особеност на модела от статиите)",
  "Най-необичайната екстра (отвори с най-редкото оборудване от описанието на ТАЗИ кола)",
  "Двигателят и усещането (конските сили и характерът на агрегата като преживяване, не като цифра)",
  "Комфорт и шумоизолация (усещането от дългия път и спокойствието в салона)",
  "Произход и репутация на модела (поколението, марката и проверените факти от статиите и описанието — без да споменаваш сервизна история или собственик, ако не са написани в описанието)",
  "Дизайнерски език (линиите, пропорциите и детайлите, които отличават модела)",
  "Рядкост и наличност (спокойно, без насилие — автомобил, който заслужава внимание)",
  "Автомобилно ревю (започни като водещ на престижно списание: „Според автомобилните ревюта…“)",
  "За ценителя (за какъв шофьор е създаден този автомобил — само по реалните данни)",
] as const;

function hashStringToUint32(input: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

function makeSeededRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface HookTemplateDef {
  id: string;
  labelBg: string;
  presets: ScriptStylePreset[];
  eligible?: (ctx: HookTemplateContext) => boolean;
  render: (ctx: HookTemplateContext) => string;
}

interface HookTemplateContext {
  cleanBrandModel: string;
  colorPhrase: string;
  year: number;
  powerHp: number;
  hasPrice: boolean;
  monthlyValueText: string;
  downPaymentValueText: string;
  priceBadgeText: string;
}

const HOOK_TEMPLATES: HookTemplateDef[] = [
  // --- Dynamic Reel / TikTok Hooks (12 distinct angles) ---
  {
    id: "reel_scroll_stop",
    labelBg: "Спри скрола",
    presets: ["dynamic_reel"],
    render: (c) =>
      `Спрете да скролвате за секунда — вижте какво току-що паркира пред ИС АУТО Варна: ${c.cleanBrandModel}${c.colorPhrase}!`,
  },
  {
    id: "reel_power_shock",
    labelBg: "Мощност и емоция",
    presets: ["dynamic_reel"],
    eligible: (c) => c.powerHp >= 180,
    render: (c) =>
      `${c.powerHp} конски сили и визия, която обръща глави на всеки светофар — запознайте се с този ${c.cleanBrandModel}${c.colorPhrase}!`,
  },
  {
    id: "reel_monthly_shock",
    labelBg: "Шок от месечната вноска",
    presets: ["dynamic_reel", "leasing_offer"],
    eligible: (c) => c.hasPrice,
    render: (c) => {
      const cleanMonthly = c.monthlyValueText.replace(/\s*\/\s*мес\.?/gi, "").trim();
      return `Вярвате ли, че можете да карате ${c.cleanBrandModel}${c.colorPhrase} срещу ${cleanMonthly} на месец? Погледнете го отблизо!`;
    },
  },
  {
    id: "reel_rate_1_10",
    labelBg: "Оценка от 1 до 10",
    presets: ["dynamic_reel"],
    render: (c) =>
      `Оценете този ${c.cleanBrandModel}${c.colorPhrase} от едно до десет — само погледнете как стои на пътя!`,
  },
  {
    id: "reel_fresh_arrival",
    labelBg: "Ново попълнение",
    presets: ["dynamic_reel"],
    render: (c) =>
      `Ново попълнение в двора на ИС АУТО Варна — и този ${c.cleanBrandModel}${c.colorPhrase} няма да се задържи дълго!`,
  },
  {
    id: "reel_question_dream",
    labelBg: "Директен въпрос",
    presets: ["dynamic_reel"],
    render: (c) =>
      `Търсите автомобил, който събира погледите, без да правите компромис? Това е ${c.cleanBrandModel}${c.colorPhrase}!`,
  },
  {
    id: "reel_pov_morning",
    labelBg: "POV мечта",
    presets: ["dynamic_reel"],
    render: (c) =>
      `Представете си да стартирате всяка сутрин с този ${c.cleanBrandModel}${c.colorPhrase}!`,
  },
  {
    id: "reel_no_boring",
    labelBg: "Срещу скучните обяви",
    presets: ["dynamic_reel"],
    render: (c) =>
      `Забравете скучните обяви — ето един истински ${c.cleanBrandModel}${c.colorPhrase}, готов за път още днес!`,
  },
  {
    id: "reel_year_fresh",
    labelBg: "Година и състояние",
    presets: ["dynamic_reel"],
    eligible: (c) => c.year >= 2018,
    render: (c) =>
      `${c.year} година, безупречна визия и нула компромиси — разгледайте този ${c.cleanBrandModel}${c.colorPhrase}!`,
  },
  {
    id: "reel_presence",
    labelBg: "Присъствие на пътя",
    presets: ["dynamic_reel"],
    render: (c) =>
      `Ако търсите присъствие на пътя, което не остава незабелязано — ${c.cleanBrandModel}${c.colorPhrase} е точно за вас!`,
  },
  {
    id: "reel_ready_today",
    labelBg: "Готов за път днес",
    presets: ["dynamic_reel"],
    render: (c) =>
      `Наличен във Варна и готов да тръгне с вас още днес — погледнете отблизо този ${c.cleanBrandModel}${c.colorPhrase}!`,
  },
  {
    id: "reel_classic_look",
    labelBg: "Директен фокус",
    presets: ["dynamic_reel"],
    render: (c) =>
      `Погледнете външната визия на този ${c.cleanBrandModel}${c.colorPhrase}!`,
  },

  // --- Luxury / Premium Review Hooks (6 distinct angles) ---
  {
    id: "lux_first_sight",
    labelBg: "Класа от пръв поглед",
    presets: ["luxury_review"],
    render: (c) =>
      `Безупречен стил и класа от първия поглед — това е ${c.cleanBrandModel}${c.colorPhrase}, наличен в Автокъща ИС АУТО Варна.`,
  },
  {
    id: "lux_lines",
    labelBg: "Истински лукс",
    presets: ["luxury_review"],
    render: (c) =>
      `Истинският лукс се познава още отдалеч — погледнете елегантните линии на този ${c.cleanBrandModel}${c.colorPhrase}.`,
  },
  {
    id: "lux_prestige_power",
    labelBg: "Престиж и динамика",
    presets: ["luxury_review"],
    render: (c) =>
      `Когато престижът и динамиката се срещнат в един автомобил, резултатът е точно този ${c.cleanBrandModel}${c.colorPhrase}.`,
  },
  {
    id: "lux_impression",
    labelBg: "Впечатление навсякъде",
    presets: ["luxury_review"],
    render: (c) =>
      `Някои коли просто се карат, а други оставят впечатление навсякъде — вижте ${c.cleanBrandModel}${c.colorPhrase} в ИС АУТО Варна.`,
  },
  {
    id: "lux_no_words",
    labelBg: "Без излишни думи",
    presets: ["luxury_review"],
    render: (c) =>
      `Класа, която не се нуждае от излишни думи — запознайте се с този изключителен ${c.cleanBrandModel}${c.colorPhrase}.`,
  },
  {
    id: "lux_character",
    labelBg: "Изтънчен характер",
    presets: ["luxury_review"],
    render: (c) =>
      `Изтънчен характер, прецизен дизайн и премиум излъчване — представяме ви ${c.cleanBrandModel}${c.colorPhrase}.`,
  },

  {
    id: "lux_engineering",
    labelBg: "Инженерство",
    presets: ["luxury_review"],
    render: (c) =>
      `Зад всеки детайл на този ${c.cleanBrandModel}${c.colorPhrase} стои прецизно инженерство — нека го разгледаме внимателно.`,
  },
  {
    id: "lux_power_calm",
    labelBg: "Мощност със самообладание",
    presets: ["luxury_review"],
    eligible: (c) => c.powerHp >= 150,
    render: (c) =>
      `${c.powerHp} конски сили, поднесени със самообладание — така звучи ${c.cleanBrandModel}${c.colorPhrase}.`,
  },
  {
    id: "lux_year_character",
    labelBg: "Характер на поколението",
    presets: ["luxury_review"],
    eligible: (c) => c.year >= 2005,
    render: (c) =>
      `${c.year} година, характерен дизайн и автентично усещане — запознайте се с ${c.cleanBrandModel}${c.colorPhrase}.`,
  },
  {
    id: "lux_presence",
    labelBg: "Присъствие",
    presets: ["luxury_review"],
    render: (c) =>
      `Присъствие, което не се налага да бъде обяснявано — ${c.cleanBrandModel}${c.colorPhrase}, представен от ИС АУТО Варна.`,
  },
  {
    id: "lux_detail",
    labelBg: "Вниманието към детайла",
    presets: ["luxury_review"],
    render: (c) =>
      `Истинската класа се крие в детайла — и този ${c.cleanBrandModel}${c.colorPhrase} има какво да покаже.`,
  },
  {
    id: "lux_choice",
    labelBg: "Изборът на ценителя",
    presets: ["luxury_review"],
    render: (c) =>
      `Изборът на ценителя в ИС АУТО Варна: ${c.cleanBrandModel}${c.colorPhrase}.`,
  },

  // --- Leasing Offer Hooks (6 distinct angles) ---
  {
    id: "lease_verified",
    labelBg: "Проверен на лизинг",
    presets: ["leasing_offer"],
    render: (c) =>
      `Търсите проверен премиум автомобил във Варна на гъвкав лизинг? Автокъща ИС АУТО представя ${c.cleanBrandModel}${c.colorPhrase}.`,
  },
  {
    id: "lease_no_block",
    labelBg: "Без блокиране на капитал",
    presets: ["leasing_offer"],
    render: (c) =>
      `Мечтаете за ${c.cleanBrandModel}${c.colorPhrase}, но не искате да блокирате цялата сума наведнъж? Вижте тази лизингова оферта!`,
  },
  {
    id: "lease_keys_fast",
    labelBg: "Бързо одобрение",
    presets: ["leasing_offer"],
    render: (c) =>
      `Гъвкаво одобрение за лизинг и ключовете в ръката ви — запознайте се с този ${c.cleanBrandModel}${c.colorPhrase} в ИС АУТО Варна.`,
  },
  {
    id: "lease_20_down",
    labelBg: "С 20% първоначална",
    presets: ["leasing_offer"],
    eligible: (c) => c.hasPrice,
    render: (c) =>
      `С едва 20% първоначална вноска този ${c.cleanBrandModel}${c.colorPhrase} може да бъде вашият нов автомобил още тази седмица!`,
  },
  {
    id: "lease_transparent",
    labelBg: "Прозрачни условия",
    presets: ["leasing_offer"],
    render: (c) =>
      `Прозрачни условия, реални километри и удобна месечна вноска — вижте защо ${c.cleanBrandModel}${c.colorPhrase} си заслужава!`,
  },
  {
    id: "lease_upgrade",
    labelBg: "Време за ъпгрейд",
    presets: ["leasing_offer"],
    render: (c) =>
      `Време е за ъпгрейд без излишно чакане — ИС АУТО Варна ви представя ${c.cleanBrandModel}${c.colorPhrase} с изгоден лизинг.`,
  },
];

const EXTERIOR_BRIDGE_TEMPLATES: Array<(extList: string) => string> = [
  (ext) => ` Отвън впечатлява с ${ext}.`,
  (ext) => ` Външната визия изпъква с ${ext}.`,
  (ext) => ` Екстериорът привлича погледа с ${ext}.`,
  (ext) => ` Вниманието привличат външните детайли — ${ext}.`,
  (ext) => ` Отвън автомобилът е оборудван с ${ext}.`,
  (ext) => ` Линиите на купето се допълват отлично от ${ext}.`,
];

const EXTERIOR_FALLBACK_TEMPLATES: string[] = [
  " Външната визия съчетава изчистени пропорции, прецизни линии и уверено присъствие на пътя.",
  " Силуетът и детайлите по купето подчертават премерения и разпознаваем характер на модела.",
  " Екстериорът излъчва сдържана елегантност и ясно заявен премиум статус.",
];

const INTERIOR_OPENING_TEMPLATES: Array<(intList: string) => string> = [
  (intList) =>
    `Интериорът поставя акцента върху прецизните материали и детайла — оборудването включва ${intList}.`,
  (intList) =>
    `В салона фокусът е върху спокойствието и технологиите — на разположение са ${intList}.`,
  (intList) =>
    `Кабината посреща с изтънчена ергономия и специално подбрани екстри: ${intList}.`,
  (intList) =>
    `Отвътре атмосферата е изцяло в духа на високия клас — с ${intList}.`,
  (intList) =>
    `Зад волана и на задните места впечатление правят ${intList}.`,
  (intList) =>
    `В интериора са обединени комфорт от висок клас и модерни решения: ${intList}.`,
  (intList) =>
    `Вътрешното пространство се отличава с подбрани опции: ${intList}.`,
];

const SPECS_INTRO_TEMPLATES: Array<(specsList: string) => string> = [
  (s) => `Задвижването обединява ${s}.`,
  (s) => `Техническата конфигурация включва ${s}.`,
  (s) => `Динамиката и увереността на пътя се дължат на ${s}.`,
  (s) => `Под капака работи ${s}.`,
  (s) => `Спецификацията на този екземпляр включва ${s}.`,
];

const EV_SPECS_INTRO_TEMPLATES: Array<(specsList: string) => string> = [
  (s) => `Електрическото задвижване осигурява ${s}.`,
  (s) => `Техническата конфигурация включва ${s}.`,
  (s) => `Моменталната тяга и тишината на пътя идват от ${s}.`,
];

const CTA_TEMPLATES: string[] = [
  "Очакваме Ви за оглед и тест драйв в ИС АУТО Варна, Бизнес Парк, сграда Б 6.",
  "Заповядайте на индивидуален оглед в ИС АУТО Варна, Бизнес Парк, сграда Б 6.",
  "Този автомобил Ви очаква на живо в ИС АУТО Варна, Бизнес Парк, сграда Б 6.",
  "Свържете се с екипа на ИС АУТО Варна и запазете своя тест драйв в Бизнес Парк, сграда Б 6.",
  "Запазете час за оглед в ИС АУТО Варна, Бизнес Парк, сграда Б 6, и го усетете зад волана.",
  "Открийте автомобила на живо в ИС АУТО Варна, Бизнес Парк, сграда Б 6.",
];

const INTERIOR_ONLY_HOOK_TEMPLATES: Array<(ctx: HookTemplateContext) => string> = [
  (c) =>
    `Интериорът на този ${c.cleanBrandModel}${c.colorPhrase} в ИС АУТО Варна впечатлява с внимание към всеки детайл.`,
  (c) =>
    `Кабината на ${c.cleanBrandModel}${c.colorPhrase} съчетава изискана ергономия и висок клас оборудване.`,
  (c) =>
    `Разгледайте отблизо салона на този ${c.cleanBrandModel}${c.colorPhrase}, наличен в ИС АУТО Варна.`,
];

const WIDE_EXTERIOR_CLIP_TAGS = new Set<PhotoShotTag>([
  "ext_front_hero",
  "ext_front_34",
  "ext_side_profile",
  "ext_rear_34",
  "ext_rear",
]);

const WHOLE_CAR_EXTERIOR_EXTRA_RX =
  /4x4|4matic|xdrive|quattro|4motion|awd|окачван|suspension|airmatic|pasm|shadow\s+line|нощен\s+пакет|m[\s\-]*пакет|mpack|s[\-\s]?line|amg\s+line|amg\s+advanced|стайлинг\s+пакет/iu;

const EXTERIOR_DETAIL_CLIP_TAGS = new Set<PhotoShotTag>([
  "ext_wheel",
  "ext_brakes",
  "ext_headlight",
  "ext_taillight",
  "ext_grille",
  "ext_exhaust",
  "ext_roof",
  "ext_mirror",
  "ext_engine",
]);

function isTagCompatibleForFeature(primaryTag: PhotoShotTag, clipTag: PhotoShotTag): boolean {
  if (primaryTag === clipTag) return true;
  if (
    (primaryTag === "ext_roof" && clipTag === "int_sunroof") ||
    (primaryTag === "int_sunroof" && clipTag === "ext_roof")
  ) {
    return true;
  }
  if (
    (primaryTag === "ext_rear_34" && clipTag === "ext_rear") ||
    (primaryTag === "ext_rear" && clipTag === "ext_rear_34")
  ) {
    return true;
  }
  if (
    (primaryTag === "ext_front_34" && clipTag === "ext_front_hero") ||
    (primaryTag === "ext_front_hero" && clipTag === "ext_front_34")
  ) {
    return true;
  }
  return false;
}

export interface ClipGroundedFeaturesResult {
  summary: AnalyzedClipsZoneSummary;
  exteriorHighlights: string[];
  interiorHighlights: string[];
  unshownExcludedCount: number;
}

/**
 * Matches car listing extras strictly against the analyzed video clips:
 * - Keeps ONLY visual features actually seen in the analyzed clips (ordered 1:1 with clip sequence).
 * - Enriches analyzed clip tags with exact listing details (e.g. `ext_wheel` + "20-цолови AMG джанти",
 *   `int_audio` + "премиум озвучаване Burmester", `ext_brakes` + "керамични спирачки").
 * - Injects natural Bulgarian descriptions for analyzed clip details missing from the listing extras.
 * - Excludes unshown visual listing extras so the narrator never talks about parts absent from the video.
 */
export function resolveClipGroundedFeaturesForScript(
  analyzedClips: ReadonlyArray<AnalyzedClipForScript>,
  listingExteriorExtras: ReadonlyArray<string>,
  listingInteriorExtras: ReadonlyArray<string>,
  extraRecognizedInteriorFeaturesBg?: ReadonlyArray<string>,
): ClipGroundedFeaturesResult {
  const summary = getAnalyzedClipsZoneSummary(analyzedClips);

  interface OrderedClipEntry {
    order: number;
    zone: PhotoZone;
    shotTag: PhotoShotTag;
    exactBadgeBg?: string;
    detectedFeaturesBg: string[];
  }

  const orderedEntries: OrderedClipEntry[] = [];
  let entrySeq = 0;
  for (const c of analyzedClips) {
    if (c.keyframes && c.keyframes.length > 1) {
      for (const kf of c.keyframes) {
        orderedEntries.push({
          order: entrySeq++,
          zone: kf.zone,
          shotTag: kf.shotTag,
          exactBadgeBg: kf.labelBg,
          detectedFeaturesBg: kf.zone === "interior" ? [...(c.detectedFeaturesBg || [])] : [],
        });
      }
    } else {
      orderedEntries.push({
        order: entrySeq++,
        zone: c.zone,
        shotTag: c.shotTag,
        exactBadgeBg: c.exactBadgeBg || c.shotLabelBg,
        detectedFeaturesBg: [...(c.detectedFeaturesBg || [])],
      });
    }
  }

  const hasWideExterior = orderedEntries.some(
    (e) => e.zone === "exterior" && WIDE_EXTERIOR_CLIP_TAGS.has(e.shotTag),
  );

  const matchExtraToClipEntry = (
    cleanExtra: string,
    zone: PhotoZone,
  ): { matched: boolean; order: number; featureKey: string | null; isWholeCar: boolean } => {
    const feat = detectVisualFeatureFromText(cleanExtra, zone);
    if (feat.featureKey === null) {
      if (zone === "exterior") {
        return { matched: summary.hasExterior, order: 500, featureKey: null, isWholeCar: true };
      }
      return { matched: summary.hasInterior, order: 500, featureKey: null, isWholeCar: true };
    }
    if (zone === "exterior" && feat.featureKey === "side_profile" && WHOLE_CAR_EXTERIOR_EXTRA_RX.test(cleanExtra)) {
      const wideIdx = orderedEntries.findIndex(
        (e) => e.zone === "exterior" && WIDE_EXTERIOR_CLIP_TAGS.has(e.shotTag),
      );
      return {
        matched: wideIdx >= 0,
        order: wideIdx >= 0 ? 400 + wideIdx : -1,
        featureKey: feat.featureKey,
        isWholeCar: true,
      };
    }

    const primaryTag = feat.preferredTags[0];
    for (const entry of orderedEntries) {
      if (primaryTag && isTagCompatibleForFeature(primaryTag, entry.shotTag)) {
        return { matched: true, order: entry.order, featureKey: feat.featureKey, isWholeCar: false };
      }
      const badgeHint = [entry.exactBadgeBg || "", ...entry.detectedFeaturesBg].join(" ");
      if (badgeHint.trim()) {
        const hintFeat = detectVisualFeatureFromText(badgeHint, entry.zone);
        if (hintFeat.featureKey && hintFeat.featureKey === feat.featureKey) {
          return { matched: true, order: entry.order, featureKey: feat.featureKey, isWholeCar: false };
        }
      }
    }
    return { matched: false, order: -1, featureKey: feat.featureKey, isWholeCar: false };
  };

  let unshownExcludedCount = 0;

  const cleanListingList = (items: ReadonlyArray<string>, maxLen: number): string[] => {
    const res: string[] = [];
    const seen = new Set<string>();
    for (const raw of items) {
      const trimmed = String(raw || "").trim();
      if (!trimmed || MUNDANE_EXTRA_FILTER_RX.test(trimmed)) continue;
      const clean = cleanShortExtra(trimmed);
      if (clean.length < 3 || clean.length > maxLen) continue;
      if (MUNDANE_EXTRA_FILTER_RX.test(clean) || FORBIDDEN_SPOKEN_PAINT_JARGON_RX.test(clean)) continue;
      const key = getExtraConceptKey(clean);
      if (seen.has(key)) continue;
      seen.add(key);
      res.push(clean);
    }
    return res;
  };

  // --- Exterior highlights (strictly grounded in analyzed exterior clips) ---
  const exteriorHighlights: string[] = [];
  if (summary.hasExterior) {
    const extCandidates = cleanListingList(listingExteriorExtras, 48);
    const matchedByOrder: Array<{ text: string; order: number; featureKey: string | null; isWholeCar: boolean }> = [];
    for (const clean of extCandidates) {
      const m = matchExtraToClipEntry(clean, "exterior");
      if (m.matched) {
        matchedByOrder.push({ text: clean, order: m.order, featureKey: m.featureKey, isWholeCar: m.isWholeCar });
      } else {
        unshownExcludedCount++;
      }
    }

    const usedConcepts = new Set<string>();
    const usedFeatureKeys = new Set<string>();
    const pushExt = (text: string, fk?: string | null) => {
      const clean = text.trim();
      if (!clean) return;
      const concept = getExtraConceptKey(clean);
      if (usedConcepts.has(concept)) return;
      if (fk && usedFeatureKeys.has(fk)) return;
      usedConcepts.add(concept);
      if (fk) usedFeatureKeys.add(fk);
      exteriorHighlights.push(clean);
    };

    // Walk exterior detail clips in exact on-screen order
    for (const entry of orderedEntries) {
      if (entry.zone !== "exterior") continue;
      if (!EXTERIOR_DETAIL_CLIP_TAGS.has(entry.shotTag)) continue;
      const directMatch = matchedByOrder.find(
        (m) => !m.isWholeCar && m.order === entry.order && (!m.featureKey || !usedFeatureKeys.has(m.featureKey)),
      );
      if (directMatch) {
        pushExt(directMatch.text, directMatch.featureKey);
      } else {
        const phrase = getNaturalClipPhraseBg(entry.shotTag, entry.exactBadgeBg);
        if (phrase) {
          const fk = detectVisualFeatureFromText(phrase, "exterior").featureKey;
          pushExt(phrase, fk);
        }
      }
      if (exteriorHighlights.length >= 5) break;
    }

    // Add matched whole-car styling/drivetrain extras (e.g. M пакет, 4Matic) when wide exterior clips exist
    if (hasWideExterior && exteriorHighlights.length < 4) {
      const wholeCarExtras = matchedByOrder
        .filter((m) => m.isWholeCar)
        .sort((a, b) => a.order - b.order);
      for (const m of wholeCarExtras) {
        pushExt(m.text, m.featureKey);
        if (exteriorHighlights.length >= 4) break;
      }
    }
  } else {
    unshownExcludedCount += cleanListingList(listingExteriorExtras, 48).length;
  }

  // --- Interior highlights (strictly grounded in analyzed interior clips) ---
  const interiorHighlights: string[] = [];
  if (summary.hasInterior) {
    const intCandidates = cleanListingList(listingInteriorExtras, 52);
    const matchedByOrder: Array<{ text: string; order: number; featureKey: string | null; isWholeCar: boolean }> = [];
    for (const clean of intCandidates) {
      const m = matchExtraToClipEntry(clean, "interior");
      if (m.matched) {
        matchedByOrder.push({ text: clean, order: m.order, featureKey: m.featureKey, isWholeCar: m.isWholeCar });
      } else {
        unshownExcludedCount++;
      }
    }

    const usedConcepts = new Set<string>();
    const usedFeatureKeys = new Set<string>();
    const pushInt = (text: string, fk?: string | null, allowSameFeatureKey = false) => {
      const clean = text.trim();
      if (!clean) return;
      const concept = getExtraConceptKey(clean);
      if (usedConcepts.has(concept)) return;
      if (!allowSameFeatureKey && fk && usedFeatureKeys.has(fk)) return;
      usedConcepts.add(concept);
      if (fk) usedFeatureKeys.add(fk);
      interiorHighlights.push(clean);
    };

    // Walk interior clips in exact on-screen order
    for (const entry of orderedEntries) {
      if (entry.zone !== "interior") continue;
      const matchesForClip = matchedByOrder.filter((m) => !m.isWholeCar && m.order === entry.order);
      if (matchesForClip.length > 0) {
        // Keep up to 2 distinct concepts for rich seat/cockpit clips (e.g. "кожен салон" + "подгрев на седалките")
        let addedForEntry = 0;
        for (const m of matchesForClip) {
          pushInt(m.text, m.featureKey, addedForEntry > 0 && entry.shotTag === "int_front_seats");
          addedForEntry++;
          if (addedForEntry >= 2 || interiorHighlights.length >= 6) break;
        }
      } else {
        // Prefer a visually detected feature from this clip that matches its shotTag
        const detectedForTag = entry.detectedFeaturesBg
          .map((f) => cleanShortExtra(f))
          .filter((f) => f.length >= 3 && !FORBIDDEN_SPOKEN_PAINT_JARGON_RX.test(f))
          .find((f) => {
            const df = detectVisualFeatureFromText(f, "interior");
            return df.preferredTags[0] && isTagCompatibleForFeature(df.preferredTags[0], entry.shotTag);
          });
        const phrase = detectedForTag || getNaturalClipPhraseBg(entry.shotTag, entry.exactBadgeBg);
        if (phrase) {
          const fk = detectVisualFeatureFromText(phrase, "interior").featureKey;
          pushInt(phrase, fk);
        }
      }
      if (interiorHighlights.length >= 6) break;
    }

    // Include any additional visually-confirmed interior features from Gemini/SigLIP on the analyzed clips
    const extraVisualInt = Array.from(
      new Set([
        ...orderedEntries.filter((e) => e.zone === "interior").flatMap((e) => e.detectedFeaturesBg),
        ...(extraRecognizedInteriorFeaturesBg || []),
      ]),
    )
      .map((f) => cleanShortExtra(f))
      .filter((f) => f.length >= 3 && !FORBIDDEN_SPOKEN_PAINT_JARGON_RX.test(f));

    for (const vf of extraVisualInt) {
      if (interiorHighlights.length >= 6) break;
      const m = matchExtraToClipEntry(vf, "interior");
      if (m.matched) {
        pushInt(vf, m.featureKey);
      }
    }
  } else {
    unshownExcludedCount += cleanListingList(listingInteriorExtras, 52).length;
  }

  return {
    summary,
    exteriorHighlights,
    interiorHighlights,
    unshownExcludedCount,
  };
}

function rotateHighlightsWithSeed(items: string[], rng: () => number, isRandomized: boolean): string[] {
  if (!isRandomized || items.length <= 2) return items;
  // Keep top photo-matched highlight near front while rotating secondary order for fresh scripts
  const head = items[0];
  const tail = [...items.slice(1)];
  for (let i = tail.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [tail[i], tail[j]] = [tail[j], tail[i]];
  }
  return rng() < 0.35 && tail.length > 0 ? [tail[0], head, ...tail.slice(1)] : [head, ...tail];
}

/**
 * Generates a fresh, varied Bulgarian automotive script along with metadata about the chosen hook.
 * - Different cars automatically get different hooks based on their ID/title.
 * - Passing `{ randomize: true, avoidHookIds }` guarantees a brand-new hook & varied wording every click!
 * - Passing `{ analyzedClips }` builds the script STRICTLY from the analyzed clips' zones, visual details, and order.
 * - Strictly isolates Exterior vs Interior features per segment and announces exact IS AUTO Calculator leasing figures.
 */
export function buildBulgarianScriptWithMeta(
  car: Pick<
    CarListing,
    | "title"
    | "priceText"
    | "priceEur"
    | "vatNote"
    | "specs"
    | "exteriorExtras"
    | "interiorExtras"
    | "description"
    | "photos"
  > & { id?: string; extras?: string[] },
  preset: ScriptStylePreset = "luxury_review",
  options?: ScriptVariationOptions,
): { segments: ScriptSegment[]; hookMeta: ScriptHookMeta } {
  const { specs } = car;
  const cleanBrandModel = resolveSpokenBrandModelBg(car);

  const quote = calculateCarLeasingQuote(car);
  const analyzedClips = options?.analyzedClips && options.analyzedClips.length > 0
    ? options.analyzedClips
    : null;

  const isRandomized = Boolean(options?.randomize || options?.variantSeed !== undefined);
  const clipSigInput = analyzedClips
    ? buildAnalyzedClipsSignature(analyzedClips)
    : buildClipSignature(options?.clipShotTags || []);
  const seed =
    options?.variantSeed !== undefined
      ? typeof options.variantSeed === "number"
        ? options.variantSeed >>> 0
        : hashStringToUint32(String(options.variantSeed))
      : options?.randomize
        ? ((Date.now() ^ Math.floor(Math.random() * 0xffffffff)) >>> 0)
        : hashStringToUint32(
            `${car.id || car.title}::${preset}::${String(car.description || "").trim().slice(0, 600)}::${clipSigInput}`,
          );

  const rng = makeSeededRng(seed);
  // Defensively re-categorize both exterior & interior arrays so zero leaks happen even on older cached data
  const cleanCat = categorizeExtrasFromListing(car, {
    allowStructuredWhenClipsShowThem: Boolean(analyzedClips && analyzedClips.length > 0),
  });

  const clipGrounded = analyzedClips
    ? resolveClipGroundedFeaturesForScript(
        analyzedClips,
        cleanCat.exteriorExtras,
        cleanCat.interiorExtras,
      )
    : null;

  const hasExteriorScene = clipGrounded ? clipGrounded.summary.hasExterior : true;
  const hasInteriorScene = clipGrounded ? clipGrounded.summary.hasInterior : true;

  const isFactCompatibleWithAnalyzedClips = (factText: string, zone?: PhotoZone): boolean => {
    if (!clipGrounded) return true;
    const zonesToCheck: PhotoZone[] = zone ? [zone, zone === "exterior" ? "interior" : "exterior"] : ["exterior", "interior"];
    for (const z of zonesToCheck) {
      const feat = detectVisualFeatureFromText(factText, z);
      if (!feat.featureKey) continue;
      if (z === "interior" && !hasInteriorScene) return false;
      if (z === "exterior" && !hasExteriorScene) return false;
      const primaryTag = feat.preferredTags[0];
      if (!primaryTag) continue;
      let matched = false;
      for (const t of clipGrounded.summary.allTags) {
        if (isTagCompatibleForFeature(primaryTag, t)) {
          matched = true;
          break;
        }
      }
      if (!matched) return false;
    }
    return true;
  };

  // Facts mined from the ad description (service history, owner, condition, mechanics...)
  const rawListingFacts = extractListingFacts(car.description, 10);
  const clipSafeListingFacts = clipGrounded
    ? rawListingFacts.filter((f) => {
        if (f.kind === "interior" && !hasInteriorScene) return false;
        if (f.kind === "exterior" && !hasExteriorScene) return false;
        return isFactCompatibleWithAnalyzedClips(
          f.text,
          f.kind === "interior" ? "interior" : f.kind === "exterior" ? "exterior" : undefined,
        );
      })
    : rawListingFacts;
  const pickedFacts = pickListingFactsForScenes(clipSafeListingFacts, rng);
  const factConnectors = getFactConnectorsBg();
  const renderFact = (text: string): string => {
    const connector = factConnectors[Math.floor(rng() * factConnectors.length)];
    return ensureSentenceEnd(
      rng() < 0.6 ? `${connector}${lowerFirstIfPlainWord(text)}` : text,
    );
  };

  let extHighlights: string[];
  let intHighlights: string[];

  if (clipGrounded) {
    // Strictly preserve analyzed clip order so narration flows 1:1 with the uploaded clips!
    extHighlights = clipGrounded.exteriorHighlights;
    intHighlights = clipGrounded.interiorHighlights;
  } else {
    const availableTags = new Set<PhotoShotTag>();
    for (const p of car.photos || []) {
      if (p.excluded) continue;
      if (p.shotTag) availableTags.add(p.shotTag);
      for (const st of p.secondaryShotTags || []) availableTags.add(st);
      const badgeStr = `${p.exactBadgeBg || ""} ${(p.visibleFeaturesBg || []).join(" ")}`.trim();
      if (badgeStr) {
        for (const f of detectAllVisualFeaturesFromText(badgeStr, p.zone)) {
          if (f.preferredTags[0]) availableTags.add(f.preferredTags[0]);
        }
      }
    }

    let extRaw = selectSpokenHighlights(
      cleanCat.exteriorExtras,
      66,
      5,
      availableTags,
      "exterior",
    );
    if (
      availableTags.has("ext_wheel") &&
      !extRaw.some((h) => /джант|гуми/i.test(h))
    ) {
      extRaw = ["алуминиеви джанти", ...extRaw].slice(0, 5);
    }
    const intHighlightsRaw = selectSpokenHighlights(
      cleanCat.interiorExtras,
      68,
      6,
      availableTags,
      "interior",
    );

    extHighlights = rotateHighlightsWithSeed(extRaw, rng, isRandomized);
    intHighlights = rotateHighlightsWithSeed(intHighlightsRaw, rng, isRandomized);
  }

  const descHighlights = extractDescriptionHighlights(car.description);

  const colorPhrase = formatNaturalSpokenColorPhraseBg(car);
  const hookCtx: HookTemplateContext = {
    cleanBrandModel,
    colorPhrase,
    year: specs.year || 0,
    powerHp: specs.powerHp || 0,
    hasPrice: quote.hasPrice,
    monthlyValueText: quote.monthlyValueText,
    downPaymentValueText: quote.downPaymentValueText,
    priceBadgeText: quote.priceBadgeText,
  };

  // Pick eligible hook matching preset while strictly avoiding recently used hook IDs
  const presetEligible = HOOK_TEMPLATES.filter(
    (h) => h.presets.includes(preset) && (!h.eligible || h.eligible(hookCtx)),
  );
  const allEligible = HOOK_TEMPLATES.filter((h) => !h.eligible || h.eligible(hookCtx));
  const avoidSet = new Set(options?.avoidHookIds || []);
  const freshPresetPool = presetEligible.filter((h) => !avoidSet.has(h.id));
  const freshAnyPool = allEligible.filter((h) => !avoidSet.has(h.id));

  // If user cycled through all hooks of a single preset, allow fresh hooks from other styles or reset excluding only the immediately last hook
  const lastHookId = options?.avoidHookIds?.[options.avoidHookIds.length - 1];
  const candidatePool =
    freshPresetPool.length > 0
      ? freshPresetPool
      : freshAnyPool.length > 0 && preset === "dynamic_reel"
        ? freshAnyPool
        : presetEligible.filter((h) => h.id !== lastHookId).length > 0
          ? presetEligible.filter((h) => h.id !== lastHookId)
          : presetEligible.length > 0
            ? presetEligible
            : allEligible;

  let hookIdx = Math.floor(rng() * candidatePool.length);
  if (!isRandomized && candidatePool.length > 1) {
    const idTailMatch = String(car.id || "").match(/(\d{1,12})\D*$/);
    if (idTailMatch) {
      const seqNum = Number.parseInt(idTailMatch[1].slice(-9), 10);
      if (Number.isFinite(seqNum)) {
        const gcd = (a: number, b: number): number => {
          let x = Math.abs(a);
          let y = Math.abs(b);
          while (y !== 0) {
            const t = x % y;
            x = y;
            y = t;
          }
          return x;
        };
        let stride = Math.max(1, Math.floor(candidatePool.length * 0.61803398875));
        while (gcd(stride, candidatePool.length) !== 1) {
          stride = (stride % candidatePool.length) + 1;
        }
        const presetOffset = hashStringToUint32(`${preset}::${clipSigInput}`) % candidatePool.length;
        hookIdx = (seqNum * stride + presetOffset) % candidatePool.length;
      }
    }
  }
  const chosenHook = candidatePool[hookIdx] || HOOK_TEMPLATES[0];

  const extBridgeFn =
    EXTERIOR_BRIDGE_TEMPLATES[Math.floor(rng() * EXTERIOR_BRIDGE_TEMPLATES.length)];
  const extFallback =
    EXTERIOR_FALLBACK_TEMPLATES[Math.floor(rng() * EXTERIOR_FALLBACK_TEMPLATES.length)];
  const maxExtInBridge = clipGrounded ? 5 : 3;
  const extPackPhrase =
    extHighlights.length > 0
      ? extBridgeFn(extHighlights.slice(0, maxExtInBridge).join(", "))
      : extFallback;

  const extHighlightFeatureKeys = new Set(
    extHighlights
      .slice(0, maxExtInBridge)
      .map((h) => detectVisualFeatureFromText(h, "exterior").featureKey)
      .filter((k): k is string => Boolean(k)),
  );
  const clipDetailMentions = buildClipDetailMentionsBg(
    clipGrounded ? clipGrounded.summary.orderedExteriorTags : options?.clipShotTags || [],
    6,
  )
    .filter((m) => {
      const fk = detectVisualFeatureFromText(m, "exterior").featureKey;
      return !fk || !extHighlightFeatureKeys.has(fk);
    })
    .slice(0, 3);
  const clipDetailPhrase =
    clipDetailMentions.length >= (clipGrounded ? 1 : 2)
      ? ` Вижте отблизо ${clipDetailMentions.join(", ").replace(/, ([^,]*)$/, " и $1")}.`
      : "";
  const usableExtFact =
    pickedFacts.exterior && isFactCompatibleWithAnalyzedClips(pickedFacts.exterior.text, "exterior")
      ? pickedFacts.exterior
      : undefined;
  const extFactPhrase = usableExtFact ? ` ${renderFact(usableExtFact.text)}` : "";

  const seg1Text = `${chosenHook.render(hookCtx)}${extPackPhrase}${
    clipGrounded ? `${clipDetailPhrase}${extFactPhrase}` : extFactPhrase || clipDetailPhrase
  }`;

  const defaultIntFallback =
    "прецизно изработен салон и индивидуално подбрано оборудване";
  const maxIntInScene = clipGrounded ? 6 : 4;
  const intListPhrase =
    intHighlights.length > 0
      ? intHighlights.slice(0, maxIntInScene).join(", ")
      : defaultIntFallback;

  // Only include a description highlight in Segment 2 if it genuinely speaks about the interior (and matches analyzed clips)!
  const usableIntFact =
    pickedFacts.interior && isFactCompatibleWithAnalyzedClips(pickedFacts.interior.text, "interior")
      ? pickedFacts.interior
      : undefined;
  const interiorDescNote = usableIntFact
    ? renderFact(usableIntFact.text)
    : descHighlights.find(
        (line) =>
          line.length <= 105 &&
          detectZoneFromBulgarianText(line, "exterior") === "interior" &&
          isFactCompatibleWithAnalyzedClips(line, "interior"),
      );
  const extraDescNote = interiorDescNote ? ` ${interiorDescNote}` : "";

  const intOpeningFn =
    INTERIOR_OPENING_TEMPLATES[Math.floor(rng() * INTERIOR_OPENING_TEMPLATES.length)];
  const intOnlyHookFn =
    INTERIOR_ONLY_HOOK_TEMPLATES[Math.floor(rng() * INTERIOR_ONLY_HOOK_TEMPLATES.length)];
  const seg2Text = !hasExteriorScene && hasInteriorScene
    ? `${intOnlyHookFn(hookCtx)} Вътре разполагате с ${intListPhrase}.${extraDescNote}`.trim()
    : `${intOpeningFn(intListPhrase)}${extraDescNote}`.trim();

  const engineBits: string[] = [];
  if (specs.fuel) {
    const fLow = specs.fuel.trim().toLowerCase();
    const fuelPhrase = /двигател/u.test(fLow)
      ? fLow
      : /(?:plug[\s-]*in|плъг[\s-]*ин).*хибрид/u.test(fLow)
        ? "плъгин хибриден двигател"
        : /хибрид/u.test(fLow) && /дизел/u.test(fLow)
          ? "дизелов хибриден двигател"
          : /хибрид/u.test(fLow)
            ? "хибриден двигател"
            : /електр/u.test(fLow)
              ? "електрически двигател"
              : /газ/u.test(fLow) && /бензин/u.test(fLow)
                ? "двигател на газ и бензин"
                : /метан/u.test(fLow) && /бензин/u.test(fLow)
                  ? "двигател на метан и бензин"
                  : /^газ$/u.test(fLow)
                    ? "двигател на газ"
                    : /^метан$/u.test(fLow)
                      ? "двигател на метан"
                      : /дизел/u.test(fLow)
                        ? "дизелов двигател"
                        : /бензин/u.test(fLow)
                          ? "бензинов двигател"
                          : `${fLow} двигател`;
    engineBits.push(fuelPhrase);
  }
  if (specs.powerHp > 0) engineBits.push(`${specs.powerHp} конски сили`);
  {
    const gearbox = distinctiveTransmissionBg(specs.transmission);
    if (gearbox) engineBits.push(`${/[A-Z]{2,}/.test(gearbox) ? gearbox : gearbox.toLowerCase()} скоростна кутия`);
  }
  if (specs.year > 0) engineBits.push(`${specs.year} година`);
  if (specs.mileageKm > 0) engineBits.push(`реален пробег ${specs.mileageKm} километра`);

  const isElectric = /електр/u.test(specs.fuel || "");
  const specsPool = isElectric ? EV_SPECS_INTRO_TEMPLATES : SPECS_INTRO_TEMPLATES;
  const specsIntroFn = specsPool[Math.floor(rng() * specsPool.length)];
  const specsSentence =
    engineBits.length > 0
      ? specsIntroFn(engineBits.join(", "))
      : `Автомобилът предлага уверена динамика и безупречна техническа кондиция.`;

  const priceVariants = quote.spokenOfferVariants?.length ? quote.spokenOfferVariants : [quote.spokenOfferSentence];
  const priceSentence = priceVariants[Math.floor(rng() * priceVariants.length)];
  const ctaSentence = CTA_TEMPLATES[Math.floor(rng() * CTA_TEMPLATES.length)];

  const closingFactsPhrase = pickedFacts.closing
    .filter((f) => isFactCompatibleWithAnalyzedClips(f.text))
    .slice(0, preset === "leasing_offer" ? 1 : 2)
    .map((f) => renderFact(f.text))
    .join(" ");

  const seg3Text = `${specsSentence}${
    closingFactsPhrase
      ? ` ${sanitizeSpokenBulgarianScriptCopy(closingFactsPhrase, resolveExactSpokenCarColorBg(car))}`
      : ""
  } ${priceSentence} ${ctaSentence}`;

  const exactColorForSanitize = resolveExactSpokenCarColorBg(car);
  const rawSegments: ScriptSegment[] = [];

  if (hasExteriorScene) {
    rawSegments.push({
      id: "seg_ext_hook",
      order: rawSegments.length,
      label: `Външна визия и Hook (${chosenHook.labelBg})`,
      zone: "exterior",
      zoneAutoDetected: true,
      text: sanitizeSpokenBulgarianScriptCopy(seg1Text, exactColorForSanitize),
      assignedPhotoIds: [],
    });
  }

  if (hasInteriorScene) {
    rawSegments.push({
      id: "seg_int_cabin",
      order: rawSegments.length,
      label: hasExteriorScene
        ? "Интериор, салон и вътрешни екстри"
        : `Интериор и Hook (${chosenHook.labelBg})`,
      zone: "interior",
      zoneAutoDetected: true,
      text: sanitizeSpokenBulgarianScriptCopy(seg2Text, exactColorForSanitize),
      assignedPhotoIds: [],
    });
  }

  rawSegments.push({
    id: "seg_ext_specs_cta",
    order: rawSegments.length,
    label: "Двигател, лизинг (20% + мес. вноска) и ИС АУТО Варна",
    zone: hasExteriorScene ? "exterior" : "interior",
    zoneAutoDetected: true,
    text: seg3Text,
    assignedPhotoIds: [],
  });

  return {
    segments: assignSynchronizedPhotosToSegments(car, rawSegments),
    hookMeta: {
      hookId: chosenHook.id,
      hookLabelBg: chosenHook.labelBg,
      preset,
      seed,
    },
  };
}

/**
 * Instant Bulgarian automotive script builder usable both client-side (0ms) and server-side.
 * - Automatically selects a distinct hook per car, or a brand-new unseen hook when `options.randomize` is true.
 * - Strictly isolates Exterior vs Interior features per segment.
 * - Prioritizes spoken features that actually have matching CLIP photos (e.g. "алуминиеви джанти").
 * - Announces exact IS AUTO Calculator 20% down payment (with proper VAT handling) & 60m monthly installment.
 */
export function buildDeterministicBulgarianScript(
  car: Pick<
    CarListing,
    | "title"
    | "priceText"
    | "priceEur"
    | "vatNote"
    | "specs"
    | "exteriorExtras"
    | "interiorExtras"
    | "description"
    | "photos"
  > & { id?: string; extras?: string[] },
  preset: ScriptStylePreset = "luxury_review",
  options?: ScriptVariationOptions,
): ScriptSegment[] {
  return buildBulgarianScriptWithMeta(car, preset, options).segments;
}

/**
 * Post-processes AI-generated Bulgarian script copy so zero unnatural Russianisms ("металическа боя"),
 * generic paint filler ("металик боя"), awkward prepositions ("с задвижване" -> "със задвижване"),
 * or stage directions ever reach TTS or subtitles.
 */
export function sanitizeSpokenBulgarianScriptCopy(rawText: string, exactColorBg = ""): string {
  const colorReplacement = exactColorBg ? `цвят ${exactColorBg}` : "отлично запазен цвят";
  return String(rawText || "")
    .replace(/(^|[^\p{L}\p{N}])БМВ(?=$|[^\p{L}\p{N}])/gu, "$1BMW")
    .replace(/&amp;/gi, "&")
    .replace(/&quot;|&#34;|&apos;|&#39;/gi, "")
    .replace(/\[(?:tts|глас|тон|пауза|сцена[^\]]*)\]/giu, " ")
    .replace(
      /(^|[^\p{L}\p{N}])метал(?:ическ[аои]|ик|н[аои])\s+боя(?=$|[^\p{L}\p{N}])/giu,
      `$1${colorReplacement}`,
    )
    .replace(
      /(^|[^\p{L}\p{N}])плътно\s+боядисан\p{L}*\s+боядисване(?=$|[^\p{L}\p{N}])/giu,
      `$1${colorReplacement}`,
    )
    .replace(/(^|[^\p{L}\p{N}])двигатель(?=$|[^\p{L}\p{N}])/giu, "$1двигател")
    .replace(/(^|[^\p{L}\p{N}])подогрев(?=$|[^\p{L}\p{N}])/giu, "$1подгрев")
    .replace(/(^|[^\p{L}\p{N}])сидени(?:я|й)(?=$|[^\p{L}\p{N}])/giu, "$1седалки")
    .replace(/(^|[^\p{L}\p{N}])коробка\s+передач(?=$|[^\p{L}\p{N}])/giu, "$1скоростна кутия")
    .replace(/(^|[^\p{L}\p{N}])комплектаци(?:я|и|ю)(?=$|[^\p{L}\p{N}])/giu, "$1оборудване")
    .replace(/(^|[^\p{L}\p{N}])мет\.(?=\s|$|[,.!?])/giu, "$1металик")
    .replace(/(^|\s)с(\s+[сзСЗS]\p{L})/gu, "$1със$2")
    .replace(/(^|\s)в(\s+[вфВФVW]\p{L})/gu, "$1във$2")
    .replace(/\s+([,.!?])/g, "$1")
    .replace(/,\s*,+/g, ",")
    .replace(/\s{2,}/g, " ")
    .trim();
}

export function buildGeminiBulgarianScriptPrompt(
  car: Pick<
    CarListing,
    | "title"
    | "priceText"
    | "priceEur"
    | "vatNote"
    | "specs"
    | "exteriorExtras"
    | "interiorExtras"
    | "description"
  > &
    Partial<Pick<CarListing, "extras" | "photos">>,
  preset: ScriptStylePreset,
  angleBg: string,
  previousHookText?: string,
  extraRecognizedInteriorFeaturesBg?: ReadonlyArray<string>,
  recognizedClipShotsBg?: ReadonlyArray<string>,
  analyzedClips?: ReadonlyArray<AnalyzedClipForScript>,
  articleFactsBg?: ReadonlyArray<string>,
): string {
  const quote = calculateCarLeasingQuote(car);
  const listingFacts = extractListingFacts(car.description, 8);
  const cleanDescription = cleanDescriptionForPrompt(car.description, 2600);
  const hasAnalyzedClips = Boolean(analyzedClips && analyzedClips.length > 0);
  const clipManifest = hasAnalyzedClips ? formatAnalyzedClipsManifestForPromptBg(analyzedClips!) : "";
  const clipShotsLine =
    recognizedClipShotsBg && recognizedClipShotsBg.length > 0
      ? recognizedClipShotsBg.join(" → ")
      : hasAnalyzedClips
        ? analyzedClips!.map((c) => c.shotLabelBg).join(" → ")
        : "";
  const uniqueNonce = Math.random().toString(36).slice(2, 8).toUpperCase();
  const cleanCat = categorizeExtrasFromListing(car, {
    allowStructuredWhenClipsShowThem: hasAnalyzedClips,
  });
  const exactColor = resolveExactSpokenCarColorBg(car);

  const clipGrounded = hasAnalyzedClips
    ? resolveClipGroundedFeaturesForScript(
        analyzedClips!,
        cleanCat.exteriorExtras,
        cleanCat.interiorExtras,
        extraRecognizedInteriorFeaturesBg,
      )
    : null;

  const hasExteriorScene = clipGrounded ? clipGrounded.summary.hasExterior : true;
  const hasInteriorScene = clipGrounded ? clipGrounded.summary.hasInterior : true;
  const hasEngineSound = clipGrounded ? clipGrounded.summary.hasEngineSound : false;

  const promptListingFacts = clipGrounded
    ? listingFacts.filter((f) => {
        if (f.kind === "interior" && !hasInteriorScene) return false;
        if (f.kind === "exterior" && !hasExteriorScene) return false;
        for (const z of ["exterior", "interior"] as const) {
          const feat = detectVisualFeatureFromText(f.text, z);
          if (!feat.featureKey) continue;
          if (z === "interior" && !hasInteriorScene) return false;
          if (z === "exterior" && !hasExteriorScene) return false;
          const primaryTag = feat.preferredTags[0];
          if (!primaryTag) continue;
          let matched = false;
          for (const t of clipGrounded.summary.allTags) {
            if (isTagCompatibleForFeature(primaryTag, t)) {
              matched = true;
              break;
            }
          }
          if (!matched) return false;
        }
        return true;
      })
    : listingFacts;

  const availablePhotoTags = new Set<PhotoShotTag>();
  if (!clipGrounded && Array.isArray(car.photos)) {
    for (const p of car.photos) {
      if (p.excluded) continue;
      if (p.shotTag) availablePhotoTags.add(p.shotTag);
      for (const st of p.secondaryShotTags || []) availablePhotoTags.add(st);
      const badgeStr = `${p.exactBadgeBg || ""} ${(p.visibleFeaturesBg || []).join(" ")}`.trim();
      if (badgeStr) {
        for (const f of detectAllVisualFeaturesFromText(badgeStr, p.zone)) {
          if (f.preferredTags[0]) availablePhotoTags.add(f.preferredTags[0]);
        }
      }
    }
  }
  const photoTagArg = availablePhotoTags.size > 0 ? availablePhotoTags : undefined;

  const cleanExtFeatures = clipGrounded
    ? clipGrounded.exteriorHighlights
    : selectSpokenHighlights(cleanCat.exteriorExtras, 68, 6, photoTagArg, "exterior");
  const cleanIntFeatures = clipGrounded
    ? clipGrounded.interiorHighlights
    : Array.from(
        new Set([
          ...(extraRecognizedInteriorFeaturesBg || []).map((x) => cleanShortExtra(x)).filter(Boolean),
          ...selectSpokenHighlights(cleanCat.interiorExtras, 72, 7, photoTagArg, "interior"),
        ]),
      );

  const cleanBrandModel = resolveSpokenBrandModelBg(car);

  const avoidClause = previousHookText?.trim()
    ? `\nЗАБРАНА ЗА ПОВТОРЕНИЕ: Предишният вариант започваше с „${previousHookText.trim().slice(0, 140)}“. Напиши ИЗЦЯЛО НОВ, свеж и различен начален Hook с различно първо изречение!`
    : "";

  const targetLengthBg = clipGrounded
    ? clipGrounded.summary.totalVisualDurationSec <= 12
      ? "общо 45-65 думи, около 18-24 секунди"
      : clipGrounded.summary.totalVisualDurationSec <= 22
        ? "общо 60-85 думи, около 24-32 секунди"
        : "общо 75-105 думи, около 28-40 секунди"
    : "общо 65-95 думи, около 24-32 секунди";

  const extFeaturesPromptLine = clipGrounded
    ? hasExteriorScene
      ? `Външни екстри ОТ ОПИСАНИЕТО на обявата, КОИТО РЕАЛНО СЕ ВИЖДАТ В АНАЛИЗИРАНИТЕ КЛИПОВЕ (екстериор): ${cleanExtFeatures.join(", ") || "външната визия и силуетът на автомобила"}`
      : `Външни екстри (екстериор): НЯМА качени външни клипове — НЕ описвай екстериора, джантите или фаровете!`
    : `УНИКАЛНИ външни екстри ОТ ОПИСАНИЕТО (екстериор — подредени от най-специалните): ${cleanExtFeatures.join(", ") || "в описанието няма изброени отличителни външни екстри — НЕ измисляй такива и НЕ споменавай огледала, стъкла или стандартни елементи"}`;

  const intFeaturesPromptLine = clipGrounded
    ? hasInteriorScene
      ? `Вътрешни екстри ОТ ОПИСАНИЕТО на обявата, КОИТО РЕАЛНО СЕ ВИЖДАТ В АНАЛИЗИРАНИТЕ КЛИПОВЕ (интериор): ${cleanIntFeatures.join(", ") || "комфортният салон и таблото"}`
      : `Вътрешни екстри (интериор): НЯМА качени интериорни клипове — НЕ пиши сцена за интериора и НЕ казвай „Влизаме вътре в салона“!`
    : `УНИКАЛНИ вътрешни екстри ОТ ОПИСАНИЕТО (интериор — подредени от най-специалните): ${cleanIntFeatures.join(", ") || "в описанието няма изброени отличителни вътрешни екстри — НЕ измисляй такива"}`;

  const analyzedClipsSection = hasAnalyzedClips
    ? `АНАЛИЗИРАНИ КЛИПОВЕ В ТОЧЕН РЕД НА ПОКАЗВАНЕ (${analyzedClips!.length} клипа, ~${clipGrounded!.summary.totalVisualDurationSec} сек. видео — ГЕНЕРИРАЙ СЦЕНАРИЯ СТРОГО ПО ТЯХ):
${clipManifest}
Последователност на кадрите: ${clipShotsLine}`
    : `Налични снимки от обявата (за всеки споменат детайл монтажът автоматично превключва 1:1 към точната му снимка — отделяй всеки детайл чисто със запетая или „и“): ${clipShotsLine || "не са разпознати — следвай външна визия → интериор → задвижване и оферта"}`;

  const jsonSchemaBlock =
    hasExteriorScene && hasInteriorScene
      ? `Върни САМО валиден JSON масив от 3 обекта със следната структура:
[
  { "label": "Външна визия и Hook", "zone": "exterior", "text": "..." },
  { "label": "Интериор и екстри вътре", "zone": "interior", "text": "..." },
  { "label": "Двигател, лизинг и ИС АУТО Варна", "zone": "exterior", "text": "..." }
]`
      : hasExteriorScene
        ? `Върни САМО валиден JSON масив от 2 обекта (САМО екстериор + финал, защото няма качени интериорни клипове):
[
  { "label": "Външна визия и Hook", "zone": "exterior", "text": "..." },
  { "label": "Двигател, лизинг и ИС АУТО Варна", "zone": "exterior", "text": "..." }
]`
        : `Върни САМО валиден JSON масив от 2 обекта (САМО интериор + финал, защото всички качени клипове са вътре в салона):
[
  { "label": "Интериор и Hook", "zone": "interior", "text": "..." },
  { "label": "Двигател, лизинг и ИС АУТО Варна", "zone": "interior", "text": "..." }
]`;

  const clipDirectorRulesBlock = hasAnalyzedClips
    ? `
ПРАВИЛА ЗА ПРОФЕСИОНАЛЕН СИНХРОН С АНАЛИЗИРАНИТЕ КЛИПОВЕ (ЗАДЪЛЖИТЕЛНО!):
- Сценарият ТРЯБВА да бъде написан специално по списъка „АНАЛИЗИРАНИ КЛИПОВЕ“ по-горе и да следва техния ТОЧЕН ред (1 → 2 → 3 → ...).
- За ВСЕКИ отделен визуален детайл в анализираните клипове (напр. керамични спирачки, джанти, фарове, стопове, решетка, ауспуси, панорамен покрив, волан/табло, Head-Up дисплей, 360° камери, амбиентно осветление, аудио система, седалки, багажник) отдели ясна, естествена фраза или изречение, за да може монтажът да реже 1:1 точно на този клип, докато дикторът го казва.
- Свързвай наблюденията от клиповете („Вижда се: ...“) с реалните данни от обявата (напр. ако клипът показва джанти, а обявата казва „20-цолови AMG алуминиеви джанти“ — назови ги точно; ако клипът показва Burmester колонка — подчертай „премиум озвучаване Burmester“).
- КАТЕГОРИЧНА ЗАБРАНА да описваш визуални части или екстри (джанти, фарове, спирачки, панорама, ауспуси, HUD, 360° камери, амбиентно осветление, озвучаване, багажник и др.), които НЕ присъстват в списъка „АНАЛИЗИРАНИ КЛИПОВЕ“!${
        hasEngineSound
          ? "\n- РЕАЛЕН ЗВУК НА ДВИГАТЕЛЯ: Видеото започва със записания звук от двигателя/ауспуха точно преди диктора — нека първото ти изречение влезе естествено и уверено веднага след рева на мотора!"
          : ""
      }`
    : `
ПРАВИЛА ЗА СИНХРОН СЪС СНИМКИТЕ ОТ ОБЯВАТА:
- Приоритизирай УНИКАЛНИТЕ луксозни детайли и екстри от описанието (особено тези, за които има реална снимка в списъка „Налични снимки от обявата“) и отделяй всеки конкретен детайл ясно със запетая или „и“, за да се покаже точната му снимка точно докато дикторът го произнася.`;

  const priceVariants = quote.spokenOfferVariants?.length ? quote.spokenOfferVariants : [quote.spokenOfferSentence];
  const priceExample = pickRandom(priceVariants);
  const priceStyle = pickRandom(PRICE_STYLES_BG);
  const scene2Opener = pickRandom(SCENE2_OPENERS_BG);
  const ctaStyle = pickRandom(CTA_STYLES_BG);
  const narrativeStructure = pickRandom(NARRATIVE_STRUCTURES_BG);
  const recentClause =
    recentScriptOpeners.hook.length || recentScriptOpeners.closing.length
      ? `\nЗАБРАНА ЗА ПОВТОРЕНИЕ НА ФРАЗИ ОТ ПОСЛЕДНИТЕ ВИДЕА (измисли съвсем различни думи и конструкции):${
          recentScriptOpeners.hook.length ? `\n- Начала: ${recentScriptOpeners.hook.map((x) => `„${x}…“`).join("; ")}` : ""
        }${
          recentScriptOpeners.scene2.length ? `\n- Начала на сцена 2: ${recentScriptOpeners.scene2.map((x) => `„${x}…“`).join("; ")}` : ""
        }${
          recentScriptOpeners.closing.length ? `\n- Финали: ${recentScriptOpeners.closing.map((x) => `„${x}…“`).join("; ")}` : ""
        }`
      : "";
  const varietyBlock = `РАЗНООБРАЗИЕ (всяко видео трябва да звучи различно от предишните):
- СТРУКТУРА НА РАЗКАЗА ЗА ТОЗИ ВАРИАНТ: ${narrativeStructure}
- ФИНАЛ: ${ctaStyle}; адресът ИС АУТО Варна, Бизнес Парк, сграда Б 6 е задължителен, но формулировката е твоя.
- ЗАБРАНЕНИ ИЗТЪРКАНИ ФРАЗИ: „Забравете скучните обяви“, „Търсиш“, „Ела“, „Ново горещо попълнение“, „Оценете от едно до десет“, „Спрете да скролвате“, „Влизаме вътре в салона“, „Влизаме вътре в интериора“, „Заповядайте в Автокъща ИС АУТО Варна“, „Само погледнете“, „не се задържа дълго“, „класата се усеща веднага“.${recentClause}

`;

  const isElectricCar = /електр/u.test(car.specs.fuel || "");
  const powertrainHint = isElectricCar
    ? "електрическото задвижване и мощността (НИКОГА не казвай „под капака“ за електромобил!)"
    : "двигателя, конските сили и характера на задвижването (БЕЗ да споменаваш обикновена автоматична скоростна кутия)";

  const sceneRulesBlock =
    hasExteriorScene && hasInteriorScene
      ? `3) Сцена 1 (zone: "exterior"): изискан, но силен хук (без евтин кликбейт) + точния модел (${cleanBrandModel}), точния цвят и само най-уникалните външни детайли от описанието/кадрите.
4) Сцена 2 (zone: "interior"): ${scene2Opener}. НЕ започвай с „Влизаме вътре в салона“ или „В интериора“. Представи ясно само най-отличителните вътрешни луксозни екстри от описанието (напр. аудио система, масаж, Chauffeur, Energizing, HUD, Hyperscreen, Nappa, Dinamica) — БЕЗ очевидни и банални елементи.
5) Сцена 3 (zone: "exterior"): спомени ${powertrainHint}, вплети проверен факт от статиите за модела и/или факт от обявата, точната цена и лизинг (20% първоначална вноска ${quote.downPaymentValueText} и месечна вноска ${quote.monthlyValueText}, преразказани в стил „${priceStyle}“), и завърши в стил „${ctaStyle}“ с ИС АУТО Варна, Бизнес Парк, сграда Б 6.`
      : hasExteriorScene
        ? `3) Сцена 1 (zone: "exterior"): изискан, но силен хук (без евтин кликбейт) + точния модел (${cleanBrandModel}), точния цвят и всички ключови уникални външни детайли от описанието/клиповете (БЕЗ да споменаваш интериора, тъй като няма интериорни клипове).
4) Сцена 2 (zone: "exterior"): спомени ${powertrainHint}, проверен факт от статиите и/или обявата, точната цена и лизинг (20% първоначална вноска ${quote.downPaymentValueText} и месечна вноска ${quote.monthlyValueText}), и завърши в стил „${ctaStyle}“ с ИС АУТО Варна, Бизнес Парк, сграда Б 6.`
        : `3) Сцена 1 (zone: "interior"): изискан, но силен хук (без евтин кликбейт) директно от салона + точния модел (${cleanBrandModel}), точния цвят и най-уникалните интериорни детайли от описанието/клиповете (БЕЗ да описваш външния екстериор).
4) Сцена 2 (zone: "interior"): спомени ${powertrainHint}, проверен факт от статиите и/или обявата, точната цена и лизинг (20% първоначална вноска ${quote.downPaymentValueText} и месечна вноска ${quote.monthlyValueText}), и завърши в стил „${ctaStyle}“ с ИС АУТО Варна, Бизнес Парк, сграда Б 6.`;

  const articleFacts = (articleFactsBg || []).map((f) => String(f).trim()).filter(Boolean).slice(0, 6);
  const ENGINE_FACT_RX = /двигател|мотор|агрегат|трансмисия|скоростн|кутия|задвижван|турбо|\bк\.?с\b|конски|въртящ|4matic|quattro|xdrive/i;
  const engineFacts = articleFacts.filter((f) => ENGINE_FACT_RX.test(f));
  const characterFacts = articleFacts.filter((f) => !ENGINE_FACT_RX.test(f));
  const factForEarlyScene = characterFacts[0] || articleFacts[0];
  const factForEngineScene = engineFacts[0] || articleFacts.find((f) => f !== factForEarlyScene);
  const articleBlock = articleFacts.length
    ? `СТАТИИ И РЕВЮТА ЗА МОДЕЛА (проверени факти от интернет — те придават авторитет на сценария):
${articleFacts.map((f, idx) => `${idx + 1}. ${f}`).join("\n")}
ЗАДЪЛЖИТЕЛНО ПЪЛНЕНЕ: сценарият ТРЯБВА да съдържа най-малко ${factForEngineScene && factForEngineScene !== factForEarlyScene ? "двата" : "този"} факта, преразказани със собствени думи и естествено вплетени:
- В средната сцена (или в първата, ако сцените са две) — по смисъл: „${factForEarlyScene}“
${factForEngineScene && factForEngineScene !== factForEarlyScene ? `- В сцената с двигателя и цената — по смисъл: „${factForEngineScene}“\n` : ""}Фактите от описанието на обявата остават главни. Фактите от статиите са за МОДЕЛА и поколението (не за състоянието, пробега или екстрите на ТАЗИ кола), не противоречат на обявата и не се изреждат като списък. Можеш да започнеш с „Според автомобилните ревюта…“ или „Този модел е познат с…“.

`
    : "";

  return `Ти си водещ копирайтър и разказвач за луксозни автомобили в Автокъща ИС АУТО Варна — премиум дилър, чиято публика са взискателни клиенти. Пишеш като автомобилен журналист от престижно списание: изискано, уверено, компетентно, с усет за детайла.
Напиши ПРОФЕСИОНАЛЕН люксов рекламен сценарий за кратко видео — стегнат, елегантен и убедителен, на чист книжовен говорим български език (${targetLengthBg}) САМО по реалните данни на автомобила и анализираните видео клипове:
Автомобил: ${cleanBrandModel} (пълно заглавие: ${car.title})
Точен цвят: ${exactColor || car.specs.color || "не е посочен"}
Цена: ${quote.priceBadgeText} (${quote.vatStatusLabel})
Цена и лизинг (IS AUTO калкулатор, 60 мес.) — ЗАДЪЛЖИТЕЛНО запази ТОЧНО тези числа и ДДС статуса, но НЕ копирай изречението дословно, а го преразкажи със свои думи (${priceStyle}). Примерна формулировка: ${priceExample}
Година: ${car.specs.year || ""}, Гориво: ${car.specs.fuel}, Мощност: ${car.specs.powerHp || ""} конски сили, Скоростна кутия: ${distinctiveTransmissionBg(car.specs.transmission) || "стандартна (НЕ я споменавай)"}, Пробег: ${car.specs.mileageKm || ""} километра
${extFeaturesPromptLine}
${intFeaturesPromptLine}
Пълно описание от обявата (ИЗТОЧНИК НА УНИКАЛНИ ФАКТИ):
"""
${cleanDescription || "(няма описание)"}
"""
Готови факти от описанието, които можеш да използваш (парафразирай ги естествено): ${promptListingFacts.map((f) => `„${f.text}“`).join("; ") || "няма"}
${analyzedClipsSection}
Код за уникалност на този вариант: ${uniqueNonce}
Стил: ${preset}
ЗАДЪЛЖИТЕЛЕН УНИКАЛЕН HOOK ЪГЪЛ ЗА ТОЗИ ВАРИАНТ: ${angleBg}${avoidClause}

${jsonSchemaBlock}${clipDirectorRulesBlock}
ПРАВИЛА ЗА УНИКАЛНОСТ:
0а) Текстът ТРЯБВА да е уникален за ТОЗИ автомобил и ТОВА видео: включи поне 2 конкретни факта от описанието на обявата (напр. сервизна история, собственик, състояние, направени ремонти/подмени, специфично оборудване) и споменавай детайли само от списъка с кадри. Не копирай описанието дословно — преразкажи го като водещ.
0в) Използвай 3-4 различни факта от описанието (ако има толкова), разпределени по сцените, и ги преразкажи точно: НЕ прехвърляй факт върху друг елемент (напр. „нови гуми“ не е свойство на джантите, „нов ангренаж“ не е екстра на салона).
0г) Имената на марките и моделите пиши така, както са в заглавието (BMW, Mercedes-Benz, Audi) — НЕ ги транскрибирай на кирилица („БМВ“, „Мерцедес“ са забранени).
0б) НЕ измисляй факти, които не са в данните или описанието. Не използвай шаблонни фрази, общи за всички коли; всяко изречение трябва да носи информация за конкретния автомобил.
${articleBlock}УНИКАЛНОСТ НА АВТОМОБИЛА (НАЙ-ВАЖНОТО ПРАВИЛО):
- ВСЯКА информация (екстри, оборудване, история, състояние, сервиз, собственик, ремонти) се взима САМО от „Пълно описание от обявата“ по-горе. Не използвай нищо друго и не добавяй „типични“ екстри за модела или марката.
- Изборът на екстри: първо назови УНИКАЛНИТЕ и редките за ТАЗИ кола (напр. Burmester, Head-Up, панорама, керамични спирачки, 4Matic, пакети, специфични джанти), чак след това обичайните. Не губи време за стандартни неща като климатик, ABS, ESP, ел. стъкла, централно заключване.
- Ако нещо не е написано в описанието — не го споменавай, дори да е стандартно за модела (единственото изключение са проверените факти от блока „СТАТИИ ЗА МОДЕЛА“, ако има такъв).

ТОН И ПРОФЕСИОНАЛИЗЪМ (ЛУКСОВ ПРЕМИУМ СЕГМЕНТ):
- Обръщай се на „Вие“ (никога „ти“, „ела“, „взимаш“, „забравете скучните обяви“). Без жаргон, без викане, без повече от един удивителен знак във всичкия текст.
- НЕ споменавай очевидни и стандартни неща, които всеки купувач на такъв автомобил знае: че е с автоматична скоростна кутия, че има климатик, ABS, ESP, ел. стъкла, централно заключване. Скоростната кутия се споменава САМО ако е отличителна и е посочена по име или тип (напр. DSG, ZF 8HP, PDK, 9G-Tronic, 7-степенна двуспойкова).
- Говори за характера, инженерството, усещането и качеството. Конските сили, обемът и типът двигател са добре дошли, но поднесени като впечатление, не като таблица.
- Цитирай само това, което е вярно за ТАЗИ кола. Никакви суперлативи без факт зад тях.
- Пиши от името на автокъщата в трето лице или безлично — НИКОГА от първо лице единствено число („усещам“, „виждам“, „пред мен“, „аз“).
- Забранени думи и обрати: „невероятен“, „перфектен“, „кристален“, „шедьовър“, „еталон“ (освен ако е цитат от статията), „ударен старт“, „приковават“, „доминира“, „данък добавена стойност“ (казвай „ДДС“).
- Използвай професионален автомобилен речник: агрегат, шаси, окачване, трансмисия, шумоизолация, ергономия, материали, дизайнерски език.

${varietyBlock}МАКС ПРО КОПИРАЙТИНГ (ЗАДЪЛЖИТЕЛНО КАЧЕСТВО НА ТЕКСТА):
А) ХУК В ПЪРВИТЕ 2 СЕКУНДИ: първото изречение е кратко (до ~12 думи), спира скрола с любопитство, емоция или конкретна изгода — без „Здравейте“, „Представяме ви“ и подобни встъпления.
Б) РИТЪМ: смесвай къси и средни изречения; никога три дълги изречения подред. Говори като уверен жив водещ, не като каталог — звучи човешки, не четено от списък.
В) ИЗГОДА ВМЕСТО СПЕЦИФИКАЦИЯ: превеждай всяка екстра на усещане или полза за шофьора (напр. не само „подгрев на седалките“, а как е в студена сутрин), но само когато екстрата реално е в данните.
Г) КОНКРЕТИКА: точен модел, цвят, мощност, цена и вноска — без думи като „невероятен“, „уникален“, „перфектен“, „страхотен“ без факт зад тях. Максимум един силен епитет на сцена.
Д) НАРАСТВАЩО НАПРЕЖЕНИЕ: подреди сцените така, че интересът расте — хук → най-силните детайли → цена/лизинг като „най-добрата новина“ → ясен призив за действие.
Е) ФИНАЛ С ЕДИН ЯСЕН ПРИЗИВ: приключи с ИС АУТО Варна, Бизнес Парк, сграда Б 6 и покана за оглед и тест драйв — без повторение на вече казани факти и без две различни покани.
Ж) БЕЗ ПОВТОРЕНИЯ: не повтаряй една и съща дума или конструкция в съседни изречения; не споменавай един и същ факт два пъти.
З) ЧИСТО ЗА ОЗВУЧАВАНЕ: без емотикони, хаштагове, скоби, наклонени черти, тирета като списъци и съкращения; числата пиши така, че да се четат естествено на глас.

СТРОГИ ПРАВИЛА ЗА ЕЗИКА И ОЗВУЧАВАНЕТО (TTS):
1) ЧИСТ БЪЛГАРСКИ БЕЗ РУСИЗМИ: Пиши САМО на автентичен съвременен български език! КАТЕГОРИЧНА ЗАБРАНА за руски думи и русизми („металическа боя“, „металик боя“, „плътно боядисване“, „подогрев“, „сидения“, „комплектация“, „коробка передач“, „диски“, мек знак „ь“), сурови кодове или съкращения като „мет.“, „HuD“, „Dist.“, „Пано.“, „Обдух.“. Казвай директно ТОЧНИЯ ЦВЯТ естествено (напр. „в ${exactColor || "черен металик"}“).
2) ОБЯСНЯВАЙ ЯСНО КОЕ КОЕ Е: Не изреждай сухи съкращения едно до друго — назовавай ясно всяка екстра на естествен български (напр. „премиум озвучаване Burmester“, „дистроник адаптивен автопилот“, „Head-Up дисплей на предното стъкло“, „360-градусови камери“, „обдухване и подгрев на седалките“, „задвижване 4Matic на четирите колела“, „оригинален M пакет“).
${sceneRulesBlock}`;
}


/** Different storytelling angles so consecutive videos do not share one skeleton. */
const NARRATIVE_STRUCTURES_BG: string[] = [
  "РАЗКАЗ ПРЕЗ УСЕЩАНЕТО ЗАД ВОЛАНА: въведете зрителя („Вие“) сякаш току-що сяда зад волана — сцените следват усещанията, не списъка с екстри.",
  "НАЧАЛО С НАЙ-СИЛНИЯ ФАКТ: отвори с най-необичайния факт или екстра от описанието на ТАЗИ кола и построй останалото около него.",
  "РЕТОРИЧЕН ВЪПРОС: започни с изискан въпрос към зрителя, на който сценарият отговаря сцена по сцена.",
  "СРАВНЕНИЕ С ОЧАКВАНЕТО: „обикновено за тази цена получавате… а тук…“ — но само с факти от описанието, без неверни твърдения за други коли.",
  "ТЕМПО НА РЕВЮ: стегнати, уверени изречения като в автомобилно списание; без излишни думи.",
  "СПОКОЕН ПРЕМИУМ ТОН: бавен, уверен, елегантен ритъм, като в автомобилно ревю; малко възклицания.",
  "ИСТОРИЯ НА КОЛАТА: започни със собственика, сервиза или състоянието от описанието и стигни до екстрите като награда.",
  "ПРЕДИ И ЗА КОГО Е: опиши за какъв шофьор е подходяща колата (семейство, дълги пътища, град) само според реалните данни и екстри.",
];

const SCENE2_OPENERS_BG: string[] = [
  "преход през действие, напр. „Сядате зад волана…“",
  "преход през усещане, напр. „Вътре Ви посреща…“",
  "преход през детайл, като започнеш директно с най-интересната вътрешна екстра",
  "преход през въпрос към зрителя",
  "преход през контраст между външния вид и салона",
  "без преход — директно в първата вътрешна екстра",
];

const CTA_STYLES_BG: string[] = [
  "покана за тест драйв с конкретна причина да дойде днес",
  "кратка и уверена покана без възклицателен знак повече от един път",
  "покана във формата „Елате и го вижте на живо“ със собствени думи",
  "финал с намигване към зрителя и адреса",
  "финал, който връща към най-силния факт от началото и после казва къде да дойде",
  "кратко обобщение на ползата и адреса",
];

const PRICE_STYLES_BG: string[] = [
  "цената и лизингът в едно плавно изречение",
  "първо месечната вноска като новина, после общата цена",
  "първо цената, после лизингът като улеснение",
  "две къси изречения — едно за цената, едно за лизинга",
];

const recentScriptOpeners: { hook: string[]; scene2: string[]; closing: string[] } = {
  hook: [],
  scene2: [],
  closing: [],
};

function rememberRecent(list: string[], value: string, max = 5): void {
  const v = value.trim();
  if (!v) return;
  list.push(v);
  if (list.length > max) list.splice(0, list.length - max);
}

function firstWords(text: string, n: number): string {
  return String(text || "").trim().split(/\s+/).slice(0, n).join(" ");
}

function pickRandom<T>(arr: ReadonlyArray<T>): T {
  return arr[Math.floor(Math.random() * arr.length)];
}

let sharedAngleCursor = Math.floor(Math.random() * CREATIVE_HOOK_ANGLES_BG.length);

/**
 * Universal Browser & Server AI Bulgarian Automotive Copywriter supporting explicit user model selection
 * (`auto_pro` -> Gemini 2.5 Pro / newest Pro first, `gemini-2.5-pro`, `gemini-2.5-flash`, `template_bg`).
 * Correctly skips Gemini Pro internal `thought` blocks and sanitizes output against paint calques.
 */
export async function generateBulgarianScriptWithGeminiChoice(params: {
  car: Pick<
    CarListing,
    | "title"
    | "priceText"
    | "priceEur"
    | "vatNote"
    | "specs"
    | "exteriorExtras"
    | "interiorExtras"
    | "description"
  > &
    Partial<Pick<CarListing, "extras" | "photos">>;
  apiKey: string;
  modelChoice?: GeminiTextModelChoice | null;
  preset?: ScriptStylePreset;
  previousHookText?: string;
  recognizedInteriorFeaturesBg?: ReadonlyArray<string>;
  /** Ordered Bulgarian shot labels of what the uploaded clips show (defaults to the car's photo tags). */
  recognizedClipShotsBg?: ReadonlyArray<string>;
  /** Rich per-clip visual & audio analysis manifest from uploaded clips (preferred when available). */
  analyzedClips?: ReadonlyArray<AnalyzedClipForScript>;
  /** Search the web for articles/reviews about the model and use verified facts. On by default; pass false to disable. */
  researchArticles?: boolean;
  /** Pre-fetched article facts (skips the web search when provided). */
  articleFactsBg?: ReadonlyArray<string>;
  throwOnError?: boolean;
}): Promise<{
  segments: ScriptSegment[];
  hookMeta: ScriptHookMeta & { modelUsed?: string };
  modelUsed: string;
} | null> {
  const pref = String(params.modelChoice || "auto_pro").trim();
  if (pref === "template_bg") {
    return null;
  }

  const cleanKey = String(params.apiKey || "").trim();
  if (!cleanKey || cleanKey.length < 12 || cleanKey.includes("••••")) {
    if (params.throwOnError) {
      throw new Error(
        "Поставете Вашия Google AI Studio (GEMINI_API_KEY) ключ, за да генерирате текста с избрания Gemini модел.",
      );
    }
    return null;
  }

  const preset = params.preset || "luxury_review";
  const angleIdx = sharedAngleCursor % CREATIVE_HOOK_ANGLES_BG.length;
  sharedAngleCursor++;
  const angleBg = CREATIVE_HOOK_ANGLES_BG[angleIdx];
  const exactColor = resolveExactSpokenCarColorBg(params.car);
  const clipShotLabelsForPrompt =
    params.recognizedClipShotsBg && params.recognizedClipShotsBg.length > 0
      ? params.recognizedClipShotsBg
      : params.analyzedClips && params.analyzedClips.length > 0
        ? params.analyzedClips.map((c) => c.shotLabelBg)
        : Array.from(
            new Set(
              (params.car.photos || [])
                .filter((p) => !p.excluded)
                .map((p) => {
                  const base =
                    p.exactBadgeBg ||
                    (p.shotTag ? PHOTO_SHOT_LABELS_BG[p.shotTag as PhotoShotTag] : "");
                  const extras = (p.visibleFeaturesBg || []).slice(0, 3).join(", ");
                  return extras && base ? `${base} (${extras})` : base;
                })
                .filter(Boolean),
            ),
          ).slice(0, 18);

  let articleFactsBg: ReadonlyArray<string> | undefined = params.articleFactsBg;
  let articleSources: Array<{ title: string; url: string }> = [];
  if (!articleFactsBg && params.researchArticles !== false) {
    try {
      const research = await researchModelArticlesBg({ car: params.car, apiKey: cleanKey });
      articleFactsBg = research.facts;
      articleSources = research.sources;
    } catch {
      articleFactsBg = undefined;
      articleSources = [];
    }
  }

  const prompt = buildGeminiBulgarianScriptPrompt(
    params.car,
    preset,
    angleBg,
    params.previousHookText,
    params.recognizedInteriorFeaturesBg,
    clipShotLabelsForPrompt,
    params.analyzedClips,
    articleFactsBg,
  );

  const models = await resolveGeminiTextModelsForChoice(cleanKey, pref);
  let lastErrorMsg = "Няма отговор от избрания AI модел.";

  for (const model of models.slice(0, 3)) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 75_000);
    try {
      const res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(cleanKey)}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            contents: [{ parts: [{ text: prompt }] }],
            generationConfig: {
              responseMimeType: "application/json",
              temperature: 0.95,
            },
          }),
          signal: controller.signal,
        },
      );
      if (!res.ok) {
        const errJson: any = await res.json().catch(() => null);
        const apiMsg = errJson?.error?.message || `HTTP ${res.status}`;
        lastErrorMsg = `${model}: ${apiMsg}`;
        if (res.status === 400 && /API_KEY_INVALID|API key not valid/i.test(apiMsg)) {
          if (params.throwOnError) {
            throw new Error("Невалиден GEMINI_API_KEY. Проверете дали ключът (AIzaSy...) е копиран изцяло.");
          }
          return null;
        }
        continue;
      }

      const json: any = await res.json();
      const rawTxt: string = (json?.candidates?.[0]?.content?.parts || [])
        .map((p: any) => (typeof p?.text === "string" && !p?.thought ? p.text : ""))
        .join("")
        .trim();
      if (!rawTxt) {
        lastErrorMsg = `${model} върна празен отговор.`;
        continue;
      }

      const unfenced = rawTxt.replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/i, "").trim();
      let parsed: any;
      try {
        parsed = JSON.parse(unfenced);
      } catch {
        const firstBracket = unfenced.indexOf("[");
        const lastBracket = unfenced.lastIndexOf("]");
        if (firstBracket < 0 || lastBracket <= firstBracket) {
          lastErrorMsg = `${model} върна невалиден JSON формат.`;
          continue;
        }
        parsed = JSON.parse(unfenced.slice(firstBracket, lastBracket + 1));
      }

      if (!Array.isArray(parsed) || parsed.length < 2) {
        lastErrorMsg = `${model} не върна валиден списък от сцени.`;
        continue;
      }

      const clipSummary =
        params.analyzedClips && params.analyzedClips.length > 0
          ? getAnalyzedClipsZoneSummary(params.analyzedClips)
          : null;
      const shortAngle = angleBg.split("(")[0].trim();
      const rawSegments: ScriptSegment[] = parsed
        .map((item: any, idx: number): ScriptSegment => {
          const fallbackZone: PhotoZone =
            clipSummary && !clipSummary.hasExterior && clipSummary.hasInterior
              ? "interior"
              : clipSummary && clipSummary.hasExterior && !clipSummary.hasInterior
                ? "exterior"
                : item?.zone === "interior"
                  ? "interior"
                  : "exterior";
          const resolvedZone: PhotoZone =
            clipSummary && !clipSummary.hasInterior
              ? "exterior"
              : clipSummary && !clipSummary.hasExterior
                ? "interior"
                : item?.zone === "interior"
                  ? "interior"
                  : fallbackZone;
          return {
            id: `seg_${idx + 1}_${Date.now()}`,
            order: idx,
            label: String(
              item?.label ||
                (idx === 0
                  ? resolvedZone === "interior"
                    ? `Интериор и Hook (${shortAngle})`
                    : `Външна визия и Hook (${shortAngle})`
                  : resolvedZone === "interior"
                    ? "Интериор и екстри вътре"
                    : "Двигател, лизинг и ИС АУТО Варна"),
            ),
            zone: resolvedZone,
            zoneAutoDetected: true,
            text: sanitizeSpokenBulgarianScriptCopy(String(item?.text || ""), exactColor),
            assignedPhotoIds: [],
          };
        })
        .filter((s) => s.text.length >= 6);

      if (rawSegments.length < 2) continue;

      const assigned =
        Array.isArray(params.car.photos) && params.car.photos.length > 0
          ? assignSynchronizedPhotosToSegments({ photos: params.car.photos }, rawSegments)
          : rawSegments;

      rememberRecent(recentScriptOpeners.hook, firstWords(assigned[0]?.text || "", 6));
      if (assigned.length >= 3) {
        rememberRecent(recentScriptOpeners.scene2, firstWords(assigned[1]?.text || "", 5));
      }
      {
        const lastText = assigned[assigned.length - 1]?.text || "";
        const sentences = lastText.split(/(?<=[.!?])\s+/).filter(Boolean);
        rememberRecent(recentScriptOpeners.closing, firstWords(sentences[sentences.length - 1] || "", 8));
      }

      return {
        segments: assigned,
        modelUsed: model,
        hookMeta: {
          hookId: `gemini_${model}_${angleIdx}_${Date.now()}`,
          hookLabelBg: `${model} • ${shortAngle}`,
          preset,
          seed: Date.now() >>> 0,
          usedGemini: true,
          modelUsed: model,
          ...(articleSources.length > 0 ? { articleSources } : {}),
          ...(articleFactsBg && articleFactsBg.length > 0 ? { articleFacts: [...articleFactsBg] } : {}),
        },
      };
    } catch (err: any) {
      if (
        params.throwOnError &&
        err instanceof Error &&
        err.message.includes("Невалиден GEMINI_API_KEY")
      ) {
        throw err;
      }
      lastErrorMsg = err?.message || String(err);
      continue;
    } finally {
      clearTimeout(timer);
    }
  }

  if (params.throwOnError) {
    throw new Error(`Грешка при AI генериране на текста: ${lastErrorMsg}`);
  }
  return null;
}

