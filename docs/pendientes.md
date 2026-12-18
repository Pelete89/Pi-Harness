# Índice único de pendientes

**Propósito:** un solo sitio para consultar **qué queda** en el proyecto, con prioridad, motor afectado y la prueba que lo cierra. Los planes (`docs/plan-*.md`) siguen siendo la referencia de detalle; este índice **enlaza**, no duplica la explicación.
**Actualizado:** 2026-11-23 — extraído de los 18 planes, de `AGENTS.md` y de la verificación: `npx tsc --noEmit` **limpio**, `cargo test` **150 passed · 0 failed**, `npm run qa-llama-client` **15 PASS**. **Fase 1 aplicada el 2026-11-22**: C1–C6 corregidos, F2 resultó **ya implementado** (`c676c42`) y se añadió **V15** (la prueba visual que falta). **Fase 2 aplicada el 2026-11-23**: cerradas **F8** (flags de arranque), **F10** (ficha en llama) y **F11** (borrado de modelos). **El mismo 23** se añadió **`plan-estructura-y-optimizacion.md`** (diagnóstico medido de los cuatro motores: **F19–F23**) y la decisión **D-E1**: **los shells siguen separados a propósito**; se comparten primitivas, cajón y librerías puras, nunca la identidad de cada motor. **Revisado el mismo 23**: las medidas se volvieron a correr (`npm run bench-chat`) y se ajustó lo que no cuadraba — el proxy SSR es el **techo sin memo** (`Markdown` ya está memorizado en la app), las cifras de `sampling.ts`/`sessions.ts` y de `@tauri-apps/api/core`, y que los mensajes **ya** keyean por id. **2026-12-05**: añadido el **§10** — auditoría Rust + Vite (`docs/auditoria-rust-vite.md`) con sus 5 prioridades; **las cinco (P1–P5) aplicadas el mismo día** (modelo de amenazas en `docs/modelo-amenazas.md`; clippy en 0 con `-D warnings`; protocolo del sidecar correlacionado por `reqId`). **Re-análisis del mismo día**: cifras al día contra el repo (155 tests, DU1 llama 1594, rango §9 1166–2034, `bench-chat` en atajos, F7/F21/V4/DU2 anotados). **2026-12-11**: añadidas **F24** y **V17** — actualizaciones por GitHub Releases (`docs/plan-actualizaciones.md`, código implementado; falta la prueba end-to-end). **Ese mismo día (tarde)**: **v0.3.6 publicada** en `Pi-Harness-Releases` (primer release con el updater; política nueva: todo al repo de Releases, el principal solo fuente) y añadido **`qa-clean-machine`** (13 casos: Pi + opencode arrancan en «máquina limpia» con config aislada, **sin** los CLIs de Pi ni de opencode). **2026-12-18**: **V17 Linux pasó** (v0.3.10 publicada desde Linux; la AppImage se actualizó y relanzó sola con la clave nueva; fix del artefacto Linux en `release.sh`, `ab0ffef`), llama y mlx **ocultos en la UI** (`f2af406`), opencode pineado a **2.6.4** (gratis con login, `416b5fc`) y fix del arranque de opencode con workspace inexistente (`82988df`). **Esa misma tarde**: **F3** (tests de frontend, Vitest, 99 casos), **F22** (build limpio: `manualChunks`, index 581→206 kB, tsconfig estricto) y **F19** (cerrada por E0b —`STREAM_FLUSH_MS` dueño único—; E0a/E0c **descartados** por divergencia real de diseños, §8) y **F20** (filas memorizadas del chat: `React.memo` en `ToolCard`/`CommandBlock`/`ThinkingBlock`/`AttachmentChips`/`RunRow` + handlers estables). Después, **F4** (README armonizado: typo, comentario de `lib/engine.ts`, árbol de Estructura con `llama/`/`mlx/`), **F13** (plegado de las rachas persistido en localStorage), **F7** (menú de refresco del catálogo por proveedor en Pi) y **F5** (Biome: lint + formatter con reglas pragmáticas; el barrido de formateo queda aplazado). **Esa misma tarde**: **v0.3.7 publicada** (macOS universal+arm64) y la **prueba end-to-end del updater en macOS pasó** (V17, parcial): la 0.3.6 instalada actualizó a 0.3.7 — diálogo, firma minisign + `requireSignedVersion`, descarga, instalación y relanzio; la app quedó en 0.3.7. Queda el end-to-end en Linux (`.AppImage`), la copia de la clave a Linux (A0.2) y la prueba del `.deb`.
**Máquinas:** Linux (Ubuntu 26.10 x86_64, `~/Pi-Harness`) y macOS (Apple Silicon). Hay pendientes que **solo** se pueden cerrar en una de las dos.

---

## 1. Cómo se lee y cómo se mantiene

| Marca | Significado |
|---|---|
| **P1** | Barato, sin hardware ni cuentas: se puede cerrar en una tarde. |
| **P2** | Verificación que necesita clics, cuenta real, hardware o la otra máquina. |
| **P3** | Función nueva: exige plan y fases. |
| **D** | Deuda aceptada (no bloquea, encarece cada cambio). |
| **X** | Fuera de alcance **decidido**: no se va a hacer. |

