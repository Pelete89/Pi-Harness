# Plan: actualizaciones por GitHub Releases (updater)

**Estado:** implementado el 2026-12-11 (fases A1–A3 y A5); **end-to-end PASO en las dos máquinas**: macOS (v0.3.6 → v0.3.7, 2026-12-11) y **Linux (v0.3.9 → v0.3.10, 2026-12-18, clave nueva generada en Linux — A0.2 resuelto con rotación)**. Queda el `--attach` del Mac con la clave migrada y la prueba del fallo limpio del `.deb`. **Cambio de política del 2026-12-11**: el repo de releases es el único destino de las releases (instaladores incluidos); el repo principal es solo código fuente (D-A10).
**Fecha:** 2026-12-11.
**Repos implicados:** `Pelete89/Pi-Harness` (código e instaladores) y `Pelete89/Pi-Harness-Releases` (actualizaciones: `latest.json` + artefactos firmados).

---

## 0. Decisiones cerradas

| # | Pregunta | Decisión |
|---|---|---|
| 1 | ¿Dónde se sirve `latest.json` y los artefactos? | **Releases de `Pi-Harness-Releases`**: endpoint `https://github.com/Pelete89/Pi-Harness-Releases/releases/latest/download/latest.json`; los artefactos van como assets de esa misma release. |
| 2 | Clave firmadora | **ed25519 sin contraseña**, en `~/.tauri/pi-harness-updater.key`, **compartida entre las dos máquinas**; la pública va en `tauri.conf.json`. |
| 3 | ¿Cuándo busca la app actualizaciones? | **Automático al arrancar** (en **cada lanzamiento**, silencioso ante errores, omitido en dev) **+ entrada manual** en el menú `⋮` (Pi y opencode). |
| 4 | Versiones de macOS | **Dos `.dmg` por release**: universal (x86_64+arm64) y Apple Silicon nativo (arm64). |
| 5 | Artefactos del updater en macOS | `darwin-aarch64` → artefacto del build **arm64**; `darwin-x86_64` → artefacto del build **universal** (no se compila un x86_64 extra). |
| 6 | Linux | El updater solo actualiza desde **`.AppImage`**; el `.deb` se actualiza a mano (fallo limpio, sin corrupción). |

Las decisiones técnicas detalladas (D-A1…D-A12) están en §4.

---

## 1. Objetivo y alcance

**Objetivo:** que la app detecte sola las versiones nuevas publicadas en GitHub y ofrezca instalarlas (descargar → verificar firma → reemplazar → relanzar), sin cambiar el flujo de publicación actual de dos máquinas más allá de añadir la subida al repo nuevo.

**Dentro del alcance**
- `tauri-plugin-updater` + `tauri-plugin-process` (Rust y JS).
- Par de claves firmadoras y su reparto entre las dos máquinas.
- Diálogo de actualización compartido por los cuatro motores + entrada de menú.
- `release.sh`: doble compilación en macOS, artefactos del updater, fusión de `latest.json` y publicación en `Pi-Harness-Releases`.
- Verificación end-to-end en las dos máquinas.

**Fuera del alcance** (ver §7): Windows, actualización de `.deb` firmada, firma Developer ID/notarización (M4 de `plan-macos.md`), saltarse versiones, canales, actualizaciones delta.

---

## 2. Punto de partida (verificado el 2026-12-11)

