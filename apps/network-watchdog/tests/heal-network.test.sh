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
WIFI_GATEWAY=192.168.10.1
ETHERNET_GATEWAY=192.168.20.1
RECORDED_COMMANDS=(nmcli systemctl modprobe reboot poweroff shutdown halt)
failure_count=0

write_stand_ins() {
  local command
  mkdir -p "$STAND_INS"
  for command in "${RECORDED_COMMANDS[@]}"; do
    printf '#!/usr/bin/env bash\necho "%s $*" >>"%s"\n' "$command" "$CALLS_FILE" >"$STAND_INS/$command"
  done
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
    if [ -e "$NEIGHBOURS_FOLDER/\$3" ]; then echo "\$3 lladdr 02:00:00:00:00:01 \$(cat "$NEIGHBOURS_FOLDER/\$3")"; fi
    ;;
esac
STAND_IN
  cat >"$STAND_INS/ping" <<STAND_IN
#!/usr/bin/env bash
[ -e "$PING_ANSWERS_FOLDER/\${*: -1}" ]
STAND_IN
  chmod 0755 "$STAND_INS"/*
}

start_box() {
  local sysfs="$WORK/sys"
  rm -rf "$WORK/sys" "$WORK/state" "$CALLS_FILE" "$ROUTES_FOLDER" "$PING_ANSWERS_FOLDER" "$NEIGHBOURS_FOLDER"
  mkdir -p "$sysfs/module/brcmfmac/holders/brcmfmac_cyw" "$sysfs/bus/sdio/drivers/brcmfmac" "$WORK/state" \
    "$ROUTES_FOLDER" "$PING_ANSWERS_FOLDER" "$NEIGHBOURS_FOLDER"
  ln -s ../../../../module/brcmfmac "$sysfs/bus/sdio/drivers/brcmfmac/module"
  plug_in_wifi
  connect_gateway wlan0 "$WIFI_GATEWAY"
  touch "$CALLS_FILE"
}

connect_gateway() {
  local interface="$1" gateway="$2"
  echo "$gateway" >"$ROUTES_FOLDER/$interface"
  touch "$PING_ANSWERS_FOLDER/$gateway"
  echo REACHABLE >"$NEIGHBOURS_FOLDER/$gateway"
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

start_box_without_wifi() {
  start_box
  unload_wifi
  plug_in_ethernet
}

lose_gateway() {
  local gateway="${1:-$WIFI_GATEWAY}"
  rm -f "$PING_ANSWERS_FOLDER/$gateway"
  echo FAILED >"$NEIGHBOURS_FOLDER/$gateway"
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
  PATH="$STAND_INS:$PATH" STATE_DIRECTORY="$WORK/state" SYSFS_ROOT="$WORK/sys" "$HEAL_NETWORK" >"$WORK/output"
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

test_does_nothing_while_the_gateway_answers() {
  start_box
  run_check
  expect_no_calls "a healthy check"
  if [ -s "$WORK/output" ]; then fail "a healthy check printed something"; fi
}

test_climbs_one_step_per_failed_check_then_starts_over() {
  local step
  start_box
  lose_gateway
  for step in wait reconnect restart reload reconnect restart reload reconnect; do
    run_check
    expect_step "$step"
  done
  expect_output "has not answered for 8 checks: reconnect wifi." "the step is logged"
}

test_starts_over_from_waiting_once_the_gateway_answers() {
  start_box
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
  start_box
  lose_default_route
  run_checks 2
  expect_step reconnect
}

test_leaves_wifi_alone_while_the_gateway_ignores_ping_but_answers_arp() {
  start_box
  ignore_ping
  : >"$WORK/all-calls"
  run_checks 6
  if [ -s "$WORK/all-calls" ]; then fail "a gateway that ignores ping: $(tr '\n' ';' <"$WORK/all-calls")"; fi
}

test_heals_wifi_behind_a_working_ethernet() {
  start_box
  plug_in_ethernet
  lose_gateway "$WIFI_GATEWAY"
  run_checks 2
  expect_step reconnect
}

test_leaves_working_wifi_alone_when_the_ethernet_gateway_is_dead() {
  start_box
  plug_in_ethernet
  lose_gateway "$ETHERNET_GATEWAY"
  : >"$WORK/all-calls"
  run_checks 4
  if [ -s "$WORK/all-calls" ]; then fail "a dead ethernet gateway: $(tr '\n' ';' <"$WORK/all-calls")"; fi
}

test_reloads_a_driver_that_is_already_gone() {
  start_box
  run_check
  lose_gateway
  unload_wifi
  run_checks 2
  expect_output "No WiFi interface to reconnect." "reconnect with no interface"
  run_checks 2
  expect_step reload
}

test_leaves_a_box_without_wifi_alone() {
  start_box_without_wifi
  lose_gateway
  run_checks 4
  expect_no_calls "a box without WiFi"
}

test_never_reboots_or_touches_tempestas_services() {
  start_box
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
