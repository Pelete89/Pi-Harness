//! QA de M2 (`docs/plan-catalogo-mlx.md` §11 y §17): descarga ficha a ficha con verificación
//! por SHA-256, en una caché HF vacía.
//!
//! `cargo run --example mlx_download_check` desde `src-tauri/`. Hace red (API de HF + CDN).
//!
//! Criterios de aceptación:
//! 1. En un `HF_HOME` limpio, la pasada parcial (`only`) descarga y verifica los ficheros
//!    seleccionados, y **no** escribe `verified.json` (una pasada parcial no puede afirmar que
//!    el modelo está completo).
//! 2. La segunda pasada con el mismo `only` no vuelve a bajar nada (`skip` / `verify`, 0 bytes).
//! 3. Una pasada completa contra la caché real (solo hasheo) sí registra `verified.json` y el
//!    estado pasa a `listo`.
//!
//! El registro (`verified.json`) se escribe en un `HOME` aislado para no tocar el del usuario;
//! la caché real solo se lee (y se escribe el `.stamp` propio, que es nuestro).

use pi_harness_lib::{mlx, mlx_download};
use serde_json::Value;
use std::fs;
use std::path::PathBuf;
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

/// La selección parcial de la prueba: los JSON pequeños + el LFS más ligero (`tokenizer.json`).
/// El `model.safetensors` queda fuera, y por eso no se puede registrar la verificación.
fn only_partial(entry: &mlx::MlxEntry) -> Vec<String> {
    let mut names: Vec<String> = entry
        .files
        .iter()
        .filter(|f| !f.optional)
        .filter(|f| f.size < 1_000_000)
        .map(|f| f.name.clone())
        .collect();
    names.push("tokenizer.json".to_string());
    names.sort();
    names
}

fn bytes_written(v: &Value) -> u64 {
    v["bytesWritten"].as_u64().unwrap_or(0)
}

fn downloads(v: &Value) -> usize {
    v["files"]
        .as_array()
        .map(|a| {
            a.iter()
                .filter(|f| f["action"].as_str() == Some("download"))
                .count()
        })
        .unwrap_or(0)
}

#[tokio::main(flavor = "current_thread")]
async fn main() {
    let entries = match mlx::load_catalog() {
        Ok(e) => e,
        Err(e) => fail(&format!("catálogo: {e}")),
    };
    let entry = match entries.first() {
        Some(e) => e,
        None => fail("el catálogo v1 está vacío"),
    };

    let real_cache = mlx::hf_cache_dir();
    let work = match std::env::var("QA_WORK_DIR") {
        Ok(v) if !v.trim().is_empty() => PathBuf::from(v),
        _ => std::env::temp_dir().join(format!(
            "pi-harness-mlx-download-check-{pid}",
            pid = std::process::id()
        )),
    };
    fs::create_dir_all(&work).expect("temp dir");

    // HOME aislado (registro) + HF_HOME limpio (caché vacía).
    std::env::set_var("HOME", &work);
    std::env::set_var("HF_HOME", work.join("hf"));

    let only = only_partial(entry);
    println!(
        "\n— 1. pasada parcial en caché vacía: {n} ficheros de {t} —",
        n = only.len(),
        t = entry.files.len()
    );

    let t0 = Instant::now();
    let first = match mlx_download::download_model(&entry.id, true, false, Some(&only), &print_step)
        .await
    {
        Ok(v) => v,
        Err(e) => fail(&format!("pasada parcial: {e}")),
    };
    println!(
        "  ({elapsed:.1} s · {b} bytes escritos)",
        elapsed = t0.elapsed().as_secs_f64(),
        b = bytes_written(&first)
    );

    if downloads(&first) == 0 || bytes_written(&first) == 0 {
        fail("la primera pasada no descargó nada");
    }
    if first["canRecord"].as_bool().unwrap_or(true) || first["verified"].as_bool().unwrap_or(true) {
        fail("una pasada parcial no debe poder registrar la verificación");
    }
    if mlx::verified_json_path().exists() {
        fail("verified.json escrito tras una pasada parcial");
    }
    println!("  (ok) con `only` no se escribe verified.json");

    let st1 = mlx::model_status(entry, &mlx::hf_cache_dir(), &mlx::load_verified());
    println!(
        "  estado de la caché parcial: {st} ({p}/{r}; {b} bytes)",
        st = st1.state,
        p = st1.files_present,
        r = st1.files_required,
        b = st1.bytes_cached
    );

    println!("\n— 2. segunda pasada con el mismo `only` —");
    let second = match mlx_download::download_model(
        &entry.id,
        true,
        false,
        Some(&only),
        &print_step,
    )
    .await
    {
        Ok(v) => v,
        Err(e) => fail(&format!("segunda pasada: {e}")),
    };
    if downloads(&second) != 0 || bytes_written(&second) != 0 {
        fail("la segunda pasada volvió a descargar algo");
    }
    println!("  (ok) no volvió a bajar nada (0 bytes escritos)");

    println!("\n— 3. pasada completa contra la caché real (solo hasheo) —");
    std::env::remove_var("HF_HOME");
    std::env::set_var("HF_HUB_CACHE", &real_cache);

    let t1 = Instant::now();
    let third = match mlx_download::download_model(&entry.id, true, false, None, &print_step).await
    {
        Ok(v) => v,
        Err(e) => fail(&format!("pasada completa: {e}")),
    };
    println!(
        "  ({elapsed:.1} s · {b} bytes escritos)",
        elapsed = t1.elapsed().as_secs_f64(),
        b = bytes_written(&third)
    );

    if !third["canRecord"].as_bool().unwrap_or(false) {
        fail("la pasada completa debería poder registrar la verificación");
    }
    if !mlx::verified_json_path().is_file() {
        fail(&format!(
            "falta {p}",
            p = mlx::verified_json_path().display()
        ));
    }
    let st2 = mlx::model_status(entry, &mlx::hf_cache_dir(), &mlx::load_verified());
    if st2.state != mlx::S_LISTO {
        fail(&format!(
            "estado tras la pasada completa: {st}",
            st = st2.state
        ));
    }

    println!("\nRESUMEN");
    println!("  caché aislada: {c}", c = work.join("hf/hub").display());
    println!(
        "  verified.json: {p}",
        p = mlx::verified_json_path().display()
    );
    println!("  {r}", r = st2.reason.as_deref().unwrap_or(""));

    if std::env::var("QA_KEEP_DIR").is_ok() {
        println!("[qa] se conserva {w}", w = work.display());
    } else {
        let _ = fs::remove_dir_all(&work);
    }
}
