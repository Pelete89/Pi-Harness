# Plan: mejoras de madurez del proyecto (sin implementar)

**Estado:** M1 **implementado el 2026-12-11** (suite de tests de frontend; ver §3); M2–M5 siguen propuestos sin implementar
**Fecha:** 2026-11-12
**Origen:** revisión general del repo (`AGENTS.md` al día 2026-11-12, `README.md`, historial de git y estructura de `src/`).
**Ámbito transversal:** `docs/`, `package.json`, `.github/workflows/`, `src/`, `src-tauri/`.

---

## 1. Diagnóstico

El proyecto es funcional, estable y está bien documentado internamente (`AGENTS.md` va al día). Pero tiene cuatro puntos de fricción que hoy no bloquean nada y que con el tiempo encarecen cada cambio:

| # | Problema | Impacto medible / observable | Riesgo si se deja crecer |
|---|----------|-------------------------------|--------------------------|
| M1 | **Sin suite de tests** (0 pruebas) | La verificación es manual: `npm run build` + `cargo check` + arrancar `tauri-dev` + inspeccionar log. Cada release se valida a mano. | Regresiones silenciosas en utilidades puras (`diffView`, `highlight`, `search`) que hoy nadie protege. |
| M2 | **README desactualizado** respecto a lo implementado | El README no menciona: panel de archivos F1–F3, PTY de Pi, historial de commits en el panel de cambios, cabecera compartida, ficha redimensionable, conmutador pi/opencode. `AGENTS.md` sí está al día (2026-11-12). | Quien llegue por GitHub lee una versión que no existe. El README se distribuye con cada release. |
| M3 | **Sin linter ni formatter** configurado | Dos mantenedores, estilo sin reglas explícitas más allá de "mantener el existente". No hay detección de imports rotos, variables muertas o inconsistencias de estilo. | Deriva incremental de estilo y bugs sutiles que `tsc` no captura (ej. `any` implícito, destructuración insegura). |
| M4 | **Build de CI solo manual** (`workflow_dispatch`) | El workflow compila en Ubuntu y macOS, pero nadie lo activa automáticamente. Con dos plataformas y releases bisagra (crea una máquina, adjunta la otra), una rotura puede pasar meses sin detectarse. | Una PR rompe el build de una plataforma y se integra igual hasta el siguiente release manual. |
| M5 | **Duplicación Pi ↔ opencode** (`src/opencode/` duplica `App`, `Sidebar`, `Composer`, `Dialogos`, `lib/*`) | Cada cambio de UI compartida hay que aplicarlo en dos sitios. Hoy son ~6 componentes duplicados + librería propia. | Desincronización gradual de layouts y comportamientos entre motores (ya ocurrió con la columna `READ_COLUMN` antes de unificar el header). |

### Restricciones que condicionan el diseño

1. **Sin dependencias pesadas innecesarias.** El proyecto es minimalista: cada librería nueva debe justificarse con un caso concreto.
2. **No romper el flujo de build existente.** Los scripts (`linux-build.sh`, `macos-build.sh`, `release.sh`) son la fuente de verdad para las releases.
3. **Mantener el estilo del proyecto:** componentes funcionales + hooks, estado en `App.tsx`, UI dark-only, comentarios y UI en español, nombres de símbolos en inglés.
4. **Los dos motores siguen caminos distintos** (stdio vs SSE). Cualquier refactor que una código debe respetar esa independencia hasta que opencode estabilice una capa intermedia.

---

## 2. Principios

1. **Prioridad por daño potencial, no por esfuerzo.** M1 (tests) y M2 (README) protegen la inversión existente; van primero.
2. **Herramientas ligeras y de bajo mantenimiento.** Biome o eslint+prettier, no frameworks pesados.
3. **Automatizar lo repetitivo, no lo crítico.** El build completo sigue siendo manual; solo se automatiza el chequeo rápido que detecta roturas obvias.
4. **Todo cambio debe tener una vía de verificación** (test, build o captura visual) antes de considerarse cerrado.
5. **Sin cambios funcionales aquí.** Este plan es infraestructura y documentación; no toca la lógica del chat, el sidecar ni el protocolo.

---

## 3. Mejora M1 — Suite de tests

