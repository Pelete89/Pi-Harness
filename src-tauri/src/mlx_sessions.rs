//! Sesiones del cuarto motor (**MLX**).
//!
//! Decisión A de `docs/plan-catalogo-mlx.md` §8: **no se duplica el código de sesiones**.
//! Los parsers, el resumen, la escritura atómica y el confinamiento viven en
//! `llama_sessions.rs`, que ya acepta la raíz como parámetro. Aquí solo están los
//! comandos Tauri y la raíz propia del motor:
//!
//! ```text
//! ~/.local/share/pi-harness/mlx/sessions/--<cwd-con-guiones>--/<fecha>_<id>.jsonl
//! ```
//!
//! El formato es el mismo subconjunto del JSONL de Pi (cabecera `session` v3 + entradas
//! `message`), así que el sidebar, el export y `Chat.tsx` se reutilizan sin fork. Lo único
//! que cambia es la cabecera: `"engine": "mlx"` y un `id` con `-mlx-`, para poder distinguir
//! de qué motor viene una sesión.
//!
//! Reglas heredadas de `llama_sessions.rs`:
//! - Las rutas se confincan a `mlx_sessions_root()` (canonicalizada). La CSP es `null`, así
//!   que esta guarda es la única barrera de escritura.
//! - La escritura es atómica (temporal + `rename`).
//! - El `cwd` se codifica igual que en Pi.

use serde_json::{json, Value};
use std::fs;

use crate::llama_sessions;
use crate::mlx;

/// Id de sesión estilo `{:08x}-mlx-{:04x}` (mismo formato que el de llama, con `mlx`).
fn session_id(ms: u64) -> String {
    format!(
        "{:08x}-mlx-{:04x}",
        (ms & 0xFFFF_FFFF) as u32,
        (ms >> 32) as u16
    )
}

// ---------------------------------------------------------------------------
// Comandos
// ---------------------------------------------------------------------------

/// Home del usuario: el shell lo necesita para `shortPath` y como workspace inicial.
#[tauri::command]
pub async fn mlx_home() -> Result<Value, String> {
    Ok(json!({ "home": mlx::home_dir().display().to_string() }))
}

/// Lista las sesiones (de un workspace o de todos), las más recientes primero.
#[tauri::command]
pub async fn mlx_sessions(workspace: Option<String>) -> Result<Value, String> {
    let root = llama_sessions::mlx_sessions_root();
    if !llama_sessions::exists_dir(&root) {
        // Se registra igual que en llama: es la forma de comprobar en el log que el sidebar
        // pidió la lista (la carpeta solo aparece cuando se guarda la primera sesión).
        eprintln!("[mlx] sesiones: 0 (todavía no hay {})", root.display());
        return Ok(json!([]));
    }

    let encoded = workspace.as_deref().map(llama_sessions::encode_cwd);
    let mut out: Vec<Value> = Vec::new();

    let dirs = match fs::read_dir(&root) {
        Ok(rd) => rd
            .filter_map(|e| e.ok())
            .map(|e| e.path())
            .collect::<Vec<_>>(),
        Err(e) => return Err(format!("no se pudo leer {}: {e}", root.display())),
    };

    for dir in dirs {
        if !dir.is_dir() {
            continue;
        }
        if let Some(encoded) = &encoded {
            let name = dir.file_name().and_then(|n| n.to_str()).unwrap_or("");
            if name != encoded {
                continue;
            }
        }
        let files = match fs::read_dir(&dir) {
            Ok(rd) => rd
                .filter_map(|e| e.ok())
                .map(|e| e.path())
                .collect::<Vec<_>>(),
            Err(_) => continue,
        };
        for file in files {
            if file.extension().and_then(|e| e.to_str()) != Some("jsonl") {
                continue;
            }
            if let Some(summary) = llama_sessions::session_summary(&file) {
                out.push(summary);
            }
        }
    }

    out.sort_by(|a, b| {
        let left = a.get("modified").and_then(Value::as_str).unwrap_or("");
        let right = b.get("modified").and_then(Value::as_str).unwrap_or("");
        right.cmp(left)
    });
    out.truncate(200);
    eprintln!("[mlx] sesiones: {} (workspace {:?})", out.len(), workspace);
    Ok(Value::Array(out))
}

/// Abre una sesión y devuelve su hilo ya normalizado (mismo payload que `llama_session_open`).
/// `compaction` trae el último resumen de contexto (`null` si la sesión nunca se compactó).
#[tauri::command]
pub async fn mlx_session_open(path: String) -> Result<Value, String> {
    let real =
        llama_sessions::checked_session_path(&path, &llama_sessions::mlx_sessions_root(), "mlx")?;
    let (header, messages, _, model) = llama_sessions::read_session(&real)?;
    let contents = fs::read_to_string(&real)
        .map_err(|e| format!("no se pudo leer {}: {e}", real.display()))?;
    let compaction = compaction_from_contents(&contents).map(|(summary, messages_before)| {
        json!({ "summary": summary, "messagesBefore": messages_before })
    });

    Ok(json!({
        "path": real.display().to_string(),
        "id": header.get("id").and_then(Value::as_str),
        "cwd": header.get("cwd").and_then(Value::as_str),
        "createdAt": header
            .get("timestamp")
            .and_then(Value::as_str)
            .and_then(llama_sessions::iso_to_ms),
        "model": model,
        "messages": messages,
        "compaction": compaction,
    }))
}

