# Auditoría Rust + Vite — 5 prioridades (2026-12-05)

Auditoría de segunda pasada sobre `main` en `28c7833` (más el WIP del working tree: `scripts/bench-chat.mjs` y cambios de docs). Objetivo: dejar por escrito, con evidencia `fichero:línea`, las cinco prioridades que salieron del análisis, cada una con su arreglo propuesto, su verificación y su esfuerzo estimado.

**Metodología** — todo lo de este documento se ejecutó o se leyó en el código; nada sale de memoria:

| Comprobación | Comando | Resultado |
|---|---|---|
| Tests Rust | `cargo test` (en `src-tauri/`) | **150/150 PASS** en 0,43 s |
| Typecheck | `npx tsc --noEmit` | limpio (exit 0) |
| Lints | `cargo clippy --all-targets` | **0 errores, 24 warnings** (lista completa en P4) |
| Dependencias | `npm audit` | **4 vulnerabilidades: 3 critical + 1 high** (detalle en P1) |
| Bundles | inspección de `dist/assets/` | index 574 KB; codeMirror 769 KB y xterm 329 KB diferidos; shells de motor 41/72/130 KB |

Nota de corrección sobre la primera pasada del análisis: el conteo «28 warnings» de clippy incluía las líneas de resumen por target (`warning: \`pi-harness\` (lib) generated N warnings`). El número real de warnings es **24**.

Las prioridades **no** duplican lo que ya tienen planes propios: la fragmentación de ficheros grandes (F19–F23 en `plan-estructura-y-optimizacion.md`), los tests de frontend (F3 en `plan-mejoras-proyecto.md`) y el tamaño del chunk index (lo decide la medición de E1). Aquí solo entran lo que no tiene dueño.

---

## Resumen

| # | Prioridad | Esfuerzo | Riesgo si se ignora |
|---|---|---|---|
| P1 | Corregir la política «`npm audit` = 0» en AGENTS.md y anotar los 4 CVEs | ~15 min | La documentación afirma algo falso; alguien «arregla» con `audit fix --force` y rompe el pin del core |
| P2 | Escribir el modelo de amenazas (cadena XSS → shell y mitigaciones) | 30–45 min | El riesgo asumido (`csp: null`) es reconstruible solo leyendo 6 ficheros; un contribuyente no lo ve |
| P3 | Dos micro-fixes de listeners (`llama/App.tsx` y `opencode/lib/pty.ts`) | ~15 min | Fuga de listener en recarga; error de terminal doble en opencode |
| P4 | Limpiar los 24 warnings de clippy + `rust-version` en Cargo.toml | 1–1,5 h | «Compila limpio» y «clippy limpio» siguen siendo cosas distintas; MSRV solo en docs |
| P5 | Medio plazo: IDs de correlación en el protocolo, `maxBytes` explícito, tope de línea del reader | ~1 día | El patrón de 7 oneshots se sigue parcheando con `any_pending()`; contrato de truncado del core |

---

## P1 — Corregir la política «`npm audit` = 0» y anotar los CVEs

### El problema

`AGENTS.md:316` (sección NOTES, «Toolchain del frontend») termina con:

> `npm audit` debe seguir en **0**.

Hoy `npm audit` da **4 vulnerabilidades (3 critical, 1 high)**, todas transitivas del core pineado `@earendil-works/pi-coding-agent@1.6.0`. La afirmación de AGENTS.md es falsa con el estado actual del árbol, y eso es peor que no tenerla: la política existe para que nadie «la arregle» a la ligera.

### Los CVEs (medido con `npm audit --json`, 2026-12-05)

| Paquete | Severidad | Advisory | Reales para esta app |
|---|---|---|---|
| `cross-spawn` (7.0.0–7.1.x) | critical | GHSA-ghv9-86vm-4v8m, GHSA-m6qr-m48x-3xhh, GHSA-w3gc-668g-rf8f | **Injercción de comandos SOLO en Windows** (batch files, comillas con backslash). La app targets son macOS y Linux: no aplicable en la práctica |
| `minimatch` (7.4.0–11.0.7) | high | GHSA-cf2h-pxjq-68xw (compile cuadrático), GHSA-c859-jr93-m5j4 (`escape()` mismatches), GHSA-hqmv-qgp3-jx75 (caché global → agotamiento de memoria) | Clase **DoS** (CPU/memoria), no RCE. En una app de escritorio local, impacto bajo |
| `@earendil-works/pi-coding-agent` / `pi-mcp` | critical (agregado) | — | Son los paquetes raíz que arrastran las dos filas anteriores |

