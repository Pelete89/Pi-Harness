/**
 * Panel de cambios del proyecto para **Pi**: dos vistas en un mismo diálogo.
 *
 * - **sin commitear**: el working tree (`git status` + `git diff HEAD`), que es lo que
 *   hace un `git add`/`commit` desaparecer.
 * - **historial**: los últimos commits (`git log`) y, al elegir uno, su diff (`git show`).
 *
 * Todo es **solo lectura** y vive en Rust (`src-tauri/src/git.rs`). El render del patch y
 * del diálogo es el panel compartido (`components/DiffPanel.tsx`); aquí solo se decide qué
 * enseñar y se pinta la lista de commits como columna lateral.
 */

import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { History, Loader2, RefreshCw } from "lucide-react";
import DiffPanel from "./DiffPanel";
import type { DiffFile } from "../lib/diffView";
import { commitDiffFiles, gitDiff, gitLog, gitShow, gitStatus, toDiffFiles, type GitCommit } from "../lib/git";

type Mode = "worktree" | "history";

interface Props {
  open: boolean;
  onClose: () => void;
  /** Directorio del proyecto. */
  workspace: string;
  /** Cambiarlo recarga lo que esté abierto (p. ej. al terminar un turno). */
  refreshToken?: number;
  /** Abre una ruta del diff en el panel de archivos. */
  onOpenFile?: (path: string) => void;
}

