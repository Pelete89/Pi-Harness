//! Pi Harness — backend Tauri v2 (Rust)
//!
//! Arquitectura del puente:
//!
//!   [React frontend] --invoke()--> [comandos Rust] --JSON/stdio--> [sidecar Node]
//!   [React frontend] <--emit()--- [Tauri events]  <--JSON/stdio--- [core de Pi]
//!
//! El sidecar (`sidecar/pi-bridge/piBridge.mjs`, compilado desde `src/backend/piBridge.ts`
//! y empaquetado con sus dependencias por `scripts/stage-sidecar.mjs`) aloja el core nativo
//! `@earendil-works/pi-coding-agent`. Este módulo lo gestiona como proceso hijo y retransmite
//! sus eventos al frontend.
//!
//! Los comandos que (re)crean la sesión (`pi_init`, `pi_new_session`,
//! `pi_open_session`) bloquean hasta que el sidecar emite `ready` y devuelven
//! ese payload como respuesta del invoke (diseño determinista; el stream de
//! eventos se usa solo para el streaming en vivo).

use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::{Arc, OnceLock};
use std::time::Duration;
use tauri::async_runtime::JoinHandle;
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_opener::OpenerExt;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::process::{Child, ChildStdin, ChildStdout, Command};
use tokio::sync::{oneshot, Mutex, OnceCell};

/// Adjuntos de los mensajes de usuario (diálogo nativo + lectura con base64).
/// Ver `docs/plan-adjuntos.md`.
mod attachments;
/// Segundo motor (opencode): `oc_start` / `oc_stop` y el ciclo de vida del
/// servidor. Ver `opencode.rs` y `docs/plan-opencode.md` §3.3.
mod files;
mod git;
mod llama;
// `pub` para el ejemplo `detect_check` (QA manual de la detección).
pub mod llama_detect;
mod llama_download;
// `pub` para poder verificar los comandos con el ejemplo `sessions_check`
// (`cargo run --example sessions_check`), que corre en su propio proceso.
pub mod llama_sessions;
pub mod llama_tools;
// `pub` para el ejemplo `catalog_check` (QA manual del catálogo y la detección de MLX).
// Cuarto motor: catálogo de modelos seleccionados. Ver `docs/plan-catalogo-mlx.md`.
pub mod mlx;
// M2: instalación del runtime (`uv` + venv) y descarga ficha a ficha. `pub` para los
// ejemplos de aceptación (`mlx_install_check`, `mlx_download_check`).
pub mod mlx_download;
pub mod mlx_install;
// M3: proceso `mlx_lm.server` (handshake por sondeo, parada por grupo, barrido de huérfanos).
// `pub` para el ejemplo de aceptación (`mlx_process_check`).
pub mod mlx_process;
// Sesiones de MLX (plan §8, decisión A): comandos sobre la raíz propia que reutilizan las
// funciones puras de `llama_sessions`. `pub` para el ejemplo `mlx_sessions_check`.
pub mod mlx_sessions;
mod opencode;
mod pty;

pub struct Bridge {
    child: Option<Child>,
    stdin: Option<ChildStdin>,
    /// Tarea lectora del stdout del sidecar vigente (para abortarla al re-iniciar).
    reader: Option<JoinHandle<()>>,
    /// Último `reqId` repartido a un comando (monótono; P5a de la auditoría).
    next_req_id: u64,
    /// Canales de respuesta por `reqId`. El sidecar devuelve el `reqId` de cada
    /// comando en el evento que lo responde (y en `error`), así que las respuestas
    /// dejan de depender del tipo y del orden: dos comandos del mismo tipo pueden
    /// estar en vuelo a la vez y un `error` solo resuelve su propio comando.
    pending: HashMap<u64, oneshot::Sender<Result<Value, String>>>,
}

impl Default for Bridge {
    fn default() -> Self {
        Self::new()
    }
}

impl Bridge {
    pub fn new() -> Self {
        Self {
            child: None,
            stdin: None,
            reader: None,
            next_req_id: 0,
            pending: HashMap::new(),
        }
    }

    /// Reserva el próximo `reqId` y registra el canal que resolverá la respuesta
    /// del sidecar (evento correlacionado o `error`).
    pub fn register_pending(&mut self) -> (u64, oneshot::Receiver<Result<Value, String>>) {
        self.next_req_id += 1;
        let (tx, rx) = oneshot::channel();
        self.pending.insert(self.next_req_id, tx);
        (self.next_req_id, rx)
    }

    /// Resuelve TODAS las respuestas pendientes con error (sidecar muerto o
    /// re-iniciado): ningún comando debe esperar 90 s a un proceso que ya no está.
    pub fn fail_all_pending(&mut self, message: &str) {
        for (_, tx) in self.pending.drain() {
            let _ = tx.send(Err(message.to_string()));
        }
    }
}

/// Versión mínima de Node que exige Pi (`engines`: `>=22.19.0`).
const MIN_NODE: (u32, u32, u32) = (22, 19, 0);

/// PATH del shell de login del usuario, calculado una vez. Las apps lanzadas desde
/// el Dock o el Finder no heredan el PATH de la terminal (D-M9).
static LOGIN_PATH: OnceCell<Option<String>> = OnceCell::const_new();

async fn login_path() -> Option<String> {
    LOGIN_PATH
        .get_or_init(|| async {
            let shell = std::env::var("SHELL").unwrap_or_else(|_| "/bin/sh".to_string());
            // `-i` además de `-l`: ~/.zshrc (p. ej. ~/.pi/agent/bin) solo se lee en shells
            // interactivos. Los marcadores aíslan el PATH de lo que imprima el rc.
            let run = Command::new(&shell)
                .args(["-lic", "printf '__PATH__%s__PATH__' \"$PATH\""])
                .stdin(Stdio::null())
                .stderr(Stdio::null())
                .output();
            match tokio::time::timeout(Duration::from_secs(5), run).await {
                Ok(Ok(out)) if out.status.success() => {
                    let text = String::from_utf8_lossy(&out.stdout);
                    let s = text
                        .split("__PATH__")
                        .nth(1)
                        .unwrap_or("")
                        .trim()
                        .to_string();
                    if s.is_empty() {
                        None
                    } else {
                        Some(s)
                    }
                }
                _ => None,
            }
        })
        .await
        .clone()
}

