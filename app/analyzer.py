"""Deep technical and optical video analyzer (FFprobe + FFmpeg + OpenCV/NumPy).

Inspects raw uploaded videos for exposure, contrast, color saturation, white balance,
sharpness, camera shake, HDR transfer, orientation, framing, and per-timestamp quality.
Decides objectively whether brightness/color/stabilization filters are actually needed,
and builds timestamp-labeled contact sheets for Gemini multimodal visual inspection.
"""

from __future__ import annotations

import json
import math
import re
import subprocess
from pathlib import Path
from typing import List, Optional, Tuple

import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageFont

from app.config import FONT_BOLD, clamp_filter_value
from app.models import ClipMetrics, FilterPlan, FrameTelemetry


def _run_cmd(cmd: List[str], timeout: int = 90) -> subprocess.CompletedProcess:
    return subprocess.run(
        cmd,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        timeout=timeout,
    )


def _parse_fps(rate_str: str) -> float:
    if not rate_str or rate_str in ("0/0", "N/A"):
        return 30.0
    if "/" in rate_str:
        num, den = rate_str.split("/", 1)
        try:
            n_val, d_val = float(num), float(den)
            if d_val > 0 and n_val > 0:
                fps = n_val / d_val
                return round(min(max(fps, 5.0), 120.0), 3)
        except ValueError:
            return 30.0
    try:
        return round(min(max(float(rate_str), 5.0), 120.0), 3)
    except ValueError:
        return 30.0


def _detect_rotation(vstream: dict) -> int:
    # Check side_data_list displaymatrix first (modern MP4/MOV from iOS/Android)
    for sd in vstream.get("side_data_list", []) or []:
        if "rotation" in sd:
            try:
                return int(round(float(sd["rotation"]))) % 360
            except (ValueError, TypeError):
                pass
    tags = vstream.get("tags", {}) or {}
    if "rotate" in tags:
        try:
            return int(round(float(tags["rotate"]))) % 360
        except (ValueError, TypeError):
            pass
    return 0


def probe_video(file_path: Path) -> dict:
    """Inspect video metadata cleanly via ffprobe."""
    cmd = [
        "ffprobe",
        "-v", "quiet",
        "-print_format", "json",
        "-show_format",
        "-show_streams",
        str(file_path),
    ]
    res = _run_cmd(cmd, timeout=30)
    if res.returncode != 0 or not res.stdout.strip():
        raise RuntimeError(f"FFprobe не успя да прочете видео файла {file_path.name}: {res.stderr[:300]}")

    data = json.loads(res.stdout)
    streams = data.get("streams", [])
    fmt = data.get("format", {})

    vstream = next((s for s in streams if s.get("codec_type") == "video"), None)
    if not vstream:
        raise RuntimeError(f"Файлът {file_path.name} не съдържа видео поток.")

    astream = next((s for s in streams if s.get("codec_type") == "audio"), None)

    width = int(vstream.get("width") or 1080)
    height = int(vstream.get("height") or 1920)
    rotation = _detect_rotation(vstream)
    if rotation in (90, 270):
        display_width, display_height = height, width
    else:
        display_width, display_height = width, height

    fps = _parse_fps(vstream.get("avg_frame_rate") or vstream.get("r_frame_rate") or "30/1")

    duration = 0.0
    for cand in (fmt.get("duration"), vstream.get("duration")):
        try:
            if cand and float(cand) > 0:
                duration = float(cand)
                break
        except (ValueError, TypeError):
            pass
    if duration <= 0:
        nb_frames = vstream.get("nb_frames")
        if nb_frames:
            try:
                duration = float(nb_frames) / max(fps, 1.0)
            except (ValueError, TypeError):
                duration = 5.0
        else:
            duration = 5.0

    pix_fmt = str(vstream.get("pix_fmt") or "")
    color_transfer = str(vstream.get("color_transfer") or "").lower()
    is_hdr = (
        color_transfer in ("arib-std-b67", "smpte2084")
        or "10le" in pix_fmt
        or "10be" in pix_fmt
        or "12le" in pix_fmt
    )

    mean_audio_db: Optional[float] = None
    if astream is not None:
        vcmd = [
            "ffmpeg",
            "-hide_banner",
            "-t", str(min(duration, 20.0)),
            "-i", str(file_path),
            "-af", "volumedetect",
            "-vn",
            "-f", "null",
            "-",
        ]
        vres = _run_cmd(vcmd, timeout=25)
        m = re.search(r"mean_volume:\s*(-?\d+(?:\.\d+)?)\s*dB", vres.stderr)
        if m:
            try:
                mean_audio_db = float(m.group(1))
            except ValueError:
                pass

    ratio = display_width / max(display_height, 1)
    if ratio < 0.85:
        orientation = "vertical"
    elif ratio > 1.15:
        orientation = "horizontal"
    else:
        orientation = "square"

    return {
        "width": width,
        "height": height,
        "display_width": display_width,
        "display_height": display_height,
        "rotation": rotation,
        "fps": fps,
        "duration": round(duration, 3),
        "has_audio": astream is not None,
        "mean_audio_db": mean_audio_db,
        "codec": str(vstream.get("codec_name") or ""),
        "pix_fmt": pix_fmt,
        "is_hdr": is_hdr,
        "orientation": orientation,
    }


