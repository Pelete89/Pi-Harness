//! QA de M3 (`docs/plan-catalogo-mlx.md` §11): proceso `mlx_lm.server` con handshake por
//! sondeo, parada por grupo y barrido de huérfanos.
//!
//! `cargo run --example mlx_process_check` desde `src-tauri/`.
//!
//! Criterios de aceptación (§11 M3):
//! 1. Arrancar el server real, medir el handshake (primer 200 de `/v1/models`), comprobar
//!    `url`, `port`, `pid`, `modelId` y el `mlx.pid` en el data dir.
//! 2. Con el server vivo, `pgrep` filtrado por **nuestro venv** da **1**.
//! 3. Simular la recompilación de `tauri dev`: llamar `reap_stale_server` con el server
//!    vivo → `pgrep` da **0** (el barrido mata el grupo). Nunca se mata un proceso ajeno:
//!    `is_our_server_cmdline` exige que el cmdline mencione `mlx_lm.server` **y** nuestro venv.
//!
//! El data dir cuelga de `HOME`, así que se usa un `HOME` temporal: la prueba instala el
//! runtime de cero pero no toca el del usuario. Los cachés de `uv`/Python se reutilizan, y
//! la caché de Hugging Face se señala con `HF_HUB_CACHE` para que el modelo esté `en_cache`
//! sin volver a descargar 3,3 GB. Se imprime qué se reutiliza.
//!
//! Solo corre en macOS/Apple Silicon (la entrada del catálogo exige `aarch64` y el runtime
//! se instala solo ahí).

use pi_harness_lib::{mlx, mlx_install, mlx_process};
use serde_json::Value;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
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

