import { useEffect, useRef } from "react";
import { Minus, Plus, RotateCcw, X } from "lucide-react";
import { DEFAULT_FONT, FONT_STEPS } from "../lib/prefs";

interface Props {
  open: boolean;
  onClose: () => void;
  font: number;
  onFont: (percent: number) => void;
}

/**
 * Diálogo de ajustes de la app. Se abre desde el menú `⋮` y se cierra con
 * `Esc` o clic fuera. Por ahora contiene el tamaño de fuente; aquí irán las
 * preferencias que no caben en el menú.
 */
export default function SettingsDialog({ open, onClose, font, onFont }: Props) {
  const panelRef = useRef<HTMLDivElement>(null);

  // Escape cierra; al abrir, el foco entra en el panel.
  useEffect(() => {
    if (!open) return;
    panelRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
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
        if (!panelRef.current?.contains(e.target as Node)) onClose();
      }}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label="Ajustes"
        tabIndex={-1}
        className="w-[min(92vw,480px)] rounded border border-zinc-700 bg-zinc-900 shadow-2xl shadow-black/60 outline-none"
      >
        {/* Cabecera */}
        <div className="flex items-center justify-between border-b border-zinc-800 px-4 py-2.5">
          <div className="font-mono text-xs tracking-widest text-zinc-400">
            AJUSTES<span className="text-amber-500"> // </span>PI
          </div>
          <button
            onClick={onClose}
            title="Cerrar (ESC)"
            className="rounded p-1 text-zinc-500 transition hover:bg-zinc-800 hover:text-amber-400"
          >
            <X size={14} />
          </button>
        </div>

        {/* Tamaño de fuente */}
        <div className="space-y-3 px-4 py-4">
          <div className="flex items-center justify-between">
            <label className="font-mono text-[0.6875rem] uppercase tracking-widest text-zinc-500">
              Tamaño de fuente
            </label>
            <div className="flex items-center gap-2">
              <span className="font-mono text-xs tabular-nums text-amber-400">{font}%</span>
              {font !== DEFAULT_FONT && (
                <button
                  onClick={() => onFont(DEFAULT_FONT)}
                  title={`Volver al ${DEFAULT_FONT} %`}
                  className="rounded p-1 text-zinc-500 transition hover:bg-zinc-800 hover:text-amber-400"
                >
                  <RotateCcw size={12} />
                </button>
              )}
            </div>
          </div>

          {/* Muestra del tamaño elegido */}
          <div className="rounded border border-zinc-800 bg-zinc-950 px-3 py-2 text-sm leading-relaxed text-zinc-300">
            El veloz murciélago hindú comía feliz cardillo y kiwi · 0123456789
          </div>

          <div className="flex items-center gap-2">
            <button
              onClick={() => step(-1)}
              disabled={index <= 0}
              title="Reducir"
              className="flex items-center justify-center rounded border border-zinc-800 bg-zinc-950/60 px-2 py-1.5 text-zinc-400 transition hover:bg-zinc-800 hover:text-amber-400 disabled:cursor-not-allowed disabled:text-zinc-700 disabled:hover:bg-zinc-950/60"
            >
              <Minus size={12} />
            </button>
            <div role="radiogroup" aria-label="Tamaño de fuente" className="flex flex-1 gap-1">
              {FONT_STEPS.map((v) => {
                const active = v === font;
                return (
                  <button
                    key={v}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    onClick={() => onFont(v)}
                    className={`flex-1 rounded border px-1 py-1.5 font-mono text-[0.6875rem] tabular-nums transition ${
                      active
                        ? "border-amber-500/60 bg-amber-500/10 text-amber-400"
                        : "border-zinc-800 text-zinc-500 hover:bg-zinc-800 hover:text-zinc-300"
                    }`}
                  >
                    {v}
                  </button>
                );
              })}
            </div>
            <button
              onClick={() => step(1)}
              disabled={index >= FONT_STEPS.length - 1}
              title="Aumentar"
              className="flex items-center justify-center rounded border border-zinc-800 bg-zinc-950/60 px-2 py-1.5 text-zinc-400 transition hover:bg-zinc-800 hover:text-amber-400 disabled:cursor-not-allowed disabled:text-zinc-700 disabled:hover:bg-zinc-950/60"
            >
              <Plus size={12} />
            </button>
          </div>

          <p className="font-mono text-[0.6875rem] leading-relaxed text-zinc-600">
            Se guarda al instante y se aplica a toda la app. El tema se cambia en el menú de
            opciones.
          </p>
        </div>

        {/* Pie */}
        <div className="border-t border-zinc-800 px-4 py-2 text-right font-mono text-[0.625rem] tracking-widest text-zinc-600">
          ESC PARA CERRAR
        </div>
      </div>
    </div>
  );
}
