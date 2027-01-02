#!/usr/bin/env bash
# tools/check-dev-machine-rule.sh
# Lists the browser demos against every host the adapter names: each refused host, and each dev machine given only in the old DEMO_BOX_URL, must be refused before a browser opens, and each dev machine must list the demos, localhost only as the near end of a checked tunnel. The dev-machine purge and the hub tunnel must refuse each refused host, and this machine, before they reach ssh. The hand-deployed purge must refuse every machine but the one it names, and that one without its dump, before it reaches ssh.

set -euo pipefail

readonly REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
readonly ADAPTER_FILE="$REPO_ROOT/ptah.config.json"
readonly DEMO_CONFIG="apps/web-e2e/playwright.demo.config.ts"
readonly DEMO_PORT=7000
readonly REFUSAL_MARK="refusing to record:"
readonly PURGE_SCRIPT="tools/demo-machine/purge-machine.sh"
readonly PURGE_REFUSAL_MARK="refusing to purge:"
readonly HAND_DEPLOYED_OPTION="--hand-deployed"
readonly HAND_DEPLOYED_CONTROLLER="elantris"
readonly TUNNEL_SCRIPT="tools/demo-machine/record-through-hub-tunnel.sh"
readonly TUNNELLED_MACHINE_VARIABLE="TEMPESTAS_DEMO_TUNNEL_MACHINE"
readonly RETIRED_TUNNELLED_MACHINE_VARIABLE="TEMPESTAS_DEMO_TUNNEL_BOX"
readonly ASK_PTAH_IF_LOOPBACK="import(require('node:url').pathToFileURL(require.resolve('ptah/config')).href).then((config) => process.exit(config.isLoopbackName(process.argv[1]) ? 0 : 1))"
readonly FAKE_SSH_MARK="the purge reached ssh"
FAKE_SSH_FOLDER=""

main() {
  cd "$REPO_ROOT"
  make_fake_ssh
  trap 'rm -rf "$FAKE_SSH_FOLDER"' EXIT
  local failures=0
  local host
  for host in $(read_hosts '.terminal.refusedHosts'); do
    expect_refused "$host" PTAH_BOX_URL="$(machine_address "$host")" || failures=$((failures + 1))
    expect_refused_before_ssh "$PURGE_SCRIPT" "$PURGE_REFUSAL_MARK" "$host" || failures=$((failures + 1))
    expect_refused_before_ssh "$TUNNEL_SCRIPT" "$REFUSAL_MARK" "$host" demo || failures=$((failures + 1))
  done
  for host in $(read_hosts '.demos.devBoxes'); do
    if is_loopback "$host"; then
      check_loopback_dev_machine "$host" || failures=$((failures + 1))
    else
      expect_listed "$host" PTAH_BOX_URL="$(machine_address "$host")" || failures=$((failures + 1))
    fi
    expect_refused "$host given only as DEMO_BOX_URL" DEMO_BOX_URL="$(machine_address "$host")" ||
      failures=$((failures + 1))
  done
  check_hand_deployed_purge || failures=$((failures + 1))
  ((failures == 0)) || {
    echo "check-dev-machine-rule: $failures check(s) failed against $DEMO_CONFIG, $PURGE_SCRIPT and $TUNNEL_SCRIPT" >&2
    exit 1
  }
  echo "check-dev-machine-rule: the demo config refuses every refused host and the old DEMO_BOX_URL, lists the demos on every dev machine, and on localhost only through a tunnel to a dev machine; the purge and the hub tunnel refuse every refused host and this machine before they reach ssh; the hand-deployed purge reaches ssh only for $HAND_DEPLOYED_CONTROLLER, and refuses it too without its dump."
}

check_hand_deployed_purge() {
  local host failures=0
  for host in $(read_hosts '.terminal.refusedHosts, .demos.devBoxes'); do
    [[ $host != "$HAND_DEPLOYED_CONTROLLER" ]] || continue
    expect_refused_before_ssh "$PURGE_SCRIPT" "$PURGE_REFUSAL_MARK" "$HAND_DEPLOYED_OPTION" "$host" ||
      failures=$((failures + 1))
  done
  expect_refused_before_ssh "$PURGE_SCRIPT" "$PURGE_REFUSAL_MARK" "$HAND_DEPLOYED_OPTION" --yes "$HAND_DEPLOYED_CONTROLLER" ||
    failures=$((failures + 1))
  expect_plain_run_reaches_ssh "$HAND_DEPLOYED_CONTROLLER" || failures=$((failures + 1))
  ((failures == 0))
}