> **Estado M1 (2026-12-11): implementado** — F0 (Vitest + config + scripts `test`/`test:watch`), P1 (`diffView`, `highlight`, `search`) y P2 (`export` con snapshot, `utils`), además de `editDiff` y `attachmentsRefs` (de la descripción de F3 en `docs/pendientes.md`). **99 casos**, `npm test` en limpio y `npm run build`/`tsc` sin cambios. Quedan fuera: **M1-P3** (ampliar los tests de `git.rs`, Rust) y **M1-Fin** (integración en CI = M4/F6). Los tests de UI siguen excluidos por **D-M1.1**.

### 3.1 Objetivo

Proteger las funciones puras (sin DOM, sin Tauri) con tests unitarios rápidos que corran en CI y en `npm test` local.

### 3.2 Alcance por prioridad

| Prioridad | Módulo | Razón |
|-----------|--------|-------|
| P1 | `src/lib/diffView.ts` | Parser de patch coloreado; lógica pura con casos frontera (recorte en frontera de archivo, NUL para renombrados). Ya tiene tests embebidos los parsers de Rust; replicar aquí da cobertura al lado que el usuario ve. |
| P1 | `src/lib/highlight.ts` | `findRanges`/`splitParts` con mapa de índices original (`nino` → `niño`). Lógica frágil, sin tests hoy. |
| P1 | `src/lib/search.ts` | Índice y coincidencias; sensible a diacríticos y mayúsculas. Fácil de probar con inputs fijos. |
| P2 | `src/lib/export.ts` | `exportMarkdown`/`exportJson`; generar salida y compararla con snapshots es directo. |
| P2 | `src/utils.ts` | `shortPath`, `hhmm`, `fullDate`, `toolSummary`, `copyToClipboard` (esta última solo el path de fallback, no el clipboard real). |
| P3 | `src-tauri/src/git.rs` | Los parsers ya tienen tests; ampliar los casos frontera (rutas con espacios, renombrados, árbol vacío). |

### 3.3 Diseño técnico

- **Herramienta:** `vitest` (mismo motor que Vite 7, plugin React incluido).
- **Dependencias:** `vitest`, `@vitejs/plugin-vitest` (ambas devDependency, versión compatible con Vite 7).
- **Scripts nuevos en `package.json`:**
  - `"test": "vitest run"` — ejecución rápida sin watch.
  - `"test:watch": "vitest"` — modo interactivo.
- **Configuración:** `vitest.config.ts` en raíz, apuntando a `environment: 'jsdom'` solo para los tests de UI (fase posterior). Los tests P1–P2 corren sin entorno (modo node).
- **Integración con build:** el workflow de CI (`build.yml`) ejecuta `npm test` antes de `tauri build`.

### 3.4 Fases de implementación

| Fase | Qué | Entregable |
|------|-----|------------|
| M1-F0 | Instalar vitest + config base. | `vitest.config.ts`, script `test`, tests de `"true === true"` en `src/lib/diffView.test.ts` (sanity). |
| M1-P1 | Tests de `diffView.ts`, `highlight.ts`, `search.ts`. | Cobertura P1 con al menos 8 casos cada uno. |
| M1-P2 | Tests de `export.ts`, `utils.ts`. | `exportMarkdown` con snapshot + `shortPath` con rutas reales. |
| M1-P3 | Ampliar tests de `git.rs` (Rust). | Casos frontera: renombrados, UTF-8, árbol vacío. |
| M1-Fin | Integrar en CI (ver M4). | El workflow corre `npm test`. |

### 3.5 Decisiones (D)

- **D-M1.1:** No automatizar tests de UI (render del chat, streaming). Quedan en QA manual con el fixture `chat-casos.md`. Coste/riesgo alto, beneficio marginal frente a la inversión.
- **D-M1.2:** Los tests de `export.ts` usan snapshots (`vitest` snapshot). Si alguien cambia el formato del Markdown exportado, el test falla y obliga a revisar — intencionalmente estricto.

---

## 4. Mejora M2 — Armonización README ↔ AGENTS.md

> **Estado M2 (2026-12-11): hecho lo esencial (= F4).** El README ya había quedado casi al día en actualizaciones posteriores (4 motores, updater, política de releases); se pulieron las inconsistencias que quedaban (typo «often», comentario de `lib/engine.ts`, árbol de Estructura con `llama/`/`mlx/`). Quedan opcionales **M2-F2** (checklist `--check-readme` en `release.sh`) y **M2-F3** (convención README↔AGENTS), que son tooling/proceso, no armonización en sí.

