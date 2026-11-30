#!/usr/bin/env bash
# Bring up the sandbox with production's topology; why it is built this way is in README.md.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
RUN="${TEMPESTAS_SANDBOX_RUN:-$HERE/run}"
# Timers do not scale with the clock yet, so above 1x every reading goes stale; see README.md.
SPEED="${SPEED:-1}"           # sim minutes per real minute
START="${START:-}"            # the world's first moment, ISO; naive is Vancouver time; unset is now
CO2="${CO2:-700}"
TEMP="${TEMP:-18}"
WITH_SERVERS="${WITH_SERVERS:-1}"
SIM_PORT=7100
MARKER_PUBLISH_ATTEMPTS=40
MARKER_PUBLISH_PAUSE_SECONDS=0.25
BROKER_URL=mqtt://127.0.0.1:1883
MARKER_TOPIC=tempestas/v1/broker/environment
DEFAULT_ENVIRONMENT_NAME=sandbox
ENVIRONMENT_NAME_PATTERN='^[a-z][a-z0-9-]{0,31}$'
ENVIRONMENT_NAME="${TEMPESTAS_ENVIRONMENT:-$DEFAULT_ENVIRONMENT_NAME}"
MARKER_IDENTITY="tempestas-$ENVIRONMENT_NAME-broker"
BROKER_IDENTITIES=(tempestas-server elantris greenhouse tempestas-observer "$MARKER_IDENTITY")

is_with_servers() { [[ "$WITH_SERVERS" == "1" ]]; }
cleanup_note() { echo "  (stop everything with $HERE/down.sh)"; }
record_pid() { echo "$1 $2" >> "$RUN/pids"; }
read_password() { cat "$RUN/credentials/$1"; }

is_virtual_environment_name() {
  [[ "$1" =~ $ENVIRONMENT_NAME_PATTERN && "$1" != production ]]
}

refuse_unless_virtual_environment_name() {
  is_virtual_environment_name "$ENVIRONMENT_NAME" && return 0
  echo "TEMPESTAS_ENVIRONMENT=\"$ENVIRONMENT_NAME\" cannot name a sandbox: use lowercase letters, digits"
  echo "and hyphens, starting with a letter, at most 32 characters, and never production."
  exit 2
}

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

