#!/usr/bin/env bash
# Build de Linux/Ubuntu: PATH fijo, shim de `cp` de GNU y `tauri build`.
# Uso: scripts/linux-build.sh                    → .deb + .AppImage (targets de tauri.conf.json)
#      scripts/linux-build.sh --bundles deb      → solo .deb (argumentos para `tauri build`)
#      scripts/linux-build.sh --opencode         → incluye el binario de opencode (rama `opencode`)
set -euo pipefail
cd "$(dirname "$0")/.."

# `--opencode` es nuestro (no de tauri build): empaqueta también el binario del
# segundo motor. Se traduce a un `--config` con el merge patch de la rama.
OPENCODE=0
ARGS=()
for arg in "$@"; do
  if [ "$arg" = "--opencode" ]; then OPENCODE=1; else ARGS+=("$arg"); fi
done
if [ ${#ARGS[@]} -gt 0 ]; then set -- "${ARGS[@]}"; else set --; fi

# PATH explícito: en shells no interactivas cargo (rustup) no está en PATH.
export PATH="$HOME/.cargo/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:${PATH:-}"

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

if [ "$OPENCODE" = "1" ]; then
  echo "[build] preparando binario de opencode"
  node scripts/fetch-opencode.mjs
fi

echo "[build] tauri build $*"
if [ "$OPENCODE" = "1" ]; then
  npm run tauri-build -- "$@" --config src-tauri/tauri.opencode.conf.json
else
  npm run tauri-build -- "$@"
fi
