#!/usr/bin/env node
/**
 * QA rápida del cliente/adaptador de llama.cpp (L3).
 *
 * No arranca `llama-server`. Comprueba las funciones puras que usa el shell:
 * normalización de URL, mapa SSE → UI, `tok/s` desde `timings`, detección de
 * tools por `chat_template` y actualización del catálogo por eventos SSE.
 */

import assert from "node:assert/strict";
import { normalizeLlamaServerUrl, statsFromTurn } from "../src/llama/lib/api.ts";
import {
  EMPTY_FLAGS,
  appliedSummary,
  effectiveCtx,
  flagsRequest,
  flagsSummary,
} from "../src/llama/lib/options.ts";
import {
  STREAM_FLUSH_MS,
  applyEventToModel,
  deltaFromChunk,
  finishReasonFromChunk,
  toolSupportFromProps,
} from "../src/llama/lib/adapters.ts";

const results = [];

function pass(name, fn) {
  try {
    fn();
    results.push(`PASS ${name}`);
  } catch (error) {
    results.push(`FAIL ${name}: ${error.message}`);
  }
}

pass("C1 url normalizada quita /v1, hash y query", () => {
  assert.equal(normalizeLlamaServerUrl("http://127.0.0.1:8080/v1#x?y=1"), "http://127.0.0.1:8080");
  assert.equal(normalizeLlamaServerUrl("http://127.0.0.1:8080/v1/models"), "http://127.0.0.1:8080/models");
});

pass("C2 streaming se vuelca cada 100 ms", () => {
  assert.equal(STREAM_FLUSH_MS, 100);
});

pass("C3 delta.content va a text", () => {
  const delta = deltaFromChunk({
    choices: [{ index: 0, delta: { content: "hola" }, finish_reason: null }],
  });
  assert.deepEqual(delta, { field: "text", value: "hola" });
});

pass("C4 delta.reasoning_content va a thinking", () => {
  const delta = deltaFromChunk({
    choices: [{ index: 0, delta: { reasoning_content: "pienso" }, finish_reason: null }],
  });
  assert.deepEqual(delta, { field: "thinking", value: "pienso" });
});

pass("C5 finish_reason cierra el turno", () => {
  assert.equal(
    finishReasonFromChunk({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }] }),
    "stop",
  );
});

pass("C6 tok/s real desde timings", () => {
  const stats = statsFromTurn({
    model: "qwen35",
    usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 },
    timings: { prediction_ms: 1000, token_count: 20, tokens_per_second: 20 },
    contextWindow: 4096,
    userMessages: 1,
    assistantMessages: 1,
  });

  assert.equal(stats.tokPerSecond, 20);
  assert.equal(stats.cost, 0);
  assert.equal(stats.contextUsage?.tokens, 100);
  assert.equal(stats.contextUsage?.percent, 100 / 4096 * 100);
});

pass("C7 props detecta tools por chat_template", () => {
  assert.equal(toolSupportFromProps({ chat_template: "tool_call" }), true);
  assert.equal(toolSupportFromProps({ chat_template: "tool_calls" }), true);
  assert.equal(toolSupportFromProps({ chat_template: "sin tools" }), false);
});

pass("C8 SSE actualiza el modelo", () => {
  const model = { id: "qwen35", status: "sleeping", context_length: 4096 };
  const updated = applyEventToModel(model, {
    type: "model_status",
    model: "qwen35",
    status: "loaded",
    source: "downloaded",
    architecture: "qwen2",
    can_remove: true,
  });

  assert.equal(updated.status, "loaded");
  assert.equal(updated.source, "downloaded");
  assert.equal(updated.can_remove, true);
});

pass("C9 tok/s con los nombres reales de b12521", () => {
  // `b12521` manda `timings.predicted_per_second` (no `tokens_per_second`) y
  // `usage.prompt_tokens_details.cached_tokens` (no `cached_tokens`).
  const stats = statsFromTurn({
    model: "qwen35",
    usage: {
      prompt_tokens: 16,
      completion_tokens: 40,
      total_tokens: 56,
      prompt_tokens_details: { cached_tokens: 12 },
    },
    timings: { predicted_n: 40, predicted_ms: 1672.794, predicted_per_second: 23.31 },
    contextWindow: 262144,
    userMessages: 1,
    assistantMessages: 1,
  });

  assert.equal(stats.tokens.cacheRead, 12);
  assert.equal(Math.round((stats.tokPerSecond ?? 0) * 100) / 100, 23.31);
});

pass("C10 tok/s calculado si solo llegan ms y n", () => {
  const stats = statsFromTurn({
    model: "qwen35",
    timings: { predicted_n: 20, predicted_ms: 1000 },
    contextWindow: 4096,
    userMessages: 1,
    assistantMessages: 1,
  });

  assert.equal(stats.tokPerSecond, 20);
});

pass("C11 flags vacíos: resumen nulo (lo decide el server)", () => {
  assert.equal(flagsSummary(EMPTY_FLAGS), null);
  assert.equal(flagsSummary({ ...EMPTY_FLAGS, ctxSize: "   " }), null);
});

pass("C12 resumen con los nombres reales de llama-server", () => {
  const resumen = flagsSummary({
    ctxSize: "8192",
    parallel: "2",
    gpuLayers: "all",
    flashAttn: "off",
    sleepIdleSeconds: "30",
  });
  assert.equal(resumen, "-c 8192 · -np 2 · -ngl all · -fa off · idle 30 s");
});

pass("C13 flagsRequest recorta y manda cadena vacía (Rust ignora el campo)", () => {
  const request = flagsRequest({
    ctxSize: "  16384 ",
    parallel: "",
    gpuLayers: " auto ",
    flashAttn: "",
    sleepIdleSeconds: "  ",
  });
  assert.deepEqual(request, {
    ctxSize: "16384",
    parallel: "",
    gpuLayers: "auto",
    flashAttn: "",
    sleepIdleSeconds: "",
  });
});

pass("C14 el contexto efectivo de /props es ctx / slots", () => {
  // Medido: `-c 8192 -np 2` da `n_ctx` 4096 en el slot, no 8192.
  assert.equal(effectiveCtx({ default_generation_settings: { n_ctx: 4096 } }), 4096);
  assert.equal(effectiveCtx(null), null);
  assert.equal(effectiveCtx({ default_generation_settings: {} }), null);
});

pass("C15 appliedSummary enseña lo que devolvió Rust, no lo escrito en la UI", () => {
  // `llama_start` devuelve `null` en los campos vacíos.
  assert.equal(
    appliedSummary({ ctxSize: "8192", parallel: null, gpuLayers: null, flashAttn: null, sleepIdleSeconds: null }),
    "-c 8192",
  );
  assert.equal(
    appliedSummary({ ctxSize: null, parallel: null, gpuLayers: null, flashAttn: null, sleepIdleSeconds: null }),
    null,
  );
});

const failures = results.filter((r) => r.startsWith("FAIL"));
for (const line of results) console.log(line);
console.log(`${results.length - failures.length} PASS · ${failures.length} FAIL`);
process.exit(failures.length ? 1 : 0);