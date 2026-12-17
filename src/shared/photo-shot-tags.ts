import type { PhotoShotTag, PhotoZone } from "./types.js";

export const DEFAULT_IS_AUTO_ADDRESS_BG = "Варна, Бизнес парк сграда Б6";

/**
 * Formats the dealer address for the video HUD strictly in Bulgarian Cyrillic
 * (normalizing any legacy Latin "B6" -> Cyrillic "Б6" and defaulting to "Варна, Бизнес парк сграда Б6").
 */
export function formatBulgarianVideoAddress(rawAddress?: string | null): string {
  const clean = String(rawAddress || "").trim();
  if (!clean) return DEFAULT_IS_AUTO_ADDRESS_BG;
  // Normalize legacy default variations ("гр. Варна, Бизнес Парк Варна, сграда B6" / "Варна B6")
  if (/(?:бизнес\s*парк|варна).*(?:b|б)\s*6/i.test(clean)) {
    return DEFAULT_IS_AUTO_ADDRESS_BG;
  }
  return clean.replace(/\bB6\b/g, "Б6").replace(/сграда\s+B(\d)/gi, "сграда Б$1");
}

export const PHOTO_SHOT_LABELS_BG: Record<PhotoShotTag, string> = {
  ext_front_hero: "Екстериор • Предна част",
  ext_front_34: "Екстериор • Преден 3/4 изглед",
  ext_side_profile: "Екстериор • Страничен профил",
  ext_rear: "Екстериор • Задна част",
  ext_rear_34: "Екстериор • Заден 3/4 изглед",
  ext_wheel: "Екстериор • Алуминиева джанта",
  ext_brakes: "Екстериор • Керамични спирачки / Апарати",
  ext_headlight: "Екстериор • Преден фар",
  ext_taillight: "Екстериор • Заден стоп",
  ext_grille: "Екстериор • Предна решетка",
  ext_mirror: "Екстериор • Странично огледало",
  ext_roof: "Екстериор • Панорамен покрив",
  ext_engine: "Екстериор • Двигател",
  ext_exhaust: "Екстериор • Ауси и дифузьор",
  ext_detail: "Екстериор • Външен детайл",
  int_cockpit: "Интериор • Волан и табло",
  int_gauges: "Интериор • Километраж и уреди",
  int_hud: "Интериор • Head-Up Дисплей",
  int_screen_console: "Интериор • Мултимедия и екран",
  int_camera_screen: "Интериор • 360° Камери и парктроник",
  int_gear_climate: "Интериор • Скоростен лост и конзола",
  int_climate: "Интериор • Климатроник",
  int_front_seats: "Интериор • Предни седалки",
  int_rear_seats: "Интериор • Задни седалки",
  int_door_panel: "Интериор • Врата и бутони",
  int_audio: "Интериор • Премиум озвучаване",
  int_sunroof: "Интериор • Панорама отвътре",
  int_trunk: "Интериор • Багажник",
  int_key_fob: "Интериор • Ключове и документи",
  int_ambient: "Интериор • Амбиентно осветление",
  int_detail: "Интериор • Интериорен детайл",
};

export const VALID_PHOTO_SHOT_TAGS = new Set<PhotoShotTag>(
  Object.keys(PHOTO_SHOT_LABELS_BG) as PhotoShotTag[],
);

export function inferZoneFromShotTag(tag?: PhotoShotTag | string): PhotoZone | null {
  if (!tag) return null;
  if (tag.startsWith("ext_")) return "exterior";
  if (tag.startsWith("int_")) return "interior";
  return null;
}

/**
 * Formats the top-right video HUD badge with maximum precision for what is currently shown on screen.
 * Prioritizes a verified `exactBadgeBg` (from Gemini Vision or manual edit), then maps the granular `shotTag`.
 */
