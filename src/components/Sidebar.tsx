import { FolderPlus, GripVertical, ImageIcon, Loader2, MessagesSquare, Plus, RefreshCw } from "lucide-react";
import { useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { clampSidebarWidth } from "../lib/prefs";
import type { BridgeStatus, ModelInfo, ProjectInfo, SessionInfo } from "../types";
import { timeAgo, fmtCostPerMillion, totalCost, hhmm } from "../utils";
import Dropdown, { type DropdownItem } from "./Dropdown";
import EngineSwitch from "./EngineSwitch";
import type { Engine } from "../lib/engine";

interface Props {
  workspace: string;
  onWorkspaceChange: (ws: string) => void;
  sessions: SessionInfo[];
  activePath: string | null;
  onSelect: (s: SessionInfo) => void;
  onNew: () => void;
  model: string | null;
  status: BridgeStatus;
  sessionId: string | null;
  models: ModelInfo[];
  modelKey: string | null;
  onModelChange: (key: string) => void;
  /** Refresco del catálogo (D-R1) y estado del botón (D-R9). */
  onRefreshModels: () => void;
  refreshingModels: boolean;
  /** Hora del último refresco, para el `title` (D-R13). */
  lastModelsAt?: number | null;
  /** Login de proveedor en curso: el sidecar rechaza el refresco (D-R5). */
  activeLogin: boolean;
  thinkingLevel: string | null;
  thinkingOptions: string[];
  onThinkingChange: (level: string) => void;
  projects: ProjectInfo[];
  home: string | null;
  /** Abre el diálogo de carpetas para añadir un proyecto nuevo. */
  onAddProject: () => void;
  /** Acción de la cabecera (el menú de opciones lo monta `App`). */
  headerAction?: ReactNode;
  /** Motor activo del conmutador de la cabecera. */
  engine: Engine;
  onSwitchEngine: (next: Engine) => void;
  switchingEngine?: boolean;
  /** Ancho actual del sidebar (px) y cambio al arrastrar el borde derecho. */
  width: number;
  onWidthChange: (width: number) => void;
}

function Led({ status }: { status: BridgeStatus }) {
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

/** Formatea tokens: 128000 -> "128k", 1000000 -> "1.0M". */
function fmtTokens(n?: number): string {
  if (n == null) return "—";
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1000) return `${Math.round(n / 1000)}k`;
  return String(n);
}

/** Bocadillo con la ficha del modelo. */
function ModelDetails({ m }: { m: ModelInfo }) {
  const row = (k: string, v: string) => (
    <div className="flex justify-between gap-3">
      <span className="text-zinc-500">{k}</span>
      <span className="text-right text-zinc-200">{v}</span>
    </div>
  );
  const inputs = (m.input ?? ["text"])
    .map((i) => (i === "image" ? "imagen" : "texto"))
    .join(", ");
  return (
    <div className="space-y-1 font-mono text-[0.75rem]">
      <div className="text-sm font-semibold text-zinc-100">{m.name ?? m.id}</div>
      <div className="truncate text-zinc-500">
        {m.provider}/{m.id}
      </div>
      <div className="my-1.5 border-t border-zinc-800" />
      {row("Entrada", inputs)}
      {row("Thinking", m.reasoning ? "sí" : "no")}
      {row("Contexto", fmtTokens(m.contextWindow))}
      {row("Salida máx.", fmtTokens(m.maxTokens))}
      {m.cost && (
        <>
          <div className="text-zinc-400 text-[0.65rem] mt-2 mb-1 font-sans">Coste por millón de tokens</div>
          {row("Entrada", fmtCostPerMillion(m.cost.input))}
          <div className="flex justify-between gap-3">
            <span className="text-zinc-500">Salida</span>
            <span className="text-right font-semibold text-amber-400">{fmtCostPerMillion(m.cost.output)}</span>
          </div>
          {m.cost.cacheRead != null && m.cost.cacheRead > 0 && row("Caché lectura", fmtCostPerMillion(m.cost.cacheRead))}
          {m.cost.cacheWrite != null && m.cost.cacheWrite > 0 && row("Caché escritura", fmtCostPerMillion(m.cost.cacheWrite))}
          <div className="my-1.5 border-t border-zinc-800" />
          {row("Total", fmtCostPerMillion(totalCost(m.cost)))}
        </>
      )}
    </div>
  );
}

/** Muestra la ruta con `~` en lugar del home. */
function shortPath(path: string, home: string | null): string {
  if (!home) return path;
  if (path === home) return "~";
  if (path.startsWith(`${home}/`)) return `~${path.slice(home.length)}`;
  return path;
}

/** Convierte `~` y `~/...` en la ruta absoluta del home. */
function normalizeWs(ws: string, home: string | null): string {
  if (!home) return ws;
  if (ws === "~") return home;
  if (ws.startsWith("~/")) return `${home}${ws.slice(1)}`;
  return ws;
}

/** Bocadillo con los datos del proyecto. */
function ProjectDetails({ pr, home }: { pr: ProjectInfo; home: string | null }) {
  const row = (k: string, v: string) => (
    <div className="flex justify-between gap-3">
      <span className="text-zinc-500">{k}</span>
      <span className="text-right text-zinc-200">{v}</span>
    </div>
  );
  return (
    <div className="space-y-1 font-mono text-[0.75rem]">
      <div className="break-all text-sm font-semibold text-zinc-100">{shortPath(pr.cwd, home)}</div>
      <div className="my-1.5 border-t border-zinc-800" />
      {row("Sesiones", String(pr.sessionCount))}
      {row("Última actividad", timeAgo(pr.modified))}
    </div>
  );
}

export default function Sidebar(p: Props) {
  const busy = p.status === "busy";
  const refreshTitle = p.refreshingModels
    ? "Refrescando el catálogo de modelos…"
    : `Refrescar el catálogo de modelos${p.lastModelsAt ? ` · último ${hhmm(p.lastModelsAt)}` : ""}`;
  const asideRef = useRef<HTMLElement>(null);
  /**
   * Ancho vivo durante el arrastre. Se aplica en cada `pointermove` (mismo tacto
   * que la ficha de la derecha): el chat se re-maqueta al nuevo ancho, pero su
   * scroll no se toca, así que no salta de posición.
   */
  const [live, setLive] = useState<number | null>(null);
  const liveRef = useRef<number | null>(null);

  // Al soltar, el ancho definitivo se avisa una sola vez (y se persiste en App).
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
  const wsKey = normalizeWs(p.workspace, p.home);
  const projectItems: DropdownItem[] = p.projects.map((pr) => ({
    key: pr.cwd,
    label: shortPath(pr.cwd, p.home),
    hint: <span className="shrink-0 text-[0.6875rem] text-zinc-500">{pr.sessionCount}</span>,
    tooltip: <ProjectDetails pr={pr} home={p.home} />,
  }));
  // El proyecto actual puede no tener sesiones: añadirlo igualmente.
  if (!projectItems.some((it) => it.key === wsKey)) {
    projectItems.unshift({ key: wsKey, label: shortPath(wsKey, p.home) });
  }
  return (
    <aside
      ref={asideRef}
      style={{ width: live ?? p.width }}
      className="absolute inset-y-0 left-0 z-30 flex flex-col border-r border-zinc-700 bg-zinc-950/95 shadow-2xl shadow-black/60 backdrop-blur-sm"
    >
      {/* Borde redimensionable */}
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
      {/* Cabecera */}
      <div className="border-b border-zinc-800 px-4 py-3">
        <div className="flex items-center justify-between gap-2">
          <div className="font-mono text-sm font-bold tracking-widest text-zinc-100">
            PI<span className="text-amber-500">//</span>HARNESS
          </div>
          {p.headerAction}
        </div>
        <div className="mt-0.5 font-mono text-[0.6875rem] tracking-wider text-zinc-600">
          CODING AGENT
        </div>
        <EngineSwitch engine={p.engine} onSwitch={p.onSwitchEngine} busy={p.switchingEngine} />
      </div>

      {/* Proyecto (workspace) */}
      <div className="border-b border-zinc-800 px-4 py-3">
        <div className="flex items-center justify-between">
          <label className="font-mono text-[0.6875rem] tracking-widest text-zinc-500">
            PROYECTO
          </label>
          <button
            onClick={p.onAddProject}
            disabled={busy}
            title="Añadir un proyecto: elegir una carpeta"
            className="flex items-center gap-1 rounded px-1.5 py-0.5 font-mono text-[0.6875rem] tracking-widest text-zinc-500 transition hover:bg-zinc-800 hover:text-amber-400 disabled:cursor-not-allowed disabled:opacity-40"
          >
            <FolderPlus size={11} /> AÑADIR
          </button>
        </div>
        <Dropdown
          items={projectItems}
          value={wsKey}
          placeholder={shortPath(p.workspace, p.home)}
          title="Cambiar de proyecto (reinicia el runtime; no disponible mientras el agente trabaja)"
          disabled={busy}
          direction="down"
          onChange={p.onWorkspaceChange}
        />
      </div>

      {/* Nueva sesión */}
      <div className="px-3 pt-3">
        <button
          onClick={p.onNew}
          className="flex w-full items-center justify-center gap-2 rounded border border-zinc-700 bg-zinc-900 px-3 py-2 font-mono text-xs tracking-widest text-amber-400 transition hover:border-amber-600/50 hover:bg-zinc-800"
        >
          <Plus size={14} /> NUEVA SESIÓN
        </button>
      </div>

      {/* Hilos / sesiones (JSONL) */}
      <div className="mt-3 flex items-center gap-2 px-4 font-mono text-[0.6875rem] tracking-widest text-zinc-500">
        <MessagesSquare size={12} />
        HILOS ({p.sessions.length})
      </div>

      <div className="mt-1 flex-1 overflow-y-auto overscroll-contain pb-2">
        {p.sessions.length === 0 && (
          <div className="px-4 py-2 text-xs text-zinc-600">Sin sesiones en este workspace.</div>
        )}
        {p.sessions.map((s) => {
          const active = s.path === p.activePath;
          return (
            <button
              key={s.path}
              onClick={() => p.onSelect(s)}
              className={`block w-full border-l-2 px-3 py-2 text-left transition ${
                active
                  ? "border-amber-500 bg-zinc-900"
                  : "border-transparent hover:bg-zinc-900/60"
              }`}
            >
              <div
                className={`line-clamp-2 text-xs leading-snug ${
                  active ? "text-zinc-100" : "text-zinc-400"
                }`}
              >
                {s.firstMessage || "(sin mensajes)"}
              </div>
              <div className="mt-1 flex items-center gap-2 font-mono text-[0.6875rem] text-zinc-600">
                {/* `modified` es opcional: el JSONL de llama/MLX puede no traer fechas. */}
                <span>{s.modified ? timeAgo(s.modified) : "—"}</span>
                <span>·</span>
                <span>{s.messageCount} msgs</span>
              </div>
            </button>
          );
        })}
      </div>

      {/* Pie: estado + modelo + thinking (sin línea divisoria) */}
      <div className="px-4 pb-3 pt-1.5">
        <div className="flex items-center gap-2 font-mono text-[0.6875rem]">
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
        </div>

        <div className="flex items-center gap-1">
          <div className="min-w-0 flex-1">
            <Dropdown
              items={p.models.map((m) => ({
                key: `${m.provider}/${m.id}`,
                label: `${m.provider} / ${m.name ?? m.id}`,
                tooltip: <ModelDetails m={m} />,
                hint: m.input?.includes("image") ? (
                  <ImageIcon size={12} className="shrink-0 text-amber-500" aria-label="acepta imagen" />
                ) : null,
              }))}
              value={p.modelKey}
              placeholder={p.model ? `model: ${p.model}` : "model: —"}
              title="Cambiar modelo (no disponible mientras el agente trabaja)"
              disabled={busy || p.models.length === 0}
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
            disabled={busy || p.refreshingModels || p.activeLogin}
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
          items={p.thinkingOptions.map((l) => ({ key: l, label: l }))}
          value={p.thinkingLevel}
          prefix="thinking: "
          placeholder="thinking: —"
          title="Nivel de thinking (no disponible mientras el agente trabaja)"
          disabled={busy || p.thinkingOptions.length <= 1}
          onChange={p.onThinkingChange}
        />

        <div className="mt-1 truncate font-mono text-[0.6875rem] text-zinc-600">
          {p.sessionId ? `sesión ${p.sessionId.slice(0, 8)}` : ""}
        </div>
      </div>
    </aside>
  );
}
