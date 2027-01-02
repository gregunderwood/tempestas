#!/usr/bin/env bash
# tools/publish-release.sh <tag> <signed release folder> <public key>
# Publishes the folder as the tag's GitHub Release, a pre-release for a tag with a -, once its draft downloads and verifies.
# packaging/release-notes/v<version>.md, when there is one for the tag's version, goes ahead of GitHub's generated notes.

set -euo pipefail
shopt -s inherit_errexit

HERE="$(cd "$(dirname "$0")/.." && pwd)"
USAGE="Usage: tools/publish-release.sh <tag> <signed release folder> <public key>"
TAG="${1:?$USAGE}"
RELEASE_FOLDER="${2:?$USAGE}"
PUBLIC_KEY="${3:?$USAGE}"
FINAL_RELEASE_TAG_PATTERN='^v[0-9]+\.[0-9]+\.[0-9]+$'
RELEASE_NOTES_FOLDER="$HERE/packaging/release-notes"

source "$HERE/tools/lib/release-files.sh"

is_prerelease() {
  [[ "$TAG" == *-* ]]
}

# A final release's notes run from the last final release, not from its own release candidates.
find_previous_final_tag() {
  git -C "$HERE" tag --merged "$TAG" --list 'v*' --sort=-v:refname |
    grep -E "$FINAL_RELEASE_TAG_PATTERN" | grep -vxF -- "$TAG" | head -n 1 || true
}

# A release's candidates carry its notes too, so a machine moved to one is told the same.
find_leading_notes() {
  local notes_file="$RELEASE_NOTES_FOLDER/${TAG%%-*}.md"
  if [ -f "$notes_file" ]; then
    echo --notes-file
    echo "$notes_file"
  fi
}

build_release_options() {
  local previous_final_tag
  find_leading_notes
  if is_prerelease; then
    echo --prerelease
    return
  fi
  previous_final_tag="$(find_previous_final_tag)"
  if [ -n "$previous_final_tag" ]; then
    echo --notes-start-tag
    echo "$previous_final_tag"
  fi
}

create_draft() {
  local release_options
  mapfile -t release_options < <(build_release_options)
  gh release create "$TAG" "$RELEASE_FOLDER"/* \
    --repo "$GITHUB_REPOSITORY_NAME" --draft --verify-tag --generate-notes "${release_options[@]}"
}

# Checks what GitHub serves, not what was uploaded, so a release a machine would refuse stays a draft.
verify_draft_as_downloaded() {
  gh release download "$TAG" --repo "$GITHUB_REPOSITORY_NAME" --dir "$DOWNLOAD_FOLDER"
  "$HERE/tools/verify-release.sh" "$DOWNLOAD_FOLDER" "$PUBLIC_KEY"
}

make_public() {
  gh release edit "$TAG" --repo "$GITHUB_REPOSITORY_NAME" --draft=false
}

DOWNLOAD_FOLDER="$(mktemp -d)"
trap 'rm -rf "${DOWNLOAD_FOLDER:?}"' EXIT
create_draft
verify_draft_as_downloaded
make_public
