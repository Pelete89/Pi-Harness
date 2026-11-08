# Plan — Terminal PTY y «cambios» para el motor de **Pi**

**Estado:** **cerrado** (rev. 2, 2026-11-08). H1–H6 hechos y probados a mano; ver §10.
**Historial:** rev. 1 (propuesta inicial) · rev. 2 (revisión Rust/Tauri: correcciones de la terminal —terminal de control, descriptores, hilos, salida por `Channel`— y la parte de git pasa a Rust).

**Objetivo:** que el motor de Pi tenga las dos cosas que ya tiene el de opencode: una **terminal integrada** y un panel de **«cambios»** (diff) del proyecto.

Documentos relacionados: `docs/plan-opencode.md` (§3 motor, trampas), `docs/plan-opencode-v2.md` (§16 terminal de opencode, §19 worktrees), `AGENTS.md` (arquitectura y trampas vigentes).

---

## 0. Qué cambia respecto a la rev. 1

| Tema | rev. 1 | rev. 2 |
|---|---|---|
| Creación del PTY | `fork()` a mano | `std::process::Command` + `pre_exec` |
| Terminal de control | no se fijaba | `setsid()` + `TIOCSCTTY` en `pre_exec` |
| Descriptores | `RawFd` compartido con el lector | `OwnedFd`; lector y escritor usan duplicados; `FD_CLOEXEC` en el maestro |
| Espera del hijo | lector y `pty_stop` | un solo hilo de espera; `pty_stop` nunca hace `join` sin límite |
| Salida | eventos globales `pty://data` con texto | `Channel` de Tauri con bytes crudos; xterm decodifica el UTF-8 |
| Entrada | `pty_write` directo | cola ordenada hacia un único escritor |
| Entorno | heredado | `TERM`, `COLORTERM`; `SIGPIPE` por defecto en el hijo |
| `cwd` | lo manda el frontend | Rust lo valida contra el workspace de `pi_init` |
| Git | sidecar Node | Rust (`src-tauri/src/git.rs`); no toca el sidecar ni el `Bridge` |
| Git sin commits | no contemplado | árbol vacío como base de `diff` |
| Git, límites | `execFile` con `maxBuffer` (error) | streaming con límite y recorte por archivo |

Los identificadores `D-T` se renumeran; no había referencias externas a ellos.

---

## 1. Objetivo y no-objetivos

**Sí**

1. **Terminal de verdad** (PTY) en el motor de Pi, con el mismo panel que ya se usa en opencode (`xterm` + `fit`), abierta desde el compositor y con el `cwd` del workspace abierto.
2. **Panel de cambios** del proyecto en Pi: estado del repo git y el diff del working tree.
3. **Un solo componente de terminal y uno de diff** para los dos motores (sin duplicar `xterm` ni el render del patch).

**No** (a propósito)

- **Diff por turno en Pi**: el core de Pi **no guarda snapshots** por turno (opencode sí). El panel de Pi muestra el **estado actual del repo**, no «lo que hizo este turno». Hacerlo por turno exigiría snapshots propios (copiar el árbol o un repo espejo) — fuera de alcance.
- **Revert/descartar cambios en Pi**: `git checkout --` borra trabajo del usuario. La v1 es de **solo lectura**; si se añade después, con doble confirmación y por archivo.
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
| Sidecar de Pi | `src/backend/piBridge.ts` (1066 líneas) | comandos por `switch`; **no** importa `node:child_process`. **No se toca en ninguna fase** |
| Dependencias | `src-tauri/Cargo.toml` | `tokio` (io-util, macros, process, rt, sync, time); **`libc` ya presente** en `[target.'cfg(unix)'.dependencies]` |
| JS | `package.json` | `@xterm/xterm` 6 y `@xterm/addon-fit` 0.11 ya instalados (V5B) |

**Conclusión**: no hacen falta dependencias nuevas, ni en Rust ni en JS. `libc` ya está, `std::process` y `tauri::ipc::Channel` vienen con el propio lenguaje y Tauri, y xterm ya está instalado.

---

## 3. Decisiones

### Fase 1 — terminal

- **D-T1 · PTY con `openpty` (libc) y `std::process::Command` + `pre_exec`.**
  - No se hace `fork()` a mano: entre `fork` y `exec` solo valen llamadas async-signal-safe, y `std` ya resuelve el resto (dup de `stdio`, `chdir`, error de `exec` por pipe, `SIGPIPE`).
  - Se descarta el sidecar Node: `node-pty` es un módulo nativo, y el truco de `script` no permite redimensionar. Alternativas en §9.
- **D-T2 · Un PTY por aplicación, propiedad de Tauri (`PtyState`).** La terminal es «del proyecto»: `cwd` = workspace.
  - Arranque y parada se **serializan** con un `tokio::sync::Mutex<()>`, para que dos `pty_start` seguidos no dejen un shell huérfano.
  - La sesión viva va en un `std::sync::Mutex<Option<Session>>` que **no se retiene nunca** durante una espera ni una escritura.
  - Al cambiar de motor se para (`pty_stop`); al salir de la app, en `RunEvent::Exit`.
