//! Imprime el catálogo de MLX con los estados reales (QA manual de M1).
//!
//! `cargo run --example catalog_check` desde `src-tauri/`. Solo lee: no instala el
//! runtime, no descarga nada y no hace red.
//!
//! En esta máquina debe salir `runtime=falta_runtime` y `model=en_cache` (la caché de HF
//! existe y está completa; el venv de `mlx-lm` se instalará en M2).

use pi_harness_lib::mlx;

fn main() {
    let view = match mlx::catalog_view() {
        Ok(v) => v,
        Err(e) => {
            eprintln!("[mlx] catálogo: {e}");
            std::process::exit(1);
        }
    };

    println!(
        "{}",
        serde_json::to_string_pretty(&view).unwrap_or_default()
    );

    let platform = &view["platform"];
    let runtime = &view["runtime"];
    println!(
        "\n[mlx] plataforma {}/{} · runtime {}",
        platform["os"].as_str().unwrap_or_default(),
        platform["arch"].as_str().unwrap_or_default(),
        runtime["state"].as_str().unwrap_or_default()
    );
    for entry in view["entries"].as_array().unwrap_or(&Vec::new()) {
        println!(
            "[mlx] {} · estado={} · runtime={} · modelo={} ({}/{} ficheros, {} bytes en caché)",
            entry["id"].as_str().unwrap_or_default(),
            entry["state"].as_str().unwrap_or_default(),
            entry["runtimeState"].as_str().unwrap_or_default(),
            entry["modelState"].as_str().unwrap_or_default(),
            entry["filesPresent"].as_u64().unwrap_or(0),
            entry["filesRequired"].as_u64().unwrap_or(0),
            entry["bytesCached"].as_u64().unwrap_or(0)
        );
    }
}
