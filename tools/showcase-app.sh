#!/usr/bin/env bash
# tools/showcase-app.sh start|stop
# The app ptah screenshots and ptah api-examples capture: a throwaway server with the fake hardware driver, simulated nodes and the web app.
# ptah runs it in each side's checkout, as ptah.config.json's app.start and app.stop say, and sets the PTAH_ variables it reads.

set -euo pipefail

readonly USAGE="Usage: tools/showcase-app.sh start|stop, run by ptah with its PTAH_ variables set"
readonly REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

source "$REPO_ROOT/tools/lib/console.sh"
source "$REPO_ROOT/tools/lib/failure.sh"
source "$REPO_ROOT/tools/lib/ptah-libraries.sh"
source "$REPO_ROOT/tools/lib/fake-stack.sh"

readonly TOOL_NAME="showcase-app"
readonly PORT_VARIABLES="app.ports in ptah.config.json"
readonly SERVING_PORT="${PTAH_SERVER_PORT:?$USAGE}"
# ptah takes an answer on its own ports to mean the app is ready, so the app is set up on another port first.
readonly SETUP_PORT_OFFSET=100
readonly RELEASE_SOURCE_PORT_OFFSET=400
# A checkout knows no release of its own, so the server is told it runs one, and the source offers the next.
readonly RUNNING_RELEASE="${SHOWCASE_RUNNING_RELEASE:-0.4.0}"
readonly STAND_IN_RELEASES=(0.5.0 0.6.0)
readonly OLD_UNIT_REFUSED_REQUEST="system-3b1e0c4a"
readonly LIGHTS_NODE="sim-pi"
readonly LIGHTS_PIN=4
readonly LIGHTS_NAME="lights"
readonly SENSORLESS_ZONE="pumphouse"
readonly SENSORLESS_ZONE_ROLES='["heater","heat_tape"]'
SERVER_PORT=$((SERVING_PORT + SETUP_PORT_OFFSET))
readonly WEB_PORT="${PTAH_WEB_PORT:?$USAGE}"
readonly CHECKOUT="${PTAH_CHECKOUT:?$USAGE}"
readonly WORK_DIR="${PTAH_WORK_DIR:?$USAGE}"
readonly SIDE="${PTAH_SIDE:?$USAGE}"
readonly PULL_REQUEST="${PTAH_PULL_REQUEST:?$USAGE}"
readonly CONFIGURED_NODE="sim-pi"
readonly CALIBRATED_NODE="sim-pi"
readonly CALIBRATED_SENSOR="scd4x-0"
readonly CALIBRATED_TEMPERATURE_OFFSET="-0.3"
readonly WAITING_MACHINE="bench-pi"
readonly REPLACED_NODE="sim-esp32"
readonly FROST_PROTECTED_ZONE="pumphouse"
readonly FROST_PROTECTION_TEMPLATE="frost-protection"

# The history seeders accept only a screenshot database's name, and only the screenshots ask for history.
name_database() {
  if is_history_wanted; then
    echo "tempestas_pr_${PULL_REQUEST}_${SIDE}"
  else
    echo "tempestas_showcase_${SERVING_PORT}_${PULL_REQUEST}_${SIDE}"
  fi
}

main() {
  case "${1:-}" in
    start) start_app ;;
    stop) drop_database ;;
    *)
      echo "$USAGE" >&2
      exit 2
      ;;
  esac
}

# Serves until ptah stops this script's process group; the server and web app run in groups of their own, so they are stopped with it.
start_app() {
  require_database_absent
  require_free_port "$SERVER_PORT"
  trap stop_app EXIT
  set_up_app
  serve_app
}

set_up_app() {
  serve_no_join_command_when_asked
  start_stand_in_release_source "$((SERVING_PORT + RELEASE_SOURCE_PORT_OFFSET))" "${STAND_IN_RELEASES[@]}"
  start_stand_in_broker_login_helper
  name_server_after_its_node
  EXTRA_SERVER_ENVIRONMENT+=("TEMPESTAS_STAND_IN_RUNNING_RELEASE=$RUNNING_RELEASE")
  without_mirror_when_asked
  leave_old_unit_refusal_when_asked
  create_database
  build_and_migrate_server "$SIDE"
  copy_zones_from_dev_database
  start_server "$SIDE"
  admit_simulated_nodes
  create_devices_on_simulated_pins
  make_spare_relay_the_lights
  choose_cut_off_states
  wait_for_readings_and_rules_cycle
  calibrate_one_sensor
  apply_frost_protection
  leave_pumphouse_with_no_sensor_when_asked
  if is_history_wanted; then
    seed_history runtime "$SIDE"
    seed_history reading "$SIDE"
  fi
}

