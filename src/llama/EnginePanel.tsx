/**
 * Panel del motor local (fase L5).
 *
 * Cajón derecho **siempre montado** (como `FilesPanel`), para no perder el estado
 * mientras se usa el chat. No habla con el server: pinta lo que dicen Rust
 * (`llama_detect`, `llama_backends_available`, `llama_test_backend`,
 * `llama_download_backend`) y avisa al shell para reiniciar el motor cuando cambia
 * el backend.
 *
 * Reglas que vienen del plan y que este componente respeta:
 * - **Tres estados** por GPU y backend con el **motivo** visible (D-L31); el `gfx`
 *   estimado se marca como pista, no como hecho.
 * - **PROBAR** es lo único que escribe la preferencia, y solo si `--list-devices`
 *   confirma una GPU (D-L29). Si el plugin está roto, no se escribe nada.
 * - **Descargar exige consentimiento explícito** y se avisa del tamaño y del hash
 *   (D-L33). El plugin se queda en el data dir; nunca se copia junto al loader.
 */

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { AlertTriangle, Download, FlaskConical, RefreshCw, RotateCcw, Trash2, X } from "lucide-react";
import type { EngineStatus } from "../types/ui";
import type { LlamaModelProps } from "./lib/api";
import {
  SAMPLING_FIELDS,
  effectiveSampling,
  type LlamaSampling,
} from "./lib/sampling";
import {
  FLAG_FIELDS,
  FLASH_ATTN_VALUES,
  appliedSummary,
  flagsSummary,
  type LlamaFlags,
} from "./lib/options";
import { statusLabel } from "./lib/adapters";
import { timeAgo } from "../utils";
import {
  GPU_BACKENDS,
  backendsAvailable,
  gpuKey,
  downloadBackend,
  stateClass,
  stateLabel,
  testBackend,
  type BackendsAvailable,
  type Detection,
} from "./lib/engine";
import { downloadModel, listModels, type LlamaModelEntry, type LlamaServerHandle } from "./lib/api";

interface Props {
  open: boolean;
  onClose: () => void;

  status: EngineStatus;
  version: string | null;
  backend: string | null;
  preferredBackend: string | null;
  /** Preferencia por GPU (`pciId` → backend), D-L30. */
  backendPreferences: Record<string, string>;
  /** Override de ROCm activado por GPU (`pciId` → versión), D-L27. */
  overrides: Record<string, string>;
  onToggleOverride: (gpuKey: string, value: string | null) => void;
  /** Borra el plugin de un backend (siempre con confirmación, D-L33). */
  onAskRemovePlugin: (backend: string) => void;
  removingPlugin: string | null;
  /** Muestreo con «vacío = automático» (D-L11). */
  sampling: LlamaSampling;
  onSamplingChange: (next: LlamaSampling) => void;
  /** `/props` del modelo activo (para enseñar el muestreo efectivo). */
  modelProps: LlamaModelProps | null;

  /** Flags de arranque escritos en el panel (F8). Vacío = lo decide el server. */
  flags: LlamaFlags;
  onFlagsChange: (next: LlamaFlags) => void;
  /** Lo que Rust aplicó en **este** arranque (`llama_start` → `flags`). */
  appliedFlags: Record<string, string | null> | null;
  /** `n_ctx` efectivo de `/props`: con varios slots es `ctx / slots`. */
  ctxEffective: number | null;

  /** F11: cargar/soltar/borrar desde el catálogo del panel. */
  activeModel: string | null;
  onLoadModel: (model: string) => void;
  onUnloadModel: (model: string) => void;
  /** Pedir confirmación antes de borrar (el borrado toca la caché de HF). */
  onAskRemoveModel: (model: string) => void;
  removingModel: string | null;
  /** El motor está generando: los botones del catálogo se deshabilitan. */
  busy: boolean;
  pid?: number | null;
  modelsDir: string | null;
  pluginDir: string | null;
  configPath: string | null;
  models: LlamaModelEntry[];
  /** Reinicia el motor (stop + start) para aplicar un backend nuevo. */
  onRestart: () => void;
  restarting: boolean;

  detection: Detection | null;
  available: BackendsAvailable | null;
  loadingDetection: boolean;
  onReloadDetection: () => void;

  /** Backend pendiente de confirmar descarga. */
  pendingDownload: string | null;
  consent: boolean;
  downloadBusy: boolean;
  downloadError: string | null;
  downloadInfo: string | null;
  onAskDownload: (backend: string | null) => void;
  onConsent: (value: boolean) => void;
  onConfirmDownload: (backend: string) => void;

  /** Backend que se está probando ahora mismo. */
  testing: string | null;
  testResult: { backend: string; ok: boolean; output: string; keys: string[] } | null;
  onTest: (backend: string) => void;

