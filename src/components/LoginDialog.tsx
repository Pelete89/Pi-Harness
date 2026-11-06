import { useEffect, useRef, useState } from "react";
import { AlertTriangle, Check, Copy, ExternalLink, Loader2, ShieldCheck, X } from "lucide-react";
import { copyToClipboard } from "../utils";
import { pi } from "../lib/pi";
import type { AuthEventPayload, AuthKeyCheckedPayload, AuthPromptPayload } from "../types";
import type { AuthFlow } from "../hooks/useAuthFlow";

interface Props {
  flow: AuthFlow;
  /** Comprobación de la clave en curso. */
  checking: boolean;
  /** Último resultado de comprobar la clave del prompt pendiente. */
  checkResult: AuthKeyCheckedPayload | null;
  /** La clave del flujo se comprobó antes de guardarse. */
  keyValidated: boolean;
  /** Responde a la pregunta pendiente (sin comprobar). */
  onAnswer: (promptId: number, value: string) => void;
  /** Comprueba la clave y, si es válida, la guarda. */
  onCheckAndAnswer: (promptId: number, value: string) => void;
  /** Cancela el inicio de sesión (llamado por `Esc` o la ✕). */
  onCancel: () => void;
  /** Cierra el diálogo cuando el flujo ya terminó. */
  onClose: () => void;
  /** Reintenta el mismo proveedor y método tras un error. */
  onRetry: () => void;
}

/** Abre un enlace con el comando Rust (la webview no navega nunca). */
function openUrl(url: string) {
  void pi.openUrl(url).catch(() => undefined);
}

const copy = (text: string) => void copyToClipboard(text);

/** URL en caja mono con botones Abrir / Copiar. */
function UrlBox({ url, label }: { url: string; label: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="space-y-1.5">
      <div className="font-mono text-[0.6875rem] uppercase tracking-widest text-zinc-500">
        {label}
      </div>
      <div className="flex items-center gap-1.5">
        <code className="min-w-0 flex-1 overflow-x-auto whitespace-nowrap rounded border border-zinc-800 bg-zinc-950 px-2 py-1.5 font-mono text-[0.6875rem] text-zinc-300">
          {url}
        </code>
        <button
          onClick={() => openUrl(url)}
          title="Abrir en el navegador"
          className="shrink-0 rounded border border-zinc-800 p-1.5 text-zinc-400 transition hover:border-amber-600/60 hover:text-amber-400"
        >
          <ExternalLink size={12} />
        </button>
        <button
          onClick={() => {
            copy(url);
            setCopied(true);
            window.setTimeout(() => setCopied(false), 1200);
          }}
          title="Copiar el enlace"
          className="shrink-0 rounded border border-zinc-800 p-1.5 text-zinc-400 transition hover:border-amber-600/60 hover:text-amber-400"
        >
          {copied ? <Check size={12} /> : <Copy size={12} />}
        </button>
      </div>
    </div>
  );
}

