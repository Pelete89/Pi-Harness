# Plan: refresco del listado de modelos (Pi y opencode)

**Estado:** IMPLEMENTADO (fases R1, R2, R3 y R4). Este documento queda como
registro de las decisiones; la medición y las limitaciones están en §7.
**Fecha:** 2026-11-22 (implementación el mismo día)
**Origen:** revisión del código actual de los cuatro motores (los dos primeros tienen el hueco; `llama` y `mlx` ya tienen su botón REFRESCAR).
**Ámbito previsto:** `src/backend/piBridge.ts`, `src-tauri/src/lib.rs`, `src/types/pi.ts`, `src/lib/pi.ts`, `src/App.tsx`, `src/components/Sidebar.tsx`, `src/components/Dropdown.tsx`, `src/opencode/{App,Sidebar}.tsx`, `src/opencode/lib/{models,events}.ts`, `scripts/qa-opencode.mjs`. **Solo frontend + protocolo del sidecar + un comando Rust.** No se toca `src/llama/` ni `src/mlx/`.

---

## 1. Diagnóstico

Hoy la lista de modelos se **lee**, pero no se **refresca** salvo en dos momentos concretos.

### 1.1 Lo que existe ahora (medido en el código)

| Motor | Vía | Qué hace realmente | Cuándo se dispara |
|---|---|---|---|
| Pi | `list_models` (`src/backend/piBridge.ts:780`) | `session.modelRuntime.getAvailable()` → lee la **última lista conocida** de cada proveedor (`pi-ai/dist/models.js:332-347`), resuelve credenciales | `loadModels()` en `src/App.tsx:277` |
| Pi | `loadModels()` | catálogo + modelo activo | Solo en `readyAndModels()` (arranque, `pi_new_session`, `pi_open_session`, cambio de workspace) y en el callback de `useAuthFlow` |
| Pi | `runtime.refresh({providers, signal})` (`piBridge.ts:935`) | **el único refresco real del catálogo dinámico** (15 s, cancelable) | **Solo dentro de `auth_login`** (D-L13 b). No es invocable desde la UI |
| Pi | botón Recargar de `src/components/ProvidersPanel.tsx:108` | `auth.refresh()` → `pi.auth_list()`: estado de proveedores | Al abrir la pestaña y al pulsar el botón |
| opencode | `listModels()` (`src/opencode/lib/models.ts:54`) | `GET /api/model` con `location.directory` | `useEffect` de `src/opencode/App.tsx:738`, deps `client`, `phase`, `directory`, `freeOnly`, `modelsRefresh` |
| opencode | `modelsRefresh` (`App.tsx:323`) | contador que fuerza el efecto | **Solo** por `onProvidersChanged` (`App.tsx:1795`): conectar/desconectar/borrar una integración |
| opencode | botón Recargar de `src/opencode/ProvidersPanel.tsx:46` | `listIntegrations()` | Al abrir la pestaña y al pulsar el botón (no toca modelos) |

### 1.2 Consecuencias prácticas

1. **Pi:** un modelo nuevo en `models.json`, o uno que el proveedor añade a su catálogo dinámico, no aparece hasta que hay login o se reinicializa el sidecar/cambio de workspace. `getAvailable()` es una lectura de caché del runtime.
2. **opencode:** si el servidor actualiza su catálogo por otra vía (config, `opencode.json`, otro cliente), la app no se entera. El handler SSE (`App.tsx:776-950`) trata sesiones, permisos, inbox, formularios y compactación, pero **ningún evento de proveedores/modelos**, aunque `docs/plan-opencode.md` §11.1 ya los enumera (`credential.updated`, `credential.switched`, `integration.updated` → «refrescar catálogo»).
3. Los motores `llama` y `mlx` son los únicos con refresco explícito en la UI (`refreshCatalog()` + botón REFRESCAR, TTL de 24 h en `llama_detect.rs` que `force` salta). Ese es el precedente de estilo que hay que seguir.
4. El frontend de Pi **no consume** los eventos `models`/`model_changed` del bus (D-L15): esos eventos solo resuelven el `oneshot` del invoke. Esta fase no debe romper esa regla.

---

## 2. Principios