/// PATH con el que se lanza el sidecar y, por tanto, el que ven las herramientas del
/// agente (`git`, `rg`, `npm`…). Parte del PATH de shell de login y añade los
/// directorios típicos del sistema por si el shell no los trae.
pub(crate) async fn sidecar_path() -> String {
    let base = match login_path().await {
        Some(p) => p,
        None => std::env::var("PATH").unwrap_or_default(),
    };
    let mut parts: Vec<String> = base
        .split(':')
        .filter(|s| !s.is_empty())
        .map(String::from)
        .collect();
    for extra in ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin"] {
        if !parts.iter().any(|p| p == extra) {
            parts.push(extra.to_string());
        }
    }
    parts.join(":")
}

/// Triple del host para localizar el Node empaquetado en desarrollo (`src-tauri/binaries/`).
pub(crate) fn host_triple() -> Option<&'static str> {
    if cfg!(all(target_os = "macos", target_arch = "aarch64")) {
        Some("aarch64-apple-darwin")
    } else if cfg!(all(target_os = "macos", target_arch = "x86_64")) {
        Some("x86_64-apple-darwin")
    } else if cfg!(all(target_os = "linux", target_arch = "x86_64")) {
        Some("x86_64-unknown-linux-gnu")
    } else if cfg!(all(target_os = "linux", target_arch = "aarch64")) {
        Some("aarch64-unknown-linux-gnu")
    } else {
        None
    }
}

fn parse_node_version(s: &str) -> Option<(u32, u32, u32)> {
    let mut parts = s
        .strip_prefix('v')?
        .split('.')
        .map(|p| p.parse::<u32>().ok());
    Some((parts.next()??, parts.next()??, parts.next()??))
}

/// Ejecuta `<node> -v` con el PATH del sidecar y devuelve la versión si cumple el mínimo.
async fn node_version(node: &Path, path_env: &str) -> Option<String> {
    let run = Command::new(node)
        .arg("-v")
        .env("PATH", path_env)
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output();
    // 20 s: la primera ejecución de un binario recién creado tarda varios segundos
    // (comprobación de macOS). Con 5 s se descartaba el Node empaquetado en silencio.
    let out = match tokio::time::timeout(Duration::from_secs(20), run).await {
        Ok(Ok(out)) if out.status.success() => out,
        _ => {
            eprintln!(
                "[bridge] {}: no responde a `-v`, se descarta",
                node.display()
            );
            return None;
        }
    };
    let text = String::from_utf8_lossy(&out.stdout).trim().to_string();
    let Some(v) = parse_node_version(&text) else {
        eprintln!(
            "[bridge] {}: versión no reconocida ({text}), se descarta",
            node.display()
        );
        return None;
    };
    if v < MIN_NODE {
        eprintln!("[bridge] {}: {text} < 22.19, se descarta", node.display());
        return None;
    }
    Some(text)
}

/// Localiza el binario de Node y comprueba que cumple la versión de Pi (D-M3).
/// Orden: `PI_NODE_BIN` → Node empaquetado junto al ejecutable (`Contents/MacOS/node`) →
/// `src-tauri/binaries/` (desarrollo) → cada directorio del PATH de sidecar →
/// rutas típicas. Devuelve la ruta y la versión para el log.
async fn resolve_node(path_env: &str) -> Result<(PathBuf, String), String> {
    if let Ok(p) = std::env::var("PI_NODE_BIN") {
        let p = PathBuf::from(p);
        return match node_version(&p, path_env).await {
            Some(v) => Ok((p, v)),
            None => Err(format!(
                "PI_NODE_BIN={} no existe o no es Node ≥ 22.19",
                p.display()
            )),
        };
    }

    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Some(Some(dir)) = EXE_DIR.get() {
        // Empaquetado: nombre propio para no pisar el `node` del sistema (el paquete
        // `nodejs` de Debian instala `/usr/bin/node`). `node` se mantiene por
        // compatibilidad con los paquetes 0.1.0–0.3.0.
        candidates.push(dir.join("pi-harness-node"));
        candidates.push(dir.join("node"));
    }
    if let (Some(t), Ok(cwd)) = (host_triple(), std::env::current_dir()) {
        candidates.push(
            cwd.join("src-tauri/binaries")
                .join(format!("pi-harness-node-{t}")),
        );
        candidates.push(cwd.join("binaries").join(format!("pi-harness-node-{t}")));
        // Nombres anteriores (antes de 0.3.1): siguen valiendo en desarrollo.
        candidates.push(cwd.join("src-tauri/binaries").join(format!("node-{t}")));
        candidates.push(cwd.join("binaries").join(format!("node-{t}")));
    }
    for dir in path_env.split(':').filter(|s| !s.is_empty()) {
        candidates.push(PathBuf::from(dir).join("node"));
    }
    if let Ok(home) = std::env::var("HOME") {
        candidates.push(PathBuf::from(home).join(".local/share/pi-node/current/bin/node"));
    }
    candidates.push(PathBuf::from("/opt/homebrew/bin/node"));
    candidates.push(PathBuf::from("/usr/local/bin/node"));

    for c in candidates {
        if !c.is_file() {
            continue;
        }
        if let Some(v) = node_version(&c, path_env).await {
            return Ok((c, v));
        }
    }
    Err("No se encontró Node ≥ 22.19. Instálalo o define PI_NODE_BIN.".to_string())
}

