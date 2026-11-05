import { MessagesSquare, Plus } from "lucide-react";
import type { BridgeStatus, SessionInfo } from "../types";
import { timeAgo } from "../utils";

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

export default function Sidebar(p: Props) {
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

      {/* Workspace */}
      <div className="border-b border-zinc-800 px-4 py-3">
        <label className="font-mono text-[10px] tracking-widest text-zinc-500">WORKSPACE</label>
        <input
          value={p.workspace}
          onChange={(e) => p.onWorkspaceChange(e.target.value)}
          spellCheck={false}
          className="mt-1 w-full rounded border border-zinc-800 bg-zinc-900 px-2 py-1 font-mono text-xs text-zinc-300 outline-none focus:border-amber-600/60"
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

      <div className="mt-1 flex-1 overflow-y-auto pb-2">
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

      {/* Pie: estado + modelo */}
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
        <div className="mt-1 truncate font-mono text-[10px] text-zinc-600">
          {p.model ? `model: ${p.model}` : "model: —"}
          {p.sessionId ? ` · ${p.sessionId.slice(0, 8)}` : ""}
        </div>
      </div>
    </aside>
  );
}