export function formatShortZoneBadge(
  zone: PhotoZone | "unknown",
  shotTag?: string,
  exactBadgeBg?: string,
): string {
  const prefix = zone === "interior" ? "ИНТЕРИОР" : "ЕКСТЕРИОР";

  const rawExact = String(exactBadgeBg || "")
    .replace(/\s+/g, " ")
    .trim();
  if (rawExact.length >= 3) {
    // Strip any leading "Екстериор • " / "Интериор - " so we always render a uniform uppercase badge prefix
    const stripped = rawExact
      .replace(/^(?:екстериор|интериор)\s*[•:\-–—/|]\s*/i, "")
      .replace(/^(?:екстериор|интериор)\s*$/i, "")
      .trim();
    if (stripped.length >= 2) {
      return `${prefix} • ${stripped.toUpperCase()}`;
    }
  }

  switch (shotTag as PhotoShotTag | undefined) {
    case "ext_front_hero":
      return "ЕКСТЕРИОР • ПРЕДНА ЧАСТ";
    case "ext_front_34":
      return "ЕКСТЕРИОР • ПРЕДЕН 3/4 ИЗГЛЕД";
    case "ext_side_profile":
      return "ЕКСТЕРИОР • СТРАНИЧЕН ПРОФИЛ";
    case "ext_rear":
      return "ЕКСТЕРИОР • ЗАДНА ЧАСТ";
    case "ext_rear_34":
      return "ЕКСТЕРИОР • ЗАДЕН 3/4 ИЗГЛЕД";
    case "ext_wheel":
      return "ЕКСТЕРИОР • АЛУМИНИЕВА ДЖАНТА";
    case "ext_brakes":
      return "ЕКСТЕРИОР • СПИРАЧКИ И АПАРАТИ";
    case "ext_headlight":
      return "ЕКСТЕРИОР • ПРЕДЕН ФАР";
    case "ext_taillight":
      return "ЕКСТЕРИОР • ЗАДЕН СТОП";
    case "ext_grille":
      return "ЕКСТЕРИОР • ПРЕДНА РЕШЕТКА";
    case "ext_mirror":
      return "ЕКСТЕРИОР • СТРАНИЧНО ОГЛЕДАЛО";
    case "ext_roof":
      return "ЕКСТЕРИОР • ПАНОРАМЕН ПОКРИВ";
    case "ext_engine":
      return "ЕКСТЕРИОР • ДВИГАТЕЛ";
    case "ext_exhaust":
      return "ЕКСТЕРИОР • АУСПУСИ И ДИФУЗЬОР";
    case "ext_detail":
      return "ЕКСТЕРИОР • ВЪНШЕН ДЕТАЙЛ";
    case "int_cockpit":
      return "ИНТЕРИОР • ВОЛАН И ТАБЛО";
    case "int_gauges":
      return "ИНТЕРИОР • КИЛОМЕТРАЖ И УРЕДИ";
    case "int_hud":
      return "ИНТЕРИОР • HEAD-UP ДИСПЛЕЙ";
    case "int_screen_console":
      return "ИНТЕРИОР • МУЛТИМЕДИЯ И ЕКРАН";
    case "int_camera_screen":
      return "ИНТЕРИОР • 360° КАМЕРА";
    case "int_gear_climate":
      return "ИНТЕРИОР • СКОРОСТЕН ЛОСТ И КОНЗОЛА";
    case "int_climate":
      return "ИНТЕРИОР • КЛИМАТРОНИК";
    case "int_front_seats":
      return "ИНТЕРИОР • ПРЕДНИ СЕДАЛКИ";
    case "int_rear_seats":
      return "ИНТЕРИОР • ЗАДНИ СЕДАЛКИ";
    case "int_door_panel":
      return "ИНТЕРИОР • ВРАТА И БУТОНИ";
    case "int_audio":
      return "ИНТЕРИОР • ПРЕМИУМ ОЗВУЧАВАНЕ";
    case "int_ambient":
      return "ИНТЕРИОР • АМБИЕНТНО ОСВЕТЛЕНИЕ";
    case "int_sunroof":
      return "ИНТЕРИОР • ПАНОРАМА ОТВЪТРЕ";
    case "int_trunk":
      return "ИНТЕРИОР • БАГАЖНИК";
    case "int_key_fob":
      return "ИНТЕРИОР • КЛЮЧОВЕ И ДОКУМЕНТИ";
    case "int_detail":
      return "ИНТЕРИОР • ИНТЕРИОРЕН ДЕТАЙЛ";
    default:
      return zone === "interior" ? "ИНТЕРИОР • САЛОН" : "ЕКСТЕРИОР • ВИЗИЯ";
  }
}

