/**
 * Panel del motor MLX (M4): runtime, descargas, server y muestreo.
 *
 * Cajón derecho sobre el chat, como el panel de llama. Aquí se pide el consentimiento
 * para instalar el runtime (uv + venv con mlx-lm, cientos de MB) y para descargar el
 * modelo (~4 GB). El panel no ejecuta nada por sí mismo: avisa a `App`, que llama a Rust.
 */

import { useState, type ReactNode } from "react";
import { X } from "lucide-react";
import { modelUsable, stateLabel } from "./lib/adapters";
import type { MlxServerHandle } from "./lib/api";
import type { MlxCatalog, MlxEntryView, MlxProgressPayload } from "./lib/engine";
import { SAMPLING_FIELDS, type MlxSampling } from "./lib/sampling";
import { budgetLabel, stepBudget } from "./lib/context";
import type { EngineStatus } from "../types/ui";

/**
 * Tamaño orientativo del runtime, medido en M0 (venv con mlx-lm 0.32.2 = 371 MB; uv ~20 MB).
 * Solo se muestra antes de pedir consentimiento.
 */
const RUNTIME_ESTIMATE = "≈ 400 MB (uv ~20 MB + venv con mlx-lm, 371 MB medido en M0)";

interface Props {
  open: boolean;
  onClose: () => void;
  width: number;

  catalog: MlxCatalog | null;
  catalogError: string | null;
  handle: MlxServerHandle | null;
  status: EngineStatus;
  modelReady: boolean;
  lastLog: string | null;

  progress: MlxProgressPayload | null;
  op: { kind: "install" | "remove" | "download" | "compact"; modelId?: string } | null;
  opResult: string | null;
  opError: string | null;

  onInstall: () => void;
  onAskRemove: () => void;
  onDownload: (modelId: string, includeOptional: boolean) => void;
  onStop: () => void;
  onRefresh: () => void;

  sampling: MlxSampling;
  onSamplingChange: (next: MlxSampling) => void;
  onResetSampling: () => void;

  /** Estado del contexto del hilo abierto (mensajes totales, cubiertos por un resumen y pendientes). */
  context: {
    turns: number;
    covered: number;
    pending: number;
    hasSession: boolean;
    /** Límite de envío en tokens (`null` = sin límite). */
    budget: number | null;
    /** Mensajes del historial que el próximo turno dejaría fuera del límite. */
    dropped: number;
    /** Tokens estimados que se enviarían en el próximo turno. */
    estimated: number;
    /** Tokens del último prompt, medidos por el server. */
    lastPromptTokens: number | null;
  };
  onCompact: () => void;
  onBudgetChange: (budget: number | null) => void;
}

