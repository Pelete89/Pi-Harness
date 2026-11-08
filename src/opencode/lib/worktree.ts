/**
 * Worktrees del proyecto (V7 reducida): aislan una rama en su propio directorio
 * para que el agente trabaje sin tocar tu checkout.
 *
 * Contrato comprobado contra el servidor 2.2.5:
 * - `GET /api/worktree?projectID=` → **array plano** (sin `{data}`) que incluye el
 *   **repo principal** (`{directory}` sin `strategy`) y los creados (`{directory, strategy:"git"}`).
 * - `POST /api/worktree {projectID, name?, branch?}` → `{directory}`. Sin `branch`
 *   el worktree queda en **detached HEAD**; `branch` debe ser una rama **existente**
 *   (si no: 400 `WorktreeError` con el mensaje de git).
 * - `DELETE /api/worktree {projectID, directory, force}` → 204. Con cambios sin
 *   commitear devuelve 400 `WorktreeError`… con **`forceRequired: false`** (no es
 *   fiable): la UI ofrece «forzar» ante cualquier `WorktreeError`.
 * - `POST /api/worktree/refresh` → re-escanea.
 * - `GET /api/vcs/branch?location[directory]=` → nombres de rama del repo.
 */

import { OcApiError, type OcClient } from "./api";

export interface OcWorktree {
  directory: string;
  /** `"git"` en los worktrees creados; ausente en el repo principal. */
  strategy?: string;
}

export interface WorktreeErrorInfo {
  message: string;
  forceRequired: boolean;
}

/** Ramas del repo (para el selector del diálogo). */
export async function listBranches(
  client: OcClient,
  directory: string,
  signal?: AbortSignal,
): Promise<string[]> {
  const response = await client.request<{ data: string[] }>("/api/vcs/branch", {
    query: { location: { directory } },
    signal,
  });
  return response.data ?? [];
}

/** Worktrees del proyecto (incluye el repo principal). */
export async function listWorktrees(
  client: OcClient,
  projectID: string,
  signal?: AbortSignal,
): Promise<OcWorktree[]> {
  return client.request<OcWorktree[]>("/api/worktree", {
    query: { projectID },
    signal,
  });
}

export interface CreateWorktreeInput {
  projectID: string;
  /** Nombre de la carpeta dentro del directorio de datos de opencode. */
  name?: string;
  /** Rama existente; sin ella queda en detached HEAD. */
  branch?: string;
}

export async function createWorktree(
  client: OcClient,
  input: CreateWorktreeInput,
  signal?: AbortSignal,
): Promise<OcWorktree> {
  const body: Record<string, unknown> = { projectID: input.projectID };
  if (input.name?.trim()) body.name = input.name.trim();
  if (input.branch?.trim()) body.branch = input.branch.trim();
  return client.request<OcWorktree>("/api/worktree", { method: "POST", body, signal });
}

export async function removeWorktree(
  client: OcClient,
  input: { projectID: string; directory: string; force: boolean },
  signal?: AbortSignal,
): Promise<void> {
  await client.request<void>("/api/worktree", { method: "DELETE", body: input, signal });
}

export async function refreshWorktrees(client: OcClient, projectID: string, signal?: AbortSignal): Promise<void> {
  await client.request<void>("/api/worktree/refresh", { method: "POST", body: { projectID }, signal });
}

/** `WorktreeError` decodificado (mensaje de git + si pide `--force`). */
export function worktreeError(error: unknown): WorktreeErrorInfo | null {
  if (!(error instanceof OcApiError) || error.tag !== "WorktreeError") return null;
  const body = error.body as { data?: { message?: string; forceRequired?: boolean } } | undefined;
  return {
    message: body?.data?.message ?? error.message,
    forceRequired: body?.data?.forceRequired === true,
  };
}

/** Mensaje legible de un error de worktree. */
export function describeWorktreeError(error: unknown): string {
  const info = worktreeError(error);
  if (info) return info.message;
  if (error instanceof OcApiError) {
    if (error.tag === "DirectoryUnavailableError") return "ese directorio no es un repositorio git";
    if (error.tag === "ProjectNotFoundError") return "el proyecto ya no existe en el servidor";
    if (error.tag === "Worktree.SourceDirectoryNotFoundError") return "no se encuentra el repositorio de origen";
    return error.message;
  }
  return String((error as Error)?.message ?? error);
}

/** Último segmento de la ruta (para títulos cortos). */
export function baseName(path: string): string {
  const parts = path.split("/").filter(Boolean);
  return parts[parts.length - 1] ?? path;
}

// ------------------------------------------------------------------ preferencia

/**
 * Repo principal cuando la app está abierta dentro de un worktree. Se guarda en
 * `localStorage` para poder ofrecer «volver al repo» tras reiniciar y para
 * saber el `baseDirectory` de la lista de worktrees.
 */
const BASE_KEY = "pi-harness:oc-worktree-base";

export function readWorktreeBase(): string | null {
  try {
    return localStorage.getItem(BASE_KEY);
  } catch {
    return null;
  }
}

export function saveWorktreeBase(directory: string | null): void {
  try {
    if (directory) localStorage.setItem(BASE_KEY, directory);
    else localStorage.removeItem(BASE_KEY);
  } catch {
    // sin almacenamiento: la preferencia dura la sesión
  }
}

/** ¿El directorio abierto es un worktree de `base`? */
export function isWorktreeOf(directory: string | null, base: string | null): boolean {
  return Boolean(directory && base && directory !== base);
}
