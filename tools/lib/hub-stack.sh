# Sourced by tools/hub-showcase-app.sh, tools/hub-e2e-stack.sh and tools/hub-site-check.sh, after tools/lib/fake-stack.sh: a throwaway hub with the fake sign-in.
# The caller sets SERVER_PORT, the hub's, and WEB_PORT, hub-web's, with the rest fake-stack.sh asks for.

readonly ISSUER_PORT_OFFSET=50
readonly LEADER_PORT_OFFSET=65
readonly LEADER_CONTROL_PORT_OFFSET=66
readonly HOST_CONTROL_PORT_OFFSET=67
readonly HUB_RELEASE_SOURCE_PORT_OFFSET=68
# Short, so a walkthrough sees a leader's change on the sites list within seconds.
readonly SITE_HEALTH_INTERVAL_SECONDS=2
readonly SITE_HEALTH_TIMEOUT_SECONDS=1
readonly HUB_OWNER_EMAIL="owner@example.com"
readonly HUB_INVITED_EMAIL="visitor@example.com"
readonly HUB_CLIENT_ID="hub-showcase"
readonly HUB_CLIENT_SECRET="hub-showcase-secret"
readonly HUB_SESSION_KEY="showcase-only-session-key-never-used-for-real-0123456789"
readonly ISSUER_PORT=$((SERVER_PORT + ISSUER_PORT_OFFSET))
readonly LEADER_PORT=$((SERVER_PORT + LEADER_PORT_OFFSET))
readonly LEADER_CONTROL_PORT=$((SERVER_PORT + LEADER_CONTROL_PORT_OFFSET))
readonly HOST_CONTROL_PORT=$((SERVER_PORT + HOST_CONTROL_PORT_OFFSET))
readonly HUB_RELEASE_SOURCE_PORT=$((SERVER_PORT + HUB_RELEASE_SOURCE_PORT_OFFSET))
# The release the hub first runs, and the one its owner can move it to, which no longer serves contract 1.0.
readonly HUB_STAND_IN_RELEASES=(0.5.0 0.6.0)
readonly HUB_STAND_IN_CONTRACTS="1.1-1.1"

ISSUER_PROCESS=""
LEADER_PROCESS=""
EXTRA_HUB_ENVIRONMENT=()
HUB_SUPERVISOR=()

require_hub_ports_free() {
  require_free_port "$SERVER_PORT"
  require_free_port "$WEB_PORT"
  require_free_port "$ISSUER_PORT"
  require_free_port "$LEADER_PORT"
  require_free_port "$LEADER_CONTROL_PORT"
}

require_hub_database_absent() {
  if run_sql "$DEV_DATABASE" "select 1 from pg_database where datname = '$DATABASE_NAME'" | grep -q 1; then
    fail "database $DATABASE_NAME already exists, probably left by an interrupted run. Drop it with: docker exec $DATABASE_CONTAINER dropdb -U $DATABASE_USER --force $DATABASE_NAME"
  fi
}

start_hub_stack() {
  local label=$1
  create_database
  build_and_migrate_hub "$label"
  seed_hub "$label"
  start_fake_issuer "$label"
  start_hub "$label"
  start_hub_web "$label"
}

build_and_migrate_hub() {
  local label=$1
  say "Building the hub and running its migrations"
  run_nx build hub >"$WORK_DIR/$label-hub-build.log" 2>&1 || fail_with_log "the hub build failed" "$label-hub-build.log"
  run_hub_command migrate:run >"$WORK_DIR/$label-hub-migrate.log" 2>&1 ||
    fail_with_log "the hub's migrations failed" "$label-hub-migrate.log"
}

# The checkout's own seed when it has one, so a side shows the people and sites it knows about.
seed_hub() {
  local label=$1
  say "Seeding the hub with made-up people"
  local seed_script="$CHECKOUT/tools/seed-hub-development.sh"
  if [[ -x "$seed_script" ]]; then
    (cd "$WORK_DIR" && with_hub_environment "$seed_script") >"$WORK_DIR/$label-hub-seed.log" 2>&1
  else
    run_hub_command invite "$HUB_INVITED_EMAIL" >"$WORK_DIR/$label-hub-seed.log" 2>&1
  fi || fail_with_log "seeding the hub failed" "$label-hub-seed.log"
}

start_fake_issuer() {
  local label=$1
  say "Starting the fake sign-in on port $ISSUER_PORT"
  setsid env NX_WORKSPACE_ROOT_PATH="$CHECKOUT" NX_DAEMON=false \
    FAKE_OIDC_PORT="$ISSUER_PORT" \
    FAKE_OIDC_REDIRECT_URIS="$(hub_public_origin)/api/auth/callback" \
    OIDC_CLIENT_ID="$HUB_CLIENT_ID" OIDC_CLIENT_SECRET="$HUB_CLIENT_SECRET" \
    bash -c 'cd "$1" && exec npx nx fake-issuer hub' _ "$CHECKOUT" \
    >"$WORK_DIR/$label-issuer.log" 2>&1 &
  ISSUER_PROCESS=$!
  remember_stack_process_group "$ISSUER_PROCESS"
  wait_until_answering "$(issuer_url)/.well-known/openid-configuration" "$ISSUER_PROCESS" "$label-issuer.log"
}