def extract_sampled_frames(
    file_path: Path,
    duration: float,
    frames_dir: Path,
    max_frames: int = 16,
) -> List[Tuple[float, Path]]:
    """Extract evenly spaced auto-rotated JPEG frames for fast optical + Vision analysis."""
    frames_dir.mkdir(parents=True, exist_ok=True)
    safe_dur = max(duration, 0.5)

    # Pick smart frame count based on clip length (minimum 4 frames, up to max_frames)
    if safe_dur <= 4.0:
        n_frames = max(4, min(8, int(math.ceil(safe_dur * 2))))
    elif safe_dur <= 12.0:
        n_frames = min(max_frames, max(8, int(round(safe_dur * 1.2))))
    else:
        n_frames = max_frames

    # Sample slightly inside boundaries [0.05*dur .. 0.96*dur]
    start_t = min(0.15, safe_dur * 0.04)
    end_t = max(start_t + 0.1, safe_dur - min(0.25, safe_dur * 0.04))
    timestamps = np.linspace(start_t, end_t, n_frames).tolist()

    extracted: List[Tuple[float, Path]] = []
    scale_vf = "scale='if(gte(iw,ih),512,-2)':'if(gte(iw,ih),-2,512)',format=yuvj420p"

    for idx, t in enumerate(timestamps):
        out_jpg = frames_dir / f"frame_{idx:02d}.jpg"
        cmd = [
            "ffmpeg",
            "-y",
            "-hide_banner",
            "-loglevel", "error",
            "-ss", f"{t:.3f}",
            "-i", str(file_path),
            "-frames:v", "1",
            "-vf", scale_vf,
            "-q:v", "4",
            str(out_jpg),
        ]
        res = _run_cmd(cmd, timeout=20)
        if res.returncode == 0 and out_jpg.exists() and out_jpg.stat().st_size > 200:
            extracted.append((round(float(t), 2), out_jpg))

    # Fallback: single-pass fps extraction if fast seek returned too few frames (e.g., broken keyframe index)
    if len(extracted) < 2:
        extracted.clear()
        sample_fps = max(0.2, min(2.0, n_frames / safe_dur))
        pattern = frames_dir / "fallback_%02d.jpg"
        cmd = [
            "ffmpeg",
            "-y",
            "-hide_banner",
            "-loglevel", "error",
            "-i", str(file_path),
            "-vf", f"fps={sample_fps:.4f},{scale_vf}",
            "-frames:v", str(n_frames),
            "-q:v", "4",
            str(pattern),
        ]
        _run_cmd(cmd, timeout=45)
        files = sorted(frames_dir.glob("fallback_*.jpg"))
        for idx, p in enumerate(files):
            t_est = round((idx + 0.5) / sample_fps, 2)
            extracted.append((min(t_est, round(safe_dur, 2)), p))

    return extracted


