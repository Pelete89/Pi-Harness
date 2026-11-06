import { FolderPlus, ImageIcon, MessagesSquare, Plus } from "lucide-react";
import type { BridgeStatus, ModelInfo, ProjectInfo, SessionInfo } from "../types";
import { timeAgo } from "../utils";
import Dropdown, { type DropdownItem } from "./Dropdown";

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
  thinkingLevel: string | null;
  thinkingOptions: string[];
  onThinkingChange: (level: string) => void;
  projects: ProjectInfo[];
  home: string | null;
  /** Abre el diálogo de carpetas para añadir un proyecto nuevo. */
  onAddProject: () => void;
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
    <div className="space-y-1 font-mono text-[11px]">
      <div className="text-sm font-semibold text-zinc-100">{m.name ?? m.id}</div>
      <div className="truncate text-zinc-500">
        {m.provider}/{m.id}
      </div>
      <div className="my-1.5 border-t border-zinc-800" />
      {row("Entrada", inputs)}
      {row("Thinking", m.reasoning ? "sí" : "no")}
      {row("Contexto", fmtTokens(m.contextWindow))}
      {row("Salida máx.", fmtTokens(m.maxTokens))}
      {m.cost && row("$/M in · out", `${m.cost.input} · ${m.cost.output}`)}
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
    <div className="space-y-1 font-mono text-[11px]">
      <div className="break-all text-sm font-semibold text-zinc-100">{shortPath(pr.cwd, home)}</div>
      <div className="my-1.5 border-t border-zinc-800" />
      {row("Sesiones", String(pr.sessionCount))}
      {row("Última actividad", timeAgo(pr.modified))}
    </div>
  );
}

export default function Sidebar(p: Props) {
  const busy = p.status === "busy";
  const wsKey = normalizeWs(p.workspace, p.home);
  const projectItems: DropdownItem[] = p.projects.map((pr) => ({
    key: pr.cwd,
    label: shortPath(pr.cwd, p.home),
    hint: <span className="shrink-0 text-[10px] text-zinc-500">{pr.sessionCount}</span>,
    tooltip: <ProjectDetails pr={pr} home={p.home} />,
  }));
  // El proyecto actual puede no tener sesiones: añadirlo igualmente.
  if (!projectItems.some((it) => it.key === wsKey)) {
    projectItems.unshift({ key: wsKey, label: shortPath(wsKey, p.home) });
  }
  return (
    <aside className="flex w-72 shrink-0 flex-col border-r border-zinc-800 bg-zinc-950">
      {/* Cabecera */}
      <div className="border-b border-zinc-800 px-4 py-3">
        <div className="font-mono text-sm font-bold tracking-widest text-zinc-100">
          PI<span className="text-amber-500">//</span>HARNESS
        </div>
        <div className="mt-0.5 font-mono text-[10px] tracking-wider text-zinc-600">
          CODING AGENT · TAURI v2
        </div>
      </div>

      {/* Proyecto (workspace) */}
      <div className="border-b border-zinc-800 px-4 py-3">
        <div className="flex items-center justify-between">
          <label className="font-mono text-[10px] tracking-widest text-zinc-500">
            PROYECTO
          </label>
          <button
            onClick={p.onAddProject}
            disabled={busy}
            title="Añadir un proyecto: elegir una carpeta"
            className="flex items-center gap-1 rounded px-1.5 py-0.5 font-mono text-[10px] tracking-widest text-zinc-500 transition hover:bg-zinc-800 hover:text-amber-400 disabled:cursor-not-allowed disabled:opacity-40"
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
      <div className="mt-3 flex items-center gap-2 px-4 font-mono text-[10px] tracking-widest text-zinc-500">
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
              <div className="mt-1 flex items-center gap-2 font-mono text-[10px] text-zinc-600">
                <span>{timeAgo(s.modified)}</span>
                <span>·</span>
                <span>{s.messageCount} msgs</span>
              </div>
            </button>
          );
        })}
      </div>

      {/* Pie: estado + modelo + thinking */}
      <div className="border-t border-zinc-800 px-4 py-2.5">
        <div className="flex items-center gap-2 font-mono text-[10px]">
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

        <Dropdown
          items={p.models.map((m) => ({
            key: `${m.provider}/${m.id}`,
            label: `${m.provider}/${m.name ?? m.id}`,
            tooltip: <ModelDetails m={m} />,
            hint: m.input?.includes("image") ? (
              <ImageIcon size={12} className="shrink-0 text-amber-500" aria-label="acepta imagen" />
            ) : null,
          }))}
          value={p.modelKey}
          placeholder={p.model ? `model: ${p.model}` : "model: —"}
          title="Cambiar modelo (no disponible mientras el agente trabaja)"
          disabled={busy || p.models.length === 0}
          onChange={p.onModelChange}
        />

        <Dropdown
          items={p.thinkingOptions.map((l) => ({ key: l, label: l }))}
          value={p.thinkingLevel}
          prefix="thinking: "
          placeholder="thinking: —"
          title="Nivel de thinking (no disponible mientras el agente trabaja)"
          disabled={busy || p.thinkingOptions.length <= 1}
          onChange={p.onThinkingChange}
        />

        <div className="mt-1 truncate font-mono text-[10px] text-zinc-600">
          {p.sessionId ? `sesión ${p.sessionId.slice(0, 8)}` : ""}
        </div>
      </div>
    </aside>
  );
}
