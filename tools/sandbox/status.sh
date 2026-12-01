#!/usr/bin/env bash
# Where each virtual environment recorded in this checkout is, and whether it answers. Usage: status.sh [--name <environment>]
set -uo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$HERE/environment.sh"

describe_listening() { is_port_listening "$1" && echo "up" || echo "down"; }

count_running_processes() {
  local running=0 name pid
  [[ -f "$RUNS/$1/pids" ]] || { echo 0; return; }
  while read -r name pid; do
    kill -0 "$pid" 2>/dev/null && running=$(( running + 1 ))
  done < "$RUNS/$1/pids"
  echo "$running"
}

# A state file outlives a crash or a reboot, so a recorded name may have nothing running.
describe_running() {
  local running
  running="$(count_running_processes "$1")"
  [[ "$running" -gt 0 ]] && echo "$running processes running" || echo "recorded, not running"
}

describe_environment() {
  local name=$1
  source "$(state_file_of "$name")"
  echo "$name  ($(describe_running "$name"); run directory $RUNS/$name)"
  echo "  broker    mqtt://127.0.0.1:$BROKER_PORT   $(describe_listening "$BROKER_PORT")"
  echo "  world     http://127.0.0.1:$SIM_PORT/world   $(describe_listening "$SIM_PORT")"
  echo "  leader    http://127.0.0.1:$LEADER_PORT   $(describe_listening "$LEADER_PORT")  (postgres :$LEADER_DATABASE_PORT)"
  echo "  follower  http://127.0.0.1:$FOLLOWER_PORT   $(describe_listening "$FOLLOWER_PORT")  (postgres :$FOLLOWER_DATABASE_PORT)"
}

is_name_given() { [[ $# -gt 0 || -n "${TEMPESTAS_ENVIRONMENT:-}" ]]; }

if is_name_given "$@"; then
  read_environment_name "$@"
  [[ -f "$(state_file_of "$ENVIRONMENT_NAME")" ]] || { echo "$ENVIRONMENT_NAME is not up"; exit 1; }
  describe_environment "$ENVIRONMENT_NAME"
  exit 0
fi

mapfile -t NAMES < <(list_environment_names)
[[ ${#NAMES[@]} -gt 0 ]] || { echo "no virtual environment is up"; exit 0; }
for NAME in "${NAMES[@]}"; do describe_environment "$NAME"; done
