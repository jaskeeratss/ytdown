"""Authorised media metadata inspection, download, and transcoding engine."""

from __future__ import annotations

import os
import re
import shutil
import subprocess
from dataclasses import dataclass
from pathlib import Path
from typing import Callable
from urllib.parse import unquote, urlparse

import httpx

from .formats import (
    AUDIO_FORMATS,
    FORMAT_SPECS,
    LOSSLESS_AUDIO_FORMATS,
    VIDEO_CRF_PRESETS,
    build_format_catalog,
    normalize_format,
)
from .validators import UrlValidationError, ValidatedMediaUrl, verify_public_hostname

ProgressCallback = Callable[[dict], None]


class MediaProviderError(RuntimeError):
    """Raised when media cannot be inspected, downloaded, or converted."""

    def __init__(self, message: str, status_code: int = 422) -> None:
        super().__init__(message)
        self.status_code = status_code


@dataclass(frozen=True)
class ProviderConfig:
    """Server-side configuration for media retrieval."""

    provider_url: str = ""
    provider_api_key: str = ""
    max_duration_seconds: int = 7200

    @classmethod
    def from_env(cls) -> "ProviderConfig":
        return cls(
            provider_url=os.getenv("MEDIAX_PROVIDER_URL", "").strip().rstrip("/"),
            provider_api_key=os.getenv("MEDIAX_PROVIDER_API_KEY", "").strip(),
            max_duration_seconds=int(os.getenv("MEDIAX_MAX_DURATION_SECONDS", "7200")),
        )


def resolve_ffmpeg_executable() -> str | None:
    """Locate ffmpeg on PATH or via imageio-ffmpeg."""
    system_ffmpeg = shutil.which("ffmpeg")
    if system_ffmpeg:
        return system_ffmpeg
    try:
        import imageio_ffmpeg  # type: ignore

        exe = imageio_ffmpeg.get_ffmpeg_exe()
        if exe and Path(exe).exists():
            return exe
    except Exception:
        return None
    return None


def _sanitize_filename(name: str, fallback: str = "mediax_download") -> str:
    """Create a filesystem-safe download filename."""
    cleaned = re.sub(r'[\\/:*?"<>|\x00-\x1f]+', "_", (name or "").strip())
    cleaned = re.sub(r"\s+", " ", cleaned).strip(" .")
    if not cleaned:
        return fallback
    return cleaned[:120]


def _translate_ytdlp_error(raw_msg: str) -> MediaProviderError:
    """Map yt-dlp errors into clear, honest user-facing messages."""
    lower = raw_msg.lower()
    if "drm" in lower or "widevine" in lower or "protected" in lower:
        return MediaProviderError(
            "This media is DRM-protected and cannot be downloaded.",
            status_code=403,
        )
    if any(tok in lower for tok in ("sign in", "login", "cookies", "members-only", "private video", "age")):
        return MediaProviderError(
            "This media requires authentication or is restricted by the platform and cannot be accessed.",
            status_code=403,
        )
    if any(tok in lower for tok in ("video unavailable", "not available", "404", "removed")):
        return MediaProviderError(
            "This media is unavailable or has been removed.",
            status_code=404,
        )
    if "unsupported url" in lower:
        return MediaProviderError("This URL is not supported.", status_code=422)
    return MediaProviderError(f"Could not process media source: {raw_msg}", status_code=422)


def _safe_redirect_hook(response: httpx.Response) -> None:
    """Validate every HTTP redirect target against SSRF rules before following."""
    if response.is_redirect:
        location = response.headers.get("location")
        if not location:
            return
        next_url = response.url.join(location)
        if next_url.scheme.lower() not in {"http", "https"} or not next_url.host:
            raise MediaProviderError("Redirect target uses an unsupported URL scheme.", status_code=422)
        try:
            verify_public_hostname(next_url.host)
        except UrlValidationError as exc:
            raise MediaProviderError(f"Redirect target blocked: {exc}", status_code=422) from exc


