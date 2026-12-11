"""Gemini multimodal AI Video Director for IS AUTO Varna & universal video editing.

Inspects timestamped video contact sheets + real optical pixel telemetry to:
1. Recognize the exact vehicle/subject and visual highlights across clips.
2. Decide objectively and visually whether brightness/contrast/color/stabilization filters are needed.
3. Plan exact scene cuts (trimming blurry/shaky/dead moments) and 9:16 framing.
4. Write natural Bulgarian voiceover scripts, on-screen badges, and social captions.
5. Support interactive Bulgarian/English chat instructions to refine any part of the edit plan.
"""

from __future__ import annotations

import json
import os
import re
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

from google import genai
from google.genai import types

from app.config import (
    DEALER_ADDRESS,
    DEALER_NAME,
    DEALER_PHONE,
    GEMINI_VISION_MODELS,
    calculate_is_auto_leasing,
    clamp_filter_value,
)
from app.models import (
    ClipMetrics,
    CutSegment,
    EditPlan,
    FilterPlan,
    RenderSettings,
    ScriptPlan,
)


def _get_gemini_client() -> Optional[genai.Client]:
    api_key = os.environ.get("GEMINI_API_KEY", "").strip()
    if not api_key:
        return None
    return genai.Client(api_key=api_key)


def _extract_json(text: str) -> Dict[str, Any]:
    raw = text.strip()
    if raw.startswith("```"):
        raw = re.sub(r"^```(?:json)?\s*", "", raw)
        raw = re.sub(r"\s*```$", "", raw)
    try:
        return json.loads(raw)
    except json.JSONDecodeError:
        m = re.search(r"\{.*\}", raw, re.DOTALL)
        if m:
            return json.loads(m.group(0))
        raise


def _sanitize_filter_plan(raw: Dict[str, Any], fallback: FilterPlan) -> FilterPlan:
    if not isinstance(raw, dict):
        return fallback

    needs_filter = bool(raw.get("needs_filter", fallback.needs_filter))
    if not needs_filter:
        reason = str(raw.get("reason_bg") or fallback.reason_bg).strip()
        tags = raw.get("applied_tags")
        if not isinstance(tags, list) or not tags:
            tags = ["Без нужда от филтър — натурална картина"]
        return FilterPlan(
            needs_filter=False,
            severity="none",
            reason_bg=reason,
            applied_tags=[str(t) for t in tags[:6]],
            brightness=0.0,
            contrast=1.0,
            saturation=1.0,
            gamma=1.0,
            color_temp_k=6500,
            denoise=False,
            sharpen=0.0,
            stabilize=bool(raw.get("stabilize", False)),
            hdr_tonemap=fallback.hdr_tonemap,
        )

    brightness = clamp_filter_value("brightness", float(raw.get("brightness", fallback.brightness)))
    contrast = clamp_filter_value("contrast", float(raw.get("contrast", fallback.contrast)))
    saturation = clamp_filter_value("saturation", float(raw.get("saturation", fallback.saturation)))
    gamma = clamp_filter_value("gamma", float(raw.get("gamma", fallback.gamma)))
    color_temp_k = clamp_filter_value("color_temp_k", int(raw.get("color_temp_k", fallback.color_temp_k)))
    sharpen = clamp_filter_value("sharpen", float(raw.get("sharpen", fallback.sharpen)))
    denoise = bool(raw.get("denoise", fallback.denoise))
    stabilize = bool(raw.get("stabilize", fallback.stabilize))

    # Build accurate human-readable Bulgarian tags from final clamped numbers
    tags: List[str] = []
    if abs(brightness) >= 0.015:
        sign = "+" if brightness > 0 else ""
        tags.append(f"Яркост {sign}{int(round(brightness * 100))}%")
    if abs(gamma - 1.0) >= 0.03:
        tags.append(f"Гама {gamma:.2f}")
    if abs(contrast - 1.0) >= 0.03:
        sign = "+" if contrast > 1.0 else ""
        tags.append(f"Контраст {sign}{int(round((contrast - 1.0) * 100))}%")
    if abs(saturation - 1.0) >= 0.04:
        sign = "+" if saturation > 1.0 else ""
        tags.append(f"Наситеност {sign}{int(round((saturation - 1.0) * 100))}%")
    if abs(color_temp_k - 6500) >= 300:
        tags.append(f"Баланс бяло {color_temp_k}K")
    if denoise:
        tags.append("Шумопотискане")
    if sharpen >= 0.15:
        tags.append("Изостряне")
    if stabilize:
        tags.append("Стабилизация")
    if fallback.hdr_tonemap:
        tags.append("HDR → SDR BT.709")

    if not tags:
        needs_filter = False
        tags = ["Без нужда от филтър — натурална картина"]

    sev = str(raw.get("severity") or fallback.severity)
    if sev not in ("none", "subtle", "moderate", "strong"):
        sev = "moderate" if needs_filter else "none"
    if not needs_filter:
        sev = "none"

    return FilterPlan(
        needs_filter=needs_filter,
        severity=sev,
        reason_bg=str(raw.get("reason_bg") or fallback.reason_bg).strip(),
        applied_tags=tags,
        brightness=brightness,
        contrast=contrast,
        saturation=saturation,
        gamma=gamma,
        color_temp_k=color_temp_k,
        denoise=denoise,
        sharpen=sharpen,
        stabilize=stabilize,
        hdr_tonemap=fallback.hdr_tonemap,
    )


