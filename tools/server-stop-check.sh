#!/usr/bin/env bash
# tools/server-stop-check.sh [--base <ref>] [base|head]...
# Sends a real server SIGTERM with its broker and database up, away or silent, on the merge-base build and then this checkout's.
# Prints how long each took to exit, what held it, and the server status the broker was left with. See docs/Testing.md.

set -euo pipefail

readonly USAGE="Usage: tools/server-stop-check.sh [--base <ref>] [base|head]..."
readonly REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
readonly TOOL_NAME="server-stop-check"
readonly SERVER_PORT="${SERVER_STOP_CHECK_SERVER_PORT:-7065}"
readonly BROKER_PORT="${SERVER_STOP_CHECK_BROKER_PORT:-1896}"
readonly DATABASE_PORT="${SERVER_STOP_CHECK_DATABASE_PORT:-5466}"
readonly DATABASE_CONTAINER="tempestas-server-stop-check-$$"
readonly STATUS_TOPIC="tempestas/v1/server/status"
readonly CASES=(everything-up broker-away database-away both-away broker-silent database-silent)
readonly STARTUP_ATTEMPTS=240
readonly STARTUP_PAUSE_SECONDS=0.5
readonly SECONDS_TO_NOTICE_WHAT_IS_AWAY=4
readonly GIVE_UP_AFTER_MS=20000
readonly EXIT_POLL_SECONDS=0.05
readonly ROW_FORMAT='%-11s %-16s %-22s %-27s %s\n'

source "$REPO_ROOT/tools/lib/console.sh"
source "$REPO_ROOT/tools/lib/failure.sh"
source "$REPO_ROOT/tools/lib/ptah-libraries.sh"
source "$TOOLS_ROOT/tools/lib/base-checkout.sh"

BASE_REFERENCE="origin/main"
SIDES=()
# In the checkout, not /tmp: Ubuntu's AppArmor profile keeps Mosquitto from reading a config elsewhere.
WORK_DIR=""
BROKER_PROCESS=""
SERVER_PROCESS=""
HAS_HUNG_AT_HEAD=false
HAS_LEFT_WRONG_STATUS_AT_HEAD=false

main() {
  parse_arguments "$@"
  require_free_ports
  mkdir -p "$REPO_ROOT/dist"
  WORK_DIR="$(mktemp -d "$REPO_ROOT/dist/server-stop-check.XXXXXX")"
  trap tear_down EXIT

  build_each_side
  start_database
  migrate_database
  print_heading
  check_every_case_on_each_side
  ! $HAS_HUNG_AT_HEAD || fail "this checkout's server did not stop within $((GIVE_UP_AFTER_MS / 1000)) s"
  ! $HAS_LEFT_WRONG_STATUS_AT_HEAD || fail "this checkout's server left a broker that was up without its offline status"
}

