/**
 * Pro 1080x1920 TikTok / Reels Cover Frame Generator
 * Captures the exact live frame under the playhead (video or photo) with centered,
 * TikTok-Safe IS AUTO branding, car title, price badge, and leasing line.
 */

import { IS_AUTO_DEALER } from "../shared/clip-director-engine";

export interface ProCoverCaptureOptions {
  mediaEl: HTMLVideoElement | HTMLImageElement | null;
  cssFilter?: string;
  carTitle: string;
  priceText?: string;
  leasingLine?: string;
  zoneLabel?: string;
  cropXRatio?: number;
  cropYRatio?: number;
  aspect?: "9:16" | "16:9";
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
) {
  const rad = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.arcTo(x + w, y, x + w, y + h, rad);
  ctx.arcTo(x + w, y + h, x, y + h, rad);
  ctx.arcTo(x, y + h, x, y, rad);
  ctx.arcTo(x, y, x + w, y, rad);
  ctx.closePath();
}

function fitEllipsisText(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
): string {
  const clean = (text || "").trim();
  if (!clean || ctx.measureText(clean).width <= maxWidth) return clean;
  let lo = 1;
  let hi = clean.length;
  let best = `${clean.slice(0, 1)}…`;
  while (lo <= hi) {
    const mid = Math.floor((lo + hi) / 2);
    const candidate = `${clean.slice(0, mid).trimEnd()}…`;
    if (ctx.measureText(candidate).width <= maxWidth) {
      best = candidate;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return best;
}

function wrapCoverTitle(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  maxLines: number,
): string[] {
  const words = (text || "").trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  const lines: string[] = [];
  let cur = words[0];
  for (let i = 1; i < words.length; i++) {
    const test = `${cur} ${words[i]}`;
    if (ctx.measureText(test).width <= maxWidth) {
      cur = test;
    } else {
      lines.push(fitEllipsisText(ctx, cur, maxWidth));
      cur = words[i];
      if (lines.length === maxLines - 1) {
        const rest = [cur, ...words.slice(i + 1)].join(" ");
        cur = fitEllipsisText(ctx, rest, maxWidth);
        break;
      }
    }
  }
  lines.push(fitEllipsisText(ctx, cur, maxWidth));
  return lines.slice(0, maxLines);
}

/**
 * Renders a crisp 1080×1920 (or 1920×1080) JPEG cover data URL + Blob from the active playhead frame.
 */
export async function captureProCoverFrame(
  opts: ProCoverCaptureOptions,
): Promise<{ dataUrl: string; blob: Blob; filename: string } | null> {
  const isLandscape = opts.aspect === "16:9";
  const W = isLandscape ? 1920 : 1080;
  const H = isLandscape ? 1080 : 1920;

  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;

  // Background fill
  ctx.fillStyle = "#08090d";
  ctx.fillRect(0, 0, W, H);

  const el = opts.mediaEl;
  const srcW =
    el && "videoWidth" in el
      ? el.videoWidth
      : el && "naturalWidth" in el
        ? el.naturalWidth
        : 0;
  const srcH =
    el && "videoHeight" in el
      ? el.videoHeight
      : el && "naturalHeight" in el
        ? el.naturalHeight
        : 0;

  if (el && srcW > 0 && srcH > 0) {
    let canExportMedia = true;
    try {
      const probe = document.createElement("canvas");
      probe.width = 2;
      probe.height = 2;
      const pctx = probe.getContext("2d");
      if (pctx) {
        pctx.drawImage(el, 0, 0, 2, 2);
        probe.toDataURL("image/png");
      }
    } catch {
      canExportMedia = false;
    }

    if (canExportMedia) {
      try {
        ctx.save();
        if (opts.cssFilter && opts.cssFilter !== "none") {
          ctx.filter = opts.cssFilter;
        }
        // Compute cover crop honoring cropXRatio / cropYRatio
        const targetAspect = W / H;
        const srcAspect = srcW / srcH;
        let sx = 0;
        let sy = 0;
        let sw = srcW;
        let sh = srcH;
        const cx = Math.max(0.08, Math.min(0.92, opts.cropXRatio ?? 0.5));
        const cy = Math.max(0.12, Math.min(0.88, opts.cropYRatio ?? 0.5));

        if (srcAspect > targetAspect) {
          sw = srcH * targetAspect;
          sx = Math.max(0, Math.min(srcW - sw, cx * srcW - sw / 2));
        } else {
          sh = srcW / targetAspect;
          sy = Math.max(0, Math.min(srcH - sh, cy * srcH - sh / 2));
        }
        ctx.drawImage(el, sx, sy, sw, sh, 0, 0, W, H);
        ctx.restore();
      } catch {
        // Cross-origin fallback: continue with dark studio cover card
      }
    }
  }

  // Subtle top & bottom luxury vignette so centered TikTok grid card pops
  const topGrad = ctx.createLinearGradient(0, 0, 0, H * 0.42);
  topGrad.addColorStop(0, "rgba(5, 7, 12, 0.72)");
  topGrad.addColorStop(1, "rgba(5, 7, 12, 0)");
  ctx.fillStyle = topGrad;
  ctx.fillRect(0, 0, W, H * 0.42);

  const botGrad = ctx.createLinearGradient(0, H * 0.55, 0, H);
  botGrad.addColorStop(0, "rgba(5, 7, 12, 0)");
  botGrad.addColorStop(1, "rgba(5, 7, 12, 0.88)");
  ctx.fillStyle = botGrad;
  ctx.fillRect(0, H * 0.55, W, H * 0.45);

  // Centered TikTok-Safe Cover Banner (visible in both 9:16 feed AND 3:4 profile grid!)
  const centerX = W / 2;
  const safeMaxW = isLandscape ? W * 0.72 : 760;
  const brandY = isLandscape ? 110 : 385;

  // IS AUTO Brand Pill
  ctx.save();
  ctx.font = "900 32px Inter, system-ui, sans-serif";
  const rawBrandLabel = `IS AUTO ВАРНА${opts.zoneLabel ? `  •  ${opts.zoneLabel.toUpperCase()}` : ""}`;
  const brandLabel = fitEllipsisText(ctx, rawBrandLabel, safeMaxW - 44);
  const brandW = Math.min(safeMaxW, ctx.measureText(brandLabel).width + 58);
  drawRoundedRect(ctx, centerX - brandW / 2, brandY - 28, brandW, 56, 28);
  ctx.fillStyle = "rgba(230, 46, 61, 0.94)";
  ctx.fill();
  ctx.fillStyle = "#ffffff";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(brandLabel, centerX, brandY, Math.max(120, brandW - 36));
  ctx.restore();

  // Car Title (centered, bold, drop-shadowed)
  const cleanTitle = (opts.carTitle || IS_AUTO_DEALER.name).trim();
  ctx.save();
  ctx.font = `900 ${isLandscape ? 64 : 62}px Inter, system-ui, sans-serif`;
  const titleLines = wrapCoverTitle(ctx, cleanTitle, safeMaxW, 2);
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.shadowColor = "rgba(0, 0, 0, 0.88)";
  ctx.shadowBlur = 20;
  ctx.shadowOffsetY = 4;
  ctx.fillStyle = "#ffffff";
  const titleStartY = brandY + 86;
  titleLines.forEach((line, i) => {
    ctx.fillText(line, centerX, titleStartY + i * 74, safeMaxW);
  });
  ctx.restore();

  // Price & Leasing Pill anchored in lower safe center (above TikTok caption bar)
  const priceY = isLandscape ? H - 180 : 1220;
  if (opts.priceText) {
    ctx.save();
    ctx.font = "900 54px Inter, system-ui, sans-serif";
    const fittedPrice = fitEllipsisText(ctx, opts.priceText, safeMaxW - 56);
    const pw = Math.min(safeMaxW, ctx.measureText(fittedPrice).width + 80);
    drawRoundedRect(ctx, centerX - pw / 2, priceY - 44, pw, 88, 22);
    ctx.fillStyle = "rgba(10, 12, 18, 0.88)";
    ctx.fill();
    ctx.lineWidth = 4;
    ctx.strokeStyle = "#e62e3d";
    ctx.stroke();
    ctx.fillStyle = "#ffffff";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(fittedPrice, centerX, priceY, Math.max(120, pw - 44));
    ctx.restore();
  }

  if (opts.leasingLine) {
    ctx.save();
    ctx.font = "800 30px Inter, system-ui, sans-serif";
    const fittedLeasing = fitEllipsisText(ctx, opts.leasingLine, safeMaxW - 40);
    const lw = Math.min(safeMaxW, ctx.measureText(fittedLeasing).width + 52);
    drawRoundedRect(ctx, centerX - lw / 2, priceY + 60, lw, 52, 16);
    ctx.fillStyle = "rgba(15, 23, 42, 0.86)";
    ctx.fill();
    ctx.fillStyle = "#fde68a";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(fittedLeasing, centerX, priceY + 86, Math.max(120, lw - 32));
    ctx.restore();
  }

  // Dealer Phone Footer inside Safe Zone
  ctx.save();
  ctx.font = "800 28px Inter, system-ui, sans-serif";
  ctx.fillStyle = "rgba(241, 245, 249, 0.9)";
  ctx.textAlign = "center";
  ctx.shadowColor = "rgba(0,0,0,0.85)";
  ctx.shadowBlur = 10;
  const fittedFooter = fitEllipsisText(
    ctx,
    `${IS_AUTO_DEALER.phone}  •  ${IS_AUTO_DEALER.address}`,
    safeMaxW,
  );
  ctx.fillText(fittedFooter, centerX, priceY + 148, safeMaxW);
  ctx.restore();

  const dataUrl = canvas.toDataURL("image/jpeg", 0.92);
  const blob = await new Promise<Blob | null>((resolve) =>
    canvas.toBlob((b) => resolve(b), "image/jpeg", 0.92),
  );
  if (!blob) return null;

  const safeSlug = cleanTitle
    .toLowerCase()
    .replace(/[^a-z0-9а-я]+/gi, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 40);
  return {
    dataUrl,
    blob,
    filename: `IS-AUTO-cover-${safeSlug || "reel"}.jpg`,
  };
}