export const SHOT_TAG_SORT_ORDER: Record<PhotoShotTag, number> = {
  ext_front_34: 0,
  ext_front_hero: 1,
  ext_side_profile: 2,
  ext_rear_34: 3,
  ext_rear: 4,
  ext_wheel: 5,
  ext_brakes: 5.5,
  ext_headlight: 6,
  ext_grille: 7,
  ext_taillight: 8,
  ext_roof: 9,
  ext_mirror: 10,
  ext_exhaust: 11,
  ext_engine: 12,
  ext_detail: 13,
  int_cockpit: 20,
  int_gauges: 21,
  int_hud: 22,
  int_screen_console: 23,
  int_camera_screen: 24,
  int_gear_climate: 25,
  int_climate: 26,
  int_front_seats: 27,
  int_rear_seats: 28,
  int_door_panel: 29,
  int_audio: 30,
  int_sunroof: 31,
  int_trunk: 32,
  int_key_fob: 33,
  int_ambient: 33.5,
  int_detail: 34,
};

export const DETAIL_CLOSEUP_SHOT_TAGS = new Set<PhotoShotTag>([
  "ext_wheel",
  "ext_brakes",
  "ext_headlight",
  "ext_taillight",
  "ext_grille",
  "ext_mirror",
  "ext_roof",
  "ext_engine",
  "ext_exhaust",
  "ext_detail",
  "int_gauges",
  "int_hud",
  "int_camera_screen",
  "int_climate",
  "int_door_panel",
  "int_audio",
  "int_ambient",
  "int_sunroof",
  "int_trunk",
  "int_key_fob",
  "int_detail",
]);

export const FULL_EXTERIOR_SHOT_TAGS = new Set<PhotoShotTag>([
  "ext_front_hero",
  "ext_front_34",
  "ext_side_profile",
  "ext_rear",
  "ext_rear_34",
]);

export interface ClipFeaturePromptDef {
  label: string;
  zone: PhotoZone;
  shotTag: PhotoShotTag;
  reasonBg: string;
}

export const CLIP_EXT_FEATURE_DEFS: ClipFeaturePromptDef[] = [
  {
    label: "front three-quarter angled exterior photo of a whole parked car showing front bumper, grille, headlights, and side outdoors",
    zone: "exterior",
    shotTag: "ext_front_34",
    reasonBg: "CLIP Vision: външен преден 3/4 изглед на целия автомобил",
  },
  {
    label: "straight-on front exterior photo of a whole parked car facing directly forward showing grille and both headlights",
    zone: "exterior",
    shotTag: "ext_front_hero",
    reasonBg: "CLIP Vision: външен изглед отпред (фарове и решетка)",
  },
  {
    label: "full side profile exterior photo of a whole parked car seen straight from the left or right side showing both wheels and doors",
    zone: "exterior",
    shotTag: "ext_side_profile",
    reasonBg: "CLIP Vision: цял страничен профил на автомобила",
  },
  {
    label: "rear three-quarter angled exterior photo of a whole parked car showing rear bumper, taillights, trunk, and side outdoors",
    zone: "exterior",
    shotTag: "ext_rear_34",
    reasonBg: "CLIP Vision: външен заден 3/4 изглед и стопове",
  },
  {
    label: "straight-on rear exterior photo of the back of a whole car showing trunk lid, taillights, and rear bumper",
    zone: "exterior",
    shotTag: "ext_rear",
    reasonBg: "CLIP Vision: външен изглед отзад и стопове",
  },
  {
    label: "macro tight close-up photo filling the frame with a single car alloy wheel rim and tire",
    zone: "exterior",
    shotTag: "ext_wheel",
    reasonBg: "CLIP Vision: близък кадър на алуминиева джанта",
  },
  {
    label: "macro tight close-up photo focusing on a car performance brake caliper and drilled carbon-ceramic brake disc rotor behind wheel spokes",
    zone: "exterior",
    shotTag: "ext_brakes",
    reasonBg: "CLIP Vision: близък кадър на керамични спирачки и спирачен апарат",
  },
  {
    label: "macro tight close-up photo filling the frame with a single car LED headlight lamp lens",
    zone: "exterior",
    shotTag: "ext_headlight",
    reasonBg: "CLIP Vision: близък кадър на преден фар",
  },
  {
    label: "macro tight close-up photo filling the frame with a single car rear red taillight lamp",
    zone: "exterior",
    shotTag: "ext_taillight",
    reasonBg: "CLIP Vision: близък кадър на заден стоп",
  },
  {
    label: "macro tight close-up photo filling the frame with a car front radiator grille and emblem badge",
    zone: "exterior",
    shotTag: "ext_grille",
    reasonBg: "CLIP Vision: близък кадър на предна решетка",
  },
  {
    label: "macro tight close-up photo filling the frame with only a car side wing mirror housing",
    zone: "exterior",
    shotTag: "ext_mirror",
    reasonBg: "CLIP Vision: близък кадър на външно странично огледало",
  },
  {
    label: "exterior photo looking down at a car panoramic glass sunroof roof panel",
    zone: "exterior",
    shotTag: "ext_roof",
    reasonBg: "CLIP Vision: панорамен стъклен покрив / шибедах",
  },
  {
    label: "open car hood engine bay compartment showing motor engine block and covers",
    zone: "exterior",
    shotTag: "ext_engine",
    reasonBg: "CLIP Vision: отворен преден капак и двигателен отсек",
  },
  {
    label: "close-up exterior photo of rear car dual exhaust tailpipes and diffuser bumper",
    zone: "exterior",
    shotTag: "ext_exhaust",
    reasonBg: "CLIP Vision: ауспуси и заден дифузьор",
  },
  {
    label: "exterior detail photo of car emblem badge, pickup cargo bed, or tow hitch",
    zone: "exterior",
    shotTag: "ext_detail",
    reasonBg: "CLIP Vision: външен детайл / емблема",
  },
];

