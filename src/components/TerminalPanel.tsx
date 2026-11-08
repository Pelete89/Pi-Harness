/**
 * Panel de terminal compartido por los dos motores (H2 del plan
 * `docs/plan-pi-terminal-y-cambios.md`).
 *
 * El panel solo sabe de xterm: quién le da los bytes y quién manda las teclas lo decide
 * el **transporte** que le pasa cada motor:
 *
 * - Pi: `src/lib/terminalTransport.ts` (Tauri `Channel` + `invoke`, bytes crudos).
 * - opencode: `src/opencode/lib/terminalTransport.ts` (WebSocket del servidor).
 *
 * `xterm` se carga con `import()` **aquí dentro**, así que el chunk de cada motor solo
 * crece lo que mida su adaptador. La paleta sigue el tema de la app (`data-theme`).
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { Loader2, RotateCcw, TerminalSquare, X } from "lucide-react";
import "@xterm/xterm/css/xterm.css";

/** Transporte del terminal: lo implementa cada motor. */
export interface TerminalTransport {
  /** Teclas del usuario hacia el shell. */
  write(data: string): void;
  /** Nuevo tamaño del terminal (columnas/filas). */
  resize(cols: number, rows: number): void;
  /** Cierra la conexión y libera el proceso. */
  close(): void;
}

export interface TerminalHandlers {
  /** Salida del shell: texto (opencode) o bytes crudos (Pi). */
  onData(chunk: string | Uint8Array): void;
  /** El shell terminó (`null` si murió por señal). */
  onExit?(code: number | null): void;
}

export interface TerminalSize {
  cols: number;
  rows: number;
}

export interface TerminalPanelProps {
  open: boolean;
  onClose: () => void;
  /** Línea del encabezado (por defecto «terminal»). */
  title?: string;
  /** Línea secundaria del encabezado (comando · directorio). */
  subtitle?: string | null;
  /** Abre el transporte contra el PTY. */
  connect: (handlers: TerminalHandlers, size: TerminalSize) => Promise<TerminalTransport>;
  /** Cambiarlo recrea el terminal (botón «reiniciar»). */
  restartKey?: number;
  /** Clases de altura del cajón (por defecto 45 %). */
  heightClass?: string;
}

/** Paleta alineada con la UI (oscura) o el tema claro. */
function themeFor(light: boolean) {
  return light
    ? {
        background: "#fafafa",
        foreground: "#27272a",
        cursor: "#b45309",
        selectionBackground: "#fcd34d80",
        black: "#27272a",
        red: "#b91c1c",
        green: "#15803d",
        yellow: "#a16207",
        blue: "#1d4ed8",
        magenta: "#a21caf",
        cyan: "#0e7490",
        white: "#e4e4e7",
        brightBlack: "#71717a",
      }
    : {
        background: "#09090b",
        foreground: "#d4d4d8",
        cursor: "#fbbf24",
        selectionBackground: "#fbbf2440",
        black: "#18181b",
        red: "#f87171",
        green: "#34d399",
        yellow: "#fbbf24",
        blue: "#60a5fa",
        magenta: "#e879f9",
        cyan: "#22d3ee",
        white: "#e4e4e7",
        brightBlack: "#71717a",
      };
}