def _probe_direct_media_with_ffmpeg(url: str, ffmpeg_exe: str) -> dict:
    """Probe duration, resolution, and audio bitrate of a direct media URL using ffmpeg."""
    cmd = [ffmpeg_exe, "-hide_banner", "-i", url]
    try:
        proc = subprocess.run(cmd, capture_output=True, text=True, timeout=15)
        stderr = proc.stderr or ""
    except subprocess.TimeoutExpired:
        return {}

    duration_s = None
    dur_match = re.search(r"Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)", stderr)
    if dur_match:
        h, m, s = dur_match.groups()
        duration_s = int(h) * 3600 + int(m) * 60 + float(s)

    heights: set[int] = set()
    has_video = False
    for vid_match in re.finditer(r"Video:.*?,\s*(\d{2,5})x(\d{2,5})", stderr):
        has_video = True
        heights.add(int(vid_match.group(2)))

    has_audio = "Audio:" in stderr
    audio_abr = None
    aud_match = re.search(r"Audio:.*?(\d+)\s*kb/s", stderr)
    if aud_match:
        audio_abr = int(aud_match.group(1))

    return {
        "duration": duration_s,
        "has_video": has_video,
        "has_audio": has_audio,
        "heights": heights,
        "audio_abr": audio_abr,
    }


def _analyze_direct_url(validated: ValidatedMediaUrl, config: ProviderConfig) -> dict:
    """Inspect a direct authorised media file URL."""
    headers = {"User-Agent": "MediaX/1.0"}
    content_type = ""
    content_length = None

    try:
        with httpx.Client(
            follow_redirects=True,
            max_redirects=5,
            timeout=12.0,
            headers=headers,
            event_hooks={"response": [_safe_redirect_hook]},
        ) as client:
            resp = client.head(validated.normalized_url)
            if resp.status_code in (405, 403, 400):
                resp = client.get(validated.normalized_url, headers={**headers, "Range": "bytes=0-0"})
            if resp.status_code >= 400:
                raise MediaProviderError(
                    f"Source server returned HTTP {resp.status_code}.",
                    status_code=422,
                )
            content_type = (resp.headers.get("content-type") or "").split(";")[0].strip().lower()
            cl_header = resp.headers.get("content-length")
            if cl_header and cl_header.isdigit():
                content_length = int(cl_header)
    except MediaProviderError:
        raise
    except httpx.HTTPError as exc:
        raise MediaProviderError(f"Failed to reach media URL: {exc}", status_code=502) from exc

    if content_type.startswith("text/html") or content_type == "application/xhtml+xml":
        raise MediaProviderError(
            "URL points to a webpage rather than a supported media stream.",
            status_code=422,
        )

    parsed_path = unquote(urlparse(validated.normalized_url).path)
    ext = Path(parsed_path).suffix.lower().lstrip(".")
    title = Path(parsed_path).stem or "Authorised Media"

    ffmpeg_exe = resolve_ffmpeg_executable()
    probed = _probe_direct_media_with_ffmpeg(validated.normalized_url, ffmpeg_exe) if ffmpeg_exe else {}

    duration = probed.get("duration")
    if duration is not None and duration > config.max_duration_seconds:
        raise MediaProviderError(
            f"Media duration exceeds the server limit ({config.max_duration_seconds // 60} minutes).",
            status_code=422,
        )

    is_audio_ext = ext in {"mp3", "wav", "flac", "aac", "m4a", "ogg"}
    has_video = probed.get("has_video", not is_audio_ext)
    has_audio = probed.get("has_audio", True)
    heights = probed.get("heights") or ({720} if has_video else set())
    audio_abr = probed.get("audio_abr")

    catalog = build_format_catalog(
        has_video=has_video,
        has_audio=has_audio,
        available_heights=heights,
        max_audio_abr_kbps=audio_abr,
    )

    return {
        "source_type": "direct",
        "source_url": validated.normalized_url,
        "title": title,
        "author": urlparse(validated.normalized_url).hostname or "Direct Source",
        "duration": round(duration) if duration is not None else None,
        "thumbnail": None,
        "source_extension": ext.upper() if ext else None,
        "content_length": content_length,
        "formats": catalog,
        "engine_capabilities": {
            "ffmpeg_available": ffmpeg_exe is not None,
        },
    }


