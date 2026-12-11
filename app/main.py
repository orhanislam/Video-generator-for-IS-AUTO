"""FastAPI web server for IS AUTO Varna AI Video Director & Studio."""

from __future__ import annotations

import os
import re
import subprocess
import time
from pathlib import Path
from typing import List, Optional

from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, HTMLResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from app.ai_director import refine_plan_with_chat
from app.config import (
    DEALER_ADDRESS,
    DEALER_PHONE,
    MAX_UPLOAD_MB,
    STATIC_DIR,
    calculate_is_auto_leasing,
)
from app.jobs import job_manager
from app.models import ChatEditRequest, FilterPlan, RenderRequest, RenderSettings
from app.renderer import render_before_after_preview

app = FastAPI(
    title="IS AUTO Варна — AI Видео Режисьор & Студио",
    version="1.0.0",
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)

if STATIC_DIR.exists():
    app.mount("/static", StaticFiles(directory=str(STATIC_DIR)), name="static")

ALLOWED_VIDEO_EXTS = {".mp4", ".mov", ".m4v", ".webm", ".mkv", ".avi", ".3gp", ".mts", ".ts"}


def _safe_filename(name: str, idx: int) -> str:
    stem = Path(name or f"video_{idx}").stem
    ext = Path(name or ".mp4").suffix.lower()
    if ext not in ALLOWED_VIDEO_EXTS:
        ext = ".mp4"
    clean_stem = re.sub(r"[^A-Za-z0-9_\-]+", "_", stem).strip("_") or f"clip_{idx}"
    return f"clip_{idx:02d}_{clean_stem[:40]}{ext}"


@app.get("/", response_class=HTMLResponse)
def serve_index() -> HTMLResponse:
    index_file = STATIC_DIR / "index.html"
    if not index_file.exists():
        return HTMLResponse("<h1>IS AUTO AI Video Studio</h1><p>UI is building...</p>")
    return HTMLResponse(index_file.read_text(encoding="utf-8"))


@app.get("/api/health")
def health_check() -> dict:
    ffmpeg_ver = "unknown"
    try:
        out = subprocess.check_output(["ffmpeg", "-version"], text=True, timeout=5)
        ffmpeg_ver = out.splitlines()[0] if out else "ok"
    except Exception:
        ffmpeg_ver = "missing"
    return {
        "ok": True,
        "ffmpeg": ffmpeg_ver,
        "gemini_configured": bool(os.environ.get("GEMINI_API_KEY", "").strip()),
        "dealer_phone": DEALER_PHONE,
        "dealer_address": DEALER_ADDRESS,
    }


@app.get("/api/leasing")
def leasing_preview(price_eur: float = 0, vat_mode: str = "standard") -> dict:
    return calculate_is_auto_leasing(price_eur if price_eur > 0 else None, vat_mode)


@app.post("/api/upload-and-process")
async def upload_and_process(
    files: List[UploadFile] = File(...),
    mode: str = Form("is_auto"),
    voice: str = Form("borislav"),
    auto_render: bool = Form(True),
    subtitles_enabled: bool = Form(True),
    branding_enabled: bool = Form(True),
    outro_enabled: bool = Form(True),
    keep_original_audio: bool = Form(True),
    original_audio_volume: float = Form(0.22),
    car_title: Optional[str] = Form(None),
    price_eur: Optional[str] = Form(None),
    vat_mode: str = Form("standard"),
    user_prompt: Optional[str] = Form(None),
    dealer_phone: str = Form(DEALER_PHONE),
    dealer_address: str = Form(DEALER_ADDRESS),
) -> dict:
    if not files:
        raise HTTPException(status_code=400, detail="Моля, качи поне един видео файл.")

    project_id, pdir = job_manager.new_project_dir()
    upload_dir = pdir / "uploads"
    upload_dir.mkdir(parents=True, exist_ok=True)

    saved_paths: List[Path] = []
    max_bytes = MAX_UPLOAD_MB * 1024 * 1024

    for idx, uf in enumerate(files):
        fname = _safe_filename(uf.filename or f"video_{idx}.mp4", idx)
        dest = upload_dir / fname
        total_written = 0
        with dest.open("wb") as out_f:
            while True:
                chunk = await uf.read(1024 * 1024)
                if not chunk:
                    break
                total_written += len(chunk)
                if total_written > max_bytes:
                    out_f.close()
                    dest.unlink(missing_ok=True)
                    raise HTTPException(
                        status_code=413,
                        detail=f"Файлът {uf.filename} надвишава лимита от {MAX_UPLOAD_MB} MB.",
                    )
                out_f.write(chunk)
        if total_written < 1000:
            raise HTTPException(status_code=400, detail=f"Файлът {uf.filename} е празен или повреден.")
        saved_paths.append(dest)

    parsed_price: Optional[float] = None
    if price_eur and price_eur.strip():
        cleaned = re.sub(r"[^\d.,]", "", price_eur).replace(",", ".")
        try:
            val = float(cleaned)
            if val > 0:
                parsed_price = val
        except ValueError:
            parsed_price = None

    valid_mode = mode if mode in ("is_auto", "universal") else "is_auto"
    valid_voice = voice if voice in ("borislav", "kalina", "gemini_male", "gemini_female", "none") else "borislav"
    valid_vat = vat_mode if vat_mode in ("standard", "incl_vat", "excl_vat") else "standard"

    settings = RenderSettings(
        mode=valid_mode,  # type: ignore[arg-type]
        voice=valid_voice,  # type: ignore[arg-type]
        subtitles_enabled=subtitles_enabled,
        branding_enabled=branding_enabled,
        outro_enabled=outro_enabled,
        keep_original_audio=keep_original_audio,
        original_audio_volume=max(0.0, min(0.85, original_audio_volume)),
        car_title=car_title.strip() if car_title and car_title.strip() else None,
        price_eur=parsed_price,
        vat_mode=valid_vat,  # type: ignore[arg-type]
        user_prompt=user_prompt.strip() if user_prompt and user_prompt.strip() else None,
        dealer_phone=dealer_phone.strip() or DEALER_PHONE,
        dealer_address=dealer_address.strip() or DEALER_ADDRESS,
    )

    job = job_manager.submit_analyze_job(
        project_id=project_id,
        file_paths=saved_paths,
        settings=settings,
        auto_render=auto_render,
    )
    return job.model_dump()


