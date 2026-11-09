#!/usr/bin/env bash
# Build de macOS (M3.6): PATH fijo, Node oficial empaquetado y `tauri build`.
#
# Uso:
#   scripts/macos-build.sh                 → universal (arm64 + x86_64), por defecto
#   scripts/macos-build.sh --arm64         → nativo Apple Silicon (aarch64-apple-darwin)
#   scripts/macos-build.sh --universal     → universal (explícito)
#   TARGET=aarch64-apple-darwin scripts/macos-build.sh   (equivalente a --arm64)
#   scripts/macos-build.sh --bundles app   → argumentos extra para `tauri build`
#
# El modo nativo (--arm64) no descarga ni fusiona la slice x86_64: el .app y el
# .dmg pesan la mitad y no hace falta Rosetta ni el target x86_64 de Rust.
# El binario de opencode va SIEMPRE dentro (ver `bundle.externalBin`).
set -euo pipefail
cd "$(dirname "$0")/.."

# PATH explícito: no depende del shell desde el que se lance el script.
export PATH="$HOME/.cargo/bin:/opt/homebrew/opt/rustup/bin:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin:${PATH:-}"

# --- modo de compilación ----------------------------------------------------
# `WANT` = arm64 | x64 | universal. Sale de las banderas o de `TARGET`.
WANT=""
EXTRA=()
for arg in "$@"; do
  case "$arg" in
    --arm64|--aarch64) WANT=arm64 ;;
    --x64)             WANT=x64 ;;
    --universal)       WANT=universal ;;
    --opencode)        ;;   # compatibilidad: ya no hace nada (va siempre dentro)
    *)                 EXTRA+=("$arg") ;;
  esac
done

if [ -n "$WANT" ] && [ -n "${TARGET:-}" ]; then
  case "$WANT:$TARGET" in
    arm64:aarch64-apple-darwin|universal:universal-apple-darwin) ;;
    x64:x86_64-apple-darwin) ;;
    *) echo "[build] TARGET=$TARGET no coincide con la bandera de arquitectura" >&2; exit 1 ;;
  esac
fi

if [ -z "$WANT" ]; then
  case "${TARGET:-}" in
    "")                      WANT=universal ;;
    aarch64-apple-darwin)    WANT=arm64 ;;
    x86_64-apple-darwin)     WANT=x64 ;;
    universal-apple-darwin)  WANT=universal ;;
    *) echo "[build] target no soportado: ${TARGET} (macOS: universal, aarch64 o x86_64)" >&2; exit 1 ;;
  esac
fi

case "$WANT" in
  arm64)
    TARGET=aarch64-apple-darwin
    FETCH_ARCH=arm64
    LABEL="nativo Apple Silicon (aarch64)"
    ;;
  x64)
    TARGET=x86_64-apple-darwin
    FETCH_ARCH=x64
    LABEL="nativo Intel (x86_64, se puede probar con Rosetta)"
    ;;
  *)
    TARGET=universal-apple-darwin
    FETCH_ARCH=all
    LABEL="universal (arm64 + x86_64)"
    ;;
esac

if [ ${#EXTRA[@]} -gt 0 ]; then set -- "${EXTRA[@]}"; else set --; fi

command -v cargo >/dev/null || { echo "[build] cargo no encontrado"; exit 1; }
command -v node >/dev/null || { echo "[build] node no encontrado"; exit 1; }

echo "[build] Node oficial empaquetado (src-tauri/binaries/, ${LABEL})"
node scripts/macos-fetch-node.mjs --arch "${FETCH_ARCH}"

echo "[build] binario de opencode (src-tauri/binaries/, ${LABEL})"
node scripts/fetch-opencode.mjs --arch "${FETCH_ARCH}"

echo "[build] tauri build --target ${TARGET}"
npm run tauri-build -- --target "${TARGET}" "$@"
