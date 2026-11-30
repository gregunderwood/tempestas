#!/usr/bin/env bash
# tools/check-server-deb.sh <tempestas-server amd64 .deb>
# Boots trixie with systemd in a container and takes the package through install, reconfigure, update, refusal and removal.

set -euo pipefail
shopt -s inherit_errexit

PACKAGE_FILE="$(realpath "$1")"
DEBIAN_RELEASE=trixie
IMAGE="tempestas-check-systemd:$DEBIAN_RELEASE"
CONTAINER="tempestas-server-check-$$"

build_systemd_image() {
  docker build --quiet --tag "$IMAGE" - >/dev/null <<DOCKERFILE
FROM debian:$DEBIAN_RELEASE
RUN apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq systemd systemd-sysv >/dev/null
CMD ["/lib/systemd/systemd"]
DOCKERFILE
}

# Its own cgroup namespace, not the host's: on GitHub's runners systemd never finishes booting in the host's.
boot_container() {
  docker run --detach --name "$CONTAINER" --privileged --cgroupns=private \
    --tmpfs /run --tmpfs /run/lock \
    --volume "$PACKAGE_FILE:/srv/tempestas-server.deb:ro" "$IMAGE" >/dev/null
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
  STATE_DIRECTORY=/var/lib/tempestas
  RECORD="$STATE_DIRECTORY/applied-migrations.json"
  STEP_LOG=/var/log/tempestas-check.log
  BOOT_WAIT_SECONDS=90

  announce() { echo "  $*"; }
  fail() { echo "FAILED: $*" >&2; tail -n 30 "$STEP_LOG" >&2; exit 1; }
  read_setting() { sed -n "s/^$1=//p" "$ENVIRONMENT_FILE"; }
  read_running_setting() {
    local server_process
    server_process="$(systemctl show --property=MainPID --value tempestas-server)"
    tr "\0" "\n" <"/proc/$server_process/environ" | sed -n "s/^$1=//p"
  }
  checksum_settings() { sha256sum "$ENVIRONMENT_FILE"; }
  answer_in_advance() {
    debconf-set-selections <<ANSWERS
tempestas-server tempestas-server/role select $1
tempestas-server tempestas-server/broker-url string $2
tempestas-server tempestas-server/broker-username string $3
tempestas-server tempestas-server/broker-password password $4
ANSWERS
  }
  # As a person would: at the prompts, one line per question, the role by its number in the list.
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

  wait_for_systemd
  apt-get update -qq

  announce "Installing with nobody to answer, which installs Postgres and leaves the server unconfigured"
  apt-get install -y -qq /srv/tempestas-server.deb >>"$STEP_LOG" 2>&1 || fail "installing failed"
  cluster="postgresql@$(ls /etc/postgresql)-main"
  test ! -e "$ENVIRONMENT_FILE" || fail "an unanswered install wrote server.env"
  ! systemctl is-enabled --quiet tempestas-server || fail "an unanswered install enabled the server"
  echo "    Node $("$NODE" --version), product version $(cat /usr/lib/tempestas/product-version)"

  announce "Configuring as a follower, which migrates after a backup and starts the server"
  answer_in_advance follower mqtt://127.0.0.1:1 bench-server bench-password
  dpkg-reconfigure tempestas-server >>"$STEP_LOG" 2>&1 || fail "configuring as a follower failed"
  test "$(stat -c "%a %U" "$ENVIRONMENT_FILE")" = "600 root" || fail "server.env is not 0600 root"
  test "$(read_setting MQTT_PASSWORD)" = bench-password || fail "the broker password did not reach server.env"
  test -z "$(read_saved_broker_password)" || fail "debconf still holds the broker password"
  systemctl is-active --quiet tempestas-server || fail "the server is not running"
  require_healthy
  grep -q "\"" "$RECORD" || fail "the migrations were not recorded"
  ls /var/backups/tempestas/tempestas-*.dump >/dev/null || fail "no backup was taken before migrating"

  announce "Reconfiguring as the leader at the prompts, where an unusable password is asked again"
  echo "TEMPESTAS_HAND_ADDED=kept" >>"$ENVIRONMENT_FILE"
  reconfigure_at_prompts 2 mqtt://127.0.0.1:2 bench-leader "has space" leader-password || fail "reconfiguring as the leader failed"
  test "$(read_setting CONTROLLER_ROLE)" = leader || fail "reconfiguring did not change the role"
  test "$(read_setting MQTT_URL)" = mqtt://127.0.0.1:2 || fail "reconfiguring did not change the broker URL"
  test "$(read_setting MQTT_PASSWORD)" = leader-password || fail "the password was not asked again"
  test "$(read_setting TEMPESTAS_HAND_ADDED)" = kept || fail "reconfiguring dropped a hand-added setting"
  test "$(read_running_setting CONTROLLER_ROLE)" = leader || fail "the running server is not leading"
  test -f "$RECORD" || fail "reconfiguring set the migration record aside"
  test ! -e "$ENVIRONMENT_FILE.previous" || fail "a reconfigure that succeeded kept a copy of the old settings"

  announce "Demoting to a follower with no new password, over a role line spaced by hand"
  echo "  CONTROLLER_ROLE = leader" >>"$ENVIRONMENT_FILE"
  reconfigure_at_prompts 1 mqtt://127.0.0.1:1 bench-server "" || fail "reconfiguring as a follower failed"
  test "$(read_setting CONTROLLER_ROLE)" = follower || fail "the box did not go back to following"
  ! grep -q "CONTROLLER_ROLE *= *leader" "$ENVIRONMENT_FILE" || fail "a hand-spaced leader line survived the demotion"
  test "$(read_running_setting CONTROLLER_ROLE)" = follower || fail "the running server still leads"
  test "$(read_setting MQTT_PASSWORD)" = leader-password || fail "an empty password did not keep the old one"

  announce "Failing a promotion that cannot restart a masked, running server"
  systemctl mask --runtime --quiet tempestas-server
  ! reconfigure_at_prompts 2 mqtt://127.0.0.1:2 bench-leader "" || fail "the promotion reported success without a restart"
  test "$(read_running_setting CONTROLLER_ROLE)" = follower || fail "the masked server changed role"
  test "$(read_setting CONTROLLER_ROLE)" = follower || fail "the failed promotion left leader in server.env"
  test ! -e "$ENVIRONMENT_FILE.previous" || fail "the failed promotion kept a copy of the old settings"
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

  announce "Refusing to run a hand-installed unit in /etc"
  cp /usr/lib/systemd/system/tempestas-server.service /etc/systemd/system/
  systemctl daemon-reload
  ! dpkg-reconfigure tempestas-server >>"$STEP_LOG" 2>&1 || fail "a hand-installed unit was accepted"
  rm /etc/systemd/system/tempestas-server.service
  systemctl daemon-reload

  announce "Refusing an unusable answer given in advance, and writing nothing"
  mv "$ENVIRONMENT_FILE" /tmp/server.env.saved
  answer_in_advance follower mqtt://127.0.0.1:1 bench-server "has space"
  ! dpkg-reconfigure tempestas-server >>"$STEP_LOG" 2>&1 || fail "a password with a space was accepted"
  test ! -e "$ENVIRONMENT_FILE" || fail "a refused answer wrote server.env"

  announce "Writing nothing while Postgres is down"
  systemctl stop "$cluster"
  systemctl mask --runtime --quiet "$cluster"
  answer_in_advance follower mqtt://127.0.0.1:1 bench-server bench-password
  ! dpkg-reconfigure tempestas-server >>"$STEP_LOG" 2>&1 || fail "configuring succeeded with Postgres down"
  test ! -e "$ENVIRONMENT_FILE" || fail "server.env was written with Postgres down"
  systemctl unmask --runtime --quiet "$cluster"
  systemctl start "$cluster"
  answer_in_advance follower mqtt://127.0.0.1:1 bench-server bench-password
  dpkg-reconfigure tempestas-server >>"$STEP_LOG" 2>&1 || fail "configuring did not recover once Postgres was back"
  require_healthy

  announce "Removing a follower, which stops it and keeps the settings; installing again, which turns it back on"
  apt-get remove -y -qq tempestas-server >>"$STEP_LOG" 2>&1 || fail "removing failed"
  ! systemctl is-active --quiet tempestas-server || fail "removing left the server running"
  test ! -e /usr/lib/tempestas/server || fail "removing left the code behind"
  test -f "$ENVIRONMENT_FILE" || fail "removing deleted server.env"
  apt-get install -y -qq "$newest_package" >>"$STEP_LOG" 2>&1 || fail "installing after a removal failed"
  systemctl is-enabled --quiet tempestas-server || fail "installing after a removal left the follower disabled"
  require_healthy

  announce "Undoing a removal of a follower, which starts it again"
  /var/lib/dpkg/info/tempestas-server.prerm remove >>"$STEP_LOG" 2>&1 || fail "prerm failed on a removal"
  ! systemctl is-active --quiet tempestas-server || fail "prerm left the server running on a removal"
  /var/lib/dpkg/info/tempestas-server.postinst abort-remove >>"$STEP_LOG" 2>&1 || fail "undoing the removal failed"
  systemctl is-active --quiet tempestas-server || fail "undoing the removal left the server off"
  systemctl is-enabled --quiet tempestas-server || fail "undoing the removal left the server disabled"

  announce "Removing a server disabled by hand, which stays off when installed again"
  systemctl disable --now --quiet tempestas-server
  apt-get remove -y -qq tempestas-server >>"$STEP_LOG" 2>&1 || fail "removing a disabled server failed"
  apt-get install -y -qq "$newest_package" >>"$STEP_LOG" 2>&1 || fail "installing over a disabled server failed"
  ! systemctl is-enabled --quiet tempestas-server || fail "installing again enabled a server disabled by hand"
  ! systemctl is-active --quiet tempestas-server || fail "installing again started a server disabled by hand"
  systemctl enable --now --quiet tempestas-server

  announce "Removing a leader, which stays off when installed again until it is demoted"
  reconfigure_at_prompts 2 mqtt://127.0.0.1:2 bench-leader "" || fail "promoting before the removal failed"
  sed -i "s/^CONTROLLER_ROLE=leader\$/CONTROLLER_ROLE=Leader/" "$ENVIRONMENT_FILE"
  systemctl reset-failed tempestas-server
  systemctl restart tempestas-server
  require_healthy
  test "$(read_running_setting CONTROLLER_ROLE)" = Leader || fail "the hand-capitalised role did not reach the server"
  apt-get remove -y -qq tempestas-server >>"$STEP_LOG" 2>&1 || fail "removing the leader failed"
  apt-get install -y -qq "$newest_package" >>"$STEP_LOG" 2>&1 || fail "installing over a removed leader failed"
  ! systemctl is-active --quiet tempestas-server || fail "installing again brought a removed leader back"
  ! systemctl is-enabled --quiet tempestas-server || fail "installing again enabled a removed leader"
  test ! -e "$STATE_DIRECTORY/server-stopped-by-removal" || fail "leaving a removed leader off kept the removal marker"
  apt-get install --reinstall -y -qq "$newest_package" >>"$STEP_LOG" 2>&1 || fail "reinstalling over a left-off leader failed"
  ! systemctl is-active --quiet tempestas-server || fail "reinstalling brought a left-off leader back"
  reconfigure_at_prompts 1 mqtt://127.0.0.1:1 bench-server "" || fail "demoting the removed leader failed"
  test "$(read_running_setting CONTROLLER_ROLE)" = follower || fail "the demoted box is not following"

  announce "Removing and purging, which keeps the database"
  apt-get remove -y -qq tempestas-server >>"$STEP_LOG" 2>&1 || fail "removing failed"
  apt-get purge -y -qq tempestas-server >>"$STEP_LOG" 2>&1 || fail "purging failed"
  test ! -e "$ENVIRONMENT_FILE" || fail "purging kept server.env"
  runuser -u postgres -- psql --quiet --no-psqlrc --tuples-only --command="SELECT 1 FROM pg_database WHERE datname = '\''tempestas'\''" | grep -q 1 ||
    fail "purging dropped the database"

  announce "Retrying a first install whose start failed, which then turns the server on"
  failing_start_directory=/run/systemd/system/tempestas-server.service.d
  mkdir -p "$failing_start_directory"
  printf "[Service]\nExecStartPre=/bin/false\n" >"$failing_start_directory/fail-to-start.conf"
  systemctl daemon-reload
  answer_in_advance follower mqtt://127.0.0.1:1 bench-server bench-password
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
  answer_in_advance leader mqtt://127.0.0.1:2 bench-leader bench-password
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
  answer_in_advance leader mqtt://127.0.0.1:2 bench-leader bench-password
  ! apt-get install -y -qq "$newest_package" >>"$STEP_LOG" 2>&1 || fail "a first install whose start failed reported success"
  rm -r "$failing_start_directory"
  systemctl mask --runtime --quiet tempestas-server
  dpkg --configure -a >>"$STEP_LOG" 2>&1 || fail "finishing the install of a masked server failed"
  test ! -e "$STATE_DIRECTORY/server-first-start-pending" || fail "leaving a masked server off kept the first start pending"
  systemctl unmask --runtime --quiet tempestas-server
  apt-get install --reinstall -y -qq "$newest_package" >>"$STEP_LOG" 2>&1 || fail "updating after the unmask failed"
  ! systemctl is-enabled --quiet tempestas-server || fail "an update enabled a server left off while masked"
  ! systemctl is-active --quiet tempestas-server || fail "an update started a server left off while masked"
'
echo "$(basename "$PACKAGE_FILE") installs, configures, updates, refuses, serves and removes cleanly on $DEBIAN_RELEASE" >&2
