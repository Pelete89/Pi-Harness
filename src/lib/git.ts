/**
 * Estado y diff del repositorio del proyecto (H4/H6 del plan
 * `docs/plan-pi-terminal-y-cambios.md`).
 *
 * Vive en Rust (`src-tauri/src/git.rs`): son comandos `async` sin estado, **solo lectura**.
 * Aquí se envuelven y se normalizan al tipo `DiffFile` que pinta `components/DiffPanel.tsx`.
 */

import { invoke } from "@tauri-apps/api/core";
import type { DiffFile } from "./diffView";

export interface GitFile {
  path: string;
  status: string;
  staged: boolean;
  origPath?: string | null;
}

export interface GitStatus {
  repo: boolean;
  branch: string | null;
  files: GitFile[];
  truncated: boolean;
  error: string | null;
}

export interface GitDiffFile {
  path: string;
  additions: number;
  deletions: number;
  binary: boolean;
}

export interface GitDiff {
  repo: boolean;
  patch: string;
  files: GitDiffFile[];
  truncated: boolean;
  truncatedFiles: boolean;
  error: string | null;
}

export interface GitCommit {
  hash: string;
  short: string;
  subject: string;
  author: string;
  /** Epoch en segundos. */
  time: number;
}

export interface GitLog {
  repo: boolean;
  commits: GitCommit[];
  error: string | null;
}

/** `git status --porcelain=v1 -z --branch` del workspace. */
export function gitStatus(workspace: string): Promise<GitStatus> {
  return invoke<GitStatus>("git_status", { workspace });
}

/** Diff del working tree contra HEAD (o el árbol vacío si no hay commits). */
export function gitDiff(workspace: string): Promise<GitDiff> {
  return invoke<GitDiff>("git_diff", { workspace });
}

/** Historial de commits del workspace (solo lectura). */
export function gitLog(workspace: string, limit = 50): Promise<GitLog> {
  return invoke<GitLog>("git_log", { workspace, limit });
}

/** Diff de un commit concreto (solo hashes: Rust los valida). */
export function gitShow(workspace: string, rev: string): Promise<GitDiff> {
  return invoke<GitDiff>("git_show", { workspace, rev });
}

/**
 * Parte el patch combinado de git en trozos por archivo, usando las cabeceras
 * `diff --git a/… b/…`. Las rutas con espacios se resuelven con el lado `b/`.
 */
export function patchByFile(patch: string): Map<string, string> {
  const out = new Map<string, string>();
  const parts = patch.split(/^diff --git /m);
  for (const part of parts) {
    if (!part.trim()) continue;
    const header = part.split("\n", 1)[0];
    // Rust pide `core.quotePath=false`, pero se toleran comillas por si el patch viene
    // de otro sitio: `"a/ni\303\261o.md" "b/ni\303\261o.md"` → `niño.md`.
    const clean = header.replace(/"/g, "");
    const at = clean.lastIndexOf(" b/");
    const path = at >= 0 ? clean.slice(at + 3) : clean;
    out.set(path, `diff --git ${part}`);
  }
  return out;
}

/**
 * Combina estado + diff en la lista que pinta el panel.
 *
 * Los **no rastreados** se listan con su estado y **sin patch** (D-T14): su contenido no
 * está en `git diff HEAD`.
 */
export function toDiffFiles(status: GitStatus, diff: GitDiff): DiffFile[] {
  // En el historial no hay `status` del árbol: se deduce del propio diff.
  const byPath = patchByFile(diff.patch);
  const statusOf = new Map(status.files.map((file) => [file.path, file]));

  const files: DiffFile[] = diff.files.map((file) => {
    const state = statusOf.get(file.path);
    return {
      file: file.path,
      patch: byPath.get(file.path) ?? "",
      additions: file.additions,
      deletions: file.deletions,
      status: state?.status ?? (file.additions > 0 && file.deletions === 0 ? "A" : "M"),
      binary: file.binary,
    };
  });

  // No rastreados: aparecen en el estado pero no en el diff.
  for (const entry of status.files) {
    if (entry.status !== "?" || files.some((file) => file.file === entry.path)) continue;
    files.push({
      file: entry.path,
      patch: "",
      additions: 0,
      deletions: 0,
      status: "?",
    });
  }

  return files;
}

/** Igual que `toDiffFiles`, pero para el diff de un commit (no hay árbol de trabajo). */
export function commitDiffFiles(diff: GitDiff): DiffFile[] {
  const byPath = patchByFile(diff.patch);
  return diff.files.map((file) => ({
    file: file.path,
    patch: byPath.get(file.path) ?? "",
    additions: file.additions,
    deletions: file.deletions,
    status: file.additions > 0 && file.deletions === 0 ? "A" : file.deletions > 0 && file.additions === 0 ? "D" : "M",
    binary: file.binary,
  }));
}
