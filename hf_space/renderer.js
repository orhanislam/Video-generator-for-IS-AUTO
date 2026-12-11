/**
 * IS AUTO Varna — In-Browser 1080x1920 9:16 Video Renderer
 * Supports true per-pixel brightness/contrast/saturation/gamma/color-temp grading,
 * smart 9:16 framing (Smart Fill + Cinema Blur BG), synced Bulgarian Cyrillic subtitles,
 * IS AUTO branding + outro card, WebAudio mixing, and native MP4 export via WebCodecs + mp4-muxer
 * (with automatic MediaRecorder MP4/WebM fallback for older browsers).
 */

import { DEALER } from "./engine.js";

const W = 1080;
const H = 1920;
const FPS = 30;

// Build fast 256-entry per-channel RGB LUT for exact brightness, contrast, gamma & color temperature
export function buildColorLut(flt) {
  if (!flt || !flt.needs_filter) return null;
  const b = Number(flt.brightness) || 0;
  const c = Number(flt.contrast) || 1;
  const g = Number(flt.gamma) || 1;
  const temp = Number(flt.color_temp_k) || 6500;

  const invGamma = 1 / Math.max(0.5, g);
  // Temp > 6500 cools yellow cast (less R, more B); < 6500 warms blue cast (more R, less B)
  const tempDelta = (6500 - temp) / 6500; // positive = warmer, negative = cooler
  const rMul = 1 + tempDelta * 0.24;
  const gMul = 1 + tempDelta * 0.03;
  const bMul = 1 - tempDelta * 0.24;

  const lutR = new Uint8ClampedArray(256);
  const lutG = new Uint8ClampedArray(256);
  const lutB = new Uint8ClampedArray(256);

  for (let i = 0; i < 256; i++) {
    let v = i / 255;
    // Contrast around midpoint + brightness shift + gamma recovery
    v = (v - 0.5) * c + 0.5 + b;
    v = Math.max(0, Math.min(1, v));
    v = Math.pow(v, invGamma);
    lutR[i] = Math.round(Math.max(0, Math.min(255, v * 255 * rMul)));
    lutG[i] = Math.round(Math.max(0, Math.min(255, v * 255 * gMul)));
    lutB[i] = Math.round(Math.max(0, Math.min(255, v * 255 * bMul)));
  }
  return { lutR, lutG, lutB, sat: Number(flt.saturation) || 1 };
}

export function applyColorFilterToCanvas(srcCanvas, dstCtx, dstW, dstH, flt) {
  dstCtx.save();
  dstCtx.filter = "none";
  dstCtx.drawImage(srcCanvas, 0, 0, dstW, dstH);
  dstCtx.restore();

  const lut = buildColorLut(flt);
  if (!lut) return;

  const img = dstCtx.getImageData(0, 0, dstW, dstH);
  const d = img.data;
  const { lutR, lutG, lutB, sat } = lut;
  const doSat = Math.abs(sat - 1) >= 0.02;

  for (let i = 0; i < d.length; i += 4) {
    let r = lutR[d[i]];
    let g = lutG[d[i + 1]];
    let b = lutB[d[i + 2]];
    if (doSat) {
      const l = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      r = Math.max(0, Math.min(255, l + (r - l) * sat));
      g = Math.max(0, Math.min(255, l + (g - l) * sat));
      b = Math.max(0, Math.min(255, l + (b - l) * sat));
    }
    d[i] = r;
    d[i + 1] = g;
    d[i + 2] = b;
  }
  dstCtx.putImageData(img, 0, 0);
}

// Fast CSS filter approximation for real-time 1080x1920 frames (super smooth 30fps, matches LUT closely)
function buildCanvasCssFilter(flt) {
  if (!flt || !flt.needs_filter) return "none";
  // Convert FFmpeg-style brightness (-0.16..+0.16) + gamma (0.8..1.32) into perceptual CSS brightness
  const bPct = Math.round((1 + (flt.brightness || 0) * 1.45 + ((flt.gamma || 1) - 1) * 0.55) * 100);
  const cPct = Math.round((flt.contrast || 1) * 100);
  const sPct = Math.round((flt.saturation || 1) * 100);
  return `brightness(${Math.max(70, Math.min(148, bPct))}%) contrast(${Math.max(82, Math.min(138, cPct))}%) saturate(${Math.max(78, Math.min(140, sPct))}%)`;
}

