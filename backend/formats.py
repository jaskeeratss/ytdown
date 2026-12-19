"""Supported format definitions, source-capped quality computation, and FFmpeg presets."""

from __future__ import annotations

from dataclasses import dataclass

AUDIO_FORMATS = ("MP3", "WAV", "FLAC", "AAC", "M4A", "OGG")
VIDEO_FORMATS = ("MP4", "WEBM", "MOV", "MKV")
ALL_FORMATS = AUDIO_FORMATS + VIDEO_FORMATS

VIDEO_QUALITY_TIERS = (
    (2160, "2160p", "4K UHD (2160p)"),
    (1440, "1440p", "2K QHD (1440p)"),
    (1080, "1080p", "Full HD (1080p)"),
    (720, "720p", "HD (720p)"),
    (480, "480p", "SD (480p)"),
    (360, "360p", "360p"),
    (240, "240p", "240p"),
    (144, "144p", "144p"),
)

AUDIO_LOSSY_TIERS = (
    (320, "320kbps", "320 kbps (High)"),
    (256, "256kbps", "256 kbps"),
    (192, "192kbps", "192 kbps (Standard)"),
    (128, "128kbps", "128 kbps (Compact)"),
)

LOSSLESS_AUDIO_FORMATS = frozenset({"WAV", "FLAC"})


@dataclass(frozen=True)
class FormatEncodingSpec:
    """Container and codec arguments for FFmpeg conversion."""

    extension: str
    media_kind: str  # "audio" | "video"
    mime_type: str
    video_codec: str | None = None
    audio_codec: str | None = None
    extra_args: tuple[str, ...] = ()


FORMAT_SPECS: dict[str, FormatEncodingSpec] = {
    "MP3": FormatEncodingSpec(
        extension="mp3",
        media_kind="audio",
        mime_type="audio/mpeg",
        audio_codec="libmp3lame",
    ),
    "WAV": FormatEncodingSpec(
        extension="wav",
        media_kind="audio",
        mime_type="audio/wav",
        audio_codec="pcm_s16le",
    ),
    "FLAC": FormatEncodingSpec(
        extension="flac",
        media_kind="audio",
        mime_type="audio/flac",
        audio_codec="flac",
    ),
    "AAC": FormatEncodingSpec(
        extension="aac",
        media_kind="audio",
        mime_type="audio/aac",
        audio_codec="aac",
        extra_args=("-f", "adts"),
    ),
    "M4A": FormatEncodingSpec(
        extension="m4a",
        media_kind="audio",
        mime_type="audio/mp4",
        audio_codec="aac",
        extra_args=("-movflags", "+faststart"),
    ),
    "OGG": FormatEncodingSpec(
        extension="ogg",
        media_kind="audio",
        mime_type="audio/ogg",
        audio_codec="libvorbis",
    ),
    "MP4": FormatEncodingSpec(
        extension="mp4",
        media_kind="video",
        mime_type="video/mp4",
        video_codec="libx264",
        audio_codec="aac",
        extra_args=("-movflags", "+faststart", "-pix_fmt", "yuv420p"),
    ),
    "WEBM": FormatEncodingSpec(
        extension="webm",
        media_kind="video",
        mime_type="video/webm",
        video_codec="libvpx-vp9",
        audio_codec="libopus",
    ),
    "MOV": FormatEncodingSpec(
        extension="mov",
        media_kind="video",
        mime_type="video/quicktime",
        video_codec="libx264",
        audio_codec="aac",
        extra_args=("-movflags", "+faststart", "-pix_fmt", "yuv420p"),
    ),
    "MKV": FormatEncodingSpec(
        extension="mkv",
        media_kind="video",
        mime_type="video/x-matroska",
        video_codec="libx264",
        audio_codec="aac",
    ),
}


def normalize_format(fmt: str) -> str:
    """Validate and normalize a requested output format."""
    upper = (fmt or "").strip().upper()
    if upper not in FORMAT_SPECS:
        raise ValueError(f"Unsupported format '{fmt}'. Supported formats: {', '.join(ALL_FORMATS)}.")
    return upper


def compute_supported_video_qualities(available_heights: set[int]) -> list[dict]:
    """Return video quality options strictly supported by the source's actual video streams."""
    if not available_heights:
        return []

    matched: list[dict] = []
    max_height = max(available_heights)

    for height, value, label in VIDEO_QUALITY_TIERS:
        if height > max_height:
            continue
        # Only expose a resolution tier if the source actually provides that height
        # (allowing small aspect-ratio padding tolerance above the tier height).
        if height in available_heights or any(height <= h <= height + 16 for h in available_heights):
            matched.append({
                "value": value,
                "label": label,
                "height": height,
            })

    if not matched:
        # Source has non-standard height (e.g. 540p); expose exact source heights.
        for h in sorted(available_heights, reverse=True):
            matched.append({
                "value": f"{h}p",
                "label": f"{h}p (Source)",
                "height": h,
            })

    return matched


def compute_supported_audio_qualities(max_audio_abr_kbps: int | None, fmt: str) -> list[dict]:
    """Return audio quality options appropriate for the source stream and container."""
    if fmt in LOSSLESS_AUDIO_FORMATS:
        return [{
            "value": "lossless",
            "label": "Lossless PCM / Studio" if fmt == "WAV" else "Lossless FLAC",
            "bitrate_kbps": None,
        }]

    if max_audio_abr_kbps is None or max_audio_abr_kbps <= 0:
        cap = 192
    else:
        cap = max_audio_abr_kbps

    options = []
    for kbps, value, label in AUDIO_LOSSY_TIERS:
        # Allow selecting bitrates up to the nearest tier above source (since re-encoding lossy
        # sources like 128kbps Opus/AAC to 192kbps MP3 is reasonable, but don't advertise 320kbps
        # if source is <= 135kbps).
        if cap >= 240 or kbps <= max(cap + 64, 192):
            options.append({
                "value": value,
                "label": label,
                "bitrate_kbps": kbps,
            })

    if not options:
        options.append({
            "value": "128kbps",
            "label": "128 kbps (Standard)",
            "bitrate_kbps": 128,
        })
    return options


def build_format_catalog(
    *,
    has_video: bool,
    has_audio: bool,
    available_heights: set[int],
    max_audio_abr_kbps: int | None,
) -> dict:
    """Build the complete supported format & quality matrix for a given media source."""
    video_qualities = compute_supported_video_qualities(available_heights) if has_video else []

    video_formats = []
    if has_video and video_qualities:
        for fmt in VIDEO_FORMATS:
            video_formats.append({
                "format": fmt,
                "label": fmt,
                "mime_type": FORMAT_SPECS[fmt].mime_type,
                "qualities": video_qualities,
            })

    audio_formats = []
    if has_audio:
        for fmt in AUDIO_FORMATS:
            audio_formats.append({
                "format": fmt,
                "label": fmt,
                "mime_type": FORMAT_SPECS[fmt].mime_type,
                "qualities": compute_supported_audio_qualities(max_audio_abr_kbps, fmt),
            })

    return {
        "video": video_formats,
        "audio": audio_formats,
        "has_video": bool(video_formats),
        "has_audio": bool(audio_formats),
    }
