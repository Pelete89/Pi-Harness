# Plan — Terminal PTY y «cambios» para el motor de **Pi**

**Estado:** propuesta (rev. 1, 2026-11-08). No implementado.
**Objetivo:** que el motor de Pi tenga las dos cosas que ya tiene el de opencode:
una **terminal integrada** y un panel de **«cambios»** (diff) del proyecto.

Documentos relacionados: `docs/plan-opencode.md` (§3 motor, trampas), `docs/plan-opencode-v2.md`
(§16 terminal de opencode, §19 worktrees), `AGENTS.md` (arquitectura y trampas vigentes).

---

## 1. Objetivo y no-objetivos

**Sí**

1. **Terminal de verdad** (PTY) en el motor de Pi, con el mismo panel que ya se usa en opencode
   (`xterm` + `fit`), abierta desde el compositor y con el `cwd` del workspace abierto.
2. **Panel de cambios** del proyecto en Pi: estado del repo git y el diff del working tree.
3. **Un solo componente de terminal y uno de diff** para los dos motores (sin duplicar `xterm`
   ni el render del patch).

**No** (a propósito)

- **Diff por turno en Pi**: el core de Pi **no guarda snapshots** por turno (opencode sí). El panel
  de Pi muestra el **estado actual del repo**, no «lo que hizo este turno». Hacerlo por turno
  exigiría snapshots propios (copiar el árbol o un repo espejo) — fuera de alcance.
- **Revert/descartar cambios en Pi**: `git checkout --` borra trabajo del usuario. La v1 es de
  **solo lectura**; si se añade después, con doble confirmación y por archivo.
- **Varias terminales** a la vez, ni persistir la terminal al cambiar de motor (se para).
- **Windows**: PTY con `libc` es POSIX (Linux/macOS, que son las dos plataformas soportadas).

---

## 2. Estado de partida (comprobado)

| Pieza | Dónde | Qué hay |
|---|---|---|
| Terminal de opencode | `src/opencode/PtyPanel.tsx` (236 líneas) | xterm 6 + `addon-fit` cargados con `import()` dinámico; `ResizeObserver` → `fit()` + `PUT size` con antirrebote; cierra socket y **borra el PTY** al desmontar |
| Cliente del PTY de opencode | `src/opencode/lib/pty.ts` | ticket (`x-opencode-ticket: 1`) + WebSocket; frames de control `0x00`+JSON |
| Panel de diff de opencode | `src/opencode/DiffPanel.tsx` (206 líneas) | archivos con `+n/−m`, patch coloreado (`parsePatch`), revert en tres pasos (solo opencode) |
| Puente Rust de Pi | `src-tauri/src/lib.rs` (937 líneas) | `Bridge` con un `oneshot` por operación; el lector re-emite cada línea JSON del sidecar como `pi://event`; `RunEvent::Exit` para el sidecar y el servidor de opencode |
| Sidecar de Pi | `src/backend/piBridge.ts` (1066 líneas) | comandos por `switch` (`init`, `prompt`, `list_sessions`, `auth_*`, …); **no** importa `node:child_process` todavía |
| Dependencias | `src-tauri/Cargo.toml` | `tokio` (io-util, macros, process, rt, sync, time); **`libc` ya presente** en `[target.'cfg(unix)'.dependencies]` |
| JS | `package.json` | `@xterm/xterm` 6 y `@xterm/addon-fit` 0.11 ya instalados (V5B) |

**Conclusión**: no hacen falta dependencias nuevas ni en Rust ni en JS.

---

## 3. Decisiones

### Fase 1 — terminal

- **D-T1 · PTY en Rust con `openpty` de `libc`.** Descartado hacerlo en el sidecar Node:
  - `node-pty` es un módulo nativo (compilación por plataforma + staging en el bundle).
  - El truco de `script` (util-linux) **no permite redimensionar** (el tamaño se fija al arrancar
    y nuestro `stdin` es un pipe) y los flags de BSD `script` en macOS son distintos.
  - `openpty` + `ioctl(TIOCSWINSZ)` da **resize real**, `exit code` y el **mismo código** en Linux y
    macOS, sin añadir crates (ya está `libc`).
- **D-T2 · Un PTY por aplicación**, propiedad de Tauri (`PtyState`), no del motor. La terminal es
  «del proyecto»: `cwd` = workspace abierto. `pty_start` **para** cualquier PTY previo (idempotente).
  Al cambiar de motor, el shell de Pi la para antes de recargar (`pty_stop`), y al salir de la app
  se para en `RunEvent::Exit`.
