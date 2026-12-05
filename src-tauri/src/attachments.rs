//! Adjuntos de los mensajes de usuario (Fase 1 de `docs/plan-adjuntos.md`).
//!
//! Dos comandos que **no** tocan el sidecar de Pi:
//!
//! - `pi_pick_files`: diálogo nativo multi-fichero (`tauri-plugin-dialog`), con el mismo
//!   patrón de `oneshot` + timeout de `pi_pick_folder`.
//! - `pi_read_attachment`: lee el fichero, detecta el mime y devuelve base64 **solo** para
//!   imágenes. El resto viaja como referencia (nombre/ruta/tamaño): el modelo lo lee con su
//!   herramienta `read` (D-A1).
//!
//! Reglas que no se pueden romper:
//! - Tope de 20 MiB por adjunto (el `MAX_ATTACHMENT_BYTES` del servidor de opencode).
//! - Las rutas vienen del diálogo o del drag & drop del SO: **no** se confinan al workspace
//!   (D-A4), la confianza está en el usuario y en el sistema.
//! - En el log solo se registra el nombre y la longitud, nunca bytes ni base64 (la misma
//!   regla que `auth_answer` y su `redact()`).
//! - `tauri-plugin-dialog` no sabe expresar un filtro comín (`*.*`), así que por defecto el
//!   diálogo va **sin filtros** y muestra todo; los filtros solo se añaden si la UI los pide.

use std::fs;
use std::path::{Path, PathBuf};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};
use tauri_plugin_dialog::DialogExt;
use tokio::sync::oneshot;

/// Tope por adjunto. Coincide con `ATTACH_MAX_BYTES` de `src/lib/attachments.ts`.
pub const MAX_ATTACHMENT_BYTES: u64 = 20 * 1024 * 1024;
/// Como mucho se devuelve texto. En v1 la UI solo usa `name`/`path`/`size`; el texto es para
/// el inline futuro, y un archivo de 20 MiB no puede cruzar IPC como cadena.
const MAX_TEXT_RETURN: u64 = 1024 * 1024;

// --------------------------------------------------------------------------- tipos

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Attachment {
    pub name: String,
    /// Ruta absoluta tal como la devolvió el diálogo o el drag & drop.
    pub path: String,
    /// Detectado por magic bytes; si no hay coincidencia, por extensión.
    pub mime: String,
    pub size: u64,
    /// `image` (base64 inline) | `text` | `file` (solo referencia, D-A1).
    pub kind: String,
    pub data_base64: Option<String>,
    pub text: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AttachmentFilter {
    pub name: String,
    pub extensions: Vec<String>,
}

/// Imagen inline que el sidecar pasa a `PromptOptions.images` (`ImageContent`).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PromptImage {
    /// Base64 sin prefijo `data:` (el re-encode en `canvas` lo deja así de pequeño, D-A2).
    pub data: String,
    pub mime_type: String,
}

// --------------------------------------------------------------------------- comandos

/// Diálogo nativo de selección múltiple. Devuelve las rutas elegidas (vacío si se cancela).
#[tauri::command]
pub async fn pi_pick_files(
    app: AppHandle,
    start: Option<String>,
    filters: Option<Vec<AttachmentFilter>>,
) -> Result<Vec<String>, String> {
    let (tx, rx) = oneshot::channel::<Vec<String>>();
    let mut dialog = app.dialog().file().set_title("Adjuntar archivos o imágenes");
    if let Some(parent) = app.get_webview_window("main") {
        dialog = dialog.set_parent(&parent);
    }
    if let Some(dir) = start.as_deref() {
        dialog = dialog.set_directory(dir);
    }
    for filter in filters.unwrap_or_default() {
        // Un filtro vacío no expresa «todos los ficheros» en GTK (no patrón = nada), así que
        // se ignora: sin filtros el diálogo muestra todo.
        if filter.extensions.is_empty() {
            continue;
        }
        let exts: Vec<&str> = filter.extensions.iter().map(|e| e.as_str()).collect();
        dialog = dialog.add_filter(&filter.name, &exts);
    }
    dialog.pick_files(move |picked| {
        let paths = picked
            .map(|files| {
                files
                    .into_iter()
                    .filter_map(|f| f.into_path().ok())
                    .map(|p| p.to_string_lossy().to_string())
                    .collect()
            })
            .unwrap_or_default();
        let _ = tx.send(paths);
    });

    match tokio::time::timeout(Duration::from_secs(600), rx).await {
        Ok(Ok(paths)) => {
            eprintln!("[attachment] pick: {} fichero(s)", paths.len());
            Ok(paths)
        }
        Ok(Err(e)) => Err(format!("diálogo interrumpido: {e}")),
        Err(_) => Err("el diálogo de adjuntos expiró".into()),
    }
}