def _build_fallback_cuts(clips: List[ClipMetrics]) -> List[CutSegment]:
    """Deterministic smart cutter fallback: trims bad start/end frames and keeps sharpest segments."""
    cuts: List[CutSegment] = []
    for clip in clips:
        dur = clip.duration
        usable = [f for f in clip.frames if f.is_usable]
        if len(usable) >= 2:
            start_t = max(0.0, usable[0].t - 0.15)
            end_t = min(dur, usable[-1].t + 0.35)
        else:
            trim_edge = min(0.4, dur * 0.06)
            start_t = trim_edge
            end_t = max(start_t + 1.0, dur - trim_edge)

        # Cap single segment around 7.5s for social media pacing if clip is very long
        if end_t - start_t > 12.0 and len(clips) == 1:
            # Split into 3 crisp highlights across the video
            span = end_t - start_t
            seg_len = min(4.8, span / 3.2)
            anchors = [start_t, start_t + span * 0.36, max(start_t + span * 0.70, end_t - seg_len)]
            labels = ["Начален кадър", "Детайли и акцент", "Финален изглед"]
            for i, a in enumerate(anchors):
                s = round(a, 2)
                e = round(min(dur, a + seg_len), 2)
                if e - s >= 1.2:
                    cuts.append(
                        CutSegment(
                            clip_index=clip.clip_index,
                            clip_id=clip.clip_id,
                            start_sec=s,
                            end_sec=e,
                            speed=1.0,
                            framing=clip.recommended_framing,
                            crop_x_ratio=clip.subject_center_x,
                            shot_label_bg=labels[i],
                            reason_bg="Автоматично подбран най-стабилен и ясен участък.",
                            transition_out="fade",
                            filter_override=clip.baseline_filter,
                        )
                    )
        else:
            seg_end = min(end_t, start_t + (6.5 if len(clips) > 1 else 18.0))
            if seg_end - start_t < 1.0:
                start_t = 0.0
                seg_end = max(0.8, dur)
            cuts.append(
                CutSegment(
                    clip_index=clip.clip_index,
                    clip_id=clip.clip_id,
                    start_sec=round(start_t, 2),
                    end_sec=round(seg_end, 2),
                    speed=1.0,
                    framing=clip.recommended_framing,
                    crop_x_ratio=clip.subject_center_x,
                    shot_label_bg=f"Кадър {clip.clip_index + 1}",
                    reason_bg="Изрязани са неясните начални/крайни моменти и е запазена най-добрата част.",
                    transition_out="fade",
                    filter_override=clip.baseline_filter,
                )
            )
    return cuts


