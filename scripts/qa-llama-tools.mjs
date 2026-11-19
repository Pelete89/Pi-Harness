#!/usr/bin/env node
/**
 * QA del **bucle de herramientas** del motor llama.cpp (fase L6) contra un servidor real.
 *
 * Uso:
 *   QA_URL=http://127.0.0.1:PORT QA_PASSWORD=clave npm run qa-llama-tools
 *   QA_MODEL=<id del modelo cargado> (por defecto Qwen3.5-4B-UD-Q4_K_XL)
 *
 * Qué comprueba (el modelo tiene que estar **cargado** en el router):
 *   1. Que el server devuelve `tool_calls` en streaming (`finish_reason: tool_calls`).
 *   2. Que `createToolCallAccumulator` junta los trozos y produce nombre + argumentos.
 *   3. Que `parseArguments` acepta objetos y detecta JSON roto.
 *   4. Que el resultado de la herramienta se le puede devolver al modelo y este contesta.
 *
 * No ejecuta herramientas de verdad: eso es Rust (`cargo run --example tools_check`).
 */

import { streamChat } from "../src/llama/lib/api.ts";
import {
  createToolCallAccumulator,
  parseArguments,
  TOOL_DEFS,
} from "../src/llama/lib/tools.ts";

const url = process.env.QA_URL ?? "http://127.0.0.1:8080";
const apiKey = process.env.QA_PASSWORD ?? process.env.QA_API_KEY ?? "";
const model = process.env.QA_MODEL ?? "Qwen3.5-4B-UD-Q4_K_XL";

const handle = { url, apiKey };
const results = [];

function check(name, fn) {
  try {
    const detail = fn();
    results.push(`PASS ${name}${detail ? ` — ${detail}` : ""}`);
  } catch (error) {
    results.push(`FAIL ${name} — ${error instanceof Error ? error.message : String(error)}`);
  }
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

async function turn(messages, tools) {
  const accumulator = createToolCallAccumulator();
  let text = "";
  let finish = null;
  let chunks = 0;

  await streamChat(
    handle,
    {
      model,
      messages,
      tools,
      tool_choice: "auto",
      stream: true,
      temperature: 0.2,
      chat_template_kwargs: { enable_thinking: false },
    },
    {
      onChunk: (chunk) => {
        chunks += 1;
        const delta = chunk.choices?.[0]?.delta;
        if (delta?.content) text += delta.content;
        accumulator.push(chunk);
        const reason = chunk.choices?.[0]?.finish_reason;
        if (reason) finish = reason;
      },
      onDone: () => {},
      onError: (error) => {
        throw error;
      },
    },
    new AbortController().signal,
  );

  return { text, finish, calls: accumulator.list(), chunks };
}

// Argumentos: casos puros (no gastan modelo).
check("T1 parseArguments acepta objeto", () => {
  const { args, error } = parseArguments({ path: "a.txt" });
  assert(!error, "no debía haber error");
  assert(args.path === "a.txt", "path perdido");
});

check("T2 parseArguments acepta JSON en texto", () => {
  const { args, error } = parseArguments('{"query":"main"}');
  assert(!error, String(error));
  assert(args.query === "main", "query perdido");
});

check("T3 parseArguments reporta JSON roto", () => {
  const { error } = parseArguments("{path: a.txt}");
  assert(error && error.includes("JSON"), `esperaba error de JSON, llegó ${error}`);
});

check("T4 TOOL_DEFS tiene las seis herramientas del plan", () => {
  const names = TOOL_DEFS.map((def) => def.function.name).sort().join(",");
  assert(
    names === "edit,list,read,search,shell,write",
    `nombres inesperados: ${names}`,
  );
});

// Contra el modelo real.
const prompt = "Lista los archivos del proyecto con la herramienta list. No expliques nada.";
const first = await turn([{ role: "user", content: prompt }], TOOL_DEFS);

check("T5 el modelo pide una herramienta", () => {
  assert(first.finish === "tool_calls", `finish_reason=${first.finish}`);
  assert(first.calls.length >= 1, "sin tool_calls");
  return `${first.calls.length} llamada(s) en ${first.chunks} chunks`;
});

check("T6 la llamada es `list` y los argumentos son JSON válido", () => {
  const call = first.calls[0];
  assert(call, "sin llamada");
  assert(call.function.name === "list", `nombre=${call.function.name}`);
  const { error } = parseArguments(call.function.arguments);
  assert(!error, String(error));
  return `${call.function.name}(${call.function.arguments || "{}"})`;
});

if (first.calls[0]) {
  const second = await turn(
    [
      { role: "user", content: prompt },
      { role: "assistant", content: first.text, tool_calls: first.calls },
      {
        role: "tool",
        tool_call_id: first.calls[0].id || "call_0",
        content: "package.json\nsrc/\nREADME.md",
      },
    ],
    TOOL_DEFS,
  );

  check("T7 el modelo usa el resultado de la herramienta", () => {
    assert(second.text.trim().length > 0, "respuesta vacía tras el resultado");
    assert(second.finish === "stop", `finish_reason=${second.finish}`);
    return `finish=${second.finish}`;
  });
} else {
  results.push("FAIL T7 el modelo usa el resultado de la herramienta — sin llamada previa");
}

const failures = results.filter((line) => line.startsWith("FAIL"));
for (const line of results) console.log(line);
console.log(`${results.length - failures.length} PASS · ${failures.length} FAIL`);
process.exit(failures.length ? 1 : 0);
