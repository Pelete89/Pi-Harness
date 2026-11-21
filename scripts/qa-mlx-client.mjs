#!/usr/bin/env node
/**
 * QA rápida del cliente/adaptador de MLX (M4).
 *
 * No arranca `mlx_lm.server`. Comprueba las funciones puras que usa el shell (URL, mapa
 * SSE → UI, tok/s medido en cliente, estados del catálogo, muestreo, sesiones) y el
 * `streamChat` completo contra un `fetch` simulado que emite el SSE tal como lo manda
 * el server, incluido el chunk de `usage` con `choices: []`.
 */

import assert from "node:assert/strict";
import {
  normalizeMlxServerUrl,
  parseApiError,
  streamChat,
} from "../src/mlx/lib/api.ts";
import {
  STREAM_FLUSH_MS,
  deltasFromChunk,
  finishReasonFromChunk,
  modelUsable,
  stateLabel,
  statsFromTurn,
  tokensPerSecond,
} from "../src/mlx/lib/adapters.ts";
import {
  EMPTY_SAMPLING,
  samplingActive,
  samplingRequest,
} from "../src/mlx/lib/sampling.ts";
import {
  entriesFromMessages,
  sessionTitle,
  uiMessagesFromSession,
} from "../src/mlx/lib/sessions.ts";
import {
  budgetLabel,
  compactionRequest,
  fitToBudget,
  modelHistory,
  stepBudget,
} from "../src/mlx/lib/context.ts";

const results = [];

async function pass(name, fn) {
  try {
    await fn();
    results.push(`PASS ${name}`);
  } catch (error) {
    results.push(`FAIL ${name}: ${error.message}`);
  }
}

/** Sustituye `fetch` por uno que devuelve el SSE dado (y restaura el original al final). */
function fakeFetchSse(body, status = 200) {
  const original = globalThis.fetch;
  globalThis.fetch = async () =>
    new Response(body, {
      status,
      headers: { "content-type": "text/event-stream" },
    });
  return () => {
    globalThis.fetch = original;
  };
}

const HANDLE = { url: "http://127.0.0.1:49291", port: 49291, pid: 1, modelId: "qwen3.5-4b-optiq-4bit", repo: "mlx-community/Qwen3.5-4B-OptiQ-4bit" };

await pass("M1 url normalizada quita /v1, hash y query", () => {
  assert.equal(normalizeMlxServerUrl("http://127.0.0.1:8080/v1#x?y=1"), "http://127.0.0.1:8080");
  assert.equal(normalizeMlxServerUrl("http://127.0.0.1:8080/v1/models"), "http://127.0.0.1:8080/models");
});

await pass("M2 streaming se vuelca cada 100 ms", () => {
  assert.equal(STREAM_FLUSH_MS, 100);
});

await pass("M3 delta.content va a text y delta.reasoning a thinking", () => {
  assert.deepEqual(deltasFromChunk({ choices: [{ index: 0, delta: { content: "hola" } }] }), [
    { field: "text", value: "hola" },
  ]);
  assert.deepEqual(deltasFromChunk({ choices: [{ index: 0, delta: { reasoning: "pienso" } }] }), [
    { field: "thinking", value: "pienso" },
  ]);
});

await pass("M4 reasoning_content (llama) no se toma como razonamiento de MLX", () => {
  assert.deepEqual(
    deltasFromChunk({ choices: [{ index: 0, delta: { reasoning_content: "x" } }] }),
    [],
  );
});

await pass("M5 el chunk de usage (choices: []) no rompe el adaptador", () => {
  const chunk = { choices: [], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } };
  assert.deepEqual(deltasFromChunk(chunk), []);
  assert.equal(finishReasonFromChunk(chunk), null);
  assert.deepEqual(deltasFromChunk({}), []);
});

await pass("M6 finish_reason cierra el turno", () => {
  assert.equal(finishReasonFromChunk({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }] }), "stop");
});

await pass("M7 tok/s medido en cliente: tokens de salida / tiempo entre primer y último delta", () => {
  const usage = { prompt_tokens: 100, completion_tokens: 60, total_tokens: 160 };
  assert.equal(tokensPerSecond(usage, 1000, 2000), 60);
  assert.equal(tokensPerSecond(usage, 1000, 3000), 30);
});

