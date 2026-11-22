import type { UiMessage, UiTextMessage } from "../types";

/**
 * Normaliza para comparar: minúsculas y sin diacríticos, así `nino` encuentra
 * `niño`. (El resaltado del mensaje activo sí distingue acentos.)
 */
export function normalizeText(s: string): string {
  return s
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase();
}

/** Todo el texto buscable de un mensaje: cuerpo, razonamiento, herramientas y comandos. */
export function haystackOf(m: UiMessage): string {
  if (m.kind === "tool") {
    return [m.name, safeJson(m.args), m.result ?? ""].join("\n");
  }
  if (m.kind === "command") {
    return [m.command, m.output ?? ""].join("\n");
  }
  const parts = [m.text, m.thinking ?? ""];
  // Los adjuntos también son texto buscable (nombre y ruta), aunque se pinten como chips.
  if (m.attachments?.length) {
    parts.push(m.attachments.map((a) => `${a.name} ${a.path ?? ""}`.trim()).join("\n"));
  }
  return parts.join("\n");
}

function safeJson(v: unknown): string {
  if (v == null) return "";
  try {
    return JSON.stringify(v);
  } catch {
    return String(v);
  }
}

/**
 * Ids de los mensajes que contienen `query`, en orden del hilo. Búsqueda
 * insensible a mayúsculas y acentos. Sin query devuelve lista vacía.
 */
export function findMatches(messages: UiMessage[], query: string): string[] {
  const needle = normalizeText(query.trim());
  if (!needle) return [];
  const ids: string[] = [];
  for (const m of messages) {
    if (normalizeText(haystackOf(m)).includes(needle)) ids.push(m.id);
  }
  return ids;
}

/** Nº de apariciones de `query` en `text` (insensible a mayúsculas). */
export function countOccurrences(text: string, query: string): number {
  const q = query.trim().toLowerCase();
  if (!q) return 0;
  const hay = text.toLowerCase();
  let n = 0;
  let i = hay.indexOf(q);
  while (i !== -1) {
    n += 1;
    i = hay.indexOf(q, i + q.length);
  }
  return n;
}
