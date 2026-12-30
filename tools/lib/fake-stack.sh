# Sourced by tools/e2e-stack.sh and tools/showcase-app.sh, with tools/lib/failure.sh and a stack lock (tools/lib/ptah-stack-lock.sh or tools/lib/ptah-libraries.sh): a throwaway server, fake driver and web app.
# The caller sets TOOL_NAME, PORT_VARIABLES, SERVER_PORT, WEB_PORT, DATABASE_NAME, CHECKOUT and WORK_DIR.

readonly DATABASE_CONTAINER="tempestas-db"
readonly DATABASE_PORT=5433
readonly DATABASE_USER="tempestas"
readonly DEV_DATABASE="tempestas"
readonly STARTUP_ATTEMPTS=240
readonly FAKE_NODE_COUNT=2
# Names the leader on a follower's pages; the fake driver connects to no broker.
readonly STAND_IN_LEADER="north-leader"

CREATED_DATABASES=()
SERVER_PROCESS=""
WEB_PROCESS=""
SERVER_DIRECTORY=""
EXTRA_SERVER_ENVIRONMENT=()
SERVER_SUPERVISOR=()
CONTROLLER_ROLE="leader"
RELEASE_SOURCE_PROCESS=""
RELEASE_SOURCE_FOLDER=""
BROKER_LOGIN_HELPER_PROCESS=""
BROKER_LOGIN_FOLDER=""
STAND_IN_JOIN_COMMAND=1

require_free_port() {
  local port=$1
  if is_port_listening "$port"; then
    fail "something is already listening on port $port. Stop it, or choose other ports with $PORT_VARIABLES."
  fi
}

is_port_listening() {
  [[ -n "$(ss -ltnH "sport = :$1")" ]]
}

# The caller defines database_name_for <before|after>.
require_databases_absent() {
  local label
  for label in before after; do
    local database
    database="$(database_name_for "$label")"
    if run_sql "$DEV_DATABASE" "select 1 from pg_database where datname = '$database'" | grep -q 1; then
      fail "database $database already exists, probably left by an interrupted run. Drop it with: docker exec $DATABASE_CONTAINER dropdb -U $DATABASE_USER --force $database"
    fi
  done
}

create_database() {
  remember_stack_database "$DATABASE_CONTAINER" "$DATABASE_USER" "$DATABASE_NAME"
  docker exec "$DATABASE_CONTAINER" createdb -U "$DATABASE_USER" "$DATABASE_NAME"
  CREATED_DATABASES+=("$DATABASE_NAME")
}

build_and_migrate_server() {
  local label=$1
  say "Building the server and running its migrations"
  run_nx build server >"$WORK_DIR/$label-build.log" 2>&1 || fail_with_log "the server build failed" "$label-build.log"
  local environment
  mapfile -t environment < <(server_environment)
  env "${environment[@]}" node "$CHECKOUT/dist/apps/server/main.js" migrate:run \
    >"$WORK_DIR/$label-migrate.log" 2>&1 || fail_with_log "the migrations failed" "$label-migrate.log"
}

copy_zones_from_dev_database() {
  say "Copying zones from the dev database"
  docker exec "$DATABASE_CONTAINER" pg_dump -U "$DATABASE_USER" --data-only --table=zones "$DEV_DATABASE" |
    docker exec -i "$DATABASE_CONTAINER" psql -q -v ON_ERROR_STOP=1 -U "$DATABASE_USER" -d "$DATABASE_NAME" >/dev/null ||
    fail "copying zones failed; the dev database's zones table probably differs from this checkout's schema."
  if [[ -z "$(list_zone_ids)" ]]; then
    fail "the dev database has no zones to copy. Create one in the dev stack first."
  fi
}

