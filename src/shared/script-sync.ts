import type {
  CarListing,
  ClassifiedPhoto,
  PhotoShotTag,
  PhotoZone,
  ScriptSegment,
  WordTiming,
} from "./types.js";
import { calculateCarLeasingQuote } from "./leasing-calculator.js";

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
  "хед-ъп",
  "хед ъп",
  "дистроник",
  "камера",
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

function resolvePreferredShotTagsForClause(clauseText: string, zone: PhotoZone, isFirstSlot: boolean): PhotoShotTag[] {
  const low = clauseText.toLowerCase();
  if (zone === "interior") {
    if (/волан|мултиволан|табло|арматур|километраж|уреди|педали/i.test(low)) {
      return ["int_cockpit", "int_screen_console", "int_front_seats", "int_rear_seats", "int_detail"];
    }
    if (/навигац|екран|дисплей|мултимеди|камера|аудио|озвуч|климат|carplay|android|bluetooth|navi/i.test(low)) {
      return ["int_screen_console", "int_cockpit", "int_front_seats", "int_rear_seats", "int_detail"];
    }
    if (/задн[иа]\s+седалк|втори\s+ред|пътниц|багаж|isofix|изофикс/i.test(low)) {
      return ["int_rear_seats", "int_front_seats", "int_cockpit", "int_detail"];
    }
    if (/седалк|кожа|алкантар|подгрев|обдухван|вентилац|масаж|памет|салон|рекаро/i.test(low)) {
      return ["int_front_seats", "int_cockpit", "int_rear_seats", "int_screen_console", "int_detail"];
    }
    return ["int_cockpit", "int_front_seats", "int_screen_console", "int_rear_seats", "int_detail"];
  }

  if (isFirstSlot) {
    return ["ext_front_hero", "ext_side_profile", "ext_rear", "ext_detail"];
  }
  if (/джант|гуми|фар|лед|ксенон|решетка|спирач|огледал/i.test(low)) {
    return ["ext_detail", "ext_front_hero", "ext_side_profile", "ext_rear"];
  }
  if (/отзад|стопов|багажник|теглич|тониран|задно\s+стъкло/i.test(low)) {
    return ["ext_rear", "ext_side_profile", "ext_front_hero", "ext_detail"];
  }
  if (/профил|силует|линии|купе|дължина|цвят|боя|панорам/i.test(low)) {
    return ["ext_side_profile", "ext_front_hero", "ext_rear", "ext_detail"];
  }
  return ["ext_front_hero", "ext_side_profile", "ext_rear", "ext_detail"];
}

function pickBestPhotoForClause(params: {
  zone: PhotoZone;
  preferredTags: PhotoShotTag[];
  preferredIds: string[];
  pool: ClassifiedPhoto[];
  fallbackPool: ClassifiedPhoto[];
  recentlyUsedIds: string[];
}): ClassifiedPhoto | undefined {
  const { preferredTags, preferredIds, pool, fallbackPool, recentlyUsedIds } = params;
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

    // 1. Sub-shot semantic tag match
    if (p.shotTag) {
      const tagIdx = preferredTags.indexOf(p.shotTag);
      if (tagIdx === 0) score += 50;
      else if (tagIdx === 1) score += 32;
      else if (tagIdx === 2) score += 16;
      else if (tagIdx >= 3) score += 6;
    }

    // 2. Assigned segment priority
    if (preferredSet.has(p.id)) score += 14;

    // 3. Avoid immediate repeats & favor unseen photos
    if (p.id === lastId) score -= 90;
    else if (recentSet.has(p.id)) score -= 35;
    else if (!recentlyUsedIds.includes(p.id)) score += 18;

    // 4. Confidence & natural order tie-breaker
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
 * - Exterior speech clauses ONLY show Exterior photos (preferring hero front, side profile, rear, or wheels/details).
 * - Interior speech clauses ONLY show Interior photos (preferring steering wheel/dashboard, screen/camera, front seats, or rear seats).
 * - Even if a single segment mixes exterior & interior sentences, visuals switch on the exact spoken clause timestamp.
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

    // Split segment into natural spoken clauses using punctuation + minimum visual hold duration
    interface RawClause {
      startSec: number;
      endSec: number;
      text: string;
      zone: PhotoZone;
    }

    const rawClauses: RawClause[] = [];
    if (segWords.length >= 3) {
      let curWords: WordTiming[] = [];
      for (let wi = 0; wi < segWords.length; wi++) {
        const w = segWords[wi];
        curWords.push(w);
        const curDur = curWords[curWords.length - 1].end - curWords[0].start;
        const endsSentence = /[.!?…—–]$/.test(w.word.trim());
        const endsPause = /[,;:]$/.test(w.word.trim()) && curWords.length >= 4 && curDur >= 1.85;
        const isLastWord = wi === segWords.length - 1;

        if (isLastWord || (endsSentence && curDur >= 1.35) || endsPause) {
          const text = curWords.map((cw) => cw.word).join(" ");
          const cStart = rawClauses.length === 0 ? sStart : rawClauses[rawClauses.length - 1].endSec;
          const cEnd = isLastWord
            ? sEnd
            : Math.min(sEnd, (w.end + (segWords[wi + 1]?.start ?? w.end)) * 0.5);
          const clauseZone = detectZoneFromBulgarianText(text, seg.zone);

          // Merge ultra-short trailing clause into previous if same zone
          const prev = rawClauses[rawClauses.length - 1];
          if (
            rawClauses.length > 0 &&
            cEnd - cStart < 1.35 &&
            prev.zone === clauseZone
          ) {
            prev.endSec = cEnd;
            prev.text = `${prev.text} ${text}`;
          } else {
            rawClauses.push({
              startSec: cStart,
              endSec: Math.max(cStart + 0.25, cEnd),
              text,
              zone: clauseZone,
            });
          }
          curWords = [];
        }
      }
    }

    if (rawClauses.length === 0) {
      rawClauses.push({
        startSec: sStart,
        endSec: sEnd,
        text: seg.text,
        zone: seg.zone,
      });
    }

    // Split long clauses (> 4.5s) into 2 rhythmic shots of the same semantic zone
    const balancedClauses: RawClause[] = [];
    for (const c of rawClauses) {
      const dur = c.endSec - c.startSec;
      if (dur >= 4.6) {
        const mid = (c.startSec + c.endSec) * 0.5;
        balancedClauses.push({ ...c, endSec: mid });
        balancedClauses.push({ ...c, startSec: mid });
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
        preferredIds: clause.zone === seg.zone ? assignedForZone : [],
        pool: zonePool,
        fallbackPool,
        recentlyUsedIds: usedIds,
      });

      if (!chosen) continue;
      usedIds.push(chosen.id);

      const slotStart = slots.length > 0 ? slots[slots.length - 1].endSec : sStart;
      const slotEnd = cIdx === balancedClauses.length - 1 ? sEnd : Math.max(slotStart + 0.3, clause.endSec);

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
];

