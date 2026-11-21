//! Cuarto motor (MLX), fase **M2**: descarga de modelos ficha a ficha desde la API de
//! Hugging Face, escribiendo en la caché estándar (D3-A).
//!
//! Reglas del plan (`docs/plan-catalogo-mlx.md` §4, §5, D3-A, §17):
//! - la caché es la **estándar de HF** y está compartida con otras herramientas: aquí solo se
//!   escribe lo nuestro (`blobs/<digest>`, el enlace del snapshot y el `.incomplete` propio);
//!   nunca se borra lo ajeno;
//! - el `revision` del catálogo es fijado: se descarga siempre esa revisión, y el registro
//!   `verified.json` va por `<repo>@<revision>`;
//! - los ficheros LFS se nombran por **SHA-256** y se verifican; los pequeños se nombran por
//!   el `oid` de git (sha1, no un digest), así que ahí solo se puede comprobar el tamaño;
//! - el espacio libre se comprueba **antes** de bajar nada, y hay un tope por fichero;
//! - si existe `<digest>.incomplete` se reanuda con `Range` (206 → seguir, 200 → empezar de
//!   cero, porque el servidor ignoró el Range);
//! - no se escribe `refs/main`: lo usa la resolución de `huggingface_hub` y podríamos pisar el
//!   registro de otra herramienta; nosotros siempre apuntamos a la revisión fijada;
//! - `verified.json` **solo** se escribe si están todos los ficheros obligatorios verificados
//!   **y** la pasada ha cubierto el conjunto completo (con `only` no se registra, porque el
//!   registro afirma que el modelo está completo; por eso el estado puede pasar a `listo`).
//!
//! El progreso viaja por el evento `mlx://progress` (el mismo de la instalación del runtime).
//! Se hashea **mientras se escribe**, por eso `reqwest` lleva la feature `stream`.

use futures_util::StreamExt;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Emitter};

use crate::mlx;

pub const HF_BASE: &str = "https://huggingface.co";
/// Espacio libre mínimo, además de lo que se va a bajar (§5.2).
pub const MIN_FREE_MB: f64 = 2048.0;
/// Tope por fichero. El mayor del catálogo medido en M0 pesa 3,3 GB.
pub const MAX_FILE_MB: f64 = 4000.0;
/// Cada 4 MB se emite un evento de progreso (`publish`: no cuenta como paso).
pub const PROGRESS_EVERY_BYTES: u64 = 4 * 1024 * 1024;

#[derive(Debug, Clone)]
pub struct RemoteFile {
    pub path: String,
    pub size: u64,
    /// `oid` de git (sha1). En los LFS, el SHA-256 está en `sha256`.
    pub oid: String,
    pub sha256: Option<String>,
    pub lfs: bool,
}

#[derive(Debug, Clone)]
pub struct FilePlan {
    pub path: String,
    pub digest: Option<String>,
    /// `skip` | `link` | `download` | `verify` | `error`.
    pub action: String,
    pub reason: Option<String>,
}

#[derive(Debug, Clone)]
pub struct FileOutcome {
    pub path: String,
    pub optional: bool,
    pub action: String,
    pub digest: Option<String>,
    pub bytes_written: u64,
    /// El contenido se dio por bueno (SHA-256, o el tamaño cuando no hay digest).
    pub content_ok: bool,
    pub error: Option<String>,
}

// ——— URLs ———

pub fn tree_url(repo: &str, revision: &str) -> String {
    format!("{HF_BASE}/api/models/{repo}/tree/{revision}?recursive=true")
}

pub fn download_url(repo: &str, revision: &str, path: &str) -> String {
    // Medido: `https://huggingface.co/<repo>/resolve/<rev>/<path>` responde 307 (ficheros
    // pequeños) o 302 a `cdn-lfs.huggingface.co` (LFS). Con `/api/models/…/resolve/…` da 404.
    format!("{HF_BASE}/{repo}/resolve/{revision}/{path}")
}

// ——— Parseo de la API ———

/// Acepta las tres formas medidas: el array de `/tree`, `{data: [...]}` y
/// `{siblings: [{rfilename}]}` (la respuesta de `/api/models/<repo>`).
pub fn parse_remote_files(value: &Value) -> Result<Vec<RemoteFile>, String> {
    let items: &[Value] = if let Some(array) = value.as_array() {
        array
    } else if let Some(array) = value.get("data").and_then(|v| v.as_array()) {
        array
    } else if let Some(array) = value.get("siblings").and_then(|v| v.as_array()) {
        array
    } else {
        return Err("la respuesta de Hugging Face no es una lista de ficheros".to_string());
    };

    let mut out: Vec<RemoteFile> = Vec::new();
    for item in items {
        let path = item
            .get("path")
            .and_then(|v| v.as_str())
            .or_else(|| item.get("rfilename").and_then(|v| v.as_str()))
            .unwrap_or("")
            .to_string();
        if path.is_empty() {
            continue;
        }
        if item.get("type").and_then(|v| v.as_str()) == Some("directory") {
            continue;
        }
        let lfs = item.get("lfs");
        let oid = item
            .get("oid")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        let sha256 = lfs
            .and_then(|l| l.get("oid").and_then(|v| v.as_str()))
            .and_then(mlx::normalize_digest)
            .or_else(|| {
                item.get("sha256")
                    .and_then(|v| v.as_str())
                    .and_then(mlx::normalize_digest)
            })
            .or_else(|| {
                if lfs.is_some() {
                    mlx::normalize_digest(&oid)
                } else {
                    None
                }
            });
        // El `size` del LFS es el del fichero, no el del pointer.
        let size = lfs
            .and_then(|l| l.get("size").and_then(|v| v.as_u64()))
            .or_else(|| item.get("size").and_then(|v| v.as_u64()))
            .unwrap_or(0);

        out.push(RemoteFile {
            path,
            size,
            oid,
            sha256,
            lfs: lfs.is_some(),
        });
    }
    Ok(out)
}

