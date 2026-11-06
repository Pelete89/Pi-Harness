import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import type {
  ModelChangedPayload,
  ModelsPayload,
  PiEvent,
  ProjectsPayload,
  SessionInfo,
  ReadyPayload,
  ThinkingPayload,
} from "../types";

export const PI_EVENT = "pi://event";

/**
 * Comandos de Tauri (implementados en Rust, src-tauri/src/lib.rs).
 *
 * `init` / `newSession` / `openSession` devuelven el payload `ready`
 * del sidecar (bloqueo determinista hasta que el runtime está listo).
 * El resto opera sobre la sesión activa.
 */
export const pi = {
  init: (workspace: string) => invoke<ReadyPayload>("pi_init", { workspace }),
  prompt: (text: string, behavior?: "steer" | "followUp") =>
    invoke("pi_send_prompt", { text, behavior }),
  abort: () => invoke("pi_abort"),
  listSessions: (workspace: string) =>
    invoke<{ sessions: SessionInfo[] }>("pi_list_sessions", { workspace }),
  openSession: (path: string, cwd: string) =>
    invoke<ReadyPayload>("pi_open_session", { path, cwd }),
  newSession: (workspace: string) =>
    invoke<ReadyPayload>("pi_new_session", { workspace }),
  listModels: () => invoke<ModelsPayload>("pi_list_models"),
  setModel: (provider: string, id: string) =>
    invoke<ModelChangedPayload>("pi_set_model", { provider, id }),
  listProjects: () => invoke<ProjectsPayload>("pi_list_projects"),
  getThinking: () => invoke<ThinkingPayload>("pi_get_thinking"),
  setThinking: (level: string) => invoke<ThinkingPayload>("pi_set_thinking", { level }),
  shutdown: () => invoke("pi_shutdown"),
  /** Abre un enlace en el navegador del sistema (comando Rust `pi_open_url`). */
  openUrl: (url: string) => invoke<null>("pi_open_url", { url }),
  /** Diálogo nativo para elegir una carpeta; `null` si se cancela. */
  pickFolder: (start?: string) => invoke<string | null>("pi_pick_folder", { start }),
  /** Guarda texto con el diálogo nativo; devuelve la ruta escrita o `null` si se cancela. */
  saveText: (suggested: string, contents: string) =>
    invoke<string | null>("pi_save_text", { suggested, contents }),
};

/** Suscripción a los eventos retransmitidos por el backend Rust. */
export function onPiEvent(cb: (e: PiEvent) => void): Promise<UnlistenFn> {
  return listen<PiEvent>(PI_EVENT, (event) => cb(event.payload));
}
