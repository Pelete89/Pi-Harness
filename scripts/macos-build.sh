#!/usr/bin/env bash
# Build de macOS (M3.6): PATH fijo, Node oficial empaquetado y `tauri build`.
# Uso: scripts/macos-build.sh              → universal (arm64 + x86_64), por defecto
#      TARGET=aarch64-apple-darwin scripts/macos-build.sh   → solo arm64
#      scripts/macos-build.sh --opencode   → incluye el binario de opencode (rama `opencode`)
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

# PATH explícito: no depende del shell desde el que se lance el script.
export PATH="$HOME/.cargo/bin:/opt/homebrew/opt/rustup/bin:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin:${PATH:-}"
TARGET="${TARGET:-universal-apple-darwin}"

command -v cargo >/dev/null || { echo "[build] cargo no encontrado"; exit 1; }
command -v node >/dev/null || { echo "[build] node no encontrado"; exit 1; }

echo "[build] Node oficial empaquetado (src-tauri/binaries/)"
node scripts/macos-fetch-node.mjs

if [ "$OPENCODE" = "1" ]; then
  echo "[build] binario de opencode (src-tauri/binaries/)"
  node scripts/fetch-opencode.mjs
fi

echo "[build] tauri build --target ${TARGET}"
if [ "$OPENCODE" = "1" ]; then
  npm run tauri-build -- --target "${TARGET}" "$@" --config src-tauri/tauri.opencode.conf.json
else
  npm run tauri-build -- --target "${TARGET}" "$@"
fi
