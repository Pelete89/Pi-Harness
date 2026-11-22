export function timeAgo(iso: string): string {
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 60) return "ahora";
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  return `${Math.floor(s / 86400)}d`;
}

/**
 * Ancho de la columna de lectura, compartido por el chat y el compositor para
 * que ambos queden alineados. Escala con el tamaño de la ventana: en una
 * ventana normal (1280) la columna de 720 px ya deja márgenes; a pantalla
 * completa el ancho sube para no desaprovechar el panel.
 */
export const READ_COLUMN = "max-w-[720px] xl:max-w-[900px] 2xl:max-w-[1040px]";

/**
 * Abrevia el home en una ruta: `/home/pelete/x` → `~/x`. La usan la cabecera de
 * sesión compartida y los pies de los dos motores.
 */
export function shortPath(path: string, home: string | null): string {
  if (!home) return path;
  if (path === home) return "~";
  if (path.startsWith(`${home}/`)) return `~${path.slice(home.length)}`;
  return path;
}

/**
 * Copia texto al portapapeles. En WebKitGTK `navigator.clipboard` sólo existe en
 * contexto seguro; si falla (o no está), se usa el textarea + `execCommand`.
 * Devuelve `false` si no hubo forma de copiar.
 */
export async function copyToClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // sin permisos o sin contexto seguro: se intenta el fallback
  }
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.top = "-1000px";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

/** Hora corta `HH:mm` en la zona local. */
export function hhmm(at: number): string {
  return new Date(at).toLocaleTimeString("es-ES", { hour: "2-digit", minute: "2-digit" });
}

/** Fecha y hora completas, para el `title` de la marca de tiempo. */
export function fullDate(at: number): string {
  return new Date(at).toLocaleString("es-ES", { dateStyle: "medium", timeStyle: "short" });
}

/** Primera línea de un texto (preview de cabecera, D-V10). */
export function firstLine(text: string): string {
  return text.split("\n")[0] ?? "";
}

/** Resumen corto de los args de una herramienta, para el panel de estado. */
export function toolSummary(name: string, args: unknown): string {
  const a = (args ?? {}) as Record<string, unknown>;
  const str = (v: unknown) => (typeof v === "string" ? v : "");
  switch (name) {
    case "bash":
      return str(a.command).slice(0, 120) || "comando";
    case "read":
      return str(a.path) || "archivo";
    case "write":
      return str(a.path) || "archivo";
    case "edit":
      return str(a.path) || "archivo";
    case "grep":
      return [str(a.pattern), str(a.path)].filter(Boolean).join("  ");
    case "find":
      return [str(a.pattern), str(a.path)].filter(Boolean).join("  ");
    case "ls":
      return str(a.path) || ".";
    default:
      return JSON.stringify(a).slice(0, 80);
  }
}

/**
 * Formatea un coste en USD por millón de tokens.
 * Los valores del SDK están en USD/M (ej: 15.0 = $15/M).
 */
export function fmtCostPerMillion(usdPerMillion: number): string {
  if (usdPerMillion === 0) return "—";
  if (usdPerMillion < 0.01) return `$${usdPerMillion.toFixed(4)}`;
  if (usdPerMillion >= 1000)
    return `$${usdPerMillion.toLocaleString("en-US", {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    })}`;
  return `$${usdPerMillion.toFixed(2)}`;
}

/** Suma los costes base + caché de un modelo (para el total del bocadillo). */
export function totalCost(cost: { input: number; output: number; cacheRead?: number; cacheWrite?: number }): number {
  let total = cost.input + cost.output;
  if (cost.cacheRead != null && cost.cacheRead > 0) total += cost.cacheRead;
  if (cost.cacheWrite != null && cost.cacheWrite > 0) total += cost.cacheWrite;
  return total;
}

/**
 * Gasto acumulado de la sesión en USD, con precisión útil.
 * Los turnos suelen costar céntimos o menos.
 */
export function fmtSessionCost(usd: number): string {
  if (usd === 0) return "$0";
  if (usd < 0.01) return `$${usd.toFixed(4)}`;
  if (usd < 1) return `$${usd.toFixed(3)}`;
  return `$${usd.toFixed(2)}`;
}
