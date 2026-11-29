(() => {
  const storageKey = "smart-s2d.theme";
  const root = document.documentElement;
  try {
    if (localStorage.getItem(storageKey) === "light") root.dataset.theme = "light";
  } catch {
    // The default dark theme remains available when storage is blocked.
  }

  function applyTheme(theme) {
    root.dataset.theme = theme;
    try {
      localStorage.setItem(storageKey, theme);
    } catch {
      // Keep the selected theme for the current page.
    }

    const next = theme === "light" ? "Dark" : "Light";
    document.querySelectorAll("[data-theme-toggle]").forEach((button) => {
      const label = `Switch to ${next.toLowerCase()} mode`;
      button.setAttribute("aria-label", label);
      button.setAttribute("title", label);
      button.innerHTML = `<i data-lucide="${next === "Light" ? "sun" : "moon"}"></i>`;
    });
    globalThis.lucide?.createIcons();
    const selector = document.querySelector("[data-theme-choice]");
    if (selector) selector.value = theme;
  }

  document.addEventListener("click", (event) => {
    if (event.target.closest("[data-theme-toggle]")) {
      applyTheme(root.dataset.theme === "light" ? "dark" : "light");
    }
  });
  document.addEventListener("change", (event) => {
    if (event.target.matches("[data-theme-choice]")) applyTheme(event.target.value);
  });
})();
