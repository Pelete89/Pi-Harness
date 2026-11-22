/**
 * Envío de prompts, interrupción y cola del servidor de opencode (fase O3).
 *
 * `POST /api/session/:id/prompt` **admite el turno de forma duradera** y
 * devuelve el mensaje del usuario (`{id, sessionID, time, type:"user", payload:{text}, delivery}`).
 * `delivery: "steer"` lo entrega en el turno en curso; `"queue"` lo deja en la
 * bandeja para el siguiente (se ve en `GET …/inbox`).
 */

import type { OcClient } from "./api";

export type OcDelivery = "steer" | "queue";

/** Mensaje del usuario devuelto por `prompt` (también forma de la bandeja). */
export interface OcInboxUser {
  id: string;
  sessionID: string;
  time: { created: number };
  type: "user";
  payload: { text: string; [key: string]: unknown };
  delivery: OcDelivery;
}

export interface OcPromptInput {
  text: string;
  delivery?: OcDelivery;
  /** Id del mensaje (opcional). El servidor genera uno si no se pasa. */
  id?: string;
  /** Adjuntos del prompt (D-A1): `data:` para imágenes, `file://` para referencias. */
  files?: { uri: string; name?: string; description?: string }[];
  agents?: unknown[];
  skills?: unknown[];
  metadata?: Record<string, unknown>;
  /** Si es `false`, admite el mensaje pero no arranca el turno. */
  resume?: boolean;
}

export async function sendPrompt(
  client: OcClient,
  sessionID: string,
  input: OcPromptInput,
  signal?: AbortSignal,
): Promise<OcInboxUser> {
  const response = await client.request<{ data: OcInboxUser }>(
    `/api/session/${encodeURIComponent(sessionID)}/prompt`,
    { method: "POST", body: input, signal },
  );
  return response.data;
}

/** Interrumpe el turno en curso. Devuelve si había algo que interrumpir. */
export async function interruptSession(
  client: OcClient,
  sessionID: string,
  signal?: AbortSignal,
): Promise<boolean> {
  const response = await client.request<{ interrupted?: boolean }>(
    `/api/session/${encodeURIComponent(sessionID)}/interrupt`,
    { method: "POST", signal },
  );
  return Boolean(response?.interrupted);
}

/** Elementos de la bandeja (mensajes admitidos que aún no se entregaron). */
export type OcInboxItem = OcInboxUser;

export async function listInbox(
  client: OcClient,
  sessionID: string,
  signal?: AbortSignal,
): Promise<OcInboxItem[]> {
  const response = await client.request<{ data: OcInboxItem[] }>(
    `/api/session/${encodeURIComponent(sessionID)}/inbox`,
    { signal },
  );
  return response.data ?? [];
}

/** Cancela un mensaje en cola antes de que se entregue. */
export async function cancelInboxItem(
  client: OcClient,
  sessionID: string,
  inboxID: string,
  signal?: AbortSignal,
): Promise<void> {
  await client.request<void>(
    `/api/session/${encodeURIComponent(sessionID)}/inbox/${encodeURIComponent(inboxID)}`,
    { method: "DELETE", signal },
  );
}

/** Cambia la entrega de un elemento en cola (`steer` ↔ `queue`). */
export async function updateInboxDelivery(
  client: OcClient,
  sessionID: string,
  inboxID: string,
  delivery: OcDelivery,
  signal?: AbortSignal,
): Promise<void> {
  await client.request<void>(
    `/api/session/${encodeURIComponent(sessionID)}/inbox/${encodeURIComponent(inboxID)}`,
    { method: "PATCH", body: { delivery }, signal },
  );
}

/**
 * Ejecuta un comando de shell suelto en la sesión (`POST …/shell`).
 * El servidor emite `session.shell.started` y `session.shell.ended` con la salida.
 */
export async function runShell(
  client: OcClient,
  sessionID: string,
  command: string,
  signal?: AbortSignal,
): Promise<void> {
  await client.request<void>(`/api/session/${encodeURIComponent(sessionID)}/shell`, {
    method: "POST",
    body: { command },
    signal,
  });
}
