# Plan — Tercer motor: **llama.cpp** (inferencia local con Vulkan y ROCm)

**Estado:** **L0–L7 cerradas** y **las 36 decisiones cerradas** (repaso 4, 2026-11-19): scripts de spike implementados, costura del tercer motor hecha, L2 montada en Rust (`llama.rs` + `llama_detect.rs` + `llama_download.rs`) y L3 montada en el shell de React (`src/llama/lib/api.ts` + `src/llama/lib/adapters.ts` + `src/llama/App.tsx`). Las seis decisiones de la rev. 1 están **cerradas** y las recomendaciones de empaquetado, detección y permisos están **aplicadas** (D-L21–D-L36, §10); la auditoría de cierre está en **§17**.
**Historial:** rev. 1 (propuesta con 6 decisiones abiertas) · rev. 2 (decisiones cerradas por el usuario) · rev. 3 (recomendaciones aplicadas: veredicto en tres estados, PROBAR, preferencia por GPU, topes de descarga, permisos por proyecto, detección en background, QA con ICD falso).
**Origen:** análisis del repo, del SDK de Pi y de los binarios precompilados de llama.cpp (`b12521`), descargados y probados en la máquina Linux de desarrollo.
**Decisión del usuario:** llama.cpp entra como **tercer motor** (`pi | opencode | llama.cpp`), **no** como proveedor de Pi ni de opencode. La app habla con `llama-server` directamente.

### Decisiones cerradas (rev. 2 y 3)

| # | Decisión | Lo que implica |
|---|---|---|
| 1 | **A** — Rust gestiona el proceso | `src-tauri/src/llama.rs` con resolución, handshake, clave efímera, `killpg` y `RunEvent::Exit` |
| 2 | **B con detección** — Vulkan **descargado**, no empaquetado | El paquete lleva solo la base (~23 MB); el plugin se descarga al data dir y se referencia con `GGML_BACKEND_PATH`. Veredicto en tres estados + botón PROBAR (D-L31, D-L29) |
| 3 | **B** — ROCm descargado con detección de runtime | Descarga bajo demanda + comprobación de `libhipblas`/`librocblas`/`libamdhip64`; sin runtime, informar y caer a Vulkan/CPU |
| 4 | **A** — sesiones en **JSONL** con el formato de Pi | Reutiliza sidebar, export, búsqueda y ficha; comandos Rust nuevos para el data dir |
| 5 | **A** — versión **pineada** (`b12521`) | Base y plugin de la **misma** release, con `digest`/`SHA256SUMS`; actualización manual |
| 6 | **B** — **herramientas en v1** con permisos | Conjunto mínimo ejecutado por la app (no `--tools` del server) + diálogo de permiso, **recordado por proyecto** (D-L35) |

Documentos relacionados: `docs/plan-opencode.md` (precedente de subprocess + `externalBin` + shell duplicado), `docs/plan-opencode-v2.md`, `docs/plan-pi-terminal-y-cambios.md`, `docs/plan-file-viewer.md`, `docs/plan-login.md`, `AGENTS.md` (arquitectura y trampas vigentes) y `node_modules/@earendil-works/pi-coding-agent/docs/llama-cpp.md` (la referencia oficial de Pi, que **no** es lo que hace este plan).

---

## 1. Objetivo y alcance

Un motor de inferencia local dentro de la app:

1. La app **lanza y gestiona** `llama-server` (motor precompilado por backend: Vulkan, ROCm, Metal o CPU).
2. La app **detecta la GPU del sistema** (qué GPU es, driver, VRAM) y su compatibilidad por backend (**Vulkan / ROCm / Metal / CPU**), elige backend con override manual y muestra el veredicto con el motivo de cada descarte.
3. **Catálogo de modelos GGUF**: listar, cargar/soltar, descargar desde Hugging Face, con progreso y cancelación.
4. **Chat** con el mismo aspecto que el resto de la app: Markdown/GFM, bloques de código, razonamiento plegable, streaming fluido, pie de estadísticas (tokens, tok/s, contexto) y coste 0.
5. **Sesiones propias** (el server no guarda nada): sidebar, proyectos, export, búsqueda.
6. **Herramientas con permisos** (D-L9 = B): un conjunto mínimo ejecutado por la app y un diálogo de permiso.
7. Base empaquetada y **plugins por backend descargados bajo demanda con detección** (D-L5).

**Fuera de v1:** terminal PTY, panel de cambios, worktrees y comandos `/`. Las herramientas entran en v1, pero con un conjunto cerrado (§4.5) y ejecutadas por la app, nunca con `--tools` del server.

**No se toca el motor de Pi ni el de opencode:** el conmutador gana una tercera opción; los tres shells conviven y solo uno arranca.

---

## 2. Diagnóstico: por qué es viable

### 2.1 Comparación de los tres motores

| Aspecto | Pi | opencode | **llama.cpp (propuesto)** |
|---|---|---|---|
| Forma | SDK de Node (`createAgentSession`) | servidor HTTP + SSE | **servidor HTTP + SSE** (`llama-server`) |
| Proceso | sidecar Node (esbuild) | binario Bun por plataforma | **binario C++ por backend** (loader + `.so`) |
| Estado de sesión | JSONL en `~/.pi/agent/sessions/…` | SQLite | **la app lo guarda** (el server es stateless) |
| Correlación de comandos | `oneshot` en Rust | respuesta HTTP directa | respuesta HTTP directa |
| Streaming | eventos `text_delta`/`thinking_delta` | `session.*.delta` | SSE de `chat.completion.chunk` (`delta.content`, `delta.reasoning_content`) |
| Herramientas | builtin + extensions | con permisos obligatorios | **soportadas, fuera de v1** |
| Modelos | catálogo + credenciales | catálogo + integraciones | **GGUF locales** (catálogo del router) |
| Coste | real | real | **0** |
| Auth | conversacional (`auth_prompt`) | integraciones | **clave efímera propia** (o ninguna) |

### 2.2 Consecuencias directas

- El server **no persiste conversación**: solo slots y prompt cache. Toda la persistencia es de la app (§7).
- El **modo router** es obligatorio para tener catálogo con estados: `GET /models` devuelve `status.value`. En modo modelo único (`--model`) **no hay `status`** (medido), así que el catálogo no se puede gestionar.
- El router **spawnea un proceso hijo por cada modelo cargado** (puerto propio, mismo `process group`). `/props` y `/v1/*` se **proxyan** al hijo; si aún está cargando, `/props` responde `proxy error` (medido).
- No hay endpoint para listar backends: la detección es `llama-server --list-devices` o el log de arranque.
- Las tool calls funcionan (medido), pero **llama.cpp no las ejecuta**: el bucle, la ejecución y los permisos son de la app (§4.5, D-L9).
- La extensión builtin de Pi (`dist/extensions/llama/`) **no se puede reutilizar**: `package.json` solo exporta `.` y `./rpc-entry`, el SDK no carga builtin extensions en sesiones SDK, y su `/llama` exige `ctx.mode === "tui"`. Esto refuerza la decisión de motor propio.

### 2.3 Datos medidos (release `b12521`, 2026-11-18)

Máquina: Ubuntu 26.10 x86_64, Ryzen 7 8845HS + iGPU **Radeon 780M** (gfx1103), 14 GB RAM, Mesa RADV 26.2.4, **ROCm no instalado** (`/dev/kfd` sí existe).

| Backend | Asset | Comprimido | Descomprimido | Runtime en destino |
|---|---|---|---|---|
| CPU x64 | `llama-…-bin-ubuntu-x64.tar.gz` | 22,7 MB | 58 MB | ninguno |
| Vulkan x64 | `…-ubuntu-vulkan-x64` | 35,2 MB | 98 MB | `libvulkan.so.1` (Mesa) ✔ |
| Vulkan arm64 | `…-ubuntu-vulkan-arm64` | 28,7 MB | — | idem |
| **ROCm 10.0 x64** | `…-ubuntu-rocm-10.0-x64` | **270,5 MB** | **1.417 MB** | **`libhipblas.so.3`, `librocblas.so.5`, `libamdhip64.so.7`** (ROCm instalado) |
| CUDA 12.8 x64 | `…-ubuntu-cuda-12.8-x64` | 212,7 MB | — | CUDA |
| macOS arm64 (Metal) | `…-bin-macos-arm64` | 16,5 MB | 42 MB | frameworks del sistema ✔ |

- Set mínimo del server descomprimido: **≈24 MB** (`llama-server` es un loader de ~200 KB + `libllama-server-impl.so` 8 MB + `libllama` 5 MB + `libggml` 1 MB + `libggml-base` 0,9 MB + `libllama-common` 6,6 MB + `libmtmd` 2,7 MB). El `libggml-hip.so` solo: **1,43 GB** (fat, 20 objetivos gfx).
- Con `--api-key`: `/health` público (200); `/models`, `/props`, `/v1/chat/completions`, `/models/sse` → **401 sin clave**.
- Carga de un Q4_K_XL de 3 GB en Vulkan: **1,4 s** (mmap).
- Generación: 300 tokens en 13 s ≈ **23 tok/s** en la 780M. Vulkan **no soporta FlashAttention sobre K/V** en RADV PHOENIX (fallback a CPU).
- Streaming con `stream_options.include_usage`: el último chunk trae `usage` y `timings` (`predicted_per_second`). Los deltas incluyen `delta.reasoning_content` (medido).
- Tool calls: `finish_reason: "tool_calls"` y `tool_calls[]` con `id` y `arguments` (medido).
- `--list-devices`: `Vulkan0: AMD Radeon 780M Graphics (RADV PHOENIX) (24015 MiB, 18541 MiB free)`.
- El tag `v1.0.0` **no publica binarios**; solo los tags `bXXXXXX` (nightly). La API de releases devuelve `digest` (sha256) por asset.

---

## 3. Arquitectura propuesta

```
┌── React: src/llama/  (shell propio)
│        src/llama/lib/api.ts        → fetch + SSE contra http://127.0.0.1:<puerto>
│        src/llama/lib/adapters.ts   → chunk SSE → UiMessage
│        src/llama/lib/models.ts     → catálogo del router (load/unload/download)
│        src/llama/lib/sessions.ts   → sesiones propias (JSONL)
│        src/llama/lib/options.ts    → flags de arranque del motor
├── Rust: src-tauri/src/llama.rs     → proceso, backend, puerto, clave efímera, killpg
│        src-tauri/src/llama_detect.rs → GPUs del sistema y compatibilidad por backend
└── Binarios: base + plugin por backend (Vulkan / ROCm / Metal / CPU)
```

### 3.1 Reparto de responsabilidades

| Capa | Hace | No hace |
|---|---|---|
| **Rust (`llama.rs`)** | resolver el binario, elegir backend, lanzar el proceso, handshake del puerto, clave efímera, drenaje de stdout/stderr, supervisión, parada en orden, sesiones en disco | **no hace HTTP** (health, catálogo, chat y SSE los llama React) |
| **React (`src/llama/`)** | cliente HTTP/SSE, adaptador a `UiMessage`, catálogo, carga/descarga, UI de motor, composer, sesiones | no gestiona procesos ni escribe fuera de sus sesiones |
| **Runtime de herramientas (`src/llama/lib/tools.ts`)** | define el conjunto, ejecuta cada llamada y pide permiso | no ejecuta nada fuera del workspace ni fuera del conjunto declarado |
| **Compartido** | `Markdown`, `CodeBlock`, `Thinking`, `Chat`, `Dropdown`, `SearchBar`, `Highlighted`, `SessionHeader`, `SessionStats`, `ConfirmDialog`, `ErrorBoundary`, `lib/{export,search,highlight,theme,prefs,platform}`, `utils.ts` | — |

**Regla que no se puede romper:** nada de `src/llama/` importa `src/App.tsx`, `src/lib/pi.ts` ni `src/types/pi.ts`. Lo que necesite del sistema va por `src/lib/platform.ts` (`openUrl`, `pickFolder`, `saveText`).

### 3.2 Costura del tercer motor

- `src/lib/engine.ts`: `Engine = "pi" | "opencode" | "llama"`, `isEngine` y la tabla de precedencia se mantienen (sessionStorage → localStorage → `VITE_ENGINE` → `pi`). **Ojo:** la elección guardada gana a la bandera de build, así que para el dev de llama.cpp hay que usar un perfil nuevo o `clearEngine()`.
- `src/main.tsx`: `React.lazy(() => import("./llama/App"))` con `Suspense`; el chunk de Pi no crece.
- `components/EngineSwitch.tsx`: tres botones; los handlers viven en cada shell (`oc_stop` / `pi.shutdown` / `llama_stop` → `saveEngine` → recarga).
- `package.json`: `"tauri-dev-llama": "VITE_ENGINE=llama tauri dev"`.
- El motor local se apaga al cambiar de motor y en `RunEvent::Exit` (igual que opencode y el PTY).

### 3.3 Ciclo de vida del proceso

Es el patrón de `src-tauri/src/opencode.rs`, con dos diferencias: el handshake no es JSON y hay hijos por modelo.

