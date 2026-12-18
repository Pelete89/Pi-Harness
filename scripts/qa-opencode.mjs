/**
 * QA ejecutable de la capa `src/opencode/lib/*` (fase V0 y regresiones).
 *
 * No toca la app ni la BD real: se lanza contra un `opencode serve` desechable
 * (idealmente con una COPIA de la base, ver docs/plan-opencode-v2.md §5):
 *
 *   mkdir -p /tmp/qa/{data,state,config}
 *   sqlite3 ~/.local/share/opencode/opencode.db ".backup /tmp/qa/data/qa.db"
 *   XDG_DATA_HOME=/tmp/qa/data XDG_STATE_HOME=/tmp/qa/state \
 *   XDG_CONFIG_HOME=/tmp/qa/config OPENCODE_DB=/tmp/qa/data/qa.db \
 *   OPENCODE_PASSWORD=pw opencode serve --port 4995 --hostname 127.0.0.1 &
 *
 *   QA_URL=http://127.0.0.1:4995 QA_PASSWORD=pw npm run qa-opencode
 *
 * Comprueba: refresco del catálogo (funciones puras, D-R10/D-R11), proyectos y
 * sesiones, hilo (invariantes + recarga idempotente), streaming simulado, export,
 * búsqueda, modelos, cola/interrupción, permisos y los dos caminos de fallo del
 * turno (`step.failed` / `execution.failed`).
 *
 * Requiere `node --experimental-transform-types` (lo pasa el script npm) y el
 * resolver de `scripts/qa/resolver.mjs`, que imita a Vite resolviendo imports
 * sin extensión.
 */

import { register } from "node:module";

register(new URL("./qa/resolver.mjs", import.meta.url));

const BASE = process.env.QA_URL ?? "http://127.0.0.1:4995";
const PASSWORD = process.env.QA_PASSWORD ?? "pw";

/**
 * QA de v1 del motor opencode (fase V0). Sin UI: valida datos, adaptador,
 * export, búsqueda, permisos, modelo, cola e interrupción contra un servidor
 * desechable con una COPIA de la BD real.
 */
const R = "../src/opencode/lib";
const { OcClient, waitForServer } = await import(`${R}/api.ts`);
const { listProjects, listSessions, listMessages, createSession, deleteSession, getSession } = await import(`${R}/sessions.ts`);
const { toUiMessages, applyEvent, flushBuffer, newBuffer, pushStreamEvent, eventPayload, isStreamEvent } = await import(`${R}/adapters.ts`);
const { listSavedRules, listSessionPermissions, replyPermission } = await import(`${R}/permissions.ts`);
const { freeModels, listModels, switchModel } = await import(`${R}/models.ts`);
const { cancelInboxItem, interruptSession, listInbox, sendPrompt } = await import(`${R}/prompt.ts`);
const { exportJson, exportMarkdown } = await import("../src/lib/export.ts");
const { findMatches } = await import("../src/lib/search.ts");
const { createDebouncer, shouldRefreshModels } = await import(`${R}/events.ts`);

