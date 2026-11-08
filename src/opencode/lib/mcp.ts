/**
 * Servidores MCP del servidor de opencode (V7, solo lectura + reconexión).
 *
 * `GET /api/mcp` → `{data: Mcp.Server[]}` con `{name, status, title?, integrationID?}`
 * y un `status.status` entre `connected`, `pending`, `disabled`, `failed`
 * (`error`) y `needs_auth` (`error`).
 *
 * No se edita la configuración desde la app: los servidores viven en
 * `opencode.json` (el usuario ya tiene `engram`). Sí se puede pedir reconectar
 * (`POST /api/experimental/mcp/:server/connect`).
 */

import type { OcClient } from "./api";

export type McpStatusName = "connected" | "pending" | "disabled" | "failed" | "needs_auth";

export interface McpServer {
  name: string;
  title?: string;
  integrationID?: string;
  status: { status: McpStatusName; error?: string };
}

export async function listMcpServers(client: OcClient, directory?: string, signal?: AbortSignal): Promise<McpServer[]> {
  const response = await client.request<{ data: McpServer[] }>("/api/mcp", {
    query: directory ? { location: { directory } } : undefined,
    signal,
  });
  return response.data ?? [];
}

/** Pide reconectar un servidor (útil tras `failed` / `needs_auth`). */
export async function reconnectMcp(
  client: OcClient,
  server: string,
  directory?: string,
  signal?: AbortSignal,
): Promise<void> {
  await client.request<void>(`/api/experimental/mcp/${encodeURIComponent(server)}/connect`, {
    method: "POST",
    body: {},
    query: directory ? { location: { directory } } : undefined,
    signal,
    timeoutMs: 60_000,
  });
}

/** Texto y tono de cada estado (para la lista). */
export function mcpStatusLabel(status: McpStatusName): { text: string; tone: "ok" | "warn" | "bad" | "muted" } {
  switch (status) {
    case "connected":
      return { text: "conectado", tone: "ok" };
    case "pending":
      return { text: "conectando…", tone: "warn" };
    case "needs_auth":
      return { text: "necesita login", tone: "warn" };
    case "failed":
      return { text: "error", tone: "bad" };
    default:
      return { text: "desactivado", tone: "muted" };
  }
}
