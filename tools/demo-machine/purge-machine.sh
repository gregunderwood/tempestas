#!/usr/bin/env bash
# tools/demo-machine/purge-machine.sh [--yes] <dev machine>
# tools/demo-machine/purge-machine.sh --hand-deployed [--yes --dump <file> --dump-in-s3 <s3://bucket/key>] <hand-deployed controller>
# Wipes a machine back to a blank Pi: shows what it would take away, and with --yes purges it and checks it is blank.
# A hand-deployed controller is purged only with its database dump proved to be here and in S3, and its name typed.

set -euo pipefail
shopt -s inherit_errexit

readonly REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
readonly USAGE="Usage: tools/demo-machine/purge-machine.sh [--yes] <dev machine>
       tools/demo-machine/purge-machine.sh --hand-deployed [--yes --dump <file> --dump-in-s3 <s3://bucket/key>] <hand-deployed controller>"
readonly ON_MACHINE_SCRIPT="$REPO_ROOT/tools/demo-machine/purge-on-machine.sh"
readonly HAND_DEPLOYED_ON_CONTROLLER_SCRIPT="$REPO_ROOT/tools/demo-machine/purge-hand-deployed-on-controller.sh"
readonly DEV_MACHINE_CHECK="$REPO_ROOT/tools/demo-machine/require-dev-machine.mjs"
readonly BARE_MACHINE_NAME='^[a-z0-9][a-z0-9-]*(\.local)?$'
readonly LOCAL_DOMAIN_SUFFIX=.local
# The live controller, and the throwaway container rehearse-hand-deployed-purge.sh builds.
readonly HAND_DEPLOYED_CONTROLLERS=(elantris rehearsal-machine)
readonly DUMP_READER_IMAGE=postgres:17
readonly DUMP_SIGNATURE=PGDMP
readonly S3_ADDRESS='^s3://[^/]+/.+$'
readonly REMOTE_SCRIPT_PATH='^/tmp/[A-Za-z0-9._-]+$'

source "$REPO_ROOT/tools/lib/console.sh"

MACHINE=""
IS_CONFIRMED=false
IS_HAND_DEPLOYED=false
DUMP_FILE=""
DUMP_IN_S3=""
REMOTE_SCRIPT=""

main() {
  read_arguments "$@"
  require_bare_machine_name
  if [[ $IS_HAND_DEPLOYED == true ]]; then purge_hand_deployed_controller; else purge_dev_machine; fi
}

purge_dev_machine() {
  "$REPO_ROOT/tools/with-ptah.sh" node "$DEV_MACHINE_CHECK" "$MACHINE"
  say "What purging $MACHINE takes away"
  run_on_machine plan
  if [[ $IS_CONFIRMED != true ]]; then
    echo
    echo "Nothing changed. Run again with --yes to purge $MACHINE."
    return
  fi
  say "Purging $MACHINE"
  run_on_machine purge
  say "Checking that $MACHINE is blank"
  run_on_machine check-blank
}

purge_hand_deployed_controller() {
  require_hand_deployed_controller
  if [[ $IS_CONFIRMED != true ]]; then
    say "What purging $MACHINE takes away"
    run_hand_deployed_script_on_controller plan
    echo
    echo "Nothing changed. To purge $MACHINE, run again with --yes, --dump <file> for its newest database backup copied here,"
    echo "and --dump-in-s3 <s3://bucket/key> for the same file in S3. The backup must be under a day old."
    return
  fi
  say "Checking that the database dump is whole, here and in S3"
  require_whole_dump
  require_same_dump_in_s3
  say "What purging $MACHINE takes away"
  run_hand_deployed_script_on_controller purge "$(read_checksum <"$DUMP_FILE")"
  echo
  echo "Restart $MACHINE, then check that it still answers over SSH."
}

read_arguments() {
  while (($# > 0)); do
    case "$1" in
      --yes) IS_CONFIRMED=true ;;
      --hand-deployed) IS_HAND_DEPLOYED=true ;;
      --dump) DUMP_FILE="${2:-}"; shift ;;
      --dump-in-s3) DUMP_IN_S3="${2:-}"; shift ;;
      -*) usage_error ;;
      *) [[ -z $MACHINE ]] || usage_error; MACHINE="$1" ;;
    esac
    shift || usage_error
  done
  [[ -n $MACHINE ]] || usage_error
  if [[ -n $DUMP_FILE$DUMP_IN_S3 ]]; then
    [[ $IS_HAND_DEPLOYED == true && $IS_CONFIRMED == true ]] || usage_error
  fi
}

require_bare_machine_name() {
  [[ $MACHINE =~ $BARE_MACHINE_NAME ]] || refuse "$MACHINE is not a bare machine name, such as taldain or taldain.local."
}

require_hand_deployed_controller() {
  local hand_deployed_controller
  for hand_deployed_controller in "${HAND_DEPLOYED_CONTROLLERS[@]}"; do
    [[ $(read_hostname) == "$hand_deployed_controller" ]] && return
  done
  refuse "$MACHINE is not one of the controllers named for a hand-deployed purge."
}

require_whole_dump() {
  [[ -n $DUMP_FILE ]] || refuse "--yes needs --dump <file>, the controller's newest database backup copied to this machine."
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
  echo "${MACHINE%"$LOCAL_DOMAIN_SUFFIX"}"
}

refuse() {
  echo "refusing to purge: $1" >&2
  exit 1
}

usage_error() {
  echo "$USAGE" >&2
  exit 2
}

run_on_machine() {
  ssh -o BatchMode=yes "$MACHINE" sudo -n bash -s -- "$1" "$(read_hostname)" <"$ON_MACHINE_SCRIPT"
}

# The script goes over first, so the terminal is free for sudo's password and the typed name.
run_hand_deployed_script_on_controller() {
  local mode="$1" dump_checksum="${2:-}"
  trap remove_remote_script EXIT
  REMOTE_SCRIPT="$(print_hand_deployed_script | ssh -o BatchMode=yes "$MACHINE" 'script="$(mktemp)" && cat >"$script" && echo "$script"')"
  [[ $REMOTE_SCRIPT =~ $REMOTE_SCRIPT_PATH ]] || refuse "$MACHINE did not take the purge's script."
  ssh -q -tt -o BatchMode=yes "$MACHINE" sudo bash "$REMOTE_SCRIPT" "$mode" "$(read_hostname)" "$dump_checksum"
}

print_hand_deployed_script() {
  echo "IS_PURGE_LIBRARY=true"
  cat "$ON_MACHINE_SCRIPT" "$HAND_DEPLOYED_ON_CONTROLLER_SCRIPT"
}

remove_remote_script() {
  [[ ! $REMOTE_SCRIPT =~ $REMOTE_SCRIPT_PATH ]] || ssh -o BatchMode=yes "$MACHINE" rm -f "$REMOTE_SCRIPT" </dev/null || true
}

main "$@"
