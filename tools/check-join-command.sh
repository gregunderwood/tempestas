#!/usr/bin/env bash
# tools/check-join-command.sh <join|refusals|rejoin|unused-login|earlier-agent|earlier-leader|earlier-server>
# Installs a leader from the packages, with its real mirror, broker and login helper, then runs nothing but the command
# Add hardware shows on Debian trixie machines that hold nothing of tempestas. join joins one; refusals shows each way it stops
# and that pasting again finishes the join; rejoin gives a reflashed machine its old node back; unused-login shows a login no
# machine connects with being removed. Releases are signed with a throwaway key, and a stand-in for GitHub serves them.
# The earlier parts mix in the last release that joined at /api/boxes: earlier-agent joins that release's agent to this
# checkout's leader; earlier-leader joins this checkout's agent to that release's leader; earlier-server upgrades that
# release's leader, then puts its server back on the upgraded database, as a rollback that could not revert leaves it.
# Codes and passwords are masked in what it prints. TEMPESTAS_CHECK_PACKAGES names a folder of packages built already.

set -euo pipefail
shopt -s inherit_errexit

HERE="$(cd "$(dirname "$0")/.." && pwd)"
USAGE="Usage: tools/check-join-command.sh <join|refusals|rejoin|unused-login|earlier-agent|earlier-leader|earlier-server>"
PART="${1:?$USAGE}"
PACKAGES_FOLDER="${TEMPESTAS_CHECK_PACKAGES:-}"
CHECK_NAME="tempestas-join-command-check-$$"
NETWORK="$CHECK_NAME-lan"
LEADER="$CHECK_NAME-leader"
DEBIAN_RELEASE=trixie
LEADER_DEPENDENCIES="postgresql mosquitto python3 gpgv curl sudo"
# What Raspberry Pi OS Lite has that the bare Debian image does not.
NEW_MACHINE_TOOLS="curl sudo"
PERSON=owner
FAKE_GITHUB_PORT=8700
FAKE_GITHUB_URL="http://127.0.0.1:$FAKE_GITHUB_PORT"
RELEASE_TAG=v99.0.0
CHECK_FOLDER=/srv/check
JOIN_URL=http://leader.local:8642/join
SERVED_FOLDER=/var/lib/tempestas-mirror/www
SERVED_KEYRING=$SERVED_FOLDER/tempestas-archive-keyring.gpg
AGENT_SETTINGS=/etc/tempestas/agent.env
SAVED_CONFIGURATION=/var/lib/tempestas/agent/node-config.json
SERVER_SETTINGS=/etc/tempestas/server.env
BROKER_LOGINS=/var/lib/mosquitto/dynamic-security.json
BROKER_LOG=/var/log/mosquitto/mosquitto.log
KEYRING_FILE=/usr/share/keyrings/tempestas-archive-keyring.gpg
WAIT_SECONDS=120
SHORT_LIFETIME_SECONDS=20
# The server gives every machine this long to say hello after it starts, before it removes a login.
RESTART_GRACE_SECONDS=90
FIRST_RELAY_PIN=17
SECOND_RELAY_PIN=27
TEMPERATURE_OFFSET=-0.4
MASK='[masked]'
LAST_RELEASE_BEFORE_MACHINES_API=v0.9.0
JOIN_PATH=api/machines/join
JOIN_PATH_OF_EARLIER_AGENTS=api/boxes/join

source "$HERE/tools/lib/console.sh"
source "$HERE/tools/lib/systemd-container.sh"
source "$HERE/tools/lib/fake-releases.sh"
source "$HERE/tools/lib/checkout-packages.sh"
source "$HERE/tools/lib/release-files.sh"

main() {
  trap 'remove_check_containers; rm -rf "${WORK:?}" "${KEYS:?}"' EXIT
  speak_machines_api
  gather_packages
  bring_in_earlier_packages
  publish_release
  start_leader
  case "$PART" in
    join) check_join ;;
    refusals) check_refusals ;;
    rejoin) check_rejoin ;;
    unused-login) check_unused_login ;;
    earlier-agent) check_earlier_agent ;;
    earlier-leader) check_earlier_leader ;;
    earlier-server) check_earlier_server ;;
  esac
  require_no_secret_kept
  echo
  echo "Every check passed."
}

fail() {
  echo "FAILED: $1" >&2
  exit 1
}

remove_check_containers() {
  docker ps -aq --filter "name=^$CHECK_NAME-" | xargs -r docker rm -f >/dev/null
  docker network rm "$NETWORK" >/dev/null 2>&1 || true
}

indent() {
  sed 's/^/    /'
}

remember_secret() {
  printf '%s\n' "$1" "${1//-/}" >>"$SECRETS_FILE"
}

mask_secrets() {
  python3 -uc 'import pathlib, sys
for line in sys.stdin:
    for secret in pathlib.Path(sys.argv[1]).read_text().split():
        line = line.replace(secret, sys.argv[2])
    print(line, end="")' "$SECRETS_FILE" "$MASK"
}

on_machine() {
  docker exec "$1" bash -euo pipefail -c "export DEBIAN_FRONTEND=noninteractive; $2"
}

wait_until() {
  local what="$1" attempt
  shift
  for attempt in $(seq "$WAIT_SECONDS"); do
    if "$@"; then
      return 0
    fi
    sleep 1
  done
  fail "$what did not happen within $WAIT_SECONDS s"
}

# The release

