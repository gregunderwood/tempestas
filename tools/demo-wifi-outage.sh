#!/usr/bin/env bash
# tools/demo-wifi-outage.sh <dev machine>
# Breaks a dev machine's WiFi twice on purpose, first by forcing the connection down and then by unloading the WiFi
# driver, waits for the machine to come back by itself each time, and prints what its network watchdog did.

set -euo pipefail
shopt -s inherit_errexit

HERE="$(cd "$(dirname "$0")/.." && pwd)"
USAGE="Usage: tools/demo-wifi-outage.sh <dev machine>"
HOST="${1:?$USAGE}"
ADAPTER_FILE="$HERE/ptah.config.json"
SSH_OPTIONS=(-o ConnectTimeout=5 -o BatchMode=yes -o ServerAliveInterval=5 -o ServerAliveCountMax=2)
OUTAGE_DELAY_SECONDS=3
DROP_WAIT_SECONDS=60
RETURN_WAIT_SECONDS=1200
POLL_SECONDS=10
RECOVERY_SEEN_WAIT_SECONDS=300
FAILED_CHECKS_FILE=/run/tempestas-network-watchdog/failed-checks
AGENT_UNIT=tempestas-agent.service
WATCHDOG_UNIT=tempestas-network-watchdog.service

source "$HERE/tools/lib/console.sh"

require_dev_machine() {
  if ! jq -e --arg host "$HOST" '.demos.devBoxes // [] | index($host)' "$ADAPTER_FILE" >/dev/null; then
    echo "$HOST is not a demo dev machine in ptah.config.json, and this demo takes its network down." >&2
    exit 1
  fi
}

on_host() {
  ssh "${SSH_OPTIONS[@]}" "$HOST" "$1"
}

is_host_reachable() {
  on_host true >/dev/null 2>&1
}

read_machine_identity() {
  on_host "cat /proc/sys/kernel/random/boot_id; systemctl show --property=ActiveEnterTimestamp --value $AGENT_UNIT"
}

# From a transient unit, so the outage starts after this ssh session has returned.
start_outage() {
  on_host "sudo systemd-run --quiet --collect --on-active=$OUTAGE_DELAY_SECONDS $1"
}

wait_for_drop() {
  local started_at=$SECONDS
  while is_host_reachable; do
    if [ $((SECONDS - started_at)) -ge "$DROP_WAIT_SECONDS" ]; then
      echo "$HOST never dropped off the network." >&2
      exit 1
    fi
    sleep 2
  done
  echo "  $HOST is off the network."
}

wait_for_return() {
  local started_at=$SECONDS
  until is_host_reachable; do
    if [ $((SECONDS - started_at)) -ge "$RETURN_WAIT_SECONDS" ]; then
      echo "$HOST did not come back within $((RETURN_WAIT_SECONDS / 60)) minutes." >&2
      exit 1
    fi
    echo "  still off the network after $((SECONDS - started_at)) s"
    sleep "$POLL_SECONDS"
  done
  echo "  $HOST is back by itself after $((SECONDS - started_at)) s."
}

# So the next outage starts the watchdog's steps from the first.
wait_for_a_passing_check() {
  local started_at=$SECONDS
  until on_host "test ! -e $FAILED_CHECKS_FILE"; do
    if [ $((SECONDS - started_at)) -ge "$RECOVERY_SEEN_WAIT_SECONDS" ]; then
      echo "The watchdog on $HOST did not see the gateway answer again." >&2
      exit 1
    fi
    sleep "$POLL_SECONDS"
  done
  echo "  The watchdog has seen the gateway answer again."
}

run_outage() {
  local description="$1" command="$2"
  say "Outage: $description"
  start_outage "$command"
  wait_for_drop
  wait_for_return
  wait_for_a_passing_check
}

show_before() {
  say "$HOST before the outages"
  on_host "systemctl list-timers --no-pager tempestas-network-watchdog.timer | head -n 2; /usr/sbin/iw dev wlan0 get power_save"
}

show_what_the_watchdog_did() {
  say "What the watchdog logged"
  on_host "journalctl --no-pager --since '$1' -u $WATCHDOG_UNIT -o cat | grep -v -e '^Starting ' -e '^Finished ' -e 'Deactivated successfully' -e '^tempestas-network-watchdog'"
}

expect_same_boot_and_agent() {
  say "The machine did not reboot, and the agent kept running"
  if [ "$(read_machine_identity)" != "$1" ]; then
    echo "$HOST rebooted or its agent restarted during the outages." >&2
    exit 1
  fi
  echo "  Same boot, and $AGENT_UNIT has run since $(sed -n 2p <<<"$1")."
}

require_dev_machine
START_TIME="$(on_host "date '+%Y-%m-%d %H:%M:%S'")"
MACHINE_IDENTITY="$(read_machine_identity)"
show_before
run_outage "the WiFi connection is forced down" "nmcli device disconnect wlan0"
run_outage "the WiFi driver is unloaded" "modprobe -r brcmfmac_cyw brcmfmac"
show_what_the_watchdog_did "$START_TIME"
expect_same_boot_and_agent "$MACHINE_IDENTITY"
