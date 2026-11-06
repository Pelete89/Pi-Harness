# PI // HARNESS

Aplicación de escritorio nativa para **Linux/Ubuntu** (GNOME/Wayland) que proporciona un
harness gráfico minimalista para el **Pi coding agent**. Integra directamente el core
nativo `@earendil-works/pi-coding-agent@1.5.0` dentro de una app **Tauri v2**
(Rust + WebKitGTK), con UI dark industrial optimizada para GNOME.

## Características

- **Sidebar de sesiones**: lista el historial real de Pi (`~/.pi/agent/sessions/<workspace>/*.jsonl`),
  con selector de workspace (directorio) y creación de sesiones nuevas.
- **Chat con streaming**: texto en vivo del agente (`text_delta`), columna de lectura con ancho máximo, auto-scroll que respeta la lectura y render **Markdown** (GFM: tablas, listas de tareas, citas, bloques de código con cabecera, botón de copiar y resaltado de sintaxis) con `react-markdown` + `highlight.js`.
- **Herramientas en el hilo**: cada ejecución (`read`, `bash`, `edit`, `write`, …) aparece como tarjeta
  plegable en el orden real, con argumentos, resultado (recortado si es enorme), duración y estado.
  El panel inferior queda solo como indicador de lo que se está ejecutando.
- **Control del agente**:
  - `ENVIAR` → `session.prompt()`
  - `STEER` (con el agente ocupado) → `session.steer()` — interrumpe el turno actual y redirige
  - `ABORTAR` → `session.abort()`
- **Estado del runtime**: modelo activo, nivel de thinking, ID de sesión, busy/idle.

## Arquitectura

```
┌────────────────────────────── Tauri v2 (Rust) ──────────────────────────────┐
│  React 18 + TypeScript + Tailwind (webview WebKitGTK)                       │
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
                              │ pi-coding-agent@1.5.0        │
                              └───────────────────────────────┘
```

- Los comandos de Tauri son **Rust**; el core de Pi es un SDK de **Node**. Por eso Rust
  spawnea un **sidecar Node** como proceso hijo.
- **stdout del sidecar = solo JSON-lines del protocolo**; diagnósticos van a **stderr**.
- Los comandos que (re)crean sesión (`pi_init`, `pi_new_session`, `pi_open_session`)
  **bloquean hasta el evento `ready`** del sidecar y devuelven su payload (diseño
  determinista, sin races de eventos). El bus de eventos se usa solo para streaming.

### Protocolo JSON/stdio

| Dirección | Comandos / eventos |
|-----------|--------------------|
| stdin → sidecar | `init{workspace,mode}` · `new_session{workspace}` · `open_session{path,cwd}` · `prompt{text,behavior?:"steer"\|"followUp"}` · `abort` · `list_sessions{workspace}` · `shutdown` |
| sidecar → stdout | `ready{sessionId,sessionFile,model,thinkingLevel,tools,transcript}` · `status{state:"busy"\|"idle"}` · `text_delta` · `thinking_delta` · `message_end` · `tool_start`/`tool_update`/`tool_end` · `sessions{sessions[]}` · `error{message}` |
| Rust → frontend | `bridge_exited` (además de reemitir cada línea de stdout como `pi://event`) |

## Requisitos

- **Node** ≥ 22.19 (lo exige Pi). En macOS no hace falta instalarlo: el Node oficial va dentro de la app.
- **Rust/cargo** (1.95+ verificado)
- **GTK 3** + **webkit2gtk-4.1** (deps de Tauri v2 en Linux):
  ```bash
  sudo apt install libgtk-3-dev libwebkit2gtk-4.1-dev build-essential
  ```

**macOS 11+** (rama `macos`): Xcode Command Line Tools y los targets `aarch64-apple-darwin` y `x86_64-apple-darwin` (`rustup target add`).

## Desarrollo

```bash
npm install                 # deps JS (incluye @earendil-works/pi-coding-agent)
npm run tauri-dev           # build del sidecar + tauri dev (Vite en :1421)
```

