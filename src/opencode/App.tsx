/**
 * Shell del motor **opencode** (rama `opencode`).
 *
 * Fase O0b del plan (`docs/plan-opencode.md` §6): arranca el servidor con
 * `oc_start`, espera a que responda `GET /api/info` (health en React, no en
 * Rust), se suscribe a la SSE y muestra el estado. Todavía no hay sidebar ni
 * chat: eso son O1 y O2.
 *
 * Reglas de esta carpeta:
 *   - **No importar** `src/App.tsx`, `src/lib/pi.ts` ni `src/types/pi.ts`.
 *   - Los componentes presentacionales de `src/components/` sí se reutilizan.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { readEngine, saveEngine } from "../lib/engine";
import { OcClient, waitForServer, type ServerHandle, type ServerInfo } from "./lib/api";
import {
  listenProcessExit,
  subscribe,
  type OcEvent,
  type OcEventStatus,
} from "./lib/events";

const EXPECTED_VERSION = "2.2.5";
const MAX_EVENTS = 8;

type Phase = "starting" | "ready" | "stopped" | "error";

/** Mensaje accionable a partir del enum `OcError` que serializa Rust. */
function describeStartError(error: unknown): string {
  const value = error as Record<string, unknown> | null;
  if (!value || typeof value !== "object" || typeof value.kind !== "string") {
    return String(error);
  }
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
      return `el servidor no anunció su URL en ${String(value.seconds)} s.${
        value.output ? `\n${String(value.output)}` : ""
      }`;
    case "exited":
      return `el servidor terminó antes de arrancar (código ${String(value.code)}).${
        value.output ? `\n${String(value.output)}` : ""
      }`;
    default:
      return JSON.stringify(value);
  }
}

