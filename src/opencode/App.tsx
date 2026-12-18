/**
 * Shell del motor **opencode** (rama `opencode`).
 *
 * Fases hechas: O0b (sidecar + HTTP/SSE) y O1 (proyectos, sesiones y layout).
 * **O2**: render del chat con el adaptador de eventos.
 *
 * Flujo del hilo:
 *   1. al abrir una sesión, `GET /api/session/:id/message` → `toUiMessages()`;
 *   2. la SSE aplica los eventos durables con `applyEvent()`;
 *   3. los deltas (`text/reasoning/tool.input`) se acumulan en un buffer y se
 *      vuelcan al estado cada 100 ms (`flushBuffer`), como hace el shell de Pi;
 *   4. al reconectar la SSE se **resincroniza** desde la API: los deltas son
 *      efímeros y se pierden.
 *
 * Reglas de esta carpeta:
 *   - **No importar** `src/App.tsx`, `src/lib/pi.ts` ni `src/types/pi.ts`.
 *   - Los componentes presentacionales de `src/components/` sí se reutilizan.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { invoke } from "@tauri-apps/api/core";
import { RefreshCw, RotateCcw, Shield, Square } from "lucide-react";
import ConfirmDialog from "../components/ConfirmDialog";
import DragDropOverlay from "../components/DragDropOverlay";
import OptionsMenu from "../components/OptionsMenu";
import SessionHeader from "../components/SessionHeader";
import FilesPanel, { type FilesHandle } from "../components/FilesPanel";
import SettingsDialog from "./SettingsDialog";
import { useDragDropAttachments } from "../hooks/useDragDropAttachments";
import { exportJson, exportMarkdown, suggestedFileName } from "../lib/export";
import { copyToClipboard } from "../utils";
import {
  applyFont,
  loadFont,
  loadInfoWidth,
  loadSidebarWidth,
  saveInfoWidth,
  saveSidebarWidth,
} from "../lib/prefs";
import { readEngine, saveEngine, type Engine } from "../lib/engine";
import { attachmentRefLine, attachmentsFromPaths, filesToOc, markerText } from "../lib/attachments";
import { inTauri, pickFiles, pickFolder, saveText } from "../lib/platform";
import { STREAM_FLUSH_MS } from "../lib/stream";
import type { EngineStatus, SessionStatsPayload, UiAttachment, UiMessage, UiTextMessage } from "../types";
import Chat from "../components/Chat";
import Composer from "./Composer";
import SessionInfoPanel from "./SessionInfoPanel";
import DiffPanel from "./DiffPanel";
import PtyPanel from "./PtyPanel";
import WorktreeDialog from "./WorktreeDialog";
import { isWorktreeOf, readWorktreeBase, saveWorktreeBase } from "./lib/worktree";
import FormDialog from "./FormDialog";
import PermissionDialog from "./PermissionDialog";
import PermissionsPanel from "./PermissionsPanel";
import SessionStats from "../components/SessionStats";
import Sidebar from "./Sidebar";
import { OcClient, waitForServer, type ServerHandle, type ServerInfo } from "./lib/api";
import { fmtCost, shortPath } from "./lib/format";
import {
  DEFAULT_VARIANT,
  defaultModel,
  findModel,
  loadFreeOnly,
  saveFreeOnly,
  visibleModels,
  listModels,
  modelKey as modelRefKey,
  resolveVariant,
  switchModel,
  variantsOf,
  type OcModel,
} from "./lib/models";
import { listAgents, selectableAgents, switchAgent, type OcAgent } from "./lib/agents";
import {
  activeSessions,
  createSession,
  getLocation,
  getSession,
  compactSession,
  estimateTokens,
  getContext,
  listMessages,
  listProjects,
  listSessions,
  sessionLabel,
  sessionModelKey,
  type OcProject,
  type OcSession,
} from "./lib/sessions";
import {
  activateSkill,
  listCommands,
  listSkills,
  paletteItems,
  runCommand,
  type OcCommand,
  type OcSkill,
} from "./lib/commands";
import {
  cancelInboxItem,
  interruptSession,
  runShell,
  sendPrompt,
  type OcDelivery,
} from "./lib/prompt";
import {
  clearRevert,
  commitRevert,
  describeDiffError,
  getDiff,
  stageRevert,
  type OcFileDiff,
} from "./lib/diff";
import {
  cancelForm,
  listSessionForms,
  replyForm,
  type OcForm,
  type OcFormAnswer,
} from "./lib/forms";
import {
  deleteSavedRule,
  listSavedRules,
  listSessionPermissions,
  replyPermission,
  type OcPermissionDecision,
  type OcPermissionRequest,
  type OcSavedRule,
} from "./lib/permissions";
import {
  applyEvent,
  eventPayload,
  flushBuffer,
  isStreamEvent,
  newBuffer,
  pushStreamEvent,
  toUiMessages,
  type StreamBuffer,
} from "./lib/adapters";
import { createDebouncer, listenProcessExit, shouldRefreshModels, subscribe, type OcEvent } from "./lib/events";

const PAGE_SIZE = 30;
const CATALOG_RETRIES = 10;
const CATALOG_RETRY_MS = 1500;

/** Espera `ms` o hasta que `signal` se aborte. */
function delay(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => {
      clearTimeout(timer);
      resolve();
    }, { once: true });
  });
}
const MESSAGE_PAGE = 200;
const DIRECTORY_KEY = "pi-harness:oc-directory";
/** Modelo elegido por proyecto (canal Zen o Go; ver `lib/models.ts`). */
const MODEL_KEY_PREFIX = "pi-harness:oc-model:";
/** Variante («thinking») elegida por proyecto y modelo. */
const VARIANT_KEY_PREFIX = "pi-harness:oc-variant:";

type Phase = "starting" | "ready" | "error";

/**
 * Arranca el servidor. En Tauri lo hace Rust (`oc_start`); en el navegador se
 * usa un servidor ya levantado a mano vía `VITE_OC_URL` + `VITE_OC_PASSWORD`.
 */
async function startServer(): Promise<ServerHandle> {
  if (inTauri()) return invoke<ServerHandle>("oc_start");
  const url = import.meta.env.VITE_OC_URL;
  const password = import.meta.env.VITE_OC_PASSWORD;
  if (url && password) return { url, password, version: "dev" };
  throw new Error(
    "sin Tauri: define VITE_OC_URL y VITE_OC_PASSWORD apuntando a un `opencode serve` en marcha",
  );
}

async function stopServerProcess(): Promise<void> {
  if (!inTauri()) return;
  await invoke("oc_stop");
}

/** Mensaje accionable a partir del enum `OcError` que serializa Rust. */
function describeStartError(error: unknown): string {
  const value = error as Record<string, unknown> | null;
  if (!value || typeof value !== "object" || typeof value.kind !== "string") return String(error);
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
      return `el servidor no anunció su URL en ${String(value.seconds)} s.${value.output ? `\n${String(value.output)}` : ""}`;
    case "exited":
      return `el servidor terminó antes de arrancar (código ${String(value.code)}).${value.output ? `\n${String(value.output)}` : ""}`;
    default:
      return JSON.stringify(value);
  }
}

function readStoredDirectory(): string | null {
  try {
    return localStorage.getItem(DIRECTORY_KEY);
  } catch {
    return null;
  }
}

function readStoredModel(directory: string): string | null {
  try {
    return localStorage.getItem(MODEL_KEY_PREFIX + directory);
  } catch {
    return null;
  }
}

function variantStorageKey(directory: string, modelKey: string): string {
  return `${VARIANT_KEY_PREFIX}${directory}:${modelKey}`;
}

function readStoredVariant(directory: string, modelKey: string): string | null {
  try {
    return localStorage.getItem(variantStorageKey(directory, modelKey));
  } catch {
    return null;
  }
}

function storeVariant(directory: string, modelKey: string, variant: string): void {
  try {
    localStorage.setItem(variantStorageKey(directory, modelKey), variant);
  } catch {
    // sin persistencia
  }
}

function storeModel(directory: string, key: string): void {
  try {
    localStorage.setItem(MODEL_KEY_PREFIX + directory, key);
  } catch {
    // sin persistencia
  }
}