export function renderBeforeAfterDataUrl(heroCanvas, flt) {
  const targetH = 380;
  const targetW = Math.max(220, Math.min(460, Math.round(heroCanvas.width * (targetH / Math.max(1, heroCanvas.height)))));
  const gap = 8;

  const after = document.createElement("canvas");
  after.width = targetW;
  after.height = targetH;
  const actx = after.getContext("2d", { willReadFrequently: true });
  applyColorFilterToCanvas(heroCanvas, actx, targetW, targetH, flt);

  const out = document.createElement("canvas");
  out.width = targetW * 2 + gap;
  out.height = targetH;
  const ctx = out.getContext("2d");
  ctx.fillStyle = "#0e1014";
  ctx.fillRect(0, 0, out.width, out.height);
  ctx.drawImage(heroCanvas, 0, 0, targetW, targetH);
  ctx.drawImage(after, targetW + gap, 0);

  const drawBadge = (x, y, text, accent) => {
    ctx.font = "800 16px Manrope, sans-serif";
    const tw = ctx.measureText(text).width;
    ctx.fillStyle = "rgba(14,16,20,0.9)";
    ctx.beginPath();
    ctx.roundRect(x, y, tw + 24, 30, 6);
    ctx.fill();
    ctx.fillStyle = accent;
    ctx.fillRect(x, y, 5, 30);
    ctx.fillStyle = "#ffffff";
    ctx.fillText(text, x + 14, y + 20);
  };

  drawBadge(10, 10, "ПРЕДИ (ОРИГИНАЛ)", "#94a3b8");
  drawBadge(
    targetW + gap + 10,
    10,
    flt?.needs_filter ? "СЛЕД (AI ФИЛТЪР)" : "СЛЕД (БЕЗ ФИЛТЪР)",
    flt?.needs_filter ? "#dc2626" : "#22c55e"
  );

  return out.toDataURL("image/jpeg", 0.88);
}

function buildSubtitleCues(timings) {
  if (!timings || !timings.length) return [];
  const cues = [];
  let buf = [];
  for (const wt of timings) {
    const projected = [...buf, wt].map((x) => x.text).join(" ");
    const gap = buf.length ? wt.start_sec - buf[buf.length - 1].end_sec : 0;
    if (buf.length && (buf.length >= 3 || projected.length > 24 || gap >= 0.22)) {
      cues.push({ start: buf[0].start_sec, end: buf[buf.length - 1].end_sec, words: buf });
      buf = [];
    }
    buf.push(wt);
    if (/[.!?—]$/.test(wt.text)) {
      cues.push({ start: buf[0].start_sec, end: buf[buf.length - 1].end_sec, words: buf });
      buf = [];
    }
  }
  if (buf.length) cues.push({ start: buf[0].start_sec, end: buf[buf.length - 1].end_sec, words: buf });
  return cues.map((c, idx) => {
    let end = Math.max(c.start + 0.25, c.end);
    if (idx + 1 < cues.length) {
      end = Math.min(end, cues[idx + 1].start - 0.02);
    }
    return { start: c.start, end: Math.max(c.start + 0.12, end), words: c.words };
  });
}

function drawRoundedRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
}

function wrapLines(ctx, text, maxW) {
  const words = String(text || "").split(/\s+/).filter(Boolean);
  const lines = [];
  let cur = "";
  for (const w of words) {
    const test = cur ? `${cur} ${w}` : w;
    if (ctx.measureText(test).width <= maxW || !cur) cur = test;
    else {
      lines.push(cur);
      cur = w;
    }
  }
  if (cur) lines.push(cur);
  return lines;
}

