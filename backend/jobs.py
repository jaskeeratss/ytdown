"""Background job manager with real progress tracking and TTL cleanup."""

from __future__ import annotations

import queue
import shutil
import tempfile
import threading
import time
import uuid
from dataclasses import dataclass, field
from pathlib import Path

from .providers import MediaProviderError, ProviderConfig, execute_download_job
from .validators import ValidatedMediaUrl


@dataclass
class DownloadJob:
    """State record for a media download & conversion job."""

    job_id: str
    url: str
    target_format: str
    quality: str
    work_dir: Path
    video_quality: str = "balanced"
    audio_mode: str = "192kbps"
    status: str = "queued"
    progress: float = 0.0
    stage_progress: float = 0.0
    message: str = "Queued for processing..."
    downloaded_bytes: int | None = None
    total_bytes: int | None = None
    speed_bps: float | None = None
    eta_seconds: float | None = None
    file_path: Path | None = None
    file_name: str | None = None
    mime_type: str | None = None
    file_size: int | None = None
    error: str | None = None
    created_at: float = field(default_factory=time.time)
    updated_at: float = field(default_factory=time.time)
    subscribers: list[queue.Queue] = field(default_factory=list)

    def to_public_dict(self) -> dict:
        """Serialize job state safely without leaking internal server paths."""
        return {
            "job_id": self.job_id,
            "status": self.status,
            "progress": self.progress,
            "stage_progress": self.stage_progress,
            "message": self.message,
            "format": self.target_format,
            "quality": self.quality,
            "downloaded_bytes": self.downloaded_bytes,
            "total_bytes": self.total_bytes,
            "speed_bps": self.speed_bps,
            "eta_seconds": self.eta_seconds,
            "file_name": self.file_name,
            "file_size": self.file_size,
            "mime_type": self.mime_type,
            "error": self.error,
            "download_ready": self.status == "completed" and self.file_path is not None,
        }


class JobCapacityError(RuntimeError):
    """Raised when the server has reached its maximum concurrent job capacity."""


class JobManager:
    """Thread-safe coordinator for real media processing jobs."""

    def __init__(
        self,
        config: ProviderConfig,
        ttl_seconds: int = 1800,
        max_concurrent_jobs: int = 4,
    ) -> None:
        self.config = config
        self.ttl_seconds = ttl_seconds
        self.max_concurrent_jobs = max(1, max_concurrent_jobs)
        self.base_dir = Path(tempfile.gettempdir()) / "mediax_jobs"
        self.base_dir.mkdir(parents=True, exist_ok=True)
        self._jobs: dict[str, DownloadJob] = {}
        self._lock = threading.Lock()
        self._cleanup_orphaned_dirs()

    def _cleanup_orphaned_dirs(self) -> None:
        for child in self.base_dir.iterdir():
            if child.is_dir():
                shutil.rmtree(child, ignore_errors=True)

    def cleanup_expired(self) -> None:
        now = time.time()
        expired_ids: list[str] = []
        with self._lock:
            for job_id, job in self._jobs.items():
                if job.status in {"completed", "failed"} and (now - job.updated_at) > self.ttl_seconds:
                    expired_ids.append(job_id)

            for job_id in expired_ids:
                job = self._jobs.pop(job_id, None)
                if job and job.work_dir.exists():
                    shutil.rmtree(job.work_dir, ignore_errors=True)

    def create_job(
        self,
        *,
        validated: ValidatedMediaUrl,
        target_format: str,
        quality: str,
        video_quality: str = "balanced",
        audio_mode: str = "192kbps",
    ) -> DownloadJob:
        self.cleanup_expired()
        with self._lock:
            active_count = sum(
                1 for j in self._jobs.values() if j.status in {"queued", "downloading", "converting"}
            )
            if active_count >= self.max_concurrent_jobs:
                raise JobCapacityError(
                    "The processing queue is currently at capacity. Please try again in a moment."
                )

            job_id = uuid.uuid4().hex[:16]
            work_dir = self.base_dir / job_id
            work_dir.mkdir(parents=True, exist_ok=True)

            job = DownloadJob(
                job_id=job_id,
                url=validated.normalized_url,
                target_format=target_format,
                quality=quality,
                video_quality=video_quality,
                audio_mode=audio_mode,
                work_dir=work_dir,
            )
            self._jobs[job_id] = job

        worker = threading.Thread(
            target=self._run_job,
            args=(job, validated),
            daemon=True,
        )
        worker.start()
        return job

    def get_job(self, job_id: str) -> DownloadJob | None:
        with self._lock:
            return self._jobs.get(job_id)

    def subscribe(self, job_id: str) -> tuple[DownloadJob | None, queue.Queue]:
        q: queue.Queue = queue.Queue()
        with self._lock:
            job = self._jobs.get(job_id)
            if job is not None:
                q.put(job.to_public_dict())
                if job.status not in {"completed", "failed"}:
                    job.subscribers.append(q)
        return job, q

    def unsubscribe(self, job_id: str, q: queue.Queue) -> None:
        with self._lock:
            job = self._jobs.get(job_id)
            if job and q in job.subscribers:
                job.subscribers.remove(q)

    def _emit_update(self, job: DownloadJob, patch: dict) -> None:
        with self._lock:
            if "stage" in patch:
                job.status = patch["stage"]
            for key in (
                "progress",
                "stage_progress",
                "message",
                "downloaded_bytes",
                "total_bytes",
                "speed_bps",
                "eta_seconds",
                "error",
            ):
                if key in patch:
                    setattr(job, key, patch[key])
            job.updated_at = time.time()
            payload = job.to_public_dict()
            subscribers = list(job.subscribers)

        for sub in subscribers:
            sub.put(payload)

    def _run_job(self, job: DownloadJob, validated: ValidatedMediaUrl) -> None:
        try:
            final_path, file_name, mime_type = execute_download_job(
                validated=validated,
                target_format=job.target_format,
                quality=job.quality,
                video_quality=job.video_quality,
                audio_mode=job.audio_mode,
                work_dir=job.work_dir,
                config=self.config,
                on_progress=lambda patch: self._emit_update(job, patch),
            )
            file_size = final_path.stat().st_size
            with self._lock:
                job.file_path = final_path
                job.file_name = file_name
                job.mime_type = mime_type
                job.file_size = file_size
                job.status = "completed"
                job.progress = 100.0
                job.stage_progress = 100.0
                job.message = "Ready to download."
                job.updated_at = time.time()
                payload = job.to_public_dict()
                subscribers = list(job.subscribers)

            for sub in subscribers:
                sub.put(payload)
        except MediaProviderError as exc:
            self._emit_update(job, {
                "stage": "failed",
                "error": str(exc),
                "message": str(exc),
            })
        except Exception as exc:
            self._emit_update(job, {
                "stage": "failed",
                "error": f"Unexpected processing error: {exc}",
                "message": "Processing failed.",
            })
