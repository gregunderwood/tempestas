#!/usr/bin/env bash
# tools/check-upgrade-deb.sh <tempestas-upgrade .deb> <tempestas-archive-keyring .deb>
# On bookworm and trixie under systemd, with no route out but a signed apt repository on the machine itself, proves that a
# request the tempestas user writes upgrades, goes back and upgrades the unit itself; that a release request moves every
# installed package to one release in one run; that a malformed request, a server going back, an older or unknown
# release and a tampered repository install nothing; that the tempestas user can do nothing else as root; that a hub's user
# can ask for a release and nothing else; and that the package can be removed and purged. The repository is signed with a throwaway key.

set -euo pipefail
shopt -s inherit_errexit

HERE="$(cd "$(dirname "$0")/.." && pwd)"
USAGE="Usage: tools/check-upgrade-deb.sh <tempestas-upgrade .deb> <tempestas-archive-keyring .deb>"
UPGRADE_PACKAGE_FILE="$(realpath "${1:?$USAGE}")"
KEYRING_PACKAGE_FILE="$(realpath "${2:?$USAGE}")"
CHECK_NAME="tempestas-upgrade-check-$$"
MACHINE_RELEASES=(bookworm trixie)
CHECK_FOLDER=/srv/check
SERVED_FOLDER=/srv/served
REPOSITORY_PORT=8644
STATE_FOLDER=/var/lib/tempestas-upgrade
REQUESTS_FOLDER="$STATE_FOLDER/requests"
STATUS_FILE="$STATE_FOLDER/status.json"
PATH_UNIT=tempestas-upgrade.path
SERVICE_UNIT=tempestas-upgrade.service
UPGRADE_WAIT_SECONDS=180
INSTALL_HOLD_FILE=/run/hold-stand-in-install
INSTALL_HOLD_LIMIT_SECONDS=60
STAND_IN_PACKAGES=(tempestas-agent tempestas-server tempestas-mirror tempestas-hub)
REUSED_STAND_IN_PACKAGE=tempestas-network-watchdog
FAILING_RELEASE_PACKAGE=tempestas-hub
DEPENDING_RELEASE_PACKAGE=tempestas-hub
NEW_DEPENDENCY_PACKAGE=tempestas-mirror
SPARE_RELEASE_PACKAGE=tempestas-network-watchdog
HUB_USER=tempestas-hub

source "$HERE/tools/lib/console.sh"
source "$HERE/tools/lib/release-files.sh"
source "$HERE/tools/lib/systemd-container.sh"
RELEASE_PACKAGES=(tempestas-server "$KEYRING_PACKAGE_NAME" "$UPGRADE_PACKAGE_NAME" "$REUSED_STAND_IN_PACKAGE" tempestas-mirror
  tempestas-hub tempestas-agent)

fail() {
  echo "FAILED: $1" >&2
  exit 1
}

fail_with_unit_states() {
  on_machine "systemctl status --no-pager --lines=5 $PATH_UNIT $SERVICE_UNIT || true" >&2
  fail "$1"
}

remove_check_containers() {
  docker ps -aq --filter "name=^$CHECK_NAME-" | xargs -r docker rm -f >/dev/null
}

build_stand_in_package() {
  local output_folder="$1" package="$2" version="$3" depends="${4:-}" package_root
  package_root="$(mktemp -d)"
  mkdir -p "$package_root/DEBIAN" "$package_root/usr/share/$package" "$package_root/etc"
  echo "$version" >"$package_root/usr/share/$package/version"
  echo "# settings" >"$package_root/etc/$package.conf"
  echo "/etc/$package.conf" >"$package_root/DEBIAN/conffiles"
  cat >"$package_root/DEBIAN/control" <<CONTROL
Package: $package
Version: $version
Architecture: all
Maintainer: tempestas <packages@tempestas.invalid>
${depends:+Depends: $depends
}Description: a stand-in for the upgrade check
 It holds only its own version.
CONTROL
  dpkg-deb --root-owner-group --build "$package_root" "$output_folder/${package}_${version}_all.deb" >/dev/null
  rm -rf "${package_root:?}"
}

build_failing_stand_in_package() {
  local output_folder="$1" package="$2" version="$3" package_root
  package_root="$(mktemp -d)"
  mkdir -p "$package_root/DEBIAN"
  cat >"$package_root/DEBIAN/control" <<CONTROL
Package: $package
Version: $version
Architecture: all
Maintainer: tempestas <packages@tempestas.invalid>
Description: a stand-in whose install fails
 Its postinst exits 1.
CONTROL
  printf '#!/bin/sh\nexit 1\n' >"$package_root/DEBIAN/postinst"
  chmod 0755 "$package_root/DEBIAN/postinst"
  dpkg-deb --root-owner-group --build "$package_root" "$output_folder/${package}_${version}_all.deb" >/dev/null
  rm -rf "${package_root:?}"
}

