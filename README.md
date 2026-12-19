# MediaX — 100% Client-Side Media Converter & Inspector

**MediaX** is a standalone, static web application hosted directly on **GitHub Pages** (`https://jaskeeratss.github.io/ytdown/`). All media inspection, format conversion, and audio extraction execute inside your browser using modern Web APIs and WebAssembly FFmpeg (`@ffmpeg/core`).

There is **no backend server**, **no Python runtime**, **no external API keys**, and **no file uploads**.

---

## Architecture

MediaX runs entirely in static HTML, CSS, and ES Modules:

- **`index.html` & `assets/css/`**: Linear/Vercel-inspired responsive UI with CSS custom-property Dark & Light themes (`tokens.css`) and separated theme controller (`theme.js`).
- **`assets/js/validators.js`**: Client-side URL syntax validation, YouTube video ID parsing, direct media URL classification, HTTPS mixed-content checks, and local/private network blocking.
- **`assets/js/mediaProbe.js`**:
  - Probes **local audio/video files** (`<video>` / `<audio>` + `URL.createObjectURL`) for real duration and resolution (`width × height`).
  - Probes **CORS-enabled direct media URLs** via `HEAD` / `Range` `fetch()`.
  - Inspects **YouTube URLs** via YouTube's CORS-enabled oEmbed endpoint (`title`, `author`, `thumbnail`) and clearly explains browser-side stream restrictions.
- **`assets/js/formats.js`**: Source-capped quality calculation (never offers resolutions higher than the inspected source) and FFmpeg encoding presets.
- **`assets/js/ffmpegEngine.js` + `assets/vendor/ffmpeg/`**: Same-origin `@ffmpeg/ffmpeg` Web Worker paired with single-threaded `@ffmpeg/core@0.12.6` WebAssembly (no `SharedArrayBuffer` or COOP/COEP headers required — compatible with GitHub Pages). Supports real `ReadableStream` download progress, real FFmpeg progress, `AbortController` / worker termination cancellation, and prompt memory cleanup.

---

## Supported Formats

All formats listed below are backed by encoders verified in `@ffmpeg/core@0.12.6`:

- **Video**: `MP4` (`libx264` + `aac`), `WEBM` (`libvpx` + `libopus`), `MOV` (`libx264` + `aac`), `MKV` (`libx264` + `aac`)
- **Audio**: `MP3` (`libmp3lame`), `WAV` (`pcm_s16le`), `FLAC` (`flac`), `AAC` (`aac` ADTS), `M4A` (`aac`), `OGG` (`libvorbis`)

When exporting a file in its existing container and source quality (`Original · Source`), MediaX exports directly without unnecessary re-encoding.

---

## URL Compatibility & Limitations

Because MediaX runs **100% client-side in your browser** without a proxy or server:

1. **Works directly in-browser**:
   - **Local media files** (via **Open local file** or drag-and-drop): full inspection, audio extraction, scaling, and format conversion across all 10 formats.
   - **CORS-enabled direct media URLs** (e.g., direct `.mp4`, `.webm`, `.mp3`, `.wav` files hosted on servers with `Access-Control-Allow-Origin` headers over `https://`): streaming download with real byte progress and optional browser-side conversion.
2. **Cannot download directly in-browser without a server**:
   - **YouTube (`youtube.com`, `youtu.be`) and similar streaming platforms**: Browsers enforce the Same-Origin Policy & CORS. YouTube provides public metadata (`oEmbed`), which MediaX displays, but does **not** permit third-party browser pages to fetch raw `googlevideo.com` video/audio streams. MediaX never bypasses DRM, login walls, or CORS restrictions.
   - **Non-CORS direct URLs**: If a remote media host omits CORS headers, the browser blocks JavaScript `fetch()`. Download the file directly in a browser tab and open it locally in MediaX to convert or extract audio.

---

## Browser Compatibility & Memory Notes

- **Supported browsers**: Modern Chrome, Edge, Firefox, and Safari (desktop and mobile) with WebAssembly, ES Modules, and Web Workers enabled.
- **No `SharedArrayBuffer` needed**: Uses single-threaded `@ffmpeg/core@0.12.6`, so it runs natively on GitHub Pages without custom HTTP headers.
- **Memory limit**: Browser WebAssembly conversion enforces a ~450 MB input file limit to protect against browser tab out-of-memory crashes.

---

## How to Use MediaX

1. **Local Media Conversion / Audio Extraction**:
   - Click **Open local file** (or drag and drop a media file onto the input card).
   - MediaX inspects the file locally, detects its real duration and dimensions, and populates supported formats and qualities.
   - Choose **Video** or **Audio**, pick your target **Format** and **Quality**, and click **Convert** / **Export**.
2. **Direct CORS Media URLs**:
   - Paste an `https://` direct media URL (or click **Paste**) and click **Analyze**.
   - Select format/quality, click **Download**, track live transfer/conversion progress (or **Cancel** at any time), and save the output file.

---

## Privacy & Security

- Local media files are processed **exclusively in browser memory** and are never uploaded anywhere.
- No analytics, tracking scripts, server logs, or API credentials exist in the codebase.
- Object URLs and FFmpeg virtual filesystem buffers are released promptly after each operation.

---

## Local Development & GitHub Pages Deployment

Serve the repository with any static file server (ES modules require HTTP rather than `file://`):

```bash
python3 -m http.server 8000
```

Then open `http://localhost:8000`.

### GitHub Pages Deployment

The included [`.github/workflows/pages.yml`](.github/workflows/pages.yml) workflow deploys `index.html`, `assets/`, and `.nojekyll` automatically on every push to `main` or `master`.

1. Push the repository to GitHub.
2. In **Settings → Pages**, set **Source** to **GitHub Actions**.
3. Wait for **Deploy MediaX Frontend to GitHub Pages** to complete and open `https://<username>.github.io/<repo>/`.
