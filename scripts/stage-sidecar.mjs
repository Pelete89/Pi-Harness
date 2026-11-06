/**
 * Prepara el sidecar para empaquetarlo (M1.7 / D-M5). Genera `src-tauri/sidecar/`:
 *   - pi-bridge/piBridge.mjs  (salida de esbuild, `npm run build-sidecar`)
 *   - node_modules/…          dependencias de producción de @earendil-works/pi-coding-agent,
 *                             con la MISMA ruta que en el proyecto.
 *
 * Por qué así: el bridge es ESM y ESM no usa NODE_PATH; resuelve Pi subiendo por los
 * directorios hasta encontrar un node_modules. Por eso el staging conserva esa forma.
 * Las versiones son las instaladas en node_modules (lockfile); no hace falta red.
 *
 * Node ≥ 20.11 (import.meta.dirname no se usa; se calcula la ruta desde import.meta.url).
 */
import {
  cpSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
} from "node:fs";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const ENTRY = "@earendil-works/pi-coding-agent";
const OUT = join(ROOT, "src-tauri", "sidecar");
const BRIDGE_SRC = join(ROOT, "pi-bridge", "piBridge.mjs");

// Carpetas que no hacen falta en runtime (ahorro de tamaño, R-18).
const SKIP_DIRS = new Set([
  "examples",
  "docs",
  "test",
  "tests",
  "__tests__",
  ".github",
  "node_modules", // las dependencias anidadas se copian al visitarlas, con su ruta
]);
// Ficheros que solo sirven para depurar o tipar (≈46 MB en Pi): no se ejecutan.
const SKIP_FILES = /\.(map|d\.ts)$/;

const copied = new Set();
const missing = [];

const readPkg = (dir) => JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));

/** Resuelve `name` desde `fromDir` como Node: sube por los node_modules dentro del proyecto. */
function resolvePkg(fromDir, name) {
  let dir = fromDir;
  while (dir.startsWith(ROOT)) {
    const candidate = join(dir, "node_modules", name);
    if (existsSync(join(candidate, "package.json"))) return candidate;
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

function copyPackage(srcDir, destDir) {
  mkdirSync(dirname(destDir), { recursive: true });
  cpSync(srcDir, destDir, {
    recursive: true,
    dereference: true,
    filter: (src) => {
      const st = statSync(src);
      if (st.isDirectory()) return !SKIP_DIRS.has(basename(src));
      return !SKIP_FILES.test(src);
    },
  });
}

/** Recorre el grafo de dependencias de producción y copia cada paquete una vez. */
function visit(pkgDir) {
  const rel = relative(ROOT, pkgDir);
  if (copied.has(rel)) return;
  copied.add(rel);
  copyPackage(pkgDir, join(OUT, rel));

  const pkg = readPkg(pkgDir);
  const optional = pkg.optionalDependencies ?? {};
  for (const name of Object.keys({ ...pkg.dependencies, ...optional })) {
    const dep = resolvePkg(pkgDir, name);
    if (dep) visit(dep);
    else if (!(name in optional)) missing.push(`${name} (requerido por ${rel.split(sep).join("/")})`);
  }
}

function dirBytes(dir) {
  let total = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, entry.name);
    total += entry.isDirectory() ? dirBytes(p) : statSync(p).size;
  }
  return total;
}

// --- main ---------------------------------------------------------------

if (!existsSync(BRIDGE_SRC)) {
  console.error("[stage-sidecar] falta pi-bridge/piBridge.mjs. Ejecuta `npm run build-sidecar`.");
  process.exit(1);
}
const entry = resolvePkg(ROOT, ENTRY);
if (!entry) {
  console.error(`[stage-sidecar] ${ENTRY} no está instalado. Ejecuta \`npm ci\`.`);
  process.exit(1);
}

rmSync(OUT, { recursive: true, force: true });
mkdirSync(join(OUT, "pi-bridge"), { recursive: true });
copyFileSync(BRIDGE_SRC, join(OUT, "pi-bridge", "piBridge.mjs"));
visit(entry);

if (missing.length > 0) {
  console.error("[stage-sidecar] dependencias no encontradas en node_modules:");
  for (const m of missing) console.error(`  - ${m}`);
  console.error("Ejecuta `npm ci` y vuelve a intentarlo.");
  process.exit(1);
}

const mb = (dirBytes(OUT) / 1e6).toFixed(1);
console.log(`[stage-sidecar] ${copied.size} paquetes, ${mb} MB → src-tauri/sidecar/`);
