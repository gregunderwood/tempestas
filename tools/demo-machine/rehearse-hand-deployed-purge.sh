#!/usr/bin/env bash
# tools/demo-machine/rehearse-hand-deployed-purge.sh plan|refusals|purge|part-way
# tools/demo-machine/rehearse-hand-deployed-purge.sh up|down|with-machine <command>...
# Runs purge-machine.sh --hand-deployed on a throwaway container laid out like elantris's hand deploy, and fails unless it does as
# documented. Needs Docker, and reaches no real machine: its ssh answers for the container only, and S3 is a folder.
# up leaves a container running, with-machine runs a command that reaches it, as for purge-hand-deployed-controller.steps, and down removes it.

set -euo pipefail
shopt -s inherit_errexit

readonly REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
readonly USAGE="Usage: tools/demo-machine/rehearse-hand-deployed-purge.sh plan|refusals|purge|part-way|up|down|with-machine <command>..."
readonly KEPT_MACHINE_FOLDER="$REPO_ROOT/dist/rehearsal-machine"
readonly PURGE="tools/demo-machine/purge-machine.sh"
readonly PASSWORD_PROMPT="password for"
readonly NAME_PROMPT="to purge it:"
readonly CONTROL_GIVEN_BACK="Running again: tempestas-server.service tempestas-agent.service."
readonly ONLY_AGENT_GIVEN_BACK="Running again: tempestas-agent.service."
readonly DUMP_IN_S3=s3://grow-history/rehearsal-machine.dump

source "$REPO_ROOT/tools/lib/console.sh"
source "$REPO_ROOT/tools/lib/rehearsal-machine.sh"

REHEARSAL_FOLDER=""
DUMP=""

main() {
  cd "$REPO_ROOT"
  case "${1:-}" in
    plan) with_throwaway_machine rehearse_plan ;;
    refusals) with_throwaway_machine rehearse_refusals ;;
    purge) with_throwaway_machine rehearse_purge ;;
    part-way) with_throwaway_machine rehearse_purge_after_one_cut_short ;;
    up) leave_machine_running ;;
    down) remove_rehearsal_machine "$KEPT_MACHINE_FOLDER" ;;
    with-machine) run_with_machine_left_running "${@:2}" ;;
    *)
      echo "$USAGE" >&2
      exit 2
      ;;
  esac
}

with_throwaway_machine() {
  REHEARSAL_FOLDER="$(mktemp -d)"
  trap 'remove_rehearsal_machine "$REHEARSAL_FOLDER"' EXIT
  build_and_reach_machine
  "$1"
}

leave_machine_running() {
  REHEARSAL_FOLDER="$KEPT_MACHINE_FOLDER"
  remove_rehearsal_machine "$REHEARSAL_FOLDER"
  build_and_reach_machine
}

run_with_machine_left_running() {
  [[ -d $KEPT_MACHINE_FOLDER ]] || fail "no container is running; bring one up first"
  PATH="$KEPT_MACHINE_FOLDER/bin:$PATH" exec "$@"
}

build_and_reach_machine() {
  DUMP="$REHEARSAL_FOLDER/rehearsal-machine.dump"
  echo "Building a throwaway container laid out like a hand-deployed controller..." >&2
  build_rehearsal_machine "$REHEARSAL_FOLDER"
  PATH="$REHEARSAL_FOLDER/bin:$PATH"
  wait_until_machine_answers || fail "the container does not answer over ssh"
}

rehearse_plan() {
  local before after
  before="$(fingerprint_machine)"
  say "The machine before: $before"
  run_purge_typing_password --hand-deployed "$MACHINE_NAME"
  after="$(fingerprint_machine)"
  say "The machine after:  $after"
  [[ $before == "$after" ]] || fail "the plain run changed the machine"
  echo "The same checksum of every file, running unit and database row: the plain run changed nothing."
}

