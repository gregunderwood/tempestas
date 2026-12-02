#!/usr/bin/env bash
# tools/publish-release.sh <tag> <signed release folder>
# Publishes the folder as the tag's GitHub Release; a tag with a - is a pre-release.

set -euo pipefail
shopt -s inherit_errexit

HERE="$(cd "$(dirname "$0")/.." && pwd)"
USAGE="Usage: tools/publish-release.sh <tag> <signed release folder>"
TAG="${1:?$USAGE}"
RELEASE_FOLDER="${2:?$USAGE}"
FINAL_RELEASE_TAG_PATTERN='^v[0-9]+\.[0-9]+\.[0-9]+$'

source "$HERE/tools/lib/release-files.sh"

is_prerelease() {
  [[ "$TAG" == *-* ]]
}

# A final release's notes run from the last final release, not from its own release candidates.
find_previous_final_tag() {
  git -C "$HERE" tag --merged "$TAG" --list 'v*' --sort=-v:refname |
    grep -E "$FINAL_RELEASE_TAG_PATTERN" | grep -vxF -- "$TAG" | head -n 1 || true
}

build_release_options() {
  local previous_final_tag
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

mapfile -t RELEASE_OPTIONS < <(build_release_options)
gh release create "$TAG" "$RELEASE_FOLDER"/* \
  --repo "$GITHUB_REPOSITORY_NAME" --verify-tag --generate-notes "${RELEASE_OPTIONS[@]}"
