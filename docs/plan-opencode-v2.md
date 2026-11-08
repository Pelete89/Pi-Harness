# Plan: opencode en PI // HARNESS — lo que queda fuera de v1

**Estado:** **plan, nada implementado**. La v1 del motor opencode está cerrada (rama `opencode`, commits `6583475`…`9667ef5`).
**Fecha:** 2026-11-08
**Origen:** `docs/plan-opencode.md` (fases O0a–O7; §10 y §13–§14) y la revisión rev. 5, que dejó fuera O6 y la mayor parte de O7.
**Ámbito previsto:** `src/opencode/**` (shell nuevo, casi todo aditivo), algunos retoques en `src/components/` compartidos, `src-tauri/src/opencode.rs` y los scripts de empaquetado.

---

## 1. Qué queda y por qué

La v1 cubre el ciclo completo: arrancar el servidor, proyectos/sesiones, chat con razonamiento y herramientas, permisos, composer con steer/cola, selector de modelo gratis, export, búsqueda, tema y fuente.

Lo que falta se puede agrupar en tres bloques:

| Bloque | Qué | Por qué quedó fuera |
|---|---|---|
| **Producto** | ficha de sesión ampliada, diff/revert, skills y comandos `/`, compactación, terminal | rev. 5 recortó O7 a lo reutilizable de Pi |
| **Ecosistema** | proveedores y login (O6), worktrees, MCP, subagentes | v1 solo necesita los gratis, que no piden credenciales |
| **Entrega** | empaquetar el binario en releases, `--service` compartido, versionado | la rama no publica y el binario pesa 241 MiB |

---

## 2. Fases

Esfuerzo: S ≤ 1 día · M 2–3 · L 4–5.

**Estado a 2026-11-08** (detalle en §9–§15):

| Fase | Estado | Dónde |
|---|---|---|
| V0 QA de v1 | ✅ hecha | §9 (30 PASS automáticos + 3 en vivo) |
| V1 ficha + contexto | ✅ hecha | §10 |
| V2 diff/revert | ✅ hecha (`files:true` sin probar en repo real) | §15 |
| V3 skills y comandos `/` | ✅ hecha | §10 |
| V4 compactación | ✅ hecha | §11 |
| V5A shell `!` | ✅ hecha | §11 |
| V5B terminal PTY | ✅ hecha | §16 |
| V6 proveedores/login | ✅ hecha | §17 |
| V7 subagentes/agentes/MCP | ✅ hecha | §18 |
| V7 worktrees (reducida) | ✅ hecha | §19 |
| V8 empaquetado | ✅ hecha (binario dentro); publicación en `main` | §20 |
| Extra: formularios del agente | ✅ hecha (no estaba en el plan; bloqueaba el turno) | §13 |
| Extra: `ErrorBoundary` + corrección del % de contexto | ✅ hechas | §12, §14 |

### V0 — QA de v1 (S) · hacer antes de tocar nada

**Objetivo:** cerrar la v1 con una pasada guiada, sin añadir código.

**Guion (manual, con la app abierta)**
1. Abrir 3 sesiones distintas (una con tools, una con razonamiento, una vacía) → hilo completo y sin duplicados al reabrir.
2. Recargar el hilo con el botón `⟳` dos veces seguidas → sin mensajes duplicados.
3. Escribir un prompt y esperar; si el gateway devuelve `429`, comprobar que el error aparece en el hilo (`⚠️ …`) y que la app sigue usable.
4. `STEER` durante un turno y `COLA` durante un turno: chip «en cola», cancelar con ✕, y que el mensaje no se pierda.
5. `Esc` durante un turno → `session.execution.interrupted` y estado vuelve a reposo.
6. Cambiar de modelo (gratis) con sesión abierta → `POST …/model` 204 y el pie cambia.
7. Exportar a Markdown y JSON; buscar en el hilo (`Ctrl+F`, acentos, herramienta colapsada).
8. Permisos: crear una petición a mano (`read` de un `*.env`) con `curl` y comprobar el diálogo, los tres botones y las reglas guardadas.
9. Conmutador **`pi | opencode`** de la cabecera (antes en el menú `⋮`, ya retirado): volver y cambiar otra vez sin ciclos de `stop/start` y sin dos motores vivos.
10. Matar el servidor a mano (`kill`) → aviso de salida y «reintentar» funciona; recargar el webview no lanza un segundo servidor.

**Criterio de salida:** los 10 puntos en verde o con incidencia documentada en `docs/plan-opencode.md` §14.

**Riesgo:** la cuota gratis puede estar agotada justo cuando se prueba el envío; el punto 3 cubre ese caso como comportamiento esperado.

---

### V1 — Ficha de sesión y panel de contexto (S)

**Objetivo:** lo que en Pi es `SessionInfoPanel`, adaptado al modelo de opencode.

**UX:** botón `PanelRight` dentro del compositor (misma posición que Pi) → panel flotante a la derecha, redimensionable (`clampInfoWidth`, `pi-harness:infoWidth` ya existen y se comparten).

**Datos que puede enseñar sin endpoints nuevos**
- título, `id`, `slug`, `parentID`, directorio (`location.directory`), `projectID`;
- `time.created` / `time.updated` / `archived`;
- modelo (`provider/id`), variante («thinking») y agente;
- coste y tokens de la sesión (`session.cost`, `session.tokens`), nº de mensajes y de tools (del hilo en memoria);
- `version` del registro de sesión.

**Endpoints opcionales para enriquecer**
| Endpoint | Para qué |
|---|---|
| `GET /api/session/:id/context` | mensajes activos tras la última compactación (contexto real) |
| `GET /api/experimental/session/stats?from&to&project&tools=detail` | agregados por rango (turnos, tokens, tools con p50) |
| `GET /api/experimental/session/:id/log` | log de eventos de la sesión (depuración) |

**Cambios:** `src/opencode/SessionInfoPanel.tsx` (nuevo), `src/opencode/App.tsx` (estado y montaje), `src/opencode/Composer.tsx` (botón).

**Criterios:** el panel no estrecha el hilo (flotante), recuerda el ancho y no inventa datos (campo ausente → `—`).

**Riesgos:** `session.stats` es **experimental** y puede cambiar; usarlo solo si falla con gracia (`catch` → ocultar bloque).

---

### V2 — Diff y revert por turno (M)

**Objetivo:** ver y deshacer los cambios de archivos que hizo un turno.

**Endpoints (formas verificadas en el esquema)**
```
GET    /api/session/:id/diff?from=<userMsgID>&to=<userMsgID>&context=<n>
       → { data: FileDiff.Info[] }   // {file, patch, additions, deletions, status, more?}
POST   /api/session/:id/revert/stage  { messageID, files?: boolean }
       → { data: Session.Revert }     // {messageID, partID?, snapshot?, files?: FileDiff.Info[]}
POST   /api/session/:id/revert/commit → 204
DELETE /api/session/:id/revert        → 204
```

