/**
 * Flags de arranque del motor llama.cpp (F8).
 *
 * `llama_start` los pasa al router, y el router los propaga al hijo que carga cada
 * modelo (medido en `b12521`: `--ctx-size 8192 --parallel 1` da `n_ctx` 8192; con
 * `--parallel 2` el slot recibe `ctx / parallel`, así que `-c` es contexto **total**).
 *
 * Misma regla que el muestreo (D-L11): **vacío = lo decide el server**. Los valores se
 * guardan en **texto** para que «vacío» se distinga de `0`, y los valida Rust
 * (`LlFlags::to_args`), que es quien escribe los argumentos. Un valor inválido se
 * rechaza con motivo: el server ignoraría un flag mal formado y la UI enseñaría algo
 * que no está pasando.
 *
 * Los flags **solo se aplican al arrancar** (el server no admite cambiarlos en
 * caliente), así que la UI avisa y el botón REINICIAR los aplica.
 */

const KEY = "pi-harness:llamaOptions";

export interface LlamaFlags {
  ctxSize: string;
  parallel: string;
  gpuLayers: string;
  flashAttn: string;
  sleepIdleSeconds: string;
}

export const EMPTY_FLAGS: LlamaFlags = {
  ctxSize: "",
  parallel: "",
  gpuLayers: "",
  flashAttn: "",
  sleepIdleSeconds: "",
};

/** Los tres valores que admite `-fa` (botones, no `<select>`: el nativo no abre en WebKitGTK). */
export const FLASH_ATTN_VALUES = ["on", "off", "auto"] as const;

/** Campos de texto del panel. `flag` es el nombre real de `llama-server`. */
export const FLAG_FIELDS: Array<{
  key: keyof LlamaFlags;
  label: string;
  flag: string;
  placeholder: string;
  hint: string;
}> = [
  {
    key: "ctxSize",
    label: "contexto",
    flag: "-c",
    placeholder: "auto (el del modelo)",
    hint: "contexto TOTAL, compartido entre los slots",
  },
  {
    key: "parallel",
    label: "slots",
    flag: "-np",
    placeholder: "auto",
    hint: "-1 = auto",
  },
  {
    key: "gpuLayers",
    label: "capas GPU",
    flag: "-ngl",
    placeholder: "auto",
    hint: "all, auto o número",
  },
  {
    key: "sleepIdleSeconds",
    label: "descanso",
    flag: "--sleep-idle-seconds",
    placeholder: "nunca",
    hint: "segundos sin usar antes de dormir; -1 = nunca",
  },
];

export function loadFlags(): LlamaFlags {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return { ...EMPTY_FLAGS };
    const parsed = JSON.parse(raw) as Partial<LlamaFlags>;
    const out = { ...EMPTY_FLAGS };
    for (const field of FLAG_FIELDS) {
      const value = parsed[field.key];
      if (typeof value === "string") out[field.key] = value;
    }
    if (typeof parsed.flashAttn === "string" && (FLASH_ATTN_VALUES as readonly string[]).includes(parsed.flashAttn)) {
      out.flashAttn = parsed.flashAttn;
    }
    return out;
  } catch {
    return { ...EMPTY_FLAGS };
  }
}

export function saveFlags(flags: LlamaFlags): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(flags));
  } catch {
    // sin persistencia: los valores viven solo en esta sesión
  }
}

/** Lo que se manda a `llama_start`. Vacío = cadena vacía, y Rust lo ignora. */
export function flagsRequest(flags: LlamaFlags): LlamaFlags {
  return {
    ctxSize: flags.ctxSize.trim(),
    parallel: flags.parallel.trim(),
    gpuLayers: flags.gpuLayers.trim(),
    flashAttn: flags.flashAttn.trim(),
    sleepIdleSeconds: flags.sleepIdleSeconds.trim(),
  };
}

/** Resumen de lo escrito, con los nombres reales del flag (para la barra y el panel). */
export function flagsSummary(flags: LlamaFlags): string | null {
  const partes: string[] = [];
  const request = flagsRequest(flags);
  if (request.ctxSize) partes.push(`-c ${request.ctxSize}`);
  if (request.parallel) partes.push(`-np ${request.parallel}`);
  if (request.gpuLayers) partes.push(`-ngl ${request.gpuLayers}`);
  if (request.flashAttn) partes.push(`-fa ${request.flashAttn}`);
  if (request.sleepIdleSeconds) partes.push(`idle ${request.sleepIdleSeconds} s`);
  return partes.length ? partes.join(" · ") : null;
}

/**
 * Resumen de lo que **se aplicó** en el arranque en curso: Rust devuelve los valores
 * validados (`llama_start` → `flags`), no lo que la UI tiene escrito ahora. Si el panel
 * cambia y aún no se ha reiniciado, las dos líneas se diferencian y eso es lo que el
 * usuario necesita ver.
 */
export function appliedSummary(applied: Record<string, string | null> | null): string | null {
  if (!applied) return null;
  const partes: string[] = [];
  if (applied.ctxSize) partes.push(`-c ${applied.ctxSize}`);
  if (applied.parallel) partes.push(`-np ${applied.parallel}`);
  if (applied.gpuLayers) partes.push(`-ngl ${applied.gpuLayers}`);
  if (applied.flashAttn) partes.push(`-fa ${applied.flashAttn}`);
  if (applied.sleepIdleSeconds) partes.push(`idle ${applied.sleepIdleSeconds} s`);
  return partes.length ? partes.join(" · ") : null;
}

/** ¿Hay algún flag escrito? (el arreglo `TODO AUTOMÁTICO` se ofrece solo si lo hay). */
export function flagsActive(flags: LlamaFlags): number {
  return flagsSummary(flags)?.split(" · ").length ?? 0;
}

/**
 * Contexto **efectivo** que dice `/props` (`default_generation_settings.n_ctx`), para
 * enseñarlo junto al campo `-c`. Con varios slots es `ctx / slots`, no el valor escrito.
 */
export function effectiveCtx(
  props: { default_generation_settings?: { n_ctx?: number } } | null,
): number | null {
  const value = props?.default_generation_settings?.n_ctx;
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}
