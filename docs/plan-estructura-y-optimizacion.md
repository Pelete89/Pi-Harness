# Plan de estructura y optimización de los motores

**Propósito:** revisar cómo están divididos los ficheros de los cuatro motores y dónde duele
de verdad el rendimiento, con **medidas**, y proponer fases. **No** es un plan de unificación:
la separación Pi ↔ opencode ↔ llama ↔ MLX es una decisión deliberada del proyecto.

**Actualizado:** 2026-11-23, sobre `df7fb72` (HEAD). Medidas hechas en esta máquina (macOS,
Node 22), con `npm run build`, un proxy SSR del `Chat` y `wc`/`comm` sobre los ficheros.

---

## 1. Regla de la casa (lo que NO se toca)

- **D-E1 — Los shells siguen separados.** Cada motor tiene su `App`, `Sidebar`, `Composer` y su
  `lib/*` porque los protocolos son incompatibles (sidecar de Node por stdio en Pi, HTTP+SSE en
  opencode, servidores locales en llama/MLX). Un motor **no** importa `App.tsx`, `lib/pi.ts` ni
  `types/pi.ts` de otro. La identidad de cada shell es valor, no deuda.
- **D-E2 — Se comparte lo que no es identidad**: primitivas de UI (fila etiqueta/valor, sección,
  chip, cajón con asa de arrastre), librerías puras (`export`, `search`, `highlight`, `editDiff`,
  `attachmentsRefs`, `toolMeta`, `prefs`, `theme`) y el visor de archivos. Comparte identidad no.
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

### 2.2 Coste de render del chat (proxy SSR con el motor real: react-markdown 10 + remark-gfm 4)

| Mensajes en el hilo | Render |
|---|---|
| 10 | 17,7 ms |
| 30 | 35,3 ms |
| 60 | 67,4 ms |
| 120 | 127,7 ms |

≈ **1 ms por mensaje**: el coste crece con el hilo, y `Chat` se renderiza **entero** en cada
vuelco de streaming (`STREAM_FLUSH_MS` = 100 ms). Con 60 mensajes y un turno largo, 10
renders/s ≈ 67 % de la CPU del hilo de UI consumida en re-render, y la cifra es de SSR: el
número del webview se mide en la fase E1 (el parseo de Markdown es el término dominante, así
que la forma de la curva es la misma).

Parseo de un solo mensaje (mismo motor): 1,4 KB → 3,8 ms · 5,5 KB → 8,2 ms · 13,7 KB → 14,8 ms ·
34,3 KB → 38,7 ms. Casaba con lo medido en la app (8 ms con 3,4 KB, 18 ms con 8,5 KB).

### 2.3 Hooks y memorización

| Shell | `useState` | `useEffect` | `useMemo` | `useCallback` |
|---|---|---|---|---|
| Pi (`src/App.tsx`) | 38 | 9 | **0** | **4** |
| opencode | 64 | 9 | 6 | 49 |
| llama | 44 | 9 | 30 → 0 | 30 |
| MLX | 31 | 7 | 0 | 23 |

`React.memo` en **todo** `src/`: **1** (`Markdown`). `ToolCard`, `RunRow`, `CommandBlock`,
`ThinkingBlock`, `AttachmentChips` se reconstruyen en cada render. En Pi, los handlers del shell
no están memorizados, así que ni `Markdown` puede aprovechar su memo cuando la app le pasa
callbacks nuevos.

### 2.4 Paquetes (medido con `npm run build`)

| Chunk | Minificado | gzip | Carga |
|---|---|---|---|
| `index-*.js` | 574 kB | 173 kB | arranque (React, react-markdown, 11 lenguajes de hljs, 40 iconos lucide, shell de Pi) |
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

Lo idéntico es el **cajón y las primitivas** (`Row`, `Section`, `fmt`, asa de arrastre, cabecera,
copiar, cerrar), no el contenido: los paneles de proveedores leen de sitios incompatibles
(sidecar en Pi, HTTP en opencode). La ficha de sesión de llama reutilizó la compartida sin fork
(F10): eso es el modelo a seguir.

### 2.6 Otras señales

- **`STREAM_FLUSH_MS = 100` está escrito en cuatro sitios** (`src/App.tsx`, `src/opencode/App.tsx`,
  `src/llama/lib/adapters.ts`, `src/mlx/lib/adapters.ts`).
- `tsconfig.json` tiene **`noUnusedLocals: false`** y **`noUnusedParameters: false`** (se apagaron
  para poder commitear por partes); no hay linter (F5).
- Vite avisa: `@tauri-apps/api/core` se importa **dinámicamente** en `main.tsx` y **estáticamente**
  en 16 ficheros → el aviso de chunking es ruido que se quita importándolo una vez.
