/**
 * Utilidades de vista compartidas por el panel de cambios (H5 del plan
 * `docs/plan-pi-terminal-y-cambios.md`).
 *
 * Solo se encarga de **pintar** un patch unificado: partir sus líneas y sumar cifras.
 * No interpreta el diff ni decide qué es un cambio.
 */

/** Un archivo con su patch, tal como lo devuelve cada motor. */
export interface DiffFile {
  file: string;
  patch: string;
  additions: number;
  deletions: number;
  /** `modified`/`added`/`deleted` (opencode) o `M`/`A`/`D`/`R`/`?` (Pi). */
  status: string;
  /** El archivo es binario (no hay patch que mostrar). */
  binary?: boolean;
  /** La lista venía truncada. */
  more?: true;
}

export type PatchLineKind = "hunk" | "add" | "del" | "ctx" | "meta";

export interface PatchLine {
  kind: PatchLineKind;
  text: string;
}

/**
 * Parte un `patch` unificado en líneas clasificadas (para pintarlas).
 * No interpreta el diff: solo mira el primer carácter de cada línea.
 */
export function parsePatch(patch: string): PatchLine[] {
  return patch.split("\n").map((text) => {
    if (text.startsWith("@@")) return { kind: "hunk", text };
    if (text.startsWith("+++") || text.startsWith("---")) return { kind: "meta", text };
    if (text.startsWith("+")) return { kind: "add", text };
    if (text.startsWith("-")) return { kind: "del", text };
    return { kind: "ctx", text };
  });
}

/** Totales del conjunto (para la cabecera). */
export function diffTotals(files: DiffFile[]): { files: number; additions: number; deletions: number } {
  return files.reduce(
    (acc, file) => ({
      files: acc.files + 1,
      additions: acc.additions + file.additions,
      deletions: acc.deletions + file.deletions,
    }),
    { files: 0, additions: 0, deletions: 0 },
  );
}

/** Etiqueta legible de un estado, venga de opencode (`modified`) o de git (`M`). */
export function statusLabel(status: string): string {
  const labels: Record<string, string> = {
    added: "nuevo",
    deleted: "borrado",
    modified: "modificado",
    A: "nuevo",
    M: "modificado",
    D: "borrado",
    R: "renombrado",
    C: "copiado",
    U: "conflicto",
    "?": "sin seguir",
  };
  return labels[status] ?? status;
}

/** Tono del estado (verde/rojo/ámbar). */
export function statusTone(status: string): string {
  if (status === "added" || status === "A" || status === "?") return "text-emerald-500";
  if (status === "deleted" || status === "D") return "text-red-400";
  return "text-amber-400";
}