- **La app no tiene updater**: no hay `tauri-plugin-updater` en `src-tauri/Cargo.toml`, ni `plugins.updater`/`createUpdaterArtifacts` en `tauri.conf.json`, ni código en `src/` que consulte GitHub. `plan-macos.md` lo listaba como fuera de alcance.
- **El repo principal publica releases** con `scripts/release.sh` (última: v0.3.5; flujo de dos máquinas: una crea con `--version`, la otra adjunta con `--attach`).
- **`Pelete89/Pi-Harness-Releases`**: público y **vacío** (sin commits → **hay que inicializarlo antes de la primera release**: GitHub no permite releases sin commits), sin GitHub Pages.
- Toolchain: `tauri` 2.12.5 (`Cargo.lock`), `@tauri-apps/cli` 2.12.4, `@tauri-apps/api` ^2.4.0. `gh` autenticado en las dos máquinas.
- `OptionsMenu` se monta solo en los shells de **Pi** (`src/App.tsx`) y **opencode** (`src/opencode/App.tsx`); `src/main.tsx` renderiza los cuatro motores → el diálogo va allí.
- Builds de macOS: `scripts/macos-build.sh` (universal, por defecto) y `scripts/macos-arm64-build.sh` (arm64 nativo). Los fetch (`macos-fetch-node.mjs`, `fetch-opencode.mjs`) con `--arch all` ya generan los binarios de los tres targets: **no hace falta cambiarlos**.

---

## 3. Cómo funciona el updater de Tauri (verificado en el código fuente)

Hechos verificados el 2026-12-11 leyendo el código de `tauri-cli` 2.12.4, `tauri-bundler` 2.11.0 y `tauri-plugin-updater` 2.5.0/2.14.1 (crates.io) y la documentación oficial:

1. **Flujo**: `check()` → GET al endpoint → `latest.json` → elige `platforms["{os}-{arch}"]` → compara semver (`nueva > actual`) → descarga la `url` → verifica la **firma minisign** contra la `pubkey` embebida → reemplaza la app → `relaunch()`.
2. **El CLI NO genera `latest.json`** (eso lo hace `tauri-action`, que no usamos): **lo genera/fusiona `release.sh`**. Lo que sí genera el CLI son los artefactos y sus `.sig`.
3. **Artefactos** (`tauri-bundler`, `bundle/updater_bundle.rs`):
   - macOS: `Pi Harness.app.tar.gz` + `.sig` en `target/<triple>/release/bundle/macos/`. **Los dos builds de Mac producen el mismo nombre** (en directorios de target distintos) → hay que **renombrarlos al subir** (D-A6).
   - Linux: `Pi Harness.AppImage.tar.gz` + `.sig` en `target/release/bundle/appimage/`.
   - El `.app` se llama solo `{productName}.app` (sin versión ni arquitectura); el `.dmg` sí lleva versión y arquitectura.
4. **Firma durante `tauri build`**: con `TAURI_SIGNING_PRIVATE_KEY` (ruta o contenido de la clave privada) y opcionalmente `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`. Los ficheros `.env` **no funcionan**: las variables deben estar en el entorno del proceso. La firma lleva un comentario de confianza `timestamp:…\tfile:…\tversion:…` (CLI ≥ 2.12; el 2.12.4 del proyecto ✓).
5. **Renombrar es seguro**: el verificador (`verify_signature`) solo comprueba la firma de los **bytes** del descargado (y, si se activa, la `version` del comentario); **no** compara el `file:` del comentario con el nombre bajo el que se descargó.
6. **`latest.json`** (JSON estático): claves obligatorias `version`, `platforms[target].url` y `platforms[target].signature`. `signature` es el **contenido** del `.sig` (base64), no una ruta. `url` se parsea como `Url` **absoluta** (el plugin no la une con el endpoint) → hay que escribir la URL completa.
7. **Claves de plataforma**: `json_target = {os}-{arch}` → `darwin-aarch64`, `darwin-x86_64`, `linux-x86_64`. Los plugins recientes (verificado en 2.14.1) buscan primero `{os}-{arch}-{installer}` (`darwin-…-app`, `linux-…-appimage`/`-deb`) y **caen a `{os}-{arch}`** → las claves simples funcionan en cualquier versión.
8. **Linux deb vs AppImage**: `bundle_type()` se determina en build por **parcheo del binario dentro de cada paquete** (el del `.deb` queda marcado DEB, el del `.AppImage` APP). Si una instalación `.deb` recibiera el artefacto de AppImage, `install_deb` lo rechaza (`is_deb` falla) → **error limpio, sin corrupción** del sistema.
9. **`requireSignedVersion`** (plugin ≥ 2.14, por defecto `false`): compara la `version` incrustada en la firma con la `version` del manifiesto; bloquea el emparejar una versión nueva con un artefacto antiguo firmado. Nuestro CLI incrusta la versión → **se puede activar** (D-A11).
10. **Compatibilidad**: `tauri-plugin-updater` 2.14.1 pide `tauri ≥ 2.12` → compatible con el 2.12.5 del proyecto.
11. **Permisos**: `updater:default` (check/download/install) y `process:allow-restart` (relaunch).
12. **Generación de claves**: `tauri signer generate --ci -w <ruta>` escribe la privada en `<ruta>` (modo 0600) y la pública en `<ruta>.pub`; `--ci` genera **sin contraseña y sin prompt**. Firmar un fichero suelto (futuro, para `.deb`): `tauri signer sign` existe en la CLI 2.12.4.

