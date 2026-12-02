#!/usr/bin/env bash
# tools/verify-release.sh <release folder> [public key or keyring]
# Checks SHA256SUMS against the release key, then every file it lists; runs on a box with only gpgv and coreutils.

set -euo pipefail
shopt -s inherit_errexit

USAGE="Usage: tools/verify-release.sh <release folder> [public key or keyring]"
RELEASE_FOLDER="$(realpath "${1:?$USAGE}")"
INSTALLED_KEYRING=/usr/share/keyrings/tempestas-archive-keyring.gpg
KEY_FILE="$(realpath "${2:-$INSTALLED_KEYRING}")"
SUMS_FILE=SHA256SUMS
SIGNATURE_FILE=SHA256SUMS.asc
ARMOURED_KEY_HEADER='-----BEGIN PGP PUBLIC KEY BLOCK-----'

# gpgv reads only a binary keyring, so an armoured key from a checkout is unwrapped first.
find_binary_keyring() {
  local key_file="$1" scratch="$2"
  if ! head -n 1 "$key_file" | grep -qF -- "$ARMOURED_KEY_HEADER"; then
    echo "$key_file"
    return
  fi
  gpg --batch --quiet --dearmor --output "$scratch/keyring.gpg" "$key_file"
  echo "$scratch/keyring.gpg"
}

check_signature() {
  local keyring="$1"
  if ! gpgv --quiet --keyring "$keyring" "$RELEASE_FOLDER/$SIGNATURE_FILE" "$RELEASE_FOLDER/$SUMS_FILE" 2>/dev/null; then
    echo "REFUSED: $SUMS_FILE in $RELEASE_FOLDER is not signed by the release key in $KEY_FILE." >&2
    exit 1
  fi
  echo "$SUMS_FILE is signed by the release key."
}

check_files() {
  if ! (cd "$RELEASE_FOLDER" && sha256sum --check --strict --quiet "$SUMS_FILE"); then
    echo "REFUSED: a file in $RELEASE_FOLDER does not match the signed $SUMS_FILE." >&2
    exit 1
  fi
  echo "Every file $SUMS_FILE lists matches it."
}

SCRATCH="$(mktemp -d)"
trap 'rm -rf "${SCRATCH:?}"' EXIT
check_signature "$(find_binary_keyring "$KEY_FILE" "$SCRATCH")"
check_files