export default function ChangesPanel({
  open,
  onClose,
  workspace,
  refreshToken = 0,
  onOpenFile,
}: Props) {
  const [mode, setMode] = useState<Mode>("worktree");
  const [files, setFiles] = useState<DiffFile[]>([]);
  const [branch, setBranch] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [commits, setCommits] = useState<GitCommit[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [commitFiles, setCommitFiles] = useState<DiffFile[]>([]);
  const [commitError, setCommitError] = useState<string | null>(null);
  const [commitLoading, setCommitLoading] = useState(false);

  /** Working tree: estado + diff. */
  const loadWorktree = useCallback(async () => {
    if (!workspace) return;
    setLoading(true);
    setError(null);
    try {
      const [status, diff] = await Promise.all([gitStatus(workspace), gitDiff(workspace)]);
      if (!status.repo && !diff.repo) {
        setFiles([]);
        setBranch(null);
        setError(status.error ?? diff.error ?? "este directorio no es un repositorio git");
        return;
      }
      setBranch(status.branch);
      setFiles(toDiffFiles(status, diff));
      if (diff.error) setError(diff.error);
    } catch (cause) {
      setFiles([]);
      setError(String((cause as Error)?.message ?? cause));
    } finally {
      setLoading(false);
    }
  }, [workspace]);

  /** Historial: lista de commits (sin tocar el commit seleccionado). */
  const loadLog = useCallback(async () => {
    if (!workspace) return;
    try {
      const log = await gitLog(workspace);
      setCommits(log.commits);
      if (log.error) setCommitError(log.error);
      else setCommitError(null);
      // Si el commit seleccionado ya no está (p. ej. reescritura), se elige el primero.
      setSelected((current) => (current && log.commits.some((c) => c.hash === current) ? current : null));
    } catch (cause) {
      setCommits([]);
      setCommitError(String((cause as Error)?.message ?? cause));
    }
  }, [workspace]);

  const loadCommit = useCallback(
    async (hash: string) => {
      if (!workspace) return;
      setCommitLoading(true);
      setCommitError(null);
      try {
        const diff = await gitShow(workspace, hash);
        setCommitFiles(commitDiffFiles(diff));
        if (diff.error) setCommitError(diff.error);
      } catch (cause) {
        setCommitFiles([]);
        setCommitError(String((cause as Error)?.message ?? cause));
      } finally {
        setCommitLoading(false);
      }
    },
    [workspace],
  );

  // Al abrir (o cambiar de proyecto): working tree + historial.
  useEffect(() => {
    if (!open) return;
    void loadWorktree();
    void loadLog();
    setMode("worktree");
    setSelected(null);
    setCommitFiles([]);
  }, [open, loadWorktree, loadLog]);

  // Refresco externo: solo la vista activa.
  useEffect(() => {
    if (!open || refreshToken === 0) return;
    if (mode === "worktree") void loadWorktree();
    else void loadLog();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshToken]);

  // Al cambiar de commit (o de vista), carga su diff.
  useEffect(() => {
    if (!open || mode !== "history" || !selected) return;
    void loadCommit(selected);
  }, [open, mode, selected, loadCommit]);

  const commitLabel = useMemo(() => {
    if (mode !== "history" || !selected) return null;
    const commit = commits.find((item) => item.hash === selected);
    return commit ? `${commit.short} · ${commit.subject}` : null;
  }, [commits, mode, selected]);

  const toggle = (
    <div className="flex items-center gap-1 rounded border border-zinc-800 p-0.5">
      {(
        [
          { key: "worktree" as const, label: "sin commitear" },
          { key: "history" as const, label: "historial" },
        ] as const
      ).map((option) => (
        <button
          key={option.key}
          type="button"
          onClick={() => setMode(option.key)}
          className={`rounded px-2 py-1 font-mono text-[0.625rem] uppercase tracking-[0.15em] transition ${
            mode === option.key
              ? "bg-amber-500/15 text-amber-300 ring-1 ring-inset ring-amber-500/40"
              : "text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200"
          }`}
        >
          {option.label}
        </button>
      ))}
    </div>
  );

  const sidebar: ReactNode =
    mode === "history" ? (
      <div className="space-y-1">
        <div className="flex items-center gap-1.5 px-1 pb-1 font-mono text-[0.5625rem] uppercase tracking-widest text-zinc-600">
          <History size={10} /> {commits.length} commit(s)
          <button
            type="button"
            onClick={() => void loadLog()}
            title="Recargar el historial"
            className="ml-auto rounded p-0.5 text-zinc-500 transition hover:bg-zinc-800 hover:text-zinc-200"
          >
            <RefreshCw size={10} />
          </button>
        </div>
        {commits.length === 0 && <p className="px-1 font-mono text-[0.625rem] text-zinc-600">sin commits</p>}
        {commits.map((commit) => (
          <button
            key={commit.hash}
            type="button"
            onClick={() => setSelected(commit.hash)}
            className={`w-full rounded px-1.5 py-1 text-left transition ${
              selected === commit.hash ? "bg-amber-500/10 text-amber-200" : "hover:bg-zinc-900"
            }`}
            title={`${commit.hash}\n${commit.author}`}
          >
            <div className="truncate font-mono text-[0.6875rem] text-zinc-300">{commit.subject}</div>
            <div className="font-mono text-[0.5625rem] text-zinc-600">
              {commit.short} · {new Date(commit.time * 1000).toLocaleDateString("es-ES")}
            </div>
          </button>
        ))}
      </div>
    ) : null;

  const visibleFiles = mode === "history" ? commitFiles : files;
  const visibleError = mode === "history" ? commitError : error;
  const visibleLoading = mode === "history" ? commitLoading : loading;

  return (
    <DiffPanel
      open={open}
      onClose={onClose}
      title="CAMBIOS"
      scope={mode === "history" ? (commitLabel ? "COMMIT" : "HISTORIAL") : "DEL PROYECTO"}
      subtitle={mode === "history" ? commitLabel ?? workspace : branch ? `rama ${branch} · ${workspace}` : workspace}
      files={visibleFiles}
      loading={visibleLoading}
      error={visibleError}
      sidebar={sidebar}
      onOpenFile={onOpenFile}
      actions={
        <>
          {toggle}
          <span className="flex items-center gap-1 font-mono text-[0.625rem] text-zinc-600">
            {visibleLoading && <Loader2 size={10} className="animate-spin" />}
            {mode === "worktree"
              ? "solo lectura: working tree (git diff HEAD), no el historial"
              : "solo lectura: elige un commit para ver su diff"}
          </span>
        </>
      }
      emptyText={
        mode === "worktree"
          ? `Sin cambios sin commitear en ${workspace}. Cambia a «historial» para ver los commits.`
          : selected
            ? "Ese commit no cambió archivos."
            : "Elige un commit de la izquierda para ver su diff."
      }
    />
  );
}
