/**
 * Shell del cuarto motor: **MLX** (`mlx_lm.server`, Apple Silicon).
 *
 * Rust gestiona el runtime (uv + venv + mlx-lm), la caché de Hugging Face y el proceso
 * del server; React habla con su API OpenAI por HTTP/SSE. Aquí vive el chat en vivo:
 * - catálogo de modelos con estado por entrada (plan §4.2);
 * - arranque, cambio y parada del server (`mlx_start` / `mlx_stop`);
 * - chat SSE con `delta.content` y `delta.reasoning`, acumulado cada 100 ms;
 * - tok/s medido en cliente (el server no da `timings`);
 * - sesiones JSONL en la raíz propia de MLX.
 *
 * Reglas de esta carpeta:
 *   - **No importar** `src/App.tsx`, `src/lib/pi.ts`, `src/types/pi.ts` ni `src/llama/`.
 *   - Lo que necesite del sistema, por `src/lib/platform.ts`.
 *   - Sin herramientas en v1 (D5 del plan): el turno es texto y razonamiento.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Gauge, Square } from "lucide-react";
import Chat from "../components/Chat";
import ConfirmDialog from "../components/ConfirmDialog";
import Dropdown from "../components/Dropdown";
import SessionHeader from "../components/SessionHeader";
import SessionStats from "../components/SessionStats";
import { inTauri, pickFolder, saveText } from "../lib/platform";
import { applyFont, loadFont, loadSidebarWidth, saveSidebarWidth } from "../lib/prefs";
import { readEngine, saveEngine, type Engine } from "../lib/engine";
import { exportJson, exportMarkdown, suggestedFileName } from "../lib/export";
import { READ_COLUMN } from "../utils";
import type { EngineStatus, SessionStatsPayload, UiMessage } from "../types/ui";
import Sidebar from "./Sidebar";
import EnginePanel from "./EnginePanel";
import {
  listModels,
  streamChat,
  type ChatMessage,
  type MlxServerHandle,
  type MlxUsage,
} from "./lib/api";
import {
  catalogList,
  downloadModel,
  installRuntime,
  listenMlx,
  mlxStatus,
  removeRuntime,
  startServer,
  stopServer,
  type MlxCatalog,
  type MlxEntryView,
  type MlxProgressPayload,
} from "./lib/engine";
import { STREAM_FLUSH_MS } from "../lib/stream";
import {
  deltasFromChunk,
  errorUiMessage,
  finishReasonFromChunk,
  modelUsable,
  newId,
  stateLabel,
  statsFromTurn,
  tokensPerSecond,
} from "./lib/adapters";
import {
  appendMessages,
  compactSession,
  createSession,
  listSessions,
  mlxHome,
  openSession,
  sessionTitle,
  uiMessagesFromSession,
  type MlxSessionEntryInput,
  type MlxSessionInfo,
} from "./lib/sessions";
import {
  budgetLabel,
  compactionRequest,
  fitToBudget,
  loadContextBudget,
  modelHistory,
  saveContextBudget,
  threadTurns,
  uncoveredTurns,
  type MlxCompaction,
} from "./lib/context";
import {
  EMPTY_SAMPLING,
  loadSampling,
  samplingActive,
  samplingRequest,
  saveSampling,
  type MlxSampling,
} from "./lib/sampling";

const SYSTEM_PROMPT =
  "Motor MLX dentro de Pi // HARNESS. Responde en español cuando el usuario escribe en español.";

/**
 * Tope explícito de tokens de salida. Sin él, `mlx_lm.server` aplica su `--max-tokens` por
 * defecto (512), y con el razonamiento activo ese tope se consume pensando (medido en M6:
 * turno cortado con 1.948 caracteres de razonamiento y ninguna respuesta).
 */
const MAX_TOKENS = 4096;

