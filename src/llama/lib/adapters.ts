/**
 * Adaptador de llama.cpp → UI compartida.
 *
 * El mapa del plan (§5.3) es deliberadamente pequeño:
 * - `delta.content` → `text`;
 * - `delta.reasoning_content` → `thinking`;
 * - `finish_reason` + `usage`/`timings` → cerrar mensaje y estadísticas;
 * - `data: [DONE]` → turno cerrado;
 * - error HTTP → mensaje de error en el hilo.
 *
 * Aquí no hay estado React: solo funciones puras para que `App.tsx` pueda
 * acumular deltas y volcarlos cada `STREAM_FLUSH_MS` (100 ms), como en Pi.
 */

import type { SessionStatsPayload, UiTextMessage } from "../../types/ui.ts";
import type {
  LlamaChatChunk,
  LlamaEvent,
  LlamaModelEntry,
  LlamaModelStatus,
  LlamaModelProps,
  LlamaUsage,
  LlamaTimings,
} from "./api.ts";
import { statsFromTurn } from "./api.ts";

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

export function deltaFromChunk(chunk: LlamaChatChunk): UiDelta | null {
  const delta = chunk.choices?.[0]?.delta;
  if (!delta) return null;

  if (delta.content) return { field: "text", value: delta.content };
  if (delta.reasoning_content) return { field: "thinking", value: delta.reasoning_content };
  return null;
}

export function finishReasonFromChunk(chunk: LlamaChatChunk): string | null {
  return chunk.choices?.[0]?.finish_reason ?? null;
}

export function assistantMessageFromChunk(chunk: LlamaChatChunk): UiTextMessage | null {
  const delta = chunk.choices?.[0]?.delta;
  if (delta?.role !== "assistant") return null;

  return {
    kind: "text",
    id: newId(),
    role: "assistant",
    text: "",
    thinking: "",
    at: Date.now(),
    streaming: true,
  };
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

export function statsFromTurnForUi(params: {
  model: string;
  usage?: LlamaUsage;
  timings?: LlamaTimings;
  contextWindow?: number;
  userMessages: number;
  assistantMessages: number;
}): SessionStatsPayload {
  return statsFromTurn(params);
}

/**
 * Ventana de contexto **efectiva** del modelo cargado (D-L12).
 *
 * `/props` la da en `default_generation_settings.n_ctx`, que es lo que el server usa de
 * verdad; el catálogo (`/models`) trae el `context_length` del GGUF, que puede ser
 * mayor que el `n_ctx` con el que se cargó. Se prefiere el efectivo.
 */
export function contextWindowFromProps(props: LlamaModelProps | null | undefined): number | null {
  const n = props?.default_generation_settings?.n_ctx;
  return typeof n === "number" && n > 0 ? n : null;
}

export function toolSupportFromProps(props: LlamaModelProps): boolean {
  if (props.support_tools) return true;
  const template = props.chat_template ?? "";
  return template.includes("tool_call") || template.includes("tool_calls");
}

export function modelKeyForUi(model: LlamaModelEntry | LlamaModelStatus | null): string | null {
  if (!model) return null;
  return "id" in model ? model.id : model.model;
}

export function statusLabel(status?: string): string {
  if (!status) return "—";
  if (status === "loaded") return "LISTO";
  if (status === "loading") return "CARGANDO";
  if (status === "sleeping") return "DORMIDO";
  if (status === "error") return "ERROR";
  return status.toUpperCase();
}

export function applyEventToModel(
  model: LlamaModelEntry,
  event: LlamaEvent,
): LlamaModelEntry {
  if (event.model && event.model !== model.id) return model;

  return {
    ...model,
    status: event.status ?? model.status,
    source: event.source ?? model.source,
    architecture: event.architecture ?? model.architecture,
    context_length: event.context_length ?? model.context_length,
    can_remove: event.can_remove ?? model.can_remove,
  };
}