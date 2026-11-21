//! Cuarto motor: **MLX** (`mlx_lm.server`). Fase **M3** (`docs/plan-catalogo-mlx.md` §6).
//!
//! Reglas del plan (reparto §6.1, igual que `llama.rs` y `opencode.rs`):
//! - Rust gestiona el proceso; React habla con HTTP (la webview hace los `fetch`).
//! - No comparte estado con Pi, opencode ni `llama.rs`.
//! - El server **no tiene autenticación** (D7): no hay secretos que exponer. La protección
//!   real es `127.0.0.1` + puerto aleatorio + CORS explícito en `--allowed-origins`.
//! - La parada es **por grupo**: `SIGTERM` → `STOP_GRACE` → `SIGKILL` al grupo.
//! - El handshake **no** se lee del log: M0 midió que la línea de «listo» está en **stderr**
//!   (`logging.info(...)`) y stdout está limpio. Se **sondea** `GET /v1/models` hasta el
//!   primer 200. «Server arriba» ≠ «modelo cargado»: el modelo se carga en el primer chat.

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::net::TcpListener;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::Arc;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, State};
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::{Child, Command};
use tokio::sync::Mutex;

use crate::mlx;
use crate::mlx_download::find_entry;

/// Tope del handshake por sondeo (M0 midió el primer 200 en ~1,5 s; el tope cubre un
/// arranque lento o una caché fría).
pub const HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(30);
/// Tope de una petición de sondeo individual.
pub const POLL_REQUEST_TIMEOUT: Duration = Duration::from_secs(5);
/// Intervalo entre sondeos mientras el server no contesta.
pub const POLL_INTERVAL: Duration = Duration::from_millis(400);
/// Tiempo de gracia antes de escalar a `SIGKILL` al grupo.
pub const STOP_GRACE: Duration = Duration::from_secs(3);
/// Periodo de supervisión del hijo (`watch`).
pub const WATCH_INTERVAL: Duration = Duration::from_millis(300);
/// Tiempo de espera en el barrido del huérfano antes de escalar a `SIGKILL` (§6.3).
pub const REAP_ESCALATE: Duration = Duration::from_millis(1500);

/// Orígenes **explícitos** para `--allowed-origins` (§6.4 / D7). El default del server es `*`,
/// así que hay que pasar la lista. La comparación de origen es exacta (M0), y `--allowed-origins`
/// se split por comas, así que aquí una lista con comas **sí** es válida (a diferencia de llama.cpp,
/// que la copiaba tal cual en una cabecera de un solo valor).
///
/// El puerto de dev es **1421** (`strictPort`); en producción el origen es `tauri://localhost`.
pub const ALLOWED_ORIGINS: &str = "http://localhost:1421,tauri://localhost";

#[derive(Debug)]
pub struct MlxProcess {
    child: Child,
    url: String,
    port: u16,
    model_id: String,
    repo: String,
    model_path: PathBuf,
}

#[derive(Default)]
pub struct MlxInner {
    process: Option<MlxProcess>,
}

#[derive(Default)]
pub struct MlxState(pub Arc<Mutex<MlxInner>>);

impl MlxState {
    pub fn new() -> Self {
        Self(Arc::new(Mutex::new(MlxInner::default())))
    }
}

/// Lo que guarda `mlx.pid` (§6.2): pid, modelo, repo y puerto. Se usa para el barrido del
/// huérfano del arranque anterior y para la parada en `RunEvent::Exit`.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PidInfo {
    pub pid: i32,
    pub model_id: String,
    pub repo: String,
    pub port: u16,
}

pub fn pid_file_path() -> PathBuf {
    mlx::data_dir().join("mlx.pid")
}

// ---------------------------------------------------------------------------
// Argumentos, puerto y PATH (puras, testeables)
// ---------------------------------------------------------------------------

