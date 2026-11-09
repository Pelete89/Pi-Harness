//! Terminal PTY del motor de Pi (H1 del plan `docs/plan-pi-terminal-y-cambios.md`).
//!
//! Un **PTY de verdad** para el proyecto abierto, propiedad de Tauri (`PtyState`), con
//! `openpty` de `libc` y el shell arrancado con `std::process::Command` + `pre_exec`:
//!
//! - **Sesión propia**: `setsid()` + `TIOCSCTTY` en `pre_exec` (job control y Ctrl+C reales),
//!   `SIGPIPE` a `SIG_DFL` (Rust lo ignora y el ajuste se heredaría en `exec`) y, en Linux,
//!   `PR_SET_PDEATHSIG` para que el shell muera si la app muere de golpe.
//! - **Sin eventos globales**: cada arranque entrega sus canales (`Channel`), así un lector
//!   viejo no contamina al terminal nuevo (`D-T3`).
//! - **Bytes crudos**: la salida se manda como `InvokeResponseBody::Raw` y **xterm** decodifica
//!   el UTF-8 (mantiene el estado entre trozos); Rust no corta caracteres (`D-T5`).
//! - **Escritura ordenada**: `pty_write` solo encola; un único hilo escritor hace los `write`
//!   en orden, para que dos comandos seguidos no se crucen (`D-T6`).
//! - **Descriptores**: el maestro es `OwnedFd` con `FD_CLOEXEC`; lector y escritor usan
//!   duplicados, y el esclavo se suelta en el padre tras el `spawn` (si no, nunca hay EOF).
//! - **Un solo `wait`**: solo el hilo de espera recoge al hijo; `pty_stop` manda `SIGHUP` al
//!   grupo, espera 300 ms y manda `SIGKILL` (nunca espera sin límite).
//!
//! Solo Unix: Linux y macOS son las plataformas soportadas. En otras se devuelve error.

#![cfg_attr(not(unix), allow(unused))]

use serde::Serialize;

/// Tope de seguridad para `cols`/`rows` (D-T7).
const MAX_DIM: u16 = 500;

/// Datos que recibe el frontend al arrancar (JS: `{pid, shell, cwd}`).
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PtyInfo {
    pub pid: i32,
    pub shell: String,
    pub cwd: String,
}

/// Aviso de que el shell terminó (JS: `{code}`; `null` si murió por señal).
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PtyExit {
    pub code: Option<i32>,
}

#[cfg(unix)]
mod imp {
    use super::{PtyInfo, MAX_DIM};
    use std::io::{self, Write};
    use std::os::fd::{AsRawFd, FromRawFd, OwnedFd};
    use std::os::unix::process::CommandExt;
    use std::path::PathBuf;
    use std::process::{Command, Stdio};
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::{mpsc, Arc, Mutex};
    use std::thread;
    use std::time::Duration;


    /// Tamaño de cada lectura del maestro.
    const READ_CHUNK: usize = 8 * 1024;
    /// Cada cuánto despierta el lector para mirar la bandera de parada.
    const POLL_MS: i32 = 200;
    /// Margen para que el shell atienda `SIGHUP` antes del `SIGKILL`.
    const HUP_GRACE: Duration = Duration::from_millis(300);
    /// Margen tras `SIGKILL` (mejor esfuerzo).
    const KILL_GRACE: Duration = Duration::from_secs(1);

    /// Salida del PTY (bytes crudos) y aviso de fin.
    pub type DataSink = Arc<dyn Fn(Vec<u8>) + Send + Sync>;
    pub type ExitSink = Arc<dyn Fn(Option<i32>) + Send + Sync>;

    /// Sesión viva. `input` solo encola; el escritor es un hilo propio.
    pub struct Session {
        master: OwnedFd,
        pid: i32,
        input: mpsc::Sender<Vec<u8>>,
        stop: Arc<AtomicBool>,
        exited: mpsc::Receiver<Option<i32>>,
    }

