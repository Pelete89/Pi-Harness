#!/usr/bin/env bash
# Compila y publica una release de Pi Harness en la plataforma actual.
#
#   macOS  → .app + .dmg (universal por defecto)
#   Linux  → .deb + .AppImage
#
# Uso:
#   scripts/release.sh                    # pregunta la versión y confirma
#   scripts/release.sh --version 0.2.0    # sin preguntar
#   scripts/release.sh --no-publish       # compila y etiqueta, sin subir la release
#   scripts/release.sh --dry-run          # solo muestra qué haría
#
# Publicación: usa `gh` si está autenticado; si no, la API de GitHub con
# GITHUB_TOKEN (scope `repo`, o Contents: write si el token es fine-grained).
#
# Requisitos: rama `main` limpia y al día. La versión se escribe en
# src-tauri/tauri.conf.json (es la que nombra los paquetes) y en package.json.

set -euo pipefail
cd "$(dirname "$0")/.."

CONF=src-tauri/tauri.conf.json
PKG=package.json

VERSION=""
PUBLISH=1
DRY_RUN=0
ASSUME_YES=0

die() { printf '\n[release] ERROR: %s\n' "$*" >&2; exit 1; }
say() { printf '\n[release] %s\n' "$*"; }

usage() {
  sed -n '2,20p' "$0" | sed 's/^# \{0,1\}//'
}

while [ $# -gt 0 ]; do
  case "$1" in
    --version)   VERSION="${2:-}"; [ -n "$VERSION" ] || die "--version necesita un valor"; shift 2 ;;
    --no-publish) PUBLISH=0; shift ;;
    --dry-run)   DRY_RUN=1; shift ;;
    -y|--yes)    ASSUME_YES=1; shift ;;
    -h|--help)   usage; exit 0 ;;
    *)           die "opción desconocida: $1 (usa --help)" ;;
  esac
done

# --- plataforma -------------------------------------------------------------
case "$(uname -s)" in
  Darwin) PLATFORM=macos ;;
  Linux)  PLATFORM=linux ;;
  *)      die "plataforma no soportada: $(uname -s)" ;;
esac

# --- repositorio y estado de git -------------------------------------------
command -v git >/dev/null || die "falta git"
command -v node >/dev/null || die "falta node"

REMOTE_URL=$(git remote get-url origin 2>/dev/null) || die "no hay remoto 'origin'"
case "$REMOTE_URL" in
  git@github.com:*)   SLUG=${REMOTE_URL#git@github.com:} ;;
  https://github.com/*) SLUG=${REMOTE_URL#https://github.com/} ;;
  *) die "el remoto no parece de GitHub: $REMOTE_URL" ;;
esac
REPO=${SLUG%.git}

if [ -n "$(git status --porcelain)" ]; then
  if [ "$DRY_RUN" -eq 1 ]; then
    say "Aviso: hay cambios sin commitear (una ejecución real se abortaría aquí)"
  else
    die "hay cambios sin commitear; haz commit o stash antes de publicar"
  fi
fi

BRANCH=$(git branch --show-current)
if [ "$BRANCH" != "main" ]; then
  if [ "$DRY_RUN" -eq 1 ]; then
    say "Aviso: rama '$BRANCH' (una ejecución real exige 'main')"
  else
    die "estás en '$BRANCH'; las releases se publican desde 'main'"
  fi
fi

# --- versión ----------------------------------------------------------------
CURRENT=$(node -p "require('./$CONF').version")
SUGGEST=$(node -e "const [a,b,c]='$CURRENT'.split('.').map(Number); console.log([a,b,c+1].join('.'))")

if [ -z "$VERSION" ]; then
  printf '[release] Versión actual: %s\n' "$CURRENT"
  printf '[release] Versión de los paquetes [%s]: ' "$SUGGEST"
  read -r VERSION
  VERSION=${VERSION:-$SUGGEST}
fi

