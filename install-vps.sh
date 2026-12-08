#!/usr/bin/env bash
set -euo pipefail

echo "=========================================================="
echo " IS AUTO Варна — Автоматична инсталация за Linux Сървър"
echo " (CloudShare VM / Clouding.io / Oracle Free VPS / Ubuntu)"
echo "=========================================================="

export DEBIAN_FRONTEND=noninteractive

echo "[1/5] Инсталиране на FFmpeg, Python edge-tts (BorislavNeural), шрифтове и пакети..."
sudo apt-get update -qq
sudo apt-get install -y -qq curl git ffmpeg python3 python3-pip fonts-roboto fonts-dejavu-core ca-certificates tzdata
sudo pip3 install --break-system-packages -q edge-tts || pip3 install --user -q edge-tts
sudo timedatectl set-timezone Europe/Sofia 2>/dev/null || true

if ! command -v node >/dev/null 2>&1 || [ "$(node -v | cut -d. -f1 | tr -d 'v')" -lt 20 ]; then
  echo "[2/5] Инсталиране на Node.js 22 LTS..."
  curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
  sudo apt-get install -y -qq nodejs
else
  echo "[2/5] Node.js е вече наличен: $(node -v)"
fi

echo "[3/5] Инсталиране на PM2 процес мениджър за 24/7 Автопилот..."
sudo npm install -g pm2 --no-audit --no-fund

echo "[4/5] Инсталиране на зависимостите и компилиране на Уеб Студиото..."
npm install --no-audit --no-fund
npm run build

PORT_TO_USE="${PORT:-80}"
if [ "$PORT_TO_USE" -lt 1024 ] && [ "$(id -u)" -ne 0 ]; then
  PORT_TO_USE=3030
fi

echo "[5/5] Стартиране на IS AUTO Студио и Автопилот чрез PM2 на порт ${PORT_TO_USE}..."
pm2 delete is-auto-studio 2>/dev/null || true
PORT="${PORT_TO_USE}" NODE_ENV=production TZ=Europe/Sofia pm2 start npm --name "is-auto-studio" -- start
pm2 save

PUBLIC_IP="$(curl -4 -s --max-time 4 https://ifconfig.me || hostname -I | awk '{print $1}')"
echo "=========================================================="
echo " ГОТОВО! Студиото работи на: http://${PUBLIC_IP}:${PORT_TO_USE}"
echo " Healthcheck за keep-alive:  http://${PUBLIC_IP}:${PORT_TO_USE}/api/health"
echo "=========================================================="
