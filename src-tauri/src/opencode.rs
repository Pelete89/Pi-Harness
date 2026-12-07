//! Segundo motor: **opencode** (rama `opencode`).
//!
//! Gestiona el proceso `opencode serve --stdio` y nada más:
//!
//! - **Resuelve** el binario (`OPENCODE_BIN` → junto al ejecutable → `binaries/` → PATH).
//! - **Lanza** `serve --stdio --port 0` con `OPENCODE_PASSWORD` generado aquí, stdin en
//!   pipe (cerrarlo es la orden de salida), stdout/stderr en pipe y `process_group(0)`
//!   para poder matar también a los nietos que lance el agente.
//! - **Handshake**: lee de stdout hasta la línea `{"url":"http://127.0.0.1:NNNN"}`.
//! - **Drena** stdout y stderr al log (`[opencode] …`) para que el servidor no se
//!   bloquee cuando el pipe se llena (64 KiB).
//! - **Supervisa**: si el proceso muere, emite `oc://exited` con el código.
//! - **Para** en orden: cierra stdin (EOF) → espera 3 s → `SIGKILL` al grupo.
//!
//! Reglas que no cambian:
//! - **No hace HTTP**: el health (`GET /api/info`) y toda la API los llama React.
//! - **No comparte estado con Pi**: el `Bridge` de `lib.rs` sigue siendo el de Pi.
//!   El motor se elige en el frontend (`src/lib/engine.ts`) y solo uno arranca.
//! - **El password nunca se registra**: se genera aquí, se devuelve por el invoke y
//!   no aparece en logs ni en eventos.
//!
//! Plan: `docs/plan-opencode.md` §3.3 y §6 (fases O0b–O1).

use serde::Serialize;
use serde_json::json;
use std::path::PathBuf;
use std::process::Stdio;
use std::sync::Arc;
use std::time::Duration;
use tauri::{AppHandle, Emitter, State};
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::{Child, ChildStdin, Command};
use tokio::sync::Mutex;

/// Versión empaquetada (`src-tauri/engines/bundled.json`, única fuente). Es el suelo
/// anti-downgrade (= la que se valida) y el mínimo que exige `binary_version`. El
/// frontend contrasta la real con `/api/info` (D-O11).
const BUNDLED_JSON: &str = include_str!("../engines/bundled.json");
const HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(30);
const VERSION_TIMEOUT: Duration = Duration::from_secs(20);
/// Margen para que el servidor cierre por EOF antes de matarlo.
const STOP_GRACE: Duration = Duration::from_secs(3);
/// Cada cuánto se comprueba si el proceso sigue vivo.
const WATCH_INTERVAL: Duration = Duration::from_millis(300);

/// Proceso del servidor de opencode y los datos que necesita el frontend.
pub struct Process {
    child: Child,
    /// Se **mantiene abierto** mientras la app vive: cerrarlo es la orden de salida.
    stdin: Option<ChildStdin>,
    url: String,
    password: String,
    version: String,
}

/// Estado del motor opencode (uno por aplicación).
#[derive(Default)]
pub struct OcState(pub Arc<Mutex<Option<Process>>>);

impl OcState {
    pub fn new() -> Self {
        Self::default()
    }
}

/// Respuesta de `oc_start`.
#[derive(Serialize, Clone)]
pub struct OcStart {
    pub url: String,
    /// Password del servidor (Basic auth). No se registra nunca.
    pub password: String,
    pub version: String,
}

/// Error accionable de `oc_start` (la UI muestra un mensaje según `kind`).
#[derive(Serialize, Debug)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum OcError {
    /// No se encontró el binario en ninguna de las rutas buscadas.
    NotFound { searched: Vec<String> },
    /// El binario responde una versión anterior a la mínima.
    VersionTooOld { found: String, min: String },
    /// `--version` no respondió o no se pudo ejecutar.
    VersionCheck { message: String },
    /// No se pudo lanzar el proceso.
    Spawn { message: String },
    /// El servidor no anunció `{"url":…}` a tiempo.
    HandshakeTimeout { seconds: u64, output: String },
    /// El proceso terminó antes de completar el arranque.
    Exited { code: Option<i32>, output: String },
}

// ---------------------------------------------------------------------------
// Comandos
// ---------------------------------------------------------------------------