/// Nombre del blob en la caché: SHA-256 para los LFS, `oid` de git para los pequeños.
pub fn blob_name(remote: &RemoteFile) -> String {
    remote.sha256.clone().unwrap_or_else(|| remote.oid.clone())
}

/// Enlace relativo dentro del snapshot. Medido en M0: en la raíz es `../../blobs/<digest>`;
/// con un subnivel (`optiq/mtp.safetensors`) es `../../../blobs/<digest>`.
pub fn relative_link(name: &str, digest: &str) -> String {
    let depth = name.matches('/').count();
    let mut up = String::new();
    for _ in 0..(2 + depth) {
        up.push_str("../");
    }
    format!("{up}blobs/{digest}")
}

pub fn expected_digest(file: &crate::mlx::MlxFile, remote: &RemoteFile) -> Option<String> {
    file.sha256.clone().or_else(|| remote.sha256.clone())
}

/// `model_id` admite el `id` del catálogo o el `repo`.
pub fn find_entry<'a>(
    entries: &'a [crate::mlx::MlxEntry],
    model_id: &str,
) -> Option<&'a crate::mlx::MlxEntry> {
    entries
        .iter()
        .find(|e| e.id == model_id || e.repo == model_id)
}

/// Ficheros a procesar: los obligatorios siempre, los opcionales solo si se piden, y la lista
/// `only` cuando se pasa (la usan los QA para no bajar 3,3 GB).
pub fn selected_files(
    entry: &crate::mlx::MlxEntry,
    include_optional: bool,
    only: Option<&[String]>,
) -> Vec<String> {
    entry
        .files
        .iter()
        .filter(|f| !f.optional || include_optional)
        .filter(|f| only.is_none_or(|list| list.contains(&f.name)))
        .map(|f| f.name.clone())
        .collect()
}

/// Decisión pura por fichero. `hash_ok` es `None` cuando todavía no se ha hasheado, que es el
/// caso normal: la decisión es si hay que hashear, descargar o basta el tamaño.
pub fn plan_file(
    file: &crate::mlx::MlxFile,
    remote: &RemoteFile,
    blob_exists: bool,
    blob_size: u64,
    hash_ok: Option<bool>,
    link_ok: bool,
    recorded: bool,
) -> FilePlan {
    let digest = expected_digest(file, remote);
    let blob = digest.clone().unwrap_or_else(|| remote.oid.clone());

    let mut plan = FilePlan {
        path: file.name.clone(),
        digest: digest.clone(),
        action: "skip".to_string(),
        reason: None,
    };

    let mb = file.size as f64 / 1024.0 / 1024.0;
    if mb > MAX_FILE_MB {
        plan.action = "error".into();
        plan.reason = Some(format!(
            "{name}: {mb:.1} MB supera el tope por fichero ({MAX_FILE_MB:.0} MB)",
            name = file.name
        ));
        return plan;
    }

    if file.lfs && digest.is_none() {
        plan.action = "error".into();
        plan.reason = Some(format!(
            "{} es LFS pero no trae SHA-256: no se puede verificar",
            file.name
        ));
        return plan;
    }

    if !blob_exists {
        plan.action = "download".into();
        plan.reason = Some(format!("no hay blob {blob} en la caché"));
        return plan;
    }

    let content_ok = match hash_ok {
        Some(true) => true,
        Some(false) => false,
        // Todavía no se ha hasheado: el registro de M2, o el tamaño si no hay digest.
        None => {
            if recorded {
                true
            } else if digest.is_some() {
                false
            } else {
                blob_size == file.size
            }
        }
    };

    if !content_ok {
        if digest.is_some() && hash_ok.is_none() {
            plan.action = "verify".into();
            plan.reason = Some(format!("blob presente: hace falta hashear {blob}"));
        } else {
            plan.action = "error".into();
            plan.reason = Some(format!(
                "{name}: el blob {blob} no cuadra (esperado {expected} bytes, en disco {actual})",
                name = file.name,
                expected = file.size,
                actual = blob_size
            ));
        }
        return plan;
    }

    if !link_ok {
        plan.action = "link".into();
        plan.reason = Some(format!(
            "blob verificado, falta el enlace {name}",
            name = file.name
        ));
        return plan;
    }

    plan.reason = Some(if recorded {
        format!("{} ya verificado por SHA-256", file.name)
    } else {
        format!("{} verificado en esta pasada", file.name)
    });
    plan
}

/// Punto donde reanudar el `.incomplete`. Si es mayor que el fichero esperado, el parcial está
/// roto y hay que empezar de cero.
pub fn resume_offset(incomplete: u64, expected: u64) -> Result<u64, String> {
    if incomplete > expected {
        return Err(format!(
            "el parcial tiene {incomplete} bytes y el fichero esperado es de {expected}: se descarta"
        ));
    }
    Ok(incomplete)
}

/// `verified.json` solo se escribe si **todos** los obligatorios quedaron bien.
pub fn all_required_ok(outcomes: &[FileOutcome]) -> bool {
    outcomes
        .iter()
        .filter(|o| !o.optional)
        .all(|o| o.content_ok)
}

/// `verified.json` afirma que el modelo está **completo**: una pasada parcial (`only`) no puede
/// afirmarlo, aunque los ficheros que miró estén bien. Por eso el registro exige además que la
/// pasada haya cubierto el conjunto completo.
pub fn can_record(only: Option<&[String]>, outcomes: &[FileOutcome]) -> bool {
    only.is_none() && all_required_ok(outcomes)
}

