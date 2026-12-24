#!/usr/bin/env bash
# tools/check-hub-deb.sh <tempestas-hub amd64 .deb> <tempestas-server amd64 .deb> <tempestas-archive-keyring .deb> <tempestas-upgrade .deb>
# On bookworm and trixie under systemd, takes the hub through install, start, an update across a migration, a revert,
# removal and purge. On trixie a running tempestas-server shares the box, and must come through every hub step untouched.

set -euo pipefail
shopt -s inherit_errexit

HERE="$(cd "$(dirname "$0")/.." && pwd)"
USAGE="Usage: tools/check-hub-deb.sh <tempestas-hub .deb> <tempestas-server .deb> <tempestas-archive-keyring .deb> <tempestas-upgrade .deb>"
HUB_PACKAGE_FILE="$(realpath "${1:?$USAGE}")"
SERVER_PACKAGE_FILE="$(realpath "${2:?$USAGE}")"
KEYRING_PACKAGE_FILE="$(realpath "${3:?$USAGE}")"
UPGRADE_PACKAGE_FILE="$(realpath "${4:?$USAGE}")"
CHECK_NAME="tempestas-hub-check-$$"
# The server needs PostgreSQL 17, which bookworm's own archive does not carry, so it joins the check on trixie only.
RELEASES_WITH_SERVER=(trixie)
RELEASES_WITHOUT_SERVER=(bookworm)
CHECK_FOLDER=/srv/check
HUB_ENVIRONMENT_FILE=/etc/tempestas/hub.env
HUB_STATE_FOLDER=/var/lib/tempestas-hub
HUB_RECORD="$HUB_STATE_FOLDER/applied-migrations.json"
HUB_BACKUP_FOLDER=/var/backups/tempestas-hub
HUB_URL=http://127.0.0.1:7100
NODE=/usr/lib/tempestas-hub/node/bin/node
STAND_IN_BROKER_URL=mqtt://192.0.2.1:1883
HEALTH_WAIT_SECONDS=60
# The update check reverts the newest migration by hand and expects the update to apply it again.
NEWEST_MIGRATION="$(sed -n 's/^export { \([A-Za-z]*\)[0-9]* }.*/\1/p' "$HERE/apps/hub/src/migrations/index.ts" | tail -n 1)"

source "$HERE/tools/lib/systemd-container.sh"

fail() {
  echo "FAILED on $BOX_RELEASE: $1" >&2
  on_box "journalctl --no-pager -n 30 -u tempestas-hub -u 'tempestas-hub-*' || true" >&2
  exit 1
}

announce() {
  echo "  $1" >&2
}

on_box() {
  docker exec "$BOX" bash -euo pipefail -c "export DEBIAN_FRONTEND=noninteractive; $1"
}

remove_check_containers() {
  docker ps -aq --filter "name=^$CHECK_NAME-" | xargs -r docker rm -f >/dev/null
}

prepare_check_folder() {
  WORK="$(mktemp -d)"
  cp "$HUB_PACKAGE_FILE" "$WORK/tempestas-hub.deb"
  cp "$SERVER_PACKAGE_FILE" "$WORK/tempestas-server.deb"
  cp "$KEYRING_PACKAGE_FILE" "$WORK/tempestas-archive-keyring.deb"
  cp "$UPGRADE_PACKAGE_FILE" "$WORK/tempestas-upgrade.deb"
  build_newer_hub_package "$WORK/tempestas-hub.deb" "$WORK/tempestas-hub-newer.deb"
}

build_newer_hub_package() {
  local package_file="$1" newer_package_file="$2" unpacked
  unpacked="$(mktemp -d)"
  dpkg-deb --raw-extract "$package_file" "$unpacked"
  sed -i 's/^Version: .*/&+newer/' "$unpacked/DEBIAN/control"
  dpkg-deb --root-owner-group -Zxz --build "$unpacked" "$newer_package_file" >/dev/null
  rm -rf "${unpacked:?}"
}

