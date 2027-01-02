#!/usr/bin/env bash
# tools/check-mirror-deb.sh <tempestas-mirror .deb> <tempestas-archive-keyring .deb>
# Installs the mirror on bookworm under systemd beside a stand-in for GitHub, then proves bookworm and trixie machines with
# no route out install, upgrade and go back with apt from it, refuse a mirror serving a tampered file, and that the
# mirror refuses a release the key did not sign; then serves a bench build, and takes the package through being turned
# off, removed and purged, and proves Sync now starts only the sync, from a request root checks. It also serves the join
# command from the first install, an upgrade and a sync, naming its leader. Releases are signed with a throwaway key.

set -euo pipefail
shopt -s inherit_errexit

HERE="$(cd "$(dirname "$0")/.." && pwd)"
USAGE="Usage: tools/check-mirror-deb.sh <tempestas-mirror .deb> <tempestas-archive-keyring .deb>"
MIRROR_PACKAGE_FILE="$(realpath "${1:?$USAGE}")"
KEYRING_PACKAGE_FILE="$(realpath "${2:?$USAGE}")"
CHECK_NAME="tempestas-mirror-check-$$"
NETWORK="$CHECK_NAME-lan"
MIRROR_CONTAINER="$CHECK_NAME-mirror"
MIRROR_RELEASE=bookworm
MACHINE_RELEASES=(bookworm trixie)
# Not the default, so the check shows the units read /etc/default/tempestas-mirror.
MIRROR_PORT=8643
FAKE_GITHUB_PORT=8700
FAKE_GITHUB_URL="http://127.0.0.1:$FAKE_GITHUB_PORT"
CHECK_FOLDER=/srv/check
MIRROR_STATE=/var/lib/tempestas-mirror
PROBE_PACKAGE=tempestas-agent
MIRROR_UNITS=(tempestas-mirror-sync.timer tempestas-mirror-http.service)
SYNC_REQUEST_STATE=/var/lib/tempestas-mirror-sync
SYNC_REQUEST_FOLDER="$SYNC_REQUEST_STATE/requests"
HUB_USER=tempestas-hub
SYNC_REQUEST_UNIT=tempestas-mirror-sync-request.service
REQUEST_WAIT_SECONDS=20
SERVER_SETTINGS=/etc/tempestas/server.env
SERVER_SECRET=server-database-password

source "$HERE/tools/lib/console.sh"
source "$HERE/tools/lib/systemd-container.sh"
source "$HERE/tools/lib/fake-releases.sh"

fail() {
  echo "FAILED: $1" >&2
  exit 1
}

remove_check_containers() {
  docker ps -aq --filter "name=^$CHECK_NAME-" | xargs -r docker rm -f >/dev/null
  docker network rm "$NETWORK" >/dev/null 2>&1 || true
}

build_probe_package() {
  local output_folder="$1" version="$2" package_root
  package_root="$(mktemp -d)"
  mkdir -p "$package_root/DEBIAN" "$package_root/usr/share/$PROBE_PACKAGE"
  echo "$version" >"$package_root/usr/share/$PROBE_PACKAGE/version"
  cat >"$package_root/DEBIAN/control" <<CONTROL
Package: $PROBE_PACKAGE
Version: $version
Architecture: all
Maintainer: tempestas <packages@tempestas.invalid>
Description: a stand-in agent for the mirror check
 It holds only its own version.
CONTROL
  dpkg-deb --root-owner-group --build "$package_root" "$output_folder/${PROBE_PACKAGE}_${version}_all.deb" >/dev/null
  rm -rf "${package_root:?}"
}

make_release() {
  local tag="$1" version="$2" gnupg_home="$3"
  shift 3
  local release_folder="$WORK/github/$tag"
  mkdir -p "$release_folder"
  build_probe_package "$release_folder" "$version"
  write_signed_index "$release_folder" "$tag" "$gnupg_home" "$@"
  echo "$release_folder"
}

list_releases() {
  list_releases_like_github "$WORK/github" "$FAKE_GITHUB_URL" "$@"
}