    /// Estado del PTY (uno por aplicación).
    pub struct PtyState {
        /// Serializa `pty_start` / `pty_stop` (dos arranques seguidos no deben dejar un shell).
        lifecycle: tokio::sync::Mutex<()>,
        /// Workspace de `pi_init`: el `cwd` del terminal debe estar dentro (D-T7).
        root: Mutex<Option<PathBuf>>,
        /// Nunca se retiene durante un `wait`, un `read` ni un `write`.
        session: Arc<Mutex<Option<Session>>>,
    }

    impl Default for PtyState {
        fn default() -> Self {
            Self {
                lifecycle: tokio::sync::Mutex::new(()),
                root: Mutex::new(None),
                session: Arc::new(Mutex::new(None)),
            }
        }
    }

    impl PtyState {
        /// Guarda el workspace abierto (lo llama `pi_init`).
        pub fn set_root(&self, dir: &str) {
            let canon = std::fs::canonicalize(dir).ok();
            if let Ok(mut guard) = self.root.lock() {
                *guard = canon;
            }
        }

        fn root(&self) -> Option<PathBuf> {
            self.root.lock().ok().and_then(|guard| guard.clone())
        }

        /// Arranca el shell en `cwd` (validado contra el workspace).
        pub async fn start(
            &self,
            cwd: &str,
            cols: u16,
            rows: u16,
            data: DataSink,
            exit: ExitSink,
        ) -> Result<PtyInfo, String> {
            let _lifecycle = self.lifecycle.lock().await;

            // Un PTY por aplicación: si había uno, se para antes (idempotente).
            let previous = self.session.lock().ok().and_then(|mut guard| guard.take());
            if let Some(previous) = previous {
                let _ = tokio::task::spawn_blocking(move || stop_session(previous)).await;
            }

            let root = self
                .root()
                .ok_or_else(|| "todavía no hay workspace: abre una sesión primero".to_string())?;
            let dir = std::fs::canonicalize(cwd)
                .map_err(|_| format!("el directorio no existe: {cwd}"))?;
            if !dir.is_dir() {
                return Err(format!("no es un directorio: {}", dir.display()));
            }
            if !dir.starts_with(&root) {
                return Err(format!(
                    "el terminal solo puede abrirse dentro del workspace ({}), no en {}",
                    root.display(),
                    dir.display()
                ));
            }

            let session = spawn_shell(&dir, cols, rows, data, exit)?;
            let info = PtyInfo {
                pid: session.pid,
                shell: shell_path().to_string_lossy().to_string(),
                cwd: dir.display().to_string(),
            };
            if let Ok(mut guard) = self.session.lock() {
                *guard = Some(session);
            }
            Ok(info)
        }

        /// Encola datos para el shell (no espera).
        pub fn write(&self, data: &str) -> Result<(), String> {
            let guard = self.session.lock().map_err(|_| "estado del terminal corrupto".to_string())?;
            let session = guard.as_ref().ok_or_else(|| "el terminal no está abierto".to_string())?;
            session
                .input
                .send(data.as_bytes().to_vec())
                .map_err(|_| "el terminal ya no acepta entrada".to_string())
        }

        /// Ajusta filas y columnas (`TIOCSWINSZ`).
        pub fn resize(&self, cols: u16, rows: u16) -> Result<(), String> {
            let guard = self.session.lock().map_err(|_| "estado del terminal corrupto".to_string())?;
            let session = guard.as_ref().ok_or_else(|| "el terminal no está abierto".to_string())?;
            apply_winsize(session.master.as_raw_fd(), cols, rows);
            Ok(())
        }

        /// Para el terminal (async: el trabajo bloqueante va a `spawn_blocking`).
        pub async fn stop(&self) {
            let _lifecycle = self.lifecycle.lock().await;
            let session = self.session.lock().ok().and_then(|mut guard| guard.take());
            if let Some(session) = session {
                let _ = tokio::task::spawn_blocking(move || stop_session(session)).await;
            }
        }

        /// Parada síncrona para `RunEvent::Exit` (no hay runtime que esperar).
        pub fn stop_now(&self) {
            let session = self.session.lock().ok().and_then(|mut guard| guard.take());
            if let Some(session) = session {
                stop_session(session);
            }
        }
    }