# Its install waits while the hold file is on the machine, so a run can be kept open for as long as a check needs it.
make_install_holdable() {
  local package_file="$1" package_root
  package_root="$(mktemp -d)"
  dpkg-deb --raw-extract "$package_file" "$package_root"
  cat >"$package_root/DEBIAN/preinst" <<PREINST
#!/bin/sh
for attempt in \$(seq $((INSTALL_HOLD_LIMIT_SECONDS * 10))); do
  test -e $INSTALL_HOLD_FILE || exit 0
  sleep 0.1
done
PREINST
  chmod 0755 "$package_root/DEBIAN/preinst"
  dpkg-deb --root-owner-group --build "$package_root" "$package_file" >/dev/null
  rm -rf "${package_root:?}"
}

# The package under test, relabelled one version up, so the unit can be seen upgrading itself.
build_next_upgrade_package() {
  local output_folder="$1" package_root
  package_root="$(mktemp -d)"
  dpkg-deb --raw-extract "$UPGRADE_PACKAGE_FILE" "$package_root"
  sed -i "s/^Version: .*/Version: $NEXT_UPGRADE_VERSION/" "$package_root/DEBIAN/control"
  dpkg-deb --root-owner-group --build "$package_root" \
    "$output_folder/${UPGRADE_PACKAGE_NAME}_${NEXT_UPGRADE_VERSION}_all.deb" >/dev/null
  rm -rf "${package_root:?}"
}

make_signing_key() {
  local gnupg_home="$1" user_id="$2"
  mkdir -m 0700 -p "$gnupg_home"
  GNUPGHOME="$gnupg_home" gpg --batch --quiet --passphrase '' --quick-generate-key "$user_id" ed25519 sign never
}

