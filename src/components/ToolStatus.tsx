import { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import type { ToolState } from "../types";
import { toolSummary } from "../utils";

/**
 * Indicador de herramientas **en ejecución** (decisión D-4: el historial vive
 * en el hilo, como tarjetas intercaladas; aquí solo queda lo que corre ahora).
 */
export default function ToolStatusPanel({ tools }: { tools: ToolState[] }) {
  const running = tools.filter((t) => t.status === "running");
  const [, setTick] = useState(0);

  // Reloj para los segundos transcurridos de las herramientas activas.
  useEffect(() => {
    if (running.length === 0) return;
    const id = setInterval(() => setTick((t) => t + 1), 500);
    return () => clearInterval(id);
  }, [running.length]);

  if (running.length === 0) return null;

  return (
    <div className="border-t border-zinc-800 bg-zinc-950 px-4 py-2">
      <div className="mb-1 font-mono text-[0.6875rem] tracking-widest text-zinc-500">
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
          <span className="shrink-0 font-mono text-[0.6875rem] text-zinc-500">
            {Math.max(0, Math.round((Date.now() - t.startedAt) / 1000))}s
          </span>
        </div>
      ))}

    </div>
  );
}