in_mirror() {
  docker exec "$MIRROR_CONTAINER" bash -euo pipefail -c "export DEBIAN_FRONTEND=noninteractive; $1"
}

boot_mirror_container() {
  boot_systemd_container "$MIRROR_CONTAINER" "$MIRROR_RELEASE" "$WORK" "$CHECK_FOLDER" ||
    fail "systemd did not finish booting in the mirror container"
}

read_unit_state() {
  local question="$1" unit="$2"
  in_mirror "systemctl is-$question $unit || true"
}

expect_mirror_units() {
  local expected_state="$1" when="$2" question unit
  case "$expected_state" in
    active | inactive) question=active ;;
    *) question=enabled ;;
  esac
  for unit in "${MIRROR_UNITS[@]}"; do
    [ "$(read_unit_state "$question" "$unit")" = "$expected_state" ] ||
      fail "$unit is not $expected_state $when"
  done
}

reinstall_mirror() {
  in_mirror "dpkg --force-confdef --force-confold -i $CHECK_FOLDER/$(basename "$MIRROR_PACKAGE_FILE") >/dev/null"
}

wait_for_port() {
  local port="$1"
  in_mirror "for attempt in \$(seq 50); do (exec 3<>/dev/tcp/127.0.0.1/$port) 2>/dev/null && exit 0; sleep 0.1; done; exit 1" ||
    fail "nothing answered on port $port in the mirror container"
}

start_fake_github() {
  docker exec -d "$MIRROR_CONTAINER" python3 -m http.server --bind 127.0.0.1 --directory "$CHECK_FOLDER/github" "$FAKE_GITHUB_PORT"
  wait_for_port "$FAKE_GITHUB_PORT"
}

sync_mirror() {
  in_mirror "systemctl start tempestas-mirror-sync.service"
}

read_last_refusal() {
  in_mirror "journalctl -u tempestas-mirror-sync --no-pager -o cat | grep REFUSED | tail -n 1"
}

# Over HTTP, as a machine reads it beside the release.
read_served_record() {
  local file_name="$1" field="$2"
  in_mirror "python3 -c \"import json, urllib.request; print(json.load(urllib.request.urlopen('http://127.0.0.1:$MIRROR_PORT/$file_name'))['$field'])\""
}

as_app_user() {
  in_mirror "runuser -u tempestas -- bash -c \"cd $SYNC_REQUEST_FOLDER && $1\""
}

wait_for_request_taken() {
  in_mirror "for attempt in \$(seq $((REQUEST_WAIT_SECONDS * 10))); do [ ! -e $SYNC_REQUEST_FOLDER/request ] && [ ! -L $SYNC_REQUEST_FOLDER/request ] && exit 0; sleep 0.1; done; exit 1" ||
    fail "the mirror's root unit did not take the Sync now request"
}

wait_for_sync_after() {
  local attempted_before="$1" attempt
  for attempt in $(seq "$REQUEST_WAIT_SECONDS"); do
    [ "$(read_served_record sync-status.json attemptedAt)" != "$attempted_before" ] && return 0
    sleep 1
  done
  fail "Sync now did not start a sync"
}

read_last_sync_request_line() {
  in_mirror "sleep 1; journalctl -u $SYNC_REQUEST_UNIT --no-pager -o cat | grep -E '^(REFUSED|Sync now)' | tail -n 1"
}

# Online only long enough to install what it needs, then on the LAN alone, as a machine with no route to GitHub.
start_on_lan_only() {
  local container="$1" debian_release="$2" setup="$3"
  docker run -d --name "$container" --volume "$WORK:$CHECK_FOLDER:ro" "debian:$debian_release" sleep infinity >/dev/null
  docker exec "$container" bash -euo pipefail -c "export DEBIAN_FRONTEND=noninteractive; $setup"
  docker network disconnect bridge "$container"
  docker network connect --alias "${container#"$CHECK_NAME"-}" "$NETWORK" "$container"
}

