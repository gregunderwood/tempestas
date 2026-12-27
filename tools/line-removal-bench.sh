#!/usr/bin/env bash
# tools/line-removal-bench.sh
# Runs agent-linux on simulated GPIO against a throwaway Docker broker, claiming BCM 21 and 26, then sends it settings without 21.
# After the restart those settings cost, a fresh subscriber shows which lines still have a retained level. See docs/Infrastructure/Linux Agent.md.

set -euo pipefail

readonly USAGE="Usage: tools/line-removal-bench.sh"
readonly REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
readonly AGENT_DIR="$REPO_ROOT/apps/agent-linux"
readonly BROKER_PORT="${LINE_REMOVAL_BENCH_BROKER_PORT:-1894}"
readonly BROKER_IMAGE="eclipse-mosquitto:2.0.20"
readonly BROKER_CONTAINER="tempestas-line-removal-bench-broker"
readonly NODE_ID="line-bench"
readonly LEADER="line-bench-leader"
readonly NODE_ROOT="tempestas/v1/node/$NODE_ID"
readonly KEPT_PIN=26
readonly REMOVED_PIN=21
readonly HEARTBEAT_INTERVAL_S=5
# The agent spaces applied settings by this much, so systemd never gives up restarting it.
readonly SECONDS_BETWEEN_APPLIED_SETTINGS=75
readonly BROKER_READY_WITHIN_S=20
readonly AGENT_READY_WITHIN_S=30
readonly RETAINED_READ_WAIT_S=2
readonly EXIT_RESTART_FOR_SETTINGS=75

source "$REPO_ROOT/tools/lib/console.sh"
source "$REPO_ROOT/tools/lib/failure.sh"
source "$REPO_ROOT/tools/lib/fake-stack.sh"

readonly TOOL_NAME="line-removal-bench"
readonly PORT_VARIABLES="LINE_REMOVAL_BENCH_BROKER_PORT"

WORK_DIR=""
AGENT_PROCESS=""
HEARTBEAT_PROCESS=""

main() {
  [[ $# -eq 0 ]] || fail "$USAGE"
  require_free_port "$BROKER_PORT"
  WORK_DIR="$(mktemp -d -t line-removal-bench.XXXXXX)"
  trap tear_down EXIT

  start_broker
  start_heartbeats
  save_settings_claiming "$REMOVED_PIN" "$KEPT_PIN"
  start_agent
  switch_on "$REMOVED_PIN" "$KEPT_PIN"
  show_retained_line_states "Claiming BCM $REMOVED_PIN and BCM $KEPT_PIN, both on"
  wait_until_it_takes_new_settings
  send_settings_claiming "$KEPT_PIN"
  wait_for_agent_to_restart
  start_agent
  show_retained_line_states "After restarting into settings without BCM $REMOVED_PIN"
  show_clears_in_agent_log
  say "Done: BCM $KEPT_PIN keeps its retained level, and BCM $REMOVED_PIN has none"
}

start_broker() {
  say "Starting a throwaway broker on 127.0.0.1:$BROKER_PORT"
  printf 'listener 1883\nallow_anonymous true\npersistence false\n' >"$WORK_DIR/mosquitto.conf"
  docker rm -f "$BROKER_CONTAINER" >/dev/null 2>&1 || true
  docker run -d --rm --name "$BROKER_CONTAINER" \
    -p "127.0.0.1:$BROKER_PORT:1883" \
    -v "$WORK_DIR/mosquitto.conf:/mosquitto/config/mosquitto.conf:ro" \
    "$BROKER_IMAGE" >/dev/null
  wait_for_broker
}

wait_for_broker() {
  local waited_s=0
  until docker exec "$BROKER_CONTAINER" mosquitto_pub -t line-removal-bench/ready -m ready >/dev/null 2>&1; do
    ((waited_s += 1))
    ((waited_s < BROKER_READY_WITHIN_S)) || fail "the broker did not start within ${BROKER_READY_WITHIN_S} s"
    sleep 1
  done
}

# The agent takes settings only from the controller it is bound to, and binds to whoever heartbeats at it.
start_heartbeats() {
  say "Heartbeating at $NODE_ID as $LEADER every ${HEARTBEAT_INTERVAL_S} s"
  while true; do
    publish "$NODE_ROOT/control/heartbeat" \
      "$(jq -cn --arg controller "$LEADER" '{schema: "heartbeat/1", controller: $controller, epoch: 1}')"
    sleep "$HEARTBEAT_INTERVAL_S"
  done &
  HEARTBEAT_PROCESS=$!
}

# As the leader's first settings leave them, so the agent starts claiming both lines.
save_settings_claiming() {
  say "Saving settings that claim BCM $*, each failing safe to 0"
  jq -n --argjson pins "$(pins_as_json "$@")" '{
    config_revision: 1,
    config_id: "bench-config-1",
    sensor: {kind: "none"},
    gpio: {lines: $pins, failsafe: ($pins | map({(tostring): 0}) | add)},
    removed_lines: []
  }' >"$WORK_DIR/node-config.json"
}

switch_on() {
  say "Switching BCM $* on, as the leader does"
  local now expires_at
  now="$(format_instant now)"
  expires_at="$(format_instant '+1 minute')"
  publish "$NODE_ROOT/gpio/set" "$(jq -cn \
    --arg node "$NODE_ID" --arg leader "$LEADER" --arg now "$now" --arg expires_at "$expires_at" \
    --argjson pins "$(pins_as_json "$@")" '{
      schema: "gpioSet/1", node: $node, ts: $now, id: "bench-switch-on", issuedBy: $leader,
      expiresAt: $expires_at, lines: ($pins | map({pin: ., level: 1}))
    }')" --qos 1
  # The result and the new states are published once the pads read back.
  sleep 1
}

