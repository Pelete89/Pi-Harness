//! Tercer motor: **llama.cpp**.
//!
//! Fase L2: proceso y backends en Rust.
//!
//! Reglas del plan (`docs/plan-llama-cpp.md` §3.1):
//! - Rust gestiona el proceso; React habla con HTTP/SSE.
//! - No comparte estado con Pi ni con opencode.
//! - La clave efímera se genera aquí, se devuelve por el invoke y nunca se registra.
//! - La parada es por grupo: `SIGTERM` → 3 s → `killpg`.
//! - El handshake se lee del log: `listening on http://127.0.0.1:<puerto>`.

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::hash::{Hash, Hasher};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::Arc;
use std::time::{Duration, SystemTime};
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::{Child, Command};
use tokio::sync::Mutex;

use crate::llama_detect;
use crate::llama_download;

const HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(30);
const VERSION_TIMEOUT: Duration = Duration::from_secs(20);
const STOP_GRACE: Duration = Duration::from_secs(3);
const WATCH_INTERVAL: Duration = Duration::from_millis(300);
const LIST_DEVICES_TIMEOUT: Duration = Duration::from_secs(3);

/// Flags de arranque que escribe el panel del motor (F8). La UI manda **texto** y Rust
/// valida: `llama-server` ignora un valor mal formado y arranca con otros defaults, y ese
/// cambio silencioso no se vería en la UI. Vacío = lo decide el server (la misma regla
/// que el muestreo, D-L11).
///
/// Medido en `b12521`:
/// - `--ctx-size 0` → `n_ctx` del slot es el del modelo (32768 con gemma-3-270m);
/// - `--ctx-size 8192 --parallel 1` → `n_ctx` 8192; con `--parallel 2` el slot recibe
///   `ctx / parallel` (4096), así que el contexto es **total**, no por slot;
/// - `--n-gpu-layers` admite `all`, `auto` y números;
/// - `--flash-attn auto` y `--sleep-idle-seconds 10` arrancan sin queja.
#[derive(Default, Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LlFlags {
    /// `-c` / `--ctx-size` (contexto **total**, compartido entre slots).
    ctx_size: Option<String>,
    /// `-np` / `--parallel` (nº de slots; `-1` = auto).
    parallel: Option<String>,
    /// `-ngl` / `--n-gpu-layers` (`all`, `auto` o número).
    gpu_layers: Option<String>,
    /// `-fa` / `--flash-attn` (`on`, `off`, `auto`).
    flash_attn: Option<String>,
    /// `--sleep-idle-seconds` (`-1` = nunca duerme).
    sleep_idle_seconds: Option<String>,
}

/// Un campo numérico con rango: el texto se acepta tal cual si es entero y está dentro.
fn flag_int(nombre: &str, raw: &str, min: i64, max: i64) -> Result<String, String> {
    let texto = raw.trim();
    let valor: i64 = texto
        .parse()
        .map_err(|_| format!("{nombre} «{texto}» no es un número entero"))?;
    if valor < min || valor > max {
        return Err(format!("{nombre} «{valor}» está fuera de {min}..={max}"));
    }
    Ok(valor.to_string())
}

impl LlFlags {
    /// Solo los campos escritos, validados. Un campo inválido se rechaza con motivo.
    pub fn to_args(&self) -> Result<Vec<String>, String> {
        let mut args: Vec<String> = Vec::new();

        if let Some(raw) = self.ctx_size.as_deref().map(str::trim) {
            if !raw.is_empty() {
                args.push("--ctx-size".to_string());
                args.push(flag_int("contexto", raw, 0, 1_048_576)?);
            }
        }

        if let Some(raw) = self.parallel.as_deref().map(str::trim) {
            if !raw.is_empty() {
                args.push("--parallel".to_string());
                args.push(flag_int("slots", raw, -1, 128)?);
            }
        }

        if let Some(raw) = self.gpu_layers.as_deref().map(str::trim) {
            if !raw.is_empty() {
                let normalizado = raw.to_lowercase();
                if normalizado != "all" && normalizado != "auto" {
                    let valor: i64 = normalizado
                        .parse()
                        .map_err(|_| format!("capas GPU «{raw}» no es número, `all` ni `auto`"))?;
                    if !(-1..=1000).contains(&valor) {
                        return Err(format!("capas GPU «{valor}» está fuera de -1..=1000"));
                    }
                }
                args.push("--n-gpu-layers".to_string());
                args.push(normalizado);
            }
        }

        if let Some(raw) = self.flash_attn.as_deref().map(str::trim) {
            if !raw.is_empty() {
                let normalizado = raw.to_lowercase();
                if !matches!(normalizado.as_str(), "on" | "off" | "auto") {
                    return Err(format!("flash attention «{raw}» debe ser on, off o auto"));
                }
                args.push("--flash-attn".to_string());
                args.push(normalizado);
            }
        }

        if let Some(raw) = self.sleep_idle_seconds.as_deref().map(str::trim) {
            if !raw.is_empty() {
                args.push("--sleep-idle-seconds".to_string());
                args.push(flag_int("descanso", raw, -1, 86_400)?);
            }
        }

        Ok(args)
    }

    /// Lo que quedó escrito, ya validado (para que la UI enseñe «aplicado en este arranque»).
    pub fn applied(&self) -> Value {
        json!({
            "ctxSize": self.ctx_size.as_deref().map(str::trim).filter(|v| !v.is_empty()),
            "parallel": self.parallel.as_deref().map(str::trim).filter(|v| !v.is_empty()),
            "gpuLayers": self.gpu_layers.as_deref().map(str::trim).filter(|v| !v.is_empty()),
            "flashAttn": self.flash_attn.as_deref().map(str::trim).filter(|v| !v.is_empty()),
            "sleepIdleSeconds": self.sleep_idle_seconds.as_deref().map(str::trim).filter(|v| !v.is_empty()),
        })
    }
}

pub struct LlProcess {
    child: Child,
    url: String,
    api_key: String,
    port: u16,
    backend: String,
    version: String,
    models_dir: PathBuf,
    plugin_path: Option<PathBuf>,
    /// Flags que se usaron en **este** arranque (F8).
    flags: Value,
}

#[derive(Default)]
pub struct LlInner {
    process: Option<LlProcess>,
    /// Configuración del motor (`config.json`): backend preferido, caché de detección
    /// y **permisos por proyecto**. `pub(crate)` para que `llama_tools` los lea/escriba
    /// sin duplicar la copia en memoria.
    pub(crate) config: llama_detect::LlConfig,
}

