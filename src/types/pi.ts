/**
 * Tipos del protocolo de Pi (`src/backend/piBridge.ts` + `src/lib/pi.ts`).
 *
 * Solo los usa el shell de Pi (`src/App.tsx`, `Sidebar`, `SessionInfoPanel`,
 * `useAuthFlow`…). El shell de opencode no debe importarlos.
 */

import type {
  EngineStatus,
  ModelInfo,
  SessionStatsPayload,
  SkillDiagnostic,
  SkillInfo,
} from "./ui";

/** Sesión de Pi leída de `~/.pi/agent/sessions/<cwd>/*.jsonl`. */
export interface SessionInfo {
  path: string;
  id: string;
  cwd: string;
  name?: string;
  created: string;
  modified: string;
  messageCount: number;
  firstMessage: string;
}

/** Bloque `refresh` que solo manda `refresh_models` (D-R2). */
export interface ModelsRefreshInfo {
  /** Proveedores pedidos; vacío = todos los configurados (D-R6). */
  providers: string[];
  /** `Models.refresh()` no rechaza: los errores vienen aquí. */
  errors: { provider: string; message: string }[];
  aborted: boolean;
  elapsedMs: number;
}

/** Respuesta de `pi_list_models` (y de `pi_refresh_models`, con `refresh`). */
export interface ModelsPayload {
  current: { provider: string; id: string } | null;
  models: ModelInfo[];
  /** Presente solo en la respuesta de `pi_refresh_models`. */
  refresh?: ModelsRefreshInfo;
}

/** Proyecto = directorio de trabajo con sesiones guardadas. */
export interface ProjectInfo {
  cwd: string;
  sessionCount: number;
  /** ISO 8601 de la sesión más reciente del proyecto. */
  modified: string;
}

/** Respuesta de `pi_list_projects`. */
export interface ProjectsPayload {
  home: string;
  projects: ProjectInfo[];
}

/** Respuesta de `pi_get_thinking` / `pi_set_thinking`. */
export interface ThinkingPayload {
  level: string;
  available: string[];
}

/** Respuesta de `pi_set_model`. */
export interface ModelChangedPayload {
  provider: string;
  id: string;
  thinkingLevel?: string;
}

/** Alias histórico del estado del puente de Pi. */
export type BridgeStatus = EngineStatus;

/** Imagen inline de un mensaje de usuario, como la guarda el transcript (D-A6). */
export interface TranscriptImage {
  name?: string;
  mimeType: string;
  /** Base64 sin prefijo. Falta cuando se superó el tope acumulado de D-A6. */
  data?: string;
  /** Marcador `[imagen no cargada]`: el base64 no viajó en `ready`. */
  skipped?: boolean;
}

/** Entrada del transcript: mensaje de texto o herramienta ya ejecutada. */
export type TranscriptEntry =
  | {
      kind?: "text";
      role: string;
      text: string;
      thinking?: string;
      at?: number;
      /** Bloques `image` del mensaje de usuario (D-A6). */
      images?: TranscriptImage[];
      /** Rutas de los adjuntos por referencia (D-A1). */
      files?: string[];
    }
  | {
      kind: "tool";
      toolId: string;
      name: string;
      args?: unknown;
      isError?: boolean;
      result?: string;
      resultTruncated?: boolean;
      at?: number;
    }
  | {
      // Entrada de `! comando` escrita por `session.recordBashResult()`.
      kind?: "bashExecution"; role: "bashExecution";
      command: string; output?: string; exitCode?: number;
      cancelled?: boolean; truncated?: boolean; timestamp?: number;
    };

export interface PiEvent {
  type: string;
  [key: string]: unknown;
}

/** Evento `command_update`: un trozo de la salida de un `! comando` en curso. */
export interface CommandUpdatePayload {
  command: string;
  output: string;
  /** `id` del mensaje de comando en el hilo (para casar `command_done`). */
  id: string;
}

/** Evento `command_done`: final de un `! comando`. */
export interface CommandDonePayload {
  command: string;
  exitCode: number;
  cancelled?: boolean;
  truncated?: boolean;
  output?: string;
  /** `id` del mensaje de comando en el hilo (para casar `command_done`). */
  id: string;
}

