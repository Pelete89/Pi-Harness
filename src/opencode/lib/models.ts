/**
 * Modelos del servidor de opencode (fase O5, solo gratis).
 *
 * En v1 solo se ofrecen los modelos con **coste 0** (`cost[].input/output === 0`),
 * que es lo que el servidor habilita cuando no hay credenciales: sin clave,
 * opencode deja `apiKey: "public"` y desactiva los de pago. El selector no
 * inventa nada: pinta lo que devuelve `GET /api/model`.
 *
 * El modelo se cambia con `POST /api/session/:id/model`; la variante (`default`,
 * `low`, `high`…) existe en la API pero en v1 no se elige.
 */

import type { OcClient } from "./api";

export interface OcModelCost {
  input: number;
  output: number;
  cache?: { read: number; write: number };
}

export interface OcModelVariant {
  id: string;
  name?: string;
}

/** `Model.Info` (subconjunto). */
export interface OcModel {
  id: string;
  modelID?: string;
  providerID: string;
  name: string;
  family?: string;
  capabilities?: {
    reasoning?: boolean;
    tools?: boolean;
    input?: string[];
    output?: string[];
  };
  cost: OcModelCost[];
  limit: { context: number; input?: number; output: number };
  variants?: OcModelVariant[];
  status?: string;
  enabled?: boolean;
}

/** Referencia que viaja en la sesión. */
export interface OcModelRefInput {
  providerID: string;
  id: string;
  variant?: string;
}

/** Modelos disponibles para una ubicación (`GET /api/model`). */
export async function listModels(
  client: OcClient,
  directory?: string,
  signal?: AbortSignal,
): Promise<OcModel[]> {
  const response = await client.request<{ location?: unknown; data: OcModel[] }>("/api/model", {
    query: directory ? { location: { directory } } : undefined,
    signal,
  });
  return response.data ?? [];
}

/** Modelo por defecto de la ubicación (el que usaría una sesión sin modelo). */
export async function defaultModel(
  client: OcClient,
  directory?: string,
  signal?: AbortSignal,
): Promise<OcModel | null> {
  const response = await client.request<{ location?: unknown; data: OcModel | null }>(
    "/api/model/default",
    { query: directory ? { location: { directory } } : undefined, signal },
  );
  return response.data ?? null;
}

/** Cambia el modelo de la sesión (204 sin cuerpo). */
export async function switchModel(
  client: OcClient,
  sessionID: string,
  ref: OcModelRefInput,
  signal?: AbortSignal,
): Promise<void> {
  await client.request<void>(`/api/session/${encodeURIComponent(sessionID)}/model`, {
    method: "POST",
    body: { model: ref },
    signal,
  });
}

/** `provider/id`, la clave estable para la UI y `localStorage`. */
export function modelKey(model: OcModel | OcModelRefInput): string {
  return `${model.providerID}/${model.id}`;
}

export function findModel(models: OcModel[], key: string | null): OcModel | null {
  if (!key) return null;
  return models.find((model) => modelKey(model) === key) ?? null;
}

/** ¿Coste 0? (sin `cost` se considera gratis: es lo que habilita el servidor). */
export function isFree(model: OcModel): boolean {
  if (!model.cost || model.cost.length === 0) return true;
  return model.cost.every((entry) => entry.input === 0 && entry.output === 0);
}

/** Solo los modelos gratis. */
export function freeModels(models: OcModel[]): OcModel[] {
  return models.filter(isFree);
}

/**
 * Modelos que se ofrecen en el selector. El ajuste «solo gratis» (V6) está
 * **apagado por defecto**: con una credencial conectada se ven también los de pago.
 */
export function visibleModels(models: OcModel[], freeOnly: boolean): OcModel[] {
  return freeOnly ? freeModels(models) : models;
}

/** Clave de `localStorage` del ajuste «solo gratis». */
export const FREE_ONLY_KEY = "pi-harness:oc-free-only";

export function loadFreeOnly(): boolean {
  try {
    return localStorage.getItem(FREE_ONLY_KEY) === "1";
  } catch {
    return false;
  }
}

export function saveFreeOnly(value: boolean): void {
  try {
    localStorage.setItem(FREE_ONLY_KEY, value ? "1" : "0");
  } catch {
    // sin almacenamiento: el ajuste dura la sesión
  }
}

/** Variante que representa «sin ajustar» (el servidor la acepta siempre). */
export const DEFAULT_VARIANT = "default";

/**
 * Variantes que ofrece un modelo, con `default` delante.
 *
 * Son el equivalente al «thinking» de Pi: opencode las traduce a
 * `reasoningEffort` (`low`, `high`, `max`…). Un modelo sin variantes solo tiene
 * `default`, y ahí el selector queda deshabilitado.
 */
export function variantsOf(model: OcModel | null | undefined): string[] {
  const own = (model?.variants ?? []).map((variant) => variant.id);
  return [DEFAULT_VARIANT, ...own];
}

/** ¿El modelo admite esa variante? (`default` siempre). */
export function isVariantSupported(model: OcModel | null | undefined, variant: string): boolean {
  if (variant === DEFAULT_VARIANT) return true;
  return (model?.variants ?? []).some((item) => item.id === variant);
}

/** Variante válida para `model` a partir de una preferencia (o `default`). */
export function resolveVariant(model: OcModel | null | undefined, variant: string | null): string {
  return variant && isVariantSupported(model, variant) ? variant : DEFAULT_VARIANT;
}

/** 200000 → `"200k"`; 1048576 → `"1.0M"`. */
export function fmtLimit(n: number | null | undefined): string {
  if (n == null) return "—";
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1000) return `${Math.round(n / 1000)}k`;
  return String(n);
}
