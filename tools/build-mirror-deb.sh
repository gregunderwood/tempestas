#!/usr/bin/env bash
# tools/build-mirror-deb.sh [output directory]
# Builds tempestas-mirror_<version>_all.deb, the LAN apt mirror of the signed releases; see docs/Infrastructure/Apt Mirror.md.

set -euo pipefail
shopt -s inherit_errexit

HERE="$(cd "$(dirname "$0")/.." && pwd)"
OUTPUT_DIRECTORY="${1:-$HERE/dist/packages}"
MIRROR_DIRECTORY="$HERE/apps/apt-mirror"
PACKAGING_DIRECTORY="$MIRROR_DIRECTORY/packaging"
PACKAGE_NAME=tempestas-mirror
INSTALL_DIRECTORY=usr/lib/tempestas/mirror
UNIT_DIRECTORY=usr/lib/systemd/system
SETTINGS_FILE=etc/default/tempestas-mirror
UNITS=(tempestas-mirror-sync.service tempestas-mirror-sync.timer tempestas-mirror-http.service
  tempestas-mirror-sync-request.path tempestas-mirror-sync-request.service)
ROOT_SCRIPTS=(take-sync-request write-join-command)
MAINTAINER_SCRIPTS=(postinst prerm postrm)
OLDEST_SUPPORTED_PYTHON=3.11

source "$HERE/tools/lib/debian-version.sh"
source "$HERE/tools/lib/release-files.sh"

copy_mirror_code() {
  local package_root="$1" script
  mkdir -p "$package_root/$INSTALL_DIRECTORY" "$package_root/usr/bin"
  cp -r "$MIRROR_DIRECTORY/src/tempestas_mirror" "$package_root/$INSTALL_DIRECTORY/"
  find "$package_root/$INSTALL_DIRECTORY" -name __pycache__ -prune -exec rm -r {} +
  cp "$PACKAGING_DIRECTORY/tempestas-mirror" "$package_root/usr/bin/"
  cp "$HERE/packaging/apt-source/apt-source.sh" "$package_root/$INSTALL_DIRECTORY/"
  for script in "${ROOT_SCRIPTS[@]}"; do
    cp "$PACKAGING_DIRECTORY/$script" "$package_root/$INSTALL_DIRECTORY/"
  done
}

copy_units_and_settings() {
  local package_root="$1" unit
  mkdir -p "$package_root/$UNIT_DIRECTORY" "$(dirname "$package_root/$SETTINGS_FILE")"
  for unit in "${UNITS[@]}"; do
    cp "$PACKAGING_DIRECTORY/$unit" "$package_root/$UNIT_DIRECTORY/"
  done
  cp "$PACKAGING_DIRECTORY/tempestas-mirror.default" "$package_root/$SETTINGS_FILE"
}

# The checkout's modes depend on the umask; a package's must not.
normalise_modes() {
  local package_root="$1"
  find "$package_root" -path "$package_root/DEBIAN" -prune -o -type d -exec chmod 0755 {} +
  find "$package_root" -path "$package_root/DEBIAN" -prune -o -type f -exec chmod 0644 {} +
  chmod 0755 "$package_root/usr/bin/tempestas-mirror" "${ROOT_SCRIPTS[@]/#/$package_root/$INSTALL_DIRECTORY/}"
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
Depends: python3 (>= $OLDEST_SUPPORTED_PYTHON), gpgv, passwd, $KEYRING_PACKAGE_NAME
Section: misc
Priority: optional
Homepage: https://github.com/gregunderwood/tempestas
Description: tempestas LAN apt mirror
 Fetches each signed tempestas release, checks every file against the release
 key, and serves it over HTTP, so the other machines on the LAN install and upgrade
 tempestas with apt and need no route to GitHub.
CONTROL
  echo "/$SETTINGS_FILE" >"$package_root/DEBIAN/conffiles"
  for script in "${MAINTAINER_SCRIPTS[@]}"; do
    install -m 0755 "$PACKAGING_DIRECTORY/$script" "$package_root/DEBIAN/$script"
  done
}

PRODUCT_VERSION="$("$HERE/tools/describe-product-version.sh" "$HERE")"
DEBIAN_VERSION="$(to_debian_version "$PRODUCT_VERSION")"
STAGING="$(mktemp -d)"
trap 'rm -rf "${STAGING:?}"' EXIT
PACKAGE_ROOT="$STAGING/root"

copy_mirror_code "$PACKAGE_ROOT"
copy_units_and_settings "$PACKAGE_ROOT"
normalise_modes "$PACKAGE_ROOT"
write_control "$PACKAGE_ROOT" "$DEBIAN_VERSION"

mkdir -p "$OUTPUT_DIRECTORY"
PACKAGE_FILE="$OUTPUT_DIRECTORY/${PACKAGE_NAME}_${DEBIAN_VERSION}_all.deb"
dpkg-deb --root-owner-group --build "$PACKAGE_ROOT" "$PACKAGE_FILE" >/dev/null
echo "$PACKAGE_FILE"
