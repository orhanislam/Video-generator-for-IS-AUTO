#!/usr/bin/env bash
set -euo pipefail

FILE="${1:?Използване: bash scripts/audit-mp4.sh <path/to/video.mp4> [out_dir]}"
if [[ ! -f "$FILE" ]]; then
  echo "❌ Файлът не съществува: $FILE" >&2
  exit 1
fi

OUT_DIR="${2:-./tmp_qa_audit_$(date +%Y%m%d_%H%M%S)}"
mkdir -p "$OUT_DIR"

echo "═══════════════════════════════════════════════════════════════"
echo " 🏆 IS AUTO MAX-QUALITY MP4 AUDIT: $FILE"
echo "═══════════════════════════════════════════════════════════════"

echo "1) Видео & Аудио спецификации (Таргет: 1080x1920, 60/1, yuv420p, bf=0, AAC 48kHz 256k):"
ffprobe -v error -show_entries \
  format=duration,size,bit_rate:stream=codec_type,codec_name,profile,level,width,height,pix_fmt,avg_frame_rate,r_frame_rate,has_b_frames,sample_rate,channels,bit_rate,duration \
  -of json "$FILE" | jq '
    (first(.streams[] | select(.codec_type=="video")) // null) as $v |
    (first(.streams[] | select(.codec_type=="audio")) // null) as $a |
    {
      duration_sec: (.format.duration | tonumber | . * 1000 | round / 1000),
      size_mb: ((.format.size | tonumber) / 1048576 * 100 | round / 100),
      total_mbps: ((.format.bit_rate | tonumber) / 1000000 * 100 | round / 100),
      av_drift_sec: (if ($v != null and $a != null) then (((($v.duration // "0" | tonumber) - ($a.duration // "0" | tonumber)) | fabs) * 1000 | round / 1000) else null end),
      video: (if $v != null then {
        codec_name: $v.codec_name, profile: $v.profile, level: $v.level,
        width: $v.width, height: $v.height, pix_fmt: $v.pix_fmt,
        avg_frame_rate: $v.avg_frame_rate, r_frame_rate: $v.r_frame_rate,
        has_b_frames: $v.has_b_frames,
        duration_sec: (($v.duration // "0" | tonumber) * 1000 | round / 1000),
        video_mbps: (($v.bit_rate // "0" | tonumber) / 1000000 * 100 | round / 100)
      } else null end),
      audio: (if $a != null then {
        codec_name: $a.codec_name, sample_rate: $a.sample_rate, channels: $a.channels,
        duration_sec: (($a.duration // "0" | tonumber) * 1000 | round / 1000),
        audio_kbps: (($a.bit_rate // "0" | tonumber) / 1000 | round)
      } else null end)
    }'

echo ""
echo "2) Проверка за ЧЕРНИ КАДРИ (blackdetect, > 0.05s) — Таргет: 0 попадения:"
BLACK_HITS="$(ffmpeg -v info -i "$FILE" -vf "blackdetect=d=0.05:pix_th=0.08" -an -f null - 2>&1 | grep "blackdetect" || true)"
if [[ -z "$BLACK_HITS" ]]; then
  echo "   ✔ 0 черни кадъра!"
else
  echo "$BLACK_HITS"
fi

echo ""
echo "3) Проверка за ЗАМРЪЗНАЛИ КАДРИ (freezedetect, > 0.12s) — Таргет: 0 (освен Outro):"
FREEZE_HITS="$(ffmpeg -v info -i "$FILE" -vf "freezedetect=n=-50dB:d=0.12" -an -f null - 2>&1 | grep "freezedetect" || true)"
if [[ -z "$FREEZE_HITS" ]]; then
  echo "   ✔ 0 замръзнали сегмента!"
else
  echo "$FREEZE_HITS"
fi

echo ""
echo "4) Проверка за АУДИО СИЛА & КЛИПИНГ (ebur128 — Таргет: -14 LUFS, True Peak <= -1.0 dBTP):"
ffmpeg -v info -i "$FILE" -vn -af "ebur128=peak=true" -f null - 2>&1 \
  | grep -E "I:|LRA:|Peak:|Threshold:" | tail -n 8 || true

echo ""
echo "5) Измерване на остатъчно треперене (vidstabdetect -> $OUT_DIR/stab.trf):"
ffmpeg -v error -i "$FILE" -an \
  -vf "vidstabdetect=shakiness=10:accuracy=15:stepsize=4:result='$OUT_DIR/stab.trf'" \
  -f null -
echo "   ✔ .trf записан в $OUT_DIR/stab.trf"

echo ""
echo "6) Генериране на визуален Contact Sheet (1 кадър на секунда) + TikTok Safe-Zone мрежа:"
ffmpeg -y -v error -i "$FILE" \
  -vf "fps=1,drawbox=x=0:y=0:w=1080:h=240:color=red@0.25:t=fill,drawbox=x=0:y=1290:w=1080:h=630:color=red@0.25:t=fill,drawbox=x=830:y=640:w=250:h=650:color=red@0.25:t=fill,scale=270:480,tile=5x3" \
  -frames:v 1 "$OUT_DIR/contact_sheet_safezone.png"
echo "   ✔ Записано в $OUT_DIR/contact_sheet_safezone.png"
