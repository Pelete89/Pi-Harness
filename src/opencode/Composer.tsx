/**
 * Compositor del shell de opencode (fase O3).
 *
 * - `Enter` envía · `Shift+Enter` salta línea · `Esc` interrumpe el turno.
 * - Entrega `STEER` (en el turno en curso) o `COLA` (para el siguiente).
 * - Los mensajes en cola se listan encima y se pueden cancelar.
 */

import { useRef, useState } from "react";
import { CornerDownLeft, Square, X } from "lucide-react";
import { READ_COLUMN } from "../utils";
import type { OcDelivery } from "./lib/prompt";

interface Props {
  /** Sin servidor o sin sesión no se puede escribir. */
  disabled: boolean;
  busy: boolean;
  delivery: OcDelivery;
  onDeliveryChange: (delivery: OcDelivery) => void;
  onSend: (text: string) => void;
  onInterrupt: () => void;
  /** Mensajes admitidos que aún no se han entregado. */
  queued: { id: string; text: string }[];
  onCancelQueued: (id: string) => void;
  notice?: string | null;
  error?: string | null;
}

export default function Composer({
  disabled,
  busy,
  delivery,
  onDeliveryChange,
  onSend,
  onInterrupt,
  queued,
  onCancelQueued,
  notice,
  error,
}: Props) {
  const [value, setValue] = useState("");
  const areaRef = useRef<HTMLTextAreaElement>(null);

  const submit = () => {
    const text = value.trim();
    if (!text || disabled) return;
    setValue("");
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
          <textarea
            ref={areaRef}
            value={value}
            onChange={(event) => setValue(event.target.value)}
            disabled={disabled}
            onKeyDown={(event) => {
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
                  : "Escribe un prompt para opencode…"
            }
            className="max-h-60 min-h-[72px] w-full resize-none rounded border border-zinc-800 bg-zinc-900 px-3 py-2.5 text-sm leading-relaxed text-zinc-200 placeholder-zinc-600 outline-none focus:border-amber-600/60 disabled:cursor-not-allowed disabled:opacity-60"
          />
        </div>

        <div className="mt-1.5 flex items-center gap-2">
          {/* Entrega: solo tiene sentido elegirla mientras hay turno en curso. */}
          <div className="flex rounded border border-zinc-800 bg-zinc-950/60 p-0.5">
            {(["steer", "queue"] as OcDelivery[]).map((option) => {
              const active = delivery === option;
              return (
                <button
                  key={option}
                  type="button"
                  onClick={() => onDeliveryChange(option)}
                  title={
                    option === "steer"
                      ? "Entregar en el turno en curso"
                      : "Dejar para el siguiente turno"
                  }
                  className={`rounded px-2 py-0.5 font-mono text-[0.625rem] uppercase tracking-widest transition ${
                    active
                      ? "bg-zinc-800 text-amber-400"
                      : "text-zinc-500 hover:text-zinc-300"
                  }`}
                >
                  {option === "steer" ? "steer" : "cola"}
                </button>
              );
            })}
          </div>

          <span className="flex items-center gap-1 font-mono text-[0.625rem] text-zinc-600">
            <CornerDownLeft size={10} /> enter · shift+enter línea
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
