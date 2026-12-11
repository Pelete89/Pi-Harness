#!/usr/bin/env node
/**
 * QA de «máquina limpia»: los dos motores de la app arrancan y crean su
 * configuración SIN que el sistema tenga instalados los CLIs ni las apps de
 * escritorio de Pi ni de opencode.
 *
 * Cada motor se lanza con su configuración aislada en un directorio temporal
 * (nada preexistente) y se comprueba que funciona «en blanco»:
 *
 * Pi (sidecar `pi-bridge/piBridge.mjs`, HOME temporal + `PI_CODING_AGENT_DIR`):
 *   1. `init` → `ready` con 0 skills y la sesión apuntando DENTRO del dir aislado.
 *   2. El credential store crea `auth.json` en el dir aislado.
 *   3. `list_models` responde (catálogo sin credenciales, sin error).
 *   4. `shutdown` → salida con código 0.
 *
 * opencode (binario empaquetado `src-tauri/binaries/opencode-<triple>`, con
 * XDG_DATA_HOME/XDG_STATE_HOME/XDG_CONFIG_HOME + OPENCODE_DB temporales):
 *   5. Handshake `{"url"}` por stdout (el mismo que hace Rust en `oc_start`).
 *   6. `GET /api/info` responde (waitForServer del cliente real de la app).
 *   7. Modelos gratis visibles SIN login (es el cliente real de opencode).
 *   8. `GET /api/mcp` vacío: no hay `opencode.json` y la config es opcional.
 *   9. El servidor NO crea `opencode.json` por sí solo.
 *   10. La BD se crea en el directorio aislado (OPENCODE_DB).
 *   11. Parada cerrando stdin → salida limpia (como la app al cambiar de motor).
 *
 * No toca la configuración real (~/.pi, ~/.config/opencode): todo vive en
 * temporales que se borran al terminar. Los CLIs de Pi y opencode NO se usan
 * en ningún momento — ese es el punto de la prueba.
 *
 * Se ejecuta: `npm run qa-clean-machine`
 */

import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { randomBytes } from "node:crypto";
import { register } from "node:module";

// Resolver de imports sin extensión (igual que qa-opencode.mjs).
register(new URL("./qa/resolver.mjs", import.meta.url));

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const BRIDGE = join(ROOT, "pi-bridge", "piBridge.mjs");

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

// ---------------------------------------------------------------------------
// Pi: sidecar con HOME temporal + PI_CODING_AGENT_DIR aislado
// ---------------------------------------------------------------------------
if (!existsSync(BRIDGE)) {
  console.log("FAIL  no existe pi-bridge/piBridge.mjs — ejecuta `npm run build-sidecar`");
  process.exit(1);
}

const piHome = await mkdtemp(join(tmpdir(), "pi-clean-home-"));
const piAgent = join(piHome, "pi-agent");

const bridge = spawn(process.execPath, [BRIDGE], {
  env: { ...process.env, HOME: piHome, PI_CODING_AGENT_DIR: piAgent },
  stdio: ["pipe", "pipe", "pipe"],
});

const events = [];
const watchers = new Set();
let cursor = 0;
let bridgeStderr = "";