# Debian's own packages first, from Debian; then on the LAN alone, the settings in place before the units first start.
start_mirror() {
  say "Installing the mirror on $MIRROR_RELEASE under systemd, beside a stand-in for GitHub"
  build_systemd_image "$MIRROR_RELEASE"
  boot_mirror_container
  in_mirror "apt-get update -qq && apt-get install -y -qq python3 gpgv procps >/dev/null"
  docker network disconnect bridge "$MIRROR_CONTAINER"
  docker network connect --alias mirror "$NETWORK" "$MIRROR_CONTAINER"
  start_fake_github
  in_mirror "install -m 0644 $CHECK_FOLDER/mirror-settings /etc/default/tempestas-mirror
    dpkg -i $CHECK_FOLDER/$(basename "$KEYRING_PACKAGE_FILE") >/dev/null"
  reinstall_mirror
  in_mirror "getent passwd tempestas-mirror >/dev/null && test -d $MIRROR_STATE/www"
  expect_mirror_units enabled "after the first install"
  expect_mirror_units active "after the first install"
  in_mirror "! journalctl --no-pager | grep 'Failed to resolve unit specifiers'" ||
    fail "systemd could not read a line of the mirror's units"
  wait_for_port "$MIRROR_PORT"
  echo "  It installs its user and units, and serves on port $MIRROR_PORT from /etc/default/tempestas-mirror"
}

read_served_setting() {
  local setting="$1"
  in_mirror "python3 -c \"import urllib.request; print(urllib.request.urlopen('http://127.0.0.1:$MIRROR_PORT/join').read().decode())\" | sed -n 's/^$setting=//p'"
}

expect_join_command_for() {
  local leader_url="$1" when="$2" leader_host
  leader_host="${leader_url#http://}"
  leader_host="${leader_host%:*}"
  [ "$(in_mirror "python3 -c \"import urllib.request; print(urllib.request.urlopen(urllib.request.Request('http://127.0.0.1:$MIRROR_PORT/join', method='HEAD')).status)\"")" = 200 ] ||
    fail "/join does not answer HEAD $when"
  [ "$(read_served_setting LEADER_URL)" = "$leader_url" ] || fail "/join names $(read_served_setting LEADER_URL) $when, not $leader_url"
  [ "$(read_served_setting MIRROR_URL)" = "http://$leader_host:$MIRROR_PORT" ] || fail "/join does not name this mirror $when"
  [ "$(read_served_setting ARCHIVE_KEY_SHA256)" = "$(sha256sum "$WORK/keyring.gpg" | cut -d ' ' -f 1)" ] ||
    fail "/join does not name the key this mirror trusts $when"
}

name_leader() {
  in_mirror "mkdir -p /etc/tempestas && install -m 0600 /dev/null $SERVER_SETTINGS
    printf 'CONTROLLER_ROLE=leader\nPORT=7100\nTEMPESTAS_LAN_HOST_NAME=attic.local\nDATABASE_PASSWORD=$SERVER_SECRET\n' >$SERVER_SETTINGS"
}

check_join_command() {
  local default_leader_url
  say "Serving the join command, which names this leader"
  default_leader_url="http://$(in_mirror "uname -n").local:7000"
  expect_join_command_for "$default_leader_url" "after the first install"
  echo "  From the first install, before any sync, /join answers HEAD and names $default_leader_url"

  in_mirror "rm $MIRROR_STATE/www/join $MIRROR_STATE/www/tempestas-archive-keyring.gpg"
  reinstall_mirror
  wait_for_port "$MIRROR_PORT"
  expect_join_command_for "$default_leader_url" "after an upgrade"
  echo "  An upgrade writes it for a mirror that never served it"

  name_leader
  sync_mirror
  expect_join_command_for http://attic.local:7100 "after a sync"
  ! in_mirror "grep -rqF $SERVER_SECRET $MIRROR_STATE /proc/\$(systemctl show --value --property MainPID tempestas-mirror-http.service)/environ" ||
    fail "the mirror was handed the server's settings"
  echo "  A sync follows the leader to TEMPESTAS_LAN_HOST_NAME and its PORT, and hands the mirror nothing else from server.env"
  in_mirror "rm -r /etc/tempestas"
}

