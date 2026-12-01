#!/usr/bin/env bash
# Bring up the sandbox with production's topology; why it is built this way is in README.md.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
source "$HERE/environment.sh"
# Timers do not scale with the clock yet, so above 1x every reading goes stale; see README.md.
SPEED="${SPEED:-1}"           # sim minutes per real minute
START="${START:-}"            # the world's first moment, ISO; naive is Vancouver time; unset is now
CO2="${CO2:-}"                # unset: the world starts from the snapshot's last reading
TEMP="${TEMP:-}"
WITH_SERVERS="${WITH_SERVERS:-1}"
SAMPLE_SNAPSHOT="$HERE/sample-site.jsonl.gz"
MARKER_PUBLISH_ATTEMPTS=40
MARKER_PUBLISH_PAUSE_SECONDS=0.25
MARKER_TOPIC=tempestas/v1/broker/environment
PRODUCTION_ACL="$ROOT/apps/broker/mosquitto/tempestas.acl"
VIRTUAL_BOARD="$ROOT/apps/agent-micropython/virtual/run-virtual-node.sh"
STAGE_MICROPYTHON_RELEASE="$ROOT/apps/agent-micropython/virtual/stage-release.sh"

is_with_servers() { [[ "$WITH_SERVERS" == "1" ]]; }
cleanup_note() { echo "  (stop everything with $HERE/down.sh --name $ENVIRONMENT_NAME)"; }
record_pid() { echo "$1 $2" >> "$RUN/pids"; }
read_password() { cat "$RUN/credentials/$1"; }

# Fresh and prefixed on every run, so no sandbox password is ever a real one and none is ever committed.
generate_password() { echo "$ENVIRONMENT_NAME-$(openssl rand -hex 16)"; }

# Retained, and persistence is off, so it lives exactly as long as this broker does.
publish_environment_marker() {
  local marker="{\"schema\":\"brokerEnvironment/1\",\"environment\":\"$ENVIRONMENT_NAME\"}"
  # Not wait_until, which carries on after its last attempt; a sandbox without its marker must stop.
  for _ in $(seq 1 "$MARKER_PUBLISH_ATTEMPTS"); do
    mosquitto_pub -L "$BROKER_URL/$MARKER_TOPIC" -u "$MARKER_IDENTITY" \
      -P "$(read_password "$MARKER_IDENTITY")" -q 1 -r -m "$marker" >/dev/null 2>&1 && return 0
    sleep "$MARKER_PUBLISH_PAUSE_SECONDS"
  done
  echo "could not publish the environment marker, so both servers would refuse this broker; see $RUN/mosquitto.log"
  exit 1
}

usage() {
  echo "usage: $0 [--name <environment>] [--from <site snapshot>] [--replay]"
  echo "  (default: $DEFAULT_ENVIRONMENT_NAME, from the made-up sample site, $SAMPLE_SNAPSHOT)"
  echo "  --replay  sensors report the snapshot's recorded readings, from its coldest night, or the night holding START"
  exit 2
}

is_replay() { [[ "$TEMPESTAS_REPLAY" == "1" ]]; }

claim_ports() {
  claim_and_record_slot || {
    echo "every slot is taken: take a virtual environment down first (see $HERE/status.sh)"; exit 1; }
  BROKER_URL="mqtt://127.0.0.1:$BROKER_PORT"
}

# Another environment, or this one left running, would answer on these ports instead.
refuse_unless_ports_are_free() {
  local port
  for port in "$@"; do
    is_port_listening "$port" || continue
    echo "port $port, which $ENVIRONMENT_NAME uses, is already taken. If $ENVIRONMENT_NAME is still up,"
    echo "take it down with $HERE/down.sh --name $ENVIRONMENT_NAME; otherwise see what holds it: lsof -ti tcp:$port"
    exit 1
  done
}

describe_replayed_night() {
  curl -sf "localhost:$SIM_PORT/world" | python3 -c \
    'import json, sys; night = json.load(sys.stdin)["replayed_night"]; print(night["start"], "to", night["end"])'
}

