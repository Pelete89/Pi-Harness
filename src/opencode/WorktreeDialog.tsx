/**
 * Diálogo de **worktrees** del proyecto (V7 reducida).
 *
 * Lista los worktrees (`GET /api/worktree`, que incluye el repo principal), crea
 * uno nuevo con **nombre + rama existente** (sin `from` ni ruta manual) y permite
 * abrirlo en la app o borrarlo. Borrar va con confirmación en dos pasos y, si el
 * worktree tiene cambios sin commitear, el servidor responde `WorktreeError`: se
 * ofrece entonces **forzar** (el `forceRequired` del error no es fiable).
 *
 * Nunca se borra el worktree en el que estás: se desactiva el botón.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import { ExternalLink, GitBranch, Loader2, Plus, RefreshCw, Trash2, X } from "lucide-react";
import type { OcClient } from "./lib/api";
import {
  baseName,
  createWorktree,
  describeWorktreeError,
  listBranches,
  listWorktrees,
  removeWorktree,
  worktreeError,
  type OcWorktree,
} from "./lib/worktree";

interface Props {
  open: boolean;
  onClose: () => void;
  client: OcClient | null;
  /** Proyecto dueño de los worktrees (el de la sesión abierta). */
  projectID: string | null;
  /** Directorio del repo principal. */
  baseDirectory: string | null;
  /** Directorio en el que está la app ahora (para no borrarlo). */
  currentDirectory: string | null;
  /** Abre el worktree en la app (cambia de directorio). */
  onOpenWorktree: (directory: string) => void;
}

const inputClass =
  "w-full rounded border border-zinc-800 bg-zinc-950 px-2 py-1.5 font-mono text-xs text-zinc-200 outline-none placeholder:text-zinc-700 focus:border-amber-500/60";

