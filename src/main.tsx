import ReactDOM from "react-dom/client";
import { lazy, Suspense } from "react";
import App from "./App";
import ErrorBoundary from "./components/ErrorBoundary";
import { applyTheme, getStoredTheme } from "./lib/theme";
import { readEngine, saveEngine } from "./lib/engine";
import "./index.css";

// Tema antes del primer render: sin destello del tema contrario al arrancar.
applyTheme(getStoredTheme());

/**
 * Segundo motor (rama `opencode`), cargado aparte.
 *
 * `App` de Pi se importa de forma **estática**: el arranque de la app de
 * siempre no cambia. El shell de opencode solo se descarga si la bandera está
 * activa, así que el chunk de Pi no crece (fase O0a del plan).
 */
const OpenCodeApp = lazy(() => import("./opencode/App"));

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
function installEngineToggle(current: "pi" | "opencode") {
  if (!import.meta.env.DEV) return;
  window.addEventListener("keydown", (event) => {
    if (!event.ctrlKey || !event.shiftKey || event.key.toLowerCase() !== "e") return;
    event.preventDefault();
    void (async () => {
      // Al salir de opencode hay que parar el servidor: el shell de Pi no lo conoce
      // y el proceso lo posee Rust (si no, seguiría vivo hasta cerrar la app).
      if (current === "opencode") {
        try {
          const { invoke } = await import("@tauri-apps/api/core");
          await invoke("oc_stop");
        } catch {
          // Sin Tauri o sin servidor: se recarga igual.
        }
      }
      saveEngine(current === "opencode" ? "pi" : "opencode");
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
} else {
  root.render(
    <ErrorBoundary label="motor pi">
      <App />
    </ErrorBoundary>,
  );
}