---

## 4. Decisiones técnicas

| ID | Decisión | Detalle |
|---|---|---|
| D-A1 | Endpoint | `https://github.com/Pelete89/Pi-Harness-Releases/releases/latest/download/latest.json`. Solo cuentan las releases **no** prerelease → **nunca publicar prereleases en ese repo**. |
| D-A2 | Clave | ed25519 **sin contraseña** (`--ci` al generar). Privada en `~/.tauri/pi-harness-updater.key` (0600) en **las dos máquinas**; pública en `plugins.updater.pubkey`. Nunca pasa por el repo, el chat ni el correo. |
| D-A3 | UX | Automático: **en cada arranque** (cambiado el 2026-12-11: el throttle de 24 h —`localStorage["pi-harness:updateCheckAt"]`— impedía que el popup apareciera tras un arranque reciente; ahora chequea siempre y el diálogo salta solo si hay versión nueva), silencioso ante errores, omitido en `import.meta.env.DEV` y fuera de Tauri. Manual: entrada en `⋮`. **Punto ámbar en el botón `⋮`** mientras hay actualización pendiente (recordatorio aunque el popup se cierre con «Más tarde»). Diálogo compartido montado en `main.tsx` (los cuatro motores). |
| D-A4 | Paquetes macOS | Dos `.dmg` por release (universal + aarch64): `release.sh` ejecuta `macos-build.sh` y después `macos-arm64-build.sh` (los fetch son idempotentes por `.stamp`, el orden no importa). |
| D-A5 | Mapeo macOS | `darwin-aarch64` → `pi-harness_<v>_aarch64.app.tar.gz` (nativo, descarga más pequeña); `darwin-x86_64` → `pi-harness_<v>_universal.app.tar.gz` (el binario universal corre en Intel; evita un tercer build). |
| D-A6 | Nombres de artefactos | Renombrar al subir a `pi-harness_<v>_{aarch64,universal,x86_64}.app.tar.gz` (+ su `.sig` homónimo): sin espacios → sin codificación de URLs; **la firma no depende del nombre** (§3.5). Los `.dmg`/`.deb`/`.AppImage` mantienen los nombres que genera Tauri. |
| D-A7 | `latest.json` | Lo genera/fusiona `release.sh`: `version` sin `v`, `pub_date` RFC 3339, `notes` = cuerpo de la release principal (fallback: texto fijo), `platforms` con **URLs absolutas** (`.../releases/latest/download/<nombre>`) y `signature` = contenido del `.sig`. Si la release ya existe en `RELEASES_REPO`, se descarga su `latest.json` y se **fusionan** las entradas de plataforma (la de la otra máquina se conserva). |
| D-A8 | Linux | `linux-x86_64` → artefacto AppImage. La instalación `.deb` falla limpiamente al instalar (§3.8): el diálogo lo indica y las notas de la release lo recuerdan. **Futuro**: `.deb` firmado con `tauri signer sign` bajo la clave `linux-x86_64-deb` (el plugin ≥ 2.5 ya sabe ejecutar `dpkg -i` con escalada de privilegios). |
| D-A9 | Repo de releases | Inicializar `Pi-Harness-Releases` con un README **antes** de la primera release (repo vacío: GitHub no permite releases sin commits). |
| D-A10 | Publicación | **Cambio de política el 2026-12-11 (decisión del usuario): el repo de releases es el único destino.** `release.sh` publica **todo** (instaladores + artefactos del updater + `latest.json`) en `Pi-Harness-Releases` con el mismo tag; el repo principal queda como **solo código fuente** (commit de versión + etiqueta + push; ya no crea releases). Las notas se generan con la API `generate-notes` del repo de código (**POST** sobre el rango de etiquetas; con GET da 404). `gh` si está autenticado; fallback `GITHUB_TOKEN`. |
| D-A11 | `requireSignedVersion: true` | Verificado: la CLI 2.12.4 incrusta `version:` en el comentario de la firma (§3.4). Comprobación de la primera `.sig` en A4.7; si no la llevara, se desactiva (fallback documentado en §6). |
| D-A12 | Dependencias | Rust: `tauri-plugin-updater = "2"` + `tauri-plugin-process = "2"`. npm: `@tauri-apps/plugin-updater` + `@tauri-apps/plugin-process`. Comportamiento verificado contra plugin 2.14.1 y CLI 2.12.4 (§3). |