gather_packages() {
  mkdir -p "$RELEASE_FOLDER"
  if [ -n "$PACKAGES_FOLDER" ]; then
    cp "$PACKAGES_FOLDER"/*.deb "$RELEASE_FOLDER/"
  else
    say "Building the packages from this checkout"
    build_checkout_packages "$RELEASE_FOLDER"
  fi
  put_throwaway_key_in_keyring_package
}

# Every machine then trusts the key this check signs with, through the same package a real one trusts the release key by.
put_throwaway_key_in_keyring_package() {
  local package unpacked="$KEYS/keyring-package"
  package="$(find "$RELEASE_FOLDER" -name 'tempestas-archive-keyring_*.deb')"
  make_signing_key "$KEYS/release" "check release <release@tempestas.invalid>"
  make_signing_key "$KEYS/other" "someone else <other@tempestas.invalid>"
  GNUPGHOME="$KEYS/other" gpg --batch --yes --output "$WORK/other-keyring.gpg" --export
  dpkg-deb --raw-extract "$package" "$unpacked"
  GNUPGHOME="$KEYS/release" gpg --batch --yes --output "$unpacked$KEYRING_FILE" --export
  dpkg-deb --root-owner-group --build "$unpacked" "$package" >/dev/null
}

# An earlier part's packages take the place of this checkout's, so the leader and its mirror have only those to install.
bring_in_earlier_packages() {
  case "$PART" in
    earlier-agent) use_earlier_packages agent ;;
    earlier-leader)
      use_earlier_packages upgrade server mirror
      speak_earlier_machines_api
      ;;
    earlier-server)
      keep_checkout_server
      use_earlier_packages upgrade server mirror agent
      speak_earlier_machines_api
      ;;
  esac
}

use_earlier_packages() {
  local package earlier_folder="$WORK/$LAST_RELEASE_BEFORE_MACHINES_API"
  say "Downloading $LAST_RELEASE_BEFORE_MACHINES_API, checked against the release key, for its $*"
  fetch_release "$LAST_RELEASE_BEFORE_MACHINES_API" "$earlier_folder" "$HERE/$RELEASE_PUBLIC_KEY_PATH" 2>&1 | indent
  for package in "$@"; do
    rm "$RELEASE_FOLDER/tempestas-${package}"_*.deb
    find "$earlier_folder" -name "tempestas-${package}_*.deb" ! -name '*_arm64.deb' -exec cp {} "$RELEASE_FOLDER/" \;
  done
}

keep_checkout_server() {
  mkdir "$WORK/checkout"
  cp "$RELEASE_FOLDER"/tempestas-server_*_amd64.deb "$WORK/checkout/"
}

publish_release() {
  write_signed_index "$RELEASE_FOLDER" "$RELEASE_TAG" "$KEYS/release"
  list_releases_like_github "$WORK/github" "$FAKE_GITHUB_URL" "$RELEASE_TAG"
  chmod -R a+rX "$WORK"
}

# The machines

start_leader() {
  say "Installing a leader on $DEBIAN_RELEASE from the packages: server, broker, login helper, mirror and its own agent"
  build_systemd_image "$DEBIAN_RELEASE"
  docker network create "$NETWORK" >/dev/null
  start_machine "$LEADER" leader.local "$LEADER_DEPENDENCIES"
  run_broker_outside_host_apparmor "$LEADER"
  docker exec -d "$LEADER" python3 -m http.server --bind 127.0.0.1 --directory "$CHECK_FOLDER/github" "$FAKE_GITHUB_PORT"
  on_machine "$LEADER" "install -m 0644 $CHECK_FOLDER/mirror-settings /etc/default/tempestas-mirror
    echo 'tempestas-server tempestas-server/system select new' | debconf-set-selections
    apt-get install -y -qq --no-install-recommends -o Dpkg::Options::=--force-confold $(list_leader_packages) >/dev/null 2>&1" ||
    fail "the leader's packages did not install"
  on_machine "$LEADER" "systemctl start tempestas-mirror-sync.service"
  LEADER_ADDRESS="$(docker inspect --format '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' "$LEADER")"
  wait_until "the leader's own node" is_node_known leader
  echo "  It leads, serves $RELEASE_TAG from its own mirror, and its own node is called leader"
}

list_leader_packages() {
  local package
  for package in archive-keyring upgrade server mirror agent; do
    find "$RELEASE_FOLDER" -name "tempestas-${package}_*.deb" -printf "$CHECK_FOLDER/github/$RELEASE_TAG/%f "
  done
}

start_new_machine() {
  local name="$1"
  NEW_MACHINE="$CHECK_NAME-$name"
  start_machine "$NEW_MACHINE" "$name" "$NEW_MACHINE_TOOLS"
  ! on_machine "$NEW_MACHINE" "dpkg -l 'tempestas*' 2>/dev/null | grep -q ^ii" || fail "the new machine already holds a tempestas package"
}

start_machine() {
  local container="$1" lan_name="$2" tools="$3"
  boot_systemd_container "$container" "$DEBIAN_RELEASE" "$WORK" "$CHECK_FOLDER" \
    --hostname "${lan_name%%.*}" --network "$NETWORK" --network-alias "$lan_name" ||
    fail "systemd did not finish booting on $lan_name"
  on_machine "$container" "apt-get update -qq && apt-get install -y -qq $tools >/dev/null 2>&1
    useradd --create-home --shell /bin/bash $PERSON
    echo '$PERSON ALL=(ALL) NOPASSWD: ALL' >/etc/sudoers.d/$PERSON"
}

# As a person would: the one line, in their own shell, with the sudo the command itself carries.
paste_on() {
  local container="$1" command="$2"
  echo "  owner@${container#"$CHECK_NAME"-}:~\$ $command" | mask_secrets
  docker exec --user "$PERSON" --workdir "/home/$PERSON" "$container" bash -c "$command" 2>&1 | mask_secrets | indent
}

paste_until_joined() {
  local container="$1" command="$2"
  paste_on "$container" "$command" || fail "the command did not join ${container#"$CHECK_NAME"-}"
  remember_secret "$(read_agent_password "$container")"
}

read_agent_password() {
  on_machine "$1" "sed -n 's/^MQTT_PASSWORD=//p' $AGENT_SETTINGS"
}

# The leader, through the same API the web app uses

speak_machines_api() {
  MACHINES_PATH=machines
  ADDED_MACHINE_FIELD=machine
}

speak_earlier_machines_api() {
  MACHINES_PATH=boxes
  ADDED_MACHINE_FIELD=box
}

call_leader() {
  local method="$1" path="$2" body="${3:-}"
  ANSWER_STATUS="$(curl -sS --max-time 90 -o "$ANSWER_FILE" -w '%{http_code}' -X "$method" \
    -H 'Content-Type: application/json' ${body:+--data "$body"} "http://$LEADER_ADDRESS:7000/api/$path")"
}

read_leader() {
  call_leader GET "$1" 2>/dev/null && [ "$ANSWER_STATUS" = 200 ] && jq -r "${@:2}" "$ANSWER_FILE"
}

expect_leader_answers() {
  local expected_status="$1"
  shift
  call_leader "$@"
  [ "$ANSWER_STATUS" = "$expected_status" ] || fail "$1 $2 answered $ANSWER_STATUS: $(mask_secrets <"$ANSWER_FILE")"
}

add_machine() {
  local name="$1" replaces_node="${2:-false}"
  expect_leader_answers 201 POST "$MACHINES_PATH" "{\"name\":\"$name\",\"kind\":\"agent\",\"replacesNode\":$replaces_node}"
  ADDED_MACHINE_ID="$(jq -r ".$ADDED_MACHINE_FIELD.id" "$ANSWER_FILE")"
  JOIN_COMMAND="$(jq -r .command "$ANSWER_FILE")"
  remember_secret "$(jq -r .code "$ANSWER_FILE")"
}

read_node() {
  local name="$1" field="$2"
  read_leader nodes --arg name "$name" ".[] | select(.slug == \$name) | $field"
}

is_node_known() {
  [ -n "$(read_node "$1" .id)" ]
}

is_node() {
  [ "$(read_node "$1" "$2")" = "$3" ]
}

count_waiting_machines() {
  read_leader "$MACHINES_PATH" length
}

is_nobody_waiting() {
  [ "$(count_waiting_machines)" = 0 ]
}

list_node_logins() {
  on_machine "$LEADER" "python3 -c 'import json
print(*sorted(client[\"username\"] for client in json.load(open(\"$BROKER_LOGINS\"))[\"clients\"] if not client[\"username\"].startswith(\"tempestas\")))'"
}

has_no_login() {
  ! [[ " $(list_node_logins) " == *" $1 "* ]]
}

expect_waiting_machine_gone() {
  wait_until "the waiting machine leaving the leader's list" is_nobody_waiting
}

shorten_lifetime() {
  local setting="$1" seconds="$2"
  on_machine "$LEADER" "sed -i '/^$setting=/d' $SERVER_SETTINGS && echo '$setting=$seconds' >>$SERVER_SETTINGS"
  restart_server
}

restore_lifetime() {
  on_machine "$LEADER" "sed -i '/^$1=/d' $SERVER_SETTINGS"
  restart_server
}

restart_server() {
  on_machine "$LEADER" "systemctl restart tempestas-server.service"
  wait_until "the leader's server coming back" is_node_known leader
  wait_until "the leader leading again" is_leading
}

is_leading() {
  [ "$(read_leader "$MACHINES_PATH/kinds" '.[] | select(.kind == "agent") | .unavailableReason')" = null ]
}

# join

check_join() {
  say "Adding greenhouse on the leader, with no setting changed there"
  is_leading || fail "Add hardware is not on: $(read_leader "$MACHINES_PATH/kinds" '.[0].unavailableReason')"
  echo "  Add hardware is on, because the leader's own mirror serves $JOIN_URL"
  add_machine greenhouse
  echo "  $JOIN_COMMAND" | mask_secrets

  start_new_machine greenhouse
  check_cut_short_download_runs_nothing
  say "Pasting it on a machine that holds nothing of tempestas"
  paste_until_joined "$NEW_MACHINE" "$JOIN_COMMAND"
  expect_joined_bare "$NEW_MACHINE" greenhouse
  check_what_the_machine_holds
}

check_cut_short_download_runs_nothing() {
  local code="${JOIN_COMMAND##* }"
  say "Losing the connection half-way through the script"
  on_machine "$NEW_MACHINE" "curl -fsS $JOIN_URL | head -c 6000 | sh -s -- $code" >/dev/null 2>&1 && fail "half a script ran"
  on_machine "$NEW_MACHINE" "! test -e $KEYRING_FILE && ! test -e /etc/apt/sources.list.d/tempestas.sources && ! test -e /usr/lib/tempestas" ||
    fail "half a script changed the machine"
  echo "  The shell refuses it whole, and the machine is as it was"
}

expect_joined_bare() {
  local container="$1" name="$2"
  wait_until "$name being admitted" is_node "$name" .status admitted
  wait_until "$name being online" is_node "$name" .online true
  expect_waiting_machine_gone
  is_node "$name" '.configuration.runningRevision' null || fail "$name runs a configuration nobody sent it"
  on_machine "$container" "journalctl -u tempestas-agent --no-pager -o cat | grep 'no GPIO lines configured: this agent cannot drive a pin at all' >/dev/null" ||
    fail "$name's agent does not say it holds no line"
}

check_what_the_machine_holds() {
  say "What the machine now holds"
  on_machine "$NEW_MACHINE" "stat -c '%a %U:%G %n' $AGENT_SETTINGS && sed 's/PASSWORD=.*/PASSWORD=$MASK/' $AGENT_SETTINGS && cat /etc/apt/sources.list.d/tempestas.sources" | indent
  [ "$(on_machine "$NEW_MACHINE" "stat -c '%a %U' $AGENT_SETTINGS")" = "600 root" ] || fail "$AGENT_SETTINGS is not root's alone"
  on_machine "$NEW_MACHINE" "! test -e /etc/tempestas/agent.toml && ! test -e $SAVED_CONFIGURATION" ||
    fail "joining gave the machine an agent.toml or a configuration"
  is_node greenhouse .zoneId null || fail "joining put greenhouse in a zone"
  is_node greenhouse .deviceCount 0 || fail "joining gave greenhouse a device"
  echo "  No agent.toml and no configuration; on the leader greenhouse is admitted, in no zone, with no device,"
  echo "  and its agent says: no GPIO lines configured: this agent cannot drive a pin at all"
}

