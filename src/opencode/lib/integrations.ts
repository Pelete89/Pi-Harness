/**
 * Integraciones y credenciales (fase V6 del plan v2).
 *
 * Contrato comprobado contra el servidor 2.2.5 (`packages/server/src/handlers/integration.ts`
 * y `packages/core/src/integration.ts`):
 *
 * - `GET /api/integration` → `{location, data: Integration.Info[]}` (238 en una instalación limpia).
 *   Cada integración trae `methods[]` (`key`/`oauth`/`command`/`external`/`env`) y `connections[]`.
 * - `POST /api/integration/:id/connect/key {key, answer?, label?}` → **204** y guarda la credencial
 *   **sin validarla** (`connection.key` solo comprueba el formulario). Por eso aquí se prueba después
 *   con `verifyCredential()` y se borra si no vale.
 * - `POST …/connect/oauth {methodID, answer?, label?}` → `{attemptID, url, instructions?, mode, paste?, time}`;
 *   se consulta con `GET …/oauth/:attemptID` (`pending` | `complete` | `failed` | `expired`) y se
 *   cancela con `DELETE …/oauth/:attemptID` (cancelar **no** escribe credencial).
 * - `POST …/connect/external {methodID, answer?, label?}` → 204 (delega en un CLI externo).
 * - `DELETE /api/credential/:id` → 204.
 *
 * **Nunca se llama a `GET /api/credential`**: devuelve el secreto en claro (`Credential.Entry.value`).
 * El estado y los ids de credenciales se leen de `integrations[].connections[]`.
 */

import { OcApiError, type OcClient } from "./api";

export type FormValue = string | number | boolean | string[];
export type FormAnswer = Record<string, FormValue>;

export interface FormOption {
  value: string;
  label: string;
  description?: string;
}

export interface FormWhen {
  key: string;
  op: "eq" | "neq";
  value: string | number | boolean;
}

/** `Form.Field` (subconjunto útil para pintar inputs). */
export interface FormField {
  key: string;
  type: "string" | "number" | "integer" | "boolean" | "multiselect" | "external";
  title?: string;
  description?: string;
  required?: boolean;
  hidden?: boolean;
  placeholder?: string;
  default?: FormValue;
  options?: FormOption[];
  when?: FormWhen[];
  url?: string;
  format?: string;
}

export type MethodType = "key" | "oauth" | "command" | "external" | "env";

export interface IntegrationMethod {
  /** Los métodos `key`/`env` no lo llevan. */
  id?: string;
  type: MethodType;
  label?: string;
  form?: FormField[];
  /** Variables de entorno que reconoce un método `env`. */
  names?: string[];
  command?: string[];
}

export interface ConnectionStatus {
  status: "needs_auth";
  message: string;
  url?: string;
}

export interface IntegrationConnection {
  type: "credential" | "env";
  id?: string;
  label?: string;
  method?: "key" | "oauth" | "external";
  name?: string;
  status?: ConnectionStatus;
}

export interface Integration {
  id: string;
  name: string;
  metadata?: Record<string, unknown>;
  methods: IntegrationMethod[];
  connections: IntegrationConnection[];
}

/** `Integration.AttemptEncoded` (lo que devuelve al iniciar un OAuth). */
export interface OauthAttempt {
  attemptID: string;
  url: string;
  instructions?: string;
  mode: "auto" | "code";
  paste?: true;
  time?: { created: number; expires: number };
}

/** `Integration.AttemptStatus`. */
export type OauthStatus =
  | { status: "pending"; time: { created: number; expires: number } }
  | { status: "complete"; time: { created: number; expires: number } }
  | { status: "failed"; reason?: string; message?: string; time?: { created: number; expires: number } }
  | { status: "expired"; time: { created: number; expires: number } };

/** `Provider.Info` (subconjunto): enlaza una integración con sus modelos. */
export interface OcProvider {
  id: string;
  integrationID?: string;
  name: string;
  activation?: "auto" | "enabled" | "disabled";
}

export async function listIntegrations(client: OcClient, signal?: AbortSignal): Promise<Integration[]> {
  const response = await client.request<{ data: Integration[] }>("/api/integration", { signal });
  return response.data ?? [];
}

export async function listProviders(client: OcClient, signal?: AbortSignal): Promise<OcProvider[]> {
  const response = await client.request<{ data: OcProvider[] }>("/api/provider", { signal });
  return response.data ?? [];
}

