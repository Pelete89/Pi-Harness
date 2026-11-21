/**
 * Sesiones del motor MLX (M4).
 *
 * Mismo formato que llama (subconjunto del JSONL de Pi), así que `Sidebar`, `export` y
 * `Chat` se reutilizan. La E/S vive en Rust (`src-tauri/src/mlx_sessions.rs`), con la
 * raíz **propia** `~/.local/share/pi-harness/mlx/sessions/` (no comparte carpeta con
 * llama: son motores distintos).
 */

import { invoke } from "@tauri-apps/api/core";
import type { UiMessage } from "../../types/ui.ts";

/** Resumen que pinta el sidebar. */
export interface MlxSessionInfo {
  path: string;
  id: string;
  cwd: string;
  created?: string | null;
  modified?: string | null;
  messageCount: number;
  firstMessage: string;
  /** Id del catálogo con el que se escribió la sesión. */
  model?: string | null;
}

/** Mensaje ya normalizado por Rust (una línea `message` del JSONL). */
export interface MlxSessionMessage {
  role: "user" | "assistant" | "system";
  text: string;
  thinking?: string;
  at?: number;
  model?: string;
}

/** Último resumen de contexto de la sesión; cubre los `messagesBefore` primeros mensajes. */
export interface MlxSessionCompaction {
  summary: string;
  messagesBefore: number;
}

export interface MlxSessionOpened {
  path: string;
  id?: string | null;
  cwd?: string | null;
  createdAt?: number | null;
  model?: string | null;
  messages: MlxSessionMessage[];
  compaction?: MlxSessionCompaction | null;
}

/** Subconjunto de `UiTextMessage` que se manda a Rust al guardar. */
export interface MlxSessionEntryInput {
  role: "user" | "assistant";
  text: string;
  thinking?: string;
  at?: number;
}

export interface MlxHome {
  home: string;
  sessionsRoot: string;
  engine: "mlx";
}

export async function mlxHome(): Promise<MlxHome> {
  return invoke<MlxHome>("mlx_home");
}

export async function listSessions(workspace?: string | null): Promise<MlxSessionInfo[]> {
  return invoke<MlxSessionInfo[]>("mlx_sessions", { workspace: workspace ?? null });
}

export async function createSession(
  cwd: string,
  model?: string | null,
): Promise<{ path: string; id: string; createdAt: number }> {
  return invoke("mlx_session_create", { cwd, model: model ?? null });
}

export async function openSession(path: string): Promise<MlxSessionOpened> {
  return invoke<MlxSessionOpened>("mlx_session_open", { path });
}

/** Guarda un resumen de contexto (el hilo no cambia; solo lo que se envía al modelo). */
export async function compactSession(
  path: string,
  summary: string,
  model?: string | null,
): Promise<{ appended: number; path: string }> {
  return invoke("mlx_session_compact", { path, summary, model: model ?? null });
}

export async function appendMessages(
  path: string,
  entries: MlxSessionEntryInput[],
  model?: string | null,
): Promise<{ appended: number; path: string }> {
  return invoke("mlx_session_append", { path, entries, model: model ?? null });
}

/**
 * JSONL → `UiMessage[]` (lo que pinta `Chat`). Los ids son estables (`persisted-N`): la
 * compactación guardada cubre los primeros N mensajes y hay que poder localizarlos.
 */
export function uiMessagesFromSession(messages: MlxSessionMessage[]): UiMessage[] {
  return messages.map((message, index) => ({
    kind: "text",
    id: `persisted-${index}`,
    role: message.role === "assistant" ? "assistant" : "user",
    text: message.text ?? "",
    thinking: message.thinking ?? "",
    at: message.at,
  }));
}

/** `UiMessage[]` → entradas para Rust (solo texto del usuario y del asistente). */
export function entriesFromMessages(messages: UiMessage[]): MlxSessionEntryInput[] {
  const out: MlxSessionEntryInput[] = [];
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
export function sessionTitle(info: MlxSessionInfo): string {
  const text = info.firstMessage?.replace(/\s+/g, " ").trim();
  if (text) return text.length > 64 ? `${text.slice(0, 64)}…` : text;
  return info.id.slice(0, 8);
}

/** ISO → epoch ms (para `timeAgo`). */
export function sessionTime(info: MlxSessionInfo): number | null {
  const raw = info.modified ?? info.created ?? null;
  if (!raw) return null;
  const ms = Date.parse(raw);
  return Number.isFinite(ms) ? ms : null;
}
