import { memo, useMemo } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import type { PluggableList } from "unified";
import remarkGfm from "remark-gfm";
import { MARK_CLASS, findRanges } from "../lib/highlight";
import { openUrl } from "../lib/platform";
import CodeBlock from "./CodeBlock";

/** Nodo hast mínimo que necesitamos para leer la valla de código. */
type HastNode = {
  type?: string;
  value?: string;
  tagName?: string;
  properties?: { className?: unknown };
  children?: HastNode[];
};

/** Texto plano de un subárbol hast. */
function hastText(node: HastNode | undefined): string {
  if (!node) return "";
  if (node.type === "text") return node.value ?? "";
  return (node.children ?? []).map(hastText).join("");
}

/** `language-ts` → `ts`. Cadena vacía si la valla no declara lenguaje. */
function hastLanguage(node: HastNode | undefined): string {
  const cls = node?.properties?.className;
  const list = Array.isArray(cls) ? cls.map(String) : typeof cls === "string" ? [cls] : [];
  for (const c of list) {
    const m = /^language-(.+)$/.exec(c);
    if (m) return m[1];
  }
  return "";
}

/**
 * Abre el enlace en el navegador del sistema. En Tauri, dejar que la webview
 * navegue rompe la UI (se pierde la app) y `target="_blank"` no abre nada fiable.
 */
function openExternal(href: string | undefined, e: React.MouseEvent) {
  if (!href) return;
  e.preventDefault();
  openUrl(href).catch((err) => {
    console.error("openUrl:", err);
  });
}

/** Mapa de elementos Markdown al estilo de la app. Sin `rehype-raw`: el HTML
 *  que escriba el modelo se muestra como texto (no se interpreta). */
const components: Components = {
  h1: ({ children }) => (
    <h1 className="mb-2 mt-5 font-mono text-base font-semibold tracking-wide text-zinc-100">
      {children}
    </h1>
  ),
  h2: ({ children }) => (
    <h2 className="mb-2 mt-5 font-mono text-sm font-semibold tracking-wide text-zinc-100">
      {children}
    </h2>
  ),
  h3: ({ children }) => (
    <h3 className="mb-1.5 mt-4 font-mono text-[0.8125rem] font-semibold tracking-wide text-zinc-200">
      {children}
    </h3>
  ),
  h4: ({ children }) => (
    <h4 className="mb-1 mt-3 font-mono text-xs font-semibold tracking-wide text-zinc-300">
      {children}
    </h4>
  ),
  p: ({ children }) => <p className="my-2 first:mt-0 last:mb-0">{children}</p>,
  strong: ({ children }) => <strong className="font-semibold text-zinc-100">{children}</strong>,
  em: ({ children }) => <em className="italic text-zinc-100">{children}</em>,
  del: ({ children }) => <del className="text-zinc-500 line-through">{children}</del>,
  ul: ({ children }) => (
    <ul className="my-2 list-disc space-y-1 pl-5 marker:text-zinc-600">{children}</ul>
  ),
  ol: ({ children }) => (
    <ol className="my-2 list-decimal space-y-1 pl-5 marker:text-zinc-600">{children}</ol>
  ),
  li: ({ children }) => <li className="pl-0.5">{children}</li>,
  blockquote: ({ children }) => (
    <blockquote className="my-3 border-l-2 border-zinc-700 pl-3 text-zinc-400 italic">
      {children}
    </blockquote>
  ),
  hr: () => <hr className="my-4 border-zinc-800" />,
  a: ({ href, children }) => (
    <a
      href={href}
      rel="noreferrer"
      onClick={(e) => openExternal(href, e)}
      className="text-amber-400 underline decoration-amber-500/40 underline-offset-2 hover:decoration-amber-400"
    >
      {children}
    </a>
  ),
  // Bloque de código: la cabecera con lenguaje y el botón de copiar viven en
  // `CodeBlock`. El lenguaje sale del `className` del `code` hijo, así que un
  // bloque sin valla declarada se rotula como «texto» en vez de quedar vacío.
  pre: ({ node, children }) => {
    const codeNode = (node as HastNode | undefined)?.children?.[0];
    if (codeNode?.tagName !== "code") {
      return (
        <pre className="my-2 overflow-x-auto rounded border border-zinc-800 bg-zinc-900 p-3 font-mono text-xs leading-relaxed text-zinc-300">
          {children}
        </pre>
      );
    }
    return (
      <CodeBlock language={hastLanguage(codeNode)} code={hastText(codeNode).replace(/\n$/, "")} />
    );
  },
  code: ({ children, className }) => {
    // Los bloques ya los pinta `pre` (vía CodeBlock); aquí sólo queda el código
    // en línea. react-markdown marca los bloques con `language-xxx`.
    if (className?.includes("language-")) return <code>{children}</code>;
    return (
      <code className="rounded bg-zinc-800 px-1 py-0.5 font-mono text-[0.9em] text-amber-200/90">
        {children}
      </code>
    );
  },
  table: ({ children }) => (
    <div className="my-3 overflow-x-auto rounded border border-zinc-800">
      <table className="w-full border-collapse text-left text-[0.8125rem]">{children}</table>
    </div>
  ),
  thead: ({ children }) => <thead className="bg-zinc-900/70">{children}</thead>,
  th: ({ children }) => (
    <th className="min-w-[6rem] border-b border-zinc-800 px-3 py-1.5 font-mono text-[0.75rem] uppercase tracking-wider text-zinc-400">
      {children}
    </th>
  ),
  td: ({ children }) => (
    <td className="min-w-[6rem] border-b border-zinc-900 px-3 py-1.5 align-top text-zinc-300">
      {children}
    </td>
  ),
  mark: ({ children }) => <mark className={MARK_CLASS}>{children}</mark>,
  input: ({ checked, ...rest }) => (
    // Casillas de listas de tareas (GFM), solo lectura.
    <input
      type="checkbox"
      checked={checked}
      readOnly
      className="mr-1.5 accent-amber-500"
      {...rest}
    />
  ),
};