require_no_package_depends_on_the_hub() {
  local package_file
  for package_file in "$SERVER_PACKAGE_FILE" "$KEYRING_PACKAGE_FILE" "$UPGRADE_PACKAGE_FILE"; do
    if dpkg-deb --field "$package_file" Depends Pre-Depends Recommends | grep -q tempestas-hub; then
      echo "FAILED: $(basename "$package_file") asks for tempestas-hub, which is installed only where asked for" >&2
      exit 1
    fi
  done
}

read_hub_setting() {
  on_box "sed -n 's/^$1=//p' $HUB_ENVIRONMENT_FILE"
}

read_hub_process() {
  on_box "systemctl show --property=MainPID --value tempestas-hub"
}

count_hub_backups() {
  on_box "ls $HUB_BACKUP_FOLDER | grep -c '^tempestas_hub-.*\.dump$' || true"
}

# What a hub step must never change: the server's process, its settings, the agent's, its schema and its record of migrations.
fingerprint_server() {
  on_box "systemctl show --property=MainPID --value tempestas-server
    sha256sum /etc/tempestas/server.env /var/lib/tempestas/applied-migrations.json
    if [ -f /etc/tempestas/agent.env ]; then sha256sum /etc/tempestas/agent.env; fi
    runuser -u postgres -- psql --no-psqlrc -At -d tempestas -c 'SELECT name FROM migrations ORDER BY id' | sha256sum"
}

require_server_untouched() {
  if [ "$HAS_SERVER" = no ]; then
    return
  fi
  [ "$(fingerprint_server)" = "$SERVER_FINGERPRINT" ] || fail "$1 changed tempestas-server's process, settings or schema"
  on_box "systemctl is-active --quiet tempestas-server" || fail "$1 stopped tempestas-server"
}

