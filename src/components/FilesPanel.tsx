/**
 * Panel de archivos del workspace (F1–F3 del plan `docs/plan-file-viewer.md`).
 *
 * - Cajón derecho superpuesto, redimensionable y persistido.
 * - Árbol perezoso + pestañas + CodeMirror cargado en diferido.
 * - Lectura y **escritura** con conflicto por `mtime`; `Ctrl/⌘+S` guarda.
 * - «Ir a archivo» (`Ctrl/⌘+P`), crear archivo y aviso de cambios en disco.
 * - **Siempre montado**: cerrar el cajón no pierde pestañas ni cambios. La `ref` expone
 *   `openFile`/`dirtyCount`/`saveAll`/`discardAll` a los dos shells.
 */

import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import {
  AlertTriangle,
  FilePlus2,
  FileText,
  GripVertical,
  Loader2,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  WrapText,
  X,
} from "lucide-react";
import CodeEditor from "./CodeEditor";
import ConfirmDialog, { type ConfirmAction } from "./ConfirmDialog";
import FileTree from "./FileTree";
import {
  baseName,
  createFile,
  findFiles,
  languageOf,
  readFile,
  statFile,
  writeFile,
  type Eol,
  type FsEntry,
  type FsFile,
  type FsSave,
} from "../lib/files";
import { clampEditorWidth, loadEditorWidth, saveEditorWidth } from "../lib/prefs";

interface Tab {
  /** Ruta absoluta canonicalizada (dedupe). */
  id: string;
  path: string;
  rel: string;
  /** Texto normalizado a `\n`. */
  text: string;
  /** Último texto leído/guardado. */
  saved: string;
  mtimeMs: number;
  size: number;
  eol: Eol;
  bom: boolean;
  truncated: boolean;
  binary: boolean;
  /** No editable por el archivo (binario, truncado, error de apertura). */
  readOnly: boolean;
  saving: boolean;
  /** Error de apertura: la pestaña no se puede editar. */
  error: string | null;
  /** Error de guardado: banner, pero la pestaña sigue editable. */
  saveError: string | null;
  /** El archivo cambió en disco desde que se abrió (no se recarga solo). */
  stale: boolean;
  staleNote: string | null;
  /** Cambia al recargar: remonta CodeEditor y reinicia deshacer. */
  loadToken: number;
  wrap: boolean;
}

type Pending =
  | { kind: "close"; id: string }
  | { kind: "conflict"; id: string; reason: string | null }
  | { kind: "reload"; id: string }
  | null;

interface SaveOutcome {
  ok: boolean;
  conflict: boolean;
  error: string | null;
}

export interface FilesHandle {
  openFile(path: string): void;
  dirtyCount(): number;
  saveAll(): Promise<boolean>;
  discardAll(): void;
}

interface Props {
  open: boolean;
  onClose: () => void;
  /** Raíz del workspace (Pi: `workspace`; opencode: `session.location.directory ?? directory`). */
  root: string;
}

function tabFromFile(file: FsFile): Tab {
  const truncated = Boolean(file.truncated);
  const binary = Boolean(file.binary);
  const error = file.error;
  return {
    id: file.path,
    path: file.path,
    rel: file.rel || file.path,
    text: file.text,
    saved: file.text,
    mtimeMs: file.mtimeMs,
    size: file.size,
    eol: file.eol,
    bom: file.bom,
    truncated,
    binary,
    readOnly: binary || truncated || Boolean(error),
    saving: false,
    error,
    saveError: null,
    stale: false,
    staleNote: null,
    loadToken: 0,
    wrap: false,
  };
}

