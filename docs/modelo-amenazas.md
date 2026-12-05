# Modelo de amenazas — Pi Harness

**Fecha:** 2026-12-05 (prioridad P2 de `docs/auditoria-rust-vite.md`; formaliza la deuda **DU2** de `docs/pendientes.md`).
**Propósito:** que cualquier contribuyente vea de un vistazo **qué se protege, desde dónde se puede atacar y qué defensas existen hoy**, sin tener que reconstruirlo leyendo seis ficheros. Todas las afirmaciones llevan `fichero:línea` verificado el 2026-12-05; §8 dice cómo re-verificarlas.

## 1. Postura en una frase

App de escritorio **100 % local** (sin backend propio, sin contenido remoto): la frontera que importa es **la webview** — todo lo que el modelo o un Markdown malicioso puedan inyectar ahí tiene, en el peor caso, acceso a la superficie de comandos Rust (`fs_*`, `pty_*`, `llama_tool_shell`, …). Las defensas son **de contenido** (markdown escapado), **no de red** (`csp: null` a propósito) y **por comando** (confinamiento de rutas, confirmaciones y topes).

## 2. Activos

| Activo | Dónde | Quién más puede tocarlo |
|---|---|---|
| Credenciales de proveedores (API keys, OAuth) | `~/.pi/agent/auth.json` (bloqueo entre procesos) | el propio usuario; cualquier proceso local con su HOME |
| Filesystem del workspace | el directorio del proyecto abierto | el agente (es su producto), la app vía `fs_*` |
| Shell | `pty_start` (Pi), `llama_tool_shell` (llama), `! comando` (UI) | el usuario (por diseño) y el modelo (ver §6.3) |
| Servidores locales | llama (`127.0.0.1` + API key), opencode (`OPENCODE_PASSWORD`), MLX (sin auth) | otros procesos locales (ver §6.5) |
| Sesiones/historial | `~/.pi/agent/sessions/`, data dir de llama/MLX | el usuario |
| El base64 de los adjuntos | memoria del sidecar/webview, **nunca en disco ni en logs** | — |

## 3. Fronteras de confianza

```
[modelo remoto] ──texto/tools──▶ [sidecar Node piBridge] ──JSON/stdio──▶ [Rust (Tauri)]
                                        │                                     │
                                   stdout JSON                      comandos #[tauri::command]
                                        ▼                                     ▼
                                  [webview React] ◀──── invoke / eventos ────┘
                                        │
                          [servidores locales: llama/opencode/MLX en 127.0.0.1]
```

- **Modelo → sidecar**: contenido no confiable (puede traer HTML, prompt-injection vía ficheros leídos, resultados de tools).
- **Sidecar → Rust/webview**: protocolo propio; stdout del sidecar es solo JSON del protocolo (`piBridge.ts:11-12`).
- **Webview → Rust**: **cualquier código que corra en la webview puede invocar cualquier comando propio** (Tauri v2 no gatea los `#[tauri::command]` de la app con capacidades; `capabilities/default.json` solo acota core/plugin).
- **Rust → procesos hijo**: cada uno con su grupo, su parada ordenada y su barrido de huérfanos.

## 4. La cadena que importa: XSS → shell

Con `"csp": null` (`src-tauri/tauri.conf.json`, `app.security.csp`) y sin gate de capacidades sobre los comandos propios, un script inyectado en la webview podría llamar a `fs_write`, `pty_start` o `llama_tool_shell` sin más guardia que las de cada comando. **Por eso la defensa principal no es la CSP sino que no exista inyección**: el HTML del modelo nunca se interpreta (§5, filas 1-2). Es un riesgo **asumido y consciente**; la opción futura de CSP de producción está en §7.

## 5. Mitigaciones existentes (verificadas 2026-12-05)

| # | Capa | Mitigación | Evidencia |
|---|---|---|---|
| 1 | Render del modelo | Sin `rehype-raw`: el HTML del modelo se muestra como texto | `src/components/Markdown.tsx:4,48` |
| 2 | Bloques de código | El único `dangerouslySetInnerHTML` recibe el HTML que genera `hljs.highlight` desde el texto del bloque; el HTML del modelo no llega ahí | `src/components/CodeBlock.tsx:72,134` |
| 3 | PTY (Pi) | `cwd` canonicalizado y **dentro** de la raíz que fija `pi_init`; `SIGHUP`→`SIGKILL` al grupo | `src-tauri/src/pty.rs:131-142`, raíz en `src-tauri/src/lib.rs:417` |
| 4 | Shell del motor llama | `shell` **pregunta siempre** (no se recuerda), `cwd` con la misma guarda, timeout clamp 1 s–600 s, `kill_on_drop` | `src-tauri/src/llama_tools.rs:44,288-334` |
| 5 | Escritura de ficheros | Confinamiento al workspace (`canonicalize` + `starts_with`), tope 1 MiB, escritura atómica (temporal + `rename`) | `src-tauri/src/files.rs:25,255-286` |
| 6 | Adjuntos | Tope 20 MiB por adjunto y 1 MiB devuelto como texto; en logs solo **longitudes**, nunca bytes ni base64 | `src-tauri/src/attachments.rs:30,33` |
| 7 | Secretos en el sidecar | `redact()` sustituye valores ya introducidos en errores; el prompt solo logea conteos | `src/backend/piBridge.ts:501-503,726` |
| 8 | Servidor llama | Bind `127.0.0.1`, puerto aleatorio, API key efímera generada en Rust; `llama_status` **no** la expone | `src-tauri/src/llama.rs:227,248-252` |
| 9 | Servidor opencode | `OPENCODE_PASSWORD` generado en Rust, devuelto por invoke y **nunca registrado** | `src-tauri/src/opencode.rs:6-19,112` |
| 10 | Servidor MLX | `127.0.0.1` + puerto aleatorio + `--allowed-origins` **explícito** (el default del server es `*`) | `src-tauri/src/mlx_process.rs:7,42-43,93-113` |
| 11 | Enlaces externos | Solo `http`/`https`/`mailto`, validado en Rust antes de abrir | `src-tauri/src/lib.rs:1004-1015` |
| 12 | Payloads gigantes | Presupuesto de 10 MiB de base64 por `ready` (lo que pasa se marca `skipped`) | `src/backend/piBridge.ts:237` |
| 13 | Capacidades | La ventana `main` solo tiene `core:default` + `window: set-theme/close/destroy` | `src-tauri/capabilities/default.json` |

