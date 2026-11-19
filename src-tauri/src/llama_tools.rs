//! Herramientas del motor **llama.cpp** (fase L6), ejecutadas por la app.
//!
//! Por qué las ejecuta la app y no el server: el plan lo fija así (§9, decisión 6).
//! `--tools` del server no permite diálogo de permiso ni límites por proyecto, y
//! necesitamos que un permiso denegado **no ejecute nada** y que el modelo lo vea en
//! el resultado.
//!
//! Reglas (no reintroducir):
//! - **Confinamiento**: todo pasa por `files.rs` (`fs_read`/`fs_list`/`fs_find`/
//!   `fs_write`), que canonicaliza y exige que la ruta esté dentro de la raíz. `shell`
//!   valida el `cwd` con la misma idea. La CSP es `null`, así que esto es la frontera.
//! - **Permisos por proyecto** (D-L24), guardados en `config.json`: la escritura
//!   (`write`/`edit`) se recuerda; `shell` **pregunta siempre**, aunque el resto esté
//!   permitido. La lectura (`read`/`list`/`search`) no pregunta nunca.
//! - **Salida recortada** a `MAX_RESULT_CHARS` como en Pi: un `read` de 2 MB no puede
//!   reventar el contexto del modelo (ni el hilo).
//! - Un error se devuelve como `{ok:false, error}` y el bucle lo mete en el hilo: el
//!   modelo tiene que poder corregirse (p. ej. `arguments` mal formados).

use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::time::Duration;

use crate::files;
use crate::llama_detect;
use crate::llama::LlState;
use tauri::State;

/// Tope de caracteres de un resultado (igual que el `truncateResult` de Pi).
const MAX_RESULT_CHARS: usize = 6000;
/// Tope de un comando de shell si el modelo no pide otro.
const SHELL_TIMEOUT_MS: u64 = 120_000;
/// Máximo de entradas que devuelve `list`.
const LIST_LIMIT: usize = 200;

fn truncate(text: &str) -> (String, bool) {
    if text.chars().count() <= MAX_RESULT_CHARS {
        return (text.to_string(), false);
    }
    let cut: String = text.chars().take(MAX_RESULT_CHARS).collect();
    (format!("{cut}\n… (recortado a {MAX_RESULT_CHARS} caracteres)"), true)
}

/// `cwd` válido para `shell`: canonicalizado y **dentro** del workspace.
fn checked_dir(workspace: &str, sub: Option<&str>) -> Result<PathBuf, String> {
    let root = PathBuf::from(workspace);
    let root = root
        .canonicalize()
        .map_err(|e| format!("workspace no válido ({workspace}): {e}"))?;

    let candidate = match sub {
        Some(value) if !value.trim().is_empty() => {
            let raw = PathBuf::from(value);
            if raw.is_absolute() {
                raw
            } else {
                root.join(raw)
            }
        }
        _ => root.clone(),
    };

    let real = candidate
        .canonicalize()
        .map_err(|e| format!("carpeta no válida ({}): {e}", candidate.display()))?;

    if !real.starts_with(&root) {
        return Err(format!("carpeta fuera del workspace: {}", real.display()));
    }
    Ok(real)
}

fn ok_result(output: String, extra: Value) -> Value {
    let (text, truncated) = truncate(&output);
    json!({
        "ok": true,
        "output": text,
        "truncated": truncated,
        "meta": extra,
    })
}

fn err_result(error: String) -> Value {
    let (text, _) = truncate(&error);
    json!({ "ok": false, "error": text })
}

// ---------------------------------------------------------------------------
// Permisos
// ---------------------------------------------------------------------------

#[tauri::command]
pub async fn llama_permissions(
    state: State<'_, LlState>,
    workspace: String,
) -> Result<Value, String> {
    let guard = state.0.lock().await;
    let entry = guard.config.permissions.get(&workspace).cloned().unwrap_or_default();
    Ok(json!({
        "workspace": workspace,
        "write": entry.write,
        "shell": false, // `shell` nunca se recuerda: se pregunta siempre
    }))
}

#[tauri::command]
pub async fn llama_permission_set(
    state: State<'_, LlState>,
    workspace: String,
    write: bool,
) -> Result<Value, String> {
    let mut guard = state.0.lock().await;
    guard
        .config
        .permissions
        .entry(workspace.clone())
        .or_default()
        .write = write;
    let path = llama_detect::save_config(&guard.config)?;
    eprintln!("[llama] permiso write={write} para {workspace}");
    Ok(json!({ "workspace": workspace, "write": write, "configPath": path.display().to_string() }))
}

// ---------------------------------------------------------------------------
// Herramientas de lectura (sin permiso)
// ---------------------------------------------------------------------------

