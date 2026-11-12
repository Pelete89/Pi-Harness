# Plan — Visor y editor de archivos del workspace

**Estado:** **F1–F3 implementadas** (rev. 3, 2026-11-12).
**Ámbito:** árbol del proyecto, pestañas y edición de archivos de **texto** en los dos motores
(Pi y opencode).
**Documentos relacionados:** `docs/plan-pi-terminal-y-cambios.md` (patrón de Rust para PTY y
git), `docs/plan-opencode.md` §3.4 (reparto de componentes entre motores), `AGENTS.md`
(arquitectura y trampas vigentes).

**Decisiones de partida (usuario):**

1. **Lectura y escritura** (editar y guardar).
2. **Solo el workspace** de la sesión: nada de rutas externas.
3. **Solo texto**: sin previsualizar imágenes, PDF ni binarios.
4. **Pestañas**: varios archivos abiertos a la vez.

**Implementado en F1 (2026-11-10):**

- `src-tauri/src/files.rs`: `fs_list` y `fs_read` con `expand_home`, confinamiento al workspace,
  detección de BOM/CRLF/binarios, tope de 1 MiB y tests de `cargo test`.
- `src/lib/files.ts`, `src/lib/codeMirror.ts`, `src/lib/editorTheme.ts` y
  `src/components/{FilesPanel,FileTree,CodeEditor}.tsx`.
- Botón «archivos» en el compositor de Pi y en la cabecera de opencode; panel compartido.
- Apertura desde las tarjetas `read`/`write`/`edit` y `Ctrl+F` del chat corregido para no
  pisar la búsqueda de CodeMirror.
- Medido: el chunk diferido de CodeMirror es **769 KB (272 KB gzip)**; solo se descarga al abrir
  el panel y no cambia el chunk de Pi/opencode.

**Implementado en F2–F3 (2026-11-12):**

- `fs_write` atómico con conflicto por `mtime`, `force`, permisos, EOL/BOM y rechazo de archivos
  de solo lectura; `fs_create`, `fs_find` y `fs_stat` (+ tests; **17** en `files.rs`).
- `ConfirmDialog` compartido, dirty, `Ctrl/⌘+S`, conflicto, `saveAll`/`discardAll` y guardas al
  cambiar de workspace/sesión/motor/cierre de ventana.
- «Ir a archivo» con `Ctrl/⌘+P`, crear archivo, clic en las rutas de los paneles de cambios,
  aviso «cambió en disco» y permiso `core:window:allow-close`.

---

## 1. Objetivo y no-objetivos

### 1.1 Sí entra

1. Un **panel de archivos** que se abre desde el compositor (Pi) o la cabecera de sesión
   (opencode), con el árbol del workspace.
2. **Árbol perezoso** (una llamada por directorio), filtro por nombre y refresco manual.
3. **Pestañas** con archivo activo, indicador de cambios sin guardar, cierre y reapertura.
4. **Lectura** de archivos de texto con resaltado de sintaxis, números de línea, búsqueda,
   plegado y ajuste de línea.
5. **Escritura** con guardado explícito (`Ctrl/⌘+S`) y detección de cambios externos.
6. **Todo en Rust**, con confinamiento al workspace y pruebas unitarias del resolutor de rutas.
7. **Un solo componente compartido** por los dos motores (sin duplicar editor ni árbol).

### 1.2 No entra (a propósito)

- **Imágenes, PDF y binarios**: se muestran como «no soportado» con tamaño y ruta; no se
  previsualizan ni se editan. «Abrir con la app del sistema» queda para otra fase.
- **Rutas fuera del workspace** (incluido `~/.pi/agent`): el panel es del proyecto, no un gestor
  de archivos del usuario.
- **Renombrar, mover o borrar**: crear un archivo vacío sí está implementado (F3); renombrar,
  mover y borrar quedan fuera porque son operaciones destructivas y necesitan su propio flujo
  de confirmación.
- **LSP, autocompletado semántico, formateo al guardar, diagnósticos**: CodeMirror da edición
  cómoda, no un IDE.
- **Git** (stage, commit, revert, culpa): el panel de cambios ya existe y es de solo lectura en Pi.
- **Vigilancia del sistema de archivos** (`notify`/watch): el árbol se refresca a mano y el
  guardado detecta conflictos. Un watcher añade dependencias y carreras con el agente.
- **Persistir las pestañas entre reinicios**: se pierden al cerrar la app (con aviso si hay
  cambios, ver F3). Persistirlas obligaría a decidir qué hacer con archivos que ya no existen.
- **Windows**: el proyecto soporta Linux y macOS.

---

## 2. Estado de partida (comprobado)

| Pieza | Dónde | Qué hay y qué se reutiliza |
|---|---|---|
| Confinamiento al workspace | `src-tauri/src/pty.rs` (`set_root` + `canonicalize` + `starts_with`) | Patrón ya probado para el PTY; se replica en el módulo de archivos |
| Comandos Rust sin estado | `src-tauri/src/git.rs` | Comandos `async`, errores esperables **dentro** del payload, `cargo test` con repos temporales |
| Paneles superpuestos | `SessionInfoPanel`, `TerminalPanel`, `DiffPanel` | Cajón `absolute` redimensionable, `Esc`, `overscroll-contain`, `z-30` |
| Editor de texto actual | `components/CodeBlock.tsx` | `highlight.js` **solo para pintar** bloques del chat; no sirve para editar |
| Tema | `src/index.css` + `src/lib/theme.ts` | Variables CSS (`--zinc-*`, `--amber-*`, …) y `data-theme`; el editor debe usarlas para no duplicar paletas |
| Preferencias | `src/lib/prefs.ts` | Patrón `loadX`/`saveX` + `clamp` para anchos |
| Tarjetas de herramienta | `components/ToolCard.tsx` + `components/Chat.tsx` | Compartidas por los dos motores; el `path` ya se usa en `toolSummary` |
| Paneles de cambios | `components/DiffPanel.tsx` (compartido), `components/ChangesPanel.tsx` (Pi), `src/opencode/DiffPanel.tsx` | Se les puede añadir un `onOpenFile` opcional |
| Raíz de opencode | `src/opencode/App.tsx` | `session.location.directory ?? directory`; los worktrees cambian de directorio |
| Dependencias JS | `package.json` | **No hay CodeMirror**; sí `lucide-react`, `react`, Tailwind |
| Dependencias Rust | `src-tauri/Cargo.toml` | `tokio`, `serde`, `tauri`; **no hace falta ninguna nueva** |

**Conclusión:** el único añadido de dependencias es **CodeMirror 6** (editor) y sus paquetes de
lenguaje. Todo lo demás (Rust, diálogos, paneles, tema, prefs) ya existe.

---

## 3. Decisiones

### D-V1 · La E/S de archivos vive en Rust, no en el sidecar

- El panel es **del proyecto**, no de Pi: igual que `git.rs` y `pty.rs`, no depende de que el
  sidecar esté vivo ni toca `piBridge.ts`.
- Los dos motores usan **los mismos comandos**; no hay dos implementaciones ni dos formas de
  resolver rutas.
- El confinamiento y los topes se prueban con `cargo test`.
- Coste estimado: ~350 líneas de Rust (con tests), sin dependencias nuevas.

### D-V2 · `root` viaja en cada llamada; no hay estado global

- Firma: `fs_read(root, path)`, `fs_write(root, path, …)`, `fs_list(root, path)`.
- `root` se canonicaliza y toda ruta debe quedar **dentro**. Se aceptan rutas relativas
  (se unen a `root`) y absolutas (se validan).
- Motivo: la raíz cambia con el workspace, con la sesión y con los worktrees de opencode; un
  `set_root` global reproduce las carreras que ya se evitaron en `pi_init`.
- **No es una sandbox contra XSS**: `tauri.conf.json` tiene `"csp": null` y el PTY ya da un shell
  dentro del workspace. El objetivo es que un error de la UI no lea/escriba fuera del proyecto,
  no contener código malicioso (ver §11).

