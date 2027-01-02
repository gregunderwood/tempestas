#!/usr/bin/env bash
# tools/check-hub-deb.sh <tempestas-hub amd64 .deb> <tempestas-server amd64 .deb> <tempestas-archive-keyring .deb> <tempestas-upgrade .deb>
# On bookworm and trixie under systemd, takes the hub through install, start, an update across a migration, a revert,
# removal and purge. On trixie a running tempestas-server shares the machine, and must come through every hub step untouched.
# On both, the hub's owner then signs in and presses Upgrade, and the real upgrade unit moves the machine from one signed
# throwaway release to the next.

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
REQUESTS_FOLDER=/var/lib/tempestas-upgrade/requests
REPOSITORY_PORT=8645
ISSUER_PORT=7199
OWNER_EMAIL=owner@example.com
OIDC_CLIENT_ID=check-client
OIDC_CLIENT_SECRET=check-secret
RUNNING_RELEASE=9.0.0
OFFERED_RELEASE=9.0.1
UNIT_BEFORE_THE_HUB=0.5.0
# The update check reverts the newest migration by hand and expects the update to apply it again.
NEWEST_MIGRATION="$(sed -n 's/^export { \([A-Za-z]*\)[0-9]* }.*/\1/p' "$HERE/apps/hub/src/migrations/index.ts" | tail -n 1)"

source "$HERE/tools/lib/release-files.sh"
source "$HERE/tools/lib/systemd-container.sh"

fail() {
  echo "FAILED on $MACHINE_RELEASE: $1" >&2
  on_machine "journalctl --no-pager -n 30 -u tempestas-hub -u 'tempestas-hub-*' || true" >&2
  exit 1
}

announce() {
  echo "  $1" >&2
}

on_machine() {
  docker exec "$MACHINE" bash -euo pipefail -c "export DEBIAN_FRONTEND=noninteractive; $1"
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
  build_unit_from_before_the_hub "$WORK/tempestas-upgrade-before-the-hub.deb"
  build_newer_hub_package "$WORK/tempestas-hub.deb" "$WORK/tempestas-hub-newer.deb"
  bundle_owner_tools
  make_signed_releases
  chmod -R a+rX "$WORK"
}

# The fake sign-in and the owner's side of the page, each as one file the hub's own Node runs on the machine.
bundle_owner_tools() {
  local tool
  for tool in run-fake-oidc-issuer press-upgrade-as-owner; do
    (cd "$HERE" && npx esbuild "apps/hub/src/testing/$tool.ts" --bundle --platform=node --format=cjs --log-level=warning \
      --tsconfig=tsconfig.base.json --outfile="$WORK/$tool.cjs")
  done
}

build_hub_package_of_release() {
  local release="$1" release_folder="$2" unpacked
  unpacked="$(mktemp -d)"
  dpkg-deb --raw-extract "$HUB_PACKAGE_FILE" "$unpacked"
  sed -i "s/^Version: .*/Version: $release/" "$unpacked/DEBIAN/control"
  echo "$release" >"$unpacked/usr/lib/tempestas-hub/product-version"
  dpkg-deb --root-owner-group -Zxz --build "$unpacked" "$release_folder/tempestas-hub_${release}_amd64.deb" >/dev/null
  rm -rf "${unpacked:?}"
}

