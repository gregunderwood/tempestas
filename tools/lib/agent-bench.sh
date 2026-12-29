# tools/lib/agent-bench.sh
# Runs the real agent-linux on simulated GPIO against a throwaway Docker broker, playing the leader to it. Sourced by the agent benches.
# The caller sets REPO_ROOT, BENCH_NAME, BROKER_PORT, NODE_ID and LEADER first, and sources console.sh, failure.sh and fake-stack.sh.

readonly AGENT_DIR="$REPO_ROOT/apps/agent-linux"
readonly BROKER_IMAGE="eclipse-mosquitto:2.0.20"
readonly BENCH_BROKER_CONTAINER="tempestas-$BENCH_NAME-broker"
readonly NODE_ROOT="tempestas/v1/node/$NODE_ID"
readonly HEARTBEAT_INTERVAL_S=5
# The agent spaces applied settings by this much, so systemd never gives up restarting it.
readonly SECONDS_BETWEEN_APPLIED_SETTINGS=75
readonly BROKER_READY_WITHIN_S=20
readonly AGENT_READY_WITHIN_S=30
readonly EXIT_RESTART_FOR_SETTINGS=75

WORK_DIR=""
AGENT_PROCESS=""
HEARTBEAT_PROCESS=""

start_bench() {
  require_free_port "$BROKER_PORT"
  WORK_DIR="$(mktemp -d -t "$BENCH_NAME.XXXXXX")"
  trap tear_down EXIT
  start_broker
  start_heartbeats
}

start_broker() {
  say "Starting a throwaway broker on 127.0.0.1:$BROKER_PORT"
  printf 'listener 1883\nallow_anonymous true\npersistence false\n' >"$WORK_DIR/mosquitto.conf"
  docker rm -f "$BENCH_BROKER_CONTAINER" >/dev/null 2>&1 || true
  docker run -d --rm --name "$BENCH_BROKER_CONTAINER" \
    -p "127.0.0.1:$BROKER_PORT:1883" \
    -v "$WORK_DIR/mosquitto.conf:/mosquitto/config/mosquitto.conf:ro" \
    "$BROKER_IMAGE" >/dev/null
  wait_for_broker
}

wait_for_broker() {
  local waited_s=0
  until docker exec "$BENCH_BROKER_CONTAINER" mosquitto_pub -t agent-bench/ready -m ready >/dev/null 2>&1; do
    ((waited_s += 1))
    ((waited_s < BROKER_READY_WITHIN_S)) || fail "the broker did not start within ${BROKER_READY_WITHIN_S} s"
    sleep 1
  done
}

# The agent takes settings only from the controller it is bound to, and binds to whoever heartbeats at it.
start_heartbeats() {
  say "Heartbeating at $NODE_ID as $LEADER every ${HEARTBEAT_INTERVAL_S} s"
  while true; do
    send_heartbeat
    sleep "$HEARTBEAT_INTERVAL_S"
  done &
  HEARTBEAT_PROCESS=$!
}

send_heartbeat() {
  publish "$NODE_ROOT/control/heartbeat" \
    "$(jq -cn --arg controller "$LEADER" '{schema: "heartbeat/1", controller: $controller, epoch: 1}')"
}

switch_lines() {
  local level=$1
  shift
  say "Switching BCM $* to level $level, as the leader does"
  local now expires_at
  now="$(format_instant now)"
  expires_at="$(format_instant '+1 minute')"
  publish "$NODE_ROOT/gpio/set" "$(jq -cn \
    --arg node "$NODE_ID" --arg leader "$LEADER" --arg now "$now" --arg expires_at "$expires_at" \
    --argjson pins "$(pins_as_json "$@")" --argjson level "$level" '{
      schema: "gpioSet/1", node: $node, ts: $now, id: "bench-switch-\($now)", issuedBy: $leader,
      expiresAt: $expires_at, lines: ($pins | map({pin: ., level: $level}))
    }')" --qos 1
  # The result and the new states are published once the pads read back.
  sleep 1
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
}

read_retained() {
  docker exec "$BENCH_BROKER_CONTAINER" mosquitto_sub --retained-only -W 1 -C 1 -t "$1" 2>/dev/null || true
}

publish() {
  local topic=$1 payload=$2
  shift 2
  docker exec "$BENCH_BROKER_CONTAINER" mosquitto_pub -t "$topic" -m "$payload" "$@"
}

fail_with_agent_log() {
  tail -n 20 "$WORK_DIR/agent.log" >&2 || true
  fail "$1"
}

tear_down() {
  local exit_status=$?
  [[ -n "$AGENT_PROCESS" ]] && kill "$AGENT_PROCESS" 2>/dev/null && wait "$AGENT_PROCESS" 2>/dev/null
  [[ -n "$HEARTBEAT_PROCESS" ]] && kill "$HEARTBEAT_PROCESS" 2>/dev/null
  docker rm -f "$BENCH_BROKER_CONTAINER" >/dev/null 2>&1 || true
  rm -rf "$WORK_DIR"
  exit "$exit_status"
}
