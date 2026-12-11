import { describe, expect, it } from "vitest";
import { countOccurrences, findMatches, haystackOf, normalizeText } from "./search";
import type { UiMessage } from "../types";

const text = (id: string, body: Partial<Extract<UiMessage, { kind: "text" }>> = {}): UiMessage => ({
  kind: "text",
  id,
  role: "assistant",
  text: "",
  ...body,
});

describe("normalizeText", () => {
  it("quita acentos y mayúsculas", () => {
    expect(normalizeText("NiÑo")).toBe("nino");
    expect(normalizeText("ÁÉÍÓÚ")).toBe("aeiou");
  });

  it("texto sin diacríticos queda igual", () => {
    expect(normalizeText("hola")).toBe("hola");
  });
});

describe("haystackOf", () => {
  it("mensaje de texto: cuerpo + razonamiento", () => {
    const h = haystackOf(text("m1", { text: "hola", thinking: "pienso" }));
    expect(h).toContain("hola");
    expect(h).toContain("pienso");
  });

  it("herramienta: nombre + args + resultado", () => {
    const h = haystackOf({
      kind: "tool",
      id: "t1",
      toolId: "t1",
      name: "read",
      args: { path: "/tmp/x.ts" },
      status: "done",
      result: "contenido",
    });
    expect(h).toContain("read");
    expect(h).toContain("/tmp/x.ts");
    expect(h).toContain("contenido");
  });

  it("comando: comando + salida", () => {
    const h = haystackOf({
      kind: "command",
      id: "c1",
      command: "ls -la",
      status: "done",
      output: "total 0",
    });
    expect(h).toContain("ls -la");
    expect(h).toContain("total 0");
  });

  it("adjuntos: nombre y ruta son buscables", () => {
    const h = haystackOf(
      text("m2", {
        text: "mira",
        attachments: [{ kind: "file", name: "informe.pdf", path: "/docs/informe.pdf", size: 10 }],
      }),
    );
    expect(h).toContain("informe.pdf");
    expect(h).toContain("/docs/informe.pdf");
  });
});

describe("findMatches", () => {
  const thread: UiMessage[] = [
    text("a", { text: "El niño come" }),
    text("b", { text: "perro y gato" }),
    text("c", { text: "niña con mono" }),
  ];

  it("insensible a acentos: `nino` encuentra `niño`", () => {
    expect(findMatches(thread, "nino")).toEqual(["a"]);
  });

  it("insensible a mayúsculas", () => {
    expect(findMatches(thread, "NIÑA")).toEqual(["c"]);
  });

  it("query vacía → lista vacía", () => {
    expect(findMatches(thread, "")).toEqual([]);
    expect(findMatches(thread, "   ")).toEqual([]);
  });

  it("respeta el orden del hilo y devuelve varios ids", () => {
    expect(findMatches(thread, "o")).toEqual(["a", "b", "c"]);
  });

  it("sin coincidencia → vacía", () => {
    expect(findMatches(thread, "cebra")).toEqual([]);
  });
});

describe("countOccurrences", () => {
  it("cuenta todas las apariciones", () => {
    expect(countOccurrences("aba aba aba", "aba")).toBe(3);
  });

  it("insensible a mayúsculas", () => {
    expect(countOccurrences("Aba aba", "ABA")).toBe(2);
  });

  it("query vacía → 0", () => {
    expect(countOccurrences("texto", "")).toBe(0);
  });

  it("sin coincidencia → 0", () => {
    expect(countOccurrences("gato", "pez")).toBe(0);
  });
});
