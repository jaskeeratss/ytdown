/**
 * Optional External Backend Client for MediaX
 * - Never calls relative "/api/*" on GitHub Pages (prevents HTTP 405 errors).
 * - Rejects *.github.io or current static origin from being saved as a backend URL.
 * - Normalizes backend payloads into MediaX's unified media & progress schema.
 */

const BACKEND_STORAGE_KEY = "mediax_backend_url";

export function validateBackendUrl(rawUrl) {
  const cleaned = String(rawUrl || "").trim().replace(/\/+$/, "");
  if (!cleaned) return "";

  let parsed;
  try {
    parsed = new URL(cleaned);
  } catch {
    throw new Error("Backend URL must be a valid http:// or https:// address.");
  }

  const protocol = parsed.protocol.toLowerCase();
  if (protocol !== "http:" && protocol !== "https:") {
    throw new Error("Backend URL must start with http:// or https://.");
  }

  const host = parsed.hostname.toLowerCase();
  if (host.endsWith(".github.io")) {
    throw new Error(
      "GitHub Pages (*.github.io) is static hosting and cannot run a backend API. Enter your Render, Hugging Face Spaces, or localhost backend URL."
    );
  }

  if (typeof window !== "undefined" && window.location?.protocol === "https:") {
    const isLocal = host === "localhost" || host === "127.0.0.1";
    if (protocol === "http:" && !isLocal) {
      throw new Error("Use an https:// backend URL when MediaX is served over HTTPS.");
    }
  }

  return parsed.origin + (parsed.pathname === "/" ? "" : parsed.pathname.replace(/\/+$/, ""));
}

export function getDefaultBackendUrl() {
  if (typeof window !== "undefined" && window.MEDIAX_BACKEND_URL) {
    try {
      return validateBackendUrl(window.MEDIAX_BACKEND_URL);
    } catch {
      return "";
    }
  }
  return "";
}

export function getConfiguredBackendUrl() {
  try {
    const saved = localStorage.getItem(BACKEND_STORAGE_KEY);
    if (saved) {
      try {
        return validateBackendUrl(saved);
      } catch {
        localStorage.removeItem(BACKEND_STORAGE_KEY);
      }
    }
  } catch {
    // Ignore storage errors
  }
  return getDefaultBackendUrl();
}

export function setConfiguredBackendUrl(rawUrl) {
  const validated = validateBackendUrl(rawUrl);
  try {
    if (!validated) {
      localStorage.removeItem(BACKEND_STORAGE_KEY);
    } else {
      localStorage.setItem(BACKEND_STORAGE_KEY, validated);
    }
  } catch {
    // Ignore storage errors
  }
  return getConfiguredBackendUrl();
}

export function hasConfiguredBackend() {
  return Boolean(getConfiguredBackendUrl());
}

async function requestBackendJson(path, options = {}) {
  const baseUrl = getConfiguredBackendUrl();
  if (!baseUrl) {
    throw new Error("No backend service URL is configured.");
  }

  let response;
  try {
    response = await fetch(`${baseUrl}${path}`, {
      ...options,
      headers: {
        "Content-Type": "application/json",
        ...(options.headers || {}),
      },
    });
  } catch {
    throw new Error(
      `Cannot reach backend at ${baseUrl}. If using a free Render instance, wait ~30–60s for cold-start wake-up and try again.`
    );
  }

  let data = null;
  const contentType = response.headers.get("content-type") || "";
  if (contentType.includes("application/json")) {
    data = await response.json().catch(() => null);
  }

  if (!response.ok) {
    const detail = (data && (data.detail || data.error || data.message)) || `Backend error (${response.status}).`;
    throw new Error(detail);
  }

  return data;
}

export async function checkBackendHealth() {
  return requestBackendJson("/api/health", { method: "GET" });
}

