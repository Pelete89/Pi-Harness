/**
 * Preferencias de UI persistidas en `localStorage` (N4 / D-12).
 * Por ahora solo el tamaño de fuente global; el tema vive en `lib/theme.ts`.
 */

/** Escalones admitidos (% sobre el tamaño base del navegador). */
export const FONT_STEPS = [90, 100, 110, 120, 130, 140];

/** Escalón por defecto: en pantallas grandes la UI se lee mejor a 110 %. */
export const DEFAULT_FONT = 110;

const FONT_STORAGE_KEY = "pi-harness:font";

/** Tamaño de fuente guardado (%), acotado a los escalones admitidos. */
export function loadFont(): number {
  const saved = Number(localStorage.getItem(FONT_STORAGE_KEY));
  return FONT_STEPS.includes(saved) ? saved : DEFAULT_FONT;
}

/**
 * Aplica el tamaño de fuente y lo persiste. Todo el layout usa `rem`, así que
 * basta con tocar el `font-size` de `<html>`; las medidas en px (iconos,
 * bordes) no escalan a propósito.
 */
export function applyFont(percent: number): void {
  document.documentElement.style.fontSize = `${percent}%`;
  localStorage.setItem(FONT_STORAGE_KEY, String(percent));
}

/** Ancho de la ficha de la sesión (px): por defecto 26rem con 110 % de fuente. */
export const DEFAULT_INFO_WIDTH = 416;
export const MIN_INFO_WIDTH = 300;
export const MAX_INFO_WIDTH = 900;

const INFO_WIDTH_KEY = "pi-harness:infoWidth";

export function loadInfoWidth(): number {
  const saved = Number(localStorage.getItem(INFO_WIDTH_KEY));
  if (!Number.isFinite(saved) || saved <= 0) return DEFAULT_INFO_WIDTH;
  return clampInfoWidth(saved);
}

export function saveInfoWidth(width: number): void {
  localStorage.setItem(INFO_WIDTH_KEY, String(Math.round(width)));
}

/** Acota el ancho al rango útil y a lo que quepa en la ventana. */
export function clampInfoWidth(width: number): number {
  const max = Math.min(MAX_INFO_WIDTH, Math.max(MIN_INFO_WIDTH, window.innerWidth - 320));
  return Math.round(Math.min(max, Math.max(MIN_INFO_WIDTH, width)));
}

/** Ancho del sidebar (px): proyectos, sesiones y selectores. */
export const DEFAULT_SIDEBAR_WIDTH = 320;
export const MIN_SIDEBAR_WIDTH = 240;
export const MAX_SIDEBAR_WIDTH = 620;

const SIDEBAR_WIDTH_KEY = "pi-harness:sidebarWidth";

export function loadSidebarWidth(): number {
  const saved = Number(localStorage.getItem(SIDEBAR_WIDTH_KEY));
  if (!Number.isFinite(saved) || saved <= 0) return DEFAULT_SIDEBAR_WIDTH;
  return clampSidebarWidth(saved);
}

export function saveSidebarWidth(width: number): void {
  localStorage.setItem(SIDEBAR_WIDTH_KEY, String(Math.round(width)));
}

/**
 * Acota el ancho del sidebar. Ya no reparte layout (va superpuesto), así que el
 * límite es solo de sentido común: que quede sitio para el chat.
 */
export function clampSidebarWidth(width: number): number {
  const max = Math.min(MAX_SIDEBAR_WIDTH, Math.max(MIN_SIDEBAR_WIDTH, window.innerWidth - 680));
  return Math.round(Math.min(max, Math.max(MIN_SIDEBAR_WIDTH, width)));
}
