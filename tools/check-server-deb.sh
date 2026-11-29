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

# systemd as PID 1 needs the host's cgroups and a writable /run.
boot_container() {
  docker run --detach --name "$CONTAINER" --privileged --cgroupns=host \
    --volume /sys/fs/cgroup:/sys/fs/cgroup:rw --tmpfs /run --tmpfs /run/lock \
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

  step() { echo "  $*"; }
  STEP_LOG=/var/log/tempestas-check.log
  fail() { echo "FAILED: $*" >&2; tail -n 30 "$STEP_LOG" >&2; exit 1; }
  setting() { sed -n "s/^$1=//p" "$ENVIRONMENT_FILE"; }
  answer() {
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
  saved_broker_password() {
    echo "get tempestas-server/broker-password" | debconf-communicate tempestas-server | cut -d" " -f2-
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

  until systemctl is-system-running 2>/dev/null | grep -qE "running|degraded"; do sleep 1; done
  apt-get update -qq

  step "Installing with nobody to answer, which installs Postgres and leaves the server unconfigured"
  apt-get install -y -qq /srv/tempestas-server.deb >/dev/null 2>&1
  test ! -e "$ENVIRONMENT_FILE" || fail "an unanswered install wrote server.env"
  ! systemctl is-enabled --quiet tempestas-server || fail "an unanswered install enabled the server"
  echo "    Node $("$NODE" --version), product version $(cat /usr/lib/tempestas/product-version)"

  step "Configuring as a follower, which migrates after a backup and starts the server"
  answer follower mqtt://127.0.0.1:1 bench-server bench-password
  dpkg-reconfigure tempestas-server >>"$STEP_LOG" 2>&1 || fail "configuring as a follower failed"
  test "$(stat -c "%a %U" "$ENVIRONMENT_FILE")" = "600 root" || fail "server.env is not 0600 root"
  test "$(setting MQTT_PASSWORD)" = bench-password || fail "the broker password did not reach server.env"
  test -z "$(saved_broker_password)" || fail "debconf still holds the broker password"
  systemctl is-active --quiet tempestas-server || fail "the server is not running"
  require_healthy
  grep -q "\"" "$STATE_DIRECTORY/applied-migrations.json" || fail "the migrations were not recorded"
  ls /var/backups/tempestas/tempestas-*.dump >/dev/null || fail "no backup was taken before migrating"

  step "Reconfiguring as the leader at the prompts, where an unusable password is asked again"
  reconfigure_at_prompts 2 mqtt://127.0.0.1:2 bench-leader "has space" leader-password || fail "reconfiguring as the leader failed"
  test "$(setting CONTROLLER_ROLE)" = leader || fail "reconfiguring did not change the role"
  test "$(setting MQTT_URL)" = mqtt://127.0.0.1:2 || fail "reconfiguring did not change the broker URL"
  test "$(setting MQTT_PASSWORD)" = leader-password || fail "the password was not asked again"
  test -f "$STATE_DIRECTORY/applied-migrations.json" || fail "reconfiguring set the migration record aside"

  step "Reconfiguring as a follower with no new password, which keeps it"
  reconfigure_at_prompts 1 mqtt://127.0.0.1:1 bench-server "" || fail "reconfiguring as a follower failed"
  test "$(setting CONTROLLER_ROLE)" = follower || fail "the box did not go back to following"
  test "$(setting MQTT_PASSWORD)" = leader-password || fail "an empty password did not keep the old one"
  configured="$(sha256sum "$ENVIRONMENT_FILE")"

  step "Reinstalling, which asks nothing and changes nothing"
  apt-get install -y -qq --reinstall /srv/tempestas-server.deb >>"$STEP_LOG" 2>&1 || fail "reinstalling failed"
  test "$(sha256sum "$ENVIRONMENT_FILE")" = "$configured" || fail "reinstalling changed server.env"
  ! ls "$STATE_DIRECTORY"/applied-migrations-*.json 2>/dev/null || fail "reinstalling set the migration record aside"

  step "Updating to a newer version, which sets the old version'\''s record aside and restarts"
  installed_version="$(dpkg-query --show --showformat="\${Version}" tempestas-server)"
  dpkg-deb --raw-extract /srv/tempestas-server.deb /tmp/newer
  sed -i "s/^Version: .*/&+newer/" /tmp/newer/DEBIAN/control
  dpkg-deb --root-owner-group --build /tmp/newer /tmp/tempestas-server-newer.deb >/dev/null
  apt-get install -y -qq /tmp/tempestas-server-newer.deb >>"$STEP_LOG" 2>&1 || fail "updating failed"
  test "$(sha256sum "$ENVIRONMENT_FILE")" = "$configured" || fail "updating changed server.env"
  test -f "$STATE_DIRECTORY/applied-migrations-$installed_version.json" || fail "updating did not set the old record aside"
  require_healthy

  step "Refusing to run a hand-installed unit in /etc"
  cp /usr/lib/systemd/system/tempestas-server.service /etc/systemd/system/
  systemctl daemon-reload
  ! dpkg-reconfigure tempestas-server >>"$STEP_LOG" 2>&1 || fail "a hand-installed unit was accepted"
  rm /etc/systemd/system/tempestas-server.service
  systemctl daemon-reload

  step "Refusing an unusable answer given in advance, and writing nothing"
  mv "$ENVIRONMENT_FILE" /tmp/server.env.saved
  answer follower mqtt://127.0.0.1:1 bench-server "has space"
  ! dpkg-reconfigure tempestas-server >>"$STEP_LOG" 2>&1 || fail "a password with a space was accepted"
  test ! -e "$ENVIRONMENT_FILE" || fail "a refused answer wrote server.env"

  step "Writing nothing while Postgres is down"
  cluster="postgresql@$(ls /etc/postgresql)-main"
  systemctl stop "$cluster"
  systemctl mask --runtime "$cluster" >/dev/null 2>&1
  answer follower mqtt://127.0.0.1:1 bench-server bench-password
  ! dpkg-reconfigure tempestas-server >>"$STEP_LOG" 2>&1 || fail "configuring succeeded with Postgres down"
  test ! -e "$ENVIRONMENT_FILE" || fail "server.env was written with Postgres down"
  systemctl unmask --runtime "$cluster" >/dev/null 2>&1
  systemctl start "$cluster"
  answer follower mqtt://127.0.0.1:1 bench-server bench-password
  dpkg-reconfigure tempestas-server >>"$STEP_LOG" 2>&1 || fail "configuring did not recover once Postgres was back"
  require_healthy

  step "Removing, which stops the server and keeps the settings; purging, which keeps the database"
  apt-get remove -y -qq tempestas-server >/dev/null 2>&1
  ! systemctl is-active --quiet tempestas-server || fail "removing left the server running"
  test ! -e /usr/lib/tempestas/server || fail "removing left the code behind"
  test -f "$ENVIRONMENT_FILE" || fail "removing deleted server.env"
  apt-get purge -y -qq tempestas-server >/dev/null 2>&1
  test ! -e "$ENVIRONMENT_FILE" || fail "purging kept server.env"
  runuser -u postgres -- psql --quiet --no-psqlrc --tuples-only --command="SELECT 1 FROM pg_database WHERE datname = '\''tempestas'\''" | grep -q 1 ||
    fail "purging dropped the database"
'
echo "$(basename "$PACKAGE_FILE") installs, configures, updates, refuses, serves and removes cleanly on $DEBIAN_RELEASE" >&2
