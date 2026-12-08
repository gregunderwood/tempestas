#!/usr/bin/env bash
# tools/check-release-tampering.sh <signed release folder> <public key>
# Proves the check refuses a changed package, a SHA256SUMS rewritten to match one, a package it does not list,
# and, when the release has an apt index, a changed Packages.

set -euo pipefail
shopt -s inherit_errexit

HERE="$(cd "$(dirname "$0")/.." && pwd)"
USAGE="Usage: tools/check-release-tampering.sh <signed release folder> <public key>"
RELEASE_FOLDER="${1:?$USAGE}"
PUBLIC_KEY_FILE="$(realpath "${2:?$USAGE}")"
STRAY_PACKAGE=tempestas-agent_99.0.0_all.deb

source "$HERE/tools/lib/release-files.sh"

copy_release() {
  local copy="$1"
  mkdir -p "$copy"
  cp "$RELEASE_FOLDER"/* "$copy/"
}

flip_last_byte_of_a_package() {
  local copy="$1" package last_byte
  package="$(find "$copy" -name '*.deb' | sort | head -n 1)"
  last_byte="$(tail -c 1 "$package" | od -An -tu1 | tr -d ' ')"
  truncate -s -1 "$package"
  printf "\\$(printf '%03o' $(((last_byte + 1) % 256)))" >>"$package"
  basename "$package"
}

# A matching sum for a changed package, so only the signature can notice.
rewrite_a_sum() {
  local copy="$1" package
  package="$(flip_last_byte_of_a_package "$copy")"
  (cd "$copy" && sha256sum -- *.deb >"$SUMS_FILE")
  echo "$package"
}

add_stray_package() {
  local copy="$1"
  cp "$(find "$copy" -name '*.deb' | sort | head -n 1)" "$copy/$STRAY_PACKAGE"
  echo "$STRAY_PACKAGE"
}

# A Packages that offers another version, as a mirror serving a tampered index would.
change_packages_index() {
  local copy="$1"
  sed -i '0,/^Version: /s/^Version: \(.*\)$/Version: \1.1/' "$copy/$PACKAGES_INDEX_FILE"
  echo "$PACKAGES_INDEX_FILE"
}

expect_refused() {
  local copy="$1" tampering="$2"
  if "$HERE/tools/verify-release.sh" "$copy" "$PUBLIC_KEY_FILE"; then
    echo "FAILED: the check accepted a release with $tampering." >&2
    exit 1
  fi
  echo "Refused, as it should be: a release with $tampering."
}

SCRATCH="$(mktemp -d)"
trap 'rm -rf "${SCRATCH:?}"' EXIT

"$HERE/tools/verify-release.sh" "$RELEASE_FOLDER" "$PUBLIC_KEY_FILE"

copy_release "$SCRATCH/changed-package"
expect_refused "$SCRATCH/changed-package" "one changed byte in $(flip_last_byte_of_a_package "$SCRATCH/changed-package")"

copy_release "$SCRATCH/rewritten-sums"
expect_refused "$SCRATCH/rewritten-sums" "$SUMS_FILE rewritten to match a changed $(rewrite_a_sum "$SCRATCH/rewritten-sums")"

copy_release "$SCRATCH/stray-package"
expect_refused "$SCRATCH/stray-package" "$(add_stray_package "$SCRATCH/stray-package") beside it, which $SUMS_FILE does not list"

if [ -f "$RELEASE_FOLDER/$PACKAGES_INDEX_FILE" ]; then
  copy_release "$SCRATCH/changed-index"
  expect_refused "$SCRATCH/changed-index" "$(change_packages_index "$SCRATCH/changed-index") changed to offer another version"
fi
