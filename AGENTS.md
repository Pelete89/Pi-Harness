# PROJECT KNOWLEDGE BASE

**Generated:** 2026-11-05
**Actualizado:** 2026-11-05 — plan de render completo (fases 0–7), menú de opciones con export (N1), búsqueda (N2), tema claro/oscuro/sistema (N4) y tamaño de fuente; N3 (editar/reenviar) pendiente.

Puntos de entrada para una sesión nueva: `README.md` (visión general), `docs/plan-chat-render.md` (lo implementado del chat, con medidas y decisiones), `docs/plan-nuevas-funciones.md` (lo siguiente, aún sin implementar) y este archivo (arquitectura y trampas).

## OVERVIEW
Project: **PI // HARNESS** (`pi-harness`)
Native Linux/Ubuntu desktop app that provides a custom graphical harness for the **Pi coding agent**. It wraps the real Pi core package `@earendil-works/pi-coding-agent@1.5.0` (Node SDK) behind a Tauri v2 (Rust) desktop shell with a dark, industrial GNOME/Ubuntu-optimized UI.

Stack: **Tauri v2** (Rust, edition 2021, tokio) · **React 18** · **TypeScript (strict)** · **Tailwind CSS 3** · **Vite 5** · **react-markdown 10 + remark-gfm 4** (render del chat) · **highlight.js 11** (bloques de código) · **thinking** plegable · **gtk 0.18** (diálogos nativos) · **Node 22+ sidecar** (esbuild bundle) · Pi core `@earendil-works/pi-coding-agent@1.5.0`

## STRUCTURE
```
prueba-Pi-Desktop-Qwen3.8-27B-IQ3_S/
├── index.html                  # Vite entry
├── package.json                # scripts + deps (ver COMMANDS)
├── vite.config.ts              # port 1421, strictPort
├── tsconfig.json               # strict, ES2022; EXCLUDES src/backend
├── tailwind.config.js
├── README.md                   # visión general para humanos
├── docs/
│   ├── plan-chat-render.md     # plan del chat por fases + estado y decisiones
│   ├── plan-nuevas-funciones.md # propuesta (sin implementar): exportar, buscar, editar, tema claro
│   └── fixtures/
│       └── chat-casos.md       # conversación de prueba para verificar el render
├── pi-bridge/
│   └── piBridge.mjs            # GENERATED — esbuild output del sidecar (no editar a mano)
├── scripts/
│   ├── gen-icon.mjs            # genera src-tauri/icons/icon.png
│   ├── stage-sidecar.mjs       # copia el sidecar y las deps de Pi a src-tauri/sidecar/ (lo llama build-sidecar)
│   ├── macos-fetch-node.mjs    # Node oficial 22.23.4 por arquitectura → src-tauri/binaries/ (+ lipo)
│   ├── macos-build.sh          # macOS: PATH fijo + Node empaquetado + tauri build universal
│   └── release.sh              # compila y publica la release en la plataforma actual (ver NOTES)
├── src/
│   ├── main.tsx                # React bootstrap
│   ├── App.tsx                 # estado global + efectos + layout (sidebar/chat/tools/composer)
│   ├── types.ts                # PiEvent, ReadyPayload, SessionInfo, ToolState, ModelInfo, ThinkingPayload…
│   ├── utils.ts                # timeAgo, hhmm/fullDate, toolSummary, copyToClipboard, READ_COLUMN
│   ├── index.css               # Tailwind + estilos base (dark-only)
│   ├── lib/
│   │   └── pi.ts               # wrappers de invoke() Tauri + suscripción a eventos
│   ├── components/
│   │   ├── Sidebar.tsx         # proyectos (dropdown + AÑADIR), sesiones (JSONL), modelo/thinking, fichas
│   │   ├── Chat.tsx            # lista de mensajes, auto-scroll anclado, botón «nuevos mensajes»
│   │   ├── Markdown.tsx        # react-markdown + remark-gfm con el estilo de la app
│   │   ├── CodeBlock.tsx       # bloque de código: cabecera, copiar, resaltado hljs
│   │   ├── Thinking.tsx        # razonamiento del modelo, bloque plegable
│   │   ├── ToolCard.tsx        # tarjeta de herramienta intercalada en el hilo
│   │   ├── ToolStatus.tsx      # indicador de herramientas en ejecución (el historial va en el hilo)
│   │   └── Dropdown.tsx        # desplegable propio (NO <select> nativo): modelo y thinking
│   └── backend/
│       └── piBridge.ts         # SOURCE del sidecar Node (protocolo JSON/stdio)
└── src-tauri/
    ├── Cargo.toml              # tauri 2, tokio, tauri-plugin-dialog 2.8, tauri-plugin-opener 2.7
    ├── tauri.conf.json         # devUrl :1421, ventana 1280×820, bundle deb+appimage, resources sidecar/
    ├── tauri.macos.conf.json   # solo macOS: app+dmg, icns, externalBin node, firma ad hoc, macOS 11+
    ├── Info.plist              # solo macOS: permisos TCC de Escritorio, Documentos y Descargas
    ├── build.rs
    ├── capabilities/default.json # core:default para la ventana main
    ├── icons/                  # icon.png (Linux); icon.icns (macOS)
    ├── binaries/               # GENERADO (ignorado): Node empaquetado, lo prepara macos-fetch-node.mjs
    ├── sidecar/                # GENERADO (ignorado): pi-bridge + node_modules de Pi (stage-sidecar.mjs)
    └── src/
        ├── main.rs             # bin entry → pi_harness_lib::run()
        └── lib.rs              # Bridge + comandos pi_*, resolución de Node, PATH, diálogos, RunEvent::Exit
```