### D-V3 · Lectura: UTF-8 estricto, con EOL y BOM preservados

- Tope de **1 MiB** por archivo. Si se supera, se devuelve un prefijo y `truncated: true`; la
  pestaña es **de solo lectura** (guardar un prefijo destruiría el resto).
- **NUL** en el buffer leído o **UTF-8 inválido** → `binary: true`, sin texto. No se usa
  `from_utf8_lossy`: guardar después corrompería el archivo silenciosamente.
- Se detecta **BOM** UTF-8 y **CRLF**; el editor trabaja siempre con `\n` y al guardar se
  restaura el EOL y el BOM originales.
- El corte por tamaño se hace en una **frontera de carácter** UTF-8 (si el error de decodificación
  es solo «secuencia incompleta al final», se recorta; si hay un byte inválido en medio, es binario).

### D-V4 · Escritura atómica, con conflicto y `force`

- Se escribe en un temporal **en el mismo directorio** (`.<nombre>.pi-harness-<pid>.tmp`,
  `create_new`) y se hace `rename` sobre el destino. Si falla la escritura, el original queda intacto.
- Se conserva el **modo** del archivo existente (`PermissionsExt` en Unix); un archivo nuevo nace
  0644. No se conservan xattrs/ACLs (documentado).
- **Conflicto**: el cliente manda `baseMtimeMs` (la `mtime` de la lectura). Si la `mtime` actual
  no coincide, no se escribe y se devuelve `conflict: true`. El usuario decide:
  **sobrescribir** (`force: true`), **recargar** (descarta sus cambios) o **cancelar**.
- Se rechaza guardar si el archivo está truncado, es binario o no es UTF-8.
- Topes: 1 MiB de texto lógico y 2 MiB de bytes finales (un CRLF puede duplicar el tamaño).
- El temporal se borra si algo falla; nunca se deja basura en el proyecto.

### D-V5 · CodeMirror 6, cargado en diferido, una instancia por pestaña

- Se descarta **Monaco** (pesa varios MB y trae workers) y se descarta un `<textarea>` con
  `hljs` encima (sin números de línea, plegado, búsqueda ni resaltado fiable al editar).
- CodeMirror 6 es modular, se carga con `import()` desde `FilesPanel` (igual que `xterm` en
  `TerminalPanel`) y **no engorda el chunk de Pi ni el de opencode**.
- Una instancia por pestaña, oculta con `hidden` en vez de desmontada: así se conservan
  **deshacer/rehacer, cursor y scroll** al cambiar de pestaña. Si el número de pestañas crece
  mucho, se puede pasar a un único `EditorView` con un `EditorState` por pestaña (anotado en §12).
- El editor es **no controlado**: `value` solo se usa al montar o al recargar; los cambios van
  por `onChange`. Así no se reescribe el documento en cada render.
- Al mostrarse una pestaña oculta se llama a `view.requestMeasure()` (un contenedor `display:none`
  mide 0 y CodeMirror necesita recalcular).

### D-V6 · Las pestañas viven dentro de `FilesPanel`, siempre montado

- El estado (pestañas, texto, `saved`, `mtime`, EOL, BOM, errores) vive en `FilesPanel`.
  `App` solo guarda `filesOpen` y una `ref` al panel.
- El panel **se queda montado** aunque esté cerrado (`hidden`): cerrar el cajón no pierde las
  pestañas ni los cambios sin guardar, y la `ref` puede avisar de ellos en cualquier momento.
- API imperativa (lo que necesitan los dos motores):

  ```ts
  export interface FilesHandle {
    openFile(path: string): void;      // abre o enfoca una pestaña
    dirtyCount(): number;              // pestañas con cambios sin guardar
    saveAll(): Promise<boolean>;       // false si algún guardado falla o hay conflicto
    discardAll(): void;                // cierra todo sin preguntar (tras confirmar fuera)
  }
  ```

- Motivo: duplicar este estado en los dos `App.tsx` sería peor; y un store global rompería el
  estilo del proyecto (estado en `App`, props hacia abajo).

### D-V7 · Cambiar de workspace (o de motor) con cambios exige confirmación

- `changeWorkspace`, `openSession` cuando cambia el `cwd`, abrir un worktree en opencode y
  `switchToOpenCode`/`switchToPi` consultan `dirtyCount()`.
- Si hay cambios, `App` abre un `ConfirmDialog` compartido con tres salidas:
  **guardar y continuar**, **descartar y continuar**, **cancelar**.
- Si «guardar» falla (conflicto, permisos), la acción pendiente **no** se ejecuta: se abre el panel
  para que el usuario resuelva el conflicto.
- `FilesPanel` resetea sus pestañas cuando cambia `root`; `App` llama antes a `discardAll()`.

### D-V8 · Entradas al panel

1. **Botón** en el compositor de Pi (junto a cambios/terminal/ficha) y en la cabecera de sesión de
   opencode (junto a «cambios» y «terminal»).
2. **Tarjetas de herramienta** (`read`, `write`, `edit`): un icono junto a la ruta abre el archivo.
   Hay que aceptar `args.path` (Pi) y `args.filePath`/`args.file_path` (opencode) sin romper
   `toolSummary`, que hoy solo mira `path`.
3. **Paneles de cambios**: clic en el nombre de un archivo de `DiffPanel` → abrirlo. El panel
   compartido gana `onOpenFile?: (path: string) => void`; Pi y opencode lo pasan si el panel de
   archivos está disponible.
4. **No** se abre automáticamente al leer/escribir el agente: el panel es del usuario.

### D-V9 · Raíz por motor

- **Pi**: `workspace` (el cwd de la sesión).
- **opencode**: `session?.location?.directory ?? directory`. En un worktree, la raíz es el
  directorio del worktree, no el repo principal.
- Si la raíz aún no se conoce (opencode arrancando), el botón está deshabilitado con un `title`
  que lo explica.

### D-V10 · Un componente y un módulo de E/S compartidos

- `src/components/FilesPanel.tsx` + `FileTree.tsx` + `CodeEditor.tsx` + `ConfirmDialog.tsx`.
- `src/lib/files.ts` son envoltorios de `invoke` y tipos; **no** toca `src/lib/pi.ts` ni
  `src/types/pi.ts`, así que opencode puede importarlo sin romper la regla de aislamiento.
- `src/lib/codeMirror.ts` y `src/lib/editorTheme.ts` también son compartidos.

### D-V11 · Directorios ignorados por lista fija, no por `.gitignore`

- Se ocultan por defecto `.git`, `node_modules`, `target`, `dist`, `build`, `.next`, `.venv`,
  `venv`, `__pycache__`, `coverage`, `.cache`…
- No se parsea `.gitignore`: hacerlo bien (negaciones, global, submódulos) es un proyecto aparte.
- Un interruptor «ver todo» muestra los ignorados y permite expandirlos. Los dotfiles normales
  (`.env`, `.editorconfig`) se muestran: el agente ya los ve y ocultarlos daría una imagen falsa
  del proyecto. No hay redacción de secretos.

### D-V12 · Solo lectura clara cuando no se puede editar

| Condición | Resultado |
|---|---|
| `size > 1 MiB` | texto truncado, `truncated`, banner «demasiado grande» y guardado deshabilitado |
| NUL o UTF-8 inválido | pestaña «binario / no UTF-8», sin contenido editable |
| Ruta fuera de `root` | error de la pestaña, nunca se abre |
| Directorio o archivo especial | error claro |
| Sin permisos de escritura | se puede leer; al guardar, error del sistema tal cual |
| Enlace simbólico fuera de `root` | error; no se sigue |
| Archivo borrado entre abrir y guardar | conflicto; se puede recrear con `force` o descartar |

### D-V13 · Sin recarga automática de pestañas

- El agente puede estar editando el mismo archivo. Recargar solo porque cambió la `mtime`
  borraría lo que el usuario está escribiendo.
