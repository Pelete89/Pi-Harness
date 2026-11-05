# PROJECT KNOWLEDGE BASE

**Generated:** 2026-11-05
**Actualizado:** 2026-11-05 — fases 1–3 del plan de render (`react-markdown`, columna de lectura, auto-scroll, throttle de streaming).

Puntos de entrada para una sesión nueva: `README.md` (visión general), `docs/plan-chat-render.md` (plan por fases del chat y decisiones tomadas) y este archivo (arquitectura y trampas).

## OVERVIEW
Project: **PI // HARNESS** (`pi-harness`)
Native Linux/Ubuntu desktop app that provides a custom graphical harness for the **Pi coding agent**. It wraps the real Pi core package `@earendil-works/pi-coding-agent@1.5.0` (Node SDK) behind a Tauri v2 (Rust) desktop shell with a dark, industrial GNOME/Ubuntu-optimized UI.

Stack: **Tauri v2** (Rust, edition 2021, tokio) · **React 18** · **TypeScript (strict)** · **Tailwind CSS 3** · **Vite 5** · **react-markdown 10 + remark-gfm 4** (render del chat) · **highlight.js 11** (bloques de código) · **thinking** plegable · **Node 22+ sidecar** (esbuild bundle) · Pi core `@earendil-works/pi-coding-agent@1.5.0`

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
│   └── fixtures/
│       └── chat-casos.md       # conversación de prueba para verificar el render
├── pi-bridge/
│   └── piBridge.mjs            # GENERATED — esbuild output del sidecar (no editar a mano)
├── scripts/
│   └── gen-icon.mjs            # genera src-tauri/icons/icon.png
├── src/
│   ├── main.tsx                # React bootstrap
│   ├── App.tsx                 # estado global + efectos + layout (sidebar/chat/tools/composer)
│   ├── types.ts                # PiEvent, ReadyPayload, SessionInfo, ToolState, ModelInfo, ThinkingPayload…
│   ├── utils.ts                # timeAgo, toolSummary, copyToClipboard, READ_COLUMN
│   ├── index.css               # Tailwind + estilos base (dark-only)
│   ├── lib/
│   │   └── pi.ts               # wrappers de invoke() Tauri + suscripción a eventos
│   ├── components/
│   │   ├── Sidebar.tsx         # workspace, sesiones (JSONL), pie con modelo + thinking, fichas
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
    ├── Cargo.toml              # tauri 2, tokio (io-util,process,rt,sync,time)
    ├── tauri.conf.json         # devUrl :1421, ventana 1280×820, bundle deb+appimage, theme Dark
    ├── build.rs
    ├── icons/icon.png
    └── src/
        ├── main.rs             # bin entry → pi_harness_lib::run()
        └── lib.rs              # Bridge: spawnea sidecar, JSON/stdio, eventos; comandos pi_* y pi_open_url