serve_app() {
  stop_stack
  SERVER_PORT="$SERVING_PORT"
  if is_follower_wanted; then
    serve_as_follower
    start_server "$SIDE-serving"
    wait_for_readings
  else
    start_server "$SIDE-serving"
    wait_for_readings_and_rules_cycle
    claim_configured_lines
    switch_lights_on_when_asked
    leave_machines_waiting
  fi
  start_web "$SIDE"
  wait
}

# SHOWCASE_FOLLOWER=1 serves as a follower, which runs no rules, so there is no cycle to wait for.
is_follower_wanted() {
  [[ "${SHOWCASE_FOLLOWER:-0}" == 1 ]]
}

stop_app() {
  stop_stack
  stop_process_group "$RELEASE_SOURCE_PROCESS"
  stop_process_group "$BROKER_LOGIN_HELPER_PROCESS"
}

# Without a mirror nothing serves /join either, so Add hardware says why it cannot make a code.
serve_no_join_command_when_asked() {
  if is_without_mirror; then
    STAND_IN_JOIN_COMMAND=0
  fi
}

# SHOWCASE_WITHOUT_MIRROR=1 is a controller with no mirror, such as a follower: Sync now has no folder to leave a request in.
without_mirror_when_asked() {
  if is_without_mirror; then
    EXTRA_SERVER_ENVIRONMENT+=("TEMPESTAS_MIRROR_SYNC_REQUESTS=$WORK_DIR/no-mirror-on-this-controller")
  fi
}

is_without_mirror() {
  [[ "${SHOWCASE_WITHOUT_MIRROR:-0}" == 1 ]]
}

# So the Hardware page lists machines waiting to join; a side whose app predates Add hardware is left as it is. The answer holds the code, so it is not kept.
leave_machines_waiting() {
  ! is_without_mirror && find_waiting_machines_path >/dev/null || return 0
  say "Leaving $WAITING_MACHINE waiting to join"
  add_machine "{\"name\":\"$WAITING_MACHINE\",\"kind\":\"agent\"}" || fail "could not add $WAITING_MACHINE"
  leave_a_replacement_waiting
}

# Only for the screenshots: the API examples add this machine themselves. A side whose app cannot replace a node refuses the field, and is left with the one machine.
leave_a_replacement_waiting() {
  is_history_wanted || return 0
  say "Leaving a machine waiting to replace $REPLACED_NODE"
  add_machine "{\"name\":\"$REPLACED_NODE\",\"kind\":\"agent\",\"replacesNode\":true}" ||
    say "This side cannot replace a node, so none is left waiting"
}

# A side from before the machines address keeps them at the older one.
find_waiting_machines_path() {
  local path
  for path in machines boxes; do
    if fetch_api "$path" >/dev/null; then
      echo "$path"
      return
    fi
  done
  return 1
}

add_machine() {
  curl -sf -o /dev/null -X POST "http://127.0.0.1:$SERVER_PORT/api/$(find_waiting_machines_path)" -H 'Content-Type: application/json' -d "$1"
}

# SHOWCASE_OLD_UNIT_REFUSED=1 leaves v0.4.0's unit's refusal of a release request in status.json, on a machine whose dpkg status names no unit.
leave_old_unit_refusal_when_asked() {
  [[ "${SHOWCASE_OLD_UNIT_REFUSED:-0}" == 1 ]] || return 0
  say "Leaving v0.4.0's unit's refusal of a release request in status.json"
  : >"$RELEASE_SOURCE_FOLDER/dpkg-status"
  node "$REPO_ROOT/tools/lib/old-upgrade-unit-status.mjs" refuse "$RELEASE_SOURCE_FOLDER/upgrade-status.json" "$OLD_UNIT_REFUSED_REQUEST"
}

# A lights device the System page guards against, in the greenhouse, which no rule drives; it takes the spare relay from the heat tape.
make_spare_relay_the_lights() {
  say "Making $LIGHTS_NODE's pin $LIGHTS_PIN the $LIGHTS_NAME"
  local lights_id zone_id
  lights_id="$(find_device_id "$LIGHTS_NODE" "$LIGHTS_PIN")"
  zone_id="$(find_node_field "$LIGHTS_NODE" zoneId)"
  curl -sf -X PUT "http://127.0.0.1:$SERVER_PORT/api/devices/$lights_id" -H 'Content-Type: application/json' \
    -d "{\"name\":\"$LIGHTS_NAME\",\"role\":\"lights\",\"zoneId\":\"$zone_id\",\"rulesEnabled\":false}" >/dev/null ||
    fail "could not make $LIGHTS_NODE's pin $LIGHTS_PIN the $LIGHTS_NAME"
}

