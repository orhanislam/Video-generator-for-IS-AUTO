import type { CarListing, GeminiTextModelChoice, PhotoShotTag, ScriptSegment } from "../shared/types.js";
import { shotTagsToLabelsBg, type AnalyzedClipForScript } from "../shared/listing-facts.js";
import { calculateCarLeasingQuote } from "../shared/leasing-calculator.js";
import {
  assignSynchronizedPhotosToSegments,
  buildBulgarianScriptWithMeta,
  buildClauseSyncedShotTimeline,
  buildDeterministicBulgarianScript,
  categorizeExtras,
  detectZoneFromBulgarianText,
  generateBulgarianScriptWithGeminiChoice,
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
  generateBulgarianScriptWithGeminiChoice,
  type ScriptHookMeta,
  type ScriptStylePreset,
  type ScriptVariationOptions,
};

const recentServerHookIds: string[] = [];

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
    geminiTextModel?: GeminiTextModelChoice;
    variantSeed?: number | string;
    avoidHookIds?: string[];
    previousHookText?: string;
    randomize?: boolean;
    clipShotTags?: PhotoShotTag[];
    analyzedClips?: AnalyzedClipForScript[];
    recognizedInteriorFeaturesBg?: string[];
    /** Search the web for model articles/reviews and use them as secondary material. */
    researchArticles?: boolean;
  },
): Promise<{
  segments: ScriptSegment[];
  hookMeta: ScriptHookMeta & { modelUsed?: string };
  usedGemini: boolean;
}> {
  const preset = options?.preset || "luxury_review";
  const mergedAvoid = Array.from(
    new Set([...(options?.avoidHookIds || []), ...recentServerHookIds]),
  ).slice(-10);

  if (
    options?.geminiTextModel !== "template_bg" &&
    options?.geminiApiKey &&
    options.geminiApiKey.trim().length > 10
  ) {
    try {
      const llmRes = await generateBulgarianScriptWithGeminiChoice({
        car,
        apiKey: options.geminiApiKey.trim(),
        modelChoice: options?.geminiTextModel || "auto_pro",
        preset,
        previousHookText: options?.previousHookText,
        recognizedInteriorFeaturesBg: options?.recognizedInteriorFeaturesBg,
        recognizedClipShotsBg: options?.analyzedClips?.length
          ? options.analyzedClips.map((c) => c.shotLabelBg)
          : options?.clipShotTags?.length
            ? shotTagsToLabelsBg(options.clipShotTags)
            : undefined,
        analyzedClips: options?.analyzedClips?.length ? options.analyzedClips : undefined,
        researchArticles: options?.researchArticles,
      });
      if (llmRes && llmRes.segments.length >= 2) {
        rememberServerHookId(llmRes.hookMeta.hookId);
        return {
          segments: llmRes.segments,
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
    clipShotTags: options?.clipShotTags,
    analyzedClips: options?.analyzedClips?.length ? options.analyzedClips : undefined,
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
    geminiTextModel?: GeminiTextModelChoice;
    variantSeed?: number | string;
    avoidHookIds?: string[];
    previousHookText?: string;
    randomize?: boolean;
    clipShotTags?: PhotoShotTag[];
    analyzedClips?: AnalyzedClipForScript[];
    recognizedInteriorFeaturesBg?: string[];
    /** Search the web for model articles/reviews and use them as secondary material. */
    researchArticles?: boolean;
  },
): Promise<ScriptSegment[]> {
  const res = await generateSynchronizedBulgarianScriptWithMeta(car, options);
  return res.segments;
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