- La pestaña tiene **recargar** (con confirmación si está sucia) y el guardado detecta el
  conflicto. En F3 se puede añadir un aviso «cambió en disco» al enfocar la pestaña, con `fs_stat`.

### D-V14 · Enlaces simbólicos

- Se resuelven con `canonicalize`; el destino debe quedar dentro de `root`. Un enlace a
  `/etc/passwd` o a `~/.ssh` se rechaza.
- En el árbol, un enlace a un **directorio** se lista pero **no se expande** (evita bucles);
  un enlace a un **archivo** dentro del workspace se puede leer.
- **Para escribir no se acepta un enlace como componente final**: se rechaza con
  `symlink_metadata` incluso si apunta dentro, porque un `rename` sobre el enlace podría acabar
  escribiendo en el destino. La lectura sí puede seguir enlaces internos.
- Se acepta la carrera TOCTOU de un directorio sustituido entre la comprobación y el `rename`;
  no se añade `openat` en v1 (ver §11).

### D-V15 · Teclado y foco

- `Ctrl/⌘+S`: guardar la pestaña activa. Keymap de CodeMirror + manejador del panel cuando el
  foco está en el árbol o en las pestañas; `preventDefault` para que el webview no abra su
  diálogo de guardar página.
- `Ctrl/⌘+F`: **dentro del editor** abre el panel de búsqueda de CodeMirror. Hay que ajustar el
  atajo global de `Chat.tsx` para que ignore `event.defaultPrevented` (hoy abre la búsqueda del
  chat aunque el foco esté en otro sitio).
- `Esc`: cierra el panel **solo** si no hay cambios sin guardar y el foco no está dentro de
  `.cm-editor` (CodeMirror usa `Esc` para cerrar su búsqueda). Con cambios, no se cierra por
  accidente.
- `Tab` inserta indentación (se añade `indentWithTab` al keymap); el resto de atajos son los de
  `basicSetup`.

### D-V16 · Tema y tipografía

- El tema del editor se define con **variables CSS** (`rgb(var(--zinc-800))`, etc.), así que
  claro/oscuro cambia sin recrear el editor ni perder el historial.
- Tamaño de letra en `rem` (p. ej. `0.8125rem`), para que Ajustes → tamaño de fuente escale el
  código igual que el resto de la UI.
- Paleta de sintaxis: comentarios `zinc-500`, palabras clave `amber-400`, cadenas `emerald-300`,
  números `sky-300`, tipos `violet-300`, funciones `blue-300`, inválido `red-400`. Se define un
  `HighlightStyle` propio, no se carga un tema entero.

---

## 4. Contrato de datos

### 4.1 Rust (`src-tauri/src/files.rs`)

```rust
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FsListing {
    pub path: String,          // absoluta canonicalizada
    pub rel: String,           // relativa a root, con '/'
    pub entries: Vec<FsEntry>,
    pub truncated: bool,       // más de MAX_ENTRIES
    pub error: Option<String>, // error esperable (no es directorio, sin permisos…)
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FsEntry {
    pub name: String,
    pub path: String,
    pub rel: String,
    pub dir: bool,
    pub size: u64,
    pub symlink: bool,
    pub ignored: bool,         // está en la lista de D-V11
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FsFile {
    pub path: String,
    pub rel: String,
    pub text: String,          // normalizado a '\n'
    pub size: u64,
    pub mtime_ms: i64,         // para detectar conflictos
    pub truncated: bool,
    pub binary: bool,
    pub eol: String,           // "lf" | "crlf"
    pub bom: bool,
    pub error: Option<String>,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FsSave {
    pub ok: bool,
    pub conflict: bool,
    pub mtime_ms: Option<i64>,
    pub size: Option<u64>,
    pub error: Option<String>,
}
```

Comandos:

```rust
#[tauri::command]
pub async fn fs_list(root: String, path: String) -> Result<FsListing, String>;

#[tauri::command]
pub async fn fs_read(root: String, path: String) -> Result<FsFile, String>;

#[tauri::command]
pub async fn fs_write(
    root: String,
    path: String,
    contents: String,
    eol: String,           // "lf" | "crlf"
    bom: bool,
    base_mtime_ms: Option<i64>,
    force: Option<bool>,
) -> Result<FsSave, String>;

// F3
#[tauri::command]
pub async fn fs_create(root: String, path: String) -> Result<FsSave, String>;

#[tauri::command]
pub async fn fs_find(root: String, query: String, limit: Option<usize>)
    -> Result<Vec<FsEntry>, String>;
```

- Los comandos son `async` y hacen la E/S dentro de `tauri::async_runtime::spawn_blocking`,
  para no bloquear el runtime de Tokio con discos lentos.
- Los errores **esperables** («fuera del workspace», «es un directorio», «sin permisos», «cambió
  en disco») viajan en `error`/`conflict` y se pintan en la pestaña. Un `Err(String)` se reserva
  para fallos del propio comando (argumentos imposibles, pánico de E/S inesperado).
- Tauri v2 convierte los argumentos camelCase del JS a snake_case en Rust (`baseMtimeMs` →
  `base_mtime_ms`), como ya ocurre en `pi_auth_check_key`.

### 4.2 TypeScript (`src/lib/files.ts`)

```ts
export type Eol = "lf" | "crlf";

export interface FsEntry { name: string; path: string; rel: string; dir: boolean; size: number; symlink: boolean; ignored: boolean }
export interface FsListing { path: string; rel: string; entries: FsEntry[]; truncated: boolean; error: string | null }
export interface FsFile { path: string; rel: string; text: string; size: number; mtimeMs: number; truncated: boolean; binary: boolean; eol: Eol; bom: boolean; error: string | null }
export interface FsSave { ok: boolean; conflict: boolean; mtimeMs: number | null; size: number | null; error: string | null }
export interface FsFind { entries: FsEntry[]; truncated: boolean; error: string | null }
export interface FsStat { path: string; rel: string; exists: boolean; isFile: boolean; size: number; mtimeMs: number; error: string | null }

export const MAX_TEXT_BYTES = 1_048_576;   // debe coincidir con la constante de `files.rs`

export function listDir(root: string, path: string): Promise<FsListing>;
export function readFile(root: string, path: string): Promise<FsFile>;
export function writeFile(root: string, path: string, contents: string, eol: Eol, bom: boolean, baseMtimeMs: number, force?: boolean): Promise<FsSave>;
export function createFile(root: string, path: string): Promise<FsSave>;
export function findFiles(root: string, query: string, limit?: number): Promise<FsFind>;
export function statFile(root: string, path: string): Promise<FsStat>;

/** Lenguaje de CodeMirror a partir de la extensión; `null` = texto plano. */
export function languageOf(path: string): LanguageId | null;
```

---

## 5. Backend: `src-tauri/src/files.rs`

### 5.1 Resolución de rutas (la pieza crítica)

```rust
const MAX_TEXT_BYTES: u64 = 1024 * 1024;
const MAX_ENTRIES: usize = 2000;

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
    let path = std::fs::canonicalize(expand_home(root))
        .map_err(|_| format!("el workspace no existe: {root}"))?;
    if !path.is_dir() {
        return Err(format!("el workspace no es un directorio: {}", path.display()));
    }
    Ok(path)
}

/// Para leer/abrir: la ruta debe existir y, tras resolver enlaces, seguir dentro de root.
fn existing_in_root(root: &Path, input: &str) -> Result<PathBuf, String> {
    let raw = Path::new(input);
    let joined = if raw.is_absolute() { raw.to_path_buf() } else { root.join(raw) };
    let canon = std::fs::canonicalize(&joined)
        .map_err(|_| format!("no existe: {}", joined.display()))?;
    if !canon.starts_with(root) {
        return Err(format!("fuera del workspace: {}", canon.display()));
    }
    Ok(canon)
}

/// Para escribir: si el archivo existe se resuelve; si no, se resuelve el padre.
fn writable_in_root(root: &Path, input: &str) -> Result<PathBuf, String> {
    let raw = Path::new(input);
    let joined = if raw.is_absolute() { raw.to_path_buf() } else { root.join(raw) };
    let parent = joined.parent().ok_or("ruta sin padre")?;
    let parent = std::fs::canonicalize(parent)
        .map_err(|_| format!("no existe el directorio: {}", parent.display()))?;
    if !parent.starts_with(root) {
        return Err(format!("fuera del workspace: {}", parent.display()));
    }
    let name = joined.file_name().ok_or("ruta sin nombre de archivo")?;
    let target = parent.join(name);
    // No se escribe a través de un enlace final, ni siquiera si apunta dentro: el `rename`
    // sustituiría el destino. `symlink_metadata` también detecta enlaces colgantes.
    if let Ok(meta) = std::fs::symlink_metadata(&target) {
        if meta.file_type().is_symlink() {
            return Err(format!("no se escribe a través de un enlace: {}", target.display()));
        }
    }
    Ok(target)   // el destino puede no existir todavía
}
```

