/**
 * Actualizaciones por GitHub Releases (docs/plan-actualizaciones.md).
 *
 * El chequeo automático se hace una vez al día y falla en silencio; el manual
 * (menú ⋮) informa del resultado en el diálogo compartido (`UpdateDialog`).
 * La descarga la hace el plugin de Tauri verificando la firma minisign contra
 * la `pubkey` de `tauri.conf.json`; al terminar, `relaunch()` reinicia la app.
 *
 * El store es de módulo (sin prop drilling): lo consumen `UpdateDialog` y
 * `OptionsMenu` con `useSyncExternalStore`, y funciona en los cuatro motores
 * porque se monta desde `main.tsx`.
 */

import { check, type Update } from "@tauri-apps/plugin-updater";
import { relaunch } from "@tauri-apps/plugin-process";
import { inTauri } from "./platform";

export type UpdateStatus =
  | "idle"
  | "checking"
  | "available"
  | "uptodate"
  | "downloading"
  | "installing"
  | "error";

export interface UpdateState {
  status: UpdateStatus;
  /** El diálogo está abierto (cerrarlo con «Más tarde» no borra el aviso). */
  open: boolean;
  /** Versión anunciada por el endpoint. */
  version?: string;
  /** Notas de la release (texto plano). */
  notes?: string;
  /** Bytes descargados y totales durante la descarga. */
  downloaded?: number;
  total?: number;
  /** Motivo del error (el chequeo automático no lo muestra). */
  error?: string;
}

/** Clave del throttle del chequeo automático (1 vez por día). */
const CHECK_KEY = "pi-harness:updateCheckAt";
const AUTO_INTERVAL_MS = 24 * 60 * 60 * 1000;

let state: UpdateState = { status: "idle", open: false };
/** La actualización encontrada (recurso de Rust); se cierra al ser reemplazada. */
let pending: Update | null = null;
const listeners = new Set<() => void>();

function setState(patch: Partial<UpdateState>): void {
  state = { ...state, ...patch };
  for (const fn of listeners) fn();
}

/** Store para `useSyncExternalStore`. */
export function getUpdateState(): UpdateState {
  return state;
}

export function subscribeUpdate(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

async function runCheck(manual: boolean): Promise<void> {
  if (state.status === "checking") return;
  setState({ status: "checking", error: undefined });
  try {
    const found = await check();
    localStorage.setItem(CHECK_KEY, String(Date.now()));
    if (found) {
      // El recurso anterior (si quedaba uno de un chequeo previo) se libera.
      void pending?.close().catch(() => undefined);
      pending = found;
      setState({
        status: "available",
        open: true,
        version: found.version,
        notes: found.body ?? undefined,
        downloaded: undefined,
        total: undefined,
        error: undefined,
      });
    } else {
      void pending?.close().catch(() => undefined);
      pending = null;
      setState({
        status: "uptodate",
        open: manual,
        version: undefined,
        notes: undefined,
        error: undefined,
      });
    }
  } catch (e) {
    // El chequeo automático falla en silencio (solo consola); el manual muestra el motivo.
    if (!manual) {
      console.error("[updater] chequeo automático falló:", e);
      setState({ status: "idle" });
      return;
    }
    setState({ status: "error", open: true, error: e instanceof Error ? e.message : String(e) });
  }
}

/**
 * Chequeo automático al arrancar: 1 vez por día, omitido en desarrollo
 * (`import.meta.env.DEV`) y fuera de Tauri. Los errores no se muestran.
 */
export function autoCheck(): void {
  if (!inTauri() || import.meta.env.DEV) return;
  const last = Number(localStorage.getItem(CHECK_KEY) ?? 0);
  if (Date.now() - last < AUTO_INTERVAL_MS) return;
  void runCheck(false);
}

/** Chequeo manual (menú ⋮): siempre informa del resultado en el diálogo. */
export function checkNow(): void {
  if (!inTauri()) {
    setState({
      status: "error",
      open: true,
      error: "Disponible solo dentro de la app de escritorio.",
    });
    return;
  }
  void runCheck(true);
}

/** Cierra el diálogo sin perder el aviso de «actualización disponible». */
export function dismissUpdate(): void {
  setState({ open: false });
}

/** Descarga e instala la actualización encontrada y relanza la app. */
export async function installUpdate(): Promise<void> {
  const update = pending;
  if (!update) return;
  setState({ status: "downloading", downloaded: 0, total: undefined, error: undefined });
  try {
    await update.downloadAndInstall((event) => {
      switch (event.event) {
        case "Started":
          setState({ total: event.data.contentLength });
          break;
        case "Progress":
          setState({ downloaded: (state.downloaded ?? 0) + event.data.chunkLength });
          break;
        case "Finished":
          setState({ status: "installing" });
          break;
      }
    });
    await relaunch();
  } catch (e) {
    // p. ej. instalación `.deb` en Linux: el plugin rechaza el artefacto AppImage.
    setState({ status: "error", open: true, error: e instanceof Error ? e.message : String(e) });
  }
}
