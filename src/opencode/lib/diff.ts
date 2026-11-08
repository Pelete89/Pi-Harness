/**
 * Diff y revert por turno (fase V2 del plan v2).
 *
 * Contrato comprobado:
 * - `GET /api/session/:id/diff?from=<msgID>&to=<msgID>&context=<n>` →
 *   `{data: FileDiff.Info[]}` con `{file, patch, additions, deletions, status, more?}`.
 *   Sin `from` usa el turno del último mensaje del usuario.
 * - `POST …/revert/stage {messageID, files?}` → `{data: Session.Revert}`
 *   (`{messageID, partID?, snapshot?, files?: FileDiff.Info[]}`).
 * - `POST …/revert/commit` → 204 · `DELETE …/revert` → 204.
 *
 * Cuidado: si el directorio de la sesión ya no existe, el servidor responde
 * **404 `LocationNotFoundError`** (visto con sesiones viejas).
 */

import { OcApiError, type OcClient } from "./api";

export interface OcFileDiff {
  file: string;
  patch: string;
  additions: number;
  deletions: number;
  status: "added" | "deleted" | "modified";
  /** La lista venía truncada (carpeta con demasiadas entradas). */
  more?: true;
}

export interface OcRevert {
  messageID: string;
  partID?: string;
  snapshot?: string;
  files?: OcFileDiff[];
}

export interface DiffOptions {
  from?: string;
  to?: string;
  context?: number;
  signal?: AbortSignal;
}

export async function getDiff(
  client: OcClient,
  sessionID: string,
  { from, to, context, signal }: DiffOptions = {},
): Promise<OcFileDiff[]> {
  const response = await client.request<{ data: OcFileDiff[] }>(
    `/api/session/${encodeURIComponent(sessionID)}/diff`,
    { query: { from, to, context }, signal },
  );
  return response.data ?? [];
}

/**
 * Prepara (stage) el revert de un turno. Con `files: true` **aplica los cambios
 * en disco**; con `files: false` solo mueve la frontera de la sesión.
 */
export async function stageRevert(
  client: OcClient,
  sessionID: string,
  messageID: string,
  files = true,
  signal?: AbortSignal,
): Promise<OcRevert> {
  const response = await client.request<{ data: OcRevert }>(
    `/api/session/${encodeURIComponent(sessionID)}/revert/stage`,
    { method: "POST", body: { messageID, files }, signal },
  );
  return response.data;
}

export async function commitRevert(client: OcClient, sessionID: string, signal?: AbortSignal): Promise<void> {
  await client.request<void>(`/api/session/${encodeURIComponent(sessionID)}/revert/commit`, {
    method: "POST",
    body: {},
    signal,
  });
}

export async function clearRevert(client: OcClient, sessionID: string, signal?: AbortSignal): Promise<void> {
  await client.request<void>(`/api/session/${encodeURIComponent(sessionID)}/revert`, {
    method: "DELETE",
    signal,
  });
}

/** Mensaje legible de un error de diff/revert (`LocationNotFoundError` incluido). */
export function describeDiffError(error: unknown): string {
  if (error instanceof OcApiError) {
    if (error.tag === "LocationNotFoundError") {
      return "el directorio de esta sesión ya no existe: mueve la sesión a una carpeta existente para ver sus cambios.";
    }
    return error.message;
  }
  return String((error as Error)?.message ?? error);
}

export type PatchLineKind = "hunk" | "add" | "del" | "ctx" | "meta";

export interface PatchLine {
  kind: PatchLineKind;
  text: string;
}

/**
 * Parte un `patch` unificado en líneas clasificadas (para pintarlas).
 * No interpreta el diff: solo mira el primer carácter de cada línea.
 */
export function parsePatch(patch: string): PatchLine[] {
  return patch.split("\n").map((text) => {
    if (text.startsWith("@@")) return { kind: "hunk", text };
    if (text.startsWith("+++") || text.startsWith("---")) return { kind: "meta", text };
    if (text.startsWith("+")) return { kind: "add", text };
    if (text.startsWith("-")) return { kind: "del", text };
    return { kind: "ctx", text };
  });
}

/** Totales del conjunto (para la cabecera). */
export function diffTotals(files: OcFileDiff[]): { files: number; additions: number; deletions: number } {
  return files.reduce(
    (acc, file) => ({
      files: acc.files + 1,
      additions: acc.additions + file.additions,
      deletions: acc.deletions + file.deletions,
    }),
    { files: 0, additions: 0, deletions: 0 },
  );
}
