/**
 * Formateo para el shell de opencode.
 *
 * No se toca `src/utils.ts`: sus helpers trabajan con ISO (`timeAgo`) y aquí las
 * fechas llegan en **epoch ms** (`session.time.created/updated`).
 */

/** `1794142464732` → `"ahora"`, `"5m"`, `"3h"`, `"2d"`. */
export function ago(ms: number | null | undefined): string {
  if (!ms) return "—";
  const seconds = Math.max(0, (Date.now() - ms) / 1000);
  if (seconds < 60) return "ahora";
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m`;
  if (seconds < 86_400) return `${Math.floor(seconds / 3600)}h`;
  return `${Math.floor(seconds / 86_400)}d`;
}

/** Abrevia el home: `/home/pelete/x` → `~/x`. */
export function shortPath(path: string, home: string | null): string {
  if (!home) return path;
  if (path === home) return "~";
  if (path.startsWith(`${home}/`)) return `~${path.slice(home.length)}`;
  return path;
}

/** 200000 → `"200k"`, 1048576 → `"1.0M"`. */
export function fmtTokens(n: number | null | undefined): string {
  if (n == null) return "—";
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1000) return `${Math.round(n / 1000)}k`;
  return String(n);
}

/** USD con 2–4 decimales según magnitud. */
export function fmtCost(usd: number | null | undefined): string {
  if (usd == null || !Number.isFinite(usd)) return "—";
  if (usd === 0) return "$0";
  if (usd < 0.01) return `$${usd.toFixed(4)}`;
  return `$${usd.toFixed(2)}`;
}

/** Fecha completa para `title` de un instante en ms. */
export function fullDate(ms: number | null | undefined): string {
  if (!ms) return "";
  return new Date(ms).toLocaleString();
}
