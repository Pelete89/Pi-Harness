//! Imprime la detección real (para QA manual): GPU, VRAM y veredictos por backend.
//!
//! `cargo run --example detect_check` desde `src-tauri/`.

fn main() {
    let detection = pi_harness_lib::llama_detect::llama_detect();
    println!("{}", serde_json::to_string_pretty(&detection).unwrap_or_default());
}