function drawBrandingOverlay(ctx, plan) {
  // Top gradient vignette
  const gTop = ctx.createLinearGradient(0, 0, 0, 290);
  gTop.addColorStop(0, "rgba(8,10,14,0.62)");
  gTop.addColorStop(1, "rgba(8,10,14,0)");
  ctx.fillStyle = gTop;
  ctx.fillRect(0, 0, W, 290);

  // Bottom gradient vignette
  const gBot = ctx.createLinearGradient(0, H - 430, 0, H);
  gBot.addColorStop(0, "rgba(8,10,14,0)");
  gBot.addColorStop(1, "rgba(8,10,14,0.75)");
  ctx.fillStyle = gBot;
  ctx.fillRect(0, H - 430, W, 430);

  const isAuto = plan.settings.mode === "is_auto" && plan.script.is_car_video;
  const x0 = 48;
  let yCur = 86;

  if (isAuto) {
    const label = "IS AUTO  •  ВАРНА";
    ctx.font = "800 24px Manrope, sans-serif";
    const tw = ctx.measureText(label).width;
    drawRoundedRect(ctx, x0, yCur, tw + 42, 46, 10);
    ctx.fillStyle = "rgba(15,18,24,0.86)";
    ctx.fill();
    ctx.strokeStyle = "rgba(255,255,255,0.16)";
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.fillStyle = "#dc2626";
    ctx.fillRect(x0, yCur, 8, 46);
    ctx.fillStyle = "#f8fafc";
    ctx.fillText(label, x0 + 22, yCur + 31);
    yCur += 62;
  }

  const title = (plan.script.on_screen_title || "").trim().toUpperCase();
  if (title) {
    ctx.font = "800 38px Manrope, sans-serif";
    const lines = wrapLines(ctx, title, W - 120).slice(0, 2);
    lines.forEach((line) => {
      ctx.fillStyle = "rgba(0,0,0,0.72)";
      ctx.fillText(line, x0 + 2, yCur + 36);
      ctx.fillStyle = "#ffffff";
      ctx.fillText(line, x0, yCur + 34);
      yCur += 46;
    });
  }

  let sub = "";
  if (plan.leasing_info?.has_price) {
    sub = `${plan.leasing_info.price_badge_text}  •  Лизинг ~${plan.leasing_info.monthly_text}`;
  } else if (plan.script.on_screen_subtitle && plan.script.on_screen_subtitle.toUpperCase() !== DEALER.name.toUpperCase()) {
    sub = plan.script.on_screen_subtitle;
  }
  if (sub) {
    ctx.font = "700 26px Manrope, sans-serif";
    const sw = ctx.measureText(sub).width;
    drawRoundedRect(ctx, x0, yCur + 8, sw + 34, 46, 10);
    ctx.fillStyle = "rgba(220,38,38,0.92)";
    ctx.fill();
    ctx.fillStyle = "#ffffff";
    ctx.fillText(sub, x0 + 17, yCur + 39);
  }

  if (isAuto) {
    const phone = plan.settings.dealer_phone || DEALER.phone;
    const addr = plan.settings.dealer_address || DEALER.address;
    const footer = `${addr}   •   Тел. ${phone}`;
    ctx.font = "600 23px Manrope, sans-serif";
    const fw = ctx.measureText(footer).width;
    const fx = Math.round((W - fw) / 2);
    const fy = H - 115;
    drawRoundedRect(ctx, fx - 26, fy - 34, fw + 52, 50, 12);
    ctx.fillStyle = "rgba(12,15,20,0.82)";
    ctx.fill();
    ctx.strokeStyle = "rgba(255,255,255,0.15)";
    ctx.lineWidth = 1.5;
    ctx.stroke();
    ctx.fillStyle = "#ecf0f5";
    ctx.fillText(footer, fx, fy);
  }
}

function drawCallout(ctx, caption, alpha = 1) {
  if (!caption || alpha <= 0.02) return;
  ctx.save();
  ctx.globalAlpha = alpha;
  const text = caption.trim().toUpperCase();
  ctx.font = "800 34px Manrope, sans-serif";
  const tw = ctx.measureText(text).width;
  const boxW = tw + 68;
  const boxH = 64;
  const x0 = Math.round((W - boxW) / 2);
  const y0 = 330;
  drawRoundedRect(ctx, x0, y0, boxW, boxH, 14);
  ctx.fillStyle = "rgba(14,17,23,0.82)";
  ctx.fill();
  ctx.strokeStyle = "rgba(255,255,255,0.18)";
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.fillStyle = "#dc2626";
  ctx.fillRect(x0, y0, 8, boxH);
  ctx.fillStyle = "#ffffff";
  ctx.fillText(text, x0 + 36, y0 + 44);
  ctx.restore();
}