En macOS, antes del primer `tauri dev` o build, ejecuta `node scripts/macos-fetch-node.mjs` (descarga el Node que va dentro de la app).

Otros comandos:

| Acción | Comando |
|--------|---------|
| Compilar solo el sidecar | `npm run build-sidecar` |
| Build frontend (tsc + vite) | `npm run build` |
| Check Rust | `cd src-tauri && cargo check` |
| Regenerar icono | `npm run gen-icon` |

> **Puerto**: el dev usa **1421** con `strictPort` (el 1420 está reservado por otro proyecto).

## Producción

```bash
npm run tauri-build         # sidecar + tauri build → src-tauri/target/release/
```

Artefactos de bundle: **deb** y **appimage** (configurados en `src-tauri/tauri.conf.json`).

**macOS** (rama `macos`):

```bash
scripts/macos-build.sh                              # universal: .app + .dmg
TARGET=aarch64-apple-darwin scripts/macos-build.sh  # solo arm64
```

El Node oficial (22.23.4) va dentro de la app y se verifica por SHA-256. La firma es ad hoc (uso propio): distribuir a terceros exige Developer ID y notarización (diferido, ver `docs/plan-macos.md`).

El sidecar va en `sidecar/` dentro de los recursos de la app. El binario de Node se busca en este orden: `PI_NODE_BIN`, Node empaquetado junto al ejecutable, PATH del shell de login y rutas típicas; se exige Node ≥ 22.19. Overrides por variables de entorno:

- `PI_BRIDGE_PATH` — ruta exacta al `piBridge.mjs`
- `PI_NODE_BIN` — binario de Node a usar (salta la búsqueda)

### Integración continua

`.github/workflows/build.yml` compila en GitHub Actions, cada paquete en su sistema:

| Runner | Paquetes |
|---|---|
| `ubuntu-22.04` | `.deb` y `.AppImage` |
| `macos-latest` | `.app` y `.dmg` (universal) |

Se lanza a mano desde la pestaña **Actions → build → Run workflow**, o automáticamente al
publicar una etiqueta de versión, que además crea un borrador de release con los dos paquetes:

```bash
git tag v0.1.0 && git push --tags
```

El workflow ejecuta `npm run build-sidecar` y, en macOS, `scripts/macos-fetch-node.mjs`, porque
`tauri.conf.json` solo compila el frontend en `beforeBuildCommand`. Los paquetes también quedan
como artefactos de la ejecución.

## Estructura

```
src/
  App.tsx               # estado global + layout (sidebar / chat / tools / composer)
  lib/pi.ts             # wrappers de invoke() Tauri + suscripción a eventos
  components/           # Sidebar, Chat, ToolStatus
  backend/piBridge.ts   # SOURCE del sidecar (excluido de tsconfig; bundeado con esbuild)
  types.ts, utils.ts, index.css, main.tsx
pi-bridge/piBridge.mjs  # GENERADO (esbuild) — no editar a mano
src-tauri/
  src/lib.rs            # Bridge: spawnea sidecar, protocolo, eventos
  tauri.conf.json       # devUrl :1421, bundle deb+appimage, tema Dark
```

## Notas

- **API real del core Pi** (usada, sin APIs inventadas): `createAgentSession()`,
  `SessionManager.create/open/continueRecent/list`, `session.prompt()`,
  `session.subscribe()`, `session.dispose()`, `session.getActiveToolNames()`.
- **Sesiones**: se leen del almacenamiento real de Pi (`~/.pi/agent/sessions/…`);
  el sidebar no fabrica datos.
- **Shutdown graceful**: `shutdown` o cierre de stdin solo apaga el sidecar cuando no
  hay comandos en vuelo (`inFlight === 0`).
- **Debug**: `nohup npm run tauri-dev > /tmp/pi-harness-dev.log 2>&1 &` — el log trae
  líneas `[bridge] <- …` (protocolo) y `[pi-bridge] …` (stderr del sidecar).
- Documentación para agentes de IA: [`AGENTS.md`](./AGENTS.md).
