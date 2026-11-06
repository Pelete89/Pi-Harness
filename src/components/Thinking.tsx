import { useEffect, useRef, useState } from "react";
import { ChevronRight } from "lucide-react";
import Highlighted from "./Highlighted";

interface Props {
  text: string;
  /** `true` mientras el modelo sigue razonando (sin texto de respuesta todavía). */
  active?: boolean;
  /** Coincidencia de la búsqueda: se marca y obliga a desplegar el bloque. */
  highlight?: string;
}

function miles(n: number): string {
  return n.toLocaleString("es-ES");
}

/**
 * Bloque de razonamiento del modelo, plegado por defecto.
 *
 * - Se abre solo mientras el modelo piensa y aún no hay respuesta.
 * - Se pliega solo cuando llega el texto o termina el turno.
 * - Si el usuario lo abre o lo cierra a mano, se respeta su decisión.
 */
export default function ThinkingBlock({ text, active = false, highlight = "" }: Props) {
  const [open, setOpen] = useState(active);
  const touched = useRef(false);

  // Durante una búsqueda el bloque se muestra: si no, la coincidencia quedaría oculta.
  const searching = highlight.trim().length > 0;
  const shown = searching || open;

  useEffect(() => {
    if (touched.current) return;
    setOpen(active);
  }, [active]);

  const chars = text.length;

  return (
    <div className="my-2 overflow-hidden rounded border border-zinc-800 bg-zinc-900/40">
      <button
        onClick={() => {
          touched.current = true;
          setOpen((v) => !v);
        }}
        title={shown ? "Ocultar el razonamiento" : "Ver el razonamiento"}
        className="flex w-full items-center gap-1.5 px-3 py-1 text-left transition hover:bg-zinc-800/40"
      >
        <ChevronRight
          size={12}
          className={`shrink-0 text-zinc-500 transition-transform ${shown ? "rotate-90" : ""}`}
        />
        <span className="font-mono text-[0.6875rem] uppercase tracking-widest text-zinc-500">
          Razonamiento
        </span>
        <span className="font-mono text-[0.6875rem] text-zinc-600">{miles(chars)} car.</span>
        {active && (
          <span className="ml-1 font-mono text-[0.6875rem] text-amber-500/80">pensando…</span>
        )}
      </button>

      {shown && (
        <div className="max-h-72 overflow-y-auto border-t border-zinc-800/70 px-3 py-2">
          <p className="whitespace-pre-wrap font-mono text-[0.75rem] leading-relaxed text-zinc-400">
            <Highlighted text={text} query={highlight} />
            {active && <span className="cursor-blink" />}
          </p>
        </div>
      )}
    </div>
  );
}
