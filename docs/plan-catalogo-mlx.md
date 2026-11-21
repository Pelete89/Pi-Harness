# Plan: catálogo de modelos seleccionados y runtime MLX

**Estado:** decisiones cerradas (2026-11-21), **sin implementar**. Próximo paso: M0.
**Fecha:** 2026-11-21.
**Ámbito:** macOS Apple Silicon. Afecta al tercer motor (llama.cpp) solo en el catálogo y en el conmutador de motores.
**Primer modelo:** `mlx-community/Qwen3.5-4B-OptiQ-4bit`.

Este documento sigue la estructura de `docs/plan-llama-cpp.md`: decisiones abiertas, fases con criterios de aceptación y trampas conocidas. Lo marcado como **[verificado]** se comprobó con el repo o con el binario real. Lo marcado como **[por verificar]** tiene que confirmarse en la fase M0 antes de escribir código de producto.

---

## 1. Contexto y hallazgo principal

### 1.1 El modelo no es GGUF

El repo `mlx-community/Qwen3.5-4B-OptiQ-4bit` **[verificado]**:

- Formato **MLX**: `model.safetensors` (≈4.200 millones de parámetros, pesos en U32 y BF16, 4,02 GB), `config.json` con `model_type: qwen3_5`, `optiq_metadata.json`, `kv_config.json`, `optiq/mtp.safetensors` (cabeza de predicción multi-token, opcional).
- Cuantización mixta por capa: 75 capas a 8 bit y 173 a 4 bit, grupo 64.
- Licencia Apache-2.0 (heredada de Qwen/Qwen3.5-4B).
- Descargas del último mes: 3.520.

Nuestro `llama-server` b12521 **solo carga GGUF**. No puede ejecutar este modelo. Por eso «Metal» aquí significa **MLX**, no llama.cpp con Metal (que ya funciona para GGUF tras el arreglo de `darwin`/`macos` y `system_profiler`).

### 1.2 Lo que ya hay en esta máquina **[verificado]**

- Caché de Hugging Face con el modelo completo: `~/.cache/huggingface/hub/models--mlx-community--Qwen3.5-4B-OptiQ-4bit` (4,0 GB). Lo bajó el usuario antes; no se ha tocado.
- `python3` del sistema: **3.9.6** (insuficiente).
- No hay `uv` ni Python de Homebrew (`/opt/homebrew/bin` solo tiene `brew`).
- Apple M2 Pro, GPU de 16 núcleos, Metal 4, ~12 GB de memoria recomendada para Metal (`MTL0: 12124 MiB`).

### 1.3 Lo que sabemos de `mlx-lm` **[verificado en el código fuente de `main`]**

- Versión publicada más reciente: **mlx-lm 0.32.2**. Requiere **Python ≥ 3.11** y `mlx ≥ 0.32.2` en macOS.
- Existe el paquete `mlx_lm/models/qwen3_5/` (`__init__.py`, `checkpoint.py`, `config.py`, `layers.py`, `model.py`). **La arquitectura está soportada**, pero hay que comprobar que carga este cuantizado concreto (M0).
- `mlx_lm.server`:
  - Endpoints compatibles con OpenAI (`/v1/chat/completions`, `/v1/models`).
  - Argumentos: `--model`, `--host` (por defecto `127.0.0.1`), `--port` (por defecto `8080`), `--allowed-origins` (por defecto `*`), `--draft-model`, `--prefill-step-size`.
    **Corregido tras M0**: `--max-kv-size` **no existe** en 0.32.2. Los reales son
    `--prompt-cache-size`, `--prompt-cache-bytes`, `--kv-bits`, `--kv-group-size`,
    `--quantized-kv-start`, `--prefill-step-size`, `--num-draft-tokens`,
    `--decode-concurrency`, `--prompt-concurrency`, `--chat-template-args` (JSON),
    `--temp` (0.0), `--max-tokens` (512) y `--log-level`.
  - **No tiene `--api-key` ni autenticación.** Ver §6.4.
  - Razonamiento: separa el bloque de pensamiento en `delta.reasoning` (no en `reasoning_content`, que es el nombre de llama.cpp). Hay una máquina de estados que detecta `<think>`/`</think>` por tokenizador.
  - Herramientas: parseo de `tool_calls` cuando el tokenizador tiene `has_tool_calling`.
  - Métricas: `usage` con `prompt_tokens`, `completion_tokens` y `prompt_tokens_details`; con `stream_options.include_usage` también en streaming.
  - Acepta `chat_template_kwargs` (sirve para `enable_thinking`, igual que en llama).

Conclusión: el server cubre razonamiento, herramientas y uso de tokens. Lo que no sabemos aún es la calidad real de esas salidas con este modelo y con nuestro cliente.

---

## 2. Objetivos y no objetivos

### 2.1 Objetivos (v1)

1. Un **catálogo de modelos seleccionados** dentro de la app, con estado por entrada (instalado, descargable, no compatible con este equipo).
2. Poder **instalar el runtime MLX** (`mlx-lm` fijado a versión exacta) en un entorno propio de la app, con consentimiento explícito.
3. Poder **descargar** el primer modelo del catálogo, o **reutilizar** la copia que ya existe en la caché de Hugging Face, sin volver a bajar 4 GB.
4. **Arrancar, parar y limpiar** `mlx_lm.server` con la misma disciplina que `llama.rs` (sin huérfanos tras recompilar).
5. Un **shell de chat** en React con streaming, razonamiento plegable, sesiones guardadas, estadísticas (tok/s, tokens) y cambio de modelo desde el catálogo.
6. Un **cuarto botón** en el conmutador de motores, visible solo en macOS Apple Silicon.

### 2.2 No objetivos (v1)

