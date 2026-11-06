# Plan: versión macOS de PI // HARNESS

**Estado:** revisión 3. Decisiones cerradas; sin implementar.
**Rama prevista:** `macos` (desde `main`), con la UI compartida vía merges desde `main`. Sin remoto por ahora.
**Entorno de partida (verificado):** macOS 27 arm64 (Darwin 27.2), Xcode CLT en `/Applications/Xcode.app`, `cargo`/`rustc` vía Homebrew rustup, Rosetta disponible (prueba de x86_64 en este Mac), dos instalaciones de Node 22 (`~/.local/share/pi-node/current/bin/node` y `/opt/homebrew/bin/node`, ambas v22.23.4), `@tauri-apps/cli` 2.12.4 en `node_modules` y `tauri` 2.12.5 en `Cargo.lock`.

---

## 0. Decisiones cerradas

| # | Pregunta | Decisión | Consecuencia en el plan |
|---|---|---|---|
| 1 | ¿Distribución? | **Solo uso propio** por ahora | M4 (firma con Developer ID y notarización) queda **diferida**. Firma ad hoc (`signingIdentity: "-"`), sin cuenta de Apple y con `hardenedRuntime` desactivado (D-M11). |
| 2 | ¿Arquitectura? | **Universal** (arm64 + x86_64) | Node empaquetado universal (`lipo`). La app pesa más (D-M8). Las pruebas x86_64 se hacen con Rosetta en este Mac. |
| 3 | ¿Versión mínima? | **11.0** (el mínimo técnico) | `bundle.macOS.minimumSystemVersion: "11.0"`. |
| 4 | ¿Node? | **Empaquetado dentro de la app** | D-M4 (b): binario oficial de Node 22.23.4 por arquitectura, verificado por SHA-256 y unido con `lipo`. No se usa el Node de Homebrew (N-2). |
| 7 | ¿Remoto? | **Solo local** | Copia de seguridad con `git bundle`. Sin `push`. |

**Alcance de Linux:** no cambia. Linux sigue usando Node del sistema; empaquetar Node también en Linux sería una decisión aparte.

---

## 1. Objetivo y alcance

Ofrecer la misma app (chat, sidebar, herramientas, modelo/thinking, selector de proyecto) como **`.app` / `.dmg` universal para macOS 11+**, de uso propio, sin duplicar la UI.

**Dentro del alcance**
- Compilación y ejecución en macOS (`tauri dev` y `tauri build`), arm64 y x86_64.
- Node empaquetado en la app; el sidecar y el agente funcionan desde Dock/Finder con el `PATH` correcto.
- Diálogos y apertura de enlaces nativos.
- Empaquetado `.app` + `.dmg` con firma ad hoc.
- Ajustes visuales propios de macOS (barra de título, permisos de carpetas).

**Fuera del alcance (por ahora)**
- Firma con Developer ID, notarización y distribución a terceros (M4, diferida).
- Mac App Store (exige sandbox y complica lanzar el sidecar).
- Windows.
- Auto-actualizador (`tauri-plugin-updater`).

---

## 2. Estrategia de ramas y reparto de la UI

La UI se comparte y la rama `macos` solo contiene lo que de verdad no existe en Linux.

| Tipo de cambio | Dónde vive | Ejemplo |
|---|---|---|
| UI (React, Tailwind, componentes) | `main` | `Sidebar.tsx`, `Chat.tsx`, `index.css` |
| Lógica Rust común | `main` | protocolo, `Bridge`, comandos `pi_*` |
| Abstracción multiplataforma (dialog, opener, resolución de `node`, sidecar, PATH, ciclo de vida) | `main` (M1) | `tauri-plugin-dialog`, `tauri-plugin-opener` |
| Staging del sidecar Pi (`src-tauri/sidecar/`) y `scripts/stage-sidecar.mjs` | `main` (M1) | compartido por todas las plataformas |
| Configuración de plataforma | `tauri.macos.conf.json` (rama `macos`) | targets, icono `.icns`, `minimumSystemVersion`, `externalBin`, firma ad hoc |
| Node oficial por arquitectura y `lipo` | rama `macos` | `scripts/macos-fetch-node.mjs` |
| Recursos exclusivos de Mac | rama `macos` | `icon.icns`, `Info.plist` |

**Reglas**
1. Ningún cambio de UI se hace en `macos`. Se hace en `main` y se incorpora con `git merge main` en `macos`.
2. La rama `macos` se sincroniza con `main` al menos una vez por semana y antes de cada hito (M2, M3).
3. Cualquier `cfg(target_os = …)` nuevo se revisa al pasar a `main`: si sirve también para Linux, se queda en `main`.
4. Si un cambio en `main` rompe macOS, se corrige en `macos` y, si es general, se devuelve a `main`.
5. Los archivos generados (`src-tauri/gen/`, `src-tauri/sidecar/`, `src-tauri/binaries/`, `pi-bridge/*.mjs`) no se versionan en ninguna rama.
6. **Sin remoto:** la copia de seguridad se hace con `git bundle create ../pi-harness-backup.bundle --all` antes de cambios grandes.

**Worktree** (dos carpetas, mismo repo):
```bash
git worktree add -b macos ../pi-harness-macos main
```
El worktree no trae lo ignorado por Git (`node_modules`, `pi-bridge/*.mjs`, `dist`, `src-tauri/binaries/`): hay que ejecutar `npm ci`, `npm run build-sidecar` y el script de Node en él (M0).

---

## 3. Línea base del entorno (fase M0)

