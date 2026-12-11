/**
 * IS AUTO Varna — Optical Video Telemetry, Filter Decision Engine, Gemini AI Director & Bulgarian TTS
 * Runs 100% natively in the browser (zero upload latency, works on free HF Static Space).
 */

export const DEALER = {
  name: "IS AUTO Варна",
  address: "Варна, Бизнес парк сграда Б6",
  phone: "0899 266 666",
  website: "isautovarna.mobile.bg",
};

export const GEMINI_VISION_MODELS = [
  "gemini-3.8-flash",
  "gemini-3.5-flash",
  "gemini-3.5-flash-lite",
  "gemini-4-hydrogen",
];

export const GEMINI_TTS_MODELS = [
  "gemini-3.8-flash-tts",
  "gemini-3.1-flash-tts-preview",
  "gemini-2.5-flash-preview-tts",
];

export const FILTER_BOUNDS = {
  brightness: [-0.16, 0.16],
  contrast: [0.86, 1.30],
  saturation: [0.82, 1.32],
  gamma: [0.80, 1.32],
  color_temp_k: [4800, 8600],
  sharpen: [0.0, 0.75],
};

export function clampFilter(name, val) {
  const [lo, hi] = FILTER_BOUNDS[name];
  const v = Math.max(lo, Math.min(hi, Number(val)));
  return name === "color_temp_k" ? Math.round(v) : Math.round(v * 1000) / 1000;
}

export function formatEurInt(amount) {
  return Math.round(amount).toString().replace(/\B(?=(\d{3})+(?!\d))/g, " ");
}

export function calculateIsAutoLeasing(priceEur, vatMode = "standard") {
  const raw = Number(priceEur);
  if (!raw || raw <= 0) {
    return {
      has_price: false,
      price_badge_text: "",
      down_payment_text: "",
      monthly_text: "",
      summary_bg: "Гъвкав лизинг с бързо одобрение и възможност за бартер.",
    };
  }
  const gross = vatMode === "excl_vat" ? raw * 1.2 : raw;
  const down = gross * 0.2;
  const principal = Math.max(0, gross - down);
  const r = 0.15 / 12;
  const n = 60;
  const monthly = (principal * r) / (1 - Math.pow(1 + r, -n));

  const rawFmt = formatEurInt(raw);
  const downFmt = formatEurInt(down);
  const monthlyFmt = formatEurInt(monthly);
  const badge =
    vatMode === "excl_vat"
      ? `${rawFmt} € БЕЗ ДДС`
      : vatMode === "incl_vat"
      ? `${rawFmt} € С ДДС`
      : `${rawFmt} €`;

  return {
    has_price: true,
    raw_price_eur: raw,
    gross_price_eur: gross,
    down_payment_eur: Math.round(down),
    monthly_eur: Math.round(monthly),
    price_badge_text: badge,
    down_payment_text: `${downFmt} €`,
    monthly_text: `${monthlyFmt} €/мес.`,
    summary_bg: `Цена ${badge} | Лизинг 60 мес.: 20% първоначална (${downFmt} €) и около ${monthlyFmt} € на месец.`,
  };
}

export function loadVideoElement(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const video = document.createElement("video");
    video.muted = true;
    video.playsInline = true;
    video.preload = "auto";
    video.crossOrigin = "anonymous";
    video.src = url;

    const timer = setTimeout(() => {
      reject(new Error(`Таймаут при зареждане на видео файла ${file.name}.`));
    }, 20000);

    video.onloadedmetadata = () => {
      clearTimeout(timer);
      resolve({ video, url });
    };
    video.onerror = () => {
      clearTimeout(timer);
      reject(new Error(`Браузърът не успя да декодира видео файла ${file.name}. Опитай с MP4 (H.264).`));
    };
  });
}

export function seekVideo(video, targetSec) {
  return new Promise((resolve) => {
    const clamped = Math.max(0, Math.min(targetSec, Math.max(0, (video.duration || 1) - 0.04)));
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      video.removeEventListener("seeked", finish);
      clearTimeout(tid);
      // Small rAF ensures frame decoded onto compositor surface
      requestAnimationFrame(() => resolve());
    };
    const tid = setTimeout(finish, 2500);
    video.addEventListener("seeked", finish, { once: true });
    try {
      video.currentTime = clamped;
    } catch {
      finish();
    }
  });
}

function percentile(sortedArr, p) {
  if (!sortedArr.length) return 0;
  const idx = Math.min(sortedArr.length - 1, Math.max(0, Math.floor((p / 100) * sortedArr.length)));
  return sortedArr[idx];
}

