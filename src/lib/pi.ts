import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import type {
  AuthProvidersPayload,
  AuthType,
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
  prompt: (
    text: string,
    behavior?: "steer" | "followUp",
    images?: { data: string; mimeType: string }[],
    files?: string[],
  ) =>
    invoke("pi_send_prompt", {
      text,
      behavior: behavior ?? null,
      images: images && images.length ? images : null,
      files: files && files.length ? files : null,
    }),
  /** Ejecuta un comando de shell directo (`! comando`), como en el CLI de Pi. */
  runCommand: (text: string) => invoke("pi_run_command", { text }),
  abort: () => invoke("pi_abort"),
  listSessions: (workspace: string) =>
    invoke<{ sessions: SessionInfo[] }>("pi_list_sessions", { workspace }),
  openSession: (path: string, cwd: string) =>
    invoke<ReadyPayload>("pi_open_session", { path, cwd }),
  newSession: (workspace: string) =>
    invoke<ReadyPayload>("pi_new_session", { workspace }),
  listModels: () => invoke<ModelsPayload>("pi_list_models"),
  /**
   * Refresco explícito del catálogo dinámico (D-R1). `providers` vacío = todos los
   * configurados (D-R6); `timeoutMs` se acota a 1–30 s en el sidecar (D-R4).
   * Comparte el oneshot `pending_models` con `list_models`: no lanzar los dos a la vez (D-R3).
   */
  refreshModels: (providers?: string[], timeoutMs?: number) =>
    invoke<ModelsPayload>("pi_refresh_models", {
      providers: providers && providers.length ? providers : null,
      timeoutMs: timeoutMs ?? null,
    }),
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

  // ---- Proveedores y credenciales (`/login`) ----
  /** Proveedores con su estado de credenciales (respuesta directa del invoke). */
  authList: () => invoke<AuthProvidersPayload>("pi_auth_list"),
  /**
   * Inicia sesión. No devuelve el resultado: el flujo habla por eventos
   * `auth_started` / `auth_prompt` / `auth_event` / `auth_done`.
   */
  authLogin: (provider: string, authType: AuthType) =>
    invoke("pi_auth_login", { provider, authType }),
  /** Responde a una pregunta del flujo (el valor de un secreto no se registra). */
  authAnswer: (authId: number, promptId: number, value: string) =>
    invoke("pi_auth_answer", { authId, promptId, value }),
  /** Cancela el inicio de sesión activo (con `authId` si se conoce). */
  authCancel: (authId?: number) => invoke("pi_auth_cancel", { authId: authId ?? null }),
  /** Borra la credencial guardada de un proveedor. */
  authLogout: (provider: string) => invoke("pi_auth_logout", { provider }),
  /**
   * Comprueba la clave **antes de guardarla** con una petición mínima (1 token).
   * El resultado llega como evento `auth_key_checked`.
   */
  authCheckKey: (authId: number, promptId: number, provider: string, key: string) =>
    invoke("pi_auth_check_key", { authId, promptId, provider, key }),
};

/** Suscripción a los eventos retransmitidos por el backend Rust. */
export function onPiEvent(cb: (e: PiEvent) => void): Promise<UnlistenFn> {
  return listen<PiEvent>(PI_EVENT, (event) => cb(event.payload));
}
