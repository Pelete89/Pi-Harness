import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowDown,
  Check,
  ChevronRight,
  Layers,
  Loader2,
  Paperclip,
  Sparkles,
  User,
  X,
} from "lucide-react";
import type { BridgeStatus, UiAttachment, UiCommandMessage, UiMessage, UiTextMessage, UiToolMessage } from "../types";
import { countOccurrences, findMatches, haystackOf } from "../lib/search";
import { fmtSize, splitRefLine } from "../lib/attachments";
import { toolMeta } from "../lib/toolMeta";
import Markdown from "./Markdown";
import SearchBar from "./SearchBar";
import ThinkingBlock from "./Thinking";
import ToolCard from "./ToolCard";
import CommandBlock from "./CommandBlock";
import Highlighted from "./Highlighted";
import { firstLine, fullDate, hhmm, READ_COLUMN, toolSummary } from "../utils";

/** Margen (px) por debajo del cual se considera que el usuario está al final. */
const NEAR_BOTTOM_PX = 80;

/** Rachas de esta cantidad de herramientas o más se agrupan (D-V3). */
const MIN_RUN = 3;

/**
 * Estado plegado de las rachas de herramientas (F13): se persiste en localStorage
 * para que sobreviva a un recargo o a un cambio de motor. La clave es el id del
 * primer mensaje de la racha (`run.key`), estable mientras el hilo solo crece.
 * Dentro de un mount ya persiste al cambiar de sesión; esto cubre el recargo.
 */
const OPEN_RUNS_KEY = "pi-harness:openRuns";
/** Tope de entradas persistidas: las rachas viejas acumulan poco, pero se acota. */
const OPEN_RUNS_MAX = 2000;