export const CLIP_INT_FEATURE_DEFS: ClipFeaturePromptDef[] = [
  {
    label: "wide interior view inside a car cabin showing steering wheel, entire dashboard, and center display",
    zone: "interior",
    shotTag: "int_cockpit",
    reasonBg: "CLIP Vision: интериор — волан и табло",
  },
  {
    label: "close-up interior photo of car digital instrument cluster speedometer odometer mileage gauges behind steering wheel",
    zone: "interior",
    shotTag: "int_gauges",
    reasonBg: "CLIP Vision: интериор — километраж и дигитално табло",
  },
  {
    label: "interior driver point-of-view photo looking through car front windshield above dashboard hood showing glowing Head-Up Display HUD digital speed and navigation projected onto windshield glass",
    zone: "interior",
    shotTag: "int_hud",
    reasonBg: "CLIP Vision: интериор — Head-Up дисплей на предното стъкло",
  },
  {
    label: "close-up interior photo of car infotainment touchscreen display showing navigation map or media menu",
    zone: "interior",
    shotTag: "int_screen_console",
    reasonBg: "CLIP Vision: интериор — мултимедия и екран",
  },
  {
    label: "close-up interior photo of car screen displaying top-down 360 degree surround view bird's-eye car graphic and rear parking camera guidelines",
    zone: "interior",
    shotTag: "int_camera_screen",
    reasonBg: "CLIP Vision: интериор — 360° камера и парктроник",
  },
  {
    label: "close-up interior photo of car automatic gear shifter lever, drive mode selector, and center tunnel console",
    zone: "interior",
    shotTag: "int_gear_climate",
    reasonBg: "CLIP Vision: интериор — скоростен лост и централна конзола",
  },
  {
    label: "close-up interior photo of car dual-zone climate control temperature knobs and air conditioning buttons",
    zone: "interior",
    shotTag: "int_climate",
    reasonBg: "CLIP Vision: интериор — климатроник и управление",
  },
  {
    label: "interior photo looking through open front door at driver and front passenger leather bucket seats and armrest",
    zone: "interior",
    shotTag: "int_front_seats",
    reasonBg: "CLIP Vision: интериор — предни седалки",
  },
  {
    label: "interior photo looking through open rear door at back row passenger rear bench seat with headrests",
    zone: "interior",
    shotTag: "int_rear_seats",
    reasonBg: "CLIP Vision: интериор — задни седалки",
  },
  {
    label: "close-up interior photo of car inner door trim panel with window switches, seat memory buttons, and heated seat controls",
    zone: "interior",
    shotTag: "int_door_panel",
    reasonBg: "CLIP Vision: интериор — кора на врата и бутони",
  },
  {
    label: "close-up interior photo of premium metal car audio speaker grille Burmester Bose Harman Kardon Bowers Wilkins",
    zone: "interior",
    shotTag: "int_audio",
    reasonBg: "CLIP Vision: интериор — премиум озвучаване",
  },
  {
    label: "interior photo of glowing colored LED ambient mood lighting strips along car dashboard and door panels",
    zone: "interior",
    shotTag: "int_ambient",
    reasonBg: "CLIP Vision: интериор — амбиентно осветление",
  },
  {
    label: "interior photo looking upward inside car cabin at panoramic glass sunroof roof sky",
    zone: "interior",
    shotTag: "int_sunroof",
    reasonBg: "CLIP Vision: интериор — панорамен покрив отвътре",
  },
  {
    label: "open car trunk luggage boot cargo compartment floor from behind",
    zone: "interior",
    shotTag: "int_trunk",
    reasonBg: "CLIP Vision: интериор — багажник",
  },
  {
    label: "photo of car key fobs remote keys or service booklet documents",
    zone: "interior",
    shotTag: "int_key_fob",
    reasonBg: "CLIP Vision: ключове и сервизни документи",
  },
  {
    label: "close-up interior photo of car cabin trim detail, illuminated door sill plate, or aluminum pedals",
    zone: "interior",
    shotTag: "int_detail",
    reasonBg: "CLIP Vision: интериорен детайл",
  },
];