function fmtBytes(n: number): string {
  if (n >= 1_000_000_000) return `${(n / 1_000_000_000).toFixed(2)} GB`;
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(0)} MB`;
  return `${n} B`;
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="border-b border-zinc-800 px-4 py-3">
      <h3 className="mb-2 font-mono text-[0.625rem] uppercase tracking-[0.2em] text-zinc-600">{title}</h3>
      <div className="space-y-2 font-mono text-[0.6875rem] text-zinc-400">{children}</div>
    </section>
  );
}

const BUTTON =
  "rounded border px-2 py-1 font-mono text-[0.6875rem] transition disabled:cursor-not-allowed disabled:opacity-50";
const BUTTON_IDLE = `${BUTTON} border-zinc-800 bg-zinc-900 text-zinc-300 hover:border-zinc-700`;
const BUTTON_AMBER = `${BUTTON} border-amber-700/60 bg-amber-950/35 text-amber-300 hover:bg-amber-900/20`;

export default function EnginePanel(props: Props) {
  const [consentRuntime, setConsentRuntime] = useState(false);
  const [consentModel, setConsentModel] = useState<Record<string, boolean>>({});
  /** Primer clic de COMPACTAR: el segundo, dentro de 4 s, confirma (cuesta un turno del modelo). */
  const [armed, setArmed] = useState(false);

  if (!props.open) return null;

  const runtime = props.catalog?.runtime ?? null;
  const busy = props.op !== null;
  const notApplicable = props.catalog?.entries.every((e) => e.state === "no_aplicable") ?? false;
  const compactBlocker = !props.context.hasSession
    ? "guarda un turno antes de compactar"
    : props.context.pending === 0
      ? "nada nuevo que resumir"
      : props.handle == null
        ? "arranca el servidor"
        : null;

  return (
    <aside
      style={{ width: props.width }}
      className="absolute inset-y-0 right-0 z-40 flex flex-col border-l border-zinc-800 bg-zinc-950/95 shadow-2xl backdrop-blur"
    >
      <header className="flex shrink-0 items-center justify-between border-b border-zinc-800 px-4 py-3">
        <div className="min-w-0">
          <div className="font-mono text-[0.625rem] uppercase tracking-[0.2em] text-zinc-600">motor</div>
          <h2 className="truncate font-mono text-base text-zinc-100">MLX · mlx_lm.server</h2>
        </div>
        <div className="flex items-center gap-1">
          <button type="button" onClick={props.onRefresh} disabled={busy} className={BUTTON_IDLE}>
            REFRESCAR
          </button>
          <button
            type="button"
            onClick={props.onClose}
            title="Cerrar"
            className="rounded border border-zinc-800 p-1 text-zinc-500 transition hover:border-zinc-700 hover:text-zinc-300"
          >
            <X size={12} />
          </button>
        </div>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        {props.catalogError && (
          <div className="whitespace-pre-line px-4 py-3 font-mono text-[0.6875rem] text-red-400">
            {props.catalogError}
          </div>
        )}

        {notApplicable && (
          <div className="px-4 py-3 font-mono text-[0.6875rem] text-zinc-500">
            MLX solo funciona en macOS con Apple Silicon. En este equipo las entradas no son aplicables.
          </div>
        )}

        {/* ---- Runtime ---- */}
        <Section title="runtime">
          {runtime ? (
            <>
              <div className="text-zinc-200">
                {runtime.state.replace(/_/g, " ").toUpperCase()}
                <span className="text-zinc-600"> · {runtime.reason}</span>
              </div>
              {runtime.installed && (
                <div className="space-y-0.5 text-zinc-500">
                  <div>mlx-lm {runtime.installed.mlxLmVersion} · mlx {runtime.installed.mlxVersion}</div>
                  <div>uv {runtime.installed.uvVersion} · python {runtime.installed.python}</div>
                  <div>venv {runtime.installed.venvSizeMB} MB · instalado {runtime.installed.installedAt}</div>
                </div>
              )}
              <div className="space-y-0.5 break-all text-zinc-600">
                <div>data dir: {runtime.dataDir}</div>
                <div>venv: {runtime.venvPath}</div>
                <div>runtime.json: {runtime.runtimeJsonPath}</div>
              </div>
              <div className="text-zinc-600">
                fijado: mlx-lm {props.catalog?.pinned.mlxLm} · mlx {props.catalog?.pinned.mlx} · uv{" "}
                {props.catalog?.pinned.uv} · Python {props.catalog?.pinned.pythonTarget}+
              </div>

              {runtime.state !== "listo" && runtime.state !== "no_aplicable" && (
                <div className="space-y-2 pt-1">
                  <div className="text-zinc-500">{RUNTIME_ESTIMATE}</div>
                  <label className="flex items-center gap-2 text-zinc-300">
                    <input
                      type="checkbox"
                      checked={consentRuntime}
                      onChange={(e) => setConsentRuntime(e.target.checked)}
                    />
                    Acepto la descarga e instalación en el data dir de la app
                  </label>
                  <button
                    type="button"
                    onClick={props.onInstall}
                    disabled={!consentRuntime || busy}
                    className={BUTTON_AMBER}
                  >
                    INSTALAR RUNTIME
                  </button>
                </div>
              )}

              {runtime.state === "listo" && (
                <div className="pt-1">
                  <button type="button" onClick={props.onAskRemove} disabled={busy} className={BUTTON_IDLE}>
                    BORRAR RUNTIME…
                  </button>
                </div>
              )}
            </>
          ) : (
            <div className="text-zinc-600">{props.catalogError ? "sin datos" : "leyendo…"}</div>
          )}
        </Section>

        {/* ---- Contexto ---- */}
        <Section title="contexto">
          <div className="text-zinc-500">
            {props.context.covered === 0
              ? `completo: el modelo recibe los ${props.context.turns} mensajes del hilo`
              : `resumen de ${props.context.covered} mensajes + ${props.context.pending} posteriores`}
          </div>
          <div className="text-zinc-600">
            Compactar pide al modelo un resumen de lo que aún no cubre ningún resumen (sin razonamiento).
            El hilo no se borra: solo cambia lo que se envía al modelo.
          </div>
          <div className="flex flex-wrap items-center gap-2 pt-2">
            <span className="text-zinc-500">límite de envío</span>
            <button
              type="button"
              onClick={() => props.onBudgetChange(stepBudget(props.context.budget, -1))}
              disabled={stepBudget(props.context.budget, -1) === props.context.budget}
              title="Disminuir el límite de tokens que se envían al modelo"
              className={BUTTON_IDLE}
            >
              −
            </button>
            <span className="min-w-[4.5rem] text-center text-zinc-200">
              {budgetLabel(props.context.budget)}
            </span>
            <button
              type="button"
              onClick={() => props.onBudgetChange(stepBudget(props.context.budget, 1))}
              disabled={stepBudget(props.context.budget, 1) === props.context.budget}
              title="Aumentar el límite de tokens que se envían al modelo"
              className={BUTTON_IDLE}
            >
              +
            </button>
          </div>
          <div className="text-zinc-600">
            {props.context.dropped > 0
              ? `el próximo turno deja fuera ${props.context.dropped} mensajes antiguos (≈${props.context.estimated} tokens)`
              : `el próximo turno cabe entero (≈${props.context.estimated} tokens estimados)`}
          </div>
          <div className="text-zinc-600">
            último envío:{" "}
            {props.context.lastPromptTokens != null
              ? `${props.context.lastPromptTokens} tokens (medidos por el server)`
              : "—"}
          </div>
          <div className="text-zinc-600">
            El límite recorta lo que se envía; no reduce la memoria del server, porque `mlx_lm.server`
            0.32.2 no tiene opción para limitar su caché (`--max-kv-size` no existe).
          </div>
          <div className="flex flex-wrap items-center gap-2 pt-1">
            <button
              type="button"
              disabled={compactBlocker != null || busy}
              onClick={() => {
                if (!armed) {
                  setArmed(true);
                  window.setTimeout(() => setArmed(false), 4000);
                  return;
                }
                setArmed(false);
                props.onCompact();
              }}
              className={BUTTON_AMBER}
            >
              {armed ? "¿compactar? sí" : "COMPACTAR CONTEXTO"}
            </button>
            {compactBlocker && <span className="text-zinc-600">{compactBlocker}</span>}
          </div>
        </Section>

        {/* ---- Modelos ---- */}
        <Section title="modelos">
          {(props.catalog?.entries ?? []).map((entry: MlxEntryView) => {
            const canDownload = entry.state === "falta_descargar" || entry.state === "error";
            const consent = consentModel[entry.id] ?? false;
            return (
              <div key={entry.id} className="space-y-1.5 rounded border border-zinc-800/70 p-2">
                <div className="text-zinc-200">{entry.name}</div>
                <div className="text-zinc-500">
                  {stateLabel(entry.state)}
                  {entry.reason ? <span className="text-zinc-600"> · {entry.reason}</span> : null}
                </div>
                <div className="break-all text-zinc-600">{entry.repo} · rev {entry.revision.slice(0, 8)}</div>
                <div className="text-zinc-600">
                  ficheros {entry.filesPresent}/{entry.filesRequired} obligatorios · caché{" "}
                  {fmtBytes(entry.bytesCached)} de ~{fmtBytes(entry.sizeBytes)}
                </div>
                {entry.filesMissing.length > 0 && (
                  <div className="break-all text-zinc-600">faltan: {entry.filesMissing.join(", ")}</div>
                )}
                {entry.sizeMismatches.length > 0 && (
                  <div className="break-all text-red-400">tamaño distinto: {entry.sizeMismatches.join(", ")}</div>
                )}
                <div className="break-all text-zinc-600">caché HF: {entry.cacheDir}</div>

                {canDownload && (
                  <div className="space-y-2 pt-1">
                    <label className="flex items-center gap-2 text-zinc-300">
                      <input
                        type="checkbox"
                        checked={consent}
                        onChange={(e) => setConsentModel((prev) => ({ ...prev, [entry.id]: e.target.checked }))}
                      />
                      Acepto bajar ~{fmtBytes(entry.sizeBytes)} a la caché de Hugging Face
                    </label>
                    <button
                      type="button"
                      onClick={() => props.onDownload(entry.id, false)}
                      disabled={!consent || busy}
                      className={BUTTON_AMBER}
                    >
                      {entry.state === "error" ? "REINTENTAR DESCARGA" : "DESCARGAR MODELO"}
                    </button>
                  </div>
                )}
                {modelUsable(entry.state) && (
                  <div className="text-emerald-500/80">listo para usar desde la barra lateral</div>
                )}
              </div>
            );
          })}
        </Section>

        {/* ---- Operación en curso y resultado ---- */}
        {(props.op || props.opResult || props.opError) && (
          <Section title="operación">
            {props.op && (
              <div className="text-amber-400">
                {props.op.kind === "install" && "instalando runtime…"}
                {props.op.kind === "remove" && "borrando runtime…"}
                {props.op.kind === "download" && `descargando ${props.op.modelId}…`}
                {props.op.kind === "compact" && "compactando contexto…"}
              </div>
            )}
            {props.op && props.progress && (
              <div className="break-all text-zinc-500">
                {props.progress.phase}
                {props.progress.step ? ` · ${props.progress.step}` : ""}
                {props.progress.message ? ` · ${props.progress.message}` : ""}
              </div>
            )}
            {props.opResult && <div className="whitespace-pre-line text-emerald-500/90">{props.opResult}</div>}
            {props.opError && <div className="whitespace-pre-line text-red-400">{props.opError}</div>}
          </Section>
        )}

        {/* ---- Servidor ---- */}
        <Section title="servidor">
          {props.handle ? (
            <>
              <div className="text-zinc-200">
                {props.handle.modelId} · puerto {props.handle.port} · pid {props.handle.pid}
              </div>
              <div className="text-zinc-500">
                {props.modelReady
                  ? "modelo cargado (ya hubo un turno)"
                  : "server arriba · el modelo se carga en el primer turno"}
              </div>
              <div className="break-all text-zinc-600">{props.handle.modelPath ?? props.handle.repo}</div>
              <div className="text-zinc-600">
                sin clave de API (D7): escucha en 127.0.0.1 y solo acepta orígenes de la app
              </div>
            </>
          ) : (
            <div className="text-zinc-500">
              {props.status === "starting" ? "arrancando…" : "sin servidor arrancado"}
            </div>
          )}
          <div className="pt-1">
            <button type="button" onClick={props.onStop} disabled={!props.handle || busy} className={BUTTON_IDLE}>
              PARAR SERVIDOR
            </button>
          </div>
          {props.lastLog && <div className="break-all text-zinc-600">{props.lastLog}</div>}
        </Section>

        {/* ---- Muestreo ---- */}
        <Section title="muestreo">
          <div className="text-zinc-500">
            vacío = automático. `mlx_lm.server` no expone el muestreo efectivo, así que la UI no muestra
            un valor por defecto.
          </div>
          {SAMPLING_FIELDS.map((field) => (
            <label key={field.key} className="flex items-center justify-between gap-3">
              <span className="text-zinc-400">{field.label}</span>
              <input
                type="number"
                inputMode="decimal"
                step={field.step}
                min={field.min}
                max={field.max}
                placeholder="automático"
                value={props.sampling[field.key]}
                onChange={(e) => props.onSamplingChange({ ...props.sampling, [field.key]: e.target.value })}
                className="w-32 rounded border border-zinc-800 bg-zinc-900 px-2 py-1 text-right text-zinc-200 outline-none focus:border-amber-600/60"
              />
            </label>
          ))}
          <div className="pt-1">
            <button type="button" onClick={props.onResetSampling} className={BUTTON_IDLE}>
              RESTABLECER AUTOMÁTICO
            </button>
          </div>
        </Section>
      </div>
    </aside>
  );
}