**Hallazgos verificados**
- `node_modules/` y `package-lock.json` vienen de Linux: en `node_modules/@tauri-apps/` solo hay `cli-linux-*`. Hace falta `npm ci` en macOS.
- `src-tauri/target/` no existe: la primera compilación de Rust será completa.
- Pi 1.5.0 exige `node >=22.19.0` (`engines`). El sidecar se compila con `--target=node22`. Los binarios de Node 22 para macOS se compilan con `-mmacosx-version-min=11.0` (tabla de plataformas de `BUILDING.md` en v22.x).
- **Node oficial (`node-v22.23.4-darwin-{arm64,x64}.tar.gz`)**: el binario `bin/node` ocupa ~113 MB sin comprimir (~50 MB el tar.gz), depende solo de `CoreFoundation`, `Security`, `libc++` y `libSystem` (del sistema), y viene firmado con *hardened runtime*. Los SHA-256 coinciden con `SHASUMS256.txt`.
- **Node de Homebrew (N-2)**: enlaza `@rpath/libnode.127.dylib`, `libuv`, `simdjson`, `brotli`, `c-ares`, `nghttp2`, `sqlite`… de `/opt/homebrew`. No es portable: no sirve para empaquetar.
- **Addons nativos de Pi (R-1)**: `@earendil-works/pi-tui/native/darwin/prebuilds/{darwin-arm64,darwin-x64}/darwin-platform.node` (portapapeles nativo). Pi lo carga con `createRequire` desde el paquete, el directorio del módulo o el de `process.execPath`. Si falla, cae a un fallback sin error.
- **WASM en runtime (R-1)**: `@silvia-odwyer/photon-node/photon_rs_bg.wasm` (leído con `__dirname`, debe quedar junto a `photon_rs.js`) y `quickjs-wasi/quickjs.wasm`.
- `@tauri-apps/cli` 2.12.4 (npm) frente a `tauri` 2.12.5 (`Cargo.lock`): comprobar compatibilidad antes de compilar (R-14).
- `launchctl getenv PATH` está vacío: las apps GUI reciben el `PATH` por defecto del sistema, sin `/opt/homebrew/bin` (R-2). Hay que confirmarlo con un log desde el Dock (M1.10).
- `src-tauri/capabilities/` no existe (R-7). `src-tauri/gen/schemas/` está versionado (R-9).
- `lib.rs` no contiene `RunEvent`, `on_window_event` ni `ExitRequested` (R-6).
- Tauri (bundler 2.10.4, fuente): un sidecar se copia a `Contents/MacOS/` **sin el sufijo del triple** y el bundler lo firma junto a la app. En un build universal, el binario debe llamarse `<nombre>-universal-apple-darwin` (N-1, N-5).
- Firma ad hoc: `bundle.macOS.signingIdentity: "-"` (documentación de Tauri).
- `.gitignore` ya excluye `dist`, `node_modules`, `src-tauri/target`, `pi-bridge/*.mjs`, `*.log` y `.DS_Store`.

**Tareas**
- [ ] `npm ci` en macOS.
- [ ] `cargo --version` y `rustc --version` desde un shell no interactivo.
- [ ] `rustup target add aarch64-apple-darwin x86_64-apple-darwin` (para el build universal).
- [ ] `node -v` ≥ 22.19 con los dos binarios; anotar cuál resuelve cada shell.
- [ ] `npm run build-sidecar` y `node pi-bridge/piBridge.mjs` con un `init` de prueba desde terminal.
- [ ] `npm run build` (tsc + vite) sin errores.
- [ ] `cd src-tauri && cargo check` en macOS. **Esperable: falla por `gtk`** (se corrige en M1.1).
- [ ] Comprobar que `@tauri-apps/cli` y el crate `tauri` son compatibles (R-14).
- [ ] Copia de seguridad: `git bundle create ../pi-harness-backup.bundle --all`.
- [ ] Crear la rama y el worktree.

**Resultados de M0 (completada)**

| Comprobación | Resultado |
|---|---|
| Copia de seguridad | `../pi-harness-backup.bundle` creado y verificado (`git bundle verify`: okay). |
| Commit del plan | `9b1572a` en `main` (`docs/plan-macos.md`), para que la rama lo herede. |
| Rama y worktree | `macos` creada desde `main`; worktree en `../pi-harness-macos` con `npm ci` y `build-sidecar` ejecutados. Git limpio. |
| Targets Rust | `aarch64-apple-darwin` y `x86_64-apple-darwin` instalados. Host: `aarch64-apple-darwin`. |
| Versiones | rustc/cargo 1.99.1; Node 22.23.4 (ambos binarios); `tauri` crate 2.12.5, `tauri-build` 2.7.4, `@tauri-apps/api` y `@tauri-apps/cli` 2.12.4. `tauri info` no avisa de incompatibilidad (R-14 cerrado). |
| `npm ci` | Instala `@tauri-apps/cli-darwin-arm64`. `npm audit`: 2 vulnerabilidades preexistentes (1 moderada, 1 alta); no se tocan en M0. |
| `npm run build` (tsc + vite) | Correcto. |
| Sidecar | `pi-bridge/piBridge.mjs` generado. `import("@earendil-works/pi-coding-agent")` correcto y el `.node` de `pi-tui` darwin existe. |
| Protocolo | `init` → `ready` correcto (modelo `deepseek-v4.1-flash`) y `shutdown` limpio. Sesión de prueba borrada. |
| `cargo check` | **Falla como se esperaba**: `gtk` 0.18.2 es dependencia directa y `glib-sys`, `gio-sys`, `gobject-sys` necesitan `pkg-config` y GTK (`no pkg-config`). Línea base de M1.1. |
| Node por shell | `zsh -c` → `~/.local/share/pi-node/…/node` (v22.23.4); `zsh -lc` → `/opt/homebrew/bin/node` (v22.23.4). **Confirma que D-M3 debe ser explícito**: la app no debe depender del `PATH` del shell. |

**Criterio de salida:** tabla de rutas anotada en este documento. `AGENTS.md` se actualiza en M6, no en M0.

---

## 4. Decisiones