def _analyze_youtube_url(validated: ValidatedMediaUrl, config: ProviderConfig) -> dict:
    """Inspect a YouTube video using yt-dlp without bypassing DRM or auth."""
    try:
        import yt_dlp  # type: ignore
    except ImportError as exc:
        raise MediaProviderError(
            "YouTube extraction requires yt-dlp to be installed on the backend server.",
            status_code=503,
        ) from exc

    ydl_opts = {
        "quiet": True,
        "no_warnings": True,
        "skip_download": True,
        "noplaylist": True,
        "extract_flat": False,
    }

    try:
        with yt_dlp.YoutubeDL(ydl_opts) as ydl:
            info = ydl.extract_info(validated.normalized_url, download=False)
    except Exception as exc:
        raise _translate_ytdlp_error(str(exc)) from exc

    if not info:
        raise MediaProviderError("No media metadata could be retrieved for this URL.", status_code=422)

    if info.get("is_live"):
        raise MediaProviderError(
            "Active live streams cannot be downloaded while broadcasting.",
            status_code=422,
        )

    duration = info.get("duration")
    if duration is not None and duration > config.max_duration_seconds:
        raise MediaProviderError(
            f"Media duration exceeds the server limit ({config.max_duration_seconds // 60} minutes).",
            status_code=422,
        )

    raw_formats = info.get("formats") or []
    if any(fmt.get("has_drm") for fmt in raw_formats):
        raise MediaProviderError(
            "This media contains DRM-protected streams and cannot be downloaded.",
            status_code=403,
        )

    heights: set[int] = set()
    max_audio_abr: float = 0.0
    has_audio = False

    for fmt in raw_formats:
        vcodec = fmt.get("vcodec") or "none"
        acodec = fmt.get("acodec") or "none"
        height = fmt.get("height")
        if vcodec != "none" and isinstance(height, int) and height > 0:
            heights.add(height)
        if acodec != "none":
            has_audio = True
            abr = fmt.get("abr") or fmt.get("tbr") or 0
            if isinstance(abr, (int, float)) and abr > max_audio_abr:
                max_audio_abr = float(abr)

    if not heights and not has_audio:
        raise MediaProviderError("No downloadable audio or video streams were found.", status_code=422)

    catalog = build_format_catalog(
        has_video=bool(heights),
        has_audio=has_audio,
        available_heights=heights,
        max_audio_abr_kbps=int(round(max_audio_abr)) if max_audio_abr > 0 else None,
    )

    ffmpeg_exe = resolve_ffmpeg_executable()
    return {
        "source_type": "youtube",
        "source_url": validated.normalized_url,
        "video_id": validated.youtube_id,
        "title": info.get("title") or "Untitled Video",
        "author": info.get("uploader") or info.get("channel") or "YouTube Creator",
        "duration": int(duration) if duration is not None else None,
        "thumbnail": info.get("thumbnail"),
        "formats": catalog,
        "engine_capabilities": {
            "ffmpeg_available": ffmpeg_exe is not None,
        },
    }


def analyze_media(validated: ValidatedMediaUrl, config: ProviderConfig) -> dict:
    """Analyze media metadata through an external authorised provider or local engine."""
    if config.provider_url:
        headers = {"Content-Type": "application/json"}
        if config.provider_api_key:
            headers["Authorization"] = f"Bearer {config.provider_api_key}"
        try:
            with httpx.Client(timeout=20.0) as client:
                resp = client.post(
                    f"{config.provider_url}/analyze",
                    json={"url": validated.normalized_url},
                    headers=headers,
                )
            if resp.status_code >= 400:
                detail = resp.json().get("detail") if "application/json" in resp.headers.get("content-type", "") else resp.text
                raise MediaProviderError(detail or "Authorised provider rejected the URL.", status_code=resp.status_code)
            return resp.json()
        except httpx.HTTPError as exc:
            raise MediaProviderError(f"Authorised provider unreachable: {exc}", status_code=502) from exc

    if validated.source_type == "youtube":
        return _analyze_youtube_url(validated, config)
    if validated.source_type == "direct":
        return _analyze_direct_url(validated, config)

    raise MediaProviderError("Unsupported source type.", status_code=422)


def _parse_quality_height(quality: str) -> int | None:
    match = re.match(r"^(\d{3,4})p$", (quality or "").strip().lower())
    return int(match.group(1)) if match else None