- **D-T3 · Protocolo de comandos/eventos** (Tauri, no sidecar):
  `pty_start{cwd, cols, rows}` → `{pid, shell, cwd}` · `pty_write{data}` · `pty_resize{cols, rows}` ·
  `pty_stop` (sin payload) · eventos `pty://data{data}` y `pty://exit{code}`.
- **D-T4 · Grupo de procesos propio**: en el hijo, `setsid()` antes de `exec`, y `pty_stop` hace
  `killpg(SIGHUP)` → 300 ms → `killpg(SIGKILL)`, como el `stop` de opencode. Así no sobreviven
  nietos (un `npm run dev` dentro de la terminal).
- **D-T5 · Lector en hilo `std::thread`** con `read` bloqueante sobre el maestro (no tokio: el fd
  del PTY no es trivial de integrar en el reactor, y un hilo por terminal es barato). Se emite
  `pty://data` con **UTF-8 válido**: se acumula en un `Vec<u8>` y se corta en la última frontera
  válida (`std::str::from_utf8`), guardando la cola incompleta para la siguiente lectura (si no, un
  carácter multibyte partido entre dos `read` sale como `�`). Lotes de 8 KiB; `EIO` al cerrar el
  esclavo se trata como EOF.
- **D-T6 · Componente compartido** `src/components/TerminalPanel.tsx` con una **transport**
  abstracta; los dos motores solo aportan el adaptador:

  ```ts
  export interface TerminalTransport {
    write(data: string): void;
    resize(cols: number, rows: number): void;
    close(): void;
  }
  export interface TerminalHandlers {
    onData(chunk: string): void;
    onExit?(code: number | null): void;
  }
  // props: open, onClose, title, subtitle, connect(handlers, size), restartKey
  ```

  - Pi: `src/lib/terminalTransport.ts` sobre `invoke`/`listen` (`pty_*`, `pty://*`).
  - opencode: `src/opencode/lib/terminalTransport.ts` sobre el cliente actual
    (`createPty`/`openPtySocket`/`resizePty`/`removePty`), misma semántica.
  - `xterm` sigue cargándose con `import()` **dentro del panel**, así que el chunk de Pi no crece
    (~1 kB de adaptador); en opencode el comportamiento es el de hoy.
- **D-T7 · Botón y sitio**: Pi no tiene cabecera de sesión, así que el botón
  (`TerminalSquare`, «terminal») va **en el compositor**, a la izquierda del botón de la ficha
  (`PanelRight`). El cajón se monta dentro del contenedor `relative` del **chat** (el que está
  dentro del `paddingLeft` del sidebar), no en el contenedor exterior: si no, se metería debajo del
  sidebar.
- **D-T8 · Tema**: la paleta del terminal lee `document.documentElement.dataset.theme` al abrir
  (oscura/clara), igual que en opencode.

### Fase 2 — cambios

- **D-T9 · El diff es de git, no por turno** (ver §1). Fuente: el **working tree** del workspace.
- **D-T10 · Lo calcula el sidecar de Pi** (Node), no Rust: así el binario no gana dependencias y el
  parseo de `git` vive en TS, que es más fácil de probar. Comandos nuevos:
  - `git_status{workspace}` → `{ok, repo: bool, branch?, files: [{path, status, staged}], error?}`
  - `git_diff{workspace}` → `{ok, patch, files: [{path, additions, deletions, status}], truncated, error?}`
- **D-T11 · `git` con argumentos seguros**: `execFile` (sin shell), `-C <workspace>`,
  `--no-color --no-ext-diff --no-textconv`, `-z` para `status`, `core.quotePath=false`.
  `maxBuffer` 8 MB y **recorte** del patch a 400 KB (`truncated: true`).
- **D-T12 · v1 muestra solo archivos rastreados** (`git diff HEAD`, que incluye staged + unstaged
  respecto a HEAD); los **no rastreados** se listan con estado `nuevo` pero **sin contenido**
  (evita montar diffs sintéticos con `--no-index`). Los binarios se marcan `binario`.
- **D-T13 · Sin revert en Pi** (solo lectura). El panel compartido acepta `actions` opcionales; opencode
  sigue pasando su revert y Pi no pasa nada.
