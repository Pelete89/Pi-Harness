import { useMemo, useState } from "react";
import { AlertTriangle, Loader2, RefreshCw, Search } from "lucide-react";
import { normalizeText } from "../lib/search";
import type { AuthFlowApi } from "../hooks/useAuthFlow";
import type { AuthProviderInfo } from "../types";

interface Props {
  auth: AuthFlowApi;
  /** Motivo por el que ahora mismo no se puede conectar (`null` = se puede). */
  blockReason: string | null;
}

/** Cómo se pinta el estado de un proveedor (tabla de §5 del plan de login). */
interface StatusView {
  dot: string;
  tone: string;
  text: string;
  /** Solo la credencial guardada en `auth.json` se puede borrar desde la app. */
  canLogout: boolean;
}

const SOURCE_TEXT: Record<string, string> = {
  environment: "configurado por entorno",
  runtime: "clave de esta sesión",
  models_json_key: "clave de models.json",
  models_json_command: "comando de models.json",
  fallback: "configurado por una extensión",
};

function statusOf(p: AuthProviderInfo): StatusView {
  const status = p.status;
  if (!status.configured) {
    return { dot: "○", tone: "text-zinc-600", text: "sin configurar", canLogout: false };
  }
  if (status.source === "stored") {
    // La validez no se puede afirmar desde aquí: la clave se comprueba al
    // guardarla (PROBAR Y GUARDAR, D-L10 b) y el core solo guarda el tipo.
    return {
      dot: "●",
      tone: "text-emerald-400",
      text: p.credentialType === "oauth" ? "sesión guardada" : "clave guardada",
      canLogout: true,
    };
  }
  return {
    dot: "◐",
    tone: "text-amber-400",
    text: status.label || SOURCE_TEXT[status.source ?? ""] || "configurado",
    canLogout: false,
  };
}

/** Métodos que admite el proveedor, como etiquetas cortas. */
function methodsOf(p: AuthProviderInfo): string[] {
  const out: string[] = [];
  if (p.oauth) out.push(p.oauth.loginLabel || p.oauth.name);
  if (p.apiKey) out.push(p.apiKey.name);
  if (out.length === 0) out.push("sin método interactivo");
  return out;
}

/**
 * Pestaña **Proveedores** de Ajustes: lista completa con su estado real
 * (`getProviderAuthStatus`), conexión (API key u OAuth) y desconexión.
 */
