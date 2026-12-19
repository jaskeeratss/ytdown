"""URL validation, classification, and SSRF protection for MediaX."""

from __future__ import annotations

import ipaddress
import re
import socket
from dataclasses import dataclass
from urllib.parse import parse_qs, urlparse

YOUTUBE_HOSTS = frozenset({
    "youtube.com",
    "www.youtube.com",
    "m.youtube.com",
    "music.youtube.com",
    "youtube-nocookie.com",
    "www.youtube-nocookie.com",
    "youtu.be",
})

DIRECT_MEDIA_EXTENSIONS = frozenset({
    ".mp4",
    ".webm",
    ".mov",
    ".mkv",
    ".mp3",
    ".wav",
    ".flac",
    ".aac",
    ".m4a",
    ".ogg",
})

YOUTUBE_ID_RE = re.compile(r"^[A-Za-z0-9_-]{11}$")


class UrlValidationError(ValueError):
    """Raised when a submitted URL fails validation or security checks."""


@dataclass(frozen=True)
class ValidatedMediaUrl:
    """Normalized representation of a validated media URL."""

    original_url: str
    normalized_url: str
    source_type: str  # "youtube" | "direct" | "provider"
    youtube_id: str | None = None


def _is_disallowed_ip(ip_obj: ipaddress.IPv4Address | ipaddress.IPv6Address) -> bool:
    """Return True if an IP address belongs to a private, loopback, or reserved range."""
    return (
        ip_obj.is_private
        or ip_obj.is_loopback
        or ip_obj.is_link_local
        or ip_obj.is_multicast
        or ip_obj.is_reserved
        or ip_obj.is_unspecified
    )


def verify_public_hostname(hostname: str) -> None:
    """Verify that a hostname does not resolve to private or local network space."""
    lowered = hostname.strip().lower()
    if not lowered or lowered in {"localhost", "localhost.localdomain"} or lowered.endswith(".local"):
        raise UrlValidationError("Local or internal network URLs are not permitted.")

    try:
        ip_literal = ipaddress.ip_address(lowered.strip("[]"))
    except ValueError:
        ip_literal = None

    if ip_literal is not None:
        if _is_disallowed_ip(ip_literal):
            raise UrlValidationError("Private or loopback IP addresses are not permitted.")
        return

    try:
        addr_info = socket.getaddrinfo(lowered, None, proto=socket.IPPROTO_TCP)
    except socket.gaierror as exc:
        raise UrlValidationError(f"Could not resolve hostname '{hostname}'.") from exc

    for _, _, _, _, sockaddr in addr_info:
        raw_ip = sockaddr[0].split("%")[0]
        try:
            resolved_ip = ipaddress.ip_address(raw_ip)
        except ValueError:
            continue
        if _is_disallowed_ip(resolved_ip):
            raise UrlValidationError("URL resolves to a restricted network address.")


def extract_youtube_id(parsed_url) -> str | None:
    """Extract an 11-character YouTube video ID from supported URL shapes."""
    host = (parsed_url.hostname or "").lower()
    path_parts = [part for part in parsed_url.path.split("/") if part]

    if host == "youtu.be":
        candidate = path_parts[0] if path_parts else ""
        return candidate if YOUTUBE_ID_RE.match(candidate) else None

    if host in YOUTUBE_HOSTS:
        if path_parts and path_parts[0] == "watch":
            qs = parse_qs(parsed_url.query)
            candidate = (qs.get("v") or [""])[0]
            return candidate if YOUTUBE_ID_RE.match(candidate) else None

        if len(path_parts) >= 2 and path_parts[0] in {"shorts", "live", "embed", "v"}:
            candidate = path_parts[1]
            return candidate if YOUTUBE_ID_RE.match(candidate) else None

        qs = parse_qs(parsed_url.query)
        candidate = (qs.get("v") or [""])[0]
        if YOUTUBE_ID_RE.match(candidate):
            return candidate

    return None


def validate_media_url(
    raw_url: str,
    *,
    has_external_provider: bool = False,
    check_dns: bool = True,
) -> ValidatedMediaUrl:
    """Validate syntax, scheme, network safety, and source support for a media URL."""
    cleaned = (raw_url or "").strip()
    if not cleaned:
        raise UrlValidationError("Please enter a media URL.")

    if len(cleaned) > 2048:
        raise UrlValidationError("URL exceeds maximum allowed length (2048 characters).")

    parsed = urlparse(cleaned)
    if parsed.scheme.lower() not in {"http", "https"}:
        raise UrlValidationError("Only http:// and https:// URLs are supported.")

    if not parsed.hostname:
        raise UrlValidationError("The URL does not contain a valid hostname.")

    if parsed.username or parsed.password:
        raise UrlValidationError("Embedded URL credentials are not permitted.")

    if check_dns:
        verify_public_hostname(parsed.hostname)

    host = parsed.hostname.lower()
    if host in YOUTUBE_HOSTS:
        video_id = extract_youtube_id(parsed)
        if not video_id:
            raise UrlValidationError(
                "Unsupported YouTube link. Please provide a direct video, Shorts, or Live URL (channels and standalone playlists are not supported)."
            )
        canonical = f"https://www.youtube.com/watch?v={video_id}"
        return ValidatedMediaUrl(
            original_url=cleaned,
            normalized_url=canonical,
            source_type="youtube",
            youtube_id=video_id,
        )

    path_lower = parsed.path.lower()
    if any(path_lower.endswith(ext) for ext in DIRECT_MEDIA_EXTENSIONS):
        return ValidatedMediaUrl(
            original_url=cleaned,
            normalized_url=cleaned,
            source_type="direct",
        )

    if has_external_provider:
        return ValidatedMediaUrl(
            original_url=cleaned,
            normalized_url=cleaned,
            source_type="provider",
        )

    raise UrlValidationError(
        "Unsupported media source. Submit a valid YouTube video URL or a direct authorised media file URL (.mp4, .webm, .mov, .mkv, .mp3, .wav, .flac, .aac, .m4a, .ogg)."
    )
