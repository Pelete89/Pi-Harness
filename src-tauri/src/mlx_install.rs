//! Cuarto motor (MLX), fase **M2**: instalar el runtime (`uv` + venv + `mlx-lm`).
//!
//! Reglas del plan (`docs/plan-catalogo-mlx.md` §5, §14, §17):
//! - la app instala `uv` y el venv **en el data dir**, con consentimiento (D2-A); el
//!   tamaño estimado se registra antes de instalar;
//! - `uv` va fijado a versión y a SHA-256 de la release de Astral. El digest fijado es el
//!   del **tarball** (medido en M0), así que se verifica el archive descargado y el sello
//!   `.stamp` guarda ese digest;
//! - Python ≥ 3.11 siempre: el 3.9 del sistema se rechaza;
//! - un venv sin `runtime.json` nunca se da por bueno. Si `uv pip install` falla a medias,
//!   el venv se borra y se reintenta **una** vez;
//! - subir `mlx-lm` no se hace en caliente: es un cambio de código (las constantes de
//!   `mlx.rs`);
//! - `reqwest` sigue las redirecciones: con `curl -O` sin `-L` los enlaces de la release de
//!   GitHub dejan 0 bytes (trampa medida en M0);
//! - en macOS no hay `setsid` ni `PR_SET_PDEATHSIG`: aquí no queda ningún proceso
//!   residente, solo se ejecutan `uv` y `python` y se espera a que terminen.

use serde_json::{json, Value};
use std::ffi::OsStr;
use std::fs;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Emitter};
use tokio::process::Command;
use tokio::time::{timeout, Duration};

use crate::mlx;

/// Espacio libre mínimo, además de lo que se va a bajar (§5.2).
pub const MIN_FREE_MB: f64 = 2048.0;
/// Medido en M0: el tarball de `uv` 0.13.9 pesa ~20 MB y el venv con `mlx` + `mlx-lm`
/// ocupa 381 MB.
pub const UV_ESTIMATE_MB: f64 = 22.0;
pub const VENV_ESTIMATE_MB: f64 = 385.0;

/// `uv` se guarda en `<data>/bin/uv` (§5.1, paso 2).
pub fn bin_dir() -> PathBuf {
    mlx::data_dir().join("bin")
}

pub fn triple(os: &str, arch: &str) -> String {
    let plat = match os {
        "macos" => "apple-darwin",
        "linux" => "unknown-linux-gnu",
        other => other,
    };
    format!("{arch}-{plat}")
}

pub fn uv_asset_name(os: &str, arch: &str) -> Option<String> {
    match os {
        // Medido contra la API de la release: los assets **no** llevan la versión en el nombre
        // (`uv-aarch64-apple-darwin.tar.gz`), así que el nombre es solo `uv-<triple>.tar.gz`.
        "macos" | "linux" => Some(format!("uv-{}.tar.gz", triple(os, arch))),
        _ => None,
    }
}

/// El SHA-256 fijado (`UV_SHA256`) es el del asset `aarch64-apple-darwin`, medido en M0.
/// Para otras arquitecturas hay que leer el `digest` del asset de la release.
pub fn pinned_uv_digest(triple: &str) -> Option<&str> {
    if triple == "aarch64-apple-darwin" {
        Some(mlx::UV_SHA256)
    } else {
        None
    }
}

/// MLX solo funciona en Apple Silicon: fuera de ahí el runtime no se instala.
pub fn install_blocked(os: &str, arch: &str) -> Option<String> {
    if os != "macos" {
        return Some(format!(
            "MLX requiere macOS · esta máquina es {os} (motor no aplicable)"
        ));
    }
    if arch != "aarch64" {
        return Some(format!(
            "MLX requiere Apple Silicon (aarch64) · esta máquina es {arch} (motor no aplicable)"
        ));
    }
    None
}

pub fn uv_stamp(triple: &str, digest: &str) -> String {
    format!("uv {} {triple} {digest}", mlx::UV_VERSION)
}

