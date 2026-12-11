"""Configuration, branding defaults, and IS AUTO Varna leasing calculator."""

from __future__ import annotations

import os
from pathlib import Path
from typing import Any, Dict

BASE_DIR = Path(__file__).resolve().parent.parent
ASSETS_DIR = BASE_DIR / "assets"
FONTS_DIR = ASSETS_DIR / "fonts"
STATIC_DIR = BASE_DIR / "static"

WORK_DIR = Path(os.environ.get("IS_AUTO_WORK_DIR", "/tmp/is_auto_video_studio"))
WORK_DIR.mkdir(parents=True, exist_ok=True)

FONT_BOLD = FONTS_DIR / "Montserrat-ExtraBold.ttf"
FONT_SEMIBOLD = FONTS_DIR / "Montserrat-SemiBold.ttf"

# Official IS AUTO Varna dealership branding
DEALER_NAME = "IS AUTO Варна"
DEALER_SHORT = "IS AUTO"
DEALER_CITY = "Варна"
DEALER_ADDRESS = "Варна, Бизнес парк сграда Б6"
DEALER_PHONE = "0899 266 666"
DEALER_WEBSITE = "isautovarna.mobile.bg"

# Video render target specs (TikTok / Instagram Reels / YouTube Shorts)
TARGET_WIDTH = 1080
TARGET_HEIGHT = 1920
TARGET_FPS = 30
MAX_UPLOAD_MB = 350

# Gemini multimodal model priority list (verified live)
GEMINI_VISION_MODELS = [
    "gemini-3.8-flash",
    "gemini-3.5-flash",
    "gemini-3.5-flash-lite",
    "gemini-4-hydrogen",
]

GEMINI_TTS_MODELS = [
    "gemini-3.8-flash-tts",
    "gemini-3.1-flash-tts-preview",
    "gemini-2.5-flash-preview-tts",
]

# Safe visual clamp bounds for color grading so videos never look over-processed
FILTER_BOUNDS = {
    "brightness": (-0.16, 0.16),
    "contrast": (0.86, 1.30),
    "saturation": (0.82, 1.32),
    "gamma": (0.80, 1.32),
    "color_temp_k": (4800, 8600),
    "sharpen": (0.0, 0.75),
}

# Official IS AUTO Varna leasing parameters (60 months, 20% down payment, 15% APR)
LEASING_DOWN_PAYMENT_PCT = 0.20
LEASING_TERM_MONTHS = 60
LEASING_ANNUAL_INTEREST = 0.15


def format_eur_int(amount: float) -> str:
    """Format integer euro amount with Bulgarian thin-space thousands separator."""
    rounded = int(round(amount))
    return f"{rounded:,}".replace(",", " ")


def calculate_is_auto_leasing(
    price_eur: float | None,
    vat_mode: str = "standard",
) -> Dict[str, Any]:
    """Calculate official IS AUTO Varna leasing terms matching is-auto-varna-studio."""
    if not price_eur or price_eur <= 0:
        return {
            "has_price": False,
            "price_badge_text": "",
            "down_payment_text": "",
            "monthly_text": "",
            "vat_label": "",
            "summary_bg": "Гъвкав лизинг с бързо одобрение и възможност за бартер.",
        }

    gross_price = price_eur * 1.20 if vat_mode == "excl_vat" else price_eur
    down_payment = gross_price * LEASING_DOWN_PAYMENT_PCT
    principal = max(0.0, gross_price - down_payment)
    monthly_rate = LEASING_ANNUAL_INTEREST / 12.0
    n = LEASING_TERM_MONTHS
    if monthly_rate > 0:
        monthly = principal * monthly_rate / (1.0 - (1.0 + monthly_rate) ** (-n))
    else:
        monthly = principal / n

    raw_fmt = format_eur_int(price_eur)
    down_fmt = format_eur_int(down_payment)
    monthly_fmt = format_eur_int(monthly)

    if vat_mode == "excl_vat":
        price_badge = f"{raw_fmt} € БЕЗ ДДС"
        vat_label = "без ДДС"
    elif vat_mode == "incl_vat":
        price_badge = f"{raw_fmt} € С ДДС"
        vat_label = "с ДДС"
    else:
        price_badge = f"{raw_fmt} €"
        vat_label = ""

    return {
        "has_price": True,
        "raw_price_eur": round(price_eur, 2),
        "gross_price_eur": round(gross_price, 2),
        "down_payment_eur": int(round(down_payment)),
        "monthly_eur": int(round(monthly)),
        "price_badge_text": price_badge,
        "down_payment_text": f"{down_fmt} €",
        "monthly_text": f"{monthly_fmt} €/мес.",
        "vat_label": vat_label,
        "summary_bg": (
            f"Цена {price_badge} | Лизинг 60 мес.: "
            f"20% първоначална ({down_fmt} €) и около {monthly_fmt} € на месец."
        ),
    }


def clamp_filter_value(name: str, value: float | int) -> float | int:
    lo, hi = FILTER_BOUNDS[name]
    clamped = max(lo, min(hi, value))
    return int(round(clamped)) if name == "color_temp_k" else round(float(clamped), 3)