---

## 5. Fases

### A0 — Pasos manuales únicos (usuario)

- [x] **A0.1** Generar el par de claves (en cualquiera de las dos máquinas) — **hecho el 2026-12-11 en el Mac**:
  ```bash
  npx tauri signer generate --ci -w ~/.tauri/pi-harness-updater.key
  ```
  Escribe `~/.tauri/pi-harness-updater.key` (privada, 0600) y `~/.tauri/pi-harness-updater.key.pub` (pública). `--ci` evita el prompt de contraseña (D-A2).
- [x] **A0.2** **Resuelto con rotación (2026-12-18)**: la máquina Linux **no** recibió la clave vieja — se **generó una nueva** en Linux (`~/.tauri/pi-harness-updater.key`, sin contraseña) y la `pubkey` de `tauri.conf.json` se actualizó (`c7cf4b8`); la v0.3.10 se firmó con ella y el updater la aceptó. **Pendiente: migrar ESTA clave al Mac** (sustituir key+.pub allí) o las releases desde macOS no serán reconocidas; las v0.3.6–v0.3.9 quedan firmadas con la clave vieja (las apps nuevas no las ofrecerán — sin efecto para uso propio).
- [x] **A0.3** Inicializar `Pi-Harness-Releases` con un README — **hecho el 2026-12-11** (commit `0d7d045`, rama `main`).
- [ ] **A0.4** Guardar una copia de seguridad de la clave privada fuera de las dos máquinas. **Perderla = no poder firmar actualizaciones futuras** (los usuarios tendrían que actualizar a mano). **Pendiente (usuario).**
- [x] **A0.5** Comprobar `gh` autenticado con acceso a `Pi-Harness-Releases` — **hecho en el Mac el 2026-12-11** (se usó para inicializar el repo). Pendiente comprobar en la máquina Linux (va con A0.2).

### A1 — Rust, configuración y permisos — **implementado el 2026-12-11**

- [x] **A1.1** `src-tauri/Cargo.toml`: `tauri-plugin-updater = "2"` + `tauri-plugin-process = "2"` (resueltos a 2.14.1 y 2.4.0; compatibles con `tauri` 2.12.5).
- [x] **A1.2** `src-tauri/src/lib.rs`: registrados junto a dialog/opener en el builder de `run()`.
- [x] **A1.3** `src-tauri/tauri.conf.json`: `bundle.createUpdaterArtifacts: true` + `plugins.updater` con la pública (verificada byte a byte contra el `.pub`), el endpoint y `requireSignedVersion: true`. La `pubkey` es el **contenido** del fichero `.pub`, no una ruta.
- [x] **A1.4** `src-tauri/capabilities/default.json`: `updater:default` + `process:allow-restart`.
- [x] **A1.5** `npm install @tauri-apps/plugin-updater @tauri-apps/plugin-process` (2.14.1 / 2.4.0; `npm audit` sigue en las 4 excepciones documentadas del core pineado, ninguna nova).
- [x] **A1.6** Limpio en el Mac: `cargo check` ✓, `cargo clippy --all-targets -- -D warnings` **0 warnings** ✓, `npx tsc --noEmit` ✓, `npm run build` ✓. (La máquina Linux repite esto en V17.)