function analyzeFramePixels(imgData, prevGray) {
  const { width, height, data } = imgData;
  const total = width * height;
  const lumas = new Float32Array(total);
  const gray = new Uint8Array(total);

  let sumL = 0;
  let shadowCnt = 0;
  let highCnt = 0;
  let sumSat = 0;
  let sumWarmth = 0;

  for (let i = 0, p = 0; i < data.length; i += 4, p++) {
    const r = data[i];
    const g = data[i + 1];
    const b = data[i + 2];
    const y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    lumas[p] = y;
    gray[p] = y;
    sumL += y;
    if (y < 16) shadowCnt++;
    if (y > 244) highCnt++;

    const mx = Math.max(r, g, b);
    const mn = Math.min(r, g, b);
    const sat = mx > 0 ? ((mx - mn) / mx) * 255 : 0;
    sumSat += sat;
    sumWarmth += (r - b) * 0.55;
  }

  const meanL = sumL / total;
  let varL = 0;
  for (let p = 0; p < total; p++) {
    const d = lumas[p] - meanL;
    varL += d * d;
  }
  const stdL = Math.sqrt(varL / total);

  // Sample every 4th pixel for fast percentile calculation
  const sample = [];
  for (let p = 0; p < total; p += 4) sample.push(lumas[p]);
  sample.sort((a, b) => a - b);
  const p5 = percentile(sample, 5);
  const p50 = percentile(sample, 50);
  const p95 = percentile(sample, 95);

  // Discrete 3x3 Laplacian variance for focus/sharpness + horizontal gradient energy for subject center X
  let lapSum = 0;
  let lapSqSum = 0;
  let lapCnt = 0;
  const colEnergy = new Float32Array(width);
  const y0 = Math.floor(height * 0.16);
  const y1 = Math.floor(height * 0.86);

  for (let y = 1; y < height - 1; y += 2) {
    const row = y * width;
    for (let x = 1; x < width - 1; x += 2) {
      const idx = row + x;
      const lap =
        gray[idx - width] +
        gray[idx + width] +
        gray[idx - 1] +
        gray[idx + 1] -
        4 * gray[idx];
      lapSum += lap;
      lapSqSum += lap * lap;
      lapCnt++;

      if (y >= y0 && y <= y1) {
        const gx = Math.abs(gray[idx + 1] - gray[idx - 1]);
        const gy = Math.abs(gray[idx + width] - gray[idx - width]);
        colEnergy[x] += gx + gy;
      }
    }
  }
  const lapMean = lapSum / Math.max(1, lapCnt);
  const lapVar = Math.max(0, lapSqSum / Math.max(1, lapCnt) - lapMean * lapMean);
  const sharpness = Math.min(500, lapVar * 0.35);

  // Subject center X & horizontal span ratio
  let totalE = 0;
  let weightedX = 0;
  for (let x = 0; x < width; x++) {
    totalE += colEnergy[x];
    weightedX += (x / Math.max(1, width - 1)) * colEnergy[x];
  }
  let centerX = totalE > 1 ? weightedX / totalE : 0.5;
  centerX = Math.max(0.15, Math.min(0.85, centerX));

  let widthRatio = 0.55;
  if (totalE > 1) {
    let acc = 0;
    let leftX = 0;
    let rightX = width - 1;
    let gotL = false;
    for (let x = 0; x < width; x++) {
      acc += colEnergy[x] / totalE;
      if (!gotL && acc >= 0.125) {
        leftX = x;
        gotL = true;
      }
      if (acc >= 0.875) {
        rightX = x;
        break;
      }
    }
    widthRatio = Math.max(0.12, Math.min(1.0, (rightX - leftX) / Math.max(1, width)));
  }

  // Inter-frame motion
  let motion = 0;
  if (prevGray && prevGray.length === gray.length) {
    let diff = 0;
    for (let p = 0; p < total; p += 4) {
      diff += Math.abs(gray[p] - prevGray[p]);
    }
    motion = diff / (total / 4);
  }

  return {
    luma: meanL,
    p5,
    p50,
    p95,
    shadowClipPct: (shadowCnt / total) * 100,
    highlightClipPct: (highCnt / total) * 100,
    contrast: stdL,
    dynamicRange: p95 - p5,
    saturation: sumSat / total,
    warmth: sumWarmth / total,
    sharpness,
    motion,
    centerX,
    widthRatio,
    gray,
  };
}

export function evaluateBaselineFilter(m) {
  let brightness = 0.0;
  let contrast = 1.0;
  let saturation = 1.0;
  let gamma = 1.0;
  let color_temp_k = 6500;
  let denoise = false;
  let sharpen = 0.0;
  let stabilize = false;
  const reasons = [];
  const tags = [];

  if (m.mean_luma < 102 || m.p50_luma < 92) {
    const deficit = Math.max(108 - m.mean_luma, 100 - m.p50_luma);
    brightness = clampFilter("brightness", Math.min(0.14, 0.025 + deficit * 0.0018));
    gamma = clampFilter("gamma", Math.min(1.28, 1.05 + deficit * 0.0038));
    if (m.mean_luma < 78 || m.shadow_clip_pct > 18) {
      denoise = true;
      reasons.push(
        `кадрите са осезаемо тъмни/недоекспонирани (средна яркост ${Math.round(m.mean_luma)}/255, сенки ${Math.round(m.shadow_clip_pct)}%) — повдигам яркостта и гамата`
      );
      tags.push(`Яркост +${Math.round(brightness * 100)}%`, `Гама ${gamma.toFixed(2)}`, "Почистване на сенки");
    } else {
      reasons.push(`видеото е леко тъмно (средна яркост ${Math.round(m.mean_luma)}/255) — добавям премерено осветляване`);
      tags.push(`Яркост +${Math.round(brightness * 100)}%`, `Гама ${gamma.toFixed(2)}`);
    }
  } else if (m.mean_luma > 168 || (m.highlight_clip_pct > 14 && m.mean_luma > 152)) {
    const excess = Math.max(m.mean_luma - 156, 10);
    brightness = clampFilter("brightness", -Math.min(0.11, 0.025 + excess * 0.0015));
    gamma = clampFilter("gamma", Math.max(0.84, 0.96 - excess * 0.0022));
    reasons.push(`кадрите са преекспонирани (яркост ${Math.round(m.mean_luma)}/255) — балансирам експозицията`);
    tags.push(`Яркост ${Math.round(brightness * 100)}%`, `Гама ${gamma.toFixed(2)}`);
  }

  if (m.std_luma < 40 || m.dynamic_range < 120) {
    const flat = Math.max(44 - m.std_luma, (130 - m.dynamic_range) * 0.25);
    contrast = clampFilter("contrast", Math.min(1.22, 1.07 + flat * 0.006));
    reasons.push(`нисък контраст (динамичен обхват ${Math.round(m.dynamic_range)}) — подсилвам контраста`);
    tags.push(`Контраст +${Math.round((contrast - 1) * 100)}%`);
  } else if (brightness > 0.04 && m.std_luma < 56) {
    contrast = clampFilter("contrast", 1.08);
    tags.push("Контраст +8%");
  } else if (m.std_luma > 82) {
    contrast = clampFilter("contrast", 0.93);
    reasons.push("твърде остър контраст — омекотявам леко тоновете");
    tags.push("Контраст -7%");
  }

  if (m.mean_saturation < 50) {
    saturation = clampFilter("saturation", Math.min(1.22, 1.07 + (52 - m.mean_saturation) * 0.004));
    reasons.push(`цветовете са бледи (наситеност ${Math.round(m.mean_saturation)}/255) — освежавам цветовете`);
    tags.push(`Наситеност +${Math.round((saturation - 1) * 100)}%`);
  } else if (m.mean_saturation > 158) {
    saturation = clampFilter("saturation", 0.90);
    reasons.push("пренаситени цветове — нормализирам за натурална визия");
    tags.push("Наситеност -10%");
  }

  if (m.warmth_bias > 15) {
    const shift = Math.min(1400, Math.round((m.warmth_bias - 10) * 80));
    color_temp_k = clampFilter("color_temp_k", 6500 + shift);
    reasons.push("силно жълт оттенък — охлаждам баланса на бялото");
    tags.push(`Баланс бяло ${color_temp_k}K`);
  } else if (m.warmth_bias < -14) {
    const shift = Math.min(1200, Math.round((Math.abs(m.warmth_bias) - 9) * 75));
    color_temp_k = clampFilter("color_temp_k", 6500 - shift);
    reasons.push("твърде студен/син оттенък — затоплям баланса на бялото");
    tags.push(`Баланс бяло ${color_temp_k}K`);
  }

  if (m.sharpness_score > 6 && m.sharpness_score < 48) {
    sharpen = 0.4;
    reasons.push("леко мек фокус — добавям фино изостряне");
    tags.push("Изостряне");
  }

  if (m.shake_score > 26) {
    stabilize = true;
    reasons.push("засечено е трептене — изрязвам нестабилните участъци");
    tags.push("Филтър трептене");
  }

  const needs_filter =
    Math.abs(brightness) >= 0.02 ||
    Math.abs(contrast - 1) >= 0.04 ||
    Math.abs(saturation - 1) >= 0.05 ||
    Math.abs(gamma - 1) >= 0.04 ||
    Math.abs(color_temp_k - 6500) >= 350 ||
    denoise ||
    sharpen >= 0.2;

  if (!needs_filter) {
    return {
      needs_filter: false,
      severity: "none",
      reason_bg: `Осветлението, контрастът и цветовете са отлично балансирани (яркост ${Math.round(m.mean_luma)}/255, контраст ${Math.round(m.std_luma)}, наситеност ${Math.round(m.mean_saturation)}) — НЕ е нужен филтър за яркост или цветове; запазвам натуралната картина.`,
      applied_tags: ["Без нужда от филтър — натурална картина"],
      brightness: 0,
      contrast: 1,
      saturation: 1,
      gamma: 1,
      color_temp_k: 6500,
      denoise: false,
      sharpen: 0,
      stabilize,
    };
  }

  const score = Math.abs(brightness) * 8 + Math.abs(contrast - 1) * 3 + Math.abs(gamma - 1) * 3;
  const severity = score >= 1.55 ? "strong" : score >= 0.85 ? "moderate" : "subtle";
  const joined = reasons.join("; ");
  const reason_bg = joined ? joined.charAt(0).toUpperCase() + joined.slice(1) + "." : "Премерена цветова корекция за чиста картина.";

  return {
    needs_filter: true,
    severity,
    reason_bg,
    applied_tags: tags,
    brightness,
    contrast,
    saturation,
    gamma,
    color_temp_k,
    denoise,
    sharpen,
    stabilize,
  };
}

