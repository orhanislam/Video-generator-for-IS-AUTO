/**
 * Shared premium visual language for the IS AUTO photo → video renderer.
 *
 * Both the browser renderer (`CanvasRenderingContext2D`) and the 24/7 server renderer (`@napi-rs/canvas`)
 * draw their overlays through these primitives so every output (on-device MP4, cloud MP4, live preview,
 * `cover.jpg`) is pixel-consistent.
 *
 * IMPORTANT: every helper here is GEOMETRY-PRESERVING — it draws inside exactly the rectangles that the
 * overlay layout solver (`resolvePhotoVideoOverlayLayout`) already reserved, so TikTok/Reels safe zones and
 * user overlay positioning keep working unchanged. Shadows are emulated with a few stacked translucent
 * rounded rectangles (never `shadowBlur`) so 60 FPS frame loops stay fast.
 */

/** Structural 2D context shared by browser Canvas and @napi-rs/canvas. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type PhotoVideoCtx = any;

export const DEFAULT_ACCENT = "#e62e3d";
export const GOLD = "#fbbf24";
export const EMERALD = "#34d399";

// ─────────────────────────────────────────────────────────────────────────────
// Motion helpers (pure functions of time → deterministic frames, safe for any FPS)
// ─────────────────────────────────────────────────────────────────────────────

export function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

export function easeOutCubic(v: number): number {
  const x = 1 - clamp01(v);
  return 1 - x * x * x;
}

/** Incoming photo "push-in": starts ~3.5% larger and settles to 1.0 while the crossfade runs. */
export function photoPushInScale(fadeAlpha: number): number {
  return 1 + 0.035 * (1 - easeOutCubic(fadeAlpha));
}

/** 0 → 1 over `durSec` starting at a shot change (1 = fully settled / no animation). */
export function overlayEntranceProgress(localT: number, hadPrevious: boolean, durSec = 0.34): number {
  if (!hadPrevious) return 1;
  return easeOutCubic(localT / durSec);
}

/** Light-sweep progress for the price pill: one 0.8 s glint every 6 s (never active at t = 0). */
export function shineProgress(t: number): number {
  const cyc = ((t % 6) + 6) % 6;
  if (cyc < 3.2 || cyc > 4.0) return -1;
  return (cyc - 3.2) / 0.8;
}

export function drawShineSweep(
  ctx: PhotoVideoCtx,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
  progress: number,
): void {
  if (progress < 0 || progress > 1) return;
  ctx.save();
  roundedRectPath(ctx, x, y, w, h, r);
  ctx.clip();
  const bandW = Math.max(40, w * 0.22);
  const cx = x - bandW + (w + bandW * 2) * easeOutCubic(progress);
  const g = ctx.createLinearGradient(cx - bandW, y, cx + bandW, y + h);
  g.addColorStop(0, "rgba(255, 255, 255, 0)");
  g.addColorStop(0.5, "rgba(255, 255, 255, 0.30)");
  g.addColorStop(1, "rgba(255, 255, 255, 0)");
  ctx.fillStyle = g;
  ctx.fillRect(x, y, w, h);
  ctx.restore();
}

// ─────────────────────────────────────────────────────────────────────────────
// Colour helpers
// ─────────────────────────────────────────────────────────────────────────────