/** Payload del evento `ready` del sidecar (también respuesta de pi_init cía). */
export type ReadyPayload = {
  sessionId: string;
  sessionFile: string | null;
  model: string | null;
  thinkingLevel?: string;
  tools?: string[];
  transcript?: TranscriptEntry[];
  /** Estadísticas de la sesión (contexto, tokens, gasto). */
  stats?: SessionStatsPayload;
  /** Skills cargadas para esta sesión (nombre, descripción, origen, ruta). */
  skills?: SkillInfo[];
  /** Avisos del cargador de skills (SKILL.md inválidos, colisiones…). */
  skillDiagnostics?: SkillDiagnostic[];
  [key: string]: unknown;
};

// ---------------------------------------------------------------------------
// Proveedores y credenciales (`/login` del CLI): protocolo `auth_*`
// ---------------------------------------------------------------------------

/** Vía por la que el core considera configurado un proveedor (`AuthStatus.source`). */
export type AuthSource =
  | "stored"
  | "runtime"
  | "environment"
  | "fallback"
  | "models_json_key"
  | "models_json_command";

export interface AuthStatusPayload {
  configured: boolean;
  source?: AuthSource;
  /** Etiqueta del core (p. ej. `OPENCODE_API_KEY`) para explicar la vía. */
  label?: string;
}

export type AuthType = "api_key" | "oauth";

/** Un proveedor con su estado de credenciales (evento `auth_providers`). */
export interface AuthProviderInfo {
  id: string;
  name: string;
  oauth?: { name: string; subscription?: boolean; loginLabel?: string };
  /** Ausente = el proveedor no admite API key (p. ej. `openai-codex`). */
  apiKey?: { name: string };
  status: AuthStatusPayload;
  /** Tipo de credencial guardada en `auth.json`, si hay alguna. */
  credentialType?: AuthType;
}

/** Respuesta de `pi_auth_list`. */
export interface AuthProvidersPayload {
  providers: AuthProviderInfo[];
  error?: string;
}

/** Tipos de pregunta que puede hacer un flujo de login. */
export type AuthPromptKind = "text" | "secret" | "select" | "manual_code";

/** Evento `auth_prompt`: la UI responde con `pi_auth_answer`. */
export interface AuthPromptPayload {
  authId: number;
  promptId: number;
  provider: string;
  kind: AuthPromptKind;
  message: string;
  placeholder?: string;
  options?: { id: string; label: string; description?: string }[];
}

/** Evento `auth_event`: avisos del flujo que no piden respuesta. */
export type AuthEventPayload =
  | { type: "info"; message: string; links?: { url: string; label?: string }[] }
  | { type: "auth_url"; url: string; instructions?: string }
  | {
      type: "device_code";
      userCode: string;
      verificationUri: string;
      openBrowserOnConfirm?: boolean;
      copyCodeOnConfirm?: boolean;
      intervalSeconds?: number;
      expiresInSeconds?: number;
    }
  | { type: "progress"; message: string };

/** Evento `auth_done`: final de un inicio de sesión. */
export interface AuthDonePayload {
  authId: number;
  provider: string;
  ok: boolean;
  /** Cierre voluntario: no es un error. */
  cancelled?: boolean;
  /** La credencial se guardó, pero el catálogo no se pudo sincronizar. */
  saved?: boolean;
  error?: string;
  credentialType?: AuthType;
  status?: AuthStatusPayload;
}

/**
 * Evento `auth_key_checked`: resultado de comprobar la clave **antes de
 * guardarla** (D-L10 b). La petición mínima (1 token) lleva la clave como
 * override y no escribe en `auth.json`.
 */
export interface AuthKeyCheckedPayload {
  authId: number;
  /** Pregunta a la que corresponde la comprobación. */
  promptId: number;
  provider: string;
  ok: boolean;
  error?: string;
  /** Modelo usado en la petición de comprobación. */
  model?: string;
  /** Latencia de la petición en ms. */
  latencyMs?: number;
}
