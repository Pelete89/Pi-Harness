//! Sesiones del motor **llama.cpp** (fase L4).
//!
//! El servidor no guarda conversación, así que la guarda la app. El formato es el
//! **subconjunto del JSONL de Pi** que ya alimenta `Sidebar`, `export`, `search`,
//! `Highlighted` y la ficha, pero en el data dir de este motor:
//!
//! ```text
//! ~/.local/share/pi-harness/llama/sessions/--<cwd-con-guiones>--/<fecha>_<id>.jsonl
//! ```
//!
//! Por qué **Rust** y no el frontend: `src-tauri/src/files.rs` está confinado al
//! workspace y estas sesiones viven fuera (D-L8). Y por qué **JSONL** y no SQLite:
//! es el formato de Pi, así que la UI no necesita un modelo de datos nuevo (D-L7).
//!
//! Reglas:
//! - `llama_session_open` y `llama_session_append` **solo** aceptan rutas dentro de
//!   `sessions_root()` (canonicalizadas). Sin eso, un XSS tendría escritura arbitraria:
//!   la CSP de la app es `null`.
//! - La escritura es **atómica** (temporal + `rename`), como en `files.rs`: un corte a
//!   mitad no deja un JSONL truncado.
//! - El `cwd` se codifica igual que en Pi (`/home/pelete/x` → `--home-pelete-x--`) para
//!   que los nombres de carpeta se reconozcan de un vistazo.
//!
//! Las funciones puras de lectura/escritura aceptan la **raíz** como parámetro
//! (`docs/plan-catalogo-mlx.md` §8, decisión A): el motor MLX reutiliza este mismo código
//! con su propia raíz, `mlx_sessions_root()`, sin duplicar los parsers.

use serde_json::{json, Map, Value};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use crate::llama_detect;
use crate::mlx;

/// Raíz de las sesiones de este motor.
pub fn sessions_root() -> PathBuf {
    llama_detect::data_dir().join("sessions")
}

/// Raíz de las sesiones del cuarto motor (MLX): `~/.local/share/pi-harness/mlx/sessions/`.
pub fn mlx_sessions_root() -> PathBuf {
    mlx::data_dir().join("sessions")
}

// ---------------------------------------------------------------------------
// Tiempo (ISO 8601 UTC con milisegundos, sin dependencias)
// ---------------------------------------------------------------------------

/// Epoch en milisegundos (reloj del sistema).
pub fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// `2026-11-19T01:02:03.456Z` — el mismo formato que usa Pi en el `timestamp`.
pub fn iso_from_ms(ms: u64) -> String {
    let secs = ms / 1000;
    let millis = ms % 1000;
    let days = (secs / 86_400) as i64;
    let rem = secs % 86_400;
    let (year, month, day) = civil_from_days(days);
    let hour = rem / 3600;
    let minute = (rem % 3600) / 60;
    let second = rem % 60;
    format!("{year:04}-{month:02}-{day:02}T{hour:02}:{minute:02}:{second:02}.{millis:03}Z")
}

/// Días desde 1970-01-01 → (año, mes, día). Algoritmo de Howard Hinnant.
fn civil_from_days(days: i64) -> (i64, u32, u32) {
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let year = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let month = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    (if month <= 2 { year + 1 } else { year }, month, day)
}

/// Inverso de `civil_from_days` (para leer `timestamp` de los JSONL).
fn days_from_civil(year: i64, month: u32, day: u32) -> i64 {
    let year = if month <= 2 { year - 1 } else { year };
    let era = if year >= 0 { year } else { year - 399 } / 400;
    let yoe = (year - era * 400) as u64;
    let mp = if month > 2 { month - 3 } else { month + 9 } as u64;
    let doy = (153 * mp + 2) / 5 + day as u64 - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe as i64 - 719_468
}