export async function analyzeVideoFileInBrowser(file, clipIndex, onLog) {
  const { video, url } = await loadVideoElement(file);
  const w = video.videoWidth || 1080;
  const h = video.videoHeight || 1920;
  const duration = Number.isFinite(video.duration) && video.duration > 0.2 ? video.duration : 5.0;
  const ratio = w / Math.max(1, h);
  const orientation = ratio < 0.85 ? "vertical" : ratio > 1.15 ? "horizontal" : "square";

  const nFrames = duration <= 4 ? 6 : duration <= 12 ? 10 : 12;
  const startT = Math.min(0.15, duration * 0.04);
  const endT = Math.max(startT + 0.1, duration - Math.min(0.25, duration * 0.04));

  const sampleMax = 320;
  const scale = sampleMax / Math.max(w, h);
  const sw = Math.max(64, Math.round(w * scale));
  const sh = Math.max(64, Math.round(h * scale));

  const workCanvas = document.createElement("canvas");
  workCanvas.width = sw;
  workCanvas.height = sh;
  const wctx = workCanvas.getContext("2d", { willReadFrequently: true });

  // Contact sheet setup (up to 12 frames in 4x3 grid)
  const cols = Math.min(4, nFrames);
  const rows = Math.ceil(nFrames / cols);
  const tileW = 300;
  const tileH = Math.max(170, Math.min(360, Math.round(tileW * (h / Math.max(1, w)))));
  const pad = 6;
  const sheet = document.createElement("canvas");
  sheet.width = cols * tileW + (cols + 1) * pad;
  sheet.height = rows * tileH + (rows + 1) * pad;
  const sctx = sheet.getContext("2d");
  sctx.fillStyle = "#101216";
  sctx.fillRect(0, 0, sheet.width, sheet.height);

  const frames = [];
  let prevGray = null;
  let bestHeroScore = -1e9;
  const heroCanvas = document.createElement("canvas");
  const heroMax = 640;
  const hScale = heroMax / Math.max(w, h);
  heroCanvas.width = Math.max(160, Math.round(w * hScale));
  heroCanvas.height = Math.max(160, Math.round(h * hScale));
  const hctx = heroCanvas.getContext("2d");

  const lumas = [], p5s = [], p50s = [], p95s = [], shads = [], highs = [], stds = [], drs = [], sats = [], warms = [], sharps = [], motions = [], cxs = [], wrs = [];

  for (let i = 0; i < nFrames; i++) {
    const t = nFrames === 1 ? startT : startT + ((endT - startT) * i) / (nFrames - 1);
    await seekVideo(video, t);
    wctx.drawImage(video, 0, 0, sw, sh);
    const imgData = wctx.getImageData(0, 0, sw, sh);
    const fm = analyzeFramePixels(imgData, prevGray);
    prevGray = fm.gray;

    lumas.push(fm.luma);
    p5s.push(fm.p5);
    p50s.push(fm.p50);
    p95s.push(fm.p95);
    shads.push(fm.shadowClipPct);
    highs.push(fm.highlightClipPct);
    stds.push(fm.contrast);
    drs.push(fm.dynamicRange);
    sats.push(fm.saturation);
    warms.push(fm.warmth);
    sharps.push(fm.sharpness);
    if (i > 0) motions.push(fm.motion);
    cxs.push(fm.centerX);
    wrs.push(fm.widthRatio);

    const usable = fm.luma > 18 && fm.sharpness > 10 && fm.motion < 48;
    frames.push({
      t: Math.round(t * 100) / 100,
      luma: Math.round(fm.luma * 10) / 10,
      contrast: Math.round(fm.contrast * 10) / 10,
      saturation: Math.round(fm.saturation * 10) / 10,
      sharpness: Math.round(fm.sharpness * 10) / 10,
      motion: Math.round(fm.motion * 10) / 10,
      is_usable: usable,
    });

    // Paint frame into timestamp-labeled contact sheet
    const r = Math.floor(i / cols);
    const c = i % cols;
    const x0 = pad + c * (tileW + pad);
    const y0 = pad + r * (tileH + pad);
    const fit = Math.min(tileW / w, tileH / h);
    const dw = Math.round(w * fit);
    const dh = Math.round(h * fit);
    sctx.drawImage(video, x0 + Math.floor((tileW - dw) / 2), y0 + Math.floor((tileH - dh) / 2), dw, dh);

    const lbl = `К${clipIndex + 1} • ${t.toFixed(2)}s`;
    sctx.font = "700 15px Manrope, sans-serif";
    const tw = sctx.measureText(lbl).width;
    sctx.fillStyle = "rgba(12,14,18,0.88)";
    sctx.fillRect(x0 + 4, y0 + 4, tw + 18, 24);
    sctx.fillStyle = "#dc2626";
    sctx.fillRect(x0 + 4, y0 + 4, 4, 24);
    sctx.fillStyle = "#ffffff";
    sctx.fillText(lbl, x0 + 13, y0 + 21);

    // Track sharpest well-exposed hero frame
    const posBonus = t >= duration * 0.15 && t <= duration * 0.85 ? 1.15 : 0.9;
    const score = (Math.min(fm.sharpness, 220) - Math.abs(fm.luma - 128) * 0.6 - fm.motion * 1.2) * posBonus;
    if (score > bestHeroScore) {
      bestHeroScore = score;
      hctx.drawImage(video, 0, 0, heroCanvas.width, heroCanvas.height);
    }
  }

  const avg = (arr) => (arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : 0);
  const med = (arr) => {
    if (!arr.length) return 0;
    const s = [...arr].sort((a, b) => a - b);
    return s[Math.floor(s.length / 2)];
  };

  const metrics = {
    clip_index: clipIndex,
    clip_id: `clip_${clipIndex}`,
    filename: file.name,
    file,
    objectUrl: url,
    videoEl: video,
    display_width: w,
    display_height: h,
    duration: Math.round(duration * 100) / 100,
    orientation,
    mean_luma: Math.round(avg(lumas) * 10) / 10,
    p5_luma: Math.round(avg(p5s) * 10) / 10,
    p50_luma: Math.round(avg(p50s) * 10) / 10,
    p95_luma: Math.round(avg(p95s) * 10) / 10,
    shadow_clip_pct: Math.round(avg(shads) * 10) / 10,
    highlight_clip_pct: Math.round(avg(highs) * 10) / 10,
    std_luma: Math.round(avg(stds) * 10) / 10,
    dynamic_range: Math.round(avg(drs) * 10) / 10,
    mean_saturation: Math.round(avg(sats) * 10) / 10,
    warmth_bias: Math.round(avg(warms) * 10) / 10,
    sharpness_score: Math.round(med(sharps) * 10) / 10,
    shake_score: motions.length ? Math.round(percentile([...motions].sort((a, b) => a - b), 75) * 10) / 10 : 0,
    subject_center_x: Math.round(med(cxs) * 1000) / 1000,
    subject_width_ratio: Math.round(med(wrs) * 1000) / 1000,
    frames,
    contactSheetB64: sheet.toDataURL("image/jpeg", 0.82).split(",")[1],
    heroCanvas,
  };

  metrics.baseline_filter = evaluateBaselineFilter(metrics);
  metrics.recommended_framing =
    orientation === "horizontal" && metrics.subject_width_ratio > 0.58 ? "blur_bg" : "smart_crop";

  if (onLog) {
    onLog(
      `Клип ${clipIndex + 1} (${file.name}): ${w}×${h} (${orientation}), ${metrics.duration}s | ` +
        `Яркост=${Math.round(metrics.mean_luma)}/255, Контраст=${Math.round(metrics.std_luma)}, Острота=${Math.round(metrics.sharpness_score)}`
    );
  }
  return metrics;
}