await pass("M8 tok/s es null sin usage, sin deltas o con tiempo nulo", () => {
  assert.equal(tokensPerSecond(undefined, 1000, 2000), null);
  assert.equal(tokensPerSecond({ prompt_tokens: 1, completion_tokens: 5, total_tokens: 6 }, null, 2000), null);
  assert.equal(tokensPerSecond({ prompt_tokens: 1, completion_tokens: 5, total_tokens: 6 }, 1000, 1000), null);
});

await pass("M9 statsFromTurn: sin contexto inventado y coste 0", () => {
  const stats = statsFromTurn({
    model: "qwen3.5-4b-optiq-4bit",
    usage: { prompt_tokens: 16, completion_tokens: 40, total_tokens: 56, prompt_tokens_details: { cached_tokens: 12 } },
    tokPerSecond: 40.4,
    userMessages: 1,
    assistantMessages: 1,
  });
  assert.equal(stats.contextUsage, null);
  assert.equal(stats.cost, 0);
  assert.equal(stats.tokens.cacheRead, 12);
  assert.equal(stats.tokPerSecond, 40.4);
  assert.equal(stats.totalMessages, 2);
});

await pass("M10 estados del catálogo: etiqueta y cuáles son usables", () => {
  assert.equal(stateLabel("falta_runtime"), "FALTA RUNTIME");
  assert.equal(stateLabel("falta_descargar"), "SIN DESCARGAR");
  assert.equal(stateLabel("en_cache"), "EN CACHÉ");
  assert.equal(stateLabel("listo"), "LISTO");
  assert.equal(stateLabel("no_aplicable"), "NO APLICABLE");
  assert.equal(stateLabel("error"), "ERROR");
  assert.equal(stateLabel(undefined), "—");
  assert.equal(modelUsable("en_cache"), true);
  assert.equal(modelUsable("listo"), true);
  assert.equal(modelUsable("falta_runtime"), false);
  assert.equal(modelUsable("falta_descargar"), false);
  assert.equal(modelUsable("no_aplicable"), false);
});

await pass("M11 muestreo: vacío = automático; un 0 escrito sí se envía", () => {
  assert.deepEqual(samplingRequest(EMPTY_SAMPLING), {});
  assert.equal(samplingActive(EMPTY_SAMPLING), 0);
  assert.deepEqual(samplingRequest({ temperature: "0", top_p: "" }), { temperature: 0 });
  assert.deepEqual(samplingRequest({ temperature: "0.6", top_p: "0.95" }), { temperature: 0.6, top_p: 0.95 });
});

await pass("M12 muestreo: valores fuera de rango se acotan y basura se ignora", () => {
  assert.deepEqual(samplingRequest({ temperature: "9", top_p: "1.5" }), { temperature: 2, top_p: 1 });
  assert.deepEqual(samplingRequest({ temperature: "abc", top_p: "  " }), {});
});

await pass("M13 sesiones: JSONL → UI y UI → entradas, sin mensajes vacíos", () => {
  const ui = uiMessagesFromSession([
    { role: "user", text: "hola" },
    { role: "assistant", text: "qué tal", thinking: "pienso" },
    { role: "system", text: "ignorado en UI" },
  ]);
  assert.equal(ui.length, 3);
  assert.equal(ui[1].role, "assistant");
  assert.equal(ui[1].thinking, "pienso");

  const entries = entriesFromMessages([
    { kind: "text", id: "a", role: "user", text: "hola" },
    { kind: "text", id: "b", role: "assistant", text: "   ", thinking: "" },
    { kind: "text", id: "c", role: "assistant", text: "", thinking: "solo razonamiento" },
    { kind: "tool", id: "d", toolId: "d", name: "x", args: {}, status: "done" },
  ]);
  assert.deepEqual(
    entries.map((e) => e.role),
    ["user", "assistant"],
  );
  assert.equal(entries[1].thinking, "solo razonamiento");
});

await pass("M14 título de sesión: primera línea, recortado y sin saltos", () => {
  const info = { id: "abc12345", firstMessage: "  hola\n   mundo  " };
  assert.equal(sessionTitle(info), "hola mundo");
  assert.equal(sessionTitle({ id: "abc12345", firstMessage: "" }), "abc12345");
});

