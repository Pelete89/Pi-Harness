/**
 * Compositor del shell de opencode.
 *
 * - `Enter` envía · `Shift+Enter` salta línea · `Esc` interrumpe (o cierra la paleta).
 * - Entrega `STEER` (en el turno en curso) o `COLA` (para el siguiente).
 * - **`/`** abre la paleta de comandos y skills (V3): `↑`/`↓` mueven,
 *   `Tab`/`Enter` eligen. Elegir un comando deja `/nombre ` para escribir
 *   argumentos y ejecutarlo con `Enter`; elegir una skill la activa al momento.
 */

import { useMemo, useRef, useState } from "react";
import { CornerDownLeft, Square, X } from "lucide-react";
import { READ_COLUMN } from "../utils";
import type { OcDelivery } from "./lib/prompt";
import { filterPalette, type PaletteItem } from "./lib/commands";
import CommandPalette from "./CommandPalette";

interface Props {
  /** Sin servidor o sin sesión no se puede escribir. */
  disabled: boolean;
  busy: boolean;
  delivery: OcDelivery;
  onDeliveryChange: (delivery: OcDelivery) => void;
  onSend: (text: string) => void;
  onInterrupt: () => void;
  /** Comandos + skills del servidor para la paleta `/`. */
  palette: PaletteItem[];
  /** Ejecuta `/nombre argumentos`. */
  onRunCommand: (name: string, text: string) => void;
  /** Activa una skill (y, si hay texto detrás, lo envía como prompt). */
  onActivateSkill: (id: string, text?: string) => void;
  /** Ejecuta un comando de shell directo (`! comando`). */
  onShell: (command: string) => void;
  /** Mensajes admitidos que aún no se han entregado. */
  queued: { id: string; text: string }[];
  onCancelQueued: (id: string) => void;
  notice?: string | null;
  error?: string | null;
  /** Abre/cierra la ficha de la sesión (botón de la esquina del cuadro). */
  infoOpen?: boolean;
  onToggleInfo?: () => void;
}

/** `/token` sin espacio todavía → paleta abierta. */
const PALETTE_QUERY = /^\/([^\s]*)$/;
/** `/nombre resto` → comando con argumentos. */
const COMMAND_LINE = /^\/([^\s]+)(?:\s+([\s\S]*))?$/;

