/**
 * Reglas de permiso guardadas (`always`) del proyecto, con borrado (fase O4).
 *
 * En el plan original esto vivía en una pestaña de Ajustes; el shell de
 * opencode todavía no tiene Ajustes (O7), así que por ahora es un panel propio
 * que abre el botón de escudo de la cabecera.
 */

import { useEffect } from "react";
import { Shield, Trash2, X } from "lucide-react";
import { ago } from "./lib/format";
import type { OcSavedRule } from "./lib/permissions";

interface Props {
  rules: OcSavedRule[];
  loading: boolean;
  error: string | null;
  onDelete: (rule: OcSavedRule) => void;
  onClose: () => void;
}

export default function PermissionsPanel({ rules, loading, error, onDelete, onClose }: Props) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopImmediatePropagation();
      onClose();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose]);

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
        aria-label="Reglas de permiso guardadas"
        onMouseDown={(e) => e.stopPropagation()}
        className="w-[min(94vw,640px)] rounded border border-zinc-700 bg-zinc-900 shadow-2xl shadow-black/70"
      >
        <div className="flex items-center gap-2 border-b border-zinc-800 px-4 py-2.5">
          <Shield size={14} className="shrink-0 text-amber-400" />
          <div className="min-w-0">
            <div className="truncate font-mono text-xs tracking-widest text-zinc-300">
              PERMISOS<span className="text-amber-500"> // </span>GUARDADOS
            </div>
            <div className="mt-0.5 font-mono text-[0.625rem] uppercase tracking-widest text-zinc-600">
              reglas del proyecto · «permitir siempre»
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

        <div className="max-h-[50vh] overflow-y-auto overscroll-contain px-4 py-3">
          {loading && <p className="font-mono text-[0.75rem] text-zinc-500">cargando…</p>}
          {!loading && rules.length === 0 && (
            <p className="font-mono text-[0.75rem] text-zinc-500">
              No hay reglas guardadas en este proyecto.
            </p>
          )}
          <ul className="space-y-1">
            {rules.map((rule) => (
              <li
                key={rule.id}
                className="flex items-center gap-2 rounded border border-zinc-800 bg-zinc-950/40 px-2 py-1.5"
              >
                <span className="shrink-0 font-mono text-[0.6875rem] text-amber-400/80">
                  {rule.action}
                </span>
                <span className="min-w-0 flex-1 break-all font-mono text-[0.6875rem] text-zinc-300">
                  {rule.resource}
                </span>
                <span className="shrink-0 font-mono text-[0.625rem] text-zinc-600">
                  {ago(rule.time.updated)}
                </span>
                <button
                  type="button"
                  onClick={() => onDelete(rule)}
                  title="Borrar regla"
                  className="shrink-0 rounded p-1 text-zinc-500 transition hover:bg-zinc-800 hover:text-red-400"
                >
                  <Trash2 size={12} />
                </button>
              </li>
            ))}
          </ul>
          {error && (
            <p className="mt-2 rounded border border-red-500/40 bg-red-500/5 px-2 py-1.5 font-mono text-[0.75rem] text-red-300">
              {error}
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
