/**
 * Cliente HTTP/SSE del tercer motor: **llama.cpp**.
 *
 * Rust gestiona el proceso y devuelve `{url, apiKey}`; React solo habla con la
 * API del server. Esta capa no importa `src/lib/pi.ts` ni `src/types/pi.ts`.
 *
 * Timeouts:
 * - catálogo/health/props: 15 s;
 * - carga/descarga/chat: sin timeout duro, pero cancelables con `AbortController`.
 */

import type { SessionStatsPayload } from "../../types/ui.ts";

export const CATALOG_TIMEOUT_MS = 15_000;
export const LOAD_TIMEOUT_MS = 0;
/** Sondeo del estado del modelo tras `load`/`unload` (`loading` → `loaded` en ~2 s medido). */
export const LOAD_POLL_MS = 400;
/** Tope del sondeo: un GGUF grande tarda en cargar, así que es generoso. */
export const LOAD_POLL_TIMEOUT_MS = 180_000;
export const CHAT_TIMEOUT_MS = 0;

export interface LlamaServerHandle {
  url: string;
  apiKey: string;
  port: number;
  backend: string;
  version?: string;
  pid?: number;
  modelsDir?: string;
  pluginPath?: string | null;
  pluginDir?: string;
  pluginDirForBackend?: string;
  pluginExists?: boolean;
  nGpuLayers?: number;
  /** Flags aplicados en **este** arranque (F8): lo que Rust validó, no lo que escribió la UI. */
  flags?: Record<string, string | null>;
  configPath?: string;
  detection?: unknown;
  fallback?: boolean;
  backendState?: unknown;
  handshakeNoise?: string;
  searched?: string[];
}

export interface LlamaModelEntry {
  id: string;
  name?: string;
  status?: string;
  source?: string;
  architecture?: string;
  context_length?: number;
  can_remove?: boolean;
  meta?: Record<string, unknown>;
}

export interface LlamaModelStatus {
  model: string;
  status: string;
  source?: string;
  architecture?: string;
  context_length?: number;
  can_remove?: boolean;
}

export interface LlamaModelProps {
  model?: string;
  path?: string;
  chat_template?: string;
  /** Contexto **efectivo** con el que el server cargó el modelo (D-L12) y su muestreo. */
  default_generation_settings?: {
    n_ctx?: number;
    /** Parámetros efectivos con los que el server generaría (D-L11). */
    params?: Record<string, number | null> | null;
  };
  chat_template_caps?: Record<string, unknown>;
  support_tools?: boolean;
  special?: string[];
  /** Solo cuando `/props` responde sin cargar el modelo. */
  notLoaded?: boolean;
}

export interface LlamaUsage {
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
  cached_tokens?: number;
  prompt_tokens_details?: { cached_tokens?: number };
}

export interface LlamaTimings {
  /** Nombres reales de `b12521` (medido): `predicted_*` y `prompt_*`. */
  predicted_n?: number;
  predicted_ms?: number;
  predicted_per_second?: number;
  prompt_n?: number;
  prompt_ms?: number;
  prompt_per_second?: number;
  cache_n?: number;
  /** Nombres heredados de nightlies anteriores (se aceptan por compatibilidad). */
  prediction_ms?: number;
  tokens?: number;
  token_count?: number;
  tokens_per_second?: number;
}

export interface LlamaStreamDelta {
  role?: string;
  content?: string;
  reasoning_content?: string;
  /** Llamadas a herramienta **troceadas**: se acumulan por `index` (ver `tools.ts`). */
  tool_calls?: ChatToolCall[];
}

/** Llamada a herramienta tal como la manda el server (formato OpenAI). */
export interface ChatToolCall {
  index: number;
  id: string;
  type: "function";
  function: {
    name: string;
    /** JSON en texto; los modelos pequeños lo mandan mal a menudo. */
    arguments: string;
  };
}

/** Definición de herramienta que se manda en `tools`. */
export interface ChatToolDefinition {
  type: "function";
  function: {
    name: string;
    description?: string;
    parameters?: Record<string, unknown>;
  };
}

