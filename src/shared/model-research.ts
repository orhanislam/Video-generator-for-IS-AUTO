import type { CarListing } from "./types.js";
import { resolveLatestGeminiModels } from "./gemini-model-resolver.js";

/**
 * Article research: asks Gemini (with Google Search grounding) to read reviews / articles about the
 * car's MODEL and engine and return a few short, verified Bulgarian facts. These are only a
 * secondary source for the script — the listing description always stays primary.
 */
export interface ModelResearchResult {
  /** Short Bulgarian facts about the model / generation / engine (no prices, no extras). */
  facts: string[];
  /** Web pages the facts were grounded on. */
  sources: Array<{ title: string; url: string }>;
}

const EMPTY: ModelResearchResult = { facts: [], sources: [] };
const CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const cache = new Map<string, { at: number; value: ModelResearchResult }>();

type CarForResearch = Partial<Pick<CarListing, "title">> & {
  specs?: Partial<CarListing["specs"]>;
};

function resolveResearchModelName(car: CarForResearch): string {
  const s = car.specs || {};
  const make = String(s.make || "").trim();
  const model = String(s.model || "").trim();
  const rawHead = String(car.title || "")
    .split("/")[0]
    .replace(/\s+/g, " ")
    .trim();
  // Strip trailing feature tags glued before "/" using Unicode boundaries (ASCII \b fails on Cyrillic!)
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

export function buildModelResearchKey(car: CarForResearch): string {
  const s = car.specs || {};
  return [resolveResearchModelName(car), s.year, s.fuel, s.powerHp, s.displacementCc]
    .map((x) => String(x ?? "").trim().toLowerCase())
    .join("|");
}

export function buildModelResearchPrompt(car: CarForResearch): string {
  const s = car.specs || {};
  const name = resolveResearchModelName(car);
  const details = [
    s.year ? `${s.year} г.` : "",
    s.fuel || "",
    s.powerHp ? `${s.powerHp} к.с.` : "",
    s.displacementCc ? `${s.displacementCc} куб.см` : "",
  ]
    .filter(Boolean)
    .join(", ");
  return `Потърси в интернет истински автомобилни статии, ревюта и тестове (напр. Top Gear, Car and Driver, Auto Bild, Autocar, Motor1, What Car) за луксозния автомобил: ${name}${details ? ` (${details})` : ""}.
Върни 4 до 6 кратки, проверени факта на български за МОДЕЛА, поколението, специалната серия (ако има) и задвижването: инженерни и технически акценти (код на двигателя/поколението, ускорение 0-100, въртящ момент, архитектура на задвижването или специфична кутия), характер и впечатления от независими ревюта, награди, репутация и какво го отличава от преките конкуренти.
ПРАВИЛА:
- Само факти, потвърдени от поне един надежден източник в резултатите от търсенето. Не си измисляй.
- Без цени, без лизинг, без общи списъци с екстри и без нищо за конкретен екземпляр, пробег или състояние.
- Всеки факт е едно кратко изречение (до 24 думи), на изискан български, без емотикони и без скоби.
- Формат: по един факт на ред, започващ с „- “. Без друг текст.
- Ако не намериш надеждна информация, върни само думата NONE.`;
}

export function parseModelResearchFacts(raw: string): string[] {
  const text = String(raw || "").trim();
  if (!text || /^none\b/i.test(text)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const line of text.split(/\n+/)) {
    const m = line.match(/^\s*(?:[-*•]|\d+[.)])\s*(.+)$/u);
    if (!m) continue;
    const fact = m[1]
      .replace(/\[\d+(?:,\s*\d+)*\]/g, "")
      .replace(/\*\*/g, "")
      .replace(/\s+/g, " ")
      .trim();
    if (fact.length < 15 || fact.length > 240) continue;
    // Filter out pricing chatter without falsely rejecting "Европа", "европейски", or "Евро 6"!
    if (
      /(?:€|\beur\b|(?<!\p{L})лв\.?(?!\p{L})|(?<!\p{L})лева(?!\p{L})|(?<!\p{L})евро(?!\p{L})(?!\s*[4567][a-d]?\b)|(?<!\p{L})цена(?!\p{L}))/iu.test(
        fact,
      )
    ) {
      continue;
    }
    if ((fact.match(/[\u0400-\u04FF]/g) || []).length < fact.length * 0.4) continue;
    const key = fact.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(fact);
    if (out.length >= 6) break;
  }
  return out;
}

