import ReactDOM from "react-dom/client";
import { lazy, Suspense } from "react";
import App from "./App";
import ErrorBoundary from "./components/ErrorBoundary";
import { applyTheme, getStoredTheme } from "./lib/theme";
import { readEngine, saveEngine, type Engine } from "./lib/engine";
import "./index.css";

// Tema antes del primer render: sin destello del tema contrario al arrancar.
applyTheme(getStoredTheme());

/**
 * Segundo y tercer motor, cargados aparte.
 *
 * `App` de Pi se importa de forma **estática**: el arranque de la app de
 * siempre no cambia. Los shells de opencode y llama.cpp solo se descargan si la
 * bandera está activa, así que el chunk de Pi no crece (fase O0a del plan y L1
 * del plan de llama.cpp).
 */
const OpenCodeApp = lazy(() => import("./opencode/App"));
const LlamaApp = lazy(() => import("./llama/App"));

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

/**
 * Atajo **solo de desarrollo**: `Ctrl+Shift+E` alterna entre los dos motores sin
 * cerrar la app (escribe la elección de sesión y recarga). No entra en la build
 * de producción (`import.meta.env.DEV`) y no toca `App.tsx`.
 */
function installEngineToggle(current: Engine) {
  if (!import.meta.env.DEV) return;
  const order: Engine[] = ["pi", "opencode", "llama"];
  window.addEventListener("keydown", (event) => {
    if (!event.ctrlKey || !event.shiftKey || event.key.toLowerCase() !== "e") return;
    event.preventDefault();
    void (async () => {
      const next = order[(order.indexOf(current) + 1) % order.length];
      // Al salir de un motor con servidor en Rust hay que parar su proceso antes
      // de recargar: el shell nuevo no lo conoce y Rust lo posee.
      if (current === "opencode" || current === "llama") {
        try {
          const { invoke } = await import("@tauri-apps/api/core");
          await invoke(current === "opencode" ? "oc_stop" : "llama_stop");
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

if (engine === "opencode") {
  root.render(
    <ErrorBoundary label="motor opencode">
      <Suspense fallback={<Boot label="cargando motor opencode…" />}>
        <OpenCodeApp />
      </Suspense>
    </ErrorBoundary>,
  );
} else if (engine === "llama") {
  root.render(
    <ErrorBoundary label="motor llama.cpp">
      <Suspense fallback={<Boot label="cargando motor llama.cpp…" />}>
        <LlamaApp />
      </Suspense>
    </ErrorBoundary>,
  );
} else {
  root.render(
    <ErrorBoundary label="motor pi">
      <App />
    </ErrorBoundary>,
  );
}
