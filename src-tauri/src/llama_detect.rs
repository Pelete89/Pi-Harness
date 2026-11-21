//! Detección de GPU y compatibilidad por backend para `llama.cpp`.
//!
//! Reglas del plan:
//! - no hace red ni descargas;
//! - no escribe la preferencia;
//! - `dlopen` es la verdad del runtime;
//! - el ICD es pista;
//! - el veredicto tiene tres estados:
//!   `compatible_ahora`, `falta_descargar`, `no_soportado`.

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

pub const PINNED_VERSION: &str = "b12521";

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct LlConfig {
    /// Preferencia **global** de backend. Se mantiene por compatibilidad con
    /// `config.json` anteriores; la preferencia buena es `backend_preferences`
    /// (una por GPU, D-L30).
    #[serde(rename = "preferredBackend")]
    pub preferred_backend: Option<String>,
    /// Preferencia **por GPU** (D-L30): clave `pciId` (o nombre si no hay PCI) →
    /// backend confirmado con PROBAR en esa GPU. En una máquina con dos GPU, la de una
    /// no afecta a la otra.
    #[serde(rename = "backendPreferences", default)]
    pub backend_preferences: BTreeMap<String, String>,
    #[serde(rename = "detectionCache")]
    pub detection_cache: Option<Value>,
    #[serde(rename = "lastDevices")]
    pub last_devices: Option<String>,
    #[serde(rename = "rocmOverride")]
    pub rocm_override: Option<String>,
    /// `HSA_OVERRIDE_GFX_VERSION` **activado por GPU** (D-L27): `pciId` → versión.
    /// Es explícito a propósito: un override global puede romper una GPU que sí está
    /// soportada, así que solo se aplica a la GPU para la que el usuario lo activó.
    #[serde(default)]
    pub overrides: BTreeMap<String, String>,
    /// Permisos de herramientas **por proyecto** (D-L24): la escritura se recuerda,
    /// `shell` no (pide permiso siempre). Clave: `cwd` canonicalizado.
    #[serde(default)]
    pub permissions: BTreeMap<String, ProjectPermissions>,
}

/// Lo que se recuerda de un proyecto. Solo la escritura: `shell` nunca se recuerda.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct ProjectPermissions {
    #[serde(default)]
    pub write: bool,
}

pub fn home_dir() -> PathBuf {
    if let Ok(h) = std::env::var("HOME") {
        PathBuf::from(h)
    } else if let Ok(h) = std::env::var("USERPROFILE") {
        PathBuf::from(h)
    } else {
        PathBuf::from(".")
    }
}

pub fn data_dir() -> PathBuf {
    home_dir().join(".local").join("share").join("pi-harness").join("llama")
}

fn read_dir(dir: &Path) -> Vec<PathBuf> {
    match fs::read_dir(dir) {
        Ok(rd) => rd.filter_map(|entry| entry.ok()).map(|entry| entry.path()).collect(),
        Err(_) => Vec::new(),
    }
}

pub fn plugin_dir() -> PathBuf {
    data_dir().join(PINNED_VERSION)
}

pub fn plugin_dir_for(backend: &str) -> PathBuf {
    plugin_dir().join(backend)
}

pub fn models_dir() -> PathBuf {
    data_dir().join("models")
}

pub fn config_path() -> PathBuf {
    data_dir().join("config.json")
}

pub fn load_config() -> LlConfig {
    let path = config_path();
    if !path.exists() {
        return LlConfig::default();
    }
    match fs::read_to_string(&path) {
        Ok(text) => serde_json::from_str::<LlConfig>(&text).unwrap_or_default(),
        Err(_) => LlConfig::default(),
    }
}

pub fn save_config(config: &LlConfig) -> Result<PathBuf, String> {
    let path = config_path();
    fs::create_dir_all(&path.parent().unwrap_or_else(|| Path::new(".")))
        .map_err(|e| format!("no se pudo crear {}: {e}", path.display()))?;
    fs::write(&path, serde_json::to_string_pretty(config).unwrap_or_default())
        .map_err(|e| format!("no se pudo escribir {}: {e}", path.display()))?;
    Ok(path)
}

fn pci_table() -> HashMap<&'static str, (&'static str, &'static str, Option<&'static str>)> {
    let mut t = HashMap::new();
    t.insert("1002:1900", ("AMD Radeon 780M Graphics", "amd", Some("gfx1103")));
    t.insert("1002:1500", ("AMD Radeon 780M Graphics", "amd", Some("gfx1103")));
    t.insert("1002:1636", ("AMD Radeon Graphics", "amd", Some("gfx1030")));
    t.insert("1002:1638", ("AMD Radeon Graphics", "amd", Some("gfx1036")));
    t.insert("1002:15f4", ("AMD Radeon Graphics", "amd", Some("gfx1036")));
    t.insert("8086:7d55", ("Intel UHD Graphics", "intel", None));
    t.insert("10de:2206", ("NVIDIA GeForce RTX 3080", "nvidia", None));
    t
}

fn rocm_targets() -> HashSet<&'static str> {
    let mut s = HashSet::new();
    for g in [
        "gfx900", "gfx906", "gfx908", "gfx90a", "gfx940", "gfx941", "gfx942", "gfx1010", "gfx1012", "gfx1030",
        "gfx1031", "gfx1032", "gfx1034", "gfx1035", "gfx1036", "gfx1100", "gfx1101", "gfx1102", "gfx1151",
        "gfx1152",
    ] {
        s.insert(g);
    }
    s
}

pub fn rocm_override_for(gfx: &str) -> Option<&'static str> {
    match gfx {
        "gfx1103" => Some("11.0.2"),
        _ => None,
    }
}

