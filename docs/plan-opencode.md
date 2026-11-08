# Plan: PI // HARNESS sobre opencode

**Estado:** **plan, nada implementado**. Este documento describe cómo sería un segundo motor (**opencode**) dentro de PI // HARNESS (Tauri v2 + React, UI oscura industrial, chat propio), con la misma idea de producto que hoy pero sobre opencode.
**Fecha:** 2026-11-08 (rev. 5: alcance v1 = modelos gratis de Zen; rev. 4: revisión Rust/Tauri; rev. 2: rama aparte integrada en la app principal)

> **Revisión rev. 4 (Rust/Tauri, contrastada con el código y con el clon `../opencode-ref` v2.2.5):** se corrige la búsqueda del binario (va junto al ejecutable, no en `resource_dir()`) y la ubicación de `externalBin` (raíz de `bundle`); se desmiente el "modo A aislado" (la BD y las credenciales son las compartidas de opencode salvo `OPENCODE_DB`, D-O18); se quita el health check de Rust (lo hace React); y se diseña el ciclo de vida del proceso (§3.3): stdin vivo, drenaje de stdout, parada en orden, `oc_start` idempotente y supervisión. Nuevas decisiones D-O18 a D-O21. Las secciones modificadas llevan `(rev. 4)` en el título.

> **Aviso (rev. 3):** el plan de abajo **sí es la vía válida** para usar los modelos gratis de OpenCode dentro de la app: el gateway solo sirve la cuota gratuita a su propio cliente (medido: mismo modelo, clave y cabeceras desde `curl`/Node dan `429`, y desde opencode responde). La receta de `models.json` con `apiKey: "public"` **no funciona** (lista los modelos y falla cada turno). Detalle y evidencia en **`docs/plan-modelos-opencode.md`**.
**Origen:** análisis del repo `opencode` v2.2.5 (`anomalyco/opencode`, rama `main`) clonado **fuera del repo**, en `../opencode-ref/` (no se versiona), contrastado con la arquitectura actual de Pi Harness (`AGENTS.md`, `docs/plan-chat-render.md`, `docs/plan-login.md`).
**Ámbito previsto:** **rama `opencode` de este mismo repo**, con integración **aditiva** en la app principal: `main` sigue siendo la app de Pi y sigue publicando releases, y la rama añade un shell nuevo seleccionable por bandera hasta que se decida el cambio de defecto (ver §3.4 y D-O0).

---

## 1. Objetivo y alcance

Construir un cliente de escritorio propio para opencode que ofrezca lo que hoy ofrece Pi Harness:

- sidebar con proyectos y sesiones, compositor, chat con Markdown/GFM, bloques de código, razonamiento plegable y tarjetas de herramientas intercaladas;
- selector de modelo y de "nivel de razonamiento", pie de estadísticas (contexto, tokens, coste);
- ajustes (tema claro/oscuro/sistema, tamaño de fuente), búsqueda en el hilo, export de la conversación, ficha de sesión, paneles redimensionables;
- login de proveedores y gestión de credenciales.

**Lo que cambia de raíz:** Pi es una librería que se envuelve; opencode es un **servidor** al que se conecta un cliente. Eso elimina la capa más frágil de Pi Harness (protocolo propio por stdio, `oneshot` por comando, lectores del sidecar, staging con esbuild) y la sustituye por HTTP + SSE.

**Cómo se integra:** no se reescribe la app. Se añade un **shell de opencode** que reutiliza los componentes presentacionales y el modelo `UiMessage` ya existentes, y se elige por bandera en `src/main.tsx`. La costura y el reparto exacto de qué se comparte y qué se duplica están en **§3.4**; el plan de fusión en 4 merges, también.

**Fuera de alcance de este plan:** paridad 1:1 con la UI oficial de opencode (diffs interactivos completos, terminal PTY embebida, worktrees, MCP manager, voz, subagentes visuales). Se listan como fases futuras opcionales.

### Alcance v1 (rev. 5)

Decisión del usuario: el objetivo es **integrar los modelos gratis de Zen en la app**. El cupo no bloquea (se prueba la app sin pagar). Consecuencias:

- **Modelos:** solo los del proveedor `opencode` con coste 0, leídos de `GET /api/model` en cada arranque (hoy: `big-pickle` y los `*-free`; la lista rota). Los de pago quedan fuera de v1; ya los usa Pi con `opencode-go`.
- **Sin login.** Sin clave ni conexión, opencode habilita el proveedor con `apiKey: "public"` y deshabilita los de pago (`packages/core/src/plugin/provider/opencode.ts`, líneas 474–495). La app no configura nada y **no debe** definir `OPENCODE_API_KEY` ni `disableFree`.
- **Ojo con la BD compartida (D-O18):** si la BD tiene una credencial, opencode deja de usar `public` y habilita los de pago. Los gratis siguen funcionando con esa clave, y el filtro por coste evita mostrar los de pago en v1.
- **Fuera de v1:** O6 (proveedores y login), selector de agente y la mayor parte de O7. **Las variantes («thinking») se añadieron después de la QA de v1** (ver §13, O5): la UI las ofrece si el modelo las tiene.
- **Términos:** la pregunta a opencode sobre si una app de terceros puede usar el tier gratis **no bloquea el desarrollo**, pero sí la distribución. Se contesta antes de publicar.

---

## 2. Diagnóstico: por qué es viable

### 2.1 Comparación de motores

| Aspecto | Pi (hoy) | opencode 2.2.5 |
|---|---|---|
| Forma | SDK de Node (`createAgentSession`) | **Servidor HTTP** + SSE (`opencode serve`) |
| Transporte | stdio con protocolo JSON-lines propio (`src/backend/piBridge.ts`) | REST + `text/event-stream`; cliente tipado y **OpenAPI** (`packages/protocol/openapi.json`: 139 rutas, 497 schemas) |
| Proceso | sidecar Node 22 (esbuild + `stage-sidecar.mjs`) | binario único **Bun-compiled** por plataforma (`packages/cli/script/build.ts`) |
| Estado de sesión | JSONL en `~/.pi/agent/sessions/<cwd-encoded>/*.jsonl` | **SQLite** (`$XDG_DATA_HOME/opencode/opencode.db`, WAL), **compartida con la TUI y la app oficial** salvo `OPENCODE_DB` (D-O18). Las credenciales también están en esa BD |
| Correlación de comandos | `oneshot` por operación en Rust (`Bridge.pending_*`) | respuesta HTTP directa; sin correlación manual |
| Streaming | eventos `text_delta` / `thinking_delta` / `tool_*` | `session.text.delta`, `session.reasoning.delta`, `session.tool.input.delta`, `session.tool.progress`… |
| Permisos | no existen | **obligatorios**: `permission.asked` + `session.permission.reply` |
| Auth de proveedores | flujo conversacional (`auth_prompt`/`auth_answer`) | integraciones con métodos `key`/`oauth`/`command`/`external`/`env`, **formularios** y *polling* de intentos |
| "Thinking" | `setThinkingLevel()` del SDK | **variantes de modelo** (`Model.Variant`, `session.switchModel {model:{providerID,id,variant}}`) |
| Servicio | el sidecar es de la app | servicio de fondo **compartido** con TUI y app oficial (`~/.local/state/opencode/service.json`) |
| CORS | n/a | ya permite `localhost` y `127.0.0.1` en cualquier puerto, `tauri://localhost` y `http://tauri.localhost` (`packages/server/src/cors.ts:16`): no hace falta proxy |

### 2.2 Consecuencias directas

1. **Desaparece el protocolo propio.** El frontend habla con el servidor con `fetch`; Rust deja de ser intermediario de datos. Se van: `Bridge`, `take_pending`, `pending_ready/models/model_change/thinking/auth`, el bus `pi://event`, la race del `reader.abort()`, `build-sidecar` y `stage-sidecar`.
2. **El frontend se puede desarrollar en el navegador.** Todo el chat, sidebar y ajustes funcionan contra `http://127.0.0.1:<puerto>` sin Tauri. Solo los diálogos nativos, abrir URLs y el ciclo de vida del binario necesitan Rust. Sin Tauri no existe `oc_start`: para desarrollo en navegador, el frontend necesita una URL y un password de prueba (`VITE_OPENCODE_URL` y `VITE_OPENCODE_PASSWORD`, solo en `vite` dev, nunca en builds), y `lib/platform.ts` debe degradar sin `__TAURI_INTERNALS__`.
3. **El trabajo nuevo de verdad** es: adaptador eventos→UI, **permisos**, **formularios de login**, empaquetado del binario de opencode y **ciclo de vida del proceso** (§3.3: stdin, drenaje, parada y supervisión; es donde más se rompen las apps Tauri).
4. **La UI actual se reutiliza casi entera** porque el chat ya está normalizado (`UiMessage`): `Markdown.tsx`, `CodeBlock.tsx`, `Thinking.tsx`, `ToolCard.tsx`, `Chat.tsx`, `Dropdown.tsx`, paneles redimensionables, tema por variables CSS, tamaño de fuente, export y búsqueda.

### 2.3 Riesgos de plataforma (resumen; detalle en §3.3, §3.4 y §6, O0b)

- opencode es **Bun-first**: hay que empaquetar su binario, no un bundle Node.
- La SSE es **"volatile by contract"** (documentado en su OpenAPI): al desconectar se pierden eventos → hay que **resincronizar** con `GET /api/session/:id/message`.
- Dos servidores sobre la misma BD es posible (WAL + `busy_timeout=5000`, `packages/core/src/database/database.ts:42`), pero **cada proceso es dueño de la ejecución de sus sesiones** (`GET /api/session/active` = "drains owned by this process"). Ver D-O2. La BD es la compartida por defecto (D-O18).
- `GET /api/credential` **devuelve los secretos en claro** (literal en su OpenAPI). Ver §11.4.

---

## 3. Arquitectura propuesta

```
┌───────────────────────────── ventana Tauri v2 ─────────────────────────────┐
│  React 18 + TS (reutiliza componentes de Pi Harness)                       │
│    · api/       fetch tipado (Basic auth)                                  │
│    · events/    EventSource + reconexión + resync                          │
│    · adapters/  evento SSE → UiMessage                                     │
└───────────────▲───────────────────────────────────┬────────────────────────┘
                │ HTTP 127.0.0.1:<puerto>          │ spawn / kill / diálogos
                │ SSE  /api/event?auth_token=…      │ (comandos Rust)
┌───────────────┴───────────────────────────────────▼────────────────────────┐
│  sidecar: binario `opencode` (Bun-compiled)                                │
│    `opencode serve --service` (o `--stdio`)  ──►  SQLite WAL + providers   │
└────────────────────────────────────────────────────────────────────────────┘
```

### 3.1 Reparto de responsabilidades

| Capa | Responsabilidad | No hace |
|---|---|---|
| React | todo el estado de UI, llamadas HTTP (incluido el health `GET /api/info`), SSE y reconexión, adaptación de eventos | no lanza procesos, no escribe ficheros, no hace de proxy |
| Rust | resolver y lanzar el binario, generar el password, leer el handshake `{url}`, drenar stdout, supervisar el proceso (`oc://exited`), parar en orden al salir, diálogos nativos, guardar export (`pi_save_text`, `pi_open_url`) | no interpreta el protocolo de opencode, no reenvía eventos y **no hace HTTP** |
| sidecar | sesiones, modelo, tools, permisos, credenciales | nada de UI |