function storeDirectory(directory: string): void {
  try {
    localStorage.setItem(DIRECTORY_KEY, directory);
  } catch {
    // sin persistencia
  }
}

export default function OpenCodeApp() {
  const [phase, setPhase] = useState<Phase>("starting");
  const [handle, setHandle] = useState<ServerHandle | null>(null);
  const [info, setInfo] = useState<ServerInfo | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [home, setHome] = useState<string | null>(null);
  const [directory, setDirectory] = useState<string>(() => readStoredDirectory() ?? "");
  const [projects, setProjects] = useState<OcProject[]>([]);
  const [sessions, setSessions] = useState<OcSession[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [loadingMore, setLoadingMore] = useState(false);
  const [session, setSession] = useState<OcSession | null>(null);
  const [messages, setMessages] = useState<UiMessage[]>([]);
  const [busyIds, setBusyIds] = useState<Set<string>>(new Set());
  const [notice, setNotice] = useState<string | null>(null);
  const [sidebarWidth, setSidebarWidth] = useState(loadSidebarWidth);
  const [pinRequest, setPinRequest] = useState(0);
  const [permissions, setPermissions] = useState<OcPermissionRequest[]>([]);
  const [forms, setForms] = useState<OcForm[]>([]);
  const [formBusy, setFormBusy] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [permissionBusy, setPermissionBusy] = useState(false);
  const [permissionError, setPermissionError] = useState<string | null>(null);
  const [rulesOpen, setRulesOpen] = useState(false);
  const [rules, setRules] = useState<OcSavedRule[]>([]);
  const [rulesLoading, setRulesLoading] = useState(false);
  const [rulesError, setRulesError] = useState<string | null>(null);
  const [delivery, setDelivery] = useState<OcDelivery>("steer");
  const [queued, setQueued] = useState<{ id: string; text: string }[]>([]);
  const [sending, setSending] = useState(false);
  /** Adjuntos del compositor (D-A1): imágenes inline y ficheros por referencia. */
  const [attachments, setAttachments] = useState<UiAttachment[]>([]);
  const [font, setFont] = useState(loadFont);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [searchRequest, setSearchRequest] = useState(0);
  const [infoOpen, setInfoOpen] = useState(false);
  const [infoWidth, setInfoWidth] = useState(loadInfoWidth);
  /** Panel de archivos del workspace (F1 del plan de archivos). */
  const [filesOpen, setFilesOpen] = useState(false);
  const filesRef = useRef<FilesHandle | null>(null);
  const [pendingGuard, setPendingGuard] = useState<
    { run: () => void; label: string; count: number } | null
  >(null);
  const [pendingClose, setPendingClose] = useState<number | null>(null);
  const forceCloseRef = useRef(false);
  const [contextMessages, setContextMessages] = useState<number | null>(null);
  /**
   * Tokens del contexto **activo** (tamaño del último prompt enviado, de
   * `session.step.ended`), no el acumulado de la sesión: `session.tokens` solo
   * crece y hacía que la barra subiera al compactar.
   */
  const [contextTokens, setContextTokens] = useState<number | null>(null);
  const [diffOpen, setDiffOpen] = useState(false);
  const [ptyOpen, setPtyOpen] = useState(false);
  const [worktreeOpen, setWorktreeOpen] = useState(false);
  /** Repo principal cuando el directorio abierto es un worktree (persistido). */
  const [worktreeBase, setWorktreeBase] = useState<string | null>(readWorktreeBase);
  const [diffs, setDiffs] = useState<OcFileDiff[]>([]);
  const [diffLoading, setDiffLoading] = useState(false);
  const [diffError, setDiffError] = useState<string | null>(null);
  const [diffMessageID, setDiffMessageID] = useState<string | null>(null);
  const [revertStaged, setRevertStaged] = useState(false);
  const [revertBusy, setRevertBusy] = useState(false);
  const [commands, setCommands] = useState<OcCommand[]>([]);
  const [skills, setSkills] = useState<OcSkill[]>([]);
  const [models, setModels] = useState<OcModel[]>([]);
  const [agents, setAgents] = useState<OcAgent[]>([]);
  /** Sesiones hijas (subagentes) de la sesión abierta. */
  const [subsessions, setSubsessions] = useState<OcSession[]>([]);
  const [freeOnly, setFreeOnly] = useState(loadFreeOnly);
  /** Contador para recargar modelos tras conectar/desconectar un proveedor. */
  const [modelsRefresh, setModelsRefresh] = useState(0);
  /** Refresco del catálogo en curso (D-R9) y hora del último refresco (D-R13). */
  const [refreshingModels, setRefreshingModels] = useState(false);
  const [lastModelsAt, setLastModelsAt] = useState<number | null>(null);
  const [preferredModel, setPreferredModel] = useState<string | null>(
    () => readStoredModel(readStoredDirectory() ?? ""),
  );
  const [preferredVariant, setPreferredVariant] = useState<string | null>(null);

  const abortRef = useRef<AbortController>(); // noqa: se inicializa en start()
  const sessionRef = useRef<OcSession | null>(null);
  const messagesRef = useRef<UiMessage[]>([]);
  const bufferRef = useRef<StreamBuffer>(newBuffer());
  const flushTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const client = useMemo(
    () => (handle ? new OcClient(handle.url, handle.password) : null),
    [handle],
  );

  /** Modelo efectivo: el de la sesión abierta o la preferencia del proyecto. */
  const effectiveModelKey =
    session?.model ? `${session.model.providerID}/${session.model.id}` : preferredModel;
  const activeModel = findModel(models, effectiveModelKey);

  /** Proyecto dueño de los worktrees (el de la sesión o el del directorio abierto). */
  const projectID = useMemo(() => {
    if (session?.projectID) return session.projectID;
    const base = worktreeBase ?? directory;
    return projects.find((project) => project.canonical === base)?.id ?? null;
  }, [directory, projects, session?.projectID, worktreeBase]);

  /** Raíz del panel de archivos: el directorio real de la sesión (worktrees incluidos). */
  const filesRoot = session?.location?.directory ?? directory;

  // useCallback (E1b / F20): estable mientras no cambie `filesRoot` (cambio de
  // sesión/directorio), para que el React.memo de las tarjetas funcione durante
  // el streaming. Dependencia: `filesRoot`.
  const openInFiles = useCallback(
    (path: string) => {
      if (!filesRoot) return;
      setFilesOpen(true);
      setInfoOpen(false);
      filesRef.current?.openFile(path);
    },
    [filesRoot],
  );

  /** D-A3: la modalidad `image` del modelo activo; la referencia siempre está permitida. */
  const acceptsImages = Boolean(activeModel?.capabilities?.input?.includes("image"));
  const acceptsImagesRef = useRef(acceptsImages);
  acceptsImagesRef.current = acceptsImages;

  /** Pipeline común del botón ✛ y del arrastre (D-A9): rutas → descriptor en Rust → chips. */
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
    } catch (cause) {
      setError(String((cause as Error)?.message ?? cause));
    }
  }, []);

  /** Selector nativo multi-fichero (el mismo que usa `pickFolder`). */
  const pickAttachments = useCallback(async () => {
    try {
      const paths = await pickFiles(filesRoot || directory || undefined);
      await addPaths(paths);
    } catch (cause) {
      setError(String((cause as Error)?.message ?? cause));
    }
  }, [addPaths, directory, filesRoot]);

  /** Arrastre nativo de Tauri (D-A9); sin overlay cuando hay un modal abierto. */
  const dragging = useDragDropAttachments(addPaths, settingsOpen);

  /** Ejecuta una acción salvo que haya archivos sin guardar; entonces pide confirmación. */
  const guardEditor = useCallback((run: () => void, label: string) => {
    const count = filesRef.current?.dirtyCount() ?? 0;
    if (count === 0) {
      run();
      return;
    }
    setPendingGuard({ run, label, count });
  }, []);

  const closeWindow = useCallback(async () => {
    forceCloseRef.current = true;
    try {
      await getCurrentWindow().close();
    } catch (cause) {
      forceCloseRef.current = false;
      setError(String((cause as Error)?.message ?? cause));
    }
  }, []);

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

  const contextWindow = activeModel?.limit.context ?? null;
  /** Contexto usado = tamaño del último prompt enviado (`step.ended`), no el acumulado. */
  const contextUsage = useMemo(
    () =>
      contextTokens != null && contextWindow && contextWindow > 0
        ? {
            tokens: contextTokens,
            contextWindow,
            percent: Math.min(100, (contextTokens / contextWindow) * 100),
          }
        : null,
    [contextTokens, contextWindow],
  );

  /** Variante efectiva: la de la sesión abierta o la preferencia del proyecto. */
  const effectiveVariant = resolveVariant(activeModel, session?.model?.variant ?? preferredVariant);
  const variantOptions = variantsOf(activeModel);

  const showNotice = useCallback((text: string) => {
    setNotice(text);
    setTimeout(() => setNotice((current) => (current === text ? null : current)), 2_500);
  }, []);

  // ---- Hilo de mensajes ---------------------------------------------------

  const replaceMessages = useCallback((next: UiMessage[]) => {
    messagesRef.current = next;
    setMessages(next);
  }, []);

  const flush = useCallback(() => {
    if (flushTimer.current) {
      clearTimeout(flushTimer.current);
      flushTimer.current = null;
    }
    const next = flushBuffer(messagesRef.current, bufferRef.current);
    if (next !== messagesRef.current) replaceMessages(next);
  }, [replaceMessages]);

  const scheduleFlush = useCallback(() => {
    if (flushTimer.current) return;
    flushTimer.current = setTimeout(() => {
      flushTimer.current = null;
      const next = flushBuffer(messagesRef.current, bufferRef.current);
      if (next !== messagesRef.current) replaceMessages(next);
    }, STREAM_FLUSH_MS);
  }, [replaceMessages]);

  /** Carga (o recarga) el hilo de una sesión desde la API. */
  const loadMessages = useCallback(
    async (target: OcClient, sessionID: string, signal?: AbortSignal) => {
      const page = await listMessages(target, sessionID, {
        order: "asc",
        limit: MESSAGE_PAGE,
        signal,
      });
      bufferRef.current = newBuffer();
      replaceMessages(toUiMessages(page.data));
      setPinRequest((n) => n + 1);
    },
    [replaceMessages],
  );

  // ---- Proyectos y sesiones ----------------------------------------------

  const load = useCallback(
    async (target: OcClient, dir: string, term: string, signal?: AbortSignal) => {
      const [projectList, page] = await Promise.all([
        listProjects(target, { signal }).catch(() => [] as OcProject[]),
        listSessions(target, {
          directory: dir,
          limit: PAGE_SIZE,
          order: "desc",
          archived: false,
          search: term || undefined,
          // Las subsesiones (subagentes) no van en la lista: se ven en la ficha.
          parentID: null,
          signal,
        }),
        activeSessions(target, signal)
          .then((map) => setBusyIds(new Set(Object.keys(map))))
          .catch(() => undefined),
      ]);
      setProjects(projectList);
      setSessions(page.data);
      setCursor(page.cursor.next);
    },
    [],
  );

  /** Refresca la ficha de la sesión abierta (coste/tokens tras un turno). */
  const refreshSession = useCallback(async () => {
    const current = sessionRef.current;
    if (!client || !current) return;
    try {
      const fresh = await getSession(client, current.id);
      sessionRef.current = fresh;
      setSession(fresh);
      setSessions((previous) => previous.map((item) => (item.id === fresh.id ? fresh : item)));
    } catch {
      // si la sesión ya no existe, se deja como está
    }
  }, [client]);

  const enqueuePermission = useCallback((request: OcPermissionRequest) => {
    setPermissions((previous) =>
      previous.some((item) => item.id === request.id) ? previous : [...previous, request],
    );
  }, []);

  /** Responde la primera de la cola y la quita. */
  const decidePermission = useCallback(
    async (decision: OcPermissionDecision, message?: string) => {
      const current = permissions[0];
      if (!client || !current || permissionBusy) return;
      setPermissionBusy(true);
      setPermissionError(null);
      try {
        await replyPermission(client, current.sessionID, current.id, decision, message);
        setPermissions((previous) => previous.filter((item) => item.id !== current.id));
        if (decision === "always" && rulesOpen) void loadRules();
      } catch (cause) {
        setPermissionError(String((cause as Error)?.message ?? cause));
      } finally {
        setPermissionBusy(false);
      }
    },
    // `loadRules` se define más abajo; la referencia se resuelve al invocar.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [client, permissions, permissionBusy, rulesOpen],
  );

  const loadRules = useCallback(async () => {
    if (!client) return;
    setRulesLoading(true);
    setRulesError(null);
    try {
      setRules(await listSavedRules(client));
    } catch (cause) {
      setRulesError(String((cause as Error)?.message ?? cause));
    } finally {
      setRulesLoading(false);
    }
  }, [client]);

  const removeRule = useCallback(
    async (rule: OcSavedRule) => {
      if (!client) return;
      try {
        await deleteSavedRule(client, rule.id);
        setRules((previous) => previous.filter((item) => item.id !== rule.id));
      } catch (cause) {
        setRulesError(String((cause as Error)?.message ?? cause));
      }
    },
    [client],
  );

  const openSession = useCallback(
    async (next: OcSession) => {
      if (!client) return;
      sessionRef.current = next;
      setSession(next);
      setQueued([]);
      // La bandeja es de la sesión: si no, quedarían adjuntos de otra.
      setAttachments([]);
      setForms([]);
      setPtyOpen(false);
      replaceMessages([]);
      try {
        await loadMessages(client, next.id);
        // Permisos que quedaron pendientes antes de abrir la app.
        const pending = await listSessionPermissions(client, next.id);
        pending.forEach(enqueuePermission);
        // Formularios pendientes (preguntas del agente que bloquean el turno).
        setForms(await listSessionForms(client, next.id));
        // Subsesiones (subagentes) de la sesión abierta (ficha de sesión).
        void listSessions(client, { directory: next.location?.directory ?? directory ?? undefined, parentID: next.id, limit: 20 })
          .then((page) => setSubsessions(page.data))
          .catch(() => setSubsessions([]));
        // Mensajes activos tras la última compactación (ficha de la sesión).
        void getContext(client, next.id)
          .then((active) => {
            setContextMessages(active.length);
            setContextTokens(estimateTokens(active));
          })
          .catch(() => {
            setContextMessages(null);
            setContextTokens(null);
          });
      } catch (cause) {
        setError(String((cause as Error)?.message ?? cause));
      }
    },
    [client, loadMessages, replaceMessages, enqueuePermission],
  );

  // ---- Arranque -----------------------------------------------------------

  const start = useCallback(async () => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setPhase("starting");
    setError(null);
    setInfo(null);
    setHandle(null);
    setSessions([]);
    sessionRef.current = null;
    setSession(null);
    replaceMessages([]);

    try {
      const started = await startServer();
      if (controller.signal.aborted) return;
      setHandle(started);

      const target = new OcClient(started.url, started.password);
      const health = await waitForServer(target, { signal: controller.signal, timeoutMs: 20_000 });
      if (controller.signal.aborted) return;
      setInfo(health);

      // El workspace guardado puede ya no existir en este equipo (el repo se movió
      // o se borró): NO es fatal. Se usa la ubicación por defecto del servidor y se
      // olvida la clave guardada, para que el próximo arranque sea limpio y el
      // sidebar permita elegir proyecto desde el principio (antes esto dejaba la
      // app clavada en la StatusScreen: «Location not found»).
      let dir = directory || undefined;
      let location: { directory: string };
      try {
        location = await getLocation(target, dir, controller.signal);
      } catch (cause) {
        if (!dir || controller.signal.aborted) throw cause;
        storeDirectory("");
        location = await getLocation(target, undefined, controller.signal);
        dir = undefined;
      }
      const resolved = location.directory;
      setHome(resolved);
      if (!dir) setDirectory(resolved);

      await load(target, dir ?? resolved, search, controller.signal);
      if (!controller.signal.aborted) setPhase("ready");
    } catch (cause) {
      if (controller.signal.aborted) return;
      setError(describeStartError(cause));
      setPhase("error");
    }
    // `directory`/`search` se leen al arrancar a propósito (no reinician el servidor).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [load, replaceMessages]);

  useEffect(() => {
    void start();
    return () => abortRef.current?.abort();
  }, [start]);

  // La preferencia de tamaño de fuente es compartida con el shell de Pi.
  useEffect(() => {
    applyFont(loadFont());
  }, []);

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

  // Cambio de directorio o de búsqueda → recargar la lista.
  useEffect(() => {
    if (!client || phase !== "ready" || !directory) return;
    const controller = new AbortController();
    load(client, directory, search, controller.signal).catch((cause) => {
      if (controller.signal.aborted) return;
      setError(String((cause as Error)?.message ?? cause));
    });
    return () => controller.abort();
  }, [client, phase, directory, search, load]);

  // Comandos y skills del proyecto (paleta `/`).
  useEffect(() => {
    if (!client || phase !== "ready" || !directory) return;
    const controller = new AbortController();
    void (async () => {
      try {
        const [nextCommands, nextSkills] = await Promise.all([
          listCommands(client, directory, controller.signal).catch(() => []),
          listSkills(client, directory, controller.signal).catch(() => []),
        ]);
        if (controller.signal.aborted) return;
        setCommands(nextCommands);
        setSkills(nextSkills);
      } catch {
        // sin comandos la paleta queda vacía; el compositor sigue funcionando
      }
    })();
    return () => controller.abort();
  }, [client, phase, directory, freeOnly, modelsRefresh]);

  /**
   * Modelos + preferencia por proyecto (fase O5, ahora extraída para poder
   * reutilizarse desde el botón REFRESCAR y desde el SSE, D-R11). Respeta
   * `freeOnly` y **no** pisa la preferencia guardada si sigue en la lista.
   */
  const loadModelsNow = useCallback(
    async (signal?: AbortSignal) => {
      if (!client || phase !== "ready" || !directory) return;
      try {
        // Agentes (V7): los primarios van al selector del sidebar.
        void listAgents(client, directory, signal)
          .then((list) => {
            if (!signal?.aborted) setAgents(list);
          })
          .catch(() => undefined);
        // opencode 2.4.5 carga el catálogo de forma asíncrona: la primera lectura puede llegar
        // vacía. Se reintenta mientras no haya ningún modelo.
        let raw = await listModels(client, directory, signal);
        for (let attempt = 0; raw.length === 0 && attempt < CATALOG_RETRIES; attempt++) {
          await delay(CATALOG_RETRY_MS, signal);
          if (signal?.aborted) return;
          raw = await listModels(client, directory, signal);
        }
        const available = visibleModels(raw, freeOnly);
        if (signal?.aborted) return;
        setModels(available);

        const stored = readStoredModel(directory);
        if (stored && available.some((model) => modelRefKey(model) === stored)) {
          setPreferredModel(stored);
          setPreferredVariant(readStoredVariant(directory, stored) ?? DEFAULT_VARIANT);
          return;
        }
        const fallback = await defaultModel(client, directory, signal);
        if (signal?.aborted) return;
        if (fallback) {
          const key = modelRefKey(fallback);
          setPreferredModel(key);
          setPreferredVariant(readStoredVariant(directory, key) ?? DEFAULT_VARIANT);
          storeModel(directory, key);
        }
      } catch {
        // sin modelos la UI sigue funcionando (el selector queda deshabilitado)
      }
    },
    [client, phase, directory, freeOnly],
  );

  useEffect(() => {
    if (!client || phase !== "ready" || !directory) return;
    const controller = new AbortController();
    void loadModelsNow(controller.signal);
    return () => controller.abort();
  }, [client, phase, directory, freeOnly, modelsRefresh, loadModelsNow]);

  /**
   * Refresco manual del catálogo (D-R9): el mismo gesto que en Pi. Aquí es una
   * petición al servidor (`GET /api/model`); la caché la tiene él, no la app
   * (D-R13), así que no hay TTL ni temporizador propio.
   */
  const refreshModels = useCallback(async () => {
    if (!client || phase !== "ready" || !directory) return;
    // `busy` se deriva más abajo; aquí se usa `busyIds` para no leerlo antes.
    if (busyIds.size > 0) {
      setError("No se puede refrescar el catálogo mientras el agente trabaja.");
      return;
    }
    setRefreshingModels(true);
    setError(null);
    try {
      await loadModelsNow();
      setLastModelsAt(Date.now());
    } catch (cause) {
      setError(String((cause as Error)?.message ?? cause));
    } finally {
      setRefreshingModels(false);
    }
  }, [busyIds, client, directory, phase, loadModelsNow]);

  // ---- SSE ----------------------------------------------------------------

  useEffect(() => {
    if (!handle || phase !== "ready") return;
    let refreshTimer: ReturnType<typeof setTimeout> | null = null;

    const refreshList = () => {
      if (refreshTimer) return;
      refreshTimer = setTimeout(() => {
        refreshTimer = null;
        if (client && directory) void load(client, directory, search).catch(() => undefined);
      }, 400);
    };

    // D-R10: credenciales e integraciones refrescan el catálogo con el mismo
    // debounce (400 ms): una ráfaga de eventos es **una** petición. La señal es
    // la de esta suscripción, así que al desmontar no se escribe estado (regla
    // de `:750`).
    const modelsController = new AbortController();
    const refreshModelsDebounced = createDebouncer(400, () => {
      if (modelsController.signal.aborted) return;
      void loadModelsNow(modelsController.signal);
    });

    const close = subscribe({
      url: handle.url,
      password: handle.password,
      onEvent: (event: OcEvent) => {
        // Deltas: al buffer (los vuelca el flush de 100 ms).
        if (isStreamEvent(event.type)) {
          pushStreamEvent(bufferRef.current, event);
          scheduleFlush();
          return;
        }

        const { type, data } = eventPayload(event);
        const sessionID = data.sessionID ?? null;

        // Catálogo: `credential.updated` / `credential.switched` /
        // `integration.updated` (D-R10, criterio en `shouldRefreshModels`, D-R11).
        if (shouldRefreshModels(type)) {
          refreshModelsDebounced.push();
          return;
        }

        // Permisos: bloquean el turno hasta que se responden.
        if (type === "permission.asked") {
          enqueuePermission(data as unknown as OcPermissionRequest);
          return;
        }
        if (type === "permission.replied") {
          const requestID = (data as { requestID?: string }).requestID;
          if (requestID) {
            setPermissions((previous) => previous.filter((item) => item.id !== requestID));
          }
          return;
        }

        // Estado de ejecución (busy): señales durables de abrir/cerrar turno.
        if (type === "session.execution.started" && sessionID) {
          setBusyIds((previous) => new Set(previous).add(sessionID));
        }
        if (type === "session.step.ended") {
          const input = (data as { tokens?: { input?: number; cache?: { read?: number } } }).tokens;
          if (sessionID === sessionRef.current?.id && typeof input?.input === "number") {
            // `input` ya incluye la parte cacheada del prompt: es el contexto real.
            setContextTokens(input.input);
          }
        }

        if (
          type === "session.execution.succeeded" ||
          type === "session.execution.failed" ||
          type === "session.execution.interrupted"
        ) {
          if (sessionID) {
            setBusyIds((previous) => {
              const next = new Set(previous);
              next.delete(sessionID);
              return next;
            });
          }
          flush();
          if (sessionID && sessionID === sessionRef.current?.id) {
            void refreshSession();
            refreshList();
          }
        }

        // Bandeja: altas y bajas de la cola.
        if (type === "session.inbox.enqueued") {
          const inboxID = (data as { inboxID?: string }).inboxID;
          const item = (data as { item?: { payload?: { text?: string } } }).item;
          if (inboxID && item?.payload?.text && sessionID === sessionRef.current?.id) {
            setQueued((previous) =>
              previous.some((entry) => entry.id === inboxID)
                ? previous
                : [...previous, { id: inboxID, text: item.payload!.text! }],
            );
          }
          return;
        }
        if (type === "session.inbox.delivered" || type === "session.inbox.cancelled") {
          const inboxID = (data as { inboxID?: string }).inboxID;
          if (inboxID) setQueued((previous) => previous.filter((entry) => entry.id !== inboxID));
          return;
        }
        if (type === "form.created") {
          const incoming = (data as { form?: OcForm }).form;
          if (incoming && incoming.sessionID === sessionRef.current?.id) {
            const form = incoming;
            setForms((previous) =>
              previous.some((item) => item.id === form.id) ? previous : [...previous, form],
            );
          }
          return;
        }
        if (type === "form.replied" || type === "form.cancelled") {
          const id = (data as { id?: string }).id;
          if (id) setForms((previous) => previous.filter((item) => item.id !== id));
          return;
        }

        if (type === "session.compaction.started") {
          showNotice("COMPACTANDO…");
          return;
        }
        if (type === "session.compaction.ended") {
          showNotice("COMPACTADA");
          if (sessionID && sessionID === sessionRef.current?.id) {
            if (client) {
              void loadMessages(client, sessionID).catch(() => undefined);
              void getContext(client, sessionID)
                .then((active) => {
                  setContextMessages(active.length);
                  setContextTokens(estimateTokens(active));
                })
                .catch(() => undefined);
            }
            void refreshSession();
          }
          return;
        }
        if (type === "session.compaction.failed") {
          showNotice("LA COMPACTACIÓN FALLÓ");
          return;
        }

        if (type === "session.retry.scheduled") {
          const attempt = (data as { attempt?: number }).attempt;
          showNotice(`REINTENTANDO${attempt ? ` (${attempt})` : ""}…`);
          return;
        }

        if (
          type === "session.created" ||
          type === "session.renamed" ||
          type === "session.archived" ||
          type === "session.deleted"
        ) {
          refreshList();
        }

        // Eventos del hilo: solo los de la sesión abierta.
        if (sessionID && sessionID !== sessionRef.current?.id) return;
        const result = applyEvent(messagesRef.current, event);
        if (result.changed) {
          replaceMessages(result.messages);
          // Un cierre de turno no debe esperar al flush periódico.
          if (type === "session.tool.success" || type === "session.tool.failed") flush();
        }
      },
      onReconnect: () => {
        // Los deltas son efímeros: al reconectar se resincroniza desde la API.
        if (client && sessionRef.current) {
          const id = sessionRef.current.id;
          void loadMessages(client, id).catch(() => undefined);
          // Un formulario o un permiso pendiente puede haberse emitido sin nosotros.
          void listSessionForms(client, id)
            .then(setForms)
            .catch(() => undefined);
        }
        refreshList();
        // D-R10: en la resincronización también el catálogo (hubo eventos perdidos).
        refreshModelsDebounced.push();
      },
      onError: () => undefined,
    });

    return () => {
      if (refreshTimer) clearTimeout(refreshTimer);
      refreshModelsDebounced.cancel();
      modelsController.abort();
      close();
      if (flushTimer.current) {
        clearTimeout(flushTimer.current);
        flushTimer.current = null;
      }
    };
  }, [handle, phase, client, directory, search, load, flush, scheduleFlush, replaceMessages, refreshSession, loadMessages, enqueuePermission, showNotice, loadModelsNow]);

  // ---- Acciones -----------------------------------------------------------

  const newSession = useCallback(async () => {
    if (!client || !directory) return;
    try {
      const chosen = findModel(models, effectiveModelKey);
      const created = await createSession(client, {
        directory,
        ...(chosen
          ? {
              model: {
                providerID: chosen.providerID,
                id: chosen.id,
                variant: resolveVariant(chosen, preferredVariant),
              },
            }
          : {}),
      });
      setSessions((previous) => [created, ...previous]);
      sessionRef.current = created;
      setSession(created);
      replaceMessages([]);
      setAttachments([]);
      showNotice("SESIÓN CREADA");
    } catch (cause) {
      setError(String((cause as Error)?.message ?? cause));
    }
  }, [client, directory, models, effectiveModelKey, preferredVariant, showNotice, replaceMessages]);

  const loadMore = useCallback(async () => {
    if (!client || !directory || !cursor || loadingMore) return;
    setLoadingMore(true);
    try {
      const page = await listSessions(client, {
        directory,
        limit: PAGE_SIZE,
        order: "desc",
        archived: false,
        search: search || undefined,
        parentID: null,
        cursor,
      });
      setSessions((previous) => [...previous, ...page.data]);
      setCursor(page.cursor.next);
    } catch (cause) {
      setError(String((cause as Error)?.message ?? cause));
    } finally {
      setLoadingMore(false);
    }
  }, [client, directory, cursor, loadingMore, search]);

  const applyDirectory = useCallback((dir: string) => {
    setDirectory(dir);
    storeDirectory(dir);
    setSessions([]);
    setSession(null);
    sessionRef.current = null;
    setQueued([]);
    // Los adjuntos también son del proyecto: si no, quedarían del anterior.
    setAttachments([]);
    replaceMessages([]);
    setSearch("");
  }, [replaceMessages]);

  /** Elige un proyecto: limpia el worktree y cambia de directorio. */
  const selectDirectory = useCallback(
    (dir: string) => {
      guardEditor(() => {
        setWorktreeBase(null);
        saveWorktreeBase(null);
        applyDirectory(dir);
      }, "proyecto");
    },
    [applyDirectory, guardEditor],
  );

  /** Abre un worktree: recuerda el repo principal para poder volver. */
  const doOpenWorktree = useCallback(
    (dir: string) => {
      const base = worktreeBase && worktreeBase !== directory ? worktreeBase : directory;
      setWorktreeBase(base);
      saveWorktreeBase(base);
      applyDirectory(dir);
    },
    [applyDirectory, directory, worktreeBase],
  );

  const openWorktree = useCallback(
    (dir: string) => {
      guardEditor(() => doOpenWorktree(dir), "proyecto");
    },
    [doOpenWorktree, guardEditor],
  );

  /** Vuelve al repo principal desde un worktree. */
  const doLeaveWorktree = useCallback(() => {
    if (!worktreeBase) return;
    const base = worktreeBase;
    setWorktreeBase(null);
    saveWorktreeBase(null);
    applyDirectory(base);
  }, [applyDirectory, worktreeBase]);

  const leaveWorktree = useCallback(() => {
    if (!worktreeBase) return;
    guardEditor(doLeaveWorktree, "proyecto");
  }, [doLeaveWorktree, guardEditor, worktreeBase]);

  const addProject = useCallback(async () => {
    try {
      const picked = await pickFolder(directory || home || undefined);
      if (picked) selectDirectory(picked);
    } catch (cause) {
      setError(String((cause as Error)?.message ?? cause));
    }
  }, [directory, home, selectDirectory]);

  const stopServer = useCallback(async () => {
    try {
      await stopServerProcess();
      setPhase("error");
      setHandle(null);
      setError("servidor parado a mano.");
    } catch (cause) {
      setError(String(cause));
    }
  }, []);

  const [switchingEngine, setSwitchingEngine] = useState(false);
  const doSwitchEngine = useCallback(async (next: Engine) => {
    setSwitchingEngine(true);
    try {
      await stopServerProcess();
    } catch {
      // sin servidor: se cambia igual
    }
    saveEngine(next);
    window.location.reload();
  }, []);

  const switchEngine = useCallback(
    (next: Engine) => {
      guardEditor(() => {
        void doSwitchEngine(next);
      }, "motor");
    },
    [guardEditor, doSwitchEngine],
  );

  /** Encola una petición (deduplicando por id; la misma puede llegar por SSE y por resync). */
  /** Envía un prompt: mensaje optimista con el **id del servidor** (idempotente al recargar). */
  const send = useCallback(
    async (text: string, items: UiAttachment[]) => {
      const current = sessionRef.current;
      if (!client || !current || sending) return;
      // D-A8: el payload exige `text`, así que sin cuerpo se manda el marcador.
      const filePaths = items.filter((item) => item.kind === "file").map((item) => item.path);
      const body = text || markerText(items);
      // La referencia va en el texto (el modelo la lee con `read`, D-A1); el hilo
      // pinta los chips y omite esas líneas.
      const promptText = body + attachmentRefLine(filePaths);
      setAttachments([]);
      setSending(true);
      setError(null);
      try {
        const inbox = await sendPrompt(client, current.id, {
          text: promptText,
          delivery,
          ...(items.length ? { files: filesToOc(items) } : {}),
        });
        const at = inbox.time?.created ?? Date.now();
        const optimistic: UiTextMessage = {
          kind: "text",
          id: inbox.id,
          role: "user",
          text: promptText,
          at,
          ...(items.length ? { attachments: items } : {}),
        };
        if (!messagesRef.current.some((message) => message.id === inbox.id)) {
          replaceMessages([...messagesRef.current, optimistic]);
        }
        setPinRequest((n) => n + 1);
        if (inbox.delivery === "queue") {
          setQueued((previous) => [...previous, { id: inbox.id, text: promptText }]);
        }
      } catch (cause) {
        setError(String((cause as Error)?.message ?? cause));
      } finally {
        setSending(false);
      }
    },
    [client, delivery, sending, replaceMessages],
  );

  const interrupt = useCallback(async () => {
    const current = sessionRef.current;
    if (!client || !current) return;
    try {
      const interrupted = await interruptSession(client, current.id);
      flush();
      showNotice(interrupted ? "TURNO INTERRUMPIDO" : "NO HABÍA NADA QUE INTERRUMPIR");
    } catch (cause) {
      setError(String((cause as Error)?.message ?? cause));
    }
  }, [client, flush, showNotice]);

  const cancelQueued = useCallback(
    async (id: string) => {
      const current = sessionRef.current;
      if (!client || !current) return;
      try {
        await cancelInboxItem(client, current.id, id);
        setQueued((previous) => previous.filter((item) => item.id !== id));
      } catch (cause) {
        setError(String((cause as Error)?.message ?? cause));
      }
    },
    [client],
  );

  /** Cambia el modelo de la sesión abierta y lo recuerda para el proyecto. */
  const changeModel = useCallback(
    async (key: string) => {
      const model = findModel(models, key);
      if (!model) return;
      setPreferredModel(key);
      if (directory) storeModel(directory, key);

      const current = sessionRef.current;
      const variant = resolveVariant(
        model,
        readStoredVariant(directory, key) ?? current?.model?.variant ?? preferredVariant,
      );
      setPreferredVariant(variant);
      storeVariant(directory, key, variant);

      if (!client || !current) return;
      try {
        await switchModel(client, current.id, { providerID: model.providerID, id: model.id, variant });
        const updated: OcSession = {
          ...current,
          model: { providerID: model.providerID, id: model.id, variant },
        };
        sessionRef.current = updated;
        setSession(updated);
        setSessions((previous) => previous.map((item) => (item.id === updated.id ? updated : item)));
        showNotice(`MODELO: ${model.name || model.id}`);
      } catch (cause) {
        setError(String((cause as Error)?.message ?? cause));
      }
    },
    [client, models, directory, showNotice],
  );

  // ---- Export (reutiliza lib/export.ts) ----------------------------------

  const exportMeta = () => ({
    model: effectiveModelKey,
    sessionId: session?.id ?? null,
    cwd: session?.location?.directory ?? directory,
    exportedAt: Date.now(),
  });

  const copyMarkdown = () => {
    if (messages.length === 0) return;
    const markdown = exportMarkdown(messages, exportMeta());
    void copyToClipboard(markdown).then((ok) =>
      showNotice(ok ? "CONVERSACIÓN COPIADA EN MARKDOWN" : "NO SE PUDO COPIAR AL PORTAPAPELES"),
    );
  };

  const saveExport = (kind: "md" | "json") => {
    if (messages.length === 0) return;
    const meta = exportMeta();
    const contents = kind === "md" ? exportMarkdown(messages, meta) : exportJson(messages, meta);
    saveText(suggestedFileName(kind, meta.exportedAt), contents)
      .then((path) => {
        if (path) showNotice(`GUARDADO: ${path}`);
      })
      .catch((cause) => setError(String((cause as Error)?.message ?? cause)));
  };

  /** Cambia el «thinking» (variante del modelo) de la sesión abierta. */
  const changeVariant = useCallback(
    async (variant: string) => {
      const model = activeModel;
      setPreferredVariant(variant);
      if (directory && model) storeVariant(directory, modelRefKey(model), variant);

      const current = sessionRef.current;
      if (!client || !current || !model) return;
      try {
        await switchModel(client, current.id, {
          providerID: model.providerID,
          id: model.id,
          variant,
        });
        const updated: OcSession = {
          ...current,
          model: { providerID: model.providerID, id: model.id, variant },
        };
        sessionRef.current = updated;
        setSession(updated);
        setSessions((previous) => previous.map((item) => (item.id === updated.id ? updated : item)));
        showNotice(`THINKING: ${variant}`);
      } catch (cause) {
        setError(String((cause as Error)?.message ?? cause));
      }
    },
    [client, activeModel, directory, showNotice],
  );

  /**
   * Abre el panel de cambios: último turno del hilo. `from` es el id del último
   * mensaje del **usuario** (el servidor diffea desde ese turno).
   */
  const openDiff = useCallback(async () => {
    const current = sessionRef.current;
    if (!client || !current) return;
    setDiffOpen(true);
    setDiffLoading(true);
    setDiffError(null);
    setRevertStaged(false);
    const lastUser = [...messagesRef.current].reverse().find((m) => m.kind === "text" && m.role === "user");
    const messageID = lastUser && "role" in lastUser ? lastUser.id : null;
    setDiffMessageID(messageID);
    try {
      const files = await getDiff(client, current.id);
      setDiffs(files);
    } catch (cause) {
      setDiffs([]);
      setDiffError(describeDiffError(cause));
    } finally {
      setDiffLoading(false);
    }
  }, [client]);

  /** Prepara el revert del turno (aplica los cambios en disco: el panel confirma). */
  const stageCurrentRevert = useCallback(async () => {
    const current = sessionRef.current;
    if (!client || !current || !diffMessageID) return;
    setRevertBusy(true);
    setDiffError(null);
    try {
      await stageRevert(client, current.id, diffMessageID, true);
      setRevertStaged(true);
      setDiffs(await getDiff(client, current.id));
      showNotice("REVERT PREPARADO (cambios aplicados en disco)");
    } catch (cause) {
      setDiffError(describeDiffError(cause));
    } finally {
      setRevertBusy(false);
    }
  }, [client, diffMessageID, showNotice]);

  const commitCurrentRevert = useCallback(async () => {
    const current = sessionRef.current;
    if (!client || !current) return;
    setRevertBusy(true);
    try {
      await commitRevert(client, current.id);
      setRevertStaged(false);
      setDiffOpen(false);
      showNotice("REVERT CONFIRMADO");
      await loadMessages(client, current.id);
      void refreshSession();
    } catch (cause) {
      setDiffError(describeDiffError(cause));
    } finally {
      setRevertBusy(false);
    }
  }, [client, loadMessages, refreshSession, showNotice]);

  const clearCurrentRevert = useCallback(async () => {
    const current = sessionRef.current;
    if (!client || !current) return;
    setRevertBusy(true);
    try {
      await clearRevert(client, current.id);
      setRevertStaged(false);
      setDiffs(await getDiff(client, current.id));
      showNotice("PREPARACIÓN DESHECHA");
    } catch (cause) {
      setDiffError(describeDiffError(cause));
    } finally {
      setRevertBusy(false);
    }
  }, [client, showNotice]);

  /** Cambia el agente de la sesión (V7): `build`, `plan`, … */
  const changeAgent = useCallback(
    async (agent: string) => {
      const current = sessionRef.current;
      if (!client || !current) return;
      try {
        await switchAgent(client, current.id, agent);
        setSession((previous) => (previous ? { ...previous, agent } : previous));
        sessionRef.current = { ...current, agent };
      } catch (cause) {
        setError(String((cause as Error)?.message ?? cause));
      }
    },
    [client],
  );

  /** Responde el formulario de cabeza y lo quita de la cola. */
  const replyCurrentForm = useCallback(
    async (answer: OcFormAnswer) => {
      const current = forms[0];
      if (!client || !current || formBusy) return;
      setFormBusy(true);
      setFormError(null);
      try {
        await replyForm(client, current.sessionID, current.id, answer);
        setForms((previous) => previous.filter((item) => item.id !== current.id));
      } catch (cause) {
        setFormError(String((cause as Error)?.message ?? cause));
      } finally {
        setFormBusy(false);
      }
    },
    [client, forms, formBusy],
  );

  /** Cancela el formulario (el modelo recibe que no hubo respuesta). */
  const cancelCurrentForm = useCallback(async () => {
    const current = forms[0];
    if (!client || !current || formBusy) return;
    setFormBusy(true);
    setFormError(null);
    try {
      await cancelForm(client, current.sessionID, current.id, "cancelado desde PI // HARNESS");
      setForms((previous) => previous.filter((item) => item.id !== current.id));
    } catch (cause) {
      setFormError(String((cause as Error)?.message ?? cause));
    } finally {
      setFormBusy(false);
    }
  }, [client, forms, formBusy]);

  /** `/comando argumentos` → callback del servidor (no pasa por el modelo). */
  const runCommandAction = useCallback(
    async (name: string, text: string) => {
      const current = sessionRef.current;
      if (!client || !current) return;
      setError(null);
      try {
        await runCommand(client, current.id, { name, text, delivery });
        showNotice(`COMANDO: /${name}`);
        setPinRequest((n) => n + 1);
      } catch (cause) {
        setError(String((cause as Error)?.message ?? cause));
      }
    },
    [client, delivery, showNotice],
  );

  /** Activa una skill y, si había texto detrás, lo envía como prompt. */
  const activateSkillAction = useCallback(
    async (id: string, text?: string) => {
      const current = sessionRef.current;
      if (!client || !current) return;
      setError(null);
      try {
        await activateSkill(client, current.id, id);
        showNotice(`SKILL: ${id}`);
        if (text) await send(text, []);
      } catch (cause) {
        setError(String((cause as Error)?.message ?? cause));
      }
    },
    [client, showNotice, send],
  );

  /** `! comando`: shell directo en la sesión (la tarjeta llega por SSE). */
  const runShellAction = useCallback(
    async (command: string, items: UiAttachment[]) => {
      const current = sessionRef.current;
      if (!client || !current) return;
      setError(null);
      // D-A7: el shell directo no admite adjuntos.
      if (items.length) {
        setAttachments([]);
        showNotice("El comando directo no admite adjuntos: se han ignorado");
      }
      try {
        await runShell(client, current.id, command);
        setPinRequest((n) => n + 1);
      } catch (cause) {
        setError(String((cause as Error)?.message ?? cause));
      }
    },
    [client, showNotice],
  );

  /** Pide compactar el contexto (el panel ya confirmó). */
  const compact = useCallback(async () => {
    const current = sessionRef.current;
    if (!client || !current) return;
    setError(null);
    try {
      await compactSession(client, current.id);
      showNotice("COMPACTACIÓN PEDIDA");
    } catch (cause) {
      setError(String((cause as Error)?.message ?? cause));
    }
  }, [client, showNotice]);

  const reloadThread = useCallback(() => {
    if (client && sessionRef.current) void loadMessages(client, sessionRef.current.id);
  }, [client, loadMessages]);

  // ---- Derivados ----------------------------------------------------------

  const busy = busyIds.size > 0;
  const status: EngineStatus =
    phase !== "ready" ? (phase === "error" ? "error" : "starting") : busy ? "busy" : "idle";


  const stats: SessionStatsPayload | null = useMemo(() => {
    if (!session) return null;
    let user = 0;
    let assistant = 0;
    let tools = 0;
    for (const message of messages) {
      if (message.kind === "tool") {
        tools += 1;
        continue;
      }
      if (message.kind === "text") {
        if (message.role === "user") user += 1;
        else assistant += 1;
      }
    }
    const tokens = session.tokens;
    const cacheRead = tokens?.cache?.read ?? 0;
    const cacheWrite = tokens?.cache?.write ?? 0;
    const input = tokens?.input ?? 0;
    const output = tokens?.output ?? 0;
    const total = input + output + cacheRead + cacheWrite + (tokens?.reasoning ?? 0);
    return {
      sessionFile: null,
      sessionId: session.id,
      userMessages: user,
      assistantMessages: assistant,
      toolCalls: tools,
      toolResults: tools,
      totalMessages: messages.length,
      tokens: { input, output, cacheRead, cacheWrite, total },
      cost: session.cost ?? 0,
      contextUsage: contextUsage,
    };
  }, [session, messages, contextUsage]);

  const palette = useMemo(() => paletteItems(commands, skills), [commands, skills]);

  const headerAction = (
    <div className="flex items-center gap-1">
      <button
        type="button"
        onClick={() => {
          setRulesOpen(true);
          void loadRules();
        }}
        title="Permisos guardados (permitir siempre)"
        className="rounded p-1 text-zinc-500 transition hover:bg-zinc-900 hover:text-amber-400"
      >
        <Shield size={14} />
      </button>
      <button
        type="button"
        onClick={reloadThread}
        disabled={!session}
        title="Recargar el hilo desde el servidor"
        className="rounded p-1 text-zinc-500 transition hover:bg-zinc-900 hover:text-amber-400 disabled:opacity-30"
      >
        <RefreshCw size={14} />
      </button>
      <OptionsMenu
        hasMessages={messages.length > 0}
        onSearch={() => setSearchRequest((n) => n + 1)}
        onCopyMarkdown={copyMarkdown}
        onSaveMarkdown={() => saveExport("md")}
        onSaveJson={() => saveExport("json")}
        onSettings={() => setSettingsOpen(true)}
      />
    </div>
  );

  if (phase !== "ready") {
    return (
      <StatusScreen
        phase={phase}
        handle={handle}
        info={info}
        error={error}
        onStart={() => void start()}
        onStop={() => void stopServer()}
        onPi={() => void switchEngine("pi")}
      />
    );
  }

  return (
    <div className="relative flex h-screen overflow-hidden bg-zinc-950">
      <DragDropOverlay visible={dragging} />
      <Sidebar
        directory={directory}
        home={home}
        projects={projects}
        onDirectoryChange={selectDirectory}
        onAddProject={() => void addProject()}
        sessions={sessions}
        activeId={session?.id ?? null}
        onSelect={(next) => void openSession(next)}
        onNew={() => void newSession()}
        onSearch={setSearch}
        hasMore={cursor !== null}
        loadingMore={loadingMore}
        onLoadMore={() => void loadMore()}
        models={models}
        modelKey={effectiveModelKey}
        onModelChange={(key) => void changeModel(key)}
        onRefreshModels={() => void refreshModels()}
        refreshingModels={refreshingModels}
        lastModelsAt={lastModelsAt}
        variant={effectiveVariant}
        variantOptions={variantOptions}
        onVariantChange={(variant) => void changeVariant(variant)}
        agent={session?.agent ?? null}
        agentOptions={selectableAgents(agents).map((item) => item.id)}
        onAgentChange={(agent) => void changeAgent(agent)}
        status={status}
        busyIds={busyIds}
        version={info?.version ?? handle?.version ?? null}
        width={sidebarWidth}
        onWidthChange={(width) => {
          setSidebarWidth(width);
          saveSidebarWidth(width);
        }}
        headerAction={headerAction}
        onWorktrees={() => setWorktreeOpen(true)}
        engine="opencode"
        onSwitchEngine={switchEngine}
        switchingEngine={switchingEngine}
        worktreeBase={isWorktreeOf(directory, worktreeBase) ? worktreeBase : null}
        onLeaveWorktree={leaveWorktree}
      />

      <main className="flex min-w-0 flex-1 flex-col">
        {session ? (
          <>
            <SessionHeader
              sessionName={sessionLabel(session)}
              modelKey={sessionModelKey(session)}
              projectPath={session.location?.directory ?? "—"}
              home={home}
              filesOpen={filesOpen}
              filesDisabled={!filesRoot}
              onToggleFiles={() =>
                setFilesOpen((value) => {
                  const next = !value;
                  if (next) setInfoOpen(false);
                  return next;
                })
              }
              onShowDiff={() => void openDiff()}
              terminalOpen={ptyOpen}
              onToggleTerminal={() => setPtyOpen((value) => !value)}
            />
            <div className="relative flex min-h-0 flex-1 flex-col">
              <Chat
                messages={messages}
                busy={busy}
                status={status}
                pinRequest={pinRequest}
                searchRequest={searchRequest}
                assistantLabel="OPENCODE"
                error={error}
                onOpenFile={openInFiles}
              />
              <PtyPanel
                key={session.id}
                client={client}
                directory={session.location?.directory ?? null}
                open={ptyOpen}
                onClose={() => setPtyOpen(false)}
              />
              <FilesPanel
                ref={filesRef}
                open={filesOpen}
                onClose={() => setFilesOpen(false)}
                root={filesRoot}
              />

              <SessionInfoPanel
                open={infoOpen}
                onClose={() => setInfoOpen(false)}
                session={session}
                model={activeModel}
                variant={effectiveVariant}
                messages={messages}
                contextMessages={contextMessages}
                contextTokens={contextTokens}
                status={status}
                home={home}
                width={infoWidth}
                onWidthChange={(width) => {
                  setInfoWidth(width);
                  saveInfoWidth(width);
                }}
                onCompact={() => void compact()}
                busy={busy}
                subsessions={subsessions}
                onOpenSubsession={(child) => void openSession(child)}
              />
            </div>
            <Composer
              disabled={!client}
              busy={busy}
              delivery={delivery}
              onDeliveryChange={setDelivery}
              onSend={(text, items) => void send(text, items)}
              onInterrupt={() => void interrupt()}
              palette={palette}
              onRunCommand={(name, text) => void runCommandAction(name, text)}
              onActivateSkill={(id, text) => void activateSkillAction(id, text)}
              onShell={(command, items) => void runShellAction(command, items)}
              queued={queued}
              onCancelQueued={(id) => void cancelQueued(id)}
              notice={notice}
              error={error}
              hint={acceptsImages ? null : "el modelo actual no admite imágenes (solo referencia)"}
              attachments={attachments}
              onRemoveAttachment={(index) => setAttachments((prev) => prev.filter((_, i) => i !== index))}
              onClearAttachments={() => setAttachments([])}
              onPickAttachments={() => void pickAttachments()}
              acceptsImages={acceptsImages}
              onOpenFile={openInFiles}
              infoOpen={infoOpen}
              onToggleInfo={() =>
                setInfoOpen((value) => {
                  const next = !value;
                  if (next) setFilesOpen(false);
                  return next;
                })
              }
            />
            <div className="mx-auto w-full max-w-[56rem] px-4 pb-2">
              <SessionStats stats={stats} busy={busy} />
            </div>
          </>
        ) : (
          <div className="grid flex-1 place-items-center px-6">
            <div className="max-w-md space-y-2 text-center">
              <div className="font-mono text-[0.75rem] uppercase tracking-[0.3em] text-amber-400">
                opencode · {info?.version ?? "?"}
              </div>
              <p className="text-sm text-zinc-400">
                Selecciona una sesión del sidebar o crea una nueva para empezar a chatear.
              </p>
            </div>
          </div>
        )}

        <div className="border-t border-zinc-800/80 px-4 py-1.5">
          <div className="mx-auto flex max-w-4xl items-center gap-3 font-mono text-[0.6875rem] text-zinc-500">
            <span>{sessions.length} sesiones</span>
            <span>·</span>
            <span>{busyIds.size} en ejecución</span>
            <span>·</span>
            <span>{fmtCost(session?.cost)}</span>
            <span>·</span>
            <span>{session ? shortPath(session.location?.directory ?? "—", home) : "—"}</span>
            <span className="ml-auto">{readEngine()}</span>
          </div>
        </div>
      </main>

      <WorktreeDialog
        open={worktreeOpen}
        onClose={() => setWorktreeOpen(false)}
        client={client}
        projectID={projectID}
        baseDirectory={worktreeBase ?? directory}
        currentDirectory={directory}
        onOpenWorktree={openWorktree}
      />

      <DiffPanel
        open={diffOpen}
        onClose={() => setDiffOpen(false)}
        files={diffs}
        onOpenFile={openInFiles}
        loading={diffLoading}
        error={diffError}
        messageID={diffMessageID}
        staged={revertStaged}
        busy={revertBusy}
        onStage={() => void stageCurrentRevert()}
        onCommit={() => void commitCurrentRevert()}
        onClear={() => void clearCurrentRevert()}
      />

      {forms[0] && (
        <FormDialog
          form={forms[0]}
          position={1}
          total={forms.length}
          busy={formBusy}
          error={formError}
          onReply={(answer) => void replyCurrentForm(answer)}
          onCancel={() => void cancelCurrentForm()}
        />
      )}

      {permissions[0] && (
        <PermissionDialog
          request={permissions[0]}
          position={1}
          total={permissions.length}
          busy={permissionBusy}
          error={permissionError}
          onDecide={(decision, message) => void decidePermission(decision, message)}
        />
      )}

      <SettingsDialog
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        font={font}
        onFont={(percent) => {
          setFont(percent);
          applyFont(percent);
        }}
        client={client}
        directory={directory}
        freeOnly={freeOnly}
        onFreeOnly={(value) => {
          setFreeOnly(value);
          saveFreeOnly(value);
        }}
        onProvidersChanged={() => setModelsRefresh((n) => n + 1)}
      />

      {rulesOpen && (
        <PermissionsPanel
          rules={rules}
          loading={rulesLoading}
          error={rulesError}
          onDelete={(rule) => void removeRule(rule)}
          onClose={() => setRulesOpen(false)}
        />
      )}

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
                      setInfoOpen(false);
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
                      setInfoOpen(false);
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

// ---------------------------------------------------------------------------
// Pantalla de estado (arranque, parada y errores)
// ---------------------------------------------------------------------------

function StatusScreen({
  phase,
  handle,
  info,
  error,
  onStart,
  onStop,
  onPi,
}: {
  phase: Phase;
  handle: ServerHandle | null;
  info: ServerInfo | null;
  error: string | null;
  onStart: () => void;
  onStop: () => void;
  onPi: () => void;
}) {
  return (
    <div className="grid h-screen place-items-center bg-zinc-950 px-6">
      <div className="w-full max-w-xl space-y-4">
        <div className="font-mono text-[0.75rem] uppercase tracking-[0.3em] text-amber-400">
          pi // harness · motor opencode
        </div>

        <dl className="space-y-1 font-mono text-[0.75rem] text-zinc-400">
          <div className="flex gap-2">
            <dt className="w-20 text-zinc-600">estado</dt>
            <dd className={phase === "error" ? "text-red-400" : "text-amber-400"}>
              {phase === "error" ? "error" : "conectando…"}
            </dd>
          </div>
          <div className="flex gap-2">
            <dt className="w-20 text-zinc-600">servidor</dt>
            <dd className="break-all">{handle?.url ?? "—"}</dd>
          </div>
          <div className="flex gap-2">
            <dt className="w-20 text-zinc-600">versión</dt>
            <dd>{info?.version ?? handle?.version ?? "—"}</dd>
          </div>
        </dl>

        {error && (
          <pre className="whitespace-pre-wrap rounded border border-red-500/40 bg-red-500/5 p-3 font-mono text-[0.75rem] text-red-300">
            {error}
          </pre>
        )}

        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={onStart}
            className="flex items-center gap-1.5 rounded border border-zinc-800 px-3 py-1.5 font-mono text-[0.6875rem] uppercase tracking-[0.2em] text-zinc-300 transition hover:border-zinc-700 hover:text-zinc-100"
          >
            <RotateCcw size={12} /> reintentar
          </button>
          <button
            type="button"
            onClick={onStop}
            disabled={!handle}
            className="flex items-center gap-1.5 rounded border border-zinc-800 px-3 py-1.5 font-mono text-[0.6875rem] uppercase tracking-[0.2em] text-zinc-300 transition hover:border-zinc-700 hover:text-zinc-100 disabled:opacity-40"
          >
            <Square size={11} /> parar
          </button>
          <button
            type="button"
            onClick={onPi}
            className="rounded border border-zinc-800 px-3 py-1.5 font-mono text-[0.6875rem] uppercase tracking-[0.2em] text-zinc-500 transition hover:border-zinc-700 hover:text-zinc-300"
          >
            volver a pi
          </button>
        </div>
      </div>
    </div>
  );
}
