import type { UiCommandMessage, UiMessage, UiTextMessage, UiToolMessage } from "../types";
import { fullDate, hhmm } from "../utils";
import { splitRefLine } from "./attachments";

/** Datos de contexto que acompañan a cualquier export. */
export interface ExportMeta {
  /** Modelo activo (`provider/id` o solo `id`). */
  model: string | null;
  /** Id de la sesión de Pi. */
  sessionId?: string | null;
  /** Directorio de trabajo del proyecto. */
  cwd: string;
  /** Epoca (ms) del momento del export; por defecto ahora. */
  exportedAt?: number;
}

/** Valla de código segura: alarga las tildes si el contenido ya las contiene. */
function fence(contents: string, lang = ""): string {
  let ticks = "```";
  while (contents.includes(ticks)) ticks += "`";
  return `${ticks}${lang}\n${contents.replace(/\s+$/, "")}\n${ticks}`;
}

function stamp(at?: number): string {
  return at != null ? ` · ${hhmm(at)}` : "";
}

function duration(ms?: number): string {
  if (ms == null) return "";
  return ms < 1000 ? ` · ${ms} ms` : ` · ${(ms / 1000).toFixed(1)} s`;
}

function textSection(m: UiTextMessage): string {
  const parts: string[] = [
    `## ${m.role === "user" ? "OPERADOR" : "PI"}${stamp(m.at)}`,
    "",
  ];
  if (m.thinking?.trim()) {
    const chars = m.thinking.trim().length;
    parts.push(
      "<details>",
      `<summary>Razonamiento (${chars.toLocaleString("es-ES")} car.)</summary>`,
      "",
      m.thinking.trim(),
      "",
      "</details>",
      "",
    );
  }
  const body = m.attachments?.length ? splitRefLine(m.text).body || m.text : m.text;
  parts.push(body.trim() || "_(sin texto)_");
  // Adjuntos como notas: nunca el base64 de una imagen en el Markdown.
  if (m.attachments?.length) {
    parts.push("", "Adjuntos:");
    for (const a of m.attachments) {
      parts.push(
        a.kind === "image"
          ? `- Imagen adjunta: ${a.name}${a.skipped ? " (no cargada)" : ""}`
          : `- Adjunto: ${a.path}`,
      );
    }
  }
  return parts.join("\n");
}

function commandSection(m: UiCommandMessage): string {
  const tag = m.cancelled ? "cancelado" : m.status === "error" ? "error" : `exit ${m.exitCode ?? "?"}`;
  const parts: string[] = [`### 🖥️ shell — ${tag}`, ""];
  if (m.command.trim()) {
    parts.push(fence(m.command, "bash"), "");
  }
  if (m.output?.trim()) {
    if (m.truncated) {
      parts.push("_Salida recortada por el harness._", "");
    }
    parts.push(fence(m.output, "text"));
  } else {
    parts.push(m.status === "running" ? "_(en ejecución)_" : "_(sin salida)_");
  }
  return parts.join("\n");
}

function toolSection(m: UiToolMessage): string {
  const ok = m.status === "error" ? "✗ error" : "✓";
  const parts: string[] = [`### 🔧 ${m.name} ${ok}${duration(m.durationMs)}`, ""];
  const args = m.args == null ? "" : JSON.stringify(m.args, null, 2);
  if (args && args !== "{}") {
    parts.push(fence(args, "json"), "");
  }
  if (m.result?.trim()) {
    if (m.resultTruncated) {
      parts.push("_Resultado recortado por el harness (6 000 caracteres)._", "");
    }
    parts.push(fence(m.result, "text"));
  } else {
    parts.push(m.status === "running" ? "_(en ejecución)_" : "_(sin resultado)_");
  }
  return parts.join("\n");
}

/**
 * Serializa el hilo actual a Markdown fiel: conserva el texto tal cual (ya es
 * Markdown), el razonamiento plegado en `<details>` y las herramientas con sus
 * argumentos y su resultado.
 */
export function exportMarkdown(messages: UiMessage[], meta: ExportMeta): string {
  const at = meta.exportedAt ?? Date.now();
  const head = `# PI // HARNESS — conversación

- **Modelo:** ${meta.model ?? "—"}
- **Proyecto:** ${meta.cwd}
${meta.sessionId ? `- **Sesión:** ${meta.sessionId}\n` : ""}- **Exportado:** ${fullDate(at)}
- **Mensajes:** ${messages.length}
- **Herramientas:** ${messages.filter((m) => m.kind === "tool").length}
- **Comandos:** ${messages.filter((m) => m.kind === "command").length}

---
`;
  const body = messages
    .map((m) =>
      m.kind === "tool" ? toolSection(m) : m.kind === "command" ? commandSection(m) : textSection(m),
    )
    .join("\n\n---\n\n");
  return `${head}\n${body}\n`;
}

/** Export completo en JSON: metadatos + los mensajes de la UI sin recortar. */
export function exportJson(messages: UiMessage[], meta: ExportMeta): string {
  return JSON.stringify(
    {
      meta: {
        app: "PI // HARNESS",
        model: meta.model,
        sessionId: meta.sessionId ?? null,
        cwd: meta.cwd,
        exportedAt: new Date(meta.exportedAt ?? Date.now()).toISOString(),
        messageCount: messages.length,
      },
      messages,
    },
    null,
    2,
  );
}

/** Nombre de fichero sugerido: `pi-harness-AAAAMMDD-HHmm.md`. */
export function suggestedFileName(ext: "md" | "json", at = Date.now()): string {
  const d = new Date(at);
  const p = (n: number) => String(n).padStart(2, "0");
  const day = `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}`;
  return `pi-harness-${day}-${p(d.getHours())}${p(d.getMinutes())}.${ext}`;
}
