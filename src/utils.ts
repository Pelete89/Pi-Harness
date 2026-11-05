export function timeAgo(iso: string): string {
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 60) return "ahora";
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  return `${Math.floor(s / 86400)}d`;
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