await pass("M15 errores HTTP: el mensaje del server llega al usuario", () => {
  const res = { status: 400, statusText: "Bad Request" };
  assert.equal(parseApiError(res, JSON.stringify({ error: { message: "model not found" } })), "400 model not found");
  assert.equal(parseApiError(res, "texto plano"), "400 texto plano");
});

await pass("M16 streamChat: texto, razonamiento, usage con choices vacío y cierre por [DONE]", async () => {
  const sse = [
    'data: {"choices":[{"index":0,"delta":{"role":"assistant","content":null,"reasoning":"pien"}}]}',
    "",
    'data: {"choices":[{"index":0,"delta":{"reasoning":"so"}}]}',
    "",
    'data: {"choices":[{"index":0,"delta":{"content":"Hola"}}]}',
    "",
    'data: {"choices":[{"index":0,"delta":{"content":" mundo"},"finish_reason":"stop"}]}',
    "",
    'data: {"choices":[],"usage":{"prompt_tokens":12,"completion_tokens":4,"total_tokens":16}}',
    "",
    "data: [DONE]",
    "",
  ].join("\n");

  const restore = fakeFetchSse(sse);
  try {
    const seen = { text: "", thinking: "", usage: null, finish: null, done: 0, errors: 0 };
    await streamChat(
      HANDLE,
      { model: "x", messages: [{ role: "user", content: "hola" }], stream: true },
      {
        onChunk: (chunk) => {
          for (const d of deltasFromChunk(chunk)) {
            if (d.field === "text") seen.text += d.value;
            else seen.thinking += d.value;
          }
          if (chunk.usage) seen.usage = chunk.usage;
          const reason = finishReasonFromChunk(chunk);
          if (reason) seen.finish = reason;
        },
        onDone: () => {
          seen.done += 1;
        },
        onError: () => {
          seen.errors += 1;
        },
      },
    );
    assert.equal(seen.text, "Hola mundo");
    assert.equal(seen.thinking, "pienso");
    assert.equal(seen.finish, "stop");
    assert.equal(seen.usage?.completion_tokens, 4);
    assert.equal(seen.done, 1, "onDone debe llamarse una sola vez");
    assert.equal(seen.errors, 0);
  } finally {
    restore();
  }
});

await pass("M17 streamChat: HTTP de error llega como onError con el mensaje del server", async () => {
  const restore = fakeFetchSse(JSON.stringify({ error: { message: "no model" } }), 404);
  try {
    let message = null;
    await streamChat(
      HANDLE,
      { model: "x", messages: [], stream: true },
      { onError: (err) => (message = err.message) },
    );
    assert.equal(message, "404 no model");
  } finally {
    restore();
  }
});

const turnMsgs = [
  { kind: "text", id: "u1", role: "user", text: "primera" },
  { kind: "text", id: "a1", role: "assistant", text: "respuesta uno" },
  { kind: "text", id: "vacio", role: "assistant", text: "   " },
  { kind: "tool", id: "t1", toolId: "t1", name: "x", args: {}, status: "done" },
  { kind: "text", id: "u2", role: "user", text: "segunda" },
  { kind: "text", id: "a2", role: "assistant", text: "respuesta dos" },
];

await pass("M18 sin compactación el modelo recibe el sistema y todos los turnos con texto", () => {
  const history = modelHistory("SISTEMA", turnMsgs, null);
  assert.deepEqual(history, [
    { role: "system", content: "SISTEMA" },
    { role: "user", content: "primera" },
    { role: "assistant", content: "respuesta uno" },
    { role: "user", content: "segunda" },
    { role: "assistant", content: "respuesta dos" },
  ]);
});

await pass("M19 con compactación: el resumen va en el sistema y solo cuentan los turnos posteriores", () => {
  const compaction = { summary: "Resumen X", coveredIds: ["u1", "a1"] };
  const history = modelHistory("SISTEMA", turnMsgs, compaction);
  assert.equal(history[0].role, "system");
  assert.match(history[0].content, /^SISTEMA\n\n.*\nResumen X$/s);
  assert.deepEqual(history.slice(1), [
    { role: "user", content: "segunda" },
    { role: "assistant", content: "respuesta dos" },
  ]);
});