- Herramientas (lectura, escritura, shell) con MLX. **Quedan fuera de v1** por decisión D5; son un añadido de futuro (ver §12).
- Cabeza MTP y decodificación especulativa (`optiq serve --mtp`). Se deja para más adelante.
- Ajuste fino (LoRA) y cuantizar modelos propios.
- Empaquetar Python o MLX dentro del `.dmg` o del `.deb`.
- Soporte en Linux. MLX no existe fuera de macOS: en Linux la entrada aparece como «no aplicable».
- Catálogo con varios modelos. La estructura lo admitirá, pero v1 trae **una sola entrada**.

---

## 3. Decisiones tomadas

Decididas por el usuario el 2026-11-21. Cada una conserva la recomendación original como referencia.

### D1. ¿Motor propio o runtime dentro del shell de llama? → **decidido: A (cuarto motor propio)**

- **A. Cuarto motor `mlx`** con shell propio (`src/mlx/`), como ya se hizo con `opencode` y `llama`. Reutiliza componentes compartidos (`Chat`, `Markdown`, `ThinkingBlock`, `ToolCard`, `SessionHeader`, `SessionStats`, `Dropdown`, `ConfirmDialog`).
- **B. Runtime dentro del shell de llama.** Más código reutilizado, pero el shell de llama asume la API del router de llama.cpp (`/models/load`, `/models/unload`, `/props`, `timings`, SSE `/models/sse`). Mezclar dos APIs complica el estado y el panel.

**Recomendación: A.** Respeta la regla «un shell por motor» de `AGENTS.md` y evita condicionales en el shell de llama. El coste es duplicar unas 800 líneas de shell, que ya es el patrón.

### D2. ¿Quién instala Python y `mlx-lm`? → **decidido: A (la app instala `uv` y el venv, con consentimiento)**

- **A. La app instala** `uv` (binario fijado en versión y SHA-256, como `fetch-opencode.mjs`) y crea un venv en `~/.local/share/pi-harness/mlx/venv` con `mlx-lm==0.32.2`. Con consentimiento y tamaño mostrado antes.
- **B. El usuario instala** Python ≥ 3.11 y `mlx-lm`; la app solo detecta.

**Recomendación: A**, con B como camino de respaldo para detectar un `mlx_lm.server` ya instalado. Así el usuario no necesita Homebrew ni la terminal.

### D3. ¿Dónde viven los modelos? → **decidido: A (caché estándar de Hugging Face)**

- **A. Caché estándar de Hugging Face** (`~/.cache/huggingface/hub`). Reutiliza los 4 GB existentes y el formato de caché ya es conocido.
- **B. Directorio propio** `~/.local/share/pi-harness/mlx/models/<org>--<nombre>`. Aislado, pero duplica los 4 GB y pide una segunda descarga.

**Recomendación: A.** Antes de bajar nada, el catálogo comprueba si el snapshot ya existe y lo verifica (tamaños y nombres de fichero). Si existe, se usa tal cual; `mlx_lm.server --model <ruta del snapshot>` acepta rutas locales.

### D4. ¿Razonamiento activado por defecto? → **decidido: activado**

**Recomendación: activado**, igual que llama (`RAZONAR: SÍ`). Se controla con `chat_template_kwargs.enable_thinking`. Se confirma en M0 que el flag apaga de verdad el bloque de pensamiento en este modelo.

### D5. ¿Herramientas en v1? → **decidido: no en v1; añadido de futuro**

**Recomendación: no** en v1. Primero hay que medir si el parseo de `tool_calls` del server funciona con el formato `<tool_call><function=…>` del modelo. Si en M0 funciona, se reevalúa.

### D6. ¿Catálogo en TypeScript o en Rust? → **decidido: A (JSON único en Rust)**

- **A. Un único fichero JSON** en `src-tauri/catalog/models.json`, incluido con `include_str!` y expuesto por el comando `catalog_list`. El frontend no lo duplica.
- **B. Constante en TypeScript** y otra en Rust. Dos fuentes de verdad: se descuadrarían.

**Recomendación: A.** El catálogo es dato de la app, no de la interfaz.

### D7. ¿Autenticación del server? → **decidido: recomendada (puerto aleatorio, `127.0.0.1`, CORS explícito)**

Ver §6.4. Recomendación: puerto aleatorio libre, `--host 127.0.0.1` y `--allowed-origins` limitado a nuestros orígenes (`http://localhost:1421`, `tauri://localhost`). Se acepta el riesgo de procesos locales y se documenta.

---

## 4. Catálogo

### 4.1 Esquema de una entrada

```json
{
  "id": "qwen3.5-4b-optiq-4bit",
  "name": "Qwen3.5 4B · OptiQ 4-bit",
  "runtime": "mlx",
  "repo": "mlx-community/Qwen3.5-4B-OptiQ-4bit",
  "revision": "4d4b423e71999777417dd587f429c9ad06e15dc0",
  "sizeBytes": 4300000000,
  "quant": "mixed 4/8 bit (OptiQ), grupo 64",
  "license": "apache-2.0",
  "minRamGB": 8,
  "requires": { "os": "macos", "arch": "aarch64" },
  "features": { "thinking": true, "tools": false },
  "notes": "Modelo base Qwen/Qwen3.5-4B. Probado en M2 Pro."
}
```

- `revision` fija el commit de Hugging Face (`sha` del API, `4d4b423e…`). Así una actualización del repo no cambia el modelo sin avisar.
- `sizeBytes` es orientativo y solo sirve para pedir espacio libre antes de descargar. La verificación real va por fichero.
- `runtime` admite en el futuro `gguf` (llama) para una misma lista. v1 solo usa `mlx`.
- `requires` decide el estado «no compatible»: en Linux o en Intel la entrada se muestra deshabilitada con el motivo.

### 4.2 Estados de una entrada

| Estado | Significado | Acción |
|---|---|---|
| `no_aplicable` | Otro SO o arquitectura | Deshabilitada, motivo visible |
| `falta_runtime` | Falta el venv o `mlx-lm` | Botón «INSTALAR MLX» (consentimiento) |
| `falta_descargar` | Runtime listo, modelo no está | Botón «DESCARGAR» (consentimiento, tamaño y espacio) |
| `en_cache` | El snapshot existe y está completo | Botón «USAR» (sin descarga) |
| `listo` | Instalado y verificado | Botón «CARGAR EN MOTOR» |
| `error` | Descarga fallida o verificación incorrecta | Mensaje y «REINTENTAR» |

