/**
 * Ficha de la sesión abierta (fase V1 del plan v2), adaptada de
 * `components/SessionInfoPanel.tsx` de Pi al modelo de opencode: no hay fichero
 * JSONL, así que la identidad es `id`/`slug`/`projectID` y el estado sale de
 * `PublicSessionInfo` + `GET /api/session/:id/context`.
 *
 * Se superpone a la derecha (no estrecha el hilo) y se redimensiona arrastrando
 * su borde izquierdo; el ancho se comparte con Pi (`pi-harness:infoWidth`).
 */

import { useState, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { X } from "lucide-react";
import { clampInfoWidth } from "../lib/prefs";
import { copyToClipboard } from "../utils";
import type { EngineStatus, UiMessage } from "../types";
import { ago, fmtCost, fullDate, shortPath } from "./lib/format";
import type { OcModel } from "./lib/models";
import { sessionLabel, type OcSession } from "./lib/sessions";

interface Props {
  open: boolean;
  onClose: () => void;
  session: OcSession | null;
  /** Modelo efectivo (para la ventana de contexto). */
  model: OcModel | null;
  variant: string;
  /** Mensajes del hilo en memoria (para contar). */
  messages: UiMessage[];
  /** Mensajes activos tras la última compactación (`GET …/context`), si se pidió. */
  contextMessages: number | null;
  /** Tokens del contexto activo (tamaño del último prompt), no el acumulado. */
  contextTokens: number | null;
  status: EngineStatus;
  home: string | null;
  width: number;
  onWidthChange: (width: number) => void;
  /** Pide una compactación (cuesta un turno del modelo: el panel confirma). */
  onCompact: () => void;
  /** Hay un turno en curso: compactar esperaría al siguiente límite de paso. */
  busy: boolean;
  /** Subsesiones (subagentes) cuya madre es la sesión abierta. */
  subsessions: OcSession[];
  onOpenSubsession: (session: OcSession) => void;
}

function fmt(n: number | null | undefined): string {
  if (n == null) return "—";
  return n.toLocaleString("es-ES");
}

function withThousands(n: number | null | undefined): string {
  if (n == null) return "—";
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return String(n);
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-3">
      <span className="shrink-0 text-zinc-600">{label}</span>
      <span className="min-w-0 max-w-[65%] break-all text-right text-zinc-300">{children}</span>
    </div>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="space-y-1.5 border-t border-zinc-800 px-3 py-3">
      <div className="mb-1 font-mono text-[0.625rem] uppercase tracking-widest text-amber-600/80">{title}</div>
      {children}
    </div>
  );
}