/// Localiza el `piBridge.mjs` del sidecar: override por entorno, después el staging
/// dentro de la app (`Contents/Resources/sidecar/`) y, por último, rutas de desarrollo.
fn bridge_script(app: &AppHandle) -> Result<PathBuf, String> {
    if let Ok(p) = std::env::var("PI_BRIDGE_PATH") {
        return Ok(PathBuf::from(p));
    }
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Ok(res) = app.path().resource_dir() {
        candidates.push(res.join("sidecar/pi-bridge/piBridge.mjs"));
    }
    if let Ok(cwd) = std::env::current_dir() {
        candidates.push(cwd.join("src-tauri/sidecar/pi-bridge/piBridge.mjs"));
        candidates.push(cwd.join("sidecar/pi-bridge/piBridge.mjs"));
        candidates.push(cwd.join("pi-bridge/piBridge.mjs"));
        candidates.push(cwd.join("../pi-bridge/piBridge.mjs"));
    }
    candidates.into_iter().find(|c| c.exists()).ok_or_else(|| {
        "piBridge.mjs no encontrado — ejecuta `npm run build-sidecar` o define PI_BRIDGE_PATH"
            .to_string()
    })
}

async fn send_line(stdin: &mut ChildStdin, value: &Value) -> Result<(), String> {
    let mut line = value.to_string().into_bytes();
    line.push(b'\n');
    stdin.write_all(&line).await.map_err(|e| e.to_string())?;
    stdin.flush().await.map_err(|e| e.to_string())
}

/// Escribe una línea en el stdin del sidecar.
async fn send_command_line(g: &mut Bridge, cmd: Value) -> Result<(), String> {
    let stdin = g
        .stdin
        .as_mut()
        .ok_or("bridge no inicializado (llama pi_init primero)")?;
    send_line(stdin, &cmd).await
}

/// Envía un comando que espera respuesta correlacionada (P5a): reserva `reqId`,
/// registra su canal y escribe la línea. Si la escritura falla, el canal se retira
/// (nadie espera una respuesta que nunca se pidió).
async fn request_with_response(
    g: &mut Bridge,
    cmd: Value,
) -> Result<oneshot::Receiver<Result<Value, String>>, String> {
    let (req_id, rx) = g.register_pending();
    let mut cmd = cmd;
    cmd["reqId"] = json!(req_id);
    if let Err(e) = send_command_line(g, cmd).await {
        g.pending.remove(&req_id);
        return Err(e);
    }
    Ok(rx)
}

/// Envía un comando que NO espera respuesta (sus eventos llegan por `pi://event`).
/// Lleva `reqId` igualmente, para que un `error` del sidecar quede correlacionado
/// y no termine resolviendo el canal de otro comando (P5a).
async fn send_fire_and_forget(g: &mut Bridge, mut cmd: Value) -> Result<(), String> {
    g.next_req_id += 1;
    cmd["reqId"] = json!(g.next_req_id);
    send_command_line(g, cmd).await
}

/// Tope de UNA línea del protocolo (P5c de la auditoría): el presupuesto D-A6
/// permite 10 MiB de base64 en la línea `ready`, así que 32 MiB deja margen para
/// el JSON. `BufReader::lines()` no tiene tope: un sidecar roto podría acumular
/// memoria sin límite. Una línea sin `\n` dentro del tope = protocolo roto.
const MAX_LINE_BYTES: u64 = 32 * 1024 * 1024;

/// Resultado de leer una línea del protocolo con tope.
#[derive(Debug, PartialEq, Eq)]
enum LineRead {
    /// Línea completa (sin `\n` ni `\r\n` finales).
    Line(Vec<u8>),
    /// EOF: el sidecar terminó (una línea parcial se descarta: nunca era JSON
    /// válido completo).
    Eof,
    /// Se alcanzaron `max` bytes sin encontrar `\n`: protocolo roto.
    TooLong,
}

/// Lee UNA línea del protocolo JSON con tope de `max` bytes.
///
/// `buf` es estado **persistente entre llamadas** (el llamante reutiliza el mismo
/// `Vec`): una `read()` puede devolver varias líneas de golpe (pipe con backlog)
/// y el sobrante tras el `\n` se conserva para la siguiente llamada. El tope se
/// mide sobre la línea incompleta acumulada en `buf`. Función pura sobre
/// `AsyncRead` para poder testearla con `tokio::io::duplex` sin sidecar ni ventana.
async fn read_line_bounded<R>(
    r: &mut R,
    buf: &mut Vec<u8>,
    max: u64,
) -> std::io::Result<LineRead>
where
    R: AsyncReadExt + Unpin,
{
    let mut tmp = [0u8; 8192];
    loop {
        // ¿Ya hay una línea completa en el buffer (sobrante de una lectura previa)?
        if let Some(p) = buf.iter().position(|&b| b == b'\n') {
            let mut line: Vec<u8> = buf.drain(..=p).collect();
            line.pop(); // quita el `\n` que incluye `..=p`
            if line.last() == Some(&b'\r') {
                line.pop();
            }
            return Ok(LineRead::Line(line));
        }
        if buf.len() as u64 >= max {
            buf.clear(); // no conservar 32 MiB de basura
            return Ok(LineRead::TooLong);
        }
        let n = r.read(&mut tmp).await?;
        if n == 0 {
            // EOF: la línea parcial que hubiera se descarta (nunca era JSON válido).
            buf.clear();
            return Ok(LineRead::Eof);
        }
        buf.extend_from_slice(&tmp[..n]);
    }
}