function buildFallbackCuts(clips) {
  const cuts = [];
  for (const clip of clips) {
    const dur = clip.duration;
    const usable = clip.frames.filter((f) => f.is_usable);
    let s = usable.length >= 2 ? Math.max(0, usable[0].t - 0.15) : Math.min(0.35, dur * 0.05);
    let e = usable.length >= 2 ? Math.min(dur, usable[usable.length - 1].t + 0.35) : Math.max(s + 1, dur - 0.3);

    if (e - s > 11 && clips.length === 1) {
      const span = e - s;
      const segLen = Math.min(4.8, span / 3.1);
      const anchors = [s, s + span * 0.36, Math.max(s + span * 0.68, e - segLen)];
      const labels = ["Начален кадър", "Детайли и акцент", "Финален изглед"];
      anchors.forEach((a, i) => {
        const st = Math.round(a * 100) / 100;
        const en = Math.round(Math.min(dur, a + segLen) * 100) / 100;
        if (en - st >= 1.1) {
          cuts.push({
            clip_index: clip.clip_index,
            clip_id: clip.clip_id,
            start_sec: st,
            end_sec: en,
            speed: 1.0,
            framing: clip.recommended_framing,
            crop_x_ratio: clip.subject_center_x,
            shot_label_bg: labels[i],
            reason_bg: "Подбран най-стабилният и фокусиран участък от видеото.",
            overlay_caption: null,
            transition_out: "fade",
            filter_override: { ...clip.baseline_filter },
          });
        }
      });
    } else {
      const segEnd = Math.min(e, s + (clips.length > 1 ? 6.5 : 16));
      if (segEnd - s < 0.9) {
        s = 0;
        e = Math.max(0.8, dur);
      } else {
        e = segEnd;
      }
      cuts.push({
        clip_index: clip.clip_index,
        clip_id: clip.clip_id,
        start_sec: Math.round(s * 100) / 100,
        end_sec: Math.round(e * 100) / 100,
        speed: 1.0,
        framing: clip.recommended_framing,
        crop_x_ratio: clip.subject_center_x,
        shot_label_bg: `Сцена ${clip.clip_index + 1}`,
        reason_bg: "Изрязани са неясните начални/крайни секунди.",
        overlay_caption: null,
        transition_out: "fade",
        filter_override: { ...clip.baseline_filter },
      });
    }
  }
  return cuts;
}

