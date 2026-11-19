/**
 * Sesiones del motor llama.cpp (L4).
 *
 * El servidor es stateless: el hilo lo guarda la app en JSONL con el **subconjunto
 * del formato de Pi**, así que `Sidebar`, `export`, `search`, `Highlighted` y la
 * ficha se reutilizan sin fork de `Chat.tsx`.
 *
 * Toda la E/S vive en Rust (`src-tauri/src/llama_sessions.rs`): el frontend solo
 * llama a los comandos y mapea. Las rutas que acepta Rust están confinadas a
 * `~/.local/share/pi-harness/llama/sessions/`.
 */

import { invoke } from "@tauri-apps/api/core";
import type { UiMessage } from "../../types/ui";
import { newId } from "./adapters";

/** Resumen que pinta el sidebar. */
export interface LlamaSessionInfo {
  path: string;
  id: string;
  cwd: string;
  created?: string | null;
  modified?: string | null;
  messageCount: number;
  firstMessage: string;
  model?: string | null;
}

/** Mensaje ya normalizado por Rust (una línea `message` del JSONL). */
export interface LlamaSessionMessage {
  role: "user" | "assistant" | "system";
  text: string;
  thinking?: string;
  at?: number;
  model?: string;
}

export interface LlamaSessionOpened {
  path: string;
  id?: string | null;
  cwd?: string | null;
  createdAt?: number | null;
  model?: string | null;
  messages: LlamaSessionMessage[];
}

/** Lo que se manda a Rust al añadir mensajes (subconjunto de `UiTextMessage`). */
export interface LlamaSessionEntryInput {
  role: "user" | "assistant";
  text: string;
  thinking?: string;
  at?: number;
  usage?: unknown;
  timings?: unknown;
}

export async function listSessions(workspace?: string | null): Promise<LlamaSessionInfo[]> {
  return invoke<LlamaSessionInfo[]>("llama_sessions", { workspace: workspace ?? null });
}

export async function createSession(
  cwd: string,
  model?: string | null,
): Promise<{ path: string; id: string; createdAt: number }> {
  return invoke("llama_session_create", { cwd, model: model ?? null });
}

export async function openSession(path: string): Promise<LlamaSessionOpened> {
  return invoke<LlamaSessionOpened>("llama_session_open", { path });
}

export async function appendMessages(
  path: string,
  entries: LlamaSessionEntryInput[],
  model?: string | null,
): Promise<{ appended: number; path: string }> {
  return invoke("llama_session_append", {
    path,
    entries,
    model: model ?? null,
  });
}

/** JSONL → `UiMessage[]` (lo que pinta `Chat`). */
export function uiMessagesFromSession(messages: LlamaSessionMessage[]): UiMessage[] {
  return messages.map((message) => ({
    kind: "text",
    id: newId(),
    role: message.role === "assistant" ? "assistant" : message.role === "user" ? "user" : "user",
    text: message.text ?? "",
    thinking: message.thinking ?? "",
    at: message.at,
  }));
}

/** `UiMessage[]` → entradas para Rust (solo texto del usuario y del asistente). */
export function entriesFromMessages(messages: UiMessage[]): LlamaSessionEntryInput[] {
  const out: LlamaSessionEntryInput[] = [];
  for (const message of messages) {
    if (message.kind !== "text") continue;
    if (message.role !== "user" && message.role !== "assistant") continue;
    if (!message.text.trim() && !message.thinking?.trim()) continue;
    out.push({
      role: message.role,
      text: message.text,
      thinking: message.thinking?.trim() ? message.thinking : undefined,
      at: message.at,
    });
  }
  return out;
}

/** Nombre corto para el sidebar: primera línea del primer mensaje del usuario. */
export function sessionTitle(info: LlamaSessionInfo): string {
  const text = info.firstMessage?.replace(/\s+/g, " ").trim();
  if (text) return text.length > 64 ? `${text.slice(0, 64)}…` : text;
  return info.id.slice(0, 8);
}

/** `2026-11-19T01:02:03.456Z` → epoch ms (para `timeAgo`). */
export function sessionTime(info: LlamaSessionInfo): number | null {
  const raw = info.modified ?? info.created ?? null;
  if (!raw) return null;
  const ms = Date.parse(raw);
  return Number.isFinite(ms) ? ms : null;
}
