#!/usr/bin/env bash
# tools/demo-machine/purge-on-machine.sh <plan|purge|check-blank> <expected hostname>
# Run as root on a dev machine by purge-machine.sh: takes away tempestas, Mosquitto and PostgreSQL with their data, and keeps the OS, network and SSH.
# For a hand-deployed controller, purge-machine.sh sends it as the library purge-hand-deployed-on-controller.sh builds on.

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
  /var/lib/tempestas-broker-logins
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
readonly SERVICE_GROUPS=(tempestas mosquitto postgres)
readonly DOWNLOAD_FOLDER_PATTERN='tempestas-v*'
readonly PORTS=(1883 5432 7000 8642)
readonly NOT_INSTALLED_STATE=n
readonly USAGE="Usage: purge-on-machine.sh <plan|purge|check-blank> <expected hostname>"

main() {
  local mode="${1:-}" expected_hostname="${2:-}"
  [[ -n $expected_hostname ]] || usage_error
  require_root
  require_hostname "$expected_hostname"
  case "$mode" in
    plan) show_plan ;;
    purge) purge ;;
    check-blank) check_blank ;;
    *) usage_error ;;
  esac
}

usage_error() {
  echo "$USAGE" >&2
  exit 2
}

require_root() {
  [[ $EUID -eq 0 ]] || {
    echo "purge-on-machine.sh runs as root, through purge-machine.sh." >&2
    exit 1
  }
}

require_hostname() {
  local actual_hostname
  actual_hostname="$(hostname --short)"
  [[ ${actual_hostname,,} == "${1,,}" ]] || {
    echo "refusing to purge: this machine calls itself $actual_hostname, not $1." >&2
    exit 1
  }
}

show_plan() {
  show_what_purging_takes
  echo "A stopped agent leaves each relay at its last level until the board restarts, and its pin's power-on level can switch the relay on: disconnect every load first."
  echo "Kept: the OS, the network and its WiFi profiles, SSH, sudo, the journal, and the rest of $(read_login_home)."
}

show_what_purging_takes() {
  show_list "Packages to purge, with everything apt would take with them" list_packages_apt_would_purge
  show_list "Of those, packages outside the purge's lists (any refuses the purge)" list_unlisted_casualties
  show_list "Units to stop" list_running_units
  show_list "Folders and files to delete" list_present_paths
  show_list "Users to delete" list_present_users
  show_list "Groups to delete" list_present_groups
  show_list "Download folders to delete" list_download_folders
  show_list "Ports listening now" list_listening_ports
}

purge() {
  refuse_unlisted_casualties
  stop_units
  purge_packages
  run_for_each list_present_paths rm -rf --
  run_for_each_one_at_a_time list_present_users userdel
  run_for_each_one_at_a_time list_present_groups groupdel
  run_for_each list_download_folders rm -rf --
  systemctl daemon-reload
  systemctl reset-failed
}

check_blank() {
  local leftovers
  leftovers="$(
    list_installed_packages
    list_unit_files
    list_present_paths
    list_present_users
    list_present_groups | sed 's/^/group /'
    list_download_folders
    list_listening_ports | sed 's/^/port /'
  )"
  if [[ -n $leftovers ]]; then
    echo "Not blank; still here:" >&2
    echo "$leftovers" >&2
    exit 1
  fi
  echo "Blank: no tempestas, Mosquitto or PostgreSQL packages, units, data, users, groups or listening ports are left."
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

refuse_unlisted_casualties() {
  local casualties
  casualties="$(list_unlisted_casualties)"
  [[ -z $casualties ]] || {
    echo "refusing to purge: apt would also remove packages outside the purge's lists:" >&2
    echo "$casualties" >&2
    exit 1
  }
}

stop_units() {
  run_for_each list_running_units systemctl stop
}

purge_packages() {
  run_for_each list_installed_packages env DEBIAN_FRONTEND=noninteractive apt-get purge --yes
}

run_for_each() {
  local lister="$1" items
  shift
  items="$("$lister")"
  [[ -z $items ]] || xargs --delimiter '\n' "$@" <<<"$items"
}

run_for_each_one_at_a_time() {
  local lister="$1"
  shift
  run_for_each "$lister" --max-args 1 "$@"
}

list_installed_packages() {
  local known_packages state name
  known_packages="$(dpkg-query --show --showformat '${db:Status-Abbrev} ${Package}\n')"
  while read -r state name; do
    if is_on_disk "$state" && is_purged_package "$name"; then echo "$name"; fi
  done <<<"$known_packages"
}

is_on_disk() {
  [[ ${1:1:1} != "$NOT_INSTALLED_STATE" ]]
}

is_purged_package() {
  local pattern
  for pattern in "${PACKAGE_PATTERNS[@]}"; do
    [[ $1 == $pattern ]] && return 0
  done
  return 1
}

list_packages_apt_would_purge() {
  local packages simulation
  packages="$(list_installed_packages)"
  [[ -n $packages ]] || return 0
  simulation="$(xargs --delimiter '\n' apt-get purge --simulate <<<"$packages")"
  awk '$1 == "Purg" || $1 == "Remv" { print $2 }' <<<"$simulation"
}

list_unlisted_casualties() {
  local doomed_packages name
  doomed_packages="$(list_packages_apt_would_purge)"
  while read -r name; do
    if [[ -n $name ]] && ! is_purged_package "$name"; then echo "$name"; fi
  done <<<"$doomed_packages"
}

list_running_units() {
  systemctl list-units --plain --no-legend --state=active "$UNIT_PATTERN" | awk '{ print $1 }'
}

list_unit_files() {
  local unit_files unit_file
  unit_files="$(systemctl list-unit-files --no-legend | awk '{ print $1 }')"
  while read -r unit_file; do
    if [[ $unit_file == $UNIT_PATTERN ]]; then echo "$unit_file"; fi
  done <<<"$unit_files"
}

list_present_paths() {
  local path
  for path in "${FOLDERS[@]}" "${FILES[@]}"; do
    if [[ -e $path ]]; then echo "$path"; fi
  done
}

list_present_users() {
  local user
  for user in "${SERVICE_USERS[@]}"; do
    if getent passwd "$user" >/dev/null; then echo "$user"; fi
  done
}

list_present_groups() {
  local group
  for group in "${SERVICE_GROUPS[@]}"; do
    if getent group "$group" >/dev/null; then echo "$group"; fi
  done
}

list_download_folders() {
  find "$(read_login_home)" -maxdepth 1 -type d -name "$DOWNLOAD_FOLDER_PATTERN"
}

read_login_home() {
  [[ -n ${SUDO_USER:-} ]] || {
    echo "purge-on-machine.sh needs SUDO_USER, to find the login's download folders." >&2
    exit 1
  }
  getent passwd "$SUDO_USER" | cut -d: -f6
}

list_listening_ports() {
  local port
  for port in "${PORTS[@]}"; do
    if is_listening "$port"; then echo "$port"; fi
  done
}

is_listening() {
  [[ -n $(ss --listening --tcp --numeric --no-header "sport = :$1") ]]
}

[[ ${IS_PURGE_LIBRARY:-false} == true ]] || main "$@"
