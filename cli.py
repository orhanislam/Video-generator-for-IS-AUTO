#!/usr/bin/env python3
"""Command-line runner for IS AUTO Varna AI Video Director & Studio.

Example:
    python3 cli.py clip1.mp4 clip2.mp4 --out final_reel.mp4 --car "BMW X5 M-Paket" --price 48900
"""

from __future__ import annotations

import argparse
import json
import sys
import uuid
from pathlib import Path

from app.ai_director import create_edit_plan
from app.analyzer import analyze_video_clip
from app.config import WORK_DIR
from app.models import RenderSettings
from app.renderer import render_edit_plan


def main() -> int:
    parser = argparse.ArgumentParser(description="IS AUTO Варна — AI Анализ, Филтри, Изрязване и Монтаж на Видео")
    parser.add_argument("videos", nargs="+", help="Път към 1 или повече сурови видео файла")
    parser.add_argument("--out", "-o", default="IS_AUTO_Output.mp4", help="Изходен MP4 файл")
    parser.add_argument("--mode", choices=["is_auto", "universal"], default="is_auto")
    parser.add_argument("--voice", choices=["borislav", "kalina", "gemini_male", "gemini_female", "none"], default="borislav")
    parser.add_argument("--car", default=None, help="Модел/заглавие (по избор)")
    parser.add_argument("--price", type=float, default=None, help="Цена в евро (по избор)")
    parser.add_argument("--vat", choices=["standard", "incl_vat", "excl_vat"], default="standard")
    parser.add_argument("--prompt", default=None, help="Допълнителни инструкции към AI режисьора")
    parser.add_argument("--no-subtitles", action="store_true")
    parser.add_argument("--no-branding", action="store_true")
    parser.add_argument("--no-outro", action="store_true")
    parser.add_argument("--mute-original", action="store_true")
    parser.add_argument("--analyze-only", action="store_true", help="Само анализ и JSON план без рендер")
    args = parser.parse_args()

    video_paths = [Path(v).resolve() for v in args.videos]
    for vp in video_paths:
        if not vp.exists():
            print(f"[ГРЕШКА] Файлът не съществува: {vp}", file=sys.stderr)
            return 1

    project_id = f"cli_{uuid.uuid4().hex[:8]}"
    pdir = WORK_DIR / project_id
    pdir.mkdir(parents=True, exist_ok=True)

    print(f"=== [1/3] Технически и оптичен анализ на {len(video_paths)} клип(а) ===")
    clips = []
    for idx, vp in enumerate(video_paths):
        cm = analyze_video_clip(vp, idx, f"clip_{idx}", pdir)
        print(
            f"  Клип {idx + 1}: {cm.filename} | {cm.display_width}x{cm.display_height} ({cm.orientation}) | "
            f"{cm.duration:.1f}s | Яркост={cm.mean_luma:.0f}/255 | Контраст={cm.std_luma:.0f} | "
            f"Острота={cm.sharpness_score:.0f} | Трептене={cm.shake_score:.0f}"
        )
        clips.append(cm)

    settings = RenderSettings(
        mode=args.mode,
        voice=args.voice,
        subtitles_enabled=not args.no_subtitles,
        branding_enabled=not args.no_branding,
        outro_enabled=not args.no_outro,
        keep_original_audio=not args.mute_original,
        car_title=args.car,
        price_eur=args.price,
        vat_mode=args.vat,
        user_prompt=args.prompt,
    )

    print("=== [2/3] Gemini AI Режисьор (Филтри + Изрязване + Български сценарий) ===")
    plan = create_edit_plan(project_id, clips, settings)
    print(f"  Модел: {plan.model_used}")
    print(f"  Разпознато: {plan.script.detected_subject_bg}")
    print(f"  Филтър нужен?: {'ДА' if plan.global_filter.needs_filter else 'НЕ'} ({plan.global_filter.severity})")
    print(f"  Причина: {plan.global_filter.reason_bg}")
    print(f"  Тагове: {', '.join(plan.global_filter.applied_tags)}")
    print(f"  Сцени ({len(plan.cuts)}):")
    for i, c in enumerate(plan.cuts):
        print(f"    {i + 1}. Клип {c.clip_index + 1} [{c.start_sec:.2f}s → {c.end_sec:.2f}s] ({c.framing}) — {c.shot_label_bg}")
    print(f"  Текст за видеото:\n    {plan.script.voiceover_text}")

    plan_file = pdir / "plan.json"
    plan_file.write_text(plan.model_dump_json(indent=2), encoding="utf-8")

    if args.analyze_only:
        print(json.dumps(plan.model_dump(), ensure_ascii=False, indent=2))
        return 0

    out_mp4 = Path(args.out).resolve()
    print(f"=== [3/3] Професионален FFmpeg Рендер -> {out_mp4} ===")
    res = render_edit_plan(
        plan,
        pdir,
        out_mp4,
        progress_cb=lambda st, pct, msg: print(f"  [{pct:3d}%] {msg}"),
    )
    print(f"\nГОТОВО! Видео: {res['output_video_path']} ({res['duration_sec']}s, {res['size_mb']} MB)")
    if res.get("before_after_path"):
        print(f"Преди/След сравнение: {res['before_after_path']}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