async fn run<A, S>(
    program: &Path,
    args: A,
    label: &str,
    timeout_secs: u64,
) -> Result<String, String>
where
    A: IntoIterator<Item = S>,
    S: AsRef<OsStr>,
{
    let out = timeout(
        Duration::from_secs(timeout_secs),
        Command::new(program).args(args).output(),
    )
    .await
    .map_err(|_| format!("{label}: supera el tope de {timeout_secs} s"))?
    .map_err(|e| format!("{label}: {e}"))?;

    let stdout = String::from_utf8_lossy(&out.stdout).trim().to_string();
    let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
    if !out.status.success() {
        let code = out.status.code().unwrap_or(-1);
        let detail = if stderr.is_empty() { stdout } else { stderr };
        return Err(format!("{label} (código {code}): {detail}"));
    }
    if stdout.is_empty() {
        Ok(stderr)
    } else {
        Ok(stdout)
    }
}

async fn python_version(program: &Path, label: &str) -> Result<String, String> {
    let out = run(program, ["--version"], label, 60).await?;
    mlx::python_version_from_output(&out)
        .ok_or_else(|| format!("{label}: no se pudo leer la versión de «{out}»"))
}

/// Paso 2 de §5.1: `uv` fijado por versión y SHA-256. Devuelve `(se_descargó, digest)`.
async fn ensure_uv(rep: &mut mlx::ProgressReporter<'_>) -> Result<(bool, String), String> {
    let (os, arch) = mlx::current_platform();
    let tr = triple(&os, &arch);
    let bin = bin_dir();
    let uv = mlx::uv_path();
    let pinned = pinned_uv_digest(&tr);

    // Una sola guarda (`filter`) en vez de `is_some()` + `unwrap()` dos veces.
    if let Some(pinned) = pinned.filter(|_| uv.is_file()) {
        let want = uv_stamp(&tr, pinned);
        if mlx::read_stamp(&bin).as_deref() == Some(want.as_str()) {
            let msg = format!("uv {} ya instalado (el sello coincide)", mlx::UV_VERSION);
            rep.report(
                "uv",
                "skip",
                &msg,
                Some(json!({ "path": uv.display().to_string(), "skipped": true })),
            );
            return Ok((false, pinned.to_string()));
        }
    }

    let asset_name = match uv_asset_name(&os, &arch) {
        Some(name) => name,
        None => return Err(rep.error("uv", &format!("no hay asset de uv para {os}/{arch}"))),
    };
    let msg = format!("descargando {asset_name} (~{UV_ESTIMATE_MB:.0} MB)");
    rep.report(
        "uv",
        "start",
        &msg,
        Some(json!({ "asset": asset_name, "estimateMB": UV_ESTIMATE_MB })),
    );

    let url = format!(
        "https://api.github.com/repos/astral-sh/uv/releases/tags/{}",
        mlx::UV_VERSION
    );
    let release = mlx::fetch_json(&url).await?;
    let assets = match release.get("assets").and_then(|a| a.as_array()) {
        Some(list) => list,
        None => return Err(rep.error("uv", "la release de uv no trae assets")),
    };
    let asset = match assets
        .iter()
        .find(|a| a.get("name").and_then(|v| v.as_str()) == Some(asset_name.as_str()))
    {
        Some(a) => a,
        None => {
            let msg = format!("{asset_name} no aparece en la release {}", mlx::UV_VERSION);
            return Err(rep.error("uv", &msg));
        }
    };

    let download_url = match asset.get("browser_download_url").and_then(|v| v.as_str()) {
        Some(u) => u.to_string(),
        None => {
            let msg = format!("{asset_name} no tiene URL de descarga");
            return Err(rep.error("uv", &msg));
        }
    };

    let bytes = mlx::fetch_bytes(&download_url).await?;
    let got = mlx::sha256_hex(&bytes);

    // El digest fijado manda; si no hay digest fijado para esta arquitectura se usa el de
    // la release, y si la release tampoco lo publica se registra sin verificar.
    let expected = match pinned {
        Some(hex) => Some(hex.to_string()),
        None => mlx::normalize_digest(asset.get("digest").and_then(|v| v.as_str()).unwrap_or("")),
    };
    if let Some(hex) = &expected {
        if &got != hex {
            let msg =
                format!("SHA-256 no coincide para {asset_name}: esperado {hex}, obtenido {got}");
            return Err(rep.error("uv", &msg));
        }
    }
    let recorded = expected.unwrap_or_else(|| got.clone());

    // El tarball trae `uv-<triple>/uv`; con `--strip-components=1` queda `bin/uv`.
    let work = std::env::temp_dir().join(format!("pi-mlx-{}", std::process::id()));
    fs::create_dir_all(&work).map_err(|e| format!("no se pudo crear {}: {e}", work.display()))?;
    let archive = work.join(&asset_name);
    fs::write(&archive, &bytes)
        .map_err(|e| format!("no se pudo escribir {}: {e}", archive.display()))?;

    let tar_args = [
        "-xzf".to_string(),
        archive.display().to_string(),
        "-C".to_string(),
        bin.display().to_string(),
        "--strip-components=1".to_string(),
    ];
    run(Path::new("tar"), tar_args, "tar", 180).await?;
    let _ = fs::remove_dir_all(&work);

    if !uv.is_file() {
        let msg = format!("el tarball no contiene {}", uv.display());
        return Err(rep.error("uv", &msg));
    }
    mlx::make_executable(&uv).ok();
    mlx::write_stamp(&bin, &uv_stamp(&tr, &recorded));

    let msg = format!("uv descargado y verificado ({got})", got = got);
    rep.report(
        "uv",
        "ok",
        &msg,
        Some(json!({
            "path": uv.display().to_string(),
            "sha256": got,
            "verified": true,
        })),
    );

    Ok((true, recorded))
}

