#!/usr/bin/env bash
# tools/check-apt-source.sh <tempestas-server amd64 .deb> <tempestas-mirror .deb> <tempestas-archive-keyring .deb> <tempestas-upgrade .deb> [sync-now]
# Installs a new system with its mirror on trixie under systemd, on a LAN with no route out, and proves the install
# points apt at that mirror, which then offers the next release, and one turned off by hand at nothing; that a reinstall, a reconfigure and an upgrade keep
# the one source there is, and leave one written by hand as it is; and that a box joining the system is pointed at the
# leader's mirror, or told how when it does not answer. Then a release tagged on the stand-in for GitHub reaches the
# server's status through Sync now, and a mirror that cannot reach GitHub, or refuses a release, shows as such.
# Releases are signed with a throwaway key. sync-now runs only the new system and the Sync now parts.

set -euo pipefail
shopt -s inherit_errexit

HERE="$(cd "$(dirname "$0")/.." && pwd)"
USAGE="Usage: tools/check-apt-source.sh <tempestas-server amd64 .deb> <tempestas-mirror .deb> <tempestas-archive-keyring .deb> <tempestas-upgrade .deb> [sync-now]"
SERVER_PACKAGE_FILE="$(realpath "${1:?$USAGE}")"
MIRROR_PACKAGE_FILE="$(realpath "${2:?$USAGE}")"
KEYRING_PACKAGE_FILE="$(realpath "${3:?$USAGE}")"
UPGRADE_PACKAGE_FILE="$(realpath "${4:?$USAGE}")"
CHECK_PART="${5:-all}"
CHECK_NAME="tempestas-apt-source-check-$$"
NETWORK="$CHECK_NAME-lan"
LEADER="$CHECK_NAME-leader"
FOLLOWER="$CHECK_NAME-follower"
DEBIAN_RELEASE=trixie
DEBIAN_DEPENDENCIES="postgresql mosquitto python3 gpgv"
FAKE_GITHUB_PORT=8700
FAKE_GITHUB_URL="http://127.0.0.1:$FAKE_GITHUB_PORT"
NEXT_RELEASE_TAG=v99.0.0
TAGGED_RELEASE_TAG=v99.1.0
REFUSED_RELEASE_TAG=v99.2.0
HEALTH_URL=http://127.0.0.1:7000/api/health
SYNC_NOW_URL=http://127.0.0.1:7000/api/system/sync-now
STATUS_WAIT_SECONDS=90
CHECK_FOLDER=/srv/check
SOURCE_FILE=/etc/apt/sources.list.d/tempestas.sources
INSTALLED_KEYRING=/usr/share/keyrings/tempestas-archive-keyring.gpg
OWN_MIRROR_URI=http://127.0.0.1:8642/release/
MIRROR_HTTP_UNIT=tempestas-mirror-http.service
LEADER_MIRROR_URI=http://leader:8642/release/
SETTINGS_FILES="/etc/tempestas/server.env /etc/tempestas/agent.env /var/lib/mosquitto/dynamic-security.json"
KEEP_SETTINGS_FILES="-o Dpkg::Options::=--force-confdef -o Dpkg::Options::=--force-confold"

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

on_box() {
  docker exec "$1" bash -euo pipefail -c "export DEBIAN_FRONTEND=noninteractive; $2"
}

indent() {
  sed 's/^/    /'
}

# The next release is this build under a higher version, so apt has something newer to offer.
build_next_server_package() {
  local tag="${1:-$NEXT_RELEASE_TAG}" suffix="${2:-next}" unpacked="$KEYS/next-server" version
  version="$(dpkg-deb --field "$SERVER_PACKAGE_FILE" Version)+$suffix"
  dpkg-deb --raw-extract "$SERVER_PACKAGE_FILE" "$unpacked"
  sed -i "s/^Version: .*/Version: $version/" "$unpacked/DEBIAN/control"
  mkdir -p "$WORK/github/$tag"
  dpkg-deb --root-owner-group -Zgzip --build "$unpacked" \
    "$WORK/github/$tag/tempestas-server_${version}_amd64.deb" >/dev/null
  rm -rf "${unpacked:?}"
  echo "$version"
}