export interface LlamaChatChunk {
  id?: string;
  created?: number;
  model?: string;
  choices?: Array<{
    index: number;
    delta?: LlamaStreamDelta;
    finish_reason?: string | null;
  }>;
  usage?: LlamaUsage;
  timings?: LlamaTimings;
}

export interface LlamaEvent {
  type: string;
  model?: string;
  status?: string;
  source?: string;
  architecture?: string;
  context_length?: number;
  can_remove?: boolean;
}

/**
 * Mensaje del turno. `assistant` puede llevar `tool_calls` y `tool` es el resultado de
 * una herramienta (con `tool_call_id`): el bucle modelo → herramienta → modelo es de la
 * app, así que estos dos no salen de ningún sitio del server.
 */
export type ChatMessage =
  | { role: "system" | "user"; content: string }
  | { role: "assistant"; content: string; tool_calls?: ChatToolCall[] }
  | { role: "tool"; content: string; tool_call_id: string };

export interface ChatRequest {
  model: string;
  messages: ChatMessage[];
  stream: true;
  /** Herramientas disponibles (se omiten si el modelo no las soporta). */
  tools?: ChatToolDefinition[];
  tool_choice?: "auto" | "none";
  // Muestreo (D-L11): **si el campo falta, manda el modelo/servidor** (automático).
  // El shell solo manda los que el usuario escribió en el panel.
  top_p?: number;
  top_k?: number;
  min_p?: number;
  seed?: number;
  max_tokens?: number;
  temperature?: number;
  stream_options?: { include_usage?: boolean };
  /**
   * Kwargs del chat template Jinja. `enable_thinking` apaga el razonamiento en los
   * modelos que lo soportan (Qwen3/Qwen3.5): medido en `b12521`, la misma pregunta
   * pasa de `26,8 s` con 2100 caracteres de razonamiento a `0,2 s` sin él.
   */
  chat_template_kwargs?: { enable_thinking?: boolean };
}

export interface ChatCallbacks {
  onChunk?: (chunk: LlamaChatChunk) => void;
  onDone?: () => void;
  onError?: (error: unknown) => void;
}

export interface WatchCallbacks {
  onEvent?: (event: LlamaEvent) => void;
  onError?: (error: unknown) => void;
}

