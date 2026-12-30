#!/usr/bin/env bash
# tools/build-keyring-deb.sh [output directory]
# Builds tempestas-archive-keyring_<version>_all.deb, the release key's public half that every tempestas package depends on.

set -euo pipefail
shopt -s inherit_errexit

HERE="$(cd "$(dirname "$0")/.." && pwd)"
OUTPUT_DIRECTORY="${1:-$HERE/dist/packages}"
KEYRING_DIRECTORY=usr/share/keyrings

source "$HERE/tools/lib/debian-version.sh"
source "$HERE/tools/lib/release-files.sh"
PUBLIC_KEY_FILE="$HERE/$RELEASE_PUBLIC_KEY_PATH"
PACKAGE_NAME="$KEYRING_PACKAGE_NAME"

require_public_key() {
  if [ ! -f "$PUBLIC_KEY_FILE" ]; then
    echo "$PUBLIC_KEY_FILE is missing; the owner makes it once with tools/create-release-key.sh." >&2
    exit 1
  fi
}

# Binary, not armoured: gpgv reads only a binary keyring, and apt's signed-by takes either.
copy_keyring() {
  local package_root="$1"
  mkdir -p "$package_root/$KEYRING_DIRECTORY"
  gpg --batch --dearmor --output "$package_root/$KEYRING_DIRECTORY/$PACKAGE_NAME.gpg" "$PUBLIC_KEY_FILE"
  chmod 0644 "$package_root/$KEYRING_DIRECTORY/$PACKAGE_NAME.gpg"
}

write_control() {
  local package_root="$1" debian_version="$2"
  mkdir -p "$package_root/DEBIAN"
  cat >"$package_root/DEBIAN/control" <<CONTROL
Package: $PACKAGE_NAME
Version: $debian_version
Architecture: all
Maintainer: tempestas <packages@tempestas.invalid>
Depends: gpgv
Section: misc
Priority: optional
Homepage: https://github.com/gregunderwood/tempestas
Description: tempestas release signing key
 The public half of the key that signs tempestas releases, so a machine can check
 a release before it installs it.
CONTROL
}

require_public_key
PRODUCT_VERSION="$("$HERE/tools/describe-product-version.sh" "$HERE")"
DEBIAN_VERSION="$(to_debian_version "$PRODUCT_VERSION")"
STAGING="$(mktemp -d)"
trap 'rm -rf "${STAGING:?}"' EXIT
PACKAGE_ROOT="$STAGING/root"

copy_keyring "$PACKAGE_ROOT"
find "$PACKAGE_ROOT" -type d -exec chmod 0755 {} +
write_control "$PACKAGE_ROOT" "$DEBIAN_VERSION"

mkdir -p "$OUTPUT_DIRECTORY"
PACKAGE_FILE="$OUTPUT_DIRECTORY/${PACKAGE_NAME}_${DEBIAN_VERSION}_all.deb"
dpkg-deb --root-owner-group --build "$PACKAGE_ROOT" "$PACKAGE_FILE" >/dev/null
echo "$PACKAGE_FILE"
