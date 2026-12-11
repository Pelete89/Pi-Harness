#!/usr/bin/env bash
# Compila y publica Pi Harness en la plataforma actual.
#
#   macOS  → .app + .dmg (universal por defecto, y además arm64 nativo)
#   Linux  → .deb + .AppImage
#
# Una release es única y lleva los paquetes de las dos plataformas. Por eso:
#   1) en la primera máquina:  scripts/release.sh --version 0.0.1
#      (pregunta/valida la versión, compila, commitea, etiqueta y crea la release)
#   2) en la otra:             git pull && scripts/release.sh --attach
#      (compila y sube sus paquetes a la release ya creada)
#
# Además publica en el repo de actualizaciones (docs/plan-actualizaciones.md):
# los artefactos firmados del updater + `latest.json` fusionado van a
# $RELEASES_REPO (por defecto Pelete89/Pi-Harness-Releases), con el mismo tag.
# Los instaladores (.dmg/.deb/.AppImage) siguen yendo al repo principal.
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
# paquetes), package.json, package-lock.json y la línea `version` de [package]
# en src-tauri/Cargo.toml. src-tauri/Cargo.lock NO lo toca el script: lo
# reescribe cargo al compilar, así que el commit de release acaba con 5 ficheros.

set -euo pipefail
cd "$(dirname "$0")/.."

CONF=src-tauri/tauri.conf.json
PKG=package.json
LOCK=package-lock.json
CARGO=src-tauri/Cargo.toml
CARGO_LOCK=src-tauri/Cargo.lock

# Repo de actualizaciones (docs/plan-actualizaciones.md): latest.json +
# artefactos firmados del updater. Los instaladores siguen yendo a $REPO.
RELEASES_REPO="${RELEASES_REPO:-Pelete89/Pi-Harness-Releases}"
STAGING=src-tauri/target/updater-staging

VERSION=""
PUBLISH=1
DRY_RUN=0
ASSUME_YES=0
ATTACH=0

die() { printf '\n[release] ERROR: %s\n' "$*" >&2; exit 1; }
say() { printf '\n[release] %s\n' "$*"; }
usage() { sed -n '2,31p' "$0" | sed 's/^# \{0,1\}//'; }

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

# --- repo de actualizaciones (docs/plan-actualizaciones.md) -------------------
# Escribe $STAGING/latest.json con las plataformas de ESTA máquina, conservando
# las del latest.json previo (la otra máquina; D-A7). argv: salida, versión,
# notas, fecha, URL base, previo y trios clave|artefacto|firma.
write_latest_json() {
  local prev="$STAGING/latest.json.prev"
  [ -f "$prev" ] || prev=/no-existe
  node -e '
    const fs = require("fs");
    const [out, version, notes, pubDate, base, prev, ...rest] = process.argv.slice(1);
    const platforms = {};
    for (let i = 0; i < rest.length; i += 3) {
      const [key, archive, sig] = rest.slice(i, i + 3);
      platforms[key] = {
        url: base + "/" + archive.split("/").pop(),
        signature: fs.readFileSync(sig, "utf8").trim(),
      };
    }
    try {
      const old = JSON.parse(fs.readFileSync(prev, "utf8"));
      for (const [k, v] of Object.entries(old.platforms || {})) {
        if (!platforms[k]) platforms[k] = v;
      }
    } catch { /* sin previo o corrupto: solo las entradas propias */ }
    fs.writeFileSync(out, JSON.stringify({ version, notes, pub_date: pubDate, platforms }, null, 2) + "\n");
  ' "$LATEST_JSON" "$VERSION" "$NOTES" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$UPDATER_URL_BASE" "$prev" "${UPDATER_ARGS[@]}"
}

gh_publish_releases() {
  rm -f "$LATEST_JSON" "$STAGING/latest.json.prev"
  # latest.json previo (lo aporta la otra máquina) → fusionar (D-A7).
  if gh release download "$TAG" --repo "$RELEASES_REPO" --pattern latest.json --dir "$STAGING" --clobber 2>/dev/null; then
    mv "$STAGING/latest.json" "$STAGING/latest.json.prev"
  fi
  write_latest_json
  if gh release view "$TAG" --repo "$RELEASES_REPO" >/dev/null 2>&1; then
    say "Subiendo artefactos del updater a $RELEASES_REPO ($TAG)…"
    gh release upload "$TAG" "$LATEST_JSON" "${UPDATER_FILES[@]}" --repo "$RELEASES_REPO" --clobber
  else
    say "Creando la release de actualizaciones $TAG en ${RELEASES_REPO}…"
    # gh api con target_commitish=main: el tag no existe en el repo de
    # actualizaciones y `gh release create` lo resolvería contra el repo local.
    gh api "repos/$RELEASES_REPO/releases" -X POST \
      -f "tag_name=$TAG" -f "name=Pi Harness $TAG" -f "target_commitish=main" -f "body=$NOTES" >/dev/null
    gh release upload "$TAG" "$LATEST_JSON" "${UPDATER_FILES[@]}" --repo "$RELEASES_REPO" --clobber
  fi
}

