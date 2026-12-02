#!/usr/bin/env bash
# tools/build-release.sh <output folder>
# Builds every package a release carries into an empty folder, and lists their checksums in SHA256SUMS.

set -euo pipefail
shopt -s inherit_errexit

HERE="$(cd "$(dirname "$0")/.." && pwd)"
OUTPUT_FOLDER="${1:?Usage: tools/build-release.sh <output folder>}"
SERVER_ARCHITECTURES=(arm64 amd64)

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
  for architecture in "${SERVER_ARCHITECTURES[@]}"; do
    "$HERE/tools/build-server-deb.sh" "$architecture" "$OUTPUT_FOLDER" >/dev/null
  done
}

write_sums() {
  (cd "$OUTPUT_FOLDER" && sha256sum -- *.deb >"$SUMS_FILE")
}

require_empty_folder
build_packages
write_sums
cat "$OUTPUT_FOLDER/$SUMS_FILE"
