#!/usr/bin/env bash
# tools/build-server-deb.sh [arm64|amd64] [output directory]
# Builds tempestas-server_<version>_<architecture>.deb, with Node inside, from this checkout; see docs/Infrastructure/Packages.md.

set -euo pipefail
shopt -s inherit_errexit

HERE="$(cd "$(dirname "$0")/.." && pwd)"
ARCHITECTURE="${1:-arm64}"
OUTPUT_DIRECTORY="${2:-$HERE/dist/packages}"
PACKAGING_DIRECTORY="$HERE/apps/server/packaging"
PACKAGE_NAME=tempestas-server
INSTALL_DIRECTORY=usr/lib/tempestas
UNIT_DIRECTORY=usr/lib/systemd/system
BACKUP_DROP_IN_UNITS=(run revert revert-applied)
MAINTAINER_SCRIPTS=(config postinst prerm postrm)
OLDEST_SUPPORTED_POSTGRES=17
NODE_VERSION=22.23.5
declare -A NODE_PLATFORM_BY_ARCHITECTURE=([arm64]=linux-arm64 [amd64]=linux-x64)
declare -A NODE_SHA256_BY_PLATFORM=(
  [linux-arm64]=2babb9eb5264860d540849f4b064a6fbdebcdc323657d9d382ce23d313fd5e09
  [linux-x64]=cdeb8670a0c81f51b4dc4ac61919f9b1ad917b304bf8221eb939570663d240f8
)
NODE_CACHE_DIRECTORY="${XDG_CACHE_HOME:-$HOME/.cache}/tempestas/node"

source "$HERE/tools/lib/debian-version.sh"

require_known_architecture() {
  if [ -z "${NODE_PLATFORM_BY_ARCHITECTURE[$ARCHITECTURE]:-}" ]; then
    echo "Unknown architecture $ARCHITECTURE; use one of: ${!NODE_PLATFORM_BY_ARCHITECTURE[*]}" >&2
    exit 2
  fi
}

build_server_and_web() {
  (cd "$HERE" && npx nx run-many -t build -p server web --output-style=static >&2)
}

# Pinned by checksum, so a changed download fails the build rather than ships.
download_node() {
  local node_platform="$1"
  local archive="node-v$NODE_VERSION-$node_platform.tar.xz"
  local cached_archive="$NODE_CACHE_DIRECTORY/$archive"
  mkdir -p "$NODE_CACHE_DIRECTORY"
  if [ ! -f "$cached_archive" ]; then
    curl -fsSL --output "$cached_archive.partial" "https://nodejs.org/dist/v$NODE_VERSION/$archive"
    mv "$cached_archive.partial" "$cached_archive"
  fi
  if ! echo "${NODE_SHA256_BY_PLATFORM[$node_platform]}  $cached_archive" | sha256sum --check --quiet; then
    rm -f "$cached_archive"
    echo "$archive does not match its pinned checksum, so it was deleted." >&2
    exit 1
  fi
  echo "$cached_archive"
}

copy_node_runtime() {
  local package_root="$1" node_archive="$2" node_platform="$3"
  local node_directory="$package_root/$INSTALL_DIRECTORY/node"
  local archive_root="node-v$NODE_VERSION-$node_platform"
  mkdir -p "$node_directory"
  tar -xJf "$node_archive" -C "$node_directory" --strip-components=1 "$archive_root/bin/node" "$archive_root/LICENSE"
}

# Optional and peer dependencies left out: they bring ts-node and a compiled swc no server runs.
install_production_modules() {
  local server_directory="$1"
  local omitted=(--omit=dev --omit=optional --omit=peer)
  (
    cd "$server_directory"
    npm ci "${omitted[@]}" --ignore-scripts --no-audit --no-fund --loglevel=error >&2
    npm prune "${omitted[@]}" --ignore-scripts --no-audit --no-fund --loglevel=error >&2
    find node_modules -type d -empty -delete
  )
  local compiled_files
  compiled_files="$(find "$server_directory/node_modules" -name '*.node' -o -name '*.so' -o -name '*.so.*')"
  if [ -n "$compiled_files" ]; then
    echo "A production dependency is compiled, so one build can no longer serve every architecture:" >&2
    echo "$compiled_files" >&2
    exit 1
  fi
}

copy_server_and_web() {
  local package_root="$1" product_version="$2" debian_version="$3"
  local install_root="$package_root/$INSTALL_DIRECTORY"
  mkdir -p "$install_root/server" "$install_root/web"
  cp -r "$HERE/dist/apps/server/." "$install_root/server/"
  install_production_modules "$install_root/server"
  cp -r "$HERE/dist/apps/web/browser/." "$install_root/web/"
  echo "$product_version" >"$install_root/product-version"
  echo "$PACKAGE_NAME-$debian_version" >"$install_root/release-id"
}