def _parse_quality_bitrate(quality: str) -> int | None:
    match = re.match(r"^(\d{2,3})kbps$", (quality or "").strip().lower())
    return int(match.group(1)) if match else None


def _run_ffmpeg_with_progress(
    cmd: list[str],
    duration_seconds: float | None,
    on_progress: ProgressCallback,
    progress_start: float,
    progress_end: float,
) -> None:
    """Execute FFmpeg and emit real conversion progress parsed from -progress pipe:1."""
    proc = subprocess.Popen(
        cmd,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        bufsize=1,
    )

    assert proc.stdout is not None
    span = progress_end - progress_start
    for line in proc.stdout:
        line = line.strip()
        if line.startswith("out_time_us=") and duration_seconds and duration_seconds > 0:
            raw_us = line.split("=", 1)[1].strip()
            if raw_us.isdigit():
                ratio = min(1.0, max(0.0, (int(raw_us) / 1_000_000.0) / duration_seconds))
                on_progress({
                    "stage": "converting",
                    "progress": round(progress_start + ratio * span, 1),
                    "stage_progress": round(ratio * 100.0, 1),
                    "message": f"Converting media ({round(ratio * 100)}%)",
                })
        elif line == "progress=end":
            on_progress({
                "stage": "converting",
                "progress": round(progress_end, 1),
                "stage_progress": 100.0,
                "message": "Finalising media container...",
            })

    stderr_output = proc.stderr.read() if proc.stderr else ""
    return_code = proc.wait()
    if return_code != 0:
        tail = stderr_output.strip().splitlines()[-1] if stderr_output.strip() else "FFmpeg failed."
        raise MediaProviderError(f"Conversion failed: {tail}", status_code=500)


def _transcode_file(
    *,
    input_path: Path,
    output_path: Path,
    target_format: str,
    quality: str,
    video_quality: str,
    audio_mode: str,
    duration_seconds: float | None,
    ffmpeg_exe: str,
    on_progress: ProgressCallback,
    progress_start: float = 65.0,
    progress_end: float = 99.0,
) -> Path:
    """Transcode a downloaded media file into the requested audio or video format."""
    spec = FORMAT_SPECS[target_format]
    cmd = [ffmpeg_exe, "-y", "-hide_banner", "-loglevel", "error", "-progress", "pipe:1", "-i", str(input_path)]

    if spec.media_kind == "audio":
        cmd.append("-vn")
        if spec.audio_codec:
            cmd.extend(["-c:a", spec.audio_codec])
        if target_format not in LOSSLESS_AUDIO_FORMATS:
            bitrate = _parse_quality_bitrate(quality) or 192
            cmd.extend(["-b:a", f"{bitrate}k"])
        cmd.extend(spec.extra_args)
    else:
        target_height = _parse_quality_height(quality)
        default_video_opts = video_quality == "balanced" and audio_mode == "192kbps"
        if input_path.suffix.lower().lstrip(".") == spec.extension and target_height is None and default_video_opts:
            cmd.extend(["-c", "copy"])
        else:
            if target_height:
                cmd.extend(["-vf", f"scale=-2:'min({target_height},ih)'"])
            x264_crf, vp9_crf = VIDEO_CRF_PRESETS.get(video_quality, VIDEO_CRF_PRESETS["balanced"])
            if spec.video_codec:
                cmd.extend(["-c:v", spec.video_codec])
                if spec.video_codec == "libx264":
                    cmd.extend(["-preset", "veryfast", "-crf", x264_crf])
                elif spec.video_codec == "libvpx-vp9":
                    cmd.extend(["-crf", vp9_crf, "-b:v", "0", "-deadline", "realtime"])
            if audio_mode == "mute":
                cmd.append("-an")
            elif spec.audio_codec:
                aud_kbps = _parse_quality_bitrate(audio_mode) or 192
                cmd.extend(["-c:a", spec.audio_codec, "-b:a", f"{aud_kbps}k"])
            cmd.extend(spec.extra_args)

    cmd.append(str(output_path))
    on_progress({
        "stage": "converting",
        "progress": progress_start,
        "stage_progress": 0.0,
        "message": f"Converting to {target_format}...",
    })
    _run_ffmpeg_with_progress(cmd, duration_seconds, on_progress, progress_start, progress_end)

    if not output_path.exists() or output_path.stat().st_size == 0:
        raise MediaProviderError("Conversion produced an empty file.", status_code=500)
    return output_path


