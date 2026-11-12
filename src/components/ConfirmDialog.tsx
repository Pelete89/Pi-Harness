/**
 * Modal de confirmación compartido (F2 del plan de archivos).
 *
 * Lo usan los dos shells para las guardas de cambio de proyecto/motor/cierre y el panel
 * de archivos para cerrar pestañas sucias y resolver conflictos de guardado. Las acciones
 * pueden ser asíncronas (guardar antes de continuar); mientras se ejecutan se deshabilitan.
 */

import { useEffect, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { AlertTriangle } from "lucide-react";

export interface ConfirmAction {
  label: string;
  tone?: "default" | "primary" | "danger";
  onClick: () => void | Promise<void>;
}

interface Props {
  open: boolean;
  title: string;
  message?: ReactNode;
  actions: ConfirmAction[];
  onCancel: () => void;
}

const TONE: Record<NonNullable<ConfirmAction["tone"]>, string> = {
  default: "border-zinc-700 text-zinc-300 hover:bg-zinc-900",
  primary: "border-amber-500/40 bg-amber-500/10 text-amber-300 hover:bg-amber-500/20",
  danger: "border-red-500/40 bg-red-500/10 text-red-300 hover:bg-red-500/20",
};

export default function ConfirmDialog({ open, title, message, actions, onCancel }: Props) {
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) setBusy(false);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || busy) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      onCancel();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [open, busy, onCancel]);

  if (!open) return null;

  const run = async (action: ConfirmAction) => {
    if (busy) return;
    setBusy(true);
    try {
      await action.onClick();
    } finally {
      setBusy(false);
    }
  };

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label={title}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !busy) onCancel();
      }}
      className="fixed inset-0 z-[85] grid place-items-center bg-black/60 p-6 backdrop-blur-sm"
    >
      <div className="w-full max-w-md overflow-hidden rounded border border-zinc-700 bg-zinc-950 shadow-2xl shadow-black/70">
        <div className="flex items-start gap-2.5 border-b border-zinc-800 px-4 py-3">
          <AlertTriangle size={15} className="mt-0.5 shrink-0 text-amber-500" />
          <div className="min-w-0">
            <div className="font-mono text-[0.75rem] uppercase tracking-widest text-zinc-200">
              {title}
            </div>
            {message && (
              <div className="mt-1 break-words text-sm leading-relaxed text-zinc-400">
                {message}
              </div>
            )}
          </div>
        </div>
        <div className="flex flex-wrap justify-end gap-2 px-4 py-3">
          {actions.map((action, index) => (
            <button
              key={action.label}
              type="button"
              autoFocus={index === 0}
              disabled={busy}
              onClick={() => void run(action)}
              className={`rounded border px-3 py-1.5 font-mono text-[0.6875rem] uppercase tracking-wider transition disabled:cursor-wait disabled:opacity-50 ${
                TONE[action.tone ?? "default"]
              }`}
            >
              {action.label}
            </button>
          ))}
          <button
            type="button"
            disabled={busy}
            onClick={onCancel}
            className="rounded border border-zinc-800 px-3 py-1.5 font-mono text-[0.6875rem] uppercase tracking-wider text-zinc-500 transition hover:bg-zinc-900 hover:text-zinc-300 disabled:opacity-50"
          >
            Cancelar
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
