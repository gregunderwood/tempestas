#!/usr/bin/env bash
# stage-release.sh <agent releases dir>
# Bundles this checkout's device code as the deploy does, for a virtual environment's server to offer its boards.

set -euo pipefail

AGENT_RELEASES="$1"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP="$(cd "$HERE/.." && pwd)"
REPOSITORY="$(cd "$APP/../.." && pwd)"
source "$APP/agent-files.sh"
source "$REPOSITORY/tools/lib/agent-bundle.sh"
AGENT_APP=agent-micropython

# One patch past what a virtual board runs, so it is offered whether the board runs a release or a -dev build.
next_patch_of() {
  local major minor patch
  IFS=. read -r major minor patch <<<"${1%%-*}"
  echo "$major.$minor.$((patch + 1))"
}

RELEASE_VERSION="$(next_patch_of "$("$REPOSITORY/tools/describe-agent-version.sh" "$APP")")"
BUNDLE_DIRECTORY="$AGENT_RELEASES/$AGENT_APP/$RELEASE_VERSION"

rm -rf "${AGENT_RELEASES:?}/$AGENT_APP"
mkdir -p "$BUNDLE_DIRECTORY/$BUNDLE_FILES_DIRECTORY"
copy_agent_files "$REPOSITORY" "$AGENT_APP" "$BUNDLE_DIRECTORY/$BUNDLE_FILES_DIRECTORY" "$RELEASE_VERSION"
write_bundle_manifest "$BUNDLE_DIRECTORY" "$AGENT_APP" "$RELEASE_VERSION"
echo "Staged $AGENT_APP $RELEASE_VERSION in $AGENT_RELEASES"