### 4.3 Ubicación en la UI

Dentro del propio motor MLX, en el sidebar del shell (sección «modelos»), y en el panel de motor (`EnginePanel`) con el estado del runtime. El conmutador no cambia.

---

## 5. Instalación del runtime (D2)

### 5.1 Pasos

1. **Detectar** Python ≥ 3.11: primero `~/.local/share/pi-harness/mlx/venv/bin/python`; si no, `uv python find 3.12` cuando `uv` exista.
2. **Descargar `uv`** fijado a una versión y SHA-256 (de la release de Astral), con consentimiento y tamaño mostrado (~20 MB). Se guarda en `~/.local/share/pi-harness/mlx/bin/uv`.
3. **Crear el venv** con `uv venv --python 3.12 <ruta>`.
4. **Instalar** `mlx-lm==0.32.2` (versión exacta, como pide la política de Pi). Con `uv pip install --python <venv>/bin/python mlx-lm==0.32.2`.
5. **Verificar**: `python -c "import mlx_lm, mlx.core; print(mlx_lm.__version__)"` y, si cuadra, `mlx_lm.server --help` con código 0.
6. **Escribir** `mlx/runtime.json` con la versión instalada, la fecha y el SHA-256 de `uv`. Sirve para detectar un runtime roto o desactualizado.

### 5.2 Trampas

- **Python 3.9 del sistema:** nunca usarlo. La detección debe rechazarlo con el mensaje «necesita Python ≥ 3.11».
- **Instalación parcial:** si `uv pip install` falla a medias, el venv queda a medias. Se borra y se reintenta; nunca se da por bueno un venv sin `runtime.json`.
- **Actualizar `mlx-lm`:** no se hace en caliente. Subir la versión es un cambio de código (`runtime.json` y el catálogo), igual que la subida del core de Pi.
- **Tamaño:** `mlx` y dependencias ocupan cientos de MB. Se muestra antes de instalar.

---

## 6. Proceso `mlx_lm.server` (Rust)

### 6.1 Módulo

Nuevo `src-tauri/src/mlx.rs`, independiente de `llama.rs` y de `Bridge` (como `llama.rs` y `opencode.rs`). Comandos:

- `mlx_status` → estado sin exponer secretos.
- `mlx_start(modelId)` → arranca el server para ese modelo y devuelve `{url, pid, port, modelId}`. Idempotente: si ya corre el mismo modelo, lo devuelve.
- `mlx_stop` → para el server.
- `mlx_install_runtime(consent)`, `mlx_remove_runtime(consent)`.
- `mlx_download_model(modelId, consent)` con progreso por evento.
- `catalog_list` → entradas con estado calculado.

### 6.2 Arranque

```
<venv>/bin/mlx_lm.server \
  --model <ruta del snapshot o repo> \
  --host 127.0.0.1 \
  --port <puerto libre> \
  --allowed-origins http://localhost:1421,tauri://localhost
```

- El puerto se elige libre en Rust (bind a `:0` y soltar) y se pasa explícito.
- El **handshake** es leer `http://127.0.0.1:<puerto>/v1/models` hasta que responde 200, con tope de tiempo. **[por verificar]** si el server escribe una línea de «listo» en stdout (como hace llama con `listening on`). Si no, se sondea.
- El proceso se lanza en **su propio grupo** (`setsid`/`pre_exec`), igual que `llama.rs`, para poder matar el grupo entero.
- Se escribe `mlx.pid` en el data dir con el pid y el modelo.

### 6.3 Parada y huérfanos

Copiar la disciplina de `llama.rs` (ver `docs/plan-llama-cpp.md` y las trampas del `AGENTS.md`):

1. Al arrancar, **barrer al huérfano**: leer `mlx.pid`, comprobar en `/proc`-equivalente (en macOS, `ps -o command= -p <pid>`) que el comando contiene **nuestro venv** y `mlx_lm.server`; SIGTERM al grupo; a los 1,5 s SIGKILL al grupo si sigue vivo.
2. `mlx_stop` manda SIGTERM al grupo y escala a SIGKILL.
3. `RunEvent::Exit` en `lib.rs` para el hijo.
4. macOS no tiene `PR_SET_PDEATHSIG`: el límite es el `Exit` y el barrido de arranque (documentarlo, como en la terminal PTY).

**Trampa conocida:** `tokio::sync::Mutex` no es reentrante. Soltar el lock antes de volver a tomarlo (como en `llama_start`).

### 6.4 Seguridad: sin clave de API

`mlx_lm.server` no tiene autenticación **[verificado]**. Consecuencias y mitigaciones:

- Un proceso local del mismo usuario puede hablar con el puerto. Mitigación parcial: puerto aleatorio, `127.0.0.1`, y **no** es un secreto que se vaya a guardar en disco.
- Una página web en el navegador del usuario **no** puede leer la respuesta gracias a `--allowed-origins` (CORS). Ojo: `*` es el valor por defecto del server, así que **hay que pasar la lista explícita**.
- Alternativa más fuerte (proxy en Rust con token efímero, como la API key de llama.cpp): **no entra en v1** (D7). Se reevalúa después de M0.

Se documenta en `docs/` y en el panel del motor como limitación conocida.

---

## 7. Cliente HTTP y adaptador (React)

### 7.1 Cliente

`src/mlx/lib/api.ts`, basado en `src/llama/lib/api.ts` pero sin router:

- `listModels(handle)` → `GET /v1/models`.
- `streamChat(handle, request, callbacks, signal)` → `POST /v1/chat/completions` con `stream: true`, `stream_options: {include_usage: true}`, `chat_template_kwargs: {enable_thinking}`.
- Sin `load`/`unload`/`props`: el modelo va fijado al proceso.
- Timeouts: ninguno en la petición de chat (como llama); cancelable con `AbortController`.