/// Último resumen de contexto del fichero y cuántos mensajes del hilo cubría (los que había
/// antes de su línea). Solo cuentan los mensajes que `read_session` acepta.
pub fn compaction_from_contents(contents: &str) -> Option<(String, usize)> {
    let mut messages_seen = 0usize;
    let mut found = None;
    for line in contents.lines() {
        let Ok(value) = serde_json::from_str::<Value>(line.trim()) else {
            continue;
        };
        let Some(entry) = value.as_object() else {
            continue;
        };
        match entry.get("type").and_then(Value::as_str) {
            Some("message") => {
                if llama_sessions::message_from_entry(entry).is_some() {
                    messages_seen += 1;
                }
            }
            Some("compaction") => {
                if let Some(summary) = entry.get("summary").and_then(Value::as_str) {
                    found = Some((summary.to_string(), messages_seen));
                }
            }
            _ => {}
        }
    }
    found
}

/// Crea una sesión nueva y devuelve `{path, id, createdAt}`.
#[tauri::command]
pub async fn mlx_session_create(cwd: String, model: Option<String>) -> Result<Value, String> {
    let ms = llama_sessions::now_ms();
    let id = session_id(ms);
    let dir = llama_sessions::mlx_sessions_root().join(llama_sessions::encode_cwd(&cwd));
    fs::create_dir_all(&dir).map_err(|e| format!("no se pudo crear {}: {e}", dir.display()))?;

    let path = dir.join(llama_sessions::file_name_for(&id, ms));
    let header = json!({
        "type": "session",
        "version": 3,
        "id": id,
        "timestamp": llama_sessions::iso_from_ms(ms),
        "cwd": cwd,
        "engine": "mlx",
        "model": model,
    });

    llama_sessions::write_atomic(&path, &format!("{header}\n"))?;
    eprintln!("[mlx] sesión nueva {}", path.display());

    Ok(json!({
        "path": path.display().to_string(),
        "id": id,
        "createdAt": ms,
    }))
}

/// Registra un resumen del contexto. El hilo no cambia: el modelo pasa a recibir `summary` en
/// vez de los mensajes anteriores a esta línea (la compactación de opencode, en JSONL).
#[tauri::command]
pub async fn mlx_session_compact(
    path: String,
    summary: String,
    model: Option<String>,
) -> Result<Value, String> {
    let root = llama_sessions::mlx_sessions_root();
    let real = llama_sessions::checked_session_path(&path, &root, "mlx")?;
    let summary = summary.trim().to_string();
    if summary.is_empty() {
        return Err("el resumen está vacío".into());
    }
    let (_, _, last_id, _) = llama_sessions::read_session(&real)?;

    let ms = llama_sessions::now_ms();
    let line = json!({
        "type": "compaction",
        "id": llama_sessions::short_id(ms, 0x6d6c_7863),
        "parentId": last_id,
        "timestamp": llama_sessions::iso_from_ms(ms),
        "summary": summary,
        "model": model,
    });

    let mut contents = fs::read_to_string(&real)
        .map_err(|e| format!("no se pudo leer {}: {e}", real.display()))?;
    if !contents.ends_with('\n') {
        contents.push('\n');
    }
    contents.push_str(&line.to_string());
    contents.push('\n');
    llama_sessions::write_atomic(&real, &contents)?;

    Ok(json!({ "appended": 1, "path": real.display().to_string() }))
}