### 4.1 Objetivo

Evitar que el README (cara pública, se distribuye con cada release) se desvíe de la realidad del software. `AGENTS.md` es interno y va al día; el README lleva funciones implementadas sin mencionar desde 0.3.0.

### 4.2 Diagnóstico del desfase actual

Funciones **ya implementadas** pero ausentes en el README:

| Función | Estado real | Referencia |
|---------|-------------|------------|
| Panel de archivos (F1–F3) | Implementado (CodeMirror, Ctrl+⌘+S, Ctrl+⌘+P, conflictos) | `docs/plan-file-viewer.md`, `AGENTS.md` 2026-11-12 |
| Terminal PTY en Pi | Implementada (Rust, xterm, job control) | `AGENTS.md` §Terminal PTY |
| Historial de commits en panel de cambios | Implementado (`git_log`/`git_show`, últimos 50) | commit `2b8035f` |
| Cabecera compartida `SessionHeader` | Implementada (archivos/cambios/terminal) | `docs/plan-unificar-cabecera.md` |
| Ficha de sesión redimensionable | Implementada (drawer flotante 26rem, persistido) | `AGENTS.md` §Ficha |
| Conmutador pi/opencode en caliente | Implementado (`EngineSwitch`, `React.lazy`) | `AGENTS.md` §Segundo motor |

### 4.3 Opciones

| Opción | Pros | Contras | Recomendación |
|--------|------|---------|---------------|
| **A — Actualizar el README a mano** | Inmediato, sin dependencias | Se vuelve a desactualizar en el próximo release | ✅ **Implementar** (es la base; si no se hace nada, la opción A es obligatoria) |
| B — Generar README desde `AGENTS.md` | Siempre consistente | Acopla dos docs que cumplen fines distintos (público vs interno); `AGENTS.md` tiene notas de build que no van al README | Descartar por acoplamiento |
| C — Checklist en `release.sh` | Obliga a revisar antes de soltar | Solo captura el momento del release; no ayuda durante el desarrollo | ✅ **Complementaria**: añadir un paso opcional `--check-readme` que liste funciones implementadas vs mencionadas |

### 4.4 Fases de implementación

| Fase | Qué | Entregable |
|------|-----|------------|
| M2-F1 | Actualizar el README con las 6 funciones ausentes (tabla "Estado actual" + sección de arquitectura actualizada). | README coherente con `AGENTS.md`. |
| M2-F2 | Añadir checklist `--check-readme` a `release.sh` (opcional, sin bloqueo). | El script lista diferencias y avisa. |
| M2-F3 | Fijar convención: las notas de versión de `AGENTS.md` se reflejan en el README **antes** del commit de release. | Regla documentada en `AGENTS.md`. |

### 4.5 Decisiones (D)

- **D-M2.1:** El README mantiene su tono público (sin detalles de build/CI). Lo específico de compilación se queda en `AGENTS.md`.
- **D-M2.2:** Se añade una sección "Estado actual" al README con un enlace a `docs/` para quien quiera detalle técnico.

---

## 5. Mejora M3 — Linter + Formatter

> **Estado M3 (2026-12-11): hecho lo esencial (= F5), con dos desvíos por la realidad del repo.**
>
> **Herramienta:** Biome `^1.9.4` (la recomendación de §5.2), **no** ESLint+Prettier.
> **M3-F0** ✅ `biome.json` + scripts `lint`/`format`. **M3-F2** ✅ el `build` pasa antes por `npm run lint`.
>
> - **Desvío 1 — reglas.** El `recommended` completo disparaba **176 errores** sobre el repo existente
>   (107 a11y, 44 `useExhaustiveDependencies`, 27 `noCommentText` —con **falsos positivos** en texto
>   renderizado como `<span> // </span>`—, 15 `noArrayIndexKey`, 11 `noNonNullAssertion`, …). Se dejó
>   **on** lo de alto valor (`noExplicitAny`=error, `noUnusedVariables`/`noUnusedImports`=warn) y el
>   resto quedó **off documentado como deuda**: arreglar a11y/hooks-deps es un repaso aparte, no
>   «montar el linter». `npm run lint` pasa **en limpio** (0 errores).
> - **Desvío 2 — formateo (M3-F1 aplazado).** El barrido `biome format --write` tocaría **~110 de 121
>   ficheros** (el repo está formateado a mano; 2584 líneas >80 col). Se **aplazó** el reenvolver
>   masivo; el formatter queda configurado (lineWidth 80) para el código nuevo. El único fix aplicado
>   fue el seguro: `parseFloat`→`Number.parseFloat` (1 línea en `Dropdown.tsx`).
>
> **M3-F3** (integración en CI) es **F6/M4**, aparte.

