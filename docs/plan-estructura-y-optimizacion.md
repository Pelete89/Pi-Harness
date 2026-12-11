# Plan de estructura y optimización de los motores

**Propósito:** revisar cómo están divididos los ficheros de los cuatro motores y dónde duele
de verdad el rendimiento, con **medidas**, y proponer fases. **No** es un plan de unificación:
la separación Pi ↔ opencode ↔ llama ↔ MLX es una decisión deliberada del proyecto.

**Actualizado:** 2026-11-23, sobre `df7fb72` (HEAD); **corregido el mismo 23** tras la revisión
(las cifras se volvieron a correr y se ajustó lo que no cuadraba). Medidas en esta máquina
(macOS, Node 22), con `npm run build`, un proxy SSR del motor de parseo y `wc`/`comm` sobre los
ficheros. **Reproducible:** `npm run bench-chat` y los comandos de §2.7. Las cifras son de esta
máquina y cambian en cada run; lo que sostiene el plan es la forma de la curva, no el decimal.

---

## 1. Regla de la casa (lo que NO se toca)

- **D-E1 — Los shells siguen separados.** Cada motor tiene su `App`, `Sidebar`, `Composer` y su
  `lib/*` porque los protocolos son incompatibles (sidecar de Node por stdio en Pi, HTTP+SSE en
  opencode, servidores locales en llama/MLX). Un motor **no** importa `App.tsx`, `lib/pi.ts` ni
  `types/pi.ts` de otro. La identidad de cada shell es valor, no deuda.
- **D-E2 — Se comparte lo que no es identidad**: primitivas de UI (fila etiqueta/valor, sección,
  chip, cajón con asa de arrastre), librerías puras (`export`, `search`, `highlight`, `editDiff`,
  `attachmentsRefs`, `toolMeta`, `prefs`, `theme`) y el visor de archivos. La identidad de cada
  motor **no** se comparte.
- **D-E3 — La duplicación de paneles de datos se acepta solo si ya divergió.** Si dos copias
  dicen lo mismo con distinto origen de datos, se unifica el cajón y se deja el panel por motor.

## 2. Lo que se midió hoy

### 2.1 Ficheros más grandes (frontend)

| Fichero | Líneas |
|---|---|
| `src/opencode/App.tsx` | 2034 |
| `src/llama/App.tsx` | 1588 |
| `src/components/FilesPanel.tsx` | 1186 |
| `src/App.tsx` (Pi) | 1219 |
| `src/mlx/App.tsx` | 1166 |
| `src/llama/EnginePanel.tsx` | 951 |
| `src/opencode/lib/adapters.ts` | 766 |
| `src/llama/lib/api.ts` | 730 |
| `src/opencode/ConnectionDialog.tsx` | 696 |
| `src/components/Chat.tsx` | 651 |

Rust: `mlx.rs` 1518 · `llama.rs` 1402 · `mlx_download.rs` 1343 · `files.rs` 1285 · `lib.rs` 1161 ·
`llama_detect.rs` 1081.

### 2.2 Coste de render del chat (proxy SSR del motor de parseo: react-markdown 10 + remark-gfm 4; `npm run bench-chat`)

| Mensajes en el hilo | Render |
|---|---|
| 10 | 17,7 ms |
| 30 | 35,3 ms |
| 60 | 67,4 ms |
| 120 | 127,7 ms |

≈ **1 ms por mensaje**: el coste crece con el hilo, y `Chat` se renderiza **entero** en cada
vuelco de streaming (`STREAM_FLUSH_MS` = 100 ms). Con 60 mensajes y un turno largo, 10
renders/s ≈ 67 % de la CPU del hilo de UI consumida en re-render.

**Qué mide y qué no:** el proxy **no memoriza**, así que estas cifras son el **techo** de un
vuelco (parsear los 60 mensajes), no lo que la app paga hoy. En la app `Markdown` está memorizado
y solo se re-parsea el mensaje que cambia, así que un vuelco real se parece más a las cifras de
mensaje suelto de abajo. Lo que se paga en cada vuelco es: parsear el mensaje en curso + repintar
las filas que cambian (eso es E1). El número del webview hay que medirlo en la fase E1.

