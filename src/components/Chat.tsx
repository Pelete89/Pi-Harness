import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowDown, Paperclip } from "lucide-react";
import type { BridgeStatus, UiAttachment, UiMessage, UiTextMessage } from "../types";
import { countOccurrences, findMatches, haystackOf } from "../lib/search";
import { fmtSize, splitRefLine } from "../lib/attachments";
import Markdown from "./Markdown";
import SearchBar from "./SearchBar";
import ThinkingBlock from "./Thinking";
import ToolCard from "./ToolCard";
import CommandBlock from "./CommandBlock";
import { fullDate, hhmm, READ_COLUMN } from "../utils";

/** Margen (px) por debajo del cual se considera que el usuario está al final. */
const NEAR_BOTTOM_PX = 80;

interface Props {
  messages: UiMessage[];
  busy: boolean;
  status: BridgeStatus;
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
function AttachmentChips({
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
}

export default function Chat({
  messages,
  busy,
  status,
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
        {messages.length === 0 && (
          <div className="flex h-full flex-col items-center justify-center gap-3 text-zinc-600">
            <span className="font-mono text-5xl text-zinc-800">π</span>
            <span className="font-mono text-xs tracking-[0.3em]">
              {status === "starting" ? "INICIALIZANDO RUNTIME…" : "SIN MENSAJES — ENVIAR PROMPT"}
            </span>
          </div>
        )}

        {messages.length > 0 && (
          <div className={`mx-auto flex w-full flex-col gap-6 px-6 py-6 ${READ_COLUMN}`}>
            {messages.map((m) => {
              if (m.kind === "command") {
                return (
                  <div
                    key={m.id}
                    data-msg-id={m.id}
                    className={`border-l-2 pl-4 pr-3 transition-shadow ${
                      flashId === m.id
                        ? "rounded-sm border-amber-500 ring-1 ring-amber-500/60"
                        : "border-amber-500/30"
                    }`}
                  >
                    <CommandBlock command={m} highlight={m.id === focusId ? query : ""} />
                  </div>
                );
              }
              if (m.kind === "tool") {
                return (
                  <div
                    key={m.id}
                    data-msg-id={m.id}
                    className={`border-l-2 pl-4 pr-3 transition-shadow ${
                      flashId === m.id
                        ? "rounded-sm border-amber-500 ring-1 ring-amber-500/60"
                        : "border-amber-500/30"
                    }`}
                  >
                    <ToolCard
                      tool={m}
                      highlight={m.id === focusId ? query : ""}
                      onOpenFile={onOpenFile}
                    />
                  </div>
                );
              }
              const fromUser = m.role === "user";
              return (
                <div
                  key={m.id}
                  data-msg-id={m.id}
                  className={`border-l-2 py-2 pl-4 pr-3 transition-shadow ${
                    flashId === m.id ? "rounded-sm ring-1 ring-amber-500/60" : ""
                  } ${fromUser ? "border-zinc-700 bg-zinc-800/40" : "border-amber-500/70"}`}
                >
                  <div className="mb-1.5 flex items-center gap-2 font-mono text-[0.75rem] tracking-widest">
                    {fromUser ? (
                      <span className="text-zinc-400">OPERADOR</span>
                    ) : (
                      <span className="text-amber-500">{assistantLabel}</span>
                    )}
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
                  {fromUser && m.attachments?.length && (
                    <AttachmentChips items={m.attachments} onOpenFile={onOpenFile} />
                  )}
                  {m.thinking?.trim() && (
                    <ThinkingBlock
                      text={m.thinking}
                      active={Boolean(m.streaming && !m.text)}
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
              );
            })}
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
