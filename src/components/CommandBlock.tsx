import { useState } from "react";
import { Check, ChevronRight, Loader2, X } from "lucide-react";
import type { UiCommandMessage } from "../types";
import { fullDate, hhmm } from "../utils";
import Highlighted from "./Highlighted";

/** Recorta a N líneas un preview colapsado para que una salida enorme no el layout. */
const MAX_PREVIEW_LINES = 20;

function clipLines(text: string, max: number): { body: string; cut: boolean } {
  const lines = text.split("\n");
  if (lines.length <= max) return { body: text, cut: false };
  return { body: lines.slice(0, max).join("\n"), cut: true };
}

interface Props {
  command: UiCommandMessage;
  /** Coincidencia de la búsqueda: se marca y obliga a desplegar el bloque. */
  highlight?: string;
}

/**
 * Bloque de una ejecución de comando directo (`! comando`) dentro del hilo.
 * Cabecera siempre visible (estado, comando, código de salida); la salida se
 * despliega a demanda. Estilo acorde al de las tarjetas de herramienta.
 */
export default function CommandBlock({ command, highlight = "" }: Props) {
  const [open, setOpen] = useState(false);
  const running = command.status === "running";
  const done = command.status === "done";
  const error = command.status === "error";

  const output = command.output ?? "";
  const hasOutput = output.length > 0;
  const searching = highlight.trim().length > 0;
  const expanded = searching || open;
  const { body: preview, cut } = clipLines(output, MAX_PREVIEW_LINES);

  return (
    <div
      className={`my-1 overflow-hidden rounded border bg-zinc-900/30 ${
        error ? "border-red-500/40" : "border-zinc-800"
      }`}
    >
      <button
        onClick={() => hasOutput && setOpen((v) => !v)}
        className={`flex w-full items-center gap-2 px-3 py-1.5 text-left transition ${
          hasOutput ? "hover:bg-zinc-800/40" : "cursor-default"
        }`}
      >
        {running ? (
          <Loader2 size={12} className="shrink-0 animate-spin text-amber-400" />
        ) : error ? (
          <X size={12} className="shrink-0 text-red-400" />
        ) : (
          <Check size={12} className="shrink-0 text-emerald-500" />
        )}
        <span className="shrink-0 font-mono text-[0.6875rem] uppercase tracking-widest text-zinc-600">
          shell
        </span>
        <span className="min-w-0 flex-1 truncate font-mono text-[0.75rem] text-zinc-300">
          <Highlighted text={`> ${command.command}`} query={highlight} />
        </span>
        {running && (
          <span className="shrink-0 font-mono text-[0.6875rem] tracking-normal text-zinc-600">
            ejecutando…
          </span>
        )}
        {done && command.exitCode === 0 && (
          <span className="shrink-0 font-mono text-[0.6875rem] text-emerald-500">
            exit {command.exitCode}
          </span>
        )}
        {error && (
          <span className="shrink-0 font-mono text-[0.6875rem] text-red-400">
            {command.cancelled ? "cancelado" : `exit ${command.exitCode ?? "?"}`}
          </span>
        )}
        {command.at != null && (
          <span
            title={fullDate(command.at)}
            className="shrink-0 font-mono text-[0.6875rem] text-zinc-600"
          >
            {hhmm(command.at)}
          </span>
        )}
        {hasOutput && (
          <ChevronRight
            size={12}
            className={`shrink-0 text-zinc-600 transition-transform ${expanded ? "rotate-90" : ""}`}
          />
        )}
      </button>

      {expanded && hasOutput && (
        <div className="border-t border-zinc-800/70 px-3 py-2">
          <pre className="max-h-80 overflow-auto rounded bg-zinc-950/60 p-2 font-mono text-[0.75rem] leading-relaxed text-zinc-400">
            <Highlighted text={preview} query={highlight} />
          </pre>
          {cut && (
            <div className="mt-1 font-mono text-[0.6875rem] text-zinc-600">
              … salida recortada ({output.split("\n").length - MAX_PREVIEW_LINES} líneas más)
            </div>
          )}
          {command.truncated && !cut && (
            <div className="mt-1 font-mono text-[0.6875rem] text-zinc-600">
              … salida recortada
            </div>
          )}
        </div>
      )}
    </div>
  );
}
