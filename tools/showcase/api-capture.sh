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
readonly SHOWCASE_MANIFEST="$REPO_ROOT/tools/showcase/showcase-manifest.mjs"
readonly LOCAL_OUTPUT_DIR="$REPO_ROOT/dist/showcase/local"

source "$REPO_ROOT/tools/lib/console.sh"
source "$REPO_ROOT/tools/lib/failure.sh"
source "$REPO_ROOT/tools/lib/fake-stack.sh"
source "$REPO_ROOT/tools/lib/pull-request-media.sh"
source "$REPO_ROOT/tools/lib/base-checkout.sh"

readonly TOOL_NAME="api-capture"
readonly PORT_VARIABLES="SHOWCASE_SERVER_PORT and SHOWCASE_WEB_PORT"

PULL_REQUEST=""
PLAN_FILE=""
LOCAL_BASE_REFERENCE=""
IS_LOCAL=false
WORK_DIR=""
BASE_SHA=""
CHECKOUT=""
DATABASE_NAME=""

main() {
  parse_arguments "$@"
  cd "$REPO_ROOT"
  WORK_DIR="$(mktemp -d -t api-capture.XXXXXX)"
  trap tear_down EXIT

  find_head_and_base
  read_planned_requests
  require_free_port "$SERVER_PORT"
  require_databases_absent

  check_out_base_worktree "$BASE_SHA" api-capture
  capture_checkout "$BASE_CHECKOUT" before
  capture_checkout "$REPO_ROOT" after
  if $IS_LOCAL; then
    write_local_report
  else
    publish_report
  fi
}

parse_arguments() {
  while [[ "${1:-}" == --* ]]; do
    case "$1" in
      --plan) PLAN_FILE="$(realpath "${2:?$USAGE}")" && shift ;;
      --local) LOCAL_BASE_REFERENCE="${2:?$USAGE}" && IS_LOCAL=true && shift ;;
      *) fail_with_usage ;;
    esac
    shift
  done
  if $IS_LOCAL; then
    [[ $# -eq 0 && -n "$PLAN_FILE" ]] || fail_with_usage
    PULL_REQUEST="local"
  else
    [[ $# -eq 1 && "$1" =~ ^[0-9]+$ ]] || fail_with_usage
    PULL_REQUEST="$1"
  fi
}

fail_with_usage() {
  echo "$USAGE" >&2
  exit 2
}

find_head_and_base() {
  if $IS_LOCAL; then
    HEAD_SHA="$(git rev-parse HEAD)"
    BASE_SHA="$(find_local_merge_base "$LOCAL_BASE_REFERENCE")"
  else
    require_pull_request_checked_out
    require_media_storage
    BASE_SHA="$(find_pull_request_merge_base "$PULL_REQUEST")"
  fi
  say "Before is ${BASE_SHA:0:7}, after is ${HEAD_SHA:0:7}"
}

read_planned_requests() {
  local plan_source=(--pull-request "$PULL_REQUEST")
  [[ -z "$PLAN_FILE" ]] || plan_source=(--plan "$PLAN_FILE")
  node "$API_CAPTURE" items "${plan_source[@]}" --out "$WORK_DIR/items.json" ||
    fail "could not read the api-examples items from the plan"
}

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

write_local_report() {
  write_report ""
  mkdir -p "$LOCAL_OUTPUT_DIR"
  cp "$WORK_DIR/api.json" "$WORK_DIR/comment.md" "$LOCAL_OUTPUT_DIR/"
  say "Nothing posted or uploaded. The comment it would post:"
  cat "$LOCAL_OUTPUT_DIR/comment.md"
  echo
  echo "  $LOCAL_OUTPUT_DIR/api.json"
  echo "  $LOCAL_OUTPUT_DIR/comment.md"
}

publish_report() {
  write_report "$(media_url_base)/api.json"
  publish_media "$WORK_DIR/api.json"
  say "Posting the API examples on PR #$PULL_REQUEST"
  post_marked_comment "$COMMENT_MARKER" "$WORK_DIR/comment.md"
  say "Recording them in the showcase manifest"
  node "$SHOWCASE_MANIFEST" merge "$PULL_REQUEST" "$WORK_DIR/manifest-items.json"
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
  exit "$exit_status"
}

main "$@"
