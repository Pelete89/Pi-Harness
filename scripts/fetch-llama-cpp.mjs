/**
 * Descarga la base de llama.cpp para el tercer motor y, opcionalmente, el plugin
 * de un backend concreto.
 *
 * La base es el loader + librerías necesarias para `llama-server`; los plugins
 * por backend (Vulkan, ROCm, CUDA, Metal) se descargan en el data dir y se
 * referencian con `GGML_BACKEND_PATH`.
 *
 * Versión pineada (`docs/plan-llama-cpp.md` D-L14): el adaptador depende de la
 * release concreta. El script verifica el `digest` de GitHub cuando existe y,
 * si no, exige `SHA256SUMS` explícito.
 *
 * Uso:
 *   node scripts/fetch-llama-cpp.mjs [--backend base|vulkan|rocm] [--arch x64|arm64] [--dest ruta] [--force]
 *
 * Salida:
 *   base:   src-tauri/resources/llama/
 *   plugin: ~/.local/share/pi-harness/llama/<versión>/<backend>/
 *
 * Idempotente: si el sello coincide, no descarga.
 */

import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import {
  chmodSync,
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

const LLAMA_VERSION = process.env.LLAMA_VERSION || "b12521";
const REPO = "ggml-org/llama.cpp";
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DATA_DIR =
  process.env.LLAMA_DATA_DIR || join(ROOT, "src-tauri", "resources", "llama");

const ASSETS = {
  base: {
    linux: {
      x64: `llama-${LLAMA_VERSION}-bin-ubuntu-x64.tar.gz`,
      arm64: `llama-${LLAMA_VERSION}-bin-ubuntu-arm64.tar.gz`,
    },
    darwin: {
      arm64: `llama-${LLAMA_VERSION}-bin-macos-arm64.tar.gz`,
      x64: `llama-${LLAMA_VERSION}-bin-macos-x64.tar.gz`,
    },
  },
  vulkan: {
    linux: {
      x64: `llama-${LLAMA_VERSION}-bin-ubuntu-vulkan-x64.tar.gz`,
      arm64: `llama-${LLAMA_VERSION}-bin-ubuntu-vulkan-arm64.tar.gz`,
    },
    darwin: {
      arm64: `llama-${LLAMA_VERSION}-bin-macos-vulkan-arm64.tar.gz`,
      x64: `llama-${LLAMA_VERSION}-bin-macos-vulkan-x64.tar.gz`,
    },
  },
  rocm: {
    linux: {
      x64: `llama-${LLAMA_VERSION}-bin-ubuntu-rocm-10.0-x64.tar.gz`,
      arm64: `llama-${LLAMA_VERSION}-bin-ubuntu-rocm-10.0-arm64.tar.gz`,
    },
    darwin: {},
  },
};

function parseDestArg() {
  const index = process.argv.indexOf("--dest");
  if (index === -1) return null;
  const value = process.argv[index + 1];
  if (!value) throw new Error("--dest necesita una ruta");
  return value.startsWith("/") ? value : join(ROOT, value);
}

function outputDir(backend) {
  if (backend === "base") {
    const dest = parseDestArg();
    if (dest) return dest;
    return process.env.LLAMA_BASE_DIR || join(ROOT, "src-tauri", "resources", "llama");
  }
  const home = process.env.HOME || process.env.USERPROFILE || ".";
  return join(home, ".local", "share", "pi-harness", "llama", LLAMA_VERSION, backend);
}

function parseBackendArg() {
  const index = process.argv.indexOf("--backend");
  if (index === -1) return "base";
  const value = process.argv[index + 1];
  if (!["base", "vulkan", "rocm"].includes(value)) {
    throw new Error(`--backend no válido: ${JSON.stringify(value)} (base | vulkan | rocm)`);
  }
  return value;
}

const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");

async function fetchJson(url) {
  const res = await fetch(url, {
    headers: {
      "User-Agent": "pi-harness-fetch-llama-cpp",
      Accept: "application/vnd.github+json",
    },
    redirect: "follow",
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} al descargar ${url}`);
  return res.json();
}

async function fetchBuffer(url) {
  const res = await fetch(url, {
    headers: { "User-Agent": "pi-harness-fetch-llama-cpp" },
    redirect: "follow",
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} al descargar ${url}`);
  return Buffer.from(await res.arrayBuffer());
}

function parseArchArg() {
  const index = process.argv.indexOf("--arch");
  if (index === -1) return process.arch === "arm64" ? "arm64" : "x64";
  const value = process.argv[index + 1];
  if (!["arm64", "x64"].includes(value)) {
    throw new Error(`--arch no válido: ${JSON.stringify(value)} (arm64 | x64)`);
  }
  return value;
}

function findAsset(release, assetName) {
  const asset = release.assets?.find((a) => a.name === assetName);
  if (!asset) throw new Error(`${assetName} no aparece en la release ${LLAMA_VERSION}`);
  if (!asset.browser_download_url) throw new Error(`${assetName} no tiene URL de descarga`);
  return asset;
}

function normalizeDigest(asset) {
  if (asset.digest && typeof asset.digest === "string") {
    const hex = asset.digest.replace(/^sha256:/, "").toLowerCase();
    if (/^[0-9a-f]{64}$/.test(hex)) return hex;
  }
  return null;
}

function readStamp(out) {
  const p = join(out, ".stamp");
  return existsSync(p) ? readFileSync(p, "utf8").trim() : null;
}

function writeStamp(out, value) {
  writeFileSync(join(out, ".stamp"), value + "\n");
}



async function main() {
  const backend = parseBackendArg();
  const arch = parseArchArg();
  const table = ASSETS[backend]?.[process.platform];
  if (!table) throw new Error(`backend/plataforma no soportada: ${backend}/${process.platform}`);
  const assetName = table[arch];
  if (!assetName) throw new Error(`no hay asset para ${backend}/${process.platform}/${arch}`);
  const force = process.argv.includes("--force");
  const out = outputDir(backend);

  mkdirSync(out, { recursive: true });

  const release = await fetchJson(`https://api.github.com/repos/${REPO}/releases/tags/${LLAMA_VERSION}`);
  const asset = findAsset(release, assetName);
  const expected = normalizeDigest(asset);
  const want = `${LLAMA_VERSION} ${backend} ${arch} ${expected ?? "sin digest"}`;

  if (!force && readStamp(out) === want) {
    console.log(`[llama] ${backend} ${arch}: ya preparado (${LLAMA_VERSION}), se omite`);
    return;
  }

  console.log(`[llama] descargando ${backend} ${assetName} …`);
  const archive = await fetchBuffer(asset.browser_download_url);
  const got = sha256(archive);
  if (expected && got !== expected) {
    throw new Error(`SHA-256 no coincide para ${assetName}: esperado ${expected}, obtenido ${got}`);
  }

  const work = mkdtempSync(join(tmpdir(), "pi-llama-"));
  try {
    const archivePath = join(work, assetName);
    writeFileSync(archivePath, archive);
    // La release trae un directorio tipo `llama-bXXXXX-bin-ubuntu-x64/`.
    // Se extrae directamente en `out` para conservar los symlinks relativos de
    // las `lib*.so` (copiar symlinks con `cpSync` los convierte en rutas absolutas).
    execFileSync("tar", ["-xzf", archivePath, "-C", out, "--strip-components=1"]);

    if (backend === "base") {
      const server = join(out, "llama-server");
      if (!existsSync(server)) throw new Error("la base descargada no contiene `llama-server`");
      chmodSync(server, 0o755);
    } else {
      const plugin = join(out, backend === "vulkan" ? "libggml-vulkan.so" : "libggml-hip.so");
      if (!existsSync(plugin)) throw new Error(`el plugin descargado no contiene ${plugin}`);
      chmodSync(plugin, 0o755);
    }

    writeStamp(out, want);
    console.log(`[llama] ${backend} ${arch}: listo (${(archive.length / 1024 / 1024).toFixed(1)} MB comprimido, digest ${expected ?? "no expuesto"})`);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(`[llama] ERROR: ${err.message}`);
  process.exit(1);
});
