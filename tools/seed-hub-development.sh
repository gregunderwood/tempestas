#!/usr/bin/env bash
# tools/seed-hub-development.sh [--without-grants]
# Fills a freshly migrated local hub database with the people and sites the hub's screenshots and walkthroughs use.
# The sites are made up, since captures are public and must never name a real host.

set -euo pipefail

readonly USAGE="Usage: tools/seed-hub-development.sh [--without-grants], after npx nx build hub and migrate:run"
readonly REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
readonly HUB_MAIN="$REPO_ROOT/dist/apps/hub/main.js"

function run_hub_command() {
  node "$HUB_MAIN" "$@"
}

function should_grant() {
  [[ "${1:-}" != "--without-grants" ]]
}

if [[ "${1:-}" == "--help" || ! -f "$HUB_MAIN" ]]; then
  echo "$USAGE" >&2
  exit 1
fi

run_hub_command invite visitor@example.com
run_hub_command invite newcomer@example.com
# Both leaders are the fake leader on this machine (npx nx fake-leader hub), which HUB_LEADER_PORT points at.
run_hub_command add-site north-greenhouse 127.0.0.1 North greenhouse
run_hub_command add-site south-greenhouse 127.0.0.1 South greenhouse
if should_grant "${1:-}"; then
  run_hub_command grant-viewer north-greenhouse visitor@example.com
fi
