#!/usr/bin/env bash
# tools/fetch-earlier-releases.sh <tag> <output folder> <public key>
# Downloads the earlier releases a new release's apt index keeps listing, checks each against the release key,
# and prints their folders oldest first, each named by its tag. It refuses while an earlier tag it would keep is not yet public.

set -euo pipefail
shopt -s inherit_errexit

HERE="$(cd "$(dirname "$0")/.." && pwd)"
USAGE="Usage: tools/fetch-earlier-releases.sh <tag> <output folder> <public key>"
TAG="${1:?$USAGE}"
OUTPUT_FOLDER="${2:?$USAGE}"
PUBLIC_KEY_FILE="${3:?$USAGE}"

source "$HERE/tools/lib/release-files.sh"

list_releases() {
  local releases_file="$1"
  gh api "repos/$GITHUB_REPOSITORY_NAME/releases?per_page=100" >"$releases_file"
}

list_tags_in_history() {
  local tags_file="$1"
  git -C "$HERE" tag --list 'v*' --merged "$TAG" >"$tags_file"
}

fetch_release() {
  local earlier_tag="$1" folder="$OUTPUT_FOLDER/$1"
  rm -rf "${folder:?}"
  gh release download "$earlier_tag" --repo "$GITHUB_REPOSITORY_NAME" --dir "$folder" \
    --pattern '*.deb' --pattern "$SUMS_FILE" --pattern "$SIGNATURE_FILE" >&2
  "$HERE/tools/verify-release.sh" "$folder" "$PUBLIC_KEY_FILE" >&2
  echo "$folder"
}

SCRATCH="$(mktemp -d)"
trap 'rm -rf "${SCRATCH:?}"' EXIT
list_releases "$SCRATCH/releases.json"
list_tags_in_history "$SCRATCH/tags"
mkdir -p "$OUTPUT_FOLDER"
# Assigned first, as a failure inside a for loop's word list would not stop the script.
EARLIER_TAGS="$("$HERE/tools/mirror-tool.sh" choose-earlier-releases "$TAG" "$SCRATCH/releases.json" "$SCRATCH/tags")"
for earlier_tag in $EARLIER_TAGS; do
  fetch_release "$earlier_tag"
done