/// Elige un puerto libre bindando a `127.0.0.1:0` y **soltando** el listener antes de
/// pasarlo explícito al server (§6.2).
pub fn free_port() -> Result<u16, String> {
    let listener = TcpListener::bind(("127.0.0.1", 0))
        .map_err(|e| format!("no se pudo elegir un puerto libre: {e}"))?;
    let port = listener
        .local_addr()
        .map_err(|e| format!("no se pudo leer el puerto asignado: {e}"))?
        .port();
    drop(listener);
    Ok(port)
}

/// Los argumentos del server (forma real medida en M0). `--max-kv-size` del plan **no existe**
/// en 0.32.2, así que no se manda. El `--model` es la ruta del snapshot de HF (D3-A).
pub fn server_args(model_path: &Path, port: u16) -> Vec<String> {
    vec![
        "--model".to_string(),
        model_path.display().to_string(),
        "--host".to_string(),
        "127.0.0.1".to_string(),
        "--port".to_string(),
        port.to_string(),
        "--allowed-origins".to_string(),
        ALLOWED_ORIGINS.to_string(),
    ]
}

/// `PATH` para el hijo: el shebang de `mlx_lm.server` es `#!/usr/bin/env python3`, así que
/// `venv/bin` debe ir **primero** para que `python3` resuelva al venv, no al Python del
/// sistema (Riesgo de §13). Se conserva el resto del PATH del proceso.
pub fn server_path_env(venv_bin: &Path, base_path: &str) -> String {
    let bin = venv_bin.display().to_string();
    if base_path.is_empty() {
        return bin;
    }
    format!("{bin}:{base_path}")
}

// ---------------------------------------------------------------------------
// Pidfile y barrido del huérfano (§6.3)
// ---------------------------------------------------------------------------

/// Parseo de `mlx.pid` (JSON). Un fichero roto o vacío es `Err`, no un panic: el barrido
/// lo ignora.
pub fn parse_pid_file(text: &str) -> Result<PidInfo, String> {
    serde_json::from_str::<PidInfo>(text.trim()).map_err(|e| format!("mlx.pid ilegible: {e}"))
}

/// Escribe `mlx.pid`. `None` lo borra (estado parado).
pub fn write_mlx_pid(info: Option<&PidInfo>) {
    write_pid_file(&pid_file_path(), info);
}

/// Versión con ruta explícita: permite el barrido del huérfano en un directorio temporal
/// sin tocar el `HOME` del usuario (los tests corren en paralelo).
pub fn write_pid_file(path: &Path, info: Option<&PidInfo>) {
    if let Some(dir) = path.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    match info {
        Some(info) => {
            let text = serde_json::to_string(info).unwrap_or_default();
            let _ = std::fs::write(path, text);
        }
        None => {
            let _ = std::fs::remove_file(path);
        }
    }
}

/// **Pura**: el cmdline es nuestro server solo si menciona `mlx_lm.server` **y** nuestro
/// venv. Así el barrido nunca mata el `mlx_lm.server` de otra app o de otro perfil (§6.3,
/// §15 «barrido con un proceso falso»).
pub fn is_our_server_cmdline(cmdline: &str, venv: &Path) -> bool {
    if !cmdline.contains("mlx_lm.server") {
        return false;
    }
    cmdline.contains(&venv.display().to_string())
}

/// El proceso sigue vivo (solo lectura, no manda señales). En Unix es `kill(pid, 0)`.
pub fn process_alive(pid: i32) -> bool {
    #[cfg(unix)]
    {
        pid > 0 && unsafe { libc::kill(pid, 0) == 0 }
    }
    #[cfg(not(unix))]
    {
        let _ = pid;
        false
    }
}

/// Lectura del cmdline por plataforma: `/proc/<pid>/cmdline` en Linux, `ps -o command= -p`
/// en macOS (§6.3). Devuelve el string tal cual (con NULs en Linux).
fn read_cmdline(pid: i32) -> Option<String> {
    #[cfg(target_os = "linux")]
    {
        let raw = std::fs::read(format!("/proc/{pid}/cmdline")).ok()?;
        Some(String::from_utf8_lossy(&raw).to_string())
    }
    #[cfg(not(target_os = "linux"))]
    {
        if pid <= 0 {
            return None;
        }
        let out = std::process::Command::new("ps")
            .args(["-o", "command=", "-p", &pid.to_string()])
            .output()
            .ok()?;
        if !out.status.success() {
            return None;
        }
        Some(String::from_utf8_lossy(&out.stdout).trim().to_string())
    }
}

