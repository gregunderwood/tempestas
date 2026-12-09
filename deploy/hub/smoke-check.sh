#!/usr/bin/env bash
# Checks the live release from outside, over the real certificate.
# With SMOKE_SITE_SLUG set it also checks that site's subdomain, and with SMOKE_SITE_COOKIE
# (a viewer's `__Host-hub_site=…` cookie) it checks what a viewer session can and cannot do there.
set -euo pipefail
# shellcheck source=/dev/null
. "$SMOKE_CHECK_HELPERS"

# A label no site can have, since a slug never starts with a hyphen.
readonly UNKNOWN_SITE_HOST="no-such-site-smoke-check.$SITE_DOMAIN"
readonly CURL_FAILED_TLS_HANDSHAKE=35
# A write hidden in the body of a look, which the leader would read as a request of its own.
readonly SMUGGLED_WRITE=$'POST /api/devices/1/on HTTP/1.1\r\nHost: leader\r\nContent-Length: 0\r\n\r\n'

# Read whole, never piped to grep -q, which fails curl's next write under pipefail.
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

# Like fetch_from_host, for a site's subdomain, which the helpers do not pin.
fetch_from_site() {
  local host=$1
  shift
  curl -s --max-time 15 --resolve "$host:443:$HOST_PUBLIC_IP" "$@"
}

# Never echoes the cookie, which is a live viewer session when run against production.
expect_site_answer() {
  local expected_status=$1 pattern=$2 method=$3 url=$4 as=$5 response status
  shift 5
  local curl_arguments=(-X "$method" -D - "$@")
  [ "$as" = viewer ] && curl_arguments+=(-H "Cookie: $SMOKE_SITE_COOKIE")
  [ "$method" = GET ] && curl_arguments+=(-H 'Accept: text/html')
  response=$(fetch_from_site "$(host_of "$url")" "${curl_arguments[@]}" "$url")
  status=$(head -n 1 <<<"$response" | awk '{print $2}')
  echo "$status $method $url as $as"
  [ "$status" = "$expected_status" ] || { echo "expected $expected_status"; return 1; }
  grep -qi "$pattern" <<<"$response" || { echo "nothing matching $pattern"; return 1; }
}

host_of() {
  local without_scheme=${1#https://}
  echo "${without_scheme%%/*}"
}

expect_no_certificate() {
  local host=$1 exit_status=0
  fetch_from_site "$host" -o /dev/null "https://$host/" || exit_status=$?
  [ "$exit_status" = "$CURL_FAILED_TLS_HANDSHAKE" ] ||
    { echo "https://$host/ ended with curl status $exit_status, not a refused handshake"; return 1; }
  echo "no certificate for $host"
}

check_site_as_anyone() {
  local site_url=$1
  expect_site_answer 302 "^location: https://$SITE_DOMAIN/refused?reason=site-access" GET "$site_url/" anyone
  expect_site_answer 403 '"code":"VIEWER_READ_ONLY"' POST "$site_url/api/devices/1/on" anyone
}

check_site_as_viewer() {
  local site_url=$1
  expect_site_answer 200 '^content-type: application/json' GET "$site_url/api/nodes" viewer
  expect_site_answer 200 '"sid"' GET "$site_url/socket.io/?EIO=4&transport=polling" viewer
  expect_site_answer 403 '"code":"VIEWER_READ_ONLY"' POST "$site_url/api/devices/1/on" viewer
  expect_site_answer 403 '"code":"VIEWER_READ_ONLY"' GET "$site_url/api/nodes" viewer \
    -H 'Transfer-Encoding: chunked' --data-binary "$SMUGGLED_WRITE"
}

expect_status 200 "https://$SITE_DOMAIN/"
expect_response_header "https://$SITE_DOMAIN/" '^strict-transport-security:'
expect_response_header "https://$SITE_DOMAIN/" '^cache-control: no-cache'
expect_status 308 "http://$SITE_DOMAIN/"
expect_status 200 "https://$SITE_DOMAIN/api/health"
expect_response_body "https://$SITE_DOMAIN/api/health" '"status":"ok"'
expect_status 302 "https://$SITE_DOMAIN/api/auth/sign-in"
expect_response_header "https://$SITE_DOMAIN/api/auth/sign-in" '^location: https://accounts.google.com/'
expect_no_certificate "$UNKNOWN_SITE_HOST"

if [ -n "${SMOKE_SITE_SLUG:-}" ]; then
  check_site_as_anyone "https://$SMOKE_SITE_SLUG.$SITE_DOMAIN"
fi
if [ -n "${SMOKE_SITE_SLUG:-}" ] && [ -n "${SMOKE_SITE_COOKIE:-}" ]; then
  check_site_as_viewer "https://$SMOKE_SITE_SLUG.$SITE_DOMAIN"
fi
