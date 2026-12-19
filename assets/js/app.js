/**
 * MediaX Entry Point (100% Static Client-Side)
 * Bootstraps theme management, About modal, and client-side media workflow.
 */

import { initDownloader } from "./downloader.js";
import { initTheme } from "./theme.js";
import { initModals } from "./ui.js";

document.addEventListener("DOMContentLoaded", () => {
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
