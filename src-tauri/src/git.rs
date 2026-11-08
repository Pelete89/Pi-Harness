//! Estado y diff del repositorio git del proyecto (H4 del plan
//! `docs/plan-pi-terminal-y-cambios.md`).
//!
//! Vive en Rust y no en el sidecar (D-T12): el panel es **del proyecto**, no de Pi, así que
//! no depende de que el agente esté vivo ni toca `piBridge.ts`. Los comandos son `async`, sin
//! estado compartido, y **solo leen**: aquí no hay `checkout`, `restore` ni `clean` (D-T15).
//!
//! Reglas:
//! - `git` sin shell (`Command`), con `--no-pager -C <ws>`, `--no-color --no-ext-diff
//!   --no-textconv --no-renames` y `-z` donde hay rutas (D-T13).
//! - Entorno saneado: `GIT_OPTIONAL_LOCKS=0` (status toca el índice), `GIT_TERMINAL_PROMPT=0`
//!   y fuera `GIT_DIR`/`GIT_WORK_TREE`/`GIT_INDEX_FILE` heredados.
//! - Salida **en streaming con tope**: 400 KB de patch, 200 archivos y 2000 entradas de status;
//!   al llegar se corta en una frontera de archivo (`truncated`), no se devuelve un error.
//! - Base del diff: `HEAD` o el **árbol vacío** si el repo no tiene commits (D-T14).
//! - Errores esperables (no es un repo, git no instalado, timeout) viajan **dentro del payload**
//!   (`error`), no como `Err`, para que la UI los pinte tal cual (D-T17).

use std::process::Stdio;

use serde::Serialize;
use tokio::io::AsyncReadExt;
use tokio::process::Command;

/// Árbol vacío de git: base del diff cuando el repo todavía no tiene commits.
const EMPTY_TREE: &str = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
/// Tope del patch devuelto.
const MAX_PATCH: usize = 400 * 1024;
/// Tope de archivos en la lista del diff.
const MAX_DIFF_FILES: usize = 200;
/// Tope de entradas de `git status`.
const MAX_STATUS_ENTRIES: usize = 2000;
/// Tope de la salida de `git status` (por si 2000 entradas vienen con rutas enormes).
const MAX_STATUS_BYTES: usize = 2 * 1024 * 1024;
/// Tiempo máximo por invocación de git.
const GIT_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(10);

// --------------------------------------------------------------------------- tipos

/// Estado del repo (`git status --porcelain=v1 -z --branch`).
#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitStatus {
    pub repo: bool,
    pub branch: Option<String>,
    pub files: Vec<GitFile>,
    pub truncated: bool,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitFile {
    pub path: String,
    /// `M`, `A`, `D`, `R`, `C`, `U`, `?`…
    pub status: String,
    /// El cambio está en el índice (staged).
    pub staged: bool,
    /// Ruta original en un renombrado.
    pub orig_path: Option<String>,
}

/// Diff del working tree contra la base.
#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitDiff {
    pub repo: bool,
    pub patch: String,
    pub files: Vec<GitDiffFile>,
    /// El patch se cortó por tamaño.
    pub truncated: bool,
    /// La lista de archivos se cortó por número.
    pub truncated_files: bool,
    pub error: Option<String>,
}

/// Un commit del historial.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitCommit {
    pub hash: String,
    pub short: String,
    pub subject: String,
    pub author: String,
    /// Epoch en segundos.
    pub time: i64,
}

/// Historial del repo (`git log`).
#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitLog {
    pub repo: bool,
    pub commits: Vec<GitCommit>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitDiffFile {
    pub path: String,
    pub additions: u64,
    pub deletions: u64,
    pub binary: bool,
}

// --------------------------------------------------------------------------- git

struct Captured {
    stdout: Vec<u8>,
    truncated: bool,
}

fn git_command(workspace: &str) -> Command {
    let mut cmd = Command::new("git");
    cmd.arg("--no-pager").arg("-C").arg(workspace);
    cmd.stdin(Stdio::null());
    cmd.stdout(Stdio::piped());
    cmd.stderr(Stdio::piped());
    cmd.kill_on_drop(true);
    cmd.env("GIT_OPTIONAL_LOCKS", "0");
    cmd.env("GIT_TERMINAL_PROMPT", "0");
    for key in ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE"] {
        cmd.env_remove(key);
    }
    cmd
}

