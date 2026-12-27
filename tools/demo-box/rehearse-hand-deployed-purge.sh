#!/usr/bin/env bash
# tools/demo-box/rehearse-hand-deployed-purge.sh plan|refusals|purge|part-way
# tools/demo-box/rehearse-hand-deployed-purge.sh up|down|with-box <command>...
# Runs purge-box.sh --hand-deployed on a throwaway container laid out like elantris's hand deploy, and fails unless it does as
# documented. Needs Docker, and reaches no real box: its ssh answers for the container only, and S3 is a folder.
# up leaves a container running, with-box runs a command that reaches it, as for purge-hand-deployed-box.steps, and down removes it.

set -euo pipefail
shopt -s inherit_errexit

readonly REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
readonly USAGE="Usage: tools/demo-box/rehearse-hand-deployed-purge.sh plan|refusals|purge|part-way|up|down|with-box <command>..."
readonly KEPT_BOX_FOLDER="$REPO_ROOT/dist/rehearsal-box"
readonly PURGE="tools/demo-box/purge-box.sh"
readonly PASSWORD_PROMPT="password for"
readonly NAME_PROMPT="to purge it:"
readonly CONTROL_GIVEN_BACK="Running again: tempestas-server.service tempestas-agent.service."
readonly ONLY_AGENT_GIVEN_BACK="Running again: tempestas-agent.service."
readonly DUMP_IN_S3=s3://grow-history/rehearsal-box.dump

source "$REPO_ROOT/tools/lib/console.sh"
source "$REPO_ROOT/tools/lib/rehearsal-box.sh"

REHEARSAL_FOLDER=""
DUMP=""

main() {
  cd "$REPO_ROOT"
  case "${1:-}" in
    plan) with_throwaway_box rehearse_plan ;;
    refusals) with_throwaway_box rehearse_refusals ;;
    purge) with_throwaway_box rehearse_purge ;;
    part-way) with_throwaway_box rehearse_purge_after_one_cut_short ;;
    up) leave_box_running ;;
    down) remove_rehearsal_box "$KEPT_BOX_FOLDER" ;;
    with-box) run_with_box_left_running "${@:2}" ;;
    *)
      echo "$USAGE" >&2
      exit 2
      ;;
  esac
}

with_throwaway_box() {
  REHEARSAL_FOLDER="$(mktemp -d)"
  trap 'remove_rehearsal_box "$REHEARSAL_FOLDER"' EXIT
  build_and_reach_box
  "$1"
}

leave_box_running() {
  REHEARSAL_FOLDER="$KEPT_BOX_FOLDER"
  remove_rehearsal_box "$REHEARSAL_FOLDER"
  build_and_reach_box
}

run_with_box_left_running() {
  [[ -d $KEPT_BOX_FOLDER ]] || fail "no container is running; bring one up first"
  PATH="$KEPT_BOX_FOLDER/bin:$PATH" exec "$@"
}

build_and_reach_box() {
  DUMP="$REHEARSAL_FOLDER/rehearsal-box.dump"
  echo "Building a throwaway container laid out like a hand-deployed box..." >&2
  build_rehearsal_box "$REHEARSAL_FOLDER"
  PATH="$REHEARSAL_FOLDER/bin:$PATH"
  wait_until_box_answers || fail "the container does not answer over ssh"
}

rehearse_plan() {
  local before after
  before="$(fingerprint_box)"
  say "The box before: $before"
  run_purge_typing_password --hand-deployed "$BOX_NAME"
  after="$(fingerprint_box)"
  say "The box after:  $after"
  [[ $before == "$after" ]] || fail "the plain run changed the box"
  echo "The same checksum of every file, running unit and database row: the plain run changed nothing."
}