export interface GeminiExactPhotoTagItem {
  index: number;
  zone: PhotoZone;
  shotTag: PhotoShotTag;
  exactBadgeBg: string;
  visualDescriptionBg?: string;
  secondaryShotTags?: PhotoShotTag[];
  visibleFeaturesBg?: string[];
}

/**
 * Shared prompt instructing Gemini Vision to inspect a batch of car dealership photos
 * using 2-step grounded visual observation (`visual_description_bg` -> `zone` / `shotTag` / `exactBadgeBg`)
 * plus `secondaryShotTags` & `visibleFeaturesBg` for surgical detail-to-photo synchronization.
 */
export function buildGeminiExactPhotoBatchPrompt(batchCount: number): string {
  return [
    `You are an expert automotive photo editor for IS AUTO Varna (Bulgaria).`,
    `Inspect all ${batchCount} car listing photos attached in exact order (index 0 to ${batchCount - 1}).`,
    `For EACH photo, follow a strict grounded observation process for MAXIMUM ACCURACY:`,
    `1. "visual_description_bg": First describe literally in 4–12 Bulgarian words what occupies the main focus of THIS photo (only what is genuinely visible).`,
    `2. "zone": strictly "exterior" (outside body, wheels, brakes, lights, engine bay, open hood, exterior badges/mirrors) OR "interior" (inside cabin, dashboard, seats, steering wheel, screens, Head-Up display, 360 camera screen, ambient LED strips, door panels, open trunk interior, sunroof from inside, keys/documents).`,
    `3. "shotTag": choose the SINGLE MOST ACCURATE primary tag from this exact list:`,
    `   Exterior: ext_front_hero, ext_front_34, ext_side_profile, ext_rear, ext_rear_34, ext_wheel, ext_brakes, ext_headlight, ext_taillight, ext_grille, ext_mirror, ext_roof, ext_engine, ext_exhaust, ext_detail`,
    `   Interior: int_cockpit, int_gauges, int_hud, int_screen_console, int_camera_screen, int_gear_climate, int_climate, int_front_seats, int_rear_seats, int_door_panel, int_audio, int_ambient, int_sunroof, int_trunk, int_key_fob, int_detail`,
    `4. "exactBadgeBg": a crisp, ultra-accurate 2-4 word Bulgarian label describing EXACTLY what the viewer sees in THIS specific photo right now (without repeating "Екстериор"/"Интериор").`,
    `5. "secondaryShotTags": array of 0-4 ADDITIONAL tags from the exact list above for other automotive details that are CLEARLY and PROMINENTLY visible in this same photo (e.g. a cockpit shot showing digital cluster + screen + ambient LEDs -> ["int_gauges", "int_screen_console", "int_ambient"]; a wheel close-up clearly showing ceramic brake caliper -> ["ext_brakes"]; a door panel clearly showing Burmester speaker -> ["int_audio"]). Leave empty [] if only the primary subject is shown.`,
    `6. "visibleFeaturesBg": array of 0-6 short Bulgarian phrases for SPECIFIC visible extras/details in THIS photo (only what you truly see, e.g. ["озвучаване Burmester", "амбиентно осветление", "памет на седалките", "матрични LED фарове", "керамични спирачки", "360° камера", "Head-Up дисплей", "панорамен покрив", "кожени седалки"]).`,
    `CRITICAL ACCURACY RULES:`,
    `- NEVER label a whole-car exterior shot as "ext_mirror", "ext_wheel", "ext_brakes", "ext_headlight", or "ext_grille" just because that part is visible on the car! Only use detail tags as primary "shotTag" when the detail fills most of the frame as a close-up (you may still list prominent parts like headlights/grille/roof in "secondaryShotTags" ONLY if clearly prominent).`,
    `- Distinguish front vs rear accurately: "Преден 3/4 изглед", "Предна част", "Страничен профил", "Заден 3/4 изглед", "Задна част и стопове".`,
    `- Distinguish exterior details with surgical precision:`,
    `  * Close-up focusing on brake caliper / carbon-ceramic perforated brake disc (PCCB / AMG / BMW M / Audi RS ceramic or sport caliper) -> ext_brakes ("Керамични спирачки" if carbon-ceramic/gold/yellow/drilled ceramic rotor, else "Спирачки и апарати")`,
    `  * Close-up of alloy wheel rim & tire -> ext_wheel ("Алуминиева джанта")`,
    `  * Close-up of front headlight -> ext_headlight ("Преден фар")`,
    `  * Close-up of front grille / emblem -> ext_grille ("Предна решетка")`,
    `  * Close-up of rear taillight -> ext_taillight ("Заден стоп")`,
    `  * Close-up of exhaust pipes / diffuser -> ext_exhaust ("Ауспуси и дифузьор")`,
    `- Distinguish interior views with surgical precision:`,
    `  * Steering wheel + dashboard wide view -> int_cockpit ("Волан и табло")`,
    `  * Speedometer / digital cluster / odometer close-up -> int_gauges ("Дигитален километраж" or "Километраж и уреди")`,
    `  * Head-Up Display (HUD) digital speed/navigation projected on windshield glass above dashboard -> int_hud ("Head-Up дисплей")`,
    `  * Infotainment screen / navigation -> int_screen_console ("Мултимедия и навигация" or "Централен екран")`,
    `  * Parking camera / 360 surround bird's-eye camera on screen -> int_camera_screen ("360° Камера" or "Камера за заден ход")`,
    `  * Gear shifter / center console / drive modes -> int_gear_climate ("Скоростен лост и конзола")`,
    `  * Climate control panel (front or rear) -> int_climate ("Климатроник" or "Заден климатроник")`,
    `  * Front driver/passenger seats (steering wheel/dash adjacent) -> int_front_seats ("Предни седалки" or "Предни кожени седалки")`,
    `  * Rear back-row passenger bench seats (no steering wheel) -> int_rear_seats ("Задни седалки")`,
    `  * Inner door panel / window & memory seat buttons -> int_door_panel ("Врата и бутони памет" or "Кора на врата")`,
    `  * Premium speaker grille (Burmester/Bose/Harman/Bowers/Meridian/B&O) -> int_audio ("Озвучаване Burmester" etc. ONLY if brand logo is clearly legible, else "Премиум озвучаване")`,
    `  * Glowing colored ambient LED light strips / mood lighting in the cabin (dashboard, doors, footwells) -> int_ambient ("Амбиентно осветление")`,
    `  * Panoramic glass roof seen from inside -> int_sunroof ("Панорамен покрив")`,
    `  * Open trunk / cargo boot -> int_trunk ("Багажник")`,
    `  * Car keys / documents -> int_key_fob ("Ключове и документи")`,
    `  * Engine bay with hood open -> ext_engine ("Двигателен отсек")`,
    `Return STRICT JSON array of ${batchCount} objects: [{"index":0,"visual_description_bg":"Външен преден три-четвърти кадър на целия автомобил","zone":"exterior","shotTag":"ext_front_34","exactBadgeBg":"Преден 3/4 изглед","secondaryShotTags":["ext_headlight","ext_grille"],"visibleFeaturesBg":["LED фарове","алуминиеви джанти"]}, ...]`,
  ].join("\n");
}

