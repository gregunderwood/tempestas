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

# A process orphaned by a crash is missing from the pid file; only this environment's run directory and world port name it.
for PATTERN in "$RUN/" "tempestas-sim --port $SIM_PORT "; do
  pkill -f -- "$PATTERN" 2>/dev/null && echo "swept stray $PATTERN"
done

for BOX in elantris greenhouse; do
  CONTAINER="$(database_container_of "$ENVIRONMENT_NAME" "$BOX")"
  docker rm -f -v "$CONTAINER" >/dev/null 2>&1 && echo "stopped $CONTAINER"
done

# Logs stay for reading afterwards; the passwords and the claim on its ports go with it.
rm -rf "$RUN/pids" "$RUN/passwd" "$RUN/credentials" "$RUN"/*.lock "$(state_file_of "$ENVIRONMENT_NAME")"
echo "$ENVIRONMENT_NAME is down"