- No hay `content-visibility` en `src/` (0 ocurrencias): las filas fuera de pantalla del chat se
  se pintan y se calcula su layout igualmente.
- `sampling.ts` y `sessions.ts` de llama y MLX comparten ~55 % de líneas (88 y 100 de diff sobre
  120/82 y 126/146): son el mismo concepto, dos implementaciones.

## 3. Diagnóstico

**Lo que está bien y no hay que tocar:**
- El reparto Rust/React (procesos en Rust, HTTP/SSE en React) y el protocolo `ready` determinista.
- El amortiguado de 100 ms: se evita `setMessages` por token, que era el problema gordo.
- Los chunks diferidos (CodeMirror, xterm, los tres motores no-Pi).
- `Chat` con `data-msg-id` por mensaje, `pinnedRef` para el auto-scroll, `Markdown` memorizado.

**Lo que duele, en orden de impacto:**
1. **`Chat` se renderiza entero en cada vuelco** y la curva es lineal con el tamaño del hilo
   (≈1 ms/mensaje). Con hilos largos el streaming consume la mayor parte del frame.
2. **Las filas memorizadas no existen**: solo `Markdown` es `memo`. Y en Pi, al no haber
   `useCallback`, ni siquiera eso se aprovecha.
3. **Ficheros monolíticos**: los cuatro `App.tsx` (1219–2034 líneas) mezclan conexión, chat,
   modelos, paneles, sesiones y diálogos; `FilesPanel` (1186) y `EnginePanel` de llama (951)
   también. No es un problema de rendimiento, es de **revolución de cambios**: cada función nueva
   entra en un fichero de 1500 líneas.
4. **Paneles de datos duplicados sin necesidad**: el cajón y las primitivas se copian tres veces
   y ya divergieron (`fmt`, `Row` con firmas distintas). La divergencia es real, no teórica.
5. **Constantes y primitivas repartidas**: `STREAM_FLUSH_MS` en cuatro sitios, `Row`/`Section` en
   dos, `fmt`/`withThousands` en dos.

## 4. Fases

### E0 — Primitivas y cajón compartidos (barato, sin riesgo)

| # | Qué | Criterio |
|---|---|---|
| E0a | `src/components/ui.tsx` con `Row`, `Section`, `Field`, `Chip` (únicos dueños) | Los cuatro shells y `SessionInfoPanel` las usan; desaparecen las copias locales |
| E0b | `src/lib/stream.ts` con `STREAM_FLUSH_MS` (único) | Los cuatro shells lo importan; `grep -c STREAM_FLUSH_MS` da 1 definición |
| E0c | `src/components/Drawer.tsx` (cajón `absolute` + asa + cabecera + cerrar) | Lo usan `SessionInfoPanel`, `FilesPanel`, `EnginePanel`; el arrastre y el `clamp` quedan en un sitio |

Sin tocar ningún shell: `npx tsc --noEmit`, `npm run build`, `npm run qa-llama-client` (15), `cargo test` (150) limpios.

### E1 — Filas memorizadas (el mayor salto de rendimiento)

| # | Qué | Criterio |
|---|---|---|
| E1a | `React.memo` en `ToolCard`, `RunRow`, `CommandBlock`, `ThinkingBlock`, `AttachmentChips`, y la fila de mensaje de texto | Un mensaje que no cambia no se repinta |
| E1b | `useCallback` en los handlers de Pi, llama y MLX (hoy 4 / 0 / 0) | Las filas memorizadas reciben props estables |
| E1c | Clave estable en la lista (`key` por `id`, no por índice) | `messages.map` no re-monta al agrupar rachas |

Medir antes y después en la app con el **Web Inspector → Performance** (WebKitGTK y WKWebView lo
tienen en dev), con un hilo de 60 mensajes y un turno de ~10 s: objetivo **< 16 ms por vuelco**
de streaming. El proxy SSR de §2.2 sirve como referencia de la forma de la curva.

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

Una línea de CSS (`content-visibility: auto` + `contain-intrinsic-size`) convierte el pintado del
hilo largo en algo proporcional a lo visible. **Pendiente de comprobar la implementación en
WebKitGTK/WebKit** (medir en la máquina de builds, no dar por supuesto): si no la soporta, E3 se
cierra como «no aplica en Linux» y se documenta. No se introduce con polyfill.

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

Criterio: ningún fichero de `src/` por encima de **600 líneas**; `cargo test` (150) y `tsc`
limpios; **el comportamiento no cambia** (verificación manual de cada motor al final de cada
ficha).

### E5 — Herramientas y avisos

| # | Qué | Criterio |
|---|---|---|
| E5a | `@tauri-apps/api/core` importado una sola vez en `main.tsx` | El aviso de Vite desaparece |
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