/// Arranca el servidor de opencode (idempotente: si ya vive, devuelve sus datos).
#[tauri::command]
pub async fn oc_start(app: AppHandle, state: State<'_, OcState>) -> Result<OcStart, OcError> {
    let slot = state.0.clone();
    let mut guard = slot.lock().await;

    if let Some(p) = guard.as_ref() {
        return Ok(OcStart {
            url: p.url.clone(),
            password: p.password.clone(),
            version: p.version.clone(),
        });
    }

    let bin = resolve_binary().await?;
    let version = binary_version(&bin).await?;

    let password = random_password();
    let path_env = crate::sidecar_path().await;

    let mut command = Command::new(&bin);
    command
        .args(["serve", "--stdio", "--port", "0", "--hostname", "127.0.0.1"])
        .env("OPENCODE_PASSWORD", &password)
        .env("PATH", &path_env)
        // `current_dir` fijo: no heredar el cwd de `src-tauri/`. Las sesiones llevan
        // su propio `location.directory`, así que solo afecta a la config de arranque.
        .current_dir(home_dir())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    #[cfg(unix)]
    {
        // Grupo propio: el `killpg` de la parada alcanza también a LSP/MCP/dev servers.
        command.process_group(0);
    }

    eprintln!("[opencode] lanzando {}", bin.display());
    let mut child = command.spawn().map_err(|e| OcError::Spawn {
        message: format!("{}: {e}", bin.display()),
    })?;

    let stdin = child.stdin.take();
    let stdout = child.stdout.take();
    let stderr = child.stderr.take();

    // Handshake: primera línea de stdout que parsea como JSON con `url`.
    let (url, reader) = match stdout {
        Some(out) => handshake(out).await?,
        None => {
            return Err(OcError::Spawn {
                message: "el servidor no expone stdout".to_string(),
            })
        }
    };
    eprintln!("[opencode] escuchando en {url}");

    // Drenaje: si nadie lee, el pipe se llena y el servidor se bloquea.
    drain_stdout(app.clone(), reader);
    if let Some(err) = stderr {
        drain_stderr(err);
    }
    watch(app.clone(), slot.clone());

    *guard = Some(Process {
        child,
        stdin,
        url: url.clone(),
        password: password.clone(),
        version: version.clone(),
    });

    Ok(OcStart {
        url,
        password,
        version,
    })
}

/// Para el servidor (cerrar stdin → esperar → matar el grupo si no sale).
#[tauri::command]
pub async fn oc_stop(state: State<'_, OcState>) -> Result<(), String> {
    stop(&state.0, "comando").await;
    Ok(())
}

/// Parada ordenada, reutilizable desde `RunEvent::Exit`.
pub async fn stop(slot: &Arc<Mutex<Option<Process>>>, reason: &str) {
    let mut guard = slot.lock().await;
    let Some(mut process) = guard.take() else {
        return;
    };

    // 1) EOF: el servidor termina solo (medido: ~110 ms).
    process.stdin.take();
    if tokio::time::timeout(STOP_GRACE, process.child.wait())
        .await
        .is_ok()
    {
        eprintln!("[opencode] parado por EOF (origen: {reason})");
        return;
    }

    // 2) No salió: matar el grupo entero (nunca `start_kill()` directo: SIGKILL a
    //    SQLite WAL en mitad de una escritura es lo que queremos evitar de normal,
    //    pero aquí ya se agotó el margen de gracia).
    eprintln!("[opencode] no salió en {} s; matando el grupo", STOP_GRACE.as_secs());
    #[cfg(unix)]
    if let Some(pid) = process.child.id() {
        unsafe {
            libc::kill(-(pid as i32), libc::SIGKILL);
        }
    }
    #[cfg(not(unix))]
    {
        let _ = process.child.start_kill();
    }
    let _ = process.child.wait().await;
}

// ---------------------------------------------------------------------------
// Resolución del binario y versión
// ---------------------------------------------------------------------------

/// Busca el binario: `OPENCODE_BIN` → junto al ejecutable → `binaries/` (dev) → PATH.
async fn resolve_binary() -> Result<PathBuf, OcError> {
    let mut searched: Vec<String> = Vec::new();

    if let Ok(value) = std::env::var("OPENCODE_BIN") {
        let path = PathBuf::from(&value);
        if path.is_file() {
            return Ok(path);
        }
        searched.push(format!("OPENCODE_BIN={value} (no existe)"));
    }

    if let Some(Some(dir)) = crate::EXE_DIR.get() {
        let candidate = dir.join("opencode");
        if candidate.is_file() {
            return Ok(candidate);
        }
        searched.push(candidate.display().to_string());
    }

    if let Some(triple) = crate::host_triple() {
        if let Ok(cwd) = std::env::current_dir() {
            for base in [cwd.join("src-tauri/binaries"), cwd.join("binaries")] {
                let candidate = base.join(format!("opencode-{triple}"));
                if candidate.is_file() {
                    return Ok(candidate);
                }
                searched.push(candidate.display().to_string());
            }
        }
    }

    if let Ok(path_env) = std::env::var("PATH") {
        for dir in path_env.split(':').filter(|s| !s.is_empty()) {
            let candidate = PathBuf::from(dir).join("opencode");
            if candidate.is_file() {
                return Ok(candidate);
            }
            searched.push(candidate.display().to_string());
        }
    }

    Err(OcError::NotFound { searched })
}

