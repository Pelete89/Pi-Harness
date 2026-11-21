/**
 * Sidebar del motor **MLX**: sesiones del proyecto y catálogo de modelos.
 *
 * Mismos gestos y estilos que el sidebar de llama (cabecera con el conmutador de motor,
 * lista de sesiones, pie de exportación y asa de redimensionado). Lo propio de MLX es la
 * sección de catálogo: cada entrada muestra su estado (plan §4.2) y la acción que toca.
 * Las acciones que necesitan consentimiento (instalar, descargar) abren el panel del
 * motor, que es donde se pide.
 */

import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { Download, FileJson, FolderPlus, GripVertical, MessageSquarePlus, RefreshCw } from "lucide-react";
import EngineSwitch from "../components/EngineSwitch";
import { clampSidebarWidth } from "../lib/prefs";
import type { Engine } from "../lib/engine";
import type { EngineStatus } from "../types/ui";
import { shortPath, timeAgo } from "../utils";
import { modelUsable, stateLabel } from "./lib/adapters";
import type { MlxEntryView } from "./lib/engine";
import { sessionTime, sessionTitle, type MlxSessionInfo } from "./lib/sessions";

interface Props {
  workspace: string;
  home: string | null;
  onPickWorkspace: () => void;

  sessions: MlxSessionInfo[];
  activePath: string | null;
  onSelect: (session: MlxSessionInfo) => void;
  onNew: () => void;
  onRefresh: () => void;

  entries: MlxEntryView[];
  catalogError: string | null;
  /** Id del modelo que tiene el server ahora mismo (si hay). */
  runningId: string | null;
  busy: boolean;
  onUse: (modelId: string) => void;
  /** Abre el panel del motor (instalar, descargar, reintentar). */
  onOpenPanel: () => void;
  runtimeLabel: string;

  status: EngineStatus;

  width: number;
  onWidthChange: (width: number) => void;

  onExport: (format: "md" | "json") => void;
  canExport: boolean;

  engine: Engine;
  onSwitchEngine: (next: Engine) => void;
  switchingEngine?: boolean;
}

function Led({ status }: { status: EngineStatus }) {
  const cls =
    status === "busy"
      ? "bg-amber-400 animate-pulse"
      : status === "idle"
        ? "bg-emerald-500"
        : status === "error"
          ? "bg-red-500"
          : "bg-zinc-600 animate-pulse";
  return <span className={`inline-block h-2 w-2 rounded-full ${cls}`} />;
}

const ACTION =
  "shrink-0 rounded border px-1.5 py-0.5 font-mono text-[0.625rem] transition disabled:cursor-not-allowed disabled:opacity-50";

/** Acción de una entrada del catálogo según su estado (plan §4.2). */
function CatalogRow({
  entry,
  running,
  busy,
  onUse,
  onOpenPanel,
}: {
  entry: MlxEntryView;
  running: boolean;
  busy: boolean;
  onUse: (id: string) => void;
  onOpenPanel: () => void;
}) {
  let action: { label: string; onClick: () => void; disabled?: boolean } | null = null;
  if (modelUsable(entry.state)) {
    action = running
      ? { label: "EN USO", onClick: () => {}, disabled: true }
      : { label: "USAR", onClick: () => onUse(entry.id), disabled: busy };
  } else if (entry.state === "falta_runtime") {
    action = { label: "INSTALAR", onClick: onOpenPanel };
  } else if (entry.state === "falta_descargar") {
    action = { label: "DESCARGAR", onClick: onOpenPanel };
  } else if (entry.state === "error") {
    action = { label: "REINTENTAR", onClick: onOpenPanel };
  }

  const tone =
    entry.state === "no_aplicable"
      ? "text-zinc-600"
      : entry.state === "error"
        ? "text-red-400"
        : modelUsable(entry.state)
          ? "text-emerald-400"
          : "text-amber-400";

  return (
    <div className="mb-2 rounded border border-zinc-800/70 px-2 py-1.5" title={entry.reason || entry.repo}>
      <div className="truncate font-mono text-[0.75rem] text-zinc-300">{entry.name}</div>
      <div className="mt-1 flex items-center justify-between gap-2">
        <span className={`truncate font-mono text-[0.625rem] ${tone}`}>{stateLabel(entry.state)}</span>
        {action && (
          <button
            type="button"
            onClick={action.onClick}
            disabled={action.disabled}
            className={`${ACTION} border-zinc-800 bg-zinc-900 text-zinc-300 hover:border-zinc-700`}
          >
            {action.label}
          </button>
        )}
      </div>
    </div>
  );
}