fn plugin_names() -> HashMap<&'static str, &'static str> {
    let mut m = HashMap::new();
    m.insert("vulkan", "libggml-vulkan.so");
    m.insert("rocm", "libggml-hip.so");
    m.insert("metal", "libggml-metal.dylib");
    m
}

pub fn plugin_size_mb(backend: &str) -> Option<f64> {
    match backend {
        "vulkan" => Some(35.2),
        "rocm" => Some(270.5),
        _ => None,
    }
}

fn icd_dirs() -> Vec<PathBuf> {
    // Override **solo para QA/tests** (D-L36): permite apuntar a un directorio con ICD
    // falsos sin tocar el sistema. En uso normal manda la lista real.
    if let Ok(raw) = std::env::var("PI_LLAMA_ICD_DIRS") {
        return raw
            .split(':')
            .filter(|part| !part.trim().is_empty())
            .map(PathBuf::from)
            .collect();
    }
    vec![
        PathBuf::from("/usr/share/vulkan/icd.d"),
        home_dir().join(".local").join("share").join("vulkan").join("icd.d"),
    ]
}

/// D-L36: `PI_LLAMA_SYSFS_DIR` fuerza el escaneo de sysfs en **cualquier** plataforma
/// (en macOS la detección real es IOKit, así que sin el override sysfs no se consulta).
fn qa_sysfs_override() -> bool {
    matches!(std::env::var("PI_LLAMA_SYSFS_DIR"), Ok(value) if !value.trim().is_empty())
}

/// Raíz de sysfs con las GPU. Override para tests (`PI_LLAMA_SYSFS_DIR`).
fn sysfs_devices_dir() -> PathBuf {
    match std::env::var("PI_LLAMA_SYSFS_DIR") {
        Ok(value) if !value.trim().is_empty() => PathBuf::from(value),
        _ => PathBuf::from("/sys/bus/pci/devices"),
    }
}

fn icd_driver_map() -> HashMap<&'static str, &'static str> {
    let mut m = HashMap::new();
    m.insert("radeon", "radv");
    m.insert("intel", "anv");
    m.insert("nvidia", "nvidia");
    m.insert("nouveau", "nouveau");
    m.insert("freedreno", "freedreno");
    m.insert("asahi", "asahi");
    m.insert("panvk", "panvk");
    m.insert("lvp", "lvp");
    m.insert("virtio", "virtio");
    m.insert("gfxstream", "gfxstream");
    m
}

fn icd_name_gfx() -> HashMap<&'static str, &'static str> {
    let mut m = HashMap::new();
    m.insert("radv_phoenix", "gfx1103");
    m.insert("radv_v3", "gfx1030");
    m.insert("radv_v2", "gfx1036");
    m
}

fn vendor_from_pci_id(pci_id: &str) -> String {
    match pci_id.split(':').next().unwrap_or("") {
        "1002" => "amd".to_string(),
        "8086" => "intel".to_string(),
        "10de" => "nvidia".to_string(),
        v => v.to_string(),
    }
}

fn driver_from_icd(library_path: Option<&str>) -> Option<String> {
    let p = Path::new(library_path.unwrap_or(""));
    let base = p.file_stem()?.to_string_lossy().to_string();
    let base = base.strip_prefix("libvulkan_").unwrap_or(&base);
    let map = icd_driver_map();
    Some(map.get(base).map(|s| s.to_string()).unwrap_or_else(|| base.to_string()))
}

fn gfx_from_icd_name(name: Option<&str>) -> Option<&'static str> {
    icd_name_gfx().get(name.unwrap_or("")).copied()
}

fn read_icd_dir(dir: &Path) -> Vec<Value> {
    let mut out = Vec::new();
    if !dir.exists() {
        return out;
    }
    for path in read_dir(dir) {
        if path.extension().and_then(|e| e.to_str()) != Some("json") {
            continue;
        }
        let text = match fs::read_to_string(&path) {
            Ok(t) => t,
            Err(_) => continue,
        };
        let raw: Value = match serde_json::from_str(&text) {
            Ok(v) => v,
            Err(_) => continue,
        };
        let icd = raw.get("ICD").unwrap_or(&raw);
        let library_path = icd.get("library_path").and_then(|v| v.as_str());
        out.push(json!({
            "name": path.file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_default(),
            "driver": driver_from_icd(library_path),
            "libraryPath": library_path,
            "apiVersion": icd.get("api_version").and_then(|v| v.as_str()),
            "path": path.display().to_string(),
        }));
    }
    out
}

/// RAM total del sistema en bytes (`/proc/meminfo`); 0 si no se puede leer.
fn system_ram_bytes() -> u64 {
    let Ok(text) = fs::read_to_string("/proc/meminfo") else {
        return 0;
    };
    for line in text.lines() {
        if let Some(rest) = line.strip_prefix("MemTotal:") {
            if let Some(kb) = rest.split_whitespace().next().and_then(|v| v.parse::<u64>().ok()) {
                return kb * 1024;
            }
        }
    }
    0
}

/// VRAM del dispositivo (`mem_info_vram_total`, en bytes) y su «vendedor».
///
/// `amdgpu` expone `mem_info_vram_vendor` con el fabricante de la memoria **dedicada**;
/// en una APU no existe (la memoria es del sistema) y `mem_info_vram_total` es el
/// carve-out de UMA. Por eso no basta el número: hay que marcarlo como aproximado.
fn gpu_memory(path: &Path) -> (Option<u64>, Option<String>) {
    let total = fs::read_to_string(path.join("mem_info_vram_total"))
        .ok()
        .and_then(|v| v.trim().parse::<u64>().ok());
    let vendor = fs::read_to_string(path.join("mem_info_vram_vendor"))
        .ok()
        .map(|v| v.trim().to_lowercase())
        .filter(|v| !v.is_empty());
    (total, vendor)
}