/// Tarea lectora: cada línea JSON del sidecar se re-emite al frontend y, si lleva
/// un `reqId` cuyo canal sigue registrado (P5a), resuelve la respuesta del comando
/// que la pidió. El clone del payload solo ocurre cuando hay receptor: el caso
/// común son eventos de streaming, sin canal pendiente.
///
/// Devuelve el `JoinHandle` para poder abortar la lectora del sidecar anterior
/// al re-iniciar el puente (evita que un stdout viejo en EOF robe respuestas
/// nuevas o emita un `bridge_exited` espurio).
fn spawn_reader(
    bridge: Arc<Mutex<Bridge>>,
    stdout: ChildStdout,
    child_pid: u32,
    app: AppHandle,
) -> JoinHandle<()> {
    tauri::async_runtime::spawn(async move {
        let mut reader = stdout;
        let mut buf: Vec<u8> = Vec::new();
        let mut too_long = false;
        loop {
            match read_line_bounded(&mut reader, &mut buf, MAX_LINE_BYTES).await {
                Ok(LineRead::Line(line)) => {
                    let text = String::from_utf8_lossy(&line).into_owned();
                    match serde_json::from_str::<Value>(&text) {
                        Ok(v) => {
                            if let Some(req_id) = v.get("reqId").and_then(Value::as_u64) {
                                let tx = bridge.lock().await.pending.remove(&req_id);
                                if let Some(tx) = tx {
                                    let payload =
                                        if v.get("type").and_then(Value::as_str) == Some("error") {
                                            Err(v.get("message")
                                                .and_then(|m| m.as_str())
                                                .unwrap_or("error del sidecar")
                                                .to_string())
                                        } else {
                                            Ok(v.clone())
                                        };
                                    let _ = tx.send(payload);
                                }
                            }
                            eprintln!("[bridge] <- {}", text.chars().take(300).collect::<String>());
                            let _ = app.emit("pi://event", v);
                        }
                        Err(_) => eprintln!("[bridge] línea no-JSON: {text}"),
                    }
                }
                Ok(LineRead::TooLong) => {
                    too_long = true;
                    eprintln!(
                        "[bridge] línea del sidecar > {} bytes: protocolo roto",
                        MAX_LINE_BYTES
                    );
                    let _ = app.emit(
                        "pi://event",
                        json!({ "type": "error", "message": format!("sidecar: línea de protocolo de más de {} bytes", MAX_LINE_BYTES) }),
                    );
                    break;
                }
                Ok(LineRead::Eof) | Err(_) => break,
            }
        }
        // El sidecar terminó (o rompió el protocolo): ningún comando debe quedarse
        // esperando una respuesta que ya no va a llegar.
        let message = if too_long {
            "el sidecar terminó: línea de protocolo fuera de límites"
        } else {
            "el sidecar terminó antes de responder"
        };
        {
            let mut g = bridge.lock().await;
            g.fail_all_pending(message);
            if too_long {
                // El sidecar sigue vivo con el pipe de lectura cerrado. Se mata,
                // pero SOLO si sigue siendo el hijo actual del `Bridge`: tras un
                // `pi_init` el `child` puede ser ya otro proceso (el pid se compara
                // para no matar al hijo nuevo por error).
                let kill = g
                    .child
                    .as_mut()
                    .is_some_and(|c| c.id() == Some(child_pid));
                if kill {
                    if let Some(mut child) = g.child.take() {
                        let _ = child.start_kill();
                    }
                }
            }
        }
        let _ = app.emit("pi://event", json!({ "type": "bridge_exited" }));
    })
}

/// Espera la respuesta correlacionada de un comando (cualquier tipo: el canal se
/// resuelve por `reqId`, no por evento). Tope de 90 s, el mismo de antes para
/// `ready`: el lado lento conocido es el primer arranque del sidecar.
async fn await_response(rx: oneshot::Receiver<Result<Value, String>>) -> Result<Value, String> {
    match tokio::time::timeout(Duration::from_secs(90), rx).await {
        Ok(Ok(v)) => v,
        Ok(Err(_)) => Err("canal de respuesta cerrado (sidecar caído)".into()),
        Err(_) => Err("timeout (90 s) esperando la respuesta del sidecar".into()),
    }
}

/// Arranca el sidecar Node con el core de Pi, envía `init` y espera el `ready`.
#[tauri::command]
async fn pi_init(
    app: AppHandle,
    bridge: State<'_, Arc<Mutex<Bridge>>>,
    pty: State<'_, pty::PtyState>,
    workspace: String,
) -> Result<Value, String> {
    // El terminal solo puede abrirse dentro del workspace (D-T7).
    pty.set_root(&workspace);
    let path_env = sidecar_path().await;
    let (node, node_version) = resolve_node(&path_env).await?;
    let script = bridge_script(&app)?;
    eprintln!(
        "[bridge] pi_init: workspace={workspace} node={} ({node_version}) script={}",
        node.display(),
        script.display()
    );

    let mut g = bridge.lock().await;
    if let Some(mut old) = g.child.take() {
        let _ = old.kill().await;
    }
    // Cancela la lectora del sidecar anterior: si siguiera viva, su stdout en
    // EOF emitiría un `bridge_exited` espurio y podría resolver respuestas del
    // sidecar nuevo.
    if let Some(old_reader) = g.reader.take() {
        old_reader.abort();
    }
    g.stdin = None;
    // P5a: los canales del sidecar viejo no los resolverá el nuevo; se fallan ya
    // en vez de dejar a los comandos esperando 90 s.
    g.fail_all_pending("el sidecar se re-inició (pi_init)");

    let mut child = Command::new(&node)
        .arg(&script)
        .env("PATH", &path_env)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::inherit())
        .kill_on_drop(true)
        .spawn()
        .map_err(|e| {
            format!(
                "no se pudo lanzar el sidecar node ({}): {e}",
                node.display()
            )
        })?;

    let stdin = child.stdin.take();
    let stdout = child.stdout.take();
    // P5c: la lectora solo mata al hijo si el pid sigue casando tras un re-init.
    let child_pid = child.id().unwrap_or(0);
    g.child = Some(child);
    g.stdin = stdin;
    drop(g);

    let (req_id, rx) = {
        let mut g = bridge.lock().await;
        g.register_pending()
    };
    let reader = spawn_reader(
        Arc::clone(bridge.inner()),
        stdout.expect("stdout del sidecar"),
        child_pid,
        app.clone(),
    );
    {
        let mut g = bridge.lock().await;
        g.reader = Some(reader);
        let mut cmd = json!({ "cmd": "init", "workspace": workspace });
        cmd["reqId"] = json!(req_id);
        let stdin = g.stdin.as_mut().ok_or("stdin del bridge perdido")?;
        if let Err(e) = send_line(stdin, &cmd).await {
            g.pending.remove(&req_id);
            return Err(e);
        }
    }
    eprintln!("[bridge] init enviado (reqId={req_id}), esperando ready…");

    await_response(rx).await
}