start_server() {
  local label=$1
  say "Starting the server on port $SERVER_PORT"
  local environment
  mapfile -t environment < <(server_environment)
  # Run where the server finds its agent-releases folder, when the caller gives one.
  (cd "${SERVER_DIRECTORY:-$PWD}" && exec setsid env "${environment[@]}" "${SERVER_SUPERVISOR[@]}" node "$CHECKOUT/dist/apps/server/main.js") \
    >"$WORK_DIR/$label-server.log" 2>&1 &
  SERVER_PROCESS=$!
  remember_stack_process_group "$SERVER_PROCESS"
  wait_until_answering "http://127.0.0.1:$SERVER_PORT/api/nodes" "$SERVER_PROCESS" "$label-server.log"
}

# Explicit variables win over the checkout's own apps/server/.env, so a real driver there is never used.
server_environment() {
  echo NODE_ENV=development
  echo PORT="$SERVER_PORT"
  echo HARDWARE_DRIVER=fake
  echo CONTROLLER_ROLE="$CONTROLLER_ROLE"
  echo TEMPESTAS_TZ=America/Vancouver
  echo DATABASE_HOST=127.0.0.1
  echo DATABASE_PORT="$DATABASE_PORT"
  echo DATABASE_USER="$DATABASE_USER"
  echo DATABASE_PASSWORD=tempestas
  echo DATABASE_NAME="$DATABASE_NAME"
  local setting
  for setting in "${EXTRA_SERVER_ENVIRONMENT[@]}"; do
    echo "$setting"
  done
}

# A signed apt source and mirror records on their own port, so the server's release status has something real to read.
start_stand_in_release_source() {
  local port=$1
  shift
  require_free_port "$port"
  say "Serving a stand-in apt source on port $port, with releases $*"
  RELEASE_SOURCE_FOLDER="$(mktemp -d "$WORK_DIR/release-source.XXXXXX")"
  setsid env STAND_IN_JOIN_COMMAND="$STAND_IN_JOIN_COMMAND" node "$REPO_ROOT/tools/lib/stand-in-release-source.mjs" "$RELEASE_SOURCE_FOLDER" "$port" "$@" \
    >"$WORK_DIR/release-source.log" 2>&1 &
  RELEASE_SOURCE_PROCESS=$!
  remember_stack_process_group "$RELEASE_SOURCE_PROCESS"
  wait_until_answering "http://127.0.0.1:$port/release/InRelease" "$RELEASE_SOURCE_PROCESS" release-source.log
  mapfile -t -O "${#EXTRA_SERVER_ENVIRONMENT[@]}" EXTRA_SERVER_ENVIRONMENT <"$RELEASE_SOURCE_FOLDER/server-settings.env"
}

# Add box shows this name in its command, so a capture never shows the host name of the machine it ran on.
readonly STAND_IN_LAN_HOST_NAME="leader.local"

# Answers the server's broker-login requests as the leader's root helper does, with no broker behind it.
start_stand_in_broker_login_helper() {
  say "Answering broker-login requests with a stand-in helper"
  BROKER_LOGIN_FOLDER="$WORK_DIR/broker-logins"
  setsid node "$REPO_ROOT/tools/lib/stand-in-broker-login-helper.mjs" "$BROKER_LOGIN_FOLDER" \
    >"$WORK_DIR/broker-login-helper.log" 2>&1 &
  BROKER_LOGIN_HELPER_PROCESS=$!
  remember_stack_process_group "$BROKER_LOGIN_HELPER_PROCESS"
  wait_until is_broker_login_helper_ready || fail_with_log "the stand-in broker-login helper never started" broker-login-helper.log
  EXTRA_SERVER_ENVIRONMENT+=(
    "TEMPESTAS_BROKER_LOGIN_FOLDER=$BROKER_LOGIN_FOLDER"
    "TEMPESTAS_LAN_HOST_NAME=$STAND_IN_LAN_HOST_NAME"
  )
}

is_broker_login_helper_ready() {
  [[ -d "$BROKER_LOGIN_FOLDER/passwords" ]]
}