read_snapshot_argument() {
  SNAPSHOT="$SAMPLE_SNAPSHOT"
  TEMPESTAS_REPLAY=0
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --from) [[ $# -ge 2 ]] || usage; SNAPSHOT="$2"; shift 2 ;;
      --replay) TEMPESTAS_REPLAY=1; shift ;;
      *) usage ;;
    esac
  done
  [[ -f "$SNAPSHOT" ]] || { echo "no site snapshot at $SNAPSHOT"; exit 2; }
  SNAPSHOT="$(cd "$(dirname "$SNAPSHOT")" && pwd)/$(basename "$SNAPSHOT")"
}

write_agent_configs() {
  rm -rf "$AGENTS"
  ( cd "$ROOT/apps/sim" && uv run tempestas-agent-configs "$SNAPSHOT" \
      --environment "$ENVIRONMENT_NAME" --mqtt-url "$BROKER_URL" \
      --world-url "http://127.0.0.1:$SIM_PORT" --out "$AGENTS" ) || {
    echo "could not plan the agents from $SNAPSHOT"; exit 1; }
  mapfile -t NODES < "$AGENTS/nodes"
}

# A MicroPython node runs its real device code under the Unix port, powered on again after every reset.
is_micropython_node() { grep -qx 'kind = "pico"' "$AGENTS/agent-$1.toml"; }

has_micropython_node() {
  local node
  for node in "${NODES[@]}"; do
    is_micropython_node "$node" && return 0
  done
  return 1
}

is_in_production_acl() { grep -qx "topic write tempestas/v1/node/$1/hello" "$PRODUCTION_ACL"; }

# A made-up or another site's node gets the same block a production node has, in this broker only.
append_virtual_node_acl() {
  is_in_production_acl "$1" && return 0
  sed -e "s|NODE_ID|$1|g" "$HERE/conf/virtual-node.acl" >> "$ACL"
}

load_snapshot() {
  ( cd "$ROOT" && env "$@" npx ts-node --transpile-only -r tsconfig-paths/register \
      --project apps/server/tsconfig.app.json \
      apps/server/src/site-snapshot/load-site-snapshot-command.ts --snapshot "$SNAPSHOT" )
}

# wait_until <attempts> <seconds between> <command...>
wait_until() {
  local attempts=$1 pause=$2
  shift 2
  for _ in $(seq 1 "$attempts"); do
    "$@" >/dev/null 2>&1 && return 0
    sleep "$pause"
  done
  return 0
}

read_environment_name "$@"
read_snapshot_argument "${REMAINING_ARGUMENTS[@]}"
MARKER_IDENTITY="tempestas-$ENVIRONMENT_NAME-broker"
AGENTS="$RUN/agents"
claim_ports
# Checked before anything is removed, so a run that refuses leaves a running environment whole.
refuse_unless_ports_are_free $(service_ports)
# With its broker, world and servers all gone, any container left on this run directory is a stale one of ours.
if is_with_servers; then remove_own_database_containers; fi
refuse_unless_ports_are_free $(database_ports)
# Every process the sandbox starts is in this virtual environment: a server checks its broker's marker for the name.
export TEMPESTAS_ENVIRONMENT="$ENVIRONMENT_NAME"
# The world's clock is this environment's clock: every server and agent follows it.
export TEMPESTAS_CLOCK_URL="http://127.0.0.1:$SIM_PORT"
# Each server tells its browsers when the readings are a recording, not the world's answer to its relays.
export TEMPESTAS_REPLAY

