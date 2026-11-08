/**
 * Shell del motor **opencode** (rama `opencode`).
 *
 * Fase O1: proyectos, sesiones y layout. El servidor lo arranca Rust
 * (`oc_start`); aquí se espera al health (`GET /api/info`), se cargan proyectos
 * y sesiones de la API y se pinta el sidebar compartido con el panel de la
 * sesión. **El chat llega en O2** (`Chat` + adaptadores de eventos).
 *
 * Reglas de esta carpeta:
 *   - **No importar** `src/App.tsx`, `src/lib/pi.ts` ni `src/types/pi.ts`.
 *   - Los componentes presentacionales de `src/components/` sí se reutilizan.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Cpu, RotateCcw, Square } from "lucide-react";
import { loadSidebarWidth, saveSidebarWidth } from "../lib/prefs";
import { readEngine, saveEngine } from "../lib/engine";
import { inTauri, pickFolder } from "../lib/platform";
import type { EngineStatus } from "../types";
import Sidebar from "./Sidebar";
import { OcClient, OcApiError, waitForServer, type ServerHandle, type ServerInfo } from "./lib/api";
import { ago, fmtCost, fmtTokens, fullDate, shortPath } from "./lib/format";
import {
  activeSessions,
  createSession,
  getLocation,
  listProjects,
  listSessions,
  sessionLabel,
  sessionModelKey,
  sessionTokenTotal,
  type OcProject,
  type OcSession,
} from "./lib/sessions";
import { listenProcessExit, subscribe, type OcEvent } from "./lib/events";

const EXPECTED_VERSION = "2.2.5";
const PAGE_SIZE = 30;
const DIRECTORY_KEY = "pi-harness:oc-directory";

type Phase = "starting" | "ready" | "error";

/**
 * Arranca el servidor. En Tauri lo hace Rust (`oc_start`); en el navegador se
 * usa un servidor ya levantado a mano vía `VITE_OC_URL` + `VITE_OC_PASSWORD`
 * (útil para desarrollar la UI sin la ventana).
 */
async function startServer(): Promise<ServerHandle> {
  if (inTauri()) return invoke<ServerHandle>("oc_start");
  const url = import.meta.env.VITE_OC_URL;
  const password = import.meta.env.VITE_OC_PASSWORD;
  if (url && password) return { url, password, version: "dev" };
  throw new Error(
    "sin Tauri: define VITE_OC_URL y VITE_OC_PASSWORD apuntando a un `opencode serve` en marcha",
  );
}

/** Para el servidor (solo tiene sentido en Tauri). */
async function stopServerProcess(): Promise<void> {
  if (!inTauri()) return;
  await invoke("oc_stop");
}

/** Mensaje accionable a partir del enum `OcError` que serializa Rust. */
function describeStartError(error: unknown): string {
  const value = error as Record<string, unknown> | null;
  if (!value || typeof value !== "object" || typeof value.kind !== "string") return String(error);
  switch (value.kind) {
    case "notFound": {
      const searched = Array.isArray(value.searched) ? value.searched : [];
      return `no se encontró el binario de opencode.\nBuscado en:\n${searched.join("\n")}\nDefine OPENCODE_BIN o ejecuta «npm run fetch-opencode».`;
    }
    case "versionTooOld":
      return `opencode ${String(value.found)} es anterior a la versión mínima ${String(value.min)}.`;
    case "versionCheck":
      return `no se pudo comprobar la versión: ${String(value.message)}`;
    case "spawn":
      return `no se pudo lanzar el servidor: ${String(value.message)}`;
    case "handshakeTimeout":
      return `el servidor no anunció su URL en ${String(value.seconds)} s.${value.output ? `\n${String(value.output)}` : ""}`;
    case "exited":
      return `el servidor terminó antes de arrancar (código ${String(value.code)}).${value.output ? `\n${String(value.output)}` : ""}`;
    default:
      return JSON.stringify(value);
  }
}

function readStoredDirectory(): string | null {
  try {
    return localStorage.getItem(DIRECTORY_KEY);
  } catch {
    return null;
  }
}

function storeDirectory(directory: string): void {
  try {
    localStorage.setItem(DIRECTORY_KEY, directory);
  } catch {
    // sin persistencia: se queda en memoria
  }
}

