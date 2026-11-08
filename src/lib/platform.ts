/**
 * Operaciones del sistema que comparten los dos motores (Pi y opencode).
 *
 * Todo pasa por comandos Rust (`src-tauri/src/lib.rs`) porque la webview no
 * debe navegar ni abrir diálogos por su cuenta. Los comandos `pi_*` son del
 * sistema, no de Pi: se reutilizan tal cual desde el shell de opencode.
 *
 * Sin Tauri (desarrollo en el navegador) no hay diálogos nativos: `openUrl`
 * abre una pestaña y el resto devuelve un error claro en vez de romper.
 */

import { invoke } from "@tauri-apps/api/core";

/** `true` cuando corremos dentro de la webview de Tauri (no en un navegador). */
export function inTauri(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

/** Abre un enlace http/https/mailto en el navegador del sistema. */
export async function openUrl(url: string): Promise<void> {
  if (!inTauri()) {
    const opened = window.open(url, "_blank", "noopener,noreferrer");
    if (!opened) throw new Error("el navegador ha bloqueado la ventana");
    return;
  }
  await invoke<null>("pi_open_url", { url });
}

/** Diálogo nativo para elegir una carpeta; `null` si se cancela. */
export async function pickFolder(start?: string): Promise<string | null> {
  if (!inTauri()) throw new Error("elegir una carpeta necesita la app de escritorio (Tauri)");
  return invoke<string | null>("pi_pick_folder", { start });
}

/** Guarda texto con el diálogo nativo; devuelve la ruta escrita o `null` si se cancela. */
export async function saveText(suggested: string, contents: string): Promise<string | null> {
  if (!inTauri()) throw new Error("guardar un fichero necesita la app de escritorio (Tauri)");
  return invoke<string | null>("pi_save_text", { suggested, contents });
}
