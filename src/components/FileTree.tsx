/**
 * Árbol de archivos del workspace (F1 del plan de archivos).
 *
 * Carga **perezosa**: una llamada a `fs_list` por directorio expandido, con caché en
 * memoria. La raíz se pide con `path: ""` (Rust expande `~`). El filtro es local sobre lo
 * ya cargado; la búsqueda global (`fs_find`) llega en F3.
 */

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  ChevronDown,
  ChevronRight,
  Eye,
  EyeOff,
  FileText,
  Folder,
  FolderOpen,
  Link2,
  Loader2,
  Search,
} from "lucide-react";
import { listDir, type FsEntry } from "../lib/files";

interface DirNode {
  /** Clave del nodo (la ruta con la que se pidió). */
  path: string;
  entries: FsEntry[];
  loading: boolean;
  error: string | null;
}

interface Props {
  root: string;
  /** No se hace ninguna llamada hasta la primera apertura del panel. */
  enabled: boolean;
  /** Cambiarlo recarga la raíz y los directorios expandidos. */
  refreshToken: number;
  activePath: string | null;
  /** Rutas con cambios sin guardar (F2; en F1 va vacío). */
  dirtyPaths: Set<string>;
  onOpenFile: (path: string) => void;
}

export default function FileTree({
  root,
  enabled,
  refreshToken,
  activePath,
  dirtyPaths,
  onOpenFile,
}: Props) {
  const [dirs, setDirs] = useState<Record<string, DirNode>>({});
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [filter, setFilter] = useState("");
  const [showIgnored, setShowIgnored] = useState(false);

  const generation = useRef(0);
  const rootRef = useRef(root);
  const expandedRef = useRef(expanded);

  useEffect(() => {
    expandedRef.current = expanded;
  }, [expanded]);

  const loadDir = useCallback(
    async (key: string, apiPath: string, gen: number) => {
      setDirs((prev) => ({
        ...prev,
        [key]: {
          path: key,
          entries: prev[key]?.entries ?? [],
          loading: true,
          error: null,
        },
      }));
      try {
        const listing = await listDir(root, apiPath);
        if (gen !== generation.current) return;
        setDirs((prev) => ({
          ...prev,
          [key]: {
            path: key,
            entries: listing.entries,
            loading: false,
            error: listing.error,
          },
        }));
      } catch (cause) {
        if (gen !== generation.current) return;
        setDirs((prev) => ({
          ...prev,
          [key]: {
            path: key,
            entries: [],
            loading: false,
            error: String((cause as Error)?.message ?? cause),
          },
        }));
      }
    },
    [root],
  );

  // Raíz nueva o refresco: se recarga la raíz y, si no cambió, los directorios abiertos.
  useEffect(() => {
    if (!enabled) return;
    const rootChanged = rootRef.current !== root;
    rootRef.current = root;
    generation.current += 1;
    const gen = generation.current;
    const toReload = rootChanged ? [] : Array.from(expandedRef.current);

    if (rootChanged) {
      expandedRef.current = new Set();
      setExpanded(new Set());
    }
    setDirs({});
    void loadDir(root, "", gen);
    for (const key of toReload) void loadDir(key, key, gen);
  }, [root, enabled, refreshToken, loadDir]);

  const toggleDir = (entry: FsEntry) => {
    if (!entry.dir || entry.symlink) return;
    if (expanded.has(entry.path)) {
      setExpanded((prev) => {
        const next = new Set(prev);
        next.delete(entry.path);
        return next;
      });
      return;
    }
    setExpanded((prev) => new Set(prev).add(entry.path));
    if (!dirs[entry.path]) void loadDir(entry.path, entry.path, generation.current);
  };

  const query = filter.trim().toLowerCase();
  const results = useMemo(() => {
    if (!query) return [];
    const seen = new Set<string>();
    const out: FsEntry[] = [];
    for (const node of Object.values(dirs)) {
      for (const entry of node.entries) {
        if (entry.dir || seen.has(entry.path)) continue;
        seen.add(entry.path);
        if (entry.rel.toLowerCase().includes(query)) out.push(entry);
      }
    }
    return out.sort((a, b) => a.rel.localeCompare(b.rel)).slice(0, 200);
  }, [dirs, query]);

  const visible = (entries: FsEntry[]) =>
    showIgnored ? entries : entries.filter((entry) => !entry.ignored);

  const row = (entry: FsEntry, depth: number) => {
    const isOpen = expanded.has(entry.path);
    const isActive = !entry.dir && entry.path === activePath;
    const dirty = !entry.dir && dirtyPaths.has(entry.path);
    const blocked = entry.dir && entry.symlink;
    const FolderIcon = isOpen ? FolderOpen : Folder;

    return (
      <button
        key={entry.path}
        type="button"
        onClick={() => (entry.dir ? toggleDir(entry) : onOpenFile(entry.path))}
        title={blocked ? `${entry.rel} (enlace simbólico: no se expande)` : entry.rel}
        className={`flex w-full items-center gap-1 rounded-sm py-1 pr-2 text-left font-mono text-[0.75rem] transition ${
          isActive
            ? "bg-amber-500/10 text-amber-300"
            : "text-zinc-400 hover:bg-zinc-900/70 hover:text-zinc-200"
        } ${blocked ? "cursor-default" : ""}`}
        style={{ paddingLeft: `${0.5 + depth * 0.8}rem` }}
      >
        {entry.dir ? (
          blocked ? (
            <Link2 size={11} className="shrink-0 text-zinc-600" />
          ) : isOpen ? (
            <ChevronDown size={11} className="shrink-0 text-zinc-600" />
          ) : (
            <ChevronRight size={11} className="shrink-0 text-zinc-600" />
          )
        ) : (
          <span className="w-[11px] shrink-0" />
        )}
        {entry.dir ? (
          <FolderIcon size={12} className={`shrink-0 ${isOpen ? "text-amber-500/80" : "text-zinc-500"}`} />
        ) : (
          <FileText size={11} className="shrink-0 text-zinc-600" />
        )}
        <span className="min-w-0 truncate">{entry.name}</span>
        {entry.ignored && (
          <span className="ml-1 shrink-0 text-[0.5625rem] uppercase tracking-wider text-zinc-700">
            ign
          </span>
        )}
        {dirty && <span className="ml-auto h-1.5 w-1.5 shrink-0 rounded-full bg-amber-400" />}
      </button>
    );
  };

  const renderDir = (key: string, depth: number): ReactNode => {
    const node = dirs[key];
    if (!node) return null;
    const entries = visible(node.entries);
    return (
      <>
        {entries.map((entry) => (
          <div key={entry.path}>
            {row(entry, depth)}
            {entry.dir &&
              !entry.symlink &&
              expanded.has(entry.path) &&
              renderDir(entry.path, depth + 1)}
          </div>
        ))}
        {node.loading && (
          <div
            className="flex items-center gap-1.5 py-1 font-mono text-[0.6875rem] text-zinc-600"
            style={{ paddingLeft: `${0.5 + depth * 0.8 + 1}rem` }}
          >
            <Loader2 size={10} className="animate-spin" />
            cargando…
          </div>
        )}
        {node.error && (
          <div
            className="py-1 pr-2 font-mono text-[0.6875rem] leading-snug text-red-400/90"
            style={{ paddingLeft: `${0.5 + depth * 0.8 + 1}rem` }}
          >
            {node.error}
          </div>
        )}
      </>
    );
  };

  const rootNode = dirs[root];

  return (
    <div className="flex h-full min-h-0 w-60 shrink-0 flex-col border-r border-zinc-800 bg-zinc-950/60">
      <div className="space-y-1.5 border-b border-zinc-800/80 p-2">
        <div className="flex items-center gap-1.5 rounded border border-zinc-800 bg-zinc-900/60 px-2 py-1 focus-within:border-amber-600/50">
          <Search size={11} className="shrink-0 text-zinc-600" />
          <input
            value={filter}
            onChange={(event) => setFilter(event.target.value)}
            placeholder="filtrar…"
            spellCheck={false}
            className="min-w-0 flex-1 bg-transparent font-mono text-[0.6875rem] text-zinc-300 outline-none placeholder:text-zinc-600"
          />
        </div>
        <button
          type="button"
          onClick={() => setShowIgnored((value) => !value)}
          title={showIgnored ? "Ocultar node_modules, .git, target…" : "Mostrar ignorados"}
          className={`flex items-center gap-1.5 rounded px-1.5 py-0.5 font-mono text-[0.625rem] uppercase tracking-wider transition hover:bg-zinc-900 ${
            showIgnored ? "text-amber-400" : "text-zinc-600 hover:text-zinc-400"
          }`}
        >
          {showIgnored ? <Eye size={11} /> : <EyeOff size={11} />}
          {showIgnored ? "ver todo" : "ignorados ocultos"}
        </button>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain py-1">
        {!enabled && (
          <div className="px-3 py-2 font-mono text-[0.6875rem] text-zinc-600">
            abre el panel para cargar el árbol
          </div>
        )}
        {enabled && query && (
          <>
            <div className="px-2 pb-1 font-mono text-[0.625rem] uppercase tracking-wider text-zinc-600">
              {results.length} coincidencia{results.length === 1 ? "" : "s"} · solo en lo cargado
            </div>
            {results.length === 0 ? (
              <div className="px-3 py-2 font-mono text-[0.6875rem] text-zinc-600">
                sin coincidencias
              </div>
            ) : (
              results.map((entry) => row(entry, 0))
            )}
          </>
        )}
        {enabled && !query && (
          <>
            {!rootNode && (
              <div className="flex items-center gap-1.5 px-3 py-2 font-mono text-[0.6875rem] text-zinc-600">
                <Loader2 size={11} className="animate-spin" />
                cargando workspace…
              </div>
            )}
            {rootNode && renderDir(root, 0)}
            {rootNode && !rootNode.loading && !rootNode.error && visible(rootNode.entries).length === 0 && (
              <div className="px-3 py-2 font-mono text-[0.6875rem] text-zinc-600">
                workspace vacío
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