### 7.2 Adaptador SSE → UI

`src/mlx/lib/adapters.ts`, con el mismo contrato que `src/llama/lib/adapters.ts`:

| Campo del server | Destino |
|---|---|
| `delta.content` | texto |
| `delta.reasoning` | razonamiento (**no** `reasoning_content`) |
| `delta.tool_calls` | ignorado en v1 (§2.2) |
| `usage` | estadísticas de tokens |
| `finish_reason` / `[DONE]` | cierre del turno |

**Trampa:** si el razonamiento aparece dentro de `content` (sin separar), el adaptador debe tratarlo igual que llama (mostrar el bloque plegable). **[por verificar en M0]**.

**tok/s:** el server no da `timings` como llama. Se mide en cliente: tokens de `usage.completion_tokens` entre el primer y el último delta. Se documenta la diferencia en la UI.

### 7.3 Estado del shell

`src/mlx/App.tsx` con el estado que ya usa `src/llama/App.tsx`: catálogo, modelo activo, sesión, mensajes, cola de deltas cada 100 ms (`pushDelta`/`flushStream`, regla de `AGENTS.md`), guardas (no cambiar de modelo mientras genera).

---

## 8. Sesiones

Dos opciones:

- **A. Reutilizar `llama_sessions.rs`** con otra raíz (`~/.local/share/pi-harness/mlx/sessions/`). El formato JSONL ya es el de Pi (cabecera `session` v3 + `message`), así que export, sidebar y `Chat` funcionan sin cambios.
- **B. Carpeta compartida con llama.** Mezcla sesiones de dos motores sin separarlas: se descarta.

**Recomendación: A**, con el parámetro de raíz. Así el código de sesiones no se duplica. Ojo: `llama_sessions.rs` hoy tiene la raíz fija; hay que parametrizarla sin romper las rutas confinadas y la escritura atómica.

El modelo de cada sesión se guarda en la cabecera (`model`), para que al reabrir se sepa qué modelo cargar.

---

## 9. Motor y conmutador

Cambios en el tercer motor y en el selector común:

1. `src/lib/engine.ts`: `Engine = "pi" | "opencode" | "llama" | "mlx"`. `resolveEngine` acepta `mlx`. La precedencia (`sessionStorage` → `localStorage` → `VITE_ENGINE` → `pi`) no cambia.
2. `src/main.tsx`: carga `src/mlx/App.tsx` con `React.lazy` + `Suspense`; el chunk de Pi no crece. El atajo de dev `Ctrl+Shift+E` pasa a ciclar cuatro motores.
3. `src/components/EngineSwitch.tsx`: **cuatro** botones. Riesgo: el ancho del sidebar. Medir a 240 px (`clampSidebarWidth` mínimo) y, si no cabe, usar etiquetas cortas (`pi`, `opc`, `llama`, `mlx`).
4. **Al cambiar de motor**, el shell saliente para su proceso (`mlx_stop` o `llama_stop` con tope de 5 s) y luego recarga, igual que hoy.
5. Visibilidad: el botón `mlx` **se oculta** fuera de macOS arm64 (la detección lo informa). Así Linux no ve un motor inútil.
6. `npm run tauri-dev-mlx` como script (`VITE_ENGINE=mlx tauri dev`), como los otros dos.

**Trampa de la precedencia:** `localStorage` gana a `VITE_ENGINE`. Para probar la bandera hace falta `clearEngine()` o un perfil nuevo.

---

## 10. Empaquetado

- `externalBin` **no** cambia: Python, `uv` y `mlx-lm` se instalan en el data dir en tiempo de ejecución, no van en el paquete.
- `resources/` no cambia: el catálogo va compilado en Rust con `include_str!`.
- `capabilities/default.json`: los comandos nuevos son de la aplicación, no de plugins; no hace falta permiso nuevo salvo los que ya usa el shell (apertura de enlaces, diálogos).
- Medir el tamaño del venv al instalar y mostrarlo en la UI (estimación en `runtime.json`).

---

## 11. Plan de fases

Cada fase termina con criterio de aceptación verificable. No se empieza la siguiente sin cerrar la anterior.

### M0. Prueba previa (sin UI, sin cambios en el repo)

**Objetivo:** decidir si el plan es viable.

Pasos:

1. Instalar `uv` en `/tmp` (o en un directorio temporal de la sesión), crear un venv con Python 3.12 y `mlx-lm==0.32.2`.
2. Arrancar `mlx_lm.server --model <snapshot de la caché> --host 127.0.0.1 --port <libre> --allowed-origins http://localhost:1421`.
3. Probar con `curl`:
   - `GET /v1/models`.
   - `POST /v1/chat/completions` sin streaming y con streaming, con `include_usage`.
   - Con `enable_thinking: true` y con `false`: comprobar que `delta.reasoning` aparece y que con `false` desaparece.
   - Una petición con `tools` y un modelo que las use; ver si `tool_calls` llega parseado.
   - Tiempo de carga, tok/s y memoria (`ps -o rss`).
4. Comprobar `Access-Control-Allow-Origin` con `Origin: tauri://localhost` y con un origen no permitido.
5. Medir si el server escribe línea de «listo» en stdout.

**Criterios de paso:** el modelo carga y responde en streaming; el razonamiento se separa; el tok/s es razonable (orden de decenas de tok/s en M2 Pro); no hay error de arquitectura. Si `tool_calls` no funciona, se deja fuera de v1 (ya previsto).

**Criterios de parada:** el modelo no carga, o el razonamiento y el contenido son ilegibles. Entonces se replantea el plan con el resultado.

**Entregable:** un informe corto en `docs/` con los resultados medidos (no implementado).

### M1. Catálogo y detección

