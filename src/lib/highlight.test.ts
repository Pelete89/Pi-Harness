import { describe, expect, it } from "vitest";
import { findRanges, splitParts } from "./highlight";

describe("findRanges", () => {
  it("encuentra una coincidencia simple", () => {
    expect(findRanges("hola mundo", "mundo")).toEqual([{ start: 5, end: 10 }]);
  });

  it("`nino` marca `niño` (sin diacríticos, mapa de índices al original)", () => {
    expect(findRanges("el niño come", "nino")).toEqual([{ start: 3, end: 7 }]);
  });

  it("la query también puede llevar acentos", () => {
    expect(findRanges("el niño come", "níño")).toEqual([{ start: 3, end: 7 }]);
  });

  it("todas las apariciones, en orden", () => {
    expect(findRanges("aba aba aba", "aba")).toEqual([
      { start: 0, end: 3 },
      { start: 4, end: 7 },
      { start: 8, end: 11 },
    ]);
  });

  it("insensible a mayúsculas", () => {
    expect(findRanges("Hola HOLa hola", "hola")).toHaveLength(3);
  });

  it("query vacía → sin rangos", () => {
    expect(findRanges("texto", "")).toEqual([]);
    expect(findRanges("texto", "   ")).toEqual([]);
  });

  it("texto vacío → sin rangos", () => {
    expect(findRanges("", "x")).toEqual([]);
  });

  it("sin coincidencia → lista vacía", () => {
    expect(findRanges("gato perro", "pez")).toEqual([]);
  });

  it("coincidencia al principio y al final", () => {
    expect(findRanges("abcabc", "abc")).toEqual([
      { start: 0, end: 3 },
      { start: 3, end: 6 },
    ]);
  });
});

describe("splitParts", () => {
  it("sin coincidencias → un único tramo sin marcar", () => {
    expect(splitParts("solo texto", "nada")).toEqual([{ text: "solo texto", hit: false }]);
  });

  it("intercala tramos normales y coincidentes", () => {
    expect(splitParts("el niño come", "nino")).toEqual([
      { text: "el ", hit: false },
      { text: "niño", hit: true },
      { text: " come", hit: false },
    ]);
  });

  it("la unión de las partes reconstruye el texto original", () => {
    const text = "añu ño niñerías";
    const parts = splitParts(text, "nino");
    expect(parts.map((p) => p.text).join("")).toBe(text);
  });

  it("query vacía → texto intacto", () => {
    expect(splitParts("texto", "")).toEqual([{ text: "texto", hit: false }]);
  });
});