/// Ejecuta git y devuelve stdout (hasta `max_bytes`). `Err` solo para fallos esperables.
async fn run_git(workspace: &str, args: &[&str], max_bytes: usize) -> Result<Captured, String> {
    let mut cmd = git_command(workspace);
    cmd.args(args);

    let run = async {
        let mut child = cmd
            .spawn()
            .map_err(|cause| match cause.kind() {
                std::io::ErrorKind::NotFound => "git no está instalado".to_string(),
                _ => format!("no se pudo ejecutar git: {cause}"),
            })?;
        let mut stdout = child.stdout.take().ok_or_else(|| "sin stdout de git".to_string())?;
        let mut stderr = child.stderr.take().ok_or_else(|| "sin stderr de git".to_string())?;

        let mut buffer = Vec::new();
        let mut chunk = vec![0u8; 32 * 1024];
        let mut truncated = false;
        loop {
            let read = stdout.read(&mut chunk).await.map_err(|e| e.to_string())?;
            if read == 0 {
                break;
            }
            if buffer.len() + read > max_bytes {
                let room = max_bytes.saturating_sub(buffer.len());
                buffer.extend_from_slice(&chunk[..room]);
                truncated = true;
                let _ = child.start_kill();
                break;
            }
            buffer.extend_from_slice(&chunk[..read]);
        }

        let mut error_text = String::new();
        let _ = stderr.read_to_string(&mut error_text).await;
        let status = child.wait().await.map_err(|e| e.to_string())?;
        if !status.success() && !truncated {
            let first = error_text.lines().next().unwrap_or("git falló").trim().to_string();
            return Err(if first.is_empty() { "git falló".to_string() } else { first });
        }
        Ok(Captured {
            stdout: buffer,
            truncated,
        })
    };

    match tokio::time::timeout(GIT_TIMEOUT, run).await {
        Ok(result) => result,
        Err(_) => Err("git tardó más de 10 s (¿repo enorme o bloqueado?)".to_string()),
    }
}

// --------------------------------------------------------------------- parsers

/// Parte la salida `-z` en registros (NUL), sin el último vacío.
fn split_nul(bytes: &[u8]) -> Vec<&[u8]> {
    let mut out: Vec<&[u8]> = bytes.split(|byte| *byte == 0).collect();
    if out.last().is_some_and(|last| last.is_empty()) {
        out.pop();
    }
    out
}

fn text(bytes: &[u8]) -> String {
    String::from_utf8_lossy(bytes).to_string()
}

/// `## main...origin/main [ahead 1]` → `main`; `## No commits yet on main` → `main`.
fn parse_branch(record: &str) -> Option<String> {
    let rest = record.trim_start_matches("## ").trim();
    if rest.starts_with("No commits yet on ") {
        return Some(rest.trim_start_matches("No commits yet on ").to_string());
    }
    if rest.starts_with("HEAD (no branch)") {
        return None;
    }
    let name = rest.split("...").next().unwrap_or(rest).split(' ').next().unwrap_or(rest);
    if name.is_empty() {
        None
    } else {
        Some(name.to_string())
    }
}

