import { memo, useEffect, useRef, useState } from "react";
import { Brain, ChevronRight } from "lucide-react";
import Highlighted from "./Highlighted";

interface Props {
  text: string;
  /** `true` mientras el modelo sigue razonando (sin texto de respuesta todavía). */
  active?: boolean;
  /** Momento en que nació el mensaje (epoch ms): base del cronómetro. */
  startedAt?: number;
  /** Coincidencia de la búsqueda: se marca y obliga a desplegar el bloque. */
  highlight?: string;
}

function miles(n: number): string {
  return n.toLocaleString("es-ES");
}

/** `mm:ss` a partir de segundos. */
function clock(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

/**
 * Bloque de razonamiento del modelo, plegado por defecto.
 *
 * - Identidad propia (D-V6): borde punteado violeta, icono `Brain` y preview de
 *   la primera línea, para no confundirlo con una caja de herramienta.
 * - Se abre solo mientras el modelo piensa y aún no hay respuesta.
 * - Se pliega solo cuando llega el texto o termina el turno.
 * - Si el usuario lo abre o lo cierra a mano, se respeta su decisión.
 */
function ThinkingBlock({
  text,
  active = false,
  startedAt,
  highlight = "",
}: Props) {
  const [open, setOpen] = useState(active);
  const touched = useRef(false);

  // Durante una búsqueda el bloque se muestra: si no, la coincidencia quedaría oculta.
  const searching = highlight.trim().length > 0;
  const shown = searching || open;

  useEffect(() => {
    if (touched.current) return;
    setOpen(active);
  }, [active]);

  // Cronómetro solo mientras `active` (D-V6): el protocolo no reporta duración
  // final, así que al terminar desaparece; no se inventa.
  const [elapsed, setElapsed] = useState(0);
  useEffect(() => {
    if (!active) return;
    const start = startedAt ?? Date.now();
    setElapsed(0);
    const timer = window.setInterval(
      () => setElapsed(Math.max(0, Math.floor((Date.now() - start) / 1000))),
      1000,
    );
    return () => window.clearInterval(timer);
  }, [active, startedAt]);

  const chars = text.length;
  const preview = shown ? "" : (text.split("\n")[0] ?? "").slice(0, 120);

  return (
    <div className="my-2 overflow-hidden rounded-lg border border-dashed border-violet-300/40 bg-violet-300/5">
      <button
        onClick={() => {
          touched.current = true;
          setOpen((v) => !v);
        }}
        title={shown ? "Ocultar el razonamiento" : "Ver el razonamiento"}
        className="flex w-full items-center gap-1.5 px-3 py-1 text-left transition hover:bg-violet-300/5"
      >
        <ChevronRight
          size={12}
          className={`shrink-0 text-violet-300 transition-transform ${shown ? "rotate-90" : ""}`}
        />
        <Brain size={12} className="shrink-0 text-violet-300" />
        <span className="shrink-0 font-mono text-[0.6875rem] uppercase tracking-widest text-violet-300">
          Razonamiento
        </span>
        <span className="shrink-0 font-mono text-[0.6875rem] text-zinc-600">{miles(chars)} car.</span>
        {active && (
          <>
            <span className="h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-violet-300" />
            <span className="shrink-0 font-mono text-[0.6875rem] text-violet-300">pensando…</span>
            <span className="shrink-0 font-mono text-[0.6875rem] text-zinc-600">{clock(elapsed)}</span>
          </>
        )}
        {!shown && preview && (
          <span className="min-w-0 flex-1 truncate font-mono text-[0.6875rem] italic text-zinc-500">
            {preview}
          </span>
        )}
      </button>

      {shown && (
        <div className="max-h-72 overflow-y-auto border-t border-violet-300/30 px-3 py-2">
          <p className="whitespace-pre-wrap text-sm leading-relaxed italic text-zinc-400">
            <Highlighted text={text} query={highlight} />
            {active && <span className="cursor-blink" />}
          </p>
        </div>
      )}
    </div>
  );
}

export default memo(ThinkingBlock);
