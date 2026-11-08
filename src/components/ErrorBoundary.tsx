/**
 * Cortafuegos de render.
 *
 * React 18 desmonta el árbol completo cuando un error de render no se captura,
 * y la ventana se queda **en negro** sin más pistas. Este límite pinta el error
 * (con su pila) y ofrece recargar, para que un fallo de datos no parezca que la
 * app ha muerto.
 */

import { Component, type ErrorInfo, type ReactNode } from "react";

interface Props {
  children: ReactNode;
  /** Etiqueta del shell que envuelve (para el mensaje). */
  label?: string;
}

interface State {
  error: Error | null;
  info: ErrorInfo | null;
}

export default class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null, info: null };

  static getDerivedStateFromError(error: Error): Partial<State> {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    // Queda en la consola del webview (y en el log de `tauri dev` cuando lo imprime).
    console.error("[harness] error de render", error, info.componentStack);
    this.setState({ info });
  }

  render() {
    const { error, info } = this.state;
    if (!error) return this.props.children;

    return (
      <div className="h-screen overflow-auto bg-zinc-950 px-6 py-8">
        <div className="mx-auto max-w-3xl space-y-4">
          <div className="font-mono text-[0.75rem] uppercase tracking-[0.3em] text-red-400">
            pi // harness · {this.props.label ?? "interfaz"} · error
          </div>
          <p className="text-sm text-zinc-300">
            Un error de render ha desmontado la vista. El estado (sesión, servidor) sigue en Rust;
            recarga para volver a pintarla.
          </p>
          <pre className="whitespace-pre-wrap rounded border border-red-500/40 bg-red-500/5 p-3 font-mono text-[0.75rem] text-red-300">
            {error.name}: {error.message}
            {error.stack ? `\n\n${error.stack}` : ""}
          </pre>
          {info?.componentStack && (
            <details className="rounded border border-zinc-800 bg-zinc-900/40 p-3">
              <summary className="cursor-pointer font-mono text-[0.6875rem] uppercase tracking-widest text-zinc-500">
                árbol de componentes
              </summary>
              <pre className="mt-2 whitespace-pre-wrap font-mono text-[0.6875rem] text-zinc-500">
                {info.componentStack}
              </pre>
            </details>
          )}
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="rounded border border-zinc-800 px-3 py-1.5 font-mono text-[0.6875rem] uppercase tracking-[0.2em] text-zinc-200 transition hover:border-amber-600/50 hover:text-amber-300"
            >
              recargar
            </button>
            <button
              type="button"
              onClick={() => this.setState({ error: null, info: null })}
              className="rounded border border-zinc-800 px-3 py-1.5 font-mono text-[0.6875rem] uppercase tracking-[0.2em] text-zinc-500 transition hover:border-zinc-700 hover:text-zinc-300"
            >
              reintentar render
            </button>
          </div>
        </div>
      </div>
    );
  }
}