start_machine() {
  local debian_release="$1" container="$CHECK_NAME-$1"
  start_on_lan_only "$container" "$debian_release" "rm -f /etc/apt/sources.list.d/* /etc/apt/sources.list
    install -m 0644 $CHECK_FOLDER/keyring.gpg /usr/share/keyrings/tempestas-archive-keyring.gpg
    install -m 0644 $CHECK_FOLDER/tempestas.sources /etc/apt/sources.list.d/tempestas.sources"
  if docker exec "$container" timeout 5 bash -c 'exec 3<>/dev/tcp/github.com/443' 2>/dev/null; then
    fail "the $debian_release machine can reach GitHub"
  fi
}

on_machine() {
  docker exec "$CHECK_NAME-$1" bash -euo pipefail -c "export DEBIAN_FRONTEND=noninteractive; $2"
}

read_installed_version() {
  on_machine "$1" "dpkg-query -W -f '\${Version}' $PROBE_PACKAGE"
}

expect_installed() {
  local debian_release="$1" version="$2" installed
  installed="$(read_installed_version "$debian_release")"
  [ "$installed" = "$version" ] || fail "$debian_release has $PROBE_PACKAGE $installed, not $version"
}

expect_apt_refuses() {
  local debian_release="$1" command="$2" tampering="$3" refusal
  if refusal="$(on_machine "$debian_release" "$command" 2>&1)"; then
    fail "$debian_release took a mirror serving $tampering"
  fi
  echo "    $debian_release refused it: $(grep -m 1 -E '^(E|W):' <<<"$refusal" | cut -c 1-140)"
}

check_install_upgrade_and_going_back() {
  local debian_release
  say "Installing, upgrading and going back with apt, with no route to GitHub"
  for debian_release in "${MACHINE_RELEASES[@]}"; do
    start_machine "$debian_release"
  done
  sync_mirror
  for debian_release in "${MACHINE_RELEASES[@]}"; do
    on_machine "$debian_release" "apt-get update -qq && apt-get install -y -qq $PROBE_PACKAGE >/dev/null"
    expect_installed "$debian_release" 9.0.0
  done
  echo "  Both machines install 9.0.0 from the mirror and cannot reach GitHub"

  list_releases v9.0.1 v9.0.0
  sync_mirror
  for debian_release in "${MACHINE_RELEASES[@]}"; do
    on_machine "$debian_release" "apt-get update -qq && apt-get upgrade -y -qq >/dev/null"
    expect_installed "$debian_release" 9.0.1
  done
  echo "  Both upgrade to 9.0.1 with apt-get upgrade"
  [ "$(read_served_record sync-status.json outcome)" = synced ] || fail "the sync record does not say the mirror synced"
  [ "$(read_served_record release-notes.json tag)" = v9.0.1 ] || fail "the mirror does not serve v9.0.1's release notes"
  LAST_GOOD_SYNC="$(read_served_record sync-status.json lastSyncedAt)"
  echo "  It serves sync-status.json, synced at $LAST_GOOD_SYNC, and v9.0.1's release-notes.json beside the release"

  in_mirror "pkill -f 'http.server --bind 127.0.0.1'"
  for debian_release in "${MACHINE_RELEASES[@]}"; do
    on_machine "$debian_release" "apt-get install -y -qq --allow-downgrades $PROBE_PACKAGE=9.0.0 >/dev/null"
    expect_installed "$debian_release" 9.0.0
    on_machine "$debian_release" "apt-get upgrade -y -qq >/dev/null"
  done
  echo "  With GitHub gone, both go back to 9.0.0 and up again, from what the mirror kept"
}

find_served_release() {
  echo "$MIRROR_STATE/www/release"
}

restore_served_files() {
  in_mirror "cp -a /tmp/served-original/. $(find_served_release)/ && rm -rf /tmp/served-original"
}

