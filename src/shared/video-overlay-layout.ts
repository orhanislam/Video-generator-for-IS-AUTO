import type { VideoAspectRatio, VideoFramingMode } from "./types.js";

/**
 * IS AUTO Varna — Unified Car Stage & Overlay Position Layout Engine
 *
 * Allows full user control over:
 * 1. Keeping the car 100% visible in an unobstructed window (`car_stage` vs `full_bleed`, plus vertical shift & scale)
 * 2. Placing writings/titles/specs ABOVE (`"above"`) or BELOW (`"below"`) the car + exact Y% / X% fine positioning
 * 3. Placing prices/VAT/leasing/contact ABOVE (`"above"`) or BELOW (`"below"`) the car + exact Y% / X% fine positioning
 * 4. Placing dynamic subtitles ABOVE (`"above"`) or BELOW (`"below"`) the car + exact Y% / X% fine positioning
 *
 * Shared 1:1 across Live Previews, Browser WebCodecs/Canvas Renderers, and Node.js / FFmpeg Cloud Renderers.
 */

export type OverlayVerticalPlacement = "above" | "below";
export type CarVisibilityMode = "auto" | "car_stage" | "full_bleed";

export type OverlayLayoutPresetId =
  | "car_center_classic"
  | "all_below_car"
  | "info_above_subs_below"
  | "subs_above_price_below";

export interface VideoOverlayLayoutConfig {
  /** How the car is framed: `car_stage` keeps the car inside an unobstructed stage window; `full_bleed` fills 9:16; `auto` uses studio default. */
  carVisibilityMode: CarVisibilityMode;
  /** Fine vertical shift of the car stage center in % of frame height (-24 .. +24, default 0). */
  carOffsetYPct: number;
  /** Fine scale multiplier for the car inside `car_stage` (0.72 .. 1.28, default 1.0). */
  carScale: number;

  /** Where writings/title/specs sit relative to the car ("above" = Над колата, "below" = Под колата). */
  titlePlacement: OverlayVerticalPlacement;
  /** Optional explicit top Y anchor in % of frame height (4 .. 90) set by dragging or slider (`null` = automatic clean zone stacking). */
  titleYPct: number | null;
  /** Horizontal shift in % of frame width (-28 .. +28, default 0). */
  titleOffsetXPct: number;

  /** Where prices, VAT, contact & 20% leasing sit relative to the car ("above" = Над колата, "below" = Под колата). */
  pricePlacement: OverlayVerticalPlacement;
  /** Optional explicit top Y anchor in % of frame height (4 .. 90) set by dragging or slider (`null` = automatic clean zone stacking). */
  priceYPct: number | null;
  /** Horizontal shift in % of frame width (-28 .. +28, default 0). */
  priceOffsetXPct: number;

  /** Where dynamic subtitles sit relative to the car ("below" = Под колата, "above" = Над колата). */
  subtitlePlacement: OverlayVerticalPlacement;
  /** Optional explicit top/center Y anchor in % of frame height (6 .. 92) set by dragging or slider (`null` = automatic clean zone stacking). */
  subtitleYPct: number | null;
  /** Horizontal shift in % of frame width (-28 .. +28, default 0). */
  subtitleOffsetXPct: number;

  /** Keep elements clamped clear of TikTok / Reels / Shorts UI chrome when true (default true; false allows full-edge freedom). */
  keepInsideSafeZone: boolean;
}

export const DEFAULT_PHOTO_OVERLAY_LAYOUT: VideoOverlayLayoutConfig = {
  carVisibilityMode: "auto",
  carOffsetYPct: 0,
  carScale: 1,
  titlePlacement: "above",
  titleYPct: null,
  titleOffsetXPct: 0,
  pricePlacement: "below",
  priceYPct: null,
  priceOffsetXPct: 0,
  subtitlePlacement: "below",
  subtitleYPct: null,
  subtitleOffsetXPct: 0,
  keepInsideSafeZone: true,
};

/**
 * Default for Clip Director keeps classic top hero/compact header + bottom subtitles when untouched
 * (100% backwards-compatible with existing safe-zone unit tests), while immediately letting the user
 * switch `pricePlacement` / `titlePlacement` / `subtitlePlacement` or `carVisibilityMode: "car_stage"`.
 */
export const DEFAULT_CLIP_OVERLAY_LAYOUT: VideoOverlayLayoutConfig = {
  carVisibilityMode: "auto",
  carOffsetYPct: 0,
  carScale: 1,
  titlePlacement: "above",
  titleYPct: null,
  titleOffsetXPct: 0,
  pricePlacement: "above",
  priceYPct: null,
  priceOffsetXPct: 0,
  subtitlePlacement: "below",
  subtitleYPct: null,
  subtitleOffsetXPct: 0,
  keepInsideSafeZone: true,
};

export const DEFAULT_PRESENTER_OVERLAY_LAYOUT: VideoOverlayLayoutConfig = {
  carVisibilityMode: "auto",
  carOffsetYPct: 0,
  carScale: 1,
  titlePlacement: "above",
  titleYPct: null,
  titleOffsetXPct: 0,
  pricePlacement: "below",
  priceYPct: null,
  priceOffsetXPct: 0,
  subtitlePlacement: "below",
  subtitleYPct: null,
  subtitleOffsetXPct: 0,
  keepInsideSafeZone: true,
};

export interface OverlayLayoutPresetSpec {
  id: OverlayLayoutPresetId;
  labelBg: string;
  descBg: string;
  patch: Partial<VideoOverlayLayoutConfig>;
}

