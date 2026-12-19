/**
 * MediaX Entry Point
 * Bootstraps theme management, About & optional Backend modals, and unified media workflow.
 */

import {
  checkBackendHealth,
  getConfiguredBackendUrl,
  hasConfiguredBackend,
  setConfiguredBackendUrl,
} from "./backendClient.js?v=4";
import { initDownloader } from "./downloader.js?v=4";
import { initTheme } from "./theme.js?v=4";
import { initModals, showToast } from "./ui.js?v=4";

async function refreshEngineStatus() {
  const pill = document.getElementById("engineStatusBtn");
  const text = document.getElementById("engineStatusText");
  if (!pill || !text) return false;

  if (!hasConfiguredBackend()) {
    pill.setAttribute("data-status", "online");
    text.textContent = "Browser Engine";
    return true;
  }

  pill.setAttribute("data-status", "checking");
  text.textContent = "Connecting…";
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

  const openBackendModal = () => {
    const input = document.getElementById("backendUrlInput");
    if (input) input.value = getConfiguredBackendUrl();
    openModal("backendModal");
  };

  initDownloader({ onOpenBackendSettings: openBackendModal });

  const aboutOpenBtn = document.getElementById("aboutOpenBtn");
  const engineStatusBtn = document.getElementById("engineStatusBtn");
  const backendUrlInput = document.getElementById("backendUrlInput");
  const saveBackendBtn = document.getElementById("saveBackendBtn");
  const clearBackendBtn = document.getElementById("clearBackendBtn");

  if (aboutOpenBtn) {
    aboutOpenBtn.addEventListener("click", () => openModal("aboutModal"));
  }

  if (engineStatusBtn) {
    engineStatusBtn.addEventListener("click", openBackendModal);
  }

  if (saveBackendBtn && backendUrlInput) {
    const commitBackend = async () => {
      try {
        const saved = setConfiguredBackendUrl(backendUrlInput.value);
        closeModal("backendModal");
        const ok = await refreshEngineStatus();
        if (!saved) {
          showToast("Switched to 100% Client-Side Browser Engine.", "info");
        } else if (ok) {
          showToast(`Connected to backend (${saved}). Full URL downloading active.`, "success");
        } else {
          showToast(`Saved ${saved}, but health check failed (it may still be waking up).`, "warning");
        }
      } catch (err) {
        showToast(err?.message || "Invalid backend URL.", "error");
      }
    };

    saveBackendBtn.addEventListener("click", commitBackend);
    backendUrlInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        commitBackend();
      }
    });
  }

  if (clearBackendBtn && backendUrlInput) {
    clearBackendBtn.addEventListener("click", async () => {
      setConfiguredBackendUrl("");
      backendUrlInput.value = "";
      closeModal("backendModal");
      await refreshEngineStatus();
      showToast("Switched to 100% Client-Side Browser Engine.", "info");
    });
  }

  refreshEngineStatus();
});
