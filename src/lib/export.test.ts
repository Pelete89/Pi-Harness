import { describe, expect, it, vi } from "vitest";
import { exportJson, exportMarkdown, suggestedFileName } from "./export";
import type { UiMessage } from "../types";

// Fechas deterministas: `exportMarkdown` usa `fullDate`/`hhmm` de `../utils`, que
// dependen de la zona horaria del equipo. Se fijan para que el snapshot no varíe
// entre máquinas (D-M1.2 del plan M1).
vi.mock("../utils", () => ({
  fullDate: () => "1/1/2026, 12:00",
  hhmm: () => "12:00",
}));

const thread: UiMessage[] = [
  { kind: "text", id: "m1", role: "user", text: "hola" },
  {
    kind: "text",
    id: "m2",
    role: "assistant",
    text: "Hola, ¿en qué ayudo?",
    thinking: "el usuario saluda",
  },
  {
    kind: "tool",
    id: "t1",
    toolId: "t1",
    name: "read",
    args: { path: "/tmp/x.ts" },
    status: "done",
    result: "contenido",
    durationMs: 12,
  },
  { kind: "command", id: "c1", command: "ls", status: "done", output: "total 0", exitCode: 0 },
];

const meta = { model: "anthropic/claude", cwd: "/tmp/proy", sessionId: "ses_1", exportedAt: 0 };

describe("exportMarkdown", () => {
  it("snapshot de un hilo mixto (D-M1.2: estricto a propósito)", () => {
    expect(exportMarkdown(thread, meta)).toMatchSnapshot();
  });

  it("cabeceras de operador y de modelo", () => {
    const md = exportMarkdown(thread, meta);
    expect(md).toContain("## OPERADOR");
    expect(md).toContain("## PI");
    expect(md).toContain("# PI // HARNESS — conversación");
  });

  it("el razonamiento va plegado en <details>", () => {
    const md = exportMarkdown(thread, meta);
    expect(md).toContain("<details>");
    expect(md).toContain("Razonamiento");
    expect(md).toContain("el usuario saluda");
  });

  it("herramienta y comando con su secciona", () => {
    const md = exportMarkdown(thread, meta);
    expect(md).toContain("### 🔧 read ✓");
    expect(md).toContain("### 🖥️ shell — exit 0");
  });

  it("los adjuntos se exportan como notas, nunca el base64", () => {
    const conAdjuntos: UiMessage[] = [
      {
        kind: "text",
        id: "m3",
        role: "user",
        text: "mira",
        attachments: [
          { kind: "image", name: "a.png", mime: "image/png", dataUrl: "data:image/png;base64,VELADABA64LARGA" },
          { kind: "file", name: "b.txt", path: "/docs/b.txt", size: 10 },
        ],
      },
    ];
    const md = exportMarkdown(conAdjuntos, meta);
    expect(md).toContain("- Imagen adjunta: a.png");
    expect(md).toContain("- Adjunto: /docs/b.txt");
    expect(md).not.toContain("VELADABA64LARGA");
  });

  it("una valla de código alarga las comas si el contenido ya las trae", () => {
    const conBackticks: UiMessage[] = [
      {
        kind: "tool",
        id: "t2",
        toolId: "t2",
        name: "read",
        args: null,
        status: "done",
        result: "texto con ``` dentro",
      },
    ];
    expect(exportMarkdown(conBackticks, meta)).toContain("````");
  });
});

describe("exportJson", () => {
  it("metadatos + mensajes sin recortar", () => {
    const parsed = JSON.parse(exportJson(thread, meta));
    expect(parsed.meta.app).toBe("PI // HARNESS");
    expect(parsed.meta.model).toBe("anthropic/claude");
    expect(parsed.meta.messageCount).toBe(thread.length);
    expect(parsed.messages).toHaveLength(thread.length);
  });

  it("exportedAt en ISO (determinista)", () => {
    const parsed = JSON.parse(exportJson(thread, { ...meta, exportedAt: 0 }));
    expect(parsed.meta.exportedAt).toBe(new Date(0).toISOString());
  });
});

describe("suggestedFileName", () => {
  it("pi-harness-AAAAMMDD-HHmm.<ext>", () => {
    expect(suggestedFileName("md", 0)).toMatch(/^pi-harness-\d{8}-\d{4}\.md$/);
    expect(suggestedFileName("json", 0)).toMatch(/^pi-harness-\d{8}-\d{4}\.json$/);
  });
});