Parseo de un solo mensaje (mismo motor): 1,4 KB → 3,8 ms · 5,5 KB → 8,2 ms · 13,7 KB → 14,8 ms ·
34,3 KB → 38,7 ms. Es el **mismo orden de magnitud** que lo medido en la app (8 ms con 3,4 KB,
18 ms con 8,5 KB), pero no casa cifra a cifra: el proxy no lleva el mapa de componentes de
`Markdown.tsx` ni el resaltado de hljs, que es lo que acerca a la app a esos ~1 ms por mensaje.

Por eso el objetivo de E1 (**< 16 ms por vuelco con 60 mensajes**) es alcanzable sin tocar la
cadencia de 100 ms: con las filas memorizadas, el vuelco deja de ser «parsear todo el hilo».

### 2.3 Hooks y memorización

| Shell | `useState` | `useEffect` | `useMemo` | `useCallback` |
|---|---|---|---|---|
| Pi (`src/App.tsx`) | 38 | 9 | **0** | **4** |
| opencode (`src/opencode/App.tsx`) | 64 | 9 | 6 | 49 |
| llama (`src/llama/App.tsx`) | 44 | 9 | **0** | 30 |
| MLX (`src/mlx/App.tsx`) | 31 | 7 | **0** | 23 |

Método: ocurrencias textuales en el `App.tsx` de cada shell. Por directorio completo sale más
(hooks de `lib/*` y componentes): opencode 119/37/17/70, llama 52/16/0/33, MLX 37/9/0/23.

`React.memo` en **todo** `src/`: **1** (`Markdown`). `ToolCard`, `RunRow`, `CommandBlock`,
`ThinkingBlock`, `AttachmentChips` se reconstruyen en cada render.

Lo que **sí funciona hoy** es el memo de `Markdown`: solo recibe cadenas (`text` y `highlight`),
y para los mensajes que no cambian esas cadenas son iguales, así que durante el streaming solo se
re-parsea el mensaje en curso. Lo que no funciona es el resto del hilo: en Pi los handlers que
llegan a `Chat` no están memorizados (`openInFiles`, `src/App.tsx:696`; los 4 `useCallback` de Pi
son de terminal y adjuntos), así que en cuanto una fila reciba un callback su memo se caerá en
cada render.

### 2.4 Paquetes (medido con `npm run build`)

| Chunk | Minificado | gzip | Carga |
|---|---|---|---|
| `index-*.js` | 574 kB | 173 kB | arranque (React, react-markdown, 11 lenguajes de hljs, **49** iconos lucide en los ficheros de arranque, shell de Pi) |
| `codeMirror-*.js` | 769 kB | 268 kB | **diferido** (visor de archivos) |
| `xterm-*.js` | 329 kB | 82 kB | **diferido** (terminal) |
| `App-*.js` (3) | 41,8 / 72,2 / 130,8 kB | 13,3 / 19,9 / 34,7 kB | **diferidos** (opencode, llama, MLX) |
| `index-*.css` | 44 kB | 8,6 kB | arranque |

El troceado está bien: los tres motores diferidos y los dos pesos pesados (CodeMirror, xterm)
solo se cargan al abrir el panel. **No hay `manualChunks`**, y Vite avisa de un chunk > 500 kB.

### 2.5 Duplicación de paneles (líneas idénticas entre copias)

| Par | Pi | opencode | Líneas idénticas |
|---|---|---|---|
| `ProvidersPanel` | 226 | 227 | 33 (≈15 %) |
| `SettingsDialog` | 226 | 201 | 83 (≈38 %) |
| `SessionInfoPanel` | 217 | 306 | 88 (≈34 %) |

Método: `comm -12 <(sort a) <(sort b) | wc -l` (con líneas en blanco; sin blancos sale 20 / 71 / 72).
El porcentaje es sobre la **media** de los dos ficheros.

