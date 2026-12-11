import { memo, useState } from "react";
import { Check, ChevronRight, Loader2, Terminal, X } from "lucide-react";
import type { UiCommandMessage } from "../types";
import { fullDate, hhmm } from "../utils";
import Highlighted from "./Highlighted";

/** Recorta a N líneas un preview colapsado para que una salida enorme no rompa el layout. */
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
  /** El grupo del hilo fuerza el cuerpo abierto (B2). */
  bodyOpen?: boolean;
}

/**
 * Bloque de una ejecución de comando directo (`! comando`) dentro del hilo:
 * lectura de terminal (fondo más oscuro, prompt `$` ámbar) con el código de
 * salida **siempre visible** (D-V9).
 */
function CommandBlock({ command, highlight = "", bodyOpen = false }: Props) {
  const [open, setOpen] = useState(false);
  const running = command.status === "running";
  const done = command.status === "done";
  const error = command.status === "error";

  const output = command.output ?? "";
  const hasOutput = output.length > 0;
  const searching = highlight.trim().length > 0;
  const expanded = searching || open || bodyOpen;
  const { body: preview, cut } = clipLines(output, MAX_PREVIEW_LINES);

  // Chip de salida: el código se pinta siempre que exista, no solo con 0 (V10).
  const chip = running
    ? { text: "ejecutando…", className: "text-zinc-600" }
    : command.cancelled
      ? { text: "cancelado", className: "text-zinc-500" }
      : command.exitCode != null
        ? {
            text: `exit ${command.exitCode}`,
            className: command.exitCode === 0 ? "text-emerald-300" : "text-red-400",
          }
        : error
          ? { text: "exit ?", className: "text-red-400" }
          : null;

  return (
    <div
      className={`my-1 overflow-hidden rounded border bg-zinc-950/60 ${
        error ? "border-red-500/40" : "border-zinc-800"
      }`}
    >
      <button
        onClick={() => hasOutput && setOpen((v) => !v)}
        className={`flex w-full items-center gap-2 px-3 py-1.5 text-left transition ${
          hasOutput ? "hover:bg-zinc-800/40" : "cursor-default"
        }`}
      >
        <Terminal size={12} className="shrink-0 text-amber-400" />
        {running ? (
          <Loader2 size={12} className="shrink-0 animate-spin text-amber-400" />
        ) : error ? (
          <X size={12} className="shrink-0 text-red-400" />
        ) : done ? (
          <Check size={12} className="shrink-0 text-emerald-500" />
        ) : null}
        <span className="shrink-0 font-mono text-[0.6875rem] uppercase tracking-widest text-zinc-600">
          shell
        </span>
        <span className="min-w-0 flex-1 truncate font-mono text-[0.75rem]">
          <span className="select-none text-amber-500">$ </span>
          <Highlighted text={command.command} query={highlight} />
        </span>
        {chip && (
          <span className={`shrink-0 font-mono text-[0.6875rem] ${chip.className}`}>{chip.text}</span>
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
          <pre
            className={`max-h-80 overflow-auto rounded bg-zinc-950/60 p-2 font-mono text-[0.75rem] leading-relaxed ${
              error ? "text-red-300" : "text-zinc-400"
            }`}
          >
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

export default memo(CommandBlock);