function sanitizeFilter(raw, fallback) {
  if (!raw || typeof raw !== "object") return { ...fallback };
  const needs = Boolean(raw.needs_filter ?? fallback.needs_filter);
  if (!needs) {
    return {
      needs_filter: false,
      severity: "none",
      reason_bg: String(raw.reason_bg || fallback.reason_bg),
      applied_tags: ["Без нужда от филтър — натурална картина"],
      brightness: 0,
      contrast: 1,
      saturation: 1,
      gamma: 1,
      color_temp_k: 6500,
      denoise: false,
      sharpen: 0,
      stabilize: Boolean(raw.stabilize),
    };
  }
  const brightness = clampFilter("brightness", raw.brightness ?? fallback.brightness);
  const contrast = clampFilter("contrast", raw.contrast ?? fallback.contrast);
  const saturation = clampFilter("saturation", raw.saturation ?? fallback.saturation);
  const gamma = clampFilter("gamma", raw.gamma ?? fallback.gamma);
  const color_temp_k = clampFilter("color_temp_k", raw.color_temp_k ?? fallback.color_temp_k);
  const sharpen = clampFilter("sharpen", raw.sharpen ?? fallback.sharpen);
  const denoise = Boolean(raw.denoise ?? fallback.denoise);
  const stabilize = Boolean(raw.stabilize ?? fallback.stabilize);

  const tags = [];
  if (Math.abs(brightness) >= 0.015) tags.push(`Яркост ${brightness > 0 ? "+" : ""}${Math.round(brightness * 100)}%`);
  if (Math.abs(gamma - 1) >= 0.03) tags.push(`Гама ${gamma.toFixed(2)}`);
  if (Math.abs(contrast - 1) >= 0.03) tags.push(`Контраст ${contrast > 1 ? "+" : ""}${Math.round((contrast - 1) * 100)}%`);
  if (Math.abs(saturation - 1) >= 0.04) tags.push(`Наситеност ${saturation > 1 ? "+" : ""}${Math.round((saturation - 1) * 100)}%`);
  if (Math.abs(color_temp_k - 6500) >= 300) tags.push(`Баланс бяло ${color_temp_k}K`);
  if (denoise) tags.push("Почистване на сенки");
  if (sharpen >= 0.15) tags.push("Изостряне");
  if (stabilize) tags.push("Стабилизация");
  if (!tags.length) {
    return sanitizeFilter({ needs_filter: false, reason_bg: raw.reason_bg }, fallback);
  }
  return {
    needs_filter: true,
    severity: ["subtle", "moderate", "strong"].includes(raw.severity) ? raw.severity : "moderate",
    reason_bg: String(raw.reason_bg || fallback.reason_bg),
    applied_tags: tags,
    brightness,
    contrast,
    saturation,
    gamma,
    color_temp_k,
    denoise,
    sharpen,
    stabilize,
  };
}

function sanitizeCuts(rawCuts, clips, clipFilters) {
  if (!Array.isArray(rawCuts) || !rawCuts.length) return buildFallbackCuts(clips);
  const out = [];
  for (const item of rawCuts.slice(0, 10)) {
    const idx = Number.isInteger(Number(item?.clip_index)) && clips[Number(item.clip_index)] ? Number(item.clip_index) : 0;
    const clip = clips[idx];
    let st = Number(item?.start_sec) || 0;
    let en = Number(item?.end_sec) || clip.duration;
    st = Math.max(0, Math.min(st, Math.max(0, clip.duration - 0.8)));
    en = Math.max(st + 0.8, Math.min(en, clip.duration));
    if (en - st < 0.7) continue;
    const speed = Math.round(Math.max(0.8, Math.min(1.35, Number(item?.speed) || 1)) * 100) / 100;
    const framing = ["smart_crop", "blur_bg"].includes(item?.framing) ? item.framing : clip.recommended_framing;
    const cx = Math.max(0.15, Math.min(0.85, Number(item?.crop_x_ratio) || clip.subject_center_x));
    const trans = ["cut", "fade", "smoothleft", "wipeleft"].includes(item?.transition_out) ? item.transition_out : "fade";
    out.push({
      clip_index: idx,
      clip_id: clip.clip_id,
      start_sec: Math.round(st * 100) / 100,
      end_sec: Math.round(en * 100) / 100,
      speed,
      framing,
      crop_x_ratio: Math.round(cx * 1000) / 1000,
      shot_label_bg: String(item?.shot_label_bg || `Сцена ${out.length + 1}`).slice(0, 48),
      reason_bg: String(item?.reason_bg || "Подбран силен визуален момент.").slice(0, 180),
      overlay_caption: item?.overlay_caption ? String(item.overlay_caption).trim().slice(0, 36) : null,
      transition_out: trans,
      filter_override: clipFilters[idx] ? { ...clipFilters[idx] } : { ...clip.baseline_filter },
    });
  }
  return out.length ? out : buildFallbackCuts(clips);
}

function extractJson(text) {
  let s = String(text || "").trim();
  s = s.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  try {
    return JSON.parse(s);
  } catch {
    const m = s.match(/\{[\s\S]*\}/);
    if (m) return JSON.parse(m[0]);
    throw new Error("Невалиден JSON отговор от Gemini.");
  }
}

async function callGeminiJson(apiKey, parts, temperature = 0.35) {
  let lastErr = null;
  for (const model of GEMINI_VISION_MODELS) {
    try {
      const res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            contents: [{ parts }],
            generationConfig: {
              temperature,
              responseMimeType: "application/json",
            },
          }),
        }
      );
      if (!res.ok) {
        const errTxt = await res.text();
        lastErr = new Error(`${model}: HTTP ${res.status} ${errTxt.slice(0, 120)}`);
        continue;
      }
      const data = await res.json();
      const txt = data?.candidates?.[0]?.content?.parts?.map((p) => p.text || "").join("") || "";
      if (txt) {
        return { parsed: extractJson(txt), modelUsed: model };
      }
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr || new Error("Gemini API не отговори.");
}