function drawSubtitleAtTime(ctx, cues, tSec) {
  const cue = cues.find((c) => tSec >= c.start && tSec <= c.end);
  if (!cue) return;
  ctx.save();
  ctx.font = "800 62px Manrope, sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";

  const words = cue.words.map((w) => w.text.toUpperCase());
  const full = words.join(" ");
  const y = H - 365;

  // Measure word widths to highlight numbers/prices/IS AUTO in warm gold
  const spaceW = ctx.measureText(" ").width;
  const widths = words.map((w) => ctx.measureText(w).width);
  const totalW = widths.reduce((a, b) => a + b, 0) + spaceW * Math.max(0, words.length - 1);
  let curX = (W - totalW) / 2;
  ctx.textAlign = "left";

  words.forEach((word, i) => {
    const isHighlight = /\d|€|ЕВРО|ЛИЗИНГ|АУТО|ВАРНА/.test(word);
    ctx.lineJoin = "round";
    ctx.lineWidth = 10;
    ctx.strokeStyle = "rgba(8,10,14,0.92)";
    ctx.strokeText(word, curX, y);
    ctx.fillStyle = isHighlight ? "#fde047" : "#ffffff";
    ctx.fillText(word, curX, y);
    curX += widths[i] + spaceW;
  });
  ctx.restore();
}

function drawOutroCard(ctx, plan, localT, totalDur) {
  const grad = ctx.createLinearGradient(0, 0, 0, H);
  grad.addColorStop(0, "#0b0d12");
  grad.addColorStop(0.5, "#171c26");
  grad.addColorStop(1, "#0a0c10");
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, W, H);

  ctx.save();
  if (localT < 0.25) ctx.globalAlpha = localT / 0.25;
  else if (localT > totalDur - 0.3) ctx.globalAlpha = Math.max(0, (totalDur - localT) / 0.3);

  ctx.fillStyle = "#dc2626";
  ctx.fillRect(120, 560, W - 240, 7);

  ctx.textAlign = "center";
  ctx.fillStyle = "#ffffff";
  ctx.font = "800 94px Manrope, sans-serif";
  ctx.fillText("IS AUTO", W / 2, 700);

  ctx.fillStyle = "#cbd5e1";
  ctx.font = "600 34px Manrope, sans-serif";
  ctx.fillText("АВТОКЪЩА  •  ВАРНА", W / 2, 756);

  ctx.fillStyle = "#f8fafc";
  ctx.font = "800 44px Manrope, sans-serif";
  const carLines = wrapLines(ctx, (plan.script.on_screen_title || "").toUpperCase(), W - 160).slice(0, 2);
  let y = 845;
  carLines.forEach((l) => {
    ctx.fillText(l, W / 2, y);
    y += 56;
  });

  if (plan.leasing_info?.has_price) {
    y += 22;
    drawRoundedRect(ctx, 105, y, W - 210, 178, 22);
    ctx.fillStyle = "#161a22";
    ctx.fill();
    ctx.strokeStyle = "#dc2626";
    ctx.lineWidth = 3;
    ctx.stroke();

    ctx.fillStyle = "#ffffff";
    ctx.font = "800 50px Manrope, sans-serif";
    ctx.fillText(plan.leasing_info.price_badge_text, W / 2, y + 72);

    ctx.fillStyle = "#f8c448";
    ctx.font = "600 30px Manrope, sans-serif";
    ctx.fillText(
      `Лизинг: 20% (${plan.leasing_info.down_payment_text})  •  ~${plan.leasing_info.monthly_text}`,
      W / 2,
      y + 138
    );
    y += 210;
  } else {
    y += 28;
    ctx.fillStyle = "#f8c448";
    ctx.font = "600 32px Manrope, sans-serif";
    ctx.fillText("Гъвкав лизинг  •  Оглед и тест драйв", W / 2, y);
    y += 45;
  }

  const phone = plan.settings.dealer_phone || DEALER.phone;
  const addr = plan.settings.dealer_address || DEALER.address;
  ctx.fillStyle = "#ffffff";
  ctx.font = "800 54px Manrope, sans-serif";
  ctx.fillText(`Тел. ${phone}`, W / 2, y + 66);

  ctx.fillStyle = "#cbd5e1";
  ctx.font = "600 31px Manrope, sans-serif";
  ctx.fillText(addr, W / 2, y + 124);

  ctx.fillStyle = "#94a3b8";
  ctx.font = "600 30px Manrope, sans-serif";
  ctx.fillText(DEALER.website, W / 2, y + 178);

  ctx.fillStyle = "#dc2626";
  ctx.fillRect(360, y + 216, W - 720, 6);
  ctx.restore();
}