- **D-T3 · Comandos y canales, sin eventos globales.** Cada arranque recibe sus propios canales (`tauri::ipc::Channel`). Un lector de un PTY anterior escribe en un canal que el frontend ya no escucha, así que no contamina al nuevo.
  - `pty_start{cwd, cols, rows, onData: Channel<InvokeResponseBody>, onExit: Channel<PtyExit>}` → `{pid, shell, cwd}` · `async`.
  - `pty_write{data}` · síncrono (solo encola, ver D-T6).
  - `pty_resize{cols, rows}` · síncrono (`TIOCSWINSZ` sobre el maestro).
  - `pty_stop` · `async`.
  - En JS, `onData` recibe `ArrayBuffer` (los `Raw` llegan así) y `onExit` recibe `{code: number | null}`.
- **D-T4 · Sesión y grupo propios.** En `pre_exec`: `setsid()` (nueva sesión y grupo), `ioctl(0, TIOCSCTTY, 0)` (terminal de control; sin ella no hay job control ni Ctrl+C) y `SIGPIPE` a `SIG_DFL`. `pty_stop` manda `SIGHUP` al grupo, espera 300 ms y manda `SIGKILL`, igual que el `stop` de opencode. Así no sobreviven nietos (un `npm run dev` dentro de la terminal).
- **D-T5 · Lectura en hilo propio, bytes crudos.**
  - Un `std::thread` lee de un **duplicado** del maestro con `poll(200 ms)` y comprueba una bandera de parada. Así termina aunque un nieto retenga el esclavo.
  - Lotes de 8 KiB enviados como `InvokeResponseBody::Raw`.
  - **Rust no corta UTF-8**: xterm recibe bytes (`term.write(Uint8Array)`) y mantiene el estado de decodificación entre trozos. Esto elimina la cola de UTF-8 de la rev. 1.
- **D-T6 · Escritura en cola.** Los comandos `async` de Tauri pueden ejecutarse en paralelo: dos `pty_write` seguidos podrían llegar desordenados («ls» saldría como «sl»). `pty_write` es síncrono y solo empuja a un `mpsc`; un único hilo escritor hace los `write` en orden. Un `write` bloqueado (un pegado enorme, un programa que no lee) no retiene ningún mutex.
- **D-T7 · Entorno y `cwd`.**
  - Se fijan `TERM=xterm-256color` y `COLORTERM=truecolor`. El resto del entorno se hereda. La shell es de login (`-l`), así que el perfil del usuario fija el `PATH`.
  - `pi_init` ya recibe el workspace: lo guarda en `PtyState` (`root`). `pty_start` canonicaliza `cwd` y exige que esté dentro de `root`. Motivo: `tauri.conf.json` tiene `"csp": null`; sin esta comprobación, un XSS en el webview tendría un shell del usuario en cualquier directorio.
  - `cols`/`rows` se acotan a 1…500.
- **D-T8 · Componente compartido** `src/components/TerminalPanel.tsx` con un **transporte** abstracto; los dos motores solo aportan el adaptador.

  ```ts
  export interface TerminalTransport {
    write(data: string): void;
    resize(cols: number, rows: number): void;
    close(): void;
  }
  export interface TerminalHandlers {
    onData(chunk: string | Uint8Array): void; // opencode: texto; Pi: bytes
    onExit?(code: number | null): void;
  }
  // props: open, onClose, title, subtitle, connect(handlers, size), restartKey
  ```

  - Pi: `src/lib/terminalTransport.ts` (crea los `Channel` y llama a `invoke`).
  - opencode: `src/opencode/lib/terminalTransport.ts`, con la misma semántica sobre el cliente actual.
  - `xterm` sigue cargándose con `import()` **dentro del panel**, así que el chunk de Pi no crece.
- **D-T9 · Botón y sitio**: Pi no tiene cabecera de sesión, así que el botón (`TerminalSquare`, «terminal») va **en el compositor**, a la izquierda del botón de la ficha (`PanelRight`). El cajón se monta dentro del contenedor `relative` del **chat** (el que está dentro del `paddingLeft` del sidebar), no en el contenedor exterior: si no, se metería debajo del sidebar.
- **D-T10 · Tema**: la paleta del terminal lee `document.documentElement.dataset.theme` al abrir (oscura/clara), igual que en opencode.

### Fase 2 — cambios

- **D-T11 · El diff es de git, no por turno** (ver §1). Fuente: el **working tree** del workspace, comparado con HEAD.
- **D-T12 · Git en Rust, no en el sidecar.** El panel es del proyecto, no de Pi:
  - Con el sidecar, el panel dependería de que Pi esté vivo y de que el protocolo de un `oneshot` por operación funcione.
  - En Rust: sin `Bridge`, sin `take_pending`, sin tocar `piBridge.ts`, y el parseo se prueba con `cargo test`.
  - Coste: unas 180 líneas de Rust.