choose_cut_off_states() {
  say "Choosing off while cut off for each of $CONFIGURED_NODE's devices"
  run_api_steps '
    const devices = await request("GET", "devices");
    for (const device of devices.filter((candidate) => candidate.nodeId === slug)) {
      await request("PUT", `devices/${device.id}`, { isOnWhenCutOff: false });
    }' || fail "could not choose what $CONFIGURED_NODE's devices do while cut off"
}

# Sent to the serving server's node, since the fake driver forgets its settings with the server.
claim_configured_lines() {
  say "Sending $CONFIGURED_NODE its configuration, so it claims its lines"
  run_api_steps '
    const node = (await request("GET", "nodes")).find((candidate) => candidate.slug === slug);
    const { sensor, lines, boardSettings } = node.configuration;
    await request("POST", `nodes/${node.id}/configuration`, {
      sensor,
      lines: lines.map(({ pin, failsafe }) => ({ pin, failsafe })),
      ...(boardSettings ? { boardSettings } : {}),
    });' || fail "could not send $CONFIGURED_NODE its configuration"
}

run_api_steps() {
  local steps=$1
  node -e '
    const [origin, slug, steps] = process.argv.slice(1);
    const request = async (method, path, body) => {
      const response = await fetch(`${origin}/api/${path}`, {
        method,
        headers: { "Content-Type": "application/json" },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      if (!response.ok) throw new Error(`${method} ${path}: ${response.status} ${await response.text()}`);
      return response.json();
    };
    const AsyncFunction = (async () => {}).constructor;
    new AsyncFunction("request", "slug", steps)(request, slug).catch((error) => {
      console.error(error.message);
      process.exit(1);
    });' "http://127.0.0.1:$SERVER_PORT" "$CONFIGURED_NODE" "$steps"
}

# SHOWCASE_LIGHTS_ON=1 switches them on once the serving server's nodes have said hello, since a node boots with its pins off.
switch_lights_on_when_asked() {
  [[ "${SHOWCASE_LIGHTS_ON:-0}" == 1 ]] || return 0
  say "Switching the $LIGHTS_NAME on"
  curl -sf -X POST "http://127.0.0.1:$SERVER_PORT/api/devices/$(find_device_id "$LIGHTS_NODE" "$LIGHTS_PIN")/on" >/dev/null ||
    fail "could not switch the $LIGHTS_NAME on"
}

# SHOWCASE_PUMPHOUSE_NO_SENSOR=1 moves the pumphouse's only node to another zone; its relays stay, so the zone drives them with no sensor.
leave_pumphouse_with_no_sensor_when_asked() {
  [[ "${SHOWCASE_PUMPHOUSE_NO_SENSOR:-0}" == 1 ]] || return 0
  local pumphouse_id other_zone_id node_slug
  pumphouse_id="$(run_sql "$DATABASE_NAME" "select id from zones where slug = '$SENSORLESS_ZONE'")"
  other_zone_id="$(run_sql "$DATABASE_NAME" "select id from zones where slug <> '$SENSORLESS_ZONE' order by slug limit 1")"
  node_slug="$(find_node_slug_in_zone "$pumphouse_id")"
  say "Moving $node_slug out of the $SENSORLESS_ZONE, leaving it no sensor"
  curl -sf -X PUT "http://127.0.0.1:$SERVER_PORT/api/nodes/$(find_node_id "$node_slug")" -H 'Content-Type: application/json' \
    -d "{\"zoneId\":\"$other_zone_id\",\"acknowledgedRolesLeftWithNoSensor\":{\"zoneId\":\"$pumphouse_id\",\"roles\":$SENSORLESS_ZONE_ROLES}}" >/dev/null ||
    fail "could not move $node_slug out of the $SENSORLESS_ZONE"
}

find_node_slug_in_zone() {
  local zone_id=$1
  fetch_api nodes |
    node -e 'let input = ""; process.stdin.on("data", (chunk) => (input += chunk)).on("end", () => {
      const node = JSON.parse(input).find((candidate) => candidate.zoneId === process.argv[1]);
      if (!node) process.exit(1);
      console.log(node.slug);
    });' "$zone_id" || fail "no node is in zone $zone_id"
}

find_device_id() {
  local slug=$1 pin=$2 node_id
  node_id="$(find_node_id "$slug")"
  fetch_api devices |
    node -e 'let input = ""; process.stdin.on("data", (chunk) => (input += chunk)).on("end", () => {
      const [slug, nodeId, pin] = process.argv.slice(1);
      const device = JSON.parse(input).find((candidate) => [slug, nodeId].includes(candidate.nodeId) && candidate.gpio === Number(pin));
      if (!device) process.exit(1);
      console.log(device.id);
    });' "$slug" "$node_id" "$pin" || fail "no device on $slug's pin $pin"
}

