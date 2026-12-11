import { describe, expect, it } from "vitest";
import { MAX_DIFF_CHARS, addedLines, diffLines, parseEditArgs } from "./editDiff";

describe("parseEditArgs", () => {
  it("forma de Pi: {path, oldText, newText}", () => {
    expect(parseEditArgs({ path: "x.ts", oldText: "a", newText: "b" })).toEqual({
      path: "x.ts",
      segments: [{ oldText: "a", newText: "b" }],
    });
  });

  it("forma de opencode: {filePath, oldString, newString}", () => {
    expect(parseEditArgs({ filePath: "x.ts", oldString: "a", newString: "b" })).toEqual({
      path: "x.ts",
      segments: [{ oldText: "a", newText: "b" }],
    });
  });

  it("forma con edits[]: varios segmentos", () => {
    const parsed = parseEditArgs({
      path: "x.ts",
      edits: [
        { oldText: "a", newText: "b" },
        { oldText: "c", newText: "d" },
      ],
    });
    expect(parsed?.segments).toEqual([
      { oldText: "a", newText: "b" },
      { oldText: "c", newText: "d" },
    ]);
  });

  it("write sin oldText (content): segmento con oldText vacío", () => {
    expect(parseEditArgs({ path: "nuevo.ts", content: "todo" })).toEqual({
      path: "nuevo.ts",
      segments: [{ oldText: "", newText: "todo" }],
    });
  });

  it("sin newText → null (no hay diff que pintar)", () => {
    expect(parseEditArgs({ path: "x.ts", oldText: "a" })).toBeNull();
  });

  it("args que no son objeto → null", () => {
    expect(parseEditArgs(null)).toBeNull();
    expect(parseEditArgs("texto")).toBeNull();
    expect(parseEditArgs(undefined)).toBeNull();
  });

  it("path ausente → path null pero segments válidos", () => {
    expect(parseEditArgs({ oldText: "a", newText: "b" })?.path).toBeNull();
  });
});

describe("diffLines", () => {
  it("cambio simple: conserva contexto y marca del/add", () => {
    const rows = diffLines("a\nb\nc", "a\nB\nc");
    expect(rows).not.toBeNull();
    expect(rows!.some((r) => r.type === "del" && r.text === "b")).toBe(true);
    expect(rows!.some((r) => r.type === "add" && r.text === "B")).toBe(true);
    const ctx = rows!.flatMap((r) => (r.type === "ctx" ? [r.text] : []));
    expect(ctx).toContain("a");
    expect(ctx).toContain("c");
  });

  it("sin cambios → null (el componente pinta el pre plano)", () => {
    expect(diffLines("a\nb", "a\nb")).toBeNull();
  });

  it("supera el umbral de 20 KB por lado → null", () => {
    const big = "x".repeat(MAX_DIFF_CHARS + 1);
    expect(diffLines(big, "y")).toBeNull();
    expect(diffLines("x", big)).toBeNull();
  });

  it("numeración: del lleva oldNo, add lleva newNo", () => {
    const rows = diffLines("linea1\nlinea2", "linea1\nlinea2修改");
    const del = rows!.find((r) => r.type === "del");
    const add = rows!.find((r) => r.type === "add");
    if (del && del.type === "del") expect(del.oldNo).not.toBeNull();
    if (add && add.type === "add") expect(add.newNo).not.toBeNull();
  });

  it("muchas líneas de contexto sin cambio cercano generan huecos (gap)", () => {
    const oldText = Array.from({ length: 40 }, (_, i) => `l${i}`).join("\n");
    const newText = oldText.replace("l20", "L20");
    const rows = diffLines(oldText, newText)!;
    expect(rows.some((r) => r.type === "gap")).toBe(true);
  });
});

describe("addedLines", () => {
  it("archivo nuevo: todo add con numeración correlativa", () => {
    expect(addedLines("a\nb\nc")).toEqual([
      { type: "add", text: "a", oldNo: null, newNo: 1 },
      { type: "add", text: "b", oldNo: null, newNo: 2 },
      { type: "add", text: "c", oldNo: null, newNo: 3 },
    ]);
  });

  it("supera el umbral → null", () => {
    expect(addedLines("x".repeat(MAX_DIFF_CHARS + 1))).toBeNull();
  });
});