# Ubuntu hosts confine /usr/sbin/mosquitto by path, even inside a privileged container, and deny the logins file.
run_broker_outside_host_apparmor() {
  on_box "$1" "cp /usr/sbin/mosquitto /usr/local/sbin/mosquitto
    mkdir -p /etc/systemd/system/mosquitto.service.d
    printf '[Service]\nExecStart=\nExecStart=/usr/local/sbin/mosquitto -c /etc/mosquitto/mosquitto.conf\n' \
      >/etc/systemd/system/mosquitto.service.d/outside-host-apparmor.conf
    systemctl daemon-reload"
}

# Debian's own packages first, from Debian; then on the LAN alone, with the throwaway key in the keyring's place.
start_box() {
  local container="$1" lan_name="$2"
  boot_systemd_container "$container" "$DEBIAN_RELEASE" "$WORK" "$CHECK_FOLDER" ||
    fail "systemd did not finish booting in the $lan_name container"
  on_box "$container" "apt-get update -qq && apt-get install -y -qq $DEBIAN_DEPENDENCIES >/dev/null 2>&1"
  run_broker_outside_host_apparmor "$container"
  docker network disconnect bridge "$container"
  docker network connect --alias "$lan_name" "$NETWORK" "$container"
  if docker exec "$container" timeout 5 bash -c 'exec 3<>/dev/tcp/github.com/443' 2>/dev/null; then
    fail "the $lan_name box can reach GitHub"
  fi
  on_box "$container" "dpkg -i $CHECK_FOLDER/$(basename "$KEYRING_PACKAGE_FILE") $CHECK_FOLDER/$(basename "$UPGRADE_PACKAGE_FILE") >/dev/null 2>&1
    install -m 0644 $CHECK_FOLDER/keyring.gpg $INSTALLED_KEYRING"
}

install_server_and_mirror() {
  on_box "$1" "apt-get install -y -qq $KEEP_SETTINGS_FILES $CHECK_FOLDER/$(basename "$SERVER_PACKAGE_FILE") \
    $CHECK_FOLDER/$(basename "$MIRROR_PACKAGE_FILE") 2>&1"
}

# This build's file until the leader upgrades, then the version its mirror serves.
reinstall_server() {
  local container="$1" package="${2:-$CHECK_FOLDER/$(basename "$SERVER_PACKAGE_FILE")}"
  on_box "$container" "apt-get install -y -qq --reinstall $KEEP_SETTINGS_FILES $package 2>&1"
}

# As the upgrade unit does: only the tempestas source, so Debian's, out of reach, are not asked.
refresh_tempestas_source() {
  on_box "$1" "apt-get update -qq -o Dir::Etc::sourcelist=$SOURCE_FILE -o Dir::Etc::sourceparts=- -o APT::Get::List-Cleanup=0"
}

list_tempestas_sources() {
  on_box "$1" "grep -lsF tempestas /etc/apt/sources.list /etc/apt/sources.list.d/* || true"
}

expect_one_source_for() {
  local container="$1" mirror_uri="$2" when="$3" sources
  sources="$(list_tempestas_sources "$container")"
  [ "$sources" = "$SOURCE_FILE" ] || fail "$when, the tempestas sources are: ${sources:-none}"
  on_box "$container" "grep -qx 'URIs: $mirror_uri' $SOURCE_FILE" || fail "$when, $SOURCE_FILE does not point at $mirror_uri"
  on_box "$container" "grep -qx 'Signed-By: $INSTALLED_KEYRING' $SOURCE_FILE" || fail "$when, $SOURCE_FILE is not signed by the keyring"
  ! on_box "$container" "grep -qi '^Trusted:' $SOURCE_FILE" || fail "$when, $SOURCE_FILE trusts what it serves"
}