/// ¿La VRAM es una estimación (memoria compartida/UMA) en vez de un dato dedicado?
///
/// Regla (D-L31): sin fabricante de memoria dedicada (`mem_info_vram_vendor`) o con
/// `system`, la cifra es la parte de la RAM que el driver reserva → **aproximada**. Y si
/// el «total» se come casi toda la RAM del equipo, también (una APU típica declara 16 GB
/// de VRAM en un equipo de 16 GB).
fn vram_approximate(
    total_bytes: u64,
    vendor: Option<&str>,
    system_ram: u64,
) -> (bool, Option<&'static str>) {
    let dependent = match vendor {
        Some(value) if value != "system" => false,
        Some(_) => true,
        None => true,
    };

    if system_ram > 0 && total_bytes > system_ram / 10 * 9 {
        return (true, Some("comparte la RAM del sistema (UMA/APU)"));
    }
    if dependent {
        return (true, Some("memoria compartida con la RAM (UMA/APU)"));
    }
    (false, None)
}

fn scan_sysfs_gpus() -> Vec<Value> {
    let devices_dir = sysfs_devices_dir();
    let devices_dir = devices_dir.as_path();
    if !devices_dir.exists() {
        return Vec::new();
    }
    let table = pci_table();
    let mut gpus = Vec::new();
    for path in read_dir(devices_dir) {
        let pci_class = match fs::read_to_string(path.join("class")) {
            Ok(s) => s.trim().to_string(),
            Err(_) => continue,
        };
        if !pci_class.starts_with("0x0300") {
            continue;
        }
        let vendor = match fs::read_to_string(path.join("vendor")) {
            Ok(s) => s.trim().to_lowercase(),
            Err(_) => continue,
        };
        let device = match fs::read_to_string(path.join("device")) {
            Ok(s) => s.trim().to_lowercase(),
            Err(_) => continue,
        };
        let pci_id = format!("{}:{}", vendor.strip_prefix("0x").unwrap_or(&vendor), device.strip_prefix("0x").unwrap_or(&device));
        let known = table.get(pci_id.as_str());
        let (vram_bytes, mem_vendor) = gpu_memory(&path);
        let (vram_approx, vram_note) = match vram_bytes {
            Some(total) => {
                let (approx, note) =
                    vram_approximate(total, mem_vendor.as_deref(), system_ram_bytes());
                (Some(approx), note)
            }
            None => (None, None),
        };
        gpus.push(json!({
            "name": known.map(|k| k.0.to_string()).unwrap_or_else(|| format!("GPU {pci_id}")),
            "pciId": pci_id,
            "vendor": known.map(|k| k.1.to_string()).unwrap_or_else(|| vendor_from_pci_id(&pci_id)),
            "vramMB": vram_bytes.map(|bytes| bytes as f64 / (1024.0 * 1024.0)),
            "vramApprox": vram_approx.unwrap_or(false),
            "vramNote": vram_note,
            "driver": null,
            "gfx": known.and_then(|k| k.2),
            "gfxEstimado": false,
        }));
    }
    gpus
}

fn scan_mac_gpus() -> Vec<Value> {
    let out = match std::process::Command::new("system_profiler")
        .args(["SPDisplaysDataType", "-json"])
        .output()
    {
        Ok(o) if o.status.success() => String::from_utf8_lossy(&o.stdout).to_string(),
        _ => return Vec::new(),
    };
    parse_mac_gpus(&out)
}

/// `system_profiler SPDisplaysDataType -json` trae **un objeto por GPU** directamente en
/// el array `SPDisplaysDataType` (no hay nivel `spx_type`). El vendor llega como
/// `sppci_vendor_Apple`, `sppci_vendor_AMD`… Con el parser anterior la lista salía
/// siempre vacía en macOS y Metal nunca se elegía.
fn parse_mac_gpus(json: &str) -> Vec<Value> {
    let parsed: Value = match serde_json::from_str(json) {
        Ok(v) => v,
        Err(_) => return Vec::new(),
    };
    let Some(cards) = parsed.get("SPDisplaysDataType").and_then(|v| v.as_array()) else {
        return Vec::new();
    };
    cards
        .iter()
        .map(|card| {
            let name = card.get("_name").and_then(|v| v.as_str()).unwrap_or("GPU");
            let vendor = card
                .get("spdisplays_vendor")
                .and_then(|v| v.as_str())
                .map(|v| v.trim_start_matches("sppci_vendor_").to_lowercase())
                .unwrap_or_else(|| "apple".to_string());
            json!({
                "name": name,
                "pciId": null,
                "vendor": vendor,
                "vramMB": null,
                "vramApprox": true,
                "vramNote": "memoria unificada (Apple Silicon)",
                "driver": null,
                "gfx": null,
                "gfxEstimado": false,
                "memory": card.get("spdisplays_vram").and_then(|v| v.as_str()),
            })
        })
        .collect()
}

fn choose_icd_for_gpu<'a>(gpu: &Value, icds: &'a [Value]) -> Option<&'a Value> {
    let wanted: Vec<&str> = match gpu.get("vendor").and_then(|v| v.as_str()) {
        Some("amd") => vec!["radv"],
        Some("intel") => vec!["anv"],
        Some("nvidia") => vec!["nvidia"],
        _ => vec![],
    };
    if !wanted.is_empty() {
        for icd in icds {
            if wanted.contains(&icd.get("driver").and_then(|v| v.as_str()).unwrap_or("")) {
                return Some(icd);
            }
        }
    }
    icds.first()
}