/// Envía un prompt a `session.prompt()`. Si la sesión está ocupada,
/// `behavior` declara "steer" (interrumpe) o "followUp" (cola).
/// `images` son las imágenes inline (`ImageContent`) y `files` las rutas de los
/// adjuntos por referencia; ambos son opcionales (D-A1 y D-A5).
#[tauri::command]
async fn pi_send_prompt(
    bridge: State<'_, Arc<Mutex<Bridge>>>,
    text: String,
    behavior: Option<String>,
    images: Option<Vec<attachments::PromptImage>>,
    files: Option<Vec<String>>,
) -> Result<(), String> {
    let mut cmd = json!({ "cmd": "prompt", "text": text });
    if let Some(b) = behavior {
        cmd["behavior"] = json!(b);
    }
    let image_count = images.as_ref().map(|v| v.len()).unwrap_or(0);
    let file_count = files.as_ref().map(|v| v.len()).unwrap_or(0);
    if image_count > 0 {
        cmd["images"] = json!(images);
    }
    if file_count > 0 {
        cmd["files"] = json!(files);
    }
    // Solo cantidades: el base64 de las imágenes nunca se registra.
    eprintln!(
        "[bridge] prompt enviado ({} chars, {} imágenes, {} ficheros)",
        text.len(),
        image_count,
        file_count
    );
    let mut g = bridge.lock().await;
    send_fire_and_forget(&mut g, cmd).await
}

/// Ejecución directa de un comando de shell (`! comando`), como en el CLI de Pi.
/// No pasa por el modelo: el sidecar llama a `session.executeBash`.
#[tauri::command]
async fn pi_run_command(bridge: State<'_, Arc<Mutex<Bridge>>>, text: String) -> Result<(), String> {
    let cmd = json!({ "cmd": "run_command", "text": text });
    eprintln!("[bridge] run_command enviado ({} chars)", text.len());
    let mut g = bridge.lock().await;
    send_fire_and_forget(&mut g, cmd).await
}

/// `session.abort()` — detiene la ejecución activa.
#[tauri::command]
async fn pi_abort(bridge: State<'_, Arc<Mutex<Bridge>>>) -> Result<(), String> {
    eprintln!("[bridge] abort enviado");
    let mut g = bridge.lock().await;
    send_fire_and_forget(&mut g, json!({ "cmd": "abort" })).await
}

/// `SessionManager.list(workspace)` — devuelve la lista de sesiones del workspace.
#[tauri::command]
async fn pi_list_sessions(
    bridge: State<'_, Arc<Mutex<Bridge>>>,
    workspace: String,
) -> Result<Value, String> {
    let rx = {
        let mut g = bridge.lock().await;
        request_with_response(
            &mut g,
            json!({ "cmd": "list_sessions", "workspace": workspace }),
        )
        .await?
    };
    await_response(rx).await
}

/// Pide la lista de modelos disponibles y espera la respuesta `models`.
#[tauri::command]
async fn pi_list_models(bridge: State<'_, Arc<Mutex<Bridge>>>) -> Result<Value, String> {
    let rx = {
        let mut g = bridge.lock().await;
        request_with_response(&mut g, json!({ "cmd": "list_models" })).await?
    };
    await_response(rx).await
}

/// Refresca el catálogo dinámico del runtime (D-R1) y espera la misma respuesta
/// `models` (`list_models` es la lectura barata de la última lista conocida).
/// La guarda «un solo refresco a la vez» vive en el sidecar (donde está
/// `activeRefresh`): con la correlación por `reqId` (P5a) Rust ya no serializa.
#[tauri::command]
async fn pi_refresh_models(
    bridge: State<'_, Arc<Mutex<Bridge>>>,
    providers: Option<Vec<String>>,
    timeout_ms: Option<u64>,
) -> Result<Value, String> {
    // Solo conteos: nunca el nombre de un proveedor con credencial (D-A4).
    let count = providers.as_ref().map(|p| p.len()).unwrap_or(0);
    let timeout = timeout_ms.unwrap_or(15_000);
    let rx = {
        let mut g = bridge.lock().await;
        request_with_response(
            &mut g,
            json!({
                "cmd": "refresh_models",
                "providers": providers,
                "timeoutMs": timeout,
            }),
        )
        .await?
    };
    eprintln!("[bridge] refresh_models: proveedores={count} timeout={timeout}");
    await_response(rx).await
}

/// Cambia el modelo de la sesión activa y espera la confirmación `model_changed`.
#[tauri::command]
async fn pi_set_model(
    bridge: State<'_, Arc<Mutex<Bridge>>>,
    provider: String,
    id: String,
) -> Result<Value, String> {
    eprintln!("[bridge] set_model: {provider}/{id}");
    let rx = {
        let mut g = bridge.lock().await;
        request_with_response(
            &mut g,
            json!({ "cmd": "set_model", "provider": provider, "id": id }),
        )
        .await?
    };
    await_response(rx).await
}

/// Lista los proyectos (cwd) con sesiones guardadas y su número de sesiones.
#[tauri::command]
async fn pi_list_projects(bridge: State<'_, Arc<Mutex<Bridge>>>) -> Result<Value, String> {
    let rx = {
        let mut g = bridge.lock().await;
        request_with_response(&mut g, json!({ "cmd": "list_projects" })).await?
    };
    await_response(rx).await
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
    let rx = {
        let mut g = bridge.lock().await;
        request_with_response(&mut g, cmd).await?
    };
    await_response(rx).await
}

/// Abre una sesión existente (archivo JSONL) desde el sidebar y espera el ready.
#[tauri::command]
async fn pi_open_session(
    bridge: State<'_, Arc<Mutex<Bridge>>>,
    path: String,
    cwd: String,
) -> Result<Value, String> {
    eprintln!("[bridge] open_session: {path}");
    let rx = {
        let mut g = bridge.lock().await;
        request_with_response(
            &mut g,
            json!({ "cmd": "open_session", "path": path, "cwd": cwd }),
        )
        .await?
    };
    await_response(rx).await
}