#[derive(Default)]
pub struct LlState(pub Arc<Mutex<LlInner>>);

impl LlState {
    pub fn new() -> Self {
        Self(Arc::new(Mutex::new(LlInner {
            process: None,
            config: llama_detect::load_config(),
        })))
    }
}

#[tauri::command]
pub async fn llama_start(
    app: AppHandle,
    state: State<'_, LlState>,
    flags: Option<LlFlags>,
) -> Result<Value, String> {
    let slot = state.0.clone();
    let flags = flags.unwrap_or_default();
    // Los flags del panel se validan aquí y se pasan al router. El router los propaga al
    // hijo que carga cada modelo (medido), así que `-c` y `-fa` llegan al modelo.
    let extra_args = flags.to_args()?;
    let gpu_layers_written = flags
        .gpu_layers
        .as_deref()
        .map(str::trim)
        .is_some_and(|v| !v.is_empty());

    // El lock se suelta aquí a propósito: `tokio::sync::Mutex` **no es reentrante** y
    // este comando vuelve a bloquearlo al final para publicar el proceso. Si se
    // mantuviera tomado durante el arranque, el segundo `lock()` de la misma tarea
    // esperaría para siempre: el `invoke` no respondería (el frontend se queda sin
    // `handle`) y `llama_stop` tampoco podría entrar (no se podría cambiar de motor).
    let (existing, mut config) = {
        let guard = slot.lock().await;
        let existing = guard.process.as_ref().map(|p| {
            json!({
                "url": p.url,
                "apiKey": p.api_key,
                "port": p.port,
                "backend": p.backend,
                "version": p.version,
                "pid": p.child.id(),
                "modelsDir": p.models_dir.display().to_string(),
                "pluginPath": p.plugin_path.as_ref().map(|p| p.display().to_string()),
                "flags": p.flags.clone(),
            })
        });
        (existing, guard.config.clone())
    };

    if let Some(value) = existing {
        return Ok(value);
    }

    let detection = llama_detect::cached_or_live();
    config.detection_cache = Some(detection.clone());
    let backend = select_backend(&config, &detection);
    let plugin_path = llama_detect::plugin_path_for(&backend);

    let (bin, searched) = resolve_binary(&app).await?;
    let version = binary_version(&bin).await?;

    reap_stale_router().await;

    let api_key = random_api_key();
    let models_dir = llama_detect::models_dir();
    std::fs::create_dir_all(&models_dir)
        .map_err(|e| format!("no se pudo crear {}: {e}", models_dir.display()))?;

    let path_env = crate::sidecar_path().await;
    let models_dir_str = models_dir.display().to_string();
    // `--n-gpu-layers` fijo (99 GPU / 0 CPU) **solo** si el panel no escribió capas GPU.
    let n_gpu_layers_str = if backend == "cpu" { "0" } else { "99" }.to_string();
    let mut launch_args: Vec<String> = vec![
        "--models-dir".to_string(),
        models_dir_str.clone(),
        "--no-models-autoload".to_string(),
    ];
    if !gpu_layers_written {
        launch_args.push("--n-gpu-layers".to_string());
        launch_args.push(n_gpu_layers_str.clone());
    }
    launch_args.extend(extra_args.clone());
    launch_args.extend([
        "--host".to_string(),
        "127.0.0.1".to_string(),
        "--port".to_string(),
        "0".to_string(),
        "--api-key".to_string(),
        api_key.clone(),
        "--cors-origins".to_string(),
        // llama.cpp copia este valor **tal cual** en `Access-Control-Allow-Origin`, y
        // esa cabecera solo admite **un** origen (o `*`): una lista con comas es
        // inválida y el webview rechaza el `fetch` (el catálogo y el chat fallaban
        // sin mensaje claro). Con `*` el server refleja el `Origin` de la petición,
        // así que sirve para dev (`http://localhost:1421`) y para producción
        // (`tauri://localhost`). La protección real es la API key, que es efímera.
        "*".to_string(),
        "--metrics".to_string(),
        "--log-colors".to_string(),
        "off".to_string(),
    ]);

    let mut command = Command::new(&bin);
    command
        .args(launch_args)
        .env("PATH", &path_env)
        .current_dir(bin.parent().unwrap_or_else(|| Path::new(".")))
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);

    if let Some(plugin) = &plugin_path {
        command.env("GGML_BACKEND_PATH", plugin);
    }
    // D-L13: la descarga la hace el server, así que el token de Hugging Face tiene que
    // llegarle por entorno (modelos *gated*). Se reenvía si el usuario lo exportó; el
    // token no se guarda en `config.json` ni se registra.
    if let Ok(token) = std::env::var("HF_TOKEN") {
        if !token.trim().is_empty() {
            command.env("HF_TOKEN", token);
            eprintln!("[llama] HF_TOKEN presente: modelos gated habilitados");
        }
    }
    if backend == "rocm" {
        // D-L27: el override es **explícito y por GPU**. Se usa el de la GPU que lo tenga
        // activado; el global (`rocmOverride`) queda como último recurso heredado.
        let override_value = active_rocm_override(&config, &detection)
            .or_else(|| config.rocm_override.clone());
        if let Some(override_) = override_value {
            eprintln!("[llama] HSA_OVERRIDE_GFX_VERSION={override_} (activado en el panel)");
            command.env("HSA_OVERRIDE_GFX_VERSION", &override_);
        }
    }

    #[cfg(unix)]
    command.process_group(0);

    // El router **no debe sobrevivir a la app**. `kill_on_drop` no basta cuando el
    // proceso muere de golpe (un `pkill`, un `tauri dev` que recompila y relanza, un
    // cierre con SIGKILL): ahí no se ejecuta ni `RunEvent::Exit` ni el `Drop`. Con
    // `PR_SET_PDEATHSIG` el kernel manda SIGTERM al router al morir el padre, y el
    // router se lleva a sus hijos. Medido en dev: sin esto quedaban routers vivos en
    // cada recompilación (5 huérfanos acumulados antes de arreglarlo).
    #[cfg(target_os = "linux")]
    unsafe {
        command.pre_exec(|| {
            libc::prctl(libc::PR_SET_PDEATHSIG, libc::SIGTERM);
            Ok(())
        });
    }

    eprintln!("[llama] lanzando {}", bin.display());
    let mut child = command
        .spawn()
        .map_err(|e| format!("no se pudo lanzar {} ({e})", bin.display()))?;

    let stdout_pipe = child.stdout.take();
    let stderr_pipe = child.stderr.take();
    let mut stdout = BufReader::new(stdout_pipe.ok_or("stdout del servidor no está disponible")?);
    let mut stderr = BufReader::new(stderr_pipe.ok_or("stderr del servidor no está disponible")?);

    let mut handshake_output = String::new();
    let mut stdout_line = String::new();
    let mut stderr_line = String::new();
    let port = match tokio::time::timeout(HANDSHAKE_TIMEOUT, async {
        let mut port = None;
        let mut stdout_done = false;
        let mut stderr_done = false;

        while port.is_none() && !(stdout_done && stderr_done) {
            tokio::select! {
                res = stdout.read_line(&mut stdout_line), if !stdout_done => {
                    match res {
                        Ok(0) => stdout_done = true,
                        Ok(_) => {
                            handshake_output.push_str(&stdout_line);
                            stdout_line.clear();
                            port = llama_detect::parse_port(&handshake_output);
                        }
                        Err(_) => stdout_done = true,
                    }
                }
                res = stderr.read_line(&mut stderr_line), if !stderr_done => {
                    match res {
                        Ok(0) => stderr_done = true,
                        Ok(_) => {
                            handshake_output.push_str(&stderr_line);
                            stderr_line.clear();
                            port = llama_detect::parse_port(&handshake_output);
                        }
                        Err(_) => stderr_done = true,
                    }
                }
            }
        }

        Ok::<_, String>(port)
    })
    .await
    {
        Ok(Ok(p)) => p,
        Ok(Err(e)) => return Err(e),
        Err(_) => {
            return Err(format!(
                "handshake timeout ({} s): {}",
                HANDSHAKE_TIMEOUT.as_secs(),
                llama_detect::trim_line(&handshake_output)
            ));
        }
    };

    let port = port.ok_or_else(|| {
        format!(
            "no se leyó `listening on http://127.0.0.1:<puerto>`: {}",
            llama_detect::trim_line(&handshake_output)
        )
    })?;

    let url = format!("http://127.0.0.1:{port}");
    eprintln!("[llama] escuchando en {url}");

    let pid = child.id();
    let applied = flags.applied();
    let mut guard = slot.lock().await;
    guard.process = Some(LlProcess {
        child,
        url: url.clone(),
        api_key: api_key.clone(),
        port,
        backend: backend.clone(),
        version: version.clone(),
        models_dir: models_dir.clone(),
        plugin_path: plugin_path.clone(),
        flags: applied.clone(),
    });
    guard.config = config.clone();
    drop(guard);
    write_router_pid(pid);
    eprintln!("[llama] proceso registrado (pid {pid:?}, backend {backend})");

    drain_reader("stdout".to_string(), stdout, app.clone());
    drain_reader("stderr".to_string(), stderr, app.clone());
    watch(app.clone(), slot.clone());

    let backend_state = detection
        .get("gpus")
        .and_then(|g| g.as_array())
        .and_then(|gpus| {
            gpus.iter().find_map(|gpu| {
                gpu.get("backends")
                    .and_then(|b| b.get(&backend))
                    .cloned()
            })
        });

    Ok(json!({
        "url": url,
        "apiKey": api_key,
        "port": port,
        "backend": backend,
        "version": version,
        "pid": pid,
        "modelsDir": models_dir.display().to_string(),
        "pluginPath": plugin_path.as_ref().map(|p| p.display().to_string()),
        "pluginDir": llama_detect::plugin_dir().display().to_string(),
        "pluginDirForBackend": llama_detect::plugin_dir_for(&backend).display().to_string(),
        "pluginExists": llama_detect::plugin_exists(&backend),
        "nGpuLayers": n_gpu_layers_str.parse::<i32>().unwrap_or(0),
        "flags": applied,
        "flagArgs": extra_args,
        "configPath": llama_detect::config_path().display().to_string(),
        "detection": detection,
        "fallback": backend != detection.get("recommended").and_then(|v| v.as_str()).unwrap_or("cpu"),
        "backendState": backend_state,
        "handshakeNoise": llama_detect::trim_line(&handshake_output),
        "searched": searched,
    }))
}