### 3.2 Transporte y autenticación

- **HTTP Basic** con usuario fijo `opencode` y el password que inyectamos al arrancar (`packages/server/src/auth.ts`: `username: "opencode"`).
- **SSE**: `EventSource` no permite cabeceras → se usa el parámetro soportado por el servidor: `GET /api/event?auth_token=<base64("opencode:"+password)>` (`AUTH_TOKEN_QUERY` en `packages/server/src/middleware/authorization.ts`).
  - El password cambia en cada arranque de un servidor propio: tras `oc_start` o `oc://exited` hay que **recrear** el `EventSource` con el token nuevo; reintentar con el antiguo es un bucle de 401.
  - El token en query se acepta en **cualquier** ruta, no solo en SSE: no reutilizar esa URL fuera de loopback.
  - Las peticiones `fetch`/SSE del webview llevan `sec-fetch-mode`, así que el servidor no envía el reto `WWW-Authenticate` y no aparece el diálogo nativo de WebKit.
- Alternativa equivalente: emitir una sesión con `issueSession()` (token firmado) y usarla como password; se descarta por simplicidad (D-O4).

### 3.3 Ciclo de vida del binario y del proceso (rev. 4)

Dos modos, decididos en D-O2:

**A. `--stdio` (puerto efímero, propiedad de la app).**
`opencode serve --stdio` con `OPENCODE_PASSWORD` en el entorno → imprime **una línea JSON** `{"url":"http://127.0.0.1:NNNN"}` por stdout y termina cuando se cierra su stdin (`packages/cli/src/server-process.ts:208-214`). Sin registro compartido. El password **lo genera Rust** (en `--stdio` no se imprime, `server-process.ts:209`). **Ojo (medido en el spike):** sin `--port` usa el **4096** por defecto (el del servicio de la TUI) y choca con él; hay que pasar `--port 0` para puerto efímero. «Aislado» aquí significa solo proceso propio: la BD sigue siendo la compartida salvo `OPENCODE_DB` (D-O18).

**B. `--service` (servicio de fondo compartido).**
`opencode serve --service` registra `{id, version, url, pid, password, state}` en `$XDG_STATE_HOME/opencode/service.json` (`packages/client/src/service-probe.ts:39`) y sirve a la TUI y a la app oficial. Se descubre/arranca con `Service.ensure()` / `Service.discover()` de `@opencode/client/service` (Node puro, sin Effect) o leyendo el JSON desde Rust (ese JSON trae el password en claro, `service-probe.ts:52`: fuera de v1).

Rust, en ambos modos:
1. Resuelve el binario: `OPENCODE_BIN` → junto al ejecutable (`EXE_DIR`, como `resolve_node`: ahí deja `externalBin` el paquete, `usr/bin/opencode`) → `src-tauri/binaries/opencode-<triple>` (dev) → PATH. **No** `resource_dir()`: ahí van los `resources` (Pi), no los `externalBin`.
2. Comprueba la versión: `opencode --version` (verificar en el spike que funciona sin servidor). Versión pineada exacta (D-O11); la fuente de verdad es `/api/info`, en el paso 4.
3. Lanza con el entorno de abajo y espera el handshake `{url}` (timeout 30 s; stderr al log).
4. React hace `GET /api/info` hasta `ready` (timeout ~20 s, igual que hoy con Node). Rust no hace HTTP.
5. Al salir de la app, `oc_stop` (solo modo A).

**Propiedad del proceso (rev. 4).** Rust posee el proceso y sus handles; deben vivir en el estado de Tauri, no en variables locales de un comando:

```rust
// Esquema (no compilado). Un único servidor por aplicación, en tauri::State.
pub struct OcProcess {
    child: Child,        // kill_on_drop(true)
    stdin: ChildStdin,   // NO soltarlo hasta parar: cerrar stdin es la orden de salida
    pub url: String,
    password: String,    // solo en memoria; nunca en logs ni en eventos
}
pub struct OcState(pub tokio::sync::Mutex<Option<OcProcess>>);
```

- **Stdin vivo.** Si `ChildStdin` se dropea, el servidor sale (`waitForStdinClose`). Es a la vez señal de vida y mecanismo de parada.
- **Drenaje.** Tras el handshake, una tarea sigue leyendo stdout y stderr y los manda al log (`[opencode] …`). Si nadie lee el pipe, al llenarse (64 KiB) el servidor se bloquea.
- **Handshake tolerante.** Se toma la primera línea de stdout que parsea como JSON con `url`, dentro de `tokio::time::timeout`. Cualquier fallo mata el hijo: `kill_on_drop` solo actúa al hacer drop, no basta si el `Child` sigue en el estado.
- **Parada en orden** (`oc_stop` y `RunEvent::Exit`): cerrar stdin → `timeout(3 s, child.wait())` → `killpg` del grupo si no ha salido. **Nunca** `start_kill()` directo: SIGKILL sobre SQLite WAL en mitad de una escritura es lo que queremos evitar. El grupo (`process_group(0)`, `#[cfg(unix)]`) mata también los nietos que lanza el tool `bash` (LSP, MCP, servidores de desarrollo); `start_kill()` solo mata el PID principal.
- **Propiedad del `Child`.** El watcher y `oc_stop` no pueden tener el `Child` a la vez. Opción: el watcher es dueño y `oc_stop` pide la parada por un canal `oneshot`; o el watcher hace `try_wait` periódico. Decidirlo antes de escribir el código.
- **Idempotencia.** `oc_start` con servidor vivo devuelve `{url, password}` existentes. Recargar el webview no lanza otro servidor.
- **Supervisión.** Una tarea observa la salida del proceso; si muere, actualiza el estado y emite `oc://exited` con el código. No se reinicia sola en v1 (D-O21).
- **Entorno.** `PATH` = `sidecar_path()` (el mismo que Pi: PATH de login en macOS, D-M9) para que el bash del agente vea `git`, `rg` y `npm`; `current_dir` fijo (no heredar el cwd de `src-tauri/`); `OPENCODE_PASSWORD` generado con `getrandom` (32 bytes, base64url; dependencia nueva, hoy no hay RNG en `Cargo.toml`).
- **Errores.** `oc_start` devuelve un enum serializable (`NotFound`, `VersionTooOld{found,min}`, `Spawn`, `HandshakeTimeout`, `Exited{code}`), no un `String`, para que la UI muestre un mensaje accionable.

---

### 3.4 Estrategia de integración en este repo (rama aparte)

**Decisión:** el trabajo vive en una rama del propio repo (`opencode`), **no** en un repo derivado, y se integra en la app principal de forma **aditiva**: `main` sigue siendo la app de Pi y sigue publicando releases; la rama añade un shell de opencode seleccionable por bandera.

**Regla de oro:** la rama **no refactoriza `App.tsx`** (779 líneas de estado y efectos de Pi). Se apoya en la costura que ya existe —`UiMessage` en `types.ts` + componentes presentacionales— y añade un shell nuevo. Extraer una interfaz `Engine` común se hace **después**, con las dos implementaciones delante (D-O15), no antes.

#### Qué se comparte tal cual (0 cambios)

| Fichero | Líneas | Para qué |
|---|---|---|
| `src/components/Markdown.tsx` | 229 | render del chat |
| `src/components/CodeBlock.tsx` | 141 | hljs + copiar |
| `src/components/Thinking.tsx` | 72 | razonamiento plegable |
| `src/components/ToolCard.tsx` | 137 | tarjetas de herramienta |
| `src/components/Chat.tsx` | 275 | lista, scroll anclado, búsqueda |
| `src/components/Dropdown.tsx` | 264 | selectores |
| `src/components/SearchBar.tsx` · `Highlighted.tsx` | 104 · 26 | búsqueda y resaltado |
| `src/lib/{export,search,highlight,theme,prefs}.ts` | 139/60/72/54/77 | export, búsqueda, tema, fuente, anchos |
| `src/utils.ts`, `src/index.css`, `tailwind.config.js` | — | base visual |

#### Qué se comparte con un retoque pequeño

| Fichero | Retoque |
|---|---|
| `src/components/Markdown.tsx` | `pi.openUrl` → `src/lib/platform.ts#openUrl` (hoy es la única dependencia de Pi dentro de un componente compartido) |
| `src/components/ToolCard.tsx` | aceptar además los estados de opencode (`streaming`/`running`/`completed`/`error`) |
| `src/types.ts` (366) | **partir** en `src/types/ui.ts` (`UiMessage`, `ToolState`, `ModelInfo`, `ContextUsage`, `SessionStatsPayload`, `EngineStatus`) y `src/types/pi.ts` (`PiEvent`, `ReadyPayload`, `TranscriptEntry`, `Auth*`), dejando `types.ts` como reexport para no romper imports |
| `src/components/{SessionStats,SessionInfoPanel,SettingsDialog,OptionsMenu}.tsx` | props ya casi neutras: generalizar 2–3 campos o duplicar (104/213/226/236 líneas) |

#### Qué se duplica a propósito (modelos de dominio incompatibles)

| Fichero | Motivo |
|---|---|
| `src/opencode/App.tsx` (≈700) | el estado y los efectos son del protocolo de opencode; reutilizar `App.tsx` obligaría a un `if` por efecto |
| `src/opencode/Sidebar.tsx` (≈300) | sesiones paginadas por cursor + `location` + `session.status` (no hay JSONL ni `~/.pi`) |
| `src/opencode/{ProvidersPanel,LoginDialog}.tsx` + `src/opencode/hooks/useLoginFlow.ts` | el login de Pi es conversacional (`auth_prompt`/`auth_answer`); el de opencode son integraciones con formularios y *polling* de intentos: no se pueden unificar |
| `src/opencode/lib/*` (nuevo) | cliente HTTP, SSE y adaptadores |

#### Selector de motor

`src/main.tsx` mantiene `import App from "./App"` **estático** (el arranque de Pi no cambia) y carga el shell nuevo con `React.lazy` solo si la bandera está activa:

```tsx
const OpenCodeApp = lazy(() => import("./opencode/App"));
const engine = localStorage.getItem("pi-harness:engine") ?? import.meta.env.VITE_ENGINE ?? "pi";
// engine === "opencode" ? <Suspense fallback={<Boot/>}><OpenCodeApp/></Suspense> : <App/>
```

Vite deja `src/opencode/**` en un chunk aparte: el bundle inicial de Pi ni crece ni cambia.

#### Rust

Módulo nuevo `src-tauri/src/opencode.rs` (resolver binario, spawn, handshake, drenaje, supervisión y parada; §3.3) + `mod opencode;` y el registro de comandos en `lib.rs` (≈10 líneas). Los comandos `pi_open_url`, `pi_pick_folder` y `pi_save_text` **se reutilizan sin cambios** (no son de Pi, son del sistema). El `Bridge` de Pi no se toca. En `RunEvent::Exit` (`run()` en `lib.rs`), junto a `stop_sidecar`, se llama a `oc_stop` con el mismo `block_on`, **no** a `start_kill()` (parada en §3.3). `lib.rs` ya tiene 925 líneas: el módulo nuevo evita que crezca más.

#### Empaquetado mientras la bandera esté apagada

El binario de opencode entra como `externalBin` **solo** en un conf de variante: `src-tauri/tauri.opencode.conf.json` (merge patch; los arrays se **reemplazan**, así que debe repetir `["binaries/node", "binaries/opencode"]`). Así `main` sigue publicando paquetes sin el binario extra y la rama produce un artefacto de prueba con él.

