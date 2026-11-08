/**
 * Panel de cambios (diff) del último turno y revert (fase V2 del plan v2).
 *
 * Solo lectura por defecto. **Preparar revert con ficheros aplica cambios en el
 * proyecto**, así que va con confirmación en dos pasos y el aviso bien visible;
 * «deshacer preparación» revierte el stage y «confirmar» deja el estado aplicado.
 */

import { useEffect, useState } from "react";
import { FileDiff, GitBranch, RotateCcw, Undo2, X } from "lucide-react";
import { diffTotals, parsePatch, type OcFileDiff } from "./lib/diff";

interface Props {
  open: boolean;
  onClose: () => void;
  files: OcFileDiff[];
  loading: boolean;
  error: string | null;
  /** Id del mensaje del turno cuya frontera se usaría para el revert. */
  messageID: string | null;
  staged: boolean;
  busy: boolean;
  onStage: () => void;
  onCommit: () => void;
  onClear: () => void;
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
  files,
  loading,
  error,
  messageID,
  staged,
  busy,
  onStage,
  onCommit,
  onClear,
}: Props) {
  const [confirm, setConfirm] = useState(false);

  useEffect(() => {
    if (!open) {
      setConfirm(false);
      return;
    }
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
        aria-label="Cambios del turno"
        onMouseDown={(event) => event.stopPropagation()}
        className="flex max-h-[85vh] w-[min(96vw,900px)] flex-col rounded border border-zinc-700 bg-zinc-900 shadow-2xl shadow-black/70"
      >
        <div className="flex items-center gap-2 border-b border-zinc-800 px-4 py-2.5">
          <FileDiff size={14} className="shrink-0 text-amber-400" />
          <div className="min-w-0">
            <div className="truncate font-mono text-xs tracking-widest text-zinc-300">
              CAMBIOS<span className="text-amber-500"> // </span>ÚLTIMO TURNO
            </div>
            <div className="mt-0.5 font-mono text-[0.625rem] uppercase tracking-widest text-zinc-600">
              {files.length === 0
                ? loading
                  ? "cargando…"
                  : "sin cambios"
                : `${totals.files} archivo(s) · +${totals.additions} −${totals.deletions}`}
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

        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto overscroll-contain px-4 py-3">
          {error && (
            <p className="rounded border border-red-500/40 bg-red-500/5 px-2 py-1.5 font-mono text-[0.75rem] text-red-300">
              {error}
            </p>
          )}
          {!error && !loading && files.length === 0 && (
            <p className="font-mono text-[0.75rem] text-zinc-600">
              Este turno no dejó cambios en archivos.
            </p>
          )}

          {files.map((file) => (
            <div key={file.file} className="overflow-hidden rounded border border-zinc-800">
              <div className="flex items-center gap-2 bg-zinc-950/60 px-2 py-1 font-mono text-[0.6875rem]">
                <span className="min-w-0 flex-1 truncate text-zinc-300">{file.file}</span>
                <span
                  className={
                    file.status === "added"
                      ? "text-emerald-500"
                      : file.status === "deleted"
                        ? "text-red-400"
                        : "text-amber-400"
                  }
                >
                  {file.status}
                </span>
                <span className="text-emerald-500">+{file.additions}</span>
                <span className="text-red-400">−{file.deletions}</span>
              </div>
              <pre className="max-h-64 overflow-auto overscroll-contain px-2 py-1 font-mono text-[0.6875rem] leading-relaxed">
                {parsePatch(file.patch).map((line, index) => (
                  <div key={index} className={LINE_CLASS[line.kind] ?? "text-zinc-500"}>
                    {line.text || " "}
                  </div>
                ))}
              </pre>
            </div>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2 border-t border-zinc-800 px-4 py-2.5">
          {staged ? (
            <>
              <button
                type="button"
                disabled={busy}
                onClick={onCommit}
                className="flex items-center gap-1.5 rounded border border-emerald-600/50 bg-emerald-500/10 px-3 py-1.5 font-mono text-[0.6875rem] uppercase tracking-[0.2em] text-emerald-300 transition hover:bg-emerald-500/20 disabled:opacity-40"
              >
                <GitBranch size={12} /> confirmar revert
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={onClear}
                className="flex items-center gap-1.5 rounded border border-zinc-800 px-3 py-1.5 font-mono text-[0.6875rem] uppercase tracking-[0.2em] text-zinc-400 transition hover:border-zinc-700 hover:text-zinc-200 disabled:opacity-40"
              >
                <Undo2 size={12} /> deshacer preparación
              </button>
              <span className="font-mono text-[0.625rem] text-amber-400/80">
                preparado: los cambios están aplicados en disco
              </span>
            </>
          ) : (
            <>
              <button
                type="button"
                disabled={busy || !messageID || files.length === 0}
                onClick={() => {
                  if (!confirm) {
                    setConfirm(true);
                    window.setTimeout(() => setConfirm(false), 5000);
                    return;
                  }
                  setConfirm(false);
                  onStage();
                }}
                className={`flex items-center gap-1.5 rounded border px-3 py-1.5 font-mono text-[0.6875rem] uppercase tracking-[0.2em] transition disabled:opacity-40 ${
                  confirm
                    ? "border-red-500/60 bg-red-500/10 text-red-300"
                    : "border-zinc-800 text-zinc-400 hover:border-zinc-700 hover:text-amber-300"
                }`}
              >
                <RotateCcw size={12} /> {confirm ? "¿aplicar en disco? sí" : "preparar revert"}
              </button>
              <span className="font-mono text-[0.625rem] text-zinc-600">
                {confirm
                  ? "esto escribe en el proyecto; no se puede deshacer desde aquí"
                  : "descarta el turno y sus cambios de archivo"}
              </span>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
