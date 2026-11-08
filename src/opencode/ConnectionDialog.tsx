/**
 * Diálogo de conexión de una integración (fase V6).
 *
 * Tres caminos, todos con el contrato de `lib/integrations.ts`:
 * - **clave**: campos del método + `connectKey` → **se prueba con una petición
 *   mínima** (`verifyCredential`); si falla se **borra la credencial recién
 *   creada** para no dejar una clave inválida escrita.
 * - **OAuth**: `connectOauth` → URL/instrucciones → *polling* del intento →
 *   código pegado si el método lo pide. Cancelar hace `DELETE` del intento y no
 *   escribe credencial.
 * - **externa**: `connectExternal` (delega en el CLI del proveedor, p. ej. `gcloud`).
 *
 * Nunca se pinta ni se guarda en estado la credencial guardada: solo se escribe
 * la que teclea el usuario en ese momento.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { Check, Copy, ExternalLink, Loader2, ShieldCheck, TriangleAlert, X } from "lucide-react";
import { openUrl } from "../lib/platform";
import type { OcClient } from "./lib/api";
import { listModels, type OcModel } from "./lib/models";
import {
  buildAnswer,
  cancelOauth,
  completeOauth,
  connectExternal,
  connectKey,
  connectOauth,
  describeIntegrationError,
  disconnectCredential,
  fieldVisible,
  initialAnswer,
  listIntegrations,
  listProviders,
  methodLabel,
  missingRequired,
  oauthStatus,
  probeModel,
  verifyCredential,
  type FormAnswer,
  type FormField,
  type Integration,
  type IntegrationMethod,
  type OauthAttempt,
} from "./lib/integrations";

interface Props {
  open: boolean;
  client: OcClient | null;
  integration: Integration | null;
  directory: string | null;
  onClose: () => void;
  /** Se llama tras conectar o borrar: el padre recarga integraciones y modelos. */
  onChanged: () => void;
}

type Step = "method" | "form" | "oauth" | "working" | "done";

const inputClass =
  "w-full rounded border border-zinc-800 bg-zinc-950 px-2 py-1.5 font-mono text-xs text-zinc-200 outline-none placeholder:text-zinc-700 focus:border-amber-500/60";