| ID | Decisión | Opciones | Recomendación / estado |
|---|---|---|---|
| D-M1 | Diálogo de carpetas | (a) `tauri-plugin-dialog` 2.8.x; (b) `rfd` directo; (c) GTK solo en Linux con `cfg` | **(a)**, llamado desde Rust (R-12). Sirve también para «exportar» (N1) con `save`. Afecta también a Linux (R-15). |
| D-M2 | Apertura de enlaces | (a) `tauri-plugin-opener` 2.7.x desde Rust; (b) `cfg` con `open`/`xdg-open` | **(a)**, llamado desde Rust (sin permisos de JavaScript). Conservar la validación de esquemas (`http`, `https`, `mailto`). No usar la prerelease 3.x (R-11). |
| D-M3 | Resolución de `node` | Ver M1.2 | Orden: `PI_NODE_BIN` → **Node empaquetado** (producción: junto al ejecutable; desarrollo: `src-tauri/binaries/`) → shell de login → rutas conocidas. **Comprobar versión ≥ 22.19** y registrar la ruta elegida en el log. |
| D-M4 | Node dentro de la app | (a) Node del sistema; (b) Node empaquetado | **(b), decidido.** Binario oficial de `nodejs.org` (22.23.4 fijada en el script), verificado por SHA-256 y unido en `node-universal-apple-darwin` con `lipo` (N-1, N-2). Linux queda con Node del sistema. |
| D-M5 | Layout del sidecar Pi | (a) staging + `bundle.resources`; (b) esbuild sin `external` | **(a)**. `scripts/stage-sidecar.mjs` copia a `src-tauri/sidecar/` el `pi-bridge/piBridge.mjs` y las dependencias de producción de Pi con su estructura. `bundle.resources` declara ese directorio, que Tauri copia entero a `$RESOURCE`. **(b) descartada** (R-5). |
| D-M6 | Barra de título | (a) estándar; (b) `titleBarStyle: "Overlay"` con `trafficLightPosition` | Empezar con (a). Pasar a (b) en M5 si el diseño lo justifica. |
| D-M7 | Instaladores | `app`, `dmg` | Ambos. |
| D-M8 | Arquitectura | arm64; universal | **Universal, decidido.** `externalBin` necesita `node-universal-apple-darwin` (N-1), es decir, `lipo` de dos binarios (arm64 medido: 113 MB; x64 pendiente de medir): **del orden de 230 MB de Node dentro de la app** (frente a ~113 MB en arm64 solo). Las pruebas x86_64 se hacen con Rosetta. Si el tamaño molesta, se puede volver a arm64 cambiando un solo target. |
| D-M9 | **PATH del sidecar** | (a) heredar el de la app; (b) PATH de un shell de login | **(b)**. Al lanzar el sidecar, `env("PATH", …)` con el PATH de `zsh -lc 'printf %s "$PATH"'`, con timeout y caché. Así el agente encuentra `git`, `rg`, `npm`. |
| D-M10 | **Ciclo de vida** | (a) matar el sidecar al cerrar ventana; (b) al salir de la app | **(b), decidido:** el sidecar termina cuando se cierra la aplicación. Cerrar la última ventana cierra también la app (no se deja en el Dock). Comprobar en M1.9 que Tauri lo hace así en macOS y que ⌘Q pasa por el mismo camino. |
| D-M11 | **Firma y hardened runtime** (nuevo, N-4) | (a) activado y firmar con Developer ID (M4); (b) ad hoc con `hardenedRuntime: false` | **(b) para uso propio.** Con *hardened runtime* activo, la *library validation* impediría cargar el `darwin-platform.node` de `pi-tui` (sin firma del mismo equipo). Sin él, el portapapeles nativo funciona y no hacen falta entitlements. **M4 lo reactiva.** |
| D-M12 | **Dónde vive cada configuración** (nuevo, N-3) | — | `externalBin`, `targets`, `icon`, `minimumSystemVersion`, `signingIdentity`, `hardenedRuntime` en **`tauri.macos.conf.json`** (rama `macos`). `bundle.resources` (staging de Pi) en el archivo común (`main`). Así Linux no busca un binario de Node que no existe. |

---

## 5. Fases

### M1 — Abstracción multiplataforma (se hace en `main`)

Objetivo: que `cargo check` pase en macOS **sin romper Linux**. No añade nada de macOS; es el cambio compartido.

- [ ] **M1.1** `Cargo.toml`: `gtk = "0.18"` pasa a `[target.'cfg(target_os = "linux")'.dependencies]`.
- [ ] **M1.2** `lib.rs`: `node_bin()` se sustituye por `resolve_node()` (D-M3): `PI_NODE_BIN` → Node empaquetado → shell de login → rutas conocidas. Comprueba la versión ≥ 22.19 y guarda la ruta elegida en `Bridge` (caché).
- [ ] **M1.3** `lib.rs`: resolver el Node empaquetado como `current_exe().parent()/node` (producción, N-5) y, en desarrollo, `src-tauri/binaries/node-<triple del host>` (triple por `cfg(target_arch)`). Resolver también `bridge_script()`: `PI_BRIDGE_PATH` → `resource_dir()/sidecar/pi-bridge/piBridge.mjs` → `src-tauri/sidecar/…`. Confirmar en `tauri dev` cómo se resuelve `resource_dir` (pendiente).
- [ ] **M1.4** Añadir `tauri-plugin-dialog` 2.8.x y `tauri-plugin-opener` 2.7.x (Rust) y `@tauri-apps/plugin-dialog` y `@tauri-apps/plugin-opener` (npm). Crear `src-tauri/capabilities/default.json` con `windows: ["main"]` e incluir **`core:default`** para no romper `invoke`/`listen` (R-7).
- [ ] **M1.5** Reescribir `pi_pick_folder` con `DialogExt` desde Rust (D-M1). Quitar el bloque `gtk::` y el `run_on_main_thread`. Conservar el timeout de 600 s.
- [ ] **M1.6** Reescribir `pi_open_url` con el opener desde Rust (D-M2), conservando la validación de esquemas.
- [ ] **M1.7** `scripts/stage-sidecar.mjs` (nuevo): produce `src-tauri/sidecar/` con `pi-bridge/piBridge.mjs` y `node_modules` de producción, con su estructura, excluyendo `examples/`, `docs/` y `CHANGELOG.md` de Pi (R-18). Se ejecuta en `build-sidecar`.
- [ ] **M1.8** `tauri.conf.json` (archivo común): `bundle.resources` declara `src-tauri/sidecar/` (R-8).
- [ ] **M1.9** `lib.rs`: manejar `RunEvent::Exit` (y, según el comportamiento verificado en macOS, `ExitRequested`) para terminar el sidecar (D-M10). Mantener el cierre por `shutdown` existente. Prueba en Linux y macOS: cerrar la ventana, ⌘Q/Ctrl+Q y matar la app no dejan procesos `node` huérfanos (`pgrep -fl piBridge`).
- [ ] **M1.10** `pi_init`: fijar `env("PATH", …)` del hijo con el PATH de shell de login (D-M9), con timeout y caché. Verificación: desde el Dock, el agente encuentra `git` y `rg`.
- [ ] **M1.11** Desversionar `src-tauri/gen/` (`git rm -r --cached src-tauri/gen`) y añadir a `.gitignore`: `src-tauri/gen/`, `src-tauri/sidecar/`, `src-tauri/binaries/` (R-9).
- [ ] **M1.12** Comentario de `main.rs` («harmless on Linux») revisado.