  width: number;
  /** Handle del server (sin él no se puede pedir una descarga nueva). */
  handle: LlamaServerHandle | null;
  /** Tras una descarga, el shell vuelve a leer el catálogo. */
  onRefreshCatalog: () => void;
  children?: ReactNode;
}

const STATE_ORDER = ["compatible_ahora", "falta_descargar", "no_soportado", "no_aplicable"] as const;

export default function EnginePanel(props: Props) {
  const { detection, available } = props;

  useEffect(() => {
    if (props.open) props.onReloadDetection();
    // Solo al abrir: recargar en cada render sería un bucle de `dlopen`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.open]);

  const pluginFor = useCallback(
    (backend: string) => available?.plugins?.[backend] ?? null,
    [available],
  );

  const loadedModels = props.models.filter((m) => m.status === "loaded");

  // ---- Descarga de GGUF desde Hugging Face ----
  const [spec, setSpec] = useState("");
  const [ggufConsent, setGgufConsent] = useState(false);
  const [ggufBusy, setGgufBusy] = useState(false);
  const [ggufStatus, setGgufStatus] = useState<string | null>(null);
  const [ggufError, setGgufError] = useState<string | null>(null);
  const pollRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (pollRef.current != null) window.clearInterval(pollRef.current);
    };
  }, []);

  /**
   * `POST /models` responde antes de descargar: el progreso se sigue leyendo el
   * catálogo (en `b12521` el modelo sale con su `status` mientras baja).
   */
  const startGgufDownload = useCallback(async () => {
    const value = spec.trim();
    if (!props.handle || !value) return;

    setGgufBusy(true);
    setGgufError(null);
    setGgufStatus(`petición enviada: ${value}`);

    try {
      await downloadModel(props.handle, value);
    } catch (err) {
      setGgufBusy(false);
      setGgufStatus(null);
      setGgufError(err instanceof Error ? err.message : String(err));
      return;
    }

    if (pollRef.current != null) window.clearInterval(pollRef.current);
    const started = Date.now();
    pollRef.current = window.setInterval(() => {
      void (async () => {
        if (!props.handle) return;
        try {
          const catalog = await listModels(props.handle);
          const match = catalog.find((model) => value.includes(model.id) || model.id.includes(value.split(":")[0].split("/").pop() ?? ""));
          const minutes = ((Date.now() - started) / 60000).toFixed(1);
          if (match) {
            setGgufStatus(`${match.id} · ${match.status ?? "en curso"} · ${minutes} min`);
            if (match.status === "unloaded" || match.status === "loaded") {
              if (pollRef.current != null) window.clearInterval(pollRef.current);
              pollRef.current = null;
              setGgufBusy(false);
              setGgufStatus(`${match.id} listo (${match.status}) · ${minutes} min`);
              props.onRefreshCatalog();
            }
          } else {
            setGgufStatus(`descargando ${value} · ${minutes} min`);
          }
          if (Date.now() - started > 60 * 60 * 1000) {
            if (pollRef.current != null) window.clearInterval(pollRef.current);
            pollRef.current = null;
            setGgufBusy(false);
            setGgufStatus("se dejó de seguir la descarga (1 h): mira el catálogo");
          }
        } catch (err) {
          setGgufError(err instanceof Error ? err.message : String(err));
        }
      })();
    }, 1500);
  }, [props]);

  return (
    <aside
      style={{ width: props.width }}
      className={`absolute inset-y-0 right-0 z-30 flex max-w-[85%] flex-col border-l border-zinc-800 bg-zinc-950/95 shadow-2xl backdrop-blur transition-transform duration-200 ${
        props.open ? "translate-x-0" : "translate-x-full"
      }`}
      aria-hidden={!props.open}
    >
      <div className="flex shrink-0 items-start justify-between gap-2 border-b border-zinc-800 px-4 py-3">
        <div className="min-w-0">
          <div className="font-mono text-[0.625rem] uppercase tracking-[0.2em] text-zinc-600">
            motor local
          </div>
          <h2 className="truncate font-mono text-sm text-zinc-100">llama.cpp · {props.backend ?? "—"}</h2>
        </div>
        <button
          type="button"
          onClick={props.onClose}
          title="Cerrar el panel"
          className="rounded border border-zinc-800 p-1 text-zinc-500 transition hover:border-zinc-700 hover:text-zinc-300"
        >
          <X size={12} />
        </button>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-3">
        {/* --- estado del server --- */}
        <section className="mb-4">
          <div className="mb-1 flex items-center justify-between gap-2">
            <h3 className="font-mono text-[0.625rem] uppercase tracking-[0.2em] text-zinc-600">
              server
            </h3>
            <button
              type="button"
              onClick={props.onRestart}
              disabled={props.restarting}
              title="Parar y volver a arrancar el motor (hace falta al cambiar de backend)"
              className="flex items-center gap-1 rounded border border-zinc-800 bg-zinc-900 px-2 py-0.5 font-mono text-[0.625rem] text-zinc-300 transition hover:border-zinc-700 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <RotateCcw size={10} />
              REINICIAR
            </button>
          </div>
          <dl className="space-y-0.5 font-mono text-[0.6875rem]">
            <Row label="estado" value={props.status.toUpperCase()} tone={props.status === "error" ? "bad" : props.status === "busy" ? "warn" : "ok"} />
            <Row label="versión" value={props.version ?? "—"} />
            <Row label="backend" value={props.backend ?? "—"} />
            <Row
              label="preferido (global)"
              value={props.preferredBackend ?? "—"}
            />
            <Row label="pid" value={props.pid != null ? String(props.pid) : "—"} />
            <Row
              label="modelos"
              value={loadedModels.length ? loadedModels.map((m) => m.id).join(", ") : "ninguno cargado"}
            />
          </dl>
          {props.modelsDir && (
            <div className="mt-1 truncate font-mono text-[0.625rem] text-zinc-600" title={props.modelsDir}>
              modelos: {props.modelsDir}
            </div>
          )}
          {props.pluginDir && (
            <div className="truncate font-mono text-[0.625rem] text-zinc-600" title={props.pluginDir}>
              plugins: {props.pluginDir}
            </div>
          )}
        </section>

        {/* --- catálogo del router (F11: cargar, soltar, borrar) --- */}
        <section className="mb-4">
          <div className="mb-1 flex items-center justify-between gap-2">
            <h3 className="font-mono text-[0.625rem] uppercase tracking-[0.2em] text-zinc-600">
              catálogo
            </h3>
            <span className="font-mono text-[0.625rem] text-zinc-600">
              {props.models.length} entrada(s)
            </span>
          </div>

          {props.models.length === 0 && (
            <div className="font-mono text-[0.6875rem] text-zinc-600">
              el router no tiene modelos: baja uno abajo o enlaza un GGUF en el directorio de modelos
            </div>
          )}

          <div className="space-y-1">
            {props.models.map((model) => {
              const activo = model.id === props.activeModel;
              const cargado = model.status === "loaded";
              const removable = model.can_remove === true;
              return (
                <div
                  key={model.id}
                  className={`rounded border px-2 py-1 ${
                    activo ? "border-amber-800/60 bg-amber-950/20" : "border-zinc-800/60 bg-zinc-900/40"
                  }`}
                >
                  <div className="flex items-center gap-2">
                    <span
                      className="min-w-0 flex-1 truncate font-mono text-[0.6875rem] text-zinc-200"
                      title={model.id}
                    >
                      {model.id}
                    </span>
                    <span className="shrink-0 font-mono text-[0.625rem] text-zinc-500">
                      {statusLabel(model.status)}
                    </span>
                  </div>

                  <div className="mt-0.5 flex flex-wrap items-center gap-1 font-mono text-[0.625rem]">
                    <span
                      className="text-zinc-600"
                      title={
                        removable
                          ? "la caché de Hugging Face: el server puede borrarla"
                          : "directorio de modelos: el server NO lo borra (responde 500 «not removable»)"
                      }
                    >
                      {model.source ?? "—"}
                      {removable ? " · se puede borrar" : ""}
                    </span>
                    <span className="min-w-0 flex-1" />
                    {!cargado && (
                      <button
                        type="button"
                        onClick={() => props.onLoadModel(model.id)}
                        disabled={props.busy}
                        className="rounded border border-zinc-800 bg-zinc-900 px-1.5 py-0.5 text-zinc-300 transition hover:border-zinc-700 disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        CARGAR
                      </button>
                    )}
                    {cargado && (
                      <button
                        type="button"
                        onClick={() => props.onUnloadModel(model.id)}
                        disabled={props.busy}
                        className="rounded border border-zinc-800 bg-zinc-900 px-1.5 py-0.5 text-zinc-300 transition hover:border-zinc-700 disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        SOLTAR
                      </button>
                    )}
                    {removable && (
                      <button
                        type="button"
                        onClick={() => props.onAskRemoveModel(model.id)}
                        disabled={props.busy || props.removingModel !== null}
                        title="Borra el fichero de la caché de Hugging Face (el modelo se suelta). Se puede volver a descargar."
                        className="flex items-center gap-1 rounded border border-red-900/50 px-1.5 py-0.5 text-red-300/90 transition hover:bg-red-950/40 disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        <Trash2 size={10} />
                        {props.removingModel === model.id ? "BORRANDO…" : "BORRAR"}
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          <div className="mt-1 font-mono text-[0.625rem] leading-relaxed text-zinc-600">
            BORRAR es solo para las entradas de la caché. Un GGUF que está en el directorio de
            modelos lo borra el disco, no el server (medido: responde 500 «not removable»).
          </div>
        </section>

        {/* --- detección --- */}
        <section className="mb-4">
          <div className="mb-1 flex items-center justify-between gap-2">
            <h3 className="font-mono text-[0.625rem] uppercase tracking-[0.2em] text-zinc-600">
              detección
            </h3>
            <button
              type="button"
              onClick={props.onReloadDetection}
              disabled={props.loadingDetection}
              title="Volver a detectar (tarda ~70 ms: sysfs + ICD + dlopen)"
              className="flex items-center gap-1 rounded border border-zinc-800 bg-zinc-900 px-2 py-0.5 font-mono text-[0.625rem] text-zinc-300 transition hover:border-zinc-700 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <RefreshCw size={10} className={props.loadingDetection ? "animate-spin" : ""} />
              REFRESCAR
            </button>
          </div>

          {!detection && (
            <div className="font-mono text-[0.6875rem] text-zinc-600">
              {props.loadingDetection ? "detectando…" : "sin datos de detección"}
            </div>
          )}

          {detection && (
            <>
              <div className="mb-2 flex flex-wrap items-center gap-2 font-mono text-[0.625rem] text-zinc-500">
                <span>recomendado: <span className="text-amber-300">{detection.recommended}</span></span>
                <span className="text-zinc-700">·</span>
                <span>{timeAgo(new Date(detection.detectadoEn).toISOString())}</span>
                {detection.cpuOnly && (
                  <>
                    <span className="text-zinc-700">·</span>
                    <span className="text-amber-400">sin GPU usable: CPU</span>
                  </>
                )}
              </div>

              {detection.gpus.length === 0 && (
                <div className="font-mono text-[0.6875rem] text-zinc-600">
                  no se ha detectado ninguna GPU; el motor va en CPU
                </div>
              )}

              {detection.gpus.map((gpu) => (
                <div
                  key={`${gpu.name}-${gpu.pciId ?? ""}`}
                  className="mb-2 rounded border border-zinc-800 bg-zinc-900/40 p-2"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="truncate font-mono text-[0.75rem] text-zinc-200" title={gpu.name}>
                        {gpu.name}
                      </div>
                      <div className="font-mono text-[0.625rem] text-zinc-500">
                        {gpu.vendor}
                        {gpu.pciId ? ` · ${gpu.pciId}` : ""}
                        {gpu.driver ? ` · ${gpu.driver}` : ""}
                        {gpu.vramMB
                          ? ` · ${(gpu.vramMB / 1024).toFixed(1)} GB${
                              gpu.vramApprox ? " (aprox.)" : ""
                            }`
                          : ""}
                      </div>
                      {gpu.gfx && (
                        <div className="font-mono text-[0.625rem] text-zinc-500">
                          gfx: {gpu.gfx}
                          {gpu.gfxEstimado && (
                            <span
                              className="ml-1 text-amber-500"
                              title="Deducido del nombre del ICD, no de la tabla de PCI: es una pista"
                            >
                              (estimado)
                            </span>
                          )}
                        </div>
                      )}
                      {gpu.vramApprox && gpu.vramNote && (
                        <div className="font-mono text-[0.625rem] text-zinc-600">
                          VRAM aproximada: {gpu.vramNote}
                        </div>
                      )}
                      <div className="font-mono text-[0.625rem] text-zinc-500">
                        preferido:{" "}
                        {props.backendPreferences[gpuKey(gpu)] ? (
                          <span className="text-amber-300">{props.backendPreferences[gpuKey(gpu)]}</span>
                        ) : (
                          <span className="text-zinc-600">sin confirmar (PROBAR)</span>
                        )}
                      </div>
                    </div>
                  </div>

                  <div className="mt-2 space-y-1">
                    {GPU_BACKENDS.filter((backend) => {
                      const verdict = gpu.backends[backend];
                      if (!verdict) return false;
                      if (verdict.state === "no_aplicable" && backend !== "metal" && backend !== "cuda") return false;
                      if (backend === "metal" && verdict.state === "no_aplicable") return false;
                      if (backend === "cuda" && verdict.state === "no_aplicable") return false;
                      return true;
                    }).map((backend) => {
                      const verdict = gpu.backends[backend];
                      const plugin = pluginFor(backend);
                      const canDownload =
                        verdict.state === "falta_descargar" && (backend === "vulkan" || backend === "rocm");
                      const canTest = backend !== "metal" && backend !== "cuda";
                      const pending = props.pendingDownload === backend;

                      return (
                        <div key={backend} className="rounded border border-zinc-800/60 px-2 py-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="w-14 shrink-0 font-mono text-[0.6875rem] text-zinc-300">
                              {backend}
                            </span>
                            <span
                              className={`rounded border px-1.5 py-[1px] font-mono text-[0.5625rem] uppercase tracking-wider ${stateClass(verdict.state)}`}
                            >
                              {stateLabel(verdict.state)}
                            </span>
                            {verdict.reason && (
                              <span className="min-w-0 flex-1 truncate font-mono text-[0.625rem] text-zinc-500" title={verdict.reason}>
                                {verdict.reason}
                              </span>
                            )}
                          </div>

                          {verdict.state === "falta_descargar" && verdict.sizeMB != null && (
                            <div className="mt-0.5 font-mono text-[0.625rem] text-amber-400/80">
                              falta el plugin · {verdict.sizeMB.toFixed(1)} MB
                            </div>
                          )}
                          {verdict.override && (
                            <div className="mt-1 flex flex-wrap items-center gap-2 font-mono text-[0.625rem]">
                              <span className="text-zinc-500">
                                override: HSA_OVERRIDE_GFX_VERSION={verdict.override}
                              </span>
                              {(() => {
                                const key = gpuKey(gpu);
                                const enabled = Boolean(props.overrides[key]);
                                return (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      props.onToggleOverride(
                                        key,
                                        enabled ? null : (verdict.override ?? null),
                                      )
                                    }
                                    title="Un override global puede romper una GPU que sí está soportada: se activa solo para esta GPU y queda registrado en config.json"
                                    className={`rounded border px-2 py-0.5 transition ${
                                      enabled
                                        ? "border-amber-700/60 bg-amber-950/35 text-amber-300"
                                        : "border-zinc-800 bg-zinc-900 text-zinc-400 hover:border-zinc-700"
                                    }`}
                                  >
                                    {enabled ? "OVERRIDE ACTIVO (desactivar)" : "ACTIVAR OVERRIDE EN ESTA GPU"}
                                  </button>
                                );
                              })()}
                              {props.overrides[gpuKey(gpu)] && (
                                <span className="text-amber-400/80">
                                  se aplicará al arrancar el motor
                                </span>
                              )}
                            </div>
                          )}

                          <div className="mt-1 flex flex-wrap items-center gap-1">
                            {canTest && (
                              <button
                                type="button"
                                onClick={() => props.onTest(backend)}
                                disabled={props.testing !== null}
                                title="Cargar el backend y leer --list-devices. Si confirma una GPU, escribe la preferencia."
                                className="flex items-center gap-1 rounded border border-zinc-800 bg-zinc-900 px-2 py-0.5 font-mono text-[0.625rem] text-zinc-300 transition hover:border-zinc-700 disabled:cursor-not-allowed disabled:opacity-50"
                              >
                                <FlaskConical size={10} />
                                {props.testing === backend ? "PROBANDO…" : "PROBAR"}
                              </button>
                            )}
                            {canDownload && (
                              <button
                                type="button"
                                onClick={() => props.onAskDownload(pending ? null : backend)}
                                disabled={props.downloadBusy}
                                className="flex items-center gap-1 rounded border border-amber-800/60 bg-amber-950/30 px-2 py-0.5 font-mono text-[0.625rem] text-amber-300 transition hover:bg-amber-900/25 disabled:cursor-not-allowed disabled:opacity-50"
                              >
                                <Download size={10} />
                                {plugin?.exists ? "REPARAR" : "DESCARGAR"}
                              </button>
                            )}
                          </div>

                          {pending && (
                            <div className="mt-1 rounded border border-amber-900/50 bg-amber-950/20 p-2">
                              <div className="flex items-start gap-2 font-mono text-[0.625rem] leading-relaxed text-amber-200/90">
                                <AlertTriangle size={12} className="mt-[1px] shrink-0 text-amber-400" />
                                <span>
                                  Se descargará el plugin de <b>{backend}</b> de la release fijada{" "}
                                  <b>{available?.version ?? "b12521"}</b>
                                  {verdict.sizeMB != null ? ` (~${verdict.sizeMB.toFixed(1)} MB)` : ""} y se
                                  quedará en el data dir. Hace falta hueco para el archivo + 2 GB.
                                </span>
                              </div>
                              <label className="mt-2 flex items-center gap-2 font-mono text-[0.625rem] text-zinc-300">
                                <input
                                  type="checkbox"
                                  checked={props.consent}
                                  onChange={(event) => props.onConsent(event.target.checked)}
                                  className="accent-amber-500"
                                />
                                Entiendo y quiero descargarlo
                              </label>
                              <div className="mt-2 flex items-center gap-2">
                                <button
                                  type="button"
                                  onClick={() => props.onConfirmDownload(backend)}
                                  disabled={!props.consent || props.downloadBusy}
                                  className="rounded border border-amber-700/60 bg-amber-900/40 px-2 py-0.5 font-mono text-[0.625rem] text-amber-200 transition hover:bg-amber-900/60 disabled:cursor-not-allowed disabled:opacity-50"
                                >
                                  {props.downloadBusy ? "DESCARGANDO…" : "DESCARGAR AHORA"}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => props.onAskDownload(null)}
                                  className="rounded border border-zinc-800 px-2 py-0.5 font-mono text-[0.625rem] text-zinc-400 transition hover:border-zinc-700"
                                >
                                  CANCELAR
                                </button>
                              </div>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              ))}

              {props.testResult && (
                <div
                  className={`mt-2 rounded border p-2 font-mono text-[0.625rem] whitespace-pre-wrap ${
                    props.testResult.ok
                      ? "border-emerald-800/60 bg-emerald-950/25 text-emerald-200"
                      : "border-red-900/60 bg-red-950/25 text-red-200"
                  }`}
                >
                  <div className="mb-1 uppercase tracking-wider">
                    PROBAR {props.testResult.backend}: {props.testResult.ok ? "CONFIRMADO" : "FALLÓ"}
                  </div>
                  {props.testResult.ok && props.testResult.keys.length > 0 && (
                    <div className="mb-1 text-emerald-300/80">
                      preferencia escrita para: {props.testResult.keys.join(", ")}
                    </div>
                  )}
                  {props.testResult.ok && props.testResult.keys.length === 0 && (
                    <div className="mb-1 text-amber-300/80">
                      el backend cargó pero no se reconoció la GPU en --list-devices: no se
                      escribió preferencia
                    </div>
                  )}
                  {props.testResult.output}
                </div>
              )}

              {detection.verificado && (
                <details className="mt-2 rounded border border-zinc-800 bg-zinc-900/40 p-2">
                  <summary className="cursor-pointer font-mono text-[0.625rem] text-zinc-500">
                    último --list-devices confirmado
                  </summary>
                  <pre className="mt-1 whitespace-pre-wrap font-mono text-[0.625rem] text-zinc-400">
                    {detection.verificado}
                  </pre>
                </details>
              )}
            </>
          )}
        </section>

        {/* --- muestreo (D-L11: vacío = automático) --- */}
        <section className="mb-4">
          <h3 className="mb-1 font-mono text-[0.625rem] uppercase tracking-[0.2em] text-zinc-600">
            muestreo
          </h3>
          <p className="mb-1 font-mono text-[0.625rem] leading-relaxed text-zinc-500">
            Vacío = lo decide el modelo o el servidor. Lo que escribas se manda tal cual en
            cada turno.
          </p>
          <div className="space-y-1">
            {SAMPLING_FIELDS.map((field) => {
              const effective = effectiveSampling(
                props.modelProps?.default_generation_settings?.params,
                field.key,
              );
              return (
                <label
                  key={field.key}
                  className="flex items-center gap-2 font-mono text-[0.625rem]"
                >
                  <span className="w-20 shrink-0 text-zinc-400">{field.label}</span>
                  <input
                    value={props.sampling[field.key]}
                    onChange={(event) =>
                      props.onSamplingChange({
                        ...props.sampling,
                        [field.key]: event.target.value,
                      })
                    }
                    inputMode="decimal"
                    placeholder={effective != null ? `auto (${effective})` : "auto"}
                    className="w-24 rounded border border-zinc-800 bg-zinc-900 px-1.5 py-0.5 text-right text-zinc-200 outline-none transition focus:border-amber-600/60"
                  />
                  <span className="min-w-0 flex-1 truncate text-zinc-600">
                    {props.sampling[field.key].trim()
                      ? "forzado"
                      : effective != null
                        ? `efectivo del server: ${effective}`
                        : "automático"}
                  </span>
                </label>
              );
            })}
          </div>
          <button
            type="button"
            onClick={() =>
              props.onSamplingChange({ temperature: "", top_p: "", top_k: "", min_p: "" })
            }
            className="mt-1 rounded border border-zinc-800 px-2 py-0.5 font-mono text-[0.625rem] text-zinc-400 transition hover:border-zinc-700"
          >
            TODO AUTOMÁTICO
          </button>
        </section>

        {/* --- arranque (F8): solo se aplican al reiniciar --- */}
        <section className="mb-4">
          <h3 className="mb-1 font-mono text-[0.625rem] uppercase tracking-[0.2em] text-zinc-600">
            arranque
          </h3>
          <p className="mb-1 font-mono text-[0.625rem] leading-relaxed text-zinc-500">
            Vacío = lo decide el server. Estos flags se aplican **al reiniciar**: el
            `llama-server` no admite cambiarlos en caliente.
          </p>

          <div className="space-y-1">
            {FLAG_FIELDS.map((field) => {
              const escrito = props.flags[field.key].trim();
              const ctxEfetivo = field.key === "ctxSize" ? props.ctxEffective : null;
              return (
                <label key={field.key} className="flex items-center gap-2 font-mono text-[0.625rem]">
                  <span className="w-24 shrink-0 text-zinc-400" title={`${field.flag} · ${field.hint}`}>
                    {field.label}
                  </span>
                  <input
                    value={props.flags[field.key]}
                    onChange={(event) =>
                      props.onFlagsChange({ ...props.flags, [field.key]: event.target.value })
                    }
                    inputMode="numeric"
                    placeholder={field.placeholder}
                    spellCheck={false}
                    className="w-24 rounded border border-zinc-800 bg-zinc-900 px-1.5 py-0.5 text-right text-zinc-200 outline-none transition focus:border-amber-600/60"
                  />
                  <span className="min-w-0 flex-1 truncate text-zinc-600">
                    {escrito
                      ? `${field.flag} forzado`
                      : ctxEfetivo != null
                        ? `efectivo del server: ${ctxEfetivo}`
                        : field.hint}
                  </span>
                </label>
              );
            })}

            <div className="flex items-center gap-2 font-mono text-[0.625rem]">
              <span className="w-24 shrink-0 text-zinc-400" title="-fa · FlashAttention (RADV PHOENIX no soporta sobre K/V)">
                flash attn
              </span>
              <div className="flex items-center gap-1">
                {FLASH_ATTN_VALUES.map((value) => (
                  <button
                    key={value}
                    type="button"
                    onClick={() => props.onFlagsChange({ ...props.flags, flashAttn: value })}
                    className={`rounded border px-2 py-0.5 transition ${
                      props.flags.flashAttn === value
                        ? "border-amber-700/60 bg-amber-950/35 text-amber-300"
                        : "border-zinc-800 bg-zinc-900 text-zinc-400 hover:border-zinc-700"
                    }`}
                  >
                    {value}
                  </button>
                ))}
              </div>
              <span className="min-w-0 flex-1 truncate text-zinc-600">
                {props.flags.flashAttn ? "-fa forzado" : "auto del server"}
              </span>
            </div>
          </div>

          <div className="mt-1 flex flex-wrap items-center gap-2 font-mono text-[0.625rem]">
            <button
              type="button"
              onClick={() => props.onFlagsChange({ ctxSize: "", parallel: "", gpuLayers: "", flashAttn: "", sleepIdleSeconds: "" })}
              className="rounded border border-zinc-800 px-2 py-0.5 text-zinc-400 transition hover:border-zinc-700"
            >
              TODO AUTOMÁTICO
            </button>
            <button
              type="button"
              onClick={props.onRestart}
              disabled={props.restarting}
              title="Para aplicar los flags hace falta reiniciar el motor"
              className="flex items-center gap-1 rounded border border-amber-800/60 bg-amber-950/30 px-2 py-0.5 text-amber-300 transition hover:bg-amber-900/25 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <RotateCcw size={10} />
              APLICAR (REINICIAR)
            </button>
          </div>

          <div className="mt-1 font-mono text-[0.625rem] leading-relaxed text-zinc-500">
            escrito: {flagsSummary(props.flags) ?? "todo automático"}
          </div>
          <div className="font-mono text-[0.625rem] leading-relaxed text-zinc-600">
            aplicado en este arranque: {appliedSummary(props.appliedFlags) ?? "sin flags (defaults del server)"}
          </div>
        </section>

        {/* --- descargar modelo (GGUF desde Hugging Face) --- */}
        <section className="mb-4">
          <h3 className="mb-1 font-mono text-[0.625rem] uppercase tracking-[0.2em] text-zinc-600">
            descargar modelo
          </h3>
          <p className="mb-1 font-mono text-[0.625rem] leading-relaxed text-zinc-500">
            Spec de Hugging Face: <span className="text-zinc-300">usuario/modelo[:quant]</span>. El
            fichero se queda en el directorio de modelos del motor.
          </p>
          <input
            value={spec}
            onChange={(event) => setSpec(event.target.value)}
            placeholder="unsloth/Qwen3-4B-GGUF:Q4_K_M"
            spellCheck={false}
            className="w-full rounded border border-zinc-800 bg-zinc-900 px-2 py-1 font-mono text-[0.6875rem] text-zinc-200 outline-none transition focus:border-amber-600/60"
          />
          <label className="mt-1 flex items-center gap-2 font-mono text-[0.625rem] text-zinc-400">
            <input
              type="checkbox"
              checked={ggufConsent}
              onChange={(event) => setGgufConsent(event.target.checked)}
              className="accent-amber-500"
            />
            Entiendo que se descarga de internet (puede ocupar varios GB)
          </label>
          <button
            type="button"
            onClick={() => void startGgufDownload()}
            disabled={!props.handle || !ggufConsent || ggufBusy || !spec.trim()}
            className="mt-1 flex items-center gap-1 rounded border border-amber-800/60 bg-amber-950/30 px-2 py-0.5 font-mono text-[0.625rem] text-amber-300 transition hover:bg-amber-900/25 disabled:cursor-not-allowed disabled:opacity-50"
          >
            <Download size={10} />
            {ggufBusy ? "DESCARGANDO…" : "DESCARGAR MODELO"}
          </button>
          {!ggufBusy && (!props.handle || !ggufConsent || !spec.trim()) && (
            <div className="mt-1 font-mono text-[0.625rem] text-zinc-500">
              {!props.handle
                ? "falta: el motor no está arriba"
                : !spec.trim()
                  ? "falta: escribe la spec (el texto gris es solo un ejemplo)"
                  : "falta: marca la casilla de descarga"}
            </div>
          )}
          {ggufStatus && (
            <div className="mt-1 font-mono text-[0.625rem] text-zinc-400">{ggufStatus}</div>
          )}
          {ggufError && (
            <div className="mt-1 rounded border border-red-900/60 bg-red-950/25 p-1 font-mono text-[0.625rem] text-red-200">
              {ggufError}
            </div>
          )}
        </section>

        {/* --- plugins en disco --- */}
        <section className="mb-4">
          <h3 className="mb-1 font-mono text-[0.625rem] uppercase tracking-[0.2em] text-zinc-600">
            plugins en disco
          </h3>
          {!available && (
            <div className="font-mono text-[0.6875rem] text-zinc-600">sin datos</div>
          )}
          {available && (
            <div className="space-y-1">
              {Object.entries(available.plugins).map(([backend, info]) => (
                <div
                  key={backend}
                  className="flex items-center justify-between gap-2 rounded border border-zinc-800/60 px-2 py-1 font-mono text-[0.625rem]"
                >
                  <span className="w-14 shrink-0 text-zinc-300">{backend}</span>
                  <span
                    className={`rounded border px-1.5 py-[1px] uppercase tracking-wider ${
                      info.exists
                        ? "border-emerald-800/60 bg-emerald-950/40 text-emerald-300"
                        : "border-zinc-800 bg-zinc-900 text-zinc-500"
                    }`}
                  >
                    {info.exists ? "presente" : "ausente"}
                  </span>
                  <span className="min-w-0 flex-1 truncate text-right text-zinc-500" title={info.path ?? info.dir}>
                    {info.sizeMB != null && info.exists ? `${info.sizeMB.toFixed(1)} MB` : info.dir}
                  </span>
                  {info.exists && backend !== "metal" && backend !== "cpu" && (
                    <button
                      type="button"
                      onClick={() => props.onAskRemovePlugin(backend)}
                      disabled={props.removingPlugin !== null}
                      title="Borrar el plugin del data dir (se puede volver a descargar)"
                      className="flex shrink-0 items-center gap-1 rounded border border-red-900/50 px-1.5 py-0.5 text-red-300/90 transition hover:bg-red-950/40 disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      <Trash2 size={10} />
                      {props.removingPlugin === backend ? "BORRANDO…" : "BORRAR"}
                    </button>
                  )}
                </div>
              ))}
              <div className="pt-1 font-mono text-[0.625rem] text-zinc-600">
                release {available.version} · los plugins no se copian junto al loader
              </div>
            </div>
          )}
        </section>

        {props.downloadError && (
          <div className="mb-2 rounded border border-red-900/60 bg-red-950/25 p-2 font-mono text-[0.625rem] text-red-200">
            {props.downloadError}
          </div>
        )}
        {props.downloadInfo && (
          <div className="mb-2 rounded border border-emerald-800/60 bg-emerald-950/25 p-2 font-mono text-[0.625rem] whitespace-pre-wrap text-emerald-200">
            {props.downloadInfo}
          </div>
        )}

        {props.children}
      </div>

      <div className="shrink-0 border-t border-zinc-800 px-4 py-2 font-mono text-[0.5625rem] leading-relaxed text-zinc-600">
        {STATE_ORDER.join(" · ")} — PROBAR es lo único que escribe la preferencia de backend
      </div>
    </aside>
  );
}

function Row({
  label,
  value,
  tone,
}: {
  label: string;
  value: string;
  tone?: "ok" | "warn" | "bad";
}) {
  const cls =
    tone === "bad" ? "text-red-400" : tone === "warn" ? "text-amber-400" : tone === "ok" ? "text-emerald-400" : "text-zinc-200";
  return (
    <div className="flex items-baseline justify-between gap-3">
      <dt className="text-zinc-500">{label}</dt>
      <dd className={`min-w-0 truncate text-right ${cls}`}>{value}</dd>
    </div>
  );
}

export { downloadBackend, backendsAvailable, testBackend };
