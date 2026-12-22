#!/usr/bin/env bash
# tools/demo-box/purge-box.sh [--yes] <dev box>
# Wipes a dev box back to a blank Pi before a demo: shows what it would take away, and with --yes purges it and checks it is blank.

set -euo pipefail
shopt -s inherit_errexit

readonly REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
readonly USAGE="Usage: tools/demo-box/purge-box.sh [--yes] <dev box>"
readonly ON_BOX_SCRIPT="$REPO_ROOT/tools/demo-box/purge-on-box.sh"
readonly DEV_BOX_CHECK="$REPO_ROOT/tools/demo-box/require-dev-box.mjs"

source "$REPO_ROOT/tools/lib/console.sh"

BOX=""
IS_CONFIRMED=false

main() {
  read_arguments "$@"
  "$REPO_ROOT/tools/with-ptah.sh" node "$DEV_BOX_CHECK" "$BOX"
  say "What purging $BOX takes away"
  run_on_box plan
  if [[ $IS_CONFIRMED != true ]]; then
    echo
    echo "Nothing changed. Run again with --yes to purge $BOX."
    return
  fi
  say "Purging $BOX"
  run_on_box purge
  say "Checking that $BOX is blank"
  run_on_box check-blank
}

read_arguments() {
  local argument
  for argument in "$@"; do
    case "$argument" in
      --yes) IS_CONFIRMED=true ;;
      -*) usage_error ;;
      *) [[ -z $BOX ]] || usage_error; BOX="$argument" ;;
    esac
  done
  [[ -n $BOX ]] || usage_error
}

usage_error() {
  echo "$USAGE" >&2
  exit 2
}

run_on_box() {
  ssh -o BatchMode=yes "$BOX" sudo -n bash -s -- "$1" <"$ON_BOX_SCRIPT"
}

main "$@"
