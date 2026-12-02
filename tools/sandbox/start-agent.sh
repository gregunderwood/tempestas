#!/usr/bin/env bash
# Run one node's agent in the foreground, as up.sh starts it and a scenario's node-returns brings it back.
# Usage: start-agent.sh [--name <environment>] <node>
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
source "$HERE/environment.sh"
VIRTUAL_BOARD="$ROOT/apps/agent-micropython/virtual/run-virtual-node.sh"

read_environment_name "$@"
[[ ${#REMAINING_ARGUMENTS[@]} -eq 1 ]] || { echo "usage: $0 [--name <environment>] <node>"; exit 2; }
NODE="${REMAINING_ARGUMENTS[0]}"
AGENT_CONFIG="$RUN/agents/agent-$NODE.toml"
[[ -f "$AGENT_CONFIG" ]] || { echo "$ENVIRONMENT_NAME runs no agent for $NODE"; exit 2; }
source "$(state_file_of "$ENVIRONMENT_NAME")"

export TEMPESTAS_ENVIRONMENT="$ENVIRONMENT_NAME"
export TEMPESTAS_CLOCK_URL="http://127.0.0.1:$SIM_PORT"

if grep -qx 'kind = "pico"' "$AGENT_CONFIG"; then
  exec "$VIRTUAL_BOARD" "$AGENT_CONFIG" "$RUN/credentials/$NODE" "$RUN/boards/$NODE"
fi

cd "$ROOT/apps/agent-linux"
MQTT_USERNAME="$NODE" MQTT_PASSWORD="$(cat "$RUN/credentials/$NODE")" \
  exec uv run tempestas-agent --config "$AGENT_CONFIG" --lock-file "$RUN/agent-$NODE.lock"