def _compute_subject_framing(gray: np.ndarray) -> Tuple[float, float]:
    """Estimate horizontal center and span ratio of the primary visual subject (e.g. a car)."""
    h, w = gray.shape[:2]
    # Focus on vertical middle 68% (excludes sky/ceiling & ground asphalt)
    y0, y1 = int(h * 0.16), int(h * 0.86)
    roi = gray[y0:y1, :]
    gx = cv2.Sobel(roi, cv2.CV_32F, 1, 0, ksize=3)
    gy = cv2.Sobel(roi, cv2.CV_32F, 0, 1, ksize=3)
    mag = np.sqrt(gx * gx + gy * gy)

    col_energy = mag.mean(axis=0)
    total = float(col_energy.sum())
    if total <= 1e-5:
        return 0.5, 0.5

    xs = np.linspace(0.0, 1.0, w)
    center_x = float(np.sum(xs * col_energy) / total)

    # Measure width enclosing middle 75% of gradient energy
    cdf = np.cumsum(col_energy) / total
    left_idx = int(np.searchsorted(cdf, 0.125))
    right_idx = int(np.searchsorted(cdf, 0.875))
    width_ratio = float(max(0.1, (right_idx - left_idx) / max(w, 1)))
    return round(min(max(center_x, 0.15), 0.85), 3), round(min(max(width_ratio, 0.1), 1.0), 3)


