/**
 * MediaX Entry Point
 * Bootstraps theme management, navigation modals, backend health check, and downloader workflow.
 */

import {
  checkBackendHealth,
  getBackendBaseUrl,
  getDefaultBackendUrl,
  setBackendBaseUrl,
} from "./api.js";
import { initDownloader } from "./downloader.js";
import { initTheme } from "./theme.js";
import { initModals, showToast } from "./ui.js";

async function refreshBackendStatus() {
  const pill = document.getElementById("backendStatusBtn");
  const text = document.getElementById("backendStatusText");
  if (!pill || !text) return false;

  pill.setAttribute("data-status", "checking");
  text.textContent = "Checking…";

  try {
    const health = await checkBackendHealth();
    if (health && health.status === "ok") {
      pill.setAttribute("data-status", "online");
      text.textContent = "Backend Ready";
      return true;
    }
  } catch {
    // Handled below
  }

  pill.setAttribute("data-status", "offline");
  text.textContent = "Backend Offline";
  return false;
}

document.addEventListener("DOMContentLoaded", () => {
  initTheme();
  const { openModal, closeModal } = initModals();
  initDownloader();

  const aboutOpenBtn = document.getElementById("aboutOpenBtn");
  const backendStatusBtn = document.getElementById("backendStatusBtn");
  const backendUrlInput = document.getElementById("backendUrlInput");
  const saveBackendBtn = document.getElementById("saveBackendBtn");
  const resetBackendBtn = document.getElementById("resetBackendBtn");

  if (aboutOpenBtn) {
    aboutOpenBtn.addEventListener("click", () => openModal("aboutModal"));
  }

  if (backendStatusBtn && backendUrlInput) {
    backendStatusBtn.addEventListener("click", () => {
      backendUrlInput.value = getBackendBaseUrl();
      openModal("backendModal");
    });
  }

  if (saveBackendBtn && backendUrlInput) {
    const commitBackendUrl = async () => {
      const value = backendUrlInput.value.trim();
      if (value && !/^https?:\/\//i.test(value)) {
        showToast("Backend URL must start with http:// or https://", "error");
        return;
      }
      if (value && window.location.protocol === "https:") {
        try {
          const parsed = new URL(value);
          const isLocal = parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1";
          if (parsed.protocol === "http:" && !isLocal) {
            showToast("Use an https:// backend URL when MediaX is served over HTTPS.", "error");
            return;
          }
        } catch {
          showToast("Please enter a valid backend URL.", "error");
          return;
        }
      }
      setBackendBaseUrl(value);
      const online = await refreshBackendStatus();
      closeModal("backendModal");
      if (online) {
        showToast(`Connected to backend (${getBackendBaseUrl()}).`, "success");
      } else {
        showToast(`Saved ${getBackendBaseUrl()}, but health check failed.`, "warning");
      }
    };

    saveBackendBtn.addEventListener("click", commitBackendUrl);
    backendUrlInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        commitBackendUrl();
      }
    });
  }

  if (resetBackendBtn && backendUrlInput) {
    resetBackendBtn.addEventListener("click", async () => {
      setBackendBaseUrl("");
      backendUrlInput.value = getDefaultBackendUrl();
      await refreshBackendStatus();
    });
  }

  refreshBackendStatus();
});