## COMMANDS
| Action | Command |
|--------|---------|
| Install (JS) | `npm install` |
| Install (Rust deps) | sistema: GTK 3, `webkit2gtk-4.1`, cargo 1.99, rustc 1.99, node 24 (el sidecar se compila con `--target=node22`: Node 22+). Diálogos y enlaces usan `tauri-plugin-dialog` y `tauri-plugin-opener` (Rust), sin GTK propio; en Linux, GTK 3 lo necesita el plugin de diálogo. |
| Build sidecar | `npm run build-sidecar` (esbuild → `pi-bridge/piBridge.mjs`) |
| Run (dev) | `npm run tauri-dev` (build-sidecar + `tauri dev`) |
| Typecheck | `npx tsc --noEmit` |
| Build (frontend) | `npm run build` (`tsc && vite build`) |
| Build (production, Linux) | `npm run tauri-build` (sidecar + `tauri build` → deb/appimage). Requiere el shim GNU `cp` en PATH (ver NOTES) |
| Check (Rust) | `cd src-tauri && cargo check` |
| Regenerate icon | `npm run gen-icon` |
| Node empaquetado (macOS) | `node scripts/macos-fetch-node.mjs` (una vez; lo necesitan `tauri dev` y `tauri build`) |
| Build (production, macOS) | `scripts/macos-build.sh` (universal, .app + .dmg); `TARGET=aarch64-apple-darwin scripts/macos-build.sh` para arm64 |
| Release: crear | `scripts/release.sh --version X.Y.Z` (o sin `--version` para que pregunte) |
| Release: adjuntar en la otra plataforma | `git pull && scripts/release.sh --attach` |
| Release: simular / sin publicar | `scripts/release.sh --dry-run` · `scripts/release.sh --no-publish` |

No hay suite de tests. Verificación = `npm run build` + `cargo check` + arrancar `npm run tauri-dev` y comprobar el log (ver NOTES).

En shells no interactivas `cargo` puede no estar en PATH: `export PATH="$HOME/.cargo/bin:$PATH"` antes de `cargo check` o `npm run tauri-dev`.

## CODING STANDARDS
* **Language**: TypeScript `strict: true`, target ES2022, `jsx: react-jsx`, `noEmit`. Rust edition 2021, async con tokio.
* **Style (frontend)**: componentes functionales + hooks; estado centralizado en `App.tsx` (props down); UI **dark-only, industrial**: fondo `zinc-950`, acento `amber-400`, etiquetas monospace, sin light mode. El texto del chat usa `text-sm leading-relaxed` y la columna compartida `READ_COLUMN` (en `src/utils.ts`).
* **Style (Rust)**: estado global `Arc<Mutex<Bridge>>` (State de Tauri); comandos `#[tauri::command]` async devolviendo `Result<T, String>` (los síncronos como `pi_open_url` también devuelven `Result<(), String>`); la tarea lectora del sidecar se spawnea por proceso hijo y re-emite cada línea JSON como evento `pi://event`.
* **Rules**: `src/backend/` está **excluido de tsconfig** (se bundea aparte con esbuild, `--external:@earendil-works/pi-coding-agent`). No hay linter/formatter configurado; mantener el estilo existente. Los comentarios y la UI están en español; los nombres de símbolos en inglés.

## WHERE TO LOOK
* **Source (UI)**: `src/App.tsx` (estado y efectos), `src/components/` (`Chat.tsx`, `Markdown.tsx`, `Sidebar.tsx`)
* **Source (bridge Rust)**: `src-tauri/src/lib.rs`
* **Source (sidecar/core Pi)**: `src/backend/piBridge.ts`
* **Config Tauri**: `src-tauri/tauri.conf.json`
* **Estilos**: `src/index.css` (base Tailwind) y las clases del mapa de `Markdown.tsx`
* **Plan y estado del chat**: `docs/plan-chat-render.md` (fases 0–7 hechas)
* **Siguiente propuesta (sin implementar)**: `docs/plan-nuevas-funciones.md` (exportar, búsqueda, edición/reenvío, tema claro)
* **Fixture de verificación visual**: `docs/fixtures/chat-casos.md`
* **Docs del core Pi**: `node_modules/@earendil-works/pi-coding-agent/docs/` (sdk.md, sessions)

