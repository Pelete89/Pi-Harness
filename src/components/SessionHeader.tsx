/**
 * Cabecera de sesión COMPARTIDA por los tres motores (Pi, opencode y llama.cpp).
 *
 * Va encima del chat, con borde inferior, y concentra los tres paneles de
 * trabajo: **archivos**, **cambios** y **terminal**. Antes estaban repartidos
 * (opencode aquí, Pi dentro del cuadro del prompt), así que cambiar de motor
 * movía los botones de sitio. El componente es el mismo y solo cambian los
 * datos que se le pasan; la ficha de sesión (`info`) NO va aquí: cada motor la
 * abre desde su compositor, y en ese sitio también coincide.
 *
 * La fila usa `READ_COLUMN` (el mismo ancho que el chat y el compositor) para
 * que los botones queden alineados con el contenido, no con la ventana.
 */

import type { ReactNode } from "react";
import { FileDiff, FileText, TerminalSquare } from "lucide-react";
import { READ_COLUMN, shortPath } from "../utils";

interface Props {
  /** Nombre visible de la sesión (truncado si no cabe). */
  sessionName: string;
  /** Modelo de la sesión como `provider/id`. */
  modelKey: string | null;
  /** Directorio del proyecto (se abrevia con `shortPath`). */
  projectPath: string;
  /** Home del usuario, para abreviar la ruta. */
  home: string | null;
  /** Panel de archivos: estado y conmutador. Sin handler, el botón no se pinta. */
  filesOpen?: boolean;
  /** Deshabilita el botón mientras el motor aún no sabe el directorio. */
  filesDisabled?: boolean;
  onToggleFiles?: () => void;
  /** Panel de cambios (git). */
  onShowDiff?: () => void;
  /** Terminal: estado y conmutador. */
  terminalOpen?: boolean;
  onToggleTerminal?: () => void;
  /**
   * Chip del motor (p. ej. `motor: llama.cpp · Vulkan0 · Qwen3.5-4B`), D-L17.
   *
   * Va aquí y no en cada shell para que cambiar de motor no mueva el dato de sitio.
   * Un motor sin paneles (llama.cpp) pasa solo `chip` y no pinta botones.
   */
  chip?: ReactNode;
}

const BUTTON =
  "flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 font-mono text-[0.6875rem] transition hover:bg-zinc-900 disabled:cursor-default disabled:opacity-40";

/** Clase del botón según su panel esté abierto (ámbar) o cerrado. */
const tone = (open: boolean): string =>
  open ? "text-amber-400" : "text-zinc-500 hover:text-amber-400";

export default function SessionHeader({
  sessionName,
  modelKey,
  projectPath,
  home,
  filesOpen = false,
  filesDisabled = false,
  onToggleFiles,
  onShowDiff,
  terminalOpen = false,
  onToggleTerminal,
  chip,
}: Props) {
  return (
    <div className="shrink-0 border-b border-zinc-800 px-4 py-2.5">
      <div className={`mx-auto flex w-full items-baseline gap-3 ${READ_COLUMN}`}>
        <h1 title={sessionName} className="min-w-0 truncate text-sm text-zinc-100">
          {sessionName}
        </h1>
        <span className="shrink-0 font-mono text-[0.6875rem] text-zinc-600">
          {modelKey ?? "sin modelo"}
        </span>
        {chip}
        {onToggleFiles && (
        <button
          type="button"
          onClick={onToggleFiles}
          disabled={filesDisabled}
          title={
            filesDisabled
              ? "Esperando al directorio de la sesión…"
              : filesOpen
                ? "Cerrar el panel de archivos"
                : "Ver los archivos del proyecto"
          }
          aria-label="Archivos"
          aria-expanded={filesOpen}
          className={`ml-auto ${BUTTON} ${tone(filesOpen)}`}
        >
          <FileText size={11} /> archivos
        </button>
        )}
        {onShowDiff && (
        <button
          type="button"
          onClick={onShowDiff}
          title="Ver los cambios del proyecto (git)"
          aria-label="Cambios"
          className={`${BUTTON} text-zinc-500 hover:text-amber-400`}
        >
          <FileDiff size={11} /> cambios
        </button>
        )}
        {onToggleTerminal && (
        <button
          type="button"
          onClick={onToggleTerminal}
          title={terminalOpen ? "Cerrar la terminal" : "Abrir la terminal del proyecto"}
          aria-label="Terminal"
          aria-expanded={terminalOpen}
          className={`${BUTTON} ${tone(terminalOpen)}`}
        >
          <TerminalSquare size={11} /> terminal
        </button>
        )}
        <span
          title={projectPath}
          className="hidden shrink-0 font-mono text-[0.6875rem] text-zinc-600 2xl:inline"
        >
          {shortPath(projectPath, home)}
        </span>
      </div>
    </div>
  );
}