#[tauri::command]
pub async fn llama_stop(state: State<'_, LlState>) -> Result<Value, String> {
    stop(&state.0, "comando").await;
    Ok(Value::Null)
}

#[tauri::command]
pub async fn llama_status(state: State<'_, LlState>) -> Result<Value, String> {
    let guard = state.0.lock().await;
    let Some(p) = guard.process.as_ref() else {
        return Ok(Value::Null);
    };

    Ok(json!({
        "url": p.url,
        "port": p.port,
        "backend": p.backend,
        "version": p.version,
        "pid": p.child.id(),
        "modelsDir": p.models_dir.display().to_string(),
        "pluginPath": p.plugin_path.as_ref().map(|p| p.display().to_string()),
        "pluginDir": llama_detect::plugin_dir().display().to_string(),
        "pluginDirForBackend": llama_detect::plugin_dir_for(&p.backend).display().to_string(),
        "configPath": llama_detect::config_path().display().to_string(),
        "devices": guard.config.last_devices,
        "preferredBackend": guard.config.preferred_backend,
        "backendPreferences": guard.config.backend_preferences,
        "overrides": guard.config.overrides,
        "detectionCache": guard.config.detection_cache,
        "flags": p.flags.clone(),
    }))
}

#[tauri::command]
pub async fn llama_detect(
    state: State<'_, LlState>,
    force: Option<bool>,
) -> Result<Value, String> {
    // REFRESCAR de la UI pasa `force: true`: si no, el TTL de 24 h devolvería el caché
    // y el botón no serviría para nada (D-L36).
    let detection = if force.unwrap_or(false) {
        llama_detect::llama_detect()
    } else {
        llama_detect::cached_or_live()
    };
    let mut guard = state.0.lock().await;
    guard.config.detection_cache = Some(detection.clone());
    let gpus = detection.get("gpus").and_then(|g| g.as_array()).map(|g| g.len()).unwrap_or(0);
    let recommended = detection.get("recommended").and_then(|v| v.as_str()).unwrap_or("cpu");
    eprintln!(
        "[llama] detección: {gpus} GPU(s), recomendado {recommended}{}",
        if force.unwrap_or(false) { " (forzada)" } else { "" }
    );
    Ok(detection)
}