# Two releases that differ in the hub alone, signed with a throwaway key and laid out as a machine's mirror serves them.
make_signed_releases() {
  local served="$WORK/served" release release_folder newest_folder
  mkdir -m 0700 "$KEYS/release"
  export GNUPGHOME="$KEYS/release"
  gpg --batch --quiet --passphrase '' --quick-generate-key 'check release <release@tempestas.invalid>' ed25519 sign never
  gpg --batch --quiet --output "$WORK/keyring.gpg" --export
  for release in "$RUNNING_RELEASE" "$OFFERED_RELEASE"; do
    release_folder="$served/pool/v$release"
    mkdir -p "$release_folder"
    build_hub_package_of_release "$release" "$release_folder"
    cp "$SERVER_PACKAGE_FILE" "$KEYRING_PACKAGE_FILE" "$UPGRADE_PACKAGE_FILE" "$release_folder/"
  done
  newest_folder="$served/pool/v$OFFERED_RELEASE"
  "$HERE/tools/mirror-tool.sh" write-index "$newest_folder" "v$OFFERED_RELEASE" "$served/pool/v$RUNNING_RELEASE" >/dev/null
  mv "$newest_folder/$PACKAGES_INDEX_FILE" "$served/"
  gpg --batch --quiet --clearsign --output "$served/$SIGNED_RELEASE_FILE" "$newest_folder/$UNSIGNED_RELEASE_FILE"
  rm "$newest_folder/$UNSIGNED_RELEASE_FILE"
  cat >"$WORK/tempestas.sources" <<SOURCE
Types: deb
URIs: http://127.0.0.1:$REPOSITORY_PORT/
Suites: ./
Signed-By: $CHECK_FOLDER/keyring.gpg
SOURCE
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
  on_machine "sed -n 's/^$1=//p' $HUB_ENVIRONMENT_FILE"
}

read_hub_process() {
  on_machine "systemctl show --property=MainPID --value tempestas-hub"
}

count_hub_backups() {
  on_machine "ls $HUB_BACKUP_FOLDER | grep -c '^tempestas_hub-.*\.dump$' || true"
}

# What a hub step must never change: the server's process, its settings, the agent's, its schema and its record of migrations.
fingerprint_server() {
  on_machine "systemctl show --property=MainPID --value tempestas-server
    sha256sum /etc/tempestas/server.env /var/lib/tempestas/applied-migrations.json
    if [ -f /etc/tempestas/agent.env ]; then sha256sum /etc/tempestas/agent.env; fi
    runuser -u postgres -- psql --no-psqlrc -At -d tempestas -c 'SELECT name FROM migrations ORDER BY id' | sha256sum"
}

require_server_untouched() {
  if [ "$HAS_SERVER" = no ]; then
    return
  fi
  [ "$(fingerprint_server)" = "$SERVER_FINGERPRINT" ] || fail "$1 changed tempestas-server's process, settings or schema"
  on_machine "systemctl is-active --quiet tempestas-server" || fail "$1 stopped tempestas-server"
}

require_healthy_hub() {
  on_machine "$NODE -e '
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
  on_machine "curl -fsS $HUB_URL/ | grep -q '<hub-root'" || fail "the hub did not serve hub-web's page at /"
  on_machine "curl -fsS $HUB_URL/sites | grep -q '<hub-root'" || fail "the hub did not serve hub-web's page for /sites"
  on_machine "curl -fsS -o /dev/null $HUB_URL/favicon.ico" || fail "the hub did not serve hub-web's files"
  [ "$(on_machine "curl -s -o /dev/null -w '%{http_code}' $HUB_URL/api/no-such-route")" = 404 ] ||
    fail "an unknown /api path was answered with a page, not a 404"
}

install_server_beside() {
  announce "Installing tempestas-server as a follower, which keeps running through every hub step"
  on_machine "debconf-set-selections <<ANSWERS
tempestas-server tempestas-server/system select join
tempestas-server tempestas-server/broker-url string $STAND_IN_BROKER_URL
tempestas-server tempestas-server/broker-username string check-server
tempestas-server tempestas-server/broker-password password check-password
ANSWERS
    apt-get install -y -qq $CHECK_FOLDER/tempestas-server.deb >/dev/null 2>&1" || fail "installing tempestas-server failed"
  on_machine "systemctl is-active --quiet tempestas-server" || fail "tempestas-server is not running before the hub arrives"
  SERVER_FINGERPRINT="$(fingerprint_server)"
}