function drawFramedVideo(ctx, video, framing, cropX, flt) {
  const vw = video.videoWidth || W;
  const vh = video.videoHeight || H;
  const cssFilter = buildCanvasCssFilter(flt);

  ctx.save();
  if (framing === "blur_bg" && vw > vh) {
    // Blurred ambient cinema background
    const bgScale = Math.max(W / vw, H / vh);
    const bw = vw * bgScale;
    const bh = vh * bgScale;
    ctx.filter = "blur(26px) brightness(72%) saturate(88%)";
    ctx.drawImage(video, (W - bw) / 2, (H - bh) / 2, bw, bh);

    // Crisp uncropped center car frame with calibrated color filter
    ctx.filter = cssFilter;
    const fgScale = Math.min(W / vw, 1380 / vh);
    const fw = vw * fgScale;
    const fh = vh * fgScale;
    ctx.drawImage(video, (W - fw) / 2, (H - fh) / 2, fw, fh);
  } else {
    ctx.filter = cssFilter;
    const scale = Math.max(W / vw, H / vh);
    const dw = vw * scale;
    const dh = vh * scale;
    const dx = -Math.round((dw - W) * Math.max(0, Math.min(1, cropX)));
    const dy = -Math.round((dh - H) / 2);
    ctx.drawImage(video, dx, dy, dw, dh);
  }
  ctx.restore();

  // Subtle color temperature tint overlay when Kelvin shifts away from 6500K
  if (flt?.needs_filter && Math.abs((flt.color_temp_k || 6500) - 6500) >= 300) {
    const delta = (6500 - flt.color_temp_k) / 6500;
    ctx.save();
    ctx.globalCompositeOperation = "soft-light";
    ctx.fillStyle = delta > 0 ? `rgba(255, 175, 90, ${Math.min(0.24, delta * 0.65)})` : `rgba(110, 175, 255, ${Math.min(0.24, Math.abs(delta) * 0.65)})`;
    ctx.fillRect(0, 0, W, H);
    ctx.restore();
  }
}

function alignCuts(cuts, clips, targetBodyDur) {
  if (!cuts.length || !targetBodyDur || targetBodyDur <= 1) return cuts;
  const out = cuts.map((c) => ({ ...c }));
  const totalEff = (list) => list.reduce((a, s) => a + Math.max(0.5, (s.end_sec - s.start_sec) / (s.speed || 1)), 0);
  let cur = totalEff(out);

  if (cur < targetBodyDur - 0.3) {
    let deficit = targetBodyDur - cur;
    for (const seg of out) {
      if (deficit <= 0.1) break;
      const cl = clips[seg.clip_index];
      if (!cl) continue;
      const addA = Math.min(Math.max(0, cl.duration - seg.end_sec), deficit * seg.speed);
      seg.end_sec = Math.round((seg.end_sec + addA) * 100) / 100;
      deficit -= addA / seg.speed;
      if (deficit > 0.1) {
        const addB = Math.min(seg.start_sec, deficit * seg.speed);
        seg.start_sec = Math.round((seg.start_sec - addB) * 100) / 100;
        deficit -= addB / seg.speed;
      }
    }
    cur = totalEff(out);
    if (cur < targetBodyDur - 0.3) {
      const ratio = cur / targetBodyDur;
      out.forEach((s) => (s.speed = Math.round(Math.max(0.82, (s.speed || 1) * ratio) * 100) / 100));
    }
    cur = totalEff(out);
    let loops = 0;
    while (cur < targetBodyDur - 0.35 && loops < 3) {
      const rem = targetBodyDur - cur + 0.3;
      const best = out.reduce((a, b) => (b.end_sec - b.start_sec > a.end_sec - a.start_sec ? b : a));
      const clone = { ...best, speed: 0.88, overlay_caption: null };
      clone.end_sec = Math.round(Math.min(best.end_sec, clone.start_sec + Math.max(1.3, rem * clone.speed)) * 100) / 100;
      out.push(clone);
      cur = totalEff(out);
      loops++;
    }
  } else if (cur > targetBodyDur + 1.2) {
    let excess = cur - (targetBodyDur + 0.5);
    for (let i = out.length - 1; i >= 0 && excess > 0.1; i--) {
      const seg = out[i];
      const eff = (seg.end_sec - seg.start_sec) / seg.speed;
      if (eff > 1.6) {
        const trim = Math.min(eff - 1.6, excess);
        seg.end_sec = Math.round((seg.end_sec - trim * seg.speed) * 100) / 100;
        excess -= trim;
      }
    }
  }
  return out;
}

