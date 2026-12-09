#!/usr/bin/env bash
# Checks the live release from outside, over the real certificate.
set -euo pipefail
# shellcheck source=/dev/null
. "$SMOKE_CHECK_HELPERS"

expect_body() {
  local url=$1 body_pattern=$2
  fetch_from_host "$url" | grep -q "$body_pattern" ||
    { echo "$url has no body matching $body_pattern"; return 1; }
  echo "body matches $body_pattern at $url"
}

expect_status 200 "https://$SITE_DOMAIN/"
expect_header "https://$SITE_DOMAIN/" '^strict-transport-security:'
expect_header "https://$SITE_DOMAIN/" '^cache-control: no-cache'
expect_status 308 "http://$SITE_DOMAIN/"
expect_status 200 "https://$SITE_DOMAIN/api/health"
expect_body "https://$SITE_DOMAIN/api/health" '"status":"ok"'
expect_status 302 "https://$SITE_DOMAIN/api/auth/sign-in"
expect_header "https://$SITE_DOMAIN/api/auth/sign-in" '^location: https://accounts.google.com/'