def _process_direct_job(
    *,
    validated: ValidatedMediaUrl,
    target_format: str,
    quality: str,
    video_quality: str,
    audio_mode: str,
    work_dir: Path,
    on_progress: ProgressCallback,
) -> tuple[Path, str, str]:
    """Download a direct authorised URL with real byte progress and convert if requested."""
    spec = FORMAT_SPECS[target_format]
    source_ext = Path(unquote(urlparse(validated.normalized_url).path)).suffix.lower() or ".bin"
    raw_path = work_dir / f"source{source_ext}"

    ffmpeg_exe = resolve_ffmpeg_executable()
    need_transcode = (
        source_ext.lstrip(".").upper() != target_format
        or (spec.media_kind == "video" and (_parse_quality_height(quality) is not None or video_quality != "balanced" or audio_mode != "192kbps"))
    )
    if need_transcode and not ffmpeg_exe:
        raise MediaProviderError(
            f"Converting media to {target_format} requires ffmpeg on the backend server.",
            status_code=503,
        )

    dl_weight = 65.0 if need_transcode else 99.0
    on_progress({
        "stage": "downloading",
        "progress": 0.0,
        "stage_progress": 0.0,
        "message": "Connecting to media source...",
    })

    downloaded = 0
    try:
        with httpx.Client(
            follow_redirects=True,
            max_redirects=5,
            timeout=60.0,
            headers={"User-Agent": "MediaX/1.0"},
            event_hooks={"response": [_safe_redirect_hook]},
        ) as client:
            with client.stream("GET", validated.normalized_url) as resp:
                if resp.status_code >= 400:
                    raise MediaProviderError(f"Download failed with HTTP {resp.status_code}.", status_code=422)
                total = int(resp.headers["content-length"]) if (resp.headers.get("content-length") or "").isdigit() else None
                with raw_path.open("wb") as handle:
                    for chunk in resp.iter_bytes(chunk_size=65536):
                        if not chunk:
                            continue
                        handle.write(chunk)
                        downloaded += len(chunk)
                        if total and total > 0:
                            pct = min(100.0, (downloaded / total) * 100.0)
                            on_progress({
                                "stage": "downloading",
                                "progress": round((pct / 100.0) * dl_weight, 1),
                                "stage_progress": round(pct, 1),
                                "downloaded_bytes": downloaded,
                                "total_bytes": total,
                                "message": f"Downloading ({round(pct)}%)",
                            })
                        else:
                            on_progress({
                                "stage": "downloading",
                                "progress": min(dl_weight * 0.8, 50.0),
                                "downloaded_bytes": downloaded,
                                "total_bytes": None,
                                "message": f"Downloading ({downloaded // 1024} KB)",
                            })
    except MediaProviderError:
        raise
    except httpx.HTTPError as exc:
        raise MediaProviderError(f"Download failed: {exc}", status_code=502) from exc

    if not raw_path.exists() or raw_path.stat().st_size == 0:
        raise MediaProviderError("Downloaded file is empty.", status_code=500)

    base_name = _sanitize_filename(Path(unquote(urlparse(validated.normalized_url).path)).stem or "mediax")
    final_name = f"{base_name}.{spec.extension}"
    final_path = work_dir / final_name

    if not need_transcode:
        raw_path.replace(final_path)
        return final_path, final_name, spec.mime_type

    assert ffmpeg_exe is not None
    probed = _probe_direct_media_with_ffmpeg(str(raw_path), ffmpeg_exe)
    _transcode_file(
        input_path=raw_path,
        output_path=final_path,
        target_format=target_format,
        quality=quality,
        video_quality=video_quality,
        audio_mode=audio_mode,
        duration_seconds=probed.get("duration"),
        ffmpeg_exe=ffmpeg_exe,
        on_progress=on_progress,
    )
    return final_path, final_name, spec.mime_type