1. **Resolución del binario** (orden): `PI_LLAMA_BIN` → junto al ejecutable (`resources/llama/` en producción) → `src-tauri/binaries/llama/` (dev) → `llama-server` en PATH. Cada candidato rechazado deja `[llama] se descarta …` en el log.
2. **Backend**: plugin `libggml-<backend>.so` en el **mismo directorio** que el loader (RUNPATH `$ORIGIN`), o `GGML_BACKEND_PATH=<ruta a un .so>` (archivo, no carpeta). Un subdirectorio **no** funciona (medido).
3. **Arranque**: modo router (sin `--model`, `-m` ni `-hf`), `--port 0`, `--host 127.0.0.1`, `--api-key <efímera>`, `--cors-origins localhost`, `--models-dir <ruta>`, `--no-models-autoload`, más las opciones del usuario.
4. **Handshake**: leer stderr/stdout hasta `listening on http://127.0.0.1:<puerto>` (timeout 30 s). El ruido anterior se guarda para el mensaje de error.
5. **Drenaje**: stdout y stderr en pipe, leídos siempre (el pipe se llena a 64 KiB y el servidor se bloquea). El log de la app recibe `[llama] …`.
6. **Clave efímera**: generada en Rust, devuelta por `llama_start`, **nunca registrada**. En el argv es visible con `ps` para el mismo usuario (como en AlmenIA); se documenta.
7. **Supervisión**: si el proceso muere, `llama://exited` con el código.
8. **Parada**: `SIGTERM` al grupo → espera 3 s → `killpg`. Nunca `start_kill()` sobre el padre: el grupo incluye a los hijos por modelo.
9. `RunEvent::Exit` → `llama_stop`. Al cambiar de workspace se cierra el motor y se limpia estado.

### 3.4 Estado en Rust

```rust
pub struct LlProcess { child: Child, url: String, api_key: String, port: u16,
                       backend: String, version: String, models_dir: PathBuf }
pub struct LlState(pub Arc<Mutex<Option<LlProcess>>]);
```

Comandos: `llama_start` (idempotente), `llama_stop`, `llama_status`, `llama_devices`, `llama_detect` (§6.2), `llama_test_backend` (PROBAR, D-L29), `llama_backends_available`, `llama_sessions`, `llama_session_open`, `llama_session_append`. `llama_start` devuelve `{url, apiKey, port, backend, version, pid, modelsDir}`.

---

## 4. Superficie de API del server que usaremos

### 4.1 Catálogo y estado (modo router)

- `GET /health` → `{"status":"ok"}` (público incluso con clave).
- `GET /models` → `data[]` con `id`, `status.value` (`unloaded|loading|loaded|downloading|sleeping`), `status.args`, `status.progress`, `source` (`models_dir`|`preset`), `architecture.input_modalities`/`output_modalities`, `context_length`, `can_remove`.
- `GET /props?model=…&autoload=false` → `default_generation_settings.params` (valores **efectivos**) y `chat_template`.
- `POST /models/load` `{"model": id}` → inmediato (la carga es asíncrona; hay que esperar al estado `loaded`).
- `POST /models/unload` `{"model": id}`.
- `POST /models` `{"model": "owner/repo:quant"}` → descarga (la hace el server; necesita `HF_TOKEN` en su entorno).
- `GET /models/sse` → eventos `model_status`, `status_change`, `download_progress`, `download_finished`, `download_failed` con `{model, event, data}`.

**Con `--api-key`, todos estos salvo `/health` exigen `Authorization: Bearer`.**

### 4.2 Generación

- `POST /v1/chat/completions` con `stream: true` y `stream_options: {include_usage: true}`.
- Formato de chunk: `choices[0].delta` con `content`, `reasoning_content`, `tool_calls`; `finish_reason`; el último chunk trae `usage` y `timings` (`prompt_ms`, `predicted_ms`, `predicted_per_second`); cierre con `data: [DONE]`.
- **Interrupción:** abortar el fetch cierra la conexión. **Pendiente en el spike:** comprobar si el slot se detiene o sigue generando hasta el final (llama.cpp no tiene endpoint de cancelación por slot). Si sigue, el pie de estadísticas puede no coincidir.

### 4.3 Slots, contexto y caché

- `-c` es el contexto total, compartido entre slots; `n_slots` y `n_ctx_slot` salen de `/models` en la carga.
- `--cache-idle-slots`, `kv_unified` (por defecto `true`), `-np` (slots).
- El contexto que enseña la UI es el del modelo cargado (`n_ctx` efectivo), no el acumulado de la conversación.

### 4.4 Muestreo

- Si la app **no pasa** banderas, manda el GGUF (`general.sampling.*`) o los defaults de llama.cpp (medido en el proyecto AlmenIA: `--props` refleja los efectivos). **Decisión D-L11:** los campos de muestreo se dejan vacíos por defecto = automático.
- Pasar banderas en el arranque fija defaults; los valores por petición ganan sobre los de la CLI.

### 4.5 Herramientas (en v1, D-L9 = B)

- Tool calls OpenAI funcionan (medido: `finish_reason: "tool_calls"`, `tool_calls[]` con `id` y `arguments`). El servidor **solo las declara**; quien las ejecuta es la app.
- **No** se usa `--tools` del server: es experimental y peligroso en entorno no confiable.
- Conjunto cerrado de v1 (`src/llama/lib/tools.ts`), ejecutado por la app:
  - **sin permiso**: `read`, `list`, `search` (usan `src-tauri/src/files.rs`, confinado al workspace).
  - **con permiso**: `write`, `edit`, `shell` (`shell` con la misma validación de `cwd` que `pty_start` en `pty.rs`).
- El modelo debe soportar tools: se comprueba con `/props` (el `chat_template` renderiza `tool_call`/`tool_calls`). Si no las soporta, la UI lo indica y el selector de tools queda apagado.
- `ToolCard` ya acepta `state: "streaming"` (decisión de la rama opencode), así que el render no cambia.
- El permiso es propio de este motor (`src/llama/PermissionDialog.tsx`), no el de opencode ni el de Pi: no hay `Permission` compartible entre los tres.

---

## 5. Modelo de datos y adaptador

### 5.1 Mensajes

Se reutiliza `UiMessage` (`types/ui.ts`) sin cambios: `UiTextMessage` con `role`, `text`, `thinking`, `timestamp`, `id`. Las tarjetas de herramienta (`UiToolMessage`) quedan para la fase de tools.

### 5.2 Regla de oro del streaming

Igual que Pi: acumular deltas y volcar al estado cada `STREAM_FLUSH_MS` (100 ms), con volcado inmediato al cerrar el stream. Nunca `setMessages` por token.

### 5.3 Mapa SSE → UI

| Chunk | Acción |
|---|---|
| `delta.content` | `pushDelta("text", …)` |
| `delta.reasoning_content` | `pushDelta("thinking", …)` |
| `finish_reason` + `usage`/`timings` | cerrar mensaje, actualizar estadísticas |
| `data: [DONE]` | `agent_settled` equivalente |
| error HTTP | mensaje de error en el hilo |

### 5.4 Pie de estadísticas

`SessionStats.tsx` con coste 0, tokens de `usage`, tok/s de `timings` y contexto efectivo. La barra de contexto se pone roja ≥90 % y ámbar ≥70 % (igual que hoy).

---

## 6. Motores precompilados por backend (Vulkan y ROCm)

### 6.1 Cómo se cargan

- Los binarios nightly están construidos con `GGML_BACKEND_DL=ON`: `llama-server` es un loader que carga `libggml-<backend>.so` **desde su propio directorio** (`RUNPATH $ORIGIN`). `GGML_BACKEND_PATH` acepta un **archivo**, no un directorio (medido).
- Consecuencia de diseño: **una base pequeña** (≈24 MB) en el paquete + **un plugin por backend** descargado al data dir y referenciado con `GGML_BACKEND_PATH`.
- **`externalBin` no sirve** para esto: copia un solo fichero y los `.so` deben estar junto al loader. La base va por `resources` (directorio).
- **Base y plugin deben ser de la misma release** (D-L15): un plugin de otra nightly no es compatible con el loader. El descargador solo acepta assets de la versión pineada.

### 6.2 Detección de GPU y compatibilidad por backend

La detección vive en Rust (`src-tauri/src/llama_detect.rs`), no en React: necesita `dlopen`, `sysfs` y rutas de librerías. Es **barata y sin red**: no descarga nada, solo comprueba señales locales.

**Paso 1 — enumerar GPUs**

- **Linux**: `/sys/bus/pci/devices/*/class` con prefijo `0x0300` (display controller) → `vendor` + `device`. El nombre legible sale de una **tabla propia por `pciId`** (no se depende de `lspci`, que puede no estar instalado). VRAM: sysfs no la expone de forma fiable en UMA/APU, así que se toma del driver cuando se puede y, si no, se marca como aproximada.
- **macOS**: `system_profiler SPDisplaysDataType` (≈1 s) → Apple Silicon reporta la GPU integrada con memoria unificada.
- **Windows**: fuera de v1.
- Cada GPU se guarda como `{name, pciId, vendor, vramMB, driver, gfx, gfxEstimado}`. `gfxEstimado = true` cuando el `gfx` viene del nombre del ICD y no de la tabla de `pciId`: es una **pista**, no una verdad (D-L31).

**Paso 2 — compatibilidad por backend**

| Backend | Señales que se comprueban | Veredicto |
|---|---|---|
| **Vulkan** | `libvulkan.so.1` resolvible (`dlopen`) **y** un ICD en `/usr/share/vulkan/icd.d/*.json` (o `~/.local/share/vulkan/icd.d`). El nombre del ICD dice el driver: `radv*` (Mesa AMD), `anv*` (Mesa Intel), `nvidia*` (propietario) | ✓ si hay ICD; sin ICD no hay Vulkan aunque exista la librería |
| **ROCm** | `/dev/kfd` existe **y** es accesible + `libamdhip64.so.7`, `librocblas.so.5`, `libhipblas.so.3` resolvibles + el `gfx` de la GPU está en la lista de targets del plugin pineado | ✓ / **✓ con override** (`HSA_OVERRIDE_GFX_VERSION`, p. ej. `11.0.2` para gfx1103, no soportado oficialmente) / ✗ con motivo concreto |
| **Metal** | solo macOS: Apple Silicon o AMD discrete. Los Intel GPU ya no están soportados por llama.cpp | ✓ en Apple Silicon; ✗ en Linux/Windows |
| **CUDA** | no entra en v1; se detecta **solo para informar** (`nvidia-smi` o ICD `nvidia*`) | — |
| **CPU** | siempre | ✓ (la base del paquete, sin plugin) |

El `gfx` de una AMD se obtiene por `pciId` (tabla propia) o por el nombre del ICD (`radv_phoenix` → gfx1103). Se guarda en el resultado, **marcando el origen**, para decidir el override.

**Veredicto en tres estados** (D-L31), por GPU y por backend:

1. **COMPATIBLE AHORA** — runtime + plugin disponible → se puede usar ya.
2. **HACE FALTA DESCARGAR** — compatible, plugin ausente (con tamaño y tope de D-L33).
3. **NO SUPORTADO** — falta runtime, falta permiso, o el `gfx` no está en la lista de targets (con motivo concreto y, si aplica, el override posible).

La detección **solo propone**: la única prueba real de que un backend funciona en esta máquina es ejecutarlo. Por eso existe **PROBAR** (D-L29): `llama_test_backend()` lanza `llama-server --list-devices` con el plugin (1–3 s) y pinta el resultado. Un veredicto “compatible” sin PROBAR se muestra como *pendiente de verificar*.

**Paso 3 — plugin**

Un backend es **usable** solo si, además de compatible, tiene el plugin descargado. La detección informa de: `descargado` / `hace falta descargar (tamaño)` / `no hace falta` (Metal en macOS va en el paquete).
**Veredicto por GPU** (lo que pinta el panel, ejemplo medido en esta máquina):

```
GPU: AMD Radeon 780M Graphics (RADV PHOENIX) · pci 1002:1500 · 24 GB (UMA)
  Vulkan  HACE FALTA DESCARGAR (35,2 MB) · driver radv · gfx estimado 1103
  ROCm    NO SUPORTADO: falta librocblas.so.5 · override posible 11.0.2 (por activar)
  Metal   no aplica
  CPU     COMPATIBLE AHORA (base del paquete)
```

**Caché y refresco** (D-L36): la detección se hace **en background** y la UI pinta primero el caché; nunca `dlopen` en el primer render. Resultado en `config.json` con `detectado_en` (timestamp). Se recalcula al arrancar la app, al descargar un plugin, al cambiar de backend, al ejecutar PROBAR y con el botón REFRESCAR. TTL: 24 h (una GPU puede aparecer sin reiniciar).

**Comando**: `llama_detect()` →

```json
{ "gpus": [ { "name": "…", "pciId": "1002:1500", "vendor": "amd",
              "vramMB": 24015, "driver": "radv", "gfx": "gfx1103", "gfxEstimado": true,
              "backends": { "vulkan": { "state": "falta_descargar", "reason": "ICD radv", "sizeMB": 35 },
                            "rocm":  { "state": "no_soportado", "reason": "falta librocblas.so.5", "override": "11.0.2" },
                            "metal": { "state": "no_aplicable", "reason": "solo macOS" } } } ],
  "recommended": "vulkan", "cpuOnly": false, "detectadoEn": 0, "verificado": null }
```