- `src-tauri/catalog/models.json` con la entrada de §4.1.
- `mlx.rs`: detección de SO/arquitectura (`std::env::consts::OS == "macos"` y `ARCH == "aarch64"`, lección de la sesión del `darwin`), venv y `runtime.json`, y estado del modelo (`en_cache` si el snapshot existe y está completo).
- Comando `catalog_list`.
- Tests: estados por plataforma (macOS arm64, macOS x64, Linux), JSON roto, venv a medias.

**Aceptación:** `cargo test` verde con los casos; `catalog_list` devuelve el estado correcto en esta máquina (`en_cache` por la caché existente y `falta_runtime`).

**Implementada (2026-11-21).** `src-tauri/src/mlx.rs` (funciones puras `entry_applies`,
`runtime_status`, `model_status`, `resolve_state` + `catalog_list`) y
`src-tauri/catalog/models.json`; `pub mod mlx;` registrado en `lib.rs` y el ejemplo
`cargo run --example catalog_check`. Medido en esta máquina: `runtime=falta_runtime` y
`modelo=en_cache` (14 ficheros en caché, 12 obligatorios, 4.043.614.006 bytes), con
`sizeBytes` orientativo 4,3 GB. `cargo test` = 94 (18 de `mlx`). Los estados se devuelven
**separados** (`runtimeState` + `modelState` + `state` resuelto por prioridad), porque el
veredictor de la UI necesita enseñar «en caché» aunque falte el runtime.
El estado `listo` exige el registro de verificación por SHA-256 que escribirá M2
(`verified.json`): desde M1 el máximo es `en_cache`, porque verificar el `model.safetensors`
sería leer 3,3 GB.

### M2. Runtime y descarga

- `mlx_install_runtime` (uv con SHA-256, venv, `mlx-lm==0.32.2`, verificación, `runtime.json`), con consentimiento y progreso.
- `mlx_download_model`: descarga fichero a fichero desde la API de Hugging Face (lista de `siblings` del `revision` fijado), verificación de SHA-256 de los ficheros LFS, espacio libre previo, reanudación si el fichero parcial existe, escritura en la caché estándar.
- Reutilizar el patrón de `llama_download.rs` (consentimiento, digest, `.stamp`, `reqwest`).

**Aceptación:** instalar el runtime desde cero en un data dir limpio; descargar el modelo en un HF_HOME vacío y verificarlo; reinstalar detecta `en_cache` y no vuelve a bajar nada.

**Implementada (2026-11-21).** `src-tauri/src/mlx_install.rs` y
`src-tauri/src/mlx_download.rs` (comandos registrados en `invoke_handler`:
`mlx_install_runtime` / `mlx_remove_runtime` y `mlx_download_model`), con progreso por
`mlx://progress` y los QA de aceptación
`src-tauri/examples/mlx_install_check.rs` y `mlx_download_check.rs`. **Bug real arreglado:**
los nombres de asset de la release de Astral **no** llevan la versión
(`uv-aarch64-apple-darwin.tar.gz`, medido contra la API); `uv_asset_name` construía
`uv-0.13.9-…` y la búsqueda en la release fallaba. El digest fijado sigue siendo el del
**tarball**, así que se verifica el archive y el sello guarda ese digest, no el binario
extraído. Dos bugs más, medidos en la corrida: `OpenOptions` con `append(false)` +
`create(true)` sin `write(true)` (falla al truncar tras un HTTP 200), y `ensure_link` con
ficheros no-LFS (usaba el digest vacío → enlace roto; ahora el nombre real del blob, el `oid`
de git). El test `ensure_link_usa_el_oid_cuando_no_hay_sha256` lo fija. **Aceptación medida**
(`cargo test --lib` = **125**):

- instalación desde cero en un `HOME` limpio → `runtime.state == listo`, sello `uv 0.13.9 aarch64-apple-darwin 5aeca67f…82ca`, `runtime.json` y `bin/uv` escritos, segunda pasada `skipped: true`;
- descarga en un `HF_HOME` limpio: 11 ficheros / 20.181.909 bytes, **sin** `verified.json` (pasada parcial, `canRecord: false`);
- segunda pasada con el mismo `only`: 0 bytes descargados;
- pasada completa contra la caché real: `verified.json` escrito, `model.safetensors` y `tokenizer.json` hasheados, y el estado pasa a `listo`.

### M3. Proceso

- `mlx_start`, `mlx_stop`, barrido de huérfanos, `RunEvent::Exit`, `mlx.pid`.
- Handshake por sondeo a `/v1/models`.

**Aceptación:** arrancar, parar, recompilar `tauri dev` con el server vivo y comprobar que al arrancar no queda ningún `mlx_lm.server` huérfano (`pgrep -fl mlx_lm.server`). Medir el tiempo de arranque.

**Implementada (2026-11-21).** `src-tauri/src/mlx_process.rs` (módulo independiente de
`Bridge`, `llama.rs` y `opencode.rs`; `pub mod mlx_process;` y los comandos
`mlx_start` / `mlx_stop` / `mlx_status` registrados en `lib.rs`, con `.manage(MlxState)`
y `RunEvent::Exit` → `stop`). `mlx.pid` en el data dir con `{pid, modelId, repo, port}`;
arranque en grupo propio (`process_group(0)`), `PR_SET_PDEATHSIG` en Linux y barrido de
huérfanos al arrancar (`reap_stale_server`) con escala a `SIGKILL` al grupo a los 1,5 s; en
macOS no hay `PR_SET_PDEATHSIG`, así que el límite es el `Exit` + el barrido (§6.3).
**Handshake por sondeo de `/v1/models`** (no por log: la línea de «listo» está en stderr, M0),
con drenaje de stdout/stderr → `mlx://log`, `watch` → `mlx://exited` y `--allowed-origins`
explícito (`http://localhost:1421,tauri://localhost`; el default `*` no se usa). El lock de
`tokio::sync::Mutex` se suelta antes de readquirirlo (`llama_start`, trampa conocida).
`is_our_server_cmdline` es **pura** y exige `mlx_lm.server` **y** nuestro venv, así el barrido
nunca mata un proceso ajeno. `mlx_status` **no** expone secretos (el server no tiene clave de API, D7).

