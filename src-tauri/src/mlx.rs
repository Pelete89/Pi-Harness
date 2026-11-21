//! Cuarto motor: **MLX** — catálogo de modelos seleccionados y detección (fase **M1**).
//!
//! Reglas del plan (`docs/plan-catalogo-mlx.md` §4, §11, §17):
//! - el catálogo es **un único JSON en Rust** (D6-A), leído con `include_str!`;
//! - `revision` fijado: una actualización del repo no cambia el modelo sin avisar;
//! - la caché de Hugging Face es la estándar y está **compartida** con otras
//!   herramientas (D3-A): aquí solo se lee, nunca se borra ni se escribe;
//! - M1 **no hace red ni instala nada**: solo decide estados.
//! - los veredictos salen de funciones puras (`entry_applies`, `runtime_status`,
//!   `model_status`, `resolve_state`) que aceptan las rutas como argumento, para poder
//!   probarlas sin hardware ni red (lección de D-L36);
//! - `std::env::consts::OS` devuelve `macos`, **no** `darwin`: comparar siempre con `macos`.

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

/// Versiones fijadas. Subirlas es un cambio de código (`runtime.json` + catálogo + UI),
/// no una actualización en caliente (D2).
pub const UV_VERSION: &str = "0.13.9";
pub const UV_SHA256: &str = "5aeca67f2283f75235de40d0bd9c0a5bbc5fce23b6d48b3bf9fa1b2db08382ca";
pub const MLX_LM_VERSION: &str = "0.32.2";
/// `mlx-lm` 0.32.2 arrastra `mlx-metal` 0.32.4; se fija igual para que el runtime no derive.
pub const MLX_VERSION: &str = "0.32.4";
pub const PYTHON_TARGET: &str = "3.12";
/// Python del sistema (3.9 en macOS) se rechaza siempre.
pub const PYTHON_MIN: (u32, u32) = (3, 11);

const CATALOG_JSON: &str = include_str!("../catalog/models.json");

/// Los seis estados de §4.2.
pub const S_NO_APPLICABLE: &str = "no_aplicable";
pub const S_FALTA_RUNTIME: &str = "falta_runtime";
pub const S_FALTA_DESCARGAR: &str = "falta_descargar";
pub const S_EN_CACHE: &str = "en_cache";
pub const S_LISTO: &str = "listo";
pub const S_ERROR: &str = "error";

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MlxRequires {
    #[serde(default)]
    pub os: String,
    #[serde(default)]
    pub arch: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MlxFeatures {
    #[serde(default)]
    pub thinking: bool,
    #[serde(default)]
    pub tools: bool,
}

/// Un fichero del catálogo. `sha256` solo existe para los ficheros LFS: en la caché de
/// HF los ficheros pequeños se guardan con el sha1 del blob de git, así que ahí la
/// verificación es solo por tamaño.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MlxFile {
    pub name: String,
    pub size: u64,
    #[serde(default)]
    pub sha256: Option<String>,
    #[serde(default)]
    pub lfs: bool,
    #[serde(default)]
    pub optional: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MlxEntry {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub runtime: String,
    pub repo: String,
    pub revision: String,
    #[serde(rename = "sizeBytes", default)]
    pub size_bytes: u64,
    #[serde(default)]
    pub quant: String,
    #[serde(default)]
    pub license: String,
    #[serde(rename = "minRamGB", default)]
    pub min_ram_gb: u32,
    #[serde(default)]
    pub requires: MlxRequires,
    #[serde(default)]
    pub features: MlxFeatures,
    #[serde(default)]
    pub notes: String,
    #[serde(default)]
    pub files: Vec<MlxFile>,
}

/// Lo que se escribió en `runtime.json` al instalar (M2). Aquí solo se lee.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeInfo {
    #[serde(rename = "uvVersion", default)]
    pub uv_version: String,
    #[serde(rename = "uvSha256", default)]
    pub uv_sha256: String,
    #[serde(default)]
    pub python: String,
    #[serde(rename = "mlxLmVersion", default)]
    pub mlx_lm_version: String,
    #[serde(rename = "mlxVersion", default)]
    pub mlx_version: String,
    #[serde(default)]
    pub venv_path: String,
    #[serde(rename = "installedAt", default)]
    pub installed_at: String,
    /// Tamaño del venv medido al instalar (MB). Es una estimación: lo muestra la UI
    /// antes de pedir consentimiento (§10).
    #[serde(rename = "venvSizeMB", default)]
    pub venv_size_mb: f64,
    #[serde(default)]
    pub verified: bool,
}

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeStatus {
    pub state: String,
    pub reason: Option<String>,
    pub data_dir: String,
    pub venv_path: String,
    pub runtime_json_path: String,
    pub uv_path: String,
    /// `venv/bin/mlx_lm.server`: el entry point real. `python -m mlx_lm.server` está
    /// deprecado, así que la verificación se apoya en este fichero.
    pub server_entry: Option<String>,
    pub python_ok: bool,
    pub installed: Option<RuntimeInfo>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileView {
    pub name: String,
    pub size: u64,
    pub optional: bool,
    pub lfs: bool,
    pub present: bool,
    pub size_ok: bool,
    pub path: String,
}

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelStatus {
    pub state: String,
    pub reason: Option<String>,
    pub cache_dir: String,
    pub snapshot_path: String,
    pub files_required: usize,
    pub files_present: usize,
    pub files_missing: Vec<String>,
    pub size_mismatches: Vec<String>,
    pub bytes_cached: u64,
    /// `true` cuando M2 escribió la verificación por SHA-256 de esta revisión.
    pub verified: bool,
    pub files: Vec<FileView>,
}

pub fn home_dir() -> PathBuf {
    // mlx.rs es independiente de `llama_detect` (regla de reparto del plan), así que
    // duplica esta ayuda en vez de importarla.
    if let Ok(h) = std::env::var("HOME") {
        PathBuf::from(h)
    } else if let Ok(h) = std::env::var("USERPROFILE") {
        PathBuf::from(h)
    } else {
        PathBuf::from(".")
    }
}

pub fn data_dir() -> PathBuf {
    home_dir()
        .join(".local")
        .join("share")
        .join("pi-harness")
        .join("mlx")
}

pub fn venv_dir() -> PathBuf {
    data_dir().join("venv")
}

pub fn uv_path() -> PathBuf {
    data_dir().join("bin").join("uv")
}

pub fn runtime_json_path() -> PathBuf {
    data_dir().join("runtime.json")
}

pub fn verified_json_path() -> PathBuf {
    data_dir().join("verified.json")
}

/// Caché estándar de HF (D3-A): `HF_HUB_CACHE` → `HF_HOME/hub` → `HOME/.cache/huggingface/hub`.
pub fn hf_cache_dir() -> PathBuf {
    if let Ok(v) = std::env::var("HF_HUB_CACHE") {
        if !v.trim().is_empty() {
            return PathBuf::from(v);
        }
    }
    if let Ok(v) = std::env::var("HF_HOME") {
        if !v.trim().is_empty() {
            return PathBuf::from(v).join("hub");
        }
    }
    home_dir().join(".cache").join("huggingface").join("hub")
}

/// `models--<usuario>--<modelo>` como lo escribe `huggingface_hub`.
pub fn repo_cache_dir(repo: &str, cache_root: &Path) -> PathBuf {
    cache_root.join(format!("models--{}", repo.replace('/', "--")))
}

pub fn snapshot_dir(entry: &MlxEntry, cache_root: &Path) -> PathBuf {
    repo_cache_dir(&entry.repo, cache_root)
        .join("snapshots")
        .join(&entry.revision)
}

pub fn current_platform() -> (String, String) {
    (
        std::env::consts::OS.to_string(),
        std::env::consts::ARCH.to_string(),
    )
}

pub fn parse_catalog(text: &str) -> Result<Vec<MlxEntry>, String> {
    serde_json::from_str::<Vec<MlxEntry>>(text)
        .map_err(|e| format!("el catálogo es JSON inválido: {e}"))
}

pub fn load_catalog() -> Result<Vec<MlxEntry>, String> {
    parse_catalog(CATALOG_JSON)
}

/// `verified.json`: `<repo>@<revision>` → fecha de la verificación por SHA-256 (M2).
/// Sin este registro el estado máximo del modelo es `en_cache`, no `listo`.
pub fn load_verified() -> BTreeMap<String, String> {
    load_verified_from(&verified_json_path())
}

pub fn load_verified_from(path: &Path) -> BTreeMap<String, String> {
    let text = match fs::read_to_string(path) {
        Ok(t) => t,
        Err(_) => return BTreeMap::new(),
    };
    match serde_json::from_str::<BTreeMap<String, String>>(&text) {
        Ok(map) => map,
        Err(_) => BTreeMap::new(),
    }
}

pub fn verified_key(repo: &str, revision: &str) -> String {
    format!("{repo}@{revision}")
}

/// Escribe `verified.json` (el registro que M2 crea cuando todos los ficheros
/// obligatorios están presentes y verificados por SHA-256).
pub fn save_verified(map: &BTreeMap<String, String>) -> Result<(), String> {
    let path = verified_json_path();
    let text = serde_json::to_string_pretty(map)
        .map_err(|e| format!("no se pudo serializar verified.json: {e}"))?;
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("no se pudo crear {}: {e}", parent.display()))?;
    }
    fs::write(&path, text).map_err(|e| format!("no se pudo escribir {}: {e}", path.display()))
}