export function normalizeLlamaServerUrl(raw: string): string {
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

function parseApiError(res: Response, text: string): string {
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

function timeoutSignal(timeoutMs: number, external?: AbortSignal): AbortSignal | undefined {
  if (external) return external;
  if (timeoutMs <= 0) return undefined;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  controller.signal.addEventListener(
    "abort",
    () => clearTimeout(timer),
    { once: true },
  );
  return controller.signal;
}

async function requestJson<T>(
  handle: LlamaServerHandle,
  path: string,
  init?: RequestInit,
  timeoutMs = CATALOG_TIMEOUT_MS,
  signal?: AbortSignal,
): Promise<T> {
  const url = new URL(path, normalizeLlamaServerUrl(handle.url));
  const headers: Record<string, string> = {
    Authorization: `Bearer ${handle.apiKey}`,
    Accept: "application/json",
    ...(init?.headers as Record<string, string> | undefined),
  };
  const useSignal = timeoutSignal(timeoutMs, signal);

  const res = await fetch(url.toString(), {
    ...init,
    headers,
    signal: useSignal,
  });

  if (!res.ok) {
    const text = await res.text();
    throw new Error(parseApiError(res, text));
  }

  return (await res.json()) as T;
}

export async function health(handle: LlamaServerHandle): Promise<{ status: string }> {
  return requestJson<{ status: string }>(handle, "health");
}

export function normalizeModelStatus(raw: unknown): string | undefined {
  if (typeof raw === "string") return raw;
  if (raw && typeof raw === "object") {
    const value = (raw as { value?: unknown }).value;
    return typeof value === "string" ? value : undefined;
  }
  return undefined;
}

function asModelArray(raw: unknown): Array<Record<string, unknown>> {
  if (Array.isArray(raw)) return raw as Array<Record<string, unknown>>;
  if (raw && typeof raw === "object") {
    const data = (raw as { data?: unknown }).data;
    if (Array.isArray(data)) return data as Array<Record<string, unknown>>;
  }
  return [];
}

export async function listModels(handle: LlamaServerHandle): Promise<LlamaModelEntry[]> {
  const raw = await requestJson<unknown>(handle, "models");
  return asModelArray(raw).map((m) => ({
    id: String(m.id ?? m.name ?? ""),
    name: typeof m.name === "string" ? m.name : undefined,
    status: normalizeModelStatus(m.status),
    source: typeof m.source === "string" ? m.source : undefined,
    architecture: typeof m.architecture === "string" ? m.architecture : undefined,
    context_length: typeof m.context_length === "number" ? m.context_length : undefined,
    can_remove: typeof m.can_remove === "boolean" ? m.can_remove : undefined,
    meta: m,
  }));
}

export async function modelProps(
  handle: LlamaServerHandle,
  model: string,
  signal?: AbortSignal,
): Promise<LlamaModelProps> {
  try {
    return await requestJson<LlamaModelProps>(
      handle,
      `props?model=${encodeURIComponent(model)}&autoload=false`,
      undefined,
      CATALOG_TIMEOUT_MS,
      signal,
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message.includes("model is not loaded")) {
      return { model, notLoaded: true };
    }
    throw error;
  }
}

function normalizeModelStatusResponse(raw: Record<string, unknown>, fallback: string): LlamaModelStatus {
  return {
    model: String(raw.model ?? raw.id ?? fallback),
    status: normalizeModelStatus(raw.status) ?? "",
    source: typeof raw.source === "string" ? raw.source : undefined,
    architecture: typeof raw.architecture === "string" ? raw.architecture : undefined,
    context_length: typeof raw.context_length === "number" ? raw.context_length : undefined,
    can_remove: typeof raw.can_remove === "boolean" ? raw.can_remove : undefined,
  };
}

function modelStatusOf(entry: LlamaModelEntry | undefined, model: string): LlamaModelStatus | null {
  if (!entry) return null;
  return {
    model: entry.id || model,
    status: entry.status ?? "",
    source: entry.source,
    architecture: entry.architecture,
    context_length: entry.context_length,
    can_remove: entry.can_remove,
  };
}

/** Espera cancelable entre sondeos del catálogo. */
function waitPoll(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException("aborted", "AbortError"));
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException("aborted", "AbortError"));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * `POST /models/load` responde `{"success":true}` **antes** de que el modelo esté
 * listo (el router arranca un hijo y carga en segundo plano: se pasó de `loading` a
 * `loaded` en ~2 s). Para no mandar un prompt a un modelo a medias, se sondea el
 * catálogo hasta ver el estado esperado.
 */
async function pollModelStatus(
  handle: LlamaServerHandle,
  model: string,
  wanted: "loaded" | "unloaded",
  signal?: AbortSignal,
): Promise<LlamaModelStatus> {
  const deadline = Date.now() + LOAD_POLL_TIMEOUT_MS;
  let last: LlamaModelStatus = {
    model,
    status: wanted === "loaded" ? "loading" : "unloading",
  };

  while (Date.now() < deadline) {
    const entry = (await listModels(handle)).find((m) => m.id === model);
    const current = modelStatusOf(entry, model);
    if (current) {
      last = current;
      if (current.status === wanted) return current;
      if (current.status === "failed") {
        throw new Error(
          wanted === "loaded" ? `no se pudo cargar ${model}` : `no se pudo soltar ${model}`,
        );
      }
    }
    await waitPoll(LOAD_POLL_MS, signal);
  }

  throw new Error(
    `timeout esperando «${wanted}» de ${model} (último estado: ${last.status || "desconocido"})`,
  );
}

export async function loadModel(
  handle: LlamaServerHandle,
  model: string,
  signal?: AbortSignal,
): Promise<LlamaModelStatus> {
  // Ojo: en `b12521` la ruta es `POST /models/load` con `{"model": id}`.
  // `POST /models/<id>/load` **no existe** (devuelve `404 File Not Found`).
  const raw = await requestJson<Record<string, unknown>>(
    handle,
    "models/load",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model }),
    },
    LOAD_TIMEOUT_MS,
    signal,
  );
  const status = normalizeModelStatusResponse(raw, model);
  if (status.status === "loaded") return status;
  return pollModelStatus(handle, model, "loaded", signal);
}

