/**
 * MediaX Optional Backend Configuration
 *
 * Leave window.MEDIAX_BACKEND_URL as "" to run 100% standalone on GitHub Pages
 * (client-side FFmpeg WebAssembly + CORS media + YouTube oEmbed metadata).
 *
 * To enable direct URL-based YouTube MP3/MP4 downloading for everyone visiting
 * your GitHub Pages site, deploy ./backend to a free tier (Render or Hugging Face
 * Spaces) and set its HTTPS URL here (without trailing slash), e.g.:
 *   window.MEDIAX_BACKEND_URL = "https://mediax-backend.onrender.com";
 *
 * NEVER store API keys or private credentials in this file.
 */
window.MEDIAX_BACKEND_URL = window.MEDIAX_BACKEND_URL || "";
