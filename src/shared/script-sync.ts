import type {
  CarListing,
  ClassifiedPhoto,
  GeminiTextModelChoice,
  PhotoShotTag,
  PhotoZone,
  ScriptSegment,
  WordTiming,
} from "./types.js";
import { resolveGeminiTextModelsForChoice } from "./gemini-model-resolver.js";
import { calculateCarLeasingQuote } from "./leasing-calculator.js";
import { DETAIL_CLOSEUP_SHOT_TAGS, PHOTO_SHOT_LABELS_BG } from "./photo-shot-tags.js";
import {
  buildAnalyzedClipsSignature,
  buildClipDetailMentionsBg,
  buildClipSignature,
  cleanDescriptionForPrompt,
  ensureSentenceEnd,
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
  /външн[ио]\s+огледал|сгъваеми.*огледал|огледал\w*\s+в\s+цвета|задно\s+стъкло|предното\s+стъкло|предно\s+стъкло|странични\s+стъкла|задна\s+чистачка|чистачк|измиване\s+на\s+предното|измиване\s+на\s+фаров|автоматично\s+(?:включване|активиране|регулиране)[^,]*фаров|капак\s+на\s+багажното|тониран[иа]|ламиниран[иа]\s+стъкл|топлоотразяващ/i;

const EXPLICIT_INTERIOR_RX =
  /интериор|\binterior\b|салон|кожа|кожен|leather|алкантар|alkantar|велур|velours|стелки|floor\s*mats|седалк|\bseat|лумбал|lumbar|подгрев|отопляем|обдухван|вентилац|масаж|памет|\bmemory\b|isofix|изофикс|подлакът|поставки\s+за\s+чаш|cup\s*hold|педали|волан|мултиволан|steering|табло|арматурн|бордови\s*компют|тахометър|virtual|head[\-\s]?up|\bhud\b|хед[\-\s]?ъп|навигац|\bnavi\b|мултимеди|екран|дисплей|carplay|android|app[\-\s]?connect|bluetooth|usb|aux|cd\/dvd|твърд\s+диск|радио|dab\+|аудио|\baudio\b|озвуч|infinity|bose|burmester|harman|bowers|meridian|bang|гласово\s+управлени|климатик|климатроник|air\s+condition|зонов|йонизатор|амбиент|ambient|вътрешно\s+огледало|огледало\s+за\s+обратно|mirror\s+with\s+automatic|fine[\-\s]?wood|махагон|таван|щора|sun[\-\s]?blind|багажното\s+отделение|съхранение|скоростна\s+кутия|скоростна|gearbox|автомат|automatic|\bdsg\b|tiptronic|\bf1\b|камера|camera|surround\s+view|дистроник|distronic|пътни\s+ленти|lane\s+assist|side\s+ass|blind\s+spot|мъртва\s+зона|безключов|keyless|start\s*\/\s*stop|старт[\s\/]*стоп|\beco\b|въздушн[аи]\s+възглавниц|airbag|аварийно\s+спиране|remote\s+control|прагове|смартфон|индуктивн|пожарогасител/i;

const EXPLICIT_EXTERIOR_RX =
  /фаров|\bled\b|matrix|ксенон|xenon|биксенон|лазер|laser|стоп|дневни\s+светлини|leaving\s+home|coming\s+home|светлини\s+при\s+изход|джант|алуминиев|гуми|tyres|runflat|спирач|керамич|керамик|pccb|brembo|панорам|шибедах|спойлер|теглич|ремарке|парктроник|\bpdc\b|сензори\s+за\s+паркиран|4x4|4matic|xdrive|quattro|4motion|awd|\bamg\b|m[\s\-]*pack|mpack|m[\s\-]*sport|opc|s[\-\s]?line|competition|нощен\s+пакет|окачван|suspension|airmatic|pasm|металик|метален|перлен|боя|shadow\s+line|преден\s+капак|резервоар|цифрово\s+осветление/i;

const FRAGMENT_OR_NOISE_EXTRA_RX =
  /^(?:bluetooth\)|port|порт|двуцветен|боядисани в черно|електрически регулируеми|мигачи|leaving home|пакет видимост|пакет за видимост|пакет за съхранение)$/i;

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

  for (const raw of allExtras) {
    const rawTrimmed = String(raw || "").trim();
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

    // 1. Explicit interior-word override (e.g. "AMG Line интериор" must NEVER land in exterior)
    if (/\bинтериор\b|\binterior\b|салон/i.test(clean)) {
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

  return {
    exteriorExtras: exteriorExtras.slice(0, 18),
    interiorExtras: interiorExtras.slice(0, 22),
  };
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
    const desiredCount = Math.max(1, Math.min(5, Math.round(estSeconds / 2.4)));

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

export interface SyncedTimelineSlot {
  photoId: string;
  zone: PhotoZone;
  shotTag?: PhotoShotTag;
  startSec: number;
  endSec: number;
  segmentId: string;
  segmentLabel: string;
  spokenClause: string;
}

export interface DetectedVisualFeature {
  featureKey: string | null;
  zone: PhotoZone;
  preferredTags: PhotoShotTag[];
}

export function detectVisualFeatureFromText(
  text: string,
  fallbackZone: PhotoZone = "exterior",
): DetectedVisualFeature {
  const low = String(text || "").toLowerCase();

  // Exterior specific visual features
  // Ceramic / performance brakes (dedicated feature so "керамични спирачки" gets its own brake shot
  // and splits cleanly from "джанти" when both are spoken; falls back to ext_wheel if no dedicated brake shot exists)
  const isCeramicPaintCoating =
    /керамич\p{L}*\s+(?:покрити|защит|лак|боя)|керамик\p{L}*\s+(?:покрити|защит|лак|боя|на\s+боята)/iu.test(
      low,
    );
  if (
    /спирач|карбон[\-\s]*керамич|\bpccb\b|\bbrembo\b|перфориран\p{L}*\s+диск|спирачн\p{L}*\s+апарат/iu.test(
      low,
    ) ||
    (!isCeramicPaintCoating && /(?:керамич\p{L}*|керамик\p{L}*)/iu.test(low))
  ) {
    return {
      featureKey: "brakes",
      zone: "exterior",
      preferredTags: ["ext_brakes", "ext_wheel", "ext_side_profile", "ext_front_34"],
    };
  }
  if (/джант|алуфелг|гуми|(?<![\p{L}])гума(?![\p{L}])|колел|runflat|цола|цолов|инча|инчов/iu.test(low)) {
    return {
      featureKey: "wheels",
      zone: "exterior",
      preferredTags: ["ext_wheel", "ext_brakes", "ext_side_profile", "ext_front_34"],
    };
  }
  // Horsepower / performance wording → the CLOSEST-UP shot among ALL uploaded clips
  // (engine bay first, then exhaust / grille / headlight / gauges ... see `rankClipCloseness`).
  if (
    /конски\s+сили|конска\s+сила|(?<![\p{L}\p{N}])к\.?\s?с\.?(?![\p{L}\p{N}])|(?<![\p{L}\p{N}])(?:hp|bhp|ps|nm|kw)(?![\p{L}\p{N}])|мощност|мощен\s+двигател|нютон|въртящ\s+момент|ускорение|0\s*[-–]\s*100|киловат/iu.test(
      low,
    )
  ) {
    return {
      featureKey: "power",
      zone: "exterior",
      preferredTags: ["ext_engine", "ext_exhaust", "ext_grille", "ext_headlight"],
    };
  }
  if (
    /фаров|(?<![\p{L}])фар(?![\p{L}])|\bled\b(?!\s+лент)|лед\s+(?:фар|светл)|matrix|матрич|multibeam|ксенон|xenon|биксенон|лазерн|дневни\s+светлин|цифрово\s+осветление/iu.test(
      low,
    )
  ) {
    return {
      featureKey: "headlights",
      zone: "exterior",
      preferredTags: ["ext_headlight", "ext_front_hero", "ext_front_34", "ext_grille"],
    };
  }
  if (/решетк|бъбрец|panamericana|предна\p{L}*\s+емблем/iu.test(low)) {
    return {
      featureKey: "grille",
      zone: "exterior",
      preferredTags: ["ext_grille", "ext_front_hero", "ext_front_34", "ext_headlight"],
    };
  }
  if (
    !/обратно\s+виждане|вътрешно/i.test(low) &&
    /(?:външн[ио]|страничн[ио]|сгъваеми|асферично|карбонов[ио])[^.!?,;]*огледал|външни\s+огледала|странични\s+огледала|мъртва\s+зона|blind\s*spot|side\s*ass/i.test(
      low,
    )
  ) {
    return {
      featureKey: "mirrors",
      zone: "exterior",
      preferredTags: ["ext_mirror", "ext_front_34", "ext_side_profile", "ext_front_hero"],
    };
  }
  if (/панорам|шибедах|(?<![\p{L}])люк(?![\p{L}])|стъклен\s+покрив|карбонов\s+покрив/iu.test(low)) {
    if (fallbackZone === "interior" || /интериор|салон|отвътре|вътре/i.test(low)) {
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
  if (/под\s+капака|двигател|конски\s+сили|турбо|битурбо|кубика/i.test(low)) {
    return {
      featureKey: "engine",
      zone: "exterior",
      preferredTags: ["ext_engine", "ext_front_34", "ext_front_hero", "ext_side_profile"],
    };
  }
  if (/ауспух|ауспуси|ауспухн|генераци|дифузьор|изпуск|накрайниц|akrapovic|акрапович/i.test(low)) {
    return {
      featureKey: "exhaust",
      zone: "exterior",
      preferredTags: ["ext_exhaust", "ext_rear_34", "ext_rear", "ext_taillight"],
    };
  }
  if (/стопов|(?<!старт[\s\-/])(?<![\p{L}])стоп(?![\p{L}])|задни\s+светлин|задни\s+фар/iu.test(low)) {
    return {
      featureKey: "taillights",
      zone: "exterior",
      preferredTags: ["ext_taillight", "ext_rear_34", "ext_rear", "ext_exhaust"],
    };
  }
  if (
    !/камер[аи]|360|surround/i.test(low) &&
    /отзад|стопов|спойлер|крило|теглич|ремарке|ауспух|ауспуси|дифузьор|тониран|задно\s+стъкло|сензори\s+за\s+паркиран|парктроник|\bpdc\b/i.test(
      low,
    )
  ) {
    return {
      featureKey: "rear_ext",
      zone: "exterior",
      preferredTags: ["ext_rear_34", "ext_rear", "ext_taillight", "ext_exhaust"],
    };
  }
  if (
    /профил|силует|страничн\p{L}*\s+линии|окачван|suspension|airmatic|pasm|4x4|4matic|xdrive|quattro|4motion|awd|shadow\s+line|нощен\s+пакет|m\s+пакет|mpack/iu.test(
      low,
    )
  ) {
    return {
      featureKey: "side_profile",
      zone: "exterior",
      preferredTags: ["ext_side_profile", "ext_front_34", "ext_rear_34", "ext_front_hero"],
    };
  }

  // Interior specific visual features (ordered most-specific first so Head-Up, 360° Cameras, Audio & Ambient win deterministically!)
  if (
    /head[\-\s]?up|\bhud\b|хед[\-\s]?ъп|хедъп|(?:проекци\w*|дисплей\w*)\s+(?:на|върху|по)\s+(?:предното\s+|челното\s+)?стъкло/i.test(low)
  ) {
    return {
      featureKey: "head_up",
      zone: "interior",
      preferredTags: ["int_hud", "int_gauges", "int_cockpit", "int_screen_console"],
    };
  }
  if (
    /(?<!\d)360(?!\d)|триста\s+и\s+шестдесет|камер[аи]|surround\s*view|bird'?s?[\-\s]*eye|птичи\s+поглед|кръгова\s+видимост|кръгов\w*\s+обзор/i.test(low)
  ) {
    return {
      featureKey: "camera_screen",
      zone: "interior",
      preferredTags: ["int_camera_screen", "int_screen_console", "int_cockpit", "int_gear_climate"],
    };
  }
  // Ambient / mood lighting in the cabin (must win over generic cockpit / audio wording)
  if (
    /амбиент|ambient|атмосферно\s+осветление|настроение\s+осветление|led\s+лент|осветени\w*\s+(?:на\s+)?(?:салон|интериор|прагове)|подсветк/i.test(
      low,
    )
  ) {
    return {
      featureKey: "ambient",
      zone: "interior",
      preferredTags: ["int_ambient", "int_detail", "int_door_panel", "int_cockpit"],
    };
  }
  if (/километраж|уреди|бордови|тахометър|virtual|дигиталн\w*\s+табло|виртуалн\w*\s+табло/i.test(low)) {
    return {
      featureKey: "gauges",
      zone: "interior",
      preferredTags: ["int_gauges", "int_cockpit", "int_hud", "int_screen_console"],
    };
  }
  if (/волан|мултиволан|табло|арматур|педали|дистроник/i.test(low)) {
    return {
      featureKey: "cockpit",
      zone: "interior",
      preferredTags: ["int_cockpit", "int_gauges", "int_screen_console", "int_gear_climate"],
    };
  }
  if (
    /навигац|\bnavi\b|мултимеди|екран|дисплей|carplay|android|app[\-\s]?connect|mbux|hyperscreen|bluetooth|радио|\bdab\b/i.test(
      low,
    )
  ) {
    return {
      featureKey: "screen_media",
      zone: "interior",
      preferredTags: ["int_screen_console", "int_camera_screen", "int_cockpit", "int_gear_climate"],
    };
  }
  if (/климатроник|климатик|зонов|йонизатор/i.test(low)) {
    return {
      featureKey: "climate",
      zone: "interior",
      preferredTags: ["int_climate", "int_gear_climate", "int_screen_console", "int_cockpit"],
    };
  }
  if (
    /скоростна\s+кутия|скоростен\s+лост|автоматична\s+кутия|\bdsg\b|tiptronic|\bpdk\b|старт[\s\/\-]*стоп|безключов|keyless|sport\s+chrono|централн\p{L}*\s+конзол/iu.test(
      low,
    )
  ) {
    return {
      featureKey: "gear_climate",
      zone: "interior",
      preferredTags: ["int_gear_climate", "int_climate", "int_screen_console", "int_cockpit"],
    };
  }
  if (
    /озвуч|аудио|тонколон|говорител|burmester|bose|harman|bowers|meridian|bang|olufsen|dynaudio|naim|focal|canton|mark\s+levinson|infinity/i.test(
      low,
    )
  ) {
    return {
      featureKey: "door_audio_memory",
      zone: "interior",
      preferredTags: ["int_audio", "int_door_panel", "int_detail", "int_front_seats"],
    };
  }
  if (/вакуум|soft\s*close|кора\s+на\s+врат|бутони\p{L}*\s+на\s+врат/iu.test(low)) {
    return {
      featureKey: "door_panel",
      zone: "interior",
      preferredTags: ["int_door_panel", "int_front_seats", "int_detail", "int_cockpit"],
    };
  }
  if (/багажник|багажно/i.test(low)) {
    return {
      featureKey: "trunk",
      zone: "interior",
      preferredTags: ["int_trunk", "ext_rear", "ext_rear_34", "int_rear_seats"],
    };
  }
  if (/два\s+ключа|ключове|сервизн\p{L}*\s+книжк/iu.test(low)) {
    return {
      featureKey: "keys",
      zone: "interior",
      preferredTags: ["int_key_fob", "int_detail", "int_cockpit", "int_screen_console"],
    };
  }
  if (/задн\p{L}*\s+седалк|втори\s+ред|трети\s+ред|isofix|изофикс|задна.*щора/iu.test(low)) {
    return {
      featureKey: "rear_seats",
      zone: "interior",
      preferredTags: ["int_rear_seats", "int_front_seats", "int_door_panel", "int_cockpit"],
    };
  }
  if (
    /седалк|кожа|кожен|алкантар|велур|подгрев|отопляем|обдухван|вентилац|масаж|лумбал|памет|\bmemory\b|рекаро|стелки|(?:кожен|спортен|луксозен|алкантара|велурен|двуцветен|светъл|тъмен|черен|бял|кафяв|червен)\s+салон|салон\s+(?:от|с)\s+(?:кожа|алкантар)/i.test(
      low,
    )
  ) {
    return {
      featureKey: "front_seats",
      zone: "interior",
      preferredTags: ["int_front_seats", "int_door_panel", "int_rear_seats", "int_cockpit"],
    };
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

function resolvePreferredShotTagsForClause(
  clauseText: string,
  zone: PhotoZone,
  isFirstSlot: boolean,
): PhotoShotTag[] {
  const feat = detectVisualFeatureFromText(clauseText, zone);
  if (isFirstSlot && feat.zone === "exterior" && !feat.featureKey) {
    return ["ext_front_34", "ext_front_hero", "ext_side_profile", "ext_rear_34"];
  }
  return feat.preferredTags;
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
}): ClassifiedPhoto | undefined {
  const {
    preferredTags,
    featureKey,
    hasSpecificFeature,
    preferredIds,
    pool,
    fallbackPool,
    recentlyUsedIds,
  } = params;
  const searchPool = pool.length > 0 ? pool : fallbackPool;
  if (searchPool.length === 0) return undefined;

  const preferredSet = new Set(preferredIds);
  const lastId = recentlyUsedIds[recentlyUsedIds.length - 1];
  const recentSet = new Set(recentlyUsedIds.slice(-3));

  let best: ClassifiedPhoto = searchPool[0];
  let bestScore = -1e9;

  for (let i = 0; i < searchPool.length; i++) {
    const p = searchPool[i];
    let score = 0;

    if (hasSpecificFeature) {
      // Strong deterministic lock onto the matching spoken feature's exact photo —
      // intentionally outweighs recency penalties so a matching photo is DUPLICATED/REUSED
      // rather than falling back to an unrelated part of the car!
      const primaryTag = preferredTags[0];
      const secondaryTag = preferredTags[1];
      if (p.shotTag === primaryTag) score += 260;
      else if (secondaryTag && p.shotTag === secondaryTag) score += 145;
      else if (preferredTags[2] && p.shotTag === preferredTags[2]) score += 45;

      // Honor verified exactBadgeBg / Gemini Vision labels (e.g. "Керамични спирачки", "Burmester")
      if (featureKey) {
        const badgeText = `${p.exactBadgeBg || ""} ${p.shotLabelBg || ""} ${p.zoneReason || ""}`.trim();
        if (badgeText) {
          const hintFeat = detectVisualFeatureFromText(badgeText, p.zone);
          if (hintFeat.featureKey === featureKey) {
            score = Math.max(score, 250);
          }
        }
      }

      score += (p.featureScores?.[primaryTag] ?? 0) * 95;
      if (secondaryTag) {
        score += (p.featureScores?.[secondaryTag] ?? 0) * 28;
      }

      if (preferredSet.has(p.id)) score += 10;

      // Prefer a different angle if MULTIPLE photos show the same detail, but still reuse
      // the single matching photo if it is the only one showing what is being spoken!
      if (p.id === lastId && searchPool.length > 1) score -= 55;
      else if (recentSet.has(p.id)) score -= 18;
      else if (!recentlyUsedIds.includes(p.id)) score += 15;
    } else {
      // Generic intro / transition / pricing clause: prefer whole-car / whole-cabin shots over close-ups
      if (p.shotTag) {
        const tagIdx = preferredTags.indexOf(p.shotTag);
        if (tagIdx === 0) score += 48;
        else if (tagIdx === 1) score += 34;
        else if (tagIdx === 2) score += 22;
        if (DETAIL_CLOSEUP_SHOT_TAGS.has(p.shotTag)) score -= 70;
      }

      if (preferredSet.has(p.id)) score += 14;

      if (p.id === lastId && searchPool.length > 1) score -= 90;
      else if (recentSet.has(p.id)) score -= 35;
      else if (!recentlyUsedIds.includes(p.id)) score += 18;
    }

    score += (p.zoneConfidence || 0.8) * 6 - i * 0.15;

    if (score > bestScore) {
      bestScore = score;
      best = p;
    }
  }

  return best;
}

/**
 * Builds a clause-level & feature-matched Exterior <-> Interior visual timeline locked to exact TTS word timings:
 * - Splits at punctuation and conjunctions/prepositions so EVERY spoken detail ("керамични спирачки",
 *   "алуминиеви джанти", "волан", "360° камери", "Head-Up дисплей", etc.) triggers its matching shot.
 * - Allows duplicating/reusing matching photos whenever needed so no detail ever shows the wrong part of the car.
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

  const slots: SyncedTimelineSlot[] = [];
  const usedIds: string[] = [];

  for (let segIdx = 0; segIdx < timedSegments.length; segIdx++) {
    const seg = timedSegments[segIdx];
    const sStart = seg.startSec ?? (slots.length > 0 ? slots[slots.length - 1].endSec : 0);
    const sEnd = Math.max(sStart + 0.4, seg.endSec ?? sStart + 4);
    const segWords = wordTimings.filter((w) => w.segmentId === seg.id);

    interface RawClause {
      startSec: number;
      endSec: number;
      words: WordTiming[];
      text: string;
      zone: PhotoZone;
      feat: DetectedVisualFeature;
    }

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
          const feat = detectVisualFeatureFromText(text, seg.zone);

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

    // Split conjunction/preposition-joined multi-feature phrases (e.g. "21-цолови джанти и керамични спирачки",
    // "360-градусови камери и Head-Up дисплей", "спортни джанти с керамични спирачки")
    // right at the spoken connector timestamp when left & right describe DISTINCT visual details!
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
    const splitConjunctionChunk = (chunk: RawClause): RawClause[] => {
      if (chunk.words.length < 3) return [chunk];
      for (let k = 1; k < chunk.words.length - 1; k++) {
        const rawTok = chunk.words[k].word.trim();
        const cleanTok = rawTok.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "").toLowerCase();
        const isSepSym = /^[-–—/+]$/.test(rawTok);
        if (DETAIL_SPLIT_CONNECTORS.has(cleanTok) || isSepSym) {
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
          const leftFeat = detectVisualFeatureFromText(leftText, chunk.zone);
          const rightFeat = detectVisualFeatureFromText(rightText, leftFeat.zone);
          const distinctFeatures =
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
            (cleanTok === "с" || cleanTok === "със" || cleanTok === "и") &&
            leftWords.length >= 4 &&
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
            return [leftChunk, ...splitConjunctionChunk(rightChunk)];
          }
        }
      }
      return [chunk];
    };

    const atomicChunks: RawClause[] = rawPunctChunks.flatMap(splitConjunctionChunk);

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
        const combinedFeat = detectVisualFeatureFromText(combinedText, next.zone);
        atomicChunks[i + 1] = {
          startSec: chunk.startSec,
          endSec: next.endSec,
          words: [...chunk.words, ...next.words],
          text: combinedText,
          zone: combinedFeat.zone,
          feat: next.feat.featureKey ? next.feat : combinedFeat,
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
        dur < 0.32 &&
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
      const feat = detectVisualFeatureFromText(seg.text, seg.zone);
      mergedClauses.push({
        startSec: sStart,
        endSec: sEnd,
        words: segWords,
        text: seg.text,
        zone: seg.zone,
        feat,
      });
    }

    // Split long clauses (>= 4.6s) along exact word midpoints so every half gets its own feature check
    const balancedClauses: RawClause[] = [];
    for (const c of mergedClauses) {
      const dur = c.endSec - c.startSec;
      if (dur >= 4.6 && c.words.length >= 6) {
        const midIdx = Math.floor(c.words.length / 2);
        const w1 = c.words.slice(0, midIdx);
        const w2 = c.words.slice(midIdx);
        const midSec = Math.min(
          c.endSec - 0.3,
          Math.max(c.startSec + 0.3, (w1[w1.length - 1].end + w2[0].start) * 0.5),
        );
        const text1 = w1.map((w) => w.word).join(" ");
        const text2 = w2.map((w) => w.word).join(" ");
        const feat1 = detectVisualFeatureFromText(text1, c.zone);
        const feat2 = detectVisualFeatureFromText(text2, c.zone);
        balancedClauses.push({
          startSec: c.startSec,
          endSec: midSec,
          words: w1,
          text: text1,
          zone: feat1.zone,
          feat: feat1,
        });
        balancedClauses.push({
          startSec: midSec,
          endSec: c.endSec,
          words: w2,
          text: text2,
          zone: feat2.zone,
          feat: feat2,
        });
      } else {
        balancedClauses.push(c);
      }
    }

    const assignedForZone = seg.assignedPhotoIds
      .map((id) => photoById.get(id))
      .filter((p): p is ClassifiedPhoto => Boolean(p))
      .map((p) => p.id);

    for (let cIdx = 0; cIdx < balancedClauses.length; cIdx++) {
      const clause = balancedClauses[cIdx];
      const zonePool = clause.zone === "interior" ? intPool : extPool;
      const fallbackPool = clause.zone === "interior" ? extPool : intPool;
      const preferredTags = resolvePreferredShotTagsForClause(
        clause.text,
        clause.zone,
        slots.length === 0,
      );

      const chosen = pickBestPhotoForClause({
        zone: clause.zone,
        preferredTags,
        featureKey: clause.feat.featureKey,
        hasSpecificFeature: clause.feat.featureKey !== null,
        preferredIds: clause.zone === seg.zone ? assignedForZone : [],
        pool: zonePool,
        fallbackPool,
        recentlyUsedIds: usedIds,
      });

      if (!chosen) continue;
      usedIds.push(chosen.id);

      const slotStart = slots.length > 0 ? slots[slots.length - 1].endSec : sStart;
      const slotEnd =
        cIdx === balancedClauses.length - 1 ? sEnd : Math.max(slotStart + 0.3, clause.endSec);

      slots.push({
        photoId: chosen.id,
        zone: chosen.zone,
        shotTag: chosen.shotTag,
        startSec: slotStart,
        endSec: slotEnd,
        segmentId: seg.id,
        segmentLabel: seg.label,
        spokenClause: clause.text,
      });
    }
  }

  if (
    slots.length > 0 &&
    timedSegments.length > 0 &&
    timedSegments[timedSegments.length - 1].endSec !== undefined
  ) {
    slots[slots.length - 1].endSec = timedSegments[timedSegments.length - 1].endSec!;
  }

  return slots;
}

export const FORBIDDEN_SPOKEN_PAINT_JARGON_RX =
  /метал(?:ическ[аои]|ик|н[аои])\s+боя|плътно\s+боядис|боядисване\s*-\s*защита|боя\s+с\s+(?:метален|перлен|минерален)|специалн[ао]\s+боя(?:дисване)?|боядисана\s+ре\s*ar/iu;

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
];

const MUNDANE_EXTRA_FILTER_RX =
  /^(?:външни\s+огледала|електрически\s+външни\s+огледала|задна\s+чистачка|пожарогасител|бордови\s+компютър|led\s+мигачи(?:\s+с\s+последователно\s+осветление)?|адаптивн[аи]\s+стоп\s+светлин[аи])$|външн[ио]\s+огледал\p{L}*\s+в\s+цв(?:ета|ят)|(?:асферично|изпъкнало)\s+външно\s+огледало|активен\s+преден\s+капак|резервоар\s+за\s+гориво|комплект\s+за\s+ремонт\s+на\s+гуми|integrated\s+universal\s+remote|деактивиране\s+на|въздушн[аи]\s+възглавниц|покривало\/ролетна\s+щора|програма\s+за\s+стабилизиране\s+на\s+ремарке|подготовка\s+за\s+(?:теглич|навигаци)|магазин\s+за\s+приложения|isofix\s+крепежни|поставки\s+за\s+предпазни\s+колани|метал(?:ическ[аои]|ик|н[аои])\s+боя|^металик$|перлен[ао]?\s*(?:боя|ефект|лак|покритие)|боя\s+с\s+(?:метален|перлен|минерален)|специалн[ао]\s+боя(?:дисване)?|боя\s+manufaktur|плътно\s+боядис|контрастно\s+боядис|боядисване\s*(?:-|в\s+цвят)|^цвят\s*:|боядисан[аио]?\s+(?:външни|решетки|надпис|ре\s*ar|в\s+)|интериорна\s+облицовка:\s*метална\s+конструкция|слонова\s+слонова|\b0[0-9a-z]{3}\b/iu;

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

function selectSpokenHighlights(
  items: string[],
  maxLen: number,
  maxCount: number,
  preferredShotTags?: Set<PhotoShotTag>,
  zone: PhotoZone = "exterior",
): string[] {
  const candidates: Array<{ clean: string; hasPhotoMatch: boolean; order: number }> = [];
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
    candidates.push({ clean, hasPhotoMatch, order: candidates.length });
  }

  candidates.sort((a, b) => {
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
  "Спри скрола (любопитство — нещо специално паркира пред ИС АУТО Варна)",
  "Шок от месечната вноска (подчертай колко достъпна е месечната вноска на лизинг)",
  "Мощност и адреналин (започни с конските сили и динамиката)",
  "Интерактивен въпрос / оценка от 1 до 10 към зрителя",
  "Ново горещо попълнение (подчертай, че няма да се задържи дълго)",
  "POV мечта (представи си да стартираш всяка сутрин с този автомобил)",
  "Контраст срещу скучните обяви (истински екземпляр без компромиси)",
  "Премиум класа от пръв поглед (изтънчен тон и престиж)",
  "Директен въпрос към купувач във Варна",
  "Готов за тест драйв още днес (усещане за наличност и реална кола)",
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
  (ext) => ` Екстериорът веднага хваща окото с ${ext}.`,
  (ext) => ` Само погледнете външните детайли — ${ext}.`,
  (ext) => ` Отвън автомобилът е оборудван с ${ext}.`,
  (ext) => ` Линиите на купето се допълват отлично от ${ext}.`,
];

const EXTERIOR_FALLBACK_TEMPLATES: string[] = [
  " Външната визия съчетава спортен силует, прецизни линии и безупречно присъствие на пътя.",
  " Отвън силуетът и пропорциите подчертават уверения и динамичен характер на автомобила.",
  " Екстериорът впечатлява с чисти линии, отлично запазена боя и стилно излъчване на пътя.",
];

const INTERIOR_OPENING_TEMPLATES: Array<(intList: string) => string> = [
  (intList) =>
    `Влизаме вътре в интериора, където комфортът е на първо място — разполагате с ${intList}.`,
  (intList) =>
    `Отваряме вратата към салона и веднага се усеща класата — тук ви очакват ${intList}.`,
  (intList) =>
    `Вътре в кабината всичко е създадено за удоволствие от шофирането — имате ${intList}.`,
  (intList) => `Погледнете интериора отвътре: удобен салон с ${intList}.`,
  (intList) =>
    `А вътре в салона обстановката е още по-впечатляваща — получавате ${intList}.`,
  (intList) => `Настанете се удобно в интериора, където ви посрещат ${intList}.`,
  (intList) =>
    `Салонът е отлично запазен и богато оборудван — на разположение са ${intList}.`,
  (intList) => `Отвътре автомобилът предлага истински уют и технологии: ${intList}.`,
];

const SPECS_INTRO_TEMPLATES: Array<(specsList: string) => string> = [
  (s) => `Под капака и на пътя получавате ${s}.`,
  (s) => `Техническите данни говорят сами за себе си: ${s}.`,
  (s) => `За динамиката се грижат ${s}.`,
  (s) => `На пътя разчитате на ${s}.`,
  (s) => `Автомобилът съчетава ${s}.`,
  (s) => `Ето и фактите под капака: ${s}.`,
];

const CTA_TEMPLATES: string[] = [
  "Очакваме ви в Автокъща ИС АУТО Варна, Бизнес Парк, сграда Б 6!",
  "Елате за оглед и тест драйв в Автокъща ИС АУТО Варна, Бизнес Парк, сграда Б 6!",
  "Обадете се още днес или заповядайте в ИС АУТО Варна, Бизнес Парк, сграда Б 6!",
  "Този автомобил ви очаква на живо в ИС АУТО Варна — Бизнес Парк, сграда Б 6!",
  "Свържете се с екипа на ИС АУТО Варна и запазете своя тест драйв в Бизнес Парк, сграда Б 6!",
  "Не чакайте някой друг да го вземе — заповядайте в ИС АУТО Варна, Бизнес Парк, сграда Б 6!",
  "Проверете го на място в Автокъща ИС АУТО Варна, Бизнес Парк, сграда Б 6 — ключовете ви чакат!",
];

const INTERIOR_ONLY_HOOK_TEMPLATES: Array<(ctx: HookTemplateContext) => string> = [
  (c) =>
    `Настанете се вътре в този ${c.cleanBrandModel}${c.colorPhrase} — само вижте как изглежда салонът в ИС АУТО Варна!`,
  (c) =>
    `Отваряме вратата към салона на този ${c.cleanBrandModel}${c.colorPhrase} — класа, която се усеща веднага!`,
  (c) =>
    `Погледнете отблизо интериора на този ${c.cleanBrandModel}${c.colorPhrase}, наличен в ИС АУТО Варна!`,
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
  preset: ScriptStylePreset = "dynamic_reel",
  options?: ScriptVariationOptions,
): { segments: ScriptSegment[]; hookMeta: ScriptHookMeta } {
  const { specs } = car;
  const cleanBrandModel =
    specs.make && specs.model
      ? `${specs.make} ${specs.model}`
      : car.title.split("/")[0].trim();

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
  const cleanCat = categorizeExtras([
    ...(car.exteriorExtras || []),
    ...(car.interiorExtras || []),
  ]);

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
    const availableTags = new Set<PhotoShotTag>(
      (car.photos || [])
        .filter((p) => !p.excluded && p.shotTag)
        .map((p) => p.shotTag as PhotoShotTag),
    );

    let extRaw = selectSpokenHighlights(
      cleanCat.exteriorExtras,
      42,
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
      46,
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

  const chosenHook = candidatePool[Math.floor(rng() * candidatePool.length)] || HOOK_TEMPLATES[0];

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
    "комфортен салон, мултифункционален волан, климатроник и богата мултимедийна система";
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
  if (specs.fuel) engineBits.push(`${specs.fuel.toLowerCase()} двигател`);
  if (specs.powerHp > 0) engineBits.push(`${specs.powerHp} конски сили`);
  if (specs.transmission) engineBits.push(`${specs.transmission.toLowerCase()} скоростна кутия`);
  if (specs.year > 0) engineBits.push(`${specs.year} година`);
  if (specs.mileageKm > 0) engineBits.push(`реален пробег ${specs.mileageKm} километра`);

  const specsIntroFn = SPECS_INTRO_TEMPLATES[Math.floor(rng() * SPECS_INTRO_TEMPLATES.length)];
  const specsSentence =
    engineBits.length > 0
      ? specsIntroFn(engineBits.join(", "))
      : `Автомобилът предлага отлична динамика, сигурност и безупречно техническо състояние.`;

  const priceSentence = quote.spokenOfferSentence;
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
  preset: ScriptStylePreset = "dynamic_reel",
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
    Partial<Pick<CarListing, "extras">>,
  preset: ScriptStylePreset,
  angleBg: string,
  previousHookText?: string,
  extraRecognizedInteriorFeaturesBg?: ReadonlyArray<string>,
  recognizedClipShotsBg?: ReadonlyArray<string>,
  analyzedClips?: ReadonlyArray<AnalyzedClipForScript>,
): string {
  const quote = calculateCarLeasingQuote(car);
  const listingFacts = extractListingFacts(car.description, 8);
  const cleanDescription = cleanDescriptionForPrompt(car.description, 1400);
  const hasAnalyzedClips = Boolean(analyzedClips && analyzedClips.length > 0);
  const clipManifest = hasAnalyzedClips ? formatAnalyzedClipsManifestForPromptBg(analyzedClips!) : "";
  const clipShotsLine =
    recognizedClipShotsBg && recognizedClipShotsBg.length > 0
      ? recognizedClipShotsBg.join(" → ")
      : hasAnalyzedClips
        ? analyzedClips!.map((c) => c.shotLabelBg).join(" → ")
        : "";
  const uniqueNonce = Math.random().toString(36).slice(2, 8).toUpperCase();
  const cleanCat = categorizeExtras([
    ...(car.exteriorExtras || []),
    ...(car.interiorExtras || []),
    ...(car.extras || []),
  ]);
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

  const cleanExtFeatures = clipGrounded
    ? clipGrounded.exteriorHighlights
    : selectSpokenHighlights(cleanCat.exteriorExtras, 54, 6, undefined, "exterior");
  const cleanIntFeatures = clipGrounded
    ? clipGrounded.interiorHighlights
    : Array.from(
        new Set([
          ...(extraRecognizedInteriorFeaturesBg || []).map((x) => cleanShortExtra(x)).filter(Boolean),
          ...selectSpokenHighlights(cleanCat.interiorExtras, 56, 7, undefined, "interior"),
        ]),
      );

  const cleanBrandModel =
    car.specs.make && car.specs.model
      ? `${car.specs.make} ${car.specs.model}`
      : car.title.split("/")[0].trim();

  const avoidClause = previousHookText?.trim()
    ? `\nЗАБРАНА ЗА ПОВТОРЕНИЕ: Предишният вариант започваше с „${previousHookText.trim().slice(0, 140)}“. Напиши ИЗЦЯЛО НОВ, свеж и различен начален Hook с различно първо изречение!`
    : "";

  const targetLengthBg = clipGrounded
    ? clipGrounded.summary.totalVisualDurationSec <= 12
      ? "общо 45-65 думи, около 18-24 секунди"
      : clipGrounded.summary.totalVisualDurationSec <= 22
        ? "общо 60-85 думи, около 24-32 секунди"
        : "общо 75-105 думи, около 28-40 секунди"
    : "общо 65-90 думи, около 24-30 секунди";

  const extFeaturesPromptLine = clipGrounded
    ? hasExteriorScene
      ? `Външни екстри от обявата и клиповете, КОИТО РЕАЛНО СЕ ВИЖДАТ В АНАЛИЗИРАНИТЕ КЛИПОВЕ (екстериор): ${cleanExtFeatures.join(", ") || "външната визия и силуетът на автомобила"}`
      : `Външни екстри (екстериор): НЯМА качени външни клипове — НЕ описвай екстериора, джантите или фаровете!`
    : `Ключови външни екстри (екстериор): ${cleanExtFeatures.join(", ") || "спортен силует и оригинални джанти"}`;

  const intFeaturesPromptLine = clipGrounded
    ? hasInteriorScene
      ? `Вътрешни екстри от обявата и клиповете, КОИТО РЕАЛНО СЕ ВИЖДАТ В АНАЛИЗИРАНИТЕ КЛИПОВЕ (интериор): ${cleanIntFeatures.join(", ") || "комфортният салон и таблото"}`
      : `Вътрешни екстри (интериор): НЯМА качени интериорни клипове — НЕ пиши сцена за интериора и НЕ казвай „Влизаме вътре в салона“!`
    : `Ключови вътрешни екстри (интериор): ${cleanIntFeatures.join(", ") || "комфортен салон, мултиволан и мултимедия"}`;

  const analyzedClipsSection = hasAnalyzedClips
    ? `АНАЛИЗИРАНИ КЛИПОВЕ В ТОЧЕН РЕД НА ПОКАЗВАНЕ (${analyzedClips!.length} клипа, ~${clipGrounded!.summary.totalVisualDurationSec} сек. видео — ГЕНЕРИРАЙ СЦЕНАРИЯ СТРОГО ПО ТЯХ):
${clipManifest}
Последователност на кадрите: ${clipShotsLine}`
    : `Кадри в качените видеа/снимки, В РЕД НА ПОКАЗВАНЕ (текстът трябва да следва тази последователност и да говори само за това, което зрителят вижда): ${clipShotsLine || "не са разпознати — следвай външна визия → интериор → двигател и цена"}`;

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
    : "";

  const sceneRulesBlock =
    hasExteriorScene && hasInteriorScene
      ? `3) Сцена 1 (zone: "exterior"): силен TikTok/Reels hook + точния модел, точния цвят и само външните детайли от анализираните външни клипове в техния ред.
4) Сцена 2 (zone: "interior"): започни с „Влизаме вътре в салона“ или „В интериора“ и представи ясно само вътрешните екстри и кадри от анализираните интериорни клипове в техния ред.
5) Сцена 3 (zone: "exterior"): спомени двигателя и конските сили, 1-2 факта от обявата, точната цена и лизинг (20% първоначална вноска ${quote.downPaymentValueText} и месечна вноска ${quote.monthlyValueText}) и покани на оглед и тест драйв в Автокъща ИС АУТО Варна, Бизнес Парк, сграда Б 6!`
      : hasExteriorScene
        ? `3) Сцена 1 (zone: "exterior"): силен TikTok/Reels hook + точния модел, точния цвят и всички ключови външни детайли от анализираните клипове в техния ред (БЕЗ да споменаваш интериора, тъй като няма интериорни клипове).
4) Сцена 2 (zone: "exterior"): спомени двигателя и конските сили, 1-2 факта от обявата, точната цена и лизинг (20% първоначална вноска ${quote.downPaymentValueText} и месечна вноска ${quote.monthlyValueText}) и покани на оглед и тест драйв в Автокъща ИС АУТО Варна, Бизнес Парк, сграда Б 6!`
        : `3) Сцена 1 (zone: "interior"): силен TikTok/Reels hook директно от салона + точния модел, точния цвят и всички ключови интериорни детайли от анализираните клипове в техния ред (БЕЗ да описваш външния екстериор).
4) Сцена 2 (zone: "interior"): спомени двигателя и конските сили, 1-2 факта от обявата, точната цена и лизинг (20% първоначална вноска ${quote.downPaymentValueText} и месечна вноска ${quote.monthlyValueText}) и покани на оглед и тест драйв в Автокъща ИС АУТО Варна, Бизнес Парк, сграда Б 6!`;

  return `Ти си главен автомобилен водещ, режисьор и копирайтър за вирусни видео реклами (TikTok/Reels/Shorts) на Автокъща ИС АУТО Варна.
Напиши кратък, естествен, професионален и въздействащ рекламен сценарий на чист книжовен говорим български език (${targetLengthBg}) САМО по реалните данни на автомобила и анализираните видео клипове:
Автомобил: ${cleanBrandModel} (пълно заглавие: ${car.title})
Точен цвят: ${exactColor || car.specs.color || "не е посочен"}
Цена: ${quote.priceBadgeText} (${quote.vatStatusLabel})
Точно изречение за цена и лизинг (IS AUTO калкулатор, 60 мес.): ${quote.spokenOfferSentence}
Година: ${car.specs.year || ""}, Гориво: ${car.specs.fuel}, Мощност: ${car.specs.powerHp || ""} конски сили, Скоростна кутия: ${car.specs.transmission}, Пробег: ${car.specs.mileageKm || ""} километра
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
СТРОГИ ПРАВИЛА ЗА ЕЗИКА И ОЗВУЧАВАНЕТО (TTS):
1) ЧИСТ БЪЛГАРСКИ БЕЗ РУСИЗМИ: Пиши САМО на автентичен съвременен български език! КАТЕГОРИЧНА ЗАБРАНА за руски думи и русизми („металическа боя“, „металик боя“, „плътно боядисване“, „подогрев“, „сидения“, „комплектация“, „коробка передач“, „диски“, мек знак „ь“), сурови кодове или съкращения като „мет.“, „HuD“, „Dist.“, „Пано.“, „Обдух.“. Казвай директно ТОЧНИЯ ЦВЯТ естествено (напр. „в ${exactColor || "черен металик"}“).
2) ОБЯСНЯВАЙ ЯСНО КОЕ КОЕ Е: Не изреждай сухи съкращения едно до друго — назовавай ясно всяка екстра на естествен български (напр. „премиум озвучаване Burmester“, „дистроник адаптивен автопилот“, „Head-Up дисплей на предното стъкло“, „360-градусови камери“, „обдухване и подгрев на седалките“, „задвижване 4Matic на четирите колела“, „оригинален M пакет“).
${sceneRulesBlock}`;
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

  const preset = params.preset || "dynamic_reel";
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
                .filter((p) => !p.excluded && p.shotTag)
                .map((p) => PHOTO_SHOT_LABELS_BG[p.shotTag as PhotoShotTag])
                .filter(Boolean),
            ),
          ).slice(0, 18);

  const prompt = buildGeminiBulgarianScriptPrompt(
    params.car,
    preset,
    angleBg,
    params.previousHookText,
    params.recognizedInteriorFeaturesBg,
    clipShotLabelsForPrompt,
    params.analyzedClips,
  );

  const models = await resolveGeminiTextModelsForChoice(cleanKey, pref);
  let lastErrorMsg = "Няма отговор от избрания AI модел.";

  for (const model of models.slice(0, 3)) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 28_000);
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