expect_plain_run_reaches_ssh() {
  local host="$1" output
  output="$(PATH="$FAKE_SSH_FOLDER:$PATH" "$PURGE_SCRIPT" "$HAND_DEPLOYED_OPTION" "$host" 2>&1)" || true
  grep -q "$FAKE_SSH_MARK" <<<"$output" || {
    echo "check-dev-machine-rule: a plain hand-deployed run should reach $host over ssh, but did not:" >&2
    echo "$output" >&2
    return 1
  }
}

is_loopback() {
  tools/with-ptah.sh node -e "$ASK_PTAH_IF_LOOPBACK" "$1"
}

first_remote_dev_machine() {
  local host
  for host in $(read_hosts '.demos.devBoxes'); do
    is_loopback "$host" || {
      echo "$host"
      return
    }
  done
}

# localhost could be a tunnel to any machine, so the demos list there only when the tunnel names a dev machine at its far end.
check_loopback_dev_machine() {
  local host="$1"
  local address remote_machine production_machine failures=0
  address="$(machine_address "$host")"
  remote_machine="$(first_remote_dev_machine)"
  production_machine="$(read_hosts '.terminal.refusedHosts' | head -n 1)"
  expect_refused "$host with no tunnel named" PTAH_BOX_URL="$address" || failures=$((failures + 1))
  expect_refused "$host tunnelled to itself" PTAH_BOX_URL="$address" "$TUNNELLED_MACHINE_VARIABLE=$host" ||
    failures=$((failures + 1))
  expect_refused "$host tunnelled to $production_machine" PTAH_BOX_URL="$address" \
    "$TUNNELLED_MACHINE_VARIABLE=$production_machine" || failures=$((failures + 1))
  expect_refused "$host tunnelled to $remote_machine given only as $RETIRED_TUNNELLED_MACHINE_VARIABLE" PTAH_BOX_URL="$address" \
    "$RETIRED_TUNNELLED_MACHINE_VARIABLE=$remote_machine" || failures=$((failures + 1))
  expect_listed "$host tunnelled to $remote_machine" PTAH_BOX_URL="$address" \
    "$TUNNELLED_MACHINE_VARIABLE=$remote_machine" || failures=$((failures + 1))
  expect_refused_before_ssh "$PURGE_SCRIPT" "$PURGE_REFUSAL_MARK" "$host" || failures=$((failures + 1))
  expect_refused_before_ssh "$TUNNEL_SCRIPT" "$REFUSAL_MARK" "$host" demo || failures=$((failures + 1))
  ((failures == 0))
}

read_hosts() {
  jq -r "$1 // [] | .[]" "$ADAPTER_FILE"
}

machine_address() {
  echo "http://$1:$DEMO_PORT"
}

list_demos_with() {
  env -u PTAH_BOX_URL -u DEMO_BOX_URL -u "$TUNNELLED_MACHINE_VARIABLE" -u "$RETIRED_TUNNELLED_MACHINE_VARIABLE" "$@" \
    tools/with-ptah.sh npx playwright test -c "$DEMO_CONFIG" --list 2>&1
}

expect_refused() {
  local description="$1"
  shift
  local output
  if output="$(list_demos_with "$@")"; then
    echo "check-dev-machine-rule: $description should be refused, but the demo config listed the demos" >&2
    return 1
  fi
  grep -q "$REFUSAL_MARK" <<<"$output" || {
    echo "check-dev-machine-rule: listing with $description failed without a refusal:" >&2
    echo "$output" >&2
    return 1
  }
}

make_fake_ssh() {
  FAKE_SSH_FOLDER="$(mktemp -d)"
  printf '#!/bin/sh\necho "%s" >&2\nexit 1\n' "$FAKE_SSH_MARK" >"$FAKE_SSH_FOLDER/ssh"
  chmod +x "$FAKE_SSH_FOLDER/ssh"
}

expect_refused_before_ssh() {
  local script="$1" refusal_mark="$2" host="$3"
  shift 3
  local output
  if output="$(PATH="$FAKE_SSH_FOLDER:$PATH" "$script" "$host" "$@" 2>&1)"; then
    echo "check-dev-machine-rule: $script should refuse $host, but went ahead" >&2
    return 1
  fi
  if grep -q "$FAKE_SSH_MARK" <<<"$output" || ! grep -q "$refusal_mark" <<<"$output"; then
    echo "check-dev-machine-rule: $script did not refuse $host before ssh:" >&2
    echo "$output" >&2
    return 1
  fi
}

expect_listed() {
  local description="$1"
  shift
  local output
  output="$(list_demos_with "$@")" || {
    echo "check-dev-machine-rule: $description is a dev machine, but the demo config refused it:" >&2
    echo "$output" >&2
    return 1
  }
}

main "$@"
