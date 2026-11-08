/**
 * Terminal embebida del proyecto (PTY del servidor de opencode) — fase V5B.
 *
 * Ciclo de vida: al abrir se crea un PTY propio (`POST /api/pty`, shell de login del
 * servidor, `cwd` = directorio de la sesión), se pide el ticket y se conecta el
 * WebSocket; al cerrar se cierra el socket y **se elimina el PTY** para no dejar
 * procesos vivos. El tamaño se sincroniza con `PUT /api/pty/:id` al redimensionar.
 *
 * xterm se carga con `import()` dinámico: la terminal solo pesa en el bundle cuando
 * se abre, y el shell de opencode ya va en su propio chunk.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { Loader2, RotateCcw, TerminalSquare, X } from "lucide-react";
import "@xterm/xterm/css/xterm.css";
import type { OcClient } from "./lib/api";
import {
  createPty,
  describePtyError,
  openPtySocket,
  removePty,
  resizePty,
  type OcPty,
} from "./lib/pty";

interface Props {
  client: OcClient | null;
  /** Directorio de trabajo de la terminal (el de la sesión abierta). */
  directory: string | null;
  open: boolean;
  onClose: () => void;
}

/** Paleta del terminal, alineada con la UI (oscura) o el tema claro. */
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

export default function PtyPanel({ client, directory, open, onClose }: Props) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const termRef = useRef<{ dispose: () => void; write: (data: string) => void; focus: () => void } | null>(null);
  const fitRef = useRef<{ fit: () => void } | null>(null);
  const socketRef = useRef<{ send: (data: string) => void; close: () => void } | null>(null);
  const ptyRef = useRef<OcPty | null>(null);
  const [status, setStatus] = useState<"idle" | "starting" | "ready" | "error">("idle");
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  /** Crea PTY + socket, monta xterm y cablea entrada/salida y resize. */
  useEffect(() => {
    if (!open || !client || !directory) return;
    let disposed = false;
    let pty: OcPty | null = null;
    let observer: ResizeObserver | null = null;
    let resizeTimer: number | undefined;

    setStatus("starting");
    setError(null);

    (async () => {
      const [{ Terminal }, { FitAddon }] = await Promise.all([
        import("@xterm/xterm"),
        import("@xterm/addon-fit"),
      ]);
      if (disposed || !hostRef.current) return;

      const light = document.documentElement.dataset.theme === "light";
      const term = new Terminal({
        cursorBlink: true,
        fontFamily: 'ui-monospace, "JetBrains Mono", "Fira Code", monospace',
        fontSize: 12,
        scrollback: 5000,
        theme: themeFor(light),
        allowProposedApi: true,
      });
      const fit = new FitAddon();
      term.loadAddon(fit);
      term.open(hostRef.current);
      termRef.current = {
        dispose: () => term.dispose(),
        write: (data) => term.write(data),
        focus: () => term.focus(),
      };
      fitRef.current = { fit: () => fit.fit() };
      try {
        fit.fit();
      } catch {
        // el host aún no tiene tamaño: el ResizeObserver lo ajustará
      }

      pty = await createPty(client, {
        title: "Pi Harness",
        cwd: directory,
      });
      if (disposed) {
        void removePty(client, pty.id).catch(() => undefined);
        return;
      }
      ptyRef.current = pty;

      // Tamaño inicial = el que ha calculado fit()
      void resizePty(client, pty.id, { rows: term.rows, cols: term.cols }).catch(() => undefined);

      const socket = await openPtySocket(client, pty.id, {
        onData: (chunk) => term.write(chunk),
        onClose: (code) => {
          if (disposed) return;
          term.write(`\r\n\x1b[90m[terminal cerrada: ${code}]\x1b[0m\r\n`);
          setStatus("idle");
        },
        onError: (message) => {
          if (disposed) return;
          setError(message);
          setStatus("error");
        },
      });
      if (disposed) {
        socket.close();
        return;
      }
      socketRef.current = socket;
      setStatus("ready");
      term.focus();

      term.onData((data) => socket.send(data));

      // Redimensionado: el observer ajusta xterm y luego avisa al servidor.
      const current = pty;
      observer = new ResizeObserver(() => {
        try {
          fit.fit();
        } catch {
          return;
        }
        window.clearTimeout(resizeTimer);
        resizeTimer = window.setTimeout(() => {
          void resizePty(client, current.id, { rows: term.rows, cols: term.cols }).catch(() => undefined);
        }, 250);
      });
      observer.observe(hostRef.current);
    })().catch((cause) => {
      if (disposed) return;
      setError(describePtyError(cause));
      setStatus("error");
    });

    return () => {
      disposed = true;
      window.clearTimeout(resizeTimer);
      socketRef.current?.close();
      socketRef.current = null;
      termRef.current?.dispose();
      termRef.current = null;
      fitRef.current = null;
      observer?.disconnect();
      observer = null;
      if (pty && client) void removePty(client, pty.id).catch(() => undefined);
      ptyRef.current = null;
    };
    // `attempt` fuerza recrear la terminal con «reiniciar»
  }, [open, client, directory, attempt]);

  const restart = useCallback(() => {
    socketRef.current?.close();
    setAttempt((n) => n + 1);
  }, []);

  if (!open) return null;

  return (
    <div className="absolute inset-x-0 bottom-0 z-[70] flex h-[45%] min-h-[220px] flex-col border-t border-zinc-800 bg-zinc-950 shadow-[0_-20px_40px_-20px_rgba(0,0,0,0.9)]">
      <div className="flex shrink-0 items-center gap-2 border-b border-zinc-800 px-3 py-1.5">
        <TerminalSquare size={12} className="shrink-0 text-amber-400" />
        <span className="font-mono text-[0.6875rem] uppercase tracking-[0.2em] text-zinc-400">terminal</span>
        <span className="min-w-0 truncate font-mono text-[0.625rem] text-zinc-600">
          {ptyRef.current ? `${ptyRef.current.command} · ${ptyRef.current.cwd}` : directory ?? ""}
        </span>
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