**Aceptación medida** (`cargo test --lib` = **136**, 11 nuevos en `mlx_process`; QA
`cargo run --example mlx_process_check`, runtime instalado de cero en un `HOME` limpio y
caché de HF señalada): arranque con handshake por sondeo → primer 200 en **1,31 s**
(4 sondeos), puerto libre 49291, `mlx.pid` escrito; `pgrep` filtrado por nuestro venv = **1**;
tras `reap_stale_server` (simula recompilar `tauri dev` con el server vivo, SIGTERM al grupo →
escaló a **SIGKILL** a los 1,5 s) = **0** huérfanos (`pgrep -fl mlx_lm.server` vacío). El test
`barrido_con_proceso_falso_no_mata_y_limpia_el_pidfile` fija que nunca se mata un proceso ajeno.

### M4. Shell de React

- `src/mlx/` con `App.tsx`, `Sidebar.tsx` (sesiones y catálogo), `EnginePanel.tsx` (estado del runtime, descarga, muestreo), `lib/api.ts`, `lib/adapters.ts`, `lib/sessions.ts`.
- Reutilizar `Chat`, `Markdown`, `ThinkingBlock`, `SessionHeader`, `SessionStats`, `Dropdown`, `ConfirmDialog`, `ErrorBoundary`.
- Cola de deltas de 100 ms; guardas de cambio de modelo.
- Script `npm run qa-mlx-client` en la línea de `qa-llama-client.mjs` (adaptador y SSE sin servidor).

**Aceptación:** chat completo con streaming y razonamiento plegable; cambio de modelo en caliente bloqueado mientras genera; sesión guardada y reabierta con el mismo modelo; `tsc --noEmit` y `npm run build` limpios.

**Implementada (2026-11-21), sin probar contra un server real.** Ficheros: `src/mlx/App.tsx` (shell), `Sidebar.tsx` (sesiones + catálogo con la acción de cada estado), `EnginePanel.tsx` (runtime y descarga con consentimiento, server, muestreo), `lib/api.ts` (cliente sin `Authorization`), `lib/adapters.ts` (cola de 100 ms, tok/s medido en cliente), `lib/engine.ts` (comandos `catalog_list`/`mlx_*` y eventos `mlx://*`), `lib/sessions.ts` (comandos `mlx_session_*`) y `lib/sampling.ts`. Rust de sesiones: `src-tauri/src/mlx_sessions.rs` sobre las funciones puras de `llama_sessions.rs` (raíz propia `mlx/sessions/`). `src/lib/engine.ts` admite `mlx` en el tipo y en `isEngine`; **el shell no es alcanzable hasta M5** (no hay botón, ni `React.lazy` en `main.tsx`).

Medido: `npm run qa-mlx-client` = **17 PASS · 0 FAIL** (incluye `streamChat` completo contra un `fetch` simulado con el chunk de `usage` con `choices: []`); `npx tsc --noEmit` y `npm run build` limpios; `cargo check --all-targets` limpio.

**Prueba real (2026-11-21, con el runtime instalado en el data dir real y la app en `tauri-dev-mlx`):**
- `model` = ruta del snapshot: respuesta en **120–308 ms** (sin recarga). `model` = repo de HF (`mlx-community/…`): **5,1 s** (recarga y consulta a HF). Por eso la app manda `modelPath`.
- Razonamiento: con `enable_thinking: true` llegan **625 caracteres** en `delta.reasoning`; con `false`, ninguno.
- El chunk de `usage` (con `choices: []`) llega y se procesa; tok/s medido en cliente **42,9** con 181 tokens de salida.
- `temperature: 0` y `top_p: 0.9` se aceptan (sin 400).
- Arranque automático al abrir la app con runtime listo: handshake en **1,25 s**. Un prompt desde la ventana guardó la sesión con `engine: "mlx"` y el modelo del catálogo.
- Cierre normal de la app (⌘Q): el log muestra `server parado por SIGTERM (origen: exit)` y `pgrep -fl mlx_lm.server` queda vacío. No hay huérfanos.
- Muestreo: solo `temperature` y `top_p` (documentados en `mlx_lm.server`). `top_k` y `min_p` **no** se exponen hasta comprobar que el server los aplica.
- El tok/s es medido en cliente (entre primer y último delta), no el de `timings` de llama.

### M5. Integración

- Cuarto botón en `EngineSwitch`, ocultación fuera de macOS arm64, `tauri-dev-mlx`, ciclo de `Ctrl+Shift+E`.
- Revisión de anchos en 240 px y 1280 px.
- Documentación: README, `AGENTS.md` (sección del cuarto motor) y `docs/` con el resultado de M0.

**Aceptación:** conmutar pi → llama → mlx → pi sin dejar procesos vivos (`ps` limpio tras cada cambio); la app arranca en mlx con el motor recordado.

**Implementada (2026-11-21), sin probar la app en vivo.** Cambios: comando Rust `mlx_available` (`src-tauri/src/mlx.rs`, registrado en `lib.rs`) que devuelve `available = macOS && aarch64`; `src/lib/engine.ts` con `mlxAvailable()` cacheado; `components/EngineSwitch.tsx` pinta el cuarto botón solo si está disponible o si MLX es el motor activo, y con cuatro opciones usa etiquetas cortas (`pi`, `opc`, `llama`, `mlx`) para caber en 240 px; `src/main.tsx` carga `src/mlx/App.tsx` con `React.lazy` y el atajo `Ctrl+Shift+E` recorre cuatro motores (`mlx` solo si el equipo lo soporta; al salir de `mlx` se llama a `mlx_stop`); `package.json` tiene `tauri-dev-mlx`. Cada shell ya para su propio proceso al cambiar (el de MLX, `mlx_stop` con tope de 5 s). Lo medido: `npm run build` y `npm run qa-mlx-client` (17/17) limpios, `cargo check --all-targets` limpio. **No medido:** la revisión visual de anchos a 240 px y 1280 px, y el `ps` tras conmutar (requiere lanzar la app).

