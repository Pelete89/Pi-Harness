import ReactDOM from "react-dom/client";
import { lazy, Suspense } from "react";
import App from "./App";
import { applyTheme, getStoredTheme } from "./lib/theme";
import { readEngine } from "./lib/engine";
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

if (readEngine() === "opencode") {
  root.render(
    <Suspense fallback={<Boot label="cargando motor opencode…" />}>
      <OpenCodeApp />
    </Suspense>,
  );
} else {
  root.render(<App />);
}
