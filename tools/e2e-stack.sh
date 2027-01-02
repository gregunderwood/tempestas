#!/usr/bin/env bash
# tools/e2e-stack.sh [playwright test options...]
# Runs the Playwright specs in apps/web-e2e/src/stack against a throwaway server with the fake driver.
# E2E_STACK_PLAYWRIGHT_CONFIG runs another config on the same stack, such as the walkthroughs.
# E2E_STACK_FOLLOWER=1 sets the stack up as a leader, then serves it as a follower.
# When and how to use it: docs/Testing.md.

set -euo pipefail

readonly REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
readonly SERVER_PORT="${E2E_STACK_SERVER_PORT:-7030}"
readonly WEB_PORT="${E2E_STACK_WEB_PORT:-4230}"
readonly PLAYWRIGHT_CONFIG="${E2E_STACK_PLAYWRIGHT_CONFIG:-apps/web-e2e/playwright.stack.config.ts}"
readonly ZONE_TIMEZONE="${E2E_STACK_ZONE_TIMEZONE:-}"
readonly OFFERED_AGENT_APP="agent-linux"
# The simulated Pi runs the first, so the page offers the second, then a roll back to the first.
readonly OFFERED_AGENT_VERSIONS=(1.2.0 1.2.1)
# The server runs the first, which the source serves; specs move the source on while a page stays open, and the
# unit-first upgrade spec moves the machine from the second to the third.
readonly STAND_IN_RELEASES=(0.4.0 0.5.0 0.6.0)
readonly RELEASE_SOURCE_PORT="${E2E_STACK_RELEASE_SOURCE_PORT:-$((SERVER_PORT + 400))}"

source "$REPO_ROOT/tools/lib/console.sh"
source "$REPO_ROOT/tools/lib/failure.sh"
source "$REPO_ROOT/tools/lib/ptah-stack-lock.sh"
source "$REPO_ROOT/tools/lib/fake-stack.sh"

readonly TOOL_NAME="e2e-stack"
readonly PORT_VARIABLES="E2E_STACK_SERVER_PORT and E2E_STACK_WEB_PORT"

WORK_DIR=""
CHECKOUT="$REPO_ROOT"
DATABASE_NAME="tempestas_e2e_stack"

main() {
  cd "$REPO_ROOT"
  take_stack_lock e2e
  require_free_port "$SERVER_PORT"
  require_free_port "$WEB_PORT"
  require_database_absent

  WORK_DIR="$(mktemp -d -t e2e-stack.XXXXXX)"
  trap tear_down EXIT

  offer_agent_releases
  start_stand_in_release_source "$RELEASE_SOURCE_PORT" "${STAND_IN_RELEASES[@]}"
  start_stand_in_broker_login_helper
  name_server_after_its_node
  run_server_under_stand_in_upgrade_unit "http://127.0.0.1:$RELEASE_SOURCE_PORT" "${STAND_IN_RELEASES[0]}"
  create_database
  build_and_migrate_server stack
  copy_zones_from_dev_database
  move_zones_to_timezone_when_asked
  start_server stack
  admit_simulated_nodes
  follow_when_asked
  start_web stack
  run_stack_specs "$@"
}

follow_when_asked() {
  [[ "${E2E_STACK_FOLLOWER:-0}" == 1 ]] || return 0
  create_devices_on_simulated_pins
  wait_for_readings_and_rules_cycle
  stop_stack
  serve_as_follower
  start_server stack-follower
  wait_for_readings
}

require_database_absent() {
  if run_sql "$DEV_DATABASE" "select 1 from pg_database where datname = '$DATABASE_NAME'" | grep -q 1; then
    fail "database $DATABASE_NAME already exists, probably left by an interrupted run. Drop it with: docker exec $DATABASE_CONTAINER dropdb -U $DATABASE_USER --force $DATABASE_NAME"
  fi
}

offer_agent_releases() {
  say "Writing fake $OFFERED_AGENT_APP releases ${OFFERED_AGENT_VERSIONS[*]}"
  SERVER_DIRECTORY="$WORK_DIR/server"
  node "$REPO_ROOT/tools/lib/write-fake-agent-releases.mjs" \
    "$SERVER_DIRECTORY/agent-releases" "$OFFERED_AGENT_APP" "${OFFERED_AGENT_VERSIONS[@]}"
  EXTRA_SERVER_ENVIRONMENT=("AGENT_RELEASES_URL=http://127.0.0.1:$SERVER_PORT")
}

# A burner's rule differs by day and night, so a script that needs one can run at any hour.
move_zones_to_timezone_when_asked() {
  [[ -n "$ZONE_TIMEZONE" ]] || return 0
  say "Moving every zone on the stack to $ZONE_TIMEZONE"
  run_sql "$DATABASE_NAME" "update zones set rules_config = jsonb_set(rules_config, '{timezone}', to_jsonb('$ZONE_TIMEZONE'::text))"
}

run_stack_specs() {
  say "Running the stack specs"
  E2E_STACK_BASE_URL="http://localhost:$WEB_PORT" E2E_STACK_RELEASE_SOURCE_URL="http://127.0.0.1:$RELEASE_SOURCE_PORT" npx playwright test \
    --config "$PLAYWRIGHT_CONFIG" \
    "$@"
}

tear_down() {
  local exit_status=$?
  say "Tearing down"
  stop_process_group "$WEB_PROCESS"
  stop_process_group "$SERVER_PROCESS"
  stop_process_group "$RELEASE_SOURCE_PROCESS"
  stop_process_group "$BROKER_LOGIN_HELPER_PROCESS"
  docker exec "$DATABASE_CONTAINER" dropdb -U "$DATABASE_USER" --if-exists --force "$DATABASE_NAME" || true
  rm -rf "$WORK_DIR"
  warn_if_still_listening "$SERVER_PORT"
  warn_if_still_listening "$WEB_PORT"
  forget_stack_leftovers
  exit "$exit_status"
}

main "$@"
