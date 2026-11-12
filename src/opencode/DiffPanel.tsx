/**
 * Panel de cambios del motor **opencode** (V2 del plan de opencode, ahora sobre el
 * panel compartido de H5).
 *
 * Toda la vista (archivos, patch, totales) vive en `components/DiffPanel.tsx`; aquí solo
 * quedan las **acciones de revert** del turno, que son exclusivas de opencode porque su
 * servidor sí guarda snapshots por turno.
 */

import { useEffect, useState } from "react";
import { GitBranch, RotateCcw, Undo2 } from "lucide-react";
import DiffPanel from "../components/DiffPanel";
import type { OcFileDiff } from "./lib/diff";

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
  /** Abre una ruta del diff en el panel de archivos. */
  onOpenFile?: (path: string) => void;
}

export default function OpencodeDiffPanel({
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
  onOpenFile,
}: Props) {
  const [confirm, setConfirm] = useState(false);

  useEffect(() => {
    if (!open) setConfirm(false);
  }, [open]);

  const actions = staged ? (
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
        disabled={busy || !messageID}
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
  );

  return (
    <DiffPanel
      open={open}
      onClose={onClose}
      title="CAMBIOS"
      scope="ÚLTIMO TURNO"
      files={files}
      loading={loading}
      error={error}
      actions={actions}
      onOpenFile={onOpenFile}
      emptyText="Este turno no dejó cambios en archivos."
    />
  );
}