function seekFast(video, t) {
  return new Promise((resolve) => {
    const clamped = Math.max(0, Math.min(t, Math.max(0, (video.duration || 1) - 0.04)));
    if (Math.abs(video.currentTime - clamped) < 0.015) {
      resolve();
      return;
    }
    let done = false;
    const fin = () => {
      if (done) return;
      done = true;
      video.removeEventListener("seeked", fin);
      clearTimeout(tid);
      resolve();
    };
    const tid = setTimeout(fin, 1200);
    video.addEventListener("seeked", fin, { once: true });
    video.currentTime = clamped;
  });
}

async function tryRenderWebCodecsMp4(plan, timeline, bodyDur, totalDur, voiceAudioBuffer, cues, onProgress) {
  if (typeof VideoEncoder === "undefined" || typeof VideoFrame === "undefined") {
    return null;
  }

  let Mp4MuxerMod;
  try {
    Mp4MuxerMod = await import("https://cdn.jsdelivr.net/npm/mp4-muxer@5.1.3/build/mp4-muxer.mjs");
  } catch {
    return null;
  }
  const { Muxer, ArrayBufferTarget } = Mp4MuxerMod;

  // Test H.264 encoder availability
  const vConfig = {
    codec: "avc1.64002a",
    width: W,
    height: H,
    bitrate: 6_500_000,
    framerate: FPS,
  };
  let support = await VideoEncoder.isConfigSupported(vConfig).catch(() => ({ supported: false }));
  if (!support.supported) {
    vConfig.codec = "avc1.4d002a";
    support = await VideoEncoder.isConfigSupported(vConfig).catch(() => ({ supported: false }));
  }
  if (!support.supported) {
    vConfig.codec = "avc1.42002a";
    support = await VideoEncoder.isConfigSupported(vConfig).catch(() => ({ supported: false }));
  }
  if (!support.supported) return null;

  // Check AAC AudioEncoder if we have voiceover audio
  let useAudio = false;
  if (voiceAudioBuffer && typeof AudioEncoder !== "undefined" && typeof AudioData !== "undefined") {
    const aSup = await AudioEncoder.isConfigSupported({
      codec: "mp4a.40.2",
      numberOfChannels: 2,
      sampleRate: 48000,
      bitrate: 192_000,
    }).catch(() => ({ supported: false }));
    useAudio = Boolean(aSup.supported);
  }

  const target = new ArrayBufferTarget();
  const muxer = new Muxer({
    target,
    video: { codec: "avc", width: W, height: H },
    ...(useAudio ? { audio: { codec: "aac", numberOfChannels: 2, sampleRate: 48000 } } : {}),
    fastStart: "in-memory",
    firstTimestampBehavior: "offset",
  });

  const vEnc = new VideoEncoder({
    output: (chunk, meta) => muxer.addVideoChunk(chunk, meta),
    error: (e) => {
      throw e;
    },
  });
  vEnc.configure(vConfig);

  let aEnc = null;
  if (useAudio) {
    aEnc = new AudioEncoder({
      output: (chunk, meta) => muxer.addAudioChunk(chunk, meta),
      error: (e) => {
        throw e;
      },
    });
    aEnc.configure({
      codec: "mp4a.40.2",
      numberOfChannels: 2,
      sampleRate: 48000,
      bitrate: 192_000,
    });
  }

  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext("2d");

  const totalFrames = Math.max(FPS, Math.ceil(totalDur * FPS));
  const isOutro = plan.settings.outro_enabled && plan.settings.mode === "is_auto" && plan.script.is_car_video;
  const outroDur = isOutro ? 2.2 : 0;

  for (let f = 0; f < totalFrames; f++) {
    const t = f / FPS;
    if (isOutro && t >= bodyDur) {
      drawOutroCard(ctx, plan, t - bodyDur, outroDur);
    } else {
      const item = timeline.find((seg) => t >= seg.outStart && t < seg.outEnd) || timeline[timeline.length - 1];
      const localT = t - item.outStart;
      const srcT = Math.min(item.end_sec, item.start_sec + localT * item.speed);
      const clip = plan.clips[item.clip_index] || plan.clips[0];
      await seekFast(clip.videoEl, srcT);

      const effFilter = item.filter_override || plan.global_filter;
      drawFramedVideo(ctx, clip.videoEl, item.framing, item.crop_x_ratio, effFilter);

      // Subtle fade transition at cut edges
      if (localT < 0.16 && item.idx > 0) {
        ctx.fillStyle = `rgba(0,0,0,${(1 - localT / 0.16) * 0.55})`;
        ctx.fillRect(0, 0, W, H);
      }

      if (plan.settings.branding_enabled) {
        drawBrandingOverlay(ctx, plan);
      }
      if (item.overlay_caption) {
        const segDur = item.outEnd - item.outStart;
        const alpha = localT < 0.25 ? localT / 0.25 : localT > segDur - 0.25 ? Math.max(0, (segDur - localT) / 0.25) : 1;
        drawCallout(ctx, item.overlay_caption, alpha);
      }
      if (plan.settings.subtitles_enabled && cues.length) {
        drawSubtitleAtTime(ctx, cues, t);
      }
    }

    const frame = new VideoFrame(canvas, {
      timestamp: Math.round((f * 1_000_000) / FPS),
      duration: Math.round(1_000_000 / FPS),
    });
    vEnc.encode(frame, { keyFrame: f % (FPS * 2) === 0 });
    frame.close();

    // Prevent encoder queue overload
    while (vEnc.encodeQueueSize > 8) {
      await new Promise((r) => setTimeout(r, 4));
    }

    if (f % 10 === 0 && onProgress) {
      const pct = 52 + Math.round((f / totalFrames) * 42);
      onProgress("rendering_clips", pct, `Рендирам кадър ${f + 1}/${totalFrames} (1080×1920 H.264)...`);
    }
  }

  // Encode stereo 48kHz AAC audio track padded cleanly to totalDur
  if (aEnc && voiceAudioBuffer) {
    if (onProgress) onProgress("compositing", 95, "Мастерирам и вграждам българското аудио в MP4...");
    const sr = 48000;
    const totalSamples = Math.ceil(totalDur * sr);
    const offline = new OfflineAudioContext(2, totalSamples, sr);
    const src = offline.createBufferSource();
    src.buffer = voiceAudioBuffer;
    src.connect(offline.destination);
    src.start(0);
    const rendered = await offline.startRendering();
    const ch0 = rendered.getChannelData(0);
    const ch1 = rendered.getChannelData(1);

    const chunkFrames = 1024;
    for (let off = 0; off < totalSamples; off += chunkFrames) {
      const n = Math.min(chunkFrames, totalSamples - off);
      const planar = new Float32Array(n * 2);
      planar.set(ch0.subarray(off, off + n), 0);
      planar.set(ch1.subarray(off, off + n), n);
      const ad = new AudioData({
        format: "f32-planar",
        sampleRate: sr,
        numberOfFrames: n,
        numberOfChannels: 2,
        timestamp: Math.round((off / sr) * 1_000_000),
        data: planar,
      });
      aEnc.encode(ad);
      ad.close();
    }
    await aEnc.flush();
    aEnc.close();
  }

  await vEnc.flush();
  vEnc.close();
  muxer.finalize();

  return {
    blob: new Blob([target.buffer], { type: "video/mp4" }),
    ext: "mp4",
  };
}