**Verificación M1**
- **Máquina Linux** (disponible): preparar con GTK 3, `webkit2gtk-4.1`, cargo, Node ≥ 22.19 y `npm ci`, sobre `main` ya con M1.
- `cargo check` en macOS y en Linux.
- En Linux: `tauri dev`, elegir carpeta con el diálogo nuevo, abrir un enlace, enviar un prompt y comprobar que cerrar la app no deja el sidecar vivo.
- En macOS: `tauri dev` con el diálogo, enlaces, prompt, cambio de modelo y thinking.

**Riesgo:** M1 toca `main`, y el código de Linux solo se prueba en la máquina Linux antes de mergear (R-15).

---

**Resultados de M1 (validada en macOS y Linux; mergeada en `main`)**

| Tarea | Estado | Nota |
|---|---|---|
| M1.1 | Hecho, con desviación | `gtk` se elimina del todo, no se pone bajo `cfg`: tras M1.5 ya no lo usa código propio. Sigue en `Cargo.lock` solo como dependencia de `rfd` en Linux. |
| M1.2 | Hecho, con desviación | Orden de D-M3 implementado. Se cachea el PATH de login, no la resolución de Node (son unas pocas ejecuciones de `node -v` por `pi_init`). |
| M1.3 | Hecho | En `tauri dev`, Tauri copia `sidecar/` a `target/debug/sidecar/` y el bridge se carga desde ahí (visto en el log). |
| M1.4 | Hecho, con desviación | Plugins solo desde Rust: no hacen falta paquetes npm ni permisos de plugin. La API Rust de `open_url` no pasa por el ámbito de permisos (comprobado en la fuente de `tauri-plugin-opener` 2.7.2). `capabilities/default.json` con `core:default`. |
| M1.5 | Hecho | `DialogExt` con `set_parent`, `set_directory` y `pick_folder`. Pendiente: prueba manual del diálogo. |
| M1.6 | Hecho | `OpenerExt::open_url`; se mantiene la validación de esquemas. Pendiente: prueba manual de un enlace. |
| M1.7 | Hecho, con desviación | Excluye también `*.map` y `*.d.ts` (46 MB que no se ejecutan). Resultado: 123 paquetes, **62,8 MB**. Verificado: el bridge copiado fuera del proyecto arranca y responde `ready`. |
| M1.8 | Hecho | `bundle.resources: ["sidecar/"]` en el archivo común. |
| M1.9 | Hecho, verificación parcial | `RunEvent::Exit` → `stop_sidecar`. Verificado: `SIGTERM` a la app → el sidecar termina al cerrarse su stdin (`stdin cerrado, apagando`). Pendiente manual: ⌘Q y cerrar la última ventana (el binario de `tauri dev` no es un `.app` y no responde a AppleScript). |
| M1.10 | Hecho, verificación parcial | El hijo recibe el PATH del shell de login con fallbacks. Pendiente: que el agente ejecute `git status` lanzado desde el Dock (requiere el `.app` de M3). |
| M1.11 | Hecho | `src-tauri/gen/` desversionado (`git rm --cached`); `.gitignore` con `gen/`, `sidecar/` y `binaries/`. |
| M1.12 | Hecho | Comentario de `main.rs` actualizado. |

**Verificación M1 en macOS**
- `cargo check` correcto (antes fallaba por `gtk`).
- `npm run build` y `npm run build-sidecar` correctos.
- `tauri dev` arranca: Node resuelto a `/opt/homebrew/bin/node` (v22.23.4), `ready`, modelos, sesiones y proyectos cargados.
- **Linux (validado el 2026-11-06 en Ubuntu 26.10 x86_64, 192.168.1.138)**: `npm ci` (261 paquetes), `npm run build`, `npm run build-sidecar` (staging de 62,8 MB) y `cargo check` → **rc=0**. Sidecar suelto con `node pi-bridge/piBridge.mjs` → `ready`. `tauri build` → `.deb` correcto (18,5 MB, con `sidecar/` incluido: 85 MB en `/usr/lib/Pi Harness/sidecar`); AppImage falla sin el shim de `cp` de GNU y funciona con él (`~/.local/lib/coreutils-gnu-shim/bin/cp` → `/usr/bin/gnucp`), como ya decía AGENTS.md. La app instalada desde el `.deb` arranca en la sesión Wayland: Node resuelto a `/usr/bin/node` (v24.19.0), sidecar desde `/usr/lib/Pi Harness/sidecar`, `ready` correcto; el sidecar recibe el PATH de login (con `~/.cargo/bin` y `~/.pi/agent/bin`) y el agente ve `git`; `SIGTERM` a la app no deja ningún sidecar huérfano.
- **Linux, pruebas manuales (2026-11-06, confirmadas por el usuario)**: diálogo de carpetas del plugin (GTK) correcto; enlace del chat abierto en el navegador del sistema sin navegar dentro de la app; cierre con el botón de la ventana sin dejar sidecar huérfano. **M1 cerrada.**
- Tras mergear, `src-tauri/gen/` desaparece de la copia de Linux al hacer `pull` y se regenera en el build.

### M2 — Configuración macOS (rama `macos`)

