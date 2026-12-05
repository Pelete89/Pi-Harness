/**
 * Shell del tercer motor: **llama.cpp**.
 *
 * Fase L3: cliente HTTP/SSE y adaptador. Rust lanza el server y React habla con
 * la API local. Aquí se cierra el chat en vivo:
 * - catálogo `/models`;
 * - carga/soltar modelo;
 * - chat SSE con `delta.content` y `delta.reasoning_content`;
 * - streaming acumulado cada 100 ms, no por token;
 * - pie con tok/s reales de `timings`;
 * - cancelación con `AbortController`.
 *
 * Reglas de esta carpeta:
 *   - **No importar** `src/App.tsx`, `src/lib/pi.ts` ni `src/types/pi.ts`.
 *   - Lo que necesite del sistema, por `src/lib/platform.ts`.
 *   - Rust gestiona el proceso, React habla con HTTP/SSE.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { Gauge, PanelRight, Square } from "lucide-react";
import Chat from "../components/Chat";
import Dropdown from "../components/Dropdown";
import SessionStats from "../components/SessionStats";
import Sidebar from "./Sidebar";
import EnginePanel from "./EnginePanel";
import SessionHeader from "../components/SessionHeader";
import SessionInfoPanel from "../components/SessionInfoPanel";
import ConfirmDialog from "../components/ConfirmDialog";
import PermissionDialog, { type PermissionRequest } from "./PermissionDialog";
import { inTauri, pickFolder, saveText } from "../lib/platform";
import {
  applyFont,
  loadFont,
  loadInfoWidth,
  loadSidebarWidth,
  saveInfoWidth,
  saveSidebarWidth,
} from "../lib/prefs";
import { readEngine, saveEngine, type Engine } from "../lib/engine";
import { exportJson, exportMarkdown, suggestedFileName } from "../lib/export";
import { READ_COLUMN } from "../utils";
import type { EngineStatus, SessionStatsPayload, UiMessage } from "../types/ui";
import {
  health,
  listModels,
  modelProps,
  loadModel as loadModelApi,
  unloadModel as unloadModelApi,
  deleteModel,
  streamChat,
  watchModels,
  type LlamaEvent,
  type LlamaModelEntry,
  type LlamaServerHandle,
  type ChatMessage,
  type LlamaModelProps,
  type LlamaTimings,
  type LlamaUsage,
} from "./lib/api";
import {
  EMPTY_FLAGS,
  effectiveCtx,
  flagsActive,
  flagsRequest,
  flagsSummary,
  loadFlags,
  saveFlags,
  type LlamaFlags,
} from "./lib/options";
import {
  EMPTY_SAMPLING,
  loadSampling,
  samplingActive,
  samplingRequest,
  saveSampling,
  type LlamaSampling,
} from "./lib/sampling";
import {
  canRemember,
  createToolCallAccumulator,
  needsPermission,
  parseArguments,
  runTool,
  TOOL_DEFS,
  toolResultText,
  type ToolOutcome,
} from "./lib/tools";
import {
  backendsAvailable,
  detect as detectEngine,
  downloadBackend,
  removePlugin,
  setOverride,
  status as engineStatus,
  testBackend,
  type BackendsAvailable,
  type Detection,
  type EngineStatusPayload,
} from "./lib/engine";
import {
  appendMessages,
  createSession,
  listSessions,
  openSession,
  sessionTitle,
  uiMessagesFromSession,
  type LlamaSessionEntryInput,
  type LlamaSessionInfo,
} from "./lib/sessions";
import {
  STREAM_FLUSH_MS,
  applyEventToModel,
  deltaFromChunk,
  errorUiMessage,
  finishReasonFromChunk,
  modelKeyForUi,
  newId,
  contextWindowFromProps,
  statsFromTurnForUi,
  statusLabel,
  toolSupportFromProps,
} from "./lib/adapters";

interface PropsInfo {
  model: string;
  toolSupport: boolean;
  loaded: boolean;
  /** `n_ctx` efectivo con el que está cargado (D-L12); `null` si no se sabe. */
  contextWindow?: number | null;
}

/** Tope de saltos modelo → herramienta → modelo en un mismo turno. */
const MAX_TOOL_STEPS = 6;

const SYSTEM_PROMPT =
  "Motor llama.cpp dentro de Pi // HARNESS. Responde en español cuando el usuario escribe en español.";

