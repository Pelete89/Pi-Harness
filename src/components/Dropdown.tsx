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
  /** Borde izquierdo del bocadillo en coordenadas de viewport (px). */
  left: number;
  /** Borde superior del bocadillo (si se ancla por arriba). */
  top?: number;
  /** Distancia desde el fondo del viewport (si se ancla por abajo). */
  bottom?: number;
  /** Altura máxima disponible (px) para que el bocadillo no se salga de la ventana. */
  maxHeight: number;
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
  const btnRef = useRef<HTMLButtonElement>(null);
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

  const showTooltip = (key: string) => {
    // Posicionar el bocadillo fijo junto al botón del selector, no junto al item
    // sobre el que se pasa el ratón: así no se mueve al hacer scroll en la lista.
    const r = btnRef.current?.getBoundingClientRect();
    if (!r) return;

    // Ancho del bocadillo: w-64 = 16rem, escalado por el tamaño de fuente raíz.
    const rem = Number.parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
    const width = 16 * rem;
    const gap = 8;

    // Horizontal: a la derecha del botón; si no cabe, a la izquierda.
    const flip = r.right + width + gap > window.innerWidth;
    const left = flip ? Math.max(gap, r.left - width - gap) : r.right + gap;

    // Vertical: si el botón está en la mitad inferior de la ventana, el bocadillo
    // crece hacia ARRIBA (se ancla por su borde inferior) para que no se corte.
    const anchorBottom = r.bottom > window.innerHeight * 0.5;
    const spaceAbove = r.top - gap * 2;
    const spaceBelow = window.innerHeight - r.bottom - gap * 2;

    setHover({
      key,
      left,
      top: anchorBottom ? undefined : Math.max(gap, r.top),
      bottom: anchorBottom ? Math.max(gap, window.innerHeight - r.bottom) : undefined,
      // Altura máxima = espacio libre hacia donde crece, para que quepa entero.
      maxHeight: Math.max(120, anchorBottom ? spaceAbove : spaceBelow),
    });
  };

  // Mostrar siempre el bocadillo del modelo actual cuando el dropdown está abierto.
  useEffect(() => {
    if (open && current?.tooltip) {
      // Dos rAF: el primero pinta el dropdown, el segundo lee coordenadas.
      // Se usa setTimeout(10) como fallback por si rAF no se dispara en webview.
      const t1 = setTimeout(() => {
        requestAnimationFrame(() => showTooltip(current.key));
      }, 10);
      return () => clearTimeout(t1);
    } else if (!open) setHover(null);
  }, [open, current?.key]);

  return (
    <div ref={ref} className="relative mt-1.5">
      <button
        ref={btnRef}
        type="button"
        disabled={disabled}
        onClick={() => setOpen((o) => !o)}
        onMouseEnter={() => {
          if (current?.tooltip) showTooltip(current.key);
        }}
        onMouseLeave={() => {
          if (current?.key === hover?.key) setHover(null);
        }}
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
            onMouseLeave={() => {
              // No ocultar el bocadillo del selector al salir de la lista;
              // si el hover activo es el modelo actual, se mantiene.
              if (hover?.key === current?.key) return;
              setHover(null);
            }}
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
                  onMouseEnter={() => {
                    if (it.tooltip) showTooltip(it.key);
                    else if (it.key !== current?.key) setHover(null);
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
          style={{
            left: hover.left,
            top: hover.bottom == null ? hover.top : undefined,
            bottom: hover.bottom,
            maxHeight: hover.maxHeight,
          }}
          className="pointer-events-none fixed z-[60] w-64 overflow-y-auto rounded border border-zinc-700 bg-zinc-900 p-3 shadow-xl shadow-black/60"
        >
          {hovered.tooltip}
        </div>
      )}
    </div>
  );
}
