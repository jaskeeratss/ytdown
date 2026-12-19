/**
 * Client-Side Media Download & FFmpeg WebAssembly Conversion Engine
 * - Runs completely in the browser (GitHub Pages compatible; no SharedArrayBuffer required).
 * - Uses same-origin @ffmpeg/ffmpeg worker + single-threaded @ffmpeg/core@0.12.6 WASM.
 * - Reports real fetch byte progress and real FFmpeg conversion progress.
 * - Supports genuine cancellation (AbortController + Worker termination) and memory cleanup.
 */

import { FFmpeg } from "../vendor/ffmpeg/classes.js";
import { FORMAT_SPECS, LOSSLESS_AUDIO_FORMATS } from "./formats.js";

const CORE_CDN_BASES = [
  "https://cdn.jsdelivr.net/npm/@ffmpeg/core@0.12.6/dist/esm",
  "https://unpkg.com/@ffmpeg/core@0.12.6/dist/esm",
];

const MAX_WASM_INPUT_BYTES = 450 * 1024 * 1024; // ~450 MB safe browser WASM memory ceiling

let ffmpegInstance = null;
let cachedCoreBlobUrl = null;
let cachedWasmBlobUrl = null;
let activeAbortController = null;
let isExecRunning = false;

export class ProcessingCancelledError extends Error {
  constructor() {
    super("Processing was cancelled.");
    this.name = "ProcessingCancelledError";
  }
}