check_tampered_mirror_is_refused() {
  local release
  say "Refusing a mirror that serves a tampered file"
  in_mirror "cp -a $(find_served_release)/. /tmp/served-original/
    sed -i '0,/^Version: 9.0.1/s//Version: 9.0.2/' $(find_served_release)/Packages"
  for release in "${MACHINE_RELEASES[@]}"; do
    expect_apt_refuses "$release" "rm -rf /var/lib/apt/lists/* && apt-get update -qq" "a changed Packages"
  done
  restore_served_files

  in_mirror "cp -a $(find_served_release)/. /tmp/served-original/
    rm $(find_served_release)/InRelease && cp $CHECK_FOLDER/InRelease-other-key $(find_served_release)/InRelease"
  for release in "${MACHINE_RELEASES[@]}"; do
    expect_apt_refuses "$release" "apt-get update -qq" "an InRelease signed by another key"
  done
  restore_served_files

  in_mirror "cp -a $(find_served_release)/. /tmp/served-original/
    package=\$(find $(find_served_release)/pool -name '*_9.0.0_all.deb')
    cp \$package /tmp/changed.deb && rm \$package
    python3 -c 'import sys; path = sys.argv[1]; changed = bytearray(open(path, \"rb\").read()); changed[-1] ^= 1; open(path, \"wb\").write(changed)' /tmp/changed.deb
    install -m 0644 -o tempestas-mirror -g tempestas-mirror /tmp/changed.deb \$package"
  for release in "${MACHINE_RELEASES[@]}"; do
    on_machine "$release" "apt-get update -qq && apt-get clean"
    expect_apt_refuses "$release" "apt-get install -y -qq --allow-downgrades $PROBE_PACKAGE=9.0.0" "a changed package"
    expect_installed "$release" 9.0.1
  done
  restore_served_files
}

check_mirror_refuses_unsigned_release() {
  local refusal
  say "Refusing a release the key did not sign, and serving the last good one"
  make_release v9.0.2 9.0.2 "$KEYS/other" >/dev/null
  list_releases v9.0.2 v9.0.1 v9.0.0
  start_fake_github
  if sync_mirror 2>/dev/null; then
    fail "the mirror served a release signed by another key"
  fi
  refusal="$(read_last_refusal)"
  [[ "$refusal" == "REFUSED: InRelease is not signed by the release key"* ]] || fail "the mirror refused it for another reason: $refusal"
  in_mirror "grep -q 'Version: 9.0.1' $(find_served_release)/Packages && ! grep -q 'Version: 9.0.2' $(find_served_release)/Packages"
  echo "  REFUSED: InRelease is not signed by the release key; it still serves v9.0.1"
  [ "$(read_served_record sync-status.json outcome)" = refused ] || fail "the sync record does not say the release was refused"
  [ "$(read_served_record sync-status.json lastSyncedAt)" = "$LAST_GOOD_SYNC" ] ||
    fail "the sync record lost when the mirror last synced"
  [ "$(read_served_record release-notes.json tag)" = v9.0.1 ] || fail "the release notes are no longer those of v9.0.1"
  echo "  Its sync-status.json says refused and keeps when it last synced, $LAST_GOOD_SYNC; release-notes.json is still v9.0.1's"
}

leave_and_expect_refusal() {
  local description="$1" leave_command="$2" expected_refusal="$3" attempted_before refusal_line
  attempted_before="$(read_served_record sync-status.json attemptedAt)"
  as_app_user "$leave_command"
  wait_for_request_taken
  refusal_line="$(read_last_sync_request_line)"
  [[ "$refusal_line" == "REFUSED: $expected_refusal"* ]] || fail "$description was not refused as expected: $refusal_line"
  sleep 1
  [ "$(read_served_record sync-status.json attemptedAt)" = "$attempted_before" ] || fail "$description started a sync"
  echo "    $description: $refusal_line"
}

