/**
 * IS AUTO Varna — Gemini 3 Pro Image & Vision Automotive Photo Studio Engine (Shared Client + Server)
 *
 * Powers two dealership-grade AI capabilities:
 * 1. **Gemini 3 Pro Image Studio (`enhanceCarPhotoWithGeminiAi`)**:
 *    Photorealistic luxury showroom replacement, OEM white cyclorama, outdoor clutter cleanup +
 *    sky rescue, sunset editorial, and luxury cabin interior HDR balancing — engineered with strict
 *    100% exact vehicle-identity preservation prompts (zero wheel, paint, grille, or body distortion).
 * 2. **Gemini HD Vision License Plate Detector (`detectLicensePlateBoxWithGeminiVision`)**:
 *    Returns precise normalized bumper plate coordinates + tilt/perspective angle so the crisp
 *    vector `IS AUTO • ВАРНА` dealership plate snaps right over client/transit plates in 1 click.
 */

import { resolveLatestGeminiModels } from "./gemini-model-resolver.js";

export type PhotoStudioAiSceneId =
  | "natural_color_pro"
  | "dealership_luxury_showroom"
  | "white_oem_cyclorama"
  | "dark_obsidian_studio"
  | "pro_outdoor_cleanup"
  | "sunset_varna_promenade"
  | "interior_detail_pro";

export type PhotoStudioAiQualityTier = "pro" | "fast";

export interface PhotoStudioAiSceneSpec {
  id: PhotoStudioAiSceneId;
  nameBg: string;
  taglineBg: string;
  badgeBg: string;
  accentHex: string;
  recommendedZone: "exterior" | "interior" | "any";
}

export const PHOTO_STUDIO_AI_SCENES: Record<PhotoStudioAiSceneId, PhotoStudioAiSceneSpec> = {
  natural_color_pro: {
    id: "natural_color_pro",
    nameBg: "📷 Естествен Pro (Фотоапарат)",
    taglineBg: "Реалното място и естествения цвят, но цветът изпъква с CPL блясък и f/1.8 боке като от про фотоапарат",
    badgeBg: "ПРО КАМЕРА",
    accentHex: "#22c55e",
    recommendedZone: "any",
  },
  dealership_luxury_showroom: {
    id: "dealership_luxury_showroom",
    nameBg: "Луксозен Шоурум (Бетон & Softbox)",
    taglineBg: "Модерен европейски дилърски салон, таванен LED softbox и реалистични сенки под гумите",
    badgeBg: "ТОП ПРО",
    accentHex: "#e11d48",
    recommendedZone: "exterior",
  },
  white_oem_cyclorama: {
    id: "white_oem_cyclorama",
    nameBg: "Бяла OEM Циклорама (BMW / Mercedes)",
    taglineBg: "Чисто бяло безкрайно студио като от официален немски каталог за mobile.bg",
    badgeBg: "КАТАЛОГ",
    accentHex: "#38bdf8",
    recommendedZone: "exterior",
  },
  dark_obsidian_studio: {
    id: "dark_obsidian_studio",
    nameBg: "Тъмно Обсидиан VIP Студио",
    taglineBg: "Драматичен тъмен обсидиан с мек контурен блясък по лака и огледален под",
    badgeBg: "VIP",
    accentHex: "#94a3b8",
    recommendedZone: "exterior",
  },
  pro_outdoor_cleanup: {
    id: "pro_outdoor_cleanup",
    nameBg: "Подобри Реалния Фон (Lightroom + Небе)",
    taglineBg: "Запазва реалното място, маха стълбове/боклук, спасява сивото небе и полира лака",
    badgeBg: "РЕАЛЕН ФОН",
    accentHex: "#10b981",
    recommendedZone: "exterior",
  },
  sunset_varna_promenade: {
    id: "sunset_varna_promenade",
    nameBg: "Златен Залез / Крайбрежен Editorial",
    taglineBg: "Топла златна светлина, крайбрежен асфалт и кино контраст за главна корица",
    badgeBg: "EDITORIAL",
    accentHex: "#f59e0b",
    recommendedZone: "exterior",
  },
  interior_detail_pro: {
    id: "interior_detail_pro",
    nameBg: "Интериор Студио Pro (Салон & Табло)",
    taglineBg: "Балансира прегорелите прозорци, изостря кожата, шевовете и маха прах/отблясъци",
    badgeBg: "САЛОН",
    accentHex: "#d97706",
    recommendedZone: "interior",
  },
};