Lo idéntico es el **cajón y las primitivas** (`Row`, `Section`, `fmt`, asa de arrastre, cabecera,
copiar, cerrar), no el contenido: los paneles de proveedores leen de sitios incompatibles
(sidecar en Pi, HTTP en opencode). La ficha de sesión de llama reutilizó la compartida sin fork
(F10): eso es el modelo a seguir.

El alcance de E0a es **mayor** que esta tabla, porque las primitivas están copiadas en más sitios:
`SessionStats.tsx`, `Sidebar.tsx`, `utils.ts`, `llama/EnginePanel.tsx`, `mlx/EnginePanel.tsx`,
`opencode/lib/format.ts`. Y MLX no tiene ficha ni Ajustes: cuando se diga «los cuatro shells» hay
que leer «los que tienen paneles» (Pi, opencode, llama).

### 2.6 Otras señales

- **`STREAM_FLUSH_MS = 100` está definido en cuatro sitios** (`src/App.tsx:91`,
  `src/opencode/App.tsx:151`, `src/llama/lib/adapters.ts:27`, `src/mlx/lib/adapters.ts:23`).
- `tsconfig.json` tiene **`noUnusedLocals: false`** y **`noUnusedParameters: false`** (se apagaron
  para poder commitear por partes); no hay linter (F5).
- Vite avisa: `@tauri-apps/api/core` se importa **dinámicamente** en `main.tsx` y **estáticamente**
  en **14** ficheros (15 en total contando el dinámico) → el aviso de chunking es ruido que se quita
  usando **una sola vía**, no importándolo «una vez».
- No hay `content-visibility` en `src/` (0 ocurrencias): las filas fuera de pantalla del chat se
  pintan y se calcula su layout igualmente.
- `sampling.ts` y `sessions.ts` de llama y MLX comparten **59 y 87 líneas** sobre 120/82 y 126/146
  (`comm -12` con blancos; por LCS ordenado, 58 y 87) → **49 %** y **54 %** de la media
  (71 % y 69 % del fichero menor). Son el mismo concepto, dos implementaciones.

### 2.7 Cómo se reproduce cada cifra

- **Render del chat:** `npm run bench-chat` (`scripts/bench-chat.mjs`). Node no puede importar
  `Chat.tsx` (JSX), así que el proxy usa `react-markdown` + `remark-gfm` sin el mapa de
  componentes de `Markdown.tsx` ni hljs: por eso sale algo por debajo de las cifras de la app.
- **Líneas:** `wc -l` sobre los ficheros de §2.1.
- **Líneas idénticas:** `comm -12 <(sort a) <(sort b) | wc -l` (con blancos).
- **Hooks:** `grep -oh 'useState' src/App.tsx | wc -l` y lo mismo con `useEffect`, `useMemo`,
  `useCallback`.
- **Iconos:** `import { ... } from "lucide-react"` en los ficheros que van al chunk de arranque.
- **Chunks:** `npm run build` y `gzip -c dist/assets/<chunk> | wc -c`. `dist/` no está en el repo,
  así que las cifras de §2.4 son del build del 2026-11-23: hay que recompilar para comparar.

## 3. Diagnóstico

**Lo que está bien y no hay que tocar:**
- El reparto Rust/React (procesos en Rust, HTTP/SSE en React) y el protocolo `ready` determinista.
- El amortiguado de 100 ms: se evita `setMessages` por token, que era el problema gordo.
- Los chunks diferidos (CodeMirror, xterm, los tres motores no-Pi).
- `Chat` con `data-msg-id` por mensaje, `pinnedRef` para el auto-scroll, `Markdown` memorizado.

**Lo que duele, en orden de impacto:**
1. **`Chat` se renderiza entero en cada vuelco** y la curva es lineal con el tamaño del hilo
   (≈1 ms/mensaje en el techo sin memo). Con hilos largos el streaming consume la mayor parte del
   frame, pero lo que se paga **no** es el parseo de todo el hilo: con `Markdown` memorizado se paga
   el parseo del mensaje en curso + el repintado de las filas.
