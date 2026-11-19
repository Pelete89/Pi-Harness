#!/usr/bin/env node
/**
 * Prototipo L0 de `llama_detect()` en Node.
 *
 * Este archivo **no** es la implementación final: la detección definitiva vive
 * en Rust (`src-tauri/src/llama_detect.rs`, D-L25). Sirve para cerrar el spike
 * de L0 sin tocar el sistema:
 *
 * - enumera GPUs por sysfs (`class` `0x0300…`) y tabla propia de `pciId` (D-L26);
 * - lee ICDs de Vulkan y deriva driver/gfx como **pista**, no verdad;
 * - comprueba runtime por `dlopen` (aquí se usa `python3` como stand-in de `dlopen`
 *   porque Node no puede abrir un `.so` arbitrario sin FFI);
 * - distingue tres estados por backend (D-L31): compatible ahora, hace falta
 *   descargar, no soportado;
 * - permite `--fake-icd` para simular los tres estados sin hardware ROCm (D-L36).
 *
 * No hace red ni descargas. No escribe la preferencia de backend.
 */

import { accessSync, constants, existsSync, readdirSync, readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { homedir, platform } from "node:os";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";

export const PINNED_VERSION = process.env.LLAMA_VERSION || "b12521";
export const DATA_DIR =
  process.env.LLAMA_DATA_DIR || join(homedir(), ".local", "share", "pi-harness", "llama");
export const PLUGIN_DIR = join(DATA_DIR, PINNED_VERSION);

/**
 * Tabla propia por `pciId`. No depende de `lspci` (puede no estar instalado).
 * Es intencionadamente corta: para GPU nuevas se añade la entrada al subir la
 * versión pineada, igual que la copia de `DEFAULT_MODEL` del sidecar.
 */
const PCI_TABLE = {
  "1002:1900": { name: "AMD Radeon 780M Graphics", vendor: "amd", gfx: "gfx1103" },
  "1002:1500": { name: "AMD Radeon 780M Graphics", vendor: "amd", gfx: "gfx1103" },
  "1002:1636": { name: "AMD Radeon Graphics", vendor: "amd", gfx: "gfx1030" },
  "1002:1638": { name: "AMD Radeon Graphics", vendor: "amd", gfx: "gfx1036" },
  "1002:15f4": { name: "AMD Radeon Graphics", vendor: "amd", gfx: "gfx1036" },
  "8086:7d55": { name: "Intel UHD Graphics", vendor: "intel", gfx: null },
  "10de:2206": { name: "NVIDIA GeForce RTX 3080", vendor: "nvidia", gfx: null },
};

/**
 * Targets oficialmente soportados por el plugin ROCm pineado. La lista se
 * revisa al subir `b12521`. No se incluye `gfx1103`: en la máquina de desarrollo
 * es una iGPU que solo funciona con override explícito (D-L27).
 */
const ROCM_OFFICIAL_TARGETS = new Set([
  "gfx900",
  "gfx906",
  "gfx908",
  "gfx90a",
  "gfx940",
  "gfx941",
  "gfx942",
  "gfx1010",
  "gfx1012",
  "gfx1030",
  "gfx1031",
  "gfx1032",
  "gfx1034",
  "gfx1035",
  "gfx1036",
  "gfx1100",
  "gfx1101",
  "gfx1102",
  "gfx1151",
  "gfx1152",
]);

const ROCM_OVERRIDE_FOR = {
  gfx1103: "11.0.2",
};

const PLUGIN_NAMES = {
  vulkan: "libggml-vulkan.so",
  rocm: "libggml-hip.so",
  metal: "libggml-metal.dylib",
};

const PLUGIN_SIZE_MB = {
  vulkan: 35.2,
  rocm: 270.5,
};

const ICD_DIRS = [
  "/usr/share/vulkan/icd.d",
  join(homedir(), ".local", "share", "vulkan", "icd.d"),
];

const ICD_DRIVER_MAP = {
  radeon: "radv",
  intel: "anv",
  nvidia: "nvidia",
  nouveau: "nouveau",
  freedreno: "freedreno",
  asahi: "asahi",
  panvk: "panvk",
  lvp: "lvp",
  virtio: "virtio",
  gfxstream: "gfxstream",
};

const ICD_NAME_GFX = {
  radv_phoenix: "gfx1103",
  radv_v3: "gfx1030",
  radv_v2: "gfx1036",
};

function vendorFromPciId(pciId) {
  const vendor = pciId.split(":")[0];
  if (vendor === "1002") return "amd";
  if (vendor === "8086") return "intel";
  if (vendor === "10de") return "nvidia";
  return vendor;
}

function driverFromIcd(icd) {
  if (!icd) return null;
  const base = basename(icd.libraryPath || icd.library_path || "").replace(/^libvulkan_/, "").replace(/\.so$/, "");
  return ICD_DRIVER_MAP[base] || base;
}

function gfxFromIcdName(name) {
  return ICD_NAME_GFX[name || ""] || null;
}

function readIcds(dir) {
  const out = [];
  if (!dir || !existsSync(dir)) return out;
  for (const file of readdirSync(dir)) {
    if (!file.endsWith(".json")) continue;
    try {
      const raw = JSON.parse(readFileSync(join(dir, file), "utf8"));
      const icd = raw.ICD || {};
      out.push({
        name: basename(file, ".json"),
        driver: driverFromIcd(icd),
        libraryPath: icd.library_path || null,
        apiVersion: icd.api_version || null,
        path: join(dir, file),
      });
    } catch {
      // ICD mal formado: se ignora, igual que en la implementación Rust.
    }
  }
  return out;
}

function scanSysfsGpus() {
  const gpus = [];
  if (process.platform !== "linux") return gpus;
  const devicesDir = "/sys/bus/pci/devices";
  if (!existsSync(devicesDir)) return gpus;
  for (const entry of readdirSync(devicesDir)) {
    const path = join(devicesDir, entry);
    try {
      const pciClass = readFileSync(join(path, "class"), "utf8").trim();
      if (!pciClass.startsWith("0x0300")) continue;
      const vendor = readFileSync(join(path, "vendor"), "utf8").trim().toLowerCase();
      const device = readFileSync(join(path, "device"), "utf8").trim().toLowerCase();
      const pciId = `${vendor.replace("0x", "")}:${device.replace("0x", "")}`;
      const known = PCI_TABLE[pciId] || { name: `GPU ${pciId}`, vendor: vendorFromPciId(pciId), gfx: null };
      gpus.push({
        name: known.name,
        pciId,
        vendor: known.vendor,
        vramMB: null,
        driver: null,
        gfx: known.gfx || null,
        gfxEstimado: false,
      });
    } catch {
      // Dispositivo PCI sin sysfs accesible: se omite.
    }
  }
  return gpus;
}

function scanMacGpus() {
  if (process.platform !== "darwin") return [];
  const out = spawnSync("system_profiler", ["SPDisplaysDataType", "-json"], {
    encoding: "utf8",
    timeout: 5000,
  });
  if (out.status !== 0) return [];
  try {
    const parsed = JSON.parse(out.stdout);
    const types = parsed.SPDisplaysDataType || [];
    const gpus = [];
    for (const type of types) {
      for (const card of type.spx_type || []) {
        const name = card._name || "GPU";
        const vendor = card.spd_vendor || "Apple";
        const memory = card.spd_vram || card.spd_l1_cache_memory || null;
        gpus.push({
          name,
          pciId: null,
          vendor: vendor.toLowerCase() === "apple" ? "apple" : vendor.toLowerCase(),
          vramMB: null,
          driver: null,
          gfx: null,
          gfxEstimado: false,
          memory,
        });
      }
    }
    return gpus;
  } catch {
    return [];
  }
}

function chooseIcdForGpu(gpu, icds) {
  const wanted = {
    amd: ["radv"],
    intel: ["anv"],
    nvidia: ["nvidia"],
  }[gpu.vendor];
  if (wanted) {
    const hit = icds.find((icd) => wanted.includes(icd.driver));
    if (hit) return hit;
  }
  return icds[0] || null;
}

/**
 * Stand-in de `dlopen()` para L0. La implementación Rust usará `dlopen` real.
 * Devuelve `null` si el helper no está disponible; el caller lo trata como
 * no-runtime para mantener el veredicto accionable.
 */
function dlopen(name) {
  if (process.platform !== "linux") return null;
  const code = `
import ctypes, sys
try:
    ctypes.CDLL(sys.argv[1], mode=ctypes.RTLD_GLOBAL)
    print("ok")
except OSError:
    print("fail")
`;
  const r = spawnSync("python3", ["-c", code, name], { encoding: "utf8", timeout: 3000 });
  if (r.status !== 0) return null;
  return r.stdout.trim() === "ok";
}

function kfdAccessible() {
  const path = "/dev/kfd";
  if (!existsSync(path)) return false;
  try {
    // Distingue "existe" de "existe pero no se puede abrir" (grupo `render`/`video`).
    accessSync(path, constants.R_OK | constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

function pluginExists(backend) {
  const name = PLUGIN_NAMES[backend];
  if (!name) return false;
  return existsSync(join(PLUGIN_DIR, backend, name));
}

function rocmTargets(gfx) {
  return ROCM_OFFICIAL_TARGETS.has(gfx);
}

function rocmOverride(gfx) {
  return ROCM_OVERRIDE_FOR[gfx] || null;
}

function backendState({ backend, gpu, runtime, plugins, kfd, plat }) {
  if (backend === "cpu") {
    return { state: "compatible_ahora", reason: "base del paquete" };
  }

  if (backend === "metal") {
    if (plat !== "darwin") {
      return { state: "no_aplicable", reason: "solo macOS" };
    }
    return { state: "compatible_ahora", reason: "Metal en macOS va en la base" };
  }

  if (backend === "vulkan") {
    if (!runtime.vulkan) {
      return { state: "no_soportado", reason: "libvulkan.so.1 no resoluble" };
    }
    if (!gpu.driver) {
      return { state: "no_soportado", reason: "sin ICD Vulkan" };
    }
    if (plugins.vulkan) {
      return { state: "compatible_ahora", reason: `ICD ${gpu.driver}` };
    }
    return {
      state: "falta_descargar",
      reason: `ICD ${gpu.driver}`,
      sizeMB: PLUGIN_SIZE_MB.vulkan,
    };
  }

  if (backend === "rocm") {
    if (plat !== "linux") {
      return { state: "no_aplicable", reason: "solo Linux en v1" };
    }
    if (!kfd) {
      return { state: "no_soportado", reason: "/dev/kfd no accesible" };
    }
    const missing = ["amdhip64", "rocblas", "hipblas"].filter((lib) => !runtime.rocm[lib]);
    if (missing.length) {
      return {
        state: "no_soportado",
        reason: `falta ${missing.map((lib) => `lib${lib}.so`).join(", ")}`,
        override: rocmOverride(gpu.gfx),
      };
    }
    if (!gpu.gfx) {
      return { state: "no_soportado", reason: "gfx desconocido" };
    }
    if (rocmTargets(gpu.gfx)) {
      if (plugins.rocm) {
        return { state: "compatible_ahora", reason: `runtime + plugin, gfx ${gpu.gfx}` };
      }
      return {
        state: "falta_descargar",
        reason: `runtime presente, gfx ${gpu.gfx}`,
        sizeMB: PLUGIN_SIZE_MB.rocm,
      };
    }
    const override = rocmOverride(gpu.gfx);
    return {
      state: "no_soportado",
      reason: `gfx ${gpu.gfx} no está en la lista de targets`,
      override,
    };
  }

  if (backend === "cuda") {
    return { state: "no_aplicable", reason: "fuera de v1, solo informativo" };
  }

  return { state: "no_soportado", reason: "backend no admitido en v1" };
}

export async function llamaDetect(opts = {}) {
  const plat = opts.fake?.platform || process.platform;
  const gpus = opts.fake?.gpus || (plat === "linux" ? scanSysfsGpus() : plat === "darwin" ? scanMacGpus() : []);
  const icds = opts.fake?.icdDir ? readIcds(opts.fake.icdDir) : ICD_DIRS.flatMap(readIcds);

  const runtime = opts.fake?.runtime || {
    vulkan: dlopen("libvulkan.so.1") ?? false,
    rocm: {
      amdhip64: dlopen("libamdhip64.so.7") ?? false,
      rocblas: dlopen("librocblas.so.5") ?? false,
      hipblas: dlopen("libhipblas.so.3") ?? false,
    },
  };

  const plugins = opts.fake?.plugins || {
    vulkan: pluginExists("vulkan"),
    rocm: pluginExists("rocm"),
    metal: false,
  };

  const kfd = opts.fake?.kfdAccessible ?? kfdAccessible();

  const detectedGpus = gpus.map((gpu) => {
    const icd = chooseIcdForGpu(gpu, icds);
    const driver = gpu.driver || icd?.driver || driverFromIcd(icd) || null;
    const gfx = gpu.gfx || PCI_TABLE[gpu.pciId]?.gfx || gfxFromIcdName(icd?.name) || null;
    const gfxEstimado = gpu.gfxEstimado ?? Boolean(gfx && gfxFromIcdName(icd?.name));
    const normalized = { ...gpu, driver, gfx, gfxEstimado };

    const backends = {};
    for (const backend of ["vulkan", "rocm", "metal", "cuda", "cpu"]) {
      backends[backend] = backendState({ backend, gpu: normalized, runtime, plugins, kfd, plat });
    }

    return {
      name: normalized.name,
      pciId: normalized.pciId,
      vendor: normalized.vendor,
      vramMB: normalized.vramMB ?? null,
      driver,
      gfx,
      gfxEstimado,
      backends,
    };
  });

  // CPU siempre es compatible, así que no puede ganar la recomendación mientras
  // haya una GPU con un backend GPU utilizable (aunque falte descargar el plugin).
  const gpuPriority = ["rocm", "vulkan", "metal"];
  let recommended = null;
  for (const backend of gpuPriority) {
    if (detectedGpus.some((gpu) => gpu.backends[backend]?.state === "compatible_ahora")) {
      recommended = backend;
      break;
    }
  }
  if (!recommended) {
    for (const backend of gpuPriority) {
      if (detectedGpus.some((gpu) => gpu.backends[backend]?.state === "falta_descargar")) {
        recommended = backend;
        break;
      }
    }
  }
  if (!recommended) recommended = "cpu";

  const cpuOnly =
    detectedGpus.length === 0 ||
    detectedGpus.every((gpu) =>
      ["vulkan", "rocm", "metal"].every((backend) => {
        const state = gpu.backends[backend]?.state;
        return state === "no_aplicable" || state === "no_soportado";
      })
    );

  return {
    gpus: detectedGpus,
    recommended,
    cpuOnly,
    detectadoEn: Date.now(),
    verificado: null,
    version: PINNED_VERSION,
    pluginDir: PLUGIN_DIR,
    dlopenHelper: opts.fake?.runtime ? "fake" : "python3",
  };
}

async function main() {
  const fakeIcd = process.argv.includes("--fake-icd");
  const result = await llamaDetect({
    fake: fakeIcd
      ? {
          platform: "linux",
          gpus: [
            {
              name: "Fake AMD Radeon 780M Graphics",
              pciId: "1002:1900",
              vendor: "amd",
              vramMB: 24015,
              driver: "radv",
              gfx: "gfx1103",
              gfxEstimado: true,
            },
          ],
          runtime: {
            vulkan: true,
            rocm: {
              amdhip64: false,
              rocblas: false,
              hipblas: false,
            },
          },
          plugins: { vulkan: false, rocm: false, metal: false },
          kfdAccessible: true,
        }
      : undefined,
  });
  console.log(JSON.stringify(result, null, 2));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(`[llama-detect] ERROR: ${err.message}`);
    process.exit(1);
  });
}
