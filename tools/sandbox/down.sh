#!/usr/bin/env bash
# Stop everything one virtual environment started, and nothing else. Usage: down.sh [--name <environment>]
set -uo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$HERE/environment.sh"
# Longer than the 6 s a server gives its own stop, so only a hung one is forced.
STOP_DEADLINE_SECONDS="${TEMPESTAS_SANDBOX_STOP_DEADLINE_SECONDS:-10}"
FORCED_EXIT_DEADLINE_SECONDS=2
POLL_SECONDS=0.1

main() {
  read_environment_name "$@"
  OWN_ANCESTORS="$(list_own_ancestors | sort)"
  if ! is_recorded && [[ -z "$(list_own_processes)" ]]; then
    echo "$ENVIRONMENT_NAME is not up: nothing recorded in $RUN"
    exit 0
  fi
  # The broker last, so a stopping server or agent can still say it is going.
  stop_processes list_own_processes_but_the_broker
  stop_processes list_own_processes
  refuse_to_forget_what_still_runs
  remove_own_database_containers
  # Logs stay for reading afterwards; the passwords and the claim on its ports go with it.
  rm -rf "$RUN/pids" "$RUN/passwd" "$RUN/credentials" "$RUN"/*.lock "$(state_file_of "$ENVIRONMENT_NAME")"
  echo "$ENVIRONMENT_NAME is down"
}

is_recorded() { [[ -f "$(state_file_of "$ENVIRONMENT_NAME")" ]]; }

# Read from the command line each time, never the recorded pid alone: a dead process's pid is reused.
list_own_processes() { list_processes_naming "$RUN/"; }

list_own_processes_but_the_broker() {
  local own broker
  own="$(list_own_processes)"
  broker="$(list_processes_naming "$RUN/mosquitto.conf")"
  comm -23 <(echo "$own") <(echo "$broker")
}

# Sorted as text, for comm. One pgrep at a time, as each would find the other's pattern.
list_processes_naming() {
  comm -23 <(pgrep -f -- "$(escape_pattern "$1")" | sort) <(echo "$OWN_ANCESTORS")
}

escape_pattern() { sed 's/[^A-Za-z0-9_/-]/\\&/g' <<<"$1"; }

# The shell that ran this script may name the run directory itself.
list_own_ancestors() {
  local pid=$$
  while [[ "${pid:-0}" -gt 1 ]]; do
    echo "$pid"
    pid="$(ps -o ppid= -p "$pid" | tr -d ' ')"
  done
}

# stop_processes <command that lists them>
stop_processes() {
  local list_processes=$1 asked pid
  asked="$("$list_processes")"
  [[ -n "$asked" ]] || return 0
  declare -A name_of
  for pid in $asked; do name_of[$pid]="$(describe_process "$pid")"; done

  kill -TERM $asked 2>/dev/null
  remove_own_virtual_boards
  wait_until_gone "$list_processes" "$STOP_DEADLINE_SECONDS"

  local hung
  hung="$("$list_processes")"
  for pid in $hung; do
    kill -KILL "$pid" 2>/dev/null &&
      echo "forced ${name_of[$pid]:-$(describe_process "$pid")}: still running ${STOP_DEADLINE_SECONDS} s after being asked to stop"
  done
  [[ -z "$hung" ]] || wait_until_gone "$list_processes" "$FORCED_EXIT_DEADLINE_SECONDS"
  for pid in $asked; do
    grep -qx "$pid" <<<"$hung" || echo "stopped ${name_of[$pid]}"
  done
}

# An orphan of a crash is in no pid file, so it goes by its command.
describe_process() {
  local recorded_name
  recorded_name="$(awk -v pid="$1" '$2 == pid { print $1 }' "$RUN/pids" 2>/dev/null)"
  echo "${recorded_name:-$(ps -o comm= -p "$1")} ($1)"
}

wait_until_gone() {
  local list_processes=$1 deadline_seconds=$2
  local deadline=$(( SECONDS + deadline_seconds ))
  while [[ -n "$("$list_processes")" && $SECONDS -lt $deadline ]]; do sleep "$POLL_SECONDS"; done
}

remove_own_virtual_boards() {
  local board
  for board in $(docker ps -aq --filter "label=tempestas.virtual-board=$ENVIRONMENT_NAME" 2>/dev/null); do
    docker rm -f "$board" >/dev/null 2>&1 && echo "stopped virtual board $board"
  done
}

# Its ports are still held, so its slot stays claimed and a later run can try again.
refuse_to_forget_what_still_runs() {
  local survivors
  survivors="$(list_own_processes)"
  [[ -n "$survivors" ]] || return 0
  echo "could not stop $(echo $survivors), so $ENVIRONMENT_NAME is still up; stop them by hand and run this again"
  exit 1
}

main "$@"