export async function connectKey(
  client: OcClient,
  integrationID: string,
  input: { key: string; answer?: FormAnswer | null; label?: string | null },
  signal?: AbortSignal,
): Promise<void> {
  await client.request<void>(`/api/integration/${encodeURIComponent(integrationID)}/connect/key`, {
    method: "POST",
    body: { key: input.key, answer: input.answer ?? null, label: input.label ?? null },
    signal,
  });
}

export async function connectExternal(
  client: OcClient,
  integrationID: string,
  input: { methodID: string; answer?: FormAnswer | null; label?: string | null },
  signal?: AbortSignal,
): Promise<void> {
  await client.request<void>(`/api/integration/${encodeURIComponent(integrationID)}/connect/external`, {
    method: "POST",
    body: { methodID: input.methodID, answer: input.answer ?? null, label: input.label ?? null },
    signal,
  });
}

export async function connectOauth(
  client: OcClient,
  integrationID: string,
  input: { methodID: string; answer?: FormAnswer | null; label?: string | null },
  signal?: AbortSignal,
): Promise<OauthAttempt> {
  const response = await client.request<{ data: OauthAttempt }>(
    `/api/integration/${encodeURIComponent(integrationID)}/connect/oauth`,
    {
      method: "POST",
      body: { methodID: input.methodID, answer: input.answer ?? null, label: input.label ?? null },
      signal,
      // El navegador del usuario tiene que abrir la URL: el intento espera.
      timeoutMs: 60_000,
    },
  );
  return response.data;
}

export async function oauthStatus(
  client: OcClient,
  integrationID: string,
  attemptID: string,
  signal?: AbortSignal,
): Promise<OauthStatus> {
  const response = await client.request<{ data: OauthStatus }>(
    `/api/integration/${encodeURIComponent(integrationID)}/connect/oauth/${encodeURIComponent(attemptID)}`,
    { signal },
  );
  return response.data;
}

export async function completeOauth(
  client: OcClient,
  integrationID: string,
  attemptID: string,
  code?: string,
  signal?: AbortSignal,
): Promise<void> {
  await client.request<void>(
    `/api/integration/${encodeURIComponent(integrationID)}/connect/oauth/${encodeURIComponent(attemptID)}/complete`,
    { method: "POST", body: { code: code ?? null }, signal },
  );
}

/** Cancela el intento (y no escribe credencial). */
export async function cancelOauth(
  client: OcClient,
  integrationID: string,
  attemptID: string,
  signal?: AbortSignal,
): Promise<void> {
  await client.request<void>(
    `/api/integration/${encodeURIComponent(integrationID)}/connect/oauth/${encodeURIComponent(attemptID)}`,
    { method: "DELETE", signal },
  );
}

/** Borra una credencial (el id sale de `connections[]`, nunca de `GET /api/credential`). */
export async function disconnectCredential(
  client: OcClient,
  credentialID: string,
  signal?: AbortSignal,
): Promise<void> {
  await client.request<void>(`/api/credential/${encodeURIComponent(credentialID)}`, {
    method: "DELETE",
    signal,
  });
}

/** Credenciales de una integración (las que no necesitan reautenticarse). */
export function credentialConnections(integration: Integration): IntegrationConnection[] {
  return integration.connections.filter((connection) => connection.type === "credential");
}

/** ¿Hay credencial guardada? (`needs_auth` cuenta como presente pero caducada). */
export function isConnected(integration: Integration): boolean {
  return credentialConnections(integration).length > 0;
}

/** Variables de entorno que el servidor ve para esa integración. */
export function envNamesOf(integration: Integration): string[] {
  return integration.methods.flatMap((method) => (method.type === "env" ? method.names ?? [] : []));
}

/** Variables de entorno detectadas de verdad (`connections[]` con `type: "env"`). */
export function detectedEnv(integration: Integration): string[] {
  return integration.connections
    .filter((connection) => connection.type === "env" && connection.name)
    .map((connection) => connection.name as string);
}

/** Métodos que se pueden usar desde la app (los `env` solo se informan). */
export function connectableMethods(integration: Integration): IntegrationMethod[] {
  return integration.methods.filter((method) => method.type === "key" || method.type === "oauth" || method.type === "external");
}

export function methodLabel(method: IntegrationMethod): string {
  if (method.label) return method.label;
  switch (method.type) {
    case "key":
      return "clave de API";
    case "oauth":
      return "login OAuth";
    case "external":
      return "credencial externa";
    case "command":
      return "comando del sistema";
    default:
      return "variable de entorno";
  }
}