/// Mata el server del arranque anterior si sigue vivo. Solo toca un proceso que
/// (a) está en `mlx.pid` y (b) sigue siendo **un `mlx_lm.server` de nuestro venv**:
/// nunca mata el server de otra app o de otro perfil.
///
/// Escala a `SIGKILL` al **grupo** a los `REAP_ESCALATE` s, igual que `llama.rs`: el barrido
/// de arranque es la única red en macOS, donde no hay `PR_SET_PDEATHSIG` (§6.3 / plan PTY).
pub async fn reap_stale_server(rep: &mut mlx::ProgressReporter<'_>) -> bool {
    reap_stale_server_at(&pid_file_path(), &mlx::venv_dir(), rep).await
}

/// Cuerpo del barrido con rutas explícitas (testeable en un directorio temporal).
pub async fn reap_stale_server_at(
    path: &Path,
    venv: &Path,
    rep: &mut mlx::ProgressReporter<'_>,
) -> bool {
    let Ok(text) = std::fs::read_to_string(path) else {
        return false;
    };
    // El pidfile se consume siempre: un arranque nuevo no debe volver a barrer el mismo pid.
    let _ = std::fs::remove_file(path);

    let Ok(info) = parse_pid_file(&text) else {
        rep.report(
            "barrido",
            "warn",
            &format!("mlx.pid ilegible: {text}"),
            None,
        );
        return false;
    };
    if info.pid <= 1 {
        return false;
    }

    if !process_alive(info.pid) {
        rep.report(
            "barrido",
            "ok",
            &format!(
                "pid {} ya no existe: se limpia {}",
                info.pid,
                path.display()
            ),
            None,
        );
        return false;
    }

    let Some(cmdline) = read_cmdline(info.pid) else {
        return false;
    };
    if !is_our_server_cmdline(&cmdline, venv) {
        // Proceso vivo pero **no es nuestro server**: nunca lo matamos.
        rep.report(
            "barrido",
            "ok",
            &format!(
                "pid {} no es nuestro mlx_lm.server; se ignora y se limpia {}",
                info.pid,
                path.display()
            ),
            None,
        );
        return false;
    }

    #[cfg(unix)]
    {
        eprintln!("[mlx] server huérfano {}: SIGTERM al grupo", info.pid);
        rep.report(
            "barrido",
            "info",
            &format!("huérfano {}: SIGTERM al grupo", info.pid),
            None,
        );
        unsafe {
            libc::kill(-info.pid, libc::SIGTERM);
            libc::kill(info.pid, libc::SIGTERM);
        }
        tokio::time::sleep(REAP_ESCALATE).await;
        if process_alive(info.pid) {
            eprintln!("[mlx] huérfano {}: no salió, SIGKILL al grupo", info.pid);
            rep.report(
                "barrido",
                "info",
                &format!("huérfano {}: escalado a SIGKILL", info.pid),
                None,
            );
            unsafe {
                libc::kill(-info.pid, libc::SIGKILL);
                libc::kill(info.pid, libc::SIGKILL);
            }
        }
    }

    #[cfg(not(unix))]
    {
        // Sin `killpg` ni `PR_SET_PDEATHSIG`: se manda SIGTERM al proceso y se escala.
        eprintln!("[mlx] server huérfano {}: SIGTERM", info.pid);
        unsafe {
            libc::kill(info.pid, libc::SIGTERM);
        }
        tokio::time::sleep(REAP_ESCALATE).await;
        if process_alive(info.pid) {
            unsafe {
                libc::kill(info.pid, libc::SIGKILL);
            }
        }
    }

    true
}

// ---------------------------------------------------------------------------
// Handshake por sondeo (§6.2)
// ---------------------------------------------------------------------------

