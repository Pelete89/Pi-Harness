/**
 * Terminal del agente (PTY) — fase V5B del plan v2.
 *
 * Contrato comprobado contra `packages/server/src/handlers/pty.ts` de opencode 2.2.5:
 * - `GET /api/pty` → `{location, data: Pty[]}`; `POST /api/pty {command?, args?, cwd?, title?, env?}`
 *   (sin `command` el servidor resuelve el shell de login de la config, `cwd` = location).
 * - `PUT /api/pty/:id {size:{rows,cols}}` · `DELETE /api/pty/:id` (204).
 * - `POST /api/pty/:id/connect-token` con cabecera **`x-opencode-ticket: 1`** → `{ticket, expires_in}`.
 *   La cabecera fuerza preflight: sin ella (o con origen no permitido) → 403.
 * - WebSocket `GET /api/pty/:id/connect?ticket=…&cursor=…`; el **ticket se consume** (uno por conexión).
 *   Salida: trozos UTF-8 crudos + un **frame de control** `0x00` + JSON `{cursor}` (cursor absoluto de
 *   la reproducción); entrada: texto crudo que se escribe en el PTY.
 *
 * El origen de la webview en Tauri está permitido por el servidor (`http://tauri.localhost`,
 * `https://tauri.localhost`, `tauri://localhost` y `http://localhost:*`), así que el ticket se puede pedir
 * desde el frontend y el `WebSocket` del navegador no necesita cabeceras propias.
 */

import { OcApiError, type OcClient } from "./api";

export interface OcPty {
  id: string;
  title: string;
  command: string;
  args: string[];
  cwd: string;
  status: "running" | "exited";
  pid: number;
  exitCode?: number;
}

export interface PtySize {
  rows: number;
  cols: number;
}

export async function listPtys(client: OcClient, signal?: AbortSignal): Promise<OcPty[]> {
  const response = await client.request<{ data: OcPty[] }>("/api/pty", { signal });
  return response.data ?? [];
}

export async function createPty(
  client: OcClient,
  input: { command?: string; args?: string[]; cwd?: string; title?: string; env?: Record<string, string> } = {},
  signal?: AbortSignal,
): Promise<OcPty> {
  const response = await client.request<{ data: OcPty }>("/api/pty", {
    method: "POST",
    body: input,
    signal,
  });
  return response.data;
}

export async function resizePty(
  client: OcClient,
  ptyID: string,
  size: PtySize,
  signal?: AbortSignal,
): Promise<OcPty> {
  const response = await client.request<{ data: OcPty }>(`/api/pty/${encodeURIComponent(ptyID)}`, {
    method: "PUT",
    body: { size },
    signal,
  });
  return response.data;
}

export async function removePty(client: OcClient, ptyID: string, signal?: AbortSignal): Promise<void> {
  await client.request<void>(`/api/pty/${encodeURIComponent(ptyID)}`, { method: "DELETE", signal });
}

/** Pide un ticket de conexión (cabecera `x-opencode-ticket: 1`, obligatoria). */
export async function createPtyTicket(client: OcClient, ptyID: string, signal?: AbortSignal): Promise<string> {
  const response = await client.request<{ data: { ticket: string; expires_in: number } }>(
    `/api/pty/${encodeURIComponent(ptyID)}/connect-token`,
    { method: "POST", body: {}, headers: { "x-opencode-ticket": "1" }, signal },
  );
  return response.data.ticket;
}

/** `http://host:port` → `ws://host:port` (y `https` → `wss`). */
export function wsUrlFor(baseUrl: string, path: string): string {
  const url = new URL(baseUrl);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  return `${url.origin}${path}`;
}

const META_PREFIX = 0x00;

/**
 * Abre el WebSocket del PTY y va entregando salida como texto.
 *
 * `cursor` permite reanudar la reproducción desde un punto (el que llegó en el último meta frame);
 * el parámetro es opcional y el servidor lo ignora si no es válido.
 */
export async function openPtySocket(
  client: OcClient,
  ptyID: string,
  handlers: {
    onData: (chunk: string) => void;
    onMeta?: (cursor: number) => void;
    onClose?: (code: number, reason: string) => void;
    onError?: (message: string) => void;
  },
  cursor?: number,
): Promise<{ send: (data: string) => void; close: () => void }> {
  const ticket = await createPtyTicket(client, ptyID);
  const query = new URLSearchParams({ ticket });
  if (cursor !== undefined) query.set("cursor", String(cursor));
  const socket = new WebSocket(
    wsUrlFor(client.url, `/api/pty/${encodeURIComponent(ptyID)}/connect?${query.toString()}`),
  );
  socket.binaryType = "arraybuffer";
  const decoder = new TextDecoder();

  socket.addEventListener("message", (event) => {
    const data = event.data;
    if (typeof data === "string") {
      handlers.onData(data);
      return;
    }
    const bytes = new Uint8Array(data instanceof ArrayBuffer ? data : new Uint8Array());
    if (bytes.length === 0) return;
    if (bytes[0] === META_PREFIX) {
      try {
        const meta = JSON.parse(decoder.decode(bytes.subarray(1))) as { cursor?: number };
        if (typeof meta.cursor === "number") handlers.onMeta?.(meta.cursor);
      } catch {
        // frame de control ilegible: se ignora (no es salida del terminal)
      }
      return;
    }
    handlers.onData(decoder.decode(bytes));
  });

  socket.addEventListener("close", (event) => handlers.onClose?.(event.code, event.reason));

  // Espera al `open` para que el primer `send` no se pierda. El listener
  // persistente de `error` se registra SOLO cuando la conexión ya está
  // establecida: registrado antes, un fallo de apertura dispararía los dos
  // (el `reject` de aquí y el `onError` de fuera) y el consumidor informaría
  // dos veces del mismo error.
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("tiempo de espera al conectar el terminal")), 15000);
    socket.addEventListener("open", () => {
      clearTimeout(timer);
      socket.addEventListener("error", () => handlers.onError?.("conexión con el terminal perdida"));
      resolve();
    });
    socket.addEventListener("error", () => {
      clearTimeout(timer);
      reject(new Error("no se pudo conectar el terminal"));
    });
  });

  return {
    send: (data: string) => {
      if (socket.readyState === WebSocket.OPEN) socket.send(data);
    },
    close: () => socket.close(),
  };
}

/** Mensaje legible de un error de terminal. */
export function describePtyError(error: unknown): string {
  if (error instanceof OcApiError) {
    if (error.tag === "PtyNotFoundError") return "la terminal ya no existe en el servidor";
    if (error.tag === "ForbiddenError") return "el servidor rechazó el ticket del terminal (origen no permitido)";
    return error.message;
  }
  return String((error as Error)?.message ?? error);
}
