/**
 * Prepara el binario de **opencode** que la app lanza como sidecar (rama `opencode`).
 *
 * Descarga la release oficial de `anomalyco/opencode` para la plataforma actual,
 * verifica su SHA-256 contra el `SHA256SUMS` de la release y deja el ejecutable
 * donde Tauri lo espera para `externalBin` (`<nombre>-<triple>`):
 *
 *   src-tauri/binaries/opencode-x86_64-unknown-linux-gnu      (Linux x64)
 *   src-tauri/binaries/opencode-aarch64-unknown-linux-gnu     (Linux arm64)
 *   src-tauri/binaries/opencode-aarch64-apple-darwin          (macOS arm64)
 *   src-tauri/binaries/opencode-x86_64-apple-darwin           (macOS x64)
 *   src-tauri/binaries/opencode-universal-apple-darwin        (lipo de las dos;
 *     lo exige `--target universal-apple-darwin`, que es el build por defecto)
 *
 * Por qué el binario y no un bundle: opencode es un programa Bun-compiled que
 * incluye su propio runtime, la web UI y el snapshot de modelos. `npm run
 * build-sidecar` (esbuild + Node) es solo para Pi; esto es otro motor.
 *
 * Versión **pineada** (D-O11): el adaptador de eventos del frontend depende de
 * la versión. Se cambia en `src-tauri/engines/bundled.json` (única fuente) y se
 * vuelve a correr el script. `OPENCODE_VERSION` en el entorno sigue mandando.
 *
 * Idempotente: si el sello (versión + SHA-256 del asset) coincide, no descarga.
 * Uso: node scripts/fetch-opencode.mjs [--arch all|arm64|x64] [--force]
 *   `all` (por defecto) baja las dos slices y, en macOS, deja el universal por
 *   `lipo`. Un build nativo (`--arch arm64`) solo baja la suya (mitad de MB).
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

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const OUT = join(ROOT, "src-tauri", "binaries");
/** Única fuente de la versión empaquetada: el frontend (`src/opencode/lib/*`) se validó contra ella. */
const BUNDLED = JSON.parse(readFileSync(join(ROOT, "src-tauri", "engines", "bundled.json"), "utf8"));
const OPENCODE_VERSION = process.env.OPENCODE_VERSION || BUNDLED.opencode.version;
const BASE = `https://github.com/anomalyco/opencode/releases/download/v${OPENCODE_VERSION}`;

/** Assets de la release por plataforma/arquitectura. */
const TARGETS = {
  linux: [
    { arch: "x64", triple: "x86_64-unknown-linux-gnu", asset: "opencode-linux-x64.tar.gz", kind: "tar" },
    { arch: "arm64", triple: "aarch64-unknown-linux-gnu", asset: "opencode-linux-arm64.tar.gz", kind: "tar" },
  ],
  darwin: [
    { arch: "arm64", triple: "aarch64-apple-darwin", asset: "opencode-darwin-arm64.zip", kind: "zip" },
    { arch: "x64", triple: "x86_64-apple-darwin", asset: "opencode-darwin-x64.zip", kind: "zip" },
  ],
};

const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");

