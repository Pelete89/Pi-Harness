/**
 * Muestreo del motor llama.cpp (D-L11): **vacío = automático**.
 *
 * Lección del proyecto AlmenIA: la app **no** fuerza valores. Si el campo está vacío no
 * se manda, y decide el GGUF o los defaults del servidor. La UI enseña, cuando el modelo
 * está cargado, el **efectivo** que el server usaría (`/props` →
 * `default_generation_settings.params`), sin presentarlo como configuración.
 *
 * Se guarda en `localStorage` con los valores en **texto** (así «vacío» se distingue de
 * `0`), y solo se convierten a número al enviar.
 */

const KEY = "pi-harness:llamaSampling";

/** Campos numéricos que se pueden forzar (el resto es automático). */
export interface LlamaSampling {
  temperature: string;
  top_p: string;
  top_k: string;
  min_p: string;
}

export const EMPTY_SAMPLING: LlamaSampling = {
  temperature: "",
  top_p: "",
  top_k: "",
  min_p: "",
};

/** Rango razonable de cada campo (para el `<input>` y para no enviar basura). */
export const SAMPLING_FIELDS: Array<{
  key: keyof LlamaSampling;
  label: string;
  /** Valor efectivo que se enseña cuando el campo está vacío. */
  effective: string;
  step: string;
  min: string;
  max: string;
}> = [
  { key: "temperature", label: "temperature", effective: "temperature", step: "0.05", min: "0", max: "5" },
  { key: "top_p", label: "top_p", effective: "top_p", step: "0.05", min: "0", max: "1" },
  { key: "top_k", label: "top_k", effective: "top_k", step: "1", min: "0", max: "1000" },
  { key: "min_p", label: "min_p", effective: "min_p", step: "0.01", min: "0", max: "1" },
];

export function loadSampling(): LlamaSampling {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return { ...EMPTY_SAMPLING };
    const parsed = JSON.parse(raw) as Partial<LlamaSampling>;
    return {
      temperature: typeof parsed.temperature === "string" ? parsed.temperature : "",
      top_p: typeof parsed.top_p === "string" ? parsed.top_p : "",
      top_k: typeof parsed.top_k === "string" ? parsed.top_k : "",
      min_p: typeof parsed.min_p === "string" ? parsed.min_p : "",
    };
  } catch {
    return { ...EMPTY_SAMPLING };
  }
}

export function saveSampling(sampling: LlamaSampling): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(sampling));
  } catch {
    // sin persistencia: los valores viven solo en esta sesión
  }
}

function toNumber(raw: string, min: number, max: number): number | undefined {
  const value = Number(raw.trim());
  if (!raw.trim() || !Number.isFinite(value)) return undefined;
  return Math.min(max, Math.max(min, value));
}

/**
 * Fragmento del `ChatRequest` con lo que el usuario haya escrito.
 *
 * Un campo vacío o inválido **no se envía** (automático). Un `0` escrito a mano sí se
 * envía: es una elección explícita, no un hueco.
 */
export function samplingRequest(sampling: LlamaSampling): {
  temperature?: number;
  top_p?: number;
  top_k?: number;
  min_p?: number;
} {
  const out: { temperature?: number; top_p?: number; top_k?: number; min_p?: number } = {};
  const temperature = toNumber(sampling.temperature, 0, 5);
  const topP = toNumber(sampling.top_p, 0, 1);
  const topK = toNumber(sampling.top_k, 0, 1000);
  const minP = toNumber(sampling.min_p, 0, 1);

  if (temperature != null) out.temperature = temperature;
  if (topP != null) out.top_p = topP;
  if (topK != null) out.top_k = Math.round(topK);
  if (minP != null) out.min_p = minP;
  return out;
}

/** ¿Hay algún campo forzado? (para el resumen de la barra). */
export function samplingActive(sampling: LlamaSampling): number {
  return Object.values(samplingRequest(sampling)).length;
}

/**
 * Valor efectivo de `/props` para un campo (o `null` si el server no lo dijo).
 *
 * En modo router `default_generation_settings` viene vacío hasta que el modelo está
 * cargado; en ese caso la UI enseña «auto» a secas.
 */
export function effectiveSampling(
  params: Record<string, number | null> | null | undefined,
  key: keyof LlamaSampling,
): string | null {
  const value = params?.[key];
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  if (key === "top_k") return String(Math.round(value));
  return String(Math.round(value * 100) / 100);
}
