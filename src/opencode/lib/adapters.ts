/**
 * Adaptador de mensajes y eventos de opencode → `UiMessage` (fase O2).
 *
 * Dos caminos:
 * - **Carga/resync**: `toUiMessages()` convierte la lista que devuelve
 *   `GET /api/session/:id/message`. Es la fuente de verdad tras reconectar.
 * - **En vivo**: `applyEvent()` aplica los eventos **durables** (fronteras:
 *   `session.text.ended`, `tool.called/success/failed`, `step.started`…) y
 *   `pushStreamEvent()` acumula los **deltas** (efímeros) en un buffer que el
 *   shell vuelca al estado cada 100 ms (`flushBuffer`).
 *
 * Regla de correlación: el mensaje en curso se localiza por `assistantMessageID`
 * (nunca por posición del array) y la herramienta por su `id`.
 *
 * Los eventos llegan **envueltos**: `{ id, type, data: { …campos } }`. El
 * payload está en `data`, no en la raíz.
 */

import type { UiAttachment, UiCommandMessage, UiMessage, UiTextMessage, UiToolMessage } from "../../types";
import { dataUrlBytes, nameFromPath } from "../../lib/attachmentsRefs.ts";
import type { OcEvent } from "./events";
import type { OcMessage } from "./sessions";

/** Recorte de resultados, igual que el sidecar de Pi. */
export const RESULT_LIMIT = 6000;

// ---------------------------------------------------------------------------
// Formas del servidor (solo lo que usamos)
// ---------------------------------------------------------------------------

interface OcToolState {
  status?: string;
  input?: unknown;
  content?: { type?: string; text?: string }[];
  metadata?: Record<string, unknown>;
  error?: { message?: string; type?: string };
}

interface OcPart {
  type?: string;
  text?: string;
  id?: string;
  name?: string;
  state?: OcToolState;
  time?: { created?: number; ran?: number; completed?: number };
}

/** Base propia: `OcMessage` tiene índice `[key: string]: unknown` y `Omit` sobre
 *  un tipo con índice colapsa los miembros declarados (se perdería `content`). */
interface OcBase {
  id: string;
  type: string;
  time?: { created?: number; completed?: number };
}

interface OcAssistantMessage extends OcBase {
  content?: OcPart[];
  agent?: string;
  model?: { providerID?: string; id?: string; variant?: string };
  cost?: number;
  tokens?: Record<string, unknown>;
  finish?: string;
  error?: { message?: string };
  time?: { created?: number; completed?: number };
}

interface OcUserMessage extends OcBase {
  text?: string;
  /** Adjuntos del prompt (D-A1): `data:` para imágenes, `file://` o ruta para lo demás. */
  files?: unknown[];
}

interface OcShellMessage extends OcBase {
  command?: string;
  status?: string;
  exit?: number;
  /**
   * OJO: en `GET /api/session/:id/message` las salidas del shell llegan como
   * objeto `{output, cursor, size, truncated}`; en vivo (`session.shell.ended`)
   * el objeto va en `data.output`. Si se pinta el objeto tal cual, React lanza
   * «Objects are not valid as a React child» y la app queda en negro.
   */
  output?: string | { output?: string; truncated?: boolean; cursor?: number; size?: number };
}

// ---------------------------------------------------------------------------
// Payload de un evento
// ---------------------------------------------------------------------------

/** Campos de `data` que usamos. Todos opcionales: cada evento trae los suyos. */
export interface OcEventPayload {
  sessionID?: string;
  assistantMessageID?: string;
  ordinal?: number;
  delta?: string;
  text?: string;
  id?: string;
  name?: string;
  input?: unknown;
  content?: { type?: string; text?: string }[];
  metadata?: Record<string, unknown>;
  error?: { message?: string; type?: string } | string;
  finish?: string;
  cost?: number;
  tokens?: Record<string, unknown>;
  started?: number;
  start?: number;
  /** `session.shell.*`: `Shell.Info` (id, command, status, time, exit…). */
  shell?: {
    id?: string;
    command?: string;
    status?: string;
    exit?: number;
    pid?: number;
    time?: { started?: number; completed?: number };
  };
  /** `session.shell.ended`: salida combinada (paginada por el servidor). */
  output?: { output?: string; cursor?: number; size?: number; truncated?: boolean };
  agent?: string;
  model?: { providerID?: string; id?: string; variant?: string };
}

