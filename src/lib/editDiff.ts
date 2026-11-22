/**
 * Diff de líneas para las tarjetas de `edit`/`write` (D-V4).
 *
 * Sin dependencias nuevas: LCS por programación dinámica cuando el tamaño lo
 * permite, y una aproximación línea a línea (recorrido directo con
 * emparejamiento por igualdad) si no, para no congelar el render.
 *
 * Umbral D-V5: 20 KB por lado. Si se supera, `diffLines` devuelve `null` y el
 * componente degrada al `pre` plano de siempre con aviso.
 */

export const MAX_DIFF_CHARS = 20_000;

/** Tope de celdas de la matriz de LCS (p. ej. 600 × 600 líneas). */
const MAX_LCS_CELLS = 400_000;

/** Líneas de contexto que se conservan alrededor de cada cambio. */
export const DIFF_CONTEXT = 3;

/** Un segmento de edición (un `oldText` → `newText`). */
export interface EditSegment {
  oldText: string;
  newText: string;
}

/** Args de una herramienta de escritura, normalizados. */
export interface ParsedEdit {
  path: string | null;
  segments: EditSegment[];
}

export type DiffRow =
  | { type: "add" | "del" | "ctx"; text: string; oldNo: number | null; newNo: number | null }
  /** Hueco entre bloques: `lines` líneas omitidas. */
  | { type: "gap"; lines: number };

/** Primer valor de cadena no vacío entre varias claves posibles. */
function pickString(obj: Record<string, unknown>, keys: string[]): string {
  for (const key of keys) {
    const value = obj[key];
    if (typeof value === "string" && value.length > 0) return value;
  }
  return "";
}

/**
 * Args de `edit`/`write`, tolerante a las formas reales:
 * Pi (`{path, oldText, newText}` y `{path, edits: [...]}`) y opencode
 * (`filePath` / `oldString` / `newString`). Si no hay `newText`, no hay diff.
 */
export function parseEditArgs(args: unknown): ParsedEdit | null {
  if (typeof args !== "object" || args === null) return null;
  const a = args as Record<string, unknown>;
  const path = pickString(a, ["path", "filePath", "file_path"]) || null;

  const segments: EditSegment[] = [];
  const rawEdits = a.edits;
  if (Array.isArray(rawEdits)) {
    for (const raw of rawEdits) {
      if (typeof raw !== "object" || raw === null) continue;
      const e = raw as Record<string, unknown>;
      const next = pickString(e, ["newText", "new_string", "newString"]);
      if (!next) continue;
      segments.push({ oldText: pickString(e, ["oldText", "old_string", "oldString"]), newText: next });
    }
  }

  if (segments.length === 0) {
    const next = pickString(a, ["newText", "new_string", "newString", "content"]);
    if (!next) return null;
    segments.push({
      oldText: pickString(a, ["oldText", "old_string", "oldString"]),
      newText: next,
    });
  }

  return { path, segments };
}

type RawRow = { type: "add" | "del" | "ctx"; text: string; oldNo: number | null; newNo: number | null };

/** LCS por programación dinámica. O(n·m), acotado por `MAX_LCS_CELLS`. */
function lcsRows(a: string[], b: string[]): RawRow[] {
  const n = a.length;
  const m = b.length;
  const w = m + 1;
  const dp = new Int32Array((n + 1) * w);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i * w + j] =
        a[i] === b[j] ? dp[(i + 1) * w + j + 1] + 1 : Math.max(dp[(i + 1) * w + j], dp[i * w + j + 1]);
    }
  }

  const rows: RawRow[] = [];
  let i = 0;
  let j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && a[i] === b[j]) {
      rows.push({ type: "ctx", text: a[i], oldNo: i + 1, newNo: j + 1 });
      i++;
      j++;
    } else if (i < n && (j >= m || dp[(i + 1) * w + j] >= dp[i * w + j + 1])) {
      rows.push({ type: "del", text: a[i], oldNo: i + 1, newNo: null });
      i++;
    } else {
      rows.push({ type: "add", text: b[j], oldNo: null, newNo: j + 1 });
      j++;
    }
  }
  return rows;
}

/**
 * Aproximación barata cuando la matriz de LCS sería excesiva: primera
 * coincidencia de cada línea en el texto nuevo. No es un diff mínimo, pero
 * sigue siendo legible.
 */
function fastRows(a: string[], b: string[]): RawRow[] {
  const firstInB = new Map<string, number>();
  for (let j = 0; j < b.length; j++) {
    if (!firstInB.has(b[j])) firstInB.set(b[j], j);
  }

  const rows: RawRow[] = [];
  let j = 0;
  for (let i = 0; i < a.length; i++) {
    const hit = firstInB.get(a[i]);
    if (hit != null && hit >= j) {
      rows.push({ type: "ctx", text: a[i], oldNo: i + 1, newNo: hit + 1 });
      j = hit + 1;
    } else {
      rows.push({ type: "del", text: a[i], oldNo: i + 1, newNo: null });
    }
  }
  while (j < b.length) {
    rows.push({ type: "add", text: b[j], oldNo: null, newNo: j + 1 });
    j++;
  }
  return rows;
}

/** Conserva `DIFF_CONTEXT` líneas alrededor de cada cambio y marca los huecos. */
function compress(rows: RawRow[]): DiffRow[] {
  const keep = new Array<boolean>(rows.length).fill(false);
  for (let i = 0; i < rows.length; i++) {
    if (rows[i].type === "ctx") continue;
    const from = Math.max(0, i - DIFF_CONTEXT);
    const to = Math.min(rows.length, i + DIFF_CONTEXT + 1);
    for (let k = from; k < to; k++) keep[k] = true;
  }

  const out: DiffRow[] = [];
  let i = 0;
  while (i < rows.length) {
    if (!keep[i]) {
      let j = i;
      while (j < rows.length && !keep[j]) j++;
      out.push({ type: "gap", lines: j - i });
      i = j;
      continue;
    }
    const row = rows[i];
    out.push({ type: row.type, text: row.text, oldNo: row.oldNo, newNo: row.newNo });
    i++;
  }
  return out;
}

/**
 * Archivo nuevo o reescritura: sin `oldText` no hay diff, así que todo el
 * contenido se pinta con gutter verde (B4).
 */
export function addedLines(newText: string): DiffRow[] | null {
  if (newText.length > MAX_DIFF_CHARS) return null;
  return newText.split("\n").map((text, index) => ({
    type: "add",
    text,
    oldNo: null,
    newNo: index + 1,
  }));
}

/**
 * Diff de un segmento. `null` si supera el umbral de D-V5 o si no hay cambios
 * (en ambos casos el componente pinta el `pre` plano de siempre).
 */
export function diffLines(oldText: string, newText: string): DiffRow[] | null {
  if (oldText.length > MAX_DIFF_CHARS || newText.length > MAX_DIFF_CHARS) return null;

  const a = oldText.split("\n");
  const b = newText.split("\n");
  if (a.length === 0 && b.length === 0) return null;

  const rows = a.length * b.length <= MAX_LCS_CELLS ? lcsRows(a, b) : fastRows(a, b);
  if (!rows.some((row) => row.type !== "ctx")) return null;
  return compress(rows);
}