### M6. Verificación final

- `cargo test` completo, `cargo check`, `npm run build`, `npx tsc --noEmit`.
- Prueba real: dos conversaciones de 3 turnos cada una, cambio de modelo entre ellas, cierre de la app con un turno en curso (no debe quedar el server).
- Captura de la ventana (regla de `AGENTS.md`: capturas de la ventana, no de pantalla completa).

**Resultado (2026-11-21).**
- `cargo test` = **139**/139; `cargo check --all-targets` limpio; `npx tsc --noEmit` limpio; `npm run build` limpio; `npm run qa-mlx-client` = 17/17; `npm run qa-llama-client` = 10/10.
- Dos conversaciones de 3 turnos con el server real y el cliente de la app (`streamChat`), guardadas con las funciones `mlx_session_*`: A y B con 6 mensajes cada una, la A reabierta con sus roles y modelo `qwen3.5-4b-optiq-4bit`, ambas en el listado. Mismo modelo ⇒ mismo proceso (`mlx_start` idempotente) comprobado en M6 con el wrapper de arranque.
- **Cambio de modelo entre conversaciones: no aplicable en v1**, el catálogo solo tiene una entrada usable. Queda para cuando haya un segundo modelo.
- **Captura de la ventana: no hecha.** Desde terminal no se pudo fotografiar la ventana (otra ventana la tapaba) y no se escribió en la app a mano para no tocar sesiones reales. La prueba de la UI se hizo con el server y el cliente reales, no con la ventana.
- **Cierre con un turno en curso: no repetido.** El cierre normal (⌘Q con el server vivo, `origen: exit`) se comprobó sin turno en curso; el proceso se para por el mismo camino.

**Hallazgos de M6 (corregidos o pendientes):**
- **Tope de 512 tokens oculto (corregido):** `mlx_lm.server` aplica `--max-tokens 512` por defecto. Con razonamiento, el turno se cortaba con 1.948 caracteres de razonamiento y ninguna respuesta. La app manda ahora `max_tokens: 4096` (`src/mlx/App.tsx`, constante `MAX_TOKENS`).
- **Razonamiento sin cerrar con un saludo (pendiente, decisión tuya):** con `enable_thinking: true` y «Hola, ¿qué tal?», 4.096 tokens y 8.192 tokens terminaron en `finish_reason: length` **sin respuesta** (8.192 tokens tardaron 3 min 38 s). Con «Responde solo con la palabra: ok» termina en 6,2 s. RAZONAR viene **activado** por defecto (D4); con este modelo eso puede dejar turnos sin respuesta. Opciones: por defecto desactivado, o un tope más bajo con aviso. No cambiado sin tu decisión.
- **`start_server` sin `AppHandle` no drena stdout/stderr (trampa, no afecta a la app):** `mlx_process::start_server(None, …)` suelta los pipes al salir; el server de Python se queda sin poder escribir sus logs y deja de responder HTTP. La app siempre pasa `Some(app)`. Sin ventana no usar `start_server` para un server vivo.

---

### Extra posterior a M6: compactar el contexto (desde MOTOR → contexto)

Pedido del usuario tras M6: el mismo control de contexto que tiene opencode (su compactación), pero en el panel del motor. Interpretación: **compactar** = resumir lo anterior para que el modelo reciba menos texto; el hilo no se borra.

- **Persistencia:** `mlx_session_compact` añade una línea `{"type":"compaction"}` al JSONL (con `parentId`, como cualquier entrada). `mlx_session_open` devuelve `compaction: {summary, messagesBefore}` con la última; `messagesBefore` se cuenta con la misma regla que `read_session` (`llama_sessions::message_from_entry`).
- **Lo que se envía:** `modelHistory` (`src/mlx/lib/context.ts`) = sistema (con el resumen) + los turnos posteriores a `messagesBefore`. `compactionRequest` pide el resumen con la conversación como texto en un único mensaje de usuario, sin razonamiento y con `max_tokens` 4096.
- **Ids al reabrir:** los mensajes guardados llevan `persisted-N` (estables) para localizar qué cubre el resumen.
- **Medido** (`src-tauri/examples/mlx_compact_check`, ya borrado): resumen real en 6,4 s, `finish: stop`; `messagesBefore` 4 tras compactar y 4 después de un turno más; el hilo sigue en 6 mensajes. `cargo test` = 140; `npm run qa-mlx-client` = 22/22.
- **Limitación:** el resumen del modelo de 4B **añade detalles que no estaban** en la conversación (visto en la prueba). Es una ayuda, no una fuente fiable.
- **Presupuesto de contexto (límite de envío, MOTOR → contexto):** `−`/`+` recorren 4k, 8k, 16k, 32k, 64k y sin límite (por defecto, sin límite; se guarda en `localStorage`). `fitToBudget` recorta los turnos más antiguos antes de cada envío y conserva el sistema (con el resumen) y el prompt actual. **Lo que no hace:** `mlx_lm.server` 0.32.2 no tiene opción para limitar su caché (`--max-kv-size` no existe; lo confirmé leyendo `server.py` del venv), así que la memoria del server no baja.
- **Medido** con el server real y un historial de 62 mensajes: sin límite, `prompt_tokens` 4.212; con 4k, 44 mensajes (18 fuera) y 2.970 tokens, −30 %. La estimación de la app (un token cada 3 caracteres) sobrestima ~33 %: el error va hacia el lado seguro.
- **Pendiente de la UI real:** el botón COMPACTAR está en el panel MOTOR (con confirmación de dos clics); no se ha pulsado en la ventana.

## 12. Herramientas (añadido de futuro, D5)

Si M0 demuestra que `tool_calls` llega bien parseado:

