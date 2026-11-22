#!/usr/bin/env node
/**
 * QA ejecutable del spike L0 para el tercer motor `llama.cpp`.
 *
 * No toca la app ni descargas. Se lanza contra un `llama-server` desechable en
 * modo router, con `--models-dir` y `HOME` temporal. Si no hay servidor, las
 * comprobaciones HTTP se saltan y solo se ejecutan la detección real y la
 * simulación con ICD falso (D-L36).
 *
 * Ejemplo con servidor ya levantado:
 *
 *   LLAMA_BIN=/ruta/llama-server \
 *   LLAMA_MODELS_DIR=/tmp/qa-llama/models \
 *   QA_API_KEY=qa-key \
 *   npm run qa-llama
 *
 * O contra un servidor externo:
 *
 *   QA_URL=http://127.0.0.1:PORT QA_API_KEY=qa-key npm run qa-llama
 *
 * Comprueba:
 * - detección real sin red (sysfs + ICD + dlopen stand-in);
 * - ICD falso en tres estados (D-L36);
 * - health público, 401 sin clave, catálogo router, `props`, SSE;
 * - carga/descarga y `load`/`unload`;
 * - tool call ejecutada por la app (D-L9);
 * - interrupción del stream con métricas si el server la expone.
 */

import { spawn } from "node:child_process";
import http from "node:http";
import { mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { llamaDetect } from "./llama-detect.mjs";

let pass = 0;
let fail = 0;
let skipped = 0;

const check = (name, ok, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`);
  if (ok) pass++;
  else fail++;
};

const skip = (name, reason) => {
  console.log(`SKIP  ${name} — ${reason}`);
  skipped++;
};

let BASE = normalizeBaseUrl(process.env.QA_URL);
const API_KEY = process.env.QA_API_KEY || "qa-key";

function normalizeBaseUrl(value) {
  if (!value) return null;
  return value.replace(/\/+$/, "");
}

async function request(path, options = {}) {
  const headers = {
    Authorization: `Bearer ${API_KEY}`,
    ...(options.headers || {}),
  };
  const res = await fetch(`${BASE}${path}`, {
    method: options.method || "GET",
    headers,
    body: options.body ? JSON.stringify(options.body) : undefined,
    signal: AbortSignal.timeout(options.timeout ?? 15000),
  });
  const text = await res.text();
  let data = null;
  try {
    data = JSON.parse(text);
  } catch {
    data = null;
  }
  return { status: res.status, data, text };
}

async function requestNoAuth(path, options = {}) {
  const res = await fetch(`${BASE}${path}`, {
    method: options.method || "GET",
    headers: options.headers || {},
    body: options.body ? JSON.stringify(options.body) : undefined,
    signal: AbortSignal.timeout(options.timeout ?? 15000),
  });
  const text = await res.text();
  let data = null;
  try {
    data = JSON.parse(text);
  } catch {
    data = null;
  }
  return { status: res.status, data, text };
}

async function startServer() {
  const bin = process.env.LLAMA_BIN;
  if (!bin || BASE) return null;

  const modelsDir = process.env.LLAMA_MODELS_DIR || join(tmpdir(), "pi-harness-llama-qa", "models");
  mkdirSync(modelsDir, { recursive: true });

  const args = [
    "--models-dir",
    modelsDir,
    "--no-models-autoload",
    "--host",
    "127.0.0.1",
    "--port",
    "0",
    "--api-key",
    API_KEY,
    "--cors-origins",
    "localhost",
    "--metrics",
    "--n-gpu-layers",
    process.env.LLAMA_NGL || "99",
  ];

  const env = { ...process.env };
  const backendPath = process.env.LLAMA_BACKEND_PATH || process.env.QA_BACKEND_PATH;
  if (backendPath) env.GGML_BACKEND_PATH = backendPath;

  const child = spawn(bin, args, { stdio: ["ignore", "pipe", "pipe"], env });
  let output = "";
  const url = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("handshake timeout")), 30000);
    const onData = (chunk) => {
      const text = chunk.toString();
      output += text;
      const match = text.match(/listening on http:\/\/127\.0\.0\.1:(\d+)/);
      if (match) {
        clearTimeout(timer);
        resolve(`http://127.0.0.1:${match[1]}`);
      }
    };
    child.stdout.on("data", onData);
    child.stderr.on("data", onData);
    child.on("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`llama-server salió antes de escuchar (${code}): ${output.trim()}`));
    });
  });

  return { child, url, owned: true };
}

