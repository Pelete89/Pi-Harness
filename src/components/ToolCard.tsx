import { useState } from "react";
import { Check, ChevronRight, FileText, Loader2, X } from "lucide-react";
import type { UiToolMessage } from "../types";
import { fullDate, hhmm, toolSummary } from "../utils";
import Highlighted from "./Highlighted";

/** Recorta a N líneas para que un resultado enorme no reviente el layout. */
const MAX_COLLAPSED_LINES = 40;

function clipLines(text: string, max: number): { body: string; cut: boolean } {
  const lines = text.split("\n");
  if (lines.length <= max) return { body: text, cut: false };
  return { body: lines.slice(0, max).join("\n"), cut: true };
}

function argsText(args: unknown): string {
  if (args == null) return "";
  if (typeof args === "string") return args;
  try {
    return JSON.stringify(args, null, 2);
  } catch {
    return String(args);
  }
}

interface Props {
  tool: UiToolMessage;
  /** Coincidencia de la búsqueda: se marca y obliga a desplegar la tarjeta. */
  highlight?: string;
  /** Abre la ruta de la herramienta en el panel de archivos (si el motor lo permite). */
  onOpenFile?: (path: string) => void;
}

/** Ruta de una herramienta (`read`/`write`/`edit`): Pi usa `path`, opencode `filePath`. */
function filePathOf(args: unknown): string | null {
  if (typeof args !== "object" || args === null) return null;
  const value = (args as Record<string, unknown>).path
    ?? (args as Record<string, unknown>).filePath
    ?? (args as Record<string, unknown>).file_path;
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

/**
 * Tarjeta de una ejecución de herramienta dentro del hilo. Cabecera siempre
 * visible (estado, nombre, resumen de argumentos, duración); args y resultado
 * se despliegan a demanda.
 */
export default function ToolCard({ tool, highlight = "", onOpenFile }: Props) {
  const [open, setOpen] = useState(false);
  // `streaming` es el estado previo a la ejecución (opencode): el modelo aún
  // está escribiendo los argumentos. Se pinta como "en curso" pero más tenue.
  const streaming = tool.status === "streaming";
  const running = tool.status === "running";
  const active = running || streaming;
  const error = tool.status === "error";

  const args = argsText(tool.args);
  // Sin resultado aún, el progreso intermedio de opencode ocupa su lugar.
  const result = tool.result ?? tool.progress ?? "";
  const clipped = clipLines(result, MAX_COLLAPSED_LINES);
  const hasBody = args.length > 0 || result.length > 0;
  // Con una coincidencia dentro, la tarjeta se abre para que se vea el texto.
  const searching = highlight.trim().length > 0;
  const expanded = searching || open;
  const summary = toolSummary(tool.name, tool.args);
  const acceptsFile = tool.name === "read" || tool.name === "write" || tool.name === "edit";
  const filePath = acceptsFile ? filePathOf(tool.args) : null;

  return (
    <div
      className={`my-1 overflow-hidden rounded border bg-zinc-900/30 ${
        error ? "border-red-500/40" : "border-zinc-800"
      }`}
    >
      <div
        className={`flex items-center gap-2 px-3 py-1.5 transition ${
          hasBody ? "hover:bg-zinc-800/30" : ""
        }`}
      >
        <button
          onClick={() => hasBody && setOpen((v) => !v)}
          className={`flex min-w-0 flex-1 items-center gap-2 text-left transition ${
            hasBody ? "hover:text-zinc-200" : "cursor-default"
          }`}
        >
        {active ? (
          <Loader2
            size={12}
            className={`shrink-0 animate-spin ${streaming ? "text-zinc-500" : "text-amber-400"}`}
          />
        ) : error ? (
          <X size={12} className="shrink-0 text-red-400" />
        ) : (
          <Check size={12} className="shrink-0 text-emerald-500" />
        )}
        <span className={`shrink-0 font-mono text-[0.75rem] tracking-wide ${
            error ? "text-red-400" : running ? "text-amber-400" : "text-zinc-300"
          }`}
        >
          <Highlighted text={tool.name || "herramienta"} query={highlight} />
        </span>
        <span className="min-w-0 flex-1 truncate font-mono text-[0.75rem] text-zinc-500">
          <Highlighted text={summary} query={highlight} />
        </span>
        {tool.durationMs != null && (
          <span className="shrink-0 font-mono text-[0.6875rem] text-zinc-600">
            {(tool.durationMs / 1000).toFixed(1)}s
          </span>
        )}
        {tool.at != null && (
          <span
            title={fullDate(tool.at)}
            className="shrink-0 font-mono text-[0.6875rem] text-zinc-600"
          >
            {hhmm(tool.at)}
          </span>
        )}
          {hasBody && (
            <ChevronRight
              size={12}
              className={`shrink-0 text-zinc-600 transition-transform ${expanded ? "rotate-90" : ""}`}
            />
          )}
        </button>
        {filePath && onOpenFile && (
          <button
            type="button"
            onClick={() => onOpenFile(filePath)}
            title={`Abrir ${filePath} en el visor de archivos`}
            aria-label={`Abrir ${filePath}`}
            className="shrink-0 rounded p-0.5 text-zinc-600 transition hover:bg-zinc-800 hover:text-amber-400"
          >
            <FileText size={11} />
          </button>
        )}
      </div>

      {expanded && hasBody && (
        <div className="space-y-2 border-t border-zinc-800/70 px-3 py-2">
          {args.length > 0 && (
            <div>
              <div className="mb-1 font-mono text-[0.6875rem] uppercase tracking-widest text-zinc-600">
                argumentos
              </div>
              <pre className="max-h-40 overflow-auto rounded bg-zinc-950/60 p-2 font-mono text-[0.75rem] leading-relaxed text-zinc-400">
                <Highlighted text={args} query={highlight} />
              </pre>
            </div>
          )}
          {result.length > 0 && (
            <div>
              <div className="mb-1 font-mono text-[0.6875rem] uppercase tracking-widest text-zinc-600">
                resultado
              </div>
              <pre
                className={`max-h-56 overflow-auto rounded bg-zinc-950/60 p-2 font-mono text-[0.75rem] leading-relaxed ${
                  error ? "text-red-300" : "text-zinc-400"
                }`}
              >
                <Highlighted text={clipped.body} query={highlight} />
              </pre>
              {(clipped.cut || tool.resultTruncated) && (
                <div className="mt-1 font-mono text-[0.6875rem] text-amber-600/80">
                  resultado recortado
                  {tool.resultTruncated ? " (en el sidecar)" : ""}
                  {clipped.cut ? ` — mostrando ${MAX_COLLAPSED_LINES} de ${result.split("\n").length} líneas` : ""}
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