/// Paso 1 de §5.1 (detección): primero el Python del venv; si no, `uv python find 3.12`.
/// El 3.9 del sistema nunca se usa.
async fn resolve_python(rep: &mut mlx::ProgressReporter<'_>, uv: &Path) -> Result<PathBuf, String> {
    let venv = mlx::venv_dir();
    let venv_python = venv.join("bin").join("python");

    if venv_python.is_file() {
        match python_version(&venv_python, "python del venv").await {
            Ok(v) => {
                if mlx::python_at_least(&v, mlx::PYTHON_MIN) {
                    let msg = format!("python del venv: {v}");
                    rep.report(
                        "python",
                        "ok",
                        &msg,
                        Some(json!({
                            "path": venv_python.display().to_string(),
                            "version": v,
                            "fromVenv": true,
                        })),
                    );
                    return Ok(venv_python);
                }
                let msg = format!(
                    "python del venv es {v} y se rechaza: hace falta ≥ {}.{} (el 3.9 del sistema no se usa)",
                    mlx::PYTHON_MIN.0,
                    mlx::PYTHON_MIN.1
                );
                return Err(rep.error("python", &msg));
            }
            Err(e) => rep.report("python", "warn", &e, None),
        }
    }

    if !uv.is_file() {
        return Err(rep.error("python", "no hay uv: no se puede localizar Python"));
    }

    let find_args = ["python", "find", "--no-project", mlx::PYTHON_TARGET];
    let mut found = run(uv, find_args, "uv python find", 180).await.ok();

    if found.is_none() {
        rep.report(
            "python",
            "start",
            &format!(
                "Python {target} no está: lo instala uv",
                target = mlx::PYTHON_TARGET
            ),
            None,
        );
        run(
            uv,
            ["python", "install", mlx::PYTHON_TARGET],
            "uv python install",
            900,
        )
        .await?;
        found = run(uv, find_args, "uv python find", 180).await.ok();
    }

    let path = match found {
        Some(p) => p,
        None => {
            let msg = format!(
                "no se encontró Python ≥ {}.{} (ni en el venv ni con `uv python find`)",
                mlx::PYTHON_MIN.0,
                mlx::PYTHON_MIN.1
            );
            return Err(rep.error("python", &msg));
        }
    };

    let p = PathBuf::from(&path);
    let v = python_version(&p, "python de uv").await?;
    if !mlx::python_at_least(&v, mlx::PYTHON_MIN) {
        let msg = format!("python encontrado: {v} · se rechaza (hace falta ≥ 3.11)");
        return Err(rep.error("python", &msg));
    }

    let msg = format!("python {v} ({path})", path = path);
    rep.report(
        "python",
        "ok",
        &msg,
        Some(json!({ "path": path, "version": v, "fromVenv": false })),
    );
    Ok(p)
}