async function renderFallbackMediaRecorder(plan, timeline, bodyDur, totalDur, voiceAudioBuffer, cues, onProgress) {
  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext("2d");

  const stream = canvas.captureStream(FPS);
  let audioCtx = null;
  if (voiceAudioBuffer) {
    audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    const dest = audioCtx.createMediaStreamDestination();
    const src = audioCtx.createBufferSource();
    src.buffer = voiceAudioBuffer;
    src.connect(dest);
    dest.stream.getAudioTracks().forEach((tr) => stream.addTrack(tr));
    if (audioCtx.state === "suspended") await audioCtx.resume().catch(() => {});
    src.start(0);
  }

  const mime =
    ["video/mp4;codecs=avc1.42E01E,mp4a.40.2", "video/mp4", "video/webm;codecs=vp9,opus", "video/webm"].find((m) =>
      MediaRecorder.isTypeSupported(m)
    ) || "";
  const recorder = new MediaRecorder(stream, { ...(mime ? { mimeType: mime } : {}), videoBitsPerSecond: 7_500_000 });
  const chunks = [];
  recorder.ondataavailable = (e) => {
    if (e.data?.size) chunks.push(e.data);
  };
  const stopped = new Promise((res) => (recorder.onstop = res));
  recorder.start(250);

  const isOutro = plan.settings.outro_enabled && plan.settings.mode === "is_auto" && plan.script.is_car_video;
  const outroDur = isOutro ? 2.2 : 0;
  const startWall = performance.now();

  while (true) {
    const t = (performance.now() - startWall) / 1000;
    if (t >= totalDur) break;

    if (isOutro && t >= bodyDur) {
      drawOutroCard(ctx, plan, t - bodyDur, outroDur);
    } else {
      const item = timeline.find((seg) => t >= seg.outStart && t < seg.outEnd) || timeline[timeline.length - 1];
      const localT = t - item.outStart;
      const srcT = Math.min(item.end_sec, item.start_sec + localT * item.speed);
      const clip = plan.clips[item.clip_index] || plan.clips[0];
      await seekFast(clip.videoEl, srcT);
      drawFramedVideo(ctx, clip.videoEl, item.framing, item.crop_x_ratio, item.filter_override || plan.global_filter);
      if (plan.settings.branding_enabled) drawBrandingOverlay(ctx, plan);
      if (item.overlay_caption) drawCallout(ctx, item.overlay_caption, 1);
      if (plan.settings.subtitles_enabled && cues.length) drawSubtitleAtTime(ctx, cues, t);
    }

    if (onProgress) {
      const pct = 52 + Math.min(46, Math.round((t / totalDur) * 46));
      onProgress("rendering_clips", pct, `Записвам видео в реално време (${t.toFixed(1)}s / ${totalDur.toFixed(1)}s)...`);
    }
    await new Promise((r) => setTimeout(r, Math.round(1000 / FPS)));
  }

  recorder.stop();
  await stopped;
  if (audioCtx) audioCtx.close().catch(() => {});

  return {
    blob: new Blob(chunks, { type: mime || "video/webm" }),
    ext: mime.includes("mp4") ? "mp4" : "webm",
  };
}