- **D-T13 · `git` con argumentos seguros y límites.**
  - `tokio::process::Command` (sin shell), `git --no-pager -C <ws>`, `--no-color --no-ext-diff --no-textconv --no-renames`, `-z` en `status` y `numstat`, `kill_on_drop(true)`, timeout de 10 s.
  - Entorno: `GIT_OPTIONAL_LOCKS=0` (ver §5.3), `GIT_TERMINAL_PROMPT=0`; se quitan `GIT_DIR`, `GIT_WORK_TREE` y `GIT_INDEX_FILE` si vienen heredados.
  - Límites: stdout en streaming. Patch de 400 KB, status de 2000 entradas, 200 archivos en la lista del diff.
- **D-T14 · v1 muestra solo archivos rastreados**: `diff <base>`, con base = HEAD, o el árbol vacío si el repo no tiene commits. Incluye staged y unstaged. Los **no rastreados** se listan con estado `?` **sin contenido** (evita montar diffs sintéticos). Los binarios se marcan `binary: true`.
- **D-T15 · Sin revert en Pi** (solo lectura). El panel compartido acepta `actions` opcionales; opencode sigue pasando su revert y Pi no pasa nada.
- **D-T16 · Panel compartido** `src/components/DiffPanel.tsx`: se extrae del de opencode con props genéricas (`title`, `files`, `loading`, `error`, `totals`, `actions?`). El de opencode pasa a ser un envoltorio que le inyecta el revert; no se toca su lógica ni sus textos.
- **D-T17 · Comandos Rust sin estado compartido.** `git_status(workspace)` y `git_diff(workspace)` son `async`, no usan `Bridge` y no guardan estado, así que se pueden lanzar dos a la vez. Los errores esperables (no es un repo, git no instalado, timeout) viajan **dentro del payload** (`error`), no como `Err`, para que la UI los muestre tal cual.

---

## 4. Fase 1 — Terminal PTY (detalle)

### 4.1 Rust: `src-tauri/src/pty.rs` (nuevo, ~220 líneas)

Estado:

```rust
pub struct PtyState {
    lifecycle: tokio::sync::Mutex<()>,                  // serializa pty_start / pty_stop
    root: std::sync::Mutex<Option<PathBuf>>,             // workspace de pi_init (D-T7)
    session: Arc<std::sync::Mutex<Option<Session>>>,     // nunca retenido en esperas
}

struct Session {
    master: OwnedFd,                     // TIOCSWINSZ; lector y escritor usan duplicados
    pid: i32,                            // líder de sesión y de grupo (pgid = pid)
    input: mpsc::Sender<Vec<u8>>,        // cola del escritor
    stop: Arc<AtomicBool>,               // parada del lector
    exited: mpsc::Receiver<Option<i32>>, // lo envía el hilo de espera; lo consume pty_stop
}
```

**`pty_start`** (async):

1. Tomar `lifecycle`. Si hay sesión, sacarla y pararla en `spawn_blocking` (idempotente).
2. Validar `cwd`: `canonicalize`, `is_dir` y dentro de `root`. Si no hay `root` (no se ha llamado a `pi_init`), error claro. Todo esto antes de crear nada.
3. `openpty(&mut master, &mut slave, null, null, &winsize)`. Marcar `FD_CLOEXEC` en ambos fds.
4. `Command::new(shell)`, con `shell = $SHELL` o `/bin/sh`. Añadir `.arg("-l")`, `.current_dir(cwd)`, `.env("TERM", …)`, `.env("COLORTERM", …)`, y `stdin`/`stdout`/`stderr` = `Stdio::from(slave)` (clonado para los tres).
5. `unsafe { cmd.pre_exec(|| { setsid(); ioctl(0, TIOCSCTTY, 0); signal(SIGPIPE, SIG_DFL); /* Linux: prctl(PR_SET_PDEATHSIG, SIGHUP) */ Ok(()) }) }`. Solo llamadas async-signal-safe, sin reservar memoria: todo lo que haga falta (cadenas, rutas) se prepara antes del `spawn`.
6. `spawn()`. Después, **soltar el `Command`** (con él, los `Stdio` del esclavo). Si el padre conserva el esclavo, el lector nunca recibe EOF.
7. Crear los hilos:
   - **Escritor**: `for chunk in rx { file.write_all(&chunk) }`, con `file` = duplicado del maestro. Sale si `write` falla o cuando se cierra la cola.
   - **Lector**: bucle con `if stop → break`; `poll(master_dup, POLLIN, 200 ms)`; `read(8 KiB)`; `0` o `EIO` → `break`; si hay datos, `on_data.send(Raw(bytes))` ignorando el error (ver trampa 13). Al salir suelta su `Sender` de «terminado» (`reader_done`).
   - **Espera**: `child.wait()` (es el único que recoge al hijo) → `code = status.code()` (`None` si murió por señal). Envía `code` a `exited`; espera hasta 200 ms a `reader_done` (para que `exit` llegue después de la salida que quede en el maestro); emite `on_exit({code})`.