Reglas adicionales:

- Rechazar `..` explícitamente es redundante con `canonicalize`, pero conviene comprobar que el
  nombre final es un componente normal y que no hay bytes nulos.
- Para un archivo existente, `canonicalize` resuelve el enlace: si el destino está fuera, se
  rechaza. Para escribir se usa la ruta **canonicalizada del destino**, no la del enlace, para no
  sustituir el enlace por un archivo regular.
- `rel` se calcula con `strip_prefix(root)` y se normaliza a `/` (Linux/macOS ya lo usan).

### 5.2 `fs_list`

- Un solo nivel (`read_dir`), sin recursión. `path` vacío o `"."` lista la **raíz** (la UI
  nunca manda `~` como `path`: la tilde solo se expande en `root_of`).
- Orden: directorios primero, luego archivos; dentro, `to_lowercase()` y desempate por nombre.
- `.`/`..` fuera. Nombres con UTF-8 inválido se muestran con `to_string_lossy` y se marcan como
  no se pueden abrir (limitación del IPC de strings; anotada en §15).
- `ignored` se calcula con la lista fija; el frontend decide si ocultarlos.
- Tope de 2000 entradas; `truncated` avisa y la UI lo pinta.
- No se sigue ningún enlace para
  listar: `symlink: true` y `dir` refleja el destino (un enlace a un directorio se pinta como
  carpeta con icono de enlace), pero el frontend no lo expande (evita bucles).

### 5.3 `fs_read`

1. `existing_in_root` + `metadata` y exigir `is_file()`.
2. Leer como máximo `MAX_TEXT_BYTES + 1` bytes; `truncated = len > MAX`.
3. Si `truncated`, recortar a `MAX` en frontera UTF-8:
   - `String::from_utf8` estricto;
   - si el error es solo una secuencia incompleta al final (`error_len().is_none()`), recortar a
     `valid_up_to()`;
   - si hay un byte inválido en medio (`error_len().is_some()`), `binary: true`.
4. NUL en el buffer leído (no solo al principio) → `binary: true`.
5. BOM UTF-8 → quitarlo del texto y `bom: true`.
6. EOL: contar `\r\n` y `\n` sueltos; `crlf` si los primeros son más; normalizar `\r\n` → `\n`
   para el editor.
7. `mtime_ms` de `metadata.modified()` (epoch ms); `size` del metadata.
8. Si no se puede leer (permisos), `error` con el mensaje del sistema y `text: ""`.

### 5.4 `fs_write`

1. `writable_in_root` (que ya rechaza un enlace final); si el destino existe, `metadata` y
   exigir `is_file()` (nunca un directorio ni un dispositivo).
2. Si `force != true` y `base_mtime_ms` es `Some`:
   - si el archivo ya no existe → `conflict: true` («el archivo ya no existe»);
   - si la `mtime` actual no coincide → `conflict: true` («cambió en disco»).
3. Validar tamaño: `contents.len() <= MAX_TEXT_BYTES`; el tamaño final con EOL ≤ 2 MiB.
4. Reconstruir bytes: `\n` → `\r\n` si `eol == "crlf"`; BOM delante si `bom`.
5. Temporal en el mismo directorio con `create_new`; escribir, `sync_all`, copiar permisos del
   original (si existe) y `rename` sobre el destino. En error, borrar el temporal.
6. Devolver `mtime_ms` nuevo (releer metadata) y `ok: true`.

Notas:

- El campo `error` lleva el motivo aunque `conflict` sea `true` («cambió en disco», «el archivo
  ya no existe»), para que el diálogo pueda explicarlo.
- No se permite guardar una pestaña `truncated`/`binary`; el backend también lo rechaza por si
  acaso (defensa en profundidad).
- El EOL/BOM los manda el cliente a partir de lo que devolvió `fs_read`; el backend no los
  adivina al guardar. Si en el futuro se añade «nuevo archivo», nace con `lf` y sin BOM.
- `fs_write` no ejecuta nada: `std::fs` puro, nunca un shell.

### 5.5 `fs_create` (F3)

- `writable_in_root` + `create_new(true)`; nombre normal, sin `/`; padre existente.
- Modo 0644 (respetando el umask del proceso si se usa `OpenOptions`; se explicita el modo).
- Si ya existe → error claro, nunca se sobrescribe.
- Devuelve `FsSave` con la `mtime`; el frontend abre la pestaña vacía.

### 5.6 `fs_find` (F3, «ir a archivo»)

- Recorrido recursivo con `read_dir`, sin seguir enlaces, podando la lista de ignorados.
- Topes: 20 000 entradas visitadas y 200 resultados; profundidad máxima 20.
- Coincidencia por subcadena sin mayúsculas (y, si se quiere, subsecuencia); orden por longitud
  de ruta y luego alfabético.
- Se ejecuta en `spawn_blocking`; el panel lo llama con antirrebote de 150 ms.

### 5.7 Tests (`cargo test`)

En `files.rs`, con directorios temporales únicos (`std::env::temp_dir()`, nombre con pid y
contador):

1. `existing_in_root` acepta un archivo anidado y una ruta absoluta dentro; `expand_home`
   convierte `~` y `~/x` en rutas de HOME.
2. Rechaza `../../etc/passwd` y una ruta absoluta fuera.
3. Rechaza un enlace simbólico a un archivo fuera de `root` (lectura) y un enlace final
   (escritura, aunque apunte dentro).
4. `fs_read` detecta BOM, CRLF y los conserva al escribir (round-trip).
5. `fs_read` devuelve `binary` con un NUL y con UTF-8 inválido (Latin-1).
6. `fs_read` trunca en frontera de carácter (archivo con `á` justo en el límite).
7. `fs_write` con `base_mtime_ms` antiguo devuelve `conflict: true` y no toca el archivo.
8. `fs_write` con `force: true` sobrescribe; `fs_write` conserva el modo 0640.
9. `fs_write` no deja temporales tras un error (p. ej. ruta de solo lectura).
10. `fs_list` ordena directorios primero, marca ignorados y respeta el tope.
11. `fs_create` no sobrescribe y crea un archivo vacío.
12. `fs_find` poda `node_modules` y respeta el límite.

### 5.8 Registro

- `src-tauri/src/lib.rs`: `mod files;` y añadir los comandos a `tauri::generate_handler!`.
- Logs de diagnóstico **sin contenido**: `[files] read ws=… rel=… bytes=… truncated=…` y
  `[files] write …`; nunca la primera línea del archivo (puede tener secretos).
- No se toca `piBridge.ts` ni el protocolo de Pi.

---

## 6. Frontend

### 6.1 `src/lib/files.ts`

- Envoltorios finos de `invoke("fs_*")`, tipos y `MAX_TEXT_BYTES`.
- `languageOf(path)` mapea extensiones a los lenguajes de CodeMirror (js/jsx/ts/tsx, json,
  markdown, html, css, py, rs, yaml, sh/bash/zsh; el resto, texto plano).
- No importa nada de `pi.ts`/`types/pi.ts`.

### 6.2 `src/components/FilesPanel.tsx`