function normalizeBackendCatalog(rawFormats) {
  const mapEntries = (list) =>
    (list || []).map((item) => ({
      format: item.format,
      label: item.label || item.format,
      mimeType: item.mime_type || item.mimeType || "application/octet-stream",
      qualities: (item.qualities || []).map((q) => ({
        value: q.value,
        label: q.label,
        height: q.height ?? null,
        bitrateKbps: q.bitrate_kbps ?? q.bitrateKbps ?? null,
        isOriginal: false,
      })),
    }));

  const video = mapEntries(rawFormats?.video);
  const audio = mapEntries(rawFormats?.audio);
  return {
    video,
    audio,
    hasVideo: Boolean(rawFormats?.has_video ?? video.length > 0),
    hasAudio: Boolean(rawFormats?.has_audio ?? audio.length > 0),
  };
}

export async function analyzeWithBackend(url, authorized) {
  const raw = await requestBackendJson("/api/analyze", {
    method: "POST",
    body: JSON.stringify({ url, authorized }),
  });

  return {
    executionMode: "backend",
    sourceType: raw.source_type || "youtube",
    sourceUrl: raw.source_url || url,
    videoId: raw.video_id || null,
    localFile: null,
    title: raw.title || "Untitled Media",
    author: raw.author || "Authorised Source",
    duration: raw.duration ?? null,
    thumbnail: raw.thumbnail || null,
    sourceExtension: raw.source_extension || null,
    fileSize: raw.content_length ?? null,
    downloadable: true,
    limitationNote: null,
    formats: normalizeBackendCatalog(raw.formats),
  };
}

export async function startBackendDownload({ url, format, quality, videoQuality, audioMode, authorized }) {
  return requestBackendJson("/api/download", {
    method: "POST",
    body: JSON.stringify({
      url,
      format,
      quality,
      video_quality: videoQuality || "balanced",
      audio_mode: audioMode || "192kbps",
      authorized,
    }),
  });
}

export async function fetchBackendJobStatus(jobId) {
  return requestBackendJson(`/api/jobs/${encodeURIComponent(jobId)}`, { method: "GET" });
}

export function getBackendJobFileUrl(jobId) {
  return `${getConfiguredBackendUrl()}/api/jobs/${encodeURIComponent(jobId)}/file`;
}

export function normalizeBackendJobUpdate(job) {
  return {
    jobId: job.job_id,
    stage: job.status || "queued",
    progress: Number(job.progress || 0),
    message: job.message || "Processing…",
    downloadedBytes: job.downloaded_bytes ?? null,
    totalBytes: job.total_bytes ?? null,
    speedBps: job.speed_bps ?? null,
    etaSeconds: job.eta_seconds ?? null,
    fileName: job.file_name || null,
    fileSize: job.file_size ?? null,
    error: job.error || null,
    downloadReady: Boolean(job.download_ready),
  };
}

export function subscribeBackendJob(jobId, { onUpdate, onError }) {
  const baseUrl = getConfiguredBackendUrl();
  const eventsUrl = `${baseUrl}/api/jobs/${encodeURIComponent(jobId)}/events`;
  let closed = false;
  let pollTimer = null;
  let eventSource = null;

  const stop = () => {
    closed = true;
    if (eventSource) {
      eventSource.close();
      eventSource = null;
    }
    if (pollTimer) {
      clearTimeout(pollTimer);
      pollTimer = null;
    }
  };

  const pollOnce = async () => {
    if (closed) return;
    try {
      const state = await fetchBackendJobStatus(jobId);
      if (closed) return;
      const normalized = normalizeBackendJobUpdate(state);
      onUpdate(normalized);
      if (normalized.stage === "completed" || normalized.stage === "failed") {
        stop();
        return;
      }
      pollTimer = setTimeout(pollOnce, 450);
    } catch (err) {
      stop();
      onError(err);
    }
  };

  if (typeof EventSource !== "undefined") {
    eventSource = new EventSource(eventsUrl);
    eventSource.onmessage = (event) => {
      if (closed) return;
      try {
        const payload = normalizeBackendJobUpdate(JSON.parse(event.data));
        onUpdate(payload);
        if (payload.stage === "completed" || payload.stage === "failed") {
          stop();
        }
      } catch {
        // Ignore keepalive / malformed chunk
      }
    };
    eventSource.onerror = () => {
      if (closed) return;
      if (eventSource) {
        eventSource.close();
        eventSource = null;
      }
      pollOnce();
    };
  } else {
    pollOnce();
  }

  return stop;
}
