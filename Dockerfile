FROM node:22-bookworm-slim

ENV DEBIAN_FRONTEND=noninteractive
ENV TZ=Europe/Sofia
ENV NODE_ENV=production
ENV PORT=7860
ENV HF_HOME=/app/data/hf-cache
ENV TRANSFORMERS_CACHE=/app/data/hf-cache

RUN apt-get update && apt-get install -y --no-install-recommends \
    curl \
    ffmpeg \
    python3 \
    python3-pip \
    fonts-roboto \
    fonts-dejavu-core \
    ca-certificates \
    tzdata \
  && pip3 install --break-system-packages --no-cache-dir edge-tts yt-dlp \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund

COPY . .
RUN npm run build

# Ensure /app/data (including OmniASR Neural CTC model cache) is writable for both root and non-root containers (e.g. Hugging Face Spaces UID 1000, Render, Fly.io)
RUN mkdir -p /app/data/cache/photos /app/data/renders /app/data/hf-cache && chmod -R 777 /app/data

EXPOSE 7860 3030

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 7860) + '/api/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["npm", "start"]