> **Superado (2026-11-08, D-V14):** al integrar la rama en `main` el binario va **siempre dentro** (`externalBin` en `tauri.conf.json` y en `tauri.macos.conf.json`) y el conf de variante se eliminó. Ver `docs/plan-opencode-v2.md` §20. `scripts/fetch-opencode.mjs` descarga + verifica SHA-256 + sello (patrón de `linux-fetch-node.mjs`).

Restricciones de empaquetado (rev. 4):
- `externalBin` vive en la **raíz de `bundle`** de `tauri.conf.json`, no en `bundle.linux` (como dice AGENTS.md hoy). El patch debe tocar `bundle.externalBin`.
- La variante exige el binario ya descargado: `tauri-build` valida que existan los `externalBin` de la config activa.
- Dev en 1422: `build.devUrl` del patch y `vite.config.ts` deben cambiar juntos (D-O14).
- No aplicar `strip` sin probar que el binario arranca: un binario Bun compilado puede llevar el bundle JS pegado al ejecutable.
- Comprobar en el spike si las releases de opencode publican checksums; si no, el sello se calcula sobre la descarga y se documenta como tal.

#### Plan de fusión: 4 merges, `main` siempre verde

| # | Merge | Contenido | Riesgo |
|---|---|---|---|
| 1 | **Costura** | split de `types.ts`, `lib/platform.ts`, `ToolCard` con estados extra, `main.tsx` con la bandera apagada, `opencode.rs` vacío + registro + corrección de `externalBin` en AGENTS.md | bajo: sin cambio de comportamiento |
| 2 | **Sidecar + cliente** | `fetch-opencode.mjs`, spawn/health, `src/opencode/lib/{api,events}.ts`, pantalla "conectado" | medio: empaquetado |
| 3 | **Chat** | sesiones + adaptador + composer + permisos (O1–O4) | medio: el núcleo visible |
| 4 | **Resto** | modelo/variantes, proveedores, extras (O5–O7) | bajo |

#### Riesgos de la rama

- `main` se mueve (dos máquinas, releases frecuentes) → **rebase semanal** y diff aditivo; si un merge de `main` toca `types.ts`, resolver en el reexport, no en el shell nuevo.
- `scripts/release.sh` exige `main` limpio, escribe la versión en 4 ficheros y etiqueta: **la rama no publica**. Se publica desde `main` cuando el motor esté tras bandera o sea el de defecto.
- El paquete con dos binarios pesa más (hoy el `.deb` pesa 57 MB con Node 22 dentro): medir antes de decidir el valor por defecto.
- Dos motores en el mismo repo = `AGENTS.md` se queda describiendo solo uno: la sección nueva de `AGENTS.md` entra en el **merge 1**, no al final.

---

## 4. Superficie de API que usaremos

> Todas las rutas son relativas a `http://127.0.0.1:<puerto>`. `location[directory]` es un **deepObject** (`?location[directory]=/ruta`), mientras que `GET /api/session` usa `?directory=/ruta` plano. Es la trampa nº 1 al escribir el wrapper.

### 4.1 Servidor y ubicación

| Uso | Endpoint | Notas |
|---|---|---|
| Health / versión | `GET /api/info` | **lo llama React** (`fetch`), no Rust. Identidad, `urls`, rutas, readiness |
| Proyecto actual | `GET /api/location?location[directory]=…` | devuelve `{directory, project:{id,directory,canonical}}` |
| Proyectos | `GET /api/project` | `?archived=true|false`; array de `Project.Info` |
| Worktrees | `GET/POST/DELETE /api/worktree` | fase opcional |
| Recargar config | `POST /api/location/reload` | tras login/logout, si hace falta |

### 4.2 Sesiones

| Uso | Endpoint |
|---|---|
| Listar | `GET /api/session?directory=…&limit=…&cursor=…&search=…&archived=…&order=desc` |
| Activas (spinner) | `GET /api/session/active` |
| Crear | `POST /api/session` `{title?, agent?, model?, location?, permissions?}` |
| Obtener | `GET /api/session/:id` |
| Renombrar / archivar | `PATCH /api/session/:id` `{title?, metadata?, permissions?, archived?}` |
| Borrar | `DELETE /api/session/:id` |
| Fork | `POST /api/session/:id/fork` `{before?}` |
| Mensajes | `GET /api/session/:id/message?limit=…&order=asc&cursor=…&type=…` |
| Contexto activo | `GET /api/session/:id/context` (mensajes tras la última compactación) |
| Diff de turno | `GET /api/session/:id/diff?from=<messageID>` |
| Revert | `POST …/revert/stage`, `POST …/revert/commit`, `DELETE …/revert` |
| Compactar | `POST /api/session/:id/compact` |

### 4.3 Conversación

| Uso | Endpoint | Payload |
|---|---|---|
| Enviar | `POST /api/session/:id/prompt` | `{text, files?, agents?, skills?, delivery?: "steer"\|"queue", id?, metadata?, resume?}` |
| Interrumpir | `POST /api/session/:id/interrupt` | — |
| Cola | `GET /api/session/:id/inbox`, `PATCH …/inbox/:id`, `DELETE …/inbox/:id` | |
| Comando `/` | `POST /api/session/:id/command` | `{name, text}` |
| Skill | `POST /api/experimental/session/:id/skill` | `{id}` |

`delivery: "steer"` ≈ el `steer` de Pi; `"queue"` ≈ `followUp`.

### 4.4 Modelos, agentes y recursos

| Uso | Endpoint |
|---|---|
| Modelos | `GET /api/model?location[directory]=…` → `Model.Info[]` (`variants`, `limit.context`, `cost[]`) |
| Modelo por defecto | `GET /api/model/default` |
| Cambiar modelo | `POST /api/session/:id/model` `{model:{providerID,id,variant?}}` |
| Agentes | `GET /api/agent` → `Agent.Info[]`; `POST /api/session/:id/agent` `{agent}` |
| Skills | `GET /api/skill` |
| Comandos | `GET /api/command` |
| Proveedores | `GET /api/provider` |

### 4.5 Permisos y formularios

| Uso | Endpoint |
|---|---|
| Pendientes (resync) | `GET /api/session/:id/permission` |
| Detalle | `GET /api/session/:id/permission/:requestID` |
| Responder | `POST /api/session/:id/permission/:requestID/reply` `{decision:"once"\|"always"\|"reject", message?}` |
| Reglas guardadas | `GET/PATCH/DELETE /api/permission/saved[/:id]` |
| Formularios | `GET /api/session/:id/form`, `POST …/form`, `GET …/form/:formID`, `POST …/form/:formID/reply`, `DELETE …/form/:formID` |

### 4.6 Credenciales e integraciones

| Uso | Endpoint |
|---|---|
| Catálogo | `GET /api/integration` → `Integration.Info[]` con `methods[]` (`key`/`oauth`/`command`/`external`/`env`) y `connections[]` |
| Conectar con clave | `POST /api/integration/:id/connect/key` `{methodID?, answer: Form.Answer}` |
| OAuth: iniciar | `POST /api/integration/:id/connect/oauth` `{methodID, answer?, label?}` → `{attemptID, url, instructions, mode:"auto"\|"code", paste?, time}` |
| OAuth: estado | `GET /api/integration/:id/connect/oauth/:attemptID` → `pending`/`complete`/`failed`/`expired` |
| OAuth: completar | `POST …/:attemptID/complete` `{code?}` (o pegar la URL de redirección si `paste`) |
| OAuth: cancelar | `DELETE …/:attemptID` |
| Comando externo | `POST /api/integration/:id/connect/command` + `GET …/:attemptID` |
| Credenciales | `GET/POST /api/credential`, `PATCH /api/credential/:id`, `POST …/:id/activate`, `DELETE …/:id` |

### 4.7 Eventos

`GET /api/event?types=…` (opcional filtro) → SSE con `{type, ...}`. Catálogo en `packages/schema/src/event-manifest.ts` + `packages/schema/src/session-event.ts`. Mapa completo en §11.1.

---

## 5. Modelo de datos y adaptador

### 5.1 Mensajes

`GET /api/session/:id/message` devuelve `PublicSessionMessage[]`, unión por `type`:

| `type` | Contenido | Traducción a `UiMessage` |
|---|---|---|
| `user` | `{text, files?, agents?, skills?}` | burbuja de operador |
| `assistant` | `{content:[{type:"text"|"reasoning"|"tool"}], cost?, tokens?, finish?, error?, retry?, time}` | uno o varios `UiTextMessage` + `UiToolMessage` |
| `synthetic` | texto del sistema con `description` | mensaje atenuado (tipo `SISTEMA`) |
| `system` | `{text, description?}` | atenuado, colapsado |
| `skill` | `{skill, name, text}` | chip de skill |
| `shell` | `{command, status, exit, output}` | tarjeta de shell (fase O7) |
| `compaction` | resumen de compactación | separador |
| `idle` | marca de fin de turno | no se pinta (sí corta el "pensando") |
| `agentSelected` / `modelSelected` / `locationSwitched` | metadatos | no se pintan; alimentan el pie |

**Herramientas** (`AssistantTool`): `{id, name, state}` con `state.status ∈ streaming|running|completed|error`. Mapea 1:1 con la tarjeta actual:

| `state.status` | UI |
|---|---|
| `streaming` | `ToolCard` "preparando" + input parcial (`state.input` es string) |
| `running` | spinner + `metadata` (progreso) |
| `completed` | `content[]` renderizado + `metadata` |
| `error` | `error` + `content[]` opcional, tarjeta en rojo |

### 5.2 Regla de oro del streaming

Los `*.delta` son **efímeros** (live-only); los `*.ended` y `session.tool.success/failed` son **durables** y son la frontera reproducible. Consecuencia práctica, idéntica al patrón que ya existe en `App.tsx`:

1. acumular deltas en un buffer y volcar al estado cada `STREAM_FLUSH_MS` (100 ms);
2. volcar inmediatamente en `session.text.ended` / `session.reasoning.ended` / `session.tool.*`;
3. **al reconectar la SSE** (o al abrir sesión) hacer `GET /api/session/:id/message` y reemplazar el hilo — nunca confiar en que no se perdió nada.

### 5.3 Correlación

- Los eventos de texto/razonamiento/herramienta traen `sessionID` + `assistantMessageID` (+ `id` de tool, `ordinal` de bloque). **No** se localiza el mensaje por posición del array: se indexa por `assistantMessageID` (mismo bug que ya se resolvió en Pi Harness con `streamMsgId`).
- `session.status` (`busy`/`idle`/`retry`) sustituye a `status` + `agent_settled`: es el indicador de "trabajando", y `retry` trae `attempt`, `message`, `next` y opcionalmente un `action` (enlace de facturación del proveedor) → aviso en la UI.

### 5.4 Pie de estadísticas

- `session.step.ended` trae `cost` + `tokens` (durable, por paso).
- `session.usage.updated` trae `cost` + `tokens` acumulados (efímero).
- Contexto: `Model.Info.limit.context` (del selector) + `GET /api/session/:id/context` (mensajes activos tras la última compactación) para **estimar** el % a partir del tamaño del contexto, como hace hoy `SessionStats.tsx` con los datos del core. opencode no expone un `percent` ya calculado.

---

## 6. Fases

