/**
 * MediaX Frontend Runtime Configuration
 *
 * When deploying the static frontend to GitHub Pages, set this to your
 * separately hosted HTTPS backend service URL (no trailing slash), e.g.:
 *   window.MEDIAX_BACKEND_URL = "https://mediax-api.example.com";
 *
 * Leave empty ("") for local development (defaults to http://127.0.0.1:8787).
 * NEVER place API keys or secrets in this file.
 */
window.MEDIAX_BACKEND_URL = window.MEDIAX_BACKEND_URL || "";
