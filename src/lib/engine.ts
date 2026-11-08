/**
 * Selector de motor de la app.
 *
 * `pi` es el de defecto (lo que hay hoy). `opencode` está detrás de bandera
 * mientras la rama `opencode` está en desarrollo: `src/main.tsx` solo carga
 * ese shell (con `React.lazy`) cuando la bandera está activa.
 *
 * Orden de resolución: `localStorage` → `VITE_ENGINE` → `"pi"`.
 */

export type Engine = "pi" | "opencode";

const KEY = "pi-harness:engine";

export function isEngine(value: unknown): value is Engine {
  return value === "pi" || value === "opencode";
}

export function readEngine(): Engine {
  try {
    const stored = localStorage.getItem(KEY);
    if (isEngine(stored)) return stored;
  } catch {
    // localStorage puede no estar disponible (modo privado, sandbox).
  }
  const build = import.meta.env.VITE_ENGINE;
  return isEngine(build) ? build : "pi";
}

/** Cambia el motor para el siguiente arranque (la UI no se recarga sola). */
export function saveEngine(engine: Engine): void {
  try {
    localStorage.setItem(KEY, engine);
  } catch {
    // Sin persistencia: la bandera por build sigue funcionando.
  }
}

export function clearEngine(): void {
  try {
    localStorage.removeItem(KEY);
  } catch {
    // idem
  }
}