1. **Separar lectura barata de refresco caro**: `list_models` (caché del runtime) sigue siendo la vía normal; el refresco es una acción explícita del usuario o de un evento.
2. **El sidecar es la única puerta al core** en Pi: el refresco se expone como comando del protocolo, no se inventa en el frontend.
3. **Rust no hace HTTP** en opencode: la API la llama React. No añadir un comando Rust para el catálogo de opencode.
4. **Mantener el patrón de oneshot** (`pending_models`) y sus guardas (D-L14); no introducir un segundo canal para lo mismo.
5. **Sin temporizador periódico ni TTL propio** en la app: el refresco se dispara por acción o por evento, no en cada render.
6. **Compartido con los cuatro motores**: el gesto visual es el mismo botón (`RefreshCw`/`Loader2`) y las mismas reglas de deshabilitado; los shells siguen teniendo estado propio.
7. **Cero trabajo por token**: el refresco es una petición puntual; no se toca el volcado de streaming de 100 ms.

---

## 3. Decisiones

| # | Decisión | Motivo |
|---|---|---|
| **D-R1** | Nuevo comando del protocolo Pi: `refresh_models{providers?, timeoutMs?}`. **No** se añade un flag a `list_models`. | La lectura barata y el refresco caro tienen semánticas y costes distintos; mezclarlos obligaría a esperar red en cada apertura de sesión. |
| **D-R2** | `refresh_models` responde con el **mismo evento `models`** (payload `ModelsPayload`) y un campo opcional `refresh: { providers, errors, aborted, elapsedMs }`. | No hace falta un evento nuevo; `src/types/pi.ts` solo gana un campo opcional y `loadModels()` se reutiliza tal cual. |
| **D-R3** | Reutilizar `pending_models` en Rust, con la regla de **no lanzar dos comandos de catálogo a la vez**. | Un canal nuevo para lo mismo rompería `take_pending` (un `error` se entrega al comando pendiente más antiguo). |
| **D-R4** | Tope de **15 s** con `AbortSignal.timeout` (el mismo de D-L13 b) y `signal` combinada con `login.controller` si hay login en curso. | Un `refresh_models` colgado mantendría `inFlight > 0` y `maybeExit()` no llegaría a `inFlight === 0`: el sidecar no podría salir. |
| **D-R5** | Con `activeLogin` en curso se **rechaza** `refresh_models` (igual que `prompt`, `set_model`, `set_thinking`, `new_session`, `open_session`, `init`). | D-L14 sigue en pie: el runtime y el modelo se capturan al empezar. Además el `login` ya ocupa la cola de credenciales del proveedor. |
| **D-R6** | `providers` vacío = refrescar **todos los proveedores configurados**; con `providers` = solo esos. | `Models.refresh()` ya omite proveedores estáticos, desconocidos y sin credenciales (`pi-ai/dist/models.d.ts:164-168`); refrescar los 42 sería una lluvia de peticiones. |
| **D-R7** | El refresco **no cambia el modelo activo**: si el modelo actual desaparece del catálogo, se avisa y no se cambia. | `setModel` solo afecta a la sesión (D-L6 b) y el cambio de modelo con `busy` está rechazado. |
| **D-R8** | Tras un refresco se recalca el thinking (`loadThinking()`), porque los niveles admitidos dependen del modelo. | `getAvailableThinkingLevels()` es por modelo; quedarse con los niveles viejos es un bug visible. |
| **D-R9** | Botón REFRESCAR **en la fila del selector de modelo** de cada sidebar, con el estilo de `ProvidersPanel` (`RefreshCw` 12 px, `Loader2 animate-spin`, `disabled:opacity-40`), deshabilitado con `busy` o con login en curso. | Es el único sitio donde el usuario ve la lista; ya existe el precedente de `llama/EnginePanel` y `mlx/EnginePanel`. |
| **D-R10** | En opencode se consumen `credential.updated`, `credential.switched` y `integration.updated` en el SSE, con **debounce de 400 ms** (el mismo de `refreshList()` en `App.tsx:780`). | Evita N refrecos encadenados cuando se conectan varias credenciales a la vez. |
| **D-R11** | El criterio de qué evento dispara el refresco se pone en una **función pura** (`src/opencode/lib/events.ts`: `shouldRefreshModels(type)`) para poder comprobarla en QA sin app. | Los planes de la app se verifican sin modelo ni Tauri (`scripts/qa-opencode.mjs`, `scripts/qa-llama-client.mjs`). |
| **D-R12** | En Pi, el botón REFRESCAR **no** se ofrece en Ajustes → Proveedores (el botón de esa pestaña sigue siendo solo de proveedores). | Mantener dos semánticas separadas: credenciales y catálogo. |
| **D-R13** | Sin caché ni TTL en la app; el `title` del botón muestra la hora del último refresco (`hhmm`/`fullDate` de `src/utils.ts`). | La única caché real es la del runtime de `pi-ai` y la del servidor de opencode; duplicarla en `localStorage` sería otro estado. |
| **D-R14** | Los errores de refresco van al `setError()` del shell (el `ERR:` del footer), y en `Chat` además al banner de error en el hilo. | Ya existen los dos caminos (`error` en `Chat`, `ERR:` en el pie); no se inventa un aviso nuevo. |
| **D-R15** | `refresh_models` manda **`force: true`** y acota también la **lectura posterior** (`getAvailable`) a 10 s (`REFRESH_READ_TIMEOUT_MS`). | La comprobación de frescura de `pi-ai` devolvería la lista en caché sin red; y un `getAvailable()` colgado dejaría el comando sin responder. Ambos límites viven en el sidecar (`piBridge.ts`). |
| **D-R16** | El botón **no** se deshabilita con la lista vacía (`busy || refreshingModels || activeLogin`). | Con la lista vacía es cuando más hace falta refrescar; `!models.length` la dejaba inservible justo al llegar vacía. |

