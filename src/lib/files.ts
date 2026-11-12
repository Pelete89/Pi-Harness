/**
 * Archivos del workspace (F1 de `docs/plan-file-viewer.md`).
 *
 * Envoltorios de los comandos Rust `fs_*` y tipos compartidos. **No** toca el protocolo
 * de Pi (`lib/pi.ts`), así que el shell de opencode puede importarlo sin romper la regla
 * de aislamiento entre motores.
 *
 * El backend confina todas las rutas al workspace; aquí solo se normaliza lo que se pinta.
 */

import { invoke } from "@tauri-apps/api/core";

/** EOL del archivo en disco (el editor trabaja siempre con `\n`). */
export type Eol = "lf" | "crlf";

export interface FsEntry {
  name: string;
  /** Ruta absoluta (el padre está canonicalizado). */
  path: string;
  /** Ruta relativa a la raíz del workspace, con `/`. */
  rel: string;
  dir: boolean;
  size: number;
  symlink: boolean;
  ignored: boolean;
}

export interface FsListing {
  path: string;
  rel: string;
  entries: FsEntry[];
  truncated: boolean;
  error: string | null;
}

export interface FsFile {
  path: string;
  rel: string;
  /** Texto normalizado a `\n`; vacío si es binario o hay error. */
  text: string;
  /** Tamaño real del archivo en disco (aunque la lectura se trunque). */
  size: number;
  mtimeMs: number;
  truncated: boolean;
  binary: boolean;
  eol: Eol;
  bom: boolean;
  error: string | null;
}

export interface FsSave {
  ok: boolean;
  /** El archivo cambió en disco desde `baseMtimeMs`; no se escribió nada. */
  conflict: boolean;
  mtimeMs: number | null;
  size: number | null;
  error: string | null;
}

export interface FsFind {
  entries: FsEntry[];
  truncated: boolean;
  error: string | null;
}

export interface FsStat {
  path: string;
  rel: string;
  exists: boolean;
  isFile: boolean;
  size: number;
  mtimeMs: number;
  error: string | null;
}

/** Debe coincidir con `MAX_TEXT_BYTES` de `src-tauri/src/files.rs`. */
export const MAX_TEXT_BYTES = 1_048_576;

/**
 * Lista un directorio. Para la raíz se pasa `path: ""` (no el string `~`): la tilde
 * solo se expande en Rust al resolver el workspace.
 */
export function listDir(root: string, path: string): Promise<FsListing> {
  return invoke<FsListing>("fs_list", { root, path });
}

/**
 * Lee un archivo de texto. Los errores esperables («fuera del workspace», «no existe»,
 * «es un directorio»…) llegan en `error`, no como rechazo del invoke.
 */
export function readFile(root: string, path: string): Promise<FsFile> {
  return invoke<FsFile>("fs_read", { root, path });
}

/**
 * Guarda el texto de una pestaña. `baseMtimeMs` es la `mtime` de la última lectura;
 * si en disco no coincide, el backend devuelve `conflict: true` y no escribe nada.
 * `force` solo se usa después de que el usuario confirme «sobrescribir».
 */
export function writeFile(
  root: string,
  path: string,
  contents: string,
  eol: Eol,
  bom: boolean,
  baseMtimeMs: number,
  force = false,
): Promise<FsSave> {
  return invoke<FsSave>("fs_write", {
    root,
    path,
    contents,
    eol,
    bom,
    baseMtimeMs,
    force,
  });
}

/** Crea un archivo vacío dentro del workspace; nunca sobrescribe. */
export function createFile(root: string, path: string): Promise<FsSave> {
  return invoke<FsSave>("fs_create", { root, path });
}

/** Busca archivos por subcadena en la ruta (respeta los directorios ignorados). */
export function findFiles(root: string, query: string, limit?: number): Promise<FsFind> {
  return invoke<FsFind>("fs_find", { root, query, limit });
}

/** Consulta ligera de `mtime`/existencia para avisar de cambios en disco. */
export function statFile(root: string, path: string): Promise<FsStat> {
  return invoke<FsStat>("fs_stat", { root, path });
}

/** Lenguaje del editor según la extensión; `null` = texto plano. */
export type LanguageId =
  | "javascript"
  | "jsx"
  | "typescript"
  | "tsx"
  | "json"
  | "markdown"
  | "html"
  | "css"
  | "python"
  | "rust"
  | "yaml"
  | "shell";

const EXTENSION_LANGUAGE: Record<string, LanguageId> = {
  js: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  jsx: "jsx",
  ts: "typescript",
  mts: "typescript",
  cts: "typescript",
  tsx: "tsx",
  json: "json",
  jsonc: "json",
  md: "markdown",
  markdown: "markdown",
  html: "html",
  htm: "html",
  css: "css",
  py: "python",
  rs: "rust",
  yaml: "yaml",
  yml: "yaml",
  sh: "shell",
  bash: "shell",
  zsh: "shell",
};

export function languageOf(path: string): LanguageId | null {
  const name = path.split("/").pop() ?? path;
  const dot = name.lastIndexOf(".");
  // `.env`, `Makefile`… no tienen extensión útil: texto plano.
  if (dot <= 0 || dot === name.length - 1) return null;
  return EXTENSION_LANGUAGE[name.slice(dot + 1).toLowerCase()] ?? null;
}

/** Último componente de una ruta (para las pestañas). */
export function baseName(path: string): string {
  const parts = path.split("/").filter(Boolean);
  return parts[parts.length - 1] ?? path;
}
