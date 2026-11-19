/**
 * Conmutador de motor (rama `opencode`), en la cabecera del sidebar.
 *
 * Control segmentado **estilo iOS**: una píldora con un pulgar que se desliza bajo
 * la opción activa. Sin bordes ni mayúsculas: etiquetas cortas, un fondo suave y una
 * sombra mínima. Cambiar de motor **para el proceso del otro** antes de recargar la
 * webview (lo hace el `onSwitch` de cada shell), porque los tres no deben convivir.
 *
 * El pulgar usa `bg-zinc-100` + `text-zinc-900`: con la escala invertida del tema
 * claro eso sigue dando contraste (pulgar blanco/texto negro en oscuro).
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

const OPTIONS: { key: Engine; label: string; title: string }[] = [
  { key: "pi", label: "pi", title: "Motor de Pi (SDK de @earendil-works/pi-coding-agent)" },
  { key: "opencode", label: "opencode", title: "Motor de opencode (servidor propio, modelos gratis incluidos)" },
  { key: "llama", label: "llama", title: "Motor de llama.cpp (inferencia local, Vulkan/ROCm/CPU)" },
];

export default function EngineSwitch({ engine, onSwitch, busy = false }: Props) {
  const index = Math.max(
    0,
    OPTIONS.findIndex((option) => option.key === engine),
  );

  return (
    <div
      role="group"
      aria-label="Motor de la aplicación"
      className="relative mt-2 grid w-fit grid-cols-3 rounded-full bg-zinc-800/60 p-[3px]"
    >
      {/* pulgar deslizante */}
      <span
        aria-hidden="true"
        className={`pointer-events-none absolute inset-y-[3px] left-[3px] w-[calc((100%-6px)/3)] rounded-full bg-zinc-100 shadow-[0_1px_3px_rgba(0,0,0,0.35)] transition-transform duration-200 ease-out ${
          busy ? "opacity-60" : ""
        }`}
        style={{ transform: `translateX(${index * 100}%)` }}
      />

      {OPTIONS.map((option) => {
        const active = option.key === engine;
        return (
          <button
            key={option.key}
            type="button"
            role="switch"
            aria-checked={active}
            disabled={busy || active}
            title={option.title}
            onClick={() => {
              if (!active) onSwitch(option.key);
            }}
            className={`relative z-10 rounded-full px-3 py-[3px] font-mono text-[0.6875rem] leading-5 transition-colors ${
              active ? "text-zinc-900" : "text-zinc-400 hover:text-zinc-200"
            } disabled:cursor-default`}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}