### 5.1 Objetivo

Capturar obvios (imports rotos, variables sin usar, `any` implícito) y unificar el estilo sin fricción humana. Dos mantenedores → las reglas evitan que diverjan.

### 5.2 Elección de herramienta

| Criterio | Biome | eslint + prettier |
|----------|-------|-------------------|
| Velocidad | Nativo (Rust), instantáneo | Node, más lento con projects grandes |
| Config | Un solo `biome.json` | Múltiples plugins (10+ deps) |
| Reglas TS | Incluye las de `@typescript-eslint` | Requiere plugin por separado |
| Integración con CI | `biome check --write` en un paso | Varias acciones |

**Recomendación: Biome.** Menor deuda de mantenimiento, una sola dependencia, y el proyecto ya usa TypeScript strict + esbuild (Biome compila/checka rápido sin typecheck completo).

### 5.3 Configuración propuesta

- **Dependencias (dev):** `@biomejs/biome` (^1.x).
- **Scripts en `package.json`:**
  - `"lint": "biome check src/"` — solo advertencias, no frena el build.
  - `"format": "biome format --write src/"` — formatea todo el frontend (excluye `src/backend/` y `pi-bridge/`, que genera el sidecar).
- **Reglas mínimas (`biome.json`):**
  - `recommended` (por defecto).
  - `noExplicitAny: "error"`.
  - `useImportExtensions: "error"` (coherencia con `.ts`/`.tsx`).
  - `noUnusedVariables: "warn"`.
- **Exclusiones:** `src/backend/`, `pi-bridge/`, `scripts/`, `docs/`.

### 5.4 Fases de implementación

| Fase | Qué | Entregable |
|------|-----|------------|
| M3-F0 | Instalar Biome + `biome.json` con reglas base. | `npm run lint` pasa en limpio (o con warnings conocidos). |
| M3-F1 | Ejecutar `biome format --write src/` una vez. | Estilo unificado; commit aparte (`chore: format with biome`). |
| M3-F2 | Añadir `lint` al script `build` (como paso previo a `tsc`). | `npm run build` = lint + tsc + vite. |
| M3-F3 | Integrar en CI (ver M4). | `biome check --write --unsafe` falla si hay errores. |

### 5.5 Decisiones (D)

- **D-M3.1:** No forzar typecheck con Biome (`biome ci` no sustituye a `tsc --noEmit`). Se mantiene `tsc` como verificador de tipos; Biome se queda en estilo + obvios.
- **D-M3.2:** El formateo es automático (`--write`) y no requiere revisión. El lint sí es revisado: los warnings (`noUnusedVariables`) se van limpiando por fases, no de golpe.

---

## 6. Mejora M4 — Build automático en PR (check ligero)

### 6.1 Objetivo

Detectar roturas de build **antes** de que se integren las PRs, sin disparar el coste del build completo (que incluye bajar Node y opencode, compilar Rust y generar bundles).

### 6.2 Qué automatizar vs qué dejar manual

| Acción | Automático en PR | Manual (release) |
|--------|------------------|------------------|
| `npm run build-sidecar` | ✅ | ✅ (ya existe) |
| `npx tsc --noEmit` | ✅ | ✅ |
| `biome check` (M3) | ✅ | — |
| `npm test` (M1) | ✅ | ✅ |
| `tauri build` (Rust + bundles) | ❌ (cuesta ~minutos, baja binarios) | ✅ (solo en release) |
| `scripts/linux-build.sh` / `macos-build.sh` | ❌ | ✅ |

### 6.3 Diseño del workflow

- **Nuevo archivo:** `.github/workflows/pr-check.yml` (disparador: `push` a `main`, `pull_request_target`).
- **Estrategia de dos runners** (sin coste extra de macOS):
  - `ubuntu-latest`: `build-sidecar` + `tsc --noEmit` + `biome check` + `vitest run`.
  - `macos-latest`: solo `build-sidecar` + `tsc --noEmit` (verifica que el frontend compila en macOS; Rust y los binarios se dejan al release).
