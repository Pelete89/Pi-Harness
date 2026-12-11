import { defineConfig } from "vitest/config";

/**
 * Tests de las funciones puras (M1 de `docs/plan-mejoras-proyecto.md`).
 *
 * Entorno `node` a propósito: los módulos probados (`diffView`, `highlight`,
 * `search`, `editDiff`, `attachmentsRefs`, `export`, `utils`) no tocan el DOM.
 * Los tests de UI (render del chat, streaming) quedan fuera por D-M1.1; cuando
 * se añadan, se pasarán a `environment: "jsdom"` con un project aparte.
 */
export default defineConfig({
  test: {
    environment: "node",
    include: ["src/**/*.test.ts"],
  },
});