export default function LlamaApp() {
  const engine = readEngine();

  const [switching, setSwitching] = useState(false);
  const [handle, setHandle] = useState<LlamaServerHandle | null>(null);
  const [status, setStatus] = useState<EngineStatus>("starting");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lastLog, setLastLog] = useState<string | null>(null);

  const [models, setModels] = useState<LlamaModelEntry[]>([]);
  const [activeModel, setActiveModel] = useState<string | null>(null);
  const [propsInfo, setPropsInfo] = useState<PropsInfo | null>(null);

  const [messages, setMessages] = useState<UiMessage[]>([]);
  const [stats, setStats] = useState<SessionStatsPayload | null>(null);
  const [prompt, setPrompt] = useState("");
  const [pinRequest, setPinRequest] = useState(0);

  // ---- Sesiones (L4) ----
  const [home, setHome] = useState<string | null>(null);
  const [workspace, setWorkspace] = useState<string>("");
  const [sessions, setSessions] = useState<LlamaSessionInfo[]>([]);
  const [sessionPath, setSessionPath] = useState<string | null>(null);
  const [sidebarWidth, setSidebarWidth] = useState(() => loadSidebarWidth());
  const sessionPathRef = useRef<string | null>(null);
  // ---- Panel del motor (L5) ----
  const [panelOpen, setPanelOpen] = useState(false);
  const [engineInfo, setEngineInfo] = useState<EngineStatusPayload | null>(null);
  const [detection, setDetection] = useState<Detection | null>(null);
  const [available, setAvailable] = useState<BackendsAvailable | null>(null);
  const [loadingDetection, setLoadingDetection] = useState(false);
  const [pendingDownload, setPendingDownload] = useState<string | null>(null);
  const [consent, setConsent] = useState(false);
  const [downloadBusy, setDownloadBusy] = useState(false);
  const [downloadError, setDownloadError] = useState<string | null>(null);
  const [downloadInfo, setDownloadInfo] = useState<string | null>(null);
  const [testing, setTesting] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<{
    backend: string;
    ok: boolean;
    output: string;
    keys: string[];
  } | null>(null);
  const [restarting, setRestarting] = useState(false);
  const [removingPlugin, setRemovingPlugin] = useState<string | null>(null);
  const [confirmRemove, setConfirmRemove] = useState<string | null>(null);
  /** Muestreo (D-L11): vacío = automático. */
  const [sampling, setSampling] = useState<LlamaSampling>(() => loadSampling());
  /** `/props` del modelo activo, para enseñar muestreo/contexto efectivos. */
  const [modelPropsRaw, setModelPropsRaw] = useState<LlamaModelProps | null>(null);

  // ---- Flags de arranque (F8) ----
  /** Vacío = lo decide el server. Se aplican **solo al reiniciar**. */
  const [flags, setFlags] = useState<LlamaFlags>(() => loadFlags());
  const flagsRef = useRef(flags);
  /** F10: ficha de la sesión, drawer derecho con el mismo ancho persistido que en Pi. */
  const [infoOpen, setInfoOpen] = useState(false);
  const [infoWidth, setInfoWidth] = useState(() => loadInfoWidth());
  /** F11: modelo pendiente de confirmar y modelo que se está borrando. */
  const [confirmRemoveModel, setConfirmRemoveModel] = useState<string | null>(null);
  const [removingModel, setRemovingModel] = useState<string | null>(null);

  // ---- Herramientas y permisos (L6) ----
  /** Escritura permitida en este proyecto (recordada en `config.json`). */
  const [permissionWrite, setPermissionWrite] = useState(false);
  const permissionWriteRef = useRef(false);
  const [permissionReq, setPermissionReq] = useState<PermissionRequest | null>(null);
  /** Resolución pendiente del diálogo de permiso (promesa del bucle de herramientas). */
  const permissionResolveRef = useRef<((granted: boolean, remember: boolean) => void) | null>(null);

  /** Texto del usuario y acumulado del asistente del turno en curso (para el JSONL). */
  const turnRef = useRef<{ userText: string; userAt: number; text: string; thinking: string } | null>(
    null,
  );
  /**
   * Razonamiento del modelo (`chat_template_kwargs.enable_thinking`). Medido en
   * `b12521` con el 4B: activado, una pregunta trivial gastó **2100 caracteres y
   * 26,8 s** antes del texto; apagado respondió en **0,2 s**. Por eso se puede
   * desactivar, y por eso **no** se manda `max_tokens`: si el presupuesto se lo come
   * el razonamiento, el turno acaba en `finish_reason: length` **sin texto** (era el
   * síntoma «termina de razonar pero no muestra la respuesta»).
   */
  const [thinkingOn, setThinkingOn] = useState(true);

  const streamMsgIdRef = useRef<string | null>(null);
  const textBufRef = useRef("");
  const thinkingBufRef = useRef("");
  const flushTimerRef = useRef<number | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const watchAbortRef = useRef<AbortController | null>(null);
  const userCountRef = useRef(0);
  const assistantCountRef = useRef(0);

  useEffect(() => {
    applyFont(loadFont());
  }, []);

  useEffect(() => {
    if (!inTauri()) return;

    let unlisten: (() => void) | undefined;
    let closed = false;
    void listen<{ stream: string; line: string }>("llama://log", (event) => {
      const payload = event.payload;
      setLastLog(`${payload.stream}: ${payload.line}`);
    }).then((fn) => {
      // Si el shell se desmontó mientras se suscribía, cerrar ya la escucha
      // (mismo patrón que `useDragDropAttachments`; `listen` es asíncrono y el
      // cleanup podía correr antes de que la promesa resolviera).
      if (closed) fn();
      else unlisten = fn;
    });

    return () => {
      closed = true;
      unlisten?.();
    };
  }, []);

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
          ? {
              ...m,
              text: m.text + text,
              thinking: (m.thinking ?? "") + thinking,
              streaming: true,
            }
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
      {
        kind: "text",
        id,
        role: "assistant",
        text: "",
        thinking: "",
        at: Date.now(),
        streaming: true,
      },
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
      prev.map((m) =>
        m.kind === "text" && m.id === id ? { ...m, streaming: false } : m,
      ),
    );
  }, []);

  const startEngine = useCallback(async () => {
    setStatus("starting");

    try {
      // **Siempre `llama_start`**: es idempotente y devuelve la `apiKey`. No vale
      // preguntar antes con `llama_status`, que a propósito **no** expone la clave:
      // el shell se quedaba con `Bearer undefined` y el server respondía
      // `unauthorized: Invalid API Key` (bug real visto en el log tras una recarga).
      // Los flags del panel (F8) van en el invoke: Rust los valida y los escribe.
      const started = await invoke<LlamaServerHandle>("llama_start", {
        flags: flagsRequest(flagsRef.current),
      });

      if (!started) {
        setStatus("error");
        setError("llama_start no devolvió servidor");
        return;
      }

      setHandle(started);
      await health(started);

      const catalog = await listModels(started);
      setModels(catalog);

      const active = catalog.find((m) => m.status === "loaded") ?? catalog[0] ?? null;
      if (active) {
        setActiveModel(active.id);
        const props = await modelProps(started, active.id);
        setModelPropsRaw(props);
        setPropsInfo({
          model: active.id,
          toolSupport: toolSupportFromProps(props),
          loaded: !props.notLoaded,
          contextWindow: contextWindowFromProps(props),
        });
      }

      setStatus("idle");
      // El panel necesita backend/preferido/pid: `llama_status` no expone la clave.
      setEngineInfo(await engineStatus());
    } catch (err) {
      setStatus("error");
      setError(err instanceof Error ? err.message : String(err));
    }
  }, []);

  useEffect(() => {
    void startEngine();
  }, [startEngine]);


  useEffect(() => {
    if (!handle) return;

    const controller = new AbortController();
    watchAbortRef.current = controller;

    void watchModels(
      handle,
      {
        onEvent: (event: LlamaEvent) => {
          setModels((prev) => {
            const mapped = prev.map((model) => applyEventToModel(model, event));

            if (event.model && !mapped.some((model) => model.id === event.model)) {
              return [
                ...mapped,
                {
                  id: event.model,
                  status: event.status,
                  source: event.source,
                  architecture: event.architecture,
                  context_length: event.context_length,
                  can_remove: event.can_remove,
                },
              ];
            }

            if (!event.model && event.status) {
              return mapped.map((model) => ({ ...model, status: event.status }));
            }

            return mapped;
          });
        },
        onError: (err) => {
          setError(err instanceof Error ? err.message : String(err));
        },
      },
      controller.signal,
    );

    return () => {
      controller.abort();
      watchAbortRef.current = null;
    };
  }, [handle]);

  // ---- Sesiones (L4): home, proyecto y listado ----
  useEffect(() => {
    if (!inTauri()) return;
    void (async () => {
      try {
        const info = await invoke<{ home: string }>("llama_home");
        setHome(info.home);
        const stored = localStorage.getItem("pi-harness:llamaWorkspace");
        setWorkspace(stored && stored.trim() ? stored : info.home);
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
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
        setError(err instanceof Error ? err.message : String(err));
      }
    },
    [workspace],
  );

  useEffect(() => {
    if (!workspace) return;
    try {
      localStorage.setItem("pi-harness:llamaWorkspace", workspace);
    } catch {
      // sin persistencia: el proyecto se queda solo en memoria
    }
    void refreshSessions(workspace);
  }, [workspace, refreshSessions]);

  /**
   * Guarda en el JSONL el turno recién terminado (usuario + asistente).
   *
   * El `turnRef` se vacía **antes** del primer `await` a propósito: así el doble
   * disparo (`finish_reason` y `onDone`) no escribe la conversación dos veces.
   */
  /**
   * Guarda en el JSONL las entradas de un turno (usuario y asistentes, con sus
   * razonamientos). El `turnRef` ya no se usa: el bucle de herramientas puede dejar
   * **varios** mensajes del asistente en un mismo turno.
   *
   * Limitación conocida de L6: las llamadas y resultados de herramientas **no** se
   * escriben en el JSONL (el hilo reabierto muestra texto y razonamiento).
   */
  const persistEntries = useCallback(
    async (entries: LlamaSessionEntryInput[]) => {
      const useful = entries.filter((entry) => entry.text.trim() || entry.thinking?.trim());
      if (useful.length === 0 || !inTauri()) return;

      try {
        let path = sessionPathRef.current;
        if (!path) {
          if (!workspace) return;
          const created = await createSession(workspace, activeModel);
          path = created.path;
          sessionPathRef.current = path;
          setSessionPath(path);
        }
        await appendMessages(path, useful, activeModel);
        await refreshSessions();
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      }
    },
    [activeModel, refreshSessions, workspace],
  );

  // Permiso de escritura del proyecto (se recarga al cambiar de proyecto).
  useEffect(() => {
    if (!workspace || !inTauri()) return;
    permissionWriteRef.current = false;
    void (async () => {
      try {
        const permissions = await invoke<{ write: boolean }>("llama_permissions", { workspace });
        permissionWriteRef.current = permissions.write;
        setPermissionWrite(permissions.write);
      } catch {
        // Sin config legible: se empieza sin permiso de escritura (lo seguro).
      }
    })();
  }, [workspace]);

  const answerPermission = useCallback((granted: boolean, remember: boolean) => {
    permissionResolveRef.current?.(granted, remember);
  }, []);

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
    turnRef.current = null;
    sessionPathRef.current = null;
    userCountRef.current = 0;
    assistantCountRef.current = 0;
    setSessionPath(null);
    setMessages([]);
    setStats(null);
    setBusy(false);
    setStatus("idle");
  }, []);

  const openSessionFile = useCallback(async (info: LlamaSessionInfo) => {
    if (!inTauri()) return;
    try {
      newSession();
      const opened = await openSession(info.path);
      setMessages(uiMessagesFromSession(opened.messages));
      sessionPathRef.current = opened.path;
      setSessionPath(opened.path);
      setPinRequest((n) => n + 1);
      userCountRef.current = opened.messages.filter((m) => m.role === "user").length;
      assistantCountRef.current = opened.messages.filter((m) => m.role === "assistant").length;
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [newSession]);

  const pickWorkspace = useCallback(async () => {
    try {
      const dir = await pickFolder(workspace || home || undefined);
      if (!dir || dir === workspace) return;
      // Cambiar de proyecto cierra el hilo abierto: las sesiones son del proyecto.
      setWorkspace(dir);
      newSession();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [home, newSession, workspace]);

  const exportCurrent = useCallback(
    async (format: "md" | "json") => {
      if (messages.length === 0) return;
      const meta = { model: activeModel, sessionId: sessionPath, cwd: workspace };
      const contents =
        format === "md" ? exportMarkdown(messages, meta) : exportJson(messages, meta);
      try {
        await saveText(suggestedFileName(format), contents);
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      }
    },
    [activeModel, messages, sessionPath, workspace],
  );

  // ---- Panel del motor (L5): detección, PROBAR y descargas ----
  const loadDetection = useCallback(async (force = false) => {
    if (!inTauri()) return;
    setLoadingDetection(true);
    try {
      const [live, plugins] = await Promise.all([detectEngine(force), backendsAvailable()]);
      setDetection(live);
      setAvailable(plugins);
      setEngineInfo(await engineStatus());
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoadingDetection(false);
    }
  }, []);

  // Detección en segundo plano al montar: el panel se abre con datos ya listos y el
  // caché de `config.json` evita un `dlopen` en el primer render (D-L36).
  useEffect(() => {
    void loadDetection();
  }, [loadDetection]);

  const doTest = useCallback(async (backend: string) => {
    setTesting(backend);
    setTestResult(null);
    try {
      const result = await testBackend(backend);
      setTestResult({
        backend: result.backend,
        ok: result.ok,
        output: result.output,
        keys: result.preferenceKeys ?? [],
      });
      // PROBAR puede escribir la preferencia: se refresca el estado del motor y la
      // detección (el plugin recién validado cambia el veredicto de «falta descargar»).
      setEngineInfo(await engineStatus());
      setDetection(await detectEngine(true));
    } catch (err) {
      setTestResult({
        backend,
        ok: false,
        output: err instanceof Error ? err.message : String(err),
        keys: [],
      });
    } finally {
      setTesting(null);
    }
  }, []);

  const doDownload = useCallback(
    async (backend: string) => {
      setDownloadBusy(true);
      setDownloadError(null);
      setDownloadInfo(null);
      try {
        const result = await downloadBackend(backend, true);
        setDownloadInfo(
          [
            result.skipped ? "ya estaba descargado (sello válido)" : "descargado y verificado",
            `backend: ${result.backend} · release ${result.version}`,
            result.assetName ? `asset: ${result.assetName}` : "",
            result.sizeMB != null ? `tamaño: ${result.sizeMB.toFixed(1)} MB` : "",
            result.freeMB != null ? `libre antes: ${result.freeMB.toFixed(0)} MB` : "",
            result.sha256 ? `sha256: ${result.sha256}` : "",
            result.verified ? "hash verificado contra el digest de la release" : "",
            result.pluginPath ? `ruta: ${result.pluginPath}` : "",
            "pulsa REINICIAR para usar el backend nuevo",
          ]
            .filter(Boolean)
            .join("\n"),
        );
        setPendingDownload(null);
        setConsent(false);
        await loadDetection(true);
      } catch (err) {
        setDownloadError(err instanceof Error ? err.message : String(err));
      } finally {
        setDownloadBusy(false);
      }
    },
    [loadDetection],
  );

  const toggleOverride = useCallback(
    async (gpuKey: string, value: string | null) => {
      try {
        const result = await setOverride(gpuKey, value);
        setEngineInfo((prev) => (prev ? { ...prev, overrides: result.overrides } : prev));
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      }
    },
    [],
  );

  const doRemovePlugin = useCallback(
    async (backend: string) => {
      setRemovingPlugin(backend);
      try {
        const result = await removePlugin(backend, true);
        setDownloadInfo(
          result.removed
            ? `plugin ${result.backend} borrado de ${result.dir}`
            : `el plugin ${result.backend} ya no estaba`,
        );
        setConfirmRemove(null);
        await loadDetection(true);
      } catch (err) {
        setDownloadError(err instanceof Error ? err.message : String(err));
      } finally {
        setRemovingPlugin(null);
      }
    },
    [loadDetection],
  );

  const doRestart = useCallback(async () => {
    setRestarting(true);
    try {
      await invoke("llama_stop");
      setHandle(null);
      await startEngine();
      await loadDetection(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setRestarting(false);
    }
  }, [loadDetection, startEngine]);

  /** Escribe y persiste los flags del panel (F8). Rust los valida al arrancar. */
  const changeFlags = useCallback((next: LlamaFlags) => {
    setFlags(next);
    flagsRef.current = next;
    saveFlags(next);
  }, []);

  /**
   * F11: borra un modelo de la caché. La confirmación es obligatoria: `DELETE
   * /models?model=<id>` borra el snapshot de `~/.cache/huggingface/hub` (medido:
   * 278 MB) y suelta el modelo si estaba cargado. El botón solo se ofrece con
   * `can_remove`, porque una entrada de `models dir` responde 500 «not removable».
   */
  const doRemoveModel = useCallback(
    async (model: string) => {
      if (!handle) return;

      setConfirmRemoveModel(null);
      setRemovingModel(model);

      try {
        const result = await deleteModel(handle, model);
        if (!result.success) throw new Error(`el server dijo ${JSON.stringify(result)}`);

        setModels((prev) => prev.filter((entry) => entry.id !== model));
        if (activeModel === model) {
          setActiveModel(null);
          setModelPropsRaw(null);
          setPropsInfo({ model, toolSupport: false, loaded: false, contextWindow: null });
        }
        setDownloadInfo(`borrado ${model} de la caché de Hugging Face`);
        setStatus("idle");
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
        // El server puede haber soltado el modelo y no borrarlo: se relée el catálogo.
        try {
          setModels(await listModels(handle));
        } catch {
          // sin respuesta: se queda la última lista conocida
        }
        setStatus("error");
      } finally {
        setRemovingModel(null);
      }
    },
    [activeModel, handle],
  );

  const refreshProps = useCallback(
    async (model: string) => {
      if (!handle) return;
      try {
        const props = await modelProps(handle, model);
        setModelPropsRaw(props);
        setPropsInfo({
          model,
          toolSupport: toolSupportFromProps(props),
          loaded: !props.notLoaded,
          contextWindow: contextWindowFromProps(props),
        });
      } catch (err) {
        setPropsInfo({
          model,
          toolSupport: false,
          loaded: false,
          contextWindow: null,
        });
        setError(err instanceof Error ? err.message : String(err));
      }
    },
    [handle],
  );

  const refreshCatalog = useCallback(async () => {
    if (busy) return;

    // Sin `handle` no hay a quién preguntar (el arranque falló o aún no terminó):
    // REFRESCAR vuelve a intentar levantar el motor en vez de quedarse bloqueado.
    if (!handle) {
      await startEngine();
      return;
    }

    setBusy(true);
    setStatus("busy");

    try {
      const catalog = await listModels(handle);
      setModels(catalog);

      const active = catalog.find((model) => model.status === "loaded") ?? catalog[0] ?? null;
      if (active) {
        setActiveModel(active.id);
        await refreshProps(active.id);
      } else {
        setActiveModel(null);
        setPropsInfo(null);
      }

      setStatus("idle");
    } catch (err) {
      setStatus("error");
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }, [busy, handle, refreshProps, startEngine]);

  const chooseModel = useCallback(
    async (modelId: string) => {
      if (!handle || busy) return;

      setActiveModel(modelId);
      setBusy(true);
      setStatus("busy");

      try {
        const loaded = await loadModelApi(handle, modelId);
        setModels((prev) =>
          prev.map((model) =>
            model.id === modelId
              ? {
                  ...model,
                  id: loaded.model,
                  status: loaded.status,
                  source: loaded.source,
                  architecture: loaded.architecture,
                  context_length: loaded.context_length,
                  can_remove: loaded.can_remove,
                }
              : model,
          ),
        );
        await refreshProps(modelId);
        setStatus("idle");
      } catch (err) {
        setStatus("error");
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setBusy(false);
      }
    },
    [busy, handle, refreshProps],
  );

  /** Suelta un modelo concreto (el botón SOLTAR del catálogo del panel, F11). */
  const doUnloadModel = useCallback(
    async (model: string) => {
      if (!handle || !model || busy) return;

      setBusy(true);
      setStatus("busy");

      try {
        const unloaded = await unloadModelApi(handle, model);
        setModels((prev) =>
          prev.map((entry) =>
            entry.id === model ? { ...entry, status: unloaded.status } : entry,
          ),
        );
        if (activeModel === model) {
          setModelPropsRaw(null);
          setPropsInfo({ model, toolSupport: false, loaded: false, contextWindow: null });
        }
        setStatus("idle");
      } catch (err) {
        setStatus("error");
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setBusy(false);
      }
    },
    [activeModel, busy, handle],
  );

  const unloadActive = useCallback(() => void doUnloadModel(activeModel ?? ""), [activeModel, doUnloadModel]);

  const sendPrompt = useCallback(async () => {
    const text = prompt.trim();
    if (!text || !handle || !activeModel || busy) return;

    const toolsEnabled = Boolean(propsInfo?.toolSupport);

    const history: ChatMessage[] = messages
      .filter((m) => m.kind === "text")
      .map((m) =>
        m.role === "assistant"
          ? ({ role: "assistant", content: m.text } as ChatMessage)
          : ({ role: "user", content: m.text } as ChatMessage),
      );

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

    const conversation: ChatMessage[] = [
      { role: "system", content: SYSTEM_PROMPT },
      ...history,
      { role: "user", content: text },
    ];

    const entries: LlamaSessionEntryInput[] = [
      { role: "user", text, at: userMessage.at ?? Date.now() },
    ];

    /** Un turno del modelo. Devuelve lo generado y las herramientas que pide. */
    const runAssistantTurn = async () => {
      streamMsgIdRef.current = null;
      textBufRef.current = "";
      thinkingBufRef.current = "";

      const accumulator = createToolCallAccumulator();
      let collected = "";
      let collectedThinking = "";
      let finish: string | null = null;

      const updateStats = (usage?: LlamaUsage, timings?: LlamaTimings) => {
        const model = models.find((m) => m.id === activeModel);
        setStats(
          statsFromTurnForUi({
            model: activeModel,
            usage,
            timings,
            // D-L12: el efectivo de `/props` manda; el del catálogo es el del GGUF.
            contextWindow: propsInfo?.contextWindow ?? model?.context_length ?? 0,
            userMessages: userCountRef.current,
            assistantMessages: assistantCountRef.current,
          }),
        );
      };

      await streamChat(
        handle,
        {
          model: activeModel,
          messages: conversation,
          tools: toolsEnabled ? TOOL_DEFS : undefined,
          tool_choice: toolsEnabled ? "auto" : undefined,
          stream: true,
          // D-L11: solo se manda lo que el usuario haya escrito (vacío = automático).
          ...samplingRequest(sampling),
          chat_template_kwargs: { enable_thinking: thinkingOn },
          stream_options: { include_usage: true },
        },
        {
          onChunk: (chunk) => {
            ensureAssistant();
            const delta = deltaFromChunk(chunk);
            if (delta) {
              pushDelta(delta.field, delta.value);
              if (delta.field === "text") collected += delta.value;
              else collectedThinking += delta.value;
            }
            accumulator.push(chunk);
            if (chunk.usage || chunk.timings) updateStats(chunk.usage, chunk.timings);

            const reason = finishReasonFromChunk(chunk);
            if (reason) {
              finish = reason;
              flushStream();
              closeStreamingMessage();
            }
          },
          onDone: () => {
            flushStream();
            closeStreamingMessage();
          },
          onError: (err) => {
            flushStream();
            closeStreamingMessage();
            setMessages((prev) => [
              ...prev,
              errorUiMessage(err instanceof Error ? err.message : String(err)),
            ]);
          },
        },
        controller.signal,
      );

      return { text: collected, thinking: collectedThinking, calls: accumulator.list(), finish };
    };

    /** Pide permiso de una herramienta y lo resuelve con el diálogo. */
    const askPermission = (request: {
      name: string;
      args: Record<string, unknown>;
      rememberable: boolean;
    }) =>
      new Promise<{ granted: boolean; remember: boolean }>((resolve) => {
        permissionResolveRef.current = (granted, remember) => {
          permissionResolveRef.current = null;
          setPermissionReq(null);
          resolve({ granted, remember });
        };
        setPermissionReq({ ...request, workspace });
      });

    try {
      // Bucle modelo → herramienta → modelo. Tope de pasos para que un modelo que se
      // obceca con la misma herramienta no deje la app girando.
      for (let step = 0; step < MAX_TOOL_STEPS; step += 1) {
        if (controller.signal.aborted) break;

        const turn = await runAssistantTurn();
        entries.push({
          role: "assistant",
          text: turn.text,
          thinking: turn.thinking.trim() ? turn.thinking : undefined,
          at: Date.now(),
        });

        if (turn.finish === "length" && !turn.text.trim()) {
          setMessages((prev) => [
            ...prev,
            {
              kind: "text",
              id: newId(),
              role: "assistant",
              text:
                "Turno cortado por límite de tokens (`finish_reason: length`): el razonamiento consumió el presupuesto. Prueba con RAZONAR: NO o con un modelo/contexto mayor.",
              at: Date.now(),
            },
          ]);
        }

        if (!turn.calls.length || controller.signal.aborted) break;

        conversation.push({ role: "assistant", content: turn.text, tool_calls: turn.calls });

        for (const call of turn.calls) {
          const name = call.function.name;
          const toolId = call.id || newId();
          const { args, error } = parseArguments(call.function.arguments);

          setMessages((prev) => [
            ...prev,
            {
              kind: "tool",
              id: toolId,
              toolId,
              name,
              args: error ? call.function.arguments : args,
              status: error ? "error" : "running",
              result: error ? `Error: ${error}` : undefined,
              at: Date.now(),
            },
          ]);

          if (error) {
            conversation.push({
              role: "tool",
              tool_call_id: toolId,
              content: `Error: ${error}`,
            });
            continue;
          }

          let outcome: ToolOutcome;
          if (needsPermission(name, permissionWrite)) {
            const answer = await askPermission({
              name,
              args,
              rememberable: canRemember(name),
            });
            if (!answer.granted) {
              outcome = { ok: false, output: "permiso denegado por el usuario" };
            } else {
              if (answer.remember && canRemember(name)) {
                permissionWriteRef.current = true;
                setPermissionWrite(true);
                void invoke("llama_permission_set", { workspace, write: true }).catch(() => {});
              }
              outcome = await runTool(name, args, workspace);
            }
          } else {
            outcome = await runTool(name, args, workspace);
          }

          const resultText = toolResultText(outcome);
          setMessages((prev) =>
            prev.map((m) =>
              m.kind === "tool" && m.toolId === toolId
                ? { ...m, status: outcome.ok ? "done" : "error", result: resultText }
                : m,
            ),
          );
          conversation.push({ role: "tool", tool_call_id: toolId, content: resultText });
        }
      }

      await persistEntries(entries);
      setBusy(false);
      setStatus("idle");
      abortRef.current = null;
    } catch (err) {
      if (!controller.signal.aborted) {
        flushStream();
        closeStreamingMessage();
        setMessages((prev) => [
          ...prev,
          errorUiMessage(err instanceof Error ? err.message : String(err)),
        ]);
        setStatus("error");
      }
      await persistEntries(entries);
      setBusy(false);
      abortRef.current = null;
    }
  }, [
    activeModel,
    busy,
    closeStreamingMessage,
    ensureAssistant,
    flushStream,
    handle,
    messages,
    models,
    permissionWrite,
    persistEntries,
    prompt,
    propsInfo,
    pushDelta,
    sampling,
    thinkingOn,
    workspace,
  ]);


  /**
   * STOP: aborta el stream y el bucle. Lo generado hasta ahora lo persiste el propio
   * `sendPrompt` (al salir del bucle con la señal abortada), así que aquí solo se
   * cierra la UI.
   */
  const stopGeneration = useCallback(() => {
    abortRef.current?.abort();
    // Si había un permiso abierto, se deniega: el bucle no debe quedarse esperando.
    permissionResolveRef.current?.(false, false);
    permissionResolveRef.current = null;
    setPermissionReq(null);
    flushStream();
    closeStreamingMessage();
    setBusy(false);
    setStatus("idle");
  }, [closeStreamingMessage, flushStream]);

  const switchEngine = useCallback(
    (next: Engine) => {
      void (async () => {
        setSwitching(true);
        try {
          // Tope de espera: si Rust no responde, la app **debe** recargar igualmente.
          // (Antes, con el arranque bloqueado, este `await` dejaba el conmutador
          // deshabilitado para siempre y no se podía volver a pi ni a opencode.)
          await Promise.race([
            invoke("llama_stop"),
            new Promise((resolve) => window.setTimeout(resolve, 5000)),
          ]);
        } catch {
          // Sin Tauri o sin motor llama.cpp todavía: se recarga igual.
        }
        saveEngine(next);
        window.location.reload();
      })();
    },
    [],
  );

  const modelItems = models.map((model) => ({
    key: model.id,
    label: model.id,
    hint: <span className="font-mono text-[0.6875rem] text-zinc-500">{statusLabel(model.status)}</span>,
    tooltip: (
      <div className="font-mono text-[0.6875rem] leading-relaxed text-zinc-400">
        <div className="text-zinc-200">{model.id}</div>
        <div>estado: {statusLabel(model.status)}</div>
        {model.source && <div>origen: {model.source}</div>}
        {model.architecture && <div>arquitectura: {model.architecture}</div>}
        {model.context_length != null && <div>contexto: {model.context_length}</div>}
        {model.can_remove != null && <div>se puede soltar: {model.can_remove ? "sí" : "no"}</div>}
      </div>
    ),
  }));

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
        status={status}
        version={handle?.version ?? null}
        backend={handle?.backend ?? null}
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

      {/* El sidebar es `absolute` y no ocupa layout: su ancho se reserva como padding
          de esta columna (misma regla que en Pi y opencode). */}
      <div
        className="flex h-full flex-col"
        style={{ paddingLeft: `min(${sidebarWidth}px, 40vw)` }}
      >
        {/* D-L17: cabecera compartida con chip del motor. Sin paneles (este motor no
            tiene archivos/cambios/terminal), así que solo se le pasan los datos. */}
        <SessionHeader
          sessionName={
            sessions.find((session) => session.path === sessionPath)?.firstMessage
              ? sessionTitle(sessions.find((session) => session.path === sessionPath)!)
              : "sesión nueva"
          }
          modelKey={activeModel}
          projectPath={workspace}
          home={home}
          chip={
            <span
              className="flex shrink-0 items-center gap-1.5 rounded border border-zinc-800 bg-zinc-900/60 px-1.5 py-0.5 font-mono text-[0.625rem] text-zinc-400"
              title={`motor: llama.cpp · backend: ${handle?.backend ?? "—"} · ${models.length} modelo(s) en el catálogo`}
            >
              <span
                className={`inline-block h-1.5 w-1.5 rounded-full ${
                  status === "busy"
                    ? "bg-amber-400 animate-pulse"
                    : status === "idle"
                      ? "bg-emerald-500"
                      : status === "error"
                        ? "bg-red-500"
                        : "bg-zinc-600 animate-pulse"
                }`}
              />
              llama.cpp · {handle?.backend ?? "—"}
            </span>
          }
        />

        <div className="shrink-0 border-b border-zinc-800 px-4 py-3">
          <div className={`mx-auto flex w-full flex-col gap-2 ${READ_COLUMN}`}>
            <div className="flex flex-wrap items-center gap-2 font-mono text-[0.6875rem] text-zinc-500">
            <span>backend: {handle?.backend ?? "—"}</span>
            <span className="text-zinc-700">·</span>
            <span>{handle?.version ?? "sin versión"}</span>
            <span className="text-zinc-700">·</span>
            <span className={status === "busy" ? "text-amber-500" : status === "error" ? "text-red-400" : "text-emerald-500"}>
              {status.toUpperCase()}
            </span>
            <span className="text-zinc-700">·</span>
            <span>
              modelo: {modelKeyForUi(models.find((m) => m.id === activeModel) ?? null) ?? "—"}
            </span>
            <span className="text-zinc-700">·</span>
            <span>catálogo: {models.length}</span>
            <span className="text-zinc-700">·</span>
            <span>
              props: {propsInfo ? (propsInfo.loaded ? "cargado" : "no cargado") : "—"}
            </span>
            <span className="text-zinc-700">·</span>
            <span title="Se detecta en /props (chat_template con tool_call/tool_calls)">
              tools: {propsInfo ? (propsInfo.toolSupport ? "sí" : "no (modelo sin soporte)") : "—"}
            </span>
            <span className="text-zinc-700">·</span>
            <span title="Permiso de escritura recordado para este proyecto (config.json)">
              escribir: {permissionWrite ? "permitido" : "pregunta"}
            </span>
            <span className="text-zinc-700">·</span>
            <span title="Campos de muestreo forzados en el panel del motor (vacío = automático)">
              muestreo: {samplingActive(sampling) > 0 ? `${samplingActive(sampling)} campo(s)` : "automático"}
            </span>
            <span className="text-zinc-700">·</span>
            <span title="Flags de arranque escritos en el panel: se aplican al reiniciar el motor">
              arranque: {flagsSummary(flags) ?? "automático"}
            </span>
          </div>

          {error && (
            <div className="font-mono text-[0.6875rem] text-red-400">{error}</div>
          )}
          {handle?.modelsDir && (
            <div className="font-mono text-[0.6875rem] text-zinc-600">
              modelos dir: {handle.modelsDir}
            </div>
          )}
          {lastLog && (
            <div className="font-mono text-[0.6875rem] text-zinc-600">{lastLog}</div>
          )}
        </div>
      </div>

      {/* F10: el chat vive en un contenedor `relative`, así la ficha se superpone
          solo al hilo y no tapa el compositor (misma regla que en Pi). */}
      <div className="relative flex min-h-0 flex-1">
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          <Chat
            messages={messages}
            busy={busy}
            status={status}
            pinRequest={pinRequest}
            assistantLabel="LLAMA"
            error={error}
          />
        </div>

        <SessionInfoPanel
          open={infoOpen}
          onClose={() => setInfoOpen(false)}
          session={sessions.find((session) => session.path === sessionPath) ?? null}
          sessionId={sessions.find((session) => session.path === sessionPath)?.id ?? null}
          sessionFile={sessionPath}
          workspace={workspace}
          model={activeModel}
          modelKey={activeModel}
          thinkingLevel={thinkingOn ? "sí (enable_thinking)" : "no"}
          stats={stats}
          status={status}
          width={infoWidth}
          onWidthChange={(width) => {
            setInfoWidth(width);
            saveInfoWidth(width);
          }}
        />
      </div>

      <div className="shrink-0 border-t border-zinc-800 px-4 py-3">
        <div className={`mx-auto flex w-full flex-col gap-2 ${READ_COLUMN}`}>
          <Dropdown
            items={modelItems}
            value={activeModel}
            prefix="modelo: "
            placeholder="sin modelo"
            title="Seleccionar modelo GGUF del catálogo"
            disabled={busy || !handle}
            onChange={(key) => void chooseModel(key)}
            searchable
            searchPlaceholder="buscar modelo…"
          />

          <div className="flex flex-wrap items-center gap-2 font-mono text-[0.6875rem]">
            <button
              type="button"
              onClick={() => setInfoOpen((value) => !value)}
              title="Ficha de la sesión (fichero, modelo, turnos, tokens y contexto)"
              className={`flex items-center gap-1 rounded border px-2 py-1 transition ${
                infoOpen
                  ? "border-amber-700/60 bg-amber-950/35 text-amber-300"
                  : "border-zinc-800 bg-zinc-900 text-zinc-300 hover:border-zinc-700"
              }`}
            >
              <PanelRight size={11} />
              FICHA
            </button>
            <button
              type="button"
              onClick={() => setPanelOpen((value) => !value)}
              title="Panel del motor: GPU detectada, backends, PROBAR y descarga de plugins"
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
              onClick={() => void refreshCatalog()}
              disabled={busy}
              title={handle ? "Volver a leer /models" : "Reintentar el arranque del motor"}
              className="rounded border border-zinc-800 bg-zinc-900 px-2 py-1 text-zinc-300 transition hover:border-zinc-700 disabled:cursor-not-allowed disabled:opacity-50"
            >
              REFRESCAR
            </button>
            <button
              type="button"
              onClick={() => activeModel && void chooseModel(activeModel)}
              disabled={!handle || !activeModel || busy}
              className="rounded border border-zinc-800 bg-zinc-900 px-2 py-1 text-zinc-300 transition hover:border-zinc-700 disabled:cursor-not-allowed disabled:opacity-50"
            >
              CARGAR
            </button>
            <button
              type="button"
              onClick={() => void unloadActive()}
              disabled={!handle || !activeModel || busy}
              className="rounded border border-zinc-800 bg-zinc-900 px-2 py-1 text-zinc-300 transition hover:border-zinc-700 disabled:cursor-not-allowed disabled:opacity-50"
            >
              SOLTAR
            </button>
            <button
              type="button"
              onClick={() => setThinkingOn((value) => !value)}
              title="Razonamiento del modelo (chat_template_kwargs.enable_thinking). Apagado responde mucho antes y gasta menos tokens."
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
              disabled={!handle || !activeModel || busy || !prompt.trim()}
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
            placeholder="Escribe para llama.cpp…"
            className="w-full resize-none rounded border border-zinc-800 bg-zinc-900 px-3 py-2 text-sm leading-relaxed text-zinc-200 outline-none transition focus:border-amber-600/60"
          />

            <SessionStats stats={stats} busy={busy} />
          </div>
        </div>
      </div>

      <PermissionDialog request={permissionReq} onAnswer={answerPermission} />

      <ConfirmDialog
        open={confirmRemove !== null}
        title="Borrar el plugin del backend"
        message={
          <span className="font-mono text-[0.6875rem] leading-relaxed">
            Se borrará el plugin <b>{confirmRemove}</b> del data dir
            (<code>{handle?.pluginDir ?? "~/.local/share/pi-harness/llama"}</code>). Se puede
            volver a descargar desde este panel. La base del paquete no se toca.
          </span>
        }
        actions={[
          {
            label: "BORRAR",
            tone: "danger",
            onClick: () => {
              if (confirmRemove) void doRemovePlugin(confirmRemove);
            },
          },
        ]}
        onCancel={() => setConfirmRemove(null)}
      />

      {/* F11: el borrado toca la caché de Hugging Face, así que exige confirmación. */}
      <ConfirmDialog
        open={confirmRemoveModel !== null}
        title="Borrar el modelo de la caché"
        message={
          <span className="font-mono text-[0.6875rem] leading-relaxed">
            Se borrará <b>{confirmRemoveModel}</b> de la caché de Hugging Face
            (<code>~/.cache/huggingface/hub</code>). Si está cargado, el server lo suelta
            primero. El fichero no se recupera: habría que volver a descargarlo.
          </span>
        }
        actions={[
          {
            label: "BORRAR",
            tone: "danger",
            onClick: () => {
              if (confirmRemoveModel) void doRemoveModel(confirmRemoveModel);
            },
          },
        ]}
        onCancel={() => setConfirmRemoveModel(null)}
      />

      <EnginePanel
        open={panelOpen}
        onClose={() => setPanelOpen(false)}
        status={status}
        version={handle?.version ?? engineInfo?.version ?? null}
        backend={handle?.backend ?? engineInfo?.backend ?? null}
        preferredBackend={engineInfo?.preferredBackend ?? null}
        backendPreferences={engineInfo?.backendPreferences ?? {}}
        overrides={engineInfo?.overrides ?? {}}
        onToggleOverride={(gpuKey, value) => void toggleOverride(gpuKey, value)}
        onAskRemovePlugin={(backend) => setConfirmRemove(backend)}
        removingPlugin={removingPlugin}
        sampling={sampling}
        onSamplingChange={(next) => {
          setSampling(next);
          saveSampling(next);
        }}
        modelProps={modelPropsRaw}
        flags={flags}
        onFlagsChange={changeFlags}
        appliedFlags={handle?.flags ?? engineInfo?.flags ?? null}
        ctxEffective={effectiveCtx(modelPropsRaw)}
        activeModel={activeModel}
        onLoadModel={(model) => void chooseModel(model)}
        onUnloadModel={(model) => void doUnloadModel(model)}
        onAskRemoveModel={(model) => setConfirmRemoveModel(model)}
        removingModel={removingModel}
        busy={busy}
        pid={engineInfo?.pid ?? null}
        modelsDir={handle?.modelsDir ?? engineInfo?.modelsDir ?? null}
        pluginDir={handle?.pluginDir ?? engineInfo?.pluginDir ?? null}
        configPath={engineInfo?.configPath ?? null}
        models={models}
        onRestart={() => void doRestart()}
        restarting={restarting}
        detection={detection}
        available={available}
        loadingDetection={loadingDetection}
        onReloadDetection={() => void loadDetection(true)}
        pendingDownload={pendingDownload}
        consent={consent}
        downloadBusy={downloadBusy}
        downloadError={downloadError}
        downloadInfo={downloadInfo}
        onAskDownload={(backend) => {
          setPendingDownload(backend);
          setConsent(false);
          setDownloadError(null);
          setDownloadInfo(null);
        }}
        onConsent={setConsent}
        onConfirmDownload={(backend) => void doDownload(backend)}
        testing={testing}
        testResult={testResult}
        onTest={(backend) => void doTest(backend)}
        handle={handle}
        onRefreshCatalog={() => void refreshCatalog()}
        width={420}
      />
    </div>
  );
}