`npm audit` solo ofrece arreglo vía `--force`, que instalaría `pi-coding-agent@1.8.0` — **fuera del rango pineado a propósito** (el repo usa versión exacta y el core se actualiza con el proceso de 6 pasos de AGENTS.md, NOTES «Actualizar el core de Pi»).

### La acción

1. **Editar `AGENTS.md:316`**: cambiar «`npm audit` debe seguir en **0**.» por algo como:

   > `npm audit` debe seguir en 0 **salvo las 4 excepciones anotadas en `docs/auditoria-rust-vite.md` P1** (transitivas del core pineado 1.6.0: `cross-spawn` —injercción solo Windows— y `minimatch` —clase DoS—). No usar `npm audit fix --force`: rompería el pin del core. Al subir el core (proceso de NOTES), volver a medir y actualizar la tabla.

2. **Añadir al proceso de actualización del core** (NOTES «Actualizar el core de Pi», paso 5) una comprobación: «`npm audit`; si sigue dando CVEs, actualizar la tabla de P1 de `docs/auditoria-rust-vite.md` o cerrarlas».

3. **No** añadir un gate duro de `npm audit` a ningún script: con dependencias transitivas de un core pineado, el gate sería rojo de forma permanente y tentaría a la gente a `--force`.

### Verificación

`npm audit` debe seguir dando exactamente esas 4 (misma tabla), y AGENTS.md ya no debe afirmar «0» sin excepción.

---

## P2 — Escribir el modelo de amenazas

### El problema

La app corre con `csp: null` (`src-tauri/tauri.conf.json`, `app.security.csp`) y, en Tauri v2, **los comandos propios (`#[tauri::command]`) no pasan por el sistema de capacidades** — `capabilities/default.json` solo acota los comandos core/plugin (`core:default`, `window: set-theme/close/destroy`). Consecuencia: toda la superficie propia (`pi_*`, `oc_*`, `llama_*`, `mlx_*`, `fs_*`, `pty_*`, `git_*`, `pi_read_attachment`, …) es invocable desde la webview sin más guardia que las que tiene cada comando.

La cadena completa es: *XSS en la webview → `invoke()` libre → `fs_write` / `pty_start` / `llama_tool_shell`*. Es un riesgo **asumido y razonable** para una app 100 % local, pero hoy está documentado de refilón (una cláusula en NOTES del PTY, otra en D-A4) y nadie lo reconstruye sin leer seis ficheros.

### Las mitigaciones que SÍ existen (verificadas en código)

| Capa | Mitigación | Evidencia |
|---|---|---|
| Render del modelo | Sin `rehype-raw`: el HTML del modelo se muestra como texto | `src/components/Markdown.tsx` |
| Bloques de código | `dangerouslySetInnerHTML` solo recibe HTML de hljs generado desde texto **escapado** | `src/components/CodeBlock.tsx`, NOTES de AGENTS |
| PTY (Pi) | `cwd` canonicalizado y **dentro** de la raíz guardada por `pi_init` | `src-tauri/src/pty.rs:131-142` |
| Shell del motor llama | `shell` **pregunta siempre** (no se recuerda), `cwd` con la misma guarda, timeout clamp 1 s–600 s, `kill_on_drop` | `src-tauri/src/llama_tools.rs:288-334` |
| Escritura de ficheros | Confinamiento al workspace (`canonicalize` + `starts_with`), tope 1 MiB, escritura atómica | `src-tauri/src/files.rs` |
| Adjuntos | Rutas del diálogo/arrastre **sin** confinar (D-A4, decisional), tope 20 MiB, en logs solo longitudes | `src-tauri/src/attachments.rs`, `docs/plan-adjuntos.md` |
| Servidores locales | llama: `127.0.0.1` + API key efímera (no expuesta por `llama_status`); opencode: `OPENCODE_PASSWORD` generado en Rust, nunca logueado; MLX: sin auth pero `--allowed-origins` explícito | `llama.rs`, `opencode.rs`, `docs/plan-catalogo-mlx.md` D7 |
| Enlaces externos | Solo `http`/`https`/`mailto`, validado en Rust | `pi_open_url` en `lib.rs` |
| Secrets en logs | `redact()` de valores ya introducidos; base64 solo como longitud | `piBridge.ts:501-503`, `attachments.rs` |

### Riesgos asumidos que el documento debe declarar explícitamente

