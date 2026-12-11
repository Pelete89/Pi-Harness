#!/usr/bin/env bash
# Build de Linux/Ubuntu: PATH fijo, shim de `cp` de GNU y `tauri build`.
# Uso: scripts/linux-build.sh                    → .deb + .AppImage (targets de tauri.conf.json)
#      scripts/linux-build.sh --bundles deb      → solo .deb (argumentos para `tauri build`)
#      (el binario de opencode va SIEMPRE dentro en esta rama: ver tauri.conf.json)
set -euo pipefail
cd "$(dirname "$0")/.."

# `--opencode` se acepta por compatibilidad pero ya no hace nada: el binario del
# segundo motor está en `bundle.externalBin` de `tauri.conf.json`.
ARGS=()
for arg in "$@"; do
  if [ "$arg" != "--opencode" ]; then ARGS+=("$arg"); fi
done
if [ ${#ARGS[@]} -gt 0 ]; then set -- "${ARGS[@]}"; else set --; fi

# PATH explícito: en shells no interactivas cargo (rustup) no está en PATH.
export PATH="$HOME/.cargo/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:${PATH:-}"

# Clave firmadora del updater (docs/plan-actualizaciones.md): `tauri build` la
# exige si `plugins.updater` está configurado. Si no se ha exportado a mano, se
# usa la clave por defecto de ~/.tauri; la contraseña vacía evita el prompt.
if [ -z "${TAURI_SIGNING_PRIVATE_KEY:-}" ] && [ -f "$HOME/.tauri/pi-harness-updater.key" ]; then
  export TAURI_SIGNING_PRIVATE_KEY="$HOME/.tauri/pi-harness-updater.key"
fi
export TAURI_SIGNING_PRIVATE_KEY_PASSWORD="${TAURI_SIGNING_PRIVATE_KEY_PASSWORD:-}"

command -v cargo >/dev/null || { echo "[build] cargo no encontrado (¿rustup?)"; exit 1; }
command -v node  >/dev/null || { echo "[build] node no encontrado"; exit 1; }

# AppImage necesita un `cp` de GNU: el bundle lo usa vía linuxdeploy con
# `cp --parents --target-directory`, que en el `cp` de uutils está roto.
if cp --version 2>/dev/null | head -1 | grep -qi uutils; then
  SHIM="$HOME/.local/lib/coreutils-gnu-shim/bin"
  if [ -x "$SHIM/cp" ]; then
    export PATH="$SHIM:$PATH"
    echo "[build] Usando el cp de GNU de $SHIM"
  elif [ -x /usr/bin/gnucp ]; then
    mkdir -p "$SHIM" && ln -sf /usr/bin/gnucp "$SHIM/cp"
    export PATH="$SHIM:$PATH"
    echo "[build] Creado el shim de cp en $SHIM"
  else
    echo "[build] Aviso: cp es el de uutils y no hay gnucp; el AppImage puede fallar" >&2
  fi
fi

# Node empaquetado: genera src-tauri/binaries/ (idempotente; solo descarga si
# falta o cambió el sello). Sin esto, el .deb/.AppImage no llevan Node y dependen
# del sistema, que en Ubuntu 22.04/24.04/24.10 es < 22.19 (Pi lo rechaza).
echo "[build] preparando Node empaquetado"
npm run build-node

echo "[build] preparando binario de opencode (sidecar del segundo motor)"
node scripts/fetch-opencode.mjs

# Base de llama.cpp: va DENTRO del paquete (solo el loader + CPU). Los plugins de
# backend (Vulkan/ROCm) NO se empaquetan: se descargan al data dir desde la app.
echo "[build] preparando base de llama.cpp para el tercer motor"
node scripts/fetch-llama-cpp.mjs --backend base

echo "[build] tauri build $*"
npm run tauri-build -- "$@"