**Notas sobre D-R9 (implementación):** el botón lleva `disabled:opacity-40`
además de `disabled:text-zinc-700` (el estilo de `ProvidersPanel`, para que en
tema claro se vea apagado). En opencode se deshabilita con `status === "busy"`
o mientras refresca (no hay login en ese sidebar); en Pi, con `busy` o
`activeLogin` (prop nueva de `useAuthFlow`).

---

## 4. Fases

### Fase R1 — Pi: protocolo y Rust (S, la única fase que amplía el protocolo)

**Objetivo:** hacer invocado el refresco del catálogo desde la app, sin tocar el resto del flujo.

**Cambios en `src/backend/piBridge.ts`**

- Nuevo `case "refresh_models"` en el bucle de comandos:
  ```
  { "cmd": "refresh_models", "providers": ["anthropic"], "timeoutMs": 15000 }
  ```
  1. Guardas: `if (!session) throw new Error("No active session.")`; `if (activeLogin) throw` (D-R5).
  2. `const signal = AbortSignal.any([login?.controller.signal ?? AbortSignal.abort(), AbortSignal.timeout(timeoutMs ?? 15_000)])` con `timeoutMs` acotado a `1_000–30_000`.
  3. `const refreshed = await runtime.refresh({ providers: providers?.length ? providers : undefined, signal })`.
  4. Leer el catálogo **después** del refresh con `runtime.getAvailable(providerId?)` y emitir el evento `models` con el payload de siempre más `refresh` (D-R2).
  5. `refresh.errors` (Map) se serializa como `[{provider, message}]`; `refresh.aborted` se deriva de `signal.aborted`. **No rechazar** el comando si el proveedor falla: `refresh()` devuelve errores sin rechazar (D-R6).
- En la puerta de salida (`exitGate`) y en `shutdown`, abortar el `AbortController` del refresco en curso para que `maybeExit()` llegue a `inFlight === 0` (el bucle ya incrementa `inFlight`; el nuevo case no puede ser un `await` sin tope).

**Cambios en `src-tauri/src/lib.rs`**

- `#[tauri::command] async fn pi_refresh_models(bridge, providers: Option<Vec<String>>, timeout_ms: Option<u64>) -> Result<Value, String>`:
  - mismo patrón que `pi_list_models` (`:561`): `oneshot` → `g.pending_models = Some(tx)` → `send_line` → `wait_ready(rx)`;
  - registrar en stderr `[bridge] refresh_models providers=N timeout=…` y, al resolver, `[bridge] refreshed: N modelos (errores=M, aborted=…)`. **Nunca** se loguean nombres de proveedor con credencial en el log, solo longitudes y conteos.
  - **Guarda contra el robo de oneshot**: `Bridge::any_pending()` (`lib.rs`) comprueba que no haya *ninguna* respuesta del sidecar en vuelo antes de mandar `refresh_models`. El `error` del sidecar se entrega al comando pendiente más antiguo (`take_pending`), así que con un `auth_list` pendiente el rechazo le robaría el canal; ahora no se lanza. Es lo que exige el criterio de aceptación de la fase R4 (regla de `take_pending`).
  - añadir el comando a la lista de `invoke_handler` (`:1016`).