Estructura:

```
┌ ARCHIVOS · src/App.tsx ───────────────── [guardar] [↻] [×] ┐
│ [src/App.tsx ●] [src/utils.ts] [README.md]               │
├──────────────┬───────────────────────────────────────────┤
│ filtrar…     │  1  import { useCallback } from "react"; │
│ ▾ src        │  2  ...                                   │
│   App.tsx ●  │  3  ...                                   │
│ ▸ components │                                           │
└──────────────┴───────────────────────────────────────────┘
```

- Cajón derecho `absolute inset-y-0 right-0 z-30`, `border-l`, `shadow-2xl`,
  `bg-zinc-950/95` + `backdrop-blur-sm`, como `SessionInfoPanel`.
- Asa de 6 px en el borde izquierdo (`cursor-col-resize`) que ajusta el ancho en vivo con
  *pointer events*; ancho en `localStorage` (`pi-harness:editorWidth`), acotado por
  `clampEditorWidth` (min 380, max `min(1100, window.innerWidth - 360)`; por defecto 640).
- `max-w-[85%]`: en ventanas pequeñas el cajón no se come el chat.
- **Se monta siempre**; `open` solo controla la visibilidad (`hidden` + `aria-hidden`). Al abrir
  se enfoca el editor activo y se llama a `requestMeasure()`.
- Cabecera: título «ARCHIVOS», ruta relativa de la pestaña activa, botón **guardar** (deshabilitado
  si no hay cambios), **recargar** (con confirmación si está sucia), **cerrar**.
- Barra de pestañas: scroll horizontal, `max-w-[14rem]`, truncado, punto ámbar si `dirty`,
  `title` con la ruta completa, ✕ por pestaña. Activa con subrayado ámbar.
- Cuerpo: `FileTree` a la izquierda (15rem, colapsable) y el editor a la derecha.
- Estado vacío: «Abre un archivo del proyecto» + el árbol siempre visible.
- Errores de la pestaña: banner bajo la barra de pestañas (no en el `error` global del motor).

Estado (resumen):

```ts
type Eol = "lf" | "crlf";

interface Tab {
  id: string;            // ruta absoluta canonicalizada (dedupe)
  path: string;
  rel: string;
  text: string;          // normalizado a '\n'
  saved: string;         // último texto leído/guardado
  mtimeMs: number;
  size: number;
  eol: Eol;
  bom: boolean;
  truncated: boolean;
  binary: boolean;
  readOnly: boolean;
  note: string | null;   // «demasiado grande», «no UTF-8», …
  loading: boolean;
  saving: boolean;
  error: string | null;
  loadToken: number;     // cambia al recargar → remonta CodeEditor
  wrap: boolean;
}
```

- `dirty = tab.text !== tab.saved` (1 MiB como máximo; comparación barata).
- Abrir: `readFile`; se deduplica por `res.path`; si ya existe, se enfoca.
- Cerrar: si `dirty`, `ConfirmDialog` con **guardar / descartar / cancelar**; si guardar falla,
  la pestaña queda abierta.
- Guardar: `writeFile` con `mtimeMs`; conflicto → diálogo **sobrescribir / recargar / cancelar**.
- Recargar: `readFile` y reemplaza texto/`saved`/`mtime`; si estaba sucia, confirma antes.
- `saveAll`: secuencial, sin paralelismo (dos guardados del mismo directorio no deben competir);
  devuelve `false` al primer conflicto/error.
- `useImperativeHandle` con `openFile`, `dirtyCount`, `saveAll`, `discardAll`; dependencias
  `[tabs, root]` para no capturar estado viejo.
- Efecto al cambiar `root`: limpia pestañas, caché del árbol y confirmaciones pendientes.

### 6.3 `src/components/FileTree.tsx`

- Carga perezosa: `Record<string, { entries, loading, error, expanded }>`; al expandir, `listDir`.
  La raíz se pide con `listDir(root, "")`; las entradas hijas usan su `path` absoluto.
  **No se hace ninguna llamada hasta la primera apertura del panel** (no hay IO al arrancar).
- Caché por directorio; **refrescar** vacía la caché y vuelve a pedir los directorios expandidos.
- Filtro local por subcadena sin mayúsculas sobre los directorios ya cargados. Se muestra una
  lista plana de **archivos** coincidentes (con el aviso «solo en lo cargado»); no auto-expande
  directorios. La búsqueda global (`fs_find`, «ir a archivo») vive en el panel.
- Interruptor «ver todo» que muestra los `ignored`.
- Un enlace a directorio se pinta con icono de enlace y no se expande; un enlace a archivo se
  abre si el backend lo acepta.
- Iconos `ChevronRight`/`ChevronDown`, `Folder`/`FolderOpen`, `FileText`, `FilePlus2`; estado de
  carga con `Loader2`.
- La fila del archivo abierto se resalta y muestra un punto si está sucio.
- `overscroll-contain` en el scroll (WKWebView) y micro-textos en `rem`.

### 6.4 `CodeEditor.tsx` + `src/lib/codeMirror.ts` + `editorTheme.ts`

- `CodeEditor` es un envoltorio fino; **no** importa CodeMirror de forma estática:

  ```ts
  const { mountEditor } = await import("../lib/codeMirror");
  ```

  Así Vite crea un chunk aparte que solo se descarga al abrir el panel. `dist/assets` debe
  mostrar el chunk nuevo sin cambiar el tamaño del chunk de Pi.
- `mountEditor(parent, { doc, language, readOnly, wrap, onChange, onSave })` devuelve
  `{ view, setWrap, requestMeasure, focus, destroy }`.
- Extensiones: `basicSetup` (números, historial, plegado, selección), `search({ top: true })`,
  `indentWithTab`, `keymap` con `Mod-s`, `EditorView.lineWrapping` en un `Compartment`,
  `EditorState.readOnly` + `EditorView.editable` en otro.
- Dependencias (declarar las que se importan, aunque `codemirror` las traiga):
  `codemirror`, `@codemirror/state`, `@codemirror/view`, `@codemirror/language`,
  `@codemirror/commands`, `@codemirror/search`, `@lezer/highlight`,
  `@codemirror/lang-javascript`, `-json`, `-markdown`, `-html`, `-css`, `-python`, `-rust`,
  `-yaml` y `@codemirror/legacy-modes` (shell).
- Lenguajes: los paquetes `@codemirror/lang-*` + `StreamLanguage.define(shell)` de
  `@codemirror/legacy-modes` para bash/zsh. Todos se importan en `codeMirror.ts` (un solo chunk).
- Tema (`editorTheme.ts`): `EditorView.theme` con fondo transparente, fuente mono, tamaño en
  `rem`, gutters con `--zinc-800/600`, línea activa `zinc-800/25`, selección `amber-400` al 25 %.
  `HighlightStyle` con los colores de D-V16.
- **Trampa**: un editor dentro de un contenedor `hidden` mide 0. Al activar la pestaña se llama a
  `requestMeasure()`; además, el `ResizeObserver` del panel lo cubre al cambiar el ancho.
- **Ctrl+F**: `search()` + `searchKeymap` abren el panel de búsqueda del editor; hay que parchear
  `Chat.tsx` (D-V15).
- Un `EditorView` por pestaña; ocultos con `hidden`, no desmontados. `key={tab.id + ":" + tab.loadToken}`
  para que una recarga remonte el editor (y reinicie deshacer, que es lo esperado).
- `onChange` actualiza solo el texto de la pestaña; no se pasa `value` de vuelta al editor
  (no controlado) para no reescribir el documento en cada tecla.

### 6.5 `src/components/ConfirmDialog.tsx`

- Modal compartido por los dos motores y por el panel de archivos.
- Props: `open`, `title`, `message`, `actions: { label, tone?, onClick }[]`, `onCancel`.
- `z-[85]` (por encima de los cajones, por debajo de nada más), fondo `bg-black/60` +
  `backdrop-blur-sm`, `role="dialog"`, `aria-modal`.