Lo llama React; el server no tiene endpoint de backends, así que la detección **no** puede hacerse vía HTTP.

### 6.3 Selección de backend

1. Si hay **preferencia recordada por GPU** (`gpu → backend` en `config.json`, D-L30), se respeta. Se escribe cuando un backend carga bien (o cuando PROBAR lo confirma).
2. Si no la hay, se elige el primero compatible de la lista **ROCm → Vulkan → Metal → CPU**, con override manual en el panel. La lista solo se usa la primera vez.
3. Un backend con override (`HSA_OVERRIDE_GFX_VERSION`) **no se usa solo**: hace falta que el usuario lo active explícitamente **por GPU** (D-L27), porque el override puede dar comportamiento incorrecto y un override global rompería una GPU sí soportada.
4. Con la GPU compatible pero el plugin sin descargar, la UI ofrece la descarga con tamaño y hash; **no se descarga solo** sin consentimiento (D-L23).
5. CPU es el fallback garantizado: la base del paquete no necesita plugin ni runtime.
6. Con dos GPUs compatibles, se usa la de más VRAM y se listan las dos en el panel.
7. La primera vez que se usa un backend en una GPU, el panel sugiere PROBAR; si falla, la preferencia **no** se escribe y se ofrece el siguiente de la lista.
8. La selección se registra en el log: `[llama] backend elegido: vulkan (radv) · GPU AMD Radeon 780M` y cada descarte deja `[llama] backend descartado: <motivo>`.

### 6.4 Descarga de backends

`scripts/fetch-llama-cpp.mjs` (plantilla de `scripts/fetch-opencode.mjs`) descarga **la base** y, cuando el usuario la pide, **el plugin del backend**:

- versión **pineada** (`b12521` hoy; el adaptador depende del formato de `status`, `source` y SSE), y **base y plugin de la misma release** (D-L21): el descargador solo acepta assets de esa versión y compara el sello del plugin con el de la base.
- Verificación con el **`digest` de la API de releases** (D-L32), que es barato y no obliga a descargar el tarball completo. Si el `digest` no cuadra, se **rechaza** el fichero y no se usa.
- `--arch all|arm64|x64` y `--backend cpu|vulkan|rocm|metal|all`.
- salida de la base: `src-tauri/binaries/llama/` (dev) y `resources/llama/` (paquete);
- salida de los plugins: `~/.local/share/pi-harness/llama/<versión>/` (data dir), con `GGML_BACKEND_PATH` apuntando al `.so` descargado;
- el descargador de runtime (React) reutiliza el mismo verificador de hash y muestra progreso y cancelación.

**Política:** la base va dentro del paquete (es lo que permite arrancar en CPU sin descargar nada); **Vulkan y ROCm se descargan bajo demanda** (D-L5), **solo con consentimiento** (D-L23) y con estos límites:

- **Tope por backend** (configurable en el panel): **100 MB** para Vulkan, **300 MB** para ROCm, 200 MB para CUDA si algún día entra.
- **Disco libre**: la descarga solo se ofrece si el espacio libre es mayor que el tamaño del plugin **+ 2 GB de margen** (los GGUF también van al disco).
- **Retención** (D-L22): el plugin se queda en el data dir hasta que el usuario lo borre (con confirmación). Si cambia la versión pineada, el sello queda **invalidado**: se ofrece la descarga de nuevo, **no se descarga solo**, y el plugin viejo no se usa.
- No hay limpieza automática.

**El rendimiento no se promete** (D-L34): la UI muestra lo medido (tok/s reales de `timings`), no valores esperados por backend. Referencia medida: 23 tok/s en Radeon 780M con Vulkan, sin FlashAttention sobre K/V en RADV PHOENIX.

### 6.5 Empaquetado y tamaños

| Escenario | Tamaño |
|---|---|
| `.deb` hoy (Node + opencode) | **172 MB** |
| `.deb` con la **base** dentro (≈24 MB descomprimidos) | **~195 MB** |
| plugin Vulkan descargado (data dir) | 35,2 MB comprimidos / 98 MB en disco |
| plugin ROCm descargado (data dir) | **270,5 MB comprimidos / 1,4 GB en disco** |
| macOS: base + Metal dentro | +16,5 MB comprimidos |

El paquete **no** crece por los backends: el coste se traslada al data dir y a la descarga. Consecuencia práctica: en una máquina sin red la app solo puede usar **CPU** (la base), y hay que decirlo en la UI.

En macOS la base + Metal es barata (16,5 MB) y **sí va dentro**, porque Metal no necesita runtime adicional. Los arrays de `tauri.<plataforma>.conf.json` se **reemplazan**, no se suman: hay que repetir `externalBin` y `resources` completos. El `lipo` del universal invalida la firma ad hoc; Tauri vuelve a firmar.

`Depends` sigue siendo `libwebkit2gtk-4.1-0, libgtk-3-0`; se añade la nota de que Vulkan necesita Mesa (`libvulkan.so.1`) y ROCm necesita ROCm instalado, pero **no** se declaran como dependencia obligatoria (la app debe arrancar en CPU sin ellas).

---

## 7. Sesiones y almacenamiento

El server no guarda conversación. Propuesta:

- **JSONL por sesión** en `~/.local/share/pi-harness/llama/sessions/<cwd-encoded>/*.jsonl`, con un subconjunto del formato de sesión de Pi (`docs/session-format.md`): `id`, `parentId`, `type`, `role`, `content`, `timestamp`, `model`, `usage`, `timings`. Así `Sidebar`, `export`, `search`, `Highlighted` y `SessionInfoPanel` funcionan sin cambios.
- **Comandos Rust nuevos** (`llama_sessions`, `llama_session_open`, `llama_session_append`): `files.rs` está confinado al workspace, así que no puede leer el data dir. La escritura es atómica (temporal + `rename`), como en `files.rs`.
- **Config del motor** en `~/.local/share/pi-harness/llama/config.json` (backend, `modelsDir`, flags de arranque) y preferencias de UI en `localStorage` (`pi-harness:llamaBackend`, `pi-harness:llamaOptions`, `pi-harness:llamaWidth`).
- El **proyecto** sigue siendo el agrupante de sesiones (coherencia con los otros motores); el workspace solo influye en el system prompt opcional.

Alternativa descartada: SQLite (como opencode o AlmenIA). No aporta nada aquí y rompería la simetría con el JSONL de Pi, que ya alimenta el sidebar y el export.

---

## 8. UI

- **Panel del motor local** (`src/llama/EnginePanel.tsx`, cajón derecho, siempre montado, como `FilesPanel`): estado del server, backend activo, catálogo con estados y botón cargar/soltar, descarga de HF (buscador → repo → cuantización, aviso de gated), flags de arranque (`-c`, `-ngl`, `-t`, `-fa`, `--sleep-idle-seconds`, `--models-dir`), uso de memoria y log.
- **Bloque de detección** (`src/llama/EnginePanel.tsx`): GPUs detectadas con badge por backend en **tres estados** (`COMPATIBLE AHORA` / `HACE FALTA DESCARGAR` / `NO SUPORTADO` + motivo), driver, VRAM, `gfx` (con aviso si es estimado), botón **REFRESCAR**, botón **PROBAR** (`--list-devices` con el plugin, 1–3 s), selector de backend con override **por GPU** y la preferencia recordada.
- **Chip en `SessionHeader`** (compartido, idéntico en los tres motores): `motor: llama.cpp · Vulkan0 · modelo activo`, con estado (cargando/listo/error). Con `filesDisabled` y sin cambios/terminal para este motor.
- **Composer**: selector de modelo (solo modelos cargados o dormidos), thinking on/off, muestreo por campo con vacío = automático, y selector de herramientas (apagado si `/props` no las soporta). Sin comandos `/`.
- **`src/llama/PermissionDialog.tsx`**: permiso por herramienta de escritura y `shell`, **recordado por proyecto** (no por sesión, D-L24), con memoria en `config.json`. La lectura (`read`/`list`/`search`) está siempre permitida; `shell` **pide permiso siempre**, incluso si el resto está permitido. Es propio de este motor; no se comparte con opencode ni con Pi.
- **Hilo**: `ToolCard` (ya acepta `streaming`) para las llamadas ejecutadas por la app, con resumen (`toolSummary` de `utils.ts`).
- **Ficha de sesión**: fichero, modelo, backend, contexto, tokens, tok/s, coste 0.
- Confirmaciones con `ConfirmDialog` (soltar con otros modelos cargados, cerrar con carga en curso, guardar antes de cerrar).

---

## 9. Fases

Cada fase deja la app arrancable y verificable. Esfuerzo: S ≤ 1 d, M 2–3 d, L 4–5 d.

### Fase L0 — Spike y QA base (S, 1 d)

**Objetivo:** cerrar las preguntas que el plan no puede resolver solo y montar la QA.

**Preguntas que el spike debe cerrar**
1. Al abortar el fetch, ¿se detiene el slot o sigue generando? (afecta a `Abort` y al pie de estadísticas).
2. ¿Cuánto tarda `llama_detect()` (sysfs + ICD + `dlopen`) y desde qué nombre se puede derivar el `gfx`? ¿`llama-server --list-devices` responde sin modelo y cuánto tarda con un plugin roto?
3. ¿El plugin ROCm falla con un mensaje útil cuando falta el runtime?
4. ¿El `process_group(0)` del router cubre a los hijos por modelo cuando el hijo se lanza con `fork` interno?
5. ¿`/models/sse` aguanta reconexiones y qué hace con dos clientes?
6. ¿El formato de `status`/`source` cambia entre `b12521` y la siguiente nightly?
7. Tamaño real del `.deb` con **solo la base** (los plugins ya no van dentro).
8. ¿`/props` permite detectar soporte de tools por modelo (presencia de `tool_call` en el `chat_template`) y qué modelos de prueba lo cumplen?
9. ¿El `digest` de la API de releases basta para verificar la descarga, o hace falta el `SHA256SUMS` del tarball completo? (D-L32 elige `digest`; falta confirmar que la API lo expone para los assets de backends)
10. ¿Un plugin descargado en el data dir carga con `GGML_BACKEND_PATH` **sin** copiarlo junto al loader? (pendiente de confirmar en la máquina con ROCm)
11. ¿Cuánto tarda PROBAR (`llama_test_backend()`) con plugin bueno y con plugin roto? ¿Basta PROBAR para escribir la preferencia por GPU, o hace falta un arranque real?
12. ¿Se puede verificar la detección con un **ICD falso** (los tres estados: sin runtime, runtime sin permiso, runtime + plugin)? Hace falta para QA sin una máquina con ROCm.

**Cambios**
- `scripts/qa-llama.mjs` (plantilla de `scripts/qa-opencode.mjs`): health, catálogo router, `load`/`unload`, `props`, SSE, 401 sin clave, el modo single-model (para confirmar que no da `status`), detección de runtime (Vulkan presente / ROCm ausente) y una tool call con el bucle de la app.
- Prototipo de `llama_detect()` (sysfs + ICD + `dlopen`) para cerrar D-L25, D-L26, D-L31 y D-L36, y el modo `--fake-icd` de la QA para cerrar D-L37.
- `docs/plan-llama-cpp.md` con las decisiones cerradas.

**Verificación:** QA contra un `llama-server` desechable con `--models-dir` y `HOME` temporal, sin descargas (GGUF pequeño de prueba).

**Implementado en L0 (2026-11-18):**
- `scripts/llama-detect.mjs`: prototipo Node de `llama_detect()` para cerrar D-L25, D-L26, D-L31 y D-L36. La implementación final seguirá siendo Rust; aquí se usa `python3` como stand-in de `dlopen` porque Node no puede abrir un `.so` arbitrario sin FFI.
- `scripts/qa-llama.mjs`: QA de health, catálogo router, `load`/`unload`, `props`, SSE, 401, detección real, ICD falso en tres estados, tool call ejecutada por la app y comportamiento de la interrupción con `/metrics`.
- `package.json`: script `qa-llama`.

**Resultado ejecutado** contra un `llama-server` nightly `b12359` ya descargado y un GGUF de prueba real (no se hicieron descargas): **18 PASS · 0 FAIL · 1 SKIP** (`H9 single-model` se saltó por no levantar un server single-model aparte).

