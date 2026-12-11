"""Bulletproof FFmpeg 9:16 video rendering, color grading, stabilization, and compositing engine."""

from __future__ import annotations

import math
import shutil
import subprocess
from pathlib import Path
from typing import Callable, List, Optional, Tuple

from PIL import Image, ImageDraw, ImageFont

from app.config import (
    DEALER_ADDRESS,
    DEALER_NAME,
    DEALER_PHONE,
    DEALER_WEBSITE,
    FONT_BOLD,
    FONT_SEMIBOLD,
    FONTS_DIR,
    TARGET_FPS,
    TARGET_HEIGHT,
    TARGET_WIDTH,
)
from app.models import ClipMetrics, CutSegment, EditPlan, FilterPlan
from app.tts_engine import WordTiming, generate_ass_subtitles, synthesize_voiceover

ProgressCb = Optional[Callable[[str, int, str], None]]


def _run_ffmpeg(cmd: List[str], timeout: int = 300) -> subprocess.CompletedProcess:
    res = subprocess.run(
        cmd,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        timeout=timeout,
    )
    if res.returncode != 0:
        tail = "\n".join(res.stderr.splitlines()[-18:])
        raise RuntimeError(f"FFmpeg грешка (код {res.returncode}):\n{tail}")
    return res


def probe_duration(path: Path) -> float:
    res = subprocess.run(
        [
            "ffprobe",
            "-v", "quiet",
            "-show_entries", "format=duration",
            "-of", "default=noprint_wrappers=1:nokey=1",
            str(path),
        ],
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        timeout=20,
    )
    try:
        return max(0.1, float(res.stdout.strip()))
    except ValueError:
        return 1.0


def build_color_vf(flt: FilterPlan) -> List[str]:
    """Build exact FFmpeg color/exposure/sharpness filter chain from FilterPlan."""
    if not flt or not flt.needs_filter:
        return []

    filters: List[str] = []

    # Gentle 3D spatial-temporal denoise for dark/noisy footage before lifting shadows
    if flt.denoise:
        filters.append("hqdn3d=1.6:1.2:3.5:2.8")

    # Exposure, contrast, saturation, gamma via eq
    eq_parts: List[str] = []
    if abs(flt.brightness) >= 0.01:
        eq_parts.append(f"brightness={flt.brightness:.3f}")
    if abs(flt.contrast - 1.0) >= 0.02:
        eq_parts.append(f"contrast={flt.contrast:.3f}")
    if abs(flt.saturation - 1.0) >= 0.02:
        eq_parts.append(f"saturation={flt.saturation:.3f}")
    if abs(flt.gamma - 1.0) >= 0.02:
        eq_parts.append(f"gamma={flt.gamma:.3f}")
    if eq_parts:
        filters.append("eq=" + ":".join(eq_parts))

    # White balance / color temperature shift (6500K neutral; >6500 cools yellow, <6500 warms blue)
    if abs(flt.color_temp_k - 6500) >= 250:
        filters.append(f"colortemperature=temperature={int(flt.color_temp_k)}")

    # Subtle unsharp mask for slightly soft footage
    if flt.sharpen >= 0.15:
        amount = min(0.8, max(0.15, flt.sharpen))
        filters.append(f"unsharp=5:5:{amount:.2f}:5:5:0.0")

    return filters


def render_before_after_preview(
    hero_frame_path: Path,
    flt: FilterPlan,
    out_path: Path,
) -> Path:
    """Apply the exact FFmpeg color filterchain to the hero frame and generate a crisp BEFORE/AFTER image."""
    out_path.parent.mkdir(parents=True, exist_ok=True)
    after_tmp = out_path.parent / "_preview_after_tmp.jpg"
    vf_list = build_color_vf(flt)

    if vf_list:
        vf_str = ",".join(vf_list) + ",format=yuvj420p"
        cmd = [
            "ffmpeg",
            "-y",
            "-hide_banner",
            "-loglevel", "error",
            "-i", str(hero_frame_path),
            "-vf", vf_str,
            "-frames:v", "1",
            "-q:v", "3",
            str(after_tmp),
        ]
        _run_ffmpeg(cmd, timeout=20)
    else:
        shutil.copy2(hero_frame_path, after_tmp)

    with Image.open(hero_frame_path) as im_b, Image.open(after_tmp) as im_a:
        b_rgb = im_b.convert("RGB")
        a_rgb = im_a.convert("RGB")
        # Standardize height to 420px for clean side-by-side layout
        target_h = 420
        target_w = max(240, min(520, int(round(b_rgb.width * (target_h / max(b_rgb.height, 1))))))
        b_rgb = b_rgb.resize((target_w, target_h), Image.Resampling.LANCZOS)
        a_rgb = a_rgb.resize((target_w, target_h), Image.Resampling.LANCZOS)

        gap = 8
        canvas = Image.new("RGB", (target_w * 2 + gap, target_h), (14, 16, 20))
        canvas.paste(b_rgb, (0, 0))
        canvas.paste(a_rgb, (target_w + gap, 0))

        draw = ImageDraw.Draw(canvas)
        try:
            font = ImageFont.truetype(str(FONT_BOLD), 19)
        except Exception:
            font = ImageFont.load_default()

        def draw_badge(x: int, y: int, text: str, accent: Tuple[int, int, int]) -> None:
            bb = draw.textbbox((0, 0), text, font=font)
            tw, th = bb[2] - bb[0], bb[3] - bb[1]
            draw.rounded_rectangle([x, y, x + tw + 24, y + th + 14], radius=6, fill=(14, 16, 20))
            draw.rectangle([x, y, x + 5, y + th + 14], fill=accent)
            draw.text((x + 13, y + 6), text, fill=(255, 255, 255), font=font)

        draw_badge(12, 12, "ПРЕДИ (ОРИГИНАЛ)", (148, 163, 184))
        right_label = "СЛЕД (AI ФИЛТЪР)" if flt.needs_filter else "СЛЕД (БЕЗ ФИЛТЪР)"
        right_color = (220, 38, 38) if flt.needs_filter else (34, 197, 94)
        draw_badge(target_w + gap + 12, 12, right_label, right_color)

        canvas.save(out_path, format="JPEG", quality=88, optimize=True)

    after_tmp.unlink(missing_ok=True)
    return out_path


