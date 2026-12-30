#!/usr/bin/env bash
# tools/check-server-deb.sh <tempestas-server amd64 .deb> <tempestas-archive-keyring .deb> <tempestas-upgrade .deb>
# Boots trixie with systemd in a container and takes the package through install, reconfigure, update, refusal and removal.

set -euo pipefail
shopt -s inherit_errexit

PACKAGE_FILE="$(realpath "$1")"
KEYRING_PACKAGE_FILE="$(realpath "$2")"
UPGRADE_PACKAGE_FILE="$(realpath "$3")"
DEBIAN_RELEASE=trixie
IMAGE="tempestas-check-systemd:$DEBIAN_RELEASE"
CONTAINER="tempestas-server-check-$$"

build_systemd_image() {
  docker build --quiet --tag "$IMAGE" - >/dev/null <<DOCKERFILE
FROM debian:$DEBIAN_RELEASE
RUN apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq systemd systemd-sysv mosquitto-clients >/dev/null
RUN systemctl mask getty@.service getty-static.service autovt@.service console-getty.service
CMD ["/lib/systemd/systemd"]
DOCKERFILE
}

# Its own cgroup namespace, not the host's: on GitHub's runners systemd never finishes booting in the host's.
boot_container() {
  docker run --detach --name "$CONTAINER" --privileged --cgroupns=private \
    --tmpfs /run --tmpfs /run/lock \
    --volume "$PACKAGE_FILE:/srv/tempestas-server.deb:ro" \
    --volume "$KEYRING_PACKAGE_FILE:/srv/tempestas-archive-keyring.deb:ro" \
    --volume "$UPGRADE_PACKAGE_FILE:/srv/tempestas-upgrade.deb:ro" "$IMAGE" >/dev/null
}

remove_container() {
  docker rm --force "$CONTAINER" >/dev/null 2>&1 || true
}