### A2 — Frontend (compartido, cubre los cuatro motores) — **implementado el 2026-12-11**

- [x] **A2.1** `src/lib/updater.ts`: store de módulo (`useSyncExternalStore`), estados `idle | checking | available | uptodate | downloading | installing | error` + `open`; `autoCheck()` (originalmente con throttle 24 h en `localStorage["pi-harness:updateCheckAt"]`; **cambiado el 2026-12-11: chequeo en cada arranque, sin throttle**, fuera de DEV/Tauri), `checkNow()`, `installUpdate()` (`downloadAndInstall` con progreso → `relaunch()`); el recurso `Update` anterior se cierra al ser reemplazado. Los errores automáticos solo se loguean.
- [x] **A2.2** `src/components/UpdateDialog.tsx`: portal al estilo de `ConfirmDialog` (z-[85], Esc/clic fuera salvo mientras instala); modos disponible (versión actual → nueva + notas con scroll `overscroll-contain`), descarga (barra + MB), instalación, error (Reintentar) y «sin actualizaciones».
- [x] **A2.3** `src/components/OptionsMenu.tsx`: entrada «Buscar actualizaciones» (`RefreshCw`) antes de «Ajustes» + punto ámbar con `available` (leyendo el store, sin props nuevas).
- [x] **A2.4** `src/main.tsx`: `renderEngine()` monta el motor + `<UpdateDialog />` (los cuatro motores) y lanza `autoCheck()`.
- [x] **A2.5** Convenciones: español, `rem` en micro-textos, `overscroll-contain`, iconos de lucide.

### A3 — `scripts/release.sh` — **implementado el 2026-12-11**

- [x] **A3.1** `RELEASES_REPO` (sobreescribible por entorno), `UPDATER_KEY` y `STAGING=src-tauri/target/updater-staging`. La comprobación de «repo inicializado» se resolvió de otro modo: el repo ya tiene commits (A0.3) y el fallback de publicación avisa si algo falla.
- [x] **A3.2** La clave se exporta antes de compilar y si falta → `die` con referencia a A0.1. **Desviación**: además `macos-build.sh` y `linux-build.sh` la exportan automáticamente si existe en `~/.tauri` — hizo falta porque **`tauri build` falla sin `TAURI_SIGNING_PRIVATE_KEY` cuando el updater está configurado**, también en builds locales.
- [x] **A3.3** macOS: `macos-build.sh` + `macos-arm64-build.sh`; recoge los dos `.dmg` (glob `target/*/release/bundle/dmg/`) y los dos `*.app.tar.gz(.sig)` por target exacto (`aarch64-apple-darwin` y `universal-apple-darwin`).
- [x] **A3.4** Linux: `*.AppImage.tar.gz(.sig)` de `target/release/bundle/appimage/` (glob: la nomenclatura la pone linuxdeploy).
- [x] **A3.5** Staging renombrado (D-A6) a `pi-harness_<v>_{aarch64,universal,x86_64}.app.tar.gz` (+`.sig`).
- [x] **A3.6** `latest.json` compuesto con node inline: `version`, `pub_date` RFC 3339, `notes` (cuerpo de la release principal vía `gh release view`/API; fallback texto fijo) y `platforms` con URLs absolutas + `signature` = contenido del `.sig`. **Fusión probada de forma aislada con datos falsos**: conserva las plataformas del previo (simulando la otra máquina) y añade las propias; sin previo, solo propias.
- [x] **A3.7** Publicación en `RELEASES_REPO`: release existente → `gh release upload --clobber`; inexistente → **`gh api` POST con `target_commitish=main`** (desviación deliberada: `gh release create` resolvería el tag contra el repo local, y el tag no existe en el repo de actualizaciones). Fallback `GITHUB_TOKEN` con la API equivalente (descarga del `latest.json` previo por asset id).
- [x] **A3.8** `--dry-run` actualizado (verificado: muestra doble compilación, staging y repo de actualizaciones); `--no-publish` sale antes de ambas publicaciones; `api_release_url`/`api_upload` reutilizados en el fallback.
- [x] **A3.9** El recordatorio del `.AppImage` se añade a las notas de `latest.json` cuando la plataforma es Linux.