function buildFastResearchGenerationConfig(model: string): Record<string, unknown> {
  if (/gemini-(?:3|4)/i.test(model)) {
    return { temperature: 0.2, thinkingConfig: { thinkingLevel: "minimal" } };
  }
  if (/gemini-(?:2\.5|flash-latest)/i.test(model)) {
    return { temperature: 0.2, thinkingConfig: { thinkingBudget: 0 } };
  }
  return { temperature: 0.2 };
}

const MAX_RESEARCH_CACHE_ENTRIES = 200;
const inFlightResearch = new Map<string, Promise<ModelResearchResult>>();

export async function researchModelArticlesBg(params: {
  car: CarForResearch;
  apiKey: string;
  timeoutMs?: number;
}): Promise<ModelResearchResult> {
  const key = String(params.apiKey || "").trim();
  const modelName = resolveResearchModelName(params.car);
  if (key.length < 12 || !modelName) return EMPTY;
  const cacheKey = buildModelResearchKey(params.car);
  const hit = cache.get(cacheKey);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.value;

  const existingFlight = inFlightResearch.get(cacheKey);
  if (existingFlight) return existingFlight;

  const runPromise = (async (): Promise<ModelResearchResult> => {
    const prompt = buildModelResearchPrompt(params.car);
    let models: string[] = [];
    try {
      models = await resolveLatestGeminiModels(key, "chat");
    } catch {
      models = [];
    }
    // Research only needs fast, search-capable "flash" models — Pro/thinking models are far slower.
    const fast = models.filter((x) => /flash/i.test(x) && !/lite/i.test(x));
    models = [...fast, ...models.filter((x) => !fast.includes(x))];
    if (models.length === 0) models = ["gemini-flash-latest"];

    const callSearch = async (model: string, genCfg: Record<string, unknown>) => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), params.timeoutMs ?? 22_000);
      try {
        return await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(key)}`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              contents: [{ parts: [{ text: prompt }] }],
              tools: [{ google_search: {} }],
              generationConfig: genCfg,
            }),
            signal: controller.signal,
          },
        );
      } finally {
        clearTimeout(timer);
      }
    };

    for (const model of models.slice(0, 4)) {
      try {
        const genCfg = buildFastResearchGenerationConfig(model);
        let res = await callSearch(model, genCfg);
        if (res.status === 400 && "thinkingConfig" in genCfg) {
          res = await callSearch(model, { temperature: 0.2 });
        }
        if (!res.ok) {
          continue;
        }
        const json: any = await res.json();
        const cand = json?.candidates?.[0];
        const raw: string = (cand?.content?.parts || [])
          .map((p: any) => (typeof p?.text === "string" && !p?.thought ? p.text : ""))
          .join("\n");
        const facts = parseModelResearchFacts(raw);
        const sources: Array<{ title: string; url: string }> = [];
        for (const c of cand?.groundingMetadata?.groundingChunks || []) {
          const url = String(c?.web?.uri || "").trim();
          if (url && !sources.some((x) => x.url === url)) {
            sources.push({ title: String(c?.web?.title || url).trim(), url });
          }
        }
        // A fact is only trusted when Google Search actually grounded it on at least one page.
        if (sources.length > 0 && facts.length > 0) {
          const value: ModelResearchResult = { facts, sources: sources.slice(0, 6) };
          if (cache.size >= MAX_RESEARCH_CACHE_ENTRIES) {
            const oldestKey = cache.keys().next().value;
            if (oldestKey !== undefined) cache.delete(oldestKey);
          }
          cache.set(cacheKey, { at: Date.now(), value });
          return value;
        }
      } catch {
        // try next model
      }
    }
    return EMPTY;
  })();

  inFlightResearch.set(cacheKey, runPromise);
  try {
    return await runPromise;
  } finally {
    inFlightResearch.delete(cacheKey);
  }
}