## NOTES
* **Arquitectura clave — sidecar Node**: los comandos de Tauri son Rust y el core de Pi es un SDK de Node, por eso Rust spawnea `node pi-bridge/piBridge.mjs` como proceso hijo. **stdout del sidecar = solo JSON-lines del protocolo; stderr = diagnósticos.** Nunca imprimir en stdout fuera del protocolo.
* **Protocolo JSON/stdio**:
  * stdin (comandos): `init{workspace,mode}`, `new_session{workspace}`, `open_session{path,cwd}`, `prompt{text,behavior?:"steer"|"followUp"}`, `abort`, `list_sessions{workspace}`, `list_models`, `list_projects`, `set_model{provider,id}`, `get_thinking`, `set_thinking{level}`, `get_stats`, `shutdown`.
  * stdout (eventos): `ready{sessionId,sessionFile,model,thinkingLevel,tools,transcript[]}` (entradas de texto `{role,text,thinking?,at?}` o de herramienta `{kind:"tool",toolId,name,args,isError,result,resultTruncated,at}`), `warn{message}`, `status{state:"busy"|"idle"}`, `agent_settled{aborted}`, `message_start{role}`, `text_delta`, `thinking_delta`, `message_end{role,text,thinking,at}`, `tool_start`/`tool_update`/`tool_end{id,name,isError,durationMs,result,resultTruncated}`, `sessions{sessions[]}`, `projects{home,projects[]}`, `models{current,models[]}`, `model_changed{provider,id,thinkingLevel}`, `thinking_state{level,available[]}`, `stats{sessionId,tokens{input,output,cacheRead,cacheWrite,total},cost,contextUsage{tokens,contextWindow,percent},userMessages,assistantMessages,toolCalls,toolResults,totalMessages}` (también dentro de `ready`), `error{message}`. Rust emite además `bridge_exited` al morir el sidecar.