/// Crea una sesión nueva (descarta la actual) y espera el ready.
#[tauri::command]
async fn pi_new_session(
    bridge: State<'_, Arc<Mutex<Bridge>>>,
    workspace: String,
) -> Result<Value, String> {
    eprintln!("[bridge] new_session: workspace={workspace}");
    let rx = {
        let mut g = bridge.lock().await;
        request_with_response(
            &mut g,
            json!({ "cmd": "new_session", "workspace": workspace }),
        )
        .await?
    };
    await_response(rx).await
}

/// Lista los proveedores de modelos con su estado de autenticación (`auth_list`).
///
/// El sidecar responde siempre con `auth_providers` (también cuando falla, con
/// `error` dentro del payload). Con la correlación por `reqId` (P5a) un `error`
/// suelto ya no podría resolver el canal de otro comando.
#[tauri::command]
async fn pi_auth_list(bridge: State<'_, Arc<Mutex<Bridge>>>) -> Result<Value, String> {
    let rx = {
        let mut g = bridge.lock().await;
        request_with_response(&mut g, json!({ "cmd": "auth_list" })).await?
    };
    await_response(rx).await
}

/// Inicia sesión en un proveedor (`/login`). Es una conversación larga: la
/// respuesta llega como eventos `auth_*` por `pi://event`, no por este invoke.
#[tauri::command]
async fn pi_auth_login(
    bridge: State<'_, Arc<Mutex<Bridge>>>,
    provider: String,
    auth_type: String,
) -> Result<(), String> {
    let kind = if auth_type == "oauth" {
        "oauth"
    } else {
        "api_key"
    };
    eprintln!("[bridge] auth_login: {provider} ({kind})");
    let mut g = bridge.lock().await;
    send_fire_and_forget(
        &mut g,
        json!({ "cmd": "auth_login", "provider": provider, "authType": kind }),
    )
    .await
}

/// Responde a una pregunta del flujo de login. **Nunca se registra el valor**:
/// solo su longitud, igual que `pi_send_prompt`.
#[tauri::command]
async fn pi_auth_answer(
    bridge: State<'_, Arc<Mutex<Bridge>>>,
    auth_id: u64,
    prompt_id: u64,
    value: String,
) -> Result<(), String> {
    eprintln!(
        "[bridge] auth_answer: prompt {prompt_id} ({} chars)",
        value.len()
    );
    let mut g = bridge.lock().await;
    send_fire_and_forget(
        &mut g,
        json!({ "cmd": "auth_answer", "authId": auth_id, "promptId": prompt_id, "value": value }),
    )
    .await
}

/// Cancela el inicio de sesión activo (el sidecar responde `auth_done{cancelled}`).
#[tauri::command]
async fn pi_auth_cancel(
    bridge: State<'_, Arc<Mutex<Bridge>>>,
    auth_id: Option<u64>,
) -> Result<(), String> {
    eprintln!("[bridge] auth_cancel enviado (authId={auth_id:?})");
    let mut cmd = json!({ "cmd": "auth_cancel" });
    if let Some(id) = auth_id {
        cmd["authId"] = json!(id);
    }
    let mut g = bridge.lock().await;
    send_fire_and_forget(&mut g, cmd).await
}

/// Borra la credencial guardada de un proveedor (`/logout`). La respuesta llega
/// como eventos `auth_logged_out` o `auth_rejected`.
#[tauri::command]
async fn pi_auth_logout(
    bridge: State<'_, Arc<Mutex<Bridge>>>,
    provider: String,
) -> Result<(), String> {
    eprintln!("[bridge] auth_logout: {provider}");
    let mut g = bridge.lock().await;
    send_fire_and_forget(
        &mut g,
        json!({ "cmd": "auth_logout", "provider": provider }),
    )
    .await
}

/// Comprueba la clave **antes de guardarla** (D-L10 b) con una petición mínima
/// al proveedor. El resultado llega como evento
/// `auth_key_checked{authId,provider,ok,error?,model?,latencyMs?}`. La clave solo
/// se registra por su longitud, nunca su valor.
#[tauri::command]
async fn pi_auth_check_key(
    bridge: State<'_, Arc<Mutex<Bridge>>>,
    auth_id: u64,
    prompt_id: u64,
    provider: String,
    key: String,
) -> Result<(), String> {
    eprintln!("[bridge] auth_check_key: {provider} ({} chars)", key.len());
    let mut g = bridge.lock().await;
    send_fire_and_forget(
        &mut g,
        json!({ "cmd": "auth_check_key", "authId": auth_id, "promptId": prompt_id, "provider": provider, "key": key }),
    )
    .await
}

/// Apaga el sidecar.
#[tauri::command]
async fn pi_shutdown(bridge: State<'_, Arc<Mutex<Bridge>>>) -> Result<(), String> {
    eprintln!("[bridge] shutdown enviado");
    let mut g = bridge.lock().await;
    send_fire_and_forget(&mut g, json!({ "cmd": "shutdown" })).await
}

/// Abre el diálogo nativo de carpetas (plugin `dialog`: NSOpenPanel en macOS, GTK en Linux)
/// y devuelve la ruta elegida. `None` si el usuario cancela.
#[tauri::command]
async fn pi_pick_folder(app: AppHandle, start: Option<String>) -> Result<Option<String>, String> {
    let (tx, rx) = oneshot::channel::<Option<String>>();
    let mut dialog = app
        .dialog()
        .file()
        .set_title("Elegir directorio del proyecto");
    if let Some(parent) = app.get_webview_window("main") {
        dialog = dialog.set_parent(&parent);
    }
    if let Some(dir) = start.as_deref() {
        dialog = dialog.set_directory(dir);
    }
    dialog.pick_folder(move |picked| {
        let path = picked
            .and_then(|p| p.into_path().ok())
            .map(|p| p.to_string_lossy().to_string());
        let _ = tx.send(path);
    });

    match tokio::time::timeout(Duration::from_secs(600), rx).await {
        Ok(Ok(path)) => Ok(path),
        Ok(Err(e)) => Err(format!("diálogo interrumpido: {e}")),
        Err(_) => Err("el diálogo de carpetas expiró".into()),
    }
}