- [ ] **M2.1** Crear `src-tauri/tauri.macos.conf.json` (D-M12). Recordar que **los arrays se reemplazan** (R-8):
  - `bundle.targets`: `["app", "dmg"]`.
  - `bundle.icon`: lista completa con `icons/icon.icns`.
  - `bundle.externalBin`: `["binaries/node"]` (N-1: el script genera `binaries/node-<triple>`).
  - `bundle.macOS.minimumSystemVersion`: `"11.0"` (decisión 3).
  - `bundle.macOS.signingIdentity`: `"-"` (firma ad hoc, D-M11).
  - `bundle.macOS.hardenedRuntime`: `false` (D-M11).
  - `bundle.macOS.infoPlist` → `src-tauri/Info.plist`.
  - `bundle.resources` **no** se repite aquí (se hereda del archivo común).
- [ ] **M2.2** Generar `src-tauri/icons/icon.icns` desde un PNG de 1024×1024 (`npx tauri icon`).
- [ ] **M2.3** `Info.plist` con textos de permiso para carpetas (TCC): `NSDesktopFolderUsageDescription`, `NSDocumentsFolderUsageDescription`, `NSDownloadsFolderUsageDescription`, en español: Pi lee y escribe en los proyectos elegidos y en `~/.pi/agent`.
- [ ] **M2.4** `scripts/macos-fetch-node.mjs` (nuevo, N-1, N-2):
  - Versión fijada en el script (22.23.4, ≥ 22.19).
  - Descarga `node-v<ver>-darwin-arm64.tar.gz` y `darwin-x64.tar.gz` de `https://nodejs.org/dist/v<ver>/`.
  - Verifica el SHA-256 contra `SHASUMS256.txt` (aborta si no coincide).
  - Extrae `bin/node` y genera `src-tauri/binaries/node-aarch64-apple-darwin`, `node-x86_64-apple-darwin` y `node-universal-apple-darwin` (`lipo -create`).
  - Idempotente: si los ficheros existen y el hash coincide, no descarga de nuevo.
  - Se ejecuta antes de `tauri dev` y `tauri build` (Tauri necesita el fichero para compilar).
- [ ] **M2.5** Confirmar que `src-tauri/gen/` no aparece en `git status` tras el build (M1.11).
- [ ] **M2.6** `tauri dev` lanza la app con icono correcto en el Dock.

**Verificación M2:** primer arranque desde el Dock (PATH mínimo de launchd). El sidecar usa `Contents/MacOS/node` del propio bundle (o `src-tauri/binaries/` en dev) y el agente encuentra `git` por D-M9, sin variables de entorno manuales.

---

**Resultados de M2 (rama `macos`, sobre `m1-plataforma`; pendiente de prueba en Linux al terminar las fases)**

| Tarea | Estado | Nota |
|---|---|---|
| M2.1 | Hecho | `src-tauri/tauri.macos.conf.json`: `targets` `["app","dmg"]`, `icon` completo, `externalBin` `["binaries/node"]`, `minimumSystemVersion` `"11.0"`, `signingIdentity` `"-"`, `hardenedRuntime` `false`, `infoPlist`. Verificado: `tauri dev` copia `node` junto al ejecutable, así que la configuración de plataforma se fusiona. |
| M2.2 | Hecho | `src-tauri/icons/icon.icns` (todas las resoluciones hasta 512@2x). Maestro de 1024 px generado escalando `scripts/gen-icon.mjs` ×8 en una copia temporal; el script del repo no se ha tocado. Pendiente: ver el icono en el Dock (requiere `.app`, M3). |
| M2.3 | Hecho | `src-tauri/Info.plist` con `NSDesktopFolderUsageDescription`, `NSDocumentsFolderUsageDescription` y `NSDownloadsFolderUsageDescription` (`plutil -lint` OK). Se aplica al empaquetar (M3). |
| M2.4 | Hecho | `scripts/macos-fetch-node.mjs`: Node **22.23.4** oficial, SHA-256 verificado contra `SHASUMS256.txt`, `node-aarch64-apple-darwin`, `node-x86_64-apple-darwin` y `node-universal-apple-darwin` (`lipo`). Idempotente (sello `.stamp`). |
| M2.5 | Hecho | `git ls-files src-tauri/gen` vacío; `src-tauri/gen/` no aparece en `git status`. |
| M2.6 | Parcial | `tauri dev` arranca con la configuración de macOS: Node empaquetado (`target/debug/node`, v22.23.4), `ready` y sesiones. El icono del Dock solo se ve en el `.app` (M3). |

**Medidas (Node oficial 22.23.4):** arm64 113,0 MB; x86_64 115,5 MB; universal **228,5 MB** (confirma la estimación de D-M8). Las dos slices responden `v22.23.4` (la x64 con Rosetta). `codesign -v` es correcto en las tres. El bundler volverá a firmar al empaquetar.

**Desviaciones:** ninguna respecto al plan. El icono maestro se generó con una copia temporal del script, no con cambios en el script del repo.

### M3 — Empaquetado universal, sin firma de distribución

- [ ] **M3.1** `npm run tauri-build -- --target universal-apple-darwin` genera `.app` y `.dmg` universales en `src-tauri/target/universal-apple-darwin/release/bundle/`.
- [ ] **M3.2** Comprobar las dos arquitecturas del Node empaquetado:
  - `lipo -info "Pi Harness.app/Contents/MacOS/node"` → `x86_64 arm64`.
  - `"Pi Harness.app/Contents/MacOS/node" -v` (arm64) y `arch -x86_64 "Pi Harness.app/Contents/MacOS/node" -v` (Rosetta).
  - Tras el bundler, `codesign --verify` sin errores (N-1: `lipo` invalida la firma original).
- [ ] **M3.3** Smoke test de la slice x86_64 de la app: `arch -x86_64 "Pi Harness.app/Contents/MacOS/pi-harness"` arranca y el chat funciona con un proyecto de prueba.
- [ ] **M3.4** Abrir el `.app` desde el Finder (sin terminal) con cuarentena (`xattr -dr com.apple.quarantine` si hace falta): sidecar, Node y proyecto deben funcionar. El agente ejecuta `git status` sin error de PATH.
- [ ] **M3.5** Medir el tamaño del `.app` (esperable ~230 MB de Node + Pi + WASM + `highlight.js`). El staging ya excluye `examples/`, `docs/` y `CHANGELOG.md`.
- [ ] **M3.6** Script `scripts/macos-build.sh` que fija el PATH (`cargo`, `node`), ejecuta el fetch de Node y `npm run tauri-build -- --target universal-apple-darwin`.

