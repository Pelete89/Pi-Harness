/**
 * Sidebar del motor opencode (fase O1).
 *
 * Copia adaptada de `components/Sidebar.tsx` (Pi): mismos estilos y mismos
 * gestos, pero los datos vienen de la API (`PublicSessionInfo`), con paginado
 * por cursor y búsqueda en el servidor. No hay selector de modelo todavía (O5)
 * ni de thinking (las variantes llegan con O5).
 */

import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { FolderPlus, GitBranch, GripVertical, Loader2, MessagesSquare, Plus, RefreshCw, Search } from "lucide-react";
import { clampSidebarWidth } from "../lib/prefs";
import type { EngineStatus } from "../types";
import Dropdown, { type DropdownItem } from "../components/Dropdown";
import EngineSwitch from "../components/EngineSwitch";
import type { Engine } from "../lib/engine";
import { fmtCostPerMillion, hhmm } from "../utils";
import { ago, fmtCost, shortPath } from "./lib/format";
import {
  fmtLimit,
  isFree,
  isSubscriptionModel,
  modelKey,
  providerChannel,
  providerChannelName,
  providerChannelTag,
  type OcModel,
} from "./lib/models";
import { sessionLabel, type OcProject, type OcSession } from "./lib/sessions";

interface Props {
  /** Directorio actual (proyecto). */
  directory: string;
  home: string | null;
  projects: OcProject[];
  onDirectoryChange: (directory: string) => void;
  /** Abre el diálogo nativo de carpetas para añadir un proyecto. */
  onAddProject: () => void;
  /** Abre el diálogo de worktrees del proyecto. */
  onWorktrees: () => void;
  /** Repo principal si el directorio abierto es un worktree (si no, `null`). */
  worktreeBase: string | null;
  onLeaveWorktree: () => void;

  sessions: OcSession[];
  activeId: string | null;
  onSelect: (session: OcSession) => void;
  onNew: () => void;

  /** Búsqueda delegada al servidor (la cadencia la marca este componente). */
  onSearch: (term: string) => void;
  hasMore: boolean;
  loadingMore: boolean;
  onLoadMore: () => void;

  /** Modelos del catálogo del servidor (Zen y Go; el ajuste «solo gratis» es opcional, V6). */
  models: OcModel[];
  /** `provider/id` del modelo elegido (o `null`). */
  modelKey: string | null;
  onModelChange: (key: string) => void;
  /** Refresco del catálogo (D-R9, el mismo gesto que en Pi). */
  onRefreshModels: () => void;
  refreshingModels: boolean;
  /** Hora del último refresco, para el `title` (D-R13). */
  lastModelsAt?: number | null;
  /** Variante del modelo («thinking»): `default`, `low`, `high`… */
  variant: string;
  variantOptions: string[];
  onVariantChange: (variant: string) => void;
  /** Agente de la sesión (`build`, `plan`, …): `null` si el servidor no lo dice. */
  agent: string | null;
  agentOptions: string[];
  onAgentChange: (agent: string) => void;

  status: EngineStatus;
  /** Sesiones en ejecución según `GET /api/session/active` + `session.status`. */
  busyIds: Set<string>;
  /** Versión del servidor (`/api/info`). */
  version: string | null;

