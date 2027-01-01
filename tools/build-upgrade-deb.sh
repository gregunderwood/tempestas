#!/usr/bin/env bash
# tools/build-upgrade-deb.sh [output directory]
# Builds tempestas-upgrade_<version>_all.deb, the root unit that installs the version the app asks for; see
# docs/Infrastructure/Upgrades.md.

set -euo pipefail
shopt -s inherit_errexit

HERE="$(cd "$(dirname "$0")/.." && pwd)"
OUTPUT_DIRECTORY="${1:-$HERE/dist/packages}"
PACKAGING_DIRECTORY="$HERE/apps/upgrade/packaging"
INSTALL_DIRECTORY=usr/lib/tempestas/upgrade
UNIT_DIRECTORY=usr/lib/systemd/system
UNITS=(tempestas-upgrade.service tempestas-upgrade.path)
MAINTAINER_SCRIPTS=(postinst prerm postrm)

source "$HERE/tools/lib/debian-version.sh"
source "$HERE/tools/lib/release-files.sh"
PACKAGE_NAME="$UPGRADE_PACKAGE_NAME"

copy_script_and_units() {
  local package_root="$1" unit
  mkdir -p "$package_root/$INSTALL_DIRECTORY" "$package_root/$UNIT_DIRECTORY"
  cp "$PACKAGING_DIRECTORY/run-upgrade" "$package_root/$INSTALL_DIRECTORY/"
  for unit in "${UNITS[@]}"; do
    cp "$PACKAGING_DIRECTORY/$unit" "$package_root/$UNIT_DIRECTORY/"
  done
}

# The checkout's modes depend on the umask; a package's must not.
normalise_modes() {
  local package_root="$1"
  find "$package_root" -path "$package_root/DEBIAN" -prune -o -type d -exec chmod 0755 {} +
  find "$package_root" -path "$package_root/DEBIAN" -prune -o -type f -exec chmod 0644 {} +
  chmod 0755 "$package_root/$INSTALL_DIRECTORY/run-upgrade"
}

write_control() {
  local package_root="$1" debian_version="$2" script installed_kilobytes
  mkdir -p "$package_root/DEBIAN"
  installed_kilobytes="$(du -sk --exclude=DEBIAN "$package_root" | cut -f1)"
  cat >"$package_root/DEBIAN/control" <<CONTROL
Package: $PACKAGE_NAME
Version: $debian_version
Architecture: all
Maintainer: tempestas <packages@tempestas.invalid>
Installed-Size: $installed_kilobytes
Depends: apt (>= 2.2), passwd, $KEYRING_PACKAGE_NAME
Section: misc
Priority: optional
Homepage: https://github.com/gregunderwood/tempestas
X-Tempestas-Hub-Requests: release-only
Description: tempestas upgrades asked for by the app
 A root unit that installs one version of an installed tempestas package, or
 moves every installed tempestas package to one release, from the machine's apt
 sources when the tempestas user asks for it, and refuses any other request.
 apt checks every package against the release key.
CONTROL
  for script in "${MAINTAINER_SCRIPTS[@]}"; do
    install -m 0755 "$PACKAGING_DIRECTORY/$script" "$package_root/DEBIAN/$script"
  done
}

PRODUCT_VERSION="$("$HERE/tools/describe-product-version.sh" "$HERE")"
DEBIAN_VERSION="$(to_debian_version "$PRODUCT_VERSION")"
STAGING="$(mktemp -d)"
trap 'rm -rf "${STAGING:?}"' EXIT
PACKAGE_ROOT="$STAGING/root"

copy_script_and_units "$PACKAGE_ROOT"
normalise_modes "$PACKAGE_ROOT"
write_control "$PACKAGE_ROOT" "$DEBIAN_VERSION"

mkdir -p "$OUTPUT_DIRECTORY"
PACKAGE_FILE="$OUTPUT_DIRECTORY/${PACKAGE_NAME}_${DEBIAN_VERSION}_all.deb"
dpkg-deb --root-owner-group --build "$PACKAGE_ROOT" "$PACKAGE_FILE" >/dev/null
echo "$PACKAGE_FILE"