/// User-Agent de las peticiones de M2. `reqwest` **sigue las redirecciones**: con
/// `curl -O` sin `-L` los enlaces de la release de GitHub dejan 0 bytes (trampa medida
/// en M0).
pub const UA: &str = "pi-harness-mlx";

pub async fn fetch_json(url: &str) -> Result<Value, String> {
    let client = reqwest::Client::new();
    let res = client
        .get(url)
        .header("User-Agent", UA)
        .header("Accept", "application/json")
        .send()
        .await
        .map_err(|e| format!("no se pudo obtener {url}: {e}"))?;
    if !res.status().is_success() {
        return Err(format!("HTTP {} al descargar {url}", res.status()));
    }
    res.json()
        .await
        .map_err(|e| format!("respuesta no JSON de {url}: {e}"))
}

pub async fn fetch_bytes(url: &str) -> Result<Vec<u8>, String> {
    let client = reqwest::Client::new();
    let res = client
        .get(url)
        .header("User-Agent", UA)
        .send()
        .await
        .map_err(|e| format!("no se pudo descargar {url}: {e}"))?;
    if !res.status().is_success() {
        return Err(format!("HTTP {} al descargar {url}", res.status()));
    }
    res.bytes()
        .await
        .map(|b| b.to_vec())
        .map_err(|e| format!("no se pudo leer {url}: {e}"))
}

/// Progreso de M2 (`mlx_install.rs` y `mlx_download.rs`). El comando lo conecta con el
/// evento `mlx://progress`, que consume el `EnginePanel` de M4. Los QA y los ejemplos
/// imprimen cada payload.
///
/// `Sync` hace falta además de `Send`: el comando guarda la referencia durante el `await`, y
/// `&dyn Trait` solo se puede enviar entre hilos si el trait object es `Sync`. Los sink de los
/// tests usan mutabilidad interior (`Mutex<Vec<_>>`) para seguir siendo `Fn`.
pub type Progress<'a> = &'a (dyn Fn(&Value) + Send + Sync);

pub struct ProgressReporter<'a> {
    phase: &'static str,
    progress: Progress<'a>,
    pub steps: Vec<Value>,
}

impl<'a> ProgressReporter<'a> {
    pub fn new(phase: &'static str, progress: Progress<'a>) -> Self {
        Self {
            phase,
            progress,
            steps: Vec::new(),
        }
    }

    pub fn report(&mut self, step: &str, status: &str, message: &str, extra: Option<Value>) {
        let mut payload = json!({
            "engine": "mlx",
            "phase": self.phase,
            "step": step,
            "status": status,
            "message": message,
        });
        if let (Some(obj), Some(map)) = (
            extra.as_ref().and_then(|e| e.as_object()),
            payload.as_object_mut(),
        ) {
            for (k, v) in obj {
                map.insert(k.clone(), v.clone());
            }
        }
        self.steps.push(payload.clone());
        (self.progress)(&payload);
    }

    /// Emite progreso de bytes **sin** acumularlo en `steps`: un fichero de 3,3 GB
    /// generaría cientos de eventos y el comando no puede devolverlos.
    pub fn publish(&self, step: &str, status: &str, message: &str, extra: Option<Value>) {
        let mut payload = json!({
            "engine": "mlx",
            "phase": self.phase,
            "step": step,
            "status": status,
            "message": message,
        });
        if let (Some(obj), Some(map)) = (
            extra.as_ref().and_then(|e| e.as_object()),
            payload.as_object_mut(),
        ) {
            for (k, v) in obj {
                map.insert(k.clone(), v.clone());
            }
        }
        (self.progress)(&payload);
    }

    /// Registra el fallo y devuelve el mensaje para el `Err` del comando.
    pub fn error(&mut self, step: &str, message: &str) -> String {
        self.report(step, "error", message, None);
        message.to_string()
    }
}

/// Ayudas de IO compartidas con M2 (`mlx_install.rs` y `mlx_download.rs`).
/// El patrón es el de `llama_download.rs`: digest, `.stamp`, espacio libre y
/// consentimiento. Aquí se comparten para no duplicarlas tres veces.