def evaluate_baseline_filter(
    mean_luma: float,
    p5_luma: float,
    p50_luma: float,
    p95_luma: float,
    shadow_clip_pct: float,
    highlight_clip_pct: float,
    std_luma: float,
    dynamic_range: float,
    mean_saturation: float,
    warmth_bias: float,
    sharpness_score: float,
    shake_score: float,
    is_hdr: bool,
) -> FilterPlan:
    """Objective optical engine that decides WHETHER filters are needed and computes safe parameters."""
    brightness = 0.0
    contrast = 1.0
    saturation = 1.0
    gamma = 1.0
    color_temp_k = 6500
    denoise = False
    sharpen = 0.0
    stabilize = False
    reasons: List[str] = []
    tags: List[str] = []

    # 1. Exposure / Brightness / Gamma evaluation
    if mean_luma < 102 or p50_luma < 92:
        deficit = max(108.0 - mean_luma, 100.0 - p50_luma)
        # Scale smoothly based on darkness severity
        brightness = clamp_filter_value("brightness", min(0.14, 0.025 + deficit * 0.0018))
        gamma = clamp_filter_value("gamma", min(1.28, 1.05 + deficit * 0.0038))
        if mean_luma < 78 or shadow_clip_pct > 18.0:
            denoise = True
            reasons.append(
                f"кадрите са осезаемо тъмни/недоекспонирани (средна яркост {mean_luma:.0f}/255, "
                f"сенки {shadow_clip_pct:.0f}%) — повдигам яркостта, гамата и прилагам шумопотискане"
            )
            tags.append(f"Яркост +{int(round(brightness * 100))}%")
            tags.append(f"Гама {gamma:.2f}")
            tags.append("Шумопотискане")
        else:
            reasons.append(
                f"видеото е леко тъмно (средна яркост {mean_luma:.0f}/255) — добавям премерено осветляване"
            )
            tags.append(f"Яркост +{int(round(brightness * 100))}%")
            tags.append(f"Гама {gamma:.2f}")
    elif mean_luma > 168 or (highlight_clip_pct > 14.0 and mean_luma > 152):
        excess = max(mean_luma - 156.0, 10.0)
        brightness = clamp_filter_value("brightness", -min(0.11, 0.025 + excess * 0.0015))
        gamma = clamp_filter_value("gamma", max(0.84, 0.96 - excess * 0.0022))
        reasons.append(
            f"кадрите са преекспонирани/твърде ярки (средна яркост {mean_luma:.0f}/255, "
            f"прегорели светли зони {highlight_clip_pct:.0f}%) — омекотявам експозицията"
        )
        tags.append(f"Яркост {int(round(brightness * 100))}%")
        tags.append(f"Гама {gamma:.2f}")

    # 2. Contrast & Haze evaluation
    if std_luma < 40.0 or dynamic_range < 120.0:
        flatness = max(44.0 - std_luma, (130.0 - dynamic_range) * 0.25)
        contrast = clamp_filter_value("contrast", min(1.22, 1.07 + flatness * 0.006))
        reasons.append(
            f"нисък контраст/леко мъглива картина (динамичен обхват {dynamic_range:.0f}) — подсилвам контраста"
        )
        tags.append(f"Контраст +{int(round((contrast - 1.0) * 100))}%")
    elif brightness > 0.04 and std_luma < 56.0:
        # Lifting brightness reduces perceived black depth; restore crisp contrast
        contrast = clamp_filter_value("contrast", 1.08)
        tags.append("Контраст +8%")
    elif std_luma > 82.0:
        contrast = clamp_filter_value("contrast", 0.93)
        reasons.append("твърде остър контраст — омекотявам леко сенките и светлините")
        tags.append("Контраст -7%")

    # 3. Color Saturation evaluation
    if mean_saturation < 50.0:
        sat_boost = min(1.22, 1.07 + (52.0 - mean_saturation) * 0.004)
        saturation = clamp_filter_value("saturation", sat_boost)
        reasons.append(
            f"цветовете са приглушени (наситеност {mean_saturation:.0f}/255) — освежавам цветовете"
        )
        tags.append(f"Наситеност +{int(round((saturation - 1.0) * 100))}%")
    elif mean_saturation > 158.0:
        saturation = clamp_filter_value("saturation", 0.90)
        reasons.append("цветовете са леко пренаситени — нормализирам за по-натурален вид")
        tags.append("Наситеност -10%")

    # 4. White Balance / Color Temperature evaluation
    # Empirically verified on FFmpeg 6.1: >6500K cools yellow cast, <6500K warms blue cast
    if warmth_bias > 14.0:
        shift = min(1400, int((warmth_bias - 10.0) * 85))
        color_temp_k = clamp_filter_value("color_temp_k", 6500 + shift)
        reasons.append("силно жълт/топъл оттенък (изкуствено осветление) — неутрализирам баланса на бялото")
        tags.append(f"Баланс бяло {color_temp_k}K")
    elif warmth_bias < -13.0:
        shift = min(1200, int((abs(warmth_bias) - 9.0) * 80))
        color_temp_k = clamp_filter_value("color_temp_k", 6500 - shift)
        reasons.append("твърде студен/синкав оттенък — затоплям леко цветовете")
        tags.append(f"Баланс бяло {color_temp_k}K")

    # 5. Sharpness evaluation
    if 8.0 < sharpness_score < 52.0:
        sharpen = clamp_filter_value("sharpen", 0.42)
        reasons.append(f"картината е леко мека (острота {sharpness_score:.0f}) — добавям фино изостряне")
        tags.append("Изостряне")

    # 6. Stabilization evaluation
    if shake_score > 25.0:
        stabilize = True
        reasons.append(f"засечено е трептене на камерата (индекс {shake_score:.0f}) — включвам стабилизация")
        tags.append("Стабилизация")

    # 7. HDR tonemapping notice
    if is_hdr:
        reasons.append("засечено е 10-bit HDR видео — конвертирам цветовете към стандарт BT.709 за TikTok/Reels")
        tags.append("HDR → SDR BT.709")

    needs_filter = bool(
        abs(brightness) >= 0.02
        or abs(contrast - 1.0) >= 0.04
        or abs(saturation - 1.0) >= 0.05
        or abs(gamma - 1.0) >= 0.04
        or abs(color_temp_k - 6500) >= 350
        or denoise
        or sharpen >= 0.2
        or stabilize
        or is_hdr
    )

    if not needs_filter:
        severity = "none"
        reason_bg = (
            f"Осветлението, контрастът и цветовете са отлично балансирани "
            f"(яркост {mean_luma:.0f}/255, контраст {std_luma:.0f}, наситеност {mean_saturation:.0f}) — "
            f"НЕ е необходимо да се слага филтър за яркост или цветове; запазвам натуралната картина."
        )
        tags = ["Без нужда от филтър — натурална картина"]
    else:
        score = (
            abs(brightness) * 8.0
            + abs(contrast - 1.0) * 3.0
            + abs(gamma - 1.0) * 3.0
            + (0.5 if stabilize else 0.0)
            + (0.4 if denoise else 0.0)
        )
        if score >= 1.6:
            severity = "strong"
        elif score >= 0.85:
            severity = "moderate"
        else:
            severity = "subtle"
        joined = "; ".join(reasons)
        reason_bg = joined[0].upper() + joined[1:] + "."

    return FilterPlan(
        needs_filter=needs_filter,
        severity=severity,
        reason_bg=reason_bg,
        applied_tags=tags,
        brightness=brightness,
        contrast=contrast,
        saturation=saturation,
        gamma=gamma,
        color_temp_k=color_temp_k,
        denoise=denoise,
        sharpen=sharpen,
        stabilize=stabilize,
        hdr_tonemap=is_hdr,
    )