checksum_source_and_settings() {
  on_box "$1" "sha256sum $SOURCE_FILE $SETTINGS_FILES"
}

expect_candidate_from() {
  local container="$1" mirror_uri="$2" policy
  refresh_tempestas_source "$container"
  policy="$(on_box "$container" "apt-cache policy tempestas-server")"
  indent <<<"$policy"
  grep -qx "  Candidate: $NEXT_SERVER_VERSION" <<<"$policy" || fail "apt does not offer $NEXT_SERVER_VERSION"
  grep -qF "${mirror_uri%/} ./ Packages" <<<"$policy" || fail "apt does not offer it from $mirror_uri"
}

wait_for_mirror_sync() {
  start_fake_github
  on_box "$LEADER" "systemctl start tempestas-mirror-sync.service"
}

check_new_system_points_at_its_own_mirror() {
  say "Installing a new system with its mirror, on a box with no route out"
  start_box "$LEADER" leader
  on_box "$LEADER" "install -m 0644 $CHECK_FOLDER/mirror-settings /etc/default/tempestas-mirror
    echo 'tempestas-server tempestas-server/system select new' | debconf-set-selections"
  install_server_and_mirror "$LEADER" | grep -F "apt now reads" | indent || fail "the new system did not say where apt reads from"
  expect_one_source_for "$LEADER" "$OWN_MIRROR_URI" "after the first install"
  on_box "$LEADER" "cat $SOURCE_FILE" | indent
  wait_for_mirror_sync
  echo "  Its own mirror syncs $NEXT_RELEASE_TAG, and apt offers the next release from it:"
  expect_candidate_from "$LEADER" "$OWN_MIRROR_URI"
}

check_a_box_with_no_source_gets_one() {
  local settings_checksums
  say "Updating a box like taldain, a new system that never had a source"
  on_box "$LEADER" "rm $SOURCE_FILE"
  settings_checksums="$(on_box "$LEADER" "sha256sum $SETTINGS_FILES")"
  reinstall_server "$LEADER" >/dev/null
  expect_one_source_for "$LEADER" "$OWN_MIRROR_URI" "after updating the server"
  [ "$(on_box "$LEADER" "sha256sum $SETTINGS_FILES")" = "$settings_checksums" ] ||
    fail "writing the source changed server.env, agent.env or the broker's logins"
  echo "  The server's update writes it, and server.env, agent.env and the broker's logins are as they were"

  on_box "$LEADER" "rm $SOURCE_FILE && apt-get install -y -qq --reinstall $KEEP_SETTINGS_FILES $CHECK_FOLDER/$(basename "$MIRROR_PACKAGE_FILE") >/dev/null 2>&1"
  expect_one_source_for "$LEADER" "$OWN_MIRROR_URI" "after updating the mirror"
  echo "  So does the mirror's, for a leader whose mirror is configured after its server"
}

check_a_mirror_turned_off_gets_no_source() {
  local install_output
  say "Updating a leader whose mirror was turned off by hand"
  on_box "$LEADER" "rm $SOURCE_FILE && systemctl disable --quiet $MIRROR_HTTP_UNIT"
  install_output="$(reinstall_server "$LEADER")"
  [ -z "$(list_tempestas_sources "$LEADER")" ] || fail "the install pointed apt at a mirror turned off by hand"
  ! grep -qF "runs no apt mirror" <<<"$install_output" || fail "the install told a leader whose mirror is turned off to install one"
  echo "  It gets no source, which would fail every apt update, and is not told to install a mirror it has"
  on_box "$LEADER" "systemctl enable --quiet $MIRROR_HTTP_UNIT"
  reinstall_server "$LEADER" >/dev/null
  expect_one_source_for "$LEADER" "$OWN_MIRROR_URI" "after turning the mirror on again"
  echo "  Turned on again, the next update writes it"
}