- `Esc` y clic fuera llaman a `onCancel`; el primer botón recibe el foco.
- Estilo: mono, ámbar, botones tipo `Guardar y continuar` / `Descartar` / `Cancelar`.
- Se usa para: cerrar pestaña sucia, conflicto de guardado, cambiar de workspace/motor con
  cambios, cerrar la app con cambios (F3).

### 6.6 `src/lib/prefs.ts`

- `DEFAULT_EDITOR_WIDTH = 640`, `MIN_EDITOR_WIDTH = 380`, `MAX_EDITOR_WIDTH = 1100`.
- `loadEditorWidth`/`saveEditorWidth`/`clampEditorWidth`, con la clave `pi-harness:editorWidth`
  y la misma regla que `clampInfoWidth` (dejar al menos 360 px al chat).

---

## 7. Integración en Pi (`src/App.tsx`)

1. Estado nuevo: `filesOpen`, `filesRef = useRef<FilesHandle>(null)`.
2. Botón en el compositor (`FileText`/`FolderTree`) en `right-20` (el de cambios está en
   `right-14`), ampliando el `pr-10` del textarea a `pr-16` para que no se solapen.
3. `onOpenFile` para `Chat`/`ChangesPanel`:
   ```ts
   const openInFiles = (path: string) => {
     setFilesOpen(true);
     filesRef.current?.openFile(path);
   };
   ```
4. `<FilesPanel ref={filesRef} open={filesOpen} onClose={…} root={workspace} />` dentro del
   contenedor `relative` del chat (el que está dentro del `paddingLeft`), no en el contenedor
   exterior: si no, se mete debajo del sidebar.
5. Guardas:
   - `changeWorkspace(ws)`: si `dirtyCount() > 0`, `ConfirmDialog`; al confirmar,
     `saveAll()` o `discardAll()` y luego el flujo actual (parar terminal, cerrar diff, etc.).
   - `openSession(s)`: si `(s.cwd || workspace) !== workspace`, mismo guard.
   - `switchToOpenCode`: mismo guard antes de `pi.shutdown()`.
6. Al terminar un turno **no** se recarga nada: el usuario pulsa refrescar si quiere ver lo que
   hizo el agente. No se recargan pestañas abiertas (D-V13).
7. Al abrir el panel, cerrar la ficha de sesión si estaba abierta (evitar dos cajones
   superpuestos); al abrir la ficha, cerrar el panel de archivos.

## 8. Integración en opencode (`src/opencode/App.tsx`)

1. Estado `filesOpen` + `filesRef` (igual).
2. Botón «archivos» en `SessionHeader`, junto a «cambios» y «terminal»; se pinta con el mismo
   estilo mono. Deshabilitado si no hay `root`.
3. `root = session?.location?.directory ?? directory`; recalcular cuando cambia la sesión.
4. `openInFiles` igual; se pasa a `Chat` y a `src/opencode/DiffPanel.tsx`.
5. Guardas: abrir un worktree (`WorktreeDialog` → `onOpen`), cambiar de directorio desde el sidebar
   y `switchToPi` (parar opencode y recargar) consultan `dirtyCount()`.
6. No se usa la API HTTP de opencode para leer archivos: los archivos son locales y el backend
   Rust ya hace el confinamiento. Así el visor no depende de la versión del servidor.
7. El panel se monta dentro de la columna del chat, igual que el de Pi, para no tapar el sidebar.

## 9. Entradas desde tarjetas y diffs

- `ToolCard` gana `onOpenFile?: (path: string) => void`. Si la herramienta es `read`, `write` o
  `edit` y hay ruta, se pinta un botón `FileText` en la cabecera (con `stopPropagation` para no
  plegar/desplegar la tarjeta).
- La ruta se extrae con una función tolerante:
  ```ts
  function toolFilePath(args: unknown): string | null {
    const a = (args ?? {}) as Record<string, unknown>;
    const value = a.path ?? a.filePath ?? a.file_path;
    return typeof value === "string" && value.trim() ? value.trim() : null;
  }
  ```
  Pi usa `path`; opencode usa `filePath` en sus herramientas.
- `Chat` pasa `onOpenFile` a `ToolCard`; ambos `App` lo cablean.
- `DiffPanel` gana `onOpenFile?` y pinta el nombre de cada archivo como botón (solo si el
  callback existe). `ChangesPanel` lo reenvía desde `App`; `src/opencode/DiffPanel.tsx` hace lo
  mismo.
- Si la ruta está fuera del workspace, el panel abre una pestaña de error («fuera del
  workspace»), no la ignora en silencio.

---

## 10. Fases

### F1 — Base de lectura y panel (**hecha**, 2026-11-10)

**Objetivo:** árbol + pestañas + visor de solo lectura, con la fontanería de rutas probada.

1. `files.rs`: `root_of`, `existing_in_root`, `fs_list`, `fs_read` + tests 1–6, 10.
2. `lib/files.ts` + `lib/prefs.ts`.
3. `FileTree`, `CodeEditor` (read-only), `FilesPanel` con pestañas y sin guardado.
4. `lib/codeMirror.ts` + `editorTheme.ts`; dependencias de CodeMirror en `package.json`.
5. Integración Pi y opencode (botón, panel, root, cierre de ficha).
6. `Chat.tsx`: ignorar `Ctrl+F` si `event.defaultPrevented`; `ToolCard` con `onOpenFile`.

**Criterios de aceptación F1**

- El árbol lista el workspace, expande/colapsa y filtra; los ignorados están ocultos hasta pulsar
  «ver todo».
- Se abren varias pestañas, se deduplican por ruta y se conservan al cambiar entre ellas.
- El contenido se pinta con números de línea y sintaxis; el ajuste de línea funciona.
- Archivos grandes/binarios/no-UTF-8 muestran su estado y no permiten editar.
- Rutas fuera del workspace, `../..` y symlinks externos se rechazan con mensaje.
- `npm run build`, `npx tsc --noEmit` y `cargo test` pasan.

### F2 — Escritura y protección de cambios (**hecha**, 2026-11-12)

**Objetivo:** editar y guardar sin perder trabajo.

1. `files.rs`: `fs_write` + tests 7–9; conflicto, `force`, atómico, modo, EOL/BOM.
2. `FilesPanel`: `dirty`, `Ctrl/⌘+S`, guardar/recargar, banners de error, diálogo de conflicto.
3. Cerrar pestaña sucia con confirmación; `saveAll`/`discardAll`/`dirtyCount`.
4. `ConfirmDialog` compartido y guardas en `changeWorkspace`/`openSession`/`switchToOpenCode`.
5. Fin: ningún cambio se pierde al cerrar una pestaña o cambiar de proyecto.

**Criterios de aceptación F2**

- Editar + `Ctrl/⌘+S` escribe exactamente el contenido del editor; la `mtime` se actualiza.
- Un archivo CRLF sigue siendo CRLF y un BOM se conserva tras guardar.
- Un archivo con permisos de solo lectura se puede ver; guardar da un error claro y no lo toca.
- Modificar el archivo por fuera y guardar abre el conflicto; **sobrescribir** y **recargar**
  hacen lo que dicen; **cancelar** deja la pestaña sucia intacta.
- Cerrar una pestaña sucia y cambiar de workspace/motor piden confirmación; cancelar no cambia nada.
- `saveAll()` no sigue si un guardado falla; el diálogo se cierra y se abre el panel.

### F3 — Comodidad e integración fina (**hecha**, 2026-11-12)

**Objetivo:** que el panel se sienta parte de la app.

