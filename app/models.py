"""Pydantic schemas for video telemetry, AI filter analysis, cuts, script, and jobs."""

from __future__ import annotations

from typing import Any, Dict, List, Literal, Optional
from pydantic import BaseModel, Field


class FrameTelemetry(BaseModel):
    t: float
    luma: float
    contrast: float
    saturation: float
    sharpness: float
    motion: float
    is_usable: bool = True
    frame_file: Optional[str] = None


class FilterPlan(BaseModel):
    needs_filter: bool = False
    severity: Literal["none", "subtle", "moderate", "strong"] = "none"
    reason_bg: str = "Осветлението и цветовете са добре балансирани — не е необходим филтър."
    applied_tags: List[str] = Field(default_factory=lambda: ["Натурална картина"])
    brightness: float = 0.0
    contrast: float = 1.0
    saturation: float = 1.0
    gamma: float = 1.0
    color_temp_k: int = 6500
    denoise: bool = False
    sharpen: float = 0.0
    stabilize: bool = False
    hdr_tonemap: bool = False


class ClipMetrics(BaseModel):
    clip_id: str
    clip_index: int
    filename: str
    file_path: str
    width: int
    height: int
    display_width: int
    display_height: int
    rotation: int = 0
    fps: float
    duration: float
    has_audio: bool
    mean_audio_db: Optional[float] = None
    codec: str = ""
    pix_fmt: str = ""
    is_hdr: bool = False
    orientation: Literal["vertical", "horizontal", "square"] = "vertical"

    # Real optical telemetry from OpenCV / NumPy
    mean_luma: float
    p5_luma: float
    p50_luma: float
    p95_luma: float
    shadow_clip_pct: float
    highlight_clip_pct: float
    std_luma: float
    dynamic_range: float
    mean_saturation: float
    warmth_bias: float  # + warm/yellow, - cool/blue
    sharpness_score: float
    shake_score: float
    subject_center_x: float = 0.5
    subject_width_ratio: float = 0.5

    recommended_framing: Literal["smart_crop", "blur_bg"] = "smart_crop"
    baseline_filter: FilterPlan
    frames: List[FrameTelemetry] = Field(default_factory=list)
    contact_sheet_path: Optional[str] = None
    hero_frame_path: Optional[str] = None
    hero_frame_url: Optional[str] = None


class CutSegment(BaseModel):
    clip_index: int
    clip_id: str
    start_sec: float
    end_sec: float
    speed: float = 1.0
    framing: Literal["smart_crop", "blur_bg"] = "smart_crop"
    crop_x_ratio: float = 0.5
    shot_label_bg: str = "Кадър"
    reason_bg: str = ""
    overlay_caption: Optional[str] = None
    transition_out: Literal["cut", "fade", "smoothleft", "wipeleft"] = "fade"
    filter_override: Optional[FilterPlan] = None


class ScriptPlan(BaseModel):
    detected_subject_bg: str
    is_car_video: bool = True
    hook_bg: str
    voiceover_text: str
    on_screen_title: str
    on_screen_subtitle: str = ""
    social_caption_bg: str
    hashtags: List[str] = Field(default_factory=list)


class RenderSettings(BaseModel):
    mode: Literal["is_auto", "universal"] = "is_auto"
    voice: Literal["borislav", "kalina", "gemini_male", "gemini_female", "none"] = "borislav"
    subtitles_enabled: bool = True
    branding_enabled: bool = True
    outro_enabled: bool = True
    keep_original_audio: bool = True
    original_audio_volume: float = 0.22
    target_duration_sec: Optional[float] = None
    car_title: Optional[str] = None
    price_eur: Optional[float] = None
    vat_mode: Literal["standard", "incl_vat", "excl_vat"] = "standard"
    user_prompt: Optional[str] = None
    dealer_phone: str = "0899 266 666"
    dealer_address: str = "Варна, Бизнес парк сграда Б6"


class EditPlan(BaseModel):
    project_id: str
    clips: List[ClipMetrics]
    global_filter: FilterPlan
    cuts: List[CutSegment]
    script: ScriptPlan
    settings: RenderSettings
    leasing_info: Dict[str, Any] = Field(default_factory=dict)
    ai_summary_bg: str = ""
    model_used: str = ""


class ChatEditRequest(BaseModel):
    project_id: str
    instruction: str
    current_plan: EditPlan


class RenderRequest(BaseModel):
    project_id: str
    plan: EditPlan


class JobStatus(BaseModel):
    job_id: str
    project_id: str
    stage: Literal[
        "queued",
        "analyzing_telemetry",
        "analyzing_ai",
        "generating_voice",
        "rendering_clips",
        "compositing",
        "done",
        "error",
    ] = "queued"
    progress: int = 0
    message_bg: str = "Подготовка..."
    logs: List[str] = Field(default_factory=list)
    plan: Optional[EditPlan] = None
    output_video_url: Optional[str] = None
    output_video_path: Optional[str] = None
    before_after_url: Optional[str] = None
    output_duration_sec: Optional[float] = None
    output_size_mb: Optional[float] = None
    tts_engine_used: Optional[str] = None
    error: Optional[str] = None
