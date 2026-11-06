/**
 * Resaltado de coincidencias de la búsqueda (N2).
 *
 * Compara sin mayúsculas **ni diacríticos** (`nino` marca `niño`) manteniendo un
 * mapa de índices al texto original, para poder devolver los tramos exactos que
 * hay que envolver en `<mark>`.
 */

/** Clase compartida del `<mark>` (Markdown y texto plano). */
export const MARK_CLASS =
  "rounded-sm bg-amber-500/35 px-0.5 text-zinc-100 ring-1 ring-amber-500/40";

export interface Part {
  text: string;
  hit: boolean;
}

/** Texto normalizado + índice del carácter original de cada carácter normalizado. */
function normalizeWithMap(text: string): { norm: string; map: number[] } {
  let norm = "";
  const map: number[] = [];
  for (let i = 0; i < text.length; i++) {
    const folded = text[i]
      .normalize("NFD")
      .replace(/\p{Diacritic}/gu, "")
      .toLowerCase();
    for (const c of folded) {
      norm += c;
      map.push(i);
    }
  }
  return { norm, map };
}

function normalizeQuery(query: string): string {
  return query
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .trim();
}

/** Tramos `[inicio, fin)` del texto original que coinciden con `query`. */
export function findRanges(text: string, query: string): { start: number; end: number }[] {
  const needle = normalizeQuery(query);
  if (!needle || !text) return [];
  const { norm, map } = normalizeWithMap(text);
  const ranges: { start: number; end: number }[] = [];
  let idx = norm.indexOf(needle);
  while (idx !== -1) {
    const start = map[idx];
    const end = map[idx + needle.length - 1] + 1;
    ranges.push({ start, end });
    idx = norm.indexOf(needle, idx + needle.length);
  }
  return ranges;
}

/** Parte el texto en tramos normales y coincidentes, listo para pintar. */
export function splitParts(text: string, query: string): Part[] {
  const ranges = findRanges(text, query);
  if (ranges.length === 0) return [{ text, hit: false }];
  const parts: Part[] = [];
  let from = 0;
  for (const r of ranges) {
    if (r.start > from) parts.push({ text: text.slice(from, r.start), hit: false });
    parts.push({ text: text.slice(r.start, r.end), hit: true });
    from = r.end;
  }
  if (from < text.length) parts.push({ text: text.slice(from), hit: false });
  return parts;
}