check_one_source_is_kept() {
  local checksums
  say "Reinstalling, reconfiguring and upgrading, which keep the one source there is"
  checksums="$(checksum_source_and_settings "$LEADER")"
  reinstall_server "$LEADER" >/dev/null
  on_box "$LEADER" "dpkg-reconfigure tempestas-server >/dev/null 2>&1"
  [ "$(checksum_source_and_settings "$LEADER")" = "$checksums" ] || fail "a reinstall or a reconfigure changed the source or the settings"
  expect_one_source_for "$LEADER" "$OWN_MIRROR_URI" "after a reinstall and a reconfigure"
  echo "  A reinstall and a reconfigure leave the source, server.env, agent.env and the broker's logins as they were"

  on_box "$LEADER" "apt-get install -y -qq $KEEP_SETTINGS_FILES tempestas-server >/dev/null 2>&1"
  [ "$(on_box "$LEADER" "dpkg-query -W -f '\${Version}' tempestas-server")" = "$NEXT_SERVER_VERSION" ] ||
    fail "apt did not upgrade the server from the mirror"
  [ "$(checksum_source_and_settings "$LEADER")" = "$checksums" ] || fail "the upgrade changed the source or the settings"
  expect_one_source_for "$LEADER" "$OWN_MIRROR_URI" "after the upgrade"
  echo "  apt upgrades the server to $NEXT_SERVER_VERSION from the mirror, and the upgrade keeps them as they were too"
}

check_hand_written_source_is_kept() {
  local checksum
  say "Leaving a source written by hand as it is"
  on_box "$LEADER" "printf '# Written by hand\nTypes: deb\nURIs: $OWN_MIRROR_URI\nSuites: ./\nSigned-By: $INSTALLED_KEYRING\n' >$SOURCE_FILE"
  checksum="$(on_box "$LEADER" "sha256sum $SOURCE_FILE")"
  on_box "$LEADER" "apt-get install -y -qq --reinstall $KEEP_SETTINGS_FILES tempestas-server \
    $CHECK_FOLDER/$(basename "$MIRROR_PACKAGE_FILE") >/dev/null 2>&1"
  [ "$(on_box "$LEADER" "sha256sum $SOURCE_FILE")" = "$checksum" ] || fail "a reinstall rewrote a source written by hand"
  on_box "$LEADER" "apt-get remove -y -qq tempestas-mirror >/dev/null 2>&1"
  [ "$(on_box "$LEADER" "sha256sum $SOURCE_FILE")" = "$checksum" ] || fail "removing the mirror took away a source written by hand"
  echo "  A reinstall of both, and removing the mirror, leave tempestas.sources written by hand as it is"

  on_box "$LEADER" "rm $SOURCE_FILE
    echo 'deb [signed-by=$INSTALLED_KEYRING] $OWN_MIRROR_URI ./' >/etc/apt/sources.list.d/by-hand.list
    apt-get install -y -qq $KEEP_SETTINGS_FILES $CHECK_FOLDER/$(basename "$MIRROR_PACKAGE_FILE") >/dev/null 2>&1"
  [ "$(list_tempestas_sources "$LEADER")" = /etc/apt/sources.list.d/by-hand.list ] || fail "the install wrote a second source beside one under another name"
  echo "  Nor is a second source written beside one under another name"
  on_box "$LEADER" "rm /etc/apt/sources.list.d/by-hand.list"
  reinstall_server "$LEADER" tempestas-server >/dev/null
  on_box "$LEADER" "apt-get remove -y -qq tempestas-mirror >/dev/null 2>&1"
  [ -z "$(list_tempestas_sources "$LEADER")" ] || fail "removing the mirror left the source the install wrote for it"
  echo "  Removing the mirror takes away the source the install wrote for it, which would fail every apt update"
  on_box "$LEADER" "apt-get install -y -qq $KEEP_SETTINGS_FILES $CHECK_FOLDER/$(basename "$MIRROR_PACKAGE_FILE") >/dev/null 2>&1"
  expect_one_source_for "$LEADER" "$OWN_MIRROR_URI" "after installing the mirror again"
}