**UX propuesta**
- En cada turno con cambios, un chip `N archivos` sobre la primera tarjeta del turno (los turnos se localizan por `assistant.step`/mensaje de usuario).
- Clic → panel de diff: lista de archivos con `+n/−n`, `patch` en mono con color por línea.
- Acciones: `PREPARAR REVERT` (stage con `files: true` → aplica en disco) y `DESHACER PREPARACIÓN` (`DELETE`). `commit` deja el estado aplicado.
- Confirmación obligatoria antes de `stage` con `files: true`: **escribe en el proyecto**.

**Cambios:** `src/opencode/lib/diff.ts`, `src/opencode/DiffPanel.tsx`, `TurnChip` en `App`, y un renderizador de patch (sin librería nueva; `highlight.js` no aplica a diffs).

**Criterios:** un turno sin cambios no muestra chip; el panel cierra con `Esc`; tras `stage` la lista de archivos coincide con `GET …/diff`; con la sesión `busy` los botones están deshabilitados (`SessionBusyError`).

**Riesgos:** `stage` aplica cambios reales en disco; hay que probarlo **solo** en un repo de prueba (`/tmp/…`) hasta que la UI esté estable. `patch` puede ser enorme → truncar a 200 KB con aviso.

---

### V3 — Skills y comandos `/` (S–M)

**Objetivo:** descubrir y ejecutar comandos y skills del servidor.

**Endpoints**
```
GET  /api/command          → { location, data: [{name, description?}] }
GET  /api/skill            → { location, data: [{id, name, description?, autoinvoke?, path, content}] }
POST /api/session/:id/command { name, text, delivery? }  → 204
POST /api/session/:id/skill   { id, resume? }            → 204
```

**UX**
- Al escribir `/` en el compositor aparece una paleta (filtro difuso) con comandos **y** skills; `↑/↓` mueven, `Tab`/`Enter` insertan.
- Comando → `POST …/command` (no pasa por el modelo, como en el TUI).
- Skill → `POST …/skill` (inyecta el texto de la skill); el servidor emite `session.skill.activated`, que ya renderizamos como `synthetic`.

**Cambios:** `src/opencode/lib/commands.ts`, `src/opencode/CommandPalette.tsx`, integración en `Composer`.

**Criterios:** la paleta no roba el foco al escribir texto normal; `/` con sesión `busy` sigue enviando (la API admite `delivery`); una skill inexistente muestra el error del servidor.

**Riesgo:** `Skill.Info.content` puede ser grande; la paleta solo usa nombre/descripción.

---

### V4 — Compactación (S)

**Objetivo:** compactar a mano cuando el contexto se acerca al límite.

**Endpoint:** `POST /api/session/:id/compact { id?, delivery? }` → admite la petición y corre en el siguiente límite de paso (`steer` por defecto).

**UX:** botón `COMPACTAR` en el pie de la sesión, con aviso a partir del 70 % y rojo ≥ 90 % (mismo criterio que Pi). Eventos `session.compaction.started/delta/ended/failed` → aviso y refresco del hilo al terminar.

**Cambios:** `lib/sessions.ts` (`compact()`), `Composer`/pie, y manejo de `session.compaction.*` en el SSE (hoy se ignoran).

**Criterios:** tras compactar, `GET /api/session/:id/context` devuelve menos mensajes y el hilo sigue completo (la compactación no borra el historial, solo el contexto del modelo).

**Riesgo:** compactar cuesta un turno del modelo (consume cuota); el botón debe pedir confirmación.

---

### V5 — Shell del agente y terminal PTY (L)

**Objetivo:** ejecutar comandos sueltos y (opcional) una terminal embebida.

**Parte A — shell del agente (S):** `POST /api/session/:id/shell { id?, command }` + eventos `session.shell.started/ended` (ya mapeados a `UiCommandMessage`). Añadir al compositor el prefijo `!` como en Pi: no pasa por el modelo.

**Parte B — PTY (L):** la API es distinta: `GET/POST /api/pty` y un **WebSocket** en `/api/pty/:ptyID/connect` con ticket (`?ticket=` + cabecera `x-opencode-ticket: 1`). Requiere dependencia nueva (`@xterm/xterm`), un panel propio y gestionar resize/kill.

**Cambios:** `lib/shell.ts` (A); `PtyPanel.tsx` + `lib/pty.ts` (B).

**Criterios:** A — `!ls` muestra la tarjeta de comando y el `exitCode`; B — abrir/cerrar terminal no deja procesos, y el `ResizeObserver` ajusta filas/columnas.

**Riesgos:** el WebSocket desde la webview necesita `--cors`/origen permitido (ya lo está) y **un ticket por conexión**; si el servidor muere, el WS se cierra y hay que recrearlo. B se puede posponer sin afectar a A.

---

### V6 — Proveedores y login (O6) (L)

**Objetivo:** conectar proveedores de pago sin salir de la app (hoy solo gratis; la clave `opencode-go` vive en Pi).

**Endpoints**
```
GET  /api/integration                          → [{id, name, methods[], connections[]}]
POST /api/integration/:id/connect/key          { methodID?, answer: Form.Answer }
POST /api/integration/:id/connect/oauth        { methodID, answer?, label? } → Attempt
GET  /api/integration/:id/connect/oauth/:aid   → pending|complete|failed|expired
POST /api/integration/:id/connect/oauth/:aid/complete { code? }
DELETE /api/integration/:id/connect/oauth/:aid
POST /api/integration/:id/connect/command      → CommandAttempt + polling
GET  /api/credential                           ⚠️ devuelve el secreto en claro
```

**UX:** pestaña `PROVEEDORES` en el `SettingsDialog` propio (hoy solo tiene fuente): tarjetas por integración con sus métodos; formularios (`Form.Fields` → inputs); OAuth con URL, código y polling; nunca pintar credenciales (`D-O13`).

**Cambios:** `src/opencode/lib/integrations.ts`, `src/opencode/ProvidersPanel.tsx`, `src/opencode/LoginDialog.tsx`, `FormDialog.tsx`, y una pestaña en `SettingsDialog`.

**Criterios:** clave inválida no deja credencial a medias; cancelar un OAuth (`DELETE …/:attemptID`) no escribe credencial; tras conectar se recargan modelos (`GET /api/model`) y el selector muestra los de pago (el filtro por coste de v1 se convierte en un ajuste `solo gratis`, apagado por defecto).

**Riesgos:** es la fase con más incógnitas (métodos, formularios, intentos). Presupuestar margen y probar con una integración de clave (la más simple) antes de OAuth.

---

### V7 — Worktrees, MCP y subagentes (opcional, L)

