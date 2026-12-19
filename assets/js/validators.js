/**
 * Client-Side URL Validation, Classification & Local-Network Protection
 * Pure ES module with zero backend dependencies.
 */

const YOUTUBE_HOSTS = new Set([
  "youtube.com",
  "www.youtube.com",
  "m.youtube.com",
  "music.youtube.com",
  "youtube-nocookie.com",
  "www.youtube-nocookie.com",
  "youtu.be",
]);

export const DIRECT_MEDIA_EXTENSIONS = new Set([
  "mp4",
  "webm",
  "mov",
  "mkv",
  "mp3",
  "wav",
  "flac",
  "aac",
  "m4a",
  "ogg",
]);

const YOUTUBE_ID_RE = /^[A-Za-z0-9_-]{11}$/;

export class UrlValidationError extends Error {
  constructor(message) {
    super(message);
    this.name = "UrlValidationError";
  }
}

function isDisallowedHost(hostname) {
  const host = (hostname || "").trim().toLowerCase().replace(/^\[|\]$/g, "");
  if (!host || host === "localhost" || host === "localhost.localdomain" || host.endsWith(".local")) {
    return true;
  }

  // IPv6 loopback / link-local / unique-local
  if (host === "::1" || host === "::" || host.startsWith("fe80:") || host.startsWith("fc") || host.startsWith("fd")) {
    return true;
  }

  // IPv4 private / loopback / link-local / unspecified
  const ipv4Match = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4Match) {
    const [a, b] = [Number(ipv4Match[1]), Number(ipv4Match[2])];
    if (a === 127 || a === 10 || a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
  }

  return false;
}

export function extractYoutubeId(parsedUrl) {
  const host = (parsedUrl.hostname || "").toLowerCase();
  const pathParts = parsedUrl.pathParts || parsedUrl.pathname.split("/").filter(Boolean);

  if (host === "youtu.be") {
    const candidate = pathParts[0] || "";
    return YOUTUBE_ID_RE.test(candidate) ? candidate : null;
  }

  if (YOUTUBE_HOSTS.has(host)) {
    if (pathParts[0] === "watch") {
      const candidate = parsedUrl.searchParams.get("v") || "";
      return YOUTUBE_ID_RE.test(candidate) ? candidate : null;
    }
    if (pathParts.length >= 2 && ["shorts", "live", "embed", "v"].includes(pathParts[0])) {
      const candidate = pathParts[1];
      return YOUTUBE_ID_RE.test(candidate) ? candidate : null;
    }
    const candidate = parsedUrl.searchParams.get("v") || "";
    if (YOUTUBE_ID_RE.test(candidate)) return candidate;
  }

  return null;
}

export function getExtensionFromPathname(pathname) {
  const clean = (pathname || "").split("?")[0].split("#")[0];
  const lastDot = clean.lastIndexOf(".");
  if (lastDot === -1) return "";
  return clean.slice(lastDot + 1).toLowerCase();
}

export function validateMediaUrl(rawUrl) {
  const cleaned = (rawUrl || "").trim();
  if (!cleaned) {
    throw new UrlValidationError("Please paste or enter a media URL first.");
  }

  if (cleaned.length > 2048) {
    throw new UrlValidationError("URL exceeds maximum allowed length (2048 characters).");
  }

  let parsed;
  try {
    parsed = new URL(cleaned);
  } catch {
    throw new UrlValidationError("That doesn't look like a valid URL. Include https:// or http://.");
  }

  const protocol = parsed.protocol.toLowerCase();
  if (protocol !== "http:" && protocol !== "https:") {
    throw new UrlValidationError("Only http:// and https:// URLs are supported.");
  }

  if (!parsed.hostname) {
    throw new UrlValidationError("The URL does not contain a valid hostname.");
  }

  if (parsed.username || parsed.password) {
    throw new UrlValidationError("Embedded URL credentials are not permitted.");
  }

  if (isDisallowedHost(parsed.hostname)) {
    throw new UrlValidationError("Local or private network URLs are not permitted.");
  }

  if (typeof window !== "undefined" && window.location?.protocol === "https:" && protocol === "http:") {
    throw new UrlValidationError(
      "This page is served over HTTPS, so browsers block insecure http:// media links. Use an https:// URL or open the file locally."
    );
  }

  const host = parsed.hostname.toLowerCase();
  if (YOUTUBE_HOSTS.has(host)) {
    const videoId = extractYoutubeId(parsed);
    if (!videoId) {
      throw new UrlValidationError(
        "Unsupported YouTube link. Provide a direct video, Shorts, or Live URL (channels and standalone playlists are not supported)."
      );
    }
    return {
      originalUrl: cleaned,
      normalizedUrl: `https://www.youtube.com/watch?v=${videoId}`,
      sourceType: "youtube",
      youtubeId: videoId,
      extension: null,
    };
  }

  const ext = getExtensionFromPathname(parsed.pathname);
  return {
    originalUrl: cleaned,
    normalizedUrl: cleaned,
    sourceType: DIRECT_MEDIA_EXTENSIONS.has(ext) ? "direct" : "remote",
    youtubeId: null,
    extension: ext || null,
  };
}