function errorFile(path: string, message: string): FsFile {
  return {
    path,
    rel: path,
    text: "",
    size: 0,
    mtimeMs: 0,
    truncated: false,
    binary: false,
    eol: "lf",
    bom: false,
    error: message,
  };
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function dirOf(rel: string): string {
  const index = rel.lastIndexOf("/");
  return index > 0 ? rel.slice(0, index) : "";
}

const FilesPanel = forwardRef<FilesHandle, Props>(function FilesPanel(
  { open, onClose, root },
  ref,
) {
  const [tabs, setTabs] = useState<Tab[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [refreshToken, setRefreshToken] = useState(0);
  const [hasOpened, setHasOpened] = useState(open);
  const [width, setWidth] = useState<number>(loadEditorWidth);
  const [pending, setPending] = useState<Pending>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [quickOpen, setQuickOpen] = useState(false);
  const [quickQuery, setQuickQuery] = useState("");
  const [quickResults, setQuickResults] = useState<FsEntry[]>([]);
  const [quickLoading, setQuickLoading] = useState(false);
  const [quickError, setQuickError] = useState<string | null>(null);
  const [quickIndex, setQuickIndex] = useState(0);

  const [createOpen, setCreateOpen] = useState(false);
  const [createPath, setCreatePath] = useState("");
  const [createError, setCreateError] = useState<string | null>(null);
  const [createBusy, setCreateBusy] = useState(false);

  const panelRef = useRef<HTMLElement | null>(null);
  const widthRef = useRef(width);
  const resizeCleanup = useRef<(() => void) | null>(null);
  const tabsRef = useRef<Tab[]>([]);
  const rootRef = useRef(root);
  /** Cambia al cambiar de workspace: las operaciones en vuelo del anterior se descartan. */
  const workspaceToken = useRef(0);
  const noticeTimer = useRef<number | null>(null);
  const quickToken = useRef(0);

  // `useLayoutEffect` (no `useEffect`): el guardado lee `tabsRef` y no puede quedarse
  // con el texto de la pulsación anterior.
  useLayoutEffect(() => {
    tabsRef.current = tabs;
  }, [tabs]);

  useEffect(() => {
    if (open) setHasOpened(true);
  }, [open]);

  useEffect(() => {
    if (open) return;
    setQuickOpen(false);
    setCreateOpen(false);
  }, [open]);

  // Cambio de workspace: las pestañas viejas no pertenecen al proyecto nuevo.
  useEffect(() => {
    if (rootRef.current === root) return;
    rootRef.current = root;
    workspaceToken.current += 1;
    setTabs([]);
    setActiveId(null);
    setPending(null);
    setRefreshToken((value) => value + 1);
  }, [root]);

  // Al desmontar, limpiar temporizadores y listeners del arrastre.
  useEffect(
    () => () => {
      resizeCleanup.current?.();
      if (noticeTimer.current !== null) window.clearTimeout(noticeTimer.current);
    },
    [],
  );

  useEffect(() => {
    const onResize = () => {
      widthRef.current = clampEditorWidth(widthRef.current);
      setWidth(widthRef.current);
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  const activeTab = tabs.find((tab) => tab.id === activeId) ?? null;
  const dirtyPaths = useMemo(
    () => new Set(tabs.filter((tab) => tab.text !== tab.saved).map((tab) => tab.path)),
    [tabs],
  );
  const activeReadOnly = Boolean(activeTab?.readOnly);
  const activeDirty = Boolean(activeTab && activeTab.text !== activeTab.saved);
  const pendingTab = pending ? tabs.find((tab) => tab.id === pending.id) ?? null : null;

  const showNotice = useCallback((text: string) => {
    setNotice(text);
    if (noticeTimer.current !== null) window.clearTimeout(noticeTimer.current);
    noticeTimer.current = window.setTimeout(() => setNotice(null), 2000);
  }, []);

  const updateTab = useCallback((id: string, patch: Partial<Tab>) => {
    setTabs((prev) => prev.map((tab) => (tab.id === id ? { ...tab, ...patch } : tab)));
  }, []);

  /**
   * Abre o enfoca una pestaña. Los errores esperables (fuera del workspace, no existe,
   * binario…) se pintan en la propia pestaña, no en el `error` global del motor.
   */
  const openFile = useCallback(
    async (path: string) => {
      if (!path || !root) return;
      const direct = tabsRef.current.find((tab) => tab.path === path);
      if (direct) {
        setActiveId(direct.id);
        return;
      }

      const token = workspaceToken.current;
      let file: FsFile;
      try {
        file = await readFile(root, path);
      } catch (cause) {
        file = errorFile(path, String((cause as Error)?.message ?? cause));
      }
      if (token !== workspaceToken.current) return;
      const id = file.path || path;
      setTabs((prev) => (prev.some((tab) => tab.id === id) ? prev : [...prev, tabFromFile(file)]));
      setActiveId(id);
    },
    [root],
  );

  /**
   * Guarda una pestaña. Devuelve el resultado sin abrir diálogos: los callers deciden
   * (guardar normal, cerrar, `saveAll` desde otra parte de la app).
   */
  const saveTab = useCallback(
    async (id: string, force = false): Promise<SaveOutcome> => {
      const tab = tabsRef.current.find((item) => item.id === id);
      if (!tab) return { ok: false, conflict: false, error: "la pestaña ya no existe" };
      if (tab.readOnly || tab.error) {
        return { ok: false, conflict: false, error: "este archivo es de solo lectura" };
      }
      if (tab.text === tab.saved) return { ok: true, conflict: false, error: null };

      const token = workspaceToken.current;
      updateTab(id, { saving: true, saveError: null });
      let result: FsSave;
      try {
        result = await writeFile(root, tab.path, tab.text, tab.eol, tab.bom, tab.mtimeMs, force);
      } catch (cause) {
        result = {
          ok: false,
          conflict: false,
          mtimeMs: null,
          size: null,
          error: String((cause as Error)?.message ?? cause),
        };
      }
      if (token !== workspaceToken.current) {
        return { ok: false, conflict: false, error: "el workspace cambió" };
      }

      if (result.ok) {
        setTabs((prev) =>
          prev.map((item) =>
            item.id === id
              ? {
                  ...item,
                  // Si el usuario escribió mientras se guardaba, el texto nuevo sigue sucio.
                  saved: tab.text,
                  mtimeMs: result.mtimeMs ?? item.mtimeMs,
                  size: result.size ?? item.size,
                  saving: false,
                  saveError: null,
                  stale: false,
                  staleNote: null,
                }
              : item,
          ),
        );
        showNotice("guardado");
        return { ok: true, conflict: false, error: null };
      }

      if (result.conflict) {
        updateTab(id, { saving: false });
        return { ok: false, conflict: true, error: result.error };
      }

      updateTab(id, {
        saving: false,
        saveError: result.error ?? "no se pudo guardar",
      });
      return { ok: false, conflict: false, error: result.error };
    },
    [root, updateTab, showNotice],
  );

  const saveFromEditor = useCallback(
    async (id: string) => {
      const result = await saveTab(id);
      if (result.conflict) {
        setPending({ kind: "conflict", id, reason: result.error });
      }
    },
    [saveTab],
  );

  const saveAll = useCallback(async (): Promise<boolean> => {
    const dirty = tabsRef.current.filter(
      (tab) => tab.text !== tab.saved && !tab.readOnly && !tab.error,
    );
    for (const tab of dirty) {
      const result = await saveTab(tab.id);
      if (!result.ok) {
        setActiveId(tab.id);
        if (result.conflict) {
          setPending({ kind: "conflict", id: tab.id, reason: result.error });
        }
        return false;
      }
    }
    return true;
  }, [saveTab]);

  const removeTab = useCallback(
    (id: string) => {
      const current = tabsRef.current;
      const index = current.findIndex((tab) => tab.id === id);
      const next = current.filter((tab) => tab.id !== id);
      tabsRef.current = next;
      setTabs(next);
      setActiveId((active) => {
        if (active !== id) return active;
        return next[Math.min(index, next.length - 1)]?.id ?? null;
      });
    },
    [],
  );

  const reloadTab = useCallback(
    async (id: string, discard = false): Promise<boolean> => {
      const tab = tabsRef.current.find((item) => item.id === id);
      if (!tab) return false;
      if (!discard && tab.text !== tab.saved) {
        setPending({ kind: "reload", id });
        return false;
      }
      const token = workspaceToken.current;
      let file: FsFile;
      try {
        file = await readFile(root, tab.path);
      } catch (cause) {
        file = errorFile(tab.path, String((cause as Error)?.message ?? cause));
      }
      if (token !== workspaceToken.current) return false;
      const nextId = file.path || tab.path;
      setTabs((prev) =>
        prev.map((item) =>
          item.id === id
            ? { ...tabFromFile(file), loadToken: item.loadToken + 1, wrap: item.wrap }
            : item,
        ),
      );
      setActiveId(nextId);
      return true;
    },
    [root],
  );

  const requestReload = useCallback(
    (tab: Tab) => {
      if (tab.text !== tab.saved) {
        setPending({ kind: "reload", id: tab.id });
        return;
      }
      void reloadTab(tab.id, true);
    },
    [reloadTab],
  );

  const closeTab = (id: string) => {
    const tab = tabsRef.current.find((item) => item.id === id);
    if (tab && tab.text !== tab.saved) {
      setPending({ kind: "close", id });
      return;
    }
    removeTab(id);
  };

  const openQuickOpen = useCallback(() => {
    setQuickOpen(true);
    setQuickQuery("");
    setQuickResults([]);
    setQuickError(null);
    setQuickIndex(0);
    setQuickLoading(false);
  }, []);

  const chooseQuick = (entry: FsEntry) => {
    setQuickOpen(false);
    setQuickQuery("");
    setQuickResults([]);
    void openFile(entry.path);
  };

  // Búsqueda global con antirrebote; nunca bloquea la UI (el backend camina con topes).
  useEffect(() => {
    if (!quickOpen) {
      quickToken.current += 1;
      return;
    }
    const query = quickQuery.trim();
    const token = ++quickToken.current;
    if (!query) {
      setQuickResults([]);
      setQuickLoading(false);
      setQuickError(null);
      return;
    }
    setQuickLoading(true);
    const timer = window.setTimeout(() => {
      findFiles(root, query)
        .then((result) => {
          if (token !== quickToken.current) return;
          setQuickResults(result.entries);
          setQuickError(result.error);
          setQuickIndex(0);
        })
        .catch((cause) => {
          if (token !== quickToken.current) return;
          setQuickResults([]);
          setQuickError(String((cause as Error)?.message ?? cause));
        })
        .finally(() => {
          if (token === quickToken.current) setQuickLoading(false);
        });
    }, 150);
    return () => window.clearTimeout(timer);
  }, [quickOpen, quickQuery, root]);

  const createNew = async () => {
    const path = createPath.trim();
    if (!path) {
      setCreateError("escribe una ruta");
      return;
    }
    setCreateBusy(true);
    setCreateError(null);
    try {
      const result = await createFile(root, path);
      if (!result.ok) {
        setCreateError(result.error ?? "no se pudo crear el archivo");
        return;
      }
      setCreateOpen(false);
      setCreatePath("");
      setRefreshToken((value) => value + 1);
      await openFile(path);
      showNotice("creado");
    } catch (cause) {
      setCreateError(String((cause as Error)?.message ?? cause));
    } finally {
      setCreateBusy(false);
    }
  };

  useImperativeHandle(
    ref,
    () => ({
      openFile: (path: string) => {
        void openFile(path);
      },
      dirtyCount: () => tabsRef.current.filter((tab) => tab.text !== tab.saved).length,
      saveAll,
      discardAll: () => {
        // Invalida lecturas/guardados en vuelo del workspace actual.
        workspaceToken.current += 1;
        setTabs([]);
        tabsRef.current = [];
        setActiveId(null);
        setPending(null);
      },
    }),
    [openFile, saveAll],
  );

  // Aviso «cambió en disco» al enfocar una pestaña. Nunca recarga sola.
  useEffect(() => {
    if (!open || !activeTab || activeTab.error || activeTab.binary || activeTab.saving) return;
    let cancelled = false;
    const id = activeTab.id;
    const expected = activeTab.mtimeMs;
    statFile(root, activeTab.path)
      .then((stat) => {
        if (cancelled) return;
        setTabs((prev) =>
          prev.map((tab) => {
            if (tab.id !== id) return tab;
            // Si la pestaña se guardó/recargó mientras la consulta estaba en vuelo,
            // este resultado es viejo: no marcar nada.
            if (tab.mtimeMs !== expected) return tab;
            if (!stat.exists) {
              return {
                ...tab,
                stale: true,
                staleNote: "el archivo ya no existe en disco",
              };
            }
            if (stat.error) return tab;
            if (stat.mtimeMs !== expected) {
              return { ...tab, stale: true, staleNote: "el archivo cambió en disco" };
            }
            return tab.stale ? { ...tab, stale: false, staleNote: null } : tab;
          }),
        );
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [open, activeId, root, activeTab?.mtimeMs, activeTab?.path, activeTab?.saving]);

  // Guards de pestañas/diálogos que ya no existen.
  useEffect(() => {
    if (pending && !tabs.some((tab) => tab.id === pending.id)) setPending(null);
  }, [pending, tabs]);

  // Atajos del panel: Ctrl/⌘+S guarda (si el foco no está en CodeMirror) y Ctrl/⌘+P busca.
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || pending || createOpen) return;
      const key = event.key.toLowerCase();
      if (key === "s") {
        if (event.defaultPrevented) return;
        const target = event.target;
        if (target instanceof HTMLElement && target.closest(".cm-editor")) return;
        event.preventDefault();
        if (activeId) void saveFromEditor(activeId);
      } else if (key === "p") {
        event.preventDefault();
        openQuickOpen();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, activeId, saveFromEditor, openQuickOpen, pending, createOpen]);

  // Esc cierra el panel solo si no hay un diálogo/paleta delante y el foco no está en el editor.
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (pending || quickOpen || createOpen) return;
      const target = event.target;
      if (target instanceof HTMLElement && target.closest(".cm-editor")) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      onClose();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [open, onClose, pending, quickOpen, createOpen]);

  /** Arrastre del borde izquierdo: ancho = borde derecho del contenedor − clientX. */
  const startResize = (event: ReactPointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    const right =
      panelRef.current?.parentElement?.getBoundingClientRect().right ?? window.innerWidth;
    const onMove = (move: PointerEvent) => {
      widthRef.current = clampEditorWidth(right - move.clientX);
      setWidth(widthRef.current);
    };
    const stop = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", stop);
      window.removeEventListener("pointercancel", stop);
      document.body.style.userSelect = "";
      document.body.style.cursor = "";
      resizeCleanup.current = null;
      saveEditorWidth(widthRef.current);
    };
    resizeCleanup.current = stop;
    document.body.style.userSelect = "none";
    document.body.style.cursor = "col-resize";
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", stop);
    window.addEventListener("pointercancel", stop);
  };

  const toggleWrap = () => {
    if (!activeTab) return;
    updateTab(activeTab.id, { wrap: !activeTab.wrap });
  };

  // ---- Diálogo de confirmación (cerrar, conflicto, recargar) ----
  let confirm: { title: string; message: string; actions: ConfirmAction[] } | null = null;
  if (pendingTab && pending) {
    const name = pendingTab.rel || pendingTab.path;
    if (pending.kind === "close") {
      confirm = {
        title: "Cerrar pestaña sin guardar",
        message: `«${name}» tiene cambios sin guardar.`,
        actions: [
          {
            label: "Guardar y cerrar",
            tone: "primary",
            onClick: async () => {
              const result = await saveTab(pendingTab.id);
              if (result.ok) {
                setPending(null);
                removeTab(pendingTab.id);
              } else if (result.conflict) {
                setPending({
                  kind: "conflict",
                  id: pendingTab.id,
                  reason: result.error,
                });
              } else {
                setPending(null);
              }
            },
          },
          {
            label: "Descartar",
            tone: "danger",
            onClick: () => {
              setPending(null);
              removeTab(pendingTab.id);
            },
          },
        ],
      };
    } else if (pending.kind === "conflict") {
      confirm = {
        title: "El archivo cambió en disco",
        message: `«${name}» se modificó fuera de la app${pending.reason ? `: ${pending.reason}` : "."} ¿Sobrescribir con tu versión o recargar la de disco?`,
        actions: [
          {
            label: "Sobrescribir",
            tone: "danger",
            onClick: async () => {
              await saveTab(pendingTab.id, true);
              setPending(null);
            },
          },
          {
            label: "Recargar",
            tone: "primary",
            onClick: async () => {
              await reloadTab(pendingTab.id, true);
              setPending(null);
            },
          },
        ],
      };
    } else {
      confirm = {
        title: "Recargar el archivo",
        message: `«${name}» tiene cambios sin guardar y se perderán al recargar.`,
        actions: [
          {
            label: "Recargar",
            tone: "danger",
            onClick: async () => {
              await reloadTab(pendingTab.id, true);
              setPending(null);
            },
          },
        ],
      };
    }
  }

  return (
    <aside
      ref={panelRef}
      aria-hidden={!open}
      style={{ width }}
      className={`absolute inset-y-0 right-0 z-30 min-h-0 max-w-[85%] flex-col border-l border-zinc-700 bg-zinc-950/95 shadow-2xl shadow-black/60 backdrop-blur-sm ${
        open ? "flex" : "hidden"
      }`}
    >
      {/* Borde redimensionable */}
      <div
        onPointerDown={startResize}
        title="Arrastra para cambiar el ancho"
        className="group absolute inset-y-0 left-0 z-10 w-1.5 cursor-col-resize"
      >
        <div className="mx-auto h-full w-px bg-zinc-800 transition group-hover:bg-amber-500/60" />
        <GripVertical
          size={12}
          className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 text-zinc-600 opacity-0 transition group-hover:opacity-100"
        />
      </div>

      {/* Cabecera */}
      <header className="flex shrink-0 items-center justify-between gap-3 border-b border-zinc-800 py-2 pl-4 pr-3">
        <div className="flex min-w-0 items-baseline gap-2">
          <span className="shrink-0 font-mono text-[0.6875rem] uppercase tracking-widest text-zinc-500">
            Archivos
          </span>
          {activeTab && (
            <span className="truncate font-mono text-[0.6875rem] text-zinc-500">
              · {activeTab.rel || activeTab.path}
            </span>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-0.5">
          <button
            onClick={() => activeTab && void saveFromEditor(activeTab.id)}
            disabled={!activeTab || !activeDirty || activeReadOnly || activeTab.saving}
            title="Guardar (Ctrl/⌘+S)"
            className="rounded p-1 text-zinc-500 transition hover:bg-zinc-900 hover:text-amber-400 disabled:cursor-default disabled:opacity-30 disabled:hover:bg-transparent disabled:hover:text-zinc-500"
          >
            {activeTab?.saving ? (
              <Loader2 size={13} className="animate-spin" />
            ) : (
              <Save size={13} />
            )}
          </button>
          <button
            onClick={openQuickOpen}
            title="Ir a archivo (Ctrl/⌘+P)"
            className={`rounded p-1 transition hover:bg-zinc-900 hover:text-amber-400 ${
              quickOpen ? "text-amber-400" : "text-zinc-500"
            }`}
          >
            <Search size={13} />
          </button>
          <button
            onClick={() => {
              setCreateOpen(true);
              setCreatePath("");
              setCreateError(null);
            }}
            title="Nuevo archivo"
            className="rounded p-1 text-zinc-500 transition hover:bg-zinc-900 hover:text-amber-400"
          >
            <FilePlus2 size={13} />
          </button>
          <button
            onClick={() => activeTab && requestReload(activeTab)}
            disabled={!activeTab}
            title="Recargar el archivo desde disco"
            className="rounded p-1 text-zinc-500 transition hover:bg-zinc-900 hover:text-amber-400 disabled:cursor-default disabled:opacity-30 disabled:hover:bg-transparent disabled:hover:text-zinc-500"
          >
            <RotateCcw size={13} />
          </button>
          <button
            onClick={toggleWrap}
            disabled={!activeTab}
            title={activeTab?.wrap ? "Desactivar el ajuste de línea" : "Ajustar las líneas"}
            className={`rounded p-1 transition hover:bg-zinc-900 disabled:cursor-default disabled:opacity-30 ${
              activeTab?.wrap ? "text-amber-400" : "text-zinc-500 hover:text-amber-400"
            }`}
          >
            <WrapText size={13} />
          </button>
          <button
            onClick={() => setRefreshToken((value) => value + 1)}
            title="Refrescar el árbol"
            className="rounded p-1 text-zinc-500 transition hover:bg-zinc-900 hover:text-amber-400"
          >
            <RefreshCw size={13} />
          </button>
          <button
            onClick={onClose}
            title="Cerrar (ESC)"
            className="rounded p-1 text-zinc-500 transition hover:bg-zinc-900 hover:text-amber-400"
          >
            <X size={13} />
          </button>
        </div>
      </header>

      {/* Pestañas */}
      {tabs.length > 0 && (
        <div className="flex shrink-0 items-stretch overflow-x-auto overscroll-contain border-b border-zinc-800 bg-zinc-950/70">
          {tabs.map((tab) => {
            const active = tab.id === activeId;
            const dirty = tab.text !== tab.saved;
            return (
              <div
                key={tab.id}
                className={`group flex max-w-[14rem] shrink-0 items-center border-r border-zinc-800/80 ${
                  active
                    ? "border-t-2 border-t-amber-500 bg-zinc-900/80"
                    : "border-t-2 border-t-transparent hover:bg-zinc-900/40"
                }`}
              >
                <button
                  type="button"
                  onClick={() => setActiveId(tab.id)}
                  title={tab.rel || tab.path}
                  className={`min-w-0 flex-1 truncate py-1.5 pl-2.5 pr-1 text-left font-mono text-[0.6875rem] ${
                    active ? "text-zinc-100" : "text-zinc-500 group-hover:text-zinc-300"
                  }`}
                >
                  {baseName(tab.rel || tab.path)}
                </button>
                {dirty && <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-amber-400" />}
                {tab.error && <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-red-500" />}
                <button
                  type="button"
                  onClick={() => closeTab(tab.id)}
                  title="Cerrar pestaña"
                  className="mr-1 shrink-0 rounded p-0.5 text-zinc-600 transition hover:bg-zinc-800 hover:text-zinc-300"
                >
                  <X size={10} />
                </button>
              </div>
            );
          })}
        </div>
      )}

      {/* Barra de estado del archivo activo */}
      {activeTab && (
        <div className="flex shrink-0 items-center gap-2 border-b border-zinc-800/70 bg-zinc-950/60 px-3 py-1 font-mono text-[0.625rem] text-zinc-600">
          <span className="min-w-0 truncate" title={activeTab.rel || activeTab.path}>
            {activeTab.rel || activeTab.path}
          </span>
          <span className="ml-auto flex shrink-0 items-center gap-2 uppercase tracking-wider">
            {notice && <span className="normal-case text-emerald-500">{notice}</span>}
            {activeTab.saving && (
              <span className="flex items-center gap-1 text-amber-500">
                <Loader2 size={9} className="animate-spin" /> guardando
              </span>
            )}
            {activeDirty && <span className="text-amber-500">sin guardar</span>}
            {activeTab.eol === "crlf" && <span title="Fin de línea CRLF">CRLF</span>}
            {activeTab.bom && <span title="El archivo tiene BOM UTF-8">BOM</span>}
            {activeTab.size > 0 && <span>{formatSize(activeTab.size)}</span>}
            {activeReadOnly && <span className="text-amber-600/80">solo lectura</span>}
          </span>
        </div>
      )}

      {/* Árbol + editor */}
      <div className="flex min-h-0 flex-1">
        <FileTree
          root={root}
          enabled={hasOpened}
          refreshToken={refreshToken}
          activePath={activeTab?.path ?? null}
          dirtyPaths={dirtyPaths}
          onOpenFile={(path) => void openFile(path)}
        />

        <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
          {tabs.map((tab) => {
            const active = tab.id === activeId;
            return (
              <div
                key={`${tab.id}:${tab.loadToken}`}
                className={`min-h-0 flex-1 ${active ? "flex flex-col" : "hidden"}`}
              >
                {tab.error ? (
                  <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 px-6 text-center">
                    <AlertTriangle size={18} className="text-red-400" />
                    <div className="font-mono text-[0.75rem] uppercase tracking-wider text-red-400">
                      no se pudo abrir
                    </div>
                    <div className="max-w-md break-words font-mono text-[0.6875rem] leading-relaxed text-zinc-500">
                      {tab.error}
                    </div>
                  </div>
                ) : tab.binary ? (
                  <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 px-6 text-center">
                    <FileText size={18} className="text-zinc-600" />
                    <div className="font-mono text-[0.75rem] uppercase tracking-wider text-zinc-500">
                      archivo binario
                    </div>
                    <div className="font-mono text-[0.6875rem] text-zinc-600">
                      {formatSize(tab.size)} · el visor solo muestra texto UTF-8
                    </div>
                  </div>
                ) : (
                  <div className="flex min-h-0 flex-1 flex-col">
                    {tab.stale && (
                      <div className="flex shrink-0 items-center gap-2 border-b border-amber-500/30 bg-amber-500/5 px-3 py-1 font-mono text-[0.625rem] text-amber-500">
                        <AlertTriangle size={11} className="shrink-0" />
                        <span className="min-w-0 flex-1 truncate">
                          {tab.staleNote ?? "el archivo cambió en disco"}
                          {tab.text !== tab.saved ? " · tienes cambios sin guardar" : ""}
                        </span>
                        <button
                          type="button"
                          onClick={() => requestReload(tab)}
                          className="shrink-0 rounded border border-amber-500/40 px-1.5 py-0.5 text-[0.5625rem] uppercase tracking-wider transition hover:bg-amber-500/10"
                        >
                          recargar
                        </button>
                      </div>
                    )}
                    {tab.saveError && (
                      <div className="flex shrink-0 items-center gap-2 border-b border-red-500/30 bg-red-500/5 px-3 py-1 font-mono text-[0.625rem] text-red-300">
                        <span className="min-w-0 flex-1 break-words">{tab.saveError}</span>
                        <button
                          type="button"
                          onClick={() => updateTab(tab.id, { saveError: null })}
                          title="Descartar el aviso"
                          className="shrink-0 rounded p-0.5 transition hover:bg-red-500/10"
                        >
                          <X size={10} />
                        </button>
                      </div>
                    )}
                    {tab.truncated && (
                      <div className="shrink-0 border-b border-amber-500/20 bg-amber-500/5 px-3 py-1 font-mono text-[0.625rem] text-amber-600/90">
                        archivo grande: solo se muestran los primeros 1 MiB (solo lectura)
                      </div>
                    )}
                    <div className="min-h-0 flex-1">
                      <CodeEditor
                        doc={tab.text}
                        language={languageOf(tab.rel || tab.path)}
                        readOnly={tab.readOnly}
                        wrap={tab.wrap}
                        active={active}
                        visible={open}
                        onChange={(value) => updateTab(tab.id, { text: value, saveError: null })}
                        onSave={() => void saveFromEditor(tab.id)}
                      />
                    </div>
                  </div>
                )}
              </div>
            );
          })}
          {!activeTab && (
            <div className="grid min-h-0 flex-1 place-items-center px-6 text-center">
              <div className="space-y-2">
                <FileText size={22} className="mx-auto text-zinc-700" />
                <div className="font-mono text-[0.6875rem] uppercase tracking-widest text-zinc-600">
                  abre un archivo del proyecto
                </div>
                <div className="font-mono text-[0.625rem] text-zinc-700">
                  las pestañas no se pierden al cerrar el panel
                </div>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Ir a archivo */}
      {quickOpen && (
        <div
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) setQuickOpen(false);
          }}
          className="absolute inset-0 z-20 flex items-start justify-center bg-black/50 p-6 backdrop-blur-sm"
        >
          <div className="flex w-full max-w-xl flex-col overflow-hidden rounded border border-zinc-700 bg-zinc-950 shadow-2xl shadow-black/70">
            <div className="flex items-center gap-2 border-b border-zinc-800 px-3 py-2">
              <Search size={12} className="shrink-0 text-zinc-600" />
              <input
                autoFocus
                value={quickQuery}
                onChange={(event) => setQuickQuery(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "ArrowDown") {
                    event.preventDefault();
                    setQuickIndex((index) =>
                      Math.min(index + 1, Math.max(quickResults.length - 1, 0)),
                    );
                  } else if (event.key === "ArrowUp") {
                    event.preventDefault();
                    setQuickIndex((index) => Math.max(index - 1, 0));
                  } else if (event.key === "Enter") {
                    const entry = quickResults[quickIndex];
                    if (entry) chooseQuick(entry);
                  } else if (event.key === "Escape") {
                    event.preventDefault();
                    event.stopPropagation();
                    setQuickOpen(false);
                  }
                }}
                placeholder="ruta o nombre de archivo…"
                spellCheck={false}
                className="min-w-0 flex-1 bg-transparent font-mono text-[0.75rem] text-zinc-200 outline-none placeholder:text-zinc-600"
              />
              {quickLoading && <Loader2 size={12} className="animate-spin text-zinc-600" />}
              <button
                type="button"
                onClick={() => setQuickOpen(false)}
                title="Cerrar (ESC)"
                className="rounded p-0.5 text-zinc-600 transition hover:bg-zinc-800 hover:text-zinc-300"
              >
                <X size={12} />
              </button>
            </div>
            <div className="max-h-80 overflow-y-auto overscroll-contain py-1">
              {!quickQuery.trim() ? (
                <div className="px-3 py-3 font-mono text-[0.6875rem] text-zinc-600">
                  escribe parte de una ruta para buscar en el workspace
                </div>
              ) : quickError ? (
                <div className="break-words px-3 py-3 font-mono text-[0.6875rem] text-red-400">
                  {quickError}
                </div>
              ) : quickResults.length === 0 && !quickLoading ? (
                <div className="px-3 py-3 font-mono text-[0.6875rem] text-zinc-600">
                  sin coincidencias
                </div>
              ) : (
                quickResults.map((entry, index) => (
                  <button
                    key={entry.path}
                    type="button"
                    onMouseEnter={() => setQuickIndex(index)}
                    onClick={() => chooseQuick(entry)}
                    title={entry.rel}
                    className={`flex w-full items-center gap-2 px-3 py-1.5 text-left font-mono text-[0.6875rem] transition ${
                      index === quickIndex
                        ? "bg-zinc-800/70 text-zinc-100"
                        : "text-zinc-400 hover:bg-zinc-900/60"
                    }`}
                  >
                    <FileText size={11} className="shrink-0 text-zinc-600" />
                    <span className="min-w-0 truncate">{baseName(entry.rel)}</span>
                    {dirOf(entry.rel) && (
                      <span className="ml-auto min-w-0 truncate text-[0.625rem] text-zinc-600">
                        {dirOf(entry.rel)}
                      </span>
                    )}
                  </button>
                ))
              )}
            </div>
            <div className="border-t border-zinc-800/70 px-3 py-1 font-mono text-[0.5625rem] uppercase tracking-wider text-zinc-700">
              ↑↓ mover · enter abrir · esc cerrar
            </div>
          </div>
        </div>
      )}

      {/* Nuevo archivo */}
      {createOpen && (
        <div
          onMouseDown={(event) => {
            if (event.target === event.currentTarget && !createBusy) setCreateOpen(false);
          }}
          className="absolute inset-0 z-20 flex items-start justify-center bg-black/50 p-6 backdrop-blur-sm"
        >
          <div className="flex w-full max-w-md flex-col overflow-hidden rounded border border-zinc-700 bg-zinc-950 shadow-2xl shadow-black/70">
            <div className="flex items-center gap-2 border-b border-zinc-800 px-3 py-2">
              <FilePlus2 size={12} className="shrink-0 text-amber-500" />
              <span className="font-mono text-[0.75rem] uppercase tracking-widest text-zinc-200">
                Nuevo archivo
              </span>
              <button
                type="button"
                disabled={createBusy}
                onClick={() => setCreateOpen(false)}
                title="Cerrar (ESC)"
                className="ml-auto rounded p-0.5 text-zinc-600 transition hover:bg-zinc-800 hover:text-zinc-300 disabled:opacity-40"
              >
                <X size={12} />
              </button>
            </div>
            <div className="space-y-2 px-3 py-3">
              <input
                autoFocus
                value={createPath}
                onChange={(event) => {
                  setCreatePath(event.target.value);
                  setCreateError(null);
                }}
                onKeyDown={(event: ReactKeyboardEvent<HTMLInputElement>) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    void createNew();
                  } else if (event.key === "Escape") {
                    event.preventDefault();
                    event.stopPropagation();
                    if (!createBusy) setCreateOpen(false);
                  }
                }}
                placeholder="ruta/nueva.txt (relativa al workspace)"
                spellCheck={false}
                disabled={createBusy}
                className="w-full rounded border border-zinc-800 bg-zinc-900 px-2 py-1.5 font-mono text-[0.75rem] text-zinc-200 outline-none placeholder:text-zinc-600 focus:border-amber-600/60 disabled:opacity-60"
              />
              {createError && (
                <div className="break-words font-mono text-[0.625rem] text-red-400">
                  {createError}
                </div>
              )}
              <div className="flex justify-end gap-2 pt-1">
                <button
                  type="button"
                  disabled={createBusy}
                  onClick={() => setCreateOpen(false)}
                  className="rounded border border-zinc-800 px-3 py-1 font-mono text-[0.625rem] uppercase tracking-wider text-zinc-500 transition hover:bg-zinc-900 hover:text-zinc-300 disabled:opacity-40"
                >
                  Cancelar
                </button>
                <button
                  type="button"
                  disabled={createBusy}
                  onClick={() => void createNew()}
                  className="flex items-center gap-1.5 rounded border border-amber-500/40 bg-amber-500/10 px-3 py-1 font-mono text-[0.625rem] uppercase tracking-wider text-amber-300 transition hover:bg-amber-500/20 disabled:cursor-wait disabled:opacity-50"
                >
                  {createBusy && <Loader2 size={10} className="animate-spin" />}
                  Crear
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      <ConfirmDialog
        open={confirm !== null}
        title={confirm?.title ?? ""}
        message={confirm?.message}
        actions={confirm?.actions ?? []}
        onCancel={() => setPending(null)}
      />
    </aside>
  );
});

export default FilesPanel;