/// Paso 3 de §5.1: `uv venv --python 3.12 <ruta>`.
async fn create_venv(
    rep: &mut mlx::ProgressReporter<'_>,
    uv: &Path,
    python: &Path,
) -> Result<(), String> {
    let venv = mlx::venv_dir();
    let args = [
        "venv".to_string(),
        "--python".to_string(),
        python.to_string_lossy().to_string(),
        venv.display().to_string(),
    ];
    run(uv, args, "uv venv", 300).await?;
    rep.report(
        "venv",
        "ok",
        &format!("venv creado en {}", venv.display()),
        Some(json!({ "venvPath": venv.display().to_string() })),
    );
    Ok(())
}

/// Paso 4 de §5.1: `uv pip install` con las versiones exactas. Si falla, el venv se
/// borra y se reintenta **una** vez (§5.2).
async fn pip_install(
    rep: &mut mlx::ProgressReporter<'_>,
    uv: &Path,
    python: &Path,
) -> Result<(), String> {
    let venv = mlx::venv_dir();
    let venv_python = venv.join("bin").join("python");
    let lm_spec = format!("mlx-lm=={}", mlx::MLX_LM_VERSION);
    let mx_spec = format!("mlx=={}", mlx::MLX_VERSION);

    for attempt in 1..=2 {
        let msg = format!("instalando {lm_spec} y {mx_spec} (intento {attempt})");
        rep.report("pip", "start", &msg, Some(json!({ "attempt": attempt })));

        let args = [
            "pip".to_string(),
            "install".to_string(),
            "--python".to_string(),
            venv_python.display().to_string(),
            lm_spec.clone(),
            mx_spec.clone(),
        ];
        match run(uv, args, "uv pip install", 1200).await {
            Ok(out) => {
                let msg = if out.is_empty() {
                    "dependencias instaladas".to_string()
                } else {
                    out
                };
                rep.report("pip", "ok", &msg, Some(json!({ "attempt": attempt })));
                return Ok(());
            }
            Err(e) => {
                rep.report("pip", "error", &e, Some(json!({ "attempt": attempt })));
                if attempt == 2 {
                    return Err(e);
                }
                // Trampa de §5.2: un venv a medias se borra y se reintenta; nunca se da por
                // bueno un venv sin `runtime.json`.
                fs::remove_dir_all(&venv)
                    .map_err(|e2| format!("no se pudo borrar {}: {e2}", venv.display()))?;
                rep.report(
                    "pip",
                    "retry",
                    &format!("venv borrado: {}", venv.display()),
                    None,
                );
                create_venv(rep, uv, python).await?;
            }
        }
    }
    Ok(())
}

/// Paso 5 de §5.1: `import mlx_lm, mlx.core` y `mlx_lm.server --help` con código 0.
async fn verify_runtime(rep: &mut mlx::ProgressReporter<'_>) -> Result<(String, String), String> {
    let venv = mlx::venv_dir();
    let venv_python = venv.join("bin").join("python");
    let entry = venv.join("bin").join("mlx_lm.server");

    if !entry.is_file() {
        let msg = format!("falta el entry point {}", entry.display());
        return Err(rep.error("verify", &msg));
    }

    let code = "import mlx_lm, mlx.core, importlib.metadata as md; print(mlx_lm.__version__, md.version('mlx'))";
    let out = run(&venv_python, ["-c", code], "verificación de import", 240).await?;
    let parts: Vec<String> = out.split_whitespace().map(|s| s.to_string()).collect();
    let lm = parts.first().cloned().unwrap_or_default();
    let mx = parts.get(1).cloned().unwrap_or_default();

    if lm != mlx::MLX_LM_VERSION || mx != mlx::MLX_VERSION {
        let msg = format!(
            "versiones inesperadas: mlx-lm {lm} / mlx {mx} · se esperaba {want} / {want2}",
            want = mlx::MLX_LM_VERSION,
            want2 = mlx::MLX_VERSION
        );
        return Err(rep.error("verify", &msg));
    }

    run(&entry, ["--help"], "mlx_lm.server --help", 240).await?;
    let msg = format!("mlx-lm {lm} · mlx {mx} · entry point OK");
    rep.report(
        "verify",
        "ok",
        &msg,
        Some(json!({
            "mlxLmVersion": lm,
            "mlxVersion": mx,
            "entryPoint": entry.display().to_string(),
        })),
    );
    Ok((lm, mx))
}

