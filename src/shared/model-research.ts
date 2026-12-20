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

export function buildModelResearchKey(car: CarForResearch): string {
  const s = car.specs || {};
  return [s.make, s.model, s.year, s.fuel, s.powerHp, s.displacementCc]
    .map((x) => String(x ?? "").trim().toLowerCase())
    .join("|");
}

export function buildModelResearchPrompt(car: CarForResearch): string {
  const s = car.specs || {};
  const name = [s.make, s.model].filter(Boolean).join(" ") || String(car.title || "").trim();
  const details = [
    s.year ? `${s.year} г.` : "",
    s.fuel || "",
    s.powerHp ? `${s.powerHp} к.с.` : "",
    s.displacementCc ? `${s.displacementCc} куб.см` : "",
    s.transmission || "",
  ]
    .filter(Boolean)
    .join(", ");
  return `Потърси в интернет статии, ревюта и тестове за автомобила: ${name}${details ? ` (${details})` : ""}.
Върни 4 до 6 кратки, проверени факта на български за МОДЕЛА, поколението и двигателя/скоростната кутия: технически особености (кодове на двигатели, тип кутия, задвижване), характер на каране според ревюта, награди и репутация, история на модела и какво го отличава от конкурентите.
ПРАВИЛА:
- Само факти, потвърдени от поне един надежден източник в резултатите от търсенето. Не си измисляй.
- Без цени, без лизинг, без списъци с екстри и без нищо за конкретен екземпляр, пробег или състояние.
- Всеки факт е едно кратко изречение (до 22 думи), на естествен български, без емотикони и без скоби.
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
    if (fact.length < 15 || fact.length > 220) continue;
    if (/(?:€|\beur\b|лв\b|лева|евро|цена)/i.test(fact)) continue;
    if ((fact.match(/[\u0400-\u04FF]/g) || []).length < fact.length * 0.4) continue;
    const key = fact.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(fact);
    if (out.length >= 5) break;
  }
  return out;
}

export async function researchModelArticlesBg(params: {
  car: CarForResearch;
  apiKey: string;
  timeoutMs?: number;
}): Promise<ModelResearchResult> {
  const key = String(params.apiKey || "").trim();
  if (key.length < 12 || !params.car.specs?.make) return EMPTY;
  const cacheKey = buildModelResearchKey(params.car);
  const hit = cache.get(cacheKey);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.value;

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
  for (const model of models.slice(0, 4)) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), params.timeoutMs ?? 25_000);
    try {
      const res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(key)}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            contents: [{ parts: [{ text: prompt }] }],
            tools: [{ google_search: {} }],
            generationConfig: { temperature: 0.2 },
          }),
          signal: controller.signal,
        },
      );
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
      const value: ModelResearchResult = sources.length > 0 ? { facts, sources: sources.slice(0, 6) } : EMPTY;
      cache.set(cacheKey, { at: Date.now(), value });
      return value;
    } catch {
      // try next model
    } finally {
      clearTimeout(timer);
    }
  }
  return EMPTY;
}
