#!/usr/bin/env bash
# Stop everything one virtual environment started, and nothing else. Usage: down.sh [--name <environment>]
set -uo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$HERE/environment.sh"
read_environment_name "$@"
[[ -f "$(state_file_of "$ENVIRONMENT_NAME")" ]] || { echo "$ENVIRONMENT_NAME is not up: nothing recorded in $RUN"; exit 0; }
source "$(state_file_of "$ENVIRONMENT_NAME")"

if [[ -f "$RUN/pids" ]]; then
  while read -r name pid; do
    if kill -0 "$pid" 2>/dev/null; then
      kill "$pid" 2>/dev/null && echo "stopped $name ($pid)"
    fi
  done < "$RUN/pids"
fi

for BOARD in $(docker ps -aq --filter "label=tempestas.virtual-board=$ENVIRONMENT_NAME" 2>/dev/null); do
  docker rm -f "$BOARD" >/dev/null 2>&1 && echo "stopped virtual board $BOARD"
done

# A process orphaned by a crash is missing from the pid file; only this environment's run directory names it.
pkill -f -- "$RUN/" 2>/dev/null && echo "swept strays from $RUN/"

remove_own_database_containers

# Logs stay for reading afterwards; the passwords and the claim on its ports go with it.
rm -rf "$RUN/pids" "$RUN/passwd" "$RUN/credentials" "$RUN"/*.lock "$(state_file_of "$ENVIRONMENT_NAME")"
echo "$ENVIRONMENT_NAME is down"