export async function renderPlanInBrowser(plan, voiceResult, onProgress) {
  if (document.fonts && document.fonts.ready) {
    await document.fonts.ready.catch(() => {});
  }
  const cues = buildSubtitleCues(voiceResult.timings);
  const targetBody = voiceResult.durationSec > 0 ? voiceResult.durationSec + 0.55 : null;
  const aligned = alignCuts(plan.cuts, plan.clips, targetBody);

  let cursor = 0;
  const timeline = aligned.map((seg, idx) => {
    const effDur = Math.max(0.6, (seg.end_sec - seg.start_sec) / (seg.speed || 1));
    const entry = { ...seg, idx, outStart: cursor, outEnd: cursor + effDur };
    cursor += effDur;
    return entry;
  });

  const bodyDur = cursor;
  const isOutro = plan.settings.outro_enabled && plan.settings.mode === "is_auto" && plan.script.is_car_video;
  const totalDur = bodyDur + (isOutro ? 2.2 : 0);

  if (onProgress) onProgress("rendering_clips", 50, "Стартирам 1080×1920 H.264 енкодер...");

  let result = null;
  try {
    result = await tryRenderWebCodecsMp4(plan, timeline, bodyDur, totalDur, voiceResult.audioBuffer, cues, onProgress);
  } catch (e) {
    console.warn("WebCodecs fallback triggered:", e);
  }

  if (!result) {
    result = await renderFallbackMediaRecorder(plan, timeline, bodyDur, totalDur, voiceResult.audioBuffer, cues, onProgress);
  }

  const sizeMb = Math.round((result.blob.size / (1024 * 1024)) * 100) / 100;
  if (onProgress) onProgress("done", 100, `Готово! Видеото е ${totalDur.toFixed(1)}s (${sizeMb} MB) в 1080×1920.`);

  return {
    blob: result.blob,
    url: URL.createObjectURL(result.blob),
    ext: result.ext,
    durationSec: Math.round(totalDur * 10) / 10,
    sizeMb,
  };
}
