/**
 * Permisos del servidor de opencode (fase O4).
 *
 * Cuando el agente va a usar una herramienta, el servidor emite
 * `permission.asked` (efímero) y el turno **se queda esperando** a
 * `POST /api/session/:sessionID/permission/:requestID/reply`. Sin responder, la
 * sesión se bloquea: por eso esta fase va antes que el compositor.
 *
 * Decisiones: `once` (solo esta vez), `always` (guarda una regla para el
 * proyecto) y `reject` (deniega; opcionalmente con `message`).
 */

import type { OcClient } from "./api";

/** `Permission.Request` tal como llega en `permission.asked` y en el listado. */
export interface OcPermissionRequest {
  id: string;
  sessionID: string;
  /** Acción que se autoriza (p. ej. `bash`, `edit`, `webfetch`). */
  action: string;
  /** Recursos concretos (rutas, URLs, comandos…). */
  resources: string[];
  /** Recursos que se guardarían con `always` (sugerencia del servidor). */
  save?: string[];
  metadata?: Record<string, unknown>;
  source?: { type?: string; messageID?: string; id?: string };
  /** Texto que el servidor quiere mostrar al usuario. */
  message?: string;
}

/** Regla guardada (`PermissionSaved.Info`). */
export interface OcSavedRule {
  id: string;
  projectID: string;
  action: string;
  resource: string;
  time: { created: number; updated: number };
}

export type OcPermissionDecision = "once" | "always" | "reject";

/** Pendientes de una ubicación (el servidor las filtra por `location`). */
export async function listPermissionRequests(
  client: OcClient,
  directory?: string,
  signal?: AbortSignal,
): Promise<OcPermissionRequest[]> {
  const response = await client.request<{ data: OcPermissionRequest[] }>("/api/permission/request", {
    query: directory ? { location: { directory } } : undefined,
    signal,
  });
  return response.data ?? [];
}

/** Pendientes de una sesión concreta (resync al abrirla). */
export async function listSessionPermissions(
  client: OcClient,
  sessionID: string,
  signal?: AbortSignal,
): Promise<OcPermissionRequest[]> {
  const response = await client.request<{ data: OcPermissionRequest[] }>(
    `/api/session/${encodeURIComponent(sessionID)}/permission`,
    { signal },
  );
  return response.data ?? [];
}

/** Responde a una petición (204 sin cuerpo). */
export async function replyPermission(
  client: OcClient,
  sessionID: string,
  requestID: string,
  decision: OcPermissionDecision,
  message?: string,
  signal?: AbortSignal,
): Promise<void> {
  await client.request<void>(
    `/api/session/${encodeURIComponent(sessionID)}/permission/${encodeURIComponent(requestID)}/reply`,
    {
      method: "POST",
      body: { decision, ...(message ? { message } : {}) },
      signal,
    },
  );
}

/** Reglas guardadas (`always`), opcionalmente por proyecto. */
export async function listSavedRules(
  client: OcClient,
  projectID?: string,
  signal?: AbortSignal,
): Promise<OcSavedRule[]> {
  const response = await client.request<{ data: OcSavedRule[] }>("/api/permission/saved", {
    query: { projectID },
    signal,
  });
  return response.data ?? [];
}

export async function deleteSavedRule(
  client: OcClient,
  id: string,
  signal?: AbortSignal,
): Promise<void> {
  await client.request<void>(`/api/permission/saved/${encodeURIComponent(id)}`, {
    method: "DELETE",
    signal,
  });
}

export async function updateSavedRule(
  client: OcClient,
  id: string,
  patch: { action?: string; resource?: string },
  signal?: AbortSignal,
): Promise<OcSavedRule> {
  const response = await client.request<{ data: OcSavedRule }>(
    `/api/permission/saved/${encodeURIComponent(id)}`,
    { method: "PATCH", body: patch, signal },
  );
  return response.data;
}

/** Resumen legible de una petición (para el diálogo y los avisos). */
export function permissionSummary(request: OcPermissionRequest): string {
  const resources = request.resources.slice(0, 3).join(", ");
  const extra = request.resources.length > 3 ? ` +${request.resources.length - 3}` : "";
  return `${request.action}: ${resources}${extra}`;
}
