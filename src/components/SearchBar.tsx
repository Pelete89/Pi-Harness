import { useEffect, useRef } from "react";
import { ChevronDown, ChevronUp, Search, X } from "lucide-react";

interface Props {
  query: string;
  onQuery: (q: string) => void;
  /** Nº de mensajes con coincidencias. */
  count: number;
  /** Índice (0-based) del mensaje activo; -1 si no hay coincidencias. */
  index: number;
  /** Apariciones totales dentro del mensaje activo (informativo). */
  hitsInMessage: number;
  onPrev: () => void;
  onNext: () => void;
  onClose: () => void;
}

/**
 * Barra de búsqueda flotante sobre el chat, estilo navegador.
 * El salto entre coincidencias y el atajo `Ctrl+F` los lleva `Chat`.
 */
export default function SearchBar({
  query,
  onQuery,
  count,
  index,
  hitsInMessage,
  onPrev,
  onNext,
  onClose,
}: Props) {
  const inputRef = useRef<HTMLInputElement>(null);

  // Al abrirse, el foco va al campo.
  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, []);

  const empty = query.trim().length === 0;
  const none = !empty && count === 0;

  return (
    <div className="absolute right-4 top-3 z-40 flex items-center gap-1 rounded border border-zinc-700 bg-zinc-900/95 px-1.5 py-1 shadow-lg shadow-black/50 backdrop-blur">
      <Search size={13} className="shrink-0 text-zinc-500" />
      <input
        ref={inputRef}
        value={query}
        onChange={(e) => onQuery(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.preventDefault();
            onClose();
          } else if (e.key === "Enter") {
            e.preventDefault();
            if (e.shiftKey) onPrev();
            else onNext();
          }
        }}
        placeholder="Buscar en el chat…"
        spellCheck={false}
        className="w-52 bg-transparent px-1 font-mono text-xs text-zinc-200 placeholder-zinc-600 outline-none"
      />
      <span
        className={`shrink-0 px-1 font-mono text-[0.6875rem] tabular-nums ${
          none ? "text-red-400" : "text-zinc-500"
        }`}
        title={
          empty
            ? "Escribe para buscar"
            : `${hitsInMessage} aparición(es) en este mensaje · ${count} mensaje(s)`
        }
      >
        {empty ? "—" : `${index + 1}/${count}`}
      </span>
      <button
        type="button"
        onClick={onPrev}
        disabled={count === 0}
        title="Anterior (SHIFT+ENTER)"
        className="rounded p-1 text-zinc-400 transition hover:bg-zinc-800 hover:text-amber-400 disabled:cursor-not-allowed disabled:text-zinc-700"
      >
        <ChevronUp size={13} />
      </button>
      <button
        type="button"
        onClick={onNext}
        disabled={count === 0}
        title="Siguiente (ENTER)"
        className="rounded p-1 text-zinc-400 transition hover:bg-zinc-800 hover:text-amber-400 disabled:cursor-not-allowed disabled:text-zinc-700"
      >
        <ChevronDown size={13} />
      </button>
      <button
        type="button"
        onClick={onClose}
        title="Cerrar (ESC)"
        className="rounded p-1 text-zinc-400 transition hover:bg-zinc-800 hover:text-amber-400"
      >
        <X size={13} />
      </button>
    </div>
  );
}
