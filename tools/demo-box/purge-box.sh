#!/usr/bin/env bash
# tools/demo-box/purge-box.sh [--yes] <dev box>
# tools/demo-box/purge-box.sh --hand-deployed [--yes --dump <file> --dump-in-s3 <s3://bucket/key>] <hand-deployed box>
# Wipes a box back to a blank Pi: shows what it would take away, and with --yes purges it and checks it is blank.
# A hand-deployed box is purged only with its database dump proved to be here and in S3, and its name typed.

set -euo pipefail
shopt -s inherit_errexit

readonly REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
readonly USAGE="Usage: tools/demo-box/purge-box.sh [--yes] <dev box>
       tools/demo-box/purge-box.sh --hand-deployed [--yes --dump <file> --dump-in-s3 <s3://bucket/key>] <hand-deployed box>"
readonly ON_BOX_SCRIPT="$REPO_ROOT/tools/demo-box/purge-on-box.sh"
readonly HAND_DEPLOYED_ON_BOX_SCRIPT="$REPO_ROOT/tools/demo-box/purge-hand-deployed-on-box.sh"
readonly DEV_BOX_CHECK="$REPO_ROOT/tools/demo-box/require-dev-box.mjs"
readonly BARE_BOX_NAME='^[a-z0-9][a-z0-9-]*(\.local)?$'
readonly LOCAL_DOMAIN_SUFFIX=.local
# The live controller, and the throwaway container rehearse-hand-deployed-purge.sh builds.
readonly HAND_DEPLOYED_BOXES=(elantris rehearsal-box)
readonly DUMP_READER_IMAGE=postgres:17
readonly DUMP_SIGNATURE=PGDMP
readonly S3_ADDRESS='^s3://[^/]+/.+$'
readonly REMOTE_SCRIPT_PATH='^/tmp/[A-Za-z0-9._-]+$'

source "$REPO_ROOT/tools/lib/console.sh"

BOX=""
IS_CONFIRMED=false
IS_HAND_DEPLOYED=false
DUMP_FILE=""
DUMP_IN_S3=""
REMOTE_SCRIPT=""

main() {
  read_arguments "$@"
  require_bare_box_name
  if [[ $IS_HAND_DEPLOYED == true ]]; then purge_hand_deployed_box; else purge_dev_box; fi
}

purge_dev_box() {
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

purge_hand_deployed_box() {
  require_hand_deployed_box
  if [[ $IS_CONFIRMED != true ]]; then
    say "What purging $BOX takes away"
    run_hand_deployed_script_on_box plan
    echo
    echo "Nothing changed. To purge $BOX, run again with --yes, --dump <file> for its newest database backup copied here,"
    echo "and --dump-in-s3 <s3://bucket/key> for the same file in S3. The backup must be under a day old."
    return
  fi
  say "Checking that the database dump is whole, here and in S3"
  require_whole_dump
  require_same_dump_in_s3
  say "What purging $BOX takes away"
  run_hand_deployed_script_on_box purge "$(read_checksum <"$DUMP_FILE")"
  echo
  echo "Restart $BOX, then check that it still answers over SSH."
}

read_arguments() {
  while (($# > 0)); do
    case "$1" in
      --yes) IS_CONFIRMED=true ;;
      --hand-deployed) IS_HAND_DEPLOYED=true ;;
      --dump) DUMP_FILE="${2:-}"; shift ;;
      --dump-in-s3) DUMP_IN_S3="${2:-}"; shift ;;
      -*) usage_error ;;
      *) [[ -z $BOX ]] || usage_error; BOX="$1" ;;
    esac
    shift || usage_error
  done
  [[ -n $BOX ]] || usage_error
  if [[ -n $DUMP_FILE$DUMP_IN_S3 ]]; then
    [[ $IS_HAND_DEPLOYED == true && $IS_CONFIRMED == true ]] || usage_error
  fi
}

require_bare_box_name() {
  [[ $BOX =~ $BARE_BOX_NAME ]] || refuse "$BOX is not a bare box name, such as taldain or taldain.local."
}

require_hand_deployed_box() {
  local hand_deployed_box
  for hand_deployed_box in "${HAND_DEPLOYED_BOXES[@]}"; do
    [[ $(read_hostname) == "$hand_deployed_box" ]] && return
  done
  refuse "$BOX is not one of the boxes named for a hand-deployed purge."
}

require_whole_dump() {
  [[ -n $DUMP_FILE ]] || refuse "--yes needs --dump <file>, the box's newest database backup copied to this machine."
  [[ -f $DUMP_FILE ]] || refuse "there is no dump at $DUMP_FILE on this machine."
  [[ $(head --bytes "${#DUMP_SIGNATURE}" "$DUMP_FILE" | tr --delete '\0') == "$DUMP_SIGNATURE" ]] ||
    refuse "$DUMP_FILE is not a PostgreSQL custom-format dump."
  # Read to its end, as listing its contents would pass a dump cut short.
  docker run --rm --interactive --network none "$DUMP_READER_IMAGE" pg_restore --file=/dev/null <"$DUMP_FILE" ||
    refuse "$DUMP_FILE cannot be read to its end, so it is cut short or damaged."
  echo "$DUMP_FILE is a whole PostgreSQL dump."
}

require_same_dump_in_s3() {
  local checksum_in_s3
  [[ $DUMP_IN_S3 =~ $S3_ADDRESS ]] || refuse "--yes needs --dump-in-s3 <s3://bucket/key>, the same dump kept in S3."
  checksum_in_s3="$(aws s3 cp "$DUMP_IN_S3" - | read_checksum)" || refuse "$DUMP_IN_S3 cannot be read from S3."
  [[ $checksum_in_s3 == "$(read_checksum <"$DUMP_FILE")" ]] || refuse "$DUMP_IN_S3 does not hold the same bytes as $DUMP_FILE."
  echo "$DUMP_IN_S3 holds the same bytes."
}

read_checksum() {
  sha256sum | cut --delimiter=' ' --fields=1
}

read_hostname() {
  echo "${BOX%"$LOCAL_DOMAIN_SUFFIX"}"
}

refuse() {
  echo "refusing to purge: $1" >&2
  exit 1
}

usage_error() {
  echo "$USAGE" >&2
  exit 2
}

run_on_box() {
  ssh -o BatchMode=yes "$BOX" sudo -n bash -s -- "$1" "$(read_hostname)" <"$ON_BOX_SCRIPT"
}

# The script goes over first, so the terminal is free for sudo's password and the typed name.
run_hand_deployed_script_on_box() {
  local mode="$1" dump_checksum="${2:-}"
  trap remove_remote_script EXIT
  REMOTE_SCRIPT="$(print_hand_deployed_script | ssh -o BatchMode=yes "$BOX" 'script="$(mktemp)" && cat >"$script" && echo "$script"')"
  [[ $REMOTE_SCRIPT =~ $REMOTE_SCRIPT_PATH ]] || refuse "$BOX did not take the purge's script."
  ssh -q -tt -o BatchMode=yes "$BOX" sudo bash "$REMOTE_SCRIPT" "$mode" "$(read_hostname)" "$dump_checksum"
}

print_hand_deployed_script() {
  echo "IS_PURGE_LIBRARY=true"
  cat "$ON_BOX_SCRIPT" "$HAND_DEPLOYED_ON_BOX_SCRIPT"
}

remove_remote_script() {
  [[ ! $REMOTE_SCRIPT =~ $REMOTE_SCRIPT_PATH ]] || ssh -o BatchMode=yes "$BOX" rm -f "$REMOTE_SCRIPT" </dev/null || true
}

main "$@"