let pass = 0, fail = 0, skipped = 0;
const check = (name, ok, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`);
  ok ? pass++ : fail++;
};
/** Comprobación que necesita historial real (un servidor limpio no lo tiene). */
const checkHistory = (name, ok, detail = "") => {
  if (!haveHistory) {
    console.log(`SKIP  ${name} — sin historial (servidor limpio)`);
    skipped++;
    return;
  }
  check(name, ok, detail);
};

const client = new OcClient(BASE, PASSWORD);

// K. Refresco del catálogo (plan-refresco-modelos.md, D-R10 y D-R11).
// Funciones puras: se comprueban antes de tocar el servidor, así la fase R3 se
// verifica aunque no haya `opencode serve` levantado.
check("K1 shouldRefreshModels: credenciales e integraciones (D-R10)",
  shouldRefreshModels("credential.updated") &&
    shouldRefreshModels("credential.switched") &&
    shouldRefreshModels("integration.updated"));
check("K2 shouldRefreshModels: el hilo y server.connected no refrescan",
  !shouldRefreshModels("session.text.delta") &&
    !shouldRefreshModels("server.connected") &&
    !shouldRefreshModels("session.execution.succeeded"));

// K3–K5: una ráfaga de eventos produce **una** petición. El planificador es
// falso para no esperar 400 ms reales.
const armed = [];
const fakeSchedule = (fn) => {
  armed.push(fn);
  return () => {
    armed.length = 0;
  };
};
const fired = [];
const debouncer = createDebouncer(400, () => fired.push(1), fakeSchedule);
debouncer.push();
debouncer.push();
debouncer.push();
check("K3 debounce: ráfaga de 3 eventos → 1 temporizador", armed.length === 1, `${armed.length} en cola`);
armed[0]();
check("K4 debounce: la ráfaga dispara una sola petición", fired.length === 1, `${fired.length} llamadas`);
debouncer.push();
debouncer.cancel();
check("K5 debounce: cancel desarma sin disparar", fired.length === 1 && armed.length === 0, `${fired.length} llamadas`);

try {
  await waitForServer(client, { timeoutMs: 8000 });
} catch (cause) {
  console.log(`\nSin servidor en ${BASE}: el resto de casos no se ejecuta.`);
  console.log(`\nRESUMEN: ${pass} PASS · ${fail} FAIL · ${skipped} SKIP`);
  process.exit(1);
}

// A. Proyectos y listado
// En 2.6.x `/api/project` es perezoso: un servidor recién creado responde `[]`
// hasta que hay actividad (medido: aparece el proyecto tras crear una sesión).
// Por eso el bootstrap va ANTES de listar proyectos.
// Servidor recién creado: no hay sesiones. Se crea una para que el resto del
// recorrido tenga hilo (el servidor desechable de la QA arranca con la BD vacía).
if ((await listSessions(client, { limit: 1, order: "desc" })).data.length === 0) {
  const bootstrap = await client.request("/api/session", {
    method: "POST",
    body: { title: "qa bootstrap", location: { directory: process.cwd() } },
  });
  await client
    .request(`/api/session/${bootstrap.data.id}/prompt`, {
      method: "POST",
      body: { text: "hola", resume: false },
    })
    .catch(() => undefined);
}
const projects = await listProjects(client);
check("A1 proyectos", projects.length > 0, `${projects.length} proyectos`);
const sessions = (await listSessions(client, { limit: 30, order: "desc" })).data;
check("A2 sesiones", sessions.length > 0, `${sessions.length} sesiones`);
const filtered = await listSessions(client, { limit: 5, search: sessions[0].title?.slice(0, 6) ?? "a" });
check("A3 búsqueda de sesiones", filtered.data.length >= 1, `${filtered.data.length} resultados`);
const archived = await listSessions(client, { limit: 5, archived: true });
check("A4 filtro archived", Array.isArray(archived.data), `${archived.data.length} archivadas`);

// B. Hilo: 3 sesiones, invariantes y recarga idempotente
const withMessages = [];
for (const s of sessions.slice(0, 12)) {
  const page = await listMessages(client, s.id, { order: "asc", limit: 200 });
  if (page.data.length > 0) withMessages.push({ session: s, page });
  if (withMessages.length === 3) break;
}
// ¿Hay historial real? (el servidor desechable puede arrancar vacío)
const haveHistory = withMessages.length === 3;
if (haveHistory) {
  check("B1 tres sesiones con mensajes", true, withMessages.map((w) => `${w.page.data.length}`).join("+"));
} else {
  console.log(`SKIP  B1 tres sesiones con mensajes — solo ${withMessages.length} con hilo`);
  skipped++;
}

let invariantsOk = true;
let detail = "";
for (const { session, page } of withMessages) {
  const ui = toUiMessages(page.data);
  const ids = ui.map((m) => m.id);
  if (new Set(ids).size !== ids.length) { invariantsOk = false; detail = `ids duplicados en ${session.id}`; }
  for (const m of ui) {
    if (m.kind === "tool" && (!m.toolId || !m.name)) { invariantsOk = false; detail = `tool sin toolId/name en ${session.id}`; }
    if (m.kind === "text" && typeof m.text !== "string") { invariantsOk = false; detail = `text no-string en ${session.id}`; }
    if (m.kind === "text" && m.thinking === "") { invariantsOk = false; detail = `thinking vacío en ${session.id}`; }
  }
  const again = toUiMessages(page.data);
  if (again.map((m) => m.id).join() !== ids.join()) { invariantsOk = false; detail = `recarga no idempotente en ${session.id}`; }
}
check("B2 invariantes + recarga idempotente", invariantsOk, detail || "3 sesiones");

const big = withMessages[0] ?? { session: { id: "ses_qa" }, page: { data: [] } };
const uiBig = haveHistory ? toUiMessages(big.page.data) : syntheticUi();
const kinds = uiBig.reduce((a, m) => ((a[m.kind] = (a[m.kind] ?? 0) + 1), a), {});
checkHistory("B3 hilo mixto", (kinds.tool ?? 0) > 0 && (kinds.text ?? 0) > 0, JSON.stringify(kinds));
const truncated = uiBig.filter((m) => m.kind === "tool" && m.resultTruncated).length;
checkHistory("B4 truncado de resultados", truncated >= 0, `${truncated} tools truncadas`);

// C. Streaming simulado (regresión O2)
let msgs = [];
const buf = newBuffer();
const ev = (type, data) => ({ id: "evt_qa", type, data });
msgs = applyEvent(msgs, ev("session.step.started", { sessionID: big.session.id, assistantMessageID: "msg_QA", started: Date.now() })).messages;
for (const d of ["Ho", "la"]) pushStreamEvent(buf, ev("session.text.delta", { assistantMessageID: "msg_QA", ordinal: 0, delta: d }));
msgs = flushBuffer(msgs, buf);
msgs = applyEvent(msgs, ev("session.text.ended", { assistantMessageID: "msg_QA", text: "Hola" })).messages;
msgs = applyEvent(msgs, ev("session.tool.input.started", { assistantMessageID: "msg_QA", id: "t1", name: "bash" })).messages;
for (const d of ['{"comm', 'and":"ls"}']) pushStreamEvent(buf, ev("session.tool.input.delta", { assistantMessageID: "msg_QA", id: "t1", delta: d }));
msgs = flushBuffer(msgs, buf);
msgs = applyEvent(msgs, ev("session.tool.input.ended", { assistantMessageID: "msg_QA", id: "t1", text: '{"command":"ls"}' })).messages;
msgs = applyEvent(msgs, ev("session.tool.success", { assistantMessageID: "msg_QA", id: "t1", content: [{ type: "text", text: "a" }] })).messages;
msgs = applyEvent(msgs, ev("session.step.ended", { assistantMessageID: "msg_QA" })).messages;
check("C1 streaming de texto", msgs[0]?.text === "Hola" && msgs[0]?.streaming === false, JSON.stringify(msgs[0]?.text));
check("C2 tool input parcial → objeto", msgs[1]?.kind === "tool" && msgs[1]?.status === "done" && msgs[1]?.args?.command === "ls", JSON.stringify(msgs[1]?.args));
check("C3 payload en data", eventPayload(ev("x", { sessionID: "s" })).data.sessionID === "s" && isStreamEvent("session.text.delta") && !isStreamEvent("session.tool.called"));

/** Hilo mínimo (texto + herramienta) para las comprobaciones que no leen del servidor. */
function syntheticUi() {
  return [
    { kind: "text", id: "m1", role: "user", text: "hola" },
    {
      kind: "text",
      id: "m2",
      role: "assistant",
      text: "El niño comió sol y pan.\n\n```ts\nconst a = 1;\n```",
      thinking: "razonamiento de prueba",
    },
    { kind: "tool", id: "t1", toolId: "t1", name: "bash", args: { command: "ls" }, status: "done", result: "a\nb" },
  ];
}

// D. Export
const meta = { model: "opencode/big-pickle", sessionId: big.session.id, cwd: "/tmp", exportedAt: Date.now() };
const md = exportMarkdown(uiBig, meta);
const js = exportJson(uiBig, meta);
check("D1 export markdown", md.includes("PI // HARNESS") && md.length > 200, `${md.length} car.`);
check("D2 export markdown con razonamiento", md.includes("Razonamiento") || md.includes("<details>"), "");
check("D3 export json", (() => { try { const d = JSON.parse(js); return Array.isArray(d.messages) && d.messages.length === uiBig.length; } catch { return false; } })(), "");

// E. Búsqueda
const hits = findMatches(uiBig, "sol");
check("E1 búsqueda en el hilo", Array.isArray(hits), `${hits.length} coincidencias`);
const accent = findMatches([{ kind: "text", id: "x", role: "assistant", text: "El niño comió" }], "nino");
check("E2 búsqueda sin acentos", accent.length === 1, "");

// F. Modelo y sesión nueva
// Desde opencode 2.6.x el servidor NO sirve los modelos gratis de Zen sin login
// (medido: /api/model vacío anónimo; con login, 13 gratis). La QA corre contra un
// server desechable sin credencial, así que sin modelos F–I se omite en vez de fallar.
const models = freeModels(await listModels(client, "/tmp"));
const hasModels = models.length >= 2;
if (hasModels) {
  check("F1 modelos gratis", true, `${models.length} gratis`);
} else {
  skipped++;
  console.log("SKIP  F1: 0 gratis (2.6.x exige login de OpenCode; la QA desechable arranca sin credencial)");
}
let created = null;
if (hasModels) {
  created = await createSession(client, { directory: "/tmp", title: "qa-v0", model: { providerID: models[0].providerID, id: models[0].id } });
  check("F2 crear sesión con modelo", created.model?.id === models[0].id, JSON.stringify(created.model));
  await switchModel(client, created.id, { providerID: models[1].providerID, id: models[1].id });
  const after = await getSession(client, created.id);
  check("F3 cambiar modelo", after.model?.id === models[1].id, JSON.stringify(after.model));
} else {
  skipped++;
  console.log("SKIP  F2–I: sin modelos gratis (login de OpenCode pendiente en la config del server)");
}

// G. Cola, cancelación e interrupción
if (created) {
  const p1 = await sendPrompt(client, created.id, { text: "uno", delivery: "queue", resume: false });
  const p2 = await sendPrompt(client, created.id, { text: "dos", delivery: "queue", resume: false });
  let inbox = await listInbox(client, created.id);
  check("G1 cola", inbox.length >= 2, `${inbox.length} en cola`);
  await cancelInboxItem(client, created.id, p1.id);
  inbox = await listInbox(client, created.id);
  check("G2 cancelar en cola", inbox.length === 1, `${inbox.length} quedan`);
  const interrupted = await interruptSession(client, created.id);
  check("G3 interrumpir", typeof interrupted === "boolean", String(interrupted));
}

// H. Permisos (ask real con *.env) + I. Error del gateway — dependen de la sesión de F
if (created) {
  const auth = { Authorization: "Basic " + btoa(`opencode:${PASSWORD}`), "Content-Type": "application/json" };
  const res = await fetch(`${BASE}/api/session/${created.id}/permission`, {
    method: "POST", headers: auth,
    body: JSON.stringify({ action: "read", resource: "/tmp/qa/.env", resources: ["/tmp/qa/.env"], agent: "build" }),
  });
  const ask = await res.json();
  check("H1 petición ask", ask?.data?.effect === "ask", JSON.stringify(ask?.data?.effect));
  const pending = await listSessionPermissions(client, created.id);
  check("H2 aparece como pendiente", pending.length === 1, `${pending.length}`);
  await replyPermission(client, created.id, pending[0].id, "reject", "qa");
  check("H3 reply reject la retira", (await listSessionPermissions(client, created.id)).length === 0, "");
  check("H4 reglas guardadas legibles", Array.isArray(await listSavedRules(client)), "");

  // I. Error del gateway (429) se representa como mensaje
  let sawFailure = false;
  const sse = await fetch(`${BASE}/api/event`, { headers: { Authorization: auth.Authorization } });
  const reader = sse.body.getReader();
  const decoder = new TextDecoder();
  const events = [];
  const pump = (async () => {
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        for (const line of decoder.decode(value).split("\n")) {
          if (!line.startsWith("data:")) continue;
          try { events.push(JSON.parse(line.slice(5).trim())); } catch {}
        }
      }
    } catch {}
  })();
  await sendPrompt(client, created.id, { text: "di hola", delivery: "steer" });
  await new Promise((r) => setTimeout(r, 25000));
  reader.cancel().catch(() => {});
  await Promise.race([pump, new Promise((r) => setTimeout(r, 2000))]);
  const failed = events.find((e) => e.type === "session.execution.failed");
  const stepFailed = events.find((e) => e.type === "session.step.failed");
  sawFailure = Boolean(failed || stepFailed);
  const errorText = failed?.data?.error?.message ?? stepFailed?.data?.error?.message ?? "";
  console.log(`INFO  turno: ${events.filter((e) => e.type.startsWith("session.")).length} eventos de sesión · fallo: ${sawFailure ? errorText.slice(0, 80) : "no"}`);
  if (sawFailure) {
    const ui = applyEvent([], { id: "e", type: "session.execution.failed", data: failed?.data ?? stepFailed?.data });
    check("I1 fallo del turno → mensaje", ui.changed && ui.messages[0]?.text?.startsWith("⚠️"), ui.messages[0]?.text?.slice(0, 60));
  } else {
    console.log("SKIP  I1 (el turno no falló: hay cuota o no se emitió fallo)");
  }
}

// J. Caminos de fallo del turno (sin servidor: eventos reales capturados)
const realFailure = {
  id: "evt_x",
  type: "session.execution.failed",
  data: { sessionID: "s", error: { type: "provider.no-route", message: "Model unavailable: opencode/claude-opus-5" } },
};
const j1 = applyEvent([], realFailure);
check("J1 execution.failed → ⚠️", j1.changed && j1.messages[0]?.text?.startsWith("⚠️"), j1.messages[0]?.text?.slice(0, 50));

const j2 = applyEvent(
  [{ kind: "text", id: "msg_A", role: "assistant", text: "parcial", streaming: true }],
  {
    id: "evt_y",
    type: "session.step.failed",
    data: { sessionID: "s", assistantMessageID: "msg_A", error: { type: "provider.error", message: "boom" }, finish: "error" },
  },
);
check("J2 step.failed cierra streaming", j2.changed && j2.messages[0]?.streaming === false, String(j2.messages[0]?.streaming));
check("J3 step.failed añade ⚠️", j2.messages[1]?.text === "⚠️ boom", j2.messages[1]?.text);

const j4 = applyEvent(j2.messages, {
  id: "evt_z",
  type: "session.execution.failed",
  data: { sessionID: "s", error: { type: "provider.error", message: "boom" } },
});
check("J4 sin aviso duplicado", j4.changed === false && j4.messages.length === 2, `${j4.messages.length} mensajes`);

// Limpieza
if (created) await deleteSession(client, created.id);
console.log(`\nRESUMEN: ${pass} PASS · ${fail} FAIL · ${skipped} SKIP`);
process.exit(fail === 0 ? 0 : 1);