def _sanitize_cuts(raw_cuts: Any, clips: List[ClipMetrics], clip_filters: Dict[int, FilterPlan]) -> List[CutSegment]:
    if not isinstance(raw_cuts, list) or not raw_cuts:
        return _build_fallback_cuts(clips)

    clip_map = {c.clip_index: c for c in clips}
    validated: List[CutSegment] = []

    for item in raw_cuts[:10]:
        if not isinstance(item, dict):
            continue
        try:
            c_idx = int(item.get("clip_index", 0))
        except (ValueError, TypeError):
            c_idx = 0
        if c_idx not in clip_map:
            c_idx = clips[0].clip_index
        clip = clip_map[c_idx]

        try:
            start_s = float(item.get("start_sec", 0.0))
            end_s = float(item.get("end_sec", clip.duration))
        except (ValueError, TypeError):
            start_s, end_s = 0.0, clip.duration

        start_s = max(0.0, min(start_s, max(0.0, clip.duration - 0.8)))
        end_s = max(start_s + 0.8, min(end_s, clip.duration))
        if end_s - start_s < 0.8:
            continue

        try:
            speed = float(item.get("speed", 1.0))
        except (ValueError, TypeError):
            speed = 1.0
        speed = round(max(0.8, min(1.35, speed)), 2)

        framing = str(item.get("framing") or clip.recommended_framing)
        if framing not in ("smart_crop", "blur_bg"):
            framing = clip.recommended_framing

        try:
            cx = float(item.get("crop_x_ratio", clip.subject_center_x))
        except (ValueError, TypeError):
            cx = clip.subject_center_x
        cx = round(max(0.15, min(0.85, cx)), 3)

        trans = str(item.get("transition_out") or "fade")
        if trans not in ("cut", "fade", "smoothleft", "wipeleft"):
            trans = "fade"

        overlay = item.get("overlay_caption")
        if overlay is not None:
            overlay = str(overlay).strip()[:36] or None

        validated.append(
            CutSegment(
                clip_index=c_idx,
                clip_id=clip.clip_id,
                start_sec=round(start_s, 2),
                end_sec=round(end_s, 2),
                speed=speed,
                framing=framing,
                crop_x_ratio=cx,
                shot_label_bg=str(item.get("shot_label_bg") or f"Кадър {len(validated) + 1}")[:48],
                reason_bg=str(item.get("reason_bg") or "Подбран силен визуален момент.")[:180],
                overlay_caption=overlay,
                transition_out=trans,
                filter_override=clip_filters.get(c_idx, clip.baseline_filter),
            )
        )

    return validated if validated else _build_fallback_cuts(clips)


def _call_gemini_json(
    client: genai.Client,
    contents: List[Any],
    temperature: float = 0.4,
) -> Tuple[Dict[str, Any], str]:
    last_err: Optional[Exception] = None
    for model_name in GEMINI_VISION_MODELS:
        try:
            resp = client.models.generate_content(
                model=model_name,
                contents=contents,
                config=types.GenerateContentConfig(
                    temperature=temperature,
                    response_mime_type="application/json",
                ),
            )
            if resp.text:
                parsed = _extract_json(resp.text)
                return parsed, model_name
        except Exception as exc:
            last_err = exc
            continue
    raise RuntimeError(f"Всички Gemini модели върнаха грешка: {last_err}")