    fn shell_path() -> PathBuf {
        std::env::var_os("SHELL")
            .filter(|value| !value.is_empty())
            .map(PathBuf::from)
            .filter(|path| path.is_file())
            .unwrap_or_else(|| PathBuf::from("/bin/sh"))
    }

    fn clamp_dim(value: u16) -> u16 {
        value.clamp(1, MAX_DIM)
    }

    fn winsize(cols: u16, rows: u16) -> libc::winsize {
        libc::winsize {
            ws_row: clamp_dim(rows),
            ws_col: clamp_dim(cols),
            ws_xpixel: 0,
            ws_ypixel: 0,
        }
    }

    fn apply_winsize(fd: std::os::fd::RawFd, cols: u16, rows: u16) {
        let size = winsize(cols, rows);
        // SAFETY: `fd` es el maestro del PTY y `size` es un `winsize` válido.
        unsafe {
            libc::ioctl(fd, libc::TIOCSWINSZ, &size);
        }
    }

    /// Crea el PTY y lanza el shell de login en `dir`.
    fn spawn_shell(
        dir: &PathBuf,
        cols: u16,
        rows: u16,
        data: DataSink,
        exit: ExitSink,
    ) -> Result<Session, String> {
        let mut master: libc::c_int = -1;
        let mut slave: libc::c_int = -1;
        // `mut` y punteros mutables por macOS: su `openpty` los declara `*mut`
        // (los de Linux/glibc son `*const`; el `*mut` se convierte solo).
        let mut size = winsize(cols, rows);
        // SAFETY: los punteros son válidos y `size` se lee solo durante la llamada.
        let rc = unsafe {
            libc::openpty(
                &mut master,
                &mut slave,
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                &mut size,
            )
        };
        if rc != 0 {
            return Err(format!("openpty: {}", io::Error::last_os_error()));
        }
        // SAFETY: los fds vienen de openpty y no se usan en otro sitio.
        let master = unsafe { OwnedFd::from_raw_fd(master) };
        // SAFETY: ídem.
        let slave = unsafe { OwnedFd::from_raw_fd(slave) };
        set_cloexec(&master);
        set_cloexec(&slave);

        let mut cmd = Command::new(shell_path());
        cmd.arg("-l")
            .current_dir(dir)
            .env("TERM", "xterm-256color")
            .env("COLORTERM", "truecolor")
            .stdin(Stdio::from(slave.try_clone().map_err(err)?))
            .stdout(Stdio::from(slave.try_clone().map_err(err)?))
            .stderr(Stdio::from(slave.try_clone().map_err(err)?));

        // SAFETY: dentro de `pre_exec` solo se llaman funciones async-signal-safe
        // (`setsid`, `ioctl`, `signal`, `prctl`): nada de reservar memoria ni formatear.
        unsafe {
            cmd.pre_exec(|| {
                if libc::setsid() < 0 {
                    return Err(io::Error::last_os_error());
                }
                // Terminal de control: sin esto no hay job control ni Ctrl+C.
                if libc::ioctl(0, libc::TIOCSCTTY as libc::c_ulong, 0) < 0 {
                    // Sin TTY de control se sigue: el shell funciona, pero sin job control.
                }
                // Rust ignora SIGPIPE y ese ajuste se heredaría en el `exec`.
                libc::signal(libc::SIGPIPE, libc::SIG_DFL);
                #[cfg(target_os = "linux")]
                {
                    libc::prctl(libc::PR_SET_PDEATHSIG, libc::SIGTERM);
                }
                Ok(())
            });
        }

        let child = cmd.spawn().map_err(|cause| format!("no se pudo arrancar el shell: {cause}"))?;
        // El esclavo debe cerrarse en el padre o el lector nunca verá EOF.
        drop(cmd);
        drop(slave);

        let pid = child.id() as i32;
        let master_reader = master.try_clone().map_err(err)?;
        let master_writer = master.try_clone().map_err(err)?;
        let stop = Arc::new(AtomicBool::new(false));
        let (input_tx, input_rx) = mpsc::channel::<Vec<u8>>();
        let (exited_tx, exited_rx) = mpsc::channel::<Option<i32>>();
        let (done_tx, done_rx) = mpsc::channel::<()>();

        // Escritor: único dueño de los `write`, en orden.
        {
            let stop = stop.clone();
            thread::spawn(move || {
                let mut file = std::fs::File::from(master_writer);
                while let Ok(chunk) = input_rx.recv() {
                    if stop.load(Ordering::Relaxed) {
                        break;
                    }
                    if file.write_all(&chunk).is_err() {
                        break;
                    }
                    let _ = file.flush();
                }
            });
        }

        // Lector: `poll` para poder mirar la bandera de parada (un nieto puede retener el esclavo).
        {
            let stop = stop.clone();
            let data = data.clone();
            thread::spawn(move || {
                let fd = master_reader.as_raw_fd();
                let mut buffer = vec![0u8; READ_CHUNK];
                loop {
                    if stop.load(Ordering::Relaxed) {
                        break;
                    }
                    let mut pollfd = libc::pollfd {
                        fd,
                        events: libc::POLLIN,
                        revents: 0,
                    };
                    // SAFETY: un descriptor y un `pollfd` válidos.
                    let ready = unsafe { libc::poll(&mut pollfd, 1, POLL_MS) };
                    if ready <= 0 {
                        continue;
                    }
                    // SAFETY: el buffer es nuestro y el fd está abierto.
                    let read = unsafe { libc::read(fd, buffer.as_mut_ptr().cast(), buffer.len()) };
                    if read > 0 {
                        // Si el canal falla (webview recargada), se sigue drenando: si no,
                        // el shell se bloquearía con el buffer del PTY lleno.
                        data(buffer[..read as usize].to_vec());
                    } else if read == 0 || io::Error::last_os_error().raw_os_error() == Some(libc::EIO) {
                        break;
                    }
                }
                let _ = done_tx.send(());
            });
        }

        // Espera: el único que recoge al hijo; avisa cuando la salida ya se ha drenado.
        {
            let exit = exit.clone();
            let mut child = child;
            thread::spawn(move || {
                let code = child.wait().ok().and_then(|status| status.code());
                let _ = exited_tx.send(code);
                // Margen para que el lector entregue lo último antes de `exit`.
                let _ = done_rx.recv_timeout(Duration::from_millis(200));
                exit(code);
            });
        }

        Ok(Session {
            master,
            pid,
            input: input_tx,
            stop,
            exited: exited_rx,
        })
    }

