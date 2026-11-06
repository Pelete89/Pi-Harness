import { getCurrentWindow } from "@tauri-apps/api/window";

/**
 * Tema de la app (N4). El valor se guarda en `localStorage` y se aplica como
 * `data-theme` en `<html>`; los colores viven en variables CSS (`index.css`).
 * `sistema` sigue a `prefers-color-scheme` en vivo.
 */

export type Theme = "light" | "dark" | "system";
export type ResolvedTheme = "light" | "dark";

const STORAGE_KEY = "pi-harness:theme";

export function isTheme(v: unknown): v is Theme {
  return v === "light" || v === "dark" || v === "system";
}

/** Preferencia guardada; `system` si no hay ninguna válida. */
export function getStoredTheme(): Theme {
  const saved = localStorage.getItem(STORAGE_KEY);
  return isTheme(saved) ? saved : "system";
}

/** Tema efectivo: resuelve `system` con `prefers-color-scheme`. */
export function resolveTheme(theme: Theme): ResolvedTheme {
  if (theme !== "system") return theme;
  return window.matchMedia?.("(prefers-color-scheme: light)").matches ? "light" : "dark";
}

/** Escribe el tema en `<html>` (sin persistir). */
export function applyTheme(theme: Theme): ResolvedTheme {
  const resolved = resolveTheme(theme);
  document.documentElement.dataset.theme = resolved;
  // La decoración de la ventana (título y botones) sigue al tema de la app.
  void getCurrentWindow()
    .setTheme(resolved)
    .catch(() => undefined);
  return resolved;
}

/** Persiste y aplica. */
export function setTheme(theme: Theme): ResolvedTheme {
  localStorage.setItem(STORAGE_KEY, theme);
  return applyTheme(theme);
}

/** Avisa cuando cambia el tema del sistema (sólo útil con `system`). */
export function onSystemThemeChange(cb: () => void): () => void {
  const mq = window.matchMedia?.("(prefers-color-scheme: light)");
  if (!mq) return () => undefined;
  const handler = () => cb();
  mq.addEventListener("change", handler);
  return () => mq.removeEventListener("change", handler);
}
