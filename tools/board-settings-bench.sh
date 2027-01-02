#!/usr/bin/env bash
# tools/board-settings-bench.sh
# Installs the built tempestas-agent in a throwaway Debian trixie container under systemd, with a stand-in boot file and
# a stand-in for the reboot, and sends it settings and reboot orders as the leader does. Prints the boot file's
# difference at each step. It never touches this machine's own boot file, nor any Pi. See docs/Infrastructure/Linux Agent.md.

set -euo pipefail
shopt -s inherit_errexit

readonly USAGE="Usage: tools/board-settings-bench.sh"
readonly REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
readonly DEBIAN_RELEASE=trixie
readonly AGENT="tempestas-board-settings-bench-$$"
readonly SHARED_FOLDER=/srv/bench
readonly BOOT_FOLDER=/boot/firmware
readonly BOOT_FILE="$BOOT_FOLDER/config.txt"
readonly ORIGINAL_BOOT_FILE="$SHARED_FOLDER/config.txt"
readonly FIRST_BACKUP="$BOOT_FOLDER/config.txt.before-tempestas"
readonly SAVED_SETTINGS=/var/lib/tempestas/agent/node-config.json
readonly REQUESTS_FOLDER=/var/lib/tempestas-board/requests
readonly HELPER_UNIT=tempestas-board-settings.service
readonly STAND_IN_REBOOT="STAND-IN REBOOT: the board would restart now"
readonly NODE_ID=board-bench
readonly LEADER=board-bench-leader
readonly NODE_ROOT="tempestas/v1/node/$NODE_ID"
readonly ONE_WIRE_PIN=17
readonly HEATER_PIN=26
readonly CO2_VALVE_PIN=20
readonly LONGEST_DEAD_MAN_S=900
readonly ANSWER_WAIT_S=30
# The agent takes no second change sooner after a restart.
readonly WAIT_BETWEEN_CHANGES_S=80
# Long enough for a second, wrong reboot to have shown itself.
readonly SETTLE_S=5
readonly MINIMUM_UPTIME_S=120

source "$REPO_ROOT/tools/lib/console.sh"
source "$REPO_ROOT/tools/lib/failure.sh"
source "$REPO_ROOT/tools/lib/systemd-container.sh"

readonly TOOL_NAME="board-settings-bench"

SHARE=""