**Regla de mantenimiento:** al cerrar un pendiente se marca `[x]` con fecha y commit, y se actualizan **el plan de origen** y el bloque de estado de `AGENTS.md`. Si un pendiente se cierra con código, este índice solo cambia la marca; el detalle vive en el plan.

Atajos de verificación que casi siempre bastan:

```text
npx tsc --noEmit            # frontend
cargo test                  # src-tauri (155)
npm run build               # tsc + vite
npm run bench-chat          # techo sin memo del render del chat (plan-estructura, E1)
npm run qa-opencode         # contra un `opencode serve` desechable
npm run qa-bridge-refresh   # driver del sidecar (reqId), HOME temporal, sin red: 11 PASS · 1 SKIP
npm run qa-attachments      # 10 casos puros
npm run qa-llama-client     # cliente SSE + adaptador, sin servidor
npm run qa-mlx-client       # 27 casos, sin servidor
npm run qa-clean-machine    # 13 casos: Pi + opencode en «máquina limpia» (config aislada, sin CLIs)
cargo run --example {sessions,tools,detect,catalog,mlx_*}_check
```

---

## 2. Verificaciones pendientes (no hay código que escribir)

| # | Qué falta | Motor | Plan / sección | Dónde se hace | Prioridad |
|---|---|---|---|---|---|
| V1 | Gate del **arrastrar-y-soltar** en WebKitGTK: comprobar que `onDragDropEvent` entrega los ficheros en Ubuntu | Pi + opencode | `plan-adjuntos.md` (estado) | **Linux** | **P2** |
| V2 | Adjuntos **con modelo real**: imagen inline en Pi, `files` en opencode y **STEER** con imagen | Pi + opencode | `plan-adjuntos.md` | la máquina de builds, con sesión de prueba | **P2** |
| V3 | Capturas del rediseño del chat: **oscuro y claro**, a 1280 px y a pantalla completa, y el salto de búsqueda dentro de un grupo plegado (no se puede comprobar con render estático) | compartido | `plan-chat-visual.md` §9 y §10 | portal `org.freedesktop.portal.Screenshot`, **captura de la ventana** | **P2** |
| V4 | Tope de 15 s del refresco con proveedor lento (`aborted: true`) — único SKIP del driver; y las capturas del botón REFRESCAR (criterio de R2). La **ruta feliz ya quedó probada en vivo el 2026-12-05** (dos pulsaciones, 48 modelos, 0 errores); lo que queda es el tope y las capturas | Pi + opencode | `plan-refresco-modelos.md` (limitaciones 1 y 4) | **Linux**, con red | **P2** |
| V5 | Guion manual de §13 de login con la UI y capturas (modal `LoginDialog`, `Esc`, bloqueo del compositor) | Pi | `plan-login.md` §13 | **Linux** | **P2** |
| V6 | Los **4 proveedores conversacionales** de punta a punta con cuenta real (bedrock, vertex y los dos de Cloudflare) | Pi | `plan-login.md` §13 | con cuentas; hoy marcados «pendiente de prueba» | **P2** |
| V7 | OAuth H2 (L3 y L4) con cuentas reales: `auth_url`, device code, pegar URL final | Pi | `plan-login.md` §L3 | con cuentas | **P2** |
| V8 | Manual de macOS: `resource_dir` en dev (M1.3), diálogo de carpeta (M1.5), enlace externo (M1.6), **⌘Q** y cerrar la última ventana (M1.9), y `git status` ejecutado por el agente **desde el Dock** (M1.10, exige el `.app`) | Pi | `plan-macos.md` §M1 | **macOS** | **P2** |
| V9 | Los 7 puntos de clic del QA de v1: hilo de 3 sesiones, `⟳` sin duplicados, chip «en cola» + ✕ + `Esc`, modal de permisos, export con diálogo nativo, conmutador ida y vuelta, **REINTENTAR** tras matar el servidor | opencode | `plan-opencode-v2.md` §9 | **Linux** | **P2** |
| V10 | ¿Un plugin descargado en el data dir carga con `GGML_BACKEND_PATH` **sin** copiarlo junto al loader, en una máquina con **ROCm**? | llama | `plan-llama-cpp.md` §L0 punto 10 | **Linux** con AMD | **P2** |
| V11 | Al abortar el fetch, ¿el **slot** de `llama-server` se detiene o sigue generando hasta el final? (el pie de estadísticas puede no coincidir) | llama | `plan-llama-cpp.md` §4.7 | con modelo cargado | **P2** |
| V12 | `--list-devices` y preferencia por GPU en una máquina con **dos GPUs** (la preferencia por `pciId` debe escribirse solo en la GPU confirmada por PROBAR) | llama | `plan-llama-cpp.md` §13 punto 27, D-L30 | **Linux** con dos GPUs | **P2** |
| V13 | `tool_calls` de MLX **en turnos de varios pasos** (M0 midió solo el parseo) | MLX | `m0-mlx-resultados.md` punto 6, `plan-catalogo-mlx.md` §12 | **macOS** | **P2** |
| V14 | Copiar al portapapeles en WebKitGTK (necesita **clic real**; `.click()` programático no copia) | Pi + opencode | `AGENTS.md` (NOTES) | **Linux** | **P2** |
| V16 | Capturas del motor llama con las tres funciones nuevas: sección **arranque** (vacío → «lo decide el server», `-c` + `-np` y el `n_ctx` efectivo, el aviso «se aplican al REINICIAR», `escrito:` vs `aplicado en este arranque:`), el **catálogo** con `source` y BORRAR solo en caché + `ConfirmDialog`, y la **FICHA** a 1280 px. En los dos temas. Se hace en la máquina de builds con `VITE_ENGINE=llama` y un GGUF enlazado | llama | `plan-llama-cpp.md` §17 (F8, F10, F11) | **macOS o Linux**, `VITE_ENGINE=llama` + `FICHA`/`MOTOR` | **P2** |
| V15 | **Soft-wrap**: pasar la lista de verificación del plan (URL de `curl` de 200+ caracteres, path largo, indentación de `for`/`if`, línea vacía, bloque en línea, `Ctrl+F` sobre el bloque, copiar el texto original, JS/Python/JSON/Rust/diff) en **los cuatro motores**, con `src/DevSoftWrap.tsx` temporal y **captura de la ventana** en los dos temas. El **código está desde `c676c42`** (2026-11-11): solo falta la prueba | compartido | `plan-soft-wrap-bash.md` §VERIFICACIÓN | **Linux** (capturas de la ventana) | **P2** |
| V17 | **Updater end-to-end**: **macOS PASÓ (2026-12-11, v0.3.7)** y **Linux PASÓ (2026-12-18, v0.3.10)** — release publicada desde la máquina Linux (`release.sh`, tras arreglar el artefacto del updater en Linux: el AppImage firmado, no un `.tar.gz`, commit `ab0ffef`) → la AppImage 0.3.9 instalada ofreció la 0.3.10, actualizó, verificó la firma de la **clave nueva** (generada en Linux; A0.2 resuelto con rotación, `pubkey` actualizada en `c7cf4b8`) y relanzó. `latest.json` lleva solo `linux-x86_64` (Mac pendientes de `--attach`). **Queda**: (1) `--attach` del Mac para las entradas `darwin-*`; (2) instalación `.deb`: fallo limpio «no disponible» sin probar | compartido | `plan-actualizaciones.md` A4 | Mac (attach) | **P2** (macOS ✓ · Linux ✓) |