check_sync_now() {
  local attempted_before
  say "Sync now: a request the tempestas user leaves, which root takes and which starts only the sync"
  [ "$(in_mirror "stat -c '%a %U' $SYNC_REQUEST_STATE")" = "755 root" ] || fail "$SYNC_REQUEST_STATE is not root's"
  [ "$(in_mirror "stat -c '%a %U' $SYNC_REQUEST_FOLDER")" = "700 tempestas" ] || fail "$SYNC_REQUEST_FOLDER is not the tempestas user's alone"
  [ "$(read_unit_state enabled tempestas-mirror-sync-request.path)" = enabled ] || fail "the Sync now watcher is not on with the mirror"
  local action
  for action in "start tempestas-mirror-sync.service" "stop tempestas-mirror-http.service" "restart tempestas-mirror-http.service" "start tempestas-mirror-sync-request.service"; do
    ! in_mirror "runuser -u tempestas -- systemctl $action >/dev/null 2>&1" || fail "the tempestas user could $action"
  done
  echo "  The tempestas user cannot start, stop or restart any of the mirror's units itself"

  attempted_before="$(read_served_record sync-status.json attemptedAt)"
  sleep 1
  as_app_user "printf 'sync-now-1\\n' >.request-partial && mv .request-partial request"
  wait_for_request_taken
  wait_for_sync_after "$attempted_before"
  [[ "$(read_last_sync_request_line)" == "Sync now sync-now-1: started tempestas-mirror-sync.service." ]] ||
    fail "root did not say it started the sync"
  echo "  A request of one id starts tempestas-mirror-sync at once: $(read_served_record sync-status.json message | head -n 1)"

  echo "  Root refuses, starting nothing, a request that is:"
  in_mirror "echo kept >/tmp/link-target && chmod 0644 /tmp/link-target"
  leave_and_expect_refusal "a link to another file" "ln -s /tmp/link-target request" "The request is not a plain file."
  [ "$(in_mirror "cat /tmp/link-target")" = kept ] || fail "root wrote through a linked request"
  leave_and_expect_refusal "a second name of the tempestas user's file" "echo sync-now-2 >held && ln held request" "The request is not a plain file."
  leave_and_expect_refusal "a folder" "mkdir request" "The request is not a plain file."
  leave_and_expect_refusal "too long" "head -c 300 /dev/zero | tr '\\\\0' a >request" "The request is longer than"
  leave_and_expect_refusal "two lines" "printf 'sync-now-3\\nsync-now-4\\n' >request" "The request is not one line."
  leave_and_expect_refusal "not printable" "printf 'sync\\001now\\n' >request" "The request holds characters other than printable text."
  leave_and_expect_refusal "not an id" "printf '../etc\\n' >request" "The request is not one request id"
  as_app_user "rm -f held"

  in_mirror "systemctl disable --now tempestas-mirror-sync.timer 2>/dev/null"
  leave_and_expect_refusal "left on a mirror turned off by hand" "echo sync-now-5 >request" "The mirror is turned off"
  in_mirror "systemctl enable --now tempestas-mirror-sync.timer 2>/dev/null"
}

check_bench_builds() {
  say "Serving a branch build to a bench machine"
  if in_mirror "tempestas-mirror add-bench-builds $CHECK_FOLDER/bench/${PROBE_PACKAGE}_9.0.2~dev_all.deb" 2>/dev/null; then
    fail "root added a bench build to the folder the HTTP server owns"
  fi
  in_mirror "runuser -u tempestas-mirror -- tempestas-mirror add-bench-builds $CHECK_FOLDER/bench/${PROBE_PACKAGE}_9.0.2~dev_all.deb >/dev/null"
  on_machine trixie "install -m 0644 $CHECK_FOLDER/tempestas-bench.sources /etc/apt/sources.list.d/
    apt-get update -qq && apt-get install -y -qq $PROBE_PACKAGE=9.0.2~dev >/dev/null"
  expect_installed trixie 9.0.2~dev
  echo "  Refused as root; as the mirror's user, a bench machine with the bench source installs 9.0.2~dev"
}