fn link_ok(target: &Path, expected_size: u64) -> bool {
    match fs::symlink_metadata(target) {
        Ok(meta) if meta.file_type().is_symlink() => {
            // Un symlink roto (el caso medido en M0) cuenta como ausente.
            fs::metadata(target)
                .map(|m| m.len() == expected_size)
                .unwrap_or(false)
        }
        // Otra herramienta pudo copiar el fichero en vez de enlazar: vale si el tamaño cuadra.
        Ok(meta) => meta.len() == expected_size,
        Err(_) => false,
    }
}

// ——— Ejecución ———

fn progress_extra(name: &str, written: u64, total: u64) -> Value {
    json!({
        "path": name,
        "bytesWritten": written,
        "expectedBytes": total,
        "percent": if total > 0 { written as f64 * 100.0 / total as f64 } else { 0.0 },
    })
}

/// Descarga un blob hasheando mientras se escribe. Devuelve `(bytes_escritos, hash_verificado)`.
async fn download_blob(
    client: &reqwest::Client,
    rep: &mut mlx::ProgressReporter<'_>,
    url: &str,
    blob_path: &Path,
    expected_size: u64,
    expected_digest: Option<&str>,
) -> Result<(u64, bool), String> {
    let incomplete = PathBuf::from(format!("{}.incomplete", blob_path.display()));
    let mut hasher = Sha256::new();
    let mut written = 0u64;

    // Reanudación: lo ya escrito hay que hashearlo antes de seguir.
    let existing = fs::metadata(&incomplete).map(|m| m.len()).unwrap_or(0);
    if existing > 0 {
        let offset = match resume_offset(existing, expected_size) {
            Ok(o) => o,
            Err(e) => return Err(rep.error("resume", &e)),
        };
        let mut file = fs::File::open(&incomplete).map_err(|e| {
            rep.error(
                "read",
                &format!("no se pudo leer {}: {e}", incomplete.display()),
            )
        })?;
        let mut buffer = vec![0u8; 1024 * 1024];
        loop {
            let read = file
                .read(&mut buffer)
                .map_err(|e| format!("no se pudo leer {}: {e}", incomplete.display()))?;
            if read == 0 {
                break;
            }
            hasher.update(&buffer[..read]);
        }
        written = offset;
        rep.report(
            "resume",
            "start",
            &format!("reanudando desde {offset} bytes"),
            Some(json!({ "path": incomplete.display().to_string(), "offset": offset })),
        );
    }

    let mut request = client.get(url).header("User-Agent", mlx::UA);
    if written > 0 {
        request = request.header("Range", format!("bytes={written}-"));
    }
    let res = request
        .send()
        .await
        .map_err(|e| rep.error("http", &format!("no se pudo descargar {url}: {e}")))?;
    let status = res.status().as_u16();

    let append = match status {
        206 => true,
        200 => {
            // El servidor ignoró el Range: el cuerpo es el fichero entero, así que se empieza
            // de cero. El parcial era nuestro, se puede descartar.
            if written > 0 {
                rep.report(
                    "resume",
                    "warn",
                    &format!("HTTP 200 con Range: se empieza de cero ({url})"),
                    None,
                );
                let _ = fs::remove_file(&incomplete);
            }
            hasher.reset();
            written = 0;
            false
        }
        other => return Err(rep.error("http", &format!("HTTP {other} al descargar {url}"))),
    };

    // `append(false)` con `create(true)` y sin `write(true)` falla ("creating or truncating a
    // file requires write or append access"): con HTTP 200 hay que truncar, no añadir.
    let mut opts = fs::OpenOptions::new();
    if append {
        opts.append(true);
    } else {
        opts.write(true).truncate(true);
    }
    let mut out = opts.create(true).open(&incomplete).map_err(|e| {
        rep.error(
            "write",
            &format!("no se pudo escribir {}: {e}", incomplete.display()),
        )
    })?;

    let mut since_progress = 0u64;
    let mut stream = res.bytes_stream();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk
            .map_err(|e| rep.error("stream", &format!("descarga interrumpida en {url}: {e}")))?;
        out.write_all(&chunk).map_err(|e| {
            rep.error(
                "write",
                &format!("no se pudo escribir {}: {e}", incomplete.display()),
            )
        })?;
        hasher.update(&chunk);
        written += chunk.len() as u64;
        since_progress += chunk.len() as u64;
        if since_progress >= PROGRESS_EVERY_BYTES {
            since_progress = 0;
            rep.publish(
                "file",
                "progress",
                &format!(
                    "{written} / {expected_size} bytes",
                    expected_size = expected_size
                ),
                Some(progress_extra(
                    &incomplete.display().to_string(),
                    written,
                    expected_size,
                )),
            );
        }
    }
    if let Err(e) = out.flush() {
        return Err(rep.error(
            "write",
            &format!("no se pudo cerrar {}: {e}", incomplete.display()),
        ));
    }
    drop(out);

    if expected_size > 0 && written != expected_size {
        // Se conserva el `.incomplete` para poder reanudar.
        return Err(rep.error(
            "size",
            &format!(
                "{url}: {written} bytes escritos, se esperaban {expected_size} (el parcial se conserva para reanudar)",
                expected_size = expected_size
            ),
        ));
    }

    let got = format!("{:x}", hasher.finalize());
    if let Some(expected) = expected_digest {
        if &got != expected {
            // Es nuestro `.incomplete`: no se conserva un blob corrupto.
            let _ = fs::remove_file(&incomplete);
            return Err(rep.error(
                "sha256",
                &format!(
                    "SHA-256 no coincide: esperado {expected}, obtenido {got}",
                    expected = expected
                ),
            ));
        }
    }

    fs::rename(&incomplete, blob_path)
        .map_err(|e| format!("no se pudo mover {}: {e}", incomplete.display()))?;

    rep.report(
        "file",
        "ok",
        &format!("blob {name} ({written} bytes)", name = blob_path.display()),
        Some(json!({
            "blob": blob_path.display().to_string(),
            "sha256": got,
            "bytesWritten": written,
            "verified": expected_digest.is_some(),
        })),
    );

    Ok((written, expected_digest.is_some()))
}