pub fn sha256_hex(bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    format!("{:x}", hasher.finalize())
}

/// SHA-256 de un fichero, leyendo en bloques: los ficheros LFS son de varios GB.
pub fn sha256_file(path: &Path) -> Result<String, String> {
    let mut file =
        fs::File::open(path).map_err(|e| format!("no se pudo leer {}: {e}", path.display()))?;
    let mut hasher = Sha256::new();
    let mut buffer = vec![0u8; 1024 * 1024];
    loop {
        let read = file
            .read(&mut buffer)
            .map_err(|e| format!("no se pudo leer {}: {e}", path.display()))?;
        if read == 0 {
            break;
        }
        hasher.update(&buffer[..read]);
    }
    Ok(format!("{:x}", hasher.finalize()))
}

pub fn normalize_digest(raw: &str) -> Option<String> {
    let hex = raw.replace("sha256:", "").to_lowercase();
    if hex.len() == 64 && hex.chars().all(|c| c.is_ascii_hexdigit()) {
        Some(hex)
    } else {
        None
    }
}

pub fn read_stamp(dir: &Path) -> Option<String> {
    fs::read_to_string(dir.join(".stamp"))
        .ok()
        .map(|s| s.trim().to_string())
}

pub fn write_stamp(dir: &Path, value: &str) {
    let _ = fs::write(dir.join(".stamp"), format!("{value}\n"));
}

#[cfg(unix)]
pub fn make_executable(path: &Path) -> Result<(), String> {
    use std::os::unix::fs::PermissionsExt;
    fs::set_permissions(path, fs::Permissions::from_mode(0o755)).map_err(|e| e.to_string())
}

#[cfg(not(unix))]
pub fn make_executable(_path: &Path) -> Result<(), String> {
    Ok(())
}

#[cfg(unix)]
pub fn free_space_mb(path: &Path) -> Option<f64> {
    let c = match std::ffi::CString::new(path.to_string_lossy().as_ref()) {
        Ok(c) => c,
        Err(_) => return None,
    };
    unsafe {
        let mut stat: libc::statvfs = std::mem::zeroed();
        if libc::statvfs(c.as_ptr(), &mut stat) != 0 {
            return None;
        }
        Some((stat.f_bsize as f64) * (stat.f_bfree as f64) / 1024.0 / 1024.0)
    }
}

#[cfg(not(unix))]
pub fn free_space_mb(_path: &Path) -> Option<f64> {
    None
}

/// Tamaño de un directorio en MB (para el aviso de espacio y para `runtime.json`).
pub fn dir_size_mb(path: &Path) -> Option<f64> {
    let mut total = 0u64;
    let mut stack = vec![path.to_path_buf()];
    while let Some(dir) = stack.pop() {
        let read = match fs::read_dir(&dir) {
            Ok(r) => r,
            Err(_) => continue,
        };
        for entry in read.flatten() {
            let p = entry.path();
            if p.is_dir() {
                stack.push(p);
            } else if let Ok(m) = fs::symlink_metadata(&p) {
                // Los enlaces de la caché de HF apuntan a un blob: no se cuenta dos veces.
                if !p.is_symlink() {
                    total += m.len();
                }
            }
        }
    }
    Some(total as f64 / 1024.0 / 1024.0)
}

/// Fecha ISO-8601 UTC. `chrono` no está en las dependencias, así que el calendario se
/// calcula a mano (días desde el epoch → año/mes/día).
pub fn iso_utc_now() -> String {
    let secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs();
    iso_utc_from_secs(secs)
}

pub fn iso_utc_from_secs(secs: u64) -> String {
    let (y, m, d) = civil_from_days((secs / 86400) as i64);
    let rem = secs % 86400;
    format!(
        "{y:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}Z",
        rem / 3600,
        (rem % 3600) / 60,
        rem % 60
    )
}

/// Días desde el epoch UTC → año, mes y día. Sin `chrono`: la cuenta es directa.
pub fn civil_from_days(days: i64) -> (i64, u32, u32) {
    let mut y = 1970i64;
    let mut rest = days;
    while rest >= days_in_year(y) {
        rest -= days_in_year(y);
        y += 1;
    }
    while rest < 0 {
        y -= 1;
        rest += days_in_year(y);
    }
    let lengths = [
        31,
        if is_leap(y) { 29 } else { 28 },
        31,
        30,
        31,
        30,
        31,
        31,
        30,
        31,
        30,
        31,
    ];
    let mut m = 1u32;
    while rest >= lengths[(m - 1) as usize] as i64 {
        rest -= lengths[(m - 1) as usize] as i64;
        m += 1;
    }
    (y, m, rest as u32 + 1)
}

fn is_leap(y: i64) -> bool {
    (y % 4 == 0 && y % 100 != 0) || y % 400 == 0
}

fn days_in_year(y: i64) -> i64 {
    if is_leap(y) {
        366
    } else {
        365
    }
}

pub fn python_at_least(version: &str, min: (u32, u32)) -> bool {
    let parts: Vec<&str> = version.trim().split('.').collect();
    let major: u32 = match parts.first().and_then(|p| p.parse().ok()) {
        Some(v) => v,
        None => return false,
    };
    let minor: u32 = match parts.get(1).and_then(|p| p.parse().ok()) {
        Some(v) => v,
        None => return false,
    };
    (major, minor) >= min
}

/// `python --version` imprime `Python 3.12.16`; lo que nos interesa es el número.
/// `uv python find` imprime una ruta, así que esto solo se usa sobre la salida de
/// `--version`.
pub fn python_version_from_output(out: &str) -> Option<String> {
    out.split_whitespace()
        .find(|token| token.chars().next().is_some_and(|c| c.is_ascii_digit()))
        .map(|token| token.to_string())
}

/// `None` = la entrada aplica. `Some(motivo)` = `no_aplicable` (§4.2).
///
/// Un `requires` vacío no es una restricción: la entrada aplica en cualquier plataforma.
pub fn entry_applies(entry: &MlxEntry, os: &str, arch: &str) -> Option<String> {
    if entry.runtime != "mlx" {
        return Some(format!(
            "runtime '{}' no soportado por este motor (v1 solo usa mlx)",
            entry.runtime
        ));
    }
    if !entry.requires.os.is_empty() && entry.requires.os != os {
        return Some(format!(
            "requiere {} · esta máquina es {}",
            entry.requires.os, os
        ));
    }
    if !entry.requires.arch.is_empty() && entry.requires.arch != arch {
        return Some(format!(
            "requiere {} · esta máquina es {}",
            entry.requires.arch, arch
        ));
    }
    None
}

