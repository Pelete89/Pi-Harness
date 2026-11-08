/**
 * Comandos y skills del servidor de opencode (fase V3 del plan v2).
 *
 * - **Comandos** (`/nombre`): `GET /api/command` los lista y
 *   `POST /api/session/:id/command` ejecuta la *callback* del comando (no pasa
 *   por el modelo como un prompt normal).
 * - **Skills**: `GET /api/skill` las lista y
 *   `POST /api/experimental/session/:id/skill` activa una (inyecta su texto en
 *   la conversación). El endpoint lleva `experimental` en la ruta.
 */

import type { OcClient } from "./api";

/** `Command.Info`. */
export interface OcCommand {
  name: string;
  description?: string;
}

/** `Skill.Info` (sin `content`: la paleta no lo necesita). */
export interface OcSkill {
  id: string;
  name: string;
  description?: string;
  autoinvoke?: boolean;
  path: string;
}

export async function listCommands(
  client: OcClient,
  directory?: string,
  signal?: AbortSignal,
): Promise<OcCommand[]> {
  const response = await client.request<{ location?: unknown; data: OcCommand[] }>("/api/command", {
    query: directory ? { location: { directory } } : undefined,
    signal,
  });
  return response.data ?? [];
}

export async function listSkills(
  client: OcClient,
  directory?: string,
  signal?: AbortSignal,
): Promise<OcSkill[]> {
  const response = await client.request<{ location?: unknown; data: OcSkill[] }>("/api/skill", {
    query: directory ? { location: { directory } } : undefined,
    signal,
  });
  return response.data ?? [];
}

export type OcDeliveryLike = "steer" | "queue";

/** Ejecuta un comando del servidor; `text` es lo que va detrás del nombre. */
export async function runCommand(
  client: OcClient,
  sessionID: string,
  input: { name: string; text?: string; delivery?: OcDeliveryLike },
  signal?: AbortSignal,
): Promise<void> {
  await client.request<void>(`/api/session/${encodeURIComponent(sessionID)}/command`, {
    method: "POST",
    body: { name: input.name, text: input.text ?? "", ...(input.delivery ? { delivery: input.delivery } : {}) },
    signal,
  });
}

/** Activa una skill en la sesión (añade su mensaje y reanuda el turno). */
export async function activateSkill(
  client: OcClient,
  sessionID: string,
  id: string,
  signal?: AbortSignal,
): Promise<void> {
  await client.request<void>(
    `/api/experimental/session/${encodeURIComponent(sessionID)}/skill`,
    { method: "POST", body: { id }, signal },
  );
}

/** Elemento de la paleta: comando o skill, con su etiqueta. */
export interface PaletteItem {
  kind: "command" | "skill";
  /** Nombre visible (sin `/`). */
  name: string;
  description?: string;
  /** Id de la skill (solo `kind === "skill"`). */
  id?: string;
}

/** Une comandos y skills en la lista que consume la paleta. */
export function paletteItems(commands: OcCommand[], skills: OcSkill[]): PaletteItem[] {
  return [
    ...commands.map((command): PaletteItem => ({
      kind: "command",
      name: command.name,
      ...(command.description ? { description: command.description } : {}),
    })),
    ...skills.map((skill): PaletteItem => ({
      kind: "skill",
      name: skill.name,
      id: skill.id,
      ...(skill.description ? { description: skill.description } : {}),
    })),
  ];
}

/** Normaliza para buscar sin acentos ni mayúsculas. */
function fold(text: string): string {
  return text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
}

/** Filtra por nombre y descripción; con `query` vacía devuelve todo. */
export function filterPalette(items: PaletteItem[], query: string, limit = 12): PaletteItem[] {
  const needle = fold(query.trim());
  if (!needle) return items.slice(0, limit);
  const scored = items
    .map((item) => {
      const name = fold(item.name);
      const description = fold(item.description ?? "");
      const score = name.startsWith(needle) ? 0 : name.includes(needle) ? 1 : description.includes(needle) ? 2 : -1;
      return { item, score };
    })
    .filter((entry) => entry.score >= 0)
    .sort((a, b) => a.score - b.score || a.item.name.localeCompare(b.item.name));
  return scored.slice(0, limit).map((entry) => entry.item);
}