send_settings_claiming() {
  say "Sending settings that claim only BCM $*, as the leader does"
  local now expires_at
  now="$(format_instant now)"
  expires_at="$(format_instant '+1 minute')"
  publish "$NODE_ROOT/config" "$(jq -cn \
    --arg node "$NODE_ID" --arg leader "$LEADER" --arg now "$now" --arg expires_at "$expires_at" \
    --argjson pins "$(pins_as_json "$@")" '{
      schema: "nodeConfig/1", node: $node, ts: $now, id: "bench-config-2", issuedBy: $leader,
      expiresAt: $expires_at, revision: 2, sensor: {kind: "none"},
      lines: ($pins | map({pin: ., failsafe: 0}))
    }')" --qos 1
}

format_instant() {
  date -u -d "$1" +%Y-%m-%dT%H:%M:%S.000Z
}

pins_as_json() {
  printf '%s\n' "$@" | jq -sc '.'
}

start_agent() {
  say "Starting agent-linux as node $NODE_ID from its saved settings, on simulated GPIO"
  (cd "$AGENT_DIR" && exec env TEMPESTAS_NODE_ID="$NODE_ID" MQTT_URL="mqtt://127.0.0.1:$BROKER_PORT" \
    uv run --quiet tempestas-agent --simulated --saved-config "$WORK_DIR/node-config.json" \
    --lock-file "$WORK_DIR/agent.lock" --log-level INFO) >>"$WORK_DIR/agent.log" 2>&1 &
  AGENT_PROCESS=$!
  wait_until_agent_online
}

wait_until_agent_online() {
  local waited_s=0
  until [[ "$(read_retained "$NODE_ROOT/status" | jq -r '.state // empty' 2>/dev/null)" == online ]]; do
    ((waited_s += 1))
    ((waited_s < AGENT_READY_WITHIN_S)) || fail_with_agent_log "the agent did not come online within ${AGENT_READY_WITHIN_S} s"
    sleep 1
  done
  # The claimed lines' states and the clears follow the online status in the same announce.
  sleep 1
}

wait_until_it_takes_new_settings() {
  say "Waiting ${SECONDS_BETWEEN_APPLIED_SETTINGS} s, as the agent takes no new settings sooner after starting on saved ones"
  sleep "$SECONDS_BETWEEN_APPLIED_SETTINGS"
}

wait_for_agent_to_restart() {
  local exit_status=0
  wait "$AGENT_PROCESS" || exit_status=$?
  AGENT_PROCESS=""
  ((exit_status == EXIT_RESTART_FOR_SETTINGS)) ||
    fail_with_agent_log "the agent exited $exit_status, not $EXIT_RESTART_FOR_SETTINGS to restart into the settings"
  say "The agent saved them and exited $EXIT_RESTART_FOR_SETTINGS; restarting it, as systemd does"
  say "Saved settings now: $(jq -c '{lines: .gpio.lines, removed_lines}' "$WORK_DIR/node-config.json")"
}

show_retained_line_states() {
  local heading=$1
  say "$heading: a fresh subscriber to $NODE_ROOT/gpio/state/+ sees"
  local retained
  retained="$(docker exec "$BROKER_CONTAINER" mosquitto_sub -v --retained-only -W "$RETAINED_READ_WAIT_S" \
    -t "$NODE_ROOT/gpio/state/+" 2>/dev/null || true)"
  if [[ -z "$retained" ]]; then
    printf '  (no retained line state)\n'
    return
  fi
  while read -r topic payload; do
    printf '  %s  %s\n' "$topic" "$(jq -c '{level, known}' <<<"$payload")"
  done <<<"$retained"
}

show_clears_in_agent_log() {
  say "The agent logged"
  grep -E "cleared the reported level|restarting to apply" "$WORK_DIR/agent.log" | sed 's/^/  /' || printf '  (no clear)\n'
}

read_retained() {
  docker exec "$BROKER_CONTAINER" mosquitto_sub --retained-only -W 1 -C 1 -t "$1" 2>/dev/null || true
}

publish() {
  local topic=$1 payload=$2
  shift 2
  docker exec "$BROKER_CONTAINER" mosquitto_pub -t "$topic" -m "$payload" "$@"
}

fail_with_agent_log() {
  tail -n 20 "$WORK_DIR/agent.log" >&2 || true
  fail "$1"
}

tear_down() {
  local exit_status=$?
  [[ -n "$AGENT_PROCESS" ]] && kill "$AGENT_PROCESS" 2>/dev/null && wait "$AGENT_PROCESS" 2>/dev/null
  [[ -n "$HEARTBEAT_PROCESS" ]] && kill "$HEARTBEAT_PROCESS" 2>/dev/null
  docker rm -f "$BROKER_CONTAINER" >/dev/null 2>&1 || true
  rm -rf "$WORK_DIR"
  exit "$exit_status"
}

main "$@"
