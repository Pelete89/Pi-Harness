/**
 * Selector de motor de la app.
 *
 * `pi` es el de defecto (lo que hay hoy). `opencode` está detrás de bandera
 * mientras la rama `opencode` está en desarrollo: `src/main.tsx` solo carga
 * ese shell (con `React.lazy`) cuando la bandera está activa.
 *
 * Precedencia (de más a menos):
 *   1. `sessionStorage` — elección explícita de esta sesión (botón «volver a pi»).
 *   2. `localStorage`   — bandera persistente puesta a mano (devtools o Ajustes).
 *   3. `VITE_ENGINE`    — bandera de build/dev (`npm run tauri-dev-opencode`).
 *   4. `"pi"`.
 *
 * Por qué la elección de sesión gana a `VITE_ENGINE`: `tauri-dev-opencode` fija
 * la bandera de build, y si esta ganara, pulsar «volver a pi» recargaría… en
 * opencode otra vez (bucle stop→start). La bandera de build sigue sirviendo
 * para *arrancar* en opencode cuando no hay elección previa en la sesión.
 */

export type Engine = "pi" | "opencode";

const KEY = "pi-harness:engine";

export function isEngine(value: unknown): value is Engine {
  return value === "pi" || value === "opencode";
}

function readStorage(get: (key: string) => string | null): unknown {
  try {
    return get(KEY);
  } catch {
    // El almacenamiento puede no estar disponible (modo privado, sandbox).
    return undefined;
  }
}

/**
 * Limpieza de una versión anterior: el botón «volver a pi» escribía
 * `localStorage`, y ese valor (solo `pi`) dejaría `tauri-dev-opencode`
 * arrancando siempre en Pi. Ahora la elección va en `sessionStorage`.
 */
function migrateStaleChoice(): void {
  try {
    if (localStorage.getItem(KEY) === "pi") localStorage.removeItem(KEY);
  } catch {
    // idem
  }
}

export function readEngine(): Engine {
  migrateStaleChoice();

  // 1) Lo que el usuario eligió en esta sesión (sobrevive a las recargas).
  const session = readStorage((key) => sessionStorage.getItem(key));
  if (isEngine(session)) return session;

  // 2) Bandera persistente (puesta a mano o desde Ajustes en el futuro).
  const stored = readStorage((key) => localStorage.getItem(key));
  if (isEngine(stored)) return stored;

  // 3) Bandera de build/dev.
  const build = import.meta.env.VITE_ENGINE;
  return isEngine(build) ? build : "pi";
}

/**
 * Cambia el motor para lo que queda de sesión (la UI recarga para aplicarlo).
 * No toca `localStorage`: así `npm run tauri-dev-opencode` vuelve a arrancar en
 * opencode la próxima vez.
 */
export function saveEngine(engine: Engine): void {
  try {
    sessionStorage.setItem(KEY, engine);
  } catch {
    // Sin persistencia: la bandera de build sigue mandando.
  }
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