fn ensure_link(
    rep: &mut mlx::ProgressReporter<'_>,
    snapshot: &Path,
    name: &str,
    digest: &str,
    blob_path: &Path,
) -> Result<(), String> {
    let target = snapshot.join(name);
    if fs::symlink_metadata(&target).is_ok() {
        return Ok(());
    }
    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("no se pudo crear {}: {e}", parent.display()))?;
    }

    // El enlace apunta al **nombre del blob**: el SHA-256 si es LFS y el `oid` de git si no.
    // Pasar solo el digest dejaba enlaces rotos (`blobs/`) en los ficheros pequeños.
    let blob_name = blob_path
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_else(|| digest.to_string());
    let link = relative_link(name, &blob_name);
    #[cfg(unix)]
    let created = std::os::unix::fs::symlink(&link, &target).map_err(|e| e.to_string());
    #[cfg(not(unix))]
    let created = Err("esta plataforma no admite symlinks".to_string());

    if let Err(e) = created {
        // La caché estándar usa enlaces; si no se pueden crear, se copia el blob.
        fs::copy(blob_path, &target).map_err(|e2| {
            format!(
                "no se pudo enlazar {name} ({e}) ni copiar {}: {e2}",
                blob_path.display()
            )
        })?;
    }

    rep.report(
        "link",
        "ok",
        &format!("{name} -> {link}", name = name, link = link),
        Some(json!({ "path": target.display().to_string(), "link": link })),
    );
    Ok(())
}