/// Guarda texto en un fichero elegido con el diálogo nativo (N1: exportar el chat).
/// Devuelve la ruta escrita, o `None` si el usuario cancela.
///
/// El contenido viaja entero por IPC (D-6: suficiente hasta ~10 MB); `suggested`
/// se sanea para que no pueda salir del directorio elegido.
#[tauri::command]
async fn pi_save_text(
    app: AppHandle,
    suggested: String,
    contents: String,
) -> Result<Option<String>, String> {
    let safe = sanitize_file_name(&suggested);
    let ext = Path::new(&safe)
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();

    let (tx, rx) = oneshot::channel::<Option<PathBuf>>();
    let mut dialog = app
        .dialog()
        .file()
        .set_title("Guardar conversación")
        .set_file_name(&safe);
    if let Some(parent) = app.get_webview_window("main") {
        dialog = dialog.set_parent(&parent);
    }
    dialog = match ext.as_str() {
        "md" => dialog.add_filter("Markdown", &["md"]),
        "json" => dialog.add_filter("JSON", &["json"]),
        _ => dialog,
    };
    dialog.save_file(move |picked| {
        let _ = tx.send(picked.and_then(|p| p.into_path().ok()));
    });

    let target = match tokio::time::timeout(Duration::from_secs(600), rx).await {
        Ok(Ok(Some(path))) => path,
        Ok(Ok(None)) => return Ok(None),
        Ok(Err(e)) => return Err(format!("diálogo interrumpido: {e}")),
        Err(_) => return Err("el diálogo de guardado expiró".into()),
    };

    // La ruta la elige el usuario en el diálogo: se escribe aquí, nunca en JS.
    std::fs::write(&target, contents.as_bytes())
        .map_err(|e| format!("no se pudo escribir {}: {e}", target.display()))?;
    let path = target.to_string_lossy().to_string();
    eprintln!("[bridge] save_text: {path}");
    Ok(Some(path))
}

/// Deja el nombre en `[a-zA-Z0-9-_.]` y sin componentes de ruta.
fn sanitize_file_name(name: &str) -> String {
    let cleaned: String = name
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.') {
                c
            } else {
                '-'
            }
        })
        .collect();
    let trimmed = cleaned.trim_matches(['-', '.']);
    if trimmed.is_empty() {
        "pi-harness-export.md".to_string()
    } else {
        trimmed.to_string()
    }
}

/// Abre un enlace en el navegador del sistema (los clics del chat no deben
/// navegar dentro de la webview). Solo se admiten esquemas de navegación.
#[tauri::command]
fn pi_open_url(app: AppHandle, url: String) -> Result<(), String> {
    let trimmed = url.trim().to_string();
    let lower = trimmed.to_lowercase();
    if !(lower.starts_with("http://")
        || lower.starts_with("https://")
        || lower.starts_with("mailto:"))
    {
        return Err(format!("esquema de URL no permitido: {url}"));
    }
    eprintln!("[bridge] open_url: {trimmed}");
    app.opener()
        .open_url(trimmed, None::<String>)
        .map_err(|e| format!("no se pudo abrir el enlace: {e}"))
}

/// Termina el sidecar al salir de la app (D-M10). Usa `block_on` para esperar el lock
/// aunque haya un comando en vuelo; `kill_on_drop` cubre el resto.
fn stop_sidecar(app: &AppHandle) {
    let bridge = app.state::<Arc<Mutex<Bridge>>>();
    tauri::async_runtime::block_on(async {
        let mut g = bridge.lock().await;
        if let Some(mut child) = g.child.take() {
            let _ = child.start_kill();
        }
        g.stdin = None;
    });
}

/// Directorio absoluto del ejecutable, fijado al arrancar. Si el usuario lanza la app con una
/// ruta relativa, fijarlo después de que la app pueda cambiar de directorio daría una ruta inválida.
pub(crate) static EXE_DIR: OnceLock<Option<PathBuf>> = OnceLock::new();

