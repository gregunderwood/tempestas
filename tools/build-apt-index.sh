#!/usr/bin/env bash
# tools/build-apt-index.sh <release folder> <tag> <public key>
# Writes the release's Packages and its unsigned Release; a release tag's index also lists the earlier releases it keeps.

set -euo pipefail
shopt -s inherit_errexit

HERE="$(cd "$(dirname "$0")/.." && pwd)"
USAGE="Usage: tools/build-apt-index.sh <release folder> <tag> <public key>"
RELEASE_FOLDER="${1:?$USAGE}"
TAG="${2:?$USAGE}"
PUBLIC_KEY_FILE="${3:?$USAGE}"
RELEASE_TAG_PATTERN='^v[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?$'

# A branch build or a pull request is not a release, so it has no earlier releases to keep.
fetch_earlier_releases() {
  if [[ "$TAG" =~ $RELEASE_TAG_PATTERN ]]; then
    "$HERE/tools/fetch-earlier-releases.sh" "$TAG" "$SCRATCH/earlier" "$PUBLIC_KEY_FILE"
  fi
}

SCRATCH="$(mktemp -d)"
trap 'rm -rf "${SCRATCH:?}"' EXIT
# Through a file, as a failure inside a process substitution would not stop the script.
fetch_earlier_releases >"$SCRATCH/earlier-release-folders"
mapfile -t EARLIER_RELEASE_FOLDERS <"$SCRATCH/earlier-release-folders"
"$HERE/tools/mirror-tool.sh" write-index "$RELEASE_FOLDER" "$TAG" "${EARLIER_RELEASE_FOLDERS[@]}"
