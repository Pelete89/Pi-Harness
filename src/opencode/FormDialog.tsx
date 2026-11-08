/**
 * Diálogo para responder un formulario del servidor (`form.created`).
 *
 * El turno está **bloqueado** esperando: sin responder, el agente se queda
 * parado (era el síntoma «se queda parado en Question»). Igual que el diálogo de
 * permisos, no se cierra con `Esc`; la única salida es responder o cancelar
 * (que sí avisa al servidor para que el modelo sepa que nadie respondió).
 */

import { useEffect, useMemo, useRef, useState } from "react";
import { ExternalLink, MessageSquare, X } from "lucide-react";
import { openUrl } from "../lib/platform";
import {
  answerComplete,
  initialValue,
  type OcForm,
  type OcFormAnswer,
  type OcFormField,
  type OcFormValue,
} from "./lib/forms";

interface Props {
  form: OcForm;
  /** Posición en la cola (1 de N). */
  position: number;
  total: number;
  busy: boolean;
  error: string | null;
  onReply: (answer: OcFormAnswer) => void;
  onCancel: () => void;
}

function initialAnswers(form: OcForm): OcFormAnswer {
  const answer: OcFormAnswer = {};
  for (const field of form.fields) {
    const value = initialValue(field);
    if (value !== undefined) answer[field.key] = value;
  }
  return answer;
}

function label(field: OcFormField): string {
  return field.title ?? field.key;
}

