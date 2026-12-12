#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
EdgeTTS Studio Audio & Word-Boundary Timing Generator (ported from islamicreelsupdated)
Synthesizes speech with Microsoft Edge Neural TTS (bg-BG-BorislavNeural / bg-BG-KalinaNeural)
and outputs studio audio + millisecond-precise WordBoundary timestamps.
"""

import argparse
import asyncio
import json
import os
import edge_tts


async def synthesize(
    text_file: str,
    voice: str,
    rate: str,
    pitch: str,
    mp3_file: str,
    json_file: str | None = None,
):
    with open(text_file, "r", encoding="utf-8") as f:
        text = f.read().strip()

    if not text:
        raise ValueError("Empty input text")

    last_err: Exception | None = None
    for attempt in range(4):
        try:
            comm = edge_tts.Communicate(
                text,
                voice,
                rate=rate,
                pitch=pitch,
                boundary="WordBoundary",
                connect_timeout=12,
                receive_timeout=30,
            )

            words = []
            with open(mp3_file, "wb") as f_audio:
                async for chunk in comm.stream():
                    chunk_type = chunk.get("type")
                    if chunk_type == "audio":
                        f_audio.write(chunk["data"])
                    elif chunk_type == "WordBoundary":
                        start = round(chunk["offset"] / 1e7, 3)
                        dur = round(chunk["duration"] / 1e7, 3)
                        end = round(start + dur, 3)
                        raw_word = chunk.get("text", "").strip()
                        if raw_word:
                            words.append(
                                {
                                    "word": raw_word,
                                    "start": start,
                                    "end": end,
                                }
                            )

            if os.path.exists(mp3_file) and os.path.getsize(mp3_file) > 500:
                if json_file:
                    with open(json_file, "w", encoding="utf-8") as f_json:
                        json.dump(words, f_json, ensure_ascii=False)
                return
            raise RuntimeError("Empty audio buffer received from EdgeTTS")
        except Exception as err:
            last_err = err
            if attempt < 3:
                await asyncio.sleep(0.9 * (attempt + 1))

    if last_err:
        raise last_err


def main():
    parser = argparse.ArgumentParser(description="EdgeTTS Studio Bulgarian Generator")
    parser.add_argument("--text-file", required=True, help="Input UTF-8 text file path")
    parser.add_argument("--voice", default="bg-BG-BorislavNeural", help="Neural voice ID")
    parser.add_argument("--rate", default="-5%", help="Speech rate adjustment")
    parser.add_argument("--pitch", default="-2Hz", help="Speech pitch adjustment")
    parser.add_argument("--write-media", required=True, help="Output MP3 file path")
    parser.add_argument("--write-json", default="", help="Optional output JSON timestamps path")

    args = parser.parse_args()
    asyncio.run(
        synthesize(
            args.text_file,
            args.voice,
            args.rate,
            args.pitch,
            args.write_media,
            args.write_json or None,
        )
    )


if __name__ == "__main__":
    main()
