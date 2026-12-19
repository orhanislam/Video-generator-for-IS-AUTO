/**
 * Strict Europe/Sofia Timezone Utilities for IS AUTO Varna Autopilot Scheduler
 */

export interface SofiaClockInfo {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
  dateYmd: string; // YYYY-MM-DD
  timeHm: string; // HH:MM
  timeHms: string; // HH:MM:SS
  fullBulgarianText: string;
}

export function getSofiaTime(now: Date = new Date()): SofiaClockInfo {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/Sofia",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).formatToParts(now);

  const get = (type: string) => parts.find((p) => p.type === type)?.value || "00";
  const yearStr = get("year");
  const monthStr = get("month");
  const dayStr = get("day");
  const hourStr = get("hour") === "24" ? "00" : get("hour");
  const minuteStr = get("minute");
  const secondStr = get("second");

  const fullBulgarianText = new Intl.DateTimeFormat("bg-BG", {
    timeZone: "Europe/Sofia",
    weekday: "short",
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).format(now);

  return {
    year: Number(yearStr),
    month: Number(monthStr),
    day: Number(dayStr),
    hour: Number(hourStr),
    minute: Number(minuteStr),
    second: Number(secondStr),
    dateYmd: `${yearStr}-${monthStr}-${dayStr}`,
    timeHm: `${hourStr}:${minuteStr}`,
    timeHms: `${hourStr}:${minuteStr}:${secondStr}`,
    fullBulgarianText,
  };
}

export function normalizeScheduleSlots(slots: string[]): string[] {
  const valid: string[] = [];
  for (const raw of slots || []) {
    const m = String(raw || "")
      .trim()
      .match(/^([01]?\d|2[0-3]):([0-5]\d)$/);
    if (m) {
      const hh = m[1].padStart(2, "0");
      const mm = m[2];
      const norm = `${hh}:${mm}`;
      if (!valid.includes(norm)) valid.push(norm);
    }
  }
  return valid.sort();
}

export function getNextSofiaSlotInfo(
  scheduleTimes: string[],
  now: Date = new Date(),
): { slotHm: string; slotKey: string; minutesUntil: number; formattedText: string } | null {
  const slots = normalizeScheduleSlots(scheduleTimes);
  if (slots.length === 0) return null;

  const sofia = getSofiaTime(now);
  const nowMinutes = sofia.hour * 60 + sofia.minute;

  for (const slot of slots) {
    const [hh, mm] = slot.split(":").map(Number);
    const slotMin = hh * 60 + mm;
    if (slotMin > nowMinutes) {
      const diff = slotMin - nowMinutes;
      const hrs = Math.floor(diff / 60);
      const mins = diff % 60;
      const waitTxt = hrs > 0 ? `след ${hrs} ч. и ${mins} мин.` : `след ${mins} мин.`;
      return {
        slotHm: slot,
        slotKey: `${sofia.dateYmd}@${slot}`,
        minutesUntil: diff,
        formattedText: `Днес в ${slot} ч. (${waitTxt})`,
      };
    }
  }

  // Next slot is tomorrow's first slot (use calendar date arithmetic so 25h DST fallback nights never stay on today)
  const tomorrowUtc = new Date(Date.UTC(sofia.year, sofia.month - 1, sofia.day + 1, 12, 0, 0));
  const tomorrowYmd = `${tomorrowUtc.getUTCFullYear()}-${String(tomorrowUtc.getUTCMonth() + 1).padStart(2, "0")}-${String(tomorrowUtc.getUTCDate()).padStart(2, "0")}`;
  const firstSlot = slots[0];
  const [hh, mm] = firstSlot.split(":").map(Number);
  const diff = 24 * 60 - nowMinutes + (hh * 60 + mm);
  const hrs = Math.floor(diff / 60);
  const mins = diff % 60;

  return {
    slotHm: firstSlot,
    slotKey: `${tomorrowYmd}@${firstSlot}`,
    minutesUntil: diff,
    formattedText: `Утре в ${firstSlot} ч. (след ${hrs} ч. и ${mins} мин.)`,
  };
}