export default function OpenCodeApp() {
  const [phase, setPhase] = useState<Phase>("starting");
  const [handle, setHandle] = useState<ServerHandle | null>(null);
  const [info, setInfo] = useState<ServerInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [streamStatus, setStreamStatus] = useState<OcEventStatus>("closed");
  const [reconnects, setReconnects] = useState(0);
  const [events, setEvents] = useState<OcEvent[]>([]);
  const abortRef = useRef<AbortController | null>(null);

  const client = useMemo(
    () => (handle ? new OcClient(handle.url, handle.password) : null),
    [handle],
  );

  const start = useCallback(async () => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setPhase("starting");
    setError(null);
    setInfo(null);
    setHandle(null);
    setEvents([]);

    try {
      const started = await invoke<ServerHandle>("oc_start");
      if (controller.signal.aborted) return;
      setHandle(started);

      const health = await waitForServer(new OcClient(started.url, started.password), {
        signal: controller.signal,
        timeoutMs: 20_000,
        onAttempt: (attempt) => {
          if (attempt > 1) setPhase("starting");
        },
      });
      if (controller.signal.aborted) return;
      setInfo(health);
      setPhase("ready");
    } catch (cause) {
      if (controller.signal.aborted) return;
      setError(describeStartError(cause));
      setPhase("error");
    }
  }, []);

  // Arranque del servidor al montar el shell.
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

  // SSE: se recrea con cada `oc_start` porque el password cambia.
  useEffect(() => {
    if (!handle || phase !== "ready") return;
    const close = subscribe({
      url: handle.url,
      password: handle.password,
      // Sin filtro en el servidor: en O0b lo que se quiere es ver el stream vivo.
      // O2 filtrará por tipos cuando el coste de parsear importe.
      onEvent: (event) => {
        setEvents((previous) => [event, ...previous].slice(0, MAX_EVENTS));
      },
      onStatus: setStreamStatus,
      onReconnect: () => setReconnects((n) => n + 1),
    });
    return close;
  }, [handle, phase]);

  const stop = useCallback(async () => {
    try {
      await invoke("oc_stop");
      setPhase("stopped");
      setHandle(null);
      setInfo(null);
    } catch (cause) {
      setError(String(cause));
      setPhase("error");
    }
  }, []);

  const version = info?.version ?? handle?.version ?? null;
  const versionMatches = version === EXPECTED_VERSION;

  return (
    <div className="min-h-screen bg-zinc-950 px-6 py-8">
      <div className="mx-auto max-w-2xl space-y-6">
        <header className="space-y-1">
          <div className="font-mono text-[0.75rem] uppercase tracking-[0.3em] text-amber-400">
            pi // harness · motor opencode
          </div>
          <h1 className="font-mono text-lg text-zinc-100">Fase O0b — servidor y stream</h1>
        </header>

        <section className="rounded border border-zinc-800 bg-zinc-900/30 p-4">
          <dl className="grid grid-cols-[8rem_1fr] gap-y-1 font-mono text-[0.75rem]">
            <dt className="text-zinc-600">estado</dt>
            <dd className={statusClass(phase)}>{statusLabel(phase)}</dd>

            <dt className="text-zinc-600">servidor</dt>
            <dd className="break-all text-zinc-300">{handle?.url ?? "—"}</dd>

            <dt className="text-zinc-600">versión</dt>
            <dd className={versionMatches ? "text-emerald-500" : "text-amber-400"}>
              {version ?? "—"}
              {version && !versionMatches ? ` (esperada ${EXPECTED_VERSION})` : ""}
            </dd>

            <dt className="text-zinc-600">stream</dt>
            <dd
              className={
                streamStatus === "open"
                  ? "text-emerald-500"
                  : streamStatus === "connecting"
                    ? "text-amber-400"
                    : "text-zinc-500"
              }
            >
              {streamStatus}
              {reconnects > 0 ? ` · ${reconnects} reconexión(es)` : ""}
            </dd>

            <dt className="text-zinc-600">pid</dt>
            <dd className="text-zinc-300">{info?.pid ?? "—"}</dd>
          </dl>
        </section>

        {error && (
          <pre className="whitespace-pre-wrap rounded border border-red-500/40 bg-red-500/5 p-3 font-mono text-[0.75rem] text-red-300">
            {error}
          </pre>
        )}

        <section className="space-y-2">
          <h2 className="font-mono text-[0.6875rem] uppercase tracking-[0.25em] text-zinc-600">
            últimos eventos sse
          </h2>
          {events.length === 0 ? (
            <p className="font-mono text-[0.75rem] text-zinc-600">
              {phase === "ready" ? "esperando eventos…" : "sin conexión"}
            </p>
          ) : (
            <ul className="space-y-1">
              {events.map((event, index) => (
                <li
                  key={`${event.type}-${index}`}
                  className="truncate rounded bg-zinc-900/40 px-2 py-1 font-mono text-[0.6875rem] text-zinc-400"
                >
                  <span className="text-amber-400/80">{event.type}</span>{" "}
                  <span className="text-zinc-600">{summarize(event)}</span>
                </li>
              ))}
            </ul>
          )}
        </section>

        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => void start()}
            disabled={phase === "starting" || phase === "ready"}
            className="rounded border border-zinc-800 px-3 py-1.5 font-mono text-[0.6875rem] uppercase tracking-[0.2em] text-zinc-300 transition hover:border-zinc-700 hover:text-zinc-100 disabled:opacity-40"
          >
            arrancar
          </button>
          <button
            type="button"
            onClick={() => void stop()}
            disabled={!handle}
            className="rounded border border-zinc-800 px-3 py-1.5 font-mono text-[0.6875rem] uppercase tracking-[0.2em] text-zinc-300 transition hover:border-zinc-700 hover:text-zinc-100 disabled:opacity-40"
          >
            parar
          </button>
          <button
            type="button"
            onClick={() => {
              // Parar el servidor antes de recargar: el shell de Pi no lo conoce y,
              // si no, quedaría vivo hasta cerrar la app (el proceso lo posee Rust).
              void invoke("oc_stop")
                .catch(() => {})
                .then(() => {
                  saveEngine("pi");
                  window.location.reload();
                });
            }}
            className="rounded border border-zinc-800 px-3 py-1.5 font-mono text-[0.6875rem] uppercase tracking-[0.2em] text-zinc-500 transition hover:border-zinc-700 hover:text-zinc-300"
          >
            volver a pi
          </button>
        </div>

        <p className="font-mono text-[0.6875rem] text-zinc-600">
          motor: {readEngine()} · bandera: pi-harness:engine · plan: docs/plan-opencode.md
        </p>
      </div>
    </div>
  );
}

function statusLabel(phase: Phase): string {
  switch (phase) {
    case "starting":
      return "arrancando…";
    case "ready":
      return "conectado";
    case "stopped":
      return "parado";
    case "error":
      return "error";
  }
}

function statusClass(phase: Phase): string {
  switch (phase) {
    case "ready":
      return "text-emerald-500";
    case "starting":
      return "text-amber-400";
    case "error":
      return "text-red-400";
    case "stopped":
      return "text-zinc-500";
  }
}

/** Resumen corto del evento para la lista de prueba. */
function summarize(event: OcEvent): string {
  const keys = ["sessionID", "id", "title", "status"];
  const parts: string[] = [];
  for (const key of keys) {
    const value = event[key];
    if (typeof value === "string") parts.push(`${key}=${value}`);
    else if (value && typeof value === "object" && typeof (value as { type?: string }).type === "string") {
      parts.push(`${key}=${(value as { type: string }).type}`);
    }
  }
  return parts.join(" ");
}
