import type { CarListing, ScriptSegment } from "../shared/types.js";
import { resolveLatestGeminiModels } from "../shared/gemini-model-resolver.js";
import { calculateCarLeasingQuote } from "../shared/leasing-calculator.js";
import {
  assignSynchronizedPhotosToSegments,
  buildBulgarianScriptWithMeta,
  buildClauseSyncedShotTimeline,
  buildDeterministicBulgarianScript,
  buildGeminiBulgarianScriptPrompt,
  categorizeExtras,
  CREATIVE_HOOK_ANGLES_BG,
  detectZoneFromBulgarianText,
  type ScriptHookMeta,
  type ScriptStylePreset,
  type ScriptVariationOptions,
} from "../shared/script-sync.js";

export {
  assignSynchronizedPhotosToSegments,
  buildBulgarianScriptWithMeta,
  buildClauseSyncedShotTimeline,
  buildDeterministicBulgarianScript,
  categorizeExtras,
  detectZoneFromBulgarianText,
  type ScriptHookMeta,
  type ScriptStylePreset,
  type ScriptVariationOptions,
};

const recentServerHookIds: string[] = [];
let recentGeminiAngleCursor = Math.floor(Math.random() * CREATIVE_HOOK_ANGLES_BG.length);

function rememberServerHookId(hookId: string): void {
  if (!hookId) return;
  recentServerHookIds.push(hookId);
  if (recentServerHookIds.length > 10) {
    recentServerHookIds.splice(0, recentServerHookIds.length - 10);
  }
}

export async function generateSynchronizedBulgarianScriptWithMeta(
  car: CarListing,
  options?: {
    preset?: ScriptStylePreset;
    geminiApiKey?: string;
    variantSeed?: number | string;
    avoidHookIds?: string[];
    previousHookText?: string;
    randomize?: boolean;
  },
): Promise<{ segments: ScriptSegment[]; hookMeta: ScriptHookMeta; usedGemini: boolean }> {
  const preset = options?.preset || "dynamic_reel";
  const mergedAvoid = Array.from(
    new Set([...(options?.avoidHookIds || []), ...recentServerHookIds]),
  ).slice(-10);

  if (options?.geminiApiKey && options.geminiApiKey.trim().length > 10) {
    try {
      const llmRes = await tryGenerateScriptWithGemini(
        car,
        preset,
        options.geminiApiKey.trim(),
        options?.previousHookText,
      );
      if (llmRes && llmRes.segments.length >= 3) {
        rememberServerHookId(llmRes.hookMeta.hookId);
        return {
          segments: assignSynchronizedPhotosToSegments(car, llmRes.segments),
          hookMeta: llmRes.hookMeta,
          usedGemini: true,
        };
      }
    } catch {
      // Fallback cleanly to multi-variation Bulgarian hook engine
    }
  }

  const built = buildBulgarianScriptWithMeta(car, preset, {
    variantSeed: options?.variantSeed,
    avoidHookIds: mergedAvoid,
    randomize: options?.randomize !== false,
  });
  rememberServerHookId(built.hookMeta.hookId);
  return {
    segments: built.segments,
    hookMeta: built.hookMeta,
    usedGemini: false,
  };
}

export async function generateSynchronizedBulgarianScript(
  car: CarListing,
  options?: {
    preset?: ScriptStylePreset;
    geminiApiKey?: string;
    variantSeed?: number | string;
    avoidHookIds?: string[];
    previousHookText?: string;
    randomize?: boolean;
  },
): Promise<ScriptSegment[]> {
  const res = await generateSynchronizedBulgarianScriptWithMeta(car, options);
  return res.segments;
}

async function tryGenerateScriptWithGemini(
  car: CarListing,
  preset: ScriptStylePreset,
  apiKey: string,
  previousHookText?: string,
): Promise<{ segments: ScriptSegment[]; hookMeta: ScriptHookMeta } | null> {
  const angleIdx = recentGeminiAngleCursor % CREATIVE_HOOK_ANGLES_BG.length;
  recentGeminiAngleCursor++;
  const angleBg = CREATIVE_HOOK_ANGLES_BG[angleIdx];
  const prompt = buildGeminiBulgarianScriptPrompt(car, preset, angleBg, previousHookText);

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
              temperature: 0.92,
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

      const shortAngle = angleBg.split("(")[0].trim();
      const segments: ScriptSegment[] = parsed.map((item: any, idx: number) => ({
        id: `seg_${idx + 1}_${Date.now()}`,
        order: idx,
        label: String(
          item.label ||
            (idx === 0
              ? `Външна визия и Hook (${shortAngle})`
              : item.zone === "interior"
                ? "Интериор"
                : "Екстериор"),
        ),
        zone: item.zone === "interior" ? "interior" : "exterior",
        zoneAutoDetected: true,
        text: String(item.text || "").trim(),
        assignedPhotoIds: [],
      }));

      return {
        segments,
        hookMeta: {
          hookId: `gemini_angle_${angleIdx}_${Date.now()}`,
          hookLabelBg: `Gemini AI • ${shortAngle}`,
          preset,
          seed: Date.now() >>> 0,
          usedGemini: true,
        },
      };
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
    `📍 Автокъща IS AUTO Варна — Варна, Бизнес парк сграда Б6`,
    `📞 За оглед и тест драйв: ${car.dealerPhone || "0899 266 666"}`,
    `#${makeTag} #isauto #isautovarna #варна #автокъща #автомобили #лизинг #коливарна #mobilebg #продава`,
  ]
    .filter(Boolean)
    .join("\n");
}