# The server then runs as the stand-in upgrade unit's child, which restarts it onto a release it is asked for.
run_server_under_stand_in_upgrade_unit() {
  local release_source_address=$1 running_release=$2
  say "Running the server under a stand-in upgrade unit, as release $running_release"
  EXTRA_SERVER_ENVIRONMENT+=("TEMPESTAS_STAND_IN_RUNNING_RELEASE=$running_release")
  SERVER_SUPERVISOR=(node "$REPO_ROOT/tools/lib/stand-in-upgrade-unit.mjs" "$release_source_address" --)
}

fetch_api() {
  curl -sf "http://127.0.0.1:$SERVER_PORT/api/$1"
}

admit_simulated_nodes() {
  say "Admitting the simulated nodes"
  wait_until have_all_simulated_nodes_said_hello || fail "the simulated nodes never said hello"
  local zone_ids node_ids
  mapfile -t zone_ids < <(list_zone_ids)
  mapfile -t node_ids < <(list_node_ids)
  local index
  for index in "${!node_ids[@]}"; do
    local zone_id="${zone_ids[$((index % ${#zone_ids[@]}))]}"
    curl -sf -X POST "http://127.0.0.1:$SERVER_PORT/api/nodes/${node_ids[$index]}/admit" \
      -H 'Content-Type: application/json' -d "{\"zoneId\":\"$zone_id\"}" >/dev/null ||
      fail "could not admit node ${node_ids[$index]}"
  done
}

# Devices point at node ids, which differ per database, so they are created through the API, not copied.
# Each zone's enabled roles go to its node's pins in order, so the rules switch them and reports have runs.
# A spare pin then takes a role no zone's own node could wire, since a zone's devices may sit on another zone's node.
create_devices_on_simulated_pins() {
  say "Creating a device on each simulated relay pin"
  env FAKE_STACK_API_PORT="$SERVER_PORT" node -e '
    const api = `http://127.0.0.1:${process.env.FAKE_STACK_API_PORT}/api`;
    const fetchJson = async (path) => (await fetch(`${api}/${path}`)).json();
    const planDevices = (zones, nodes) => {
      const rolesByZone = new Map(zones.map((zone) => [zone.id, zone.rulesConfig?.enabledRoles ?? []]));
      const planned = [];
      const sparePins = [];
      for (const node of nodes) {
        const roles = rolesByZone.get(node.zoneId) ?? [];
        for (const [index, pin] of (node.capabilities?.gpio?.pins ?? []).entries()) {
          if (roles[index]) planned.push({ node, pin, zoneId: node.zoneId, role: roles[index] });
          else sparePins.push({ node, pin });
        }
      }
      const isWired = (zoneId, role) => planned.some((device) => device.zoneId === zoneId && device.role === role);
      const unwiredRoles = zones.flatMap((zone) =>
        (rolesByZone.get(zone.id) ?? []).filter((role) => !isWired(zone.id, role)).map((role) => ({ zoneId: zone.id, role })),
      );
      return [
        ...planned,
        ...sparePins.map((sparePin, index) => ({ ...sparePin, zoneId: sparePin.node.zoneId, role: null, ...unwiredRoles[index] })),
      ];
    };
    (async () => {
      const devices = planDevices(await fetchJson("zones"), await fetchJson("nodes"));
      for (const { node, pin, zoneId, role } of devices) {
        const response = await fetch(`${api}/devices`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            nodeId: node.slug,
            zoneId,
            name: role ? role.replaceAll("_", " ") : `${node.slug} pin ${pin}`,
            gpio: pin,
            onLevel: 1,
            onDelayDuration: 0,
            rulesEnabled: true,
            role,
          }),
        });
        if (!response.ok) throw new Error(`device on ${node.slug} pin ${pin}: ${response.status} ${await response.text()}`);
      }
    })().catch((error) => { console.error(error.message); process.exit(1); });
  ' || fail "could not create the devices"
}

have_all_simulated_nodes_said_hello() {
  [[ "$(list_node_ids | wc -l)" -ge "$FAKE_NODE_COUNT" ]]
}

