/**
 * Transporte del terminal para el motor **opencode** (H2 del plan).
 *
 * Es el antiguo `PtyPanel` partido en dos: aquí vive la conexión (PTY del servidor +
 * WebSocket con ticket) y el panel compartido (`components/TerminalPanel.tsx`) se
 * encarga de xterm. La semántica es la de siempre: al cerrar, cierra el socket y
 * **borra el PTY** para no dejar procesos vivos.
 */

import type { OcClient } from "./api";
import { createPty, openPtySocket, removePty, resizePty, type OcPty } from "./pty";
import type { TerminalHandlers, TerminalSize, TerminalTransport } from "../../components/TerminalPanel";

/** Crea PTY + socket y devuelve el transporte que usa el panel compartido. */
export async function connectOpencodeTerminal(
  client: OcClient,
  directory: string,
  handlers: TerminalHandlers,
  size: TerminalSize,
): Promise<TerminalTransport & { pty: OcPty }> {
  const pty = await createPty(client, { title: "Pi Harness", cwd: directory });
  void resizePty(client, pty.id, { rows: size.rows, cols: size.cols }).catch(() => undefined);

  const socket = await openPtySocket(client, pty.id, {
    onData: (chunk) => handlers.onData(chunk),
    onClose: (code) => handlers.onExit?.(code),
    onError: () => handlers.onExit?.(null),
  });

  let closed = false;
  return {
    pty,
    write: (data) => socket.send(data),
    resize: (cols, rows) => {
      void resizePty(client, pty.id, { rows, cols }).catch(() => undefined);
    },
    close: () => {
      if (closed) return;
      closed = true;
      socket.close();
      void removePty(client, pty.id).catch(() => undefined);
    },
  };
}
