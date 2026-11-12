//! Explorador y visor de archivos del workspace (F1 de `docs/plan-file-viewer.md`).
//!
//! Igual que `git.rs` y `pty.rs`, vive en Rust y **no** toca el sidecar de Pi: el panel es
//! del proyecto y los dos motores usan los mismos comandos. La raíz viaja en cada llamada
//! (no hay estado global): se canonicaliza y toda ruta debe quedar dentro.
//!
//! Reglas:
//! - Solo archivos **regulares** de texto (UTF-8). Un NUL o UTF-8 inválido se marcan como
//!   binarios y no se devuelven como texto.
//! - Tope de 1 MiB; al superarlo se devuelve un prefijo y `truncated: true` (solo lectura).
//! - Se conservan el **BOM** y el **CRLF** (se detectan y se devuelven en el payload; el
//!   editor trabaja con `\n`).
//! - Los errores esperables («fuera del workspace», «no existe», «es un directorio»…) viajan
//!   dentro del payload (`error`), no como `Err`, para que la UI los pinte en la pestaña.

use std::fs::{self, OpenOptions};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::UNIX_EPOCH;

use serde::Serialize;

/// Tope de lectura (1 MiB). Coincide con `MAX_TEXT_BYTES` de `src/lib/files.ts`.
const MAX_TEXT_BYTES: u64 = 1024 * 1024;
/// Tope de entradas por directorio.
const MAX_ENTRIES: usize = 2000;
/// Tope de bytes que se aceptan al guardar (el texto lógico ya está limitado a 1 MiB;
/// un archivo CRLF puede ocupar hasta el doble).
const MAX_WRITE_BYTES: u64 = 2 * MAX_TEXT_BYTES + 3;
/// Contador para nombres de temporales sin filtrar el nombre del destino.
static TEMP_COUNTER: AtomicU64 = AtomicU64::new(0);

/// Directorios que el árbol oculta por defecto (decisión D-V11 del plan).
const IGNORED_DIRS: &[&str] = &[
    ".git",
    ".hg",
    ".svn",
    "node_modules",
    "target",
    "dist",
    "build",
    ".next",
    ".nuxt",
    "out",
    "coverage",
    ".venv",
    "venv",
    "__pycache__",
    ".mypy_cache",
    ".pytest_cache",
    ".turbo",
    ".cache",
];