/** Tarjeta del device code (Copilot, xAI, Meta, Kimi, OpenAI…). */
function DeviceCodeCard({
  event,
}: {
  event: Extract<AuthEventPayload, { type: "device_code" }>;
}) {
  const [left, setLeft] = useState<number | null>(event.expiresInSeconds ?? null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (left == null) return;
    if (left <= 0) return;
    const t = window.setTimeout(() => setLeft((v) => (v == null ? v : v - 1)), 1000);
    return () => window.clearTimeout(t);
  }, [left]);

  const mmss =
    left == null
      ? null
      : `${String(Math.floor(left / 60)).padStart(2, "0")}:${String(left % 60).padStart(2, "0")}`;

  return (
    <div className="space-y-1.5">
      <div className="font-mono text-[0.6875rem] uppercase tracking-widest text-zinc-500">
        Código de verificación
      </div>
      <div className="flex items-center gap-1.5">
        <code className="min-w-0 flex-1 rounded border border-amber-600/40 bg-amber-500/10 px-2 py-1.5 text-center font-mono text-base tracking-[0.3em] text-amber-300">
          {event.userCode}
        </code>
        <button
          onClick={() => {
            copy(event.userCode);
            setCopied(true);
            window.setTimeout(() => setCopied(false), 1200);
          }}
          title="Copiar el código"
          className="shrink-0 rounded border border-zinc-800 p-1.5 text-zinc-400 transition hover:border-amber-600/60 hover:text-amber-400"
        >
          {copied ? <Check size={12} /> : <Copy size={12} />}
        </button>
      </div>
      <div className="flex items-center gap-2">
        <button
          onClick={() => openUrl(event.verificationUri)}
          className="flex items-center gap-1.5 rounded border border-zinc-800 px-2 py-1 font-mono text-[0.6875rem] tracking-wide text-zinc-300 transition hover:border-amber-600/60 hover:text-amber-400"
        >
          <ExternalLink size={11} />
          ABRIR {event.verificationUri.replace(/^https?:\/\//, "")}
        </button>
        {mmss && (
          <span className="font-mono text-[0.6875rem] tabular-nums text-zinc-600">
            caduca en {mmss}
          </span>
        )}
      </div>
    </div>
  );
}

/**
 * Formulario de una pregunta del flujo. Se monta con `key={prompt.promptId}`,
 * así el valor tecleado no sobrevive al paso siguiente.
 *
 * En un `secret` de un proveedor que lo permite (D-L10 b), la acción principal
 * es **PROBAR Y GUARDAR**: hace una petición mínima con esa clave y solo la
 * guarda si el proveedor responde. Si falla, la pregunta sigue abierta para
 * corregirla (y siempre queda «Guardar sin probar»).
 */
function PromptForm({
  prompt,
  canCheck,
  checking,
  checkError,
  onSubmit,
  onCheckAndSave,
}: {
  prompt: AuthPromptPayload;
  canCheck: boolean;
  checking: boolean;
  checkError: string | null;
  onSubmit: (value: string) => void;
  onCheckAndSave: (value: string) => void;
}) {
  const [value, setValue] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  const canSubmit = prompt.kind === "select" ? true : value.trim().length > 0;
  const isSecret = prompt.kind === "secret";
  const willCheck = canCheck && isSecret;

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  if (prompt.kind === "select") {
    return (
      <div className="space-y-2">
        <div className="text-sm leading-relaxed text-zinc-200">{prompt.message}</div>
        <div className="grid gap-1.5">
          {(prompt.options ?? []).map((o) => (
            <button
              key={o.id}
              onClick={() => onSubmit(o.id)}
              className="rounded border border-zinc-800 bg-zinc-950/60 px-2.5 py-1.5 text-left transition hover:border-amber-600/60 hover:bg-amber-500/10"
            >
              <div className="text-xs text-zinc-200">{o.label}</div>
              {o.description && (
                <div className="mt-0.5 font-mono text-[0.625rem] leading-relaxed text-zinc-500">
                  {o.description}
                </div>
              )}
            </button>
          ))}
        </div>
      </div>
    );
  }

  const submitMain = () => {
    if (!canSubmit || checking) return;
    if (willCheck) onCheckAndSave(value);
    else onSubmit(value);
  };

  return (
    <div className="space-y-2">
      <div className="text-sm leading-relaxed text-zinc-200">{prompt.message}</div>
      <div className="flex items-center gap-1.5">
        <input
          ref={inputRef}
          type={isSecret ? "password" : "text"}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              submitMain();
            }
          }}
          placeholder={prompt.placeholder ?? ""}
          autoComplete="off"
          autoCorrect="off"
          autoCapitalize="off"
          spellCheck={false}
          disabled={checking}
          className="min-w-0 flex-1 rounded border border-zinc-800 bg-zinc-950 px-2 py-1.5 font-mono text-xs text-zinc-200 placeholder-zinc-600 outline-none focus:border-amber-600/60 disabled:opacity-60"
        />
        {prompt.kind === "manual_code" && (
          <button
            onClick={() => {
              void navigator.clipboard
                ?.readText()
                .then((t) => setValue(t.trim()))
                .catch(() => undefined);
            }}
            title="Pegar del portapapeles"
            className="shrink-0 rounded border border-zinc-800 p-1.5 text-zinc-400 transition hover:border-amber-600/60 hover:text-amber-400"
          >
            <Copy size={12} />
          </button>
        )}
        <button
          onClick={submitMain}
          disabled={!canSubmit || checking}
          className="flex shrink-0 items-center gap-1.5 rounded border border-amber-600/50 bg-amber-500/10 px-2.5 py-1.5 font-mono text-[0.6875rem] tracking-wide text-amber-400 transition hover:bg-amber-500/20 disabled:cursor-not-allowed disabled:border-zinc-800 disabled:bg-transparent disabled:text-zinc-700"
        >
          {checking && <Loader2 size={11} className="animate-spin" />}
          {checking ? "COMPROBANDO…" : willCheck ? "PROBAR Y GUARDAR" : "ENVIAR"}
        </button>
      </div>

      {willCheck && (
        <div className="space-y-1">
          {checking && (
            <p className="font-mono text-[0.625rem] leading-relaxed text-zinc-500">
              Comprobando la clave con el proveedor con una petición mínima (1 token)…
            </p>
          )}
          {!checking && checkError && (
            <div className="rounded border border-red-500/30 bg-red-500/5 px-2 py-1.5">
              <div className="font-mono text-[0.625rem] tracking-widest text-red-400">
                NO SE GUARDÓ · LA CLAVE NO RESPONDIÓ
              </div>
              <p className="mt-0.5 break-words font-mono text-[0.6875rem] leading-relaxed text-red-400">
                {checkError}
              </p>
            </div>
          )}
          <div className="flex items-center justify-between gap-2">
            <span className="font-mono text-[0.625rem] leading-relaxed text-zinc-600">
              Se guarda en ~/.pi/agent/auth.json, igual que con el CLI. Nunca se escribe en los
              registros.
            </span>
            <button
              onClick={() => canSubmit && !checking && onSubmit(value)}
              disabled={!canSubmit || checking}
              title="Guardar la clave sin comprobarla"
              className="shrink-0 font-mono text-[0.625rem] tracking-wide text-zinc-500 underline decoration-zinc-700 underline-offset-2 transition hover:text-amber-400 disabled:cursor-not-allowed disabled:text-zinc-700"
            >
              Guardar sin probar
            </button>
          </div>
        </div>
      )}

      {isSecret && !canCheck && (
        <p className="font-mono text-[0.625rem] leading-relaxed text-zinc-600">
          Este proveedor pide más datos en el mismo flujo, así que la clave se guarda sin
          comprobar.
        </p>
      )}
    </div>
  );
}

