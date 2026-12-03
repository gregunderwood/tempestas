#!/usr/bin/env bash
# tools/verify-release.sh <release folder> [public key or keyring]
# Checks SHA256SUMS against the release key, then every file it lists, and refuses a package it does not list.
# Runs on a box with only gpgv and coreutils, copied there alone, so it sources nothing from tools/lib.

set -euo pipefail
shopt -s inherit_errexit

USAGE="Usage: tools/verify-release.sh <release folder> [public key or keyring]"
RELEASE_FOLDER="${1:?$USAGE}"
INSTALLED_KEYRING=/usr/share/keyrings/tempestas-archive-keyring.gpg
KEY_FILE="${2:-$INSTALLED_KEYRING}"
SUMS_FILE=SHA256SUMS
SIGNATURE_FILE=SHA256SUMS.asc
ARMOURED_KEY_HEADER='-----BEGIN PGP PUBLIC KEY BLOCK-----'

refuse() {
  echo "REFUSED: $1" >&2
  exit 1
}

require_tools_and_files() {
  command -v gpgv >/dev/null || refuse "gpgv is not installed, so no signature can be checked; apt install gpgv."
  [ -f "$KEY_FILE" ] || refuse "there is no key at $KEY_FILE."
  [ -f "$RELEASE_FOLDER/$SUMS_FILE" ] || refuse "$RELEASE_FOLDER has no $SUMS_FILE."
  [ -f "$RELEASE_FOLDER/$SIGNATURE_FILE" ] || refuse "$RELEASE_FOLDER has no $SIGNATURE_FILE."
}

# gpgv reads only a binary key; an armoured one is base64 after its first blank line, less its =checksum and footer.
find_binary_keyring() {
  local scratch="$1"
  if ! head -n 1 "$KEY_FILE" | grep -qF -- "$ARMOURED_KEY_HEADER"; then
    echo "$KEY_FILE"
    return
  fi
  sed -n '/^\r\?$/,$p' "$KEY_FILE" | sed '/^=/d; /^-----/d' | tr -d ' \r\n' | base64 --decode >"$scratch/keyring.gpg"
  echo "$scratch/keyring.gpg"
}

check_signature() {
  local keyring="$1" verdict
  if ! verdict="$(gpgv --keyring "$keyring" "$RELEASE_FOLDER/$SIGNATURE_FILE" "$RELEASE_FOLDER/$SUMS_FILE" 2>&1)"; then
    echo "$verdict" >&2
    refuse "$SUMS_FILE in $RELEASE_FOLDER is not signed by the release key in $KEY_FILE."
  fi
  echo "$SUMS_FILE is signed by the release key."
}

check_listed_files() {
  if ! (cd "$RELEASE_FOLDER" && sha256sum --check --strict --quiet "$SUMS_FILE"); then
    refuse "a file in $RELEASE_FOLDER does not match the signed $SUMS_FILE."
  fi
  echo "Every file $SUMS_FILE lists matches it."
}

# A package beside the release that it does not list would slip into an install of ./*.deb.
check_no_unlisted_packages() {
  local package
  for package in "$RELEASE_FOLDER"/*.deb; do
    [ -e "$package" ] || continue
    if ! cut -d ' ' -f 3- "$RELEASE_FOLDER/$SUMS_FILE" | grep -qxF -- "$(basename "$package")"; then
      refuse "$(basename "$package") in $RELEASE_FOLDER is not in the signed $SUMS_FILE."
    fi
  done
  echo "No package is there that $SUMS_FILE does not list."
}

require_tools_and_files
# gpgv reads a relative keyring path as one inside its own home.
KEY_FILE="$(realpath "$KEY_FILE")"
RELEASE_FOLDER="$(realpath "$RELEASE_FOLDER")"
SCRATCH="$(mktemp -d)"
trap 'rm -rf "${SCRATCH:?}"' EXIT
check_signature "$(find_binary_keyring "$SCRATCH")"
check_listed_files
check_no_unlisted_packages
