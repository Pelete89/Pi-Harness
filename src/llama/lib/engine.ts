/**
 * Cliente de los comandos de **motor y detección** de llama.cpp (fase L5).
 *
 * Rust hace la detección (`llama_detect.rs`) y las descargas (`llama_download.rs`);
 * aquí solo se tipan las respuestas y se llama a los comandos. Nada de HTTP: el
 * server se toca por `src/llama/lib/api.ts`.
 */

import { invoke } from "@tauri-apps/api/core";

/** Los tres estados de D-L31 (+ `no_aplicable` para backends de otra plataforma). */
export type BackendState =
  | "compatible_ahora"
  | "falta_descargar"
  | "no_soportado"
  | "no_aplicable";

export interface BackendVerdict {
  state: BackendState;
  reason?: string;
  /** Tamaño del plugin que habría que descargar (`falta_descargar`). */
  sizeMB?: number | null;
  /** `HSA_OVERRIDE_GFX_VERSION` sugerido (ROCm). */
  override?: string | null;
}

export interface GpuInfo {
  name: string;
  pciId?: string | null;
  vendor: string;
  vramMB?: number | null;
  /** `true` si la cifra de VRAM es una estimación (UMA/APU/memoria unificada), D-L31. */
  vramApprox?: boolean;
  /** Por qué es aproximada (`comparte la RAM del sistema (UMA/APU)`…). */
  vramNote?: string | null;
  driver?: string | null;
  gfx?: string | null;
  /** `true` si el `gfx` viene del ICD y no de la tabla de `pciId` (es una pista). */
  gfxEstimado: boolean;
  backends: Record<string, BackendVerdict>;
}

export interface Detection {
  gpus: GpuInfo[];
  recommended: string;
  cpuOnly: boolean;
  detectadoEn: number;
  /** Salida del último `--list-devices` (lo que confirmó PROBAR). */
  verificado?: string | null;
  version: string;
  pluginDir: string;
}

export interface PluginInfo {
  exists: boolean;
  path?: string | null;
  dir: string;
  sizeMB?: number | null;
}

export interface BackendsAvailable {
  version: string;
  pluginDir: string;
  plugins: Record<string, PluginInfo>;
}

export interface BackendTest {
  backend: string;
  pluginPath?: string | null;
  output: string;
  ok: boolean;
  preferenceWritten: boolean;
  /** Claves de GPU (`pciId`) en las que se escribió la preferencia (D-L30). */
  preferenceKeys?: string[];
  /** Override con el que se probó (ROCm, D-L27). */
  overrideUsed?: string | null;
  gfx?: string | null;
  configPath: string;
}

export interface BackendDownload {
  backend: string;
  skipped: boolean;
  version: string;
  arch?: string;
  assetName?: string;
  url?: string;
  expectedSha256?: string | null;
  sha256?: string;
  verified?: boolean;
  sizeBytes?: number;
  sizeMB?: number;
  freeMB?: number;
  outputDir: string;
  pluginPath?: string | null;
  stamp: string;
  detection?: Detection;
}

export interface EngineStatusPayload {
  url: string;
  port: number;
  backend: string;
  version: string;
  pid?: number | null;
  modelsDir: string;
  pluginPath?: string | null;
  pluginDir: string;
  pluginDirForBackend?: string;
  configPath: string;
  devices?: string | null;
  preferredBackend?: string | null;
  /** Preferencia por GPU: `pciId` → backend (D-L30). */
  backendPreferences?: Record<string, string>;
  /** `HSA_OVERRIDE_GFX_VERSION` activado por GPU (`pciId` → versión, D-L27). */
  overrides?: Record<string, string>;
  /** Flags aplicados en este arranque (F8). `llama_start` los devuelve validados. */
  flags?: Record<string, string | null>;
  detectionCache?: Detection | null;
  /** Solo lo devuelve `llama_start` (nunca `llama_status`, que no expone secretos). */
  apiKey?: string;
}

/** Detección de GPU/backends. `force` salta el TTL de 24 h del caché (D-L36). */
export async function detect(force = false): Promise<Detection> {
  return invoke<Detection>("llama_detect", { force });
}

export async function backendsAvailable(): Promise<BackendsAvailable> {
  return invoke<BackendsAvailable>("llama_backends_available");
}

/** `llama-server --list-devices` con el plugin del backend (1–3 s). */
export async function devices(backend: string): Promise<{ backend: string; output: string }> {
  return invoke("llama_devices", { backend });
}

/**
 * PROBAR (D-L29): carga el plugin y, **solo si `--list-devices` muestra una GPU**,
 * escribe la preferencia de backend. Un plugin roto no cambia nada.
 */
export async function testBackend(backend: string): Promise<BackendTest> {
  return invoke<BackendTest>("llama_test_backend", { backend });
}

/** Descarga un plugin de backend. `consent` es obligatorio en Rust (D-L33). */
export async function downloadBackend(
  backend: string,
  consent: boolean,
  force = false,
): Promise<BackendDownload> {
  return invoke<BackendDownload>("llama_download_backend", { backend, consent, force });
}

/** Activa/desactiva `HSA_OVERRIDE_GFX_VERSION` para una GPU (D-L27). */
export async function setOverride(
  gpuKey: string,
  overrideValue: string | null,
): Promise<{ gpuKey: string; overrides: Record<string, string> }> {
  return invoke("llama_override_set", { gpuKey, overrideValue });
}

/** Borra el plugin de un backend del data dir (D-L33, exige confirmación). */
export async function removePlugin(
  backend: string,
  consent: boolean,
): Promise<{ backend: string; removed: boolean; dir: string; detection: Detection }> {
  return invoke("llama_plugin_remove", { backend, consent });
}

export async function status(): Promise<EngineStatusPayload | null> {
  return invoke<EngineStatusPayload | null>("llama_status");
}

export async function stop(): Promise<void> {
  await invoke("llama_stop");
}

/** Etiqueta corta del estado de un backend. */
export function stateLabel(state: BackendState): string {
  switch (state) {
    case "compatible_ahora":
      return "COMPATIBLE AHORA";
    case "falta_descargar":
      return "HACE FALTA DESCARGAR";
    case "no_soportado":
      return "NO SOPORTADO";
    case "no_aplicable":
      return "NO APLICABLE";
    default:
      return String(state).toUpperCase();
  }
}

/** Clases Tailwind del badge según el estado (mismos tonos que el resto de la app). */
export function stateClass(state: BackendState): string {
  switch (state) {
    case "compatible_ahora":
      return "border-emerald-800/60 bg-emerald-950/40 text-emerald-300";
    case "falta_descargar":
      return "border-amber-800/60 bg-amber-950/40 text-amber-300";
    case "no_soportado":
      return "border-red-900/60 bg-red-950/40 text-red-300";
    default:
      return "border-zinc-800 bg-zinc-900 text-zinc-500";
  }
}

/** Clave de una GPU: `pciId` y, si no hay, el nombre (igual que en Rust). */
export function gpuKey(gpu: GpuInfo): string {
  const pci = (gpu.pciId ?? "").trim();
  return pci || gpu.name || "gpu";
}

/** Backends que la UI muestra por GPU, en orden de preferencia. */
export const GPU_BACKENDS = ["rocm", "vulkan", "metal", "cuda", "cpu"] as const;