# A follower admits nothing and makes no device, so the stack is set up while its server still leads.
serve_as_follower() {
  say "Following $STAND_IN_LEADER from here on"
  CONTROLLER_ROLE="follower"
  EXTRA_SERVER_ENVIRONMENT+=("MQTT_URL=mqtt://$STAND_IN_LEADER:1883")
}

wait_for_readings() {
  say "Waiting for the first readings"
  wait_until has_readings || fail "no readings arrived"
}

wait_for_readings_and_rules_cycle() {
  say "Waiting for the first readings and rules cycle, so pages show more than empty states"
  wait_until has_readings_and_rules_cycle || fail "no readings or rules cycle arrived"
}

has_readings() {
  [[ "$(fetch_api readings/latest)" == '[{'* ]]
}

has_readings_and_rules_cycle() {
  has_readings && [[ "$(fetch_api rules/latest-cycle)" == '{"cycle":{'* ]]
}

wait_until() {
  local condition=$1
  local attempt
  for attempt in $(seq 1 "$STARTUP_ATTEMPTS"); do
    "$condition" && return 0
    sleep 0.5
  done
  return 1
}

list_zone_ids() {
  run_sql "$DATABASE_NAME" "select id from zones order by slug"
}

list_node_ids() {
  fetch_api nodes |
    node -e 'let input = ""; process.stdin.on("data", (chunk) => (input += chunk)).on("end", () => {
      for (const node of JSON.parse(input)) console.log(node.id);
    });'
}

# Watching reloads the page mid-capture once the machine runs out of file watchers.
start_web() {
  local label=$1
  say "Starting the web app on port $WEB_PORT"
  write_proxy_config
  setsid env NX_WORKSPACE_ROOT_PATH="$CHECKOUT" NX_DAEMON=false \
    bash -c 'cd "$1" && shift && exec npx nx serve web "$@"' _ "$CHECKOUT" \
    --port "$WEB_PORT" --proxy-config "$WORK_DIR/proxy.json" --watch=false --live-reload=false \
    >"$WORK_DIR/$label-web.log" 2>&1 &
  WEB_PROCESS=$!
  remember_stack_process_group "$WEB_PROCESS"
  wait_until_answering "http://localhost:$WEB_PORT/" "$WEB_PROCESS" "$label-web.log"
}

write_proxy_config() {
  cat >"$WORK_DIR/proxy.json" <<JSON
{
  "/api": { "target": "http://localhost:$SERVER_PORT", "secure": false },
  "/socket.io": { "target": "http://localhost:$SERVER_PORT", "secure": false, "ws": true }
}
JSON
}

wait_until_answering() {
  local url=$1 process=$2 log_name=$3
  local attempt
  for attempt in $(seq 1 "$STARTUP_ATTEMPTS"); do
    kill -0 "$process" 2>/dev/null || fail_with_log "it exited while starting" "$log_name"
    curl -sf -o /dev/null "$url" && return 0
    sleep 1
  done
  fail_with_log "$url never answered" "$log_name"
}

stop_stack() {
  stop_process_group "$WEB_PROCESS"
  stop_process_group "$SERVER_PROCESS"
  WEB_PROCESS=""
  SERVER_PROCESS=""
  wait_until are_ports_free || fail "ports $SERVER_PORT and $WEB_PORT are still in use after stopping the stack"
}

are_ports_free() {
  ! is_port_listening "$SERVER_PORT" && ! is_port_listening "$WEB_PORT"
}

warn_if_still_listening() {
  local port=$1
  if is_port_listening "$port"; then
    echo "$TOOL_NAME: something still listens on port $port after tear-down; stop it by hand." >&2
  fi
}

run_nx() {
  (cd "$CHECKOUT" && NX_WORKSPACE_ROOT_PATH="$CHECKOUT" NX_DAEMON=false npx nx "$@")
}

run_sql() {
  local database=$1 statement=$2
  docker exec "$DATABASE_CONTAINER" psql -qtAX -U "$DATABASE_USER" -d "$database" -c "$statement"
}