def _load_font(path: Path, size: int) -> ImageFont.FreeTypeFont | ImageFont.ImageFont:
    try:
        return ImageFont.truetype(str(path), size)
    except Exception:
        return ImageFont.load_default()


def _wrap_text(draw: ImageDraw.ImageDraw, text: str, font: ImageFont.ImageFont, max_w: int) -> List[str]:
    words = text.split()
    lines: List[str] = []
    cur = ""
    for w in words:
        test = (cur + " " + w).strip()
        bb = draw.textbbox((0, 0), test, font=font)
        if bb[2] - bb[0] <= max_w or not cur:
            cur = test
        else:
            lines.append(cur)
            cur = w
    if cur:
        lines.append(cur)
    return lines


def _render_cut_callout_png(caption: str, out_png: Path) -> Path:
    """Create a crisp subtle glass callout badge for a specific scene cut."""
    img = Image.new("RGBA", (TARGET_WIDTH, TARGET_HEIGHT), (0, 0, 0, 0))
    draw = ImageDraw.Draw(img)
    font = _load_font(FONT_BOLD, 34)
    text = caption.strip().upper()
    bb = draw.textbbox((0, 0), text, font=font)
    tw, th = bb[2] - bb[0], bb[3] - bb[1]
    pad_x, pad_y = 28, 16
    box_w = tw + pad_x * 2 + 12
    box_h = th + pad_y * 2
    x0 = (TARGET_WIDTH - box_w) // 2
    y0 = 335
    draw.rounded_rectangle(
        [x0, y0, x0 + box_w, y0 + box_h],
        radius=14,
        fill=(14, 17, 23, 195),
        outline=(255, 255, 255, 45),
        width=2,
    )
    draw.rounded_rectangle([x0, y0, x0 + 8, y0 + box_h], radius=4, fill=(220, 38, 38, 255))
    draw.text((x0 + pad_x + 8, y0 + pad_y - 3), text, fill=(255, 255, 255, 255), font=font)
    img.save(out_png, format="PNG")
    return out_png