async function stopServer(server) {
  if (!server?.owned || !server.child?.pid) return;
  const pid = server.child.pid;
  try {
    process.kill(-pid, "SIGTERM");
  } catch {
    try {
      server.child.kill("SIGTERM");
    } catch {
      return;
    }
  }
  await new Promise((r) => setTimeout(r, 3000));
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    // Ya salió.
  }
}

async function catalogModels() {
  const res = await request("/models");
  return res.status === 200 && Array.isArray(res.data?.data) ? res.data.data : [];
}

async function waitForStatus(model, target, timeoutMs = 30000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const models = await catalogModels();
    const current = models.find((m) => m.id === model);
    if (current?.status?.value === target) return current;
    await new Promise((r) => setTimeout(r, 500));
  }
  return null;
}

async function readSse(model, timeoutMs = 8000) {
  const u = new URL(BASE);
  const events = [];
  let status = null;

  // `fetch` no siempre expone los chunks SSE en Node; `http.request` sí los
  // emite en vivo. Para la QA de L0 esto es suficiente.
  const req = http.request(
    {
      hostname: u.hostname,
      port: u.port,
      path: "/models/sse",
      headers: {
        Authorization: `Bearer ${API_KEY}`,
        Accept: "text/event-stream",
      },
    },
    (res) => {
      status = res.statusCode;
      res.setEncoding("utf8");
      res.on("data", (chunk) => {
        for (const line of chunk.split("\n")) {
          if (!line.startsWith("data:")) continue;
          try {
            events.push(JSON.parse(line.slice(5).trim()));
          } catch {
            // Línea parcial o comentario.
          }
        }
      });
    },
  );

  req.on("error", () => {
    status = null;
  });
  req.end();

  await request("/models/load", { method: "POST", body: { model }, timeout: 30000 }).catch(() => undefined);
  await new Promise((r) => setTimeout(r, timeoutMs));
  req.destroy();

  return { status, events };
}

async function toolCallLoop(model) {
  const first = await request("/v1/chat/completions", {
    method: "POST",
    timeout: 60000,
    body: {
      model,
      messages: [{ role: "user", content: "usa la herramienta qa_time" }],
      tools: [
        {
          type: "function",
          function: {
            name: "qa_time",
            description: "Devuelve la hora actual en ISO",
            parameters: { type: "object", properties: {}, required: [] },
          },
        },
      ],
      max_tokens: 120,
      stream: false,
    },
  });

  const choice = first.data?.choices?.[0];
  const toolCalls = choice?.message?.tool_calls;
  if (!toolCalls?.length) {
    return { ok: false, detail: `finish_reason=${choice?.finish_reason ?? "none"}` };
  }

  let args = null;
  try {
    args = JSON.parse(toolCalls[0].function?.arguments || "{}");
  } catch {
    return { ok: false, detail: "arguments no es JSON válido" };
  }

  const result = JSON.stringify({ iso: new Date().toISOString(), args });
  const second = await request("/v1/chat/completions", {
    method: "POST",
    timeout: 60000,
    body: {
      model,
      messages: [
        { role: "user", content: "usa la herramienta qa_time" },
        {
          role: "assistant",
          content: "",
          tool_calls: toolCalls,
        },
        {
          role: "tool",
          tool_call_id: toolCalls[0].id,
          content: result,
        },
      ],
      max_tokens: 120,
      stream: false,
    },
  });

  const message = second.data?.choices?.[0]?.message || {};
  const finalText = message.content || message.reasoning_content || "";
  return { ok: second.status === 200 && finalText.length > 0, detail: finalText.slice(0, 80) };
}