**Respuestas cerradas por el spike:**
1. **Interrupción:** si el cliente consume al menos el primer chunk y cancela el cuerpo, el slot se detiene. Si solo se aborta el fetch sin consumir el stream, el servidor puede seguir generando hasta `max_tokens`. La UI debe leer/cancelar el stream, no solo abortar la promesa.
2. **Detección:** sysfs + ICD + `dlopen` tarda ≈ 70 ms en la máquina de desarrollo. El ICD `radeon_icd.json` da driver `radv`, pero no el `gfx` exacto; el `gfx1103` sale de la tabla `pciId` (`1002:1900`) o de un ICD named `radv_phoenix`. Hay que marcar `gfxEstimado` cuando proviene del ICD, no de la tabla.
3. **Plugin roto:** con `GGML_BACKEND_PATH` a un `.so` inexistente, `llama-server --list-devices` imprime `failed to load ...` y luego `Available devices: (none)`. Con plugin bueno en el data dir, `GGML_BACKEND_PATH` carga sin copiarlo junto al loader. Con plugin ausente y sin `GGML_BACKEND_PATH`, `--list-devices` devuelve `(none)`.
4. **Process group:** el hijo por modelo cargado comparte `PGID` con el router. `killpg` al grupo alcanza al hijo.
5. **SSE:** `GET /models/sse` aguanta dos clientes simultáneos y emite eventos `model_status`/`status_change` al cargar. `fetch` en Node no siempre expone chunks SSE; para QA se usa `http.request`.
6. **Formato:** medido en `b12359`; falta confirmar con la nightly pineada `b12521` antes de cerrar el adaptador. En `b12359`, `/models` sí expone `status.value`, `source` y SSE como espera el plan.
7. **Tool calls:** `/props` permite detectar soporte porque el `chat_template` contiene `tool_call`/`tool_calls`; una tool call real funcionó y la app ejecutó el resultado. El modelo puede responder el cierre en `reasoning_content`, no solo en `content`.
8. **Verificación de descargas:** la API de releases de GitHub **sí expone `digest`** para assets de backends. Ejemplo medido para `b12521`: `llama-b12521-bin-ubuntu-vulkan-x64.tar.gz` con `digest` `sha256:0278...` y tamaño `36,925,213 B`; la base CPU x64 con `digest` `sha256:ab83...` y `23,852,655 B`. D-L32 queda confirmada.
9. **Pendentes:** tamaño real del `.deb` con solo la base, `PROBAR` sobre la release pineada, single-model `/models` sin `status`, y si `PROBAR` basta para escribir la preferencia por GPU.

---

### Fase L1 — Costura del tercer motor (M) — **cerrada**

**Objetivo:** `pi | opencode | llama.cpp` sin cambiar el comportamiento actual.

**Cambios**
- `src/lib/engine.ts`: `Engine` gana `"llama"`, `isEngine` lo acepta.
- `src/main.tsx`: `React.lazy(() => import("./llama/App"))` con `Suspense`.
- `components/EngineSwitch.tsx`: tres botones; el handler de llama hace `llama_stop` → `saveEngine` → recarga.
- `src/llama/App.tsx`: placeholder (para que el chunk exista).
- `src-tauri/src/llama.rs` (nuevo, vacío) + `mod llama;` y registro en `lib.rs`.
- `package.json`: `tauri-dev-llama`.
- `AGENTS.md`: sección «Tercer motor (llama.cpp)» con el reparto de §3.1 y la regla de `src/llama/`.

**Criterios de aceptación**
- Con la bandera apagada, la app de Pi funciona **exactamente** igual (mismos chunks de arranque).
- Con `VITE_ENGINE=llama`, la ventana muestra el placeholder y no arranca el sidecar de Pi.
- `npm run build` + `cargo check` limpios.

**Riesgos:** `resolveEngine` da prioridad a la elección guardada sobre la bandera (hay que documentarlo para el dev).

**Implementado (L1, 2026-11-18):**
- `Engine` acepta `"llama"` y `isEngine` lo reconoce.
- `src/main.tsx` carga `src/llama/App.tsx` con `React.lazy` + `Suspense`; el shell de Pi sigue siendo estático.
- `components/EngineSwitch.tsx` pasó a tres opciones: `pi | opencode | llama`. El pulgar usa `calc((100%-6px)/3)` para que el segmento quede repartido con el padding de 3 px.
- `src/llama/App.tsx` es un placeholder que llama a `llama_stop` antes de recargar al cambiar de motor.
- `src-tauri/src/llama.rs` tiene estado vacío y comandos `llama_status` / `llama_stop`; `RunEvent::Exit` ya llama al hueco de llama.cpp sin tocar Pi ni opencode.
- `package.json` tiene `tauri-dev-llama`.
- Verificado con `npm run build` y `cargo check`. El chunk de Pi sigue separado; el placeholder de llama sale como chunk pequeño. Para probar la bandera en un perfil con elección guardada hay que limpiar `pi-harness:engine` o usar un perfil nuevo, porque la elección persistente gana a `VITE_ENGINE`.

---

### Fase L2 — Proceso y backends en Rust (M)

**Objetivo:** `llama_start` lanza el motor y devuelve `{url, apiKey, port, backend, version, pid}`.

**Cambios**
- `src-tauri/src/llama.rs` + `src-tauri/src/llama_detect.rs`: resolución del binario, detección de GPU y compatibilidad (§6.2) **en background** (la UI pinta el caché primero), selección de backend (§6.3), arranque en modo router, handshake por log, drenaje, `watch`, parada en orden con `killpg`, `RunEvent::Exit`, parada al cambiar de motor/workspace.
- Comandos de detección: `llama_detect()` y `llama_test_backend()` (PROBAR, 1–3 s); preferencia por GPU en `config.json`.
- `scripts/fetch-llama-cpp.mjs` (**solo la base** + verificador de hash reutilizable por el descargador de runtime), sello de versión, `--backend`, `--arch`.
- `tauri.conf.json`: `resources` con `llama/` (**solo la base**); `externalBin` se mantiene para Node y opencode.
- Detección con `llama_detect()` (sysfs + `dlopen` + ICD, sin red, sin descargas) y caché en `config.json`; `GGML_BACKEND_PATH` apuntando al `.so` del data dir.

**Criterios de aceptación**
- Log `[llama] lanzando …` y `llama_status` con `{pid, port, backend, devices}`.
- Al cerrar la ventana no queda proceso hijo ni nietos (`pgrep -g <pgid>` vacío).
- Detección: `llama_detect()` en esta máquina debe dar `Vulkan: falta descargar (radv)`, `ROCm: no soportado (falta librocblas.so.5)`, `Metal: n/a`, `CPU ✓`, `recommended: "vulkan"`, `cpuOnly: false`.
- La detección **no descarga nada** ni hace llamadas de red (se comprueba con red apagada) y no bloquea el primer render (background + caché).
- `llama_test_backend()` confirma el backend con el plugin puesto y escribe la preferencia por GPU; con un plugin roto, informa y **no** escribe la preferencia.
- Backend ROCm sin runtime → error accionable, no crash, y fallback a CPU.
- Backend Vulkan **sin plugin descargado** → arranca en CPU y la UI ofrece la descarga (no descarga sola).
- Con el plugin descargado, `llama_status` reporta `backend: "vulkan"` y `GGML_BACKEND_PATH` en el entorno del proceso.
- La clave no aparece en ningún log.
- Recargar el webview no lanza un segundo servidor.
- `.deb` medido con solo la base (~195 MB); el paquete arranca desde el paquete sin plugins.

**Riesgos:** la parada y el drenaje (§3.3) son lo más fácil de hacer mal; `externalBin` no sirve para los `.so`; `GGML_BACKEND_PATH` exige archivo (no carpeta).

**Implementación L2 (2026-11-18, primera parte):**
- `src-tauri/src/llama_detect.rs`: detección Rust sin red ni descargas, con `dlopen` real en Unix, sysfs, ICD, ROCm runtime, `/dev/kfd`, plugins en `~/.local/share/pi-harness/llama/<versión>/<backend>/`, estados `compatible_ahora` / `falta_descargar` / `no_soportado`, caché en `config.json`, `llama_detect()`, `llama_test_backend()` y `llama_devices()`.
- `src-tauri/src/llama.rs`: estado `LlState` independiente de Pi/opencode; comandos `llama_start`, `llama_stop`, `llama_status`, `llama_detect`, `llama_backends_available`, `llama_devices`, `llama_test_backend`; resolución del binario (`PI_LLAMA_BIN`, resource dir, `EXE_DIR`, `src-tauri/resources/llama`, PATH); versión por `--version`; clave efímera generada en Rust y no registrada; handshake por log `listening on http://127.0.0.1:<puerto>`; drenaje de stdout/stderr; `watch` con `try_wait`; parada por grupo `SIGTERM → 3 s → killpg`; `RunEvent::Exit` llama a `llama::stop()`.
- `scripts/fetch-llama-cpp.mjs` acepta `--backend base|vulkan|rocm` y descarga plugins al data dir con `digest`/SHA-256 cuando está disponible. La base se queda en `src-tauri/resources/llama/` para poder ir en `resources/` del paquete.
- **QA de memoria:** para pruebas locales no se carga el modelo si hace falta ahorrar RAM. Usar `QA_SKIP_MODEL_LOAD=1` y, en esta máquina, Vulkan con `LLAMA_BACKEND_PATH=/tmp/qa-llama/data/b12521/vulkan/libggml-vulkan.so` o el plugin en el data dir. `scripts/qa-llama.mjs` ya pasa `GGML_BACKEND_PATH` y `--n-gpu-layers 99` cuando se le indica.
- Medido con Vulkan sin carga de modelo: `13 PASS · 0 FAIL · 6 SKIP`; `H4 props` acepta `400 model is not loaded` en `b12521`. `--list-devices` con plugin Vulkan bueno muestra `Vulkan0: AMD Radeon 780M Graphics (RADV PHOENIX)`. `cargo check` y `npm run build` quedan limpios.
- Prueba rápida con el modelo `Qwen3.5-4B-UD-Q4_K_XL` usando Vulkan: `/health` OK, `/props` cargado OK, chat con reasoning OK y tool call OK (`finish_reason: tool_calls`, `qa_time` con `arguments: {}`). Medido: unos `23 tok/s` de generación en la 780M. El proceso se paró después de la prueba y no quedó `llama-server` vivo.

---

### Fase L3 — Cliente HTTP/SSE y adaptador (M)

**Objetivo:** chat en vivo con el motor local.

**Cambios**
- `src/llama/lib/api.ts`: `request()` con `Authorization: Bearer`, timeout, parseo de errores, `health()`, `list()`, `props()`, `load()`, `unload()`, `download()`, `chat()` (SSE), `watch()`; `normalizeLlamaServerUrl` (quita `/v1`, hash y query).
- `src/llama/lib/adapters.ts`: mapa del §5.3.
- Timeouts separados: catálogo 15 s, carga/descarga sin timeout pero cancelable con `AbortController`.

**Criterios de aceptación**
- Un turno con razonamiento se ve como hoy (razonamiento plegado, streaming fluido, sin re-render por token).
- El pie muestra tok/s reales.
- `/props` responde aunque el modelo esté cargando (proxy error manejado).