/** `{ type, data }` de un evento del stream (el payload va dentro de `data`). */
export function eventPayload(event: OcEvent): { type: string; data: OcEventPayload } {
  const raw = (event as { data?: unknown }).data;
  const data = raw && typeof raw === "object" ? (raw as OcEventPayload) : ({} as OcEventPayload);
  return { type: event.type, data };
}

/** Eventos cuyo contenido son fragmentos que se acumulan (no van al estado). */
export function isStreamEvent(type: string): boolean {
  return (
    type === "session.text.delta" ||
    type === "session.reasoning.delta" ||
    type === "session.tool.input.delta"
  );
}

// ---------------------------------------------------------------------------
// Conversión de mensajes
// ---------------------------------------------------------------------------

/** URI con percent-encoding → ruta. Si el servidor manda un `%` suelto, se deja tal cual. */
function safeDecodeURIComponent(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function textMessage(
  id: string,
  role: "user" | "assistant",
  text: string,
  at?: number,
  thinking?: string,
  attachments?: UiAttachment[],
): UiTextMessage {
  return {
    kind: "text",
    id,
    role,
    text,
    ...(thinking ? { thinking } : {}),
    ...(at ? { at } : {}),
    ...(attachments && attachments.length ? { attachments } : {}),
  };
}

/**
 * `files` del mensaje de usuario → chips (D-A1). El servidor puede devolver cada
 * adjunto como string (`data:…`, `file://…` o ruta) u objeto con `uri`/`url`/`path`;
 * se aceptan las dos formas porque el shape no está garantizado en la API.
 * Una imagen sin base64 (solo la ruta) queda como referencia: no se inventa la miniatura.
 */
export function attachmentsFromOc(files: unknown[]): UiAttachment[] {
  const out: UiAttachment[] = [];
  for (const raw of files) {
    if (!raw) continue;
    const item = typeof raw === "string" ? { uri: raw } : (raw as Record<string, unknown>);
    const uri = String(item.uri ?? item.url ?? item.path ?? "");
    if (!uri) continue;
    if (uri.startsWith("data:")) {
      const comma = uri.indexOf(",");
      // Cabecera del data: URL: `image/png` (puede llevar `;base64` detrás).
      const mime = (uri.slice(5, comma).split(";")[0] || "image/png");
      const name = String(item.name ?? "") || "imagen";
      out.push({ kind: "image", name, mime, dataUrl: uri, size: dataUrlBytes(uri) });
      continue;
    }
    const path = uri.startsWith("file://") ? safeDecodeURIComponent(uri.slice(7)) : uri;
    const size = typeof item.size === "number" ? item.size : 0;
    out.push({ kind: "file", name: String(item.name ?? "") || nameFromPath(path), path, size });
  }
  return out;
}

function partsOf(message: OcAssistantMessage): OcPart[] {
  return Array.isArray(message.content) ? message.content : [];
}

/** Texto plano de `state.content` (se ignoran las partes que no son texto). */
function contentText(content: unknown): string {
  if (!Array.isArray(content)) return "";
  return content
    .map((part) => (typeof part === "object" && part && (part as { text?: string }).text) || "")
    .filter(Boolean)
    .join("\n");
}

/** Resumen corto del `metadata` de progreso de una herramienta. */
function progressText(metadata: Record<string, unknown> | undefined): string | undefined {
  if (!metadata) return undefined;
  const title = metadata.title ?? metadata.message ?? metadata.summary;
  if (typeof title === "string" && title.trim()) return title;
  const calls = metadata.toolCalls;
  if (Array.isArray(calls) && calls.length > 0) {
    return calls
      .map((call) => {
        if (typeof call !== "object" || !call) return "";
        const record = call as { tool?: string; status?: string };
        return [record.tool, record.status].filter(Boolean).join(" ");
      })
      .filter(Boolean)
      .join(", ");
  }
  try {
    return JSON.stringify(metadata).slice(0, 200);
  } catch {
    return undefined;
  }
}

function errorText(error: OcEventPayload["error"]): string {
  if (!error) return "error desconocido";
  if (typeof error === "string") return error;
  return error.message ?? error.type ?? "error desconocido";
}

function truncate(text: string, limit = RESULT_LIMIT): { body: string; cut: boolean } {
  if (text.length <= limit) return { body: text, cut: false };
  return { body: text.slice(0, limit), cut: true };
}

function statusOf(state: OcToolState | undefined): UiToolMessage["status"] {
  switch (state?.status) {
    case "streaming":
      return "streaming";
    case "running":
      return "running";
    case "error":
      return "error";
    case "completed":
      return "done";
    default:
      return "running";
  }
}

/** Un `part.type === "tool"` → tarjeta `UiToolMessage`. */
function toolMessage(assistantID: string, part: OcPart): UiToolMessage {
  const state = part.state ?? {};
  const result = truncate(contentText(state.content));
  const created = part.time?.created;
  const completed = part.time?.completed;
  const id = part.id ?? `${assistantID}:tool`;
  return {
    kind: "tool",
    id: `${assistantID}:${id}`,
    toolId: id,
    name: part.name ?? "herramienta",
    args: state.input ?? "",
    status: statusOf(state),
    ...(result.body ? { result: result.body } : {}),
    ...(result.cut ? { resultTruncated: true } : {}),
    ...(progressText(state.metadata) ? { progress: progressText(state.metadata) } : {}),
    ...(created && completed ? { durationMs: completed - created } : {}),
    ...(created ? { at: created } : {}),
  };
}

/** `Shell.Status` → estado de la tarjeta. */
function shellStatus(status: string | undefined, exit: number | undefined): UiCommandMessage["status"] {
  switch (status) {
    case "running":
      return "running";
    case "timeout":
    case "killed":
      return "error";
    case "exited":
      return exit === undefined || exit === 0 ? "done" : "error";
    default:
      return "done";
  }
}

/** Texto de la salida, sea `string` (en vivo) u objeto (transcript). */
function shellOutputText(output: OcShellMessage["output"]): string {
  if (typeof output === "string") return output;
  return typeof output?.output === "string" ? output.output : "";
}

function commandMessage(message: OcShellMessage): UiCommandMessage {
  const text = shellOutputText(message.output);
  const truncated = typeof message.output === "object" && Boolean(message.output?.truncated);
  return {
    kind: "command",
    id: message.id,
    command: message.command ?? "",
    status: shellStatus(message.status, message.exit),
    ...(text ? { output: text } : {}),
    ...(truncated ? { truncated: true } : {}),
    ...(typeof message.exit === "number" ? { exitCode: message.exit } : {}),
    ...(message.time?.created ? { at: message.time.created } : {}),
  };
}

/**
 * Lista del servidor → hilo de la UI.
 *
 * Un mensaje del asistente puede traer razonamiento, texto y varias
 * herramientas: el razonamiento y el texto van juntos en un `UiTextMessage`
 * (el razonamiento se pinta plegado) y cada herramienta detrás, en el orden en
 * que el modelo las pidió. `idle` no se pinta.
 */
export function toUiMessages(list: OcMessage[]): UiMessage[] {
  const out: UiMessage[] = [];

  for (const raw of list) {
    switch (raw.type) {
      case "user": {
        const message = raw as OcUserMessage;
        const attachments = attachmentsFromOc(message.files ?? []);
        const text = typeof message.text === "string" ? message.text : "";
        // D-A8: un mensaje puede ser solo adjunto, así que se pinta aunque no haya texto.
        if (text.length > 0 || attachments.length > 0) {
          out.push(textMessage(message.id, "user", text, message.time?.created, undefined, attachments));
        }
        break;
      }
      case "assistant": {
        const message = raw as OcAssistantMessage;
        const parts = partsOf(message);
        const thinking = parts
          .filter((part) => part.type === "reasoning")
          .map((part) => part.text ?? "")
          .filter(Boolean)
          .join("\n\n");
        const text = parts
          .filter((part) => part.type === "text")
          .map((part) => part.text ?? "")
          .filter(Boolean)
          .join("\n\n");

        if (text || thinking) {
          out.push(textMessage(message.id, "assistant", text, message.time?.created, thinking));
        }
        for (const part of parts) {
          if (part.type === "tool") out.push(toolMessage(message.id, part));
        }
        if (message.error?.message) {
          out.push(textMessage(`${message.id}:error`, "assistant", `⚠️ ${message.error.message}`, message.time?.created));
        }
        break;
      }
      case "shell": {
        out.push(commandMessage(raw as OcShellMessage));
        break;
      }
      case "synthetic": {
        // Los `synthetic` son instrucciones para el modelo, no para el usuario:
        // el shell, por ejemplo, deja aquí el envoltorio `<shell …>salida</shell>`
        // que ya se ve en su tarjeta. Pintarlos duplicaba ese texto.
        break;
      }
      default:
        // `idle`, `compaction`, `modelSelected`… no se pintan en el hilo.
        break;
    }
  }

  return out;
}

// ---------------------------------------------------------------------------
// Buffer de deltas (efímeros)
// ---------------------------------------------------------------------------

export interface StreamBuffer {
  /** assistantMessageID → ordinal → texto acumulado. */
  text: Map<string, Map<number, string>>;
  thinking: Map<string, Map<number, string>>;
  /** toolId → entrada parcial (JSON a medias). */
  input: Map<string, string>;
}

export function newBuffer(): StreamBuffer {
  return { text: new Map(), thinking: new Map(), input: new Map() };
}

export function bufferEmpty(buffer: StreamBuffer): boolean {
  return buffer.text.size === 0 && buffer.thinking.size === 0 && buffer.input.size === 0;
}

function append(map: Map<string, Map<number, string>>, id: string, ordinal: number, delta: string) {
  const byOrdinal = map.get(id) ?? new Map<number, string>();
  byOrdinal.set(ordinal, (byOrdinal.get(ordinal) ?? "") + delta);
  map.set(id, byOrdinal);
}

function joined(byOrdinal: Map<number, string> | undefined): string {
  if (!byOrdinal) return "";
  return [...byOrdinal.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([, value]) => value)
    .join("");
}

/**
 * Acumula un delta en el buffer. Devuelve `true` si el evento era un delta
 * (y por tanto no debe pasar por `applyEvent`).
 */
export function pushStreamEvent(buffer: StreamBuffer, event: OcEvent): boolean {
  if (!isStreamEvent(event.type)) return false;
  const { type, data } = eventPayload(event);
  const delta = typeof data.delta === "string" ? data.delta : "";

  if (type === "session.tool.input.delta") {
    if (data.id) buffer.input.set(data.id, (buffer.input.get(data.id) ?? "") + delta);
    return true;
  }

  const messageID = data.assistantMessageID;
  if (!messageID) return true;
  const ordinal = typeof data.ordinal === "number" ? data.ordinal : 0;
  if (type === "session.text.delta") append(buffer.text, messageID, ordinal, delta);
  else append(buffer.thinking, messageID, ordinal, delta);
  return true;
}

function replace(messages: UiMessage[], index: number, next: UiMessage): UiMessage[] {
  const copy = messages.slice();
  copy[index] = next;
  return copy;
}

/**
 * Vuelca el buffer al hilo y lo vacía. Devuelve el mismo array si no había nada
 * que aplicar (para no re-renderizar).
 */
export function flushBuffer(messages: UiMessage[], buffer: StreamBuffer): UiMessage[] {
  if (bufferEmpty(buffer)) return messages;

  const index = new Map(messages.map((message, position) => [message.id, position]));
  let next = messages;

  for (const [messageID, byOrdinal] of buffer.text) {
    const value = joined(byOrdinal);
    if (!value) continue;
    const position = index.get(messageID);
    if (position === undefined) continue;
    const current = next[position];
    if (current.kind !== "text") continue;
    const text = current.streaming ? current.text + value : current.text || value;
    next = replace(next, position, { ...current, text });
  }

  for (const [messageID, byOrdinal] of buffer.thinking) {
    const value = joined(byOrdinal);
    if (!value) continue;
    const position = index.get(messageID);
    if (position === undefined) continue;
    const current = next[position];
    if (current.kind !== "text") continue;
    const thinking = current.thinking ? current.thinking + value : value;
    next = replace(next, position, { ...current, thinking });
  }

  for (const [toolId, value] of buffer.input) {
    const position = next.findIndex((message) => message.kind === "tool" && message.toolId === toolId);
    if (position === -1) continue;
    const current = next[position];
    if (current.kind !== "tool") continue;
    next = replace(next, position, { ...current, args: value, status: "streaming" });
  }

  buffer.text.clear();
  buffer.thinking.clear();
  buffer.input.clear();
  return next;
}

// ---------------------------------------------------------------------------
// Eventos durables
// ---------------------------------------------------------------------------

export interface ApplyResult {
  messages: UiMessage[];
  changed: boolean;
}

function assistantAt(messages: UiMessage[], messageID: string): number {
  return messages.findIndex((message) => message.id === messageID && message.kind === "text");
}

function toolAt(messages: UiMessage[], toolId: string): number {
  return messages.findIndex((message) => message.kind === "tool" && message.toolId === toolId);
}

function ensureAssistant(messages: UiMessage[], messageID: string, at?: number): UiMessage[] {
  if (assistantAt(messages, messageID) !== -1) return messages;
  return [...messages, textMessage(messageID, "assistant", "", at)].map((message) =>
    message.id === messageID && message.kind === "text" ? { ...message, streaming: true } : message,
  );
}

/**
 * Aplica un evento **no-delta** al hilo. Devuelve el mismo array si el evento no
 * afecta a los mensajes (la app decide si re-renderizar).
 */
export function applyEvent(messages: UiMessage[], event: OcEvent): ApplyResult {
  const { type, data } = eventPayload(event);
  const messageID = data.assistantMessageID;

  switch (type) {
    case "session.shell.started": {
      const shell = data.shell;
      if (!shell?.id) return { messages, changed: false };
      if (messages.some((message) => message.id === shell.id)) return { messages, changed: false };
      return {
        messages: [
          ...messages,
          {
            kind: "command",
            id: shell.id,
            command: shell.command ?? "",
            status: "running",
            ...(shell.time?.started ? { at: shell.time.started } : {}),
          },
        ],
        changed: true,
      };
    }

    case "session.shell.ended": {
      const shell = data.shell;
      if (!shell?.id) return { messages, changed: false };
      const position = messages.findIndex((message) => message.kind === "command" && message.id === shell.id);
      if (position === -1) {
        // No vimos el `started` (p. ej. resync a medias): se añade terminado.
        return {
          messages: [
            ...messages,
            {
              kind: "command",
              id: shell.id,
              command: shell.command ?? "",
              status: shellStatus(shell.status, shell.exit),
              ...(data.output?.output ? { output: data.output.output } : {}),
              ...(typeof shell.exit === "number" ? { exitCode: shell.exit } : {}),
              ...(shell.time?.started ? { at: shell.time.started } : {}),
            },
          ],
          changed: true,
        };
      }
      const current = messages[position];
      if (current.kind !== "command") return { messages, changed: false };
      return {
        messages: replace(messages, position, {
          ...current,
          status: shellStatus(shell.status, shell.exit),
          output: data.output?.output ?? current.output,
          ...(typeof shell.exit === "number" ? { exitCode: shell.exit } : {}),
          ...(data.output?.truncated ? { truncated: true } : {}),
        }),
        changed: true,
      };
    }

    case "session.step.started": {
      if (!messageID) return { messages, changed: false };
      const next = ensureAssistant(messages, messageID, data.started);
      return { messages: next, changed: next !== messages };
    }

    case "session.text.started":
    case "session.reasoning.started": {
      if (!messageID) return { messages, changed: false };
      const next = ensureAssistant(messages, messageID);
      return { messages: next, changed: next !== messages };
    }

    case "session.text.ended": {
      if (!messageID) return { messages, changed: false };
      const next = ensureAssistant(messages, messageID);
      const position = assistantAt(next, messageID);
      if (position === -1) return { messages, changed: false };
      const current = next[position];
      if (current.kind !== "text") return { messages, changed: false };
      const text = typeof data.text === "string" ? data.text : current.text;
      const updated = replace(next, position, { ...current, text, streaming: true });
      return { messages: updated, changed: true };
    }

    case "session.reasoning.ended": {
      if (!messageID) return { messages, changed: false };
      const next = ensureAssistant(messages, messageID);
      const position = assistantAt(next, messageID);
      if (position === -1) return { messages, changed: false };
      const current = next[position];
      if (current.kind !== "text") return { messages, changed: false };
      const thinking = typeof data.text === "string" ? data.text : current.thinking;
      return { messages: replace(next, position, { ...current, thinking }), changed: true };
    }

    case "session.step.ended": {
      if (!messageID) return { messages, changed: false };
      const position = assistantAt(messages, messageID);
      if (position === -1) return { messages, changed: false };
      const current = messages[position];
      if (current.kind !== "text") return { messages, changed: false };
      return { messages: replace(messages, position, { ...current, streaming: false }), changed: true };
    }

    case "session.tool.input.started": {
      if (!data.id) return { messages, changed: false };
      const toolId = data.id;
      if (toolAt(messages, toolId) !== -1) return { messages, changed: false };
      const tool: UiToolMessage = {
        kind: "tool",
        id: `${messageID ?? "tool"}:${toolId}`,
        toolId,
        name: data.name ?? "herramienta",
        args: "",
        status: "streaming",
        ...(typeof data.ordinal === "number" ? {} : {}),
      };
      return { messages: [...messages, tool], changed: true };
    }

    case "session.tool.input.ended": {
      const position = data.id ? toolAt(messages, data.id) : -1;
      if (position === -1) return { messages, changed: false };
      const current = messages[position];
      if (current.kind !== "tool") return { messages, changed: false };
      return {
        messages: replace(messages, position, {
          ...current,
          args: typeof data.text === "string" ? parseInput(data.text) : current.args,
          status: "running",
        }),
        changed: true,
      };
    }

    case "session.tool.called": {
      const position = data.id ? toolAt(messages, data.id) : -1;
      if (position === -1) return { messages, changed: false };
      const current = messages[position];
      if (current.kind !== "tool") return { messages, changed: false };
      return {
        messages: replace(messages, position, {
          ...current,
          args: data.input ?? current.args,
          status: "running",
        }),
        changed: true,
      };
    }

    case "session.tool.progress": {
      const position = data.id ? toolAt(messages, data.id) : -1;
      if (position === -1) return { messages, changed: false };
      const current = messages[position];
      if (current.kind !== "tool") return { messages, changed: false };
      const progress = progressText(data.metadata);
      return {
        messages: replace(messages, position, { ...current, ...(progress ? { progress } : {}) }),
        changed: Boolean(progress),
      };
    }

    case "session.tool.success": {
      const position = data.id ? toolAt(messages, data.id) : -1;
      if (position === -1) return { messages, changed: false };
      const current = messages[position];
      if (current.kind !== "tool") return { messages, changed: false };
      const result = truncate(contentText(data.content));
      return {
        messages: replace(messages, position, {
          ...current,
          status: "done",
          result: result.body,
          ...(result.cut ? { resultTruncated: true } : {}),
          progress: undefined,
        }),
        changed: true,
      };
    }

    case "session.tool.failed": {
      const position = data.id ? toolAt(messages, data.id) : -1;
      if (position === -1) return { messages, changed: false };
      const current = messages[position];
      if (current.kind !== "tool") return { messages, changed: false };
      const partial = truncate(contentText(data.content));
      const body = [errorText(data.error), partial.body].filter(Boolean).join("\n\n");
      return {
        messages: replace(messages, position, {
          ...current,
          status: "error",
          result: body,
          progress: undefined,
        }),
        changed: true,
      };
    }

    case "session.step.failed": {
      // Fallo dentro de un paso (proveedor a mitad de stream): se cierra el
      // mensaje en curso y se deja el aviso, con id estable por mensaje para no
      // duplicar si el servidor también emite `execution.failed` detrás.
      const position = messageID ? assistantAt(messages, messageID) : -1;
      const id = `fail:${messageID ?? "turn"}`;
      let next = messages;
      if (position !== -1) {
        const current = next[position];
        if (current.kind === "text") {
          next = replace(next, position, { ...current, streaming: false });
        }
      }
      if (next.some((message) => message.id === id)) return { messages: next, changed: next !== messages };
      return {
        messages: [...next, textMessage(id, "assistant", `⚠️ ${errorText(data.error)}`, Date.now())],
        changed: true,
      };
    }

    case "session.execution.failed": {
      // Sin `step.failed` previo (p. ej. modelo no disponible) el turno no llegó
      // a empezar: el aviso es lo único que se puede pintar.
      if (messages.some((message) => message.id.startsWith("fail:"))) {
        return { messages, changed: false };
      }
      const text = `⚠️ ${errorText(data.error)}`;
      const id = `exec-error:${event.id ?? Date.now()}`;
      return { messages: [...messages, textMessage(id, "assistant", text, Date.now())], changed: true };
    }

    default:
      return { messages, changed: false };
  }
}

/** El input parcial llega como texto JSON; si parsea, se muestra estructurado. */
function parseInput(value: string): unknown {
  const text = value.trim();
  if (!text) return "";
  try {
    return JSON.parse(text);
  } catch {
    return value;
  }
}