pub fn run() {
    EXE_DIR.get_or_init(|| {
        std::env::current_exe()
            .ok()
            .and_then(|p| p.canonicalize().ok())
            .and_then(|p| p.parent().map(Path::to_path_buf))
    });
    let llama_state = llama::LlState::new();
    let llama_slot = llama_state.0.clone();
    let mlx_state = mlx_process::MlxState::new();
    let mlx_slot = mlx_state.0.clone();

    // Barrido del `mlx_lm.server` huérfano del arranque anterior (§6.3), antes de servir
    // cualquier comando. Es la única red en macOS (no hay `PR_SET_PDEATHSIG`): `tauri dev`
    // relanza la app al recompilar y el hijo no siempre recibe señal.
    let mut reap_rep = mlx::ProgressReporter::new("process", &|p: &Value| {
        if let Some(m) = p.get("message").and_then(|m| m.as_str()) {
            eprintln!("[mlx] {m}");
        }
    });
    tauri::async_runtime::block_on(mlx_process::reap_stale_server(&mut reap_rep));

    let app = tauri::Builder::default()
        .manage(Arc::new(Mutex::new(Bridge::new())))
        .manage(opencode::OcState::new())
        .manage(llama_state)
        .manage(pty::PtyState::default())
        .manage(mlx_state)
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        // Actualizaciones por GitHub Releases (docs/plan-actualizaciones.md).
        // Lee pubkey/endpoints de `plugins.updater` en tauri.conf.json.
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .invoke_handler(tauri::generate_handler![
            pi_init,
            pi_send_prompt,
            pi_run_command,
            pi_abort,
            pi_list_sessions,
            pi_list_models,
            pi_refresh_models,
            pi_set_model,
            pi_get_thinking,
            pi_list_projects,
            pi_set_thinking,
            pi_open_session,
            pi_new_session,
            pi_shutdown,
            pi_open_url,
            pi_pick_folder,
            pi_save_text,
            pi_auth_list,
            pi_auth_login,
            pi_auth_answer,
            pi_auth_cancel,
            pi_auth_logout,
            pi_auth_check_key,
            opencode::oc_start,
            opencode::oc_stop,
            llama::llama_start,
            llama::llama_stop,
            llama::llama_status,
            llama::llama_detect,
            llama::llama_backends_available,
            llama::llama_devices,
            llama::llama_test_backend,
            llama::llama_override_set,
            llama::llama_download_backend,
            llama_download::llama_plugin_remove,
            llama_sessions::llama_home,
            llama_sessions::llama_sessions,
            llama_sessions::llama_session_open,
            llama_sessions::llama_session_create,
            llama_sessions::llama_session_append,
            llama_tools::llama_permissions,
            llama_tools::llama_permission_set,
            llama_tools::llama_tool_read,
            llama_tools::llama_tool_list,
            llama_tools::llama_tool_search,
            llama_tools::llama_tool_write,
            llama_tools::llama_tool_edit,
            llama_tools::llama_tool_shell,
            mlx::catalog_list,
            mlx::mlx_available,
            mlx_install::mlx_install_runtime,
            mlx_install::mlx_remove_runtime,
            mlx_download::mlx_download_model,
            mlx_process::mlx_start,
            mlx_process::mlx_stop,
            mlx_process::mlx_status,
            mlx_sessions::mlx_home,
            mlx_sessions::mlx_sessions,
            mlx_sessions::mlx_session_open,
            mlx_sessions::mlx_session_create,
            mlx_sessions::mlx_session_append,
            mlx_sessions::mlx_session_compact,
            pty::commands::pty_start,
            pty::commands::pty_write,
            pty::commands::pty_resize,
            pty::commands::pty_stop,
            git::git_status,
            git::git_diff,
            git::git_log,
            git::git_show,
            files::fs_list,
            files::fs_read,
            files::fs_write,
            files::fs_create,
            files::fs_find,
            files::fs_stat,
            attachments::pi_pick_files,
            attachments::pi_read_attachment
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application");

    app.run(move |handle, event| {
        if let tauri::RunEvent::Exit = event {
            handle.state::<pty::PtyState>().stop_now();
            stop_sidecar(handle);
            // Solo hay un motor activo, pero parar los motores con servidor es
            // idempotente y barato.
            let oc = handle.state::<opencode::OcState>();
            tauri::async_runtime::block_on(opencode::stop(&oc.0, "exit"));
            tauri::async_runtime::block_on(llama::stop(&llama_slot, "exit"));
            tauri::async_runtime::block_on(mlx_process::stop(&mlx_slot, "exit"));
        }
    });
}

#[cfg(test)]
mod tests {
    use super::{read_line_bounded, LineRead};
    use tokio::io::AsyncWriteExt;

    /// Escribe `data` en el lado del escritor y lo cierra (EOF posterior).
    /// Devuelve el lado del lector.
    fn feed(data: &[u8]) -> tokio::io::DuplexStream {
        let (a, b) = tokio::io::duplex(64 * 1024);
        let data = data.to_vec();
        tokio::spawn(async move {
            let mut a = a;
            let _ = a.write_all(&data).await;
            let _ = a.shutdown().await;
        });
        b
    }

    #[tokio::test]
    async fn lee_lineas_completas_y_eof() {
        let mut reader = feed(b"primera\nsegunda\r\n");
        let mut buf = Vec::new();
        assert_eq!(
            read_line_bounded(&mut reader, &mut buf, 1024).await.unwrap(),
            LineRead::Line(b"primera".to_vec())
        );
        // `\r\n` también se recorta.
        assert_eq!(
            read_line_bounded(&mut reader, &mut buf, 1024).await.unwrap(),
            LineRead::Line(b"segunda".to_vec())
        );
        assert_eq!(
            read_line_bounded(&mut reader, &mut buf, 1024).await.unwrap(),
            LineRead::Eof
        );
    }

    #[tokio::test]
    async fn eof_inmediato() {
        let (a, mut reader) = tokio::io::duplex(64);
        drop(a);
        let mut buf = Vec::new();
        assert_eq!(
            read_line_bounded(&mut reader, &mut buf, 64).await.unwrap(),
            LineRead::Eof
        );
    }

    #[tokio::test]
    async fn linea_partida_en_eof_se_descarta() {
        // El sidecar murió a media escritura: la parcial nunca era JSON válido.
        let mut reader = feed(b"parcial");
        let mut buf = Vec::new();
        assert_eq!(
            read_line_bounded(&mut reader, &mut buf, 1024).await.unwrap(),
            LineRead::Eof
        );
    }

    #[tokio::test]
    async fn sin_salto_antes_del_tope_es_protocolo_roto() {
        let (mut a, mut reader) = tokio::io::duplex(64);
        let writer = tokio::spawn(async move {
            let _ = a.write_all(b"123456789012").await;
            // Se mantiene vivo un poco: el lector debe fallar por TOPE, no por EOF.
            tokio::time::sleep(std::time::Duration::from_millis(100)).await;
        });
        let mut buf = Vec::new();
        assert_eq!(
            read_line_bounded(&mut reader, &mut buf, 8).await.unwrap(),
            LineRead::TooLong
        );
        writer.await.unwrap();
    }

    #[tokio::test]
    async fn salto_exactamente_en_el_tope_es_linea_valida() {
        // 7 bytes + `\n` = 8 = `max`: la línea cabe exacta y es válida.
        let mut reader = feed(b"1234567\n");
        let mut buf = Vec::new();
        assert_eq!(
            read_line_bounded(&mut reader, &mut buf, 8).await.unwrap(),
            LineRead::Line(b"1234567".to_vec())
        );
    }
}
