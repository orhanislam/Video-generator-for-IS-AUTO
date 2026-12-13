import type {
  CarListing,
  ClassifiedPhoto,
  PhotoShotTag,
  PhotoZone,
  ScriptSegment,
  WordTiming,
} from "./types.js";
import { calculateCarLeasingQuote } from "./leasing-calculator.js";
import { DETAIL_CLOSEUP_SHOT_TAGS } from "./photo-shot-tags.js";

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
  "фарове",
  "стопове",
  "решетка",
  "броня",
  "спойлер",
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
  /фаров|\bled\b|matrix|ксенон|xenon|биксенон|лазер|laser|стоп|дневни\s+светлини|leaving\s+home|coming\s+home|светлини\s+при\s+изход|джант|алуминиев|гуми|tyres|runflat|панорам|шибедах|спойлер|теглич|ремарке|парктроник|\bpdc\b|сензори\s+за\s+паркиран|4x4|4matic|xdrive|quattro|4motion|awd|\bamg\b|m[\s\-]*pack|mpack|m[\s\-]*sport|opc|s[\-\s]?line|competition|нощен\s+пакет|керамик|окачван|suspension|airmatic|pasm|металик|метален|перлен|боя|shadow\s+line|преден\s+капак|резервоар|цифрово\s+осветление/i;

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
    const clean = String(raw || "").trim();
    if (clean.length < 3 || FRAGMENT_OR_NOISE_EXTRA_RX.test(clean)) continue;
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
  if (/джант|гуми|runflat|цола|спирачн|керамик/i.test(low)) {
    return {
      featureKey: "wheels",
      zone: "exterior",
      preferredTags: ["ext_wheel", "ext_side_profile", "ext_front_34", "ext_front_hero"],
    };
  }
  if (
    /фаров|\bled\b|лед\s+(?:фар|светл)|matrix|матричн|ксенон|xenon|биксенон|лазерн|дневни\s+светлини|цифрово\s+осветление|решетка/i.test(
      low,
    )
  ) {
    return {
      featureKey: "headlights",
      zone: "exterior",
      preferredTags: ["ext_headlight", "ext_grille", "ext_front_hero", "ext_front_34"],
    };
  }
  if (
    !/обратно\s+виждане|вътрешно/i.test(low) &&
    /(?:външн[ио]|сгъваеми|асферично)[^.!?,;]*огледал|външни\s+огледала|мъртва\s+зона|blind\s*spot|side\s*ass/i.test(
      low,
    )
  ) {
    return {
      featureKey: "mirrors",
      zone: "exterior",
      preferredTags: ["ext_mirror", "ext_front_34", "ext_side_profile", "ext_front_hero"],
    };
  }
  if (/панорам|шибедах|стъклен\s+покрив/i.test(low)) {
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
  if (/под\s+капака|двигател|конски\s+сили|турбо|кубика/i.test(low)) {
    return {
      featureKey: "engine",
      zone: "exterior",
      preferredTags: ["ext_engine", "ext_front_34", "ext_front_hero", "ext_side_profile"],
    };
  }
  if (
    !/камер[аи]|360|surround/i.test(low) &&
    /отзад|стопов|спойлер|теглич|ремарке|ауспух|ауспуси|дифузьор|тониран|задно\s+стъкло|сензори\s+за\s+паркиран|парктроник|\bpdc\b/i.test(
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
    /профил|силует|линии|окачван|suspension|airmatic|pasm|4x4|4matic|xdrive|quattro|4motion|shadow\s+line|нощен\s+пакет|m\s+пакет|mpack/i.test(
      low,
    )
  ) {
    return {
      featureKey: "side_profile",
      zone: "exterior",
      preferredTags: ["ext_side_profile", "ext_front_34", "ext_rear_34", "ext_front_hero"],
    };
  }

  // Interior specific visual features (ordered most-specific first so Head-Up & 360° Cameras win deterministically!)
  if (
    /head[\-\s]?up|\bhud\b|хед[\-\s]?ъп|проекци\w*\s+на\s+(?:предното\s+)?стъкло/i.test(low)
  ) {
    return {
      featureKey: "head_up",
      zone: "interior",
      preferredTags: ["int_hud", "int_gauges", "int_cockpit", "int_screen_console"],
    };
  }
  if (
    /360|триста\s+и\s+шестдесет|камер[аи]|surround\s*view|bird'?s?[\-\s]*eye/i.test(low)
  ) {
    return {
      featureKey: "camera_screen",
      zone: "interior",
      preferredTags: ["int_camera_screen", "int_screen_console", "int_cockpit", "int_gear_climate"],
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
    /навигац|\bnavi\b|мултимеди|екран|дисплей|carplay|android|app[\-\s]?connect|bluetooth|радио|\bdab\b/i.test(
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
    /скоростна\s+кутия|скоростен\s+лост|автоматична\s+кутия|\bdsg\b|tiptronic|старт[\s\/\-]*стоп|безключов|keyless/i.test(
      low,
    )
  ) {
    return {
      featureKey: "gear_climate",
      zone: "interior",
      preferredTags: ["int_gear_climate", "int_climate", "int_screen_console", "int_cockpit"],
    };
  }
  if (/задн[иа]\s+седалк|втори\s+ред|isofix|изофикс|задна.*щора/i.test(low)) {
    return {
      featureKey: "rear_seats",
      zone: "interior",
      preferredTags: ["int_rear_seats", "int_front_seats", "int_door_panel", "int_cockpit"],
    };
  }
  if (
    /седалк|кожа|кожен|алкантар|велур|подгрев|отопляем|обдухван|вентилац|масаж|лумбал|памет|\bmemory\b|рекаро|стелки|салон/i.test(
      low,
    )
  ) {
    return {
      featureKey: "front_seats",
      zone: "interior",
      preferredTags: ["int_front_seats", "int_door_panel", "int_rear_seats", "int_cockpit"],
    };
  }
  if (
    /озвуч|аудио|burmester|bose|harman|bowers|meridian|bang|infinity|амбиент|осветени\s+прагове/i.test(
      low,
    )
  ) {
    return {
      featureKey: "door_audio_memory",
      zone: "interior",
      preferredTags: ["int_audio", "int_door_panel", "int_detail", "int_front_seats"],
    };
  }
  if (/багажник|багажно/i.test(low)) {
    return {
      featureKey: "trunk",
      zone: "interior",
      preferredTags: ["int_trunk", "ext_rear", "ext_rear_34", "int_rear_seats"],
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
  hasSpecificFeature: boolean;
  preferredIds: string[];
  pool: ClassifiedPhoto[];
  fallbackPool: ClassifiedPhoto[];
  recentlyUsedIds: string[];
}): ClassifiedPhoto | undefined {
  const { preferredTags, hasSpecificFeature, preferredIds, pool, fallbackPool, recentlyUsedIds } =
    params;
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
      // Strong deterministic lock onto the matching spoken feature's exact photo
      const primaryTag = preferredTags[0];
      const secondaryTag = preferredTags[1];
      if (p.shotTag === primaryTag) score += 145;
      else if (secondaryTag && p.shotTag === secondaryTag) score += 48;
      else if (preferredTags[2] && p.shotTag === preferredTags[2]) score += 20;

      score += (p.featureScores?.[primaryTag] ?? 0) * 95;
      if (secondaryTag) {
        score += (p.featureScores?.[secondaryTag] ?? 0) * 28;
      }

      if (preferredSet.has(p.id)) score += 10;

      if (p.id === lastId && searchPool.length > 1) score -= 180;
      else if (recentSet.has(p.id)) score -= 24;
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
 * - Splits at comma and sentence boundaries so speaking a specific feature ("алуминиеви джанти", "волан", "камера", etc.)
 *   immediately triggers its matching CLIP photo shot.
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

    // Split conjunction-joined multi-feature phrases (e.g. "360-градусови камери и Head-Up дисплей")
    // right at the spoken conjunction timestamp when left & right describe DISTINCT visual features!
    const splitConjunctionChunk = (chunk: RawClause): RawClause[] => {
      if (chunk.words.length < 3) return [chunk];
      for (let k = 1; k < chunk.words.length - 1; k++) {
        const cleanTok = chunk.words[k].word.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "").toLowerCase();
        if (cleanTok === "и" || cleanTok === "плюс" || cleanTok === "както" || cleanTok === "също") {
          // Avoid splitting numeric phrases like "триста и шестдесет"
          const prevClean = chunk.words[k - 1].word.replace(/[^\p{L}\p{N}]/gu, "").toLowerCase();
          if (/^(?:сто|двеста|триста|четиристотин|петстотин|хиляда|хиляди|\d+)$/iu.test(prevClean)) {
            continue;
          }
          const leftWords = chunk.words.slice(0, k);
          const rightWords = chunk.words.slice(k);
          const leftText = leftWords.map((w) => w.word).join(" ");
          const rightText = rightWords.map((w) => w.word).join(" ");
          const leftFeat = detectVisualFeatureFromText(leftText, chunk.zone);
          const rightFeat = detectVisualFeatureFromText(rightText, leftFeat.zone);
          if (
            leftFeat.featureKey !== null &&
            rightFeat.featureKey !== null &&
            leftFeat.featureKey !== rightFeat.featureKey
          ) {
            const splitT = Math.max(
              chunk.startSec + 0.22,
              Math.min(
                chunk.endSec - 0.22,
                (chunk.words[k - 1].end + chunk.words[k].start) * 0.5,
              ),
            );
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

    // Smart merge: coalesce short un-featured intro phrases forward & keep distinct features separate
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
        chunk.endSec - prev.startSec <= 4.2;

      const shortNeutralTrailing =
        prev !== undefined &&
        chunk.feat.featureKey === null &&
        dur < 1.15 &&
        prev.zone === chunk.zone;

      const tinyDistinctFeature =
        prev !== undefined &&
        chunk.feat.featureKey !== null &&
        chunk.feat.featureKey !== prev.feat.featureKey &&
        dur < 0.72 &&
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

const ENGLISH_TO_BG_EXTRA_MAP: Array<[RegExp, string]> = [
  [/^adaptive\s+suspension$/i, "адаптивно окачване"],
  [/^xenon\s+light$/i, "ксенонови фарове"],
  [/^high\s+gloss\s+shadow\s+line$/i, "Shadow Line пакет"],
  [/^tyres\s+with\s+runflat\s+properties$/i, "Runflat гуми"],
  [/^sport\s+automatic\s+gearbox$/i, "спортна автоматична кутия"],
  [/^reversing\s+camera$/i, "камера за заден ход"],
  [/^floor\s+mats\s+velours$/i, "велурени стелки"],
  [/^lumbar\s+support,?\s*driver\s+and\s+passenger$/i, "лумбална опора"],
  [/^automatic\s+air\s+conditioning$/i, "автоматичен климатроник"],
  [/^ambient\s+interior\s+light$/i, "амбиентно осветление"],
  [/^sun-blind,?\s*rear$/i, "задна слънцезащитна щора"],
  [/^memory$/i, "памет на седалките"],
  [/^side\s*ass\.?$/i, "асистент за мъртва зона"],
  [/^side\s*assist$/i, "асистент за мъртва зона"],
  [/^virtual$/i, "дигитално табло"],
  [/^navi$/i, "навигационна система"],
  [/^m\s*pack$/i, "оригинален M пакет"],
  [/^mpack$/i, "оригинален M пакет"],
  [/^m\s+leather\s+steering\s+wheel$/i, "спортен кожен M волан"],
  [/^surround\s+view$/i, "360-градусови камери"],
  [/^(?:360\s*°?\s*(?:camera|cameras|view|кам\w*)|камера\s*360\s*°?)$/i, "360-градусови камери"],
  [/^(?:head[\-\s]?up(?:\s+display)?|hud)$/i, "Head-Up дисплей"],
];

const MUNDANE_EXTRA_FILTER_RX =
  /^външни\s+огледала$|^задна\s+чистачка$|резервоар\s+за\s+гориво|комплект\s+за\s+ремонт\s+на\s+гуми|integrated\s+universal\s+remote|деактивиране\s+на|въздушн[аи]\s+възглавниц|покривало\/ролетна\s+щора/i;

function getExtraConceptKey(cleanText: string): string {
  const low = cleanText.toLowerCase();
  if (/^pdc$|сензори\s+за\s+паркиран/i.test(low)) return "pdc_sensors";
  if (/навигац|^navi$/i.test(low)) return "navigation";
  if (/head[\-\s]?up|\bhud\b|хед[\-\s]?ъп|проекци/i.test(low)) return "head_up_display";
  if (/камер[аи]|surround\s+view|360/i.test(low)) return "camera";
  if (/амбиент/i.test(low)) return "ambient_light";
  if (/мултиволан|контроли\s+на\s+волана/i.test(low)) return "mf_steering";
  return low;
}

function cleanShortExtra(extra: string): string {
  let clean = extra
    .replace(/\([^)]*\)/g, "")
    .replace(/\s+/g, " ")
    .replace(/[.,;]+$/, "")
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
    const clean = cleanShortExtra(items[i]);
    if (clean.length < 3 || clean.length > maxLen) continue;
    if (MUNDANE_EXTRA_FILTER_RX.test(clean)) continue;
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
        !/^[A-Z0-9]{2,5}\s+/i.test(l),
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
  > & { id?: string },
  preset: ScriptStylePreset = "dynamic_reel",
  options?: ScriptVariationOptions,
): { segments: ScriptSegment[]; hookMeta: ScriptHookMeta } {
  const { specs } = car;
  const cleanBrandModel =
    specs.make && specs.model
      ? `${specs.make} ${specs.model}`
      : car.title.split("/")[0].trim();

  const quote = calculateCarLeasingQuote(car);

  const isRandomized = Boolean(options?.randomize || options?.variantSeed !== undefined);
  const seed =
    options?.variantSeed !== undefined
      ? typeof options.variantSeed === "number"
        ? options.variantSeed >>> 0
        : hashStringToUint32(String(options.variantSeed))
      : options?.randomize
        ? ((Date.now() ^ Math.floor(Math.random() * 0xffffffff)) >>> 0)
        : hashStringToUint32(`${car.id || car.title}::${preset}`);

  const rng = makeSeededRng(seed);

  // Defensively re-categorize both exterior & interior arrays so zero leaks happen even on older cached data
  const cleanCat = categorizeExtras([
    ...(car.exteriorExtras || []),
    ...(car.interiorExtras || []),
  ]);

  const availableTags = new Set<PhotoShotTag>(
    (car.photos || [])
      .filter((p) => !p.excluded && p.shotTag)
      .map((p) => p.shotTag as PhotoShotTag),
  );

  let extHighlights = selectSpokenHighlights(
    cleanCat.exteriorExtras,
    42,
    5,
    availableTags,
    "exterior",
  );
  if (
    availableTags.has("ext_wheel") &&
    !extHighlights.some((h) => /джант|гуми/i.test(h))
  ) {
    extHighlights = ["алуминиеви джанти", ...extHighlights].slice(0, 5);
  }
  const intHighlightsRaw = selectSpokenHighlights(
    cleanCat.interiorExtras,
    46,
    6,
    availableTags,
    "interior",
  );

  extHighlights = rotateHighlightsWithSeed(extHighlights, rng, isRandomized);
  const intHighlights = rotateHighlightsWithSeed(intHighlightsRaw, rng, isRandomized);

  const descHighlights = extractDescriptionHighlights(car.description);

  const colorPhrase = specs.color ? ` в елегантен цвят ${specs.color.toLowerCase()}` : "";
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
  const extPackPhrase =
    extHighlights.length > 0 ? extBridgeFn(extHighlights.slice(0, 3).join(", ")) : extFallback;

  const seg1Text = `${chosenHook.render(hookCtx)}${extPackPhrase}`;

  const defaultIntFallback =
    "комфортен салон, мултифункционален волан, климатроник и богата мултимедийна система";
  const intListPhrase =
    intHighlights.length > 0 ? intHighlights.slice(0, 4).join(", ") : defaultIntFallback;

  // Only include a description highlight in Segment 2 if it genuinely speaks about the interior!
  const interiorDescNote = descHighlights.find(
    (line) =>
      line.length <= 105 && detectZoneFromBulgarianText(line, "exterior") === "interior",
  );
  const extraDescNote = interiorDescNote ? ` ${interiorDescNote}` : "";

  const intOpeningFn =
    INTERIOR_OPENING_TEMPLATES[Math.floor(rng() * INTERIOR_OPENING_TEMPLATES.length)];
  const seg2Text = `${intOpeningFn(intListPhrase)}${extraDescNote}`.trim();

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

  const seg3Text = `${specsSentence} ${priceSentence} ${ctaSentence}`;

  const rawSegments: ScriptSegment[] = [
    {
      id: "seg_ext_hook",
      order: 0,
      label: `Външна визия и Hook (${chosenHook.labelBg})`,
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
      label: "Двигател, лизинг (20% + мес. вноска) и ИС АУТО Варна",
      zone: "exterior",
      zoneAutoDetected: true,
      text: seg3Text,
      assignedPhotoIds: [],
    },
  ];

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
  > & { id?: string },
  preset: ScriptStylePreset = "dynamic_reel",
  options?: ScriptVariationOptions,
): ScriptSegment[] {
  return buildBulgarianScriptWithMeta(car, preset, options).segments;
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
  >,
  preset: ScriptStylePreset,
  angleBg: string,
  previousHookText?: string,
): string {
  const quote = calculateCarLeasingQuote(car);
  const cleanCat = categorizeExtras([
    ...(car.exteriorExtras || []),
    ...(car.interiorExtras || []),
  ]);
  const avoidClause = previousHookText?.trim()
    ? `\nЗАБРАНА ЗА ПОВТОРЕНИЕ: Предишният вариант започваше с „${previousHookText.trim().slice(0, 140)}“. Напиши ИЗЦЯЛО НОВ, свеж и различен начален Hook с различно първо изречение!`
    : "";

  return `Ти си професионален копирайтър за вирусни видео реклами (TikTok/Reels/Shorts) на Автокъща IS AUTO Варна.
Напиши кратък, въздействащ рекламен сценарий на естествен, жив български език (общо 50-75 думи, около 20-26 секунди) САМО по реалните данни на автомобила:
Заглавие: ${car.title}
Цена: ${quote.priceBadgeText} (${quote.vatStatusLabel})
Лизинг (по официалния калкулатор IS AUTO, 60 мес.): 20% първоначална вноска: ${quote.downPaymentValueText} | Месечна вноска: ${quote.monthlyValueText}
Година: ${car.specs.year || ""}, Гориво: ${car.specs.fuel}, Мощност: ${car.specs.powerHp || ""} к.с., Скоростна кутия: ${car.specs.transmission}, Пробег: ${car.specs.mileageKm || ""} км, Цвят: ${car.specs.color}
Външни екстри: ${cleanCat.exteriorExtras.join(", ")}
Вътрешни екстри: ${cleanCat.interiorExtras.join(", ")}
Описание: ${car.description.slice(0, 700)}
Стил: ${preset}
ЗАДЪЛЖИТЕЛЕН УНИКАЛЕН HOOK ЪГЪЛ ЗА ТОЗИ ВАРИАНТ: ${angleBg}${avoidClause}

Върни САМО валиден JSON масив от 3 обекта със следната структура:
[
  { "label": "Външна визия и Hook", "zone": "exterior", "text": "..." },
  { "label": "Интериор и екстри вътре", "zone": "interior", "text": "..." },
  { "label": "Двигател, лизинг и ИС АУТО Варна", "zone": "exterior", "text": "..." }
]
Правила:
1) Първото изречение в сцена 1 трябва да е силен, различен TikTok/Reels hook по зададения ъгъл.
2) Когато zone е "exterior", говори САМО за външната част, двигателя, цената/лизинга (спомени 20% първоначална вноска ${quote.downPaymentValueText} и месечна вноска ${quote.monthlyValueText}) и Автокъща ИС АУТО Варна, Бизнес Парк, сграда Б 6.
3) Когато zone е "interior", говори САМО за салона и екстрите вътре (започни с „вътре в салона“ или „в интериора“).`;
}
