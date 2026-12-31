#!/usr/bin/env bash
# tools/check-join-code.sh
# Exchanges Add hardware's one-time codes by direct calls against a throwaway server, database and broker, and shows that
# each works once, that a refused one leaves no login, and that no code or password is kept anywhere.
# The broker-login helper and the mirror's /join are stand-ins; tools/check-server-deb.sh uses the real helper.

set -euo pipefail

readonly REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
readonly SERVER_PORT="${CHECK_JOIN_CODE_SERVER_PORT:-7070}"
readonly WEB_PORT=4270
readonly BROKER_PORT="${CHECK_JOIN_CODE_BROKER_PORT:-7071}"
readonly MIRROR_PORT="${CHECK_JOIN_CODE_MIRROR_PORT:-7072}"
readonly CHECK_ENVIRONMENT="join-code-check"
readonly CODE_LIFETIME_SECONDS=45
readonly HELPER_WAIT_MILLISECONDS=3000

source "$REPO_ROOT/tools/lib/console.sh"
source "$REPO_ROOT/tools/lib/failure.sh"
source "$REPO_ROOT/tools/lib/ptah-stack-lock.sh"
source "$REPO_ROOT/tools/lib/fake-stack.sh"

readonly TOOL_NAME="check-join-code"
readonly PORT_VARIABLES="CHECK_JOIN_CODE_SERVER_PORT, CHECK_JOIN_CODE_BROKER_PORT and CHECK_JOIN_CODE_MIRROR_PORT"

WORK_DIR=""
CHECKOUT="$REPO_ROOT"
DATABASE_NAME="tempestas_join_code_check"
BROKER_PROCESS=""

main() {
  cd "$REPO_ROOT"
  take_stack_lock join-code
  require_free_port "$SERVER_PORT"
  require_free_port "$BROKER_PORT"
  make_work_folder
  trap tear_down EXIT

  start_throwaway_broker
  mark_broker_as_this_checks_own
  start_stand_in_release_source "$MIRROR_PORT" 0.5.0
  start_stand_in_broker_login_helper
  choose_server_settings
  create_database
  build_and_migrate_server join-code
  start_server join-code
  check_join_codes
}

# Under the checkout, because mosquitto's AppArmor profile refuses a configuration in /tmp.
make_work_folder() {
  mkdir -p "$REPO_ROOT/dist"
  WORK_DIR="$(mktemp -d "$REPO_ROOT/dist/join-code-check.XXXXXX")"
}

start_throwaway_broker() {
  say "Starting a throwaway broker on port $BROKER_PORT"
  printf '%s\n' "listener $BROKER_PORT 127.0.0.1" 'allow_anonymous true' 'persistence false' >"$WORK_DIR/mosquitto.conf"
  setsid mosquitto -c "$WORK_DIR/mosquitto.conf" >"$WORK_DIR/mosquitto.log" 2>&1 &
  BROKER_PROCESS=$!
  remember_stack_process_group "$BROKER_PROCESS"
  wait_until is_broker_listening || fail_with_log "the throwaway broker never started" mosquitto.log
}

# The server refuses a broker that does not carry its environment's marker, so it can never reach real equipment.
mark_broker_as_this_checks_own() {
  mosquitto_pub -h 127.0.0.1 -p "$BROKER_PORT" -q 1 -r -t tempestas/v1/broker/environment \
    -m "{\"schema\":\"brokerEnvironment/1\",\"environment\":\"$CHECK_ENVIRONMENT\"}"
}

is_broker_listening() {
  is_port_listening "$BROKER_PORT"
}

# The last of a repeated setting wins, so the real MQTT driver replaces the fake one here.
choose_server_settings() {
  EXTRA_SERVER_ENVIRONMENT+=(
    HARDWARE_DRIVER=mqtt
    CONTROLLER_ROLE=leader
    "MQTT_URL=mqtt://127.0.0.1:$BROKER_PORT"
    "TEMPESTAS_ENVIRONMENT=$CHECK_ENVIRONMENT"
    "TEMPESTAS_JOIN_CODE_LIFETIME_SECONDS=$CODE_LIFETIME_SECONDS"
    "TEMPESTAS_BROKER_LOGIN_WAIT_MILLISECONDS=$HELPER_WAIT_MILLISECONDS"
  )
}

check_join_codes() {
  env CHECK_SERVER_URL="http://127.0.0.1:$SERVER_PORT" \
    CHECK_BROKER_URL="mqtt://127.0.0.1:$BROKER_PORT" \
    CHECK_ENVIRONMENT="$CHECK_ENVIRONMENT" \
    CHECK_HELPER_FOLDER="$BROKER_LOGIN_FOLDER" \
    CHECK_SERVER_LOG="$WORK_DIR/join-code-server.log" \
    CHECK_DATABASE_CONTAINER="$DATABASE_CONTAINER" \
    CHECK_DATABASE_USER="$DATABASE_USER" \
    CHECK_DATABASE_NAME="$DATABASE_NAME" \
    node "$REPO_ROOT/tools/lib/join-code-checks.mjs"
}

tear_down() {
  local exit_status=$?
  say "Tearing down"
  stop_process_group "$SERVER_PROCESS"
  stop_process_group "$BROKER_LOGIN_HELPER_PROCESS"
  stop_process_group "$RELEASE_SOURCE_PROCESS"
  stop_process_group "$BROKER_PROCESS"
  docker exec "$DATABASE_CONTAINER" dropdb -U "$DATABASE_USER" --if-exists --force "$DATABASE_NAME" || true
  rm -rf "$WORK_DIR"
  forget_stack_leftovers
  exit "$exit_status"
}

main "$@"