bridge.stdout.setEncoding("utf8");
bridge.stdout.on("data", (chunk) => {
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
bridge.stderr.setEncoding("utf8");
bridge.stderr.on("data", (chunk) => {
  bridgeStderr += chunk;
});

/** Espera el próximo evento de un tipo (desde el cursor), sin esperar de más. */
function waitFor(type, timeoutMs = 30_000) {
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

const send = (cmd) => bridge.stdin.write(`${JSON.stringify(cmd)}\n`);
let reqSeq = 0;
const sendId = (cmd) => {
  const reqId = ++reqSeq;
  bridge.stdin.write(`${JSON.stringify({ ...cmd, reqId })}\n`);
  return reqId;
};

try {
  const rInit = sendId({ cmd: "init", workspace: piHome });
  const ready = await waitFor("ready");
  check("1 init → ready (Pi arranca en blanco)", ready.reqId === rInit, `reqId ${ready.reqId}`);
  check(
    "1b ready con 0 skills (máquina limpia)",
    Array.isArray(ready.skills) && ready.skills.length === 0,
    `${ready.skills?.length ?? "?"} skills`,
  );
  check(
    "1c la sesión apunta DENTRO del dir aislado",
    typeof ready.sessionFile === "string" && ready.sessionFile.startsWith(piAgent),
    ready.sessionFile ?? "sin sessionFile",
  );
  const authFile = join(piAgent, "auth.json");
  const authExists = existsSync(authFile);
  check(
    "2 el credential store crea auth.json en el dir aislado",
    authExists,
    authExists ? (await readFile(authFile, "utf8")).trim().slice(0, 40) || "(vacío)" : "no existe",
  );
  const rList = sendId({ cmd: "list_models" });
  const models = await waitFor("models");
  check(
    "3 list_models responde sin credenciales",
    Array.isArray(models.models) && models.reqId === rList,
    `${models.models?.length ?? "?"} modelos · reqId ${models.reqId}`,
  );
  send({ cmd: "shutdown" });
  const code = await new Promise((resolve) => bridge.on("exit", resolve));
  check("4 shutdown con código 0", code === 0, `código ${code}`);
} catch (cause) {
  fail++;
  console.log(`FAIL  Pi: ${cause.message}`);
  if (bridgeStderr) console.log(`      stderr del sidecar: ${bridgeStderr.slice(-300)}`);
  bridge.kill("SIGKILL");
} finally {
  await rm(piHome, { recursive: true, force: true }).catch(() => undefined);
}

// ---------------------------------------------------------------------------
// opencode: binario empaquetado con config/BD aisladas
// ---------------------------------------------------------------------------
const triple =
  process.platform === "darwin"
    ? `${process.arch === "arm64" ? "aarch64" : "x86_64"}-apple-darwin`
    : `${process.arch === "arm64" ? "aarch64" : "x86_64"}-unknown-linux-gnu`;
const ocBin = [
  process.env.OPENCODE_BIN,
  join(ROOT, "src-tauri", "binaries", `opencode-${triple}`),
  join(ROOT, "src-tauri", "binaries", "opencode-universal-apple-darwin"),
].filter(Boolean).find((p) => existsSync(p));

if (!ocBin) {
  skip("5–11 motor opencode", "binario no encontrado — ejecuta `npm run fetch-opencode`");
} else {
  const ocRoot = await mkdtemp(join(tmpdir(), "pi-clean-oc-"));
  const ocData = join(ocRoot, "data");
  const ocState = join(ocRoot, "state");
  const ocConfig = join(ocRoot, "config");
  const ocDb = join(ocData, "opencode.db");
  const password = randomBytes(16).toString("base64url");

  const oc = spawn(ocBin, ["serve", "--stdio", "--port", "0", "--hostname", "127.0.0.1"], {
    cwd: ocRoot,
    env: {
      ...process.env,
      OPENCODE_PASSWORD: password,
      XDG_DATA_HOME: ocData,
      XDG_STATE_HOME: ocState,
      XDG_CONFIG_HOME: ocConfig,
      OPENCODE_DB: ocDb,
    },
    stdio: ["pipe", "pipe", "pipe"],
  });

  let ocStderr = "";
  oc.stderr.setEncoding("utf8");
  oc.stderr.on("data", (chunk) => {
    ocStderr += chunk;
  });

  /** Handshake: primera línea de stdout que parsea como JSON con `url` (como Rust). */
  const url = await new Promise((resolve, reject) => {
    let buf = "";
    const timer = setTimeout(() => reject(new Error("sin handshake en 20 s")), 20_000);
    oc.stdout.setEncoding("utf8");
    oc.stdout.on("data", (chunk) => {
      buf += chunk;
      let idx;
      while ((idx = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, idx).trim();
        buf = buf.slice(idx + 1);
        if (!line) continue;
        try {
          const j = JSON.parse(line);
          if (j && typeof j.url === "string") {
            clearTimeout(timer);
            resolve(j.url);
            return;
          }
        } catch {
          /* no es JSON: seguir buscando */
        }
      }
    });
    oc.on("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`el servidor salió antes del handshake (código ${code})${ocStderr ? `\n${ocStderr.slice(-300)}` : ""}`));
    });
  });

  try {
    const { OcClient, waitForServer } = await import("../src/opencode/lib/api.ts");
    const { listModels, freeModels } = await import("../src/opencode/lib/models.ts");
    const { listMcpServers } = await import("../src/opencode/lib/mcp.ts");

    const client = new OcClient(url, password);
    check("5 handshake con url", typeof url === "string" && url.startsWith("http"), url);

    const info = await waitForServer(client, { timeoutMs: 20_000 });
    check("6 GET /api/info responde", typeof info.version === "string", `v${info.version}`);

    let freeCount = -1;
    try {
      freeCount = freeModels(await listModels(client, ocRoot)).length;
    } catch (cause) {
      skip("7 modelos gratis sin login", `catálogo no disponible: ${cause.message}`);
    }
    if (freeCount >= 0) {
      check("7 modelos gratis visibles SIN login", freeCount > 0, `${freeCount} gratis`);
    }

    const servers = await listMcpServers(client);
    check(
      "8 GET /api/mcp vacío (sin opencode.json)",
      Array.isArray(servers) && servers.length === 0,
      `${servers?.length ?? "?"} servidores`,
    );

    const configJson = join(ocConfig, "opencode", "opencode.json");
    check("9 no crea opencode.json por sí solo", !existsSync(configJson), configJson);

    check("10 la BD se crea en el dir aislado", existsSync(ocDb), ocDb);

    // Parada: cerrar stdin (la app lo hace igual al cambiar de motor) y esperar.
    oc.stdin.end();
    const exitCode = await new Promise((resolve) => {
      const timer = setTimeout(() => {
        oc.kill("SIGKILL");
        resolve(null);
      }, 8_000);
      oc.on("exit", (code) => {
        clearTimeout(timer);
        resolve(code);
      });
    });
    check("11 parada por stdin → salida limpia", exitCode === 0, `código ${exitCode}`);
  } catch (cause) {
    fail++;
    console.log(`FAIL  opencode: ${cause.message}`);
    if (ocStderr) console.log(`      stderr: ${ocStderr.slice(-300)}`);
    oc.kill("SIGKILL");
  } finally {
    await rm(ocRoot, { recursive: true, force: true }).catch(() => undefined);
  }
}

console.log("\nINFO  configuración real intacta: ~/.pi y ~/.config/opencode no se han tocado (todo en temporales)");
console.log(`RESUMEN: ${pass} PASS · ${fail} FAIL · ${skipped} SKIP`);
process.exit(fail === 0 ? 0 : 1);