1. `fs_find` + «ir a archivo» (`Ctrl/⌘+P`) con antirrebote.
2. `fs_create` + botón «nuevo archivo» (nombre validado, nunca sobrescribe).
3. `ToolCard`/`DiffPanel` con `onOpenFile` (si no se hizo en F1) y pruebas de rutas relativas.
4. Guarda al cerrar la ventana con cambios (`getCurrentWindow().onCloseRequested`). Verificar
   permisos de Tauri; si falta, añadir `core:window:allow-close` a `capabilities/default.json`.
   **Ojo (bug real, 2026-11-12)**: además hace falta **`core:window:allow-destroy`**, porque el
   wrapper de `@tauri-apps/api` v2 llama a `window.destroy()` cuando el handler no hace
   `preventDefault()`. Sin ese permiso la X no cierra la ventana (0.3.3) y el evento se repite en bucle.
5. Aviso «cambió en disco» al enfocar una pestaña (requiere `fs_stat`, ~20 líneas) — opcional;
   si se hace, nunca recarga sola.
6. Actualizar `AGENTS.md` (puntos de entrada y trampas) y `README.md` si procede.

**Criterios de aceptación F3**

- `Ctrl/⌘+P` encuentra un archivo en un árbol grande sin bloquear la UI.
- Crear un archivo vacío funciona y se abre en una pestaña; intentar crearlo dos veces no
  sobrescribe.
- Clic en la ruta de una tarjeta `read`/`edit` abre el archivo correcto (Pi y opencode).
- Clic en un archivo del panel de cambios lo abre.
- Cerrar la ventana con cambios pide confirmación (o, si Tauri no lo permite, queda documentado).

---

## 11. Seguridad

- **Superficie nueva**: la webview gana escritura de archivos. Con `"csp": null`, un XSS podría
  escribir en el workspace sin pasar por la terminal. El PTY ya daba un shell dentro del
  workspace, así que no es un privilegio nuevo de facto, pero sí baja el listón.
- **Confinamiento**: canonicalización + `starts_with(root)` en lectura y escritura; sin rutas
  externas; sin seguir symlinks fuera; sin `..`.
- **Solo archivos regulares**: nada de dispositivos, FIFOs, sockets ni directorios.
- **Solo texto y topes**: 1 MiB de lectura; 2 MiB de escritura final; 2000 entradas por directorio.
- **Escritura atómica** y sin ejecución de binarios.
- **Nunca se registra contenido**; los logs solo llevan rutas relativas, tamaños y banderas.
- **No se añade** un selector de archivos del sistema ni un «abrir cualquier ruta»: el panel es
  del workspace (decisión del usuario).
- **TOCTOU aceptado**: entre la comprobación y el `rename` otro proceso local podría cambiar un
  directorio. No se defiende contra un atacante local con la misma cuenta (tampoco lo hace la
  terminal). Se documenta en `AGENTS.md` al implementar.
- **Permisos**: se copian los del archivo original; no se eleva nada. Un archivo del usuario con
  `0600` sigue siendo `0600`.
- **Sin relajar el CSP**: solo se añadió `core:window:allow-close` a `capabilities/default.json`
  para la guarda de cierre; no se cambió `csp` ni el protocolo de assets.

---

## 12. Rendimiento

- **Chunk diferido**: CodeMirror y los lenguajes solo se descargan al abrir el panel. Medir
  `dist/assets` antes/después; el chunk de Pi no debe cambiar.
- **Árbol perezoso**: una llamada por directorio expandido, caché en memoria.
- **Editor no controlado**: teclear no re-renderiza el `EditorView`; React solo actualiza el
  texto de la pestaña (para el punto de sucio).
- **Una instancia por pestaña**: coste ~unos cientos de KB de estado por archivo de 1 MiB. Si se
  abren decenas de pestañas, pasar a un solo `EditorView` con `EditorState` por pestaña (el
  cambio está aislado en `CodeEditor`/`FilesPanel`). No se limita el número de pestañas en v1.
- **Hasta 1 MiB**: CodeMirror renderiza solo el viewport; el cuello es el parseo del lenguaje.
  Si un archivo de 1 MiB con una sola línea va lento, bajar el tope a 512 KiB (constante única).
- **`fs_find`** con topes y antirrebote; nunca recorre `node_modules`.
- **Sin watcher**: cero coste en reposo; el refresco es manual o al guardar.

---

## 13. Trampas conocidas (y cómo se evitan)

| Trampa | Mitigación |
|---|---|
| Editor dentro de `display:none` mide 0 | `requestMeasure()` al activar la pestaña + `ResizeObserver` |
| `Ctrl+F` global del chat abre su barra mientras se edita | `Chat.tsx` ignora `event.defaultPrevented` y eventos desde `.cm-editor` |
| `Ctrl/⌘+S` puede abrir el diálogo nativo «guardar página» | `preventDefault` en el keymap y en el manejador del panel |
| `Ctrl/⌘+P` puede abrir el diálogo de imprimir del webview | `preventDefault` mientras el panel está abierto (F3) |
| WKWebView rebota al final del scroll | `overscroll-contain` en árbol y editor |
| El tamaño de fuente de Ajustes no escala el código | `font-size` en `rem` en el tema de CodeMirror |
| Tema claro con colores fijos del editor | Todo el tema con variables CSS de `index.css` |
| Rutas no ASCII o con espacios | Rust trabaja con `Path`; el `rel` se muestra tal cual; probar `ñandú con espacios.txt` |
| Guardar un archivo truncado lo corrompe | `truncated` ⇒ solo lectura; backend también lo rechaza |
| `from_utf8_lossy` corrompe Latin-1 al guardar | UTF-8 estricto ⇒ `binary`, sin edición |
| CRLF se convierte a LF sin querer | Detectar, normalizar en el editor y restaurar al guardar |
| BOM desaparece | Detectar y reponer al guardar |
| Symlink a `/etc/passwd` | `canonicalize` + `starts_with(root)` |
| Bucle de symlinks en el árbol | Los enlaces a directorios no se expanden |
| Archivo borrado entre abrir y guardar | Conflicto; «sobrescribir» lo recrea, «recargar» falla con mensaje |
| Dos guardados del mismo archivo a la vez | `saving` por pestaña y `saveAll` secuencial |
| El agente edita el mismo archivo | Conflicto por `mtime`; nunca se recarga solo |
| `pi_init` cambia de workspace y deja pestañas viejas | `root` nuevo ⇒ `discardAll` (con guarda previa en `App`) |
| El workspace inicial es `"~"` y Rust no expande la tilde | `expand_home()` en `files.rs` (solo `~` y `~/…`) |
| opencode en un worktree usa otro directorio | `root = session.location.directory ?? directory` |
| Panel de archivos y ficha de sesión superpuestos | Mutuamente excluyentes al abrir |
| Cerrar la app con cambios | Guarda con `onCloseRequested` (necesita `allow-close` y `allow-destroy`); ⌘Q puede saltarse el evento (documentado) |
| `node_modules` con 50 000 archivos | Lista perezosa + topes + ignorados |
| `cargo` no está en PATH en shells no interactivas | `export PATH="$HOME/.cargo/bin:$PATH"` antes de `cargo test/check` |

---

## 14. Verificación

### 14.1 Comandos

```bash
npm install
npx tsc --noEmit
npm run build
cd src-tauri && cargo test && cargo check
npm run tauri-dev        # o npm run tauri-dev-opencode
```

No hay suite de UI: la verificación funcional es manual, con un workspace de prueba.

### 14.2 Workspace de prueba

Crear una carpeta temporal (fuera del repo real) con:

```
src/App.tsx, src/utils.ts, src/components/Card.tsx
README.md, data.json, styles.css, script.py, main.rs, config.yaml, run.sh
vacío.txt
crlf.txt            (todo CRLF)
bom.txt             (UTF-8 con BOM)
latin1.txt          (bytes Latin-1, inválido en UTF-8)
bin.dat             (con un NUL)
grande.txt          (> 1 MiB)
sin-extension
.env                (visible)
ñandú con espacios.txt
nested/a/b/c.txt
node_modules/…      (ignorado)
link-fuera -> /etc/passwd
link-dir -> src
```

### 14.3 Matriz de casos