#[tauri::command]
pub async fn llama_tool_read(workspace: String, path: String) -> Result<Value, String> {
    match files::fs_read(workspace, path).await {
        // Ojo: `fs_read` devuelve `Ok(FsFile)` con `error` relleno cuando la ruta se sale
        // del workspace o el fichero es binario. Si no se mira, el modelo creería que
        // leyó algo (bug real detectado con `tools_check`).
        Ok(file) if file.error.is_some() => Ok(err_result(
            file.error.clone().unwrap_or_else(|| "no se pudo leer".into()),
        )),
        Ok(file) => {
            let header = format!(
                "{} · {} bytes{}",
                file.rel,
                file.size,
                if file.truncated { " (recortado del disco)" } else { "" }
            );
            Ok(ok_result(
                format!("{header}\n\n{}", file.text),
                json!({ "path": file.path, "size": file.size, "mtimeMs": file.mtime_ms }),
            ))
        }
        Err(error) => Ok(err_result(error)),
    }
}

#[tauri::command]
pub async fn llama_tool_list(workspace: String, path: Option<String>) -> Result<Value, String> {
    let target = path.unwrap_or_else(|| ".".to_string());
    match files::fs_list(workspace, target).await {
        Ok(listing) if listing.error.is_some() => Ok(err_result(
            listing.error.clone().unwrap_or_else(|| "no se pudo listar".into()),
        )),
        Ok(listing) => {
            let mut lines = Vec::new();
            for entry in listing.entries.iter().take(LIST_LIMIT) {
                lines.push(format!(
                    "{}{}  {}",
                    entry.rel,
                    if entry.dir { "/" } else { "" },
                    if entry.dir { String::new() } else { format!("{} B", entry.size) }
                ));
            }
            if listing.entries.len() > LIST_LIMIT {
                lines.push(format!("… ({} más)", listing.entries.len() - LIST_LIMIT));
            }
            let body = if lines.is_empty() {
                "(carpeta vacía)".to_string()
            } else {
                lines.join("\n")
            };
            Ok(ok_result(body, json!({ "path": listing.path, "entries": listing.entries.len() })))
        }
        Err(error) => Ok(err_result(error)),
    }
}

#[tauri::command]
pub async fn llama_tool_search(workspace: String, query: String) -> Result<Value, String> {
    match files::fs_find(workspace, query.clone(), Some(LIST_LIMIT)).await {
        Ok(found) if found.error.is_some() => Ok(err_result(
            found.error.clone().unwrap_or_else(|| "no se pudo buscar".into()),
        )),
        Ok(found) => {
            let body = if found.entries.is_empty() {
                format!("sin coincidencias para «{query}»")
            } else {
                found
                    .entries
                    .iter()
                    .map(|entry| format!("{}{}", entry.rel, if entry.dir { "/" } else { "" }))
                    .collect::<Vec<_>>()
                    .join("\n")
            };
            Ok(ok_result(body, json!({ "query": query, "matches": found.entries.len() })))
        }
        Err(error) => Ok(err_result(error)),
    }
}

// ---------------------------------------------------------------------------
// Herramientas de escritura (con permiso, recordado por proyecto)
// ---------------------------------------------------------------------------

#[tauri::command]
pub async fn llama_tool_write(
    workspace: String,
    path: String,
    contents: String,
) -> Result<Value, String> {
    // `base_mtime_ms = None` + `force = true`: el modelo ya pasó por el diálogo de
    // permiso; pedirle además resolver conflictos de `mtime` no aporta nada aquí.
    match files::fs_write(
        workspace,
        path.clone(),
        contents.clone(),
        "\n".to_string(),
        false,
        None,
        Some(true),
    )
    .await
    {
        Ok(saved) if saved.ok => Ok(ok_result(
            format!("escrito {path} ({} bytes)", saved.size.unwrap_or(0)),
            json!({ "path": path, "bytes": saved.size }),
        )),
        Ok(saved) => Ok(err_result(saved.error.unwrap_or_else(|| "no se pudo escribir".into()))),
        Err(error) => Ok(err_result(error)),
    }
}

#[tauri::command]
pub async fn llama_tool_edit(
    workspace: String,
    path: String,
    old_text: String,
    new_text: String,
) -> Result<Value, String> {
    if old_text.is_empty() {
        return Ok(err_result("old_text está vacío: no se puede editar".into()));
    }

    let file = match files::fs_read(workspace.clone(), path.clone()).await {
        Ok(file) => file,
        Err(error) => return Ok(err_result(error)),
    };

    let count = file.text.matches(&old_text).count();
    if count == 0 {
        return Ok(err_result(format!(
            "old_text no aparece en {path}: no se ha cambiado nada"
        )));
    }

    let updated = file.text.replacen(&old_text, &new_text, 1);
    match files::fs_write(
        workspace,
        path.clone(),
        updated,
        "\n".to_string(),
        false,
        Some(file.mtime_ms),
        Some(true),
    )
    .await
    {
        Ok(saved) if saved.ok => Ok(ok_result(
            format!("editado {path} (1 de {count} coincidencia(s))"),
            json!({ "path": path, "occurrences": count }),
        )),
        Ok(saved) => Ok(err_result(saved.error.unwrap_or_else(|| "no se pudo guardar".into()))),
        Err(error) => Ok(err_result(error)),
    }
}

