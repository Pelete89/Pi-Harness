/**
 * Suscripción al stream SSE del servidor de opencode (`GET /api/event`).
 *
 * Detalles que importan (plan §3.2 y §5.2):
 * - `EventSource` **no** permite cabeceras, así que se autentica con
 *   `?auth_token=` (el mismo Basic en base64, ya URL-encoded).
 * - El password cambia en cada arranque: **recrear** la suscripción tras
 *   `oc_start` o `oc://exited`; reintentar con el token viejo es un bucle de 401.
 * - La SSE es "volatile by contract": al reconectar se pierden eventos. Por eso
 *   `onReconnect` debe disparar un `resync()` de mensajes (fase O2).
 * - Un consumidor lento puede desbordar el stream; `EventSource` reconecta solo,
 *   pero aquí llevamos nuestro propio backoff para no martillear.
 */

import { authToken } from "./api";

/** Evento del servidor: `type` + campos. */
export interface OcEvent {
  type: string;
  [key: string]: unknown;
}

export type OcEventStatus = "connecting" | "open" | "closed";

export interface SubscribeOptions {
  /** Base URL del servidor (`http://127.0.0.1:NNNN`). */
  url: string;
  /** Password del servidor (Basic). */
  password: string;
  /**
   * Filtrar tipos en el servidor. Se envía como **parámetros repetidos**
   * (`&types=a&types=b`): el servidor valida cada valor contra un literal y un
   * `a,b,c` en una sola clave da 400 (visto en el log: `schema rejection … kind=Query`).
   * `server.connected` no está en esa lista (llega siempre).
   */
  types?: string[];
  onEvent: (event: OcEvent) => void;
  /** Estado de la conexión (para pintar el indicador). */
  onStatus?: (status: OcEventStatus) => void;
  /** El stream se abrió al menos una vez y se volvió a abrir: toca resync. */
  onReconnect?: () => void;
  onError?: (error: Event) => void;
}

/** Backoff de reconexión (ms). */
const BACKOFF = [500, 1_000, 2_000, 4_000, 8_000];

/**
 * Abre el stream y lo mantiene: devuelve la función para cerrarlo del todo.
 * Tras un cierre inesperado, reconecta con backoff y avisa por `onReconnect`.
 */
export function subscribe({
  url,
  password,
  types,
  onEvent,
  onStatus,
  onReconnect,
  onError,
}: SubscribeOptions): () => void {
  let source: EventSource | null = null;
  let closed = false;
  let opened = false;
  let attempt = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const buildUrl = () => {
    // `authToken` ya devuelve el base64 listo para query (sin doble codificación).
    const token = authToken(password);
    const filter = (types ?? []).map((type) => `&types=${encodeURIComponent(type)}`).join("");
    return `${url.replace(/\/$/, "")}/api/event?auth_token=${token}${filter}`;
  };

  const connect = () => {
    if (closed) return;
    onStatus?.("connecting");

    const es = new EventSource(buildUrl());
    source = es;

    es.onopen = () => {
      if (closed) return;
      attempt = 0;
      onStatus?.("open");
      if (opened) onReconnect?.();
      opened = true;
    };

    es.onmessage = (message) => {
      if (closed || !message.data) return;
      try {
        const event = JSON.parse(message.data) as OcEvent;
        if (typeof event?.type === "string") onEvent(event);
      } catch {
        // Línea no-JSON: se ignora (el protocolo es JSON, pero no rompemos el stream).
      }
    };

    es.onerror = (error) => {
      if (closed) return;
      onError?.(error);
      onStatus?.("closed");
      es.close();
      source = null;
      const wait = BACKOFF[Math.min(attempt, BACKOFF.length - 1)];
      attempt += 1;
      timer = setTimeout(connect, wait);
    };
  };

  connect();

  return () => {
    closed = true;
    if (timer) clearTimeout(timer);
    timer = null;
    source?.close();
    source = null;
    onStatus?.("closed");
  };
}

/** Eventos que cambian el catálogo de modelos (D-R10). */
const MODEL_REFRESH_EVENTS = new Set([
  "credential.updated",
  "credential.switched",
  "integration.updated",
]);

/**
 * ¿Este evento justifica volver a pedir `GET /api/model`? (D-R11)
 *
 * Función pura a propósito: `scripts/qa-opencode.mjs` la comprueba sin app ni
 * servidor. `server.connected` **no** está aquí (llega en cada apertura del
 * stream y no informa de cambios de catálogo).
 */
export function shouldRefreshModels(type: string): boolean {
  return MODEL_REFRESH_EVENTS.has(type);
}

/** Planificador del debounce; se sustituye en QA para no esperar temporizadores reales. */
export type DebounceScheduler = (fire: () => void, ms: number) => () => void;

/**
 * Debounce de 400 ms (D-R10): una ráfaga de eventos produce **una** petición,
 * no una por evento. El primer `push()` arma el temporizador; los siguientes,
 * mientras está armado, no vuelven a armarlo.
 */
export function createDebouncer(
  delayMs: number,
  fire: () => void,
  schedule: DebounceScheduler = (fn, ms) => {
    const timer = setTimeout(fn, ms);
    return () => clearTimeout(timer);
  },
): { push: () => void; cancel: () => void } {
  let cancel: (() => void) | null = null;
  return {
    push() {
      if (cancel) return;
      cancel = schedule(() => {
        cancel = null;
        fire();
      }, delayMs);
    },
    cancel() {
      if (cancel) cancel();
      cancel = null;
    },
  };
}

/**
 * Suscripción a los eventos del proceso que emite Rust (no confundir con la SSE):
 * hoy solo `oc://exited`. Se importa `listen` de forma perezosa para que este
 * módulo siga siendo usable sin Tauri (navegador).
 */
export type OcProcessEvent = { code: number | null };

export async function listenProcessExit(
  handler: (event: OcProcessEvent) => void,
): Promise<() => void> {
  try {
    const { listen } = await import("@tauri-apps/api/event");
    return await listen<OcProcessEvent>("oc://exited", (event) => handler(event.payload));
  } catch {
    // Sin Tauri no hay eventos de proceso.
    return () => {};
  }
}