#[tauri::command]
pub async fn llama_download_backend(
    state: State<'_, LlState>,
    backend: String,
    consent: bool,
    force: bool,
) -> Result<Value, String> {
    let result = llama_download::prepare_backend(&backend, consent, force).await?;
    let mut guard = state.0.lock().await;
    guard.config = llama_detect::load_config();
    Ok(result)
}

#[tauri::command]
pub async fn llama_backends_available() -> Result<Value, String> {
    let plugin_dir = llama_detect::plugin_dir();
    let mut plugins = serde_json::Map::new();
    for backend in ["vulkan", "rocm", "metal", "cuda", "cpu"] {
        plugins.insert(
            backend.to_string(),
            json!({
                "exists": llama_detect::plugin_exists(backend),
                "path": llama_detect::plugin_path_for(backend).map(|p| p.display().to_string()),
                "dir": llama_detect::plugin_dir_for(backend).display().to_string(),
                "sizeMB": llama_detect::plugin_size_mb(backend),
            }),
        );
    }

    Ok(json!({
        "version": llama_detect::PINNED_VERSION,
        "pluginDir": plugin_dir.display().to_string(),
        "plugins": plugins,
    }))
}

/// Activa o desactiva `HSA_OVERRIDE_GFX_VERSION` para **una GPU** (D-L27).
///
/// Es explícito a propósito: un override global puede romper una GPU que sí está
/// soportada, así que se guarda por `pciId` y solo se aplica a esa GPU. `None` (o vacío)
/// borra la entrada.
#[tauri::command]
pub async fn llama_override_set(
    state: State<'_, LlState>,
    gpu_key: String,
    override_value: Option<String>,
) -> Result<Value, String> {
    let mut guard = state.0.lock().await;
    match override_value.as_deref().map(str::trim) {
        Some(value) if !value.is_empty() => {
            guard
                .config
                .overrides
                .insert(gpu_key.clone(), value.to_string());
        }
        _ => {
            guard.config.overrides.remove(&gpu_key);
        }
    }
    let path = llama_detect::save_config(&guard.config)?;
    eprintln!(
        "[llama] override de {} → {:?}",
        gpu_key,
        guard.config.overrides.get(&gpu_key)
    );
    Ok(json!({
        "gpuKey": gpu_key,
        "overrides": guard.config.overrides,
        "configPath": path.display().to_string(),
    }))
}

#[tauri::command]
pub async fn llama_devices(
    app: AppHandle,
    state: State<'_, LlState>,
    backend: String,
) -> Result<Value, String> {
    let override_value = {
        let guard = state.0.lock().await;
        active_rocm_override(&guard.config, &guard.config.detection_cache.clone().unwrap_or(Value::Null))
    };
    let run = run_list_devices(&app, &backend, override_value).await?;
    let mut guard = state.0.lock().await;
    guard.config.last_devices = Some(run.output.clone());
    let path = llama_detect::save_config(&guard.config)?;
    Ok(json!({
        "backend": backend,
        "pluginPath": run.plugin_path,
        "output": run.output,
        "configPath": path.display().to_string(),
    }))
}

#[tauri::command]
pub async fn llama_test_backend(
    app: AppHandle,
    state: State<'_, LlState>,
    backend: String,
) -> Result<Value, String> {
    let override_value = {
        let guard = state.0.lock().await;
        active_rocm_override(&guard.config, &guard.config.detection_cache.clone().unwrap_or(Value::Null))
    };
    let run = run_list_devices(&app, &backend, override_value.clone()).await?;

    let mut guard = state.0.lock().await;
    let ok = list_devices_ok(&backend, &run.output);
    let preference_written = ok && backend != "cpu";

    let mut preference_keys: Vec<String> = Vec::new();
    if preference_written {
        let detection = guard
            .config
            .detection_cache
            .clone()
            .unwrap_or_else(llama_detect::llama_detect);
        // D-L30: la preferencia se escribe **por GPU** (clave: su `pciId`).
        preference_keys = record_gpu_preference(&mut guard.config, &backend, &run.output, &detection);
    }
    guard.config.last_devices = Some(run.output.clone());
    // D-L27: PROBAR **no** escribe overrides. Se activan a mano en el panel (por GPU) y
    // aquí solo se informa del que se habría usado en la prueba.
    let path = llama_detect::save_config(&guard.config)?;

    Ok(json!({
        "backend": backend,
        "pluginPath": run.plugin_path,
        "output": run.output,
        "ok": ok,
        "preferenceWritten": preference_written,
        "preferenceKeys": preference_keys,
        "overrideUsed": override_value,
        "gfx": run.gfx,
        "configPath": path.display().to_string(),
    }))
}

pub async fn stop(slot: &Arc<Mutex<LlInner>>, reason: &str) {
    let mut guard = slot.lock().await;
    let Some(mut process) = guard.process.take() else {
        return;
    };
    write_router_pid(None);

    #[cfg(unix)]
    if let Some(pid) = process.child.id() {
        unsafe {
            libc::kill(-(pid as i32), libc::SIGTERM);
        }
    }

    if tokio::time::timeout(STOP_GRACE, process.child.wait()).await.is_ok() {
        eprintln!("[llama] parado por SIGTERM (origen: {reason})");
        return;
    }

    #[cfg(unix)]
    if let Some(pid) = process.child.id() {
        eprintln!("[llama] no salió en {} s; matando el grupo", STOP_GRACE.as_secs());
        unsafe {
            libc::kill(-(pid as i32), libc::SIGKILL);
        }
    }

    #[cfg(not(unix))]
    {
        eprintln!("[llama] no salió en {} s; matando el proceso", STOP_GRACE.as_secs());
        let _ = process.child.start_kill();
    }

    let _ = process.child.wait().await;
}

// ---------------------------------------------------------------------------
// Router huérfano (pidfile)
// ---------------------------------------------------------------------------

/// Fichero con el pid del router vivo. Sirve para **barrer el huérfano** del arranque
/// anterior: en dev, `tauri dev` relanza la app al recompilar y el hijo no siempre
/// recibe señal (medido: 5 routers vivos acumulados en una sesión de trabajo).
pub fn router_pid_path() -> std::path::PathBuf {
    llama_detect::data_dir().join("router.pid")
}

#[cfg(target_os = "linux")]
fn is_our_router(pid: i32) -> bool {
    let Ok(raw) = std::fs::read(format!("/proc/{pid}/cmdline")) else {
        return false;
    };
    let cmdline = String::from_utf8_lossy(&raw);
    if !cmdline.contains("llama-server") {
        return false;
    }
    // El `--models-dir` es nuestro y cambia poco: identifica al router con seguridad.
    let models_dir = llama_detect::models_dir().display().to_string();
    cmdline.split('\0').any(|arg| arg == models_dir)
}

