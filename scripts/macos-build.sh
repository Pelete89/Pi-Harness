#!/usr/bin/env bash
# Build de macOS (M3.6): PATH fijo, Node oficial empaquetado y `tauri build`.
# Uso: scripts/macos-build.sh              → universal (arm64 + x86_64), por defecto
#      TARGET=aarch64-apple-darwin scripts/macos-build.sh   → solo arm64
set -euo pipefail
cd "$(dirname "$0")/.."

# PATH explícito: no depende del shell desde el que se lance el script.
export PATH="$HOME/.cargo/bin:/opt/homebrew/opt/rustup/bin:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin:${PATH:-}"
TARGET="${TARGET:-universal-apple-darwin}"

command -v cargo >/dev/null || { echo "[build] cargo no encontrado"; exit 1; }
command -v node >/dev/null || { echo "[build] node no encontrado"; exit 1; }

echo "[build] Node oficial empaquetado (src-tauri/binaries/)"
node scripts/macos-fetch-node.mjs

echo "[build] tauri build --target ${TARGET}"
npm run tauri-build -- --target "${TARGET}"