/// `timestamp` ISO → epoch ms. Acepta sin milisegundos y con zona `Z`.
pub fn iso_to_ms(text: &str) -> Option<u64> {
    let bytes = text.as_bytes();
    if bytes.len() < 19 {
        return None;
    }
    let digits = |from: usize, len: usize| -> Option<i64> {
        let slice = text.get(from..from + len)?;
        if !slice.bytes().all(|b| b.is_ascii_digit()) {
            return None;
        }
        slice.parse::<i64>().ok()
    };

    let year = digits(0, 4)?;
    let month = digits(5, 2)? as u32;
    let day = digits(8, 2)? as u32;
    let hour = digits(11, 2)? as u64;
    let minute = digits(14, 2)? as u64;
    let second = digits(17, 2)? as u64;

    let millis = if bytes.len() > 20 && bytes[19] == b'.' {
        let mut value = 0u64;
        let mut taken = 0usize;
        for &b in bytes[20..bytes.len().min(23)].iter() {
            if !b.is_ascii_digit() {
                break;
            }
            value = value * 10 + (b - b'0') as u64;
            taken += 1;
        }
        while taken < 3 {
            value *= 10;
            taken += 1;
        }
        value
    } else {
        0
    };

    let days = days_from_civil(year, month, day);
    let secs = days as u64 * 86_400 + hour * 3600 + minute * 60 + second;
    Some(secs * 1000 + millis)
}

// ---------------------------------------------------------------------------
// Codificación del `cwd` y nombres
// ---------------------------------------------------------------------------

/// `/home/pelete/x` → `--home-pelete-x--` (igual que Pi).
pub fn encode_cwd(cwd: &str) -> String {
    let body: String = cwd
        .chars()
        .map(|c| {
            if c == '/' || c == '\\' || c == ':' {
                '-'
            } else {
                c
            }
        })
        .collect();
    format!("--{}--", body.trim_matches('-'))
}

/// Id corto de 8 hex (mismo estilo que las entradas de Pi).
pub fn short_id(ms: u64, salt: u64) -> String {
    let mut x = ms ^ (salt.wrapping_mul(0x9E37_79B9_7F4A_7C15));
    x ^= x >> 33;
    x = x.wrapping_mul(0xFF51_AFD7_ED55_8CCD);
    x ^= x >> 29;
    format!("{:08x}", (x & 0xFFFF_FFFF) as u32)
}

/// Nombre del fichero: `<fecha>_<id>.jsonl` (como Pi).
pub fn file_name_for(id: &str, ms: u64) -> String {
    let stamp = iso_from_ms(ms).replace([':', '.'], "-");
    // "2026-11-19T01-02-03-456Z" → se mantiene legible y ordenable
    format!("{}Z_{}.jsonl", stamp.trim_end_matches('Z'), id)
}

// ---------------------------------------------------------------------------
// Lectura y escritura
// ---------------------------------------------------------------------------

pub fn exists_dir(path: &Path) -> bool {
    path.is_dir()
}

/// Contenido de texto de una entrada de mensaje de Pi (`content` puede ser cadena o
/// lista de bloques `{type:"text"|"thinking"}`).
fn text_and_thinking(message: &Value) -> (String, String) {
    let mut text = String::new();
    let mut thinking = String::new();

    match message.get("content") {
        Some(Value::String(raw)) => text.push_str(raw),
        Some(Value::Array(blocks)) => {
            for block in blocks {
                let kind = block.get("type").and_then(Value::as_str).unwrap_or("");
                match kind {
                    "text" => {
                        if let Some(chunk) = block.get("text").and_then(Value::as_str) {
                            text.push_str(chunk);
                        }
                    }
                    "thinking" => {
                        if let Some(chunk) = block.get("thinking").and_then(Value::as_str) {
                            thinking.push_str(chunk);
                        }
                    }
                    _ => {}
                }
            }
        }
        _ => {}
    }

    (text, thinking)
}

/// Convierte una línea `{"type":"message",…}` en `{role, text, thinking, at, model}`.
pub fn message_from_entry(entry: &Map<String, Value>) -> Option<Value> {
    let message = entry.get("message")?.as_object()?;
    let role = message.get("role").and_then(Value::as_str)?;
    if role != "user" && role != "assistant" && role != "system" {
        return None;
    }

    let (text, thinking) = text_and_thinking(&Value::Object(message.clone()));
    if text.is_empty() && thinking.is_empty() {
        return None;
    }

    let at = entry
        .get("timestamp")
        .and_then(Value::as_str)
        .and_then(iso_to_ms);

    let mut out = Map::new();
    out.insert("role".into(), json!(role));
    out.insert("text".into(), json!(text));
    if !thinking.is_empty() {
        out.insert("thinking".into(), json!(thinking));
    }
    if let Some(at) = at {
        out.insert("at".into(), json!(at));
    }
    if let Some(model) = message.get("model").and_then(Value::as_str) {
        out.insert("model".into(), json!(model));
    }
    Some(Value::Object(out))
}

