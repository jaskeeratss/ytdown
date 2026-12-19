"""FastAPI server for MediaX authorised media retrieval and conversion."""

from __future__ import annotations

import asyncio
import json
import os
import queue
from typing import AsyncGenerator

from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, StreamingResponse
from pydantic import BaseModel, Field

from .formats import normalize_format
from .jobs import JobCapacityError, JobManager
from .providers import (
    MediaProviderError,
    ProviderConfig,
    analyze_media,
    resolve_ffmpeg_executable,
)
from .validators import UrlValidationError, validate_media_url


class AnalyzeRequest(BaseModel):
    url: str = Field(..., min_length=1, max_length=2048)
    authorized: bool = True


class DownloadRequest(BaseModel):
    url: str = Field(..., min_length=1, max_length=2048)
    format: str = Field(..., min_length=2, max_length=10)
    quality: str = Field(default="best", max_length=32)
    video_quality: str = Field(default="balanced", max_length=16)
    audio_mode: str = Field(default="192kbps", max_length=16)
    authorized: bool = True


def _parse_cors_origins(raw: str) -> list[str]:
    """Parse comma-separated CORS origins and strip trailing slashes."""
    cleaned = (raw or "").strip()
    if not cleaned or cleaned == "*":
        return ["*"]
    origins = [origin.strip().rstrip("/") for origin in cleaned.split(",") if origin.strip()]
    return origins or ["*"]


def create_app() -> FastAPI:
    """Create and configure the MediaX FastAPI application."""
    config = ProviderConfig.from_env()
    ttl_seconds = int(os.getenv("MEDIAX_JOB_TTL_SECONDS", "1800"))
    max_concurrent_jobs = int(os.getenv("MEDIAX_MAX_CONCURRENT_JOBS", "4"))
    job_manager = JobManager(
        config=config,
        ttl_seconds=ttl_seconds,
        max_concurrent_jobs=max_concurrent_jobs,
    )

    allow_origins = _parse_cors_origins(os.getenv("MEDIAX_CORS_ORIGINS", "*"))

    app = FastAPI(
        title="MediaX API",
        version="1.1.0",
        description="Authorised media metadata inspection, download, and transcoding backend.",
    )

    app.add_middleware(
        CORSMiddleware,
        allow_origins=allow_origins,
        allow_credentials=False,
        allow_methods=["GET", "POST", "OPTIONS"],
        allow_headers=["*"],
        expose_headers=["Content-Disposition", "Content-Length"],
    )

    @app.get("/api/health")
    def health() -> dict:
        ytdlp_ok = True
        try:
            import yt_dlp  # noqa: F401
        except ImportError:
            ytdlp_ok = False

        return {
            "status": "ok",
            "ffmpeg_available": resolve_ffmpeg_executable() is not None,
            "ytdlp_available": ytdlp_ok,
            "external_provider": bool(config.provider_url),
        }

    @app.post("/api/analyze")
    def analyze(payload: AnalyzeRequest) -> dict:
        if not payload.authorized:
            raise HTTPException(
                status_code=403,
                detail="Please confirm that you own or are authorised to download this media.",
            )

        try:
            validated = validate_media_url(
                payload.url,
                has_external_provider=bool(config.provider_url),
            )
            return analyze_media(validated, config)
        except UrlValidationError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc
        except MediaProviderError as exc:
            raise HTTPException(status_code=exc.status_code, detail=str(exc)) from exc

    @app.post("/api/download", status_code=202)
    def start_download(payload: DownloadRequest) -> dict:
        if not payload.authorized:
            raise HTTPException(
                status_code=403,
                detail="Please confirm that you own or are authorised to download this media.",
            )

        try:
            validated = validate_media_url(
                payload.url,
                has_external_provider=bool(config.provider_url),
            )
            fmt = normalize_format(payload.format)
        except (UrlValidationError, ValueError) as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc

        try:
            job = job_manager.create_job(
                validated=validated,
                target_format=fmt,
                quality=payload.quality,
                video_quality=payload.video_quality,
                audio_mode=payload.audio_mode,
            )
        except JobCapacityError as exc:
            raise HTTPException(status_code=429, detail=str(exc)) from exc
        return job.to_public_dict()

    @app.get("/api/jobs/{job_id}")
    def get_job_status(job_id: str) -> dict:
        job = job_manager.get_job(job_id)
        if not job:
            raise HTTPException(status_code=404, detail="Download job not found or expired.")
        return job.to_public_dict()

    @app.get("/api/jobs/{job_id}/events")
    async def stream_job_events(job_id: str) -> StreamingResponse:
        job, sub_queue = job_manager.subscribe(job_id)
        if not job:
            raise HTTPException(status_code=404, detail="Download job not found or expired.")

        async def event_stream() -> AsyncGenerator[str, None]:
            try:
                while True:
                    try:
                        payload = sub_queue.get_nowait()
                    except queue.Empty:
                        await asyncio.sleep(0.2)
                        yield ": keepalive\n\n"
                        continue

                    yield f"data: {json.dumps(payload)}\n\n"
                    if payload.get("status") in {"completed", "failed"}:
                        break
            finally:
                job_manager.unsubscribe(job_id, sub_queue)

        return StreamingResponse(
            event_stream(),
            media_type="text/event-stream",
            headers={
                "Cache-Control": "no-cache",
                "Connection": "keep-alive",
                "X-Accel-Buffering": "no",
            },
        )

    @app.get("/api/jobs/{job_id}/file")
    def download_job_file(job_id: str) -> FileResponse:
        job = job_manager.get_job(job_id)
        if not job:
            raise HTTPException(status_code=404, detail="Download job not found or expired.")
        if job.status == "failed":
            raise HTTPException(status_code=422, detail=job.error or "Job failed.")
        if job.status != "completed" or not job.file_path or not job.file_path.exists():
            raise HTTPException(status_code=409, detail="Media file is not ready yet.")

        return FileResponse(
            path=job.file_path,
            media_type=job.mime_type or "application/octet-stream",
            filename=job.file_name or job.file_path.name,
        )

    return app


app = create_app()

if __name__ == "__main__":
    import uvicorn

    host = os.getenv("MEDIAX_HOST", "0.0.0.0")
    port = int(os.getenv("PORT", os.getenv("MEDIAX_PORT", "8787")))
    uvicorn.run("backend.server:app", host=host, port=port, reload=False)