export default function ProvidersPanel({ auth, blockReason }: Props) {
  const [query, setQuery] = useState("");
  /** Proveedor con el selector de método desplegado (los que admiten dos). */
  const [choosing, setChoosing] = useState<string | null>(null);

  const providers = auth.providers ?? [];
  const list = useMemo(() => {
    const needle = normalizeText(query.trim());
    if (!needle) return providers;
    return providers.filter((p) => normalizeText(`${p.name} ${p.id}`).includes(needle));
  }, [providers, query]);

  const flowActive = auth.flow !== null && auth.flow.done === null;
  const disabledReason = blockReason ?? (flowActive ? "Hay un inicio de sesión en curso." : null);

  const connect = (p: AuthProviderInfo) => {
    if (p.oauth && p.apiKey) {
      setChoosing((cur) => (cur === p.id ? null : p.id));
      return;
    }
    setChoosing(null);
    auth.login(p.id, p.oauth ? "oauth" : "api_key");
  };

  const configured = providers.filter((p) => p.status.configured).length;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* Filtro y recuento */}
      <div className="flex items-center gap-2 border-b border-zinc-800 px-4 py-2">
        <Search size={12} className="shrink-0 text-zinc-600" />
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="filtrar proveedores…"
          spellCheck={false}
          className="min-w-0 flex-1 bg-transparent py-0.5 font-mono text-xs text-zinc-300 placeholder-zinc-600 outline-none"
        />
        <span className="shrink-0 font-mono text-[0.6875rem] tabular-nums text-zinc-600">
          {configured}/{providers.length || "—"}
        </span>
        <button
          onClick={auth.refresh}
          disabled={auth.loading}
          title="Recargar la lista"
          className="shrink-0 rounded p-1 text-zinc-500 transition hover:bg-zinc-800 hover:text-amber-400 disabled:text-zinc-700"
        >
          {auth.loading ? (
            <Loader2 size={12} className="animate-spin" />
          ) : (
            <RefreshCw size={12} />
          )}
        </button>
      </div>

      {blockReason && (
        <div className="border-b border-amber-500/20 bg-amber-500/5 px-4 py-1.5 font-mono text-[0.6875rem] text-amber-500">
          {blockReason}
        </div>
      )}
      {(auth.actionError || auth.listError) && (
        <div className="flex items-start gap-2 border-b border-red-500/30 bg-red-500/5 px-4 py-1.5 font-mono text-[0.6875rem] leading-relaxed text-red-400">
          <AlertTriangle size={12} className="mt-0.5 shrink-0" />
          <span className="min-w-0 flex-1 break-words">{auth.actionError || auth.listError}</span>
        </div>
      )}

      {/* Lista */}
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        {auth.providers === null ? (
          <div className="px-4 py-6 text-center font-mono text-xs text-zinc-600">
            {auth.listError ? "No se pudo leer la lista." : "Leyendo proveedores…"}
          </div>
        ) : list.length === 0 ? (
          <div className="px-4 py-6 text-center font-mono text-xs text-zinc-600">
            Ningún proveedor coincide con el filtro.
          </div>
        ) : (
          <ul className="divide-y divide-zinc-800/70">
            {list.map((p) => {
              const st = statusOf(p);
              const canConnect = Boolean(p.oauth || p.apiKey);
              const connectTitle = !canConnect
                ? "Este proveedor no admite inicio de sesión interactivo"
                : (disabledReason ?? `Conectar ${p.name}`);
              return (
                <li key={p.id} className="px-4 py-2">
                  <div className="flex items-start gap-3">
                    <span className={`mt-0.5 font-mono text-xs ${st.tone}`} aria-hidden>
                      {st.dot}
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-sm text-zinc-200">{p.name}</div>
                      <div className="mt-0.5 font-mono text-[0.6875rem] leading-relaxed text-zinc-500">
                        <span className={st.tone}>{st.text}</span>
                        <span className="text-zinc-700"> · </span>
                        <span className="text-zinc-600">{methodsOf(p).join(" · ")}</span>
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5">
                      {st.canLogout && (
                        <button
                          onClick={() => auth.logout(p.id)}
                          disabled={Boolean(disabledReason) || auth.pendingLogout !== null}
                          title={
                            disabledReason ??
                            "Borra la credencial guardada (no toca variables de entorno ni models.json)"
                          }
                          className="rounded border border-zinc-800 px-2 py-1 font-mono text-[0.6875rem] tracking-wide text-zinc-400 transition hover:border-red-500/50 hover:bg-red-500/10 hover:text-red-400 disabled:cursor-not-allowed disabled:text-zinc-700 disabled:hover:border-zinc-800 disabled:hover:bg-transparent"
                        >
                          {auth.pendingLogout === p.id ? "…" : "DESCONECTAR"}
                        </button>
                      )}
                      {canConnect && !st.canLogout && (
                        <button
                          onClick={() => connect(p)}
                          disabled={Boolean(disabledReason)}
                          title={connectTitle}
                          className="rounded border border-zinc-800 px-2 py-1 font-mono text-[0.6875rem] tracking-wide text-zinc-300 transition hover:border-amber-600/60 hover:bg-amber-500/10 hover:text-amber-400 disabled:cursor-not-allowed disabled:text-zinc-700 disabled:hover:border-zinc-800 disabled:hover:bg-transparent"
                        >
                          CONECTAR
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Elección de método: solo si admite OAuth y API key. */}
                  {choosing === p.id && p.oauth && p.apiKey && (
                    <div className="mt-2 grid gap-1.5 border-l border-zinc-800 pl-5">
                      <button
                        onClick={() => {
                          setChoosing(null);
                          auth.login(p.id, "oauth");
                        }}
                        disabled={Boolean(disabledReason)}
                        className="rounded border border-zinc-800 bg-zinc-950/60 px-2.5 py-1.5 text-left text-xs text-zinc-300 transition hover:border-amber-600/60 hover:bg-amber-500/10 hover:text-amber-400 disabled:cursor-not-allowed disabled:text-zinc-700"
                      >
                        {p.oauth.loginLabel || `Iniciar sesión con ${p.oauth.name}`}
                      </button>
                      <button
                        onClick={() => {
                          setChoosing(null);
                          auth.login(p.id, "api_key");
                        }}
                        disabled={Boolean(disabledReason)}
                        className="rounded border border-zinc-800 bg-zinc-950/60 px-2.5 py-1.5 text-left text-xs text-zinc-300 transition hover:border-amber-600/60 hover:bg-amber-500/10 hover:text-amber-400 disabled:cursor-not-allowed disabled:text-zinc-700"
                      >
                        Usar una API key
                      </button>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>

    </div>
  );
}