/// Lee un adjunto: solo imágenes devuelven bytes (base64); lo demás es el descriptor.
#[tauri::command]
pub async fn pi_read_attachment(path: String) -> Result<Attachment, String> {
    // `read_blocking` ya devuelve `Result` (error esperable dentro), así que hay que
    // deshacer el doble `Result` del `spawn_blocking`.
    let attachment = tauri::async_runtime::spawn_blocking(move || read_blocking(&path))
        .await
        .map_err(|e| format!("lectura interrumpida: {e}"))
        .and_then(|r| r)?;
    // Solo nombre y longitud: nunca contenido ni base64.
    eprintln!(
        "[attachment] {} · {} · {} bytes · base64={} texto={}",
        attachment.name,
        attachment.kind,
        attachment.size,
        attachment.data_base64.as_ref().map(|b| b.len()).unwrap_or(0),
        attachment.text.as_ref().map(|t| t.len()).unwrap_or(0)
    );
    Ok(attachment)
}

// --------------------------------------------------------------------------- lectura

fn read_blocking(path: &str) -> Result<Attachment, String> {
    let target = expand_home(path);
    let meta = fs::metadata(&target)
        .map_err(|e| format!("no se puede leer {}: {e}", target.display()))?;
    if !meta.is_file() {
        return Err(format!("{} no es un fichero", target.display()));
    }
    if meta.len() > MAX_ATTACHMENT_BYTES {
        return Err(format!(
            "adjunto demasiado grande (máx. {} MiB)",
            MAX_ATTACHMENT_BYTES / (1024 * 1024)
        ));
    }

    let bytes = fs::read(&target).map_err(|e| format!("no se pudo leer {}: {e}", target.display()))?;
    let mime = detect_mime(&target, &bytes);
    let kind = if mime.starts_with("image/") {
        "image"
    } else if looks_like_text(&bytes) {
        "text"
    } else {
        "file"
    };

    let data_base64 = (kind == "image").then(|| base64_encode(&bytes));
    let text = (kind == "text" && bytes.len() as u64 <= MAX_TEXT_RETURN)
        .then(|| String::from_utf8(bytes.clone()).ok())
        .flatten();

    Ok(Attachment {
        name: target
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_default(),
        path: target.to_string_lossy().to_string(),
        mime,
        size: meta.len(),
        kind: kind.to_string(),
        data_base64,
        text,
    })
}

/// Solo `~` y `~/…` (el mismo criterio de `files.rs`).
fn expand_home(input: &str) -> PathBuf {
    let Some(home) = std::env::var_os("HOME").map(PathBuf::from) else {
        return PathBuf::from(input);
    };
    if input == "~" {
        home
    } else if let Some(rest) = input.strip_prefix("~/") {
        home.join(rest)
    } else {
        PathBuf::from(input)
    }
}

/// Magic bytes primero (es la señal fuerte), después extensión.
fn detect_mime(path: &Path, bytes: &[u8]) -> String {
    if let Some(mime) = magic_mime(bytes) {
        return mime.to_string();
    }
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase())
        .unwrap_or_default();
    if let Some(mime) = mime_for_ext(&ext) {
        return mime.to_string();
    }
    if looks_like_text(bytes) {
        "text/plain".to_string()
    } else {
        "application/octet-stream".to_string()
    }
}

fn magic_mime(bytes: &[u8]) -> Option<&'static str> {
    if bytes.starts_with(&[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A]) {
        return Some("image/png");
    }
    if bytes.starts_with(&[0xFF, 0xD8, 0xFF]) {
        return Some("image/jpeg");
    }
    if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        return Some("image/gif");
    }
    if bytes.starts_with(b"RIFF") && bytes.len() >= 12 && &bytes[8..12] == b"WEBP" {
        return Some("image/webp");
    }
    if bytes.starts_with(b"BM") {
        return Some("image/bmp");
    }
    if bytes.starts_with(b"%PDF") {
        return Some("application/pdf");
    }
    if bytes.starts_with(&[0x50, 0x4B, 0x03, 0x04]) || bytes.starts_with(&[0x50, 0x4B, 0x05, 0x06]) {
        return Some("application/zip");
    }
    None
}