- **Cache de dependencias:** `actions/cache@v4` con `node_modules` y `.cargo/registry` para que el check pese ~30–60 s, no minutos.
- **Sin bajar binarios:** el workflow usa un flag `CI_CHECK=1` (nuevo en `scripts/stage-sidecar.mjs`) que omite la descarga de Node/opencode si ya existen en caché.

### 6.4 Fases de implementación

| Fase | Qué | Entregable |
|------|-----|------------|
| M4-F0 | Crear `pr-check.yml` con solo Ubuntu (sidecar + tsc + test). | PRs validadas en Linux en ~1 min. |
| M4-F1 | Añadir runner macOS (sidecar + tsc). | Cobertura cruzada sin coste de binarios. |
| M4-F2 | Integrar M3 (biome) y M1 (vitest). | Check completo. |
| M4-F3 | Documentar en `AGENTS.md` qué activa el workflow y qué no. | Sección "CI en PRs". |

### 6.5 Decisiones (D)

- **D-M4.1:** El build completo (`tauri build`, `.deb`/`.AppImage`/`.dmg`) sigue siendo manual. Solo se automatiza la capa frontend + sidecar, que es donde ocurren hoy la mayoría de los errores (TypeScript, Vite, sidecar).
- **D-M4.2:** Se mantiene el workflow existente (`build.yml`) para releases; `pr-check.yml` es complementario, no lo sustituye.

---

## 7. Mejora M5 — Revisión de duplicación opencode (medio plazo)

### 7.1 Objetivo

Reducir la deriva gradual entre los dos motores sin romper su independencia actual. **No es un cambio urgente**: los dos motores tienen protocolos distintos y la duplicación es una decisión válida hoy. Se planifica para cuando opencode estabilice una capa intermedia.

### 7.2 Estado actual

`src/opencode/` duplica: `App.tsx`, `Sidebar.tsx`, `Composer.tsx`, `PermissionDialog.tsx`, `FormDialog.tsx` y `lib/*` (api, eventos, adapters). Comparte sin tocar: `Markdown`, `CodeBlock`, `Thinking`, `ToolCard`, `Chat`, `Dropdown`, `SearchBar`, `Highlighted`, `export`, `search`, `highlight`, `theme`, `prefs`.

### 7.3 Opciones futuras (sin implementar)

| Opción | Descripción | Cuándo aplicarla |
|--------|-------------|------------------|
| A — Mantener estado actual | Seguir duplicando; cada cambio de UI compartida en dos sitios. | Hoy (v1 de opencode). |
| B — Capa intermedia `@pi-harness/ui` | Extraer los componentes compartidos a un package interno con exports tipados; opencode lo consume, Pi lo usa directamente. | Cuando opencode tenga API estable y ambos motores converjan en tipos. |
| C — Plugins/renders adaptadores | Cada motor provee solo su adaptación (render de mensaje, estado de herramienta); el núcleo pinta igual. | Si se unifica el protocolo de mensajes. |

### 7.4 Criterio de decisión (para reevaluar en el futuro)

- **Se puede unificar** cuando ambos motores emitan la misma unión de eventos (`UiMessage` con `kind: text|tool`, `streaming`, `thinking`).
- **No se debe unificar** mientras opencode dependa de SSE + su propio runtime de sesión (login, modelos gratis).
- **Señal verde:** que `src/types/ui.ts` sea la única fuente de tipos para ambos motores (hoy ya lo es en parte; faltaría estandarizar `ToolState.streaming`).

### 7.5 Fases (hipotéticas, futuras)

| Fase | Qué | Condición |
|------|-----|-----------|
| M5-F0 | Establecer `src/types/ui.ts` como contrato firmado entre motores (tests de compatibilidad). | Hoy se puede empezar sin romper nada. |
| M5-F1 | Extraer `Markdown`, `CodeBlock`, `Thinking`, `ToolCard`, `Chat` a `@pi-harness/ui`. | Cuando opencode acepte consumir un package compartido. |
| M5-F2 | Reducir `src/opencode/components/` a adaptadores. | Tras M5-F1. |

---