- **D-T14 · Panel compartido** `src/components/DiffPanel.tsx`: se extrae del de opencode con props
  genéricas (`title`, `files`, `loading`, `error`, `totals`, `actions?`). El de opencode pasa a ser un
  envoltorio que le inyecta el revert (no se toca su lógica ni sus textos).
- **D-T15 · Puente Rust**: `pi_git_status(workspace)` y `pi_git_diff(workspace)` con un `oneshot`
  por comando (`pending_git`), resuelto por los eventos `git_status`/`git_diff`, siguiendo el patrón
  de `pi_list_models`. **No lanzar dos a la vez** (el canal se sobrescribe), igual que el resto.

---

## 4. Fase 1 — Terminal PTY (detalle)

### 4.1 Rust: `src-tauri/src/pty.rs` (nuevo, ~180 líneas)

```
PtyState(pub Arc<Mutex<Option<Pty>>>)          // manage() en el Builder
struct Pty { master: RawFd, pid: i32, reader: JoinHandle<()>, winsize: Winsize }

#[tauri::command] pty_start(app, state, cwd, cols, rows) -> Result<Value, String>
#[tauri::command] pty_write(state, data) -> Result<(), String>
#[tauri::command] pty_resize(state, cols, rows) -> Result<(), String>
#[tauri::command] pty_stop(state) -> Result<(), String>
```

**`pty_start`**

1. `stop()` previo si había uno (idempotente).
2. Validar `cwd` (`is_dir`) y resolver el shell: `$SHELL` o `/bin/sh`; args `["-l"]`.
3. `openpty(&mut master, &mut slave, null, null, &winsize)`.
4. `fork()`:
   - **hijo**: `setsid()`, `dup2(slave → 0,1,2)`, cerrar fds heredados, `chdir(cwd)`,
     `execvp(shell, ["-l"])`; si falla, `_exit(127)`. **Solo llamadas async-signal-safe** (los
     `CString` se preparan antes del `fork`).
   - **padre**: cerrar `slave`, guardar `master` + `pid`, lanzar el hilo lector.
5. Devolver `{pid, shell, cwd}`.

**Lector** (hilo): `read(master, buf[8192])`; `0`/`EIO` → EOF; acumular en `pending` y emitir solo
UTF-8 completo; al terminar: `waitpid(pid)` → `pty://exit{code}` y limpiar el estado.

**`pty_stop`**: sacar el `Pty` del estado (no retener el mutex durante el `wait`),
`killpg(pid, SIGHUP)`, esperar hasta 300 ms, `killpg(pid, SIGKILL)`, `close(master)`, `join` del hilo.

**`RunEvent::Exit`**: `pty_stop` antes de parar los sidecars.

### 4.2 Frontend

| Fichero | Cambio |
|---|---|
| `src/components/TerminalPanel.tsx` **(nuevo)** | Se extrae de `PtyPanel.tsx`: xterm dinámico, `fit`, `ResizeObserver` con antirrebote 250 ms, botones reiniciar/cerrar, piezas de estado. Props de §3 D-T6 |
| `src/opencode/lib/terminalTransport.ts` **(nuevo)** | Adaptador WS: `connect` crea PTY + socket y devuelve `{write, resize, close}` |
| `src/opencode/PtyPanel.tsx` | Se queda como envoltorio de 20 líneas con el transporte de opencode (y su `key` por sesión) |
| `src/lib/terminalTransport.ts` **(nuevo)** | Adaptador Tauri: `invoke("pty_start")`, `listen("pty://data"/"pty://exit")`, `pty_write`/`pty_resize`/`pty_stop` |
| `src-tauri/src/lib.rs` | `mod pty;` + `.manage(pty::PtyState::default())` + 4 comandos en `invoke_handler` + `pty_stop` en `Exit` |
| `src/App.tsx` | Estado `terminalOpen`; botón «terminal» en el compositor; `<TerminalPanel>` dentro del `relative` del chat; `pty_stop` en `switchToOpenCode`; cerrar al cambiar de workspace |

### 4.3 Trampas (y cómo se evitan)

1. **`fork` en un proceso con hilos** (Tauri tiene varios): entre `fork` y `exec` solo valen
   llamadas async-signal-safe. Nada de `format!`/`println!` en el hijo.
2. **Zombis**: siempre `waitpid` (en el lector al cerrar y en `stop`).
3. **`EIO` al cerrar el esclavo** es normal en Linux → EOF, no error.
4. **No retener el mutex del estado** mientras se hace `wait` ni durante el `read`.
5. **UTF-8 partido** entre lecturas → cola incompleta (§D-T5). Afecta a acentos y a `tree`/`htop`.
6. **Salida muy hablada** (`yes`, `find /`): lotes de 8 KiB y, si se nota, coalescer 12–16 ms antes
   de emitir. El frontend escribe directo a xterm (no pasa por estado de React).
