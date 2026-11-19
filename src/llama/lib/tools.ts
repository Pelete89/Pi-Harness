/**
 * Herramientas del motor **llama.cpp** (fase L6), ejecutadas por la app.
 *
 * El server no ejecuta herramientas (`--tools` queda fuera, §9): el bucle es de la
 * app, y así un permiso denegado **no ejecuta nada** y el modelo lo ve en el
 * resultado. La ejecución real vive en Rust (`src-tauri/src/llama_tools.rs`), que
 * confina las rutas al workspace igual que `files.rs`.
 *
 * Reparto de permisos (D-L24):
 * - `read`, `list`, `search` → **nunca** preguntan;
 * - `write`, `edit` → preguntan; la respuesta se recuerda **por proyecto**;
 * - `shell` → pregunta **siempre**, no se recuerda.
 */

import { invoke } from "@tauri-apps/api/core";
import type { ChatToolCall, ChatToolDefinition } from "./api";

/** Herramientas que escriben en disco (piden permiso recordado por proyecto). */
export const WRITE_TOOLS = new Set(["write", "edit"]);
/** Herramientas que piden permiso en cada llamada. */
export const ALWAYS_ASK_TOOLS = new Set(["shell"]);

export interface ToolOutcome {
  ok: boolean;
  /** Texto que se le devuelve al modelo (recortado por Rust a 6000 caracteres). */
  output: string;
  truncated?: boolean;
}

/** Definiciones que se mandan al modelo (formato OpenAI, el que entiende el server). */
export const TOOL_DEFS: ChatToolDefinition[] = [
  {
    type: "function",
    function: {
      name: "read",
      description: "Lee un archivo de texto del proyecto. Devuelve el contenido con cabecera.",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "Ruta del archivo, relativa al proyecto o absoluta dentro de él." },
        },
        required: ["path"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "list",
      description: "Lista un directorio del proyecto (nombres, tamaños y subcarpetas).",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "Carpeta a listar; por defecto la raíz del proyecto." },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "search",
      description: "Busca archivos por subcadena en la ruta (no busca dentro del contenido).",
      parameters: {
        type: "object",
        properties: {
          query: { type: "string", description: "Subcadena a buscar en las rutas." },
        },
        required: ["query"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "write",
      description:
        "Crea o reemplaza un archivo completo dentro del proyecto. Para cambios pequeños usa `edit`.",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "Ruta del archivo." },
          contents: { type: "string", description: "Contenido completo nuevo." },
        },
        required: ["path", "contents"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "edit",
      description:
        "Reemplaza la primera aparición de un fragmento exacto en un archivo del proyecto.",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "Ruta del archivo." },
          old_text: { type: "string", description: "Fragmento exacto a sustituir." },
          new_text: { type: "string", description: "Texto nuevo." },
        },
        required: ["path", "old_text", "new_text"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "shell",
      description:
        "Ejecuta un comando de shell en el proyecto (sh -lc). Requiere permiso en cada llamada.",
      parameters: {
        type: "object",
        properties: {
          command: { type: "string", description: "Comando a ejecutar." },
          cwd: { type: "string", description: "Subcarpeta del proyecto donde ejecutarlo." },
        },
        required: ["command"],
      },
    },
  },
];

/** Nombres válidos (lo demás se rechaza antes de tocar el disco). */
export const TOOL_NAMES = new Set(TOOL_DEFS.map((def) => def.function.name));

/** ¿Hay que pedir permiso para esta herramienta en este proyecto? */
export function needsPermission(name: string, writeAllowed: boolean): boolean {
  if (ALWAYS_ASK_TOOLS.has(name)) return true;
  if (WRITE_TOOLS.has(name)) return !writeAllowed;
  return false;
}

/** ¿La respuesta del diálogo se puede recordar para el proyecto? */
export function canRemember(name: string): boolean {
  return WRITE_TOOLS.has(name);
}

// ---------------------------------------------------------------------------
// Argumentos del modelo
// ---------------------------------------------------------------------------

/**
 * Los modelos pequeños mandan `arguments` con JSON roto o con el objeto ya parseado.
 * Se acepta todo y lo que no se pueda leer se devuelve como error **al modelo**.
 */
