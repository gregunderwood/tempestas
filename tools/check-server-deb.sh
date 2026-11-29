#!/usr/bin/env bash
# tools/check-server-deb.sh <tempestas-server amd64 .deb>
# In a clean trixie container: installs it unanswered, configures it as a follower, updates it, migrates, checks its health, removes and purges it.

set -euo pipefail

PACKAGE_FILE="$(realpath "$1")"
DEBIAN_RELEASE=trixie

echo "Checking $(basename "$PACKAGE_FILE") on Debian $DEBIAN_RELEASE" >&2
docker run --rm --volume "$PACKAGE_FILE:/tmp/tempestas-server.deb:ro" "debian:$DEBIAN_RELEASE" bash -euo pipefail -c '
  export DEBIAN_FRONTEND=noninteractive
  NODE=/usr/lib/tempestas/node/bin/node
  SERVER=/usr/lib/tempestas/server/main.js
  ENVIRONMENT_FILE=/etc/tempestas/server.env
  read_saved_broker_password() {
    echo "get tempestas-server/broker-password" | debconf-communicate tempestas-server | cut -d" " -f2-
  }

  apt-get update -qq
  apt-get install -y -qq postgresql >/dev/null 2>&1
  pg_ctlcluster "$(ls /etc/postgresql)" main start

  echo "  Installing with nobody to answer"
  apt-get install -y -qq /tmp/tempestas-server.deb >/dev/null
  getent passwd tempestas >/dev/null
  test -f /usr/lib/systemd/system/tempestas-migrate@run.service.d/migrate-requires-backup.conf
  test -f /usr/lib/tempestas/web/index.html
  test ! -e "$ENVIRONMENT_FILE"
  echo "  Node $("$NODE" --version), product version $(cat /usr/lib/tempestas/product-version)"

  echo "  Answering in advance, then reconfiguring"
  debconf-set-selections <<ANSWERS
tempestas-server tempestas-server/role select follower
tempestas-server tempestas-server/broker-url string mqtt://127.0.0.1:1
tempestas-server tempestas-server/broker-username string bench-server
tempestas-server tempestas-server/broker-password password bench-password
ANSWERS
  dpkg-reconfigure tempestas-server
  test "$(stat -c "%a %U" "$ENVIRONMENT_FILE")" = "600 root"
  grep -qx "CONTROLLER_ROLE=follower" "$ENVIRONMENT_FILE"
  grep -qx "MQTT_PASSWORD=bench-password" "$ENVIRONMENT_FILE"
  test -z "$(read_saved_broker_password)"

  echo "  Updating, which asks nothing and changes nothing"
  configured="$(sha256sum "$ENVIRONMENT_FILE")"
  apt-get install -y -qq --reinstall /tmp/tempestas-server.deb >/dev/null
  test "$(sha256sum "$ENVIRONMENT_FILE")" = "$configured"

  echo "  Reconfiguring with no new password, which keeps it"
  dpkg-reconfigure tempestas-server
  grep -qx "MQTT_PASSWORD=bench-password" "$ENVIRONMENT_FILE"

  set -a
  . "$ENVIRONMENT_FILE"
  set +a
  export NODE_ENV=production APPLIED_MIGRATIONS_FILE=/var/lib/tempestas/applied-migrations.json
  cd /var/lib/tempestas
  runuser -u tempestas -- "$NODE" "$SERVER" migrate:run | tail -n 1
  runuser -u tempestas -- "$NODE" "$SERVER" >/tmp/server.log 2>&1 &
  "$NODE" -e "
    const deadline = Date.now() + 60000;
    (async () => {
      while (Date.now() < deadline) {
        try {
          const health = await (await fetch(\"http://127.0.0.1:7000/api/health\")).json();
          if (health.db === true && (await fetch(\"http://127.0.0.1:7000/\")).ok) {
            console.log(\"  /api/health reports db: true, as\", health.productVersion);
            process.exit(0);
          }
        } catch {}
        await new Promise((resolve) => setTimeout(resolve, 1000));
      }
      process.exit(1);
    })();
  " || { tail -n 40 /tmp/server.log; exit 1; }
  kill %1

  apt-get remove -y -qq tempestas-server >/dev/null
  test ! -e /usr/lib/tempestas/server
  test -f "$ENVIRONMENT_FILE"
  apt-get purge -y -qq tempestas-server >/dev/null
  test ! -e "$ENVIRONMENT_FILE"
'
echo "$(basename "$PACKAGE_FILE") installs, configures, updates, serves, removes and purges cleanly on $DEBIAN_RELEASE" >&2
