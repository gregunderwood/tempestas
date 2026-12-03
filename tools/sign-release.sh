#!/usr/bin/env bash
# tools/sign-release.sh <release folder> <public key>
# Signs the folder's SHA256SUMS, and its apt Release as InRelease, with the private key in RELEASE_SIGNING_KEY,
# then checks both against the public key,
# so a secret that does not match the key the packages carry stops the release before it is published.

set -euo pipefail
shopt -s inherit_errexit

HERE="$(cd "$(dirname "$0")/.." && pwd)"
USAGE="Usage: RELEASE_SIGNING_KEY=<armoured private key> tools/sign-release.sh <release folder> <public key>"
RELEASE_FOLDER="${1:?$USAGE}"
PUBLIC_KEY_FILE="${2:?$USAGE}"

source "$HERE/tools/lib/release-files.sh"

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
if [ -f "$RELEASE_FOLDER/$PACKAGES_INDEX_FILE" ]; then
  if [ ! -f "$RELEASE_FOLDER/$UNSIGNED_RELEASE_FILE" ]; then
    echo "$RELEASE_FOLDER has $PACKAGES_INDEX_FILE but no $UNSIGNED_RELEASE_FILE to sign." >&2
    exit 1
  fi
  gpg --batch --yes --clearsign \
    --output "$RELEASE_FOLDER/$SIGNED_RELEASE_FILE" "$RELEASE_FOLDER/$UNSIGNED_RELEASE_FILE"
  rm "$RELEASE_FOLDER/$UNSIGNED_RELEASE_FILE"
fi
"$HERE/tools/verify-release.sh" "$RELEASE_FOLDER" "$PUBLIC_KEY_FILE"
