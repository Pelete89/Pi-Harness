import { memo, useMemo, useState } from "react";
import { Check, ChevronRight, FileText, Loader2, X } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import type { UiToolMessage } from "../types";
import { fullDate, hhmm, toolSummary } from "../utils";
import Highlighted from "./Highlighted";
import { addedLines, diffLines, parseEditArgs, MAX_DIFF_CHARS, type DiffRow } from "../lib/editDiff";
import { toolMeta } from "../lib/toolMeta";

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

/** Primera línea del texto, para la preview de la cabecera (D-V10). */
function firstLine(text: string): string {
  return text.split("\n")[0] ?? "";
}

interface Props {
  tool: UiToolMessage;
  /** Coincidencia de la búsqueda: se marca y obliga a desplegar la tarjeta. */
  highlight?: string;
  /** Abre la ruta de la herramienta en el visor de archivos (si el motor lo permite). */
  onOpenFile?: (path: string) => void;
  /** El grupo del hilo fuerza el cuerpo abierto (resumen → detalle, B2). */
  bodyOpen?: boolean;
}

/** Ruta de una herramienta (`read`/`write`/`edit`): Pi usa `path`, opencode `filePath`. */
function filePathOf(args: unknown): string | null {
  if (typeof args !== "object" || args === null) return null;
  const value = (args as Record<string, unknown>).path
    ?? (args as Record<string, unknown>).filePath
    ?? (args as Record<string, unknown>).file_path;
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

/** Herramientas cuya ruta se puede abrir en el visor. */
function acceptsFile(name: string): boolean {
  return name === "read" || name === "write" || name === "edit";
}

/**
 * Filas del diff (B4). React puro, sin pasar por Markdown: por eso el diff no
 * suma coste de parseo al del mensaje.
 */
function DiffRows({ rows, query }: { rows: DiffRow[]; query: string }) {
  return (
    <div className="space-y-0.5">
      {rows.map((row, index) => {
        if (row.type === "gap") {
          return (
            <div key={index} className="py-0.5 font-mono text-[0.6875rem] text-zinc-600">
              … {row.lines} líneas omitidas
            </div>
          );
        }
        return (
          <div
            key={index}
            className={`flex gap-2 ${
              row.type === "add" ? "bg-emerald-500/10" : row.type === "del" ? "bg-red-500/10" : ""
            }`}
          >
            <span className="w-7 shrink-0 select-none text-right font-mono text-[0.6875rem] text-zinc-600">
              {row.newNo ?? row.oldNo ?? ""}
            </span>
            <span
              className={`min-w-0 flex-1 whitespace-pre-wrap break-all font-mono text-[0.75rem] leading-[1.4] ${
                row.type === "add"
                  ? "text-emerald-300"
                  : row.type === "del"
                    ? "text-red-400"
                    : "text-zinc-500"
              }`}
            >
              <span className="select-none">{row.type === "add" ? "+" : row.type === "del" ? "−" : " "}</span>
              <Highlighted text={row.text} query={query} />
            </span>
          </div>
        );
      })}
    </div>
  );
}

/**
 * Tarjeta de una ejecución de herramienta dentro del hilo. Cabecera siempre
 * visible (icono de categoría, estado, nombre, preview, duración); args y
 * resultado se despliegan a demanda, con diff coloreado cuando hay edición.
 */
function ToolCard({ tool, highlight = "", onOpenFile, bodyOpen = false }: Props) {
  const [open, setOpen] = useState(false);
  // `streaming` es el estado previo a la ejecución (opencode): el modelo aún
  // está escribiendo los argumentos. Se pinta como "en curso" pero más tenue.
  const streaming = tool.status === "streaming";
  const running = tool.status === "running";
  const active = running || streaming;
  const error = tool.status === "error";

  const meta = toolMeta(tool.name);
  const Icon: LucideIcon = meta.icon;
  const args = argsText(tool.args);
  // Sin resultado aún, el progreso intermedio de opencode ocupa su lugar.
  const result = tool.result ?? tool.progress ?? "";
  const clipped = clipLines(result, MAX_COLLAPSED_LINES);
  // Con una coincidencia dentro, la tarjeta se abre para que se vea el texto.
  const searching = highlight.trim().length > 0;
  const expanded = searching || open || bodyOpen;

  // El diff se calcula solo con la tarjeta abierta (D-V4): no en cada render
  // del hilo, y menos con 294 tarjetas.
  const edit = useMemo(
    () => (expanded && meta.category === "write" ? parseEditArgs(tool.args) : null),
    [expanded, meta.category, tool.args],
  );
  const segmentRows = useMemo(
    () =>
      edit
        ? edit.segments.map((segment) =>
            segment.oldText ? diffLines(segment.oldText, segment.newText) : addedLines(segment.newText),
          )
        : null,
    [edit],
  );

  const hasBody = args.length > 0 || result.length > 0 || (edit?.segments.length ?? 0) > 0;
  const preview = result ? firstLine(result) : toolSummary(tool.name, tool.args);
  const filePath = edit?.path ?? (acceptsFile(tool.name) ? filePathOf(tool.args) : null);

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
          <Icon size={12} className={`shrink-0 ${meta.color}`} />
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
          <span
            className={`shrink-0 font-mono text-[0.75rem] tracking-wide ${
              error ? "text-red-400" : running ? "text-amber-400" : "text-zinc-300"
            }`}
          >
            <Highlighted text={tool.name || "herramienta"} query={highlight} />
          </span>
          <span className="min-w-0 flex-1 truncate font-mono text-[0.75rem] text-zinc-500">
            <Highlighted text={preview} query={highlight} />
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
          {edit && segmentRows && (
            <div>
              <div className="mb-1 font-mono text-[0.6875rem] uppercase tracking-widest text-zinc-600">
                cambios{edit.path ? ` · ${edit.path}` : ""}
              </div>
              <div className="max-h-72 overflow-auto rounded bg-zinc-950/60 p-2">
                {segmentRows.map((rows, index) => (
                  <div key={index}>
                    {edit.segments.length > 1 && (
                      <div className="mb-1 font-mono text-[0.6875rem] text-zinc-600">
                        — edit {index + 1}/{edit.segments.length}
                      </div>
                    )}
                    {rows ? (
                      <DiffRows rows={rows} query={highlight} />
                    ) : (
                      <>
                        <pre className="whitespace-pre-wrap break-all font-mono text-[0.75rem] leading-[1.4] text-zinc-400">
                          <Highlighted text={edit.segments[index].newText} query={highlight} />
                        </pre>
                        <div className="mt-1 font-mono text-[0.6875rem] text-amber-600/80">
                          diff omitido (más de {MAX_DIFF_CHARS.toLocaleString("es-ES")} caracteres por lado)
                        </div>
                      </>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}
          {/* Con diff, los argumentos no se repiten: el diff ya es su representación. */}
          {args.length > 0 && !edit && (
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

export default memo(ToolCard);