export default function SessionInfoPanel({
  open,
  onClose,
  session,
  model,
  variant,
  messages,
  contextMessages,
  contextTokens,
  status,
  home,
  width,
  onWidthChange,
  onCompact,
  busy,
  subsessions,
  onOpenSubsession,
}: Props) {
  const [copied, setCopied] = useState(false);
  const [confirmCompact, setConfirmCompact] = useState(false);

  const startResize = (event: ReactPointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    const right = (event.currentTarget.parentElement as HTMLElement | null)?.getBoundingClientRect().right ?? window.innerWidth;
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

  const totals = messages.reduce(
    (acc, message) => {
      if (message.kind === "tool") acc.tools += 1;
      else if (message.kind === "command") acc.commands += 1;
      else if (message.role === "user") acc.user += 1;
      else acc.assistant += 1;
      return acc;
    },
    { user: 0, assistant: 0, tools: 0, commands: 0 },
  );

  const tokens = session?.tokens;
  const total = tokens
    ? (tokens.input ?? 0) + (tokens.output ?? 0) + (tokens.reasoning ?? 0) + (tokens.cache?.read ?? 0) + (tokens.cache?.write ?? 0)
    : null;
  const contextWindow = model?.limit.context ?? null;
  // El porcentaje es del **contexto activo** (último prompt), no del acumulado.
  const percent =
    contextTokens != null && contextWindow ? Math.min(100, (contextTokens / contextWindow) * 100) : null;

  const copyId = () => {
    if (!session) return;
    void copyToClipboard(session.id).then((ok) => {
      setCopied(ok);
      if (ok) window.setTimeout(() => setCopied(false), 1500);
    });
  };

  return (
    <aside
      style={{ width }}
      className="absolute inset-y-0 right-0 z-30 flex max-w-[85%] flex-col border-l border-zinc-700 bg-zinc-950/95 shadow-2xl shadow-black/60 backdrop-blur-sm"
    >
      <div
        onPointerDown={startResize}
        title="Arrastra para cambiar el ancho"
        className="group absolute inset-y-0 left-0 z-20 w-1.5 cursor-col-resize"
      >
        <div className="mr-auto h-full w-px bg-zinc-800 transition group-hover:bg-amber-500/60" />
      </div>

      <div className="flex items-center justify-between border-b border-zinc-800 px-3 py-2.5">
        <div className="min-w-0">
          <div className="truncate font-mono text-xs tracking-widest text-zinc-300">
            SESIÓN<span className="text-amber-500"> // </span>OPENCODE
          </div>
          <div className="mt-0.5 font-mono text-[0.625rem] uppercase tracking-widest text-zinc-600">
            {status === "busy" ? "ejecutando" : status === "idle" ? "en línea" : status}
          </div>
        </div>
        <button
          type="button"
          onClick={onClose}
          title="Cerrar la ficha"
          className="rounded p-1 text-zinc-500 transition hover:bg-zinc-800 hover:text-zinc-200"
        >
          <X size={14} />
        </button>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain pb-4 font-mono text-[0.75rem]">
        {!session ? (
          <p className="px-3 py-3 text-zinc-600">No hay sesión abierta.</p>
        ) : (
          <>
            <Section title="identidad">
              <Row label="título">{sessionLabel(session)}</Row>
              <Row label="id">
                <button
                  type="button"
                  onClick={copyId}
                  title="Copiar el id"
                  className="break-all text-left text-zinc-300 underline decoration-zinc-700 underline-offset-2 transition hover:text-amber-400"
                >
                  {session.id}
                </button>
                {copied && <span className="ml-1 text-emerald-500">✓</span>}
              </Row>
              {session.slug && <Row label="slug">{session.slug}</Row>}
              {session.parentID && <Row label="madre">{session.parentID}</Row>}
              <Row label="proyecto">{session.projectID ? session.projectID.slice(0, 10) : "—"}</Row>
              <Row label="directorio">
                {shortPath(session.location?.directory ?? "—", home)}
              </Row>
              <Row label="versión">{session.version ?? "—"}</Row>
            </Section>

            <Section title="fechas">
              <Row label="creada">{fullDate(session.time.created)}</Row>
              <Row label="actualizada">
                {ago(session.time.updated)} · {fullDate(session.time.updated)}
              </Row>
              {session.time.archived != null && <Row label="archivada">{fullDate(session.time.archived)}</Row>}
            </Section>

            <Section title="modelo">
              <Row label="modelo">
                {session.model ? `${session.model.providerID}/${session.model.id}` : "—"}
              </Row>
              <Row label="thinking">{variant}</Row>
              {model && <Row label="contexto">{withThousands(model.limit.context)}</Row>}
              {model && <Row label="salida máx.">{withThousands(model.limit.output)}</Row>}
              {session.agent && <Row label="agente">{session.agent}</Row>}
            </Section>

            <Section title="mensajes">
              <Row label="operador">{fmt(totals.user)}</Row>
              <Row label="asistente">{fmt(totals.assistant)}</Row>
              <Row label="herramientas">{fmt(totals.tools)}</Row>
              {totals.commands > 0 && <Row label="comandos">{fmt(totals.commands)}</Row>}
              <Row label="en contexto">{contextMessages == null ? "—" : fmt(contextMessages)}</Row>
              <Row label="tokens contexto">{contextTokens == null ? "—" : withThousands(contextTokens)}</Row>
            </Section>

            {subsessions.length > 0 && (
              <Section title={`subsesiones (${subsessions.length})`}>
                {subsessions.map((child) => (
                  <button
                    key={child.id}
                    type="button"
                    onClick={() => onOpenSubsession(child)}
                    className="flex w-full items-baseline gap-2 rounded px-1 py-1 text-left transition hover:bg-zinc-900"
                    title={child.id}
                  >
                    <span className="min-w-0 flex-1 truncate text-zinc-300">{sessionLabel(child)}</span>
                    <span className="shrink-0 text-[0.625rem] text-zinc-600">
                      {child.agent ?? "—"} · {ago(child.time.updated)}
                    </span>
                  </button>
                ))}
              </Section>
            )}

            <Section title="consumo">
              <Row label="entrada">{withThousands(tokens?.input)}</Row>
              <Row label="salida">{withThousands(tokens?.output)}</Row>
              <Row label="razonamiento">{withThousands(tokens?.reasoning)}</Row>
              <Row label="caché (L/E)">
                {withThousands(tokens?.cache?.read)} / {withThousands(tokens?.cache?.write)}
              </Row>
              <Row label="total">{withThousands(total)}</Row>
              <Row label="coste">{fmtCost(session.cost)}</Row>
              {percent != null && (
                <div className="pt-1">
                  <div className="mb-1 flex items-center justify-between text-[0.625rem] text-zinc-500">
                    <span>contexto</span>
                    <span className={percent >= 90 ? "text-red-400" : percent >= 70 ? "text-amber-400" : ""}>
                      {percent.toFixed(1)} %
                    </span>
                  </div>
                  <div className="h-1 overflow-hidden rounded bg-zinc-800">
                    <div
                      className={`h-full ${percent >= 90 ? "bg-red-500" : percent >= 70 ? "bg-amber-400" : "bg-emerald-500"}`}
                      style={{ width: `${percent}%` }}
                    />
                  </div>
                </div>
              )}
              <div className="flex items-center gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => {
                    if (!confirmCompact) {
                      setConfirmCompact(true);
                      window.setTimeout(() => setConfirmCompact(false), 4000);
                      return;
                    }
                    setConfirmCompact(false);
                    onCompact();
                  }}
                  title="Resume el contexto del modelo (cuesta un turno)"
                  className={`rounded border px-2 py-1 font-mono text-[0.625rem] uppercase tracking-widest transition ${
                    confirmCompact
                      ? "border-amber-500/60 bg-amber-500/10 text-amber-300"
                      : "border-zinc-800 text-zinc-400 hover:border-zinc-700 hover:text-amber-400"
                  }`}
                >
                  {confirmCompact ? "¿compactar? sí" : "compactar"}
                </button>
                <span className="text-[0.625rem] text-zinc-600">
                  {busy ? "se hará en el siguiente paso" : "resume el contexto del modelo"}
                </span>
              </div>
            </Section>
          </>
        )}
      </div>
    </aside>
  );
}
