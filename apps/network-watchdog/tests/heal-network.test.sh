#!/usr/bin/env bash
# Runs heal-network against stand-in ip, ping, nmcli, systemctl and modprobe commands and a made-up sysfs.

set -euo pipefail
shopt -s inherit_errexit

HERE="$(cd "$(dirname "$0")" && pwd)"
HEAL_NETWORK="$HERE/../packaging/heal-network"
WORK="$(mktemp -d)"
trap 'rm -rf "${WORK:?}"' EXIT
STAND_INS="$WORK/stand-ins"
CALLS_FILE="$WORK/calls"
ROUTES_FOLDER="$WORK/routes"
PING_ANSWERS_FOLDER="$WORK/ping-answers"
NEIGHBOURS_FOLDER="$WORK/neighbours"
NETWORK_PROFILES_FILE="$WORK/network-profiles"
NETWORK_MANAGER_WEDGED_FILE="$WORK/network-manager-wedged"
WIFI_GATEWAY=192.168.10.1
ETHERNET_GATEWAY=192.168.20.1
RECORDED_COMMANDS=(systemctl modprobe reboot poweroff shutdown halt)
failure_count=0

write_stand_ins() {
  local command
  mkdir -p "$STAND_INS"
  for command in "${RECORDED_COMMANDS[@]}"; do
    printf '#!/usr/bin/env bash\necho "%s $*" >>"%s"\n' "$command" "$CALLS_FILE" >"$STAND_INS/$command"
  done
  cat >"$STAND_INS/nmcli" <<STAND_IN
#!/usr/bin/env bash
if [ "\$*" = "-t -f TYPE,AUTOCONNECT connection show" ]; then
  if [ -e "$NETWORK_MANAGER_WEDGED_FILE" ]; then exit 8; fi
  cat "$NETWORK_PROFILES_FILE"
  exit 0
fi
echo "nmcli \$*" >>"$CALLS_FILE"
STAND_IN
  printf '#!/usr/bin/env bash\n' >"$STAND_INS/sleep"
  cat >"$STAND_INS/ip" <<STAND_IN
#!/usr/bin/env bash
case "\$*" in
  "-4 route show default dev "*)
    interface="\${*: -1}"
    if [ -e "$ROUTES_FOLDER/\$interface" ]; then echo "default via \$(cat "$ROUTES_FOLDER/\$interface") proto dhcp"; fi
    ;;
  "-4 route show default")
    for interface in eth0 wlan0; do
      if [ -e "$ROUTES_FOLDER/\$interface" ]; then echo "default via \$(cat "$ROUTES_FOLDER/\$interface") dev \$interface proto dhcp"; fi
    done
    ;;
  "neigh show "*)
    states="$NEIGHBOURS_FOLDER/\$3"
    if [ -s "\$states" ]; then
      echo "\$3 lladdr 02:00:00:00:00:01 \$(head -n 1 "\$states")"
      if [ "\$(wc -l <"\$states")" -gt 1 ]; then sed -i 1d "\$states"; fi
    fi
    ;;
esac
STAND_IN
  cat >"$STAND_INS/ping" <<STAND_IN