    /// Corta el árbol: `SIGHUP` al grupo, `SIGKILL` si no sale.
    fn stop_session(session: Session) {
        // SAFETY: `pid` es el líder de sesión y grupo (`setsid` en el hijo).
        unsafe {
            libc::kill(-session.pid, libc::SIGHUP);
        }
        if session.exited.recv_timeout(HUP_GRACE).is_err() {
            // SAFETY: ídem; acotado en el tiempo.
            unsafe {
                libc::kill(-session.pid, libc::SIGKILL);
            }
            let _ = session.exited.recv_timeout(KILL_GRACE);
        }
        session.stop.store(true, Ordering::Relaxed);
        // Soltar la cola cierra el escritor; la bandera cierra el lector en <= POLL_MS.
        drop(session.input);
        drop(session.master);
    }

    fn set_cloexec(fd: &OwnedFd) {
        // SAFETY: `fd` está abierto.
        unsafe {
            let flags = libc::fcntl(fd.as_raw_fd(), libc::F_GETFD);
            if flags >= 0 {
                libc::fcntl(fd.as_raw_fd(), libc::F_SETFD, flags | libc::FD_CLOEXEC);
            }
        }
    }

    fn err(cause: io::Error) -> String {
        format!("terminal: {cause}")
    }

    /// Prueba manual del ciclo completo (sin Tauri): `cargo test`.
    #[cfg(test)]
    mod tests {
        use super::*;
        use std::time::Instant;

        fn tmp_dir(name: &str) -> PathBuf {
            let dir = std::env::temp_dir().join(format!("pi-pty-{name}-{}", std::process::id()));
            let _ = std::fs::remove_dir_all(&dir);
            std::fs::create_dir_all(&dir).expect("crear dir");
            dir
        }

