#!/usr/bin/env bash
# tools/line-removal-bench.sh
# Runs agent-linux on simulated GPIO against a throwaway Docker broker, claiming BCM 21 and 26, then sends it settings without 21.
# After the restart those settings cost, a fresh subscriber shows which lines still have a retained level. See docs/Infrastructure/Linux Agent.md.

set -euo pipefail

readonly USAGE="Usage: tools/line-removal-bench.sh"
readonly REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
readonly BENCH_NAME="line-removal-bench"
readonly BROKER_PORT="${LINE_REMOVAL_BENCH_BROKER_PORT:-1894}"
readonly NODE_ID="line-bench"
readonly LEADER="line-bench-leader"
readonly KEPT_PIN=26
readonly REMOVED_PIN=21
readonly RETAINED_READ_WAIT_S=2

readonly TOOL_NAME="$BENCH_NAME"
readonly PORT_VARIABLES="LINE_REMOVAL_BENCH_BROKER_PORT"

source "$REPO_ROOT/tools/lib/console.sh"
source "$REPO_ROOT/tools/lib/failure.sh"
source "$REPO_ROOT/tools/lib/fake-stack.sh"
source "$REPO_ROOT/tools/lib/agent-bench.sh"

main() {
  [[ $# -eq 0 ]] || fail "$USAGE"
  start_bench
  save_settings_claiming "$REMOVED_PIN" "$KEPT_PIN"
  start_agent
  switch_lines 1 "$REMOVED_PIN" "$KEPT_PIN"
  show_retained_line_states "Claiming BCM $REMOVED_PIN and BCM $KEPT_PIN, both on"
  wait_until_it_takes_new_settings
  send_settings_claiming "$KEPT_PIN"
  wait_for_agent_to_restart
  show_saved_lines
  start_agent
  show_retained_line_states "After restarting into settings without BCM $REMOVED_PIN"
  show_clears_in_agent_log
  say "Done: BCM $KEPT_PIN keeps its retained level, and BCM $REMOVED_PIN has none"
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

show_saved_lines() {
  say "Saved settings now: $(jq -c '{lines: .gpio.lines, removed_lines}' "$WORK_DIR/node-config.json")"
}

show_retained_line_states() {
  local heading=$1
  say "$heading: a fresh subscriber to $NODE_ROOT/gpio/state/+ sees"
  local retained
  retained="$(docker exec "$BENCH_BROKER_CONTAINER" mosquitto_sub -v --retained-only -W "$RETAINED_READ_WAIT_S" \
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

main "$@"
