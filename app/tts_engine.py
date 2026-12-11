"""Multi-tier Bulgarian Neural TTS engine & millisecond-synced ASS subtitle generator.

Tier 1: Microsoft Edge Neural TTS (bg-BG-BorislavNeural / bg-BG-KalinaNeural) with real WordBoundary timings.
Tier 2: Google Gemini Native Audio TTS (gemini-3.8-flash-tts / gemini-2.5-flash-preview-tts).
Tier 3: gTTS Bulgarian fallback (guarantees voiceover never fails).
"""

from __future__ import annotations

import asyncio
import base64
import io
import math
import os
import re
import subprocess
import wave
from dataclasses import dataclass
from pathlib import Path
from typing import List, Tuple

import edge_tts
from google import genai
from google.genai import types
from gtts import gTTS

from app.config import GEMINI_TTS_MODELS, TARGET_HEIGHT, TARGET_WIDTH


@dataclass
class WordTiming:
    text: str
    start_sec: float
    end_sec: float


def _prepare_spoken_bg(text: str) -> str:
    """Normalize abbreviations and symbols for natural Bulgarian TTS pronunciation."""
    s = text.strip()
    s = re.sub(r"\bIS\s*AUTO\b", "ИС АУТО", s, flags=re.IGNORECASE)
    s = re.sub(r"€", " евро", s)
    s = re.sub(r"\bк\.с\.", "конски сили", s, flags=re.IGNORECASE)
    s = re.sub(r"\bкм\b", "километра", s, flags=re.IGNORECASE)
    s = re.sub(r"\bмес\.", "месеца", s, flags=re.IGNORECASE)
    s = re.sub(r"\bB6\b", "Б 6", s, flags=re.IGNORECASE)
    s = re.sub(r"\bБ6\b", "Б 6", s)
    s = re.sub(r"\s+", " ", s)
    return s.strip()


def _probe_audio_duration(audio_path: Path) -> float:
    res = subprocess.run(
        [
            "ffprobe",
            "-v", "quiet",
            "-show_entries", "format=duration",
            "-of", "default=noprint_wrappers=1:nokey=1",
            str(audio_path),
        ],
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        timeout=20,
    )
    try:
        return max(0.5, float(res.stdout.strip()))
    except ValueError:
        return 5.0


def _proportional_word_timings(text: str, total_duration: float) -> List[WordTiming]:
    words = [w for w in re.split(r"\s+", text.strip()) if w]
    if not words:
        return []
    weights = [max(2.0, len(re.sub(r"[^\wА-Яа-я0-9]", "", w))) + (3.5 if w.endswith((".", "!", "?", "—")) else (1.5 if w.endswith(",") else 0.0)) for w in words]
    total_w = sum(weights)
    usable_dur = max(0.5, total_duration - 0.12)
    cur = 0.06
    timings: List[WordTiming] = []
    for w, wt in zip(words, weights):
        dur = usable_dur * (wt / total_w)
        timings.append(WordTiming(text=w, start_sec=round(cur, 3), end_sec=round(cur + dur, 3)))
        cur += dur
    return timings


async def _synthesize_edge_async(text: str, voice_id: str, out_mp3: Path) -> Tuple[float, List[WordTiming]]:
    spoken = _prepare_spoken_bg(text)
    comm = edge_tts.Communicate(
        spoken,
        voice_id,
        rate="+5%",
        pitch="-1Hz",
        boundary="WordBoundary",
    )
    timings: List[WordTiming] = []
    with out_mp3.open("wb") as f:
        async for chunk in comm.stream():
            ctype = chunk.get("type")
            if ctype == "audio":
                f.write(chunk["data"])
            elif ctype == "WordBoundary":
                start_s = chunk["offset"] / 10_000_000.0
                dur_s = chunk["duration"] / 10_000_000.0
                word = str(chunk.get("text") or "").strip()
                if word:
                    timings.append(
                        WordTiming(
                            text=word,
                            start_sec=round(start_s, 3),
                            end_sec=round(start_s + max(dur_s, 0.08), 3),
                        )
                    )
    if not out_mp3.exists() or out_mp3.stat().st_size < 1000:
        raise RuntimeError("Edge-TTS не генерира валиден аудио файл.")
    dur = _probe_audio_duration(out_mp3)
    if len(timings) < 2:
        timings = _proportional_word_timings(text, dur)
    return dur, timings