* **Comandos que no pasan por el sidecar**: `pi_open_url` y `pi_pick_folder` los resuelve Rust directamente (no tocan el protocolo). El resto son envoltorios del protocolo JSON del sidecar.
* **`ready` determinista**: `pi_init`, `pi_new_session` y `pi_open_session` **bloquean hasta recibir `ready`** del sidecar (oneshot channel en Rust) y devuelven el payload como respuesta del invoke. El bus de eventos (`pi://event`) se usa solo para streaming en vivo. No reintroducir dependencias de race entre `listen()` y `invoke()`.
* **Modelo y thinking siguen el mismo patrón**: `pi_list_models`, `pi_set_model`, `pi_get_thinking` y `pi_set_thinking` devuelven la respuesta en el propio invoke. `Bridge` guarda un `oneshot` por operación (`pending_models`, `pending_model_change`, `pending_thinking`) y el lector lo resuelve con el evento correspondiente (`take_pending`). Un `error` del sidecar se entrega al comando pendiente más antiguo. No lances dos comandos del mismo tipo a la vez: el segundo sobrescribe el canal del primero.
* **Ciclo de vida del reader**: cada `pi_init` spawnea una tarea lectora del stdout del sidecar y guarda su `JoinHandle` en `Bridge.reader`. Antes de re-iniciar el sidecar se aborta la lectora anterior (`reader.abort()`); si no, su stdout en EOF robaría el `pending_ready` nuevo y emitiría un `bridge_exited` espurio (race real al cambiar de workspace).
* **Resolución del sidecar en runtime**: `bridge_script` busca `piBridge.mjs` en este orden: `PI_BRIDGE_PATH`, `resource_dir()/sidecar/pi-bridge/` (producción), `src-tauri/sidecar/` (dev) y rutas heredadas del proyecto. `npm run build-sidecar` genera el bundle con esbuild y después `scripts/stage-sidecar.mjs` copia Pi y sus dependencias de producción conservando la estructura de `node_modules` (ESM no usa NODE_PATH). Overrides: `PI_BRIDGE_PATH` (ruta exacta) y `PI_NODE_BIN` (binario node, salta la búsqueda).
* **Puerto**: dev usa **1421** con `strictPort`. **NO tocar el puerto 1420** — lo usa otro proyecto (`prueba-Pi-Desktop-Qwen3.6-CPU-MOE`).
* **API real del core Pi** (no inventar APIs): `createAgentSession()`, `SessionManager.create/open/continueRecent/list/forkFrom`, `session.prompt()`, `session.subscribe()`, `session.dispose()`, `session.getActiveToolNames()`. Eventos internos del core: `agent_start`, `agent_settled`, `message_start/update/end`, `tool_execution_start/update/end`.
* **Árbol de sesión**: `session.sessionManager` (expuesto en `AgentSession`) da `getBranch()`, `getEntries()`, `getEntry(id)`, `getLeafId()`, `branch(branchFromId)`, `createBranchedSession(leafId)`, `appendContextEdit(targetId, replacement)`. La sesión es un árbol `id`/`parentId`: ramificar **no borra** la rama anterior del JSONL. Tras ramificar hay que llamar a `session.refreshContext()` para que el contexto del modelo siga a la hoja nueva (es la base de la fase N3 del plan de nuevas funciones).
* **Shutdown graceful del sidecar**: `shutdown` o cierre de stdin ponen `shuttingDown`; el proceso solo sale cuando `inFlight === 0` (contador de comandos en vuelo). Al salir de la app (`RunEvent::Exit`, también al cerrar la última ventana y con ⌘Q) Rust mata el hijo; si la app muere de golpe, el sidecar detecta el cierre de stdin.
* **Render del chat**: los mensajes se pintan con `components/Markdown.tsx` (`react-markdown@10` + `remark-gfm@4`, sin `rehype-raw`: el HTML del modelo se muestra como texto). El componente está memorizado; el mapa `components` concentra las clases Tailwind (h1–h4 mono, chips de código en línea, tablas en `overflow-x-auto` con `min-w-[6rem]` por celda, checkbox de tareas de solo lectura). Si un elemento nuevo aparece sin estilo, añadirlo a ese mapa (los colores de tokens de código son la excepción: viven en `index.css` como `.hljs-*`).
* **Bloques de código**: `components/CodeBlock.tsx` pinta cabecera (lenguaje o «texto») + botón copiar y el `<pre>` con scroll. `Markdown.tsx` le pasa lenguaje y texto leyendo el nodo hast hijo (`language-xxx`); no se parsea el Markdown a mano. Resaltado con `highlight.js/lib/core` y **11 lenguajes registrados explícitamente** (`LANGS`): añadir uno = import + entrada en `LANGS`/`ALIASES`. El `dangerouslySetInnerHTML` solo recibe HTML de hljs generado desde texto escapado, nunca HTML del modelo.
* **Razonamiento (`thinking`)**: el sidecar extrae los bloques `{type:"thinking"}` con `thinkingOf()` (separados de `textOf`, que sólo lee bloques `text`) y los manda en `transcriptOf` y en `message_end`; en vivo llegan como `thinking_delta` y `App.tsx` los acumula con `pushDelta("thinking", …)` en el mismo volcado de 100 ms. `Chat.tsx` pinta `components/Thinking.tsx` (plegado por defecto, se abre sólo mientras el modelo piensa sin texto, y respeta el toggle del usuario). Los turnos que sólo tienen razonamiento + `toolCall` aparecen como mensaje con el bloque de razonamiento y, debajo, las tarjetas de herramientas (fase 7).
* **Portapapeles**: `copyToClipboard()` en `src/utils.ts` (`navigator.clipboard` + fallback `textarea`/`execCommand`). En WebKitGTK exige **gesto de usuario**: un `.click()` programático no copia, así que el copiado solo se verifica con un clic real.
* **Streaming y coste de parseo**: cada token dispara re-render y re-parse completo del Markdown del mensaje (~8 ms con 3,4 KB, ~18 ms con 8,5 KB medidos). Por eso `App.tsx` **acumula los `text_delta` y los vuelca al estado cada `STREAM_FLUSH_MS` (100 ms)**, con volcado inmediato en `message_end`, `agent_settled` y al cambiar de sesión (`applyReady`). Cualquier flujo nuevo de tokens (p. ej. `thinking_delta`) debe usar el mismo `pushDelta`/`flushStream`; no volver a hacer `setMessages` por token.
* **Enlaces externos**: los clics en el chat se interceptan (`preventDefault`) y se abren con el comando Rust `pi_open_url` (`tauri-plugin-opener` desde Rust, solo `http`/`https`/`mailto`; la validación está en Rust). La webview no debe navegar nunca: se perdería la app.
* **Herramientas en el hilo (fase 7)**: `UiMessage` es una unión `UiTextMessage | UiToolMessage` (`kind: "text" | "tool"`). `tool_start` inserta la tarjeta en `messages` en orden de llegada y `tool_end` la actualiza por `toolId`. **El mensaje del asistente en streaming se localiza por id (`streamMsgId`), no por posición**: con tarjetas intercaladas, el último elemento del array ya no es el mensaje en curso. El sidecar reconstruye el historial en `transcriptOf` con dos pasadas (resultados por `toolCallId`, luego `toolCall` en orden) y recorta resultados a **6000 caracteres** (`truncateResult`) marcando `resultTruncated`. `ToolStatus.tsx` queda solo como indicador de ejecución en curso (D-4); el historial está en el hilo.
* **Tema (claro/oscuro/sistema, N4)**: los colores **no** se renombraron a nombres semánticos. La escala `zinc` y los acentos de `tailwind.config.js` apuntan a variables CSS (`rgb(var(--zinc-800) / <alpha-value>)`) y `src/index.css` define dos juegos de tripetas `r g b`: `:root` (oscuro) y `:root[data-theme="light"]`, donde la escala se **invierte** (`zinc-950` = fondo, `zinc-100` = texto). Consecuencia: se sigue escribiendo `bg-zinc-900` / `text-zinc-300` como siempre, y a la vez cualquier tono nuevo debe existir en **los dos** bloques de variables o no compilará el color. El tema se aplica en `src/main.tsx` **antes del primer render** (`applyTheme(getStoredTheme())`) para no ver el destello contrario; `src/lib/theme.ts` persiste en `localStorage` (`pi-harness:theme`, por defecto `system`), sigue a `prefers-color-scheme` en vivo y sincroniza la decoración de la ventana con `getCurrentWindow().setTheme()` (permiso `core:window:allow-set-theme`; `tauri.conf.json` tiene `"theme": null`).
* **Menú de opciones**: `components/OptionsMenu.tsx` (botón `⋮` de la cabecera del sidebar) se monta en `App.tsx` y llega al sidebar por `headerAction`. Contiene: búsqueda (N2), export (N1), **Ajustes** (abre `components/SettingsDialog.tsx`) y el conmutador de tema (3 estados, no cierra el menú). Las entradas sin `onSelect` se muestran como `PRONTO`.
* **Ajustes y tamaño de fuente**: el diálogo (`SettingsDialog.tsx`, `role="dialog"`, cierra con `Esc` o clic fuera) alberga el tamaño de fuente; el estado y el efecto viven en `App.tsx` y la persistencia en `src/lib/prefs.ts` (`FONT_STEPS` 90–140 %, `DEFAULT_FONT` 110 %, `loadFont`/`applyFont`, clave `pi-harness:font`). Se aplica al `font-size` de `<html>`, así que escala todo lo que está en `rem`; **por eso los micro-textos se escriben en `rem`** (`text-[0.6875rem]`, no `text-[10px]`: con px fijo no escalaban).
* **Export de la conversación (N1)**: `src/lib/export.ts` (`exportMarkdown`/`exportJson`/`suggestedFileName`). El fichero lo escribe **Rust** (`pi_save_text`: diálogo `save_file` del plugin + `std::fs::write`, nombre saneado a `[A-Za-z0-9-_.]`); la cadena viaja entera por IPC. `Copiar como Markdown` usa `copyToClipboard()` y necesita clic real (WebKitGTK).
* **Búsqueda en el chat (N2)**: estado local en `Chat.tsx` (teclear no re-renderiza `App`), atajo global `Ctrl+F`/`⌘F` y `searchRequest` para abrirla desde el menú. `src/lib/search.ts` compara sin acentos ni mayúsculas. El salto usa `data-msg-id`, y centra el primer `<mark>` del mensaje (o el mensaje si no hay marca) + destello `ring-amber-500/60`.
* **Resaltado de coincidencias (N2)**: `src/lib/highlight.ts` normaliza sin diacríticos **manteniendo un mapa de índices al texto original** (`findRanges`/`splitParts`), así `nino` marca `niño` y se respeta el texto tal cual. Lo consumen dos vías: `components/Highlighted.tsx` (texto plano: razonamiento y tarjetas de herramienta) y el plugin rehype de `Markdown.tsx` (que **no** entra en `code`/`pre`). El acento visual es `MARK_CLASS` (ámbar translúcido + anillo), compartido por ambos. **Solo el mensaje activo recibe `highlight`** para no re-parsear el hilo; `ThinkingBlock`/`ToolCard` se despliegan solos cuando llevan coincidencia (si no, quedaría oculta).
* **Paneles redimensionables y superpuestos**: **ni el sidebar ni la ficha ocupan layout**, así que ajustar su ancho **no mueve ni refluye el chat**. Ambos son `absolute` (`inset-y-0`, `z-30`, `border` + `shadow-2xl` + `bg-zinc-950/95` + `backdrop-blur`) y se ajustan arrastrando su borde interior (asa de 6 px, `cursor: col-resize`, `GripVertical` al pasar el ratón), **en vivo**, con *pointer events* sobre `window` y bloqueando la selección de texto. Claves de layout en `App.tsx`: las dos barras son `absolute inset-y-0` (sidebar `left-0`, ficha `right-0`) y **ninguna reserva espacio** en el chat: la columna central se centra respecto a la **ventana**, no al hueco libre, así que abrir/cerrar o redimensionar las barras **no mueve el chat** (era el requisito). Ambas van de borde a borde en vertical (la ficha también llega al fondo, igual que el sidebar). Con los anchos habituales las barras solo pisan el margen vacío de `READ_COLUMN`; si se ensanchan mucho, se superponen al texto (decisión asumida). Variantes descartadas antes: hueco fijo de 320 px (chat descentrado), paddings con los anchos reales (el chat se recentraba al redimensionar) y barras en el flujo `flex` (el chat se movía en cada `pointermove`). Anchuras en `localStorage` (`pi-harness:sidebarWidth`, `pi-harness:infoWidth`), acotadas por `clampSidebarWidth` (240–620 px) y `clampInfoWidth` (300–900 px) en `src/lib/prefs.ts`; el CSS (`max-w-[85%]`) recorta si la ventana encoge.
* **Ficha de la sesión (panel lateral derecho, superpuesto)**: botón `PanelRight` dentro del cuadro de prompt (esquina superior derecha) que abre `components/SessionInfoPanel.tsx` como **drawer flotante** de `26rem` (`max-w-[85%]`, `border-l`, `shadow-2xl`, `bg-zinc-950/95` + `backdrop-blur`, scroll propio) pegado al borde derecho del área de chat. Es `absolute` dentro del contenedor `relative` que envuelve solo el chat, así que **no mueve ni estrecha el hilo** y no tapa el compositor ni el pie de estadísticas (el botón sigue accesible). Se cierra con la ✕ del panel o con el mismo botón. **Es redimensionable**: el asa de 6 px del borde izquierdo (`cursor: col-resize`) arrastra con *pointer events* y ajusta el `width` en px (= `borde derecho del contenedor − clientX`, acotado por `clampInfoWidth` entre 300 px y lo que deje 320 px al chat); el ancho se persiste en `localStorage` (`pi-harness:infoWidth`, `loadInfoWidth`/`saveInfoWidth` en `lib/prefs.ts`). El `aside` **no** scrollea: la cabecera queda fija y solo el cuerpo hace scroll, para el asa no se desplace. Muestra fichero de la sesión (con botón de copiar), id, nombre, estado, cwd, fechas de creación/modificación (de la entrada del sidebar que casa con `activePath`), modelo/thinking/contexto y consumo (turnos, tools, tokens, caché, coste). Es 100 % datos que ya tiene `App`: si un campo no está, se pinta `—`; no inventa nada.
* **Pie de estadísticas (contexto, tokens y gasto)**: `components/SessionStats.tsx`, **dentro del bloque del compositor y justo debajo del cuadro de prompt**, con el ancho de `READ_COLUMN` (antes iba al fondo de la columna a todo lo ancho y el sidebar lo tapaba al ensancharse). Los datos los pone el core, no la UI: el sidecar llama a `session.getSessionStats()` (contexto estimado para compactar, tokens con caché y `cost` acumulado en USD) y emite un evento `stats` en `ready`, tras cada `message_end` del asistente, en `agent_settled` y al abortar; también se puede pedir con el comando `get_stats`. No hay comando Rust nuevo: los eventos `stats` llegan por `pi://event` y `App` los guarda en `stats`. La barra de contexto se pone roja ≥90 % y ámbar ≥70 %.
* **Marcas de tiempo**:
 `message.timestamp` es **epoch ms** (el `timestamp` de la entrada JSONL es ISO y no se usa). El sidecar lo pasa como `at` en el transcript y en `message_end`; `App.tsx` sella con `Date.now()` los mensajes que nacen en vivo y `Chat.tsx` pinta `HH:mm` (`utils.hhmm`) a la derecha de la cabecera, con `title` completo. Si falta `at`, no se muestra nada.
