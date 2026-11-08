/**
 * Pestaña «Proveedores» del shell de opencode (fase V6).
 *
 * Lista `GET /api/integration` (238 en una instalación limpia), con buscador y
 * los conectados primero. **No** se llama a `GET /api/credential` (devuelve el
 * secreto en claro): el estado sale de `connections[]` de cada integración.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import { Check, Link2, Loader2, RefreshCw, Search, Unplug } from "lucide-react";
import type { OcClient } from "./lib/api";
import ConnectionDialog from "./ConnectionDialog";
import {
  connectableMethods,
  credentialConnections,
  describeIntegrationError,
  detectedEnv,
  disconnectCredential,
  envNamesOf,
  listIntegrations,
  type Integration,
} from "./lib/integrations";

interface Props {
  client: OcClient | null;
  directory: string | null;
  /** Se llama al conectar/desconectar para que el padre recargue modelos. */
  onChanged: () => void;
}

export default function ProvidersPanel({ client, directory, onChanged }: Props) {
  const [items, setItems] = useState<Integration[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [onlyConnected, setOnlyConnected] = useState(false);
  const [selected, setSelected] = useState<Integration | null>(null);
  const [confirmUnplug, setConfirmUnplug] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!client) return;
    setLoading(true);
    setError(null);
    try {
      setItems(await listIntegrations(client));
    } catch (cause) {
      setError(describeIntegrationError(cause));
    } finally {
      setLoading(false);
    }
  }, [client]);

  useEffect(() => {
    void load();
  }, [load]);

  const connected = useMemo(() => items.filter((item) => credentialConnections(item).length > 0), [items]);

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const base = onlyConnected ? connected : items;
    const list = needle
      ? base.filter(
          (item) => item.name.toLowerCase().includes(needle) || item.id.toLowerCase().includes(needle),
        )
      : base;
    // Conectados primero, luego los que tienen OAuth, luego el resto.
    return [...list].sort((a, b) => {
      const score = (item: Integration) =>
        (credentialConnections(item).length > 0 ? 0 : 2) +
        (item.methods.some((method) => method.type === "oauth") ? 0 : 1);
      return score(a) - score(b) || a.name.localeCompare(b.name);
    });
  }, [connected, items, onlyConnected, query]);

  const unplug = useCallback(
    async (integration: Integration) => {
      if (!client) return;
      const credential = credentialConnections(integration)[0];
      if (!credential?.id) return;
      setBusy(integration.id);
      setError(null);
      try {
        await disconnectCredential(client, credential.id);
        setConfirmUnplug(null);
        await load();
        onChanged();
      } catch (cause) {
        setError(describeIntegrationError(cause));
      } finally {
        setBusy(null);
      }
    },
    [client, load, onChanged],
  );

  return (
    <div className="flex min-h-0 flex-col gap-2">
      <div className="flex items-center gap-2">
        <div className="relative min-w-0 flex-1">
          <Search size={12} className="absolute left-2 top-1/2 -translate-y-1/2 text-zinc-600" />
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={`buscar entre ${items.length} integraciones…`}
            className="w-full rounded border border-zinc-800 bg-zinc-950 py-1.5 pl-7 pr-2 font-mono text-xs text-zinc-200 outline-none placeholder:text-zinc-700 focus:border-amber-500/60"
          />
        </div>
        <button
          type="button"
          onClick={() => setOnlyConnected((value) => !value)}
          className={`shrink-0 rounded border px-2 py-1.5 font-mono text-[0.625rem] uppercase tracking-widest transition ${
            onlyConnected
              ? "border-amber-500/60 bg-amber-500/10 text-amber-300"
              : "border-zinc-800 text-zinc-500 hover:border-zinc-700 hover:text-zinc-300"
          }`}
          title="Ver solo las conectadas"
        >
          conectadas {connected.length}
        </button>
        <button
          type="button"
          onClick={() => void load()}
          title="Recargar"
          className="shrink-0 rounded border border-zinc-800 p-1.5 text-zinc-500 transition hover:border-zinc-700 hover:text-zinc-200"
        >
          {loading ? <Loader2 size={12} className="animate-spin" /> : <RefreshCw size={12} />}
        </button>
      </div>

      {error && (
        <p className="rounded border border-red-500/40 bg-red-500/5 px-2 py-1.5 font-mono text-[0.6875rem] text-red-300">
          {error}
        </p>
      )}

      <div className="min-h-0 flex-1 space-y-1 overflow-y-auto overscroll-contain pr-0.5" style={{ maxHeight: "46vh" }}>
        {filtered.length === 0 && !loading && (
          <p className="px-1 py-2 font-mono text-[0.75rem] text-zinc-600">ninguna integración coincide</p>
        )}
        {filtered.map((integration) => {
          const credentials = credentialConnections(integration);
          const connectedHere = credentials.length > 0;
          const needsAuth = credentials.some((connection) => connection.status?.status === "needs_auth");
          const env = detectedEnv(integration);
          const methods = connectableMethods(integration);
          return (
            <div
              key={integration.id}
              className={`flex items-center gap-2 rounded border px-2 py-1.5 ${
                connectedHere ? "border-emerald-600/30 bg-emerald-500/5" : "border-zinc-800"
              }`}
            >
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5">
                  <span className="truncate text-xs text-zinc-200">{integration.name}</span>
                  {connectedHere && (
                    <span className="flex shrink-0 items-center gap-1 rounded bg-emerald-500/10 px-1 py-0.5 font-mono text-[0.5625rem] uppercase tracking-widest text-emerald-400">
                      <Check size={9} /> conectada
                    </span>
                  )}
                  {needsAuth && (
                    <span className="shrink-0 rounded bg-amber-500/10 px-1 py-0.5 font-mono text-[0.5625rem] uppercase tracking-widest text-amber-400">
                      reautenticar
                    </span>
                  )}
                </div>
                <div className="truncate font-mono text-[0.625rem] text-zinc-600">
                  {integration.id}
                  {credentials[0]?.label ? ` · ${credentials[0].label}` : ""}
                  {env.length > 0 ? ` · env: ${env.join(", ")}` : envNamesOf(integration).length > 0 ? ` · env: ${envNamesOf(integration).join(", ")} (sin usar)` : ""}
                </div>
              </div>

              {connectedHere ? (
                <button
                  type="button"
                  disabled={busy === integration.id}
                  onClick={() => {
                    if (confirmUnplug === integration.id) {
                      void unplug(integration);
                      return;
                    }
                    setConfirmUnplug(integration.id);
                    window.setTimeout(() => setConfirmUnplug((current) => (current === integration.id ? null : current)), 5000);
                  }}
                  className={`flex shrink-0 items-center gap-1 rounded border px-2 py-1 font-mono text-[0.625rem] uppercase tracking-widest transition disabled:opacity-40 ${
                    confirmUnplug === integration.id
                      ? "border-red-500/60 bg-red-500/10 text-red-300"
                      : "border-zinc-800 text-zinc-500 hover:border-zinc-700 hover:text-zinc-300"
                  }`}
                  title="Borrar la credencial guardada"
                >
                  {busy === integration.id ? <Loader2 size={11} className="animate-spin" /> : <Unplug size={11} />}
                  {confirmUnplug === integration.id ? "¿seguro?" : "desconectar"}
                </button>
              ) : (
                <button
                  type="button"
                  disabled={methods.length === 0}
                  onClick={() => setSelected(integration)}
                  className="flex shrink-0 items-center gap-1 rounded border border-zinc-800 px-2 py-1 font-mono text-[0.625rem] uppercase tracking-widest text-zinc-400 transition hover:border-amber-500/50 hover:text-amber-300 disabled:opacity-30"
                  title={methods.length === 0 ? "solo admite variables de entorno" : "conectar"}
                >
                  <Link2 size={11} /> conectar
                </button>
              )}
            </div>
          );
        })}
      </div>

      <ConnectionDialog
        open={selected !== null}
        client={client}
        integration={selected}
        directory={directory}
        onClose={() => setSelected(null)}
        onChanged={() => {
          void load();
          onChanged();
        }}
      />
    </div>
  );
}