require_sync_now_watcher() {
  local when="$1"
  [ "$(read_unit_state enabled tempestas-mirror-sync-request.path)" = enabled ] && in_mirror "test -d $SYNC_REQUEST_FOLDER" ||
    fail "the mirror has no Sync now watcher and folder $when"
}

expect_sync_now_after_turning_back_on() {
  local request_id="$1" attempted_before
  in_mirror "systemctl enable --now ${MIRROR_UNITS[*]} 2>/dev/null"
  wait_for_port "$MIRROR_PORT"
  attempted_before="$(read_served_record sync-status.json attemptedAt)"
  sleep 1
  as_app_user "echo $request_id >request"
  wait_for_request_taken
  wait_for_sync_after "$attempted_before"
  [[ "$(read_last_sync_request_line)" == "Sync now $request_id: started tempestas-mirror-sync.service." ]] ||
    fail "a mirror turned back on did not take Sync now"
}

check_turning_off_removing_and_purging() {
  say "Turning the mirror off, removing it and purging it"
  in_mirror "systemctl disable --now ${MIRROR_UNITS[*]} 2>/dev/null"
  reinstall_mirror
  expect_mirror_units disabled "after reinstalling over a mirror turned off by hand"
  expect_mirror_units inactive "after reinstalling over a mirror turned off by hand"
  echo "  Reinstalled over a mirror turned off by hand, it stays off"
  require_sync_now_watcher "after reinstalling over a mirror turned off by hand"
  as_app_user "echo sync-now-6 >request"
  wait_for_request_taken
  [[ "$(read_last_sync_request_line)" == "REFUSED: The mirror is turned off"* ]] ||
    fail "a mirror turned off by hand and reinstalled took a Sync now"
  echo "  It keeps the Sync now watcher and its folder, and root refuses a request, which the server refuses before it is left"
  expect_sync_now_after_turning_back_on sync-now-7
  echo "  Turned back on with systemctl alone, it takes Sync now at once, with no reinstall"

  in_mirror "systemctl disable --now tempestas-mirror-sync-request.path 2>/dev/null"
  reinstall_mirror
  [ "$(read_unit_state enabled tempestas-mirror-sync-request.path)" = disabled ] ||
    fail "a reinstall turned on a Sync now watcher turned off by hand"
  in_mirror "systemctl enable --now tempestas-mirror-sync-request.path 2>/dev/null"
  echo "  A Sync now watcher turned off by hand stays off through a reinstall"

  in_mirror "systemctl disable --now ${MIRROR_UNITS[*]} tempestas-mirror-sync-request.path 2>/dev/null && rm -r $SYNC_REQUEST_FOLDER"
  reinstall_mirror
  expect_mirror_units disabled "after reinstalling over a mirror turned off before the watcher came"
  require_sync_now_watcher "after reinstalling over a mirror turned off before the watcher came"
  expect_sync_now_after_turning_back_on sync-now-8
  echo "  Turned off before the watcher came, it gets the watcher and its folder and stays off; turned back on, it takes Sync now"

  in_mirror "systemctl enable --now ${MIRROR_UNITS[*]} 2>/dev/null && dpkg -r tempestas-mirror >/dev/null"
  expect_mirror_units inactive "after removing it"
  in_mirror "test -L $MIRROR_STATE/www/release" || fail "removing it deleted what it served"
  reinstall_mirror
  expect_mirror_units active "after installing it again"
  require_sync_now_watcher "after installing it again"
  echo "  Removed, it stops and keeps what it served; installed again, it serves again"

  in_mirror "dpkg -P tempestas-mirror >/dev/null"
  in_mirror "! test -e $MIRROR_STATE && ! test -e /etc/default/tempestas-mirror &&
    ! test -e /etc/systemd/system/multi-user.target.wants/tempestas-mirror-http.service &&
    ! test -e /etc/systemd/system/timers.target.wants/tempestas-mirror-sync.timer &&
    ! test -e $SYNC_REQUEST_STATE && ! test -e /etc/systemd/system/paths.target.wants/tempestas-mirror-sync-request.path" ||
    fail "purging it left its state, settings or units behind"
  in_mirror "useradd --system --user-group --no-create-home --shell /usr/sbin/nologin $HUB_USER
    dpkg -i $CHECK_FOLDER/$(basename "$MIRROR_PACKAGE_FILE") >/dev/null"
  expect_mirror_units enabled "after installing it again over a purge"
  echo "  Purged, it leaves nothing behind; installed fresh, it is on again"
}