### A4 — Verificación end-to-end — **parcial (solo lo que no necesita release real)**

- [x] **A4.1** Release real con el `release.sh` nuevo: **v0.3.6 (Mac, 2026-12-11)** y **v0.3.10 (Linux, 2026-12-18)**. El artefacto del updater en Linux **es el AppImage firmado** (no un `.tar.gz` — bug del script, arreglado en `ab0ffef`; este branche nunca se había ejecutado). → **V17**
- [x] **A4.2** macOS: **PASÓ (2026-12-11, v0.3.6 → v0.3.7)** — chequeo, diálogo, firma minisign + `requireSignedVersion`, descarga, instalación y relanzio. → **V17**
- [x] **A4.3** Linux AppImage: **PASÓ (2026-12-18, v0.3.9 → v0.3.10)** — la AppImage instalada ofreció la 0.3.10 (publicada desde la propia máquina Linux), actualizó y relanzó. Falta solo la prueba del `.deb` (fallo limpio «no disponible»). → **V17**
- [ ] **A4.4** Antes de la primera release (endpoint 404): el chequeo automático es silencioso. Entrada manual: «ya tienes la última versión» / versión encontrada. → **V17**
- [ ] **A4.5** `tauri dev`: no hay chequeo automático (ni en Pi ni en opencode) — el código lleva la guarda `import.meta.env.DEV`. → **V17**
- [ ] **A4.6** (Opcional, seguridad) Corromper un artefacto en el repo de releases → la actualización debe fallar con error de firma y no instalar nada. → **V17**
- [x] **A4.7** Primera `.sig` inspeccionada el 2026-12-11 (build arm64 real, `--bundles app`): el comentario de confianza lleva `timestamp:…`, `file:Pi Harness.app.tar.gz` y **`version:0.3.5`** → D-A11 validada, `requireSignedVersion: true` es seguro. El tar.gz contiene `Pi Harness.app/…` en la raíz (9120 entradas). La exportación automática de la clave en los scripts de build funcionó (la firma se generó sola).

### A5 — Documentación — **hecha el 2026-12-11**

- [x] **A5.1** `AGENTS.md`: sección *ACTUALIZACIONES POR GITHUB RELEASES* + STRUCTURE (updater.ts, UpdateDialog.tsx, 32 componentes, 19 planes) + WHERE TO LOOK.
- [x] **A5.2** `docs/pendientes.md`: **F24** (función, marcada implementada) y **V17** (prueba end-to-end pendiente en las dos máquinas).
- [x] **A5.3** `README.md`: sección *Actualizaciones automáticas* + pasos 3 y 5 de *Releases*.
- [x] **A5.4** Este documento: tareas marcadas y desviaciones anotadas (A3.1, A3.2 y A3.7).

---

## 6. Riesgos y limitaciones

