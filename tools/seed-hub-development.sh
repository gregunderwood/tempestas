#!/usr/bin/env bash
# tools/seed-hub-development.sh [--without-grants]
# Fills a freshly migrated local hub database with the people and sites the hub's screenshots and walkthroughs use:
# a site a release behind, one up to date, one too old to report its contract, one that reports its contract but not
# its release, and one the hub cannot reach.
# The sites are made up, since captures are public and must never name a real host.

set -euo pipefail

readonly USAGE="Usage: tools/seed-hub-development.sh [--without-grants], after npx nx build hub and migrate:run"
readonly REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
readonly HUB_MAIN="$REPO_ROOT/dist/apps/hub/main.js"
readonly DATABASE_CONTAINER="tempestas-db"
readonly UNREACHABLE_SITE="far-field"
readonly UNREACHABLE_LAST_SEEN="3 hours"

function run_hub_command() {
  node "$HUB_MAIN" "$@"
}

# The hub records what it last saw only by reading a leader, and far-field's never answers here.
function remember_unreachable_site() {
  docker exec "$DATABASE_CONTAINER" psql -q -v ON_ERROR_STOP=1 \
    -U "${DATABASE_USER:-tempestas}" -d "${DATABASE_NAME:-tempestas_hub}" -c "
      INSERT INTO site_health
        (site_id, is_reachable, checked_at, last_seen_at, product_version, hub_contract, available_release, reports_release)
      SELECT id, false, now(), now() - interval '$UNREACHABLE_LAST_SEEN', '0.3.0', '1.1', '0.4.0', true
      FROM sites WHERE slug = '$UNREACHABLE_SITE'"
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
# Each leader is a fake one on its own loopback address (FAKE_LEADER_SITES=seeded npx nx fake-leader hub), at HUB_LEADER_PORT.
# The addresses match apps/hub/src/testing/seeded-leaders.ts; far-field's answers nothing until told to start.
run_hub_command add-site north-greenhouse 127.0.0.1 North greenhouse
run_hub_command add-site south-greenhouse 127.0.0.2 South greenhouse
run_hub_command add-site east-greenhouse 127.0.0.3 East greenhouse
run_hub_command add-site old-barn 127.0.0.4 Old barn
run_hub_command add-site "$UNREACHABLE_SITE" 127.0.0.5 Far field
run_hub_command add-site west-greenhouse 127.0.0.6 West greenhouse
remember_unreachable_site
if should_grant "${1:-}"; then
  run_hub_command grant-viewer north-greenhouse visitor@example.com
fi