8. Guardar la `Session` y devolver `{pid, shell, cwd}`.

**`pty_stop`** (async, con el trabajo bloqueante en `spawn_blocking`). Lo usa también `RunEvent::Exit` a través de `stop_now(&slot)`:

1. Sacar la sesión del mutex. A partir de aquí no se retiene nada.
2. `killpg(pid, SIGHUP)` y `exited.recv_timeout(300 ms)`. Si no hubo salida: `killpg(pid, SIGKILL)` y `recv_timeout(1 s)` (mejor esfuerzo).
3. `stop.store(true)`; soltar `input` (el escritor sale) y `master` (el lector sale en ≤ 200 ms).
4. No hay `join`: cada hilo termina por su cuenta.

**`pty_write`** (síncrono): bajo el mutex, `session.input.send(data.into_bytes())`. No espera.
**`pty_resize`** (síncrono): bajo el mutex, `ioctl(master, TIOCSWINSZ, &winsize)`.

**Registro en `lib.rs`**: `mod pty;`; `.manage(pty::PtyState::default())`; los 4 comandos en `invoke_handler`; `pi_init` recibe `State<PtyState>` y llama a `set_root(workspace)`; `RunEvent::Exit` llama a `pty::stop_now(&slot)`.

### 4.2 Frontend

| Fichero | Cambio |
|---|---|
| `src/components/TerminalPanel.tsx` **(nuevo)** | Se extrae de `PtyPanel.tsx`: xterm dinámico, `fit`, `ResizeObserver` con antirrebote de 250 ms, botones reiniciar/cerrar, piezas de estado. Props de D-T8 |
| `src/lib/terminalTransport.ts` **(nuevo)** | Adaptador Tauri: crea un `Channel<ArrayBuffer>` para la salida y otro `Channel<{code}>` para la salida del proceso; `invoke("pty_start", {cwd, cols, rows, onData, onExit})`; `write` → `pty_write`; `resize` → `pty_resize`; `close` → `pty_stop` |
| `src/opencode/lib/terminalTransport.ts` **(nuevo)** | Adaptador WS: `connect` crea el PTY y el socket, y devuelve `{write, resize, close}` |
| `src/opencode/PtyPanel.tsx` | Se queda como envoltorio de unas 20 líneas con el transporte de opencode (y su `key` por sesión) |
| `src-tauri/src/lib.rs` | `mod pty;`, `manage`, 4 comandos, `pi_init` → `set_root`, `pty_stop` en `Exit` |
| `src/App.tsx` | Estado `terminalOpen`; botón «terminal» en el compositor; `<TerminalPanel>` dentro del `relative` del chat; `pty_stop` al cambiar de motor; cerrar al cambiar de workspace |

### 4.3 Trampas (y cómo se evitan)

**Proceso e hilos**

1. **Sin `TIOCSCTTY` no hay terminal de control**: el shell avisa «no job control» y Ctrl+C no llega al proceso en primer plano. Comprobar con `ps -o pid,pgid,sid,tty -p <shell>`: `sid` = pid del shell y `tty` = `pts/N`.
2. **`pre_exec` no reserva memoria** (ni `format!`, `println!` ni `CString::new`): se prepara todo antes del `spawn`. Además, `pre_exec` corre después de que `std` haya montado 0/1/2; eso se confirma con `tty` en la prueba. Si no fuera así, habría que hacer un `dup2` explícito.
3. **Un solo dueño de `wait`**: solo el hilo de espera recoge al hijo. `pty_stop` nunca llama a `waitpid`.
4. **`killpg` tras la recogida**: si el líder ya está recogido, el pid puede reutilizarse cuando el grupo ya no tiene miembros. La ventana es de milisegundos y se acepta; mientras haya nietos vivos en el grupo, el pid sigue reservado.
5. **Ningún `join` sin límite**: un nieto con `setsid` puede retener el esclavo, y entonces `read` no devuelve EIO. El lector sale por la bandera de parada.
6. **`PR_SET_PDEATHSIG` (Linux) se liga al hilo que hace el `fork`**, no al proceso. Por eso el `spawn` va en el runtime de Tauri (hilos persistentes) y no en `spawn_blocking`, cuyos hilos se liberan tras ~10 s ociosos. macOS no tiene esa señal: queda `RunEvent::Exit` como límite documentado.
7. **Los comandos `async` pueden solaparse**: `pty_start` y `pty_stop` van bajo `lifecycle`, y la escritura va por cola (D-T6).

**Descriptores**

