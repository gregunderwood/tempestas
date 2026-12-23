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
# ptah sends API requests as soon as the server answers, so the app is set up on another port first.
readonly SETUP_PORT_OFFSET=100
readonly RELEASE_SOURCE_PORT_OFFSET=400
# The running release is unknown from a checkout, so the source serves the one after the release it is cut from.
readonly STAND_IN_RELEASES=(0.5.0 0.6.0)
SERVER_PORT=$((SERVING_PORT + SETUP_PORT_OFFSET))
readonly WEB_PORT="${PTAH_WEB_PORT:?$USAGE}"
readonly CHECKOUT="${PTAH_CHECKOUT:?$USAGE}"
readonly WORK_DIR="${PTAH_WORK_DIR:?$USAGE}"
readonly SIDE="${PTAH_SIDE:?$USAGE}"
readonly PULL_REQUEST="${PTAH_PULL_REQUEST:?$USAGE}"
readonly CALIBRATED_NODE="sim-pi"
readonly CALIBRATED_SENSOR="scd4x-0"
readonly CALIBRATED_TEMPERATURE_OFFSET="-0.3"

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
  start_stand_in_release_source "$((SERVING_PORT + RELEASE_SOURCE_PORT_OFFSET))" "${STAND_IN_RELEASES[@]}"
  without_mirror_when_asked
  create_database
  build_and_migrate_server "$SIDE"
  copy_zones_from_dev_database
  start_server "$SIDE"
  admit_simulated_nodes
  create_devices_on_simulated_pins
  wait_for_readings_and_rules_cycle
  calibrate_one_sensor
  if is_history_wanted; then
    seed_history runtime "$SIDE"
    seed_history reading "$SIDE"
  fi
}

serve_app() {
  stop_stack
  SERVER_PORT="$SERVING_PORT"
  start_server "$SIDE-serving"
  wait_for_readings_and_rules_cycle
  start_web "$SIDE"
  wait
}

stop_app() {
  stop_stack
  stop_process_group "$RELEASE_SOURCE_PROCESS"
}

# SHOWCASE_WITHOUT_MIRROR=1 is a box with no mirror, such as a follower: Sync now has no folder to leave a request in.
without_mirror_when_asked() {
  if [[ "${SHOWCASE_WITHOUT_MIRROR:-0}" == 1 ]]; then
    EXTRA_SERVER_ENVIRONMENT+=("TEMPESTAS_MIRROR_SYNC_REQUESTS=$WORK_DIR/no-mirror-on-this-box")
  fi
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