export async function unloadModel(
  handle: LlamaServerHandle,
  model: string,
  signal?: AbortSignal,
): Promise<LlamaModelStatus> {
  const raw = await requestJson<Record<string, unknown>>(
    handle,
    "models/unload",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model }),
    },
    LOAD_TIMEOUT_MS,
    signal,
  );
  const status = normalizeModelStatusResponse(raw, model);
  if (status.status === "unloaded") return status;
  return pollModelStatus(handle, model, "unloaded", signal);
}

/**
 * Borra un modelo del catálogo del router (F11).
 *
 * Formas medidas en `b12521`:
 * - `POST /models/delete` **no existe** (404);
 * - `DELETE /models` con cuerpo (`{"model": id}`) responde `400 model must be a
 *   non-empty string`: el **cuerpo se ignora**, el id va en la **query**;
 * - `DELETE /models?model=<id>` → `200 {"success":true}`;
 * - una entrada de `models_dir` (`can_remove: false`) responde
 *   `500 model name=… is not removable (not from cache)`;
 * - con el modelo **cargado** también responde 200: lo suelta y borra el snapshot.
 *
 * El borrado toca la caché de Hugging Face (`~/.cache/huggingface/hub`), no solo el
 * catálogo: hay que pedir confirmación explícita en la UI.
 */
export async function deleteModel(
  handle: LlamaServerHandle,
  model: string,
  signal?: AbortSignal,
): Promise<{ success: boolean }> {
  return requestJson<{ success: boolean }>(
    handle,
    `models?model=${encodeURIComponent(model)}`,
    { method: "DELETE" },
    CATALOG_TIMEOUT_MS,
    signal,
  );
}

/**
 * Pide al router que descargue un GGUF.
 *
 * En `b12521` el endpoint es **`POST /models`** con `{"model": "<spec>"}` y el spec es
 * el formato de Hugging Face `<usuario>/<modelo>[:<quant>]`; `POST /models/download`
 * **no existe** (404). La descarga es asíncrona: el modelo aparece en `/models` con su
 * `status` (y la SSE emite `download_progress`), así que el progreso se sigue sondeando
 * el catálogo.
 */
export async function downloadModel(
  handle: LlamaServerHandle,
  spec: string,
  signal?: AbortSignal,
): Promise<unknown> {
  return requestJson<unknown>(
    handle,
    "models",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model: spec }),
    },
    LOAD_TIMEOUT_MS,
    signal,
  );
}

export async function streamChat(
  handle: LlamaServerHandle,
  request: ChatRequest,
  callbacks: ChatCallbacks,
  signal?: AbortSignal,
): Promise<void> {
  const url = new URL("v1/chat/completions", normalizeLlamaServerUrl(handle.url));
  let res: Response;
  try {
    res = await fetch(url.toString(), {
      method: "POST",
      headers: {
        Authorization: `Bearer ${handle.apiKey}`,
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
    const error = new Error(parseApiError(res, text));
    callbacks.onError?.(error);
    return;
  }

  if (!res.body) {
    const error = new Error("el chat SSE no tiene cuerpo");
    callbacks.onError?.(error);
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
          callbacks.onChunk?.(JSON.parse(data) as LlamaChatChunk);
        } catch {
          // Un chunk mal formado no debe romper el turno.
        }
      }
    }

    if (signal?.aborted) callbacks.onDone?.();
  } catch (error) {
    if (signal?.aborted) {
      callbacks.onDone?.();
    } else {
      callbacks.onError?.(error);
    }
  } finally {
    signal?.removeEventListener("abort", onAbort);
  }
}