2. **Las filas memorizadas no existen**: solo `Markdown` es `memo`, y ese memo ya está funcionando.
   Lo que falta es memorizar las filas, y para eso hace falta que los handlers que llegan a `Chat`
   sean estables (en Pi, `openInFiles` no lo es).
3. **Ficheros monolíticos**: los cuatro `App.tsx` (1219–2034 líneas) mezclan conexión, chat,
   modelos, paneles, sesiones y diálogos; `FilesPanel` (1186) y `EnginePanel` de llama (951)
   también. No es un problema de rendimiento, es de **revisión de cambios**: cada función nueva
   entra en un fichero de 1500 líneas.
4. **Paneles de datos duplicados sin necesidad**: el cajón y las primitivas se copian tres veces
   en los paneles y ya divergieron (`fmt`, `Row` con firmas distintas). La divergencia es real, no
   teórica. Y son **más** que tres: las mismas primitivas están en `SessionStats`, `Sidebar`,
   `utils.ts` y los `EnginePanel` de llama y MLX (§2.5).
5. **Constantes y primitivas repartidas**: `STREAM_FLUSH_MS` en cuatro definiciones, `Row`/`Section`
   en los dos `SessionInfoPanel` y en los dos `EnginePanel`, `fmt`/`withThousands` en dos librerías.

## 4. Fases

### E0 — Primitivas y cajón compartidos (barato, sin riesgo)

> **Estado E0 (2026-12-11): cerrada por E0b; E0a/E0c descartados.** **E0b hecho** (commit `e07e56f`): `src/lib/stream.ts` es el dueño único de `STREAM_FLUSH_MS`; los cuatro shells lo importan de ahí y los `adapters.ts` de llama/MLX dejan de exportarlo (`grep -c "export const STREAM_FLUSH_MS" src/` = 1), **sin cambio de comportamiento** (mismo valor 100). **E0a y E0c NO proceden** — la premisa del plan era inexacta: los `Row`/`Section` **no son copias del mismo primitivo** sino diseños distintos a propósito (Pi: Row apilado + Section `border-t px-3` ámbar; opencode: Row en línea + Section `space-y-1.5` `font-mono`; llama: Row `<dt>/<dd>` con `tone`; MLX: Section `border-b px-4` mono zinc), **`Field`/`Chip` no existen** en el repo, y `SessionStats`/`Sidebar`/`utils.ts` no tienen esas primitivas. Unificarlos **cambiaría el aspecto** de varios paneles, algo que E0 prohíbe («sin cambio de comportamiento»). **E0c**: el arrastre sí está replicado (~7 ficheros) pero en **dos variantes** (sidebar agarra el borde derecho `clientX - left`; ficha/archivos el izquierdo `right - clientX`) y `EnginePanel` **no lo usa**; es comportamiento interactivo que tsc/build/QA no verifican, así que extraerlo a ciegas arriesga romper el redimensionado. Queda como **deuda aceptada** (duplicación de layout superficial y estable), no como pendiente.

| # | Qué | Criterio |
|---|---|---|
| E0a | `src/components/ui.tsx` con `Row`, `Section`, `Field`, `Chip` (únicos dueños) | Las usan los shells con paneles (Pi, opencode, llama) y `SessionInfoPanel`; desaparecen las copias locales, incluidas las de `SessionStats`, `Sidebar`, `utils.ts` y los `EnginePanel` de llama y MLX |
| E0b | `src/lib/stream.ts` con `STREAM_FLUSH_MS` (único dueño) | Los cuatro shells lo importan de ahí; `grep -c "export const STREAM_FLUSH_MS" src/` da **1** (los `adapters.ts` de llama y MLX dejan de exportarlo) |
| E0c | `src/components/Drawer.tsx` (cajón `absolute` + asa + cabecera + cerrar) | Lo usan `SessionInfoPanel`, `FilesPanel`, `EnginePanel`; el arrastre y el `clamp` quedan en un sitio |

