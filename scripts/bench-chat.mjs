// Bench del coste de parseo/render del chat: proxy SSR con el motor real de la app
// (react-markdown 10 + remark-gfm 4). No importa `Chat.tsx` porque Node no resuelve
// `.tsx` con JSX: se renderiza el mismo motor sobre mensajes sintéticos.
//
// Mide el PEOR caso: el hilo entero, sin memorización. En la app, durante un
// vuelco de streaming (`STREAM_FLUSH_MS`) solo se re-parsea el mensaje que cambia
// (`Markdown` está memorizado), así que estos números son el techo, no lo que se
// paga en cada vuelco. Para eso hay que medir en la app (fase E1).
//
// Uso: npm run bench-chat
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";

/** Mensaje sintético con la forma de un hilo real: párrafo, lista, tabla y valla. */
function message(index, sizeKb = 0.6) {
  const filler = "x".repeat(Math.max(0, Math.round(sizeKb * 1000) - 120));
  return (
    `Respuesta ${index} con **énfasis** y \`codigo_en_linea\`.\n\n` +
    "- punto uno\n- punto dos\n\n" +
    "| a | b |\n|---|---|\n| 1 | 2 |\n\n" +
    "```bash\nls -la\n```\n\n" +
    filler
  );
}

const renderOne = (text) =>
  renderToStaticMarkup(React.createElement(ReactMarkdown, { remarkPlugins: [remarkGfm] }, text));

function renderThread(count) {
  const t0 = performance.now();
  for (let i = 0; i < count; i++) renderOne(message(i));
  return performance.now() - t0;
}

function renderSingle(text, runs = 5) {
  let total = 0;
  for (let i = 0; i < runs; i++) {
    const t0 = performance.now();
    renderOne(text);
    total += performance.now() - t0;
  }
  return total / runs;
}

const ms = (n) => n.toFixed(1);

// Calienta el motor (remark carga sus parsers en el primer uso) antes de medir.
renderOne("calentamiento");

console.log("Hilo completo (sin memo): techo de un vuelco, lo que se pagaría si no existiera el memo");
for (const count of [10, 30, 60, 120]) {
  const t = renderThread(count);
  console.log(`  ${String(count).padStart(3)} mensajes -> ${ms(t)} ms (${ms(t / count)} ms/mensaje)`);
}

console.log("\nMensaje suelto (lo que se paga de verdad en un vuelco con memo, aproximado):");
for (const size of [1.4, 5.5, 13.7, 34.3]) {
  console.log(`  ${size} KB -> ${ms(renderSingle(message(1, size)))} ms`);
}

console.log("\nReferencia: docs/plan-estructura-y-optimizacion.md §2.2 y fase E1 (medir en la app).");
