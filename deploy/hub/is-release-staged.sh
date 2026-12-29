#!/usr/bin/env bash
# Usage: deploy/hub/is-release-staged.sh <version>, with deploy-role credentials and nuwa installed in infra/hub.
# Prints is-staged=true when tempestas.app's host already has releases/<version>, else is-staged=false, for $GITHUB_OUTPUT.
set -euo pipefail

VERSION="${1:?Usage: deploy/hub/is-release-staged.sh <version>}"
REPOSITORY_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
readonly REPOSITORY_ROOT
export NUWA_CONFIG="$REPOSITORY_ROOT/deploy/hub/nuwa.env"
# shellcheck source=/dev/null
. "$REPOSITORY_ROOT/infra/hub/node_modules/nuwa/host/nuwa-config.sh"
load_nuwa_config
# shellcheck source=deploy/hub/host-commands.sh
. "$REPOSITORY_ROOT/deploy/hub/host-commands.sh"
HOST_COMMAND_COMMENT="is $VERSION staged"

main() {
  local instance='' is_staged
  is_release_version "$VERSION" || { echo "$VERSION is not a version such as v1.2.3." >&2; exit 1; }
  read -r instance _ < <(find_running_host) || true
  [ -n "$instance" ] || { echo "No running host tagged $HOST_TAG_KEY=$HOST_TAG_VALUE." >&2; exit 1; }
  is_staged="$(run_on_host "$instance" "$(staged_check_script)")"
  is_true_or_false "$is_staged" || { echo "The host answered '$is_staged', not true or false." >&2; exit 1; }
  echo "is-staged=$is_staged"
}

is_true_or_false() {
  [ "$1" = true ] || [ "$1" = false ]
}

# The version has no quote, as checked above.
staged_check_script() {
  echo "if [ -d '$APP_DIRECTORY/releases/$VERSION' ]; then echo true; else echo false; fi"
}

main