- **Worktrees** (`GET/POST/DELETE /api/worktree`): espacios de trabajo aislados por rama; un selector en el sidebar y creación desde la UI.
- **MCP** (`/api/mcp/*`): gestionar servidores (añadir/editar/estado) — hoy se leen del `opencode.json` y el usuario ya tiene `engram`.
- **Subagentes**: `parentID` + sesiones hijas; hoy la lista no filtra `parentID === null`, así que las hijas aparecen mezcladas.

**Recomendación:** subagentes primero (es un `parentID` y un filtro, y ya hay `parentID` en el modelo), worktrees después, MCP al final.

---

### V8 — Empaquetado y publicación (M)

**Problema medido:** el binario de opencode pesa **241 MiB** (116 MB zstd-3, 104 MB xz-1) y el `.deb` actual son 57 MB → con `--opencode` pasaría a **~160–190 MB**.

**Opciones**
| # | Idea | Coste | Efecto |
|---|---|---|---|
| a | Publicar una sola release con el binario solo cuando opencode sea el motor por defecto | bajo | hoy no cambia nada; el día que se cambie, el paquete engorda |
| b | Dos sabores de paquete (`pi-harness` y `pi-harness+opencode`) | medio | duplica artefactos y confunde |
| c | Descargar el binario en el primer arranque | medio | rompe el uso offline y añade superficie de fallo |
| **d** | **Artefacto de prueba no publicado** (`--opencode` + `gh release upload` manual a una pre-release) | bajo | la rama no publica; sirve para probar en otras máquinas |

**Recomendación: (d) ahora y (a) cuando se decida el cambio de motor.** También hay que añadir el **SHA-256 del binario** al `fetch-opencode.mjs` en los logs del build (ya se verifica) y documentar la versión pineada (`OPENCODE_VERSION`) en el README.

**Riesgos:** firma/notarización en macOS con un binario de 241 MiB (D-M11 sigue vigente: ad hoc, sin hardened runtime); el `.AppImage` crece igual; hay que medir el arranque en frío con el binario dentro del paquete.

---

## 3. Decisiones

| ID | Decisión | Opciones | Recomendación |
|----|----------|----------|---------------|
| **D-V1** | Ficha de sesión | (a) panel flotante propio; (b) reutilizar `components/SessionInfoPanel.tsx` | **(a)**: el modelo de datos no coincide (no hay fichero JSONL) |
| **D-V2** | Vista de diff | (a) render propio en mono con colores; (b) `@pierre/diffs` (lo que usa opencode) | **(a)** para v1 del diff; (b) si se quiere paridad visual |
| **D-V3** | `revert/stage` con `files: true` | (a) directo; (b) con confirmación explícita | **(b)**: escribe en el proyecto |
| **D-V4** | Comandos vs skills en la paleta | (a) una sola paleta mezclada; (b) dos secciones | **(a)** con etiqueta `cmd`/`skill` |
| **D-V5** | Terminal | (a) `@xterm/xterm`; (b) `<pre>` con la salida de `session.shell` | **(a)** solo si se pide terminal real; (b) cubre «ejecutar y ver» |
| **D-V6** | Login de proveedores | (a) solo API key; (b) key + OAuth; (c) todo (key/oauth/command/external/env) | **(b)** primero; (c) después |
| **D-V7** | Credenciales en UI | (a) nunca; (b) con «revelar» | **(a)**: `GET /api/credential` devuelve el secreto (D-O13) |
| **D-V8** | Subagentes | (a) filtrar `parentID !== null` por defecto; (b) mostrarlos indentados | **(a)** y (b) como ajuste |
| **D-V9** | Empaquetado | (a) binario en la release; (b) sabores; (c) descarga diferida; (d) pre-release manual | **(d)** ahora → (a) al cambiar el motor por defecto |
| **D-V10** | `--service` compartido | (a) no (proceso propio); (b) sí (convive con la TUI) | **(a)** hasta que se pida compartir sesiones; (b) implica leer un password ajeno (`service.json`) |
| **D-V11** | Versionado | pin exacto `2.2.5` + verificación del adaptador al subir | **pin exacto** y checklist de eventos nuevos/renombrados (`docs/plan-opencode.md` §14) |
| **D-V12** | Migrar sesiones de Pi | (a) no; (b) export/import puntual | **(a)**; si se pide, usar `POST /api/experimental/session/import` con un mapeo explícito |

---

## 4. Orden y esfuerzo

| Orden | Fase | Esfuerzo | Depende de | Por qué |
|---|---|---|---|---|
| 1 | **V0 QA de v1** | S | — | cerrar lo hecho antes de añadir superficie |
| 2 | **V1 ficha + contexto** | S | V0 | barato, visible, y valida `context`/`stats` |
| 3 | **V3 skills y comandos** | S–M | V0 | reutiliza el compositor; muy usado en el día a día |
| 4 | **V4 compactación** | S | V1 (barra de contexto) | evita bloqueos por contexto |
| 5 | **V5A shell `!`** | S | V0 | `session.shell` ya está mapeado en el hilo |
| 6 | **V2 diff y revert** | M | V0 | la más delicada (escribe en disco); mejor con la v1 rodada |
| 7 | **V6 proveedores/login** | L | V0, V5A | desbloquea modelos de pago |
| 8 | **V5B PTY** | L | V5A | dependencia nueva y WebSocket |
| 9 | **V7 subagentes/worktrees/MCP** | L | V1 | opcional según uso |
| 10 | **V8 empaquetado** | M | — | decisión de producto, no técnica |

Total orientativo: **2–3 semanas** hasta V6 incluida; PTY y V7 aparte.

---

## 5. Verificación transversal

- `npx tsc --noEmit`, `npm run build`, `cd src-tauri && cargo check`.
- **QA repetible**: `npm run qa-opencode` (`scripts/qa-opencode.mjs`) valida la capa `src/opencode/lib/*` contra un servidor desechable: proyectos/sesiones, hilo e invariantes, streaming, export, búsqueda, modelos, cola/interrupción, permisos y los dos caminos de fallo. Necesita `QA_URL` y `QA_PASSWORD`; el resolver de `scripts/qa/resolver.mjs` imita a Vite con los imports sin extensión.
- **Nunca** probar `revert/stage` con `files: true` en un repo real hasta tener el diálogo de confirmación.
- Capturas **de ventana** por el portal de GNOME y borrarlas al terminar.
- Añadir a `docs/plan-opencode.md` §14 cualquier trampa nueva (contrato de eventos, errores del gateway).

---

## 6. Riesgos y límites que siguen ahí