# As releases carry them: every package each time, with one left unchanged from the release before; the second
# release's hub needs the mirror, of which the newest release has a later version; the newest release's hub fails its
# install.
build_release_folders() {
  local first="$1" second="$2" third="$3" package
  mkdir -p "$first" "$second" "$third"
  for package in "${STAND_IN_PACKAGES[@]}"; do
    build_stand_in_package "$first" "$package" 9.0.0
    [ "$package" = "$DEPENDING_RELEASE_PACKAGE" ] || build_stand_in_package "$second" "$package" 9.0.1
  done
  make_install_holdable "$first/tempestas-agent_9.0.0_all.deb"
  build_stand_in_package "$second" "$DEPENDING_RELEASE_PACKAGE" 9.0.1 "$NEW_DEPENDENCY_PACKAGE"
  build_stand_in_package "$first" "$REUSED_STAND_IN_PACKAGE" 9.0.0
  cp "$UPGRADE_PACKAGE_FILE" "$KEYRING_PACKAGE_FILE" "$first/"
  cp "$first/${REUSED_STAND_IN_PACKAGE}_9.0.0_all.deb" "$KEYRING_PACKAGE_FILE" "$second/"
  build_next_upgrade_package "$second"
  cp "$second"/*.deb "$third/"
  rm "$third/${FAILING_RELEASE_PACKAGE}_9.0.1_all.deb"
  build_failing_stand_in_package "$third" "$FAILING_RELEASE_PACKAGE" 9.0.2
  rm "$third/${NEW_DEPENDENCY_PACKAGE}_9.0.1_all.deb"
  build_stand_in_package "$third" "$NEW_DEPENDENCY_PACKAGE" 9.0.2
}

# As a mirror serves a release: the newest index, signed, over its own packages and the earlier releases'.
make_repository() {
  local first="$WORK/releases/v9.0.0" second="$WORK/releases/v9.0.1" third="$WORK/releases/v9.0.2"
  build_release_folders "$first" "$second" "$third"
  "$HERE/tools/mirror-tool.sh" write-index "$third" v9.0.2 "$first" "$second" >/dev/null
  mkdir -p "$WORK/served/pool"
  cp -r "$first" "$second" "$third" "$WORK/served/pool/"
  rm "$WORK/served/pool/v9.0.2/$PACKAGES_INDEX_FILE" "$WORK/served/pool/v9.0.2/$UNSIGNED_RELEASE_FILE"
  cp "$third/$PACKAGES_INDEX_FILE" "$WORK/served/"
  GNUPGHOME="$KEYS/release" gpg --batch --yes --clearsign \
    --output "$WORK/served/$SIGNED_RELEASE_FILE" "$third/$UNSIGNED_RELEASE_FILE"
  GNUPGHOME="$KEYS/other" gpg --batch --yes --clearsign \
    --output "$WORK/InRelease-other-key" "$third/$UNSIGNED_RELEASE_FILE"
  GNUPGHOME="$KEYS/release" gpg --batch --yes --output "$WORK/keyring.gpg" --export
  cat >"$WORK/tempestas.sources" <<SOURCE
Types: deb
URIs: http://127.0.0.1:$REPOSITORY_PORT/
Suites: ./
Signed-By: $CHECK_FOLDER/keyring.gpg
SOURCE
}

on_machine() {
  docker exec "$MACHINE" bash -euo pipefail -c "export DEBIAN_FRONTEND=noninteractive; $1"
}

as_app_user() {
  docker exec --user tempestas "$MACHINE" bash -euo pipefail -c "$1" "${@:2}"
}

as_hub_user() {
  docker exec --user "$HUB_USER" "$MACHINE" bash -euo pipefail -c "$1" "${@:2}"
}

read_installed_version() {
  on_machine "dpkg-query -W -f '\${Version}' $1 2>/dev/null || true"
}

expect_installed() {
  local package="$1" version="$2" installed
  installed="$(read_installed_version "$package")"
  [ "$installed" = "$version" ] || fail "$MACHINE_RELEASE has $package ${installed:-not installed}, not $version"
}

read_status_field() {
  on_machine "python3 -c 'import json, sys; print(json.load(open(sys.argv[1]))[sys.argv[2]])' $STATUS_FILE $1"
}

wait_for_upgrade_to_finish() {
  on_machine "for attempt in \$(seq $((UPGRADE_WAIT_SECONDS * 10))); do
      if ! test -e $REQUESTS_FOLDER/request && ! test -L $REQUESTS_FOLDER/request; then
        case \$(systemctl is-active $SERVICE_UNIT || true) in activating | active | reloading) ;; *) exit 0 ;; esac
      fi
      sleep 0.1
    done
    exit 1" || fail_with_unit_states "$MACHINE_RELEASE did not finish the upgrade within $UPGRADE_WAIT_SECONDS seconds"
}

# As the app does: written beside the request, then renamed into place, so the unit never reads half a request.
leave_request() {
  as_app_user "printf '%s' \"\$1\" >$REQUESTS_FOLDER/request.partial && mv $REQUESTS_FOLDER/request.partial $REQUESTS_FOLDER/request" \
    -- "$1"
}

ask_for() {
  leave_request "$1"
  wait_for_upgrade_to_finish
}

wait_until_request_taken() {
  on_machine "for attempt in \$(seq 100); do test -e $REQUESTS_FOLDER/request || exit 0; sleep 0.05; done; exit 1" ||
    fail_with_unit_states "$MACHINE_RELEASE did not take the request"
}

expect_status() {
  local expected_state="$1" what="$2" state reason
  state="$(read_status_field state)"
  reason="$(read_status_field reason)"
  [ "$state" = "$expected_state" ] || fail "$what ended $state, not $expected_state: $reason"
  echo "    $what: $state${reason:+, \"$reason\"}"
}

start_machine() {
  say "$MACHINE_RELEASE under systemd, whose only apt repository is on the machine itself"
  build_systemd_image "$MACHINE_RELEASE"
  boot_systemd_container "$MACHINE" "$MACHINE_RELEASE" "$WORK" "$CHECK_FOLDER" || fail "systemd did not finish booting on $MACHINE_RELEASE"
  on_machine "apt-get update -qq && apt-get install -y -qq python3 dbus gpgv >/dev/null && systemctl start dbus.socket"
  docker network disconnect bridge "$MACHINE"
  on_machine "rm -f /etc/apt/sources.list.d/* /etc/apt/sources.list
    install -m 0644 $CHECK_FOLDER/tempestas.sources /etc/apt/sources.list.d/tempestas.sources
    cp -a $CHECK_FOLDER/served $SERVED_FOLDER"
  docker exec -d "$MACHINE" python3 -m http.server --bind 127.0.0.1 --directory "$SERVED_FOLDER" "$REPOSITORY_PORT"
  on_machine "for attempt in \$(seq 50); do (exec 3<>/dev/tcp/127.0.0.1/$REPOSITORY_PORT) 2>/dev/null && exit 0; sleep 0.1; done; exit 1"
  on_machine "rm -rf /var/lib/apt/lists/* && apt-get update -qq
    apt-get install -y -qq tempestas-agent=9.0.0 tempestas-server=9.0.1 tempestas-mirror=9.0.1 $CHECK_FOLDER/$(basename "$KEYRING_PACKAGE_FILE") >/dev/null
    apt-get remove -y -qq tempestas-mirror >/dev/null
    apt-get install -y -qq $CHECK_FOLDER/$(basename "$UPGRADE_PACKAGE_FILE") >/dev/null"
  [ "$(on_machine "systemctl is-enabled $PATH_UNIT; systemctl is-active $PATH_UNIT")" = $'enabled\nactive' ] ||
    fail "$PATH_UNIT is not enabled and active after the first install"
  [ "$(on_machine "stat -c '%U %a' $STATE_FOLDER $REQUESTS_FOLDER")" = $'root 755\ntempestas 700' ] ||
    fail "the state folder is not root's, with requests/ the tempestas user's alone"
  echo "  It installs, watches for a request, and only requests/ is the tempestas user's"
}

check_upgrading_and_going_back() {
  say "Upgrading, going back, and upgrading itself, as the tempestas user asks"
  ask_for "check-upgrade tempestas-agent 9.0.1"
  expect_status installed "tempestas-agent 9.0.1"
  expect_installed tempestas-agent 9.0.1
  [ "$(read_status_field previousVersion)" = 9.0.0 ] || fail "status.json does not name the version it replaced"
  ask_for "check-go-back tempestas-agent 9.0.0"
  expect_status installed "tempestas-agent back to 9.0.0"
  expect_installed tempestas-agent 9.0.0
  ask_for "check-itself $UPGRADE_PACKAGE_NAME $NEXT_UPGRADE_VERSION"
  expect_status installed "$UPGRADE_PACKAGE_NAME $NEXT_UPGRADE_VERSION"
  expect_installed "$UPGRADE_PACKAGE_NAME" "$NEXT_UPGRADE_VERSION"
  ask_for "check-after-itself tempestas-agent 9.0.1"
  expect_status installed "tempestas-agent 9.0.1, by the upgraded unit"
  [ "$(read_status_field request)" = check-after-itself ] || fail "status.json does not name the request it answers"
  on_machine "touch $INSTALL_HOLD_FILE"
  leave_request "check-first tempestas-agent 9.0.0"
  wait_until_request_taken
  wait_for_state installing
  leave_request "check-while-running tempestas-agent 9.0.1"
  [ "$(on_machine "systemctl is-active $SERVICE_UNIT || true")" = activating ] ||
    fail "the first run ended before the second request was left, so this proves nothing"
  # The second request's own run is activating too, so the unit's state alone does not say which run is going.
  [ "$(read_status_field request) $(read_status_field state)" = "check-first installing" ] ||
    fail "the run going when the second request was left was not the first, so this proves nothing"
  on_machine "rm $INSTALL_HOLD_FILE"
  wait_for_upgrade_to_finish
  [ "$(read_status_field request)" = check-while-running ] || fail "a request left during a run was not taken after it"
  expect_status installed "a request left while another ran"
  expect_installed tempestas-agent 9.0.1
  on_machine "! dpkg -i $CHECK_FOLDER/tempestas-agent_${HALF_CONFIGURED_VERSION}_all.deb >/dev/null 2>&1"
  [ "$(on_machine "dpkg-query -W -f '\${db:Status-Status}' tempestas-agent")" = half-configured ] ||
    fail "the failing stand-in was not left half-configured, so this proves nothing"
  ask_for "check-half-configured tempestas-agent 9.0.0"
  expect_status installed "tempestas-agent back to 9.0.0 from a half-configured version"
  expect_installed tempestas-agent 9.0.0
  ask_for "check-after-half-configured tempestas-agent 9.0.1"
  expect_status installed "tempestas-agent 9.0.1 again"
}

expect_refused() {
  local request_text="$1" what="$2"
  ask_for "$request_text"
  expect_status refused "$what"
  expect_installed tempestas-agent 9.0.1
  expect_installed tempestas-server 9.0.1
}

check_requests_are_refused() {
  say "Refusing every request that is not one version of an installed tempestas package"
  expect_refused "check-other bash 5.2.15-2" "another package"
  [ "$(on_machine "dpkg-query -W -f '\${db:Status-Abbrev}' tempestas-mirror")" = "rc " ] || fail "the removed mirror stand-in is not left removed but not purged"
  expect_refused "check-removed tempestas-mirror 9.0.1" "a tempestas package removed but not purged"
  [ "$(on_machine "dpkg-query -W -f '\${db:Status-Abbrev}' tempestas-mirror")" = "rc " ] || fail "the removed mirror stand-in was installed again"
  expect_refused "check-server-back tempestas-server 9.0.0" "a server going back"
  expect_refused "check-epoch tempestas-agent 1:9.0.1" "a version with an epoch"
  expect_refused "check-dash tempestas-agent 9.0.1-" "a version ending in a dash, which apt reads as remove"
  expect_refused "check-plus tempestas-agent 9.0.1+" "a version ending in a plus, which apt reads as install"
  expect_refused "check-revision tempestas-agent 9.0.1-1" "a Debian revision, which no tempestas version has"
  expect_refused "check-server-dash tempestas-server 9.0.0-" "a server going back with a dash"
  expect_refused "check-unit-back $UPGRADE_PACKAGE_NAME $(dpkg-deb --field "$UPGRADE_PACKAGE_FILE" Version)" "the upgrade unit going back"
  expect_refused "check-key-back $KEYRING_PACKAGE_NAME 0.0.1" "the keyring going back"
  expect_refused "check-shell tempestas-agent 9.0.1;reboot" "shell characters"
  expect_refused "check-path tempestas-agent ../9.0.1" "a path"
  expect_refused $'check-two tempestas-agent 9.0.1\ncheck-two tempestas-server 9.0.0' "two lines"
  expect_refused $'check-tab tempestas-agent\t9.0.1' "a tab"
  expect_refused "check-flag tempestas-agent=9.0.0 --allow-unauthenticated" "apt options"
  expect_refused "check-long tempestas-agent 9.0.1$(printf '%0300d' 0)" "an oversized request"
  as_app_user "ln -s /etc/shadow $REQUESTS_FOLDER/request"
  wait_for_upgrade_to_finish
  expect_status refused "a link to a root-only file"
  [ "$(read_status_field request)" = "" ] || fail "status.json echoed part of a refused request"
  as_app_user "mkdir $REQUESTS_FOLDER/request"
  wait_for_upgrade_to_finish
  expect_status refused "a folder"
  on_machine "! test -e $STATE_FOLDER/taken-request" || fail "a refused folder was left in root's state folder"
  ask_for "check-after-folder tempestas-agent 9.0.1"
  expect_status installed "a request after the folder"
}

# The machine forgets what it fetched, or apt would keep the index it already verified and never see the change.
swap_served_file() {
  on_machine "$1"
  on_machine "apt-get clean && rm -rf /var/lib/apt/lists/*"
}

restore_served_files() {
  on_machine "rm -rf $SERVED_FOLDER && cp -a $CHECK_FOLDER/served $SERVED_FOLDER"
}

check_tampering_is_refused() {
  say "Refusing a repository that serves a tampered file, and keeping the installed version"
  on_machine "apt-get install -y -qq --allow-downgrades tempestas-agent=9.0.0 >/dev/null"
  swap_served_file "sed -i '0,/^Version: 9.0.1/s//Version: 9.0.2/' $SERVED_FOLDER/Packages"
  ask_for "check-changed-index tempestas-agent 9.0.1"
  expect_status failed "a changed Packages"
  expect_installed tempestas-agent 9.0.0
  restore_served_files

  swap_served_file "cp $CHECK_FOLDER/InRelease-other-key $SERVED_FOLDER/InRelease"
  ask_for "check-other-key tempestas-agent 9.0.1"
  expect_status failed "an InRelease signed by another key"
  expect_installed tempestas-agent 9.0.0
  restore_served_files

  swap_served_file "python3 -c 'import sys; path = sys.argv[1]; changed = bytearray(open(path, \"rb\").read()); changed[-1] ^= 1; open(path, \"wb\").write(changed)' $SERVED_FOLDER/pool/v9.0.1/tempestas-agent_9.0.1_all.deb"
  ask_for "check-changed-package tempestas-agent 9.0.1"
  expect_status failed "a changed package"
  expect_installed tempestas-agent 9.0.0
  restore_served_files
}

APT_LOCKS="/var/lib/apt/lists/lock /var/cache/apt/archives/lock /var/lib/dpkg/lock-frontend /var/lib/dpkg/lock"
DOWNLOAD_LOCK=/var/cache/apt/archives/lock

hold_apt_locks() {
  local seconds="$1" locks="${2:-$APT_LOCKS}"
  docker exec -d "$MACHINE" python3 -c "
import fcntl, os, sys, time
held = [open(path, 'a') for path in sys.argv[2:]]
for lock in held:
    fcntl.lockf(lock, fcntl.LOCK_EX)
open('/run/apt-locks-held', 'w').write(str(os.getpid()))
time.sleep(float(sys.argv[1]))
" "$seconds" $locks
  on_machine "for attempt in \$(seq 100); do test -e /run/apt-locks-held && exit 0; sleep 0.05; done; exit 1"
}

release_apt_locks() {
  on_machine "kill \$(cat /run/apt-locks-held) 2>/dev/null || true; rm -f /run/apt-locks-held"
}

wait_for_state() {
  local expected_state="$1"
  on_machine "for attempt in \$(seq 600); do grep -q '\"state\": \"$expected_state\"' $STATUS_FILE && exit 0; sleep 0.1; done; exit 1" ||
    fail_with_unit_states "$MACHINE_RELEASE never reached $expected_state"
}

check_waiting_and_stopping() {
  say "Waiting for apt's lock, and saying so when a run is stopped"
  hold_apt_locks 5
  ask_for "check-locked tempestas-agent 9.0.0"
  expect_status installed "a request while another apt held the lock for 5 seconds"
  release_apt_locks
  hold_apt_locks 5 "$DOWNLOAD_LOCK"
  ask_for "check-downloading tempestas-agent 9.0.1"
  expect_status installed "a request while another apt held only its download lock for 5 seconds"
  release_apt_locks
  ask_for "check-back-again tempestas-agent 9.0.0"
  hold_apt_locks 120
  leave_request "check-stopped tempestas-agent 9.0.1"
  wait_for_state installing
  on_machine "systemctl stop $SERVICE_UNIT 2>/dev/null"
  release_apt_locks
  expect_status failed "a run stopped while it waited"
  expect_installed tempestas-agent 9.0.0
  ask_for "check-after-stop tempestas-agent 9.0.1"
  expect_status installed "the next request after a stopped run"
}

read_machine_versions() {
  on_machine "dpkg-query -W -f '\${Package} \${db:Status-Abbrev} \${Version}\n' ${RELEASE_PACKAGES[*]} 2>/dev/null || true"
}

# Set by root, as a machine that has been on one release since it was installed.
put_machine_on_release() {
  local package_versions="$1"
  on_machine "apt-get install -y -qq --allow-downgrades $package_versions >/dev/null"
}

# Prints "<previousVersion> <version>" of one package in a release status.
read_release_status_entry() {
  docker exec "$MACHINE" python3 -c '
import json, sys
status_file, wanted_package = sys.argv[1:]
for entry in json.load(open(status_file))["packages"]:
    if entry["package"] == wanted_package:
        print(entry["previousVersion"], entry["version"])
' "$STATUS_FILE" "$1"
}

show_status() {
  on_machine "sed 's/^/      /' $STATUS_FILE"
}

# A package the machine lacks that nothing the release moves depends on, as a machine without the watchdog.
expect_release_leaves_out_spare_package() {
  on_machine "apt-get remove -y -qq $SPARE_RELEASE_PACKAGE >/dev/null"
  ask_for "check-release-spare release 9.0.1"
  expect_status installed "release 9.0.1 again, from a machine without $SPARE_RELEASE_PACKAGE"
  show_status
  [ "$(on_machine "dpkg-query -W -f '\${db:Status-Abbrev}' $SPARE_RELEASE_PACKAGE")" = "rc " ] ||
    fail "a release request installed $SPARE_RELEASE_PACKAGE, which the machine did not have and nothing needed"
  [ -z "$(read_release_status_entry "$SPARE_RELEASE_PACKAGE")" ] ||
    fail "status.json lists $SPARE_RELEASE_PACKAGE, which the machine did not have and nothing needed"
  echo "    $SPARE_RELEASE_PACKAGE, which the machine did not have and nothing needs, stayed off the machine and out of status.json"
  put_machine_on_release "$SPARE_RELEASE_PACKAGE=9.0.0"
}

expect_release_refused_unchanged() {
  local request_text="$1" what="$2" versions_before
  versions_before="$(read_machine_versions)"
  ask_for "$request_text"
  expect_status refused "$what"
  show_status
  [ "$(read_machine_versions)" = "$versions_before" ] || fail "$what changed what is installed"
}

check_release_requests() {
  local release_one_versions
  say "Moving every installed package to one release with one request, and refusing an older or unknown one"
  release_one_versions="tempestas-server=9.0.0 tempestas-agent=9.0.0 tempestas-hub=9.0.0 $REUSED_STAND_IN_PACKAGE=9.0.0"
  release_one_versions+=" $UPGRADE_PACKAGE_NAME=$UPGRADE_VERSION $KEYRING_PACKAGE_NAME=$KEYRING_VERSION"
  put_machine_on_release "$release_one_versions"
  expect_release_refused_unchanged "check-release-unknown release 9.0.9" "a release the source does not list"
  swap_served_file "sed -i '0,/^Version: 9.0.1/s//Version: 9.0.3/' $SERVED_FOLDER/Packages"
  ask_for "check-release-tampered release 9.0.1"
  expect_status failed "a release request against a changed Packages"
  show_status
  expect_installed tempestas-server 9.0.0
  expect_installed "$UPGRADE_PACKAGE_NAME" "$UPGRADE_VERSION"
  restore_served_files

  ask_for "check-release release 9.0.1"
  expect_status installed "release 9.0.1, from a machine on 9.0.0"
  show_status
  expect_installed tempestas-server 9.0.1
  expect_installed tempestas-agent 9.0.1
  expect_installed tempestas-hub 9.0.1
  expect_installed "$REUSED_STAND_IN_PACKAGE" 9.0.0
  expect_installed "$UPGRADE_PACKAGE_NAME" "$NEXT_UPGRADE_VERSION"
  expect_installed "$KEYRING_PACKAGE_NAME" "$KEYRING_VERSION"
  expect_installed "$NEW_DEPENDENCY_PACKAGE" 9.0.1
  [ "$(read_release_status_entry "$NEW_DEPENDENCY_PACKAGE")" = " 9.0.1" ] ||
    fail "status.json does not list the mirror the release's hub needed, with no version before"
  echo "    $NEW_DEPENDENCY_PACKAGE, which the machine did not have but the release's hub needs, came at the release's 9.0.1, not 9.0.2"
  expect_release_leaves_out_spare_package

  expect_release_refused_unchanged "check-release-older release 9.0.0" "an older release, which would take the server back"
  put_machine_on_release "tempestas-server=9.0.0"
  expect_release_refused_unchanged "check-release-unit-back release 9.0.0" "an older release, which would take the unit back"
  put_machine_on_release "tempestas-server=9.0.1"

  ask_for "check-release-failing release 9.0.2"
  expect_status failed "release 9.0.2, whose hub fails its install"
  show_status
  [ "$(on_machine "dpkg-query -W -f '\${db:Status-Status}' $FAILING_RELEASE_PACKAGE")" = half-configured ] ||
    fail "the failing hub was not left as apt left it"
  [[ "$(read_status_field reason)" == E:* ]] || fail "a failed release does not name apt's first error"
}

expect_app_user_refused() {
  local command="$1" what="$2" refusal
  if refusal="$(as_app_user "$command" 2>&1)"; then
    fail "the tempestas user could $what"
  fi
  echo "    refused, $what: $(head -n 1 <<<"$refusal" | cut -c 1-120)"
}

check_app_user_can_do_nothing_else() {
  say "The tempestas user can leave a request and do nothing else as root"
  expect_app_user_refused "systemctl start $SERVICE_UNIT" "start the upgrade unit itself"
  expect_app_user_refused "systemctl stop $PATH_UNIT" "stop the watcher"
  expect_app_user_refused "systemctl restart systemd-journald.service" "restart another unit"
  expect_app_user_refused "echo '{}' >$STATUS_FILE" "write the status"
  expect_app_user_refused "mv $REQUESTS_FOLDER $STATE_FOLDER/moved" "move its requests folder"
  expect_app_user_refused "touch $STATE_FOLDER/request-copy" "write the copy of a request it made"
  expect_app_user_refused "touch $STATE_FOLDER/new-file" "write beside the status"
  as_app_user "cat $STATUS_FILE >/dev/null" || fail "the tempestas user cannot read the status"
  echo "    allowed: read the status"
}

leave_request_as_hub() {
  as_hub_user "printf '%s' \"\$1\" >$REQUESTS_FOLDER/hub.partial && mv $REQUESTS_FOLDER/hub.partial $REQUESTS_FOLDER/request" \
    -- "$1"
}

# With the watcher stopped, so the request the hub tries to replace is still waiting.
expect_hub_cannot_replace_the_servers_request() {
  on_machine "systemctl stop $PATH_UNIT"
  leave_request "check-kept tempestas-agent 9.0.1"
  ! leave_request_as_hub "check-replacing release 9.0.1" 2>/dev/null || fail "the hub's user replaced the tempestas user's request"
  on_machine "grep -q '^check-kept ' $REQUESTS_FOLDER/request" || fail "the tempestas user's request did not survive the hub's"
  on_machine "rm -f $REQUESTS_FOLDER/request $REQUESTS_FOLDER/hub.partial; systemctl start $PATH_UNIT"
  echo "    refused: replacing a request the tempestas user left"
}

check_a_hub_can_ask_only_for_a_release() {
  say "A hub on the machine: its user can ask for a release, and for nothing else"
  on_machine "useradd --system --user-group --no-create-home --shell /usr/sbin/nologin $HUB_USER
    dpkg -i $SERVED_FOLDER/pool/v9.0.1/${UPGRADE_PACKAGE_NAME}_${NEXT_UPGRADE_VERSION}_all.deb >/dev/null"
  [ "$(on_machine "stat -c '%U %G %a' $REQUESTS_FOLDER")" = "tempestas $HUB_USER 1770" ] ||
    fail "$REQUESTS_FOLDER is not open to the hub's user"
  expect_hub_cannot_replace_the_servers_request
  leave_request_as_hub "check-hub-package tempestas-agent 9.0.0"
  wait_for_upgrade_to_finish
  expect_status refused "one package, asked for by the hub"
  expect_installed tempestas-agent 9.0.1
  put_machine_on_release "tempestas-agent=9.0.0"
  leave_request_as_hub "check-hub-release release 9.0.1"
  wait_for_upgrade_to_finish
  expect_status installed "release 9.0.1, asked for by the hub"
  expect_installed tempestas-agent 9.0.1
}

check_removing_and_purging() {
  say "Removing and purging the package"
  on_machine "dpkg -r $UPGRADE_PACKAGE_NAME >/dev/null"
  [ "$(on_machine "systemctl is-active $PATH_UNIT || true")" = inactive ] || fail "removing it left the watcher running"
  on_machine "dpkg -i $CHECK_FOLDER/$(basename "$UPGRADE_PACKAGE_FILE") >/dev/null"
  [ "$(on_machine "systemctl is-active $PATH_UNIT || true")" = active ] || fail "installing it again did not watch again"
  on_machine "dpkg -P $UPGRADE_PACKAGE_NAME >/dev/null"
  on_machine "! test -e $STATE_FOLDER && ! test -e /etc/systemd/system/paths.target.wants/$PATH_UNIT" ||
    fail "purging it left its state or its watcher behind"
  echo "  Removed, it stops watching; installed again, it watches again; purged, it leaves nothing behind"
}

# Keys apart from the shared folder, which the containers read and gpg would call unsafe.
WORK="$(mktemp -d)"
KEYS="$(mktemp -d)"
trap 'remove_check_containers; rm -rf "${WORK:?}" "${KEYS:?}"' EXIT
UPGRADE_VERSION="$(dpkg-deb --field "$UPGRADE_PACKAGE_FILE" Version)"
KEYRING_VERSION="$(dpkg-deb --field "$KEYRING_PACKAGE_FILE" Version)"
NEXT_UPGRADE_VERSION="$UPGRADE_VERSION+next"
HALF_CONFIGURED_VERSION=9.0.2
cp "$UPGRADE_PACKAGE_FILE" "$KEYRING_PACKAGE_FILE" "$WORK/"
make_signing_key "$KEYS/release" "check release <release@tempestas.invalid>"
make_signing_key "$KEYS/other" "someone else <other@tempestas.invalid>"
make_repository
# Kept off the mirror and installed by hand, so dpkg leaves it half-configured as a failed start does.
build_failing_stand_in_package "$WORK" tempestas-agent "$HALF_CONFIGURED_VERSION"
chmod -R a+rX "$WORK"

for MACHINE_RELEASE in "${MACHINE_RELEASES[@]}"; do
  MACHINE="$CHECK_NAME-$MACHINE_RELEASE"
  start_machine
  check_upgrading_and_going_back
  check_requests_are_refused
  check_tampering_is_refused
  check_waiting_and_stopping
  check_app_user_can_do_nothing_else
  check_a_hub_can_ask_only_for_a_release
  check_release_requests
  check_removing_and_purging
done
echo "$(basename "$UPGRADE_PACKAGE_FILE") installs only what the tempestas user may ask for, only when apt can verify it"