---

## 3. Decisiones pendientes (necesitan tu elección, no código)

| # | Decisión | Plan | Estado |
|---|---|---|---|
| DEC1 | **RAZONAR por defecto en MLX**: con `enable_thinking: true` y un saludo, 4.096 y 8.192 tokens acabaron en `finish_reason: length` **sin respuesta** (8.192 → 3 min 38 s). Opciones: desactivado por defecto, o tope más bajo con aviso | `plan-catalogo-mlx.md` §M6 | **abierta, no cambiada sin tu decisión** |
| DEC2 | **Ancho de la burbuja de usuario en `2xl`** y **fuente del razonamiento** (hoy `font-sans italic`) | `plan-chat-visual.md` §C1 y §10 | abierta, ligada a V3 |
| DEC3 | **Motor por defecto a futuro** (mantener Pi o pasar a opencode) | `plan-opencode-v2.md` §7 | aplazada a propósito |
| DEC4 | **Cuándo retirar la duplicación** Pi ↔ opencode (hoy: los cuatro shells son independientes) | `plan-mejoras-proyecto.md` M5 | aplazada a «opencode estabilice una capa intermedia» |

---

## 4. Funciones propuestas, sin implementar

Con plan escrito, sin código:

| # | Función | Plan | Fases | Esfuerzo | Prioridad |
|---|---|---|---|---|---|
| F1 | **Editar y reenviar un mensaje** (N3, la única de las cuatro funciones que quedó sin empezar): exige refactorizar `transcriptOf` sobre la rama activa del `SessionManager` (`branch()` + `refreshContext()`) | `plan-nuevas-funciones.md` §2, §8 | N3 | M–L | **P3** |
| [x] F2 | **Soft-wrap** de las líneas largas en bloques de código (`white-space: pre-wrap`, `break-words`) — **estaba implementado desde el 2026-11-11**; lo que queda es la prueba visual (**V15**) | `plan-soft-wrap-bash.md` | — | S | **[x] 2026-11-11** (`c676c42`) |
| [x] F3 | **Suite de tests de frontend** (Vitest sobre las funciones puras: `diffView`, `highlight`, `search`, `editDiff`, `attachmentsRefs`, `export`, `utils`) — **implementado el 2026-12-11**: `npm test` con **99 casos** (`vitest.config.ts`, entorno node; snapshot en `export`). Quedan fuera la ampliación de `git.rs` (M1-P3, Rust) y la integración en CI (M1-Fin = F6) | `plan-mejoras-proyecto.md` M1 | F0–P2 | M | **[x] 2026-12-11** |
| [x] F4 | **Armonizar README ↔ AGENTS.md** — **hecho el 2026-12-11**: el README ya había quedado casi al día en actualizaciones posteriores (4 motores, updater, política de releases); se pulieron las inconsistencias que quedaban — typo «often», comentario de `lib/engine.ts` (faltaba llama/mlx) y árbol de Estructura con `llama/` y `mlx/`. Quedan opcionales el checklist `--check-readme` (M2-F2) y la convención (M2-F3) | `plan-mejoras-proyecto.md` M2 | — | S | **[x] 2026-12-11** |
| [x] F5 | **Linter + formatter** — **hecho el 2026-12-11**: **Biome** (el plan M3 lo elige sobre ESLint+Prettier: una sola dep, nativo). `biome.json` con las reglas de alto valor (`noExplicitAny`=error, `noUnusedVariables`/`noUnusedImports`=warn) + el auto-fix seguro aplicado (1× `parseFloat`→`Number.parseFloat`). El `recommended` completo disparaba **176 errores** (107 a11y, 44 `useExhaustiveDependencies`, 27 `noCommentText` con falsos positivos en texto renderizado, …) y el formateo tocaría **~110 ficheros**, así que las reglas opinionadas/a11y/hooks quedan **off documentadas como deuda** y el barrido de formateo **aplazado** (decisión «A»). Scripts `lint`/`format`; el `build` pasa antes por `lint`. | `plan-mejoras-proyecto.md` M3 | — | M | **[x] 2026-12-11** |
| F6 | **Check ligero en PR** (tsc + cargo test + build, solo manual hoy) | `plan-mejoras-proyecto.md` M4 | 3 fases | M | **P2** (paga cómputo) |
| [x] F7 | **Refresco del catálogo por proveedor** desde la UI — **hecho el 2026-12-11**: el botón REFRESCAR de Pi ahora es un menú (`src/components/RefreshModelsMenu.tsx`, patrón de `OptionsMenu`) con «Todos los proveedores» + los proveedores del catálogo actual (`ModelInfo.provider`); elegir uno refresca solo ese (`refresh_models` con `providers: [id]`, D-R6). Cierra las limitaciones 2 y 3 de `plan-refresco-modelos.md`. Opencode sin cambio (su `GET /api/model` no filtra por proveedor server-side) | `plan-refresco-modelos.md` (limitaciones 2 y 3) | — | S | **[x] 2026-12-11** |
| [x] F8 | **Campos de flags de arranque** en el panel de llama (`-c`, `-np`, `-ngl`, `-fa`, `--sleep-idle-seconds`): sección **arranque**, con «vacío = lo decide el server» y **APLICAR (REINICIAR)**. Los valida Rust (`LlFlags::to_args`) y `llama_start` los devuelve aplicados | `plan-llama-cpp.md` §17 | — | M | **[x] 2026-11-23** |
| F9 | **Reparto explícito entre dos GPU** (`--tensor-split`, `--main-gpu`): hoy solo se elige **una** GPU por preferencia de `pciId` y GGML reparte | `plan-llama-cpp.md` §13 punto 27 + §14.1 | — | M | **P3** (el hueco de la carpeta `prueba-Dual-gpu`) |
| [x] F10 | **Ficha de sesión** (drawer) para **llama**: botón FICHA en el compositor y `SessionInfoPanel` compartido. **MLX sigue pendiente** | `plan-llama-cpp.md` §17 | — | S | **[x] 2026-11-23** (llama; MLX sigue en F10) |
| [x] F11 | **Borrado de modelos** desde la UI de llama: catálogo en el panel con CARGAR/SOLTAR/BORRAR y confirmación (el borrado toca `~/.cache/huggingface/hub`) | `plan-llama-cpp.md` §17 | — | S | **[x] 2026-11-23** |
| F12 | **Herramientas en MLX**: reutilizar `llama_tools.rs` y el bucle de 6 pasos; gate: V13 | `plan-catalogo-mlx.md` §12 (D5) | — | M | **P3** |
| [x] F13 | **Persistir el estado plegado** de las rachas de herramientas — **hecho el 2026-12-11**: `openRuns` de `Chat.tsx` se guarda en localStorage (`pi-harness:openRuns`, tope 2000 entradas) y se recupera al montar, así el plegado sobrevive a un **recargo / cambio de motor** (dentro de un mount ya persistía al cambiar de sesión, porque las claves son ids de mensaje). Estaba anotado como «fuera de alcance» en `plan-chat-visual.md`, pero `pendientes.md` lo lista como función y se implementa. Queda fuera persistir también el `open` individual de cada `ToolCard` | `plan-chat-visual.md` §8 | — | S | **[x] 2026-12-11** |
| F14 | **Pegar imágenes desde el portapapeles** (`Ctrl+V`) y arrastrar texto/URLs | `plan-adjuntos.md` D-A7 | — | M | **P3** |
| F15 | **Multimodal y MTP en llama** (`--mmproj`, `--model-draft`, `--spec-type draft-mtp`) | `plan-llama-cpp.md` §14.1, fase L8 | L8 | M | **P3** |
| F16 | **Diff por turno en Pi**: el core no guarda snapshots; harían falta snapshots propios (copiar el árbol o un repo espejo) | `plan-pi-terminal-y-cambios.md` §1 | — | L | **P3** |
| F17 | **Virtualizar/paginar el hilo** (peor caso real medido: 656 mensajes / 8,1 MB, se renderizan todos; ≈1 ms por mensaje con proxy SSR = **techo sin memo**, no lo que se paga en un vuelco) | `plan-chat-visual.md` §8, `plan-estructura-y-optimizacion.md` E1–E3 | E3 antes de virtualizar | L | **P3** |
| F18 | **Windows** como plataforma (fuera de v1) | `plan-llama-cpp.md` §3 | — | L | **P3** |
| [x] F19 | **Primitivas y cajón compartidos** — **cerrada el 2026-12-11 por E0b**: `src/lib/stream.ts` es el dueño único de `STREAM_FLUSH_MS` (commit `e07e56f`, `grep -c` = 1, sin cambio de comportamiento). **E0a y E0c descartados**: la premisa del plan no se sostiene — `Row`/`Section` no son copias sino **diseños distintos a propósito** (Pi apilado / opencode en línea / llama `<dt>/<dd>` con tone / MLX `border-b` mono), `Field`/`Chip` **no existen**, y el arrastre de E0c tiene **dos variantes** que ninguna prueba automática cubre. Unificarlos cambiaría el aspecto (E0 lo prohíbe). Evidencia completa en el plan | `plan-estructura-y-optimizacion.md` E0 | E0b | S | **[x] 2026-12-11** (E0b; E0a/E0c descartados) |
| [x] F20 | **Filas memorizadas del chat** — **hecho el 2026-12-11 (E1)**: `React.memo` en `ToolCard`, `CommandBlock`, `ThinkingBlock`, `AttachmentChips` y `RunRow` — como `flushStream` conserva las referencias de los mensajes sin cambios, las tarjetas históricas **dejan de repintarse** en cada vuelco de 100 ms. `openInFiles` con `useCallback` en Pi (deps `[]`) y opencode (deps `[filesRoot]`) (E1b), y `RunRow` pasa de un closure `onOpen` inline a un handler estable `expandRun(runKey, msgId)`. **E1c descartada** (los mensajes ya keyean por `m.id`; las claves internas de AttachmentChips son de una lista estática). **Aplazada** extraer la fila de texto a componente memoizado (Markdown/Thinking/Chips de dentro ya están memoizados; beneficio marginal). La ganancia real se mide a mano con Web Inspector; `bench-chat` mide el techo de parseo, que E1 no toca | `plan-estructura-y-optimizacion.md` E1 | E1a–E1b | M | **[x] 2026-12-11** |
| F21 | **División de los monolitos**: los cuatro `App.tsx` en hooks por preocupación, `EnginePanel` de llama en secciones, `FilesPanel` en `TabBar`/`EditorPane`, `mlx.rs` en `mlx_server.rs`/`mlx_catalog.rs`, `lib.rs` en `commands.rs`. Criterio: nada de `src/` por encima de 600 líneas —**excepto `src/backend/`** (sidecar, build propio con esbuild; `piBridge.ts` mide 1292)— (entra `Chat.tsx` 651, `opencode/lib/adapters.ts` 766, `llama/lib/api.ts` 730 y `ConnectionDialog.tsx` 696) | `plan-estructura-y-optimizacion.md` E4 | 12 ficheros | M–L | **P1** |
| [x] F22 | **Build limpio**: `@tauri-apps/api/core` por **una sola vía** (el import dinámico de `main.tsx` pasó a estático —ya entraba por `lib/engine.ts`— y el aviso de Vite desapareció), `manualChunks` (`react`/`markdown`/`highlight` aparte — **index 581→206 kB**, gzip 175→58) y `noUnusedLocals`/`noUnusedParameters` a `true` (4 imports muertos fuera). **Implementado el 2026-12-11**; queda el aviso >500 kB de CodeMirror (769 kB, diferido a propósito) | `plan-estructura-y-optimizacion.md` E5 | E5a–E5c | S | **[x] 2026-12-11** |
| F23 | **Unificar lo que sí es lo mismo**: `sampling.ts` (llama/MLX) con núcleo en `src/lib`, `SessionInfoPanel` de opencode sobre el compartido, chrome de pestañas de `SettingsDialog` compartido. **`ProvidersPanel` NO** (15 % idéntico, datos incompatibles) | `plan-estructura-y-optimizacion.md` E6 | E6a–E6c | M | **P2** (exige E0) |
| [x] F24 | **Actualizaciones por GitHub Releases** (`tauri-plugin-updater`): chequeo automático 1 vez/día + entrada en el menú `⋮` + diálogo compartido en los cuatro motores; `release.sh` publica **todo** (instaladores + artefactos firmados + `latest.json` fusionado) en `Pelete89/Pi-Harness-Releases` —el repo de código queda solo para fuente— y compila macOS dos veces (universal + arm64). **Implementado el 2026-12-11** y **la v0.3.6 publicada el mismo día** bajo esta política (Mac); lo que queda es el end-to-end en Linux (**V17**; el de **macOS ya pasó con la v0.3.7**) y copiar la clave firmadora a la máquina Linux (A0.2) | `plan-actualizaciones.md` | A0–A5 | M | **[x] 2026-12-11** (código + v0.3.6; cierra con V17) |