1. **Cuota gratis**: anónima por IP, se agota y tarda horas en resetear; los errores 429 son esperables en pruebas de envío.
2. **API volátil**: los nombres de eventos y sus campos son el contrato real del adaptador. Subir `OPENCODE_VERSION` exige revisar `session-event.ts` del repo de opencode y probar el turno completo.
3. **Binario de 241 MiB**: cualquier decisión de publicación pasa por medir el paquete y el arranque en frío.
4. **BD compartida con la TUI**: el shell escribe en la misma base salvo `OPENCODE_DB`; un `revert` desde la app afecta a las sesiones que ve el TUI (es el mismo estado, no una copia).
5. **Rama vs `main`**: `release.sh` exige `main` limpio; mientras dure la rama, las releases de Pi no llevan nada de esto.
6. **Permisos poco frecuentes por defecto**: los agentes permiten `*`; el diálogo se probará con reglas explícitas o `read *.env`, no con `bash` normal.

---

## 7. Fuera de alcance definitivo

- Paridad visual con la app oficial de opencode (Solid + Tailwind 4).
- Pairing remoto (`/api/pair`), multi-ventana, sincronización entre máquinas, voz.
- Migración automática de sesiones de Pi → opencode.
- Sustituir el motor de Pi: la app mantiene los dos shells; el cambio de defecto es una decisión de producto posterior.

---

## 8. Anexo: endpoints por fase (contrato comprobado)

| Fase | Endpoint | Forma |
|---|---|---|
| V1 | `GET /api/session/:id/context` | `{data: PublicSessionMessage[]}` |
| V1 | `GET /api/experimental/session/stats` | `{data: SessionStats.Info}` (`activity`, `modelUsage`, `tools`) |
| V2 | `GET /api/session/:id/diff` | `{data: FileDiff.Info[]}` |
| V2 | `POST /api/session/:id/revert/stage` | `{data: Session.Revert}` |
| V3 | `GET /api/command` · `GET /api/skill` | `{location, data: […]}` |
| V3 | `POST /api/session/:id/command` · `POST …/skill` | 204 |
| V4 | `POST /api/session/:id/compact` | `{data: SessionInbox.Compaction}` |
| V5A | `POST /api/session/:id/shell` | 204 + eventos `session.shell.*` |
| V5B | `GET/POST /api/pty` · `GET /api/pty/:id/connect` | `{location, data: Pty.Info}` · WebSocket con ticket |
| V6 | `GET /api/integration` · `POST …/connect/{key,oauth,command}` | `Integration.Info`, `Integration.Attempt` |
| V7 | `GET/POST/DELETE /api/worktree` · `/api/mcp/*` | — |

---

## 9. Resultado de V0 (QA de v1, 2026-11-08)

Harness automático (`node --experimental-transform-types` + un loader mínimo para imports sin extensión) contra un `opencode serve` desechable con una **copia** de la BD real (`sqlite3` backup), más comprobaciones en vivo sobre la app.

### Automático: 26 PASS · 0 FAIL

| Bloque | Comprobado |
|---|---|
| A | proyectos (3), sesiones (9), búsqueda de sesiones, filtro `archived` |
| B | tres sesiones con mensajes (9/47/12) → `toUiMessages` sin ids duplicados, tools con `toolId`/`name`, texto siempre string, recarga **idempotente** |
| C | streaming simulado: deltas → «Hola», input parcial → objeto, `ended` cierra `streaming`, payload en `data` |
| D | export Markdown (2 983 car., con razonamiento) y JSON válido con el mismo número de mensajes |
| E | búsqueda en el hilo y búsqueda sin acentos (`nino` → `niño`) |
| F | 11 modelos gratis, crear sesión con modelo, `switchModel` (204 y sesión actualizada) |
| G | cola (2), cancelación (queda 1), interrupción |
| H | permiso real (`read` de `*.env` → `effect: ask`), pendiente, `reply reject` lo retira, reglas legibles |
| I | fallo del turno: `execution.failed` real (`provider.no-route`) → ⚠️; `step.failed` cierra el mensaje y añade aviso; **sin duplicar** si llegan los dos (4 PASS) |

### En vivo: 3 PASS

| Punto | Resultado |
|---|---|
| Un solo servidor y sin ciclos stop/start | ✅ 1 proceso `opencode … serve` hijo de la app; 1 parada en todo el log |
| Matar el servidor a mano | ✅ `[opencode] el servidor terminó (código Some(130))` (watcher → `oc://exited`), sin huérfanos ni hijos del proceso |
| Sin errores de webview en el log | ✅ ninguno (`Uncaught`/`TypeError`) |

### Incidencias encontradas y corregidas

1. **`session.step.failed` no se manejaba** (solo `execution.failed`): un fallo a mitad de stream dejaba el mensaje en `streaming` para siempre y sin aviso. Ahora cierra el mensaje y añade `⚠️`, y `execution.failed` **no duplica** el aviso si ya hay uno del mismo turno.

### Corrección de una hipótesis anterior

La prueba de turno completo **funcionó** por opencode (`26 eventos`, sin fallo): la cuota gratis estaba disponible. El `429` que medimos antes con `curl`/Node **no era la cuota agotada**, sino el filtro por cliente del gateway (documentado en `docs/plan-modelos-opencode.md` §1.2). Se ajusta esa lectura: el 429 de terceros es determinista; la cuota real solo la consume opencode y no se puede medir desde `curl`.

### Pendiente de comprobación manual (requiere clics)

1. Abrir 3 sesiones y confirmar el hilo en pantalla (los datos ya están validados).
2. `⟳` (recargar hilo) dos veces → sin duplicados visibles.
3. Chip «en cola» + ✕, y `Esc` para interrumpir.
4. Diálogo de permisos en pantalla (el flujo API está validado; falta ver el modal real).
5. Export con diálogo nativo y pegado del Markdown.
6. Conmutador de la cabecera → «Volver a Pi» y vuelta (sin ciclos).
7. Con la app en estado de error tras matar el servidor: pulsar **REINTENTAR**.

---

## 10. Estado: V1 y V3 hechas (2026-11-08)

### V1 — Ficha de sesión y contexto