export default function FormDialog({ form, position, total, busy, error, onReply, onCancel }: Props) {
  const panelRef = useRef<HTMLDivElement>(null);
  const [answer, setAnswer] = useState<OcFormAnswer>(() => initialAnswers(form));

  useEffect(() => {
    setAnswer(initialAnswers(form));
  }, [form.id]);

  useEffect(() => {
    panelRef.current?.focus();
  }, []);

  // Esc no cierra: hay que decidir (responder o cancelar) para desbloquear.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopImmediatePropagation();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);

  const complete = useMemo(() => answerComplete(form, answer), [form, answer]);

  const set = (key: string, value: OcFormValue) => setAnswer((current) => ({ ...current, [key]: value }));

  return (
    <div className="fixed inset-0 z-[85] flex items-center justify-center bg-black/70 p-6 backdrop-blur-sm">
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label={form.title}
        tabIndex={-1}
        className="w-[min(94vw,640px)] rounded border border-sky-600/40 bg-zinc-900 shadow-2xl shadow-black/70 outline-none"
      >
        <div className="flex items-center gap-2 border-b border-zinc-800 px-4 py-2.5">
          <MessageSquare size={14} className="shrink-0 text-sky-400" />
          <div className="min-w-0">
            <div className="truncate font-mono text-xs tracking-widest text-zinc-300">
              PREGUNTA<span className="text-sky-400"> // </span>
              {form.title}
            </div>
            <div className="mt-0.5 font-mono text-[0.625rem] uppercase tracking-widest text-zinc-600">
              el turno está en espera{total > 1 ? ` · ${position}/${total}` : ""}
            </div>
          </div>
          <button
            type="button"
            onClick={onCancel}
            disabled={busy}
            title="Cancelar sin responder (el modelo sabrá que no hubo respuesta)"
            className="ml-auto rounded p-1 text-zinc-500 transition hover:bg-zinc-800 hover:text-red-400 disabled:opacity-40"
          >
            <X size={14} />
          </button>
        </div>

        <div className="max-h-[60vh] space-y-3 overflow-y-auto overscroll-contain px-4 py-3">
          {form.fields.map((field) => (
            <FieldRow
              key={field.key}
              field={field}
              value={answer[field.key]}
              onChange={(value) => set(field.key, value)}
              disabled={busy}
            />
          ))}

          {error && (
            <p className="rounded border border-red-500/40 bg-red-500/5 px-2 py-1.5 font-mono text-[0.75rem] text-red-300">
              {error}
            </p>
          )}
        </div>

        <div className="flex items-center gap-2 border-t border-zinc-800 px-4 py-2.5">
          <button
            type="button"
            disabled={busy || !complete}
            onClick={() => onReply(answer)}
            className="rounded border border-sky-600/50 bg-sky-500/10 px-3 py-1.5 font-mono text-[0.6875rem] uppercase tracking-[0.2em] text-sky-300 transition hover:bg-sky-500/20 disabled:opacity-40"
          >
            responder
          </button>
          <span className="font-mono text-[0.625rem] text-zinc-600">
            {complete ? "enter para enviar" : "faltan campos obligatorios"}
          </span>
          <button
            type="button"
            disabled={busy}
            onClick={onCancel}
            className="ml-auto rounded border border-zinc-800 px-3 py-1.5 font-mono text-[0.6875rem] uppercase tracking-[0.2em] text-zinc-500 transition hover:border-zinc-700 hover:text-red-400 disabled:opacity-40"
          >
            cancelar
          </button>
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------

function FieldRow({
  field,
  value,
  onChange,
  disabled,
}: {
  field: OcFormField;
  value: OcFormValue | undefined;
  onChange: (value: OcFormValue) => void;
  disabled: boolean;
}) {
  const title = (
    <div className="mb-1 flex items-baseline gap-1.5">
      <span className="font-mono text-[0.6875rem] uppercase tracking-widest text-zinc-400">
        {label(field)}
        {field.required && <span className="ml-1 text-amber-500">*</span>}
      </span>
    </div>
  );
  const description = field.description ? (
    <p className="mb-1.5 text-[0.75rem] leading-relaxed text-zinc-500">{field.description}</p>
  ) : null;

  // Campo externo: solo se ofrece abrir la URL (no lleva respuesta).
  if (field.type === "external") {
    return (
      <div>
        {title}
        {description}
        <button
          type="button"
          onClick={() => void openUrl(field.url).catch(() => undefined)}
          className="flex items-center gap-1.5 rounded border border-zinc-800 px-2 py-1 font-mono text-[0.6875rem] text-zinc-300 transition hover:border-amber-600/50 hover:text-amber-300"
        >
          <ExternalLink size={11} /> abrir
        </button>
      </div>
    );
  }

  if (field.type === "boolean") {
    const checked = value === true;
    return (
      <div>
        <label className="flex cursor-pointer items-center gap-2">
          <input
            type="checkbox"
            checked={checked}
            disabled={disabled}
            onChange={(event) => onChange(event.target.checked)}
            className="h-3.5 w-3.5 accent-amber-500"
          />
          <span className="font-mono text-[0.75rem] text-zinc-300">{label(field)}</span>
        </label>
        {description}
      </div>
    );
  }

  if (field.type === "multiselect") {
    const selected = Array.isArray(value) ? value : [];
    return (
      <div>
        {title}
        {description}
        <div className="space-y-1">
          {field.options.map((option) => {
            const checked = selected.includes(option.value);
            return (
              <label key={option.value} className="flex cursor-pointer items-start gap-2">
                <input
                  type="checkbox"
                  checked={checked}
                  disabled={disabled}
                  onChange={(event) => {
                    const next = event.target.checked
                      ? [...selected, option.value]
                      : selected.filter((item) => item !== option.value);
                    onChange(next);
                  }}
                  className="mt-0.5 h-3.5 w-3.5 accent-amber-500"
                />
                <span className="min-w-0">
                  <span className="block font-mono text-[0.75rem] text-zinc-300">{option.label}</span>
                  {option.description && (
                    <span className="block text-[0.6875rem] text-zinc-600">{option.description}</span>
                  )}
                </span>
              </label>
            );
          })}
        </div>
      </div>
    );
  }

  if (field.type === "string" && field.options && field.options.length > 0) {
    const current = typeof value === "string" ? value : "";
    return (
      <div>
        {title}
        {description}
        <div className="space-y-1">
          {field.options.map((option) => (
            <label key={option.value} className="flex cursor-pointer items-start gap-2">
              <input
                type="radio"
                name={field.key}
                checked={current === option.value}
                disabled={disabled}
                onChange={() => onChange(option.value)}
                className="mt-0.5 h-3.5 w-3.5 accent-amber-500"
              />
              <span className="min-w-0">
                <span className="block font-mono text-[0.75rem] text-zinc-300">{option.label}</span>
                {option.description && (
                  <span className="block text-[0.6875rem] text-zinc-600">{option.description}</span>
                )}
              </span>
            </label>
          ))}
        </div>
      </div>
    );
  }

  const isNumber = field.type === "number" || field.type === "integer";
  const inputValue = value === undefined ? "" : String(value);

  return (
    <div>
      {title}
      {description}
      <input
        type={isNumber ? "number" : "text"}
        value={inputValue}
        disabled={disabled}
        min={isNumber ? field.minimum : undefined}
        max={isNumber ? field.maximum : undefined}
        step={field.type === "integer" ? 1 : undefined}
        placeholder={field.type === "string" ? field.placeholder : undefined}
        onChange={(event) => {
          const raw = event.target.value;
          if (isNumber) onChange(raw === "" ? "" : Number(raw));
          else onChange(raw);
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter") event.preventDefault();
        }}
        className="w-full rounded border border-zinc-800 bg-zinc-950/60 px-2 py-1.5 font-mono text-[0.75rem] text-zinc-200 outline-none placeholder:text-zinc-600 focus:border-amber-600/50"
      />
    </div>
  );
}