Aquí «sin riesgo» significa **sin cambio de comportamiento**: los shells se tocan solo para importar
la primitiva o la constante. `npx tsc --noEmit`, `npm run build`, `npm run qa-llama-client` (15),
`cargo test` (150) limpios.

### E1 — Filas memorizadas (el mayor salto de rendimiento)

> **Estado E1 (2026-12-11): hecho (= F20).** **E1a**: `React.memo` en `ToolCard`, `CommandBlock`, `ThinkingBlock`, `AttachmentChips` y `RunRow`. Como `flushStream` (`App.tsx`) hace `next = [...prev]` y reemplaza **solo** el mensaje en streaming, los demás mensajes **mantienen su referencia**, así que las tarjetas históricas dejan de repintarse en cada vuelco de 100 ms. **E1b**: `openInFiles` con `useCallback` en Pi (deps `[]`: setters + ref estables) y opencode (deps `[filesRoot]`); `RunRow` deja el closure `onOpen` inline por un handler estable `expandRun(runKey, msgId)`. **E1c descartada**: los mensajes ya keyean por `m.id` (y `run.key` es el id del primero), y las claves internas de `AttachmentChips` son de una lista estática de adjuntos — `key={index}` es estable ahí; cambiarlas solo arriesga colisiones sin beneficio. **Aplazada** la extracción de la fila de mensaje de texto a componente propio: sus partes caras (`Markdown`, `ThinkingBlock`, `AttachmentChips`) ya quedan memoizadas, así que el beneficio marginal no justifica el refactor. La medición de la ganancia real sigue siendo manual (Web Inspector, hilo de 60 mensajes); `npm run bench-chat` mide el techo de parseo (sin memo), que E1 no toca.

| # | Qué | Criterio |
|---|---|---|
| E1a | `React.memo` en `ToolCard`, `RunRow`, `CommandBlock`, `ThinkingBlock`, `AttachmentChips` y la fila de mensaje de texto | Un mensaje que no cambia no se repinta |
| E1b | Memorizar el handler que llega a `Chat` en **Pi y opencode** (`openInFiles`, `src/App.tsx:696` y `src/opencode/App.tsx:358`) | Las filas memorizadas reciben props estables. En llama y MLX `Chat` no recibe callbacks, así que su memo ya vale sin tocar nada |
| E1c | Pasar de `key={index}` a `key` por id en `AttachmentChips` (`Chat.tsx:83/91/108`) | Los mensajes **ya** keyean por id (`key={m.id}` y `run.key` = id del primer mensaje de la racha), así que `messages.map` no re-monta al agrupar rachas |

Medir antes y después en la app con el **Web Inspector → Performance** (WebKitGTK y WKWebView lo
tienen en dev), con un hilo de 60 mensajes y un turno de ~10 s: objetivo **< 16 ms por vuelco**
de streaming. `npm run bench-chat` da la referencia de la curva (techo sin memo); con las filas
memorizadas el vuelco se parece a las cifras de mensaje suelto de §2.2, así que el objetivo es
factible sin tocar la cadencia de 100 ms.

### E2 — Coste del parseo durante el streaming

| Opción | Descripción | Coste |
|---|---|---|
| A — Adaptativo | `STREAM_FLUSH_MS` sube a 150–200 ms cuando el hilo pasa de ~60 mensajes | Mínimo cambio, pérdida de fluidez |
| B — Cola del Markdown | Durante el streaming se pintan los últimos ~3000 caracteres como Markdown y el resto como texto plano; al cerrar el mensaje, parseo completo | Mantiene fluidez, formato incompleto mientras escribe |
| C — Texto plano y Markdown al final | Durante el streaming `<pre>` con `white-space: pre-wrap`; Markdown solo en `message_end` | Cero parseo en vuelo; se ve el texto sin formato |

