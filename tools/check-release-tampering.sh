#!/usr/bin/env bash
# tools/check-release-tampering.sh <signed release folder> <public key>
# Proves the check refuses a release with one changed byte in a package, and one with an edited SHA256SUMS.

set -euo pipefail
shopt -s inherit_errexit

HERE="$(cd "$(dirname "$0")/.." && pwd)"
USAGE="Usage: tools/check-release-tampering.sh <signed release folder> <public key>"
RELEASE_FOLDER="${1:?$USAGE}"
PUBLIC_KEY_FILE="$(realpath "${2:?$USAGE}")"
SUMS_FILE=SHA256SUMS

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

expect_refused() {
  local copy="$1" what="$2"
  if "$HERE/tools/verify-release.sh" "$copy" "$PUBLIC_KEY_FILE"; then
    echo "FAILED: the check accepted a release with $what." >&2
    exit 1
  fi
  echo "Refused, as it should be: a release with $what."
}

SCRATCH="$(mktemp -d)"
trap 'rm -rf "${SCRATCH:?}"' EXIT

"$HERE/tools/verify-release.sh" "$RELEASE_FOLDER" "$PUBLIC_KEY_FILE"

copy_release "$SCRATCH/changed-package"
expect_refused "$SCRATCH/changed-package" "one changed byte in $(flip_last_byte_of_a_package "$SCRATCH/changed-package")"

copy_release "$SCRATCH/rewritten-sums"
expect_refused "$SCRATCH/rewritten-sums" "$SUMS_FILE rewritten to match a changed $(rewrite_a_sum "$SCRATCH/rewritten-sums")"
