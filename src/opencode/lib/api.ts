/**
 * Cliente HTTP del servidor de opencode (fase O0b).
 *
 * Reglas:
 * - **Basic auth**: usuario fijo `opencode`, password generado por Rust en cada
 *   arranque del servidor (`oc_start`). El password no se registra ni se pinta.
 * - **Query**: `GET /api/session` usa `?directory=…` plano, pero casi todo lo
 *   demás usa el deepObject `?location[directory]=…`. El wrapper lo distingue
 *   para no repetir el error en cada llamada.
 * - **Errores**: opencode devuelve `{ _tag, message }` (Effect) o `{ error: {…} }`.
 *   Se normalizan a `OcApiError` para que la UI muestre algo accionable.
 */

/** Datos que devuelve `oc_start` (Rust). El password no sale de aquí. */
export interface ServerHandle {
  url: string;
  password: string;
  version: string;
}

/** Error normalizado de la API. */
export class OcApiError extends Error {
  constructor(
    readonly status: number,
    readonly tag: string,
    message: string,
    readonly body?: unknown,
  ) {
    super(message);
    this.name = "OcApiError";
  }
}

/** `Authorization: Basic base64("opencode:<password>")`. */
export function basicToken(password: string): string {
  return btoa(`opencode:${password}`);
}

/**
 * Token para SSE (`EventSource` no admite cabeceras): el servidor acepta
 * `?auth_token=` con el mismo Basic ya codificado en base64.
 */
export function authToken(password: string): string {
  return encodeURIComponent(basicToken(password));
}

/** Valor de query: escalar o `location` (deepObject). */
export type QueryValue = string | number | boolean | null | undefined;
export type Query = Record<string, QueryValue | { directory?: string }>;

/**
 * Serializa la query. `location` se expande a `location[directory]=…`; el resto
 * va plano. `undefined`/`null` se omiten.
 */
export function buildQuery(query: Query | undefined): string {
  if (!query) return "";
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === null) continue;
    if (key === "location" && typeof value === "object") {
      if (value.directory) params.set("location[directory]", value.directory);
      continue;
    }
    params.set(key, String(value));
  }
  const text = params.toString();
  return text ? `?${text}` : "";
}

export interface RequestOptions {
  method?: "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
  query?: Query;
  body?: unknown;
  /** Cabeceras extra (p. ej. `x-opencode-ticket: 1` para el ticket del PTY). */
  headers?: Record<string, string>;
  signal?: AbortSignal;
  timeoutMs?: number;
}

/** Cliente mínimo del servidor de opencode. */
export class OcClient {
  constructor(private readonly base: string, private readonly password: string) {}

  get url(): string {
    return this.base;
  }

  async request<T>(path: string, options: RequestOptions = {}): Promise<T> {
    const { method = "GET", query, body, headers, signal, timeoutMs = 20_000 } = options;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const onAbort = () => controller.abort();
    signal?.addEventListener("abort", onAbort);

    try {
      const response = await fetch(`${this.base}${path}${buildQuery(query)}`, {
        method,
        headers: {
          Authorization: `Basic ${basicToken(this.password)}`,
          Accept: "application/json",
          ...(body === undefined ? {} : { "Content-Type": "application/json" }),
          ...headers,
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: controller.signal,
      });

      const text = await response.text();
      const parsed = text ? safeJson(text) : undefined;

      if (!response.ok) {
        const tag =
          (isRecord(parsed) && typeof parsed._tag === "string" && parsed._tag) ||
          (isRecord(parsed) && isRecord(parsed.error) && typeof parsed.error.type === "string"
            ? parsed.error.type
            : `HTTP ${response.status}`);
        const message =
          (isRecord(parsed) && typeof parsed.message === "string" && parsed.message) ||
          (isRecord(parsed) && isRecord(parsed.error) && typeof parsed.error.message === "string"
            ? parsed.error.message
            : `${response.status} ${response.statusText}`);
        throw new OcApiError(response.status, tag, message, parsed);
      }

      return parsed as T;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    }
  }
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

// ---------------------------------------------------------------------------
// Servidor
// ---------------------------------------------------------------------------

export interface ServerInfo {
  version?: string;
  pid?: number;
  hostname?: string;
  urls?: string[];
  capabilities?: Record<string, unknown>;
}

/** `GET /api/info`: identidad del servidor (lo primero que hay que ver vivo). */
export function serverInfo(client: OcClient, signal?: AbortSignal): Promise<ServerInfo> {
  return client.request<ServerInfo>("/api/info", { signal, timeoutMs: 5_000 });
}

export interface HealthOptions {
  /** Tiempo total máximo esperando a que el servidor responda. */
  timeoutMs?: number;
  /** Espera entre intentos. */
  intervalMs?: number;
  signal?: AbortSignal;
  onAttempt?: (attempt: number) => void;
}

/**
 * Espera a que el servidor responda `GET /api/info` (lo llama React, no Rust).
 * Lanza el último error si se agota el tiempo.
 */
export async function waitForServer(
  client: OcClient,
  { timeoutMs = 20_000, intervalMs = 250, signal, onAttempt }: HealthOptions = {},
): Promise<ServerInfo> {
  const deadline = Date.now() + timeoutMs;
  let attempt = 0;
  let lastError: unknown;

  while (Date.now() < deadline) {
    if (signal?.aborted) throw new DOMException("cancelado", "AbortError");
    attempt += 1;
    onAttempt?.(attempt);
    try {
      return await serverInfo(client, signal);
    } catch (error) {
      lastError = error;
      await sleep(intervalMs, signal);
    }
  }

  throw lastError instanceof Error
    ? lastError
    : new Error(`el servidor no respondió en ${timeoutMs} ms`);
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        reject(new DOMException("cancelado", "AbortError"));
      },
      { once: true },
    );
  });
}