---

## 5. Huecos por motor (qué tiene cada shell hoy)

Verificado por grep en `src/App.tsx`, `src/opencode`, `src/llama`, `src/mlx`.

| Función | Pi | opencode | llama | MLX |
|---|---|---|---|---|
| Chat Markdown/GFM + streaming + razonamiento + búsqueda (`Chat`/`SearchBar` compartidos) | ✅ | ✅ | ✅ | ✅ |
| Sesiones JSONL propias + export | ✅ (las de Pi) | ✅ (SQLite) | ✅ (subconjunto de Pi) | ✅ (mismas funciones puras) |
| Herramientas en el hilo | ✅ (core) | ✅ | ✅ (6, por la app) | ❌ (F12) |
| Panel de archivos (CodeMirror) | ✅ | ✅ | ✅ | ❌ |
| Terminal PTY | ✅ (Rust) | ✅ (WS del server) | ❌ | ❌ |
| Panel de cambios | ✅ working tree + historial | ✅ diff por turno + revert | ❌ | ❌ |
| Ficha de sesión | ✅ | ✅ | ✅ (FICHA → `SessionInfoPanel`) | ❌ (F10) |
| Ajustes (fuente, tema, proveedores, recursos) | ✅ | ✅ | ❌ (no hay provedores que gestionar) | ❌ |
| Permisos | n/a (core) | ✅ | ✅ por proyecto | n/a |
| Formularios del agente | ❌ | ✅ | ❌ | ❌ |
| Worktrees | ❌ | ✅ (reducido) | ❌ | ❌ |
| MCP / skills | skills ✅ | skills ✅ + MCP ✅ | ❌ | ❌ |
| Compactación de contexto | ✅ | ✅ | ❌ | ✅ (con presupuesto) |
| Muestreo (`temperature`/`top_p`/`top_k`/`min_p`) | ❌ | ❌ | ✅ | ✅ |
| Refresco del catálogo | ✅ (`refresh_models`) | ✅ (`loadModelsNow` + SSE) | ✅ (`watchModels`) | ✅ (caché HF) |
| Flags de arranque (`-c`, `-np`, `-ngl`, `-fa`, idle) | ❌ | ❌ | ✅ (panel → `llama_start`) | ❌ |
| Borrado de modelos (UI) | n/a | n/a | ✅ (`DELETE /models?model=`, solo `can_remove`) | ❌ |

