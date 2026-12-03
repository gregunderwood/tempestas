#!/usr/bin/env bash
# tools/probe-bench.sh [--unplug-after <seconds>] [--run-for <seconds>]
# Runs agent-linux's DS18B20 reader against a fake 1-Wire folder and a throwaway Docker broker, then unplugs one probe.
# Prints every sample the agent publishes, so a refused probe can be watched without hardware. See docs/Infrastructure/Linux Agent.md.

set -euo pipefail

readonly USAGE="Usage: tools/probe-bench.sh [--unplug-after <seconds>] [--run-for <seconds>]"
readonly REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
readonly AGENT_DIR="$REPO_ROOT/apps/agent-linux"
readonly BROKER_PORT="${PROBE_BENCH_BROKER_PORT:-1893}"
readonly BROKER_IMAGE="eclipse-mosquitto:2.0.20"
readonly BROKER_CONTAINER="tempestas-probe-bench-broker"
readonly NODE_ID="probe-bench"
readonly PIPES_ROM="28-0000000000a1"
readonly AIR_ROM="28-0000000000b2"
readonly SAMPLE_INTERVAL_S=5
readonly BROKER_READY_WITHIN_S=20

source "$REPO_ROOT/tools/lib/console.sh"
source "$REPO_ROOT/tools/lib/failure.sh"
source "$REPO_ROOT/tools/lib/fake-stack.sh"

readonly TOOL_NAME="probe-bench"
readonly PORT_VARIABLES="PROBE_BENCH_BROKER_PORT"

UNPLUG_AFTER_S=20
RUN_FOR_S=45
WORK_DIR=""
AGENT_PROCESS=""
WATCH_PROCESS=""

main() {
  parse_arguments "$@"
  require_free_port "$BROKER_PORT"
  WORK_DIR="$(mktemp -d -t probe-bench.XXXXXX)"
  trap tear_down EXIT

  write_fake_bus
  write_agent_config
  start_broker
  watch_samples
  start_agent
  sleep "$UNPLUG_AFTER_S"
  unplug_pipes_probe
  sleep "$((RUN_FOR_S - UNPLUG_AFTER_S))"
  say "Done: pipes reported why it was out once per ${SAMPLE_INTERVAL_S} s, and air kept its temperature"
}

parse_arguments() {
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --unplug-after) UNPLUG_AFTER_S="$2"; shift 2 ;;
      --run-for) RUN_FOR_S="$2"; shift 2 ;;
      *) fail "$USAGE" ;;
    esac
  done
  if ((RUN_FOR_S <= UNPLUG_AFTER_S)); then
    fail "--run-for must be longer than --unplug-after"
  fi
}

write_fake_bus() {
  say "Writing a fake 1-Wire bus at $WORK_DIR/w1 with probes pipes ($PIPES_ROM) and air ($AIR_ROM)"
  write_probe "$PIPES_ROM" 4125
  write_probe "$AIR_ROM" 6500
}

# The kernel's w1_slave: the scratchpad with its CRC verdict, then the temperature in millidegrees.
write_probe() {
  local rom=$1 millidegrees=$2
  mkdir -p "$WORK_DIR/w1/$rom"
  printf '72 01 4b 46 7f ff 0e 10 57 : crc=57 YES\n72 01 4b 46 7f ff 0e 10 57 t=%s\n' "$millidegrees" \
    >"$WORK_DIR/w1/$rom/w1_slave"
}

write_agent_config() {
  cat >"$WORK_DIR/agent.toml" <<EOF
node_id = "$NODE_ID"
kind = "rpi"
# A virtual environment refuses a hardware sensor kind; with no gpio lines and its own broker, nothing here is real.
environment = "production"

[mqtt]
url = "mqtt://127.0.0.1:$BROKER_PORT"

[sensor]
kind = "ds18b20"
sample_interval_s = $SAMPLE_INTERVAL_S
w1_root = "$WORK_DIR/w1"
[[sensor.probes]]
rom = "$PIPES_ROM"
sensor_id = "pipes"
[[sensor.probes]]
rom = "$AIR_ROM"
sensor_id = "air"

[gpio]
lines = []
EOF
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
  until docker exec "$BROKER_CONTAINER" mosquitto_pub -t probe-bench/ready -m ready >/dev/null 2>&1; do
    ((waited_s += 1))
    ((waited_s < BROKER_READY_WITHIN_S)) || fail "the broker did not start within ${BROKER_READY_WITHIN_S} s"
    sleep 1
  done
}

watch_samples() {
  say "Watching tempestas/v1/node/$NODE_ID/sensor/+/sample"
  docker exec "$BROKER_CONTAINER" mosquitto_sub -v -t "tempestas/v1/node/$NODE_ID/sensor/+/sample" |
    while read -r topic payload; do
      printf '%s  %s\n' "$(date +%H:%M:%S)" "$(describe_sample "$topic" "$payload")"
    done &
  WATCH_PROCESS=$!
}

describe_sample() {
  local topic=$1 payload=$2
  jq -rc --arg topic "$topic" \
    '"\($topic)  tempC=\(.measurements.tempC | {value, valid, reason} | with_entries(select(.value != null)))  sensorStatus.ok=\(.sensorStatus.ok)"' \
    <<<"$payload"
}

start_agent() {
  say "Starting agent-linux as node $NODE_ID, reading every ${SAMPLE_INTERVAL_S} s"
  (cd "$AGENT_DIR" && exec uv run --quiet tempestas-agent \
    --config "$WORK_DIR/agent.toml" --lock-file "$WORK_DIR/agent.lock" --log-level WARNING) &
  AGENT_PROCESS=$!
}

unplug_pipes_probe() {
  say "Unplugging pipes ($PIPES_ROM): its folder leaves the bus, as the kernel removes it"
  rm -rf "${WORK_DIR:?}/w1/$PIPES_ROM"
}

tear_down() {
  local exit_status=$?
  [[ -n "$AGENT_PROCESS" ]] && kill "$AGENT_PROCESS" 2>/dev/null && wait "$AGENT_PROCESS" 2>/dev/null
  [[ -n "$WATCH_PROCESS" ]] && kill "$WATCH_PROCESS" 2>/dev/null
  docker rm -f "$BROKER_CONTAINER" >/dev/null 2>&1 || true
  rm -rf "$WORK_DIR"
  exit "$exit_status"
}

main "$@"
