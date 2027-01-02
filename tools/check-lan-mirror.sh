#!/usr/bin/env bash
# tools/check-lan-mirror.sh <mirror name> <mirror address> <port> <keyring .deb> <older version> <newer version> [package]
# Puts bookworm and trixie machines on a network whose only way out is a forwarder to a real mirror's port, then
# installs the older version of the package, tempestas-agent unless named, upgrades to the newer and goes back,
# showing GitHub out of reach.

set -euo pipefail
shopt -s inherit_errexit

HERE="$(cd "$(dirname "$0")/.." && pwd)"
USAGE="Usage: tools/check-lan-mirror.sh <mirror name> <mirror address> <port> <tempestas-archive-keyring .deb> <older version> <newer version> [package, tempestas-agent by default]"
MIRROR_HOST="${1:?$USAGE}"
MIRROR_ADDRESS="${2:?$USAGE}"
MIRROR_PORT="${3:?$USAGE}"
KEYRING_PACKAGE_FILE="$(realpath "${4:?$USAGE}")"
OLDER_VERSION="${5:?$USAGE}"
NEWER_VERSION="${6:?$USAGE}"
CHECK_NAME="tempestas-lan-mirror-check-$$"
NETWORK="$CHECK_NAME-lan"
FORWARDER="$CHECK_NAME-forwarder"
MACHINE_RELEASES=(bookworm trixie)
CHECKED_PACKAGE="${7:-tempestas-agent}"

source "$HERE/tools/lib/console.sh"

fail() {
  echo "FAILED: $1" >&2
  exit 1
}

remove_check_containers() {
  docker ps -aq --filter "name=^$CHECK_NAME-" | xargs -r docker rm -f >/dev/null
  docker network rm "$NETWORK" >/dev/null 2>&1 || true
}

# The one way out: the mirror's port, under the mirror's own name.
start_forwarder() {
  docker run -d --name "$FORWARDER" debian:trixie sleep infinity >/dev/null
  docker exec "$FORWARDER" bash -euo pipefail -c \
    "export DEBIAN_FRONTEND=noninteractive; apt-get update -qq && apt-get install -y -qq socat >/dev/null"
  docker network connect --alias "$MIRROR_HOST" "$NETWORK" "$FORWARDER"
  docker exec -d "$FORWARDER" socat "TCP-LISTEN:$MIRROR_PORT,fork,reuseaddr" "TCP:$MIRROR_ADDRESS:$MIRROR_PORT"
}

on_machine() {
  docker exec "$CHECK_NAME-$1" bash -euo pipefail -c "export DEBIAN_FRONTEND=noninteractive; $2"
}

# Debian's own packages the agent needs come first, from Debian, before the machine is cut off.
start_machine() {
  local debian_release="$1" container="$CHECK_NAME-$1"
  docker run -d --name "$container" --volume "$WORK:/srv/check:ro" "debian:$debian_release" sleep infinity >/dev/null
  on_machine "$debian_release" "apt-get update -qq && apt-get install -y -qq python3 passwd gpgv >/dev/null
    dpkg -i /srv/check/$(basename "$KEYRING_PACKAGE_FILE") >/dev/null
    rm -f /etc/apt/sources.list.d/* /etc/apt/sources.list
    install -m 0644 /srv/check/tempestas.sources /etc/apt/sources.list.d/tempestas.sources
    rm -rf /var/lib/apt/lists/*"
  docker network disconnect bridge "$container"
  docker network connect "$NETWORK" "$container"
}

show_github_out_of_reach() {
  local debian_release="$1"
  if on_machine "$debian_release" "timeout 5 bash -c 'exec 3<>/dev/tcp/github.com/443'" 2>/dev/null; then
    fail "the $debian_release machine can reach GitHub"
  fi
  echo "  $debian_release: github.com:443 is out of reach"
}

show_installed_version() {
  local debian_release="$1" step="$2"
  echo "  $debian_release, $step: $(on_machine "$debian_release" "dpkg-query -W -f '\${Package} \${Version}' $CHECKED_PACKAGE")"
}

# Two dev agents built from the same agent code differ only by commit, which apt orders by hash, not by date.
if ! dpkg --compare-versions "$OLDER_VERSION" lt "$NEWER_VERSION"; then
  fail "$NEWER_VERSION does not sort above $OLDER_VERSION, so apt would not upgrade to it; name a package whose versions do"
fi

WORK="$(mktemp -d)"
trap 'remove_check_containers; rm -rf "${WORK:?}"' EXIT
cp "$KEYRING_PACKAGE_FILE" "$WORK/"
"$HERE/tools/write-mirror-source.sh" "http://$MIRROR_HOST:$MIRROR_PORT" >"$WORK/tempestas.sources"
chmod -R a+rX "$WORK"

docker network create --internal "$NETWORK" >/dev/null
start_forwarder
for debian_release in "${MACHINE_RELEASES[@]}"; do
  say "A $debian_release machine whose only way out is $MIRROR_HOST:$MIRROR_PORT"
  start_machine "$debian_release"
  show_github_out_of_reach "$debian_release"
  on_machine "$debian_release" "apt-get update 2>&1 | sed 's/^/    /'; apt-cache policy $CHECKED_PACKAGE | sed 's/^/    /'"
  on_machine "$debian_release" "apt-get install -y -qq $CHECKED_PACKAGE=$OLDER_VERSION >/dev/null"
  show_installed_version "$debian_release" "installed with apt"
  # As apt upgrade does: a release can add a package the newer version depends on.
  on_machine "$debian_release" "apt-get upgrade --with-new-pkgs -y -qq >/dev/null"
  show_installed_version "$debian_release" "after apt upgrade"
  [ "$(on_machine "$debian_release" "dpkg-query -W -f '\${Version}' $CHECKED_PACKAGE")" = "$NEWER_VERSION" ] ||
    fail "$debian_release did not upgrade to $NEWER_VERSION"
  on_machine "$debian_release" "apt-get install -y -qq --allow-downgrades $CHECKED_PACKAGE=$OLDER_VERSION >/dev/null"
  show_installed_version "$debian_release" "gone back with apt"
done
echo "Bookworm and trixie installed, upgraded and went back from $MIRROR_HOST:$MIRROR_PORT with no route to GitHub"
