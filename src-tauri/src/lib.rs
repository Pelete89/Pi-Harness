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
use tauri::{AppHandle, Emitter, Manager, State};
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
    /// Respuesta pendiente de `list_models` (evento `models`).
    pending_models: Option<oneshot::Sender<Result<Value, String>>>,
    /// Respuesta pendiente de `set_model` (evento `model_changed`).
    pending_model_change: Option<oneshot::Sender<Result<Value, String>>>,
    /// Respuesta pendiente de `get_thinking` / `set_thinking` (evento `thinking_state`).
    pending_thinking: Option<oneshot::Sender<Result<Value, String>>>,
    /// Respuesta pendiente de `list_projects` (evento `projects`).
    pending_projects: Option<oneshot::Sender<Result<Value, String>>>,
    /// Respuesta pendiente de `list_sessions` (evento `sessions`).
    pending_sessions: Option<oneshot::Sender<Result<Value, String>>>,
}

impl Bridge {
    pub fn new() -> Self {
        Self {
            child: None,
            stdin: None,
            pending_ready: None,
            reader: None,
            pending_models: None,
            pending_model_change: None,
            pending_thinking: None,
            pending_projects: None,
            pending_sessions: None,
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
                        if matches!(t, "ready" | "error" | "models" | "model_changed" | "thinking_state" | "projects" | "sessions") {
                            let tx = take_pending(&bridge, t).await;
                            if let Some(tx) = tx {
                                let payload = if t != "error" {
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

/// Saca del estado el canal que espera la respuesta de `t`. Un `error` se entrega
/// al comando pendiente más antiguo (ready > cambio de modelo > lista de modelos).
async fn take_pending(
    bridge: &Arc<Mutex<Bridge>>,
    t: &str,
) -> Option<oneshot::Sender<Result<Value, String>>> {
    let mut g = bridge.lock().await;
    match t {
        "models" => g.pending_models.take(),
        "model_changed" => g.pending_model_change.take(),
        "thinking_state" => g.pending_thinking.take(),
        "projects" => g.pending_projects.take(),
        "sessions" => g.pending_sessions.take(),
        "error" => g
            .pending_ready
            .take()
            .or_else(|| g.pending_model_change.take())
            .or_else(|| g.pending_models.take())
            .or_else(|| g.pending_thinking.take())
            .or_else(|| g.pending_projects.take())
            .or_else(|| g.pending_sessions.take()),
        _ => g.pending_ready.take(),
    }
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

/// `SessionManager.list(workspace)` — devuelve la lista de sesiones del workspace.
#[tauri::command]
async fn pi_list_sessions(
    bridge: State<'_, Arc<Mutex<Bridge>>>,
    workspace: String,
) -> Result<Value, String> {
    let (tx, rx) = oneshot::channel();
    {
        let mut g = bridge.lock().await;
        g.pending_sessions = Some(tx);
        let stdin = g
            .stdin
            .as_mut()
            .ok_or("bridge no inicializado (llama pi_init primero)")?;
        send_line(
            stdin,
            &json!({ "cmd": "list_sessions", "workspace": workspace }),
        )
        .await?;
    }
    wait_ready(rx).await
}

/// Pide la lista de modelos disponibles y espera la respuesta `models`.
#[tauri::command]
async fn pi_list_models(bridge: State<'_, Arc<Mutex<Bridge>>>) -> Result<Value, String> {
    let (tx, rx) = oneshot::channel();
    {
        let mut g = bridge.lock().await;
        g.pending_models = Some(tx);
        let stdin = g
            .stdin
            .as_mut()
            .ok_or("bridge no inicializado (llama pi_init primero)")?;
        send_line(stdin, &json!({ "cmd": "list_models" })).await?;
    }
    wait_ready(rx).await
}

/// Cambia el modelo de la sesión activa y espera la confirmación `model_changed`.
#[tauri::command]
async fn pi_set_model(
    bridge: State<'_, Arc<Mutex<Bridge>>>,
    provider: String,
    id: String,
) -> Result<Value, String> {
    eprintln!("[bridge] set_model: {provider}/{id}");
    let (tx, rx) = oneshot::channel();
    {
        let mut g = bridge.lock().await;
        g.pending_model_change = Some(tx);
        let stdin = g
            .stdin
            .as_mut()
            .ok_or("bridge no inicializado (llama pi_init primero)")?;
        send_line(
            stdin,
            &json!({ "cmd": "set_model", "provider": provider, "id": id }),
        )
        .await?;
    }
    wait_ready(rx).await
}

/// Lista los proyectos (cwd) con sesiones guardadas y su número de sesiones.
#[tauri::command]
async fn pi_list_projects(bridge: State<'_, Arc<Mutex<Bridge>>>) -> Result<Value, String> {
    let (tx, rx) = oneshot::channel();
    {
        let mut g = bridge.lock().await;
        g.pending_projects = Some(tx);
        let stdin = g
            .stdin
            .as_mut()
            .ok_or("bridge no inicializado (llama pi_init primero)")?;
        send_line(stdin, &json!({ "cmd": "list_projects" })).await?;
    }
    wait_ready(rx).await
}

/// Lee el nivel de thinking activo y los niveles que admite el modelo.
#[tauri::command]
async fn pi_get_thinking(bridge: State<'_, Arc<Mutex<Bridge>>>) -> Result<Value, String> {
    request_thinking(bridge.inner(), json!({ "cmd": "get_thinking" })).await
}

/// Fija el nivel de thinking (el core lo ajusta a lo que admite el modelo).
#[tauri::command]
async fn pi_set_thinking(
    bridge: State<'_, Arc<Mutex<Bridge>>>,
    level: String,
) -> Result<Value, String> {
    eprintln!("[bridge] set_thinking: {level}");
    request_thinking(
        bridge.inner(),
        json!({ "cmd": "set_thinking", "level": level }),
    )
    .await
}

async fn request_thinking(bridge: &Arc<Mutex<Bridge>>, cmd: Value) -> Result<Value, String> {
    let (tx, rx) = oneshot::channel();
    {
        let mut g = bridge.lock().await;
        g.pending_thinking = Some(tx);
        let stdin = g
            .stdin
            .as_mut()
            .ok_or("bridge no inicializado (llama pi_init primero)")?;
        send_line(stdin, &cmd).await?;
    }
    wait_ready(rx).await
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

/// Abre el diálogo nativo (GTK) para elegir una carpeta y devuelve su ruta.
/// `None` si el usuario cancela. El diálogo tiene que correr en el hilo de GTK.
#[tauri::command]
async fn pi_pick_folder(app: AppHandle, start: Option<String>) -> Result<Option<String>, String> {
    let (tx, rx) = oneshot::channel::<Option<String>>();
    // La ventana principal hace de padre: el diálogo sale modal y centrado.
    let parent = app.get_webview_window("main");
    app.run_on_main_thread(move || {
        use gtk::prelude::*;
        let parent = parent.and_then(|w| w.gtk_window().ok());
        let dialog = gtk::FileChooserDialog::with_buttons(
            Some("Elegir directorio del proyecto"),
            parent.as_ref(),
            gtk::FileChooserAction::SelectFolder,
            &[
                ("Cancelar", gtk::ResponseType::Cancel),
                ("Elegir", gtk::ResponseType::Accept),
            ],
        );
        dialog.set_modal(true);
        if let Some(dir) = start.as_ref() {
            let _ = dialog.set_current_folder(dir);
        }
        let accepted = dialog.run() == gtk::ResponseType::Accept;
        let picked = if accepted {
            dialog
                .filename()
                .map(|p| p.to_string_lossy().to_string())
        } else {
            None
        };
        dialog.close();
        let _ = tx.send(picked);
    })
    .map_err(|e| format!("no se pudo abrir el diálogo: {e}"))?;

    match tokio::time::timeout(Duration::from_secs(600), rx).await {
        Ok(Ok(path)) => Ok(path),
        Ok(Err(e)) => Err(format!("diálogo interrumpido: {e}")),
        Err(_) => Err("el diálogo de carpetas expiró".into()),
    }
}

/// Abre un enlace en el navegador del sistema (los clics del chat no deben
/// navegar dentro de la webview). Solo se admiten esquemas de navegación.
#[tauri::command]
fn pi_open_url(url: String) -> Result<(), String> {
    let lower = url.trim().to_lowercase();
    if !(lower.starts_with("http://") || lower.starts_with("https://") || lower.starts_with("mailto:")) {
        return Err(format!("esquema de URL no permitido: {url}"));
    }
    eprintln!("[bridge] open_url: {url}");
    std::process::Command::new("xdg-open")
        .arg(url.trim())
        .spawn()
        .map(|_| ())
        .map_err(|e| format!("no se pudo abrir el enlace: {e}"))
}

pub fn run() {
    tauri::Builder::default()
        .manage(Arc::new(Mutex::new(Bridge::new())))
        .invoke_handler(tauri::generate_handler![
            pi_init,
            pi_send_prompt,
            pi_abort,
            pi_list_sessions,
            pi_list_models,
            pi_set_model,
            pi_get_thinking,
            pi_list_projects,
            pi_set_thinking,
            pi_open_session,
            pi_new_session,
            pi_shutdown,
            pi_open_url,
            pi_pick_folder
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
