#!/usr/bin/env node
/**
 * QA del refresco del catálogo de Pi (`docs/plan-refresco-modelos.md`, fase R1).
 *
 * Driver Node del sidecar: se lanza `pi-bridge/piBridge.mjs` con un `HOME`
 * temporal (sin credenciales y sin red) y se comprueba el protocolo:
 *
 *   1. `refresh_models` sin sesión → `error` (guarda de R1) **con su `reqId`** (P5a).
 *   2. `init` → `ready` correlacionado y `list_models` → `models` **sin** el bloque
 *      `refresh` (D-R2), cada uno con su `reqId`.
 *   3. `refresh_models` con `providers: []` → `models` con `refresh`
 *      (`providers: []`, `errors: []`, `aborted: false`).
 *   4. `refresh_models` con un proveedor desconocido → `refresh.providers`
 *      eco del pedido y sin errores (los desconocidos se ignoran, D-R6).
 *   4b. **Dos `list_models` concurrentes** → las dos respuestas llegan con sus
 *      `reqId` (el protocolo viejo no lo permitía: el segundo pisaba el oneshot
 *      del primero; P5a).
 *   5. Con un `auth_list` pendiente, el rechazo por login en curso llega como
 *      `error` **correlacionado al refresh** (no roba el canal de `auth_list`) y
 *      `auth_providers` llega con el suyo (D-R5 + P5a); `auth_cancel` cierra
 *      sin escribir `auth.json`.
 *   6. `shutdown` → salida con código 0.
 *
 * No comprueba el tope de 15 s con proveedor lento (hace falta red); queda como
 * limitación documentada en el plan.
 *
 * Se ejecuta: `npm run qa-bridge-refresh`
 */

import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const BRIDGE = join(ROOT, "pi-bridge", "piBridge.mjs");
const HOME = await mkdtemp(join(tmpdir(), "pi-qa-refresh-"));

