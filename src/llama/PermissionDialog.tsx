/**
 * Diálogo de permiso de herramientas del motor llama.cpp (L6).
 *
 * Propio de este motor (D-L24), no se comparte con opencode ni con Pi. Reglas:
 * - `read`/`list`/`search` **nunca** llegan aquí: están siempre permitidas.
 * - `write`/`edit` se pueden **recordar por proyecto** (la respuesta se guarda en
 *   `config.json`); aun así se puede conceder solo esta vez.
 * - `shell` **pregunta siempre**, incluso con el resto permitido: no hay «recordar».
 *
 * El diálogo no cierra con `Esc` salvo que sea denegar: es una decisión del usuario y
 * quedarse bloqueado sin saber por qué es peor que forzar una respuesta explícita.
 */

import { useEffect, useRef } from "react";
import { AlertTriangle, Terminal } from "lucide-react";
import { canRemember } from "./lib/tools";

export interface PermissionRequest {
  /** `write`, `edit` o `shell`. */
  name: string;
  args: Record<string, unknown>;
  /** Proyecto al que se aplica (para el texto y para recordar). */
  workspace: string;
  /** `true` si es una herramienta que se puede recordar. */
  rememberable: boolean;
}

interface Props {
  request: PermissionRequest | null;
  onAnswer: (granted: boolean, remember: boolean) => void;
}

function summarize(request: PermissionRequest): string {
  const args = request.args;
  const path = typeof args.path === "string" ? args.path : "";
  const command = typeof args.command === "string" ? args.command : "";
  const oldText = typeof args.old_text === "string" ? args.old_text : "";

  if (request.name === "shell") return command;
  if (request.name === "edit") {
    return `${path}\n\n− ${oldText.split("\n").slice(0, 6).join("\n")}`;
  }
  if (typeof args.contents === "string") {
    const lines = args.contents.split("\n").length;
    return `${path} (${lines} línea(s), ${args.contents.length} caracteres)`;
  }
  return path;
}

export default function PermissionDialog({ request, onAnswer }: Props) {
  const allowRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!request) return;
    allowRef.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopImmediatePropagation();
        onAnswer(false, false);
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onAnswer, request]);

  if (!request) return null;

  const rememberable = request.rememberable && canRemember(request.name);
  const shell = request.name === "shell";
  const detail = summarize(request);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="llama-perm-title"
      className="fixed inset-0 z-[95] flex items-center justify-center bg-black/70 p-4"
      onClick={(event) => {
        if (event.target === event.currentTarget) onAnswer(false, false);
      }}
    >
      <div className="w-full max-w-lg rounded-lg border border-zinc-700 bg-zinc-950 shadow-2xl">
        <div className="flex items-start gap-2 border-b border-zinc-800 px-4 py-3">
          <AlertTriangle size={16} className="mt-[2px] shrink-0 text-amber-400" />
          <div className="min-w-0">
            <h2 id="llama-perm-title" className="font-mono text-sm uppercase tracking-wider text-zinc-100">
              permiso: {request.name}
            </h2>
            <p className="mt-1 font-mono text-[0.6875rem] text-zinc-500">
              el modelo quiere ejecutar esta herramienta en{" "}
              <span className="text-zinc-300">{request.workspace}</span>
            </p>
          </div>
        </div>

        <div className="px-4 py-3">
          <pre className="max-h-56 overflow-auto whitespace-pre-wrap rounded border border-zinc-800 bg-zinc-900/60 p-2 font-mono text-[0.6875rem] text-zinc-300">
            {detail || "(sin argumentos)"}
          </pre>

          {shell && (
            <p className="mt-2 flex items-start gap-2 font-mono text-[0.6875rem] text-amber-300/90">
              <Terminal size={12} className="mt-[2px] shrink-0" />
              Un comando de shell puede tocar cualquier cosa que permita tu usuario. Se
              pregunta siempre, también si ya permitiste escribir en este proyecto.
            </p>
          )}

          {rememberable && (
            <p className="mt-2 font-mono text-[0.6875rem] text-zinc-500">
              «Permitir siempre» se recuerda **por proyecto** y no afecta a otros proyectos.
            </p>
          )}

          <div className="mt-4 flex flex-wrap items-center justify-end gap-2 font-mono text-[0.6875rem]">
            <button
              type="button"
              onClick={() => onAnswer(false, false)}
              className="rounded border border-zinc-800 bg-zinc-900 px-2 py-1 text-zinc-300 transition hover:border-zinc-700"
            >
              DENEGAR
            </button>
            <button
              type="button"
              onClick={() => onAnswer(true, false)}
              className="rounded border border-zinc-700 bg-zinc-800 px-2 py-1 text-zinc-200 transition hover:bg-zinc-700"
            >
              PERMITIR UNA VEZ
            </button>
            {rememberable && (
              <button
                ref={allowRef}
                type="button"
                onClick={() => onAnswer(true, true)}
                className="rounded border border-amber-700/60 bg-amber-950/40 px-2 py-1 text-amber-200 transition hover:bg-amber-900/40"
              >
                PERMITIR SIEMPRE (PROYECTO)
              </button>
            )}
            {!rememberable && (
              <button
                ref={allowRef}
                type="button"
                onClick={() => onAnswer(true, false)}
                className="rounded border border-amber-700/60 bg-amber-950/40 px-2 py-1 text-amber-200 transition hover:bg-amber-900/40"
              >
                PERMITIR
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