#[cfg(unix)]
/// Override de `dlopen` para QA (D-L36): `PI_LLAMA_FAKE_RUNTIME=vulkan=0,rocm=1`.
///
/// Acepta el nombre completo (`libvulkan.so.1`), su raíz (`vulkan`) y el grupo
/// `rocm` (que cubre `amdhip64`, `rocblas` y `hipblas`).
fn runtime_override(name: &str) -> Option<bool> {
    let raw = std::env::var("PI_LLAMA_FAKE_RUNTIME").ok()?;
    let stem = name
        .trim_start_matches("lib")
        .split('.')
        .next()
        .unwrap_or_default();

    for pair in raw.split(',') {
        let Some((key, value)) = pair.split_once('=') else {
            continue;
        };
        let key = key.trim();
        let value = matches!(value.trim(), "1" | "true" | "yes" | "si");
        if key == name || key == stem {
            return Some(value);
        }
        if key == "rocm" && matches!(stem, "amdhip64" | "rocblas" | "hipblas") {
            return Some(value);
        }
    }
    None
}

fn dlopen(name: &str) -> bool {
    if let Some(forced) = runtime_override(name) {
        return forced;
    }
    let c = match std::ffi::CString::new(name) {
        Ok(c) => c,
        Err(_) => return false,
    };
    unsafe {
        let handle = libc::dlopen(c.as_ptr(), libc::RTLD_LAZY);
        if handle.is_null() {
            return false;
        }
        libc::dlclose(handle);
        true
    }
}

#[cfg(not(unix))]
fn dlopen(_name: &str) -> bool {
    false
}

#[cfg(unix)]
fn kfd_accessible() -> bool {
    // Override de QA (D-L36): simula la GPU AMD con y sin `/dev/kfd` accesible.
    if let Ok(forced) = std::env::var("PI_LLAMA_FAKE_KFD") {
        return matches!(forced.trim(), "1" | "true" | "yes" | "si");
    }
    let path = Path::new("/dev/kfd");
    if !path.exists() {
        return false;
    }
    let c = match std::ffi::CString::new(path.to_string_lossy().as_ref()) {
        Ok(c) => c,
        Err(_) => return false,
    };
    unsafe { libc::access(c.as_ptr(), libc::R_OK | libc::W_OK) == 0 }
}

#[cfg(not(unix))]
fn kfd_accessible() -> bool {
    false
}

pub fn plugin_exists(backend: &str) -> bool {
    let names = plugin_names();
    if let Some(name) = names.get(backend) {
        plugin_dir_for(backend).join(name).exists()
    } else {
        false
    }
}

pub fn plugin_path_for(backend: &str) -> Option<PathBuf> {
    let names = plugin_names();
    let name = names.get(backend)?;
    let path = plugin_dir_for(backend).join(name);
    path.exists().then_some(path)
}

fn rocm_targets_has(gfx: &str) -> bool {
    rocm_targets().contains(gfx)
}

fn backend_state(backend: &str, gpu: &Value, runtime: &Value, plugins: &Value, kfd: bool, plat: &str) -> Value {
    if backend == "cpu" {
        return json!({ "state": "compatible_ahora", "reason": "base del paquete" });
    }

    if backend == "metal" {
        if plat != "macos" {
            return json!({ "state": "no_aplicable", "reason": "solo macOS" });
        }
        return json!({ "state": "compatible_ahora", "reason": "Metal en macOS va en la base" });
    }

    if backend == "vulkan" {
        if !runtime.get("vulkan").and_then(|v| v.as_bool()).unwrap_or(false) {
            return json!({ "state": "no_soportado", "reason": "libvulkan.so.1 no resoluble" });
        }
        let driver = gpu.get("driver").and_then(|v| v.as_str());
        if driver.is_none() {
            return json!({ "state": "no_soportado", "reason": "sin ICD Vulkan" });
        }
        if plugins.get("vulkan").and_then(|v| v.as_bool()).unwrap_or(false) {
            return json!({ "state": "compatible_ahora", "reason": format!("ICD {}", driver.unwrap_or("")) });
        }
        return json!({
            "state": "falta_descargar",
            "reason": format!("ICD {}", driver.unwrap_or("")),
            "sizeMB": plugin_size_mb("vulkan"),
        });
    }

    if backend == "rocm" {
        if plat != "linux" {
            return json!({ "state": "no_aplicable", "reason": "solo Linux en v1" });
        }
        if !kfd {
            return json!({ "state": "no_soportado", "reason": "/dev/kfd no accesible" });
        }
        let missing = ["amdhip64", "rocblas", "hipblas"]
            .iter()
            .filter(|lib| !runtime.get("rocm").and_then(|r| r.get(lib)).and_then(|v| v.as_bool()).unwrap_or(false))
            .map(|lib| format!("lib{lib}.so"))
            .collect::<Vec<_>>();
        if !missing.is_empty() {
            return json!({
                "state": "no_soportado",
                "reason": format!("falta {}", missing.join(", ")),
                "override": rocm_override_for(gpu.get("gfx").and_then(|v| v.as_str()).unwrap_or("")),
            });
        }
        let gfx = gpu.get("gfx").and_then(|v| v.as_str()).unwrap_or("");
        if gfx.is_empty() {
            return json!({ "state": "no_soportado", "reason": "gfx desconocido" });
        }
        if rocm_targets_has(gfx) {
            if plugins.get("rocm").and_then(|v| v.as_bool()).unwrap_or(false) {
                return json!({ "state": "compatible_ahora", "reason": format!("runtime + plugin, gfx {gfx}") });
            }
            return json!({
                "state": "falta_descargar",
                "reason": format!("runtime presente, gfx {gfx}"),
                "sizeMB": plugin_size_mb("rocm"),
            });
        }
        return json!({
            "state": "no_soportado",
            "reason": format!("gfx {gfx} no está en la lista de targets"),
            "override": rocm_override_for(gfx),
        });
    }

    if backend == "cuda" {
        return json!({ "state": "no_aplicable", "reason": "fuera de v1, solo informativo" });
    }

    json!({ "state": "no_soportado", "reason": "backend no admitido en v1" })
}

