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

export interface ModelInfo {
  provider: string;
  id: string;
  name?: string;
  reasoning?: boolean;
  /** Modalidades de entrada admitidas por el modelo: `text` y/o `image`. */
  input?: string[];
  contextWindow?: number;
  maxTokens?: number;
  /** Precio en USD por millón de tokens. */
  cost?: ModelCost;
}

/**
 * Coste por millón de tokens, tal como lo define el SDK.
 * Los valores están en USD por millón (ej: 15.0 = $15/M).
 */
export interface ModelCost {
  /** Entrada (input) en USD por millón de tokens. */
  input: number;
  /** Salida (output) en USD por millón de tokens. */
  output: number;
  /** Lectura de caché, si el proveedor lo reporta. */
  cacheRead?: number;
  /** Escritura de caché, si el proveedor lo reporta. */
  cacheWrite?: number;
  /** Pricing por rangos (thresholds). Si existe, se usa el tier cuyo
   *  `inputTokensAbove` sea el mayor que no supere el tamaño del prompt. */
  tiers?: ModelCostTier[];
}

/** Un nivel de pricing por rango de tokens. */
export interface ModelCostTier {
  input: number;
  output: number;
  cacheRead?: number;
  cacheWrite?: number;
  /** Umbral de tokens de entrada a partir del cual aplica este tier. */
  inputTokensAbove: number;
}

/** Respuesta de `pi_list_models`. */
export interface ModelsPayload {
  current: { provider: string; id: string } | null;
  models: ModelInfo[];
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

/** Uso de contexto tal como lo estima el core (para compactación y pie de UI). */
export interface ContextUsage {
  /** Tokens estimados; `null` justo después de una compactación. */
  tokens: number | null;
  contextWindow: number;
  /** Porcentaje sobre la ventana; `null` si `tokens` no se conoce. */
  percent: number | null;
}

/** Respuesta de `session.getSessionStats()` del core (evento `stats` del sidecar). */
export interface SessionStatsPayload {
  sessionFile?: string | null;
  sessionId: string;
  userMessages: number;
  assistantMessages: number;
  toolCalls: number;
  toolResults: number;
  totalMessages: number;
  tokens: {
    input: number;
    output: number;
    cacheRead: number;
    cacheWrite: number;
    total: number;
  };
  /** Gasto acumulado de la sesión en USD (según precios del modelo). */
  cost: number;
  contextUsage?: ContextUsage | null;
}

export type BridgeStatus = "starting" | "idle" | "busy" | "error";

export interface ToolState {
  id: string;
  name: string;
  args: unknown;
  status: "running" | "done" | "error";
  durationMs?: number;
  startedAt: number;
}

/** Mensaje de conversación (operador o respuesta de Pi). */
export interface UiTextMessage {
  kind: "text";
  id: string;
  role: "user" | "assistant";
  text: string;
  /** Razonamiento del modelo (`thinking`), se pinta plegado y separado del texto. */
  thinking?: string;
  /** Momento del mensaje en epoch ms (hora del original si viene del transcript). */
  at?: number;
  streaming?: boolean;
}

/** Ejecución de una herramienta, intercalada en el hilo en orden de llegada. */
export interface UiToolMessage {
  kind: "tool";
  id: string;
  /** `toolCallId` del core: sirve para casar el `tool_end` con su tarjeta. */
  toolId: string;
  name: string;
  args: unknown;
  status: "running" | "done" | "error";
  /** Resultado ya truncado por el sidecar. */
  result?: string;
  /** `true` si el sidecar recortó el resultado. */
  resultTruncated?: boolean;
  durationMs?: number;
  at?: number;
}

/** Ejecución de un comando de shell directo (`! comando`), como en el CLI de Pi. */
export interface UiCommandMessage {
  kind: "command";
  id: string;
  /** Comando tal cual, sin el prefijo `!`. */
  command: string;
  status: "running" | "done" | "error";
  /** Salida ya acumulada (streaming + final). */
  output?: string;
  /** Código de salida del proceso (`0` = OK). */
  exitCode?: number;
  /** `true` si el usuario canceló el comando con Esc. */
  cancelled?: boolean;
  /** `true` si el sidecar recortó la salida. */
  truncated?: boolean;
  at?: number;
}

export type UiMessage = UiTextMessage | UiToolMessage | UiCommandMessage;

/** Entrada del transcript: mensaje de texto o herramienta ya ejecutada. */
export type TranscriptEntry =
  | { kind?: "text"; role: string; text: string; thinking?: string; at?: number }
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

/** Skill cargada por el `DefaultResourceLoader` del SDK (evento `ready`). */
export interface SkillInfo {
  name: string;
  description: string;
  /** Ruta del `SKILL.md`. */
  path: string;
  baseDir?: string;
  scope: "user" | "project" | "temporary";
  /** `npm:<paquete>` para skills de paquete; si no, el scope. */
  source: string;
  origin: "package" | "top-level";
  /** Solo invocable con `/skill:nombre`: no se anuncia al modelo. */
  disableModelInvocation?: boolean;
}

/** Aviso del cargador de recursos (`ResourceDiagnostic`). */
export interface SkillDiagnostic {
  type: "warning" | "error" | "collision";
  message: string;
  path?: string;
}

/** Recursos de la sesión (hoy: skills cargadas y sus diagnósticos). */
export interface SessionResources {
  skills: SkillInfo[];
  diagnostics: SkillDiagnostic[];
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
guardarla**
 * (D-L10 b). La petición mínima (1 token) lleva la clave como override y no
 * escribe en `auth.json`.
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
