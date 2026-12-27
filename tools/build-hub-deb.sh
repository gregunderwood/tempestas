#!/usr/bin/env bash
# tools/build-hub-deb.sh [arm64|amd64] [output directory]
# Builds tempestas-hub_<version>_<architecture>.deb, the hub and hub-web with Node inside; see docs/Infrastructure/Packages.md.

set -euo pipefail
shopt -s inherit_errexit

HERE="$(cd "$(dirname "$0")/.." && pwd)"
ARCHITECTURE="${1:-arm64}"
OUTPUT_DIRECTORY="${2:-$HERE/dist/packages}"
PACKAGING_DIRECTORY="$HERE/apps/hub/packaging"
PACKAGE_NAME=tempestas-hub
INSTALL_DIRECTORY=usr/lib/tempestas-hub
UNIT_DIRECTORY=usr/lib/systemd/system
BACKUP_DROP_IN_UNITS=(run revert revert-applied)
MAINTAINER_SCRIPTS=(postinst prerm postrm)

source "$HERE/tools/lib/debian-version.sh"
source "$HERE/tools/lib/node-runtime.sh"
source "$HERE/tools/lib/release-files.sh"

build_hub_and_hub_web() {
  (cd "$HERE" && npx nx run-many -t build -p hub hub-web --output-style=static >&2)
}

# From the built hub itself, so the field can never disagree with the code it describes: 1.0-1.1.
read_served_contract_range() {
  local range_json
  range_json="$(node "$HERE/dist/apps/hub/main.js" contract-range)"
  node -e '
    const range = JSON.parse(process.argv[1]);
    console.log(`${range.major}.${range.oldestMinor}-${range.major}.${range.newestMinor}`);
  ' "$range_json"
}

copy_hub_and_hub_web() {
  local package_root="$1" product_version="$2" debian_version="$3"
  local install_root="$package_root/$INSTALL_DIRECTORY"
  mkdir -p "$install_root/hub" "$install_root/hub-web"
  cp -r "$HERE/dist/apps/hub/." "$install_root/hub/"
  install_production_modules "$install_root/hub"
  cp -r "$HERE/dist/apps/hub-web/browser/." "$install_root/hub-web/"
  echo "$product_version" >"$install_root/product-version"
  echo "$PACKAGE_NAME-$debian_version" >"$install_root/release-id"
}

copy_scripts_and_units() {
  local package_root="$1" unit drop_in_directory
  mkdir -p "$package_root/$UNIT_DIRECTORY" "$package_root/usr/sbin"
  cp "$HERE/tools/host/backup-database.sh" "$package_root/$INSTALL_DIRECTORY/backup-database.sh"
  cp "$PACKAGING_DIRECTORY/container-entrypoint.sh" "$package_root/$INSTALL_DIRECTORY/container-entrypoint.sh"
  cp "$PACKAGING_DIRECTORY/tempestas-hub-command" "$package_root/usr/sbin/tempestas-hub"
  for unit in tempestas-hub.service tempestas-hub-migrate@.service tempestas-hub-backup.service; do
    cp "$PACKAGING_DIRECTORY/$unit" "$package_root/$UNIT_DIRECTORY/"
  done
  for unit in "${BACKUP_DROP_IN_UNITS[@]}"; do
    drop_in_directory="$package_root/$UNIT_DIRECTORY/tempestas-hub-migrate@$unit.service.d"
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
    "$package_root/$INSTALL_DIRECTORY/container-entrypoint.sh" \
    "$package_root/usr/sbin/tempestas-hub"
}

# PostgreSQL and the upgrade unit are recommended, not required: a container image has its own database and its own host to upgrade it.
write_control() {
  local package_root="$1" debian_version="$2" contract_range="$3"
  local installed_kilobytes script
  mkdir -p "$package_root/DEBIAN"
  installed_kilobytes="$(du -sk --exclude=DEBIAN "$package_root" | cut -f1)"
  cat >"$package_root/DEBIAN/control" <<CONTROL
Package: $PACKAGE_NAME
Version: $debian_version
Architecture: $ARCHITECTURE
Maintainer: tempestas <packages@tempestas.invalid>
Installed-Size: $installed_kilobytes
Depends: passwd, gpgv
Recommends: postgresql, tempestas-archive-keyring, $UPGRADE_PACKAGE_NAME (>= $FIRST_UPGRADE_WITH_RELEASE_REQUESTS)
Section: misc
Priority: optional
Homepage: https://github.com/gregunderwood/tempestas
X-Tempestas-Hub-Contract: $contract_range
Description: tempestas hub
 Signs invited people in and opens the sites they were given, read-only,
 with its web pages and the Node runtime it needs. It serves the LAN and
 the tailnet on its own port, beside a controller or on a box of its own.
CONTROL
  for script in "${MAINTAINER_SCRIPTS[@]}"; do
    install -m 0755 "$PACKAGING_DIRECTORY/$script" "$package_root/DEBIAN/$script"
  done
}

require_known_architecture "$ARCHITECTURE"
PRODUCT_VERSION="$("$HERE/tools/describe-product-version.sh")"
DEBIAN_VERSION="$(to_debian_version "$PRODUCT_VERSION")"
NODE_PLATFORM="${NODE_PLATFORM_BY_ARCHITECTURE[$ARCHITECTURE]}"
NODE_ARCHIVE="$(download_node "$NODE_PLATFORM")"
STAGING="$(mktemp -d)"
trap 'rm -rf "${STAGING:?}"' EXIT
PACKAGE_ROOT="$STAGING/root"

build_hub_and_hub_web
CONTRACT_RANGE="$(read_served_contract_range)"
copy_hub_and_hub_web "$PACKAGE_ROOT" "$PRODUCT_VERSION" "$DEBIAN_VERSION"
copy_node_runtime "$PACKAGE_ROOT/$INSTALL_DIRECTORY/node" "$NODE_ARCHIVE" "$NODE_PLATFORM"
copy_scripts_and_units "$PACKAGE_ROOT"
normalise_modes "$PACKAGE_ROOT"
write_control "$PACKAGE_ROOT" "$DEBIAN_VERSION" "$CONTRACT_RANGE"

mkdir -p "$OUTPUT_DIRECTORY"
PACKAGE_FILE="$OUTPUT_DIRECTORY/${PACKAGE_NAME}_${DEBIAN_VERSION}_${ARCHITECTURE}.deb"
dpkg-deb --root-owner-group -Zxz --build "$PACKAGE_ROOT" "$PACKAGE_FILE" >/dev/null
echo "$PACKAGE_FILE"