export default function ConnectionDialog({ open, client, integration, directory, onClose, onChanged }: Props) {
  const [step, setStep] = useState<Step>("method");
  const [method, setMethod] = useState<IntegrationMethod | null>(null);
  const [answer, setAnswer] = useState<FormAnswer>({});
  const [secret, setSecret] = useState("");
  const [label, setLabel] = useState("");
  const [code, setCode] = useState("");
  const [attempt, setAttempt] = useState<OauthAttempt | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [okText, setOkText] = useState<string | null>(null);
  const pollRef = useRef<number | undefined>(undefined);

  const methods = integration
    ? integration.methods.filter((m) => m.type === "key" || m.type === "oauth" || m.type === "external")
    : [];

  // Reinicio al abrir con otra integración.
  useEffect(() => {
    if (!open) return;
    setStep("method");
    setMethod(null);
    setAnswer({});
    setSecret("");
    setLabel("");
    setCode("");
    setAttempt(null);
    setBusy(false);
    setError(null);
    setOkText(null);
    window.clearInterval(pollRef.current);
  }, [open, integration?.id]);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopImmediatePropagation();
      void close();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, attempt, integration?.id]);

  useEffect(() => () => window.clearInterval(pollRef.current), []);

  const chooseMethod = useCallback((next: IntegrationMethod) => {
    setMethod(next);
    setAnswer(initialAnswer(next.form));
    setError(null);
    if (next.type === "oauth") {
      setStep("form");
      return;
    }
    setStep("form");
  }, []);

  /** Cancela el intento en curso (si lo hay) y cierra. */
  const close = useCallback(async () => {
    window.clearInterval(pollRef.current);
    if (attempt && client && integration) {
      void cancelOauth(client, integration.id, attempt.attemptID).catch(() => undefined);
    }
    setAttempt(null);
    onClose();
  }, [attempt, client, integration, onClose]);

  /** Lee el estado del intento hasta que termine. */
  const startPolling = useCallback(
    (attemptID: string) => {
      if (!client || !integration) return;
      window.clearInterval(pollRef.current);
      pollRef.current = window.setInterval(async () => {
        try {
          const status = await oauthStatus(client, integration.id, attemptID);
          if (status.status === "pending") return;
          window.clearInterval(pollRef.current);
          if (status.status === "complete") {
            setStep("done");
            setAttempt(null);
            setOkText("credencial guardada");
            onChanged();
          } else if (status.status === "failed") {
            setAttempt(null);
            setStep("form");
            setError(status.message ?? status.reason ?? "el proveedor rechazó el login");
          } else {
            setAttempt(null);
            setStep("form");
            setError("el intento caducó: vuelve a empezar");
          }
        } catch (cause) {
          window.clearInterval(pollRef.current);
          setAttempt(null);
          setStep("form");
          setError(describeIntegrationError(cause));
        }
      }, 2000);
    },
    [client, integration, onChanged],
  );

  const submitKey = useCallback(
    async (verify: boolean) => {
      if (!client || !integration || !method) return;
      const missing = missingRequired(method.form, answer);
      if (missing) {
        setError(`falta «${missing}»`);
        return;
      }
      if (!secret.trim()) {
        setError("escribe la clave");
        return;
      }
      setBusy(true);
      setError(null);
      setOkText(null);
      const payload = { key: secret.trim(), answer: buildAnswer(method.form, answer), label: label || null };
      try {
        await connectKey(client, integration.id, payload);

        if (!verify) {
          setStep("done");
          setSecret("");
          setOkText("credencial guardada (sin probar)");
          onChanged();
          return;
        }

        // Probar: proveedor de la integración + su modelo más barato.
        setStep("working");
        const [providers, models] = await Promise.all([
          listProviders(client),
          listModels(client, directory ?? undefined),
        ]);
        const provider = providers.find((item) => item.integrationID === integration.id);
        const probe: OcModel | null = provider ? probeModel(models, provider.id) : null;
        if (!provider || !probe) {
          setStep("done");
          setSecret("");
          setOkText("credencial guardada; el servidor aún no publica modelos para probarla");
          onChanged();
          return;
        }

        const result = await verifyCredential(client, { providerID: probe.providerID, id: probe.id });
        if (result.ok) {
          setStep("done");
          setSecret("");
          setOkText("clave válida y guardada");
          onChanged();
          return;
        }

        // Clave inválida: se deshace la credencial para no dejarla a medias.
        const fresh = await listIntegrations(client);
        const credential = fresh
          .find((item) => item.id === integration.id)
          ?.connections.find((connection) => connection.type === "credential" && connection.id);
        if (credential?.id) await disconnectCredential(client, credential.id).catch(() => undefined);
        setSecret("");
        setStep("form");
        setError(result.message ?? "la credencial no es válida");
        onChanged();
      } catch (cause) {
        setStep("form");
        setError(describeIntegrationError(cause));
      } finally {
        setBusy(false);
      }
    },
    [answer, client, directory, integration, label, method, onChanged, secret],
  );

  const submitExternal = useCallback(async () => {
    if (!client || !integration || !method?.id) return;
    const missing = missingRequired(method.form, answer);
    if (missing) {
      setError(`falta «${missing}»`);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await connectExternal(client, integration.id, {
        methodID: method.id,
        answer: buildAnswer(method.form, answer),
        label: label || null,
      });
      setStep("done");
      setOkText("credencial externa enlazada");
      onChanged();
    } catch (cause) {
      setError(describeIntegrationError(cause));
    } finally {
      setBusy(false);
    }
  }, [answer, client, integration, label, method, onChanged]);

  const startOauth = useCallback(async () => {
    if (!client || !integration || !method?.id) return;
    const missing = missingRequired(method.form, answer);
    if (missing) {
      setError(`falta «${missing}»`);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const started = await connectOauth(client, integration.id, {
        methodID: method.id,
        answer: buildAnswer(method.form, answer),
        label: label || null,
      });
      setAttempt(started);
      setStep("oauth");
      void openUrl(started.url).catch(() => undefined);
      startPolling(started.attemptID);
    } catch (cause) {
      setError(describeIntegrationError(cause));
    } finally {
      setBusy(false);
    }
  }, [answer, client, integration, label, method, startPolling]);

  const sendCode = useCallback(async () => {
    if (!client || !integration || !attempt || !code.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await completeOauth(client, integration.id, attempt.attemptID, code.trim());
      setCode("");
      // El polling confirmará; si el servidor ya lo dio por bueno, refresca.
      onChanged();
    } catch (cause) {
      setError(describeIntegrationError(cause));
    } finally {
      setBusy(false);
    }
  }, [attempt, client, code, integration, onChanged]);

  if (!open || !integration) return null;

  const fields = method?.form ?? [];
  const needsForm = fields.some((field) => fieldVisible(field, answer));

  return (
    <div
      className="fixed inset-0 z-[85] flex items-center justify-center bg-black/70 p-6 backdrop-blur-sm"
      onMouseDown={(event) => {
        event.stopPropagation();
        void close();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={`Conectar ${integration.name}`}
        onMouseDown={(event) => event.stopPropagation()}
        className="w-[min(94vw,540px)] rounded border border-zinc-700 bg-zinc-900 shadow-2xl shadow-black/70"
      >
        <div className="flex items-start gap-2 border-b border-zinc-800 px-4 py-2.5">
          <ShieldCheck size={14} className="mt-0.5 shrink-0 text-amber-400" />
          <div className="min-w-0">
            <div className="truncate font-mono text-xs tracking-widest text-zinc-300">
              CONECTAR<span className="text-amber-500"> // </span>
              {integration.name.toUpperCase()}
            </div>
            <div className="mt-0.5 truncate font-mono text-[0.625rem] text-zinc-600">{integration.id}</div>
          </div>
          <button
            type="button"
            onClick={() => void close()}
            title="Cerrar"
            className="ml-auto rounded p-1 text-zinc-500 transition hover:bg-zinc-800 hover:text-zinc-200"
          >
            <X size={14} />
          </button>
        </div>

        <div className="space-y-3 px-4 py-3">
          {error && (
            <p className="flex items-start gap-1.5 rounded border border-red-500/40 bg-red-500/5 px-2 py-1.5 font-mono text-[0.75rem] text-red-300">
              <TriangleAlert size={12} className="mt-0.5 shrink-0" />
              <span className="min-w-0 break-words">{error}</span>
            </p>
          )}
          {okText && (
            <p className="flex items-center gap-1.5 rounded border border-emerald-500/40 bg-emerald-500/5 px-2 py-1.5 font-mono text-[0.75rem] text-emerald-300">
              <Check size={12} /> {okText}
            </p>
          )}

          {/* 1) elegir método */}
          {step === "method" && (
            <div className="space-y-1.5">
              <div className="font-mono text-[0.625rem] uppercase tracking-widest text-zinc-600">método</div>
              {methods.length === 0 && (
                <p className="font-mono text-[0.75rem] text-zinc-500">
                  esta integración solo admite variables de entorno o comandos del sistema
                </p>
              )}
              {methods.map((item, index) => (
                <button
                  key={`${item.type}-${item.id ?? index}`}
                  type="button"
                  onClick={() => chooseMethod(item)}
                  className="flex w-full items-center gap-2 rounded border border-zinc-800 px-2.5 py-1.5 text-left transition hover:border-zinc-700 hover:bg-zinc-800/40"
                >
                  <span className="rounded bg-zinc-800 px-1.5 py-0.5 font-mono text-[0.5625rem] uppercase tracking-widest text-zinc-400">
                    {item.type}
                  </span>
                  <span className="min-w-0 flex-1 truncate font-mono text-xs text-zinc-200">{methodLabel(item)}</span>
                </button>
              ))}
            </div>
          )}

          {/* 2) formulario del método + secreto */}
          {step === "form" && method && (
            <div className="space-y-2">
              {needsForm && (
                <div className="space-y-2">
                  {fields.filter((field) => fieldVisible(field, answer)).map((field) => (
                    <FieldInput
                      key={field.key}
                      field={field}
                      value={answer[field.key]}
                      onChange={(value) => setAnswer((current) => ({ ...current, [field.key]: value }))}
                    />
                  ))}
                </div>
              )}

              {method.type === "key" && (
                <label className="block space-y-1">
                  <span className="font-mono text-[0.625rem] uppercase tracking-widest text-zinc-500">
                    clave de API
                  </span>
                  <input
                    type="password"
                    autoComplete="off"
                    spellCheck={false}
                    value={secret}
                    onChange={(event) => setSecret(event.target.value)}
                    placeholder="sk-…"
                    className={inputClass}
                  />
                </label>
              )}

              {method.type === "oauth" && (
                <p className="font-mono text-[0.75rem] leading-relaxed text-zinc-500">
                  al continuar se abre el navegador para autorizar; esta ventana espera el resultado.
                </p>
              )}

              {method.type === "external" && (
                <p className="font-mono text-[0.75rem] leading-relaxed text-zinc-500">
                  usa la credencial que ya tiene el sistema
                  {method.command ? ` (${method.command.join(" ")})` : ""}.
                </p>
              )}

              <label className="block space-y-1">
                <span className="font-mono text-[0.625rem] uppercase tracking-widest text-zinc-500">
                  etiqueta (opcional)
                </span>
                <input
                  value={label}
                  onChange={(event) => setLabel(event.target.value)}
                  placeholder="cuenta de trabajo…"
                  className={inputClass}
                />
              </label>

              <div className="flex flex-wrap gap-2 pt-1">
                {method.type === "key" && (
                  <>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void submitKey(true)}
                      className="flex items-center gap-1.5 rounded border border-amber-600/50 bg-amber-500/10 px-3 py-1.5 font-mono text-[0.6875rem] uppercase tracking-[0.2em] text-amber-300 transition hover:bg-amber-500/20 disabled:opacity-40"
                    >
                      {busy ? <Loader2 size={12} className="animate-spin" /> : <ShieldCheck size={12} />} probar y guardar
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void submitKey(false)}
                      className="rounded border border-zinc-800 px-3 py-1.5 font-mono text-[0.6875rem] uppercase tracking-[0.2em] text-zinc-400 transition hover:border-zinc-700 hover:text-zinc-200 disabled:opacity-40"
                    >
                      guardar sin probar
                    </button>
                  </>
                )}
                {method.type === "oauth" && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void startOauth()}
                    className="flex items-center gap-1.5 rounded border border-amber-600/50 bg-amber-500/10 px-3 py-1.5 font-mono text-[0.6875rem] uppercase tracking-[0.2em] text-amber-300 transition hover:bg-amber-500/20 disabled:opacity-40"
                  >
                    {busy ? <Loader2 size={12} className="animate-spin" /> : <ExternalLink size={12} />} iniciar login
                  </button>
                )}
                {method.type === "external" && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void submitExternal()}
                    className="flex items-center gap-1.5 rounded border border-amber-600/50 bg-amber-500/10 px-3 py-1.5 font-mono text-[0.6875rem] uppercase tracking-[0.2em] text-amber-300 transition hover:bg-amber-500/20 disabled:opacity-40"
                  >
                    {busy ? <Loader2 size={12} className="animate-spin" /> : <ShieldCheck size={12} />} enlazar
                  </button>
                )}
                {methods.length > 1 && (
                  <button
                    type="button"
                    onClick={() => setStep("method")}
                    className="rounded border border-zinc-800 px-3 py-1.5 font-mono text-[0.6875rem] uppercase tracking-[0.2em] text-zinc-500 transition hover:border-zinc-700 hover:text-zinc-300"
                  >
                    atrás
                  </button>
                )}
              </div>
            </div>
          )}

          {/* 3) OAuth en curso */}
          {step === "oauth" && attempt && (
            <div className="space-y-2">
              <p className="font-mono text-[0.75rem] leading-relaxed text-zinc-400">
                {attempt.instructions ?? "abre la URL y autoriza el acceso"}
              </p>
              <div className="flex items-start gap-1.5">
                <code className="min-w-0 flex-1 break-all rounded border border-zinc-800 bg-zinc-950 px-2 py-1.5 font-mono text-[0.6875rem] text-amber-300">
                  {attempt.url}
                </code>
                <button
                  type="button"
                  onClick={() => void navigator.clipboard?.writeText(attempt.url).catch(() => undefined)}
                  title="Copiar la URL"
                  className="rounded border border-zinc-800 p-1.5 text-zinc-500 transition hover:border-zinc-700 hover:text-zinc-200"
                >
                  <Copy size={12} />
                </button>
                <button
                  type="button"
                  onClick={() => void openUrl(attempt.url).catch(() => undefined)}
                  title="Abrir en el navegador"
                  className="rounded border border-zinc-800 p-1.5 text-zinc-500 transition hover:border-zinc-700 hover:text-zinc-200"
                >
                  <ExternalLink size={12} />
                </button>
              </div>

              <div className="flex items-center gap-2 font-mono text-[0.6875rem] text-zinc-500">
                <Loader2 size={12} className="animate-spin text-amber-400" /> esperando al proveedor…
                <button
                  type="button"
                  onClick={() => void close()}
                  className="ml-auto rounded border border-zinc-800 px-2 py-1 font-mono text-[0.625rem] uppercase tracking-widest text-zinc-500 transition hover:border-red-500/50 hover:text-red-300"
                >
                  cancelar
                </button>
              </div>

              <div className="flex items-end gap-2">
                <label className="min-w-0 flex-1 space-y-1">
                  <span className="font-mono text-[0.625rem] uppercase tracking-widest text-zinc-500">
                    {attempt.paste ? "pega el código de autorización" : "código (si el proveedor lo pide)"}
                  </span>
                  <input
                    value={code}
                    onChange={(event) => setCode(event.target.value)}
                    placeholder="código…"
                    className={inputClass}
                  />
                </label>
                <button
                  type="button"
                  disabled={busy || !code.trim()}
                  onClick={() => void sendCode()}
                  className="rounded border border-zinc-800 px-3 py-1.5 font-mono text-[0.6875rem] uppercase tracking-[0.2em] text-zinc-300 transition hover:border-zinc-700 disabled:opacity-40"
                >
                  enviar
                </button>
              </div>
            </div>
          )}

          {step === "working" && (
            <div className="flex items-center gap-2 font-mono text-[0.75rem] text-zinc-400">
              <Loader2 size={13} className="animate-spin text-amber-400" /> probando la credencial…
            </div>
          )}

          {step === "done" && (
            <div className="flex justify-end">
              <button
                type="button"
                onClick={onClose}
                className="rounded border border-emerald-600/50 bg-emerald-500/10 px-3 py-1.5 font-mono text-[0.6875rem] uppercase tracking-[0.2em] text-emerald-300 transition hover:bg-emerald-500/20"
              >
                cerrar
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

/** Input según el tipo de campo de `Form.Field`. */
function FieldInput({
  field,
  value,
  onChange,
}: {
  field: FormField;
  value: unknown;
  onChange: (value: FormAnswer[string]) => void;
}) {
  const labelText = field.title ?? field.key;

  if (field.type === "boolean") {
    return (
      <label className="flex items-center gap-2 font-mono text-[0.75rem] text-zinc-300">
        <input
          type="checkbox"
          checked={value === true}
          onChange={(event) => onChange(event.target.checked)}
          className="accent-amber-500"
        />
        {labelText}
      </label>
    );
  }

  if (field.type === "string" && (field.options?.length ?? 0) > 0) {
    return (
      <div className="space-y-1">
        <span className="font-mono text-[0.625rem] uppercase tracking-widest text-zinc-500">
          {labelText}
          {field.required ? " *" : ""}
        </span>
        <div className="flex flex-wrap gap-1.5">
          {(field.options ?? []).map((option) => (
            <button
              key={option.value}
              type="button"
              onClick={() => onChange(option.value)}
              title={option.description}
              className={`rounded border px-2 py-1 font-mono text-[0.6875rem] transition ${
                value === option.value
                  ? "border-amber-500/60 bg-amber-500/10 text-amber-300"
                  : "border-zinc-800 text-zinc-400 hover:border-zinc-700"
              }`}
            >
              {option.label}
            </button>
          ))}
        </div>
      </div>
    );
  }

  if (field.type === "multiselect") {
    return (
      <div className="space-y-1">
        <span className="font-mono text-[0.625rem] uppercase tracking-widest text-zinc-500">{labelText}</span>
        <div className="flex flex-wrap gap-1.5">
          {(field.options ?? []).map((option) => {
            const selected = Array.isArray(value) && value.includes(option.value);
            return (
              <button
                key={option.value}
                type="button"
                onClick={() => {
                  const current = Array.isArray(value) ? value : [];
                  onChange(
                    selected ? current.filter((item) => item !== option.value) : [...current, option.value],
                  );
                }}
                className={`rounded border px-2 py-1 font-mono text-[0.6875rem] transition ${
                  selected
                    ? "border-amber-500/60 bg-amber-500/10 text-amber-300"
                    : "border-zinc-800 text-zinc-400 hover:border-zinc-700"
                }`}
              >
                {option.label}
              </button>
            );
          })}
        </div>
        {field.description && (
          <p className="font-mono text-[0.625rem] text-zinc-600">{field.description}</p>
        )}
      </div>
    );
  }

  if (field.type === "external") {
    return (
      <p className="font-mono text-[0.6875rem] text-zinc-500">
        {field.description ?? "este método usa una credencial externa"} —{" "}
        <a href={field.url} target="_blank" rel="noreferrer" className="text-amber-400 underline">
          {field.url}
        </a>
      </p>
    );
  }

  return (
    <label className="block space-y-1">
      <span className="font-mono text-[0.625rem] uppercase tracking-widest text-zinc-500">
        {labelText}
        {field.required ? " *" : ""}
      </span>
      <input
        type={field.type === "number" || field.type === "integer" ? "number" : "text"}
        value={typeof value === "string" || typeof value === "number" ? value : ""}
        onChange={(event) => onChange(field.type === "number" || field.type === "integer" ? Number(event.target.value) : event.target.value)}
        placeholder={field.placeholder}
        className={inputClass}
      />
      {field.description && <p className="font-mono text-[0.625rem] text-zinc-600">{field.description}</p>}
    </label>
  );
}
