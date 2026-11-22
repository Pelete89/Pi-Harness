import { useEffect, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import type { UnlistenFn } from "@tauri-apps/api/event";
import { inTauri } from "../lib/platform";

/**
 * Drag & drop nativo de Tauri (D-A9, Fase 4 de `docs/plan-adjuntos.md`).
 *
 * `tauri://drag-drop` entrega **rutas absolutas** en la ventana, así que el soltar
 * usa el mismo pipeline de `pi_read_attachment` que el botón ✛. No se cablea `onDrop`
 * de HTML5: con `dragDropEnabled` (por defecto true) el webview no entrega los
 * ficheros al documento.
 *
 * - El `unlisten` va en el cleanup: se monta **una vez por shell**, nunca por render
 *   (acumular suscripciones hace que el overlay parpadee en cada evento).
 * - `disabled` se usa cuando hay un modal abierto (Login/Ajustes): ni overlay ni adjuntos.
 * - Los arrastres de texto o URLs llegan sin `paths` → se ignoran.
 *
 * Devuelve `dragging` para pintar el overlay.
 */
export function useDragDropAttachments(
  onPaths: (paths: string[]) => void,
  disabled = false,
): boolean {
  const [dragging, setDragging] = useState(false);

  useEffect(() => {
    if (!inTauri()) return;
    let unlisten: UnlistenFn | null = null;
    let closed = false;

    void getCurrentWindow()
      .onDragDropEvent((event) => {
        const payload = event.payload;
        if (disabled) return;
        if (payload.type === "enter" || payload.type === "over") {
          setDragging(true);
        } else if (payload.type === "leave") {
          setDragging(false);
        } else if (payload.type === "drop") {
          setDragging(false);
          if (payload.paths.length) onPaths(payload.paths);
        }
      })
      .then((fn) => {
        // Si el shell se desmontó mientras se suscribía, cerrar ya la escucha.
        if (closed) fn();
        else unlisten = fn;
      })
      .catch(() => {
        /* sin permisos de evento o fuera de Tauri: el botón ✛ sigue funcionando */
      });

    return () => {
      closed = true;
      if (unlisten) unlisten();
      setDragging(false);
    };
  }, [onPaths, disabled]);

  return disabled ? false : dragging;
}
