/**
 * Prepara el Node que la app empaqueta en el `.deb`/`.AppImage` (Linux).
 *
 * Descarga el binario oficial de nodejs.org para x64 y arm64, verifica su SHA-256 contra
 * SHASUMS256.txt, y genera en src-tauri/binaries/ los ficheros que Tauri espera para
 * `externalBin` (`<nombre>-<triple>`):
 *   node-x86_64-unknown-linux-gnu
 *   node-aarch64-unknown-linux-gnu
 *
 * Por qué empaquetar Node en vez de depender de `nodejs` de los repos: la versión de apt
 * varía entre distros y en Ubuntu 22.04/24.04/24.10 es < 22.19, que Pi rechaza. Un Node
 * empaquetado hace que el paquete sea autosuficiente y funcione en cualquier Linux.
 *
 * No usa el Node del sistema ni de un PPA (puede enlazar librerías locales y no ser portable).
 * Idempotente: si el sello (versión + SHA-256 del tarball) coincide, no vuelve a descargar.
 */
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// Fijada: cumple `engines` de Pi (>= 22.19). Cambiarla exige revisar SHASUMS256.txt.
const NODE_VERSION = "22.23.4";
const BASE = `https://nodejs.org/dist/v${NODE_VERSION}`;
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const OUT = join(ROOT, "src-tauri", "binaries");
const ARCHES = [
  { arch: "x64", triple: "x86_64-unknown-linux-gnu" },
  { arch: "arm64", triple: "aarch64-unknown-linux-gnu" },
];

const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");

async function fetchBuffer(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status} al descargar ${url}`);
  return Buffer.from(await res.arrayBuffer());
}

function parseShasums(text) {
  const map = new Map();
  for (const line of text.split("\n")) {
    const [hash, file] = line.trim().split(/\s+/);
    if (hash && file) map.set(file, hash);
  }
  return map;
}

/** Ejecuta un binario y devuelve su salida, o null si falla. */
function tryRun(cmd, args) {
  try {
    return execFileSync(cmd, args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return null;
  }
}

async function main() {
  if (process.platform !== "linux") {
    throw new Error("este script solo corre en Linux (prepara los binarios de Node para Linux)");
  }
  mkdirSync(OUT, { recursive: true });

  const sums = parseShasums((await fetchBuffer(`${BASE}/SHASUMS256.txt`)).toString("utf8"));
  const work = mkdtempSync(join(tmpdir(), "pi-node-"));

  try {
    for (const { arch, triple } of ARCHES) {
      const file = `node-v${NODE_VERSION}-linux-${arch}.tar.xz`;
      const expected = sums.get(file);
      if (!expected) throw new Error(`${file} no aparece en SHASUMS256.txt`);

      const dest = join(OUT, `pi-harness-node-${triple}`);
      const stamp = join(OUT, `pi-harness-node-${triple}.stamp`);
      const want = `${NODE_VERSION} ${expected}`;
      if (existsSync(dest) && existsSync(stamp) && readFileSync(stamp, "utf8").trim() === want) {
        console.log(`[node] ${triple}: ya preparado (v${NODE_VERSION}), se omite`);
        continue;
      }

      console.log(`[node] descargando ${file} …`);
      const tarball = await fetchBuffer(`${BASE}/${file}`);
      const got = sha256(tarball);
      if (got !== expected) {
        throw new Error(`SHA-256 no coincide para ${file}: esperado ${expected}, obtenido ${got}`);
      }

      const tarPath = join(work, file);
      writeFileSync(tarPath, tarball);
      const member = `node-v${NODE_VERSION}-linux-${arch}/bin/node`;
      execFileSync("tar", ["-xJf", tarPath, "-C", work, member]);
      copyFileSync(join(work, member), dest);
      chmodSync(dest, 0o755);
      writeFileSync(stamp, want + "\n");
      console.log(`[node] ${triple}: listo`);
    }

    // Comprobación de versión: solo para el binario nativo del host. Los de otra
    // arquitectura no se pueden ejecutar aquí sin emulación (qemu), así que se
    // verifican por SHA-256 en la descarga y por ser ELF válidos (el tar ya lo comprueba).
    const hostTriple = ARCHES.find((a) => a.arch === process.arch)?.triple;
    const v = hostTriple ? tryRun(join(OUT, `pi-harness-node-${hostTriple}`), ["-v"]) : null;
    console.log(`[node] ${hostTriple ?? "host"} -v → ${v ?? "no ejecutable en este host"}`);
    if (v !== `v${NODE_VERSION}`) {
      throw new Error(`el Node ${hostTriple} no responde v${NODE_VERSION} (respondió ${v})`);
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(`[node] ERROR: ${err.message}`);
  process.exit(1);
});
