#!/usr/bin/env bash
# IS AUTO Varna — 1-Click Google Colab NVIDIA T4 GPU 60 FPS Render Worker
# Launches the Node.js + FFmpeg h264_nvenc 60 FPS server on Google Colab GPU,
# exposes a free HTTPS Cloudflare Tunnel (`https://*.trycloudflare.com`),
# and optionally auto-registers the live GPU URL to `cloud-renders-vault/gpu-worker.json`
# so iPhone Safari connects to the T4 GPU automatically without copy-pasting URLs!

set -euo pipefail

REPO_SLUG="${GITHUB_REPO_SLUG:-orhanislam/Video-generator-for-IS-AUTO}"
PORT="${PORT:-3030}"

echo "=================================================================="
echo "⚡ IS AUTO ВАРНА — GOOGLE COLAB NVIDIA GPU 60 FPS RENDER SERVER ⚡"
echo "=================================================================="

if command -v nvidia-smi >/dev/null 2>&1; then
  echo "🟢 Открито NVIDIA GPU:"
  nvidia-smi --query-gpu=name,memory.total,driver_version --format=csv,noheader || true
else
  echo "⚠️ ВНИМАНИЕ: Не е открито NVIDIA GPU! В Google Colab изберете:"
  echo "   Runtime -> Change runtime type -> Hardware accelerator: T4 GPU"
fi

echo "📦 Инсталиране на FFmpeg, кирилски шрифтове, Edge-TTS, Node.js 22, RIFE AI Slow-Mo и Cloudflare Tunnel..."
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq ffmpeg fonts-roboto fonts-dejavu-core curl ca-certificates python3-pip libvulkan1 unzip >/dev/null
pip3 install --quiet --break-system-packages edge-tts 2>/dev/null || pip3 install --quiet edge-tts