/// `status --porcelain=v1 -z --branch` → rama + archivos.
///
/// Cada entrada es `XY ruta`; los renombrados/copias añaden **otro** registro con la ruta
/// original (`R  nuevo\0viejo\0`), por eso se recorre por índice y no por líneas.
pub fn parse_status(bytes: &[u8]) -> (Option<String>, Vec<GitFile>, bool) {
    let records = split_nul(bytes);
    let mut branch = None;
    let mut files: Vec<GitFile> = Vec::new();
    let mut truncated = false;
    let mut index = 0;

    while index < records.len() {
        let record = text(records[index]);
        index += 1;
        if record.is_empty() {
            continue;
        }
        if let Some(rest) = record.strip_prefix("## ") {
            branch = parse_branch(&format!("## {rest}"));
            continue;
        }
        if record.len() < 4 {
            continue;
        }
        if files.len() >= MAX_STATUS_ENTRIES {
            truncated = true;
            break;
        }
        let mut chars = record.chars();
        let x = chars.next().unwrap_or(' ');
        let y = chars.next().unwrap_or(' ');
        let path = record[3..].to_string();
        let mut orig_path = None;
        if matches!(x, 'R' | 'C') {
            if let Some(original) = records.get(index) {
                orig_path = Some(text(original));
                index += 1;
            }
        }
        // `XY`: X = índice, Y = árbol de trabajo. `??` es «no rastreado» y `U*` un conflicto
        // (no cuenta como cambio preparado).
        let status = if x == '?' {
            "?"
        } else if x != ' ' {
            "X"
        } else if y != ' ' {
            "Y"
        } else {
            " "
        };
        let status = match status {
            "X" => x.to_string(),
            "Y" => y.to_string(),
            other => other.to_string(),
        };
        let staged = x != ' ' && x != '?' && x != 'U';
        files.push(GitFile {
            path,
            status,
            staged,
            orig_path,
        });
    }

    (branch, files, truncated)
}

/// `diff --numstat -z` → archivos (`-` en las cifras = binario).
pub fn parse_numstat(bytes: &[u8]) -> Vec<GitDiffFile> {
    let mut files = Vec::new();
    for record in split_nul(bytes) {
        let line = text(record);
        if line.is_empty() {
            continue;
        }
        let mut parts = line.splitn(3, '\t');
        let additions = parts.next().unwrap_or("");
        let deletions = parts.next().unwrap_or("");
        let path = parts.next().unwrap_or("").to_string();
        if path.is_empty() {
            continue;
        }
        let binary = additions.trim() == "-" || deletions.trim() == "-";
        files.push(GitDiffFile {
            path,
            additions: additions.trim().parse().unwrap_or(0),
            deletions: deletions.trim().parse().unwrap_or(0),
            binary,
        });
    }
    files
}

/// `log --pretty=format:%H%x1f%h%x1f%an%x1f%at%x1f%s` → commits.
pub fn parse_log(bytes: &[u8]) -> Vec<GitCommit> {
    let mut commits = Vec::new();
    for line in text(bytes).lines() {
        if line.trim().is_empty() {
            continue;
        }
        let mut fields = line.split('\u{1f}');
        let hash = fields.next().unwrap_or("").to_string();
        let short = fields.next().unwrap_or("").to_string();
        let author = fields.next().unwrap_or("").to_string();
        let time = fields.next().unwrap_or("0").trim().parse().unwrap_or(0);
        let subject = fields.next().unwrap_or("").to_string();
        if hash.is_empty() {
            continue;
        }
        commits.push(GitCommit {
            hash,
            short,
            subject,
            author,
            time,
        });
    }
    commits
}

/// Solo se aceptan revisiones con forma de hash: nada de opciones de git.
pub fn is_safe_rev(rev: &str) -> bool {
    (4..=40).contains(&rev.len()) && rev.chars().all(|c| c.is_ascii_hexdigit())
}

/// Recorta el patch en la última frontera de archivo antes del límite.
///
/// Así no queda un parche a medias ni un carácter UTF-8 partido.
pub fn truncate_patch(patch: &str, limit: usize) -> (String, bool) {
    if patch.len() <= limit {
        return (patch.to_string(), false);
    }
    let head = &patch[..floor_char_boundary(patch, limit)];
    let cut = head.rfind("\ndiff --git ").map(|at| at + 1).or_else(|| head.rfind('\n'));
    match cut {
        Some(at) => (head[..at].to_string(), true),
        None => (String::new(), true),
    }
}

/// Baja `index` hasta una frontera de carácter UTF-8 válida.
fn floor_char_boundary(input: &str, mut index: usize) -> usize {
    if index >= input.len() {
        return input.len();
    }
    while index > 0 && !input.is_char_boundary(index) {
        index -= 1;
    }
    index
}

// -------------------------------------------------------------------- comandos