**Verificación M3:** `.dmg` montado, arrastrado a `/Applications`, abierto; chat funcionando; slice x86_64 probada con Rosetta; cero errores de PATH.

---

**Resultados de M3 (rama `macos`; pendiente de prueba en Linux al terminar las fases)**

| Tarea | Estado | Nota |
|---|---|---|
| M3.1 | Hecho | `scripts/macos-build.sh` (universal por defecto; `TARGET=aarch64-apple-darwin` para arm64). Resultado: `Pi Harness.app` y `Pi Harness_0.1.0_universal.dmg`. |
| M3.2 | Hecho | `lipo -archs` → `x86_64 arm64` en el binario de la app y en el Node empaquetado. `node -v` → v22.23.4 nativo y con `arch -x86_64` (Rosetta). `codesign --verify --deep --strict` correcto. |
| M3.3 | Hecho | Slice x86_64 de la app: `arch -x86_64 …/pi-harness` arranca, usa `Contents/MacOS/node` y responde `ready`. |
| M3.4 | Hecho (simulado) | Arranque con entorno mínimo de launchd (`env -i … /usr/bin/open`): la app tiene PATH `/usr/bin:/bin:/usr/sbin:/sbin`; el sidecar encuentra `git`, `rg` y `npm`. Cerrar con ⌘Q (Apple Event) y con el botón de cerrar la última ventana termina la app **y** el sidecar. |
| M3.5 | Hecho | `.app` 323 MB en disco (Node universal 217 MB; sidecar Pi 81 MB). `.dmg` 96 MB. El `.dmg` monta y su `.app` está firmado. |
| M3.6 | Hecho | `scripts/macos-build.sh`: PATH fijo, comprueba `cargo` y `node`, ejecuta `macos-fetch-node.mjs` y `tauri build`. |

**Correcciones encontradas en M3** (en `m1-plataforma`, incorporadas a `macos`):
1. **Rutas del PATH de login** (`67b7cd9`): `zsh -lc` no lee `~/.zshrc`, donde se añade `~/.pi/agent/bin` (con `rg`). Ahora `-lic` con marcadores. Verificado: `rg` aparece en el PATH del sidecar.
2. **Directorio del ejecutable** (`cfa73e1`): se fija al arrancar `run()`, de forma absoluta, para que una ruta relativa no rompa la búsqueda del Node empaquetado.
3. **Tiempo de espera de `node -v`** (`97dc466`): 5 s descartaba en silencio el Node empaquetado en el primer lanzamiento tras compilar (una copia nueva tarda ~2,5 s en su primera ejecución). Ahora 20 s y un log `se descarta` por cada candidato rechazado. Verificado: el primer lanzamiento tras compilar elige el Node del bundle sin descartes.

**Medidas:** Node oficial universal 228,5 MB (confirma D-M8).

### M4 — Firma de distribución y notarización (**diferida**)

Solo si se decide distribuir a terceros. Requiere Apple Developer Program (99 USD/año) y certificado *Developer ID Application*.

- [ ] **M4.1** `src-tauri/Entitlements.plist` enlazado desde `bundle.macOS.entitlements`. Reactivar `hardenedRuntime: true` (D-M11). Entitlements para Node: `com.apple.security.cs.allow-jit` y `com.apple.security.cs.allow-unsigned-executable-memory`.
- [ ] **M4.2** Firmar los `.node` y los `.wasm` anidados. Si la *library validation* rechaza `darwin-platform.node`, añadir `com.apple.security.cs.disable-library-validation` solo entonces.
- [ ] **M4.3** Firmar el Node empaquetado con los mismos entitlements.
- [ ] **M4.4** Variables de firma y notarización (según la guía de Tauri):
  - Firma: `APPLE_SIGNING_IDENTITY` (sustituye al `"-"` de M2.1).
  - Notarización por Apple ID: `APPLE_ID`, `APPLE_PASSWORD`, `APPLE_TEAM_ID`.
  - Notarización por API key (recomendada para CI): `APPLE_API_ISSUER`, `APPLE_API_KEY`, `APPLE_API_KEY_PATH`.
  - Sin valores reales en el repo.
- [ ] **M4.5** Grapado del ticket: la guía de Tauri no lo menciona. Comprobar si el bundler lo hace; si no, `xcrun stapler staple` sobre `.app` y `.dmg`, y validar con `xcrun stapler validate`.
- [ ] **M4.6** `spctl --assess --type execute -vv` y `codesign --verify --deep --strict` sin errores.

**Verificación M4:** el `.dmg` descargado con cuarentena se abre en otro Mac sin avisos.

---

### M5 — Ajustes de UI para macOS (se hace en `macos`; lo general vuelve a `main`)

- [ ] **M5.1** Decidir D-M6. Si se usa `Overlay`, padding izquierdo en la cabecera para los semáforos (`trafficLightPosition`) y `data-tauri-drag-region` en la zona de arrastre.
- [ ] **M5.2** `index.css`: scrollbars personalizados (`::-webkit-scrollbar`) en WKWebView, y fuente SF (`-apple-system`).
- [ ] **M5.3** Portapapeles: confirmar que `copyToClipboard()` funciona con clic real en WKWebView.
- [ ] **M5.4** Atajos: `Cmd` en macOS y `Ctrl` en Linux (una función en `utils.ts`, en `main`).
- [ ] **M5.5** Menú: no sustituir el menú por defecto de Tauri; si se personaliza, conservar *Edit* (copiar/pegar en la webview) y *Quit* (⌘Q).
- [ ] **M5.6** Capturas de referencia para `docs/` (ventana, no pantalla completa; regla de AGENTS.md).