parse_arguments() {
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --base) [[ $# -ge 2 ]] || fail "$USAGE"; BASE_REFERENCE="$2"; shift 2 ;;
      base | head) SIDES+=("$1"); shift ;;
      *) fail "$USAGE" ;;
    esac
  done
  [[ ${#SIDES[@]} -gt 0 ]] || SIDES=(base head)
}

require_free_ports() {
  local port
  for port in "$SERVER_PORT" "$BROKER_PORT" "$DATABASE_PORT"; do
    ! is_port_listening "$port" || fail "something already listens on port $port; choose others with SERVER_STOP_CHECK_{SERVER,BROKER,DATABASE}_PORT"
  done
}

is_port_listening() { [[ -n "$(ss -ltnH "sport = :$1")" ]]; }

build_each_side() {
  local side
  for side in "${SIDES[@]}"; do
    [[ "$side" == head ]] || check_out_base_worktree "$(find_local_merge_base "$BASE_REFERENCE")" server-stop-check
    say "Building the $(describe_side "$side") server, $(git -C "$(checkout_of "$side")" rev-parse --short HEAD)"
    build_server "$(checkout_of "$side")" >"$WORK_DIR/$side-build.log" 2>&1 ||
      fail_with_log "the $side server build failed" "$side-build.log"
  done
}

build_server() { (cd "$1" && NX_WORKSPACE_ROOT_PATH="$1" NX_DAEMON=false npx nx build server); }

checkout_of() { if [[ "$1" == base ]]; then echo "$BASE_CHECKOUT"; else echo "$REPO_ROOT"; fi; }

describe_side() { if [[ "$1" == base ]]; then echo "merge-base"; else echo "branch"; fi; }

start_database() {
  say "Starting a throwaway database on port $DATABASE_PORT"
  docker run -d --name "$DATABASE_CONTAINER" -p "127.0.0.1:$DATABASE_PORT:5432" \
    -e POSTGRES_USER=tempestas -e POSTGRES_PASSWORD=tempestas -e POSTGRES_DB=tempestas postgres:17 >/dev/null
  wait_until is_database_ready || fail "the database never answered"
}

# Over TCP: the image's first start answers on its socket alone, then restarts.
is_database_ready() { docker exec "$DATABASE_CONTAINER" pg_isready -q -h 127.0.0.1 -U tempestas; }

# The server's schema is the same on both sides, so head's migrations serve both.
migrate_database() {
  env "${SERVER_ENVIRONMENT[@]}" node "$(checkout_of "${SIDES[-1]}")/dist/apps/server/main.js" migrate:run \
    >"$WORK_DIR/migrate.log" 2>&1 || fail_with_log "the migrations failed" migrate.log
}

readonly SERVER_ENVIRONMENT=(
  NODE_ENV=production PORT="$SERVER_PORT" HARDWARE_DRIVER=mqtt CONTROLLER_ROLE=leader
  MQTT_URL="mqtt://127.0.0.1:$BROKER_PORT" TEMPESTAS_TZ=America/Vancouver TEMPESTAS_ENVIRONMENT=production
  DATABASE_HOST=127.0.0.1 DATABASE_PORT="$DATABASE_PORT" DATABASE_NAME=tempestas
  DATABASE_USER=tempestas DATABASE_PASSWORD=tempestas
)

print_heading() {
  say "Stopping a leader with SIGTERM, giving up on it after $((GIVE_UP_AFTER_MS / 1000)) s"
  # shellcheck disable=SC2059
  printf "$ROW_FORMAT" BUILD CASE EXIT "HELD LONGEST BY" "BROKER LEFT WITH"
}

check_every_case_on_each_side() {
  local side case_name
  for side in "${SIDES[@]}"; do
    for case_name in "${CASES[@]}"; do check_case "$side" "$case_name"; done
  done
}

check_case() {
  local side=$1 case_name=$2
  local waits_log="$WORK_DIR/$side-$case_name-waits.log"
  : >"$waits_log"
  start_broker
  wait_until is_database_ready || fail "the database did not come back"
  start_server "$side" "$case_name" "$waits_log"
  "make_$(tr - _ <<<"$case_name")"

  local outcome status_left
  outcome="$(stop_server_and_time_it)"
  [[ "$side" != head || "$outcome" != "never"* ]] || HAS_HUNG_AT_HEAD=true
  status_left="$(read_status_left_on_broker)"
  [[ "$side" != head || -z "$BROKER_PROCESS" || "$status_left" == offline ]] || HAS_LEFT_WRONG_STATUS_AT_HEAD=true
  # shellcheck disable=SC2059
  printf "$ROW_FORMAT" "$(describe_side "$side")" "$case_name" "$outcome" \
    "$(name_longest_wait "$waits_log")" "$status_left"

  force_stop "$SERVER_PROCESS"; SERVER_PROCESS=""
  force_stop "$BROKER_PROCESS"; BROKER_PROCESS=""
  bring_database_back
}

start_broker() {
  printf 'listener %s 127.0.0.1\nallow_anonymous true\npersistence false\n' "$BROKER_PORT" >"$WORK_DIR/mosquitto.conf"
  mosquitto -c "$WORK_DIR/mosquitto.conf" >"$WORK_DIR/broker.log" 2>&1 &
  BROKER_PROCESS=$!
  wait_until is_broker_ready || fail_with_log "the broker never answered" broker.log
}

is_broker_ready() { mosquitto_pub -p "$BROKER_PORT" -t server-stop-check/ready -m ready 2>/dev/null; }

start_server() {
  local side=$1 case_name=$2 waits_log=$3
  local log_name="$side-$case_name-server.log"
  env "${SERVER_ENVIRONMENT[@]}" SHUTDOWN_WAITS_LOG="$waits_log" \
    node --require "$REPO_ROOT/tools/lib/log-shutdown-waits.cjs" "$(checkout_of "$side")/dist/apps/server/main.js" \
    >"$WORK_DIR/$log_name" 2>&1 &
  SERVER_PROCESS=$!
  wait_until is_server_online || fail_with_log "the server never said it was online" "$log_name"
}

is_server_online() { [[ "$(read_retained_status)" == online ]] && is_api_answering; }
is_api_answering() { curl -sf -m 2 -o /dev/null "http://127.0.0.1:$SERVER_PORT/api/zones"; }

read_retained_status() {
  { mosquitto_sub -p "$BROKER_PORT" -t "$STATUS_TOPIC" -C 1 -W 2 2>/dev/null || true; } | jq -r .state
}

make_everything_up() { :; }
make_broker_away() { force_stop "$BROKER_PROCESS"; BROKER_PROCESS=""; sleep "$SECONDS_TO_NOTICE_WHAT_IS_AWAY"; }
make_database_away() { docker kill "$DATABASE_CONTAINER" >/dev/null; sleep "$SECONDS_TO_NOTICE_WHAT_IS_AWAY"; }
make_both_away() { make_broker_away; make_database_away; }
make_broker_silent() { kill -STOP "$BROKER_PROCESS"; }

# With a web request waiting on it, as an open dashboard would leave.
make_database_silent() {
  docker pause "$DATABASE_CONTAINER" >/dev/null
  curl -s -m $((GIVE_UP_AFTER_MS / 1000 * 2)) -o /dev/null "http://127.0.0.1:$SERVER_PORT/api/zones" &
  sleep 1
}

bring_database_back() {
  case "$(docker inspect --format '{{.State.Status}}' "$DATABASE_CONTAINER")" in
    paused) docker unpause "$DATABASE_CONTAINER" >/dev/null ;;
    exited) docker start "$DATABASE_CONTAINER" >/dev/null ;;
  esac
}