/// Mata el router del arranque anterior si sigue vivo. Solo toca un proceso que
/// (a) está en el pidfile y (b) sigue siendo **un llama-server con nuestro
/// `--models-dir`**: nunca mata el server de otra app o de otro perfil.
///
/// **Escala a SIGKILL**: medido con un huérfano real (pid 60123), el router con un
/// modelo cargado **no muere con SIGTERM** (se queda en `S (sleeping)`), así que un
/// solo SIGTERM no bastaba. Se manda al **grupo** (`-pid`) porque el router es líder
/// de grupo y así se lleva también a los hijos de los modelos cargados.
pub async fn reap_stale_router() {
    let path = router_pid_path();
    let Ok(text) = std::fs::read_to_string(&path) else {
        return;
    };
    let _ = std::fs::remove_file(&path);

    let Ok(pid) = text.trim().parse::<i32>() else {
        return;
    };
    if pid <= 1 {
        return;
    }

    #[cfg(target_os = "linux")]
    {
        if !is_our_router(pid) {
            return;
        }
        eprintln!("[llama] router huérfano {pid}: SIGTERM al grupo");
        unsafe {
            libc::kill(-pid, libc::SIGTERM);
            libc::kill(pid, libc::SIGTERM);
        }
        tokio::time::sleep(Duration::from_millis(1500)).await;
        if is_our_router(pid) {
            eprintln!("[llama] router huérfano {pid}: no salió, SIGKILL al grupo");
            unsafe {
                libc::kill(-pid, libc::SIGKILL);
                libc::kill(pid, libc::SIGKILL);
            }
        }
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = pid;
    }
}

fn write_router_pid(pid: Option<u32>) {
    let path = router_pid_path();
    if let Some(dir) = path.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    match pid {
        Some(pid) => {
            let _ = std::fs::write(&path, pid.to_string());
        }
        None => {
            let _ = std::fs::remove_file(&path);
        }
    }
}

// ---------------------------------------------------------------------------
// Resolución del binario, versión y backend
// ---------------------------------------------------------------------------

/// Rutas del `llama-server` **relativas** a la carpeta de recursos o al ejecutable.
///
/// En macOS universal conviven las dos slices (`resources/llama-arm64` y
/// `resources/llama-x64`) porque los recursos son compartidos y `resources/llama/` solo
/// tiene la de la máquina que compiló: se prueba primero la de **esta** arquitectura.
/// En Linux solo existe `resources/llama/` (aunque la lista la nombre también).
fn relative_candidates(arch: &str) -> Vec<String> {
    let arch_tree = match arch {
        "aarch64" => "resources/llama-arm64",
        "x86_64" => "resources/llama-x64",
        _ => "resources/llama",
    };
    vec![
        format!("{arch_tree}/llama-server"),
        "resources/llama/llama-server".to_string(),
        "llama/llama-server".to_string(),
    ]
}

async fn resolve_binary(app: &AppHandle) -> Result<(PathBuf, Vec<String>), String> {
    let mut searched: Vec<String> = Vec::new();

    if let Ok(value) = std::env::var("PI_LLAMA_BIN") {
        let path = PathBuf::from(&value);
        if path.is_file() {
            return Ok((path, searched));
        }
        searched.push(format!("PI_LLAMA_BIN={value} (no existe)"));
    }

    let relatives = relative_candidates(std::env::consts::ARCH);

    if let Ok(res) = app.path().resource_dir() {
        for relative in &relatives {
            let candidate = res.join(relative);
            if candidate.is_file() {
                return Ok((candidate, searched));
            }
            searched.push(candidate.display().to_string());
        }
    }

    if let Some(Some(dir)) = crate::EXE_DIR.get() {
        for relative in &relatives {
            let candidate = dir.join(relative);
            if candidate.is_file() {
                return Ok((candidate, searched));
            }
            searched.push(candidate.display().to_string());
        }
    }

    if let Ok(cwd) = std::env::current_dir() {
        for base in [
            cwd.join(format!("src-tauri/{}", relatives[0].trim_end_matches("/llama-server"))),
            cwd.join("src-tauri/resources/llama"),
            cwd.join("resources/llama"),
            cwd.join("src-tauri/binaries/llama"),
            cwd.join("binaries/llama"),
        ] {
            let candidate = base.join("llama-server");
            if candidate.is_file() {
                return Ok((candidate, searched));
            }
            searched.push(candidate.display().to_string());
        }
    }

    if let Ok(path_env) = std::env::var("PATH") {
        for dir in path_env.split(':').filter(|s| !s.is_empty()) {
            let candidate = PathBuf::from(dir).join("llama-server");
            if candidate.is_file() {
                return Ok((candidate, searched));
            }
            searched.push(candidate.display().to_string());
        }
    }

    Err(format!(
        "No se encontró `llama-server`. Buscado: {}",
        searched.join(", ")
    ))
}

async fn binary_version(bin: &PathBuf) -> Result<String, String> {
    let output = match tokio::time::timeout(
        VERSION_TIMEOUT,
        Command::new(bin)
            .arg("--version")
            .current_dir(bin.parent().unwrap_or_else(|| Path::new(".")))
            .output(),
    )
    .await
    {
        Ok(Ok(output)) => output,
        Ok(Err(e)) => return Err(format!("{}: {e}", bin.display())),
        Err(_) => return Err(format!("{}: `--version` no respondió", bin.display())),
    };

    let text = String::from_utf8_lossy(&output.stdout).to_string();
    if let Some(idx) = text.find("build ") {
        let digits: String = text[idx + 6..]
            .chars()
            .take_while(|c| c.is_ascii_digit())
            .collect();
        if !digits.is_empty() {
            return Ok(format!("b{digits}"));
        }
    }
    Ok(llama_detect::PINNED_VERSION.to_string())
}

/// Orden de preferencia del plan (D-L3): ROCm → Vulkan → Metal → CPU.
///
/// Solo se usa **la primera vez**: si el usuario confirmó un backend con PROBAR, la
/// preferencia recordada (`config.preferred_backend`) manda (D-L30).
const BACKEND_ORDER: [&str; 3] = ["rocm", "vulkan", "metal"];

/// ¿Este backend necesita un plugin descargado? (Metal y CPU van en la base.)
fn needs_plugin(backend: &str) -> bool {
    matches!(backend, "vulkan" | "rocm")
}