def _render_branding_overlay_png(plan: EditPlan, out_png: Path) -> Path:
    """Create luxury automotive top header + subtle bottom footer RGBA overlay PNG."""
    img = Image.new("RGBA", (TARGET_WIDTH, TARGET_HEIGHT), (0, 0, 0, 0))
    draw = ImageDraw.Draw(img)

    # Soft top readability gradient
    for y in range(290):
        alpha = int(145 * ((1.0 - y / 290.0) ** 1.6))
        draw.line([(0, y), (TARGET_WIDTH, y)], fill=(8, 10, 14, alpha))

    # Soft bottom readability gradient (protects subtitles and footer)
    for y in range(420):
        alpha = int(175 * ((y / 420.0) ** 1.5))
        yy = TARGET_HEIGHT - 420 + y
        draw.line([(0, yy), (TARGET_WIDTH, yy)], fill=(8, 10, 14, alpha))

    is_auto = plan.settings.mode == "is_auto" and plan.script.is_car_video

    # Top sleek dealership/title badge
    font_brand = _load_font(FONT_BOLD, 24)
    font_title = _load_font(FONT_BOLD, 36)
    font_sub = _load_font(FONT_SEMIBOLD, 26)
    font_footer = _load_font(FONT_SEMIBOLD, 23)

    x0, y0 = 48, 86
    if is_auto:
        brand_label = f"IS AUTO  •  ВАРНА"
        bb = draw.textbbox((0, 0), brand_label, font=font_brand)
        bw, bh = bb[2] - bb[0], bb[3] - bb[1]
        draw.rounded_rectangle(
            [x0, y0, x0 + bw + 40, y0 + bh + 20],
            radius=10,
            fill=(15, 18, 24, 215),
            outline=(255, 255, 255, 38),
            width=2,
        )
        draw.rounded_rectangle([x0, y0, x0 + 8, y0 + bh + 20], radius=4, fill=(220, 38, 38, 255))
        draw.text((x0 + 22, y0 + 8), brand_label, fill=(248, 250, 252, 255), font=font_brand)
        y_cur = y0 + bh + 34
    else:
        y_cur = y0 + 8

    # Clean vehicle / video title
    title = plan.script.on_screen_title.strip()
    if title:
        lines = _wrap_text(draw, title.upper(), font_title, TARGET_WIDTH - 120)[:2]
        for line in lines:
            draw.text((x0 + 2, y_cur + 2), line, fill=(0, 0, 0, 185), font=font_title)
            draw.text((x0, y_cur), line, fill=(255, 255, 255, 255), font=font_title)
            y_cur += 44

    # Price / Subtitle pill if present
    sub_text = ""
    if plan.leasing_info.get("has_price"):
        sub_text = f"{plan.leasing_info['price_badge_text']}  •  Лизинг ~{plan.leasing_info['monthly_text']}"
    elif plan.script.on_screen_subtitle and plan.script.on_screen_subtitle.upper() != DEALER_NAME.upper():
        sub_text = plan.script.on_screen_subtitle

    if sub_text:
        bb = draw.textbbox((0, 0), sub_text, font=font_sub)
        sw, sh = bb[2] - bb[0], bb[3] - bb[1]
        draw.rounded_rectangle(
            [x0, y_cur + 6, x0 + sw + 34, y_cur + sh + 24],
            radius=10,
            fill=(220, 38, 38, 232),
        )
        draw.text((x0 + 17, y_cur + 13), sub_text, fill=(255, 255, 255, 255), font=font_sub)

    # Bottom clean contact bar (sits well below ASS subtitles at MarginV=335)
    if is_auto:
        phone = plan.settings.dealer_phone or DEALER_PHONE
        addr = plan.settings.dealer_address or DEALER_ADDRESS
        footer_text = f"{addr}   •   Тел. {phone}"
        bb = draw.textbbox((0, 0), footer_text, font=font_footer)
        fw = bb[2] - bb[0]
        fx = (TARGET_WIDTH - fw) // 2
        fy = TARGET_HEIGHT - 130
        draw.rounded_rectangle(
            [fx - 26, fy - 12, fx + fw + 26, fy + 42],
            radius=12,
            fill=(12, 15, 20, 208),
            outline=(255, 255, 255, 36),
            width=1,
        )
        draw.text((fx, fy), footer_text, fill=(236, 240, 245, 255), font=font_footer)

    img.save(out_png, format="PNG")
    return out_png


