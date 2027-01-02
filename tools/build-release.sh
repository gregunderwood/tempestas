#!/usr/bin/env bash
# tools/build-release.sh <output folder>
# Builds every package a release carries into an empty folder, and lists their checksums in SHA256SUMS.

set -euo pipefail
shopt -s inherit_errexit

HERE="$(cd "$(dirname "$0")/.." && pwd)"
OUTPUT_FOLDER="${1:?Usage: tools/build-release.sh <output folder>}"
ARCHITECTURES_WITH_NODE=(arm64 amd64)
KEPT_ASSET_NAME_PATTERN='^[A-Za-z0-9._+-]+$'

source "$HERE/tools/lib/release-files.sh"

require_empty_folder() {
  mkdir -p "$OUTPUT_FOLDER"
  if [ -n "$(ls -A "$OUTPUT_FOLDER")" ]; then
    echo "$OUTPUT_FOLDER is not empty, and a release lists everything in its folder." >&2
    exit 1
  fi
}

build_packages() {
  local architecture
  "$HERE/tools/build-keyring-deb.sh" "$OUTPUT_FOLDER" >/dev/null
  "$HERE/tools/build-agent-deb.sh" "$OUTPUT_FOLDER" >/dev/null
  "$HERE/tools/build-mirror-deb.sh" "$OUTPUT_FOLDER" >/dev/null
  "$HERE/tools/build-upgrade-deb.sh" "$OUTPUT_FOLDER" >/dev/null
  "$HERE/tools/build-network-watchdog-deb.sh" "$OUTPUT_FOLDER" >/dev/null
  for architecture in "${ARCHITECTURES_WITH_NODE[@]}"; do
    "$HERE/tools/build-server-deb.sh" "$architecture" "$OUTPUT_FOLDER" >/dev/null
    "$HERE/tools/build-hub-deb.sh" "$architecture" "$OUTPUT_FOLDER" >/dev/null
  done
}

# GitHub serves an uploaded ~ as ., so the sums must list the names a machine downloads.
name_packages_as_github_serves_them() {
  local package served_name
  for package in "$OUTPUT_FOLDER"/*.deb; do
    served_name="$(basename "$package" | tr '~' '.')"
    if ! [[ "$served_name" =~ $KEPT_ASSET_NAME_PATTERN ]]; then
      echo "$served_name has a character GitHub may rename on upload." >&2
      exit 1
    fi
    if [ "$(basename "$package")" != "$served_name" ]; then
      mv -- "$package" "$OUTPUT_FOLDER/$served_name"
    fi
  done
}

require_empty_folder
build_packages
name_packages_as_github_serves_them
write_release_sums "$OUTPUT_FOLDER"
cat "$OUTPUT_FOLDER/$SUMS_FILE"