rehearse_refusals() {
  local other_database_dump="$REHEARSAL_FOLDER/another.dump" cut_dump="$REHEARSAL_FOLDER/cut.dump"
  copy_newest_backup_off_the_box
  head --bytes "$(($(stat --format %s "$DUMP") / 2))" "$DUMP" >"$cut_dump"
  run_as_root_in_box 'cd / && runuser --user postgres -- pg_dump --format=custom postgres' >"$other_database_dump"
  aws s3 cp "$cut_dump" s3://grow-history/cut.dump >/dev/null
  aws s3 cp "$other_database_dump" s3://grow-history/another.dump >/dev/null

  say "Refused before the box is reached"
  expect_refusal "no dump given" "needs --dump <file>" --yes "$BOX_NAME"
  expect_refusal "the dump is not on the laptop" "there is no dump" --yes --dump missing.dump --dump-in-s3 "$DUMP_IN_S3" "$BOX_NAME"
  expect_refusal "the dump is cut short" "cut short or damaged" --yes --dump "$cut_dump" --dump-in-s3 s3://grow-history/cut.dump "$BOX_NAME"
  expect_refusal "no S3 address given" "needs --dump-in-s3" --yes --dump "$DUMP" "$BOX_NAME"
  expect_refusal "the dump is not in S3" "cannot be read from S3" --yes --dump "$DUMP" --dump-in-s3 s3://grow-history/missing.dump "$BOX_NAME"
  expect_refusal "S3 holds other bytes" "does not hold the same bytes" --yes --dump "$DUMP" --dump-in-s3 s3://grow-history/cut.dump "$BOX_NAME"
  expect_refusal "the box is not named for a hand-deployed purge" "not one of the boxes named" --yes --dump "$DUMP" --dump-in-s3 "$DUMP_IN_S3" another-box

  say "Refused on the box, with nothing deleted"
  expect_refusal_when "the box answers by another name" "calls itself another-box" 'hostname another-box' "hostname $BOX_NAME"
  expect_refusal "the dump is another database's" "not this box's newest backup" --yes --dump "$other_database_dump" --dump-in-s3 s3://grow-history/another.dump "$BOX_NAME"
  expect_refusal_when "the newest backup is two days old" "over a day old" \
    "touch --date '2 days ago' /var/backups/tempestas/*.dump" 'touch /var/backups/tempestas/*.dump'
  expect_refusal_when "the database has no backup on the box" "has no backup" \
    'mv /var/backups/tempestas /var/backups/aside' 'mv /var/backups/aside /var/backups/tempestas'
  expect_refusal_when "PostgreSQL holds another database" "databases that are not tempestas's: orchard" \
    'cd / && runuser --user postgres -- createdb orchard' 'cd / && runuser --user postgres -- dropdb orchard'
  expect_refusal_when "a relay is on" "a relay is on (BCM 5)" \
    'echo lo >/dev/stand-in-pins/5' 'echo hi >/dev/stand-in-pins/5'
  expect_refusal_when "a relay comes on as the agent stops" "a relay came on while the box was being stopped (BCM 5)" \
    'echo lo >/dev/stand-in-pins/level-at-stop' 'rm /dev/stand-in-pins/level-at-stop'
  expect_refusal_when "a relay cannot be read once the agent has stopped" "gave no level for BCM 5" \
    'echo unreadable >/dev/stand-in-pins/level-at-stop' 'rm /dev/stand-in-pins/level-at-stop'
  expect_refusal_when "the server was already stopped, and a relay comes on as the agent stops" "$ONLY_AGENT_GIVEN_BACK" \
    'systemctl stop tempestas-server && echo lo >/dev/stand-in-pins/level-at-stop' \
    'rm /dev/stand-in-pins/level-at-stop && systemctl start tempestas-server'
  expect_control_back_after_ctrl_c_as_the_agent_stops
  TYPED_NAME=yes expect_refusal_when "the box's name is not typed" "was not typed" true true
}

