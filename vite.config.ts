import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

/**
 * E5b de `docs/plan-estructura-y-optimizacion.md`: trocear las libs pesadas del
 * arranque para que `index-*.js` baje de 400 kB y desaparezca el aviso de Vite
 * (chunk > 500 kB). CodeMirror y xterm **no** se tocan: se cargan con `import()`
 * dinámico y deben seguir diferidos (si entraran aquí, se cargarían en el arranque).
 */
const REACT_PKGS = new Set(["react", "react-dom", "scheduler"]);
const HIGHLIGHT_PKGS = new Set(["highlight.js"]);

/**
 * Cadena de markdown: `react-markdown` + `remark-gfm` y todo su árbol
 * (unified/micromark/mdast/hast/unist/…). Lista **exacta** de las dependencias
 * transitivas pineadas (calculada con `npm ls`); si se suben esas libs, volver a
 * calcularla. Un Set exacto evita sobre-emparejar con otros paquetes.
 */
const MARKDOWN_PKGS = new Set([
  "react-markdown",
  "remark-gfm",
  "remark-parse",
  "remark-rehype",
  "remark-stringify",
  "unified",
  "trough",
  "bail",
  "is-plain-obj",
  "vfile",
  "vfile-message",
  "devlop",
  "dequal",
  "extend",
  "ccount",
  "longest-streak",
  "escape-string-regexp",
  "trim-lines",
  "markdown-table",
  "html-url-attributes",
  "inline-style-parser",
  "style-to-object",
  "property-information",
  "space-separated-tokens",
  "comma-separated-tokens",
  "web-namespaces",
  "zwitch",
  "ms",
  "debug",
  "@ungap/structured-clone",
  "estree-util-is-identifier-name",
  "character-entities",
  "character-entities-html4",
  "character-entities-legacy",
  "character-reference-invalid",
  "decode-named-character-reference",
  "parse-entities",
  "stringify-entities",
  "is-alphabetical",
  "is-alphanumerical",
  "is-decimal",
  "is-hexadecimal",
  "hast-util-to-jsx-runtime",
  "hast-util-whitespace",
  "mdast-util-find-and-replace",
  "mdast-util-from-markdown",
  "mdast-util-gfm",
  "mdast-util-gfm-autolink-literal",
  "mdast-util-gfm-footnote",
  "mdast-util-gfm-strikethrough",
  "mdast-util-gfm-table",
  "mdast-util-gfm-task-list-item",
  "mdast-util-mdx-expression",
  "mdast-util-mdx-jsx",
  "mdast-util-mdxjs-esm",
  "mdast-util-phrasing",
  "mdast-util-to-hast",
  "mdast-util-to-markdown",
  "mdast-util-to-string",
  "micromark",
  "micromark-core-commonmark",
  "micromark-extension-gfm",
  "micromark-extension-gfm-autolink-literal",
  "micromark-extension-gfm-footnote",
  "micromark-extension-gfm-strikethrough",
  "micromark-extension-gfm-table",
  "micromark-extension-gfm-tagfilter",
  "micromark-extension-gfm-task-list-item",
  "micromark-factory-destination",
  "micromark-factory-label",
  "micromark-factory-space",
  "micromark-factory-title",
  "micromark-factory-whitespace",
  "micromark-util-character",
  "micromark-util-chunked",
  "micromark-util-classify-character",
  "micromark-util-combine-extensions",
  "micromark-util-decode-numeric-character-reference",
  "micromark-util-decode-string",
  "micromark-util-edit-map",
  "micromark-util-encode",
  "micromark-util-html-tag-name",
  "micromark-util-normalize-identifier",
  "micromark-util-resolve-all",
  "micromark-util-sanitize-uri",
  "micromark-util-subtokenize",
  "micromark-util-symbol",
  "micromark-util-types",
  "unist-util-is",
  "unist-util-position",
  "unist-util-stringify-position",
  "unist-util-visit",
  "unist-util-visit-parents",
]);

/** Devuelve el chunk al que pertenece un módulo de `node_modules` (o undefined). */
function manualChunks(id: string): string | undefined {
  if (!id.includes("node_modules")) return undefined;
  const match = id.match(/node_modules[\\/]((?:@[^/\\]+[\\/])?[^/\\]+)[\\/]/);
  const pkg = match?.[1];
  if (!pkg) return undefined;
  if (REACT_PKGS.has(pkg)) return "react";
  if (HIGHLIGHT_PKGS.has(pkg)) return "highlight";
  if (MARKDOWN_PKGS.has(pkg)) return "markdown";
  return undefined;
}

// Tauri expects a fixed dev port and no auto-open.
export default defineConfig({
  plugins: [react()],
  clearScreen: false,
  server: {
    port: 1421,
    strictPort: true,
  },
  envPrefix: ["VITE_", "TAURI_"],
  build: {
    target: "es2022",
    outDir: "dist",
    rollupOptions: {
      output: { manualChunks },
    },
  },
});
