#!/usr/bin/env bash
# tools/hub-showcase-app.sh start|stop
# The hub app ptah screenshots and ptah api-examples capture: a throwaway hub with made-up people and sites, the fake sign-in, fake leaders and hub-web.
# ptah runs it in each side's checkout, as the hub app in ptah.config.json says, and sets the PTAH_ variables it reads.

set -euo pipefail

readonly USAGE="Usage: tools/hub-showcase-app.sh start|stop, run by ptah with its PTAH_ variables set"
readonly REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

source "$REPO_ROOT/tools/lib/console.sh"
source "$REPO_ROOT/tools/lib/failure.sh"
source "$REPO_ROOT/tools/lib/ptah-libraries.sh"
source "$REPO_ROOT/tools/lib/fake-stack.sh"

readonly TOOL_NAME="hub-showcase-app"
readonly PORT_VARIABLES="apps.hub.ports in ptah.config.json"
readonly SERVER_PORT="${PTAH_SERVER_PORT:?$USAGE}"
readonly WEB_PORT="${PTAH_WEB_PORT:?$USAGE}"
readonly CHECKOUT="${PTAH_CHECKOUT:?$USAGE}"
readonly WORK_DIR="${PTAH_WORK_DIR:?$USAGE}"
readonly SIDE="${PTAH_SIDE:?$USAGE}"
readonly PULL_REQUEST="${PTAH_PULL_REQUEST:?$USAGE}"
readonly DATABASE_NAME="tempestas_hub_showcase_${SERVER_PORT}_${PULL_REQUEST}_${SIDE}"

source "$REPO_ROOT/tools/lib/hub-stack.sh"

main() {
  case "${1:-}" in
    start) start_app ;;
    stop) drop_hub_database ;;
    *)
      echo "$USAGE" >&2
      exit 2
      ;;
  esac
}

# Serves until ptah stops this script's process group; the stack's processes run in groups of their own, so they are stopped with it.
start_app() {
  require_hub_database_absent
  require_free_port "$ISSUER_PORT"
  require_free_port "$LEADER_PORT"
  require_free_port "$LEADER_CONTROL_PORT"
  trap stop_hub_stack EXIT
  start_fake_leader "$SIDE"
  start_hub_stack "$SIDE"
  wait
}

main "$@"
