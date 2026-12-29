#!/usr/bin/env bash
# Usage: deploy/hub/run-locally.sh [<tempestas-hub amd64 .deb>]: builds the hub's two images from the package, as a
# release does, building the package first when none is given. Runs the release's compose file and Caddyfile on this
# machine with throwaway secrets and a fake leader, and runs the deploy's smoke check against them, as a viewer of one
# made-up site. Then removes that site, and checks that nobody reaches it and that a second made-up site is untouched.
set -euo pipefail

HUB_DEPLOY_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$HUB_DEPLOY_DIR/../.." && pwd)"
readonly HUB_DEPLOY_DIR REPO_ROOT
readonly NUWA_HOST_SCRIPTS="$REPO_ROOT/infra/hub/node_modules/nuwa/host"
readonly LOCAL_IMAGE_TAG=local
# A .internal name, so Caddy signs it with its own local authority instead of asking Let's Encrypt.
readonly LOCAL_SITE_DOMAIN=hub.tempestas.internal
readonly CADDY_ROOT_CERTIFICATE=/data/caddy/pki/authorities/local/root.crt
readonly SITE_SLUG=north-greenhouse
readonly VIEWER_EMAIL=viewer@example.com
readonly KEPT_SITE_SLUG=south-greenhouse
readonly KEPT_SITE_VIEWER_EMAIL=second-viewer@example.com
readonly NEVER_A_SITE_SLUG=never-a-site
readonly SHOWN_ANSWER_CHARACTERS=100
readonly ACCESS_COOKIE=__Host-hub_access
readonly SITE_COOKIE=__Host-hub_site
readonly REFUSED_CHANGE='POST /api/devices/1/on'
readonly REPOSITORY_TAG=local
readonly REPOSITORY_PORT="${HUB_LOCAL_REPOSITORY_PORT:-8657}"
# shellcheck source=tools/lib/hub-images.sh
. "$REPO_ROOT/tools/lib/hub-images.sh"
hub_package_file="${1:-}"
certificate_file=""
caddy_address=""
work_directory=""
kept_site_cookie=""
repository_server=""

main() {
  require_nuwa_installed
  trap stop_stack EXIT
  build_images
  export_release_environment
  start_stack
  enter_site_with_viewer "$SITE_SLUG" "$VIEWER_EMAIL" North greenhouse
  enter_site_with_viewer "$KEPT_SITE_SLUG" "$KEPT_SITE_VIEWER_EMAIL" South greenhouse
  trust_local_certificates
  open_viewer_sessions
  run_smoke_check
  require_change_never_reached_leader
  remove_site
  require_removed_site_unknown
  require_kept_site_open
  require_removal_refused "$SITE_SLUG"
  require_removal_refused "$NEVER_A_SITE_SLUG"
}

require_nuwa_installed() {
  [ -d "$NUWA_HOST_SCRIPTS" ] || { echo "Run npx nx install hub-infra first." >&2; exit 1; }
}

build_images() {
  local hub_version service
  [ -n "$hub_package_file" ] || hub_package_file="$("$REPO_ROOT/tools/build-hub-deb.sh" amd64)"
  hub_version="$(dpkg-deb --field "$hub_package_file" Version)"
  serve_package_as_repository
  for service in "${HUB_IMAGE_SERVICES[@]}"; do
    echo "Building the $service image from tempestas-hub=$hub_version"
    build_hub_image "$REPO_ROOT" "$service" "$hub_version" \
      "deb [trusted=yes] http://127.0.0.1:$REPOSITORY_PORT ./" "tempestas-hub/$service:$LOCAL_IMAGE_TAG"
  done
}

serve_package_as_repository() {
  work_directory="$(mktemp -d)"
  lay_out_package_as_repository "$REPO_ROOT" "$hub_package_file" "$work_directory" "$REPOSITORY_TAG"
  repository_server="$(serve_apt_repository "$work_directory" "$REPOSITORY_PORT")"
}

