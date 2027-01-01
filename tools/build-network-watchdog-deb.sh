#!/usr/bin/env bash
# tools/build-network-watchdog-deb.sh [output directory]
# Builds tempestas-network-watchdog_<version>_all.deb, which brings a machine's WiFi back after an outage; see
# docs/Infrastructure/Network Watchdog.md.

set -euo pipefail
shopt -s inherit_errexit

HERE="$(cd "$(dirname "$0")/.." && pwd)"
OUTPUT_DIRECTORY="${1:-$HERE/dist/packages}"
PACKAGING_DIRECTORY="$HERE/apps/network-watchdog/packaging"
INSTALL_DIRECTORY=usr/lib/tempestas/network-watchdog
UNIT_DIRECTORY=usr/lib/systemd/system
NETWORK_MANAGER_DIRECTORY=usr/lib/NetworkManager/conf.d
NETWORK_MANAGER_SETTINGS=50-tempestas-network-watchdog.conf
UNITS=(tempestas-network-watchdog.service tempestas-network-watchdog.timer)
MAINTAINER_SCRIPTS=(postinst prerm postrm)

source "$HERE/tools/lib/debian-version.sh"
source "$HERE/tools/lib/release-files.sh"
PACKAGE_NAME="$NETWORK_WATCHDOG_PACKAGE_NAME"

copy_script_units_and_settings() {
  local package_root="$1" unit
  mkdir -p "$package_root/$INSTALL_DIRECTORY" "$package_root/$UNIT_DIRECTORY" "$package_root/$NETWORK_MANAGER_DIRECTORY"
  cp "$PACKAGING_DIRECTORY/heal-network" "$package_root/$INSTALL_DIRECTORY/"
  for unit in "${UNITS[@]}"; do
    cp "$PACKAGING_DIRECTORY/$unit" "$package_root/$UNIT_DIRECTORY/"
  done
  cp "$PACKAGING_DIRECTORY/$NETWORK_MANAGER_SETTINGS" "$package_root/$NETWORK_MANAGER_DIRECTORY/"
}

# The checkout's modes depend on the umask; a package's must not.
normalise_modes() {
  local package_root="$1"
  find "$package_root" -path "$package_root/DEBIAN" -prune -o -type d -exec chmod 0755 {} +
  find "$package_root" -path "$package_root/DEBIAN" -prune -o -type f -exec chmod 0644 {} +
  chmod 0755 "$package_root/$INSTALL_DIRECTORY/heal-network"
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
Depends: network-manager, iproute2, iputils-ping, kmod
Recommends: iw
Section: net
Priority: optional
Homepage: https://github.com/gregunderwood/tempestas
Description: tempestas WiFi recovery after an outage
 Keeps NetworkManager retrying WiFi for as long as an outage lasts, with
 power-save off, and checks the gateway every two minutes. While it does not
 answer, each check takes the next step: reconnect, restart NetworkManager,
 reload the WiFi driver, then start over. It never reboots the machine.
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

copy_script_units_and_settings "$PACKAGE_ROOT"
normalise_modes "$PACKAGE_ROOT"
write_control "$PACKAGE_ROOT" "$DEBIAN_VERSION"

mkdir -p "$OUTPUT_DIRECTORY"
PACKAGE_FILE="$OUTPUT_DIRECTORY/${PACKAGE_NAME}_${DEBIAN_VERSION}_all.deb"
dpkg-deb --root-owner-group --build "$PACKAGE_ROOT" "$PACKAGE_FILE" >/dev/null
echo "$PACKAGE_FILE"