async fn status_of(workspace: &str) -> GitStatus {
    let base = match run_git(
        workspace,
        &["status", "--porcelain=v1", "-z", "--branch", "--untracked-files=normal"],
        MAX_STATUS_BYTES,
    )
    .await
    {
        Ok(captured) => captured,
        Err(error) => {
            return GitStatus {
                error: Some(error),
                ..GitStatus::default()
            }
        }
    };
    let (branch, files, truncated) = parse_status(&base.stdout);
    GitStatus {
        repo: true,
        branch,
        files,
        truncated: truncated || base.truncated,
        error: None,
    }
}

async fn diff_of(workspace: &str) -> GitDiff {
    // Base: HEAD si existe; si el repo no tiene commits, el árbol vacío.
    let base = match run_git(workspace, &["rev-parse", "--verify", "-q", "HEAD"], 128).await {
        Ok(_) => "HEAD".to_string(),
        Err(_) => EMPTY_TREE.to_string(),
    };

    let numstat = match run_git(
        workspace,
        &[
            "-c",
            "core.quotePath=false",
            "diff",
            &base,
            "--numstat",
            "-z",
            "--no-renames",
            "--no-color",
            "--no-ext-diff",
            "--no-textconv",
        ],
        512 * 1024,
    )
    .await
    {
        Ok(captured) => captured,
        Err(error) => {
            return GitDiff {
                error: Some(error),
                ..GitDiff::default()
            }
        }
    };
    let mut files = parse_numstat(&numstat.stdout);
    let truncated_files = files.len() > MAX_DIFF_FILES;
    files.truncate(MAX_DIFF_FILES);

    let patch = match run_git(
        workspace,
        &[
            "-c",
            "core.quotePath=false",
            "diff",
            &base,
            "--unified=3",
            "--no-renames",
            "--no-color",
            "--no-ext-diff",
            "--no-textconv",
        ],
        MAX_PATCH + 64 * 1024,
    )
    .await
    {
        Ok(captured) => captured,
        Err(error) => {
            return GitDiff {
                files,
                truncated_files,
                error: Some(error),
                ..GitDiff::default()
            }
        }
    };
    let (patch, truncated) = truncate_patch(&text(&patch.stdout), MAX_PATCH);

    GitDiff {
        repo: true,
        patch,
        files,
        truncated,
        truncated_files,
        error: None,
    }
}

async fn log_of(workspace: &str, limit: usize) -> GitLog {
    let limit = limit.clamp(1, 200).to_string();
    let pretty = "--pretty=format:%H\u{1f}%h\u{1f}%an\u{1f}%at\u{1f}%s".to_string();
    match run_git(
        workspace,
        &["log", "-n", &limit, &pretty, "--no-color", "--no-decorate"],
        512 * 1024,
    )
    .await
    {
        Ok(captured) => GitLog {
            repo: true,
            commits: parse_log(&captured.stdout),
            error: None,
        },
        // Un repo sin commits devuelve error en `git log`: no es un fallo del panel.
        Err(error) if error.contains("does not have any commits") || error.contains("unknown revision") => GitLog {
            repo: true,
            commits: Vec::new(),
            error: None,
        },
        Err(error) => GitLog {
            error: Some(error),
            ..GitLog::default()
        },
    }
}

async fn show_of(workspace: &str, rev: &str) -> GitDiff {
    if !is_safe_rev(rev) {
        return GitDiff {
            error: Some("revisión no válida".to_string()),
            ..GitDiff::default()
        };
    }
    let numstat = match run_git(
        workspace,
        &[
            "-c",
            "core.quotePath=false",
            "show",
            rev,
            "--numstat",
            "-z",
            "--no-renames",
            "--no-color",
            "--no-ext-diff",
            "--no-textconv",
            "--format=",
        ],
        512 * 1024,
    )
    .await
    {
        Ok(captured) => captured,
        Err(error) => {
            return GitDiff {
                error: Some(error),
                ..GitDiff::default()
            }
        }
    };
    let mut files = parse_numstat(&numstat.stdout);
    let truncated_files = files.len() > MAX_DIFF_FILES;
    files.truncate(MAX_DIFF_FILES);

    let patch = match run_git(
        workspace,
        &[
            "-c",
            "core.quotePath=false",
            "show",
            rev,
            "--unified=3",
            "--no-renames",
            "--no-color",
            "--no-ext-diff",
            "--no-textconv",
            "--format=",
        ],
        MAX_PATCH + 64 * 1024,
    )
    .await
    {
        Ok(captured) => captured,
        Err(error) => {
            return GitDiff {
                files,
                truncated_files,
                error: Some(error),
                ..GitDiff::default()
            }
        }
    };
    let (patch, truncated) = truncate_patch(&text(&patch.stdout), MAX_PATCH);
    GitDiff {
        repo: true,
        patch,
        files,
        truncated,
        truncated_files,
        error: None,
    }
}