- El lector del sidecar **no cambia**: `models` ya resuelve `pending_models` con `take_pending`.

**Cambios en `src/types/pi.ts` y `src/lib/pi.ts`**

- `ModelsPayload` gana `refresh?: { providers: string[]; errors: {provider: string; message: string}[]; aborted: boolean; elapsedMs: number }` (opcional, `list_models` no la manda).
- Wrapper: `refreshModels: (providers?: string[], timeoutMs?: number) => invoke<ModelsPayload>("pi_refresh_models", { providers: providers ?? null, timeoutMs: timeoutMs ?? null })`.

**Criterios de aceptación**
- `npx tsc --noEmit` y `cargo check` limpios.
- Prueba real con `HOME` temporal y un driver Node contra `pi-bridge/piBridge.mjs`: `list_models` → `refresh_models` → `shutdown`, salida con código 0.
- Con un `activeLogin` en curso, `refresh_models` responde `error` y **no** roba el oneshot de `auth_list`.
- Con `timeoutMs: 1` y un proveedor lento, la respuesta llega con `aborted: true` en < 2 s y el sidecar sigue vivo.

**Riesgos:** el `refresh()` de un proveedor puede tardar más de 15 s (OAuth); el caso de `providers` vacío sobre 42 proveedores es la peor ruta (por eso D-R6 recomienda refresco puntual por proveedor desde la UI).

---

### Fase R2 — Pi: UI del refresco (S)

**Objetivo:** poder refrescar el catálogo a demanda, con feedback de estado.

**Cambios en `src/App.tsx`**

- `const refreshingModels = useState(false)` + `refreshModels(providers?)`:
  1. si `busy` o `auth.activeLogin` → `setError("No se puede refrescar mientras el agente trabaja o hay un login en curso.")` y salir (coherente con D-L14);
  2. `pi.refreshModels(providers)` → aplica `setModels`/`setModelKey` con el mismo código que `loadModels()` (extraer `applyModels(payload)` para no duplicar);
  3. `void loadThinking()` después (D-R8);
  4. si el modelo activo ya no está en la lista: `setError("El modelo activo ya no está en el catálogo: " + provider + "/" + id)` y **no** cambiarlo (D-R7);
  5. `setModelsAt(Date.now())` para el `title` del botón (D-R13);
  6. errores al `setError()` (D-R14), con `refresh.aborted` y `refresh.errors` mencionados si los hay.
- `readyAndModels()` sigue llamando `loadModels()` (lectura barata) y **no** `refreshModels()`.

**Cambios en `src/components/Sidebar.tsx`**

- Props nuevas: `onRefreshModels: () => void`, `refreshingModels: boolean`, `lastModelsAt?: number | null`.
- Fila del selector de modelo: envolver el `Dropdown` en un `flex items-center gap-1` y añadir el botón con las clases de `ProvidersPanel` (`shrink-0 rounded p-1 text-zinc-500 transition hover:bg-zinc-800 hover:text-amber-400 disabled:text-zinc-700`), `title="Refrescar el catálogo de modelos"`, `disabled={busy || refreshingModels || !models.length}`.
- No se toca el bocadillo del selector ni `READ_COLUMN`.

**Criterios de aceptación**
- El botón queda deshabilitado mientras `busy` y mientras hay login (con el motivo visible en el `ERR:` del footer).
- Al refrescar, la lista cambia **sin** cerrar la sesión ni perder el transcript.
- En tema claro el botón se ve (mismo patrón que `ProvidersPanel`, ya verificado).

---

### Fase R3 — opencode: refresco manual + eventos SSE (M)

**Objetivo:** que la lista de opencode se actualice por acción del usuario y por eventos del servidor.

**Cambios en `src/opencode/App.tsx`**

- Extraer el cuerpo del efecto de modelos (`:738-772`) a `loadModelsNow(signal?)`, reutilizable desde el botón y desde el SSE. El efecto queda llamando a `loadModelsNow()`.
- Añadir `shouldRefreshModels(type)` en `src/opencode/lib/events.ts` (D-R11) y, en el handler SSE (`:776-950`), llamar al `refreshModels()` debounceado (400 ms, el mismo patrón de `refreshList()` en `:780`) cuando `shouldRefreshModels(type)` es `true`:
  - `credential.updated`, `credential.switched`, `integration.updated`.
  - **No** refrescar en `server.connected` salvo la primera vez tras `onReconnect` (resync).