8. **`openpty` no pone `FD_CLOEXEC`**: sin marcarlo, el maestro se heredaría en el sidecar y en el servidor de opencode. Se marca al abrir. Queda una ventana de milisegundos con spawns concurrentes; en Linux, `posix_openpt(O_RDWR|O_NOCTTY|O_CLOEXEC)` la elimina si hace falta, por el mismo camino que el fallback de macOS.
9. **El esclavo debe cerrarse en el padre** tras el `spawn` (soltando el `Command`). Si no, nunca hay EOF.
10. **Nada de `RawFd` compartido**: el maestro es `OwnedFd`; lector y escritor trabajan con duplicados. Cerrar el original no puede dejar a un hilo leyendo un descriptor reutilizado.
11. **No retener el mutex de sesión** durante `wait`, `read` ni `write`.

**Datos**

12. **UTF-8 partido entre lecturas**: se resuelve en xterm, que recibe bytes crudos. Rust no corta nada.
13. **Salida muy hablada** (`yes`, `find /`): lotes de 8 KiB. Si `send` falla (la webview se recargó), el lector **sigue drenando**; si se parara, el shell se bloquearía con el buffer lleno.
14. **Código de salida**: si el proceso murió por señal, `code = null` (no 128+n).

**Entorno**

15. **`SIGPIPE`**: Rust lo ignora y ese ajuste se hereda en `exec` si no se restaura. Sin restaurarlo, `yes | head` y muchas herramientas fallarían con «Broken pipe».
16. **`TERM` y `COLORTERM`** se fijan explícitamente. Sin ellos, el color y `htop` dependen de cómo se lanzó la app (desde el lanzador de GNOME suele faltar).
17. **`cwd`**: validado en Rust (canonicalizado y dentro de `root`). Un `chdir` fallido llega como error de `spawn`.

### 4.4 Verificación

- `cargo check` en Linux. **En la Mac**: `cargo check` y terminal abierta. `openpty` y `pre_exec` son lo que no se puede probar en Linux.
- En la app (Pi): `echo $TERM` (`xterm-256color`), `tty` (`/dev/pts/N`), `ls --color`, `htop` o `top`, `stty -a`.
- **Control de trabajos**: `sleep 300` + Ctrl+C lo corta. `sleep 100 &` seguido de `jobs` y `fg` no da avisos de «no job control». `ps -o pid,pgid,sid,tty -p <shell>` cumple lo de la trampa 1.
- **Resize**: arrastrar sidebar/ficha y cambiar el tamaño de la ventana → `stty size` cambia.
- **Sin huérfanos**: dentro, `sleep 300 &`; cerrar la terminal → `ps` sin el `sleep`. Cerrar la app con la terminal abierta → sin `pi-harness`, sin shells y sin zombis (misma batería que en `plan-opencode-v2.md` §16).
- **Descriptores**: con la terminal abierta, arrancar el sidecar y comprobar `ls -l /proc/<pid-sidecar>/fd | grep -c ptmx` = 0 (Linux).
- **Pipes**: `yes | head -1` sin mensajes de error.
- **Orden de escritura**: pegar un bloque de 2 KB en `cat > /tmp/t` y comparar `md5sum` con el original.
- **UTF-8**: `echo "niño ñandú ✓"` y `cat` de un fichero grande con acentos.
- **Seguridad**: `pty_start` con un `cwd` fuera de `root` (p. ej. `/etc`) debe fallar con error claro.
- **Regresión de opencode**: `npm run qa-opencode` y abrir su terminal (colores y fit).
- `npx tsc --noEmit` y `npm run build` (el chunk de `xterm` sigue diferido).

**Esfuerzo:** 1,5–2 días. **Riesgo:** medio-alto en Rust (`unsafe`, descriptores, señales); bajo en el resto.

---

## 5. Fase 2 — «Cambios» en Pi (detalle)

### 5.1 Rust: `src-tauri/src/git.rs` (nuevo, ~180 líneas)

Comandos (`async`, sin estado):

```rust
#[tauri::command] async fn git_status(workspace: String) -> GitStatus
#[tauri::command] async fn git_diff(workspace: String) -> GitDiff
```

Piezas:

- **`run_git(ws, args, max_bytes) -> Result<Captured, String>`**:
  - `tokio::process::Command::new("git")` con `--no-pager -C ws`, `kill_on_drop(true)`, `stdin` nulo.
  - Entorno: `GIT_OPTIONAL_LOCKS=0`, `GIT_TERMINAL_PROMPT=0`; se quitan `GIT_DIR`, `GIT_WORK_TREE` y `GIT_INDEX_FILE`.
  - Lee stdout en trozos. Al pasar `max_bytes` hace `start_kill()` y marca `truncated`.
  - `tokio::time::timeout(10 s)`. Código de salida ≠ 0 → error con la primera línea de stderr. `ENOENT` → «git no está instalado».