/// Estado del runtime (§5.1), sin instalar nada.
///
/// Un venv sin `runtime.json` **nunca** se da por bueno (instalación a medias).
pub fn runtime_status(dir: &Path) -> RuntimeStatus {
    let venv = dir.join("venv");
    let runtime_json = dir.join("runtime.json");
    let server_entry = venv.join("bin").join("mlx_lm.server");
    let base = RuntimeStatus {
        state: S_FALTA_RUNTIME.to_string(),
        reason: None,
        data_dir: dir.display().to_string(),
        venv_path: venv.display().to_string(),
        runtime_json_path: runtime_json.display().to_string(),
        uv_path: dir.join("bin").join("uv").display().to_string(),
        server_entry: Some(server_entry.display().to_string()),
        python_ok: false,
        installed: None,
    };

    if !venv.is_dir() {
        return RuntimeStatus {
            reason: Some(format!("no hay venv en {}", base.venv_path)),
            ..base
        };
    }

    let text = match fs::read_to_string(&runtime_json) {
        Ok(t) => t,
        Err(_) => {
            return RuntimeStatus {
                reason: Some(format!(
                    "venv a medias: falta {} (nunca se da por bueno)",
                    base.runtime_json_path
                )),
                ..base
            }
        }
    };

    let info: RuntimeInfo = match serde_json::from_str(&text) {
        Ok(i) => i,
        Err(e) => {
            return RuntimeStatus {
                state: S_ERROR.to_string(),
                reason: Some(format!("runtime.json ilegible: {e}")),
                ..base
            }
        }
    };

    let mut mismatches = Vec::new();
    if info.uv_version != UV_VERSION {
        mismatches.push(format!("uv {} ≠ {}", info.uv_version, UV_VERSION));
    }
    if info.mlx_lm_version != MLX_LM_VERSION {
        mismatches.push(format!("mlx-lm {} ≠ {MLX_LM_VERSION}", info.mlx_lm_version));
    }
    if info.mlx_version != MLX_VERSION {
        mismatches.push(format!("mlx {} ≠ {MLX_VERSION}", info.mlx_version));
    }
    if !mismatches.is_empty() {
        return RuntimeStatus {
            state: S_ERROR.to_string(),
            reason: Some(format!("runtime desactualizado: {}", mismatches.join(", "))),
            python_ok: python_at_least(&info.python, PYTHON_MIN),
            installed: Some(info),
            ..base
        };
    }

    if !python_at_least(&info.python, PYTHON_MIN) {
        return RuntimeStatus {
            state: S_ERROR.to_string(),
            reason: Some(format!(
                "Python {} no vale: hace falta ≥ {}.{} (el 3.9 del sistema se rechaza)",
                info.python, PYTHON_MIN.0, PYTHON_MIN.1
            )),
            ..base
        };
    }

    if !server_entry.is_file() {
        return RuntimeStatus {
            state: S_ERROR.to_string(),
            reason: Some(format!("falta el entry point {}", server_entry.display())),
            python_ok: true,
            installed: Some(info),
            ..base
        };
    }

    RuntimeStatus {
        state: S_LISTO.to_string(),
        reason: Some(format!(
            "runtime listo (Python {}, mlx-lm {})",
            info.python, info.mlx_lm_version
        )),
        python_ok: true,
        installed: Some(info),
        ..base
    }
}

/// Estado del modelo en la caché de HF: snapshot de la `revision` fijada + ficheros.
///
/// Aquí **no** se hace sha256 (sería leer 3,3 GB): la verificación por digest la escribe
/// M2 en `verified.json`. Por eso el estado máximo desde M1 es `en_cache`.
pub fn model_status(
    entry: &MlxEntry,
    cache_root: &Path,
    verified: &BTreeMap<String, String>,
) -> ModelStatus {
    let snapshot = snapshot_dir(entry, cache_root);
    let key = format!("{}@{}", entry.repo, entry.revision);
    let is_verified = verified.contains_key(&key);

    let mut files = Vec::new();
    let mut missing = Vec::new();
    let mut mismatches = Vec::new();
    let mut present = 0usize;
    let mut bytes = 0u64;
    let required = entry.files.iter().filter(|f| !f.optional).count();

    for f in &entry.files {
        let path = snapshot.join(&f.name);
        // `fs::metadata` sigue el symlink: en la caché los LFS son enlaces a `blobs/…`.
        // Un symlink roto (el caso medido en M0 con `optiq/mtp.safetensors`) cuenta como ausente.
        let meta = fs::metadata(&path);
        let ok = meta.is_ok();
        let size = meta.map(|m| m.len()).unwrap_or(0);
        let size_ok = ok && size == f.size;
        if ok {
            present += 1;
            bytes += size;
            if !size_ok {
                mismatches.push(format!(
                    "{}: {} bytes en caché, se esperaban {}",
                    f.name, size, f.size
                ));
            }
        } else if !f.optional {
            missing.push(f.name.clone());
        }
        files.push(FileView {
            name: f.name.clone(),
            size: f.size,
            optional: f.optional,
            lfs: f.lfs,
            present: ok,
            size_ok,
            path: path.display().to_string(),
        });
    }

    let (state, reason) = if entry.files.is_empty() {
        // Verificabilidad, no compatibilidad: una entrada sin ficheros es un error del
        // catálogo, no un `no_aplicable`.
        (
            S_ERROR.to_string(),
            Some("la entrada no lista ficheros: no se puede verificar".to_string()),
        )
    } else if !snapshot.is_dir() {
        (
            S_FALTA_DESCARGAR.to_string(),
            Some(format!(
                "no hay snapshot de {} en {}",
                short_rev(&entry.revision),
                snapshot.display()
            )),
        )
    } else if !missing.is_empty() {
        (
            S_FALTA_DESCARGAR.to_string(),
            Some(format!(
                "snapshot incompleto: falta(os) {}",
                missing.join(", ")
            )),
        )
    } else if !mismatches.is_empty() {
        (S_ERROR.to_string(), Some(mismatches.join(" · ")))
    } else if is_verified {
        (
            S_LISTO.to_string(),
            Some(format!(
                "snapshot completo y verificado por SHA-256 ({present}/{required})"
            )),
        )
    } else {
        (
            S_EN_CACHE.to_string(),
            Some(format!(
                "snapshot completo ({present}/{required}); sin verificar por SHA-256",
            )),
        )
    };

    ModelStatus {
        state,
        reason,
        cache_dir: cache_root.display().to_string(),
        snapshot_path: snapshot.display().to_string(),
        files_required: required,
        files_present: present,
        files_missing: missing,
        size_mismatches: mismatches,
        bytes_cached: bytes,
        verified: is_verified,
        files,
    }
}

fn short_rev(revision: &str) -> String {
    revision.chars().take(8).collect()
}