export default function TerminalPanel({
  open,
  onClose,
  title = "terminal",
  subtitle,
  connect,
  restartKey = 0,
  heightClass = "h-[45%] min-h-[220px]",
}: TerminalPanelProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const transportRef = useRef<TerminalTransport | null>(null);
  const [status, setStatus] = useState<"idle" | "starting" | "ready" | "error">("idle");
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  const restart = useCallback(() => setAttempt((value) => value + 1), []);

  useEffect(() => {
    if (!open) return;
    let disposed = false;
    let observer: ResizeObserver | null = null;
    let resizeTimer: number | undefined;
    let term: { dispose: () => void; write: (data: string | Uint8Array) => void; focus: () => void } | null = null;

    setStatus("starting");
    setError(null);

    (async () => {
      const [{ Terminal }, { FitAddon }] = await Promise.all([
        import("@xterm/xterm"),
        import("@xterm/addon-fit"),
      ]);
      if (disposed || !hostRef.current) return;

      const light = document.documentElement.dataset.theme === "light";
      const terminal = new Terminal({
        cursorBlink: true,
        fontFamily: 'ui-monospace, "JetBrains Mono", "Fira Code", monospace',
        fontSize: 12,
        scrollback: 5000,
        theme: themeFor(light),
        allowProposedApi: true,
      });
      const fit = new FitAddon();
      terminal.loadAddon(fit);
      terminal.open(hostRef.current);
      term = {
        dispose: () => terminal.dispose(),
        write: (data) => terminal.write(data),
        focus: () => terminal.focus(),
      };
      try {
        fit.fit();
      } catch {
        // el host aún no tiene tamaño: el ResizeObserver lo ajustará
      }

      const transport = await connect(
        {
          onData: (chunk) => terminal.write(chunk),
          onExit: (code) => {
            if (disposed) return;
            terminal.write(`\r\n\x1b[90m[terminal cerrada${code == null ? "" : `: ${code}`}]\x1b[0m\r\n`);
            setStatus("idle");
          },
        },
        { cols: terminal.cols, rows: terminal.rows },
      );
      if (disposed) {
        transport.close();
        return;
      }
      transportRef.current = transport;
      setStatus("ready");
      terminal.focus();

      terminal.onData((data) => transport.write(data));

      observer = new ResizeObserver(() => {
        try {
          fit.fit();
        } catch {
          return;
        }
        window.clearTimeout(resizeTimer);
        resizeTimer = window.setTimeout(() => {
          transport.resize(terminal.cols, terminal.rows);
        }, 250);
      });
      observer.observe(hostRef.current);
    })().catch((cause) => {
      if (disposed) return;
      setError(String((cause as Error)?.message ?? cause));
      setStatus("error");
    });

    return () => {
      disposed = true;
      window.clearTimeout(resizeTimer);
      observer?.disconnect();
      observer = null;
      transportRef.current?.close();
      transportRef.current = null;
      term?.dispose();
      term = null;
    };
    // `attempt` recrea el terminal con «reiniciar»; `restartKey` lo pide el padre
  }, [open, connect, attempt, restartKey]);

  if (!open) return null;

  return (
    <div
      className={`absolute inset-x-0 bottom-0 z-[70] flex ${heightClass} flex-col border-t border-zinc-800 bg-zinc-950 shadow-[0_-20px_40px_-20px_rgba(0,0,0,0.9)]`}
    >
      <div className="flex shrink-0 items-center gap-2 border-b border-zinc-800 px-3 py-1.5">
        <TerminalSquare size={12} className="shrink-0 text-amber-400" />
        <span className="font-mono text-[0.6875rem] uppercase tracking-[0.2em] text-zinc-400">{title}</span>
        <span className="min-w-0 truncate font-mono text-[0.625rem] text-zinc-600">{subtitle ?? ""}</span>
        <span className="ml-auto flex items-center gap-1">
          {status === "starting" && <Loader2 size={11} className="animate-spin text-zinc-500" />}
          {status === "error" && error && (
            <span className="max-w-[40ch] truncate font-mono text-[0.625rem] text-red-400" title={error}>
              {error}
            </span>
          )}
          <button
            type="button"
            onClick={restart}
            title="Reiniciar la terminal"
            className="rounded p-1 text-zinc-500 transition hover:bg-zinc-800 hover:text-amber-300"
          >
            <RotateCcw size={12} />
          </button>
          <button
            type="button"
            onClick={onClose}
            title="Cerrar la terminal (mata el proceso)"
            className="rounded p-1 text-zinc-500 transition hover:bg-zinc-800 hover:text-zinc-200"
          >
            <X size={12} />
          </button>
        </span>
      </div>
      <div ref={hostRef} className="min-h-0 flex-1 overflow-hidden px-2 py-1" />
    </div>
  );
}