let pass = 0;
let fail = 0;
let skipped = 0;
const check = (name, ok, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`);
  ok ? pass++ : fail++;
};
const skip = (name, why) => {
  console.log(`SKIP  ${name} — ${why}`);
  skipped++;
};

const child = spawn(process.execPath, [BRIDGE], {
  env: { ...process.env, HOME },
  stdio: ["pipe", "pipe", "pipe"],
});

const events = [];
const watchers = new Set();
let cursor = 0;
let stderrLog = "";

child.stdout.setEncoding("utf8");
child.stdout.on("data", (chunk) => {
  for (const line of chunk.split("\n")) {
    const text = line.trim();
    if (!text) continue;
    let event;
    try {
      event = JSON.parse(text);
    } catch {
      continue; // fuera de protocolo: no romper el stream
    }
    events.push(event);
    for (const watch of [...watchers]) watch();
  }
});
child.stderr.setEncoding("utf8");
child.stderr.on("data", (chunk) => {
  stderrLog += chunk;
});

/** Espera el próximo evento de un tipo (desde el cursor), sin esperar de más. */
function waitFor(type, timeoutMs = 20_000) {
  return new Promise((resolve, reject) => {
    const scan = () => {
      const index = events.findIndex((event, i) => i >= cursor && event.type === type);
      if (index >= 0) {
        cursor = index + 1;
        watchers.delete(scan);
        clearTimeout(timer);
        resolve(events[index]);
      }
    };
    const timer = setTimeout(() => {
      watchers.delete(scan);
      reject(new Error(`sin evento «${type}» en ${timeoutMs} ms`));
    }, timeoutMs);
    watchers.add(scan);
    scan();
  });
}

const send = (cmd) => child.stdin.write(`${JSON.stringify(cmd)}\n`);

/** Como `send`, pero con `reqId` de correlación (P5a) y devolviendo el id. */
let reqSeq = 0;
const sendId = (cmd) => {
  const reqId = ++reqSeq;
  child.stdin.write(`${JSON.stringify({ ...cmd, reqId })}\n`);
  return reqId;
};

try {
  // 1. Sin sesión no hay catálogo que refrescar. El `error` lleva el `reqId`
  // del comando que falló (P5a): nada de «resolver el canal de otro».
  const r1 = sendId({ cmd: "refresh_models", providers: [] });
  const noSession = await waitFor("error");
  check(
    "1 refresh sin sesión → error correlacionado",
    /no active session/i.test(noSession.message) && noSession.reqId === r1,
    `${noSession.message} · reqId ${noSession.reqId} (esperado ${r1})`,
  );

  // 2. Lectura barata: sin bloque `refresh` y con `reqId` propio (P5a).
  const rInit = sendId({ cmd: "init", workspace: HOME });
  const ready = await waitFor("ready");
  check(
    "2 init → ready con su reqId",
    ready.reqId === rInit,
    `reqId ${ready.reqId} (esperado ${rInit})`,
  );
  const rList = sendId({ cmd: "list_models" });
  const listed = await waitFor("models");
  check(
    "2b list_models sin bloque refresh (D-R2) y correlacionado",
    listed.refresh === undefined && listed.reqId === rList,
    `reqId ${listed.reqId} · refresh ${JSON.stringify(listed.refresh ?? null)}`,
  );

  // 3. Refresco con `providers` vacío = todos los configurados (D-R6). Con HOME
  //    vacío no hay ninguno, así que no hay red: `errors` vacío y `aborted` false.
  const rRefresh = sendId({ cmd: "refresh_models", providers: [], timeoutMs: 1000 });
  const refreshed = await waitFor("models");
  check(
    "3 refresh con providers vacío → bloque refresh completo",
    Array.isArray(refreshed.refresh?.providers) &&
      refreshed.refresh.providers.length === 0 &&
      Array.isArray(refreshed.refresh?.errors) &&
      refreshed.refresh.errors.length === 0 &&
      refreshed.refresh.aborted === false &&
      Number.isFinite(refreshed.refresh?.elapsedMs) &&
      refreshed.reqId === rRefresh,
    JSON.stringify(refreshed.refresh ?? null) + ` · reqId ${refreshed.reqId}`,
  );
  check(
    "3b el sidecar registra solo conteos",
    /refresh_models: modelos=\d+ errores=\d+ aborted=(true|false)/.test(stderrLog),
    stderrLog.match(/refresh_models: modelos=.*/)?.[0] ?? "sin línea de log",
  );

  // 4. Proveedor desconocido: se ignora (no es un error).
  const rUnknown = sendId({ cmd: "refresh_models", providers: ["noexiste-qa"] });
  const unknown = await waitFor("models");
  check(
    "4 proveedor desconocido ignorado (D-R6)",
    JSON.stringify(unknown.refresh?.providers) === '["noexiste-qa"]' &&
      Array.isArray(unknown.refresh?.errors) &&
      unknown.refresh.errors.length === 0 &&
      unknown.reqId === rUnknown,
    JSON.stringify(unknown.refresh ?? null) + ` · reqId ${unknown.reqId}`,
  );

  // 4b. Dos comandos del MISMO tipo a la vez: imposible en el protocolo viejo
  // (el segundo `list_models` pisaba el oneshot del primero). Con `reqId` las
  // dos respuestas llegan íntegras y cada una con el suyo (P5a).
  const rA = sendId({ cmd: "list_models" });
  const rB = sendId({ cmd: "list_models" });
  const mA = await waitFor("models");
  const mB = await waitFor("models");
  check(
    "4b dos list_models concurrentes → respuestas por reqId (P5a)",
    mA.reqId !== mB.reqId && [mA.reqId, mB.reqId].includes(rA) && [mA.reqId, mB.reqId].includes(rB),
    `reqIds ${mA.reqId}/${mB.reqId} (esperados ${rA}/${rB})`,
  );

  // 5. Login en curso: el refresco se rechaza (D-R5) y el `error` se correlaciona
  // CON EL REFRESCO, no con el `auth_list` pendiente: ese sigue recibiendo su
  // `auth_providers` (antes el `error` resolvía el oneshot más antiguo). El login
  // de api_key solo emite un prompt (sin red).
  send({ cmd: "auth_login", provider: "anthropic", authType: "api_key" });
  const started = await waitFor("auth_started");
  await waitFor("auth_prompt");
  const rAuth = sendId({ cmd: "auth_list" });
  const rRej = sendId({ cmd: "refresh_models", providers: [] });
  const rejection = await waitFor("error");
  check(
    "5 refresh rechazado con login en curso (D-R5)",
    /inicio de sesi[oó]n en curso/i.test(rejection.message),
    rejection.message,
  );
  const providers = await waitFor("auth_providers");
  check(
    "5b el error es del refresh y auth_list responde con el suyo (P5a)",
    rejection.reqId === rRej &&
      providers.reqId === rAuth &&
      Array.isArray(providers.providers) &&
      providers.providers.length > 0,
    `error→${rejection.reqId} (esperado ${rRej}) · auth_providers→${providers.reqId} (esperado ${rAuth})`,
  );
  send({ cmd: "auth_cancel", authId: started.authId });
  const done = await waitFor("auth_done");
  const authFile = await readFile(join(HOME, ".pi", "agent", "auth.json")).catch(() => null);
  const stored = authFile && authFile.includes(`"${started.provider}"`);
  check(
    "5c login cancelado sin escribir credenciales",
    done.cancelled === true && !stored,
    `${JSON.stringify(done)}${stored ? " · credencial en auth.json" : ""}`,
  );
  skip("6 tope de 15 s con proveedor lento", "hace falta red (limitación documentada en el plan)");

  // 7. Apagado limpio.
  send({ cmd: "shutdown" });
  const code = await new Promise((resolve) => child.on("exit", resolve));
  check("7 shutdown con código 0", code === 0, `código ${code}`);
} catch (cause) {
  fail++;
  console.log(`FAIL  driver: ${cause.message}`);
  child.kill("SIGKILL");
} finally {
  await rm(HOME, { recursive: true, force: true }).catch(() => undefined);
}

console.log(`\nRESUMEN: ${pass} PASS · ${fail} FAIL · ${skipped} SKIP`);
process.exit(fail === 0 ? 0 : 1);
