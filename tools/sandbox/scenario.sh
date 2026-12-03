#!/usr/bin/env bash
# Play one scenario in its own virtual environment, judge it, leave a report; see README.md.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
source "$HERE/environment.sh"
# Timers do not scale with the clock yet, so 1x is the only speed a scenario passes at today.
SPEED="${SPEED:-1}"
SCENARIOS="$HERE/scenarios"
# Its own name, so a scenario never takes down the sandbox somebody is clicking around in.
TEMPESTAS_ENVIRONMENT="${TEMPESTAS_ENVIRONMENT:-scenario}"

usage() {
  echo "usage: $0 <scenario> [--from <site snapshot>] [--name <environment>] [--speed <x>]"
  echo "  <scenario> is a file, or a name in $SCENARIOS: $(list_scenario_names)"
  exit 2
}

list_scenario_names() { (cd "$SCENARIOS" && ls -- *.toml | sed 's/\.toml$//' | tr '\n' ' '); }

resolve_scenario() {
  if [[ -f "$1" ]]; then echo "$(cd "$(dirname "$1")" && pwd)/$(basename "$1")"; return 0; fi
  [[ -f "$SCENARIOS/$1.toml" ]] || { echo "no scenario $1" >&2; usage; }
  echo "$SCENARIOS/$1.toml"
}

read_arguments() {
  SCENARIO=""
  UP_ARGUMENTS=()
  SITE="$HERE/sample-site.jsonl.gz"
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --from) [[ $# -ge 2 ]] || usage; UP_ARGUMENTS+=(--from "$2"); SITE="$(realpath "$2")"; shift 2 ;;
      --speed) [[ $# -ge 2 ]] || usage; SPEED="$2"; shift 2 ;;
      -*) usage ;;
      *) [[ -z "$SCENARIO" ]] || usage; SCENARIO="$(resolve_scenario "$1")"; shift ;;
    esac
  done
  [[ -n "$SCENARIO" ]] || usage
}

is_environment_running() {
  local name pid
  [[ -f "$RUN/pids" ]] || return 1
  while read -r name pid; do
    kill -0 "$pid" 2>/dev/null && return 0
  done < "$RUN/pids"
  return 1
}

# down.sh takes down everything with this name, so it must never be one somebody else brought up.
refuse_a_running_environment() {
  is_environment_running || return 0
  echo "$ENVIRONMENT_NAME is already running; take it down with $HERE/down.sh --name $ENVIRONMENT_NAME,"
  echo "or play the scenario under another --name"
  exit 2
}

scenario_tool() { (cd "$ROOT/apps/sim" && uv run tempestas-scenario "$@"); }

read_environment_name "$@"
read_arguments "${REMAINING_ARGUMENTS[@]}"
refuse_a_running_environment
# Before anything starts, so a node this site does not have is refused in seconds, not after up.sh.
scenario_tool check "$SCENARIO" --site "$SITE"
START="$(scenario_tool start "$SCENARIO")"
SCENARIO_NAME="$(basename "$SCENARIO" .toml)"
REPORT_DIR="$RUN/scenarios/$SCENARIO_NAME-$(date +%Y%m%dT%H%M%S)"

trap '"$HERE/down.sh" --name "$ENVIRONMENT_NAME" >/dev/null 2>&1 || true' EXIT
START="$START" SPEED="$SPEED" "$HERE/up.sh" --name "$ENVIRONMENT_NAME" "${UP_ARGUMENTS[@]}"
source "$(state_file_of "$ENVIRONMENT_NAME")"

echo
echo "==> scenario $SCENARIO_NAME at ${SPEED}x"
set +e
scenario_tool run "$SCENARIO" --environment "$ENVIRONMENT_NAME" \
  --world-url "http://127.0.0.1:$SIM_PORT" --leader-url "http://127.0.0.1:$LEADER_PORT" \
  --follower-url "http://127.0.0.1:$FOLLOWER_PORT" \
  --broker-port "$BROKER_PORT" --observer-password-file "$RUN/credentials/tempestas-observer" \
  --run-dir "$RUN" --start-agent "$HERE/start-agent.sh" --out "$REPORT_DIR"
OUTCOME=$?
set -e
echo "logs: $RUN/ (kept after the environment is taken down)"
exit "$OUTCOME"