export default function Sidebar(props: Props) {
  const asideRef = useRef<HTMLElement>(null);
  const [live, setLive] = useState<number | null>(null);
  const liveRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      // Al desmontar sin soltar el asa, se persiste el último ancho vivo.
      if (liveRef.current != null) props.onWidthChange(liveRef.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const commit = () => {
    if (liveRef.current != null) props.onWidthChange(liveRef.current);
    liveRef.current = null;
    setLive(null);
  };

  const startResize = (e: ReactPointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const left = asideRef.current?.getBoundingClientRect().left ?? 0;
    liveRef.current = props.width;
    setLive(props.width);

    const onMove = (ev: PointerEvent) => {
      const width = clampSidebarWidth(ev.clientX - left);
      liveRef.current = width;
      setLive(width);
    };
    const stop = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", stop);
      window.removeEventListener("pointercancel", stop);
      document.body.style.userSelect = "";
      document.body.style.cursor = "";
      commit();
    };
    document.body.style.userSelect = "none";
    document.body.style.cursor = "col-resize";
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", stop);
    window.addEventListener("pointercancel", stop);
  };

  const width = live ?? props.width;

  return (
    <aside
      ref={asideRef}
      style={{ width }}
      className="absolute inset-y-0 left-0 z-30 flex flex-col border-r border-zinc-800 bg-zinc-950/95 backdrop-blur"
    >
      {/* cabecera */}
      <div className="shrink-0 border-b border-zinc-800 px-4 py-3">
        <div className="min-w-0">
          <div className="font-mono text-[0.75rem] uppercase tracking-[0.3em] text-zinc-500">pi // harness</div>
          <h1 className="truncate font-mono text-lg text-zinc-100">MLX</h1>
        </div>
        <EngineSwitch engine={props.engine} onSwitch={props.onSwitchEngine} busy={props.switchingEngine} />
        <div className="mt-2 flex items-center gap-2 font-mono text-[0.6875rem] text-zinc-500">
          <Led status={props.status} />
          <span className="truncate">{props.runtimeLabel}</span>
        </div>
      </div>

      {/* proyecto */}
      <div className="shrink-0 border-b border-zinc-800 px-4 py-2">
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="font-mono text-[0.625rem] uppercase tracking-[0.2em] text-zinc-600">proyecto</div>
            <button
              type="button"
              onClick={props.onPickWorkspace}
              title={props.workspace}
              className="block max-w-full truncate text-left font-mono text-[0.75rem] text-zinc-300 transition hover:text-amber-300"
            >
              {shortPath(props.workspace, props.home)}
            </button>
          </div>
          <button
            type="button"
            onClick={props.onPickWorkspace}
            title="Cambiar de proyecto (diálogo nativo de carpetas)"
            className="rounded border border-zinc-800 p-1 text-zinc-500 transition hover:border-zinc-700 hover:text-zinc-300"
          >
            <FolderPlus size={12} />
          </button>
        </div>
      </div>

      {/* sesiones */}
      <div className="flex shrink-0 items-center justify-between gap-2 px-4 pb-1 pt-2">
        <span className="font-mono text-[0.625rem] uppercase tracking-[0.2em] text-zinc-600">
          sesiones · {props.sessions.length}
        </span>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={props.onRefresh}
            title="Volver a leer las sesiones del disco"
            className="rounded border border-zinc-800 p-1 text-zinc-500 transition hover:border-zinc-700 hover:text-zinc-300"
          >
            <RefreshCw size={12} />
          </button>
          <button
            type="button"
            onClick={props.onNew}
            title="Sesión nueva"
            className="rounded border border-zinc-800 p-1 text-zinc-500 transition hover:border-zinc-700 hover:text-zinc-300"
          >
            <MessageSquarePlus size={12} />
          </button>
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 pb-3">
        {props.sessions.length === 0 && (
          <div className="px-2 py-3 font-mono text-[0.6875rem] text-zinc-600">sin sesiones en este proyecto</div>
        )}
        {props.sessions.map((session) => {
          const active = session.path === props.activePath;
          const at = sessionTime(session);
          return (
            <button
              key={session.path}
              type="button"
              onClick={() => props.onSelect(session)}
              title={session.path}
              className={`mb-1 block w-full rounded border px-2 py-1.5 text-left transition ${
                active
                  ? "border-amber-800/60 bg-amber-950/25"
                  : "border-transparent hover:border-zinc-800 hover:bg-zinc-900/60"
              }`}
            >
              <div className={`truncate font-mono text-[0.75rem] ${active ? "text-amber-200" : "text-zinc-300"}`}>
                {sessionTitle(session)}
              </div>
              <div className="mt-0.5 flex items-center gap-2 font-mono text-[0.625rem] text-zinc-600">
                <span>{session.messageCount} msj</span>
                {at != null && (
                  <>
                    <span className="text-zinc-700">·</span>
                    <span>{timeAgo(new Date(at).toISOString())}</span>
                  </>
                )}
                {session.model && (
                  <>
                    <span className="text-zinc-700">·</span>
                    <span className="truncate">{session.model}</span>
                  </>
                )}
              </div>
            </button>
          );
        })}
      </div>

      {/* catálogo de modelos */}
      <div className="max-h-[45%] shrink-0 overflow-y-auto overscroll-contain border-t border-zinc-800 px-4 py-2">
        <div className="mb-1.5 font-mono text-[0.625rem] uppercase tracking-[0.2em] text-zinc-600">catálogo</div>
        {props.catalogError && (
          <div className="mb-2 font-mono text-[0.6875rem] text-red-400">{props.catalogError}</div>
        )}
        {props.entries.length === 0 && !props.catalogError && (
          <div className="font-mono text-[0.6875rem] text-zinc-600">sin entradas</div>
        )}
        {props.entries.map((entry) => (
          <CatalogRow
            key={entry.id}
            entry={entry}
            running={props.runningId === entry.id}
            busy={props.busy}
            onUse={props.onUse}
            onOpenPanel={props.onOpenPanel}
          />
        ))}
      </div>

      {/* pie: exportar */}
      <div className="shrink-0 border-t border-zinc-800 px-4 py-2">
        <div className="mb-1 font-mono text-[0.625rem] uppercase tracking-[0.2em] text-zinc-600">exportar</div>
        <div className="flex items-center gap-2 font-mono text-[0.6875rem]">
          <button
            type="button"
            onClick={() => props.onExport("md")}
            disabled={!props.canExport}
            className="flex items-center gap-1 rounded border border-zinc-800 bg-zinc-900 px-2 py-1 text-zinc-300 transition hover:border-zinc-700 disabled:cursor-not-allowed disabled:opacity-50"
          >
            <Download size={11} /> MARKDOWN
          </button>
          <button
            type="button"
            onClick={() => props.onExport("json")}
            disabled={!props.canExport}
            className="flex items-center gap-1 rounded border border-zinc-800 bg-zinc-900 px-2 py-1 text-zinc-300 transition hover:border-zinc-700 disabled:cursor-not-allowed disabled:opacity-50"
          >
            <FileJson size={11} /> JSON
          </button>
        </div>
      </div>

      {/* asa de redimensionado */}
      <div
        role="separator"
        aria-orientation="vertical"
        onPointerDown={startResize}
        className="absolute inset-y-0 -right-[3px] z-10 w-[6px] cursor-col-resize bg-transparent transition hover:bg-amber-500/30"
      >
        <GripVertical
          size={12}
          className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 text-transparent transition group-hover:text-zinc-500"
        />
      </div>
    </aside>
  );
}