#!/usr/bin/env bash
[ -e "$PING_ANSWERS_FOLDER/\${*: -1}" ]
STAND_IN
  chmod 0755 "$STAND_INS"/*
}

start_machine() {
  local sysfs="$WORK/sys"
  rm -rf "$WORK/sys" "$WORK/runtime" "$WORK/state" "$CALLS_FILE" "$ROUTES_FOLDER" "$PING_ANSWERS_FOLDER" "$NEIGHBOURS_FOLDER" \
    "$NETWORK_MANAGER_WEDGED_FILE"
  mkdir -p "$sysfs/module/brcmfmac/holders/brcmfmac_cyw" "$sysfs/bus/sdio/drivers/brcmfmac" "$WORK/runtime" "$WORK/state" \
    "$ROUTES_FOLDER" "$PING_ANSWERS_FOLDER" "$NEIGHBOURS_FOLDER"
  ln -s ../../../../module/brcmfmac "$sysfs/bus/sdio/drivers/brcmfmac/module"
  plug_in_wifi
  connect_gateway wlan0 "$WIFI_GATEWAY"
  printf '802-11-wireless:yes\nloopback:no\n' >"$NETWORK_PROFILES_FILE"
  touch "$CALLS_FILE"
}

set_neighbour_states() {
  local gateway="$1"
  shift
  printf '%s\n' "$@" >"$NEIGHBOURS_FOLDER/$gateway"
}

remove_wifi_profiles() {
  printf '802-3-ethernet:yes\nloopback:no\n' >"$NETWORK_PROFILES_FILE"
}

wedge_network_manager() {
  touch "$NETWORK_MANAGER_WEDGED_FILE"
}

reboot_machine() {
  rm -rf "${WORK:?}/runtime"
  mkdir -p "$WORK/runtime"
}

connect_gateway() {
  local interface="$1" gateway="$2"
  echo "$gateway" >"$ROUTES_FOLDER/$interface"
  touch "$PING_ANSWERS_FOLDER/$gateway"
  set_neighbour_states "$gateway" REACHABLE
}

plug_in_ethernet() {
  mkdir -p "$WORK/sys/class/net/eth0"
  connect_gateway eth0 "$ETHERNET_GATEWAY"
}

plug_in_wifi() {
  local device="$WORK/sys/devices/mmc1/wlan0"
  mkdir -p "$device/wireless" "$device/device" "$WORK/sys/class/net"
  ln -sfn ../../../../bus/sdio/drivers/brcmfmac "$device/device/driver"
  ln -sfn "$device" "$WORK/sys/class/net/wlan0"
}

unload_wifi() {
  rm -f "$WORK/sys/class/net/wlan0"
}

start_machine_without_wifi() {
  start_machine
  unload_wifi
  plug_in_ethernet
}

lose_gateway() {
  local gateway="${1:-$WIFI_GATEWAY}"
  rm -f "$PING_ANSWERS_FOLDER/$gateway"
  set_neighbour_states "$gateway" FAILED
}

restore_gateway() {
  connect_gateway wlan0 "$WIFI_GATEWAY"
}

ignore_ping() {
  rm -f "$PING_ANSWERS_FOLDER/$WIFI_GATEWAY"
}

lose_default_route() {
  rm -f "$ROUTES_FOLDER/wlan0"
}

run_check() {
  : >"$CALLS_FILE"
  PATH="$STAND_INS:$PATH" RUNTIME_DIRECTORY="$WORK/runtime" STATE_DIRECTORY="$WORK/state" SYSFS_ROOT="$WORK/sys" "$HEAL_NETWORK" >"$WORK/output"
}

run_checks() {
  local remaining_checks="$1"
  while [ "$remaining_checks" -gt 0 ]; do
    run_check
    cat "$CALLS_FILE" >>"$WORK/all-calls"
    remaining_checks=$((remaining_checks - 1))
  done
}

fail() {
  echo "  FAILED: $1" >&2
  echo "    output: $(cat "$WORK/output")" >&2
  echo "    calls: $(tr '\n' ';' <"$CALLS_FILE")" >&2
  failure_count=$((failure_count + 1))
}

expect_calls() {
  local expected="$1" description="$2"
  if [ "$(cat "$CALLS_FILE")" != "$expected" ]; then
    fail "$description: expected calls '$expected'"
  fi
}

expect_output() {
  local expected="$1" description="$2"
  if ! grep -qF "$expected" "$WORK/output"; then
    fail "$description: expected output '$expected'"
  fi
}

expect_no_calls() {
  expect_calls "" "$1"
}

expect_step() {
  local step="$1"
  case "$step" in
    wait) expect_no_calls "the first failed check only waits" ;;
    reconnect)
      expect_calls "nmcli device set wlan0 autoconnect yes
nmcli device wifi rescan ifname wlan0
nmcli --wait 45 device connect wlan0" "reconnect"
      ;;
    restart) expect_calls "systemctl restart NetworkManager.service" "restart NetworkManager" ;;
    reload)
      expect_calls "modprobe -r brcmfmac_cyw brcmfmac
modprobe brcmfmac
modprobe brcmfmac_cyw" "reload the WiFi driver"
      ;;
  esac
}

expect_no_step_in_checks() {
  local check_count="$1" description="$2"
  : >"$WORK/all-calls"
  run_checks "$check_count"
  if [ -s "$WORK/all-calls" ]; then fail "$description: $(tr '\n' ';' <"$WORK/all-calls")"; fi
}

expect_gateway_answering() {
  local description="$1"
  if [ -e "$WORK/runtime/failed-checks" ]; then fail "$description counted as a failed check"; fi
}

test_does_nothing_while_the_gateway_answers() {
  start_machine
  run_check
  expect_no_calls "a healthy check"
  if [ -s "$WORK/output" ]; then fail "a healthy check printed something"; fi
}

test_climbs_one_step_per_failed_check_then_starts_over() {
  local step
  start_machine
  lose_gateway
  for step in wait reconnect restart reload reconnect restart reload reconnect; do
    run_check
    expect_step "$step"
  done
  expect_output "has not answered for 8 checks: reconnect wifi." "the step is logged"
}

test_starts_over_from_waiting_once_the_gateway_answers() {
  start_machine
  lose_gateway
  run_checks 3
  restore_gateway
  run_check
  expect_no_calls "the recovered check"
  expect_output "The gateway answers again, after 3 failed checks." "the recovery is logged"
  lose_gateway
  run_check
  expect_step wait
}

test_a_missing_default_route_counts_as_a_failed_check() {
  start_machine
  lose_default_route
  run_checks 2
  expect_step reconnect
}

test_leaves_wifi_alone_while_the_gateway_ignores_ping_but_answers_arp() {
  start_machine
  ignore_ping
  expect_no_step_in_checks 6 "a gateway that ignores ping"
}

test_heals_wifi_behind_a_working_ethernet() {
  start_machine
  plug_in_ethernet
  lose_gateway "$WIFI_GATEWAY"
  run_checks 2
  expect_step reconnect
}

test_leaves_working_wifi_alone_when_the_ethernet_gateway_is_dead() {
  start_machine
  plug_in_ethernet
  lose_gateway "$ETHERNET_GATEWAY"
  expect_no_step_in_checks 4 "a dead ethernet gateway"
}

test_counts_a_gateway_that_resolves_after_probing_as_answering() {
  start_machine
  ignore_ping
  set_neighbour_states "$WIFI_GATEWAY" DELAY PROBE REACHABLE
  run_check
  expect_gateway_answering "a gateway resolved after DELAY and PROBE"
  set_neighbour_states "$WIFI_GATEWAY" INCOMPLETE REACHABLE
  run_check
  expect_gateway_answering "a gateway resolved after INCOMPLETE"
}

test_counts_a_gateway_that_fails_its_probes_as_not_answering() {
  start_machine
  ignore_ping
  set_neighbour_states "$WIFI_GATEWAY" DELAY PROBE FAILED
  run_checks 2
  expect_step reconnect
}

test_counts_a_gateway_still_probing_after_the_wait_as_not_answering() {
  start_machine
  ignore_ping
  set_neighbour_states "$WIFI_GATEWAY" DELAY PROBE
  run_checks 2
  expect_step reconnect
}

test_leaves_a_static_neighbour_entry_to_the_ping() {
  start_machine
  ignore_ping
  set_neighbour_states "$WIFI_GATEWAY" PERMANENT
  run_checks 2
  expect_step reconnect
}

test_leaves_an_unused_wifi_chip_alone_on_a_wired_machine() {
  start_machine
  plug_in_ethernet
  remove_wifi_profiles
  lose_default_route
  expect_no_step_in_checks 8 "a wired machine with an unused WiFi chip"
}

test_heals_wifi_while_network_manager_does_not_answer() {
  start_machine
  run_check
  wedge_network_manager
  lose_gateway
  run_checks 3
  expect_step restart
}

test_heals_wifi_when_network_manager_does_not_answer_from_boot() {
  start_machine
  run_check
  reboot_machine
  wedge_network_manager
  lose_gateway
  run_checks 3
  expect_step restart
}

test_starts_over_from_waiting_after_a_reboot() {
  start_machine
  lose_gateway
  run_checks 3
  reboot_machine
  run_check
  expect_step wait
}

test_reloads_a_driver_that_is_already_gone() {
  start_machine
  run_check
  lose_gateway
  unload_wifi
  run_checks 2
  expect_output "No WiFi interface to reconnect." "reconnect with no interface"
  run_checks 2
  expect_step reload
}

test_leaves_a_machine_without_wifi_alone() {
  start_machine_without_wifi
  lose_gateway
  run_checks 4
  expect_no_calls "a machine without WiFi"
}

test_never_reboots_or_touches_tempestas_services() {
  start_machine
  lose_gateway
  : >"$WORK/all-calls"
  run_checks 30
  if grep -Eq '^(reboot|poweroff|shutdown|halt)|systemctl (reboot|poweroff|halt|kexec)|tempestas' "$WORK/all-calls"; then
    fail "a long outage rebooted or touched a tempestas service: $(grep -E 'reboot|poweroff|shutdown|halt|tempestas' "$WORK/all-calls" | head -n 1)"
  fi
}

run_test() {
  local test_name="$1" failures_before="$failure_count"
  "$test_name"
  if [ "$failure_count" -eq "$failures_before" ]; then
    echo "  ok  ${test_name//_/ }"
  else
    echo "  FAIL  ${test_name//_/ }"
  fi
}

write_stand_ins
echo "heal-network"
for test_name in $(declare -F | awk '{ print $3 }' | grep '^test_'); do
  run_test "$test_name"
done
if [ "$failure_count" -gt 0 ]; then
  echo "$failure_count failed" >&2
  exit 1
fi