- **`status`**: `status --porcelain=v1 -z --branch --untracked-files=normal`, con tope de 2000 entradas.
- **`diff`**:
  - Base: `rev-parse --verify -q HEAD`. Si falla (repo sin commits), se usa el árbol vacío `4b825dc642cb6eb9a060e54bf8d69288fbee4904`.
  - `diff <base> --numstat -z` → `+n/−m` por archivo (`-` = binario). Tope de 200 archivos.
  - `diff <base> --unified=3` → patch con tope de 400 KB.
- **Recorte por archivo**: si se alcanza el tope, se corta en el último `\ndiff --git ` anterior al límite (o en el último `\n` si no hay ninguno). Así nunca queda un parche a medias ni un carácter UTF-8 partido.
- **`parse_status(&[u8])`** y **`parse_numstat(&[u8])`**: funciones puras, probadas con `cargo test`.

Structs (serde `camelCase`):

```rust
pub struct GitStatus {
    repo: bool, branch: Option<String>, files: Vec<GitFile>, truncated: bool, error: Option<String>,
}
pub struct GitFile {
    path: String, status: String /* "M","A","D","R","C","U","?" */, staged: bool, orig_path: Option<String>,
}
pub struct GitDiff {
    repo: bool, patch: String, files: Vec<GitDiffFile>, truncated: bool, truncated_files: bool, error: Option<String>,
}
pub struct GitDiffFile { path: String, additions: u64, deletions: u64, binary: bool }
```

Reglas de `parse_status`:

- Separar por NUL. El registro `## …` es la rama.
- Cada `XY ruta`: `X` = índice (staged), `Y` = árbol de trabajo. Si `X` es `R` o `C`, el siguiente registro es la ruta original.
- `status` = `X` si `X` no es espacio ni `?`; si no, `Y`. `??` → `?`. `staged` = `X` no es espacio ni `?`.
- Ramas: `## No commits yet on main` → `main`; `## HEAD (no branch)` → `None`; `## main...origin/main [ahead 1]` → `main`.

Registro: `mod git;` y `git::git_status`, `git::git_diff` en `invoke_handler`. `Cargo.toml` no cambia: `tokio` ya tiene `process`, `time` e `io-util`.

Tests (`#[cfg(test)]`): renombrado (`R  nuevo\0viejo\0`), ruta con espacios y acentos, `?? nuevo.txt`, rama sin commits, HEAD suelto, numstat con binario y recorte por archivo en el límite.

### 5.2 Frontend

| Fichero | Cambio |
|---|---|
| `src/lib/git.ts` **(nuevo)** | `gitStatus(workspace)` / `gitDiff(workspace)` sobre `invoke`. Es compartido, no de Pi |
| `src/lib/diffView.ts` **(nuevo)** | Tipos `DiffFile`/`DiffResult` y `parsePatch`, movidos desde `src/opencode/lib/diff.ts` |
| `src/components/DiffPanel.tsx` **(nuevo)** | Panel genérico extraído de `src/opencode/DiffPanel.tsx` (`actions?: ReactNode` para el revert de opencode) |
| `src/opencode/DiffPanel.tsx` | Envoltorio: pasa sus `files` y su bloque de revert como `actions` |
| `src/App.tsx` | Estado `diffOpen` + `diff`/`diffError`/`diffLoading`; botón «cambios» (`FileDiff`) en el compositor; `<DiffPanel>` en el `relative` del chat; refresco al abrir y al terminar un turno |

Sin cambios: `src/lib/pi.ts`, `src/backend/piBridge.ts`.

### 5.3 Trampas

1. **`-z` separa por NUL y los renombrados ocupan dos campos** (`R  nuevo\0viejo\0`): hay que parsear por índice, nunca por líneas.
2. **Rutas raras** (espacios, acentos): `Command::args` no pasa por shell y `-z` evita el escapado de git.
3. **Subdirectorio del repo**: `-C` resuelve la raíz; las rutas son relativas a la raíz del repo. Mostrarlas tal cual.
4. **`git status` escribe**: refresca el índice y toma `index.lock`. Si el usuario hace `git commit` en la terminal a la vez, puede fallar con `index.lock exists`. Por eso `GIT_OPTIONAL_LOCKS=0`. (La rev. 1 decía que «nunca escribe»; no era exacto.)
5. **Repo sin commits**: `git diff HEAD` falla; la base es el árbol vacío.
6. **Límites de salida**: con `execFile` y `maxBuffer` se obtenía un error, no un recorte. Aquí se lee en streaming y se corta en el límite de archivo.
7. **`--untracked-files=all`** con un `node_modules` sin ignorar devuelve decenas de miles de rutas: se usa `normal`, con tope de 2000.
8. **Binarios**: `-\t-` en numstat → `binary: true`, sin contenido.
9. **Sin git**: `ENOENT` → mensaje propio. En macOS sin Command Line Tools, `/usr/bin/git` abre el instalador; eso no es un error de la app.
10. **Entorno heredado**: si la app se lanza desde un entorno con `GIT_DIR`, el panel leería otro repo. Se quitan las variables.
11. **CRLF y ficheros sin salto final**: el patch se muestra tal cual, sin reinterpretarlo.
12. **Coste**: el panel no pide el diff en cada `text_delta`; solo al abrir y al terminar un turno.

