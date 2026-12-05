//! QA de M2 (`docs/plan-catalogo-mlx.md` §11): instalar el runtime de MLX **desde cero**
//! en un data dir limpio.
//!
//! `cargo run --example mlx_install_check` desde `src-tauri/`.
//!
//! Criterios de aceptación:
//! 1. Con consentimiento y `HOME` temporal limpio: `uv` descargado y verificado por SHA-256,
//!    venv creado, `import mlx_lm, mlx.core` OK, entry point `mlx_lm.server` OK,
//!    `runtime.json` escrito y `runtime_status().state == "listo"`.
//! 2. La segunda llamada responde `skipped: true` (un runtime bueno no se reinstala).
//! 3. Sin consentimiento se rechaza antes de tocar nada.
//!
//! El data dir cuelga de `HOME`, así que la prueba no toca el del usuario. Los cachés de `uv`
//! (paquetes) y de Python se reutilizan si ya existen en la máquina, para no volver a bajar
//! cientos de MB; el venv, `bin/uv` y `runtime.json` se construyen de cero. Se imprime qué se
//! reutiliza.
//!
//! Solo corre en macOS/Apple Silicon (`install_blocked` rechaza otra plataforma, §5).

use pi_harness_lib::{mlx, mlx_install};
use serde_json::Value;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::Instant;

fn print_step(p: &Value) {
    println!(
        "  {step} · {status} · {message}",
        step = p["step"].as_str().unwrap_or("?"),
        status = p["status"].as_str().unwrap_or("?"),
        message = p["message"].as_str().unwrap_or("")
    );
}

fn fail(msg: &str) -> ! {
    eprintln!("FALLO: {msg}");
    std::process::exit(1);
}

/// Caché compartido que la prueba puede reutilizar sin perder la aceptación.
fn reuse(real_home: &Path, rel: &str, label: &str, var: &str) {
    if std::env::var("QA_KEEP_CACHES").is_ok_and(|v| v == "0") {
        println!("[qa] {label}: no se reutiliza (QA_KEEP_CACHES=0) → se descargará");
        return;
    }
    let path = real_home.join(rel);
    if path.is_dir() {
        std::env::set_var(var, &path);
        println!("[qa] {label}: reutilizado {p}", p = path.display());
    } else {
        println!("[qa] {label}: no existe, se descargará");
    }
}

#[tokio::main(flavor = "current_thread")]
async fn main() {
    let (os, arch) = mlx::current_platform();
    if let Some(reason) = mlx_install::install_blocked(&os, &arch) {
        println!("[mlx] {reason} · el ejemplo solo corre en macOS/Apple Silicon");
        return;
    }

    let real_home = mlx::home_dir();
    let work = match std::env::var("QA_WORK_DIR") {
        Ok(v) if !v.trim().is_empty() => PathBuf::from(v),
        _ => std::env::temp_dir().join(format!(
            "pi-harness-mlx-install-check-{pid}",
            pid = std::process::id()
        )),
    };
    fs::create_dir_all(&work).expect("temp dir");

    // El data dir de MLX cuelga de HOME: así la prueba corre en un directorio limpio.
    std::env::set_var("HOME", &work);
    reuse(&real_home, ".cache/uv", "caché de uv", "UV_CACHE_DIR");
    reuse(
        &real_home,
        ".local/share/uv/python",
        "Python de uv",
        "UV_PYTHON_INSTALL_DIR",
    );

    println!(
        "\n— data dir limpio: {data}",
        data = mlx::data_dir().display()
    );

    // 3. Sin consentimiento: se rechaza antes de tocar nada.
    let denied = mlx_install::install_runtime(false, &print_step).await;
    match denied {
        Ok(v) => fail(&format!("sin consentimiento instaló: {v}")),
        Err(e) => println!("  (ok) sin consentimiento: {e}"),
    }

    // 1. Instalación desde cero.
    println!("\n— instalación desde cero —");
    let t0 = Instant::now();
    let first = match mlx_install::install_runtime(true, &print_step).await {
        Ok(v) => v,
        Err(e) => fail(&format!("instalación: {e}")),
    };
    println!("  ({elapsed:.1} s)", elapsed = t0.elapsed().as_secs_f64());

    if first["skipped"].as_bool().unwrap_or(true) {
        fail("la primera pasada no debería estar saltada");
    }
    if first["runtime"]["state"].as_str() != Some(mlx::S_LISTO) {
        fail(&format!(
            "runtime tras instalar: {got}",
            got = first["runtime"]["state"].as_str().unwrap_or("?")
        ));
    }
    if !mlx::runtime_json_path().is_file() {
        fail(&format!(
            "falta {path}",
            path = mlx::runtime_json_path().display()
        ));
    }
    if !mlx::uv_path().is_file() {
        fail(&format!("falta {uv}", uv = mlx::uv_path().display()));
    }

    // El sello guarda el digest del **tarball**, no del binario extraído.
    let tr = mlx_install::triple(&os, &arch);
    let digest = first["uvSha256"].as_str().unwrap_or_default();
    let want = mlx_install::uv_stamp(&tr, digest);
    match mlx::read_stamp(&mlx_install::bin_dir()) {
        Some(s) if s == want => println!("  (ok) sello de uv: {s}"),
        other => fail(&format!("sello de uv: {other:?}, se esperaba {want}")),
    }

    // 2. Segunda llamada: idempotente.
    println!("\n— segunda pasada (idempotente) —");
    let second = match mlx_install::install_runtime(true, &print_step).await {
        Ok(v) => v,
        Err(e) => fail(&format!("segunda pasada: {e}")),
    };
    if !second["skipped"].as_bool().unwrap_or(false) {
        fail("la segunda pasada debería responder skipped:true");
    }
    if second["runtime"]["state"].as_str() != Some(mlx::S_LISTO) {
        fail("la segunda pasada perdió el estado listo");
    }

    println!("\nRESUMEN");
    println!(
        "  uv {digest} · python {python} · mlx-lm {lm} · venv {size:.1} MB",
        digest = first["uvSha256"].as_str().unwrap_or("?"),
        python = first["python"].as_str().unwrap_or("?"),
        lm = first["installed"]["mlxLmVersion"].as_str().unwrap_or("?"),
        size = first["venvSizeMB"].as_f64().unwrap_or(0.0)
    );
    println!(
        "  runtime listo en {venv}",
        venv = mlx::venv_dir().display()
    );

    if std::env::var("QA_KEEP_DIR").is_ok() {
        println!("[qa] se conserva {work}", work = work.display());
    } else {
        let _ = fs::remove_dir_all(&work);
    }
}