1. **`csp: null`** — sin CSP, un XSS tendría la superficie completa de arriba. Mitigación real: el markdown escapado. Opción futura: CSP estricta en producción con excepción de dev (`connect-src 'self' http://localhost:1421 ws://localhost:1421` para el dev-server de Vite y HMR); es configurable y no toca código.
2. **Project trust `true` por defecto en el SDK** — las skills de proyecto cargan sin diálogo (diferencia de seguridad asumida, documentada en NOTES «Skills y recursos»).
3. **Las tools del agente Pi no piden permiso** (es el producto: un coding agent ejecuta `bash`/`write` por su cuenta); el permiso recordado por proyecto existe solo en el motor llama (`llama_tools.rs`).
4. **`pi_read_attachment` no confina rutas** (D-A4): las rutas vienen del diálogo nativo o del arrastre del SO.

### La acción

Crear `docs/modelo-amenazas.md` con: inventario de activos (claves en `~/.pi/agent/auth.json`, filesystem del workspace, shell, red), fronteras de confianza (webview ↔ Rust ↔ sidecar ↔ servidores locales ↔ modelo), la tabla de mitigaciones de arriba con `fichero:línea`, la tabla de riesgos asumidos, y las opciones futuras (CSP de producción). Enlazarlo desde AGENTS.md («Where to look») y desde `docs/pendientes.md`.

### Verificación

Revisión cruzada: cada afirmación del documento con su `fichero:línea` comprobable. Sin cambios de código.

---

## P3 — Dos micro-fixes de listeners del frontend

### 3a. Race de `listen()` en `src/llama/App.tsx:238-252`

El efecto se suscribe al evento `llama://log` así:

```tsx
let unlisten: (() => void) | undefined;
void listen<{ stream: string; line: string }>("llama://log", (event) => {
  setLastLog(`${event.payload.stream}: ${event.payload.line}`);
}).then((fn) => {
  unlisten = fn;          // ← si el cleanup ya corrió, esto nunca se ejecuta a tiempo
});
return () => { unlisten?.(); };
```

`listen()` es **asíncrono**: si el componente se desmonta antes de que la promesa resuelva (recarga de la webview, conmutador de motor), el cleanup hace `unlisten?.()` sobre `undefined` y la suscripción queda colgada para siempre. El propio repo ya tiene el patrón correcto en `src/hooks/useDragDropAttachments.ts:29-58` (bandera `closed` + `if (closed) fn(); else unlisten = fn;`). Arreglo, idéntico al del hook:

```tsx
let unlisten: (() => void) | undefined;
let closed = false;
void listen<{ stream: string; line: string }>("llama://log", (event) => {
  setLastLog(`${event.payload.stream}: ${event.payload.line}`);
}).then((fn) => {
  if (closed) fn();
  else unlisten = fn;
});
return () => {
  closed = true;
  unlisten?.();
};
```

Al aplicar, auditar el resto de call-sites de `listen(` con el mismo patrón (medidos): `src/llama/App.tsx:242` (el de arriba), `src/mlx/lib/engine.ts:234-236` (devuelven el `unlisten` al llamante — comprobar que quien los llama lo guarda), `src/opencode/lib/events.ts:185` (idem), `src/lib/pi.ts:98` (lo usan `App.tsx:373-534` y `725-741`, que **sí** tienen la guarda `else unlisten = fn`).

Impacto real bajo (los shells son componentes raíz y la recarga limpia todo), pero es una línea de código inconsistente dentro del propio repo y el fix cuesta 3 líneas.

### 3b. Doble listener de `error` en `src/opencode/lib/pty.ts:137-151`

El WebSocket de la terminal registra **dos** listeners de `error`:

- `pty.ts:138` — persistente: llama a `handlers.onError("conexión con el terminal perdida")`.
- `pty.ts:147-150` — dentro de la promesa de apertura: `reject(new Error("no se pudo conectar el terminal"))`.

En un fallo de **conexión** se disparan los dos: el consumidor recibe el callback `onError` *y* la promesa rechazada → mensaje de error doble o condiciones de carrera en la UI. En un error **posterior** a la apertura solo corre el de la 138 (correcto). Arreglo: no registrar el persistente hasta que la apertura resuelva, o marcar ambos con `{ once: true }` y que el de la promesa solo rechace:

```ts
await new Promise<void>((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error("tiempo de espera al conectar el terminal")), 15000);
  socket.addEventListener("open", () => {
    clearTimeout(timer);
    socket.addEventListener("error", () => handlers.onError?.("conexión con el terminal perdida"));
    resolve();
  }, { once: true });
  socket.addEventListener("error", () => {
    clearTimeout(timer);
    reject(new Error("no se pudo conectar el terminal"));
  }, { once: true });
});
```

(así el listener persistente nace solo cuando la conexión ya está establecida).

### Verificación

`npx tsc --noEmit` + `npm run build` limpios. Para 3b, prueba manual con `npm run qa-opencode` contra un `opencode serve` desechable: matar el server con la terminal abierta debe producir **un** mensaje de error, no dos.

---

## P4 — Limpiar clippy (24 warnings) y fijar `rust-version`

### Estado medido (2026-12-05, `cargo clippy --all-targets`)

**0 errores, 24 warnings**, ninguno de seguridad ni de corrección — todos de estilo/mejor idioms. Distribución: 22 en `src/`, 2 en `examples/`; por módulo: `mlx*` 14, `llama*` 7, resto 3.

| Fichero:línea | Warning (lint) |
|---|---|
| `src/lib.rs:84` | `new_without_default` — añadir `impl Default for Bridge` |
| `src/attachments.rs:266` | `manual_div_ceil` |
| `src/llama.rs:97` | `manual_range_contains` (`!(a..b).contains`) |
| `src/llama.rs:1137` | `items_after_test_module` — mover el `mod tests` al final |
| `src/llama.rs:1294` | `field_reassign_with_default` |
| `src/llama_detect.rs:106` | `needless_borrows_for_generic_args` |
| `src/llama_sessions.rs:120` | `needless_range_loop` (`slot` solo indexa `bytes`) |
| `src/llama_sessions.rs:171` | `collapsible_str_replace` |
| `src/llama_sessions.rs:252` | `type_complexity` — factor a un `type` alias |
| `src/mlx.rs:265` | `manual_unwrap_or_default` |
| `src/mlx.rs:401` | `empty_line_after_doc_comments` |
| `src/mlx.rs:1358, 1382, 1388` | `needless_borrow` ×3 |
| `src/mlx_download.rs:486, 657, 702` | `op_ref` ×3 (referencias de ambos operandos) |
| `src/mlx_install.rs:135, 144` | `unnecessary_unwrap` ×2 — `is_some()` + `unwrap()`; reescribir con `if let` |
| `src/mlx_process.rs:737` | `redundant_closure` |
| `src/opencode.rs:458` | `redundant_closure` |
| `src/pty.rs:550` | `derivable_impls` — `#[derive(Default)]` |
| `examples/mlx_install_check.rs:41`, `examples/mlx_process_check.rs:44` | `ptr_arg` ×2 (`&PathBuf` → `&Path`) |

### La acción

1. Limpiar los 24 (orden sugerido: mecánicos primero — `needless_borrow`, `ptr_arg`, `op_ref`, `redundant_closure`, `derivable_impls`, `collapsible_str_replace`, `manual_div_ceil`, `manual_range_contains`, `manual_unwrap_or_default`, `empty_line_after_doc_comments`, `new_without_default`, `field_reassign_with_default`, `needless_range_loop`, `items_after_test_module`; al final los dos `unnecessary_unwrap` de `mlx_install.rs`, que son los únicos que tocan lógica y merecen un `if let`). **Tras limpiar: `cargo clippy --all-targets -- -D warnings` debe pasar**, y ese comando pasa a ser la puerta (local o CI).
2. Añadir a `[package]` de `src-tauri/Cargo.toml`:

   ```toml
   rust-version = "1.99"
   ```

   El MSRV (1.99.1) vive hoy solo en AGENTS.md/README; con esta línea cargo lo exige al compilar. Ambas máquinas tienen rustup 1.99.1, así que no rompe nada.

### Verificación

`cargo clippy --all-targets -- -D warnings` + `cargo test` (150 siguen pasando) + `npm run build` (el frontend no se toca).

---

## P5 — Medio plazo: protocolo, contratos y guardas del reader

Tres mejoras que no son urgencias pero cierran deudas estructurales medidas en el código. Se pueden hacer en cualquier orden; 5a es la que más valor quita a las trampas documentadas.

### 5a. IDs de correlación en el protocolo del sidecar (la deuda estructural mayor)

**Situación medida**: `Bridge` (`src-tauri/src/lib.rs:62-81`) guarda **siete** `Option<oneshot>` — uno por tipo de comando (`pending_ready`, `pending_models`, `pending_model_change`, `pending_thinking`, `pending_projects`, `pending_sessions`, `pending_auth`). Las consecuencias, ya documentadas como trampas:

