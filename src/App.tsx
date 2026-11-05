import { useEffect, useRef, useState } from "react";
import { Send, Square } from "lucide-react";
import Chat from "./components/Chat";
import Sidebar from "./components/Sidebar";
import ToolStatusPanel from "./components/ToolStatus";
import { onPiEvent, pi } from "./lib/pi";
import { READ_COLUMN } from "./utils";
import type {
  BridgeStatus,
  ModelInfo,
  ProjectInfo,
  ReadyPayload,
  SessionInfo,
  ToolState,
  UiMessage,
  UiTextMessage,
} from "./types";

function uid(): string {
  return typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : Math.random().toString(36).slice(2);
}

/**
 * Intervalo mínimo entre actualizaciones de texto en streaming (ms).
 *
 * Cada token dispara un re-render y un re-parse completo del Markdown del mensaje:
 * medido, ~8 ms por render con 3,4 KB y ~18 ms con 8,5 KB. A 60 tokens/s eso es
 * más del 100 % de un core, así que los deltas se acumulan y se vuelcan cada
 * 100 ms (10 render/s). El texto sigue apareciendo en vivo, con formato.
 */
const STREAM_FLUSH_MS = 100;

export default function App() {
  const [workspace, setWorkspace] = useState<string>(
    () => localStorage.getItem("pi.workspace") || "~",
  );
  const [status, setStatus] = useState<BridgeStatus>("starting");
  const [model, setModel] = useState<string | null>(null);
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [sessions, setSessions] = useState<SessionInfo[]>([]);
  const [models, setModels] = useState<ModelInfo[]>([]);
  const [modelKey, setModelKey] = useState<string | null>(null);
  const [thinkingLevel, setThinkingLevel] = useState<string | null>(null);
  const [thinkingOptions, setThinkingOptions] = useState<string[]>([]);
  const [projects, setProjects] = useState<ProjectInfo[]>([]);
  const [home, setHome] = useState<string | null>(null);
  const [activePath, setActivePath] = useState<string | null>(null);
  const [messages, setMessages] = useState<UiMessage[]>([]);
  const [tools, setTools] = useState<ToolState[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [input, setInput] = useState("");
  /** Contador que fuerza al chat a bajar al final (envío propio / cambio de sesión). */
  const [pinRequest, setPinRequest] = useState(0);

  // ---- Amortiguación del streaming (ver STREAM_FLUSH_MS) ----
  // Dos flujos de tokens del mismo mensaje: texto de la respuesta y pensamiento.
  const streamBuf = useRef("");
  const thinkBuf = useRef("");
  const flushTimer = useRef<number | null>(null);
  /** id del mensaje de texto del asistente que se está escribiendo (si lo hay). */
  const streamMsgId = useRef<string | null>(null);

  /** Vuelca ya lo acumulado (texto y pensamiento) y cancela el volcado programado. */
  const flushStream = () => {
    if (flushTimer.current !== null) {
      window.clearTimeout(flushTimer.current);
      flushTimer.current = null;
    }
    const text = streamBuf.current;
    const thinking = thinkBuf.current;
    if (!text && !thinking) return;
    streamBuf.current = "";
    thinkBuf.current = "";
    // Puede haber tarjetas de herramientas detrás del mensaje en curso, así que
    // se localiza por id y no por posición.
    if (!streamMsgId.current) streamMsgId.current = uid();
    const id = streamMsgId.current;
    setMessages((prev) => {
      const idx = prev.findIndex((m) => m.id === id);
      if (idx >= 0) {
        const msg = prev[idx] as UiTextMessage;
        const next = [...prev];
        next[idx] = {
          ...msg,
          text: msg.text + text,
          thinking: (msg.thinking ?? "") + thinking,
        };
        return next;
      }
      return [
        ...prev,
        {
          kind: "text",
          id,
          role: "assistant",
          text,
          thinking: thinking || undefined,
          at: Date.now(),
          streaming: true,
        },
      ];
    });
  };

  /** Encola un trozo de texto o de pensamiento y programa el volcado. */
  const pushDelta = (kind: "text" | "thinking", delta: string) => {
    if (kind === "text") streamBuf.current += delta;
    else thinkBuf.current += delta;
    if (flushTimer.current === null) {
      flushTimer.current = window.setTimeout(() => {
        flushTimer.current = null;
        flushStream();
      }, STREAM_FLUSH_MS);
    }
  };

  /** Aplica el payload `ready` del sidecar al estado de la UI. */
  const applyReady = (r: ReadyPayload) => {
    // Cualquier delta pendiente pertenece a la sesión anterior.
    streamBuf.current = "";
    thinkBuf.current = "";
    streamMsgId.current = null;
    if (flushTimer.current !== null) {
      window.clearTimeout(flushTimer.current);
      flushTimer.current = null;
    }
    setSessionId(String(r.sessionId ?? ""));
    setActivePath(r.sessionFile ?? null);
    setModel(r.model ?? null);
    const transcript = r.transcript ?? [];
    setMessages(
      transcript.map((t): UiMessage =>
        t.kind === "tool"
          ? {
              kind: "tool",
              id: uid(),
              toolId: t.toolId,
              name: t.name,
              args: t.args,
              status: t.isError ? "error" : "done",
              result: t.result,
              resultTruncated: t.resultTruncated,
              at: t.at,
            }
          : {
              kind: "text",
              id: uid(),
              role: t.role as "user" | "assistant",
              text: t.text,
              thinking: t.thinking || undefined,
              at: t.at,
            },
      ),
    );
    setTools([]);
    setBusy(false);
    setStatus("idle");
    setError(null);
    // Sesión nueva/cargada: mostrar el final del transcript.
    setPinRequest((n) => n + 1);
  };

  /** Pide la lista de modelos y el activo (respuesta directa del invoke, sin eventos). */
  const loadModels = () =>
    pi.listModels().then((r) => {
      setModelKey(r.current ? `${r.current.provider}/${r.current.id}` : null);
      setModels(r.models ?? []);
    });

  /** Tras crear/abrir sesión: aplica el ready y recarga los modelos. */
  /** Lee el nivel de thinking activo y los niveles que admite el modelo. */
  const loadThinking = () =>
    pi.getThinking().then((r) => {
      setThinkingLevel(r.level);
      setThinkingOptions(r.available ?? []);
    });

  /** Lista las sesiones del workspace (respuesta directa del invoke, sin eventos). */
  const loadSessions = (ws: string) =>
    pi
      .listSessions(ws)
      .then((r) => setSessions(r.sessions ?? []))
      .catch(() => undefined);

  /** Lista los proyectos con sesiones guardadas (todos los workspaces de Pi). */
  const loadProjects = () =>
    pi.listProjects().then((r) => {
      setProjects(r.projects ?? []);
      setHome(r.home ?? null);
    });

  const readyAndModels = (r: ReadyPayload) => {
    applyReady(r);
    Promise.all([loadModels(), loadThinking()]).catch((err) =>
      setError(`modelos: ${String((err as Error)?.message ?? err)}`),
    );
  };

  // ---- Suscripción a los eventos del bridge (emitidos por Rust) ----
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let disposed = false;
    onPiEvent((e) => {
      if (disposed) return;
      switch (e.type) {
        case "ready":
          applyReady(e as unknown as ReadyPayload);
          break;
        case "status":
          if (e.state === "busy") {
            setBusy(true);
            setStatus("busy");
          } else {
            setBusy(false);
            setStatus("idle");
          }
          break;
        case "text_delta":
          pushDelta("text", String(e.delta ?? ""));
          break;
        case "thinking_delta":
          pushDelta("thinking", String(e.delta ?? ""));
          break;
        case "message_end":
          if (e.role === "assistant") {
            flushStream();
            const id = streamMsgId.current;
            streamMsgId.current = null;
            if (id) {
              setMessages((prev) => {
                const idx = prev.findIndex((m) => m.id === id);
                if (idx < 0) return prev;
                const msg = prev[idx] as UiTextMessage;
                const next = [...prev];
                next[idx] = {
                  ...msg,
                  text: String(e.text ?? "") || msg.text,
                  thinking: String(e.thinking ?? "") || msg.thinking,
                  at: typeof e.at === "number" ? e.at : msg.at,
                  streaming: false,
                };
                return next;
              });
            }
          }
          break;
        case "tool_start": {
          const toolId = String(e.id ?? "");
          setTools((prev) => [
            ...prev,
            {
              id: toolId,
              name: String(e.name ?? ""),
              args: e.args,
              status: "running",
              startedAt: Date.now(),
            },
          ]);
          // Tarjeta en el hilo, en el orden real de ejecución.
          setMessages((prev) => [
            ...prev,
            {
              kind: "tool",
              id: uid(),
              toolId,
              name: String(e.name ?? ""),
              args: e.args,
              status: "running",
              at: Date.now(),
            },
          ]);
          break;
        }
        case "tool_end": {
          const toolId = String(e.id ?? "");
          const isError = Boolean(e.isError);
          const durationMs = (e.durationMs as number | undefined) ?? undefined;
          const result = typeof e.result === "string" ? e.result : undefined;
          const resultTruncated = Boolean(e.resultTruncated);
          setTools((prev) =>
            prev.map((t) =>
              t.id === toolId ? { ...t, status: isError ? "error" : "done", durationMs } : t,
            ),
          );
          setMessages((prev) =>
            prev.map((m) =>
              m.kind === "tool" && m.toolId === toolId
                ? { ...m, status: isError ? "error" : "done", durationMs, result, resultTruncated }
                : m,
            ),
          );
          break;
        }
        case "agent_settled":
          flushStream();
          setBusy(false);
          setStatus("idle");
          void loadSessions(workspace);
          break;
        case "error":
          setError(String(e.message ?? "error desconocido"));
          setBusy(false);
          setStatus("error");
          break;
        case "bridge_exited":
          setStatus("starting");
          setError("El proceso del bridge ha terminado.");
          break;
        default:
          break;
      }
    }).then((fn) => {
      if (disposed) fn();
      else unlisten = fn;
    });
    return () => {
      disposed = true;
      unlisten?.();
      if (flushTimer.current !== null) {
        window.clearTimeout(flushTimer.current);
        flushTimer.current = null;
      }
    };
  }, [workspace]);

  // ---- Inicialización del runtime (sidecar) al montar / cambiar workspace ----
  useEffect(() => {
    let cancelled = false;
    (async () => {
      setStatus("starting");
      try {
        // Bloquea hasta que el sidecar emite `ready` (diseño determinista).
        const ready = await pi.init(workspace);
        if (cancelled) return;
        readyAndModels(ready);
        void loadProjects().catch(() => undefined);
        void loadSessions(workspace);
      } catch (err) {
        if (!cancelled) {
          setError(String((err as Error)?.message ?? err));
          setStatus("error");
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [workspace]);

  const changeWorkspace = (ws: string) => {
    const v = ws.trim() || "~";
    setWorkspace(v);
    localStorage.setItem("pi.workspace", v);
  };

  /** Elige una carpeta con el diálogo nativo y la usa como proyecto. */
  const addProject = () => {
    const start = workspace === "~" ? (home ?? undefined) : workspace;
    pi.pickFolder(start)
      .then((dir) => {
        if (dir) changeWorkspace(dir);
      })
      .catch((err) => setError(String((err as Error)?.message ?? err)));
  };

  const changeModel = (key: string) => {
    const m = models.find((x) => `${x.provider}/${x.id}` === key);
    if (!m) return;
    pi
      .setModel(m.provider, m.id)
      .then((r) => {
        setModelKey(`${r.provider}/${r.id}`);
        setModel(r.id);
        void loadThinking().catch(() => undefined);
      })
      .catch((err) => setError(String((err as Error)?.message ?? err)));
  };

  const changeThinking = (level: string) => {
    pi.setThinking(level)
      .then((r) => {
        setThinkingLevel(r.level);
        setThinkingOptions(r.available ?? []);
      })
      .catch((err) => setError(String((err as Error)?.message ?? err)));
  };

  const send = async (asSteer = false) => {
    const text = input.trim();
    if (!text || status === "starting" || status === "error") return;
    setInput("");
    setMessages((prev) => [
      ...prev,
      { kind: "text", id: uid(), role: "user", text, at: Date.now() },
    ]);
    // El mensaje propio tiene que ser visible aunque el usuario estuviera leyendo arriba.
    setPinRequest((n) => n + 1);
    setError(null);
    try {
      await pi.prompt(text, asSteer || busy ? "steer" : undefined);
    } catch (err) {
      setError(String((err as Error)?.message ?? err));
    }
  };

  const newSession = () => {
    pi.newSession(workspace)
      .then(readyAndModels)
      .catch((err) => setError(String((err as Error)?.message ?? err)));
  };

  const openSession = (s: SessionInfo) => {
    pi.openSession(s.path, s.cwd || workspace)
      .then(readyAndModels)
      .catch((err) => setError(String((err as Error)?.message ?? err)));
  };

  return (
    <div className="flex h-full bg-zinc-950 text-zinc-200">
      <Sidebar
        workspace={workspace}
        onWorkspaceChange={changeWorkspace}
        sessions={sessions}
        activePath={activePath}
        onSelect={openSession}
        onNew={newSession}
        model={model}
        status={status}
        sessionId={sessionId}
        models={models}
        modelKey={modelKey}
        onModelChange={changeModel}
        thinkingLevel={thinkingLevel}
        thinkingOptions={thinkingOptions}
        projects={projects}
        home={home}
        onThinkingChange={changeThinking}
        onAddProject={addProject}
      />

      <div className="flex min-w-0 flex-1 flex-col">
        <Chat messages={messages} busy={busy} status={status} pinRequest={pinRequest} />
        <ToolStatusPanel tools={tools} />

        {/* ---- Entrada de prompts ---- */}
        <div className="border-t border-zinc-800 bg-zinc-950 px-3 py-3">
          <div className={`mx-auto flex w-full items-end gap-2 ${READ_COLUMN}`}>
            <textarea
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  void send();
                }
              }}
              rows={2}
              placeholder={
                busy
                  ? "Escribe para STEER (interrompe la ejecución actual)…"
                  : "Escribe un prompt para Pi…"
              }
              className="max-h-40 min-h-[42px] flex-1 resize-none rounded border border-zinc-800 bg-zinc-900 px-3 py-2 text-sm text-zinc-200 placeholder-zinc-600 outline-none focus:border-amber-600/60"
            />
            <div className="flex flex-col gap-1">
              <button
                onClick={() => void send()}
                disabled={!input.trim() || status === "starting"}
                className="flex items-center gap-2 rounded border border-amber-500/40 bg-amber-500/10 px-4 py-2 font-mono text-sm font-medium tracking-wider text-amber-400 transition hover:bg-amber-500/20 disabled:cursor-not-allowed disabled:opacity-40"
              >
                <Send size={14} />
                {busy ? "STEER" : "ENVIAR"}
              </button>
              {busy && (
                <button
                  onClick={() => void pi.abort().catch(() => undefined)}
                  className="flex items-center gap-1.5 rounded border border-red-500/40 bg-red-500/10 px-4 py-1.5 font-mono text-xs font-medium tracking-wider text-red-400 transition hover:bg-red-500/20"
                >
                  <Square size={12} />
                  ABORTAR
                </button>
              )}
            </div>
          </div>
          <div
            className={`mx-auto mt-1 flex w-full items-center justify-between font-mono text-[10px] text-zinc-600 ${READ_COLUMN}`}
          >
            <span>ENTER enviar · SHIFT+ENTER salto de línea</span>
            {error && <span className="truncate pl-3 text-red-500">ERR: {error}</span>}
          </div>
        </div>
      </div>
    </div>
  );
}