export async function createEditPlanInBrowser(clips, settings, geminiApiKey, onLog) {
  const leasing = calculateIsAutoLeasing(settings.price_eur, settings.vat_mode);
  const totalDur = clips.reduce((a, c) => a + c.duration, 0);
  const wordBudget =
    totalDur < 8.5
      ? "15-26 думи (около 5-8 секунди говор)"
      : totalDur < 16
      ? "26-44 думи (около 10-15 секунди говор)"
      : "45-68 думи (около 16-24 секунди говор)";

  const primaryBaseline = clips[0].baseline_filter;

  if (geminiApiKey && geminiApiKey.trim().length > 12) {
    try {
      if (onLog) onLog("Изпращам кадрите и оптичната телеметрия към Gemini AI Режисьор...");
      const telemetry = clips.map((c) => ({
        clip_index: c.clip_index,
        filename: c.filename,
        duration_sec: c.duration,
        resolution: `${c.display_width}x${c.display_height}`,
        orientation: c.orientation,
        mean_luma_0_255: c.mean_luma,
        p50_luma: c.p50_luma,
        shadow_clip_pct: c.shadow_clip_pct,
        highlight_clip_pct: c.highlight_clip_pct,
        contrast_std: c.std_luma,
        dynamic_range: c.dynamic_range,
        mean_saturation: c.mean_saturation,
        warmth_bias: c.warmth_bias,
        sharpness_score: c.sharpness_score,
        shake_score: c.shake_score,
        subject_center_x: c.subject_center_x,
        recommended_framing: c.recommended_framing,
        baseline_filter: c.baseline_filter,
        timeline_samples: c.frames,
      }));

      const isAuto = settings.mode === "is_auto";
      const prompt = `Ти си водещ AI видео режисьор, колорист и копирайтър за TikTok / Instagram Reels в България.
Пред теб са прикачени contact sheet изображения от ${clips.length} суров(и) клип(а) с маркери "К1 • 00.00s" + реалната оптична телеметрия.

${
  isAuto
    ? `КОНТЕКСТ: Автокъща ${DEALER.name} (${DEALER.address}, тел. ${DEALER.phone}).
Подаден модел: ${settings.car_title || "НЕ Е ПОДАДЕН — разпознай визуално от кадрите!"}
Цена и лизинг: ${leasing.has_price ? leasing.summary_bg : "НЕ Е ПОДАДЕНА ЦЕНА — НЕ измисляй цена!"}`
    : `КОНТЕКСТ: Универсален режим. Тема: ${settings.car_title || "Разпознай от кадрите."}`
}
Инструкции от потребителя: ${settings.user_prompt || "Няма — направи го максимално въздействащо."}

ОПТИЧНА ТЕЛЕМЕТРИЯ:
${JSON.stringify(telemetry)}

ЗАДАЧИ:
1. Разпознай точно какво има в кадрите (без да измисляш невидими екстри или цени).
2. Реши обективно и визуално дали е нужен филтър (яркост, гама, контраст, наситеност, баланс на бялото). НЕ слагай филтър ако осветлението вече е балансирано (needs_filter: false)! Обясни ясно на български в reason_bg.
3. Избери най-силните сцени (cuts) по точните времеви маркери, изрязвайки размазаните/празните участъци. НЕ повтаряй заглавието на автомобила в overlay_caption (използвай кратък акцент като "LED ФАРОВЕ", "КОЖЕН САЛОН", "ЛИЗИНГ 20%" или null).
4. Напиши естествен, жив български текст за видеото (${wordBudget}) + готов пост и хаштагове.

Върни САМО валиден JSON:
{
  "detected_subject_bg": "...",
  "is_car_video": true,
  "ai_summary_bg": "...",
  "global_filter": { "needs_filter": true, "severity": "none|subtle|moderate|strong", "reason_bg": "...", "brightness": 0, "contrast": 1, "saturation": 1, "gamma": 1, "color_temp_k": 6500, "denoise": false, "sharpen": 0, "stabilize": false },
  "clip_filters": {},
  "cuts": [{ "clip_index": 0, "start_sec": 0.3, "end_sec": 4.2, "speed": 1.0, "framing": "smart_crop", "crop_x_ratio": 0.5, "shot_label_bg": "...", "reason_bg": "...", "overlay_caption": null, "transition_out": "fade" }],
  "script": { "hook_bg": "...", "voiceover_text": "...", "on_screen_title": "...", "on_screen_subtitle": "...", "social_caption_bg": "...", "hashtags": ["#isauto", "#isautovarna", "#варна"] }
}`;

      const parts = [{ text: prompt }];
      clips.forEach((c) => {
        parts.push({ text: `Contact sheet Клип ${c.clip_index + 1} (${c.filename}, ${c.duration}s):` });
        parts.push({ inline_data: { mime_type: "image/jpeg", data: c.contactSheetB64 } });
      });

      const { parsed, modelUsed } = await callGeminiJson(geminiApiKey.trim(), parts, 0.35);
      const globalFilter = sanitizeFilter(parsed.global_filter, primaryBaseline);
      const clipFilters = {};
      clips.forEach((c) => {
        const cf = parsed.clip_filters?.[String(c.clip_index)];
        clipFilters[c.clip_index] = cf ? sanitizeFilter(cf, c.baseline_filter) : clips.length === 1 ? globalFilter : c.baseline_filter;
      });
      const cuts = sanitizeCuts(parsed.cuts, clips, clipFilters);
      const sc = parsed.script || {};
      const detected = String(parsed.detected_subject_bg || settings.car_title || "Автомобил в кадър");
      const isCar = parsed.is_car_video !== false;

      return {
        clips,
        global_filter: globalFilter,
        cuts,
        script: {
          detected_subject_bg: detected,
          is_car_video: isCar,
          hook_bg: String(sc.hook_bg || ""),
          voiceover_text: String(sc.voiceover_text || "").trim(),
          on_screen_title: String(sc.on_screen_title || settings.car_title || detected).slice(0, 44),
          on_screen_subtitle: String(
            sc.on_screen_subtitle || (leasing.has_price ? leasing.price_badge_text : isAuto ? DEALER.name : "")
          ).slice(0, 52),
          social_caption_bg: String(sc.social_caption_bg || `🔥 ${settings.car_title || detected}\n📍 ${DEALER.address}\n📞 ${DEALER.phone}`),
          hashtags: Array.isArray(sc.hashtags) && sc.hashtags.length ? sc.hashtags : ["#isauto", "#isautovarna", "#варна", "#автокъща"],
        },
        settings,
        leasing_info: leasing,
        ai_summary_bg: String(parsed.ai_summary_bg || `Завършен AI анализ с ${modelUsed}.`),
        model_used: modelUsed,
      };
    } catch (err) {
      if (onLog) onLog(`Gemini AI временно върна грешка (${err.message.slice(0, 90)}) — преминавам към вградения оптичен анализатор.`);
    }
  }

  // Zero-Key Smart Local Optical Mode (always works 100% out of the box!)
  const cuts = buildFallbackCuts(clips);
  const title = settings.car_title || (settings.mode === "is_auto" ? "IS AUTO ВАРНА • ПРЕМИУМ ПРЕДЛОЖЕНИЕ" : "НОВО ВИДЕО");
  const isAuto = settings.mode === "is_auto";
  let vo = "";
  if (isAuto) {
    vo = `Спрете да скролвате и вижте отблизо ${settings.car_title || "това свежо попълнение"} в Автокъща ИС АУТО Варна! `;
    if (leasing.has_price) {
      vo += `Цена ${leasing.price_badge_text}, или на гъвкав лизинг с 20 процента първоначална и около ${leasing.monthly_eur} евро на месец. `;
    } else {
      vo += `Предлага се с гъвкав лизинг, бързо одобрение и възможност за бартер. `;
    }
    vo += `Очакваме ви във Варна, Бизнес парк сграда Б6!`;
  } else {
    vo = `Вижте тези впечатляващи кадри${settings.car_title ? ` — ${settings.car_title}` : ""}! Запазете видеото и споделете мнението си в коментарите.`;
  }

  return {
    clips,
    global_filter: primaryBaseline,
    cuts,
    script: {
      detected_subject_bg: settings.car_title || "Анализирано видео (Оптичен режим — добави Gemini ключ за визуално разпознаване на марка/модел)",
      is_car_video: isAuto,
      hook_bg: vo.split("!")[0],
      voiceover_text: vo,
      on_screen_title: title.slice(0, 44),
      on_screen_subtitle: leasing.has_price ? leasing.price_badge_text : isAuto ? DEALER.name : "",
      social_caption_bg: isAuto
        ? `🚗 ${title}\n${leasing.has_price ? `💶 ${leasing.summary_bg}\n` : ""}📍 ${DEALER.address}\n📞 ${DEALER.phone}`
        : `🎬 ${title}`,
      hashtags: isAuto
        ? ["#isauto", "#isautovarna", "#варна", "#автокъща", "#лизинг", "#автомобили"]
        : ["#видео", "#българия", "#reels", "#tiktokbg"],
    },
    settings,
    leasing_info: leasing,
    ai_summary_bg: `Оптичният анализ е завършен. ${primaryBaseline.reason_bg}`,
    model_used: geminiApiKey ? "optical-fallback" : "optical-local (без ключ)",
  };
}

