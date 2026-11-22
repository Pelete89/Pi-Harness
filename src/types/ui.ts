/**
 * Tipos de UI compartidos por los dos motores (Pi y opencode).
 *
 * Aquí solo vive lo que la interfaz necesita para pintar: mensajes
 * normalizados, modelos, estadísticas y recursos. Los tipos del protocolo de
 * Pi están en `./pi.ts`; `src/types.ts` reexporta ambos para no romper imports.
 */

/**
 * Ficha de sesión: la entrada que el sidebar lista y que `SessionInfoPanel` pinta.
 *
 * La comparten los cuatro motores: Pi la lee del JSONL de `~/.pi/agent/sessions/` y
 * llama/MLX del suyo (`llama/sessions/`, `mlx/sessions/`), así que `created` y
 * `modified` son **opcionales**: un JSONL recién creado puede no traer fechas.
 */
export interface SessionInfo {
  path: string;
  id: string;
  cwd: string;
  name?: string;
  /** `null` = el JSONL no trajo fecha. */
  created?: string | null;
  modified?: string | null;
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

/** Uso de contexto tal como lo estima el core (para compactación y pie de UI). */
export interface ContextUsage {
  /** Tokens estimados; `null` justo después de una compactación. */
  tokens: number | null;
  contextWindow: number;
  /** Porcentaje sobre la ventana; `null` si `tokens` no se conoce. */
  percent: number | null;
}

/** Estadísticas de la sesión (contexto, tokens y gasto) para el pie del compositor. */
export interface SessionStatsPayload {
  /** Fichero de la sesión; solo Pi lo tiene (JSONL). opencode no lo expone. */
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
  /** Tokens por segundo medidos en el turno; solo llama.cpp lo reporta. */
  tokPerSecond?: number | null;
}

/**
 * Estado del motor activo, común a los dos shells.
 * Pi lo llama `BridgeStatus` (alias en `./pi.ts`).
 */
export type EngineStatus = "starting" | "idle" | "busy" | "error";

/** Herramienta en ejecución tal como la pinta `components/ToolStatus.tsx`. */
export interface ToolState {
  id: string;
  name: string;
  args: unknown;
  status: "running" | "done" | "error";
  durationMs?: number;
  startedAt: number;
}

/** Lo que devuelve el comando Rust `pi_read_attachment` (camelCase). */
export interface AttachmentPayload {
  name: string;
  path: string;
  mime: string;
  size: number;
  /** `image` (base64 inline) | `text` | `file` (solo referencia). */
  kind: string;
  dataBase64?: string | null;
  text?: string | null;
}

/**
 * Adjunto de un mensaje de usuario (D-A1).
 *
 * - `image`: viaja inline (base64 en `dataUrl`) porque el modelo la lee como
 *   bloque `image` de su contexto.
 * - `file`: solo referencia. El modelo lo lee con su herramienta `read`; aquí no
 *   hay bytes, sólo nombre/ruta/tamaño.
 *
 * `path` es la ruta de origen (para abrir la imagen en el visor de archivos); en
 * un transcript reconstruido puede faltar, porque el bloque `image` del SDK no
 * guarda el nombre del fichero.
 */
export type UiAttachment =
  | {
      kind: "image";
      name: string;
      mime: string;
      /** `data:<mime>;base64,…` ya re-codificado en el webview (D-A2). */
      dataUrl: string;
      path?: string;
      size?: number;
      /** Base64 no incluido por el tope acumulado del transcript (D-A6): se pinta el marcador. */
      skipped?: boolean;
    }
  | { kind: "file"; name: string; path: string; size: number };

/** Mensaje de conversación (operador o respuesta del modelo). */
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
  /** Adjuntos del mensaje de usuario (se pintan antes del texto). */
  attachments?: UiAttachment[];
}

/**
 * Ejecución de una herramienta, intercalada en el hilo en orden de llegada.
 *
 * `streaming` es el estado previo a la ejecución (opencode lo usa mientras el
 * modelo escribe los argumentos); Pi empieza directamente en `running`.
 */
export interface UiToolMessage {
  kind: "tool";
  id: string;
  /** `toolCallId` del core: sirve para casar el `tool_end` con su tarjeta. */
  toolId: string;
  name: string;
  args: unknown;
  status: "streaming" | "running" | "done" | "error";
  /** Resultado ya truncado por el sidecar. */
  result?: string;
  /** `true` si el sidecar recortó el resultado. */
  resultTruncated?: boolean;
  /** Salida intermedia de la herramienta (opencode: `session.tool.progress`). */
  progress?: string;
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
