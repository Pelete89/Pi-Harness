import { Check, Copy, GripVertical, X } from "lucide-react";
import { useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { clampInfoWidth } from "../lib/prefs";
import type { SessionInfo, SessionStatsPayload } from "../types";
import { copyToClipboard, fullDate } from "../utils";

interface Props {
  open: boolean;
  onClose: () => void;
  /** Entrada del sidebar que corresponde a la sesión abierta (si la hay). */
  session: SessionInfo | null;
  sessionId: string | null;
  sessionFile: string | null;
  workspace: string;
  model: string | null;
  modelKey: string | null;
  thinkingLevel: string | null;
  stats: SessionStatsPayload | null;
  status: string;
  /** Ancho actual del panel (px) y cambio al arrastrar el borde izquierdo. */
  width: number;
  onWidthChange: (width: number) => void;
}

function fmt(n: number | null | undefined): string {
  if (n == null) return "—";
  return n.toLocaleString("es-ES");
}

function fmtCost(usd: number | undefined): string {
  if (usd == null) return "—";
  if (usd === 0) return "$0";
  return usd < 0.01 ? `$${usd.toFixed(4)}` : `$${usd.toFixed(3)}`;
}

/** Fila etiqueta/valor del panel; el valor puede ocupar varias líneas (rutas). */
function Row({ label, value, title }: { label: string; value: string; title?: string }) {
  return (
    <div className="space-y-0.5">
      <div className="text-[0.625rem] uppercase tracking-wider text-zinc-600">{label}</div>
      <div className="break-words text-zinc-300" title={title ?? value}>
        {value}
      </div>
    </div>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="space-y-2 border-t border-zinc-800 px-3 py-3">
      <div className="text-[0.625rem] uppercase tracking-widest text-amber-600/80">{title}</div>
      {children}
    </div>
  );
}

/**
 * Panel lateral derecho con la ficha completa de la sesión abierta: identidad,
 * fichero, modelo, turnos, tokens, coste y contexto. Aprovecha la franja derecha
 * en vez de empujar el chat. Se abre con el botón del cuadro de prompt.
 */
export default function SessionInfoPanel({
  open,
  onClose,
  session,
  sessionId,
  sessionFile,
  workspace,
  model,
  modelKey,
  thinkingLevel,
  stats,
  status,
  width,
  onWidthChange,
}: Props) {
  const [copied, setCopied] = useState(false);
  const panelRef = useRef<HTMLElement>(null);

  /**
   * Arrastre del borde izquierdo. El borde derecho del panel está fijo (pegado
   * al contenedor), así que el ancho es `containerRight - clientX`.
   */
  const startResize = (e: ReactPointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const right = panelRef.current?.parentElement?.getBoundingClientRect().right ?? window.innerWidth;
    const onMove = (ev: PointerEvent) => onWidthChange(clampInfoWidth(right - ev.clientX));
    const stop = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", stop);
      window.removeEventListener("pointercancel", stop);
      document.body.style.userSelect = "";
      document.body.style.cursor = "";
    };
    document.body.style.userSelect = "none";
    document.body.style.cursor = "col-resize";
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", stop);
    window.addEventListener("pointercancel", stop);
  };

  if (!open) return null;

  const usage = stats?.contextUsage ?? null;
  const tokens = stats?.tokens;
  const percent = usage?.percent ?? null;
  const ratio = percent != null ? Math.min(100, Math.max(0, percent)) : 0;

  const copyPath = () => {
    if (!sessionFile) return;
    void copyToClipboard(sessionFile).then((ok) => {
      setCopied(ok);
      if (ok) window.setTimeout(() => setCopied(false), 1500);
    });
  };

  return (
    <aside
      ref={panelRef}
      style={{ width }}
      className="absolute inset-y-0 right-0 z-30 flex max-w-[85%] flex-col border-l border-zinc-700 bg-zinc-950/95 shadow-2xl shadow-black/60 backdrop-blur-sm"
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
      <div className="flex items-center justify-between border-b border-zinc-800 py-2 pl-4 pr-3">
        <span className="font-mono text-[0.6875rem] uppercase tracking-widest text-zinc-500">
          Información de la sesión
        </span>
        <button
          onClick={onClose}
          title="Cerrar (ESC)"
          className="shrink-0 rounded p-1 text-zinc-500 transition hover:bg-zinc-900 hover:text-amber-400"
        >
          <X size={13} />
        </button>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain font-mono text-[0.6875rem] leading-relaxed">
        <Section title="Fichero">
          <div className="break-all text-zinc-400">
            {sessionFile ?? "sin fichero (sesión nueva sin guardar)"}
          </div>
          {sessionFile && (
            <button
              onClick={copyPath}
              className="flex items-center gap-1.5 rounded border border-zinc-800 px-2 py-1 text-[0.625rem] uppercase tracking-wider text-zinc-500 transition hover:border-zinc-700 hover:text-amber-400"
            >
              {copied ? <Check size={11} className="text-emerald-500" /> : <Copy size={11} />}
              {copied ? "copiado" : "copiar ruta"}
            </button>
          )}
        </Section>

        <Section title="Identidad">
          <Row label="id" value={sessionId ?? "—"} />
          <Row label="nombre" value={session?.name || "—"} />
          <Row label="estado" value={status} />
        </Section>

        <Section title="Proyecto">
          <Row label="cwd" value={workspace} />
          <Row
            label="creada"
            value={session ? fullDate(new Date(session.created).getTime()) : "—"}
          />
          <Row
            label="modificada"
            value={session ? fullDate(new Date(session.modified).getTime()) : "—"}
          />
        </Section>

        <Section title="Modelo">
          <Row label="id" value={modelKey ?? model ?? "—"} />
          <Row label="thinking" value={thinkingLevel ?? "—"} />
          <Row
            label="contexto"
            value={usage ? `${fmt(usage.tokens)} / ${fmt(usage.contextWindow)}` : "—"}
          />
          {usage && (
            <div className="h-1.5 overflow-hidden rounded-full bg-zinc-800">
              <div
                className={`h-full ${
                  ratio >= 90 ? "bg-red-500" : ratio >= 70 ? "bg-amber-500" : "bg-emerald-500"
                }`}
                style={{ width: `${ratio}%` }}
              />
            </div>
          )}
        </Section>

        <Section title="Consumo">
          <Row
            label="turnos"
            value={stats ? `${stats.userMessages} operador · ${stats.assistantMessages} pi` : "—"}
          />
          <Row label="tools" value={fmt(stats?.toolCalls)} />
          <Row label="tokens entrada" value={fmt(tokens?.input)} />
          <Row label="tokens salida" value={fmt(tokens?.output)} />
          <Row label="caché lectura" value={fmt(tokens?.cacheRead)} />
          <Row label="caché escritura" value={fmt(tokens?.cacheWrite)} />
          <Row label="coste" value={fmtCost(stats?.cost)} />
        </Section>
      </div>
    </aside>
  );
}
