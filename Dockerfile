FROM python:3.12-slim-bookworm

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    IS_AUTO_WORK_DIR=/tmp/is_auto_video_studio

# Install full FFmpeg (libass, libvidstab, libx264, colortemperature, loudnorm) + system libs + fonts
RUN apt-get update && apt-get install -y --no-install-recommends \
    ffmpeg \
    libglib2.0-0 \
    libsm6 \
    libxext6 \
    libxrender1 \
    fontconfig \
    fonts-dejavu-core \
    fonts-noto-core \
    && rm -rf /var/lib/apt/lists/*

# Create non-root user required by Hugging Face Spaces (UID 1000)
RUN useradd -m -u 1000 user

WORKDIR /app

COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY --chown=user:user . .

# Register bundled Montserrat Cyrillic fonts with fontconfig for libass subtitles
RUN mkdir -p /usr/local/share/fonts/isauto \
    && cp /app/assets/fonts/*.ttf /usr/local/share/fonts/isauto/ \
    && fc-cache -fv

RUN mkdir -p /tmp/is_auto_video_studio && chown -R user:user /tmp/is_auto_video_studio

USER user

EXPOSE 7860

CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "7860", "--workers", "1"]