- Dos comandos del mismo tipo a la vez se pisan («No lances dos comandos del mismo tipo a la vez», NOTES de AGENTS).
- Un `error` del sidecar se entrega al pendiente **más antiguo** por un orden hardcoded (`take_pending`, `lib.rs:375-398`).
- Hubo que añadir `any_pending()` (`lib.rs:103-111`) como guard para que `refresh_models` no robe el oneshot de otro (D-R4): un parche sobre la causa.

**Propuesta**: el protocolo ya es JSON-lines en ambas direcciones; añadir correlación es barato:

1. Rust añade `"id": <u64 monótono>` a cada comando que espera respuesta (`init`, `list_models`, `refresh_models`, `set_model`, `get_thinking`, `set_thinking`, `list_projects`, `list_sessions`, `auth_list`).
2. El sidecar (`src/backend/piBridge.ts`) devuelve el **mismo** `id` en el evento-respuesta (`ready`, `models`, `model_changed`, …) y, en `error`, el `id` del comando que falló.
3. Rust pasa de 7 `Option` a un `HashMap<u64, oneshot::Sender<...>>`; el reader enruta por `id` (y por `type` solo para el bus `pi://event`, que no cambia para el frontend). Desaparecen `take_pending` con su ordering, `any_pending()` y la regla «uno a la vez».
4. Compatibilidad: sidecar y Rust se distribuyen **juntos** (mismo bundle), no hace negociación de versión. El QA del protocolo (`scripts/qa-bridge-refresh.mjs`) necesita conocer el `id` de las respuestas.

**Alcance estimado**: `lib.rs` + `piBridge.ts` + driver QA. Medio día con pruebas.

### 5b. `maxBytes` explícito en `executeBash` (contrato del truncado)

`handleRunCommand` (`src/backend/piBridge.ts:740-769`, el `! comando`) emite `command_done` con el `output` **sin** el `truncateResult` de 6000 chars que sí se aplica en `tool_end` y en el transcript (`piBridge.ts:226-230`). Verificado que **hoy no hay bug**: el core trunca con `truncateTail` a `DEFAULT_MAX_BYTES = 50 KB` (`node_modules/@earendil-works/pi-coding-agent/dist/core/tools/truncate.js:11` y `bash-executor.js:89-96`, y el `result.truncated` se propaga). El problema es de **propiedad del contrato**: el tope lo pone una constante del core que puede cambiar en cualquier subida de versión, y el sidecar ni lo fija ni lo comprueba.

**Acción**: pasar `maxBytes` explícito en la llamada a `session.executeBash` (confirmar la firma en `dist/*.d.ts` del SDK instalado — mismo paso 4 del proceso de actualización del core), o como mínimo añadir al checklist de actualización del core: «verificar `DEFAULT_MAX_BYTES` de `tools/truncate.js`».

### 5c. Tope de longitud de línea en el reader de Rust (+ micro-optimización del clone)

`spawn_reader` (`src-tauri/src/lib.rs:322-371`) usa `BufReader::lines()` **sin tope**: una línea gigante del sidecar se acumula entera en memoria antes de parsearse. Riesgo bajo (el proceso lo compilamos nosotros), pero las clases de bug que cierra son reales: el presupuesto D-A6 permite hasta **10 MiB de base64 en una sola línea** de `ready`; un sidecar roto o un bug futuro que duplique el presupuesto tumbaría la app con OOM en vez de con un error.

**Propuesta**:

```rust
const MAX_LINE_BYTES: u64 = 32 * 1024 * 1024; // 10 MiB de presupuesto D-A6 + margen JSON
let mut buf: Vec<u8> = Vec::new();
loop {
    buf.clear();
    let n = (&mut stdout.take(MAX_LINE_BYTES)).read_until(b'\n', &mut buf).await?;
    if !buf.ends_with(b"\n") { /* sin delimitador en 32 MiB: protocolo roto */
        // matar el child, emitir error y break
    }
    // parsear buf sin el \n
}
```

(Envolver con `.take()` acota la lectura; si llega el tope sin `\n`, es error de protocolo: matar el hijo y emitir `error`, no truncar en silencio.)

**Micro-optimización del mismo sitio**: `lib.rs:343-356` clona cada `Value` (`Ok(v.clone())`) para entregárselo al pending **y** emite el original. El clone solo hace falta cuando hay un `tx` que recibirlo (caso raro: respuestas de comandos, no eventos de streaming). Reordenar para clonar únicamente si `take_pending` devolvió `Some` evita duplicar la serialización de líneas de hasta 10 MiB.

