#!/usr/bin/env bash
# tools/install-network-watchdog.sh <host> [host ...]
# Builds the network watchdog .deb and installs it on each host over ssh; sudo asks for a password where it needs one.

set -euo pipefail
shopt -s inherit_errexit

HERE="$(cd "$(dirname "$0")/.." && pwd)"
USAGE="Usage: tools/install-network-watchdog.sh <host> [host ...]"
TIMER_UNIT=tempestas-network-watchdog.timer

source "$HERE/tools/lib/console.sh"

install_on() {
  local host="$1" package_file="$2" remote_file
  remote_file="/tmp/$(basename "$package_file")"
  say "Installing $(basename "$package_file") on $host"
  scp -q "$package_file" "$host:$remote_file"
  ssh -t "$host" "sudo apt-get install -y -q --reinstall $remote_file && rm -f $remote_file"
  if ! ssh "$host" "systemctl is-active --quiet $TIMER_UNIT"; then
    echo "$TIMER_UNIT is not running on $host." >&2
    exit 1
  fi
  echo "  $host checks its gateway every two minutes."
}

if [ "$#" -eq 0 ]; then
  echo "$USAGE" >&2
  exit 1
fi
PACKAGE_FILE="$("$HERE/tools/build-network-watchdog-deb.sh")"
for host in "$@"; do
  install_on "$host" "$PACKAGE_FILE"
done