write_agent_config() {
  sed -e "s|ENVIRONMENT_NAME|$ENVIRONMENT_NAME|" "$HERE/conf/agent-$1.toml" > "$RUN/agent-$1.toml"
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

refuse_unless_virtual_environment_name
# Every process the sandbox starts is in this virtual environment: a server checks its broker's marker for the name.
export TEMPESTAS_ENVIRONMENT="$ENVIRONMENT_NAME"
# The world's clock is this environment's clock: every server and agent follows it.
export TEMPESTAS_CLOCK_URL="http://127.0.0.1:$SIM_PORT"

mkdir -p "$RUN"
: > "$RUN/pids"
# A lock left by a killed agent blocks the next run, and fails quietly enough to look like something else.
rm -f "$RUN"/*.lock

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
cat "$ROOT/apps/broker/mosquitto/tempestas.acl" > "$ACL"
sed -e "s|MARKER_IDENTITY|$MARKER_IDENTITY|" "$HERE/conf/virtual-environment.acl" >> "$ACL"
sed -e "s|PWFILE|$PW|" -e "s|ACLFILE|$ACL|" \
  "$HERE/conf/mosquitto.conf" > "$RUN/mosquitto.conf"

echo "==> mosquitto"
mosquitto -c "$RUN/mosquitto.conf" >"$RUN/mosquitto.log" 2>&1 &
record_pid mosquitto $!

echo "==> environment marker ($ENVIRONMENT_NAME)"
publish_environment_marker

echo "==> greenhouse simulator (speed ${SPEED}x)"
( cd "$ROOT/apps/sim" && uv run tempestas-sim \
    --port "$SIM_PORT" --speed "$SPEED" --co2 "$CO2" --temp "$TEMP" ${START:+--start "$START"} \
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
  for pair in "elantris 5442" "greenhouse 5443"; do
    set -- $pair; NODE=$1; PGPORT=$2
    NAME="tempestas-sandbox-$NODE"
    if ! docker ps --format '{{.Names}}' | grep -qx "$NAME"; then
      docker rm -f "$NAME" >/dev/null 2>&1 || true
      echo "==> postgres $NODE (:$PGPORT)"
      # Same major as elantris, and published for linux/arm/v7 so the greenhouse Pi can match it.
      docker run -d --rm --name "$NAME" \
        -e POSTGRES_PASSWORD=sandbox -e POSTGRES_USER=tempestas -e POSTGRES_DB=tempestas \
        -p "$PGPORT:5432" postgres:17 >/dev/null
    fi
  done

  echo "==> waiting for postgres"
  for NODE in elantris greenhouse; do
    wait_until 60 0.5 docker exec "tempestas-sandbox-$NODE" pg_isready -U tempestas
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

  for pair in "elantris 5442 7010 leader" "greenhouse 5443 7011 follower"; do
    set -- $pair; NODE=$1; PGPORT=$2; HTTP=$3; ROLE=$4
    echo "==> server $NODE ($ROLE, :$HTTP)"
    SERVER_ENV=(
      NODE_ENV=production PORT="$HTTP"
      DATABASE_HOST=127.0.0.1 DATABASE_PORT="$PGPORT"
      DATABASE_USER=tempestas DATABASE_PASSWORD=sandbox DATABASE_NAME=tempestas
      HARDWARE_DRIVER=mqtt CONTROLLER_ROLE="$ROLE"
      MQTT_URL="$BROKER_URL"
      MQTT_USERNAME=tempestas-server MQTT_PASSWORD="$(read_password tempestas-server)"
      TEMPESTAS_TZ=America/Vancouver
    )
    env "${SERVER_ENV[@]}" node "$APP/server/main.js" migrate:run \
        >"$RUN/migrate-$NODE.log" 2>&1 || {
          echo "migrations failed for $NODE; see $RUN/migrate-$NODE.log"; exit 1; }

    env "${SERVER_ENV[@]}" node "$APP/server/main.js" >"$RUN/server-$NODE.log" 2>&1 &
    record_pid "server-$NODE" $!
  done

  # Agents start last: `hello` is not retained, so a server subscribing late never sees them.
  echo "==> waiting for the servers to subscribe"
  for HTTP in 7010 7011; do
    wait_until 60 0.5 curl -sf "http://127.0.0.1:$HTTP/api/nodes"
  done
  # The API answering means Nest is up; the MQTT subscribe completes just after.
  sleep 1
fi

for NODE in elantris greenhouse; do
  echo "==> agent $NODE"
  write_agent_config "$NODE"
  ( cd "$ROOT/apps/agent-linux" && \
    MQTT_USERNAME="$NODE" MQTT_PASSWORD="$(read_password "$NODE")" \
    uv run tempestas-agent --config "$RUN/agent-$NODE.toml" \
      --lock-file "$RUN/agent-$NODE.lock" \
  ) >"$RUN/agent-$NODE.log" 2>&1 &
  record_pid "agent-$NODE" $!
done

sleep 3
echo
echo "sandbox up, as the virtual environment $ENVIRONMENT_NAME:"
echo "  world     http://127.0.0.1:$SIM_PORT/world"
echo "  broker    $BROKER_URL  (each identity's password is in $RUN/credentials/)"
if is_with_servers; then
  echo "  leader    http://127.0.0.1:7010  (elantris,   postgres :5442)"
  echo "  follower  http://127.0.0.1:7011  (greenhouse, postgres :5443)"
fi
echo "  logs      $RUN/"
cleanup_note