def build_contact_sheet(
    clip_index: int,
    frames: List[Tuple[float, Path]],
    out_path: Path,
) -> Optional[Path]:
    """Create a crisp 4-column timestamp-labeled contact sheet for Gemini multimodal inspection."""
    if not frames:
        return None

    selected = frames[:16]
    cols = min(4, len(selected))
    rows = int(math.ceil(len(selected) / cols))
    tile_w = 340
    # Infer tile height from first frame aspect ratio
    with Image.open(selected[0][1]) as first_img:
        fw, fh = first_img.size
    tile_h = max(180, min(420, int(round(tile_w * (fh / max(fw, 1))))))

    pad = 8
    sheet_w = cols * tile_w + (cols + 1) * pad
    sheet_h = rows * tile_h + (rows + 1) * pad
    canvas = Image.new("RGB", (sheet_w, sheet_h), (16, 18, 22))
    draw = ImageDraw.Draw(canvas)

    try:
        font = ImageFont.truetype(str(FONT_BOLD), 20)
    except Exception:
        font = ImageFont.load_default()

    for idx, (t_sec, fpath) in enumerate(selected):
        r = idx // cols
        c = idx % cols
        x0 = pad + c * (tile_w + pad)
        y0 = pad + r * (tile_h + pad)
        try:
            with Image.open(fpath) as im:
                im_rgb = im.convert("RGB")
                im_rgb.thumbnail((tile_w, tile_h), Image.Resampling.LANCZOS)
                # Center inside tile
                ox = x0 + (tile_w - im_rgb.width) // 2
                oy = y0 + (tile_h - im_rgb.height) // 2
                canvas.paste(im_rgb, (ox, oy))
        except Exception:
            continue

        # Draw crisp timestamp pill in top-left of each tile
        label = f"К{clip_index + 1} • {t_sec:05.2f}s"
        bbox = draw.textbbox((0, 0), label, font=font)
        tw = bbox[2] - bbox[0]
        th = bbox[3] - bbox[1]
        pill_x1 = x0 + tw + 18
        pill_y1 = y0 + th + 12
        draw.rounded_rectangle([x0 + 4, y0 + 4, pill_x1, pill_y1], radius=6, fill=(18, 18, 22))
        draw.rectangle([x0 + 4, y0 + 4, x0 + 9, pill_y1], fill=(220, 38, 38))
        draw.text((x0 + 13, y0 + 7), label, fill=(255, 255, 255), font=font)

    out_path.parent.mkdir(parents=True, exist_ok=True)
    canvas.save(out_path, format="JPEG", quality=86, optimize=True)
    return out_path