api_publish_releases() {
  local API="https://api.github.com/repos/$RELEASES_REPO"
  local AUTH=(-H "Authorization: Bearer $GITHUB_TOKEN" -H "Accept: application/vnd.github+json")
  local rel id upload_url asset_id
  rel=$(curl -sS "${AUTH[@]}" "$API/releases/tags/$TAG" 2>/dev/null || true)
  rm -f "$LATEST_JSON" "$STAGING/latest.json.prev"
  if [ -n "$rel" ] && printf '%s' "$rel" | grep -q '"upload_url"'; then
    id=$(printf '%s' "$rel" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(JSON.parse(s).id))')
    upload_url=$(printf '%s' "$rel" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(JSON.parse(s).upload_url.replace(/\{.*\}$/,"")))')
    # latest.json previo (asset) → fusionar.
    asset_id=$(printf '%s' "$rel" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const a=(JSON.parse(s).assets||[]).find(x=>x.name==="latest.json");console.log(a?a.id:"")})')
    if [ -n "$asset_id" ]; then
      curl -sSL -H "Authorization: Bearer $GITHUB_TOKEN" -H "Accept: application/octet-stream" \
        "$API/releases/assets/$asset_id" -o "$STAGING/latest.json.prev" || rm -f "$STAGING/latest.json.prev"
    fi
    write_latest_json
    say "Subiendo artefactos del updater a $RELEASES_REPO ($TAG)…"
    api_upload "$upload_url" "$LATEST_JSON" "${UPDATER_FILES[@]}"
  else
    write_latest_json
    say "Creando la release de actualizaciones $TAG en ${RELEASES_REPO}…"
    local resp
    resp=$(curl -sS -X POST "${AUTH[@]}" "$API/releases" -d "$(node -e 'console.log(JSON.stringify({tag_name:process.argv[1],name:"Pi Harness "+process.argv[1],body:process.argv[2],target_commitish:"main"}))' "$TAG" "$NOTES")")
    upload_url=$(printf '%s' "$resp" | node -e '
      let s=""; process.stdin.on("data", (d) => (s += d)).on("end", () => {
        const j = JSON.parse(s);
        if (!j.upload_url) { console.error(j.message || "respuesta inesperada"); process.exit(1); }
        console.log(j.upload_url.replace(/\{.*\}$/, ""));
      });') || die "no se pudo crear la release en $RELEASES_REPO (¿token sin permiso?)"
    api_upload "$upload_url" "$LATEST_JSON" "${UPDATER_FILES[@]}"
  fi
}

publish_releases_repo() {
  if gh_ready; then
    gh_publish_releases
  elif [ -n "${GITHUB_TOKEN:-}" ]; then
    api_publish_releases
  else
    sin_medio
    printf 'Después, publica a mano en %s:\n' "$RELEASES_REPO"
    printf '  gh release create %s %s %s --repo %s --title "Pi Harness %s"\n' \
      "$TAG" "$LATEST_JSON" "${UPDATER_FILES[*]}" "$RELEASES_REPO" "$TAG"
    exit 1
  fi
}

# --- simulación -------------------------------------------------------------
if [ "$DRY_RUN" -eq 1 ]; then
  say "Simulación (no se modifica nada):"
  if [ "$PLATFORM" = macos ]; then
    printf '  - bash scripts/macos-build.sh + bash scripts/macos-arm64-build.sh\n'
    printf '  - paquetes: …/dmg/*.dmg (universal y aarch64)\n'
    printf '  - updater: …/macos/*.app.tar.gz(+.sig) de los dos targets\n'
  else
    printf '  - bash scripts/%s-build.sh\n' "$PLATFORM"
    printf '  - paquetes: …/deb/*.deb y …/appimage/*.AppImage\n'
    printf '  - updater: …/appimage/*.AppImage.tar.gz(+.sig)\n'
  fi
  printf '  - staging renombrado en %s (D-A6)\n' "$STAGING"
  if [ "$ATTACH" -eq 1 ]; then
    printf '  - adjuntar a la release existente %s\n' "$TAG"
  else
    printf '  - escribir %s en %s, %s, %s y %s (Cargo.lock lo actualiza cargo)\n' "$VERSION" "$CONF" "$PKG" "$LOCK" "$CARGO"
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
  printf '  - repo de actualizaciones: latest.json fusionado + artefactos → %s (tag %s)\n' "$RELEASES_REPO" "$TAG"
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

