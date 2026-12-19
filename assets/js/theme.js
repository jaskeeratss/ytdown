/**
 * MediaX Theme Controller
 * Strictly separated from downloader logic.
 * - Respects OS prefers-color-scheme on first visit.
 * - Persists user choice in localStorage across sessions.
 * - Keeps document data-theme, theme-color meta, and toggle button aria state synced.
 */

const THEME_STORAGE_KEY = "mediax_theme_preference";
const VALID_THEMES = new Set(["dark", "light"]);

const THEME_COLORS = {
  dark: "#09090d",
  light: "#f6f7fa",
};

function getSystemTheme() {
  if (typeof window !== "undefined" && window.matchMedia) {
    return window.matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark";
  }
  return "dark";
}

export function getSavedTheme() {
  try {
    const stored = localStorage.getItem(THEME_STORAGE_KEY);
    return VALID_THEMES.has(stored) ? stored : null;
  } catch {
    return null;
  }
}

export function getActiveTheme() {
  const attr = document.documentElement.getAttribute("data-theme");
  if (VALID_THEMES.has(attr)) return attr;
  return getSavedTheme() || getSystemTheme();
}

export function applyTheme(theme, { persist = false } = {}) {
  const resolved = VALID_THEMES.has(theme) ? theme : "dark";
  document.documentElement.setAttribute("data-theme", resolved);

  const metaTheme = document.querySelector('meta[name="theme-color"]');
  if (metaTheme) {
    metaTheme.setAttribute("content", THEME_COLORS[resolved]);
  }

  if (persist) {
    try {
      localStorage.setItem(THEME_STORAGE_KEY, resolved);
    } catch {
      // Storage may be unavailable in restricted contexts.
    }
  }

  updateToggleButtons(resolved);
  return resolved;
}

function updateToggleButtons(activeTheme) {
  const buttons = document.querySelectorAll("[data-theme-toggle]");
  const nextTheme = activeTheme === "dark" ? "light" : "dark";
  buttons.forEach((btn) => {
    btn.setAttribute("aria-label", `Switch to ${nextTheme} mode`);
    btn.setAttribute("aria-pressed", String(activeTheme === "dark"));
    btn.setAttribute("title", `Switch to ${nextTheme} mode`);
  });
}

export function toggleTheme() {
  const current = getActiveTheme();
  const next = current === "dark" ? "light" : "dark";
  return applyTheme(next, { persist: true });
}

export function initTheme() {
  const initial = getSavedTheme() || getSystemTheme();
  applyTheme(initial, { persist: false });

  document.querySelectorAll("[data-theme-toggle]").forEach((btn) => {
    btn.addEventListener("click", () => {
      toggleTheme();
    });
  });

  if (window.matchMedia) {
    const mediaQuery = window.matchMedia("(prefers-color-scheme: dark)");
    mediaQuery.addEventListener("change", (event) => {
      // Only auto-follow OS changes if user hasn't explicitly chosen a preference.
      if (!getSavedTheme()) {
        applyTheme(event.matches ? "dark" : "light", { persist: false });
      }
    });
  }
}