/**
 * Diálogo modal de un inicio de sesión (`/login`). Es de primer nivel: consume
 * `Esc` y mientras está abierto Ajustes no se cierra (D-L16/§8.4).
 */
export default function LoginDialog({
  flow,
  checking,
  checkResult,
  keyValidated,
  onAnswer,
  onCheckAndAnswer,
  onCancel,
  onClose,
  onRetry,
}: Props) {
  const panelRef = useRef<HTMLDivElement>(null);
  const done = flow.done;

  useEffect(() => {
    panelRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (done) onClose();
      else onCancel();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [done, onCancel, onClose]);

  // Los avisos se pintan del más nuevo al más viejo; `progress` solo el último.
  const progress = [...flow.events].reverse().find((e) => e.type === "progress");
  const authUrls = flow.events.filter(
    (e): e is Extract<AuthEventPayload, { type: "auth_url" }> => e.type === "auth_url",
  );
  const deviceCodes = flow.events.filter(
    (e): e is Extract<AuthEventPayload, { type: "device_code" }> => e.type === "device_code",
  );
  const infos = flow.events.filter(
    (e): e is Extract<AuthEventPayload, { type: "info" }> => e.type === "info",
  );

  const kindLabel = flow.authType === "oauth" ? "cuenta / OAuth" : "API key";
  // El resultado de comprobar la clave solo vale para la pregunta pendiente.
  const checkError =
    checkResult && flow.prompt && checkResult.promptId === flow.prompt.promptId && !checkResult.ok
      ? (checkResult.error ?? "La clave no respondió.")
      : null;

  return (
    <div
      className="fixed inset-0 z-[90] flex items-center justify-center bg-black/70 p-6 backdrop-blur-sm"
      onMouseDown={(e) => {
        // Clic fuera: no cancela (se perdería el flujo por accidente).
        e.stopPropagation();
      }}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label={`Conectar ${flow.providerName}`}
        tabIndex={-1}
        className="w-[min(92vw,560px)] rounded border border-zinc-700 bg-zinc-900 shadow-2xl shadow-black/70 outline-none"
      >
        <div className="flex items-center justify-between border-b border-zinc-800 px-4 py-2.5">
          <div className="min-w-0">
            <div className="truncate font-mono text-xs tracking-widest text-zinc-400">
              CONECTAR<span className="text-amber-500"> // </span>
              {flow.providerName}
            </div>
            <div className="mt-0.5 font-mono text-[0.625rem] uppercase tracking-widest text-zinc-600">
              {kindLabel}
            </div>
          </div>
          <button
            onClick={done ? onClose : onCancel}
            title={done ? "Cerrar (ESC)" : "Cancelar el inicio de sesión (ESC)"}
            className="shrink-0 rounded p-1 text-zinc-500 transition hover:bg-zinc-800 hover:text-amber-400"
          >
            <X size={14} />
          </button>
        </div>

        <div className="space-y-4 px-4 py-4">
          {/* Resultado */}
          {done ? (
            done.cancelled ? (
              <div className="flex items-center gap-2 font-mono text-xs text-zinc-500">
                Inicio de sesión cancelado.
              </div>
            ) : done.ok ? (
              <div className="space-y-1">
                <div className="flex items-center gap-2 font-mono text-xs tracking-widest text-emerald-400">
                  <Check size={13} /> CONECTADO
                </div>
                <p className="text-xs leading-relaxed text-zinc-400">
                  {keyValidated
                    ? `La clave de ${flow.providerName} se comprobó con el proveedor y quedó guardada.`
                    : `La credencial de ${flow.providerName} quedó guardada.`}
                </p>
                {keyValidated && (
                  <div className="flex items-center gap-1.5 font-mono text-[0.625rem] tracking-widest text-emerald-500">
                    <ShieldCheck size={11} /> CLAVE COMPROBADA
                  </div>
                )}
                {!keyValidated && flow.authType === "api_key" && (
                  <p className="font-mono text-[0.6875rem] leading-relaxed text-amber-500">
                    No se comprobó con el proveedor: un error de clave aparecerá en el primer uso
                    del modelo.
                  </p>
                )}
              </div>
            ) : done.saved ? (
              <div className="space-y-1">
                <div className="flex items-center gap-2 font-mono text-xs tracking-widest text-amber-400">
                  <AlertTriangle size={13} /> GUARDADA, SIN SINCRONIZAR
                </div>
                <p className="text-xs leading-relaxed text-zinc-400">
                  La credencial se guardó, pero el catálogo de modelos no se pudo actualizar. No
                  hace falta volver a introducirla.
                </p>
                {done.error && (
                  <p className="break-words font-mono text-[0.6875rem] leading-relaxed text-red-400">
                    {done.error}
                  </p>
                )}
              </div>
            ) : (
              <div className="space-y-1">
                <div className="flex items-center gap-2 font-mono text-xs tracking-widest text-red-400">
                  <AlertTriangle size={13} /> NO SE PUDO CONECTAR
                </div>
                <p className="break-words font-mono text-[0.6875rem] leading-relaxed text-red-400">
                  {done.error ?? "Error desconocido."}
                </p>
              </div>
            )
          ) : (
            <>
              {authUrls.map((e) => (
                <div key={e.url} className="space-y-2">
                  <p className="text-sm leading-relaxed text-zinc-200">
                    Abre el enlace para autorizar el acceso.
                  </p>
                  {e.instructions && (
                    <p className="font-mono text-[0.6875rem] leading-relaxed text-amber-500">
                      {e.instructions}
                    </p>
                  )}
                  <UrlBox url={e.url} label="Enlace de autorización" />
                </div>
              ))}

              {deviceCodes.map((e) => (
                <DeviceCodeCard key={e.userCode} event={e} />
              ))}

              {infos.map((e, i) => (
                <div
                  key={`${i}-${e.message}`}
                  className="flex items-start gap-2 rounded border border-amber-500/25 bg-amber-500/5 px-2.5 py-1.5 font-mono text-[0.6875rem] leading-relaxed text-amber-400"
                >
                  <AlertTriangle size={12} className="mt-0.5 shrink-0" />
                  <span className="min-w-0 flex-1">
                    {e.message}
                    {e.links?.map((l) => (
                      <button
                        key={l.url}
                        onClick={() => openUrl(l.url)}
                        className="ml-1.5 underline decoration-amber-500/40 hover:text-amber-300"
                      >
                        {l.label ?? l.url}
                      </button>
                    ))}
                  </span>
                </div>
              ))}

              {flow.prompt && (
                <PromptForm
                  key={flow.prompt.promptId}
                  prompt={flow.prompt}
                  canCheck={flow.canCheckKey}
                  checking={checking}
                  checkError={checkError}
                  onSubmit={(v) => onAnswer(flow.prompt?.promptId ?? 0, v)}
                  onCheckAndSave={(v) => onCheckAndAnswer(flow.prompt?.promptId ?? 0, v)}
                />
              )}

              {!flow.prompt && !progress && authUrls.length === 0 && deviceCodes.length === 0 && (
                <div className="flex items-center gap-2 font-mono text-xs text-zinc-500">
                  <Loader2 size={12} className="animate-spin" /> Preparando…
                </div>
              )}
            </>
          )}

          {progress && !done && (
            <div className="flex items-center gap-2 font-mono text-[0.6875rem] leading-relaxed text-zinc-500">
              <Loader2 size={11} className="shrink-0 animate-spin" />
              <span className="min-w-0 flex-1">{progress.message}</span>
            </div>
          )}
        </div>

        <div className="flex items-center justify-between gap-2 border-t border-zinc-800 px-4 py-2">
          <span className="font-mono text-[0.625rem] tracking-widest text-zinc-600">
            {done ? "ESC PARA CERRAR" : "ESC CANCELA EL INICIO DE SESIÓN"}
          </span>
          {done && !done.ok && !done.saved && !done.cancelled && (
            <button
              onClick={onRetry}
              className="rounded border border-amber-600/50 bg-amber-500/10 px-2.5 py-1 font-mono text-[0.6875rem] tracking-wide text-amber-400 transition hover:bg-amber-500/20"
            >
              REINTENTAR
            </button>
          )}
          {done && (
            <button
              onClick={onClose}
              className="rounded border border-zinc-800 px-2.5 py-1 font-mono text-[0.6875rem] tracking-wide text-zinc-300 transition hover:border-amber-600/60 hover:text-amber-400"
            >
              CERRAR
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