const MUNDANE_EXTRA_FILTER_RX =
  /^външни\s+огледала$|^задна\s+чистачка$|резервоар\s+за\s+гориво|комплект\s+за\s+ремонт\s+на\s+гуми|integrated\s+universal\s+remote|деактивиране\s+на|въздушн[аи]\s+възглавниц|покривало\/ролетна\s+щора/i;

function getExtraConceptKey(cleanText: string): string {
  const low = cleanText.toLowerCase();
  if (/^pdc$|сензори\s+за\s+паркиран/i.test(low)) return "pdc_sensors";
  if (/навигац|^navi$/i.test(low)) return "navigation";
  if (/камера|surround\s+view/i.test(low)) return "camera";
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

function selectSpokenHighlights(items: string[], maxLen: number, maxCount: number): string[] {
  const out: string[] = [];
  const seenConcepts = new Set<string>();
  for (const raw of items) {
    const clean = cleanShortExtra(raw);
    if (clean.length < 3 || clean.length > maxLen) continue;
    if (MUNDANE_EXTRA_FILTER_RX.test(clean)) continue;
    const concept = getExtraConceptKey(clean);
    if (seenConcepts.has(concept)) continue;
    seenConcepts.add(concept);
    out.push(clean);
    if (out.length >= maxCount) break;
  }
  return out;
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

/**
 * Deterministic instant Bulgarian automotive script builder usable both client-side (0ms) and server-side.
 * - Strictly isolates Exterior vs Interior features per segment.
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
  >,
  preset: ScriptStylePreset = "dynamic_reel",
): ScriptSegment[] {
  const { specs } = car;
  const cleanBrandModel =
    specs.make && specs.model
      ? `${specs.make} ${specs.model}`
      : car.title.split("/")[0].trim();

  // Defensively re-categorize both exterior & interior arrays so zero leaks happen even on older cached data
  const cleanCat = categorizeExtras([
    ...(car.exteriorExtras || []),
    ...(car.interiorExtras || []),
  ]);

  const extHighlights = selectSpokenHighlights(cleanCat.exteriorExtras, 42, 4);
  const intHighlights = selectSpokenHighlights(cleanCat.interiorExtras, 46, 5);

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

  // Only include a description highlight in Segment 2 if it genuinely speaks about the interior!
  const interiorDescNote = descHighlights.find(
    (line) =>
      line.length <= 105 && detectZoneFromBulgarianText(line, "exterior") === "interior",
  );
  const extraDescNote = interiorDescNote ? ` ${interiorDescNote}` : "";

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

  const quote = calculateCarLeasingQuote(car);
  const priceSentence = quote.spokenOfferSentence;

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
      label: "Двигател, лизинг (20% + мес. вноска) и ИС АУТО Варна",
      zone: "exterior",
      zoneAutoDetected: true,
      text: seg3Text,
      assignedPhotoIds: [],
    },
  ];

  return assignSynchronizedPhotosToSegments(car, rawSegments);
}