export const OVERLAY_LAYOUT_PRESETS: ReadonlyArray<OverlayLayoutPresetSpec> = [
  {
    id: "car_center_classic",
    labelBg: "🚗 Кола в средата",
    descBg: "Заглавие над колата • Цени и субтитри под колата (100% видима кола)",
    patch: {
      carVisibilityMode: "car_stage",
      carOffsetYPct: 0,
      carScale: 1,
      titlePlacement: "above",
      titleYPct: null,
      titleOffsetXPct: 0,
      pricePlacement: "below",
      priceYPct: null,
      priceOffsetXPct: 0,
      subtitlePlacement: "below",
      subtitleYPct: null,
      subtitleOffsetXPct: 0,
    },
  },
  {
    id: "all_below_car",
    labelBg: "⬇️ Всичко под колата",
    descBg: "Чиста кола в горната част • Писания, цени и субтитри под нея",
    patch: {
      carVisibilityMode: "car_stage",
      carOffsetYPct: 0,
      carScale: 1,
      titlePlacement: "below",
      titleYPct: null,
      titleOffsetXPct: 0,
      pricePlacement: "below",
      priceYPct: null,
      priceOffsetXPct: 0,
      subtitlePlacement: "below",
      subtitleYPct: null,
      subtitleOffsetXPct: 0,
    },
  },
  {
    id: "info_above_subs_below",
    labelBg: "⬆️ Писания и цени горе",
    descBg: "Заглавие и цени над колата • Колата в средата • Субтитри отдолу",
    patch: {
      carVisibilityMode: "car_stage",
      carOffsetYPct: 0,
      carScale: 1,
      titlePlacement: "above",
      titleYPct: null,
      titleOffsetXPct: 0,
      pricePlacement: "above",
      priceYPct: null,
      priceOffsetXPct: 0,
      subtitlePlacement: "below",
      subtitleYPct: null,
      subtitleOffsetXPct: 0,
    },
  },
  {
    id: "subs_above_price_below",
    labelBg: "💬 Субтитри над колата",
    descBg: "Заглавие и субтитри над колата • Цени и лизинг под колата",
    patch: {
      carVisibilityMode: "car_stage",
      carOffsetYPct: 0,
      carScale: 1,
      titlePlacement: "above",
      titleYPct: null,
      titleOffsetXPct: 0,
      pricePlacement: "below",
      priceYPct: null,
      priceOffsetXPct: 0,
      subtitlePlacement: "above",
      subtitleYPct: null,
      subtitleOffsetXPct: 0,
    },
  },
];