---

## 6. Deuda aceptada (no bloquea, encarece)

| # | Deuda | Dónde | Coste real | Prioridad |
|---|---|---|---|---|
| DU1 | **Duplicación entre motores**: `App` de Pi 1219 líneas + opencode 2034 + llama 1594 + MLX 1166; `shortPath()` existe en `utils.ts` y su copia en `opencode/lib/format.ts` | 4 shells | Cada cambio de UI compartida se aplica en dos o cuatro sitios | **D** (M5) |
| DU2 | **`"csp": null`** con `shell` ejecutado por `llama_tools.rs` (`sh -lc`): un XSS tendría un shell | `tauri.conf.json`, `llama_tools.rs`; **formalizado en `docs/modelo-amenazas.md`** (2026-12-05: cadena, 13 mitigaciones y 7 riesgos con disparador de revisión) | Mitigado por conjunto cerrado + validación de `cwd`; el punto más delicado del proyecto | **D** |
| DU3 | **Tarjetas de herramientas no persistidas** en el JSONL de llama y MLX: al reabrir se ve texto y razonamiento, no las tools | `llama_sessions.rs`, `mlx_sessions.rs` | Dato perdido, no bug | **D** |
| DU4 | **El resumen de compactación de MLX añade detalles inventados**: es una ayuda, no una fuente fiable (medido con el 4B) | `mlx/lib/context.ts` | Riesgo de contexto engañoso en sesiones largas | **D** |
| DU5 | **Estimación del presupuesto de contexto de MLX** (1 token / 3 caracteres) sobrestima ~33 %; `mlx_lm.server` no tiene `--max-kv-size` | `mlx/lib/context.ts` | Solo UI: el dato exacto es `usage.prompt_tokens` | **D** |
| DU6 | **Copia de `DEFAULT_MODEL`** en `piBridge.ts` hay que compararla con `dist/core/model-resolver.js` en cada subida del SDK (en 1.5.2 faltaba un proveedor y 19 defaults viejos) | `src/backend/piBridge.ts` | Tarea manual en cada bump | **D** |
| DU7 | **Firma ad hoc sin notarización**: distribuir a terceros exige Developer ID + notarización | `plan-macos.md` D-M11, M4 | Diferido a propósito (uso propio) | **X** |
| DU8 | **CI solo manual** (`workflow_dispatch`) y **0 tests de frontend** (sí hay 155 Rust y 8 QA) | `.github/workflows/build.yml` | Una rotura puede pasar meses sin detectarse | **D** (M1, M4) |