export async function refinePlanWithChatInBrowser(currentPlan, instruction, geminiApiKey) {
  if (!geminiApiKey || geminiApiKey.trim().length < 12) {
    throw new Error("За AI чат корекции въведи безплатния си Gemini API ключ горе вдясно (или редактирай директно табовете и плъзгачите).");
  }
  const snapshot = {
    clips: currentPlan.clips.map((c) => ({
      clip_index: c.clip_index,
      filename: c.filename,
      duration: c.duration,
      orientation: c.orientation,
      mean_luma: c.mean_luma,
    })),
    global_filter: currentPlan.global_filter,
    cuts: currentPlan.cuts.map(({ filter_override, ...rest }) => rest),
    script: currentPlan.script,
    settings: currentPlan.settings,
  };
  const prompt = `Ти си AI видео режисьор на IS AUTO Варна. Приложи точно инструкцията на потребителя върху текущия монтажен план.
ТЕКУЩ ПЛАН: ${JSON.stringify(snapshot)}
ИНСТРУКЦИЯ: "${instruction}"
Върни САМО валиден JSON:
{
  "assistant_reply_bg": "Кратък отговор на български какво промених",
  "global_filter": { ... },
  "cuts": [ ... ],
  "script": { ... },
  "settings_patch": {}
}`;

  const { parsed, modelUsed } = await callGeminiJson(geminiApiKey.trim(), [{ text: prompt }], 0.3);
  const newSettings = { ...currentPlan.settings, ...(parsed.settings_patch || {}) };
  const newFilter = sanitizeFilter(parsed.global_filter || currentPlan.global_filter, currentPlan.global_filter);
  const clipFilters = {};
  currentPlan.clips.forEach((c) => {
    clipFilters[c.clip_index] = newFilter;
  });
  const newCuts = sanitizeCuts(parsed.cuts || currentPlan.cuts, currentPlan.clips, clipFilters);
  const newLeasing = calculateIsAutoLeasing(newSettings.price_eur, newSettings.vat_mode);
  const sc = { ...currentPlan.script, ...(parsed.script || {}) };

  return {
    reply: String(parsed.assistant_reply_bg || "Обнових плана според твоите инструкции!"),
    plan: {
      ...currentPlan,
      global_filter: newFilter,
      cuts: newCuts,
      script: sc,
      settings: newSettings,
      leasing_info: newLeasing,
      ai_summary_bg: String(parsed.assistant_reply_bg || currentPlan.ai_summary_bg),
      model_used: modelUsed,
    },
  };
}

// =========================================================================
// BULGARIAN NEURAL TTS (Free Edge-TTS Borislav/Kalina + Gemini Studio TTS)
// =========================================================================
function prepareSpokenBg(text) {
  return String(text || "")
    .replace(/\bIS\s*AUTO\b/gi, "ИС АУТО")
    .replace(/€/g, " евро")
    .replace(/\bк\.с\./gi, "конски сили")
    .replace(/\bкм\b/gi, "километра")
    .replace(/\bмес\./gi, "месеца")
    .replace(/\b[BБ]6\b/g, "Б 6")
    .replace(/\s+/g, " ")
    .trim();
}