/// Historial de commits del workspace (solo lectura).
#[tauri::command]
pub async fn git_log(workspace: String, limit: Option<usize>) -> GitLog {
    let log = log_of(&workspace, limit.unwrap_or(50)).await;
    eprintln!(
        "[git] log ws={workspace} repo={} commits={} error={:?}",
        log.repo,
        log.commits.len(),
        log.error
    );
    log
}

/// Diff de un commit concreto (solo lectura; solo hashes).
#[tauri::command]
pub async fn git_show(workspace: String, rev: String) -> GitDiff {
    let diff = show_of(&workspace, &rev).await;
    eprintln!(
        "[git] show ws={workspace} rev={rev} archivos={} patch={} bytes error={:?}",
        diff.files.len(),
        diff.patch.len(),
        diff.error
    );
    diff
}

/// Estado del repositorio del workspace (solo lectura).
#[tauri::command]
pub async fn git_status(workspace: String) -> GitStatus {
    let status = status_of(&workspace).await;
    eprintln!(
        "[git] status ws={workspace} repo={} rama={:?} archivos={} error={:?}",
        status.repo,
        status.branch,
        status.files.len(),
        status.error
    );
    status
}

/// Diff del working tree del workspace (solo lectura).
#[tauri::command]
pub async fn git_diff(workspace: String) -> GitDiff {
    let diff = diff_of(&workspace).await;
    eprintln!(
        "[git] diff ws={workspace} repo={} archivos={} patch={} bytes truncated={} error={:?}",
        diff.repo,
        diff.files.len(),
        diff.patch.len(),
        diff.truncated,
        diff.error
    );
    diff
}

// ---------------------------------------------------------------------- tests

#[cfg(test)]
mod tests {
    use super::*;

    fn bytes(input: &str) -> Vec<u8> {
        let mut raw = input.as_bytes().to_vec();
        raw.push(0);
        raw
    }

    #[test]
    fn status_con_renombrado_ocupa_dos_registros() {
        let (branch, files, truncated) = parse_status(&bytes(
            "## main...origin/main [ahead 1]\0R  nuevo.txt\0viejo.txt\0 M otro.txt\0?? sin-seguir.txt\0",
        ));
        assert_eq!(branch.as_deref(), Some("main"));
        assert!(!truncated);
        assert_eq!(files.len(), 3, "{files:?}");

        assert_eq!(files[0].path, "nuevo.txt");
        assert_eq!(files[0].orig_path.as_deref(), Some("viejo.txt"));
        assert_eq!(files[0].status, "R");
        assert!(files[0].staged);

        assert_eq!(files[1].path, "otro.txt");
        assert_eq!(files[1].status, "M");
        assert!(!files[1].staged);

        assert_eq!(files[2].path, "sin-seguir.txt");
        assert_eq!(files[2].status, "?");
        assert!(!files[2].staged);
    }

    #[test]
    fn status_con_espacios_y_acentos() {
        let (_, files, _) = parse_status(&bytes(" M carpeta con espacios/niño ñandú.md\0"));
        assert_eq!(files[0].path, "carpeta con espacios/niño ñandú.md");
        assert_eq!(files[0].status, "M");
    }

    #[test]
    fn status_sin_commits_y_head_suelto() {
        let (branch, _, _) = parse_status(&bytes("## No commits yet on main\0?? a.txt\0"));
        assert_eq!(branch.as_deref(), Some("main"));
        let (detached, _, _) = parse_status(&bytes("## HEAD (no branch)\0 M a.txt\0"));
        assert_eq!(detached, None);
    }