# --- firma del updater ---------------------------------------------------------
# `tauri build` exige TAURI_SIGNING_PRIVATE_KEY si `plugins.updater` está
# configurado en tauri.conf.json (docs/plan-actualizaciones.md A3.2): puede ser
# la ruta o el contenido de la clave. Los scripts de build también la exportan
# automáticamente desde ~/.tauri; aquí se fija antes de compilar.
if [ -z "${TAURI_SIGNING_PRIVATE_KEY:-}" ]; then
  [ -f "$HOME/.tauri/pi-harness-updater.key" ] || die "no existe la clave firmadora ~/.tauri/pi-harness-updater.key (paso A0.1 de docs/plan-actualizaciones.md)"
  export TAURI_SIGNING_PRIVATE_KEY="$HOME/.tauri/pi-harness-updater.key"
fi
export TAURI_SIGNING_PRIVATE_KEY_PASSWORD="${TAURI_SIGNING_PRIVATE_KEY_PASSWORD:-}"

# --- compilación ------------------------------------------------------------
MARKER=$(mktemp)
say "Compilando ${PLATFORM}…"
# Cada plataforma resuelve sus particularidades (PATH de cargo, Node empaquetado
# en macOS, shim de `cp` de GNU en Ubuntu): ver scripts/<plataforma>-build.sh.
if [ "$PLATFORM" = macos ]; then
  # Dos compilaciones (D-A4): universal (instalador general) y arm64 nativo
  # (artefacto del updater para Apple Silicon; Intel usa el universal, D-A5).
  bash scripts/macos-build.sh
  bash scripts/macos-arm64-build.sh
else
  bash "scripts/${PLATFORM}-build.sh"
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

# Artefactos del updater → staging renombrado (D-A6): sin espacios y con
# versión+arquitectura, porque los dos builds de Mac producen el mismo nombre
# (`Pi Harness.app.tar.gz`) en directorios de target distintos. La firma NO
# depende del nombre (docs/plan-actualizaciones.md §3.5).
UPDATER_FILES=()   # ficheros a subir al repo de actualizaciones
UPDATER_ARGS=()    # trios clave|artefacto|firma para el latest.json
rm -rf "$STAGING"
mkdir -p "$STAGING"
stage_updater() {  # stage_updater <clave latest.json> <tar.gz> <nombre destino>
  local key=$1 src=$2 name=$3
  [ -f "$src" ] || die "falta el artefacto del updater: $src"
  [ -f "$src.sig" ] || die "falta la firma del artefacto del updater: $src.sig"
  cp "$src" "$STAGING/$name"
  cp "$src.sig" "$STAGING/$name.sig"
  UPDATER_FILES+=("$STAGING/$name" "$STAGING/$name.sig")
  UPDATER_ARGS+=("$key" "$STAGING/$name" "$STAGING/$name.sig")
  printf '  %s (%s)\n' "$STAGING/$name" "$(du -h "$STAGING/$name" | cut -f1)"
}
if [ "$PLATFORM" = macos ]; then
  for f in src-tauri/target/aarch64-apple-darwin/release/bundle/macos/*.app.tar.gz; do
    stage_updater darwin-aarch64 "$f" "pi-harness_${VERSION}_aarch64.app.tar.gz"
  done
  for f in src-tauri/target/universal-apple-darwin/release/bundle/macos/*.app.tar.gz; do
    stage_updater darwin-x86_64 "$f" "pi-harness_${VERSION}_universal.app.tar.gz"
  done
else
  for f in src-tauri/target/release/bundle/appimage/*.AppImage.tar.gz; do
    stage_updater linux-x86_64 "$f" "pi-harness_${VERSION}_x86_64.AppImage.tar.gz"
  done
fi
[ ${#UPDATER_FILES[@]} -gt 0 ] || die "la compilación no generó artefactos del updater"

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

# --- publicación en el repo principal (instaladores) -------------------------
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

# --- repo de actualizaciones (latest.json + artefactos firmados) -------------
# Mismo tag que la release principal. Las notas salen del cuerpo de la release
# principal (ya creada o adjunta); el latest.json se fusiona con el previo para
# no pisar la plataforma de la otra máquina (D-A7).
LATEST_JSON="$STAGING/latest.json"
UPDATER_URL_BASE="https://github.com/$RELEASES_REPO/releases/latest/download"
NOTES=""
if gh_ready; then
  NOTES=$(gh release view "$TAG" --repo "$REPO" --json body --jq .body 2>/dev/null || true)
elif [ -n "${GITHUB_TOKEN:-}" ]; then
  NOTES=$(curl -sS -H "Authorization: Bearer $GITHUB_TOKEN" -H "Accept: application/vnd.github+json" \
    "https://api.github.com/repos/$REPO/releases/tags/$TAG" \
    | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{console.log(JSON.parse(s).body||"")}catch{}})') || true
fi
[ -n "$NOTES" ] || NOTES="Pi Harness $VERSION"
if [ "$PLATFORM" = linux ]; then
  NOTES="$NOTES

(Linux: la actualización automática solo funciona desde .AppImage; el .deb se actualiza a mano.)"
fi

publish_releases_repo

say "Release $TAG: https://github.com/$REPO/releases/tag/$TAG"
say "Actualizaciones: https://github.com/$RELEASES_REPO/releases/tag/$TAG"
