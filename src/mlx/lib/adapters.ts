/**
 * Adaptador de `mlx_lm.server` → UI compartida.
 *
 * Mapa (plan §7.2):
 * - `delta.content` → `text`;
 * - `delta.reasoning` → `thinking` (**no** `reasoning_content`, que es de llama.cpp);
 * - `usage` (chunk final con `choices: []`) → estadísticas de tokens;
 * - `finish_reason` / `[DONE]` → cierre del turno;
 * - error HTTP → mensaje de error en el hilo.
 *
 * `mlx_lm.server` no da `timings`: el tok/s se **mide en cliente** entre el primer y el
 * último delta de contenido. Es una aproximación (incluye el tiempo de prefill del
 * primer token), así que la UI lo etiqueta como medido en cliente.
 *
 * Funciones puras, sin estado React: `App.tsx` acumula deltas y los vuelca cada
 * `STREAM_FLUSH_MS` (100 ms), como en Pi y en llama.
 */

import type { SessionStatsPayload, UiTextMessage } from "../../types/ui.ts";
import type { MlxChatChunk, MlxUsage } from "./api.ts";
import type { MlxCatalogState } from "./engine.ts";

export const STREAM_FLUSH_MS = 100;

export function newId(): string {
  const c = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  return c?.randomUUID?.() ?? Math.random().toString(36).slice(2);
}

export type DeltaField = "text" | "thinking";

export interface UiDelta {
  field: DeltaField;
  value: string;
}

/** Deltas de un chunk. Un chunk puede no traer `choices` (el de `usage`): no es error. */
export function deltasFromChunk(chunk: MlxChatChunk): UiDelta[] {
  const delta = chunk.choices?.[0]?.delta;
  if (!delta) return [];

  const out: UiDelta[] = [];
  if (delta.reasoning) out.push({ field: "thinking", value: delta.reasoning });
  if (delta.content) out.push({ field: "text", value: delta.content });
  return out;
}

export function finishReasonFromChunk(chunk: MlxChatChunk): string | null {
  return chunk.choices?.[0]?.finish_reason ?? null;
}

export function errorUiMessage(message: string): UiTextMessage {
  return {
    kind: "text",
    id: newId(),
    role: "assistant",
    text: `Error: ${message}`,
    at: Date.now(),
  };
}

/**
 * tok/s medido en cliente: tokens de salida entre el primer y el último delta de
 * contenido. `null` si no hay datos suficientes (sin `usage`, o un solo delta).
 */
export function tokensPerSecond(
  usage: MlxUsage | undefined,
  firstDeltaAt: number | null,
  lastDeltaAt: number | null,
): number | null {
  if (!usage || usage.completion_tokens <= 0) return null;
  if (firstDeltaAt == null || lastDeltaAt == null) return null;
  const elapsedMs = lastDeltaAt - firstDeltaAt;
  if (elapsedMs <= 0) return null;
  return (usage.completion_tokens / elapsedMs) * 1000;
}

export function statsFromTurn(params: {
  model: string;
  usage?: MlxUsage;
  tokPerSecond: number | null;
  userMessages: number;
  assistantMessages: number;
}): SessionStatsPayload {
  const usage = params.usage;
  const tokens = usage
    ? {
        input: usage.prompt_tokens ?? 0,
        output: usage.completion_tokens ?? 0,
        cacheRead: usage.prompt_tokens_details?.cached_tokens ?? 0,
        cacheWrite: 0,
        total: usage.total_tokens ?? (usage.prompt_tokens ?? 0) + (usage.completion_tokens ?? 0),
      }
    : { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 };

  return {
    sessionId: params.model,
    userMessages: params.userMessages,
    assistantMessages: params.assistantMessages,
    toolCalls: 0,
    toolResults: 0,
    totalMessages: params.userMessages + params.assistantMessages,
    tokens,
    cost: 0,
    // Sin `/props` no se conoce la ventana de contexto efectiva: no se inventa.
    contextUsage: null,
    tokPerSecond: params.tokPerSecond,
  };
}

/** Etiqueta corta del estado de una entrada del catálogo (§4.2). */
export function stateLabel(state: MlxCatalogState | string | undefined): string {
  switch (state) {
    case "no_aplicable":
      return "NO APLICABLE";
    case "falta_runtime":
      return "FALTA RUNTIME";
    case "falta_descargar":
      return "SIN DESCARGAR";
    case "en_cache":
      return "EN CACHÉ";
    case "listo":
      return "LISTO";
    case "error":
      return "ERROR";
    default:
      return "—";
  }
}

/** ¿Se puede arrancar el server con este modelo? (el runtime ya tiene que estar listo). */
export function modelUsable(state: MlxCatalogState | string | undefined): boolean {
  return state === "en_cache" || state === "listo";
}
