#!/usr/bin/env bash
# tools/sign-release.sh <release folder> <public key>
# Signs the folder's SHA256SUMS with the private key in RELEASE_SIGNING_KEY, then checks it against the public key,
# so a secret that does not match the key the packages carry stops the release before it is published.

set -euo pipefail
shopt -s inherit_errexit

HERE="$(cd "$(dirname "$0")/.." && pwd)"
USAGE="Usage: RELEASE_SIGNING_KEY=<armoured private key> tools/sign-release.sh <release folder> <public key>"
RELEASE_FOLDER="${1:?$USAGE}"
PUBLIC_KEY_FILE="${2:?$USAGE}"
SUMS_FILE=SHA256SUMS
SIGNATURE_FILE=SHA256SUMS.asc

if [ -z "${RELEASE_SIGNING_KEY:-}" ]; then
  echo "RELEASE_SIGNING_KEY is empty. $USAGE" >&2
  exit 1
fi

GNUPGHOME="$(mktemp -d)"
export GNUPGHOME
trap 'rm -rf "${GNUPGHOME:?}"' EXIT
printf '%s\n' "$RELEASE_SIGNING_KEY" | gpg --batch --quiet --import
gpg --batch --yes --armor --detach-sign \
  --output "$RELEASE_FOLDER/$SIGNATURE_FILE" "$RELEASE_FOLDER/$SUMS_FILE"
"$HERE/tools/verify-release.sh" "$RELEASE_FOLDER" "$PUBLIC_KEY_FILE"