| Riesgo / limitación | Prob. | Impacto | Mitigación |
|---|---|---|---|
| `Pi-Harness-Releases` está vacío: GitHub no permite releases sin commits | Cierta | Alto | A0.3 (README inicial antes de la primera release). |
| Los dos builds de Mac generan `Pi Harness.app.tar.gz` con el mismo nombre | Cierta | Medio | Renombrar al subir (D-A6); verificado que la firma no depende del nombre (§3.5). |
| `.deb` no se auto-actualiza en v1 | Cierta | Baja | Fallo limpio (§3.8) + documentación; el `.AppImage` es el paquete de referencia para auto-actualizar. |
| Artefacto universal registrado como `darwin-x86_64` sin hardware Intel real para probarlo | Alta (no hay Mac Intel) | Baja | La firma cubre los bytes y el binario universal corre en Intel; fallback documentado: compilar `x86_64-apple-darwin` dedicado. |
| Clave privada sin contraseña en dos máquinas | — | Medio | Aceptado para uso propio (D-A2): fuera del repo, 0600, nunca por chat. Si se compromise: rotar la clave (requeriría una «bridge release» con la nueva `pubkey`). |
| `requireSignedVersion` con una CLI que no incruste la versión | Baja | Medio | Verificado en CLI 2.12.4 (§3.4) + comprobación en A4.7; fallback: `false`. |
| `latest.json` inconsistente entre las dos máquinas | Baja | Alto | Fusión descargando el existente (D-A7) + el flujo `--attach` ya exige el mismo tag en `origin/main`. |
| Límites de rate limit del endpoint | Muy baja | Baja | El updater solo lee ficheros estáticos (`releases/latest/download`), no la API de GitHub. |
| Tiempo de compilación duplicado en macOS | Cierta | Baja | Solo al publicar (dos targets por release). |
| Un refresco del plugin cambie el orden de búsqueda de claves | Baja | Baja | Las claves simples `{os}-{arch}` son el fallback garantizado (§3.7, verificado en 2.14.1); la verificación A4 lo cubre. |

---

## 7. Fuera de alcance

- **Windows**: la app no lo apunta.
- **Actualización de `.deb` firmada**: futuro (D-A8); la CLI ya tiene `tauri signer sign` y el plugin sabe ejecutar `dpkg -i`.
- **Firma Developer ID y notarización**: M4 de `plan-macos.md`, diferida.
- **Saltarse una versión**, canales de actualización (beta/estable), rollout gradual y actualizaciones delta.
- **Relanzar sin confirmación**: el diálogo siempre pregunta.
- **Entrada manual en los shells llama/mlx**: no tienen menú `⋮`; el diálogo compartido (montado en `main.tsx`) los cubre para el chequeo automático.

---

## 8. Preguntas resueltas (historial 2026-12-11)

1. **¿Endpoint?** Releases de `Pi-Harness-Releases` (descartado GitHub Pages: más configuración sin ventaja).
2. **¿Clave con contraseña?** No (uso propio; simplifica `release.sh`).
3. **¿Cuándo chequear?** Automático al arrancar + entrada manual en `⋮`.
4. **¿Versiones de macOS?** Dos (universal + Apple Silicon nativo); para el updater, Intel usa el artefacto universal (sin tercer build).

---

## 9. Estado global

| Fase | Estado |
|---|---|
| A0 | Hecha A0.1/A0.3/A0.5 (Mac); **pendientes A0.2 y A0.4 (usuario)** |
| A1 | Implementada y verificada en el Mac (2026-12-11) |
| A2 | Implementada (2026-12-11) |
| A3 | Implementada; `--dry-run` y la fusión de `latest.json` probados; el build real generó artefactos firmados con `version:` en la firma |
| A4 | Parcial: A4.7 hecho; el resto necesita una release real (**V17**) |
| A5 | Hecha (2026-12-11) |

**Próximo paso:** A0.2 (copiar la clave privada a la máquina Linux) y A0.4 (copia de seguridad). Después, la primera release real con el flujo nuevo — en macOS basta `scripts/release.sh --version 0.3.6` (compila los dos targets y publica en ambos repos); en Linux `git pull && scripts/release.sh --attach` — y cerrar **V17** (actualización end-to-end en las dos máquinas).