export const PHOTO_STUDIO_AI_SCENE_LIST: PhotoStudioAiSceneSpec[] = [
  PHOTO_STUDIO_AI_SCENES.natural_color_pro,
  PHOTO_STUDIO_AI_SCENES.dealership_luxury_showroom,
  PHOTO_STUDIO_AI_SCENES.white_oem_cyclorama,
  PHOTO_STUDIO_AI_SCENES.dark_obsidian_studio,
  PHOTO_STUDIO_AI_SCENES.pro_outdoor_cleanup,
  PHOTO_STUDIO_AI_SCENES.sunset_varna_promenade,
  PHOTO_STUDIO_AI_SCENES.interior_detail_pro,
];

export interface BuildPhotoStudioAiPromptOptions {
  sceneId: PhotoStudioAiSceneId;
  shotZone?: "exterior" | "interior";
  replaceLicensePlate?: boolean;
  plateText?: string;
  carTitleHint?: string;
  /** Per-photo optical & lighting diagnosis so Gemini retouches every frame uniquely to its own needs */
  photoDiagnosisPrompt?: string;
}

/**
 * Constructs a commercial automotive dealership photography prompt with strict vehicle-identity
 * fidelity rules so the car's exact paint, rims, brakes, badges, headlights, and proportions
 * are preserved faithfully while elevating the environment and studio lighting to 8K OEM quality.
 */
