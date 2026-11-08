/**
 * Transporte del terminal para el motor **Pi** (H3 del plan).
 *
 * El PTY vive en Rust (`src-tauri/src/pty.rs`). Aquí se crean los dos `Channel` del
 * arranque —salida (bytes crudos) y fin del proceso— y se traduce el transporte del
 * panel compartido a los comandos `pty_*`.
 *
 * Los bytes llegan como `ArrayBuffer`: se envuelven en `Uint8Array` y los decodifica
 * xterm, que mantiene el estado entre trozos (un carácter multibyte partido entre dos
 * lecturas se ve bien).
 */

import { Channel, invoke } from "@tauri-apps/api/core";
import type { TerminalHandlers, TerminalSize, TerminalTransport } from "../components/TerminalPanel";

export interface PiTerminalInfo {
  pid: number;
  shell: string;
  cwd: string;
}

/** Abre el PTY del proyecto en `cwd` (Rust valida que esté dentro del workspace). */
export async function connectPiTerminal(
  cwd: string,
  handlers: TerminalHandlers,
  size: TerminalSize,
): Promise<TerminalTransport> {
  const onData = new Channel<ArrayBuffer>();
  onData.onmessage = (chunk) => {
    handlers.onData(chunk instanceof ArrayBuffer ? new Uint8Array(chunk) : chunk);
  };

  const onExit = new Channel<{ code: number | null }>();
  onExit.onmessage = (payload) => handlers.onExit?.(payload.code ?? null);

  await invoke<PiTerminalInfo>("pty_start", {
    cwd,
    cols: size.cols,
    rows: size.rows,
    onData,
    onExit,
  });

  let closed = false;
  return {
    write: (data) => {
      void invoke("pty_write", { data }).catch(() => undefined);
    },
    resize: (cols, rows) => {
      void invoke("pty_resize", { cols, rows }).catch(() => undefined);
    },
    close: () => {
      if (closed) return;
      closed = true;
      void invoke("pty_stop").catch(() => undefined);
    },
  };
}