- Añadir el botón en `src/opencode/Sidebar.tsx` con las mismas props que en Pi (`onRefreshModels`, `refreshingModels`, `lastModelsAt`) y el mismo estilo.
- Al refrescar: respetar `freeOnly` (`visibleModels`), recalcular `defaultModel` solo si la preferencia del proyecto ya no está en la lista (no pisar `readStoredModel`).

**Criterios de aceptación**
- Conectar una credencial desde Ajustes refresca modelos (ya ocurre por `onProvidersChanged`) **y** un cambio hecho desde fuera (otro cliente o `opencode.json`) llega por SSE sin abrir Ajustes.
- El refresco no dispara más de una petición por cada ráfaga de eventos (medido con `?types` sin filtro).
- El `AbortController` del efecto se respeta: si el componente se desmonta, la petición se aborta (no escribir estado después del `aborted`, regla de `:750`).

**Riesgos y trampas**
- **El servidor cachea su catálogo.** Si `GET /api/model` devuelve la misma lista después de un cambio en `opencode.json`, el refresco desde la app es inútil: hay que medirlo antes de dar la fase por buena (`curl` antes y después de editar la config, con `XDG_CONFIG_HOME` temporal). Si resulta viejo, la fase se documenta como limitación y no se añade ninguna llamada extra.
- `GET /api/model` depende de `location.directory`: refrescar con el directorio de la sesión, no con el del sidebar (los worktrees tienen `location` distinto).

**Medido (2026-11-22, `opencode serve` con `XDG_CONFIG_HOME` temporal): el servidor
NO cachea el catálogo en el arranque.** Sin config había 12 modelos del proveedor
`opencode`; escribiendo después un `opencode.json` con un proveedor nuevo
(`qa-custom`) **sin reiniciar**, la siguiente petición ya lo listaba
(`providers: ['opencode', 'qa-custom']`), y la petición siguiente daba la misma
lista (sin degradar). El refresco desde la app es útil: no se añade ninguna
llamada extra ni se documenta como limitación. Trampa a vigilar: la app refresca
siempre con el directorio de la sesión.

---

### Fase R4 — Coherencia entre motores y QA (S) — implementada

- Los cuatro shells muestran el mismo gesto y las mismas reglas de deshabilitado. `llama` y `mlx` no se tocaron: su REFRESCAR ya existía (`llama/EnginePanel.tsx:169`, `mlx/EnginePanel.tsx:120`) y es de catálogo de modelos en disco, no de proveedores.
- `scripts/qa-opencode.mjs` añade los casos **K1–K5**: `shouldRefreshModels("integration.updated" | "credential.updated" | "credential.switched") === true`, `shouldRefreshModels("session.text.delta" | "server.connected" | "session.execution.succeeded") === false` y el debounce (ráfaga de 3 eventos → 1 petición, con planificador falso, sin temporizadores reales). Van **antes** de conectar al servidor, así que se comprueban aunque no haya `opencode serve` levantado.
- **Driver del sidecar**: `scripts/qa-bridge-refresh.mjs` (`npm run qa-bridge-refresh`), contra un `HOME` temporal y **sin red**. Comprueba: `refresh_models` sin sesión → `error`; `list_models` sin bloque `refresh`; `refresh_models` con `providers: []` → bloque completo (`providers: []`, `errors: []`, `aborted: false`, `elapsedMs`); el log del sidecar (solo conteos); proveedor desconocido ignorado (D-R6); rechazo con login en curso (D-R5) **con** `auth_list` pendiente (`auth_providers` sigue llegando); cancelación sin guardar la credencial; `shutdown` con código 0. **Resultado: 9 PASS · 0 FAIL · 1 SKIP.**
- El `error` del refresco **no** se emite cuando hay otro comando pendiente: eso lo garantiza Rust (`Bridge::any_pending()`), no el sidecar (el sidecar responde `error` siempre que la guarda salta). El driver comprueba el lado del sidecar; la regla de `take_pending` vive en `lib.rs`.
- Limitación documentada (SKIP): el tope de 15 s con proveedor lento (`aborted: true`) no se puede reproducir sin red.
- Pendiente de documentación: **hecho** — la nota corta en `AGENTS.md` (línea del protocolo con `refresh_models`, comando `qa-bridge-refresh` y el bloque de NOTES) y `README.md` (feature, tabla de protocolo).