/// Paso 6 de §5.1: escribir `runtime.json` (versión, fecha y SHA-256 de `uv`).
pub fn write_runtime_json(
    rep: &mut mlx::ProgressReporter<'_>,
    info: &mlx::RuntimeInfo,
) -> Result<(), String> {
    let path = mlx::runtime_json_path();
    let text = serde_json::to_string_pretty(info)
        .map_err(|e| format!("no se pudo serializar runtime.json: {e}"))?;
    fs::write(&path, text).map_err(|e| format!("no se pudo escribir {}: {e}", path.display()))?;
    rep.report(
        "record",
        "ok",
        &format!("runtime.json escrito en {}", path.display()),
        Some(json!({ "runtimeJsonPath": path.display().to_string() })),
    );
    Ok(())
}

pub async fn install_runtime(consent: bool, progress: mlx::Progress<'_>) -> Result<Value, String> {
    let mut rep = mlx::ProgressReporter::new("runtime", progress);

    if !consent {
        return Err(rep.error(
            "consent",
            "instalar el runtime de MLX requiere consentimiento",
        ));
    }

    let (os, arch) = mlx::current_platform();
    if let Some(reason) = install_blocked(&os, &arch) {
        return Err(rep.error("plataforma", &reason));
    }

    let data = mlx::data_dir();
    let bin = bin_dir();
    fs::create_dir_all(&bin).map_err(|e| format!("no se pudo crear {}: {e}", bin.display()))?;

    let estimate_mb = UV_ESTIMATE_MB + VENV_ESTIMATE_MB;
    let free_mb = mlx::free_space_mb(&data);
    if let Some(free) = free_mb {
        if free < estimate_mb + MIN_FREE_MB {
            let msg = format!(
                "no hay espacio suficiente: se estiman {estimate_mb:.0} MB y hay {free:.1} MB libres"
            );
            return Err(rep.error("espacio", &msg));
        }
    }
    let msg = format!(
        "instalando runtime MLX (~{estimate_mb:.0} MB; {free:.1} MB libres)",
        free = free_mb.unwrap_or(0.0)
    );
    rep.report(
        "start",
        "start",
        &msg,
        Some(json!({
            "estimateMB": estimate_mb,
            "uvEstimateMB": UV_ESTIMATE_MB,
            "venvEstimateMB": VENV_ESTIMATE_MB,
            "freeMB": free_mb,
            "dataDir": data.display().to_string(),
        })),
    );

    // Idempotente: un runtime bueno no se reinstala (subir versión es cambio de código).
    let status = mlx::runtime_status(&data);
    if status.state == mlx::S_LISTO {
        let msg = format!(
            "runtime ya instalado ({})",
            status.reason.as_deref().unwrap_or("ok")
        );
        rep.report("runtime", "skip", &msg, Some(json!({ "skipped": true })));
        return Ok(json!({ "skipped": true, "runtime": status, "steps": rep.steps }));
    }

    let (downloaded, digest) = ensure_uv(&mut rep).await?;
    let uv = mlx::uv_path();
    let python = resolve_python(&mut rep, &uv).await?;

    let venv = mlx::venv_dir();
    let venv_python = venv.join("bin").join("python");
    if venv_python.is_file() {
        rep.report(
            "venv",
            "skip",
            &format!("venv existente: {}", venv.display()),
            None,
        );
    } else {
        create_venv(&mut rep, &uv, &python).await?;
    }

    pip_install(&mut rep, &uv, &python).await?;
    let (lm, mx) = verify_runtime(&mut rep).await?;

    let final_python = python_version(&venv_python, "python final")
        .await
        .unwrap_or_default();
    let venv_size = mlx::dir_size_mb(&venv).unwrap_or(0.0);

    let info = mlx::RuntimeInfo {
        uv_version: mlx::UV_VERSION.to_string(),
        uv_sha256: digest.clone(),
        python: final_python.clone(),
        mlx_lm_version: lm.clone(),
        mlx_version: mx.clone(),
        venv_path: venv.display().to_string(),
        installed_at: mlx::iso_utc_now(),
        venv_size_mb: venv_size,
        verified: true,
    };
    write_runtime_json(&mut rep, &info)?;

    eprintln!(
        "[mlx] runtime instalado: python {final_python} · mlx-lm {lm} · venv {:.1} MB",
        venv_size
    );

    Ok(json!({
        "skipped": false,
        "uvDownloaded": downloaded,
        "uvSha256": digest,
        "uvPath": uv.display().to_string(),
        "python": final_python,
        "pythonPath": python.display().to_string(),
        "venvPath": venv.display().to_string(),
        "venvSizeMB": venv_size,
        "estimateMB": estimate_mb,
        "freeMB": free_mb,
        "installed": info,
        "runtime": mlx::runtime_status(&data),
        "steps": rep.steps,
    }))
}