pub async fn download_model(
    model_id: &str,
    consent: bool,
    include_optional: bool,
    only: Option<&[String]>,
    progress: mlx::Progress<'_>,
) -> Result<Value, String> {
    let mut rep = mlx::ProgressReporter::new("model", progress);

    if !consent {
        return Err(rep.error("consent", "descargar un modelo requiere consentimiento"));
    }

    let entries = mlx::load_catalog()?;
    let entry = match find_entry(&entries, model_id) {
        Some(e) => e,
        None => return Err(rep.error("catalogo", &format!("{model_id} no está en el catálogo"))),
    };

    let (os, arch) = mlx::current_platform();
    if let Some(reason) = mlx::entry_applies(entry, &os, &arch) {
        return Err(rep.error("plataforma", &reason));
    }

    let cache_root = mlx::hf_cache_dir();
    let repo_dir = mlx::repo_cache_dir(&entry.repo, &cache_root);
    let blobs_dir = repo_dir.join("blobs");
    let snapshot = mlx::snapshot_dir(entry, &cache_root);

    fs::create_dir_all(&blobs_dir)
        .map_err(|e| format!("no se pudo crear {}: {e}", blobs_dir.display()))?;
    fs::create_dir_all(&snapshot)
        .map_err(|e| format!("no se pudo crear {}: {e}", snapshot.display()))?;

    let tree = mlx::fetch_json(&tree_url(&entry.repo, &entry.revision)).await?;
    let remote = parse_remote_files(&tree)?;
    if remote.is_empty() {
        return Err(rep.error("tree", "la API no lista ficheros en esta revisión"));
    }

    let key = mlx::verified_key(&entry.repo, &entry.revision);
    let recorded = mlx::load_verified().contains_key(&key);
    let names = selected_files(entry, include_optional, only);
    if names.is_empty() {
        return Err(rep.error("plan", "no hay ficheros que procesar"));
    }

    // 1. Plan: decisiones puras, para comprobar el espacio antes de bajar nada.
    let mut decisions: Vec<(FilePlan, bool)> = Vec::new();
    for name in &names {
        let file = match entry.files.iter().find(|f| &f.name == name) {
            Some(f) => f,
            None => continue,
        };
        let r = match remote.iter().find(|r| &r.path == name) {
            Some(r) => r,
            None => {
                decisions.push((
                    FilePlan {
                        path: name.clone(),
                        digest: file.sha256.clone(),
                        action: "error".into(),
                        reason: Some(format!("{name} no aparece en la API de esta revisión")),
                    },
                    file.optional,
                ));
                continue;
            }
        };
        let digest = expected_digest(file, r);
        let blob = blobs_dir.join(digest.clone().unwrap_or_else(|| r.oid.clone()));
        let blob_exists = blob.is_file();
        let blob_size = fs::metadata(&blob).map(|m| m.len()).unwrap_or(0);
        decisions.push((
            plan_file(
                file,
                r,
                blob_exists,
                blob_size,
                None,
                link_ok(&snapshot.join(name), file.size),
                recorded,
            ),
            file.optional,
        ));
    }

    let download_bytes: u64 = decisions
        .iter()
        .filter(|(plan, _)| plan.action == "download")
        .map(|(plan, _)| {
            remote
                .iter()
                .find(|r| &r.path == &plan.path)
                .map(|r| r.size)
                .unwrap_or(0)
        })
        .sum();

    let free_mb = mlx::free_space_mb(&cache_root);
    let need_mb = download_bytes as f64 / 1024.0 / 1024.0;
    if let Some(free) = free_mb {
        if free < need_mb + MIN_FREE_MB {
            let msg = format!(
                "no hay espacio suficiente: se van a bajar {need_mb:.1} MB y hay {free:.1} MB libres (hace falta {need_mb:.1} + {MIN_FREE_MB:.0} MB)"
            );
            return Err(rep.error("espacio", &msg));
        }
    }

    rep.report(
        "start",
        "start",
        &format!(
            "{repo} · revisión {rev}: {files} ficheros ({need_mb:.1} MB por descargar, {free:.1} MB libres)",
            repo = entry.repo,
            rev = entry.revision,
            files = decisions.len(),
            need_mb = need_mb,
            free = free_mb.unwrap_or(0.0)
        ),
        Some(json!({
            "cacheDir": cache_root.display().to_string(),
            "snapshotPath": snapshot.display().to_string(),
            "filesToDownload": download_bytes,
            "freeMB": free_mb,
            "recorded": recorded,
        })),
    );

    // 2. Ejecución ficha a ficha.
    let client = reqwest::Client::builder()
        .user_agent(mlx::UA)
        .build()
        .map_err(|e| format!("no se pudo crear el cliente HTTP: {e}"))?;

    let mut outcomes: Vec<FileOutcome> = Vec::new();
    for (plan, optional) in &decisions {
        let remote_file = match remote.iter().find(|r| &r.path == &plan.path) {
            Some(r) => r,
            None => {
                outcomes.push(FileOutcome {
                    path: plan.path.clone(),
                    optional: *optional,
                    action: plan.action.clone(),
                    digest: plan.digest.clone(),
                    bytes_written: 0,
                    content_ok: false,
                    error: plan.reason.clone(),
                });
                continue;
            }
        };
        let digest = plan.digest.clone();
        let blob = blobs_dir.join(digest.clone().unwrap_or_else(|| remote_file.oid.clone()));
        let mut content_ok = false;
        let mut error: Option<String> = None;
        let mut written = 0u64;

        match plan.action.as_str() {
            "error" => {
                error = plan.reason.clone();
                rep.report(
                    "file",
                    "error",
                    error.as_deref().unwrap_or(""),
                    Some(json!({ "path": plan.path })),
                );
            }
            "download" => {
                let url = download_url(&entry.repo, &entry.revision, &plan.path);
                rep.report(
                    "file",
                    "start",
                    &format!("descargando {name}", name = plan.path),
                    Some(json!({ "path": plan.path, "url": url, "size": remote_file.size })),
                );
                match download_blob(
                    &client,
                    &mut rep,
                    &url,
                    &blob,
                    remote_file.size,
                    digest.as_deref(),
                )
                .await
                {
                    Ok((bytes, verified)) => {
                        written = bytes;
                        // Sin digest solo se pudo comprobar el tamaño; con digest, el hash manda.
                        content_ok = verified
                            || verified_by_size(digest.as_deref(), bytes, remote_file.size);
                    }
                    Err(e) => error = Some(e),
                }
            }
            "verify" => {
                rep.report(
                    "file",
                    "start",
                    &format!("hasheando {name}", name = plan.path),
                    Some(json!({ "path": plan.path, "blob": blob.display().to_string() })),
                );
                match mlx::sha256_file(&blob) {
                    Ok(got) => {
                        let expected = digest.clone().unwrap_or_default();
                        content_ok = got == expected;
                        let payload =
                            Some(json!({ "path": plan.path, "blob": blob.display().to_string() }));
                        if content_ok {
                            rep.report(
                                "file",
                                "ok",
                                &format!("{name} verificado por SHA-256", name = plan.path),
                                Some(json!({ "path": plan.path, "blob": blob.display().to_string(), "sha256": got, "verified": true })),
                            );
                        } else {
                            error = Some(format!(
                                "SHA-256 no coincide: esperado {expected}, obtenido {got}",
                                expected = expected
                            ));
                            rep.report("file", "error", error.as_deref().unwrap_or(""), payload);
                        }
                    }
                    Err(e) => error = Some(e),
                }
            }
            other => {
                // `skip` o `link`: el contenido ya daba bueno en el plan.
                content_ok = true;
                rep.report(
                    "file",
                    other,
                    &format!(
                        "{name} · {why}",
                        name = plan.path,
                        why = plan.reason.as_deref().unwrap_or("ok")
                    ),
                    Some(json!({ "path": plan.path, "blob": blob.display().to_string() })),
                );
            }
        }

        if content_ok {
            if let Err(e) = ensure_link(
                &mut rep,
                &snapshot,
                &plan.path,
                &digest.clone().unwrap_or_default(),
                &blob,
            ) {
                error = Some(e);
                content_ok = false;
            }
        }

        outcomes.push(FileOutcome {
            path: plan.path.clone(),
            optional: *optional,
            action: plan.action.clone(),
            digest,
            bytes_written: written,
            content_ok,
            error,
        });
    }

    // 3. Registro de verificación: todos los obligatorios y pasada completa (no `only`).
    let required_ok = all_required_ok(&outcomes);
    let recordable = can_record(only, &outcomes);
    let recorded_now = recordable && !recorded;
    if recorded_now {
        let mut map = mlx::load_verified();
        map.insert(key.clone(), mlx::iso_utc_now());
        match mlx::save_verified(&map) {
            Ok(()) => rep.report(
                "record",
                "ok",
                &format!("verified.json: {key}", key = key),
                Some(json!({
                    "verified": true,
                    "key": key,
                    "path": mlx::verified_json_path().display().to_string(),
                })),
            ),
            Err(e) => rep.report("record", "error", &e, None),
        }
    }

    let ok_count = outcomes.iter().filter(|o| o.content_ok).count();
    let stamp = format!(
        "mlx {repo} {rev} {ok_count}/{total}",
        repo = entry.repo,
        rev = entry.revision,
        total = outcomes.len()
    );
    mlx::write_stamp(&repo_dir, &stamp);

    let results: Vec<Value> = outcomes
        .iter()
        .map(|o| {
            json!({
                "path": o.path,
                "optional": o.optional,
                "action": o.action,
                "digest": o.digest,
                "bytesWritten": o.bytes_written,
                "contentOk": o.content_ok,
                "error": o.error,
            })
        })
        .collect();

    eprintln!(
        "[mlx] descarga {repo}: {ok_count}/{total} ficheros · {bytes} bytes escritos · {stamp}",
        repo = entry.repo,
        total = outcomes.len(),
        bytes = outcomes.iter().map(|o| o.bytes_written).sum::<u64>(),
        stamp = stamp
    );

    Ok(json!({
        "engine": "mlx",
        "phase": "model",
        "modelId": entry.id,
        "repo": entry.repo,
        "revision": entry.revision,
        "cacheDir": cache_root.display().to_string(),
        "snapshotPath": snapshot.display().to_string(),
        "files": results,
        "requiredOk": required_ok,
        "canRecord": recordable,
        "verified": recordable,
        "verifiedNow": recorded_now,
        "bytesWritten": outcomes.iter().map(|o| o.bytes_written).sum::<u64>(),
        "freeMB": free_mb,
        "steps": rep.steps,
    }))
}

