import { useEffect, useRef, useState, type ChangeEvent, type ReactNode } from "react";
import { ChevronDown, Search, X } from "lucide-react";

export interface DropdownItem {
  key: string;
  label: string;
  /** Indicador opcional a la derecha, solo en la lista. */
  hint?: ReactNode;
  /** Contenido del bocadillo que aparece al pasar el ratón por el elemento. */
  tooltip?: ReactNode;
}

interface Props {
  items: DropdownItem[];
  /** Clave del elemento activo. */
  value: string | null;
  /** Prefijo mostrado delante del elemento activo (p. ej. "thinking: "). */
  prefix?: string;
  /** Texto cuando no hay elemento activo en la lista. */
  placeholder: string;
  title: string;
  disabled: boolean;
  onChange: (key: string) => void;
  /** Hacia dónde se despliega la lista. Por defecto hacia arriba. */
  direction?: "up" | "down";
  /** Muestra una barra de búsqueda dentro de la lista para filtrar los elementos. */
  searchable?: boolean;
  /** Placeholder del campo de búsqueda. */
  searchPlaceholder?: string;
}

interface Hover {
  key: string;
  top: number;
  left: number;
}

/**
 * Desplegable propio (botón + lista). No usa `<select>` nativo porque el
 * popup de WebKitGTK no se abre de forma fiable dentro de Tauri.
 */
export default function Dropdown({
  items,
  value,
  prefix = "",
  placeholder,
  title,
  disabled,
  onChange,
  direction = "up",
  searchable = false,
  searchPlaceholder = "buscar…",
}: Props) {
  const [open, setOpen] = useState(false);
  const [hover, setHover] = useState<Hover | null>(null);
  const [search, setSearch] = useState("");
  const ref = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  const current = items.find((it) => it.key === value);
  const label = current ? `${prefix}${current.label}` : placeholder;
  const hovered = hover ? items.find((it) => it.key === hover.key) : undefined;

  // Filtrar por búsqueda (sin acentos, insensible a mayúsculas).
  const filtered = search
    ? items.filter((it) => {
        const text = it.label.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase();
        const q = search.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase();
        return text.includes(q);
      })
    : items;

  // Cerrar al pulsar fuera o con Escape.
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  // Si se deshabilita (agente ocupado), cerrar la lista.
  useEffect(() => {
    if (disabled) setOpen(false);
  }, [disabled]);

  // Al cerrar la lista, ocultar también el bocadillo y la búsqueda.
  useEffect(() => {
    if (!open) {
      setHover(null);
      setSearch("");
    }
  }, [open]);

  // Al abrir, enfocar el campo de búsqueda.
  useEffect(() => {
    if (open && searchable) searchRef.current?.focus();
  }, [open, searchable]);

  const showTooltip = (key: string, el: HTMLElement) => {
    const r = el.getBoundingClientRect();
    // Mantener el bocadillo dentro de la ventana (altura aproximada 260px).
    const top = Math.max(8, Math.min(r.top, window.innerHeight - 260));
    setHover({ key, top, left: r.right + 8 });
  };

  return (
    <div ref={ref} className="relative mt-1.5">
      <button
        type="button"
        disabled={disabled}
        onClick={() => setOpen((o) => !o)}
        title={title}
        className="flex w-full items-center justify-between gap-2 rounded border border-zinc-800 bg-zinc-900 px-2 py-1 text-left font-mono text-xs text-zinc-300 outline-none transition hover:border-zinc-700 focus:border-amber-600/60 disabled:cursor-not-allowed disabled:opacity-50"
      >
        <span className="truncate">{label}</span>
        <ChevronDown size={14} className="shrink-0 text-zinc-500" />
      </button>

      {open && (
        <>
          {searchable && (
            <div className="mx-1 mt-1 flex items-center gap-1 rounded border border-zinc-700 bg-zinc-950 px-2 py-1">
              <Search size={12} className="shrink-0 text-zinc-500" />
              <input
                ref={searchRef}
                type="text"
                value={search}
                onChange={(e: ChangeEvent<HTMLInputElement>) => setSearch(e.target.value)}
                placeholder={searchPlaceholder}
                className="w-full bg-transparent font-mono text-[0.6875rem] text-zinc-300 outline-none placeholder:text-zinc-600"
              />
              {search && (
                <button
                  onClick={() => setSearch("")}
                  className="shrink-0 text-zinc-500 transition hover:text-zinc-300"
                >
                  <X size={12} />
                </button>
              )}
            </div>
          )}
          <ul
            className={`absolute left-0 z-50 max-h-72 w-full overflow-y-auto rounded border border-zinc-700 bg-zinc-900 py-1 shadow-lg shadow-black/50 ${
              direction === "up" ? "bottom-full mb-1" : "top-full mt-1"
            }`}
            onMouseLeave={() => setHover(null)}
          >
            {filtered.length === 0 && (
              <li className="px-2 py-2 text-center font-mono text-[0.6875rem] text-zinc-600">
                Sin resultados
              </li>
            )}
            {filtered.map((it) => {
              const active = it.key === value;
              return (
                <li
                  key={it.key}
                  onMouseEnter={(e) => {
                    if (it.tooltip) showTooltip(it.key, e.currentTarget);
                    else setHover(null);
                  }}
                >
                  <button
                    type="button"
                    onClick={() => {
                      setOpen(false);
                      setHover(null);
                      if (!active) onChange(it.key);
                    }}
                    className={`flex w-full items-center justify-between gap-2 px-2 py-1.5 text-left font-mono text-xs transition hover:bg-zinc-800 ${
                      active ? "text-amber-400" : "text-zinc-300"
                    }`}
                  >
                    <span className="truncate">{it.label}</span>
                    {it.hint}
                  </button>
                </li>
              );
            })}
          </ul>
        </>
      )}

      {open && hover && hovered?.tooltip && (
        <div
          role="tooltip"
          style={{ top: hover.top, left: hover.left }}
          className="pointer-events-none fixed z-[60] w-64 rounded border border-zinc-700 bg-zinc-900 p-3 shadow-xl shadow-black/60"
        >
          {hovered.tooltip}
        </div>
      )}
    </div>
  );
}
