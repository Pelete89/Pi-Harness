/**
 * Overlay de arrastre (Fase 4 del plan de adjuntos): pantalla completa, no intercepta
 * el ratón (`pointer-events-none`) porque el evento lo entrega la ventana de Tauri,
 * no el documento. Va por encima de los modales (`z-[100]`), pero el hook no lo
 * activa cuando hay un modal abierto.
 */
interface Props {
  visible: boolean;
}

export default function DragDropOverlay({ visible }: Props) {
  if (!visible) return null;

  return (
    <div
      aria-hidden
      className="pointer-events-none fixed inset-0 z-[100] flex items-center justify-center border-2 border-dashed border-amber-500/70 bg-zinc-950/60"
    >
      <div className="font-mono text-[0.6875rem] tracking-widest text-amber-400">
        SUELTA AQUÍ ARCHIVOS O IMÁGENES
      </div>
    </div>
  );
}