export function parseArguments(raw: string | Record<string, unknown> | null | undefined): {
  args: Record<string, unknown>;
  error: string | null;
} {
  if (raw == null) return { args: {}, error: null };
  if (typeof raw === "object") return { args: raw as Record<string, unknown>, error: null };
  if (!raw.trim()) return { args: {}, error: null };
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return { args: parsed as Record<string, unknown>, error: null };
    }
    return { args: {}, error: "los argumentos no son un objeto JSON" };
  } catch (error) {
    return { args: {}, error: `arguments no es JSON válido: ${String(error)}` };
  }
}

function str(args: Record<string, unknown>, key: string): string {
  const value = args[key];
  return typeof value === "string" ? value : "";
}

/** Ejecuta una herramienta en Rust. Nunca lanza: un fallo es un resultado para el modelo. */
export async function runTool(
  name: string,
  args: Record<string, unknown>,
  workspace: string,
): Promise<ToolOutcome> {
  if (!TOOL_NAMES.has(name)) {
    return { ok: false, output: `herramienta desconocida: ${name}` };
  }

  try {
    switch (name) {
      case "read": {
        const path = str(args, "path");
        if (!path) return { ok: false, output: "falta `path`" };
        return await invoke("llama_tool_read", { workspace, path });
      }
      case "list": {
        return await invoke("llama_tool_list", { workspace, path: str(args, "path") || null });
      }
      case "search": {
        const query = str(args, "query");
        if (!query) return { ok: false, output: "falta `query`" };
        return await invoke("llama_tool_search", { workspace, query });
      }
      case "write": {
        const path = str(args, "path");
        const contents = str(args, "contents");
        if (!path) return { ok: false, output: "falta `path`" };
        return await invoke("llama_tool_write", { workspace, path, contents });
      }
      case "edit": {
        const path = str(args, "path");
        const oldText = str(args, "old_text");
        const newText = str(args, "new_text");
        if (!path) return { ok: false, output: "falta `path`" };
        if (!oldText) return { ok: false, output: "falta `old_text`" };
        return await invoke("llama_tool_edit", { workspace, path, oldText, newText });
      }
      case "shell": {
        const command = str(args, "command");
        if (!command) return { ok: false, output: "falta `command`" };
        const cwd = str(args, "cwd");
        const timeoutMs = typeof args.timeout_ms === "number" ? args.timeout_ms : null;
        return await invoke("llama_tool_shell", {
          workspace,
          command,
          cwd: cwd || null,
          timeoutMs,
        });
      }
      default:
        return { ok: false, output: `herramienta no implementada: ${name}` };
    }
  } catch (error) {
    return { ok: false, output: error instanceof Error ? error.message : String(error) };
  }
}

/**
 * Acumula `delta.tool_calls` del stream.
 *
 * llama.cpp manda los `tool_calls` **troceados** (por índice: primero el nombre, luego
 * los `arguments` en varios deltas), así que no se puede leer la primera aparición.
 */
export function createToolCallAccumulator() {
  const calls = new Map<number, ChatToolCall>();

  return {
    push(chunk: { choices?: Array<{ delta?: { tool_calls?: ChatToolCall[] } }> }) {
      const deltas = chunk.choices?.[0]?.delta?.tool_calls;
      if (!deltas) return;
      for (const delta of deltas) {
        const index = typeof delta.index === "number" ? delta.index : calls.size;
        const current = calls.get(index) ?? {
          index,
          id: "",
          type: "function" as const,
          function: { name: "", arguments: "" },
        };
        calls.set(index, {
          index,
          id: delta.id || current.id || `call_${index}`,
          type: "function",
          function: {
            name: delta.function?.name || current.function.name,
            arguments: `${current.function.arguments}${delta.function?.arguments ?? ""}`,
          },
        });
      }
    },
    /** Llamadas completas ordenadas por índice (lista para ejecutar). */
    list(): ChatToolCall[] {
      return [...calls.values()]
        .filter((call) => call.function.name)
        .sort((a, b) => a.index - b.index);
    },
    count(): number {
      return [...calls.values()].filter((call) => call.function.name).length;
    },
    reset() {
      calls.clear();
    },
  };
}

export type ToolCallAccumulator = ReturnType<typeof createToolCallAccumulator>;

/** Texto corto de un resultado (lo que se ve en la tarjeta). */
export function toolResultText(outcome: ToolOutcome): string {
  return outcome.ok ? outcome.output : `Error: ${outcome.output}`;
}