check_joining_box_points_at_leaders_mirror() {
  local install_output
  say "Joining the system, on another box with no route out"
  start_box "$FOLLOWER" follower
  on_box "$FOLLOWER" "debconf-set-selections <<ANSWERS
tempestas-server tempestas-server/system select join
tempestas-server tempestas-server/broker-url string mqtt://leader:1883
tempestas-server tempestas-server/broker-username string follower-server
tempestas-server tempestas-server/broker-password password follower-password
ANSWERS"
  install_server_and_mirror "$FOLLOWER" | grep -F "apt now reads" | indent || fail "the joining box did not say where apt reads from"
  expect_one_source_for "$FOLLOWER" "$LEADER_MIRROR_URI" "after joining"
  on_box "$FOLLOWER" "cat $SOURCE_FILE" | indent
  echo "  It follows, with its own mirror installed too, and apt offers the next release from the leader's:"
  expect_candidate_from "$FOLLOWER" "$LEADER_MIRROR_URI"

  say "Joining while the leader's mirror does not answer, which writes nothing and says how"
  on_box "$FOLLOWER" "rm $SOURCE_FILE"
  on_box "$LEADER" "systemctl stop tempestas-mirror-http.service"
  install_output="$(reinstall_server "$FOLLOWER")"
  on_box "$LEADER" "systemctl start tempestas-mirror-http.service"
  [ -z "$(list_tempestas_sources "$FOLLOWER")" ] || fail "the install pointed apt at a mirror that did not answer"
  grep -F "did not answer" <<<"$install_output" >/dev/null || fail "the install did not say the leader's mirror did not answer"
  grep -A 20 -F "did not answer" <<<"$install_output" | indent
  grep -qF "URIs: $LEADER_MIRROR_URI" <<<"$install_output" || fail "the install did not give the source to write"
}

start_fake_github() {
  docker exec -d "$LEADER" python3 -m http.server --bind 127.0.0.1 --directory "$CHECK_FOLDER/github" "$FAKE_GITHUB_PORT"
  on_box "$LEADER" "for attempt in \$(seq 50); do (exec 3<>/dev/tcp/127.0.0.1/$FAKE_GITHUB_PORT) 2>/dev/null && break; sleep 0.1; done"
}

stop_fake_github() {
  on_box "$LEADER" "pkill -f 'http.server --bind 127.0.0.1 --directory $CHECK_FOLDER/github'"
}

# null while the server is restarting, as before it has read its source.
read_release_status() {
  on_box "$LEADER" "python3 -c \"import json, urllib.request; print(json.dumps(json.load(urllib.request.urlopen('$HEALTH_URL'))['release']))\"" 2>/dev/null ||
    echo null
}

# A dotted path into the release status, such as mirrorSync.outcome; None when any step is missing.
read_status_field() {
  python3 -c 'import json, sys
value = json.loads(sys.argv[1])
for key in sys.argv[2].split("."):
    value = value.get(key) if isinstance(value, dict) else None
print(value)' "$1" "$2"
}

press_sync_now() {
  on_box "$LEADER" "python3 -c \"import urllib.request; print(urllib.request.urlopen(urllib.request.Request('$SYNC_NOW_URL', method='POST')).status)\""
}

wait_for_status_field() {
  local field="$1" expected="$2" attempt release_status
  for attempt in $(seq "$STATUS_WAIT_SECONDS"); do
    release_status="$(read_release_status)"
    if [ "$(read_status_field "$release_status" "$field")" = "$expected" ]; then
      echo "$release_status"
      return 0
    fi
    sleep 1
  done
  fail "the server's release status never had $field = $expected; it is: $release_status"
}

list_installed_versions() {
  on_box "$LEADER" "dpkg-query -W 'tempestas-*'"
}