---

## 7. Correcciones de documentación — **aplicadas el 2026-11-22** (Fase 1)

| # | Qué estaba mal | Fichero | Corrección aplicada |
|---|---|---|---|
| [x] C1 | «`cargo test` da **73/73**» y «`cargo test` = **73**» | `AGENTS.md` (§D-L36, §repaso 3), `plan-llama-cpp.md` §Verificación de cierre | **145** (medido 2026-11-22 en macOS: `145 passed · 0 failed`) |
| [x] C2 | «**No hay suite de tests**» | `AGENTS.md` (COMMANDS) | Sustituido por el inventario real: **145 tests Rust** en 17 módulos + **8 `examples/`** + **7 scripts QA**; y se deja explícito que **no hay tests de frontend** (F3) |
| [x] C3 | El árbol de estructura nombraba `prueba-Pi-Desktop-Qwen3.8-27B-IQ3_S/` | `AGENTS.md` (§STRUCTURE) | **`Pi-Harness/`** (el nombre del repo; la carpeta padre varía por máquina) |
| [x] C4 | **Where to look** no mencionaba `plan-soft-wrap-bash.md` ni `plan-mejoras-proyecto.md` ni este índice | `AGENTS.md` | Tres entradas añadidas, y `docs/pendientes.md` también en «Puntos de entrada» |
| [x] C5 | «Rust/cargo (1.95+ verificado)» frente a «cargo 1.99, rustc 1.99» | `README.md`, `AGENTS.md` | Unificado en **1.99.1** (medido: `rustc 1.99.1`, `cargo 1.99.1`, `node v22.23.4` empaquetado, 24.19 del sistema) |
| [x] C6 | ««Ajustes» sigue como marcador `PRONTO`» — **no es cierto**: las cinco entradas del menú `⋮` tienen `onSelect` y Ajustes abre `SettingsDialog` | `plan-nuevas-funciones.md` §8 | Tachado y documentado; `PRONTO` sigue siendo solo el estilo de las entradas sin acción |

