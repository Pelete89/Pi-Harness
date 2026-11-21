/**
 * Cliente HTTP/SSE del cuarto motor: **MLX** (`mlx_lm.server`).
 *
 * Rust lanza el server y devuelve `{url, port, pid, modelId, ...}`; React solo habla
 * con su API OpenAI. **No hay `Authorization`**: `mlx_lm.server` no tiene clave de API
 * (D7 del plan); la protección es `127.0.0.1` + `--allowed-origins` explícito.
 *
 * `mlx_lm.server` no tiene `/health`, `/props` ni `load`/`unload`: el modelo va fijado
 * al proceso, y `GET /v1/models` hace de health (responde en cuanto el server escucha).
 *
 * Esta capa no importa `src/lib/pi.ts` ni `src/types/pi.ts`.
 */

export const CATALOG_TIMEOUT_MS = 15_000;
/** El chat no tiene tope: un turno con razonamiento puede tardar minutos. */
export const CHAT_TIMEOUT_MS = 0;

export interface MlxServerHandle {
  url: string;
  port: number;
  pid: number;
  /** Id del catálogo (`qwen3.5-4b-optiq-4bit`), no el repo. */
  modelId: string;
  repo: string;
  modelPath?: string;
  handshakeMs?: number;
}

export interface MlxModelEntry {
  id: string;
  object?: string;
  created?: number;
  owned_by?: string;
}

export interface MlxUsage {
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
  prompt_tokens_details?: { cached_tokens?: number };
}

export interface MlxStreamDelta {
  role?: string;
  /** Texto de la respuesta. */
  content?: string | null;
  /** Razonamiento: en `mlx_lm.server` es `reasoning` (no `reasoning_content` de llama). */
  reasoning?: string | null;
}

export interface MlxChatChunk {
  id?: string;
  created?: number;
  model?: string;
  /** El chunk de `usage` que manda `include_usage` llega con `choices: []`. */
  choices?: Array<{
    index: number;
    delta?: MlxStreamDelta;
    finish_reason?: string | null;
  }>;
  usage?: MlxUsage | null;
}

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface ChatRequest {
  model: string;
  messages: ChatMessage[];
  stream: true;
  // Muestreo (D-M-S): **si el campo falta, manda el server** (automático). El shell solo
  // manda lo que el usuario escribió en el panel.
  temperature?: number;
  top_p?: number;
  top_k?: number;
  min_p?: number;
  max_tokens?: number;
  /** Razonamiento on/off (Qwen3/Qwen3.5). Medido en M0: `false` responde en ~0,2 s. */
  chat_template_kwargs?: { enable_thinking?: boolean };
  stream_options?: { include_usage?: boolean };
}

export interface ChatCallbacks {
  onChunk?: (chunk: MlxChatChunk) => void;
  onDone?: () => void;
  onError?: (error: unknown) => void;
}

export function normalizeMlxServerUrl(raw: string): string {
  const url = new URL(raw);
  if (url.pathname === "/v1") {
    url.pathname = "/";
  } else if (url.pathname.startsWith("/v1/")) {
    url.pathname = url.pathname.slice(3);
  }
  url.hash = "";
  url.search = "";
  const out = url.toString();
  return out.endsWith("/") ? out.slice(0, -1) : out;
}

export function parseApiError(res: Response, text: string): string {
  try {
    const parsed = JSON.parse(text) as {
      error?: { message?: string } | string;
      message?: string;
    };
    const message =
      (typeof parsed.error === "string" ? parsed.error : parsed.error?.message) ??
      parsed.message ??
      text;
    return `${res.status} ${message || res.statusText}`;
  } catch {
    return `${res.status} ${text || res.statusText}`;
  }
}

export function timeoutSignal(timeoutMs: number, external?: AbortSignal): AbortSignal | undefined {
  if (external) return external;
  if (timeoutMs <= 0) return undefined;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  controller.signal.addEventListener("abort", () => clearTimeout(timer), { once: true });
  return controller.signal;
}

async function requestJson<T>(
  handle: MlxServerHandle,
  path: string,
  init?: RequestInit,
  timeoutMs = CATALOG_TIMEOUT_MS,
): Promise<T> {
  const url = new URL(path, normalizeMlxServerUrl(handle.url));
  const res = await fetch(url.toString(), {
    ...init,
    headers: {
      Accept: "application/json",
      ...(init?.headers as Record<string, string> | undefined),
    },
    signal: timeoutSignal(timeoutMs),
  });

  if (!res.ok) {
    const text = await res.text();
    throw new Error(parseApiError(res, text));
  }

  return (await res.json()) as T;
}

/**
 * Modelos que sirve el server. Es también el **health**: responde 200 en cuanto el
 * server escucha (el modelo se carga en el primer chat, no al arrancar; M0).
 */
export async function listModels(handle: MlxServerHandle): Promise<MlxModelEntry[]> {
  const raw = await requestJson<{ data?: MlxModelEntry[] } | MlxModelEntry[]>(handle, "v1/models");
  if (Array.isArray(raw)) return raw;
  return Array.isArray(raw.data) ? raw.data : [];
}

export async function streamChat(
  handle: MlxServerHandle,
  request: ChatRequest,
  callbacks: ChatCallbacks,
  signal?: AbortSignal,
): Promise<void> {
  const url = new URL("v1/chat/completions", normalizeMlxServerUrl(handle.url));
  let res: Response;
  try {
    res = await fetch(url.toString(), {
      method: "POST",
      headers: {
        Accept: "text/event-stream",
        "Content-Type": "application/json",
      },
      body: JSON.stringify(request),
      signal,
    });
  } catch (error) {
    if (signal?.aborted) callbacks.onDone?.();
    else callbacks.onError?.(error);
    return;
  }

  if (!res.ok) {
    const text = await res.text();
    callbacks.onError?.(new Error(parseApiError(res, text)));
    return;
  }

  if (!res.body) {
    callbacks.onError?.(new Error("el chat SSE no tiene cuerpo"));
    return;
  }

  const reader = res.body.getReader();
  const onAbort = () => void reader.cancel();
  signal?.addEventListener("abort", onAbort, { once: true });

  const decoder = new TextDecoder();
  let buffer = "";

  try {
    while (!signal?.aborted) {
      const { done, value } = await reader.read();
      if (done) break;

      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? "";

      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line.startsWith("data:")) continue;
        const data = line.slice(5).trim();
        if (!data) continue;
        if (data === "[DONE]") {
          callbacks.onDone?.();
          return;
        }

        try {
          callbacks.onChunk?.(JSON.parse(data) as MlxChatChunk);
        } catch {
          // Un chunk mal formado no debe romper el turno.
        }
      }
    }

    // Fin de flujo sin `[DONE]` (o abortado): el turno se cierra igualmente.
    callbacks.onDone?.();
  } catch (error) {
    if (signal?.aborted) callbacks.onDone?.();
    else callbacks.onError?.(error);
  } finally {
    signal?.removeEventListener("abort", onAbort);
  }
}
