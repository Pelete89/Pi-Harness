//! Pi Harness — backend Tauri v2 (Rust)
//!
//! Arquitectura del puente:
//!
//!   [React frontend] --invoke()--> [comandos Rust] --JSON/stdio--> [sidecar Node]
//!   [React frontend] <--emit()--- [Tauri events]  <--JSON/stdio--- [core de Pi]
//!
//! El sidecar (`pi-bridge/piBridge.mjs`, compilado desde `src/backend/piBridge.ts`)
//! aloja el core nativo `@earendil-works/pi-coding-agent`. Este módulo lo gestiona
//! como proceso hijo y retransmite sus eventos al frontend.
//!
//! Los comandos que (re)crean la sesión (`pi_init`, `pi_new_session`,
//! `pi_open_session`) bloquean hasta que el sidecar emite `ready` y devuelven
//! ese payload como respuesta del invoke (diseño determinista; el stream de
//! eventos se usa solo para el streaming en vivo).

use serde_json::{json, Value};
use std::path::PathBuf;
use std::process::Stdio;
use std::sync::Arc;
use std::time::Duration;
use tauri::async_runtime::JoinHandle;
use tauri::{AppHandle, Emitter, State};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, ChildStdin, ChildStdout, Command};
use tokio::sync::{oneshot, Mutex};

pub struct Bridge {
    child: Option<Child>,
    stdin: Option<ChildStdin>,
    /// Canal para entregar el próximo `ready` (o `error`) al comando que lo espera.
    pending_ready: Option<oneshot::Sender<Result<Value, String>>>,
    /// Tarea lectora del stdout del sidecar vigente (para abortarla al re-iniciar).
    reader: Option<JoinHandle<()>>,
}

impl Bridge {
    pub fn new() -> Self {
        Self {
            child: None,
            stdin: None,
            pending_ready: None,
            reader: None,
        }
    }
}

fn node_bin() -> Result<String, String> {
    std::env::var("PI_NODE_BIN").or_else(|_| Ok("node".to_string()))
}

fn bridge_script() -> Result<PathBuf, String> {
    if let Ok(p) = std::env::var("PI_BRIDGE_PATH") {
        return Ok(PathBuf::from(p));
    }
    let cwd = std::env::current_dir().map_err(|e| e.to_string())?;
    let candidates = [
        cwd.join("pi-bridge").join("piBridge.mjs"),
        cwd.join("..").join("pi-bridge").join("piBridge.mjs"),
    ];
    for c in &candidates {
        if c.exists() {
            return Ok(c.to_path_buf());
        }
    }
    Err("piBridge.mjs no encontrado — ejecuta `npm run build-sidecar` o define PI_BRIDGE_PATH"
        .to_string())
}

async fn send_line(stdin: &mut ChildStdin, value: &Value) -> Result<(), String> {
    let mut line = value.to_string().into_bytes();
    line.push(b'\n');
    stdin.write_all(&line).await.map_err(|e| e.to_string())?;
    stdin.flush().await.map_err(|e| e.to_string())
}

/// Tarea lectora: cada línea JSON del sidecar se re-emite al frontend y, si hay
/// un comando esperando `ready`, se le entrega el payload.
///
/// Devuelve el `JoinHandle` para poder abortar la lectora del sidecar anterior
/// al re-iniciar el puente (evita que un stdout viejo en EOF robe el
/// `pending_ready` del sidecar nuevo o emita un `bridge_exited` espurio).
fn spawn_reader(bridge: Arc<Mutex<Bridge>>, stdout: ChildStdout, app: AppHandle) -> JoinHandle<()> {
    tauri::async_runtime::spawn(async move {
        let mut lines = BufReader::new(stdout).lines();
        loop {
            match lines.next_line().await {
                Ok(Some(line)) => match serde_json::from_str::<Value>(&line) {
                    Ok(v) => {
                        let t = v.get("type").and_then(|t| t.as_str()).unwrap_or("");
                        if t == "ready" || t == "error" {
                            let tx = bridge.lock().await.pending_ready.take();
                            if let Some(tx) = tx {
                                let payload = if t == "ready" {
                                    Ok(v.clone())
                                } else {
                                    Err(v
                                        .get("message")
                                        .and_then(|m| m.as_str())
                                        .unwrap_or("error del sidecar")
                                        .to_string())
                                };
                                let _ = tx.send(payload);
                            }
                        }
                        eprintln!(
                            "[bridge] <- {}",
                            line.chars().take(300).collect::<String>()
                        );
                        let _ = app.emit("pi://event", v);
                    }
                    Err(_) => eprintln!("[bridge] línea no-JSON: {line}"),
                },
                _ => {
                    let tx = bridge.lock().await.pending_ready.take();
                    if let Some(tx) = tx {
                        let _ = tx.send(Err("sidecar terminó antes de emitir ready".into()));
                    }
                    let _ = app.emit("pi://event", json!({ "type": "bridge_exited" }));
                    break;
                }
            }
        }
    })
}

async fn wait_ready(rx: oneshot::Receiver<Result<Value, String>>) -> Result<Value, String> {
    match tokio::time::timeout(Duration::from_secs(90), rx).await {
        Ok(Ok(v)) => v,
        Ok(Err(_)) => Err("canal de ready cerrado (sidecar caído)".into()),
        Err(_) => Err("timeout (90 s) esperando ready del sidecar".into()),
    }
}