// ---------------------------------------------------------------------------
// Shell (permiso siempre)
// ---------------------------------------------------------------------------

#[tauri::command]
pub async fn llama_tool_shell(
    workspace: String,
    command: String,
    cwd: Option<String>,
    timeout_ms: Option<u64>,
) -> Result<Value, String> {
    let dir = match checked_dir(&workspace, cwd.as_deref()) {
        Ok(dir) => dir,
        Err(error) => return Ok(err_result(error)),
    };

    let timeout = Duration::from_millis(timeout_ms.unwrap_or(SHELL_TIMEOUT_MS).clamp(1_000, 600_000));

    #[cfg(unix)]
    let mut child_cmd = {
        let mut cmd = tokio::process::Command::new("/bin/sh");
        cmd.arg("-lc").arg(&command);
        cmd
    };
    #[cfg(not(unix))]
    let mut child_cmd = {
        let mut cmd = tokio::process::Command::new("cmd");
        cmd.arg("/C").arg(&command);
        cmd
    };

    child_cmd
        .current_dir(&dir)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .kill_on_drop(true);

    eprintln!("[llama] shell en {}: {}", dir.display(), command);

    let child = match child_cmd.spawn() {
        Ok(child) => child,
        Err(error) => return Ok(err_result(format!("no se pudo lanzar el comando: {error}"))),
    };

    let output = match tokio::time::timeout(timeout, child.wait_with_output()).await {
        Ok(Ok(output)) => output,
        Ok(Err(error)) => return Ok(err_result(format!("el comando falló: {error}"))),
        Err(_) => {
            return Ok(err_result(format!(
                "timeout: el comando no terminó en {} s (se ha matado)",
                timeout.as_secs()
            )))
        }
    };

    let stdout = String::from_utf8_lossy(&output.stdout).to_string();
    let stderr = String::from_utf8_lossy(&output.stderr).to_string();
    let code = output.status.code();

    let mut body = String::new();
    if !stdout.trim().is_empty() {
        body.push_str(&stdout);
    }
    if !stderr.trim().is_empty() {
        if !body.is_empty() {
            body.push('\n');
        }
        body.push_str("[stderr]\n");
        body.push_str(&stderr);
    }
    if body.trim().is_empty() {
        body.push_str("(sin salida)");
    }
    body.push_str(&format!("\n[salida {}]", code.map(|c| c.to_string()).unwrap_or_else(|| "?".into())));

    let failed = code != Some(0);
    let (text, truncated) = truncate(&body);
    Ok(json!({
        "ok": !failed,
        "output": text,
        "truncated": truncated,
        "meta": { "code": code, "cwd": dir.display().to_string() },
        // Un comando que sale con código ≠ 0 **es** un resultado para el modelo, no un
        // error del motor: se marca `ok:false` para que la tarjeta lo pinte en rojo.
        "exitCode": code,
    }))
}

/// Verificación interna del confinamiento (usada por los tests).
pub fn workspace_root(workspace: &str) -> Result<PathBuf, String> {
    checked_dir(workspace, None)
}

/// Ruta segura dentro del workspace (para pruebas y diagnósticos).
pub fn is_inside(workspace: &Path, candidate: &Path) -> bool {
    candidate.starts_with(workspace)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn recorta_resultados_largos() {
        let big = "x".repeat(MAX_RESULT_CHARS + 50);
        let (text, truncated) = truncate(&big);
        assert!(truncated);
        assert!(text.contains("recortado"));
        assert!(text.chars().count() > MAX_RESULT_CHARS);
    }

    #[test]
    fn no_recorta_lo_corto() {
        let (text, truncated) = truncate("hola");
        assert!(!truncated);
        assert_eq!(text, "hola");
    }

    #[test]
    fn shell_rechaza_cwd_fuera_del_workspace() {
        let dir = std::env::temp_dir().join(format!("llama-tools-{}", std::process::id()));
        fs::create_dir_all(dir.join("dentro")).unwrap();
        let error = checked_dir(dir.display().to_string().as_str(), Some("/etc")).unwrap_err();
        assert!(error.contains("fuera del workspace"), "{error}");
        let inside = checked_dir(dir.display().to_string().as_str(), Some("dentro")).unwrap();
        assert!(inside.ends_with("dentro"));
        let _ = fs::remove_dir_all(&dir);
    }
}