@app.get("/api/jobs/{job_id}")
def get_job_status(job_id: str) -> dict:
    job = job_manager.get_job(job_id)
    if not job:
        raise HTTPException(status_code=404, detail="Задачата не е намерена.")
    return job.model_dump()


@app.post("/api/render")
def start_render(req: RenderRequest) -> dict:
    try:
        job_manager.get_project_dir(req.project_id)
    except FileNotFoundError:
        raise HTTPException(status_code=404, detail="Проектът не е намерен (може да е изтекъл).")

    # Recompute leasing info cleanly in case user updated price in editor
    req.plan.leasing_info = calculate_is_auto_leasing(
        req.plan.settings.price_eur, req.plan.settings.vat_mode
    )
    job = job_manager.submit_render_job(req.project_id, req.plan)
    return job.model_dump()


class FilterPreviewRequest(BaseModel):
    project_id: str
    filter_plan: FilterPlan


@app.post("/api/preview-filter")
def preview_filter(req: FilterPreviewRequest) -> dict:
    try:
        pdir = job_manager.get_project_dir(req.project_id)
    except FileNotFoundError:
        raise HTTPException(status_code=404, detail="Проектът не е намерен.")

    hero = pdir / "clip_00_hero.jpg"
    if not hero.exists():
        raise HTTPException(status_code=404, detail="Липсва референтен кадър за преглед.")

    out_ba = pdir / "before_after.jpg"
    render_before_after_preview(hero, req.filter_plan, out_ba)
    return {"before_after_url": f"/api/files/{req.project_id}/before_after.jpg?t={int(time.time() * 1000)}"}


@app.post("/api/chat-edit")
def chat_edit(req: ChatEditRequest) -> dict:
    if not req.instruction.strip():
        raise HTTPException(status_code=400, detail="Въведи инструкция за редакция.")
    try:
        pdir = job_manager.get_project_dir(req.project_id)
    except FileNotFoundError:
        raise HTTPException(status_code=404, detail="Проектът не е намерен.")

    try:
        updated_plan, reply = refine_plan_with_chat(req.current_plan, req.instruction)
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"AI редакцията не успя: {exc}")

    job_manager.save_plan(updated_plan)

    ba_url = None
    hero = pdir / "clip_00_hero.jpg"
    if hero.exists():
        out_ba = pdir / "before_after.jpg"
        render_before_after_preview(hero, updated_plan.global_filter, out_ba)
        ba_url = f"/api/files/{req.project_id}/before_after.jpg?t={int(time.time() * 1000)}"

    return {
        "plan": updated_plan.model_dump(),
        "assistant_reply_bg": reply,
        "before_after_url": ba_url,
    }


@app.get("/api/files/{project_id}/{filename}")
def serve_project_file(project_id: str, filename: str):
    try:
        pdir = job_manager.get_project_dir(project_id)
    except FileNotFoundError:
        raise HTTPException(status_code=404, detail="Проектът не е намерен.")

    # Strict filename sanitization to prevent path traversal
    safe_name = Path(filename).name
    target = (pdir / safe_name).resolve()
    if not str(target).startswith(str(pdir.resolve())) or not target.exists():
        raise HTTPException(status_code=404, detail="Файлът не е намерен.")

    ext = target.suffix.lower()
    if ext == ".mp4":
        return FileResponse(str(target), media_type="video/mp4", filename=safe_name)
    if ext in (".jpg", ".jpeg"):
        return FileResponse(str(target), media_type="image/jpeg")
    if ext == ".png":
        return FileResponse(str(target), media_type="image/png")
    return FileResponse(str(target), filename=safe_name)
