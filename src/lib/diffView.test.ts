import { describe, expect, it } from "vitest";
import { diffTotals, parsePatch, statusLabel, statusTone, type DiffFile } from "./diffView";

describe("parsePatch", () => {
  it("clasifica cada línea por su primer carácter", () => {
    const lines = parsePatch("@@ -1,3 +1,3 @@\n+++ b/x.ts\n--- a/x.ts\n+añadido\n-borado\n contexto");
    expect(lines.map((l) => l.kind)).toEqual(["hunk", "meta", "meta", "add", "del", "ctx"]);
  });

  it("conserva el texto tal cual", () => {
    const [line] = parsePatch("+hola");
    expect(line).toEqual({ kind: "add", text: "+hola" });
  });

  it("un patch vacío produce una línea ctx vacía", () => {
    expect(parsePatch("")).toEqual([{ kind: "ctx", text: "" }]);
  });

  it("los hunk con contexto numérico siguen siendo hunk", () => {
    expect(parsePatch("@@ -10,7 +10,8 @@ función").map((l) => l.kind)).toEqual(["hunk"]);
  });
});

describe("diffTotals", () => {
  const file = (additions: number, deletions: number): DiffFile => ({
    file: "x",
    patch: "",
    additions,
    deletions,
    status: "M",
  });

  it("suma archivos, adiciones y borrados", () => {
    expect(diffTotals([file(3, 1), file(2, 2)])).toEqual({ files: 2, additions: 5, deletions: 3 });
  });

  it("lista vacía → ceros", () => {
    expect(diffTotals([])).toEqual({ files: 0, additions: 0, deletions: 0 });
  });
});

describe("statusLabel / statusTone", () => {
  it("etiqueta los estados de opencode y de git", () => {
    expect(statusLabel("added")).toBe("nuevo");
    expect(statusLabel("A")).toBe("nuevo");
    expect(statusLabel("modified")).toBe("modificado");
    expect(statusLabel("M")).toBe("modificado");
    expect(statusLabel("D")).toBe("borrado");
    expect(statusLabel("R")).toBe("renombrado");
    expect(statusLabel("?")).toBe("sin seguir");
  });

  it("un estado desconocido se muestra tal cual", () => {
    expect(statusLabel("Xr")).toBe("Xr");
  });

  it("el tono agrupa verde (nuevo/sin seguir), rojo (borrado) y ámbar (resto)", () => {
    expect(statusTone("added")).toBe("text-emerald-500");
    expect(statusTone("?")).toBe("text-emerald-500");
    expect(statusTone("D")).toBe("text-red-400");
    expect(statusTone("M")).toBe("text-amber-400");
    expect(statusTone("modified")).toBe("text-amber-400");
  });
});
