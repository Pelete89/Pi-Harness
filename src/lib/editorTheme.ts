/**
 * Tema de CodeMirror alineado con la UI (D-V16 del plan).
 *
 * Todos los colores usan las variables CSS de `src/index.css`, así que el tema claro/oscuro
 * cambia solo con `data-theme` y el editor no se recrea (no se pierde el historial).
 * El tamaño va en `rem` para que Ajustes → fuente escale el código como el resto.
 */

import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { EditorView } from "@codemirror/view";
import { tags } from "@lezer/highlight";

const MONO =
  'ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, "Liberation Mono", monospace';

const appTheme = EditorView.theme({
  "&": {
    height: "100%",
    color: "rgb(var(--zinc-200))",
    backgroundColor: "transparent",
    fontSize: "0.8125rem",
  },
  ".cm-scroller": {
    fontFamily: MONO,
    lineHeight: "1.6",
    overflow: "auto",
  },
  ".cm-content": {
    caretColor: "rgb(var(--amber-400))",
    padding: "0.5rem 0",
  },
  ".cm-line": {
    padding: "0 0.75rem 0 0.5rem",
  },
  ".cm-gutters": {
    backgroundColor: "transparent",
    color: "rgb(var(--zinc-600))",
    borderRight: "1px solid rgb(var(--zinc-800))",
    userSelect: "none",
  },
  ".cm-lineNumbers .cm-gutterElement": {
    padding: "0 0.5rem 0 0.75rem",
    minWidth: "2.5rem",
  },
  ".cm-activeLine": {
    backgroundColor: "rgb(var(--zinc-800) / 0.25)",
  },
  ".cm-activeLineGutter": {
    backgroundColor: "transparent",
    color: "rgb(var(--zinc-400))",
  },
  ".cm-selectionBackground, &.cm-focused .cm-selectionBackground, .cm-content ::selection": {
    backgroundColor: "rgb(var(--amber-400) / 0.22)",
  },
  ".cm-cursor, .cm-dropCursor": {
    borderLeftColor: "rgb(var(--amber-400))",
  },
  ".cm-searchMatch": {
    backgroundColor: "rgb(var(--amber-400) / 0.22)",
    outline: "1px solid rgb(var(--amber-500) / 0.5)",
  },
  ".cm-searchMatch.cm-searchMatch-selected": {
    backgroundColor: "rgb(var(--amber-400) / 0.4)",
  },
  ".cm-panels": {
    backgroundColor: "rgb(var(--zinc-900))",
    color: "rgb(var(--zinc-300))",
    borderColor: "rgb(var(--zinc-800))",
  },
  ".cm-panels.cm-panels-top": {
    borderBottom: "1px solid rgb(var(--zinc-800))",
  },
  ".cm-panels.cm-panels-bottom": {
    borderTop: "1px solid rgb(var(--zinc-800))",
  },
  ".cm-textfield": {
    backgroundColor: "rgb(var(--zinc-950))",
    color: "rgb(var(--zinc-200))",
    border: "1px solid rgb(var(--zinc-700))",
    borderRadius: "2px",
    padding: "2px 6px",
  },
  ".cm-button": {
    backgroundImage: "none",
    backgroundColor: "rgb(var(--zinc-800))",
    color: "rgb(var(--zinc-300))",
    border: "1px solid rgb(var(--zinc-700))",
    borderRadius: "2px",
    fontSize: "0.6875rem",
    textTransform: "uppercase",
    letterSpacing: "0.05em",
  },
  ".cm-button:hover": {
    backgroundColor: "rgb(var(--zinc-700))",
  },
  ".cm-foldPlaceholder": {
    backgroundColor: "rgb(var(--zinc-800))",
    border: "none",
    color: "rgb(var(--zinc-400))",
  },
  ".cm-tooltip": {
    backgroundColor: "rgb(var(--zinc-900))",
    border: "1px solid rgb(var(--zinc-700))",
    color: "rgb(var(--zinc-200))",
  },
  ".cm-tooltip-autocomplete > ul > li[aria-selected]": {
    backgroundColor: "rgb(var(--zinc-800))",
    color: "rgb(var(--zinc-100))",
  },
  ".cm-matchingBracket, .cm-nonmatchingBracket": {
    backgroundColor: "rgb(var(--amber-400) / 0.2)",
    outline: "1px solid rgb(var(--amber-500) / 0.5)",
  },
});

const appHighlight = HighlightStyle.define([
  {
    tag: [tags.comment, tags.lineComment, tags.blockComment, tags.docComment],
    color: "rgb(var(--zinc-500))",
    fontStyle: "italic",
  },
  {
    tag: [
      tags.keyword,
      tags.modifier,
      tags.operatorKeyword,
      tags.controlKeyword,
      tags.definitionKeyword,
      tags.moduleKeyword,
    ],
    color: "rgb(var(--amber-400))",
  },
  {
    tag: [tags.string, tags.special(tags.string), tags.regexp, tags.escape],
    color: "rgb(var(--emerald-300))",
  },
  {
    tag: [tags.number, tags.integer, tags.float, tags.bool, tags.null, tags.atom],
    color: "rgb(var(--sky-300))",
  },
  {
    tag: [tags.typeName, tags.className, tags.namespace, tags.tagName],
    color: "rgb(var(--violet-300))",
  },
  {
    tag: [tags.function(tags.variableName), tags.function(tags.propertyName), tags.macroName],
    color: "rgb(var(--blue-300))",
  },
  {
    tag: [tags.propertyName, tags.attributeName, tags.attributeValue],
    color: "rgb(var(--zinc-300))",
  },
  {
    tag: [tags.variableName, tags.definition(tags.variableName), tags.constant(tags.variableName)],
    color: "rgb(var(--zinc-200))",
  },
  {
    tag: [tags.punctuation, tags.bracket, tags.brace, tags.paren, tags.squareBracket],
    color: "rgb(var(--zinc-500))",
  },
  {
    tag: [tags.meta, tags.processingInstruction, tags.annotation],
    color: "rgb(var(--zinc-500))",
  },
  {
    tag: [tags.heading, tags.heading1, tags.heading2, tags.heading3, tags.strong],
    color: "rgb(var(--amber-400))",
    fontWeight: "600",
  },
  { tag: [tags.emphasis], fontStyle: "italic" },
  { tag: [tags.link, tags.url], color: "rgb(var(--blue-300))", textDecoration: "underline" },
  { tag: [tags.invalid], color: "rgb(var(--red-400))" },
  { tag: [tags.deleted], color: "rgb(var(--red-400))" },
  { tag: [tags.inserted], color: "rgb(var(--emerald-500))" },
]);

/** Extensiones de tema que se añaden al editor. */
export const editorTheme = [appTheme, syntaxHighlighting(appHighlight)];
