/**
 * Paleta de comandos y skills (fase V3 del plan v2).
 *
 * Se abre al escribir `/` al principio del compositor. Muestra comandos (`cmd`)
 * y skills (`skill`) del servidor, filtra por nombre/descripción y se maneja con
 * el teclado: `↑`/`↓` mueven, `Tab`/`Enter` eligen, `Esc` cierra.
 */

import { useEffect, useRef } from "react";
import { Terminal, Wand2 } from "lucide-react";
import type { PaletteItem } from "./lib/commands";

interface Props {
  items: PaletteItem[];
  index: number;
  onIndex: (index: number) => void;
  onPick: (item: PaletteItem) => void;
  onClose: () => void;
}

export default function CommandPalette({ items, index, onIndex, onPick, onClose }: Props) {
  const listRef = useRef<HTMLUListElement>(null);

  // Mantener visible el elemento activo al moverse con el teclado.
  useEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const active = list.children[index] as HTMLElement | undefined;
    active?.scrollIntoView({ block: "nearest" });
  }, [index]);

  if (items.length === 0) {
    return (
      <div className="absolute bottom-full left-0 z-40 mb-1 w-full rounded border border-zinc-800 bg-zinc-900 px-3 py-2 font-mono text-[0.6875rem] text-zinc-500 shadow-lg shadow-black/50">
        sin comandos ni skills que coincidan · Esc para cerrar
      </div>
    );
  }

  return (
    <div className="absolute bottom-full left-0 z-40 mb-1 w-full overflow-hidden rounded border border-zinc-700 bg-zinc-900 shadow-lg shadow-black/60">
      <div className="flex items-center justify-between border-b border-zinc-800 px-2.5 py-1 font-mono text-[0.625rem] uppercase tracking-widest text-zinc-600">
        <span>comandos y skills</span>
        <button type="button" onClick={onClose} className="text-zinc-600 transition hover:text-zinc-300">
          esc
        </button>
      </div>
      <ul ref={listRef} className="max-h-64 overflow-y-auto overscroll-contain py-0.5">
        {items.map((item, position) => {
          const active = position === index;
          return (
            <li key={`${item.kind}:${item.name}`}>
              <button
                type="button"
                onMouseEnter={() => onIndex(position)}
                onClick={() => onPick(item)}
                className={`flex w-full items-center gap-2 px-2.5 py-1.5 text-left transition ${
                  active ? "bg-zinc-800" : "hover:bg-zinc-800/60"
                }`}
              >
                <span className={`shrink-0 ${item.kind === "skill" ? "text-sky-400" : "text-amber-400"}`}>
                  {item.kind === "skill" ? <Wand2 size={12} /> : <Terminal size={12} />}
                </span>
                <span className="min-w-0 flex-1">
                  <span className={`block truncate font-mono text-[0.75rem] ${active ? "text-zinc-100" : "text-zinc-300"}`}>
                    {item.name}
                  </span>
                  {item.description && (
                    <span className="block truncate font-mono text-[0.625rem] text-zinc-600">
                      {item.description}
                    </span>
                  )}
                </span>
                <span className="shrink-0 font-mono text-[0.5625rem] uppercase tracking-widest text-zinc-700">
                  {item.kind === "skill" ? "skill" : "cmd"}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
