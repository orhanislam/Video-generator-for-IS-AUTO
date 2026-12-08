import type { PhotoShotTag, PhotoZone } from "./types.js";

export const PHOTO_SHOT_LABELS_BG: Record<PhotoShotTag, string> = {
  ext_front_hero: "Екстериор • Отпред",
  ext_side_profile: "Екстериор • Профил",
  ext_rear: "Екстериор • Отзад",
  ext_wheel: "Екстериор • Джанти",
  ext_headlight: "Екстериор • Фарове",
  ext_mirror: "Екстериор • Огледала",
  ext_roof: "Екстериор • Панорама",
  ext_engine: "Екстериор • Двигател",
  ext_detail: "Екстериор • Детайл",
  int_cockpit: "Интериор • Волан и табло",
  int_screen_console: "Интериор • Мултимедия",
  int_gear_climate: "Интериор • Конзола и скорости",
  int_front_seats: "Интериор • Предни седалки",
  int_rear_seats: "Интериор • Задни седалки",
  int_trunk: "Интериор • Багажник",
  int_detail: "Интериор • Детайли",
};

export function formatShortZoneBadge(
  zone: PhotoZone | "unknown",
  shotTag?: string,
): string {
  switch (shotTag) {
    case "ext_front_hero":
      return "ЕКСТЕРИОР • ОТПРЕД";
    case "ext_side_profile":
      return "ЕКСТЕРИОР • ПРОФИЛ";
    case "ext_rear":
      return "ЕКСТЕРИОР • ОТЗАД";
    case "ext_wheel":
      return "ЕКСТЕРИОР • ДЖАНТИ";
    case "ext_headlight":
      return "ЕКСТЕРИОР • ФАРОВЕ";
    case "ext_mirror":
      return "ЕКСТЕРИОР • ОГЛЕДАЛА";
    case "ext_roof":
      return "ЕКСТЕРИОР • ПАНОРАМА";
    case "ext_engine":
      return "ЕКСТЕРИОР • ДВИГАТЕЛ";
    case "ext_detail":
      return "ЕКСТЕРИОР • ДЕТАЙЛ";
    case "int_cockpit":
      return "ИНТЕРИОР • ТАБЛО";
    case "int_screen_console":
      return "ИНТЕРИОР • МУЛТИМЕДИЯ";
    case "int_gear_climate":
      return "ИНТЕРИОР • КОНЗОЛА";
    case "int_front_seats":
      return "ИНТЕРИОР • САЛОН";
    case "int_rear_seats":
      return "ИНТЕРИОР • СЕДАЛКИ";
    case "int_trunk":
      return "ИНТЕРИОР • БАГАЖНИК";
    case "int_detail":
      return "ИНТЕРИОР • ДЕТАЙЛИ";
    default:
      return zone === "interior" ? "ИНТЕРИОР • САЛОН" : "ЕКСТЕРИОР • ВИЗИЯ";
  }
}

export const SHOT_TAG_SORT_ORDER: Record<PhotoShotTag, number> = {
  ext_front_hero: 0,
  ext_side_profile: 1,
  ext_rear: 2,
  ext_wheel: 3,
  ext_headlight: 4,
  ext_roof: 5,
  ext_mirror: 6,
  ext_engine: 7,
  ext_detail: 8,
  int_cockpit: 10,
  int_screen_console: 11,
  int_gear_climate: 12,
  int_front_seats: 13,
  int_rear_seats: 14,
  int_trunk: 15,
  int_detail: 16,
};

export const DETAIL_CLOSEUP_SHOT_TAGS = new Set<PhotoShotTag>([
  "ext_wheel",
  "ext_headlight",
  "ext_mirror",
  "ext_roof",
  "ext_engine",
  "ext_detail",
  "int_trunk",
  "int_detail",
]);

export interface ClipFeaturePromptDef {
  label: string;
  zone: PhotoZone;
  shotTag: PhotoShotTag;
  reasonBg: string;
}