/// ¿Ese backend está disponible **para esa GPU**?
fn gpu_usable(gpu: &Value, backend: &str) -> bool {
    if needs_plugin(backend) && !llama_detect::plugin_exists(backend) {
        return false;
    }
    gpu.get("backends")
        .and_then(|b| b.get(backend))
        .and_then(|s| s.get("state"))
        .and_then(|v| v.as_str())
        == Some("compatible_ahora")
}

/// ¿Se puede usar este backend ahora mismo con alguna GPU?
///
/// Clave: **Metal y CPU van dentro de la base** (no llevan plugin), y un veredicto
/// `compatible_ahora` de un backend que sí necesita plugin solo se cree si el plugin
/// está descargado. Sin esta distinción, macOS se quedaba siempre en CPU: se exigía
/// `libggml-metal.dylib` en el data dir, que por diseño no existe.
fn backend_usable(detection: &Value, backend: &str) -> bool {
    detection
        .get("gpus")
        .and_then(|g| g.as_array())
        .map(|gpus| gpus.iter().any(|gpu| gpu_usable(gpu, backend)))
        .unwrap_or(false)
}

/// Clave de una GPU en `config.backendPreferences`: el `pciId` y, si no hay, el nombre.
fn gpu_key(gpu: &Value) -> String {
    gpu.get("pciId")
        .and_then(|v| v.as_str())
        .filter(|value| !value.trim().is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| {
            gpu.get("name")
                .and_then(|v| v.as_str())
                .unwrap_or("gpu")
                .to_string()
        })
}

/// Override de ROCm activado para alguna GPU de la detección (D-L27).
fn active_rocm_override(config: &llama_detect::LlConfig, detection: &Value) -> Option<String> {
    let gpus = detection.get("gpus").and_then(|g| g.as_array())?;
    for gpu in gpus {
        if let Some(value) = config.overrides.get(&gpu_key(gpu)) {
            if !value.trim().is_empty() {
                return Some(value.clone());
            }
        }
    }
    None
}

fn select_backend(config: &llama_detect::LlConfig, detection: &Value) -> String {
    let gpus = detection.get("gpus").and_then(|g| g.as_array());

    // 1. Preferencia **por GPU** (D-L30): la de la GPU que la tenga y siga siendo usable.
    if let Some(gpus) = gpus {
        for gpu in gpus {
            let key = gpu_key(gpu);
            let Some(pref) = config.backend_preferences.get(&key) else {
                continue;
            };
            if BACKEND_ORDER.contains(&pref.as_str()) && gpu_usable(gpu, pref) {
                return pref.clone();
            }
        }
    }

    // 2. Preferencia **global** (configs anteriores a D-L30).
    if let Some(pref) = config.preferred_backend.as_deref() {
        if BACKEND_ORDER.contains(&pref) && backend_usable(detection, pref) {
            return pref.to_string();
        }
    }

    // 3. Lo que propone la detección, en el orden del plan.
    if let Some(rec) = detection.get("recommended").and_then(|v| v.as_str()) {
        if BACKEND_ORDER.contains(&rec) && backend_usable(detection, rec) {
            return rec.to_string();
        }
    }

    // 4. Orden del plan.
    for backend in BACKEND_ORDER {
        if backend_usable(detection, backend) {
            return backend.to_string();
        }
    }

    "cpu".to_string()
}

/// Escribe la preferencia **por GPU** tras un PROBAR correcto (D-L30) y devuelve las
/// claves tocadas. Si el backend cargó pero no se reconoció ninguna GPU en la salida,
/// no se escribe nada por GPU (solo el global heredado).
fn record_gpu_preference(
    config: &mut llama_detect::LlConfig,
    backend: &str,
    output: &str,
    detection: &Value,
) -> Vec<String> {
    let keys = confirmed_gpu_keys(output, detection);
    for key in &keys {
        config
            .backend_preferences
            .insert(key.clone(), backend.to_string());
    }
    // Global heredado: mantiene compatibilidad con configs/arranques antiguos.
    config.preferred_backend = Some(backend.to_string());
    keys
}

/// GPUs confirmadas por una salida de `--list-devices` (el nombre aparece en el log).
fn confirmed_gpu_keys(output: &str, detection: &Value) -> Vec<String> {
    let mut keys = Vec::new();
    let Some(gpus) = detection.get("gpus").and_then(|g| g.as_array()) else {
        return keys;
    };
    for gpu in gpus {
        let name = gpu.get("name").and_then(|v| v.as_str()).unwrap_or("");
        if !name.is_empty() && output.contains(name) {
            keys.push(gpu_key(gpu));
        }
    }
    keys
}


// ---------------------------------------------------------------------------
// Drenaje, handshake y supervisión
// ---------------------------------------------------------------------------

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
                    let clean = llama_detect::trim_line(&line);
                    eprintln!("[llama] {name}: {clean}");
                    let _ = app.emit("llama://log", json!({ "stream": name.clone(), "line": clean }));
                }
                Err(_) => break,
            }
        }
    });
}

fn watch(app: AppHandle, slot: Arc<Mutex<LlInner>>) {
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
                let _ = app.emit("llama://exited", json!({ "code": status.code() }));
                break;
            }

            tokio::time::sleep(WATCH_INTERVAL).await;
        }
    });
}

// ---------------------------------------------------------------------------
// `--list-devices` para PROBAR
// ---------------------------------------------------------------------------

struct RunDevices {
    output: String,
    plugin_path: Option<String>,
    gfx: Option<String>,
}

async fn run_list_devices(
    app: &AppHandle,
    backend: &str,
    override_value: Option<String>,
) -> Result<RunDevices, String> {
    let plugin_path = llama_detect::plugin_path_for(backend);
    let (bin, _) = resolve_binary(app).await?;

    let mut command = Command::new(&bin);
    command
        .arg("--list-devices")
        .current_dir(bin.parent().unwrap_or_else(|| Path::new(".")));
    if let Some(plugin) = &plugin_path {
        command.env("GGML_BACKEND_PATH", plugin);
    }
    // PROBAR con ROCm tiene que probar **con** el override si el usuario lo activó.
    if let Some(value) = override_value {
        if backend == "rocm" && !value.trim().is_empty() {
            command.env("HSA_OVERRIDE_GFX_VERSION", value);
        }
    }

    let output = match tokio::time::timeout(LIST_DEVICES_TIMEOUT, command.output()).await {
        Ok(Ok(output)) => output,
        Ok(Err(e)) => return Err(format!("{}: {e}", bin.display())),
        Err(_) => return Err(format!("{} no respondió en {} s", bin.display(), LIST_DEVICES_TIMEOUT.as_secs())),
    };

    let text = String::from_utf8_lossy(&output.stdout).to_string();
    let stderr = String::from_utf8_lossy(&output.stderr).to_string();
    let combined = format!("{text}{stderr}");
    let gfx = combined
        .split_whitespace()
        .find(|w| w.starts_with("gfx"))
        .map(|s| s.to_string());

    Ok(RunDevices {
        output: combined.trim().to_string(),
        plugin_path: plugin_path.map(|p| p.display().to_string()),
        gfx,
    })
}