# refusals

check_refusals() {
  local good_command
  start_new_machine greenhouse
  check_mistyped_code
  check_leader_out_of_reach_of_curl

  say "A mirror whose key is not the one the command names"
  add_machine greenhouse
  good_command="$JOIN_COMMAND"
  on_machine "$LEADER" "cp -p $SERVED_KEYRING /root/kept-keyring.gpg && cat $CHECK_FOLDER/other-keyring.gpg >$SERVED_KEYRING"
  expect_paste_stops "$NEW_MACHINE" "$good_command" "is not the one this command expects"
  on_machine "$NEW_MACHINE" "! test -e $KEYRING_FILE" || fail "the machine trusts a key it refused"
  on_machine "$LEADER" "cat /root/kept-keyring.gpg >$SERVED_KEYRING"

  check_other_key_on_the_machine "$good_command"

  say "A package list changed after it was signed"
  on_machine "$LEADER" "cp -p $SERVED_FOLDER/release/Packages /root/kept-Packages && sed -i '0,/^Version: /s//Version: 9/' $SERVED_FOLDER/release/Packages"
  expect_paste_stops "$NEW_MACHINE" "$good_command" "apt did not accept the leader's package list"
  on_machine "$NEW_MACHINE" "! dpkg -s tempestas-agent >/dev/null 2>&1" || fail "the machine installed from a changed list"
  on_machine "$LEADER" "cat /root/kept-Packages >$SERVED_FOLDER/release/Packages"

  say "The leader's server out of reach, with its mirror still up"
  on_machine "$LEADER" "systemctl stop tempestas-server.service"
  expect_paste_stops "$NEW_MACHINE" "$good_command" "The code was not used"
  on_machine "$LEADER" "systemctl start tempestas-server.service"
  wait_until "the leader leading again" is_leading

  check_cancelled_and_expired_codes

  require_code_not_spent
  say "The first command again, now that everything it met is put right"
  paste_until_joined "$NEW_MACHINE" "$good_command"
  expect_joined_bare "$NEW_MACHINE" greenhouse

  check_used_code "$good_command"
  check_machines_that_may_not_join
}

