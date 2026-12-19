/**
 * MediaX Reusable UI Primitives
 * Toasts, Modals, Custom Accessible Dropdowns, and Formatters.
 */

export function showToast(message, variant = "info", durationMs = 4200) {
  const region = document.getElementById("toastRegion");
  if (!region || !message) return;

  const toast = document.createElement("div");
  toast.className = "toast";
  toast.setAttribute("data-variant", variant);
  toast.setAttribute("role", variant === "error" ? "alert" : "status");

  const dot = document.createElement("span");
  dot.className = "toast-dot";
  dot.setAttribute("aria-hidden", "true");

  const text = document.createElement("span");
  text.className = "toast-message";
  text.textContent = message;

  toast.append(dot, text);
  region.appendChild(toast);

  setTimeout(() => {
    toast.style.opacity = "0";
    toast.style.transform = "translateY(6px)";
    toast.style.transition = "opacity 180ms ease, transform 180ms ease";
    setTimeout(() => toast.remove(), 200);
  }, durationMs);
}

/**
 * Custom accessible dropdown controller.
 */
export function createCustomDropdown(rootEl, { onChange } = {}) {
  const trigger = rootEl.querySelector(".select-trigger");
  const triggerText = rootEl.querySelector(".select-trigger-text");
  const menu = rootEl.querySelector(".select-menu");

  let options = [];
  let selectedValue = null;

  const close = () => {
    trigger.setAttribute("aria-expanded", "false");
    menu.hidden = true;
  };

  const open = () => {
    if (trigger.disabled || options.length === 0) return;
    // Close any other open menus first
    document.querySelectorAll(".custom-select .select-trigger[aria-expanded='true']").forEach((other) => {
      if (other !== trigger) {
        other.setAttribute("aria-expanded", "false");
        const otherMenu = other.parentElement?.querySelector(".select-menu");
        if (otherMenu) otherMenu.hidden = true;
      }
    });
    trigger.setAttribute("aria-expanded", "true");
    menu.hidden = false;
    const activeOpt = menu.querySelector("[aria-selected='true']") || menu.querySelector(".select-option");
    if (activeOpt) activeOpt.focus();
  };

  const renderOptions = () => {
    menu.innerHTML = "";
    options.forEach((opt) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "select-option";
      btn.setAttribute("role", "option");
      btn.setAttribute("data-value", opt.value);
      const isSelected = opt.value === selectedValue;
      btn.setAttribute("aria-selected", String(isSelected));

      const labelSpan = document.createElement("span");
      labelSpan.textContent = opt.label;
      btn.appendChild(labelSpan);

      if (isSelected) {
        btn.insertAdjacentHTML(
          "beforeend",
          `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg>`
        );
      }

      btn.addEventListener("click", () => {
        setValue(opt.value, true);
        close();
        trigger.focus();
      });

      menu.appendChild(btn);
    });
  };

  const setValue = (value, emit = false) => {
    const match = options.find((opt) => opt.value === value) || options[0] || null;
    selectedValue = match ? match.value : null;
    triggerText.textContent = match ? match.label : "Unavailable";
    renderOptions();
    if (emit && match && typeof onChange === "function") {
      onChange(match);
    }
  };

  const setOptions = (nextOptions, preferredValue = null) => {
    options = Array.isArray(nextOptions) ? nextOptions : [];
    trigger.disabled = options.length === 0;
    const initial = options.find((o) => o.value === preferredValue) || options[0] || null;
    selectedValue = initial ? initial.value : null;
    triggerText.textContent = initial ? initial.label : "Unavailable";
    renderOptions();
  };

  trigger.addEventListener("click", (e) => {
    e.stopPropagation();
    const expanded = trigger.getAttribute("aria-expanded") === "true";
    if (expanded) close();
    else open();
  });

  trigger.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      open();
    }
  });

  menu.addEventListener("keydown", (e) => {
    const items = Array.from(menu.querySelectorAll(".select-option"));
    const idx = items.indexOf(document.activeElement);
    if (e.key === "Escape") {
      close();
      trigger.focus();
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      const next = items[(idx + 1) % items.length];
      if (next) next.focus();
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      const prev = items[(idx - 1 + items.length) % items.length];
      if (prev) prev.focus();
    }
  });

  document.addEventListener("click", (e) => {
    if (!rootEl.contains(e.target)) close();
  });

  return {
    setOptions,
    setValue,
    getValue: () => selectedValue,
    setDisabled: (flag) => {
      trigger.disabled = Boolean(flag) || options.length === 0;
    },
    close,
  };
}

export function initModals() {
  let lastFocused = null;

  const openModal = (id) => {
    const modal = document.getElementById(id);
    if (!modal) return;
    lastFocused = document.activeElement;
    modal.hidden = false;
    const focusTarget = modal.querySelector("input, button:not(.modal-close)");
    if (focusTarget) focusTarget.focus();
  };

  const closeModal = (id) => {
    const modal = document.getElementById(id);
    if (modal) modal.hidden = true;
    if (lastFocused && typeof lastFocused.focus === "function") {
      lastFocused.focus();
      lastFocused = null;
    }
  };

  document.querySelectorAll("[data-close-modal]").forEach((btn) => {
    btn.addEventListener("click", () => closeModal(btn.getAttribute("data-close-modal")));
  });

  document.querySelectorAll(".modal-backdrop").forEach((backdrop) => {
    backdrop.addEventListener("click", (e) => {
      if (e.target === backdrop) backdrop.hidden = true;
    });
  });

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      document.querySelectorAll(".modal-backdrop:not([hidden])").forEach((m) => {
        m.hidden = true;
      });
    }
  });

  return { openModal, closeModal };
}

export function formatDuration(seconds) {
  if (seconds === null || seconds === undefined || Number.isNaN(Number(seconds))) return "";
  const total = Math.max(0, Math.round(Number(seconds)));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  }
  return `${m}:${String(s).padStart(2, "0")}`;
}

export function formatBytes(bytes) {
  if (bytes === null || bytes === undefined || Number.isNaN(Number(bytes))) return "";
  const num = Number(bytes);
  if (num < 1024) return `${num} B`;
  const units = ["KB", "MB", "GB"];
  let value = num / 1024;
  let idx = 0;
  while (value >= 1024 && idx < units.length - 1) {
    value /= 1024;
    idx += 1;
  }
  return `${value.toFixed(value >= 100 ? 0 : 1)} ${units[idx]}`;
}

export function formatSpeed(bps) {
  if (!bps || Number.isNaN(Number(bps))) return "";
  return `${formatBytes(bps)}/s`;
}

export function formatEta(seconds) {
  if (seconds === null || seconds === undefined || Number.isNaN(Number(seconds))) return "";
  const s = Math.max(0, Math.round(Number(seconds)));
  if (s < 60) return `${s}s left`;
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${m}m ${rem}s left`;
}