/// Ejecuta `opencode --version` y exige `opencode vX.Y.Z` ≥ la versión fijada.
/// Versión empaquetada leída de `bundled.json`. Un test comprueba que el JSON es válido.
pub(crate) fn bundled_version() -> String {
    let bundled: serde_json::Value =
        serde_json::from_str(BUNDLED_JSON).expect("engines/bundled.json no es JSON válido");
    bundled["opencode"]["version"].as_str().unwrap_or_default().to_string()
}

/// Ejecuta `opencode --version` y exige `opencode vX.Y.Z` ≥ la versión empaquetada.
async fn binary_version(bin: &PathBuf) -> Result<String, OcError> {
    let bundled = bundled_version();
    let output = match tokio::time::timeout(VERSION_TIMEOUT, Command::new(bin).arg("--version").output()).await {
        Ok(Ok(output)) => output,
        Ok(Err(e)) => {
            return Err(OcError::VersionCheck {
                message: format!("{}: {e}", bin.display()),
            })
        }
        Err(_) => {
            return Err(OcError::VersionCheck {
                message: format!(
                    "{}: `--version` no respondió en {} s",
                    bin.display(),
                    VERSION_TIMEOUT.as_secs()
                ),
            })
        }
    };

    let text = String::from_utf8_lossy(&output.stdout).trim().to_string();
    let found = text
        .strip_prefix("opencode v")
        .or_else(|| text.strip_prefix("opencode "))
        .unwrap_or(&text)
        .trim()
        .to_string();

    if compare_versions(&found, &bundled).is_lt() {
        return Err(OcError::VersionTooOld {
            found,
            min: bundled,
        });
    }
    if found != bundled {
        eprintln!("[opencode] aviso: versión {found} distinta de la empaquetada {bundled}");
    }
    Ok(found)
}

/// Compara `a.b.c` numéricamente (sin dependencias); lo no numérico cuenta como 0.
fn compare_versions(a: &str, b: &str) -> std::cmp::Ordering {
    let parse = |v: &str| -> (u64, u64, u64) {
        let mut it = v.split(['.', '-', '+']);
        let mut next = || {
            it.next()
                .map(|p| p.trim().parse::<u64>().unwrap_or(0))
                .unwrap_or(0)
        };
        (next(), next(), next())
    };
    parse(a).cmp(&parse(b))
}

// ---------------------------------------------------------------------------
// Handshake, drenaje y supervisión
// ---------------------------------------------------------------------------

/// Lee stdout hasta la línea `{"url":"…"}` y devuelve el lector para seguir drenando.
async fn handshake(
    stdout: tokio::process::ChildStdout,
) -> Result<(String, BufReader<tokio::process::ChildStdout>), OcError> {
    let mut reader = BufReader::new(stdout);
    let mut collected = String::new();

    let read = tokio::time::timeout(HANDSHAKE_TIMEOUT, async {
        loop {
            let mut line = String::new();
            let n = match reader.read_line(&mut line).await {
                Ok(n) => n,
                Err(e) => return Err(EarlyExit::Io(e.to_string())),
            };
            if n == 0 {
                return Err(EarlyExit::Closed);
            }
            let trimmed = line.trim();
            if trimmed.is_empty() {
                continue;
            }
            if let Ok(value) = serde_json::from_str::<serde_json::Value>(trimmed) {
                if let Some(url) = value.get("url").and_then(|v| v.as_str()) {
                    return Ok(url.to_string());
                }
            }
            // Ruido antes del handshake: se guarda para el mensaje de error.
            if collected.len() < 2000 {
                collected.push_str(trimmed);
                collected.push('\n');
            }
        }
    })
    .await;

    match read {
        Ok(Ok(url)) => Ok((url, reader)),
        Ok(Err(EarlyExit::Closed)) => Err(OcError::Exited {
            code: None,
            output: collected,
        }),
        Ok(Err(EarlyExit::Io(message))) => Err(OcError::Exited {
            code: None,
            output: format!("{message}\n{collected}"),
        }),
        Err(_) => Err(OcError::HandshakeTimeout {
            seconds: HANDSHAKE_TIMEOUT.as_secs(),
            output: collected,
        }),
    }
}