expect_paste_stops() {
  local container="$1" command="$2" expected_reason="$3" output
  if output="$(paste_on "$container" "$command")"; then
    fail "the command did not stop: $output"
  fi
  echo "$output"
  grep -qF "$expected_reason" <<<"$output" || fail "it did not say why: $expected_reason"
  has_no_login attic || fail "a refused command left a login"
}

require_code_not_spent() {
  on_machine "$NEW_MACHINE" "! test -e $AGENT_SETTINGS" || fail "a refused command left the machine a login"
  has_no_login greenhouse || fail "a refused command made a login on the broker"
}

check_mistyped_code() {
  say "A code with a character no code has, and one that was never made"
  expect_paste_stops "$NEW_MACHINE" "curl -fsS $JOIN_URL | sudo sh -s -- 7K3M-9QWX-2PRU" "that is not a join code"
  on_machine "$NEW_MACHINE" "! test -e $KEYRING_FILE" || fail "a mistyped code changed the machine"
  expect_paste_stops "$NEW_MACHINE" "curl -fsS $JOIN_URL | sudo sh -s -- 7K3M-9QWX-2PRT" "That join code does not work"
  on_machine "$NEW_MACHINE" "apt-get purge -y -qq 'tempestas*' >/dev/null 2>&1 && rm -rf $KEYRING_FILE /etc/apt/sources.list.d/tempestas.sources /var/lib/apt/lists/*"
  echo "  (taking the packages off again, so the next refusals meet a machine that holds nothing)"
}

check_leader_out_of_reach_of_curl() {
  say "The leader's mirror out of reach"
  on_machine "$LEADER" "systemctl stop tempestas-mirror-http.service"
  paste_on "$NEW_MACHINE" "curl -fsS $JOIN_URL | sudo sh -s -- 7K3M-9QWX-2PRT" || true
  on_machine "$NEW_MACHINE" "! test -e $KEYRING_FILE" || fail "an unreachable leader changed the machine"
  on_machine "$LEADER" "systemctl start tempestas-mirror-http.service"
  wait_until "Add hardware being on again" is_leading
  echo "  curl says so itself, and there is nothing for sudo to run"
}

check_other_key_on_the_machine() {
  local good_command="$1"
  say "A machine that already trusts another key"
  on_machine "$NEW_MACHINE" "install -D -m 0644 $CHECK_FOLDER/other-keyring.gpg $KEYRING_FILE"
  expect_paste_stops "$NEW_MACHINE" "$good_command" "the key already on this machine"
  on_machine "$NEW_MACHINE" "cmp -s $CHECK_FOLDER/other-keyring.gpg $KEYRING_FILE" || fail "the command replaced the key the machine had"
  on_machine "$NEW_MACHINE" "! test -e /etc/apt/sources.list.d/tempestas.sources" || fail "the machine reads releases it cannot check"
  [ "$(count_waiting_machines)" = 1 ] || fail "a machine with another key spent the code"
  on_machine "$NEW_MACHINE" "rm $KEYRING_FILE"
}