check_install_waits_for_its_owner() {
  announce "Installing the hub, which makes its database and settings, migrates, and waits for its owner's settings"
  on_machine "apt-get install -y -qq $CHECK_FOLDER/tempestas-hub.deb >/tmp/hub-install.log 2>&1" ||
    fail "installing the hub failed: $(on_machine "tail -n 5 /tmp/hub-install.log")"
  on_machine "grep -q 'installed but not started' /tmp/hub-install.log" || fail "the install did not say what the hub still needs"
  ! on_machine "systemctl is-enabled --quiet tempestas-hub" || fail "the hub was enabled without its owner's settings"
  ! on_machine "systemctl is-active --quiet tempestas-hub" || fail "the hub was started without its owner's settings"
  [ "$(on_machine "stat -c '%a %U' $HUB_ENVIRONMENT_FILE")" = "600 root" ] || fail "hub.env is not 0600 root"
  [ "$(read_hub_setting DATABASE_USER)" = tempestas_hub ] || fail "the hub does not use its own database role"
  [ "$(read_hub_setting HUB_PUBLIC_ORIGIN)" = http://localhost:7100 ] || fail "the hub's origin is not localhost on its own port"
  [ "$(read_hub_setting HUB_SESSION_KEY | wc -c)" -gt 32 ] || fail "the install did not generate a session key"
  on_machine "grep -q HubIdentity $HUB_RECORD" || fail "the first install did not record the migrations it applied"
  [ "$(count_hub_backups)" -ge 1 ] || fail "no backup was taken before migrating"
  on_machine "runuser -u postgres -- psql --no-psqlrc -At -c \"SELECT datdba::regrole FROM pg_database WHERE datname = 'tempestas_hub'\" | grep -qx tempestas_hub" ||
    fail "the hub's database is not owned by its own role"
  require_server_untouched "installing the hub"
}

give_owner_settings() {
  on_machine "printf '%s\\n' HUB_OWNER_EMAIL=$OWNER_EMAIL OIDC_CLIENT_ID=$OIDC_CLIENT_ID OIDC_CLIENT_SECRET=$OIDC_CLIENT_SECRET >>$HUB_ENVIRONMENT_FILE"
}

check_owner_starts_the_hub() {
  announce "Starting the hub once its owner's settings are in, which serves health and hub-web's pages itself"
  give_owner_settings
  on_machine "systemctl enable --now --quiet tempestas-hub" || fail "the hub did not start"
  require_healthy_hub
  require_hub_serves_its_own_pages
  on_machine "tempestas-hub invite visitor@example.com | grep -q 'Invited visitor@example.com'" ||
    fail "the tempestas-hub command did not reach the hub's database"
  require_server_untouched "starting the hub"
}

# The last migration is reverted by hand, so the update finds one pending, as a release that adds one would.
check_update_across_a_migration() {
  announce "Updating across a migration, which backs up, migrates, records it and restarts the hub"
  local previous_version previous_process backups_before settings_before
  previous_version="$(on_machine "dpkg-query --show --showformat='\${Version}' tempestas-hub")"
  on_machine "systemctl start tempestas-hub-migrate@revert.service" || fail "reverting the last migration by hand failed"
  previous_process="$(read_hub_process)"
  backups_before="$(count_hub_backups)"
  settings_before="$(on_machine "sha256sum $HUB_ENVIRONMENT_FILE")"
  on_machine "apt-get install -y -qq $CHECK_FOLDER/tempestas-hub-newer.deb >/dev/null 2>&1" || fail "updating the hub failed"
  on_machine "test -f $HUB_STATE_FOLDER/applied-migrations-$previous_version.json" || fail "the update did not set the old record aside"
  on_machine "grep -q $NEWEST_MIGRATION $HUB_RECORD" || fail "the update did not record $NEWEST_MIGRATION, the migration it applied"
  [ "$(count_hub_backups)" -gt "$backups_before" ] || fail "the update migrated without a fresh backup"
  [ "$(read_hub_process)" != "$previous_process" ] || fail "the update did not restart the hub"
  [ "$(on_machine "sha256sum $HUB_ENVIRONMENT_FILE")" = "$settings_before" ] || fail "the update rewrote hub.env"
  require_healthy_hub
  require_server_untouched "updating the hub"
}

check_revert_applied() {
  announce "Reverting what this version applied, as going back a version starts"
  on_machine "systemctl stop tempestas-hub && systemctl start tempestas-hub-migrate@revert-applied.service" ||
    fail "revert-applied failed"
  on_machine "grep -qx '\[\]' $HUB_RECORD" || fail "revert-applied did not clear the record"
  on_machine "systemctl reset-failed tempestas-hub-migrate@show.service; ! systemctl start tempestas-hub-migrate@show.service 2>/dev/null"
  [ "$(on_machine "systemctl show --property=ExecMainStatus --value tempestas-hub-migrate@show.service")" = 3 ] ||
    fail "after revert-applied, show did not find the reverted migration pending"
  on_machine "systemctl start tempestas-hub-migrate@run.service tempestas-hub" || fail "migrating forward again failed"
  require_healthy_hub
  require_server_untouched "reverting the hub's migrations"
}

check_left_off_stays_off() {
  announce "Reinstalling a hub turned off by hand, which leaves it off"
  on_machine "systemctl disable --now --quiet tempestas-hub"
  on_machine "apt-get install -y -qq --reinstall $CHECK_FOLDER/tempestas-hub-newer.deb >/dev/null 2>&1" || fail "reinstalling failed"
  ! on_machine "systemctl is-active --quiet tempestas-hub" || fail "reinstalling started a hub turned off by hand"
  ! on_machine "systemctl is-enabled --quiet tempestas-hub" || fail "reinstalling enabled a hub turned off by hand"
  on_machine "systemctl enable --now --quiet tempestas-hub"
  require_healthy_hub
}

# v0.5.0's own scripts, whose unit has no rule for the hub's user.
build_unit_from_before_the_hub() {
  local package_file="$1" unpacked script
  unpacked="$(mktemp -d)"
  dpkg-deb --raw-extract "$UPGRADE_PACKAGE_FILE" "$unpacked"
  for script in postinst prerm postrm; do
    git -C "$HERE" show "v$UNIT_BEFORE_THE_HUB:apps/upgrade/packaging/$script" >"$unpacked/DEBIAN/$script"
  done
  git -C "$HERE" show "v$UNIT_BEFORE_THE_HUB:apps/upgrade/packaging/run-upgrade" >"$unpacked/usr/lib/tempestas/upgrade/run-upgrade"
  sed -i -e "s/^Version: .*/Version: $UNIT_BEFORE_THE_HUB/" -e '/^X-Tempestas-Hub-Requests:/d' "$unpacked/DEBIAN/control"
  dpkg-deb --root-owner-group -Zxz --build "$unpacked" "$package_file" >/dev/null
  rm -rf "${unpacked:?}"
}

install_unit_from_before_the_hub() {
  on_machine "apt-get install -y -qq $CHECK_FOLDER/tempestas-archive-keyring.deb $CHECK_FOLDER/tempestas-upgrade-before-the-hub.deb >/dev/null 2>&1" ||
    fail "installing the keyring and v$UNIT_BEFORE_THE_HUB's upgrade unit failed"
}

can_hub_leave_a_request() {
  on_machine "runuser -u tempestas-hub -- sh -c 'touch $REQUESTS_FOLDER/.probe && rm $REQUESTS_FOLDER/.probe' 2>/dev/null"
}

check_older_unit_keeps_the_hub_out() {
  announce "Leaving v$UNIT_BEFORE_THE_HUB's upgrade unit shut to the hub, as it would take a single package, until a newer unit opens it"
  [ "$(on_machine "dpkg-query -W -f '\${Version}' tempestas-upgrade")" = "$UNIT_BEFORE_THE_HUB" ] ||
    fail "the machine no longer has v$UNIT_BEFORE_THE_HUB's upgrade unit"
  [ "$(on_machine "stat -c '%a %U %G' $REQUESTS_FOLDER")" = "700 tempestas tempestas" ] ||
    fail "installing the hub opened the request folder of a unit that takes a single package from it"
  ! can_hub_leave_a_request || fail "the hub's user can leave v$UNIT_BEFORE_THE_HUB's upgrade unit a request"
  install_upgrade_unit
  can_hub_leave_a_request || fail "the newer upgrade unit did not let the hub's user leave a request"
}

install_upgrade_unit() {
  on_machine "apt-get install -y -qq $CHECK_FOLDER/tempestas-archive-keyring.deb $CHECK_FOLDER/tempestas-upgrade.deb >/dev/null 2>&1" ||
    fail "installing the keyring and the upgrade unit failed"
}

check_upgrade_unit_installed_after_the_hub() {
  local previous_process
  announce "Installing the upgrade unit beside a running hub, which restarts once to be let into its new folder"
  previous_process="$(read_hub_process)"
  install_upgrade_unit
  require_healthy_hub
  [ "$(read_hub_process)" != "$previous_process" ] || fail "the hub still runs in a sandbox that cannot write the new folder"
}

require_request_folder_shared_with_the_hub() {
  [ "$(on_machine "stat -c '%a %U %G' $REQUESTS_FOLDER")" = "1770 tempestas tempestas-hub" ] ||
    fail "the upgrade unit's request folder is not the server's and the hub's alone"
  ! on_machine "id -nG tempestas-hub | tr ' ' '\\n' | grep -qx tempestas" || fail "the hub's user joined the server's group"
}

serve_signed_releases() {
  on_machine "install -m 0644 $CHECK_FOLDER/tempestas.sources /etc/apt/sources.list.d/tempestas.sources
    printf '%s\n' TEMPESTAS_ARCHIVE_KEYRING=$CHECK_FOLDER/keyring.gpg OIDC_ISSUER_URL=http://127.0.0.1:$ISSUER_PORT >>$HUB_ENVIRONMENT_FILE"
  docker exec -d "$MACHINE" python3 -m http.server --bind 127.0.0.1 --directory "$CHECK_FOLDER/served" "$REPOSITORY_PORT"
  docker exec -d --env "FAKE_OIDC_PORT=$ISSUER_PORT" --env "OIDC_CLIENT_ID=$OIDC_CLIENT_ID" \
    --env "OIDC_CLIENT_SECRET=$OIDC_CLIENT_SECRET" "$MACHINE" "$NODE" "$CHECK_FOLDER/run-fake-oidc-issuer.cjs"
  on_machine "for attempt in \$(seq 50); do
      curl -fsS -o /dev/null http://127.0.0.1:$REPOSITORY_PORT/InRelease &&
        curl -fsS -o /dev/null http://127.0.0.1:$ISSUER_PORT/jwks && exit 0
      sleep 0.2
    done 2>/dev/null
    exit 1" || fail "the throwaway releases or the fake sign-in did not start"
  on_machine "apt-get update -qq && apt-get install -y -qq --allow-downgrades tempestas-hub=$RUNNING_RELEASE >/dev/null 2>&1" ||
    fail "putting the machine on $RUNNING_RELEASE failed"
  on_machine "systemctl restart tempestas-hub"
  require_healthy_hub
}

press_upgrade_as_owner() {
  on_machine "$NODE $CHECK_FOLDER/press-upgrade-as-owner.cjs http://localhost:7100 $OWNER_EMAIL $OFFERED_RELEASE $*" | sed 's/^/    /' >&2
}

# The upgrade would restart the controller too, so a hub that cannot ask it about its lights must not start one.
check_upgrade_refused_beside_a_silent_controller() {
  on_machine "systemctl stop tempestas-server"
  press_upgrade_as_owner refused || fail "the hub did not refuse an upgrade beside a controller that does not answer"
  [ "$(on_machine "dpkg-query -W -f '\${Version}' tempestas-hub")" = "$RUNNING_RELEASE" ] || fail "the refused upgrade changed the hub"
  on_machine "systemctl start tempestas-server"
  on_machine "for attempt in \$(seq $HEALTH_WAIT_SECONDS); do curl -fsS -o /dev/null http://127.0.0.1:7000/api/devices 2>/dev/null && exit 0; sleep 1; done; exit 1" ||
    fail "tempestas-server did not come back"
  SERVER_FINGERPRINT="$(fingerprint_server)"
}

# The path unit starts for a file already there, so a request left behind would install as soon as it came back.
check_untaken_request_is_taken_back() {
  announce "Taking back a request the upgrade unit never took, so nothing installs when its watcher comes back"
  on_machine "systemctl stop tempestas-upgrade.path"
  press_upgrade_as_owner untaken || fail "the hub did not take back a request nobody took"
  on_machine "[ ! -e $REQUESTS_FOLDER/request ]" || fail "the request nobody took is still there"
  on_machine "systemctl start tempestas-upgrade.path && sleep 3"
  [ "$(on_machine "dpkg-query -W -f '\${Version}' tempestas-hub")" = "$RUNNING_RELEASE" ] ||
    fail "the hub moved on a request it had taken back"
}

check_hub_upgrades_itself() {
  announce "Moving the machine from release $RUNNING_RELEASE to $OFFERED_RELEASE, as the hub's owner presses Upgrade"
  require_request_folder_shared_with_the_hub
  serve_signed_releases
  if [ "$HAS_SERVER" = yes ]; then
    check_upgrade_refused_beside_a_silent_controller
  else
    check_untaken_request_is_taken_back
  fi
  press_upgrade_as_owner || fail "the hub's owner could not upgrade it"
  [ "$(on_machine "dpkg-query -W -f '\${Version}' tempestas-hub")" = "$OFFERED_RELEASE" ] ||
    fail "the hub says it upgraded, but dpkg does not list $OFFERED_RELEASE"
  require_healthy_hub
  require_server_untouched "the hub's own upgrade"
}

check_remove_and_purge() {
  announce "Removing, which stops the hub and keeps its settings, then purging, which keeps only its database and backups"
  on_machine "apt-get remove -y -qq tempestas-hub >/dev/null 2>&1" || fail "removing the hub failed"
  ! on_machine "systemctl is-active --quiet tempestas-hub" || fail "removing left the hub running"
  on_machine "test -f $HUB_ENVIRONMENT_FILE" || fail "removing deleted hub.env"
  on_machine "apt-get purge -y -qq tempestas-hub >/dev/null 2>&1" || fail "purging the hub failed"
  ! on_machine "test -e $HUB_ENVIRONMENT_FILE" || fail "purging left hub.env"
  ! on_machine "test -e /usr/lib/tempestas-hub" || fail "purging left the hub's files"
  on_machine "runuser -u postgres -- psql --no-psqlrc -At -c \"SELECT 1 FROM pg_database WHERE datname = 'tempestas_hub'\" | grep -qx 1" ||
    fail "purging dropped the hub's database"
  [ "$(count_hub_backups)" -ge 1 ] || fail "purging deleted the hub's backups"
  require_server_untouched "removing and purging the hub"
}

check_on() {
  MACHINE_RELEASE="$1"
  HAS_SERVER="$2"
  MACHINE="$CHECK_NAME-$MACHINE_RELEASE"
  echo "Checking $(basename "$HUB_PACKAGE_FILE") on Debian $MACHINE_RELEASE under systemd, server beside it: $HAS_SERVER" >&2
  build_systemd_image "$MACHINE_RELEASE"
  boot_systemd_container "$MACHINE" "$MACHINE_RELEASE" "$WORK" "$CHECK_FOLDER" || fail "systemd did not finish booting"
  on_machine "apt-get update -qq && apt-get install -y -qq curl python3 postgresql >/dev/null 2>&1" || fail "installing PostgreSQL failed"
  if [ "$HAS_SERVER" = yes ]; then
    install_unit_from_before_the_hub
    install_server_beside
  fi
  check_install_waits_for_its_owner
  check_owner_starts_the_hub
  if [ "$HAS_SERVER" = yes ]; then
    check_older_unit_keeps_the_hub_out
  else
    check_upgrade_unit_installed_after_the_hub
  fi
  check_update_across_a_migration
  check_revert_applied
  check_left_off_stays_off
  check_hub_upgrades_itself
  check_remove_and_purge
  docker rm -f "$MACHINE" >/dev/null
}

# Apart from the shared folder, which the containers read and gpg would call unsafe.
KEYS="$(mktemp -d)"
trap 'remove_check_containers; rm -rf "${WORK:-}" "${KEYS:?}"' EXIT
require_no_package_depends_on_the_hub
prepare_check_folder
for release in "${RELEASES_WITH_SERVER[@]}"; do
  check_on "$release" yes
done
for release in "${RELEASES_WITHOUT_SERVER[@]}"; do
  check_on "$release" no
done
echo "tempestas-hub installs, serves, updates across a migration, reverts, upgrades itself and purges, and leaves the server untouched" >&2
