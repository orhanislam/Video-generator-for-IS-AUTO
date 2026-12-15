/**
 * Dynamic Google AI Studio (Gemini) Model Resolver for Browser & Node.js.
 * Queries `GET https://generativelanguage.googleapis.com/v1beta/models?key=<KEY>` (cached in memory)
 * so the newest active Gemini TTS (`gemini-3.8-flash-tts`, etc.) and Chat (`gemini-4-hydrogen`, `gemini-3.8-flash`, etc.)
 * endpoints are always selected automatically without breaking when preview models retire.
 */

export type GeminiModelSurface = "tts" | "chat" | "chat_pro" | "vision" | "image_pro" | "image_fast";

export interface TextScriptModelOptionBg {
  id: string;
  labelBg: string;
  requiresKey: boolean;
}

export const TEXT_SCRIPT_MODEL_OPTIONS_BG: ReadonlyArray<TextScriptModelOptionBg> = [
  {
    id: "auto_pro",
    labelBg: "⭐ Авто Най-добър Pro (Gemini Pro → Flash резерва)",
    requiresKey: true,
  },
  {
    id: "gemini-2.5-pro",
    labelBg: "🧠 Gemini 2.5 Pro (Най-качествен БГ рекламен текст)",
    requiresKey: true,
  },
  {
    id: "gemini-2.5-flash",
    labelBg: "⚡ Gemini 2.5 Flash (Бърз и естествен AI текст)",
    requiresKey: true,
  },
  {
    id: "template_bg",
    labelBg: "📋 Вграден БГ Шаблон (Без API ключ • мигновен)",
    requiresKey: false,
  },
];

interface CachedModelCatalog {
  fetchedAt: number;
  models: string[];
}

const CATALOG_TTL_MS = 6 * 60 * 60 * 1000;
const catalogCache = new Map<string, CachedModelCatalog>();

export const FALLBACK_GEMINI_TTS_MODELS = [
  "gemini-3.8-flash-tts",
  "gemini-3.1-flash-tts-preview",
  "gemini-3.8-flash-lite-tts",
  "gemini-2.5-flash-preview-tts",
  "gemini-2.5-pro-preview-tts",
];

/**
 * Explicit native Sofia Standard Bulgarian delivery style for Gemini 3.8+ TTS `speechMetadata.style`.
 * Lives strictly in structured `speechMetadata` (never inside `text`), preventing any Russian vowel
 * reduction (akanie `о -> а`), Russian consonant palatalization before `е`/`и`, or East-Slavic cadence.
 */
export const GEMINI_PURE_BULGARIAN_SPEECH_STYLE =
  "Роден българин, професионален български телевизионен и рекламен диктор от София. " +
  "Чист книжовен български език и автентично българско произношение: ясно отворено българско О без руско акане, " +
  "твърди български съгласни пред Е и И без руско омекотяване, чисто българско Ъ и естествена българска интонация, " +
  "без абсолютно никакъв руски или чужд акцент.";

