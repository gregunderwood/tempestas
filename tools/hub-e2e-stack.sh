#!/usr/bin/env bash
# tools/hub-e2e-stack.sh [playwright test options...]
# Records the hub's walkthroughs in apps/web-e2e/src/hub-walkthroughs against a throwaway hub with made-up people, the fake sign-in and the fake leader.
# ptah walkthrough runs it as the hub app's record command; npx nx record-hub-walkthroughs web-e2e runs it by hand.

set -euo pipefail

readonly REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
readonly SERVER_PORT="${HUB_E2E_STACK_SERVER_PORT:-7330}"
readonly WEB_PORT="${HUB_E2E_STACK_WEB_PORT:-4330}"
readonly PLAYWRIGHT_CONFIG="apps/web-e2e/playwright.hub-walkthrough.config.ts"

source "$REPO_ROOT/tools/lib/console.sh"
source "$REPO_ROOT/tools/lib/failure.sh"
source "$REPO_ROOT/tools/lib/ptah-stack-lock.sh"
source "$REPO_ROOT/tools/lib/fake-stack.sh"

readonly TOOL_NAME="hub-e2e-stack"
readonly PORT_VARIABLES="HUB_E2E_STACK_SERVER_PORT and HUB_E2E_STACK_WEB_PORT"
readonly CHECKOUT="$REPO_ROOT"
readonly DATABASE_NAME="tempestas_hub_e2e_stack"

WORK_DIR=""

source "$REPO_ROOT/tools/lib/hub-stack.sh"

main() {
  cd "$REPO_ROOT"
  take_stack_lock e2e
  require_hub_ports_free
  require_hub_database_absent

  WORK_DIR="$(mktemp -d -t hub-e2e-stack.XXXXXX)"
  trap tear_down EXIT

  start_hub_stack stack
  local dashboard_dir
  dashboard_dir="$(build_checkout_dashboard stack)"
  start_fake_leader stack "$dashboard_dir"
  run_walkthroughs "$@"
}

run_walkthroughs() {
  say "Running the hub walkthroughs"
  HUB_WALKTHROUGH_BASE_URL="$(hub_public_origin)" npx playwright test \
    --config "$PLAYWRIGHT_CONFIG" \
    "$@"
}

tear_down() {
  local exit_status=$?
  say "Tearing down"
  stop_process_group "$WEB_PROCESS"
  stop_process_group "$SERVER_PROCESS"
  stop_process_group "$ISSUER_PROCESS"
  stop_process_group "$LEADER_PROCESS"
  drop_hub_database || true
  rm -rf "$WORK_DIR"
  warn_if_hub_still_listening
  forget_stack_leftovers
  exit "$exit_status"
}

main "$@"