## 6. Riesgos asumidos (con su disparador de revisión)

1. **`csp: null`** — sin CSP, la cadena de §4 depende solo de que nunca entre inyección. *Disparador*: activar CSP de producción (§7) o cualquier cambio en el pipeline markdown/hljs.
2. **Project trust `true` por defecto en el SDK** — las skills de `<proyecto>/.pi/skills` y `.agents/skills` cargan **sin diálogo** (el CLI de Pi sí pregunta). Clonar un repo con skills hostiles y abrirlo con la app ya las carga. *Disparador*: que el core expose el trust como opción configurable.
3. **Las tools del agente Pi no piden permiso** (`bash`/`write` del core): es el producto (un coding agent ejecuta), pero significa que un prompt-injection en un fichero leído puede terminar en ejecución. El permiso recordado por proyecto existe **solo** en el motor llama (`llama_tools.rs`). *Disparador*: nunca (decisión de producto), pero se documenta para que no se confunda con un bug.
4. **`! comando` de la UI ejecuta shell sin confirmación** — acción del operador, igual que en un CLI; no pasa por el modelo. *Disparador*: ninguno.
5. **`pi_read_attachment` no confina rutas** (D-A4 de `plan-adjuntos.md`): las rutas vienen del diálogo nativo o del arrastre del SO, que son el usuario eligiendo. *Disparador*: algún día adjuntos por otras vías (p. ej. portapapeles, F14).
6. **MLX sin autenticación** — `mlx_lm.server` no tiene auth; la protección es `127.0.0.1` + orígenes explícitos. Otro proceso local could consultar el server. *Disparador*: compartir la máquina con usuarios no confiables.
7. **Dependencias con CVEs conocido** — 4 vulnerabilidades transitivas del core pineado (P1 de la auditoría): `cross-spawn` (injercción **solo Windows**, no aplicable a estos targets) y `minimatch` (clase DoS). *Disparador*: subida del core a 1.8.0 (proceso de 6 pasos de AGENTS.md, que ahora incluye volver a medir `npm audit`).

## 7. Opciones futuras (no decididas)

1. **CSP estricta en producción** (sin tocar código): en `tauri.conf.json`, `app.security.csp` con `default-src 'self'`, `script-src 'self'` (los chunks lazy son mismos-origen), más los orígenes que exija el IPC de Tauri v2 y `img-src 'self' data:` (los adjuntos inline). **Ojo con dev**: el dev-server de Vite necesita `connect-src`/`WebSocket` a `http://localhost:1421`; la CSP de producción no debe aplicar en dev (config por plataforma o prueba manual con `tauri build` + `tauri dev`).
2. **Inventario de la superficie `invoke()`**: los comandos propios son ~60 repartidos en 8 módulos; un listados generado (p. ej. un test Rust que reflexione sobre los `#[tauri::command]` registrados en `lib.rs`) haría visible cualquier comando nuevo que se olvide auditar.
3. **Tope de línea del reader** (P5c de la auditoría): no es una amenaza activa (el proceso lo compilamos nosotros), pero cierra la clase «sidecar roto → OOM de la app». — **Aplicado el 2026-12-05**: `read_line_bounded` en `src-tauri/src/lib.rs`, tope de 32 MiB y 5 tests unitarios con `duplex`.

## 8. Cómo re-verificar este documento

```bash
grep -n "rehype-raw" src/components/Markdown.tsx          # fila 1: solo el comentario
grep -n "dangerouslySetInnerHTML" src/components/CodeBlock.tsx  # fila 2
grep -n "starts_with" src-tauri/src/pty.rs src-tauri/src/files.rs src-tauri/src/llama_tools.rs  # filas 3-5
grep -n "MAX_ATTACHMENT_BYTES\|MAX_TEXT_RETURN" src-tauri/src/attachments.rs  # fila 6
grep -n "127.0.0.1\|api-key\|OPENCODE_PASSWORD\|allowed-origins" src-tauri/src/{llama,opencode,mlx_process}.rs  # filas 8-10
grep -n "mailto" src-tauri/src/lib.rs                     # fila 11
npm audit                                                  # riesgo 6.7: debe dar las mismas 4
```

Si una fila deja de cuadrar, **actualizar la tabla y la fecha**, no borrar la fila: el documento es el registro de qué se verificó y cuándo.