        fn sinks() -> (
            DataSink,
            ExitSink,
            mpsc::Receiver<Vec<u8>>,
            mpsc::Receiver<Option<i32>>,
        ) {
            let (dtx, drx) = mpsc::channel();
            let (etx, erx) = mpsc::channel();
            (
                Arc::new(move |bytes| {
                    let _ = dtx.send(bytes);
                }),
                Arc::new(move |code| {
                    let _ = etx.send(code);
                }),
                drx,
                erx,
            )
        }

        fn collect(
            rx: &mpsc::Receiver<Vec<u8>>,
            until: impl Fn(&str) -> bool,
            timeout: Duration,
        ) -> String {
            let deadline = Instant::now() + timeout;
            let mut out = Vec::new();
            while Instant::now() < deadline {
                if let Ok(chunk) = rx.recv_timeout(Duration::from_millis(100)) {
                    out.extend_from_slice(&chunk);
                }
                if until(&String::from_utf8_lossy(&out)) {
                    break;
                }
            }
            String::from_utf8_lossy(&out).to_string()
        }

        #[tokio::test]
        async fn shell_arranca_responde_y_tiene_terminal_de_control() {
            let dir = tmp_dir("roundtrip");
            let state = PtyState::default();
            state.set_root(dir.to_str().unwrap());
            let (data, exit, drx, erx) = sinks();

            let info = state
                .start(dir.to_str().unwrap(), 100, 30, data, exit)
                .await
                .expect("arrancar PTY");
            assert!(info.pid > 0);

            state
                .write("echo hola-$((1+1)); tty; yes | head -1; exit\r")
                .expect("escribir");

            let out = collect(
                &drx,
                |text| text.contains("hola-2") && text.contains("/dev/"),
                Duration::from_secs(15),
            );
            assert!(out.contains("hola-2"), "salida inesperada: {out}");
            assert!(
                out.contains("/dev/pts/") || out.contains("/dev/tty"),
                "sin terminal de control: {out}"
            );
            assert!(!out.contains("Broken pipe"), "SIGPIPE no restaurado: {out}");

            // `exit` cierra el shell: el código debe llegar (0) o, si tardó, la parada lo cierra.
            let code = erx.recv_timeout(Duration::from_secs(5)).ok().flatten();
            state.stop().await;
            assert!(code.is_none() || code == Some(0), "código inesperado: {code:?}");
            let _ = std::fs::remove_dir_all(&dir);
        }

        #[tokio::test]
        async fn cwd_fuera_del_workspace_se_rechaza() {
            let dir = tmp_dir("scope");
            let state = PtyState::default();
            state.set_root(dir.to_str().unwrap());
            let (data, exit, _drx, _erx) = sinks();
            let error = state
                .start("/etc", 80, 24, data, exit)
                .await
                .expect_err("debe rechazarse");
            assert!(error.contains("workspace"), "error inesperado: {error}");
            let _ = std::fs::remove_dir_all(&dir);
        }

        #[tokio::test]
        async fn sin_workspace_no_arranca() {
            let state = PtyState::default();
            let (data, exit, _drx, _erx) = sinks();
            let error = state
                .start(std::env::temp_dir().to_str().unwrap(), 80, 24, data, exit)
                .await
                .expect_err("debe rechazarse");
            assert!(error.contains("workspace"), "error inesperado: {error}");
        }

        #[tokio::test]
        async fn dos_arranques_seguidos_dejan_una_sola_sesion() {
            let dir = tmp_dir("restart");
            let state = PtyState::default();
            state.set_root(dir.to_str().unwrap());
            let (data1, exit1, _d1, _e1) = sinks();
            let first = state
                .start(dir.to_str().unwrap(), 80, 24, data1, exit1)
                .await
                .expect("primer PTY");
            let (data2, exit2, drx2, _e2) = sinks();
            let second = state
                .start(dir.to_str().unwrap(), 80, 24, data2, exit2)
                .await
                .expect("segundo PTY");
            assert_ne!(first.pid, second.pid);
            state.write("echo vivo\r").expect("escribir en el nuevo");
            let out = collect(&drx2, |text| text.contains("vivo"), Duration::from_secs(10));
            assert!(out.contains("vivo"), "el segundo PTY no responde: {out}");
            state.stop().await;
            let _ = std::fs::remove_dir_all(&dir);
        }
    }
}