/// Añade mensajes al final de la sesión (atómico: reescribe el fichero completo).
#[tauri::command]
pub async fn mlx_session_append(
    path: String,
    entries: Vec<Value>,
    model: Option<String>,
) -> Result<Value, String> {
    let root = llama_sessions::mlx_sessions_root();
    let real = llama_sessions::checked_session_path(&path, &root, "mlx")?;
    let (header, _, last_id, _) = llama_sessions::read_session(&real)?;
    let cwd = header
        .get("cwd")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_string();

    let new_lines = llama_sessions::lines_for_messages(&entries, &cwd, model.as_deref(), last_id);
    if new_lines.is_empty() {
        return Ok(json!({ "appended": 0, "path": real.display().to_string() }));
    }

    let mut contents = fs::read_to_string(&real)
        .map_err(|e| format!("no se pudo leer {}: {e}", real.display()))?;
    if !contents.ends_with('\n') {
        contents.push('\n');
    }
    for line in &new_lines {
        contents.push_str(line);
        contents.push('\n');
    }
    llama_sessions::write_atomic(&real, &contents)?;

    Ok(json!({ "appended": new_lines.len(), "path": real.display().to_string() }))
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rechaza_rutas_fuera_de_la_raiz_mlx() {
        // Raíz temporal: no se escribe en la raíz real del usuario.
        let dir =
            std::env::temp_dir().join(format!("mlx-sessions-fuera-{}", llama_sessions::now_ms()));
        let root = dir.join("sessions");
        fs::create_dir_all(&root).unwrap();

        let outside = dir.join("fuera.jsonl");
        fs::write(&outside, "{}\n").unwrap();

        let err =
            llama_sessions::checked_session_path(&outside.display().to_string(), &root, "mlx")
                .expect_err("una ruta fuera de la raíz de MLX se rechaza");
        assert!(err.contains("mlx"), "{err}");

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn ida_y_vuelta_con_raiz_temporal() {
        let dir = std::env::temp_dir().join(format!("mlx-sessions-{}", llama_sessions::now_ms()));
        let root = dir.join("sessions");
        fs::create_dir_all(&root).unwrap();

        let cwd = "/tmp/proyecto";
        let ms = llama_sessions::now_ms();
        let id = session_id(ms);
        assert!(id.contains("-mlx-"), "{id}");

        let dir = root.join(llama_sessions::encode_cwd(cwd));
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join(llama_sessions::file_name_for(&id, ms));
        let header = json!({
            "type": "session",
            "version": 3,
            "id": id,
            "timestamp": llama_sessions::iso_from_ms(ms),
            "cwd": cwd,
            "engine": "mlx",
            "model": "mlx-model",
        });
        llama_sessions::write_atomic(&path, &format!("{header}\n")).unwrap();

        let entries = vec![
            json!({ "role": "user", "text": "hola", "at": 1_795_000_000_000u64 }),
            json!({
                "role": "assistant",
                "text": "qué tal",
                "thinking": "pensando",
                "at": 1_795_000_002_000u64
            }),
        ];
        let lines = llama_sessions::lines_for_messages(&entries, cwd, Some("mlx-model"), None);
        assert_eq!(lines.len(), 2);

        let mut contents = fs::read_to_string(&path).unwrap();
        for line in &lines {
            contents.push_str(line);
            contents.push('\n');
        }
        llama_sessions::write_atomic(&path, &contents).unwrap();

        let (head, messages, last_id, model) = llama_sessions::read_session(&path).unwrap();
        assert_eq!(head.get("engine").and_then(Value::as_str), Some("mlx"));
        assert_eq!(head.get("id").and_then(Value::as_str), Some(id.as_str()));
        assert_eq!(messages.len(), 2);
        assert_eq!(messages[0]["text"], "hola");
        assert_eq!(messages[1]["thinking"], "pensando");
        assert_eq!(model.as_deref(), Some("mlx-model"));

        // El `parentId` del segundo mensaje encadena con el id del primero.
        let raw = fs::read_to_string(&path).unwrap();
        let rows: Vec<Value> = raw
            .lines()
            .filter(|l| !l.trim().is_empty())
            .map(|l| serde_json::from_str::<Value>(l).unwrap())
            .collect();
        assert_eq!(rows.len(), 3, "cabecera + 2 mensajes");
        assert!(
            rows[1]["parentId"].is_null(),
            "el primer mensaje no tiene padre"
        );
        assert_eq!(rows[2]["parentId"], rows[1]["id"]);
        assert_eq!(last_id.as_deref(), rows[2]["id"].as_str());

        let summary = llama_sessions::session_summary(&path).unwrap();
        assert_eq!(summary["messageCount"], 2);
        assert_eq!(summary["id"], id);
        assert_eq!(summary["cwd"], cwd);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn ultimo_resumen_cuenta_los_mensajes_que_cubre() {
        let user = r#"{"type":"message","id":"a","message":{"role":"user","content":[{"type":"text","text":"hola"}]}}"#;
        let bot = r#"{"type":"message","id":"b","message":{"role":"assistant","content":[{"type":"text","text":"qué tal"}]}}"#;
        let vacio = r#"{"type":"message","id":"c","message":{"role":"user","content":[]}}"#;
        let resumen1 = r#"{"type":"compaction","id":"r1","summary":"primero"}"#;
        let resumen2 = r#"{"type":"compaction","id":"r2","summary":"segundo"}"#;
        let corrupta = "{no es json";

        // Sin compactación no hay resumen.
        assert_eq!(compaction_from_contents(&format!("{user}\n{bot}\n")), None);

        // El resumen cubre los dos mensajes anteriores; el vacío no cuenta (como en read_session).
        let text = format!("{user}\n{bot}\n{vacio}\n{corrupta}\n{resumen1}\n{user}\n");
        assert_eq!(compaction_from_contents(&text), Some(("primero".into(), 2)));

        // Con dos compactaciones gana la última, y cuenta lo anterior a ella.
        let text = format!("{user}\n{resumen1}\n{bot}\n{resumen2}\n");
        assert_eq!(compaction_from_contents(&text), Some(("segundo".into(), 2)));
    }

    #[test]
    fn raices_distintas_para_cada_motor() {
        // Las dos raíces existen como funciones parametrizables: MLX nunca escribe en la de llama.
        let mlx_root = llama_sessions::mlx_sessions_root();
        assert!(mlx_root.ends_with("mlx/sessions"), "{}", mlx_root.display());
        assert_ne!(mlx_root, llama_sessions::sessions_root());
    }
}