# Optional MIT RIFE AI 2x Optical-Flow Frame Interpolation on NVIDIA GPU (non-fatal if offline)
if command -v nvidia-smi >/dev/null 2>&1 && [ ! -x /opt/rife-ncnn-vulkan/rife-ncnn-vulkan ]; then
  echo "🎬 Инсталиране на RIFE AI 2× Slow-Mo (rife-ncnn-vulkan / rife-v4.6) за NVIDIA GPU..."
  if curl -fsSL "https://github.com/nihui/rife-ncnn-vulkan/releases/download/20221029/rife-ncnn-vulkan-20221029-ubuntu.zip" \
    -o /tmp/rife-ubuntu.zip 2>/dev/null; then
    mkdir -p /opt/rife-ncnn-vulkan
    unzip -oq /tmp/rife-ubuntu.zip -d /tmp/rife-extract 2>/dev/null || true
    if [ -d /tmp/rife-extract/rife-ncnn-vulkan-20221029-ubuntu ]; then
      cp -rf /tmp/rife-extract/rife-ncnn-vulkan-20221029-ubuntu/* /opt/rife-ncnn-vulkan/
      chmod +x /opt/rife-ncnn-vulkan/rife-ncnn-vulkan || true
      echo "✅ RIFE AI 2× Slow-Mo (rife-v4.6) е активен на GPU!"
    fi
    rm -rf /tmp/rife-ubuntu.zip /tmp/rife-extract
  fi
fi

# Ensure Node.js >= 20 (install Node 22 if missing or older)
NEED_NODE=1
if command -v node >/dev/null 2>&1; then
  NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)"
  if [ "${NODE_MAJOR:-0}" -ge 20 ]; then
    NEED_NODE=0
  fi
fi
if [ "$NEED_NODE" -eq 1 ]; then
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash - >/dev/null
  apt-get install -y -qq nodejs >/dev/null
fi

if ! command -v cloudflared >/dev/null 2>&1; then
  curl -fsSL https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-amd64 \
    -o /usr/local/bin/cloudflared
  chmod +x /usr/local/bin/cloudflared
fi

echo "🔧 Инсталиране на пакетите на IS AUTO Studio..."
npm install --no-audit --no-fund --loglevel=error
npm run build

echo "🚀 Стартиране на 60 FPS NVENC GPU рендер сървъра на порт ${PORT}..."
NODE_ENV=production PORT="${PORT}" nohup npm start >/tmp/isauto-gpu-server.log 2>&1 &
SERVER_PID=$!

HEALTH_OK=0
for _ in $(seq 1 30); do
  if curl -fsS "http://127.0.0.1:${PORT}/api/health" >/tmp/isauto-health.json 2>/dev/null; then
    HEALTH_OK=1
    break
  fi
  sleep 1
done

if [ "$HEALTH_OK" -ne 1 ]; then
  echo "❌ Сървърът на порт ${PORT} не отговори на /api/health за 30 секунди. Лог:"
  tail -n 60 /tmp/isauto-gpu-server.log || true
  kill "$SERVER_PID" 2>/dev/null || true
  exit 1
fi

echo "🔍 Статус на рендер двигателя:"
cat /tmp/isauto-health.json || true
echo ""

rm -f /tmp/cloudflared-isauto.log
nohup cloudflared tunnel --no-autoupdate --url "http://127.0.0.1:${PORT}" >/tmp/cloudflared-isauto.log 2>&1 &
TUNNEL_PID=$!

TUNNEL_URL=""
for _ in $(seq 1 40); do
  TUNNEL_URL="$(grep -oE 'https://[a-zA-Z0-9-]+\.trycloudflare\.com' /tmp/cloudflared-isauto.log | head -n 1 || true)"
  if [ -n "$TUNNEL_URL" ]; then
    break
  fi
  sleep 1
done

if [ -z "$TUNNEL_URL" ]; then
  echo "❌ Неуспешно отваряне на Cloudflare HTTPS тунел. Лог:"
  cat /tmp/cloudflared-isauto.log || true
  kill "$TUNNEL_PID" "$SERVER_PID" 2>/dev/null || true
  exit 1
fi

# Optional Zero-Copy-Paste Auto-Discovery: publish live GPU tunnel URL to `cloud-renders-vault/gpu-worker.json`
if [ -n "${GITHUB_TOKEN:-}" ]; then
  echo "☁️ Автоматично свързване на Google Colab GPU със сайта (${REPO_SLUG})..."
  GPU_NAME_DETECTED="$(nvidia-smi --query-gpu=name --format=csv,noheader 2>/dev/null | head -n 1 || echo 'Google Colab GPU')"
  REPO_HTTPS_URL="https://github.com/${REPO_SLUG}.git"
  PUBLISHED_GPU=0
  for attempt in 1 2 3; do
    TMP_VAULT="$(mktemp -d)"
    ASKPASS_SCRIPT="${TMP_VAULT}/git-askpass.sh"
    cat > "$ASKPASS_SCRIPT" <<'ASKPASS_EOF'
#!/bin/sh
case "$1" in
  *Username*) printf '%s\n' 'x-access-token' ;;
  *) printf '%s\n' "$GITHUB_TOKEN" ;;
esac
ASKPASS_EOF
    chmod 700 "$ASKPASS_SCRIPT"
    REMOTE_SHA=""
    if GIT_ASKPASS="$ASKPASS_SCRIPT" GIT_TERMINAL_PROMPT=0 git clone --branch cloud-renders-vault --single-branch --depth 1 \
      "$REPO_HTTPS_URL" "$TMP_VAULT/vault" 2>/dev/null; then
      REMOTE_SHA="$(git -C "$TMP_VAULT/vault" rev-parse HEAD 2>/dev/null || true)"
      rm -rf "$TMP_VAULT/vault/.git"
    else
      mkdir -p "$TMP_VAULT/vault"
    fi

    TUNNEL_URL="$TUNNEL_URL" GPU_NAME_DETECTED="$GPU_NAME_DETECTED" OUT_JSON="$TMP_VAULT/vault/gpu-worker.json" \
      node -e '
        const fs = require("fs");
        const payload = {
          url: process.env.TUNNEL_URL || "",
          gpuName: (process.env.GPU_NAME_DETECTED || "Google Colab GPU").trim(),
          fps: 60,
          updatedAt: Date.now(),
        };
        fs.writeFileSync(process.env.OUT_JSON, JSON.stringify(payload, null, 2) + "\n", "utf-8");
      '

    pushd "$TMP_VAULT/vault" >/dev/null
    git init -q
    git checkout -q --orphan cloud-renders-vault
    git config user.name "is-auto-colab-gpu[bot]"
    git config user.email "41898282+github-actions[bot]@users.noreply.github.com"
    git add -A
    git commit -q -m "chore(colab-gpu): register live T4 GPU worker tunnel" || true
    if [ -n "$REMOTE_SHA" ]; then
      if GIT_ASKPASS="$ASKPASS_SCRIPT" GIT_TERMINAL_PROMPT=0 git push --force-with-lease="refs/heads/cloud-renders-vault:${REMOTE_SHA}" "$REPO_HTTPS_URL" cloud-renders-vault:cloud-renders-vault >/dev/null 2>&1; then
        PUBLISHED_GPU=1
        popd >/dev/null
        rm -rf "$TMP_VAULT"
        break
      fi
    else
      if GIT_ASKPASS="$ASKPASS_SCRIPT" GIT_TERMINAL_PROMPT=0 git push "$REPO_HTTPS_URL" cloud-renders-vault:cloud-renders-vault >/dev/null 2>&1; then
        PUBLISHED_GPU=1
        popd >/dev/null
        rm -rf "$TMP_VAULT"
        break
      fi
    fi
    popd >/dev/null
    rm -rf "$TMP_VAULT"
    sleep 2
  done
  if [ "$PUBLISHED_GPU" = "1" ]; then
    echo "✅ АВТОМАТИЧНО СВЪРЗАН! Отворете сайта от iPhone — T4 GPU сървърът вече се засича автоматично!"
  else
    echo "⚠️ Автоматичната регистрация през GITHUB_TOKEN не успя — поставете линка по-долу ръчно в Настройки."
  fi
fi

echo ""
echo "=================================================================="
echo "✅ ГОТОВО! ВАШИЯТ GOOGLE COLAB 60 FPS GPU СЪРВЪР Е ОНЛАЙН:"
echo ""
echo "   🔗 Облачен GPU URL:  ${TUNNEL_URL}"
echo ""
echo "📱 Инструкция за iPhone:"
echo "   1. Ако сте въвели GITHUB_TOKEN по-горе — сайтът ВЕЧЕ е свързан автоматично!"
echo "   2. Или поставете ${TUNNEL_URL} в полето 'Облачен FFmpeg / Colab GPU Сървър URL' в Настройки."
echo "   3. След като натиснете Рендирай на iPhone (и стигне 20%), можете да затворите Safari!"
echo "   4. Когато затворите този Colab таб, сайтът автоматично превключва към 24/7 GitHub Облачния Рендер!"
echo "=================================================================="

trap 'kill "$TUNNEL_PID" "$SERVER_PID" 2>/dev/null || true' EXIT INT TERM
wait "$SERVER_PID"