**Implementado (L3, 2026-11-18):**
- `src/llama/lib/api.ts`: cliente HTTP/SSE con `Authorization: Bearer`, `normalizeLlamaServerUrl`, `health()`, `listModels()`, `modelProps()`, `loadModel()`, `unloadModel()`, `downloadModel()`, `streamChat()` y `watchModels()`.
- Timeouts separados: catálogo/health/props `15 s`; carga, descarga y chat sin timeout duro, pero cancelables con `AbortController`. El chat consume el stream y cancela el `reader`, no solo la promesa de `fetch`.
- `src/llama/lib/adapters.ts`: mapa del §5.3: `delta.content` → `text`, `delta.reasoning_content` → `thinking`, `finish_reason` + `usage`/`timings` → cerrar mensaje y estadísticas, `data: [DONE]` → turno cerrado, error HTTP → mensaje de error en el hilo.
- `src/llama/App.tsx`: shell L3 con catálogo, selector de modelo, cargar/soltar, composer, `STOP`, `SessionStats`, `Chat` compartido, `llama://log` y `SessionStats.tokPerSecond` para `tok/s` real.
- `src/llama/App.tsx` acumula deltas y vuelca al estado cada `STREAM_FLUSH_MS` (`100 ms`), con volcado inmediato en `finish_reason`/`[DONE]`/error. No hace `setMessages` por token.
- `modelProps()` trata `400 model is not loaded` como proxy error accionable (`notLoaded: true`) en `b12521`.
- `llama_start` pasa `--n-gpu-layers 99` cuando el backend es GPU; CPU usa `0`.
- **Forma real de `/models` en `b12521`**: responde `{"data":[...]}`, no un array, y `status` es un **objeto** (`{"value":"unloaded",...}`), no una cadena. `listModels()` acepta las dos formas (`asModelArray`) y `normalizeModelStatus()` aplana `status.value`; `loadModel`/`unloadModel` normalizan igual. Sin esto el selector salía vacío y bloqueado.
- **Trampa de CORS (bug real)**: `--cors-origins` copia el valor **tal cual** en `Access-Control-Allow-Origin`, y esa cabecera solo admite **un** origen o `*`. Pasar una lista con comas (`http://localhost:1421,tauri.localhost`) devuelve una cabecera inválida y el webview rechaza **todos** los `fetch` (catálogo, `/props`, chat) sin mensaje claro. Ahora se pasa `*`, con el que el server **refleja** el `Origin` de la petición (vale para dev en `http://localhost:1421` y para producción en `tauri://localhost`); la protección real sigue siendo la API key efímera. Medido con `OPTIONS`: con lista → cabecera con comas; con `*` → refleja el origen.
- **Trampa del mutex (bug real)**: `llama_start` tomaba `slot.lock()` al entrar y lo **volvía a tomar** al final. `tokio::sync::Mutex` **no es reentrante**, así que el comando se quedaba esperando para siempre: el `invoke` nunca resolvía (el frontend se quedaba sin `handle`, con el selector y REFRESCAR deshabilitados) y `llama_stop` tampoco podía entrar (no se podía volver a `pi` ni a `opencode`). Ahora el lock se suelta en un bloque al principio y la UI además pone tope de 5 s al `llama_stop` del conmutador.
- **Rutas de carga (bug real, `404 File Not Found`)**: `POST /models/<id>/load` **no existe** en `b12521`. Las rutas buenas son `POST /models/load` y `POST /models/unload`, con cuerpo `{"model":"<id>"}`. Responden `{"success":true}` **antes** de terminar: el modelo pasa por `loading` y llega a `loaded` (~2,4 s medido con el 4B en Vulkan), así que `loadModel()`/`unloadModel()` sondean `/models` cada `400 ms` (tope `180 s`) hasta ver `loaded`/`unloaded`; `failed` se propaga como error.
- **Nombres reales de `timings` en `b12521`**: `predicted_n`, `predicted_ms`, `predicted_per_second`, `prompt_*`, `cache_n`. El `tok/s` sale de `predicted_per_second` (fallback a `predicted_n/predicted_ms` y a los nombres viejos `tokens_per_second`). La caché del prompt viene en `usage.prompt_tokens_details.cached_tokens`.
- Turner real medido con el 4B en Vulkan: `finish_reason: stop`, texto + razonamiento, **`23,0 tok/s`**, `usage` 18 prompt / 175 completion.
- **Síntoma «razona pero no escribe la respuesta» (bug real)**: el shell mandaba `max_tokens: 1024` y el razonamiento del modelo se comía el presupuesto entero → `finish_reason: length` con **cero** texto (medido en el log del server: `n_gen = 1024` de puro *thinking*, 44,9 s, `stop processing` por longitud). Ahora **no se manda `max_tokens`** (el server decide) y si llega `length` se avisa en el hilo con una nota. Medido sin límite: 2100 caracteres de razonamiento y después el texto (`2+2 es igual a 4.`), `finish_reason: stop`.
- **`chat_template_kwargs.enable_thinking` (medido con el 4B)**: mismo prompt → activado `26,8 s` y 2100 car. de razonamiento; apagado `0,2 s`, sin razonamiento y respuesta directa (`4`). El shell tiene un botón **RAZONAR: SÍ/NO** (por defecto SÍ) que lo manda en cada turno.
- `REFRESCAR` sirve también para **reintentar el arranque** si no hay `handle`.
- QA rápida del cliente/adaptador: `scripts/qa-llama-client.mjs` (`npm run qa-llama-client`) → `8 PASS · 0 FAIL`.
- Verificado con `npx tsc --noEmit`, `npm run build`, `cargo check`, `cargo test` (`46 passed`) y QA de memoria con Vulkan sin cargar modelo: `13 PASS · 0 FAIL · 6 SKIP`. No quedó `llama-server` vivo.
- Pendiente de verificación visual: abrir la app con `VITE_ENGINE=llama` y comprobar un turno real con modelo cargado y `tok/s` en el pie.

---

### Fase L4 — Sesiones propias (M) — **implementada (2026-11-19)**

**Cambios**
- `src/llama/lib/sessions.ts` + comandos Rust `llama_sessions`, `llama_session_open`, `llama_session_append`.
- Sidebar de llama (copias adaptadas), export, búsqueda y ficha.

**Criterios**
- Sesión nueva, cerrar y reabrir con el hilo intacto.
- Export Markdown/JSON y búsqueda con `Ctrl+F` funcionan.
- El formato es compatible con el JSONL de Pi (misma UI, sin fork de `Chat.tsx`).

**Implementado**
- `src-tauri/src/llama_sessions.rs`: `llama_home`, `llama_sessions(workspace?)`, `llama_session_open(path)`, `llama_session_create(cwd, model)`, `llama_session_append(path, entries, model)`. Escribe en `~/.local/share/pi-harness/llama/sessions/--<cwd>--/<fecha>_<id>.jsonl` con la cabecera `session` (v3) y entradas `message` (`id`/`parentId` encadenado, `timestamp` ISO, `content` con bloques `thinking`/`text`). Escritura **atómica** (temporal + `rename`) y rutas **confinadas** a `sessions/` con `canonicalize` (la CSP es `null`).
- `llama_session_create` es un cuarto comando sobre los tres del plan: la sesión se crea **al guardar el primer turno**, así no quedan ficheros vacíos por pulsar «nueva».
- `src/llama/lib/sessions.ts`: cliente + mapa JSONL ↔ `UiMessage` (`uiMessagesFromSession`, `entriesFromMessages`) y utilidades del sidebar (`sessionTitle`, `sessionTime`).
- `src/llama/Sidebar.tsx`: cabecera con `EngineSwitch`, proyecto con diálogo nativo (`llama_home` + `localStorage["pi-harness:llamaWorkspace"]`), lista de sesiones (título, mensajes, hace cuánto, modelo), NUEVA/REFRESCAR, export MD/JSON y asa de redimensionado (misma regla de layout que Pi y opencode: el sidebar es `absolute` y su ancho se reserva como `padding-left`).
- `src/llama/App.tsx`: guarda el turno al terminar (`persistTurn`), reabre el hilo al elegir sesión, `Ctrl+F` sigue viniendo de `Chat` y el export usa `lib/export.ts` + `lib/platform.ts` (`saveText`). Cambiar de proyecto cierra el hilo abierto.
- Verificado con `cargo run --example sessions_check` (proceso aparte, `HOME` temporal): crear → añadir 2 → abrir (2 mensajes) → listar (1 sesión, `messageCount` 2, `firstMessage` correcto) → segundo turno (4 mensajes, 5 líneas JSONL con `parentId` encadenado) y **rechazo de una ruta fuera de `sessions/`**. `cargo test`: 51 pruebas.
- **Trampa nueva (medida)**: en dev, cada recompilación de `tauri dev` dejaba el **router huérfano** (5 acumulados). Ahora hay `router.pid` en el data dir y `llama_start` barre al huérfano: comprueba en `/proc/<pid>/cmdline` que es un `llama-server` con **nuestro** `--models-dir` y manda SIGTERM al **grupo**; si a los 1,5 s sigue vivo (medido: un router con modelo cargado **ignora** SIGTERM y se queda dormido), SIGKILL al grupo. Probado con un servidor de prueba real: el log muestra `router huérfano N: SIGTERM al grupo` y el proceso desaparece. Además `PR_SET_PDEATHSIG` en el `pre_exec` como segunda red.

---

### Fase L5 — Catálogo de modelos, backends y panel (L) — **implementada (2026-11-19)**

**Cambios**
- `src/llama/EnginePanel.tsx` (§8), `SessionHeader` con chip, `ConfirmDialog`.
- **Bloque de detección**: lista de GPUs con badges en **tres estados**, driver, VRAM, `gfx` (aviso si es estimado), botón REFRESCAR, botón **PROBAR**, override **por GPU** y preferencia recordada.
- Descarga de HF desde la UI (buscador, cuantizaciones, gated), progreso SSE, cancelación.
- **Descarga de plugins de backend** con hash, progreso, cancelación y retención en `~/.local/share/pi-harness/llama/<versión>/`; cambio de backend = reinicio del motor.
- Flags de arranque por campo, con vacío = automático (D-L11).

**Criterios**
- Cargar un modelo desde la UI y seleccionarlo.
- Descargar un GGUF con progreso real y cancelación.
- Cambiar backend reinicia el motor con el plugin correcto (o avisa si falta runtime).
- Descargar un plugin con el hash verificado y usarlo sin copiarlo junto al loader.
- El panel muestra la GPU detectada, el driver y el veredicto en tres estados, con el motivo de cada ✗, y PROBAR escribe la preferencia por GPU solo cuando confirma el backend.
- Capturas de la ventana (portal de GNOME, regla de `AGENTS.md`).

**Implementado**
- `src/llama/lib/engine.ts`: wrappers tipados de `llama_detect(force)`, `llama_backends_available`, `llama_devices`, `llama_test_backend`, `llama_download_backend` y `llama_status`, más `stateLabel`/`stateClass` (los tres estados de D-L31 con sus colores) y `GPU_BACKENDS`.
- `llama_detect` acepta **`force`**: REFRESCAR salta el TTL de 24 h del caché (antes el botón devolvía el caché y no refrescaba nada). Registra en stderr `[llama] detección: N GPU(s), recomendado X`, que es como se comprueba en el log que la UI pidió la detección.
- `src/llama/EnginePanel.tsx` (cajón derecho **siempre montado**, como `FilesPanel`): estado del server (backend, versión, pid, modelos cargados, rutas de modelos/plugins), REINICIAR motor (stop+start para aplicar backend), bloque de **detección** con GPUs (driver, VRAM, `gfx` con marca `(estimado)`), **badges de tres estados por backend con el motivo**, `override` sugerido en ROCm, **PROBAR** por backend (único que escribe la preferencia, y solo si `--list-devices` confirma GPU), detalle del último `--list-devices` y tabla de **plugins en disco**.
- **Descarga de plugin** con consentimiento explícito (checkbox + tamaño + release fijada): llama a `llama_download_backend`, muestra asset, tamaño, `sha256` y si el hash se verificó contra el digest de GitHub, y recuerda pulsar REINICIAR.
- **Descarga de GGUF** desde la UI: `POST /models` con spec de Hugging Face `<usuario>/<modelo>[:<quant>]` (en `b12521`, `POST /models/download` **no existe**), consentimiento y seguimiento del progreso sondeando el catálogo cada 1,5 s hasta que el modelo sale como `unloaded`/`loaded`.
- Detección **en segundo plano al montar** (el panel se abre con datos); el `pid` y la preferencia se leen con `llama_status`, que a propósito **no** expone la `apiKey` (el shell arranca siempre con `llama_start`, que es idempotente y sí la devuelve; antes una recarga dejaba `Bearer undefined` y el server respondía `unauthorized: Invalid API Key`).
- Diferencia consciente con el plan: este motor **no** pinta el chip en `SessionHeader` porque no usa los paneles compartidos de archivos/cambios/terminal; el motor, backend y versión van en la cabecera del sidebar y en la barra del compositor.
- Verificado: `tsc`/`build` limpios, `cargo test` 51, `npm run qa-llama-client` 10 PASS, y en el log de la app `[llama] detección: 1 GPU(s), recomendado vulkan` + `sesiones: 1`.

---

### Fase L6 — Herramientas y permisos (L) — **implementada (2026-11-19)**

**Cambios**
- `src/llama/lib/tools.ts`: conjunto cerrado (`read`, `list`, `search` sin permiso; `write`, `edit`, `shell` con permiso), ejecución por la app y bucle de turno (modelo → tool → resultado → modelo). Permisos **recordados por proyecto** (D-L24); `shell` pide permiso siempre.
- `src/llama/PermissionDialog.tsx` (propio de este motor) + memoria de permisos en `config.json`.
- `ToolCard` (ya acepta `streaming`) y `toolSummary` de `utils.ts`; `UiToolMessage` con `toolId` y `status`.
- Detección de soporte por modelo desde `/props`; si el modelo no soporta tools, el selector queda apagado.
- `shell` con la validación de `cwd` de `pty.rs` (dentro del workspace).

**Criterios**
- Un turno con razonamiento + 3 herramientas se ve como hoy (razonamiento plegado, tarjetas intercaladas en orden).
- Un permiso denegado no ejecuta nada y el modelo lo ve en el resultado.
- Las herramientas no pueden escribir fuera del workspace (misma guarda que `files.rs`).
- QA L0 ejecutada sobre el bucle real.

**Riesgos:** el bucle es de la app, no del server; los modelos pequeños producen `tool_calls` con `arguments` mal formados (hay que validar JSON y reportar error al modelo); el `shell` sin permiso es el punto más delicado (CSP `null` + ejecución local).

