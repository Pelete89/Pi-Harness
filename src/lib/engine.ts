/**
 * Selector de motor de la app.
 *
 * `pi` es el de defecto (lo que hay hoy). `opencode`, `llama` y `mlx` se cargan
 * aparte (`React.lazy` en `src/main.tsx`) y solo cuando son el motor elegido.
 *
 * **Motores ocultos (2026-12-18)**: `llama` y `mlx` están fuera de la interfaz
 * (`HIDDEN_ENGINES`): el conmutador solo ofrece pi y opencode, y una elección
 * **guardada** (localStorage) o de build (VITE_ENGINE) con un motor oculto cae a
 * `pi` al arrancar. Siguen accesibles en dev con el atajo `Ctrl+Shift+E`, que
 * escribe la elección en `sessionStorage` (la fuente viva gana y no se filtra).
 *
 * Precedencia (de más a menos):
 *   1. `sessionStorage` — elección explícita viva (sobrevive a las recargas de la
 *      webview: es lo que aplica el conmutador al cambiar de motor).
 *   2. `localStorage`   — **la última elección recordada**: es lo que hace que la
 *      app vuelva a abrir con el motor con el que se cerró.
 *   3. `VITE_ENGINE`    — bandera de build/dev (`npm run tauri-dev-opencode`),
 *      solo cuando no hay ninguna elección guardada (perfil nuevo).
 *   4. `"pi"`.
 *
 * Por qué la elección guardada gana a `VITE_ENGINE`: `tauri-dev-opencode` fija la
 * bandera de build, y si esta ganara, elegir «pi» recargaría en opencode otra vez
 * (bucle stop→start). La bandera solo sirve para el primer arranque de un perfil.
 */

import { invoke } from "@tauri-apps/api/core";
import { inTauri } from "./platform";

export type Engine = "pi" | "opencode" | "llama" | "mlx";

const KEY = "pi-harness:engine";

let mlxAvailability: Promise<boolean> | null = null;

/**
 * ¿Se ofrece el motor MLX en este equipo? Solo macOS Apple Silicon: lo decide Rust
 * (`mlx_available`). Sin Tauri (navegador de desarrollo) o si el comando falla, `false`.
 * Se cachea: el conmutador lo pregunta en cada sidebar.
 */
export function mlxAvailable(): Promise<boolean> {
  mlxAvailability ??= (async () => {
    if (!inTauri()) return false;
    try {
      const result = await invoke<{ available: boolean }>("mlx_available");
      return result.available === true;
    } catch {
      return false;
    }
  })();
  return mlxAvailability;
}

export function isEngine(value: unknown): value is Engine {
  return value === "pi" || value === "opencode" || value === "llama" || value === "mlx";
}

/**
 * Motores que se ofrecen en la interfaz. `llama` y `mlx` están implementados
 * (planes cerrados) pero **ocultos** por decisión del usuario (2026-12-18) para
 * centrarse en Pi y opencode; para volver a mostrarlos basta quitarlos de aquí.
 */
export const HIDDEN_ENGINES: readonly Engine[] = ["llama", "mlx"];

export function isVisibleEngine(engine: Engine): boolean {
  return !HIDDEN_ENGINES.includes(engine);
}

function readStorage(get: (key: string) => string | null): unknown {
  try {
    return get(KEY);
  } catch {
    // El almacenamiento puede no estar disponible (modo privado, sandbox).
    return undefined;
  }
}

/** Fuentes de la elección de motor (separadas para poder probar la precedencia). */
export interface EngineSources {
  /** Elección viva de esta sesión de la webview. */
  session?: unknown;
  /** Última elección recordada entre arranques. */
  stored?: unknown;
  /** Bandera de build/dev (`VITE_ENGINE`). */
  build?: unknown;
}

/**
 * Precedencia de motores: sesión → recordada → build → `pi`.
 *
 * La elección **viva** (sesión) acepta cualquier motor —así el atajo de dev
 * `Ctrl+Shift+E` sigue llegando a llama/mlx—; la **recordada** y la de build
 * solo aceptan motores visibles, para que un arranque normal no entre en uno
 * oculto aunque la última elección guardada lo fuera.
 */
export function resolveEngine({ session, stored, build }: EngineSources): Engine {
  if (isEngine(session)) return session;
  if (isEngine(stored) && isVisibleEngine(stored)) return stored;
  if (isEngine(build) && isVisibleEngine(build)) return build;
  return "pi";
}

/**
 * Bandera de build (`VITE_ENGINE`). Vite la sustituye en tiempo de compilación;
 * en un contexto sin Vite (tests en Node) `import.meta.env` no existe y se ignora.
 */
function buildFlag(): unknown {
  try {
    return import.meta.env.VITE_ENGINE;
  } catch {
    return undefined;
  }
}

export function readEngine(): Engine {
  return resolveEngine({
    session: readStorage((key) => sessionStorage.getItem(key)),
    stored: readStorage((key) => localStorage.getItem(key)),
    build: buildFlag(),
  });
}

/**
 * Guarda la elección **entre arranques** (la app vuelve a abrir con el motor con
 * el que se cerró) y también en la sesión viva, para que la recarga inmediata la
 * aplique sin depender de `localStorage`.
 */
export function saveEngine(engine: Engine): void {
  for (const storage of availableStorages()) {
    try {
      storage.setItem(KEY, engine);
    } catch {
      // Sin persistencia en ese almacenamiento: el otro (o la bandera) manda.
    }
  }
}

/** Los almacenamientos que existen (acceder a uno bloqueado puede lanzar). */
function availableStorages(): Storage[] {
  const out: Storage[] = [];
  for (const get of [() => localStorage, () => sessionStorage]) {
    try {
      out.push(get());
    } catch {
      // almacenamiento no disponible (modo privado, sandbox)
    }
  }
  return out;
}

/** Olvida la elección de sesión y la persistente. */
export function clearEngine(): void {
  try {
    sessionStorage.removeItem(KEY);
  } catch {
    // idem
  }
  try {
    localStorage.removeItem(KEY);
  } catch {
    // idem
  }
}