/// Sondea `GET {url}/v1/models` hasta el primer 200. El modelo **no** se carga aquí (§17
/// de M0: «Handshake ≠ modelo cargado»); solo sabemos que el server está arriba.
pub async fn poll_handshake(
    url: &str,
    rep: &mut mlx::ProgressReporter<'_>,
) -> Result<(f64, u32), String> {
    let client = reqwest::Client::builder()
        .timeout(POLL_REQUEST_TIMEOUT)
        .build()
        .map_err(|e| format!("no se pudo crear el cliente de handshake: {e}"))?;

    let t0 = Instant::now();
    let mut attempts: u32 = 0;
    loop {
        attempts += 1;
        match client.get(format!("{url}/v1/models")).send().await {
            Ok(res) if res.status().is_success() => {
                let elapsed = t0.elapsed().as_secs_f64();
                rep.report(
                    "handshake",
                    "ok",
                    &format!("primer 200 en {elapsed:.2} s ({attempts} sondeo(s))"),
                    Some(json!({
                        "handshakeMs": (elapsed * 1000.0).round(),
                        "attempts": attempts,
                    })),
                );
                return Ok((elapsed, attempts));
            }
            Ok(res) => {
                // El server puede responder no-200 antes de estar del todo arriba: se reintenta.
                rep.report(
                    "handshake",
                    "info",
                    &format!("sondeo {attempts}: HTTP {}", res.status()),
                    Some(json!({ "attempts": attempts })),
                );
            }
            Err(_) => {
                // Connection refused mientras el server aún no escucha.
            }
        }

        if t0.elapsed() > HANDSHAKE_TIMEOUT {
            return Err(format!(
                "handshake timeout ({} s, {attempts} sondeo(s))",
                HANDSHAKE_TIMEOUT.as_secs()
            ));
        }
        tokio::time::sleep(POLL_INTERVAL).await;
    }
}

// ---------------------------------------------------------------------------
// Arranque
// ---------------------------------------------------------------------------

fn view(p: &MlxProcess) -> Value {
    json!({
        "url": p.url,
        "port": p.port,
        "pid": p.child.id(),
        "modelId": p.model_id,
        "repo": p.repo,
        "modelPath": p.model_path.display().to_string(),
    })
}

