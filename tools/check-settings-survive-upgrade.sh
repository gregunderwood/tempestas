#!/usr/bin/env bash
# tools/check-settings-survive-upgrade.sh <audit|fresh-install|upgrade>...
# Installs a controller on Debian trixie under systemd, with no route out. audit searches one installed from the newest
# release for a stored name that says box; fresh-install answers the install's questions, joins and removes with this
# checkout's packages, and fails on a message that says box; upgrade takes the newest release to this checkout and fails
# on a changed setting, or on a broker-login helper that no longer answers. Names are printed, never values. The Gate
# workflow runs fresh-install alone. Run upgrade by hand for a packaging change that should keep every setting: it also
# fails on a setting or broker permission changed on purpose.
# TEMPESTAS_CHECK_PACKAGES names a folder of packages built already, and TEMPESTAS_CHECK_EARLIER_RELEASE another release
# than the newest.

set -euo pipefail
shopt -s inherit_errexit

HERE="$(cd "$(dirname "$0")/.." && pwd)"
USAGE="Usage: tools/check-settings-survive-upgrade.sh <audit|fresh-install|upgrade>..."
PACKAGES_FOLDER="${TEMPESTAS_CHECK_PACKAGES:-}"
EARLIER_RELEASE="${TEMPESTAS_CHECK_EARLIER_RELEASE:-}"
CHECK_NAME="tempestas-settings-check-$$"
NETWORK="$CHECK_NAME-lan"
DEBIAN_RELEASE=trixie
CONTROLLER_IMAGE_VARIANT="$DEBIAN_RELEASE-controller"
# Installed in the image, so each controller starts quickly and needs no route out.
CONTROLLER_DEPENDENCIES="postgresql mosquitto python3 gpgv"
CONTROLLER_NAME=greenhouse
CHECK_FOLDER=/srv/check
INSTALL_LOG=/var/log/check-install.log
BROKER_LOGIN_BENCH=/usr/lib/tempestas/broker-logins/bench
SERVER_SETTINGS=/etc/tempestas/server.env
UNREACHABLE_BROKER=mqtt://127.0.0.1:1
NEW_SYSTEM_ANSWER=2
JOIN_ANSWER=1
RELAY_PIN=17
WAIT_SECONDS=120
# What the helper of v0.9.0 and earlier writes; the server finds its answer by the request's id and never reads this.
KNOWN_STORED_NAME='"box" in /var/lib/tempestas-broker-logins/status.json'
# apt's and dpkg's own progress, which says nothing of tempestas.
PACKAGE_MANAGER_PROGRESS='^(Reading|Building|Solving|Selecting|Preparing|Unpacking|Get:|Created symlink|Removing|Removed .*/etc/systemd|Purging|Note, |N: |W: |Summary|  Upgrading|  Installing|  Space|[(]Reading)|^ *$'

source "$HERE/tools/lib/console.sh"
source "$HERE/tools/lib/systemd-container.sh"
source "$HERE/tools/lib/release-files.sh"
source "$HERE/tools/lib/checkout-packages.sh"

main() {
  local mode
  require_known_modes "$@"
  trap 'remove_check_containers; rm -rf "${WORK:?}"' EXIT
  build_controller_image
  for mode in "$@"; do
    case "$mode" in
      audit) audit_earlier_release ;;
      fresh-install) check_fresh_install ;;
      upgrade) check_upgrade ;;
    esac
    remove_check_containers
  done
  echo
  echo "Every check passed."
}

require_known_modes() {
  local mode
  [ "$#" -gt 0 ] || fail "$USAGE"
  for mode in "$@"; do
    case "$mode" in
      audit | fresh-install | upgrade) ;;
      *) fail "$USAGE" ;;
    esac
  done
}

fail() {
  echo "FAILED: $1" >&2
  exit 1
}

remove_check_containers() {
  docker ps -aq --filter "name=^$CHECK_NAME-" | xargs -r docker rm -f >/dev/null
  docker network rm "$NETWORK" >/dev/null 2>&1 || true
}

