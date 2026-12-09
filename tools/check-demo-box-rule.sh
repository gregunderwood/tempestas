#!/usr/bin/env bash
# tools/check-demo-box-rule.sh
# Lists the browser demos against every host the adapter names: each refused host must be refused before a browser opens, and each dev box must list the demos.

set -euo pipefail

readonly REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
readonly ADAPTER_FILE="$REPO_ROOT/ptah.config.json"
readonly DEMO_CONFIG="apps/web-e2e/playwright.demo.config.ts"
readonly DEMO_PORT=7000
readonly REFUSAL_MARK="refusing to record:"

main() {
  cd "$REPO_ROOT"
  local failures=0
  local host
  for host in $(read_hosts '.terminal.refusedHosts'); do
    expect_refused "$host" || failures=$((failures + 1))
  done
  for host in $(read_hosts '.demos.devBoxes'); do
    expect_listed "$host" || failures=$((failures + 1))
  done
  ((failures == 0)) || {
    echo "check-demo-box-rule: $failures host(s) checked wrongly by $DEMO_CONFIG" >&2
    exit 1
  }
  echo "check-demo-box-rule: the demo config refuses every refused host and lists the demos on every dev box."
}

read_hosts() {
  jq -r "$1 // [] | .[]" "$ADAPTER_FILE"
}

list_demos_on() {
  DEMO_BOX_URL="http://$1:$DEMO_PORT" tools/with-ptah.sh npx playwright test -c "$DEMO_CONFIG" --list 2>&1
}

expect_refused() {
  local output
  if output="$(list_demos_on "$1")"; then
    echo "check-demo-box-rule: $1 is a refused host, but the demo config listed the demos" >&2
    return 1
  fi
  grep -q "$REFUSAL_MARK" <<<"$output" || {
    echo "check-demo-box-rule: listing on $1 failed without a refusal:" >&2
    echo "$output" >&2
    return 1
  }
}

expect_listed() {
  local output
  output="$(list_demos_on "$1")" || {
    echo "check-demo-box-rule: $1 is a dev box, but the demo config refused it:" >&2
    echo "$output" >&2
    return 1
  }
}

main "$@"