/// `mlx_remove_runtime(consent)`: borra el venv y `runtime.json` **solo con
/// confirmación** (el patrón de D-L33). `uv` se conserva para no volver a descargarlo y
/// la caché de Hugging Face no se toca (es compartida, D3-A).
#[tauri::command]
pub async fn mlx_remove_runtime(consent: bool) -> Result<Value, String> {
    if !consent {
        return Err("borrar el runtime de MLX requiere confirmación".to_string());
    }

    let data = mlx::data_dir();
    let venv = mlx::venv_dir();
    if !data.exists() {
        return Ok(json!({
            "removed": false,
            "reason": format!("no hay data dir en {}", data.display()),
            "keptUv": false,
        }));
    }

    // Confinamiento: solo se borra lo que cuelga del data dir de MLX.
    let root = data
        .canonicalize()
        .map_err(|e| format!("no se pudo resolver {}: {e}", data.display()))?;

    if venv.exists() {
        let real = venv
            .canonicalize()
            .map_err(|e| format!("no se pudo resolver {}: {e}", venv.display()))?;
        if !real.starts_with(&root) {
            return Err(format!(
                "ruta de venv fuera del data dir: {}",
                real.display()
            ));
        }
        let freed = mlx::dir_size_mb(&real).unwrap_or(0.0);
        fs::remove_dir_all(&real)
            .map_err(|e| format!("no se pudo borrar {}: {e}", real.display()))?;
        let removed_json = fs::remove_file(mlx::runtime_json_path()).is_ok();
        eprintln!("[mlx] runtime borrado de {}", real.display());
        return Ok(json!({
            "removed": true,
            "venv": real.display().to_string(),
            "runtimeJson": removed_json,
            "freedMB": freed,
            "keptUv": mlx::uv_path().exists(),
        }));
    }

    Ok(json!({
        "removed": false,
        "reason": format!("no hay venv en {}", venv.display()),
        "keptUv": mlx::uv_path().exists(),
    }))
}