export default function Composer({
  disabled,
  busy,
  delivery,
  onDeliveryChange,
  onSend,
  onInterrupt,
  palette,
  onRunCommand,
  onActivateSkill,
  onShell,
  queued,
  onCancelQueued,
  notice,
  error,
  infoOpen = false,
  onToggleInfo,
}: Props) {
  const [value, setValue] = useState("");
  const [closing, setClosing] = useState(false);
  const [paletteIndex, setPaletteIndex] = useState(0);
  const areaRef = useRef<HTMLTextAreaElement>(null);

  const paletteMatch = PALETTE_QUERY.exec(value);
  const paletteOpen = Boolean(paletteMatch) && !closing;
  const items = useMemo(
    () => (paletteOpen ? filterPalette(palette, paletteMatch?.[1] ?? "") : []),
    [paletteOpen, palette, paletteMatch],
  );

  const reset = () => {
    setPaletteIndex(0);
    setClosing(false);
  };

  const pick = (item: PaletteItem) => {
    if (item.kind === "skill" && item.id) {
      setValue("");
      reset();
      onActivateSkill(item.id);
      return;
    }
    // Comando: se deja escrito para poder añadir argumentos y pulsar Enter.
    setValue(`/${item.name} `);
    setClosing(true);
    setPaletteIndex(0);
    areaRef.current?.focus();
  };

  /** Enter: ejecuta un `/comando …` o envía el texto como prompt. */
  const submit = () => {
    const text = value.trimEnd();
    if (!text || disabled) return;

    // `! comando`: shell directo, no pasa por el modelo (como en Pi).
    if (text.startsWith("!")) {
      const shellCommand = text.slice(1).trim();
      setValue("");
      reset();
      if (shellCommand) onShell(shellCommand);
      return;
    }

    const command = COMMAND_LINE.exec(text);
    if (command) {
      const [, name, rest = ""] = command;
      const item = palette.find((entry) => entry.name === name);
      if (item?.kind === "command") {
        setValue("");
        reset();
        onRunCommand(name, rest.trim());
        return;
      }
      if (item?.kind === "skill" && item.id) {
        setValue("");
        reset();
        onActivateSkill(item.id, rest.trim() || undefined);
        return;
      }
    }

    setValue("");
    reset();
    onSend(text);
  };

  return (
    <div className="bg-zinc-950 px-3 py-3">
      <div className={`mx-auto w-full ${READ_COLUMN}`}>
        {queued.length > 0 && (
          <div className="mb-1.5 space-y-1">
            {queued.map((item) => (
              <div
                key={item.id}
                className="flex items-center gap-2 rounded border border-amber-700/40 bg-amber-500/5 px-2 py-1"
              >
                <span className="shrink-0 font-mono text-[0.625rem] uppercase tracking-widest text-amber-400">
                  en cola
                </span>
                <span className="min-w-0 flex-1 truncate font-mono text-[0.6875rem] text-zinc-400">
                  {item.text}
                </span>
                <button
                  type="button"
                  onClick={() => onCancelQueued(item.id)}
                  title="Cancelar este mensaje"
                  className="shrink-0 rounded p-1 text-zinc-500 transition hover:bg-zinc-800 hover:text-red-400"
                >
                  <X size={11} />
                </button>
              </div>
            ))}
          </div>
        )}

        <div className="relative">
          {paletteOpen && (
            <CommandPalette
              items={items}
              index={Math.min(paletteIndex, Math.max(0, items.length - 1))}
              onIndex={setPaletteIndex}
              onPick={pick}
              onClose={() => {
                setClosing(true);
                areaRef.current?.focus();
              }}
            />
          )}

          <textarea
            ref={areaRef}
            value={value}
            onChange={(event) => {
              setValue(event.target.value);
              setClosing(false);
              setPaletteIndex(0);
            }}
            disabled={disabled}
            onKeyDown={(event) => {
              if (paletteOpen) {
                if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                  event.preventDefault();
                  if (items.length === 0) return;
                  const delta = event.key === "ArrowDown" ? 1 : -1;
                  setPaletteIndex((current) => (current + delta + items.length) % items.length);
                  return;
                }
                if (event.key === "Tab" || (event.key === "Enter" && !event.shiftKey)) {
                  event.preventDefault();
                  if (items[Math.min(paletteIndex, items.length - 1)]) {
                    pick(items[Math.min(paletteIndex, items.length - 1)]);
                  }
                  return;
                }
                if (event.key === "Escape") {
                  event.preventDefault();
                  setClosing(true);
                  return;
                }
              }

              if (event.key === "Enter" && !event.shiftKey) {
                event.preventDefault();
                submit();
                return;
              }
              if (event.key === "Escape" && busy) {
                event.preventDefault();
                onInterrupt();
              }
            }}
            rows={3}
            placeholder={
              disabled
                ? "Servidor no disponible…"
                : busy
                  ? delivery === "steer"
                    ? "Escribe para STEER (se entrega en el turno en curso)…"
                    : "Escribe para la COLA (siguiente turno)…"
                  : "Escribe un prompt · «/» comandos y skills · «!» shell…"
            }
            className="max-h-60 min-h-[72px] w-full resize-none rounded border border-zinc-800 bg-zinc-900 px-3 py-2.5 pr-9 text-sm leading-relaxed text-zinc-200 placeholder-zinc-600 outline-none focus:border-amber-600/60 disabled:cursor-not-allowed disabled:opacity-60"
          />

          {onToggleInfo && (
            <button
              type="button"
              onClick={onToggleInfo}
              title={infoOpen ? "Ocultar la información de la sesión" : "Ver la información de la sesión"}
              aria-expanded={infoOpen}
              className={`absolute right-2 top-2 rounded p-1 transition hover:bg-zinc-800 hover:text-amber-400 ${
                infoOpen ? "text-amber-400" : "text-zinc-500"
              }`}
            >
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <rect x="3" y="3" width="18" height="18" rx="2" />
                <path d="M15 3v18" />
              </svg>
            </button>
          )}
        </div>

        <div className="mt-1.5 flex items-center gap-2">
          <div className="flex rounded border border-zinc-800 bg-zinc-950/60 p-0.5">
            {(["steer", "queue"] as OcDelivery[]).map((option) => {
              const active = delivery === option;
              return (
                <button
                  key={option}
                  type="button"
                  onClick={() => onDeliveryChange(option)}
                  title={option === "steer" ? "Entregar en el turno en curso" : "Dejar para el siguiente turno"}
                  className={`rounded px-2 py-0.5 font-mono text-[0.625rem] uppercase tracking-widest transition ${
                    active ? "bg-zinc-800 text-amber-400" : "text-zinc-500 hover:text-zinc-300"
                  }`}
                >
                  {option === "steer" ? "steer" : "cola"}
                </button>
              );
            })}
          </div>

          <span className="flex items-center gap-1 font-mono text-[0.625rem] text-zinc-600">
            <CornerDownLeft size={10} /> enter · shift+enter línea · / comandos · ! shell
            {busy ? " · esc interrumpe" : ""}
          </span>

          <div className="ml-auto flex min-w-0 items-center gap-3 font-mono text-[0.6875rem]">
            {notice && <span className="truncate text-zinc-500">{notice}</span>}
            {error && <span className="truncate text-red-500">ERR: {error}</span>}
            {busy && (
              <button
                onClick={onInterrupt}
                className="flex shrink-0 items-center gap-1.5 rounded border border-red-500/40 bg-red-500/10 px-2.5 py-1 font-mono text-[0.6875rem] font-medium tracking-wider text-red-400 transition hover:bg-red-500/20"
              >
                <Square size={10} /> INTERRUMPIR
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
