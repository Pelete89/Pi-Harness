//! Verificación de los comandos de sesiones de llama.cpp (L4) **en su propio proceso**.
//!
//! Se ejecuta con `cargo run --example sessions_check` desde `src-tauri/`. Usa un
//! `HOME` temporal, así que no toca las sesiones reales del usuario.
//!
//! Recorre lo que hace el shell: crear → añadir → abrir → listar → volver a añadir.

use serde_json::Value;
use std::fs;
use std::path::PathBuf;

#[tokio::main(flavor = "current_thread")]
async fn main() {
    let temp: PathBuf = std::env::temp_dir().join(format!(
        "llama-sessions-check-{}",
        std::process::id()
    ));
    fs::create_dir_all(&temp).expect("temp dir");
    std::env::set_var("HOME", &temp);

    let cwd = "/tmp/proyecto-demo".to_string();
    let created = pi_harness_lib::llama_sessions::llama_session_create(cwd.clone(), Some("qwen35".into()))
        .await
        .expect("crear sesión");
    let path = created["path"].as_str().expect("path").to_string();
    println!("creada: {path}");
    assert!(path.starts_with(&temp.display().to_string()), "fuera del HOME temporal");

    let entries = vec![
        serde_json::json!({ "role": "user", "text": "primer mensaje", "at": 1_795_000_000_000u64 }),
        serde_json::json!({
            "role": "assistant",
            "text": "primera respuesta",
            "thinking": "razonamiento uno",
            "at": 1_795_000_001_000u64
        }),
    ];
    let appended =
        pi_harness_lib::llama_sessions::llama_session_append(path.clone(), entries, Some("qwen35".into()))
            .await
            .expect("añadir");
    println!("añadidas: {}", appended["appended"]);
    assert_eq!(appended["appended"], 2);

    let opened = pi_harness_lib::llama_sessions::llama_session_open(path.clone())
        .await
        .expect("abrir");
    let messages = opened["messages"].as_array().expect("messages");
    assert_eq!(messages.len(), 2, "el hilo tiene que volver con 2 mensajes");
    assert_eq!(messages[0]["role"], "user");
    assert_eq!(messages[0]["text"], "primer mensaje");
    assert_eq!(messages[1]["thinking"], "razonamiento uno");
    println!("abierta: {} mensajes", messages.len());

    let listed = pi_harness_lib::llama_sessions::llama_sessions(Some(cwd.clone()))
        .await
        .expect("listar");
    let list = listed.as_array().expect("array");
    assert_eq!(list.len(), 1, "una sesión en el proyecto");
    assert_eq!(list[0]["messageCount"], 2);
    assert_eq!(list[0]["firstMessage"], "primer mensaje");
    println!("listada: {} sesión(es)", list.len());

    // Segundo turno: el `parentId` debe encadenar con el último id del fichero.
    let more = vec![
        serde_json::json!({ "role": "user", "text": "segundo mensaje", "at": 1_795_000_002_000u64 }),
        serde_json::json!({ "role": "assistant", "text": "segunda respuesta", "at": 1_795_000_003_000u64 }),
    ];
    pi_harness_lib::llama_sessions::llama_session_append(path.clone(), more, Some("qwen35".into()))
        .await
        .expect("añadir segundo turno");

    let opened = pi_harness_lib::llama_sessions::llama_session_open(path.clone())
        .await
        .expect("reabrir");
    assert_eq!(opened["messages"].as_array().map(Vec::len), Some(4));

    let raw = fs::read_to_string(&path).expect("leer jsonl");
    let lines: Vec<&str> = raw.lines().filter(|l| !l.trim().is_empty()).collect();
    assert_eq!(lines.len(), 5, "cabecera + 4 mensajes");
    let last: Value = serde_json::from_str(lines[4]).expect("última línea json");
    assert!(last["parentId"].is_string(), "parentId encadenado");
    println!("jsonl: {} líneas · parentId encadenado", lines.len());

    // Rechazo fuera de la carpeta de sesiones (la CSP es `null`: esto importa).
    let outside = temp.join("fuera.jsonl");
    fs::write(&outside, "{}\n").expect("fichero fuera");
    let rejected = pi_harness_lib::llama_sessions::llama_session_open(outside.display().to_string()).await;
    assert!(rejected.is_err(), "una ruta fuera de sessions/ se rechaza");
    println!("rechazo fuera de sesiones: ok");

    let _ = fs::remove_dir_all(&temp);
    println!("OK sesiones llama.cpp");
}