check_cancelled_and_expired_codes() {
  say "A code cancelled on the leader"
  add_machine attic
  expect_leader_answers 204 DELETE "$MACHINES_PATH/$ADDED_MACHINE_ID"
  expect_paste_stops "$NEW_MACHINE" "$JOIN_COMMAND" "That join code does not work"

  say "A code that has expired, with its 15 minutes shortened to $SHORT_LIFETIME_SECONDS s"
  shorten_lifetime TEMPESTAS_JOIN_CODE_LIFETIME_SECONDS "$SHORT_LIFETIME_SECONDS"
  add_machine attic
  sleep "$((SHORT_LIFETIME_SECONDS + 1))"
  expect_paste_stops "$NEW_MACHINE" "$JOIN_COMMAND" "That join code does not work"
  restore_lifetime TEMPESTAS_JOIN_CODE_LIFETIME_SECONDS
}

check_used_code() {
  local spent_command="$1" settings_checksum
  say "A code that was used, on the machine it joined"
  settings_checksum="$(on_machine "$NEW_MACHINE" "sha256sum $AGENT_SETTINGS")"
  expect_paste_stops "$NEW_MACHINE" "$spent_command" "That join code does not work"
  [ "$(on_machine "$NEW_MACHINE" "sha256sum $AGENT_SETTINGS")" = "$settings_checksum" ] || fail "a used code changed the machine's login"
  is_node greenhouse .online true || fail "a used code disturbed greenhouse"
}

check_machines_that_may_not_join() {
  say "A machine that already leads a system"
  add_machine attic
  expect_paste_stops "$LEADER" "$JOIN_COMMAND" "it leads a tempestas system"

  say "A machine whose agent is set up by hand"
  on_machine "$NEW_MACHINE" "touch /etc/tempestas/agent.toml"
  expect_paste_stops "$NEW_MACHINE" "$JOIN_COMMAND" "its agent is set up by hand"
  on_machine "$NEW_MACHINE" "rm /etc/tempestas/agent.toml"
  [ "$(count_waiting_machines)" = 1 ] || fail "a machine that may not join spent a code"
  expect_leader_answers 204 DELETE "$MACHINES_PATH/$ADDED_MACHINE_ID"
  echo "  Neither spent the code, and neither has a login for attic"
}

# rejoin

check_rejoin() {
  local old_machine bystander_machine node_before bystander_connections
  say "Joining two machines: pumphouse, which stays as it is throughout, and greenhouse"
  bystander_machine="$(join_simulated_machine pumphouse pumphouse)"
  old_machine="$(join_simulated_machine old-greenhouse greenhouse)"
  give_greenhouse_a_history "$old_machine"
  node_before="$(describe_greenhouse)"
  echo "  greenhouse as the leader knows it:"
  indent <<<"$node_before"
  bystander_connections="$(count_connections pumphouse)"

  check_name_is_held
  say "Its card is reflashed: a blank machine, while the old one is still running"
  start_new_machine greenhouse
  simulate_board_on "$NEW_MACHINE"
  add_machine greenhouse true
  paste_until_joined "$NEW_MACHINE" "$JOIN_COMMAND"
  wait_until "greenhouse being online again" is_node greenhouse .online true
  expect_waiting_machine_gone

  check_order_of_the_handover "$old_machine"
  check_node_kept_what_it_had "$node_before"
  check_new_machine_holds_no_line_until_sent
  [ "$(count_connections pumphouse)" = "$bystander_connections" ] || fail "pumphouse was disconnected"
  is_node pumphouse .online true || fail "pumphouse is offline"
  on_machine "$bystander_machine" "systemctl is-active --quiet tempestas-agent"
  echo "  pumphouse kept its one broker connection through all of it"
  check_configured_machine_may_not_join
}

check_configured_machine_may_not_join() {
  local settings_checksum
  say "Pasting another machine's command on greenhouse, now that it runs its leader's configuration"
  settings_checksum="$(on_machine "$NEW_MACHINE" "sha256sum $AGENT_SETTINGS $SAVED_CONFIGURATION")"
  add_machine attic
  expect_paste_stops "$NEW_MACHINE" "$JOIN_COMMAND" "it already runs as a node"
  [ "$(on_machine "$NEW_MACHINE" "sha256sum $AGENT_SETTINGS $SAVED_CONFIGURATION")" = "$settings_checksum" ] || fail "a refused command changed greenhouse"
  is_node greenhouse .online true || fail "a refused command disturbed greenhouse"
  read_leader "$MACHINES_PATH" '.[] | "  waiting on the leader: \(.name), \(.state)"'
  [ "$(read_leader "$MACHINES_PATH" '.[0].state')" = awaiting-command ] || fail "a machine that may not join spent the code"
  expect_leader_answers 204 DELETE "$MACHINES_PATH/$ADDED_MACHINE_ID"
  echo "  The code was not spent, attic has no login, and greenhouse is as it was"
}

# Its own subshell, so what it prints goes to the terminal and only the container's name is answered.
join_simulated_machine() {
  local lan_name="$1" node_name="$2"
  {
    start_new_machine "$lan_name"
    simulate_board_on "$NEW_MACHINE"
    add_machine "$node_name"
    paste_until_joined "$NEW_MACHINE" "$JOIN_COMMAND" >/dev/null
    expect_joined_bare "$NEW_MACHINE" "$node_name"
    echo "  $node_name joined"
  } >&2
  echo "$NEW_MACHINE"
}