type OpKind = "install" | "remove" | "download" | "compact";

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export default function MlxApp() {
  const engine = readEngine();

  const [switching, setSwitching] = useState(false);
  const [catalog, setCatalog] = useState<MlxCatalog | null>(null);
  const [catalogError, setCatalogError] = useState<string | null>(null);
  const [handle, setHandle] = useState<MlxServerHandle | null>(null);
  const [status, setStatus] = useState<EngineStatus>("starting");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lastLog, setLastLog] = useState<string | null>(null);
  const [progress, setProgress] = useState<MlxProgressPayload | null>(null);
  /**
   * `mlx_lm.server` carga el modelo en el **primer chat**, no al arrancar (M0). Este flag
   * distingue «server arriba» de «modelo cargado», que el cliente no puede consultar.
   */
  const [modelReady, setModelReady] = useState(false);
  const [selectedModel, setSelectedModel] = useState<string | null>(null);

  const [messages, setMessages] = useState<UiMessage[]>([]);
  const [stats, setStats] = useState<SessionStatsPayload | null>(null);
  const [prompt, setPrompt] = useState("");
  const [pinRequest, setPinRequest] = useState(0);

  // ---- Sesiones ----
  const [home, setHome] = useState<string | null>(null);
  const [workspace, setWorkspace] = useState<string>("");
  const [sessions, setSessions] = useState<MlxSessionInfo[]>([]);
  const [sessionPath, setSessionPath] = useState<string | null>(null);
  const sessionPathRef = useRef<string | null>(null);
  const [sidebarWidth, setSidebarWidth] = useState(() => loadSidebarWidth());

  // ---- Panel del motor: runtime, descarga y muestreo ----
  const [panelOpen, setPanelOpen] = useState(false);
  const [op, setOp] = useState<{ kind: OpKind; modelId?: string } | null>(null);
  const [opResult, setOpResult] = useState<string | null>(null);
  const [opError, setOpError] = useState<string | null>(null);
  const [confirmRemove, setConfirmRemove] = useState(false);
  /** Compactación del contexto del hilo abierto (`null` = el modelo recibe todo el hilo). */
  const [compaction, setCompaction] = useState<MlxCompaction | null>(null);
  /** Presupuesto de contexto en tokens (`null` = sin límite). Lo aplica la app, no el server. */
  const [contextBudget, setContextBudget] = useState<number | null>(() => loadContextBudget());
  /** Tokens del último prompt, medidos por el server (`usage.prompt_tokens`). */
  const [lastPromptTokens, setLastPromptTokens] = useState<number | null>(null);
  /** Muestreo: vacío = automático (no hay `/props` para leer el efectivo). */
  const [sampling, setSampling] = useState<MlxSampling>(() => loadSampling());
  /**
   * Razonamiento del modelo (`chat_template_kwargs.enable_thinking`). Por eso **no** se
   * manda `max_tokens`: con razonamiento activo, un tope pequeño corta el turno en
   * `finish_reason: length` sin texto (síntoma medido en llama.cpp y en M0).
   */
  const [thinkingOn, setThinkingOn] = useState(true);

  const streamMsgIdRef = useRef<string | null>(null);
  const textBufRef = useRef("");
  const thinkingBufRef = useRef("");
  const flushTimerRef = useRef<number | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const userCountRef = useRef(0);
  const assistantCountRef = useRef(0);
  /** Espejo de `handle` para callbacks que no deben reengancharse en cada render. */
  const handleRef = useRef<MlxServerHandle | null>(null);
  /** Parada pedida por el usuario: el evento `mlx://exited` no debe mostrarse como fallo. */
  const stoppingRef = useRef(false);

  useEffect(() => {
    handleRef.current = handle;
  }, [handle]);

  useEffect(() => {
    applyFont(loadFont());
  }, []);

  const entries: MlxEntryView[] = catalog?.entries ?? [];
  const usableEntries = entries.filter((entry) => modelUsable(entry.state));
  const currentModelId = selectedModel ?? handle?.modelId ?? usableEntries[0]?.id ?? null;
  const currentEntry = entries.find((entry) => entry.id === currentModelId) ?? null;

  // ---- Flujo de deltas: cola de 100 ms, no un setState por token ----
  const flushStream = useCallback(() => {
    const id = streamMsgIdRef.current;
    if (!id) return;

    const text = textBufRef.current;
    const thinking = thinkingBufRef.current;
    if (!text && !thinking) return;

    textBufRef.current = "";
    thinkingBufRef.current = "";

    setMessages((prev) =>
      prev.map((m) =>
        m.kind === "text" && m.id === id
          ? { ...m, text: m.text + text, thinking: (m.thinking ?? "") + thinking, streaming: true }
          : m,
      ),
    );
  }, []);

  const scheduleFlush = useCallback(() => {
    if (flushTimerRef.current != null) return;
    flushTimerRef.current = window.setTimeout(() => {
      flushTimerRef.current = null;
      flushStream();
    }, STREAM_FLUSH_MS);
  }, [flushStream]);

  const ensureAssistant = useCallback(() => {
    if (streamMsgIdRef.current) return streamMsgIdRef.current;

    const id = newId();
    streamMsgIdRef.current = id;
    assistantCountRef.current += 1;

    setMessages((prev) => [
      ...prev,
      { kind: "text", id, role: "assistant", text: "", thinking: "", at: Date.now(), streaming: true },
    ]);

    return id;
  }, []);

  const pushDelta = useCallback(
    (field: "text" | "thinking", value: string) => {
      if (field === "text") textBufRef.current += value;
      else thinkingBufRef.current += value;
      scheduleFlush();
    },
    [scheduleFlush],
  );

  const closeStreamingMessage = useCallback(() => {
    const id = streamMsgIdRef.current;
    if (!id) return;

    setMessages((prev) =>
      prev.map((m) => (m.kind === "text" && m.id === id ? { ...m, streaming: false } : m)),
    );
  }, []);

  // ---- Catálogo y arranque ----
  const loadCatalog = useCallback(async (): Promise<MlxCatalog | null> => {
    if (!inTauri()) return null;
    try {
      const cat = await catalogList();
      setCatalog(cat);
      setCatalogError(null);
      return cat;
    } catch (err) {
      setCatalogError(messageOf(err));
      return null;
    }
  }, []);

  /**
   * Arranca (o reutiliza, `mlx_start` es idempotente) el server con ese modelo. Si el
   * server corre otro modelo, Rust lo para y relanza: por eso el cambio de modelo se
   * bloquea mientras se genera.
   */
  const ensureServer = useCallback(async (modelId: string): Promise<boolean> => {
    setStatus("starting");
    setError(null);
    if (handleRef.current?.modelId !== modelId) setModelReady(false);

    try {
      const started = await startServer(modelId);
      setHandle(started);
      setStatus("idle");
      // Sanidad: la API responde. `listModels` es el health (`mlx_lm.server` no tiene /health).
      await listModels(started);
      return true;
    } catch (err) {
      setStatus("error");
      setError(messageOf(err));
      return false;
    }
  }, []);

  useEffect(() => {
    if (!inTauri()) {
      setStatus("idle");
      return;
    }
    void (async () => {
      const cat = await loadCatalog();
      if (!cat) {
        setStatus("error");
        return;
      }
      // Arranque automático solo con runtime listo y un modelo ya en caché: `mlx_start`
      // no carga pesos (eso pasa en el primer chat), así que el coste es el handshake.
      const first = cat.entries.find((entry) => modelUsable(entry.state));
      if (cat.runtime.state === "listo" && first) {
        await ensureServer(first.id);
      } else {
        setStatus("idle");
      }
    })();
  }, [ensureServer, loadCatalog]);

  // ---- Eventos del motor: log, progreso y salida del proceso ----
  useEffect(() => {
    if (!inTauri()) return;

    let cancelled = false;
    let unlisten: (() => void) | undefined;

    void listenMlx({
      onLog: (payload) => setLastLog(`${payload.stream}: ${payload.line}`),
      onProgress: (payload) => setProgress(payload),
      onExited: () => {
        // El evento no trae pid y `mlx_start` también para el proceso anterior al relanzar,
        // así que no se confía en el evento: se pregunta el estado real a Rust.
        void (async () => {
          try {
            const state = await mlxStatus();
            if (state.running || !handleRef.current) return;
            setHandle(null);
            setModelReady(false);
            setStatus("idle");
            if (!stoppingRef.current) setError("mlx_lm.server terminó inesperadamente");
          } catch {
            // sin estado legible: se deja como está
          }
        })();
      },
    }).then((fn) => {
      if (cancelled) fn();
      else unlisten = fn;
    });

    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, []);

  // ---- Sesiones: home, proyecto y listado ----
  useEffect(() => {
    if (!inTauri()) return;
    void (async () => {
      try {
        const info = await mlxHome();
        setHome(info.home);
        const stored = localStorage.getItem("pi-harness:mlxWorkspace");
        setWorkspace(stored && stored.trim() ? stored : info.home);
      } catch (err) {
        setError(messageOf(err));
      }
    })();
  }, []);

  const refreshSessions = useCallback(
    async (target?: string) => {
      const ws = target ?? workspace;
      if (!ws || !inTauri()) return;
      try {
        setSessions(await listSessions(ws));
      } catch (err) {
        setError(messageOf(err));
      }
    },
    [workspace],
  );

  useEffect(() => {
    if (!workspace) return;
    try {
      localStorage.setItem("pi-harness:mlxWorkspace", workspace);
    } catch {
      // sin persistencia: el proyecto se queda solo en memoria
    }
    void refreshSessions(workspace);
  }, [workspace, refreshSessions]);

  /**
   * Guarda las entradas de un turno en el JSONL. Se crea la sesión al guardar el primer
   * turno (no al pulsar «nueva»), para no dejar ficheros vacíos.
   */
  const persistEntries = useCallback(
    async (turnEntries: MlxSessionEntryInput[], modelId: string | null) => {
      const useful = turnEntries.filter((entry) => entry.text.trim() || entry.thinking?.trim());
      if (useful.length === 0 || !inTauri()) return;

      try {
        let path = sessionPathRef.current;
        if (!path) {
          if (!workspace) return;
          const created = await createSession(workspace, modelId);
          path = created.path;
          sessionPathRef.current = path;
          setSessionPath(path);
        }
        await appendMessages(path, useful, modelId);
        await refreshSessions();
      } catch (err) {
        setError(messageOf(err));
      }
    },
    [refreshSessions, workspace],
  );

  const newSession = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    streamMsgIdRef.current = null;
    textBufRef.current = "";
    thinkingBufRef.current = "";
    if (flushTimerRef.current != null) {
      window.clearTimeout(flushTimerRef.current);
      flushTimerRef.current = null;
    }
    sessionPathRef.current = null;
    userCountRef.current = 0;
    assistantCountRef.current = 0;
    setCompaction(null);
    setLastPromptTokens(null);
    setSessionPath(null);
    setMessages([]);
    setStats(null);
    setBusy(false);
    setStatus("idle");
  }, []);

  const openSessionFile = useCallback(
    async (info: MlxSessionInfo) => {
      if (!inTauri() || busy) return;
      try {
        newSession();
        const opened = await openSession(info.path);
        const uiMessages = uiMessagesFromSession(opened.messages);
        setMessages(uiMessages);
        setCompaction(
          opened.compaction
            ? {
                summary: opened.compaction.summary,
                coveredIds: uiMessages.slice(0, opened.compaction.messagesBefore).map((m) => m.id),
              }
            : null,
        );
        sessionPathRef.current = opened.path;
        setSessionPath(opened.path);
        setPinRequest((n) => n + 1);
        userCountRef.current = opened.messages.filter((m) => m.role === "user").length;
        assistantCountRef.current = opened.messages.filter((m) => m.role === "assistant").length;

        // Reabrir con el **mismo modelo** que la sesión: si el server corre otro, se relanza.
        const model = opened.model ?? null;
        const entry = model ? entries.find((e) => e.id === model) ?? null : null;
        if (entry && modelUsable(entry.state)) {
          setSelectedModel(entry.id);
          if (handleRef.current?.modelId !== entry.id) await ensureServer(entry.id);
        } else if (model) {
          setError(`la sesión usa «${model}», que no está listo en este equipo`);
        }
      } catch (err) {
        setError(messageOf(err));
      }
    },
    [busy, entries, ensureServer, newSession],
  );

  const pickWorkspace = useCallback(async () => {
    try {
      const dir = await pickFolder(workspace || home || undefined);
      if (!dir || dir === workspace) return;
      // Cambiar de proyecto cierra el hilo abierto: las sesiones son del proyecto.
      setWorkspace(dir);
      newSession();
    } catch (err) {
      setError(messageOf(err));
    }
  }, [home, newSession, workspace]);

  const exportCurrent = useCallback(
    async (format: "md" | "json") => {
      if (messages.length === 0) return;
      const meta = { model: currentModelId, sessionId: sessionPath, cwd: workspace };
      const contents =
        format === "md" ? exportMarkdown(messages, meta) : exportJson(messages, meta);
      try {
        await saveText(suggestedFileName(format), contents);
      } catch (err) {
        setError(messageOf(err));
      }
    },
    [currentModelId, messages, sessionPath, workspace],
  );

  // ---- Modelos y server ----
  const chooseModel = useCallback(
    async (modelId: string) => {
      if (busy) return;
      setSelectedModel(modelId);
      const entry = entries.find((e) => e.id === modelId);
      if (!entry || !modelUsable(entry.state)) {
        setPanelOpen(true);
        return;
      }
      if (handleRef.current?.modelId === modelId) return;
      await ensureServer(modelId);
    },
    [busy, ensureServer, entries],
  );

  const stopServerNow = useCallback(async () => {
    if (busy) return;
    stoppingRef.current = true;
    try {
      await stopServer();
      setHandle(null);
      setModelReady(false);
      setStatus("idle");
    } catch (err) {
      setError(messageOf(err));
    } finally {
      stoppingRef.current = false;
    }
  }, [busy]);

  // ---- Operaciones del panel: runtime y descarga (con consentimiento en la UI) ----
  const doInstall = useCallback(async () => {
    setOp({ kind: "install" });
    setOpResult(null);
    setOpError(null);
    setProgress(null);
    try {
      const result = await installRuntime(true);
      const installed = result.runtime.installed;
      setOpResult(
        result.skipped
          ? "el runtime ya estaba instalado"
          : `runtime listo · mlx-lm ${installed?.mlxLmVersion ?? "?"} · venv ${installed?.venvSizeMB ?? "?"} MB`,
      );
      await loadCatalog();
    } catch (err) {
      setOpError(messageOf(err));
    } finally {
      setOp(null);
    }
  }, [loadCatalog]);

  const doRemove = useCallback(async () => {
    setConfirmRemove(false);
    setOp({ kind: "remove" });
    setOpResult(null);
    setOpError(null);
    try {
      // El server corre con el python del venv: hay que pararlo antes de borrarlo.
      if (handleRef.current) await stopServerNow();
      const result = await removeRuntime(true);
      setOpResult(
        result.removed
          ? `runtime borrado${result.freedMB != null ? ` · ${result.freedMB} MB liberados` : ""}`
          : `no había runtime${result.reason ? ` (${result.reason})` : ""}`,
      );
      await loadCatalog();
    } catch (err) {
      setOpError(messageOf(err));
    } finally {
      setOp(null);
    }
  }, [loadCatalog, stopServerNow]);

  const doDownload = useCallback(
    async (modelId: string, includeOptional: boolean) => {
      setOp({ kind: "download", modelId });
      setOpResult(null);
      setOpError(null);
      setProgress(null);
      try {
        const result = await downloadModel(modelId, true, includeOptional);
        if (!result.requiredOk) {
          const failed = result.files.filter((f) => f.error).map((f) => `${f.path}: ${f.error}`);
          setOpError(
            failed.length
              ? `descarga incompleta:\n${failed.join("\n")}`
              : "descarga incompleta: faltan ficheros obligatorios",
          );
        } else {
          setOpResult(
            result.verified
              ? `modelo verificado en ${result.cacheDir}`
              : "descargado, pero sin registro de verificación (pasada parcial)",
          );
        }
        await loadCatalog();
      } catch (err) {
        setOpError(messageOf(err));
      } finally {
        setOp(null);
      }
    },
    [loadCatalog],
  );

  // ---- Chat ----
  const sendPrompt = useCallback(async () => {
    const text = prompt.trim();
    const current = handleRef.current;
    if (!text || !current || busy) return;

    // El `model` de la petición va con la ruta con la que arrancó el server: si no
    // coincide, `mlx_lm.server` carga otro modelo bajo demanda (M0).
    const requestModel = current.modelPath ?? current.repo;
    const modelId = current.modelId;


    const userMessage: UiMessage = {
      kind: "text",
      id: newId(),
      role: "user",
      text,
      at: Date.now(),
    };

    userCountRef.current += 1;
    setMessages((prev) => [...prev, userMessage]);
    setPrompt("");
    setPinRequest((n) => n + 1);

    const controller = new AbortController();
    abortRef.current = controller;
    setBusy(true);
    setStatus("busy");

    streamMsgIdRef.current = null;
    textBufRef.current = "";
    thinkingBufRef.current = "";

    // Lo que se envía: sistema (con resumen si lo hay), turnos no cubiertos y, con presupuesto,
    // solo lo que cabe en él (se recortan los turnos más antiguos).
    const conversation: ChatMessage[] = fitToBudget(
      [...modelHistory(SYSTEM_PROMPT, messages, compaction), { role: "user", content: text }],
      contextBudget,
    ).messages;

    const turnEntries: MlxSessionEntryInput[] = [
      { role: "user", text, at: userMessage.at },
    ];

    // Estado del turno en un objeto: los callbacks lo rellenan y así TypeScript no lo
    // estrecha a `null` al leerlo después del `await`.
    const turn: {
      text: string;
      thinking: string;
      finish: string | null;
      usage?: MlxUsage;
      firstAt: number | null;
      lastAt: number | null;
      failed: boolean;
    } = { text: "", thinking: "", finish: null, firstAt: null, lastAt: null, failed: false };

    try {
      await streamChat(
        current,
        {
          model: requestModel,
          messages: conversation,
          stream: true,
          max_tokens: MAX_TOKENS,
          // Vacío = automático: solo se manda lo que el usuario escribió.
          ...samplingRequest(sampling),
          chat_template_kwargs: { enable_thinking: thinkingOn },
          stream_options: { include_usage: true },
        },
        {
          onChunk: (chunk) => {
            ensureAssistant();
            if (chunk.usage) turn.usage = chunk.usage;

            const deltas = deltasFromChunk(chunk);
            if (deltas.length > 0) {
              const now = Date.now();
              if (turn.firstAt == null) turn.firstAt = now;
              turn.lastAt = now;
            }
            for (const delta of deltas) {
              pushDelta(delta.field, delta.value);
              if (delta.field === "text") turn.text += delta.value;
              else turn.thinking += delta.value;
            }

            const reason = finishReasonFromChunk(chunk);
            if (reason) {
              turn.finish = reason;
              flushStream();
              closeStreamingMessage();
            }
          },
          onDone: () => {
            flushStream();
            closeStreamingMessage();
            if (turn.usage) setLastPromptTokens(turn.usage.prompt_tokens);
            setStats(
              statsFromTurn({
                model: modelId,
                usage: turn.usage,
                tokPerSecond: tokensPerSecond(turn.usage, turn.firstAt, turn.lastAt),
                userMessages: userCountRef.current,
                assistantMessages: assistantCountRef.current,
              }),
            );
          },
          onError: (err) => {
            turn.failed = true;
            flushStream();
            closeStreamingMessage();
            setMessages((prev) => [...prev, errorUiMessage(messageOf(err))]);
          },
        },
        controller.signal,
      );

      if (turn.text.trim() || turn.thinking.trim() || turn.finish) {
        turnEntries.push({
          role: "assistant",
          text: turn.text,
          thinking: turn.thinking.trim() ? turn.thinking : undefined,
          at: Date.now(),
        });
      }

      if (turn.finish === "length" && !turn.text.trim() && !controller.signal.aborted) {
        setMessages((prev) => [
          ...prev,
          {
            kind: "text",
            id: newId(),
            role: "assistant",
            text:
              "Turno cortado por límite de tokens (`finish_reason: length`): el razonamiento consumió el presupuesto. Prueba con RAZONAR: NO.",
            at: Date.now(),
          },
        ]);
      }

      // El server carga el modelo en este primer turno: a partir de aquí está cargado.
      if (!turn.failed && !controller.signal.aborted) setModelReady(true);
    } finally {
      await persistEntries(turnEntries, modelId);
      if (abortRef.current === controller) {
        abortRef.current = null;
        setBusy(false);
        setStatus(turn.failed ? "error" : "idle");
      }
    }
  }, [
    busy,
    closeStreamingMessage,
    ensureAssistant,
    flushStream,
    compaction,
    contextBudget,
    messages,
    persistEntries,
    prompt,
    pushDelta,
    sampling,
    thinkingOn,
  ]);

  /**
   * STOP: aborta el stream. Lo ya generado lo guarda el propio `sendPrompt` al salir del
   * `await`, así que aquí solo se cierra la UI.
   */
  const stopGeneration = useCallback(() => {
    abortRef.current?.abort();
    flushStream();
    closeStreamingMessage();
    setBusy(false);
    setStatus("idle");
  }, [closeStreamingMessage, flushStream]);

  /**
   * Compacta el contexto, como opencode: pide al modelo un resumen de lo que aún no cubre
   * ningún resumen y lo guarda. El hilo no cambia: desde ahora el modelo recibe el resumen y
   * los turnos posteriores.
   */
  const compactContext = useCallback(async () => {
    const current = handleRef.current;
    if (!current || busy || !inTauri()) return;
    const path = sessionPathRef.current;
    if (!path) {
      setOpError("guarda al menos un turno antes de compactar");
      return;
    }
    if (uncoveredTurns(messages, compaction).length === 0) {
      setOpError("nada nuevo que resumir desde la última compactación");
      return;
    }

    const modelId = current.modelId;
    const controller = new AbortController();
    abortRef.current = controller;
    setOp({ kind: "compact" });
    setOpResult(null);
    setOpError(null);
    setBusy(true);
    setStatus("busy");

    const result: { summary: string; failure: string | null } = { summary: "", failure: null };
    try {
      await streamChat(
        current,
        {
          model: current.modelPath ?? current.repo,
          messages: compactionRequest(messages, compaction),
          stream: true,
          max_tokens: MAX_TOKENS,
          // Sin razonamiento: el resumen no lo necesita y termina antes.
          chat_template_kwargs: { enable_thinking: false },
          stream_options: { include_usage: true },
        },
        {
          onChunk: (chunk) => {
            for (const delta of deltasFromChunk(chunk)) {
              if (delta.field === "text") result.summary += delta.value;
            }
          },
          onError: (err) => {
            result.failure = messageOf(err);
          },
        },
        controller.signal,
      );

      if (controller.signal.aborted) {
        setOpError("compactación cancelada: el contexto sigue igual");
      } else if (result.failure) {
        setOpError(result.failure);
      } else if (!result.summary.trim()) {
        setOpError("el modelo no devolvió resumen");
      } else {
        const summary = result.summary.trim();
        const covered = threadTurns(messages).map((turn) => turn.id);
        await compactSession(path, summary, modelId);
        setCompaction({ summary, coveredIds: covered });
        setOpResult(`contexto compactado: ${covered.length} mensajes resumidos`);
      }
    } catch (err) {
      setOpError(messageOf(err));
    } finally {
      setOp(null);
      if (abortRef.current === controller) {
        abortRef.current = null;
        setBusy(false);
        setStatus(result.failure ? "error" : "idle");
      }
    }
  }, [busy, compaction, messages]);

  const switchEngine = useCallback((next: Engine) => {
    void (async () => {
      setSwitching(true);
      try {
        // Tope de espera: si Rust no responde, la app **debe** recargar igualmente.
        await Promise.race([
          invoke("mlx_stop"),
          new Promise((resolve) => window.setTimeout(resolve, 5000)),
        ]);
      } catch {
        // Sin Tauri o sin server todavía: se recarga igual.
      }
      saveEngine(next);
      window.location.reload();
    })();
  }, []);

  const modelItems = usableEntries.map((entry) => ({
    key: entry.id,
    label: entry.name,
    hint: <span className="font-mono text-[0.6875rem] text-zinc-500">{stateLabel(entry.state)}</span>,
    tooltip: (
      <div className="font-mono text-[0.6875rem] leading-relaxed text-zinc-400">
        <div className="text-zinc-200">{entry.repo}</div>
        <div>estado: {stateLabel(entry.state)}</div>
        <div>cuantización: {entry.quant}</div>
        <div>RAM mínima orientativa: {entry.minRamGB} GB</div>
        <div>razonamiento: {entry.features.thinking ? "sí" : "no"}</div>
      </div>
    ),
  }));

  const runtimeLabel = catalog
    ? catalog.runtime.installed
      ? `mlx-lm ${catalog.runtime.installed.mlxLmVersion}`
      : "sin runtime"
    : "—";

  // Lo que se enviaría en el próximo turno (para el panel): cuánto se recorta y cuánto cabe.
  const nextSend = fitToBudget(
    [...modelHistory(SYSTEM_PROMPT, messages, compaction), { role: "user", content: "" }],
    contextBudget,
  );
  const sessionName = (() => {
    const info = sessions.find((session) => session.path === sessionPath);
    return info ? sessionTitle(info) : "sesión nueva";
  })();

  return (
    <div className="relative h-screen overflow-hidden bg-zinc-950">
      <Sidebar
        workspace={workspace}
        home={home}
        onPickWorkspace={() => void pickWorkspace()}
        sessions={sessions}
        activePath={sessionPath}
        onSelect={(info) => void openSessionFile(info)}
        onNew={newSession}
        onRefresh={() => void refreshSessions()}
        entries={entries}
        catalogError={catalogError}
        runningId={handle?.modelId ?? null}
        busy={busy}
        onUse={(id) => void chooseModel(id)}
        onOpenPanel={() => setPanelOpen(true)}
        runtimeLabel={runtimeLabel}
        status={status}
        width={sidebarWidth}
        onWidthChange={(width) => {
          setSidebarWidth(width);
          saveSidebarWidth(width);
        }}
        onExport={(format) => void exportCurrent(format)}
        canExport={messages.length > 0}
        engine={engine}
        onSwitchEngine={switchEngine}
        switchingEngine={switching}
      />

      {/* El sidebar es `absolute` y no ocupa layout: su ancho se reserva como padding de
          esta columna (misma regla que en Pi, opencode y llama). */}
      <div className="flex h-full flex-col" style={{ paddingLeft: `min(${sidebarWidth}px, 40vw)` }}>
        <SessionHeader
          sessionName={sessionName}
          modelKey={handle?.repo ?? null}
          projectPath={workspace}
          home={home}
          chip={
            <span
              className="flex shrink-0 items-center gap-1.5 rounded border border-zinc-800 bg-zinc-900/60 px-1.5 py-0.5 font-mono text-[0.625rem] text-zinc-400"
              title={
                handle
                  ? `motor: mlx-lm · puerto ${handle.port} · pid ${handle.pid}`
                  : "motor: mlx-lm · sin servidor arrancado"
              }
            >
              <span
                className={`inline-block h-1.5 w-1.5 rounded-full ${
                  status === "busy"
                    ? "bg-amber-400 animate-pulse"
                    : status === "idle"
                      ? handle
                        ? "bg-emerald-500"
                        : "bg-zinc-600"
                      : status === "error"
                        ? "bg-red-500"
                        : "bg-zinc-600 animate-pulse"
                }`}
              />
              MLX · {handle ? `:${handle.port}` : "sin servidor"}
            </span>
          }
        />

        <div className="shrink-0 border-b border-zinc-800 px-4 py-3">
          <div className={`mx-auto flex w-full flex-col gap-2 ${READ_COLUMN}`}>
            <div className="flex flex-wrap items-center gap-2 font-mono text-[0.6875rem] text-zinc-500">
              <span>runtime: {runtimeLabel}</span>
              <span className="text-zinc-700">·</span>
              <span
                className={
                  status === "busy" ? "text-amber-500" : status === "error" ? "text-red-400" : "text-emerald-500"
                }
              >
                {status.toUpperCase()}
              </span>
              <span className="text-zinc-700">·</span>
              <span>modelo: {currentEntry?.name ?? "—"}</span>
              <span className="text-zinc-700">·</span>
              <span title="Lo que se envía al modelo: el hilo completo o un resumen (MOTOR → contexto)">
                contexto: {compaction ? `resumen de ${compaction.coveredIds.length} msj.` : "hilo completo"} · límite {budgetLabel(contextBudget)}
              </span>
              <span className="text-zinc-700">·</span>
              <span title="mlx_lm.server carga el modelo en el primer chat; no hay forma de consultarlo por API">
                {handle ? (modelReady ? "cargado" : "pendiente del primer turno") : "sin servidor"}
              </span>
              <span className="text-zinc-700">·</span>
              <span title="Campos de muestreo forzados en el panel del motor (vacío = automático)">
                muestreo: {samplingActive(sampling) > 0 ? `${samplingActive(sampling)} campo(s)` : "automático"}
              </span>
            </div>

            {(error || catalogError) && (
              <div className="whitespace-pre-line font-mono text-[0.6875rem] text-red-400">
                {error ?? catalogError}
              </div>
            )}
            {handle && (
              <div className="font-mono text-[0.6875rem] text-zinc-600">
                modelo en disco: {handle.modelPath ?? handle.repo}
              </div>
            )}
            {lastLog && <div className="font-mono text-[0.6875rem] text-zinc-600">{lastLog}</div>}
          </div>
        </div>

        <Chat
          messages={messages}
          busy={busy}
          status={status}
          pinRequest={pinRequest}
          assistantLabel="MLX"
          error={error}
        />

        <div className="shrink-0 border-t border-zinc-800 px-4 py-3">
          <div className={`mx-auto flex w-full flex-col gap-2 ${READ_COLUMN}`}>
            <Dropdown
              items={modelItems}
              value={currentModelId}
              prefix="modelo: "
              placeholder={usableEntries.length ? "elegir modelo" : "sin modelo listo · abre MOTOR"}
              title="Modelo del catálogo MLX (solo los que están en caché o descargados)"
              disabled={busy || usableEntries.length === 0}
              onChange={(key) => void chooseModel(key)}
            />

            <div className="flex flex-wrap items-center gap-2 font-mono text-[0.6875rem]">
              <button
                type="button"
                onClick={() => setPanelOpen((value) => !value)}
                title="Panel del motor: runtime, descargas y muestreo"
                className={`flex items-center gap-1 rounded border px-2 py-1 transition ${
                  panelOpen
                    ? "border-amber-700/60 bg-amber-950/35 text-amber-300"
                    : "border-zinc-800 bg-zinc-900 text-zinc-300 hover:border-zinc-700"
                }`}
              >
                <Gauge size={11} />
                MOTOR
              </button>
              <button
                type="button"
                onClick={() => setThinkingOn((value) => !value)}
                title="Razonamiento del modelo (chat_template_kwargs.enable_thinking). Apagado responde mucho antes."
                className={`rounded border px-2 py-1 transition ${
                  thinkingOn
                    ? "border-amber-800/60 bg-amber-950/30 text-amber-300"
                    : "border-zinc-800 bg-zinc-900 text-zinc-500 hover:border-zinc-700"
                }`}
              >
                RAZONAR: {thinkingOn ? "SÍ" : "NO"}
              </button>
              <button
                type="button"
                onClick={stopGeneration}
                disabled={!busy}
                className="flex items-center gap-1 rounded border border-red-900/60 bg-red-950/40 px-2 py-1 text-red-300 transition hover:bg-red-900/20 disabled:cursor-not-allowed disabled:opacity-50"
              >
                <Square size={11} />
                STOP
              </button>
              <button
                type="button"
                onClick={() => void sendPrompt()}
                disabled={!handle || busy || !prompt.trim()}
                className="rounded border border-amber-700/60 bg-amber-950/35 px-2 py-1 text-amber-300 transition hover:bg-amber-900/20 disabled:cursor-not-allowed disabled:opacity-50"
              >
                ENVIAR
              </button>
            </div>

            <textarea
              value={prompt}
              onChange={(event) => setPrompt(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.shiftKey) {
                  event.preventDefault();
                  void sendPrompt();
                }
              }}
              rows={3}
              placeholder={handle ? "Escribe para MLX…" : "Arranca un modelo desde MOTOR o la barra lateral"}
              className="w-full resize-none rounded border border-zinc-800 bg-zinc-900 px-3 py-2 text-sm leading-relaxed text-zinc-200 outline-none transition focus:border-amber-600/60"
            />

            <SessionStats stats={stats} busy={busy} />
          </div>
        </div>
      </div>

      <ConfirmDialog
        open={confirmRemove}
        title="Borrar el runtime MLX"
        message={
          <span className="font-mono text-[0.6875rem] leading-relaxed">
            Se borrará el venv de mlx-lm
            {catalog ? <> (<code>{catalog.runtime.venvPath}</code>)</> : null}. El modelo de la caché
            de Hugging Face no se toca. Si el servidor está en marcha, se para antes.
          </span>
        }
        actions={[{ label: "BORRAR", tone: "danger", onClick: () => void doRemove() }]}
        onCancel={() => setConfirmRemove(false)}
      />

      <EnginePanel
        open={panelOpen}
        onClose={() => setPanelOpen(false)}
        width={420}
        catalog={catalog}
        catalogError={catalogError}
        handle={handle}
        status={status}
        modelReady={modelReady}
        lastLog={lastLog}
        progress={progress}
        op={op}
        opResult={opResult}
        opError={opError}
        onInstall={() => void doInstall()}
        onAskRemove={() => setConfirmRemove(true)}
        onDownload={(modelId, includeOptional) => void doDownload(modelId, includeOptional)}
        onStop={() => void stopServerNow()}
        onRefresh={() => void loadCatalog()}
        sampling={sampling}
        onSamplingChange={(next) => {
          setSampling(next);
          saveSampling(next);
        }}
        onResetSampling={() => {
          setSampling({ ...EMPTY_SAMPLING });
          saveSampling({ ...EMPTY_SAMPLING });
        }}
        context={{
          turns: threadTurns(messages).length,
          covered: compaction?.coveredIds.length ?? 0,
          pending: uncoveredTurns(messages, compaction).length,
          hasSession: sessionPath != null,
          budget: contextBudget,
          dropped: nextSend.dropped,
          estimated: nextSend.estimated,
          lastPromptTokens,
        }}
        onCompact={() => void compactContext()}
        onBudgetChange={(next) => {
          setContextBudget(next);
          saveContextBudget(next);
        }}
      />
    </div>
  );
}