export function supportsGeminiSpeechMetadata(modelId: string): boolean {
  const m = String(modelId || "")
    .replace(/^models\//, "")
    .match(/gemini-(\d+)(?:\.(\d+))?/i);
  if (!m) return false;
  const major = Number(m[1] || 0);
  const minor = Number(m[2] || 0);
  return major > 3 || (major === 3 && minor >= 8);
}

export function buildGeminiBulgarianTtsRequestBody(params: {
  model: string;
  text: string;
  voiceName: string;
  includeLanguageCode?: boolean;
  includeSpeechMetadata?: boolean;
}): Record<string, unknown> {
  const useMeta =
    params.includeSpeechMetadata !== false && supportsGeminiSpeechMetadata(params.model);
  const useLang = params.includeLanguageCode !== false;

  const part: Record<string, unknown> = { text: params.text };
  if (useMeta) {
    part.speechMetadata = { style: GEMINI_PURE_BULGARIAN_SPEECH_STYLE };
  }

  const speechConfig: Record<string, unknown> = {
    ...(useLang ? { languageCode: "bg-BG" } : {}),
    voiceConfig: {
      prebuiltVoiceConfig: { voiceName: params.voiceName || "Charon" },
    },
  };

  return {
    contents: [{ parts: [part] }],
    generationConfig: {
      responseModalities: ["AUDIO"],
      speechConfig,
    },
  };
}

export const FALLBACK_GEMINI_PRO_TEXT_MODELS = [
  "gemini-2.5-pro",
  "gemini-pro-latest",
  "gemini-2.5-flash",
  "gemini-flash-latest",
];

export const FALLBACK_GEMINI_CHAT_MODELS = [
  "gemini-4-hydrogen",
  "gemini-3.8-flash",
  "gemini-flash-latest",
  "gemini-3.5-flash",
  "gemini-2.5-flash",
];

/**
 * High-accuracy, Free-Tier-capable Vision models for automotive frame & photo recognition.
 * Prioritizes Gemini 4 Hydrogen & Gemini 3.8 Flash (best speed/accuracy/cost for HD vision + responseSchema),
 * with smooth fallback to Flash-Latest, 2.5 Flash, and Flash-Lite.
 */
export const FALLBACK_GEMINI_VISION_MODELS = [
  "gemini-4-hydrogen",
  "gemini-3.8-flash",
  "gemini-3.6-flash",
  "gemini-flash-latest",
  "gemini-2.5-flash",
  "gemini-3.5-flash-lite",
];

/**
 * Photorealistic native image editing / automotive studio generation models.
 * Prioritizes Gemini 3 Pro Image (highest visual & car-identity fidelity) with Flash Image fallback.
 */
export const FALLBACK_GEMINI_IMAGE_PRO_MODELS = [
  "gemini-3-pro-image",
  "gemini-3-pro-image-preview",
  "gemini-3.1-flash-image",
  "gemini-3.1-flash-image-preview",
  "gemini-2.5-flash-image",
];

export const FALLBACK_GEMINI_IMAGE_FAST_MODELS = [
  "gemini-3.1-flash-image",
  "gemini-3.1-flash-image-preview",
  "gemini-2.5-flash-image",
  "gemini-3-pro-image",
  "gemini-3-pro-image-preview",
];

function extractModelVersionScore(modelId: string, surface?: GeminiModelSurface): number {
  const m = modelId.match(/gemini-(\d+)(?:\.(\d+))?/i);
  const base = !m
    ? modelId.includes("latest")
      ? 2.9
      : 1.0
    : Number(m[1] || 0) + Number(m[2] || 0) * 0.1;
  // For TTS, full Flash models (132 languages + full regional accent fidelity) must outrank 103-language Lite variants
  const litePenalty = /\blite\b/i.test(modelId) ? (surface === "tts" ? -0.85 : -0.45) : 0;
  // Prefer stable release IDs slightly over dated exp/preview snapshots of the same version
  const expPenalty = /\bexp\b/i.test(modelId) ? -0.08 : /\bpreview\b/i.test(modelId) ? -0.03 : 0;
  return base + litePenalty + expPenalty;
}

const NON_TEXT_CHAT_EXCLUSION_RX =
  /tts|image|audio|live|computer-use|robotics|thinking-exp|veo|imagen|omni|transcribe/i;

export function rankGeminiModels(
  discovered: readonly string[],
  surface: GeminiModelSurface,
): string[] {
  const clean = discovered
    .map((n) => n.replace(/^models\//, "").trim())
    .filter((n) => /^gemini-/i.test(n) && !/embedding|aqa|bison|gecko|learnlm/i.test(n));

  if (surface === "image_pro" || surface === "image_fast") {
    const imageModels = clean.filter(
      (n) => /-image\b/i.test(n) && !/tts|audio|live|veo|embedding/i.test(n),
    );
    const proImage = imageModels
      .filter((n) => /\bpro\b|\bultra\b/i.test(n) && !/\blite\b/i.test(n))
      .sort((a, b) => extractModelVersionScore(b, surface) - extractModelVersionScore(a, surface));
    const flashImage = imageModels
      .filter((n) => /\bflash\b/i.test(n) && !/\bpro\b|\blite\b/i.test(n))
      .sort((a, b) => extractModelVersionScore(b, surface) - extractModelVersionScore(a, surface));
    const liteImage = imageModels
      .filter((n) => /\blite\b/i.test(n))
      .sort((a, b) => extractModelVersionScore(b, surface) - extractModelVersionScore(a, surface));

    if (surface === "image_pro") {
      return Array.from(
        new Set([...proImage, ...FALLBACK_GEMINI_IMAGE_PRO_MODELS, ...flashImage, ...liteImage]),
      );
    }
    return Array.from(
      new Set([...flashImage, ...FALLBACK_GEMINI_IMAGE_FAST_MODELS, ...proImage, ...liteImage]),
    );
  }

  if (surface === "tts") {
    const tts = clean.filter((n) => /tts/i.test(n));
    // Prefer full-fidelity Flash TTS models (gemini-3.8-flash-tts, gemini-3.1-flash-tts-preview) first for pure Bulgarian accent,
    // followed by Flash-Lite TTS, then Pro TTS backup
    const flashFirst = tts
      .filter((n) => !/\bpro\b|\bultra\b/i.test(n))
      .sort((a, b) => extractModelVersionScore(b, "tts") - extractModelVersionScore(a, "tts"));
    const proBackup = tts
      .filter((n) => /\bpro\b|\bultra\b/i.test(n))
      .sort((a, b) => extractModelVersionScore(b, "tts") - extractModelVersionScore(a, "tts"));
    return Array.from(new Set([...flashFirst, ...proBackup, ...FALLBACK_GEMINI_TTS_MODELS]));
  }

  if (surface === "vision") {
    const visionCapable = clean.filter(
      (n) =>
        !NON_TEXT_CHAT_EXCLUSION_RX.test(n) &&
        !/\bpro\b|\bultra\b|\bcarbon\b|\bargon\b|\bneon\b/i.test(n),
    );
    const fullVision = visionCapable
      .filter((n) => /hydrogen|flash/i.test(n) && !/\blite\b/i.test(n))
      .sort((a, b) => extractModelVersionScore(b, "vision") - extractModelVersionScore(a, "vision"));
    const liteVision = visionCapable
      .filter((n) => /\blite\b/i.test(n))
      .sort((a, b) => extractModelVersionScore(b, "vision") - extractModelVersionScore(a, "vision"));
    return Array.from(new Set([...fullVision, ...FALLBACK_GEMINI_VISION_MODELS, ...liteVision]));
  }

  if (surface === "chat_pro") {
    const textCapable = clean.filter((n) => !NON_TEXT_CHAT_EXCLUSION_RX.test(n));
    const proTier = textCapable
      .filter((n) => /\bpro\b|\bultra\b/i.test(n) && !/\blite\b/i.test(n))
      .sort((a, b) => extractModelVersionScore(b) - extractModelVersionScore(a));
    const fullFlashTier = textCapable
      .filter((n) => /flash|hydrogen/i.test(n) && !/\bpro\b|\bultra\b|\blite\b/i.test(n))
      .sort((a, b) => extractModelVersionScore(b) - extractModelVersionScore(a));
    const liteTier = textCapable
      .filter((n) => /\blite\b/i.test(n))
      .sort((a, b) => extractModelVersionScore(b) - extractModelVersionScore(a));

    return Array.from(
      new Set([...proTier, ...FALLBACK_GEMINI_PRO_TEXT_MODELS, ...fullFlashTier, ...liteTier]),
    );
  }

  const textCapable = clean.filter(
    (n) => !NON_TEXT_CHAT_EXCLUSION_RX.test(n) && !/\bpro\b|\bultra\b|\bneon\b/i.test(n),
  );
  const fullFlash = textCapable
    .filter((n) => /flash|hydrogen/i.test(n) && !/\blite\b/i.test(n))
    .sort((a, b) => extractModelVersionScore(b) - extractModelVersionScore(a));
  const liteFallback = textCapable
    .filter((n) => /\blite\b/i.test(n))
    .sort((a, b) => extractModelVersionScore(b) - extractModelVersionScore(a));

  return Array.from(new Set([...fullFlash, ...FALLBACK_GEMINI_CHAT_MODELS, ...liteFallback]));
}

export async function resolveLatestGeminiModels(
  apiKey: string,
  surface: GeminiModelSurface,
): Promise<string[]> {
  const cleanKey = String(apiKey || "").trim();
  if (!cleanKey) {
    if (surface === "tts") return [...FALLBACK_GEMINI_TTS_MODELS];
    if (surface === "chat_pro") return [...FALLBACK_GEMINI_PRO_TEXT_MODELS];
    if (surface === "vision") return [...FALLBACK_GEMINI_VISION_MODELS];
    if (surface === "image_pro") return [...FALLBACK_GEMINI_IMAGE_PRO_MODELS];
    if (surface === "image_fast") return [...FALLBACK_GEMINI_IMAGE_FAST_MODELS];
    return [...FALLBACK_GEMINI_CHAT_MODELS];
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

/**
 * Resolves ordered Gemini text/copywriting candidate models respecting the user's explicit model choice:
 * - `"template_bg"`: returns `[]` (deterministic clean Bulgarian template without LLM)
 * - `"auto_pro"` (default): newest Gemini Pro models first (`gemini-2.5-pro`, `gemini-3.1-pro`, etc.) with Flash fallback
 * - `"gemini-2.5-pro"` / explicit Pro model: chosen Pro model first, then other Pro/Flash fallbacks
 * - `"gemini-2.5-flash"`: `gemini-2.5-flash` and full Flash models first (fast low-latency copywriting)
 */
export async function resolveGeminiTextModelsForChoice(
  apiKey: string,
  choice?: string | null,
): Promise<string[]> {
  const pref = String(choice || "auto_pro").trim();
  if (pref === "template_bg") return [];

  if (pref === "gemini-2.5-flash") {
    const flashRanked = await resolveLatestGeminiModels(apiKey, "chat");
    return Array.from(new Set(["gemini-2.5-flash", ...flashRanked]));
  }

  const proRanked = await resolveLatestGeminiModels(apiKey, "chat_pro");
  if (!pref || pref === "auto_pro") {
    return proRanked;
  }

  return Array.from(new Set([pref.replace(/^models\//, ""), ...proRanked]));
}