- Reusar `llama_tools.rs` (lectura y escritura confinadas al workspace, permiso recordado por proyecto para escritura, shell siempre preguntando) y el bucle de 6 pasos de `src/llama/App.tsx`.
- Diferencia clave: el formato de llamadas del modelo es `<tool_call><function=…>`, y el server lo convierte a `tool_calls`. Hay que comprobar el JSON de los argumentos (`parseArguments` ya tolera objetos).

Si no llega bien: se queda fuera y se documenta.

**Nota (M1):** el catálogo guarda `features.tools: true` porque M0 midió que
`tool_calls` llega bien parseado; eso describe el **modelo**, no lo que la app usa.
La v1 sigue sin montar el bucle de herramientas (D5).

---

## 13. Riesgos

| Riesgo | Probabilidad | Impacto | Mitigación |
|---|---|---|---|
| El modelo no carga en `mlx-lm` 0.32.2 | Baja (`qwen3_5` existe) | Alto | M0 lo prueba antes de nada |
| El razonamiento no se separa limpio | Media | Medio | Adaptador con dos rutas; `enable_thinking` como alternativa |
| `tool_calls` no se parsea | Media | Bajo (fuera de v1) | Decisión D5 |
| Server sin autenticación | Cierta | Medio | §6.4: puerto aleatorio, `127.0.0.1`, CORS explícito |
| Huérfanos tras recompilar | Alta sin barrido | Alto (memoria) | §6.3, copiado de `llama.rs` |
| Python 3.9 del sistema elegido por error | Media | Alto | Detección que exige ≥ 3.11 |
| Cuatro botones no caben en el sidebar | Media | Bajo | Etiquetas cortas; medir a 240 px |
| `mlx-lm` cambia API entre versiones | Baja con versión fijada | Medio | Versión exacta y `runtime.json` |
| Descarga de 4 GB se corta | Media | Medio | Reanudación por fichero y verificación de digest |
| Modelo gated o revisión retirada | Baja | Medio | `revision` fijado; el repo es público (`gated: false`) |

---

## 14. Archivos previstos

**Nuevos**

- `docs/plan-catalogo-mlx.md` (este documento)
- `src-tauri/catalog/models.json`
- `src-tauri/src/mlx.rs`
- `src-tauri/src/mlx_download.rs` (si el módulo crece; si no, dentro de `mlx.rs`)
- `src/mlx/App.tsx`, `src/mlx/Sidebar.tsx`, `src/mlx/EnginePanel.tsx`
- `src/mlx/lib/api.ts`, `src/mlx/lib/adapters.ts`, `src/mlx/lib/sessions.ts`, `src/mlx/lib/engine.ts`
- `scripts/qa-mlx-client.mjs`, `scripts/fetch-uv.mjs`

**Modificados**

- `src-tauri/src/lib.rs` (registrar comandos, `RunEvent::Exit`, barrido al arrancar)
- `src-tauri/src/llama_sessions.rs` (raíz parametrizable)
- `src/lib/engine.ts`, `src/main.tsx`, `src/components/EngineSwitch.tsx`
- `package.json` (scripts `tauri-dev-mlx`, `qa-mlx-client`)
- `README.md`, `AGENTS.md`

**No se tocan:** `src/llama/` salvo lo que comparte el conmutador; el shell de Pi; `externalBin`; `resources/llama/`.

---

## 15. Verificación y QA

- **Unitarias (Rust):** estados por plataforma, `runtime.json` roto, parseo de la lista de la API de Hugging Face, barrido de huérfanos con un proceso falso.
- **Cliente (Node, sin servidor):** SSE y adaptador con fixtures grabados en M0 (`scripts/qa-mlx-client.mjs`).
- **Integración (manual con script):** arrancar el server real, `curl` a `/v1/models` y a un chat corto.
- **UI:** captura de la ventana con el procedimiento de `AGENTS.md`; las capturas de prueba se borran al terminar.
- **Procesos:** `pgrep -fl mlx_lm.server` tras cada prueba; debe quedar vacío.

---

## 16. Rollback

Todo el motor es aditivo. Si el resultado de M0 es malo, se borra la carpeta `docs/` de resultados y no se llega a tocar código. Si falla después de M3, el cuarto botón se oculta con una bandera (`VITE_ENGINE` no lo expone) y los tres motores anteriores siguen igual.

---

## 17. Trampas a tener presentes

- `std::env::consts::OS` devuelve `macos` (no `darwin`): ya nos mordió. Comparar siempre con `macos`.
- `tokio::sync::Mutex` no es reentrante (`llama_start` ya lo sufrió).
- `chat_template_kwargs` con `enable_thinking`: en llama funcionó; en MLX hay que medirlo.
- `--allowed-origins` por defecto es `*`: pasar siempre la lista explícita.
- El caché de Hugging Face es compartido con otras herramientas: no borrar snapshots que no sean nuestros sin preguntar.
- Un `mlx_lm.server` huérfano consume la memoria del modelo (~3 GB): el barrido es obligatorio.
- `localStorage` gana a `VITE_ENGINE` al probar la bandera.

---

## 18. Próximo paso

Decisiones cerradas: D1-A, D2-A, D3-A, D4 activado, D5 fuera de v1, D6-A y D7 recomendada.

**M0, M1, M2, M3 y M4 implementadas** (ver `docs/m0-mlx-resultados.md` y §11; M4 con el QA
del cliente en verde y la prueba real pendiente).

**M5 implementada** (conmutador de cuatro motores, `React.lazy`, `Ctrl+Shift+E`,
`tauri-dev-mlx`; ver §11 M5).

**Prueba real hecha (ver §11 M4):** runtime instalado, server arrancado por la app, turnos con y
sin razonamiento, `Ctrl+Shift+E` desde MLX para el server (`origen: command`). Cierre normal
verificado (origen `exit`, sin huérfanos). Pendiente: la revisión visual de anchos a 240 y 1280 px.
**M6 hecha** (verificación final, ver §11). Pendientes: decidir si RAZONAR viene activado por defecto
(D4, ver §11 M6), la captura de la ventana y el cambio entre dos modelos cuando haya un segundo modelo.
