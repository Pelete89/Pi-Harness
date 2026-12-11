import { useEffect, useRef, useState } from "react";
import { Layers, Loader2, RefreshCw } from "lucide-react";
import { hhmm } from "../utils";

interface Props {
  /** Proveedores únicos del catálogo actual (orden de primera aparición). */
  providers: string[];
  /** Refresca el catálogo; sin `providers` = todos los configurados (D-R6). */
  onRefresh: (providers?: string[]) => void;
  disabled: boolean;
  refreshing: boolean;
  /** Hora del último refresco, para el `title` (D-R13). */
  lastAt?: number | null;
}

/** Ancho del menú en px; debe coincidir con la clase `w-60` de la lista. */
const MENU_WIDTH = 240;

/**
 * Botón REFRESCAR con menú de proveedor (F7): el clic abre un menú con
 * «Todos los proveedores» y, debajo, los proveedores del catálogo actual para
 * un refresco puntual (D-R6: `providers` vacío = todos; con lista = solo esos).
 * Sigue el patrón de menú de `OptionsMenu` (lista `fixed`, cierra con clic
 * fuera / Escape / scroll). El botón va en la fila del selector de modelo, así
 * que el menú se abre hacia arriba cuando abajo no cabe.
 */
export default function RefreshModelsMenu({ providers, onRefresh, disabled, refreshing, lastAt }: Props) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ top?: number; bottom?: number; left: number } | null>(null);
  const btnRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  const title = refreshing
    ? "Refrescando el catálogo de modelos…"
    : `Refrescar el catálogo de modelos${lastAt ? ` · último ${hhmm(lastAt)}` : ""}`;

  const toggle = () => {
    if (open) {
      setOpen(false);
      return;
    }
    const r = btnRef.current?.getBoundingClientRect();
    if (!r) return;
    // Alinear el borde derecho del menú con el del botón, sin salir de la ventana.
    const left = Math.max(8, Math.min(r.right - MENU_WIDTH, window.innerWidth - MENU_WIDTH - 8));
    // El botón queda bajo (fila del selector de modelo): se abre hacia arriba si
    // abajo no cabe; si hay sitio, hacia abajo.
    const spaceBelow = window.innerHeight - r.bottom;
    const openUp = spaceBelow < 280;
    setPos(openUp ? { bottom: window.innerHeight - r.top + 6, left } : { top: r.bottom + 6, left });
    setOpen(true);
  };

  // Cerrar al pulsar fuera, con Escape o al hacer scroll.
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (!menuRef.current?.contains(t) && !btnRef.current?.contains(t)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    const onScroll = () => setOpen(false);
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    window.addEventListener("scroll", onScroll, true);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [open]);

  const pick = (prov?: string) => {
    setOpen(false);
    onRefresh(prov ? [prov] : undefined);
  };

  return (
    <>
      <button
        ref={btnRef}
        type="button"
        onClick={toggle}
        disabled={disabled}
        title={title}
        aria-label="Refrescar el catálogo de modelos"
        aria-haspopup="menu"
        aria-expanded={open}
        className="mt-1.5 shrink-0 rounded p-1 text-zinc-500 transition hover:bg-zinc-800 hover:text-amber-400 disabled:opacity-40 disabled:text-zinc-700"
      >
        {refreshing ? <Loader2 size={12} className="animate-spin" /> : <RefreshCw size={12} />}
      </button>

      {open && pos && (
        <div
          ref={menuRef}
          role="menu"
          style={{ top: pos.top, bottom: pos.bottom, left: pos.left, width: MENU_WIDTH }}
          className="fixed z-[70] max-h-72 overflow-y-auto rounded border border-zinc-700 bg-zinc-900 py-1 shadow-lg shadow-black/60"
        >
          <button
            type="button"
            role="menuitem"
            onClick={() => pick()}
            className="flex w-full items-center gap-2 px-2.5 py-1.5 text-left font-mono text-xs text-zinc-300 transition hover:bg-zinc-800 hover:text-amber-400"
          >
            <RefreshCw size={13} className="shrink-0 text-zinc-500" />
            <span className="truncate">Todos los proveedores</span>
          </button>

          {providers.length > 0 && (
            <>
              <div className="my-1 border-t border-zinc-800" />
              <div className="px-2.5 pb-1 font-mono text-[0.625rem] uppercase tracking-wider text-zinc-600">
                Solo este proveedor
              </div>
              {providers.map((prov) => (
                <button
                  key={prov}
                  type="button"
                  role="menuitem"
                  onClick={() => pick(prov)}
                  className="flex w-full items-center gap-2 px-2.5 py-1.5 text-left font-mono text-xs text-zinc-300 transition hover:bg-zinc-800 hover:text-amber-400"
                >
                  <Layers size={13} className="shrink-0 text-zinc-500" />
                  <span className="truncate">{prov}</span>
                </button>
              ))}
            </>
          )}
        </div>
      )}
    </>
  );
}
