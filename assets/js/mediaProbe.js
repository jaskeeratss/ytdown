/**
 * Browser-Side Media Inspection & Metadata Extraction
 * - Local files: probes real duration, dimensions, and audio/video presence via HTML5 Media APIs.
 * - Direct CORS URLs: validates MIME type via CORS HEAD/Range request and probes metadata.
 * - YouTube URLs: retrieves public metadata via YouTube's CORS-enabled oEmbed endpoint and
 *   provides an authorised YouTube Studio / original-file import workflow.
 */

import {
  AUDIO_EXTENSIONS,
  MAX_WASM_INPUT_BYTES,
  VIDEO_EXTENSIONS,
  buildFormatCatalog,
} from "./formats.js?v=3";
import { DIRECT_MEDIA_EXTENSIONS, getExtensionFromPathname } from "./validators.js?v=3";

function inferExtensionFromMime(contentType) {
  const clean = (contentType || "").split(";")[0].trim().toLowerCase();
  const map = {
    "video/mp4": "mp4",
    "video/webm": "webm",
    "video/quicktime": "mov",
    "video/x-matroska": "mkv",
    "audio/mpeg": "mp3",
    "audio/mp3": "mp3",
    "audio/wav": "wav",
    "audio/x-wav": "wav",
    "audio/wave": "wav",
    "audio/flac": "flac",
    "audio/x-flac": "flac",
    "audio/aac": "aac",
    "audio/mp4": "m4a",
    "audio/x-m4a": "m4a",
    "audio/ogg": "ogg",
  };
  return map[clean] || null;
}

function probeMediaElement(src, { isVideo, timeoutMs = 6000, crossOrigin = false }) {
  return new Promise((resolve) => {
    const el = document.createElement(isVideo ? "video" : "audio");
    el.preload = "metadata";
    el.muted = true;
    if (isVideo) el.playsInline = true;
    if (crossOrigin) el.crossOrigin = "anonymous";

    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      el.removeAttribute("src");
      el.load();
      resolve(result);
    };

    const timer = setTimeout(() => finish({ probed: false }), timeoutMs);

    el.addEventListener("loadedmetadata", () => {
      const duration = Number.isFinite(el.duration) && el.duration > 0 ? Math.round(el.duration) : null;
      const width = isVideo && el.videoWidth > 0 ? el.videoWidth : null;
      const height = isVideo && el.videoHeight > 0 ? el.videoHeight : null;
      finish({ probed: true, duration, width, height });
    });

    el.addEventListener("error", () => finish({ probed: false }));
    el.src = src;
  });
}

export async function probeLocalFile(file) {
  if (!file) {
    throw new Error("No file selected.");
  }

  const ext = getExtensionFromPathname(file.name) || inferExtensionFromMime(file.type) || "";
  if (ext && !DIRECT_MEDIA_EXTENSIONS.has(ext) && !file.type.startsWith("video/") && !file.type.startsWith("audio/")) {
    throw new Error(
      `Unsupported file "${file.name}". Select MP4, WEBM, MOV, MKV, MP3, WAV, FLAC, AAC, M4A, or OGG.`
    );
  }

  const isAudioOnly = AUDIO_EXTENSIONS.has(ext) || file.type.startsWith("audio/");
  const isVideo = !isAudioOnly && (VIDEO_EXTENSIONS.has(ext) || file.type.startsWith("video/") || !ext);

  const objectUrl = URL.createObjectURL(file);
  let probe = { probed: false, duration: null, width: null, height: null };
  try {
    probe = await probeMediaElement(objectUrl, { isVideo, timeoutMs: 5000 });
  } finally {
    URL.revokeObjectURL(objectUrl);
  }

  const baseTitle = file.name.replace(/\.[^.]+$/, "") || "Local Media";
  const formats = buildFormatCatalog({
    hasVideo: isVideo,
    hasAudio: true,
    sourceHeight: probe.height,
    sourceExtension: ext ? ext.toUpperCase() : null,
  });

  const sizeWarning =
    file.size > MAX_WASM_INPUT_BYTES
      ? `This file is ${Math.round(file.size / (1024 * 1024))} MB. Browser WebAssembly transcoding supports inputs up to 450 MB; direct export in the original format remains available.`
      : null;

  return {
    sourceType: "local",
    sourceUrl: null,
    localFile: file,
    title: baseTitle,
    author: `Local file · ${ext ? ext.toUpperCase() : "Media"}`,
    duration: probe.duration,
    width: probe.width,
    height: probe.height,
    fileSize: file.size,
    sourceExtension: ext ? ext.toUpperCase() : null,
    thumbnail: null,
    downloadable: true,
    limitationNote: sizeWarning,
    formats,
  };
}

