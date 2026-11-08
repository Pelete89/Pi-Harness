/**
 * Conmutador de motor (rama `opencode`), en la cabecera del sidebar.
 *
 * Sustituye la entrada «Motor opencode» del menú `⋮`: dos botones en un control
 * segmentado, con el motor activo resaltado. Cambiar de motor **para el proceso
 * del otro** antes de recargar la webview (lo hace el `onSwitch` de cada shell),
 * porque los dos no deben convivir.
 */

import type { Engine } from "../lib/engine";

interface Props {
  /** Motor activo en este momento. */
  engine: Engine;
  /** Pide el cambio: el padre para el otro motor y recarga. */
  onSwitch: (next: Engine) => void;
  /** Mientras se apaga el otro motor. */
  busy?: boolean;
}

const LABEL: Record<Engine, string> = {
  pi: "pi",
  opencode: "opencode",
};

const TITLE: Record<Engine, string> = {
  pi: "Motor de Pi (SDK de @earendil-works/pi-coding-agent)",
  opencode: "Motor de opencode (servidor propio, modelos gratis incluidos)",
};

export default function EngineSwitch({ engine, onSwitch, busy = false }: Props) {
  return (
    <div
      role="group"
      aria-label="Motor de la aplicación"
      className="mt-2 flex items-center gap-1 rounded border border-zinc-800 bg-zinc-950/60 p-0.5"
    >
      <span className="px-1 font-mono text-[0.5625rem] uppercase tracking-widest text-zinc-600">motor</span>
      {(["pi", "opencode"] as const).map((option) => {
        const active = option === engine;
        return (
          <button
            key={option}
            type="button"
            role="switch"
            aria-checked={active}
            disabled={busy || active}
            title={TITLE[option]}
            onClick={() => {
              if (!active) onSwitch(option);
            }}
            className={`flex-1 rounded px-1.5 py-1 font-mono text-[0.625rem] uppercase tracking-widest transition ${
              active
                ? "bg-amber-500/15 text-amber-300 ring-1 ring-inset ring-amber-500/40"
                : "text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200"
            } disabled:cursor-default`}
          >
            {LABEL[option]}
          </button>
        );
      })}
    </div>
  );
}