async function abortTest(model) {
  const metrics = await request(`/metrics?model=${encodeURIComponent(model)}`, { timeout: 10000 });
  if (metrics.status !== 200) return null;

  const parseCounter = (text, name) => {
    const match = text.match(new RegExp(`llamacpp:${name}_total\\s+([0-9.]+)`));
    return match ? Number(match[1]) : null;
  };

  const before = parseCounter(metrics.text, "tokens_predicted");
  if (before === null) return null;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 1000);
  const stream = await fetch(`${BASE}/v1/chat/completions`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${API_KEY}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model,
      messages: [{ role: "user", content: "escribe aproximadamente 100 tokens" }],
      max_tokens: 100,
      stream: true,
      stream_options: { include_usage: true },
    }),
    signal: controller.signal,
  }).catch(() => null);
  clearTimeout(timer);

  // Consumir el primer chunk y cancelar el cuerpo: así el servidor ve la
  // desconexión. Si solo se aborta el fetch sin consumir, el slot puede seguir.
  if (stream?.body) {
    const reader = stream.body.getReader();
    await reader.read().catch(() => undefined);
    reader.cancel().catch(() => undefined);
  }

  await new Promise((r) => setTimeout(r, 10000));
  const afterRes = await request(`/metrics?model=${encodeURIComponent(model)}`, { timeout: 10000 });
  const after = parseCounter(afterRes.text, "tokens_predicted");
  if (after === null) return null;

  return { ok: after - before <= 50, detail: `predicted ${before} → ${after}` };
}

async function fakeIcdChecks() {
  const fakeGpu = (gfx, driver = "radv", gfxEstimado = true) => ({
    name: "Fake AMD",
    pciId: "1002:1900",
    vendor: "amd",
    vramMB: 24015,
    driver,
    gfx,
    gfxEstimado,
  });

  const noRuntime = await llamaDetect({
    fake: {
      platform: "linux",
      gpus: [fakeGpu("gfx1103")],
      runtime: {
        vulkan: false,
        rocm: { amdhip64: false, rocblas: false, hipblas: false },
      },
      plugins: { vulkan: false, rocm: false, metal: false },
      kfdAccessible: true,
    },
  });
  check(
    "F1 ICD falso sin runtime",
    noRuntime.gpus[0]?.backends.vulkan?.state === "no_soportado" &&
      noRuntime.gpus[0]?.backends.rocm?.state === "no_soportado" &&
      noRuntime.gpus[0]?.backends.cpu?.state === "compatible_ahora",
    JSON.stringify(noRuntime.gpus[0]?.backends),
  );

  const runtimeSinPermiso = await llamaDetect({
    fake: {
      platform: "linux",
      gpus: [fakeGpu("gfx1103")],
      runtime: {
        vulkan: true,
        rocm: { amdhip64: true, rocblas: true, hipblas: true },
      },
      plugins: { vulkan: false, rocm: false, metal: false },
      kfdAccessible: false,
    },
  });
  check(
    "F2 ICD falso runtime sin permiso",
    runtimeSinPermiso.gpus[0]?.backends.vulkan?.state === "falta_descargar" &&
      runtimeSinPermiso.gpus[0]?.backends.rocm?.state === "no_soportado" &&
      runtimeSinPermiso.gpus[0]?.backends.rocm?.reason === "/dev/kfd no accesible",
    JSON.stringify(runtimeSinPermiso.gpus[0]?.backends),
  );

  const runtimeConPlugin = await llamaDetect({
    fake: {
      platform: "linux",
      gpus: [fakeGpu("gfx1101")],
      runtime: {
        vulkan: true,
        rocm: { amdhip64: true, rocblas: true, hipblas: true },
      },
      plugins: { vulkan: true, rocm: true, metal: false },
      kfdAccessible: true,
    },
  });
  check(
    "F3 ICD falso runtime + plugin",
    runtimeConPlugin.gpus[0]?.backends.vulkan?.state === "compatible_ahora" &&
      runtimeConPlugin.gpus[0]?.backends.rocm?.state === "compatible_ahora" &&
      runtimeConPlugin.gpus[0]?.backends.metal?.state === "no_aplicable",
    JSON.stringify(runtimeConPlugin.gpus[0]?.backends),
  );
}

