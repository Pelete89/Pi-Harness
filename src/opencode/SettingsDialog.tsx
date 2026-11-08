/**
 * Ajustes mínimos del shell de opencode (fase O7 reducida): **tamaño de
 * fuente**. El **tema** vive en el menú `⋮` (conmutador compartido con Pi), para
 * no tener dos controles del mismo valor. La preferencia se guarda con
 * `lib/prefs.ts`, así que las dos apps comparten el ajuste.
 *
 * El resto de Ajustes de Pi (proveedores, recursos) no aplica aquí: en v1 los
 * modelos gratis no necesitan credenciales (O6 está fuera de alcance).
 */

import { useEffect } from "react";
import { Type, X } from "lucide-react";
import { FONT_STEPS } from "../lib/prefs";

interface Props {
  open: boolean;
  onClose: () => void;
  font: number;
  onFont: (percent: number) => void;
}

export default function SettingsDialog({ open, onClose, font, onFont }: Props) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopImmediatePropagation();
      onClose();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [open, onClose]);

  if (!open) return null;

  const index = FONT_STEPS.indexOf(font);
  const step = (dir: -1 | 1) => {
    const next = FONT_STEPS[Math.min(FONT_STEPS.length - 1, Math.max(0, index + dir))];
    if (next != null) onFont(next);
  };

  return (
    <div
      className="fixed inset-0 z-[80] flex items-center justify-center bg-black/60 p-6 backdrop-blur-sm"
      onMouseDown={(e) => {
        e.stopPropagation();
        onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Ajustes"
        onMouseDown={(e) => e.stopPropagation()}
        className="w-[min(94vw,480px)] rounded border border-zinc-700 bg-zinc-900 shadow-2xl shadow-black/70"
      >
        <div className="flex items-center gap-2 border-b border-zinc-800 px-4 py-2.5">
          <div className="min-w-0">
            <div className="truncate font-mono text-xs tracking-widest text-zinc-300">
              AJUSTES<span className="text-amber-500"> // </span>OPENCODE
            </div>
            <div className="mt-0.5 font-mono text-[0.625rem] uppercase tracking-widest text-zinc-600">
              tamaño de fuente (el tema está en el menú ⋮)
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

        <div className="space-y-5 px-4 py-4">
          <section>
            <div className="mb-1.5 flex items-center gap-2 font-mono text-[0.6875rem] uppercase tracking-widest text-zinc-500">
              <Type size={12} /> tamaño de fuente
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => step(-1)}
                disabled={index <= 0}
                className="rounded border border-zinc-800 px-2.5 py-1 font-mono text-xs text-zinc-300 transition hover:border-zinc-700 disabled:opacity-40"
              >
                −
              </button>
              <div className="min-w-16 text-center font-mono text-xs text-zinc-200">{font} %</div>
              <button
                type="button"
                onClick={() => step(1)}
                disabled={index >= FONT_STEPS.length - 1}
                className="rounded border border-zinc-800 px-2.5 py-1 font-mono text-xs text-zinc-300 transition hover:border-zinc-700 disabled:opacity-40"
              >
                +
              </button>
              <div className="ml-2 flex gap-1">
                {FONT_STEPS.map((option) => (
                  <button
                    key={option}
                    type="button"
                    onClick={() => onFont(option)}
                    className={`rounded px-1.5 py-0.5 font-mono text-[0.625rem] transition ${
                      option === font
                        ? "bg-zinc-800 text-amber-400"
                        : "text-zinc-600 hover:bg-zinc-800 hover:text-zinc-300"
                    }`}
                  >
                    {option}
                  </button>
                ))}
              </div>
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