interface Props {
  text: string;
  /** Texto a resaltar (búsqueda, N2). Solo lo recibe el mensaje activo. */
  highlight?: string;
}

/** Etiquetas cuyo contenido no se resalta (código y el propio `<mark>`). */
const NO_HIGHLIGHT = new Set(["code", "pre", "script", "style", "mark"]);

/** Parte un nodo de texto en texto + `<mark>` para cada aparición (sin acentos ni mayúsculas). */
function splitText(value: string, query: string): HastNode[] | null {
  const ranges = findRanges(value, query);
  if (ranges.length === 0) return null;
  const out: HastNode[] = [];
  let from = 0;
  for (const r of ranges) {
    if (r.start > from) out.push({ type: "text", value: value.slice(from, r.start) });
    out.push({
      type: "element",
      tagName: "mark",
      properties: { className: ["pi-hit"] },
      children: [{ type: "text", value: value.slice(r.start, r.end) }],
    });
    from = r.end;
  }
  if (from < value.length) out.push({ type: "text", value: value.slice(from) });
  return out;
}

/** Recorre el árbol hast y envuelve las coincidencias en `<mark>`. */
function highlightTree(node: HastNode, query: string): void {
  if (!node.children) return;
  const out: HastNode[] = [];
  for (const child of node.children) {
    if (child.type === "text" && typeof child.value === "string") {
      const parts = splitText(child.value, query);
      if (parts) out.push(...parts);
      else out.push(child);
      continue;
    }
    if (child.type === "element" && !NO_HIGHLIGHT.has(child.tagName ?? "")) {
      highlightTree(child, query);
    }
    out.push(child);
  }
  node.children = out;
}

/** Plugin rehype (attacher) que resalta `query` en el Markdown ya convertido a hast. */
function rehypeHighlight(query: string) {
  return (tree: HastNode) => {
    if (query.trim()) highlightTree(tree, query);
  };
}

function MarkdownImpl({ text, highlight = "" }: Props) {
  // Solo el mensaje con la coincidencia activa recibe el plugin: el resto no se
  // vuelve a parsear (el Markdown está memorizado y el array es estable).
  const rehypePlugins = useMemo<PluggableList>(
    () => (highlight.trim() ? [[rehypeHighlight, highlight] as never] : []),
    [highlight],
  );
  return (
    <div className="break-words">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        rehypePlugins={rehypePlugins}
        components={components}
      >
        {text}
      </ReactMarkdown>
    </div>
  );
}

/** Memorizado: durante el streaming sólo se re-parsea el mensaje que cambia. */
export default memo(MarkdownImpl);
