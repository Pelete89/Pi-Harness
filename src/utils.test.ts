import { afterEach, describe, expect, it, vi } from "vitest";
import {
  copyToClipboard,
  firstLine,
  fmtCostPerMillion,
  fmtSessionCost,
  shortPath,
  timeAgo,
  toolSummary,
  totalCost,
} from "./utils";

describe("shortPath", () => {
  it("abrevia el home a ~", () => {
    expect(shortPath("/home/pelete/x", "/home/pelete")).toBe("~/x");
  });

  it("el home exacto → ~", () => {
    expect(shortPath("/home/pelete", "/home/pelete")).toBe("~");
  });

  it("sin home devuelve la ruta tal cual", () => {
    expect(shortPath("/home/pelete/x", null)).toBe("/home/pelete/x");
  });

  it("ruta fuera del home se deja intacta", () => {
    expect(shortPath("/etc/hosts", "/home/pelete")).toBe("/etc/hosts");
  });
});

describe("firstLine", () => {
  it("primera línea de un texto multilínea", () => {
    expect(firstLine("hola\nadiós")).toBe("hola");
  });

  it("texto vacío → cadena vacía", () => {
    expect(firstLine("")).toBe("");
  });
});

describe("toolSummary", () => {
  it("bash: el comando (recortado) o «comando»", () => {
    expect(toolSummary("bash", { command: "ls -la" })).toBe("ls -la");
    expect(toolSummary("bash", { command: "" })).toBe("comando");
    expect(toolSummary("bash", { command: "x".repeat(200) })).toHaveLength(120);
  });

  it("read/write/edit: la ruta o «archivo»", () => {
    expect(toolSummary("read", { path: "/x.ts" })).toBe("/x.ts");
    expect(toolSummary("write", {})).toBe("archivo");
  });

  it("grep/find: patrón + ruta", () => {
    expect(toolSummary("grep", { pattern: "foo", path: "/x" })).toBe("foo  /x");
    expect(toolSummary("find", { pattern: "bar" })).toBe("bar");
  });

  it("ls: ruta o «.»", () => {
    expect(toolSummary("ls", { path: "/x" })).toBe("/x");
    expect(toolSummary("ls", {})).toBe(".");
  });

  it("herramienta desconocida: JSON recortado", () => {
    expect(toolSummary("custom", { a: 1 })).toBe('{"a":1}');
  });

  it("args null → objeto vacío", () => {
    expect(toolSummary("read", null)).toBe("archivo");
  });
});

describe("fmtCostPerMillion", () => {
  it("0 → guion; céntimos → 4 decimales; resto → 2", () => {
    expect(fmtCostPerMillion(0)).toBe("—");
    expect(fmtCostPerMillion(0.005)).toBe("$0.0050");
    expect(fmtCostPerMillion(15)).toBe("$15.00");
  });

  it("miles con separador de millares", () => {
    expect(fmtCostPerMillion(1500)).toBe("$1,500.00");
  });
});

describe("totalCost / fmtSessionCost", () => {
  it("suma input + output y la caché cuando es > 0", () => {
    expect(totalCost({ input: 1, output: 2 })).toBe(3);
    expect(totalCost({ input: 1, output: 2, cacheRead: 4 })).toBe(7);
    expect(totalCost({ input: 1, output: 2, cacheRead: 4, cacheWrite: 5 })).toBe(12);
    expect(totalCost({ input: 1, output: 2, cacheRead: 0 })).toBe(3);
  });

  it("gasto de sesión con la precisión útil", () => {
    expect(fmtSessionCost(0)).toBe("$0");
    expect(fmtSessionCost(0.005)).toBe("$0.0050");
    expect(fmtSessionCost(0.5)).toBe("$0.500");
    expect(fmtSessionCost(1.5)).toBe("$1.50");
  });
});

describe("timeAgo", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("ahora / minutos / horas / días", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T12:00:00Z"));
    expect(timeAgo("2026-01-01T12:00:30Z")).toBe("ahora");
    expect(timeAgo("2026-01-01T11:55:00Z")).toBe("5m");
    expect(timeAgo("2026-01-01T10:00:00Z")).toBe("2h");
    expect(timeAgo("2025-12-29T12:00:00Z")).toBe("3d");
  });

  it("fecha futura → «ahora» (no hay negativos)", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T12:00:00Z"));
    expect(timeAgo("2026-01-01T13:00:00Z")).toBe("ahora");
  });
});

describe("copyToClipboard", () => {
  it("devuelve false sin DOM (el fallback real necesita jsdom, fase UI posterior)", async () => {
    // En entorno node no hay `document`: el intento de fallback lanza y se
    // captura, devolviendo false. La copia real se verifica a mano (WebKitGTK
    // exige gesto de usuario — ver AGENTS.md NOTES).
    await expect(copyToClipboard("texto")).resolves.toBe(false);
  });
});