/// Prioridad de §4.2: `no_aplicable` > `error` > `falta_runtime` > `falta_descargar` >
/// `en_cache`/`listo`.
pub fn resolve_state(
    entry: &MlxEntry,
    os: &str,
    arch: &str,
    runtime: &RuntimeStatus,
    model: &ModelStatus,
) -> (String, Option<String>) {
    if let Some(reason) = entry_applies(entry, os, arch) {
        return (S_NO_APPLICABLE.to_string(), Some(reason));
    }
    if runtime.state == S_ERROR || model.state == S_ERROR {
        let parts: Vec<&str> = [runtime.reason.as_deref(), model.reason.as_deref()]
            .into_iter()
            .flatten()
            .collect();
        return (S_ERROR.to_string(), Some(parts.join(" · ")));
    }
    if runtime.state == S_FALTA_RUNTIME {
        return (S_FALTA_RUNTIME.to_string(), runtime.reason.clone());
    }
    if model.state == S_FALTA_DESCARGAR {
        return (S_FALTA_DESCARGAR.to_string(), model.reason.clone());
    }
    if runtime.state == S_LISTO && model.state == S_LISTO {
        return (S_LISTO.to_string(), model.reason.clone());
    }
    (S_EN_CACHE.to_string(), model.reason.clone())
}

pub fn entry_view(
    entry: &MlxEntry,
    os: &str,
    arch: &str,
    runtime: &RuntimeStatus,
    cache_root: &Path,
    verified: &BTreeMap<String, String>,
) -> Value {
    let model = model_status(entry, cache_root, verified);
    let (state, reason) = resolve_state(entry, os, arch, runtime, &model);
    json!({
        "id": entry.id,
        "name": entry.name,
        "runtime": entry.runtime,
        "repo": entry.repo,
        "revision": entry.revision,
        "sizeBytes": entry.size_bytes,
        "quant": entry.quant,
        "license": entry.license,
        "minRamGB": entry.min_ram_gb,
        "requires": entry.requires,
        "features": entry.features,
        "notes": entry.notes,
        "files": model.files,
        "state": state,
        "reason": reason,
        "runtimeState": runtime.state,
        "modelState": model.state,
        "cacheDir": model.cache_dir,
        "snapshotPath": model.snapshot_path,
        "filesRequired": model.files_required,
        "filesPresent": model.files_present,
        "filesMissing": model.files_missing,
        "sizeMismatches": model.size_mismatches,
        "bytesCached": model.bytes_cached,
        "verified": model.verified
    })
}

/// Lo que devuelve `catalog_list`. Es una lectura: no instala, no descarga, no hace red.
pub fn catalog_view() -> Result<Value, String> {
    let entries = load_catalog()?;
    let cache_root = hf_cache_dir();
    let verified = load_verified();
    let runtime = runtime_status(&data_dir());
    let (os, arch) = current_platform();

    let views: Vec<Value> = entries
        .iter()
        .map(|e| entry_view(e, &os, &arch, &runtime, &cache_root, &verified))
        .collect();

    Ok(json!({
        "engine": "mlx",
        "platform": { "os": os, "arch": arch },
        "pinned": {
            "uv": UV_VERSION,
            "uvSha256": UV_SHA256,
            "mlxLm": MLX_LM_VERSION,
            "mlx": MLX_VERSION,
            "pythonTarget": PYTHON_TARGET,
            "pythonMin": format!("{}.{}", PYTHON_MIN.0, PYTHON_MIN.1)
        },
        "runtime": runtime,
        "cacheDir": cache_root.display().to_string(),
        "entries": views
    }))
}

#[tauri::command]
pub async fn catalog_list() -> Result<Value, String> {
    catalog_view()
}