rehearse_purge() {
  local kept_before
  # A leftover that is a link out of the home's leftovers: only the link may go.
  run_as_root_in_box "rm -r /home/$BOX_LOGIN/mosq-stage && ln -s /home/$BOX_LOGIN/scd-venv /home/$BOX_LOGIN/mosq-stage"
  copy_newest_backup_off_the_box
  kept_before="$(fingerprint_kept_paths)"
  run_confirmed_purge
  expect_kept "$kept_before"
  say "Restarting the box"
  docker restart "$(<"$REHEARSAL_FOLDER/$CONTAINER_NAME_FILE")" >/dev/null
  wait_until_box_answers || fail "the purged box does not answer over ssh after a restart"
  echo "It answers over SSH: $(ssh "$BOX_NAME" 'hostname && pinctrl get 5')"
  expect_kept "$kept_before"
  say "Purging the blank box again"
  run_confirmed_purge
  expect_kept "$kept_before"
}

rehearse_purge_after_one_cut_short() {
  local kept_before output
  copy_newest_backup_off_the_box
  kept_before="$(fingerprint_kept_paths)"
  say "Leaving the box as a purge cut short after its database went"
  run_as_root_in_box "systemctl stop tempestas-server tempestas-agent
    rm -r /etc/systemd/system/tempestas-agent.service /home/$BOX_LOGIN/tempestas/etc /var/backups/tempestas
    DEBIAN_FRONTEND=noninteractive apt-get purge --yes 'postgresql*'" >/dev/null 2>&1
  expect_refusal "no dump given, though the database is gone" "needs --dump <file>" --yes "$BOX_NAME"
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
  run_as_root_in_box 'systemctl show --property MainPID --value tempestas-agent'
}

copy_newest_backup_off_the_box() {
  run_as_root_in_box 'cat "$(ls /var/backups/tempestas/*.dump | tail --lines 1)"' >"$DUMP"
  aws s3 cp "$DUMP" "$DUMP_IN_S3" >/dev/null
}

run_confirmed_purge() {
  run_purge_typing_password --hand-deployed --yes --dump "$DUMP" --dump-in-s3 "$DUMP_IN_S3" "$BOX_NAME"
}

run_purge_typing_password() {
  python3 "$REPO_ROOT/tools/lib/answer-prompts.py" ${CTRL_C_ONCE:+--ctrl-c-once "$CTRL_C_ONCE"} \
    "$PASSWORD_PROMPT" "$BOX_PASSWORD" "$NAME_PROMPT" "${TYPED_NAME:-$BOX_NAME}" -- "$PURGE" "$@"
}

expect_refusal_when() {
  local description="$1" expected_reason="$2" make_it_so="$3" put_it_back="$4"
  run_as_root_in_box "$make_it_so"
  expect_refusal "$description" "$expected_reason" --yes --dump "$DUMP" --dump-in-s3 "$DUMP_IN_S3" "$BOX_NAME"
  run_as_root_in_box "$put_it_back"
}

expect_refusal() {
  local description="$1" expected_reason="$2" before output refusal
  shift 2
  before="$(fingerprint_box_or_say_it_is_gone)"
  if output="$(run_purge_typing_password --hand-deployed "$@")"; then
    echo "$output" >&2
    fail "the purge went ahead though $description"
  fi
  refusal="$(tr --delete '\r' <<<"${output//^C/}" | grep --extended-regexp '^(refusing to purge:|Nothing was deleted|Running again:|NOT running:)')" || refusal="$output"
  [[ $refusal == *"$expected_reason"* ]] || {
    echo "$output" >&2
    fail "the purge did not say \"$expected_reason\" when $description"
  }
  [[ $before == "$(fingerprint_box_or_say_it_is_gone)" ]] || fail "the refusal changed the box when $description"
  printf '\n%s\n  %s\n  The box is unchanged.\n' "${description^}:" "$(sed '2,$s/^/  /' <<<"${refusal//"$REHEARSAL_FOLDER/"/}")"
}

fingerprint_box_or_say_it_is_gone() {
  fingerprint_box 2>/dev/null || echo "its database is gone"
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
