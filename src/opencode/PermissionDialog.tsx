/**
 * Diálogo de permisos del motor opencode (fase O4).
 *
 * El turno está **bloqueado** esperando la respuesta: el diálogo no se puede
 * cerrar sin decidir (Esc no cancela, para no dejar la sesión colgada sin
 * querer). Tres decisiones: `once`, `always` (guarda regla del proyecto) y
 * `reject`.
 */

import { useEffect, useRef, useState } from "react";
import { AlertTriangle, ShieldCheck, ShieldX } from "lucide-react";
import type { OcPermissionDecision, OcPermissionRequest } from "./lib/permissions";

interface Props {
  request: OcPermissionRequest;
  /** Posición en la cola (1 de N). */
  position: number;
  total: number;
  busy: boolean;
  error: string | null;
  onDecide: (decision: OcPermissionDecision, message?: string) => void;
}

/** Valores de `metadata` que se muestran como texto (el resto se ignora). */
function metadataRows(metadata: Record<string, unknown> | undefined): [string, string][] {
  if (!metadata) return [];
  const rows: [string, string][] = [];
  for (const [key, value] of Object.entries(metadata)) {
    if (value == null) continue;
    if (typeof value === "string") rows.push([key, value]);
    else if (typeof value === "number" || typeof value === "boolean") rows.push([key, String(value)]);
  }
  return rows.slice(0, 8);
}

export default function PermissionDialog({ request, position, total, busy, error, onDecide }: Props) {
  const panelRef = useRef<HTMLDivElement>(null);
  const [reason, setReason] = useState("");
  const [showReason, setShowReason] = useState(false);

  // Esc no cierra: la petición sigue viva y la sesión quedaría bloqueada.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopImmediatePropagation();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);

  useEffect(() => {
    panelRef.current?.focus();
  }, []);

  const rows = metadataRows(request.metadata);
  // El servidor solo persiste la regla si manda `save` (Permission.reply
  // comprueba `request.save?.length`); sin él, «siempre» sería un «una vez».
  const canSave = Boolean(request.save && request.save.length > 0);

  return (
    <div className="fixed inset-0 z-[90] flex items-center justify-center bg-black/70 p-6 backdrop-blur-sm">
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label={`Permiso: ${request.action}`}
        tabIndex={-1}
        className="w-[min(94vw,620px)] rounded border border-amber-600/40 bg-zinc-900 shadow-2xl shadow-black/70 outline-none"
      >
        <div className="flex items-center gap-2 border-b border-zinc-800 px-4 py-2.5">
          <AlertTriangle size={14} className="shrink-0 text-amber-400" />
          <div className="min-w-0">
            <div className="truncate font-mono text-xs tracking-widest text-zinc-300">
              PERMISO<span className="text-amber-500"> // </span>
              {request.action}
            </div>
            <div className="mt-0.5 font-mono text-[0.625rem] uppercase tracking-widest text-zinc-600">
              el turno está en espera
              {total > 1 ? ` · ${position}/${total}` : ""}
            </div>
          </div>
        </div>

        <div className="space-y-3 px-4 py-3">
          {request.message && (
            <p className="text-sm leading-relaxed text-zinc-300">{request.message}</p>
          )}

          <div>
            <div className="mb-1 font-mono text-[0.625rem] uppercase tracking-widest text-zinc-600">
              recursos
            </div>
            <ul className="max-h-40 space-y-1 overflow-y-auto overscroll-contain rounded border border-zinc-800 bg-zinc-950/60 p-2">
              {request.resources.length === 0 && (
                <li className="font-mono text-[0.75rem] text-zinc-600">(sin recursos)</li>
              )}
              {request.resources.map((resource, index) => (
                <li
                  key={`${resource}-${index}`}
                  className="break-all font-mono text-[0.75rem] text-zinc-300"
                >
                  {resource}
                </li>
              ))}
            </ul>
          </div>

          {rows.length > 0 && (
            <dl className="grid grid-cols-[7rem_1fr] gap-x-3 gap-y-0.5 font-mono text-[0.75rem]">
              {rows.map(([key, value]) => (
                <div key={key} className="contents">
                  <dt className="truncate text-zinc-600">{key}</dt>
                  <dd className="break-all text-zinc-300">{value}</dd>
                </div>
              ))}
            </dl>
          )}

          {canSave ? (
            <p className="font-mono text-[0.6875rem] text-zinc-500">
              «Permitir siempre» guardará la regla para: {(request.save ?? []).join(", ")}
            </p>
          ) : (
            <p className="font-mono text-[0.6875rem] text-zinc-600">
              Este permiso no se puede guardar: solo se puede conceder una vez.
            </p>
          )}

          {showReason && (
            <input
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              placeholder="motivo del rechazo (opcional)"
              className="w-full rounded border border-zinc-800 bg-zinc-950/60 px-2 py-1.5 font-mono text-[0.75rem] text-zinc-200 outline-none placeholder:text-zinc-600 focus:border-amber-600/50"
            />
          )}

          {error && (
            <p className="rounded border border-red-500/40 bg-red-500/5 px-2 py-1.5 font-mono text-[0.75rem] text-red-300">
              {error}
            </p>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2 border-t border-zinc-800 px-4 py-2.5">
          <button
            type="button"
            disabled={busy}
            onClick={() => onDecide("once")}
            className="flex items-center gap-1.5 rounded border border-emerald-600/50 bg-emerald-500/10 px-3 py-1.5 font-mono text-[0.6875rem] uppercase tracking-[0.2em] text-emerald-300 transition hover:bg-emerald-500/20 disabled:opacity-40"
          >
            <ShieldCheck size={12} /> permitir una vez
          </button>
          {canSave && (
            <button
              type="button"
              disabled={busy}
              onClick={() => onDecide("always")}
              className="flex items-center gap-1.5 rounded border border-zinc-700 px-3 py-1.5 font-mono text-[0.6875rem] uppercase tracking-[0.2em] text-zinc-300 transition hover:border-amber-600/50 hover:text-amber-300 disabled:opacity-40"
            >
              <ShieldCheck size={12} /> permitir siempre
            </button>
          )}
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              if (!showReason) {
                setShowReason(true);
                return;
              }
              onDecide("reject", reason.trim() || undefined);
            }}
            className="ml-auto flex items-center gap-1.5 rounded border border-red-500/40 px-3 py-1.5 font-mono text-[0.6875rem] uppercase tracking-[0.2em] text-red-300 transition hover:bg-red-500/10 disabled:opacity-40"
          >
            <ShieldX size={12} /> {showReason ? "confirmar rechazo" : "rechazar"}
          </button>
        </div>
      </div>
    </div>
  );
}
