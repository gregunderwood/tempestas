#!/usr/bin/env bash
# tools/check-network-watchdog-deb.sh <tempestas-network-watchdog .deb>
# On bookworm and trixie under systemd, proves the package installs with its timer running and NetworkManager's
# settings in place, that a check runs cleanly on a machine with no WiFi, and that remove and purge take it all away.

set -euo pipefail
shopt -s inherit_errexit

HERE="$(cd "$(dirname "$0")/.." && pwd)"
USAGE="Usage: tools/check-network-watchdog-deb.sh <tempestas-network-watchdog .deb>"
PACKAGE_FILE="$(realpath "${1:?$USAGE}")"
CHECK_NAME="tempestas-network-watchdog-check-$$"
MACHINE_RELEASES=(bookworm trixie)
CHECK_FOLDER=/srv/check
TIMER_UNIT=tempestas-network-watchdog.timer
SERVICE_UNIT=tempestas-network-watchdog.service
NETWORK_MANAGER_SETTINGS=/usr/lib/NetworkManager/conf.d/50-tempestas-network-watchdog.conf
TIMER_LINK=/etc/systemd/system/timers.target.wants/$TIMER_UNIT
STATE_FOLDER=/var/lib/tempestas-network-watchdog

source "$HERE/tools/lib/console.sh"
source "$HERE/tools/lib/release-files.sh"
source "$HERE/tools/lib/systemd-container.sh"

fail() {
  echo "FAILED: $1" >&2
  on_machine "systemctl status --no-pager --lines=10 $TIMER_UNIT $SERVICE_UNIT || true" >&2
  exit 1
}

remove_check_containers() {
  docker ps -aq --filter "name=^$CHECK_NAME-" | xargs -r docker rm -f >/dev/null
}

on_machine() {
  docker exec "$MACHINE" bash -euo pipefail -c "export DEBIAN_FRONTEND=noninteractive; $1"
}

# Masked so NetworkManager never takes over the container's own network.
install_package() {
  on_machine "systemctl mask NetworkManager.service >/dev/null 2>&1
    apt-get update -qq && apt-get install -y -qq $CHECK_FOLDER/$(basename "$PACKAGE_FILE") >/dev/null"
}

expect_installed_and_running() {
  on_machine "systemctl is-enabled --quiet $TIMER_UNIT" || fail "the timer is not enabled"
  on_machine "systemctl is-active --quiet $TIMER_UNIT" || fail "the timer is not running"
  on_machine "test -x /usr/lib/tempestas/network-watchdog/heal-network" || fail "heal-network is missing"
}

expect_network_manager_settings() {
  local settings
  settings="$(on_machine "NetworkManager --print-config 2>&1")"
  if grep -q 'WARNING' <<<"$settings"; then fail "NetworkManager refuses a setting: $(grep WARNING <<<"$settings")"; fi
  grep -q '^autoconnect-retries-default=0$' <<<"$settings" || fail "NetworkManager still gives up on WiFi"
  grep -q '^wifi.powersave=2$' <<<"$settings" || fail "NetworkManager leaves WiFi power-save on"
}

expect_a_clean_check_without_wifi() {
  on_machine "systemctl start $SERVICE_UNIT" || fail "a check failed"
  [ "$(on_machine "systemctl show --property=Result --value $SERVICE_UNIT")" = success ] || fail "a check did not succeed"
  on_machine "test -d $STATE_FOLDER" || fail "a check left no state folder that outlives a reboot"
}

expect_removed_then_purged() {
  on_machine "dpkg -r $NETWORK_WATCHDOG_PACKAGE_NAME >/dev/null"
  if on_machine "systemctl is-active --quiet $TIMER_UNIT"; then fail "the timer runs after remove"; fi
  if on_machine "test -e $NETWORK_MANAGER_SETTINGS"; then fail "the NetworkManager settings outlive remove"; fi
  on_machine "dpkg -P $NETWORK_WATCHDOG_PACKAGE_NAME >/dev/null"
  if on_machine "test -e $TIMER_LINK"; then fail "the timer is still enabled after purge"; fi
  if on_machine "test -e $STATE_FOLDER"; then fail "the state folder outlives purge"; fi
}

check_on() {
  local machine_release="$1"
  MACHINE="$CHECK_NAME-$machine_release"
  say "Checking $(basename "$PACKAGE_FILE") on Debian $machine_release"
  build_systemd_image "$machine_release"
  boot_systemd_container "$MACHINE" "$machine_release" "$(dirname "$PACKAGE_FILE")" "$CHECK_FOLDER"
  install_package
  expect_installed_and_running
  expect_network_manager_settings
  expect_a_clean_check_without_wifi
  expect_removed_then_purged
  echo "  It installs with its timer running and NetworkManager retrying forever with power-save off,"
  echo "  checks cleanly on a machine without WiFi, and remove and purge take it all away."
}

trap remove_check_containers EXIT
for machine_release in "${MACHINE_RELEASES[@]}"; do
  check_on "$machine_release"
done