function loadOpenRuns(): Record<string, boolean> {
  try {
    const raw = localStorage.getItem(OPEN_RUNS_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    return parsed as Record<string, boolean>;
  } catch {
    return {};
  }
}

function saveOpenRuns(openRuns: Record<string, boolean>): void {
  try {
    // Tope simple: si el mapa crece demasiado, no se persiste más (en memoria el
    // estado sigue funcionando; al recargar se recupera el último guardado).
    if (Object.keys(openRuns).length > OPEN_RUNS_MAX) return;
    localStorage.setItem(OPEN_RUNS_KEY, JSON.stringify(openRuns));
  } catch {
    /* sin localStorage (modo privado, lleno): se ignora */
  }
}

interface Props {
  messages: UiMessage[];
  busy: boolean;
  status: BridgeStatus;
  /** Error del runtime o del bridge (429, bridge caído…): se pinta al final del hilo (D-V7). */
  error?: string | null;
  /**
   * Cambia cuando la app quiere forzar el desplazamiento al final: al enviar un
   * prompt propio y al cargar/crear una sesión (aunque el usuario estuviera
   * leyendo más arriba).
   */
  pinRequest?: number;
  /**
   * Cambia cuando la app pide abrir la búsqueda (menú de opciones). El atajo
   * `Ctrl+F` se escucha aquí mismo, así que teclear no re-renderiza `App`.
   */
  searchRequest?: number;
  /** Etiqueta del hablante del asistente (Pi por defecto; el shell de opencode pasa "OPENCODE"). */
  assistantLabel?: string;
  /** Abre una ruta desde una tarjeta de herramienta en el panel de archivos. */
  onOpenFile?: (path: string) => void;
}

/**
 * Texto sin las líneas de referencia (`Archivo adjunto: …`): los adjuntos ya se pintan
 * como chips, así que la ruta no sale dos veces. El mensaje guardado conserva el texto
 * completo —el que recibió el modelo— para la búsqueda y el export.
 */
function shownText(m: UiTextMessage): string {
  if (m.role !== "user" || !m.attachments?.length) return m.text;
  return splitRefLine(m.text).body || m.text;
}

/**
 * Adjuntos de la burbuja de usuario (Fase 2, paso 10): miniaturas en fila y chips
 * de fichero con la ruta en el `title`. Van **dentro** del nodo del mensaje, sin ids
 * propios, para no romper `data-msg-id` (búsqueda N2 y auto-scroll anclado).
 */
const AttachmentChips = memo(function AttachmentChips({
  items,
  onOpenFile,
}: {
  items: UiAttachment[];
  onOpenFile?: (path: string) => void;
}) {
  return (
    <div className="mb-2 flex flex-wrap items-center gap-2">
      {items.map((a, index) => {
        if (a.kind === "image") {
          if (a.skipped) {
            return (
              <span key={index} className="font-mono text-[0.6875rem] text-zinc-500">
                [imagen no cargada]
              </span>
            );
          }
          const open = a.path && onOpenFile ? () => onOpenFile(a.path as string) : undefined;
          return (
            <button
              key={index}
              type="button"
              onClick={open}
              title={a.path ? `${a.path} · ${fmtSize(a.size ?? 0)}` : `${a.name} · ${a.mime}`}
              className={open ? "cursor-pointer hover:ring-1 hover:ring-amber-500/50" : "cursor-default"}
            >
              <img
                src={a.dataUrl}
                alt={a.name || "imagen adjunta"}
                className="max-h-28 max-w-[12rem] rounded border border-zinc-700 object-cover"
              />
            </button>
          );
        }
        const open = onOpenFile ? () => onOpenFile(a.path) : undefined;
        return (
          <button
            key={index}
            type="button"
            onClick={open}
            title={`${a.path} · ${fmtSize(a.size)}`}
            className={`flex max-w-[24rem] items-center gap-1.5 rounded border border-zinc-700 bg-zinc-900 px-2 py-1 font-mono text-[0.6875rem] text-zinc-300 ${
              open ? "cursor-pointer hover:border-amber-500/50" : "cursor-default"
            }`}
          >
            <Paperclip size={12} className="shrink-0 text-amber-500" />
            <span className="truncate">{a.name || a.path}</span>
            <span className="shrink-0 text-zinc-600">{fmtSize(a.size)}</span>
          </button>
        );
      })}
    </div>
  );
});

/** Racha de herramientas y comandos consecutivos que se agrupa en el hilo (D-V3). */
interface ToolRun {
  /** Id del primer mensaje: estable mientras el hilo solo crece. */
  key: string;
  start: number;
  indexes: number[];
}

/**
 * Rachas de `tool`/`command` de `MIN_RUN` o más mensajes consecutivos.
 * `runOf[i]` es el índice de la racha del mensaje `i`, o `null` si va suelto.
 */
function buildRuns(messages: UiMessage[]): { runs: ToolRun[]; runOf: (number | null)[] } {
  const runs: ToolRun[] = [];
  const runOf: (number | null)[] = new Array(messages.length).fill(null);
  let start = -1;

  const flush = (end: number) => {
    if (start >= 0 && end - start >= MIN_RUN) {
      const runIndex = runs.length;
      const indexes: number[] = [];
      for (let i = start; i < end; i++) {
        indexes.push(i);
        runOf[i] = runIndex;
      }
      runs.push({ key: messages[start].id, start, indexes });
    }
    start = -1;
  };

  for (let i = 0; i < messages.length; i++) {
    const kind = messages[i].kind;
    if (kind === "tool" || kind === "command") {
      if (start < 0) start = i;
    } else {
      flush(i);
    }
  }
  flush(messages.length);
  return { runs, runOf };
}

/** Herramienta o comando en ejecución: con uno dentro, el grupo se expande solo. */
function isExecuting(m: UiMessage): boolean {
  if (m.kind === "tool") return m.status === "running" || m.status === "streaming";
  if (m.kind === "command") return m.status === "running";
  return false;
}

/**
 * Fila resumen de una herramienta dentro de un grupo colapsado: una línea por
 * herramienta (icono de categoría, nombre, preview). Conserva su `data-msg-id`,
 * así la búsqueda (N2) sigue saltando aunque el grupo esté plegado.
 */
const RunRow = memo(function RunRow({
  message,
  query,
  flash,
  runKey,
  onExpand,
}: {
  message: UiToolMessage | UiCommandMessage;
  query: string;
  flash: boolean;
  runKey: string;
  onExpand: (runKey: string, msgId: string) => void;
}) {
  const isTool = message.kind === "tool";
  const meta = toolMeta(isTool ? message.name : "shell");
  const Icon = meta.icon;
  const error = message.status === "error";
  const streaming = isTool && message.status === "streaming";
  const running = message.status === "running";
  const preview = isTool
    ? message.result
      ? firstLine(message.result)
      : toolSummary(message.name, message.args)
    : message.command;
  const label = isTool ? message.name || "herramienta" : "shell";

  return (
    <button
      type="button"
      onClick={() => onExpand(runKey, message.id)}
      title="Ver la herramienta"
      data-msg-id={message.id}
      className={`flex w-full items-center gap-2 rounded py-1 text-left transition hover:bg-zinc-800/30 ${
        flash ? "ring-1 ring-amber-500/60" : ""
      }`}
    >
      <Icon size={12} className={`shrink-0 ${meta.color}`} />
      {running ? (
        <Loader2
          size={12}
          className={`shrink-0 animate-spin ${streaming ? "text-zinc-500" : "text-amber-400"}`}
        />
      ) : error ? (
        <X size={12} className="shrink-0 text-red-400" />
      ) : (
        <Check size={12} className="shrink-0 text-emerald-500" />
      )}
      <span
        className={`shrink-0 font-mono text-[0.75rem] tracking-wide ${
          error ? "text-red-400" : running ? "text-amber-400" : "text-zinc-300"
        }`}
      >
        <Highlighted text={label} query={query} />
      </span>
      <span className="min-w-0 flex-1 truncate font-mono text-[0.75rem] text-zinc-500">
        <Highlighted text={preview} query={query} />
      </span>
      {isTool && message.durationMs != null && (
        <span className="shrink-0 font-mono text-[0.6875rem] text-zinc-600">
          {(message.durationMs / 1000).toFixed(1)}s
        </span>
      )}
    </button>
  );
});

export default function Chat({
  messages,
  busy,
  status,
  error = null,
  pinRequest = 0,
  searchRequest = 0,
  assistantLabel = "PI",
  onOpenFile,
}: Props) {
  const scrollRef = useRef<HTMLDivElement>(null);
  /** El usuario está pegado al final (a menos de NEAR_BOTTOM_PX del fondo). */
  const pinnedRef = useRef(true);
  /** Hay contenido nuevo fuera de la vista: se muestra el botón de bajar. */
  const [hasNew, setHasNew] = useState(false);
  /** Hasta este instante se ignoran los eventos de scroll: son de nuestra animación. */
  const ignoreScrollUntil = useRef(0);

  // ---- Búsqueda en el hilo (N2) ----
  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [hit, setHit] = useState(0);
  /** Mensaje recién saltado: se resalta el contorno un momento. */
  const [flashId, setFlashId] = useState<string | null>(null);

  const matches = useMemo(
    () => (searchOpen ? findMatches(messages, query) : []),
    [searchOpen, messages, query],
  );
  const focusId = matches.length > 0 ? matches[Math.min(hit, matches.length - 1)] : null;
  const hitsInMessage = useMemo(() => {
    if (!focusId) return 0;
    const m = messages.find((x) => x.id === focusId);
    return m ? countOccurrences(haystackOf(m), query) : 0;
  }, [focusId, messages, query]);

  // ---- Rachas de herramientas (D-V3) y turnos (D-V2) ----
  /** Grupos abiertos por el usuario; lo que no está aquí se decide por estado. */
  const [openRuns, setOpenRuns] = useState<Record<string, boolean>>(loadOpenRuns);
  /** Herramienta abierta desde un grupo plegado: al expandir se muestra su cuerpo. */
  const [openItemId, setOpenItemId] = useState<string | null>(null);

  // F13: el plegado de las rachas sobrevive a un recargo / cambio de motor.
  useEffect(() => {
    saveOpenRuns(openRuns);
  }, [openRuns]);

  /** Abre un grupo plegado y muestra el cuerpo de la herramienta clicada. Estable
   *  (E1b / F20) para que el React.memo de RunRow funcione: los setters no cambian. */
  const expandRun = useCallback((runKey: string, msgId: string) => {
    setOpenRuns((prev) => ({ ...prev, [runKey]: true }));
    setOpenItemId(msgId);
  }, []);

  const { runs, runOf } = useMemo(() => buildRuns(messages), [messages]);

  /** Turnos: primer mensaje de cada racha de rol (las tools no llevan cabecera propia). */
  const turnStart = useMemo(() => {
    const out: boolean[] = [];
    let lastRole: string | null = null;
    for (const m of messages) {
      if (m.kind !== "text") {
        out.push(false);
        continue;
      }
      out.push(lastRole !== m.role);
      lastRole = m.role;
    }
    return out;
  }, [messages]);

  /** Con una ejecución dentro, o con la búsqueda encima, el grupo va abierto. */
  const runExpanded = (run: ToolRun): boolean => {
    if (focusId && run.indexes.some((j) => messages[j].id === focusId)) return true;
    const saved = openRuns[run.key];
    if (saved != null) return saved;
    return run.indexes.some((j) => isExecuting(messages[j]));
  };

  const scrollToEnd = useCallback((behavior: ScrollBehavior) => {
    const el = scrollRef.current;
    if (!el) return;
    // Durante un desplazamiento suave los eventos intermedios harían creer que el
    // usuario se ha ido: se ignoran para que el botón no parpadee.
    if (behavior === "smooth") ignoreScrollUntil.current = Date.now() + 600;
    el.scrollTo({ top: el.scrollHeight, behavior });
    pinnedRef.current = true;
    setHasNew(false);
  }, []);

  /** Actualiza el estado de anclaje con cada scroll del usuario. */
  const onScroll = () => {
    const el = scrollRef.current;
    if (!el || Date.now() < ignoreScrollUntil.current) return;
    const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight <= NEAR_BOTTOM_PX;
    pinnedRef.current = nearBottom;
    if (nearBottom && hasNew) setHasNew(false);
  };

  // Contenido nuevo: si estábamos al final seguimos al final; si el usuario
  // subió a leer, no se le mueve la vista y se ofrece el botón de bajar.
  useEffect(() => {
    if (pinnedRef.current) scrollToEnd("auto");
    else setHasNew(true);
  }, [messages, scrollToEnd]);

  // Petición explícita de la app (envío propio, cambio de sesión).
  useEffect(() => {
    scrollToEnd("auto");
  }, [pinRequest, scrollToEnd]);

  // Al cambiar el ancho disponible (arrastrar el sidebar), el texto se
  // re-maqueta: si el usuario estaba al final, se vuelve a anclar al fondo para
  // que la vista no se le vaya.
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => {
      if (pinnedRef.current) scrollToEnd("auto");
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [scrollToEnd]);

  // Nueva búsqueda: volver a la primera coincidencia.
  useEffect(() => {
    setHit(0);
  }, [query]);

  // Salto a la coincidencia activa: centrada en su `<mark>` (si lo hay) y con
  // un destello del contorno del mensaje.
  useEffect(() => {
    if (!searchOpen || !focusId) return;
    const el = scrollRef.current?.querySelector<HTMLElement>(`[data-msg-id="${focusId}"]`);
    if (!el) return;
    // La marca ya está en el DOM en este punto: el mensaje se re-renderizó con
    // el `highlight` en el mismo commit que cambió `focusId`.
    const mark = el.querySelector<HTMLElement>("mark");
    (mark ?? el).scrollIntoView({ block: "center" });
    setFlashId(focusId);
    const t = window.setTimeout(() => setFlashId(null), 1200);
    return () => window.clearTimeout(t);
  }, [searchOpen, focusId]);

  // Atajo `Ctrl+F` / `⌘F`; `Esc` cierra la barra.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "f") {
        // CodeMirror (panel de archivos) ya lo gestionó, o el foco está dentro del editor.
        if (e.defaultPrevented) return;
        const target = e.target;
        if (target instanceof HTMLElement && target.closest(".cm-editor")) return;
        e.preventDefault();
        setSearchOpen(true);
      } else if (e.key === "Escape" && searchOpen) {
        setSearchOpen(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [searchOpen]);

  // Apertura pedida desde el menú de opciones.
  useEffect(() => {
    if (searchRequest > 0) setSearchOpen(true);
  }, [searchRequest]);

  const closeSearch = () => {
    setSearchOpen(false);
    setQuery("");
    setHit(0);
  };

  const step = (dir: 1 | -1) => {
    if (matches.length === 0) return;
    setHit((h) => (h + dir + matches.length) % matches.length);
  };

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      {searchOpen && (
        <SearchBar
          query={query}
          onQuery={setQuery}
          count={matches.length}
          index={matches.length ? Math.min(hit, matches.length - 1) : -1}
          hitsInMessage={hitsInMessage}
          onPrev={() => step(-1)}
          onNext={() => step(1)}
          onClose={closeSearch}
        />
      )}
      <div ref={scrollRef} onScroll={onScroll} className="flex-1 overflow-y-auto overscroll-contain">
        {messages.length === 0 && !busy && (
          <div className="flex h-full flex-col items-center justify-center gap-3 text-zinc-600">
            <span className="font-mono text-5xl text-zinc-800">π</span>
            <span className="font-mono text-xs tracking-[0.3em]">
              {status === "starting" ? "INICIALIZANDO RUNTIME…" : "SIN MENSAJES — ENVIAR PROMPT"}
            </span>
          </div>
        )}

        {(messages.length > 0 || busy) && (
          <div className={`mx-auto flex w-full flex-col gap-6 px-6 py-6 ${READ_COLUMN}`}>
            {messages.map((m, i) => {
              const runIndex = runOf[i];
              if (runIndex != null) {
                const run = runs[runIndex];
                // El bloque de la racha se pinta una sola vez, en su primer miembro.
                if (i !== run.start) return null;
                const expandedRun = runExpanded(run);
                // Recuento en vivo: lo terminado no se mezcla con lo que aún ejecuta.
                let ok = 0;
                let failed = 0;
                let going = 0;
                for (const j of run.indexes) {
                  const x = messages[j];
                  if (x.kind === "text") continue;
                  if (x.status === "error") failed += 1;
                  else if (x.status === "done") ok += 1;
                  else going += 1;
                }
                const total = run.indexes.length;
                return (
                  <div key={run.key} className="my-1">
                    <button
                      type="button"
                      onClick={() => setOpenRuns((prev) => ({ ...prev, [run.key]: !expandedRun }))}
                      title={expandedRun ? "Plegar la racha" : "Expandir la racha"}
                      className="flex w-full items-center gap-2 rounded py-1 text-left transition hover:bg-zinc-800/30"
                    >
                      <Layers size={12} className="shrink-0 text-zinc-500" />
                      <span className="font-mono text-[0.75rem] tracking-widest text-zinc-300">
                        {total} herramientas
                      </span>
                      {ok > 0 && (
                        <span className="font-mono text-[0.6875rem] text-emerald-300">{ok} ok</span>
                      )}
                      {failed > 0 && (
                        <span className="font-mono text-[0.6875rem] text-red-400">{failed} fallos</span>
                      )}
                      {going > 0 && (
                        <span className="font-mono text-[0.6875rem] text-amber-400">{going} en curso</span>
                      )}
                      <ChevronRight
                        size={12}
                        className={`ml-auto shrink-0 text-zinc-600 transition-transform ${
                          expandedRun ? "rotate-90" : ""
                        }`}
                      />
                    </button>
                    {/* Rail: la racha se lee como secuencia, no como lista suelta. */}
                    <div className="ml-1 border-l border-zinc-800 pl-3">
                      {expandedRun
                        ? run.indexes.map((j) => {
                            const x = messages[j];
                            return (
                              <div
                                key={x.id}
                                data-msg-id={x.id}
                                className={flashId === x.id ? "rounded-sm ring-1 ring-amber-500/60" : ""}
                              >
                                {x.kind === "tool" ? (
                                  <ToolCard
                                    tool={x}
                                    highlight={x.id === focusId ? query : ""}
                                    onOpenFile={onOpenFile}
                                    bodyOpen={openItemId === x.id}
                                  />
                                ) : x.kind === "command" ? (
                                  <CommandBlock
                                    command={x}
                                    highlight={x.id === focusId ? query : ""}
                                    bodyOpen={openItemId === x.id}
                                  />
                                ) : null}
                              </div>
                            );
                          })
                        : run.indexes.map((j) => {
                            const x = messages[j];
                            if (x.kind === "text") return null;
                            return (
                              <RunRow
                                key={x.id}
                                message={x}
                                query={x.id === focusId ? query : ""}
                                flash={flashId === x.id}
                                runKey={run.key}
                                onExpand={expandRun}
                              />
                            );
                          })}
                    </div>
                  </div>
                );
              }

              // Racha suelta (1-2 herramientas): se pinta individual, como hoy.
              if (m.kind === "command" || m.kind === "tool") {
                return (
                  <div
                    key={m.id}
                    data-msg-id={m.id}
                    className={`transition-shadow ${
                      flashId === m.id ? "rounded-sm ring-1 ring-amber-500/60" : ""
                    }`}
                  >
                    {m.kind === "command" ? (
                      <CommandBlock command={m} highlight={m.id === focusId ? query : ""} />
                    ) : (
                      <ToolCard tool={m} highlight={m.id === focusId ? query : ""} onOpenFile={onOpenFile} />
                    )}
                  </div>
                );
              }
              const fromUser = m.role === "user";
              return (
                <div key={m.id} data-msg-id={m.id}>
                  {/* Cabecera una sola vez por turno (D-V2). */}
                  {turnStart[i] && (
                    <div className="mb-1.5 flex items-center gap-2 font-mono text-[0.75rem] tracking-widest">
                      {fromUser ? (
                        <User size={12} className="shrink-0 text-zinc-400" />
                      ) : (
                        <Sparkles size={12} className="shrink-0 text-amber-500" />
                      )}
                      <span className={fromUser ? "text-zinc-400" : "text-amber-500"}>
                        {fromUser ? "OPERADOR" : assistantLabel}
                      </span>
                      {m.streaming && busy && (
                        <span className="font-mono text-[0.6875rem] tracking-normal text-zinc-600">
                          streaming…
                        </span>
                      )}
                      {m.at != null && (
                        <span
                          title={fullDate(m.at)}
                          className="ml-auto font-mono text-[0.6875rem] tracking-normal text-zinc-600"
                        >
                          {hhmm(m.at)}
                        </span>
                      )}
                    </div>
                  )}
                  {/* Usuario en burbuja (D-V1); el asistente, texto sobre el fondo (A3). */}
                  <div
                    className={`transition-shadow ${
                      fromUser
                        ? `max-w-[92%] rounded-2xl rounded-br-md border border-zinc-700/50 bg-zinc-800/60 px-4 py-2.5 ${
                            flashId === m.id ? "ring-1 ring-amber-500/60" : ""
                          }`
                        : flashId === m.id
                          ? "rounded-lg ring-1 ring-amber-500/60"
                          : ""
                    }`}
                  >
                    {fromUser && m.attachments?.length && (
                      <AttachmentChips items={m.attachments} onOpenFile={onOpenFile} />
                    )}
                    {m.thinking?.trim() && (
                      <ThinkingBlock
                        text={m.thinking}
                        active={Boolean(m.streaming && !m.text)}
                        startedAt={m.at}
                        highlight={m.id === focusId ? query : ""}
                      />
                    )}
                    <div className="text-sm leading-relaxed text-zinc-200">
                      <Markdown
                        text={shownText(m)}
                        highlight={m.id === focusId && query ? query : ""}
                      />
                      {m.streaming && m.text && <span className="cursor-blink" />}
                    </div>
                  </div>
                </div>
              );
            })}

            {/* "pensando…" antes del primer token (V8). */}
            {busy && !messages.some((m) => m.kind === "text" && m.streaming) && (
              <div className="flex items-center gap-2 font-mono text-[0.75rem] tracking-widest text-amber-500/80">
                <Sparkles size={12} className="shrink-0 text-amber-500" />
                pensando
                <span className="pi-dots">
                  <span>.</span>
                  <span>.</span>
                  <span>.</span>
                </span>
              </div>
            )}

            {/* Error del runtime o del bridge, en el hilo (D-V7). */}
            {error && (
              <div className="flex items-start gap-2 rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-2">
                <AlertTriangle size={13} className="mt-0.5 shrink-0 text-red-400" />
                <span className="min-w-0 flex-1 whitespace-pre-wrap break-words text-sm leading-relaxed text-red-300">
                  {error}
                </span>
              </div>
            )}
          </div>
        )}
      </div>

      {hasNew && (
        <button
          onClick={() => scrollToEnd("smooth")}
          className="absolute bottom-4 left-1/2 flex -translate-x-1/2 items-center gap-1.5 rounded-full border border-amber-500/40 bg-zinc-900/95 px-3 py-1.5 font-mono text-[0.75rem] tracking-widest text-amber-400 shadow-lg transition hover:bg-amber-500/15"
        >
          <ArrowDown size={12} />
          NUEVOS MENSAJES
        </button>
      )}
    </div>
  );
}