export async function watchModels(
  handle: LlamaServerHandle,
  callbacks: WatchCallbacks,
  signal?: AbortSignal,
): Promise<void> {
  const url = new URL("models/sse", normalizeLlamaServerUrl(handle.url));
  let res: Response;
  try {
    res = await fetch(url.toString(), {
      headers: {
        Authorization: `Bearer ${handle.apiKey}`,
        Accept: "text/event-stream",
      },
      signal,
    });
  } catch (error) {
    if (!signal?.aborted) callbacks.onError?.(error);
    return;
  }

  if (!res.ok) {
    const text = await res.text();
    const error = new Error(parseApiError(res, text));
    callbacks.onError?.(error);
    return;
  }

  if (!res.body) {
    const error = new Error("el SSE de modelos no tiene cuerpo");
    callbacks.onError?.(error);
    return;
  }

  const reader = res.body.getReader();
  const onAbort = () => void reader.cancel();
  signal?.addEventListener("abort", onAbort, { once: true });

  const decoder = new TextDecoder();
  let buffer = "";
  let currentEvent = "";

  try {
    while (!signal?.aborted) {
      const { done, value } = await reader.read();
      if (done) break;

      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? "";

      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line) {
          currentEvent = "";
          continue;
        }

        if (line.startsWith("event:")) {
          currentEvent = line.slice(6).trim();
          continue;
        }

        if (!line.startsWith("data:")) continue;
        const data = line.slice(5).trim();
        if (!data || data === "[DONE]") continue;

        try {
          const parsed = JSON.parse(data) as Record<string, unknown>;
          callbacks.onEvent?.({
            ...parsed,
            type: String(parsed.type || currentEvent),
            status: normalizeModelStatus(parsed.status),
          } as LlamaEvent);
        } catch {
          // Evento mal formado: se ignora.
        }
      }
    }
  } catch (error) {
    if (!signal?.aborted) callbacks.onError?.(error);
  } finally {
    signal?.removeEventListener("abort", onAbort);
  }
}

export function statsFromTurn(params: {
  model: string;
  usage?: LlamaUsage;
  timings?: LlamaTimings;
  contextWindow?: number;
  userMessages: number;
  assistantMessages: number;
}): SessionStatsPayload {
  const usage = params.usage;
  const timings = params.timings;
  // Tokens/s reales: `predicted_per_second` es el nombre que usa `b12521`.
  const predictedN = timings?.predicted_n ?? timings?.token_count ?? timings?.tokens ?? 0;
  const predictedMs = timings?.predicted_ms ?? timings?.prediction_ms ?? 0;
  const tokPerSecond =
    timings?.predicted_per_second ??
    timings?.tokens_per_second ??
    (predictedMs > 0 && predictedN > 0 ? (predictedN / predictedMs) * 1000 : null);

  const tokens = usage
    ? {
        input: usage.prompt_tokens ?? 0,
        output: usage.completion_tokens ?? 0,
        cacheRead: usage.prompt_tokens_details?.cached_tokens ?? usage.cached_tokens ?? 0,
        cacheWrite: 0,
        total: usage.total_tokens ?? (usage.prompt_tokens ?? 0) + (usage.completion_tokens ?? 0),
      }
    : { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 };

  const contextWindow = params.contextWindow ?? 0;
  const contextTokens = usage?.prompt_tokens ?? null;
  const percent =
    contextTokens != null && contextWindow > 0
      ? Math.min(100, (contextTokens / contextWindow) * 100)
      : null;

  return {
    sessionId: params.model,
    userMessages: params.userMessages,
    assistantMessages: params.assistantMessages,
    toolCalls: 0,
    toolResults: 0,
    totalMessages: params.userMessages + params.assistantMessages,
    tokens,
    cost: 0,
    contextUsage: contextTokens != null && contextWindow > 0
      ? { tokens: contextTokens, contextWindow, percent }
      : null,
    tokPerSecond,
  };
}