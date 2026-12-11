# PI // HARNESS

Aplicación de escritorio nativa para **Linux/Ubuntu** (GNOME/Wayland) y **macOS 11+**
(Apple Silicon e Intel) que proporciona un harness gráfico minimalista para agentes de
código. Integra el core nativo `@earendil-works/pi-coding-agent@1.6.0` dentro de una app
**Tauri v2** (Rust + WebKitGTK en Linux, WKWebView en macOS), con UI oscura industrial, y
lleva un **segundo motor** — [opencode](https://opencode.ai) — conmutable en caliente desde
la cabecera del sidebar.

## Características

- **Sidebar de sesiones**: lista el historial real de Pi (`~/.pi/agent/sessions/<workspace>/*.jsonl`),
  con selector de proyecto (directorio) y creación de sesiones nuevas. El sidebar es
  **redimensionable** arrastrando su borde.
- **Chat con streaming**: texto en vivo del agente (`text_delta`), columna de lectura con ancho
  máximo, auto-scroll que respeta la lectura y render **Markdown** (GFM: tablas, listas de tareas,
  citas, bloques de código con cabecera, botón de copiar y resaltado de sintaxis) con
  `react-markdown` + `highlight.js`. El razonamiento del modelo se muestra plegado.
- **Herramientas en el hilo**: cada ejecución (`read`, `bash`, `edit`, `write`, …) aparece como tarjeta
  plegable en el orden real, con argumentos, resultado (recortado si es enorme), duración y estado.
  El panel inferior queda solo como indicador de lo que se está ejecutando.
- **Búsqueda en el chat** (`Ctrl+F` / `⌘F`): contador de coincidencias, salto al mensaje y resaltado
  dentro del texto (también en el razonamiento y en los resultados de herramientas), insensible a
  mayúsculas y acentos.
- **Export de la conversación**: copiar como Markdown o guardar `.md` / `.json` con el diálogo nativo.
- **Menú de opciones** (`⋮` en la cabecera): búsqueda, export, ajustes y conmutador de tema.
- **Ajustes → Recursos**: skills que el core cargó para la sesión (usuario, proyecto, `.agents/skills`
  y paquetes) con su descripción, origen y ruta copiable, más los diagnósticos del cargador
  (`SKILL.md` inválidos, colisiones).
- **Proveedores y credenciales** (`Ajustes → Proveedores`): lista los 42 proveedores con su estado
  real, permite conectar por **API key** u **OAuth** (flujos del `/login` del CLI: navegador,
  device code y pegar URL), **comprobar la clave antes de guardarla** con una petición mínima
  (1 token; si falla, no se guarda) y desconectar. Escribe en el mismo
  `~/.pi/agent/auth.json` que el CLI.
- **Tema** oscuro / claro / sistema, persistido y aplicado antes del primer render, y **tamaño de
  fuente** global (90–140 %).
- **Ficha de la sesión**: panel lateral superpuesto y redimensionable con fichero, id, fechas,
  modelo, thinking y consumo.
- **Pie de estado** bajo el prompt: contexto usado sobre la ventana del modelo (con barra), tokens
  de entrada/salida y de caché, y **gasto acumulado** de la sesión en USD.
- **Control del agente**:
  - `ENTER` → `session.prompt()`
  - con el agente ocupado, escribir envía un **STEER** (interrumpe el turno actual y redirige)
  - `ABORTAR` → `session.abort()`
- **Terminal integrada** (botón en el cuadro del prompt): PTY real con `xterm`, job control y Ctrl+C,
  `fit` al redimensionar y cierre limpio del grupo de procesos. Disponible en **los dos motores**
  (en Pi el PTY lo gestiona Rust; en opencode, su servidor).
- **Panel de cambios**: en Pi muestra el **working tree** del proyecto (`git status`/`git diff` desde
  Rust, solo lectura, con topes y avisos); en opencode, el **diff del último turno** con revert.
- **Panel de archivos** (los dos motores): árbol perezoso del workspace con pestañas, lectura y
  **edición** con resaltado CodeMirror (carga diferida), `Ctrl/⌘+S` con detección de conflictos,
  `Ctrl/⌘+P` para ir a archivo y creación de archivos. Solo el workspace y solo texto; avisa al
  cerrar pestañas, cambiar de proyecto/motor o cerrar la app con cambios sin guardar.
- **Adjuntos** (los dos motores): botón ✛ con selector nativo de ficheros y **arrastrar-y-soltar** sobre
  la ventana. Las **imágenes** se envían inline al modelo (re-codificadas en el webview: máx. 2000 px,
  JPEG q82, tope 20 MiB); el resto viaja como **referencia** (chip con nombre y tamaño, y la ruta en el
  prompt para que el agente la lea con `read`). Las miniaturas siguen en el hilo al reabrir la sesión
  (con tope acumulado de 10 MiB; si se excede, `[imagen no cargada]`). El modelo sin modalidad `image`
  bloquea las imágenes con aviso; `! comando` no admite adjuntos.
- **Catálogo de modelos** (los dos motores): el selector del sidebar lleva un botón **REFRESCAR**
  que vuelve a consultar el catálogo. En Pi va por el comando `refresh_models` del sidecar
  (tope de 15 s, cancelable; recálculo de los niveles de thinking; si el modelo activo desaparece,
  **se avisa sin cambiarlo**); el botón es un menú que además permite refrescar **un solo proveedor**
  (F7). En opencode vuelve a llamar a `GET /api/model`, y además los eventos
  `credential.updated`, `credential.switched` e `integration.updated` del servidor lo refrescan solos
  con **debounce de 400 ms**. Medido: el servidor de opencode **no** cachea el catálogo, así que un
  cambio en `opencode.json` se ve sin reiniciar nada. QA: `npm run qa-bridge-refresh` (driver del
  sidecar con `HOME` temporal y sin red).
- **Estado del runtime**: modelo activo, nivel de thinking, ID de sesión, busy/idle.
- **Segundo motor: opencode** (conmutador `pi | opencode` bajo el título): chat propio con
  streaming SSE, permisos, cola/steer, **modelos gratis** de OpenCode Zen, variantes
  («thinking»), ficha de sesión, paleta `/` de comandos y skills, compactación, shell `!`,
  **terminal PTY** integrada (xterm), **formularios** del agente, **diff y revert** por turno,
  **proveedores y login** (API key probada antes de guardar, OAuth con device code),
  **subagentes** y **agentes** (`build`/`plan`), estado de **MCP** y **worktrees** del proyecto.
- **Tercer motor: llama.cpp** (conmutador `pi | opencode | llama`): inferencia **local** con
  GGUF. El paquete lleva solo la **base** (loader + CPU, ~24 MB); los plugins de GPU
  (Vulkan/ROCm) se descargan desde la app con consentimiento, hash verificado y espacio
  libre comprobado, y se quedan en `~/.local/share/pi-harness/llama/<versión>/<backend>/`.
  Chat en vivo por SSE con razonamiento, `tok/s` reales y cancelación; sesiones propias en
  JSONL con el formato de Pi; catálogo de modelos con carga/soltar; **herramientas**
  (`read`, `list`, `search`, `write`, `edit`, `shell`) ejecutadas por la app con permisos
  **por proyecto** (`shell` pregunta siempre); y **panel del motor** con detección de GPU en
  tres estados (compatible ahora / hace falta descargar / no soportado), botón **PROBAR** y
  descarga de modelos desde Hugging Face.
- **Cuarto motor: MLX** (conmutador `pi | opencode | llama | mlx`, solo macOS Apple Silicon):
  inferencia con `mlx_lm.server` en un entorno propio que instala la app (con consentimiento;
  uv + mlx-lm fijados). Los modelos viven en la caché estándar de Hugging Face, así que un
  modelo ya descargado se reutiliza. Catálogo con el estado de cada entrada, chat en vivo con
  razonamiento, sesiones propias y panel del motor con descarga y muestreo. Sin herramientas
  en esta versión.

## Arquitectura

```
┌────────────────────────────── Tauri v2 (Rust) ──────────────────────────────┐
│  React 18 + TypeScript + Tailwind (webview: WebKitGTK / WKWebView)          │
│                                                                              │
│  ┌────────────┐  invoke()   ┌─────────────────────────────┐                 │
│  │ src/App.tsx ├────────────►│ src-tauri/src/lib.rs        │                 │
│  │ src/lib/pi │◄────────────┤  Bridge: Arc<Mutex<Bridge>> │                 │
│  └────────────┘  pi://event └──────────────┬──────────────┘                 │
└─────────────────────────────────────────────┼────────────────────────────────┘
                                              │ JSON-lines sobre stdio
                                              ▼
                              ┌───────────────────────────────┐
                              │ node pi-bridge/piBridge.mjs   │
                              │ (sidecar, bundeado con        │
                              │  esbuild desde src/backend)   │
                              │                               │
                              │ @earendil-works/             │
                              │ pi-coding-agent@1.6.0        │
                              └───────────────────────────────┘
```

- Los comandos de Tauri son **Rust**; el core de Pi es un SDK de **Node**. Por eso Rust
  spawnea un **sidecar Node** como proceso hijo.
- **stdout del sidecar = solo JSON-lines del protocolo**; diagnósticos van a **stderr**.
- Los comandos que (re)crean sesión (`pi_init`, `pi_new_session`, `pi_open_session`)
  **bloquean hasta el evento `ready`** del sidecar y devuelven su payload (diseño
  determinista, sin races de eventos). El bus de eventos se usa solo para streaming.
- **opencode no es una librería**: Rust lanza `opencode serve --stdio --port 0` como proceso
  hijo (handshake `{"url": …}`, contraseña generada por la app) y **React habla HTTP + SSE**
  con él. El shell de opencode vive en `src/opencode/` y se carga con `React.lazy`, así que
  el chunk de Pi no crece. Solo un motor está vivo a la vez.

### Protocolo JSON/stdio

| Dirección | Comandos / eventos |
|-----------|--------------------|
| stdin → sidecar | `init{workspace,mode}` · `new_session{workspace}` · `open_session{path,cwd}` · `prompt{text,behavior?:"steer"\|"followUp"}` · `abort` · `list_sessions{workspace}` · `list_models` · `refresh_models{providers?,timeoutMs?}` (refresco del catálogo) · `set_model{provider,id}` · `get_thinking` · `set_thinking{level}` · `list_projects` · `get_stats` · `shutdown` |
| sidecar → stdout | `ready{sessionId,sessionFile,model,thinkingLevel,tools,transcript,stats}` · `status{state:"busy"\|"idle"}` · `text_delta` · `thinking_delta` · `message_end` · `tool_start`/`tool_update`/`tool_end` · `sessions{sessions[]}` · `projects{home,projects[]}` · `models{current,models[]}` · `model_changed` · `thinking_state{level,available[]}` · `stats{tokens,cost,contextUsage}` · `error{message}` |
| Rust → frontend | `bridge_exited` (además de reemitir cada línea de stdout como `pi://event`) |

## Requisitos

- **Node** ≥ 22.19 (lo exige Pi).
- **Rust/cargo** (1.99.1 verificado en las dos máquinas; compila también con 1.95).

**Linux/Ubuntu**: GTK 3 + webkit2gtk-4.1 (deps de Tauri v2) y GTK 3 para el plugin de diálogos:

```bash
sudo apt install libgtk-3-dev libwebkit2gtk-4.1-dev build-essential
```

**macOS 11+**: Xcode Command Line Tools y los targets `aarch64-apple-darwin` y
`x86_64-apple-darwin` (`rustup target add …`). No hace falta instalar Node: la app lleva
dentro el Node oficial 22.23.4 (lo descarga `scripts/macos-fetch-node.mjs`), así arranca
también desde el Dock, sin el PATH del shell.

En Linux tampoco: el paquete incluye su Node como **`usr/bin/pi-harness-node`** (nombre propio
para no pisar el `/usr/bin/node` del sistema), así que **convive sin conflicto** con el paquete
`nodejs`/`npm` de la distribución.

## Desarrollo

```bash
npm install                 # deps JS (incluye @earendil-works/pi-coding-agent)
npm run tauri-dev           # build del sidecar + tauri dev (Vite en :1421)
```

Antes del primer `tauri dev`/build hacen falta los binarios que el bundle mete dentro
(`externalBin`): el Node oficial (`node scripts/linux-fetch-node.mjs` en Linux,
`node scripts/macos-fetch-node.mjs` en macOS) y el de opencode
(`node scripts/fetch-opencode.mjs`, idempotente y con SHA-256). La versión de opencode
está en un solo sitio, `src-tauri/engines/bundled.json`, y de ahí la leen el script de
descarga, Rust y la comprobación del frontend. Los scripts de build de
producción ya los preparan solos.

Otros comandos:

| Acción | Comando |
|--------|---------|
| Compilar solo el sidecar | `npm run build-sidecar` |
| Lint / formato (Biome) | `npm run lint` · `npm run format` |
| Build frontend (lint + tsc + vite) | `npm run build` |
| Check Rust | `cd src-tauri && cargo check` |
| Regenerar icono | `npm run gen-icon` |

> **Puerto**: el dev usa **1421** con `strictPort` (el 1420 está reservado por otro proyecto).

## Producción

Cada plataforma compila sus propios paquetes (no hay compilación cruzada):

**Linux**

```bash
scripts/linux-build.sh                    # .deb + .AppImage (PATH de cargo + shim de cp)
scripts/linux-build.sh --bundles deb      # solo .deb (argumentos para `tauri build`)
```

Equivale a `npm run tauri-build`, pero sin las dos trampas de Ubuntu: añade `~/.cargo/bin`
al PATH (en shells no interactivas `cargo` no está) y, si `/usr/bin/cp` es el de uutils, pone
delante el shim de GNU (`~/.local/lib/coreutils-gnu-shim/bin/cp`), sin el que el AppImage falla
en linuxdeploy.

**macOS**

```bash
scripts/macos-build.sh                  # universal (arm64 + x86_64): .app + .dmg
scripts/macos-arm64-build.sh            # nativo Apple Silicon (~mitad de tamaño)
scripts/macos-build.sh --arm64 --bundles app   # solo el .app, sin .dmg
```

`--arm64` (o `TARGET=aarch64-apple-darwin`) compila **solo** `aarch64-apple-darwin` y
pasa `--arch arm64` a los dos fetch: no descarga la slice x86_64 del Node ni la de
opencode y se salta el `lipo`, así que tampoco hace falta Rosetta ni el target x86_64
de Rust. Medido: `.app` **398 MB** y `.dmg` **153 MB** (universal: 750 MB / 298 MB), y
el `.dmg` se llama `Pi Harness_<versión>_aarch64.dmg`. Las **releases** siguen siendo
universales (`scripts/release.sh` llama al script sin banderas).

El Node oficial (22.23.4), el binario de **opencode** y la **base de llama.cpp** (loader + CPU,
release fijada `b12521`) van dentro de la app (`.deb` **209 MB** en x86_64), y se verifican por
SHA-256/digest. Los **plugins de backend** (Vulkan, ROCm) **no** se empaquetan: se descargan al
data dir desde el panel del motor. La firma es ad hoc (uso propio): distribuir a terceros exige
Developer ID y notarización (diferido, ver `docs/plan-macos.md`).

El sidecar va en `sidecar/` dentro de los recursos de la app. El binario de Node se busca en este
orden: `PI_NODE_BIN`, Node empaquetado junto al ejecutable, PATH del shell de login y rutas
típicas; se exige Node ≥ 22.19. Overrides por variables de entorno:

- `PI_BRIDGE_PATH` — ruta exacta al `piBridge.mjs`
- `PI_NODE_BIN` — binario de Node a usar (salta la búsqueda)
- `PI_LLAMA_BIN` — `llama-server` a usar (salta la búsqueda de la base empaquetada)

### Releases

Una release es única y lleva los paquetes de las dos plataformas: una máquina la crea y la otra
adjunta los suyos. No depende de GitHub Actions.

**Dónde se publica:** el repo de código [`Pelete89/Pi-Harness`](https://github.com/Pelete89/Pi-Harness)
(es privado y guarda **solo el código fuente**: commit de versión, etiqueta y push). Las releases —
instaladores **y** artefactos de actualización — se publican en el repo público
[`Pelete89/Pi-Harness-Releases`](https://github.com/Pelete89/Pi-Harness-Releases), con el mismo tag.

```bash
# 1) en la máquina que la crea
scripts/release.sh                  # pregunta la versión (sugiere la siguiente revisión)
scripts/release.sh --version 0.2.0  # sin preguntar
scripts/release.sh --dry-run        # muestra qué haría, sin tocar nada
scripts/release.sh --no-publish     # compila y etiqueta, sin crear la release

# 2) en la otra máquina
git pull && scripts/release.sh --attach
```

El script:

1. Exige rama `main` y árbol limpio, y comprueba que la etiqueta no exista.
2. Escribe la versión en `src-tauri/tauri.conf.json` (es la que nombra los paquetes), `package.json`,
   `package-lock.json` y `src-tauri/Cargo.toml`.
3. Compila con `scripts/linux-build.sh` o `scripts/macos-build.sh` según la plataforma
   (`.deb` + `.AppImage`, o en macOS **dos compilaciones**: `.dmg` universal y `.dmg` arm64 nativo).
4. Hace commit, crea la etiqueta `vX.Y.Z` y la sube al repo de código.
5. Publica **todo** en `Pi-Harness-Releases` con ese tag: los instaladores
   (`.dmg`/`.deb`/`.AppImage`), los **artefactos del updater** (`*.app.tar.gz` /
   `*.AppImage.tar.gz` + su `.sig`) y un `latest.json` **fusionado** entre las dos máquinas;
   `--attach` solo añade los de esa máquina.

Para publicar necesita `gh` autenticado (`brew install gh` u `apt install gh`, y luego
`gh auth login`) o, como alternativa, un `GITHUB_TOKEN` con permiso sobre el contenido del repo.
Sin ninguno de los dos, deja el commit y la etiqueta subidos y explica cómo terminar a mano.
También necesita la **clave firmadora** del updater en `~/.tauri/pi-harness-updater.key`
(`npx tauri signer generate --ci -w ~/.tauri/pi-harness-updater.key`; ver
[`docs/plan-actualizaciones.md`](docs/plan-actualizaciones.md)).

### Actualizaciones automáticas

La app se actualiza sola desde las GitHub Releases (`tauri-plugin-updater`): al arrancar
(a lo sumo una vez al día) comprueba el endpoint
`…/Pi-Harness-Releases/releases/latest/download/latest.json` y, si hay versión nueva, ofrece
instalarla con un diálogo (descarga con progreso → verifica la firma minisign → reemplaza →
relanza). También hay una entrada manual **Buscar actualizaciones** en el menú `⋮`.

- **macOS**: funciona desde cualquiera de los dos instaladores (el de Intel usa el artefacto
  universal; Apple Silicon, el nativo arm64).
- **Linux**: solo desde **`.AppImage`**; el `.deb` se actualiza a mano (limitación de dpkg).
- Los artefactos van **firmados**: la app rechaza cualquier paquete cuya firma no verifique
  contra la clave pública embebida en `tauri.conf.json`.

Detalle completo (claves, fusión de `latest.json`, riesgos) en
[`docs/plan-actualizaciones.md`](docs/plan-actualizaciones.md).

### Integración continua

Opcional, y **de pago**: `.github/workflows/build.yml` compila en GitHub Actions, cada paquete en su
sistema:

| Runner | Paquetes |
|---|---|
| `ubuntu-22.04` | `.deb` y `.AppImage` |
| `macos-latest` | `.app` y `.dmg` (universal) |

Se lanza solo a mano, desde la pestaña **Actions → build → Run workflow**. No se dispara
nunca solo, porque consumiría minutos (macOS a 0,062 USD/min). Las releases normales se hacen
con `scripts/release.sh`.

El workflow ejecuta `npm run build-sidecar` y, en macOS, `scripts/macos-fetch-node.mjs`, porque
`tauri.conf.json` solo compila el frontend en `beforeBuildCommand`. Los paquetes también quedan
como artefactos de la ejecución.

## Estructura

```
src/
  main.tsx              # bootstrap de React + selección de motor (opencode con lazy)
  App.tsx               # estado global + layout (sidebar / chat / ficha / composer)
  components/           # Sidebar, Chat, Markdown, CodeBlock, Thinking, ToolCard,
                        # ToolStatus, Dropdown, SearchBar, SessionStats, SessionInfoPanel,
                        # SettingsDialog, OptionsMenu, Highlighted, ProvidersPanel,
                        # LoginDialog, TerminalPanel, DiffPanel, ChangesPanel,
                        # CommandBlock, EngineSwitch, ResourcesPanel, ErrorBoundary,
                        # FilesPanel, ConfirmDialog, AttachmentTray, DragDropOverlay
  hooks/useAuthFlow.ts  # estado de los flujos de /login (prompts, eventos, resultado)
  hooks/useDragDropAttachments.ts # tauri://drag-drop → pipeline de adjuntos + overlay
  lib/pi.ts             # wrappers de invoke() Tauri + suscripción a eventos
  lib/platform.ts       # openUrl / pickFolder / pickFiles / readAttachment / saveText
  lib/attachments.ts    # imagen inline (canvas, D-A2) y pipeline rutas → UiAttachment
  lib/attachmentsRefs.ts # parte pura de los adjuntos (la puede importar el sidecar y el QA)
  lib/terminalTransport.ts # PTY de Rust → TerminalPanel
  lib/git.ts            # gitStatus/gitDiff del working tree (solo lectura)
  lib/diffView.ts       # parseo del patch para el panel de cambios
  lib/engine.ts         # bandera pi | opencode | llama | mlx (sesión → localStorage → VITE_ENGINE)
  lib/export.ts         # conversación a Markdown / JSON
  lib/search.ts         # índice y coincidencias de la búsqueda
  lib/highlight.ts      # tramos a resaltar (sin acentos) y estilo del <mark>
  lib/theme.ts          # tema claro/oscuro/sistema
  lib/prefs.ts          # tamaño de fuente y anchos de panel persistidos
  opencode/             # SEGUNDO MOTOR: App, Sidebar, Composer, diálogos y lib/ (api, eventos, adapters…)
  llama/                # TERCER MOTOR: App, Sidebar, EnginePanel y lib/ (adapters, api, engine, tools…)
  mlx/                  # CUARTO MOTOR: App, Sidebar, EnginePanel y lib/ (adapters, api, context…)
  backend/piBridge.ts   # SOURCE del sidecar (excluido de tsconfig; bundeado con esbuild)
  types.ts, types/, utils.ts, index.css
pi-bridge/piBridge.mjs  # GENERADO (esbuild) — no editar a mano
src-tauri/
  src/lib.rs            # Bridge de Pi: spawnea el sidecar, protocolo, eventos, diálogos nativos
  src/opencode.rs       # segundo motor: `serve --stdio`, handshake y resolución del binario
  src/pty.rs            # terminal PTY de Pi (openpty, shell con sesión, canales)
  src/git.rs            # estado, diff e historial del repo (solo lectura)
  src/files.rs          # visor/editor: fs_list/fs_read/fs_write/fs_create/fs_find/fs_stat (confinado al workspace)
  src/attachments.rs    # adjuntos: pi_pick_files (diálogo nativo) y pi_read_attachment (mime + base64 solo para imágenes)
  tauri.conf.json       # devUrl :1421, bundle deb+appimage
  tauri.macos.conf.json # solo macOS: app+dmg, icns, externalBin (Node + opencode), firma ad hoc
  Info.plist            # solo macOS: permisos TCC
scripts/
  release.sh            # compila y publica la release de la plataforma actual
  linux-build.sh        # build .deb/.AppImage en Ubuntu (PATH de cargo + shim de cp)
  macos-build.sh        # build en macOS (universal por defecto, --arm64 nativo)
  macos-arm64-build.sh  # atajo: build nativo Apple Silicon (aarch64)
  linux-fetch-node.mjs  # Node oficial empaquetado (Linux x64/arm64)
  macos-fetch-node.mjs  # Node oficial empaquetado (macOS arm64/x64 + universal)
  fetch-opencode.mjs    # binario de opencode (macOS: también el universal por lipo)
  stage-sidecar.mjs     # staging de Pi en src-tauri/sidecar/
  gen-icon.mjs          # icono de la app
  qa-opencode.mjs       # QA del motor opencode contra un servidor desechable
```

## Notas

- **API real del core Pi** (usada, sin APIs inventadas): `createAgentSession()`,
  `SessionManager.create/open/continueRecent/list`, `session.prompt()`,
  `session.subscribe()`, `session.dispose()`, `session.getActiveToolNames()`,
  `session.getSessionStats()` (contexto, tokens y coste del pie).
- **Sesiones**: se leen del almacenamiento real de Pi (`~/.pi/agent/sessions/…`);
  el sidebar no fabrica datos.
- **Credenciales**: `Ajustes → Proveedores` usa `ModelRuntime.login/logout` del core y escribe
  en `~/.pi/agent/auth.json` (el mismo fichero que el CLI, con bloqueo entre procesos). La API key
  **se prueba antes de guardarla** (petición mínima con la clave candidata); si falla, el error sale
  ahí y el prompt sigue abierto.
- **Shutdown graceful**: `shutdown` o cierre de stdin solo apaga el sidecar cuando no
  hay comandos en vuelo (`inFlight === 0`).
- **Debug**: `nohup npm run tauri-dev > /tmp/pi-harness-dev.log 2>&1 &` — el log trae
  líneas `[bridge] <- …` (protocolo) y `[pi-bridge] …` (stderr del sidecar).
- Documentación para agentes de IA: [`AGENTS.md`](./AGENTS.md).
