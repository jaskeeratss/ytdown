# MediaX — Authorised Media Downloader & Browser Converter

**MediaX** pairs a static **GitHub Pages** frontend (`https://jaskeeratss.github.io/ytdown/`) with two operating modes:

1. **Standalone Client-Side Mode (Default on GitHub Pages — $0, zero backend)**:
   - Public YouTube metadata inspection (`title`, `channel`, `thumbnail`) via YouTube's CORS-enabled oEmbed API.
   - Guided **YouTube Studio / Original File Import** workflow + local drag-and-drop & CORS direct URL conversion via WebAssembly FFmpeg (`@ffmpeg/core`).
2. **Connected Backend Mode (Optional Free-Tier Docker Backend — Full 7-Step URL Workflow)**:
   - Enables direct URL-based YouTube & media processing: **Paste URL → Analyze (Title, Thumbnail, Channel, Duration) → Choose MP3/MP4 & Quality → Live Progress → Download Actual File**.
   - Powered by FastAPI + `yt-dlp` + `ffmpeg` inside [`backend/`](backend/), deployable free on **Render** ([`render.yaml`](render.yaml)) or **Hugging Face Spaces** (Docker SDK).

---

## Why YouTube Data API v3 Cannot Download Streams Directly

Google's official **YouTube Data API v3** (`videos.list`, even with authenticated `fileDetails`) returns metadata only (title, channel, thumbnails, duration, technical codec info). It provides **no downloadable audio or video stream URLs**, and browsers block third-party cross-origin requests to YouTube's media servers.

For that reason:
- **Without a backend**, MediaX never fakes YouTube downloads or makes invalid `/api/analyze` calls to GitHub Pages; instead it inspects public metadata and guides owners to import their original video from **YouTube Studio** or local storage for browser-side FFmpeg WASM conversion.
- **With the optional free-tier backend connected**, MediaX runs real server-side stream inspection, quality detection, and FFmpeg transcoding for links you own or are authorised to download (never bypassing DRM, login walls, or private restrictions).

---

## Supported Formats

- **Video**: `MP4`, `WEBM`, `MOV`, `MKV` (strictly capped to source resolution, with Encoding Quality & Audio Track controls)
- **Audio**: `MP3`, `WAV`, `FLAC`, `AAC`, `M4A`, `OGG` (bitrate / lossless selection)

---

## Free Backend Hosting Options (Optional for Full URL Downloads)

### Option A: Render Free Tier (1-Click Blueprint via `render.yaml`)
1. Push this repo to GitHub.
2. In Render Dashboard, choose **New → Blueprint**, select `jaskeeratss/ytdown`, and deploy [`render.yaml`](render.yaml).
3. Copy your Render service URL (e.g. `https://mediax-backend.onrender.com`).
4. Paste it into MediaX's top-right **Browser Engine / Backend** modal (or set `window.MEDIAX_BACKEND_URL` in [`assets/js/config.js`](assets/js/config.js) so all visitors get URL-based downloads automatically).
   - *Note*: Render free instances sleep after 15 minutes of inactivity (~30–60s cold-start on first request).

### Option B: Hugging Face Spaces (Docker SDK — Free 2 vCPU / 16 GB RAM)
1. Create a new Space on Hugging Face with **Docker** SDK (`Blank`).
2. Copy the contents of [`backend/`](backend/) into the Space and add Space README frontmatter with `sdk: docker` and `app_port: 7860` (`backend/Dockerfile` exposes `7860` automatically).
3. Set Space Variable `MEDIAX_CORS_ORIGINS=https://jaskeeratss.github.io`.
4. Connect the Space URL (`https://<user>-<space>.hf.space`) in MediaX.

### Option C: Local Development
```bash
# 1. Start optional backend
python3 -m venv backend/.venv
backend/.venv/bin/pip install -r backend/requirements.txt
MEDIAX_CORS_ORIGINS="http://127.0.0.1:8000" backend/.venv/bin/uvicorn backend.server:app --host 127.0.0.1 --port 8787

# 2. Serve static frontend
python3 -m http.server 8000
```

---

## Running Tests

```bash
# Backend unit & end-to-end FFmpeg conversion tests
PYTHONPATH=. backend/.venv/bin/pytest -v backend/tests/test_backend.py
```
