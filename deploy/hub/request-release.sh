#!/usr/bin/env bash
# Usage: deploy/hub/request-release.sh <version>, with deploy-role credentials and nuwa installed in infra/hub.
# Asks tempestas.app's host to release a staged version, as the hub's own upgrade page will, then waits for nuwa's
# status: it exits 0 only once that version is serving. A release that fails rolls itself back on the host.
set -euo pipefail

VERSION="${1:?Usage: deploy/hub/request-release.sh <version>}"
REPOSITORY_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
readonly REPOSITORY_ROOT
export NUWA_CONFIG="$REPOSITORY_ROOT/deploy/hub/nuwa.env"
# shellcheck source=/dev/null
. "$REPOSITORY_ROOT/infra/hub/node_modules/nuwa/host/nuwa-config.sh"
load_nuwa_config
# shellcheck source=deploy/hub/host-commands.sh
. "$REPOSITORY_ROOT/deploy/hub/host-commands.sh"
HOST_COMMAND_COMMENT="request $VERSION"

# Long enough for a backup, the migrations and nuwa's own HEALTHY_TIMEOUT_SECONDS, with a rollback after them.
readonly RELEASE_WAIT_SECONDS=1200
readonly STATUS_POLL_INTERVAL_SECONDS=10

main() {
  local instance='' public_ip='' status_before final_status
  is_release_version "$VERSION" || { echo "$VERSION is not a version such as v1.2.3." >&2; exit 1; }
  read -r instance public_ip < <(find_running_host) || true
  [ -n "$instance" ] || { echo "No running host tagged $HOST_TAG_KEY=$HOST_TAG_VALUE." >&2; exit 1; }
  status_before="$(read_status "$instance")"
  echo "Asking $instance ($public_ip) to release $VERSION"
  run_on_host "$instance" "$(request_script)" >/dev/null
  final_status="$(wait_for_release "$instance" "$status_before")"
  echo "Release status: $final_status"
  share_public_ip "$public_ip"
  [ "$(jq -r .state <<<"$final_status")" = released ]
}

# Written beside the request and renamed, so nuwa never reads half a line; the version has no quote, as checked above.
request_script() {
  echo "cd '$RELEASE_REQUEST_DIRECTORY' && echo '$VERSION' >version.next && mv version.next version"
}

read_status() {
  run_on_host "$1" "cat '$RELEASE_STATUS_DIRECTORY/status.json' 2>/dev/null || true"
}

# Done once the status names this version in a state other than releasing, and is not the one read before asking.
wait_for_release() {
  local instance=$1 status_before=$2 status deadline=$((SECONDS + RELEASE_WAIT_SECONDS))
  while [ "$SECONDS" -lt "$deadline" ]; do
    sleep "$STATUS_POLL_INTERVAL_SECONDS"
    status="$(read_status "$instance")"
    if [ "$status" != "$status_before" ] && is_finished_for_this_version "$status"; then
      echo "$status"
      return
    fi
  done
  echo "No answer to the request for $VERSION in ${RELEASE_WAIT_SECONDS}s; see journalctl -u $APP_NAME-release-request on the host." >&2
  exit 1
}

is_finished_for_this_version() {
  jq -e --arg version "$VERSION" '.requested == $version and .state != "releasing"' <<<"$1" >/dev/null 2>&1
}

share_public_ip() {
  if [ -n "${GITHUB_ENV:-}" ]; then
    echo "HOST_PUBLIC_IP=$1" >>"$GITHUB_ENV"
  fi
}

main