async function httpChecks() {
  if (!BASE) {
    skip("HTTP", "sin QA_URL ni LLAMA_BIN");
    return null;
  }

  const health = await requestNoAuth("/health");
  check("H1 health público", health.status === 200 && health.data?.status === "ok", JSON.stringify(health.data));

  const unauthorized = await requestNoAuth("/models");
  check("H2 /models exige clave", unauthorized.status === 401, `HTTP ${unauthorized.status}`);

  const catalog = await request("/models");
  const models = catalog.data?.data || [];
  check("H3 catálogo router", catalog.status === 200 && Array.isArray(models), `${models.length} modelos`);

  if (models.length === 0) {
    skip("H4 props", "catálogo vacío");
    skip("H5 load/unload", "catálogo vacío");
    skip("H6 SSE", "catálogo vacío");
    skip("H7 tool call", "catálogo vacío");
    skip("H8 interrupción", "catálogo vacío");
    return null;
  }

  const model = models[0].id;
  const props = await request(`/props?model=${encodeURIComponent(model)}&autoload=false`);
  // En `b12521`, `/props` exige modelo cargado. En `b12359` admitía
  // `autoload=false`. La QA acepta ambos, pero luego H5b verifica props cargado.
  const propsOk =
    props.status === 200 ||
    (props.status === 400 && props.data?.error?.message === "model is not loaded");
  check("H4 props", propsOk, `HTTP ${props.status} · ${props.data?.error?.message || "ok"}`);

  // --- F11: formas del borrado, medidas en `b12521`. Estas sondas **no borran nada**:
  // usan la ruta que no existe, un cuerpo que el server ignora, y solo una entrada de
  // `models_dir` (`can_remove: false`), que responde 500 sin tocar el disco.
  const delRuta = await request("/models/delete", { method: "POST", timeout: 15000 });
  check("H4b POST /models/delete no existe", delRuta.status === 404, `HTTP ${delRuta.status}`);

  const delCuerpo = await request("/models", { method: "DELETE", body: { model }, timeout: 15000 });
  check(
    "H4c DELETE ignora el cuerpo (el id va en la query)",
    delCuerpo.status === 400 && delCuerpo.data?.error?.message === "model must be a non-empty string",
    `HTTP ${delCuerpo.status} · ${delCuerpo.data?.error?.message ?? "?"}`,
  );

  const entradaDeDisco = models.find((m) => m.can_remove !== true);
  if (entradaDeDisco) {
    const delDisco = await request(`/models?model=${encodeURIComponent(entradaDeDisco.id)}`, {
      method: "DELETE",
      timeout: 15000,
    });
    check(
      "H4d models_dir no es borrible (500 «not removable»)",
      delDisco.status === 500 && /not removable/.test(delDisco.data?.error?.message ?? ""),
      `HTTP ${delDisco.status} · ${delDisco.data?.error?.message ?? "?"}`,
    );
    const sigue = await catalogModels();
    check("H4e catálogo intacto tras las sondas", sigue.some((m) => m.id === model), `${sigue.length} entrada(s)`);
  } else {
    skip("H4d models_dir no es borrible", "todas las entradas son de la caché: no se prueba para no borrar");
    skip("H4e catálogo intacto", "sin entrada de `models_dir`");
  }

  if (models.some((m) => m.can_remove === true)) {
    skip("H4f DELETE de una entrada de caché", "borra el snapshot de HF: solo se comprueba a mano");
  }

  if (process.env.QA_SKIP_MODEL_LOAD) {
    skip("H5 load", "QA_SKIP_MODEL_LOAD: no se carga el modelo para ahorrar memoria");
    skip("H5b props cargado", "QA_SKIP_MODEL_LOAD: no se carga el modelo para ahorrar memoria");
    skip("H6 SSE", "QA_SKIP_MODEL_LOAD: sin cambio de estado sin carga de modelo");
    skip("H7 tool call", "QA_SKIP_MODEL_LOAD: no se carga el modelo para ahorrar memoria");
    skip("H8 interrupción", "QA_SKIP_MODEL_LOAD: no se carga el modelo para ahorrar memoria");
    skip("H9 single-model", "QA_SKIP_MODEL_LOAD: se omite el servidor de modelo único");
    return model;
  }

  const load = await request("/models/load", { method: "POST", body: { model }, timeout: 30000 });
  const alreadyRunning = load.status === 400 && load.data?.error?.message === "model is already running";
  const loaded = await waitForStatus(model, "loaded", 30000);
  check(
    "H5 load",
    (load.status === 200 || alreadyRunning) && loaded?.status?.value === "loaded",
    `HTTP ${load.status} · ${loaded?.status?.value ?? "desconocido"}`,
  );

  const propsLoaded = await request(`/props?model=${encodeURIComponent(model)}&autoload=false`);
  check(
    "H5b props cargado",
    propsLoaded.status === 200 && propsLoaded.data?.default_generation_settings?.params,
    `HTTP ${propsLoaded.status}`,
  );

  // Para ver eventos SSE hace falta un cambio de estado. Si el modelo ya está
  // cargado, se descarga primero y se vuelve a cargar dentro de `readSse()`.
  const beforeSse = await catalogModels();
  const beforeSseModel = beforeSse.find((m) => m.id === model);
  if (beforeSseModel?.status?.value === "loaded") {
    await request("/models/unload", { method: "POST", body: { model }, timeout: 30000 });
    await waitForStatus(model, "unloaded", 30000);
  }

  const sse = await readSse(model, 8000);
  check(
    "H6 SSE",
    sse.status === 200 && sse.events.length > 0,
    `${sse.events.length} eventos`,
  );

  await waitForStatus(model, "loaded", 30000);
  const tool = await toolCallLoop(model);
  check("H7 tool call ejecutada por la app", tool.ok, tool.detail);

  const abort = await abortTest(model);
  if (abort) check("H8 interrupción aborta el slot", abort.ok, abort.detail);
  else skip("H8 interrupción", "sin /metrics o sin contador legible");

  const singleUrl = normalizeBaseUrl(process.env.QA_SINGLE_MODEL_URL);
  if (singleUrl) {
    try {
      const res = await fetch(`${singleUrl}/models`, {
        headers: { Authorization: `Bearer ${API_KEY}` },
        signal: AbortSignal.timeout(15000),
      });
      const data = await res.json().catch(() => null);
      const hasStatus = Array.isArray(data?.data) && data.data.some((m) => m.status);
      check("H9 single-model no expone status", !hasStatus, hasStatus ? "tiene status" : "no status");
    } catch (err) {
      skip("H9 single-model", err.message);
    }
  } else {
    skip("H9 single-model", "sin QA_SINGLE_MODEL_URL");
  }

  return model;
}