require_healthy_hub() {
  on_box "$NODE -e '
    const deadline = Date.now() + $HEALTH_WAIT_SECONDS * 1000;
    (async () => {
      while (Date.now() < deadline) {
        try {
          const health = await (await fetch(\"$HUB_URL/api/health\")).json();
          if (health.isDatabaseReachable === true) process.exit(0);
        } catch {}
        await new Promise((resolve) => setTimeout(resolve, 1000));
      }
      process.exit(1);
    })();
  '" || fail "the hub did not report a reachable database"
}

# Any path hub-web routes, such as /sites, must come back as its page, and /api must stay the hub's own.
require_hub_serves_its_own_pages() {
  on_box "curl -fsS $HUB_URL/ | grep -q '<hub-root'" || fail "the hub did not serve hub-web's page at /"
  on_box "curl -fsS $HUB_URL/sites | grep -q '<hub-root'" || fail "the hub did not serve hub-web's page for /sites"
  on_box "curl -fsS -o /dev/null $HUB_URL/favicon.ico" || fail "the hub did not serve hub-web's files"
  [ "$(on_box "curl -s -o /dev/null -w '%{http_code}' $HUB_URL/api/no-such-route")" = 404 ] ||
    fail "an unknown /api path was answered with a page, not a 404"
}

install_server_beside() {
  announce "Installing tempestas-server as a follower, which keeps running through every hub step"
  on_box "debconf-set-selections <<ANSWERS
tempestas-server tempestas-server/system select join
tempestas-server tempestas-server/broker-url string $STAND_IN_BROKER_URL
tempestas-server tempestas-server/broker-username string check-server
tempestas-server tempestas-server/broker-password password check-password
ANSWERS
    apt-get install -y -qq $CHECK_FOLDER/tempestas-server.deb >/dev/null 2>&1" || fail "installing tempestas-server failed"
  on_box "systemctl is-active --quiet tempestas-server" || fail "tempestas-server is not running before the hub arrives"
  SERVER_FINGERPRINT="$(fingerprint_server)"
}

check_install_waits_for_its_owner() {
  announce "Installing the hub, which makes its database and settings, migrates, and waits for its owner's settings"
  on_box "apt-get install -y -qq $CHECK_FOLDER/tempestas-hub.deb >/tmp/hub-install.log 2>&1" ||
    fail "installing the hub failed: $(on_box "tail -n 5 /tmp/hub-install.log")"
  on_box "grep -q 'installed but not started' /tmp/hub-install.log" || fail "the install did not say what the hub still needs"
  ! on_box "systemctl is-enabled --quiet tempestas-hub" || fail "the hub was enabled without its owner's settings"
  ! on_box "systemctl is-active --quiet tempestas-hub" || fail "the hub was started without its owner's settings"
  [ "$(on_box "stat -c '%a %U' $HUB_ENVIRONMENT_FILE")" = "600 root" ] || fail "hub.env is not 0600 root"
  [ "$(read_hub_setting DATABASE_USER)" = tempestas_hub ] || fail "the hub does not use its own database role"
  [ "$(read_hub_setting HUB_PUBLIC_ORIGIN)" = http://localhost:7100 ] || fail "the hub's origin is not localhost on its own port"
  [ "$(read_hub_setting HUB_SESSION_KEY | wc -c)" -gt 32 ] || fail "the install did not generate a session key"
  on_box "grep -q HubIdentity $HUB_RECORD" || fail "the first install did not record the migrations it applied"
  [ "$(count_hub_backups)" -ge 1 ] || fail "no backup was taken before migrating"
  on_box "runuser -u postgres -- psql --no-psqlrc -At -c \"SELECT datdba::regrole FROM pg_database WHERE datname = 'tempestas_hub'\" | grep -qx tempestas_hub" ||
    fail "the hub's database is not owned by its own role"
  require_server_untouched "installing the hub"
}

give_owner_settings() {
  on_box "printf '%s\\n' HUB_OWNER_EMAIL=owner@example.com OIDC_CLIENT_ID=check-client OIDC_CLIENT_SECRET=check-secret >>$HUB_ENVIRONMENT_FILE"
}

check_owner_starts_the_hub() {
  announce "Starting the hub once its owner's settings are in, which serves health and hub-web's pages itself"
  give_owner_settings
  on_box "systemctl enable --now --quiet tempestas-hub" || fail "the hub did not start"
  require_healthy_hub
  require_hub_serves_its_own_pages
  on_box "tempestas-hub invite visitor@example.com | grep -q 'Invited visitor@example.com'" ||
    fail "the tempestas-hub command did not reach the hub's database"
  require_server_untouched "starting the hub"
}

# The last migration is reverted by hand, so the update finds one pending, as a release that adds one would.
check_update_across_a_migration() {
  announce "Updating across a migration, which backs up, migrates, records it and restarts the hub"
  local previous_version previous_process backups_before settings_before
  previous_version="$(on_box "dpkg-query --show --showformat='\${Version}' tempestas-hub")"
  on_box "systemctl start tempestas-hub-migrate@revert.service" || fail "reverting the last migration by hand failed"
  previous_process="$(read_hub_process)"
  backups_before="$(count_hub_backups)"
  settings_before="$(on_box "sha256sum $HUB_ENVIRONMENT_FILE")"
  on_box "apt-get install -y -qq $CHECK_FOLDER/tempestas-hub-newer.deb >/dev/null 2>&1" || fail "updating the hub failed"
  on_box "test -f $HUB_STATE_FOLDER/applied-migrations-$previous_version.json" || fail "the update did not set the old record aside"
  on_box "grep -q $NEWEST_MIGRATION $HUB_RECORD" || fail "the update did not record $NEWEST_MIGRATION, the migration it applied"
  [ "$(count_hub_backups)" -gt "$backups_before" ] || fail "the update migrated without a fresh backup"
  [ "$(read_hub_process)" != "$previous_process" ] || fail "the update did not restart the hub"
  [ "$(on_box "sha256sum $HUB_ENVIRONMENT_FILE")" = "$settings_before" ] || fail "the update rewrote hub.env"
  require_healthy_hub
  require_server_untouched "updating the hub"
}

check_revert_applied() {
  announce "Reverting what this version applied, as going back a version starts"
  on_box "systemctl stop tempestas-hub && systemctl start tempestas-hub-migrate@revert-applied.service" ||
    fail "revert-applied failed"
  on_box "grep -qx '\[\]' $HUB_RECORD" || fail "revert-applied did not clear the record"
  on_box "systemctl reset-failed tempestas-hub-migrate@show.service; ! systemctl start tempestas-hub-migrate@show.service 2>/dev/null"
  [ "$(on_box "systemctl show --property=ExecMainStatus --value tempestas-hub-migrate@show.service")" = 3 ] ||
    fail "after revert-applied, show did not find the reverted migration pending"
  on_box "systemctl start tempestas-hub-migrate@run.service tempestas-hub" || fail "migrating forward again failed"
  require_healthy_hub
  require_server_untouched "reverting the hub's migrations"
}

check_left_off_stays_off() {
  announce "Reinstalling a hub turned off by hand, which leaves it off"
  on_box "systemctl disable --now --quiet tempestas-hub"
  on_box "apt-get install -y -qq --reinstall $CHECK_FOLDER/tempestas-hub-newer.deb >/dev/null 2>&1" || fail "reinstalling failed"
  ! on_box "systemctl is-active --quiet tempestas-hub" || fail "reinstalling started a hub turned off by hand"
  ! on_box "systemctl is-enabled --quiet tempestas-hub" || fail "reinstalling enabled a hub turned off by hand"
  on_box "systemctl enable --now --quiet tempestas-hub"
  require_healthy_hub
}

check_remove_and_purge() {
  announce "Removing, which stops the hub and keeps its settings, then purging, which keeps only its database and backups"
  on_box "apt-get remove -y -qq tempestas-hub >/dev/null 2>&1" || fail "removing the hub failed"
  ! on_box "systemctl is-active --quiet tempestas-hub" || fail "removing left the hub running"
  on_box "test -f $HUB_ENVIRONMENT_FILE" || fail "removing deleted hub.env"
  on_box "apt-get purge -y -qq tempestas-hub >/dev/null 2>&1" || fail "purging the hub failed"
  ! on_box "test -e $HUB_ENVIRONMENT_FILE" || fail "purging left hub.env"
  ! on_box "test -e /usr/lib/tempestas-hub" || fail "purging left the hub's files"
  on_box "runuser -u postgres -- psql --no-psqlrc -At -c \"SELECT 1 FROM pg_database WHERE datname = 'tempestas_hub'\" | grep -qx 1" ||
    fail "purging dropped the hub's database"
  [ "$(count_hub_backups)" -ge 1 ] || fail "purging deleted the hub's backups"
  require_server_untouched "removing and purging the hub"
}

check_on() {
  BOX_RELEASE="$1"
  HAS_SERVER="$2"
  BOX="$CHECK_NAME-$BOX_RELEASE"
  echo "Checking $(basename "$HUB_PACKAGE_FILE") on Debian $BOX_RELEASE under systemd, server beside it: $HAS_SERVER" >&2
  build_systemd_image "$BOX_RELEASE"
  boot_systemd_container "$BOX" "$BOX_RELEASE" "$WORK" "$CHECK_FOLDER" || fail "systemd did not finish booting"
  on_box "apt-get update -qq && apt-get install -y -qq curl postgresql >/dev/null 2>&1" || fail "installing PostgreSQL failed"
  on_box "apt-get install -y -qq $CHECK_FOLDER/tempestas-archive-keyring.deb $CHECK_FOLDER/tempestas-upgrade.deb >/dev/null 2>&1" ||
    fail "installing the keyring and the upgrade unit failed"
  if [ "$HAS_SERVER" = yes ]; then
    install_server_beside
  fi
  check_install_waits_for_its_owner
  check_owner_starts_the_hub
  check_update_across_a_migration
  check_revert_applied
  check_left_off_stays_off
  check_remove_and_purge
  docker rm -f "$BOX" >/dev/null
}

trap 'remove_check_containers; rm -rf "${WORK:-}"' EXIT
require_no_package_depends_on_the_hub
prepare_check_folder
for release in "${RELEASES_WITH_SERVER[@]}"; do
  check_on "$release" yes
done
for release in "${RELEASES_WITHOUT_SERVER[@]}"; do
  check_on "$release" no
done
echo "tempestas-hub installs, serves, updates across a migration, reverts and purges, and leaves the server untouched" >&2