/** ¿Se pinta el campo? (`hidden` y las condiciones `when` lo ocultan). */
export function fieldVisible(field: FormField, answer: FormAnswer): boolean {
  if (field.hidden) return false;
  if (!field.when || field.when.length === 0) return true;
  return field.when.every((rule) => {
    const value = answer[rule.key];
    return rule.op === "eq" ? value === rule.value : value !== rule.value;
  });
}

/**
 * Respuesta del formulario lista para mandar: campos visibles con valor y, además,
 * los **ocultos con `default`** (p. ej. el `server` del login de OpenCode), que el
 * usuario no puede editar pero el servidor espera.
 */
export function buildAnswer(fields: FormField[] | undefined, answer: FormAnswer): FormAnswer | null {
  if (!fields || fields.length === 0) return null;
  const out: FormAnswer = {};
  for (const field of fields) {
    if (field.hidden) {
      if (answer[field.key] !== undefined) out[field.key] = answer[field.key];
      continue;
    }
    if (!fieldVisible(field, answer)) continue;
    const value = answer[field.key];
    if (value === undefined || value === "") continue;
    out[field.key] = value;
  }
  return Object.keys(out).length > 0 ? out : null;
}

/** ¿Falta algún campo obligatorio visible? */
export function missingRequired(fields: FormField[] | undefined, answer: FormAnswer): string | null {
  for (const field of fields ?? []) {
    if (!fieldVisible(field, answer) || !field.required) continue;
    const value = answer[field.key];
    if (value === undefined || value === "" || (Array.isArray(value) && value.length === 0)) {
      return field.title ?? field.key;
    }
  }
  return null;
}

/** Valores iniciales del formulario (los `default` del servidor). */
export function initialAnswer(fields: FormField[] | undefined): FormAnswer {
  const answer: FormAnswer = {};
  for (const field of fields ?? []) {
    if (field.default !== undefined) answer[field.key] = field.default;
  }
  return answer;
}

// ---------------------------------------------------------------- verificación

/**
 * Modelo con el que probar una credencial recién guardada: el **más barato**
 * de los que publica el proveedor de la integración.
 */
export function probeModel<T extends { providerID: string; cost?: { input: number; output: number }[] }>(
  models: T[],
  providerID: string,
): T | null {
  const own = models.filter((model) => model.providerID === providerID);
  if (own.length === 0) return null;
  const price = (model: { cost?: { input: number; output: number }[] }) =>
    (model.cost ?? []).reduce((acc, entry) => acc + entry.input + entry.output, 0);
  return own.reduce((best, model) => (price(model) < price(best) ? model : best), own[0]);
}

export interface VerifyResult {
  ok: boolean;
  message?: string;
}

/**
 * Prueba una credencial guardada con una petición mínima.
 *
 * `connect/key` **no valida nada** (guarda y devuelve 204), así que sin esto una clave
 * inválida quedaría escrita. El servidor responde `502 ProviderRequestError` con
 * `reason: "authentication"` cuando la clave no vale.
 */
export async function verifyCredential(
  client: OcClient,
  ref: { providerID: string; id: string },
  signal?: AbortSignal,
): Promise<VerifyResult> {
  try {
    await client.request<{ data: { text: string } }>("/api/experimental/generate/text", {
      method: "POST",
      body: { prompt: "ping", model: { providerID: ref.providerID, id: ref.id } },
      signal,
      timeoutMs: 45_000,
    });
    return { ok: true };
  } catch (cause) {
    if (cause instanceof OcApiError) {
      const body = cause.body as { message?: string } | undefined;
      const message = typeof body?.message === "string" ? body.message : cause.message;
      return { ok: false, message };
    }
    return { ok: false, message: String((cause as Error)?.message ?? cause) };
  }
}

/** Mensaje legible de un error de integración. */
export function describeIntegrationError(error: unknown): string {
  if (error instanceof OcApiError) {
    switch (error.tag) {
      case "IntegrationNotFoundError":
        return "esa integración ya no existe en el servidor";
      case "IntegrationAttemptNotFoundError":
        return "el intento de login ya no existe (caducó o se canceló)";
      case "AuthorizationError":
        return error.message || "el servidor rechazó la conexión";
      case "ProviderRequestError": {
        const payload = error.body as { reason?: string; message?: string } | undefined;
        if (payload?.reason === "authentication") return "la credencial no es válida";
        return payload?.message ?? error.message;
      }
      default:
        return error.message;
    }
  }
  return String((error as Error)?.message ?? error);
}