* **Diálogos nativos**: `pi_pick_folder` usa `tauri-plugin-dialog` desde Rust (`app.dialog().file().pick_folder(...)`, ventana padre `main`, carpeta de partida con `set_directory`) y devuelve el resultado por `oneshot` con timeout de 600 s. No hay código GTK propio. `pi_save_text` (N1) seguirá el mismo patrón con `save`.
* **Selector de proyecto**: el desplegable lista los workspaces con sesiones guardadas (`pi_list_projects`) más el actual aunque no tenga ninguna. `AÑADIR` abre el diálogo nativo de carpetas y simplemente hace `changeWorkspace(dir)`: al inicializar la sesión en ese cwd se crea su carpeta en `~/.pi/agent/sessions/` y el proyecto aparece en la lista. No hay registro de proyectos propio.
* **Sesiones de Pi**: se leen de `~/.pi/agent/sessions/<encoded-cwd>/*.jsonl` (historial real del agente; el sidebar no inventa datos).
* **Debug en vivo**: lanzar con `nohup npm run tauri-dev > /tmp/pi-harness-dev.log 2>&1 &`; el log trae líneas `[bridge] <- …` (cada línea del protocolo) y `[pi-bridge] …` (stderr del sidecar). `tauri dev` hace watch de `src-tauri/` y recompila/relanza al editar Rust.
* **Build de producción** ejecutado: `npm run tauri-build` genera `src-tauri/target/release/bundle/deb/Pi Harness_0.1.0_amd64.deb` y `bundle/appimage/Pi Harness_0.1.0_amd64.AppImage` (incluye el fix de la race del reader). El flujo dev está verificado end-to-end (ready con modelo `deepseek-v4.1-flash`, lista de sesiones, streaming).
* **Bug del sistema — `cp` de uutils (Ubuntu 26.10)**: el sistema usa `coreutils-from-uutils` 0.12.0 como `/usr/bin/cp`, y su `cp --parents --target-directory` está roto (copia cada archivo sobre sí mismo → "same file"). El plugin gtk de linuxdeploy (bundle AppImage) lo usa y falla con `failed to run linuxdeploy`. **Fix**: el shim `~/.local/lib/coreutils-gnu-shim/bin/cp` (symlink a `/usr/bin/gnucp`, GNU coreutils 9.10 ya instalado). Para builds: `export PATH="$HOME/.local/lib/coreutils-gnu-shim/bin:$HOME/.cargo/bin:$PATH" && npm run tauri-build`. No afecta al flujo dev (`tauri dev` no usa linuxdeploy).
* **Selector de modelo y thinking**: `session.setModel()` y `session.setThinkingLevel()` solo afectan a la sesión actual (no cambian los defaults). Ambos se rechazan si el agente está ocupado. Los niveles admitidos dependen del modelo (`getAvailableThinkingLevels()`), por eso se recargan tras cada cambio de modelo. La lista de modelos viene de `session.modelRuntime.getAvailable()` (solo modelos con credenciales). Las modalidades de entrada de `pi-ai` 1.5.0 son solo `"text"` e `"image"`; no hay audio ni vídeo.
* **Desplegables**: el `<select>` nativo no abre su popup de forma fiable en WebKitGTK dentro de Tauri. Usa `components/Dropdown.tsx` (botón + lista, con bocadillo opcional por elemento, posicionado con `fixed` porque la lista tiene `overflow-y-auto`).
* **Cambios en el sidecar**: `npm run build-sidecar` regenera `pi-bridge/piBridge.mjs`, pero el proceso en marcha sigue con el código anterior hasta reiniciar la app o cambiar de workspace (`pi_init` relanza el sidecar). `tauri dev` no recompila el sidecar.
* **Matar la app de dev**: `pkill -f "tauri dev"` puede matar también el shell que lo ejecuta. Usa patrones que no se coincidan consigo mismos, p. ej. `pkill -f "[t]auri dev"`. Para lanzarla: `setsid nohup npm run tauri-dev > /tmp/pi-harness-dev.log 2>&1 < /dev/null & disown`. En macOS no existe `setsid`: `nohup npm run tauri-dev > /tmp/pi-harness-dev.log 2>&1 < /dev/null & disown`.
* **Verificación de UI**: no hay tests de interfaz. En Wayland no hay `xdotool` (ni `wtype`) y GNOME bloquea la captura por D-Bus (`org.gnome.Shell.Screenshot`, tanto pantalla como ventana), así que la única vía es el portal `org.freedesktop.portal.Screenshot`.
  * **Regla: las capturas de UI se hacen de la ventana**, no de la pantalla completa — la pantalla arrastra otras apps que ensucian la revisión y se pierde el detalle del layout.
  * Ventana: `gdbus call --session --dest org.freedesktop.portal.Desktop --object-path /org/freedesktop/portal/desktop --method org.freedesktop.portal.Screenshot.Screenshot "" "{'interactive': <true>}"` → abre el diálogo de captura de GNOME, donde el usuario elige la ventana o la zona. Archivo: `~/Imágenes/Capturas de pantalla/Captura desde <fecha>.png` (sin extensión `Screenshot*`).
  * Pantalla completa (solo si la ventana no está disponible): mismo comando con `{'interactive': <false>}` → archivo `~/Imágenes/Screenshot*.png`, sin intervención del usuario.
  * La llamada devuelve enseguida un `objectpath`; el PNG aparece unos segundos después y **en carpetas distintas según el modo**. Al esperar el archivo, vigilar la carpeta correcta (`~/Imágenes/Capturas de pantalla/` para ventana, `~/Imágenes/` para pantalla), no `Screenshot*.png` en ambos casos.
  * Al disparar la captura, indicar en el mensaje qué ventana elegir (p. ej. «Pi // HARNESS»); es fácil acabar capturando el terminal.
  * Las capturas de prueba hay que borrarlas al terminar (dejar solo las referencias del usuario).
  * Si hace falta ver el layout a pantalla completa, subir temporalmente `width`/`height` en `src-tauri/tauri.conf.json` (p. ej. 2540×1340): `tauri dev` recompila y relanza solo; revertir al terminar.
* **Fixture de render del chat**: `docs/fixtures/chat-casos.md` cubre los casos que hay que verificar en cada fase del plan `docs/plan-chat-render.md` (párrafos, listas, tabla GFM, código con/sin lenguaje, texto sin espacios, HTML del modelo, error). Para verla sin ensuciar una sesión real, renderizar `Chat` con dos mensajes (usuario y asistente) en un `main.tsx` temporal y revertirlo después.
* **Bancos de pruebas temporales**: para verificar auto-scroll o streaming sin gastar llamadas al modelo, se monta un `src/Dev*.tsx` que renderiza `Chat` con datos falsos (y opcionalmente inyecta deltas por `pushDelta` desde `App.tsx`), se lanza un `main.tsx` temporal y se revierte. **Ojo**: si el usuario cambia de sesión mientras tanto, `applyReady` reemplaza `messages` y descarta el buffer, así que la captura puede caer sobre otro transcript. Borrar siempre el `Dev*.tsx` y restaurar `main.tsx` al terminar.
* **Plan de render del chat**: **todas las fases (0–7) hechas**. El detalle de cada fase, sus medidas y las decisiones D-1…D-5 están en `docs/plan-chat-render.md`. Las cuatro funciones que quedaron fuera (exportar, búsqueda, editar/reenviar, tema claro) tienen su propio plan **sin implementar**: `docs/plan-nuevas-funciones.md` (fases N1–N4, decisiones D-6…D-12). No empezarlas sin leerlo: N3 exige refactorizar `transcriptOf` sobre la rama activa del `SessionManager`.
* **Node empaquetado y PATH (macOS, D-M3/D-M4/D-M9)**: `resolve_node` busca en este orden `PI_NODE_BIN` → `Contents/MacOS/node` (junto al ejecutable, fijado en `EXE_DIR` al arrancar) → `src-tauri/binaries/node-<triple>` (dev) → directorios del PATH del sidecar → rutas típicas. Exige `node -v` ≥ 22.19 (límite de 20 s, porque la primera ejecución de un binario recién creado tarda varios segundos). Cada candidato rechazado deja `se descarta` en el log. El sidecar recibe el PATH de `$SHELL -lic` (con marcadores, para leer `~/.zshrc`, donde está p. ej. `~/.pi/agent/bin` con `rg`) más los directorios de Homebrew y del sistema. Así el agente ve `git`, `rg` y `npm` aunque la app se abra desde el Dock.
* **Binarios generados**: `src-tauri/binaries/` (Node por arquitectura y universal) y `src-tauri/sidecar/` (staging de Pi) no se versionan. `tauri-build` exige los ficheros de `externalBin`: en macOS, `scripts/macos-fetch-node.mjs` debe ejecutarse antes de cualquier build. `externalBin` vive solo en `tauri.macos.conf.json`, porque en Linux ese binario no existe.
* **Configuración por plataforma**: `tauri.<plataforma>.conf.json` se fusiona con JSON Merge Patch. Los arrays (`targets`, `icon`, `externalBin`, `resources`) se **reemplazan**, no se suman: hay que repetirlos completos en el archivo de plataforma.
* **Firma en uso propio**: `signingIdentity: "-"` (ad hoc) y `hardenedRuntime: false` (D-M11). Con *hardened runtime* activo, la *library validation* impide cargar el `.node` de `pi-tui` sin la misma firma de equipo. La firma de distribución y la notarización (M4) están diferidas.
* **No automatizar el teclado en la app con sesiones reales**: la app restaura la última sesión al arrancar y un Return envía el prompt al modelo de esa sesión. Para pruebas de UI usa una carpeta y una sesión de prueba, o hazlas a mano.
* **Simular el arranque desde el Dock**: `env -i HOME="$HOME" /usr/bin/open "<ruta>/Pi Harness.app"` lanza la app con el entorno mínimo de launchd; `ps -Ewwo command= -p <pid>` muestra su entorno. Para salir: `osascript -e 'tell application "Pi Harness" to quit'` (⌘Q). Para cerrar la ventana, System Events (`process "pi-harness"`, necesita permiso de accesibilidad); la app no es scriptable para cerrar ventanas.
* **Rebote elástico en WKWebView**: si el documento se desplaza al hacer scroll al final de un contenedor, el rebote de macOS se propaga a la ventana. Por eso `html, body, #root` tienen `overflow: hidden; overscroll-behavior: none` y los contenedores de scroll (chat, sidebar) llevan `overscroll-contain`. Un contenedor nuevo con scroll debe llevar `overscroll-contain`.
* **Entornos de compilación**: hay dos máquinas y cada una compila sus paquetes (no hay compilación cruzada).
  * **macOS** (arm64, macOS 27): build y releases de `.app`/`.dmg`. Rust vía Homebrew rustup; el Node de la app es el oficial 22.23.4 que descarga `macos-fetch-node.mjs`.
  * **Linux** (Ubuntu 26.10 x86_64, hostname `pelete-EliteMini-Series`): build y releases de `.deb`/`.AppImage`. Node del sistema (24.19, cumple `>=22.19`), `npm` de apt, Rust por rustup en `~/.cargo`, GTK 3 y webkit2gtk-4.1 por apt. La IP es dinámica: el 2026-11-06 pasó de `192.168.1.138` a `192.168.1.140` al cambiar el adaptador de red. Si deja de responder, comprobar la IP antes de tocar nada de SSH.
  * El repo clonado en Linux está en `~/Pi-Harness`; las builds dejan `target/` con bundles de versiones anteriores (el script los ignora, ver abajo).
* **Releases: flujo de dos pasos** (`scripts/release.sh`). Una release es única y lleva los paquetes de las dos plataformas, así que una máquina la crea y la otra adjunta:
  1. `scripts/release.sh --version X.Y.Z` → valida la versión, la escribe en **cuatro** ficheros (`src-tauri/tauri.conf.json`, `package.json`, `package-lock.json` y la línea `version` de `[package]` en `src-tauri/Cargo.toml`), compila, commitea (`release: vX.Y.Z`), etiqueta y crea la release con sus paquetes.
  2. En la otra máquina: `git pull && scripts/release.sh --attach` → comprueba que el repo está al día y que la etiqueta existe en el remoto, compila y sube sus paquetes (`gh release upload --clobber`).
  * Requiere rama `main` limpia. `--attach` no cambia versión ni commitea.
  * Solo se suben los paquetes **más recientes que un fichero marcador** creado antes de compilar: así no se publican bundles antiguos que quedan en `target/`.
  * Publicación: usa `gh` si está autenticado; si no, la API de GitHub con `GITHUB_TOKEN`. `gh` está instalado y autenticado en las dos máquinas. La clave SSH sirve para Git, pero **no** para crear releases.
  * `--dry-run` muestra el plan sin tocar nada; `--no-publish` compila y etiqueta sin crear la release.
* **Cuidado con `$VAR…` en bash**: los puntos suspensivos pegados al nombre de la variable se leen como parte de él (`$PLATFORM…` → «unbound variable»). Usar `${VAR}…`.
* **GitHub Actions: solo manual**. `.github/workflows/build.yml` compila en Actions, pero **cuesta dinero** (macOS 0,062 USD/min; GitHub Free incluye 12 USD/mes de cómputo y 500 MB de artefactos). Solo se dispara con `workflow_dispatch`, nunca al etiquetar, a propósito: las releases se hacen con `scripts/release.sh`.
* **`~/.ssh/known_hosts`: no borrar entradas sin pedir permiso**. Al cambiar de IP una máquina se añade la nueva y se conservan las anteriores; la decisión de limpiar es del usuario.
* **Control de versiones**: remoto privado `Pelete89/Pi-Harness` (GitHub, por SSH). **Solo existe la rama `main`** (las antiguas `m1-plataforma` y `macos` estaban contenidas en ella y se borraron en local y en el remoto el 2026-11-06); las dos máquinas trabajan sobre `main` con su propio worktree. Identidad de commit: `pelete <g3spelete@gmail.com>` (el historial se reescribió con ella antes del primer push).
