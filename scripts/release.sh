#!/usr/bin/env bash
# Compila y publica Pi Harness en la plataforma actual.
#
#   macOS  → .app + .dmg (universal por defecto)
#   Linux  → .deb + .AppImage
#
# Una release es única y lleva los paquetes de las dos plataformas. Por eso:
#   1) en la primera máquina:  scripts/release.sh --version 0.0.1
#      (pregunta/valida la versión, compila, commitea, etiqueta y crea la release)
#   2) en la otra:             git pull && scripts/release.sh --attach
#      (compila y sube sus paquetes a la release ya creada)
#
# Uso:
#   scripts/release.sh                    # pregunta la versión y confirma
#   scripts/release.sh --version 0.2.0    # sin preguntar
#   scripts/release.sh --attach           # añade paquetes a la release actual
#   scripts/release.sh --no-publish       # compila y etiqueta, sin crear la release
#   scripts/release.sh --dry-run          # solo muestra qué haría
#
# Publicación: usa `gh` si está autenticado; si no, la API de GitHub con
# GITHUB_TOKEN (scope `repo`, o Contents: write si el token es fine-grained).
#
# La versión se escribe en src-tauri/tauri.conf.json (es la que nombra los
# paquetes), package.json y package-lock.json.

set -euo pipefail
cd "$(dirname "$0")/.."

CONF=src-tauri/tauri.conf.json
PKG=package.json
LOCK=package-lock.json
CARGO=src-tauri/Cargo.toml
CARGO_LOCK=src-tauri/Cargo.lock

VERSION=""
PUBLISH=1
DRY_RUN=0
ASSUME_YES=0
ATTACH=0

die() { printf '\n[release] ERROR: %s\n' "$*" >&2; exit 1; }
say() { printf '\n[release] %s\n' "$*"; }
usage() { sed -n '2,25p' "$0" | sed 's/^# \{0,1\}//'; }

