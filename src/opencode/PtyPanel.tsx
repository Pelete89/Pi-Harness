/**
 * Envoltorio de la terminal de opencode sobre el panel compartido (H2).
 *
 * Toda la conexión vive en `lib/terminalTransport.ts`; aquí solo se le pasa al
 * `components/TerminalPanel.tsx` (xterm, fit, resize y botones son comunes con Pi).
 */

import { useCallback, useMemo } from "react";
import TerminalPanel, {
  type TerminalHandlers,
  type TerminalSize,
  type TerminalTransport,
} from "../components/TerminalPanel";
import type { OcClient } from "./lib/api";
import { connectOpencodeTerminal } from "./lib/terminalTransport";

interface Props {
  client: OcClient | null;
  /** Directorio de trabajo de la terminal (el de la sesión abierta). */
  directory: string | null;
  open: boolean;
  onClose: () => void;
}

export default function PtyPanel({ client, directory, open, onClose }: Props) {
  const connect = useCallback(
    async (handlers: TerminalHandlers, size: TerminalSize): Promise<TerminalTransport> => {
      if (!client || !directory) throw new Error("no hay sesión abierta");
      return connectOpencodeTerminal(client, directory, handlers, size);
    },
    [client, directory],
  );

  const subtitle = useMemo(() => (directory ? directory : null), [directory]);

  return (
    <TerminalPanel
      open={open}
      onClose={onClose}
      title="terminal"
      subtitle={subtitle}
      connect={connect}
    />
  );
}
