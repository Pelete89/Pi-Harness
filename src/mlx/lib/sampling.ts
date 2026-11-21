/**
 * Muestreo del motor MLX: **vacío = automático** (misma regla que llama, D-L11).
 *
 * Solo `temperature` y `top_p`: son los que `mlx_lm.server` documenta (`--temp` y la
 * petición OpenAI). `top_k` y `min_p` no se exponen hasta comprobar en el server que
 * los aplica (en esta máquina no hay venv instalado para leer su código).
 *
 * `mlx_lm.server` no tiene `/props`: no hay forma de leer el muestreo **efectivo**, así
 * que la UI dice «automático» y no inventa un valor.
 *
 * Se guarda en `localStorage` con los valores en **texto** (así «vacío» se distingue de
 * `0`), y solo se convierten a número al enviar.
 */

const KEY = "pi-harness:mlxSampling";

export interface MlxSampling {
  temperature: string;
  top_p: string;
}

export const EMPTY_SAMPLING: MlxSampling = {
  temperature: "",
  top_p: "",
};

export const SAMPLING_FIELDS: Array<{
  key: keyof MlxSampling;
  label: string;
  step: string;
  min: string;
  max: string;
}> = [
  { key: "temperature", label: "temperature", step: "0.05", min: "0", max: "2" },
  { key: "top_p", label: "top_p", step: "0.05", min: "0", max: "1" },
];

export function loadSampling(): MlxSampling {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return { ...EMPTY_SAMPLING };
    const parsed = JSON.parse(raw) as Partial<MlxSampling>;
    return {
      temperature: typeof parsed.temperature === "string" ? parsed.temperature : "",
      top_p: typeof parsed.top_p === "string" ? parsed.top_p : "",
    };
  } catch {
    return { ...EMPTY_SAMPLING };
  }
}

export function saveSampling(sampling: MlxSampling): void {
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
 * Fragmento del `ChatRequest` con lo que el usuario haya escrito. Un campo vacío o
 * inválido no se envía. Un `0` escrito a mano sí se envía: es una elección explícita.
 */
export function samplingRequest(sampling: MlxSampling): { temperature?: number; top_p?: number } {
  const out: { temperature?: number; top_p?: number } = {};
  const temperature = toNumber(sampling.temperature, 0, 2);
  const topP = toNumber(sampling.top_p, 0, 1);
  if (temperature != null) out.temperature = temperature;
  if (topP != null) out.top_p = topP;
  return out;
}

/** Número de campos forzados (para la barra de estado). */
export function samplingActive(sampling: MlxSampling): number {
  return Object.keys(samplingRequest(sampling)).length;
}