### Verificación

5a: `cargo test` + `npm run qa-bridge-refresh` (el driver debe pasar el `id`). 5c: test con un sidecar falso (script Node que emite una línea de 40 MiB sin `\n`) — la app debe emitir error y matar el hijo, no crecer en memoria.

### Estado de P5 (aplicada el 2026-12-05)

Desviaciones respecto al plan de arriba (todas verificadas en código):

- **5a — el campo se llamó `reqId`, no `id`**: `pi_set_model` ya usaba `cmd.id` como id del **modelo**, así que reutilizar el nombre lo rompía. Implementación: Rust añade `reqId` monótono a **todos** los comandos (helpers `request_with_response` / `send_fire_and_forget`) y el sidecar lo devuelve con `reqOut()` en `ready`, `models`, `model_changed`, `thinking_state`, `projects`, `sessions`, `auth_providers` y `error`. `Bridge` pasa a `HashMap<u64, oneshot::Sender<...>>` + `next_req_id`; `take_pending` (con su ordering hardcoded), `any_pending()` y los siete `Option<oneshot>` **desaparecieron**. La guarda «un solo refresco a la vez» se mudó al sidecar (donde vive `activeRefresh`; un segundo refresco se rechaza con `error` correlacionado) — si no, un controlador huérfano podía dejar `inFlight > 0` y colgar `shutdown`. Extra: `fail_all_pending` hace que si el sidecar muere **todos** los comandos en espera fallen enseguida (antes solo se resolvía `ready` y el resto esperaba 90 s).
- **5b — no es posible por API**: verificado en el SDK 1.6.0 (`agent-session.d.ts:856`): las `options` de `executeBash` solo aceptan `excludeFromContext`, `id` y `operations`; el tope de 50 KB es interno del core (`DEFAULT_MAX_BYTES` en `dist/core/tools/truncate.js`). Fallback aplicado: comentario de contrato en `handleRunCommand` (`piBridge.ts`) + el paso 4 del checklist de actualización del core (AGENTS.md).
- **5c — implementado, y los tests cazaron un bug real**: `read_line_bounded` (función pura sobre `AsyncRead`, testeable con `tokio::io::duplex`) con `MAX_LINE_BYTES = 32 MiB`. Al romperse el protocolo: `error` correlacionado + matar el hijo **solo si el pid sigue casando** (para no matar al hijo nuevo tras un `pi_init`) + `fail_all_pending` + `bridge_exited`. El test «dos líneas en una lectura» descubrió que una `read()` puede devolver **varias líneas de golpe** (pipe con backlog) y la primera versión descartaba el sobrante: `buf` es ahora estado persistente entre llamadas.
- **Verificación ejecutada**: **155 tests Rust** (150 + 5 de `read_line_bounded`), clippy limpio con `-D warnings`, typecheck estricto de `piBridge.ts` limpio (está excluido del tsconfig; se comprueba aparte), y `qa-bridge-refresh` en **11 PASS · 0 FAIL · 1 SKIP** — con el caso **4b** (dos `list_models` concurrentes, imposible con el protocolo viejo) y el **5b** (el `error` del refresco se correlaciona al refresco y `auth_list` recibe su propia respuesta).

---

## Orden sugerido de aplicación

**P1 → P2 → P3 → P4** en una sentada (≈2 h en total, sin riesgo: docs y micro-fixes), **P5** como tarea propia cuando haya hueco (≈1 día). P1 primero porque es la más barata y la que evita el mayor daño (alguien «arreglando» el audit con `--force` y subiendo el core sin el proceso de 6 pasos).

## Qué queda deliberadamente fuera

- **Fragmentar `mlx.rs`/`llama.rs`/`lib.rs`** (1.518/1.402/1.161 líneas): ya tiene plan y fases (F19–F23, `docs/plan-estructura-y-optimizacion.md`); esta auditoría no adelanta nada de ahí.
- **Chunk index de 574 KB**: la decisión la toma la medición de E1 del mismo plan (no optimizar sin dato).
- **Tests de frontend**: F3 de `docs/plan-mejoras-proyecto.md`; el patrón QA con `--experimental-strip-types` sigue siendo la vía barata.
- **`npm audit fix --force` / subida del core a 1.8.0**: fuera de política (ver P1); si se hace, es el proceso completo de NOTES, no un `--force`.