echo "Checking $(basename "$PACKAGE_FILE") on Debian $DEBIAN_RELEASE under systemd" >&2
build_systemd_image
trap remove_container EXIT
boot_container
docker exec "$CONTAINER" bash -euo pipefail -c '
  export DEBIAN_FRONTEND=noninteractive
  NODE=/usr/lib/tempestas/node/bin/node
  ENVIRONMENT_FILE=/etc/tempestas/server.env
  AGENT_ENVIRONMENT_FILE=/etc/tempestas/agent.env
  BROKER_LOGINS_FILE=/var/lib/mosquitto/dynamic-security.json
  TEMPESTAS_SOURCE_FILE=/etc/apt/sources.list.d/tempestas.sources
  LOCAL_BROKER_URL=mqtt://127.0.0.1:1883
  STATE_DIRECTORY=/var/lib/tempestas
  RECORD="$STATE_DIRECTORY/applied-migrations.json"
  STEP_LOG=/var/log/tempestas-check.log
  BOOT_WAIT_SECONDS=90
  SYNC_REQUEST_FOLDER=/var/lib/tempestas-mirror-sync/requests
  UPGRADE_REQUEST_FOLDER=/var/lib/tempestas-upgrade/requests
  BROKER_LOGIN_FOLDER=/var/lib/tempestas-broker-logins
  BROKER_LOGIN_BENCH=/usr/lib/tempestas/broker-logins/bench
  BROKER_LOGIN_WATCHER=tempestas-broker-login.path
  UPGRADE_WATCHER=tempestas-upgrade.path
  OLD_UNIT_VERSION=0.4.0
  FIRST_UNIT_WITH_RELEASE_REQUESTS=0.5.0~rc.1
  LOCAL_SOURCE_FOLDER=/srv/local-source
  LOCAL_SOURCE_LIST=/etc/apt/sources.list.d/check-local.list
  MIRROR_TIMER_LINK=/etc/systemd/system/timers.target.wants/tempestas-mirror-sync.timer
  MIRROR_WATCHER_LINK=/etc/systemd/system/paths.target.wants/tempestas-mirror-sync-request.path

  announce() { echo "  $*"; }
  fail() { echo "FAILED: $*" >&2; tail -n 30 "$STEP_LOG" >&2; exit 1; }
  read_setting() { sed -n "s/^$1=//p" "$ENVIRONMENT_FILE"; }
  read_agent_setting() { sed -n "s/^$1=//p" "$AGENT_ENVIRONMENT_FILE"; }
  read_running_setting() {
    local server_process
    server_process="$(systemctl show --property=MainPID --value tempestas-server)"
    tr "\0" "\n" <"/proc/$server_process/environ" | sed -n "s/^$1=//p"
  }
  checksum_settings() { sha256sum "$ENVIRONMENT_FILE"; }
  answer_in_advance() {
    debconf-set-selections <<ANSWERS
tempestas-server tempestas-server/system select $1
tempestas-server tempestas-server/broker-url string ${2:-}
tempestas-server tempestas-server/broker-username string ${3:-}
tempestas-server tempestas-server/broker-password password ${4:-}
ANSWERS
  }
  # As a person would: at the prompts, one line per question, 1 to join and 2 for a new system.
  reconfigure_at_prompts() {
    printf "%s\n" "$@" | script --quiet --return --command "DEBIAN_FRONTEND=readline dpkg-reconfigure tempestas-server" /dev/null >>"$STEP_LOG" 2>&1
  }
  read_saved_broker_password() {
    echo "get tempestas-server/broker-password" | debconf-communicate tempestas-server | cut -d" " -f2-
  }
  build_newer_package() {
    local suffix="$1" unpacked="/tmp/newer-$1"
    dpkg-deb --raw-extract /srv/tempestas-server.deb "$unpacked"
    sed -i "s/^Version: .*/&+$suffix/" "$unpacked/DEBIAN/control"
    dpkg-deb --root-owner-group --build "$unpacked" "/tmp/tempestas-server-$suffix.deb" >/dev/null
    echo "/tmp/tempestas-server-$suffix.deb"
  }
  read_installed_version() { dpkg-query --show --showformat="\${Version}" tempestas-server; }
  # This build of the unit under the version v0.4.0 shipped, which the server must not be content with.
  build_unit_at_version() {
    local unpacked=/tmp/unit-at-$1
    dpkg-deb --raw-extract /srv/tempestas-upgrade.deb "$unpacked"
    sed -i "s/^Version: .*/Version: $1/" "$unpacked/DEBIAN/control"
    dpkg-deb --root-owner-group --build "$unpacked" "/tmp/tempestas-upgrade-$1.deb" >/dev/null
    echo "/tmp/tempestas-upgrade-$1.deb"
  }
  # A source apt can take this build of the unit from, so the server pulls it up rather than being handed it.
  offer_branch_unit_in_local_source() {
    mkdir -p "$LOCAL_SOURCE_FOLDER"
    cp /srv/tempestas-upgrade.deb "$LOCAL_SOURCE_FOLDER/"
    {
      dpkg-deb --field /srv/tempestas-upgrade.deb
      echo "Filename: ./tempestas-upgrade.deb"
      echo "Size: $(stat -c %s /srv/tempestas-upgrade.deb)"
      echo "SHA256: $(sha256sum /srv/tempestas-upgrade.deb | cut -d" " -f1)"
      echo
    } >"$LOCAL_SOURCE_FOLDER/Packages"
    echo "deb [trusted=yes] file:$LOCAL_SOURCE_FOLDER ./" >"$LOCAL_SOURCE_LIST"
    apt-get update -qq -o Dir::Etc::sourcelist="$LOCAL_SOURCE_LIST" -o Dir::Etc::sourceparts=- -o APT::Get::List-Cleanup=0 >>"$STEP_LOG" 2>&1
  }
  remove_local_source() {
    rm -f "$LOCAL_SOURCE_LIST"
    rm -rf "$LOCAL_SOURCE_FOLDER"
  }
  wait_for_systemd() {
    local waited_seconds=0 state
    while :; do
      state="$(systemctl is-system-running 2>/dev/null || true)"
      case "$state" in running | degraded) return ;; esac
      if [ "$waited_seconds" -ge "$BOOT_WAIT_SECONDS" ]; then
        echo "systemd is still \"$state\" after ${BOOT_WAIT_SECONDS}s; its jobs:" >&2
        systemctl list-jobs --no-pager >&2 || true
        exit 1
      fi
      sleep 1
      waited_seconds=$((waited_seconds + 1))
    done
  }
  require_healthy() {
    "$NODE" -e "
      const deadline = Date.now() + 60000;
      (async () => {
        while (Date.now() < deadline) {
          try {
            const health = await (await fetch(\"http://127.0.0.1:7000/api/health\")).json();
            if (health.db === true && (await fetch(\"http://127.0.0.1:7000/\")).ok) process.exit(0);
          } catch {}
          await new Promise((resolve) => setTimeout(resolve, 1000));
        }
        process.exit(1);
      })();
    " || fail "the server did not report a healthy database"
  }
  require_server_subscribed() {
    local waited_seconds=0 server_process
    while :; do
      server_process="$(systemctl show --property=MainPID --value tempestas-server)"
      if journalctl --no-pager "_PID=$server_process" | grep -q "Subscribed to tempestas/v1/node/+/#"; then return; fi
      [ "$waited_seconds" -lt 60 ] || fail "the server did not subscribe on the local broker"
      sleep 1
      waited_seconds=$((waited_seconds + 1))
    done
  }
  require_broker_off() {
    ! systemctl is-active --quiet mosquitto || fail "$1 left the broker running"
    ! systemctl is-enabled --quiet mosquitto || fail "$1 left the broker enabled"
  }
  # Read with the server login, which subscribes to every node. The login is this box'"'"'s own agent'"'"'s unless one is given.
  require_node_kept_to_its_own_topics() {
    local node_id="${1:-$(read_agent_setting MQTT_USERNAME)}" node_password="${2:-$(read_agent_setting MQTT_PASSWORD)}"
    local seen=/tmp/seen-by-the-server listener
    ! mosquitto_pub -h 127.0.0.1 -t "tempestas/v1/node/$node_id/hello" -m anonymous 2>/dev/null || fail "the broker let an anonymous client in"
    mosquitto_sub -h 127.0.0.1 -u tempestas-server -P "$(read_setting MQTT_PASSWORD)" -t "tempestas/v1/node/+/#" -v -W 4 >"$seen" 2>/dev/null &
    listener=$!
    sleep 1
    mosquitto_pub -h 127.0.0.1 -u "$node_id" -P "$node_password" -t tempestas/v1/node/someone-else/hello -m foreign
    mosquitto_pub -h 127.0.0.1 -u "$node_id" -P "$node_password" -t "tempestas/v1/node/$node_id/gpio/set" -m command
    mosquitto_pub -h 127.0.0.1 -u "$node_id" -P "$node_password" -t "tempestas/v1/node/$node_id/config" -m settings
    mosquitto_pub -h 127.0.0.1 -u "$node_id" -P "$node_password" -t "tempestas/v1/node/$node_id/reboot" -m restart-order
    mosquitto_pub -h 127.0.0.1 -u "$node_id" -P "$node_password" -t "tempestas/v1/node/$node_id/config/result" -m answer
    mosquitto_pub -h 127.0.0.1 -u "$node_id" -P "$node_password" -t "tempestas/v1/node/$node_id/hello" -m own
    wait "$listener" || true
    grep -q " own$" "$seen" || fail "the node login could not publish its own hello"
    ! grep -q " foreign$" "$seen" || fail "the node login published on another node topic"
    ! grep -q " command$" "$seen" || fail "the node login published a command"
    ! grep -q " settings$" "$seen" || fail "the node login published its own settings"
    ! grep -q " restart-order$" "$seen" || fail "the node login ordered its own reboot"
    grep -q " answer$" "$seen" || fail "the node login could not answer its settings"
  }
  # What the agent subscribes to, each published by the server login, which must reach the node.
  require_node_receives_its_commands() {
    local node_id node_root server_password heard=/tmp/heard-by-the-node listener topic
    node_id="$(read_agent_setting MQTT_USERNAME)"
    node_root="tempestas/v1/node/$node_id"
    server_password="$(read_setting MQTT_PASSWORD)"
    local topics=("$node_root/gpio/set" "$node_root/control/heartbeat" "$node_root/update" "$node_root/config" "$node_root/reboot" tempestas/v1/server/status tempestas/v1/server/hello-request)
    local topic_options=()
    for topic in "${topics[@]}"; do
      topic_options+=(-t "$topic")
    done
    mosquitto_sub -h 127.0.0.1 -u "$node_id" -P "$(read_agent_setting MQTT_PASSWORD)" -q 1 \
      "${topic_options[@]}" -v -W 4 >"$heard" 2>/dev/null &
    listener=$!
    sleep 1
    for topic in "${topics[@]}"; do
      mosquitto_pub -h 127.0.0.1 -u tempestas-server -P "$server_password" -q 1 -t "$topic" -m bench
    done
    wait "$listener" || true
    for topic in "${topics[@]}"; do
      grep -qx "$topic bench" "$heard" || fail "the node login did not receive $topic from the server login"
    done
  }
  post_sync_now() {
    "$NODE" -e "fetch(\"http://127.0.0.1:7000/api/system/sync-now\", { method: \"POST\" }).then(async (response) => console.log(response.status, (await response.json()).message ?? \"\"))"
  }
  # The status, then for a refusal the start of its message, so each 503 is shown to come from the case it names.
  require_sync_now_answer() {
    local expected_status="$1" when="$2" expected_message="${3:-}" answer
    answer="$(post_sync_now)"
    [ "${answer%% *}" = "$expected_status" ] || fail "Sync now answered $answer, not $expected_status, $when"
    [[ "${answer#* }" == "$expected_message"* ]] || fail "Sync now answered $answer, not $expected_message, $when"
  }
  post_upgrade() {
    "$NODE" -e "fetch(\"http://127.0.0.1:7000/api/system/upgrade\", { method: \"POST\", headers: { \"Content-Type\": \"application/json\" }, body: JSON.stringify({ release: process.argv[1] }) }).then(async (response) => console.log(response.status, (await response.json()).code ?? \"\"))" "$1"
  }
  require_upgrade_answer() {
    local release="$1" expected_answer="$2" when="$3" answer
    answer="$(post_upgrade "$release")"
    [ "$answer" = "$expected_answer" ] || fail "an upgrade to $release answered $answer, not $expected_answer, $when"
  }
  # Prints the status, then the answer'"'"'s fields named after the body, or its error code for a refusal.
  call_boxes() {
    "$NODE" -e "
      const [method, path, body, ...fields] = process.argv.slice(1);
      const readField = (answer, field) => field.split(\".\").reduce((part, name) => part?.[name], answer);
      fetch(\"http://127.0.0.1:7000/api/\" + path, { method, headers: { \"Content-Type\": \"application/json\" }, body: body || undefined }).then(async (response) => {
        const answer = JSON.parse((await response.text()) || \"{}\");
        console.log(response.status, ...(response.ok ? fields.map((field) => readField(answer, field)) : [answer.code]));
      });
    " -- "$@"
  }
  add_box() { call_boxes POST boxes "{\"name\":\"$1\",\"kind\":\"agent\"}" box.id code; }
  exchange_join_code() { call_boxes POST boxes/join "{\"code\":\"$1\"}" nodeId mqttUrl nodeLogin.username nodeLogin.password; }
  require_join_code_refused() {
    local answer
    answer="$(exchange_join_code "$1")"
    [ "$answer" = "403 JOIN_CODE_REFUSED" ] || fail "$2 answered ${answer%% *}, not 403 JOIN_CODE_REFUSED"
  }
  hold_connection_as() {
    mosquitto_sub -h 127.0.0.1 -u "$1" -P "$2" -t "tempestas/v1/node/$1/gpio/set" >>"$STEP_LOG" 2>&1 &
    HELD_CONNECTION_PROCESS=$!
    sleep 1
    is_connection_held || fail "the broker did not keep a connection open for $1"
  }
  is_connection_held() { kill -0 "$HELD_CONNECTION_PROCESS" 2>/dev/null; }
  require_held_connection_cut_off() {
    for _ in $(seq 10); do
      is_connection_held || return 0
      sleep 1
    done
    fail "$1 left the connection on the old password open"
  }
  read_node_status() {
    "$NODE" -e "fetch(\"http://127.0.0.1:7000/api/nodes\").then(async (response) => console.log((await response.json()).find((node) => node.slug === process.argv[1])?.status ?? \"unknown\"))" "$1"
  }
  serve_stand_in_join_command() {
    "$NODE" -e "require(\"node:http\").createServer((request, response) => { response.statusCode = request.url === \"/join\" ? 200 : 404; response.end(); }).listen(8642, \"127.0.0.1\")" &
    JOIN_COMMAND_PROCESS=$!
    write_release_source_for http://127.0.0.1:8642
  }
  stop_stand_in_join_command() {
    kill "$JOIN_COMMAND_PROCESS"
    rm "$TEMPESTAS_SOURCE_FILE"
  }
  restart_with_join_codes_lasting() {
    sed -i "/^TEMPESTAS_JOIN_CODE_LIFETIME_SECONDS=/d" "$ENVIRONMENT_FILE"
    [ -z "$1" ] || echo "TEMPESTAS_JOIN_CODE_LIFETIME_SECONDS=$1" >>"$ENVIRONMENT_FILE"
    systemctl restart tempestas-server
    require_healthy
    require_server_subscribed
  }
  enable_mirror_unit_link() {
    mkdir -p "$(dirname "$1")"
    ln -sf "/lib/systemd/system/$(basename "$1")" "$1"
  }
  write_release_source_for() {
    printf "Types: deb\nURIs: %s/release/\nSuites: ./\nSigned-By: /usr/share/keyrings/tempestas-archive-keyring.gpg\n" "$1" >"$TEMPESTAS_SOURCE_FILE"
  }
  delete_node_login() {
    mosquitto_ctrl -o /etc/tempestas/broker-admin.options dynsec deleteClient "$(read_agent_setting MQTT_USERNAME)" >/dev/null 2>&1
  }
  run_broker_login_bench() {
    "$BROKER_LOGIN_BENCH" "$1" | tee -a "$STEP_LOG" | sed "s/^/    /" || fail "the broker-login bench failed its $1 run"
  }
  as_tempestas() {
    runuser -u tempestas -- "$@"
  }
  ask_broker_login_helper() {
    local status_before
    status_before="$(stat -c "%i %.9Y" "$BROKER_LOGIN_FOLDER/status.json" 2>/dev/null || true)"
    as_tempestas sh -c "printf \"%s\\n\" \"\$1\" >$BROKER_LOGIN_FOLDER/requests/.request && mv $BROKER_LOGIN_FOLDER/requests/.request $BROKER_LOGIN_FOLDER/requests/request" ask "check-$RANDOM $1"
    for _ in $(seq 30); do
      if [ ! -e "$BROKER_LOGIN_FOLDER/requests/request" ] && [ "$(stat -c "%i %.9Y" "$BROKER_LOGIN_FOLDER/status.json" 2>/dev/null || true)" != "$status_before" ]; then
        sed -n "s/^  \"state\": \"\(.*\)\",$/\1/p" "$BROKER_LOGIN_FOLDER/status.json"
        return
      fi
      sleep 1
    done
    fail "the broker-login helper did not answer $1"
  }
  broker_dynsec() {
    mosquitto_ctrl -o /etc/tempestas/broker-admin.options dynsec "$@" 2>&1
  }
  define_node_role_as_the_helper_does() (
    source /usr/lib/tempestas/broker-logins/broker-roles.sh
    fail_broker_step() { fail "$1"; }
    define_role "tempestas-node-$1" < <(list_node_permissions "$1")
  )
  read_broker_clients_and_roles() {
    mosquitto_ctrl -o /etc/tempestas/broker-admin.options dynsec listClients 2>&1
    mosquitto_ctrl -o /etc/tempestas/broker-admin.options dynsec listRoles 2>&1
  }
  # The settings file stays the same, so only a check of the running broker notices.
  reset_broker_to_its_defaults() {
    mv /etc/mosquitto/conf.d/tempestas.conf /tmp/tempestas.conf.ours
    systemctl restart mosquitto
    mv /tmp/tempestas.conf.ours /etc/mosquitto/conf.d/tempestas.conf
  }

  # Ubuntu hosts confine /usr/sbin/mosquitto by path, even inside this privileged container, and deny the logins file.
  run_broker_outside_host_apparmor() {
    apt-get install -y -qq mosquitto >>"$STEP_LOG" 2>&1
    cp /usr/sbin/mosquitto /usr/local/sbin/mosquitto
    mkdir -p /etc/systemd/system/mosquitto.service.d
    printf "[Service]\nExecStart=\nExecStart=/usr/local/sbin/mosquitto -c /etc/mosquitto/mosquitto.conf\n" \
      >/etc/systemd/system/mosquitto.service.d/outside-host-apparmor.conf
    systemctl daemon-reload
    systemctl restart mosquitto
  }

  wait_for_systemd
  apt-get update -qq
  run_broker_outside_host_apparmor
  refusal="$(apt-get install -y /srv/tempestas-server.deb 2>&1 || true)"
  grep -Eq "Depends:? tempestas-archive-keyring" <<<"$refusal" ||
    fail "the server was not refused for want of the keyring package it depends on"
  apt-get install -y -qq /srv/tempestas-archive-keyring.deb "$(build_unit_at_version "$OLD_UNIT_VERSION")" >>"$STEP_LOG" 2>&1 ||
    fail "installing the keyring and an upgrade unit at v0.4.0'"'"'s version failed"

  announce "Installing with nobody to answer beside v0.4.0'"'"'s upgrade unit, which brings the unit up in the same apt run, installs Postgres and leaves the server unconfigured"
  dpkg-deb --field /srv/tempestas-server.deb Depends | grep -qF "tempestas-upgrade (>= $FIRST_UNIT_WITH_RELEASE_REQUESTS)" ||
    fail "the server does not depend on an upgrade unit that takes release requests"
  offer_branch_unit_in_local_source
  apt-get install -y -qq /srv/tempestas-server.deb >>"$STEP_LOG" 2>&1 || fail "installing failed"
  test "$(dpkg-query --show --showformat="\${Version}" tempestas-upgrade)" = "$(dpkg-deb --field /srv/tempestas-upgrade.deb Version)" ||
    fail "installing the server left the upgrade unit at $(dpkg-query --show --showformat="\${Version}" tempestas-upgrade)"
  echo "    tempestas-upgrade $OLD_UNIT_VERSION -> $(dpkg-query --show --showformat="\${Version}" tempestas-upgrade), in the server'"'"'s apt run"
  remove_local_source
  cluster="postgresql@$(ls /etc/postgresql)-main"
  test ! -e "$ENVIRONMENT_FILE" || fail "an unanswered install wrote server.env"
  ! systemctl is-enabled --quiet tempestas-server || fail "an unanswered install enabled the server"
  echo "    Node $("$NODE" --version), product version $(cat /usr/lib/tempestas/product-version)"

  announce "Joining unattended, which migrates after a backup, starts the server and keeps the broker off"
  answer_in_advance join mqtt://127.0.0.1:1 bench-server bench-password
  dpkg-reconfigure tempestas-server 2>&1 | tee /tmp/joining.log >>"$STEP_LOG" || fail "joining failed"
  test ! -e "$TEMPESTAS_SOURCE_FILE" || fail "a box that joined a broker on itself was pointed at its own mirror"
  ! grep -qF "did not answer" /tmp/joining.log || fail "a box that joined a broker on itself was told about its own mirror"
  test "$(stat -c "%a %U" "$ENVIRONMENT_FILE")" = "600 root" || fail "server.env is not 0600 root"
  test "$(read_setting CONTROLLER_ROLE)" = follower || fail "a box that joined is not a follower"
  test "$(read_setting MQTT_PASSWORD)" = bench-password || fail "the broker password did not reach server.env"
  test -z "$(read_saved_broker_password)" || fail "debconf still holds the broker password"
  systemctl is-active --quiet tempestas-server || fail "the server is not running"
  require_healthy
  grep -q "\"" "$RECORD" || fail "the migrations were not recorded"
  ls /var/backups/tempestas/tempestas-*.dump >/dev/null || fail "no backup was taken before migrating"
  require_broker_off "joining"

  announce "Starting a new system at the prompts, which sets up the broker, its logins and the agent login on this box"
  echo "TEMPESTAS_HAND_ADDED=kept" >>"$ENVIRONMENT_FILE"
  lines_logged_before_leading="$(wc -l <"$STEP_LOG")"
  reconfigure_at_prompts 2 || fail "starting a new system failed"
  test ! -e "$TEMPESTAS_SOURCE_FILE" || fail "a leader without the mirror package was pointed at a mirror"
  grep -qF "This controller runs no apt mirror" < <(tail -n "+$((lines_logged_before_leading + 1))" "$STEP_LOG") || fail "a leader without the mirror package was not told to install it"
  test "$(read_setting CONTROLLER_ROLE)" = leader || fail "a new system does not lead"
  test "$(read_setting MQTT_URL)" = "$LOCAL_BROKER_URL" || fail "a new system does not use its own broker"
  test "$(read_setting TEMPESTAS_HAND_ADDED)" = kept || fail "reconfiguring dropped a hand-added setting"
  test "$(read_running_setting CONTROLLER_ROLE)" = leader || fail "the running server is not leading"
  test -f "$RECORD" || fail "reconfiguring set the migration record aside"
  test ! -e "$ENVIRONMENT_FILE.previous" || fail "a reconfigure that succeeded kept a copy of the old settings"
  systemctl is-active --quiet mosquitto || fail "the broker is not running"
  systemctl is-enabled --quiet mosquitto || fail "the broker is not enabled"
  test "$(stat -c "%a %U" /etc/tempestas/broker-admin.options)" = "600 root" || fail "the admin login is not 0600 root"
  test "$(stat -c "%a %U" "$BROKER_LOGINS_FILE")" = "600 mosquitto" || fail "the logins file is not 0600 mosquitto"
  test "$(stat -c "%a %U" "$AGENT_ENVIRONMENT_FILE")" = "600 root" || fail "agent.env is not 0600 root"
  test "$(read_agent_setting TEMPESTAS_NODE_ID)" = "$(hostname -s)" || fail "the agent is not named after the box"
  ! grep -rq "$(read_setting MQTT_PASSWORD)" /var/lib/mosquitto || fail "the broker keeps a password in clear text"
  require_server_subscribed
  require_node_kept_to_its_own_topics
  require_node_receives_its_commands

  announce "Making, replacing and removing box logins through the broker-login helper, as the tempestas user asks"
  systemctl is-enabled --quiet "$BROKER_LOGIN_WATCHER" || fail "the first install did not turn the broker-login watcher on"
  test "$(stat -c "%a %U" "$BROKER_LOGIN_FOLDER")" = "755 root" || fail "the broker-login folder is not 0755 root"
  test "$(stat -c "%a %U" "$BROKER_LOGIN_FOLDER/requests")" = "700 tempestas" || fail "the broker-login requests are not 0700 tempestas"
  test "$(stat -c "%a %U" "$BROKER_LOGIN_FOLDER/passwords")" = "700 tempestas" || fail "the handed-over passwords are not 0700 tempestas"
  run_broker_login_bench make-replace-remove
  run_broker_login_bench refusals
  run_broker_login_bench leak-check
  test "$(ask_broker_login_helper "make node patji")" = made || fail "the helper did not make a login for patji"
  as_tempestas find "$BROKER_LOGIN_FOLDER/passwords" -mindepth 1 -delete
  ! "$BROKER_LOGIN_BENCH" make-replace-remove patji >>"$STEP_LOG" 2>&1 || fail "the bench ran for patji, whose name does not begin bench-"
  broker_dynsec getClient patji | grep -q "^Username: patji" || fail "the bench removed patji'"'"'s login"
  test "$(ask_broker_login_helper "remove node patji")" = removed || fail "the helper did not remove patji'"'"'s login"
  echo "    bench for patji, whose name does not begin bench-: refused, and patji'"'"'s login kept"

  announce "Refusing to hand over or remove a login made by hand with other roles, which stays as it was"
  printf "%s\n%s\n" hand-made-password hand-made-password |
    mosquitto_ctrl -o /etc/tempestas/broker-admin.options dynsec createClient hand-made-box >>"$STEP_LOG" 2>&1
  mosquitto_ctrl -o /etc/tempestas/broker-admin.options dynsec addClientRole hand-made-box tempestas-leader-server >>"$STEP_LOG" 2>&1
  broker_before="$(read_broker_clients_and_roles)"
  test "$(ask_broker_login_helper "replace node hand-made-box")" = refused || fail "the helper replaced a login that holds the leader'"'"'s role"
  test "$(ask_broker_login_helper "remove node hand-made-box")" = refused || fail "the helper removed a login that holds the leader'"'"'s role"
  test "$(read_broker_clients_and_roles)" = "$broker_before" || fail "a refused request changed the broker'"'"'s clients or roles"
  test -z "$(ls -A "$BROKER_LOGIN_FOLDER/passwords")" || fail "a refused request handed over a password"
  mosquitto_ctrl -o /etc/tempestas/broker-admin.options dynsec deleteClient hand-made-box >>"$STEP_LOG" 2>&1
  echo "    replace and remove of hand-made-box, which holds tempestas-leader-server: refused, broker unchanged"

  announce "Refusing to give a node role widened by hand to a new login, or to share or delete one another client holds"
  broker_dynsec createRole tempestas-node-widened-box >>"$STEP_LOG" 2>&1
  broker_dynsec addRoleACL tempestas-node-widened-box publishClientSend tempestas/v1/node/+/gpio/set allow >>"$STEP_LOG" 2>&1
  printf "%s\n%s\n" other-holder-password other-holder-password | broker_dynsec createClient other-holder >>"$STEP_LOG" 2>&1
  define_node_role_as_the_helper_does shared-box >>"$STEP_LOG" 2>&1
  broker_dynsec addClientRole other-holder tempestas-node-shared-box >>"$STEP_LOG" 2>&1
  broker_before="$(read_broker_clients_and_roles)"
  test "$(ask_broker_login_helper "make node widened-box")" = refused || fail "the helper gave a role widened by hand to a new login"
  test "$(ask_broker_login_helper "make node shared-box")" = refused || fail "the helper gave a new login a role another client holds"
  test "$(ask_broker_login_helper "remove node shared-box")" = refused || fail "the helper deleted a role another client holds"
  test "$(read_broker_clients_and_roles)" = "$broker_before" || fail "a refused request changed the broker'"'"'s clients or roles"
  test -z "$(ls -A "$BROKER_LOGIN_FOLDER/passwords")" || fail "a refused request handed over a password"
  broker_dynsec deleteClient other-holder >>"$STEP_LOG" 2>&1
  broker_dynsec deleteRole tempestas-node-shared-box >>"$STEP_LOG" 2>&1
  broker_dynsec deleteRole tempestas-node-widened-box >>"$STEP_LOG" 2>&1
  echo "    make for widened-box, and make and remove for shared-box, whose role other-holder holds: refused, broker unchanged"

  announce "Making a login for a box whose node role an older release made with fewer permissions, which fills them in"
  broker_dynsec createRole tempestas-node-older-box >>"$STEP_LOG" 2>&1
  test "$(ask_broker_login_helper "make node older-box")" = made || fail "the helper refused a node role holding fewer permissions than a node'"'"'s"
  as_tempestas find "$BROKER_LOGIN_FOLDER/passwords" -mindepth 1 -delete
  filled_in_role="$(broker_dynsec getRole tempestas-node-older-box | grep "(priority" | sort)"
  test "$(ask_broker_login_helper "remove node older-box")" = removed || fail "the helper did not remove older-box'"'"'s login"
  define_node_role_as_the_helper_does older-box >>"$STEP_LOG" 2>&1
  test "$filled_in_role" = "$(broker_dynsec getRole tempestas-node-older-box | grep "(priority" | sort)" ||
    fail "the helper did not give an older node role every permission a node'"'"'s has"
  broker_dynsec deleteRole tempestas-node-older-box >>"$STEP_LOG" 2>&1
  echo "    make for older-box, whose role held no permissions: made, with every permission a node'"'"'s role has"

  announce "Sandboxing the server, which may write outside its state only to the request folders of Sync now, the upgrade unit and the broker-login helper, and the helper'"'"'s passwords"
  expected_writable="-$SYNC_REQUEST_FOLDER -$UPGRADE_REQUEST_FOLDER -$BROKER_LOGIN_FOLDER/requests -$BROKER_LOGIN_FOLDER/passwords"
  test "$(systemctl show --property=ReadWritePaths --value tempestas-server)" = "$expected_writable" ||
    fail "the server unit may write somewhere other than its state and $expected_writable"
  test "$(systemctl show --property=ProtectSystem --value tempestas-server)" = strict || fail "the server unit no longer protects the system"
  write_release_source_for http://127.0.0.1:8642
  require_sync_now_answer 503 "on a box with no mirror, though apt reads one on this box" "This box runs no apt mirror"
  install -d -m 0755 -o root -g root "${SYNC_REQUEST_FOLDER%/requests}"
  install -d -m 0700 -o tempestas -g tempestas "$SYNC_REQUEST_FOLDER"
  enable_mirror_unit_link "$MIRROR_TIMER_LINK"
  enable_mirror_unit_link "$MIRROR_WATCHER_LINK"
  require_sync_now_answer 503 "before the server restarts to see the folder" "The server cannot write"
  systemctl restart tempestas-server
  require_healthy
  write_release_source_for http://leader:8642
  require_sync_now_answer 503 "with its own mirror, while apt reads the leader'"'"'s" "apt on this box reads releases from the mirror on leader"
  test ! -e "$SYNC_REQUEST_FOLDER/request" || fail "Sync now left a request for a mirror apt does not read"
  write_release_source_for http://127.0.0.1:8642
  rm "$MIRROR_TIMER_LINK"
  require_sync_now_answer 503 "with its mirror turned off by hand" "The mirror on this box is turned off"
  test ! -e "$SYNC_REQUEST_FOLDER/request" || fail "Sync now left a request for a mirror that would not take it"
  enable_mirror_unit_link "$MIRROR_TIMER_LINK"
  require_sync_now_answer 202 "once the mirror is turned back on, with no restart"
  test -f "$SYNC_REQUEST_FOLDER/request" || fail "Sync now left no request"
  require_sync_now_answer 409 "while a request waits"
  rm -rf "${SYNC_REQUEST_FOLDER%/requests}" "$TEMPESTAS_SOURCE_FILE" "$MIRROR_TIMER_LINK" "$MIRROR_WATCHER_LINK"
  systemctl restart tempestas-server
  require_healthy

  announce "Exchanging an Add box code for a login through the sandboxed server, the real helper and this broker"
  answer="$(add_box joined-box)"
  [ "$answer" = "503 JOIN_COMMAND_NOT_SERVED" ] || fail "Add box answered ${answer%% *} with no join command to paste"
  serve_stand_in_join_command
  broker_before="$(read_broker_clients_and_roles)"
  read -r status cancelled_box cancelled_code < <(add_box cancelled-box)
  test "$status" = 201 || fail "Add box answered $status, not 201"
  test "$(call_boxes DELETE "boxes/$cancelled_box" "")" = 204 || fail "cancelling a box was refused"
  require_join_code_refused "$cancelled_code" "a cancelled code"
  restart_with_join_codes_lasting 2
  read -r status _ expired_code < <(add_box expired-box)
  test "$status" = 201 || fail "Add box answered $status, not 201"
  sleep 3
  require_join_code_refused "$expired_code" "an expired code"
  test "$(read_broker_clients_and_roles)" = "$broker_before" || fail "a cancelled or expired code changed the broker'"'"'s clients or roles"
  echo "    a cancelled and an expired code: 403, broker unchanged"
  restart_with_join_codes_lasting ""
  read -r status _ join_code < <(add_box joined-box)
  read -r status joined_node joined_url joined_login joined_password < <(exchange_join_code "$join_code")
  test "$status $joined_node $joined_login" = "200 joined-box joined-box" || fail "the exchange answered $status for $joined_node"
  test "$joined_url" = "mqtt://$(hostname -s).local:1883" || fail "the exchange named the broker $joined_url"
  require_join_code_refused "$join_code" "a second use"
  require_node_kept_to_its_own_topics "$joined_login" "$joined_password"
  mosquitto_pub -h 127.0.0.1 -u "$joined_login" -P "$joined_password" -q 1 -t tempestas/v1/node/joined-box/hello \
    -m "{\"schema\":\"hello/1\",\"node\":\"joined-box\",\"ts\":\"$(date -u +%FT%TZ)\",\"kind\":\"rpi\",\"agentName\":\"agent-linux\",\"agentVersion\":\"1.6.1\",\"bootId\":\"check\",\"capabilities\":{\"contractVersion\":1,\"contractMinor\":2}}"
  for _ in $(seq 30); do
    [ "$(read_node_status joined-box)" = unknown ] || break
    sleep 1
  done
  test "$(read_node_status joined-box)" = admitted || fail "the joined box is $(read_node_status joined-box) after its first hello"
  ! journalctl --no-pager -u tempestas-server | grep -qF -e "$joined_password" -e "$join_code" || fail "the server logged a code or a password"
  test -z "$(ls -A "$BROKER_LOGIN_FOLDER/passwords")" || fail "the exchange left a password behind"
  echo "    joined-box: its code worked once, its login reaches its own topics only, and its first hello admitted it"
  read -r status silent_box silent_code < <(add_box silent-box)
  broker_before="$(read_broker_clients_and_roles)"
  test "$(exchange_join_code "$silent_code" | cut -d" " -f1)" = 200 || fail "the second box'"'"'s code was refused"
  test "$(call_boxes DELETE "boxes/$silent_box" "")" = 204 || fail "cancelling a box that used its code was refused"
  test "$(read_broker_clients_and_roles)" = "$broker_before" || fail "cancelling a box that never said hello left its login"
  test "$(ask_broker_login_helper "remove node joined-box")" = removed || fail "the helper did not remove joined-box'"'"'s login"
  echo "    silent-box, cancelled after its code was used and before any hello: its login removed"
  test "$(ask_broker_login_helper "make node used-box")" = made || fail "the helper did not make used-box'"'"'s first login"
  left_password="$(cat "$BROKER_LOGIN_FOLDER"/passwords/*)"
  hold_connection_as used-box "$left_password"
  read -r status used_box used_code < <(add_box used-box)
  is_connection_held || fail "Add box cut off used-box before its code was used"
  read -r status _ _ used_login used_password < <(exchange_join_code "$used_code")
  test "$status $used_login" = "200 used-box" || fail "a name with a login left on the broker answered $status"
  require_held_connection_cut_off "taking over used-box"
  require_node_kept_to_its_own_topics "$used_login" "$used_password"
  ! mosquitto_pub -h 127.0.0.1 -u used-box -P "$left_password" -t tempestas/v1/node/used-box/status -m old 2>/dev/null || fail "the login left on the broker still works"
  test "$(call_boxes DELETE "boxes/$used_box" "")" = 204 || fail "cancelling used-box was refused"
  echo "    used-box, with a login left on the broker and no node: it was taken over, whoever was connected on the old password was cut off, and that password stopped working"
  stop_stand_in_join_command

  announce "Leaving one release request for the upgrade unit from inside the sandbox, with the unit'"'"'s watcher stopped"
  systemctl stop "$UPGRADE_WATCHER"
  require_upgrade_answer "0.5.0; rm -rf /" "400 " "for no release version"
  test ! -e "$UPGRADE_REQUEST_FOLDER/request" || fail "a refused upgrade left a request"
  require_upgrade_answer 0.5.0 "202 " "with nothing waiting"
  grep -qxE "system-[0-9a-f-]{36} release 0[.]5[.]0" "$UPGRADE_REQUEST_FOLDER/request" || fail "the upgrade request is not one release line"
  test "$(stat -c "%a %U" "$UPGRADE_REQUEST_FOLDER/request")" = "644 tempestas" || fail "the upgrade request is not 0644 tempestas"
  test "$(find "$UPGRADE_REQUEST_FOLDER" -mindepth 1 | wc -l)" = 1 || fail "the upgrade request left a partial file beside it"
  require_upgrade_answer 0.5.0 "409 UPGRADE_ALREADY_REQUESTED" "while a request waits"
  rm "$UPGRADE_REQUEST_FOLDER/request"
  systemctl start "$UPGRADE_WATCHER"

  announce "Reconfiguring the new system, which keeps its logins"
  leader_password="$(read_setting MQTT_PASSWORD)"
  agent_checksum="$(sha256sum "$AGENT_ENVIRONMENT_FILE")"
  reconfigure_at_prompts 2 || fail "reconfiguring the new system failed"
  test "$(read_setting MQTT_PASSWORD)" = "$leader_password" || fail "reconfiguring changed the server login"
  test "$(sha256sum "$AGENT_ENVIRONMENT_FILE")" = "$agent_checksum" || fail "reconfiguring changed agent.env"
  require_server_subscribed
  require_node_kept_to_its_own_topics

  announce "Failing a demotion that cannot restart a masked, running leader, which keeps its broker"
  systemctl mask --runtime --quiet tempestas-server
  ! reconfigure_at_prompts 1 mqtt://127.0.0.1:1 bench-server bench-password || fail "the demotion reported success without a restart"
  test "$(read_setting CONTROLLER_ROLE)" = leader || fail "the failed demotion left follower in server.env"
  systemctl is-active --quiet mosquitto || fail "the failed demotion stopped the broker of a running leader"
  systemctl is-enabled --quiet mosquitto || fail "the failed demotion disabled the broker of a running leader"
  systemctl unmask --runtime --quiet tempestas-server

  announce "Starting a new system whose agent is named and pointed in agent.toml, or pointed elsewhere"
  mv "$AGENT_ENVIRONMENT_FILE" /tmp/agent.env.ours
  printf "node_id = \x27toml-node\x27\n\n[mqtt]\nurl = \"%s\"\n" "$LOCAL_BROKER_URL" >/etc/tempestas/agent.toml
  reconfigure_at_prompts 2 || fail "starting a new system with an agent.toml failed"
  test "$(read_agent_setting TEMPESTAS_NODE_ID)" = toml-node || fail "the agent was not named from agent.toml"
  require_node_kept_to_its_own_topics
  printf "node_id = \"toml-node\"\n\n[mqtt]\nurl = \"mqtt://192.0.2.1:1883\"\n" >/etc/tempestas/agent.toml
  printf "TEMPESTAS_NODE_ID=toml-node\n" >"$AGENT_ENVIRONMENT_FILE"
  reconfigure_at_prompts 2 || fail "starting a new system with an agent pointed elsewhere failed"
  test "$(cat "$AGENT_ENVIRONMENT_FILE")" = "TEMPESTAS_NODE_ID=toml-node" || fail "the install rewrote an agent pointed at another broker"
  rm /etc/tempestas/agent.toml
  mv /tmp/agent.env.ours "$AGENT_ENVIRONMENT_FILE"
  reconfigure_at_prompts 2 || fail "starting the new system again with its own agent failed"

  announce "Reinstalling a leader that is masked but still running, which keeps its broker up"
  systemctl mask --runtime --quiet tempestas-server
  apt-get install -y -qq --reinstall /srv/tempestas-server.deb >>"$STEP_LOG" 2>&1 || fail "reinstalling a masked, running leader failed"
  systemctl is-active --quiet mosquitto || fail "reinstalling stopped the broker under a masked, running leader"
  systemctl unmask --runtime --quiet tempestas-server

  announce "Reinstalling a new system whose broker is back on its defaults without the node login, which repairs both"
  delete_node_login
  reset_broker_to_its_defaults
  apt-get install -y -qq --reinstall /srv/tempestas-server.deb >>"$STEP_LOG" 2>&1 || fail "reinstalling the new system failed"
  test "$(sha256sum "$AGENT_ENVIRONMENT_FILE")" = "$agent_checksum" || fail "reinstalling changed agent.env"
  require_server_subscribed
  require_node_kept_to_its_own_topics
  require_node_receives_its_commands

  announce "Leaving a broker set up by hand as it is, on a leader and when joining"
  cp /etc/mosquitto/conf.d/tempestas.conf /tmp/tempestas.conf.ours
  printf "listener 1883\nallow_anonymous true\n" >/etc/mosquitto/conf.d/tempestas.conf
  hand_made_checksum="$(sha256sum /etc/mosquitto/conf.d/tempestas.conf)"
  logins_checksum="$(sha256sum "$BROKER_LOGINS_FILE")"
  apt-get install -y -qq --reinstall /srv/tempestas-server.deb >>"$STEP_LOG" 2>&1 || fail "reinstalling beside a hand-made broker failed"
  test "$(sha256sum /etc/mosquitto/conf.d/tempestas.conf)" = "$hand_made_checksum" || fail "the install rewrote a hand-made broker"
  test "$(sha256sum "$BROKER_LOGINS_FILE")" = "$logins_checksum" || fail "the install changed the logins beside a hand-made broker"
  systemctl is-active --quiet mosquitto || fail "the install stopped a hand-made broker on a leader"
  sed -i "s/^MQTT_PASSWORD=.*/MQTT_PASSWORD=made+by\/hand=/" "$ENVIRONMENT_FILE"
  reconfigure_at_prompts 2 || fail "reconfiguring a leader on a hand-made broker failed"
  test "$(read_setting MQTT_PASSWORD)" = "made+by/hand=" || fail "a new system replaced the login on a hand-made broker"
  reconfigure_at_prompts 1 mqtt://127.0.0.1:1 bench-server "" || fail "joining beside a hand-made broker failed"
  systemctl is-active --quiet mosquitto || fail "joining stopped a hand-made broker"
  cp /tmp/tempestas.conf.ours /etc/mosquitto/conf.d/tempestas.conf
  reconfigure_at_prompts 2 || fail "starting the new system again failed"
  require_node_kept_to_its_own_topics

  announce "Joining at the prompts over a role line spaced by hand, where an unusable password is asked again"
  echo "  CONTROLLER_ROLE = leader" >>"$ENVIRONMENT_FILE"
  reconfigure_at_prompts 1 mqtt://127.0.0.1:1 bench-server "has space" follower-password || fail "joining at the prompts failed"
  test "$(read_setting CONTROLLER_ROLE)" = follower || fail "the box did not go back to following"
  ! grep -q "CONTROLLER_ROLE *= *leader" "$ENVIRONMENT_FILE" || fail "a hand-spaced leader line survived joining"
  test "$(read_running_setting CONTROLLER_ROLE)" = follower || fail "the running server still leads"
  test "$(read_setting MQTT_PASSWORD)" = follower-password || fail "the password was not asked again"
  require_broker_off "joining a leader to another system"
  test "$(ask_broker_login_helper "make node follower-made-box")" = refused || fail "a follower'"'"'s helper made a login"
  echo "    a follower'"'"'s helper refuses to make a login"

  announce "Joining again with no new password, which keeps the old one"
  reconfigure_at_prompts 1 mqtt://127.0.0.1:1 bench-server "" || fail "joining again failed"
  test "$(read_setting MQTT_PASSWORD)" = follower-password || fail "an empty password did not keep the old one"

  announce "Failing a promotion that cannot restart a masked, running server"
  systemctl mask --runtime --quiet tempestas-server
  ! reconfigure_at_prompts 2 || fail "the promotion reported success without a restart"
  test "$(read_running_setting CONTROLLER_ROLE)" = follower || fail "the masked server changed role"
  test "$(read_setting CONTROLLER_ROLE)" = follower || fail "the failed promotion left leader in server.env"
  test ! -e "$ENVIRONMENT_FILE.previous" || fail "the failed promotion kept a copy of the old settings"
  require_broker_off "the failed promotion"
  systemctl unmask --runtime --quiet tempestas-server
  reconfigure_at_prompts 1 mqtt://127.0.0.1:1 bench-server "" || fail "going back to following failed"
  test "$(read_running_setting CONTROLLER_ROLE)" = follower || fail "the server did not come back as a follower"
  echo "PORT=\"7000\"" >>"$ENVIRONMENT_FILE"
  configured_checksum="$(checksum_settings)"

  announce "Reinstalling, which asks nothing, changes nothing, and reads a quoted PORT as systemd does"
  apt-get install -y -qq --reinstall /srv/tempestas-server.deb >>"$STEP_LOG" 2>&1 || fail "reinstalling failed"
  tail -n 3 "$STEP_LOG" | grep -q "The server is up" || fail "the health check did not find the server on a quoted PORT"
  test "$(checksum_settings)" = "$configured_checksum" || fail "reinstalling changed server.env"
  ! ls "$STATE_DIRECTORY"/applied-migrations-*.json 2>/dev/null || fail "reinstalling set the migration record aside"

  announce "Reinstalling a server turned off by hand, which leaves it off"
  systemctl disable --now --quiet tempestas-server
  apt-get install -y -qq --reinstall /srv/tempestas-server.deb >>"$STEP_LOG" 2>&1 || fail "reinstalling a disabled server failed"
  ! systemctl is-enabled --quiet tempestas-server || fail "reinstalling enabled a disabled server"
  ! systemctl is-active --quiet tempestas-server || fail "reinstalling started a disabled server"
  systemctl mask --quiet tempestas-server
  apt-get install -y -qq --reinstall /srv/tempestas-server.deb >>"$STEP_LOG" 2>&1 || fail "reinstalling a masked server failed"
  ! systemctl is-active --quiet tempestas-server || fail "reinstalling started a masked server"
  systemctl unmask --quiet tempestas-server
  systemctl enable --now --quiet tempestas-server
  require_healthy

  announce "Updating to a newer version, which sets the old version'\''s record aside and restarts"
  previous_version="$(read_installed_version)"
  newer_package="$(build_newer_package newer)"
  apt-get install -y -qq "$newer_package" >>"$STEP_LOG" 2>&1 || fail "updating failed"
  test "$(checksum_settings)" = "$configured_checksum" || fail "updating changed server.env"
  test -f "$STATE_DIRECTORY/applied-migrations-$previous_version.json" || fail "updating did not set the old record aside"
  require_healthy

  announce "Retrying an update that failed, which keeps the record it already set aside"
  previous_version="$(read_installed_version)"
  echo "[\"AppliedByThePreviousVersion\"]" >"$RECORD"
  newest_package="$(build_newer_package newest)"
  systemctl stop "$cluster"
  ! apt-get install -y -qq "$newest_package" >>"$STEP_LOG" 2>&1 || fail "updating succeeded with Postgres down"
  echo "[\"AppliedByHandBeforeTheRetry\"]" >"$RECORD"
  systemctl start "$cluster"
  dpkg --configure -a >>"$STEP_LOG" 2>&1 || fail "retrying the update failed"
  grep -q AppliedByThePreviousVersion "$STATE_DIRECTORY/applied-migrations-$previous_version.json" ||
    fail "the retry overwrote the record set aside by the first attempt"
  grep -q AppliedByHandBeforeTheRetry "$RECORD" || fail "the retry moved the newer record aside"
  require_healthy

  announce "Updating a new system, failing for Postgres and retrying, which keeps its broker and logins"
  reconfigure_at_prompts 2 || fail "starting a new system before the update failed"
  leader_password="$(read_setting MQTT_PASSWORD)"
  agent_checksum="$(sha256sum "$AGENT_ENVIRONMENT_FILE")"
  leader_package="$(build_newer_package newest-leader)"
  systemctl stop "$cluster"
  ! apt-get install -y -qq "$leader_package" >>"$STEP_LOG" 2>&1 || fail "updating the new system succeeded with Postgres down"
  systemctl start "$cluster"
  dpkg --configure -a >>"$STEP_LOG" 2>&1 || fail "retrying the update of the new system failed"
  test "$(read_setting MQTT_PASSWORD)" = "$leader_password" || fail "the update changed the server login"
  test "$(sha256sum "$AGENT_ENVIRONMENT_FILE")" = "$agent_checksum" || fail "the update changed agent.env"
  require_healthy
  require_server_subscribed
  require_node_kept_to_its_own_topics
  require_node_receives_its_commands
  reconfigure_at_prompts 1 mqtt://127.0.0.1:1 bench-server "" || fail "joining again after the update failed"

  announce "Refusing to run a hand-installed unit in /etc"
  cp /usr/lib/systemd/system/tempestas-server.service /etc/systemd/system/
  systemctl daemon-reload
  ! dpkg-reconfigure tempestas-server >>"$STEP_LOG" 2>&1 || fail "a hand-installed unit was accepted"
  rm /etc/systemd/system/tempestas-server.service
  systemctl daemon-reload

  announce "Refusing an unusable answer given in advance, and writing nothing"
  mv "$ENVIRONMENT_FILE" /tmp/server.env.saved
  answer_in_advance join mqtt://127.0.0.1:1 bench-server "has space"
  ! dpkg-reconfigure tempestas-server >>"$STEP_LOG" 2>&1 || fail "a password with a space was accepted"
  test ! -e "$ENVIRONMENT_FILE" || fail "a refused answer wrote server.env"

  announce "Writing nothing while Postgres is down"
  systemctl stop "$cluster"
  systemctl mask --runtime --quiet "$cluster"
  answer_in_advance join mqtt://127.0.0.1:1 bench-server bench-password
  ! dpkg-reconfigure tempestas-server >>"$STEP_LOG" 2>&1 || fail "configuring succeeded with Postgres down"
  test ! -e "$ENVIRONMENT_FILE" || fail "server.env was written with Postgres down"
  systemctl unmask --runtime --quiet "$cluster"
  systemctl start "$cluster"
  answer_in_advance join mqtt://127.0.0.1:1 bench-server bench-password
  dpkg-reconfigure tempestas-server >>"$STEP_LOG" 2>&1 || fail "configuring did not recover once Postgres was back"
  require_healthy

  announce "Removing a follower, which stops it and keeps the settings; installing again, which leaves it off"
  apt-get remove -y -qq tempestas-server >>"$STEP_LOG" 2>&1 || fail "removing failed"
  ! systemctl is-active --quiet tempestas-server || fail "removing left the server running"
  test ! -e /usr/lib/tempestas/server || fail "removing left the code behind"
  test -f "$ENVIRONMENT_FILE" || fail "removing deleted server.env"
  install_output="$(apt-get install -y -qq "$newest_package" 2>&1)" || fail "installing after a removal failed"
  echo "$install_output" >>"$STEP_LOG"
  ! systemctl is-enabled --quiet tempestas-server || fail "installing after a removal enabled the server"
  ! systemctl is-active --quiet tempestas-server || fail "installing after a removal started the server"
  grep -q "systemctl enable --now" <<<"$install_output" || fail "installing after a removal did not say how to start the server"
  systemctl enable --now --quiet tempestas-server
  require_healthy

  announce "Removing a leader, which stays off when installed again until it is demoted"
  reconfigure_at_prompts 2 || fail "starting a new system before the removal failed"
  apt-get remove -y -qq tempestas-server >>"$STEP_LOG" 2>&1 || fail "removing the leader failed"
  require_broker_off "removing the leader"
  apt-get install -y -qq "$newest_package" >>"$STEP_LOG" 2>&1 || fail "installing over a removed leader failed"
  ! systemctl is-active --quiet tempestas-server || fail "installing again brought a removed leader back"
  ! systemctl is-enabled --quiet tempestas-server || fail "installing again enabled a removed leader"
  require_broker_off "installing over a removed leader"
  apt-get install --reinstall -y -qq "$newest_package" >>"$STEP_LOG" 2>&1 || fail "reinstalling over a left-off leader failed"
  ! systemctl is-active --quiet tempestas-server || fail "reinstalling brought a left-off leader back"
  reconfigure_at_prompts 1 mqtt://127.0.0.1:1 bench-server "" || fail "demoting the removed leader failed"
  test "$(read_running_setting CONTROLLER_ROLE)" = follower || fail "the demoted box is not following"

  announce "Removing and purging, which keeps the database"
  apt-get remove -y -qq tempestas-server >>"$STEP_LOG" 2>&1 || fail "removing failed"
  apt-get purge -y -qq tempestas-server >>"$STEP_LOG" 2>&1 || fail "purging failed"
  test ! -e "$ENVIRONMENT_FILE" || fail "purging kept server.env"
  test ! -e "$BROKER_LOGINS_FILE" || fail "purging kept the broker logins"
  test ! -e /etc/mosquitto/conf.d/tempestas.conf || fail "purging kept the broker settings"
  test ! -e "$AGENT_ENVIRONMENT_FILE" || fail "purging kept an agent login the broker no longer has"
  test ! -e "$BROKER_LOGIN_FOLDER" || fail "purging kept the broker-login helper'"'"'s folder"
  ! systemctl is-enabled --quiet "$BROKER_LOGIN_WATCHER" 2>/dev/null || fail "purging left the broker-login watcher on"
  require_broker_off "purging"
  runuser -u postgres -- psql --quiet --no-psqlrc --tuples-only --command="SELECT 1 FROM pg_database WHERE datname = '\''tempestas'\''" | grep -q 1 ||
    fail "purging dropped the database"

  announce "Retrying a first install whose start failed, which then turns the server on"
  failing_start_directory=/run/systemd/system/tempestas-server.service.d
  mkdir -p "$failing_start_directory"
  printf "[Service]\nExecStartPre=/bin/false\n" >"$failing_start_directory/fail-to-start.conf"
  systemctl daemon-reload
  answer_in_advance join mqtt://127.0.0.1:1 bench-server bench-password
  ! apt-get install -y -qq "$newest_package" >>"$STEP_LOG" 2>&1 || fail "a first install whose start failed reported success"
  test -f "$ENVIRONMENT_FILE" || fail "the failed first install did not keep the settings it wrote"
  ! systemctl is-enabled --quiet tempestas-server || fail "a start that failed still enabled the server"
  rm -r "$failing_start_directory"
  systemctl daemon-reload
  dpkg --configure -a >>"$STEP_LOG" 2>&1 || fail "retrying the first install failed"
  systemctl is-enabled --quiet tempestas-server || fail "the retried first install left the server disabled"
  require_healthy
  test ! -e "$STATE_DIRECTORY/server-first-start-pending" || fail "the first start left its marker behind"

  announce "Removing after a first install whose start failed, which stays off when installed again"
  apt-get remove -y -qq tempestas-server >>"$STEP_LOG" 2>&1 || fail "removing before the failed first install failed"
  apt-get purge -y -qq tempestas-server >>"$STEP_LOG" 2>&1 || fail "purging before the failed first install failed"
  mkdir -p "$failing_start_directory"
  printf "[Service]\nExecStartPre=/bin/false\n" >"$failing_start_directory/fail-to-start.conf"
  systemctl daemon-reload
  answer_in_advance new
  ! apt-get install -y -qq "$newest_package" >>"$STEP_LOG" 2>&1 || fail "a first install whose start failed reported success"
  apt-get remove -y -qq tempestas-server >>"$STEP_LOG" 2>&1 || fail "removing after the failed first install failed"
  test ! -e "$STATE_DIRECTORY/server-first-start-pending" || fail "removing kept the first start pending"
  rm -r "$failing_start_directory"
  systemctl daemon-reload
  apt-get install -y -qq "$newest_package" >>"$STEP_LOG" 2>&1 || fail "installing after the abandoned first install failed"
  ! systemctl is-enabled --quiet tempestas-server || fail "installing again enabled an abandoned first install"
  ! systemctl is-active --quiet tempestas-server || fail "installing again started an abandoned first install as leader"

  announce "Masking after a first install whose start failed, which stays off through a later update"
  apt-get purge -y -qq tempestas-server >>"$STEP_LOG" 2>&1 || fail "purging before the masked first install failed"
  mkdir -p "$failing_start_directory"
  printf "[Service]\nExecStartPre=/bin/false\n" >"$failing_start_directory/fail-to-start.conf"
  systemctl daemon-reload
  answer_in_advance new
  ! apt-get install -y -qq "$newest_package" >>"$STEP_LOG" 2>&1 || fail "a first install whose start failed reported success"
  rm -r "$failing_start_directory"
  systemctl mask --runtime --quiet tempestas-server
  dpkg --configure -a >>"$STEP_LOG" 2>&1 || fail "finishing the install of a masked server failed"
  test ! -e "$STATE_DIRECTORY/server-first-start-pending" || fail "leaving a masked server off kept the first start pending"
  systemctl unmask --runtime --quiet tempestas-server
  apt-get install --reinstall -y -qq "$newest_package" >>"$STEP_LOG" 2>&1 || fail "updating after the unmask failed"
  ! systemctl is-enabled --quiet tempestas-server || fail "an update enabled a server left off while masked"
  ! systemctl is-active --quiet tempestas-server || fail "an update started a server left off while masked"

  announce "Leaving a broker configured by hand in another file as it is, when joining and when starting a new system"
  apt-get purge -y -qq tempestas-server >>"$STEP_LOG" 2>&1 || fail "purging before the hand-configured broker failed"
  printf "listener 1883\nallow_anonymous true\n" >/etc/mosquitto/conf.d/home-automation.conf
  systemctl enable --now --quiet mosquitto
  answer_in_advance join mqtt://127.0.0.1:1 bench-server bench-password
  apt-get install -y -qq "$newest_package" >>"$STEP_LOG" 2>&1 || fail "joining beside a hand-configured broker failed"
  systemctl is-active --quiet mosquitto || fail "joining stopped a broker configured by hand"
  reconfigure_at_prompts 2 || fail "refusing a new system beside a hand-configured broker failed the package"
  tail -n 5 "$STEP_LOG" | grep -q "set up by hand" || fail "a new system beside a hand-configured broker was not refused"
  test ! -e /etc/mosquitto/conf.d/tempestas.conf || fail "a refused new system wrote broker settings"
  test "$(read_setting CONTROLLER_ROLE)" = follower || fail "a refused new system changed the role"
  systemctl is-active --quiet mosquitto || fail "a refused new system stopped a broker configured by hand"

  announce "Installing a first box as a new system, unattended, which brings up its broker and logins"
  apt-get purge -y -qq tempestas-server >>"$STEP_LOG" 2>&1 || fail "purging before the first box failed"
  rm -f /etc/mosquitto/conf.d/home-automation.conf "$AGENT_ENVIRONMENT_FILE"
  systemctl restart mosquitto
  answer_in_advance new
  apt-get install -y -qq "$newest_package" >>"$STEP_LOG" 2>&1 || fail "installing the first box as a new system failed"
  test "$(read_setting CONTROLLER_ROLE)" = leader || fail "the first box does not lead"
  test "$(read_setting MQTT_URL)" = "$LOCAL_BROKER_URL" || fail "the first box does not use its own broker"
  systemctl is-enabled --quiet tempestas-server || fail "the first box left its server disabled"
  systemctl is-active --quiet mosquitto || fail "the first box broker is not running"
  systemctl is-enabled --quiet mosquitto || fail "the first box broker is not enabled"
  test "$(stat -c "%a %U" "$AGENT_ENVIRONMENT_FILE")" = "600 root" || fail "the first box agent.env is not 0600 root"
  test ! -e "$STATE_DIRECTORY/server-first-start-pending" || fail "the first box left its first start pending"
  require_healthy
  require_server_subscribed
  require_node_kept_to_its_own_topics
  require_node_receives_its_commands
'
echo "$(basename "$PACKAGE_FILE") installs, configures, updates, refuses, serves and removes cleanly on $DEBIAN_RELEASE" >&2
