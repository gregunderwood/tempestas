#!/usr/bin/env bash
# Checks the live release from outside, over the real certificate.
set -euo pipefail
# shellcheck source=/dev/null
. "$SMOKE_CHECK_HELPERS"

# Read whole, never piped to grep -q, which fails curl's next write under pipefail (gregunderwood/nuwa#8).
expect_whole_response() {
  local url=$1 pattern=$2 response
  shift 2
  response=$(fetch_from_host "$@" "$url")
  grep -qi "$pattern" <<<"$response" || { echo "$url has nothing matching $pattern"; return 1; }
  echo "matches $pattern at $url"
}

expect_response_header() {
  expect_whole_response "$1" "$2" -o /dev/null -D -
}

expect_response_body() {
  expect_whole_response "$1" "$2"
}

expect_status 200 "https://$SITE_DOMAIN/"
expect_response_header "https://$SITE_DOMAIN/" '^strict-transport-security:'
expect_response_header "https://$SITE_DOMAIN/" '^cache-control: no-cache'
expect_status 308 "http://$SITE_DOMAIN/"
expect_status 200 "https://$SITE_DOMAIN/api/health"
expect_response_body "https://$SITE_DOMAIN/api/health" '"status":"ok"'
expect_status 302 "https://$SITE_DOMAIN/api/auth/sign-in"
expect_response_header "https://$SITE_DOMAIN/api/auth/sign-in" '^location: https://accounts.google.com/'