async function inspectYoutubeOembed(validated) {
  const oembedUrl = `https://www.youtube.com/oembed?url=${encodeURIComponent(validated.normalizedUrl)}&format=json`;
  let response;
  try {
    response = await fetch(oembedUrl, { mode: "cors" });
  } catch {
    throw new Error("Could not reach YouTube to verify video metadata. Check your network connection.");
  }

  if (response.status === 401 || response.status === 403) {
    throw new Error("This YouTube video is private, age-restricted, or embedding is disabled by the owner.");
  }
  if (response.status === 404) {
    throw new Error("YouTube video not found or unavailable.");
  }
  if (!response.ok) {
    throw new Error(`YouTube metadata lookup returned HTTP ${response.status}.`);
  }

  const meta = await response.json();
  const thumbnail = meta.thumbnail_url || `https://i.ytimg.com/vi/${validated.youtubeId}/hqdefault.jpg`;

  return {
    sourceType: "youtube",
    sourceUrl: validated.normalizedUrl,
    videoId: validated.youtubeId,
    youtubeStudioUrl: `https://studio.youtube.com/video/${validated.youtubeId}/edit`,
    authorUrl: meta.author_url || null,
    localFile: null,
    title: meta.title || "YouTube Video",
    author: meta.author_name || "YouTube Creator",
    duration: null,
    thumbnail,
    downloadable: false,
    limitationNote:
      "YouTube metadata retrieved. Because YouTube does not allow third-party browsers to fetch raw video/audio streams directly (CORS & platform protection), import your original video from YouTube Studio or local storage below to extract MP3 audio or convert to MP4/WEBM.",
    formats: { video: [], audio: [], hasVideo: false, hasAudio: false },
  };
}

async function inspectRemoteMediaUrl(validated) {
  let response;
  try {
    response = await fetch(validated.normalizedUrl, { method: "HEAD", mode: "cors" });
    if (response.status === 405 || response.status === 403 || response.status === 400) {
      response = await fetch(validated.normalizedUrl, {
        method: "GET",
        mode: "cors",
        headers: { Range: "bytes=0-0" },
      });
    }
  } catch {
    throw new Error(
      "Unable to inspect this URL directly from the browser. Either the host blocks cross-origin requests (CORS) or the URL is unreachable. Download the file directly and open it locally here for client-side conversion."
    );
  }

  if (!response.ok) {
    throw new Error(`Remote server returned HTTP ${response.status}.`);
  }

  const contentType = (response.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
  if (contentType.startsWith("text/html") || contentType === "application/xhtml+xml") {
    throw new Error(
      "This URL points to a webpage rather than a direct audio or video file. Provide a direct media file link (.mp4, .webm, .mp3, etc.)."
    );
  }

  const ext = validated.extension || inferExtensionFromMime(contentType) || "";
  const isMediaMime = contentType.startsWith("video/") || contentType.startsWith("audio/");
  if (!isMediaMime && !DIRECT_MEDIA_EXTENSIONS.has(ext)) {
    throw new Error(
      `Unsupported remote resource (${contentType || "unknown type"}). Provide a direct audio/video URL.`
    );
  }

  const contentLengthHeader = response.headers.get("content-length");
  const fileSize = contentLengthHeader && /^\d+$/.test(contentLengthHeader) ? Number(contentLengthHeader) : null;

  const isAudioOnly = AUDIO_EXTENSIONS.has(ext) || contentType.startsWith("audio/");
  const isVideo = !isAudioOnly;

  const probe = await probeMediaElement(validated.normalizedUrl, {
    isVideo,
    timeoutMs: 5500,
    crossOrigin: true,
  });

  const parsedUrl = new URL(validated.normalizedUrl);
  const rawName = decodeURIComponent(parsedUrl.pathname.split("/").filter(Boolean).pop() || "Authorised Media");
  const title = rawName.replace(/\.[^.]+$/, "") || "Authorised Media";

  const formats = buildFormatCatalog({
    hasVideo: isVideo,
    hasAudio: true,
    sourceHeight: probe.height,
    sourceExtension: ext ? ext.toUpperCase() : null,
  });

  const sizeWarning =
    fileSize && fileSize > MAX_WASM_INPUT_BYTES
      ? `This remote file is ${Math.round(fileSize / (1024 * 1024))} MB. Direct pass-through download is supported; browser WebAssembly transcoding is limited to 450 MB.`
      : null;

  return {
    sourceType: "direct",
    sourceUrl: validated.normalizedUrl,
    localFile: null,
    title,
    author: parsedUrl.hostname,
    duration: probe.duration,
    width: probe.width,
    height: probe.height,
    fileSize,
    sourceExtension: ext ? ext.toUpperCase() : null,
    thumbnail: null,
    downloadable: true,
    limitationNote: sizeWarning,
    formats,
  };
}

export async function inspectMediaUrl(validated) {
  if (validated.sourceType === "youtube") {
    return inspectYoutubeOembed(validated);
  }
  return inspectRemoteMediaUrl(validated);
}