rehearse_refusals() {
  local other_database_dump="$REHEARSAL_FOLDER/another.dump" cut_dump="$REHEARSAL_FOLDER/cut.dump"
  copy_newest_backup_off_the_machine
  head --bytes "$(($(stat --format %s "$DUMP") / 2))" "$DUMP" >"$cut_dump"
  run_as_root_in_machine 'cd / && runuser --user postgres -- pg_dump --format=custom postgres' >"$other_database_dump"
  aws s3 cp "$cut_dump" s3://grow-history/cut.dump >/dev/null
  aws s3 cp "$other_database_dump" s3://grow-history/another.dump >/dev/null

  say "Refused before the machine is reached"
  expect_refusal "no dump given" "needs --dump <file>" --yes "$MACHINE_NAME"
  expect_refusal "the dump is not on the laptop" "there is no dump" --yes --dump missing.dump --dump-in-s3 "$DUMP_IN_S3" "$MACHINE_NAME"
  expect_refusal "the dump is cut short" "cut short or damaged" --yes --dump "$cut_dump" --dump-in-s3 s3://grow-history/cut.dump "$MACHINE_NAME"
  expect_refusal "no S3 address given" "needs --dump-in-s3" --yes --dump "$DUMP" "$MACHINE_NAME"
  expect_refusal "the dump is not in S3" "cannot be read from S3" --yes --dump "$DUMP" --dump-in-s3 s3://grow-history/missing.dump "$MACHINE_NAME"
  expect_refusal "S3 holds other bytes" "does not hold the same bytes" --yes --dump "$DUMP" --dump-in-s3 s3://grow-history/cut.dump "$MACHINE_NAME"
  expect_refusal "the machine is not named for a hand-deployed purge" "not one of the controllers named" --yes --dump "$DUMP" --dump-in-s3 "$DUMP_IN_S3" another-machine

  say "Refused on the machine, with nothing deleted"
  expect_refusal_when "the machine answers by another name" "calls itself another-machine" 'hostname another-machine' "hostname $MACHINE_NAME"
  expect_refusal "the dump is another database's" "not this controller's newest backup" --yes --dump "$other_database_dump" --dump-in-s3 s3://grow-history/another.dump "$MACHINE_NAME"
  expect_refusal_when "the newest backup is two days old" "over a day old" \
    "touch --date '2 days ago' /var/backups/tempestas/*.dump" 'touch /var/backups/tempestas/*.dump'
  expect_refusal_when "the database has no backup on the machine" "has no backup" \
    'mv /var/backups/tempestas /var/backups/aside' 'mv /var/backups/aside /var/backups/tempestas'
  expect_refusal_when "PostgreSQL holds another database" "databases that are not tempestas's: orchard" \
    'cd / && runuser --user postgres -- createdb orchard' 'cd / && runuser --user postgres -- dropdb orchard'
  expect_refusal_when "a relay is on" "a relay is on (BCM 5)" \
    'echo lo >/dev/stand-in-pins/5' 'echo hi >/dev/stand-in-pins/5'
  expect_refusal_when "a relay comes on as the agent stops" "a relay came on while the controller was being stopped (BCM 5)" \
    'echo lo >/dev/stand-in-pins/level-at-stop' 'rm /dev/stand-in-pins/level-at-stop'
  expect_refusal_when "a relay cannot be read once the agent has stopped" "gave no level for BCM 5" \
    'echo unreadable >/dev/stand-in-pins/level-at-stop' 'rm /dev/stand-in-pins/level-at-stop'
  expect_refusal_when "the server was already stopped, and a relay comes on as the agent stops" "$ONLY_AGENT_GIVEN_BACK" \
    'systemctl stop tempestas-server && echo lo >/dev/stand-in-pins/level-at-stop' \
    'rm /dev/stand-in-pins/level-at-stop && systemctl start tempestas-server'
  expect_control_back_after_ctrl_c_as_the_agent_stops
  TYPED_NAME=yes expect_refusal_when "the machine's name is not typed" "was not typed" true true
}

rehearse_purge() {
  local kept_before
  # A leftover that is a link out of the home's leftovers: only the link may go.
  run_as_root_in_machine "rm -r /home/$MACHINE_LOGIN/mosq-stage && ln -s /home/$MACHINE_LOGIN/scd-venv /home/$MACHINE_LOGIN/mosq-stage"
  copy_newest_backup_off_the_machine
  kept_before="$(fingerprint_kept_paths)"
  run_confirmed_purge
  expect_kept "$kept_before"
  say "Restarting the machine"
  docker restart "$(<"$REHEARSAL_FOLDER/$CONTAINER_NAME_FILE")" >/dev/null
  wait_until_machine_answers || fail "the purged machine does not answer over ssh after a restart"
  echo "It answers over SSH: $(ssh "$MACHINE_NAME" 'hostname && pinctrl get 5')"
  expect_kept "$kept_before"
  say "Purging the blank machine again"
  run_confirmed_purge
  expect_kept "$kept_before"
}