/// Número de procesos cuyo cmdline contiene `needle` (equivalente a `pgrep -f`, pero
/// filtrado por nuestro venv, para no contar servers de otros perfiles).
fn count_matching(needle: &str) -> usize {
    let out = match Command::new("pgrep").args(["-f", needle]).output() {
        Ok(o) if o.status.success() => o,
        _ => return 0,
    };
    String::from_utf8_lossy(&out.stdout)
        .lines()
        .filter(|l| !l.trim().is_empty())
        .count()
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
            "pi-harness-mlx-process-check-{pid}",
            pid = std::process::id()
        )),
    };
    fs::create_dir_all(&work).expect("temp dir");

    // El data dir de MLX cuelga de HOME: la prueba corre en un directorio limpio.
    std::env::set_var("HOME", &work);
    reuse(&real_home, ".cache/uv", "caché de uv", "UV_CACHE_DIR");
    reuse(
        &real_home,
        ".local/share/uv/python",
        "Python de uv",
        "UV_PYTHON_INSTALL_DIR",
    );
    // La caché de HF se señala al banco real para que el modelo esté `en_cache` sin
    // volver a descargarlo (D3-A: la caché es compartida, no la borramos).
    let cache = real_home.join(".cache/huggingface/hub");
    if cache.is_dir() {
        std::env::set_var("HF_HUB_CACHE", &cache);
        println!("[qa] caché de HF: señalada {p}", p = cache.display());
    } else {
        println!("[qa] caché de HF: no existe en {p}", p = cache.display());
    }

    println!(
        "\n— data dir limpio: {data}",
        data = mlx::data_dir().display()
    );

    // Pre-requisito: runtime instalado (entry point `mlx_lm.server` y guardas de arranque).
    println!("\n— instalación del runtime (reutiliza cachés) —");
    let installed = match mlx_install::install_runtime(true, &print_step).await {
        Ok(v) => v,
        Err(e) => fail(&format!("instalación: {e}")),
    };
    if installed["runtime"]["state"].as_str() != Some(mlx::S_LISTO) {
        fail("el runtime no quedó listo");
    }

    let model_id = "qwen3.5-4b-optiq-4bit";
    let venv_display = mlx::venv_dir().display().to_string();

    // Asegurar que el modelo está en caché (guarda de start_server).
    let entries = mlx::load_catalog().expect("catálogo");
    let entry = mlx_download_find(&entries, model_id);
    let verified = mlx::load_verified();
    let model = mlx::model_status(entry, &mlx::hf_cache_dir(), &verified);
    if model.state != mlx::S_EN_CACHE && model.state != mlx::S_LISTO {
        fail(&format!(
            "el modelo {model_id} no está en caché ({state}); ejecuta antes `cargo run --example mlx_download_check`",
            state = model.state
        ));
    }

    // 1. Arrancar el server real y medir el handshake.
    println!("\n— arranque con handshake por sondeo —");
    let state = mlx_process::MlxState::new();
    let slot = state.0.clone();
    let t0 = Instant::now();
    let started = match mlx_process::start_server(None, &slot, model_id, &print_step).await {
        Ok(v) => v,
        Err(e) => fail(&format!("arranque: {e}")),
    };
    println!(
        "  (primer 200 en {elapsed:.2} s · total {total:.2} s)",
        elapsed = started["handshakeMs"].as_f64().unwrap_or(0.0) / 1000.0,
        total = t0.elapsed().as_secs_f64()
    );

    let want_url = format!("http://127.0.0.1:{}", started["port"].as_u64().unwrap_or(0));
    if started["url"].as_str() != Some(want_url.as_str()) {
        fail(&format!("url inesperada: {started}"));
    }
    if started["modelId"].as_str() != Some(model_id) {
        fail(&format!("modelId inesperado: {started}"));
    }
    let pid = started["pid"].as_i64().unwrap_or(0) as i32;
    if pid <= 1 {
        fail(&format!("pid inválido: {started}"));
    }
    if !mlx_process::pid_file_path().is_file() {
        fail(&format!(
            "falta {p}",
            p = mlx_process::pid_file_path().display()
        ));
    }

    // 2. Con el server vivo, solo hay UN `mlx_lm.server` de nuestro venv.
    println!("\n— procesos vivos —");
    let count = count_matching(&venv_display);
    if count != 1 {
        fail(&format!(
            "pgrep filtrado por nuestro venv: {count}, se esperaba 1"
        ));
    }
    println!("  (ok) 1 server de {venv}", venv = venv_display);

    // 3. Simular la recompilación de `tauri dev`: `reap_stale_server` con el server vivo.
    println!("\n— barrido del huérfano (simula recompilar) —");
    let mut rep = mlx::ProgressReporter::new("process", &print_step);
    let killed = mlx_process::reap_stale_server(&mut rep).await;
    if !killed {
        fail("el barrido no mató nuestro server");
    }
    // `stop` limpia el estado del slot y el pidfile.
    mlx_process::stop(&slot, "qa").await;
    tokio::time::sleep(std::time::Duration::from_millis(500)).await;
    let after = count_matching(&venv_display);
    if after != 0 {
        fail(&format!("tras el barrido quedan {after} servers"));
    }
    println!("  (ok) 0 servers tras el barrido");

    println!("\nRESUMEN");
    println!(
        "  handshake {handshake} ms · {attempts} sondeo(s) · pid {pid} · puerto {port} · modelo {model_id}",
        handshake = started["handshakeMs"].as_f64().unwrap_or(0.0).round(),
        attempts = started["handshakeAttempts"].as_u64().unwrap_or(0),
        pid = pid,
        port = started["port"].as_u64().unwrap_or(0)
    );

    if std::env::var("QA_KEEP_DIR").is_ok() {
        println!("[qa] se conserva {work}", work = work.display());
    } else {
        let _ = fs::remove_dir_all(&work);
    }
}

/// Busca la entrada del catálogo sin traer `mlx_download` explícitamente.
fn mlx_download_find<'a>(entries: &'a [mlx::MlxEntry], model_id: &str) -> &'a mlx::MlxEntry {
    entries
        .iter()
        .find(|e| e.id == model_id || e.repo == model_id)
        .expect("entrada del catálogo")
}