Cada fase deja la app arrancable y verificable. Esfuerzo: S ≤ 1 d, M 2–3 d, L 4–5 d.

### Fase O0a — Costura en la rama (M)

**Objetivo:** dejar el repo preparado para el segundo motor **sin cambiar ningún comportamiento** y con `main` verde. Este merge entra a `main` sin riesgo.

**Cambios**
- Rama `opencode` (worktree aparte, como hoy con `main`).
- `src/types.ts` → `src/types/ui.ts` + `src/types/pi.ts`, con `types.ts` reexportando. Puramente mecánico; `npx tsc --noEmit` es la red de seguridad.
- `src/lib/platform.ts` (nuevo): `openUrl`, `pickFolder`, `saveText` → los `invoke` de `lib/pi.ts`. `Markdown.tsx` pasa a usarlo (3 líneas). Sin Tauri (navegador) devuelve un error claro en vez de romper.
- `src/components/ToolCard.tsx`: aceptar `state` de opencode además del actual (unión discriminada, sin tocar el render de Pi).
- `src/main.tsx`: bandera de motor (`localStorage["pi-harness:engine"]` ?? `import.meta.env.VITE_ENGINE` ?? `"pi"`) + `React.lazy(() => import("./opencode/App"))` con `Suspense`. Por defecto **apagada**.
- `src/opencode/App.tsx`: placeholder que pinta "motor opencode: pendiente" (para que el chunk exista y la bandera no rompa).
- `src-tauri/src/opencode.rs` (nuevo, vacío) + `mod opencode;` y registro en `lib.rs`.
- `AGENTS.md`: sección "Segundo motor (rama `opencode`)" con el reparto de §3.4, y la ubicación correcta de `externalBin` (raíz de `bundle`, no `bundle.linux`).

**Criterios de aceptación**
- Con la bandera apagada, la app de Pi funciona **exactamente** igual (misma build, mismos chunks de arranque).
- Con `VITE_ENGINE=opencode`, la ventana muestra el placeholder y no arranca el sidecar de Pi.
- `npm run build` + `cargo check` limpios; el bundle inicial de Pi no cambia de tamaño.

**Verificación:** comparar `ls -l dist/assets` antes/después (el chunk de opencode debe ser aparte); abrir la app real y usarla un turno.

**Riesgos:** el split de `types.ts` toca imports de 10 ficheros → hacerlo con reexport para que el diff sea mínimo.

---

### Fase O0b — Sidecar y cliente HTTP (M)

**Objetivo:** el shell de opencode arranca el servidor, espera `ready` y pinta "conectado" con la versión.

**Cambios**
- `scripts/fetch-opencode.mjs` (nuevo): descarga del binario por plataforma + SHA-256 + sello de versión (análogo a `linux-fetch-node.mjs`/`macos-fetch-node.mjs`); escribe `src-tauri/binaries/opencode-<triple>`.
- `src-tauri/src/opencode.rs`:
  - `resolve_opencode_bin()`: orden de §3.3 (`OPENCODE_BIN` → junto al ejecutable → `src-tauri/binaries/` → PATH);
  - `spawn_server()`: modo A (`--stdio`, password generado por Rust, `PATH` = `sidecar_path()`, `current_dir` fijo, stdin y stdout en pipe, `process_group(0)`) o B (`--service`); handshake `{"url"}` con timeout; drenaje de stdout al log; tarea de supervisión que emite `oc://exited`;
  - comandos: `oc_start() -> {url, password, version}` (idempotente), `oc_stop()` (stdin → espera → `killpg`), error como enum serializable;
  - `RunEvent::Exit` → `oc_stop` (solo modo A).
- `src/opencode/lib/api.ts`: `request()` con `Authorization: Basic`, `Accept: application/json`, timeout, parseo de errores (`_tag`, `message`), y **wrapper de query** que distingue `location[directory]` de `directory`. Incluye `health()` (`GET /api/info` con reintentos hasta `ready`), que llama React, no Rust.
- `src/opencode/lib/events.ts`: `subscribe({types?, onEvent, onReconnect})` con `EventSource` + `auth_token` + backoff + `onReconnect` para resync. Se **recrea** tras cada `oc_start` o `oc://exited`, porque el token cambia con el password.
- `src-tauri/tauri.opencode.conf.json` (nuevo): `{"bundle":{"externalBin":["binaries/node","binaries/opencode"]}}`; `scripts/{linux,macos}-build.sh` aceptan un flag `--opencode` que lo pasa como `--config`. El `externalBin` va en la raíz de `bundle` (§3.4).
- CSP sigue en `null`. Al activarla más adelante, `connect-src` debe incluir `http://127.0.0.1:*`: lo usan `fetch` y `EventSource`.

**Criterios de aceptación**
- `npm run tauri-dev` con la bandera activa lanza el binario y muestra `opencode 2.2.5 · connected`.
- Al cerrar la ventana no queda proceso hijo ni nietos (modo A; `oc_stop` con grupo).
- Si el binario no existe o es < versión mínima, la app muestra error accionable y no arranca el chat.
- `scripts/linux-build.sh --opencode` produce un `.deb` que contiene ambos binarios; sin el flag, el `.deb` no cambia.
- `kill -9` a la app termina también el servidor (sale al cerrarse stdin).
- Recargar el webview no lanza un segundo servidor (`pgrep -fc "opencode serve"` = 1).
- Matar el servidor a mano muestra el error (`oc://exited`) y reiniciar recrea el `EventSource` con el password nuevo.
- El password no aparece en ningún log (Rust ni frontend).
- Sin clave en el entorno ni conexión, la lista de modelos contiene solo los gratis (`cost` = 0) y `opencode serve` no recibe `OPENCODE_API_KEY`.

**Verificación:** `cargo check`, `npx tsc --noEmit`, `curl -u opencode:$PASS http://127.0.0.1:PORT/api/info` desde fuera, `pgrep -f "opencode serve"` y `pgrep -g <pgid>` antes/después de cerrar, con cronómetro de parada (< 3 s).

**Riesgos:** tamaño del binario y firma en macOS (§3.4, Empaquetado); `--service` puede adoptar un servidor de la TUI (D-O2); la BD compartida (D-O18); la parada y el drenaje (§3.3) son lo más fácil de hacer mal.

---

### Fase O1 — Proyectos, sesiones y layout (M)

**Objetivo:** sidebar funcional y chat vacío con el hilo cargado desde la API.

**Cambios**
- `src/opencode/lib/sessions.ts`: `list({directory, cursor, search, archived})`, `create`, `get`, `update`, `remove`, `messages({id, limit, order, cursor, type})`, `active()`.
- `src/opencode/Sidebar.tsx` (nuevo, copia adaptada de `components/Sidebar.tsx`): sesiones de la API (`PublicSessionInfo`: `id`, `title`, `slug`, `time.created/updated`, `agent`, `model`, `location.directory`), paginación por cursor y `search`.
- Selector de proyecto: `GET /api/project` + diálogo nativo de carpeta (`pi_pick_folder`) → `directory` nuevo. Ya no hay "carpeta con JSONL": el proyecto aparece cuando el servidor lo registra.
- `src/opencode/App.tsx`: estado `server`, `location`, `sessions`, `activeSession`, `messages`, `status`.
- `components/SessionStats.tsx`: versión mínima (modelo + estado + contexto); el resto de props llega en O7.

**Criterios**
- Cambiar de proyecto lista sus sesiones y abre la última.
- Crear sesión nueva la deja activa y vacía.
- El spinner del sidebar coincide con `session.status` y `GET /api/session/active`.

**Riesgos:** `PublicSessionInfo` no es el JSONL (no hay "fichero de sesión" que enseñar en la ficha); `SessionInfoPanel` hay que reescribirlo (O7).

---

### Fase O2 — Render del chat y adaptador de eventos (L)

**Objetivo:** conversación en vivo con el mismo aspecto que Pi Harness.

**Cambios**
- Copiar sin cambios: `Markdown.tsx`, `CodeBlock.tsx`, `Thinking.tsx`, `Highlighted.tsx`, `lib/highlight.ts`, `lib/search.ts`, `ToolStatus.tsx`.
- `src/opencode/lib/adapters.ts`:
  - `toUiMessages(PublicSessionMessage[])` → `UiMessage[]` (partes → texto/razonamiento/tool, con `at` desde `time.created`);
  - `applyEvent(state, event)` → mutación tipada (tabla §11.1).
- `components/Chat.tsx`: **sin cambios de modelo** (`UiMessage` ya lleva `id`, y `UiToolMessage` ya lleva `toolId` y `status`); lo que cambia es el adaptador, que debe rellenar `id` = `assistantMessageID` + índice de bloque y `toolId` = `id` de la tool, y el shell, que indexa por id y no por posición.
- `src/opencode/App.tsx`: `pushDelta`/`flushStream` **igual que hoy** (buffer + 100 ms) y `resync()` en reconexión.
- `components/ToolCard.tsx`: añadir `"streaming"` a la unión de `status` (hoy `running`/`done`/`error`) y renderizar `content[]` (texto/imagen) con truncado propio (equivalente a `truncateResult`, 6000 car.).

**Criterios**
- Un turno con razonamiento + 3 herramientas se ve como hoy (razonamiento plegado, tarjetas intercaladas en orden).
- Streaming fluido; sin re-render por token (medir con el mismo banco de pruebas que `plan-chat-render.md`).
- Tras matar y reconectar la SSE, el hilo queda completo (resync).

**Riesgos:** el orden de las partes dentro de `assistant.content` no siempre es cronológico respecto a los eventos (los tool `id` sí son estables); mitigación: ordenar por `time.created` y usar el índice de `content` como desempate.

---

### Fase O3 — Enviar, interrumpir y cola (M)

**Objetivo:** compositor funcional con `steer`/`queue` e interrupción.

**Cambios**
- `src/opencode/lib/prompt.ts`: `prompt({sessionID, text, delivery, files?, agents?, skills?})`, `interrupt()`, `inbox()`.
- `src/opencode/Composer.tsx` (nuevo, extraído de `src/opencode/App.tsx`): `Enter` envía, `Shift+Enter` nueva línea, `Esc` interrumpe, botón de cola (`STEER`/`QUEUE`), deshabilitado mientras `status.type === "busy"` si la política lo exige.
- `src/opencode/App.tsx`: mensaje optimista local hasta que llegue `session.inbox.delivered`; si `inbox.enqueued`, chip "en cola" con opción de cancelar (`DELETE …/inbox/:id`).
- Aviso de `retry` (proveedor saturado) con el `action.link` si viene.

**Criterios**
- Enviar con `queue` durante un turno no rompe el orden; el chip desaparece al entregarse.
- `interrupt` deja el turno marcado como interrumpido (`session.execution.interrupted` con `reason:"user"`).

---

### Fase O4 — Permisos y formularios (M)

**Objetivo:** que el agente no se quede bloqueado pidiendo permiso.

**Cambios**
- `src/opencode/PermissionDialog.tsx` (nuevo, `z-[90]`, consume `Esc` como `LoginDialog`): muestra `action`, `resources[]`, `metadata`, `message` y tres botones `PERMITIR UNA VEZ` / `PERMITIR SIEMPRE` / `RECHAZAR`.
- `src/opencode/lib/permissions.ts`: `pending(sessionID)`, `reply({sessionID, requestID, decision, message?})`, `saved()`.
- `src/opencode/App.tsx`: cola de permisos (pueden llegar varios); al abrir sesión, `GET …/permission` para resincronizar los que quedaron pendientes.
- `src/opencode/FormDialog.tsx` (nuevo): formularios de opencode (`Form.Fields` → inputs) para preguntas del agente y para el login (O6).
- `components/SettingsDialog.tsx`: pestaña `PERMISOS` con las reglas guardadas (leer/editar/borrar).

