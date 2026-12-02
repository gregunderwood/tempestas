#!/usr/bin/env bash
# tools/create-release-key.sh <backup file>
# Run once by the owner: makes the release signing key, stores its private half as a repository secret
# and in the backup file, and writes its public half for the keyring package; see docs/Infrastructure/Releases.md.

set -euo pipefail
shopt -s inherit_errexit

HERE="$(cd "$(dirname "$0")/.." && pwd)"
USAGE="Usage: tools/create-release-key.sh <backup file>"
BACKUP_FILE="${1:?$USAGE}"
SECRET_NAME=RELEASE_SIGNING_KEY

source "$HERE/tools/lib/release-files.sh"
PUBLIC_KEY_FILE="$HERE/$RELEASE_PUBLIC_KEY_PATH"
KEY_USER_ID="tempestas releases <packages@tempestas.invalid>"

refuse_to_replace_a_key() {
  if [ -e "$PUBLIC_KEY_FILE" ]; then
    echo "$PUBLIC_KEY_FILE already exists. Replacing the release key strands every box that trusts it; remove the file first only if that is meant." >&2
    exit 1
  fi
  if [ -e "$BACKUP_FILE" ]; then
    echo "$BACKUP_FILE already exists; name a new backup file." >&2
    exit 1
  fi
}

generate_key() {
  gpg --batch --quiet --passphrase '' --quick-generate-key "$KEY_USER_ID" ed25519 sign never
  gpg --list-keys --with-colons | awk -F: '/^fpr:/ { print $10; exit }'
}

# GitHub never shows a secret again, so the backup is the only way to sign with this key from elsewhere.
store_private_half() {
  local fingerprint="$1"
  (umask 077 && gpg --armor --export-secret-keys "$fingerprint" >"$BACKUP_FILE")
  gh secret set "$SECRET_NAME" --repo "$GITHUB_REPOSITORY_NAME" <"$BACKUP_FILE"
}

write_public_half() {
  local fingerprint="$1"
  mkdir -p "$(dirname "$PUBLIC_KEY_FILE")"
  gpg --armor --export "$fingerprint" >"$PUBLIC_KEY_FILE"
}

refuse_to_replace_a_key
GNUPGHOME="$(mktemp -d)"
export GNUPGHOME
trap 'rm -rf "${GNUPGHOME:?}"' EXIT
FINGERPRINT="$(generate_key)"
store_private_half "$FINGERPRINT"
write_public_half "$FINGERPRINT"

echo "Release key $FINGERPRINT made."
echo "Its private half is the $SECRET_NAME secret and $BACKUP_FILE; keep that file offline."
echo "Commit $PUBLIC_KEY_FILE so the keyring package carries it."