## 8. Resumen de prioridades y secuencia

| # | Mejora | Esfuerzo | Impacto | Cuándo |
|---|--------|----------|---------|--------|
| 1 | **M2** — Armonizar README | Bajo | Alto (cara pública del proyecto) | Inmediato, en el próximo commit |
| 2 | **M1** — Suite de tests | Medio | Alto (protege lógica pura) | Tras M2 |
| 3 | **M3** — Linter + formatter | Bajo | Medio-Alto (previene deriva) | Junto a M1 |
| 4 | **M4** — Build en PR | Medio | Alto (detecta roturas antes de integrar) | Tras M3 (depende de biome) |
| 5 | **M5** — Revisión de duplicación opencode | Medio/Alto | Medio (estratégico, no urgente) | Cuando opencode estabilice API |

### Dependencias entre mejoras

```
M2 (inmediato, sin dependencias)
  ↓
M1 (tests) ←→ M3 (lint)  [paralelizables]
  ↓              ↓
M4 (CI: pr-check.yml)    [requiere M1 + M3]
  ↓
M5 (estratégico, sin bloqueo)
```

---

## 9. Pruebas de verificación (para cada mejora)

| Mejora | Cómo se verifica que funcionó |
|--------|-------------------------------|
| M1 | `npm test` pasa en limpio; el workflow de PR lo ejecuta y falla si alguien rompe los tests. |
| M2 | Comparar visualmente README vs `AGENTS.md`: todas las funciones mencionadas en AGENTS deben aparecer en README. |
| M3 | `npm run lint` sin errores (warnings se limpian por fases); `biome format --write` unifica el estilo (commit de formateo). |
| M4 | Abrir una PR con un error de TS intencional → el workflow falla en `ubuntu-latest`. Cerrar la PR y verificar que `macos-latest` también corrió. |
| M5 | Solo a futuro: `src/types/ui.ts` compartido por ambos motores sin duplicación de tipos. |

---

## 10. Riesgos y mitigaciones

| Riesgo | Probabilidad | Mitigación |
|--------|-------------|------------|
| Añadir `vitest`/`@biomejs/biome` incrementa el peso de `node_modules` | Baja (ambas son devDeps, se instalan con `npm install --omit=dev` en el sidecar) | Verificar que `package-lock.json` no las incluya en dependencias de producción. |
| El workflow de PR sube el coste de GitHub Actions | Bajo (dos runners × ~1 min, sin binarios) | Usar `actions/cache` y limitar a `pr-check.yml`; mantener `build.yml` manual. |
| Actualizar el README genere conflictos con `AGENTS.md` | Baja (el README se lee como resumen; lo detallado queda en docs/) | Definir claramente qué vive en cada sitio (D-M2.1). |
| Biome rompe el estilo existente al formatear | Baja (`biome format --write` es determinista y reversible con `git revert`) | Commit aparte para el formateo; revisar diff antes de integrar. |
| M5 se pospone indefinidamente | Media | Queda como criterio de decisión (D-M5) sin compromiso de implementación. |

---

## 11. Archivos propuestos / modificados

| Archivo | Acción | Propósito |
|---------|--------|-----------|
| `vitest.config.ts` | **Crear** | Config de Vitest |
| `biome.json` | **Crear** | Reglas de Biome |
| `package.json` | **Modificar** | Scripts `test`, `test:watch`, `lint`, `format`; deps dev |
| `.github/workflows/pr-check.yml` | **Crear** | Check automático en PR (Ubuntu + macOS) |
| `docs/plan-mejoras-proyecto.md` | **Crear** | Este documento |
| `README.md` | **Modificar** | Actualizar funciones ausentes |
| `AGENTS.md` | **Modificar** | Añadir convención README vs AGENTS; referencias a M1–M5 |

---

## 12. Decisiones finales (D)

- **D-FINAL.1:** Ninguna de estas mejoras toca la lógica del chat, el sidecar ni el protocolo. Son infraestructura y documentación.
- **D-FINAL.2:** El build completo (`tauri build`, bundles `.deb`/`.AppImage`/`.dmg`) sigue siendo manual; solo se automatiza la capa frontend + sidecar.
- **D-FINAL.3:** La duplicación de opencode (M5) es una decisión válida hoy; se reevalúa cuando opencode estabilice API, no por presión técnica prematura.