def _process_youtube_job(
    *,
    validated: ValidatedMediaUrl,
    target_format: str,
    quality: str,
    video_quality: str,
    audio_mode: str,
    work_dir: Path,
    config: ProviderConfig,
    on_progress: ProgressCallback,
) -> tuple[Path, str, str]:
    """Download and optionally transcode a YouTube video using yt-dlp + ffmpeg."""
    try:
        import yt_dlp  # type: ignore
    except ImportError as exc:
        raise MediaProviderError(
            "YouTube download requires yt-dlp on the backend server.",
            status_code=503,
        ) from exc

    spec = FORMAT_SPECS[target_format]
    ffmpeg_exe = resolve_ffmpeg_executable()
    if not ffmpeg_exe:
        raise MediaProviderError(
            "FFmpeg is required on the backend server for media muxing and conversion.",
            status_code=503,
        )

    is_audio = target_format in AUDIO_FORMATS
    target_height = _parse_quality_height(quality)

    if is_audio:
        selector = "bestaudio/best"
    elif target_height:
        if target_format == "WEBM":
            selector = (
                f"bestvideo[height<={target_height}][ext=webm]+bestaudio[ext=webm]/"
                f"bestvideo[height<={target_height}]+bestaudio/best[height<={target_height}]/best"
            )
        else:
            selector = (
                f"bestvideo[height<={target_height}][ext=mp4]+bestaudio[ext=m4a]/"
                f"bestvideo[height<={target_height}]+bestaudio/best[height<={target_height}]/best"
            )
    else:
        selector = "bestvideo+bestaudio/best"

    def hook(data: dict) -> None:
        status = data.get("status")
        if status == "downloading":
            total = data.get("total_bytes") or data.get("total_bytes_estimate")
            downloaded = data.get("downloaded_bytes") or 0
            pct = (downloaded / total * 100.0) if total else 0.0
            overall = round(min(65.0, pct * 0.65), 1)
            on_progress({
                "stage": "downloading",
                "progress": overall,
                "stage_progress": round(pct, 1),
                "downloaded_bytes": downloaded,
                "total_bytes": total,
                "speed_bps": data.get("speed"),
                "eta_seconds": data.get("eta"),
                "message": f"Downloading source stream ({round(pct)}%)" if total else "Downloading source stream...",
            })
        elif status == "finished":
            on_progress({
                "stage": "downloading",
                "progress": 65.0,
                "stage_progress": 100.0,
                "message": "Source stream downloaded. Preparing output...",
            })

    ydl_opts = {
        "quiet": True,
        "no_warnings": True,
        "noplaylist": True,
        "format": selector,
        "ffmpeg_location": ffmpeg_exe,
        "outtmpl": str(work_dir / "source.%(ext)s"),
        "progress_hooks": [hook],
    }

    on_progress({
        "stage": "downloading",
        "progress": 1.0,
        "stage_progress": 0.0,
        "message": "Fetching authorised streams...",
    })

    try:
        with yt_dlp.YoutubeDL(ydl_opts) as ydl:
            info = ydl.extract_info(validated.normalized_url, download=True)
    except Exception as exc:
        raise _translate_ytdlp_error(str(exc)) from exc

    if not info:
        raise MediaProviderError("Failed to retrieve media stream.", status_code=422)

    duration = info.get("duration")
    if duration is not None and duration > config.max_duration_seconds:
        raise MediaProviderError("Media duration exceeds the server limit.", status_code=422)

    requested = info.get("requested_downloads") or []
    explicit_path = None
    if requested and isinstance(requested[0], dict) and requested[0].get("filepath"):
        candidate = Path(requested[0]["filepath"])
        if candidate.exists() and candidate.is_file():
            explicit_path = candidate

    if explicit_path is not None:
        source_path = explicit_path
    else:
        candidates = [
            p
            for p in work_dir.iterdir()
            if p.is_file() and p.name.startswith("source.") and not p.name.endswith(".part")
        ]
        if not candidates:
            raise MediaProviderError("Source download did not produce a file.", status_code=500)
        source_path = max(candidates, key=lambda p: p.stat().st_size)

    safe_title = _sanitize_filename(info.get("title") or "mediax_video")
    final_name = f"{safe_title}.{spec.extension}"
    final_path = work_dir / final_name

    default_video_opts = video_quality == "balanced" and audio_mode == "192kbps"
    if not is_audio and source_path.suffix.lower().lstrip(".") == spec.extension and default_video_opts:
        on_progress({
            "stage": "converting",
            "progress": 95.0,
            "stage_progress": 95.0,
            "message": f"Finalising {target_format} package...",
        })
        source_path.replace(final_path)
        return final_path, final_name, spec.mime_type

    _transcode_file(
        input_path=source_path,
        output_path=final_path,
        target_format=target_format,
        quality=quality,
        video_quality=video_quality,
        audio_mode=audio_mode,
        duration_seconds=float(duration) if duration else None,
        ffmpeg_exe=ffmpeg_exe,
        on_progress=on_progress,
    )
    return final_path, final_name, spec.mime_type


