import ReactDOM from "react-dom/client";
import { lazy, Suspense, type ReactNode } from "react";
import { invoke } from "@tauri-apps/api/core";
import App from "./App";
import ErrorBoundary from "./components/ErrorBoundary";
import UpdateDialog from "./components/UpdateDialog";
import { applyTheme, getStoredTheme } from "./lib/theme";
import { mlxAvailable, readEngine, saveEngine, type Engine } from "./lib/engine";
import { autoCheck } from "./lib/updater";
import "./index.css";

// Tema antes del primer render: sin destello del tema contrario al arrancar.
applyTheme(getStoredTheme());

/**
 * Segundo, tercer y cuarto motor, cargados aparte.
 *
 * `App` de Pi se importa de forma **estática**: el arranque de la app de
 * siempre no cambia. Los shells de opencode, llama.cpp y MLX solo se descargan cuando
 * son el motor elegido, así que el chunk de Pi no crece (fase O0a del plan, L1 del
 * plan de llama.cpp y M5 del plan de MLX).
 */
const OpenCodeApp = lazy(() => import("./opencode/App"));
const LlamaApp = lazy(() => import("./llama/App"));
const MlxApp = lazy(() => import("./mlx/App"));

function Boot({ label }: { label: string }) {
  return (
    <div className="grid h-screen place-items-center bg-zinc-950">
      <div className="font-mono text-[0.75rem] uppercase tracking-[0.3em] text-zinc-600">
        {label}
      </div>
    </div>
  );
}

const root = ReactDOM.createRoot(document.getElementById("root") as HTMLElement);

const engine = readEngine();

/** Comando Rust que para el proceso de cada motor con servidor (Pi no tiene). */
const STOP_COMMAND: Partial<Record<Engine, string>> = {
  opencode: "oc_stop",
  llama: "llama_stop",
  mlx: "mlx_stop",
};

/**
 * Atajo **solo de desarrollo**: `Ctrl+Shift+E` recorre los motores sin cerrar la app
 * (escribe la elección de sesión y recarga). MLX entra en el ciclo solo si el equipo
 * lo soporta. **llama y mlx están ocultos en la interfaz** (2026-12-18), pero el ciclo
 * los incluye a propósito: es la vía de dev para seguir probándolos. No entra en la
 * build de producción (`import.meta.env.DEV`) y no toca `App.tsx`.
 */
function installEngineToggle(current: Engine) {
  if (!import.meta.env.DEV) return;
  window.addEventListener("keydown", (event) => {
    if (!event.ctrlKey || !event.shiftKey || event.key.toLowerCase() !== "e") return;
    event.preventDefault();
    void (async () => {
      const order: Engine[] = ["pi", "opencode", "llama"];
      if (await mlxAvailable()) order.push("mlx");
      const next = order[(order.indexOf(current) + 1) % order.length];
      // Al salir de un motor con servidor en Rust hay que parar su proceso antes
      // de recargar: el shell nuevo no lo conoce y Rust lo posee.
      const stop = STOP_COMMAND[current];
      if (stop) {
        try {
          await invoke(stop);
        } catch {
          // Sin Tauri o sin servidor: se recarga igual.
        }
      }
      saveEngine(next);
      window.location.reload();
    })();
  });
}

installEngineToggle(engine);

/**
 * Renderiza el motor activo junto al diálogo de actualización compartido
 * (docs/plan-actualizaciones.md): así los cuatro motores lo tienen sin
 * duplicarlo en cada shell (llama y mlx no tienen menú ⋮).
 */
function renderEngine(node: ReactNode) {
  root.render(
    <>
      {node}
      <UpdateDialog />
    </>,
  );
}

if (engine === "opencode") {
  renderEngine(
    <ErrorBoundary label="motor opencode">
      <Suspense fallback={<Boot label="cargando motor opencode…" />}>
        <OpenCodeApp />
      </Suspense>
    </ErrorBoundary>,
  );
} else if (engine === "llama") {
  renderEngine(
    <ErrorBoundary label="motor llama.cpp">
      <Suspense fallback={<Boot label="cargando motor llama.cpp…" />}>
        <LlamaApp />
      </Suspense>
    </ErrorBoundary>,
  );
} else if (engine === "mlx") {
  renderEngine(
    <ErrorBoundary label="motor MLX">
      <Suspense fallback={<Boot label="cargando motor MLX…" />}>
        <MlxApp />
      </Suspense>
    </ErrorBoundary>,
  );
} else {
  renderEngine(
    <ErrorBoundary label="motor pi">
      <App />
    </ErrorBoundary>,
  );
}

// Chequeo de actualizaciones al arrancar (en cada lanzamiento; en desarrollo no hace nada).
autoCheck();