fn list_devices_ok(backend: &str, output: &str) -> bool {
    if output.contains("failed to load") {
        return false;
    }
    if backend == "cpu" {
        return true;
    }
    if output.contains("(none)") {
        return false;
    }
    match backend {
        "vulkan" => output.to_lowercase().contains("vulkan"),
        "rocm" => output.to_lowercase().contains("hip") || output.to_lowercase().contains("gfx"),
        "metal" => output.to_lowercase().contains("metal"),
        _ => false,
    }
}

fn random_api_key() -> String {
    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    SystemTime::now().hash(&mut hasher);
    std::process::id().hash(&mut hasher);
    hasher.write_u64(0x5f3759df);
    format!("{:016x}", hasher.finish())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn handshake_lee_puerto() {
        assert_eq!(llama_detect::parse_port("listening on http://127.0.0.1:43161"), Some(43161));
    }

    #[test]
    fn probar_rechaza_plugin_roto() {
        assert!(!list_devices_ok(
            "vulkan",
            "failed to load /tmp/fake-broken.so\nAvailable devices: (none)"
        ));
    }

    #[test]
    fn probar_confirma_vulkan() {
        assert!(list_devices_ok(
            "vulkan",
            "Available devices:\n  Vulkan0: AMD Radeon 780M Graphics (RADV PHOENIX)"
        ));
    }

    // ---------------------------------------------------------------------
    // F8: flags de arranque del panel
    // ---------------------------------------------------------------------

    fn flags(ctx: Option<&str>, np: Option<&str>, ngl: Option<&str>, fa: Option<&str>, sleep: Option<&str>) -> LlFlags {
        LlFlags {
            ctx_size: ctx.map(str::to_string),
            parallel: np.map(str::to_string),
            gpu_layers: ngl.map(str::to_string),
            flash_attn: fa.map(str::to_string),
            sleep_idle_seconds: sleep.map(str::to_string),
        }
    }

    #[test]
    fn flags_vacios_no_escriben_argumentos() {
        // Vacío = lo decide el server (la regla de D-L11 aplicada al arranque).
        assert_eq!(flags(None, None, None, None, None).to_args().unwrap(), Vec::<String>::new());
        assert_eq!(flags(Some(""), Some("  "), None, None, None).to_args().unwrap(), Vec::<String>::new());
    }

    #[test]
    fn flags_escriben_la_forma_que_acepta_b12521() {
        // Nombres medidos con el router empaquetado (los acepta y los propaga al hijo).
        let args = flags(Some("8192"), Some("1"), Some("all"), Some("off"), Some("30"))
            .to_args()
            .unwrap();
        assert_eq!(
            args.join(" "),
            "--ctx-size 8192 --parallel 1 --n-gpu-layers all --flash-attn off --sleep-idle-seconds 30"
        );
    }

    #[test]
    fn capas_gpu_aceptan_auto_y_numeros_negativos() {
        // `auto`, `all` y `-1` (auto-selección) arrancan: medido en `b12521`.
        for valor in ["auto", "all", "ALL", "-1", "0", "99"] {
            let args = flags(None, None, Some(valor), None, None).to_args().unwrap();
            assert_eq!(args, vec!["--n-gpu-layers".to_string(), valor.to_lowercase()]);
        }
    }

    #[test]
    fn flags_rechazan_basura_con_motivo() {
        // Un valor mal formado no se manda: el server lo ignoraría en silencio y la UI
        // enseñaría algo que no está pasando.
        let err = flags(Some("abc"), None, None, None, None).to_args().unwrap_err();
        assert!(err.contains("contexto"), "{err}");
        let err = flags(Some("2000000"), None, None, None, None).to_args().unwrap_err();
        assert!(err.contains("fuera de"), "{err}");
        let err = flags(None, None, Some("todo"), None, None).to_args().unwrap_err();
        assert!(err.contains("capas GPU"), "{err}");
        let err = flags(None, None, None, Some("yes"), None).to_args().unwrap_err();
        assert!(err.contains("flash attention"), "{err}");
        let err = flags(None, None, None, None, Some("-2")).to_args().unwrap_err();
        assert!(err.contains("descanso"), "{err}");
    }

    #[test]
    fn flags_se_leen_en_camel_case() {
        // La UI manda camelCase; `serde(rename_all = "camelCase")` lo acepta.
        let config: LlFlags = serde_json::from_str(
            r#"{"ctxSize":"8192","parallel":"2","gpuLayers":"auto","flashAttn":"on","sleepIdleSeconds":"60"}"#,
        )
        .expect("camelCase");
        assert_eq!(config.ctx_size.as_deref(), Some("8192"));
        assert_eq!(config.sleep_idle_seconds.as_deref(), Some("60"));
        let aplicado = config.applied();
        assert_eq!(aplicado["ctxSize"], "8192");
        assert!(config.applied()["parallel"].is_string());
        assert!(flags(Some(""), None, None, None, None).applied()["ctxSize"].is_null());
    }

    // ---------------------------------------------------------------------
    // D-L30: preferencia por GPU
    // ---------------------------------------------------------------------

    /// Detección mínima con dos GPU y estados a medida.
    fn detection_con(estados: &[(&str, &str)]) -> Value {
        let gpus: Vec<Value> = estados
            .iter()
            .map(|(pci, state)| {
                json!({
                    "name": format!("GPU {pci}"),
                    "pciId": pci,
                    "vendor": "amd",
                    "backends": {
                        "vulkan": { "state": state, "reason": "test" },
                        "metal": { "state": "no_aplicable", "reason": "solo macOS" },
                        "cpu": { "state": "compatible_ahora", "reason": "base del paquete" },
                    },
                })
            })
            .collect();

        json!({ "gpus": gpus, "recommended": "vulkan", "cpuOnly": false })
    }

    #[test]
    fn preferencia_por_gpu_gana_a_la_global() {
        let mut config = llama_detect::LlConfig::default();
        // La GPU 0000:01 tiene confirmado "metal" (que no necesita plugin en este test);
        // la global dice "vulkan", que aquí no es usable porque no hay plugin.
        config
            .backend_preferences
            .insert("0000:01".to_string(), "metal".to_string());
        config.preferred_backend = Some("vulkan".to_string());

        let mut detection = detection_con(&[("0000:01", "compatible_ahora")]);
        // Metal solo es usable en macOS; se simula el veredicto de la base.
        if let Some(gpus) = detection.get_mut("gpus").and_then(|g| g.as_array_mut()) {
            gpus[0]["backends"]["metal"] = json!({ "state": "compatible_ahora" });
        }

        assert_eq!(select_backend(&config, &detection), "metal");
    }

    #[test]
    fn preferencia_de_otra_gpu_no_se_aplica() {
        let mut config = llama_detect::LlConfig::default();
        config
            .backend_preferences
            .insert("0000:99".to_string(), "metal".to_string());

        let detection = detection_con(&[("0000:01", "no_soportado")]);
        // Sin preferencia aplicable ni GPU compatible, cae a CPU.
        assert_eq!(select_backend(&config, &detection), "cpu");
    }

    #[test]
    fn preferencia_global_antigua_no_rompe_el_orden() {
        // `cpu` no está en BACKEND_ORDER (ahí solo entran GPU): la global se ignora.
        let config = llama_detect::LlConfig {
            preferred_backend: Some("cpu".to_string()),
            ..Default::default()
        };

        // Vulkan no soportado en esta GPU y Metal sí: la elección tiene que ser Metal,
        // sin fiarse del global. (Determinista: no depende de si hay plugin Vulkan
        // descargado en la máquina que corre los tests.)
        let mut detection = detection_con(&[("0000:01", "no_soportado")]);
        if let Some(gpus) = detection.get_mut("gpus").and_then(|g| g.as_array_mut()) {
            gpus[0]["backends"]["metal"] = json!({ "state": "compatible_ahora" });
        }

        assert_eq!(select_backend(&config, &detection), "metal");
    }

    #[test]
    fn claves_de_gpu_usan_pciid_y_caen_al_nombre() {
        assert_eq!(gpu_key(&json!({ "pciId": "1002:1900", "name": "X" })), "1002:1900");
        assert_eq!(gpu_key(&json!({ "pciId": "", "name": "Radeon" })), "Radeon");
        assert_eq!(gpu_key(&json!({ "name": "Radeon" })), "Radeon");
    }

    #[test]
    fn proabar_confirma_solo_la_gpu_que_aparece() {
        let detection = detection_con(&[("0000:01", "compatible_ahora"), ("0000:02", "compatible_ahora")]);
        let output = "Available devices:\n  Vulkan0: GPU 0000:01 (24015 MiB)\n";
        assert_eq!(confirmed_gpu_keys(output, &detection), vec!["0000:01".to_string()]);
        assert!(confirmed_gpu_keys("Available devices:\n  (none)", &detection).is_empty());
    }

    #[test]
    fn proabar_escribe_la_preferencia_solo_en_la_gpu_confirmada() {
        let detection = detection_con(&[("0000:01", "compatible_ahora"), ("0000:02", "compatible_ahora")]);
        let mut config = llama_detect::LlConfig::default();

        // PROBAR de Vulkan con una sola GPU en `--list-devices`.
        let keys = record_gpu_preference(
            &mut config,
            "vulkan",
            "Available devices:\n  Vulkan0: GPU 0000:01 (24015 MiB)\n",
            &detection,
        );

        assert_eq!(keys, vec!["0000:01".to_string()]);
        assert_eq!(config.backend_preferences.get("0000:01"), Some(&"vulkan".to_string()));
        assert_eq!(config.backend_preferences.get("0000:02"), None);
        // El global se mantiene por compatibilidad.
        assert_eq!(config.preferred_backend.as_deref(), Some("vulkan"));

        // Un plugin roto (ninguna GPU en la salida) no escribe preferencia por GPU.
        let mut otro = llama_detect::LlConfig::default();
        let keys = record_gpu_preference(&mut otro, "vulkan", "Available devices:\n  (none)", &detection);
        assert!(keys.is_empty());
        assert!(otro.backend_preferences.is_empty());
    }

    #[test]
    fn override_activo_se_elige_por_gpu() {
        let detection = detection_con(&[("0000:01", "no_soportado"), ("0000:02", "no_soportado")]);
        let mut config = llama_detect::LlConfig::default();
        config
            .overrides
            .insert("0000:02".to_string(), "11.0.2".to_string());
        assert_eq!(active_rocm_override(&config, &detection).as_deref(), Some("11.0.2"));

        // Un override vacío no cuenta (equivale a desactivado).
        config.overrides.insert("0000:02".to_string(), "  ".to_string());
        assert_eq!(active_rocm_override(&config, &detection), None);

        // Sin GPUs en la detección tampoco hay override.
        assert_eq!(active_rocm_override(&config, &json!({ "gpus": [] })), None);
    }

    #[test]
    fn metal_no_exige_plugin() {
        // Metal va dentro de la base: `needs_plugin` debe decir que no.
        assert!(!needs_plugin("metal"));
        assert!(!needs_plugin("cpu"));
        assert!(needs_plugin("vulkan"));
        assert!(needs_plugin("rocm"));
    }

    #[test]
    fn candidatos_cubren_el_paquete() {
        // Lo que hay dentro del `.deb`: `usr/lib/Pi Harness/resources/llama/llama-server`.
        let linux = relative_candidates("x86_64");
        assert!(linux.iter().any(|p| p == "resources/llama/llama-server"));
        // En un paquete universal de macOS se prefiere la slice propia.
        assert_eq!(linux[0], "resources/llama-x64/llama-server");
        assert_eq!(
            relative_candidates("aarch64")[0],
            "resources/llama-arm64/llama-server"
        );
        // Último recurso heredado: junto al ejecutable (`usr/bin/llama/…`).
        assert_eq!(linux.last().unwrap(), "llama/llama-server");
    }

    #[test]
    fn probar_no_confirma_cpu_como_gpu() {
        assert!(list_devices_ok("cpu", "Available devices:\n  CPU"));
        assert!(!list_devices_ok("vulkan", "Available devices:\n  CPU"));
    }
}