async function fetchBuffer(url) {
  const res = await fetch(url, { redirect: "follow" });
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

/** `--arch all|arm64|x64` (por defecto `all`: las dos slices + universal en macOS). */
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
  const platform = process.platform;
  const all = TARGETS[platform];
  if (!all) throw new Error(`plataforma no soportada: ${platform}`);
  const archArg = parseArchArg();
  const targets = archArg === "all" ? all : all.filter((entry) => entry.arch === archArg);
  const force = process.argv.includes("--force");

  mkdirSync(OUT, { recursive: true });

  console.log(`[opencode] release v${OPENCODE_VERSION} (${platform})`);
  const sums = parseShasums((await fetchBuffer(`${BASE}/SHA256SUMS`)).toString("utf8"));
  const work = mkdtempSync(join(tmpdir(), "pi-opencode-"));

  try {
    for (const { arch, triple, asset, kind } of targets) {
      const expected = sums.get(asset);
      if (!expected) throw new Error(`${asset} no aparece en SHA256SUMS`);

      const dest = join(OUT, `opencode-${triple}`);
      const stamp = join(OUT, `opencode-${triple}.stamp`);
      const want = `${OPENCODE_VERSION} ${expected}`;
      if (!force && existsSync(dest) && existsSync(stamp) && readFileSync(stamp, "utf8").trim() === want) {
        console.log(`[opencode] ${triple}: ya preparado (v${OPENCODE_VERSION}), se omite`);
        continue;
      }

      console.log(`[opencode] descargando ${asset} …`);
      const archive = await fetchBuffer(`${BASE}/${asset}`);
      const got = sha256(archive);
      if (got !== expected) {
        throw new Error(`SHA-256 no coincide para ${asset}: esperado ${expected}, obtenido ${got}`);
      }

      const archivePath = join(work, asset);
      writeFileSync(archivePath, archive);
      if (kind === "tar") execFileSync("tar", ["-xzf", archivePath, "-C", work, "opencode"]);
      else execFileSync("unzip", ["-o", "-q", archivePath, "opencode", "-d", work]);

      copyFileSync(join(work, "opencode"), dest);
      chmodSync(dest, 0o755);
      writeFileSync(stamp, want + "\n");
      console.log(`[opencode] ${triple}: listo (${(archive.length / 1024 / 1024).toFixed(1)} MB comprimido)`);
    }

    // Comprobación de versión solo para el binario del host: los de otra
    // arquitectura no se pueden ejecutar aquí (qemu); quedan verificados por SHA-256.
    const host = targets.find((t) => t.arch === process.arch);
    if (host) {
      const out = tryRun(join(OUT, `opencode-${host.triple}`), ["--version"]);
      console.log(`[opencode] ${host.triple} --version → ${out ?? "no ejecutable"}`);
      if (out !== `opencode v${OPENCODE_VERSION}`) {
        throw new Error(
          `el binario no responde "opencode v${OPENCODE_VERSION}" (respondió ${JSON.stringify(out)})`,
        );
      }
    } else {
      console.log(`[opencode] aviso: no hay asset para ${platform}/${process.arch}`);
    }

    // Universal: con `--target universal-apple-darwin` Tauri resuelve cada
    // `externalBin` como `<nombre>-universal-apple-darwin`, así que hay que
    // dejar también la fusión (lipo) de las dos slices, igual que el Node.
    // Solo con `--arch all`: un build nativo no la necesita.
    if (platform === "darwin" && archArg === "all") {
      const arm = join(OUT, "opencode-aarch64-apple-darwin");
      const x64 = join(OUT, "opencode-x86_64-apple-darwin");
      const universal = join(OUT, "opencode-universal-apple-darwin");
      execFileSync("lipo", ["-create", arm, x64, "-output", universal]);
      chmodSync(universal, 0o755);

      const archs = tryRun("lipo", ["-archs", universal]) ?? "?";
      console.log(`[opencode] universal: ${archs}`);
      if (!archs.includes("arm64") || !archs.includes("x86_64")) {
        throw new Error(`el binario universal no tiene las dos slices (${archs})`);
      }

      // El universal tiene que **ejecutarse** en las dos arquitecturas: arm64
      // nativo y x64 por Rosetta (si está instalado; si no, se avisa).
      const armV = tryRun(universal, ["--version"]);
      const x64V = tryRun("arch", ["-x86_64", universal, "--version"]);
      console.log(`[opencode] universal arm64 --version → ${armV ?? "no ejecutable"}`);
      console.log(
        `[opencode] universal x64 (Rosetta) --version → ${x64V ?? "no disponible (instala Rosetta para probarlo)"}`,
      );
      for (const [label, out] of [
        ["arm64", armV],
        ["x64", x64V],
      ]) {
        if (out != null && out !== `opencode v${OPENCODE_VERSION}`) {
          throw new Error(
            `la slice ${label} del universal no responde "opencode v${OPENCODE_VERSION}" (respondió ${JSON.stringify(out)})`,
          );
        }
      }
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(`[opencode] ERROR: ${err.message}`);
  process.exit(1);
});