    #[test]
    fn status_borrado_y_conflicto() {
        let (_, files, _) = parse_status(&bytes("D  borrado.txt\0UU conflicto.txt\0"));
        assert_eq!(files[0].status, "D");
        assert_eq!(files[1].status, "U");
        assert!(!files[1].staged, "UU no es un cambio en el índice a efectos de UI");
    }

    #[test]
    fn numstat_lee_cifras_y_binarios() {
        let files = parse_numstat(&bytes("12\t3\tsrc/a.ts\0-\t-\tlogo.png\0"));
        assert_eq!(files.len(), 2);
        assert_eq!(files[0].additions, 12);
        assert_eq!(files[0].deletions, 3);
        assert!(!files[0].binary);
        assert!(files[1].binary);
    }

    #[test]
    fn el_patch_se_corta_en_la_frontera_de_archivo() {
        let patch = format!(
            "diff --git a/a b/a\n{pad}\ndiff --git a/b b/b\nsegundo\n",
            pad = "x".repeat(200)
        );
        let (cut, truncated) = truncate_patch(&patch, 200);
        assert!(truncated);
        assert!(cut.starts_with("diff --git a/a b/a"));
        assert!(!cut.contains("a/b b/b"), "cortó a mitad del segundo: {cut:?}");
    }

    #[test]
    fn un_patch_pequeno_no_se_toca() {
        let (cut, truncated) = truncate_patch("diff --git a/a b/a\n", 100);
        assert!(!truncated);
        assert_eq!(cut, "diff --git a/a b/a\n");
    }

