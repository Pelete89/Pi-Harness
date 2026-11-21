/**
 * Contexto que se envía al modelo en MLX: compactación y presupuesto.
 *
 * El hilo se guarda entero. Lo que cambia es lo que **se manda** al modelo:
 * - la **compactación** (como opencode): un resumen de los mensajes cubiertos más los
 *   posteriores;
 * - el **presupuesto**: un límite en tokens del historial enviado. `mlx_lm.server` 0.32.2 no
 *   tiene opción para limitar su caché de contexto (`--max-kv-size` no existe), así que el
 *   límite lo aplica la app recortando los turnos más antiguos antes de cada envío.
 *
 * Funciones puras, sin React ni E/S, para poder probarlas sin servidor.
 */

import type { UiMessage } from "../../types/ui.ts";
import type { ChatMessage } from "./api.ts";

/** Compactación activa del hilo abierto. */
export interface MlxCompaction {
  summary: string;
  /** Ids de los mensajes del hilo que el resumen sustituye. */
  coveredIds: string[];
}

export interface Turn {
  id: string;
  role: "user" | "assistant";
  text: string;
}

/** Turnos de texto que cuentan para el modelo (sin herramientas ni mensajes vacíos). */
export function threadTurns(messages: UiMessage[]): Turn[] {
  const out: Turn[] = [];
  for (const message of messages) {
    if (message.kind !== "text") continue;
    if (message.role !== "user" && message.role !== "assistant") continue;
    if (!message.text.trim()) continue;
    out.push({ id: message.id, role: message.role, text: message.text });
  }
  return out;
}

/** Turnos que todavía no cubre ningún resumen. */
export function uncoveredTurns(messages: UiMessage[], compaction: MlxCompaction | null): Turn[] {
  const covered = new Set(compaction?.coveredIds ?? []);
  return threadTurns(messages).filter((turn) => !covered.has(turn.id));
}

/**
 * Mensajes para el modelo: el sistema (con el resumen si hay compactación) y los turnos no
 * cubiertos, en orden.
 */
export function modelHistory(
  system: string,
  messages: UiMessage[],
  compaction: MlxCompaction | null,
): ChatMessage[] {
  const head = compaction
    ? `${system}\n\nResumen de la conversación anterior (contexto compactado):\n${compaction.summary}`
    : system;
  return [
    { role: "system", content: head },
    ...uncoveredTurns(messages, compaction).map((turn) => ({ role: turn.role, content: turn.text })),
  ];
}

export const COMPACT_SYSTEM =
  "Eres un asistente que resume conversaciones para poder continuarlas después. Responde solo con el resumen, en el idioma de la conversación.";

export const COMPACT_INSTRUCTION =
  "Resume la conversación anterior conservando los objetivos del usuario, los datos concretos (nombres, cifras, rutas, fragmentos de código), las decisiones tomadas y lo que queda pendiente. Máximo 400 palabras.";

/**
 * Petición que pide el resumen. La conversación va como **texto** dentro de un único mensaje
 * de usuario: así el modelo resume en vez de seguir el hilo como si fuera el asistente.
 */
export function compactionRequest(
  messages: UiMessage[],
  compaction: MlxCompaction | null,
): ChatMessage[] {
  const lines: string[] = [];
  if (compaction) lines.push(`Resumen previo:\n${compaction.summary}`);
  for (const turn of uncoveredTurns(messages, compaction)) {
    lines.push(`${turn.role === "user" ? "Usuario" : "Asistente"}: ${turn.text}`);
  }
  return [
    { role: "system", content: COMPACT_SYSTEM },
    { role: "user", content: `${lines.join("\n\n")}\n\n---\n${COMPACT_INSTRUCTION}` },
  ];
}

// ---------------------------------------------------------------------------
// Presupuesto de contexto
// ---------------------------------------------------------------------------

/** Escalones del presupuesto en tokens; `null` = sin límite (se envía todo el hilo). */
export const CONTEXT_BUDGETS: Array<number | null> = [4096, 8192, 16384, 32768, 65536, null];

export function budgetLabel(budget: number | null): string {
  if (budget == null) return "sin límite";
  return `${budget / 1024}k`;
}

/** Siguiente o anterior escalón del presupuesto (`+1` / `-1`), sin salirse de la lista. */
export function stepBudget(current: number | null, direction: 1 | -1): number | null {
  const index = CONTEXT_BUDGETS.indexOf(current);
  const from = index === -1 ? CONTEXT_BUDGETS.length - 1 : index;
  const next = Math.min(CONTEXT_BUDGETS.length - 1, Math.max(0, from + direction));
  return CONTEXT_BUDGETS[next];
}

/**
 * Estimación de tokens de un texto. Sin tokenizador en el navegador se usa **un token cada
 * tres caracteres** (conservador para español y código); el dato exacto llega del server en
 * `usage.prompt_tokens`.
 */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 3) + 4;
}

export interface FittedContext {
  messages: ChatMessage[];
  /** Mensajes del historial que se quedaron fuera del presupuesto. */
  dropped: number;
  /** Tokens estimados de lo que se envía. */
  estimated: number;
}

/**
 * Recorta el historial para que quepa en `budget` tokens estimados. Siempre conserva el
 * primer mensaje (sistema, con el resumen si lo hay) y el último (el prompt actual). Quita
 * los turnos más antiguos y un corte empieza siempre por un turno del usuario.
 */
export function fitToBudget(messages: ChatMessage[], budget: number | null): FittedContext {
  const total = (list: ChatMessage[]) =>
    list.reduce((sum, message) => sum + estimateTokens(message.content), 0);

  if (budget == null || messages.length <= 2) {
    return { messages, dropped: 0, estimated: total(messages) };
  }

  const head = messages[0];
  const tail = messages[messages.length - 1];
  const kept = messages.slice(1, -1);
  let dropped = 0;

  while (kept.length > 0 && total([head, ...kept, tail]) > budget) {
    kept.shift();
    dropped += 1;
    while (kept.length > 0 && kept[0].role === "assistant") {
      kept.shift();
      dropped += 1;
    }
  }

  const out = [head, ...kept, tail];
  return { messages: out, dropped, estimated: total(out) };
}

const BUDGET_KEY = "pi-harness:mlxContextBudget";

/** Presupuesto guardado (por defecto, sin límite). */
export function loadContextBudget(): number | null {
  try {
    const raw = localStorage.getItem(BUDGET_KEY);
    if (raw === null || raw === "none") return null;
    const value = Number(raw);
    return CONTEXT_BUDGETS.includes(value) ? value : null;
  } catch {
    return null;
  }
}

export function saveContextBudget(budget: number | null): void {
  try {
    localStorage.setItem(BUDGET_KEY, budget == null ? "none" : String(budget));
  } catch {
    // sin persistencia: el presupuesto dura lo que la sesión de la ventana
  }
}
