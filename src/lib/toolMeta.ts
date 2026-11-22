import { FileText, Globe, PenLine, Search, Terminal, Wrench } from "lucide-react";
import type { LucideIcon } from "lucide-react";

/**
 * Identidad visual de una herramienta (D-V8): un único sitio de verdad para
 * icono, categoría y color. Lo consumen `ToolCard` (cabecera del hilo) y, si
 * hace falta, el panel de estado.
 *
 * Los colores son de **categoría**, nunca de estado: el estado lo siguen dando
 * el icono (spinner/✓/✗) y las clases `text-red-400` / `text-amber-400`.
 *
 * Solo se usan tonos definidos en los dos bloques de variables de
 * `src/index.css` (`sky-300`, `emerald-300`, `violet-300`, `blue-300`,
 * `amber-400`, `zinc-400`); por eso aquí no aparece `sky-400` ni `emerald-400`.
 */
export type ToolCategory = "read" | "write" | "shell" | "search" | "net" | "other";

export interface ToolMeta {
  icon: LucideIcon;
  category: ToolCategory;
  /** Clase de color de la categoría. */
  color: string;
}

const CATEGORY_ICON: Record<ToolCategory, LucideIcon> = {
  read: FileText,
  write: PenLine,
  shell: Terminal,
  search: Search,
  net: Globe,
  other: Wrench,
};

const CATEGORY_COLOR: Record<ToolCategory, string> = {
  read: "text-sky-300",
  write: "text-emerald-300",
  shell: "text-amber-400",
  search: "text-violet-300",
  net: "text-blue-300",
  other: "text-zinc-400",
};

/**
 * Nombres reales de herramienta → categoría (los de Pi y los de opencode).
 * Todo lo que no está aquí va a `other`.
 */
const TOOL_CATEGORY: Record<string, ToolCategory> = {
  // lectura
  read: "read",
  ls: "read",
  list: "read",
  cat: "read",
  view: "read",
  // escritura
  write: "write",
  edit: "write",
  multiedit: "write",
  patch: "write",
  apply_patch: "write",
  // shell y ejecución
  bash: "shell",
  shell: "shell",
  run: "shell",
  exec: "shell",
  process: "shell",
  task: "shell",
  todowrite: "shell",
  todoread: "shell",
  // búsqueda
  grep: "search",
  find: "search",
  glob: "search",
  search: "search",
  codebase_search: "search",
  list_dir: "search",
  websearch: "search",
  // red
  webfetch: "net",
  fetch: "net",
  browser: "net",
  open: "net",
  killshell: "net",
};

/** Meta de una herramienta por su nombre; desconocida → `other` con `Wrench`. */
export function toolMeta(name: string): ToolMeta {
  const key = (name || "").toLowerCase();
  const category = TOOL_CATEGORY[key] ?? "other";
  return { icon: CATEGORY_ICON[category], category, color: CATEGORY_COLOR[category] };
}