build_checkout_dashboard() {
  local label=$1
  say "Building the dashboard" >&2
  run_nx build web >"$WORK_DIR/$label-web-build.log" 2>&1 || fail_with_log "the dashboard build failed" "$label-web-build.log"
  echo "$CHECKOUT/dist/apps/web/browser"
}

# A fake leader for each seeded site, on its own loopback address, each serving the dashboard it is given.
start_fake_leader() {
  local label=$1 dashboard_dir=${2:-}
  # A base checkout's fake leader reads an empty dashboard setting as its own folder, so none is passed.
  local dashboard_setting=()
  [[ -z "$dashboard_dir" ]] || dashboard_setting=(FAKE_LEADER_DASHBOARD="$dashboard_dir")
  say "Starting the fake leaders on port $LEADER_PORT"
  setsid env NX_WORKSPACE_ROOT_PATH="$CHECKOUT" NX_DAEMON=false \
    FAKE_LEADER_SITES=seeded FAKE_LEADER_CONTROL_PORT="$LEADER_CONTROL_PORT" \
    FAKE_LEADER_PORT="$LEADER_PORT" "${dashboard_setting[@]}" \
    bash -c 'cd "$1" && exec npx nx fake-leader hub' _ "$CHECKOUT" \
    >"$WORK_DIR/$label-leader.log" 2>&1 &
  LEADER_PROCESS=$!
  remember_stack_process_group "$LEADER_PROCESS"
  wait_until_answering "http://127.0.0.1:$LEADER_PORT/" "$LEADER_PROCESS" "$label-leader.log"
}

# The hub then runs as a stand-in host's child: tempestas.app's at first, or a machine with the hub's package.
run_hub_on_stand_in_host() {
  require_free_port "$HOST_CONTROL_PORT"
  local release_source="http://127.0.0.1:$HUB_RELEASE_SOURCE_PORT"
  STAND_IN_HUB_CONTRACTS="$HUB_STAND_IN_CONTRACTS" \
    start_stand_in_release_source "$HUB_RELEASE_SOURCE_PORT" "${HUB_STAND_IN_RELEASES[@]}"
  curl -sf -o /dev/null -X POST "$release_source/stand-in/next-release"
  mkdir -p "$WORK_DIR/nuwa/release-request" "$WORK_DIR/nuwa/release-status"
  mapfile -t EXTRA_HUB_ENVIRONMENT <"$RELEASE_SOURCE_FOLDER/server-settings.env"
  EXTRA_HUB_ENVIRONMENT+=(
    "HUB_LATEST_RELEASE_URL=$release_source/releases/latest"
    "HUB_RELEASE_REQUESTS=$WORK_DIR/nuwa/release-request"
    "HUB_RELEASE_STATUS_FILE=$WORK_DIR/nuwa/release-status/status.json"
    "TEMPESTAS_STAND_IN_RUNNING_RELEASE=${HUB_STAND_IN_RELEASES[0]}"
  )
  HUB_SUPERVISOR=(node "$REPO_ROOT/tools/lib/stand-in-hub-host.mjs" "$HOST_CONTROL_PORT" "$release_source" --)
}

start_hub() {
  local label=$1
  say "Starting the hub on port $SERVER_PORT"
  local environment
  mapfile -t environment < <(hub_environment)
  (cd "$WORK_DIR" && exec setsid env "${environment[@]}" "${HUB_SUPERVISOR[@]}" node "$CHECKOUT/dist/apps/hub/main.js") \
    >"$WORK_DIR/$label-hub.log" 2>&1 &
  SERVER_PROCESS=$!
  remember_stack_process_group "$SERVER_PROCESS"
  wait_until_answering "http://127.0.0.1:$SERVER_PORT/api/health" "$SERVER_PROCESS" "$label-hub.log"
}

start_hub_web() {
  local label=$1
  say "Starting hub-web on port $WEB_PORT"
  write_hub_proxy_config
  setsid env NX_WORKSPACE_ROOT_PATH="$CHECKOUT" NX_DAEMON=false \
    bash -c 'cd "$1" && shift && exec npx nx serve hub-web "$@"' _ "$CHECKOUT" \
    --port "$WEB_PORT" --proxy-config "$WORK_DIR/hub-proxy.json" \
    >"$WORK_DIR/$label-hub-web.log" 2>&1 &
  WEB_PROCESS=$!
  remember_stack_process_group "$WEB_PROCESS"
  wait_until_answering "http://localhost:$WEB_PORT/sign-in" "$WEB_PROCESS" "$label-hub-web.log"
}

write_hub_proxy_config() {
  cat >"$WORK_DIR/hub-proxy.json" <<JSON
{
  "/api": { "target": "http://localhost:$SERVER_PORT", "secure": false, "ws": true }
}
JSON
}