/// Estado del terminal, visible para `lib.rs`. En Unix envuelve la implementación real.
pub struct PtyState {
    #[cfg(unix)]
    pub(crate) inner: imp::PtyState,
}

impl Default for PtyState {
    fn default() -> Self {
        Self {
            #[cfg(unix)]
            inner: imp::PtyState::default(),
        }
    }
}

impl PtyState {
    /// Guarda el workspace de `pi_init` (el `cwd` del terminal debe estar dentro).
    pub fn set_root(&self, dir: &str) {
        #[cfg(unix)]
        self.inner.set_root(dir);
        #[cfg(not(unix))]
        let _ = dir;
    }

    /// Parada síncrona para `RunEvent::Exit`.
    pub fn stop_now(&self) {
        #[cfg(unix)]
        self.inner.stop_now();
    }
}


#[cfg(unix)]
pub mod commands {
    use super::{imp, PtyExit, PtyInfo, PtyState};
    use std::sync::Arc;
    use tauri::ipc::{Channel, InvokeResponseBody};
    use tauri::State;

    /// Arranca el terminal del proyecto. `cwd` se valida contra el workspace.
    #[tauri::command]
    pub async fn pty_start(
        state: State<'_, PtyState>,
        cwd: String,
        cols: u16,
        rows: u16,
        on_data: Channel<InvokeResponseBody>,
        on_exit: Channel<PtyExit>,
    ) -> Result<PtyInfo, String> {
        let data: imp::DataSink = Arc::new(move |bytes| {
            let _ = on_data.send(InvokeResponseBody::Raw(bytes));
        });
        let exit: imp::ExitSink = Arc::new(move |code| {
            let _ = on_exit.send(PtyExit { code });
        });
        state.inner.start(&cwd, cols, rows, data, exit).await
    }

    /// Encola entrada del usuario (síncrono: no espera al shell).
    #[tauri::command]
    pub fn pty_write(state: State<'_, PtyState>, data: String) -> Result<(), String> {
        state.inner.write(&data)
    }

    /// Redimensiona el PTY.
    #[tauri::command]
    pub fn pty_resize(state: State<'_, PtyState>, cols: u16, rows: u16) -> Result<(), String> {
        state.inner.resize(cols, rows)
    }

    /// Para el terminal y su grupo de procesos.
    #[tauri::command]
    pub async fn pty_stop(state: State<'_, PtyState>) -> Result<(), String> {
        state.inner.stop().await;
        Ok(())
    }
}


// Sin Unix no hay terminal: comandos que devuelven un error claro.
#[cfg(not(unix))]
mod other {
    use super::PtyInfo;

    #[tauri::command]
    pub async fn pty_start(
        _state: State<'_, super::PtyState>,
        _cwd: String,
        _cols: u16,
        _rows: u16,
        _on_data: Channel<InvokeResponseBody>,
        _on_exit: Channel<super::PtyExit>,
    ) -> Result<PtyInfo, String> {
        Err("el terminal solo está disponible en Linux y macOS".into())
    }

    #[tauri::command]
    pub fn pty_write(_state: State<'_, super::PtyState>, _data: String) -> Result<(), String> {
        Err("el terminal solo está disponible en Linux y macOS".into())
    }

    #[tauri::command]
    pub fn pty_resize(_state: State<'_, super::PtyState>, _cols: u16, _rows: u16) -> Result<(), String> {
        Err("el terminal solo está disponible en Linux y macOS".into())
    }

    #[tauri::command]
    pub async fn pty_stop(_state: State<'_, super::PtyState>) -> Result<(), String> {
        Ok(())
    }
}

#[cfg(not(unix))]
pub use other::{pty_resize, pty_start, pty_stop, pty_write};