def analyze_video_clip(
    file_path: Path,
    clip_index: int,
    clip_id: str,
    work_dir: Path,
) -> ClipMetrics:
    """Run full technical + optical analysis on a single video file."""
    meta = probe_video(file_path)
    frames_dir = work_dir / f"clip_{clip_index:02d}_frames"
    sampled = extract_sampled_frames(file_path, meta["duration"], frames_dir, max_frames=16)

    if not sampled:
        raise RuntimeError(f"Не успях да извлека кадри от {file_path.name}.")

    frame_telemetries: List[FrameTelemetry] = []
    lumas, p5s, p50s, p95s = [], [], [], []
    shadow_clips, highlight_clips, stds, drs = [], [], [], []
    sats, warmths, sharps, motions = [], [], [], []
    centers_x, width_ratios = [], []

    prev_gray: Optional[np.ndarray] = None
    best_hero_score = -1.0
    hero_path: Optional[Path] = sampled[0][1]

    for t_sec, fpath in sampled:
        bgr = cv2.imread(str(fpath))
        if bgr is None:
            continue

        lab = cv2.cvtColor(bgr, cv2.COLOR_BGR2LAB)
        hsv = cv2.cvtColor(bgr, cv2.COLOR_BGR2HSV)
        gray = cv2.cvtColor(bgr, cv2.COLOR_BGR2GRAY)

        l_chan = lab[:, :, 0].astype(np.float32)
        b_chan = lab[:, :, 2].astype(np.float32)
        s_chan = hsv[:, :, 1].astype(np.float32)

        f_luma = float(l_chan.mean())
        f_p5 = float(np.percentile(l_chan, 5))
        f_p50 = float(np.percentile(l_chan, 50))
        f_p95 = float(np.percentile(l_chan, 95))
        f_shadow = float((l_chan < 16).mean() * 100.0)
        f_high = float((l_chan > 244).mean() * 100.0)
        f_std = float(l_chan.std())
        f_dr = f_p95 - f_p5
        f_sat = float(s_chan.mean())

        # Combine LAB b-channel cast and RGB R-B warmth signal
        b_mean, g_mean, r_mean = [float(c) for c in bgr.mean(axis=(0, 1))]
        f_warmth = float((b_chan.mean() - 128.0) * 1.15 + (r_mean - b_mean) * 0.25)

        f_sharp = float(cv2.Laplacian(gray, cv2.CV_64F).var())
        f_sharp_norm = min(500.0, f_sharp * 0.45)

        f_motion = 0.0
        if prev_gray is not None:
            g1 = cv2.resize(prev_gray, (160, 160))
            g2 = cv2.resize(gray, (160, 160))
            f_motion = float(np.abs(g2.astype(np.float32) - g1.astype(np.float32)).mean())
        prev_gray = gray

        cx, wr = _compute_subject_framing(gray)
        centers_x.append(cx)
        width_ratios.append(wr)

        lumas.append(f_luma)
        p5s.append(f_p5)
        p50s.append(f_p50)
        p95s.append(f_p95)
        shadow_clips.append(f_shadow)
        highlight_clips.append(f_high)
        stds.append(f_std)
        drs.append(f_dr)
        sats.append(f_sat)
        warmths.append(f_warmth)
        sharps.append(f_sharp_norm)
        if len(frame_telemetries) > 0:
            motions.append(f_motion)

        is_usable = (f_luma > 18.0) and (f_sharp_norm > 12.0) and (f_motion < 48.0)
        frame_telemetries.append(
            FrameTelemetry(
                t=t_sec,
                luma=round(f_luma, 1),
                contrast=round(f_std, 1),
                saturation=round(f_sat, 1),
                sharpness=round(f_sharp_norm, 1),
                motion=round(f_motion, 1),
                is_usable=is_usable,
                frame_file=fpath.name,
            )
        )

        # Pick hero frame: crisp, well-exposed, low-motion, not at very start/end
        pos_bonus = 1.15 if (0.15 * meta["duration"] <= t_sec <= 0.85 * meta["duration"]) else 0.9
        exposure_penalty = abs(f_luma - 128.0) * 0.6
        hero_score = (min(f_sharp_norm, 220.0) - exposure_penalty - f_motion * 1.2) * pos_bonus
        if hero_score > best_hero_score:
            best_hero_score = hero_score
            hero_path = fpath

    mean_luma = float(np.mean(lumas))
    p5_luma = float(np.mean(p5s))
    p50_luma = float(np.mean(p50s))
    p95_luma = float(np.mean(p95s))
    shadow_clip_pct = float(np.mean(shadow_clips))
    highlight_clip_pct = float(np.mean(highlight_clips))
    std_luma = float(np.mean(stds))
    dynamic_range = float(np.mean(drs))
    mean_saturation = float(np.mean(sats))
    warmth_bias = float(np.mean(warmths))
    sharpness_score = float(np.median(sharps))
    # Shake score: look at 75th percentile of inter-frame motion (ignoring occasional scene jumps)
    shake_score = float(np.percentile(motions, 75)) if motions else 0.0
    subject_center_x = float(np.median(centers_x)) if centers_x else 0.5
    subject_width_ratio = float(np.median(width_ratios)) if width_ratios else 0.5

    baseline_filter = evaluate_baseline_filter(
        mean_luma=mean_luma,
        p5_luma=p5_luma,
        p50_luma=p50_luma,
        p95_luma=p95_luma,
        shadow_clip_pct=shadow_clip_pct,
        highlight_clip_pct=highlight_clip_pct,
        std_luma=std_luma,
        dynamic_range=dynamic_range,
        mean_saturation=mean_saturation,
        warmth_bias=warmth_bias,
        sharpness_score=sharpness_score,
        shake_score=shake_score,
        is_hdr=meta["is_hdr"],
    )

    # Decide smart default 9:16 framing for horizontal vs vertical clips
    if meta["orientation"] == "horizontal" and subject_width_ratio > 0.60:
        recommended_framing = "blur_bg"
    else:
        recommended_framing = "smart_crop"

    contact_sheet_path = build_contact_sheet(
        clip_index=clip_index,
        frames=sampled,
        out_path=work_dir / f"clip_{clip_index:02d}_contact_sheet.jpg",
    )

    hero_out = work_dir / f"clip_{clip_index:02d}_hero.jpg"
    if hero_path and hero_path.exists():
        hero_out.write_bytes(hero_path.read_bytes())

    return ClipMetrics(
        clip_id=clip_id,
        clip_index=clip_index,
        filename=file_path.name,
        file_path=str(file_path),
        width=meta["width"],
        height=meta["height"],
        display_width=meta["display_width"],
        display_height=meta["display_height"],
        rotation=meta["rotation"],
        fps=meta["fps"],
        duration=meta["duration"],
        has_audio=meta["has_audio"],
        mean_audio_db=meta["mean_audio_db"],
        codec=meta["codec"],
        pix_fmt=meta["pix_fmt"],
        is_hdr=meta["is_hdr"],
        orientation=meta["orientation"],
        mean_luma=round(mean_luma, 1),
        p5_luma=round(p5_luma, 1),
        p50_luma=round(p50_luma, 1),
        p95_luma=round(p95_luma, 1),
        shadow_clip_pct=round(shadow_clip_pct, 1),
        highlight_clip_pct=round(highlight_clip_pct, 1),
        std_luma=round(std_luma, 1),
        dynamic_range=round(dynamic_range, 1),
        mean_saturation=round(mean_saturation, 1),
        warmth_bias=round(warmth_bias, 1),
        sharpness_score=round(sharpness_score, 1),
        shake_score=round(shake_score, 1),
        subject_center_x=round(subject_center_x, 3),
        subject_width_ratio=round(subject_width_ratio, 3),
        recommended_framing=recommended_framing,
        baseline_filter=baseline_filter,
        frames=frame_telemetries,
        contact_sheet_path=str(contact_sheet_path) if contact_sheet_path else None,
        hero_frame_path=str(hero_out) if hero_out.exists() else None,
    )