/// Lo que devuelve `read_session`: `(cabecera, mensajes, último id, modelo)`.
pub type SessionData = (Map<String, Value>, Vec<Value>, Option<String>, Option<String>);

/// Lee un JSONL completo y devuelve `(cabecera, mensajes, último id, modelo)`.
pub fn read_session(path: &Path) -> Result<SessionData, String> {
    let text =
        fs::read_to_string(path).map_err(|e| format!("no se pudo leer {}: {e}", path.display()))?;
    let mut header = Map::new();
    let mut messages = Vec::new();
    let mut last_id: Option<String> = None;
    let mut model: Option<String> = None;

    for (index, line) in text.lines().enumerate() {
        let line = line.trim();
        if line.is_empty() {
            continue;
        }
        let value: Value = match serde_json::from_str(line) {
            Ok(value) => value,
            // Una línea corrupta no tira la sesión entera.
            Err(_) => continue,
        };
        let Some(entry) = value.as_object() else {
            continue;
        };

        if index == 0 && entry.get("type").and_then(Value::as_str) == Some("session") {
            header = entry.clone();
            continue;
        }

        if let Some(id) = entry.get("id").and_then(Value::as_str) {
            last_id = Some(id.to_string());
        }

        match entry.get("type").and_then(Value::as_str) {
            Some("message") => {
                if let Some(message) = message_from_entry(entry) {
                    if let Some(m) = message.get("model").and_then(Value::as_str) {
                        model = Some(m.to_string());
                    }
                    messages.push(message);
                }
            }
            Some("model_change") => {
                if let Some(m) = entry.get("modelId").and_then(Value::as_str) {
                    model = Some(m.to_string());
                }
            }
            _ => {}
        }
    }

    Ok((header, messages, last_id, model))
}

/// Resumen para el sidebar.
pub fn session_summary(path: &Path) -> Option<Value> {
    let (header, messages, _, model) = read_session(path).ok()?;
    let id = header
        .get("id")
        .and_then(Value::as_str)
        .map(str::to_string)
        .or_else(|| {
            path.file_stem()
                .and_then(|s| s.to_str())
                .and_then(|stem| stem.rsplit('_').next())
                .map(str::to_string)
        })?;

    let cwd = header
        .get("cwd")
        .and_then(Value::as_str)
        .map(str::to_string)
        .unwrap_or_default();

    let created = header
        .get("timestamp")
        .and_then(Value::as_str)
        .and_then(iso_to_ms)
        .map(iso_from_ms);

    let modified = fs::metadata(path)
        .ok()
        .and_then(|m| m.modified().ok())
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| iso_from_ms(d.as_millis() as u64));

    let first_message = messages
        .iter()
        .find(|m| m.get("role").and_then(Value::as_str) == Some("user"))
        .and_then(|m| m.get("text").and_then(Value::as_str))
        .unwrap_or("")
        .chars()
        .take(120)
        .collect::<String>();

    Some(json!({
        "path": path.display().to_string(),
        "id": id,
        "cwd": cwd,
        "created": created,
        "modified": modified,
        "messageCount": messages.len(),
        "firstMessage": first_message,
        "model": model,
    }))
}

/// Confina una ruta de sesión a `root` (canonicalizando).
///
/// `label` es el nombre del motor en el mensaje de error, para que el shell sepa qué raíz
/// se ha saltado (la CSP es `null`: esta guarda es la única barrera de escritura).
pub fn checked_session_path(raw: &str, root: &Path, label: &str) -> Result<PathBuf, String> {
    let root_real = root
        .canonicalize()
        .map_err(|e| format!("no se pudo resolver {}: {e}", root.display()))?;

    let candidate = PathBuf::from(raw);
    let real = candidate
        .canonicalize()
        .map_err(|e| format!("no se pudo resolver {raw}: {e}"))?;

    if !real.starts_with(&root_real) {
        return Err(format!("ruta fuera de las sesiones de {label}: {raw}"));
    }
    if real.extension().and_then(|e| e.to_str()) != Some("jsonl") {
        return Err(format!("no es un JSONL de sesión: {raw}"));
    }
    Ok(real)
}

