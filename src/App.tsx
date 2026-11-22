import { useCallback, useEffect, useRef, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { PanelRight, Paperclip, Square } from "lucide-react";
import AttachmentTray from "./components/AttachmentTray";
import Chat from "./components/Chat";
import ConfirmDialog from "./components/ConfirmDialog";
import DragDropOverlay from "./components/DragDropOverlay";
import ChangesPanel from "./components/ChangesPanel";
import FilesPanel, { type FilesHandle } from "./components/FilesPanel";
import OptionsMenu from "./components/OptionsMenu";
import SessionHeader from "./components/SessionHeader";
import SessionInfoPanel from "./components/SessionInfoPanel";
import SessionStats from "./components/SessionStats";
import TerminalPanel from "./components/TerminalPanel";
import SettingsDialog from "./components/SettingsDialog";
import { useAuthFlow } from "./hooks/useAuthFlow";
import { useDragDropAttachments } from "./hooks/useDragDropAttachments";
import { attachmentRefLine, attachmentsFromPaths, base64Of, nameFromPath } from "./lib/attachments";
import { pickFiles } from "./lib/platform";
import Sidebar from "./components/Sidebar";
import ToolStatusPanel from "./components/ToolStatus";
import { exportJson, exportMarkdown, suggestedFileName } from "./lib/export";
import { onPiEvent, pi } from "./lib/pi";
import { connectPiTerminal } from "./lib/terminalTransport";
import { saveEngine, type Engine } from "./lib/engine";
import {
  applyFont,
  loadFont,
  loadInfoWidth,
  loadSidebarWidth,
  saveInfoWidth,
  saveSidebarWidth,
} from "./lib/prefs";
import { copyToClipboard, READ_COLUMN } from "./utils";
import type {
  BridgeStatus,
  CommandDonePayload,
  CommandUpdatePayload,
  ModelInfo,
  ModelsPayload,
  ProjectInfo,
  ReadyPayload,
  SessionInfo,
  SessionResources,
  SessionStatsPayload,
  ToolState,
  TranscriptEntry,
  UiAttachment,
  UiMessage,
  UiTextMessage,
} from "./types";

function uid(): string {
  return typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : Math.random().toString(36).slice(2);
}

/**
 * Adjuntos de una entrada del transcript (D-A6): los bloques `image` y las rutas de
 * referencia. El nombre del fichero no está en el bloque `image` del SDK, así que se
 * reconstruye de la ruta cuando la hay.
 */
function transcriptAttachments(t: TranscriptEntry): UiAttachment[] {
  const out: UiAttachment[] = [];
  if (!("text" in t)) return out;
  for (const image of t.images ?? []) {
    out.push({
      kind: "image",
      name: image.name ?? "imagen",
      mime: image.mimeType,
      dataUrl: image.data ? `data:${image.mimeType};base64,${image.data}` : "",
      size: image.data ? Math.round((image.data.length * 3) / 4) : 0,
      skipped: image.skipped,
    });
  }
  for (const path of t.files ?? []) {
    out.push({ kind: "file", name: nameFromPath(path), path, size: 0 });
  }
  return out;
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
  /** Refresco del catálogo en curso (D-R1) y hora del último refresco (D-R13). */
  const [refreshingModels, setRefreshingModels] = useState(false);
  const [lastModelsAt, setLastModelsAt] = useState<number | null>(null);
  const [projects, setProjects] = useState<ProjectInfo[]>([]);
  const [home, setHome] = useState<string | null>(null);
  const [activePath, setActivePath] = useState<string | null>(null);
  const [messages, setMessages] = useState<UiMessage[]>([]);
  const [tools, setTools] = useState<ToolState[]>([]);
  const [busy, setBusy] = useState(false);
  /** Contexto usado, tokens y gasto de la sesión (evento `stats` del sidecar). */
  const [stats, setStats] = useState<SessionStatsPayload | null>(null);
  /** Skills cargadas al abrir la sesión + avisos del cargador (`ready`); `null` = aún sin sesión. */
  const [resources, setResources] = useState<SessionResources | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** Aviso breve de la barra inferior (copiado, fichero guardado…). */
  const [notice, setNotice] = useState<string | null>(null);
  const noticeTimer = useRef<number | null>(null);
  const [input, setInput] = useState("");
  /** Adjuntos del compositor: imágenes inline y ficheros por referencia (D-A1). */
  const [attachments, setAttachments] = useState<UiAttachment[]>([]);
  /** Contador que fuerza al chat a bajar al final (envío propio / cambio de sesión). */
  const [pinRequest, setPinRequest] = useState(0);
  /** Contador que pide al chat abrir la barra de búsqueda (menú de opciones). */
  const [searchRequest, setSearchRequest] = useState(0);
  /** Tamaño de fuente global (%) y visibilidad del diálogo de ajustes. */
  const [font, setFont] = useState<number>(loadFont);
  const [settingsOpen, setSettingsOpen] = useState(false);
  /** Ficha de la sesión desplegada bajo el chat (botón del cuadro de prompt). */
  const [sessionInfoOpen, setSessionInfoOpen] = useState(false);
  /** Panel de archivos del proyecto (F1 del plan de archivos). */
  const [filesOpen, setFilesOpen] = useState(false);
  const filesRef = useRef<FilesHandle | null>(null);
  /** Acción pendiente que espera a que se resuelvan los cambios sin guardar. */
  const [pendingGuard, setPendingGuard] = useState<
    { run: () => void; label: string; count: number } | null
  >(null);
  const [pendingClose, setPendingClose] = useState<number | null>(null);
  const forceCloseRef = useRef(false);
  const [terminalOpen, setTerminalOpen] = useState(false);
  const [diffOpen, setDiffOpen] = useState(false);
  /** Cambia al terminar un turno para que el panel abierto se recargue. */
  const [diffRefresh, setDiffRefresh] = useState(0);
  const diffOpenRef = useRef(false);
  /** Ancho de la ficha (px), ajustable arrastrando su borde izquierdo. */
  const [infoWidth, setInfoWidth] = useState<number>(loadInfoWidth);
  /** Ancho del sidebar (px), ajustable arrastrando su borde derecho. */
  const [sidebarWidth, setSidebarWidth] = useState<number>(loadSidebarWidth);

  // ---- Amortiguación del streaming (ver STREAM_FLUSH_MS) ----
  // Dos flujos de tokens del mismo mensaje: texto de la respuesta y pensamiento.
  const streamBuf = useRef("");
  const thinkBuf = useRef("");
  const flushTimer = useRef<number | null>(null);
  /** id del mensaje de texto del asistente que se está escribiendo (si lo hay). */
  const streamMsgId = useRef<string | null>(null);
  /** Comando de shell en curso (`! comando`): su id en el hilo y su texto. */
  const currentCommand = useRef<{ id: string; command: string } | null>(null);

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
    setStats(r.stats ?? null);
    setResources({ skills: r.skills ?? [], diagnostics: r.skillDiagnostics ?? [] });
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
          : "command" in t
            ? {
                kind: "command",
                id: uid(),
                command: t.command,
                status: t.exitCode === 0 ? "done" : "error",
                output: t.output,
                exitCode: t.exitCode,
                cancelled: t.cancelled,
                truncated: t.truncated,
                at: t.timestamp,
              }
            : {
                kind: "text",
                id: uid(),
                role: t.role as "user" | "assistant",
                text: t.text,
                thinking: t.thinking || undefined,
                at: t.at,
                ...(t.role === "user" ? { attachments: transcriptAttachments(t) } : {}),
              },
      ),
    );
    setTools([]);
    // La bandeja es de la sesión actual: al cambiar se vacía (plan §5).
    setAttachments([]);
    setBusy(false);
    setStatus("idle");
    setError(null);
    // Sesión nueva/cargada: mostrar el final del transcript.
    setPinRequest((n) => n + 1);
  };

  /** Aplica una respuesta `models`. La comparten `loadModels()` y `refreshModels()` (D-R2). */
  const applyModels = (r: ModelsPayload) => {
    setModelKey(r.current ? `${r.current.provider}/${r.current.id}` : null);
    // También el id suelto: tras un login el sidecar puede cambiar de modelo.
    if (r.current) setModel(r.current.id);
    setModels(r.models ?? []);
  };

  /** Pide la lista de modelos y el activo (respuesta directa del invoke, sin eventos). */
  const loadModels = () => pi.listModels().then(applyModels);

  /** Tras crear/abrir sesión: aplica el ready y recarga los modelos. */
  /** Lee el nivel de thinking activo y los niveles que admite el modelo. */
  const loadThinking = () =>
    pi.getThinking().then((r) => {
      setThinkingLevel(r.level);
      setThinkingOptions(r.available ?? []);
    });

  /**
   * Credenciales de proveedores (`/login`). El estado del flujo vive en el hook
   * (D-L16 b); aquí solo se recargan modelos y thinking cuando cambian.
   */
  const auth = useAuthFlow(() => {
    void loadModels().catch(() => undefined);
    void loadThinking().catch(() => undefined);
  });

  /**
   * Refresco explícito del catálogo dinámico (D-R1). La lectura barata sigue siendo
   * `loadModels()`: aquí el sidecar vuelve a consultar los proveedores configurados
   * (D-R6), con tope de 15 s (D-R4).
   */
  const refreshModels = async (providers?: string[]) => {
    if (busy) {
      setError("No se puede refrescar el catálogo mientras el agente trabaja.");
      return;
    }
    // D-R5: el login en curso ya ocupa la cola de credenciales del proveedor.
    if (auth.activeLogin) {
      setError("No se puede refrescar el catálogo mientras hay un login en curso.");
      return;
    }
    setRefreshingModels(true);
    setError(null);
    try {
      const r = await pi.refreshModels(providers);
      applyModels(r);
      setLastModelsAt(Date.now());
      // D-R8: los niveles admitidos dependen del modelo, así que se recalcan.
      void loadThinking().catch(() => undefined);
      const info = r.refresh;
      const current = r.current;
      // D-R7: el refresco no cambia el modelo activo; solo avisa si ya no está.
      if (current && !(r.models ?? []).some((m) => m.provider === current.provider && m.id === current.id)) {
        setError(`El modelo activo ya no está en el catálogo: ${current.provider}/${current.id}`);
      } else if (info && info.aborted) {
        setError(`Refresco cancelado tras ${info.elapsedMs} ms: se usa la última lista conocida.`);
      } else if (info && info.errors.length) {
        setError(`Refresco parcial: ${info.errors.length} proveedor(es) sin catálogo (${info.errors[0].message}).`);
      }
    } catch (err) {
      setError(String((err as Error)?.message ?? err));
    } finally {
      setRefreshingModels(false);
    }
  };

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
    // Proveedores en segundo plano: al abrir Ajustes la lista ya está lista.
    auth.refresh();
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
        case "stats":
          setStats(e as unknown as SessionStatsPayload);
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
        case "command_update": {
          const evt = e as unknown as CommandUpdatePayload;
          const cur = currentCommand.current;
          if (!cur) return;
          setMessages((prev) =>
            prev.map((m) =>
              m.kind === "command" && m.id === cur.id
                ? { ...m, output: (m.output ?? "") + evt.output }
                : m,
            ),
          );
          break;
        }
        case "command_done": {
          const evt = e as unknown as CommandDonePayload;
          const cur = currentCommand.current;
          currentCommand.current = null;
          if (!cur) return;
          setMessages((prev) =>
            prev.map((m) =>
              m.kind === "command" && m.id === cur.id
                ? {
                    ...m,
                    status:
                      evt.cancelled || evt.exitCode === undefined
                        ? "error"
                        : evt.exitCode === 0
                          ? "done"
                          : "error",
                    output: evt.output ?? m.output,
                    exitCode: evt.exitCode,
                    cancelled: evt.cancelled,
                    truncated: evt.truncated,
                  }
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
          // El panel de cambios se refresca al cerrar el turno (working tree e historial).
          if (diffOpenRef.current) setDiffRefresh((value) => value + 1);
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

  const applyWorkspace = (ws: string) => {
    const v = ws.trim() || "~";
    setWorkspace(v);
    localStorage.setItem("pi.workspace", v);
    // El panel de cambios y la terminal son del proyecto: al cambiar de workspace se
    // cierran y se olvida lo cargado (si no, se verían los cambios del anterior).
    setDiffOpen(false);
    setTerminalOpen(false);
    // Los adjuntos también son del proyecto: si no, quedarían del anterior.
    setAttachments([]);
  };

  const changeWorkspace = (ws: string) => {
    guardEditor(() => applyWorkspace(ws), "proyecto");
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

  // ---- Exportar la conversación (N1) ----

  // Tamaño de fuente global: todo el layout usa rem, así que basta con tocar el
  // `font-size` de <html>. Se persiste en `localStorage` (lib/prefs.ts).
  useEffect(() => {
    applyFont(font);
  }, [font]);

  /** El ancho de la ficha se recuerda entre arranques. */
  useEffect(() => {
    saveInfoWidth(infoWidth);
  }, [infoWidth]);

  /** El ancho del sidebar también. */
  useEffect(() => {
    saveSidebarWidth(sidebarWidth);
  }, [sidebarWidth]);

  /** Aviso breve en la barra inferior (se borra solo). */
  const showNotice = (text: string) => {
    setNotice(text);
    if (noticeTimer.current !== null) window.clearTimeout(noticeTimer.current);
    noticeTimer.current = window.setTimeout(() => {
      noticeTimer.current = null;
      setNotice(null);
    }, 2500);
  };

  useEffect(
    () => () => {
      if (noticeTimer.current !== null) window.clearTimeout(noticeTimer.current);
    },
    [],
  );

  const exportMeta = () => ({ model, sessionId, cwd: workspace, exportedAt: Date.now() });

  const copyMarkdown = () => {
    if (messages.length === 0) return;
    const md = exportMarkdown(messages, exportMeta());
    void copyToClipboard(md).then((ok) =>
      showNotice(ok ? "CONVERSACIÓN COPIADA EN MARKDOWN" : "NO SE PUDO COPIAR AL PORTAPAPELES"),
    );
  };

  /**
   * Cambia al motor opencode sin reiniciar la app (rama `opencode`).
   *
   * Para el sidecar de Pi antes de recargar: el shell de opencode no lo conoce y,
   * si no, los dos motores convivirían. La recarga de la webview es instantánea;
   * la elección vive en `sessionStorage` (ver `lib/engine.ts`).
   */
  const [switchingEngine, setSwitchingEngine] = useState(false);
  const doSwitchEngine = (next: Engine) => {
    setSwitchingEngine(true);
    setTerminalOpen(false);
    pi.shutdown()
      .catch(() => {
        // Si el sidecar ya no está, da igual: lo importante es no dejarlo vivo.
      })
      .then(() => {
        saveEngine(next);
        window.location.reload();
      });
  };

  const switchEngine = (next: Engine) => {
    guardEditor(() => doSwitchEngine(next), "motor");
  };

  const saveExport = (kind: "md" | "json") => {
    if (messages.length === 0) return;
    const meta = exportMeta();
    const contents = kind === "md" ? exportMarkdown(messages, meta) : exportJson(messages, meta);
    pi.saveText(suggestedFileName(kind, meta.exportedAt), contents)
      .then((path) => {
        if (path) showNotice(`GUARDADO: ${path}`);
      })
      .catch((err) => setError(String((err as Error)?.message ?? err)));
  };

  /** Abre una ruta en el panel de archivos (tarjetas de herramienta, árbol, diffs). */
  const openInFiles = (path: string) => {
    setFilesOpen(true);
    setSessionInfoOpen(false);
    filesRef.current?.openFile(path);
  };

  /** Ejecuta una acción salvo que haya archivos sin guardar; entonces pide confirmación. */
  const guardEditor = (run: () => void, label: string) => {
    const count = filesRef.current?.dirtyCount() ?? 0;
    if (count === 0) {
      run();
      return;
    }
    setPendingGuard({ run, label, count });
  };

  /** Cierra la ventana saltándose la guarda (ya se confirmó). */
  const closeWindow = async () => {
    forceCloseRef.current = true;
    try {
      await getCurrentWindow().close();
    } catch (cause) {
      forceCloseRef.current = false;
      setError(String((cause as Error)?.message ?? cause));
    }
  };

  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void getCurrentWindow()
      .onCloseRequested((event) => {
        if (forceCloseRef.current) return;
        const count = filesRef.current?.dirtyCount() ?? 0;
        if (count === 0) return;
        event.preventDefault();
        setPendingClose(count);
      })
      .then((fn) => {
        if (disposed) fn();
        else unlisten = fn;
      })
      .catch(() => undefined);
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  /**
   * Transporte del terminal de Pi: el PTY vive en Rust y se abre en el workspace.
   * Se memoiza para que el panel compartido no se recree en cada render.
   */
  const connectTerminal = useCallback(
    (handlers: Parameters<typeof connectPiTerminal>[1], size: Parameters<typeof connectPiTerminal>[2]) =>
      connectPiTerminal(workspace, handlers, size),
    [workspace],
  );

  // Mantiene la ref al día para que la suscripción del sidecar (montada una vez) la use.
  useEffect(() => {
    diffOpenRef.current = diffOpen;
  }, [diffOpen]);

  /** D-A3: el modelo activo admite la modalidad `image`; los ficheros por referencia siempre. */
  const activeModelInfo = models.find((m) => `${m.provider}/${m.id}` === modelKey) ?? null;
  const acceptsImages = Boolean(activeModelInfo?.input?.includes("image"));
  const acceptsImagesRef = useRef(acceptsImages);
  acceptsImagesRef.current = acceptsImages;

  /** Pipeline común del botón ✛ y del drag & drop (D-A9): rutas → descriptor en Rust → chips. */
  const addPaths = useCallback(async (paths: string[]) => {
    if (!paths.length) return;
    try {
      const added = await attachmentsFromPaths(paths);
      const images = added.filter((a) => a.kind === "image");
      if (images.length && !acceptsImagesRef.current) {
        setError("El modelo actual no admite imágenes (modalidad image)");
        return;
      }
      setAttachments((prev) => [...prev, ...added]);
      setError(null);
    } catch (err) {
      setError(String((err as Error)?.message ?? err));
    }
  }, []);

  /** Selector nativo multi-fichero (el mismo que usa `pi_pick_folder`). */
  const pickAttachments = useCallback(async () => {
    try {
      const paths = await pickFiles(workspace);
      await addPaths(paths);
    } catch (err) {
      setError(String((err as Error)?.message ?? err));
    }
  }, [addPaths, workspace]);

  /** Arrastre nativo de Tauri; sin overlay cuando hay un modal abierto. */
  const dragging = useDragDropAttachments(addPaths, auth.flow !== null || settingsOpen);

  const send = async (asSteer = false) => {
    const text = input.trim();
    // El filtro con predicado conserva el narrowing de la unión (TS no lo deduce del `kind`).
    const images = attachments.filter(
      (a): a is Extract<UiAttachment, { kind: "image" }> => a.kind === "image" && !a.skipped,
    );
    const files = attachments.filter((a): a is Extract<UiAttachment, { kind: "file" }> => a.kind === "file");
    // D-A8: se permite enviar solo adjunto (con texto vacío), pero no nada.
    if ((!text && !attachments.length) || status === "starting" || status === "error" || auth.flow) return;
    setInput("");
    // Un comando directo (`! comando`), como en el CLI de Pi: no pasa por el
    // modelo, se ejecuta y se muestra en su propio bloque del hilo. Los adjuntos
    // no aplican (D-A7): se ignoran y se avisa.
    if (text.startsWith("!")) {
      const command = text.slice(1).trim();
      if (!command) return;
      if (attachments.length) setNotice("El comando directo no admite adjuntos: se han ignorado");
      setError(null);
      const id = uid();
      currentCommand.current = { id, command };
      setMessages((prev) => [
        ...prev,
        {
          kind: "command",
          id,
          command,
          status: "running" as const,
          output: "",
          at: Date.now(),
        },
      ]);
      setPinRequest((n) => n + 1);
      try {
        await pi.runCommand(command);
      } catch (err) {
        setMessages((prev) =>
          prev.map((m) =>
            m.kind === "command" && m.id === id
              ? { ...m, status: "error", output: String((err as Error)?.message ?? err) }
              : m,
          ),
        );
        currentCommand.current = null;
        setError(String((err as Error)?.message ?? err));
      }
      return;
    }
    const imagePayloads = images.map((a) => ({ data: base64Of(a.dataUrl), mimeType: a.mime }));
    const filePaths = files.map((a) => a.path);
    // La referencia va en el texto del prompt (el modelo la lee con `read`, D-A1);
    // el hilo pinta los chips y omite esas líneas.
    const body = text + attachmentRefLine(filePaths);
    const ownAttachments = attachments.length ? [...attachments] : undefined;
    setAttachments([]);
    setMessages((prev) => [
      ...prev,
      { kind: "text", id: uid(), role: "user", text: body, at: Date.now(), attachments: ownAttachments },
    ]);
    // El mensaje propio tiene que ser visible aunque el usuario estuviera leyendo arriba.
    setPinRequest((n) => n + 1);
    setError(null);
    try {
      await pi.prompt(body, asSteer || busy ? "steer" : undefined, imagePayloads, filePaths);
    } catch (err) {
      setError(String((err as Error)?.message ?? err));
    }
  };

  const newSession = () => {
    pi.newSession(workspace)
      .then(readyAndModels)
      .catch((err) => setError(String((err as Error)?.message ?? err)));
  };

  const doOpenSession = (s: SessionInfo) => {
    pi.openSession(s.path, s.cwd || workspace)
      .then(readyAndModels)
      .catch((err) => setError(String((err as Error)?.message ?? err)));
  };

  const openSession = (s: SessionInfo) => {
    const cwd = s.cwd || workspace;
    if (cwd !== workspace) {
      guardEditor(() => doOpenSession(s), "sesión");
      return;
    }
    doOpenSession(s);
  };

  // Datos de la cabecera compartida: la sesión abierta (si la hay) manda sobre
  // el workspace activo, porque al abrir una sesión de otro proyecto el cwd de
  // la sesión es el real.
  const headerSession = sessions.find((s) => s.path === activePath) ?? null;

  return (
    <div className="relative flex h-full bg-zinc-950 text-zinc-200">
      <DragDropOverlay visible={dragging} />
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
        onRefreshModels={() => void refreshModels()}
        refreshingModels={refreshingModels}
        lastModelsAt={lastModelsAt}
        activeLogin={auth.activeLogin}
        thinkingLevel={thinkingLevel}
        thinkingOptions={thinkingOptions}
        projects={projects}
        home={home}
        onThinkingChange={changeThinking}
        onAddProject={addProject}
        width={sidebarWidth}
        onWidthChange={setSidebarWidth}
        headerAction={
          <OptionsMenu
            hasMessages={messages.length > 0}
            onSearch={() => setSearchRequest((n) => n + 1)}
            onCopyMarkdown={copyMarkdown}
            onSettings={() => setSettingsOpen(true)}
            onSaveMarkdown={() => saveExport("md")}
            onSaveJson={() => saveExport("json")}
          />
        }
        engine="pi"
        onSwitchEngine={switchEngine}
        switchingEngine={switchingEngine}
      />

      {/* Columna del chat. El sidebar sigue superpuesto (`absolute`), pero aquí se
          reserva su ancho a la izquierda para que la columna de lectura y el
          cuadro del prompt se centren en el hueco libre y no se metan debajo de
          él: así se aprovecha el espacio derecho y la barra no se mueve. La ficha
          de sesión sigue sin reservar espacio (va pegada al borde derecho). */}
      <div
        className="relative flex min-w-0 flex-1 flex-col"
        style={{ paddingLeft: `min(${sidebarWidth}px, 40vw)` }}
      >
        {/* Cabecera compartida con opencode: nombre de sesión, modelo y los tres
            paneles de trabajo (archivos, cambios, terminal). La ficha sigue en
            el compositor, igual que en el otro motor. */}
        {activePath && (
          <SessionHeader
            sessionName={headerSession?.name || headerSession?.firstMessage || "(sin mensajes)"}
            modelKey={modelKey}
            projectPath={headerSession?.cwd || workspace}
            home={home}
            filesOpen={filesOpen}
            onToggleFiles={() =>
              setFilesOpen((value) => {
                const next = !value;
                if (next) setSessionInfoOpen(false);
                return next;
              })
            }
            onShowDiff={() => setDiffOpen(true)}
            terminalOpen={terminalOpen}
            onToggleTerminal={() => setTerminalOpen((value) => !value)}
          />
        )}
        <div className="relative flex min-h-0 flex-1">
          <div className="flex min-h-0 min-w-0 flex-1 flex-col">
            <Chat
              messages={messages}
              busy={busy}
              status={status}
              pinRequest={pinRequest}
              searchRequest={searchRequest}
              error={error}
              onOpenFile={openInFiles}
            />
            <TerminalPanel
              open={terminalOpen}
              onClose={() => setTerminalOpen(false)}
              subtitle={workspace}
              connect={connectTerminal}
            />
          </div>
          <FilesPanel
            ref={filesRef}
            open={filesOpen}
            onClose={() => setFilesOpen(false)}
            root={workspace}
          />
        </div>
        <ToolStatusPanel tools={tools} />
        {/* ---- Entrada de prompts (se envía con ENTER; sin botón) ---- */}
        <div className="bg-zinc-950 px-3 py-3">
          <div className={`mx-auto w-full ${READ_COLUMN}`}>
            <div className="relative rounded border border-zinc-800 bg-zinc-900 px-3 py-2.5 focus-within:border-amber-600/60">
              {/* Bandeja de adjuntos (D-A1): dentro del mismo recuadro, encima del textarea. */}
              <AttachmentTray
                items={attachments}
                onRemove={(index) => setAttachments((prev) => prev.filter((_, i) => i !== index))}
                onClear={() => setAttachments([])}
                onOpenFile={openInFiles}
              />
              <textarea
                value={input}
                onChange={(e) => setInput(e.target.value)}
                disabled={auth.flow !== null}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    void send();
                  }
                }}
                rows={3}
                placeholder={
                  auth.flow
                    ? "Inicio de sesión en curso: termínalo o cancélalo en Ajustes → Proveedores…"
                    : busy
                      ? "Escribe para STEER (interrompe la ejecución actual)…"
                      : "Escribe un prompt para Pi…"
                }
                className="max-h-60 min-h-[48px] w-full resize-none bg-transparent text-sm leading-relaxed text-zinc-200 placeholder-zinc-600 outline-none disabled:cursor-not-allowed disabled:opacity-60"
              />
              <div className="absolute right-2 top-2 flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => void pickAttachments()}
                  disabled={auth.flow !== null}
                  title={
                    acceptsImages
                      ? "Adjuntar archivos o imágenes (también puedes arrastrarlos a la ventana)"
                      : "El modelo actual no admite imágenes; solo se adjuntan ficheros como referencia"
                  }
                  className="rounded p-1 text-zinc-500 transition hover:bg-zinc-800 hover:text-amber-400 disabled:cursor-not-allowed disabled:opacity-60"
                >
                  <Paperclip size={13} />
                </button>
                <button
                  type="button"
                  onClick={() =>
                    setSessionInfoOpen((value) => {
                      const next = !value;
                      if (next) setFilesOpen(false);
                      return next;
                    })
                  }
                  title={
                    sessionInfoOpen
                      ? "Ocultar la información de la sesión"
                      : "Ver la información de la sesión"
                  }
                  aria-expanded={sessionInfoOpen}
                  className={`rounded p-1 transition hover:bg-zinc-800 hover:text-amber-400 ${
                    sessionInfoOpen ? "text-amber-400" : "text-zinc-500"
                  }`}
                >
                  <PanelRight size={13} />
                </button>
              </div>
            </div>
          </div>
          {(busy || notice || error || auth.flow || !acceptsImages) && (
            <div
              className={`mx-auto mt-1 flex w-full items-center justify-between gap-3 font-mono text-[0.6875rem] text-zinc-600 ${READ_COLUMN}`}
            >
              <span className={`shrink-0 ${auth.flow ? "text-amber-400" : ""}`}>
                {auth.flow ? "LOGIN EN CURSO" : notice}
                {!acceptsImages && (
                  <span className="ml-2 text-zinc-500">
                    el modelo actual no admite imágenes (solo referencia)
                  </span>
                )}
              </span>
              <div className="flex min-w-0 items-center justify-end gap-3">
                {busy && (
                  <button
                    onClick={() => void pi.abort().catch(() => undefined)}
                    className="flex shrink-0 items-center gap-1.5 rounded border border-red-500/40 bg-red-500/10 px-2.5 py-1 font-mono text-[0.6875rem] font-medium tracking-wider text-red-400 transition hover:bg-red-500/20"
                  >
                    <Square size={10} />
                    ABORTAR
                  </button>
                )}
                {error && <span className="truncate text-red-500">ERR: {error}</span>}
              </div>
            </div>
          )}
          <div className={`mx-auto w-full ${READ_COLUMN}`}>
            <SessionStats stats={stats} busy={busy} />
          </div>
        </div>

        <ChangesPanel
          open={diffOpen}
          onClose={() => setDiffOpen(false)}
          workspace={workspace}
          refreshToken={diffRefresh}
          onOpenFile={openInFiles}
        />

        <SessionInfoPanel
          open={sessionInfoOpen}
          onClose={() => setSessionInfoOpen(false)}
          session={sessions.find((s) => s.path === activePath) ?? null}
          sessionId={sessionId}
          sessionFile={activePath}
          workspace={workspace}
          model={model}
          modelKey={modelKey}
          thinkingLevel={thinkingLevel}
          stats={stats}
          status={status}
          width={infoWidth}
          onWidthChange={setInfoWidth}
        />
      </div>

      <SettingsDialog
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        font={font}
        onFont={setFont}
        auth={auth}
        resources={resources}
        workspace={workspace}
        authBlockReason={
          busy
            ? "No se puede iniciar sesión mientras el agente está ocupado."
            : status === "starting"
              ? "Esperando al motor…"
              : status === "error"
                ? "El motor no está disponible; reinicia la app."
                : null
        }
      />

      <ConfirmDialog
        open={pendingGuard !== null}
        title="Cambios sin guardar"
        message={
          pendingGuard
            ? `Hay ${pendingGuard.count} archivo(s) sin guardar en el panel de archivos. ¿Qué hago antes de cambiar de ${pendingGuard.label}?`
            : undefined
        }
        actions={
          pendingGuard
            ? [
                {
                  label: "Guardar y continuar",
                  tone: "primary",
                  onClick: async () => {
                    const action = pendingGuard;
                    const ok = await filesRef.current?.saveAll();
                    if (!ok) {
                      setPendingGuard(null);
                      setFilesOpen(true);
                      setSessionInfoOpen(false);
                      return;
                    }
                    setPendingGuard(null);
                    action.run();
                  },
                },
                {
                  label: "Descartar y continuar",
                  tone: "danger",
                  onClick: () => {
                    const action = pendingGuard;
                    filesRef.current?.discardAll();
                    setPendingGuard(null);
                    action.run();
                  },
                },
              ]
            : []
        }
        onCancel={() => setPendingGuard(null)}
      />

      <ConfirmDialog
        open={pendingClose !== null}
        title="Cerrar con cambios sin guardar"
        message={
          pendingClose !== null
            ? `Hay ${pendingClose} archivo(s) sin guardar. Si cierras la app, se perderán.`
            : undefined
        }
        actions={
          pendingClose !== null
            ? [
                {
                  label: "Guardar y cerrar",
                  tone: "primary",
                  onClick: async () => {
                    const ok = await filesRef.current?.saveAll();
                    if (!ok) {
                      setPendingClose(null);
                      setFilesOpen(true);
                      setSessionInfoOpen(false);
                      return;
                    }
                    setPendingClose(null);
                    await closeWindow();
                  },
                },
                {
                  label: "Descartar y cerrar",
                  tone: "danger",
                  onClick: async () => {
                    filesRef.current?.discardAll();
                    setPendingClose(null);
                    await closeWindow();
                  },
                },
              ]
            : []
        }
        onCancel={() => setPendingClose(null)}
      />
    </div>
  );
}