### 5.4 Verificación

- `cargo test` (parsers y recorte) y `cargo check`.
- Repo desechable en `/tmp` con: archivo modificado, staged, borrado, no rastreado, renombrado (`git mv`), binario y un archivo de más de 400 KB. Comprobar lista, estados, `+n/−m`, `truncated` y `truncatedFiles`.
- Repo sin commits, y un directorio sin git (debe dar `error` claro, no un panel vacío).
- Con un `git commit` en curso en la terminal, `git_status` no debe fallar por `index.lock`.
- `npx tsc --noEmit`, `npm run build` y `npm run qa-opencode` (regresión del otro motor).

**Esfuerzo:** 1 día. **Riesgo:** bajo (solo lectura, sin estado compartido).

---

## 6. Orden, hitos y commits

| # | Hito | Contenido | Commit sugerido |
|---|---|---|---|
| H1 | PTY en Rust | `pty.rs`, 4 comandos, `set_root` en `pi_init`, `RunEvent::Exit`, prueba manual con la lista de §4.4 | `feat(pty): terminal PTY en Rust para el motor de Pi` |
| H2 | Panel compartido | `TerminalPanel.tsx` + adaptador de opencode (sin cambios visibles) | `refactor(ui): panel de terminal compartido entre motores` |
| H3 | Terminal en Pi | adaptador Tauri con `Channel`, botón y cajón, parada al cambiar de motor | `feat(pi): terminal integrada` |
| H4 | git en Rust | `git.rs` + `cargo test` + comandos + `src/lib/git.ts` | `feat(git): estado y diff del repo desde Rust` |
| H5 | Panel de diff compartido | `DiffPanel.tsx` genérico + envoltorio de opencode | `refactor(ui): panel de cambios compartido` |
| H6 | Cambios en Pi | botón «cambios», panel, textos y refresco | `feat(pi): panel de cambios del proyecto` |

Cada hito: `tsc` + `build` (+ `cargo check` y `cargo test` en H1 y H4) y su prueba manual. Documentación en `AGENTS.md` y en la sección de estado de este plan al cerrar H6.

H4 no depende de H1–H3: si se quiere un avance rápido y de bajo riesgo, puede ir primero.

---

## 7. Riesgos globales

| Riesgo | Mitigación |
|---|---|
| `pre_exec` o descriptores mal gestionados dejan zombis, shells huérfanos o fds filtrados | solo llamadas async-signal-safe; un único `wait`; `OwnedFd` + `FD_CLOEXEC`; verificación con `ps` y `/proc/<pid>/fd` |
| Sin terminal de control (no hay job control) | `setsid` + `TIOCSCTTY` en `pre_exec`; comprobación con `ps` (`sid`, `tty`) |
| Shell huérfano al cerrar la app | `killpg` en `RunEvent::Exit`; `PR_SET_PDEATHSIG` en Linux; límite documentado en macOS |
| Comandos que se pisan (orden de teclas, doble arranque) | escritura por cola; `pty_start`/`pty_stop` bajo `lifecycle` |
| Un webview comprometido abre un shell en cualquier sitio | `cwd` validado contra el workspace en Rust |
| La terminal rompe el render (WebKitGTK + xterm) | el panel ya funciona en opencode con el mismo xterm; reutilizar, no reescribir |
| `git` bloquea la UI o colisiona con el usuario | `async` con timeout de 10 s y `kill_on_drop`; `GIT_OPTIONAL_LOCKS=0` |
| Diferencias Linux/macOS en `openpty` | `cargo check` + prueba en la Mac antes de release; fallback `posix_openpt` |
| Regresión en opencode | H2 y H5 son refactors verificables con `qa-opencode` y abriendo ambas terminales |

---

## 8. Anexo — ficheros tocados

**Nuevos:** `src-tauri/src/pty.rs` · `src-tauri/src/git.rs` · `src/components/TerminalPanel.tsx` · `src/components/DiffPanel.tsx` · `src/lib/terminalTransport.ts` · `src/lib/git.ts` · `src/lib/diffView.ts` · `src/opencode/lib/terminalTransport.ts`

**Modificados:** `src-tauri/src/lib.rs` (módulos, `manage`, comandos, `pi_init` → `set_root`, `RunEvent::Exit`) · `src/App.tsx` · `src/opencode/PtyPanel.tsx` · `src/opencode/DiffPanel.tsx` · `src/opencode/lib/diff.ts` (su contenido pasa a `src/lib/diffView.ts`) · `AGENTS.md` (al cerrar) · este plan

