"""Background job queue & workspace lifecycle manager for video analysis and rendering."""

from __future__ import annotations

import shutil
import threading
import time
import uuid
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Dict, List, Optional

from app.ai_director import create_edit_plan
from app.analyzer import analyze_video_clip
from app.config import WORK_DIR
from app.models import ClipMetrics, EditPlan, JobStatus, RenderSettings
from app.renderer import render_edit_plan


class StudioJobManager:
    def __init__(self, max_workers: int = 2) -> None:
        self._lock = threading.Lock()
        self._jobs: Dict[str, JobStatus] = {}
        self._plans: Dict[str, EditPlan] = {}
        self._executor = ThreadPoolExecutor(max_workers=max_workers)

    def new_project_dir(self, project_id: Optional[str] = None) -> tuple[str, Path]:
        pid = project_id or uuid.uuid4().hex[:12]
        pdir = WORK_DIR / pid
        pdir.mkdir(parents=True, exist_ok=True)
        self._cleanup_old_projects(max_keep=24)
        return pid, pdir

    def get_project_dir(self, project_id: str) -> Path:
        safe_id = "".join(ch for ch in project_id if ch.isalnum() or ch in ("-", "_"))
        pdir = WORK_DIR / safe_id
        if not pdir.exists():
            raise FileNotFoundError(f"Проектът {project_id} не е намерен.")
        return pdir

    def _cleanup_old_projects(self, max_keep: int = 24) -> None:
        try:
            dirs = [d for d in WORK_DIR.iterdir() if d.is_dir()]
            if len(dirs) <= max_keep:
                return
            dirs.sort(key=lambda d: d.stat().st_mtime)
            for old in dirs[:-max_keep]:
                shutil.rmtree(old, ignore_errors=True)
        except Exception:
            pass

    def get_job(self, job_id: str) -> Optional[JobStatus]:
        with self._lock:
            job = self._jobs.get(job_id)
            return job.model_copy(deep=True) if job else None

    def save_plan(self, plan: EditPlan) -> None:
        with self._lock:
            self._plans[plan.project_id] = plan.model_copy(deep=True)
        try:
            pdir = WORK_DIR / plan.project_id
            if pdir.exists():
                (pdir / "plan.json").write_text(plan.model_dump_json(indent=2), encoding="utf-8")
        except Exception:
            pass

    def get_plan(self, project_id: str) -> Optional[EditPlan]:
        with self._lock:
            if project_id in self._plans:
                return self._plans[project_id].model_copy(deep=True)
        pfile = WORK_DIR / project_id / "plan.json"
        if pfile.exists():
            plan = EditPlan.model_validate_json(pfile.read_text(encoding="utf-8"))
            with self._lock:
                self._plans[project_id] = plan
            return plan.model_copy(deep=True)
        return None

    def _update_job(
        self,
        job_id: str,
        *,
        stage: Optional[str] = None,
        progress: Optional[int] = None,
        message_bg: Optional[str] = None,
        log: Optional[str] = None,
        plan: Optional[EditPlan] = None,
        output_video_url: Optional[str] = None,
        output_video_path: Optional[str] = None,
        before_after_url: Optional[str] = None,
        output_duration_sec: Optional[float] = None,
        output_size_mb: Optional[float] = None,
        tts_engine_used: Optional[str] = None,
        error: Optional[str] = None,
    ) -> None:
        with self._lock:
            job = self._jobs.get(job_id)
            if not job:
                return
            if stage is not None:
                job.stage = stage  # type: ignore[assignment]
            if progress is not None:
                job.progress = progress
            if message_bg is not None:
                job.message_bg = message_bg
            if log:
                ts = time.strftime("%H:%M:%S")
                job.logs.append(f"[{ts}] {log}")
            if plan is not None:
                job.plan = plan
            if output_video_url is not None:
                job.output_video_url = output_video_url
            if output_video_path is not None:
                job.output_video_path = output_video_path
            if before_after_url is not None:
                job.before_after_url = before_after_url
            if output_duration_sec is not None:
                job.output_duration_sec = output_duration_sec
            if output_size_mb is not None:
                job.output_size_mb = output_size_mb
            if tts_engine_used is not None:
                job.tts_engine_used = tts_engine_used
            if error is not None:
                job.error = error

    def submit_analyze_job(
        self,
        project_id: str,
        file_paths: List[Path],
        settings: RenderSettings,
        auto_render: bool = False,
    ) -> JobStatus:
        job_id = f"job_{uuid.uuid4().hex[:10]}"
        status = JobStatus(
            job_id=job_id,
            project_id=project_id,
            stage="queued",
            progress=3,
            message_bg="Видеата са получени — стартирам оптичен и AI анализ...",
            logs=[f"[{time.strftime('%H:%M:%S')}] Качени {len(file_paths)} видео файл(а)."],
        )
        with self._lock:
            self._jobs[job_id] = status

        self._executor.submit(
            self._run_analyze_pipeline,
            job_id,
            project_id,
            file_paths,
            settings,
            auto_render,
        )
        return status.model_copy(deep=True)

    def submit_render_job(self, project_id: str, plan: EditPlan) -> JobStatus:
        job_id = f"ren_{uuid.uuid4().hex[:10]}"
        self.save_plan(plan)
        status = JobStatus(
            job_id=job_id,
            project_id=project_id,
            stage="queued",
            progress=10,
            message_bg="Стартирам професионален FFmpeg рендер...",
            plan=plan,
            logs=[f"[{time.strftime('%H:%M:%S')}] Стартиран рендер на {len(plan.cuts)} сцени."],
        )
        with self._lock:
            self._jobs[job_id] = status

        self._executor.submit(self._run_render_pipeline, job_id, project_id, plan)
        return status.model_copy(deep=True)

    def _run_analyze_pipeline(
        self,
        job_id: str,
        project_id: str,
        file_paths: List[Path],
        settings: RenderSettings,
        auto_render: bool,
    ) -> None:
        try:
            pdir = WORK_DIR / project_id
            clips: List[ClipMetrics] = []
            for idx, fp in enumerate(file_paths):
                pct = 8 + int((idx / max(len(file_paths), 1)) * 18)
                self._update_job(
                    job_id,
                    stage="analyzing_telemetry",
                    progress=pct,
                    message_bg=f"Анализирам осветеност, контраст, цветове и фокус на клип {idx + 1}/{len(file_paths)}...",
                    log=f"Технически и оптичен анализ на {fp.name}...",
                )
                metrics = analyze_video_clip(
                    file_path=fp,
                    clip_index=idx,
                    clip_id=f"clip_{idx}",
                    work_dir=pdir,
                )
                if metrics.hero_frame_path:
                    hero_name = Path(metrics.hero_frame_path).name
                    metrics.hero_frame_url = f"/api/files/{project_id}/{hero_name}"
                clips.append(metrics)

            self._update_job(
                job_id,
                stage="analyzing_ai",
                progress=30,
                message_bg="Gemini AI гледа кадрите, решава за филтрите, изрязването и пише българския сценарий...",
                log="Изпращам кадрите и телеметрията към Gemini AI режисьора...",
            )
            plan = create_edit_plan(project_id=project_id, clips=clips, settings=settings)
            self.save_plan(plan)

            # Generate immediate before/after filter preview image so UI shows it right away
            ba_url: Optional[str] = None
            if clips and clips[0].hero_frame_path:
                from app.renderer import render_before_after_preview

                ba_path = pdir / "before_after.jpg"
                render_before_after_preview(Path(clips[0].hero_frame_path), plan.global_filter, ba_path)
                ba_url = f"/api/files/{project_id}/before_after.jpg?t={int(time.time())}"

            verdict = "Нужен е филтър" if plan.global_filter.needs_filter else "Без нужда от филтър"
            self._update_job(
                job_id,
                progress=42 if auto_render else 100,
                stage="generating_voice" if auto_render else "done",
                plan=plan,
                before_after_url=ba_url,
                message_bg=(
                    "Анализът е готов — преминавам автоматично към озвучаване и монтаж..."
                    if auto_render
                    else "Анализът е готов! Прегледай решенията за филтри, изрязване и текст."
                ),
                log=f"AI анализ готов ({plan.model_used}): {verdict} • {len(plan.cuts)} сцени.",
            )

            if auto_render:
                self._run_render_pipeline(job_id, project_id, plan)
        except Exception as exc:
            self._update_job(
                job_id,
                stage="error",
                progress=100,
                message_bg=f"Грешка при обработката: {exc}",
                error=str(exc),
                log=f"ГРЕШКА: {exc}",
            )

    def _run_render_pipeline(self, job_id: str, project_id: str, plan: EditPlan) -> None:
        try:
            pdir = WORK_DIR / project_id
            out_name = f"IS_AUTO_Final_{int(time.time())}.mp4"
            out_mp4 = pdir / out_name

            def on_prog(stage: str, pct: int, msg: str) -> None:
                self._update_job(job_id, stage=stage, progress=pct, message_bg=msg, log=msg)

            res = render_edit_plan(plan=plan, work_dir=pdir, out_mp4=out_mp4, progress_cb=on_prog)
            ba_url = (
                f"/api/files/{project_id}/before_after.jpg?t={int(time.time())}"
                if res.get("before_after_path")
                else None
            )
            self._update_job(
                job_id,
                stage="done",
                progress=100,
                plan=plan,
                output_video_url=f"/api/files/{project_id}/{out_name}",
                output_video_path=res["output_video_path"],
                before_after_url=ba_url,
                output_duration_sec=res["duration_sec"],
                output_size_mb=res["size_mb"],
                tts_engine_used=res["tts_engine_used"],
                message_bg=f"Готово! Финалното видео ({res['duration_sec']}s, {res['size_mb']} MB) е готово за гледане и сваляне.",
            )
        except Exception as exc:
            self._update_job(
                job_id,
                stage="error",
                progress=100,
                message_bg=f"Грешка при рендер: {exc}",
                error=str(exc),
                log=f"ГРЕШКА РЕНДЕР: {exc}",
            )


job_manager = StudioJobManager(max_workers=2)