---

## 5. Orden de implementación

1. **R1** (protocolo + Rust + tipos) → `cargo check`, driver del sidecar.
2. **R2** (UI de Pi) → `npx tsc --noEmit`, `npm run build`, una captura en cada tema.
3. **R3** (opencode) → QA de la función pura + prueba real con `opencode serve` desechable.
4. **R4** (coherencia y QA) → cerrar la tabla de estados de este plan y la línea de estado de la cabecera; actualizar `AGENTS.md` y `README.md` con una nota corta.

Al terminar cada fase se actualiza esta tabla:

| Fase | Archivos | Estado |
|---|---|---|
| R1 — protocolo y Rust | `src/backend/piBridge.ts`, `src-tauri/src/lib.rs`, `src/types/pi.ts`, `src/lib/pi.ts` | **Implementada** |
| R2 — UI de Pi | `src/App.tsx`, `src/components/Sidebar.tsx`, `src/hooks/useAuthFlow.ts` | **Implementada** |
| R3 — opencode | `src/opencode/App.tsx`, `src/opencode/Sidebar.tsx`, `src/opencode/lib/{models,events}.ts` | **Implementada** |
| R4 — coherencia y QA | `scripts/qa-opencode.mjs`, `scripts/qa-bridge-refresh.mjs`, `package.json`, `AGENTS.md`, `README.md` | **Implementada** |

---

## 6. Lo que no se toca

- `ToolStatus` del footer, el auto-scroll (`pinnedRef`), el volcado de streaming de 100 ms y la regla de `data-msg-id`.
- El patrón de oneshot por operación (`pending_models`, `pending_model_change`, `pending_thinking`, `pending_auth`) y la regla de no lanzar dos comandos del mismo tipo a la vez.
- El frontend de Pi no empieza a consumir eventos `models`/`model_changed` del bus (D-L15).
- Rust no hace HTTP en opencode; el password no se registra nunca.
- No se añaden dependencias nuevas ni tonos nuevos en `tailwind.config.js` / `index.css`.

---

## 7. Lo medido al implementar (2026-11-22)

| Qué se comprobó | Resultado |
|---|---|
| `npx tsc --noEmit` y `cargo check` (R1/R2/R3) | limpios |
| Driver del sidecar (`npm run qa-bridge-refresh`) | **9 PASS · 0 FAIL · 1 SKIP** (con `HOME` temporal y sin red) |
| QA opencode (`npm run qa-opencode`, casos K1–K5) | **5 PASS · 0 FAIL** (sin servidor) |
| El servidor de opencode **no** cachea el catálogo | medido con `XDG_CONFIG_HOME` temporal: tras escribir un `opencode.json` con proveedor nuevo **sin reiniciar**, el proveedor aparece ya en el siguiente `GET /api/model` |
| Robo de oneshot en Rust | evitado con `Bridge::any_pending()`: `refresh_models` no se lanza si hay otra respuesta del sidecar en vuelo |

**Limitaciones y pendientes**

1. **No se pudo medir el tope de 15 s** (`aborted: true`) con proveedor lento: hace falta red real (SKIP en el driver). La guarda existe (`AbortSignal.timeout` acotado a 1–30 s) y se aborta también en `shutdown` y en el cierre de stdin.
2. ~~**Sin refresco por proveedor desde la UI**~~ — **cerrado (F7, 2026-12-11)**: el botón REFRESCAR de Pi es ahora un menú (`src/components/RefreshModelsMenu.tsx`) con «Todos los proveedores» + los proveedores del catálogo actual (`ModelInfo.provider`); elegir uno manda `refresh_models` con `providers: [id]` (D-R6). Opencode sin cambio (su `GET /api/model` no filtra por proveedor server-side).
3. ~~**No se añadió el selector de proveedor en el botón**~~ — **cerrado (F7)**: `refresh_models` ya se invoca con `providers` desde la UI.
4. La captura en tema claro/oscuro de R2 (criterio de aceptación) no se hizo: se verificará al usar el botón en la app.
5. El refresco **no** se lanza al cambiar de motor ni al reabrir la app: es una acción explícita (D-R13, sin caché ni TTL), salvo los eventos de opencode (D-R10) y la resincronización.