case "$VERSION" in
  v*) VERSION=${VERSION#v} ;;
esac
[[ "$VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || die "versión no válida: '$VERSION' (formato X.Y.Z)"
TAG="v$VERSION"

git rev-parse -q --verify "refs/tags/$TAG" >/dev/null && die "la etiqueta $TAG ya existe en local"
if git ls-remote --exit-code --tags origin "$TAG" >/dev/null 2>&1; then
  die "la etiqueta $TAG ya existe en el remoto"
fi

say "Plataforma: $PLATFORM | repositorio: $REPO | versión: $VERSION (etiqueta $TAG)"
[ "$VERSION" = "$CURRENT" ] && say "Aviso: la versión no cambia respecto a $CURRENT"

if [ "$DRY_RUN" -eq 1 ]; then
  say "Simulación (no se modifica nada):"
  printf '  - escribir %s en %s, %s y package-lock.json\n' "$VERSION" "$CONF" "$PKG"
  if [ "$PLATFORM" = macos ]; then
    printf '  - node scripts/macos-fetch-node.mjs && bash scripts/macos-build.sh\n'
    printf '  - publicar: .app/…/dmg/*.dmg\n'
  else
    printf '  - npm run tauri-build\n'
    printf '  - publicar: …/deb/*.deb y …/appimage/*.AppImage\n'
  fi
  printf '  - commit "release: %s" + push + tag %s\n' "$TAG" "$TAG"
  if [ "$PUBLISH" -eq 1 ]; then
    if command -v gh >/dev/null 2>&1 && gh auth status >/dev/null 2>&1; then
      printf '  - gh release create %s <paquetes>\n' "$TAG"
    elif [ -n "${GITHUB_TOKEN:-}" ]; then
      printf '  - API de GitHub con GITHUB_TOKEN en %s\n' "$REPO"
    else
      printf '  - SIN medio de publicación: instala `gh` y autentícalo, o exporta GITHUB_TOKEN\n'
    fi
  else
    printf '  - --no-publish: no se crea la release\n'
  fi
  exit 0
fi

if [ "$ASSUME_YES" -eq 0 ]; then
  printf '[release] ¿Compilar %s y publicar la release %s? [s/N] ' "$VERSION" "$TAG"
  read -r REPLY
  case "$REPLY" in s|S|si|sí|y|Y|yes) ;; *) die "cancelado por el usuario" ;; esac
fi

# --- escritura de la versión ------------------------------------------------
node -e '
const fs = require("fs");
const version = process.argv[1];
for (const file of process.argv.slice(2)) {
  if (!fs.existsSync(file)) continue;
  const json = JSON.parse(fs.readFileSync(file, "utf8"));
  json.version = version;
  // package-lock.json guarda la versión del proyecto en dos sitios.
  if (json.packages && json.packages[""]) json.packages[""].version = version;
  fs.writeFileSync(file, JSON.stringify(json, null, 2) + "\n");
}
' "$VERSION" "$CONF" "$PKG" package-lock.json
say "Versión $VERSION escrita en $CONF, $PKG y package-lock.json"

# --- compilación ------------------------------------------------------------
MARKER=$(mktemp)
say "Compilando $PLATFORM…"
if [ "$PLATFORM" = macos ]; then
  node scripts/macos-fetch-node.mjs
  bash scripts/macos-build.sh
else
  # AppImage necesita un `cp` de GNU; Ubuntu 26.10 trae el de uutils, que está roto.
  if cp --version 2>/dev/null | grep -qi uutils; then
    SHIM="$HOME/.local/lib/coreutils-gnu-shim/bin"
    if [ -x "$SHIM/cp" ]; then
      export PATH="$SHIM:$PATH"
      say "Usando el cp de GNU de $SHIM"
    elif [ -x /usr/bin/gnucp ]; then
      mkdir -p "$SHIM" && ln -sf /usr/bin/gnucp "$SHIM/cp"
      export PATH="$SHIM:$PATH"
      say "Creado el shim de cp en $SHIM"
    else
      printf '[release] Aviso: `cp` es el de uutils y no hay gnucp; el AppImage puede fallar\n'
    fi
  fi
  npm run tauri-build
fi

# --- paquetes generados -----------------------------------------------------
shopt -s nullglob
FILES=()
if [ "$PLATFORM" = macos ]; then
  for f in src-tauri/target/*/release/bundle/dmg/*.dmg; do FILES+=("$f"); done
else
  for f in src-tauri/target/release/bundle/deb/*.deb \
           src-tauri/target/release/bundle/appimage/*.AppImage; do FILES+=("$f"); done
fi
[ ${#FILES[@]} -gt 0 ] || die "la compilación no generó ningún paquete"

say "Paquetes generados:"
for f in "${FILES[@]}"; do
  # Solo los recién creados (por si quedaban bundles de versiones anteriores).
  if [ "$f" -nt "$MARKER" ]; then
    printf '  %s (%s)\n' "$f" "$(du -h "$f" | cut -f1)"
  else
    printf '  [antiguo, no se sube] %s\n' "$f"
  fi
done
FRESH=()
for f in "${FILES[@]}"; do [ "$f" -nt "$MARKER" ] && FRESH+=("$f"); done
[ ${#FRESH[@]} -gt 0 ] || die "no hay paquetes nuevos que publicar"
rm -f "$MARKER"

# --- commit, etiqueta y push ------------------------------------------------
git add "$CONF" "$PKG" package-lock.json
git commit -q -m "release: $TAG"
git tag -a "$TAG" -m "Pi Harness $TAG"
say "Commit y etiqueta $TAG creados; subiendo…"
git push -q origin "$BRANCH"
git push -q origin "$TAG"

if [ "$PUBLISH" -eq 0 ]; then
  say "Hecho. La etiqueta $TAG está en el remoto; la release no se ha creado (--no-publish)."
  printf 'Publica a mano con:\n  gh release create %s %s\n' "$TAG" "${FRESH[*]}"
  exit 0
fi

# --- publicación ------------------------------------------------------------
if command -v gh >/dev/null 2>&1 && gh auth status >/dev/null 2>&1; then
  say "Creando la release con gh…"
  gh release create "$TAG" "${FRESH[@]}" \
    --title "Pi Harness $TAG" \
    --generate-notes
elif [ -n "${GITHUB_TOKEN:-}" ]; then
  say "Creando la release con la API de GitHub…"
  RELEASE=$(curl -sS -X POST \
    -H "Authorization: Bearer $GITHUB_TOKEN" \
    -H "Accept: application/vnd.github+json" \
    "https://api.github.com/repos/$REPO/releases" \
    -d "{\"tag_name\":\"$TAG\",\"name\":\"Pi Harness $TAG\",\"generate_release_notes\":true}")

  UPLOAD=$(printf '%s' "$RELEASE" | node -e '
    let s = ""; process.stdin.on("data", (d) => (s += d)).on("end", () => {
      const j = JSON.parse(s);
      if (!j.upload_url) { console.error(j.message || "respuesta inesperada"); process.exit(1); }
      console.log(j.upload_url.replace(/\{.*\}$/, ""));
    });') || die "no se pudo crear la release (¿token sin permiso Contents?)"

  for f in "${FRESH[@]}"; do
    name=$(basename "$f")
    say "Subiendo $name…"
    curl -sS -X POST \
      -H "Authorization: Bearer $GITHUB_TOKEN" \
      -H "Content-Type: application/octet-stream" \
      --data-binary @"$f" \
      "$UPLOAD?name=$(printf '%s' "$name" | sed 's/ /%20/g')" >/dev/null
  done
else
  say "Los paquetes y la etiqueta están subidos, pero no hay medio para crear la release."
  printf 'Instala y autentica `gh` (brew install gh && gh auth login) o exporta GITHUB_TOKEN.\n'
  printf 'Después:\n  gh release create %s %s\n' "$TAG" "${FRESH[*]}"
  exit 1
fi

say "Release $TAG publicada: https://github.com/$REPO/releases/tag/$TAG"