main() {
  [[ $# -eq 0 ]] || fail "$USAGE"
  SHARE="$(mktemp -d -t board-settings-bench.XXXXXX)"
  trap tear_down EXIT

  build_packages
  start_agent_machine
  mount_stand_in_boot_partition
  install_agent
  show_boot_file_unchanged "Installing the package and starting the agent"

  start_agent_on_stand_in_lines
  send_a_conflicting_pin
  send_one_wire_and_two_relays
  send_another_dead_man_alone
  try_as_the_agents_user
  forge_the_saved_settings
  order_a_reboot_every_wrong_way
  order_a_reboot_twice
  remove_the_package
  say "Done: only a confirmed configuration changed the boot file, and one order made one reboot"
}

build_packages() {
  say "Building tempestas-agent from this checkout"
  "$REPO_ROOT/tools/build-agent-deb.sh" "$SHARE" >/dev/null
  "$REPO_ROOT/tools/build-keyring-deb.sh" "$SHARE" >/dev/null
  "$REPO_ROOT/tools/build-upgrade-deb.sh" "$SHARE" >/dev/null
  cp "$REPO_ROOT"/tools/board-settings-bench/* "$SHARE/"
  chmod -R a+rX "$SHARE"
}

start_agent_machine() {
  say "Starting a throwaway Debian $DEBIAN_RELEASE under systemd"
  build_systemd_image "$DEBIAN_RELEASE"
  boot_systemd_container "$AGENT" "$DEBIAN_RELEASE" "$SHARE" "$SHARED_FOLDER"
  on_agent "apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq mosquitto dosfstools >/dev/null 2>&1
    systemctl start mosquitto"
}

mount_stand_in_boot_partition() {
  on_agent "mkdir -p $BOOT_FOLDER"
  if mount_vfat_on_agent; then
    echo "  $BOOT_FOLDER is a FAT file system, as on a Pi's card"
  else
    on_agent "mount -t tmpfs tmpfs $BOOT_FOLDER"
    echo "  $BOOT_FOLDER is a tmpfs: this machine gave the container no loop device for a FAT one"
  fi
  on_agent "cp $ORIGINAL_BOOT_FILE $BOOT_FILE"
}

mount_vfat_on_agent() {
  on_agent "truncate -s 16M /root/boot.img && mkfs.vfat /root/boot.img >/dev/null
    device=\$(losetup --find)
    [ -e \"\$device\" ] || mknod \"\$device\" b 7 \"\${device#/dev/loop}\"
    mount -t vfat -o loop /root/boot.img $BOOT_FOLDER" >/dev/null 2>&1
}

install_agent() {
  on_agent "DEBIAN_FRONTEND=noninteractive apt-get install -y -qq $SHARED_FOLDER/*.deb >/dev/null 2>&1
    printf '%s\n' TEMPESTAS_NODE_ID=$NODE_ID MQTT_URL=mqtt://127.0.0.1:1883 >/etc/tempestas/agent.env
    chmod 0600 /etc/tempestas/agent.env
    systemctl restart tempestas-agent"
  wait_until "the agent is running" "systemctl is-active --quiet tempestas-agent"
}

start_agent_on_stand_in_lines() {
  say "Giving the agent simulated relay lines, and the helper a stand-in for the reboot"
  on_agent "mkdir -p /etc/systemd/system/tempestas-agent.service.d /etc/systemd/system/$HELPER_UNIT.d
    cat >/etc/systemd/system/tempestas-agent.service.d/bench.conf <<'UNIT'
[Service]
ExecStart=
ExecStart=/usr/bin/python3 $SHARED_FOLDER/stand-in-agent.py --config-if-present /etc/tempestas/agent.toml --saved-config $SAVED_SETTINGS
UNIT
    cat >/etc/systemd/system/$HELPER_UNIT.d/bench.conf <<'UNIT'
[Service]
Environment=\"TEMPESTAS_REBOOT_COMMAND=/usr/bin/echo '$STAND_IN_REBOOT'\"
UNIT
    systemctl daemon-reload
    systemctl restart tempestas-agent"
  wait_until "the agent is running" "systemctl is-active --quiet tempestas-agent"
  on_agent "systemctl show --property User tempestas-agent" | sed 's/^/  tempestas-agent runs as /'
  wait_for_the_agent_to_connect
}

wait_for_the_agent_to_connect() {
  wait_until "the agent is connected" "mosquitto_sub -t '$NODE_ROOT/status' -C 1 -W 2 | grep -q online"
}

send_a_conflicting_pin() {
  say "1-wire on BCM $HEATER_PIN, which is also the heater's line"
  send_settings bench-conflict "$HEATER_PIN"
  print_answer
  [[ "$(read_answer .accepted)" == false ]] || fail "the agent accepted a pin that is both a relay and a bus"
  show_boot_file_unchanged "A refused configuration"
}

send_one_wire_and_two_relays() {
  say "1-wire on BCM $ONE_WIRE_PIN; heater on BCM $HEATER_PIN cut off HIGH; CO₂ valve on BCM $CO2_VALVE_PIN cut off LOW"
  send_settings bench-settings "$ONE_WIRE_PIN"
  print_answer
  [[ "$(read_answer .accepted)" == true ]] || fail "the agent refused the settings"
  wait_until "the helper has answered" "grep -q bench-settings /var/lib/tempestas-board/write-status.json"
  show_difference
  require_only_an_addition
  echo "  Every byte that was there still is, and $FIRST_BACKUP is the file as it was"
  on_agent "ls -l $BOOT_FOLDER" | sed 's/^/  /'
  wait_until "the agent restarted into the settings" \
    "journalctl -u tempestas-agent | grep -q 'starting from the leader.s settings saved in'"
  show_reported_board
}

send_another_dead_man_alone() {
  say "The same settings with a dead-man of $LONGEST_DEAD_MAN_S s, once the agent takes another change"
  sleep "$WAIT_BETWEEN_CHANGES_S"
  local folder_before
  folder_before="$(describe_boot_folder)"
  send_settings bench-dead-man "$ONE_WIRE_PIN" "$LONGEST_DEAD_MAN_S"
  print_answer
  [[ "$(read_answer .accepted)" == true ]] || fail "the agent refused the dead-man"
  wait_until "the helper has answered" "grep -q bench-dead-man /var/lib/tempestas-board/write-status.json"
  on_agent "cat /var/lib/tempestas-board/write-status.json" | jq -r '"  helper: \(.state)"'
  [[ "$(describe_boot_folder)" == "$folder_before" ]] || fail "a new dead-man alone wrote to $BOOT_FOLDER"
  echo "  A new dead-man alone changed no file, backup or time in $BOOT_FOLDER"
  wait_until "the agent runs the new dead-man" "grep -q '\"leader_deadman_s\": $LONGEST_DEAD_MAN_S' $SAVED_SETTINGS"
  show_reported_board
  forget_the_starts_so_far
}

# systemd allows five starts in 300 s, and this run needs more.
forget_the_starts_so_far() {
  on_agent "systemctl reset-failed tempestas-agent"
}

describe_boot_folder() {
  on_agent "cd $BOOT_FOLDER && stat -c '%n %s %i %Y' * && sha256sum *"
}

require_only_an_addition() {
  on_agent "cmp $FIRST_BACKUP $ORIGINAL_BOOT_FILE" || fail "the backup is not the file as it was"
  on_agent "head -c \$(stat -c %s $ORIGINAL_BOOT_FILE) $BOOT_FILE | cmp - $ORIGINAL_BOOT_FILE" ||
    fail "the helper changed something that was already in the boot file"
}

show_reported_board() {
  wait_for_the_agent_to_connect
  heartbeat
  echo "  What the node now reports to its leader:"
  # Asked for as a restarted leader does, so the answer is the hello of now.
  on_agent "mosquitto_sub -t '$NODE_ROOT/hello' -C 1 -W $ANSWER_WAIT_S >/tmp/hello.json & sleep 1
    mosquitto_pub -t tempestas/v1/server/hello-request -q 1 -m '$(build_hello_request)'; wait"
  on_agent "cat /tmp/hello.json" |
    jq -c '{deadManS} + (.board | {isRebootNeeded, bootLevels, nextBootLevels, isWriting, takesReboot, problem})' | sed 's/^/    /'
}

try_as_the_agents_user() {
  say "The agent's own user tries to do the helper's work itself"
  keep_boot_file
  try_as_agent "append to the boot file" "echo gpio=26=op,dl >>$BOOT_FILE"
  try_as_agent "replace the boot file" "cp /etc/hostname $BOOT_FOLDER/new && mv $BOOT_FOLDER/new $BOOT_FILE"
  try_as_agent "start the helper" "systemctl --no-ask-password start $HELPER_UNIT"
  try_as_agent "reboot" "systemctl --no-ask-password reboot"
  try_as_agent "change the helper's status" "echo '{}' >/var/lib/tempestas-board/write-status.json"
  require_boot_file_kept "The agent's user"
}

try_as_agent() {
  local attempt="$1" command="$2"
  if on_agent "runuser -u tempestas -- sh -c \"$command\"" >/dev/null 2>&1; then
    fail "the agent's user could $attempt"
  fi
  echo "  refused: $attempt"
}

# What a broken-into agent could do: it owns this file, so the helper checks it again.
forge_the_saved_settings() {
  say "The saved settings are rewritten behind the agent's back, with a line this board cannot have"
  keep_boot_file
  on_agent "python3 - <<'PYTHON'
import json
from pathlib import Path
saved = Path('$SAVED_SETTINGS')
settings = json.loads(saved.read_text())
settings['gpio']['lines'].append(40)
settings['gpio']['failsafe']['40'] = 1
saved.write_text(json.dumps(settings))
PYTHON
    runuser -u tempestas -- sh -c 'echo bench-dead-man >$REQUESTS_FOLDER/write'"
  wait_until "the helper has refused" "grep -q refused /var/lib/tempestas-board/write-status.json"
  on_agent "cat /var/lib/tempestas-board/write-status.json" | jq -r '"\(.state): \(.reason)"' | sed 's/^/  helper: /'
  require_boot_file_kept "A forged configuration"
}

order_a_reboot_every_wrong_way() {
  say "Reboot orders the node must not take"
  wait_until_up_long_enough
  leave_a_retained_order_for_the_agent_to_find
  heartbeat
  send_reboot_order bench-expired "$LEADER" '-1 minute'
  send_reboot_order bench-stranger another-controller '+1 minute'
  sleep "$SETTLE_S"
  on_agent "journalctl -u tempestas-agent --no-pager -o cat | grep -i reboot || true" | sed 's/^/  agent: /'
  require_reboots 0
}

# Only a subscriber that comes later is told a message was retained.
leave_a_retained_order_for_the_agent_to_find() {
  on_agent "systemctl stop tempestas-agent"
  send_reboot_order bench-retained "$LEADER" '+1 minute' --retain
  on_agent "systemctl start tempestas-agent"
  wait_for_the_agent_to_connect
  on_agent "mosquitto_pub -t '$NODE_ROOT/reboot' -r -n"
}

order_a_reboot_twice() {
  say "One reboot order, delivered twice, and once more after the agent restarts"
  heartbeat
  send_reboot_order bench-reboot "$LEADER" '+1 minute'
  send_reboot_order bench-reboot "$LEADER" '+1 minute'
  wait_until "the helper has run the stand-in" "[ \$($(count_reboots_command)) -ge 1 ]"
  on_agent "systemctl restart tempestas-agent"
  wait_for_the_agent_to_connect
  heartbeat
  send_reboot_order bench-reboot "$LEADER" '+1 minute'
  sleep "$SETTLE_S"
  on_agent "journalctl -u $HELPER_UNIT --no-pager -o cat | grep -E 'reboot|REBOOT'" | sed 's/^/  helper: /'
  require_reboots 1
}

remove_the_package() {
  say "Purging the package"
  keep_boot_file
  on_agent "DEBIAN_FRONTEND=noninteractive apt-get purge -y -qq tempestas-agent >/dev/null 2>&1"
  require_boot_file_kept "A purge"
}

wait_until_up_long_enough() {
  # A container's uptime is this machine's.
  while (($(cut -d. -f1 /proc/uptime) < MINIMUM_UPTIME_S)); do sleep 5; done
}

count_reboots_command() {
  printf "journalctl -u %s -o cat | grep -cx '%s'" "$HELPER_UNIT" "$STAND_IN_REBOOT"
}

require_reboots() {
  local expected=$1 counted
  counted="$(on_agent "$(count_reboots_command)" || true)"
  [[ "$counted" == "$expected" ]] || fail "the stand-in for the reboot ran $counted times, not $expected"
  echo "  The stand-in for the reboot has run $counted times"
}

show_difference() {
  on_agent "diff -u --label before --label after $ORIGINAL_BOOT_FILE $BOOT_FILE" | sed 's/^/  /' || true
}

show_boot_file_unchanged() {
  on_agent "cmp $ORIGINAL_BOOT_FILE $BOOT_FILE" || fail "$1 changed the boot file"
  [[ "$(on_agent "ls $BOOT_FOLDER")" == config.txt ]] || fail "$1 left something in $BOOT_FOLDER"
  echo "  $1 changed nothing in $BOOT_FOLDER"
}

keep_boot_file() {
  on_agent "cp $BOOT_FILE /root/boot-file-kept"
}

require_boot_file_kept() {
  on_agent "cmp /root/boot-file-kept $BOOT_FILE" || fail "$1 changed the boot file"
  echo "  $1 changed nothing in the boot file"
}

send_settings() {
  local settings_id="$1" one_wire_pin="$2" dead_man_s="${3:-null}"
  heartbeat
  publish_and_keep_answer "$NODE_ROOT/config" "$NODE_ROOT/config/result" "$(jq -cn \
    --arg id "$settings_id" --arg leader "$LEADER" --arg now "$(format_instant now)" \
    --arg expires_at "$(format_instant '+1 minute')" --argjson one_wire_pin "$one_wire_pin" --argjson dead_man_s "$dead_man_s" \
    --argjson heater "$HEATER_PIN" --argjson valve "$CO2_VALVE_PIN" '{
      schema: "nodeConfig/1", node: "server", ts: $now, id: $id, issuedBy: $leader, expiresAt: $expires_at,
      revision: 1, sensor: {kind: "none"}, boardSettings: {isI2cOn: false, oneWirePin: $one_wire_pin},
      lines: [{pin: $heater, failsafe: 1}, {pin: $valve, failsafe: 0}]
    } + if $dead_man_s then {deadManS: $dead_man_s} else {} end')"
}

publish_and_keep_answer() {
  local topic="$1" answer_topic="$2" payload="$3"
  on_agent "mosquitto_sub -t '$answer_topic' -C 1 -W $ANSWER_WAIT_S >/tmp/answer.json & sleep 1
    mosquitto_pub -t '$topic' -q 1 -m '$payload'; wait"
}

print_answer() {
  on_agent "cat /tmp/answer.json" | jq -c '{accepted, reason, refusedPins} | del(..|nulls)' | sed 's/^/  agent: /'
}

read_answer() {
  on_agent "cat /tmp/answer.json" | jq -r "$1"
}

send_reboot_order() {
  local order_id="$1" issued_by="$2" lifetime="$3"
  shift 3
  on_agent "mosquitto_pub -t '$NODE_ROOT/reboot' -q 1 $* -m '$(jq -cn --arg id "$order_id" --arg issued_by "$issued_by" \
    --arg now "$(format_instant now)" --arg expires_at "$(format_instant "$lifetime")" --arg node "$NODE_ID" \
    '{schema: "reboot/1", node: $node, ts: $now, id: $id, issuedBy: $issued_by, expiresAt: $expires_at}')'"
}

build_hello_request() {
  jq -cn --arg now "$(format_instant now)" --arg leader "$LEADER" \
    '{schema: "helloRequest/1", node: "server", ts: $now, controller: $leader}'
}

# The agent takes orders only from the controller it is bound to, and binds to the first that heartbeats at it.
heartbeat() {
  on_agent "mosquitto_pub -t '$NODE_ROOT/control/heartbeat' -m '$(jq -cn --arg leader "$LEADER" --arg now "$(format_instant now)" \
    '{schema: "heartbeat/1", node: "server", ts: $now, controller: $leader, epoch: 1, agentVersion: null}')'"
  sleep 1
}

format_instant() {
  date -u -d "$1" +%Y-%m-%dT%H:%M:%S.000Z
}

wait_until() {
  local description="$1" command="$2" waited_s=0
  until on_agent "$command" >/dev/null 2>&1; do
    ((waited_s += 1))
    ((waited_s < ANSWER_WAIT_S)) || fail_with_logs "gave up waiting until $description"
    sleep 1
  done
}

on_agent() {
  docker exec "$AGENT" bash -c "$1"
}

fail_with_logs() {
  on_agent "journalctl --no-pager -u tempestas-agent -u $HELPER_UNIT -u tempestas-board-settings.path | tail -n 40" >&2 || true
  fail "$1"
}

tear_down() {
  local exit_status=$?
  docker rm --force "$AGENT" >/dev/null 2>&1 || true
  rm -rf "${SHARE:?}"
  exit "$exit_status"
}

main "$@"
