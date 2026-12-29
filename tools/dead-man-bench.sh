#!/usr/bin/env bash
# tools/dead-man-bench.sh
# Runs agent-linux on simulated GPIO against a throwaway Docker broker, claiming the pumphouse board's BCM 5 and 6, and sends it a dead-man.
# Stops the leader's heartbeats and prints each line's level until the lines go to their cut-off levels, before and after a restart. See docs/Infrastructure/Linux Agent.md.

set -euo pipefail

readonly USAGE="Usage: tools/dead-man-bench.sh [--full]   (--full holds for the pumphouse's 600 s instead of 60 s)"
readonly REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
readonly BENCH_NAME="dead-man-bench"
readonly BROKER_PORT="${DEAD_MAN_BENCH_BROKER_PORT:-1895}"
readonly NODE_ID="dead-man-bench"
readonly LEADER="dead-man-bench-leader"
readonly LOAD_PINS=(5 6)
readonly SHORT_DEAD_MAN_S=60
readonly FULL_DEAD_MAN_S=600
readonly DEFAULT_DEAD_MAN_S=30
readonly LOOK_BEFORE_S=5
# The agent looks at its dead-man once per 10 s sample interval, so it acts up to that much late.
readonly LOOK_AFTER_S=15

readonly TOOL_NAME="$BENCH_NAME"
readonly PORT_VARIABLES="DEAD_MAN_BENCH_BROKER_PORT"

source "$REPO_ROOT/tools/lib/console.sh"
source "$REPO_ROOT/tools/lib/failure.sh"
source "$REPO_ROOT/tools/lib/fake-stack.sh"
source "$REPO_ROOT/tools/lib/agent-bench.sh"

DEAD_MAN_S="$SHORT_DEAD_MAN_S"

main() {
  read_options "$@"
  start_bench
  record_hellos
  save_settings_without_dead_man
  start_agent
  expect_running_dead_man "$DEFAULT_DEAD_MAN_S"
  wait_until_it_takes_new_settings
  send_settings_with_dead_man
  wait_for_agent_to_restart
  start_agent
  expect_running_dead_man "$DEAD_MAN_S"
  prove_lines_hold_then_go_to_cut_off

  start_heartbeats
  restart_with_the_controller_down
  start_heartbeats
  prove_lines_hold_then_go_to_cut_off
  say "Done: the lines held for ${DEAD_MAN_S} s and then went to level 1, both before and after a restart from saved settings"
}

read_options() {
  [[ $# -le 1 ]] || fail "$USAGE"
  case "${1:-}" in
    "") ;;
    --full) DEAD_MAN_S="$FULL_DEAD_MAN_S" ;;
    *) fail "$USAGE" ;;
  esac
}

# A hello is not retained, so it is kept as it arrives; the subscriber ends with the broker.
record_hellos() {
  docker exec "$BENCH_BROKER_CONTAINER" mosquitto_sub -t "$NODE_ROOT/hello" >"$WORK_DIR/hellos.jsonl" 2>/dev/null &
}

save_settings_without_dead_man() {
  say "Saving settings that claim BCM ${LOAD_PINS[*]}, each cut off at level 1, with no dead-man chosen"
  jq -n --argjson pins "$(pins_as_json "${LOAD_PINS[@]}")" '{
    config_revision: 1,
    config_id: "bench-config-1",
    sensor: {kind: "none"},
    gpio: {lines: $pins, failsafe: ($pins | map({(tostring): 1}) | add)},
    removed_lines: []
  }' >"$WORK_DIR/node-config.json"
}

send_settings_with_dead_man() {
  say "Sending the same lines with a dead-man of ${DEAD_MAN_S} s, as the leader does"
  local now expires_at
  now="$(format_instant now)"
  expires_at="$(format_instant '+1 minute')"
  publish "$NODE_ROOT/config" "$(jq -cn \
    --arg node "$NODE_ID" --arg leader "$LEADER" --arg now "$now" --arg expires_at "$expires_at" \
    --argjson pins "$(pins_as_json "${LOAD_PINS[@]}")" --argjson dead_man_s "$DEAD_MAN_S" '{
      schema: "nodeConfig/1", node: $node, ts: $now, id: "bench-config-2", issuedBy: $leader,
      expiresAt: $expires_at, revision: 2, sensor: {kind: "none"},
      lines: ($pins | map({pin: ., failsafe: 1})), deadManS: $dead_man_s
    }')" --qos 1
}

prove_lines_hold_then_go_to_cut_off() {
  switch_lines_off_then_silence_controller
  local stopped_at=$SECONDS
  expect_lines_at_after "$((DEFAULT_DEAD_MAN_S + LOOK_AFTER_S))" 0 "$stopped_at"
  expect_lines_at_after "$((DEAD_MAN_S - LOOK_BEFORE_S))" 0 "$stopped_at"
  expect_lines_at_after "$((DEAD_MAN_S + LOOK_AFTER_S))" 1 "$stopped_at"
}

restart_with_the_controller_down() {
  switch_lines_off_then_silence_controller
  say "Restarting the agent from its saved settings, with the controller down"
  stop_agent
  start_agent
  expect_running_dead_man "$DEAD_MAN_S"
  show_lines_after_restart
}

# Simulated GPIO claims a line without driving it, unlike a real pad, so its level is unknown here.
show_lines_after_restart() {
  local pin
  for pin in "${LOAD_PINS[@]}"; do
    say "At once: BCM $pin is $(read_retained "$NODE_ROOT/gpio/state/$pin" | jq -r 'if .known then "at level \(.level)" else "claimed and not driven" end')"
  done
  say "A real pad is claimed at its cut-off level: apps/agent-linux/tests/test_gpio.py holds that"
}

switch_lines_off_then_silence_controller() {
  wait_for_a_heartbeat
  switch_lines 0 "${LOAD_PINS[@]}"
  expect_lines_at 0 "Under the leader"
  stop_heartbeats
}

wait_for_a_heartbeat() {
  sleep "$((HEARTBEAT_INTERVAL_S + 1))"
}

# One last heartbeat, so the time held is counted from a known moment.
stop_heartbeats() {
  kill "$HEARTBEAT_PROCESS"
  wait "$HEARTBEAT_PROCESS" 2>/dev/null || true
  HEARTBEAT_PROCESS=""
  send_heartbeat
  say "Sent the last heartbeat; the controller is now silent"
}

stop_agent() {
  kill "$AGENT_PROCESS"
  wait "$AGENT_PROCESS" 2>/dev/null || true
  AGENT_PROCESS=""
}

expect_lines_at_after() {
  local seconds=$1 expected_level=$2 stopped_at=$3
  sleep "$((stopped_at + seconds - SECONDS))"
  expect_lines_at "$expected_level" "${seconds} s after the last heartbeat"
}

expect_lines_at() {
  local expected_level=$1 moment=$2 pin level
  for pin in "${LOAD_PINS[@]}"; do
    level="$(read_retained "$NODE_ROOT/gpio/state/$pin" | jq -r '.level')"
    say "$moment: BCM $pin reads level $level"
    [[ "$level" == "$expected_level" ]] || fail_with_agent_log "BCM $pin should read $expected_level"
  done
}

expect_running_dead_man() {
  local expected_s=$1 reported_s
  reported_s="$(tail -n 1 "$WORK_DIR/hellos.jsonl" | jq -r '.deadManS * 1')"
  say "The node's hello reports deadManS $reported_s"
  [[ "$reported_s" == "$expected_s" ]] || fail_with_agent_log "the node should report $expected_s"
}

main "$@"
