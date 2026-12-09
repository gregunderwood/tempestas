#!/usr/bin/env bash
# Usage: deploy/hub/run-locally.sh: builds the hub's two images, runs the release's compose file and
# Caddyfile on this machine with throwaway secrets, and runs the deploy's smoke check against them.
set -euo pipefail

HUB_DEPLOY_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$HUB_DEPLOY_DIR/../.." && pwd)"
readonly HUB_DEPLOY_DIR REPO_ROOT
readonly NUWA_HOST_SCRIPTS="$REPO_ROOT/infra/hub/node_modules/nuwa/host"
readonly LOCAL_IMAGE_TAG=local
# A .internal name, so Caddy signs it with its own local authority instead of asking Let's Encrypt.
readonly LOCAL_SITE_DOMAIN=hub.tempestas.internal
readonly CADDY_ROOT_CERTIFICATE=/data/caddy/pki/authorities/local/root.crt
certificate_file=""

main() {
  require_nuwa_installed
  build_images
  export_release_environment
  trap stop_stack EXIT
  start_stack
  run_smoke_check
}

require_nuwa_installed() {
  [ -d "$NUWA_HOST_SCRIPTS" ] || { echo "Run npx nx install hub-infra first." >&2; exit 1; }
}

build_images() {
  local service
  for service in hub caddy; do
    echo "Building the $service image"
    docker build --quiet --file "$HUB_DEPLOY_DIR/$service.Dockerfile" \
      --tag "tempestas-hub/$service:$LOCAL_IMAGE_TAG" "$REPO_ROOT" >/dev/null
  done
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

run_smoke_check() {
  local caddy_address
  certificate_file="$(mktemp)"
  docker compose cp "caddy:$CADDY_ROOT_CERTIFICATE" "$certificate_file" >/dev/null
  caddy_address="$(docker inspect --format '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' \
    "$(docker compose ps --quiet caddy)")"
  echo "Smoke check against $SITE_DOMAIN at $caddy_address"
  CURL_CA_BUNDLE="$certificate_file" HOST_PUBLIC_IP="$caddy_address" \
    SMOKE_CHECK_HELPERS="$NUWA_HOST_SCRIPTS/smoke-check-helpers.sh" "$HUB_DEPLOY_DIR/smoke-check.sh"
  echo "Smoke check passed"
}

stop_stack() {
  [ -z "$certificate_file" ] || rm -f "$certificate_file"
  docker compose down --volumes --remove-orphans >/dev/null 2>&1 || true
}

main
