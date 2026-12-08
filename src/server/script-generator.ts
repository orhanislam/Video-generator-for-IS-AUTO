import type { CarListing, ScriptSegment } from "../shared/types.js";
import { resolveLatestGeminiModels } from "../shared/gemini-model-resolver.js";
import { calculateCarLeasingQuote } from "../shared/leasing-calculator.js";
import {
  assignSynchronizedPhotosToSegments,
  buildClauseSyncedShotTimeline,
  buildDeterministicBulgarianScript,
  categorizeExtras,
  detectZoneFromBulgarianText,
  type ScriptStylePreset,
} from "../shared/script-sync.js";

export {
  assignSynchronizedPhotosToSegments,
  buildClauseSyncedShotTimeline,
  buildDeterministicBulgarianScript,
  categorizeExtras,
  detectZoneFromBulgarianText,
  type ScriptStylePreset,
};

export async function generateSynchronizedBulgarianScript(
  car: CarListing,
  options?: {
    preset?: ScriptStylePreset;
    geminiApiKey?: string;
  },
): Promise<ScriptSegment[]> {
  const preset = options?.preset || "dynamic_reel";

  if (options?.geminiApiKey && options.geminiApiKey.trim().length > 10) {
    try {
      const llmSegments = await tryGenerateScriptWithGemini(car, preset, options.geminiApiKey.trim());
      if (llmSegments && llmSegments.length >= 3) {
        return assignSynchronizedPhotosToSegments(car, llmSegments);
      }
    } catch {
      // Fallback deterministically
    }
  }

  return buildDeterministicBulgarianScript(car, preset);
}

async function tryGenerateScriptWithGemini(
  car: CarListing,
  preset: ScriptStylePreset,
  apiKey: string,
): Promise<ScriptSegment[] | null> {
  const quote = calculateCarLeasingQuote(car);
  const cleanCat = categorizeExtras([
    ...(car.exteriorExtras || []),
    ...(car.interiorExtras || []),
  ]);
  const prompt = `Ти си професионален копирайтър за видео реклами (TikTok/Reels/Shorts) на Автокъща IS AUTO Варна.
Напиши кратък, въздействащ рекламен сценарий на естествен български език (общо 45-70 думи, около 18-24 секунди) САМО по реалните данни на автомобила:
Заглавие: ${car.title}
Цена: ${quote.priceBadgeText} (${quote.vatStatusLabel})
Лизинг (по официалния калкулатор IS AUTO, 60 мес.): 20% първоначална вноска: ${quote.downPaymentValueText} | Месечна вноска: ${quote.monthlyValueText}
Година: ${car.specs.year || ""}, Гориво: ${car.specs.fuel}, Мощност: ${car.specs.powerHp || ""} к.с., Скоростна кутия: ${car.specs.transmission}, Пробег: ${car.specs.mileageKm || ""} км, Цвят: ${car.specs.color}
Външни екстри: ${cleanCat.exteriorExtras.join(", ")}
Вътрешни екстри: ${cleanCat.interiorExtras.join(", ")}
Описание: ${car.description.slice(0, 700)}
Стил: ${preset}

Върни САМО валиден JSON масив от 3 или 4 обекта със следната структура:
[
  { "label": "Външна визия", "zone": "exterior", "text": "..." },
  { "label": "Интериор и екстри вътре", "zone": "interior", "text": "..." },
  { "label": "Двигател, лизинг и IS AUTO Варна", "zone": "exterior", "text": "..." }
]
Правила:
1) Когато zone е "exterior", говори САМО за външната част, двигателя, цената/лизинга (спомени 20% първоначална вноска и месечната вноска) и Автокъща ИС АУТО Варна (Бизнес Парк, сграда B6).
2) Когато zone е "interior", говори САМО за салона и екстрите вътре.`;

  const models = await resolveLatestGeminiModels(apiKey, "chat");
  for (const model of models.slice(0, 3)) {
    try {
      const res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            contents: [{ parts: [{ text: prompt }] }],
            generationConfig: {
              responseMimeType: "application/json",
              temperature: 0.55,
            },
          }),
          signal: AbortSignal.timeout(18_000),
        },
      );
      if (!res.ok) continue;
      const json: any = await res.json();
      const rawTxt = json?.candidates?.[0]?.content?.parts?.[0]?.text;
      if (!rawTxt) continue;
      const parsed = JSON.parse(rawTxt);
      if (!Array.isArray(parsed) || parsed.length < 2) continue;

      return parsed.map((item: any, idx: number) => ({
        id: `seg_${idx + 1}_${Date.now()}`,
        order: idx,
        label: String(item.label || (item.zone === "interior" ? "Интериор" : "Екстериор")),
        zone: item.zone === "interior" ? "interior" : "exterior",
        zoneAutoDetected: true,
        text: String(item.text || "").trim(),
        assignedPhotoIds: [],
      }));
    } catch {
      continue;
    }
  }
  return null;
}

export function buildSocialCaptionForCar(car: CarListing): string {
  const { specs } = car;
  const quote = calculateCarLeasingQuote(car);
  const cleanCat = categorizeExtras([
    ...(car.exteriorExtras || []),
    ...(car.interiorExtras || []),
  ]);
  const specBullets = [
    specs.year ? `📅 ${specs.year} г.` : "",
    specs.fuel ? `⛽ ${specs.fuel}` : "",
    specs.powerHp ? `⚡ ${specs.powerHp} к.с.` : "",
    specs.transmission ? `⚙️ ${specs.transmission}` : "",
    specs.mileageKm ? `🛣️ ${specs.mileageKm.toLocaleString("bg-BG").replace(/,/g, " ")} км` : "",
  ]
    .filter(Boolean)
    .join(" | ");

  const topExtras = [...cleanCat.interiorExtras.slice(0, 4), ...cleanCat.exteriorExtras.slice(0, 3)];
  const extrasLine = topExtras.length > 0 ? `✨ Топ екстри: ${topExtras.join(" • ")}` : "";
  const makeTag = (specs.make || "auto").toLowerCase().replace(/[^a-zа-я0-9]/gi, "");

  return [
    `🔥 ${car.title}`,
    `💶 Цена: ${quote.priceBadgeText}`,
    quote.hasPrice
      ? `💳 Лизинг (60 мес.): 20% първоначална вноска ${quote.downPaymentValueText} • Месечна вноска ${quote.monthlyValueText}`
      : `💳 Възможен лизинг и бартер!`,
    specBullets,
    extrasLine,
    `📍 Автокъща IS AUTO Варна — Бизнес Парк Варна, сграда B6`,
    `📞 За оглед и тест драйв: ${car.dealerPhone || "0899 266 666"}`,
    `#${makeTag} #isauto #isautovarna #варна #автокъща #автомобили #лизинг #коливарна #mobilebg #продава`,
  ]
    .filter(Boolean)
    .join("\n");
}