    /// Repo desechable con un commit y cambios variados (integración real, no solo parseo).
    fn temp_repo(name: &str) -> Option<std::path::PathBuf> {
        let dir = std::env::temp_dir().join(format!("pi-git-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).ok()?;
        let git = |args: &[&str]| {
            std::process::Command::new("git")
                .args(["-C", dir.to_str()?, "-c", "user.email=qa@example.com", "-c", "user.name=qa"])
                .args(args)
                .output()
                .ok()
        };
        git(&["init", "-q", "-b", "main"])?;
        std::fs::write(dir.join("a.txt"), "uno\n").ok()?;
        std::fs::write(dir.join("fuera.txt"), "x\n").ok()?;
        git(&["add", "."])?;
        git(&["commit", "-qm", "init"])?;
        Some(dir)
    }

    #[tokio::test]
    async fn status_real_de_un_repo_con_cambios() {
        let Some(dir) = temp_repo("status") else {
            eprintln!("git no disponible: se omite");
            return;
        };
        std::fs::write(dir.join("a.txt"), "dos\n").unwrap();
        std::fs::write(dir.join("nuevo.txt"), "nuevo\n").unwrap();
        std::process::Command::new("git")
            .args(["-C", dir.to_str().unwrap(), "add", "nuevo.txt"])
            .output()
            .unwrap();
        std::fs::write(dir.join("suelto.txt"), "suelto\n").unwrap();

        let status = status_of(dir.to_str().unwrap()).await;
        assert!(status.repo);
        assert_eq!(status.branch.as_deref(), Some("main"));
        let por_ruta = |path: &str| status.files.iter().find(|f| f.path == path).cloned();
        assert_eq!(por_ruta("a.txt").map(|f| f.status), Some("M".to_string()));
        assert_eq!(por_ruta("nuevo.txt").map(|f| f.staged), Some(true));
        assert_eq!(por_ruta("suelto.txt").map(|f| f.status), Some("?".to_string()));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn diff_real_trae_patch_y_cifras() {
        let Some(dir) = temp_repo("diff") else { return };
        std::fs::write(dir.join("a.txt"), "uno\ndos\n").unwrap();
        std::fs::write(dir.join("logo.bin"), [0u8, 159, 146, 150]).unwrap();
        std::process::Command::new("git")
            .args(["-C", dir.to_str().unwrap(), "add", "logo.bin"])
            .output()
            .unwrap();

        let diff = diff_of(dir.to_str().unwrap()).await;
        assert!(diff.repo, "error: {:?}", diff.error);
        assert!(diff.patch.contains("a.txt"), "sin patch: {}", diff.patch);
        assert!(diff.patch.contains("+dos"), "patch inesperado: {}", diff.patch);
        let a = diff.files.iter().find(|f| f.path == "a.txt").expect("a.txt");
        assert_eq!(a.additions, 1);
        assert_eq!(a.deletions, 0);
        let bin = diff.files.iter().find(|f| f.path == "logo.bin").expect("binario");
        assert!(bin.binary, "no marcó el binario: {bin:?}");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn repositorio_sin_commits_usa_el_arbol_vacio() {
        let dir = std::env::temp_dir().join(format!("pi-git-empty-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let init = std::process::Command::new("git")
            .args(["-C", dir.to_str().unwrap(), "init", "-q", "-b", "main"])
            .output();
        if init.is_err() {
            return;
        }
        std::fs::write(dir.join("primero.txt"), "hola\n").unwrap();
        let diff = diff_of(dir.to_str().unwrap()).await;
        // Sin `git add` el archivo no está en el índice: el diff puede ir vacío, pero no fallar.
        assert!(diff.error.is_none(), "error inesperado: {:?}", diff.error);
        let status = status_of(dir.to_str().unwrap()).await;
        assert!(status.repo);
        assert_eq!(status.branch.as_deref(), Some("main"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn directorio_sin_git_da_error_claro() {
        let dir = std::env::temp_dir().join(format!("pi-git-none-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let status = status_of(dir.to_str().unwrap()).await;
        assert!(!status.repo);
        assert!(status.error.is_some(), "sin mensaje de error");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn log_parsea_campos_y_omite_lineas_vacias() {
        let raw = "abc123\u{1f}abc123\u{1f}Pelete\u{1f}1700000000\u{1f}primer commit\n\ndef456\u{1f}def456\u{1f}Otra\u{1f}1700000100\u{1f}segundo\n";
        let commits = parse_log(raw.as_bytes());
        assert_eq!(commits.len(), 2);
        assert_eq!(commits[0].short, "abc123");
        assert_eq!(commits[0].author, "Pelete");
        assert_eq!(commits[0].time, 1_700_000_000);
        assert_eq!(commits[1].subject, "segundo");
    }

    #[test]
    fn solo_se_aceptan_hashes_como_revision() {
        assert!(is_safe_rev("abc1234"));
        assert!(is_safe_rev(&"a".repeat(40)));
        assert!(!is_safe_rev("HEAD"));
        assert!(!is_safe_rev("--output=/tmp/x"));
        assert!(!is_safe_rev("abc"));
        assert!(!is_safe_rev("abc; rm -rf /"));
    }

    #[tokio::test]
    async fn log_y_show_de_un_repo_real() {
        let Some(dir) = temp_repo("log") else { return };
        std::fs::write(dir.join("a.txt"), "dos\n").unwrap();
        std::process::Command::new("git")
            .args(["-C", dir.to_str().unwrap(), "-c", "user.email=q@a", "-c", "user.name=q", "commit", "-qam", "cambio en a"])
            .output()
            .unwrap();

        let log = log_of(dir.to_str().unwrap(), 10).await;
        assert!(log.repo, "error: {:?}", log.error);
        assert!(!log.commits.is_empty(), "sin commits");
        let head = &log.commits[0];
        assert_eq!(head.subject, "cambio en a");

        let show = show_of(dir.to_str().unwrap(), &head.hash).await;
        assert!(show.error.is_none(), "error: {:?}", show.error);
        assert!(show.patch.contains("+dos"), "patch: {}", show.patch);
        assert!(show.files.iter().any(|f| f.path == "a.txt"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn el_recorte_no_parte_un_caracter_utf8() {
        let patch = "á".repeat(400);
        let (cut, truncated) = truncate_patch(&patch, 101);
        assert!(truncated);
        // La cadena sigue siendo UTF-8 válido (si se hubiera cortado a mitad, `&str` habría entrado en pánico antes).
        assert!(cut.chars().all(|c| c == 'á'));
    }
}