**D-E4:** elegir con la medición de E1 en la mano. Si E1 deja el vuelco por debajo de 16 ms en un
hilo de 60, **no hace falta B ni C**: la curva deja de importar. Si a 120 mensajes sigue por
encima, se aplica **B** (la que menos sacrifica fidelidad).

### E3 — `content-visibility` para las filas del chat

Una línea de CSS (`content-visibility: auto` + `contain-intrinsic-size`) convierte el pintado y el
layout del hilo largo en algo proporcional a lo visible. **No** reduce el trabajo de React: sigue
renderizando los mensajes, así que E3 es complementario de E1, no su sustituto.

Dos cosas que hay que comprobar antes de dar nada por supuesto:
- **Soporte en WebKitGTK/WebKit** (medir en la máquina de builds). Si no lo soporta, E3 se cierra
  como «no aplica en Linux» y se documenta. No se introduce con polyfill.
- **Que no rompa el auto-scroll**: con `contain-intrinsic-size` el `scrollHeight` es una estimación,
  y eso puede alterar el pinning (`pinnedRef`) y el botón «nuevos mensajes», que se basa en medir
  la distancia al final. Si E3 cambia esas medidas, se descarta para el chat y se deja solo en los
  paneles.

### E4 — División de los monolitos (estructura, no rendimiento)

Regla: **un hook por preocupación, por motor** (los hooks NO se comparten entre motores, porque
el protocolo es distinto), y **una sección por componente** en los paneles.

| Fichero | Dividido en |
|---|---|
| `src/opencode/App.tsx` | `useOpenCodeConnection`, `useOpenCodeChat`, `useOpenCodeModels`, `useOpenCodePanels`, `useOpenCodeWorktrees` + `StatusScreen` fuera |
| `src/llama/App.tsx` | `useLlamaEngine`, `useLlamaChat`, `useLlamaTools`, `useLlamaSessions` |
| `src/mlx/App.tsx` | `useMlxEngine`, `useMlxChat`, `useMlxSessions`, `useMlxContext` |
| `src/App.tsx` (Pi) | `usePiBridge`, `usePiChat`, `usePiModels`, `usePiAuth` |
| `src/llama/EnginePanel.tsx` | `GpuSection`, `CatalogSection`, `SamplingSection`, `FlagsSection`, `DownloadSection` |
| `src/components/FilesPanel.tsx` | `TabBar`, `EditorPane`, `useEditorFiles` (con `FileTree` que ya está separado) |
| Rust: `mlx.rs` | `mlx_server.rs` (proceso + handshake) y `mlx_catalog.rs` (catálogo y estados) |
| Rust: `src-tauri/src/lib.rs` | `commands.rs` (los `pi_*`), dejando `Bridge` en `bridge.rs` |

Criterio: ningún fichero de `src/` (frontend) por encima de **600 líneas**; `cargo test` (150) y `tsc`
limpios; **el comportamiento no cambia** (verificación manual de cada motor al final de cada ficha).

Con ese criterio también entran, y la tabla no los listaba: `src/components/Chat.tsx` (651, se
separa `buildRuns` + `RunRow` + `AttachmentChips`), `src/opencode/lib/adapters.ts` (766),
`src/llama/lib/api.ts` (730) y `src/opencode/ConnectionDialog.tsx` (696). En estos cuatro la división
es por secciones del módulo, no en hooks.

### E5 — Herramientas y avisos

> **Estado E5 (2026-12-11): implementado** (= F22). **E5a**: el `await import()` de `@tauri-apps/api/core` en `main.tsx` (ruta solo de dev) pasó a estático —ya entraba por `lib/engine.ts`— y el aviso de chunking por mezcla dinámico/estático desapareció. **E5b**: `manualChunks` en `vite.config.ts` con tres grupos exactos (`react`, `markdown` = react-markdown+remark y su árbol de 99 paquetes, `highlight`); **index 581→206 kB** (gzip 175→58), y CodeMirror/xterm/los `App-*` siguen diferidos. **E5c**: `noUnusedLocals`/`noUnusedParameters` a `true` (salieron 4 imports muertos: `UiTextMessage` en `search.ts`, `EMPTY_FLAGS`/`flagsActive`/`EMPTY_SAMPLING` en `llama/App.tsx`). Queda fuera el aviso >500 kB de CodeMirror (769 kB, diferido a propósito).