export default function WorktreeDialog({
  open,
  onClose,
  client,
  projectID,
  baseDirectory,
  currentDirectory,
  onOpenWorktree,
}: Props) {
  const [items, setItems] = useState<OcWorktree[]>([]);
  const [branches, setBranches] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [branch, setBranch] = useState("");
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [forceFor, setForceFor] = useState<{ directory: string; message: string } | null>(null);
  const [created, setCreated] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!client || !projectID) return;
    setLoading(true);
    setError(null);
    try {
      const [list, branchNames] = await Promise.all([
        listWorktrees(client, projectID),
        baseDirectory ? listBranches(client, baseDirectory).catch(() => [] as string[]) : Promise.resolve([]),
      ]);
      setItems(list);
      setBranches(branchNames);
      setBranch((current) => current || branchNames[0] || "");
    } catch (cause) {
      setError(describeWorktreeError(cause));
    } finally {
      setLoading(false);
    }
  }, [baseDirectory, client, projectID]);

  useEffect(() => {
    if (!open) return;
    setName("");
    setCreated(null);
    setError(null);
    setForceFor(null);
    setConfirmDelete(null);
    void load();
  }, [open, load]);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopImmediatePropagation();
      onClose();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [open, onClose]);

  const mainRepo = useMemo(
    () => items.find((item) => item.strategy !== "git")?.directory ?? baseDirectory,
    [baseDirectory, items],
  );

  const create = useCallback(async () => {
    if (!client || !projectID) return;
    setBusy("create");
    setError(null);
    setCreated(null);
    try {
      const worktree = await createWorktree(client, {
        projectID,
        name: name.trim() || undefined,
        branch: branch || undefined,
      });
      setCreated(worktree.directory);
      setName("");
      await load();
    } catch (cause) {
      setError(describeWorktreeError(cause));
    } finally {
      setBusy(null);
    }
  }, [branch, client, load, name, projectID]);

  const remove = useCallback(
    async (directory: string, force: boolean) => {
      if (!client || !projectID) return;
      setBusy(directory);
      setError(null);
      try {
        await removeWorktree(client, { projectID, directory, force });
        setConfirmDelete(null);
        setForceFor(null);
        if (created === directory) setCreated(null);
        await load();
      } catch (cause) {
        const info = worktreeError(cause);
        setConfirmDelete(null);
        if (info) setForceFor({ directory, message: info.message });
        else setError(describeWorktreeError(cause));
      } finally {
        setBusy(null);
      }
    },
    [client, created, load, projectID],
  );

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-[82] flex items-center justify-center bg-black/70 p-6 backdrop-blur-sm"
      onMouseDown={(event) => {
        event.stopPropagation();
        onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Worktrees del proyecto"
        onMouseDown={(event) => event.stopPropagation()}
        className="w-[min(96vw,640px)] rounded border border-zinc-700 bg-zinc-900 shadow-2xl shadow-black/70"
      >
        <div className="flex items-start gap-2 border-b border-zinc-800 px-4 py-2.5">
          <GitBranch size={14} className="mt-0.5 shrink-0 text-amber-400" />
          <div className="min-w-0">
            <div className="truncate font-mono text-xs tracking-widest text-zinc-300">
              WORKTREES<span className="text-amber-500"> // </span>
              {baseName(mainRepo ?? "proyecto").toUpperCase()}
            </div>
            <div className="mt-0.5 truncate font-mono text-[0.625rem] text-zinc-600">{mainRepo ?? "—"}</div>
          </div>
          <button
            type="button"
            onClick={onClose}
            title="Cerrar"
            className="ml-auto rounded p-1 text-zinc-500 transition hover:bg-zinc-800 hover:text-zinc-200"
          >
            <X size={14} />
          </button>
        </div>

        <div className="space-y-3 px-4 py-3">
          {error && (
            <p className="break-words rounded border border-red-500/40 bg-red-500/5 px-2 py-1.5 font-mono text-[0.75rem] text-red-300">
              {error}
            </p>
          )}

          {/* crear */}
          <div className="space-y-2 rounded border border-zinc-800 p-2">
            <div className="font-mono text-[0.625rem] uppercase tracking-widest text-zinc-600">nuevo worktree</div>
            <div className="flex flex-wrap items-end gap-2">
              <label className="min-w-[8rem] flex-1 space-y-1">
                <span className="font-mono text-[0.5625rem] uppercase tracking-widest text-zinc-600">nombre</span>
                <input
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  placeholder="feature-x"
                  className={inputClass}
                />
              </label>
              <label className="min-w-[8rem] flex-1 space-y-1">
                <span className="font-mono text-[0.5625rem] uppercase tracking-widest text-zinc-600">rama</span>
                <div className="flex flex-wrap gap-1">
                  <button
                    type="button"
                    onClick={() => setBranch("")}
                    className={`rounded border px-2 py-1 font-mono text-[0.6875rem] transition ${
                      branch === ""
                        ? "border-amber-500/60 bg-amber-500/10 text-amber-300"
                        : "border-zinc-800 text-zinc-400 hover:border-zinc-700"
                    }`}
                    title="Detached HEAD en el commit actual"
                  >
                    ninguna
                  </button>
                  {branches.slice(0, 8).map((item) => (
                    <button
                      key={item}
                      type="button"
                      onClick={() => setBranch(item)}
                      className={`rounded border px-2 py-1 font-mono text-[0.6875rem] transition ${
                        branch === item
                          ? "border-amber-500/60 bg-amber-500/10 text-amber-300"
                          : "border-zinc-800 text-zinc-400 hover:border-zinc-700"
                      }`}
                    >
                      {item}
                    </button>
                  ))}
                </div>
              </label>
              <button
                type="button"
                disabled={busy === "create" || !projectID}
                onClick={() => void create()}
                className="flex items-center gap-1.5 rounded border border-amber-600/50 bg-amber-500/10 px-3 py-1.5 font-mono text-[0.6875rem] uppercase tracking-[0.2em] text-amber-300 transition hover:bg-amber-500/20 disabled:opacity-40"
              >
                {busy === "create" ? <Loader2 size={12} className="animate-spin" /> : <Plus size={12} />} crear
              </button>
            </div>
            <p className="font-mono text-[0.5625rem] leading-relaxed text-zinc-600">
              la rama debe existir; sin rama el worktree queda en detached HEAD. se crea en el directorio de datos de
              opencode, no junto al repo.
            </p>
          </div>

          {created && (
            <div className="flex items-center gap-2 rounded border border-emerald-600/40 bg-emerald-500/5 px-2 py-1.5 font-mono text-[0.6875rem] text-emerald-300">
              <span className="min-w-0 flex-1 truncate">{created}</span>
              <button
                type="button"
                onClick={() => {
                  onOpenWorktree(created);
                  onClose();
                }}
                className="flex shrink-0 items-center gap-1 rounded border border-emerald-600/50 px-2 py-0.5 uppercase tracking-widest transition hover:bg-emerald-500/10"
              >
                <ExternalLink size={10} /> abrir
              </button>
            </div>
          )}

          {/* lista */}
          <div className="flex items-center gap-2">
            <span className="font-mono text-[0.625rem] uppercase tracking-widest text-zinc-600">
              {items.length} directorio(s)
            </span>
            <button
              type="button"
              onClick={() => void load()}
              title="Recargar"
              className="ml-auto rounded border border-zinc-800 p-1.5 text-zinc-500 transition hover:border-zinc-700 hover:text-zinc-200"
            >
              {loading ? <Loader2 size={12} className="animate-spin" /> : <RefreshCw size={12} />}
            </button>
          </div>

          <div className="space-y-1 overflow-y-auto overscroll-contain" style={{ maxHeight: "34vh" }}>
            {items.map((item) => {
              const isMain = item.strategy !== "git";
              const isCurrent = item.directory === currentDirectory;
              const confirming = confirmDelete === item.directory;
              return (
                <div
                  key={item.directory}
                  className={`flex items-center gap-2 rounded border px-2 py-1.5 ${
                    isCurrent ? "border-amber-600/40 bg-amber-500/5" : "border-zinc-800"
                  }`}
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span className="truncate font-mono text-[0.75rem] text-zinc-200">
                        {baseName(item.directory)}
                      </span>
                      {isMain ? (
                        <span className="shrink-0 rounded bg-zinc-800 px-1 py-0.5 font-mono text-[0.5rem] uppercase tracking-widest text-zinc-400">
                          repo
                        </span>
                      ) : (
                        <span className="shrink-0 rounded bg-sky-500/10 px-1 py-0.5 font-mono text-[0.5rem] uppercase tracking-widest text-sky-400">
                          worktree
                        </span>
                      )}
                      {isCurrent && (
                        <span className="shrink-0 rounded bg-amber-500/10 px-1 py-0.5 font-mono text-[0.5rem] uppercase tracking-widest text-amber-400">
                          abierto
                        </span>
                      )}
                    </div>
                    <div className="truncate font-mono text-[0.5625rem] text-zinc-600">{item.directory}</div>
                  </div>

                  {!isCurrent && (
                    <button
                      type="button"
                      onClick={() => {
                        onOpenWorktree(item.directory);
                        onClose();
                      }}
                      title="Abrir en la app (cambia de directorio)"
                      className="flex shrink-0 items-center gap-1 rounded border border-zinc-800 px-2 py-0.5 font-mono text-[0.5625rem] uppercase tracking-widest text-zinc-400 transition hover:border-amber-500/50 hover:text-amber-300"
                    >
                      <ExternalLink size={10} /> abrir
                    </button>
                  )}

                  {!isMain && (
                    <button
                      type="button"
                      disabled={isCurrent || busy === item.directory}
                      onClick={() => {
                        if (confirming) {
                          void remove(item.directory, false);
                          return;
                        }
                        setConfirmDelete(item.directory);
                        window.setTimeout(
                          () => setConfirmDelete((current) => (current === item.directory ? null : current)),
                          5000,
                        );
                      }}
                      title={isCurrent ? "no puedes borrar el worktree en el que estás" : "borrar el worktree"}
                      className={`flex shrink-0 items-center gap-1 rounded border px-2 py-0.5 font-mono text-[0.5625rem] uppercase tracking-widest transition disabled:opacity-30 ${
                        confirming
                          ? "border-red-500/60 bg-red-500/10 text-red-300"
                          : "border-zinc-800 text-zinc-500 hover:border-zinc-700 hover:text-zinc-300"
                      }`}
                    >
                      {busy === item.directory ? (
                        <Loader2 size={10} className="animate-spin" />
                      ) : (
                        <Trash2 size={10} />
                      )}
                      {confirming ? "¿seguro?" : "borrar"}
                    </button>
                  )}
                </div>
              );
            })}
          </div>

          {forceFor && (
            <div className="space-y-1.5 rounded border border-red-500/40 bg-red-500/5 px-2 py-1.5">
              <p className="break-words font-mono text-[0.6875rem] text-red-300">{forceFor.message}</p>
              <div className="flex gap-2">
                <button
                  type="button"
                  disabled={busy === forceFor.directory}
                  onClick={() => void remove(forceFor.directory, true)}
                  className="flex items-center gap-1 rounded border border-red-500/60 bg-red-500/10 px-2 py-0.5 font-mono text-[0.5625rem] uppercase tracking-widest text-red-300 transition hover:bg-red-500/20 disabled:opacity-40"
                >
                  <Trash2 size={10} /> forzar borrado (pierde cambios)
                </button>
                <button
                  type="button"
                  onClick={() => setForceFor(null)}
                  className="rounded border border-zinc-800 px-2 py-0.5 font-mono text-[0.5625rem] uppercase tracking-widest text-zinc-400 transition hover:border-zinc-700"
                >
                  cancelar
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