#[tauri::command]
pub async fn mlx_install_runtime(app: AppHandle, consent: bool) -> Result<Value, String> {
    install_runtime(consent, &|p: &Value| {
        let _ = app.emit("mlx://progress", p);
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn noop(_p: &Value) {}

    fn quiet() -> mlx::Progress<'static> {
        &noop
    }

    #[tokio::test]
    async fn instalar_exige_consentimiento() {
        let err = install_runtime(false, quiet()).await.unwrap_err();
        assert!(err.contains("consentimiento"), "{err}");
    }

    #[tokio::test]
    async fn solo_se_instala_en_macos_arm64() {
        assert_eq!(install_blocked("macos", "aarch64"), None);
        let linux = install_blocked("linux", "aarch64").expect("bloqueado");
        assert!(linux.contains("macOS"), "{linux}");
        let intel = install_blocked("macos", "x86_64").expect("bloqueado");
        assert!(intel.contains("aarch64"), "{intel}");
    }

    #[tokio::test]
    async fn el_rechazo_de_consentimiento_deja_paso_de_progreso() {
        // `Progress` exige `Fn`: mutabilidad interior, no `Vec` mutable capturado.
        let emitted: std::sync::Mutex<Vec<Value>> = std::sync::Mutex::new(Vec::new());
        {
            let sink = |p: &Value| emitted.lock().unwrap().push(p.clone());
            let progress: mlx::Progress<'_> = &sink;
            let err = install_runtime(false, progress).await.unwrap_err();
            assert!(err.contains("consentimiento"), "{err}");
        }
        let emitted = emitted.lock().unwrap();
        assert_eq!(emitted.len(), 1, "el rechazo se registra como paso");
        assert_eq!(emitted[0]["phase"], "runtime");
        assert_eq!(emitted[0]["step"], "consent");
        assert_eq!(emitted[0]["status"], "error");
    }

    #[test]
    fn asset_de_uv_por_plataforma_y_arquitectura() {
        // Los nombres de asset de la release no llevan la versión (medido 2026-11-21).
        assert_eq!(
            uv_asset_name("macos", "aarch64"),
            Some("uv-aarch64-apple-darwin.tar.gz".to_string())
        );
        assert_eq!(
            uv_asset_name("linux", "x86_64"),
            Some("uv-x86_64-unknown-linux-gnu.tar.gz".to_string())
        );
        assert_eq!(uv_asset_name("windows", "x86_64"), None);
        assert_eq!(triple("macos", "aarch64"), "aarch64-apple-darwin");
    }

    #[test]
    fn digest_fijado_solo_para_el_triple_medido_en_m0() {
        assert_eq!(
            pinned_uv_digest("aarch64-apple-darwin"),
            Some(mlx::UV_SHA256)
        );
        assert_eq!(pinned_uv_digest("x86_64-apple-darwin"), None);
        // El sello guarda el triple y el digest del tarball, como en `llama_download.rs`.
        let hex = "a".repeat(64);
        assert_eq!(
            uv_stamp("aarch64-apple-darwin", &hex),
            format!("uv {} aarch64-apple-darwin {hex}", mlx::UV_VERSION)
        );
    }

    #[test]
    fn venv_a_medias_es_falta_runtime_y_con_record_es_listo() {
        // §5.2: nunca se da por bueno un venv sin `runtime.json`.
        let dir = std::env::temp_dir().join(format!("mlx-m2-venv-{}", std::process::id()));
        fs::create_dir_all(dir.join("venv/bin")).expect("venv");
        let status = mlx::runtime_status(&dir);
        assert_eq!(status.state, mlx::S_FALTA_RUNTIME, "{status:?}");

        let info = mlx::RuntimeInfo {
            uv_version: mlx::UV_VERSION.to_string(),
            uv_sha256: mlx::UV_SHA256.to_string(),
            python: "3.12.16".to_string(),
            mlx_lm_version: mlx::MLX_LM_VERSION.to_string(),
            mlx_version: mlx::MLX_VERSION.to_string(),
            venv_path: dir.join("venv").display().to_string(),
            installed_at: mlx::iso_utc_now(),
            venv_size_mb: 1.0,
            verified: true,
        };
        fs::write(
            dir.join("runtime.json"),
            serde_json::to_string(&info).unwrap(),
        )
        .expect("json");
        fs::write(dir.join("venv/bin/mlx_lm.server"), "#!/bin/sh\n").expect("entry point");

        let status = mlx::runtime_status(&dir);
        assert_eq!(status.state, mlx::S_LISTO, "{status:?}");
        assert_eq!(status.installed.as_ref().unwrap().python, "3.12.16");
        assert_eq!(
            status.installed.as_ref().unwrap().uv_sha256,
            mlx::UV_SHA256.to_string()
        );

        let _ = fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn borrar_el_runtime_exige_confirmacion() {
        let err = mlx_remove_runtime(false).await.unwrap_err();
        assert!(err.contains("confirmación"), "{err}");
    }
}