def create_edit_plan(
    project_id: str,
    clips: List[ClipMetrics],
    settings: RenderSettings,
) -> EditPlan:
    """Run Gemini multimodal video analysis + editorial direction + filter verification."""
    leasing_info = calculate_is_auto_leasing(settings.price_eur, settings.vat_mode)
    total_raw_dur = sum(c.duration for c in clips)

    # Smart script length budget proportional to available video footage
    if total_raw_dur < 8.5:
        word_budget = "14-26 думи (около 5-8 секунди говор)"
    elif total_raw_dur < 16.0:
        word_budget = "26-44 думи (около 10-15 секунди говор)"
    else:
        word_budget = "45-68 думи (около 16-24 секунди говор)"

    telemetry_payload = []
    for c in clips:
        telemetry_payload.append(
            {
                "clip_index": c.clip_index,
                "filename": c.filename,
                "duration_sec": c.duration,
                "resolution": f"{c.display_width}x{c.display_height}",
                "orientation": c.orientation,
                "has_audio": c.has_audio,
                "is_hdr": c.is_hdr,
                "mean_luma_0_255": c.mean_luma,
                "p50_luma": c.p50_luma,
                "shadow_clip_pct": c.shadow_clip_pct,
                "highlight_clip_pct": c.highlight_clip_pct,
                "contrast_std": c.std_luma,
                "dynamic_range": c.dynamic_range,
                "mean_saturation": c.mean_saturation,
                "warmth_bias": c.warmth_bias,
                "sharpness_score": c.sharpness_score,
                "shake_score": c.shake_score,
                "subject_center_x": c.subject_center_x,
                "subject_width_ratio": c.subject_width_ratio,
                "recommended_framing": c.recommended_framing,
                "objective_baseline_filter": c.baseline_filter.model_dump(),
                "timeline_samples": [
                    {
                        "t": f.t,
                        "luma": f.luma,
                        "sharpness": f.sharpness,
                        "motion": f.motion,
                        "usable": f.is_usable,
                    }
                    for f in c.frames
                ],
            }
        )

    is_auto_mode = settings.mode == "is_auto"
    dealership_block = (
        f"""КОНТЕКСТ ЗА БРАНДА:
- Автокъща: {DEALER_NAME}
- Адрес: {settings.dealer_address or DEALER_ADDRESS}
- Телефон: {settings.dealer_phone or DEALER_PHONE}
- Подадено заглавие/модел от клиента: {settings.car_title or "НЕ Е ПОДАДЕНО — разпознай визуално от кадрите!"}
- Цена и лизинг: {leasing_info['summary_bg'] if leasing_info.get('has_price') else 'НЕ Е ПОДАДЕНА ЦЕНА — НЕ измисляй цена! Можеш да споменеш гъвкав лизинг и оглед на място в ИС АУТО Варна.'}
- Допълнителни инструкции от потребителя: {settings.user_prompt or "Няма — действай като топ режисьор и копирайтър."}"""
        if is_auto_mode
        else f"""КОНТЕКСТ: Универсален режим (без задължителен автокъща шаблон, освен ако потребителят не го поиска).
- Заглавие/тема от потребителя: {settings.car_title or "Разпознай от кадрите."}
- Инструкции: {settings.user_prompt or "Направи модерен, динамичен вертикален 9:16 клип за TikTok/Reels с грабващ български текст."}"""
    )

    prompt = f"""Ти си водещ AI видео режисьор, колорист (colorist) и копирайтър за TikTok / Instagram Reels / YouTube Shorts в България.
Пред теб са прикачените contact sheet изображения от {len(clips)} суров(и) видео клип(а) (всеки кадър има точен маркер "К1 • 00.00s") + реалната оптична телеметрия по-долу.

{dealership_block}

РЕАЛНА ОПТИЧНА ТЕЛЕМЕТРИЯ ОТ ВИДЕАТА:
{json.dumps(telemetry_payload, ensure_ascii=False)}

ЗАДАЧИ (ИЗПЪЛНИ ВСИЧКИ С ВИСОКА ПРЕЦИЗНОСТ):
1. **Визуален анализ**: Виж какво РЕАЛНО има в кадрите (марка, модел, цвят, екстериор, интериор, джанти, фарове, салон, детайли — или друг обект ако видеото не е за кола). НЕ си измисляй невидими екстри, години, пробег или цени!
2. **Анализ за филтри (Яркост / Контраст / Цветове / Баланс на бялото / Стабилизация)**:
   - Комбинирай визуалната си преценка от кадрите + телеметрията!
   - ВАЖНО: НЕ слагай филтър насила, ако осветлението и цветовете вече са чисти и добре балансирани (`needs_filter: false`)!
   - Ако кадрите са тъмни, недоекспонирани, в контражур (тъмен обект пред светло небе!), преекспонирани, бледи/мъгливи, с жълт/син оттенък или треперещи — сложи `needs_filter: true` и избери премерени, професионални стойности:
     * `brightness`: -0.16 до +0.16 (0.0 = без промяна)
     * `contrast`: 0.86 до 1.30 (1.0 = без промяна)
     * `saturation`: 0.82 до 1.32 (1.0 = без промяна)
     * `gamma`: 0.80 до 1.32 (1.0 = без промяна; >1.0 повдига сенките красиво!)
     * `color_temp_k`: 4800 до 8600 (6500 = неутрално; >6500 охлажда жълто осветление, <6500 затопля студени сенки!)
     * `denoise`: true/false (true само при тъмни шумни кадри)
     * `sharpen`: 0.0 до 0.75
     * `stabilize`: true/false (true при високо трептене `shake_score > 24`)
   - Напиши ясно, конкретно обяснение на български в `reason_bg` ЗАЩО е нужен или НЕ е нужен филтър!
   - Ако има повече от 1 клип с различно осветление (напр. светъл екстериор + тъмен салон), попълни `clip_filters` по `clip_index`!
3. **Монтаж и изрязване (`cuts`)**:
   - Избери точни интервали (`start_sec`, `end_sec`) по маркерите от кадрите, като ИЗРЕЖЕШ размазаните, треперещи, празни начални/крайни секунди или кадри към земята!
   - Подреди кадрите динамично като професионален клип (силен начален Hook кадър 2–4s → детайли/ъгли → интериор/кулминация → финален кадър).
   - Всеки cut да е между 1.5s и 7.5s (освен ако клипът е много кратък). Общата продължителност на cuts да съответства на дължината на дикторския текст!
   - За хоризонтални (16:9) клипове, където колата е широка и center-crop ще отреже предницата/задницата, избери `"framing": "blur_bg"`; иначе `"smart_crop"` с точен `"crop_x_ratio"` (0.2–0.8).
   - По желание добави много кратък визуален акцент `"overlay_caption"` (2–3 думи на български с главни букви, напр. `"ЕКСТЕРИОР"`, `"КОЖЕН САЛОН"`, `"LED ФАРОВЕ"`, или `null` за чист кадър — НЕ повтаряй заглавието на автомобила, което вече е горе вляво!).
4. **Текст за видеото (Сценарий на български)**:
   - Дължина на `voiceover_text`: **{word_budget}**.
   - Естествен, уверен, жив български език (без клишета и без роботизирани преводи).
   - Синхронизиран с това, което РЕАЛНО се вижда в избраните кадри!
   - В режим `is_auto` (ако видеото е за кола): включи силен начален Hook, описание на реалните визуални детайли (+ цена/лизинг само ако са подадени!) и естествен финал с покана за оглед в ИС АУТО Варна.
   - Напиши също готов `social_caption_bg` за TikTok / Instagram Reels и 6–8 релевантни хаштага.

Върни САМО валиден JSON със следната структура:
{{
  "detected_subject_bg": "Кратко точно описание какво се вижда на видеото",
  "is_car_video": true,
  "ai_summary_bg": "2-3 изречения обобщение на анализа: какво разпознах, как изрязах видеото и дали сложих филтър",
  "global_filter": {{
    "needs_filter": true,
    "severity": "none|subtle|moderate|strong",
    "reason_bg": "Точно обяснение на български защо се слага или НЕ се слага филтър",
    "brightness": 0.0,
    "contrast": 1.0,
    "saturation": 1.0,
    "gamma": 1.0,
    "color_temp_k": 6500,
    "denoise": false,
    "sharpen": 0.0,
    "stabilize": false
  }},
  "clip_filters": {{
    "0": {{
      "needs_filter": false,
      "severity": "none",
      "reason_bg": "...",
      "brightness": 0.0,
      "contrast": 1.0,
      "saturation": 1.0,
      "gamma": 1.0,
      "color_temp_k": 6500,
      "denoise": false,
      "sharpen": 0.0,
      "stabilize": false
    }}
  }},
  "cuts": [
    {{
      "clip_index": 0,
      "start_sec": 0.5,
      "end_sec": 4.2,
      "speed": 1.0,
      "framing": "smart_crop",
      "crop_x_ratio": 0.5,
      "shot_label_bg": "Начален Hook • Екстериор",
      "reason_bg": "Изрязах първите 0.5s нестабилен старт, тук автомобилът е в перфектен фокус",
      "overlay_caption": "НОВО ПОПЪЛНЕНИЕ",
      "transition_out": "fade"
    }}
  ],
  "script": {{
    "hook_bg": "Първото грабващо изречение",
    "voiceover_text": "Пълният естествен български текст за озвучаване...",
    "on_screen_title": "КРАТКО ЗАГЛАВИЕ НА ЕКРАНА",
    "on_screen_subtitle": "Подзаглавие или цена/град",
    "social_caption_bg": "Готов пост за TikTok/Reels с емоджита и контакти",
    "hashtags": ["#isauto", "#isautovarna", "#варна", "#автомобили", "#българия"]
  }}
}}"""

    contents: List[Any] = [prompt]
    for clip in clips:
        if clip.contact_sheet_path and Path(clip.contact_sheet_path).exists():
            contents.append(f"Contact sheet за Клип {clip.clip_index + 1} ({clip.filename}, {clip.duration:.1f}s):")
            contents.append(
                types.Part.from_bytes(
                    data=Path(clip.contact_sheet_path).read_bytes(),
                    mime_type="image/jpeg",
                )
            )

    client = _get_gemini_client()
    primary_baseline = clips[0].baseline_filter

    if client is not None:
        try:
            data, model_used = _call_gemini_json(client, contents, temperature=0.35)
            global_filter = _sanitize_filter_plan(data.get("global_filter", {}), primary_baseline)

            raw_clip_filters = data.get("clip_filters") or {}
            clip_filters: Dict[int, FilterPlan] = {}
            for clip in clips:
                cf_raw = raw_clip_filters.get(str(clip.clip_index)) or raw_clip_filters.get(clip.clip_index)
                if isinstance(cf_raw, dict):
                    clip_filters[clip.clip_index] = _sanitize_filter_plan(cf_raw, clip.baseline_filter)
                elif len(clips) == 1:
                    clip_filters[clip.clip_index] = global_filter
                else:
                    clip_filters[clip.clip_index] = clip.baseline_filter

            cuts = _sanitize_cuts(data.get("cuts"), clips, clip_filters)
            sc = data.get("script") or {}
            detected_subject = str(data.get("detected_subject_bg") or settings.car_title or "Автомобил в кадър").strip()
            is_car_video = bool(data.get("is_car_video", True))

            default_vo = (
                f"Вижте отблизо {settings.car_title or detected_subject}! "
                f"Наличен в Автокъща ИС АУТО Варна — с гъвкав лизинг и възможност за оглед още днес. "
                f"Обадете се на 0899 266 666."
                if (is_auto_mode and is_car_video)
                else f"Вижте тези впечатляващи кадри — {detected_subject}. Запазете видеото и споделете в коментар!"
            )

            vo_text = str(sc.get("voiceover_text") or default_vo).strip()
            title_txt = str(sc.get("on_screen_title") or settings.car_title or detected_subject).strip()[:44]
            sub_txt = str(
                sc.get("on_screen_subtitle")
                or (leasing_info["price_badge_text"] if leasing_info.get("has_price") else (DEALER_NAME if is_auto_mode else ""))
            ).strip()[:52]

            hashtags = sc.get("hashtags")
            if not isinstance(hashtags, list) or not hashtags:
                hashtags = ["#isauto", "#isautovarna", "#варна", "#автокъща", "#автомобили"]
            hashtags = [h if str(h).startswith("#") else f"#{h}" for h in hashtags[:10]]

            script = ScriptPlan(
                detected_subject_bg=detected_subject,
                is_car_video=is_car_video,
                hook_bg=str(sc.get("hook_bg") or vo_text.split(".")[0]).strip(),
                voiceover_text=vo_text,
                on_screen_title=title_txt,
                on_screen_subtitle=sub_txt,
                social_caption_bg=str(
                    sc.get("social_caption_bg")
                    or f"🔥 {title_txt}\n📍 {settings.dealer_address}\n📞 {settings.dealer_phone}"
                ).strip(),
                hashtags=hashtags,
            )

            return EditPlan(
                project_id=project_id,
                clips=clips,
                global_filter=global_filter,
                cuts=cuts,
                script=script,
                settings=settings,
                leasing_info=leasing_info,
                ai_summary_bg=str(
                    data.get("ai_summary_bg")
                    or f"Анализирах {len(clips)} клип(а), изрязах {len(cuts)} най-силни сцени и оцених осветлението."
                ).strip(),
                model_used=model_used,
            )
        except Exception as exc:
            # Graceful deterministic fallback if API key quota or network temporarily fails
            fallback_note = f"(Резервен локален анализатор — Gemini временно недостъпен: {str(exc)[:100]})"
    else:
        fallback_note = "(Локален оптичен анализатор — липсва GEMINI_API_KEY)"

    cuts = _build_fallback_cuts(clips)
    title_fb = settings.car_title or "IS AUTO ВАРНА • ПРЕМИУМ ПРЕДЛОЖЕНИЕ"
    vo_fb = (
        f"Погледнете отблизо това предложение от Автокъща ИС АУТО Варна"
        + (f" — {settings.car_title}" if settings.car_title else "")
        + (f", на цена {leasing_info['price_badge_text']} или с гъвкав лизинг от {leasing_info['monthly_text']}" if leasing_info.get("has_price") else " с гъвкав лизинг и бързо одобрение")
        + ". Очакваме ви във Варна, Бизнес парк сграда Б6!"
    )
    script = ScriptPlan(
        detected_subject_bg=title_fb,
        is_car_video=is_auto_mode,
        hook_bg=vo_fb.split("!")[0],
        voiceover_text=vo_fb,
        on_screen_title=title_fb[:44],
        on_screen_subtitle=leasing_info["price_badge_text"] if leasing_info.get("has_price") else DEALER_NAME,
        social_caption_bg=f"🚗 {title_fb}\n📍 {settings.dealer_address}\n📞 {settings.dealer_phone}",
        hashtags=["#isauto", "#isautovarna", "#варна", "#автокъща", "#лизинг"],
    )
    return EditPlan(
        project_id=project_id,
        clips=clips,
        global_filter=primary_baseline,
        cuts=cuts,
        script=script,
        settings=settings,
        leasing_info=leasing_info,
        ai_summary_bg=f"Завършен локален оптичен анализ на {len(clips)} клип(а). {primary_baseline.reason_bg} {fallback_note}",
        model_used="optical-fallback",
    )