**Implementado**
- `src-tauri/src/llama_tools.rs`: `llama_permissions`, `llama_permission_set`, `llama_tool_read`, `llama_tool_list`, `llama_tool_search`, `llama_tool_write`, `llama_tool_edit` y `llama_tool_shell`. Todo pasa por `files.rs` (misma canonicalización y confinamiento al workspace); `shell` valida el `cwd` con `checked_dir` (equivalente a la guarda de `pty.rs`), usa `sh -lc`, tope de 120 s por defecto y `kill_on_drop`. Resultados recortados a **6000 caracteres**. Un comando con código ≠ 0 devuelve `ok:false` + `exitCode`: es un resultado para el modelo, no una excepción.
- **Permisos por proyecto** en `config.json` (`permissions: {<cwd>: {write: bool}}`, nuevo campo de `LlConfig`): `read`/`list`/`search` nunca preguntan; `write`/`edit` preguntan y se pueden recordar; `shell` pregunta **siempre**.
- `src/llama/lib/tools.ts`: `TOOL_DEFS` (esquema OpenAI de las seis herramientas), `parseArguments` (tolera objeto ya parseado y reporta JSON roto **al modelo**), `createToolCallAccumulator` (junta los `delta.tool_calls` troceados por `index`), `needsPermission`/`canRemember` y `runTool` (invoke a Rust; nunca lanza).
- `src/llama/PermissionDialog.tsx`: modal propio (DENEGAR / PERMITIR UNA VEZ / PERMITIR SIEMPRE en escritura; solo PERMITIR en `shell`), con aviso explícito de lo que puede hacer un comando y `Esc` = denegar. STOP deniega el permiso pendiente para no dejar el bucle esperando.
- `src/llama/App.tsx`: bucle **modelo → herramienta → modelo** con tope de **6 pasos**; las tarjetas (`UiToolMessage`, estado `running` → `done`/`error`) se intercalan en el hilo y los resultados vuelven al modelo como `role:"tool"` con su `tool_call_id`. Se mandan `tools` solo si `/props` dice que el modelo las soporta.
- **Bug real encontrado por `tools_check`**: `files::fs_read`/`fs_list`/`fs_find` **no** devuelven `Err` cuando la ruta se sale del workspace, devuelven `Ok` con `error` relleno; los wrappers lo ignoraban y el modelo creía haber leído algo. Ahora se comprueba `error` antes de responder.
- QA repetible: `npm run qa-llama-tools` (`scripts/qa-llama-tools.mjs`) contra un server con el modelo cargado → **7 PASS · 0 FAIL** (parseo de argumentos, troceado de `tool_calls`, `finish_reason: tool_calls` real y turno siguiente con el resultado). Verificación de las herramientas sin Tauri: `cargo run --example tools_check` (workspace temporal: write, read, list, search, edit, edit sin coincidencia, lectura fuera del workspace rechazada, shell, shell con `cwd` fuera rechazado y shell con código 3).
- **Limitación conocida**: las llamadas y resultados de herramientas **no** se guardan en el JSONL de la sesión (se guardan el usuario y los mensajes del asistente). Al reabrir, el hilo muestra texto y razonamiento, no las tarjetas.

---

### Fase L7 — Empaquetado y release (M) — **implementada (2026-11-19)**

**Cambios**
- Decisión final de qué va dentro (§6.4: solo la base), `scripts/{linux,macos}-build.sh`, `scripts/release.sh` sin cambios de lógica.
- `README.md` y `AGENTS.md` actualizados.

**Criterios**
- Instalar el `.deb` en una máquina sin ROCm ni Node: arranca en CPU, ofrece descargar Vulkan, ROCm informa y no rompe.
- Tamaño medido y documentado (~195 MB).
- El paquete no contiene plugins de backend; el data dir sí los guarda entre sesiones.

**Implementado y medido (Linux x86_64)**
- `bundle.resources` lleva **`sidecar/`** y **`resources/llama/`** (solo la base: loader + CPU). El paquete **no** contiene plugins de backend; el data dir sí los guarda.
- `scripts/linux-build.sh` ejecuta `node scripts/fetch-llama-cpp.mjs --backend base` antes de `tauri build` (idempotente por `.stamp`, que ahora incluye `version backend arch digest`). `scripts/macos-build.sh` hace lo mismo y, en modo **universal**, baja las dos slices a `resources/llama-arm64/` y `resources/llama-x64/`, creando los directorios aunque el fetch solo llene uno (Tauri exige que existan las rutas de `resources`). El conf de macOS repite el array completo de `resources`.
- `resolve_binary` usa **`relative_candidates(arch)`**: `resources/llama-<arch>/llama-server` → `resources/llama/llama-server` → `llama/llama-server`, aplicado a `resource_dir()`, al directorio del ejecutable y al cwd de desarrollo. Test: `llama::tests::candidatos_cubren_el_paquete`.
- `.gitignore` ignora `src-tauri/resources/llama/`, `llama-arm64/` y `llama-x64/`: la base se descarga, no se versiona (58 MB).
- **`.deb` medido: 209,26 MiB** (`Pi Harness_0.3.4_amd64.deb`), `Depends: libwebkit2gtk-4.1-0, libgtk-3-0` (ni Node ni ROCm). Contiene `usr/lib/Pi Harness/resources/llama/llama-server` y sus `.so`.
- **Verificado extrayendo el `.deb`** (`dpkg-deb -x`): el `llama-server` empaquetado arranca desde esa carpeta y responde `version: 1.0.0-dev (build 12521)`; `--list-devices` sin plugin da `(none)` (CPU) y **con el plugin del data dir** (`GGML_BACKEND_PATH=~/.local/share/pi-harness/llama/b12521/vulkan/libggml-vulkan.so`) da `Vulkan0: AMD Radeon 780M Graphics (RADV PHOENIX)`. El `RUNPATH` de la base es **`$ORIGIN`**, así que no hace falta `LD_LIBRARY_PATH`.
- El binario empaquetado arranca también en modo Pi: resuelve `pi-harness-node` y el sidecar desde `usr/lib/Pi Harness/sidecar/` (comprobado en su stderr).
- `README.md`: pendiente de una pasada de texto; `AGENTS.md` ya documenta el tercer motor y sus trampas.
- **Trampa nueva (bloquea builds)**: un `llama-server` huérfano que esté **ejecutando** `target/debug/resources/llama/llama-server` hace que el build script falle con `Text file busy (os error 26)` (no puede recopiar el recurso) y tumba `tauri dev`. Antes de compilar hay que matar los huérfanos (`pkill -x llama-server`) o arrancar la app para que los barra con `router.pid`.

---

### Fase L8 — Extras (opcional)

Terminal PTY y panel de cambios reutilizados en este motor, multimodal (`--mmproj`, `image_url` base64), MTP/speculative (`--model-draft`, `--spec-type draft-mtp`), clasificación (`/v1/systemone` y next-token probabilities), embeddings/rerank, paridad con opencode (mismo server, proveedor openai-compatible), Windows.

---

## 10. Decisiones

| # | Tema | Opciones | Decisión |
|---|---|---|---|
| **D-L1** | Naturaleza | proveedor de Pi / proveedor de opencode / **motor propio** | **Motor propio** (decisión del usuario). La extensión de Pi no es reutilizable (exports + TUI) |
| **D-L2** | Modo del server | modelo único / **router** | **Router**: catálogo con estados, carga/descarga, varios modelos. Single-model queda como modo degradado |
| **D-L3** | Backend | siempre CPU / auto-detección / override manual | **Auto-detección + override**, orden ROCm → Vulkan → Metal → CPU, con fallback. La detección es la de §6.2 (GPU + compatibilidad por backend), no un simple `--list-devices` |
| **D-L4** | Estructura de binarios | todo en un tarball / **base + plugin** | **Base + plugin** (`GGML_BACKEND_PATH` con archivo; subdirectorio no funciona) |
| **D-L5** | Empaquetado | todo dentro / Vulkan dentro, ROCm fuera / **solo la base dentro, plugins descargados con detección** | **CERRADA (B con detección)**: el paquete lleva solo la base (~23 MB en el `.deb`, ~195 MB total). Vulkan y ROCm se descargan bajo demanda al data dir, con hash verificado, progreso y consentimiento del usuario. Detección de runtime antes de usar un backend |
| **D-L6** | Auth del server | sin clave / **clave efímera por arranque** | **Clave efímera**, generada en Rust, nunca registrada, + `--cors-origins localhost` |
| **D-L7** | Persistencia de sesiones | SQLite / **JSONL con formato de Pi** | **JSONL** (reutiliza sidebar, export, búsqueda, ficha) |
| **D-L8** | Dónde escribe las sesiones | frontend / **Rust** | **Rust** (`files.rs` está confinado al workspace) |
| **D-L9** | Herramientas en v1 | no / **sí, con permisos** | **CERRADA (B)**: conjunto cerrado ejecutado por la app (`read`/`list`/`search` sin permiso; `write`/`edit`/`shell` con permiso), fase L6. Nunca `--tools` del server |
| **D-L10** | Thinking | niveles completos / **on/off** | **On/off** vía `chat_template_kwargs.enable_thinking`, solo si el template lo admite (`/props`) |
| **D-L11** | Muestreo | forzar defaults / **vacío = automático** | **Vacío = automático** (lección de AlmenIA): manda el GGUF o los defaults; la UI muestra el efectivo de `/props` |
| **D-L12** | Contexto mostrado | acumulado / **efectivo del modelo cargado** | **Efectivo** (`n_ctx` de `/props`) |
| **D-L13** | Descarga de modelos | la app descarga / **la hace el server** | **La hace el server** (`POST /models`), con `HF_TOKEN` en su entorno |
| **D-L14** | Versión | nightly flotante / **pineada** | **Pineada** (`b12521`): el adaptador depende de `status`, `source` y SSE. El tag `v1.0.0` no trae binarios |
| **D-L15** | Parada | `start_kill()` / **SIGTERM → 3 s → killpg** | **killpg del grupo** (hay un hijo por modelo cargado) |
| **D-L16** | Handshake | puerto fijo / **puerto efímero leído del log** | **Leído del log** (`listening on http://127.0.0.1:NNNN`) |
| **D-L17** | Estado del motor en la UI | solo Ajustes / **panel + chip en la cabecera** | **Panel + chip** en `SessionHeader` (cabecera compartida entre motores) |
| **D-L18** | CSP | `null` / estricta | **`null` mientras exista el motor local**; si se endurece, `connect-src 'self' ipc: http://ipc.localhost` + el puerto concreto, nunca `127.0.0.1:*` |
| **D-L19** | gfx1103 (780M) con ROCm | no soportado / **override** | Se documenta `HSA_OVERRIDE_GFX_VERSION=11.0.2`, **por GPU y con activación explícita** (D-L27). Vulkan es la vía por defecto en esta máquina |
| **D-L20** | QA | solo a mano / **script** | **`scripts/qa-llama.mjs`** contra un server desechable con `--models-dir` y `HOME` temporal |
| **D-L21** | Base y plugin de la misma release | plugin de cualquier nightly / **misma release pineada** | **Misma release**: el loader y el `.so` no son compatibles entre versiones distintas; el descargador solo acepta assets de `b12521` |
| **D-L22** | Retención de plugins | solo en el paquete / **data dir** `~/.local/share/pi-harness/llama/<versión>/` | **Data dir**, con sello de versión y hash. Se conserva hasta que el usuario lo borre (con confirmación). Si cambia la versión pineada, el sello queda **invalidado**: se ofrece la descarga de nuevo, **no se descarga solo**, y el plugin viejo no se usa. No hay limpieza automática |
| **D-L23** | Descarga automática de backend | automática / **solo con consentimiento** | **Con consentimiento**, informando tamaño y runtime antes de descargar. **Topes por backend** (configurables): 100 MB Vulkan, 300 MB ROCm, 200 MB CUDA. La descarga solo se ofrece si el disco libre supera tamaño + **2 GB**. Sin red o sin consentimiento, CPU |
| **D-L24** | Permisos de herramientas | heredados de opencode / **propios de este motor** | **Propios** (`src/llama/PermissionDialog.tsx`), **recordados por proyecto** (no por sesión). Lectura siempre permitida; `shell` pide permiso **siempre**. No hay `Permission` compartible entre los tres motores || **D-L25** | Dónde vive la detección de GPU | React / **Rust** (`llama_detect.rs`) | **Rust**: necesita `dlopen`, `sysfs` y rutas de librerías. Barata, sin red y sin descargas; resultado en `config.json` con TTL de 24 h |
| **D-L26** | Nombre de la GPU | depender de `lspci` / **tabla propia por `pciId`** + nombre del ICD | **Tabla propia + ICD**, y el ICD es **pista, no verdad**: se guarda `gfxEstimado` cuando el `gfx` viene del nombre del ICD. `lspci` puede no estar instalado |
| **D-L27** | `HSA_OVERRIDE_GFX_VERSION` | aplicar solo / **solo con activación explícita del usuario** | **Explícita y por GPU** (no global): un override global puede romper una GPU sí soportada. Se activa desde el panel y queda registrado por GPU en `config.json`, con el riesgo visible |
| **D-L28** | La detección decide backend | decide y descarga / **solo propone** | **Solo propone** (coherente con D-L23): la detección ve señales, no comportamiento. Un veredicto *compatible* sin PROBAR se muestra como **pendiente de verificar** |
| **D-L29** | Prueba real del backend | fiarse de la detección / **botón PROBAR** (`llama_test_backend()`) | **PROBAR**: `llama-server --list-devices` con el plugin (1–3 s). Es la única prueba de que un backend funciona en esta máquina; si falla, informa y **no** escribe la preferencia |
| **D-L30** | Preferencia de backend | orden fijo en cada arranque / **recordada por GPU** (`gpu → backend`) | **Recordada por GPU**: el orden ROCm → Vulkan → Metal → CPU se usa **solo la primera vez**; después se respeta lo que funcionó (o lo que confirmó PROBAR) |
| **D-L31** | Veredicto por backend | ✓/✗ / **tres estados + origen del dato** | **Tres estados** y origen marcado (`gfxEstimado`, VRAM aproximada en UMA/APU). La UI no presenta una estimación como un hecho |
| **D-L32** | Verificación de descargas | `SHA256SUMS` del tarball / **`digest` de la API de releases** | **`digest`** (barato, sin descargar el tarball completo), con rechazo si no cuadra. Pendiente de confirmar que la API lo expone para los assets de backends (L0) |
| **D-L33** | Disco y limpieza del data dir | limpieza automática / **umbral + solo con confirmación** | **Umbral**: no se ofrece la descarga si el disco libre es menor que tamaño + 2 GB. Limpieza solo con confirmación en el panel; plugin invalidado se puede borrar y volver a descargar |
| **D-L34** | Rendimiento en la UI | prometer valores por backend / **mostrar lo medido** | **Lo medido**: tok/s reales de `timings`. Referencia medida: 23 tok/s en 780M con Vulkan, sin FlashAttention sobre K/V en RADV PHOENIX. No se promete rendimiento |
| **D-L35** | La detección bloquea el primer render | sí / **no, background + caché primero** | **Background**: la UI pinta el caché al instante; `dlopen` y `system_profiler` se resuelven después |
| **D-L36** | QA de la detección | solo a mano con hardware real / **ICD falso (`--fake-icd`)** | **ICD falso**: la QA puede simular los tres estados (sin runtime, runtime sin permiso, runtime + plugin) sin una máquina con ROCm |