  width: number;
  onWidthChange: (width: number) => void;
  headerAction?: ReactNode;
  /** Motor activo del conmutador de la cabecera (aquí siempre `opencode`). */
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

export default function Sidebar(p: Props) {
  const refreshTitle = p.refreshingModels
    ? "Refrescando el catálogo de modelos…"
    : `Refrescar el catálogo de modelos${p.lastModelsAt ? ` · último ${hhmm(p.lastModelsAt)}` : ""}`;
  const asideRef = useRef<HTMLElement>(null);
  const [live, setLive] = useState<number | null>(null);
  const liveRef = useRef<number | null>(null);
  const [term, setTerm] = useState("");

  // Búsqueda con retardo: teclear no dispara una petición por letra.
  useEffect(() => {
    const timer = setTimeout(() => p.onSearch(term.trim()), 300);
    return () => clearTimeout(timer);
    // `onSearch` cambia en cada render de App? Se asume estable (useCallback).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [term]);

  const commit = () => {
    if (liveRef.current != null) p.onWidthChange(liveRef.current);
    liveRef.current = null;
    setLive(null);
  };

  const startResize = (e: ReactPointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const left = asideRef.current?.getBoundingClientRect().left ?? 0;
    liveRef.current = p.width;
    setLive(p.width);

    const onMove = (ev: PointerEvent) => {
      const w = clampSidebarWidth(ev.clientX - left);
      liveRef.current = w;
      setLive(w);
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

  const items: DropdownItem[] = p.projects.map((project) => ({
    key: project.canonical,
    label: shortPath(project.canonical, p.home),
    hint: <span className="shrink-0 text-[0.6875rem] text-zinc-500">{ago(project.time.active)}</span>,
    tooltip: (
      <div className="space-y-1 font-mono text-[0.75rem]">
        <div className="break-all text-sm font-semibold text-zinc-100">
          {shortPath(project.canonical, p.home)}
        </div>
        <div className="my-1.5 border-t border-zinc-800" />
        <div className="flex justify-between gap-3">
          <span className="text-zinc-500">Actividad</span>
          <span className="text-zinc-200">{ago(project.time.active)}</span>
        </div>
        <div className="flex justify-between gap-3">
          <span className="text-zinc-500">Creado</span>
          <span className="text-zinc-200">{ago(project.time.created)}</span>
        </div>
      </div>
    ),
  }));
  // El directorio actual puede no estar registrado (aún sin sesiones): añadirlo.
  if (!items.some((item) => item.key === p.directory)) {
    items.unshift({ key: p.directory, label: shortPath(p.directory, p.home) });
  }

  // El catálogo del servidor: Zen (cuota gratis) y Go (suscripción) se distinguen
  // por el chip del canal y el coste real de cada modelo (no se inventa «gratis»).
  const modelItems: DropdownItem[] = p.models.map((model) => {
    const channel = providerChannel(model.providerID);
    const free = isFree(model);
    const cost = model.cost?.[0];
    const price = cost
      ? `${fmtCostPerMillion(cost.input)} / ${fmtCostPerMillion(cost.output)} por 1M`
      : "—";
    const tagClass =
      channel === "zen" ? "text-emerald-500" : channel === "go" ? "text-amber-400" : "text-zinc-500";
    return {
      key: modelKey(model),
      label: model.name || model.id,
      hint: (
        <span className="shrink-0 flex items-center gap-1.5 text-[0.6875rem]">
          <span className={tagClass}>{providerChannelTag(model.providerID)}</span>
          <span className="text-zinc-500">{fmtLimit(model.limit.context)}</span>
        </span>
      ),
      tooltip: (
        <div className="space-y-1 font-mono text-[0.75rem]">
          <div className="text-sm font-semibold text-zinc-100">{model.name || model.id}</div>
          <div className="truncate text-zinc-500">
            {model.providerID}/{model.id}
          </div>
          <div className="my-1.5 border-t border-zinc-800" />
          <div className="flex justify-between gap-3">
            <span className="text-zinc-500">Canal</span>
            <span className="text-zinc-200">{providerChannelName(model.providerID)}</span>
          </div>
          <div className="flex justify-between gap-3">
            <span className="text-zinc-500">Contexto</span>
            <span className="text-zinc-200">{fmtLimit(model.limit.context)}</span>
          </div>
          <div className="flex justify-between gap-3">
            <span className="text-zinc-500">Salida máx.</span>
            <span className="text-zinc-200">{fmtLimit(model.limit.output)}</span>
          </div>
          <div className="flex justify-between gap-3">
            <span className="text-zinc-500">Coste</span>
            {free ? (
              <span className="text-emerald-500">gratis</span>
            ) : channel === "go" ? (
              <span className="text-amber-400">cubierto por Go</span>
            ) : cost ? (
              <span className="text-zinc-200">{price}</span>
            ) : (
              <span className="text-zinc-500">—</span>
            )}
          </div>
          {!free && channel === "go" && cost && (
            <div className="flex justify-between gap-3">
              <span className="text-zinc-500">Precio de lista</span>
              <span className="text-zinc-400">{price}</span>
            </div>
          )}
          {isSubscriptionModel(model) && (
            <div className="pt-0.5 font-sans text-[0.65rem] leading-snug text-zinc-500">
              El uso cuenta para la cuota mensual de la suscripción OpenCode Go.
            </div>
          )}
          {model.capabilities?.reasoning && (
            <div className="flex justify-between gap-3">
              <span className="text-zinc-500">Razonamiento</span>
              <span className="text-zinc-200">sí</span>
            </div>
          )}
        </div>
      ),
    };
  });

  return (
    <aside
      ref={asideRef}
      style={{ width: live ?? p.width }}
      className="relative flex shrink-0 flex-col border-r border-zinc-800 bg-zinc-950"
    >
      <div
        onPointerDown={startResize}
        title="Arrastra para cambiar el ancho"
        className="group absolute inset-y-0 right-0 z-20 w-1.5 cursor-col-resize"
      >
        <div className="ml-auto h-full w-px bg-zinc-800 transition group-hover:bg-amber-500/60" />
        <GripVertical
          size={12}
          className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 text-zinc-600 opacity-0 transition group-hover:opacity-100"
        />
      </div>

      <div className="border-b border-zinc-800 px-4 py-3">
        <div className="flex items-center justify-between gap-2">
          <div className="font-mono text-sm font-bold tracking-widest text-zinc-100">
            PI<span className="text-amber-500">//</span>HARNESS
          </div>
          {p.headerAction}
        </div>
        <div className="mt-0.5 font-mono text-[0.6875rem] tracking-wider text-zinc-600">
          OPENCODE
        </div>
        <EngineSwitch engine={p.engine} onSwitch={p.onSwitchEngine} busy={p.switchingEngine} />
      </div>

      <div className="border-b border-zinc-800 px-4 py-3">
        <div className="flex items-center justify-between">
          <label className="font-mono text-[0.6875rem] tracking-widest text-zinc-500">PROYECTO</label>
          <span className="flex items-center gap-1">
            <button
              onClick={p.onWorktrees}
              title="Worktrees del proyecto (ramas aisladas)"
              className="flex items-center gap-1 rounded px-1.5 py-0.5 font-mono text-[0.6875rem] tracking-widest text-zinc-500 transition hover:bg-zinc-800 hover:text-amber-400"
            >
              <GitBranch size={11} /> RAMAS
            </button>
            <button
              onClick={p.onAddProject}
              title="Añadir un proyecto: elegir una carpeta"
              className="flex items-center gap-1 rounded px-1.5 py-0.5 font-mono text-[0.6875rem] tracking-widest text-zinc-500 transition hover:bg-zinc-800 hover:text-amber-400"
            >
              <FolderPlus size={11} /> AÑADIR
            </button>
          </span>
        </div>
        <Dropdown
          items={items}
          value={p.directory}
          placeholder={shortPath(p.directory, p.home)}
          title="Cambiar de proyecto"
          direction="down"
          disabled={false}
          onChange={p.onDirectoryChange}
        />
        {p.worktreeBase && (
          <div className="mt-1 flex items-center gap-1.5 font-mono text-[0.625rem]">
            <GitBranch size={10} className="shrink-0 text-amber-500" />
            <span className="min-w-0 flex-1 truncate text-amber-400/90" title={p.worktreeBase}>
              worktree de {shortPath(p.worktreeBase, p.home)}
            </span>
            <button
              type="button"
              onClick={p.onLeaveWorktree}
              title="Volver al repositorio principal"
              className="shrink-0 rounded px-1 py-0.5 uppercase tracking-widest text-zinc-500 transition hover:bg-zinc-800 hover:text-zinc-200"
            >
              volver
            </button>
          </div>
        )}
      </div>

      <div className="px-3 pt-3">
        <button
          onClick={p.onNew}
          className="flex w-full items-center justify-center gap-2 rounded border border-zinc-700 bg-zinc-900 px-3 py-2 font-mono text-xs tracking-widest text-amber-400 transition hover:border-amber-600/50 hover:bg-zinc-800"
        >
          <Plus size={14} /> NUEVA SESIÓN
        </button>
      </div>

      <div className="mt-3 flex items-center gap-2 px-4 font-mono text-[0.6875rem] tracking-widest text-zinc-500">
        <MessagesSquare size={12} />
        HILOS ({p.sessions.length}
        {p.hasMore ? "+" : ""})
      </div>

      <div className="mt-1 px-3">
        <label className="flex items-center gap-1.5 rounded border border-zinc-800 bg-zinc-900/60 px-2 py-1">
          <Search size={11} className="shrink-0 text-zinc-600" />
          <input
            value={term}
            onChange={(event) => setTerm(event.target.value)}
            placeholder="buscar sesión…"
            spellCheck={false}
            className="w-full bg-transparent font-mono text-[0.6875rem] text-zinc-300 outline-none placeholder:text-zinc-600"
          />
        </label>
      </div>

      <div className="mt-2 flex-1 overflow-y-auto overscroll-contain pb-2">
        {p.sessions.length === 0 && (
          <div className="px-4 py-2 text-xs text-zinc-600">
            {term ? "Sin resultados." : "Sin sesiones en este proyecto."}
          </div>
        )}
        {p.sessions.map((session) => {
          const active = session.id === p.activeId;
          const busy = p.busyIds.has(session.id);
          return (
            <button
              key={session.id}
              onClick={() => p.onSelect(session)}
              className={`block w-full border-l-2 px-3 py-2 text-left transition ${
                active ? "border-amber-500 bg-zinc-900" : "border-transparent hover:bg-zinc-900/60"
              }`}
            >
              <div
                className={`line-clamp-2 text-xs leading-snug ${
                  active ? "text-zinc-100" : "text-zinc-400"
                }`}
              >
                {sessionLabel(session)}
              </div>
              <div className="mt-1 flex items-center gap-2 font-mono text-[0.6875rem] text-zinc-600">
                {busy && <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-amber-400" />}
                <span>{ago(session.time.updated)}</span>
                <span>·</span>
                <span>{session.model?.id ?? "sin modelo"}</span>
                {(session.cost ?? 0) > 0 && (
                  <>
                    <span>·</span>
                    <span>{fmtCost(session.cost)}</span>
                  </>
                )}
              </div>
            </button>
          );
        })}
        {p.hasMore && (
          <button
            onClick={p.onLoadMore}
            disabled={p.loadingMore}
            className="mt-1 w-full px-3 py-1.5 font-mono text-[0.6875rem] uppercase tracking-widest text-zinc-500 transition hover:text-amber-400 disabled:opacity-40"
          >
            {p.loadingMore ? "cargando…" : "cargar más"}
          </button>
        )}
      </div>

      <div className="border-t border-zinc-800/80 px-4 pb-3 pt-2">
        <div className="flex items-center gap-1">
          <div className="min-w-0 flex-1">
            <Dropdown
              items={modelItems}
              value={p.modelKey}
              placeholder="modelo: —"
              title="Cambiar el modelo de la sesión"
              disabled={p.models.length === 0}
              searchable
              searchPlaceholder="buscar modelo…"
              onChange={p.onModelChange}
            />
          </div>
          {/* D-R9: el botón va en la misma fila del selector. Con la lista vacía
              también se puede refrescar, que es justo cuando llegó vacía. */}
          <button
            type="button"
            onClick={p.onRefreshModels}
            disabled={p.status === "busy" || p.refreshingModels}
            title={refreshTitle}
            aria-label="Refrescar el catálogo de modelos"
            className="mt-1.5 shrink-0 rounded p-1 text-zinc-500 transition hover:bg-zinc-800 hover:text-amber-400 disabled:opacity-40 disabled:text-zinc-700"
          >
            {p.refreshingModels ? (
              <Loader2 size={12} className="animate-spin" />
            ) : (
              <RefreshCw size={12} />
            )}
          </button>
        </div>
        <Dropdown
          items={p.agentOptions.map((agent) => ({ key: agent, label: agent }))}
          value={p.agent ?? ""}
          prefix="agente: "
          placeholder="agente: —"
          title="Agente de la sesión (build, plan…)"
          disabled={p.agentOptions.length === 0}
          onChange={p.onAgentChange}
        />
        <Dropdown
          items={p.variantOptions.map((variant) => ({ key: variant, label: variant }))}
          value={p.variant}
          prefix="thinking: "
          placeholder="thinking: —"
          title={
            p.variantOptions.length > 1
              ? "Nivel de razonamiento del modelo (variante)"
              : "Este modelo no admite niveles de razonamiento"
          }
          disabled={p.variantOptions.length <= 1}
          onChange={p.onVariantChange}
        />
        <div className="mt-1.5 flex items-center gap-2 font-mono text-[0.6875rem]">
          <Led status={p.status} />
          <span className="tracking-widest text-zinc-500">
            {p.status === "busy"
              ? "EJECUTANDO"
              : p.status === "idle"
                ? "EN LÍNEA"
                : p.status === "error"
                  ? "ERROR"
                  : "CONECTANDO…"}
          </span>
          <span className="ml-auto text-zinc-600">{p.version ? `v${p.version}` : "—"}</span>
        </div>
        <div className="mt-1 truncate font-mono text-[0.6875rem] text-zinc-600">
          {p.activeId ? `sesión ${p.activeId.slice(0, 12)}` : ""}
        </div>
      </div>
    </aside>
  );
}