/// Escribe el fichero completo de forma atómica (temporal + `rename`).
pub fn write_atomic(path: &Path, contents: &str) -> Result<(), String> {
    let parent = path.parent().ok_or("ruta de sesión sin carpeta")?;
    let temp = parent.join(format!(
        ".{}.tmp-{}",
        path.file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("session"),
        std::process::id()
    ));
    fs::write(&temp, contents)
        .map_err(|e| format!("no se pudo escribir {}: {e}", temp.display()))?;
    fs::rename(&temp, path).map_err(|e| {
        let _ = fs::remove_file(&temp);
        format!("no se pudo publicar {}: {e}", path.display())
    })?;
    Ok(())
}

/// Convierte los mensajes del frontend en líneas del JSONL de Pi.
pub fn lines_for_messages(
    entries: &[Value],
    cwd: &str,
    model: Option<&str>,
    mut parent_id: Option<String>,
) -> Vec<String> {
    let mut lines = Vec::new();
    let mut salt = 0u64;

    for entry in entries {
        let role = entry.get("role").and_then(Value::as_str).unwrap_or("user");
        let text = entry.get("text").and_then(Value::as_str).unwrap_or("");
        let thinking = entry.get("thinking").and_then(Value::as_str).unwrap_or("");
        if text.is_empty() && thinking.is_empty() {
            continue;
        }

        let at = entry
            .get("at")
            .and_then(Value::as_u64)
            .unwrap_or_else(now_ms);

        let mut blocks: Vec<Value> = Vec::new();
        if !thinking.is_empty() {
            blocks.push(json!({ "type": "thinking", "thinking": thinking }));
        }
        if !text.is_empty() {
            blocks.push(json!({ "type": "text", "text": text }));
        }

        salt += 1;
        let id = short_id(at, salt);
        let mut message = Map::new();
        message.insert("role".into(), json!(role));
        message.insert("content".into(), Value::Array(blocks));
        if let Some(model) = model {
            message.insert("model".into(), json!(model));
        }
        if let Some(usage) = entry.get("usage") {
            message.insert("usage".into(), usage.clone());
        }
        if let Some(timings) = entry.get("timings") {
            message.insert("timings".into(), timings.clone());
        }

        let line = json!({
            "type": "message",
            "id": id,
            "parentId": parent_id,
            "timestamp": iso_from_ms(at),
            "cwd": cwd,
            "message": Value::Object(message),
        });

        parent_id = Some(id);
        lines.push(line.to_string());
    }

    lines
}

// ---------------------------------------------------------------------------
// Comandos
// ---------------------------------------------------------------------------

/// Home del usuario: el shell lo necesita para `shortPath` y como workspace inicial
/// (no puede preguntárselo a Pi: `src/llama/` no importa nada de `src/lib/pi.ts`).
#[tauri::command]
pub async fn llama_home() -> Result<Value, String> {
    Ok(json!({ "home": llama_detect::home_dir().display().to_string() }))
}

