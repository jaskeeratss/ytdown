/**
 * MediaX Downloader Workflow Controller
 * Handles URL validation, Paste, Analyze, Format/Quality selection,
 * and real SSE/polling job progress + file retrieval.
 * Completely independent from theme logic.
 */

import {
  analyzeMediaUrl,
  getJobFileDownloadUrl,
  startDownloadJob,
  subscribeJobProgress,
} from "./api.js";
import {
  createCustomDropdown,
  formatBytes,
  formatDuration,
  formatEta,
  formatSpeed,
  showToast,
} from "./ui.js";

function validateClientUrl(raw) {
  const value = (raw || "").trim();
  if (!value) {
    return { ok: false, error: "Please paste or enter a media URL first." };
  }
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    return { ok: false, error: "That doesn't look like a valid URL. Include https:// or http://." };
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { ok: false, error: "Only http:// and https:// URLs are supported." };
  }
  return { ok: true, url: value };
}

export function initDownloader() {
  const form = document.getElementById("analyzeForm");
  const urlBar = document.getElementById("urlBar");
  const urlInput = document.getElementById("mediaUrlInput");
  const clearUrlBtn = document.getElementById("clearUrlBtn");
  const pasteBtn = document.getElementById("pasteBtn");
  const analyzeBtn = document.getElementById("analyzeBtn");
  const analyzeSpinner = document.getElementById("analyzeSpinner");
  const analyzeBtnLabel = document.getElementById("analyzeBtnLabel");
  const authorizedCheckbox = document.getElementById("authorizedCheckbox");

  const inlineError = document.getElementById("urlInlineError");
  const inlineErrorText = document.getElementById("urlInlineErrorText");
  const skeletonCard = document.getElementById("analyzeSkeleton");
  const resultCard = document.getElementById("resultCard");

  const mediaThumb = document.getElementById("mediaThumb");
  const mediaThumbFallback = document.getElementById("mediaThumbFallback");
  const mediaDuration = document.getElementById("mediaDuration");
  const mediaSourceBadge = document.getElementById("mediaSourceBadge");
  const mediaResolutionSummary = document.getElementById("mediaResolutionSummary");
  const mediaTitle = document.getElementById("mediaTitle");
  const mediaAuthor = document.getElementById("mediaAuthor");

  const modeVideoBtn = document.getElementById("modeVideoBtn");
  const modeAudioBtn = document.getElementById("modeAudioBtn");
  const downloadBtn = document.getElementById("downloadActionBtn");
  const downloadSpinner = document.getElementById("downloadSpinner");
  const downloadIcon = document.getElementById("downloadIcon");
  const downloadBtnText = document.getElementById("downloadBtnText");

  const progressPanel = document.getElementById("progressPanel");
  const progressStageText = document.getElementById("progressStageText");
  const progressPercentText = document.getElementById("progressPercentText");
  const progressBar = document.getElementById("progressBar");
  const progressFill = document.getElementById("progressFill");
  const progressBytesText = document.getElementById("progressBytesText");
  const progressSpeedEtaText = document.getElementById("progressSpeedEtaText");
  const completedActions = document.getElementById("completedActions");
  const completedFileMeta = document.getElementById("completedFileMeta");
  const saveFileLink = document.getElementById("saveFileLink");

  let currentMedia = null;
  let activeMode = "video";
  let stopJobSubscription = null;
  let isAnalyzing = false;
  let isDownloading = false;

  const qualityDropdown = createCustomDropdown(document.getElementById("qualityDropdown"), {
    onChange: () => updateDownloadButtonLabel(),
  });

  const formatDropdown = createCustomDropdown(document.getElementById("formatDropdown"), {
    onChange: (selected) => {
      syncQualityOptions(selected.value);
      updateDownloadButtonLabel();
    },
  });

  function showInlineError(message) {
    if (!message) {
      inlineError.hidden = true;
      urlBar.classList.remove("has-error");
      inlineErrorText.textContent = "";
      return;
    }
    inlineErrorText.textContent = message;
    inlineError.hidden = false;
    urlBar.classList.add("has-error");
  }

  function updateClearButton() {
    clearUrlBtn.hidden = urlInput.value.trim().length === 0;
  }

  function setAnalyzingState(busy) {
    isAnalyzing = busy;
    analyzeBtn.disabled = busy;
    pasteBtn.disabled = busy;
    urlInput.readOnly = busy;
    analyzeSpinner.hidden = !busy;
    analyzeBtnLabel.textContent = busy ? "Analyzing…" : "Analyze";
    skeletonCard.hidden = !busy;
    if (busy) {
      resultCard.hidden = true;
    }
  }

  function setDownloadingState(busy) {
    isDownloading = busy;
    downloadBtn.disabled = busy;
    modeVideoBtn.disabled = busy || !(currentMedia?.formats?.has_video);
    modeAudioBtn.disabled = busy || !(currentMedia?.formats?.has_audio);
    formatDropdown.setDisabled(busy);
    qualityDropdown.setDisabled(busy);
    downloadSpinner.hidden = !busy;
    downloadIcon.hidden = busy;
    updateDownloadButtonLabel();
  }

  function updateDownloadButtonLabel() {
    if (isDownloading) {
      downloadBtnText.textContent = "Processing…";
      return;
    }
    const fmt = formatDropdown.getValue();
    downloadBtnText.textContent = fmt ? `Download ${fmt}` : "Download";
  }

  function resetProgressPanel() {
    if (stopJobSubscription) {
      stopJobSubscription();
      stopJobSubscription = null;
    }
    progressPanel.hidden = true;
    progressPanel.setAttribute("data-state", "queued");
    progressFill.style.width = "0%";
    progressBar.setAttribute("aria-valuenow", "0");
    progressPercentText.textContent = "0%";
    progressStageText.textContent = "Preparing…";
    progressBytesText.textContent = "—";
    progressSpeedEtaText.textContent = "";
    completedActions.hidden = true;
  }

  function syncFormatOptionsForMode(mode) {
    if (!currentMedia || !currentMedia.formats) return;
    const list = mode === "video" ? currentMedia.formats.video : currentMedia.formats.audio;
    const options = (list || []).map((item) => ({
      value: item.format,
      label: item.format,
      qualities: item.qualities || [],
    }));
    const preferred = mode === "video" ? "MP4" : "MP3";
    formatDropdown.setOptions(options, preferred);
    syncQualityOptions(formatDropdown.getValue());
    updateDownloadButtonLabel();
  }

  function syncQualityOptions(selectedFormat) {
    if (!currentMedia || !currentMedia.formats) return;
    const list = activeMode === "video" ? currentMedia.formats.video : currentMedia.formats.audio;
    const match = (list || []).find((item) => item.format === selectedFormat);
    const qualities = (match?.qualities || []).map((q) => ({
      value: q.value,
      label: q.label,
    }));
    qualityDropdown.setOptions(qualities);
  }

  function setMode(mode) {
    if (!currentMedia?.formats) return;
    if (mode === "video" && !currentMedia.formats.has_video) return;
    if (mode === "audio" && !currentMedia.formats.has_audio) return;

    activeMode = mode;
    modeVideoBtn.setAttribute("aria-pressed", String(mode === "video"));
    modeAudioBtn.setAttribute("aria-pressed", String(mode === "audio"));
    syncFormatOptionsForMode(mode);
  }

  function renderMediaResult(data) {
    currentMedia = data;
    resetProgressPanel();

    mediaTitle.textContent = data.title || "Untitled Media";
    mediaAuthor.textContent = data.author || "Authorised source";
    mediaSourceBadge.textContent = data.source_type === "youtube" ? "YouTube" : "Direct Media";

    const durationStr = formatDuration(data.duration);
    if (durationStr) {
      mediaDuration.textContent = durationStr;
      mediaDuration.hidden = false;
    } else {
      mediaDuration.hidden = true;
    }

    if (data.thumbnail) {
      mediaThumb.onerror = () => {
        mediaThumb.hidden = true;
        mediaThumbFallback.hidden = false;
      };
      mediaThumb.src = data.thumbnail;
      mediaThumb.alt = `${data.title || "Media"} thumbnail`;
      mediaThumb.hidden = false;
      mediaThumbFallback.hidden = true;
    } else {
      mediaThumb.onerror = null;
      mediaThumb.hidden = true;
      mediaThumb.removeAttribute("src");
      mediaThumbFallback.hidden = false;
    }

    const videoFormats = data.formats?.video || [];
    const topVideoQuality = videoFormats[0]?.qualities?.[0]?.label;
    if (data.formats?.has_video && topVideoQuality) {
      mediaResolutionSummary.textContent = `Max ${topVideoQuality}`;
    } else if (data.formats?.has_audio) {
      mediaResolutionSummary.textContent = "Audio stream";
    } else {
      mediaResolutionSummary.textContent = "Verified";
    }

    modeVideoBtn.disabled = !data.formats?.has_video;
    modeAudioBtn.disabled = !data.formats?.has_audio;

    const initialMode = data.formats?.has_video ? "video" : "audio";
    setMode(initialMode);
    setDownloadingState(false);

    resultCard.hidden = false;
  }

  function renderJobUpdate(job) {
    progressPanel.hidden = false;
    progressPanel.setAttribute("data-state", job.status || "queued");

    const pct = Math.max(0, Math.min(100, Number(job.progress || 0)));
    const pctRounded = Math.round(pct);
    progressFill.style.width = `${pct}%`;
    progressBar.setAttribute("aria-valuenow", String(pctRounded));
    progressPercentText.textContent = `${pctRounded}%`;
    progressStageText.textContent = job.message || "Processing…";

    if (job.downloaded_bytes && job.total_bytes) {
      progressBytesText.textContent = `${formatBytes(job.downloaded_bytes)} / ${formatBytes(job.total_bytes)}`;
    } else if (job.downloaded_bytes) {
      progressBytesText.textContent = `${formatBytes(job.downloaded_bytes)} transferred`;
    } else if (job.file_size) {
      progressBytesText.textContent = `Output: ${formatBytes(job.file_size)}`;
    } else {
      progressBytesText.textContent = job.status === "converting" ? "Transcoding via FFmpeg" : "Initializing stream";
    }

    const metaParts = [];
    if (job.speed_bps) metaParts.push(formatSpeed(job.speed_bps));
    if (job.eta_seconds !== null && job.eta_seconds !== undefined) metaParts.push(formatEta(job.eta_seconds));
    progressSpeedEtaText.textContent = metaParts.join(" · ");

    if (job.status === "completed") {
      setDownloadingState(false);
      const downloadUrl = getJobFileDownloadUrl(job.job_id);
      saveFileLink.href = downloadUrl;
      saveFileLink.setAttribute("rel", "noopener noreferrer");
      saveFileLink.setAttribute("download", job.file_name || "mediax-download");
      completedFileMeta.textContent = `${job.file_name || "File ready"} (${formatBytes(job.file_size || 0)})`;
      completedActions.hidden = false;
      showToast(`${job.file_name || "Media"} is ready.`, "success");

      // Trigger browser save automatically once completed
      const tempAnchor = document.createElement("a");
      tempAnchor.href = downloadUrl;
      tempAnchor.rel = "noopener noreferrer";
      tempAnchor.download = job.file_name || "mediax-download";
      tempAnchor.style.display = "none";
      document.body.appendChild(tempAnchor);
      tempAnchor.click();
      tempAnchor.remove();
    } else if (job.status === "failed") {
      setDownloadingState(false);
      completedActions.hidden = true;
      const errMsg = job.error || "Media processing failed.";
      showToast(errMsg, "error", 6000);
    }
  }

  // Event Listeners
  urlInput.addEventListener("input", () => {
    updateClearButton();
    if (!inlineError.hidden) showInlineError("");
  });

  clearUrlBtn.addEventListener("click", () => {
    urlInput.value = "";
    updateClearButton();
    showInlineError("");
    urlInput.focus();
  });

  pasteBtn.addEventListener("click", async () => {
    if (!navigator.clipboard || !navigator.clipboard.readText) {
      showToast("Clipboard access is unavailable in this browser. Paste manually with Ctrl/Cmd+V.", "warning");
      urlInput.focus();
      return;
    }
    try {
      const text = await navigator.clipboard.readText();
      if (!text || !text.trim()) {
        showToast("Clipboard is empty.", "warning");
        return;
      }
      urlInput.value = text.trim();
      updateClearButton();
      showInlineError("");
      urlInput.focus();
      showToast("URL pasted from clipboard.", "info", 2200);
    } catch {
      showToast("Clipboard permission denied. Paste manually into the URL field.", "warning");
      urlInput.focus();
    }
  });

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (isAnalyzing || isDownloading) return;

    const check = validateClientUrl(urlInput.value);
    if (!check.ok) {
      showInlineError(check.error);
      showToast(check.error, "error");
      return;
    }

    if (!authorizedCheckbox.checked) {
      const msg = "Please confirm that you own or are authorised to download this media.";
      showInlineError(msg);
      showToast(msg, "warning");
      return;
    }

    showInlineError("");
    resetProgressPanel();
    setAnalyzingState(true);

    try {
      const data = await analyzeMediaUrl(check.url, true);
      renderMediaResult(data);
    } catch (err) {
      const msg = err?.message || "Failed to analyze media URL.";
      showInlineError(msg);
      showToast(msg, "error", 5500);
    } finally {
      setAnalyzingState(false);
    }
  });

  modeVideoBtn.addEventListener("click", () => setMode("video"));
  modeAudioBtn.addEventListener("click", () => setMode("audio"));

  downloadBtn.addEventListener("click", async () => {
    if (!currentMedia || isDownloading || isAnalyzing) return;
    if (!authorizedCheckbox.checked) {
      const msg = "Please confirm download authorisation before continuing.";
      showInlineError(msg);
      showToast(msg, "warning");
      return;
    }

    const format = formatDropdown.getValue();
    const quality = qualityDropdown.getValue();
    if (!format) {
      showToast("Please select a supported output format.", "warning");
      return;
    }

    resetProgressPanel();
    setDownloadingState(true);
    progressPanel.hidden = false;
    progressStageText.textContent = "Starting job…";

    try {
      const job = await startDownloadJob({
        url: currentMedia.source_url || urlInput.value.trim(),
        format,
        quality: quality || "best",
        authorized: true,
      });

      renderJobUpdate(job);
      stopJobSubscription = subscribeJobProgress(job.job_id, {
        onUpdate: (nextState) => renderJobUpdate(nextState),
        onError: (err) => {
          setDownloadingState(false);
          progressPanel.setAttribute("data-state", "failed");
          progressStageText.textContent = err?.message || "Lost connection to job stream.";
          showToast(progressStageText.textContent, "error");
        },
      });
    } catch (err) {
      setDownloadingState(false);
      progressPanel.hidden = true;
      const msg = err?.message || "Could not start download job.";
      showToast(msg, "error", 5500);
    }
  });
}