- `src/opencode/SessionInfoPanel.tsx`: panel flotante a la derecha (no estrecha el hilo), redimensionable con el asa del borde izquierdo y **ancho compartido con Pi** (`pi-harness:infoWidth`). Secciones: identidad (`id` con botón de copiar, `slug`, `parentID`, `projectID`, directorio, versión), fechas, modelo/variante/contexto/salida, mensajes (operador/asistente/tools/comandos/**en contexto**) y consumo (in/out/razonamiento/caché/total/coste + barra de contexto).
- `lib/sessions.ts`: `getContext()` (`GET /api/session/:id/context`) → número de mensajes activos tras la última compactación, que se lee al abrir la sesión.
- Botón de la esquina del cuadro de prompt (mismo gesto que Pi).

### V3 — Skills y comandos `/`

- `lib/commands.ts`: `listCommands`, `listSkills`, `runCommand` (`POST …/command`), `activateSkill` (`POST /api/experimental/session/:id/skill`), `paletteItems` y `filterPalette` (sin acentos, ordena por prefijo > nombre > descripción).
- `src/opencode/CommandPalette.tsx`: lista flotante sobre el compositor con etiqueta `cmd`/`skill`, `↑`/`↓`, `Tab`/`Enter` y `Esc`.
- `Composer`: al escribir `/` se abre; elegir un **comando** deja `/nombre ` para añadir argumentos y ejecutarlo con `Enter`; elegir una **skill** la activa al momento (y si hay texto detrás, lo envía como prompt).

**Verificado** contra un servidor real con el `opencode.json` del usuario: 3 comandos (`init`, `review`, `goal`), 2 skills (`OpenCode`, `Report`), paleta unificada (5), filtros, `runCommand('init')` y `activateSkill('opencode')` → **9 PASS · 0 FAIL**. `tsc` y build limpios (shell: 66,7 kB, sigue en chunk aparte).

---

## 11. Estado: V4 (compactación) y V5A (shell `!`) hechas (2026-11-08)

### V4 — Compactación

- `lib/sessions.ts`: `compactSession()` (`POST …/compact`; `steer` por defecto en el servidor).
- `SessionInfoPanel`: botón **COMPACTAR** en «consumo» con confirmación en dos pasos (caduca a los 4 s) y aviso de que cuesta un turno; el porcentaje de contexto ya se colorea (ámbar ≥70 %, rojo ≥90 %).
- SSE: `session.compaction.started` → aviso «COMPACTANDO…»; `ended` → «COMPACTADA» + recarga del hilo y del contexto; `failed` → aviso de error.

### V5A — Shell directo `!`

- `lib/prompt.ts`: `runShell()` (`POST …/shell`).
- `adapters.ts`: `session.shell.started`/`ended` → `UiCommandMessage` en el hilo, con salida (`data.output.output`), `exitCode`, y estado según `Shell.Status` (`exited` con exit≠0, `timeout` y `killed` → `error`). El transcript de la API ya se mapeaba.
- `Composer`: un texto que empieza por `!` se ejecuta como shell y no pasa por el modelo; el placeholder y la ayuda lo mencionan.

**Verificado** contra servidor real: `!echo hola-v45 && exit 3` → eventos `started`/`ended`, tarjeta con salida y `exit 3` en estado `error`, y la misma tarjeta en el transcript; `compactSession` aceptada y `getContext` sigue respondiendo → **7 PASS · 0 FAIL**.

---

## 12. Incidencias de V4/V5A (2026-11-08)

1. **Texto del shell duplicado encima del compositor.** El servidor añade a la conversación un mensaje `synthetic` con el envoltorio `The following shell command was executed by the user: <shell …>salida</shell>` (contenido para el modelo). Se pintaba como texto del asistente. **Fix**: los `synthetic` ya no se renderizan (son instrucciones para el modelo; la salida ya está en la tarjeta del comando).
2. **Pantalla en negro al aceptar la compactación.** La recarga del hilo (que dispara `session.compaction.ended`) trae el mensaje `shell` del transcript con `output` como **objeto** `{output, cursor, size, truncated}` —no como string—, y `commandMessage` lo copiaba tal cual a `UiCommandMessage.output`. React lanza «Objects are not valid as a React child» y, al no haber límite de error, **desmonta la app entera**: ventana negra. **Fix doble**:
   - `shellOutputText()` extrae `output.output` y `truncated` del objeto (el evento en vivo sí traía string);
   - `components/ErrorBoundary.tsx` envuelve los dos shells en `main.tsx`: un error de render pinta mensaje, pila, árbol de componentes y botones «recargar»/«reintentar render» en vez de dejar la ventana en negro.
3. `compaction` del transcript se sigue ignorando (sin marcador visual): el aviso de la acción y la barra de contexto ya lo cuentan.

---

## 13. Formularios (preguntas del agente) — implementados (2026-11-08)

Incidencia reportada tras V4: al compactar, la app dejaba de responder y ponía **«Question»**. No era un cuelgue de la UI: el agente había creado un **formulario** (`form.created`) y el turno se quedó esperando una respuesta que la app no sabía pedir. Los formularios estaban planificados en O4 pero se habían quedado fuera (solo se hizo el diálogo de permisos).

- `src/opencode/lib/forms.ts`: `listSessionForms`, `replyForm`, `cancelForm`, `initialValue` y `answerComplete` (obligatorios, ocultos y `external` excluidos). Tipos de campo: `string` (con `options` → radios), `number`/`integer`, `boolean`, `multiselect`, `external` (solo abre la URL).
- `src/opencode/FormDialog.tsx`: modal `z-[85]` que **no se cierra con Esc** (hay que responder o cancelar), con posición en la cola (`1/N`), validación de obligatorios y botón «responder» deshabilitado si falta algo. Cancelar avisa al servidor (`DELETE …?message=`), así el modelo sabe que no hubo respuesta.
- `App`: cola por id (`form.created` → encolar; `form.replied`/`form.cancelled` → quitar), **resync** con `GET /api/session/:id/form` al abrir sesión y al reconectar la SSE.

**Verificado** contra servidor real: crear formulario por API (mismo camino que el tool `question`), listarlo, `answerComplete` con obligatorio vacío → false, `initialValue` por tipo, `replyForm` y `cancelForm` dejan la lista vacía → **7 PASS · 0 FAIL**.

**Para un formulario ya pendiente**: al abrir de nuevo la sesión (o recargar) aparece el diálogo.

---

## 14. El % de contexto subía al compactar — corregido (2026-11-08)

**Síntoma:** pulsar COMPACTAR hacía **crecer** la barra de contexto.

**Causa:** el porcentaje se calculaba con `session.tokens` (`input + output + caché + razonamiento`), que es el **acumulado histórico de la sesión**: solo crece, y la compactación añade un turno de resumen. No medía el contexto.

**Fix:** el contexto activo es el **tamaño del último prompt** enviado al modelo, y eso lo da `session.step.ended` en `data.tokens.input` (incluye la parte cacheada). Con eso:
- `App` guarda `contextTokens` del `step.ended` de la sesión abierta;
- al abrir sesión y al terminar una compactación se resetea y se estima desde `GET /api/session/:id/context` (`estimateTokens`, ~4 car./token);
- `SessionStats` y la ficha usan ese valor para la barra; el acumulado se sigue mostrando solo como cifras de consumo (entrada/salida/caché/total).

Con esto, tras compactar la barra **baja** (el siguiente `step.ended` trae el prompt ya reducido) y el acumulado sigue creciendo, que es lo correcto.

---

## 15. V2 — Diff y revert del turno: hecha (2026-11-08)

- `src/opencode/lib/diff.ts`: `getDiff` (`GET …/diff`), `stageRevert` (`POST …/revert/stage`, `files`), `commitRevert`, `clearRevert`, `parsePatch` (clasifica líneas `meta`/`hunk`/`add`/`del`/`ctx`), `diffTotals` y `describeDiffError` (traduce `LocationNotFoundError`).
- `src/opencode/DiffPanel.tsx`: panel de «CAMBIOS // ÚLTIMO TURNO» con lista por archivo (estado, `+n/−m`) y el `patch` coloreado en mono. Revert en **tres pasos explícitos**: `preparar revert` (confirmación de 5 s, porque **escribe en el proyecto**) → estado «preparado» con `confirmar revert` / `deshacer preparación`; el aviso de que los cambios ya están en disco es permanente mientras dure el stage.
- `App`: botón **«cambios»** en la cabecera de la sesión (abre el panel), estado del diff/stage y refresco del hilo + ficha tras confirmar.

**Desviación consciente** del plan: no hay chip por turno en el hilo; el panel muestra el **último turno** (el servidor diffea desde el mensaje de usuario más reciente). Navegar turnos queda para después.

**Verificado**: parser y totales con un patch sintético; `getDiff` contra sesiones reales (5 ok y 3 `LocationNotFoundError` de sesiones cuyo directorio ya no existe, con mensaje traducido); `stageRevert(files:false)` y `clearRevert` sobre una sesión con hilo real (sin tocar disco). **`files: true` no se ha probado todavía**: hacerlo solo en un repo de prueba (`/tmp`).

---

## 16. V5B — Terminal PTY: hecha (2026-11-08)

**Contrato comprobado** (leyendo `packages/server/src/handlers/pty.ts` y `packages/core/src/pty/protocol.ts` de la 2.2.5):

| Pieza | Detalle |
|---|---|
| `GET /api/pty` | `{location, data: Pty[]}` |
| `POST /api/pty` | `{command?, args?, cwd?, title?, env?}` → `Pty`. Sin `command` el servidor usa el **shell de login** de su config; `cwd` por defecto = location |
| `PUT /api/pty/:id` | `{title?, size:{rows,cols}}` → `Pty` |
| `DELETE /api/pty/:id` | 204 |
| `POST /api/pty/:id/connect-token` | exige la cabecera **`x-opencode-ticket: 1`** (fuerza preflight) y origen permitido → `{ticket, expires_in}` |
| `GET /api/pty/:id/connect?ticket=…&cursor=…` | **WebSocket**; el ticket **se consume** (uno por conexión) |

**Protocolo del WebSocket**: la salida son **trozos UTF-8 crudos**; además llega un **frame de control** `0x00` + JSON `{cursor}` (cursor absoluto de la reproducción, para reanudar con `?cursor=`). La entrada es texto crudo que se escribe en el PTY. El `cursor` inicial `-1` pide reproducción completa desde el principio.

**Origen**: el servidor acepta `http://tauri.localhost`, `https://tauri.localhost`, `tauri://localhost` y `http://localhost:*` (`packages/server/src/cors.ts`), o sea que el ticket se puede pedir desde la webview en dev y en producción; el `WebSocket` del navegador no puede mandar cabeceras, y no le hace falta (el ticket va en la query).

**Implementación**:
- `src/opencode/lib/pty.ts`: `listPtys`, `createPty`, `resizePty`, `removePty`, `createPtyTicket`, `openPtySocket` (pide ticket, abre WS, descarta los frames `0x00`, decodifica UTF-8 con `TextDecoder` y espera al `open` antes de devolver el `send`) y `describePtyError` (`PtyNotFoundError`/`ForbiddenError` traducidos).
- `src/opencode/PtyPanel.tsx`: cajón inferior (45 %) dentro del contenedor del chat. Crea un PTY **por apertura** con `cwd` = directorio de la sesión, monta `@xterm/xterm` 6 **con `import()` dinámico** (chunk aparte, 83 kB gzip, solo al abrir) y `@xterm/addon-fit`; `onData` del terminal → `socket.send`, salida → `term.write`. `ResizeObserver` → `fit()` + `PUT size` con antirrebote de 250 ms. **Al cerrar (o cambiar de sesión, `key={session.id}`) cierra el socket y `DELETE` del PTY**, y al desmontar por cierre de la app el servidor muere con el proceso. Botones: reiniciar (recrea) y cerrar.
- `OcClient.request` acepta `headers` (lo necesita el ticket).
- Botón **«terminal»** en la cabecera de la sesión (junto a «cambios»), resaltado mientras está abierta.

**Verificado** (servidor desechable con copia de la BD, 13 PASS): utilidades `wsUrlFor` y errores; crear PTY con `cwd` propio (`/bin/bash -l`, pid>0) y verlo en `listPtys`; ticket **sin** cabecera → 403 y **con** cabecera → ticket; conexión WS real con `echo hola$((1+1))` → `hola2` en la salida y meta frame con `cursor=0`; `PUT size`; cierre del socket y `DELETE` (después `GET` → 404 `PtyNotFoundError`).

**Cierre de la app con la terminal abierta — comprobado (2026-11-08)**: no queda nada. La webview no llega a ejecutar su limpieza (muere de golpe), pero el PTY vive dentro del `opencode serve` que la app posee y ese proceso se mata al salir (`RunEvent::Exit` → grupo de procesos), arrastrando el shell. Verificación usada:

```bash
ps -eo pid,ppid,etime,args | grep -E "[t]arget/debug/pi-harness|[b]inaries/opencode"   # vacío
ps -eo pid,ppid,etime,args | grep -E "[b]ash -l|[z]sh -l"                              # vacío
ps -eo stat,pid,ppid,args | awk '$1 ~ /^Z/'                                            # sin zombis
```

El único `opencode` vivo era el **servicio de la app de escritorio** (`~/.config/ai.opencode.desktop/cli/2.2.5-x64/opencode-cli serve --service`), ajeno a este proyecto.

**Render en WebKitGTK — confirmado por el usuario (2026-11-08)**: colores correctos y `fit()` bien tanto al abrir como al arrastrar sidebar y ficha. V5B cerrada.

---

## 17. V6 — Proveedores y login: hecha (2026-11-08)

**Contrato comprobado** contra `packages/server/src/handlers/integration.ts`, `packages/core/src/integration.ts` y un servidor desechable:

| Pieza | Detalle |
|---|---|
| `GET /api/integration` | 239 integraciones en una instalación limpia; cada una con `methods[]` (`key`/`oauth`/`command`/`external`/`env`) y `connections[]` |
| `POST …/connect/key {key, answer?, label?}` | **204** y guarda la credencial **sin validarla** (`connection.key` solo valida el formulario) |
| `POST …/connect/oauth {methodID, answer?, label?}` | devuelve `{attemptID, url, instructions?, mode, paste?}`; se consulta con `GET …/oauth/:attemptID` (`pending`/`complete`/`failed`/`expired`) |
| `DELETE …/oauth/:attemptID` | cancela y **no** escribe credencial |
| `POST …/connect/external {methodID, answer?}` | 204; delega en la credencial que ya tiene el sistema (p. ej. `gcloud`) |
| `DELETE /api/credential/:id` | 204 |
| `POST /api/experimental/generate/text {prompt, model}` | sirve de **prueba de credencial** (respuesta mínima con el modelo más barato del proveedor) |

**Trampa central**: `connect/key` **no valida nada** — una clave inválida se guarda. Para cumplir el criterio de V6, el flujo «PROBAR Y GUARDAR» hace: `connectKey` → `GET /api/provider` + `GET /api/model` → `probeModel` (el más barato del proveedor) → `generate/text` y, **si falla, borra la credencial recién creada** (`DELETE /api/credential/:id`, cuyo id sale de `connections[]`) y deja el diálogo abierto con el error del proveedor. «GUARDAR SIN PROBAR» existe para claves que no se pueden probar (sin modelos publicados).

**Seguridad**: **nunca** se llama a `GET /api/credential` (devuelve el secreto en claro en `value.key`); el estado y los ids salen de `integrations[].connections[]`. La clave tecleada vive solo en el estado del diálogo y se vacía al guardar; no se registra en consola ni se persiste.

**Implementación**: `lib/integrations.ts` (tipos `Form.Field`/`Attempt` y llamadas, más helpers `fieldVisible`/`buildAnswer`/`missingRequired`/`initialAnswer`/`probeModel`/`verifyCredential`/`describeIntegrationError`), `ProvidersPanel.tsx` (buscador sobre 239 entradas, conectadas primero, desconectar con confirmación de 5 s), `ConnectionDialog.tsx` (métodos `key`/`oauth`/`external`, formularios con `when` y `options` como chips — sin `<select>` nativo), pestaña **Proveedores** en `SettingsDialog` y ajuste **«solo gratis»** en General (`pi-harness:oc-free-only`, **apagado por defecto**; al conectarse una clave aparecen también los modelos de pago y se recargan los modelos al volver).

**Verificado** (24 PASS): helpers puros (visibilidad condicional, respuestas, obligatorios, modelo de prueba más barato, errores traducidos); contra servidor desechable: catalogo (239), `connectKey` guarda y **`verifyCredential` detecta `Invalid credential`**, deshacer deja `connections: []` y el proveedor desaparece; OAuth de `github-copilot` (device) devuelve `url` y estado `pending`, y **cancelar no escribe credencial** (el intento pasa a `IntegrationAttemptNotFoundError`). La QA de v1 sigue verde (27 PASS · 0 FAIL · 3 SKIP).

**Pendiente de probar con cuentas reales**: una clave válida de verdad (la prueba gasta una petición mínima), un OAuth completo hasta `complete`, y que los modelos de pago aparezcan en el selector tras conectar.

---

## 18. V7 — Subagentes, agentes y MCP: hecha (worktrees no) · 2026-11-08

Se hizo en el orden recomendado por el plan (subagentes → agentes → MCP) y se dejó **worktrees** fuera por riesgo/beneficio.

### Subagentes (sesiones hijas)

- `listSessions` acepta **`parentID`**: un id devuelve las hijas de esa sesión y la cadena `"null"` (literal) devuelve **solo raíces**. La lista del sidebar pasa `parentID: null`, así que las subsesiones ya **no se mezclan** con las conversaciones normales (antes salían todas).
- La **ficha de sesión** pide las hijas (`parentID: <id abierto>`) al abrir y las lista con `agente · hace cuánto`; un clic las abre.
- `createSession` acepta `parentID` (lo mismo que hace la herramienta `task` del modelo).

### Agentes

- `lib/agents.ts`: `GET /api/agent` (7 en una instalación limpia: `build`, `plan`, `general`, `explore`, `compaction`, `title`, `summary`) y `POST /api/session/:id/agent`.
- Selector **«agente:»** en el pie del sidebar (junto a modelo y thinking), solo con los elegibles: `selectableAgents` quita `hidden` y `mode: "subagent"` (quedan `build` y `plan`).
- `switchAgent` devuelve 204 y se refleja en el estado de la sesión.

### MCP

- `lib/mcp.ts` + pestaña **«mcp»** en Ajustes: lista `GET /api/mcp` con estado real (`connected`/`pending`/`failed`/`needs_auth`/`disabled`), el `error` del servidor y botón **reconectar** (`POST /api/experimental/mcp/:server/connect`) en los que fallan.
- No se edita configuración desde la app: los servidores viven en `opencode.json`. **Ojo**: un servidor con `"enabled": false` **no aparece** en `GET /api/mcp` (no llega como `disabled`), así que la lista solo muestra los activos.

### Worktrees: no

`GET/POST/DELETE /api/worktree` existe (`{projectID, from?, branch?, directory?, name?}`), pero crear/quitar worktrees desde la app implica manejar ramas, `force` y sesiones por directorio: se deja para cuando haya uso real. Queda documentado en §2 (sin marcar).

**Verificado** (11 PASS contra servidor desechable): `listAgents` (7) y `selectableAgents` (2/7); `switchAgent` deja `plan` en la sesión; `parentID:null` excluye la hija, `parentID:<id>` la devuelve y la hija lleva su `parentID`; MCP con un servidor roto (`/bin/false`) sale `failed` con el error del proceso y `reconnectMcp` responde. QA de v1: **27 PASS · 0 FAIL · 3 SKIP**.

---

## 19. V7 — Worktrees: hecha en versión reducida (2026-11-08)

**Alcance**: nombre + rama existente (sin `from` ni ruta manual), listar, abrir y borrar con confirmación. El repo principal aparece en la lista pero no se puede borrar.

**Contrato** (`lib/worktree.ts`):
- `GET /api/worktree?projectID=` → **array plano** (sin `{data}`); incluye el repo principal (`{directory}` sin `strategy`) y los creados (`{directory, strategy:"git"}`).
- `POST /api/worktree {projectID, name?, branch?}` → `{directory}`. Sin `branch` queda en **detached HEAD**; `branch` debe existir (si no: 400 `WorktreeError` con el mensaje de git).
- `DELETE /api/worktree {projectID, directory, force}` → 204; `POST /api/worktree/refresh` re-escanea.
- Ramas: `GET /api/vcs/branch?location[directory]=` → nombres.

**Trampas medidas**: (1) `forceRequired` viene **`false`** incluso cuando el borrado necesita `--force` (el mensaje de git sí lo dice), así que la UI ofrece «forzar» ante cualquier `WorktreeError`; (2) el `projectID` se crea de forma perezosa — sin sesiones en el directorio, `GET /api/project` está vacío; (3) los worktrees viven en `~/.local/share/opencode/worktree/<projectID[0:6]>/`, no junto al repo.

**UI**: botón **«RAMAS»** junto a «AÑADIR» en el sidebar → `WorktreeDialog`: lista con etiqueta `repo`/`worktree`/`abierto`, crear (nombre + ramas como chips), **abrir** (cambia el directorio de la app) y **borrar** (dos pasos; si el borrado falla, «forzar borrado» con el aviso de perder cambios). Nunca deja borrar el worktree abierto. Cuando el directorio abierto es un worktree, el sidebar muestra **«worktree de <repo> · volver»** (base persistida en `pi-harness:oc-worktree-base`).

**Verificado** (15 PASS): proyecto perezoso, ramas, lista con el repo, crear con nombre y con rama existente, rama inexistente → mensaje de git legible, borrado limpio, borrado sucio → error + `forceRequired` false, forzar, **sesión creada dentro del worktree** y preferencias/`baseName`. QA de v1: 27 PASS · 0 FAIL · 3 SKIP.

---

## 20. V8 — Empaquetado con opencode dentro: hecha (2026-11-08)

**Decisión del usuario (D-V14):** el binario de opencode va **dentro** del paquete (sin descarga en el primer arranque ni release aparte).

**Cambios**
- `bundle.externalBin` de `tauri.conf.json` y de `tauri.macos.conf.json` incluye **`binaries/node` y `binaries/opencode`** (los arrays se reemplazan, por eso se repiten completos en el conf de macOS).
- **Se eliminó `src-tauri/tauri.opencode.conf.json`** y la bandera `--opencode` deja de hacer nada (se acepta por compatibilidad y se ignora). `scripts/linux-build.sh` y `scripts/macos-build.sh` **siempre** corren `scripts/fetch-opencode.mjs` (idempotente, con SHA-256) antes de `tauri build`.
- `release.sh` no cambia: delega en los scripts por plataforma, que ya lo incluyen.

**Medido en Linux x86_64 (paquetes reales)**

| Paquete | Antes (solo Pi) | Ahora | Dentro |
|---|---|---|---|
| `.deb` | 57 MB | **172 MB** | `usr/bin/pi-harness` 17 MB · `usr/bin/opencode` **242 MB** · `usr/bin/node` 103 MB · `usr/lib/Pi Harness/sidecar` 81 MB (443 MB instalados) |
| `.AppImage` | 57 MB | **240 MB** | lo mismo, squashfs |

**Verificación end-to-end del paquete** (no solo del código):
1. `dpkg-deb -x` y `usr/bin/opencode --version` → `opencode v2.2.5`; `usr/bin/node --version` → `v22.23.4`.
2. Build con `VITE_ENGINE=opencode`, extraído y **lanzado con `HOME` temporal**: el log da `[opencode] lanzando /tmp/…/usr/bin/opencode` (resuelto **junto al ejecutable**, `EXE_DIR/opencode`, sin `OPENCODE_BIN`) y `[opencode] escuchando en http://127.0.0.1:33809`; `ps` confirma `usr/bin/opencode serve --stdio --port 0`. Después se rehizo el `.deb` **sin** `VITE_ENGINE` para dejar el artefacto con Pi por defecto (el motor se cambia desde el menú).
3. El AppImage también responde: `--appimage-extract` + `squashfs-root/usr/bin/opencode --version` → `opencode v2.2.5`.

**Publicación**: sigue sin hacerse desde esta rama (`release.sh` exige `main` limpia). Cuando la rama se integre, el `.deb`/`.dmg` crecerán a ~170/240 MB; conviene avisarlo en las notas de la release.

---

## 21. Cambio de motor: del menú a un conmutador en la cabecera (2026-11-08)

Petición del usuario antes de integrar en `main`.

- **Nuevo** `components/EngineSwitch.tsx`: control segmentado `pi | opencode` (dos botones, el activo resaltado con ámbar, `role="switch"` + `aria-checked`), con los dos deshabilitados mientras se apaga el otro motor.
- Se pinta en **los dos sidebars**, justo debajo del título `PI//HARNESS` y de su subtítulo (`CODING AGENT` / `OPENCODE`). Los sidebars reciben `engine`, `onSwitchEngine` y `switchingEngine`.
- **Retirada** la entrada del menú `⋮`: `OptionsMenu` ya no acepta `onSwitchEngine` ni `engineLabel` (y se fue el icono `Cpu`). El menú queda con búsqueda, exportar, ajustes y tema.
- Los handlers no cambian de sitio: Pi hace `pi.shutdown()` → `saveEngine("opencode")` → recarga; opencode hace `oc_stop` → `saveEngine("pi")` → recarga. El botón «volver a pi» de la pantalla de error del shell de opencode se mantiene (es otra ruta).
- El atajo de dev `Ctrl+Shift+E` sigue existiendo.

---

## 22. Integración en `main` (2026-11-08)

- `main` estaba **1 commit por delante** de `origin/main` (`27f0ad8`, planes) y contenía todo el historial de la rama → **fast-forward** de `opencode` (`8009f36`) sobre `main`, sin merge commit y sin conflictos.
- Verificado en `main`: `npx tsc --noEmit`, `npm run build` (chunk de opencode aparte, `xterm` como chunk diferido) y `cargo check`.
- Documentación al día: `README.md` (dos motores, conmutador, binarios necesarios en dev y tamaños del paquete), `AGENTS.md` (estado, `externalBin` sin conf de variante, ubicación del conmutador) y D-O16 marcada como **superada por D-V14** en `docs/plan-opencode.md`.
- **Pendiente**: publicar release (`release.sh --version X.Y.Z` en `main`), decidiendo si se avisa del salto de tamaño (57 → ~172 MB el `.deb`).

---

## 23. La app recuerda el motor con el que se cerró (2026-11-08)

**Síntoma**: siempre abría en Pi. `saveEngine()` escribía **solo** en `sessionStorage`, que la webview pierde al cerrar la app, así que la elección no sobrevivía al reinicio y se caía en `VITE_ENGINE`/`"pi"`.

**Fix**: `saveEngine()` escribe en **`localStorage` y `sessionStorage`**, y la precedencia queda: sesión (recarga inmediata) → **recordada** (entre arranques) → `VITE_ENGINE` (solo perfil nuevo) → `"pi"`. Se separó la precedencia en `resolveEngine(sources)` para poder probarla sin navegador y se eliminó `migrateStaleChoice()` (ya no hay que borrar un `pi` guardado: ahora es una elección legítima).

**Verificado** (13 PASS, Node sin navegador): precedencia (sin nada → `pi`; build `opencode` en perfil nuevo; recordada gana a build; sesión gana a recordada; valores basura ignorados), `saveEngine` escribe en los dos almacenamientos, y **simulación de reinicio** (se vacía `sessionStorage`) → `readEngine()` sigue devolviendo `opencode`; `clearEngine()` olvida los dos. Para que el módulo se pueda importar fuera de Vite, la bandera de build se lee en un `try` (`import.meta.env` no existe en Node).