**Criterios**
- Un `bash` que pide permiso bloquea el turno hasta responder, y la decisión se refleja en la UI al instante.
- `PERMITIR SIEMPRE` crea la regla y no vuelve a preguntar en esa sesión/proyecto.
- Cerrar la app con permisos pendientes no pierde el estado: al reabrir aparecen otra vez.

**Riesgos:** sin esto la app parece "colgada" (es el fallo más probable en una demo). **No se puede posponer más allá de O2.**

---

### Fase O5 — Modelo, solo gratis (S, reducida en rev. 5)

**Objetivo:** selector de modelo, solo gratis (rev. 5). Sin "nivel de razonamiento" ni selector de agente en v1; lo de abajo queda para después.

**Cambios**
- `src/opencode/lib/models.ts`: `list({directory})`, `defaultModel()`, `switchModel({sessionID, model:{providerID,id,variant}})`, `listAgents()`, `switchAgent()`.
- `components/Dropdown.tsx`: reutilizado tal cual; el bocadillo muestra `context`, coste in/out y variantes.
- Variante = "thinking": lista `model.variants[].id` (p. ej. `high`), se envía en `Model.Ref.variant`.
- Persistencia de la última selección por proyecto en `localStorage` (`pi-harness:model`), como hoy.

**Criterios**
- Cambiar variante cambia el razonamiento del siguiente turno (visible en `session.reasoning.delta`).
- Si el modelo no está disponible para esa `location`, el selector lo indica y no rompe la sesión.

---

### Fase O6 — Proveedores, login y credenciales (L) — fuera de v1

**Objetivo:** conectar proveedores sin salir de la app. Fuera de v1 (rev. 5): los gratis no necesitan login; se retoma si se quieren modelos de pago dentro de la app.

**Cambios**
- `src/opencode/ProvidersPanel.tsx` (nuevo, adaptado de `components/ProvidersPanel.tsx`): `GET /api/integration` → tarjetas con `methods[]` y `connections[]` (estado real, nunca supuesto).
- `src/opencode/LoginDialog.tsx` (nuevo; se apoya en `useLoginFlow.ts`):
  - **clave**: formulario (`Form.Fields`) → `connect/key`;
  - **OAuth**: `connect/oauth` → abrir `url` con `pi_open_url`, mostrar `instructions`, *polling* de estado cada 1–2 s hasta `complete`/`failed`/`expired`, y `complete` con `code` si `mode === "code"` o `paste`;
  - **comando**: `connect/command` + polling;
  - **externo/env**: solo informativo.
- `src/opencode/CredentialsPanel.tsx`: listar/activar/borrar credenciales (`/api/credential`), **sin mostrar el secreto** (§11.4).
- Tras conectar/desconectar: recargar `GET /api/model`, `GET /api/provider` y, si el catálogo no cambia, `POST /api/location/reload`.

**Criterios**
- Conectar una clave inválida muestra el error del proveedor sin dejar credencial a medias.
- Cancelar un OAuth (`DELETE …/:attemptID`) no escribe credencial.
- La clave nunca aparece en logs ni en la UI tras guardarse.

**Riesgos:** el modelo de integraciones es más rico que el de Pi (métodos, formularios, intentos). Presupuestar margen: es la fase con más incógnitas.

---

### Fase O7 — Extras y paridad de acabado (M) — reducida en v1

**En v1 solo:** export, búsqueda, tema y fuente, reutilizados tal cual. El resto de esta fase queda fuera de v1 (rev. 5).

- **Ficha de sesión** (`SessionInfoPanel`): id, título, `location.directory`, proyecto, `time.created/updated`, modelo/agente/variante, tokens y coste (de `step.ended`), nº de mensajes.
- **Diff y revert**: `GET …/diff`, `revert/stage|commit|clear`; vista de diff simple (texto mono con `+`/`-`), no el editor completo de ellos.
- **Skills y comandos**: `GET /api/skill` y `/api/command` → paleta con `/`; ejecutar con `session/command`.
- **Export, búsqueda, tema, fuente**: copiar de Pi Harness sin cambios (`lib/export.ts`, `Chat` search, `lib/theme.ts`, `lib/prefs.ts`).
- **Compactación**: botón `COMPACTAR` + aviso cuando el contexto pase del 70 %/90 %.
- **Shell/PTY**: solo si se pide (`session.shell` ya está en la API; PTY es otra historia).

---

## 7. Decisiones

| ID | Decisión | Opciones | Recomendación |
|----|----------|----------|---------------|
| **D-O0** | Dónde vive el trabajo | (a) repo nuevo derivado; (b) **rama `opencode` de este repo, integración aditiva**; (c) modo dual con `Engine` común desde el día 1 | **(b)**: no rompe las releases ni la app actual (que es lo que funciona), y permite extraer `Engine` después con las dos implementaciones delante. Ver §3.4 |
| **D-O1** | Cliente HTTP | (a) `@opencode/client/promise`; (b) cliente propio sobre `openapi.json` (`openapi-typescript`); (c) wrappers a mano | **(c) para el núcleo (≈20 llamadas) y (b) si crece**: (a) arrastra `@opencode/schema`+`protocol` (Effect) al bundle y sus `exports` apuntan a fuente `.ts` |
| **D-O2** | Ciclo de vida del servidor | (a) `--stdio` (puerto efímero, propiedad de la app); (b) `--service` (compartido con TUI/app oficial) | **(a) para v1**: proceso propio y parada controlada (§3.3). La BD y las credenciales siguen siendo las compartidas salvo D-O18. (b) da sesiones compartidas y evita dos dueños de ejecución; migrar a (b) cuando se quiera continuidad con la TUI |
| **D-O3** | Estado de UI | (a) `App.tsx` con props down (como hoy); (b) store externo (Zustand) | **(a)**: coherencia con el proyecto y menos superficie nueva |
| **D-O4** | Auth de SSE | (a) `?auth_token=base64("opencode:pass")`; (b) cookie de sesión (`issueSession`); (c) proxy en Rust | **(a)**: soportado por el servidor, sin cookies ni proxy |
| **D-O5** | Permisos por defecto | (a) preguntar siempre (como opencode); (b) reglas `allow` por proyecto al crear sesión | **(a) en v1**, con `PERMITIR SIEMPRE` para reducir fricción; (b) cuando exista editor de reglas |
| **D-O6** | Resync tras reconexión | (a) refetch completo de mensajes; (b) refetch solo si hubo hueco detectable | **(a)**: es barato (paginado) y la SSE no garantiza continuidad |
| **D-O7** | Truncado de resultados de tools | (a) 6000 car. (como Pi Harness); (b) el que traiga `content[]` sin tocar | **(a)**, aplicado en el adaptador, con marca `truncated` |
| **D-O8** | "Thinking" | (a) variantes de modelo; (b) slider propio mapeado a variante | **(a)**: es lo que entiende el core; (b) solo cosmético encima |
| **D-O9** | Fichero de export | (a) reutilizar `pi_save_text` tal cual; (b) alias `oc_save_text` al mismo comando | **(a)**: el comando ya es genérico; el nombre `pi_*` es deuda de nombres, no de motor. Renombrar a `save_text` en un merge aparte si molesta |
| **D-O10** | Empaquetado del binario | (a) descargar release oficial; (b) compilarlo en CI desde el repo clonado | **(a)**: reproducible y barato; (b) solo si hay que parchear |
| **D-O11** | Versión mínima | pin exacto (p. ej. `2.2.5`) + chequeo al arrancar | **pin exacto**: el adaptador depende de nombres de eventos |
| **D-O12** | Sesiones compartidas | (a) no ejecutan en común (modo A); (b) sí (modo B) | **(a) en v1** para la ejecución. Las sesiones se ven en la TUI porque la BD es la misma (D-O18); (b) es lo que hace su app de escritorio y es el destino natural |
| **D-O13** | Credenciales en UI | (a) mostrar solo metadatos (label, tipo, integración); (b) mostrar el secreto con "revelar" | **(a)**: `GET /api/credential` devuelve el secreto; no pintarlo evita fugas por captura |
| **D-O14** | Puerto de desarrollo | 1422 (1420 y 1421 ocupados) | **1422** con `strictPort`, cambiado en `build.devUrl` (patch) y en `vite.config.ts` a la vez (§3.4) |
| **D-O15** | Cuándo se extrae la interfaz `Engine` | (a) antes de empezar (refactor grande de `App.tsx`); (b) **después** de que el shell de opencode funcione | **(b)**: extraer la interfaz de dos implementaciones reales es más seguro que adivinarla; (a) son 3–5 días de refactor con riesgo sobre lo que ya funciona |
| **D-O16** | Empaquetado mientras la bandera esté apagada | (a) meter `binaries/opencode` en `tauri.conf.json` desde el principio; (b) **conf de variante** `tauri.opencode.conf.json` solo para builds de la rama | **(b)**: las releases de `main` no engordan ni cambian. **Superada por D-V14** al integrar: el binario va dentro (`.deb` ~172 MB) |
| **D-O17** | Selección de motor | (a) solo variable de entorno de build; (b) **`localStorage` + `VITE_ENGINE`** | **(b)**: permite probar los dos motores con el mismo binario de dev, sin rebuild |
| **D-O18** | Aislamiento de datos (BD y credenciales) | (a) BD compartida por defecto (XDG): sesiones y login compartidos con la TUI y la app oficial; (b) `OPENCODE_DB` propio de la app: sesiones y credenciales separadas, hay que reconectar cada proveedor; (c) `XDG_DATA_HOME` propio: aísla también el resto del estado de opencode | **Decidir con el usuario antes de O0b.** Recomendación **(a)** para v1: reutiliza login y sesiones sin fricción, y las sesiones de la app aparecen en la TUI. (b) o (c) solo si se quiere separar. El nombre de la BD depende del canal (`database-path.ts`) |
| **D-O19** | Parada del servidor | (a) `start_kill()` (SIGKILL, como el sidecar de Pi hoy); (b) cerrar stdin → espera de 3 s → `killpg` | **(b)**: cierre limpio con SQLite WAL y espera corta; (a) corta escrituras en curso |
| **D-O20** | Quién genera el password y quién hace el health | (a) Rust genera el password y React hace `GET /api/info`; (b) Rust lee el password del servidor; (c) Rust hace el health con HTTP propio | **(a)**: en `--stdio` el servidor no imprime el password (`server-process.ts:209`, solo en foreground), y (c) añade un cliente HTTP a Rust solo para una comprobación que hace el frontend |
| **D-O21** | Reinicio tras una caída del servidor | (a) avisar (`oc://exited`) y la UI ofrece reiniciar; (b) reinicio automático con backoff | **(a) en v1**: un reinicio silencioso cambia el password y recrea la conexión sin que el usuario lo sepa. (b) cuando haya datos de caídas |
| **D-O22** | Alcance de v1 | (a) motor completo (O0–O7); (b) solo modelos gratis de Zen, sin login ni modelos de pago | **(b)**: es el objetivo declarado; los de pago ya funcionan en Pi con `opencode-go`. Se amplía si hay demanda |
| **D-O23** | Lista de modelos gratis | (a) lista fija en código; (b) leer de `GET /api/model` los de `cost` = 0 del proveedor `opencode` | **(b)**: la lista rota (plan-modelos §8.3) y `enabled` depende de si hay clave; filtrar por coste es estable |