export default function OpenCodeApp() {
  const [phase, setPhase] = useState<Phase>("starting");
  const [handle, setHandle] = useState<ServerHandle | null>(null);
  const [info, setInfo] = useState<ServerInfo | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [home, setHome] = useState<string | null>(null);
  const [directory, setDirectory] = useState<string>(() => readStoredDirectory() ?? "");
  const [projects, setProjects] = useState<OcProject[]>([]);
  const [sessions, setSessions] = useState<OcSession[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [loadingMore, setLoadingMore] = useState(false);
  const [session, setSession] = useState<OcSession | null>(null);
  const [busyIds, setBusyIds] = useState<Set<string>>(new Set());
  const [notice, setNotice] = useState<string | null>(null);
  const [sidebarWidth, setSidebarWidth] = useState(loadSidebarWidth);

  const abortRef = useRef<AbortController | null>(null);
  const client = useMemo(
    () => (handle ? new OcClient(handle.url, handle.password) : null),
    [handle],
  );

  const showNotice = useCallback((text: string) => {
    setNotice(text);
    const timer = setTimeout(() => setNotice(null), 2_500);
    return () => clearTimeout(timer);
  }, []);

  /** Carga proyectos + sesiones del directorio actual. */
  const load = useCallback(
    async (target: OcClient, dir: string, term: string, signal?: AbortSignal) => {
      const [projectList, page] = await Promise.all([
        listProjects(target, { signal }).catch(() => [] as OcProject[]),
        listSessions(target, {
          directory: dir,
          limit: PAGE_SIZE,
          order: "desc",
          archived: false,
          search: term || undefined,
          signal,
        }),
        activeSessions(target, signal)
          .then((map) => setBusyIds(new Set(Object.keys(map))))
          .catch(() => undefined),
      ]);
      setProjects(projectList);
      setSessions(page.data);
      setCursor(page.cursor.next);
    },
    [],
  );

  // Arranque: servidor → health → ubicación → proyectos y sesiones.
  const start = useCallback(async () => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setPhase("starting");
    setError(null);
    setInfo(null);
    setHandle(null);
    setSessions([]);
    setSession(null);

    try {
      const started = await startServer();
      if (controller.signal.aborted) return;
      setHandle(started);

      const target = new OcClient(started.url, started.password);
      const health = await waitForServer(target, { signal: controller.signal, timeoutMs: 20_000 });
      if (controller.signal.aborted) return;
      setInfo(health);

      const location = await getLocation(target, directory || undefined, controller.signal);
      const dir = location.directory;
      setHome(dir);
      if (!directory) setDirectory(dir);

      await load(target, directory || dir, search, controller.signal);
      if (!controller.signal.aborted) setPhase("ready");
    } catch (cause) {
      if (controller.signal.aborted) return;
      setError(describeStartError(cause));
      setPhase("error");
    }
    // `directory`/`search` se leen al arrancar a propósito: no reinician el servidor.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [load]);

  useEffect(() => {
    void start();
    return () => abortRef.current?.abort();
  }, [start]);

  // Salida inesperada del proceso (la emite Rust).
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let disposed = false;
    void listenProcessExit((event) => {
      setPhase("error");
      setHandle(null);
      setError(`el servidor terminó (código ${event.code ?? "desconocido"}).`);
    }).then((off) => {
      if (disposed) off();
      else unlisten = off;
    });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  // Recargar sesiones cuando cambie el directorio o la búsqueda.
  useEffect(() => {
    if (!client || phase !== "ready" || !directory) return;
    const controller = new AbortController();
    load(client, directory, search, controller.signal).catch((cause) => {
      if (controller.signal.aborted) return;
      setError(String((cause as Error)?.message ?? cause));
    });
    return () => controller.abort();
  }, [client, phase, directory, search, load]);

  // SSE: estado de las sesiones y refresco de la lista.
  useEffect(() => {
    if (!handle || phase !== "ready") return;
    let refreshTimer: ReturnType<typeof setTimeout> | null = null;
    const refresh = () => {
      if (refreshTimer) return;
      refreshTimer = setTimeout(() => {
        refreshTimer = null;
        if (client && directory) {
          void load(client, directory, search).catch(() => undefined);
        }
      }, 400);
    };

    const close = subscribe({
      url: handle.url,
      password: handle.password,
      onEvent: (event: OcEvent) => {
        switch (event.type) {
          case "session.status": {
            const id = typeof event.sessionID === "string" ? event.sessionID : null;
            const status = event.status as { type?: string } | undefined;
            if (!id) return;
            setBusyIds((previous) => {
              const next = new Set(previous);
              if (status?.type === "busy" || status?.type === "retry") next.add(id);
              else next.delete(id);
              return next;
            });
            return;
          }
          case "session.created":
          case "session.renamed":
          case "session.archived":
          case "session.deleted":
            refresh();
            return;
          default:
            return;
        }
      },
      onReconnect: () => refresh(),
      onError: () => undefined,
    });
    return () => {
      if (refreshTimer) clearTimeout(refreshTimer);
      close();
    };
  }, [handle, phase, client, directory, search, load]);

  const selectSession = useCallback((next: OcSession) => {
    setSession(next);
  }, []);

  const newSession = useCallback(async () => {
    if (!client || !directory) return;
    try {
      const created = await createSession(client, { directory });
      setSessions((previous) => [created, ...previous]);
      setSession(created);
      showNotice("SESIÓN CREADA");
    } catch (cause) {
      setError(String((cause as Error)?.message ?? cause));
    }
  }, [client, directory, showNotice]);

  const loadMore = useCallback(async () => {
    if (!client || !directory || !cursor || loadingMore) return;
    setLoadingMore(true);
    try {
      const page = await listSessions(client, {
        directory,
        limit: PAGE_SIZE,
        order: "desc",
        archived: false,
        search: search || undefined,
        cursor,
      });
      setSessions((previous) => [...previous, ...page.data]);
      setCursor(page.cursor.next);
    } catch (cause) {
      setError(String((cause as Error)?.message ?? cause));
    } finally {
      setLoadingMore(false);
    }
  }, [client, directory, cursor, loadingMore, search]);

  const changeDirectory = useCallback((dir: string) => {
    setDirectory(dir);
    storeDirectory(dir);
    setSessions([]);
    setSession(null);
    setSearch("");
  }, []);

  const addProject = useCallback(async () => {
    try {
      const picked = await pickFolder(directory || home || undefined);
      if (picked) changeDirectory(picked);
    } catch (cause) {
      setError(String((cause as Error)?.message ?? cause));
    }
  }, [directory, home, changeDirectory]);

  const stopServer = useCallback(async () => {
    try {
      await stopServerProcess();
      setPhase("error");
      setHandle(null);
      setError("servidor parado a mano.");
    } catch (cause) {
      setError(String(cause));
    }
  }, []);

  const switchToPi = useCallback(async () => {
    try {
      await stopServerProcess();
    } catch {
      // sin servidor: se cambia igual
    }
    saveEngine("pi");
    window.location.reload();
  }, []);

  const busy = busyIds.size > 0;
  const status: EngineStatus =
    phase !== "ready" ? (phase === "error" ? "error" : "starting") : busy ? "busy" : "idle";

  const headerAction = (
    <div className="flex items-center gap-1">
      <button
        type="button"
        onClick={() => void switchToPi()}
        title="Volver al motor de Pi (para el servidor de opencode)"
        className="rounded p-1 text-zinc-500 transition hover:bg-zinc-900 hover:text-amber-400"
      >
        <Cpu size={14} />
      </button>
    </div>
  );

  if (phase !== "ready") {
    return (
      <StatusScreen
        phase={phase}
        handle={handle}
        info={info}
        error={error}
        onStart={() => void start()}
        onStop={() => void stopServer()}
        onPi={() => void switchToPi()}
      />
    );
  }

  return (
    <div className="flex h-screen overflow-hidden bg-zinc-950">
      <Sidebar
        directory={directory}
        home={home}
        projects={projects}
        onDirectoryChange={changeDirectory}
        onAddProject={() => void addProject()}
        sessions={sessions}
        activeId={session?.id ?? null}
        onSelect={selectSession}
        onNew={() => void newSession()}
        onSearch={setSearch}
        hasMore={cursor !== null}
        loadingMore={loadingMore}
        onLoadMore={() => void loadMore()}
        status={status}
        busyIds={busyIds}
        version={info?.version ?? handle?.version ?? null}
        width={sidebarWidth}
        onWidthChange={(width) => {
          setSidebarWidth(width);
          saveSidebarWidth(width);
        }}
        headerAction={headerAction}
      />

      <main className="flex min-w-0 flex-1 flex-col">
        <div className="flex-1 overflow-y-auto overscroll-contain">
          {session ? (
            <SessionPanel session={session} home={home} />
          ) : (
            <div className="grid h-full place-items-center px-6">
              <div className="max-w-md space-y-2 text-center">
                <div className="font-mono text-[0.75rem] uppercase tracking-[0.3em] text-amber-400">
                  opencode · {info?.version ?? "?"}
                </div>
                <p className="text-sm text-zinc-400">
                  Selecciona una sesión del sidebar o crea una nueva. El chat se conecta en la
                  fase O2.
                </p>
              </div>
            </div>
          )}
        </div>

        <div className="border-t border-zinc-800/80 px-4 py-2">
          <div className="mx-auto flex max-w-4xl items-center gap-3 font-mono text-[0.6875rem] text-zinc-500">
            {notice ? (
              <span className="text-amber-400">{notice}</span>
            ) : (
              <>
                <span>{handle ? shortPath(handle.url, null) : "—"}</span>
                <span>·</span>
                <span>{sessions.length} sesiones</span>
                <span>·</span>
                <span>{busyIds.size} en ejecución</span>
                <span className="ml-auto">{readEngine()}</span>
              </>
            )}
          </div>
        </div>
      </main>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Panel de la sesión (el chat llega en O2)
// ---------------------------------------------------------------------------

function SessionPanel({ session, home }: { session: OcSession; home: string | null }) {
  const row = (label: string, value: string) => (
    <div className="flex justify-between gap-4">
      <dt className="text-zinc-600">{label}</dt>
      <dd className="max-w-[70%] break-all text-right text-zinc-300">{value}</dd>
    </div>
  );

  return (
    <div className="mx-auto max-w-3xl px-6 py-8">
      <h1 className="text-base leading-snug text-zinc-100">{sessionLabel(session)}</h1>
      <div className="mt-1 font-mono text-[0.6875rem] text-zinc-600">{session.id}</div>

      <dl className="mt-5 space-y-1 rounded border border-zinc-800 bg-zinc-900/30 p-4 font-mono text-[0.75rem]">
        {row("directorio", shortPath(session.location?.directory ?? "—", home))}
        {row("modelo", sessionModelKey(session) ?? "sin modelo")}
        {row("creada", fullDate(session.time.created))}
        {row("actualizada", `${ago(session.time.updated)} (${fullDate(session.time.updated)})`)}
        {row("tokens", fmtTokens(sessionTokenTotal(session)))}
        {row("coste", fmtCost(session.cost))}
      </dl>

      <p className="mt-5 font-mono text-[0.75rem] text-zinc-600">
        El hilo de mensajes llega en la fase O2 (adaptador de eventos + render).
      </p>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Pantalla de estado (arranque, parada y errores)
// ---------------------------------------------------------------------------

function StatusScreen({
  phase,
  handle,
  info,
  error,
  onStart,
  onStop,
  onPi,
}: {
  phase: Phase;
  handle: ServerHandle | null;
  info: ServerInfo | null;
  error: string | null;
  onStart: () => void;
  onStop: () => void;
  onPi: () => void;
}) {
  return (
    <div className="grid h-screen place-items-center bg-zinc-950 px-6">
      <div className="w-full max-w-xl space-y-4">
        <div className="font-mono text-[0.75rem] uppercase tracking-[0.3em] text-amber-400">
          pi // harness · motor opencode
        </div>

        <dl className="space-y-1 font-mono text-[0.75rem] text-zinc-400">
          <div className="flex gap-2">
            <dt className="w-20 text-zinc-600">estado</dt>
            <dd className={phase === "error" ? "text-red-400" : "text-amber-400"}>
              {phase === "error" ? "error" : "conectando…"}
            </dd>
          </div>
          <div className="flex gap-2">
            <dt className="w-20 text-zinc-600">servidor</dt>
            <dd className="break-all">{handle?.url ?? "—"}</dd>
          </div>
          <div className="flex gap-2">
            <dt className="w-20 text-zinc-600">versión</dt>
            <dd>{info?.version ?? handle?.version ?? "—"}</dd>
          </div>
        </dl>

        {error && (
          <pre className="whitespace-pre-wrap rounded border border-red-500/40 bg-red-500/5 p-3 font-mono text-[0.75rem] text-red-300">
            {error}
          </pre>
        )}

        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={onStart}
            className="flex items-center gap-1.5 rounded border border-zinc-800 px-3 py-1.5 font-mono text-[0.6875rem] uppercase tracking-[0.2em] text-zinc-300 transition hover:border-zinc-700 hover:text-zinc-100"
          >
            <RotateCcw size={12} /> reintentar
          </button>
          <button
            type="button"
            onClick={onStop}
            disabled={!handle}
            className="flex items-center gap-1.5 rounded border border-zinc-800 px-3 py-1.5 font-mono text-[0.6875rem] uppercase tracking-[0.2em] text-zinc-300 transition hover:border-zinc-700 hover:text-zinc-100 disabled:opacity-40"
          >
            <Square size={11} /> parar
          </button>
          <button
            type="button"
            onClick={onPi}
            className="rounded border border-zinc-800 px-3 py-1.5 font-mono text-[0.6875rem] uppercase tracking-[0.2em] text-zinc-500 transition hover:border-zinc-700 hover:text-zinc-300"
          >
            volver a pi
          </button>
        </div>
      </div>
    </div>
  );
}