: > "$RUN/pids"
# A lock left by a killed agent blocks the next run, and fails quietly enough to look like something else.
rm -f "$RUN"/*.lock

echo "==> agents planned from $SNAPSHOT"
write_agent_configs
BROKER_IDENTITIES=(tempestas-server tempestas-observer "$MARKER_IDENTITY" "${NODES[@]}")

PW="$RUN/passwd"
rm -rf "$PW" "$RUN/credentials"
mkdir -m 700 "$RUN/credentials"
( umask 077; : > "$PW" )
for IDENTITY in "${BROKER_IDENTITIES[@]}"; do
  ( umask 077; generate_password > "$RUN/credentials/$IDENTITY" )
  mosquitto_passwd -b "$PW" "$IDENTITY" "$(read_password "$IDENTITY")" >/dev/null 2>&1
done

# The production ACL verbatim, plus the virtual environment's own lines, so a real broker never carries the marker grant.
ACL="$RUN/tempestas.acl"
cat "$PRODUCTION_ACL" > "$ACL"
sed -e "s|MARKER_IDENTITY|$MARKER_IDENTITY|" "$HERE/conf/virtual-environment.acl" >> "$ACL"
for NODE in "${NODES[@]}"; do append_virtual_node_acl "$NODE"; done
sed -e "s|PWFILE|$PW|" -e "s|ACLFILE|$ACL|" -e "s|BROKER_PORT|$BROKER_PORT|" \
  "$HERE/conf/mosquitto.conf" > "$RUN/mosquitto.conf"

echo "==> mosquitto"
mosquitto -c "$RUN/mosquitto.conf" >"$RUN/mosquitto.log" 2>&1 &
record_pid mosquitto $!

echo "==> environment marker ($ENVIRONMENT_NAME)"
publish_environment_marker

REPLAY_FLAG=()
is_replay && REPLAY_FLAG=(--replay)
echo "==> greenhouse simulator (speed ${SPEED}x${REPLAY_FLAG:+, replaying recorded readings})"
# Read through the run directory, so down.sh can find an orphaned sim by its command line.
WORLD_SNAPSHOT="$RUN/world-$(basename "$SNAPSHOT")"
ln -sfn "$SNAPSHOT" "$WORLD_SNAPSHOT"
( cd "$ROOT/apps/sim" && uv run tempestas-sim \
    --port "$SIM_PORT" --speed "$SPEED" --snapshot "$WORLD_SNAPSHOT" "${REPLAY_FLAG[@]}" \
    ${CO2:+--co2 "$CO2"} ${TEMP:+--temp "$TEMP"} ${START:+--start "$START"} \
) >"$RUN/sim.log" 2>&1 &
SIM_PID=$!
record_pid sim "$SIM_PID"

wait_until 40 0.25 curl -sf "localhost:$SIM_PORT/health"
# Health alone does not prove it is our sim answering: an orphan may hold the port.
if ! kill -0 "$SIM_PID" 2>/dev/null; then
  echo "the simulator exited immediately - most likely port $SIM_PORT is still held"
  echo "by an orphan from a previous run. Check: lsof -ti tcp:$SIM_PORT"
  echo "See $RUN/sim.log"
  exit 1
fi
curl -sf "localhost:$SIM_PORT/health" >/dev/null || { echo "sim did not start; see $RUN/sim.log"; exit 1; }

if is_with_servers; then
  # Fresh every run, removed above: the snapshot loads only into an empty database.
  for pair in "elantris $LEADER_DATABASE_PORT" "greenhouse $FOLLOWER_DATABASE_PORT"; do
    set -- $pair; NODE=$1; PGPORT=$2
    NAME="$(database_container_of "$NODE")"
    echo "==> postgres $NODE (:$PGPORT)"
    # Same major as elantris, and published for linux/arm/v7 so the greenhouse Pi can match it.
    docker run -d --rm --name "$NAME" --label "$(database_container_label)" \
      -e POSTGRES_PASSWORD=sandbox -e POSTGRES_USER=tempestas -e POSTGRES_DB=tempestas \
      -p "$PGPORT:5432" postgres:17 >/dev/null
  done

  echo "==> waiting for postgres"
  for NODE in elantris greenhouse; do
    wait_until 60 0.5 docker exec "$(database_container_of "$NODE")" pg_isready -U tempestas
  done

  echo "==> building server + web once, then running the pair twice"
  ( cd "$ROOT" && npx nx build server && npx nx build web ) >"$RUN/build.log" 2>&1 || {
    echo "build failed; see $RUN/build.log"; exit 1; }

  # deploy.sh's layout, with web/browser flattened into web/, so the UI resolves as in production.
  APP="$RUN/app"
  rm -rf "$APP"; mkdir -p "$APP/server" "$APP/web"
  cp -R "$ROOT/dist/apps/server/." "$APP/server/"
  cp -R "$ROOT/dist/apps/web/browser/." "$APP/web/"
  ( cd "$APP/server" && npm ci --omit=dev --no-audit --no-fund ) >>"$RUN/build.log" 2>&1 || {
    echo "npm ci failed; see $RUN/build.log"; exit 1; }
  # Where a server looks for agent-releases/, as the units run from ~/tempestas, so the Nodes page can update a board.
  if has_micropython_node; then
    "$STAGE_MICROPYTHON_RELEASE" "$APP/agent-releases" >>"$RUN/build.log" 2>&1 || {
      echo "could not stage a MicroPython agent release; see $RUN/build.log"; exit 1; }
  fi

  for pair in "elantris $LEADER_DATABASE_PORT $LEADER_PORT leader" \
              "greenhouse $FOLLOWER_DATABASE_PORT $FOLLOWER_PORT follower"; do
    set -- $pair; NODE=$1; PGPORT=$2; HTTP=$3; ROLE=$4
    SERVER_ENV=(
      NODE_ENV=production PORT="$HTTP"
      DATABASE_HOST=127.0.0.1 DATABASE_PORT="$PGPORT"
      DATABASE_USER=tempestas DATABASE_PASSWORD=sandbox DATABASE_NAME=tempestas
      HARDWARE_DRIVER=mqtt CONTROLLER_ROLE="$ROLE"
      MQTT_URL="$BROKER_URL"
      MQTT_USERNAME=tempestas-server MQTT_PASSWORD="$(read_password tempestas-server)"
      TEMPESTAS_TZ=America/Vancouver
      AGENT_RELEASES_URL="http://127.0.0.1:$HTTP"
    )
    # Each box knows the same site, as each real box would from its own database.
    echo "==> site snapshot into $NODE's database"
    load_snapshot "${SERVER_ENV[@]}" >"$RUN/load-$NODE.log" 2>&1 || {
      echo "loading the snapshot failed for $NODE; see $RUN/load-$NODE.log"; exit 1; }
    env "${SERVER_ENV[@]}" node "$APP/server/main.js" migrate:run \
        >"$RUN/migrate-$NODE.log" 2>&1 || {
          echo "migrations failed for $NODE; see $RUN/migrate-$NODE.log"; exit 1; }

    echo "==> server $NODE ($ROLE, :$HTTP)"
    ( cd "$APP" && exec env "${SERVER_ENV[@]}" node "$APP/server/main.js" ) >"$RUN/server-$NODE.log" 2>&1 &
    record_pid "server-$NODE" $!
  done

  # Agents start last: `hello` is not retained, so a server subscribing late never sees them.
  echo "==> waiting for the servers to subscribe"
  for HTTP in "$LEADER_PORT" "$FOLLOWER_PORT"; do
    wait_until 60 0.5 curl -sf "http://127.0.0.1:$HTTP/api/nodes"
  done
  # The API answering means Nest is up; the MQTT subscribe completes just after.
  sleep 1
fi

for NODE in "${NODES[@]}"; do
  echo "==> agent $NODE"
  if is_micropython_node "$NODE"; then
    "$VIRTUAL_BOARD" "$AGENTS/agent-$NODE.toml" "$RUN/credentials/$NODE" "$RUN/boards/$NODE" \
      >"$RUN/agent-$NODE.log" 2>&1 &
    record_pid "agent-$NODE" $!
    continue
  fi
  ( cd "$ROOT/apps/agent-linux" && \
    MQTT_USERNAME="$NODE" MQTT_PASSWORD="$(read_password "$NODE")" \
    uv run tempestas-agent --config "$AGENTS/agent-$NODE.toml" \
      --lock-file "$RUN/agent-$NODE.lock" \
  ) >"$RUN/agent-$NODE.log" 2>&1 &
  record_pid "agent-$NODE" $!
done

sleep 3
echo
echo "sandbox up, as the virtual environment $ENVIRONMENT_NAME, from $SNAPSHOT:"
echo "  nodes     ${NODES[*]}"
echo "  world     http://127.0.0.1:$SIM_PORT/world"
if is_replay; then
  echo "  replay    readings are recorded, not simulated, from the night $(describe_replayed_night)"
  echo "            compare relays: (cd apps/sim && uv run tempestas-compare-transitions $SNAPSHOT)"
fi
echo "  broker    $BROKER_URL  (each identity's password is in $RUN/credentials/)"
if is_with_servers; then
  echo "  leader    http://127.0.0.1:$LEADER_PORT  (elantris,   postgres :$LEADER_DATABASE_PORT)"
  echo "  follower  http://127.0.0.1:$FOLLOWER_PORT  (greenhouse, postgres :$FOLLOWER_DATABASE_PORT)"
fi
echo "  logs      $RUN/"
cleanup_note