---

## 8. Orden y esfuerzo

| Orden | Fase | Esfuerzo | Depende de | Por qué aquí |
|---|---|---|---|---|
| 1 | **O0a Costura** (rama) | M | — | Deja `main` verde y sin cambio de comportamiento; es el único merge que toca ficheros existentes |
| 2 | O0b Sidecar + HTTP | M | O0a | Sin esto no hay nada que probar |
| 3 | O1 Sesiones y layout | M | O0b | Da forma de app y permite navegar sesiones reales |
| 4 | O2 Render + adaptador | L | O1 | El núcleo visible; valida que los eventos bastan |
| 5 | O4 Permisos | M | O2 | **Bloqueante funcional**: sin permisos el agente se para |
| 6 | O3 Composer | M | O2 | Enviar/interrumpir; se solapa con O4 en pruebas |
| 7 | O5 Modelo (solo gratis) | S | O1 | Mínimo para elegir modelo gratis |
| 8 | O6 Proveedores/login | — | — | **Fuera de v1** (rev. 5): los gratis no lo necesitan |
| 9 | O7 Extras (reducida) | S | O1–O5 | En v1: export, búsqueda, tema, fuente |

El spike de §12 va **antes** de O0b: responde a D-O18 (con el usuario), a D-O19 y a la forma real del stdout del servidor.

**Alcance v1 (rev. 5):** ~14–19 días según los tamaños del plan (sin O6; O5 y O7 reducidas).

Total orientativo del plan completo: **3–4 semanas** de trabajo enfocado para un equivalente funcional a Pi Harness (sin PTY, worktrees ni MCP), **más la costura O0a** (2–3 días), que es lo único que toca código existente.

---

## 9. Verificación transversal

- `npx tsc --noEmit`, `npm run build`, `cd src-tauri && cargo check`.
- **`main` siempre verde**: después de cada merge de la rama, comprobar que la app de Pi arranca y responde un turno con la bandera apagada. Es la condición que hace segura la integración.
- **Bundle inicial intacto**: comparar el tamaño de `dist/assets/index-*.js` antes/después de O0a; el shell de opencode debe ir en un chunk propio.
- **Desarrollo en navegador** (ventaja nueva): `npm run dev` + abrir `http://localhost:1422` con el servidor ya arrancado a mano (`OPENCODE_PASSWORD=x opencode serve --port 4096`); el 90 % de la UI se prueba sin Tauri.
- **Banco de pruebas sin gastar tokens**: driver Node contra la API (crear sesión en un directorio temporal con `XDG_DATA_HOME` y `OPENCODE_DB` aislados), igual que el driver que se usó para verificar el login de Pi.
- **Aislamiento**: siempre `HOME`/`XDG_DATA_HOME`/`XDG_STATE_HOME` temporales en pruebas automáticas para no tocar las sesiones reales del usuario.
- **Ciclo de vida**: `kill -9` a la app y `pgrep` (el servidor debe salir al cerrarse stdin); recarga del webview sin segundo servidor; `oc_stop` sin nietos (`pgrep -g`).
- **Secretos**: `grep` del password y de la clave de prueba en `/tmp/*.log` debe dar cero (incluido el log de Rust, que nunca imprime `OPENCODE_PASSWORD`); la UI no pinta secretos.
- **Capturas**: solo de la ventana, por el portal de GNOME, y borrarlas al terminar (`AGENTS.md`).
- **Casos manuales fijos**:
  1. turno con razonamiento + 3 herramientas + tabla y bloque de código;
  2. `bash` que pide permiso (aceptar / rechazar / siempre);
  3. envío con `queue` durante un turno + interrupción;
  4. reconexión de la SSE (matar el servidor y relanzarlo) → hilo completo;
  5. login de API key válida, inválida y cancelada;
  6. sesión de 500+ mensajes (scroll, búsqueda, export);
  7. parada con un `bash` en curso: sin servidor ni nietos vivos tras cerrar;
  8. caída del servidor a mano: aviso, reinicio y `EventSource` recreado.

---

## 10. Fuera de alcance (también después de O7)

- Terminal PTY embebida, worktrees, MCP manager, voz, subagentes visuales.
- Paridad visual con la app oficial de opencode (Solid + Tailwind 4).
- Multi-ventana, sincronización entre máquinas, pairing remoto (`/api/pair`).
- Publicar en GitHub Releases desde la rama: `scripts/release.sh` exige `main` limpio, escribe la versión en 4 ficheros y etiqueta. La rama no publica; se publica desde `main` cuando el motor esté tras bandera o sea el de defecto.
- Migrar Pi Harness a opencode: son motores distintos, con almacenamiento distinto; no hay importación de sesiones prevista (opencode tiene `experimental/session/import`, se estudiaría aparte).

> **Lo que queda fuera de v1** (ficha ampliada, diff/revert, skills y comandos, compactación, PTY, O6, worktrees/MCP, empaquetado y publicación) está planificado en **`docs/plan-opencode-v2.md`** (fases V0–V8, decisiones D-V1…D-V12).

---

## 11. Anexos

### 11.1 Mapa de eventos SSE → UI

| Evento | Tipo | Acción en la UI |
|---|---|---|
| `server.connected` | efímero | marca conexión; dispara `resync()` |
| `session.created` / `session.renamed` / `session.archived` / `session.deleted` | durable | refrescar sidebar |
| `session.status` `{idle\|busy\|retry}` | efímero | spinner, "pensando", aviso de reintento |
| `session.step.started` | durable | nuevo mensaje del asistente (`assistantMessageID`) |
| `session.text.started` / `.delta` / `.ended` | mixto | buffer → `pushDelta("text")`; `ended` cierra el bloque (`ordinal`) |
| `session.reasoning.started` / `.delta` / `.ended` | mixto | buffer → `pushDelta("thinking")`; pliega al acabar si no hay texto |
| `session.tool.input.started` / `.delta` / `.ended` | mixto | tarjeta en estado `streaming` con input parcial |
| `session.tool.called` | durable | tarjeta `running` con `input` |
| `session.tool.progress` | efímero | `metadata` de progreso |
| `session.tool.success` / `.failed` | durable | tarjeta `completed` / `error` + `content[]` |
| `session.step.ended` | durable | coste/tokens del paso; pie de stats |
| `session.usage.updated` | efímero | acumulados del pie |
| `session.execution.started/succeeded/failed/interrupted` | durable | estado del turno; marca de interrupción |
| `session.retry.scheduled` | durable | aviso "reintentando (n)" |
| `session.compaction.started/delta/ended/failed` | mixto | separador + progreso de compactación |
| `session.inbox.enqueued/delivered/cancelled/delivery.changed` | durable | chip "en cola" |
| `session.permission.*` / `permission.asked` / `permission.replied` | efímero | abrir/cerrar `PermissionDialog` |
| `form.created` / `form.replied` / `form.cancelled` | efímero | abrir/cerrar `FormDialog` |
| `session.step.failed` / `session.execution.failed` | durable | tarjeta de error con `SessionError.Error` (no existe un `session.error` genérico) |
| `credential.updated` / `credential.switched` / `integration.updated` | efímero | refrescar catálogo de proveedores |

> El catálogo autoritativo es `packages/schema/src/event-manifest.ts` (`ServerDefinitions`). Antes de implementar cada fase, contrastar la lista contra la versión pineada.

### 11.2 Variables de entorno relevantes

| Variable | Uso |
|---|---|
| `OPENCODE_PASSWORD` (o `OPENCODE_SERVER_PASSWORD`) | password que inyectamos al lanzar; el servidor lo adopta |
| `OPENCODE_DB` | ruta del SQLite (útil para aislar pruebas). Si el canal no es `latest`/`dev`/`beta`/`next`/`prod`, el nombre incluye el canal (`opencode-<canal>.db`, `database-path.ts`). **Las credenciales están en esa BD** (D-O18) |
| `XDG_DATA_HOME` / `XDG_STATE_HOME` / `XDG_CONFIG_HOME` | datos, registro del servicio y config |
| `OPENCODE_CONFIG_DIR`, `OPENCODE_CONFIG`, `OPENCODE_CONFIG_CONTENT` | configuración (para un perfil propio de la app) |
| `OPENCODE_DISABLE_MODELS_FETCH`, `OPENCODE_MODELS_PATH` | catálogo de modelos offline |
| `OPENCODE_BIN` (nuestra) | override de la ruta del binario |

### 11.3 Estructura de ficheros propuesta

```
Pi-Harness/                        # el repo de siempre
├── src/
│   ├── App.tsx                    # shell de Pi (SIN tocar)
│   ├── main.tsx                   # selector de motor (bandera; por defecto "pi")
│   ├── types/
│   │   ├── ui.ts                  # UiMessage, ToolState, ModelInfo, ContextUsage, EngineStatus
│   │   └── pi.ts                  # PiEvent, ReadyPayload, TranscriptEntry, Auth*
│   ├── types.ts                   # reexport (no rompe imports)
│   ├── lib/platform.ts            # openUrl / pickFolder / saveText (compartido)
│   ├── opencode/
│   │   ├── App.tsx                # shell de opencode
│   │   ├── Sidebar.tsx  Composer.tsx
│   │   ├── PermissionDialog.tsx  FormDialog.tsx
│   │   ├── ProvidersPanel.tsx  LoginDialog.tsx  CredentialsPanel.tsx
│   │   ├── hooks/useLoginFlow.ts
│   │   └── lib/{api,events,adapters,sessions,models,prompt,permissions,integrations}.ts
│   └── components/                # compartidos (Markdown, CodeBlock, Thinking, ToolCard,
│                                  # Chat, Dropdown, SearchBar, Highlighted, SettingsDialog…)
├── src-tauri/
│   ├── src/lib.rs                 # + `mod opencode;` y ~10 líneas de registro
│   ├── src/opencode.rs            # resolver, spawn, handshake, drenaje, supervisión, parada (sin health: lo hace React)
│   ├── tauri.opencode.conf.json   # externalBin con node + opencode (solo builds de la rama)
│   └── binaries/                  # node-<triple> (Pi) + opencode-<triple> (rama)
├── scripts/fetch-opencode.mjs     # descarga + SHA-256 + sello
└── docs/plan-opencode.md          # este documento
```

### 11.4 Seguridad

1. **Password del servidor**: lo genera Rust por ejecución (32 bytes con `getrandom`, base64url; `--stdio` no lo imprime), vive solo en memoria de Rust y del webview, y nunca va a logs, eventos Tauri ni `localStorage`.
2. **Bind loopback**: `--hostname 127.0.0.1` explícito; nunca `0.0.0.0` en v1.
3. **`GET /api/credential` devuelve secretos**: no pintarlos, no loguearlos, no incluirlos en export.
4. **SSE con token en query**: queda en el historial de peticiones del webview; asumible en loopback (mismo criterio que opencode), pero no enlazar nunca esa URL desde fuera. El token se acepta en cualquier ruta del servidor, no solo en SSE.
5. **`pi_open_url`** solo `http/https/mailto` (igual que hoy).
6. **Permisos**: nunca auto-aceptar. Al cerrar la app no se intenta responder desde Rust durante `RunEvent::Exit` (no es fiable): el permiso queda en la BD y reaparece al reabrir (§6, O4). Un `reject` implícito exigiría una petición HTTP en el cierre; se descarta.
7. **El password es control del agente**: con él se ejecuta el tool `bash`. Cualquier inyección en el webview equivale a ejecutar comandos en la máquina. Por eso: Markdown sin HTML (sin `rehype-raw`), CSP cuando se active, y ningún `dangerouslySetInnerHTML` con datos del servidor (solo hljs, ya así).
8. **`--service`**: el password de un servicio compartido vive en claro en `service.json` (`service-probe.ts:52`). Leerlo desde Rust es manejar un secreto ajeno: fuera de v1.

