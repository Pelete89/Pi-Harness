/**
 * Comandos del cuarto motor MLX que viven en Rust: catálogo, runtime, descarga y
 * proceso del server. Los tipos reflejan los payloads de `src-tauri/src/mlx*.rs`
 * (camelCase por `serde(rename_all = "camelCase")`).
 *
 * Los argumentos se pasan en camelCase; Tauri v2 los convierte a snake_case en Rust.
 */

import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import type { MlxServerHandle } from "./api.ts";

/** Estado de una entrada del catálogo (plan §4.2). `state` sale de `resolve_state`. */
export type MlxCatalogState =
  | "no_aplicable"
  | "falta_runtime"
  | "falta_descargar"
  | "en_cache"
  | "listo"
  | "error";

/** Estado del runtime (uv + venv + mlx-lm). */
export type MlxRuntimeState = "no_aplicable" | "falta_runtime" | "listo" | "error";

export interface MlxFileView {
  name: string;
  size: number;
  optional: boolean;
  lfs: boolean;
  present: boolean;
  sizeOk: boolean;
  path: string;
}

export interface MlxEntryView {
  id: string;
  name: string;
  runtime: string;
  repo: string;
  revision: string;
  sizeBytes: number;
  quant: string;
  license: string;
  minRamGB: number;
  requires: { os: string; arch: string };
  features: { thinking: boolean; tools: boolean };
  notes: string;
  files: MlxFileView[];
  state: MlxCatalogState;
  reason: string;
  runtimeState: MlxRuntimeState;
  modelState: string;
  cacheDir: string;
  snapshotPath: string | null;
  filesRequired: number;
  filesPresent: number;
  filesMissing: string[];
  sizeMismatches: string[];
  bytesCached: number;
  verified: boolean;
}

export interface MlxRuntimeInfo {
  uvVersion: string;
  uvSha256: string;
  python: string;
  mlxLmVersion: string;
  mlxVersion: string;
  venvPath: string;
  installedAt: string;
  venvSizeMB: number;
  verified: boolean;
}

export interface MlxRuntimeStatus {
  state: MlxRuntimeState;
  reason: string;
  dataDir: string;
  venvPath: string;
  runtimeJsonPath: string;
  uvPath: string;
  serverEntry: string;
  pythonOk: boolean;
  installed: MlxRuntimeInfo | null;
}

export interface MlxPinned {
  uv: string;
  uvSha256: string;
  mlxLm: string;
  mlx: string;
  pythonTarget: string;
  pythonMin: string;
}

export interface MlxCatalog {
  engine: "mlx";
  platform: { os: string; arch: string };
  pinned: MlxPinned;
  runtime: MlxRuntimeStatus;
  cacheDir: string;
  entries: MlxEntryView[];
}

/** `mlx_start` añade los campos de estado; si el server ya corría, solo vienen los básicos. */
export interface MlxStartResult extends MlxServerHandle {
  runtimeState?: MlxRuntimeState;
  modelState?: string;
  allowedOrigins?: string[];
  pidFile?: string;
  handshakeAttempts?: number;
}

export interface MlxStatus {
  engine: "mlx";
  running: boolean;
  process: (MlxServerHandle & Record<string, unknown>) | null;
  runtime: MlxRuntimeStatus;
  pidFile: string;
}

export interface MlxInstallResult {
  skipped: boolean;
  uvDownloaded?: boolean;
  uvSha256?: string;
  uvPath?: string;
  python?: string;
  pythonPath?: string;
  venvPath?: string;
  venvSizeMB?: number;
  estimateMB?: number;
  freeMB?: number;
  installed?: boolean;
  runtime: MlxRuntimeStatus;
  steps: unknown[];
}

export interface MlxRemoveResult {
  removed: boolean;
  reason?: string;
  venv?: boolean;
  runtimeJson?: boolean;
  freedMB?: number;
  keptUv?: boolean;
}

export interface MlxDownloadFile {
  path: string;
  optional: boolean;
  action: string;
  digest?: string | null;
  bytesWritten?: number;
  contentOk?: boolean;
  error?: string | null;
}

export interface MlxDownloadResult {
  engine: "mlx";
  phase: string;
  modelId: string;
  repo: string;
  revision: string;
  cacheDir: string;
  snapshotPath: string | null;
  files: MlxDownloadFile[];
  requiredOk: boolean;
  canRecord: boolean;
  verified: boolean;
  verifiedNow: boolean;
  bytesWritten: number;
  freeMB?: number;
  steps: unknown[];
}

/** Evento `mlx://progress`: `phase` y `status` siempre; el resto depende de la fase. */
export interface MlxProgressPayload {
  engine: "mlx";
  phase: string;
  step?: string;
  status?: string;
  message?: string;
  [extra: string]: unknown;
}

export interface MlxLogPayload {
  stream: string;
  line: string;
}

export interface MlxExitedPayload {
  code: number | null;
}

export function catalogList(): Promise<MlxCatalog> {
  return invoke<MlxCatalog>("catalog_list");
}

export function mlxStatus(): Promise<MlxStatus> {
  return invoke<MlxStatus>("mlx_status");
}

/** Idempotente por modelo: si corre otro, Rust lo para y relanza con este. */
export function startServer(modelId: string): Promise<MlxStartResult> {
  return invoke<MlxStartResult>("mlx_start", { modelId });
}

export function stopServer(): Promise<{ stopped: boolean; engine: "mlx" }> {
  return invoke("mlx_stop");
}

export function installRuntime(consent: boolean): Promise<MlxInstallResult> {
  return invoke<MlxInstallResult>("mlx_install_runtime", { consent });
}

export function removeRuntime(consent: boolean): Promise<MlxRemoveResult> {
  return invoke<MlxRemoveResult>("mlx_remove_runtime", { consent });
}

export function downloadModel(
  modelId: string,
  consent: boolean,
  includeOptional: boolean,
): Promise<MlxDownloadResult> {
  return invoke<MlxDownloadResult>("mlx_download_model", { modelId, consent, includeOptional });
}

/** Suscribe a los tres eventos del motor. Devuelve la función que los quita a todos. */
export async function listenMlx(handlers: {
  onProgress?: (payload: MlxProgressPayload) => void;
  onLog?: (payload: MlxLogPayload) => void;
  onExited?: (payload: MlxExitedPayload) => void;
}): Promise<UnlistenFn> {
  const unlisteners = await Promise.all([
    listen<MlxProgressPayload>("mlx://progress", (e) => handlers.onProgress?.(e.payload)),
    listen<MlxLogPayload>("mlx://log", (e) => handlers.onLog?.(e.payload)),
    listen<MlxExitedPayload>("mlx://exited", (e) => handlers.onExited?.(e.payload)),
  ]);
  return () => {
    for (const unlisten of unlisteners) unlisten();
  };
}