| # | Qué | Criterio |
|---|---|---|
| E5a | Una sola **vía** para `@tauri-apps/api/core` (hoy 1 import dinámico en `main.tsx` + 14 estáticos) | El aviso de Vite desaparece; se quita el `await import()` del arranque y el resto se queda estático |
| E5b | `manualChunks` para `react`/`react-dom`, `react-markdown`+`remark`, `highlight.js` | `index-*.js` por debajo de 400 kB; la carga de arranque de Pi baja (medir gzip) |
| E5c | Volver `noUnusedLocals`/`noUnusedParameters` a `true`, o linter (F5) | Los imports sin usar se detectan; se acabó el truco de commitear por partes |

### E6 — Unificación de lo que sí es lo mismo

| # | Qué | Criterio |
|---|---|---|
| E6a | `sampling.ts` de llama y MLX: núcleo compartido (`src/lib/sampling.ts`) + envoltorio por motor | Los dos motores usan la misma validación; `localStorage` sigue por motor |
| E6b | `SessionInfoPanel` de opencode sobre el compartido: opencode pasa sus filas extra como prop | El cajón y `Row`/`Section` dejan de estar duplicados; la ficha de opencode conserva subsesiones y agente |
| E6c | `SettingsDialog`: cajón de pestañas compartido, paneles por motor | El chrome (pestañas, `Esc`, clic fuera) vive una vez; Proveedores/MCP/Recursos siguen siendo de cada motor |

**D-E5:** `ProvidersPanel` **no** se unifica: 15 % de líneas idénticas, y el origen de datos es
incompatible. Es duplicación legítima.

## 5. Orden recomendado

1. **E0** (una tarde, cero riesgo) → deja las primitivas en un solo sitio y es requisito de E6.
2. **E1** (el salto de rendimiento real; se mide antes y después).
3. **E5a/E5b** (30 minutos, quitan ruido del build y baja el chunk de arranque).
4. **E4** (división; se hace de a uno, motor por motor, con verificación manual de cada uno).
5. **E2** solo si E1 no basta, y **E3** solo si WebKit lo soporta.
6. **E6** al final: solo cuando E0 esté en pie.

E1 y E4 se pueden alternar sin conflicto: E4 toca estructura, E1 toca render.

Dos lecturas de `pendientes.md` que conviene tener claras:
- **F20 = E1** (filas memorizadas). F17 es el caso del hilo largo y enlaza E1–E3: no es trabajo
  doble, E1 se hace una vez, cierra F20 y su medición decide si E2 hace falta.
- F17 dice «**E3 antes de virtualizar**»: el orden de esta lista se mantiene, y dentro de F17 el CSS
  se prueba antes de meter una librería de virtualización.

## 6. Fuera de alcance

- Unificar los shells, o crear un paquete `@pi-harness/ui` (M5-F1/F2 del `plan-mejoras-proyecto.md`):
  **D-E1** lo cierra. La duplicación de shells es decisión, no deuda.
- Virtualizar el chat con una librería (`react-virtualized`, `@tanstack/virtual`): E3 cubre el 90 %
  del caso con CSS, y una librería añade una dependencia y un scroll propio que pelea con la regla
  de `pinnedRef` y `data-msg-id` de la búsqueda.
- Web Workers para el parseo de Markdown: el coste es de React, no de CPU bruta, y el resultado
  llega desincronizado con el estado.
- Rust: optimizar el bridge (canales, JSON-lines). El cuello está en el render del webview.
- Tests de frontend (**F3**), linter (**F5**) y CI en PR (**F6**): planes propios, no de este.
