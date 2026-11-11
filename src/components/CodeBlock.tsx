import { useEffect, useRef, useState } from "react";
import { Check, Copy, X } from "lucide-react";
import hljs from "highlight.js/lib/core";
import bash from "highlight.js/lib/languages/bash";
import css from "highlight.js/lib/languages/css";
import diff from "highlight.js/lib/languages/diff";
import javascript from "highlight.js/lib/languages/javascript";
import json from "highlight.js/lib/languages/json";
import markdown from "highlight.js/lib/languages/markdown";
import python from "highlight.js/lib/languages/python";
import rust from "highlight.js/lib/languages/rust";
import typescript from "highlight.js/lib/languages/typescript";
import xml from "highlight.js/lib/languages/xml";
import yaml from "highlight.js/lib/languages/yaml";
import { copyToClipboard } from "../utils";

/**
 * Lenguajes registrados a mano (decisión D-3): sólo los habituales, para que el
 * bundle no cargue con los ~190 de highlight.js. Añadir uno = un import más.
 */
const LANGS = {
  bash,
  css,
  diff,
  javascript,
  json,
  markdown,
  python,
  rust,
  typescript,
  xml,
  yaml,
};
for (const [name, def] of Object.entries(LANGS)) hljs.registerLanguage(name, def);

/** Alias que usan los modelos y que highlight.js no reconoce por sí mismo. */
const ALIASES: Record<string, string> = {
  js: "javascript",
  jsx: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  ts: "typescript",
  tsx: "typescript",
  sh: "bash",
  shell: "bash",
  zsh: "bash",
  console: "bash",
  rs: "rust",
  py: "python",
  yml: "yaml",
  html: "xml",
  svg: "xml",
  md: "markdown",
  patch: "diff",
};

const EXT_NAMES: Record<string, string> = {
  javascript: "js",
  typescript: "ts",
  xml: "html",
};

/**
 * Devuelve el HTML resaltado. Es HTML generado por highlight.js a partir del
 * código **ya escapado** (no es HTML del modelo), por eso usarlo no reabre la
 * puerta a la inyección que evita `rehype-raw`.
 */
function highlightToHtml(code: string, language: string): string | null {
  const lang = ALIASES[language] ?? language;
  if (!lang || !hljs.getLanguage(lang)) return null;
  try {
    return hljs.highlight(code, { language: lang, ignoreIllegals: true }).value;
  } catch {
    return null;
  }
}

interface Props {
  /** Lenguaje declarado en la valla (```ts). Vacío si no declara ninguno. */
  language: string;
  code: string;
}

export default function CodeBlock({ language, code }: Props) {
  /** null = reposo, "ok" = copiado (1,5 s), "fail" = el navegador no dejó copiar. */
  const [status, setStatus] = useState<"ok" | "fail" | null>(null);
  const timer = useRef<number | null>(null);
  const html = highlightToHtml(code, language);

  useEffect(
    () => () => {
      if (timer.current !== null) window.clearTimeout(timer.current);
    },
    [],
  );

  const onCopy = async () => {
    const ok = await copyToClipboard(code);
    setStatus(ok ? "ok" : "fail");
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setStatus(null), 1500);
  };

  const label = language ? (EXT_NAMES[language] ?? language) : "texto";

  return (
    <div className="my-2 overflow-hidden rounded border border-zinc-800 bg-zinc-900">
      <div className="flex items-center justify-between border-b border-zinc-800 bg-zinc-900/80 px-3 py-1">
        <span className="font-mono text-[0.6875rem] uppercase tracking-widest text-zinc-500">
          {label}
        </span>
        <button
          onClick={() => void onCopy()}
          title="Copiar el bloque"
          className="flex items-center gap-1 rounded px-1.5 py-0.5 font-mono text-[0.6875rem] uppercase tracking-widest text-zinc-500 transition hover:bg-zinc-800 hover:text-amber-400"
        >
          {status === "ok" ? (
            <>
              <Check size={11} className="text-emerald-500" /> copiado
            </>
          ) : status === "fail" ? (
            <>
              <X size={11} className="text-red-500" /> no se pudo
            </>
          ) : (
            <>
              <Copy size={11} /> copiar
            </>
          )}
        </button>
      </div>
      <pre className="overflow-x-auto p-3 font-mono text-xs leading-relaxed text-zinc-300 whitespace-pre-wrap">
        {html ? (
          <code className="hljs break-words" dangerouslySetInnerHTML={{ __html: html }} />
        ) : (
          <code className="break-words">{code}</code>
        )}
      </pre>
    </div>
  );
}
