#!/usr/bin/env bash
# Build **nativo de Apple Silicon**: solo arm64 (aarch64-apple-darwin).
#
# Atajo de `scripts/macos-build.sh --arm64`: no descarga ni fusiona la slice
# x86_64, así que el .app y el .dmg pesan la mitad y no hace falta Rosetta ni
# el target x86_64 de Rust instalado. El paquete se llama
# `Pi Harness_<versión>_aarch64.dmg`.
#
# Uso: scripts/macos-arm64-build.sh [argumentos para `tauri build`]
#      (p. ej. --bundles app para saltarse el .dmg)
#
# Para la release (que se publica universal) sigue usando `scripts/macos-build.sh`
# o `scripts/release.sh`; este script es para compilar/probar en local.
set -euo pipefail
exec bash "$(dirname "$0")/macos-build.sh" --arm64 "$@"