def _render_outro_card_mp4(plan: EditPlan, out_mp4: Path, duration_sec: float = 2.2) -> Path:
    """Render a sleek luxury IS AUTO Varna animated outro card MP4 (1080x1920 30fps + silent stereo audio)."""
    card_png = out_mp4.parent / "_outro_card.png"
    img = Image.new("RGB", (TARGET_WIDTH, TARGET_HEIGHT), (10, 12, 16))
    draw = ImageDraw.Draw(img)

    # Subtle dark obsidian vertical gradient with brushed steel depth
    for y in range(TARGET_HEIGHT):
        ratio = y / TARGET_HEIGHT
        r = int(12 + 12 * math.sin(ratio * math.pi))
        g = int(14 + 13 * math.sin(ratio * math.pi))
        b = int(19 + 17 * math.sin(ratio * math.pi))
        draw.line([(0, y), (TARGET_WIDTH, y)], fill=(r, g, b))

    # Top crimson racing accent bar
    draw.rectangle([120, 560, TARGET_WIDTH - 120, 567], fill=(220, 38, 38))

    f_huge = _load_font(FONT_BOLD, 92)
    f_city = _load_font(FONT_SEMIBOLD, 34)
    f_car = _load_font(FONT_BOLD, 44)
    f_price = _load_font(FONT_BOLD, 50)
    f_meta = _load_font(FONT_SEMIBOLD, 31)
    f_phone = _load_font(FONT_BOLD, 54)

    def center_text(y: int, text: str, font: ImageFont.ImageFont, color: Tuple[int, int, int]) -> int:
        bb = draw.textbbox((0, 0), text, font=font)
        tw = bb[2] - bb[0]
        # Draw compensating for top bearing bb[1] so spacing is pixel-exact
        draw.text(((TARGET_WIDTH - tw) // 2, y - bb[1]), text, fill=color, font=font)
        return y + (bb[3] - bb[1])

    y = center_text(630, "IS AUTO", f_huge, (255, 255, 255))
    y = center_text(y + 28, "АВТОКЪЩА  •  ВАРНА", f_city, (203, 213, 225))

    y += 66
    car_lines = _wrap_text(draw, plan.script.on_screen_title.upper(), f_car, TARGET_WIDTH - 160)[:2]
    for line in car_lines:
        y = center_text(y + 14, line, f_car, (248, 250, 252))

    if plan.leasing_info.get("has_price"):
        y += 46
        box_h = 178
        draw.rounded_rectangle(
            [105, y, TARGET_WIDTH - 105, y + box_h],
            radius=22,
            fill=(22, 26, 34),
            outline=(220, 38, 38),
            width=3,
        )
        center_text(y + 34, plan.leasing_info["price_badge_text"], f_price, (255, 255, 255))
        leasing_line = (
            f"Лизинг: 20% ({plan.leasing_info['down_payment_text']})  •  "
            f"~{plan.leasing_info['monthly_text']}"
        )
        center_text(y + 112, leasing_line, f_meta, (248, 196, 72))
        y += box_h
    else:
        y += 48
        y = center_text(y, "Гъвкав лизинг  •  Оглед и тест драйв", f_meta, (248, 196, 72))

    phone = plan.settings.dealer_phone or DEALER_PHONE
    addr = plan.settings.dealer_address or DEALER_ADDRESS
    y = center_text(y + 62, f"Тел. {phone}", f_phone, (255, 255, 255))
    y = center_text(y + 32, addr, f_meta, (203, 213, 225))
    y = center_text(y + 42, DEALER_WEBSITE, f_meta, (148, 163, 184))

    # Bottom crimson accent bar placed cleanly below website text
    draw.rectangle([360, y + 48, TARGET_WIDTH - 360, y + 54], fill=(220, 38, 38))

    img.save(card_png, format="PNG")

    cmd = [
        "ffmpeg",
        "-y",
        "-hide_banner",
        "-loglevel", "error",
        "-loop", "1",
        "-t", f"{duration_sec:.2f}",
        "-i", str(card_png),
        "-f", "lavfi",
        "-t", f"{duration_sec:.2f}",
        "-i", "anullsrc=r=48000:cl=stereo",
        "-vf", f"fps={TARGET_FPS},scale={TARGET_WIDTH}:{TARGET_HEIGHT},fade=t=out:st={max(0.2, duration_sec - 0.35):.2f}:d=0.35,format=yuv420p",
        "-c:v", "libx264",
        "-preset", "veryfast",
        "-crf", "19",
        "-c:a", "aac",
        "-b:a", "192k",
        "-ar", "48000",
        "-ac", "2",
        "-shortest",
        str(out_mp4),
    ]
    _run_ffmpeg(cmd, timeout=45)
    return out_mp4


def _align_cuts_to_duration(
    cuts: List[CutSegment],
    clips: List[ClipMetrics],
    target_body_dur: Optional[float],
) -> List[CutSegment]:
    """Ensure the total rendered duration of cuts smoothly covers the voiceover without dead air."""
    if not cuts or not target_body_dur or target_body_dur <= 1.0:
        return cuts

    clip_map = {c.clip_index: c for c in clips}
    adjusted = [c.model_copy(deep=True) for c in cuts]

    def total_effective(seg_list: List[CutSegment]) -> float:
        xfade_overlap = 0.22 * max(0, len(seg_list) - 1)
        raw_sum = sum(max(0.5, (s.end_sec - s.start_sec) / max(s.speed, 0.5)) for s in seg_list)
        return max(0.5, raw_sum - xfade_overlap)

    cur_total = total_effective(adjusted)

    # Case 1: Video cuts are shorter than TTS -> expand windows inside source clips first
    if cur_total < target_body_dur - 0.3:
        deficit = target_body_dur - cur_total
        for seg in adjusted:
            if deficit <= 0.1:
                break
            clip = clip_map.get(seg.clip_index)
            if not clip:
                continue
            headroom_after = max(0.0, clip.duration - seg.end_sec)
            add_after = min(headroom_after, deficit * seg.speed)
            seg.end_sec = round(seg.end_sec + add_after, 2)
            deficit -= add_after / seg.speed

            if deficit > 0.1:
                headroom_before = max(0.0, seg.start_sec)
                add_before = min(headroom_before, deficit * seg.speed)
                seg.start_sec = round(seg.start_sec - add_before, 2)
                deficit -= add_before / seg.speed

        cur_total = total_effective(adjusted)
        # If still shorter, gently apply tasteful cinema slow-motion down to 0.82x
        if cur_total < target_body_dur - 0.3:
            ratio = cur_total / max(target_body_dur, 0.5)
            for seg in adjusted:
                seg.speed = round(max(0.82, seg.speed * ratio), 2)

        cur_total = total_effective(adjusted)
        # If raw video itself is still shorter than voiceover, append a precisely trimmed slow-mo pass
        safety_loops = 0
        while cur_total < target_body_dur - 0.35 and safety_loops < 3:
            rem_needed = (target_body_dur - cur_total) + 0.35
            best = max(adjusted, key=lambda s: (s.end_sec - s.start_sec))
            clone = best.model_copy(deep=True)
            clone.speed = 0.88
            desired_raw = max(1.4, rem_needed * clone.speed)
            clone.end_sec = round(min(best.end_sec, clone.start_sec + desired_raw), 2)
            clone.overlay_caption = None
            clone.shot_label_bg = f"{best.shot_label_bg} (детайл)"
            adjusted.append(clone)
            cur_total = total_effective(adjusted)
            safety_loops += 1

    # Case 2: Video cuts are significantly longer than TTS + breathing room -> trim tails proportionally
    elif cur_total > target_body_dur + 1.2:
        excess = cur_total - (target_body_dur + 0.5)
        for seg in reversed(adjusted):
            if excess <= 0.1:
                break
            eff_len = (seg.end_sec - seg.start_sec) / seg.speed
            min_len = 1.6
            if eff_len > min_len:
                trim_eff = min(eff_len - min_len, excess)
                seg.end_sec = round(seg.end_sec - trim_eff * seg.speed, 2)
                excess -= trim_eff

    return adjusted


def _render_single_cut(
    seg: CutSegment,
    clip: ClipMetrics,
    effective_filter: FilterPlan,
    out_mp4: Path,
    work_dir: Path,
) -> Path:
    """Render one cut to standardized 1080x1920 30fps yuv420p H.264 + 48kHz stereo AAC."""
    raw_dur = max(0.6, seg.end_sec - seg.start_sec)
    speed = max(0.75, min(1.4, seg.speed))
    expected_out_dur = raw_dur / speed

    # Optional 2-pass video stabilization when shaky
    source_for_render = Path(clip.file_path)
    seek_start = seg.start_sec
    seek_dur = raw_dur

    if effective_filter.stabilize and raw_dur >= 1.4:
        trf_path = work_dir / f"{out_mp4.stem}.trf"
        stab_mp4 = work_dir / f"{out_mp4.stem}_stab.mp4"
        try:
            # Pass 1: extract trimmed segment + detect motion transforms
            trf_escaped = str(trf_path).replace("\\", "/").replace(":", r"\:")
            _run_ffmpeg(
                [
                    "ffmpeg", "-y", "-hide_banner", "-loglevel", "error",
                    "-ss", f"{seg.start_sec:.3f}",
                    "-t", f"{raw_dur:.3f}",
                    "-i", str(clip.file_path),
                    "-vf", f"vidstabdetect=shakiness=6:accuracy=10:result='{trf_escaped}'",
                    "-f", "null", "-",
                ],
                timeout=90,
            )
            if trf_path.exists():
                _run_ffmpeg(
                    [
                        "ffmpeg", "-y", "-hide_banner", "-loglevel", "error",
                        "-ss", f"{seg.start_sec:.3f}",
                        "-t", f"{raw_dur:.3f}",
                        "-i", str(clip.file_path),
                        "-vf", f"vidstabtransform=input='{trf_escaped}':smoothing=12:zoom=4:optzoom=1,format=yuv420p",
                        "-c:v", "libx264", "-preset", "veryfast", "-crf", "17",
                        "-c:a", "aac", "-ar", "48000", "-ac", "2",
                        str(stab_mp4),
                    ],
                    timeout=120,
                )
                if stab_mp4.exists() and stab_mp4.stat().st_size > 1000:
                    source_for_render = stab_mp4
                    seek_start = 0.0
                    seek_dur = probe_duration(stab_mp4)
        except Exception:
            # Stabilization failed on unusual stream — proceed cleanly without stabilization
            pass

    color_filters = build_color_vf(effective_filter)
    speed_vf = f"setpts=PTS/{speed:.4f}" if abs(speed - 1.0) >= 0.02 else None

    callout_png: Optional[Path] = None
    if seg.overlay_caption and seg.overlay_caption.strip():
        callout_png = _render_cut_callout_png(seg.overlay_caption, work_dir / f"{out_mp4.stem}_callout.png")

    # Build video filtergraph (supports both smart_crop and cinema blur_bg!)
    inputs: List[str] = [
        "-ss", f"{seek_start:.3f}",
        "-t", f"{seek_dur:.3f}",
        "-i", str(source_for_render),
    ]
    next_input_idx = 1

    # Always guarantee audio input exists
    if clip.has_audio:
        a_src = "[0:a]"
    else:
        inputs += [
            "-f", "lavfi",
            "-t", f"{expected_out_dur + 0.5:.3f}",
            "-i", "anullsrc=r=48000:cl=stereo",
        ]
        a_src = f"[{next_input_idx}:a]"
        next_input_idx += 1

    callout_idx: Optional[int] = None
    if callout_png is not None:
        inputs += ["-loop", "1", "-t", f"{expected_out_dur + 0.5:.3f}", "-i", str(callout_png)]
        callout_idx = next_input_idx
        next_input_idx += 1

    fc_parts: List[str] = []

    # Pre-chain: fps + optional speed + color grading
    pre_chain: List[str] = [f"fps={TARGET_FPS}"]
    if speed_vf:
        pre_chain.append(speed_vf)
    pre_chain.extend(color_filters)
    pre_chain.append("setsar=1")
    fc_parts.append(f"[0:v]{','.join(pre_chain)}[vpre]")

    if seg.framing == "blur_bg" and clip.orientation == "horizontal":
        fc_parts.append("[vpre]split=2[vbg_in][vfg_in]")
        fc_parts.append(
            f"[vbg_in]scale={TARGET_WIDTH}:{TARGET_HEIGHT}:force_original_aspect_ratio=increase,"
            f"crop={TARGET_WIDTH}:{TARGET_HEIGHT},gblur=sigma=24,eq=brightness=-0.12:saturation=0.88[vbg]"
        )
        fc_parts.append(
            f"[vfg_in]scale={TARGET_WIDTH}:1420:force_original_aspect_ratio=decrease[vfg]"
        )
        fc_parts.append("[vbg][vfg]overlay=(W-w)/2:(H-h)/2:shortest=1[vframed]")
    else:
        cx = max(0.0, min(1.0, seg.crop_x_ratio))
        fc_parts.append(
            f"[vpre]scale={TARGET_WIDTH}:{TARGET_HEIGHT}:force_original_aspect_ratio=increase,"
            f"crop={TARGET_WIDTH}:{TARGET_HEIGHT}:x='floor((iw-{TARGET_WIDTH})*{cx:.3f})':y='floor((ih-{TARGET_HEIGHT})/2)'[vframed]"
        )

    if callout_idx is not None:
        fade_out_st = max(0.3, expected_out_dur - 0.35)
        fc_parts.append(
            f"[{callout_idx}:v]format=rgba,fade=t=in:st=0.12:d=0.22:alpha=1,"
            f"fade=t=out:st={fade_out_st:.2f}:d=0.25:alpha=1[vcall]"
        )
        fc_parts.append("[vframed][vcall]overlay=0:0:shortest=1,format=yuv420p[vout]")
    else:
        fc_parts.append("[vframed]format=yuv420p[vout]")

    # Audio chain
    a_chain: List[str] = ["aresample=48000", "aformat=sample_fmts=fltp:channel_layouts=stereo"]
    if clip.has_audio and abs(speed - 1.0) >= 0.02:
        a_chain.insert(0, f"atempo={speed:.4f}")
    fc_parts.append(f"{a_src}{','.join(a_chain)}[aout]")

    cmd = [
        "ffmpeg", "-y", "-hide_banner", "-loglevel", "error",
        *inputs,
        "-filter_complex", ";".join(fc_parts),
        "-map", "[vout]",
        "-map", "[aout]",
        "-t", f"{expected_out_dur:.3f}",
        "-c:v", "libx264",
        "-preset", "veryfast",
        "-crf", "18",
        "-pix_fmt", "yuv420p",
        "-r", str(TARGET_FPS),
        "-c:a", "aac",
        "-b:a", "192k",
        "-ar", "48000",
        "-ac", "2",
        str(out_mp4),
    ]
    _run_ffmpeg(cmd, timeout=180)
    return out_mp4


def _concat_normalized_clips(
    clip_paths: List[Path],
    transitions: List[str],
    out_mp4: Path,
) -> Path:
    """Join standardized 1080x1920 clips with smooth xfade + acrossfade transitions (with safe concat fallback)."""
    if len(clip_paths) == 1:
        shutil.copy2(clip_paths[0], out_mp4)
        return out_mp4

    durations = [probe_duration(p) for p in clip_paths]
    # Only use xfade if every clip is comfortably longer than transition duration
    xfade_d = 0.22
    can_xfade = all(d >= 0.75 for d in durations)

    if can_xfade:
        try:
            inputs: List[str] = []
            for p in clip_paths:
                inputs += ["-i", str(p)]

            fc: List[str] = []
            cur_v = "[0:v]"
            cur_a = "[0:a]"
            cum_dur = durations[0]

            for i in range(1, len(clip_paths)):
                trans = transitions[i - 1] if (i - 1) < len(transitions) else "fade"
                if trans == "cut":
                    trans = "fade"
                    d_eff = 0.04
                else:
                    d_eff = xfade_d
                offset = max(0.1, cum_dur - d_eff)
                next_v = f"[vx{i}]" if i < len(clip_paths) - 1 else "[vout]"
                next_a = f"[ax{i}]" if i < len(clip_paths) - 1 else "[aout]"
                fc.append(f"{cur_v}[{i}:v]xfade=transition={trans}:duration={d_eff:.2f}:offset={offset:.3f}{next_v}")
                fc.append(f"{cur_a}[{i}:a]acrossfade=d={d_eff:.2f}:c1=tri:c2=tri{next_a}")
                cur_v = next_v
                cur_a = next_a
                cum_dur = offset + durations[i]

            _run_ffmpeg(
                [
                    "ffmpeg", "-y", "-hide_banner", "-loglevel", "error",
                    *inputs,
                    "-filter_complex", ";".join(fc),
                    "-map", "[vout]",
                    "-map", "[aout]",
                    "-c:v", "libx264", "-preset", "veryfast", "-crf", "18", "-pix_fmt", "yuv420p",
                    "-r", str(TARGET_FPS),
                    "-c:a", "aac", "-b:a", "192k", "-ar", "48000", "-ac", "2",
                    str(out_mp4),
                ],
                timeout=240,
            )
            return out_mp4
        except Exception:
            pass

    # Rock-solid fallback: concat demuxer
    list_file = out_mp4.parent / "_concat_list.txt"
    list_file.write_text(
        "\n".join(f"file '{p.resolve().as_posix()}'" for p in clip_paths) + "\n",
        encoding="utf-8",
    )
    _run_ffmpeg(
        [
            "ffmpeg", "-y", "-hide_banner", "-loglevel", "error",
            "-f", "concat", "-safe", "0",
            "-i", str(list_file),
            "-c:v", "libx264", "-preset", "veryfast", "-crf", "18", "-pix_fmt", "yuv420p",
            "-r", str(TARGET_FPS),
            "-c:a", "aac", "-b:a", "192k", "-ar", "48000", "-ac", "2",
            str(out_mp4),
        ],
        timeout=180,
    )
    return out_mp4


def _escape_ffmpeg_filter_path(p: Path) -> str:
    return str(p.resolve()).replace("\\", "/").replace(":", r"\:").replace("'", r"\'")


def render_edit_plan(
    plan: EditPlan,
    work_dir: Path,
    out_mp4: Path,
    progress_cb: ProgressCb = None,
) -> dict:
    """Full end-to-end production renderer for an EditPlan."""
    def emit(stage: str, pct: int, msg: str) -> None:
        if progress_cb:
            progress_cb(stage, pct, msg)

    render_dir = work_dir / "render_tmp"
    render_dir.mkdir(parents=True, exist_ok=True)
    out_mp4.parent.mkdir(parents=True, exist_ok=True)

    # 1. Generate Before/After filter proof on primary hero frame
    before_after_path = work_dir / "before_after.jpg"
    hero_src = Path(plan.clips[0].hero_frame_path) if plan.clips and plan.clips[0].hero_frame_path else None
    if hero_src and hero_src.exists():
        render_before_after_preview(hero_src, plan.global_filter, before_after_path)

    # 2. Synthesize Bulgarian Neural TTS voiceover (if enabled)
    voice_path: Optional[Path] = None
    voice_dur: Optional[float] = None
    timings: List[WordTiming] = []
    tts_engine_used = "Без диктор (оригинален звук)"

    if plan.settings.voice != "none" and plan.script.voiceover_text.strip():
        emit("generating_voice", 45, "Генерирам български дикторски глас и синхронизирам субтитрите...")
        voice_path, voice_dur, timings, tts_engine_used = synthesize_voiceover(
            text=plan.script.voiceover_text,
            voice_choice=plan.settings.voice,
            out_dir=render_dir,
        )

    # 3. Align cuts smoothly to TTS duration (or user target duration)
    target_body = plan.settings.target_duration_sec or (voice_dur + 0.55 if voice_dur else None)
    aligned_cuts = _align_cuts_to_duration(plan.cuts, plan.clips, target_body)
    clip_map = {c.clip_index: c for c in plan.clips}

    # 4. Render each cut individually with its calibrated color grade, stabilization & 9:16 framing
    normalized_cuts: List[Path] = []
    transitions: List[str] = []
    total_cuts = len(aligned_cuts)

    for idx, seg in enumerate(aligned_cuts):
        pct = 52 + int((idx / max(total_cuts, 1)) * 24)
        emit(
            "rendering_clips",
            pct,
            f"Обработвам и изрязвам кадър {idx + 1}/{total_cuts} ({seg.shot_label_bg})...",
        )
        clip = clip_map.get(seg.clip_index, plan.clips[0])
        eff_filter = seg.filter_override if seg.filter_override is not None else plan.global_filter
        cut_mp4 = render_dir / f"cut_{idx:02d}.mp4"
        _render_single_cut(seg, clip, eff_filter, cut_mp4, render_dir)
        normalized_cuts.append(cut_mp4)
        transitions.append(seg.transition_out)

    # 5. Concatenate cuts cleanly
    emit("compositing", 78, "Сглобявам сцените с плавни преходи...")
    body_mp4 = render_dir / "body_concat.mp4"
    _concat_normalized_clips(normalized_cuts, transitions, body_mp4)
    body_dur = probe_duration(body_mp4)

    # 6. Append luxury IS AUTO Varna outro card if enabled
    is_outro_active = plan.settings.outro_enabled and plan.settings.mode == "is_auto" and plan.script.is_car_video
    assembled_mp4 = body_mp4
    if is_outro_active:
        emit("compositing", 83, "Добавям финална IS AUTO Варна визитка...")
        outro_mp4 = render_dir / "outro_card.mp4"
        _render_outro_card_mp4(plan, outro_mp4, duration_sec=2.2)
        assembled_mp4 = render_dir / "body_plus_outro.mp4"
        _concat_normalized_clips([body_mp4, outro_mp4], ["fade"], assembled_mp4)

    total_video_dur = probe_duration(assembled_mp4)

    # 7. Generate synced Bulgarian ASS subtitles + agency header overlay PNG
    ass_path: Optional[Path] = None
    if plan.settings.subtitles_enabled and timings:
        ass_path = generate_ass_subtitles(timings, render_dir / "subtitles.ass")

    overlay_png: Optional[Path] = None
    if plan.settings.branding_enabled:
        overlay_png = _render_branding_overlay_png(plan, render_dir / "branding_overlay.png")

    # 8. Final mastering pass (overlay + burned-in Cyrillic subtitles + audio mastering & ducking)
    emit("compositing", 90, "Финален рендер: наслагвам брандинг, субтитри и мастерирам звука...")

    cmd_inputs: List[str] = ["-i", str(assembled_mp4)]
    in_idx = 1

    overlay_idx: Optional[int] = None
    if overlay_png is not None:
        cmd_inputs += ["-loop", "1", "-t", f"{total_video_dur:.3f}", "-i", str(overlay_png)]
        overlay_idx = in_idx
        in_idx += 1

    voice_idx: Optional[int] = None
    if voice_path is not None:
        cmd_inputs += ["-i", str(voice_path)]
        voice_idx = in_idx
        in_idx += 1

    fc: List[str] = []
    cur_v = "[0:v]"

    if overlay_idx is not None:
        if is_outro_active:
            enable_expr = f"lt(t,{max(0.2, body_dur - 0.18):.2f})"
            fc.append(f"{cur_v}[{overlay_idx}:v]overlay=0:0:enable='{enable_expr}'[vov]")
        else:
            fc.append(f"{cur_v}[{overlay_idx}:v]overlay=0:0:shortest=1[vov]")
        cur_v = "[vov]"

    if ass_path is not None:
        ass_esc = _escape_ffmpeg_filter_path(ass_path)
        fonts_esc = _escape_ffmpeg_filter_path(FONTS_DIR)
        fc.append(f"{cur_v}ass='{ass_esc}':fontsdir='{fonts_esc}'[vsub]")
        cur_v = "[vsub]"

    fc.append(f"{cur_v}format=yuv420p[vfinal]")

    # Audio mastering
    if voice_idx is not None:
        fc.append(
            f"[{voice_idx}:a]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,"
            f"loudnorm=I=-14:TP=-1.5:LRA=11,apad=whole_dur={total_video_dur:.3f}[avo]"
        )
        if plan.settings.keep_original_audio:
            orig_vol = max(0.0, min(0.85, plan.settings.original_audio_volume))
            fc.append(
                f"[0:a]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,"
                f"volume={orig_vol:.2f}[aorig]"
            )
            fc.append("[aorig][avo]amix=inputs=2:duration=first:dropout_transition=0:normalize=0,alimiter=limit=0.95[afinal]")
        else:
            fc.append("[avo]alimiter=limit=0.95[afinal]")
    else:
        if plan.settings.keep_original_audio:
            fc.append("[0:a]aresample=48000,loudnorm=I=-15:TP=-1.5:LRA=11[afinal]")
        else:
            fc.append("[0:a]volume=0[afinal]")

    final_cmd = [
        "ffmpeg", "-y", "-hide_banner", "-loglevel", "error",
        *cmd_inputs,
        "-filter_complex", ";".join(fc),
        "-map", "[vfinal]",
        "-map", "[afinal]",
        "-t", f"{total_video_dur:.3f}",
        "-c:v", "libx264",
        "-profile:v", "high",
        "-level", "4.1",
        "-preset", "medium",
        "-crf", "20",
        "-pix_fmt", "yuv420p",
        "-r", str(TARGET_FPS),
        "-c:a", "aac",
        "-b:a", "192k",
        "-ar", "48000",
        "-ac", "2",
        "-movflags", "+faststart",
        str(out_mp4),
    ]
    _run_ffmpeg(final_cmd, timeout=300)

    final_dur = probe_duration(out_mp4)
    size_mb = round(out_mp4.stat().st_size / (1024 * 1024), 2)

    emit("done", 100, f"Готово! Финалното видео е {final_dur:.1f}s ({size_mb:.1f} MB) в 1080×1920.")

    return {
        "output_video_path": str(out_mp4),
        "before_after_path": str(before_after_path) if before_after_path.exists() else None,
        "duration_sec": round(final_dur, 2),
        "size_mb": size_mb,
        "tts_engine_used": tts_engine_used,
    }