give_greenhouse_a_history() {
  local container="$1" node_id zone_id
  say "Giving greenhouse a zone, two relays, a sensor, a calibration and some readings"
  node_id="$(read_node greenhouse .id)"
  zone_id="$(read_leader zones '.[0].id')"
  if [ "$zone_id" = null ]; then
    expect_leader_answers 201 POST zones '{"slug":"glass","displayName":"Glass","timezone":"Etc/UTC"}'
    zone_id="$(jq -r .id "$ANSWER_FILE")"
  fi
  expect_leader_answers 200 PUT "nodes/$node_id" "{\"zoneId\":\"$zone_id\",\"sensorSettings\":{\"kind\":\"scd4x\"}}"
  add_relay Fan "$FIRST_RELAY_PIN"
  add_relay Heater "$SECOND_RELAY_PIN"
  send_configuration "$container"
  wait_until "greenhouse running its configuration" is_node greenhouse .configuration.isUpToDate true
  wait_until "greenhouse's first reading" has_reading
  expect_leader_answers 200 PUT "nodes/$node_id/calibrations/$(read_sensor_id)/temperature" "{\"offset\":$TEMPERATURE_OFFSET}"
}

add_relay() {
  expect_leader_answers 201 POST devices \
    "{\"nodeId\":\"greenhouse\",\"name\":\"$1\",\"gpio\":$2,\"onLevel\":0,\"onDelayDuration\":0,\"isOnWhenCutOff\":false}"
}

# An agent refuses a configuration until it has heard the leader's heartbeat.
send_configuration() {
  local container="$1" node_id confirmed
  wait_until "the machine hearing its leader" has_heard_leader "$container"
  node_id="$(read_node greenhouse .id)"
  confirmed="$(read_node greenhouse '.configuration | {sensor, lines: [.lines[] | {pin, failsafe}], deadManS: .deadMan.chosenS} | tojson')"
  expect_leader_answers 202 POST "nodes/$node_id/configuration" "$confirmed"
}

has_heard_leader() {
  on_machine "$1" "journalctl -u tempestas-agent --no-pager -o cat | grep 'bound to controller' >/dev/null"
}

read_sensor_id() {
  read_leader readings/latest '[.[] | select(.nodeId == "greenhouse")][0].sensorId'
}

has_reading() {
  [ "$(read_leader readings/latest '[.[] | select(.nodeId == "greenhouse")] | length')" -gt 0 ]
}

describe_greenhouse() {
  read_node greenhouse '"node id     \(.id)\nzone        \(.zoneId)\nstatus      \(.status)"'
  read_leader devices '[.[] | select(.nodeId == "greenhouse")] | sort_by(.gpio)[] | "relay       \(.name) on GPIO \(.gpio), \(.id)"'
  read_leader calibrations '.[] | select(.nodeId == "greenhouse") | "calibration \(.metric) \(.offset)"'
}

check_name_is_held() {
  say "Adding a machine called greenhouse again, without saying it replaces the one that is there"
  call_leader POST "$MACHINES_PATH" '{"name":"greenhouse","kind":"agent"}'
  [ "$ANSWER_STATUS" = 409 ] || fail "the leader answered $ANSWER_STATUS"
  jq -r '"  409 \(.code): \(.message)"' "$ANSWER_FILE"
}

count_connections() {
  on_machine "$LEADER" "grep -c 'New client connected.*as tempestas-$1 ' $BROKER_LOG"
}

check_order_of_the_handover() {
  local old_machine="$1" old_address
  say "What the broker saw: the old machine cut off, then the new one let in"
  old_address="$(docker inspect --format '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' "$old_machine")"
  NEW_ADDRESS="$(docker inspect --format '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' "$NEW_MACHINE")"
  print_handover "$old_address" "$NEW_ADDRESS" | indent
  is_old_machine_cut_off_first "$old_address" "$NEW_ADDRESS" || fail "the new machine was let in before the old one was cut off"
  wait_until "the old machine being refused" is_refused_by_broker "$old_machine"
  on_machine "$old_machine" "journalctl -u tempestas-agent --no-pager -o cat | grep 'connect refused' | tail -n 1" | sed 's/^/    the old machine: /'
  on_machine "$LEADER" "journalctl -u tempestas-server --no-pager -o cat | grep 'replaced the machine that was there' | tail -n 1" |
    sed -e 's/\x1b\[[0-9;]*m//g' -e 's/^/    the leader:  /'
}

print_handover() {
  on_machine "$LEADER" "cat $BROKER_LOG" | python3 "$HERE/tools/lib/print-broker-handover.py" greenhouse "$1" "$2"
}

# Once the new machine is in, the old one is never let in again, and a close stands between them.
is_old_machine_cut_off_first() {
  local events last_old first_new last_close
  events="$(print_handover "$1" "$2" | cat -n)"
  last_old="$(grep 'let in the old machine' <<<"$events" | tail -n 1 | awk '{ print $1 }')"
  first_new="$(grep 'let in the new machine' <<<"$events" | head -n 1 | awk '{ print $1 }')"
  last_close="$(awk -v before="$first_new" '/closed/ && $1 < before { line = $1 } END { print line }' <<<"$events")"
  [ "$last_old" -lt "$last_close" ] && [ "$last_close" -lt "$first_new" ]
}

is_refused_by_broker() {
  on_machine "$1" "journalctl -u tempestas-agent --no-pager -o cat | grep 'connect refused' >/dev/null"
}

