/**
 * Panel de cambios compartido por los dos motores (H5 del plan).
 *
 * Solo pinta: cabecera con totales, lista de archivos con su patch coloreado y un hueco
 * (`actions`) para lo que cada motor quiera añadir abajo. opencode le pasa su bloque de
 * revert; Pi no pasa nada (su panel es de solo lectura).
 *
 * El criterio de qué es un cambio lo pone quien llama: aquí no se ejecuta git ni se
 * decide nada sobre el disco.
 */

import { useEffect, type ReactNode } from "react";
import { FileDiff, X } from "lucide-react";
import { diffTotals, parsePatch, statusLabel, statusTone, type DiffFile } from "../lib/diffView";

interface Props {
  open: boolean;
  onClose: () => void;
  /** Título principal, p. ej. «CAMBIOS». */
  title?: string;
  /** Sufijo del título, p. ej. «ÚLTIMO TURNO» o «DEL PROYECTO». */
  scope?: string;
  /** Línea pequeña bajo el título (rama, directorio…). */
  subtitle?: string | null;
  files: DiffFile[];
  loading: boolean;
  error: string | null;
  /** Acciones al pie (revert de opencode). */
  actions?: ReactNode;
  /** Texto cuando no hay cambios. */
  emptyText?: string;
  /** Aviso opcional sobre el alcance (p. ej. «solo lectura»). */
  note?: string | null;
  /** Columna izquierda opcional (p. ej. la lista de commits del historial). */
  sidebar?: ReactNode;
  /** Ancho del diálogo (se ensancha si hay `sidebar`). */
  widthClass?: string;
  /** Abre una ruta del diff en el panel de archivos. */
  onOpenFile?: (path: string) => void;
}

const LINE_CLASS: Record<string, string> = {
  add: "text-emerald-400",
  del: "text-red-400",
  hunk: "text-sky-400",
  meta: "text-zinc-500",
  ctx: "text-zinc-500",
};

export default function DiffPanel({
  open,
  onClose,
  title = "CAMBIOS",
  scope,
  subtitle,
  files,
  loading,
  error,
  actions,
  emptyText = "no hay cambios en archivos",
  note,
  sidebar,
  widthClass,
  onOpenFile,
}: Props) {
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopImmediatePropagation();
      onClose();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [open, onClose]);

  if (!open) return null;

  const totals = diffTotals(files);

  return (
    <div
      className="fixed inset-0 z-[80] flex items-center justify-center bg-black/60 p-6 backdrop-blur-sm"
      onMouseDown={(event) => {
        event.stopPropagation();
        onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Cambios"
        onMouseDown={(event) => event.stopPropagation()}
        className={`flex max-h-[85vh] flex-col rounded border border-zinc-700 bg-zinc-900 shadow-2xl shadow-black/70 ${
          widthClass ?? (sidebar ? "w-[min(96vw,1100px)]" : "w-[min(96vw,900px)]")
        }`}
      >
        <div className="flex items-center gap-2 border-b border-zinc-800 px-4 py-2.5">
          <FileDiff size={14} className="shrink-0 text-amber-400" />
          <div className="min-w-0">
            <div className="truncate font-mono text-xs tracking-widest text-zinc-300">
              {title}
              {scope ? (
                <>
                  <span className="text-amber-500"> // </span>
                  {scope}
                </>
              ) : null}
            </div>
            <div className="mt-0.5 truncate font-mono text-[0.625rem] uppercase tracking-widest text-zinc-600">
              {files.length === 0
                ? loading
                  ? "cargando…"
                  : "sin cambios"
                : `${totals.files} archivo(s) · +${totals.additions} −${totals.deletions}`}
              {subtitle ? ` · ${subtitle}` : ""}
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            title="Cerrar"
            className="ml-auto rounded p-1 text-zinc-500 transition hover:bg-zinc-800 hover:text-zinc-200"
          >
            <X size={14} />
          </button>
        </div>

        <div className="flex min-h-0 flex-1">
          {sidebar && (
            <div className="w-60 shrink-0 overflow-y-auto overscroll-contain border-r border-zinc-800 px-2 py-2">
              {sidebar}
            </div>
          )}
          <div className="min-h-0 flex-1 space-y-3 overflow-y-auto overscroll-contain px-4 py-3">
          {error && (
            <p className="break-words rounded border border-red-500/40 bg-red-500/5 px-2 py-1.5 font-mono text-[0.75rem] text-red-300">
              {error}
            </p>
          )}
          {!error && !loading && files.length === 0 && (
            <p className="font-mono text-[0.75rem] text-zinc-600">{emptyText}</p>
          )}

          {files.map((file) => (
            <div key={file.file} className="overflow-hidden rounded border border-zinc-800">
              <div className="flex items-center gap-2 bg-zinc-950/60 px-2 py-1 font-mono text-[0.6875rem]">
                {onOpenFile ? (
                  <button
                    type="button"
                    onClick={() => onOpenFile(file.file)}
                    title={`Abrir ${file.file} en el panel de archivos`}
                    className="min-w-0 flex-1 truncate text-left text-zinc-300 transition hover:text-amber-400"
                  >
                    {file.file}
                  </button>
                ) : (
                  <span className="min-w-0 flex-1 truncate text-zinc-300">{file.file}</span>
                )}
                <span className={statusTone(file.status)}>{statusLabel(file.status)}</span>
                {file.binary ? (
                  <span className="text-zinc-500">binario</span>
                ) : (
                  <>
                    <span className="text-emerald-500">+{file.additions}</span>
                    <span className="text-red-400">−{file.deletions}</span>
                  </>
                )}
              </div>
              {file.binary ? (
                <p className="px-2 py-1.5 font-mono text-[0.6875rem] text-zinc-600">
                  archivo binario: no hay patch que mostrar
                </p>
              ) : file.patch ? (
                <pre className="max-h-64 overflow-auto overscroll-contain px-2 py-1 font-mono text-[0.6875rem] leading-relaxed">
                  {parsePatch(file.patch).map((line, index) => (
                    <div key={index} className={LINE_CLASS[line.kind] ?? "text-zinc-500"}>
                      {line.text || " "}
                    </div>
                  ))}
                </pre>
              ) : (
                <p className="px-2 py-1.5 font-mono text-[0.6875rem] text-zinc-600">
                  sin contenido en el diff (archivo nuevo sin seguir o recortado)
                </p>
              )}
            </div>
          ))}
          </div>
        </div>

        {(actions || note) && (
          <div className="flex flex-wrap items-center gap-2 border-t border-zinc-800 px-4 py-2.5">
            {actions}
            {note && <span className="font-mono text-[0.625rem] text-zinc-600">{note}</span>}
          </div>
        )}
      </div>
    </div>
  );
}