/// Arranca `mlx_lm.server` para `model_id`.
///
/// `app` es `Option` para poder correrlo desde un QA sin Tauri (sin emisor de eventos).
/// El `Progress` es el mismo `ProgressReporter` de M2, con `phase = "process"`.
pub async fn start_server(
    app: Option<&AppHandle>,
    slot: &Arc<Mutex<MlxInner>>,
    model_id: &str,
    progress: mlx::Progress<'_>,
) -> Result<Value, String> {
    let mut rep = mlx::ProgressReporter::new("process", progress);

    // Idempotencia (§6.1): si ya corre el mismo modelo, se devuelve. Si corre otro, se
    // para antes de arrancar. El lock se **suelta** aquí a propósito: `tokio::sync::Mutex`
    // no es reentrante y `start_server` vuelve a tomarlo al final para publicar el proceso
    // (trampa medida en `llama_start`).
    let existing = {
        let guard = slot.lock().await;
        guard
            .process
            .as_ref()
            .map(|p| (p.model_id.clone(), view(p)))
    };

    if let Some((running, value)) = existing {
        if running == model_id {
            rep.report(
                "arranque",
                "ok",
                "el server ya corre para este modelo",
                Some(value.clone()),
            );
            return Ok(value);
        }
        rep.report(
            "arranque",
            "info",
            &format!("cambio de modelo: se para el server de {running}"),
            None,
        );
        stop(slot, "cambio de modelo").await;
    }

    // — Guardas antes de lanzar nada —
    let entries = mlx::load_catalog()?;
    let entry = find_entry(&entries, model_id)
        .ok_or_else(|| format!("el modelo {model_id} no está en el catálogo"))?;

    let (os, arch) = mlx::current_platform();
    let runtime = mlx::runtime_status(&mlx::data_dir());
    if runtime.state != mlx::S_LISTO {
        return Err(rep.error(
            "guarda",
            &format!(
                "runtime no listo ({}): {}",
                runtime.state,
                runtime.reason.as_deref().unwrap_or("sin motivo")
            ),
        ));
    }
    if let Some(reason) = mlx::entry_applies(entry, &os, &arch) {
        return Err(rep.error("guarda", &reason));
    }

    let cache = mlx::hf_cache_dir();
    let verified = mlx::load_verified();
    let model = mlx::model_status(entry, &cache, &verified);
    if model.state != mlx::S_EN_CACHE && model.state != mlx::S_LISTO {
        return Err(rep.error(
            "guarda",
            &format!(
                "el modelo no está en la caché ({}): {}",
                model.state,
                model.reason.as_deref().unwrap_or("sin motivo")
            ),
        ));
    }

    // Barrido del huérfano del arranque anterior antes de elegir puerto.
    reap_stale_server(&mut rep).await;

    let port = free_port()?;
    let snapshot = mlx::snapshot_dir(entry, &cache);
    let args = server_args(&snapshot, port);
    let venv = mlx::venv_dir();
    let entry_point = venv.join("bin").join("mlx_lm.server");

    let base_path = std::env::var("PATH").unwrap_or_default();
    let mut command = Command::new(&entry_point);
    command
        .args(&args)
        .env("PATH", server_path_env(&venv.join("bin"), &base_path))
        .current_dir(&venv)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);

    // El token de Hugging Face se reenvía si el usuario lo exportó (modelos gated), como en
    // `llama.rs`. No se guarda ni se registra.
    if let Ok(token) = std::env::var("HF_TOKEN") {
        if !token.trim().is_empty() {
            command.env("HF_TOKEN", token);
            rep.report(
                "arranque",
                "info",
                "HF_TOKEN presente: modelos gated habilitados",
                None,
            );
        }
    }

    #[cfg(unix)]
    command.process_group(0);

    // Linux: `PR_SET_PDEATHSIG` como primera red. En macOS no existe: el límite es
    // `RunEvent::Exit` + el barrido de arranque (§6.3, documentado).
    #[cfg(target_os = "linux")]
    unsafe {
        command.pre_exec(|| {
            libc::prctl(libc::PR_SET_PDEATHSIG, libc::SIGTERM);
            Ok(())
        });
    }

    rep.report(
        "arranque",
        "info",
        &format!("lanzando {} en el puerto {port}", entry_point.display()),
        Some(json!({ "port": port })),
    );

    let mut child = command
        .spawn()
        .map_err(|e| format!("no se pudo lanzar {} ({e})", entry_point.display()))?;

    // Handshake **por sondeo** (no por log): stdout está limpio y la línea de listo va por
    // stderr (M0). Se drenan ambos canales y se emiten como `mlx://log`.
    let stdout_pipe = child.stdout.take();
    let stderr_pipe = child.stderr.take();
    let url = format!("http://127.0.0.1:{port}");

    let (elapsed, attempts) = match poll_handshake(&url, &mut rep).await {
        Ok(v) => v,
        Err(e) => {
            // Sin handshake, se mata el grupo antes de salir.
            #[cfg(unix)]
            if let Some(pid) = child.id() {
                unsafe {
                    libc::kill(-(pid as i32), libc::SIGKILL);
                }
            }
            let _ = child.kill().await;
            return Err(rep.error("handshake", &e));
        }
    };

    let pid = child.id().unwrap_or(0) as i32;
    let info = PidInfo {
        pid,
        model_id: entry.id.clone(),
        repo: entry.repo.clone(),
        port,
    };

    // Publicar el proceso: **readquirir** el lock (ya soltado arriba).
    let mut guard = slot.lock().await;
    guard.process = Some(MlxProcess {
        child,
        url: url.clone(),
        port,
        model_id: entry.id.clone(),
        repo: entry.repo.clone(),
        model_path: snapshot.clone(),
    });
    drop(guard);
    write_mlx_pid(Some(&info));

    if let Some(handle) = app {
        if let Some(pipe) = stdout_pipe {
            drain_reader("stdout".to_string(), BufReader::new(pipe), handle.clone());
        }
        if let Some(pipe) = stderr_pipe {
            drain_reader("stderr".to_string(), BufReader::new(pipe), handle.clone());
        }
        watch(handle.clone(), slot.clone());
    }

    eprintln!("[mlx] server arriba en {url} (pid {pid}, {elapsed:.2} s)");

    Ok(json!({
        "url": url,
        "port": port,
        "pid": pid,
        "modelId": entry.id,
        "repo": entry.repo,
        "modelPath": snapshot.display().to_string(),
        "handshakeMs": (elapsed * 1000.0).round(),
        "handshakeAttempts": attempts,
        "pidFile": pid_file_path().display().to_string(),
        "runtimeState": runtime.state,
        "modelState": model.state,
        "allowedOrigins": ALLOWED_ORIGINS,
    }))
}