describe_release_status() {
  local release_status="$1"
  echo "    available $(read_status_field "$release_status" available.version), newer than running: $(read_status_field "$release_status" isNewerAvailable)"
  echo "    mirror sync $(read_status_field "$release_status" mirrorSync.outcome) at $(read_status_field "$release_status" mirrorSync.attemptedAt), last synced $(read_status_field "$release_status" mirrorSync.lastSyncedAt)"
  echo "    $(read_status_field "$release_status" mirrorSync.message | cut -c 1-140)"
}

publish_release() {
  local tag="$1" suffix="$2" signing_key="$3"
  shift 3
  build_next_server_package "$tag" "$suffix" >/dev/null
  write_signed_index "$WORK/github/$tag" "$tag" "$signing_key" "$@"
  list_releases_like_github "$WORK/github" "$FAKE_GITHUB_URL" "$tag" "$NEXT_RELEASE_TAG"
  chmod -R a+rX "$WORK"
}

check_tagged_release_reaches_status_through_sync_now() {
  local versions_before release_status synced_before
  say "Tagging a next release on the stand-in for GitHub, then pressing Sync now"
  # A server started before the mirror made its request folder cannot write there until it restarts, as the install says.
  on_box "$LEADER" "systemctl restart tempestas-server.service"
  release_status="$(wait_for_status_field available.version "${NEXT_RELEASE_TAG#v}")"
  synced_before="$(read_status_field "$release_status" mirrorSync.lastSyncedAt)"
  versions_before="$(list_installed_versions)"
  publish_release "$TAGGED_RELEASE_TAG" tagged "$KEYS/release" "$WORK/github/$NEXT_RELEASE_TAG"
  echo "  Before, the server reports:"
  describe_release_status "$release_status"
  sleep 1
  [ "$(press_sync_now)" = 202 ] || fail "Sync now was not accepted"
  release_status="$(wait_for_status_field available.version "${TAGGED_RELEASE_TAG#v}")"
  echo "  Sync now answered 202, and within one read the server reports:"
  describe_release_status "$release_status"
  [ "$(read_status_field "$release_status" mirrorSync.outcome)" = synced ] || fail "the mirror's sync is not reported as synced"
  [[ "$(read_status_field "$release_status" mirrorSync.lastSyncedAt)" > "$synced_before" ]] || fail "the mirror's sync time did not move forward"
  [ "$(list_installed_versions)" = "$versions_before" ] || fail "Sync now changed an installed package"
  echo "  The sync time moved forward from $synced_before, and no installed package changed"
  LAST_GOOD_SYNC="$(read_status_field "$release_status" mirrorSync.lastSyncedAt)"
}

check_mirror_failures_are_reported() {
  local versions_before release_status
  versions_before="$(list_installed_versions)"
  say "Pressing Sync now while the mirror cannot reach GitHub"
  stop_fake_github
  sleep 1
  [ "$(press_sync_now)" = 202 ] || fail "Sync now was not accepted"
  release_status="$(wait_for_status_field mirrorSync.outcome failed)"
  describe_release_status "$release_status"
  [ "$(read_status_field "$release_status" mirrorSync.lastSyncedAt)" = "$LAST_GOOD_SYNC" ] || fail "a failed sync lost when the mirror last synced"
  [ "$(read_status_field "$release_status" available.version)" = "${TAGGED_RELEASE_TAG#v}" ] || fail "a failed sync changed what is available"
  echo "  It shows as failed, never as up to date, and the mirror keeps serving ${TAGGED_RELEASE_TAG#v}"

  say "Pressing Sync now while GitHub serves a release the mirror refuses"
  make_signing_key "$KEYS/other" "someone else <other@tempestas.invalid>"
  publish_release "$REFUSED_RELEASE_TAG" refused "$KEYS/other" "$WORK/github/$NEXT_RELEASE_TAG" "$WORK/github/$TAGGED_RELEASE_TAG"
  list_releases_like_github "$WORK/github" "$FAKE_GITHUB_URL" "$REFUSED_RELEASE_TAG" "$TAGGED_RELEASE_TAG" "$NEXT_RELEASE_TAG"
  start_fake_github
  sleep 1
  [ "$(press_sync_now)" = 202 ] || fail "Sync now was not accepted"
  release_status="$(wait_for_status_field mirrorSync.outcome refused)"
  describe_release_status "$release_status"
  [[ "$(read_status_field "$release_status" mirrorSync.message)" == "InRelease is not signed by the release key"* ]] ||
    fail "the refusal does not say why"
  [ "$(read_status_field "$release_status" mirrorSync.lastSyncedAt)" = "$LAST_GOOD_SYNC" ] || fail "a refused sync lost when the mirror last synced"
  [ "$(read_status_field "$release_status" available.version)" = "${TAGGED_RELEASE_TAG#v}" ] || fail "a refused release became available"
  [ "$(list_installed_versions)" = "$versions_before" ] || fail "Sync now changed an installed package"
  echo "  It shows as refused with the reason, still offers ${TAGGED_RELEASE_TAG#v}, and no installed package changed"
}

# The mirror's removal finds the source by this header after the shared script is gone, so the two copies must agree.
check_mirror_removal_knows_the_install_header() {
  local header_line='^TEMPESTAS_SOURCE_HEADER=' written_header removal_header
  written_header="$(dpkg-deb --fsys-tarfile "$MIRROR_PACKAGE_FILE" | tar -xO ./usr/lib/tempestas/mirror/apt-source.sh | grep "$header_line")"
  removal_header="$(dpkg-deb --info "$MIRROR_PACKAGE_FILE" postrm | grep "$header_line")"
  [ "$written_header" = "$removal_header" ] || fail "the mirror's removal looks for another header than the install writes"
}

# Keys apart from the shared folder, which the containers read and gpg would call unsafe.
WORK="$(mktemp -d)"
KEYS="$(mktemp -d)"
trap 'remove_check_containers; rm -rf "${WORK:?}" "${KEYS:?}"' EXIT
cp "$SERVER_PACKAGE_FILE" "$MIRROR_PACKAGE_FILE" "$KEYRING_PACKAGE_FILE" "$UPGRADE_PACKAGE_FILE" "$WORK/"
make_signing_key "$KEYS/release" "check release <release@tempestas.invalid>"
GNUPGHOME="$KEYS/release" gpg --batch --yes --output "$WORK/keyring.gpg" --export
cat >"$WORK/mirror-settings" <<SETTINGS
TEMPESTAS_MIRROR_PORT=8642
TEMPESTAS_MIRROR_PRERELEASES=no
TEMPESTAS_MIRROR_KEYRING=$CHECK_FOLDER/keyring.gpg
TEMPESTAS_MIRROR_RELEASES_URL=$FAKE_GITHUB_URL/releases.json
TEMPESTAS_MIRROR_DOWNLOADS_URL=$FAKE_GITHUB_URL/
SETTINGS
NEXT_SERVER_VERSION="$(build_next_server_package)"
write_signed_index "$WORK/github/$NEXT_RELEASE_TAG" "$NEXT_RELEASE_TAG" "$KEYS/release"
list_releases_like_github "$WORK/github" "$FAKE_GITHUB_URL" "$NEXT_RELEASE_TAG"
chmod -R a+rX "$WORK"

check_mirror_removal_knows_the_install_header
build_systemd_image "$DEBIAN_RELEASE"
docker network create --internal "$NETWORK" >/dev/null
check_new_system_points_at_its_own_mirror
if [ "$CHECK_PART" != sync-now ]; then
  check_a_box_with_no_source_gets_one
  check_a_mirror_turned_off_gets_no_source
  check_one_source_is_kept
  check_hand_written_source_is_kept
  check_joining_box_points_at_leaders_mirror
fi
check_tagged_release_reaches_status_through_sync_now
check_mirror_failures_are_reported
echo "A new system points apt at its own signed mirror, a box that joins at the leader's, and each keeps the one source it has;"
echo "a release tagged on GitHub reaches the server's status through Sync now, and a mirror that fails or refuses shows as such"