def _process_external_provider_job(
    *,
    validated: ValidatedMediaUrl,
    target_format: str,
    quality: str,
    work_dir: Path,
    config: ProviderConfig,
    on_progress: ProgressCallback,
) -> tuple[Path, str, str]:
    """Delegate download & conversion to a configured external authorised provider."""
    spec = FORMAT_SPECS[target_format]
    headers = {"Content-Type": "application/json"}
    if config.provider_api_key:
        headers["Authorization"] = f"Bearer {config.provider_api_key}"

    on_progress({
        "stage": "downloading",
        "progress": 5.0,
        "stage_progress": 5.0,
        "message": "Requesting media from authorised provider...",
    })

    output_path = work_dir / f"provider_output.{spec.extension}"
    downloaded = 0
    try:
        with httpx.Client(timeout=120.0) as client:
            with client.stream(
                "POST",
                f"{config.provider_url}/download",
                json={"url": validated.normalized_url, "format": target_format, "quality": quality},
                headers=headers,
            ) as resp:
                if resp.status_code >= 400:
                    detail = resp.read().decode("utf-8", errors="ignore")
                    raise MediaProviderError(
                        detail or f"Authorised provider returned HTTP {resp.status_code}.",
                        status_code=resp.status_code,
                    )
                total = int(resp.headers["content-length"]) if (resp.headers.get("content-length") or "").isdigit() else None
                with output_path.open("wb") as handle:
                    for chunk in resp.iter_bytes(chunk_size=65536):
                        if not chunk:
                            continue
                        handle.write(chunk)
                        downloaded += len(chunk)
                        if total and total > 0:
                            pct = min(99.0, (downloaded / total) * 100.0)
                            on_progress({
                                "stage": "downloading",
                                "progress": round(pct, 1),
                                "stage_progress": round(pct, 1),
                                "downloaded_bytes": downloaded,
                                "total_bytes": total,
                                "message": f"Receiving media ({round(pct)}%)",
                            })
    except MediaProviderError:
        raise
    except httpx.HTTPError as exc:
        raise MediaProviderError(f"Authorised provider download failed: {exc}", status_code=502) from exc

    if not output_path.exists() or output_path.stat().st_size == 0:
        raise MediaProviderError("Authorised provider returned an empty response.", status_code=502)
    return output_path, f"mediax_download.{spec.extension}", spec.mime_type


def execute_download_job(
    *,
    validated: ValidatedMediaUrl,
    target_format: str,
    quality: str,
    video_quality: str = "balanced",
    audio_mode: str = "192kbps",
    work_dir: Path,
    config: ProviderConfig,
    on_progress: ProgressCallback,
) -> tuple[Path, str, str]:
    """Run the full real download and conversion workflow for a validated media URL."""
    normalized_fmt = normalize_format(target_format)

    if config.provider_url:
        return _process_external_provider_job(
            validated=validated,
            target_format=normalized_fmt,
            quality=quality,
            work_dir=work_dir,
            config=config,
            on_progress=on_progress,
        )

    if validated.source_type == "youtube":
        return _process_youtube_job(
            validated=validated,
            target_format=normalized_fmt,
            quality=quality,
            video_quality=video_quality,
            audio_mode=audio_mode,
            work_dir=work_dir,
            config=config,
            on_progress=on_progress,
        )

    if validated.source_type == "direct":
        return _process_direct_job(
            validated=validated,
            target_format=normalized_fmt,
            quality=quality,
            video_quality=video_quality,
            audio_mode=audio_mode,
            work_dir=work_dir,
            on_progress=on_progress,
        )

    raise MediaProviderError("Unsupported source type.", status_code=422)