/// Lista las sesiones (de un workspace o de todos), las más recientes primero.
#[tauri::command]
pub async fn llama_sessions(workspace: Option<String>) -> Result<Value, String> {
    let root = sessions_root();
    if !exists_dir(&root) {
        // Se registra igual: es la forma de comprobar en el log que el sidebar pidió
        // la lista (la carpeta solo aparece cuando se guarda la primera sesión).
        eprintln!("[llama] sesiones: 0 (todavía no hay {})", root.display());
        return Ok(json!([]));
    }

    let encoded = workspace.as_deref().map(encode_cwd);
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
            if let Some(summary) = session_summary(&file) {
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
    eprintln!(
        "[llama] sesiones: {} (workspace {:?})",
        out.len(),
        workspace
    );
    Ok(Value::Array(out))
}

/// Abre una sesión y devuelve su hilo ya normalizado.
#[tauri::command]
pub async fn llama_session_open(path: String) -> Result<Value, String> {
    let real = checked_session_path(&path, &sessions_root(), "llama.cpp")?;
    let (header, messages, _, model) = read_session(&real)?;

    Ok(json!({
        "path": real.display().to_string(),
        "id": header.get("id").and_then(Value::as_str),
        "cwd": header.get("cwd").and_then(Value::as_str),
        "createdAt": header
            .get("timestamp")
            .and_then(Value::as_str)
            .and_then(iso_to_ms),
        "model": model,
        "messages": messages,
    }))
}

/// Crea una sesión nueva y devuelve `{path, id, createdAt}`.
#[tauri::command]
pub async fn llama_session_create(cwd: String, model: Option<String>) -> Result<Value, String> {
    let ms = now_ms();
    let id = format!(
        "{:08x}-llama-{:04x}",
        (ms & 0xFFFF_FFFF) as u32,
        (ms >> 32) as u16
    );
    let dir = sessions_root().join(encode_cwd(&cwd));
    fs::create_dir_all(&dir).map_err(|e| format!("no se pudo crear {}: {e}", dir.display()))?;

    let path = dir.join(file_name_for(&id, ms));
    let header = json!({
        "type": "session",
        "version": 3,
        "id": id,
        "timestamp": iso_from_ms(ms),
        "cwd": cwd,
        "engine": "llama.cpp",
        "model": model,
    });

    write_atomic(&path, &format!("{header}\n"))?;
    eprintln!("[llama] sesión nueva {}", path.display());

    Ok(json!({
        "path": path.display().to_string(),
        "id": id,
        "createdAt": ms,
    }))
}

/// Añade mensajes al final de la sesión (atómico: reescribe el fichero completo).
#[tauri::command]
pub async fn llama_session_append(
    path: String,
    entries: Vec<Value>,
    model: Option<String>,
) -> Result<Value, String> {
    let real = checked_session_path(&path, &sessions_root(), "llama.cpp")?;
    let (header, _, last_id, _) = read_session(&real)?;
    let cwd = header
        .get("cwd")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_string();

    let new_lines = lines_for_messages(&entries, &cwd, model.as_deref(), last_id);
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
    write_atomic(&real, &contents)?;

    Ok(json!({ "appended": new_lines.len(), "path": real.display().to_string() }))
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn codifica_cwd_como_pi() {
        assert_eq!(encode_cwd("/home/pelete/x"), "--home-pelete-x--");
        assert_eq!(encode_cwd("/home/pelete"), "--home-pelete--");
    }

    #[test]
    fn iso_ida_y_vuelta() {
        let ms = 1_795_000_000_123;
        let iso = iso_from_ms(ms);
        assert!(iso.ends_with('Z'), "{iso}");
        assert_eq!(iso_to_ms(&iso), Some(ms));
    }

    #[test]
    fn lee_iso_sin_milisegundos() {
        assert!(iso_to_ms("2026-11-19T01:02:03Z").is_some());
        assert_eq!(iso_to_ms("no-es-fecha"), None);
    }

    #[test]
    fn escribe_y_lee_sesion() {
        let dir = std::env::temp_dir().join(format!("llama-sessions-{}", now_ms()));
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("test.jsonl");

        let header = json!({
            "type": "session",
            "version": 3,
            "id": "abc12345",
            "timestamp": iso_from_ms(now_ms()),
            "cwd": "/tmp/proyecto",
        });
        write_atomic(&path, &format!("{header}\n")).unwrap();

        let entries = vec![
            json!({ "role": "user", "text": "hola", "at": 1_795_000_000_000u64 }),
            json!({
                "role": "assistant",
                "text": "qué tal",
                "thinking": "pensando",
                "at": 1_795_000_002_000u64
            }),
        ];
        let lines = lines_for_messages(&entries, "/tmp/proyecto", Some("m1"), None);
        assert_eq!(lines.len(), 2);

        let mut contents = fs::read_to_string(&path).unwrap();
        for line in &lines {
            contents.push_str(line);
            contents.push('\n');
        }
        write_atomic(&path, &contents).unwrap();

        let (head, messages, last_id, model) = read_session(&path).unwrap();
        assert_eq!(head.get("id").and_then(Value::as_str), Some("abc12345"));
        assert_eq!(messages.len(), 2);
        assert_eq!(messages[0]["text"], "hola");
        assert_eq!(messages[1]["thinking"], "pensando");
        assert!(last_id.is_some());
        assert_eq!(model.as_deref(), Some("m1"));

        let summary = session_summary(&path).unwrap();
        assert_eq!(summary["messageCount"], 2);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn nombre_de_fichero_ordenable() {
        let name = file_name_for("abcd1234", 1_795_000_000_123);
        assert!(name.ends_with("_abcd1234.jsonl"), "{name}");
        assert!(!name.contains(':'), "{name}");
    }
}
