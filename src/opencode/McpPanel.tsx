/**
 * Pestaña «MCP» de Ajustes (V7, solo lectura + reconectar).
 *
 * Los servidores MCP se configuran en `opencode.json`; aquí se ve el estado real
 * (`connected`, `pending`, `failed`, `needs_auth`, `disabled`) y se puede pedir
 * reconectar los que fallaron. No se edita la configuración desde la app.
 */

import { useCallback, useEffect, useState } from "react";
import { Loader2, PlugZap, RefreshCw, Server } from "lucide-react";
import type { OcClient } from "./lib/api";
import { describeIntegrationError } from "./lib/integrations";
import { listMcpServers, mcpStatusLabel, reconnectMcp, type McpServer } from "./lib/mcp";

interface Props {
  client: OcClient | null;
  directory: string | null;
}

const TONE: Record<string, string> = {
  ok: "text-emerald-400",
  warn: "text-amber-400",
  bad: "text-red-400",
  muted: "text-zinc-500",
};

export default function McpPanel({ client, directory }: Props) {
  const [servers, setServers] = useState<McpServer[]>([]);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!client) return;
    setLoading(true);
    setError(null);
    try {
      setServers(await listMcpServers(client, directory ?? undefined));
    } catch (cause) {
      setError(describeIntegrationError(cause));
    } finally {
      setLoading(false);
    }
  }, [client, directory]);

  useEffect(() => {
    void load();
  }, [load]);

  const reconnect = useCallback(
    async (name: string) => {
      if (!client) return;
      setBusy(name);
      setError(null);
      try {
        await reconnectMcp(client, name, directory ?? undefined);
        await load();
      } catch (cause) {
        setError(describeIntegrationError(cause));
      } finally {
        setBusy(null);
      }
    },
    [client, directory, load],
  );

  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2">
        <span className="font-mono text-[0.625rem] uppercase tracking-widest text-zinc-600">
          {servers.length} servidor(es) · se configuran en opencode.json
        </span>
        <button
          type="button"
          onClick={() => void load()}
          title="Recargar estados"
          className="ml-auto shrink-0 rounded border border-zinc-800 p-1.5 text-zinc-500 transition hover:border-zinc-700 hover:text-zinc-200"
        >
          {loading ? <Loader2 size={12} className="animate-spin" /> : <RefreshCw size={12} />}
        </button>
      </div>

      {error && (
        <p className="rounded border border-red-500/40 bg-red-500/5 px-2 py-1.5 font-mono text-[0.6875rem] text-red-300">
          {error}
        </p>
      )}

      {servers.length === 0 && !loading && (
        <p className="font-mono text-[0.75rem] text-zinc-600">no hay servidores MCP configurados</p>
      )}

      <div className="space-y-1 overflow-y-auto overscroll-contain" style={{ maxHeight: "46vh" }}>
        {servers.map((server) => {
          const label = mcpStatusLabel(server.status.status);
          return (
            <div key={server.name} className="rounded border border-zinc-800 px-2 py-1.5">
              <div className="flex items-center gap-2">
                <Server size={11} className="shrink-0 text-zinc-600" />
                <span className="min-w-0 truncate text-xs text-zinc-200">{server.title ?? server.name}</span>
                <span className={`shrink-0 font-mono text-[0.625rem] uppercase tracking-widest ${TONE[label.tone]}`}>
                  {label.text}
                </span>
                {(server.status.status === "failed" || server.status.status === "needs_auth") && (
                  <button
                    type="button"
                    disabled={busy === server.name}
                    onClick={() => void reconnect(server.name)}
                    className="ml-auto flex shrink-0 items-center gap-1 rounded border border-zinc-800 px-2 py-0.5 font-mono text-[0.5625rem] uppercase tracking-widest text-zinc-400 transition hover:border-amber-500/50 hover:text-amber-300 disabled:opacity-40"
                  >
                    {busy === server.name ? <Loader2 size={10} className="animate-spin" /> : <PlugZap size={10} />}
                    reconectar
                  </button>
                )}
              </div>
              <div className="truncate font-mono text-[0.625rem] text-zinc-600">{server.name}</div>
              {server.status.error && (
                <p className="mt-0.5 break-words font-mono text-[0.625rem] text-red-300/80">{server.status.error}</p>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