### 11.5 Referencias exactas en el repo de opencode

| Tema | Ruta |
|---|---|
| API (contrato) | `packages/protocol/openapi.json`, `packages/protocol/src/groups/*.ts` |
| Eventos | `packages/schema/src/event-manifest.ts`, `session-event.ts`, `session-status-event.ts` |
| Mensajes y partes | `packages/schema/src/session-message.ts` |
| Permisos | `packages/schema/src/permission.ts`, `packages/protocol/src/groups/permission.ts` |
| Integraciones/credenciales | `packages/schema/src/integration.ts`, `credential.ts`, `packages/protocol/src/groups/integration.ts` |
| Servidor y auth | `packages/server/src/auth.ts`, `middleware/authorization.ts`, `cors.ts`, `process.ts` |
| Ciclo de vida del binario | `packages/cli/src/server-process.ts`: `{url}` en la línea 208, password solo en foreground (209), `waitForStdinClose` (233) |
| Reto 401 y `auth_token` | `packages/server/src/middleware/authorization.ts` (`challengeRequest`, `AUTH_TOKEN_QUERY`) |
| BD y canal | `packages/cli/src/database-path.ts` |
| Servicio de fondo | `packages/client/src/promise/service.ts`, `service-probe.ts` (`~/.local/state/opencode/service.json`) |
| BD | `packages/core/src/database/database.ts` (WAL, `busy_timeout`), `packages/cli/src/database-path.ts` |
| Empaquetado | `packages/cli/script/build.ts` (targets Bun por plataforma) |
| SDK embebido (alternativa) | `packages/sdk/src/internal/host.ts` |
| UI oficial (referencia de UX) | `packages/app/` (Solid), `packages/desktop/` (Electron) |

---

## 12. Siguiente paso propuesto

**Rev. 5:** la puerta de cupo se descarta (decisión del usuario). La pregunta de términos no bloquea el desarrollo, solo la distribución.

1. **Crear la rama `opencode`** (worktree aparte, como se hace hoy con `main`).
2. **O0a (costura), con la bandera apagada**: split de `types.ts`, `lib/platform.ts`, `ToolCard` con los estados extra, selector de motor en `main.tsx`, `src-tauri/src/opencode.rs` vacío y sección nueva en `AGENTS.md`. Ese merge puede entrar a `main` sin riesgo.
3. **Spike de 1 día** dentro de la rama: lanzar el binario, `GET /api/session`, crear una sesión en un directorio temporal, enviar un prompt y pintar los deltas en la `Chat.tsx` compartida con datos normalizados. Preguntas que el spike debe cerrar (rev. 4): (i) qué escribe el servidor en stdout además de la línea `{url}`; (ii) cuánto tarda en salir al cerrar stdin frente a SIGTERM; (iii) hijos vivos tras parar (`pgrep -g`); (iv) si `opencode --version` funciona sin servidor; (v) tamaño del binario y del `.deb`; (vi) si las releases publican checksums; (vii) efecto de `XDG_DATA_HOME` y `OPENCODE_DB` sobre las credenciales (cierra D-O18).

Si el spike sale limpio, O0b–O2 son mecánicas. Si falla, el punto de fallo dirá si conviene reconsiderar D-O2 (transporte) o D-O1 (cliente).

---

## 13. Estado de implementación (2026-11-08)

### O0a — Costura: hecha

- Rama `opencode` (local; `main` sigue publicando).
- `src/types/ui.ts` (compartido) + `src/types/pi.ts` (protocolo de Pi); `src/types.ts` reexporta. Cero cambios en los imports existentes.
- `src/lib/platform.ts`: `openUrl` / `pickFolder` / `saveText`; `Markdown.tsx` ya no depende de `lib/pi.ts`. Sin Tauri devuelve error claro (salvo `openUrl`, que abre pestaña).
- `src/lib/engine.ts` + `src/main.tsx`: bandera `pi-harness:engine` / `VITE_ENGINE`, `App` de Pi estático y shell de opencode en `React.lazy`.
- `ToolCard` acepta `status: "streaming"` (opencode) y muestra `progress` cuando aún no hay resultado.
- `src-tauri/src/opencode.rs` + `mod opencode;`.

**Coste medido en el bundle** (build de `main` vs rama): chunk inicial 491,78 kB → 493,94 kB (+2,16 kB; gzip 148,29 → 149,18 kB). El shell de opencode va aparte (`App-*.js`: 9,05 kB; gzip 3,57 kB) y no se descarga con la bandera apagada.

### O0b — Sidecar y cliente HTTP: hecha

- `scripts/fetch-opencode.mjs` (nuevo): release oficial pineada (`OPENCODE_VERSION=2.2.5`), verifica `SHA256SUMS`, extrae `opencode` a `src-tauri/binaries/opencode-<triple>` + sello. `npm run fetch-opencode`.
- `src-tauri/src/opencode.rs`: resolver (`OPENCODE_BIN` → junto al ejecutable → `binaries/` → PATH), `--version` (mínimo 2.2.5), `serve --stdio --port 0 --hostname 127.0.0.1`, password de 32 bytes de `/dev/urandom` en base64url, handshake `{"url"}` con timeout 30 s, drenaje de stdout/stderr, supervisión con `oc://exited`, `process_group(0)`, parada ordenada (stdin → 3 s → `SIGKILL` al grupo), `RunEvent::Exit`. Error serializable `OcError`. 3 tests unitarios (versiones, base64url, password).
- `src/opencode/lib/api.ts`: `OcClient` con Basic auth, query con `location[directory]` vs `directory`, `OcApiError`, `serverInfo` y `waitForServer` (health en React).
- `src/opencode/lib/events.ts`: `subscribe()` con `?auth_token=`, backoff y `onReconnect`; `listenProcessExit()`.
- `src/opencode/App.tsx`: arranca, espera `ready`, pinta estado/versión/pid, lista los últimos eventos SSE, parar/arrancar y volver a Pi.
- `src-tauri/tauri.opencode.conf.json` + flag `--opencode` en `scripts/{linux,macos}-build.sh`; `npm run tauri-dev-opencode`.

**Spike (§12) resuelto con medidas:**

| Pregunta | Resultado |
|---|---|
| (i) qué escribe stdout | **solo** la línea `{"url":"http://127.0.0.1:NNNN"}`; stderr vacío (logs a `~/.local/share/opencode/log/opencode.log`) |
| (ii) salida al cerrar stdin | **~113 ms** (medido 3 veces: 113/113/113) |
| (iii) hijos vivos tras parar | **ninguno**; con `--stdio` el servidor no lanza hijos hasta que hay una sesión con tools |
| (iv) `--version` sin servidor | **sí**: `opencode v2.2.5`, exit 0 |
| (v) tamaño | binario **241 MiB**; comprimido zstd-3 116 MB / xz-1 104 MB → el `.deb` pasaría de 57 MB a ~160–190 MB |
| (vi) checksums | **sí**: `SHA256SUMS` en la release (26 assets) |
| (vii) `XDG_DATA_HOME` / `OPENCODE_DB` | aíslan la BD; sin credenciales el proveedor usa `apiKey: "public"` y los gratis quedan habilitados (cierra D-O18) |

**Verificado en la app real** (`npm run tauri-dev-opencode`): Rust lanza el binario de `src-tauri/binaries/`, handshake correcto, `GET /api/event` responde **200** tras el fix del filtro de tipos (§14), `SIGKILL` de la app deja el servidor cerrado en **113 ms** sin procesos huérfanos y el password no aparece en ningún log.

---

### O1 — Proyectos, sesiones y layout: hecha

- `src/opencode/lib/sessions.ts`: `listSessions` (directory/search/archived/order + cursor), `createSession`, `getSession`, `updateSession` (título/archivar), `deleteSession`, `activeSessions`, `listProjects`, `getLocation`, `listMessages` (para O2) y helpers de presentación (`sessionLabel`, `sessionModelKey`, `sessionTokenTotal`).
- `src/opencode/lib/format.ts`: `ago` (epoch ms), `shortPath`, `fmtTokens`, `fmtCost`, `fullDate`. No se toca `utils.ts`: sus helpers trabajan con ISO.
- `src/opencode/Sidebar.tsx`: copia adaptada (mismos estilos y asa de redimensionado) con dropdown de proyecto, búsqueda delegada al servidor (300 ms), lista paginada por cursor («cargar más»), punto ámbar si la sesión está en ejecución, LED de estado y versión del servidor al pie.
- `src/opencode/App.tsx`: estado completo (`phase`, `handle`, `location`, `projects`, `sessions`, `cursor`, `session`, `busyIds`), efectos de carga, SSE (`session.status` → `busyIds`; `created/renamed/archived/deleted` → refresco con debounce) y panel de sesión (el chat llega en O2). Pantalla de estado para arranque/parada/errores. `switchToPi` y parada manual.
- Modo navegador: sin Tauri, `startServer()` usa `VITE_OC_URL` + `VITE_OC_PASSWORD` (útil para desarrollar la UI con un `opencode serve` a mano).

**Verificado contra un servidor real** (smoke con Node `--experimental-transform-types`, sin UI): `waitForServer`, `getLocation`, `createSession`, `listSessions` (con `search` y `archived`), `updateSession` (renombrar), `listProjects`, `activeSessions` y `deleteSession` — todo 200 y con las formas esperadas. `tsc` y `npm run build` limpios; el shell de opencode sigue en chunk aparte (21 kB).

**Nota**: una sesión creada sin modelo explícito vuelve **sin `model`** (se fija en el primer turno). El selector de modelo es O5.

### O2 — Render del chat y adaptador de eventos: hecha

- `src/opencode/lib/adapters.ts`:
  - `toUiMessages()`: `assistant.content` (razonamiento + texto + tools) → `UiTextMessage` (razonamiento en `thinking`) + una `UiToolMessage` por tool; `shell` → `UiCommandMessage`; `synthetic` → texto atenuado; `idle`/`compaction` no se pintan. Resultados truncados a **6000** caracteres con `resultTruncated`.
  - `applyEvent()`: eventos durables (step/text/reasoning/tool/execution) sobre el hilo, localizando por `assistantMessageID` y por `id` de tool.
  - Buffer de deltas (`pushStreamEvent` / `flushBuffer`): `session.text.delta`, `session.reasoning.delta` y `session.tool.input.delta` se acumulan y se vuelcan cada **100 ms** (mismo `STREAM_FLUSH_MS` que el shell de Pi). El input parcial se parsea a objeto al cerrar (`tool.input.ended`).
