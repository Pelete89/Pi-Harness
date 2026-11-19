import type { SessionStatsPayload } from "../types";
import { fmtSessionCost } from "../utils";

interface Props {
  stats: SessionStatsPayload | null;
  /** Aspecto del indicador: ocupado (ámbar) / inactivo. */
  busy: boolean;
}

/** 12345 → "12.3k"; 1234567 → "1.23M". */
function fmtCount(n: number | null | undefined): string {
  if (n == null) return "—";
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(n);
}



function Dot() {
  return <span className="text-zinc-600">·</span>;
}

/**
 * Pie con los datos que el CLI de Pi muestra en su barra de estado: contexto
 * usado sobre la ventana del modelo (con barra), tokens de entrada/salida y de
 * caché, y el gasto acumulado de la sesión.
 */
export default function SessionStats({ stats, busy }: Props) {
  const usage = stats?.contextUsage ?? null;
  const tokens = stats?.tokens;
  const percent = usage?.percent ?? null;
  const ratio = percent != null ? Math.min(100, Math.max(0, percent)) : 0;

  const cacheTokens = (tokens?.cacheRead ?? 0) + (tokens?.cacheWrite ?? 0);

  return (
    <div className="mt-1.5 border-t border-zinc-800/80 pt-1.5">
      <div className="flex w-full items-center gap-2.5 overflow-hidden whitespace-nowrap font-mono text-xs text-zinc-400">
        {/* Contexto usado: barra fina + cifras, como el pie del CLI. */}
        <span className="shrink-0 text-[0.75rem] uppercase tracking-widest text-zinc-500">ctx</span>
        <span
          className="h-1.5 w-20 shrink-0 overflow-hidden rounded-full bg-zinc-800"
          title={
            usage
              ? `${usage.tokens ?? "?"} de ${usage.contextWindow} tokens (${percent ?? "?"} %)`
              : "Sin datos de contexto todavía"
          }
        >
          <span
            className={`block h-full transition-all duration-300 ${
              ratio >= 90 ? "bg-red-500" : ratio >= 70 ? "bg-amber-500" : "bg-emerald-500"
            }`}
            style={{ width: `${ratio}%` }}
          />
        </span>
        <span className="shrink-0 tabular-nums text-zinc-200">
          {usage && usage.tokens != null
            ? `${fmtCount(usage.tokens)}/${fmtCount(usage.contextWindow)} (${
                percent != null ? Math.round(percent) : "?"
              }%)`
            : usage
              ? `—/${fmtCount(usage.contextWindow)}`
              : "—"}
        </span>

        <Dot />
        <span className="shrink-0 tabular-nums" title="Tokens de entrada">
          ↑{fmtCount(tokens?.input)}
        </span>
        <span className="shrink-0 tabular-nums" title="Tokens de salida">
          ↓{fmtCount(tokens?.output)}
        </span>
        {cacheTokens > 0 && (
          <span className="shrink-0 tabular-nums" title="Lectura + escritura de caché">
            cache {fmtCount(cacheTokens)}
          </span>
        )}

        <Dot />
        <span
          className="shrink-0 text-[0.8125rem] font-semibold tabular-nums text-amber-400"
          title="Gasto acumulado de la sesión (precios del modelo)"
        >
          {fmtSessionCost(stats?.cost ?? 0)}
        </span>

        {stats?.tokPerSecond != null && (
          <>
            <Dot />
            <span
              className="shrink-0 text-[0.8125rem] font-semibold tabular-nums text-emerald-400"
              title="Tokens por segundo medidos en el último turno"
            >
              {stats.tokPerSecond.toFixed(1)} tok/s
            </span>
          </>
        )}

        <span className="ml-auto flex shrink-0 items-center gap-2.5">
          <span title="Mensajes del operador y del modelo">
            {stats ? `${stats.userMessages}+${stats.assistantMessages} msg` : "— msg"}
          </span>
          <Dot />
          <span title="Llamadas a herramientas">
            {stats ? `${stats.toolCalls} tools` : "— tools"}
          </span>
          <Dot />
          <span className={`text-[0.75rem] tracking-wider ${busy ? "text-amber-500" : "text-emerald-500"}`}>
            {busy ? "OCUPADO" : "LISTO"}
          </span>
        </span>
      </div>
    </div>
  );
}
