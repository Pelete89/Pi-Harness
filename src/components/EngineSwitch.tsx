/**
 * Conmutador de motor (rama `opencode`), en la cabecera del sidebar.
 *
 * Control segmentado **estilo iOS**: una píldora con un pulgar que se desliza bajo
 * la opción activa. Sin bordes ni mayúsculas: etiquetas cortas, un fondo suave y una
 * sombra mínima. Cambiar de motor **para el proceso del otro** antes de recargar la
 * webview (lo hace el `onSwitch` de cada shell), porque los motores no deben convivir.
 *
 * El botón `mlx` solo aparece en macOS Apple Silicon (`mlxAvailable`) o si MLX es el
 * motor activo. Con cuatro botones las etiquetas pasan a su versión corta (`opc`) para
 * caber en el ancho mínimo del sidebar (240 px).
 *
 * El pulgar usa `bg-zinc-100` + `text-zinc-900`: con la escala invertida del tema
 * claro eso sigue dando contraste (pulgar blanco/texto negro en oscuro).
 */

import { useEffect, useState } from "react";
import { mlxAvailable, type Engine } from "../lib/engine";

interface Props {
  /** Motor activo en este momento. */
  engine: Engine;
  /** Pide el cambio: el padre para el otro motor y recarga. */
  onSwitch: (next: Engine) => void;
  /** Mientras se apaga el otro motor. */
  busy?: boolean;
}

interface Option {
  key: Engine;
  label: string;
  short: string;
  title: string;
}

const OPTIONS: Option[] = [
  { key: "pi", label: "pi", short: "pi", title: "Motor de Pi (SDK de @earendil-works/pi-coding-agent)" },
  {
    key: "opencode",
    label: "opencode",
    short: "opc",
    title: "Motor de opencode (servidor propio, modelos gratis incluidos)",
  },
  { key: "llama", label: "llama", short: "llama", title: "Motor de llama.cpp (inferencia local, Vulkan/ROCm/CPU)" },
  {
    key: "mlx",
    label: "mlx",
    short: "mlx",
    title: "Motor MLX (mlx_lm.server, solo macOS Apple Silicon)",
  },
];

export default function EngineSwitch({ engine, onSwitch, busy = false }: Props) {
  const [mlxOk, setMlxOk] = useState(false);

  useEffect(() => {
    let alive = true;
    void mlxAvailable().then((ok) => {
      if (alive) setMlxOk(ok);
    });
    return () => {
      alive = false;
    };
  }, []);

  const options = OPTIONS.filter((option) => option.key !== "mlx" || mlxOk || engine === "mlx");
  const count = options.length;
  const compact = count > 3;
  const index = Math.max(
    0,
    options.findIndex((option) => option.key === engine),
  );

  return (
    <div
      role="group"
      aria-label="Motor de la aplicación"
      className="relative mt-2 grid w-fit rounded-full bg-zinc-800/60 p-[3px]"
      style={{ gridTemplateColumns: `repeat(${count}, minmax(0, 1fr))` }}
    >
      {/* pulgar deslizante */}
      <span
        aria-hidden="true"
        className={`pointer-events-none absolute inset-y-[3px] left-[3px] rounded-full bg-zinc-100 shadow-[0_1px_3px_rgba(0,0,0,0.35)] transition-transform duration-200 ease-out ${
          busy ? "opacity-60" : ""
        }`}
        style={{
          width: `calc((100% - 6px) / ${count})`,
          transform: `translateX(${index * 100}%)`,
        }}
      />

      {options.map((option) => {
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
            {compact ? option.short : option.label}
          </button>
        );
      })}
    </div>
  );
}