export function buildWordTimings(text, totalDurationSec) {
  const words = String(text || "")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (!words.length) return [];
  const weights = words.map((w) => {
    const clean = w.replace(/[^\p{L}\p{N}]/gu, "");
    let wt = Math.max(2.0, clean.length);
    if (/[.!?—]$/.test(w)) wt += 3.8;
    else if (/,$/.test(w)) wt += 1.6;
    return wt;
  });
  const sumW = weights.reduce((a, b) => a + b, 0);
  const usable = Math.max(0.5, totalDurationSec - 0.14);
  let cur = 0.07;
  return words.map((w, i) => {
    const dur = usable * (weights[i] / sumW);
    const item = { text: w, start_sec: cur, end_sec: cur + dur };
    cur += dur;
    return item;
  });
}

async function fetchFreeEdgeTts(text, female) {
  const voiceId = female ? "bg-BG-KalinaNeural - bg-BG (Female)" : "bg-BG-BorislavNeural - bg-BG (Male)";
  const base = "https://innoai-edge-tts-text-to-speech.hf.space";
  const spoken = prepareSpokenBg(text);

  const ctrl = new AbortController();
  const tid = setTimeout(() => ctrl.abort(), 25000);
  try {
    const r1 = await fetch(`${base}/gradio_api/call/tts_interface`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: ctrl.signal,
      body: JSON.stringify({ data: [spoken, voiceId, 5, 0] }),
    });
    if (!r1.ok) throw new Error(`Edge TTS HTTP ${r1.status}`);
    const { event_id } = await r1.json();
    if (!event_id) throw new Error("Edge TTS не върна event_id");

    const r2 = await fetch(`${base}/gradio_api/call/tts_interface/${encodeURIComponent(event_id)}`, {
      signal: ctrl.signal,
    });
    const sse = await r2.text();
    const match = sse.match(/data:\s*(\[[\s\S]*?\])\s*(?:\n|$)/);
    if (!match) throw new Error("Edge TTS SSE не върна аудио URL");
    const arr = JSON.parse(match[1]);
    const fileUrl = arr?.[0]?.url;
    if (!fileUrl) throw new Error("Липсва аудио файл от Edge TTS");

    const r3 = await fetch(fileUrl, { signal: ctrl.signal });
    if (!r3.ok) throw new Error(`Аудио сваляне HTTP ${r3.status}`);
    const arrayBuffer = await r3.arrayBuffer();
    return {
      arrayBuffer,
      label: female ? "Калина Neural (Edge-TTS)" : "Борислав Neural (Edge-TTS)",
    };
  } finally {
    clearTimeout(tid);
  }
}

function pcm24kToWavBuffer(pcmBytes) {
  const numSamples = pcmBytes.byteLength / 2;
  const wav = new ArrayBuffer(44 + pcmBytes.byteLength);
  const view = new DataView(wav);
  const writeStr = (off, s) => {
    for (let i = 0; i < s.length; i++) view.setUint8(off + i, s.charCodeAt(i));
  };
  writeStr(0, "RIFF");
  view.setUint32(4, 36 + pcmBytes.byteLength, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, 24000, true);
  view.setUint32(28, 24000 * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, "data");
  view.setUint32(40, pcmBytes.byteLength, true);
  new Uint8Array(wav, 44).set(pcmBytes);
  return wav;
}

async function fetchGeminiTts(text, female, apiKey) {
  if (!apiKey || apiKey.trim().length < 12) throw new Error("Липсва Gemini ключ за Gemini TTS");
  const voiceName = female ? "Aoede" : "Charon";
  const spoken = prepareSpokenBg(text);

  for (const model of GEMINI_TTS_MODELS) {
    try {
      const res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey.trim())}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            contents: [{ parts: [{ text: `Прочети на чист, естествен, уверен български език:\n${spoken}` }] }],
            generationConfig: {
              responseModalities: ["AUDIO"],
              speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName } } },
            },
          }),
        }
      );
      if (!res.ok) continue;
      const data = await res.json();
      const b64 = data?.candidates?.[0]?.content?.parts?.find((p) => p.inlineData?.data)?.inlineData?.data;
      if (!b64) continue;
      const bin = atob(b64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      const isRiff = bytes[0] === 82 && bytes[1] === 73 && bytes[2] === 70 && bytes[3] === 70;
      return {
        arrayBuffer: isRiff ? bytes.buffer : pcm24kToWavBuffer(bytes),
        label: `Gemini Студио (${voiceName})`,
      };
    } catch {
      continue;
    }
  }
  throw new Error("Gemini TTS не успя.");
}

export async function synthesizeVoiceInBrowser(text, voiceChoice, geminiApiKey) {
  if (!text || !text.trim() || voiceChoice === "none") {
    return { audioBuffer: null, durationSec: 0, timings: [], label: "Без диктор (оригинален звук)" };
  }

  let raw = null;
  const wantFemale = voiceChoice === "kalina" || voiceChoice === "gemini_female";

  if (voiceChoice === "gemini_male" || voiceChoice === "gemini_female") {
    try {
      raw = await fetchGeminiTts(text, wantFemale, geminiApiKey);
    } catch {
      raw = await fetchFreeEdgeTts(text, wantFemale);
    }
  } else {
    try {
      raw = await fetchFreeEdgeTts(text, wantFemale);
    } catch (e) {
      if (geminiApiKey) {
        raw = await fetchGeminiTts(text, wantFemale, geminiApiKey);
      } else {
        throw e;
      }
    }
  }

  const audioCtx = new (window.AudioContext || window.webkitAudioContext)({ sampleRate: 48000 });
  try {
    const audioBuffer = await audioCtx.decodeAudioData(raw.arrayBuffer.slice(0));
    const timings = buildWordTimings(text, audioBuffer.duration);
    return {
      audioBuffer,
      durationSec: audioBuffer.duration,
      timings,
      label: raw.label,
    };
  } finally {
    audioCtx.close().catch(() => {});
  }
}
