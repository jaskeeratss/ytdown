"""Unit and integration tests for MediaX backend validation, formats, and real direct media processing."""

from __future__ import annotations

import subprocess
import tempfile
import threading
import time
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from backend.formats import (
    AUDIO_FORMATS,
    VIDEO_FORMATS,
    build_format_catalog,
    compute_supported_video_qualities,
)
from backend.providers import MediaProviderError, ProviderConfig, _safe_redirect_hook, resolve_ffmpeg_executable
from backend.server import _parse_cors_origins, create_app
from backend.validators import UrlValidationError, validate_media_url


def test_validate_youtube_urls():
    cases = [
        ("https://www.youtube.com/watch?v=dQw4w9WgXcQ", "dQw4w9WgXcQ"),
        ("https://youtu.be/dQw4w9WgXcQ?si=abc", "dQw4w9WgXcQ"),
        ("https://youtube.com/shorts/dQw4w9WgXcQ", "dQw4w9WgXcQ"),
        ("https://m.youtube.com/live/dQw4w9WgXcQ", "dQw4w9WgXcQ"),
    ]
    for url, expected_id in cases:
        res = validate_media_url(url, check_dns=False)
        assert res.source_type == "youtube"
        assert res.youtube_id == expected_id
        assert res.normalized_url == f"https://www.youtube.com/watch?v={expected_id}"


def test_reject_invalid_and_private_urls():
    bad_urls = [
        "",
        "not-a-url",
        "ftp://example.com/video.mp4",
        "http://127.0.0.1/video.mp4",
        "http://192.168.1.5/video.mp4",
        "http://localhost:8000/video.mp4",
        "https://www.youtube.com/channel/UC123456",
        "https://example.com/page.html",
    ]
    for url in bad_urls:
        with pytest.raises(UrlValidationError):
            validate_media_url(url, check_dns=True)


def test_quality_tiers_strictly_capped_by_source():
    qualities_720 = compute_supported_video_qualities({720, 480, 360})
    values_720 = [q["value"] for q in qualities_720]
    assert values_720 == ["720p", "480p", "360p"]
    assert "1080p" not in values_720
    assert "2160p" not in values_720

    catalog = build_format_catalog(
        has_video=True,
        has_audio=True,
        available_heights={1080, 720, 360},
        max_audio_abr_kbps=128,
    )
    assert [f["format"] for f in catalog["video"]] == list(VIDEO_FORMATS)
    assert [f["format"] for f in catalog["audio"]] == list(AUDIO_FORMATS)
    mp3 = next(f for f in catalog["audio"] if f["format"] == "MP3")
    assert all(q["bitrate_kbps"] <= 192 for q in mp3["qualities"])
    flac = next(f for f in catalog["audio"] if f["format"] == "FLAC")
    assert flac["qualities"][0]["value"] == "lossless"


def test_real_direct_media_analyze_and_convert_end_to_end(monkeypatch):
    """Generate a real sample MP4 with ffmpeg, serve it locally, and verify real analyze + MP3 conversion."""
    ffmpeg_exe = resolve_ffmpeg_executable()
    if not ffmpeg_exe:
        pytest.skip("ffmpeg not available")

    with tempfile.TemporaryDirectory() as tmp:
        tmp_path = Path(tmp)
        sample_mp4 = tmp_path / "sample.mp4"
        subprocess.run(
            [
                ffmpeg_exe,
                "-y",
                "-f",
                "lavfi",
                "-i",
                "color=c=blue:s=640x360:d=1.5",
                "-f",
                "lavfi",
                "-i",
                "sine=frequency=440:duration=1.5",
                "-c:v",
                "libx264",
                "-c:a",
                "aac",
                "-shortest",
                str(sample_mp4),
            ],
            check=True,
            capture_output=True,
        )

        handler = partial(SimpleHTTPRequestHandler, directory=str(tmp_path))
        httpd = ThreadingHTTPServer(("127.0.0.1", 0), handler)
        port = httpd.server_address[1]
        thread = threading.Thread(target=httpd.serve_forever, daemon=True)
        thread.start()

        # Bypass SSRF DNS check ONLY inside this local loopback test server fixture
        monkeypatch.setattr("backend.validators.verify_public_hostname", lambda host: None)

        try:
            client = TestClient(create_app())
            url = f"http://127.0.0.1:{port}/sample.mp4"

            analyze_resp = client.post("/api/analyze", json={"url": url, "authorized": True})
            assert analyze_resp.status_code == 200, analyze_resp.text
            meta = analyze_resp.json()
            assert meta["title"] == "sample"
            assert meta["duration"] in (1, 2)
            assert [q["value"] for q in meta["formats"]["video"][0]["qualities"]] == ["360p"]

            dl_resp = client.post(
                "/api/download",
                json={"url": url, "format": "MP3", "quality": "192kbps", "authorized": True},
            )
            assert dl_resp.status_code == 202
            job_id = dl_resp.json()["job_id"]

            deadline = time.time() + 15
            job_state = None
            while time.time() < deadline:
                status_resp = client.get(f"/api/jobs/{job_id}")
                job_state = status_resp.json()
                if job_state["status"] in {"completed", "failed"}:
                    break
                time.sleep(0.15)

            assert job_state is not None
            assert job_state["status"] == "completed", job_state
            assert job_state["progress"] == 100.0
            assert job_state["file_name"] == "sample.mp3"
            assert job_state["file_size"] > 1000

            file_resp = client.get(f"/api/jobs/{job_id}/file")
            assert file_resp.status_code == 200
            assert len(file_resp.content) == job_state["file_size"]
        finally:
            httpd.shutdown()
            httpd.server_close()


def test_unauthorized_request_rejected():
    client = TestClient(create_app())
    resp = client.post(
        "/api/analyze",
        json={"url": "https://www.youtube.com/watch?v=dQw4w9WgXcQ", "authorized": False},
    )
    assert resp.status_code == 403


def test_parse_cors_origins_normalizes_trailing_slashes():
    assert _parse_cors_origins("") == ["*"]
    assert _parse_cors_origins("*") == ["*"]
    assert _parse_cors_origins("https://user.github.io/, http://localhost:8000/") == [
        "https://user.github.io",
        "http://localhost:8000",
    ]


def test_safe_redirect_hook_blocks_loopback_target():
    import httpx

    req = httpx.Request("GET", "https://example.com/video.mp4")
    resp = httpx.Response(302, headers={"location": "http://127.0.0.1:8787/secret"}, request=req)
    with pytest.raises(MediaProviderError):
        _safe_redirect_hook(resp)