/// Cuando no hay digest, el contenido se acepta por tamaño. Se deja expresado aparte para
/// que el test vea la diferencia entre «verificado por SHA-256» y «comprobado por tamaño».
fn verified_by_size(digest: Option<&str>, bytes: u64, expected: u64) -> bool {
    digest.is_none() && bytes == expected
}

#[tauri::command]
pub async fn mlx_download_model(
    app: AppHandle,
    model_id: String,
    consent: bool,
    include_optional: bool,
) -> Result<Value, String> {
    download_model(&model_id, consent, include_optional, None, &|p: &Value| {
        let _ = app.emit("mlx://progress", p);
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::mlx::MlxFile;

    fn noop(_p: &Value) {}

    fn quiet() -> mlx::Progress<'static> {
        &noop
    }

    fn remote(path: &str, size: u64, sha256: Option<String>, lfs: bool) -> RemoteFile {
        RemoteFile {
            path: path.to_string(),
            size,
            oid: "5d4f6eb1f9945c102d1cf4b511dc200d25f29c94".to_string(),
            sha256,
            lfs,
        }
    }

    fn catalog_file(
        name: &str,
        size: u64,
        sha256: Option<String>,
        lfs: bool,
        optional: bool,
    ) -> MlxFile {
        MlxFile {
            name: name.to_string(),
            size,
            sha256,
            lfs,
            optional,
        }
    }

    // ——— URLs ———

    #[test]
    fn urls_de_la_api() {
        assert_eq!(
            tree_url("u/model", "rev"),
            "https://huggingface.co/api/models/u/model/tree/rev?recursive=true"
        );
        assert_eq!(
            download_url("u/model", "rev", "optiq/mtp.safetensors"),
            "https://huggingface.co/u/model/resolve/rev/optiq/mtp.safetensors"
        );
    }

    // ——— Parseo ———

    #[test]
    fn parse_acepta_array_data_y_siblings() {
        let hex = "b".repeat(64);
        let array = json!([
            { "type": "directory", "oid": "d", "size": 0, "path": "optiq" },
            { "type": "file", "oid": "5d4f6eb1f9945c102d1cf4b511dc200d25f29c94", "size": 100, "path": "config.json" },
            { "type": "file", "oid": "7ac251a0c991d0eb975fb7da06da8ca21048f9d8", "size": 20, "path": "tokenizer.json", "lfs": { "oid": format!("sha256:{hex}"), "size": 20, "pointerSize": 135 } }
        ]);
        let files = parse_remote_files(&array).expect("array");
        assert_eq!(files.len(), 2, "el directorio se ignora");
        assert!(!files[0].lfs);
        assert_eq!(files[0].sha256, None, "el oid de git no es un digest");
        assert_eq!(files[1].sha256, Some(hex.clone()));
        assert!(files[1].lfs);
        assert_eq!(
            files[1].size, 20,
            "el size del LFS es el del fichero, no el del pointer"
        );

        let wrapped = json!({ "data": [{ "type": "file", "oid": "z", "size": 1, "path": "a" }] });
        assert_eq!(parse_remote_files(&wrapped).expect("data").len(), 1);

        let siblings = json!({ "siblings": [{ "rfilename": "config.json" }] });
        assert_eq!(
            parse_remote_files(&siblings).expect("siblings")[0].path,
            "config.json"
        );

        assert!(parse_remote_files(&json!({ "error": "not found" })).is_err());
    }

    #[test]
    fn nombre_de_blob_y_enlace_relativo() {
        let hex = "c".repeat(64);
        let lfs = remote("optiq/mtp.safetensors", 40, Some(hex.clone()), true);
        assert_eq!(blob_name(&lfs), hex);
        // Medido en M0: raíz → `../../blobs`, un subnivel → `../../../blobs`.
        assert_eq!(
            relative_link("model.safetensors", &hex),
            format!("../../blobs/{hex}")
        );
        assert_eq!(
            relative_link(&lfs.path, &hex),
            format!("../../../blobs/{hex}")
        );

        let small = remote("config.json", 40, None, false);
        assert_eq!(
            blob_name(&small),
            "5d4f6eb1f9945c102d1cf4b511dc200d25f29c94"
        );
    }

    #[test]
    fn ensure_link_usa_el_oid_cuando_no_hay_sha256() {
        // Trampa arreglada: un fichero no-LFS no tiene digest; si `ensure_link` usaba el
        // digest (`""`), el enlace salía roto (`../../blobs/`). El enlace debe apuntar al
        // **nombre del blob en disco**, que en ese caso es el `oid` de git.
        let oid = "5d4f6eb1f9945c102d1cf4b511dc200d25f29c94";
        let cache = std::env::temp_dir().join(format!("mlx-m2-link-{}", std::process::id()));
        let blobs = cache.join("blobs");
        let snapshot = cache.join("snapshot");
        fs::create_dir_all(&blobs).expect("blobs");
        fs::create_dir_all(&snapshot).expect("snapshot");

        // El blob existe con el nombre del oid (lo que escribe `download_blob`).
        fs::write(blobs.join(oid), b"contenido").expect("blob");
        let mut rep = mlx::ProgressReporter::new("model", quiet());

        ensure_link(&mut rep, &snapshot, "config.json", "", &blobs.join(oid)).expect("enlace");
        assert_eq!(
            fs::read_link(snapshot.join("config.json")).expect("read_link"),
            PathBuf::from(relative_link("config.json", oid))
        );

        // Con subnivel, la profundidad cambia pero el nombre sigue siendo el oid.
        fs::create_dir_all(snapshot.join("optiq")).expect("subnivel");
        ensure_link(&mut rep, &snapshot, "optiq/x.bin", "", &blobs.join(oid)).expect("enlace");
        assert_eq!(
            fs::read_link(snapshot.join("optiq/x.bin")).expect("read_link"),
            PathBuf::from(relative_link("optiq/x.bin", oid))
        );

        let _ = fs::remove_dir_all(&cache);
    }

    // ——— Decisiones de plan ———

    #[test]
    fn plan_descargar_cuando_no_hay_blob() {
        let hex = "a".repeat(64);
        let file = catalog_file("tokenizer.json", 100, Some(hex.clone()), true, false);
        let r = remote("tokenizer.json", 100, Some(hex.clone()), true);
        let plan = plan_file(&file, &r, false, 0, None, false, false);
        assert_eq!(plan.action, "download");
        assert_eq!(plan.digest, Some(hex));
    }

    #[test]
    fn plan_exige_hashear_un_blob_existente() {
        let hex = "a".repeat(64);
        let file = catalog_file("model.safetensors", 100, Some(hex.clone()), true, false);
        let r = remote("model.safetensors", 100, Some(hex.clone()), true);

        // Sin hash y sin registro: el tamaño no basta, hay que hashear.
        assert_eq!(
            plan_file(&file, &r, true, 100, None, true, false).action,
            "verify"
        );
        // Con el registro de M2 ya escrito no se vuelve a hashear.
        assert_eq!(
            plan_file(&file, &r, true, 100, None, true, true).action,
            "skip"
        );
        // Hash mal: error, no reintento.
        assert_eq!(
            plan_file(&file, &r, true, 100, Some(false), true, false).action,
            "error"
        );
    }

    #[test]
    fn plan_enlaza_cuando_el_blob_cuadra_y_falta_el_enlace() {
        let hex = "a".repeat(64);
        let file = catalog_file("optiq/mtp.safetensors", 60, Some(hex.clone()), true, true);
        let r = remote("optiq/mtp.safetensors", 60, Some(hex.clone()), true);
        assert_eq!(
            plan_file(&file, &r, true, 60, Some(true), false, false).action,
            "link"
        );
        assert_eq!(
            plan_file(&file, &r, true, 60, Some(true), true, false).action,
            "skip"
        );

        // Los no LFS se conforman con el tamaño (el oid de git no es un digest).
        let small = catalog_file("config.json", 60, None, false, false);
        let sr = remote("config.json", 60, None, false);
        assert_eq!(
            plan_file(&small, &sr, true, 60, None, true, false).action,
            "skip"
        );
        assert_eq!(
            plan_file(&small, &sr, true, 59, None, true, false).action,
            "error"
        );
    }

    #[test]
    fn lfs_sin_digest_y_tope_de_tamano_son_error() {
        let file = catalog_file("x", 10, None, true, false);
        let r = remote("x", 10, None, true);
        assert_eq!(
            plan_file(&file, &r, false, 0, None, false, false).action,
            "error"
        );

        let big_size = ((MAX_FILE_MB + 1.0) * 1024.0 * 1024.0) as u64;
        let big = catalog_file("huge", big_size, Some("a".repeat(64)), true, false);
        let br = remote("huge", big_size, Some("a".repeat(64)), true);
        assert_eq!(
            plan_file(&big, &br, false, 0, None, false, false).action,
            "error",
            "tope por fichero"
        );
    }

    #[test]
    fn reanudacion_no_puede_pasarse_del_tamano() {
        assert_eq!(resume_offset(1000, 4000), Ok(1000));
        assert_eq!(resume_offset(0, 4000), Ok(0));
        assert!(
            resume_offset(5000, 4000).is_err(),
            "parcial roto: se descarta"
        );
    }

    #[test]
    fn solo_se_procesan_los_obligatorios_salvo_que_se_pidan() {
        let entries = mlx::load_catalog().expect("catálogo");
        let entry = find_entry(&entries, "qwen3.5-4b-optiq-4bit").expect("entrada");
        assert_eq!(entry.files.len(), 14);
        assert_eq!(selected_files(entry, false, None).len(), 12);
        assert_eq!(selected_files(entry, true, None).len(), 14);

        let only = vec!["config.json".to_string()];
        assert_eq!(selected_files(entry, true, Some(&only)).len(), 1);
        assert_eq!(selected_files(entry, false, Some(&only)).len(), 1);
        let only_big = vec!["config.json".to_string(), "tokenizer.json".to_string()];
        assert_eq!(selected_files(entry, false, Some(&only_big)).len(), 2);
    }

    #[test]
    fn verified_json_solo_con_los_obligatorios() {
        let outcomes = vec![
            FileOutcome {
                path: "config.json".into(),
                optional: false,
                action: "skip".into(),
                digest: None,
                bytes_written: 0,
                content_ok: true,
                error: None,
            },
            FileOutcome {
                path: "optiq/mtp.safetensors".into(),
                optional: true,
                action: "error".into(),
                digest: Some("a".repeat(64)),
                bytes_written: 0,
                content_ok: false,
                error: Some("symlink roto".into()),
            },
        ];
        assert!(
            all_required_ok(&outcomes),
            "la opcional ausente no impide verificar"
        );

        let broken = vec![FileOutcome {
            path: "model.safetensors".into(),
            optional: false,
            action: "error".into(),
            digest: Some("a".repeat(64)),
            bytes_written: 0,
            content_ok: false,
            error: Some("SHA-256 no coincide".into()),
        }];
        assert!(!all_required_ok(&broken));
    }

    #[test]
    fn con_only_no_se_registra_la_verificacion() {
        let outcomes = vec![FileOutcome {
            path: "config.json".into(),
            optional: false,
            action: "skip".into(),
            digest: None,
            bytes_written: 0,
            content_ok: true,
            error: None,
        }];
        // Los obligatorios de esta pasada están bien, pero la pasada es parcial.
        assert!(all_required_ok(&outcomes));
        assert!(can_record(None, &outcomes));
        assert!(
            !can_record(Some(&["config.json".to_string()]), &outcomes),
            "una pasada parcial no puede afirmar que el modelo está completo"
        );
    }

    #[test]
    fn el_comprobado_por_tamano_no_es_verificacion() {
        let hex = "a".repeat(64);
        assert!(verified_by_size(None, 10, 10));
        assert!(!verified_by_size(None, 10, 11));
        assert!(
            !verified_by_size(Some(&hex), 10, 10),
            "con digest, el hash manda"
        );
    }

    #[test]
    fn entrada_busca_por_id_o_por_repo() {
        let entries = mlx::load_catalog().expect("catálogo");
        assert_eq!(
            find_entry(&entries, "qwen3.5-4b-optiq-4bit")
                .expect("id")
                .repo,
            "mlx-community/Qwen3.5-4B-OptiQ-4bit"
        );
        assert_eq!(
            find_entry(&entries, "mlx-community/Qwen3.5-4B-OptiQ-4bit")
                .expect("repo")
                .id,
            "qwen3.5-4b-optiq-4bit"
        );
        assert!(find_entry(&entries, "no-esta").is_none());
    }

    #[test]
    fn plan_de_la_entrada_pineada_en_un_banco() {
        // Banco pequeño: se comprueba el pipeline de plan/enlace sin bajar 3,3 GB.
        let entries = mlx::load_catalog().expect("catálogo");
        let entry = find_entry(&entries, "qwen3.5-4b-optiq-4bit").expect("entrada");
        let cache = std::env::temp_dir().join(format!("mlx-m2-plan-{}", std::process::id()));
        let blobs = mlx::repo_cache_dir(&entry.repo, &cache).join("blobs");
        let snapshot = mlx::snapshot_dir(entry, &cache);
        fs::create_dir_all(&blobs).expect("blobs");
        fs::create_dir_all(&snapshot).expect("snapshot");

        // Caso medido: symlink roto → cuenta como ausente → `link`.
        let hex = "d".repeat(64);
        std::os::unix::fs::symlink(
            relative_link("config.json", &hex),
            snapshot.join("config.json"),
        )
        .expect("symlink");
        let file = entry
            .files
            .iter()
            .find(|f| f.name == "config.json")
            .expect("fichero");
        let r = remote("config.json", file.size, Some(hex.clone()), true);
        assert_eq!(
            plan_file(file, &r, false, 0, None, false, false).action,
            "download"
        );

        fs::write(blobs.join(&hex), b"contenido").expect("blob");
        assert_eq!(
            plan_file(file, &r, true, 7, Some(true), true, false).action,
            "skip"
        );
        // Con el blob verificado pero sin enlace, la decisión es crear el enlace.
        assert_eq!(
            plan_file(file, &r, true, 7, Some(true), false, false).action,
            "link"
        );

        // Con el registro escrito, no se hashea otra vez.
        assert_eq!(
            plan_file(file, &r, true, 7, None, true, true).action,
            "skip"
        );

        let _ = fs::remove_dir_all(&cache);
    }

    // ——— Guardas (sin red) ———

    #[tokio::test]
    async fn descargar_exige_consentimiento() {
        let err = download_model("qwen3.5-4b-optiq-4bit", false, false, None, quiet())
            .await
            .unwrap_err();
        assert!(err.contains("consentimiento"), "{err}");
    }

    #[tokio::test]
    async fn el_rechazo_de_consentimiento_deja_paso_de_progreso() {
        let emitted: std::sync::Mutex<Vec<Value>> = std::sync::Mutex::new(Vec::new());
        {
            let sink = |p: &Value| emitted.lock().unwrap().push(p.clone());
            let err = download_model("qwen3.5-4b-optiq-4bit", false, false, None, &sink)
                .await
                .unwrap_err();
            assert!(err.contains("consentimiento"), "{err}");
        }
        let emitted = emitted.lock().unwrap();
        assert_eq!(emitted.len(), 1);
        assert_eq!(emitted[0]["phase"], "model");
        assert_eq!(emitted[0]["step"], "consent");
        assert_eq!(emitted[0]["status"], "error");
    }

    #[tokio::test]
    async fn el_modelo_se_busca_en_el_catalogo_sin_red_para_el_fallo() {
        let err = download_model("no-esta-en-el-catalogo", true, false, None, quiet()).await;
        // En Linux esta máquina también puede caer por plataforma antes de la red; en ambos
        // casos el fallo es local y no se ha hecho ninguna petición.
        let err = err.expect_err("debe fallar sin red: el catálogo o la plataforma lo cortan");
        assert!(
            err.contains("catálogo") || err.contains("macOS") || err.contains("aarch64"),
            "{err}"
        );
    }
}
