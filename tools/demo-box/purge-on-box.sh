#!/usr/bin/env bash
# tools/demo-box/purge-on-box.sh <plan|purge|check-blank>
# Run as root on a dev box by purge-box.sh: takes away tempestas, Mosquitto and PostgreSQL with their data, and keeps the OS, network and SSH.

set -euo pipefail
shopt -s inherit_errexit

readonly PACKAGE_PATTERNS=('tempestas-*' 'mosquitto*' 'libmosquitto*' 'postgresql*' 'libpq5')
readonly UNIT_PATTERN='tempestas-*'
readonly FOLDERS=(
  /etc/tempestas
  /var/lib/tempestas
  /var/lib/tempestas-mirror
  /var/lib/tempestas-network-watchdog
  /var/lib/tempestas-upgrade
  /var/backups/tempestas
  /etc/mosquitto
  /var/lib/mosquitto
  /var/log/mosquitto
  /etc/postgresql
  /etc/postgresql-common
  /var/lib/postgresql
  /var/log/postgresql
)
readonly FILES=(
  /etc/apt/sources.list.d/tempestas.sources
  /usr/share/keyrings/tempestas-archive-keyring.gpg
)
readonly SERVICE_USERS=(tempestas mosquitto postgres)
readonly DOWNLOAD_FOLDER_PATTERN='tempestas-v*'
readonly PORTS=(1883 5432 7000 8642)
readonly USAGE="Usage: purge-on-box.sh <plan|purge|check-blank>"

main() {
  require_root
  case "${1:-}" in
    plan) show_plan ;;
    purge) purge ;;
    check-blank) check_blank ;;
    *) echo "$USAGE" >&2 && exit 2 ;;
  esac
}

require_root() {
  [[ $EUID -eq 0 ]] || {
    echo "purge-on-box.sh runs as root, through purge-box.sh." >&2
    exit 1
  }
}

show_plan() {
  show_list "Packages to purge" list_installed_packages
  show_list "Units to stop" list_running_units
  show_list "Folders and files to delete" list_present_paths
  show_list "Users to delete" list_present_users
  show_list "Download folders to delete" list_download_folders
  show_list "Ports listening now" list_listening_ports
  echo "Stopping the agent lets go of its GPIO lines, so an active-low relay switches on: disconnect every load first."
  echo "Kept: the OS, the network and its WiFi profiles, SSH, sudo, the journal, and the rest of $(read_login_home)."
}

purge() {
  stop_units
  purge_packages
  delete_each list_present_paths rm -rf --
  delete_each list_present_users userdel
  delete_each list_download_folders rm -rf --
  systemctl daemon-reload
  systemctl reset-failed
}

check_blank() {
  local leftovers
  leftovers="$(
    list_installed_packages
    list_present_paths
    list_present_users
    list_download_folders
    list_listening_ports | sed 's/^/port /'
  )"
  if [[ -n $leftovers ]]; then
    echo "Not blank; still here:" >&2
    echo "$leftovers" >&2
    exit 1
  fi
  echo "Blank: no tempestas, Mosquitto or PostgreSQL packages, data, users or listening ports are left."
}

show_list() {
  local heading="$1" lister="$2" items
  items="$("$lister")"
  echo "$heading:"
  if [[ -z $items ]]; then
    echo "  none"
    return
  fi
  sed 's/^/  /' <<<"$items"
}

stop_units() {
  local units
  units="$(list_running_units)"
  [[ -z $units ]] || xargs systemctl stop <<<"$units"
}

purge_packages() {
  local packages
  packages="$(list_installed_packages)"
  [[ -n $packages ]] || return 0
  xargs env DEBIAN_FRONTEND=noninteractive apt-get purge --yes <<<"$packages"
}

delete_each() {
  local lister="$1" items
  shift
  items="$("$lister")"
  [[ -z $items ]] || xargs "$@" <<<"$items"
}

list_installed_packages() {
  dpkg-query --show --showformat '${db:Status-Abbrev} ${Package}\n' "${PACKAGE_PATTERNS[@]}" 2>/dev/null |
    awk '$1 != "un" { print $2 }'
}

list_running_units() {
  systemctl list-units --plain --no-legend --state=active "$UNIT_PATTERN" | awk '{ print $1 }'
}

list_present_paths() {
  local path
  for path in "${FOLDERS[@]}" "${FILES[@]}"; do
    [[ ! -e $path ]] || echo "$path"
  done
}

list_present_users() {
  local user
  for user in "${SERVICE_USERS[@]}"; do
    ! getent passwd "$user" >/dev/null || echo "$user"
  done
}

list_download_folders() {
  find "$(read_login_home)" -maxdepth 1 -type d -name "$DOWNLOAD_FOLDER_PATTERN"
}

read_login_home() {
  [[ -n ${SUDO_USER:-} ]] || {
    echo "purge-on-box.sh needs SUDO_USER, to find the login's download folders." >&2
    exit 1
  }
  getent passwd "$SUDO_USER" | cut -d: -f6
}

list_listening_ports() {
  local port
  for port in "${PORTS[@]}"; do
    ! ss --listening --tcp --numeric --no-header "sport = :$port" | grep -q . || echo "$port"
  done
}

main "$@"
