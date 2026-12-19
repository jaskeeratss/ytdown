/**
 * MediaX Backend API Client
 * No API credentials are ever stored or sent from frontend code.
 */

const BACKEND_STORAGE_KEY = "mediax_backend_url";
const DEFAULT_LOCAL_BACKEND = "http://127.0.0.1:8787";

export function getDefaultBackendUrl() {
  if (typeof window !== "undefined" && window.MEDIAX_BACKEND_URL) {
    return String(window.MEDIAX_BACKEND_URL).replace(/\/+$/, "");
  }
  return DEFAULT_LOCAL_BACKEND;
}

export function getBackendBaseUrl() {
  try {
    const saved = localStorage.getItem(BACKEND_STORAGE_KEY);
    if (saved && /^https?:\/\//i.test(saved)) {
      return saved.replace(/\/+$/, "");
    }
  } catch {
    // Ignore storage access errors.
  }
  return getDefaultBackendUrl();
}

export function setBackendBaseUrl(url) {
  const cleaned = String(url || "").trim().replace(/\/+$/, "");
  try {
    if (!cleaned) {
      localStorage.removeItem(BACKEND_STORAGE_KEY);
    } else {
      localStorage.setItem(BACKEND_STORAGE_KEY, cleaned);
    }
  } catch {
    // Ignore storage errors.
  }
  return getBackendBaseUrl();
}

async function requestJson(path, options = {}) {
  const url = `${getBackendBaseUrl()}${path}`;
  let response;
  try {
    response = await fetch(url, {
      ...options,
      headers: {
        "Content-Type": "application/json",
        ...(options.headers || {}),
      },
    });
  } catch {
    throw new Error(
      `Cannot reach MediaX backend at ${getBackendBaseUrl()}. Ensure the backend service is running or update its URL.`
    );
  }

  let data = null;
  const contentType = response.headers.get("content-type") || "";
  if (contentType.includes("application/json")) {
    data = await response.json().catch(() => null);
  }

  if (!response.ok) {
    const detail = (data && (data.detail || data.error || data.message)) || `Server error (${response.status}).`;
    throw new Error(detail);
  }

  return data;
}

export async function checkBackendHealth() {
  return requestJson("/api/health", { method: "GET" });
}

export async function analyzeMediaUrl(url, authorized) {
  return requestJson("/api/analyze", {
    method: "POST",
    body: JSON.stringify({ url, authorized }),
  });
}

export async function startDownloadJob({ url, format, quality, authorized }) {
  return requestJson("/api/download", {
    method: "POST",
    body: JSON.stringify({ url, format, quality, authorized }),
  });
}

export async function fetchJobStatus(jobId) {
  return requestJson(`/api/jobs/${encodeURIComponent(jobId)}`, { method: "GET" });
}

export function getJobFileDownloadUrl(jobId) {
  return `${getBackendBaseUrl()}/api/jobs/${encodeURIComponent(jobId)}/file`;
}

/**
 * Subscribe to real backend job updates via Server-Sent Events (SSE),
 * with automatic fallback to polling if EventSource closes unexpectedly.
 */
export function subscribeJobProgress(jobId, { onUpdate, onError }) {
  const eventsUrl = `${getBackendBaseUrl()}/api/jobs/${encodeURIComponent(jobId)}/events`;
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

  const startPollingFallback = async () => {
    if (closed) return;
    try {
      const state = await fetchJobStatus(jobId);
      if (closed) return;
      onUpdate(state);
      if (state.status === "completed" || state.status === "failed") {
        stop();
        return;
      }
      pollTimer = setTimeout(startPollingFallback, 450);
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
        const payload = JSON.parse(event.data);
        onUpdate(payload);
        if (payload.status === "completed" || payload.status === "failed") {
          stop();
        }
      } catch {
        // Ignore malformed heartbeat payload.
      }
    };
    eventSource.onerror = () => {
      if (closed) return;
      if (eventSource) {
        eventSource.close();
        eventSource = null;
      }
      startPollingFallback();
    };
  } else {
    startPollingFallback();
  }

  return stop;
}
