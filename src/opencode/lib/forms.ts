/**
 * Formularios del servidor de opencode (preguntas del agente, fase O4/V2 del
 * plan v2).
 *
 * Cuando una herramienta necesita datos del usuario (p. ej. el tool `question`,
 * o una elicitación de MCP), el servidor crea un **form** y **bloquea el turno**
 * hasta que se responde. Sin UI el agente se queda parado: era el caso de
 * «se queda parado en Question».
 *
 * Contrato comprobado:
 * - `GET  /api/session/:id/form`            → `{data: Form.Info[]}`
 * - `POST /api/session/:id/form/:formID/reply` `{answer}` → 204
 * - `DELETE /api/session/:id/form/:formID?message=` → 204
 * - Eventos: `form.created {form}`, `form.replied {id, …}`, `form.cancelled {id, …}`
 */

import type { OcClient } from "./api";

export type OcFormValue = string | number | boolean | string[];
export type OcFormAnswer = Record<string, OcFormValue>;

export interface OcFormOption {
  value: string;
  label: string;
  description?: string;
}

interface OcFieldBase {
  key: string;
  title?: string;
  description?: string;
  required?: boolean;
  hidden?: boolean;
}

export interface OcStringField extends OcFieldBase {
  type: "string";
  format?: "email" | "uri" | "date" | "date-time";
  placeholder?: string;
  default?: string;
  options?: OcFormOption[];
  minLength?: number;
  maxLength?: number;
}

export interface OcNumberField extends OcFieldBase {
  type: "number" | "integer";
  minimum?: number;
  maximum?: number;
  default?: number;
}

export interface OcBooleanField extends OcFieldBase {
  type: "boolean";
  default?: boolean;
}

export interface OcMultiselectField extends OcFieldBase {
  type: "multiselect";
  options: OcFormOption[];
  minItems?: number;
  maxItems?: number;
  default?: string[];
}

export interface OcExternalField extends OcFieldBase {
  type: "external";
  url: string;
}

export type OcFormField =
  | OcStringField
  | OcNumberField
  | OcBooleanField
  | OcMultiselectField
  | OcExternalField;

/** `Form.Info`. */
export interface OcForm {
  id: string;
  sessionID: string;
  title: string;
  metadata?: Record<string, unknown>;
  fields: OcFormField[];
}

export async function listSessionForms(
  client: OcClient,
  sessionID: string,
  signal?: AbortSignal,
): Promise<OcForm[]> {
  const response = await client.request<{ data: OcForm[] }>(
    `/api/session/${encodeURIComponent(sessionID)}/form`,
    { signal },
  );
  return response.data ?? [];
}

export async function replyForm(
  client: OcClient,
  sessionID: string,
  formID: string,
  answer: OcFormAnswer,
  signal?: AbortSignal,
): Promise<void> {
  await client.request<void>(
    `/api/session/${encodeURIComponent(sessionID)}/form/${encodeURIComponent(formID)}/reply`,
    { method: "POST", body: { answer }, signal },
  );
}

export async function cancelForm(
  client: OcClient,
  sessionID: string,
  formID: string,
  message?: string,
  signal?: AbortSignal,
): Promise<void> {
  await client.request<void>(
    `/api/session/${encodeURIComponent(sessionID)}/form/${encodeURIComponent(formID)}`,
    { method: "DELETE", query: message ? { message } : undefined, signal },
  );
}

/**
 * Valor inicial de un campo (respeta `default` y los tipos).
 * `external` no lleva valor: solo se abre su URL.
 */
export function initialValue(field: OcFormField): OcFormValue | undefined {
  switch (field.type) {
    case "string":
      return field.default ?? (field.options?.length ? "" : "");
    case "number":
    case "integer":
      return field.default ?? "";
    case "boolean":
      return field.default ?? false;
    case "multiselect":
      return field.default ?? [];
    default:
      return undefined;
  }
}

/** ¿Está completo lo obligatorio? (los campos ocultos no cuentan). */
export function answerComplete(form: OcForm, answer: OcFormAnswer): boolean {
  return form.fields.every((field) => {
    if (!field.required || field.hidden || field.type === "external") return true;
    const value = answer[field.key];
    if (Array.isArray(value)) return value.length > 0;
    if (typeof value === "string") return value.trim().length > 0;
    if (typeof value === "number") return Number.isFinite(value);
    return typeof value === "boolean";
  });
}