while [ $# -gt 0 ]; do
  case "$1" in
    --version)    VERSION="${2:-}"; [ -n "$VERSION" ] || die "--version necesita un valor"; shift 2 ;;
    --attach)     ATTACH=1; shift ;;
    --no-publish) PUBLISH=0; shift ;;
    --dry-run)    DRY_RUN=1; shift ;;
    -y|--yes)     ASSUME_YES=1; shift ;;
    -h|--help)    usage; exit 0 ;;
    *)            die "opción desconocida: $1 (usa --help)" ;;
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
  git@github.com:*)     SLUG=${REMOTE_URL#git@github.com:} ;;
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

CURRENT=$(node -p "require('./$CONF').version")

# --- versión / etiqueta -----------------------------------------------------
if [ "$ATTACH" -eq 1 ]; then
  [ -z "$VERSION" ] || die "--attach usa la versión del repo; no pases --version"
  VERSION=$CURRENT
  TAG="v$VERSION"
  say "Adjuntando paquetes a la release existente $TAG"
  git fetch -q origin || die "no se pudo consultar el remoto"
  if [ "$(git rev-parse HEAD)" != "$(git rev-parse "origin/$BRANCH")" ]; then
    die "el repo no está al día con origin/$BRANCH; haz 'git pull' primero"
  fi
  if ! git ls-remote --exit-code --tags origin "$TAG" >/dev/null 2>&1; then
    die "la etiqueta $TAG no existe en el remoto; ejecuta antes la release en la otra máquina"
  fi
else
  SUGGEST=$(node -e "const [a,b,c]='$CURRENT'.split('.').map(Number); console.log([a,b,c+1].join('.'))")
  if [ -z "$VERSION" ]; then
    printf '[release] Versión actual: %s\n' "$CURRENT"
    printf '[release] Versión de los paquetes [%s]: ' "$SUGGEST"
    read -r VERSION
    VERSION=${VERSION:-$SUGGEST}
  fi
  case "$VERSION" in v*) VERSION=${VERSION#v} ;; esac
  [[ "$VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || die "versión no válida: '$VERSION' (formato X.Y.Z)"
  TAG="v$VERSION"

  git rev-parse -q --verify "refs/tags/$TAG" >/dev/null && die "la etiqueta $TAG ya existe en local"
  if git ls-remote --exit-code --tags origin "$TAG" >/dev/null 2>&1; then
    die "la etiqueta $TAG ya existe en el remoto (¿querías --attach?)"
  fi
fi

say "Plataforma: $PLATFORM | repositorio: $REPO | versión: $VERSION (etiqueta $TAG)"

# --- utilidades de publicación ---------------------------------------------
gh_ready() { command -v gh >/dev/null 2>&1 && gh auth status >/dev/null 2>&1; }

api_release_url() {   # imprime la URL de subida de la release $TAG
  curl -sS \
    -H "Authorization: Bearer $GITHUB_TOKEN" \
    -H "Accept: application/vnd.github+json" \
    "https://api.github.com/repos/$REPO/releases/tags/$TAG" |
    node -e '
      let s = ""; process.stdin.on("data", (d) => (s += d)).on("end", () => {
        const j = JSON.parse(s);
        if (!j.upload_url) { console.error(j.message || "release no encontrada"); process.exit(1); }
        console.log(j.upload_url.replace(/\{.*\}$/, ""));
      });'
}

api_upload() {        # api_upload <upload_url> <fichero>...
  local url=$1; shift
  local f name
  for f in "$@"; do
    name=$(basename "$f" | sed 's/ /%20/g')
    say "Subiendo ${f}…"
    curl -sS -X POST \
      -H "Authorization: Bearer $GITHUB_TOKEN" \
      -H "Content-Type: application/octet-stream" \
      --data-binary @"$f" "$url?name=$name" >/dev/null
  done
}

sin_medio() {
  say "Los paquetes están compilados, pero no hay medio para publicarlos."
  printf 'Instala y autentica `gh` (brew install gh / apt install gh, luego gh auth login)\n'
  printf 'o exporta GITHUB_TOKEN con permiso sobre el contenido del repo.\n'
}

# --- simulación -------------------------------------------------------------
if [ "$DRY_RUN" -eq 1 ]; then
  say "Simulación (no se modifica nada):"
  if [ "$PLATFORM" = macos ]; then
    printf '  - node scripts/macos-fetch-node.mjs && bash scripts/macos-build.sh\n'
    printf '  - paquetes: …/dmg/*.dmg\n'
  else
    printf '  - npm run tauri-build\n'
    printf '  - paquetes: …/deb/*.deb y …/appimage/*.AppImage\n'
  fi
  if [ "$ATTACH" -eq 1 ]; then
    printf '  - adjuntar a la release existente %s\n' "$TAG"
  else
    printf '  - escribir %s en %s, %s, %s y %s\n' "$VERSION" "$CONF" "$PKG" "$LOCK" "$CARGO"
    printf '  - commit "release: %s" + push + etiqueta %s\n' "$TAG" "$TAG"
    [ "$PUBLISH" -eq 1 ] || printf '  - --no-publish: no se crea la release\n'
  fi
  if gh_ready; then
    printf '  - publicar con gh\n'
  elif [ -n "${GITHUB_TOKEN:-}" ]; then
    printf '  - publicar con la API de GitHub\n'
  else
    printf '  - SIN medio de publicación (gh sin autenticar y sin GITHUB_TOKEN)\n'
  fi
  exit 0
fi

if [ "$ASSUME_YES" -eq 0 ]; then
  printf '[release] ¿Compilar %s en %s y %s? [s/N] ' "$VERSION" "$PLATFORM" \
    "$([ "$ATTACH" -eq 1 ] && echo 'adjuntar los paquetes' || echo 'publicar la release')"
  read -r REPLY
  case "$REPLY" in s|S|si|sí|y|Y|yes) ;; *) die "cancelado por el usuario" ;; esac
fi

# --- versión ----------------------------------------------------------------
if [ "$ATTACH" -eq 0 ]; then
  node -e '
  const fs = require("fs");
  const version = process.argv[1];
  const jsons = process.argv.slice(2, 5);
  const cargo = process.argv[5];

  for (const file of jsons) {
    if (!fs.existsSync(file)) continue;
    const json = JSON.parse(fs.readFileSync(file, "utf8"));
    json.version = version;
    // package-lock.json guarda la versión del proyecto en dos sitios.
    if (json.packages && json.packages[""]) json.packages[""].version = version;
    fs.writeFileSync(file, JSON.stringify(json, null, 2) + "\n");
  }

  // Cargo.toml: solo la línea `version` dentro de [package], no las de dependencias.
  if (cargo && fs.existsSync(cargo)) {
    const lines = fs.readFileSync(cargo, "utf8").split("\n");
    let inPackage = false;
    let done = false;
    for (let i = 0; i < lines.length; i++) {
      if (/^\s*\[/.test(lines[i])) inPackage = lines[i].trim() === "[package]";
      if (inPackage && /^version\s*=\s*"/.test(lines[i])) {
        lines[i] = `version = "${version}"`;
        done = true;
        break;
      }
    }
    if (!done) throw new Error("no se encontró la versión de [package] en " + cargo);
    fs.writeFileSync(cargo, lines.join("\n"));
  }
  ' "$VERSION" "$CONF" "$PKG" "$LOCK" "$CARGO"
  say "Versión $VERSION escrita en $CONF, $PKG, $LOCK y $CARGO"
fi

# --- compilación ------------------------------------------------------------
MARKER=$(mktemp)
say "Compilando ${PLATFORM}…"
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

FRESH=()
for f in "${FILES[@]}"; do
  if [ "$f" -nt "$MARKER" ]; then
    FRESH+=("$f")
    printf '  %s (%s)\n' "$f" "$(du -h "$f" | cut -f1)"
  else
    printf '  [antiguo, no se sube] %s\n' "$f"
  fi
done
rm -f "$MARKER"
[ ${#FRESH[@]} -gt 0 ] || die "no hay paquetes nuevos que publicar"

# --- commit, etiqueta y push (solo al crear la release) ---------------------
if [ "$ATTACH" -eq 0 ]; then
  git add "$CONF" "$PKG" "$LOCK" "$CARGO" "$CARGO_LOCK"
  git commit -q -m "release: $TAG"
  git tag -a "$TAG" -m "Pi Harness $TAG"
  say "Commit y etiqueta $TAG creados; subiendo…"
  git push -q origin "$BRANCH"
  git push -q origin "$TAG"
fi

if [ "$PUBLISH" -eq 0 ]; then
  say "Hecho. La etiqueta $TAG está en el remoto; la release no se ha creado (--no-publish)."
  printf 'Publica a mano con:\n  gh release create %s %s\n' "$TAG" "${FRESH[*]}"
  exit 0
fi

# --- publicación ------------------------------------------------------------
if [ "$ATTACH" -eq 1 ]; then
  if gh_ready; then
    say "Adjuntando paquetes a $TAG con gh…"
    gh release upload "$TAG" "${FRESH[@]}" --clobber
  elif [ -n "${GITHUB_TOKEN:-}" ]; then
    UPLOAD=$(api_release_url) || die "no se encontró la release $TAG (¿token sin permiso?)"
    api_upload "$UPLOAD" "${FRESH[@]}"
  else
    sin_medio
    exit 1
  fi
else
  if gh_ready; then
    say "Creando la release con gh…"
    gh release create "$TAG" "${FRESH[@]}" --title "Pi Harness $TAG" --generate-notes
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
    api_upload "$UPLOAD" "${FRESH[@]}"
  else
    sin_medio
    printf 'Después:\n  gh release create %s %s\n' "$TAG" "${FRESH[*]}"
    exit 1
  fi
fi

say "Release $TAG: https://github.com/$REPO/releases/tag/$TAG"