def _synthesize_gemini_tts(text: str, female: bool, out_wav: Path) -> Tuple[float, List[WordTiming], str]:
    api_key = os.environ.get("GEMINI_API_KEY", "").strip()
    if not api_key:
        raise RuntimeError("Липсва GEMINI_API_KEY за Gemini TTS.")

    client = genai.Client(api_key=api_key)
    spoken = _prepare_spoken_bg(text)
    voice_name = "Aoede" if female else "Charon"
    prompt = (
        "Прочети следния рекламен текст на чист, естествен, уверен български език "
        "с динамичен темп за TikTok/Reels реклама (без да добавяш излишни думи):\n\n"
        f"{spoken}"
    )

    last_err = None
    for model_name in GEMINI_TTS_MODELS:
        try:
            resp = client.models.generate_content(
                model=model_name,
                contents=prompt,
                config=types.GenerateContentConfig(
                    response_modalities=["AUDIO"],
                    speech_config=types.SpeechConfig(
                        voice_config=types.VoiceConfig(
                            prebuilt_voice_config=types.PrebuiltVoiceConfig(
                                voice_name=voice_name
                            )
                        )
                    ),
                ),
            )
            pcm_bytes = None
            for cand in getattr(resp, "candidates", []) or []:
                content = getattr(cand, "content", None)
                for part in getattr(content, "parts", []) or []:
                    inline = getattr(part, "inline_data", None)
                    if inline and inline.data:
                        pcm_bytes = inline.data if isinstance(inline.data, bytes) else base64.b64decode(inline.data)
                        break
                if pcm_bytes:
                    break
            if not pcm_bytes or len(pcm_bytes) < 1000:
                continue

            # Wrap raw 24kHz 16-bit mono PCM into WAV if not already RIFF
            if pcm_bytes[:4] == b"RIFF":
                out_wav.write_bytes(pcm_bytes)
            else:
                buf = io.BytesIO()
                with wave.open(buf, "wb") as wf:
                    wf.setnchannels(1)
                    wf.setsampwidth(2)
                    wf.setframerate(24000)
                    wf.writeframes(pcm_bytes)
                out_wav.write_bytes(buf.getvalue())

            dur = _probe_audio_duration(out_wav)
            timings = _proportional_word_timings(text, dur)
            return dur, timings, f"Gemini TTS ({model_name} • {voice_name})"
        except Exception as exc:
            last_err = exc
            continue
    raise RuntimeError(f"Gemini TTS неуспешен: {last_err}")


def _synthesize_gtts(text: str, out_mp3: Path) -> Tuple[float, List[WordTiming]]:
    spoken = _prepare_spoken_bg(text)
    tts = gTTS(text=spoken, lang="bg", slow=False)
    tts.save(str(out_mp3))
    dur = _probe_audio_duration(out_mp3)
    return dur, _proportional_word_timings(text, dur)


def synthesize_voiceover(
    text: str,
    voice_choice: str,
    out_dir: Path,
) -> Tuple[Path, float, List[WordTiming], str]:
    """Synthesize Bulgarian voiceover with automatic fallback across Edge-TTS -> Gemini TTS -> gTTS."""
    out_dir.mkdir(parents=True, exist_ok=True)
    clean_text = text.strip()
    if not clean_text:
        raise ValueError("Празен текст за озвучаване.")

    # Helper to safely run async edge_tts even when called inside an event loop threadpool
    def _run_edge(voice_id: str) -> Tuple[Path, float, List[WordTiming], str]:
        mp3_path = out_dir / "voiceover.mp3"
        dur, timings = asyncio.run(_synthesize_edge_async(clean_text, voice_id, mp3_path))
        label = "Калина Neural (Edge-TTS)" if "Kalina" in voice_id else "Борислав Neural (Edge-TTS)"
        return mp3_path, dur, timings, label

    if voice_choice in ("gemini_male", "gemini_female"):
        wav_path = out_dir / "voiceover.wav"
        try:
            dur, timings, label = _synthesize_gemini_tts(
                clean_text, female=(voice_choice == "gemini_female"), out_wav=wav_path
            )
            return wav_path, dur, timings, label
        except Exception:
            # Fallback to Edge Neural Bulgarian
            fallback_voice = "bg-BG-KalinaNeural" if voice_choice == "gemini_female" else "bg-BG-BorislavNeural"
            try:
                return _run_edge(fallback_voice)
            except Exception:
                mp3_path = out_dir / "voiceover_gtts.mp3"
                dur, timings = _synthesize_gtts(clean_text, mp3_path)
                return mp3_path, dur, timings, "Google TTS (резервен)"

    # Default: Edge Neural Bulgarian (Borislav / Kalina) -> Gemini TTS -> gTTS
    edge_voice = "bg-BG-KalinaNeural" if voice_choice == "kalina" else "bg-BG-BorislavNeural"
    try:
        return _run_edge(edge_voice)
    except Exception:
        wav_path = out_dir / "voiceover_gemini.wav"
        try:
            dur, timings, label = _synthesize_gemini_tts(
                clean_text, female=(voice_choice == "kalina"), out_wav=wav_path
            )
            return wav_path, dur, timings, label
        except Exception:
            mp3_path = out_dir / "voiceover_gtts.mp3"
            dur, timings = _synthesize_gtts(clean_text, mp3_path)
            return mp3_path, dur, timings, "Google TTS (резервен)"