def refine_plan_with_chat(
    current_plan: EditPlan,
    instruction: str,
) -> Tuple[EditPlan, str]:
    """Apply natural-language user editing instructions (BG/EN) to an existing EditPlan."""
    client = _get_gemini_client()
    if client is None:
        raise RuntimeError("GEMINI_API_KEY не е конфигуриран за чат редакции.")

    # Compact plan snapshot (omit heavy frame arrays for fast token usage)
    plan_snapshot = {
        "clips_summary": [
            {
                "clip_index": c.clip_index,
                "filename": c.filename,
                "duration": c.duration,
                "orientation": c.orientation,
                "mean_luma": c.mean_luma,
            }
            for c in current_plan.clips
        ],
        "global_filter": current_plan.global_filter.model_dump(),
        "cuts": [cut.model_dump(exclude={"filter_override"}) for cut in current_plan.cuts],
        "script": current_plan.script.model_dump(),
        "settings": current_plan.settings.model_dump(),
    }

    prompt = f"""Ти си AI видео режисьор на IS AUTO Варна. Потребителят иска конкретна промяна по текущия монтажен план.

ТЕКУЩ ПЛАН:
{json.dumps(plan_snapshot, ensure_ascii=False)}

ИНСТРУКЦИЯ ОТ ПОТРЕБИТЕЛЯ:
"{instruction}"

ПРОМЕНИ САМО ТОВА, КОЕТО ПОТРЕБИТЕЛЯТ ПОИСКА, и запази всичко останало валидно:
- Ако иска по-светло/по-тъмно/без филтър/повече контраст/по-топло — обнови `global_filter` (и `needs_filter`, `reason_bg`).
- Ако иска различно изрязване, по-бързо темпо, различна продължителност или кадър — обнови `cuts` (спазвайки 0 <= start_sec < end_sec <= duration на съответния clip_index!).
- Ако иска различен текст, по-агресивен TikTok стил, добавена цена или детайли — обнови `script` (и ако споменава цена в евро, върни `new_price_eur`).
- Ако иска смяна на глас (`borislav`, `kalina`, `gemini_male`, `gemini_female`, `none`), субтитри или звук — обнови `settings_patch`.

Върни САМО валиден JSON:
{{
  "assistant_reply_bg": "Кратък, ясен отговор на български какво точно промених",
  "global_filter": {{ ... }},
  "cuts": [ ... ],
  "script": {{ ... }},
  "settings_patch": {{}}
}}"""

    data, model_used = _call_gemini_json(client, [prompt], temperature=0.3)

    new_settings = current_plan.settings.model_copy(deep=True)
    patch = data.get("settings_patch") or {}
    if isinstance(patch, dict):
        for field in (
            "voice",
            "subtitles_enabled",
            "branding_enabled",
            "outro_enabled",
            "keep_original_audio",
            "original_audio_volume",
            "price_eur",
            "car_title",
            "mode",
        ):
            if field in patch and patch[field] is not None:
                try:
                    setattr(new_settings, field, patch[field])
                except Exception:
                    pass

    new_global_filter = _sanitize_filter_plan(
        data.get("global_filter", current_plan.global_filter.model_dump()),
        current_plan.global_filter,
    )
    clip_filter_map = {c.clip_index: new_global_filter for c in current_plan.clips}
    new_cuts = _sanitize_cuts(data.get("cuts"), current_plan.clips, clip_filter_map)

    sc_raw = data.get("script") or current_plan.script.model_dump()
    new_script = ScriptPlan(
        detected_subject_bg=str(sc_raw.get("detected_subject_bg") or current_plan.script.detected_subject_bg),
        is_car_video=bool(sc_raw.get("is_car_video", current_plan.script.is_car_video)),
        hook_bg=str(sc_raw.get("hook_bg") or current_plan.script.hook_bg),
        voiceover_text=str(sc_raw.get("voiceover_text") or current_plan.script.voiceover_text),
        on_screen_title=str(sc_raw.get("on_screen_title") or current_plan.script.on_screen_title)[:44],
        on_screen_subtitle=str(sc_raw.get("on_screen_subtitle") or current_plan.script.on_screen_subtitle)[:52],
        social_caption_bg=str(sc_raw.get("social_caption_bg") or current_plan.script.social_caption_bg),
        hashtags=list(sc_raw.get("hashtags") or current_plan.script.hashtags),
    )

    new_leasing = calculate_is_auto_leasing(new_settings.price_eur, new_settings.vat_mode)
    reply = str(data.get("assistant_reply_bg") or "Готово — обнових плана според твоите инструкции!").strip()

    updated = EditPlan(
        project_id=current_plan.project_id,
        clips=current_plan.clips,
        global_filter=new_global_filter,
        cuts=new_cuts,
        script=new_script,
        settings=new_settings,
        leasing_info=new_leasing,
        ai_summary_bg=reply,
        model_used=model_used,
    )
    return updated, reply