function sanitizeFilename(name, fallback = "mediax_output") {
  const cleaned = (name || "")
    .trim()
    .replace(/[\\/:*?"<>|\x00-\x1f]+/g, "_")
    .replace(/\s+/g, " ")
    .replace(/^[. ]+|[. ]+$/g, "");
  return (cleaned || fallback).slice(0, 120);
}

function parseQualityHeight(quality) {
  const match = (quality || "").trim().toLowerCase().match(/^(\d{3,4})p$/);
  return match ? Number(match[1]) : null;
}

function parseQualityBitrate(quality) {
  const match = (quality || "").trim().toLowerCase().match(/^(\d{2,3})kbps$/);
  return match ? Number(match[1]) : null;
}

async function fetchAsUint8Array(url, { signal, onProgress } = {}) {
  const response = await fetch(url, { mode: "cors", signal });
  if (!response.ok) {
    throw new Error(`Failed to fetch resource (HTTP ${response.status}).`);
  }

  const totalHeader = response.headers.get("content-length");
  const totalBytes = totalHeader && /^\d+$/.test(totalHeader) ? Number(totalHeader) : null;

  if (!response.body) {
    const buf = new Uint8Array(await response.arrayBuffer());
    if (onProgress) onProgress({ receivedBytes: buf.byteLength, totalBytes: buf.byteLength, ratio: 1 });
    return buf;
  }

  const reader = response.body.getReader();
  const chunks = [];
  let receivedBytes = 0;
  const startedAt = performance.now();

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value && value.byteLength > 0) {
      chunks.push(value);
      receivedBytes += value.byteLength;
      if (onProgress) {
        const elapsedSec = Math.max(0.1, (performance.now() - startedAt) / 1000);
        const speedBps = receivedBytes / elapsedSec;
        const ratio = totalBytes && totalBytes > 0 ? Math.min(1, receivedBytes / totalBytes) : null;
        const etaSeconds = totalBytes && speedBps > 0 ? Math.max(0, (totalBytes - receivedBytes) / speedBps) : null;
        onProgress({ receivedBytes, totalBytes, ratio, speedBps, etaSeconds });
      }
    }
  }

  const output = new Uint8Array(receivedBytes);
  let offset = 0;
  for (const chunk of chunks) {
    output.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return output;
}

async function fetchCoreAssetWithFallback(filename, mimeType, signal, onProgress) {
  let lastError = null;
  for (const base of CORE_CDN_BASES) {
    try {
      const bytes = await fetchAsUint8Array(`${base}/${filename}`, { signal, onProgress });
      const blob = new Blob([bytes], { type: mimeType });
      return URL.createObjectURL(blob);
    } catch (err) {
      if (err?.name === "AbortError") throw err;
      lastError = err;
    }
  }
  throw new Error(
    `Could not download browser FFmpeg engine (${filename}). Check your internet connection. ${lastError?.message || ""}`.trim()
  );
}

async function ensureFfmpegLoaded(signal, onUpdate) {
  if (ffmpegInstance && ffmpegInstance.loaded) {
    return ffmpegInstance;
  }

  ffmpegInstance = new FFmpeg();

  if (!cachedCoreBlobUrl) {
    onUpdate({
      stage: "loading",
      progress: 2,
      message: "Loading FFmpeg core script…",
    });
    cachedCoreBlobUrl = await fetchCoreAssetWithFallback("ffmpeg-core.js", "text/javascript", signal);
  }

  if (!cachedWasmBlobUrl) {
    cachedWasmBlobUrl = await fetchCoreAssetWithFallback(
      "ffmpeg-core.wasm",
      "application/wasm",
      signal,
      ({ receivedBytes, totalBytes, ratio, speedBps, etaSeconds }) => {
        const pct = ratio !== null ? Math.round(ratio * 100) : 0;
        onUpdate({
          stage: "loading",
          progress: ratio !== null ? Math.round(5 + ratio * 25) : 12,
          downloadedBytes: receivedBytes,
          totalBytes,
          speedBps,
          etaSeconds,
          message: totalBytes ? `Loading FFmpeg WebAssembly (${pct}%)…` : "Loading FFmpeg WebAssembly…",
        });
      }
    );
  }

  onUpdate({
    stage: "loading",
    progress: 32,
    message: "Initializing WebAssembly worker…",
  });

  await ffmpegInstance.load(
    {
      coreURL: cachedCoreBlobUrl,
      wasmURL: cachedWasmBlobUrl,
    },
    { signal }
  );

  return ffmpegInstance;
}

function buildFfmpegArgs({ inputName, outputName, targetFormat, quality }) {
  const spec = FORMAT_SPECS[targetFormat];
  if (!spec) {
    throw new Error(`Unsupported target format: ${targetFormat}`);
  }

  const args = ["-i", inputName];

  if (spec.mediaKind === "audio") {
    args.push("-vn");
    if (spec.audioCodec) args.push("-c:a", spec.audioCodec);
    if (!LOSSLESS_AUDIO_FORMATS.has(targetFormat)) {
      const bitrate = parseQualityBitrate(quality) || 192;
      args.push("-b:a", `${bitrate}k`);
    }
    args.push(...spec.extraArgs);
  } else {
    const targetHeight = parseQualityHeight(quality);
    if (targetHeight) {
      // Scale down only if larger than targetHeight; keep dimensions even for H.264/VP8.
      args.push("-vf", `scale=-2:'min(${targetHeight},ih)'`);
    }
    if (spec.videoCodec) args.push("-c:v", spec.videoCodec);
    if (spec.audioCodec) args.push("-c:a", spec.audioCodec, "-b:a", "192k");
    args.push(...spec.extraArgs);
  }

  args.push(outputName);
  return args;
}

export function cancelActiveProcessing() {
  if (activeAbortController) {
    activeAbortController.abort();
    activeAbortController = null;
  }
  if (isExecRunning && ffmpegInstance) {
    try {
      ffmpegInstance.terminate();
    } catch {
      // Ignore worker termination errors
    }
    ffmpegInstance = null;
    isExecRunning = false;
  }
}

export async function processMediaClientSide({ media, targetFormat, quality, isOriginalQuality, onUpdate }) {
  const spec = FORMAT_SPECS[targetFormat];
  if (!spec) {
    throw new Error(`Unsupported format "${targetFormat}".`);
  }

  cancelActiveProcessing();
  const controller = new AbortController();
  activeAbortController = controller;
  const { signal } = controller;

  const baseName = sanitizeFilename(media.title, "mediax_output");
  const finalFileName = `${baseName}.${spec.extension}`;
  const sourceExt = (media.sourceExtension || "").toUpperCase();

  const canPassThrough =
    sourceExt === targetFormat &&
    (isOriginalQuality || quality === "source" || quality === "lossless");

  try {
    // 1. Obtain source bytes (either from local File or CORS fetch stream)
    let sourceBytes;
    const isRemote = media.sourceType === "direct" && media.sourceUrl;

    if (isRemote) {
      const fetchWeight = canPassThrough ? 99 : 40;
      onUpdate({
        stage: "downloading",
        progress: 1,
        message: "Downloading source media…",
      });

      sourceBytes = await fetchAsUint8Array(media.sourceUrl, {
        signal,
        onProgress: ({ receivedBytes, totalBytes, ratio, speedBps, etaSeconds }) => {
          const pct = ratio !== null ? Math.round(ratio * 100) : null;
          onUpdate({
            stage: "downloading",
            progress: ratio !== null ? Math.max(1, Math.round(ratio * fetchWeight)) : 20,
            downloadedBytes: receivedBytes,
            totalBytes,
            speedBps,
            etaSeconds,
            message: pct !== null ? `Downloading source (${pct}%)` : "Downloading source media…",
          });
        },
      });
    } else if (media.localFile) {
      if (canPassThrough) {
        const blob = media.localFile;
        onUpdate({
          stage: "completed",
          progress: 100,
          fileSize: blob.size,
          fileName: finalFileName,
          message: "Ready to save.",
        });
        return { blob, fileName: finalFileName, mimeType: spec.mimeType };
      }

      if (media.localFile.size > MAX_WASM_INPUT_BYTES) {
        throw new Error(
          `File size (${Math.round(media.localFile.size / (1024 * 1024))} MB) exceeds the 450 MB browser WebAssembly memory limit.`
        );
      }

      onUpdate({
        stage: "downloading",
        progress: 10,
        downloadedBytes: media.localFile.size,
        totalBytes: media.localFile.size,
        message: "Reading local media file…",
      });
      sourceBytes = new Uint8Array(await media.localFile.arrayBuffer());
    } else {
      throw new Error("No downloadable media source is available.");
    }

    if (signal.aborted) throw new ProcessingCancelledError();

    // 2. If source container & quality already match target, return Blob directly
    if (canPassThrough) {
      const blob = new Blob([sourceBytes], { type: spec.mimeType });
      onUpdate({
        stage: "completed",
        progress: 100,
        fileSize: blob.size,
        fileName: finalFileName,
        message: "Download ready.",
      });
      return { blob, fileName: finalFileName, mimeType: spec.mimeType };
    }

    if (sourceBytes.byteLength > MAX_WASM_INPUT_BYTES) {
      throw new Error(
        `Source size (${Math.round(sourceBytes.byteLength / (1024 * 1024))} MB) exceeds the 450 MB browser WebAssembly conversion limit.`
      );
    }

    // 3. Load FFmpeg WASM and convert
    const ffmpeg = await ensureFfmpegLoaded(signal, onUpdate);
    if (signal.aborted) throw new ProcessingCancelledError();

    const inputExt = (media.sourceExtension || "bin").toLowerCase();
    const inputName = `input_${Date.now()}.${inputExt}`;
    const outputName = `output_${Date.now()}.${spec.extension}`;

    const recentLogs = [];
    const onLog = ({ message }) => {
      if (message) {
        recentLogs.push(message);
        if (recentLogs.length > 20) recentLogs.shift();
      }
    };

    const baseProgress = isRemote ? 45 : 35;
    const progressSpan = 99 - baseProgress;

    const onProgress = ({ progress }) => {
      if (typeof progress !== "number" || Number.isNaN(progress)) return;
      const clamped = Math.max(0, Math.min(1, progress));
      const overall = Math.round(baseProgress + clamped * progressSpan);
      const pct = Math.round(clamped * 100);
      onUpdate({
        stage: "converting",
        progress: overall,
        message: `Converting to ${targetFormat} (${pct}%)`,
      });
    };

    ffmpeg.on("log", onLog);
    ffmpeg.on("progress", onProgress);

    try {
      await ffmpeg.writeFile(inputName, sourceBytes, { signal });
      // Release JS reference to sourceBytes promptly while FFmpeg owns the copy
      sourceBytes = null;

      onUpdate({
        stage: "converting",
        progress: baseProgress,
        message: `Converting to ${targetFormat}…`,
      });

      const args = buildFfmpegArgs({ inputName, outputName, targetFormat, quality });
      isExecRunning = true;
      const exitCode = await ffmpeg.exec(args, -1, { signal });
      isExecRunning = false;

      if (exitCode !== 0) {
        const reason = recentLogs.slice(-3).join(" | ") || `FFmpeg exited with code ${exitCode}`;
        throw new Error(`Conversion failed: ${reason}`);
      }

      const outputBytes = await ffmpeg.readFile(outputName, "binary", { signal });
      if (!outputBytes || outputBytes.byteLength === 0) {
        throw new Error("Conversion produced an empty output file.");
      }

      const blob = new Blob([outputBytes], { type: spec.mimeType });
      onUpdate({
        stage: "completed",
        progress: 100,
        fileSize: blob.size,
        fileName: finalFileName,
        message: "Ready to save.",
      });

      return { blob, fileName: finalFileName, mimeType: spec.mimeType };
    } finally {
      isExecRunning = false;
      ffmpeg.off("log", onLog);
      ffmpeg.off("progress", onProgress);
      if (ffmpeg.loaded) {
        await ffmpeg.deleteFile(inputName).catch(() => {});
        await ffmpeg.deleteFile(outputName).catch(() => {});
      }
    }
  } catch (err) {
    if (err?.name === "AbortError" || err instanceof ProcessingCancelledError || String(err).includes("terminated")) {
      throw new ProcessingCancelledError();
    }
    throw err;
  } finally {
    if (activeAbortController === controller) {
      activeAbortController = null;
    }
  }
}