check_node_kept_what_it_had() {
  local node_before="$1" node_after
  say "What greenhouse kept"
  node_after="$(describe_greenhouse)"
  indent <<<"$node_after"
  [ "$node_after" = "$node_before" ] || fail "replacing the machine changed the node"
  has_reading || fail "replacing the machine lost the readings"
  echo "  The same node, zone, relays and calibration, and its readings are still there"
}

check_new_machine_holds_no_line_until_sent() {
  say "The new machine's relays"
  is_node greenhouse .configuration.runningRevision null || fail "the new machine runs a configuration nobody sent it"
  on_machine "$NEW_MACHINE" "! test -e $SAVED_CONFIGURATION
    journalctl -u tempestas-agent --no-pager -o cat | grep 'no GPIO lines configured' | tail -n 1" | indent
  sleep 5
  is_node greenhouse .configuration.runningRevision null || fail "the leader sent a configuration by itself"
  send_configuration "$NEW_MACHINE"
  wait_until "the new machine running the configuration" is_node greenhouse .configuration.isUpToDate true
  on_machine "$NEW_MACHINE" "journalctl -u tempestas-agent --no-pager -o cat | grep 'gpio=simulated gpio (2 lines)' | tail -n 1" | indent
  echo "  It held none until the configuration was sent from the leader, and then the two greenhouse has"
}

# unused-login

check_unused_login() {
  local bystander_machine
  say "Joining pumphouse, which must keep its login throughout"
  bystander_machine="$(join_simulated_machine pumphouse pumphouse)"
  start_new_machine greenhouse
  keep_agent_from_starting
  shorten_lifetime TEMPESTAS_UNUSED_LOGIN_LIFETIME_SECONDS "$SHORT_LIFETIME_SECONDS"
  echo "  The leader's 15 minutes are shortened to $SHORT_LIFETIME_SECONDS s, by a setting that can only shorten them"
  sleep "$RESTART_GRACE_SECONDS"

  say "A machine that uses its code and is never heard from: its agent is kept from starting, as if the power went then"
  use_code_and_go_silent
  watch_login_go

  say "The same, with the leader's server restarted in between"
  use_code_and_go_silent
  restart_server
  echo "  The server is back; every machine gets $RESTART_GRACE_SECONDS s from its start to say hello"
  watch_login_go
  on_machine "$bystander_machine" "systemctl is-active --quiet tempestas-agent"
  is_node pumphouse .online true || fail "pumphouse went offline"

  say "The same machine again, with a new code and its agent free to start"
  on_machine "$NEW_MACHINE" "rm -r /etc/systemd/system/tempestas-agent.service.d && systemctl daemon-reload"
  add_machine greenhouse
  paste_until_joined "$NEW_MACHINE" "$JOIN_COMMAND"
  expect_joined_bare "$NEW_MACHINE" greenhouse
  sleep "$((SHORT_LIFETIME_SECONDS + 5))"
  ! has_no_login greenhouse || fail "the login of a machine that said hello was removed"
  echo "  It said hello in time, and $((SHORT_LIFETIME_SECONDS + 5)) s later still has its login"
}

keep_agent_from_starting() {
  on_machine "$NEW_MACHINE" "mkdir -p /etc/systemd/system/tempestas-agent.service.d
    printf '[Unit]\nConditionPathExists=/never\n' >/etc/systemd/system/tempestas-agent.service.d/never.conf"
}

use_code_and_go_silent() {
  add_machine greenhouse
  paste_until_joined "$NEW_MACHINE" "$JOIN_COMMAND"
  echo "  logins on the broker: $(list_node_logins)"
  ! has_no_login greenhouse || fail "greenhouse was given no login"
  read_leader "$MACHINES_PATH" '.[] | "  waiting on the leader: \(.name), \(.state), its login removed at \(.expiresAt)"'
}

watch_login_go() {
  wait_until "greenhouse's login being removed" has_no_login greenhouse
  expect_waiting_machine_gone
  echo "  logins on the broker: $(list_node_logins)"
  ! has_no_login pumphouse || fail "removing greenhouse's login took pumphouse's"
  on_machine "$LEADER" "journalctl -u tempestas-server --no-pager -o cat | grep -i 'greenhouse' | tail -n 1" |
    sed -e 's/\x1b\[[0-9;]*m//g' -e 's/^/  the leader: /'
}

# earlier-agent

check_earlier_agent() {
  start_new_machine greenhouse
  say "Pasting the command, which installs $LAST_RELEASE_BEFORE_MACHINES_API's agent from this checkout's leader"
  add_machine greenhouse
  paste_until_joined "$NEW_MACHINE" "$JOIN_COMMAND"
  expect_joined_bare "$NEW_MACHINE" greenhouse
  require_agent_joins_at "$NEW_MACHINE" "$JOIN_PATH_OF_EARLIER_AGENTS"
  check_used_code "$JOIN_COMMAND"
}

# earlier-leader

check_earlier_leader() {
  start_new_machine greenhouse
  require_leader_has_no_address "$JOIN_PATH"
  say "Pasting the command, which installs this checkout's agent from $LAST_RELEASE_BEFORE_MACHINES_API's leader"
  add_machine greenhouse
  paste_until_joined "$NEW_MACHINE" "$JOIN_COMMAND"
  expect_joined_bare "$NEW_MACHINE" greenhouse
  require_agent_joins_at "$NEW_MACHINE" "$JOIN_PATH"
  check_used_code "$JOIN_COMMAND"
}

require_agent_joins_at() {
  local container="$1" join_path="$2"
  on_machine "$container" "grep -qF 'JOIN_PATH = \"/$join_path\"' /usr/lib/tempestas/agent/tempestas_agent/join.py" ||
    fail "the agent that joined does not ask at /$join_path"
  echo "  The agent that joined is $(read_package_version "$container" agent), which asks at /$join_path"
}

