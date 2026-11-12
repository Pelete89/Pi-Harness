/**
 * Envoltorio React de CodeMirror (F1 del plan de archivos).
 *
 * El editor real se carga con `import()` dinámico dentro de un efecto: hasta que no se
 * abre un archivo no se descarga el chunk de CodeMirror. El componente es **no controlado**
 * (el `doc` solo se usa al montar); para recargar un archivo, `FilesPanel` cambia la `key`
 * y el editor se remonta.
 */

import { useEffect, useRef, useState } from "react";
import { Loader2 } from "lucide-react";
import type { MountedEditor } from "../lib/codeMirror";
import type { LanguageId } from "../lib/files";

interface Props {
  /** Documento inicial; solo se lee al montar. */
  doc: string;
  language: LanguageId | null;
  readOnly: boolean;
  wrap: boolean;
  /** La pestaña está activa (aunque el panel esté cerrado). */
  active: boolean;
  /** El panel está abierto (para medir al volver a mostrarlo). */
  visible: boolean;
  onChange?: (value: string) => void;
  onSave?: () => void;
}

export default function CodeEditor({
  doc,
  language,
  readOnly,
  wrap,
  active,
  visible,
  onChange,
  onSave,
}: Props) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const editorRef = useRef<MountedEditor | null>(null);
  const onChangeRef = useRef(onChange);
  const onSaveRef = useRef(onSave);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Las callbacks cambian en cada render; el editor se monta una vez y lee la ref.
  useEffect(() => {
    onChangeRef.current = onChange;
  }, [onChange]);
  useEffect(() => {
    onSaveRef.current = onSave;
  }, [onSave]);

  useEffect(() => {
    let cancelled = false;
    let mounted: MountedEditor | null = null;

    void import("../lib/codeMirror")
      .then(({ mountEditor }) => {
        if (cancelled || !hostRef.current) return;
        mounted = mountEditor(hostRef.current, {
          doc,
          language,
          readOnly,
          wrap,
          onChange: (value) => onChangeRef.current?.(value),
          onSave: () => onSaveRef.current?.(),
        });
        editorRef.current = mounted;
        setReady(true);
      })
      .catch((cause) => {
        if (!cancelled) setError(String((cause as Error)?.message ?? cause));
      });

    return () => {
      cancelled = true;
      mounted?.destroy();
      editorRef.current = null;
    };
    // A propósito: el editor es no controlado. `doc`, `language`, `readOnly` y `wrap`
    // solo se aplican al montar; una recarga remonta el componente desde FilesPanel.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    editorRef.current?.setWrap(wrap);
  }, [wrap]);

  useEffect(() => {
    editorRef.current?.setReadOnly(readOnly);
  }, [readOnly]);

  // Un contenedor `hidden` mide 0; al mostrarlo hay que pedir a CodeMirror que recalcule.
  useEffect(() => {
    if (ready && active && visible) editorRef.current?.requestMeasure();
  }, [ready, active, visible]);

  return (
    <div className="relative h-full min-h-0">
      <div ref={hostRef} className="h-full" />
      {!ready && !error && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center gap-2 font-mono text-[0.6875rem] uppercase tracking-widest text-zinc-600">
          <Loader2 size={12} className="animate-spin" />
          cargando editor…
        </div>
      )}
      {error && (
        <div className="absolute inset-0 grid place-items-center px-6 text-center font-mono text-[0.6875rem] text-red-400">
          no se pudo cargar el editor: {error}
        </div>
      )}
    </div>
  );
}