---

## 8. Fuera de alcance decidido (para que nadie lo reabra)

- **llama.cpp** (L8+): terminal PTY, panel de cambios, comandos `/`, MCP, herramientas definidas por el usuario, modo single-model, clasificación, embeddings/rerank, la web UI de llama.cpp.
- **MLX**: herramientas en v1 (D5), soporte en Linux (MLX no existe fuera de macOS), autenticación (`mlx_lm.server` no la tiene).
- **opencode** (`plan-opencode-v2.md` §7): paridad visual con la app oficial, pairing remoto, multi-ventana, sincronización entre máquinas, voz, migración automática de sesiones de Pi, sustituir el motor de Pi.
- **Adjuntos** (`plan-adjuntos.md` D-A7): arrastre de texto/URLs, `Ctrl+V`, adjuntos en la paleta `/`, adjuntos en llama y MLX.
- **Login** (`plan-login.md`): editar `models.json` desde la app, probar credenciales **ya guardadas**.
- **Editor de archivos** (`plan-file-viewer.md`): gestor de ficheros fuera del workspace, abrir binarios (el IPC de strings no lo permite), seguir enlaces fuera de la raíz.
- **Chat visual** (`plan-chat-visual.md` §8): tocar protocolo/sidecar/Rust, cambiar el volcado de 100 ms o el auto-scroll, iconos en `ToolStatus`. **Matiz 2026-11-23**: la opción A de **E2** (`plan-estructura-y-optimizacion.md`) cambia la cadencia del vuelco (150–200 ms en hilos largos); se levanta esta restricción **solo** si la medición de **E1** sigue por encima de 16 ms por vuelco con 60 mensajes. Con las filas memorizadas se espera estar por debajo, así que A queda como último recurso.
- **Unificar cabecera** (`plan-unificar-cabecera.md` §12): no se toca sidebar, composer de opencode, protocolo, Rust, `SessionInfoPanel`, `ChangesPanel`, barra `busy/notice/error/auth`.
- **Unificar los shells** Pi ↔ opencode (opciones B y C de M5 en `plan-mejoras-proyecto.md`): **descartado a propósito** el 2026-11-23 — la separación de los cuatro motores es identidad del proyecto (**D-E1** en `plan-estructura-y-optimizacion.md`). Lo que sí se comparte son las primitivas, el cajón y las librerías puras (**D-E2**).
- **E0a/E0c — unificar primitivas de layout (`Row`/`Section`/`Field`/`Chip`) y el cajón (`Drawer`)** (`plan-estructura-y-optimizacion.md` E0): **descartado el 2026-12-11** — los `Row`/`Section` no son copias sino diseños distintos a propósito por motor (Pi apilado / opencode en línea / llama `<dt>/<dd>` con tone / MLX mono), `Field`/`Chip` no existen, y el arrastre del cajón tiene dos variantes (sidebar derecho vs panel izquierdo) que ninguna prueba automática cubre. Unificarlos cambiaría el aspecto (E0 lo prohíbe). De E0 solo se hizo **E0b** (`STREAM_FLUSH_MS` dueño único en `src/lib/stream.ts`). Ver el estado E0 del plan.
- **GitHub Actions** automático: solo `workflow_dispatch`, a propósito (macOS 0,062 USD/min; las releases se hacen con `scripts/release.sh`).

---

## 9. Orden sugerido si se retoma el trabajo

1. ~~**C1–C6**~~ — **hecho el 2026-11-22** (Fase 1). ~~**F2**~~ — estaba hecho desde el 2026-11-11; queda **V15**.
2. **V1, V3, V9, V14, V15** en Linux con capturas de la ventana: cierran la mayor parte de la incertidumbre visual.
3. ~~**F11, F10 (llama) y F8**~~ — **hecho el 2026-11-23** (Fase 2). Queda la prueba visual (**V16**) y **F10 en MLX**.
4. **F9** (reparto entre dos GPU) — el motivo de la carpeta `prueba-Dual-gpu`; exige **V12** primero, para saber qué ven `--list-devices` en la máquina con dos tarjetas.
5. **F1** (N3, editar/reenviar), la única función de producto que quedó sin empezar.
6. ~~**F3**~~ — **hecho el 2026-12-11**: suite de tests de frontend (Vitest, **99 casos**; `npm test`).
7. ~~**F22**~~ (build limpio), ~~**F19**~~ (cerrada por E0b; E0a/E0c descartados, ver §8) y ~~**F20**~~ (filas memorizadas del chat) **hechos el 2026-12-11**. Queda **F21** (división de los `App.tsx`, motor por motor). La unificación de shells **no** está en la lista: **D-E1** la cierra.