/// Arranca el sidecar Node con el core de Pi, envía `init` y espera el `ready`.
#[tauri::command]
async fn pi_init(
    app: AppHandle,
    bridge: State<'_, Arc<Mutex<Bridge>>>,
    workspace: String,
) -> Result<Value, String> {
    let node = node_bin()?;
    let script = bridge_script()?;
    eprintln!(
        "[bridge] pi_init: workspace={workspace} node={node} script={}",
        script.display()
    );

    let mut g = bridge.lock().await;
    if let Some(mut old) = g.child.take() {
        let _ = old.kill().await;
    }
    // Cancela la lectora del sidecar anterior: si siguiera viva, su stdout en
    // EOF robaría el `pending_ready` del sidecar nuevo y emitiría un
    // `bridge_exited` espurio.
    if let Some(old_reader) = g.reader.take() {
        old_reader.abort();
    }
    g.stdin = None;
    g.pending_ready = None;

    let mut child = Command::new(&node)
        .arg(&script)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::inherit())
        .spawn()
        .map_err(|e| format!("no se pudo lanzar el sidecar node ({node}): {e}"))?;

    let stdin = child.stdin.take();
    let stdout = child.stdout.take();
    g.child = Some(child);
    g.stdin = stdin;
    drop(g);

    let (tx, rx) = oneshot::channel();
    {
        let mut g = bridge.lock().await;
        g.pending_ready = Some(tx);
    }
    let reader = spawn_reader(
        Arc::clone(bridge.inner()),
        stdout.expect("stdout del sidecar"),
        app.clone(),
    );
    {
        let mut g = bridge.lock().await;
        g.reader = Some(reader);
    }

    let mut g = bridge.lock().await;
    let stdin = g.stdin.as_mut().ok_or("stdin del bridge perdido")?;
    send_line(stdin, &json!({ "cmd": "init", "workspace": workspace })).await?;
    drop(g);
    eprintln!("[bridge] init enviado, esperando ready…");

    wait_ready(rx).await
}

/// Envía un prompt a `session.prompt()`. Si la sesión está ocupada,
/// `behavior` declara "steer" (interrompe) o "followUp" (cola).
#[tauri::command]
async fn pi_send_prompt(
    bridge: State<'_, Arc<Mutex<Bridge>>>,
    text: String,
    behavior: Option<String>,
) -> Result<(), String> {
    let mut cmd = json!({ "cmd": "prompt", "text": text });
    if let Some(b) = behavior {
        cmd["behavior"] = json!(b);
    }
    eprintln!("[bridge] prompt enviado ({} chars)", text.len());
    let mut g = bridge.lock().await;
    let stdin = g
        .stdin
        .as_mut()
        .ok_or("bridge no inicializado (llama pi_init primero)")?;
    send_line(stdin, &cmd).await
}

/// `session.abort()` — detiene la ejecución activa.
#[tauri::command]
async fn pi_abort(bridge: State<'_, Arc<Mutex<Bridge>>>) -> Result<(), String> {
    eprintln!("[bridge] abort enviado");
    let mut g = bridge.lock().await;
    let stdin = g
        .stdin
        .as_mut()
        .ok_or("bridge no inicializado (llama pi_init primero)")?;
    send_line(stdin, &json!({ "cmd": "abort" })).await
}

/// `SessionManager.list(workspace)` — lee el historial JSONL del workspace.
#[tauri::command]
async fn pi_list_sessions(
    bridge: State<'_, Arc<Mutex<Bridge>>>,
    workspace: String,
) -> Result<(), String> {
    let mut g = bridge.lock().await;
    let stdin = g
        .stdin
        .as_mut()
        .ok_or("bridge no inicializado (llama pi_init primero)")?;
    send_line(
        stdin,
        &json!({ "cmd": "list_sessions", "workspace": workspace }),
    )
    .await
}

/// Abre una sesión existente (archivo JSONL) desde el sidebar y espera el ready.
#[tauri::command]
async fn pi_open_session(
    bridge: State<'_, Arc<Mutex<Bridge>>>,
    path: String,
    cwd: String,
) -> Result<Value, String> {
    eprintln!("[bridge] open_session: {path}");
    let (tx, rx) = oneshot::channel();
    {
        let mut g = bridge.lock().await;
        g.pending_ready = Some(tx);
        let stdin = g
            .stdin
            .as_mut()
            .ok_or("bridge no inicializado (llama pi_init primero)")?;
        send_line(
            stdin,
            &json!({ "cmd": "open_session", "path": path, "cwd": cwd }),
        )
        .await?;
    }
    wait_ready(rx).await
}

/// Crea una sesión nueva (descarta la actual) y espera el ready.
#[tauri::command]
async fn pi_new_session(
    bridge: State<'_, Arc<Mutex<Bridge>>>,
    workspace: String,
) -> Result<Value, String> {
    eprintln!("[bridge] new_session: workspace={workspace}");
    let (tx, rx) = oneshot::channel();
    {
        let mut g = bridge.lock().await;
        g.pending_ready = Some(tx);
        let stdin = g
            .stdin
            .as_mut()
            .ok_or("bridge no inicializado (llama pi_init primero)")?;
        send_line(
            stdin,
            &json!({ "cmd": "new_session", "workspace": workspace }),
        )
        .await?;
    }
    wait_ready(rx).await
}

/// Apaga el sidecar.
#[tauri::command]
async fn pi_shutdown(bridge: State<'_, Arc<Mutex<Bridge>>>) -> Result<(), String> {
    eprintln!("[bridge] shutdown enviado");
    let mut g = bridge.lock().await;
    let stdin = g
        .stdin
        .as_mut()
        .ok_or("bridge no inicializado (llama pi_init primero)")?;
    send_line(stdin, &json!({ "cmd": "shutdown" })).await
}

pub fn run() {
    tauri::Builder::default()
        .manage(Arc::new(Mutex::new(Bridge::new())))
        .invoke_handler(tauri::generate_handler![
            pi_init,
            pi_send_prompt,
            pi_abort,
            pi_list_sessions,
            pi_open_session,
            pi_new_session,
            pi_shutdown
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
