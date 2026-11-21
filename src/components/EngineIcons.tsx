/**
 * Logos de los motores para el conmutador de cabecera. Son marcas propias en trazo
 * (grid 24, `currentColor`) con el mismo grosor que los iconos de lucide, así toman el
 * color del botón activo o inactivo y no añaden colores de marca al tema.
 */

import type { ReactElement } from "react";
import type { Engine } from "../lib/engine";

interface Props {
  engine: Engine;
  className?: string;
}

const SVG_PROPS = {
  viewBox: "0 0 24 24",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 2,
  strokeLinecap: "round",
  strokeLinejoin: "round",
  "aria-hidden": true,
} as const;

/** Pi: la π de la app. */
function PiLogo() {
  return (
    <svg {...SVG_PROPS}>
      <path d="M4 6h16" />
      <path d="M8 6v12" />
      <path d="M16 6v10a2 2 0 0 0 2 2" />
    </svg>
  );
}

/** opencode: ventana de terminal con su prompt. */
function OpencodeLogo() {
  return (
    <svg {...SVG_PROPS}>
      <rect x="3" y="4" width="18" height="16" rx="3" />
      <path d="M7.5 9.5 10 12l-2.5 2.5" />
      <path d="M12.5 14.5h4" />
    </svg>
  );
}

/** llama.cpp: cabeza de llama de frente (orejas, cara y ojos). */
function LlamaLogo() {
  return (
    <svg {...SVG_PROPS}>
      <path d="M9 8V4" />
      <path d="M15 8V4" />
      <rect x="6" y="8" width="12" height="12" rx="4" />
      <path d="M10 13h.01" />
      <path d="M14 13h.01" />
    </svg>
  );
}

/** MLX: chip de Apple Silicon con sus patillas. */
function MlxLogo() {
  return (
    <svg {...SVG_PROPS}>
      <rect x="7" y="7" width="10" height="10" rx="2" />
      <path d="M10 3v4M14 3v4M10 17v4M14 17v4M3 10h4M3 14h4M17 10h4M17 14h4" />
    </svg>
  );
}

const LOGOS: Record<Engine, () => ReactElement> = {
  pi: PiLogo,
  opencode: OpencodeLogo,
  llama: LlamaLogo,
  mlx: MlxLogo,
};

export default function EngineIcon({ engine, className = "h-4 w-4" }: Props) {
  const Logo = LOGOS[engine];
  return (
    <span className={`inline-flex shrink-0 ${className}`}>
      <Logo />
    </span>
  );
}
