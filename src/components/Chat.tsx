import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowDown } from "lucide-react";
import type { BridgeStatus, UiMessage } from "../types";
import Markdown from "./Markdown";
import ThinkingBlock from "./Thinking";
import ToolCard from "./ToolCard";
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
}

export default function Chat({ messages, busy, status, pinRequest = 0 }: Props) {
  const scrollRef = useRef<HTMLDivElement>(null);
  /** El usuario está pegado al final (a menos de NEAR_BOTTOM_PX del fondo). */
  const pinnedRef = useRef(true);
  /** Hay contenido nuevo fuera de la vista: se muestra el botón de bajar. */
  const [hasNew, setHasNew] = useState(false);
  /** Hasta este instante se ignoran los eventos de scroll: son de nuestra animación. */
  const ignoreScrollUntil = useRef(0);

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

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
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
              if (m.kind === "tool") {
                return (
                  <div key={m.id} className="border-l-2 border-amber-500/30 pl-4 pr-3">
                    <ToolCard tool={m} />
                  </div>
                );
              }
              const fromUser = m.role === "user";
              return (
                <div
                  key={m.id}
                  className={`border-l-2 py-2 pl-4 pr-3 ${
                    fromUser ? "border-zinc-700 bg-zinc-900/40" : "border-amber-500/70"
                  }`}
                >
                  <div className="mb-1.5 flex items-center gap-2 font-mono text-[11px] tracking-widest">
                    {fromUser ? (
                      <span className="text-zinc-400">OPERADOR</span>
                    ) : (
                      <span className="text-amber-500">PI</span>
                    )}
                    {m.streaming && busy && (
                      <span className="font-mono text-[10px] tracking-normal text-zinc-600">
                        streaming…
                      </span>
                    )}
                    {m.at != null && (
                      <span
                        title={fullDate(m.at)}
                        className="ml-auto font-mono text-[10px] tracking-normal text-zinc-600"
                      >
                        {hhmm(m.at)}
                      </span>
                    )}
                  </div>
                  {m.thinking?.trim() && (
                    <ThinkingBlock
                      text={m.thinking}
                      active={Boolean(m.streaming && !m.text)}
                    />
                  )}
                  <div className="text-sm leading-relaxed text-zinc-200">
                    <Markdown text={m.text} />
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
          className="absolute bottom-4 left-1/2 flex -translate-x-1/2 items-center gap-1.5 rounded-full border border-amber-500/40 bg-zinc-900/95 px-3 py-1.5 font-mono text-[11px] tracking-widest text-amber-400 shadow-lg transition hover:bg-amber-500/15"
        >
          <ArrowDown size={12} />
          NUEVOS MENSAJES
        </button>
      )}
    </div>
  );
}