async function main() {
  const server = await startServer();
  if (!BASE && server?.url) {
    BASE = server.url;
  }

  const real = await llamaDetect();
  check(
    "D1 detección real sin red",
    Array.isArray(real.gpus) && real.gpus.length > 0 && real.cpuOnly === false,
    `${real.gpus.length} GPU(s) · recommended=${real.recommended}`,
  );
  check(
    "D1b recomendación no es CPU si hay GPU",
    real.recommended !== "cpu",
    `recommended=${real.recommended}`,
  );

  if (process.platform === "linux" && real.gpus.length > 0) {
    const gpu = real.gpus[0];
    check(
      "D2 Vulkan en tres estados",
      ["compatible_ahora", "falta_descargar", "no_soportado"].includes(gpu.backends.vulkan?.state),
      JSON.stringify(gpu.backends.vulkan),
    );
    check(
      "D3 ROCm sin runtime en esta máquina",
      ["no_soportado", "falta_descargar", "compatible_ahora"].includes(gpu.backends.rocm?.state),
      JSON.stringify(gpu.backends.rocm),
    );
    check("D4 CPU siempre compatible", gpu.backends.cpu?.state === "compatible_ahora", JSON.stringify(gpu.backends.cpu));
    check("D5 gfxEstimado es booleano", typeof gpu.gfxEstimado === "boolean", String(gpu.gfxEstimado));
  } else {
    skip("D2-D5", "no es Linux o no hay GPU visible por sysfs");
  }

  await fakeIcdChecks();

  await httpChecks();

  await stopServer(server);

  console.log(`\nRESUMEN: ${pass} PASS · ${fail} FAIL · ${skipped} SKIP`);
  process.exit(fail === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error(`[qa-llama] ERROR: ${err.message}`);
  process.exit(1);
});