- `components/Chat.tsx`: prop nueva `assistantLabel` (por defecto `PI`; el shell pasa `OPENCODE`). Nada más cambia.
- `src/opencode/App.tsx`: `messages` + refs (`messagesRef`, buffer, sesión activa), carga del hilo al abrir (`GET …/message?order=asc&limit=200`), SSE con deltas al buffer, **resync al reconectar**, refresco de la ficha al cerrar turno y `SessionStats` (tokens/coste con la forma de Pi) bajo el chat.

**Verificado con datos reales** (copia de la BD del usuario servida por un `opencode serve` temporal, sin tocar la original): una sesión de 47 mensajes → **84 `UiMessage`** (42 texto, 41 tools, 1 shell), 38 con razonamiento, 40 tools con resultado y **6 truncadas**. Simulación de turno en vivo: deltas de texto, `tool.input.*` (texto parcial → objeto), `tool.success` con `content` y fin de `streaming` en `step.ended`. `tsc` y build limpios (shell de opencode: 30,2 kB).

**Nota**: una sesión con `text` vacío y solo razonamiento (turno con tools) se pinta como mensaje con razonamiento + tarjetas, igual que en Pi.

### O4 — Permisos y reglas guardadas: hecha

- `src/opencode/lib/permissions.ts`: `listPermissionRequests` (por location), `listSessionPermissions` (resync al abrir), `replyPermission` (`once`/`always`/`reject` + `message`), `listSavedRules`, `deleteSavedRule`, `updateSavedRule`, `permissionSummary`.
- `src/opencode/PermissionDialog.tsx`: modal `z-[90]` que **no se cierra con Esc** (el turno está bloqueado; hay que decidir), con recursos, `message` y las filas de `metadata` que sean escalares. `PERMITIR UNA VEZ` / `PERMITIR SIEMPRE` (solo si el servidor manda `save[]`) / `RECHAZAR` con motivo opcional en un segundo paso.
- `src/opencode/PermissionsPanel.tsx`: reglas guardadas del proyecto con borrado (escudo de la cabecera). En el plan era una pestaña de Ajustes; el shell aún no tiene Ajustes (O7), así que es un panel propio.
- `src/opencode/App.tsx`: cola de permisos por id (`permission.asked` → encolar; `permission.replied` → quitar; al abrir sesión, `GET …/permission` para los que quedaron pendientes antes de arrancar).

**Hallazgo importante sobre cuándo se pide permiso**: los agentes por defecto permiten casi todo (`build` y `plan` llevan `{action:"*",resource:"*",effect:"allow"}`), así que **el diálogo no salta con `bash`/`edit` normales**. Sí salta con reglas explícitas (`permissions` en `opencode.json`), con `read` de `*.env` (el default pide) y con herramientas/plugins que lo pidan. Verificado: `POST /api/session/:id/permission` con `{action:"read", resources:["/tmp/secret.env"], agent:"build"}` devuelve `effect:"ask"` y aparece en `GET …/permission`; tras `reply` desaparece.

**`always` necesita `save[]`**: `Permission.reply` solo persiste la regla si `request.save?.length > 0`; sin `save` se comporta como `once`. El botón «permitir siempre» se oculta en ese caso y se explica por qué.

### O3 — Enviar, interrumpir y cola: hecha

- `src/opencode/lib/prompt.ts`: `sendPrompt` (`delivery: steer|queue`, `resume` para admitir sin arrancar turno), `interruptSession`, `listInbox`, `cancelInboxItem`, `updateInboxDelivery`.
- `src/opencode/Composer.tsx`: `Enter` envía · `Shift+Enter` salta línea · **`Esc` interrumpe**; conmutador **STEER / COLA**; lista de mensajes en cola con ✕ para cancelar; avisos y error del servidor; botón INTERRUMPIR mientras hay turno.
- `src/opencode/App.tsx`: mensaje optimista con el **id que devuelve el servidor** (`data.id`), así el hilo no se duplica al recargar; cola sincronizada con `session.inbox.enqueued` / `delivered` / `cancelled`; `session.retry.scheduled` → aviso «REINTENTANDO (n)»; la cola se limpia al cambiar de sesión.

**Verificado contra un servidor real** (sin gastar modelo: `resume: false` admite el mensaje sin arrancar turno): `sendPrompt` devuelve `{id, delivery, payload.text}`, `listInbox` lista los dos mensajes en cola, `updateInboxDelivery` cambia `queue→steer`, `cancelInboxItem` deja uno y `interruptSession` responde. `tsc` y build limpios (shell: 45,4 kB).

Con esto la rama cubre el ciclo completo de v1 salvo O5 (selector de modelo, solo gratis) y O7 (export/búsqueda/tema/fuente, reutilizables tal cual).

### O5 — Selector de modelo (solo gratis): hecha

- `src/opencode/lib/models.ts`: `listModels` (`GET /api/model`, con `location[directory]`), `defaultModel`, `switchModel` (`POST /api/session/:id/model`), `freeModels`/`isFree` (solo `cost[].input/output === 0`), `modelKey`, `findModel`, `fmtLimit`.
- `src/opencode/Sidebar.tsx`: desplegable de modelo en el pie (reutiliza `Dropdown` con búsqueda), con bocadillo de contexto, salida máxima, «gratis» y razonamiento.
- `src/opencode/App.tsx`: carga de modelos al entrar en un directorio, **preferencia por proyecto** en `localStorage` (`pi-harness:oc-model:<directorio>`), `POST …/model` para la sesión abierta, modelo elegido al **crear** sesión, y contexto del pie calculado con `limit.context` del modelo (antes salía `—`).
- **Variantes («thinking»)**: añadidas tras la QA de v1. `variantsOf`/`resolveVariant`/`isVariantSupported` en `lib/models.ts`; segundo desplegable en el pie (`thinking: …`) con `default` + `model.variants[]`, deshabilitado si el modelo no tiene ninguna. Se persiste por **proyecto y modelo** (`pi-harness:oc-variant:<dir>:<provider/id>`) y al cambiar de modelo se conserva si la nueva lo admite, si no vuelve a `default`. El servidor acepta cualquier `variant` (204) sin validarla, así que la UI solo ofrece las reales.
- **Selector de agente**: sigue fuera de v1.

**Verificado**: con una BD sin credenciales, `GET /api/model` devuelve **solo gratis** (11 hoy, cambia con el catálogo); por defecto `opencode/big-pickle`; crear sesión con modelo lo fija; `switchModel` responde 204 y `GET /api/session/:id` lo refleja. `tsc` y build limpios (shell: 48,8 kB).

**Con credencial en la BD** (`D-O18`): opencode habilitaría también los de pago; el filtro por coste los deja fuera de la UI igualmente.

### O7 (reducida) — Export, búsqueda, tema y fuente: hecha

- **Menú `⋮` propio** del shell de opencode: reutiliza `components/OptionsMenu.tsx` (el cambio de motor **salió del menú** en V8: ahora es el control segmentado de la cabecera, ver `components/EngineSwitch.tsx`).
- **Export**: `lib/export.ts` tal cual (`exportMarkdown`/`exportJson`/`suggestedFileName`) + `copyToClipboard` y `saveText` (diálogo nativo de Rust). El hilo se exporta completo, con herramientas y razonamiento.
- **Búsqueda**: el `Chat` compartido ya trae la barra (`Ctrl+F`/`⌘F`); el menú solo incrementa `searchRequest`.
- **Tema**: conmutador de tres estados del propio `OptionsMenu` (comparte `lib/theme.ts` con Pi).
- **Fuente**: `src/opencode/SettingsDialog.tsx` (modal propio) con pasos de `FONT_STEPS`; `applyFont(loadFont())` al montar el shell, así el ajuste de Pi se aplica también aquí.

Al cerrar la v1 quedaban fuera: ficha ampliada, diff/revert, skills y comandos, compactación y PTY. **Todas menos PTY están ya hechas** (ver «Después de v1» abajo y `docs/plan-opencode-v2.md` §10–§15).

### Después de v1 (no planificado aquí)

Estas piezas se añadieron al usar la app y están documentadas en **`docs/plan-opencode-v2.md`**:

| Pieza | Sección |
|---|---|
| Selector de «thinking» (variantes) | §13 de este documento (O5) |
| Ficha de sesión + contexto (V1), paleta `/` (V3) | v2 §10 |
| Compactación (V4) y shell `!` (V5A) | v2 §11 |
| Texto `<shell …>` duplicado y ventana en negro (`ErrorBoundary`) | v2 §12 |
| Formularios del agente (preguntas que bloquean el turno) | v2 §13 |
| El % de contexto medía el acumulado | v2 §14 |
| Diff y revert del turno (V2) | v2 §15 |

## 14. Trampas encontradas durante la implementación

1. **`types` en la SSE no admite lista separada por comas.** `GET /api/event?types=a,b,c` devuelve **400** (`schema rejection … kind=Query`): cada tipo es un literal, así que hay que repetir el parámetro (`&types=a&types=b`). Además `server.connected` no está en la lista de literales (llega siempre, sin pedirlo). En O0b se dejó sin filtro.
2. **`--stdio` sin `--port` usa el 4096**, el mismo del servicio de la TUI/desktop: hay que pasar `--port 0`.
3. **`EventSource` reintenta solo**: con una URL inválida (como el 400 de arriba) entra en bucle de reconexión; el backoff propio evita el martilleo, pero conviene validar la URL antes de suscribirse.
4. **El binario pesa 241 MiB** (Bun compilado con web UI y snapshot de modelos): el empaquetado con `--opencode` es viable pero el paquete crece de forma notable; medir antes de publicar.
5. **`pgrep -f "opencode serve"` no encuentra el proceso**: el ejecutable es `opencode-<triple>`, así que el patrón debe ser `opencode.* serve` (o mirar el hijo de la app).
6. **El payload de la SSE va dentro de `data`**: los eventos son `{ id, type, data: { sessionID, assistantMessageID, … }, durable? }`. Leer `event.sessionID` en la raíz devuelve `undefined` (fue un bug real de O1: el indicador de «en ejecución» nunca se encendía).
7. **No existe `session.status` en el stream público** (era del TUI). El estado de ejecución se deriva de los eventos durables: `session.execution.started` → en ejecución; `succeeded`/`failed`/`interrupted` → termina. `GET /api/session/active` da el estado inicial.
8. **`Omit` sobre un tipo con índice `[key: string]: unknown` colapsa los miembros** (`OcMessage` en `sessions.ts`): al extenderlo, `content`/`text` se vuelven `unknown`. En `adapters.ts` los mensajes usan una base propia sin índice.
9. **Los mensajes `synthetic` son para el modelo, no para el usuario.** El shell añade `The following shell command was executed by the user: <shell …>…</shell>` como `synthetic`; pintarlo duplicaba el texto encima del compositor. No se renderizan (v2 §12).
10. **En el transcript, `shell.output` es un objeto** `{output, cursor, size, truncated}` (en los eventos en vivo es `data.output.output`). Pasarlo a React como hijo lanza «Objects are not valid as a React child» y, sin `ErrorBoundary`, desmonta la app entera: ventana negra (v2 §12).
11. **Los formularios (`form.created`) bloquean el turno.** Sin diálogo, el agente se queda parado esperando (síntoma «se queda parado en Question»). Resync con `GET /api/session/:id/form` al abrir sesión y al reconectar (v2 §13).
12. **El % de contexto no es `session.tokens`**: ese contador es acumulado y solo crece (al compactar sube). El contexto activo es `tokens.input` del último `session.step.ended` (v2 §14).