find_node_field() {
  local slug=$1 field=$2
  fetch_api nodes |
    node -e 'let input = ""; process.stdin.on("data", (chunk) => (input += chunk)).on("end", () => {
      const node = JSON.parse(input).find((candidate) => candidate.slug === process.argv[1]);
      if (!node || node[process.argv[2]] == null) process.exit(1);
      console.log(node[process.argv[2]]);
    });' "$slug" "$field" || fail "$slug has no $field"
}

# So the pages show a calibrated sensor beside uncalibrated ones; a side whose app predates calibrations is left as it is.
calibrate_one_sensor() {
  fetch_api calibrations >/dev/null || return 0
  say "Calibrating $CALIBRATED_NODE's $CALIBRATED_SENSOR temperature by $CALIBRATED_TEMPERATURE_OFFSET °C"
  local node_id
  node_id="$(find_node_id "$CALIBRATED_NODE")"
  curl -sf -X PUT "http://127.0.0.1:$SERVER_PORT/api/nodes/$node_id/calibrations/$CALIBRATED_SENSOR/temperature" \
    -H 'Content-Type: application/json' -d "{\"offset\":$CALIBRATED_TEMPERATURE_OFFSET}" >/dev/null ||
    fail "could not calibrate $CALIBRATED_NODE's $CALIBRATED_SENSOR"
}

# So the zones page shows a template applied and logged; a side whose app predates templates, or a dev database with no such zone, is left as it is.
apply_frost_protection() {
  fetch_api zones/templates >/dev/null || return 0
  local zone_id
  zone_id="$(find_zone_id "$FROST_PROTECTED_ZONE")" || return 0
  say "Applying $FROST_PROTECTION_TEMPLATE to the $FROST_PROTECTED_ZONE zone"
  curl -sf -X POST "http://127.0.0.1:$SERVER_PORT/api/zones/$zone_id/template" \
    -H 'Content-Type: application/json' -d "{\"template\":\"$FROST_PROTECTION_TEMPLATE\"}" >/dev/null ||
    fail "could not apply $FROST_PROTECTION_TEMPLATE to the $FROST_PROTECTED_ZONE zone"
}

find_zone_id() {
  local slug=$1
  fetch_api zones |
    node -e 'let input = ""; process.stdin.on("data", (chunk) => (input += chunk)).on("end", () => {
      const zone = JSON.parse(input).find((candidate) => candidate.slug === process.argv[1]);
      if (!zone) process.exit(1);
      console.log(zone.id);
    });' "$slug"
}

find_node_id() {
  local slug=$1
  fetch_api nodes |
    node -e 'let input = ""; process.stdin.on("data", (chunk) => (input += chunk)).on("end", () => {
      const node = JSON.parse(input).find((candidate) => candidate.slug === process.argv[1]);
      if (!node) process.exit(1);
      console.log(node.id);
    });' "$slug" || fail "$slug is not admitted"
}

require_database_absent() {
  if run_sql "$DEV_DATABASE" "select 1 from pg_database where datname = '$DATABASE_NAME'" | grep -q 1; then
    fail "database $DATABASE_NAME already exists, probably left by an interrupted run. Drop it with: docker exec $DATABASE_CONTAINER dropdb -U $DATABASE_USER --force $DATABASE_NAME"
  fi
}

is_history_wanted() {
  [[ "${PTAH_SEED_HISTORY:-0}" == 1 ]]
}

# After the first readings: heaters follow the temperatures seeded for the probes that have reported, and readings are seeded up to each probe's first real one.
seed_history() {
  local history=$1 label=$2
  say "Seeding $label with simulated $history history"
  node "$(seeder_for_checkout "seed-$history-history.mjs")" "$DATABASE_NAME" >"$WORK_DIR/$label-$history-history.log" 2>&1 ||
    fail_with_log "seeding the $history history failed" "$label-$history-history.log"
}

# The side's own seeder, so before shows the base's history; this checkout's when the base predates it.
seeder_for_checkout() {
  local seeder=$1
  if [[ -f "$CHECKOUT/tools/$seeder" ]]; then
    echo "$CHECKOUT/tools/$seeder"
  else
    echo "$REPO_ROOT/tools/$seeder"
  fi
}

drop_database() {
  docker exec "$DATABASE_CONTAINER" dropdb -U "$DATABASE_USER" --if-exists --force "$DATABASE_NAME"
}

DATABASE_NAME="$(name_database)"
main "$@"
