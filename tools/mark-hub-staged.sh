#!/usr/bin/env bash
# tools/mark-hub-staged.sh <tag>
# Adds hub-staged.txt to a published GitHub Release, once its hub images are pushed and staged on tempestas.app's host.
# The hub offers its owner a release only when the release carries it; see libs/release-source's github-release.ts.

set -euo pipefail

HERE="$(cd "$(dirname "$0")/.." && pwd)"
TAG="${1:?Usage: tools/mark-hub-staged.sh <tag>}"
STAGED_MARKER_FILE=hub-staged.txt

source "$HERE/tools/lib/release-files.sh"

WORK="$(mktemp -d)"
trap 'rm -rf "${WORK:?}"' EXIT
echo "The hub images of $TAG are staged for tempestas.app." >"$WORK/$STAGED_MARKER_FILE"
# Overwritten, so a job run again ends the same way.
gh release upload "$TAG" "$WORK/$STAGED_MARKER_FILE" --clobber --repo "$GITHUB_REPOSITORY_NAME"