pub fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

pub fn cached_or_live() -> Value {
    const TTL_MS: u64 = 24 * 60 * 60 * 1000;
    let config = load_config();
    if let Some(cache) = &config.detection_cache {
        let detectado_en = cache.get("detectadoEn").and_then(|v| v.as_u64()).unwrap_or(0);
        if now_ms().saturating_sub(detectado_en) <= TTL_MS {
            return cache.clone();
        }
    }
    let live = llama_detect();
    let mut config = config;
    config.detection_cache = Some(live.clone());
    let _ = save_config(&config);
    live
}

pub fn llama_detect() -> Value {
    let plat = std::env::consts::OS;
    // D-L36: el sysfs falso de QA activa el escaneo de sysfs en **cualquier** plataforma.
    // En macOS la detección real es IOKit (`system_profiler`), así que sin el override el
    // escaneo de sysfs no aplica y los tests de la detección no podían correr ahí.
    let gpus = if plat == "linux" || qa_sysfs_override() {
        scan_sysfs_gpus()
    } else if plat == "macos" {
        scan_mac_gpus()
    } else {
        Vec::new()
    };

    let icds = icd_dirs().into_iter().flat_map(|dir| read_icd_dir(&dir)).collect::<Vec<_>>();

    let runtime = json!({
        "vulkan": dlopen("libvulkan.so.1"),
        "rocm": {
            "amdhip64": dlopen("libamdhip64.so.7"),
            "rocblas": dlopen("librocblas.so.5"),
            "hipblas": dlopen("libhipblas.so.3"),
        },
    });

    let plugins = json!({
        "vulkan": plugin_exists("vulkan"),
        "rocm": plugin_exists("rocm"),
        "metal": false,
    });

    let kfd = kfd_accessible();
    let config = load_config();

    let detected_gpus: Vec<Value> = gpus
        .iter()
        .map(|gpu| {
            let icd = choose_icd_for_gpu(gpu, &icds);
            let driver = gpu
                .get("driver")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string())
                .or_else(|| driver_from_icd(icd.and_then(|i| i.get("driver").and_then(|v| v.as_str()))))
                .or_else(|| driver_from_icd(icd.and_then(|i| i.get("libraryPath").and_then(|v| v.as_str()))));
            let gfx = gpu
                .get("gfx")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string())
                .or_else(|| pci_table().get(gpu.get("pciId").and_then(|v| v.as_str()).unwrap_or("")).and_then(|entry| entry.2).map(|s| s.to_string()))
                .or_else(|| gfx_from_icd_name(icd.and_then(|i| i.get("name").and_then(|v| v.as_str()))).map(|s| s.to_string()));
            let gfx_estimado = gfx_from_icd_name(icd.and_then(|i| i.get("name").and_then(|v| v.as_str()))).is_some();

            let normalized = json!({
                "name": gpu.get("name").and_then(|v| v.as_str()).unwrap_or("GPU"),
                "pciId": gpu.get("pciId").and_then(|v| v.as_str()),
                "vendor": gpu.get("vendor").and_then(|v| v.as_str()).unwrap_or("unknown"),
                "vramMB": gpu.get("vramMB"),
                // D-L31: el «aproximado» viaja con la GPU; si se pierde aquí, la UI
                // presentaría la VRAM de una APU como un dato dedicado.
                "vramApprox": gpu.get("vramApprox"),
                "vramNote": gpu.get("vramNote"),
                "driver": driver,
                "gfx": gfx,
                "gfxEstimado": gfx_estimado,
            });

            let mut backends = BTreeMap::new();
            for backend in ["vulkan", "rocm", "metal", "cuda", "cpu"] {
                backends.insert(backend, backend_state(backend, &normalized, &runtime, &plugins, kfd, plat));
            }

            json!({
                "name": normalized.get("name").and_then(|v| v.as_str()).unwrap_or("GPU"),
                "pciId": normalized.get("pciId"),
                "vendor": normalized.get("vendor").and_then(|v| v.as_str()).unwrap_or("unknown"),
                "vramMB": normalized.get("vramMB"),
                "vramApprox": normalized.get("vramApprox").and_then(|v| v.as_bool()).unwrap_or(false),
                "vramNote": normalized.get("vramNote"),
                "driver": normalized.get("driver"),
                "gfx": normalized.get("gfx"),
                "gfxEstimado": normalized.get("gfxEstimado").and_then(|v| v.as_bool()).unwrap_or(false),
                "backends": backends,
            })
        })
        .collect();

    let gpu_priority = ["rocm", "vulkan", "metal"];
    let mut recommended = None;
    for backend in gpu_priority {
        if detected_gpus.iter().any(|gpu| {
            gpu.get("backends")
                .and_then(|b| b.get(backend))
                .and_then(|s| s.get("state"))
                .and_then(|v| v.as_str())
                == Some("compatible_ahora")
        }) {
            recommended = Some(backend);
            break;
        }
    }
    if recommended.is_none() {
        for backend in gpu_priority {
            if detected_gpus.iter().any(|gpu| {
                gpu.get("backends")
                    .and_then(|b| b.get(backend))
                    .and_then(|s| s.get("state"))
                    .and_then(|v| v.as_str())
                    == Some("falta_descargar")
            }) {
                recommended = Some(backend);
                break;
            }
        }
    }
    let recommended = recommended.unwrap_or("cpu");

    let cpu_only = detected_gpus.is_empty()
        || detected_gpus.iter().all(|gpu| {
            ["vulkan", "rocm", "metal"].iter().all(|backend| {
                let state = gpu
                    .get("backends")
                    .and_then(|b| b.get(*backend))
                    .and_then(|s| s.get("state"))
                    .and_then(|v| v.as_str())
                    .unwrap_or("");
                state == "no_aplicable" || state == "no_soportado"
            })
        });

    let detectado_en = now_ms();

    json!({
        "gpus": detected_gpus,
        "recommended": recommended,
        "cpuOnly": cpu_only,
        "detectadoEn": detectado_en,
        "verificado": config.last_devices,
        "version": PINNED_VERSION,
        "pluginDir": plugin_dir().display().to_string(),
        "dlopenHelper": if cfg!(unix) { "libc" } else { "none" },
    })
}

