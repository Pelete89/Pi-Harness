/**
 * Diálogo de actualización compartido (docs/plan-actualizaciones.md, A2.2).
 *
 * Se monta una sola vez en `main.tsx`, así lo cubre para los cuatro motores
 * (llama y mlx no tienen menú ⋮). Lee el store de `lib/updater.ts` con
 * `useSyncExternalStore`: sin props y sin prop drilling.
 *
 * Modos: actualización disponible (notas + instalar), descarga (progreso),
 * instalación, error (reintentar) y «ya tienes la última versión».
 */

import { useEffect, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { ArrowUpCircle, Check, AlertTriangle, Loader2 } from "lucide-react";
import { getVersion } from "@tauri-apps/api/app";
import {
  dismissUpdate,
  getUpdateState,
  installUpdate,
  checkNow,
  subscribeUpdate,
} from "../lib/updater";

/** MB con 1 decimal; `—` si falta el dato. */
function mb(bytes: number | undefined): string {
  return bytes === undefined ? "—" : `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export default function UpdateDialog() {
  const state = useSyncExternalStore(subscribeUpdate, getUpdateState);
  const [current, setCurrent] = useState<string>("");

  // Versión instalada, para el encabezado y el modo «al día».
  useEffect(() => {
    if (!state.open) return;
    getVersion()
      .then(setCurrent)
      .catch(() => setCurrent(""));
  }, [state.open]);

  // Esc cierra el diálogo (como el resto de modales), salvo mientras instala.
  useEffect(() => {
    if (!state.open) return;
    const busy = state.status === "downloading" || state.status === "installing";
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || busy) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      dismissUpdate();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [state.open, state.status]);

  if (!state.open) return null;

  const busy = state.status === "downloading" || state.status === "installing";
  const percent =
    state.status === "downloading" && state.total
      ? Math.min(100, Math.round(((state.downloaded ?? 0) / state.total) * 100))
      : null;

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Actualización"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !busy) dismissUpdate();
      }}
      className="fixed inset-0 z-[85] grid place-items-center bg-black/60 p-6 backdrop-blur-sm"
    >
      <div className="w-full max-w-md overflow-hidden rounded border border-zinc-700 bg-zinc-950 shadow-2xl shadow-black/70">
        <div className="flex items-start gap-2.5 border-b border-zinc-800 px-4 py-3">
          {state.status === "error" ? (
            <AlertTriangle size={15} className="mt-0.5 shrink-0 text-red-400" />
          ) : state.status === "uptodate" ? (
            <Check size={15} className="mt-0.5 shrink-0 text-emerald-400" />
          ) : busy ? (
            <Loader2 size={15} className="mt-0.5 shrink-0 animate-spin text-amber-400" />
          ) : (
            <ArrowUpCircle size={15} className="mt-0.5 shrink-0 text-amber-400" />
          )}
          <div className="min-w-0">
            <div className="font-mono text-[0.75rem] uppercase tracking-widest text-zinc-200">
              {state.status === "error"
                ? "Error de actualización"
                : state.status === "uptodate"
                  ? "Sin actualizaciones"
                  : state.status === "available"
                    ? "Actualización disponible"
                    : state.status === "downloading"
                      ? "Descargando"
                      : "Instalando"}
            </div>
            {state.status === "available" && (
              <div className="mt-1 text-sm leading-relaxed text-zinc-400">
                {current ? `${current} → ` : ""}
                <span className="font-mono text-amber-300">{state.version}</span>
              </div>
            )}
            {state.status === "uptodate" && (
              <div className="mt-1 text-sm leading-relaxed text-zinc-400">
                Ya tienes la última versión{current ? ` (${current})` : ""}.
              </div>
            )}
            {state.status === "error" && (
              <div className="mt-1 break-words text-sm leading-relaxed text-zinc-400">
                {state.error}
              </div>
            )}
          </div>
        </div>

        {state.status === "available" && state.notes && (
          <div className="max-h-48 overflow-y-auto overscroll-contain border-b border-zinc-800 px-4 py-3">
            <p className="whitespace-pre-wrap break-words text-sm leading-relaxed text-zinc-400">
              {state.notes}
            </p>
          </div>
        )}

        {(state.status === "downloading" || state.status === "installing") && (
          <div className="border-b border-zinc-800 px-4 py-3">
            {state.status === "downloading" ? (
              <>
                <div className="flex items-baseline justify-between font-mono text-[0.6875rem] uppercase tracking-wider text-zinc-500">
                  <span>{percent === null ? "Descargando…" : `${percent}%`}</span>
                  <span>
                    {mb(state.downloaded)}
                    {state.total ? ` / ${mb(state.total)}` : ""}
                  </span>
                </div>
                <div className="mt-2 h-1.5 overflow-hidden rounded bg-zinc-800">
                  <div
                    className="h-full bg-amber-400 transition-[width]"
                    style={{ width: percent === null ? "100%" : `${percent}%` }}
                  />
                </div>
              </>
            ) : (
              <p className="text-sm leading-relaxed text-zinc-400">
                Instalando… la app se reiniciará sola al terminar.
              </p>
            )}
          </div>
        )}

        <div className="flex flex-wrap justify-end gap-2 px-4 py-3">
          {state.status === "available" && (
            <button
              type="button"
              autoFocus
              onClick={() => void installUpdate()}
              className="rounded border border-amber-500/40 bg-amber-500/10 px-3 py-1.5 font-mono text-[0.6875rem] uppercase tracking-wider text-amber-300 transition hover:bg-amber-500/20"
            >
              Instalar y reiniciar
            </button>
          )}
          {state.status === "error" && (
            <button
              type="button"
              autoFocus
              onClick={() => checkNow()}
              className="rounded border border-amber-500/40 bg-amber-500/10 px-3 py-1.5 font-mono text-[0.6875rem] uppercase tracking-wider text-amber-300 transition hover:bg-amber-500/20"
            >
              Reintentar
            </button>
          )}
          {!busy && (
            <button
              type="button"
              onClick={() => dismissUpdate()}
              className="rounded border border-zinc-800 px-3 py-1.5 font-mono text-[0.6875rem] uppercase tracking-wider text-zinc-500 transition hover:bg-zinc-900 hover:text-zinc-300"
            >
              {state.status === "available" ? "Más tarde" : "Cerrar"}
            </button>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}