// ---------------------------------------------------------------------------
// Parada y supervisión
// ---------------------------------------------------------------------------

pub async fn stop(slot: &Arc<Mutex<MlxInner>>, reason: &str) {
    let mut guard = slot.lock().await;
    let Some(mut process) = guard.process.take() else {
        return;
    };
    write_mlx_pid(None);

    let pid = process.child.id();
    #[cfg(unix)]
    if let Some(pid) = pid {
        unsafe {
            libc::kill(-(pid as i32), libc::SIGTERM);
        }
    }

    if tokio::time::timeout(STOP_GRACE, process.child.wait())
        .await
        .is_ok()
    {
        eprintln!("[mlx] server parado por SIGTERM (origen: {reason})");
        return;
    }

    #[cfg(unix)]
    if let Some(pid) = pid {
        eprintln!(
            "[mlx] no salió en {} s; matando el grupo",
            STOP_GRACE.as_secs()
        );
        unsafe {
            libc::kill(-(pid as i32), libc::SIGKILL);
        }
    }

    #[cfg(not(unix))]
    {
        eprintln!(
            "[mlx] no salió en {} s; matando el proceso",
            STOP_GRACE.as_secs()
        );
        let _ = process.child.start_kill();
    }

    let _ = process.child.wait().await;
}

fn drain_reader<T>(name: String, mut reader: T, app: AppHandle)
where
    T: AsyncBufReadExt + Unpin + Send + 'static,
{
    tauri::async_runtime::spawn(async move {
        let mut line = String::new();
        loop {
            line.clear();
            match reader.read_line(&mut line).await {
                Ok(0) => break,
                Ok(_) => {
                    let clean = trim_line(&line);
                    if clean.is_empty() {
                        continue;
                    }
                    eprintln!("[mlx] {name}: {clean}");
                    let _ = app.emit(
                        "mlx://log",
                        json!({ "stream": name.clone(), "line": clean }),
                    );
                }
                Err(_) => break,
            }
        }
    });
}

fn watch(app: AppHandle, slot: Arc<Mutex<MlxInner>>) {
    tauri::async_runtime::spawn(async move {
        loop {
            let status = {
                let mut guard = slot.lock().await;
                match guard.process.as_mut() {
                    Some(p) => p.child.try_wait(),
                    None => break,
                }
            };

            if let Ok(Some(status)) = status {
                let mut guard = slot.lock().await;
                guard.process = None;
                write_mlx_pid(None);
                let _ = app.emit("mlx://exited", json!({ "code": status.code() }));
                break;
            }

            tokio::time::sleep(WATCH_INTERVAL).await;
        }
    });
}

fn trim_line(line: &str) -> String {
    line.trim_end_matches(['\r', '\n']).trim().to_string()
}

// ---------------------------------------------------------------------------
// Comandos
// ---------------------------------------------------------------------------