7. **Nietos**: `setsid` en el hijo + `killpg` (un `npm run dev` dentro de la terminal no debe quedar
   vivo). Verificación explícita con `ps`.
8. **`PR_SET_PDEATHSIG`** (Linux) en el hijo para que muera si la app muere de golpe; en macOS no
   existe: queda el `Exit` + `killpg` (documentar el límite).
9. **macOS**: `libc::openpty` existe, pero es la única pieza que no se puede probar en Linux.
   *Fallback* si el binding falla: `posix_openpt` + `grantpt` + `unlockpt` + `ptsname_r`.
10. **`cwd` inexistente** → error claro antes de `fork` (no un shell en `/`).
11. **Cambio de motor**: si no se para, el PTY queda sin nadie que lea → `pty_stop` en
    `switchToOpenCode` **y** `pty_start` que para el anterior.

### 4.4 Verificación

- `cargo check` (Linux) y **en la Mac** `cargo check` + terminal abierta (única pieza con riesgo).
- En la app (Pi): abrir terminal → `ls --color`, `htop` o `top`, `echo $SHELL`, `exit`.
- **Resize**: arrastrar sidebar/ficha y cambiar el tamaño de la ventana → `stty size` cambia.
- **Sin huérfanos**: dentro de la terminal, `sleep 300 &`; cerrar la terminal → `ps` sin el `sleep`;
  cerrar la app con la terminal abierta → sin `pi-harness`, sin shells y sin zombis (misma batería
  que se usó con opencode en `plan-opencode-v2.md` §16).
- **Regresión de opencode**: la terminal de opencode debe seguir igual (`npm run qa-opencode` +
  abrirla y comprobar colores/fit).
- `npx tsc --noEmit` y `npm run build` (que el chunk de `xterm` siga siendo diferido).

**Esfuerzo:** 1–1,5 días. **Riesgo:** medio en Rust (fork/exec), bajo en el resto.

---

## 5. Fase 2 — «Cambios» en Pi (detalle)

### 5.1 Sidecar (`src/backend/piBridge.ts`)

`import { execFile } from "node:child_process"` + helper `runGit(workspace, args)` (sin shell,
`maxBuffer` 8 MB, `timeout` 10 s, `encoding: "utf8"`).

```
git_status:  git -C ws status --porcelain=v1 -z --untracked-files=all --branch
             → parseo por NUL (ojo con renombrados: dos campos) → {ok, branch, files}
git_diff:    git -C ws diff HEAD --no-color --no-ext-diff --no-textconv --unified=3
             + numeración por archivo (diff --numstat) para +n/−m
             → {ok, patch (recortado a 400 KB), files, truncated}
```

Guardas: si `git status` falla o el directorio no es repo → `{ok:false, error:"no es un repositorio git"}`.
Nunca se ejecuta nada que escriba (`git checkout`, `restore`, `clean`: prohibidos en esta fase).

### 5.2 Puente Rust

`pi_git_status` / `pi_git_diff`: `send_line` + `oneshot` (`pending_git`), resueltos en `spawn_reader`
con los eventos `git_status`/`git_diff` (añadirlos a la lista de `take_pending`). Igual que
`pi_list_models`; documentar «no lanzar dos a la vez».

### 5.3 Frontend

| Fichero | Cambio |
|---|---|
| `src/lib/diffView.ts` **(nuevo)** | Tipos `DiffFile`/`DiffResult` y `parsePatch` movidos desde opencode (hoy en `src/opencode/lib/diff.ts`) |
| `src/components/DiffPanel.tsx` **(nuevo)** | Panel genérico extraído de `src/opencode/DiffPanel.tsx` (`actions?: ReactNode` para el revert de opencode) |
| `src/opencode/DiffPanel.tsx` | Envoltorio: pasa sus `files` y su bloque de revert como `actions` |
| `src/lib/pi.ts` | `gitStatus(workspace)` / `gitDiff(workspace)` |
| `src/App.tsx` | Estado `diffOpen` + `diff`/`diffError`/`diffLoading`; botón «cambios» (`FileDiff`) en el compositor; `<DiffPanel>` en el `relative` del chat; refresco al abrir y al terminar un turno |