export function buildPhotoStudioAiPrompt(opts: BuildPhotoStudioAiPromptOptions): string {
  const effectiveScene: PhotoStudioAiSceneId =
    opts.shotZone === "interior" ? "interior_detail_pro" : opts.sceneId;

  const carContext = opts.carTitleHint
    ? `The hero vehicle is a ${opts.carTitleHint.trim()}. `
    : "";

  const strictCarGuard =
    effectiveScene === "interior_detail_pro"
      ? "STRICT FIDELITY RULE: Keep the EXACT same vehicle cabin and interior elements from the input photo with 100% fidelity — " +
        "preserve the exact steering wheel, dashboard, seats, upholstery color/stitching, displays, trim, camera perspective, and angle. " +
        "Do NOT hallucinate different trim, emblems, or alter any real features of the cabin. "
      : "STRICT FIDELITY RULE: Keep the EXACT same hero vehicle from the input photo with 100% fidelity — " +
        "preserve its exact body shape, paint color, alloy wheels/rims, brake calipers, headlights, grille, emblems, " +
        "mirrors, camera perspective, and angle. Do NOT hallucinate different wheels, body kits, badges, or alter any " +
        "real features of the car. ";

  const plateInstruction = opts.replaceLicensePlate
    ? `LICENSE PLATE: If a license plate is visible on the hero car, cleanly replace ONLY the plate text/surface with a sleek glossy black European dealership plate reading "${(
        opts.plateText || "IS AUTO"
      )
        .trim()
        .slice(0, 22)}" in crisp white modern lettering (with a subtle blue EU strip on the left), matching the exact perspective and lighting of the bumper. Do not add a plate if the car has no plate mounted. `
    : "Keep the license plate area clean and natural without inventing random text or garbled letters. ";

  let scenePrompt = "";
  switch (effectiveScene) {
    case "natural_color_pro":
      scenePrompt =
        "Keep 100% of the exact real background, real location, real sky, and exact factory car color — do NOT replace the background or apply any fake orange/teal or Instagram tint. " +
        "Transform the image optics and tonal depth so it looks unmistakably shot on a flagship full-frame Sony A7R V with a 50mm f/1.4 GM prime lens and a Circular Polarizer (CPL) filter: " +
        "cut milky sky reflection haze off the clearcoat and glass so the car's REAL factory paint color pops with deep, wet, liquid-gloss richness; " +
        "anchor deep glossy blacks in grilles, tires, and panel gaps while keeping crisp metallic detail in the alloy wheel spokes, brake calipers, headlights, and emblems; " +
        "add natural full-frame f/1.8 shallow depth-of-field bokeh softly blurring the distant background behind the car while keeping the entire vehicle and immediate asphalt under the tires tack-sharp; " +
        "deliver balanced 15-stop RAW dynamic range with natural cloud texture and clean neutral daylight white balance.";
      break;
    case "dealership_luxury_showroom":
      scenePrompt =
        "Place the hero car inside an ultra-clean modern European luxury car dealership showroom. " +
        "Matte dark micro-cement architectural concrete floor, sleek dark charcoal architectural columns and subtle glass showroom partitions softly blurred in the deep background, " +
        "and a large overhead softbox LED ceiling panel casting clean, realistic studio highlights across the car's hood, roof, and clearcoat. " +
        "Add physically accurate dark ambient occlusion contact shadows tightly under all tires and the chassis, plus a subtle natural reflection on the matte showroom floor. " +
        "Remove all parking lot clutter, fences, light poles, and outdoor background cars.";
      break;
    case "white_oem_cyclorama":
      scenePrompt =
        "Place the hero car inside an official German OEM (BMW / Mercedes-Benz / Porsche) bright white-and-pearl-gray seamless infinity cyclorama photography studio. " +
        "Clean curved matte-white backdrop cove with soft overhead diffused bank lighting, crisp reflections across the paintwork, " +
        "and physically grounded soft contact shadows directly underneath all four tires and chassis (never floating). " +
        "True-to-life neutral color balance and razor-sharp detail on rims, headlights, and body lines.";
      break;
    case "dark_obsidian_studio":
      scenePrompt =
        "Place the hero car inside an exclusive dark obsidian luxury photography studio. " +
        "Deep charcoal-black seamless studio walls, large soft rectangular overhead rim-light softbox illuminating the sculpted roof, hood, and side body creases, " +
        "dark satin epoxy studio floor with subtle glossy reflection of the lower bumper and rims, and deep physically grounded tire contact shadows. " +
        "Editorial luxury commercial car photography aesthetic with zero visual clutter.";
      break;
    case "pro_outdoor_cleanup":
      scenePrompt =
        "Keep the real outdoor location and ground perspective, but perform a master Adobe Lightroom & Photoshop Pro dealership retouch: " +
        "cleanly remove distracting background clutter (light poles sticking out behind the roof, messy fences, trash, distracting oil stains on asphalt), " +
        "replace flat dull overcast gray sky with a natural crisp European late-afternoon sky with soft dimensional clouds, " +
        "apply circular polarizer (CPL) glare reduction on glass and clearcoat, open up shadows in the wheels/wheel-wells, " +
        "and subtly soften distant background depth-of-field so the hero car pops in crisp 3D clarity.";
      break;
    case "sunset_varna_promenade":
      scenePrompt =
        "Place the hero car on a clean, upscale European seaside stone/asphalt promenade overlooking a calm twilight coastal horizon at golden hour. " +
        "Warm golden-amber low sunset rim lighting kissing the car's body lines, deep indigo-and-warm-peach sky gradient, " +
        "clean asphalt with realistic elongated golden-hour tire shadows and reflections, commercial magazine hero cover look.";
      break;
    case "interior_detail_pro":
      scenePrompt =
        "Perform a master commercial automotive interior HDR retouch on this cabin photograph while preserving 100% of the exact dashboard, steering wheel, seats, displays, buttons, and materials: " +
        "perfectly balance any blown-out bright exterior light seen through the windows into a clean soft neutral outdoor tone, " +
        "gently lift dark shadows across leather seats, stitching, door cards, and footwells without losing deep luxury blacks, " +
        "remove harsh glare/dust haze on infotainment screens and piano-black trim, and sharpen leather grain, stitching, and aluminum/carbon accents.";
      break;
  }

  const perPhotoCalibration = opts.photoDiagnosisPrompt?.trim()
    ? `UNIQUE PER-PHOTO CALIBRATION FOR THIS EXACT FRAME: ${opts.photoDiagnosisPrompt.trim()} `
    : "";

  return (
    `Master commercial automotive dealership photograph. ${carContext}${strictCarGuard}${scenePrompt} ` +
    `${perPhotoCalibration}` +
    `${effectiveScene === "interior_detail_pro" ? "" : plateInstruction}` +
    "Output a sharp, noise-free, photorealistic commercial photograph with natural exposure, true OEM colors, and zero watermarks or text artifacts."
  );
}

