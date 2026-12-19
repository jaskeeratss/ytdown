/**
 * MediaX Unified Downloader & Converter Controller
 * Supports:
 * 1) Full 7-step URL-based YouTube & direct media downloading via optional free-tier backend.
 * 2) 100% static client-side FFmpeg WASM conversion for local files, YouTube Studio imports, and CORS URLs.
 */

import {
  analyzeWithBackend,
  getBackendJobFileUrl,
  hasConfiguredBackend,
  startBackendDownload,
  subscribeBackendJob,
} from "./backendClient.js?v=4";
import {
  ProcessingCancelledError,
  cancelActiveProcessing,
  processMediaClientSide,
} from "./ffmpegEngine.js?v=4";
import { VIDEO_AUDIO_OPTIONS, VIDEO_QUALITY_PRESETS } from "./formats.js?v=4";
import { inspectMediaUrl, probeLocalFile } from "./mediaProbe.js?v=4";
import {
  createCustomDropdown,
  formatBytes,
  formatDuration,
  formatEta,
  formatSpeed,
  showToast,
} from "./ui.js?v=4";
import { UrlValidationError, validateMediaUrl } from "./validators.js?v=4";

export function initDownloader({ onOpenBackendSettings } = {}) {
  const form = document.getElementById("analyzeForm");
  const inputDropZone = document.getElementById("inputDropZone");
  const urlBar = document.getElementById("urlBar");
  const urlInput = document.getElementById("mediaUrlInput");
  const clearUrlBtn = document.getElementById("clearUrlBtn");
  const pasteBtn = document.getElementById("pasteBtn");
  const analyzeBtn = document.getElementById("analyzeBtn");
  const analyzeSpinner = document.getElementById("analyzeSpinner");
  const analyzeBtnLabel = document.getElementById("analyzeBtnLabel");
  const authorizedCheckbox = document.getElementById("authorizedCheckbox");
  const chooseLocalFileBtn = document.getElementById("chooseLocalFileBtn");
  const localFileInput = document.getElementById("localFileInput");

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
  const sourceLimitationBanner = document.getElementById("sourceLimitationBanner");
  const sourceLimitationText = document.getElementById("sourceLimitationText");

  const youtubeImportPanel = document.getElementById("youtubeImportPanel");
  const youtubeStudioLink = document.getElementById("youtubeStudioLink");
  const youtubeImportFileBtn = document.getElementById("youtubeImportFileBtn");
  const openBackendFromYtBtn = document.getElementById("openBackendFromYtBtn");
  const conversionConfigSection = document.getElementById("conversionConfigSection");

  const modeVideoBtn = document.getElementById("modeVideoBtn");
  const modeAudioBtn = document.getElementById("modeAudioBtn");
  const qualitySelectLabel = document.getElementById("qualitySelectLabel");
  const videoQualityGroup = document.getElementById("videoQualityGroup");
  const videoAudioGroup = document.getElementById("videoAudioGroup");

  const downloadBtn = document.getElementById("downloadActionBtn");
  const downloadSpinner = document.getElementById("downloadSpinner");
  const downloadIcon = document.getElementById("downloadIcon");
  const downloadBtnText = document.getElementById("downloadBtnText");

  const progressPanel = document.getElementById("progressPanel");
  const progressStageText = document.getElementById("progressStageText");
  const progressPercentText = document.getElementById("progressPercentText");
  const cancelJobBtn = document.getElementById("cancelJobBtn");
  const progressBar = document.getElementById("progressBar");
  const progressFill = document.getElementById("progressFill");
  const progressBytesText = document.getElementById("progressBytesText");
  const progressSpeedEtaText = document.getElementById("progressSpeedEtaText");
  const completedActions = document.getElementById("completedActions");
  const completedFileMeta = document.getElementById("completedFileMeta");
  const saveFileLink = document.getElementById("saveFileLink");

  let currentMedia = null;
  let activeMode = "video";
  let isAnalyzing = false;
  let isProcessing = false;
  let activeDownloadBlobUrl = null;
  let stopBackendSubscription = null;
  let selectedQualityMeta = null;

  const qualityDropdown = createCustomDropdown(document.getElementById("qualityDropdown"), {
    onChange: (selected) => {
      selectedQualityMeta = selected;
      updateDownloadButtonLabel();
    },
  });

  const formatDropdown = createCustomDropdown(document.getElementById("formatDropdown"), {
    onChange: (selected) => {
      syncQualityOptions(selected.value);
      updateDownloadButtonLabel();
    },
  });

  const videoQualityDropdown = createCustomDropdown(document.getElementById("videoQualityDropdown"), {
    onChange: () => updateDownloadButtonLabel(),
  });

  const videoAudioDropdown = createCustomDropdown(document.getElementById("videoAudioDropdown"), {
    onChange: () => updateDownloadButtonLabel(),
  });

  videoQualityDropdown.setOptions(
    VIDEO_QUALITY_PRESETS.map((p) => ({ value: p.value, label: p.label })),
    "balanced"
  );
  videoAudioDropdown.setOptions(
    VIDEO_AUDIO_OPTIONS.map((a) => ({ value: a.value, label: a.label })),
    "192kbps"
  );

  function revokeActiveBlobUrl() {
    if (activeDownloadBlobUrl) {
      URL.revokeObjectURL(activeDownloadBlobUrl);
      activeDownloadBlobUrl = null;
    }
    saveFileLink.removeAttribute("href");
  }

  function stopAnyActiveJob() {
    cancelActiveProcessing();
    if (stopBackendSubscription) {
      stopBackendSubscription();
      stopBackendSubscription = null;
    }
  }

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
    chooseLocalFileBtn.disabled = busy;
    urlInput.readOnly = busy;
    analyzeSpinner.hidden = !busy;
    analyzeBtnLabel.textContent = busy ? "Analyzing…" : "Analyze";
    skeletonCard.hidden = !busy;
    if (busy) {
      resultCard.hidden = true;
    }
  }

  function setProcessingState(busy) {
    isProcessing = busy;
    downloadBtn.disabled = busy || !currentMedia?.downloadable;
    analyzeBtn.disabled = busy;
    chooseLocalFileBtn.disabled = busy;
    modeVideoBtn.disabled = busy || !(currentMedia?.formats?.hasVideo);
    modeAudioBtn.disabled = busy || !(currentMedia?.formats?.hasAudio);
    formatDropdown.setDisabled(busy);
    qualityDropdown.setDisabled(busy);
    videoQualityDropdown.setDisabled(busy);
    videoAudioDropdown.setDisabled(busy);
    downloadSpinner.hidden = !busy;
    downloadIcon.hidden = busy;
    cancelJobBtn.hidden = !busy;
    updateDownloadButtonLabel();
  }

  function updateDownloadButtonLabel() {
    if (isProcessing) {
      downloadBtnText.textContent = "Processing…";
      return;
    }
    const fmt = formatDropdown.getValue();
    if (!fmt) {
      downloadBtnText.textContent = "Download";
      return;
    }
    const isLocal = currentMedia?.sourceType === "local";
    const isBackend = currentMedia?.executionMode === "backend";
    const sameAsSource = (currentMedia?.sourceExtension || "").toUpperCase() === fmt;
    const isDefaultVideoSettings =
      activeMode === "audio" ||
      (videoQualityDropdown.getValue() === "balanced" && videoAudioDropdown.getValue() === "192kbps");

    if (isLocal) {
      downloadBtnText.textContent =
        sameAsSource && (selectedQualityMeta?.isOriginal || activeMode === "audio") && isDefaultVideoSettings
          ? `Export ${fmt}`
          : `Convert to ${fmt}`;
    } else if (isBackend) {
      downloadBtnText.textContent = `Download ${fmt}`;
    } else {
      downloadBtnText.textContent =
        sameAsSource && (selectedQualityMeta?.isOriginal || activeMode === "audio") && isDefaultVideoSettings
          ? `Download ${fmt}`
          : `Convert & Download ${fmt}`;
    }
  }

  function resetProgressPanel() {
    stopAnyActiveJob();
    revokeActiveBlobUrl();
    progressPanel.hidden = true;
    progressPanel.setAttribute("data-state", "queued");
    progressFill.style.width = "0%";
    progressBar.setAttribute("aria-valuenow", "0");
    progressPercentText.textContent = "0%";
    progressStageText.textContent = "Preparing…";
    progressBytesText.textContent = "—";
    progressSpeedEtaText.textContent = "";
    completedActions.hidden = true;
    cancelJobBtn.hidden = true;
  }

  function syncFormatOptionsForMode(mode) {
    if (!currentMedia || !currentMedia.formats) return;
    const list = mode === "video" ? currentMedia.formats.video : currentMedia.formats.audio;
    const options = (list || []).map((item) => ({
      value: item.format,
      label: item.format,
      qualities: item.qualities || [],
    }));
    const sourceExt = (currentMedia.sourceExtension || "").toUpperCase();
    const preferred =
      options.find((o) => o.value === sourceExt)?.value ||
      (mode === "video" ? "MP4" : "MP3");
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
      isOriginal: Boolean(q.isOriginal),
    }));
    qualityDropdown.setOptions(qualities);
    selectedQualityMeta = qualities[0] || null;
  }

  function setMode(mode) {
    if (!currentMedia?.formats) return;
    if (mode === "video" && !currentMedia.formats.hasVideo) return;
    if (mode === "audio" && !currentMedia.formats.hasAudio) return;

    activeMode = mode;
    modeVideoBtn.setAttribute("aria-pressed", String(mode === "video"));
    modeAudioBtn.setAttribute("aria-pressed", String(mode === "audio"));

    const isVideoMode = mode === "video";
    qualitySelectLabel.textContent = isVideoMode ? "Resolution" : "Audio Bitrate";
    videoQualityGroup.hidden = !isVideoMode;
    videoAudioGroup.hidden = !isVideoMode;

    syncFormatOptionsForMode(mode);
  }

  function renderMediaResult(data) {
    currentMedia = data;
    resetProgressPanel();

    mediaTitle.textContent = data.title || "Untitled Media";
    mediaAuthor.textContent = data.author || "Media source";

    if (data.sourceType === "youtube" && data.executionMode === "backend") {
      mediaSourceBadge.textContent = "YouTube (Backend)";
    } else if (data.sourceType === "youtube") {
      mediaSourceBadge.textContent = "YouTube Metadata";
    } else if (data.sourceType === "local") {
      mediaSourceBadge.textContent = "Local File";
    } else {
      mediaSourceBadge.textContent = "Direct Media";
    }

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
    if (data.height) {
      mediaResolutionSummary.textContent = `${data.width}×${data.height}`;
    } else if (data.formats?.hasVideo && topVideoQuality) {
      mediaResolutionSummary.textContent =
        data.executionMode === "backend" ? `Max ${topVideoQuality}` : topVideoQuality;
    } else if (data.fileSize) {
      mediaResolutionSummary.textContent = formatBytes(data.fileSize);
    } else if (data.formats?.hasAudio) {
      mediaResolutionSummary.textContent = "Audio stream";
    } else {
      mediaResolutionSummary.textContent = "Metadata only";
    }

    if (data.limitationNote) {
      sourceLimitationText.textContent = data.limitationNote;
      sourceLimitationBanner.hidden = false;
    } else {
      sourceLimitationText.textContent = "";
      sourceLimitationBanner.hidden = true;
    }

    if (data.sourceType === "youtube" && data.executionMode !== "backend") {
      youtubeStudioLink.href = data.youtubeStudioUrl || "https://studio.youtube.com";
      youtubeImportPanel.hidden = false;
    } else {
      youtubeImportPanel.hidden = true;
    }

    const canConvertOrDownload = Boolean(data.downloadable && (data.formats?.hasVideo || data.formats?.hasAudio));
    conversionConfigSection.hidden = !canConvertOrDownload;
    downloadBtn.hidden = !canConvertOrDownload;

    if (canConvertOrDownload) {
      modeVideoBtn.disabled = !data.formats.hasVideo;
      modeAudioBtn.disabled = !data.formats.hasAudio;
      videoQualityDropdown.setValue("balanced", false);
      videoAudioDropdown.setValue("192kbps", false);
      const initialMode = data.formats.hasVideo ? "video" : "audio";
      setMode(initialMode);
    }

    setProcessingState(false);
    resultCard.hidden = false;
  }

  function renderProgressUpdate(update) {
    progressPanel.hidden = false;
    const state = update.stage === "loading" ? "downloading" : update.stage || "queued";
    progressPanel.setAttribute("data-state", state);

    const pct = Math.max(0, Math.min(100, Number(update.progress || 0)));
    const pctRounded = Math.round(pct);
    progressFill.style.width = `${pct}%`;
    progressBar.setAttribute("aria-valuenow", String(pctRounded));
    progressPercentText.textContent = `${pctRounded}%`;
    progressStageText.textContent = update.message || "Processing…";

    if (update.downloadedBytes && update.totalBytes) {
      progressBytesText.textContent = `${formatBytes(update.downloadedBytes)} / ${formatBytes(update.totalBytes)}`;
    } else if (update.downloadedBytes) {
      progressBytesText.textContent = `${formatBytes(update.downloadedBytes)} transferred`;
    } else if (update.fileSize) {
      progressBytesText.textContent = `Output: ${formatBytes(update.fileSize)}`;
    } else {
      progressBytesText.textContent =
        update.stage === "converting" ? "Transcoding media" : "Preparing stream";
    }

    const metaParts = [];
    if (update.speedBps) metaParts.push(formatSpeed(update.speedBps));
    if (update.etaSeconds !== null && update.etaSeconds !== undefined) metaParts.push(formatEta(update.etaSeconds));
    progressSpeedEtaText.textContent = metaParts.join(" · ");
  }

  function triggerBrowserSave(href, fileName, fileSize) {
    saveFileLink.href = href;
    saveFileLink.setAttribute("rel", "noopener noreferrer");
    saveFileLink.setAttribute("download", fileName || "mediax-download");
    completedFileMeta.textContent = `${fileName || "File ready"} (${formatBytes(fileSize || 0)})`;
    completedActions.hidden = false;
    showToast(`${fileName || "Media"} is ready.`, "success");

    const tempAnchor = document.createElement("a");
    tempAnchor.href = href;
    tempAnchor.rel = "noopener noreferrer";
    tempAnchor.download = fileName || "mediax-download";
    tempAnchor.style.display = "none";
    document.body.appendChild(tempAnchor);
    tempAnchor.click();
    setTimeout(() => tempAnchor.remove(), 1000);
  }

  async function handleLocalFile(file) {
    if (!file || isAnalyzing || isProcessing) return;
    if (!authorizedCheckbox.checked) {
      const msg = "Please confirm that you own or are authorised to process this media.";
      showInlineError(msg);
      showToast(msg, "warning");
      return;
    }

    showInlineError("");
    resetProgressPanel();
    setAnalyzingState(true);

    try {
      const data = await probeLocalFile(file);
      urlInput.value = file.name;
      updateClearButton();
      renderMediaResult(data);
      showToast(`Loaded "${file.name}" locally.`, "success", 2400);
    } catch (err) {
      const msg = err?.message || "Could not inspect the selected file.";
      showInlineError(msg);
      showToast(msg, "error", 5000);
    } finally {
      setAnalyzingState(false);
    }
  }

  urlInput.addEventListener("input", () => {
    updateClearButton();
    if (!inlineError.hidden) showInlineError("");
  });

  clearUrlBtn.addEventListener("click", () => {
    urlInput.value = "";
    localFileInput.value = "";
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

  const triggerLocalFilePicker = () => {
    localFileInput.value = "";
    localFileInput.click();
  };

  chooseLocalFileBtn.addEventListener("click", triggerLocalFilePicker);
  youtubeImportFileBtn.addEventListener("click", triggerLocalFilePicker);
  if (openBackendFromYtBtn && typeof onOpenBackendSettings === "function") {
    openBackendFromYtBtn.addEventListener("click", onOpenBackendSettings);
  }

  localFileInput.addEventListener("change", (e) => {
    const file = e.target.files?.[0];
    if (file) handleLocalFile(file);
  });

  [inputDropZone, resultCard].forEach((zone) => {
    ["dragenter", "dragover"].forEach((evtName) => {
      zone.addEventListener(evtName, (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (!isAnalyzing && !isProcessing) {
          inputDropZone.classList.add("is-dragover");
        }
      });
    });

    ["dragleave", "drop"].forEach((evtName) => {
      zone.addEventListener(evtName, (e) => {
        e.preventDefault();
        e.stopPropagation();
        inputDropZone.classList.remove("is-dragover");
      });
    });

    zone.addEventListener("drop", (e) => {
      const file = e.dataTransfer?.files?.[0];
      if (file) handleLocalFile(file);
    });
  });

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (isAnalyzing || isProcessing) return;

    if (!authorizedCheckbox.checked) {
      const msg = "Please confirm that you own or are authorised to process this media.";
      showInlineError(msg);
      showToast(msg, "warning");
      return;
    }

    let validated;
    try {
      validated = validateMediaUrl(urlInput.value);
    } catch (err) {
      const msg = err instanceof UrlValidationError ? err.message : "Invalid URL.";
      showInlineError(msg);
      showToast(msg, "error");
      return;
    }

    showInlineError("");
    resetProgressPanel();
    setAnalyzingState(true);

    try {
      const data = hasConfiguredBackend()
        ? await analyzeWithBackend(validated.normalizedUrl, true)
        : await inspectMediaUrl(validated);
      renderMediaResult(data);
    } catch (err) {
      const msg = err?.message || "Failed to inspect media URL.";
      showInlineError(msg);
      showToast(msg, "error", 5500);
    } finally {
      setAnalyzingState(false);
    }
  });

  modeVideoBtn.addEventListener("click", () => setMode("video"));
  modeAudioBtn.addEventListener("click", () => setMode("audio"));

  cancelJobBtn.addEventListener("click", () => {
    stopAnyActiveJob();
    setProcessingState(false);
    progressPanel.setAttribute("data-state", "failed");
    progressStageText.textContent = "Processing cancelled.";
    progressSpeedEtaText.textContent = "";
    showToast("Processing cancelled.", "warning", 2800);
  });

  downloadBtn.addEventListener("click", async () => {
    if (!currentMedia || !currentMedia.downloadable || isProcessing || isAnalyzing) return;
    if (!authorizedCheckbox.checked) {
      const msg = "Please confirm authorisation before continuing.";
      showInlineError(msg);
      showToast(msg, "warning");
      return;
    }

    const format = formatDropdown.getValue();
    const quality = qualityDropdown.getValue();
    const videoQuality = videoQualityDropdown.getValue() || "balanced";
    const audioMode = videoAudioDropdown.getValue() || "192kbps";

    if (!format) {
      showToast("Please select a supported output format.", "warning");
      return;
    }

    resetProgressPanel();
    setProcessingState(true);
    progressPanel.hidden = false;

    if (currentMedia.executionMode === "backend") {
      renderProgressUpdate({
        stage: "downloading",
        progress: 1,
        message: "Starting backend job…",
      });

      try {
        const job = await startBackendDownload({
          url: currentMedia.sourceUrl || urlInput.value.trim(),
          format,
          quality: quality || "best",
          videoQuality,
          audioMode,
          authorized: true,
        });

        stopBackendSubscription = subscribeBackendJob(job.job_id, {
          onUpdate: (update) => {
            renderProgressUpdate(update);
            if (update.stage === "completed") {
              setProcessingState(false);
              const fileUrl = getBackendJobFileUrl(update.jobId);
              triggerBrowserSave(fileUrl, update.fileName, update.fileSize);
            } else if (update.stage === "failed") {
              setProcessingState(false);
              completedActions.hidden = true;
              showToast(update.error || "Backend processing failed.", "error", 6000);
            }
          },
          onError: (err) => {
            setProcessingState(false);
            progressPanel.setAttribute("data-state", "failed");
            progressStageText.textContent = err?.message || "Lost connection to backend job stream.";
            showToast(progressStageText.textContent, "error");
          },
        });
      } catch (err) {
        setProcessingState(false);
        progressPanel.hidden = true;
        const msg = err?.message || "Could not start backend download.";
        showToast(msg, "error", 5500);
      }
      return;
    }

    renderProgressUpdate({
      stage: "downloading",
      progress: 1,
      message: "Preparing browser processor…",
    });

    try {
      const result = await processMediaClientSide({
        media: currentMedia,
        targetFormat: format,
        quality: quality || "source",
        isOriginalQuality: Boolean(selectedQualityMeta?.isOriginal),
        videoQuality,
        audioMode,
        onUpdate: (update) => renderProgressUpdate(update),
      });

      revokeActiveBlobUrl();
      activeDownloadBlobUrl = URL.createObjectURL(result.blob);
      setProcessingState(false);
      triggerBrowserSave(activeDownloadBlobUrl, result.fileName, result.blob.size);
    } catch (err) {
      setProcessingState(false);
      if (err instanceof ProcessingCancelledError) {
        return;
      }
      progressPanel.setAttribute("data-state", "failed");
      const msg = err?.message || "Media processing failed.";
      progressStageText.textContent = msg;
      completedActions.hidden = true;
      showToast(msg, "error", 6000);
    }
  });

  window.addEventListener("beforeunload", () => {
    stopAnyActiveJob();
    revokeActiveBlobUrl();
  });
}
