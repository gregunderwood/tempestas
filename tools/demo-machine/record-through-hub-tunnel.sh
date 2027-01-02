#!/usr/bin/env bash
# tools/demo-machine/record-through-hub-tunnel.sh <dev machine> <demo>...
# Records hub demos at http://localhost:7100 through an SSH tunnel to a dev machine's own hub, once the far end is checked to be that machine's tempestas-hub.
# Google refuses a browser under automation, so the owner first signs in in a plain Chrome window, and only the hub's own session is kept for the recording, then signed out on the hub.

set -euo pipefail
shopt -s inherit_errexit

readonly REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
readonly USAGE="Usage: tools/demo-machine/record-through-hub-tunnel.sh <dev machine> <demo>..."
readonly DEV_MACHINE_CHECK="$REPO_ROOT/tools/demo-machine/require-dev-machine.mjs"
readonly REFUSAL_PREFIX="refusing to record:"
readonly BARE_MACHINE_NAME='^[a-z0-9][a-z0-9-]*$'
readonly HUB_PORT=7100
readonly HUB_UNIT=tempestas-hub
readonly TUNNEL_ADDRESS="http://localhost:$HUB_PORT"
readonly HEALTHY_ANSWER='"status":"ok"'
readonly TUNNEL_READY_ATTEMPTS=15
readonly SESSION_KEEPER="$REPO_ROOT/tools/demo-machine/keep-hub-session.mjs"
readonly SESSION_ENDER="$REPO_ROOT/tools/demo-machine/end-hub-session.mjs"
readonly OWNER_BROWSER=google-chrome
readonly SIGN_IN_TIME_LIMIT_SECONDS=600

source "$REPO_ROOT/tools/lib/console.sh"

MACHINE=""
DEMOS=()
TUNNEL_PID=""
BROWSER_PID=""
SESSION_FOLDER=""

main() {
  read_arguments "$@"
  require_owner_browser
  require_dev_machine
  require_free_local_port
  require_machine_hub_on_port
  trap end_session_and_close_tunnel EXIT
  open_tunnel
  wait_for_hub_through_tunnel
  make_private_session_folder
  wait_for_owner_sign_in
  keep_only_hub_session
  record_demos
}