// --------------------------------------------------------------------------- tipos

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FsListing {
    /// Ruta absoluta y canonicalizada del directorio listado.
    pub path: String,
    /// Ruta relativa a la raíz del workspace (con `/`).
    pub rel: String,
    pub entries: Vec<FsEntry>,
    /// Había más de `MAX_ENTRIES` entradas.
    pub truncated: bool,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FsEntry {
    pub name: String,
    /// Ruta absoluta (el padre está canonicalizado; el nombre no).
    pub path: String,
    pub rel: String,
    pub dir: bool,
    pub size: u64,
    /// Es un enlace simbólico (aunque el destino sea un directorio).
    pub symlink: bool,
    /// Está en la lista de directorios ignorados.
    pub ignored: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FsFile {
    pub path: String,
    pub rel: String,
    /// Texto normalizado a `\n` (vacío si es binario o hay error).
    pub text: String,
    /// Tamaño real del archivo, aunque la lectura se haya truncado.
    pub size: u64,
    /// `mtime` en epoch ms (para detectar conflictos al guardar en F2).
    pub mtime_ms: i64,
    pub truncated: bool,
    pub binary: bool,
    /// `"lf"` o `"crlf"` (el EOL que había en disco).
    pub eol: String,
    pub bom: bool,
    pub error: Option<String>,
}


#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FsSave {
    pub ok: bool,
    pub conflict: bool,
    pub mtime_ms: Option<i64>,
    pub size: Option<u64>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FsFind {
    pub entries: Vec<FsEntry>,
    pub truncated: bool,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FsStat {
    pub path: String,
    pub rel: String,
    pub exists: bool,
    pub is_file: bool,
    pub size: u64,
    pub mtime_ms: i64,
    pub error: Option<String>,
}

// --------------------------------------------------------------------------- comandos

#[tauri::command]
pub async fn fs_list(root: String, path: String) -> Result<FsListing, String> {
    let log_root = root.clone();
    let log_path = path.clone();
    let listing = tauri::async_runtime::spawn_blocking(move || list_blocking(&root, &path))
        .await
        .map_err(|e| format!("lista de archivos interrumpida: {e}"))?;
    // Diagnóstico sin contenido: solo rutas, número de entradas y error esperable.
    eprintln!(
        "[files] list root={log_root} path={log_path} entries={} truncated={} err={:?}",
        listing.entries.len(),
        listing.truncated,
        listing.error
    );
    Ok(listing)
}

#[tauri::command]
pub async fn fs_read(root: String, path: String) -> Result<FsFile, String> {
    let log_root = root.clone();
    let log_path = path.clone();
    let file = tauri::async_runtime::spawn_blocking(move || read_blocking(&root, &path))
        .await
        .map_err(|e| format!("lectura interrumpida: {e}"))?;
    eprintln!(
        "[files] read root={log_root} path={log_path} bytes={} truncated={} binary={} err={:?}",
        file.text.len(),
        file.truncated,
        file.binary,
        file.error
    );
    Ok(file)
}


#[tauri::command]
pub async fn fs_write(
    root: String,
    path: String,
    contents: String,
    eol: String,
    bom: bool,
    base_mtime_ms: Option<i64>,
    force: Option<bool>,
) -> Result<FsSave, String> {
    let log_root = root.clone();
    let log_path = path.clone();
    let saved = tauri::async_runtime::spawn_blocking(move || {
        write_blocking(
            &root,
            &path,
            &contents,
            &eol,
            bom,
            base_mtime_ms,
            force.unwrap_or(false),
        )
    })
    .await
    .map_err(|e| format!("guardado interrumpido: {e}"))?;
    eprintln!(
        "[files] write root={log_root} path={log_path} ok={} conflict={} size={:?} err={:?}",
        saved.ok, saved.conflict, saved.size, saved.error
    );
    Ok(saved)
}

#[tauri::command]
pub async fn fs_create(root: String, path: String) -> Result<FsSave, String> {
    let log_root = root.clone();
    let log_path = path.clone();
    let saved = tauri::async_runtime::spawn_blocking(move || create_blocking(&root, &path))
        .await
        .map_err(|e| format!("creación interrumpida: {e}"))?;
    eprintln!(
        "[files] create root={log_root} path={log_path} ok={} err={:?}",
        saved.ok, saved.error
    );
    Ok(saved)
}

#[tauri::command]
pub async fn fs_find(
    root: String,
    query: String,
    limit: Option<usize>,
) -> Result<FsFind, String> {
    tauri::async_runtime::spawn_blocking(move || find_blocking(&root, &query, limit))
        .await
        .map_err(|e| format!("búsqueda interrumpida: {e}"))
}

#[tauri::command]
pub async fn fs_stat(root: String, path: String) -> Result<FsStat, String> {
    tauri::async_runtime::spawn_blocking(move || stat_blocking(&root, &path))
        .await
        .map_err(|e| format!("stat interrumpido: {e}"))
}

// --------------------------------------------------------------------------- rutas

/// El workspace por defecto de Pi es `"~"`: el sidecar lo expande a HOME, así que el
/// backend de archivos hace lo mismo (solo `~` y `~/…`, nunca `~usuario`).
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

fn root_of(root: &str) -> Result<PathBuf, String> {
    let path = fs::canonicalize(expand_home(root))
        .map_err(|_| format!("el workspace no existe: {root}"))?;
    if !path.is_dir() {
        return Err(format!("el workspace no es un directorio: {}", path.display()));
    }
    Ok(path)
}

/// La ruta debe existir y, tras resolver enlaces, seguir dentro de `root`.
fn existing_in_root(root: &Path, input: &str) -> Result<PathBuf, String> {
    // `~` también en la ruta pedida (p. ej. una tarjeta de herramienta con `~/x`).
    let raw = expand_home(input);
    let joined = if raw.is_absolute() { raw } else { root.join(raw) };
    let canon = fs::canonicalize(&joined).map_err(|_| format!("no existe: {}", joined.display()))?;
    if !canon.starts_with(root) {
        return Err(format!("fuera del workspace: {}", canon.display()));
    }
    Ok(canon)
}

/// Para escribir: el padre debe existir dentro de root y el destino no puede ser un
/// enlace simbólico (un `rename` sobre el enlace sustituiría el enlace, no el destino,
/// pero se rechaza igualmente para no escribir nunca a través de él).
fn writable_in_root(root: &Path, input: &str) -> Result<PathBuf, String> {
    let raw = expand_home(input);
    let joined = if raw.is_absolute() { raw } else { root.join(raw) };
    let parent = joined
        .parent()
        .ok_or_else(|| format!("ruta sin padre: {}", joined.display()))?;
    let parent = fs::canonicalize(parent)
        .map_err(|_| format!("no existe el directorio: {}", parent.display()))?;
    if !parent.starts_with(root) {
        return Err(format!("fuera del workspace: {}", parent.display()));
    }
    let name = joined
        .file_name()
        .ok_or_else(|| format!("ruta sin nombre de archivo: {}", joined.display()))?;
    let name_text = name.to_string_lossy();
    if name_text == "." || name_text == ".." {
        return Err(format!("nombre de archivo no válido: {name_text}"));
    }
    let target = parent.join(name);
    if let Ok(meta) = fs::symlink_metadata(&target) {
        if meta.file_type().is_symlink() {
            return Err(format!("no se escribe a través de un enlace: {}", target.display()));
        }
    }
    Ok(target)
}

fn rel_of(root: &Path, path: &Path) -> String {
    path.strip_prefix(root)
        .unwrap_or(path)
        .to_string_lossy()
        .replace('\\', "/")
}

fn mtime_ms(meta: &fs::Metadata) -> i64 {
    meta.modified()
        .ok()
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .map(|duration| duration.as_millis() as i64)
        .unwrap_or(0)
}

fn file_error(path: &str, message: String) -> FsFile {
    FsFile {
        path: path.to_string(),
        rel: String::new(),
        text: String::new(),
        size: 0,
        mtime_ms: 0,
        truncated: false,
        binary: false,
        eol: "lf".to_string(),
        bom: false,
        error: Some(message),
    }
}

// --------------------------------------------------------------------------- listado

fn list_blocking(root: &str, path: &str) -> FsListing {
    let fail = |message: String| FsListing {
        path: path.to_string(),
        rel: String::new(),
        entries: Vec::new(),
        truncated: false,
        error: Some(message),
    };

    let root = match root_of(root) {
        Ok(root) => root,
        Err(error) => return fail(error),
    };
    let dir = if path.is_empty() || path == "." {
        root.clone()
    } else {
        match existing_in_root(&root, path) {
            Ok(dir) => dir,
            Err(error) => return fail(error),
        }
    };
    if !dir.is_dir() {
        return fail(format!("no es un directorio: {}", dir.display()));
    }

    let read = match fs::read_dir(&dir) {
        Ok(read) => read,
        Err(error) => return fail(format!("no se pudo leer {}: {error}", dir.display())),
    };

    let mut entries = Vec::new();
    let mut truncated = false;
    for item in read {
        if entries.len() >= MAX_ENTRIES {
            truncated = true;
            break;
        }
        let Ok(item) = item else { continue };
        let entry_path = item.path();
        let name = item.file_name().to_string_lossy().to_string();

        // `DirEntry::metadata` no sigue enlaces; para un enlace se consulta el destino
        // solo para saber si es carpeta (el frontend nunca lo expande).
        let (symlink, target) = match item.metadata() {
            Ok(meta) => {
                let symlink = meta.file_type().is_symlink();
                let target = if symlink {
                    fs::metadata(&entry_path).ok()
                } else {
                    Some(meta)
                };
                (symlink, target)
            }
            Err(_) => (false, None),
        };
        let is_dir = target.as_ref().map(|meta| meta.is_dir()).unwrap_or(false);
        let size = target.as_ref().map(|meta| meta.len()).unwrap_or(0);
        let ignored = is_dir && IGNORED_DIRS.iter().any(|dir| dir.eq_ignore_ascii_case(&name));

        entries.push(FsEntry {
            name,
            path: entry_path.to_string_lossy().to_string(),
            rel: rel_of(&root, &entry_path),
            dir: is_dir,
            size,
            symlink,
            ignored,
        });
    }

    entries.sort_by(|a, b| {
        b.dir
            .cmp(&a.dir)
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
            .then_with(|| a.name.cmp(&b.name))
    });

    FsListing {
        path: dir.to_string_lossy().to_string(),
        rel: rel_of(&root, &dir),
        entries,
        truncated,
        error: None,
    }
}

// --------------------------------------------------------------------------- lectura

fn read_blocking(root: &str, path: &str) -> FsFile {
    let root = match root_of(root) {
        Ok(root) => root,
        Err(error) => return file_error(path, error),
    };
    let target = match existing_in_root(&root, path) {
        Ok(target) => target,
        Err(error) => return file_error(path, error),
    };
    let rel = rel_of(&root, &target);
    let meta = match fs::metadata(&target) {
        Ok(meta) => meta,
        Err(error) => {
            return file_error(path, format!("no se pudo leer {}: {error}", target.display()))
        }
    };
    if !meta.is_file() {
        return file_error(path, format!("no es un archivo: {}", target.display()));
    }

    let size = meta.len();
    let modified = mtime_ms(&meta);
    let mut file = match fs::File::open(&target) {
        Ok(file) => file,
        Err(error) => {
            return file_error(path, format!("no se pudo abrir {}: {error}", target.display()))
        }
    };
    let mut bytes = Vec::new();
    if let Err(error) = (&mut file).take(MAX_TEXT_BYTES + 1).read_to_end(&mut bytes) {
        return file_error(path, format!("no se pudo leer {}: {error}", target.display()));
    }

    let truncated = bytes.len() as u64 > MAX_TEXT_BYTES;
    if truncated {
        bytes.truncate(MAX_TEXT_BYTES as usize);
    }

    let binary_payload = || FsFile {
        path: target.to_string_lossy().to_string(),
        rel: rel.clone(),
        text: String::new(),
        size,
        mtime_ms: modified,
        truncated,
        binary: true,
        eol: "lf".to_string(),
        bom: false,
        error: None,
    };

    if bytes.contains(&0) {
        return binary_payload();
    }

    let mut text = match String::from_utf8(bytes) {
        Ok(text) => text,
        Err(error) => {
            let utf8 = error.utf8_error();
            // Si el corte por tamaño partió un carácter, se recorta al último válido.
            // Cualquier otro byte inválido en medio es un archivo binario (p. ej. Latin-1).
            if truncated && utf8.error_len().is_none() {
                let valid = utf8.valid_up_to();
                let bytes = error.into_bytes();
                match String::from_utf8(bytes[..valid].to_vec()) {
                    Ok(text) => text,
                    Err(_) => return binary_payload(),
                }
            } else {
                return binary_payload();
            }
        }
    };

    let mut bom = false;
    if text.starts_with('\u{feff}') {
        text.replace_range(..'\u{feff}'.len_utf8(), "");
        bom = true;
    }

    let crlf = text.matches("\r\n").count();
    let lf = text.matches('\n').count().saturating_sub(crlf);
    let eol = if crlf > lf { "crlf" } else { "lf" };
    if crlf > 0 {
        text = text.replace("\r\n", "\n");
    }

    FsFile {
        path: target.to_string_lossy().to_string(),
        rel,
        text,
        size,
        mtime_ms: modified,
        truncated,
        binary: false,
        eol: eol.to_string(),
        bom,
        error: None,
    }
}

// --------------------------------------------------------------------------- escritura

fn encode_text(contents: &str, eol: &str, bom: bool) -> Vec<u8> {
    // El editor normaliza a LF; se vuelve a pasar a CRLF si el archivo original lo era.
    let normalized = contents.replace("\r\n", "\n");
    let mut bytes = if eol == "crlf" {
        let mut out = Vec::with_capacity(normalized.len() + normalized.len() / 16 + 3);
        for byte in normalized.bytes() {
            if byte == b'\n' {
                out.push(b'\r');
            }
            out.push(byte);
        }
        out
    } else {
        normalized.into_bytes()
    };
    if bom {
        bytes.splice(0..0, [0xEF, 0xBB, 0xBF]);
    }
    bytes
}

fn write_temp_and_rename(
    temp: &Path,
    target: &Path,
    bytes: &[u8],
    permissions: Option<fs::Permissions>,
) -> Result<(), String> {
    let mut options = OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut file = options
        .open(temp)
        .map_err(|error| format!("no se pudo crear el temporal: {error}"))?;
    let write = (|| -> std::io::Result<()> {
        file.write_all(bytes)?;
        file.sync_all()
    })();
    drop(file);
    if let Err(error) = write {
        let _ = fs::remove_file(temp);
        return Err(format!("no se pudo escribir el temporal: {error}"));
    }

    if let Some(permissions) = permissions {
        if let Err(error) = fs::set_permissions(temp, permissions) {
            let _ = fs::remove_file(temp);
            return Err(format!("no se pudieron conservar los permisos: {error}"));
        }
    } else {
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            if let Err(error) = fs::set_permissions(temp, fs::Permissions::from_mode(0o644)) {
                let _ = fs::remove_file(temp);
                return Err(format!("no se pudieron fijar los permisos: {error}"));
            }
        }
    }

    fs::rename(temp, target).map_err(|error| {
        let _ = fs::remove_file(temp);
        format!("no se pudo reemplazar {}: {error}", target.display())
    })
}

fn write_blocking(
    root: &str,
    path: &str,
    contents: &str,
    eol: &str,
    bom: bool,
    base_mtime_ms: Option<i64>,
    force: bool,
) -> FsSave {
    let fail = |error: String| FsSave {
        ok: false,
        conflict: false,
        mtime_ms: None,
        size: None,
        error: Some(error),
    };
    let conflict = |reason: &str| FsSave {
        ok: false,
        conflict: true,
        mtime_ms: None,
        size: None,
        error: Some(reason.to_string()),
    };

    let root = match root_of(root) {
        Ok(root) => root,
        Err(error) => return fail(error),
    };
    let target = match writable_in_root(&root, path) {
        Ok(target) => target,
        Err(error) => return fail(error),
    };

    let existing = match fs::metadata(&target) {
        Ok(meta) => {
            if !meta.is_file() {
                return fail(format!("no es un archivo: {}", target.display()));
            }
            Some(meta)
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => None,
        Err(error) => {
            return fail(format!("no se pudo consultar {}: {error}", target.display()))
        }
    };

    if !force {
        if let Some(base) = base_mtime_ms {
            match &existing {
                None => return conflict("el archivo ya no existe"),
                Some(meta) => {
                    if mtime_ms(meta) != base {
                        return conflict("el archivo cambió en disco");
                    }
                }
            }
        }
    }

    // Un archivo de solo lectura no se puede reemplazar aunque el directorio sea escribible
    // (el `rename` atómico sí lo permitiría). Se comprueba abriéndolo para escritura, lo que
    // respeta ACLs y propietario; no se trunca ni se modifica.
    if existing.is_some() {
        match OpenOptions::new().write(true).open(&target) {
            Ok(file) => drop(file),
            Err(error) if error.kind() == std::io::ErrorKind::PermissionDenied => {
                return fail(format!("el archivo es de solo lectura: {}", target.display()))
            }
            Err(error) => {
                return fail(format!("no se puede escribir {}: {error}", target.display()))
            }
        }
    }

    if contents.len() as u64 > MAX_TEXT_BYTES {
        return fail(format!(
            "el texto supera el límite de {} KiB",
            MAX_TEXT_BYTES / 1024
        ));
    }
    let bytes = encode_text(contents, eol, bom);
    if bytes.len() as u64 > MAX_WRITE_BYTES {
        return fail("el archivo final supera el límite de escritura".to_string());
    }

    let parent = match target.parent() {
        Some(parent) => parent,
        None => return fail("ruta sin directorio padre".to_string()),
    };
    let temp = parent.join(format!(
        ".pi-harness-{}-{}.tmp",
        std::process::id(),
        TEMP_COUNTER.fetch_add(1, Ordering::SeqCst)
    ));
    let permissions = existing.as_ref().map(|meta| meta.permissions());
    if let Err(error) = write_temp_and_rename(&temp, &target, &bytes, permissions) {
        return fail(error);
    }

    match fs::metadata(&target) {
        Ok(meta) => FsSave {
            ok: true,
            conflict: false,
            mtime_ms: Some(mtime_ms(&meta)),
            size: Some(meta.len()),
            error: None,
        },
        Err(error) => fail(format!("se guardó, pero no se pudo releer: {error}")),
    }
}

fn create_blocking(root: &str, path: &str) -> FsSave {
    let fail = |error: String| FsSave {
        ok: false,
        conflict: false,
        mtime_ms: None,
        size: None,
        error: Some(error),
    };
    let root = match root_of(root) {
        Ok(root) => root,
        Err(error) => return fail(error),
    };
    let target = match writable_in_root(&root, path) {
        Ok(target) => target,
        Err(error) => return fail(error),
    };
    if target.exists() {
        return fail(format!("ya existe: {}", target.display()));
    }

    let mut options = OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o644);
    }
    if let Err(error) = options.open(&target) {
        return fail(format!("no se pudo crear {}: {error}", target.display()));
    }
    match fs::metadata(&target) {
        Ok(meta) => FsSave {
            ok: true,
            conflict: false,
            mtime_ms: Some(mtime_ms(&meta)),
            size: Some(meta.len()),
            error: None,
        },
        Err(error) => fail(format!("se creó, pero no se pudo releer: {error}")),
    }
}

fn stat_blocking(root: &str, path: &str) -> FsStat {
    let fail = |error: String| FsStat {
        path: path.to_string(),
        rel: String::new(),
        exists: false,
        is_file: false,
        size: 0,
        mtime_ms: 0,
        error: Some(error),
    };
    let root = match root_of(root) {
        Ok(root) => root,
        Err(error) => return fail(error),
    };
    let target = match writable_in_root(&root, path) {
        Ok(target) => target,
        Err(error) => return fail(error),
    };
    match fs::metadata(&target) {
        Ok(meta) => FsStat {
            path: target.to_string_lossy().to_string(),
            rel: rel_of(&root, &target),
            exists: true,
            is_file: meta.is_file(),
            size: meta.len(),
            mtime_ms: mtime_ms(&meta),
            error: None,
        },
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => FsStat {
            path: target.to_string_lossy().to_string(),
            rel: rel_of(&root, &target),
            exists: false,
            is_file: false,
            size: 0,
            mtime_ms: 0,
            error: None,
        },
        Err(error) => fail(format!("no se pudo consultar {}: {error}", target.display())),
    }
}

fn find_blocking(root: &str, query: &str, limit: Option<usize>) -> FsFind {
    let query = query.trim().to_lowercase();
    if query.is_empty() {
        return FsFind::default();
    }
    let root = match root_of(root) {
        Ok(root) => root,
        Err(error) => {
            return FsFind {
                entries: Vec::new(),
                truncated: false,
                error: Some(error),
            }
        }
    };
    let limit = limit.unwrap_or(200).clamp(1, 500);
    let mut results = Vec::new();
    let mut truncated = false;
    let mut visited = 0usize;
    let mut stack = vec![(root.clone(), 0usize)];

    while let Some((dir, depth)) = stack.pop() {
        if depth > 20 {
            continue;
        }
        let Ok(entries) = fs::read_dir(&dir) else {
            continue;
        };
        for item in entries {
            visited += 1;
            if visited > 20_000 {
                truncated = true;
                break;
            }
            let Ok(item) = item else {
                continue;
            };
            let path = item.path();
            let meta = match item.metadata() {
                Ok(meta) => meta,
                Err(_) => continue,
            };
            if meta.file_type().is_symlink() {
                continue;
            }
            let name = item.file_name().to_string_lossy().to_string();
            if meta.is_dir() {
                if IGNORED_DIRS.iter().any(|ignored| ignored.eq_ignore_ascii_case(&name)) {
                    continue;
                }
                stack.push((path, depth + 1));
                continue;
            }
            if !meta.is_file() {
                continue;
            }
            let rel = rel_of(&root, &path);
            if rel.to_lowercase().contains(&query) {
                results.push(FsEntry {
                    name,
                    path: path.to_string_lossy().to_string(),
                    rel,
                    dir: false,
                    size: meta.len(),
                    symlink: false,
                    ignored: false,
                });
                if results.len() >= limit {
                    truncated = true;
                    break;
                }
            }
        }
        if truncated {
            break;
        }
    }

    results.sort_by(|a, b| {
        a.rel
            .len()
            .cmp(&b.rel.len())
            .then_with(|| a.rel.cmp(&b.rel))
    });
    FsFind {
        entries: results,
        truncated,
        error: None,
    }
}

// --------------------------------------------------------------------------- tests

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};

    static COUNTER: AtomicUsize = AtomicUsize::new(0);

    fn temp_dir(tag: &str) -> PathBuf {
        let n = COUNTER.fetch_add(1, Ordering::SeqCst);
        let dir = std::env::temp_dir().join(format!(
            "pi-harness-files-{}-{}-{}",
            std::process::id(),
            tag,
            n
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).expect("crear directorio temporal");
        dir
    }

    fn write(dir: &Path, rel: &str, bytes: &[u8]) {
        let path = dir.join(rel);
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).expect("crear padres");
        }
        fs::write(path, bytes).expect("escribir archivo de prueba");
    }

    fn root_str(dir: &Path) -> String {
        dir.to_string_lossy().to_string()
    }

    #[test]
    fn expand_home_solo_expande_tilde() {
        let home = std::env::var_os("HOME").map(PathBuf::from);
        if let Some(home) = home {
            assert_eq!(expand_home("~"), home);
            assert_eq!(expand_home("~/a/b"), home.join("a/b"));
        }
        assert_eq!(expand_home("/tmp/x"), PathBuf::from("/tmp/x"));
        assert_eq!(expand_home("~usuario"), PathBuf::from("~usuario"));
    }

    #[test]
    fn root_tilde_es_home() {
        let Some(home) = std::env::var_os("HOME").map(PathBuf::from) else {
            return;
        };
        let expected = fs::canonicalize(home).expect("home canonicalizado");
        let root = root_of("~").expect("root_of(~)");
        assert_eq!(root, expected);
    }

    #[test]
    fn rutas_dentro_y_fuera_del_workspace() {
        let dir = temp_dir("rutas");
        write(&dir, "nested/a.txt", b"hola");
        let outside = temp_dir("fuera");
        write(&outside, "secreto.txt", b"no");

        let root = root_of(&root_str(&dir)).expect("raíz");
        assert!(existing_in_root(&root, "nested/a.txt").is_ok());
        assert!(existing_in_root(&root, &dir.join("nested/a.txt").to_string_lossy()).is_ok());
        assert!(existing_in_root(&root, "../fuera/secreto.txt").is_err());
        assert!(existing_in_root(&root, &outside.join("secreto.txt").to_string_lossy()).is_err());

        #[cfg(unix)]
        {
            use std::os::unix::fs::symlink;
            let link = dir.join("link-fuera");
            symlink(outside.join("secreto.txt"), &link).expect("crear enlace");
            assert!(existing_in_root(&root, "link-fuera").is_err());
        }

        let _ = fs::remove_dir_all(&dir);
        let _ = fs::remove_dir_all(&outside);
    }

    #[test]
    fn listado_ordena_marca_ignorados_y_respeta_la_raiz() {
        let dir = temp_dir("listado");
        write(&dir, "b.txt", b"b");
        write(&dir, "a.txt", b"a");
        write(&dir, "src/main.rs", b"fn main() {}");
        write(&dir, "node_modules/pkg/index.js", b"x");

        let listing = list_blocking(&root_str(&dir), "");
        assert!(listing.error.is_none(), "{:?}", listing.error);
        assert_eq!(listing.rel, "");
        let names: Vec<&str> = listing.entries.iter().map(|e| e.name.as_str()).collect();
        assert_eq!(names, vec!["node_modules", "src", "a.txt", "b.txt"]);
        assert!(listing.entries[0].ignored);
        assert!(listing.entries[0].dir);
        assert!(!listing.entries[2].dir);

        let sub = list_blocking(&root_str(&dir), "src");
        assert_eq!(sub.rel, "src");
        assert_eq!(sub.entries.len(), 1);
        assert_eq!(sub.entries[0].name, "main.rs");

        let not_dir = list_blocking(&root_str(&dir), "a.txt");
        assert!(not_dir.error.is_some());
    }

    #[test]
    fn listado_marca_enlaces_sin_expandirlos() {
        #[cfg(unix)]
        {
            use std::os::unix::fs::symlink;
            let dir = temp_dir("enlaces");
            write(&dir, "src/main.rs", b"fn main() {}");
            symlink(dir.join("src"), dir.join("link-dir")).expect("enlace");
            symlink(dir.join("no-existe"), dir.join("link-roto")).expect("enlace roto");

            let listing = list_blocking(&root_str(&dir), "");
            let link = listing.entries.iter().find(|e| e.name == "link-dir").expect("link-dir");
            assert!(link.symlink);
            assert!(link.dir);

            let broken = listing.entries.iter().find(|e| e.name == "link-roto").expect("link-roto");
            assert!(broken.symlink);
            assert!(!broken.dir);

            let _ = fs::remove_dir_all(&dir);
        }
    }

    #[test]
    fn lectura_detecta_bom_y_crlf() {
        let dir = temp_dir("bom");
        write(&dir, "crlf.txt", b"\xEF\xBB\xBFuno\r\ndos\r\n");
        let file = read_blocking(&root_str(&dir), "crlf.txt");
        assert!(file.error.is_none(), "{:?}", file.error);
        assert!(file.bom);
        assert_eq!(file.eol, "crlf");
        assert_eq!(file.text, "uno\ndos\n");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn lectura_detecta_binarios() {
        let dir = temp_dir("binarios");
        write(&dir, "nul.dat", b"hola\0mundo");
        let nul = read_blocking(&root_str(&dir), "nul.dat");
        assert!(nul.binary);
        assert!(nul.text.is_empty());

        // 0xFF no es UTF-8 válido y no está al final por un corte de tamaño.
        write(&dir, "latin1.txt", &[0x68, 0x6f, 0x6c, 0x61, 0xFF, 0x0A]);
        let latin = read_blocking(&root_str(&dir), "latin1.txt");
        assert!(latin.binary);
        assert!(latin.text.is_empty());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn lectura_trunca_en_frontera_de_caracter() {
        let dir = temp_dir("truncado");
        let mut bytes = vec![b'a'; MAX_TEXT_BYTES as usize - 1];
        bytes.extend_from_slice("á".as_bytes()); // 2 bytes: el corte en MAX parte el carácter
        assert_eq!(bytes.len() as u64, MAX_TEXT_BYTES + 1);
        write(&dir, "grande.txt", &bytes);

        let file = read_blocking(&root_str(&dir), "grande.txt");
        assert!(file.error.is_none(), "{:?}", file.error);
        assert!(file.truncated);
        assert!(!file.binary);
        assert_eq!(file.text.len() as u64, MAX_TEXT_BYTES - 1);
        assert!(file.text.bytes().all(|b| b == b'a'));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn listado_respeta_el_tope() {
        let dir = temp_dir("tope");
        for index in 0..MAX_ENTRIES + 1 {
            write(&dir, &format!("f{index:04}.txt"), b"x");
        }
        let listing = list_blocking(&root_str(&dir), "");
        assert!(listing.truncated);
        assert_eq!(listing.entries.len(), MAX_ENTRIES);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn escritura_conflicto_no_toca_el_archivo() {
        let dir = temp_dir("conflicto");
        write(&dir, "a.txt", b"uno\n");
        let root = root_str(&dir);
        let before = read_blocking(&root, "a.txt");
        let base = before.mtime_ms;

        let saved = write_blocking(&root, "a.txt", "dos\n", "lf", false, Some(base.saturating_sub(1)), false);
        assert!(!saved.ok);
        assert!(saved.conflict);
        assert_eq!(fs::read(dir.join("a.txt")).unwrap(), b"uno\n");

        let saved = write_blocking(&root, "a.txt", "dos\n", "lf", false, Some(base), false);
        assert!(saved.ok, "{:?}", saved.error);
        assert_eq!(fs::read(dir.join("a.txt")).unwrap(), b"dos\n");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn escritura_conserva_crlf_bom_y_modo() {
        let dir = temp_dir("crlf-bom");
        write(&dir, "crlf.txt", b"\xEF\xBB\xBFuno\r\ndos\r\n");
        let root = root_str(&dir);
        let before = read_blocking(&root, "crlf.txt");
        assert!(before.bom);
        assert_eq!(before.eol, "crlf");

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(dir.join("crlf.txt"), fs::Permissions::from_mode(0o640))
                .expect("chmod");
        }

        let saved = write_blocking(
            &root,
            "crlf.txt",
            "tres\ncuatro\n",
            "crlf",
            true,
            Some(before.mtime_ms),
            false,
        );
        assert!(saved.ok, "{:?}", saved.error);
        assert_eq!(
            fs::read(dir.join("crlf.txt")).unwrap(),
            b"\xEF\xBB\xBFtres\r\ncuatro\r\n"
        );

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = fs::metadata(dir.join("crlf.txt"))
                .unwrap()
                .permissions()
                .mode()
                & 0o777;
            assert_eq!(mode, 0o640);
        }

        let after = read_blocking(&root, "crlf.txt");
        assert!(after.bom);
        assert_eq!(after.eol, "crlf");
        assert_eq!(after.text, "tres\ncuatro\n");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn escritura_force_y_sin_temporales() {
        let dir = temp_dir("force");
        write(&dir, "a.txt", b"uno\n");
        let root = root_str(&dir);
        let before = read_blocking(&root, "a.txt");
        // Otro proceso cambia el archivo después de abrirlo.
        fs::write(dir.join("a.txt"), b"externo\n").expect("escritura externa");

        // Base anterior a la escritura externa: el conflicto no depende de la resolución
        // de la mtime del sistema de archivos.
        let conflict = write_blocking(
            &root,
            "a.txt",
            "mio\n",
            "lf",
            false,
            Some(before.mtime_ms.saturating_sub(1)),
            false,
        );
        assert!(conflict.conflict);
        assert_eq!(fs::read(dir.join("a.txt")).unwrap(), b"externo\n");

        let forced = write_blocking(&root, "a.txt", "mio\n", "lf", false, Some(before.mtime_ms), true);
        assert!(forced.ok, "{:?}", forced.error);
        assert_eq!(fs::read(dir.join("a.txt")).unwrap(), b"mio\n");

        let leftovers: Vec<String> = fs::read_dir(&dir)
            .unwrap()
            .filter_map(|entry| entry.ok())
            .map(|entry| entry.file_name().to_string_lossy().to_string())
            .filter(|name| name.ends_with(".tmp"))
            .collect();
        assert!(leftovers.is_empty(), "{leftovers:?}");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn escritura_rechaza_enlace_final() {
        #[cfg(unix)]
        {
            use std::os::unix::fs::symlink;
            let dir = temp_dir("write-link");
            write(&dir, "real.txt", b"real\n");
            symlink(dir.join("real.txt"), dir.join("link.txt")).expect("enlace");
            let root = root_str(&dir);
            let saved = write_blocking(&root, "link.txt", "malo\n", "lf", false, None, true);
            assert!(!saved.ok);
            assert_eq!(fs::read(dir.join("real.txt")).unwrap(), b"real\n");
            let _ = fs::remove_dir_all(&dir);
        }
    }

    #[test]
    fn escritura_rechaza_archivo_sin_permiso_de_escritura() {
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let dir = temp_dir("readonly");
            write(&dir, "solo-lectura.txt", b"original\n");
            fs::set_permissions(
                dir.join("solo-lectura.txt"),
                fs::Permissions::from_mode(0o444),
            )
            .expect("chmod 444");
            let root = root_str(&dir);
            let before = read_blocking(&root, "solo-lectura.txt");
            let saved = write_blocking(
                &root,
                "solo-lectura.txt",
                "nuevo\n",
                "lf",
                false,
                Some(before.mtime_ms),
                false,
            );
            assert!(!saved.ok);
            assert!(!saved.conflict);
            assert_eq!(
                fs::read(dir.join("solo-lectura.txt")).unwrap(),
                b"original\n"
            );
            let _ = fs::set_permissions(
                dir.join("solo-lectura.txt"),
                fs::Permissions::from_mode(0o644),
            );
            let _ = fs::remove_dir_all(&dir);
        }
    }

    #[test]
    fn crear_no_sobrescribe() {
        let dir = temp_dir("crear");
        let root = root_str(&dir);
        let created = create_blocking(&root, "nuevo.txt");
        assert!(created.ok, "{:?}", created.error);
        assert_eq!(fs::read(dir.join("nuevo.txt")).unwrap(), b"");

        let again = create_blocking(&root, "nuevo.txt");
        assert!(!again.ok);
        assert_eq!(fs::read(dir.join("nuevo.txt")).unwrap(), b"");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn stat_detecta_borrado() {
        let dir = temp_dir("stat");
        write(&dir, "a.txt", b"hola\n");
        let root = root_str(&dir);
        let before = read_blocking(&root, "a.txt");
        let stat = stat_blocking(&root, "a.txt");
        assert!(stat.exists);
        assert!(stat.is_file);
        assert_eq!(stat.mtime_ms, before.mtime_ms);

        fs::remove_file(dir.join("a.txt")).expect("borrar");
        let after = stat_blocking(&root, "a.txt");
        assert!(!after.exists);
        assert!(after.error.is_none(), "{:?}", after.error);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn find_poda_ignorados_y_respeta_limite() {
        let dir = temp_dir("find");
        write(&dir, "src/app.ts", b"a");
        write(&dir, "src/main.rs", b"b");
        write(&dir, "docs/app.md", b"c");
        write(&dir, "node_modules/secret-app.js", b"d");
        let root = root_str(&dir);

        let found = find_blocking(&root, "app", None);
        assert!(found.error.is_none(), "{:?}", found.error);
        let rels: Vec<&str> = found.entries.iter().map(|entry| entry.rel.as_str()).collect();
        assert_eq!(rels, vec!["src/app.ts", "docs/app.md"]);

        let hidden = find_blocking(&root, "secret", None);
        assert!(hidden.entries.is_empty());

        let limited = find_blocking(&root, "src", Some(1));
        assert_eq!(limited.entries.len(), 1);
        assert!(limited.truncated);

        let empty = find_blocking(&root, "", None);
        assert!(empty.entries.is_empty());
        let _ = fs::remove_dir_all(&dir);
    }
}