stop_hub_stack() {
  stop_process_group "$ISSUER_PROCESS"
  ISSUER_PROCESS=""
  stop_process_group "$LEADER_PROCESS"
  LEADER_PROCESS=""
  stop_stack
}

drop_hub_database() {
  docker exec "$DATABASE_CONTAINER" dropdb -U "$DATABASE_USER" --if-exists --force "$DATABASE_NAME"
}

warn_if_hub_still_listening() {
  warn_if_still_listening "$SERVER_PORT"
  warn_if_still_listening "$WEB_PORT"
  warn_if_still_listening "$ISSUER_PORT"
  warn_if_still_listening "$LEADER_PORT"
  warn_if_still_listening "$LEADER_CONTROL_PORT"
  warn_if_still_listening "$HOST_CONTROL_PORT"
  warn_if_still_listening "$HUB_RELEASE_SOURCE_PORT"
}

# Run from the work folder, so the checkout's own apps/hub/.env is never read.
run_hub_command() {
  (cd "$WORK_DIR" && with_hub_environment node "$CHECKOUT/dist/apps/hub/main.js" "$@")
}

# For Playwright, which has none of the hub's settings: the same command, with them written in.
write_hub_command_file() {
  local command_file="$WORK_DIR/hub-command" environment
  mapfile -t environment < <(hub_environment)
  {
    echo '#!/usr/bin/env bash'
    printf 'cd %q && exec env' "$WORK_DIR"
    printf ' %q' "${environment[@]}" node "$CHECKOUT/dist/apps/hub/main.js"
    echo ' "$@"'
  } >"$command_file"
  chmod 700 "$command_file"
  echo "$command_file"
}

with_hub_environment() {
  local environment
  mapfile -t environment < <(hub_environment)
  env "${environment[@]}" "$@"
}

hub_environment() {
  echo NODE_ENV=development
  echo PORT="$SERVER_PORT"
  echo DATABASE_HOST=127.0.0.1
  echo DATABASE_PORT="$DATABASE_PORT"
  echo DATABASE_USER="$DATABASE_USER"
  echo DATABASE_PASSWORD=tempestas
  echo DATABASE_NAME="$DATABASE_NAME"
  echo HUB_PUBLIC_ORIGIN="$(hub_public_origin)"
  echo HUB_SITE_ORIGIN="$(hub_site_origin)"
  echo HUB_LEADER_PORT="$LEADER_PORT"
  echo HUB_SITE_HEALTH_INTERVAL_SECONDS="$SITE_HEALTH_INTERVAL_SECONDS"
  echo HUB_SITE_HEALTH_TIMEOUT_SECONDS="$SITE_HEALTH_TIMEOUT_SECONDS"
  echo HUB_OWNER_EMAIL="$HUB_OWNER_EMAIL"
  echo HUB_SESSION_KEY="$HUB_SESSION_KEY"
  echo OIDC_ISSUER_URL="$(issuer_url)"
  echo OIDC_CLIENT_ID="$HUB_CLIENT_ID"
  echo OIDC_CLIENT_SECRET="$HUB_CLIENT_SECRET"
  local setting
  for setting in "${EXTRA_HUB_ENVIRONMENT[@]}"; do
    echo "$setting"
  done
}

hub_public_origin() {
  echo "http://localhost:$WEB_PORT"
}

# Sites answer on the hub's own port, since hub-web's dev server passes on only /api.
hub_site_origin() {
  echo "http://localhost:$SERVER_PORT"
}

issuer_url() {
  echo "http://127.0.0.1:$ISSUER_PORT"
}

tear_down_hub_stack() {
  local exit_status=$?
  say "Tearing down"
  stop_process_group "$WEB_PROCESS"
  stop_process_group "$SERVER_PROCESS"
  stop_process_group "$ISSUER_PROCESS"
  stop_process_group "$LEADER_PROCESS"
  stop_process_group "${RELEASE_SOURCE_PROCESS:-}"
  drop_hub_database || true
  rm -rf "$WORK_DIR"
  warn_if_hub_still_listening
  forget_stack_leftovers
  exit "$exit_status"
}

# Playwright against the running hub, its public origin in the variable the config reads, the fake leaders' control, the stand-in host's and the hub's shell commands.
run_playwright_against_hub() {
  local base_url_variable=$1 command_file
  shift
  command_file="$(write_hub_command_file)"
  env "$base_url_variable=$(hub_public_origin)" HUB_FAKE_LEADER_CONTROL_URL="http://127.0.0.1:$LEADER_CONTROL_PORT" \
    HUB_HOST_CONTROL_URL="http://127.0.0.1:$HOST_CONTROL_PORT" \
    HUB_RELEASE_SOURCE_URL="http://127.0.0.1:$HUB_RELEASE_SOURCE_PORT" \
    HUB_COMMAND_FILE="$command_file" \
    npx playwright test --config "$PLAYWRIGHT_CONFIG" "$@"
}