### 5.4 Trampas

1. **`-z` es NUL-separado y los renombrados ocupan dos campos** (`R  nuevo\0viejo`) → parsear con
   índice, no con `split("\n")`.
2. **Rutas con espacios/acentos**: `-z` + `core.quotePath=false`; nunca pasar rutas por shell.
3. **Subdirectorio del repo**: `git -C` resuelve; las rutas del patch son relativas a la raíz del
   repo, no al workspace. Mostrarlas tal cual y no intentar abrirlas.
4. **Diffs enormes**: `maxBuffer` y recorte a 400 KB con aviso («recortado»), más límite de archivos
   (200) para no colgar el render (`parsePatch` es O(n)).
5. **Binarios**: `git diff` imprime `Binary files … differ`; se marca `binario` en la cabecera.
6. **Sin repo git** (p. ej. `~`): `ok:false` con mensaje, no un panel vacío.
7. **CRLF / sin newline final**: mostrar el patch tal cual; no reinterpretarlo.
8. **Coste**: el panel no debe pedir el diff en cada `text_delta`; solo al abrir y al terminar turno.

### 5.5 Verificación (script temporal, como en las fases de opencode)

Repo desechable en `/tmp` con: archivo modificado, nuevo en stage, borrado, no rastreado, binario y
un archivo grande. Comprobar: lista y estados, `+n/−m`, `truncated`, y que un directorio sin git da
`ok:false`. Después `npx tsc --noEmit`, `npm run build`, `cargo check` y `npm run qa-opencode`
(regresión del otro motor).

**Esfuerzo:** 0,5–1 día. **Riesgo:** bajo (solo lectura).

---

## 6. Orden, hitos y commits

| # | Hito | Contenido | Commit sugerido |
|---|---|---|---|
| H1 | PTY en Rust | `pty.rs`, comandos, `RunEvent::Exit`, prueba manual con `invoke` | `feat(pty): terminal PTY en Rust para el motor de Pi` |
| H2 | Panel compartido | `TerminalPanel.tsx` + adaptador de opencode (sin cambios visibles) | `refactor(ui): panel de terminal compartido entre motores` |
| H3 | Terminal en Pi | adaptador Tauri, botón y cajón, parada al cambiar de motor | `feat(pi): terminal integrada` |
| H4 | git en el sidecar | `git_status`/`git_diff` + comandos Rust + `pi.ts` | `feat(pi): estado y diff del repo` |
| H5 | Panel de diff compartido | `DiffPanel.tsx` genérico + envoltorio de opencode | `refactor(ui): panel de cambios compartido` |
| H6 | Cambios en Pi | botón «cambios», panel, textos y refresco | `feat(pi): panel de cambios del proyecto` |

Cada hito: `tsc` + `build` (+ `cargo check` en H1/H4) y su prueba manual; documentación en
`AGENTS.md` y en este plan (sección de estado, como en los planes de opencode).

---

## 7. Riesgos globales

| Riesgo | Mitigación |
|---|---|
| `fork` en app multihilo se cuelga o deja zombis | solo async-signal-safe antes de `exec`; `waitpid` siempre; probar con `htop` y `sleep` |
| Shell huérfano al cerrar la app | `setsid` + `killpg` en `Exit` + `PR_SET_PDEATHSIG` en Linux; verificar con `ps` |
| La terminal rompe el render (WebKitGTK + xterm) | el panel ya funciona en opencode con el mismo xterm; reutilizar, no reescribir |
| `git` bloquea la UI | el sidecar lo ejecuta con `timeout` y `maxBuffer`; el panel es asíncrono |
| Diferencias Linux/macOS en `openpty` | `cargo check` + prueba manual en la Mac antes de release; fallback POSIX documentado |
| Regresión en opencode | los hitos H2/H5 son refactors verificables con `qa-opencode` y abriendo ambas terminales |

## 8. Anexo — ficheros tocados

**Nuevos:** `src-tauri/src/pty.rs` · `src/components/TerminalPanel.tsx` · `src/components/DiffPanel.tsx` ·
`src/lib/terminalTransport.ts` · `src/lib/diffView.ts` · `src/opencode/lib/terminalTransport.ts`

**Modificados:** `src-tauri/src/lib.rs` · `src/backend/piBridge.ts` · `src/App.tsx` · `src/lib/pi.ts` ·
`src/opencode/PtyPanel.tsx` · `src/opencode/DiffPanel.tsx` · `AGENTS.md` · este plan