---

## 10. Auditoría Rust + Vite (2026-12-05) — `docs/auditoria-rust-vite.md`

Auditoría de segunda pasada con **verificación ejecutada**: `cargo test` **150/150** (línea base de la auditoría; **155** tras aplicar P5), `npx tsc --noEmit` limpio, `cargo clippy --all-targets` **0 errores / 24 warnings** (lista completa con `fichero:línea` en el documento), `npm audit` **4 CVEs** (3 critical + 1 high). El documento lleva la evidencia, el arreglo propuesto y la verificación de cada punto. **Ojo**: sus «P1…P5» son números de ítem, **no** las marcas de prioridad de §1.

| # | Qué es | Esfuerzo | Relación con este índice |
|---|---|---|---|
| P1 | Corregir la afirmación «`npm audit` = 0» de `AGENTS.md:316` y anotar los 4 CVEs (transitivas del core pineado 1.6.0: `cross-spawn` —injercción **solo Windows**— y `minimatch` —clase DoS—). **No** usar `audit fix --force` | ~15 min | Política de dependencias nueva; conecta con **DU6** (tarea manual al subir el core) |
| P2 | Escribir `docs/modelo-amenazas.md`: la cadena XSS → shell (`csp: null` + comandos propios sin gate de capacidades) y las 13 mitigaciones verificadas con `fichero:línea` | 30–45 min | Formaliza **DU2** |
| P3 | Dos micro-fixes: race de `listen()` en `src/llama/App.tsx:242` (el patrón bueno ya existe en `useDragDropAttachments.ts`) y doble listener de `error` en `src/opencode/lib/pty.ts:138-150` | ~15 min | — |
| P4 | Limpiar los 24 warnings de clippy, puerta `-D warnings` y `rust-version = "1.99"` en `Cargo.toml` (hoy el MSRV solo vive en docs) | 1–1,5 h | Complementa **F21/F22** sin solaparlos (ellos son frontend/estructura; esto es Rust/lints) |
| P5 | Medio plazo: IDs de correlación en el protocolo del sidecar (elimina los 7 `Option<oneshot>` de `Bridge` y `any_pending()`), `maxBytes` explícito en `executeBash` y tope de línea del reader de Rust | ~1 día | Deuda nueva del protocolo (no está en §6 porque ya tiene diseño en el audit) |

**Orden sugerido**: P1 → P2 → P3 → P4 en una sentada (≈2 h, sin riesgo) y P5 como tarea propia. **Queda deliberadamente fuera** (para no duplicar planes existentes): división de monolitos (**F21**), chunk de arranque y tsconfig (**F22**), tests de frontend (**F3**) y subida del core a 1.8.0 (proceso de NOTES de `AGENTS.md`, nunca `--force`).

**Aplicado el 2026-12-05**: **P1** (política de `npm audit` corregida en `AGENTS.md` —ya no afirma «0» sin excepción— y el paso 5 del proceso de actualización del core incluye volver a medir), **P2** (`docs/modelo-amenazas.md` escrito con 13 mitigaciones verificadas y enlazado en *Where to look*), **P3** (fixes en `src/llama/App.tsx` —guarda `closed` en el `listen()` de `llama://log`, el patrón que ya tenían `mlx/App.tsx` y `opencode/App.tsx`— y `src/opencode/lib/pty.ts` —el listener persistente de `error` nace solo tras el `open`—; verificado: `tsc` + `npm run build` limpios), **P4** (los **24 warnings de clippy** limpiados —incluidos los 2 `unnecessary_unwrap` de `mlx_install.rs` con `if let`/`filter`, `random_api_key` movido antes del `mod tests` de `llama.rs` y el alias `SessionData` en `llama_sessions.rs`—, `rust-version = "1.99"` en `Cargo.toml` y puerta `cargo clippy --all-targets -- -D warnings` **limpia**; verificado: 150/150 tests + `sessions_check` OK) y **P5** (protocolo del sidecar con **correlación por `reqId`**: `HashMap<reqId, oneshot>` en `Bridge`, adiós a los 7 `Option<oneshot>`/`take_pending`/`any_pending()`; la guarda de «un solo refresco» se mudó al sidecar; reader con **tope de línea de 32 MiB** (`read_line_bounded`, 5 tests nuevos con `duplex`) y `fail_all_pending` al morir el sidecar; `maxBytes` de `executeBash` **no existe en la API del SDK 1.6.0** —fallback: contrato anotado en `handleRunCommand` + paso 4 del checklist del core; `qa-bridge-refresh` ahora es **11 PASS · 0 FAIL · 1 SKIP**, con caso 4b de dos `list_models` concurrentes). **Las cinco prioridades están aplicadas.**