function clampNum(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function round1(v: number): number {
  return Math.round(v * 10) / 10;
}

function round2(v: number): number {
  return Math.round(v * 100) / 100;
}

export function normalizeVideoOverlayLayout(
  raw?: Partial<VideoOverlayLayoutConfig> | null,
  defaults: VideoOverlayLayoutConfig = DEFAULT_PHOTO_OVERLAY_LAYOUT,
): VideoOverlayLayoutConfig {
  const validVis: CarVisibilityMode[] = ["auto", "car_stage", "full_bleed"];
  const validPlace: OverlayVerticalPlacement[] = ["above", "below"];

  const carVisibilityMode =
    raw?.carVisibilityMode && validVis.includes(raw.carVisibilityMode)
      ? raw.carVisibilityMode
      : defaults.carVisibilityMode;

  const rawCarY = Number(raw?.carOffsetYPct);
  const carOffsetYPct = Number.isFinite(rawCarY)
    ? round1(clampNum(rawCarY, -28, 28))
    : defaults.carOffsetYPct;

  const rawCarScale = Number(raw?.carScale);
  const carScale = Number.isFinite(rawCarScale)
    ? round2(clampNum(rawCarScale, 0.72, 1.28))
    : defaults.carScale;

  const titlePlacement =
    raw?.titlePlacement && validPlace.includes(raw.titlePlacement)
      ? raw.titlePlacement
      : defaults.titlePlacement;

  const titleYPct =
    raw?.titleYPct === null
      ? null
      : typeof raw?.titleYPct === "number" && Number.isFinite(raw.titleYPct)
        ? round1(clampNum(raw.titleYPct, 3, 92))
        : defaults.titleYPct;

  const rawTitleX = Number(raw?.titleOffsetXPct);
  const titleOffsetXPct = Number.isFinite(rawTitleX)
    ? round1(clampNum(rawTitleX, -32, 32))
    : defaults.titleOffsetXPct;

  const pricePlacement =
    raw?.pricePlacement && validPlace.includes(raw.pricePlacement)
      ? raw.pricePlacement
      : defaults.pricePlacement;

  const priceYPct =
    raw?.priceYPct === null
      ? null
      : typeof raw?.priceYPct === "number" && Number.isFinite(raw.priceYPct)
        ? round1(clampNum(raw.priceYPct, 3, 92))
        : defaults.priceYPct;

  const rawPriceX = Number(raw?.priceOffsetXPct);
  const priceOffsetXPct = Number.isFinite(rawPriceX)
    ? round1(clampNum(rawPriceX, -32, 32))
    : defaults.priceOffsetXPct;

  const subtitlePlacement =
    raw?.subtitlePlacement && validPlace.includes(raw.subtitlePlacement)
      ? raw.subtitlePlacement
      : defaults.subtitlePlacement;

  const subtitleYPct =
    raw?.subtitleYPct === null
      ? null
      : typeof raw?.subtitleYPct === "number" && Number.isFinite(raw.subtitleYPct)
        ? round1(clampNum(raw.subtitleYPct, 4, 94))
        : defaults.subtitleYPct;

  const rawSubX = Number(raw?.subtitleOffsetXPct);
  const subtitleOffsetXPct = Number.isFinite(rawSubX)
    ? round1(clampNum(rawSubX, -32, 32))
    : defaults.subtitleOffsetXPct;

  const keepInsideSafeZone =
    typeof raw?.keepInsideSafeZone === "boolean"
      ? raw.keepInsideSafeZone
      : defaults.keepInsideSafeZone;

  return {
    carVisibilityMode,
    carOffsetYPct,
    carScale,
    titlePlacement,
    titleYPct,
    titleOffsetXPct,
    pricePlacement,
    priceYPct,
    priceOffsetXPct,
    subtitlePlacement,
    subtitleYPct,
    subtitleOffsetXPct,
    keepInsideSafeZone,
  };
}

export function isDefaultOverlayLayout(
  raw: Partial<VideoOverlayLayoutConfig> | null | undefined,
  defaults: VideoOverlayLayoutConfig,
): boolean {
  if (!raw) return true;
  const norm = normalizeVideoOverlayLayout(raw, defaults);
  return (
    norm.carVisibilityMode === defaults.carVisibilityMode &&
    norm.carOffsetYPct === defaults.carOffsetYPct &&
    norm.carScale === defaults.carScale &&
    norm.titlePlacement === defaults.titlePlacement &&
    norm.titleYPct === defaults.titleYPct &&
    norm.titleOffsetXPct === defaults.titleOffsetXPct &&
    norm.pricePlacement === defaults.pricePlacement &&
    norm.priceYPct === defaults.priceYPct &&
    norm.priceOffsetXPct === defaults.priceOffsetXPct &&
    norm.subtitlePlacement === defaults.subtitlePlacement &&
    norm.subtitleYPct === defaults.subtitleYPct &&
    norm.subtitleOffsetXPct === defaults.subtitleOffsetXPct &&
    norm.keepInsideSafeZone === defaults.keepInsideSafeZone
  );
}

export interface ResolvedOverlayBlockRect {
  leftX: number;
  rightX: number;
  width: number;
  centerX: number;
  topY: number;
  height: number;
  bottomY: number;
  centerY: number;
}

export interface ResolvedPhotoVideoLayout {
  width: number;
  height: number;
  isVertical: boolean;
  effectiveFramingMode: VideoFramingMode;
  safeTopY: number;
  safeBottomY: number;
  /**
   * Lowest Y the subtitle box may reach. Equals `safeBottomY` for the untouched default, but when the user
   * slides subtitles manually (safe zone ON) it extends to ~1440/1920 — TikTok only covers the last ~480px.
   */
  subtitleBottomLimitY: number;
  titleBlock: ResolvedOverlayBlockRect;
  priceBlock: ResolvedOverlayBlockRect;
  subtitleBlock: ResolvedOverlayBlockRect;
  carStage: ResolvedOverlayBlockRect;
  carFullBleedPanOffsetY: number;
}

/**
 * Computes exact, non-overlapping pixel coordinates for Photo Video Studio (9:16 `1080×1920` and 16:9 `1920×1080`).
 *
 * When untouched (`DEFAULT_PHOTO_OVERLAY_LAYOUT`), reproduces the exact proven safe-zone coordinates
 * (`titleTopY = 332`, `carStage = stageTopY..894`, `priceTopY = 904`, `subtitleTopY = 1114`).
 * When the user moves writings, prices, or subtitles `"above"` or `"below"` the car — or drags/slides
 * `titleYPct`, `priceYPct`, `subtitleYPct`, `carOffsetYPct`, `carScale` — dynamically solves the unobstructed
 * Car Stage window and exact block positions!
 */
export function resolvePhotoVideoOverlayLayout(params: {
  W: number;
  H: number;
  aspectRatio: VideoAspectRatio;
  framingMode: VideoFramingMode;
  layout?: Partial<VideoOverlayLayoutConfig> | null;
  titleBlockHeightPx?: number;
  priceBlockHeightPx?: number;
  subtitleBlockHeightPx?: number;
}): ResolvedPhotoVideoLayout {
  const { W, H, aspectRatio, framingMode } = params;
  const cfg = normalizeVideoOverlayLayout(params.layout, DEFAULT_PHOTO_OVERLAY_LAYOUT);
  const isVertical = aspectRatio === "9:16";

  const effectiveFramingMode: VideoFramingMode =
    cfg.carVisibilityMode === "car_stage"
      ? "cinema_stage"
      : cfg.carVisibilityMode === "full_bleed"
        ? "full_bleed_pan"
        : framingMode;

  if (isVertical) {
    const sx = W / 1080;
    const sy = H / 1920;

    // Safe bounds in 1080x1920 space
    const safeTopY = cfg.keepInsideSafeZone ? Math.round(332 * sy) : Math.round(56 * sy);
    const safeBottomY = cfg.keepInsideSafeZone ? Math.round(1288 * sy) : Math.round(1864 * sy);
    const lowerZoneStartY = Math.round(640 * sy);

    const colWidthForY = (topY: number, h: number) => {
      if (!cfg.keepInsideSafeZone) {
        const left = Math.round(48 * sx);
        const right = W - left;
        return { minLeft: left, maxRight: right, baseLeft: left, baseRight: right };
      }
      const left = Math.round(132 * sx);
      const isLower = topY + h > lowerZoneStartY;
      const right = isLower ? Math.round(830 * sx) : W - left;
      return {
        minLeft: Math.round(36 * sx),
        maxRight: isLower ? Math.round(830 * sx) : W - Math.round(36 * sx),
        baseLeft: left,
        baseRight: right,
      };
    };

    const titleH = Math.max(
      Math.round(56 * sy),
      Math.round(params.titleBlockHeightPx ?? 156 * sy),
    );
    const priceH = Math.max(
      0,
      Math.round(params.priceBlockHeightPx ?? 196 * sy),
    );
    const subH = Math.max(
      0,
      Math.round(params.subtitleBlockHeightPx ?? 124 * sy),
    );
    const gap = Math.round(10 * sy);

    // Classic untouched fast path (pixel-identical to baseline safe-zone tests)
    const isUntouchedDefault = isDefaultOverlayLayout(cfg, DEFAULT_PHOTO_OVERLAY_LAYOUT);
    const subtitleBottomLimitY = isUntouchedDefault
      ? safeBottomY
      : cfg.keepInsideSafeZone
        ? Math.max(safeBottomY, Math.round(1440 * sy))
        : Math.round(1864 * sy);

    let titleTopY: number;
    let priceTopY: number;
    let subTopY: number;
    let autoCarTopY: number;
    let autoCarBottomY: number;

    if (isUntouchedDefault) {
      titleTopY = Math.round(332 * sy);
      autoCarTopY = titleTopY + titleH + Math.round(8 * sy);
      // Bottom-anchored stack: subtitles hug the bottom safe edge, price block sits right above them,
      // and the photo stage inherits all the remaining height (bigger photo, lower subtitles).
      if (subH > 0) {
        subTopY = safeBottomY - subH;
        priceTopY = priceH > 0 ? subTopY - Math.round(14 * sy) - priceH : Math.round(904 * sy);
      } else {
        subTopY = Math.round(1114 * sy);
        priceTopY = priceH > 0 ? safeBottomY - priceH : Math.round(904 * sy);
      }
      autoCarBottomY = priceH > 0 ? priceTopY - Math.round(10 * sy) : subH > 0 ? subTopY - Math.round(12 * sy) : safeBottomY;
    } else {
      // Group blocks into ABOVE car vs BELOW car
      let topCursor = safeTopY;
      const aboveHeights: Array<{ key: "title" | "price" | "sub"; h: number }> = [];
      const belowHeights: Array<{ key: "title" | "price" | "sub"; h: number }> = [];

      if (cfg.titlePlacement === "above") aboveHeights.push({ key: "title", h: titleH });
      else belowHeights.push({ key: "title", h: titleH });

      if (priceH > 0) {
        if (cfg.pricePlacement === "above") aboveHeights.push({ key: "price", h: priceH });
        else belowHeights.push({ key: "price", h: priceH });
      }

      // When the user slides the subtitles manually below the car, they leave the price/photo stack so the
      // stack can anchor to the safe bottom edge (bigger photo) while the subtitles sit even lower.
      const subtitleSlidesFreely =
        subH > 0 && cfg.subtitleYPct !== null && cfg.subtitlePlacement === "below" && cfg.keepInsideSafeZone;
      const slidSubTopY = subtitleSlidesFreely
        ? clampNum(
            Math.round(((cfg.subtitleYPct ?? 0) / 100) * H),
            safeTopY,
            Math.max(safeTopY, subtitleBottomLimitY - Math.min(subH, Math.round(140 * sy))),
          )
        : 0;
      const stackBottomY = subtitleSlidesFreely ? Math.min(safeBottomY, slidSubTopY - gap) : safeBottomY;

      if (subH > 0 && !subtitleSlidesFreely) {
        if (cfg.subtitlePlacement === "above") aboveHeights.push({ key: "sub", h: subH });
        else belowHeights.push({ key: "sub", h: subH });
      }

      const autoTopMap: Record<"title" | "price" | "sub", number> = {
        title: safeTopY,
        price: Math.round(904 * sy),
        sub: Math.round(1114 * sy),
      };

      for (const item of aboveHeights) {
        autoTopMap[item.key] = topCursor;
        topCursor += item.h + gap;
      }

      const totalBelowH =
        belowHeights.reduce((acc, it) => acc + it.h, 0) +
        Math.max(0, belowHeights.length - 1) * gap;

      // Keep minimum 320px car window in the middle so the car is ALWAYS clearly visible!
      const minCarWindowH = Math.round(320 * sy);
      const naturalCarBottom = Math.max(
        topCursor + minCarWindowH,
        stackBottomY - totalBelowH - (belowHeights.length > 0 ? gap : 0),
      );
      let bottomCursor = naturalCarBottom + (belowHeights.length > 0 ? gap : 0);
      for (const item of belowHeights) {
        autoTopMap[item.key] = bottomCursor;
        bottomCursor += item.h + gap;
      }

      titleTopY =
        cfg.titleYPct !== null
          ? Math.round((cfg.titleYPct / 100) * H)
          : autoTopMap.title;
      priceTopY =
        cfg.priceYPct !== null
          ? Math.round((cfg.priceYPct / 100) * H)
          : autoTopMap.price;
      subTopY =
        cfg.subtitleYPct !== null
          ? Math.round((cfg.subtitleYPct / 100) * H)
          : autoTopMap.sub;

      if (cfg.keepInsideSafeZone) {
        titleTopY = clampNum(titleTopY, safeTopY, Math.max(safeTopY, safeBottomY - titleH));
        if (priceH > 0) {
          priceTopY = clampNum(priceTopY, safeTopY, Math.max(safeTopY, safeBottomY - priceH));
        }
        if (subH > 0) {
          subTopY = clampNum(
            subTopY,
            safeTopY,
            Math.max(safeTopY, subtitleBottomLimitY - Math.min(subH, Math.round(140 * sy))),
          );
        }
      } else {
        titleTopY = clampNum(titleTopY, Math.round(24 * sy), H - titleH - Math.round(24 * sy));
        if (priceH > 0) {
          priceTopY = clampNum(priceTopY, Math.round(24 * sy), H - priceH - Math.round(24 * sy));
        }
        if (subH > 0) {
          subTopY = clampNum(subTopY, Math.round(24 * sy), H - Math.max(60, subH) - Math.round(24 * sy));
        }
      }

      // Compute unobstructed car stage window between the lowest "above" block and highest "below" block
      let aboveMaxBottom = safeTopY;
      let belowMinTop = safeBottomY;

      const registerBand = (placement: OverlayVerticalPlacement, y: number, h: number) => {
        if (h <= 0) return;
        const effAbove = y + h * 0.5 < H * 0.48 || (y === autoTopMap.title && placement === "above");
        if (placement === "above" && effAbove) {
          aboveMaxBottom = Math.max(aboveMaxBottom, y + h + Math.round(8 * sy));
        } else if (placement === "below" && y > aboveMaxBottom + Math.round(180 * sy)) {
          belowMinTop = Math.min(belowMinTop, y - Math.round(10 * sy));
        }
      };

      registerBand(cfg.titlePlacement, titleTopY, titleH);
      registerBand(cfg.pricePlacement, priceTopY, priceH);
      registerBand(cfg.subtitlePlacement, subTopY, subH);

      if (belowMinTop - aboveMaxBottom >= Math.round(280 * sy)) {
        autoCarTopY = aboveMaxBottom;
        autoCarBottomY = belowMinTop;
      } else {
        autoCarTopY = Math.round(380 * sy);
        autoCarBottomY = Math.round(960 * sy);
      }
    }

    const buildHorizRect = (
      topY: number,
      h: number,
      offsetXPct: number,
      forceFullHeaderWidth = false,
    ): ResolvedOverlayBlockRect => {
      const col = forceFullHeaderWidth
        ? {
            minLeft: cfg.keepInsideSafeZone ? Math.round(132 * sx) : Math.round(36 * sx),
            maxRight: cfg.keepInsideSafeZone ? W - Math.round(132 * sx) : W - Math.round(36 * sx),
            baseLeft: cfg.keepInsideSafeZone ? Math.round(132 * sx) : Math.round(48 * sx),
            baseRight: cfg.keepInsideSafeZone ? W - Math.round(132 * sx) : W - Math.round(48 * sx),
          }
        : colWidthForY(topY, h);
      const baseW = col.baseRight - col.baseLeft;
      const dx = Math.round((offsetXPct / 100) * W);
      const minL = cfg.keepInsideSafeZone ? Math.round(36 * sx) : Math.round(16 * sx);
      const maxR = col.maxRight;
      const clampedLeft = clampNum(col.baseLeft + dx, minL, Math.max(minL, maxR - baseW));
      const actualW = Math.min(baseW, Math.max(Math.round(260 * sx), maxR - clampedLeft));
      return {
        leftX: clampedLeft,
        rightX: clampedLeft + actualW,
        width: actualW,
        centerX: Math.round(clampedLeft + actualW / 2),
        topY,
        height: h,
        bottomY: topY + h,
        centerY: Math.round(topY + h / 2),
      };
    };

    const titleBlock = buildHorizRect(titleTopY, titleH, cfg.titleOffsetXPct);
    const priceBlock = buildHorizRect(priceTopY, Math.max(1, priceH), cfg.priceOffsetXPct);
    const subtitleBlock = buildHorizRect(subTopY, Math.max(1, subH), cfg.subtitleOffsetXPct);

    // Apply user carOffsetYPct & carScale to the Car Stage window
    const carBaseLeft = cfg.keepInsideSafeZone ? Math.round(132 * sx) : Math.round(44 * sx);
    const carBaseW = W - carBaseLeft * 2;
    const rawCarH = Math.max(Math.round(300 * sy), autoCarBottomY - autoCarTopY);
    const scaledCarW = Math.round(clampNum(carBaseW * cfg.carScale, 320 * sx, W - 24 * sx));
    const scaledCarH = Math.round(clampNum(rawCarH * cfg.carScale, 240 * sy, H * 0.72));
    const baseCarCenterY = (autoCarTopY + autoCarBottomY) * 0.5;
    const shiftedCarCenterY = clampNum(
      baseCarCenterY + (cfg.carOffsetYPct / 100) * H,
      scaledCarH * 0.5 + Math.round(40 * sy),
      H - scaledCarH * 0.5 - Math.round(40 * sy),
    );
    const carTopY = Math.round(shiftedCarCenterY - scaledCarH * 0.5);
    // Lower-half rows must stay clear of the TikTok/Reels right-hand action buttons (X > 830),
    // so a tall stage that reaches the lower zone is centred inside the same 132..830 column as the price block.
    const stageReachesLowerZone = cfg.keepInsideSafeZone && carTopY + scaledCarH > lowerZoneStartY;
    const lowerColLeft = Math.round(132 * sx);
    const lowerColW = Math.round(830 * sx) - lowerColLeft;
    const stageW = stageReachesLowerZone ? Math.min(scaledCarW, lowerColW) : scaledCarW;
    const carLeftX = stageReachesLowerZone
      ? Math.round(lowerColLeft + (lowerColW - stageW) * 0.5)
      : Math.round((W - scaledCarW) * 0.5);

    const carStage: ResolvedOverlayBlockRect = {
      leftX: carLeftX,
      rightX: carLeftX + stageW,
      width: stageW,
      centerX: Math.round(carLeftX + stageW / 2),
      topY: carTopY,
      height: scaledCarH,
      bottomY: carTopY + scaledCarH,
      centerY: Math.round(carTopY + scaledCarH / 2),
    };

    return {
      width: W,
      height: H,
      isVertical: true,
      effectiveFramingMode,
      safeTopY,
      safeBottomY,
      subtitleBottomLimitY,
      titleBlock,
      priceBlock,
      subtitleBlock,
      carStage,
      carFullBleedPanOffsetY: Math.round((cfg.carOffsetYPct / 100) * H),
    };
  }

  // 16:9 Horizontal Widescreen (1920 x 1080)
  const sx = W / 1920;
  const sy = H / 1080;
  const safeTopY = Math.round(26 * sy);
  const safeBottomY = Math.round(1054 * sy);
  const padX = Math.round(48 * sx);

  const titleH = Math.round(params.titleBlockHeightPx ?? 118 * sy);
  const priceH = Math.round(params.priceBlockHeightPx ?? 64 * sy);
  const subH = Math.round(params.subtitleBlockHeightPx ?? 96 * sy);

  const defaultTitleY = cfg.titlePlacement === "above" ? Math.round(28 * sy) : Math.round(810 * sy);
  const defaultPriceY = cfg.pricePlacement === "above" ? Math.round(28 * sy) : Math.round(820 * sy);
  const defaultSubY = cfg.subtitlePlacement === "above" ? Math.round(112 * sy) : Math.round(890 * sy);

  const titleTopY =
    cfg.titleYPct !== null
      ? clampNum(Math.round((cfg.titleYPct / 100) * H), safeTopY, H - titleH - 16)
      : defaultTitleY;
  const priceTopY =
    cfg.priceYPct !== null
      ? clampNum(Math.round((cfg.priceYPct / 100) * H), safeTopY, H - Math.max(48, priceH) - 16)
      : defaultPriceY;
  const subTopY =
    cfg.subtitleYPct !== null
      ? clampNum(Math.round((cfg.subtitleYPct / 100) * H), safeTopY, H - Math.max(60, subH) - 16)
      : defaultSubY;

  const dxTitle = Math.round((cfg.titleOffsetXPct / 100) * W);
  const dxPrice = Math.round((cfg.priceOffsetXPct / 100) * W);
  const dxSub = Math.round((cfg.subtitleOffsetXPct / 100) * W);

  const baseCarW = Math.round((W - 360 * sx) * cfg.carScale);
  const baseCarH = Math.round(706 * sy * cfg.carScale);
  const carCenterY = clampNum(
    Math.round(104 * sy + 353 * sy + (cfg.carOffsetYPct / 100) * H),
    baseCarH * 0.5 + 20,
    H - baseCarH * 0.5 - 20,
  );

  return {
    width: W,
    height: H,
    isVertical: false,
    effectiveFramingMode,
    safeTopY,
    safeBottomY,
    subtitleBottomLimitY: safeBottomY,
    titleBlock: {
      leftX: clampNum(padX + dxTitle, 16, W - 320),
      rightX: clampNum(W - padX + dxTitle, 340, W - 16),
      width: W - padX * 2,
      centerX: clampNum(Math.round(W / 2 + dxTitle), 200, W - 200),
      topY: titleTopY,
      height: titleH,
      bottomY: titleTopY + titleH,
      centerY: Math.round(titleTopY + titleH / 2),
    },
    priceBlock: {
      leftX: clampNum(padX + dxPrice, 16, W - 320),
      rightX: clampNum(W - padX + dxPrice, 340, W - 16),
      width: W - padX * 2,
      centerX: clampNum(Math.round(W / 2 + dxPrice), 200, W - 200),
      topY: priceTopY,
      height: priceH,
      bottomY: priceTopY + priceH,
      centerY: Math.round(priceTopY + priceH / 2),
    },
    subtitleBlock: {
      leftX: clampNum(Math.round(170 * sx) + dxSub, 20, W - 300),
      rightX: clampNum(W - Math.round(170 * sx) + dxSub, 320, W - 20),
      width: W - Math.round(340 * sx),
      centerX: clampNum(Math.round(W / 2 + dxSub), 220, W - 220),
      topY: subTopY,
      height: subH,
      bottomY: subTopY + subH,
      centerY: Math.round(subTopY + subH / 2),
    },
    carStage: {
      leftX: Math.round((W - baseCarW) / 2),
      rightX: Math.round((W + baseCarW) / 2),
      width: baseCarW,
      centerX: Math.round(W / 2),
      topY: Math.round(carCenterY - baseCarH / 2),
      height: baseCarH,
      bottomY: Math.round(carCenterY + baseCarH / 2),
      centerY: Math.round(carCenterY),
    },
    carFullBleedPanOffsetY: Math.round((cfg.carOffsetYPct / 100) * H),
  };
}

export interface ResolvedClipDirectorLayout {
  isUntouchedDefault: boolean;
  carVisibilityMode: CarVisibilityMode;
  /** Target car stage window in 1080×1920 when `carVisibilityMode === "car_stage"` (or `blur_bg`). */
  carStage: ResolvedOverlayBlockRect;
  /** Title / Brand / Zone header anchor (`leftX`, `rightX`, `topY`). */
  titleAnchor: {
    placement: OverlayVerticalPlacement;
    leftX: number;
    rightX: number;
    maxWidth: number;
    topY: number;
  };
  /** Price & 20% Leasing card anchor (`leftX`, `rightX`, `topY`, `separateFromTitle`). */
  priceAnchor: {
    placement: OverlayVerticalPlacement;
    separateFromTitle: boolean;
    leftX: number;
    rightX: number;
    maxWidth: number;
    topY: number;
  };
  /** Kinetic Subtitles anchor (`centerX`, `safeLeft`, `safeRight`, `maxOuterW`, `anchorCenterY`, `clipTopY`, `clipBottomY`). */
  subtitleAnchor: {
    placement: OverlayVerticalPlacement;
    centerX: number;
    safeLeft: number;
    safeRight: number;
    maxOuterW: number;
    anchorCenterY: number;
    clipTopY: number;
    clipBottomY: number;
  };
  /** Engine Sound Equalizer Pill top Y. */
  engineBadgeTopY: number;
}

/**
 * Solves exact 1080×1920 coordinates for Clip Director Studio (Browser & Server FFmpeg).
 */
export function resolveClipDirectorOverlayLayout(
  rawLayout?: Partial<VideoOverlayLayoutConfig> | null,
  W = 1080,
  H = 1920,
): ResolvedClipDirectorLayout {
  const cfg = normalizeVideoOverlayLayout(rawLayout, DEFAULT_CLIP_OVERLAY_LAYOUT);
  const untouched = isDefaultOverlayLayout(cfg, DEFAULT_CLIP_OVERLAY_LAYOUT);

  const sx = W / 1080;
  const sy = H / 1920;

  const safeTopY = cfg.keepInsideSafeZone ? Math.round(330 * sy) : Math.round(64 * sy);
  const safeBottomY = cfg.keepInsideSafeZone ? Math.round(1290 * sy) : Math.round(1850 * sy);
  const lowerZoneStartY = Math.round(640 * sy);

  const colBoundsAtY = (yTop: number, estH: number, offsetXPct: number) => {
    const baseLeft = cfg.keepInsideSafeZone ? Math.round(134 * sx) : Math.round(48 * sx);
    const isLower = cfg.keepInsideSafeZone && yTop + estH > lowerZoneStartY;
    const baseRight = cfg.keepInsideSafeZone
      ? isLower
        ? Math.round(828 * sx)
        : Math.round(946 * sx)
      : W - Math.round(48 * sx);
    const baseW = baseRight - baseLeft;
    const dx = Math.round((offsetXPct / 100) * W);
    const minL = cfg.keepInsideSafeZone ? Math.round(36 * sx) : Math.round(16 * sx);
    const maxR = cfg.keepInsideSafeZone
      ? isLower
        ? Math.round(830 * sx)
        : W - Math.round(36 * sx)
      : W - Math.round(16 * sx);
    const leftX = clampNum(baseLeft + dx, minL, Math.max(minL, maxR - Math.min(baseW, Math.round(360 * sx))));
    const rightX = Math.max(leftX + Math.round(300 * sx), Math.min(maxR, leftX + baseW));
    return { leftX, rightX, maxWidth: rightX - leftX };
  };

  if (untouched) {
    return {
      isUntouchedDefault: true,
      carVisibilityMode: "auto",
      carStage: {
        leftX: 0,
        rightX: W,
        width: W,
        centerX: Math.round(W / 2),
        topY: Math.round(470 * sy),
        height: Math.round(600 * sy),
        bottomY: Math.round(1070 * sy),
        centerY: Math.round(770 * sy),
      },
      titleAnchor: {
        placement: "above",
        leftX: Math.round(134 * sx),
        rightX: Math.round(946 * sx),
        maxWidth: Math.round(812 * sx),
        topY: Math.round(334 * sy),
      },
      priceAnchor: {
        placement: "above",
        separateFromTitle: false,
        leftX: Math.round(134 * sx),
        rightX: Math.round(828 * sx),
        maxWidth: Math.round(694 * sx),
        topY: Math.round(520 * sy),
      },
      subtitleAnchor: {
        placement: "below",
        centerX: Math.round(481 * sx),
        safeLeft: Math.round(132 * sx),
        safeRight: Math.round(830 * sx),
        maxOuterW: Math.round(698 * sx),
        anchorCenterY: Math.round(1192 * sy),
        clipTopY: Math.round(1072 * sy),
        clipBottomY: Math.round(1290 * sy),
      },
      engineBadgeTopY: Math.round(1010 * sy),
    };
  }

  // Dynamic zone solver when user customizes layout!
  const estTitleH = Math.round(148 * sy);
  const estPriceH = Math.round(176 * sy);
  const estSubH = Math.round(136 * sy);
  const gap = Math.round(12 * sy);

  const separatePriceFromTitle =
    cfg.pricePlacement !== cfg.titlePlacement ||
    cfg.priceYPct !== null ||
    cfg.titleYPct !== null ||
    Math.abs(cfg.priceOffsetXPct - cfg.titleOffsetXPct) > 0.5 ||
    cfg.carVisibilityMode === "car_stage";

  // Auto-stack ABOVE items from safeTopY down, and BELOW items above safeBottomY
  let topCur = safeTopY + Math.round(4 * sy);
  let autoTitleY = topCur;
  let autoPriceY = Math.round(936 * sy);
  let autoSubCenterY = Math.round(1198 * sy);

  if (cfg.titlePlacement === "above") {
    autoTitleY = topCur;
    topCur += estTitleH + gap;
  }
  if (cfg.pricePlacement === "above") {
    autoPriceY = separatePriceFromTitle ? topCur : autoTitleY + estTitleH + Math.round(8 * sy);
    topCur = autoPriceY + estPriceH + gap;
  }
  if (cfg.subtitlePlacement === "above") {
    autoSubCenterY = topCur + Math.round(estSubH * 0.5);
    topCur += estSubH + gap;
  }

  // Stack BELOW items bottom-up so they never exceed safeBottomY and leave maximum room for the car!
  let bottomCur = safeBottomY - Math.round(8 * sy);
  if (cfg.subtitlePlacement === "below") {
    autoSubCenterY = bottomCur - Math.round(estSubH * 0.5);
    bottomCur -= estSubH + gap;
  }
  if (cfg.pricePlacement === "below") {
    autoPriceY = bottomCur - estPriceH;
    bottomCur -= estPriceH + gap;
  }
  if (cfg.titlePlacement === "below") {
    autoTitleY = bottomCur - estTitleH;
    bottomCur -= estTitleH + gap;
  }

  const rawTitleTopY =
    cfg.titleYPct !== null ? Math.round((cfg.titleYPct / 100) * H) : autoTitleY;
  const rawPriceTopY =
    cfg.priceYPct !== null ? Math.round((cfg.priceYPct / 100) * H) : autoPriceY;
  const rawSubCenterY =
    cfg.subtitleYPct !== null ? Math.round((cfg.subtitleYPct / 100) * H) : autoSubCenterY;

  const minY = cfg.keepInsideSafeZone ? safeTopY : Math.round(28 * sy);
  const maxY = cfg.keepInsideSafeZone ? safeBottomY : H - Math.round(28 * sy);

  const titleTopY = clampNum(rawTitleTopY, minY, Math.max(minY, maxY - estTitleH));
  const priceTopY = clampNum(rawPriceTopY, minY, Math.max(minY, maxY - estPriceH));
  const subHalf = Math.round(72 * sy);
  const subCenterY = clampNum(rawSubCenterY, minY + subHalf, Math.max(minY + subHalf, maxY - subHalf));

  const titleBounds = colBoundsAtY(titleTopY, estTitleH, cfg.titleOffsetXPct);
  const priceBounds = colBoundsAtY(priceTopY, estPriceH, cfg.priceOffsetXPct);

  const subIsLower = cfg.keepInsideSafeZone && subCenterY + subHalf > lowerZoneStartY;
  const subSafeLeft = cfg.keepInsideSafeZone ? Math.round(132 * sx) : Math.round(36 * sx);
  const subSafeRight = cfg.keepInsideSafeZone
    ? subIsLower
      ? Math.round(830 * sx)
      : Math.round(948 * sx)
    : W - Math.round(36 * sx);
  const subMaxOuterW = subSafeRight - subSafeLeft;
  const subBaseCenterX = Math.round((subSafeLeft + subSafeRight) / 2);
  const subCenterX = clampNum(
    subBaseCenterX + Math.round((cfg.subtitleOffsetXPct / 100) * W),
    subSafeLeft + Math.round(140 * sx),
    subSafeRight - Math.round(140 * sx),
  );
  const subClipPad = Math.round(125 * sy);
  const subClipTopY = Math.max(minY, subCenterY - subClipPad);
  const subClipBottomY = Math.min(maxY, subCenterY + subClipPad);

  // Compute unobstructed Car Stage between the active "above" and "below" regions
  const autoCarTop = Math.max(minY, topCur);
  const autoCarBottom = Math.max(autoCarTop + Math.round(340 * sy), bottomCur);
  const baseCarH = clampNum(
    Math.round((autoCarBottom - autoCarTop) * cfg.carScale),
    Math.round(320 * sy),
    Math.round(1280 * sy),
  );
  const baseCarW = clampNum(
    Math.round(W * Math.min(1, 0.92 * cfg.carScale)),
    Math.round(420 * sx),
    W,
  );
  const baseCarMidY = (autoCarTop + autoCarBottom) * 0.5;
  const carMidY = clampNum(
    Math.round(baseCarMidY + (cfg.carOffsetYPct / 100) * H),
    Math.round(baseCarH * 0.5 + 30 * sy),
    Math.round(H - baseCarH * 0.5 - 30 * sy),
  );

  // Place engine badge cleanly just above subtitles (or below if subtitles are at top)
  const engineBadgeTopY =
    subCenterY > Math.round(700 * sy)
      ? Math.max(minY, subClipTopY - Math.round(62 * sy))
      : Math.min(maxY - Math.round(62 * sy), subClipBottomY + Math.round(8 * sy));

  return {
    isUntouchedDefault: false,
    carVisibilityMode: cfg.carVisibilityMode,
    carStage: {
      leftX: Math.round((W - baseCarW) / 2),
      rightX: Math.round((W + baseCarW) / 2),
      width: baseCarW,
      centerX: Math.round(W / 2),
      topY: Math.round(carMidY - baseCarH / 2),
      height: baseCarH,
      bottomY: Math.round(carMidY + baseCarH / 2),
      centerY: Math.round(carMidY),
    },
    titleAnchor: {
      placement: cfg.titlePlacement,
      leftX: titleBounds.leftX,
      rightX: titleBounds.rightX,
      maxWidth: titleBounds.maxWidth,
      topY: titleTopY,
    },
    priceAnchor: {
      placement: cfg.pricePlacement,
      separateFromTitle: separatePriceFromTitle,
      leftX: priceBounds.leftX,
      rightX: priceBounds.rightX,
      maxWidth: priceBounds.maxWidth,
      topY: priceTopY,
    },
    subtitleAnchor: {
      placement: cfg.subtitlePlacement,
      centerX: subCenterX,
      safeLeft: subSafeLeft,
      safeRight: subSafeRight,
      maxOuterW: subMaxOuterW,
      anchorCenterY: subCenterY,
      clipTopY: subClipTopY,
      clipBottomY: subClipBottomY,
    },
    engineBadgeTopY,
  };
}

export interface ResolvedPresenterLayout {
  isUntouchedDefault: boolean;
  carVisibilityMode: CarVisibilityMode;
  carStage: ResolvedOverlayBlockRect;
  brandBadgeTopY: number;
  brandBadgeCenterX: number;
  calloutTopY: number;
  calloutCenterX: number;
  subtitleCenterY: number;
  subtitleCenterX: number;
  subtitleSafeLeft: number;
  subtitleSafeRight: number;
  subtitleClipTop: number;
  subtitleClipBottom: number;
}

/**
 * Solves exact overlay & framing coordinates for Presenter Video Studio (9:16 `1080×1920` and 16:9 `1920×1080`).
 */
export function resolvePresenterOverlayLayout(params: {
  width: number;
  height: number;
  faceProtectionShift: boolean;
  layout?: Partial<VideoOverlayLayoutConfig> | null;
}): ResolvedPresenterLayout {
  const { width, height, faceProtectionShift } = params;
  const cfg = normalizeVideoOverlayLayout(params.layout, DEFAULT_PRESENTER_OVERLAY_LAYOUT);
  const untouched = isDefaultOverlayLayout(cfg, DEFAULT_PRESENTER_OVERLAY_LAYOUT);
  const isPortrait = height >= width;

  if (isPortrait) {
    const sx = width / 1080;
    const sy = height / 1920;
    const safeTop = cfg.keepInsideSafeZone ? Math.round(332 * sy) : Math.round(52 * sy);
    const safeBottom = cfg.keepInsideSafeZone ? Math.round(1290 * sy) : Math.round(1860 * sy);
    const lowerZoneStartY = Math.round(640 * sy);

    const defaultBrandY =
      cfg.titlePlacement === "above" ? Math.round(332 * sy) : Math.round(924 * sy);
    const defaultCalloutY =
      cfg.pricePlacement === "above" ? Math.round(402 * sy) : Math.round(996 * sy);
    const defaultSubCenterY =
      cfg.subtitlePlacement === "above"
        ? Math.round(472 * sy)
        : faceProtectionShift
          ? Math.round(1218 * sy)
          : Math.round(1186 * sy);

    const brandBadgeTopY =
      cfg.titleYPct !== null
        ? clampNum(Math.round((cfg.titleYPct / 100) * height), safeTop, safeBottom - Math.round(56 * sy))
        : defaultBrandY;
    const calloutTopY =
      cfg.priceYPct !== null
        ? clampNum(Math.round((cfg.priceYPct / 100) * height), safeTop, safeBottom - Math.round(56 * sy))
        : defaultCalloutY;
    const subtitleCenterY =
      cfg.subtitleYPct !== null
        ? clampNum(
            Math.round((cfg.subtitleYPct / 100) * height),
            safeTop + Math.round(60 * sy),
            safeBottom - Math.round(56 * sy),
          )
        : defaultSubCenterY;

    const brandIsLower = cfg.keepInsideSafeZone && brandBadgeTopY + Math.round(52 * sy) > lowerZoneStartY;
    const brandBaseCenter = brandIsLower ? Math.round(481 * sx) : Math.round(width / 2);
    const brandBadgeCenterX = clampNum(
      brandBaseCenter + Math.round((cfg.titleOffsetXPct / 100) * width),
      Math.round(180 * sx),
      (brandIsLower ? Math.round(830 * sx) : width - Math.round(60 * sx)) - Math.round(140 * sx),
    );

    const calloutIsLower = cfg.keepInsideSafeZone && calloutTopY + Math.round(54 * sy) > lowerZoneStartY;
    const calloutBaseCenter = calloutIsLower ? Math.round(481 * sx) : Math.round(width / 2);
    const calloutCenterX = clampNum(
      calloutBaseCenter + Math.round((cfg.priceOffsetXPct / 100) * width),
      Math.round(180 * sx),
      (calloutIsLower ? Math.round(830 * sx) : width - Math.round(60 * sx)) - Math.round(140 * sx),
    );

    const subIsLower = cfg.keepInsideSafeZone && subtitleCenterY + Math.round(65 * sy) > lowerZoneStartY;
    const subtitleSafeLeft = cfg.keepInsideSafeZone ? Math.round(132 * sx) : Math.round(36 * sx);
    const subtitleSafeRight = cfg.keepInsideSafeZone
      ? subIsLower
        ? Math.round(830 * sx)
        : Math.round(948 * sx)
      : width - Math.round(36 * sx);
    const subBaseCenter = subIsLower ? Math.round(481 * sx) : Math.round(width / 2);
    const subtitleCenterX = clampNum(
      subBaseCenter + Math.round((cfg.subtitleOffsetXPct / 100) * width),
      subtitleSafeLeft + Math.round(140 * sx),
      subtitleSafeRight - Math.round(140 * sx),
    );

    const subtitleClipTop = untouched
      ? Math.round(1060 * sy)
      : Math.max(safeTop - Math.round(12 * sy), subtitleCenterY - Math.round(135 * sy));
    const subtitleClipBottom = untouched
      ? Math.round(1290 * sy)
      : Math.min(safeBottom + Math.round(12 * sy), subtitleCenterY + Math.round(135 * sy));

    // Car stage window for optional `car_stage` framing in Presenter
    const carW = Math.round(clampNum(width * Math.min(1, 0.94 * cfg.carScale), 360 * sx, width));
    const carH = Math.round(clampNum(620 * sy * cfg.carScale, 280 * sy, 1360 * sy));
    const carMidY = clampNum(
      Math.round(720 * sy + (cfg.carOffsetYPct / 100) * height),
      Math.round(carH * 0.5 + 30 * sy),
      Math.round(height - carH * 0.5 - 30 * sy),
    );

    return {
      isUntouchedDefault: untouched,
      carVisibilityMode: cfg.carVisibilityMode,
      carStage: {
        leftX: Math.round((width - carW) / 2),
        rightX: Math.round((width + carW) / 2),
        width: carW,
        centerX: Math.round(width / 2),
        topY: Math.round(carMidY - carH / 2),
        height: carH,
        bottomY: Math.round(carMidY + carH / 2),
        centerY: Math.round(carMidY),
      },
      brandBadgeTopY,
      brandBadgeCenterX,
      calloutTopY,
      calloutCenterX,
      subtitleCenterY,
      subtitleCenterX,
      subtitleSafeLeft,
      subtitleSafeRight,
      subtitleClipTop,
      subtitleClipBottom,
    };
  }

  // 16:9 Landscape Presenter
  const sx = width / 1920;
  const sy = height / 1080;
  const safeTop = Math.round(32 * sy);
  const safeBottom = Math.round(1030 * sy);

  const defaultBrandY = cfg.titlePlacement === "above" ? Math.round(44 * sy) : Math.round(780 * sy);
  const defaultCalloutY = cfg.pricePlacement === "above" ? Math.round(112 * sy) : Math.round(height - 235 * sy);
  const defaultSubCenterY = cfg.subtitlePlacement === "above" ? Math.round(190 * sy) : Math.round(920 * sy);

  const brandBadgeTopY =
    cfg.titleYPct !== null
      ? clampNum(Math.round((cfg.titleYPct / 100) * height), safeTop, safeBottom - 56)
      : defaultBrandY;
  const calloutTopY =
    cfg.priceYPct !== null
      ? clampNum(Math.round((cfg.priceYPct / 100) * height), safeTop, safeBottom - 56)
      : defaultCalloutY;
  const subtitleCenterY =
    cfg.subtitleYPct !== null
      ? clampNum(Math.round((cfg.subtitleYPct / 100) * height), safeTop + 56, safeBottom - 56)
      : defaultSubCenterY;

  const subtitleSafeLeft = cfg.keepInsideSafeZone ? Math.round(220 * sx) : Math.round(48 * sx);
  const subtitleSafeRight = cfg.keepInsideSafeZone ? Math.round(1700 * sx) : width - Math.round(48 * sx);

  return {
    isUntouchedDefault: untouched,
    carVisibilityMode: cfg.carVisibilityMode,
    carStage: {
      leftX: 0,
      rightX: width,
      width,
      centerX: Math.round(width / 2),
      topY: 0,
      height,
      bottomY: height,
      centerY: Math.round(height / 2),
    },
    brandBadgeTopY,
    brandBadgeCenterX: clampNum(
      Math.round(width / 2 + (cfg.titleOffsetXPct / 100) * width),
      200,
      width - 200,
    ),
    calloutTopY,
    calloutCenterX: clampNum(
      Math.round(width / 2 + (cfg.priceOffsetXPct / 100) * width),
      200,
      width - 200,
    ),
    subtitleCenterY,
    subtitleCenterX: clampNum(
      Math.round(width / 2 + (cfg.subtitleOffsetXPct / 100) * width),
      subtitleSafeLeft + 180,
      subtitleSafeRight - 180,
    ),
    subtitleSafeLeft,
    subtitleSafeRight,
    subtitleClipTop: untouched ? Math.round(780 * sy) : Math.max(16, subtitleCenterY - Math.round(140 * sy)),
    subtitleClipBottom: untouched ? Math.round(1015 * sy) : Math.min(height - 16, subtitleCenterY + Math.round(140 * sy)),
  };
}
