/**
 * Dynamic Google AI Studio (Gemini) Model Resolver for Browser & Node.js.
 * Queries `GET https://generativelanguage.googleapis.com/v1beta/models?key=<KEY>` (cached in memory)
 * so the newest active Gemini TTS (`gemini-3.8-flash-tts`, etc.) and Chat (`gemini-4-hydrogen`, `gemini-3.8-flash`, etc.)
 * endpoints are always selected automatically without breaking when preview models retire.
 */

export type GeminiModelSurface = "tts" | "chat";

interface CachedModelCatalog {
  fetchedAt: number;
  models: string[];
}

const CATALOG_TTL_MS = 6 * 60 * 60 * 1000;
const catalogCache = new Map<string, CachedModelCatalog>();

export const FALLBACK_GEMINI_TTS_MODELS = [
  "gemini-3.8-flash-tts",
  "gemini-2.5-flash-preview-tts",
  "gemini-2.5-pro-preview-tts",
];

export const FALLBACK_GEMINI_CHAT_MODELS = [
  "gemini-4-hydrogen",
  "gemini-3.8-flash",
  "gemini-flash-latest",
  "gemini-3.5-flash",
  "gemini-2.5-flash",
];

function extractModelVersionScore(modelId: string): number {
  const m = modelId.match(/gemini-(\d+)(?:\.(\d+))?/i);
  if (!m) return modelId.includes("latest") ? 3.9 : 1.0;
  const major = Number(m[1] || 0);
  const minor = Number(m[2] || 0);
  return major + minor * 0.1;
}

export function rankGeminiModels(
  discovered: readonly string[],
  surface: GeminiModelSurface,
): string[] {
  const clean = discovered
    .map((n) => n.replace(/^models\//, "").trim())
    .filter((n) => /^gemini-/i.test(n) && !/embedding|aqa|bison|gecko|learnlm/i.test(n));

  if (surface === "tts") {
    const tts = clean.filter((n) => /tts/i.test(n));
    // Prefer fast/free-tier Flash TTS models first, then Pro TTS models as backup
    const flashFirst = tts
      .filter((n) => !/\bpro\b|\bultra\b/i.test(n))
      .sort((a, b) => extractModelVersionScore(b) - extractModelVersionScore(a));
    const proBackup = tts
      .filter((n) => /\bpro\b|\bultra\b/i.test(n))
      .sort((a, b) => extractModelVersionScore(b) - extractModelVersionScore(a));
    return Array.from(new Set([...flashFirst, ...proBackup, ...FALLBACK_GEMINI_TTS_MODELS]));
  }

  const chat = clean
    .filter(
      (n) =>
        !/tts|image|audio|live|computer-use|robotics|thinking-exp/i.test(n) &&
        /flash|hydrogen|lite/i.test(n) &&
        !/\bpro\b|\bultra\b|\bneon\b/i.test(n),
    )
    .sort((a, b) => extractModelVersionScore(b) - extractModelVersionScore(a));

  return Array.from(new Set([...chat, ...FALLBACK_GEMINI_CHAT_MODELS]));
}

export async function resolveLatestGeminiModels(
  apiKey: string,
  surface: GeminiModelSurface,
): Promise<string[]> {
  const cleanKey = String(apiKey || "").trim();
  if (!cleanKey) {
    return surface === "tts" ? [...FALLBACK_GEMINI_TTS_MODELS] : [...FALLBACK_GEMINI_CHAT_MODELS];
  }

  const cacheKey = cleanKey.slice(-10);
  const now = Date.now();
  const cached = catalogCache.get(cacheKey);
  if (cached && now - cached.fetchedAt < CATALOG_TTL_MS) {
    return rankGeminiModels(cached.models, surface);
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 4500);
  try {
    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(cleanKey)}`,
      { method: "GET", signal: controller.signal },
    );
    if (!res.ok) {
      return rankGeminiModels(cached?.models || [], surface);
    }
    const json: any = await res.json();
    const list: string[] = Array.isArray(json?.models)
      ? json.models
          .filter(
            (m: any) =>
              !Array.isArray(m?.supportedGenerationMethods) ||
              m.supportedGenerationMethods.includes("generateContent"),
          )
          .map((m: any) => String(m?.name || "").replace(/^models\//, ""))
          .filter(Boolean)
      : [];
    if (list.length > 0) {
      catalogCache.set(cacheKey, { fetchedAt: now, models: list });
    }
    return rankGeminiModels(list, surface);
  } catch {
    return rankGeminiModels(cached?.models || [], surface);
  } finally {
    clearTimeout(timer);
  }
}
