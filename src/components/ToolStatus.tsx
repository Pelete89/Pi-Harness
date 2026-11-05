import { useEffect, useState } from "react";
import { Check, Loader2, X } from "lucide-react";
import type { ToolState } from "../types";
import { toolSummary } from "../utils";

/**
 * Panel "Estado de Herramientas": muestra en tiempo real qué herramienta
 * (bash, read, edit, write, grep…) está ejecutando Pi en segundo plano,
 * con cronómetro, y el historial reciente con duración y resultado.
 */
export default function ToolStatusPanel({ tools }: { tools: ToolState[] }) {
  const running = tools.filter((t) => t.status === "running");
  const recent = [...tools].reverse().filter((t) => t.status !== "running").slice(0, 6);
  const [, setTick] = useState(0);

  // Reloj para los segundos transcurridos de las herramientas activas.
  useEffect(() => {
    if (running.length === 0) return;
    const id = setInterval(() => setTick((t) => t + 1), 500);
    return () => clearInterval(id);
  }, [running.length]);

  if (tools.length === 0) return null;

  return (
    <div className="border-t border-zinc-800 bg-zinc-950 px-4 py-2">
      <div className="mb-1 font-mono text-[10px] tracking-widest text-zinc-500">
        ESTADO DE HERRAMIENTAS
      </div>

      {running.map((t) => (
        <div
          key={t.id}
          className="flex items-center gap-2 rounded border border-amber-500/30 bg-amber-500/5 px-3 py-1.5"
        >
          <Loader2 size={13} className="shrink-0 animate-spin text-amber-400" />
          <span className="shrink-0 font-mono text-xs text-amber-400">{t.name}</span>
          <span className="min-w-0 flex-1 truncate font-mono text-xs text-zinc-400">
            {toolSummary(t.name, t.args)}
          </span>
          <span className="shrink-0 font-mono text-[10px] text-zinc-500">
            {Math.max(0, Math.round((Date.now() - t.startedAt) / 1000))}s
          </span>
        </div>
      ))}

      {recent.map((t) => (
        <div key={t.id} className="flex items-center gap-2 py-0.5 font-mono text-[11px] text-zinc-500">
          {t.status === "done" ? (
            <Check size={12} className="shrink-0 text-emerald-500" />
          ) : (
            <X size={12} className="shrink-0 text-red-500" />
          )}
          <span className="shrink-0">{t.name}</span>
          <span className="truncate opacity-70">{toolSummary(t.name, t.args)}</span>
          <span className="ml-auto shrink-0">
            {t.durationMs != null ? `${(t.durationMs / 1000).toFixed(1)}s` : ""}
          </span>
        </div>
      ))}
    </div>
  );
}
