#!/usr/bin/env bash
# tools/with-ptah.sh <command> [arguments...]
# Runs a command that imports ptah's modules, such as a walkthrough's Playwright run, against this machine's ptah.

set -euo pipefail

readonly REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
readonly LINKED_PACKAGES_FOLDER="$REPO_ROOT/dist/ptah-link/node_modules"
source "$REPO_ROOT/tools/lib/ptah-install.sh"

main() {
  [[ $# -ge 1 ]] || {
    echo "Usage: tools/with-ptah.sh <command> [arguments...]" >&2
    exit 2
  }
  link_ptah_inside_repo
  # Kept symlinks let ptah's walkthrough find this repo's @playwright/test, so the tests and ptah share one copy.
  NODE_PATH="$LINKED_PACKAGES_FOLDER${NODE_PATH:+:$NODE_PATH}" \
    NODE_OPTIONS="--preserve-symlinks${NODE_OPTIONS:+ $NODE_OPTIONS}" \
    exec "$@"
}

link_ptah_inside_repo() {
  local ptah_root
  ptah_root="$(find_ptah_install)"
  mkdir -p "$LINKED_PACKAGES_FOLDER"
  ln -sfn "$ptah_root" "$LINKED_PACKAGES_FOLDER/ptah"
}

main "$@"