```

## COMMANDS
| Action | Command |
|--------|---------|
| Install (JS) | `npm install` |
| Install (Rust deps) | sistema: GTK 3, `webkit2gtk-4.1`, cargo 1.99, rustc 1.99, node 24 (el sidecar se compila con `--target=node22`: Node 22+) |
| Build sidecar | `npm run build-sidecar` (esbuild → `pi-bridge/piBridge.mjs`) |
| Run (dev) | `npm run tauri-dev` (build-sidecar + `tauri dev`) |
| Typecheck | `npx tsc --noEmit` |
| Build (frontend) | `npm run build` (`tsc && vite build`) |
| Build (production) | `npm run tauri-build` (sidecar + `tauri build` → deb/appimage). Requiere el shim GNU cp en PATH (ver NOTES) |
| Check (Rust) | `cd src-tauri && cargo check` |
| Regenerate icon | `npm run gen-icon` |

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
* **Plan y estado del chat**: `docs/plan-chat-render.md` (fases 1–3 hechas, 4–7 pendientes)
* **Fixture de verificación visual**: `docs/fixtures/chat-casos.md`
* **Docs del core Pi**: `node_modules/@earendil-works/pi-coding-agent/docs/` (sdk.md, sessions)

## NOTES
* **Arquitectura clave — sidecar Node**: los comandos de Tauri son Rust y el core de Pi es un SDK de Node, por eso Rust spawnea `node pi-bridge/piBridge.mjs` como proceso hijo. **stdout del sidecar = solo JSON-lines del protocolo; stderr = diagnósticos.** Nunca imprimir en stdout fuera del protocolo.
* **Protocolo JSON/stdio**:
  * stdin (comandos): `init{workspace,mode}`, `new_session{workspace}`, `open_session{path,cwd}`, `prompt{text,behavior?:"steer"|"followUp"}`, `abort`, `list_sessions{workspace}`, `list_models`, `list_projects`, `set_model{provider,id}`, `get_thinking`, `set_thinking{level}`, `shutdown`.
  * stdout (eventos): `ready{sessionId,sessionFile,model,thinkingLevel,tools,transcript[]}` (entradas de texto `{role,text,thinking?,at?}` o de herramienta `{kind:"tool",toolId,name,args,isError,result,resultTruncated,at}`), `warn{message}`, `status{state:"busy"|"idle"}`, `agent_settled{aborted}`, `message_start{role}`, `text_delta`, `thinking_delta`, `message_end{role,text,thinking,at}`, `tool_start`/`tool_update`/`tool_end{id,name,isError,durationMs,result,resultTruncated}`, `sessions{sessions[]}`, `projects{home,projects[]}`, `models{current,models[]}`, `model_changed{provider,id,thinkingLevel}`, `thinking_state{level,available[]}`, `error{message}`. Rust emite además `bridge_exited` al morir el sidecar.
* **`ready` determinista**: `pi_init`, `pi_new_session` y `pi_open_session` **bloquean hasta recibir `ready`** del sidecar (oneshot channel en Rust) y devuelven el payload como respuesta del invoke. El bus de eventos (`pi://event`) se usa solo para streaming en vivo. No reintroducir dependencias de race entre `listen()` y `invoke()`.
* **Modelo y thinking siguen el mismo patrón**: `pi_list_models`, `pi_set_model`, `pi_get_thinking` y `pi_set_thinking` devuelven la respuesta en el propio invoke. `Bridge` guarda un `oneshot` por operación (`pending_models`, `pending_model_change`, `pending_thinking`) y el lector lo resuelve con el evento correspondiente (`take_pending`). Un `error` del sidecar se entrega al comando pendiente más antiguo. No lances dos comandos del mismo tipo a la vez: el segundo sobrescribe el canal del primero.
* **Ciclo de vida del reader**: cada `pi_init` spawnea una tarea lectora del stdout del sidecar y guarda su `JoinHandle` en `Bridge.reader`. Antes de re-iniciar el sidecar se aborta la lectora anterior (`reader.abort()`); si no, su stdout en EOF robaría el `pending_ready` nuevo y emitiría un `bridge_exited` espurio (race real al cambiar de workspace).
* **Resolución del sidecar en runtime**: Rust busca `pi-bridge/piBridge.mjs` relativo al cwd (`src-tauri/pi-bridge/…` o `src-tauri/../pi-bridge/…` = raíz del proyecto). Overrides: `PI_BRIDGE_PATH` (ruta exacta) y `PI_NODE_BIN` (binario node).
* **Puerto**: dev usa **1421** con `strictPort`. **NO tocar el puerto 1420** — lo usa otro proyecto (`prueba-Pi-Desktop-Qwen3.6-CPU-MOE`).
* **API real del core Pi** (no inventar APIs): `createAgentSession()`, `SessionManager.create/open/continueRecent/list`, `session.prompt()`, `session.subscribe()`, `session.dispose()`, `session.getActiveToolNames()`. Eventos internos del core: `agent_start`, `agent_settled`, `message_start/update/end`, `tool_execution_start/update/end`.
* **Shutdown graceful del sidecar**: `shutdown` o cierre de stdin ponen `shuttingDown`; el proceso solo sale cuando `inFlight === 0` (contador de comandos en vuelo). Al cerrar la ventana, Rust mata el hijo y el sidecar detecta el cierre de stdin.
* **Render del chat**: los mensajes se pintan con `components/Markdown.tsx` (`react-markdown@10` + `remark-gfm@4`, sin `rehype-raw`: el HTML del modelo se muestra como texto). El componente está memorizado; el mapa `components` concentra las clases Tailwind (h1–h4 mono, chips de código en línea, tablas en `overflow-x-auto` con `min-w-[6rem]` por celda, checkbox de tareas de solo lectura). Si un elemento nuevo aparece sin estilo, añadirlo a ese mapa (los colores de tokens de código son la excepción: viven en `index.css` como `.hljs-*`).
* **Bloques de código**: `components/CodeBlock.tsx` pinta cabecera (lenguaje o «texto») + botón copiar y el `<pre>` con scroll. `Markdown.tsx` le pasa lenguaje y texto leyendo el nodo hast hijo (`language-xxx`); no se parsea el Markdown a mano. Resaltado con `highlight.js/lib/core` y **11 lenguajes registrados explícitamente** (`LANGS`): añadir uno = import + entrada en `LANGS`/`ALIASES`. El `dangerouslySetInnerHTML` solo recibe HTML de hljs generado desde texto escapado, nunca HTML del modelo.
* **Razonamiento (`thinking`)**: el sidecar extrae los bloques `{type:"thinking"}` con `thinkingOf()` (separados de `textOf`, que sólo lee bloques `text`) y los manda en `transcriptOf` y en `message_end`; en vivo llegan como `thinking_delta` y `App.tsx` los acumula con `pushDelta("thinking", …)` en el mismo volcado de 100 ms. `Chat.tsx` pinta `components/Thinking.tsx` (plegado por defecto, se abre sólo mientras el modelo piensa sin texto, y respeta el toggle del usuario). Los turnos que sólo tienen razonamiento + `toolCall` aparecen como mensaje con bloque y cuerpo vacío hasta que llegue la fase 7.
* **Portapapeles**: `copyToClipboard()` en `src/utils.ts` (`navigator.clipboard` + fallback `textarea`/`execCommand`). En WebKitGTK exige **gesto de usuario**: un `.click()` programático no copia, así que el copiado solo se verifica con un clic real.
* **Streaming y coste de parseo**: cada token dispara re-render y re-parse completo del Markdown del mensaje (~8 ms con 3,4 KB, ~18 ms con 8,5 KB medidos). Por eso `App.tsx` **acumula los `text_delta` y los vuelca al estado cada `STREAM_FLUSH_MS` (100 ms)**, con volcado inmediato en `message_end`, `agent_settled` y al cambiar de sesión (`applyReady`). Cualquier flujo nuevo de tokens (p. ej. `thinking_delta`) debe usar el mismo `pushDelta`/`flushStream`; no volver a hacer `setMessages` por token.
* **Enlaces externos**: los clics en el chat se interceptan (`preventDefault`) y se abren con el comando Rust `pi_open_url` (`xdg-open`, solo `http`/`https`/`mailto`). La webview no debe navegar nunca: se perdería la app.
* **Herramientas en el hilo (fase 7)**: `UiMessage` es una unión `UiTextMessage | UiToolMessage` (`kind: "text" | "tool"`). `tool_start` inserta la tarjeta en `messages` en orden de llegada y `tool_end` la actualiza por `toolId`. **El mensaje del asistente en streaming se localiza por id (`streamMsgId`), no por posición**: con tarjetas intercaladas, el último elemento del array ya no es el mensaje en curso. El sidecar reconstruye el historial en `transcriptOf` con dos pasadas (resultados por `toolCallId`, luego `toolCall` en orden) y recorta resultados a **6000 caracteres** (`truncateResult`) marcando `resultTruncated`. `ToolStatus.tsx` queda solo como indicador de ejecución en curso (D-4); el historial está en el hilo.
* **Marcas de tiempo**: `message.timestamp` es **epoch ms** (el `timestamp` de la entrada JSONL es ISO y no se usa). El sidecar lo pasa como `at` en el transcript y en `message_end`; `App.tsx` sella con `Date.now()` los mensajes que nacen en vivo y `Chat.tsx` pinta `HH:mm` (`utils.hhmm`) a la derecha de la cabecera, con `title` completo. Si falta `at`, no se muestra nada.
* **Sesiones de Pi**: se leen de `~/.pi/agent/sessions/<encoded-cwd>/*.jsonl` (historial real del agente; el sidebar no inventa datos).
* **Debug en vivo**: lanzar con `nohup npm run tauri-dev > /tmp/pi-harness-dev.log 2>&1 &`; el log trae líneas `[bridge] <- …` (cada línea del protocolo) y `[pi-bridge] …` (stderr del sidecar). `tauri dev` hace watch de `src-tauri/` y recompila/relanza al editar Rust.
* **Build de producción** ejecutado: `npm run tauri-build` genera `src-tauri/target/release/bundle/deb/Pi Harness_0.1.0_amd64.deb` y `bundle/appimage/Pi Harness_0.1.0_amd64.AppImage` (incluye el fix de la race del reader). El flujo dev está verificado end-to-end (ready con modelo `deepseek-v4.1-flash`, lista de sesiones, streaming).
* **Bug del sistema — `cp` de uutils (Ubuntu 26.10)**: el sistema usa `coreutils-from-uutils` 0.12.0 como `/usr/bin/cp`, y su `cp --parents --target-directory` está roto (copia cada archivo sobre sí mismo → "same file"). El plugin gtk de linuxdeploy (bundle AppImage) lo usa y falla con `failed to run linuxdeploy`. **Fix**: el shim `~/.local/lib/coreutils-gnu-shim/bin/cp` (symlink a `/usr/bin/gnucp`, GNU coreutils 9.10 ya instalado). Para builds: `export PATH="$HOME/.local/lib/coreutils-gnu-shim/bin:$HOME/.cargo/bin:$PATH" && npm run tauri-build`. No afecta al flujo dev (`tauri dev` no usa linuxdeploy).
* **Selector de modelo y thinking**: `session.setModel()` y `session.setThinkingLevel()` solo afectan a la sesión actual (no cambian los defaults). Ambos se rechazan si el agente está ocupado. Los niveles admitidos dependen del modelo (`getAvailableThinkingLevels()`), por eso se recargan tras cada cambio de modelo. La lista de modelos viene de `session.modelRuntime.getAvailable()` (solo modelos con credenciales). Las modalidades de entrada de `pi-ai` 1.5.0 son solo `"text"` e `"image"`; no hay audio ni vídeo.
* **Desplegables**: el `<select>` nativo no abre su popup de forma fiable en WebKitGTK dentro de Tauri. Usa `components/Dropdown.tsx` (botón + lista, con bocadillo opcional por elemento, posicionado con `fixed` porque la lista tiene `overflow-y-auto`).
* **Cambios en el sidecar**: `npm run build-sidecar` regenera `pi-bridge/piBridge.mjs`, pero el proceso en marcha sigue con el código anterior hasta reiniciar la app o cambiar de workspace (`pi_init` relanza el sidecar). `tauri dev` no recompila el sidecar.
* **Matar la app de dev**: `pkill -f "tauri dev"` puede matar también el shell que lo ejecuta. Usa patrones que no se coincidan consigo mismos, p. ej. `pkill -f "[t]auri dev"`. Para lanzarla: `setsid nohup npm run tauri-dev > /tmp/pi-harness-dev.log 2>&1 < /dev/null & disown`.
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
* **Plan de render del chat**: **todas las fases (0–7) hechas**. Lo que venga después (edición de mensajes, exportar, búsqueda, temas claros) está fuera de alcance en `docs/plan-chat-render.md`; el detalle de cada fase, sus medidas y las decisiones D-1…D-5 están ahí.
* **Control de versiones**: repo git local (sin remoto), `main`. Identidad de commit local: `pelete <pelete@localhost>` (ajustar con `git config user.email`).
