#!/usr/bin/env bash
# tools/check-server-deb.sh <tempestas-server amd64 .deb>
# Installs the package in a clean trixie container, sets it up as a follower, migrates, checks its health, then removes it.

set -euo pipefail

PACKAGE_FILE="$(realpath "$1")"
DEBIAN_RELEASE=trixie

echo "Checking $(basename "$PACKAGE_FILE") on Debian $DEBIAN_RELEASE" >&2
docker run --rm --volume "$PACKAGE_FILE:/tmp/tempestas-server.deb:ro" "debian:$DEBIAN_RELEASE" bash -euo pipefail -c '
  export DEBIAN_FRONTEND=noninteractive
  NODE=/usr/lib/tempestas/node/bin/node
  SERVER=/usr/lib/tempestas/server/main.js
  apt-get update -qq
  apt-get install -y -qq /tmp/tempestas-server.deb >/dev/null
  getent passwd tempestas >/dev/null
  test -f /usr/lib/systemd/system/tempestas-server.service
  test -f /usr/lib/systemd/system/tempestas-migrate@run.service.d/migrate-requires-backup.conf
  test -f /usr/lib/tempestas/web/index.html
  echo "  Node $("$NODE" --version), product version $(cat /usr/lib/tempestas/product-version)"

  pg_ctlcluster "$(ls /etc/postgresql)" main start
  printf "follower\nmqtt://127.0.0.1:1\nbench-server\nbench-password\n7000\n" | tempestas setup
  test "$(stat -c "%a %U" /etc/tempestas/server.env)" = "600 root"
  printf "follower\n\n\n\n\n" | tempestas setup
  grep -qx "MQTT_PASSWORD=bench-password" /etc/tempestas/server.env

  set -a
  . /etc/tempestas/server.env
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
  test -f /etc/tempestas/server.env
'
echo "$(basename "$PACKAGE_FILE") installs, sets up, migrates, serves and removes cleanly on $DEBIAN_RELEASE" >&2
