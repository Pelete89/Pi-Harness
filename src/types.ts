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
  cost?: { input: number; output: number };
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

export type UiMessage = UiTextMessage | UiToolMessage;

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
    };

export interface PiEvent {
  type: string;
  [key: string]: unknown;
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
  [key: string]: unknown;
};