enum EarlyExit {
    Closed,
    Io(String),
}

/// Sigue leyendo stdout después del handshake (solo trazas; el protocolo es HTTP).
fn drain_stdout(app: AppHandle, mut reader: BufReader<tokio::process::ChildStdout>) {
    tauri::async_runtime::spawn(async move {
        let mut line = String::new();
        loop {
            line.clear();
            match reader.read_line(&mut line).await {
                Ok(0) => break,
                Ok(_) => {
                    let trimmed = line.trim();
                    if !trimmed.is_empty() {
                        eprintln!("[opencode] {trimmed}");
                    }
                }
                Err(_) => break,
            }
        }
        let _ = app.emit("oc://stdout-closed", json!({}));
    });
}

fn drain_stderr(stderr: tokio::process::ChildStderr) {
    tauri::async_runtime::spawn(async move {
        let mut reader = BufReader::new(stderr);
        let mut line = String::new();
        loop {
            line.clear();
            match reader.read_line(&mut line).await {
                Ok(0) => break,
                Ok(_) => {
                    let trimmed = line.trim();
                    if !trimmed.is_empty() {
                        eprintln!("[opencode] {trimmed}");
                    }
                }
                Err(_) => break,
            }
        }
    });
}

/// Vigila la salida del proceso y emite `oc://exited` con el código.
fn watch(app: AppHandle, slot: Arc<Mutex<Option<Process>>>) {
    tauri::async_runtime::spawn(async move {
        loop {
            tokio::time::sleep(WATCH_INTERVAL).await;
            let mut guard = slot.lock().await;
            if guard.is_none() {
                // `oc_stop` ya lo retiró: no hay nada que vigilar.
                return;
            }
            let status = guard
                .as_mut()
                .and_then(|p| p.child.try_wait().ok().flatten());
            let Some(status) = status else {
                drop(guard);
                continue;
            };
            guard.take();
            drop(guard);

            let code = status.code();
            eprintln!("[opencode] el servidor terminó (código {code:?})");
            let _ = app.emit("oc://exited", json!({ "code": code }));
            return;
        }
    });
}

// ---------------------------------------------------------------------------
// Utilidades
// ---------------------------------------------------------------------------

fn home_dir() -> PathBuf {
    std::env::var("HOME")
        .ok()
        .map(PathBuf::from)
        .filter(|p| p.is_dir())
        .unwrap_or_else(std::env::temp_dir)
}

/// 32 bytes de `/dev/urandom` en base64url (sin dependencias nuevas).
fn random_password() -> String {
    let mut bytes = [0u8; 32];
    #[cfg(unix)]
    {
        use std::io::Read;
        if let Ok(mut file) = std::fs::File::open("/dev/urandom") {
            if file.read_exact(&mut bytes).is_ok() {
                return base64url(&bytes);
            }
        }
    }
    // Sin /dev/urandom (no debería pasar en Linux/macOS): semilla del reloj.
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    for (i, slot) in bytes.iter_mut().enumerate() {
        *slot = ((nanos >> ((i % 16) * 8)) as u8) ^ (i as u8).wrapping_mul(31);
    }
    base64url(&bytes)
}

fn base64url(bytes: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let b = [chunk[0], *chunk.get(1).unwrap_or(&0), *chunk.get(2).unwrap_or(&0)];
        out.push(TABLE[(b[0] >> 2) as usize] as char);
        out.push(TABLE[(((b[0] & 0b11) << 4) | (b[1] >> 4)) as usize] as char);
        if chunk.len() > 1 {
            out.push(TABLE[(((b[1] & 0b1111) << 2) | (b[2] >> 6)) as usize] as char);
        }
        if chunk.len() > 2 {
            out.push(TABLE[(b[2] & 0b111111) as usize] as char);
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bundled_json_es_valido() {
        let v = bundled_version();
        assert!(compare_versions(&v, "0.0.0").is_gt(), "versión empaquetada inválida: {v:?}");
    }

    #[test]
    fn base64url_sin_padding() {
        assert_eq!(base64url(b""), "");
        assert_eq!(base64url(b"f"), "Zg");
        assert_eq!(base64url(b"fo"), "Zm8");
        assert_eq!(base64url(b"foo"), "Zm9v");
        assert_eq!(base64url(&[0xfb, 0xff]), "-_8");
    }

    #[test]
    fn password_de_32_bytes() {
        let pw = random_password();
        assert_eq!(pw.len(), 43, "32 bytes en base64url son 43 caracteres");
        assert!(!pw.contains('='));
    }
}