---

## 11. Orden y esfuerzo

L0 (1 d) → L1 (2–3 d) → L2 (2–3 d) → L3 (2–3 d) → L4 (2–3 d) → L5 (4–5 d) → L6 herramientas (4–5 d) → L7 empaquetado (2–3 d). Total **18–23 días** para v1.

El spike de L0 va **antes** de L2: responde a D-L3, D-L4, D-L15, D-L16, D-L21, D-L26, D-L32, al comportamiento de la interrupción, a la detección de tools por modelo (D-L9) y a los tres estados de la detección con ICD falso (D-L31, D-L36).

L6 (herramientas) puede ir **después** de L4 si se quiere cerrar el chat antes; el orden recomendado es L0 → L1 → L2 → L3 → L4 → L5 → L6 → L7.

---

## 12. Verificación transversal

- `npx tsc --noEmit`, `npm run build`, `cd src-tauri && cargo check` (con `PATH="$HOME/.cargo/bin:$PATH"` en shells no interactivos).
- `scripts/qa-llama.mjs` contra un `llama-server` desechable.
- Proceso: `pgrep -g <pgid>` antes y después de cerrar la ventana; cronómetro de parada (< 3 s).
- Clave: `grep` de la clave en `/tmp/pi-harness-dev.log` debe dar **cero** coincidencias.
- Tamaños: `du -sh src-tauri/binaries/llama/` (base en dev), `~/.local/share/pi-harness/llama/<versión>/` (plugins descargados) y el `.deb` final (~195 MB esperado).
- Descargas: hash verificado; con el `digest` alterado la app **rechaza** el plugin y no lo usa. Con disco libre por debajo del margen (tamaño + 2 GB) la descarga **no se ofrece**.
- Detección con ICD falso (`--fake-icd`): los tres estados salen como se espera, sin tocar el sistema real.
- UI: capturas de la **ventana** (portal `org.freedesktop.portal.Screenshot`, indicando la ventana «Pi // HARNESS»), borrarlas al terminar.
- No probar con teclado automatizado sobre sesiones reales (la app restaura la última sesión y un Return envía al modelo).
- Puerto: **no tocar 1420 ni 1421**; el del motor se obtiene del log.
- `npm audit` debe seguir en 0.

---

## 13. Riesgos y trampas

1. **Un hijo por modelo cargado**: matar el grupo, no el padre. El `watch` vigila solo al padre.
2. **`/props` y `/v1/*` se proxyan al hijo**: `proxy error` si aún carga. Tolerarlo y reintentar.
3. **Con `--api-key`, `/models` exige clave**; solo `/health` es público.
4. **`--no-models-autoload` + `--models-dir`**: los modelos salen con `source:"models_dir"` y hay que cargarlos explícitamente; con `--models-preset` hay que leer `models_autoload` de `/props`.
5. **ROCm sin runtime instalado**: el plugin no carga (medido: `libhipblas.so.3`, `librocblas.so.5`, `libamdhip64.so.7` not found). Y **gfx1103** no está oficialmente soportado.
6. **Vulkan sin FlashAttention sobre K/V** en RADV PHOENIX → 23 tok/s medidos en un 4B Q4. No prometer rendimiento.
7. **Memoria**: 14 GB en la máquina de desarrollo; modelos de 4 GB + contexto grande → OOM. Aviso antes de cargar.
8. **Disco**: un GGUF de 4 GB por modelo; la descarga puede tardar mucho y no hay rotación.
9. **HF gated**: el token debe estar en el entorno del proceso, no solo en la app.
10. **`externalBin` no sirve para librerías compartidas**; los `.so` van en `resources` o como plugin con `GGML_BACKEND_PATH`.
11. **Los arrays de `tauri.<plataforma>.conf.json` se reemplazan**: repetir `externalBin` y `resources` completos.
12. **Cambiar de motor/workspace**: apagar el motor local y limpiar estado (como hace hoy con terminal y cambios).
13. **El plugin roto puede tardar varios segundos** en fallar (el loader intenta dlopen); el handshake no debe bloquear la UI.
14. **`pkill -f "llama-server"`** se coincide con el propio comando si el comando menciona el nombre a pelo; usar patrones tipo `[l]lama-server` o `pgrep` por grupo.
15. **La nightly cambia formato**: `status`, `source` y los eventos SSE pueden variar entre `b12521` y la siguiente. Por eso la versión va pineada.
16. **La clave aparece en el argv** (visible con `ps` para el mismo usuario), igual que en AlmenIA. Se documenta, no se intenta ocultar.
17. **Base y plugin de versiones distintas** no cargan: el descargador debe limitar los assets a la release pineada (D-L21).
18. **Descargar un plugin es caro** (Vulkan ~35 MB descargados, ROCm ~270 MB y **1,4 GB** en disco). Hay que informar del tamaño antes de descargar y permitir cancelación.
19. **Sin red la app solo puede usar CPU** (la base del paquete). La UI debe decirlo, no fallar en silencio.
20. **Soporte de tools por modelo**: no todos los GGUF tienen template con tools. Detectar con `/props`; si no, apagar el selector y no prometer.
21. **`arguments` de tool call pueden venir mal formados** (modelos pequeños): validar JSON y reportar el error al modelo, no ejecutar nada.
22. **`shell` con permiso** es el punto más delicado del motor (CSP `null` + ejecución local): mantener la validación de `cwd` de `pty.rs` y el conjunto cerrado.
23. **La detección no puede ver el `gfx` sin driver**: en una AMD sin ICD Vulkan no hay nombre de GPU ni `gfx`, así que ROCm se veredicta solo por runtime + tabla de `pciId`.
24. **`/dev/kfd` puede existir pero no ser accesible** (grupo `render`/`video`): la detección debe distinguir «no instalado» de «sin permiso».
25. **VRAM en UMA/APU** (780M) no es real: sysfs no la expone; se muestra como aproximada y no se usa para decidir.
26. **NVIDIA con Vulkan** funciona pero es más lento que CUDA; CUDA no entra en v1, así que la detección solo lo informa.
27. **Dos GPUs**: elegir la de más VRAM y listar las dos; el cambio de GPU sin reiniciar exige REFRESCAR. Con preferencia recordada por GPU (D-L30), una GPU mala puede arrastrarse en cada arranque si no se limpia la preferencia.
28. **`system_profiler` en macOS tarda ≈1 s**: la detección se hace en background, no en el primer render.
29. **Caché de detección viejo**: si se instala ROCm o cambia el driver, el resultado en `config.json` sigue diciendo lo mismo hasta REFRESCAR. La UI debe mostrar `detectado_en`.
30. **El `digest` de la API de releases puede no estar expuesto** para los assets de backends (pendiente en L0); si no lo está, hay que volver a `SHA256SUMS` del tarball.

---

## 14. Anexos

### 14.1 Flags que usa la app

| Flag | Nota |
|---|---|
| `--models-dir PATH` | directorio del router; por defecto deshabilitado |
| `--no-models-autoload` | carga explícita por `/models/load` |
| `--models-preset PATH` | presets INI (los `source:"preset"` son seleccionables con autoload) |
| `-c N` | contexto total, compartido entre slots |
| `-ngl N` / `--n-gpu-layers` | offload; `all` para todo |
| `-t N` | hilos |
| `-fa on\|off\|auto` | FlashAttention (no soportado sobre K/V en RADV PHOENIX) |
| `--port 0` | puerto efímero |
| `--host 127.0.0.1` | solo local |
| `--api-key KEY` | autenticación; `/health` sigue público |
| `--cors-origins localhost` | solo mismo origen |
| `--sleep-idle-seconds N` | modelos dormidos (estado `sleeping`) |
| `--cache-idle-slots` | caché de prompt por slot |
| `-np N` | slots |
| `--list-devices` | detección de dispositivos |
| `--model-draft`, `--spec-type draft-mtp` | MTP (fase L8) |
| `--mmproj FILE` | proyector multimodal (fase L8) |
| `--reasoning-format` | extracción de pensamiento |

### 14.2 Variables de entorno

| Variable | Uso |
|---|---|
| `PI_LLAMA_BIN` | ruta exacta del binario (salta la búsqueda) |
| `GGML_BACKEND_PATH` | archivo `.so` del backend (no directorio) |
| `HSA_OVERRIDE_GFX_VERSION` | gfx no soportado (p. ej. `11.0.2` para gfx1103); **solo si el usuario lo activa** (D-L27) |
| `HF_TOKEN` | descargas de HF; debe estar en el entorno del server |
| `LLAMA_API_KEY` | la usa el cliente de Pi; el motor propio no la necesita |

### 14.3 Endpoints usados

`GET /health` · `GET /models` · `GET /models?reload=1` · `GET /props` · `POST /models/load` · `POST /models/unload` · `POST /models` (descarga) · `GET /models/sse` · `POST /v1/chat/completions`.

---

### 14.4 Señales de detección (Rust)

| Señal | Qué dice |
|---|---|
| `/sys/bus/pci/devices/*/class` (`0x0300…`) | hay GPU y su `vendor:device` |
| `/usr/share/vulkan/icd.d/*.json` + `~/.local/share/vulkan/icd.d` | driver Vulkan (radv/anv/nvidia) y nombre del ICD (p. ej. `radv_phoenix` → gfx1103) |
| `dlopen("libvulkan.so.1")` | runtime Vulkan presente |
| `dlopen("libamdhip64.so.7")`, `librocblas.so.5`, `libhipblas.so.3` | runtime ROCm presente |
| `/dev/kfd` | kernel driver de ROCm (existe pero puede no ser accesible) |
| `system_profiler SPDisplaysDataType` (macOS) | GPU y memoria unificada |
| tabla propia de `pciId` | nombre legible y `gfx` cuando el ICD no lo da |

La tabla de `pciId` y la lista de `gfx` soportados viven en `src-tauri/src/llama_detect.rs` y hay que **revisarla al subir la versión pineada** (igual que la copia de `DEFAULT_MODEL` del sidecar).

---

## 15. Siguiente paso propuesto

Las decisiones están cerradas (rev. 3, con las recomendaciones aplicadas). Lo que queda es el **spike de L0** (1 día) con un GGUF pequeño y `HOME` temporal, respondiendo las doce preguntas de §9, fase L0, en particular:

1. **Interrupción**: ¿se detiene el slot al abortar el fetch? (pregunta 1)
2. **Detección**: coste de `llama_detect()`, si el nombre del ICD basta para derivar el `gfx` (marcar `gfxEstimado`) y comportamiento con plugin roto o sin runtime (preguntas 2 y 12, cierra D-L26, D-L31 y D-L36).
3. **`GGML_BACKEND_PATH`** con archivo en el data dir, sin copiar junto al loader (pregunta 10, cierra D-L4).
4. **Herramientas**: `/props` como detector de soporte y una tool call ejecutada por la app (pregunta 8, cierra D-L9).
5. **Verificación**: si el `digest` de la API de releases está expuesto para los assets de backends (pregunta 9, cierra D-L32).
6. **Tamaño real del `.deb`** con solo la base (pregunta 7, cierra D-L5).
7. **PROBAR**: cuánto tarda con plugin bueno y con plugin roto, y si basta para escribir la preferencia por GPU (pregunta 11, cierra D-L29 y D-L30).

Con el spike cerrado, L1–L5 son mecánicas y L6 (herramientas) depende de lo que salga del punto 4.

Si el spike falla, el punto de fallo dirá si conviene reconsiderar D-L4 (estructura de binarios), D-L21 (misma release) o D-L15 (parada del grupo).

---

## 16. Fuera de alcance (también después de L7)

Terminal PTY, panel de cambios, worktrees, comandos `/`, herramientas definidas por el usuario, MCP, clasificación (`/v1/systemone`, `llama-cpp-classify`), embeddings/rerank, multimodal, MTP/speculative, Windows, la web UI de llama.cpp (`llama-ui.tar.gz`), RPC, `llama-bench`, cuantización, servicios compartidos con otras apps (el motor es propiedad de la app), y cualquier integración que dependa del `Bridge` de Pi.

Las herramientas **sí entran** en v1 (D-L9 = B), pero solo el conjunto cerrado de §4.5.

---

## 17. Auditoría de cierre (2026-11-19)

Repaso decisión por decisión contra lo implementado, con lo que quedó **parcial** y lo que
**no** entra. Lo corregido en este repaso va marcado con «(repaso)»; el resto estaba ya en pie.

**Repaso 5 (Fase 2, 2026-11-23)**: tres limitaciones de la sección de abajo quedan **cerradas** —
F8 (flags de arranque), F10 (ficha en llama) y F11 (borrado de modelos). Se midió antes de
escribir: `DELETE /models?model=<id>` es la única forma de borrar (el cuerpo se ignora y
`POST /models/delete` es 404), `can_remove` solo vale para entradas de la caché, y `-c` es
contexto **total** (el slot recibe `ctx / parallel`).

| # | Estado | Evidencia / matiz |
|---|---|---|
| D-L1 motor propio | ✅ | `src/llama/` con cliente HTTP/SSE propio; nada de proveedor de Pi ni de opencode |
| D-L2 router | ✅ | `--models-dir` + `--no-models-autoload`; `status`/`source`/`can_remove` del router. El modo single-model no se ofrece en la UI (no trae `status`) |
| D-L3 orden ROCm→Vulkan→Metal→CPU | ✅ **(repaso)** | `BACKEND_ORDER`. Antes era `vulkan` primero y, peor, **Metal nunca se elegía en macOS**: `select_backend` exigía `plugin_exists("metal")`, y Metal va dentro de la base. `backend_usable()` distingue backend con plugin (vulkan/rocm) de backend en la base (metal/cpu) |
| D-L4 base + plugin | ✅ | `GGML_BACKEND_PATH` con el **archivo** `.so` del data dir |
| D-L5 solo la base dentro | ✅ | `.deb` de **209,26 MiB** con `resources/llama/`; ningún plugin en el paquete |
| D-L6 clave efímera | ✅ / ⚠️ | Clave de 16 hex por arranque, nunca registrada. **`--cors-origins` es `*`**, no `localhost`: llama.cpp copia el valor tal cual en `Access-Control-Allow-Origin` y esa cabecera solo admite **un** origen; con `*` refleja el `Origin` de la petición (dev y producción), y la protección real es la clave |
| D-L7 JSONL con formato de Pi | ✅ | Cabecera `session` v3 + entradas `message` con `id`/`parentId`/`timestamp` ISO |
| D-L8 escritura en Rust | ✅ | `llama_sessions.rs` (atómica, confinada a `sessions/`) |
| D-L9 herramientas en v1 | ✅ | `llama_tools.rs` + `PermissionDialog.tsx`, bucle de 6 pasos |
| D-L10 thinking on/off | ✅ | `chat_template_kwargs.enable_thinking` con botón RAZONAR (medido: 26,8 s → 0,2 s) |
| D-L11 muestreo «vacío = automático» | ✅ **(repaso 3)** | `src/llama/lib/sampling.ts` + sección **muestreo** del panel: `temperature`, `top_p`, `top_k`, `min_p` en blanco por defecto. Un campo vacío **no se manda** (decide el GGUF/servidor); lo escrito se envía tal cual (`samplingRequest`), con `0` explícito respetado. Cuando el modelo está cargado, la UI enseña el **efectivo** de `/props` (`default_generation_settings.params`, medido: temp 0.8, top_k 40, top_p 0.95, min_p 0.05) en el placeholder y al lado. Persistido en `localStorage`. Verificado contra el server real con muestreo forzado (`finish_reason: stop`) |
| D-L12 contexto efectivo | ✅ **(repaso)** | `default_generation_settings.n_ctx` de `/props` manda sobre el `context_length` del catálogo. Medido en el 4B: `262144` en los dos |
| D-L13 la descarga la hace el server | ✅ | `POST /models` con spec HF. **(repaso)** `HF_TOKEN` se reenvía al server si está en el entorno (modelos *gated*); no se guarda ni se registra |
| D-L14 versión pineada `b12521` | ✅ | Fijada en `llama_detect::PINNED_VERSION`, usada por el fetch y por la descarga de plugins |
| D-L15 SIGTERM → 3 s → killpg | ✅ | Al **grupo** (hay un hijo por modelo cargado) + barrido de huérfanos por `router.pid` |
| D-L16 handshake del log | ✅ | `listening on http://127.0.0.1:<puerto>` con test |
| D-L17 panel + chip en cabecera | ✅ **(repaso 3)** | Panel (`EnginePanel`) y **chip en `SessionHeader`**: el componente compartido admite ahora `chip` y hace **opcionales** los botones de archivos/cambios/terminal, así que llama.cpp usa la misma cabecera sin pintar paneles que no tiene. El chip lleva punto de estado + `llama.cpp · <backend>`; la línea de abajo mantiene el detalle (catálogo, props, tools, permisos, muestreo) |
| D-L18 CSP `null` | ✅ | Sin cambios; por eso el confinamiento de `files.rs` y de `llama_tools` es la frontera |
| D-L19 gfx1103 con override | ✅ / ⚠️ | Se documenta y se sugiere `HSA_OVERRIDE_GFX_VERSION=11.0.2`; ver D-L27 |
| D-L20 QA con script | ✅ | `qa-llama.mjs` (11 PASS · 2 FAIL sin GPU en macOS; +4 sondas no destructivas de borrado H4b–H4f), `qa-llama-client.mjs` (15), `qa-llama-tools.mjs` (7) |
| D-L21 misma release | ✅ | El descargador solo acepta assets de `b12521` |
| D-L22 retención en el data dir | ✅ / ⚠️ | `<versión>/<backend>` + `.stamp` (version+backend+arch+digest). **Falta** el borrado de un plugin desde el panel |
| D-L23 consentimiento + topes + 2 GB | ✅ **(repaso)** | Consentimiento explícito ✅, hueco `tamaño + 2 GB` ✅ y, desde el repaso, **tope por backend** (100/300/200 MB) con test |
| D-L24 permisos propios por proyecto | ✅ | `config.json → permissions.<cwd>.write`; lectura siempre permitida; `shell` pregunta siempre |
| D-L25 detección en Rust + TTL 24 h | ✅ | `dlopen`, `sysfs`, ICD, ROCm, `/dev/kfd`; caché en `config.json` y `force` para REFRESCAR |
| D-L26 tabla `pciId` + ICD como pista | ✅ | `gfxEstimado` visible en la UI |
| D-L27 override explícito por GPU | ✅ **(repaso 3)** | `config.overrides` (`pciId` → versión) + botón **ACTIVAR OVERRIDE EN ESTA GPU** por GPU en el panel, con aviso del riesgo. **PROBAR ya no escribe overrides**: solo informa del que usó (`overrideUsed`). `llama_start` aplica el de la GPU si está activado (el global `rocmOverride` queda como último recurso). Tests: `override_activo_se_elige_por_gpu`, `borrar_plugin_exige_confirmacion_y_backend_valido` |
| D-L28 la detección solo propone | ✅ | PROBAR es lo único que escribe la preferencia |
| D-L29 PROBAR con `--list-devices` | ✅ | 42 ms con plugin bueno y 11 ms con plugin roto; un plugin roto no escribe preferencia |
| D-L30 preferencia recordada **por GPU** | ✅ **(repaso 2)** | `config.backendPreferences` (`pciId` → backend). PROBAR escribe **solo en la GPU que aparece en `--list-devices`** (`record_gpu_preference` + `confirmed_gpu_keys`) y `select_backend` mira primero esa preferencia, luego la global heredada. El `preferredBackend` global se conserva para configs y arranques antiguos. Tests: `preferencia_por_gpu_gana_a_la_global`, `preferencia_de_otra_gpu_no_se_aplica`, `proabar_escribe_la_preferencia_solo_en_la_gpu_confirmada`, `config_antigua_sigue_parseando` |
| D-L31 tres estados + origen | ✅ **(repaso 4)** | Badges con motivo y `gfx (estimado)`. **VRAM**: se lee `mem_info_vram_total` (bytes) y se marca `vramApprox` + `vramNote` cuando es memoria compartida: sin `mem_info_vram_vendor` (las APU no lo exponen), con `system`, o si el «total» supera el 90 % de la RAM del equipo. Medido en el 780M: `16,0 GB (aprox.)` con nota «comparte la RAM del sistema (UMA/APU)», que es la verdad (equipo de 16 GB). En macOS `spd_vram` se marca como memoria unificada. Test: `vram_aproximada_en_uma` |
| D-L32 `digest` de la API | ✅ | Confirmado y usado; si no cuadra, se rechaza el fichero |
| D-L33 umbral + limpieza con confirmación | ✅ **(repaso 3)** | Umbral (`tamaño + 2 GB`) y **BORRAR** por plugin en el panel con `ConfirmDialog`; `llama_plugin_remove(backend, consent)` exige consentimiento, solo acepta `vulkan`/`rocm`/`cuda` (nunca `metal`, que va en la base) y confina el borrado a `<data>/<versión>/` con `canonicalize` |
| D-L34 mostrar lo medido | ✅ | `tok/s` de `timings.predicted_per_second` (23,0 medidos) y coste 0 |
| D-L35 detección en background | ✅ | Al montar, con caché previa; el panel abre con datos |
| D-L36 ICD falso para QA | ✅ **(repaso 2)** | La detección de Rust acepta overrides **solo para QA/tests**: `PI_LLAMA_SYSFS_DIR` (sysfs falso), `PI_LLAMA_ICD_DIRS` (ICD falsos), `PI_LLAMA_FAKE_RUNTIME` (`vulkan=0/1`, `rocm=0/1`) y `PI_LLAMA_FAKE_KFD`. Tests: `estados_de_vulkan_sin_runtime_sin_plugin_y_compatible`, `estados_de_rocm`, `metal_y_cpu_no_piden_plugin` y `deteccion_completa_con_sysfs_e_icd_falsos` (GPU AMD falsa con ICD roto → los tres estados sin hardware) |

**Incoherencia del propio plan**: se cita **D-L37** («modo `--fake-icd` de la QA») en el punto 8 del
cierre de L0, pero la tabla de decisiones termina en D-L36. El contenido de D-L37 es el de D-L36.

### Parciales y pendientes, por prioridad

**Las 36 decisiones están cerradas**: D-L30 y D-L36 en el repaso 2; D-L27, D-L33, D-L11 y D-L17 en
el repaso 3; el matiz de VRAM de **D-L31** en el repaso 4 (ver la tabla). Lo que queda son las
limitaciones de la sección siguiente, no decisiones abiertas.

### Limitaciones conocidas, fuera de las decisiones

- Las **tarjetas de herramientas no se guardan** en el JSONL: al reabrir una sesión se ve el texto y
  el razonamiento, no las herramientas.
- **Flags de arranque** (F8, cerrada 2026-11-23): sección **arranque** del panel con `-c`, `-np`,
  `-ngl`, `-fa` y `--sleep-idle-seconds`; vacío = lo decide el server, y `--n-gpu-layers` deja de ser
  fijo cuando el usuario escribe capas GPU. **Se aplican solo al reiniciar** (el server no admite
  cambiarlos en caliente) y los valida Rust.
- **Modo single-model** no soportado en la UI (el catálogo del router es la única vía).
- **Ficha de sesión** (F10, cerrada para llama 2026-11-23): botón **FICHA** en el compositor y el
  `SessionInfoPanel` compartido, con `SessionInfo` movido a `src/types/ui.ts` (lo usan los cuatro
  motores) y `created`/`modified` **opcionales** porque el JSONL de llama puede no traer fechas. En
  MLX sigue pendiente.
- **Borrado de modelos** (F11, cerrada 2026-11-23): el catálogo del panel tiene
  CARGAR/SOLTAR/BORRAR y `DELETE /models?model=<id>` con confirmación. **Solo** se ofrece
  con `can_remove: true` (una entrada de `models_dir` responde 500 «not removable»). El
  borrado toca la caché de Hugging Face, no solo el catálogo.

### Lo que quedó fuera del alcance (L8 y posteriores)

Terminal PTY y panel de cambios reutilizados, multimodal (`--mmproj`, `image_url`), MTP/especulativo,
clasificación (`/v1/systemone`, next-token), embeddings/rerank, Windows, worktrees, comandos `/`,
MCP, herramientas definidas por el usuario, y la web UI de llama.cpp.

### Verificación de cierre

```text
npm run build / npx tsc --noEmit         limpios
cargo check                              limpio
cargo test                               150 passed
npm run qa-llama-client                  15 PASS
npm run qa-llama-tools (modelo cargado)   7 PASS
npm run qa-llama (sin cargar modelo)     11 PASS · 2 FAIL · 8 SKIP en macOS
                                          (los 2 FAIL son D1/D1b: sin GPU visible
                                          en esta máquina; en Linux con GPU pasan)
cargo run --example sessions_check       OK (crear, añadir, abrir, listar, confinamiento)
cargo run --example tools_check          OK (6 herramientas, confinamiento, shell)
cargo run --example detect_check         VRAM 16,0 GB (aprox.) · nota UMA/APU
.bdeb extraído                           llama-server --version y --list-devices con plugin
```