export const CLIP_EXT_FEATURE_DEFS: ClipFeaturePromptDef[] = [
  {
    label: "front three-quarter exterior view of a whole car showing grille and headlights outdoors",
    zone: "exterior",
    shotTag: "ext_front_hero",
    reasonBg: "CLIP Vision: външен изглед отпред / три четвърти",
  },
  {
    label: "side profile exterior view of a whole car showing doors and silhouette outdoors",
    zone: "exterior",
    shotTag: "ext_side_profile",
    reasonBg: "CLIP Vision: цял страничен профил на автомобила",
  },
  {
    label: "rear three-quarter exterior view of a whole car showing taillights, trunk, and exhaust outdoors",
    zone: "exterior",
    shotTag: "ext_rear",
    reasonBg: "CLIP Vision: външен изглед отзад и стопове",
  },
  {
    label: "close-up exterior photo of a single car alloy wheel rim, tire tread, and brake disc",
    zone: "exterior",
    shotTag: "ext_wheel",
    reasonBg: "CLIP Vision: близък кадър на алуминиева джанта и гума",
  },
  {
    label: "close-up exterior photo of a car headlight lamp cluster",
    zone: "exterior",
    shotTag: "ext_headlight",
    reasonBg: "CLIP Vision: близък кадър на преден фар",
  },
  {
    label: "close-up exterior photo of a car side wing mirror housing and mirror glass",
    zone: "exterior",
    shotTag: "ext_mirror",
    reasonBg: "CLIP Vision: външно странично огледало",
  },
  {
    label: "view of a car panoramic glass sunroof roof",
    zone: "exterior",
    shotTag: "ext_roof",
    reasonBg: "CLIP Vision: панорамен стъклен покрив / шибедах",
  },
  {
    label: "open car hood engine bay showing motor engine block",
    zone: "exterior",
    shotTag: "ext_engine",
    reasonBg: "CLIP Vision: отворен преден капак и двигател",
  },
  {
    label: "exterior view of an open pickup truck cargo bed, tow hitch, or car badge detail",
    zone: "exterior",
    shotTag: "ext_detail",
    reasonBg: "CLIP Vision: външен детайл / каросерия",
  },
];

export const CLIP_INT_FEATURE_DEFS: ClipFeaturePromptDef[] = [
  {
    label: "interior view inside a car cabin showing steering wheel, dashboard, and gauges",
    zone: "interior",
    shotTag: "int_cockpit",
    reasonBg: "CLIP Vision: интериор — волан, табло и уреди",
  },
  {
    label: "close-up interior photo of car infotainment screen, backup camera display, or navigation map",
    zone: "interior",
    shotTag: "int_screen_console",
    reasonBg: "CLIP Vision: интериор — мултимедия, навигация и екран",
  },
  {
    label: "close-up interior photo of car automatic gear shifter lever, climate control buttons, and center console",
    zone: "interior",
    shotTag: "int_gear_climate",
    reasonBg: "CLIP Vision: интериор — скоростен лост, климатроник и конзола",
  },
  {
    label: "car front driver and passenger leather bucket seats and center armrest seen through open front door",
    zone: "interior",
    shotTag: "int_front_seats",
    reasonBg: "CLIP Vision: интериор — предни седалки и салон",
  },
  {
    label: "car back row rear passenger bench seat with three headrests",
    zone: "interior",
    shotTag: "int_rear_seats",
    reasonBg: "CLIP Vision: интериор — задни седалки",
  },
  {
    label: "open car trunk luggage boot cargo compartment or electric tailgate switch",
    zone: "interior",
    shotTag: "int_trunk",
    reasonBg: "CLIP Vision: интериор — багажник и електрическа врата",
  },
  {
    label: "close-up interior photo of car door panel memory seat buttons, speaker grille, window switches, or dashboard trim",
    zone: "interior",
    shotTag: "int_detail",
    reasonBg: "CLIP Vision: интериор — бутони на врата, озвучаване и детайли",
  },
];
