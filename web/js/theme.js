// Theme manager: follows system preference initially, persists user override in localStorage.

const THEME_KEY = "app-theme";
const mediaQuery = window.matchMedia("(prefers-color-scheme: dark)");
const listeners = new Set();

export function getThemePref() {
  const saved = localStorage.getItem(THEME_KEY);
  return saved === "light" || saved === "dark" || saved === "system" ? saved : "system";
}

export function getResolvedTheme() {
  const ds = document.documentElement.dataset.theme;
  if (ds === "dark" || ds === "light") {
    return ds;
  }
  const pref = getThemePref();
  if (pref === "system") {
    return mediaQuery.matches ? "dark" : "light";
  }
  return pref;
}

export function applyTheme(pref) {
  const valid = pref === "light" || pref === "dark" || pref === "system" ? pref : "system";
  const resolved = valid === "system" ? (mediaQuery.matches ? "dark" : "light") : valid;
  const root = document.documentElement;
  root.classList.add("theme-switching");
  root.dataset.theme = resolved;
  root.dataset.themePref = valid;
  void root.offsetHeight;
  requestAnimationFrame(() => root.classList.remove("theme-switching"));
  localStorage.setItem(THEME_KEY, valid);
  listeners.forEach((fn) => fn(resolved, valid));
  return resolved;
}

export function toggleLightDark() {
  const current = document.documentElement.dataset.theme === "dark" ? "dark" : "light";
  return applyTheme(current === "dark" ? "light" : "dark");
}

export function onThemeChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

mediaQuery.addEventListener("change", () => {
  if (getThemePref() === "system") {
    applyTheme("system");
  }
});