| Caso | Esperado |
|---|---|
| Abrir 3 archivos, cambiar de pestaña, volver | Texto, cursor y deshacer se conservan |
| Editar y `Ctrl/⌘+S` | Contenido exacto en disco; punto de sucio desaparece |
| Modificar por fuera y guardar | Diálogo de conflicto; las 3 salidas funcionan |
| Cerrar pestaña sucia | Confirmación; cancelar mantiene la pestaña |
| Cambiar workspace con cambios | Confirmación; guardar/descartar/cancelar |
| Cambiar de motor con cambios | Igual que workspace |
| `../../etc/passwd`, `/etc/passwd` | Error «fuera del workspace» |
| `link-fuera` | Error; no se sigue |
| `link-dir` | Se lista, no se expande |
| `grande.txt` | Truncado, banner, guardar deshabilitado |
| `latin1.txt`, `bin.dat` | «No UTF-8»/«binario», sin edición |
| `crlf.txt` / `bom.txt` | Badges CRLF/BOM y round-trip tras guardar |
| `ñandú con espacios.txt` | Abre, edita y guarda |
| `node_modules` | Oculto; «ver todo» lo muestra |
| Tema claro y oscuro | Sin colores ilegibles; el cambio no pierde deshacer |
| Fuente 140 % | El código escala con el resto |
| `Ctrl+F` en el editor | Abre la búsqueda del editor, no la del chat |
| `Esc` con cambios | No cierra el panel |
| Tarjeta `read`/`edit` | El icono abre el archivo correcto |
| Panel de cambios (Pi y opencode) | Clic en el archivo lo abre |
| opencode en worktree | El árbol muestra el worktree, no el repo base |
| Cerrar la ventana con cambios (F3) | Confirmación; cancelar no cierra |

### 14.4 Criterios de aceptación globales

- Ningún cambio del usuario se pierde sin confirmación.
- Ninguna ruta fuera del workspace se lee ni se escribe.
- El árbol y el editor siguen funcionando con un workspace grande y con nombres no ASCII.
- Los dos motores ofrecen la misma experiencia (mismo componente, misma raíz efectiva).
- `npm run build`, `npx tsc --noEmit`, `cargo test` y `cargo check` pasan.
- El chunk de Pi/opencode no crece con CodeMirror (carga diferida verificada en `dist/assets`).

---

## 15. Riesgos y decisiones abiertas

1. **Peso de CodeMirror + lenguajes**: medido en F1, el chunk diferido es **769 KB (272 KB
   gzip)**. Es aceptable porque solo se descarga al abrir el panel y no toca el chunk de
   Pi/opencode; si molesta, se pueden quitar lenguajes secundarios (yaml/python/rust) o usar un
   `basicSetup` más mínimo. F2/F3 no lo han hecho crecer.
2. **Pérdida de cambios al cerrar la app**: cubierto con `onCloseRequested` y los permisos
   `core:window:allow-close` **y `core:window:allow-destroy`**. Verificado en Linux el
   2026-11-12: sin `allow-destroy` la X no cerraba nada (el `destroy()` interno del wrapper era
   rechazado por la ACL y el `CloseRequested` se repetía); con el permiso, la X cierra y el
   apagado es ordenado (pty, sidecar y opencode). Queda probar macOS y ⌘Q, que puede saltarse el
   evento de la ventana.
3. **Nombres de archivo no UTF-8**: el IPC de strings no los puede representar con fidelidad.
   Se muestran con `lossy` y pueden fallar al abrir; arreglarlo exigiría pasar `OsString`/base64
   en el protocolo (fuera de v1).
4. **Muchas pestañas**: una instancia de CodeMirror por pestaña consume memoria. Si aparece un
   caso real, migrar a `EditorState` por pestaña; el cambio está contenido.
5. **Conflictos por `mtime`**: algunos sistemas de archivos tienen resolución de 1 s. Si se
   detectan falsos negativos, añadir un hash del contenido al `FsFile` y compararlo (coste bajo
   para 1 MiB) en una revisión posterior.
6. **Escritura en red (NFS/SMB)**: `rename` atómico puede no serlo. Se acepta; el error se
   muestra tal cual.
7. **Renombrar/borrar**: crear está hecho; renombrar y borrar quedan para un plan aparte
   (necesitan papelera o confirmación en dos pasos y decidir qué pasa con pestañas abiertas).
8. **Previsualización de Markdown**: no entra en v1; `Markdown.tsx` ya existe y sería barato
   añadir un toggle para `.md` en una fase posterior.
9. **`fs_stat` al enfocar**: implementado; solo avisa con un banner, nunca recarga solo.

---

## 16. Inventario de cambios

### Nuevos

| Fichero | Contenido | Fase |
|---|---|---|
| `src-tauri/src/files.rs` | comandos `fs_*`, resolución de rutas, E/S, tests | F1–F3 |
| `src/lib/files.ts` | tipos + `invoke` + `languageOf` | F1 |
| `src/lib/codeMirror.ts` | carga diferida, extensiones, lenguajes, montaje | F1 |
| `src/lib/editorTheme.ts` | tema y `HighlightStyle` con variables CSS | F1 |
| `src/components/FileTree.tsx` | árbol perezoso, filtro, ignorados | F1 |
| `src/components/FilesPanel.tsx` | cajón, pestañas, estado, guardado, búsqueda, handle | F1–F3 |
| `src/components/CodeEditor.tsx` | envoltorio de CodeMirror | F1 |
| `src/components/ConfirmDialog.tsx` | modal de 2–3 acciones | F2 |
| `docs/plan-file-viewer.md` | este plan | — |

### Modificados

| Fichero | Cambio | Fase |
|---|---|---|
| `package.json` / `package-lock.json` | CodeMirror 6 + lenguajes + `@codemirror/search`, `@codemirror/commands`, `@lezer/highlight`, `legacy-modes` | F1 |
| `src-tauri/src/lib.rs` | `mod files;` + comandos en `generate_handler!` | F1 |
| `src/lib/prefs.ts` | ancho del panel del editor | F1 |
| `src/components/Chat.tsx` | `onOpenFile` y `Ctrl+F` con `defaultPrevented` | F1 |
| `src/components/ToolCard.tsx` | `onOpenFile` + ruta tolerante | F1 |
| `src/App.tsx` | botón, estado, `ref`, panel, guardas y cierre | F1–F3 |
| `src/opencode/App.tsx` | botón en `SessionHeader`, estado, `ref`, guardas y cierre | F1–F3 |
| `src/components/DiffPanel.tsx` | `onOpenFile` opcional en los nombres | F3 |
| `src/components/ChangesPanel.tsx` | reenviar `onOpenFile` | F3 |
| `src/opencode/DiffPanel.tsx` | reenviar `onOpenFile` | F3 |
| `src-tauri/capabilities/default.json` | `core:window:allow-close` solo si F3 lo exige | F3 |
| `AGENTS.md` | módulo, comandos, raíz por motor, trampas | F3 |

**No se toca**: `src/backend/piBridge.ts`, el protocolo `pi://event`, `src-tauri/src/opencode.rs`,
`src-tauri/src/pty.rs` (salvo que se decida compartir la raíz, que **no** es necesario),
`Cargo.toml` (sin dependencias nuevas).

---

## 17. Orden de implementación y definición de «hecho»

1. **F1** con tests de rutas y lectura; verificada el 2026-11-10 con `tsc`/`vite build`, el
   arranque real y un harness temporal de navegador (ya eliminado).
2. **F2** con tests de escritura, conflicto y EOL/BOM; **hecha** (2026-11-12).
3. **F3** con búsqueda, creación, entradas desde tarjetas/diffs y guarda al cerrar; **hecha**
   (2026-11-12).
4. `AGENTS.md` y `README.md` actualizados.
5. Plan cerrado; queda la prueba manual de la ventana real en macOS y Linux (incluido el cierre
   con ⌘Q).

**Hecho** = F1–F3 implementadas, matriz de §14.3 verificada a mano en los dos motores, `npm run
build` + `npx tsc --noEmit` + `cargo test` + `cargo check` en verde, y `AGENTS.md` actualizado.