**Sin cambios:** `src-tauri/Cargo.toml`, `src-tauri/tauri.conf.json`, `src/backend/piBridge.ts`, `src/lib/pi.ts`.

---

## 9. Alternativas consideradas

| Alternativa | Por qué no (o cuándo sí) |
|---|---|
| PTY en el sidecar Node (`node-pty`) | Módulo nativo: compilación y staging por plataforma |
| PTY con `script` | No permite redimensionar (el tamaño se fija al arrancar) y sus flags en macOS difieren |
| `fork()` a mano | Trampas de async-signal-safety, `SIGPIPE` y `CLOEXEC` que `std` ya resuelve; más `unsafe` |
| `forkpty` (libc) | Hace `setsid`, `TIOCSCTTY` y `dup2`, pero el hijo sigue necesitando `cwd`, entorno, `SIGPIPE` y `exec` a mano. `Command` + `pre_exec` deja esas partes a `std`. Válido si se quiere menos código propio |
| `portable-pty` (crate de WezTerm) | Maduro y multiplataforma, pero añade una dependencia y no hace `killpg` del grupo, que habría que hacer igual. Reconsiderarlo si `pty.rs` da problemas en la Mac |
| Eventos globales `pty://…` | JSON por evento, difusión a todas las ventanas y sin aislar arranques. `Channel` es el mecanismo de streaming de Tauri 2 |
| Git en el sidecar | Ata el panel al ciclo de vida de Pi, obliga a extender `take_pending` y deja el parseo sin tests de Rust |
| Diff por turno | Fuera de alcance (§1) |

---

## 10. Estado de la implementación (2026-11-08)

**Hecho (H1–H6)**, en `main`:

| Hito | Ficheros | Verificación |
|---|---|---|
| H1 · PTY en Rust | `src-tauri/src/pty.rs` (openpty + `Command`/`pre_exec`, `Channel`, cola de escritura, un solo `wait`), `lib.rs` (módulo, `manage`, 4 comandos, `pi_init` → `set_root`, `Exit`) | `cargo test`: **4 PASS** (arranque + respuesta + `/dev/pts/N` + `yes|head` sin *Broken pipe*; `cwd` fuera del workspace; sin workspace; dos arranques dejan una sesión) |
| H2 · Panel compartido | `components/TerminalPanel.tsx`, `src/opencode/lib/terminalTransport.ts`, `PtyPanel.tsx` reducido a envoltorio | `tsc` + `build`; `xterm` sigue en chunk aparte |
| H3 · Terminal en Pi | `src/lib/terminalTransport.ts` (canales `ArrayBuffer`/`{code}`), botón en el compositor, cajón en el chat, cierre al cambiar de motor | **probada a mano**: abre, responde y se usa con normalidad |
| H4 · Git en Rust | `src-tauri/src/git.rs` (`run_git` con streaming y topes, `parse_status`/`parse_numstat`/`truncate_patch`), comandos `git_status`/`git_diff` | `cargo test`: **12 PASS** (8 de parseo/recorte + 4 de integración con repos reales en `/tmp`: estados, patch, binario, repo sin commits y directorio sin git) |
| H5 · Panel de diff compartido | `src/lib/diffView.ts`, `components/DiffPanel.tsx`; `opencode/DiffPanel.tsx` pasa a envoltorio con el revert | `tsc` + `build`; el panel de opencode conserva sus textos y acciones |
| H6 · Cambios en Pi | `src/lib/git.ts` (`patchByFile`, `toDiffFiles`), botón «cambios», panel con rama, directorio y aviso de solo lectura, refresco al cerrar turno | **probado a mano**: `README.md` modificado con su `+2 −0` y su patch, rama y ruta correctas |

**Decisiones que se respetaron**: `Channel` en vez de eventos globales; bytes crudos (xterm decodifica); `cwd` validado contra el workspace; git en Rust sin tocar `piBridge.ts` ni `Bridge`; solo lectura; sin diff por turno en Pi.

**Comprobado a mano** (2026-11-08): la terminal abre, muestra colores y `fit` correctos y se usa con normalidad; el panel de cambios pinta archivo, estado, cifras, rama, directorio y patch.

**Nota de uso**: el panel tiene **dos vistas** (añadido tras probarlo): **«sin commitear»** (working tree: `git status` + `git diff HEAD`) e **«historial»** (últimos 50 commits con `git log`; al elegir uno se carga su diff con `git show`). Si acabas de commitear, «sin commitear» dice «sin cambios» (es lo correcto) — en «historial» sí está. En el motor de opencode el mismo botón sigue mostrando el **último turno**.

**Incidencias encontradas al probar** (corregidas en `b92b8fc`): al cambiar de workspace quedaban los datos del proyecto anterior (ahora se cierran panel y terminal y se limpia el estado), y git C-quotea las rutas no ASCII en las cabeceras del patch (`-c core.quotePath=false`).
