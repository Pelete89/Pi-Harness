/**
 * Agentes del servidor de opencode (V7): el equivalente a los modos del CLI
 * (`build`, `plan`, …) más los subagentes que el modelo puede invocar.
 *
 * Contrato comprobado: `GET /api/agent` → `{data: Agent.Info[]}` con `id`, `name`,
 * `mode` (`primary` | `subagent` | `all`), `hidden`, `description`, `model` y `steps`;
 * `POST /api/session/:id/agent {agent}` → 204 para cambiar el de la sesión.
 *
 * En el selector solo tienen sentido los que puede usar una sesión de primer nivel
 * (`primary` y `all`) y que no estén ocultos; los `subagent` los lanza el propio
 * modelo con la herramienta `task`.
 */

import type { OcClient } from "./api";

export interface OcAgent {
  id: string;
  name: string;
  description?: string;
  mode?: "primary" | "subagent" | "all";
  hidden?: boolean;
  steps?: number;
  model?: { providerID: string; id: string };
  color?: string;
}

export async function listAgents(client: OcClient, directory?: string, signal?: AbortSignal): Promise<OcAgent[]> {
  const response = await client.request<{ data: OcAgent[] }>("/api/agent", {
    query: directory ? { location: { directory } } : undefined,
    signal,
  });
  return response.data ?? [];
}

/** Agentes que el usuario puede elegir para una sesión (no ocultos, no subagentes). */
export function selectableAgents(agents: OcAgent[]): OcAgent[] {
  return agents.filter((agent) => !agent.hidden && agent.mode !== "subagent");
}

/** Cambia el agente de la sesión (204). */
export async function switchAgent(
  client: OcClient,
  sessionID: string,
  agent: string,
  signal?: AbortSignal,
): Promise<void> {
  await client.request<void>(`/api/session/${encodeURIComponent(sessionID)}/agent`, {
    method: "POST",
    body: { agent },
    signal,
  });
}
