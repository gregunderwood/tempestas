#!/usr/bin/env bash
# tools/showcase/api-capture.sh [--plan <file>] <pr>
# tools/showcase/api-capture.sh --local <base-ref> --plan <file>
# Runs the api-examples requests from a PR's showcase plan on a throwaway server at the merge-base and at head, and posts them.
# When and how to use it: docs/Showcase.md.

set -euo pipefail

readonly USAGE="Usage: tools/showcase/api-capture.sh [--plan <file>] <pr>   or   tools/showcase/api-capture.sh --local <base-ref> --plan <file>"
readonly REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
readonly SERVER_PORT="${SHOWCASE_SERVER_PORT:-7050}"
readonly WEB_PORT="${SHOWCASE_WEB_PORT:-4250}"
readonly COMMENT_MARKER="<!-- showcase-api-examples -->"
readonly API_CAPTURE="$REPO_ROOT/tools/showcase/api-capture.mjs"

source "$REPO_ROOT/tools/lib/console.sh"
source "$REPO_ROOT/tools/lib/failure.sh"
source "$REPO_ROOT/tools/lib/fake-stack.sh"
source "$REPO_ROOT/tools/lib/pull-request-media.sh"
source "$REPO_ROOT/tools/lib/base-checkout.sh"
source "$REPO_ROOT/tools/lib/showcase-capture.sh"
source "$REPO_ROOT/tools/lib/stack-lock.sh"

readonly TOOL_NAME="api-capture"
readonly PORT_VARIABLES="SHOWCASE_SERVER_PORT and SHOWCASE_WEB_PORT"

WORK_DIR=""
CHECKOUT=""
DATABASE_NAME=""

main() {
  parse_capture_arguments "$@"
  require_plan_and_no_specs
  cd "$REPO_ROOT"
  WORK_DIR="$(mktemp -d -t api-capture.XXXXXX)"
  trap tear_down EXIT

  find_head_and_base
  read_planned_requests
  take_stack_lock "api-examples-$SERVER_PORT"
  require_free_port "$SERVER_PORT"
  require_databases_absent

  check_out_base_worktree "$BASE_SHA" api-capture
  capture_checkout "$BASE_CHECKOUT" before
  capture_checkout "$REPO_ROOT" after
  if $IS_LOCAL; then
    write_local_report api.json
  else
    publish_report api.json
  fi
}

require_plan_and_no_specs() {
  [[ ${#NAMED_ARGUMENTS[@]} -eq 0 ]] || fail_with_usage
  ! $IS_LOCAL || [[ -n "$PLAN_FILE" ]] || fail_with_usage
}

read_planned_requests() {
  node "$API_CAPTURE" items "${PLAN_SOURCE[@]}" --out "$WORK_DIR/items.json" ||
    fail "could not read the api-examples items from the plan"
}

database_name_for() {
  echo "tempestas_showcase_${PULL_REQUEST}_$1"
}

capture_checkout() {
  CHECKOUT=$1
  local label=$2
  say "API examples $label, from $(git -C "$CHECKOUT" rev-parse --short HEAD)"
  DATABASE_NAME="$(database_name_for "$label")"
  create_database
  build_and_migrate_server "$label"
  copy_zones_from_dev_database
  start_server "$label"
  admit_simulated_nodes
  create_devices_on_simulated_pins
  wait_for_readings_and_rules_cycle
  say "Sending the planned requests"
  node "$API_CAPTURE" run --items "$WORK_DIR/items.json" --port "$SERVER_PORT" --out "$WORK_DIR/$label.json" ||
    fail "the requests could not be sent to the $label server"
  stop_stack
}

write_report() {
  local data_url=$1
  node "$API_CAPTURE" report --items "$WORK_DIR/items.json" \
    --before "$WORK_DIR/before.json" --after "$WORK_DIR/after.json" \
    --base-commit "$BASE_SHA" --head-commit "$HEAD_SHA" \
    --pull-request "$PULL_REQUEST" --data-url "$data_url" --out-dir "$WORK_DIR"
}

is_report_postable() {
  true
}

tear_down() {
  local exit_status=$?
  say "Tearing down"
  stop_process_group "$SERVER_PROCESS"
  local database
  for database in "${CREATED_DATABASES[@]}"; do
    docker exec "$DATABASE_CONTAINER" dropdb -U "$DATABASE_USER" --if-exists --force "$database" || true
  done
  remove_worktree "$BASE_CHECKOUT"
  rm -rf "$WORK_DIR"
  warn_if_still_listening "$SERVER_PORT"
  forget_stack_leftovers
  exit "$exit_status"
}

main "$@"