read_package_version() {
  on_machine "$1" "dpkg-query -W -f '\${Version}' tempestas-$2"
}

require_leader_has_no_address() {
  expect_leader_answers 404 POST "${1#api/}" '{"code":"7K3M-9QWX-2PRT"}'
  echo "  The leader is $(read_package_version "$LEADER" server): $(jq -r .message "$ANSWER_FILE")"
}

# earlier-server

check_earlier_server() {
  local earlier_version
  earlier_version="$(read_package_version "$LEADER" server)"
  say "Leaving attic waiting on $earlier_version"
  add_machine attic
  upgrade_to_checkout_server
  put_earlier_server_back "$earlier_version"

  say "The machine that has waited through both"
  [ "$(read_leader "$MACHINES_PATH" '.[].name')" = attic ] || fail "attic is not waiting on the earlier server"
  read_leader "$MACHINES_PATH" '.[] | "  waiting on the leader: \(.name), \(.state)"'
  expect_leader_answers 204 DELETE "$MACHINES_PATH/$ADDED_MACHINE_ID"
  is_nobody_waiting || fail "the earlier server did not cancel attic"
  echo "  Cancelled, and nobody is waiting"

  say "Adding greenhouse on the earlier server, and joining it"
  add_machine greenhouse
  start_new_machine greenhouse
  paste_until_joined "$NEW_MACHINE" "$JOIN_COMMAND"
  expect_joined_bare "$NEW_MACHINE" greenhouse
  check_used_code "$JOIN_COMMAND"
}

upgrade_to_checkout_server() {
  say "Upgrading its server to this checkout's, which migrates the database"
  install_server_from "$CHECK_FOLDER/checkout"
  speak_machines_api
  wait_until "the leader leading again" is_leading
  [ "$(read_leader "$MACHINES_PATH" '.[].name')" = attic ] || fail "attic is not waiting on the upgraded server"
  echo "  Now $(read_package_version "$LEADER" server), and attic still waits"
  list_waiting_relations | indent
}

# With no revert first, as a rollback whose revert fails leaves it.
put_earlier_server_back() {
  local earlier_version="$1"
  say "Putting $earlier_version's server back, with the database left as it is"
  install_server_from "$CHECK_FOLDER/$LAST_RELEASE_BEFORE_MACHINES_API"
  speak_earlier_machines_api
  [ "$(read_package_version "$LEADER" server)" = "$earlier_version" ] || fail "the earlier server is not back"
  is_table_renamed || fail "the database was migrated back, so this shows nothing"
  (wait_until "the leader leading again" is_leading) || {
    show_server_errors
    exit 1
  }
  echo "  $earlier_version runs and leads, and the table keeps its new name"
}

install_server_from() {
  on_machine "$LEADER" "apt-get install -y -qq --no-install-recommends --allow-downgrades -o Dpkg::Options::=--force-confold \
    $1/tempestas-server_*_amd64.deb >/root/server-install.log 2>&1" ||
    { on_machine "$LEADER" "tail -n 40 /root/server-install.log; journalctl -u tempestas-server --no-pager -o cat | tail -n 20" | mask_secrets | indent >&2
      fail "the server did not install"; }
}

show_server_errors() {
  on_machine "$LEADER" "journalctl -u tempestas-server --no-pager -o cat | grep -E 'failed|ERROR' | tail -n 3" |
    sed -e 's/\x1b\[[0-9;]*m//g' -e 's/^/    the leader: /' >&2
}

list_waiting_relations() {
  on_machine "$LEADER" "sudo -u postgres psql -At -F ' ' -d tempestas -c \"SELECT table_name, lower(table_type) FROM information_schema.tables WHERE table_name LIKE 'waiting%' ORDER BY table_name\""
}

is_table_renamed() {
  list_waiting_relations | grep -qxF 'waiting_machines base table'
}

# Every part ends here

require_no_secret_kept() {
  local container machine
  say "Looking for the codes and passwords in every machine's journal"
  while read -r container; do
    machine="${container#"$CHECK_NAME"-}"
    [ "$(count_secrets_in_journal "$container")" = 0 ] || fail "$machine's journal holds a code or a password"
    echo "  none in $machine's"
  done < <(docker ps --filter "name=^$CHECK_NAME-" --format '{{.Names}}')
  echo "  (sudo logs the line it runs, so a new machine's own journal keeps the one-time code there, spent)"
}

# sudo's own record of the pasted line is left out, and said so.
count_secrets_in_journal() {
  on_machine "$1" "journalctl --no-pager -o cat" >"$KEYS/journal"
  [ -s "$KEYS/journal" ] || fail "$1's journal could not be read"
  grep -v 'COMMAND=/' "$KEYS/journal" | grep -cFf "$SECRETS_FILE" || true
}

case "$PART" in
  join | refusals | rejoin | unused-login | earlier-agent | earlier-leader | earlier-server) ;;
  *)
    echo "$USAGE" >&2
    exit 1
    ;;
esac

# Keys and secrets apart from the shared folder, which the containers read.
WORK="$(mktemp -d)"
KEYS="$(mktemp -d)"
RELEASE_FOLDER="$WORK/github/$RELEASE_TAG"
SECRETS_FILE="$KEYS/secrets"
ANSWER_FILE="$KEYS/answer.json"
ANSWER_STATUS=""
touch "$SECRETS_FILE"
cat >"$WORK/mirror-settings" <<SETTINGS
TEMPESTAS_MIRROR_PORT=8642
TEMPESTAS_MIRROR_PRERELEASES=no
TEMPESTAS_MIRROR_RELEASES_URL=$FAKE_GITHUB_URL/releases.json
TEMPESTAS_MIRROR_DOWNLOADS_URL=$FAKE_GITHUB_URL/
SETTINGS

main