on_controller() {
  docker exec "$CONTROLLER" bash -euo pipefail -c "export DEBIAN_FRONTEND=noninteractive; $1"
}

indent() {
  sed 's/^/    /'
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

stored_names() {
  docker exec --interactive "$CONTROLLER" python3 - "$1" <"$HERE/tools/lib/stored-names.py"
}

# The packages

gather_checkout_packages() {
  local folder="$WORK/checkout"
  [ ! -d "$folder" ] || return 0
  mkdir "$folder"
  if [ -n "$PACKAGES_FOLDER" ]; then
    cp "$PACKAGES_FOLDER"/*.deb "$folder/"
  else
    say "Building the packages from this checkout"
    build_checkout_packages "$folder"
  fi
}

gather_earlier_release() {
  local folder="$WORK/earlier"
  [ ! -d "$folder" ] || return 0
  EARLIER_RELEASE="${EARLIER_RELEASE:-$(gh release view --repo "$GITHUB_REPOSITORY_NAME" --json tagName --jq .tagName)}"
  say "Downloading $EARLIER_RELEASE's packages"
  gh release download "$EARLIER_RELEASE" --repo "$GITHUB_REPOSITORY_NAME" --dir "$folder" \
    --pattern 'tempestas-server_*_amd64.deb' --pattern 'tempestas-*_all.deb'
}

# The network watchdog is left out, as it may reload a WiFi driver of the machine the container runs on.
list_controller_packages() {
  local package
  for package in archive-keyring upgrade server mirror agent; do
    find "$WORK/$1" -name "tempestas-${package}_*.deb" -printf "$CHECK_FOLDER/$1/%f "
  done
}

# The controller

# Without the image's policy-rc.d, which a Pi does not have and which stops apt from starting services.
build_controller_image() {
  build_systemd_image "$DEBIAN_RELEASE"
  docker build --quiet --tag "tempestas-check-systemd:$CONTROLLER_IMAGE_VARIANT" - >/dev/null <<DOCKERFILE
FROM tempestas-check-systemd:$DEBIAN_RELEASE
RUN apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq $CONTROLLER_DEPENDENCIES >/dev/null
RUN rm /usr/sbin/policy-rc.d
DOCKERFILE
}

boot_controller() {
  CONTROLLER="$CHECK_NAME-$1"
  chmod -R a+rX "$WORK"
  docker network create --internal "$NETWORK" >/dev/null
  boot_systemd_container "$CONTROLLER" "$CONTROLLER_IMAGE_VARIANT" "$WORK" "$CHECK_FOLDER" \
    --hostname "$CONTROLLER_NAME" --network "$NETWORK" || fail "systemd did not finish booting"
  run_broker_outside_host_apparmor "$CONTROLLER"
}

install_earlier_release() {
  on_controller "echo 'tempestas-server tempestas-server/system select new' | debconf-set-selections
    apt-get install -y -qq --no-install-recommends $(list_controller_packages earlier) >$INSTALL_LOG 2>&1" ||
    fail "$EARLIER_RELEASE did not install"
  wait_until "the server being healthy" is_server_healthy
  echo "Installed $EARLIER_RELEASE as a new system: its server is healthy"
}

# Through the same API the web app uses.
ask_server() {
  local method="$1" path="$2" body="${3:-}"
  on_controller "/usr/lib/tempestas/node/bin/node -e '
    const [method, path, body] = process.argv.slice(1);
    const headers = { \"Content-Type\": \"application/json\" };
    fetch(\"http://127.0.0.1:7000/api/\" + path, { method, headers, body: body || undefined })
      .then(async (response) => {
        const answer = await response.text();
        if (!response.ok) throw new Error(response.status + \" \" + answer);
        console.log(answer);
      })
      .catch((problem) => {
        console.error(\"FAILED: \" + method + \" \" + path + \": \" + problem.message);
        process.exitCode = 1;
      });
  ' -- $method $path '$body'"
}

is_server_healthy() {
  [ "$(ask_server GET health 2>/dev/null | jq -r .db)" = true ]
}

read_own_node() {
  ask_server GET nodes 2>/dev/null | jq -r --arg name "$CONTROLLER_NAME" ".[] | select(.slug == \$name) | $1"
}

is_own_node() {
  [ "$(read_own_node "$1")" = "$2" ]
}

has_heard_leader() {
  on_controller "journalctl -u tempestas-agent --no-pager -o cat | grep 'bound to controller' >/dev/null"
}

# audit

audit_earlier_release() {
  local findings unknown_names
  gather_earlier_release
  say "Installing a controller from $EARLIER_RELEASE"
  boot_controller audited
  install_earlier_release
  make_a_login_through_the_helper

  say "Searching it for a stored name that says box"
  findings="$(stored_names audit)"
  sed -n 's/^searched  /  /p' <<<"$findings"
  echo
  sed -n 's/^found  /  found: /p' <<<"$findings"
  unknown_names="$(sed -n 's/^found  //p' <<<"$findings" | grep -vxF "$KNOWN_STORED_NAME" || true)"
  [ -z "$unknown_names" ] || fail "an upgrade would have to keep or migrate: $unknown_names"
  echo "Audit finished"
}

# Its status is written at the first request, as it is on a controller that has added a machine.
make_a_login_through_the_helper() {
  on_controller "$BROKER_LOGIN_BENCH make-replace-remove >/dev/null" || fail "the broker-login helper did not answer"
}

# fresh-install

check_fresh_install() {
  gather_checkout_packages
  say "Installing this checkout on a machine that holds nothing of tempestas, as a new system"
  boot_controller fresh
  run_at_prompts "Start a new system, or join an existing one?" "$NEW_SYSTEM_ANSWER" -- \
    apt-get install -y -q --no-install-recommends $(list_controller_packages checkout) || fail "the install failed"
  wait_until "the server being healthy" is_server_healthy
  echo "Installed this branch as a new system: its server is healthy"

  say "Joining it to another system instead, then removing everything"
  run_at_prompts "Start a new system, or join an existing one?" "$JOIN_ANSWER" \
    "The system's broker URL" "$UNREACHABLE_BROKER" "Broker username" other-server "Broker password" "" -- \
    dpkg-reconfigure tempestas-server || fail "joining failed"
  on_controller "apt-get purge -y -q 'tempestas-*' 2>&1 | tee -a $INSTALL_LOG" | show_messages || fail "removing failed"

  say "Searching everything they printed"
  expect_no_message_says_box
}

# As a person would: each answer typed once its question shows. No password is among them.
run_at_prompts() {
  docker exec --interactive "$CONTROLLER" bash -euo pipefail -c '
    install_log="$1"
    shift
    export DEBIAN_FRONTEND=readline TERM=dumb
    python3 - "$@" 2>&1 | tr -d "\r" | tee -a "$install_log"
  ' run-at-prompts "$INSTALL_LOG" "$@" <"$HERE/tools/lib/answer-prompts.py" |
    show_messages
}

show_messages() {
  { grep --line-buffered -vE "$PACKAGE_MANAGER_PROGRESS" || true; } | indent
}

expect_no_message_says_box() {
  local guilty_lines
  guilty_lines="$(on_controller "cat $INSTALL_LOG" >"$WORK/printed" && python3 "$HERE/tools/lib/stored-names.py" lines-that-say-box <"$WORK/printed")"
  if [ -n "$guilty_lines" ]; then
    indent <<<"$guilty_lines" >&2
    fail "a message says box"
  fi
  echo "No message says box, in $(wc -l <"$WORK/printed") lines"
}

# upgrade

check_upgrade() {
  gather_checkout_packages
  gather_earlier_release
  say "Installing a controller from $EARLIER_RELEASE, with a relay that fails on and a setting added by hand"
  boot_controller upgraded
  install_earlier_release
  on_controller "echo TEMPESTAS_ADDED_BY_HAND=kept >>$SERVER_SETTINGS && systemctl restart tempestas-server"
  wait_until "the server being healthy" is_server_healthy
  give_its_agent_a_relay
  make_a_login_through_the_helper
  stored_names fingerprints >"$WORK/before"
  echo "  $(wc -l <"$WORK/before") settings, settings files and package answers fingerprinted"

  say "Upgrading it to this checkout's packages"
  # A checkout with no agent change since the release builds that agent's version with ~dev, which sorts before it.
  on_controller "apt-get install -y -qq --no-install-recommends --allow-downgrades $(list_controller_packages checkout) >$INSTALL_LOG 2>&1" ||
    fail "the upgrade failed: $(on_controller "tail -n 20 $INSTALL_LOG")"
  require_checkout_versions
  wait_until "the server being healthy" is_server_healthy
  echo "Upgraded to this branch"

  say "Comparing them, by name"
  stored_names fingerprints >"$WORK/after"
  expect_same_settings
  expect_agent_keeps_its_relay
  make_a_login_through_the_helper
  echo "  Its broker-login helper still answers, beside the status the earlier release left"
  expect_no_message_says_box
}

give_its_agent_a_relay() {
  local zone_id node_id configuration
  simulate_board_on "$CONTROLLER"
  on_controller "systemctl restart tempestas-agent"
  wait_until "the agent hearing its server" has_heard_leader
  wait_until "the agent being online" is_own_node .online true
  zone_id="$(ask_server POST zones '{"slug":"glass","displayName":"Glass","timezone":"Etc/UTC"}' | jq -r .id)"
  node_id="$(read_own_node .id)"
  ask_server POST "nodes/$node_id/admit" "{\"zoneId\":\"$zone_id\"}" >/dev/null
  ask_server PUT "nodes/$node_id" "{\"zoneId\":\"$zone_id\",\"sensorSettings\":{\"kind\":\"scd4x\"}}" >/dev/null
  ask_server POST devices "{\"nodeId\":\"$CONTROLLER_NAME\",\"name\":\"Heater\",\"gpio\":$RELAY_PIN,\"onLevel\":0,\"onDelayDuration\":0,\"isOnWhenCutOff\":true}" >/dev/null
  configuration="$(read_own_node '.configuration | {sensor, lines: [.lines[] | {pin, failsafe}], deadManS: .deadMan.chosenS} | tojson')"
  ask_server POST "nodes/$node_id/configuration" "$configuration" >/dev/null
  wait_until "the agent running its configuration" is_own_node .configuration.isUpToDate true
  RELAYS_BEFORE="$(describe_relays)"
}

describe_relays() {
  read_own_node '.configuration | "\([.lines[] | "GPIO \(.pin) at \(.failsafe)"] | join(", ")), revision \(.runningRevision)"'
}

require_checkout_versions() {
  local package version
  for package in upgrade server mirror agent; do
    version="$(dpkg-deb --field "$WORK/checkout/tempestas-${package}"_*.deb Version)"
    on_controller "test \"\$(dpkg-query -W -f '\${Version}' tempestas-$package)\" = '$version'" ||
      fail "tempestas-$package was not upgraded to $version"
  done
}

expect_same_settings() {
  local changed_names
  changed_names="$(diff "$WORK/before" "$WORK/after" | sed -n 's/^[<>] [0-9a-f]*  /  /p' | sort -u || true)"
  if [ -n "$changed_names" ]; then
    echo "$changed_names" >&2
    fail "the upgrade changed, added or dropped a setting"
  fi
  sed 's/^[0-9a-f]*  /    same  /' "$WORK/after"
  echo "Every setting was kept"
}

expect_agent_keeps_its_relay() {
  local unit
  wait_until "the agent being online" is_own_node .online true
  wait_until "the agent running its configuration" is_own_node .configuration.isUpToDate true
  [ "$(describe_relays)" = "$RELAYS_BEFORE" ] || fail "the agent's relays changed: $RELAYS_BEFORE, now $(describe_relays)"
  for unit in tempestas-server tempestas-agent tempestas-mirror-http mosquitto; do
    on_controller "systemctl is-active --quiet $unit" || fail "$unit is not running"
  done
  echo "  Its server, agent, mirror and broker are running, and its relay still fails on: $RELAYS_BEFORE"
}

WORK="$(mktemp -d)"
CONTROLLER=""
main "$@"
