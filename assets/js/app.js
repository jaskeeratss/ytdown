/**
 * MediaX Entry Point (100% Static Client-Side)
 * Bootstraps theme management, About modal, and client-side media workflow.
 */

import { initDownloader } from "./downloader.js?v=2";
import { initTheme } from "./theme.js?v=2";
import { initModals } from "./ui.js?v=2";

document.addEventListener("DOMContentLoaded", () => {
  // Clean up obsolete backend configuration key from pre-static versions
  try {
    localStorage.removeItem("mediax_backend_url");
  } catch {
    // Ignore storage access errors
  }

  initTheme();
  const { openModal } = initModals();
  initDownloader();

  const aboutOpenBtn = document.getElementById("aboutOpenBtn");
  const engineStatusBtn = document.getElementById("engineStatusBtn");

  if (aboutOpenBtn) {
    aboutOpenBtn.addEventListener("click", () => openModal("aboutModal"));
  }

  if (engineStatusBtn) {
    engineStatusBtn.addEventListener("click", () => openModal("aboutModal"));
  }
});
