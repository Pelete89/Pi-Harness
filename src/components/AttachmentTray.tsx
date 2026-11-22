import { Paperclip, X } from "lucide-react";
import type { UiAttachment } from "../types";
import { fmtSize, nameFromPath } from "../lib/attachments";

/**
 * Bandeja de adjuntos: fila de chips **dentro del recuadro del compositor**, encima
 * del textarea (Fase 1, paso 5 de `docs/plan-adjuntos.md`).
 *
 * Las imágenes salen como miniatura (`data:` URL, `csp: null`); el resto como chip
 * de referencia con nombre y tamaño. Es presentacional: el estado vive en cada shell.
 */
interface Props {
  items: UiAttachment[];
  onRemove: (index: number) => void;
  onClear: () => void;
  /** Abre la ruta en el visor de archivos (los shells que lo tienen). */
  onOpenFile?: (path: string) => void;
}

export default function AttachmentTray({ items, onRemove, onClear, onOpenFile }: Props) {
  if (!items.length) return null;

  return (
    <div className="mb-2 flex flex-wrap items-center gap-2">
      {items.map((a, index) => {
        const name = a.name || nameFromPath(a.path ?? "");
        const open = a.path && onOpenFile ? () => onOpenFile(a.path as string) : undefined;

        if (a.kind === "image") {
          return (
            <div
              key={`${a.path ?? a.name}-${index}`}
              title={a.path ? `${a.path} · ${fmtSize(a.size ?? 0)}` : `${name} · ${a.mime}`}
              className="group relative"
            >
              <button
                type="button"
                onClick={open}
                className={`block h-14 w-14 overflow-hidden rounded border border-zinc-700 bg-zinc-900 ${
                  open ? "cursor-pointer hover:border-amber-500/60" : "cursor-default"
                }`}
              >
                <img src={a.dataUrl} alt={name} className="h-full w-full object-cover" />
              </button>
              <button
                type="button"
                onClick={() => onRemove(index)}
                title="Quitar adjunto"
                className="absolute -right-1 -top-1 rounded bg-zinc-900 p-1 text-zinc-500 hover:text-amber-400"
              >
                <X size={12} />
              </button>
            </div>
          );
        }

        return (
          <div
            key={`${a.path}-${index}`}
            title={`${a.path} · ${fmtSize(a.size)}`}
            className="flex max-w-[22rem] items-center gap-2 rounded border border-zinc-700 bg-zinc-900 px-2 py-1.5"
          >
            <Paperclip size={13} className="shrink-0 text-amber-500" />
            <button
              type="button"
              onClick={open}
              className={`truncate font-mono text-[0.6875rem] text-zinc-300 ${
                open ? "cursor-pointer hover:text-amber-400" : "cursor-default"
              }`}
            >
              {name}
            </button>
            <span className="font-mono text-[0.6875rem] text-zinc-600">{fmtSize(a.size)}</span>
            <button
              type="button"
              onClick={() => onRemove(index)}
              title="Quitar adjunto"
              className="text-zinc-500 hover:text-amber-400"
            >
              <X size={13} />
            </button>
          </div>
        );
      })}

      <button
        type="button"
        onClick={onClear}
        className="font-mono text-[0.6875rem] tracking-widest text-zinc-500 hover:text-amber-400"
      >
        QUITAR TODO
      </button>
    </div>
  );
}
