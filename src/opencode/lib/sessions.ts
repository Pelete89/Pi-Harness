/**
 * API de proyectos y sesiones del servidor de opencode (fase O1).
 *
 * Formas verificadas contra un `opencode serve` de la versión pineada:
 * - `GET /api/session` usa **`directory` plano** (no `location[directory]`).
 * - El paginado es por **cursor opaco** (`cursor.next`); uno inválido da 400
 *   `InvalidCursorError`, así que hay que reutilizar el que devolvió el servidor.
 * - `GET /api/project` devuelve `{id, canonical, time, sandboxes}` (no `directory`).
 * - `POST /api/session` acepta `{title?, location:{directory}, model?}`.
 */

import type { OcClient } from "./api";

/** Referencia de modelo de la sesión (`variant` suele ser `"default"`). */
export interface OcModelRef {
  providerID: string;
  id: string;
  variant?: string;
}

export interface OcSessionTokens {
  input: number;
  output: number;
  reasoning?: number;
  cache?: { read: number; write: number };
}

/** `PublicSessionInfo` (subconjunto que usa la UI). */
export interface OcSession {
  id: string;
  projectID?: string;
  parentID?: string;
  slug?: string;
  title?: string;
  agent?: string;
  model?: OcModelRef;
  cost?: number;
  tokens?: OcSessionTokens;
  time: { created: number; updated: number; archived?: number };
  location?: { directory: string; project?: { id: string; canonical?: string } };
  version?: string;
}

/** `Project.Info`. */
export interface OcProject {
  id: string;
  canonical: string;
  time: { created: number; updated: number; active: number };
  sandboxes?: unknown[];
}

export interface OcCursor {
  previous: string | null;
  next: string | null;
}

export interface OcSessionPage {
  data: OcSession[];
  cursor: OcCursor;
}

/** Estado de una sesión en ejecución (`GET /api/session/active`). */
export interface OcActiveSession {
  type?: string;
  [key: string]: unknown;
}

export interface ListSessionsOptions {
  /** Directorio de trabajo (filtro principal de la app). */
  directory?: string;
  limit?: number;
  cursor?: string;
  search?: string;
  archived?: boolean;
  order?: "asc" | "desc";
  /**
   * Filtro por sesión padre: un id para las **subsesiones** de esa sesión y
   * `null` para solo las raíces (la lista del sidebar).
   */
  parentID?: string | null;
  signal?: AbortSignal;
}

/** Sesiones del proyecto/directorio, ordenadas y paginadas por cursor. */
export function listSessions(
  client: OcClient,
  { directory, limit, cursor, search, archived, order, parentID, signal }: ListSessionsOptions = {},
): Promise<OcSessionPage> {
  return client.request<OcSessionPage>("/api/session", {
    query: {
      directory,
      limit,
      cursor,
      search,
      archived: archived === undefined ? undefined : archived ? "true" : "false",
      order,
      // Un id filtra las hijas de esa sesión; "null" deja solo las raíces.
      parentID: parentID === undefined ? undefined : parentID === null ? "null" : parentID,
    },
    signal,
  });
}

export interface CreateSessionOptions {
  directory: string;
  title?: string;
  model?: OcModelRef;
  agent?: string;
  /** Sesión madre: crea una **subsesión** (el `task` del modelo hace lo mismo). */
  parentID?: string;
  signal?: AbortSignal;
}

/** Crea una sesión en el directorio indicado (sin mensajes todavía). */
export async function createSession(
  client: OcClient,
  { directory, title, model, agent, parentID, signal }: CreateSessionOptions,
): Promise<OcSession> {
  const response = await client.request<{ data: OcSession }>("/api/session", {
    method: "POST",
    body: {
      ...(title ? { title } : {}),
      ...(model ? { model } : {}),
      ...(agent ? { agent } : {}),
      ...(parentID ? { parentID } : {}),
      location: { directory },
    },
    signal,
  });
  return response.data;
}

export async function getSession(
  client: OcClient,
  id: string,
  signal?: AbortSignal,
): Promise<OcSession> {
  const response = await client.request<{ data: OcSession }>(`/api/session/${encodeURIComponent(id)}`, {
    signal,
  });
  return response.data;
}

export interface UpdateSessionOptions {
  title?: string;
  archived?: boolean;
  signal?: AbortSignal;
}

/** Renombra o archiva/restaura una sesión (204 sin cuerpo). */
export async function updateSession(
  client: OcClient,
  id: string,
  { title, archived, signal }: UpdateSessionOptions,
): Promise<void> {
  await client.request<void>(`/api/session/${encodeURIComponent(id)}`, {
    method: "PATCH",
    body: {
      ...(title === undefined ? {} : { title }),
      ...(archived === undefined ? {} : { archived }),
    },
    signal,
  });
}