def _format_ass_time(sec: float) -> str:
    sec = max(0.0, sec)
    h = int(sec // 3600)
    m = int((sec % 3600) // 60)
    s = int(sec % 60)
    cs = int(round((sec - math.floor(sec)) * 100))
    if cs >= 100:
        cs = 99
    return f"{h}:{m:02d}:{s:02d}.{cs:02d}"


def _escape_ass(text: str) -> str:
    return text.replace("\\", "\\\\").replace("{", "\\{").replace("}", "\\}")


def generate_ass_subtitles(
    timings: List[WordTiming],
    out_ass_path: Path,
    max_words_per_cue: int = 3,
    max_chars_per_cue: int = 24,
) -> Path:
    """Create crisp, social-media kinetic ASS subtitles positioned in the 9:16 TikTok/Reels safe zone."""
    header = f"""[Script Info]
ScriptType: v4.00+
PlayResX: {TARGET_WIDTH}
PlayResY: {TARGET_HEIGHT}
WrapStyle: 2
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: ReelSub,Montserrat ExtraBold,64,&H00FFFFFF,&H002626DC,&H000A0A0E,&HA0000000,-1,0,0,0,100,100,1.2,0,1,4.5,2.5,2,64,64,335,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
"""
    cues: List[Tuple[float, float, List[WordTiming]]] = []
    buf: List[WordTiming] = []

    for wt in timings:
        projected = " ".join([b.text for b in buf] + [wt.text])
        pause_gap = (wt.start_sec - buf[-1].end_sec) if buf else 0.0
        should_flush = (
            len(buf) >= max_words_per_cue
            or (buf and len(projected) > max_chars_per_cue)
            or (buf and pause_gap >= 0.22)
        )
        if should_flush and buf:
            cues.append((buf[0].start_sec, buf[-1].end_sec, buf))
            buf = []
        buf.append(wt)
        if wt.text.endswith((".", "!", "?", "—")):
            cues.append((buf[0].start_sec, buf[-1].end_sec, buf))
            buf = []
    if buf:
        cues.append((buf[0].start_sec, buf[-1].end_sec, buf))

    lines: List[str] = []
    for idx, (c_start, c_end, words) in enumerate(cues):
        c_end = max(c_start + 0.24, c_end)
        if idx + 1 < len(cues):
            next_start = cues[idx + 1][0]
            if 0 < next_start - c_end < 0.22:
                c_end = next_start - 0.02
            elif c_end >= next_start:
                c_end = max(c_start + 0.12, next_start - 0.02)

        # Highlight numbers / prices / IS AUTO in crisp crimson/amber accent
        rendered_parts = []
        for w in words:
            clean_w = _escape_ass(w.text.upper())
            if re.search(r"\d|€|ЕВРО|ЛИЗИНГ|АУТО|ВАРНА", clean_w):
                rendered_parts.append(r"{\c&H003CE6FF&}" + clean_w + r"{\c&H00FFFFFF&}")
            else:
                rendered_parts.append(clean_w)

        cue_text = r"{\fad(70,50)}" + " ".join(rendered_parts)
        lines.append(
            f"Dialogue: 0,{_format_ass_time(c_start)},{_format_ass_time(c_end)},ReelSub,,0,0,0,,{cue_text}"
        )

    out_ass_path.write_text(header + "\n".join(lines) + "\n", encoding="utf-8")
    return out_ass_path