check_sync_now_from_a_hub() {
  say "A mirror installed beside a hub, whose user can leave a Sync now too"
  [ "$(in_mirror "stat -c '%a %U %G' $SYNC_REQUEST_FOLDER")" = "1770 tempestas $HUB_USER" ] ||
    fail "$SYNC_REQUEST_FOLDER is not the tempestas user's and the hub's alone"
  in_mirror "runuser -u $HUB_USER -- bash -c 'cd $SYNC_REQUEST_FOLDER && echo sync-now-9 >hub-partial && mv hub-partial request'"
  wait_for_request_taken
  [[ "$(read_last_sync_request_line)" == "Sync now sync-now-9: started tempestas-mirror-sync.service." ]] ||
    fail "root did not take the hub's Sync now"
  echo "  Root took it and started the sync"
}

# Keys apart from the shared folder, which the containers read and gpg would call unsafe.
WORK="$(mktemp -d)"
KEYS="$(mktemp -d)"
trap 'remove_check_containers; rm -rf "${WORK:?}" "${KEYS:?}"' EXIT
cp "$MIRROR_PACKAGE_FILE" "$KEYRING_PACKAGE_FILE" "$WORK/"
make_signing_key "$KEYS/release" "check release <release@tempestas.invalid>"
make_signing_key "$KEYS/other" "someone else <other@tempestas.invalid>"
GNUPGHOME="$KEYS/release" gpg --batch --yes --output "$WORK/keyring.gpg" --export
"$HERE/tools/write-mirror-source.sh" "http://mirror:$MIRROR_PORT" >"$WORK/tempestas.sources"
cat >"$WORK/mirror-settings" <<SETTINGS
TEMPESTAS_MIRROR_PORT=$MIRROR_PORT
TEMPESTAS_MIRROR_PRERELEASES=no
TEMPESTAS_MIRROR_KEYRING=$CHECK_FOLDER/keyring.gpg
TEMPESTAS_MIRROR_RELEASES_URL=$FAKE_GITHUB_URL/releases.json
TEMPESTAS_MIRROR_DOWNLOADS_URL=$FAKE_GITHUB_URL/
SETTINGS
"$HERE/tools/write-mirror-source.sh" "http://mirror:$MIRROR_PORT" --bench >"$WORK/tempestas-bench.sources"
FIRST_RELEASE="$(make_release v9.0.0 9.0.0 "$KEYS/release")"
SECOND_RELEASE="$(make_release v9.0.1 9.0.1 "$KEYS/release" "$FIRST_RELEASE")"
gpgv --keyring "$WORK/keyring.gpg" --output "$KEYS/release-text" "$SECOND_RELEASE/InRelease" 2>/dev/null
GNUPGHOME="$KEYS/other" gpg --batch --yes --clearsign --output "$WORK/InRelease-other-key" "$KEYS/release-text"
list_releases v9.0.0
mkdir -p "$WORK/bench"
build_probe_package "$WORK/bench" 9.0.2~dev
chmod -R a+rX "$WORK"

docker network create --internal "$NETWORK" >/dev/null
start_mirror
check_join_command
check_install_upgrade_and_going_back
check_tampered_mirror_is_refused
check_mirror_refuses_unsigned_release
check_sync_now
check_bench_builds
check_turning_off_removing_and_purging
check_sync_now_from_a_hub
echo "$(basename "$MIRROR_PACKAGE_FILE") mirrors signed releases to machines with no route to GitHub, and every tampering is refused"
