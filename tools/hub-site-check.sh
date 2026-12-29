#!/usr/bin/env bash
# tools/hub-site-check.sh [--against <release tag>|checkout] [playwright test options...]
# Runs apps/web-e2e/src/hub-sites against this checkout's hub with a released dashboard behind the fake leader, the newest release's by default.
# The Gate workflow runs it, so a hub change that breaks a site still on the last release fails before merge.

set -euo pipefail
shopt -s inherit_errexit

readonly REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
readonly SERVER_PORT="${HUB_SITE_CHECK_SERVER_PORT:-7390}"
readonly WEB_PORT="${HUB_SITE_CHECK_WEB_PORT:-4390}"
readonly PLAYWRIGHT_CONFIG="apps/web-e2e/playwright.hub-sites.config.ts"
readonly NEWEST_RELEASE="newest"
readonly CHECKOUT_DASHBOARD="checkout"
readonly SERVER_PACKAGE_PATTERN="tempestas-server_*_amd64.deb"
readonly PACKAGED_DASHBOARD_DIR="usr/lib/tempestas/web"

source "$REPO_ROOT/tools/lib/console.sh"
source "$REPO_ROOT/tools/lib/failure.sh"
source "$REPO_ROOT/tools/lib/release-files.sh"
source "$REPO_ROOT/tools/lib/ptah-stack-lock.sh"
source "$REPO_ROOT/tools/lib/fake-stack.sh"

readonly TOOL_NAME="hub-site-check"
readonly PORT_VARIABLES="HUB_SITE_CHECK_SERVER_PORT and HUB_SITE_CHECK_WEB_PORT"
readonly CHECKOUT="$REPO_ROOT"
readonly DATABASE_NAME="tempestas_hub_site_check"

WORK_DIR=""
DASHBOARD_SOURCE="$NEWEST_RELEASE"

# Only gh needs the token, so the builds, the hub and the browser never see it.
readonly RELEASE_TOKEN="${GH_TOKEN:-}"
unset GH_TOKEN

source "$REPO_ROOT/tools/lib/hub-stack.sh"

main() {
  if [[ "${1:-}" == "--against" ]]; then
    DASHBOARD_SOURCE="${2:?--against needs a release tag, or checkout}"
    shift 2
  fi
  cd "$REPO_ROOT"
  take_stack_lock e2e
  require_hub_ports_free
  require_hub_database_absent

  WORK_DIR="$(mktemp -d -t hub-site-check.XXXXXX)"
  trap tear_down_hub_stack EXIT

  local dashboard_dir
  dashboard_dir="$(find_dashboard)"
  start_hub_stack check
  start_fake_leader check "$dashboard_dir"
  run_site_specs "$@"
}

find_dashboard() {
  if [[ "$DASHBOARD_SOURCE" == "$CHECKOUT_DASHBOARD" ]]; then
    build_checkout_dashboard check
    return
  fi
  local release_tag
  release_tag="$(resolve_release_tag)"
  fetch_released_dashboard "$release_tag"
}

resolve_release_tag() {
  if [[ "$DASHBOARD_SOURCE" != "$NEWEST_RELEASE" ]]; then
    echo "$DASHBOARD_SOURCE"
    return
  fi
  run_gh release view --repo "$GITHUB_REPOSITORY_NAME" --json tagName --jq .tagName
}

# The dashboard a site on that release serves, taken from its server package.
fetch_released_dashboard() {
  local release_tag=$1
  say "Checking against the dashboard released in $release_tag" >&2
  run_gh release download "$release_tag" --repo "$GITHUB_REPOSITORY_NAME" \
    --pattern "$SERVER_PACKAGE_PATTERN" --dir "$WORK_DIR/release" >&2
  local server_package
  server_package="$(find_downloaded_server_package)"
  dpkg-deb -x "$server_package" "$WORK_DIR/released-server"
  echo "$WORK_DIR/released-server/$PACKAGED_DASHBOARD_DIR"
}

find_downloaded_server_package() {
  local packages=("$WORK_DIR"/release/$SERVER_PACKAGE_PATTERN)
  [[ -f "${packages[0]}" ]] || fail "the release has no $SERVER_PACKAGE_PATTERN"
  echo "${packages[0]}"
}

run_gh() {
  if [[ -n "$RELEASE_TOKEN" ]]; then
    GH_TOKEN="$RELEASE_TOKEN" gh "$@"
  else
    gh "$@"
  fi
}

run_site_specs() {
  say "Opening a site through the hub"
  run_playwright_against_hub HUB_SITE_CHECK_BASE_URL "$@"
}

main "$@"