**Verificación M5:** recorrido completo (proyecto, sesión, prompt, herramientas, copiar bloque, abrir enlace, cambiar modelo y thinking) en modo oscuro y, si se implementa N4, en claro.

---

### M6 — Documentación

- [ ] `README.md`: sección «Instalación en macOS» (requisitos: Xcode CLT, Rust con los dos targets, macOS 11+; o `.dmg`). Aclarar que el Node va dentro de la app.
- [ ] `AGENTS.md`: entorno macOS, rutas de `cargo`, staging del sidecar, script de Node, comandos `tauri build` universal, rama `macos`, reglas de merge.
- [ ] Este documento: marcar cada tarea y registrar desviaciones de las decisiones D-M.

---

**Resultados de M5 y M6** (rama `macos`)

| Tarea | Estado | Nota |
|---|---|---|
| M5.1 | Decidido | D-M6 (a): barra de título estándar. `titleBarStyle: Overlay` queda como mejora opcional, sin cambios. |
| M5.2 | Revisado; visual pendiente | Los scrollbars personalizados (`::-webkit-scrollbar`) también aplican en WKWebView. La fuente cae en `system-ui` (SF) al no existir Inter ni Cantarell en macOS. Falta comprobarlo en una captura. |
| M5.3 | Pendiente (manual) | Copiar un bloque con un clic real. `navigator.clipboard` exige gesto de usuario. Procedimiento en la sección siguiente. |
| M5.4 | No aplica | No hay atajos Ctrl/Cmd en el código (solo Enter y Escape en el compositor y los desplegables). |
| M5.5 | Verificado | Menú por defecto intacto: `Pi Harness, File, Edit, View, Window, Help`. Edit incluye Undo, Cut, Copy, Paste y Select All. ⌘Q cierra la app (M3). |
| M5.6 | Pendiente (manual) | Capturas de referencia de la ventana, no de la pantalla completa. Hay que usar una sesión de prueba sin datos personales. |
| M6.1 | Hecho | README: requisitos de macOS, Node ≥ 22.19, `macos-fetch-node.mjs`, `macos-build.sh`, orden de búsqueda de Node y del sidecar. |
| M6.2 | Hecho | AGENTS.md: estructura (scripts y `src-tauri`), comandos de macOS, notas de Node y PATH, binarios generados, configuración por plataforma, firma ad hoc y simulación del Dock. Corrige las notas que M1 dejó desactualizadas (GTK, `xdg-open`, resolución del sidecar, cierre al cerrar la ventana). |
| M6.3 | Hecho | Este documento. |


**Verificado en esta ronda (macOS):**
- **M1.5 (diálogo de carpetas):** el selector nativo aparece como hoja de la ventana, con el título «Elegir directorio del proyecto». Comprobado con System Events. La selección y el cambio de proyecto quedan pendientes de prueba manual.
- **M5.2 (tipografía y layout):** en una captura de la ventana, la barra de título estándar, los semáforos y la fuente se ven bien. Los scrollbars no se han visto porque no hay contenido desplazable en ese momento.
- **Captura de la ventana:** `screencapture -x -R<x,y,w,h>` con la posición y el tamaño de la ventana leídos por System Events funciona.

**Incidente durante M5 (corregido):** para preparar la prueba de copiar, escribí un prompt con el teclado simulado, y la app tenía abierta una sesión real (`01a19e39`) en vez de una de prueba. El modelo de esa sesión no respondió (timeout y error de conexión) y el prompt quedó registrado. Lo corregí así: se paró la app, se guardó una copia en `~/pi-harness-session-backup/`, se quitaron las 9 líneas que añadió la prueba (la línea 158, un `system` de Pi, y de la 159 a la 166, mi mensaje, los errores del asistente y dos `context_edit`), se comprobó la cadena de `parentId` y la hoja quedó en `baf4d6ac`. Lo que aprendo: no automatizar el teclado en sesiones reales. La app restaura la última sesión al arrancar y un Return envía el prompt.

