/**
 * Prepara el Node que la app empaqueta en macOS (M2.4 / D-M4, D-M8, N-1, N-2).
 *
 * Descarga el binario oficial de nodejs.org para arm64 y x64, verifica su SHA-256 contra
 * SHASUMS256.txt, y genera en src-tauri/binaries/ los ficheros que Tauri espera para
 * `externalBin` (`<nombre>-<triple>`):
 *   pi-harness-node-aarch64-apple-darwin
 *   pi-harness-node-x86_64-apple-darwin
 *   pi-harness-node-universal-apple-darwin   (lipo de las dos; build universal)
 *
 * Uso: node scripts/macos-fetch-node.mjs [--arch all|arm64|x64]
 *   `all` (por defecto) prepara las dos slices y el universal. Un build nativo
 *   (`--arch arm64`) solo descarga la suya: no baja la x64 ni hace `lipo`.
 *
 * No usa el Node de Homebrew: enlaza librerías de /opt/homebrew y no es portable (N-2).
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
  { arch: "arm64", triple: "aarch64-apple-darwin" },
  { arch: "x64", triple: "x86_64-apple-darwin" },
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

/** Ejecuta un binario y devuelve su salida, o null si falla (p. ej. x64 sin Rosetta). */
function tryRun(cmd, args) {
  try {
    return execFileSync(cmd, args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return null;
  }
}

/** `--arch all|arm64|x64` (por defecto `all`: las dos slices + universal). */
function parseArchArg() {
  const index = process.argv.indexOf("--arch");
  if (index === -1) return "all";
  const value = process.argv[index + 1];
  if (!["all", "arm64", "x64"].includes(value)) {
    throw new Error(`--arch no válido: ${JSON.stringify(value)} (all | arm64 | x64)`);
  }
  return value;
}

async function main() {
  if (process.platform !== "darwin") {
    throw new Error("este script solo corre en macOS (prepara los binarios de Node para macOS)");
  }
  const archArg = parseArchArg();
  const arches = archArg === "all" ? ARCHES : ARCHES.filter((entry) => entry.arch === archArg);
  mkdirSync(OUT, { recursive: true });

  const sums = parseShasums((await fetchBuffer(`${BASE}/SHASUMS256.txt`)).toString("utf8"));
  const work = mkdtempSync(join(tmpdir(), "pi-node-"));

  try {
    for (const { arch, triple } of arches) {
      const file = `node-v${NODE_VERSION}-darwin-${arch}.tar.gz`;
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
      const member = `node-v${NODE_VERSION}-darwin-${arch}/bin/node`;
      execFileSync("tar", ["-xzf", tarPath, "-C", work, member]);
      copyFileSync(join(work, member), dest);
      chmodSync(dest, 0o755);
      writeFileSync(stamp, want + "\n");
      console.log(`[node] ${triple}: listo`);
    }

    // Universal: lipo de las dos arquitecturas (Tauri exige `<nombre>-universal-apple-darwin`).
    // Solo con `--arch all`: un build nativo no necesita la fusión.
    const arm = join(OUT, "pi-harness-node-aarch64-apple-darwin");
    const x64 = join(OUT, "pi-harness-node-x86_64-apple-darwin");
    if (archArg === "all") {
      const universal = join(OUT, "pi-harness-node-universal-apple-darwin");
      execFileSync("lipo", ["-create", arm, x64, "-output", universal]);
      chmodSync(universal, 0o755);
      console.log(`[node] universal: ${tryRun("lipo", ["-archs", universal]) ?? "?"}`);
    }

    // Comprobaciones: versión del binario arm64 (nativo) y, si hay Rosetta, la x64.
    if (archArg !== "x64") {
      const nativeV = tryRun(arm, ["-v"]);
      console.log(`[node] arm64 -v → ${nativeV ?? "no ejecutable"}`);
      if (nativeV !== `v${NODE_VERSION}`) {
        throw new Error(`el Node arm64 no responde v${NODE_VERSION} (respondió ${nativeV})`);
      }
    }
    if (archArg !== "arm64") {
      const x64V = tryRun("arch", ["-x86_64", x64, "-v"]);
      console.log(`[node] x64 (Rosetta) -v → ${x64V ?? "no disponible (instala Rosetta para probarlo)"}`);
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(`[node] ERROR: ${err.message}`);
  process.exit(1);
});