fn mime_for_ext(ext: &str) -> Option<&'static str> {
    match ext {
        "png" => Some("image/png"),
        "jpg" | "jpeg" => Some("image/jpeg"),
        "webp" => Some("image/webp"),
        "gif" => Some("image/gif"),
        "bmp" => Some("image/bmp"),
        "svg" => Some("image/svg+xml"),
        "pdf" => Some("application/pdf"),
        "zip" => Some("application/zip"),
        "json" => Some("application/json"),
        "txt" | "md" | "markdown" => Some("text/plain"),
        _ => None,
    }
}

/// Un NUL o UTF-8 inválido es binario (el mismo criterio de `files.rs`).
fn looks_like_text(bytes: &[u8]) -> bool {
    !bytes.contains(&0) && std::str::from_utf8(bytes).is_ok()
}

/// Base64 estándar sin saltos: basta para el payload de `data:` y evita una dependencia.
fn base64_encode(bytes: &[u8]) -> String {
    const CHARS: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = *chunk.get(1).unwrap_or(&0) as u32;
        let b2 = *chunk.get(2).unwrap_or(&0) as u32;
        let group = (b0 << 16) | (b1 << 8) | b2;
        out.push(CHARS[(group >> 18) as usize & 63] as char);
        out.push(CHARS[(group >> 12) as usize & 63] as char);
        if chunk.len() > 1 {
            out.push(CHARS[(group >> 6) as usize & 63] as char);
        } else {
            out.push('=');
        }
        if chunk.len() > 2 {
            out.push(CHARS[group as usize & 63] as char);
        } else {
            out.push('=');
        }
    }
    out
}

// --------------------------------------------------------------------------- tests

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detecta_mime_por_magic_bytes() {
        assert_eq!(
            detect_mime(Path::new("archivo.bin"), &[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A, 0] ),
            "image/png"
        );
        assert_eq!(detect_mime(Path::new("foto"), &[0xFF, 0xD8, 0xFF, 0x00]), "image/jpeg");
        assert_eq!(detect_mime(Path::new("x"), b"GIF89a\x01"), "image/gif");
        assert_eq!(
            detect_mime(Path::new("x"), b"RIFF\x14\x00\x00\x00WEBPVP"),
            "image/webp"
        );
        assert_eq!(detect_mime(Path::new("x.zip"), b"PK\x03\x04data"), "application/zip");
    }

    #[test]
    fn sin_magic_bytes_usa_la_extension() {
        assert_eq!(detect_mime(Path::new("notas.md"), b"hola"), "text/plain");
        assert_eq!(detect_mime(Path::new("logo.png"), b"no es png"), "image/png");
        assert_eq!(detect_mime(Path::new("sin-ext"), b"\x00\x01\x02"), "application/octet-stream");
    }

    #[test]
    fn binario_no_es_texto() {
        assert!(looks_like_text(b"hola\n"));
        assert!(!looks_like_text(b"txt\x00"));
        assert!(!looks_like_text(&[0xFF, 0xFE, 0x00]));
    }

    #[test]
    fn base64_estandar_sin_saltos() {
        assert_eq!(base64_encode(b""), "");
        assert_eq!(base64_encode(b"f"), "Zg==");
        assert_eq!(base64_encode(b"fo"), "Zm8=");
        assert_eq!(base64_encode(b"foo"), "Zm9v");
        assert_eq!(base64_encode(b"foobar"), "Zm9vYmFy");
    }

    #[test]
    fn rechaza_directorios_y_el_tope() {
        let dir = std::env::temp_dir().join("pi-harness-adjunto-test");
        let _ = fs::create_dir_all(&dir);
        assert!(read_blocking(&dir.display().to_string()).is_err());

        let file = dir.join("notas.bin");
        fs::write(&file, b"hola\n").unwrap();
        let small = read_blocking(&file.display().to_string()).unwrap();
        // Texto UTF-8 sin NUL: `text`, nunca base64.
        assert_eq!(small.kind, "text");
        assert_eq!(small.text.as_deref(), Some("hola\n"));
        assert_eq!(small.data_base64, None);
        assert_eq!(small.size, 5);

        // Un binario con magic de PNG sí devuelve base64.
        let png = dir.join("mini.bin");
        fs::write(&png, [0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A, 0x41]).unwrap();
        let image = read_blocking(&png.display().to_string()).unwrap();
        assert_eq!(image.kind, "image");
        assert_eq!(image.mime, "image/png");
        assert_eq!(image.data_base64.as_deref(), Some("iVBORw0KGgpB"));
    }
}
