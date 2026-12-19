# MediaX — Link-Based Media Downloader

MediaX is a responsive, dual-theme (Dark & Light) web application for inspecting, converting, and downloading media you own or are authorised to download.

## Architecture

- **Frontend (`index.html`, `assets/`)**: Static HTML/CSS/ES-Module frontend designed for **GitHub Pages** with CSS custom-property theming (`tokens.css`) and separated theme controller (`theme.js`). Zero API credentials exist in browser code.
- **Backend (`backend/`)**: Dedicated FastAPI service responsible for strict URL & SSRF validation, metadata extraction, source-capped quality detection, real-time `yt-dlp` / `ffmpeg` processing, and Server-Sent Events (SSE) progress streaming. Never bypasses DRM, login walls, or platform restrictions.

## Supported Formats

- **Video**: `MP4`, `WEBM`, `MOV`, `MKV` (quality options strictly capped to resolutions actually present in the inspected source)
- **Audio**: `MP3`, `WAV`, `FLAC`, `AAC`, `M4A`, `OGG`

## Local Development

### 1. Start the Backend Service

```bash
cd backend
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
uvicorn backend.server:app --host 127.0.0.1 --port 8787
```

*(Run from the repository root with `backend/.venv/bin/uvicorn backend.server:app --host 127.0.0.1 --port 8787`.)*

### 2. Serve the Static Frontend

```bash
python3 -m http.server 8000
```

Open `http://localhost:8000` in your browser.

### 3. Deploying

- **Frontend (GitHub Pages)**: Included `.github/workflows/pages.yml` deploys `index.html` and `assets/` automatically. Set your deployed backend URL in `assets/js/config.js` (`window.MEDIAX_BACKEND_URL`) or via the top-right **Backend Ready / Offline** pill in the MediaX UI.
- **Backend**: Deploy `backend/` using `backend/Dockerfile` (e.g., Render, Fly.io, Cloud Run, or your own VPS), set `MEDIAX_CORS_ORIGINS` to your GitHub Pages origin (e.g., `https://username.github.io`), and configure limits such as `MEDIAX_MAX_CONCURRENT_JOBS`.

## Running Backend Tests

```bash
PYTHONPATH=. backend/.venv/bin/pytest -v backend/tests/test_backend.py
```