function parseHex(color: string): [number, number, number] {
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec((color || "").trim());
  if (!m) return [230, 46, 61];
  let h = m[1];
  if (h.length === 3) h = h.split("").map((c) => c + c).join("");
  const n = parseInt(h, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/** Lighten (amt > 0) or darken (amt < 0) a hex colour; returns `rgb(r,g,b)`. */
export function shadeColor(hex: string, amt: number): string {
  const [r, g, b] = parseHex(hex);
  const t = amt < 0 ? 0 : 255;
  const p = Math.abs(amt);
  const mix = (c: number) => Math.round((t - c) * p + c);
  return `rgb(${mix(r)}, ${mix(g)}, ${mix(b)})`;
}

export function withAlpha(hex: string, alpha: number): string {
  const [r, g, b] = parseHex(hex);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

// ─────────────────────────────────────────────────────────────────────────────
// Primitives
// ─────────────────────────────────────────────────────────────────────────────

export function roundedRectPath(
  ctx: PhotoVideoCtx,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const radius = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

/** Cheap soft drop-shadow: a few stacked, expanding translucent rounded rects (no shadowBlur). */
export function drawSoftShadow(
  ctx: PhotoVideoCtx,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
  strength = 1,
  offsetY = 8,
): void {
  const layers = 4;
  ctx.save();
  for (let i = layers; i >= 1; i--) {
    const grow = i * 4;
    roundedRectPath(ctx, x - grow, y - grow + offsetY, w + grow * 2, h + grow * 2, r + grow);
    ctx.fillStyle = `rgba(0, 0, 0, ${(0.085 * strength).toFixed(3)})`;
    ctx.fill();
  }
  ctx.restore();
}

function borderGradient(ctx: PhotoVideoCtx, y: number, h: number, hi = 0.34, mid = 0.07, lo = 0.14) {
  const g = ctx.createLinearGradient(0, y, 0, y + h);
  g.addColorStop(0, `rgba(255, 255, 255, ${hi})`);
  g.addColorStop(0.5, `rgba(255, 255, 255, ${mid})`);
  g.addColorStop(1, `rgba(255, 255, 255, ${lo})`);
  return g;
}

/** Dark frosted-glass panel with a light-catching gradient hairline border. */
export function drawGlassPanel(
  ctx: PhotoVideoCtx,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
  opts: { shadow?: boolean; tint?: string; borderColor?: string; opacity?: number } = {},
): void {
  const op = opts.opacity ?? 1;
  if (opts.shadow !== false) drawSoftShadow(ctx, x, y, w, h, r, 0.9, 6);
  ctx.save();
  const g = ctx.createLinearGradient(0, y, 0, y + h);
  g.addColorStop(0, `rgba(28, 33, 47, ${0.93 * op})`);
  g.addColorStop(1, `rgba(9, 11, 17, ${0.96 * op})`);
  roundedRectPath(ctx, x, y, w, h, r);
  ctx.fillStyle = g;
  ctx.fill();
  if (opts.tint) {
    roundedRectPath(ctx, x, y, w, h, r);
    ctx.fillStyle = opts.tint;
    ctx.fill();
  }
  roundedRectPath(ctx, x + 0.75, y + 0.75, w - 1.5, h - 1.5, Math.max(0, r - 0.75));
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = opts.borderColor ?? borderGradient(ctx, y, h);
  ctx.stroke();
  ctx.restore();
}

/** Solid brand-accent pill with vertical sheen, inner highlight and soft glow. */
export function drawAccentPill(
  ctx: PhotoVideoCtx,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
  accent: string,
  opts: { shadow?: boolean } = {},
): void {
  if (opts.shadow !== false) drawSoftShadow(ctx, x, y, w, h, r, 0.8, 6);
  ctx.save();
  const g = ctx.createLinearGradient(0, y, 0, y + h);
  g.addColorStop(0, shadeColor(accent, 0.16));
  g.addColorStop(0.55, accent);
  g.addColorStop(1, shadeColor(accent, -0.26));
  roundedRectPath(ctx, x, y, w, h, r);
  ctx.fillStyle = g;
  ctx.fill();
  roundedRectPath(ctx, x + 0.75, y + 0.75, w - 1.5, h - 1.5, Math.max(0, r - 0.75));
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = borderGradient(ctx, y, h, 0.42, 0.06, 0.10);
  ctx.stroke();
  ctx.restore();
}

/** Premium text rendering: soft layered halo (cheap, no shadowBlur) + crisp fill. */
export function drawHaloText(
  ctx: PhotoVideoCtx,
  text: string,
  x: number,
  y: number,
  opts: { fill?: string; maxWidth?: number; halo?: number } = {},
): void {
  const halo = opts.halo ?? 1;
  ctx.save();
  ctx.lineJoin = "round";
  if (halo > 0) {
    ctx.lineWidth = 9 * halo;
    ctx.strokeStyle = "rgba(0, 0, 0, 0.16)";
    if (opts.maxWidth) ctx.strokeText(text, x, y, opts.maxWidth);
    else ctx.strokeText(text, x, y);
    ctx.lineWidth = 4.5 * halo;
    ctx.strokeStyle = "rgba(0, 0, 0, 0.34)";
    if (opts.maxWidth) ctx.strokeText(text, x, y, opts.maxWidth);
    else ctx.strokeText(text, x, y);
  }
  ctx.fillStyle = opts.fill ?? "#ffffff";
  if (opts.maxWidth) ctx.fillText(text, x, y, opts.maxWidth);
  else ctx.fillText(text, x, y);
  ctx.restore();
}

// ─────────────────────────────────────────────────────────────────────────────
// Scene dressing
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Cinematic wash on top of the blurred ambient backdrop: deep vertical gradient + side vignette +
 * a faint brand-coloured glow behind the car stage. (No bright pixels are drawn in the TikTok top/bottom UI bands.)
 */
export function drawCinemaWash(
  ctx: PhotoVideoCtx,
  W: number,
  H: number,
  accent: string,
  stage?: { leftX: number; topY: number; width: number; height: number } | null,
): void {
  ctx.save();
  const bg = ctx.createLinearGradient(0, 0, 0, H);
  bg.addColorStop(0, "rgba(6, 8, 13, 0.90)");
  bg.addColorStop(0.2, "rgba(6, 8, 13, 0.50)");
  bg.addColorStop(0.68, "rgba(6, 8, 13, 0.60)");
  bg.addColorStop(1, "rgba(6, 8, 13, 0.95)");
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);

  if (stage && stage.width > 0 && stage.height > 0) {
    const cx = stage.leftX + stage.width / 2;
    const cy = stage.topY + stage.height / 2;
    const rad = Math.max(stage.width, stage.height) * 0.7;
    const glow = ctx.createRadialGradient(cx, cy, rad * 0.08, cx, cy, rad);
    glow.addColorStop(0, withAlpha(accent, 0.085));
    glow.addColorStop(1, withAlpha(accent, 0));
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, W, H);
  }

  const vg = ctx.createRadialGradient(W / 2, H / 2, Math.min(W, H) * 0.42, W / 2, H / 2, Math.max(W, H) * 0.78);
  vg.addColorStop(0, "rgba(0, 0, 0, 0)");
  vg.addColorStop(1, "rgba(0, 0, 0, 0.42)");
  ctx.fillStyle = vg;
  ctx.fillRect(0, 0, W, H);
  ctx.restore();
}

/** Extra grade for full-bleed photos so overlays stay readable without crushing the car. */
export function drawFullBleedGrade(ctx: PhotoVideoCtx, W: number, H: number, _accent?: string): void {
  ctx.save();
  const fbGrad = ctx.createLinearGradient(0, 0, 0, H);
  fbGrad.addColorStop(0, "rgba(6, 8, 13, 0.78)");
  fbGrad.addColorStop(0.26, "rgba(6, 8, 13, 0.12)");
  fbGrad.addColorStop(0.46, "rgba(6, 8, 13, 0.18)");
  fbGrad.addColorStop(1, "rgba(6, 8, 13, 0.90)");
  ctx.fillStyle = fbGrad;
  ctx.fillRect(0, 0, W, H);  ctx.restore();
}

/** Framed photo card: layered soft shadow, dark mat, gradient hairline frame. Caller draws the image in between. */
export function beginPhotoCard(
  ctx: PhotoVideoCtx,
  dx: number,
  dy: number,
  w: number,
  h: number,
  radius = 24,
): void {
  drawSoftShadow(ctx, dx, dy, w, h, radius + 2, 1.7, 14);
  roundedRectPath(ctx, dx, dy, w, h, radius);
  ctx.fillStyle = "#07090e";
  ctx.fill();
}

export function endPhotoCard(
  ctx: PhotoVideoCtx,
  dx: number,
  dy: number,
  w: number,
  h: number,
  radius = 24,
): void {
  roundedRectPath(ctx, dx + 1, dy + 1, w - 2, h - 2, Math.max(0, radius - 1));
  ctx.lineWidth = 2;
  ctx.strokeStyle = borderGradient(ctx, dy, h, 0.5, 0.12, 0.26);
  ctx.stroke();
}

// ─────────────────────────────────────────────────────────────────────────────
// Brand emblem
// ─────────────────────────────────────────────────────────────────────────────

/** IS AUTO · ВАРНА emblem (248×56 at scale 1). Returns drawn width. */
export function drawBrandEmblem(
  ctx: PhotoVideoCtx,
  x: number,
  y: number,
  scale: number,
  accent: string,
  fontStack: string,
): number {
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(scale, scale);

  drawGlassPanel(ctx, 0, 0, 248, 56, 14);

  // Brand-coloured spine on the left edge of the glass
  ctx.save();
  roundedRectPath(ctx, 0, 0, 248, 56, 14);
  ctx.clip();
  const spine = ctx.createLinearGradient(0, 0, 0, 56);
  spine.addColorStop(0, shadeColor(accent, 0.12));
  spine.addColorStop(1, shadeColor(accent, -0.2));
  ctx.fillStyle = spine;
  ctx.fillRect(0, 0, 5, 56);
  ctx.restore();

  ctx.font = `800 28px ${fontStack}`;
  ctx.fillStyle = accent;
  ctx.textBaseline = "middle";
  ctx.textAlign = "left";
  ctx.fillText("IS", 20, 29);

  const cx = 76;
  const cy = 28;
  const rad = 18;
  for (let i = 0; i < 9; i++) {
    const angle = Math.PI * 0.62 + (i / 8) * Math.PI * 0.76;
    ctx.beginPath();
    ctx.arc(cx + Math.cos(angle) * rad, cy + Math.sin(angle) * rad, 2.2, 0, Math.PI * 2);
    ctx.fillStyle = accent;
    ctx.fill();
  }

  ctx.fillStyle = "#ffffff";
  ctx.fillText("AUTO", 68, 29);

  drawAccentPill(ctx, 164, 15, 72, 26, 7, accent, { shadow: false });
  ctx.font = `800 13px ${fontStack}`;
  ctx.fillStyle = "#ffffff";
  ctx.textAlign = "center";
  ctx.fillText("ВАРНА", 200, 28.5);

  ctx.restore();
  return 248 * scale;
}

// ─────────────────────────────────────────────────────────────────────────────
// Badges, spec bar, price, contact, leasing
// ─────────────────────────────────────────────────────────────────────────────

export type ZoneKind = "interior" | "exterior" | string;

/** Draws a zone badge (EXTERIOR/INTERIOR shot label) with a leading status dot. Text is centred in the remaining space. */
export function drawZoneBadgePill(
  ctx: PhotoVideoCtx,
  p: {
    x: number;
    y: number;
    w: number;
    h: number;
    radius: number;
    zone: ZoneKind;
    text: string;
    accent: string;
    fontStack: string;
    fontPx: number;
    /** 0..1 entrance progress (1 = settled). Slides in from the left (stays inside the safe zone) and fades up. */
    anim?: number;
  },
): void {
  const { x, y, w, h, radius, zone, text, accent, fontStack, fontPx } = p;
  const anim = p.anim === undefined ? 1 : clamp01(p.anim);
  if (anim < 1) {
    ctx.save();
    ctx.globalAlpha *= 0.15 + 0.85 * anim;
    ctx.translate(-(1 - anim) * 26, 0);
  }
  const interior = zone === "interior";
  if (interior) {
    drawGlassPanel(ctx, x, y, w, h, radius, {
      tint: "rgba(56, 120, 220, 0.16)",
      borderColor: "rgba(125, 180, 255, 0.55)",
    });
  } else {
    drawAccentPill(ctx, x, y, w, h, radius, accent);
  }
  const dotR = Math.max(4, Math.round(h * 0.11));
  const dotX = x + h * 0.5 + 2;
  ctx.save();
  ctx.beginPath();
  ctx.arc(dotX, y + h / 2, dotR + 3.5, 0, Math.PI * 2);
  ctx.fillStyle = interior ? "rgba(125, 180, 255, 0.28)" : "rgba(255, 255, 255, 0.28)";
  ctx.fill();
  ctx.beginPath();
  ctx.arc(dotX, y + h / 2, dotR, 0, Math.PI * 2);
  ctx.fillStyle = interior ? "#93c5fd" : "#ffffff";
  ctx.fill();
  ctx.restore();

  const textLeft = dotX + dotR + 10;
  const textW = Math.max(40, x + w - 12 - textLeft);
  ctx.font = `800 ${fontPx}px ${fontStack}`;
  ctx.fillStyle = "#ffffff";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(text, textLeft + textW / 2, y + h / 2 + 0.5, textW);
  if (anim < 1) ctx.restore();
}

/** Width the zone badge needs for `text` at the currently set font, including dot gutter. */
export function zoneBadgeExtraWidth(h: number): number {
  return Math.round(h * 0.5 + 24);
}

/** Specification bar: glass strip with brand-coloured diamond separators. */
export function drawSpecBar(
  ctx: PhotoVideoCtx,
  p: {
    x: number;
    y: number;
    w: number;
    h: number;
    items: string[];
    accent: string;
    fontStack: string;
    maxPx: number;
    minPx: number;
  },
): void {
  const { x, y, w, h, items, accent, fontStack, maxPx, minPx } = p;
  if (!items.length) return;
  drawGlassPanel(ctx, x, y, w, h, 12, { shadow: false });
  const avail = w - 30;
  let px = maxPx;
  let total = 0;
  const sep = Math.round(px * 1.5);
  for (; px >= minPx; px--) {
    ctx.font = `800 ${px}px ${fontStack}`;
    const s = Math.round(px * 1.5);
    total = items.reduce((a, it) => a + ctx.measureText(it).width, 0) + s * (items.length - 1);
    if (total <= avail) break;
  }
  px = Math.max(minPx, px);
  ctx.font = `800 ${px}px ${fontStack}`;
  const sepW = Math.round(px * 1.5);
  total = items.reduce((a, it) => a + ctx.measureText(it).width, 0) + sepW * (items.length - 1);
  let cx = x + w / 2 - Math.min(total, avail) / 2;
  const cy = y + h / 2;
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  const scaleX = total > avail ? avail / total : 1;
  void sep;
  items.forEach((it, i) => {
    const iw = ctx.measureText(it).width * scaleX;
    ctx.fillStyle = "#f8fafc";
    ctx.fillText(it, cx, cy + 0.5, iw);
    cx += iw;
    if (i < items.length - 1) {
      const mx = cx + (sepW * scaleX) / 2;
      const d = Math.max(3, px * 0.2);
      ctx.beginPath();
      ctx.moveTo(mx, cy - d);
      ctx.lineTo(mx + d, cy);
      ctx.lineTo(mx, cy + d);
      ctx.lineTo(mx - d, cy);
      ctx.closePath();
      ctx.fillStyle = accent;
      ctx.fill();
      cx += sepW * scaleX;
    }
  });
}

/** Price pill (vertical layout, 64px tall). */
export function drawPricePill(
  ctx: PhotoVideoCtx,
  p: {
    x: number;
    y: number;
    w: number;
    h: number;
    accent: string;
    fontStack: string;
    topLabel: string;
    mainLabel: string;
    mainPx: number;
    subPx: number;
    /** Current video time (s) – drives the periodic light glint. */
    t?: number;
  },
): void {
  const { x, y, w, h, accent, fontStack, topLabel, mainLabel, mainPx, subPx } = p;
  drawAccentPill(ctx, x, y, w, h, 14, accent);
  if (p.t !== undefined) drawShineSweep(ctx, x, y, w, h, 14, shineProgress(p.t));
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  if (topLabel) {
    ctx.font = `800 ${subPx}px ${fontStack}`;
    ctx.fillStyle = "rgba(255, 255, 255, 0.86)";
    ctx.fillText(topLabel, x + w / 2, y + 18, w - 18);
    ctx.font = `900 ${mainPx}px ${fontStack}`;
    drawHaloText(ctx, mainLabel, x + w / 2, y + 45, { maxWidth: w - 16, halo: 0.35 });
  } else {
    ctx.font = `900 ${mainPx}px ${fontStack}`;
    drawHaloText(ctx, mainLabel, x + w / 2, y + h / 2, { maxWidth: w - 16, halo: 0.35 });
  }
}

/** Dealer contact card: gold phone line + muted address line. */
export function drawContactCard(
  ctx: PhotoVideoCtx,
  p: {
    x: number;
    y: number;
    w: number;
    h: number;
    phone: string;
    address: string;
    fontStack: string;
    fitFont: (text: string, maxW: number, maxPx: number, minPx: number, weight: number) => void;
  },
): void {
  const { x, y, w, h, phone, address, fontStack, fitFont } = p;
  void fontStack;
  drawGlassPanel(ctx, x, y, w, h, 14);
  // Gold hairline accent along the bottom edge
  ctx.save();
  roundedRectPath(ctx, x, y, w, h, 14);
  ctx.clip();
  const gl = ctx.createLinearGradient(x, 0, x + w, 0);
  gl.addColorStop(0, "rgba(251, 191, 36, 0)");
  gl.addColorStop(0.5, "rgba(251, 191, 36, 0.9)");
  gl.addColorStop(1, "rgba(251, 191, 36, 0)");
  ctx.fillStyle = gl;
  ctx.fillRect(x, y + h - 3, w, 3);
  ctx.restore();

  const mid = x + w / 2;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  fitFont(phone, w - 20, 23, 16, 900);
  ctx.fillStyle = "#fcd34d";
  ctx.fillText(phone, mid, y + 21, w - 16);
  fitFont(address, w - 18, 15, 11, 700);
  ctx.fillStyle = "#cbd5e1";
  ctx.fillText(address, mid, y + 45, w - 14);
}

/** Leasing card chrome (124px tall): glass panel + emerald highlighted monthly row. Text rows are drawn by the caller. */
export function drawLeasingCard(
  ctx: PhotoVideoCtx,
  x: number,
  y: number,
  w: number,
  h = 124,
): void {
  drawGlassPanel(ctx, x, y, w, h, 15);

  // Hairline divider under the down-payment row
  ctx.save();
  const dv = ctx.createLinearGradient(x, 0, x + w, 0);
  dv.addColorStop(0, "rgba(255, 255, 255, 0)");
  dv.addColorStop(0.5, "rgba(255, 255, 255, 0.16)");
  dv.addColorStop(1, "rgba(255, 255, 255, 0)");
  ctx.fillStyle = dv;
  ctx.fillRect(x + 16, y + 54, w - 32, 1);
  ctx.restore();

  const rx = x + 8;
  const ry = y + 60;
  const rw = w - 16;
  const rh = 56;
  ctx.save();
  const g = ctx.createLinearGradient(0, ry, 0, ry + rh);
  g.addColorStop(0, "rgba(16, 185, 129, 0.34)");
  g.addColorStop(1, "rgba(5, 120, 85, 0.20)");
  roundedRectPath(ctx, rx, ry, rw, rh, 12);
  ctx.fillStyle = g;
  ctx.fill();
  roundedRectPath(ctx, rx + 0.75, ry + 0.75, rw - 1.5, rh - 1.5, 11);
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = "rgba(110, 231, 183, 0.62)";
  ctx.stroke();
  ctx.restore();
}

/** Single-line leasing pill used in 16:9 and covers. */
export function drawLeasingPill(
  ctx: PhotoVideoCtx,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  drawGlassPanel(ctx, x, y, w, h, r, { tint: "rgba(16, 185, 129, 0.13)", borderColor: "rgba(110, 231, 183, 0.58)" });
}

// ─────────────────────────────────────────────────────────────────────────────
// Karaoke subtitles
// ─────────────────────────────────────────────────────────────────────────────

export function drawSubtitleBoxBackground(
  ctx: PhotoVideoCtx,
  x: number,
  y: number,
  w: number,
  h: number,
): void {
  drawGlassPanel(ctx, x, y, w, h, 20, { opacity: 0.94 });
}

export function drawKaraokeActivePill(
  ctx: PhotoVideoCtx,
  x: number,
  y: number,
  w: number,
  h: number,
  accent: string,
  /** Seconds since this word became active – drives a quick "pop" of the highlight. */
  elapsedSec = 1,
): void {
  const pop = elapsedSec >= 0 && elapsedSec < 0.16 ? Math.sin((elapsedSec / 0.16) * Math.PI) : 0;
  const grow = pop * 4;
  x -= grow;
  y -= grow * 0.6;
  w += grow * 2;
  h += grow * 1.2;
  ctx.save();
  const g = ctx.createLinearGradient(0, y, 0, y + h);
  g.addColorStop(0, shadeColor(accent, 0.14 + pop * 0.08));
  g.addColorStop(1, shadeColor(accent, -0.2));
  roundedRectPath(ctx, x, y + 2, w, h, 11);
  ctx.fillStyle = "rgba(0, 0, 0, 0.28)";
  ctx.fill();
  roundedRectPath(ctx, x, y, w, h, 11);
  ctx.fillStyle = g;
  ctx.fill();
  roundedRectPath(ctx, x + 0.75, y + 0.75, w - 1.5, h - 1.5, 10);
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = "rgba(255, 255, 255, 0.34)";
  ctx.stroke();
  ctx.restore();
}

export type KaraokeWordState = "past" | "active" | "future";

export function drawKaraokeWord(
  ctx: PhotoVideoCtx,
  word: string,
  x: number,
  y: number,
  width: number,
  fontPx: number,
  state: KaraokeWordState,
): void {
  ctx.save();
  ctx.textAlign = "left";
  ctx.lineJoin = "round";
  ctx.lineWidth = Math.max(3, fontPx * 0.12);
  ctx.strokeStyle = state === "active" ? "rgba(0, 0, 0, 0.35)" : "rgba(0, 0, 0, 0.55)";
  ctx.strokeText(word, x, y, width);
  ctx.fillStyle = state === "future" ? "rgba(255, 255, 255, 0.84)" : "#ffffff";
  ctx.fillText(word, x, y, width);
  ctx.restore();
}

// ─────────────────────────────────────────────────────────────────────────────
// 16:9 footer
// ─────────────────────────────────────────────────────────────────────────────

export function drawFooterPill(
  ctx: PhotoVideoCtx,
  x: number,
  y: number,
  w: number,
  h: number,
): void {
  drawGlassPanel(ctx, x, y, w, h, h / 2, { opacity: 0.92 });
}
