/**
 * MediaX Supported Format Matrix & FFmpeg WebAssembly Encoding Specs
 * Only advertises formats and encoders verified in @ffmpeg/core@0.12.6.
 */

export const MAX_WASM_INPUT_BYTES = 450 * 1024 * 1024; // ~450 MB safe browser WASM memory ceiling

export const VIDEO_FORMATS = ["MP4", "WEBM", "MOV", "MKV"];
export const AUDIO_FORMATS = ["MP3", "WAV", "FLAC", "AAC", "M4A", "OGG"];

export const VIDEO_EXTENSIONS = new Set(["mp4", "webm", "mov", "mkv", "m4v"]);
export const AUDIO_EXTENSIONS = new Set(["mp3", "wav", "flac", "aac", "m4a", "ogg", "oga", "opus"]);

const VIDEO_QUALITY_TIERS = [
  { height: 2160, value: "2160p", label: "4K UHD (2160p)" },
  { height: 1440, value: "1440p", label: "2K QHD (1440p)" },
  { height: 1080, value: "1080p", label: "Full HD (1080p)" },
  { height: 720, value: "720p", label: "HD (720p)" },
  { height: 480, value: "480p", label: "SD (480p)" },
  { height: 360, value: "360p", label: "360p" },
  { height: 240, value: "240p", label: "240p" },
  { height: 144, value: "144p", label: "144p" },
];

export const VIDEO_QUALITY_PRESETS = [
  { value: "balanced", label: "Balanced (Recommended)", x264Crf: "23", vp8Crf: "30" },
  { value: "high", label: "High Quality", x264Crf: "18", vp8Crf: "20" },
  { value: "compact", label: "Compact Size", x264Crf: "28", vp8Crf: "38" },
];

export const VIDEO_AUDIO_OPTIONS = [
  { value: "192kbps", label: "Standard (192 kbps)" },
  { value: "320kbps", label: "High (320 kbps)" },
  { value: "128kbps", label: "Compact (128 kbps)" },
  { value: "mute", label: "Mute (No Audio)" },
];

const AUDIO_LOSSY_TIERS = [
  { kbps: 320, value: "320kbps", label: "320 kbps (High)" },
  { kbps: 256, value: "256kbps", label: "256 kbps" },
  { kbps: 192, value: "192kbps", label: "192 kbps (Standard)" },
  { kbps: 128, value: "128kbps", label: "128 kbps (Compact)" },
];

export const LOSSLESS_AUDIO_FORMATS = new Set(["WAV", "FLAC"]);

export const FORMAT_SPECS = {
  MP3: { extension: "mp3", mediaKind: "audio", mimeType: "audio/mpeg", audioCodec: "libmp3lame", extraArgs: [] },
  WAV: { extension: "wav", mediaKind: "audio", mimeType: "audio/wav", audioCodec: "pcm_s16le", extraArgs: [] },
  FLAC: { extension: "flac", mediaKind: "audio", mimeType: "audio/flac", audioCodec: "flac", extraArgs: [] },
  AAC: { extension: "aac", mediaKind: "audio", mimeType: "audio/aac", audioCodec: "aac", extraArgs: ["-f", "adts"] },
  M4A: { extension: "m4a", mediaKind: "audio", mimeType: "audio/mp4", audioCodec: "aac", extraArgs: ["-f", "ipod"] },
  OGG: { extension: "ogg", mediaKind: "audio", mimeType: "audio/ogg", audioCodec: "libvorbis", extraArgs: [] },
  MP4: {
    extension: "mp4",
    mediaKind: "video",
    mimeType: "video/mp4",
    videoCodec: "libx264",
    audioCodec: "aac",
    extraArgs: ["-preset", "ultrafast", "-threads", "1", "-pix_fmt", "yuv420p", "-movflags", "+faststart"],
  },
  WEBM: {
    extension: "webm",
    mediaKind: "video",
    mimeType: "video/webm",
    videoCodec: "libvpx",
    audioCodec: "libopus",
    extraArgs: ["-b:v", "1M", "-deadline", "realtime", "-cpu-used", "4"],
  },
  MOV: {
    extension: "mov",
    mediaKind: "video",
    mimeType: "video/quicktime",
    videoCodec: "libx264",
    audioCodec: "aac",
    extraArgs: ["-preset", "ultrafast", "-threads", "1", "-pix_fmt", "yuv420p"],
  },
  MKV: {
    extension: "mkv",
    mediaKind: "video",
    mimeType: "video/x-matroska",
    videoCodec: "libx264",
    audioCodec: "aac",
    extraArgs: ["-preset", "ultrafast", "-threads", "1", "-pix_fmt", "yuv420p"],
  },
};

export function computeSupportedVideoQualities(sourceHeight, sourceExtension = null) {
  if (!sourceHeight || sourceHeight <= 0) {
    return [
      { value: "source", label: "Original (Source)", height: null, isOriginal: Boolean(sourceExtension) },
      { value: "1080p", label: "Full HD (up to 1080p)", height: 1080, isOriginal: false },
      { value: "720p", label: "HD (up to 720p)", height: 720, isOriginal: false },
      { value: "480p", label: "SD (up to 480p)", height: 480, isOriginal: false },
    ];
  }

  const options = [];
  const exactInTiers = VIDEO_QUALITY_TIERS.some((t) => Math.abs(t.height - sourceHeight) <= 16);

  if (!exactInTiers) {
    options.push({
      value: `${sourceHeight}p`,
      label: `${sourceHeight}p (Source)`,
      height: sourceHeight,
      isOriginal: Boolean(sourceExtension),
    });
  }

  for (const tier of VIDEO_QUALITY_TIERS) {
    if (tier.height <= sourceHeight + 16) {
      const isSourceTier = Math.abs(tier.height - sourceHeight) <= 16;
      options.push({
        value: tier.value,
        label: isSourceTier ? `${tier.label} · Source` : tier.label,
        height: tier.height,
        isOriginal: isSourceTier && Boolean(sourceExtension),
      });
    }
  }

  return options.length > 0
    ? options
    : [{ value: "source", label: "Original (Source)", height: sourceHeight, isOriginal: Boolean(sourceExtension) }];
}

export function computeSupportedAudioQualities(format) {
  if (LOSSLESS_AUDIO_FORMATS.has(format)) {
    return [
      {
        value: "lossless",
        label: format === "WAV" ? "Lossless PCM (16-bit)" : "Lossless FLAC",
        bitrateKbps: null,
      },
    ];
  }
  return AUDIO_LOSSY_TIERS.map((t) => ({ ...t }));
}

export function buildFormatCatalog({ hasVideo, hasAudio, sourceHeight = null, sourceExtension = null }) {
  const videoQualities = hasVideo ? computeSupportedVideoQualities(sourceHeight, sourceExtension) : [];

  const video =
    hasVideo && videoQualities.length > 0
      ? VIDEO_FORMATS.map((fmt) => ({
          format: fmt,
          label: fmt,
          mimeType: FORMAT_SPECS[fmt].mimeType,
          qualities: videoQualities,
        }))
      : [];

  const audio = hasAudio
    ? AUDIO_FORMATS.map((fmt) => ({
        format: fmt,
        label: fmt,
        mimeType: FORMAT_SPECS[fmt].mimeType,
        qualities: computeSupportedAudioQualities(fmt),
      }))
    : [];

  return {
    video,
    audio,
    hasVideo: video.length > 0,
    hasAudio: audio.length > 0,
  };
}