copy_scripts_and_units() {
  local package_root="$1" unit drop_in_directory
  mkdir -p "$package_root/$UNIT_DIRECTORY"
  cp "$HERE/tools/host/backup-database.sh" "$package_root/$INSTALL_DIRECTORY/backup-database.sh"
  cp "$HERE/packaging/apt-source/apt-source.sh" "$package_root/$INSTALL_DIRECTORY/apt-source.sh"
  for unit in tempestas-server.service tempestas-migrate@.service tempestas-backup.service; do
    cp "$PACKAGING_DIRECTORY/$unit" "$package_root/$UNIT_DIRECTORY/"
  done
  for unit in "${BACKUP_DROP_IN_UNITS[@]}"; do
    drop_in_directory="$package_root/$UNIT_DIRECTORY/tempestas-migrate@$unit.service.d"
    mkdir -p "$drop_in_directory"
    cp "$PACKAGING_DIRECTORY/migrate-requires-backup.conf" "$drop_in_directory/"
  done
}

# The checkout's modes depend on the umask; a package's must not.
normalise_modes() {
  local package_root="$1"
  find "$package_root" -path "$package_root/DEBIAN" -prune -o -type d -exec chmod 0755 {} +
  find "$package_root" -path "$package_root/DEBIAN" -prune -o -type f -exec chmod 0644 {} +
  chmod 0755 "$package_root/$INSTALL_DIRECTORY/node/bin/node" \
    "$package_root/$INSTALL_DIRECTORY/backup-database.sh"
}

write_control() {
  local package_root="$1" debian_version="$2"
  local installed_kilobytes script
  mkdir -p "$package_root/DEBIAN"
  installed_kilobytes="$(du -sk --exclude=DEBIAN "$package_root" | cut -f1)"
  cat >"$package_root/DEBIAN/control" <<CONTROL
Package: $PACKAGE_NAME
Version: $debian_version
Architecture: $ARCHITECTURE
Maintainer: tempestas <packages@tempestas.invalid>
Installed-Size: $installed_kilobytes
Depends: postgresql (>= $OLDEST_SUPPORTED_POSTGRES), mosquitto, passwd, tempestas-archive-keyring, tempestas-upgrade, debconf (>= 0.5) | debconf-2.0
Recommends: tempestas-network-watchdog
Section: misc
Priority: optional
Homepage: https://github.com/gregunderwood/tempestas
Description: tempestas server and web app
 The controller: the API, the rules engine and the web app, with the Node
 runtime it needs. The install starts a new system, with its broker and
 logins, or joins an existing one as a follower; updates ask nothing.
CONTROL
  for script in "${MAINTAINER_SCRIPTS[@]}"; do
    install -m 0755 "$PACKAGING_DIRECTORY/$script" "$package_root/DEBIAN/$script"
  done
  install -m 0644 "$PACKAGING_DIRECTORY/templates" "$package_root/DEBIAN/templates"
}

require_known_architecture
PRODUCT_VERSION="$("$HERE/tools/describe-product-version.sh")"
DEBIAN_VERSION="$(to_debian_version "$PRODUCT_VERSION")"
NODE_PLATFORM="${NODE_PLATFORM_BY_ARCHITECTURE[$ARCHITECTURE]}"
NODE_ARCHIVE="$(download_node "$NODE_PLATFORM")"
STAGING="$(mktemp -d)"
trap 'rm -rf "${STAGING:?}"' EXIT
PACKAGE_ROOT="$STAGING/root"

build_server_and_web
copy_server_and_web "$PACKAGE_ROOT" "$PRODUCT_VERSION" "$DEBIAN_VERSION"
copy_node_runtime "$PACKAGE_ROOT" "$NODE_ARCHIVE" "$NODE_PLATFORM"
copy_scripts_and_units "$PACKAGE_ROOT"
normalise_modes "$PACKAGE_ROOT"
write_control "$PACKAGE_ROOT" "$DEBIAN_VERSION"

mkdir -p "$OUTPUT_DIRECTORY"
PACKAGE_FILE="$OUTPUT_DIRECTORY/${PACKAGE_NAME}_${DEBIAN_VERSION}_${ARCHITECTURE}.deb"
dpkg-deb --root-owner-group -Zxz --build "$PACKAGE_ROOT" "$PACKAGE_FILE" >/dev/null
echo "$PACKAGE_FILE"