/**
 * Parses and sanitizes Gemini Vision JSON output into validated per-photo classifications.
 */
export function parseGeminiExactPhotoBatchResponse(
  rawText: string,
  expectedCount: number,
): GeminiExactPhotoTagItem[] {
  const cleaned = String(rawText || "")
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();
  if (!cleaned) return [];

  let parsed: unknown;
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    const arrMatch = cleaned.match(/\[[\s\S]*\]/);
    if (!arrMatch) return [];
    try {
      parsed = JSON.parse(arrMatch[0]);
    } catch {
      return [];
    }
  }

  const list = Array.isArray(parsed)
    ? parsed
    : Array.isArray((parsed as any)?.items)
      ? (parsed as any).items
      : Array.isArray((parsed as any)?.photos)
        ? (parsed as any).photos
        : [];

  const results: GeminiExactPhotoTagItem[] = [];
  for (let i = 0; i < list.length; i++) {
    const item = list[i];
    if (!item || typeof item !== "object") continue;
    const idx =
      typeof item.index === "number" && item.index >= 0 && item.index < expectedCount
        ? Math.floor(item.index)
        : i;
    if (idx < 0 || idx >= expectedCount) continue;

    const rawTag = String(item.shotTag || "").trim() as PhotoShotTag;
    const rawZone: PhotoZone =
      item.zone === "interior" || item.zone === "exterior"
        ? item.zone
        : inferZoneFromShotTag(rawTag) || "exterior";

    let shotTag: PhotoShotTag = VALID_PHOTO_SHOT_TAGS.has(rawTag)
      ? rawTag
      : rawZone === "interior"
        ? "int_detail"
        : "ext_detail";

    // Keep zone and shotTag strictly coherent
    const inferred = inferZoneFromShotTag(shotTag);
    const zone: PhotoZone = inferred || rawZone;
    if (zone === "exterior" && shotTag.startsWith("int_")) shotTag = "ext_detail";
    if (zone === "interior" && shotTag.startsWith("ext_")) shotTag = "int_detail";

    const rawBadge = String(item.exactBadgeBg || "")
      .replace(/[\r\n]+/g, " ")
      .replace(/\s+/g, " ")
      .replace(/^(?:екстериор|интериор)\s*[•:\-–—/|]\s*/i, "")
      .trim()
      .slice(0, 42);

    const exactBadgeBg = formatShortZoneBadge(zone, shotTag, rawBadge);
    const rawDesc = String(item.visual_description_bg ?? item.visualDescriptionBg ?? "")
      .replace(/[\r\n]+/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 140);

    const rawSecTags = Array.isArray(item.secondaryShotTags ?? item.secondary_shot_tags)
      ? (item.secondaryShotTags ?? item.secondary_shot_tags)
      : [];
    const secondaryShotTags: PhotoShotTag[] = [];
    for (const st of rawSecTags) {
      const candidate = String(st || "").trim() as PhotoShotTag;
      if (
        VALID_PHOTO_SHOT_TAGS.has(candidate) &&
        candidate !== shotTag &&
        !secondaryShotTags.includes(candidate)
      ) {
        secondaryShotTags.push(candidate);
        if (secondaryShotTags.length >= 4) break;
      }
    }

    const rawFeatures = Array.isArray(item.visibleFeaturesBg ?? item.visible_features_bg)
      ? (item.visibleFeaturesBg ?? item.visible_features_bg)
      : [];
    const visibleFeaturesBg: string[] = [];
    for (const vf of rawFeatures) {
      const cleanVf = String(vf || "")
        .replace(/[\r\n]+/g, " ")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 56);
      if (cleanVf.length >= 3 && !visibleFeaturesBg.includes(cleanVf)) {
        visibleFeaturesBg.push(cleanVf);
        if (visibleFeaturesBg.length >= 6) break;
      }
    }

    results.push({
      index: idx,
      zone,
      shotTag,
      exactBadgeBg,
      ...(rawDesc ? { visualDescriptionBg: rawDesc } : {}),
      ...(secondaryShotTags.length > 0 ? { secondaryShotTags } : {}),
      ...(visibleFeaturesBg.length > 0 ? { visibleFeaturesBg } : {}),
    });
  }

  return results;
}