stop_server_and_time_it() {
  local signalled_at elapsed_ms=0
  signalled_at="$(date +%s%3N)"
  kill -TERM "$SERVER_PROCESS"
  while is_running "$SERVER_PROCESS"; do
    elapsed_ms=$(( $(date +%s%3N) - signalled_at ))
    if (( elapsed_ms > GIVE_UP_AFTER_MS )); then
      echo "never, gave up at $((GIVE_UP_AFTER_MS / 1000)) s"
      return 0
    fi
    sleep "$EXIT_POLL_SECONDS"
  done
  printf 'after %d.%d s\n' $((elapsed_ms / 1000)) $((elapsed_ms % 1000 / 100))
}

# An exited child stays a zombie until this shell waits for it, and kill -0 still finds one.
is_running() { [[ -r "/proc/$1/stat" && "$(ps -o stat= -p "$1")" != Z* ]]; }

name_longest_wait() {
  node -e '
    const events = require("node:fs").readFileSync(process.argv[1], "utf8").trim().split("\n").filter(Boolean)
      .map((line) => { const [moment, at, ...words] = line.split(" "); return { moment, at: Number(at), name: words.join(" ") }; });
    const waits = events.filter((event) => event.moment === "start").map((start) => {
      const end = events.find((event) => event.moment === "end" && event.name === start.name);
      return { name: start.name, seconds: end ? (end.at - start.at) / 1000 : Infinity };
    });
    const longest = waits.reduce((held, wait) => (wait.seconds > held.seconds ? wait : held), { name: "nothing", seconds: 0 });
    console.log(longest.seconds === Infinity ? `${longest.name}, unanswered` : `${longest.name}, ${longest.seconds.toFixed(1)} s`);
  ' "$1"
}

read_status_left_on_broker() {
  [[ -n "$BROKER_PROCESS" ]] || { echo "no broker to tell"; return 0; }
  kill -CONT "$BROKER_PROCESS"
  # A woken broker first notices the dropped connection, then publishes the will it holds.
  sleep 1
  read_retained_status
}

force_stop() {
  local process=$1
  [[ -n "$process" ]] || return 0
  kill -KILL "$process" 2>/dev/null || true
  wait "$process" 2>/dev/null || true
}

wait_until() {
  local attempt
  for attempt in $(seq 1 "$STARTUP_ATTEMPTS"); do
    "$@" && return 0
    sleep "$STARTUP_PAUSE_SECONDS"
  done
  return 1
}

tear_down() {
  local exit_status=$?
  force_stop "$SERVER_PROCESS"
  force_stop "$BROKER_PROCESS"
  docker rm -f -v "$DATABASE_CONTAINER" >/dev/null 2>&1 || true
  remove_worktree "$BASE_WORKTREE"
  if [[ $exit_status -eq 0 ]]; then rm -rf "$WORK_DIR"; else echo "$TOOL_NAME: logs kept in $WORK_DIR" >&2; fi
  exit "$exit_status"
}

main "$@"