export interface GeminiAiPhotoEnhanceResult {
  ok: boolean;
  imageBase64?: string;
  mimeType?: string;
  modelUsed?: string;
  latencyMs: number;
  error?: string;
}

/**
 * Calls Google Gemini Native Image Editing (`gemini-3-pro-image` / `gemini-3.1-flash-image` / `gemini-2.5-flash-image`)
 * with automatic latest-model discovery and graceful multi-model failover.
 */
export async function enhanceCarPhotoWithGeminiAi(params: {
  imageBase64: string;
  mimeType?: string;
  apiKey: string;
  sceneId: PhotoStudioAiSceneId;
  qualityTier?: PhotoStudioAiQualityTier;
  shotZone?: "exterior" | "interior";
  replaceLicensePlate?: boolean;
  plateText?: string;
  carTitleHint?: string;
  photoDiagnosisPrompt?: string;
  timeoutMs?: number;
}): Promise<GeminiAiPhotoEnhanceResult> {
  const startedAt = Date.now();
  const cleanKey = String(params.apiKey || "").trim();
  if (!cleanKey || cleanKey.length < 12 || cleanKey.includes("••••")) {
    return {
      ok: false,
      latencyMs: Date.now() - startedAt,
      error: "Липсва валиден Gemini API ключ. Въведете го в Настройки или използвайте локалните Pro WebGL режими.",
    };
  }

  const surface = params.qualityTier === "fast" ? "image_fast" : "image_pro";
  const models = await resolveLatestGeminiModels(cleanKey, surface);
  const prompt = buildPhotoStudioAiPrompt({
    sceneId: params.sceneId,
    shotZone: params.shotZone,
    replaceLicensePlate: params.replaceLicensePlate,
    plateText: params.plateText,
    carTitleHint: params.carTitleHint,
    photoDiagnosisPrompt: params.photoDiagnosisPrompt,
  });

  const mimeType = params.mimeType || "image/jpeg";
  const cleanB64 = params.imageBase64.replace(/^data:image\/[a-zA-Z0-9+.-]+;base64,/, "");
  const timeoutMs = params.timeoutMs ?? 45000;
  const errors: string[] = [];

  for (const modelId of models.slice(0, 4)) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
        modelId,
      )}:generateContent?key=${encodeURIComponent(cleanKey)}`;

      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: controller.signal,
        body: JSON.stringify({
          contents: [
            {
              parts: [
                {
                  inline_data: {
                    mime_type: mimeType,
                    data: cleanB64,
                  },
                },
                { text: prompt },
              ],
            },
          ],
          generationConfig: {
            responseModalities: ["IMAGE"],
          },
        }),
      });

      const json: any = await res.json().catch(() => ({}));
      if (!res.ok) {
        const msg = json?.error?.message || `HTTP ${res.status}`;
        errors.push(`${modelId}: ${msg}`);
        continue;
      }

      const parts: any[] = json?.candidates?.[0]?.content?.parts || [];
      const imgPart =
        [...parts]
          .reverse()
          .find((p) => !p?.thought && (p?.inlineData?.data || p?.inline_data?.data)) ||
        parts.find((p) => p?.inlineData?.data || p?.inline_data?.data);
      const outB64: string | undefined = imgPart?.inlineData?.data || imgPart?.inline_data?.data;
      const outMime: string =
        imgPart?.inlineData?.mimeType || imgPart?.inline_data?.mime_type || "image/jpeg";

      if (outB64 && outB64.length > 512) {
        return {
          ok: true,
          imageBase64: outB64,
          mimeType: outMime,
          modelUsed: modelId,
          latencyMs: Date.now() - startedAt,
        };
      }
      errors.push(`${modelId}: празен отговор без изображение`);
    } catch (err: any) {
      const msg =
        err?.name === "AbortError"
          ? `timeout (${Math.round(timeoutMs / 1000)}s)`
          : err?.message || String(err);
      errors.push(`${modelId}: ${msg}`);
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    ok: false,
    latencyMs: Date.now() - startedAt,
    error: `Gemini AI Studio не успя да обработи снимката (${errors.slice(0, 2).join(" | ")})`,
  };
}

export interface DetectedLicensePlateBox {
  found: boolean;
  centerX: number; // 0..1
  centerY: number; // 0..1
  width: number; // 0..1
  height: number; // 0..1
  rotationDeg: number; // -25..+25
  skewXDeg: number; // -30..+30
  confidence: number; // 0..1
  modelUsed?: string;
}

/**
 * Uses Gemini HD Vision (`responseSchema`) to locate the hero vehicle's front/rear license plate
 * bounding box & perspective tilt so the vector `IS AUTO • ВАРНА` dealership plate snaps right on top.
 */
export async function detectLicensePlateBoxWithGeminiVision(params: {
  imageBase64: string;
  mimeType?: string;
  apiKey: string;
  timeoutMs?: number;
}): Promise<DetectedLicensePlateBox> {
  const notFound: DetectedLicensePlateBox = {
    found: false,
    centerX: 0.32,
    centerY: 0.67,
    width: 0.16,
    height: 0.045,
    rotationDeg: 0,
    skewXDeg: 0,
    confidence: 0,
  };

  const cleanKey = String(params.apiKey || "").trim();
  if (!cleanKey || cleanKey.length < 12 || cleanKey.includes("••••")) {
    return notFound;
  }

  const models = await resolveLatestGeminiModels(cleanKey, "vision");
  const cleanB64 = params.imageBase64.replace(/^data:image\/[a-zA-Z0-9+.-]+;base64,/, "");
  const timeoutMs = params.timeoutMs ?? 15000;

  const prompt =
    "Inspect this car photo and detect the license plate (or front/rear license plate mounting recess) on the MAIN HERO CAR ONLY (ignore background cars). " +
    "Return normalized coordinates in [0..1] relative to image width/height: centerX, centerY, width, height, plus rotationDeg (-25..25) and horizontal perspective skewXDeg (-30..30). " +
    "If no plate or plate mounting area is visible (e.g. interior shot or wheel close-up), set found=false.";

  for (const modelId of models.slice(0, 3)) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
        modelId,
      )}:generateContent?key=${encodeURIComponent(cleanKey)}`;

      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: controller.signal,
        body: JSON.stringify({
          contents: [
            {
              parts: [
                {
                  inline_data: {
                    mime_type: params.mimeType || "image/jpeg",
                    data: cleanB64,
                  },
                },
                { text: prompt },
              ],
            },
          ],
          generationConfig: {
            responseMimeType: "application/json",
            responseSchema: {
              type: "OBJECT",
              properties: {
                found: { type: "BOOLEAN" },
                centerX: { type: "NUMBER" },
                centerY: { type: "NUMBER" },
                width: { type: "NUMBER" },
                height: { type: "NUMBER" },
                rotationDeg: { type: "NUMBER" },
                skewXDeg: { type: "NUMBER" },
                confidence: { type: "NUMBER" },
              },
              required: ["found", "centerX", "centerY", "width", "height"],
            },
          },
        }),
      });

      if (!res.ok) continue;
      const json: any = await res.json().catch(() => ({}));
      const parts: any[] = json?.candidates?.[0]?.content?.parts || [];
      const textPart = parts.find((p) => !p?.thought && typeof p?.text === "string" && p.text.trim());
      const txt = textPart?.text;
      if (!txt) continue;
      const parsed = JSON.parse(txt);
      if (typeof parsed?.found !== "boolean") continue;
      if (!parsed.found) {
        return { ...notFound, modelUsed: modelId };
      }

      const clampRange = (v: number, lo: number, hi: number, fb: number) =>
        Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : fb;

      return {
        found: true,
        centerX: clampRange(Number(parsed.centerX), 0.05, 0.95, 0.5),
        centerY: clampRange(Number(parsed.centerY), 0.15, 0.95, 0.68),
        width: clampRange(Number(parsed.width), 0.05, 0.45, 0.16),
        height: clampRange(Number(parsed.height), 0.02, 0.16, 0.045),
        rotationDeg: clampRange(Number(parsed.rotationDeg), -25, 25, 0),
        skewXDeg: clampRange(Number(parsed.skewXDeg), -30, 30, 0),
        confidence: clampRange(Number(parsed.confidence), 0, 1, 0.85),
        modelUsed: modelId,
      };
    } catch {
      continue;
    } finally {
      clearTimeout(timer);
    }
  }

  return notFound;
}