export_release_environment() {
  export COMPOSE_PROJECT_NAME=tempestas-hub-local
  export COMPOSE_PROGRESS=quiet
  export COMPOSE_FILE="$HUB_DEPLOY_DIR/docker-compose.yml:$HUB_DEPLOY_DIR/docker-compose.local.yml"
  export HUB_IMAGE="tempestas-hub/hub:$LOCAL_IMAGE_TAG"
  export CADDY_IMAGE="tempestas-hub/caddy:$LOCAL_IMAGE_TAG"
  export SITE_DOMAIN=$LOCAL_SITE_DOMAIN
  export HUB_OWNER_EMAIL=owner@example.com
  export OIDC_CLIENT_ID=local-smoke-check-client
  DATABASE_PASSWORD="$(openssl rand -hex 32)"
  HUB_SESSION_KEY="$(openssl rand -base64 48)"
  OIDC_CLIENT_SECRET="$(openssl rand -hex 32)"
  export DATABASE_PASSWORD HUB_SESSION_KEY OIDC_CLIENT_SECRET
}

start_stack() {
  echo "Starting Postgres, then migrating as a release does"
  docker compose up --detach --wait postgres
  docker compose run --rm --no-deps -T hub node main.js migrate:run
  echo "Starting the hub and Caddy"
  docker compose up --detach --wait
  docker compose ps --format '{{.Service}}: {{.Status}}'
}

run_hub_command() {
  docker compose exec -T hub node main.js "$@"
}

enter_site_with_viewer() {
  local slug=$1 viewer_email=$2
  shift 2
  echo "Entering $slug at the fake leader, with viewer granted to $viewer_email"
  run_hub_command invite "$viewer_email"
  run_hub_command add-site "$slug" fake-leader "$@"
  run_hub_command grant-viewer "$slug" "$viewer_email"
}

trust_local_certificates() {
  certificate_file="$(mktemp)"
  docker compose cp "caddy:$CADDY_ROOT_CERTIFICATE" "$certificate_file" >/dev/null
  caddy_address="$(docker inspect --format '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' \
    "$(docker compose ps --quiet caddy)")"
  export CURL_CA_BUNDLE="$certificate_file"
}

open_viewer_sessions() {
  SMOKE_SITE_COOKIE="$(open_viewer_session "$SITE_SLUG" "$VIEWER_EMAIL")"
  export SMOKE_SITE_COOKIE
  kept_site_cookie="$(open_viewer_session "$KEPT_SITE_SLUG" "$KEPT_SITE_VIEWER_EMAIL")"
}

# Prints the site's cookie, so everything it says goes to stderr.
# Signing in needs Google, so the viewer's hub session is written straight to the database
# and its cookie signed with this run's throwaway key. Everything after that is the real path.
open_viewer_session() {
  local slug=$1 viewer_email=$2
  local session_id expires_at_milliseconds access_token ticket_answer enter_url site_cookie
  session_id="$(docker compose exec -T postgres psql -U hub -d hub -tAq -c \
    "INSERT INTO sessions (person_id, expires_at) SELECT id, now() + interval '1 hour' FROM people WHERE email = '$viewer_email' RETURNING id")"
  expires_at_milliseconds=$(( ($(date +%s) + 600) * 1000 ))
  access_token="$session_id.$expires_at_milliseconds.$(sign_claims "$session_id.$expires_at_milliseconds")"
  ticket_answer="$(curl -s --resolve "$SITE_DOMAIN:443:$caddy_address" -X POST \
    -H "Origin: https://$SITE_DOMAIN" -H "Cookie: $ACCESS_COOKIE=$access_token" \
    "https://$SITE_DOMAIN/api/sites/$slug/ticket")"
  enter_url="$(sed -n 's/.*"enterUrl":"\([^"]*\)".*/\1/p' <<<"$ticket_answer")"
  [ -n "$enter_url" ] || { echo "No ticket for $slug: $ticket_answer" >&2; exit 1; }
  echo "Opening $slug as $viewer_email through ${enter_url%%\?*}" >&2
  site_cookie="$(curl -s -o /dev/null -D - --resolve "$slug.$SITE_DOMAIN:443:$caddy_address" "$enter_url" |
    sed -n "s/^set-cookie: \($SITE_COOKIE=[^;]*\);.*/\1/Ip" | tr -d '\r')"
  [ -n "$site_cookie" ] || { echo "No site cookie from ${enter_url%%\?*}" >&2; exit 1; }
  echo "$site_cookie"
}

sign_claims() {
  printf '%s' "$1" | openssl dgst -sha256 -hmac "$HUB_SESSION_KEY" -binary | base64 | tr '+/' '-_' | tr -d '='
}

