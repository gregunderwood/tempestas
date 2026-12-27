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
BROKER_LOGIN_DIRECTORY=$INSTALL_DIRECTORY/broker-logins
PACKAGED_UNITS=(tempestas-server.service tempestas-migrate@.service tempestas-backup.service tempestas-broker-login.path
  tempestas-broker-login.service)
BACKUP_DROP_IN_UNITS=(run revert revert-applied)
MAINTAINER_SCRIPTS=(config postinst prerm postrm)
OLDEST_SUPPORTED_POSTGRES=17

source "$HERE/tools/lib/debian-version.sh"
source "$HERE/tools/lib/release-files.sh"
source "$HERE/tools/lib/node-runtime.sh"

build_server_and_web() {
  (cd "$HERE" && npx nx run-many -t build -p server web --output-style=static >&2)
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
  mkdir -p "$package_root/$BROKER_LOGIN_DIRECTORY"
  cp "$PACKAGING_DIRECTORY/broker-roles.sh" "$package_root/$BROKER_LOGIN_DIRECTORY/broker-roles.sh"
  cp "$PACKAGING_DIRECTORY/run-broker-login" "$package_root/$BROKER_LOGIN_DIRECTORY/run-broker-login"
  cp "$PACKAGING_DIRECTORY/bench-broker-logins" "$package_root/$BROKER_LOGIN_DIRECTORY/bench"
  for unit in "${PACKAGED_UNITS[@]}"; do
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
    "$package_root/$INSTALL_DIRECTORY/backup-database.sh" \
    "$package_root/$BROKER_LOGIN_DIRECTORY/run-broker-login" \
    "$package_root/$BROKER_LOGIN_DIRECTORY/bench"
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
Depends: postgresql (>= $OLDEST_SUPPORTED_POSTGRES), mosquitto, passwd, gpgv, tempestas-archive-keyring, $UPGRADE_PACKAGE_NAME (>= $FIRST_UPGRADE_WITH_RELEASE_REQUESTS), debconf (>= 0.5) | debconf-2.0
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

require_known_architecture "$ARCHITECTURE"
PRODUCT_VERSION="$("$HERE/tools/describe-product-version.sh")"
DEBIAN_VERSION="$(to_debian_version "$PRODUCT_VERSION")"
NODE_PLATFORM="${NODE_PLATFORM_BY_ARCHITECTURE[$ARCHITECTURE]}"
NODE_ARCHIVE="$(download_node "$NODE_PLATFORM")"
STAGING="$(mktemp -d)"
trap 'rm -rf "${STAGING:?}"' EXIT
PACKAGE_ROOT="$STAGING/root"

build_server_and_web
copy_server_and_web "$PACKAGE_ROOT" "$PRODUCT_VERSION" "$DEBIAN_VERSION"
copy_node_runtime "$PACKAGE_ROOT/$INSTALL_DIRECTORY/node" "$NODE_ARCHIVE" "$NODE_PLATFORM"
copy_scripts_and_units "$PACKAGE_ROOT"
normalise_modes "$PACKAGE_ROOT"
write_control "$PACKAGE_ROOT" "$DEBIAN_VERSION"

mkdir -p "$OUTPUT_DIRECTORY"
PACKAGE_FILE="$OUTPUT_DIRECTORY/${PACKAGE_NAME}_${DEBIAN_VERSION}_${ARCHITECTURE}.deb"
dpkg-deb --root-owner-group -Zxz --build "$PACKAGE_ROOT" "$PACKAGE_FILE" >/dev/null
echo "$PACKAGE_FILE"