export async function deleteSession(
  client: OcClient,
  id: string,
  signal?: AbortSignal,
): Promise<void> {
  await client.request<void>(`/api/session/${encodeURIComponent(id)}`, {
    method: "DELETE",
    signal,
  });
}

/** Sesiones en ejecución **de este proceso** (`data` es un mapa por id). */
export async function activeSessions(
  client: OcClient,
  signal?: AbortSignal,
): Promise<Record<string, OcActiveSession>> {
  const response = await client.request<{ data: Record<string, OcActiveSession> }>(
    "/api/session/active",
    { signal },
  );
  return response.data ?? {};
}

/** Proyectos registrados en el servidor (los crea la primera sesión). */
export function listProjects(
  client: OcClient,
  { archived, signal }: { archived?: boolean; signal?: AbortSignal } = {},
): Promise<OcProject[]> {
  return client.request<OcProject[]>("/api/project", {
    query: { archived: archived === undefined ? undefined : archived ? "true" : "false" },
    signal,
  });
}

/** Ubicación resuelta para un directorio (o la de defecto del servidor). */
export function getLocation(
  client: OcClient,
  directory?: string,
  signal?: AbortSignal,
): Promise<{ directory: string; project: { id: string; directory?: string; canonical?: string } }> {
  return client.request("/api/location", {
    query: directory ? { location: { directory } } : undefined,
    signal,
  });
}

// ---------------------------------------------------------------------------
// Mensajes (los consume el adaptador de O2)
// ---------------------------------------------------------------------------

/** Mensaje proyectado por el servidor (`PublicSessionMessage`); O2 lo estrecha. */
export interface OcMessage {
  id: string;
  type: string;
  time?: { created: number; completed?: number };
  [key: string]: unknown;
}

export interface ListMessagesOptions {
  limit?: number;
  order?: "asc" | "desc";
  cursor?: string;
  type?: string;
  signal?: AbortSignal;
}

/** Mensajes de una sesión, paginados por cursor. */
export function listMessages(
  client: OcClient,
  sessionID: string,
  { limit, order, cursor, type, signal }: ListMessagesOptions = {},
): Promise<{ data: OcMessage[]; cursor: OcCursor }> {
  return client.request(`/api/session/${encodeURIComponent(sessionID)}/message`, {
    query: { limit, order, cursor, type },
    signal,
  });
}

/**
 * Pide una compactación (`POST …/compact`). `steer` (por defecto en el servidor)
 * la ejecuta en el siguiente límite de paso, no espera a la cola.
 */
export async function compactSession(
  client: OcClient,
  sessionID: string,
  delivery?: "steer" | "queue",
  signal?: AbortSignal,
): Promise<void> {
  await client.request(`/api/session/${encodeURIComponent(sessionID)}/compact`, {
    method: "POST",
    body: delivery ? { delivery } : {},
    signal,
  });
}

/**
 * Estimación de tokens de un conjunto de mensajes (~4 caracteres por token).
 *
 * Se usa **solo** como aproximación del contexto tras abrir o compactar: el dato
 * bueno es `tokens.input` del último `session.step.ended`, que es el tamaño real
 * del prompt que se envió al modelo.
 */
export function estimateTokens(messages: readonly unknown[]): number {
  let chars = 0;
  for (const message of messages) {
    try {
      chars += JSON.stringify(message).length;
    } catch {
      // cualquier cosa rara cuenta como 0
    }
  }
  return Math.ceil(chars / 4);
}

/** Mensajes activos tras la última compactación (`GET …/context`). */
export async function getContext(
  client: OcClient,
  sessionID: string,
  signal?: AbortSignal,
): Promise<OcMessage[]> {
  const response = await client.request<{ data: OcMessage[] }>(
    `/api/session/${encodeURIComponent(sessionID)}/context`,
    { signal },
  );
  return response.data ?? [];
}

// ---------------------------------------------------------------------------
// Utilidades de presentación
// ---------------------------------------------------------------------------

/** Título visible de una sesión (las nuevas llegan sin título). */
export function sessionLabel(session: OcSession): string {
  const title = session.title?.trim();
  if (title) return title;
  return session.slug?.trim() || "Sesión sin título";
}

/** Modelo de la sesión como `provider/id` (o `null`). */
export function sessionModelKey(session: OcSession | null | undefined): string | null {
  if (!session?.model?.id) return null;
  return `${session.model.providerID}/${session.model.id}`;
}

/** Tokens de la sesión sumando caché y razonamiento, para el pie. */
export function sessionTokenTotal(session: OcSession | null | undefined): number {
  const t = session?.tokens;
  if (!t) return 0;
  return (t.input ?? 0) + (t.output ?? 0) + (t.reasoning ?? 0) + (t.cache?.read ?? 0) + (t.cache?.write ?? 0);
}