pub fn parse_port(line: &str) -> Option<u16> {
    let marker = "listening on http://127.0.0.1:";
    let idx = line.find(marker)?;
    let rest = &line[idx + marker.len()..];
    let digits = rest.split_whitespace().next()?;
    digits.parse::<u16>().ok()
}

pub fn trim_line(line: &str) -> String {
    line.chars().take(300).collect()
}

// ---------------------------------------------------------------------------
// Tests de la detección (D-L31 y D-L36)
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;

    /// Los overrides de QA son variables de entorno del proceso: los tests que las
    /// tocan se serializan para no pisarse entre hilos de `cargo test`.
    static ENV_LOCK: Mutex<()> = Mutex::new(());

    #[test]
    fn parsea_gpu_de_system_profiler_real() {
        let salida = r#"{"SPDisplaysDataType":[{"_name":"Apple M2 Pro","spdisplays_mtlgpufamilysupport":"spdisplays_metal4","spdisplays_vendor":"sppci_vendor_Apple","spdisplays_ndrvs":[{"_name":"Color LCD"}]}]}"#;
        let gpus = parse_mac_gpus(salida);
        assert_eq!(gpus.len(), 1);
        assert_eq!(gpus[0]["name"], "Apple M2 Pro");
        assert_eq!(gpus[0]["vendor"], "apple");
        assert_eq!(gpus[0]["vramApprox"], true);
    }

    #[test]
    fn parsea_vendor_de_gpu_dedicada_intel_amd() {
        let salida = r#"{"SPDisplaysDataType":[{"_name":"AMD Radeon Pro 5500M","spdisplays_vendor":"sppci_vendor_AMD","spdisplays_vram":"8 GB"}]}"#;
        let gpus = parse_mac_gpus(salida);
        assert_eq!(gpus[0]["vendor"], "amd");
        assert_eq!(gpus[0]["memory"], "8 GB");
    }

    #[test]
    fn json_roto_o_sin_gpus_da_lista_vacia() {
        assert!(parse_mac_gpus("no es json").is_empty());
        assert!(parse_mac_gpus(r#"{"SPDisplaysDataType":[]}"#).is_empty());
    }

    fn gpu_amd(gfx: &str) -> Value {
        json!({
            "name": "AMD Radeon 780M Graphics",
            "pciId": "1002:1900",
            "vendor": "amd",
            "gfx": gfx,
            "driver": "radv",
            "gfxEstimado": false,
            "vramMB": 512.0,
            "vramApprox": false,
            "vramNote": null,
        })
    }

    fn runtime(vulkan: bool, rocm_libs: bool) -> Value {
        json!({
            "vulkan": vulkan,
            "rocm": {
                "amdhip64": rocm_libs,
                "rocblas": rocm_libs,
                "hipblas": rocm_libs,
            },
        })
    }

    fn plugins(vulkan: bool, rocm: bool) -> Value {
        json!({ "vulkan": vulkan, "rocm": rocm })
    }

    /// D-L36: los **tres estados** sin necesidad de una máquina con ROCm.
    #[test]
    fn estados_de_vulkan_sin_runtime_sin_plugin_y_compatible() {
        let gpu = gpu_amd("gfx1103");

        // 1. Sin runtime: no soportado.
        let sin_runtime = backend_state("vulkan", &gpu, &runtime(false, false), &plugins(false, false), false, "linux");
        assert_eq!(sin_runtime["state"], "no_soportado");
        assert!(sin_runtime["reason"].as_str().unwrap().contains("libvulkan"));

        // 2. Runtime sin permiso/ICD: sin driver tampoco sirve.
        let mut sin_icd = gpu.clone();
        sin_icd["driver"] = Value::Null;
        let sin_driver = backend_state("vulkan", &sin_icd, &runtime(true, false), &plugins(false, false), false, "linux");
        assert_eq!(sin_driver["state"], "no_soportado");
        assert!(sin_driver["reason"].as_str().unwrap().contains("ICD"));

        // 3. Runtime + ICD sin plugin: falta descargar, con tamaño (D-L33).
        let falta = backend_state("vulkan", &gpu, &runtime(true, false), &plugins(false, false), false, "linux");
        assert_eq!(falta["state"], "falta_descargar");
        assert!(falta["sizeMB"].as_f64().unwrap() > 0.0);

        // 4. Runtime + ICD + plugin: compatible ahora.
        let listo = backend_state("vulkan", &gpu, &runtime(true, false), &plugins(true, false), false, "linux");
        assert_eq!(listo["state"], "compatible_ahora");
        assert!(listo["reason"].as_str().unwrap().contains("radv"));
    }

    /// D-L36: ROCm sin `/dev/kfd`, con runtime incompleto, sin soporte para ese `gfx`
    /// y con todo en su sitio. `gfx1100` sí está en la lista de targets de ROCm;
    /// `gfx1103` (780M) **no**, y su salida es el override (D-L19).
    #[test]
    fn estados_de_rocm() {
        let soportada = gpu_amd("gfx1100");
        let no_soportada = gpu_amd("gfx1103");

        let sin_kfd = backend_state("rocm", &soportada, &runtime(true, true), &plugins(true, true), false, "linux");
        assert_eq!(sin_kfd["state"], "no_soportado");
        assert!(sin_kfd["reason"].as_str().unwrap().contains("/dev/kfd"));

        let sin_libs = backend_state("rocm", &soportada, &runtime(true, false), &plugins(true, true), true, "linux");
        assert_eq!(sin_libs["state"], "no_soportado");
        let reason = sin_libs["reason"].as_str().unwrap();
        assert!(reason.contains("libamdhip64.so"), "{reason}");

        // gfx1103 no está en la lista de targets: se ofrece el override, no la descarga.
        let fuera_de_lista = backend_state("rocm", &no_soportada, &runtime(true, true), &plugins(false, false), true, "linux");
        assert_eq!(fuera_de_lista["state"], "no_soportado");
        assert_eq!(fuera_de_lista["override"], "11.0.2");

        let falta = backend_state("rocm", &soportada, &runtime(true, true), &plugins(false, false), true, "linux");
        assert_eq!(falta["state"], "falta_descargar");

        let listo = backend_state("rocm", &soportada, &runtime(true, true), &plugins(false, true), true, "linux");
        assert_eq!(listo["state"], "compatible_ahora");

        // Fuera de Linux no aplica.
        let mac = backend_state("rocm", &soportada, &runtime(true, true), &plugins(false, true), true, "macos");
        assert_eq!(mac["state"], "no_aplicable");
    }

    /// D-L31: la VRAM de una APU **no** es un dato dedicado y hay que marcarla.
    #[test]
    fn vram_aproximada_en_uma() {
        let ram = 16u64 * 1024 * 1024 * 1024; // 16 GB

        // Caso real del 780M: «16 GB de VRAM» en un equipo de 16 GB y sin fabricante de
        // memoria dedicada (`mem_info_vram_vendor` no existe en las APU).
        let (approx, note) = vram_approximate(ram, None, ram);
        assert!(approx);
        assert!(note.unwrap().contains("UMA"));

        // Tarjeta dedicada: fabricante de memoria presente y muy por debajo de la RAM.
        let (approx, note) = vram_approximate(8 * 1024 * 1024 * 1024, Some("samsung"), ram);
        assert!(!approx);
        assert!(note.is_none());

        // `system` como fabricante también es memoria compartida.
        let (approx, note) = vram_approximate(2 * 1024 * 1024 * 1024, Some("system"), ram);
        assert!(approx);
        assert!(note.unwrap().contains("compartida"));

        // Cifra enorme aunque diga «samsung»: se marca igual (APU con etiqueta rara).
        let (approx, _) = vram_approximate(ram, Some("samsung"), ram);
        assert!(approx);
    }

    #[test]
    fn metal_y_cpu_no_piden_plugin() {
        let gpu = gpu_amd("gfx1103");
        let mac = backend_state("metal", &gpu, &runtime(false, false), &plugins(false, false), false, "macos");
        assert_eq!(mac["state"], "compatible_ahora");
        let linux = backend_state("metal", &gpu, &runtime(false, false), &plugins(false, false), false, "linux");
        assert_eq!(linux["state"], "no_aplicable");
        let cpu = backend_state("cpu", &gpu, &runtime(false, false), &plugins(false, false), false, "linux");
        assert_eq!(cpu["state"], "compatible_ahora");
    }

    /// Los `config.json` anteriores a D-L30 (sin `backendPreferences`) siguen leyéndose.
    #[test]
    fn config_antigua_sigue_parseando() {
        let vieja = r#"{"preferredBackend":"vulkan","rocmOverride":"11.0.2"}"#;
        let config: LlConfig = serde_json::from_str(vieja).expect("config antigua");
        assert_eq!(config.preferred_backend.as_deref(), Some("vulkan"));
        assert_eq!(config.rocm_override.as_deref(), Some("11.0.2"));
        assert!(config.backend_preferences.is_empty());
        assert!(config.permissions.is_empty());

        // Y una nueva con preferencia por GPU se lee tal cual.
        let nueva = r#"{"backendPreferences":{"1002:1900":"vulkan"},"permissions":{"/tmp/x":{"write":true}}}"#;
        let config: LlConfig = serde_json::from_str(nueva).expect("config nueva");
        assert_eq!(config.backend_preferences.get("1002:1900").map(String::as_str), Some("vulkan"));
        assert!(config.permissions.get("/tmp/x").unwrap().write);
    }

    #[test]
    fn override_de_runtime_para_qa() {
        let _lock = ENV_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        std::env::set_var("PI_LLAMA_FAKE_RUNTIME", "vulkan=1,rocm=0");
        assert_eq!(runtime_override("libvulkan.so.1"), Some(true));
        assert_eq!(runtime_override("libamdhip64.so.7"), Some(false));
        assert_eq!(runtime_override("librocblas.so.5"), Some(false));
        assert_eq!(runtime_override("otra-lib.so"), None);
        std::env::remove_var("PI_LLAMA_FAKE_RUNTIME");
        assert_eq!(runtime_override("libvulkan.so.1"), None);
    }

    #[test]
    fn override_de_kfd_para_qa() {
        let _lock = ENV_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        std::env::set_var("PI_LLAMA_FAKE_KFD", "1");
        assert!(kfd_accessible());
        std::env::set_var("PI_LLAMA_FAKE_KFD", "0");
        assert!(!kfd_accessible());
        std::env::remove_var("PI_LLAMA_FAKE_KFD");
    }

    /// Detección completa con **sysfs e ICD falsos**: los tres estados de Vulkan sin
    /// tocar el sistema ni necesitar una GPU AMD.
    #[test]
    fn deteccion_completa_con_sysfs_e_icd_falsos() {
        let _lock = ENV_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let root = std::env::temp_dir().join(format!("llama-detect-{}", std::process::id()));
        let sysfs = root.join("sys");
        let icds = root.join("icd.d");
        fs::create_dir_all(sysfs.join("0000:01:00.0")).unwrap();
        fs::create_dir_all(&icds).unwrap();

        // GPU AMD falsa (clase 0x0300) y un ICD radv que apunta a una librería que no
        // existe: es el caso «runtime sin permiso / ICD roto» del plan.
        fs::write(sysfs.join("0000:01:00.0").join("class"), "0x030000\n").unwrap();
        fs::write(sysfs.join("0000:01:00.0").join("vendor"), "0x1002\n").unwrap();
        fs::write(sysfs.join("0000:01:00.0").join("device"), "0x1900\n").unwrap();
        fs::write(
            icds.join("radeon_icd.x86_64.json"),
            r#"{"ICD":{"library_path":"/tmp/no-existe/libvulkan_radeon.so","api_version":"1.3.0"}}"#,
        )
        .unwrap();

        std::env::set_var("PI_LLAMA_SYSFS_DIR", sysfs.display().to_string());
        std::env::set_var("PI_LLAMA_ICD_DIRS", icds.display().to_string());
        std::env::set_var("PI_LLAMA_FAKE_RUNTIME", "vulkan=1,rocm=0");
        std::env::set_var("PI_LLAMA_FAKE_KFD", "0");

        let detection = llama_detect();
        let gpus = detection["gpus"].as_array().expect("gpus");
        assert_eq!(gpus.len(), 1, "una GPU falsa: {detection}");
        let gpu = &gpus[0];
        assert_eq!(gpu["pciId"], "1002:1900");
        assert_eq!(gpu["name"], "AMD Radeon 780M Graphics");
        assert_eq!(gpu["gfx"], "gfx1103");
        assert_eq!(gpu["driver"], "radv");

        // Vulkan: runtime sí, ICD sí → compatible ahora o falta descargar (según si hay
        // plugin en el data dir real de la máquina que corre los tests).
        let vulkan = gpu["backends"]["vulkan"]["state"].as_str().unwrap().to_string();
        assert!(
            vulkan == "compatible_ahora" || vulkan == "falta_descargar",
            "estado inesperado: {vulkan}"
        );

        // ROCm es solo Linux en v1. Con el sysfs de QA la GPU falsa se detecta en las dos
        // plataformas, pero el veredicto de ROCm cambia: en Linux sin `/dev/kfd` es
        // `no_soportado` (el override se sugiere cuando el runtime está y lo que falla es
        // el gfx, no el dispositivo); en macOS es `no_aplicable`.
        let plat = std::env::consts::OS;
        if plat == "linux" {
            assert_eq!(gpu["backends"]["rocm"]["state"], "no_soportado");
            assert!(gpu["backends"]["rocm"]["reason"]
                .as_str()
                .unwrap()
                .contains("/dev/kfd"));

            // Con /dev/kfd simulado, el fallo pasa a ser el runtime: ahí sí va el override.
            std::env::set_var("PI_LLAMA_FAKE_KFD", "1");
            let con_kfd = llama_detect();
            assert_eq!(
                con_kfd["gpus"][0]["backends"]["rocm"]["state"],
                "no_soportado"
            );
            assert_eq!(con_kfd["gpus"][0]["backends"]["rocm"]["override"], "11.0.2");
            std::env::set_var("PI_LLAMA_FAKE_KFD", "0");
        } else {
            assert_eq!(gpu["backends"]["rocm"]["state"], "no_aplicable", "ROCm: solo Linux en v1");
        }

        // Metal: `no_aplicable` fuera de macOS, `compatible_ahora` en macOS **sin plugin**
        // (Metal va en la base, D-L3). CPU siempre está.
        let metal = gpu["backends"]["metal"]["state"].as_str().unwrap();
        if plat == "macos" {
            assert_eq!(metal, "compatible_ahora", "Metal en macOS va en la base");
        } else {
            assert_eq!(metal, "no_aplicable");
        }
        assert_eq!(gpu["backends"]["cpu"]["state"], "compatible_ahora");
        assert_eq!(detection["cpuOnly"], false);

        // Sin runtime Vulkan: el mismo escenario pasa a no soportado (los tres estados).
        std::env::set_var("PI_LLAMA_FAKE_RUNTIME", "vulkan=0");
        let sin_runtime = llama_detect();
        assert_eq!(
            sin_runtime["gpus"][0]["backends"]["vulkan"]["state"],
            "no_soportado"
        );

        std::env::remove_var("PI_LLAMA_SYSFS_DIR");
        std::env::remove_var("PI_LLAMA_ICD_DIRS");
        std::env::remove_var("PI_LLAMA_FAKE_RUNTIME");
        std::env::remove_var("PI_LLAMA_FAKE_KFD");
        let _ = fs::remove_dir_all(&root);
    }
}