await pass("M20 la petición de resumen lleva el resumen previo y solo los turnos sin cubrir, en un mensaje", () => {
  const compaction = { summary: "Resumen previo", coveredIds: ["u1", "a1"] };
  const req = compactionRequest(turnMsgs, compaction);
  assert.equal(req.length, 2);
  assert.equal(req[0].role, "system");
  assert.equal(req[1].role, "user");
  assert.match(req[1].content, /Resumen previo:\nResumen previo/);
  assert.match(req[1].content, /Usuario: segunda/);
  assert.match(req[1].content, /Asistente: respuesta dos/);
  assert.doesNotMatch(req[1].content, /primera/);
  assert.doesNotMatch(req[1].content, /respuesta uno/);
});

await pass("M21 sin compactación la petición de resumen incluye todo el hilo con texto", () => {
  const req = compactionRequest(turnMsgs, null);
  assert.match(req[1].content, /Usuario: primera/);
  assert.match(req[1].content, /Asistente: respuesta uno/);
  assert.doesNotMatch(req[1].content, /Resumen previo/);
});

await pass("M22 ids estables al reabrir: persisted-N en orden", () => {
  const ui = uiMessagesFromSession([
    { role: "user", text: "hola" },
    { role: "assistant", text: "qué tal" },
  ]);
  assert.deepEqual(ui.map((m) => m.id), ["persisted-0", "persisted-1"]);
});

/** Historial largo: cada turno pesa unos 300 tokens estimados. */
const longHistory = [
  { role: "system", content: "S" },
  ...Array.from({ length: 10 }, (_, i) => [
    { role: "user", content: `pregunta ${i} ${"x".repeat(900)}` },
    { role: "assistant", content: `respuesta ${i} ${"y".repeat(900)}` },
  ]).flat(),
  { role: "user", content: "ULTIMA" },
];

await pass("M23 sin presupuesto no se recorta nada", () => {
  const fitted = fitToBudget(longHistory, null);
  assert.equal(fitted.dropped, 0);
  assert.equal(fitted.messages.length, longHistory.length);
});

await pass("M24 con presupuesto se recortan los turnos antiguos y se conservan sistema y último prompt", () => {
  const fitted = fitToBudget(longHistory, 1024);
  assert.ok(fitted.dropped > 0, "debe recortar");
  assert.ok(fitted.estimated <= 1024, `estimado ${fitted.estimated}`);
  assert.equal(fitted.messages[0].role, "system");
  assert.equal(fitted.messages.at(-1).content, "ULTIMA");
  assert.equal(fitted.messages[1].role, "user", "el corte empieza por un turno del usuario");
  assert.equal(fitted.messages.length, longHistory.length - fitted.dropped);
});

await pass("M25 un último prompt mayor que el presupuesto se conserva sin bucle", () => {
  const huge = [{ role: "system", content: "S" }, { role: "user", content: "z".repeat(9000) }];
  const fitted = fitToBudget(huge, 100);
  assert.equal(fitted.messages.length, 2);
  assert.equal(fitted.dropped, 0);
});

await pass("M26 el límite recorre los escalones sin salirse y tiene etiqueta", () => {
  assert.equal(stepBudget(4096, -1), 4096, "no baja de 4k");
  assert.equal(stepBudget(8192, 1), 16384);
  assert.equal(stepBudget(65536, 1), null, "de 64k se pasa a sin límite");
  assert.equal(stepBudget(null, 1), null, "sin límite no sube más");
  assert.equal(stepBudget(null, -1), 65536);
  assert.equal(budgetLabel(8192), "8k");
  assert.equal(budgetLabel(null), "sin límite");
});

await pass("M27 con compactación, el resumen sobrevive al recorte", () => {
  const messages = [
    { kind: "text", id: "u1", role: "user", text: "antiguo" },
    { kind: "text", id: "a1", role: "assistant", text: "antigua" },
    { kind: "text", id: "u2", role: "user", text: "reciente" },
  ];
  const history = modelHistory("S", messages, { summary: "RESUMEN", coveredIds: ["u1", "a1"] });
  const fitted = fitToBudget([...history, { role: "user", content: "ahora" }], 40);
  assert.match(fitted.messages[0].content, /RESUMEN/);
  assert.equal(fitted.messages.at(-1).content, "ahora");
});

const failures = results.filter((r) => r.startsWith("FAIL"));
for (const line of results) console.log(line);
console.log(`${results.length - failures.length} PASS · ${failures.length} FAIL`);
process.exit(failures.length ? 1 : 0);