/// ¿Se puede usar MLX en este equipo? Solo macOS Apple Silicon (plan §9.5). El conmutador
/// de motores lo consulta para mostrar u ocultar el cuarto botón.
#[tauri::command]
pub fn mlx_available() -> Value {
    let (os, arch) = current_platform();
    json!({ "available": os == "macos" && arch == "aarch64", "os": os, "arch": arch })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp(tag: &str) -> PathBuf {
        let p = std::env::temp_dir().join(format!("mlx-m1-{}-{}", tag, std::process::id()));
        fs::create_dir_all(&p).expect("temp dir");
        let _ = fs::remove_dir_all(&p);
        fs::create_dir_all(&p).expect("temp dir");
        p
    }

    fn write_sized(dir: &Path, name: &str, size: usize) {
        let path = dir.join(name);
        fs::create_dir_all(path.parent().unwrap_or(dir)).ok();
        fs::write(&path, vec![0u8; size]).expect("fichero");
    }

    /// Entrada sintética con tamaños pequeños: los tests no pueden escribir 3,3 GB.
    fn entry(files: &[(&str, u64, bool)]) -> MlxEntry {
        MlxEntry {
            id: "test".into(),
            name: "Test".into(),
            runtime: "mlx".into(),
            repo: "u/model".into(),
            revision: "abcdef1234567890".into(),
            size_bytes: files.iter().map(|f| f.1).sum(),
            requires: MlxRequires {
                os: "macos".into(),
                arch: "aarch64".into(),
            },
            files: files
                .iter()
                .map(|(name, size, optional)| MlxFile {
                    name: name.to_string(),
                    size: *size,
                    sha256: None,
                    lfs: true,
                    optional: *optional,
                })
                .collect(),
            ..Default::default()
        }
    }

    fn snapshot_for(e: &MlxEntry, cache: &Path) -> PathBuf {
        snapshot_dir(e, cache)
    }

    // — Estados por plataforma (§17: `OS` es `macos`, no `darwin`) —

    #[test]
    fn aplica_solo_en_macos_arm64() {
        let e = entry(&[("model.safetensors", 10, false)]);
        assert_eq!(entry_applies(&e, "macos", "aarch64"), None);
        let x64 = entry_applies(&e, "macos", "x86_64").expect("no aplica");
        assert!(x64.contains("aarch64"), "{x64}");
        let linux = entry_applies(&e, "linux", "aarch64").expect("no aplica");
        assert!(linux.contains("macos"), "{linux}");
    }

    #[test]
    fn requires_vacio_no_restringe_plataforma() {
        let mut e = entry(&[("model.safetensors", 10, false)]);
        e.requires = MlxRequires::default();
        assert_eq!(entry_applies(&e, "macos", "aarch64"), None);
        assert_eq!(entry_applies(&e, "linux", "x86_64"), None);
        let mut gguf = entry(&[("model.gguf", 10, false)]);
        gguf.runtime = "gguf".into();
        assert!(
            entry_applies(&gguf, "macos", "aarch64").is_some(),
            "v1 solo mlx"
        );
    }

    #[test]
    fn plataforma_real_de_esta_maquina() {
        // El test corre en macOS arm64 (la máquina de desarrollo) o en Linux x86_64.
        let (os, arch) = current_platform();
        assert_ne!(
            os, "darwin",
            "std::env::consts::OS debe leerse como \"macos\""
        );
        assert!(matches!(os.as_str(), "macos" | "linux"));
        assert!(matches!(arch.as_str(), "aarch64" | "x86_64"));
    }

    #[test]
    fn estado_resuelto_por_plataforma() {
        let e = entry(&[("model.safetensors", 10, false)]);
        let runtime = RuntimeStatus {
            state: S_LISTO.to_string(),
            ..Default::default()
        };
        let model = ModelStatus {
            state: S_EN_CACHE.to_string(),
            ..Default::default()
        };

        let (state, _) = resolve_state(&e, "macos", "aarch64", &runtime, &model);
        assert_eq!(state, S_EN_CACHE);
        for (os, arch) in [
            ("macos", "x86_64"),
            ("linux", "aarch64"),
            ("linux", "x86_64"),
        ] {
            let (state, reason) = resolve_state(&e, os, arch, &runtime, &model);
            assert_eq!(state, S_NO_APPLICABLE, "{os}/{arch}");
            assert!(reason.is_some(), "{os}/{arch} sin motivo");
        }
    }

    #[test]
    fn prioridad_de_estados() {
        let e = entry(&[("model.safetensors", 10, false)]);
        let st = |r: &str, m: &str| {
            let runtime = RuntimeStatus {
                state: r.to_string(),
                ..Default::default()
            };
            let model = ModelStatus {
                state: m.to_string(),
                ..Default::default()
            };
            resolve_state(&e, "macos", "aarch64", &runtime, &model).0
        };
        // error gana a falta_runtime, que gana a falta_descargar, que gana a en_cache.
        assert_eq!(st(S_ERROR, S_LISTO), S_ERROR);
        assert_eq!(st(S_LISTO, S_ERROR), S_ERROR);
        assert_eq!(st(S_FALTA_RUNTIME, S_ERROR), S_ERROR);
        assert_eq!(st(S_FALTA_RUNTIME, S_FALTA_DESCARGAR), S_FALTA_RUNTIME);
        assert_eq!(st(S_LISTO, S_FALTA_DESCARGAR), S_FALTA_DESCARGAR);
        assert_eq!(st(S_LISTO, S_EN_CACHE), S_EN_CACHE);
        assert_eq!(st(S_LISTO, S_LISTO), S_LISTO);
    }

    // — Catálogo —

    #[test]
    fn json_roto_del_catalogo_es_error() {
        let err = parse_catalog("[{\"id\":").unwrap_err();
        assert!(err.contains("JSON inválido"), "{err}");
        // Un catálogo vacío no es un JSON roto, pero tampoco sirve para nada.
        assert_eq!(parse_catalog("[]").expect("array").len(), 0);
    }

    #[test]
    fn catalogo_de_v1_tiene_la_entrada_pineada() {
        let catalog = load_catalog().expect("catálogo");
        assert_eq!(catalog.len(), 1);
        let e = &catalog[0];
        assert_eq!(e.id, "qwen3.5-4b-optiq-4bit");
        assert_eq!(e.repo, "mlx-community/Qwen3.5-4B-OptiQ-4bit");
        assert_eq!(e.revision, "4d4b423e71999777417dd587f429c9ad06e15dc0");
        assert_eq!(e.runtime, "mlx");
        assert_eq!(e.requires.os, "macos");
        assert_eq!(e.requires.arch, "aarch64");
        assert!(e.features.thinking);
        assert_eq!(e.files.len(), 14, "los ficheros medidos en M0");

        // `sizeBytes` es orientativo, pero debe ser ≥ la suma real de los ficheros.
        let sum: u64 = e.files.iter().map(|f| f.size).sum();
        assert!(e.size_bytes >= sum, "{sum} > {}", e.size_bytes);
        assert!(
            e.size_bytes - sum < 500_000_000,
            "el orientativo se ha ido de madre"
        );

        // Los LFS tienen digest; los ficheros pequeños de HF se guardan con sha1 de git.
        for f in &e.files {
            if f.lfs {
                let sha = f.sha256.clone().unwrap_or_default();
                assert!(
                    sha.len() == 64 && sha.chars().all(|c| c.is_ascii_hexdigit()),
                    "{}",
                    f.name
                );
            } else {
                assert!(
                    f.sha256.is_none(),
                    "{} no puede verificarse por SHA-256",
                    f.name
                );
            }
        }

        // Los dos opcionales son los que M0 no tenía (MTP) y los que no hacen falta
        // para chat de texto (vision).
        let optional: Vec<&str> = e
            .files
            .iter()
            .filter(|f| f.optional)
            .map(|f| f.name.as_str())
            .collect();
        assert_eq!(
            optional,
            vec!["optiq/mtp.safetensors", "optiq_vision.safetensors"]
        );
    }

    // — Runtime —

    #[test]
    fn python_del_sistema_no_se_usa() {
        assert!(!python_at_least("3.9.6", PYTHON_MIN));
        assert!(!python_at_least("3.10", PYTHON_MIN));
        assert!(python_at_least("3.11.0", PYTHON_MIN));
        assert!(python_at_least("3.12.16", PYTHON_MIN));
        assert!(!python_at_least("", PYTHON_MIN));
    }

    #[test]
    fn venv_a_medias_es_falta_runtime() {
        let dir = temp("runtime-incompleto");
        fs::create_dir_all(dir.join("venv/bin")).expect("venv");

        // Venv sin runtime.json: nunca se da por bueno.
        let s = runtime_status(&dir);
        assert_eq!(s.state, S_FALTA_RUNTIME, "{s:?}");
        assert!(s.reason.unwrap_or_default().contains("runtime.json"));

        // runtime.json con la versión bien pero sin entry point.
        fs::write(
            dir.join("runtime.json"),
            json!({
                "uvVersion": UV_VERSION,
                "uvSha256": UV_SHA256,
                "python": "3.12.16",
                "mlxLmVersion": MLX_LM_VERSION,
                "mlxVersion": MLX_VERSION
            })
            .to_string(),
        )
        .expect("runtime.json");
        let s = runtime_status(&dir);
        assert_eq!(s.state, S_ERROR, "entry point ausente: {s:?}");

        write_sized(&dir.join("venv/bin"), "mlx_lm.server", 1);
        let s = runtime_status(&dir);
        assert_eq!(s.state, S_LISTO, "{s:?}");
        assert!(s.installed.as_ref().unwrap().python == "3.12.16");

        // Versión instalada que no coincide con la fijada.
        fs::write(
            dir.join("runtime.json"),
            json!({ "mlxLmVersion": "0.31.0", "python": "3.12.16" }).to_string(),
        )
        .expect("runtime.json");
        let s = runtime_status(&dir);
        assert_eq!(s.state, S_ERROR, "{s:?}");
        assert!(s.reason.unwrap_or_default().contains("desactualizado"));

        // Python viejo en runtime.json (el 3.9 del sistema).
        fs::write(
            dir.join("runtime.json"),
            json!({
                "mlxLmVersion": MLX_LM_VERSION,
                "mlxVersion": MLX_VERSION,
                "python": "3.9.6"
            })
            .to_string(),
        )
        .expect("runtime.json");
        let s = runtime_status(&dir);
        assert_eq!(s.state, S_ERROR, "{s:?}");
        assert!(!s.python_ok);

        // runtime.json ilegible.
        fs::write(dir.join("runtime.json"), "{ no json").expect("runtime.json roto");
        let s = runtime_status(&dir);
        assert_eq!(s.state, S_ERROR, "{s:?}");

        // Sin venv, el veredicto sigue siendo falta_runtime.
        let sin = temp("runtime-ausente");
        let s = runtime_status(&sin);
        assert_eq!(s.state, S_FALTA_RUNTIME);
        assert_eq!(s.installed, None);

        let _ = fs::remove_dir_all(&dir);
        let _ = fs::remove_dir_all(&sin);
    }

    // — Modelo en caché —

    #[test]
    fn snapshot_completo_es_en_cache_y_verificado_es_listo() {
        let cache = temp("cache-completo");
        let e = entry(&[
            ("model.safetensors", 100, false),
            ("config.json", 20, false),
        ]);
        let snap = snapshot_for(&e, &cache);
        write_sized(&snap, "model.safetensors", 100);
        write_sized(&snap, "config.json", 20);

        let empty = BTreeMap::new();
        let s = model_status(&e, &cache, &empty);
        assert_eq!(s.state, S_EN_CACHE, "{s:?}");
        assert_eq!(s.files_present, 2);
        assert_eq!(s.bytes_cached, 120);

        let mut verified = BTreeMap::new();
        verified.insert(
            "u/model@abcdef1234567890".to_string(),
            "2026-11-21".to_string(),
        );
        let s = model_status(&e, &cache, &verified);
        assert_eq!(s.state, S_LISTO, "{s:?}");

        let _ = fs::remove_dir_all(&cache);
    }

    #[test]
    fn snapshot_incompleto_es_falta_descargar() {
        let cache = temp("cache-incompleto");
        let e = entry(&[
            ("model.safetensors", 100, false),
            ("config.json", 20, false),
        ]);
        let snap = snapshot_for(&e, &cache);
        write_sized(&snap, "model.safetensors", 100);

        let s = model_status(&e, &cache, &BTreeMap::new());
        assert_eq!(s.state, S_FALTA_DESCARGAR, "{s:?}");
        assert_eq!(s.files_missing, vec!["config.json".to_string()]);
        assert!(s.reason.unwrap_or_default().contains("incompleto"));

        // Sin snapshot directamente, también falta_descargar (usa otra revisión, porque
        // la de `e` ya tiene su carpeta en el banco de pruebas).
        let mut otro = entry(&[("model.safetensors", 100, false)]);
        otro.revision = "0000000000000000".into();
        let s = model_status(&otro, &cache, &BTreeMap::new());
        assert_eq!(s.state, S_FALTA_DESCARGAR, "{s:?}");

        let _ = fs::remove_dir_all(&cache);
    }

    #[test]
    fn size_mismatch_es_error() {
        let cache = temp("cache-mismatch");
        let e = entry(&[
            ("model.safetensors", 100, false),
            ("config.json", 20, false),
        ]);
        let snap = snapshot_for(&e, &cache);
        write_sized(&snap, "model.safetensors", 999);
        write_sized(&snap, "config.json", 20);

        let s = model_status(&e, &cache, &BTreeMap::new());
        assert_eq!(s.state, S_ERROR, "{s:?}");
        assert_eq!(s.size_mismatches.len(), 1);
        assert!(s.size_mismatches[0].contains("model.safetensors"));

        let _ = fs::remove_dir_all(&cache);
    }

    #[test]
    fn opcional_ausente_no_impide_en_cache() {
        let cache = temp("cache-opcional");
        let e = entry(&[
            ("model.safetensors", 100, false),
            ("optiq/mtp.safetensors", 50, true),
            ("optiq_vision.safetensors", 60, true),
        ]);
        let snap = snapshot_for(&e, &cache);
        write_sized(&snap, "model.safetensors", 100);

        let s = model_status(&e, &cache, &BTreeMap::new());
        assert_eq!(s.state, S_EN_CACHE, "{s:?}");
        assert_eq!(s.files_missing, Vec::<String>::new());
        assert_eq!(s.files_required, 1);

        // Un opcional presente con tamaño que no cuadra sí es error.
        write_sized(&snap, "optiq/mtp.safetensors", 51);
        let s = model_status(&e, &cache, &BTreeMap::new());
        assert_eq!(s.state, S_ERROR, "{s:?}");

        let _ = fs::remove_dir_all(&cache);
    }

    #[test]
    fn entrada_sin_ficheros_es_error_del_catalogo() {
        let cache = temp("cache-sin-ficheros");
        let e = entry(&[]);
        let model = model_status(&e, &cache, &BTreeMap::new());
        assert_eq!(model.state, S_ERROR, "{model:?}");

        // El error gana a un runtime listo, y no es un `no_aplicable`.
        let runtime = RuntimeStatus {
            state: S_LISTO.to_string(),
            ..Default::default()
        };
        let (state, reason) = resolve_state(&e, "macos", "aarch64", &runtime, &model);
        assert_eq!(state, S_ERROR);
        assert!(reason.unwrap_or_default().contains("no lista ficheros"));

        let _ = fs::remove_dir_all(&cache);
    }

    #[cfg(unix)]
    #[test]
    fn symlink_roto_cuenta_como_ausente() {
        // El caso real de M0: `optiq/mtp.safetensors` apuntaba a un blob que no estaba.
        let cache = temp("cache-symlink");
        let e = entry(&[
            ("model.safetensors", 100, false),
            ("optiq/mtp.safetensors", 50, true),
        ]);
        let snap = snapshot_for(&e, &cache);
        write_sized(&snap, "model.safetensors", 100);

        let dir = snap.join("optiq");
        fs::create_dir_all(&dir).expect("optiq");
        // Como escribe `huggingface_hub` desde un subdirectorio del snapshot: tres niveles
        // hasta `blobs/`.
        std::os::unix::fs::symlink("../../../blobs/no-existe", &dir.join("mtp.safetensors"))
            .expect("symlink");

        let s = model_status(&e, &cache, &BTreeMap::new());
        assert_eq!(s.state, S_EN_CACHE, "{s:?}");
        assert_eq!(s.files_present, 1, "el symlink roto no cuenta");

        // Y con el blob en disco, el symlink sí cuadra.
        let blobs = repo_cache_dir(&e.repo, &cache).join("blobs");
        fs::create_dir_all(&blobs).expect("blobs");
        write_sized(&blobs, "no-existe", 50);
        let s = model_status(&e, &cache, &BTreeMap::new());
        assert_eq!(s.state, S_EN_CACHE, "{s:?}");
        assert_eq!(s.files_present, 2);

        let _ = fs::remove_dir_all(&cache);
    }

    #[test]
    fn cache_dir_respeta_el_estandar_de_hf() {
        // D3-A: la caché es la estándar y compartida, no una copia propia.
        let dir = hf_cache_dir();
        assert!(dir.display().to_string().contains("huggingface"), "{dir:?}");
        assert_eq!(
            repo_cache_dir("u/model", &Path::new("/hub"))
                .display()
                .to_string(),
            "/hub/models--u--model"
        );
        let e = entry(&[("config.json", 1, false)]);
        assert!(snapshot_dir(&e, &Path::new("/hub"))
            .display()
            .to_string()
            .ends_with("snapshots/abcdef1234567890"));
    }

    #[test]
    fn rutas_de_data_dir_para_instalar() {
        // El estado real de esta máquina se comprueba con `cargo run --example
        // catalog_check`; un test no puede depender de que M2 haya instalado o no.
        assert!(data_dir().ends_with("pi-harness/mlx"));
        assert!(venv_dir().ends_with("pi-harness/mlx/venv"));
        assert!(uv_path().ends_with("pi-harness/mlx/bin/uv"));
        assert!(runtime_json_path().ends_with("pi-harness/mlx/runtime.json"));
        assert!(verified_json_path().ends_with("pi-harness/mlx/verified.json"));
    }

    #[test]
    fn catalogo_view_devuelve_los_estados_separados() {
        let view = catalog_view().expect("vista");
        let entry = &view["entries"][0];
        assert!(entry["runtimeState"].is_string());
        assert!(entry["modelState"].is_string());
        assert!(entry["state"].is_string());
        assert!(entry["reason"].is_string(), "el estado siempre trae motivo");
        assert_eq!(view["platform"]["os"], std::env::consts::OS);
        assert_eq!(view["pinned"]["uv"], UV_VERSION);
    }

    // ——— Ayudas de M2 ———

    #[test]
    fn version_de_python_desde_la_salida() {
        assert_eq!(
            python_version_from_output("Python 3.12.16"),
            Some("3.12.16".into())
        );
        assert_eq!(
            python_version_from_output("3.11.9\n"),
            Some("3.11.9".into())
        );
        // `uv python find` imprime una ruta: esa salida no pasa por esta ayuda.
        assert_eq!(python_version_from_output("/x/y/bin/python3.12"), None);
        assert_eq!(python_version_from_output("sin número"), None);
    }

    #[test]
    fn calendario_utc_sin_chrono() {
        assert_eq!(civil_from_days(0), (1970, 1, 1));
        // 2026-11-21 = día 20778 del epoch (comprobado con `datetime.date.toordinal()`).
        assert_eq!(civil_from_days(20778), (2026, 11, 21));
        assert_eq!(civil_from_days(-1), (1969, 12, 31));
        assert_eq!(iso_utc_from_secs(20778 * 86400), "2026-11-21T00:00:00Z");
        assert_eq!(iso_utc_from_secs(0), "1970-01-01T00:00:00Z");
    }

    #[test]
    fn digest_normalizado_con_prefijo() {
        let hex = "a".repeat(64);
        assert_eq!(
            normalize_digest(&format!("sha256:{hex}")),
            Some(hex.clone())
        );
        assert_eq!(normalize_digest(&hex), Some(hex));
        assert_eq!(normalize_digest("sha1:abc"), None);
    }

    #[test]
    fn sha256_de_fichero_en_bloques() {
        let dir = temp("sha256");
        fs::write(dir.join("x"), b"hola").expect("fichero");
        // SHA-256("hola") medido con `shasum -a 256`.
        assert_eq!(
            sha256_file(&dir.join("x")).expect("digest"),
            "b221d9dbb083a7f33428d7c2a3c3198ae925614d70210e28716ccaa7cd4ddb79"
        );
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn directorio_no_cuenta_dos_veces_los_enlaces() {
        let dir = temp("dirsize");
        fs::create_dir_all(dir.join("blobs")).expect("blobs");
        fs::create_dir_all(dir.join("snapshots/r")).expect("snapshot");
        fs::write(dir.join("blobs").join("blob"), vec![0u8; 100]).expect("blob");
        write_sized(&dir.join("snapshots/r"), "big", 50);
        #[cfg(unix)]
        std::os::unix::fs::symlink("../../blobs/blob", dir.join("snapshots/r").join("link")).ok();
        // 100 (blob) + 50 (fichero real); el enlace no se cuenta.
        let mb = dir_size_mb(&dir).expect("tamaño");
        assert!((mb - 150.0 / 1024.0 / 1024.0).abs() < 1e-9, "{mb}");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn progreso_emite_y_registra_pasos() {
        // `Progress` es `&dyn Fn(&Value) + Send`: el sink no puede mutar un `Vec` suyo
        // (sería `FnMut`), así que se usa mutabilidad interior.
        let emitted: std::sync::Mutex<Vec<Value>> = std::sync::Mutex::new(Vec::new());
        {
            let sink = |p: &Value| emitted.lock().unwrap().push(p.clone());
            let progress: Progress<'_> = &sink;
            let mut rep = ProgressReporter::new("runtime", progress);
            rep.report(
                "uv",
                "skip",
                "uv ya instalado",
                Some(json!({ "path": "/x" })),
            );
            // El progreso de bytes emite sin acumular paso (un fichero de 3,3 GB daría
            // cientos de entradas).
            rep.publish(
                "file",
                "progress",
                "4 MB",
                Some(json!({ "bytesWritten": 4194304 })),
            );
            let err = rep.error("pip", "uv pip install falló");
            assert_eq!(err, "uv pip install falló");
            assert_eq!(rep.steps.len(), 2, "publish no cuenta como paso");
        }
        let emitted = emitted.lock().unwrap();
        assert_eq!(emitted.len(), 3);
        assert_eq!(emitted[0]["phase"], "runtime");
        assert_eq!(emitted[0]["status"], "skip");
        assert_eq!(emitted[0]["path"], "/x");
        assert_eq!(emitted[1]["status"], "progress");
        assert_eq!(emitted[1]["bytesWritten"], 4194304);
        assert_eq!(emitted[2]["status"], "error");
    }
}