rehearse_purge_after_one_cut_short() {
  local kept_before output
  copy_newest_backup_off_the_machine
  kept_before="$(fingerprint_kept_paths)"
  say "Leaving the machine as a purge cut short after its database went"
  run_as_root_in_machine "systemctl stop tempestas-server tempestas-agent
    rm -r /etc/systemd/system/tempestas-agent.service /home/$MACHINE_LOGIN/tempestas/etc /var/backups/tempestas
    DEBIAN_FRONTEND=noninteractive apt-get purge --yes 'postgresql*'" >/dev/null 2>&1
  expect_refusal "no dump given, though the database is gone" "needs --dump <file>" --yes "$MACHINE_NAME"
  output="$(run_confirmed_purge)" || {
    echo "$output"
    fail "the purge did not finish after one cut short"
  }
  echo "$output"
  [[ $output == *"can no longer be compared"* ]] || fail "the purge did not say the dump can no longer be compared"
  expect_kept "$kept_before"
}

expect_control_back_after_ctrl_c_as_the_agent_stops() {
  local agent_before container
  container="$(<"$REHEARSAL_FOLDER/$CONTAINER_NAME_FILE")"
  agent_before="$(read_agent_process)"
  CTRL_C_ONCE="docker exec $container systemctl is-active tempestas-agent | grep --quiet --line-regexp deactivating" \
    expect_refusal_when "Ctrl-C is pressed as the agent stops" "$CONTROL_GIVEN_BACK" \
    'echo 5 >/dev/stand-in-pins/seconds-to-stop' 'rm /dev/stand-in-pins/seconds-to-stop'
  [[ $(read_agent_process) != "$agent_before" ]] || fail "the agent never stopped, so Ctrl-C came too early"
  echo "  The agent had stopped, and runs again as a new process."
}

read_agent_process() {
  run_as_root_in_machine 'systemctl show --property MainPID --value tempestas-agent'
}

copy_newest_backup_off_the_machine() {
  run_as_root_in_machine 'cat "$(ls /var/backups/tempestas/*.dump | tail --lines 1)"' >"$DUMP"
  aws s3 cp "$DUMP" "$DUMP_IN_S3" >/dev/null
}

run_confirmed_purge() {
  run_purge_typing_password --hand-deployed --yes --dump "$DUMP" --dump-in-s3 "$DUMP_IN_S3" "$MACHINE_NAME"
}

run_purge_typing_password() {
  python3 "$REPO_ROOT/tools/lib/answer-prompts.py" ${CTRL_C_ONCE:+--ctrl-c-once "$CTRL_C_ONCE"} \
    "$PASSWORD_PROMPT" "$MACHINE_PASSWORD" "$NAME_PROMPT" "${TYPED_NAME:-$MACHINE_NAME}" -- "$PURGE" "$@"
}

expect_refusal_when() {
  local description="$1" expected_reason="$2" make_it_so="$3" put_it_back="$4"
  run_as_root_in_machine "$make_it_so"
  expect_refusal "$description" "$expected_reason" --yes --dump "$DUMP" --dump-in-s3 "$DUMP_IN_S3" "$MACHINE_NAME"
  run_as_root_in_machine "$put_it_back"
}

expect_refusal() {
  local description="$1" expected_reason="$2" before output refusal
  shift 2
  before="$(fingerprint_machine_or_say_it_is_gone)"
  if output="$(run_purge_typing_password --hand-deployed "$@")"; then
    echo "$output" >&2
    fail "the purge went ahead though $description"
  fi
  refusal="$(tr --delete '\r' <<<"${output//^C/}" | grep --extended-regexp '^(refusing to purge:|Nothing was deleted|Running again:|NOT running:)')" || refusal="$output"
  [[ $refusal == *"$expected_reason"* ]] || {
    echo "$output" >&2
    fail "the purge did not say \"$expected_reason\" when $description"
  }
  [[ $before == "$(fingerprint_machine_or_say_it_is_gone)" ]] || fail "the refusal changed the machine when $description"
  printf '\n%s\n  %s\n  The machine is unchanged.\n' "${description^}:" "$(sed '2,$s/^/  /' <<<"${refusal//"$REHEARSAL_FOLDER/"/}")"
}

fingerprint_machine_or_say_it_is_gone() {
  fingerprint_machine 2>/dev/null || echo "its database is gone"
}

expect_kept() {
  [[ $1 == "$(fingerprint_kept_paths)" ]] || fail "the purge changed something it says it keeps"
  echo "Unchanged: the network, Tailscale, SSH and its keys, the login and its sudo, config.txt, .nvm and the sensor scripts."
}

fail() {
  echo "rehearse-hand-deployed-purge: $1" >&2
  exit 1
}

main "$@"
