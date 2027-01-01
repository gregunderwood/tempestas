#!/usr/bin/env bash
# tools/check-agent-deb.sh <tempestas-agent .deb> <tempestas-archive-keyring .deb> <tempestas-upgrade .deb>
# Installs the package in clean bookworm and trixie containers, checks its user, units and imports,
# starts it bare, takes settings from a stand-in leader and boots from them, asks for a rollback, then
# removes it; then runs the units under systemd on trixie: the real lgpio loads in the agent's sandbox, the
# agent goes through the same settings and an apt order, and the boot file's helper writes the file and
# really reboots the container.

set -euo pipefail

PACKAGE_FILE="$(realpath "$1")"
KEYRING_PACKAGE_FILE="$(realpath "$2")"
UPGRADE_PACKAGE_FILE="$(realpath "$3")"
DEBIAN_RELEASES=(bookworm trixie)

source "$(dirname "$0")/lib/systemd-container.sh"

check_in_container() {
  local debian_release="$1"
  echo "Checking $(basename "$PACKAGE_FILE") on Debian $debian_release" >&2
  docker run --rm --interactive --volume "$PACKAGE_FILE:/tmp/tempestas-agent.deb:ro" \
    --volume "$KEYRING_PACKAGE_FILE:/tmp/tempestas-archive-keyring.deb:ro" \
    --volume "$UPGRADE_PACKAGE_FILE:/tmp/tempestas-upgrade.deb:ro" "debian:$debian_release" \
    bash -euo pipefail -s <<'IN_CONTAINER'
export DEBIAN_FRONTEND=noninteractive
export PYTHONPATH=/usr/lib/tempestas/agent:/usr/lib/tempestas/agent/vendor
SAVED_SETTINGS=/var/lib/tempestas/agent/node-config.json
NODE_ROOT=tempestas/v1/node/bench
LEADER=bench-leader

apt-get update -qq
refusal="$(apt-get install -y /tmp/tempestas-agent.deb 2>&1 || true)"
if ! grep -Eq 'Depends:? tempestas-archive-keyring' <<<"$refusal"; then
  echo "FAILED: the agent was not refused for want of the keyring package it depends on" >&2
  exit 1
fi
apt-get install -y -qq /tmp/tempestas-agent.deb /tmp/tempestas-archive-keyring.deb /tmp/tempestas-upgrade.deb mosquitto mosquitto-clients >/dev/null
getent passwd tempestas >/dev/null
test -f /usr/share/keyrings/tempestas-archive-keyring.gpg
test -f /usr/lib/systemd/system/tempestas-agent.service
test -f /usr/lib/systemd/system/tempestas-agent-update-rollback.service
test -f /usr/lib/systemd/system/tempestas-board-settings.path
test -f /usr/lib/systemd/system/tempestas-board-settings.service
grep -qx i2c-dev /usr/lib/modules-load.d/tempestas-agent.conf
test "$(stat -c '%U %a' /var/lib/tempestas-board)" = "root 755"
test "$(stat -c '%U %a' /var/lib/tempestas-board/requests)" = "tempestas 700"
test ! -e /boot/firmware
test -d /etc/tempestas
test ! -e /etc/tempestas/agent.toml
cd /
python3 -c "
import sys
import paho.mqtt.client, smbus2
from tempestas_agent import agent
from tempestas_agent.version import is_installed_from_a_package, read_agent_version
assert is_installed_from_a_package()
print('  Python', sys.version.split()[0], 'imports the agent, which reports', read_agent_version())
"
python3 -m tempestas_agent --help >/dev/null

fail_with_log() {
  echo "$1" >&2
  cat /tmp/agent.log >&2
  exit 1
}

# As the unit runs it, but in the foreground: these containers have no systemd.
run_agent_as_its_user() {
  local seconds="$1" broker_url="$2"
  shift 2
  local run_status=0
  TEMPESTAS_NODE_ID=bench MQTT_URL="$broker_url" timeout -s INT "$seconds" \
    runuser -u tempestas -- python3 -m tempestas_agent --config-if-present /etc/tempestas/agent.toml \
    --saved-config "$SAVED_SETTINGS" --lock-file /tmp/agent.lock "$@" >/tmp/agent.log 2>&1 || run_status=$?
  echo "$run_status"
}

install -d -o tempestas -g tempestas -m 0750 /var/lib/tempestas/agent

PENDING_RECORD=/var/lib/tempestas/agent/pending.json
UPGRADE_REQUEST=/var/lib/tempestas-upgrade/requests/request
INSTALLED_VERSION="$(dpkg-query --show --showformat='${Version}' tempestas-agent)"
roll_back_as_its_user() {
  runuser -u tempestas -- python3 -m tempestas_agent.roll_back_update
}
roll_back_as_its_user | grep -q "no update is pending" || fail_with_log "roll-back-update acted with nothing pending"
test ! -e "$UPGRADE_REQUEST"
printf '{"command_id": "bench-apt-update", "version": "%s", "previous_release": "1.6.0", "request_id": "bench-apt-update"}' \
  "${INSTALLED_VERSION//\~/-}" | runuser -u tempestas -- tee "$PENDING_RECORD" >/dev/null
roll_back_as_its_user >/dev/null
grep -qx "bench-apt-update-rollback tempestas-agent 1.6.0" "$UPGRADE_REQUEST" || fail_with_log "roll-back-update left no request for 1.6.0"
rm -f "$UPGRADE_REQUEST" "$PENDING_RECORD"
echo "  roll-back-update asks the upgrade unit for the version before one that keeps failing, as its own user"
test "$(run_agent_as_its_user 5 mqtt://127.0.0.1:1)" = 124 || fail_with_log "the bare agent did not keep running"
grep -q "starting bare" /tmp/agent.log
grep -q "sensor=no sensor configured" /tmp/agent.log
grep -q "cannot drive a pin at all" /tmp/agent.log
echo "  With no agent.toml the agent starts bare, with no sensor and no pin"

install -m 0600 /dev/null /etc/tempestas/agent.toml
run_status="$(run_agent_as_its_user 5 mqtt://127.0.0.1:1)"
test "$run_status" = 2 || fail_with_log "an unreadable agent.toml did not stop the agent"
grep -q "refusing to start: cannot read the settings file" /tmp/agent.log
if grep -q "starting bare" /tmp/agent.log; then fail_with_log "an unreadable agent.toml started it bare"; fi
rm /etc/tempestas/agent.toml
echo "  An agent.toml it cannot read stops it rather than starting it bare"

mosquitto >/tmp/mosquitto.log 2>&1 &
broker=$!
sleep 1
mosquitto_sub -t "$NODE_ROOT/hello" -C 1 -W 20 >/tmp/hello.json &
hello_listener=$!
agent_status_file=/tmp/agent-status
(run_agent_as_its_user 30 mqtt://127.0.0.1:1883 --simulated >"$agent_status_file") &
agent_runner=$!
wait "$hello_listener" || fail_with_log "the bare agent sent no hello"
mosquitto_pub -t "$NODE_ROOT/control/heartbeat" -q 0 \
  -m "{\"schema\":\"heartbeat/1\",\"node\":\"server\",\"ts\":\"$(date -u +%FT%TZ)\",\"controller\":\"$LEADER\",\"epoch\":1,\"agentVersion\":null}"
sleep 1
mosquitto_sub -t "$NODE_ROOT/config/result" -C 1 -W 20 >/tmp/config-result.json &
result_listener=$!
sleep 1
mosquitto_pub -t "$NODE_ROOT/config" -q 1 \
  -m "{\"schema\":\"nodeConfig/1\",\"node\":\"server\",\"ts\":\"$(date -u +%FT%TZ)\",\"id\":\"bench-config\",\"issuedBy\":\"$LEADER\",\"expiresAt\":\"$(date -u -d '+1 minute' +%FT%TZ)\",\"revision\":1,\"sensor\":{\"kind\":\"none\"},\"lines\":[{\"pin\":16,\"failsafe\":1},{\"pin\":20,\"failsafe\":0}]}"
wait "$result_listener" || fail_with_log "the agent did not answer the configuration"
wait "$agent_runner"
grep -q '"accepted": true' /tmp/config-result.json || fail_with_log "the configuration was refused: $(cat /tmp/config-result.json)"
test "$(cat "$agent_status_file")" = 75 || fail_with_log "the agent did not restart to apply it"
test "$(stat -c '%U %a' "$SAVED_SETTINGS")" = "tempestas 640"
echo "  It accepts settings from the bound leader, saves them as its own user and restarts"

kill "$broker"
wait "$broker" || true
test "$(run_agent_as_its_user 5 mqtt://127.0.0.1:1 --simulated)" = 124 || fail_with_log "the agent did not start from its saved settings"
grep -q "starting from the leader's settings saved in $SAVED_SETTINGS" /tmp/agent.log
grep -q "gpio=simulated gpio (2 lines)" /tmp/agent.log
echo "  With no broker it starts from the saved settings, claiming their lines"

apt-get remove -y -qq tempestas-agent >/dev/null
test ! -e /usr/lib/tempestas/agent
test -e "$SAVED_SETTINGS"
apt-get purge -y -qq tempestas-agent >/dev/null
test ! -e /var/lib/tempestas/agent
test ! -e /var/lib/tempestas-board
echo "  A remove keeps the saved settings and a purge removes them"
IN_CONTAINER
}

SYSTEMD_RELEASE=trixie
SYSTEMD_IMAGE_VARIANT="$SYSTEMD_RELEASE-raspberry-pi-archive"
SYSTEMD_CONTAINER="tempestas-agent-check-$$"
REBOOT_WAIT_SECONDS=60
# Debian has no lgpio; Raspberry Pi's archive builds the Pi's own version for amd64 too.
RASPBERRY_PI_ARCHIVE=https://archive.raspberrypi.com/debian
RASPBERRY_PI_KEYRING_PACKAGE=pool/main/r/raspberrypi-archive-keyring/raspberrypi-archive-keyring_2025.1+rpt1_all.deb
RASPBERRY_PI_KEYRING_SHA256=2e727149d7acb8cc7f604e66d0049161039c8aa1eaf1175e54f9e69d963d60e4

remove_systemd_container() {
  docker rm --force "$SYSTEMD_CONTAINER" >/dev/null 2>&1 || true
}

build_raspberry_pi_image() {
  build_systemd_image "$SYSTEMD_RELEASE"
  docker build --quiet --tag "tempestas-check-systemd:$SYSTEMD_IMAGE_VARIANT" - >/dev/null <<DOCKERFILE
FROM tempestas-check-systemd:$SYSTEMD_RELEASE
RUN apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq ca-certificates curl >/dev/null
RUN curl -fsSL -o /tmp/raspberrypi-keyring.deb $RASPBERRY_PI_ARCHIVE/$RASPBERRY_PI_KEYRING_PACKAGE && \\
  echo "$RASPBERRY_PI_KEYRING_SHA256  /tmp/raspberrypi-keyring.deb" | sha256sum --check --quiet && \\
  dpkg --install /tmp/raspberrypi-keyring.deb >/dev/null
RUN printf '%s\\n' 'Types: deb' 'URIs: $RASPBERRY_PI_ARCHIVE' 'Suites: $SYSTEMD_RELEASE' 'Components: main' \\
  'Signed-By: /usr/share/keyrings/raspberrypi-archive-keyring.pgp' 'Include: liblgpio1 python3-lgpio' >/etc/apt/sources.list.d/raspberrypi.sources
DOCKERFILE
}

# The unit as systemd runs it: its state directory under ProtectSystem=strict, and its restart into new settings.
check_under_systemd() {
  echo "Checking $(basename "$PACKAGE_FILE") on Debian $SYSTEMD_RELEASE under systemd" >&2
  build_raspberry_pi_image
  trap remove_systemd_container EXIT
  start_systemd_container "$SYSTEMD_CONTAINER" "$SYSTEMD_IMAGE_VARIANT" \
    --volume "$PACKAGE_FILE:/srv/tempestas-agent.deb:ro" \
    --volume "$KEYRING_PACKAGE_FILE:/srv/tempestas-archive-keyring.deb:ro" \
    --volume "$UPGRADE_PACKAGE_FILE:/srv/tempestas-upgrade.deb:ro"
  docker exec --interactive "$SYSTEMD_CONTAINER" bash -euo pipefail -s <<'UNDER_SYSTEMD'
export DEBIAN_FRONTEND=noninteractive
SAVED_SETTINGS=/var/lib/tempestas/agent/node-config.json
NODE_ROOT=tempestas/v1/node/bench
LEADER=bench-leader

fail() {
  echo "FAILED: $1" >&2
  journalctl --unit tempestas-agent --no-pager | tail -n 30 >&2
  exit 1
}
wait_until() {
  local seconds="$1"
  shift
  for _ in $(seq "$seconds"); do
    if "$@"; then return 0; fi
    sleep 1
  done
  return 1
}
is_system_up() {
  case "$(systemctl is-system-running 2>/dev/null)" in running | degraded) return 0 ;; esac
  return 1
}
is_agent_active() { systemctl is-active --quiet tempestas-agent; }
has_restarted_into_saved_settings() {
  journalctl --unit tempestas-agent --no-pager | grep -q "starting from the leader's settings saved in $SAVED_SETTINGS"
}

wait_until 90 is_system_up || fail "systemd did not finish booting"
BOOT_FILE=/boot/firmware/config.txt
mkdir -p /boot/firmware
mount -t tmpfs tmpfs /boot/firmware
printf 'dtparam=audio=on\n' >"$BOOT_FILE"
cp "$BOOT_FILE" /root/config.txt
is_boot_file_untouched() {
  cmp "$BOOT_FILE" /root/config.txt && test "$(ls /boot/firmware)" = config.txt
}
apt-get update -qq
apt-get install -y -qq mosquitto python3-lgpio /srv/tempestas-agent.deb /srv/tempestas-archive-keyring.deb /srv/tempestas-upgrade.deb >/dev/null
# The image's policy-rc.d keeps an install from starting services.
systemctl start mosquitto
# A virtual environment, so a simulated sensor is a setting the agent will take.
printf '%s\n' TEMPESTAS_NODE_ID=bench MQTT_URL=mqtt://127.0.0.1:1883 TEMPESTAS_ENVIRONMENT=bench-trial >/etc/tempestas/agent.env
chmod 0600 /etc/tempestas/agent.env

LGPIO_DROP_IN=/run/systemd/system/tempestas-agent.service.d/load-lgpio.conf
LGPIO_LOADER=/usr/local/lib/load_lgpio.py
# Replaces only what the unit runs, so lgpio meets the packaged sandbox itself. Importing it makes its pipe, with no GPIO chip.
run_lgpio_in_the_agent_unit() {
  cat >"$LGPIO_LOADER" <<'LOAD_LGPIO'
import os
import signal
import sys

import lgpio
from tempestas_agent.runtime import sd_notify

assert sys.flags.safe_path, "python -m would import from the working directory, which the agent writes in"
print("loaded lgpio", lgpio.__file__, "in", os.getcwd(), flush=True)
sd_notify("READY=1")
signal.pause()
LOAD_LGPIO
  mkdir -p "$(dirname "$LGPIO_DROP_IN")"
  printf '%s\n' '[Service]' 'ExecStart=' "ExecStart=/usr/bin/python3 $LGPIO_LOADER" >"$LGPIO_DROP_IN"
  systemctl daemon-reload
}
run_the_agent_in_its_unit_again() {
  systemctl stop tempestas-agent
  rm "$LGPIO_DROP_IN" "$LGPIO_LOADER"
  systemctl daemon-reload
  systemctl reset-failed tempestas-agent
}
RUNTIME_DIRECTORY=/run/tempestas
LEFT_BY_THE_LAST_RUN="$RUNTIME_DIRECTORY/left-by-the-last-run"
run_lgpio_in_the_agent_unit
systemctl restart tempestas-agent || fail "lgpio did not load in the agent's sandbox"
test -p "$RUNTIME_DIRECTORY"/.lgd-nfy* || fail "lgpio made no pipe in the agent's working directory"
touch "$LEFT_BY_THE_LAST_RUN"
systemctl restart tempestas-agent || fail "lgpio did not load in the agent's sandbox after a restart"
test -p "$RUNTIME_DIRECTORY"/.lgd-nfy* || fail "lgpio made no pipe after a restart"
test ! -e "$LEFT_BY_THE_LAST_RUN" || fail "a restart kept what the last run left in $RUNTIME_DIRECTORY"
run_the_agent_in_its_unit_again
echo "  The real lgpio loads in the agent's own sandbox, and again after a restart in a fresh working directory"

mosquitto_sub -t "$NODE_ROOT/hello" -C 1 -W 30 >/tmp/hello.json &
hello_listener=$!
sleep 1
systemctl restart tempestas-agent
wait_until 20 is_agent_active || fail "the bare agent did not start under systemd"
test "$(stat -c '%U %a' /var/lib/tempestas/agent)" = "tempestas 750" || fail "the unit did not make its state directory"
wait "$hello_listener" || fail "the agent under systemd sent no hello"
mosquitto_pub -t "$NODE_ROOT/control/heartbeat" -q 0 \
  -m "{\"schema\":\"heartbeat/1\",\"node\":\"server\",\"ts\":\"$(date -u +%FT%TZ)\",\"controller\":\"$LEADER\",\"epoch\":1,\"agentVersion\":null}"
sleep 1
mosquitto_sub -t "$NODE_ROOT/config/result" -C 1 -W 20 >/tmp/config-result.json &
result_listener=$!
sleep 1
mosquitto_pub -t "$NODE_ROOT/config" -q 1 \
  -m "{\"schema\":\"nodeConfig/1\",\"node\":\"server\",\"ts\":\"$(date -u +%FT%TZ)\",\"id\":\"bench-config\",\"issuedBy\":\"$LEADER\",\"expiresAt\":\"$(date -u -d '+1 minute' +%FT%TZ)\",\"revision\":1,\"sensor\":{\"kind\":\"simulated\"},\"lines\":[]}"
wait "$result_listener" || fail "the agent did not answer the configuration"
grep -q '"accepted": true' /tmp/config-result.json || fail "the configuration was refused: $(cat /tmp/config-result.json)"
wait_until 30 has_restarted_into_saved_settings || fail "systemd did not restart the agent into its saved settings"
wait_until 20 is_agent_active || fail "the agent did not stay up on its saved settings"
test "$(stat -c '%U %a' "$SAVED_SETTINGS")" = "tempestas 640" || fail "the saved settings have the wrong owner or mode"
echo "  Under systemd it saves settings in its state directory and restarts into them"

systemctl show tempestas-agent --property OnFailure | grep -q tempestas-agent-update-rollback.service ||
  fail "the agent's unit does not name its rollback unit"
systemctl start tempestas-agent-update-rollback || fail "the rollback unit failed with nothing to roll back"
journalctl --unit tempestas-agent-update-rollback --no-pager | grep -q "no update is pending" ||
  fail "the rollback unit did not say there was nothing to roll back"
echo "  The rollback unit runs as its own user and does nothing with no update pending"

APT_ORDER_VERSION=1.6.9999
has_upgrade_unit_answered() {
  python3 -c 'import json, sys; status = json.load(open("/var/lib/tempestas-upgrade/status.json")); sys.exit(status["request"] != "bench-apt-update" or status["state"] == "installing")' 2>/dev/null
}
mosquitto_sub -t "$NODE_ROOT/update/status" -C 2 -W 120 >/tmp/update-status.json &
status_listener=$!
sleep 1
mosquitto_pub -t "$NODE_ROOT/control/heartbeat" -q 0 \
  -m "{\"schema\":\"heartbeat/1\",\"node\":\"server\",\"ts\":\"$(date -u +%FT%TZ)\",\"controller\":\"$LEADER\",\"epoch\":1,\"agentVersion\":null}"
sleep 1
mosquitto_pub -t "$NODE_ROOT/update" -q 1 \
  -m "{\"schema\":\"update/1\",\"node\":\"server\",\"ts\":\"$(date -u +%FT%TZ)\",\"id\":\"bench-apt-update\",\"issuedBy\":\"$LEADER\",\"expiresAt\":\"$(date -u -d '+1 minute' +%FT%TZ)\",\"app\":\"agent-linux\",\"version\":\"$APT_ORDER_VERSION\",\"through\":\"apt\"}"
wait "$status_listener" || fail "the agent did not report the apt order twice: $(cat /tmp/update-status.json)"
wait_until 60 has_upgrade_unit_answered || fail "the upgrade unit did not answer the agent's request"
grep -q '"state": "installing"' /tmp/update-status.json || fail "the agent did not report installing: $(cat /tmp/update-status.json)"
grep -q "\"state\": \"failed\", \"reason\": \"the upgrade unit did not install $APT_ORDER_VERSION" /tmp/update-status.json ||
  fail "the agent did not pass on the upgrade unit's answer: $(cat /tmp/update-status.json)"
is_agent_active || fail "the agent did not carry on after the upgrade unit installed nothing"
echo "  An apt order reaches the upgrade unit from the sandboxed agent, which reports what the unit said"

is_boot_file_untouched || fail "installing or running the agent changed the boot file"
systemctl is-active --quiet tempestas-board-settings.path || fail "nothing watches for the agent's board requests"
systemctl is-enabled --quiet tempestas-board-settings.path || fail "a reboot would stop the watch for board requests"
apt-get install -y -qq --reinstall /srv/tempestas-agent.deb >/dev/null
wait_until 20 is_agent_active || fail "the agent did not start after the package was installed again"
is_boot_file_untouched || fail "installing the package again changed the boot file"
systemctl is-active --quiet tempestas-board-settings.path || fail "an upgrade stopped the watch for board requests"
echo "  Installing, upgrading and running the agent leave the boot file alone"

STATUS_FILE=/var/lib/tempestas-board/write-status.json
has_helper_answered() { grep -q "\"request\": \"$1\"" "$STATUS_FILE" 2>/dev/null; }
save_settings_of() {
  printf '{"config_id": "%s", "gpio": {"lines": [5], "failsafe": {"5": 1}}, "board_settings": {"is_i2c_on": true, "one_wire_pin": 17}}' "$1" |
    runuser -u tempestas -- tee "$SAVED_SETTINGS" >/dev/null
}
ask_helper_for() { runuser -u tempestas -- sh -c "echo $2 >/var/lib/tempestas-board/requests/$1"; }

systemctl stop tempestas-agent
save_settings_of bench-board
ask_helper_for write bench-board
wait_until 20 has_helper_answered bench-board || fail "the helper did not answer: $(journalctl -u tempestas-board-settings --no-pager | tail -n 20)"
grep -q '"state": "written"' "$STATUS_FILE" || fail "the helper did not write: $(cat "$STATUS_FILE")"
grep -qx "gpio=5=op,dh" "$BOOT_FILE" || fail "the boot file holds no boot level: $(cat "$BOOT_FILE")"
cp "$BOOT_FILE" /root/config.txt.written
apt-get remove -y -qq tempestas-agent >/dev/null
cmp "$BOOT_FILE" /root/config.txt.written || fail "a remove changed the boot file"
if systemctl is-active --quiet tempestas-board-settings.path; then fail "a remove left the watch for board requests running"; fi
apt-get purge -y -qq tempestas-agent >/dev/null
cmp "$BOOT_FILE" /root/config.txt.written || fail "a purge changed the boot file"
echo "  The helper writes the boot file only when asked, and a remove and a purge leave it as it is"

apt-get install -y -qq /srv/tempestas-agent.deb >/dev/null
ask_helper_for reboot bench-reboot
UNDER_SYSTEMD
  wait_until_container_stops || fail_with_helper_log "the helper's reboot did not restart the container"
  echo "  The sandboxed helper can restart the system it runs on"
}

# A container cannot start again by itself, so a reboot leaves it stopped.
wait_until_container_stops() {
  timeout "$REBOOT_WAIT_SECONDS" docker wait "$SYSTEMD_CONTAINER" >/dev/null
}

fail_with_helper_log() {
  echo "FAILED: $1" >&2
  docker exec "$SYSTEMD_CONTAINER" journalctl --unit tempestas-board-settings.service --no-pager >&2 || true
  exit 1
}

for debian_release in "${DEBIAN_RELEASES[@]}"; do
  check_in_container "$debian_release"
done
check_under_systemd
echo "$(basename "$PACKAGE_FILE") installs, takes settings, boots from them and removes cleanly on ${DEBIAN_RELEASES[*]}" >&2
