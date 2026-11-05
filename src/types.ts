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

export type BridgeStatus = "starting" | "idle" | "busy" | "error";

export interface ToolState {
  id: string;
  name: string;
  args: unknown;
  status: "running" | "done" | "error";
  durationMs?: number;
  startedAt: number;
}

export interface UiMessage {
  id: string;
  role: "user" | "assistant";
  text: string;
  /** Razonamiento del modelo (`thinking`), se pinta plegado y separado del texto. */
  thinking?: string;
  /** Momento del mensaje en epoch ms (hora del original si viene del transcript). */
  at?: number;
  streaming?: boolean;
}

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
  transcript?: { role: string; text: string; thinking?: string; at?: number }[];
  [key: string]: unknown;
};
