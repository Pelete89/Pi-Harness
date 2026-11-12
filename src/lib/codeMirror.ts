/**
 * CodeMirror 6 cargado en diferido (D-V5 del plan).
 *
 * Este módulo **solo** se importa con `import()` desde `CodeEditor.tsx`, así que Vite lo
 * separa en su propio chunk: el shell de Pi y el de opencode no crecen hasta que se abre
 * el panel de archivos. Aquí viven las extensiones, los lenguajes y el montaje del editor.
 */

import { basicSetup } from "codemirror";
import { Compartment, EditorState, type Extension } from "@codemirror/state";
import { EditorView, keymap, type ViewUpdate } from "@codemirror/view";
import { indentWithTab } from "@codemirror/commands";
import { search } from "@codemirror/search";
import { StreamLanguage } from "@codemirror/language";
import { javascript } from "@codemirror/lang-javascript";
import { json } from "@codemirror/lang-json";
import { markdown } from "@codemirror/lang-markdown";
import { html } from "@codemirror/lang-html";
import { css } from "@codemirror/lang-css";
import { python } from "@codemirror/lang-python";
import { rust } from "@codemirror/lang-rust";
import { yaml } from "@codemirror/lang-yaml";
import { shell } from "@codemirror/legacy-modes/mode/shell";
import { editorTheme } from "./editorTheme";
import type { LanguageId } from "./files";

export interface MountOptions {
  doc: string;
  language: LanguageId | null;
  readOnly: boolean;
  wrap: boolean;
  onChange?: (value: string) => void;
  onSave?: () => void;
}

export interface MountedEditor {
  setWrap(wrap: boolean): void;
  setReadOnly(readOnly: boolean): void;
  requestMeasure(): void;
  focus(): void;
  destroy(): void;
  getValue(): string;
}

/** Lenguaje de CodeMirror para el id que devuelve `languageOf()`. */
function languageExtension(id: LanguageId | null): Extension {
  switch (id) {
    case "javascript":
      return javascript();
    case "jsx":
      return javascript({ jsx: true });
    case "typescript":
      return javascript({ typescript: true });
    case "tsx":
      return javascript({ typescript: true, jsx: true });
    case "json":
      return json();
    case "markdown":
      return markdown();
    case "html":
      return html();
    case "css":
      return css();
    case "python":
      return python();
    case "rust":
      return rust();
    case "yaml":
      return yaml();
    case "shell":
      return StreamLanguage.define(shell);
    default:
      return [];
  }
}

/**
 * Crea un editor en `parent` y devuelve la API que usa el componente React.
 * El `doc` inicial no se reaplica: el editor es **no controlado** (D-V5).
 */
export function mountEditor(parent: HTMLElement, options: MountOptions): MountedEditor {
  const wrapCompartment = new Compartment();
  const readOnlyCompartment = new Compartment();

  const view = new EditorView({
    parent,
    state: EditorState.create({
      doc: options.doc,
      extensions: [
        basicSetup,
        // `basicSetup` trae el keymap de búsqueda pero no el panel: `search()` lo añade.
        search({ top: true }),
        keymap.of([
          {
            key: "Mod-s",
            preventDefault: true,
            run: () => {
              options.onSave?.();
              return true;
            },
          },
          indentWithTab,
        ]),
        wrapCompartment.of(options.wrap ? EditorView.lineWrapping : []),
        readOnlyCompartment.of(
          options.readOnly
            ? [EditorState.readOnly.of(true), EditorView.editable.of(false)]
            : [],
        ),
        languageExtension(options.language),
        editorTheme,
        EditorView.updateListener.of((update: ViewUpdate) => {
          if (update.docChanged) options.onChange?.(update.state.doc.toString());
        }),
      ],
    }),
  });

  return {
    setWrap(wrap) {
      view.dispatch({
        effects: wrapCompartment.reconfigure(wrap ? EditorView.lineWrapping : []),
      });
    },
    setReadOnly(readOnly) {
      view.dispatch({
        effects: readOnlyCompartment.reconfigure(
          readOnly ? [EditorState.readOnly.of(true), EditorView.editable.of(false)] : [],
        ),
      });
    },
    requestMeasure() {
      view.requestMeasure();
    },
    focus() {
      view.focus();
    },
    destroy() {
      view.destroy();
    },
    getValue() {
      return view.state.doc.toString();
    },
  };
}