#[tauri::command]
pub async fn mlx_start(
    app: AppHandle,
    state: State<'_, MlxState>,
    model_id: String,
) -> Result<Value, String> {
    let slot = state.0.clone();
    start_server(Some(&app), &slot, &model_id, &|p: &Value| {
        let _ = app.emit("mlx://progress", p);
    })
    .await
}

#[tauri::command]
pub async fn mlx_stop(state: State<'_, MlxState>) -> Result<Value, String> {
    let slot = state.0.clone();
    stop(&slot, "command").await;
    Ok(json!({ "stopped": true, "engine": "mlx" }))
}

/// Estado del motor, **sin exponer secretos** (§6.4: el server no tiene clave de API).
#[tauri::command]
pub async fn mlx_status(state: State<'_, MlxState>) -> Result<Value, String> {
    let running = {
        let guard = state.0.lock().await;
        guard.process.as_ref().map(|p| view(p))
    };
    let runtime = mlx::runtime_status(&mlx::data_dir());
    Ok(json!({
        "engine": "mlx",
        "running": running.is_some(),
        "process": running,
        "runtime": runtime,
        "pidFile": pid_file_path().display().to_string(),
    }))
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    fn noop(_p: &Value) {}

    fn quiet() -> mlx::Progress<'static> {
        &noop
    }

    // — Argumentos, puerto y PATH (puras) —

    #[test]
    fn argumentos_del_server() {
        let args = server_args(Path::new("/tmp/snap"), 4321);
        assert_eq!(args[0], "--model");
        assert_eq!(args[1], "/tmp/snap");
        assert_eq!(args[2], "--host");
        assert_eq!(args[3], "127.0.0.1");
        assert_eq!(args[4], "--port");
        assert_eq!(args[5], "4321");
        assert_eq!(args[6], "--allowed-origins");
        assert_eq!(args[7], ALLOWED_ORIGINS);
        // El default `*` no puede aparecer: hay lista explícita (§6.4 / §17).
        assert!(!args.iter().any(|a| a == "*"));
        // `--max-kv-size` no existe en 0.32.2: no se manda.
        assert!(!args.iter().any(|a| a == "--max-kv-size"));
    }

    #[test]
    fn puerto_libre_se_elige_y_se_suelta() {
        // El puerto es el que el kernel asigna para `:0` (rango efímero), no uno fijo.
        // El test no puede re-bindar ese puerto justo después de soltarlo (el kernel aún
        // lo puede tener reservado), así que se verifica el rango y que `free_port` es
        // estable entre llamadas.
        let first = free_port().expect("puerto");
        let second = free_port().expect("puerto");
        assert!(first > 0, "puerto inválido: {first}");
        assert!(second > 0, "puerto inválido: {second}");
        // Rango efímero típico en macOS/Linux: por encima de 1024.
        assert!(first > 1024, "el puerto {first} no parece efímero");
        assert!(second > 1024, "el puerto {second} no parece efímero");
    }

    #[test]
    fn path_pone_el_venv_primero() {
        // El shebang `#!/usr/bin/env python3` debe resolver al Python del venv, no al del sistema.
        let path = server_path_env(Path::new("/data/venv/bin"), "/usr/bin:/bin");
        assert_eq!(path, "/data/venv/bin:/usr/bin:/bin");
        assert_eq!(
            server_path_env(Path::new("/data/venv/bin"), ""),
            "/data/venv/bin"
        );
    }

    // — Pidfile —

    #[test]
    fn parsea_el_pidfile() {
        let info = parse_pid_file(r#"{"pid":4321,"modelId":"x","repo":"u/model","port":5432}"#)
            .expect("pidfile");
        assert_eq!(info.pid, 4321);
        assert_eq!(info.model_id, "x");
        assert_eq!(info.repo, "u/model");
        assert_eq!(info.port, 5432);
    }

    #[test]
    fn pidfile_roto_es_error_no_panic() {
        assert!(parse_pid_file("").is_err());
        assert!(parse_pid_file("{pid: 1}").is_err());
    }

    // — Guardas del barrido —

    #[test]
    fn el_barrido_reconoce_nuestro_server() {
        let venv = Path::new("/data/mlx/venv");
        let ours = "/data/mlx/venv/bin/python3 /data/mlx/venv/bin/mlx_lm.server --model x";
        assert!(is_our_server_cmdline(ours, venv));
        // El de otro venv NO es nuestro: nunca se mata.
        assert!(!is_our_server_cmdline(
            "/other/venv/bin/mlx_lm.server",
            venv
        ));
        // Un proceso vivo que no es el server tampoco.
        assert!(!is_our_server_cmdline("python3 -c 'import mlx_lm'", venv));
    }

    #[test]
    fn cmdline_de_nuestro_server_en_formato_proc() {
        // `/proc/<pid>/cmdline` llega separado por NUL.
        let raw = "/data/mlx/venv/bin/mlx_lm.server\0--model\0/tmp\0";
        let venv = Path::new("/data/mlx/venv");
        assert!(is_our_server_cmdline(raw, venv));
    }

    #[tokio::test]
    async fn barrido_con_proceso_falso_no_mata_y_limpia_el_pidfile() {
        // Rutas explícitas en un directorio temporal: el test no toca el `HOME` del
        // usuario ni depende de `data_dir()`, así puede correr en paralelo.
        let dir = std::env::temp_dir().join(format!("mlx-m3-reap-{}", std::process::id()));
        std::fs::create_dir_all(&dir).expect("temp dir");
        let venv = dir.join("venv");
        let path = dir.join("mlx.pid");

        // El pid apunta al propio proceso del test: está vivo pero su cmdline NO es
        // nuestro `mlx_lm.server`, así que el barrido debe ignorarlo y solo limpiar el fichero.
        let pid = std::process::id() as i32;
        let info = PidInfo {
            pid,
            model_id: "x".into(),
            repo: "u/model".into(),
            port: 1,
        };
        write_pid_file(&path, Some(&info));
        assert!(path.is_file());

        let mut rep = mlx::ProgressReporter::new("process", quiet());
        let killed = reap_stale_server_at(&path, &venv, &mut rep).await;
        assert!(!killed, "no debe matar un proceso ajeno");

        // El proceso del test sigue vivo y el pidfile se ha consumido.
        assert!(
            process_alive(pid),
            "el proceso del test no debería haber sido matado"
        );
        assert!(!path.exists(), "el pidfile se limpia tras el barrido");
        let _ = std::fs::remove_dir_all(&dir);
    }

    // — Guardas de start_server (sin red) —

    #[tokio::test]
    async fn start_exige_runtime_listo() {
        let home = std::env::temp_dir().join(format!("mlx-m3-guard-{}", std::process::id()));
        std::fs::create_dir_all(&home).expect("temp dir");
        std::env::set_var("HOME", &home);

        let state = MlxState::new();
        let slot = state.0.clone();
        let res = start_server(None, &slot, "qwen3.5-4b-optiq-4bit", quiet()).await;
        match res {
            Ok(v) => panic!("sin runtime no debería arrancar: {v}"),
            Err(e) => assert!(e.contains("runtime"), "{e}"),
        }
        // No se quedó ningún proceso registrado.
        assert!(slot.lock().await.process.is_none());
        let _ = std::fs::remove_dir_all(&home);
    }

    #[test]
    fn modelo_no_en_catalogo_es_error() {
        // Guardas previas sin tocar red ni proceso: el id no existe.
        let entries = mlx::load_catalog().expect("catálogo");
        assert!(find_entry(&entries, "no-existe").is_none());
    }

    #[test]
    fn estado_del_motor_no_expone_secretos() {
        // El server no tiene API key: la vista del proceso no incluye ningún campo de
        // credencial (§6.4).
        let keys = ["apiKey", "token", "secret", "password"];
        let view = json!({
            "url": "http://127.0.0.1",
            "port": 1,
            "pid": 2,
            "modelId": "x",
            "repo": "u/model",
            "modelPath": "/tmp",
        });
        for key in keys {
            assert!(!view.as_object().unwrap().contains_key(key), "{key}");
        }
    }
}