run_smoke_check() {
  echo "Smoke check against $SITE_DOMAIN and $SITE_SLUG.$SITE_DOMAIN at $caddy_address"
  HOST_PUBLIC_IP="$caddy_address" SMOKE_SITE_SLUG="$SITE_SLUG" \
    SMOKE_CHECK_HELPERS="$NUWA_HOST_SCRIPTS/smoke-check-helpers.sh" "$HUB_DEPLOY_DIR/smoke-check.sh"
  echo "Smoke check passed"
}

require_change_never_reached_leader() {
  local leader_log
  leader_log="$(docker compose logs --no-log-prefix fake-leader)"
  grep -q 'received GET /api/nodes' <<<"$leader_log" ||
    { echo "The fake leader never saw the viewer's GET /api/nodes" >&2; exit 1; }
  if grep -q "received $REFUSED_CHANGE" <<<"$leader_log"; then
    echo "The fake leader received $REFUSED_CHANGE" >&2
    exit 1
  fi
  echo "The fake leader saw the viewer's looks and never saw $REFUSED_CHANGE:"
  grep -v 'GET /fake-leader-health' <<<"$leader_log" | grep 'received' || true
}

remove_site() {
  echo "Removing $SITE_SLUG, whose viewer still holds its cookie"
  run_hub_command remove-site "$SITE_SLUG"
}

require_removed_site_unknown() {
  local looks_before
  looks_before="$(count_looks_at_leader)"
  expect_nodes_answer 404 'No site is served at this address' "$SITE_SLUG" "$SMOKE_SITE_COOKIE"
  [ "$(count_looks_at_leader)" = "$looks_before" ] ||
    { echo "The fake leader heard from $SITE_SLUG after it was removed" >&2; exit 1; }
  echo "The fake leader heard nothing from $SITE_SLUG"
}

require_kept_site_open() {
  expect_nodes_answer 200 '^\[' "$KEPT_SITE_SLUG" "$kept_site_cookie"
}

expect_nodes_answer() {
  local expected_status=$1 pattern=$2 slug=$3 site_cookie=$4 answer status body
  local url="https://$slug.$SITE_DOMAIN/api/nodes"
  answer="$(curl -s --max-time 15 --resolve "$slug.$SITE_DOMAIN:443:$caddy_address" \
    -H "Cookie: $site_cookie" -w '\n%{http_code}' "$url")"
  status="${answer##*$'\n'}"
  body="${answer%$'\n'*}"
  echo "$status GET $url as its viewer: ${body:0:SHOWN_ANSWER_CHARACTERS}"
  [ "$status" = "$expected_status" ] && grep -q "$pattern" <<<"$body" ||
    { echo "expected $expected_status matching $pattern" >&2; exit 1; }
}

count_looks_at_leader() {
  docker compose logs --no-log-prefix fake-leader | grep -c 'received GET /api/nodes' || true
}

require_removal_refused() {
  local slug=$1 rows_before exit_status=0 answer
  rows_before="$(list_site_rows)"
  answer="$(run_hub_command remove-site "$slug" 2>&1)" || exit_status=$?
  echo "remove-site $slug ended with status $exit_status: $answer"
  [ "$exit_status" -ne 0 ] && grep -q "No site is called $slug" <<<"$answer" ||
    { echo "expected a refusal naming $slug" >&2; exit 1; }
  [ "$(list_site_rows)" = "$rows_before" ] || { echo "The refused removal changed something" >&2; exit 1; }
  echo "Nothing changed: ${rows_before//$'\n'/, }"
}

list_site_rows() {
  docker compose exec -T postgres psql -U hub -d hub -tA -F ' viewed by ' -c \
    "SELECT slug, email FROM sites LEFT JOIN site_grants ON site_id = sites.id LEFT JOIN people ON person_id = people.id ORDER BY slug, email"
}

stop_stack() {
  [ -z "$certificate_file" ] || rm -f "$certificate_file"
  [ -z "$repository_server" ] || kill "$repository_server" 2>/dev/null || true
  [ -z "$work_directory" ] || rm -rf "$work_directory"
  docker compose down --volumes --remove-orphans >/dev/null 2>&1 || true
}

main