**Procedimiento manual para M5.3 (copiar un bloque, 2 minutos):**
1. Abre la app y crea una sesión nueva en una carpeta de prueba (`AÑADIR` → carpeta vacía; `NUEVA SESIÓN`).
2. Escribe: «Responde solo con un bloque de código Python (fenced) que imprima hola».
3. Cuando aparezca el bloque, pulsa el botón de copiar de su cabecera.
4. En Terminal ejecuta `pbpaste`. Debe salir el código sin las marcas ``` ni la cabecera.
5. Borra la carpeta de prueba y la sesión cuando termines.

**Procedimiento manual para M5.6:** con la app en una sesión de prueba, `screencapture -l $(…id de la ventana…)` o el selector de ventana (`⌘⇧4` y espacio) sobre «PI // HARNESS». Guárdalas en `docs/capturas-macos/`.

## 6. Riesgos

| Riesgo | Prob. | Impacto | Mitigación |
|---|---|---|---|
| El agente no encuentra `git`, `rg`, `npm` al lanzarse desde el Dock | Alta | Alto | D-M9 (PATH de shell de login en el hijo). |
| Node empaquetado no ejecuta (firma invalidada por `lipo`, o slice mal construida) | Media | Alto | M2.4 verifica SHA-256; M3.2 prueba las dos slices; el bundler firma al final. |
| Tamaño de la app universal (~230 MB de Node) | Alta | Bajo | Aceptado en la decisión 2. Cambiar a arm64 es un cambio de target (D-M8). |
| Library validation rechaza `darwin-platform.node` | Media | Bajo (portapapeles) | D-M11: `hardenedRuntime: false` para uso propio. M4.2 si se distribuye. |
| `.node` o WASM de Pi mal ubicados en runtime | Media | Medio | Staging con estructura original (M1.7); prueba en `tauri build`. El portapapeles degrada sin romper. |
| Sidecar huérfano al salir | Media | Medio | D-M10 y M1.9; prueba en Linux y macOS. |
| `externalBin` sin fichero rompe el build de Linux | Media | Alto | D-M12: `externalBin` solo en `tauri.macos.conf.json`. |
| `bundle.resources` copia rutas con `_up_/` o la fusión de arrays pierde entradas | Media | Medio | Staging dentro de `src-tauri/` (R-3) y arrays completos en el archivo de plataforma (R-8). |
| Cambios de M1 rompen Linux | Media | Medio | `cfg` explícito; prueba en la máquina Linux antes de mergear (R-15). |
| Conflictos de merge entre `main` y `macos` | Media | Bajo | Configuración por plataforma en archivos separados; generados fuera de Git; merges semanales. |
| Versiones de `@tauri-apps/cli` y `tauri` desalineadas | Baja | Medio | Comprobación en M0 (R-14). |
| Permisos TCC bloquean `~/Desktop` o `~/Documents` | Alta | Medio | `Info.plist` (M2.3) y prueba en carpetas reales. |
| Sin remoto, pérdida del repo | Baja | Alto | `git bundle` antes de cambios grandes (§2, regla 6). |
| Gatekeeper o notarización (solo al distribuir) | — | — | Diferido con M4. En uso propio, la app local no lo activa; las descargas pueden pedir confirmación. |

---

## 7. Preguntas (todas resueltas)

1. **Distribución:** solo uso propio por ahora → M4 diferida (§0).
2. **Arquitectura:** universal → D-M8.
3. **Versión mínima:** 11.0 (el mínimo técnico de Node 22) → M2.1.
4. **Node:** empaquetado en la app → D-M4.
5. **Máquina Linux:** sí, para validar M1 antes de mergear a `main` → M1.
6. **Cierre de la app:** salir al cerrar la última ventana; el sidecar termina con ella → D-M10.
7. **Remoto:** solo local, con `git bundle` como copia de seguridad → §2.

---

## 8. Estado de la verificación

**Comprobado**
- Código: `pi_init` (sin `env` en el hijo), `bridge_script` (basado en `cwd`), `pi_open_url` (`xdg-open`), `pi_pick_folder` (GTK), ausencia de `RunEvent` y de `capabilities/`, `gen/schemas` versionado.
- Pi: `engines` (`node >=22.19.0`), `pi-tui` con `.node` darwin y carga de nativos, WASM de photon y quickjs, `jiti` para extensiones.
- Node oficial (22.23.4): binario único, dependencias del sistema, firma con *hardened runtime*, SHA-256 contra `SHASUMS256.txt`. Node de Homebrew: dylibs de Homebrew (no portable).
- Entorno: `launchctl getenv PATH` vacío; dos Node v22.23.4; Rosetta disponible (`arch -x86_64` funciona).
- Tauri (documentación): configuración por plataforma y JSON Merge Patch (arrays reemplazados); `bundle.resources` con `..` → `_up_/`; `bundle.macOS` (`hardenedRuntime`, `entitlements`, `minimumSystemVersion`, `infoPlist`, `signingIdentity`); firma ad hoc con `"-"`; credenciales de notarización.
- Tauri (bundler 2.10.4, fuente de crates.io): sidecar en `Contents/MacOS/` sin triple; build universal exige `<nombre>-universal-apple-darwin`; los sidecars entran en la lista de firma. *Nota:* la versión del bundler no coincide exactamente con el CLI 2.12; confirmar en el primer build.
- Crates y npm: `tauri-plugin-dialog` 2.8.4 (`tauri ^2.12`), `tauri-plugin-opener` 2.7.2 estable (`tauri ^2.12`), prerelease 3.0.0-alpha.3; `@tauri-apps/cli` 2.12.4.

**Pendiente de comprobar al implementar**
- Cómo se resuelve `resource_dir()` en `tauri dev` (M1.3).
- Firma exacta de `DialogExt` y de la apertura de URLs en la versión elegida (M1.5, M1.6).
- Que las llamadas desde Rust a los plugins no necesitan permisos ACL (R-12).
- Comportamiento de Tauri en macOS al cerrar la última ventana y de ⌘Q (M1.9, D-M10).
- Que `tauri-build` falla si falta el binario de `externalBin` (D-M12 lo evita en Linux; confirmar en el build).
- Que el bundler re-firma el Node empaquetado sin romperlo tras `lipo` (M3.2).
- PATH real de una app lanzada desde el Dock, con un log (M1.10).

---

## 9. Próximo paso

**M0** sin cambios de código: `npm ci`, `rustup target add` de los dos targets, comprobaciones de `cargo`, `node` y sidecar, compatibilidad CLI/crate, copia de seguridad con `git bundle` y creación de la rama `macos` con worktree (con el comando de §2).

Después, **M1** en `main`, que es el cambio compartido. Se valida en el Mac y en la máquina Linux antes de mergear. Las decisiones de §7 ya están cerradas, así que no bloquean nada.

---

## 10. Estado global

| Fase | Estado |
|---|---|
| M0 | Completada |
| M1 | Completada y validada en macOS y Linux (diálogo, enlaces y cierre). |
| M2 | Completada |
| M3 | Completada: build universal, arranque desde el Dock simulado, cierre con ⌘Q y con la ventana. |
| M4 | Diferida (uso propio) |
| M5 | Copia de bloque verificada por el usuario; pendientes solo las capturas de referencia (M5.6). |
| M6 | Completada |

**Pendiente de prueba manual en macOS:** copiar un bloque de código con clic real (M5.3, procedimiento en §Resultados de M5 y M6) y capturas de referencia (M5.6). La fuente y el layout ya están verificados en captura (M5.2); faltan los scrollbars con contenido desplazable.

**Pendiente en Linux, al terminar todas las fases:** `npm ci`, `cargo check`, `tauri dev` (diálogo de carpetas, enlaces, cierre sin sidecar huérfano), `tauri build` con `sidecar/` en los recursos, y las correcciones de M1 posteriores a la prueba previa (`login_path` con `-lic`, `EXE_DIR`, timeout de `node -v`).

**Ramas:** las tres (`main`, `m1-plataforma`, `macos`) apuntan al mismo commit; el trabajo de macOS ya está en `main`. Para un cambio de UI nuevo: commit en `main` y `git merge main` en `macos` (o trabajar solo en `main`, porque los archivos de macOS son inertes en Linux).