read_arguments() {
  [[ $# -ge 2 ]] || usage_error
  MACHINE="$1"
  shift
  DEMOS=("$@")
  [[ $MACHINE =~ $BARE_MACHINE_NAME ]] || refuse "$MACHINE is not a bare machine name, such as taldain."
}

require_owner_browser() {
  command -v "$OWNER_BROWSER" >/dev/null ||
    refuse "$OWNER_BROWSER is not installed here, and the owner signs in with Google in it."
}

# The purge's check: a dev machine by ptah's rule, never a production machine and never this machine.
require_dev_machine() {
  "$REPO_ROOT/tools/with-ptah.sh" node "$DEV_MACHINE_CHECK" "$MACHINE" 2>&1 |
    sed "s/^refusing to purge:/$REFUSAL_PREFIX/" >&2
}

require_free_local_port() {
  [[ -z "$(ss -ltnH "sport = :$HUB_PORT")" ]] ||
    refuse "something on this machine already listens on port $HUB_PORT, so the tunnel could not be told apart from it."
}

# On the machine, port 7100 on loopback must be held by the hub unit's own process.
require_machine_hub_on_port() {
  say "Checking that $MACHINE's port $HUB_PORT is its $HUB_UNIT"
  # shellcheck disable=SC2016 # expanded on the machine
  ssh "$MACHINE" "MACHINE=$MACHINE HUB_PORT=$HUB_PORT HUB_UNIT=$HUB_UNIT HEALTHY_ANSWER='$HEALTHY_ANSWER' bash -s" <<'ON_MACHINE' ||
set -euo pipefail
[[ "$(hostname)" == "$MACHINE" ]] || { echo "the machine answers as $(hostname), not $MACHINE" >&2; exit 1; }
systemctl is-active --quiet "$HUB_UNIT" || { echo "$HUB_UNIT is not running" >&2; exit 1; }
hub_pid="$(systemctl show --property=MainPID --value "$HUB_UNIT")"
sudo ss -ltnpH "sport = :$HUB_PORT" | grep -q "pid=$hub_pid," ||
  { echo "port $HUB_PORT is not held by $HUB_UNIT" >&2; exit 1; }
curl -fsS --max-time 5 "http://127.0.0.1:$HUB_PORT/api/health" | grep -qF "$HEALTHY_ANSWER" ||
  { echo "$HUB_UNIT does not answer healthy" >&2; exit 1; }
echo "$MACHINE's $HUB_UNIT holds port $HUB_PORT and answers healthy."
ON_MACHINE
    refuse "$MACHINE's port $HUB_PORT is not its own healthy $HUB_UNIT."
}

open_tunnel() {
  say "Opening the tunnel to $MACHINE's hub at $TUNNEL_ADDRESS"
  ssh -N -o ExitOnForwardFailure=yes -L "$HUB_PORT:127.0.0.1:$HUB_PORT" "$MACHINE" &
  TUNNEL_PID=$!
}

# Runs on every exit, so a failed or interrupted recording also signs its session out while the tunnel still reaches the hub.
end_session_and_close_tunnel() {
  local exit_status=$?
  stop_owner_browser
  sign_out_kept_session
  [[ -z "$TUNNEL_PID" ]] || kill "$TUNNEL_PID" 2>/dev/null || true
  [[ -z "$SESSION_FOLDER" ]] || rm -rf "$SESSION_FOLDER"
  exit "$exit_status"
}

stop_owner_browser() {
  [[ -n "$BROWSER_PID" ]] || return 0
  kill "$BROWSER_PID" 2>/dev/null || true
  wait "$BROWSER_PID" 2>/dev/null || true
  BROWSER_PID=""
}

# An interrupted sign-in may have left the session only in the profile, so it is read out first to be ended.
sign_out_kept_session() {
  [[ -n "$SESSION_FOLDER" ]] || return 0
  local session_file="$SESSION_FOLDER/hub-session.json"
  if [[ ! -f "$session_file" && -d "$SESSION_FOLDER/profile" ]]; then
    "$REPO_ROOT/tools/with-ptah.sh" node "$SESSION_KEEPER" "$SESSION_FOLDER/profile" "$session_file" >/dev/null 2>&1 || true
  fi
  [[ -f "$session_file" ]] || return 0
  "$REPO_ROOT/tools/with-ptah.sh" node "$SESSION_ENDER" "$session_file" || true
}

wait_for_hub_through_tunnel() {
  local attempt
  for ((attempt = 1; attempt <= TUNNEL_READY_ATTEMPTS; attempt++)); do
    kill -0 "$TUNNEL_PID" 2>/dev/null || refuse "the tunnel to $MACHINE closed before it carried anything."
    curl -fsS --max-time 2 "$TUNNEL_ADDRESS/api/health" 2>/dev/null | grep -qF "$HEALTHY_ANSWER" && return
    sleep 1
  done
  refuse "$MACHINE's hub did not answer through the tunnel."
}

make_private_session_folder() {
  SESSION_FOLDER="$(mktemp -d)"
}

wait_for_owner_sign_in() {
  say "Sign in with Google in the Chrome window that opens at $TUNNEL_ADDRESS, then close that window"
  say "If Chrome stays open after its window closes, press Enter here to go on"
  open_owner_browser
  wait_for_owner_browser_to_close
}

# A plain window with a fresh profile and no automation, so Google treats it as any browser.
open_owner_browser() {
  "$OWNER_BROWSER" \
    --user-data-dir="$SESSION_FOLDER/profile" \
    --password-store=basic \
    --no-first-run \
    --no-default-browser-check \
    --new-window "$TUNNEL_ADDRESS/sign-in" >/dev/null 2>&1 &
  BROWSER_PID=$!
}

wait_for_owner_browser_to_close() {
  local waited_seconds
  for ((waited_seconds = 0; waited_seconds < SIGN_IN_TIME_LIMIT_SECONDS; waited_seconds++)); do
    is_owner_browser_running || { finish_owner_browser; return; }
    if owner_pressed_enter; then
      stop_owner_browser
      return
    fi
  done
  refuse "the Chrome window was still open after $((SIGN_IN_TIME_LIMIT_SECONDS / 60)) minutes; run again, and close it or press Enter once signed in."
}

is_owner_browser_running() {
  kill -0 "$BROWSER_PID" 2>/dev/null
}

# Waits a second either way, so the loop counts seconds.
owner_pressed_enter() {
  if [[ -t 0 ]]; then
    read -r -t 1 _
  else
    sleep 1
    return 1
  fi
}

finish_owner_browser() {
  local browser_status=0
  wait "$BROWSER_PID" || browser_status=$?
  BROWSER_PID=""
  [[ $browser_status -eq 0 ]] ||
    refuse "$OWNER_BROWSER exited with status $browser_status, so the sign-in cannot be trusted to have finished."
}

# The profile holds Google's own cookies too, so it goes as soon as the hub's session is out of it.
keep_only_hub_session() {
  "$REPO_ROOT/tools/with-ptah.sh" node "$SESSION_KEEPER" "$SESSION_FOLDER/profile" "$SESSION_FOLDER/hub-session.json" ||
    refuse "there is no hub session to record with."
  rm -rf "$SESSION_FOLDER/profile"
}

record_demos() {
  say "Recording ${DEMOS[*]} through the tunnel to $MACHINE"
  TEMPESTAS_DEMO_TUNNEL_MACHINE="$MACHINE" \
    TEMPESTAS_DEMO_HUB_SESSION="$SESSION_FOLDER/hub-session.json" \
    ptah walkthrough --local --box "$TUNNEL_ADDRESS" "${DEMOS[@]}"
}

refuse() {
  echo "$REFUSAL_PREFIX $1" >&2
  exit 1
}

usage_error() {
  echo "$USAGE" >&2
  exit 2
}

main "$@"
