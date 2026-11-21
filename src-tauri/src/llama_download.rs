//! Descarga de plugins de backend para `llama.cpp`.
//!
//! La base va en el paquete; Vulkan/ROCm se descargan al data dir solo con
//! consentimiento. Este módulo no escribe la preferencia de backend.

use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};
use tokio::process::Command;

use crate::llama_detect;

const REPO: &str = "ggml-org/llama.cpp";
const MIN_FREE_MB: f64 = 2048.0;

/// Topes de tamaño por backend (D-L23). Si el asset de la release los supera, se
/// rechaza: evita que un cambio de empaquetado de upstream meta cientos de MB sin que
/// el usuario se entere. Medido en `b12521`: Vulkan 35,2 MB y ROCm 264,5 MB.
fn max_size_mb(backend: &str) -> f64 {
    match backend {
        "vulkan" => 100.0,
        "rocm" => 300.0,
        _ => 200.0,
    }
}

pub async fn prepare_backend(backend: &str, consent: bool, force: bool) -> Result<Value, String> {
    let backend = backend.to_lowercase();
    if !consent {
        return Err("la descarga de backend requiere consentimiento".to_string());
    }
    if backend != "vulkan" && backend != "rocm" {
        return Err(format!("backend descargable no válido: {backend} (solo vulkan o rocm)"));
    }

    let out = llama_detect::plugin_dir_for(&backend);
    std::fs::create_dir_all(&out)
        .map_err(|e| format!("no se pudo crear {}: {e}", out.display()))?;

    let arch = current_arch();
    let asset_name = asset_name(&backend, &arch).ok_or_else(|| {
        format!(
            "no hay asset para {backend}/{} ({arch})",
            std::env::consts::OS
        )
    })?;

    let release = fetch_json(&format!(
        "https://api.github.com/repos/{REPO}/releases/tags/{}",
        llama_detect::PINNED_VERSION
    ))
    .await?;

    let asset = release
        .get("assets")
        .and_then(|a| a.as_array())
        .and_then(|assets| {
            assets.iter().find(|a| {
                a.get("name").and_then(|v| v.as_str()) == Some(asset_name.as_str())
            })
        })
        .ok_or_else(|| format!("{asset_name} no aparece en la release {}", llama_detect::PINNED_VERSION))?;

    let url = asset
        .get("browser_download_url")
        .and_then(|v| v.as_str())
        .ok_or_else(|| format!("{asset_name} no tiene URL de descarga"))?;

    let size_bytes = asset.get("size").and_then(|v| v.as_u64()).unwrap_or(0);
    let size_mb = size_bytes as f64 / 1024.0 / 1024.0;
    let expected = normalize_digest(asset);
    let stamp = read_stamp(&out);
    let want = format!(
        "{} {backend} {arch} {}",
        llama_detect::PINNED_VERSION,
        expected.clone().unwrap_or_else(|| "sin digest".to_string())
    );

    if !force && stamp == Some(want.clone()) {
        return Ok(json!({
            "skipped": true,
            "backend": backend,
            "version": llama_detect::PINNED_VERSION,
            "arch": arch,
            "assetName": asset_name,
            "outputDir": out.display().to_string(),
            "pluginPath": llama_detect::plugin_path_for(&backend).map(|p| p.display().to_string()),
            "stamp": want,
            "detection": llama_detect::cached_or_live(),
        }));
    }

    let cap_mb = max_size_mb(&backend);
    if size_mb > cap_mb {
        return Err(format!(
            "el asset {asset_name} pesa {size_mb:.1} MB y el tope para {backend} es {cap_mb:.0} MB (D-L23)"
        ));
    }

    let free_mb = free_space_mb(&out);
    if let Some(free) = free_mb {
        if free < size_mb + MIN_FREE_MB {
            return Err(format!(
                "no hay espacio suficiente: faltan {:.1} MB, hay {:.1} MB libres",
                size_mb + MIN_FREE_MB - free,
                free
            ));
        }
    }

    let bytes = fetch_bytes(url).await?;
    let got = sha256_hex(&bytes);
    if let Some(expected) = &expected {
        if &got != expected {
            return Err(format!(
                "SHA-256 no coincide para {asset_name}: esperado {expected}, obtenido {got}"
            ));
        }
    }

    let work = std::env::temp_dir().join(format!(
        "pi-llama-{}",
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos()
    ));
    std::fs::create_dir_all(&work)
        .map_err(|e| format!("no se pudo crear {}: {e}", work.display()))?;

    let archive_path = work.join(&asset_name);
    std::fs::write(&archive_path, &bytes)
        .map_err(|e| format!("no se pudo escribir {}: {e}", archive_path.display()))?;

    // La release trae un directorio tipo `llama-bXXXXX-bin-ubuntu-x64/`.
    // Extraer directamente conserva los symlinks relativos de `lib*.so`.
    let out_str = out.display().to_string();
    let tar = Command::new("tar")
        .args([
            "-xzf",
            &archive_path.display().to_string(),
            "-C",
            &out_str,
            "--strip-components=1",
        ])
        .output()
        .await
        .map_err(|e| format!("tar falló: {e}"))?;

    if !tar.status.success() {
        let stderr = String::from_utf8_lossy(&tar.stderr).trim().to_string();
        return Err(format!("tar falló: {stderr}"));
    }

    let plugin_name = plugin_file(&backend);
    let plugin_path = out.join(plugin_name);
    if !plugin_path.exists() {
        return Err(format!("el plugin descargado no contiene {}", plugin_path.display()));
    }

    make_executable(&plugin_path).ok();
    write_stamp(&out, &want);

    Ok(json!({
        "skipped": false,
        "backend": backend,
        "version": llama_detect::PINNED_VERSION,
        "arch": arch,
        "assetName": asset_name,
        "url": url,
        "expectedSha256": expected,
        "sha256": got,
        "verified": expected.is_some(),
        "sizeBytes": size_bytes,
        "sizeMB": size_mb,
        "freeMB": free_mb,
        "outputDir": out.display().to_string(),
        "pluginPath": plugin_path.display().to_string(),
        "stamp": want,
        "detection": llama_detect::cached_or_live(),
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// El nombre del asset depende de la plataforma (`std::env::consts::OS`), así que el
    /// test compara contra lo que corresponde a la máquina que lo ejecuta.
    #[test]
    fn asset_vulkan_x64_segun_plataforma() {
        let version = llama_detect::PINNED_VERSION;
        let asset = asset_name("vulkan", "x64");
        match std::env::consts::OS {
            "linux" => assert_eq!(
                asset,
                Some(format!("llama-{version}-bin-ubuntu-vulkan-x64.tar.gz"))
            ),
            "darwin" => assert_eq!(
                asset,
                Some(format!("llama-{version}-bin-macos-vulkan-x64.tar.gz"))
            ),
            other => assert_eq!(asset, None, "plataforma {other}: sin asset"),
        }
    }

    #[test]
    fn digest_normalizado() {
        let asset = json!({ "digest": "sha256:0000000000000000000000000000000000000000000000000000000000000000" });
        assert_eq!(normalize_digest(&asset), Some("0".repeat(64)));
    }

    #[tokio::test]
    async fn borrar_plugin_exige_confirmacion_y_backend_valido() {
        let sin_consentimiento = llama_plugin_remove("vulkan".into(), false).await.unwrap_err();
        assert!(sin_consentimiento.contains("confirmación"), "{sin_consentimiento}");

        // `cpu` y `metal` no se borran (el de macOS va en la base).
        let invalido = llama_plugin_remove("cpu".into(), true).await.unwrap_err();
        assert!(invalido.contains("no se puede borrar"), "{invalido}");
        let metal = llama_plugin_remove("metal".into(), true).await.unwrap_err();
        assert!(metal.contains("no se puede borrar"), "{metal}");
    }

    #[test]
    fn topes_de_tamano_por_backend() {
        assert_eq!(max_size_mb("vulkan"), 100.0);
        assert_eq!(max_size_mb("rocm"), 300.0);
        assert_eq!(max_size_mb("otro"), 200.0);
        // Los tamaños reales de b12521 entran holgados.
        assert!(35.2 < max_size_mb("vulkan"));
        assert!(264.5 < max_size_mb("rocm"));
    }

    #[tokio::test]
    async fn descarga_exige_consentimiento() {
        let err = prepare_backend("vulkan", false, false).await.unwrap_err();
        assert!(err.contains("consentimiento"));
    }
}

/// Borra el plugin de un backend del data dir (D-L33: **solo con confirmación**).
///
/// No toca la base del paquete ni la preferencia de backend: el siguiente arranque
/// caerá a CPU si ese backend era el elegido, y la UI ofrecerá descargarlo otra vez.
#[tauri::command]
pub async fn llama_plugin_remove(backend: String, consent: bool) -> Result<Value, String> {
    let backend = backend.to_lowercase();
    if !consent {
        return Err("borrar un plugin requiere confirmación".to_string());
    }
    if !matches!(backend.as_str(), "vulkan" | "rocm" | "cuda") {
        return Err(format!(
            "no se puede borrar el backend {backend} (solo vulkan, rocm o cuda)"
        ));
    }

    let root = llama_detect::plugin_dir();
    let dir = llama_detect::plugin_dir_for(&backend);

    // Confinamiento: el directorio tiene que colgar de `<data>/<versión>/`.
    let root_real = root
        .canonicalize()
        .map_err(|e| format!("no se pudo resolver {}: {e}", root.display()))?;
    let dir_real = dir
        .canonicalize()
        .map_err(|e| format!("no se pudo resolver {}: {e}", dir.display()))?;
    if !dir_real.starts_with(&root_real) {
        return Err(format!("ruta de plugin fuera del data dir: {}", dir_real.display()));
    }

    let existed = dir_real.exists();
    if existed {
        std::fs::remove_dir_all(&dir_real)
            .map_err(|e| format!("no se pudo borrar {}: {e}", dir_real.display()))?;
    }
    eprintln!("[llama] plugin {backend} borrado de {}", dir_real.display());

    Ok(json!({
        "backend": backend,
        "removed": existed,
        "dir": dir_real.display().to_string(),
        "detection": llama_detect::cached_or_live(),
    }))
}

fn current_arch() -> String {
    match std::env::consts::ARCH {
        "aarch64" => "arm64".to_string(),
        "x86_64" => "x64".to_string(),
        v => v.to_string(),
    }
}

fn asset_name(backend: &str, arch: &str) -> Option<String> {
    let version = llama_detect::PINNED_VERSION;
    let plat = std::env::consts::OS;
    match (backend, plat, arch) {
        ("vulkan", "linux", "x64") => Some(format!("llama-{version}-bin-ubuntu-vulkan-x64.tar.gz")),
        ("vulkan", "linux", "arm64") => Some(format!("llama-{version}-bin-ubuntu-vulkan-arm64.tar.gz")),
        ("vulkan", "darwin", "arm64") => Some(format!("llama-{version}-bin-macos-vulkan-arm64.tar.gz")),
        ("vulkan", "darwin", "x64") => Some(format!("llama-{version}-bin-macos-vulkan-x64.tar.gz")),
        ("rocm", "linux", "x64") => Some(format!("llama-{version}-bin-ubuntu-rocm-10.0-x64.tar.gz")),
        ("rocm", "linux", "arm64") => Some(format!("llama-{version}-bin-ubuntu-rocm-10.0-arm64.tar.gz")),
        _ => None,
    }
}

fn plugin_file(backend: &str) -> &'static str {
    match backend {
        "vulkan" => "libggml-vulkan.so",
        "rocm" => "libggml-hip.so",
        _ => "",
    }
}

async fn fetch_json(url: &str) -> Result<Value, String> {
    let client = reqwest::Client::new();
    let res = client
        .get(url)
        .header("User-Agent", "pi-harness-fetch-llama-cpp")
        .header("Accept", "application/vnd.github+json")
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

async fn fetch_bytes(url: &str) -> Result<Vec<u8>, String> {
    let client = reqwest::Client::new();
    let res = client
        .get(url)
        .header("User-Agent", "pi-harness-fetch-llama-cpp")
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

fn normalize_digest(asset: &Value) -> Option<String> {
    let raw = asset.get("digest").and_then(|v| v.as_str())?;
    let hex = raw.replace("sha256:", "").to_lowercase();
    if hex.len() == 64 && hex.chars().all(|c| c.is_ascii_hexdigit()) {
        Some(hex)
    } else {
        None
    }
}

fn read_stamp(dir: &Path) -> Option<String> {
    let path = dir.join(".stamp");
    std::fs::read_to_string(path).ok().map(|s| s.trim().to_string())
}

fn write_stamp(dir: &Path, value: &str) {
    let path = dir.join(".stamp");
    let _ = std::fs::write(path, format!("{value}\n"));
}

fn sha256_hex(bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    format!("{:x}", hasher.finalize())
}

#[cfg(unix)]
fn make_executable(path: &Path) -> Result<(), String> {
    use std::os::unix::fs::PermissionsExt;
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o755))
        .map_err(|e| e.to_string())
}

#[cfg(not(unix))]
fn make_executable(_path: &Path) -> Result<(), String> {
    Ok(())
}

#[cfg(unix)]
fn free_space_mb(path: &Path) -> Option<f64> {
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
fn free_space_mb(_path: &Path) -> Option<f64> {
    None
}
