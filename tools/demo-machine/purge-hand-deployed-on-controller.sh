# purge-hand-deployed-on-controller.sh <plan|purge> <expected hostname> [<sha256 of the dump kept off the controller>]
# Sent by purge-machine.sh after purge-on-machine.sh, whose lists and steps it builds on, and run as root over a terminal: takes away
# what a hand deploy put on the controller too, and refuses while a relay is on or the database dump is not proved to be the controller's own.

readonly DEPLOY_FILES=(
  /usr/local/lib/tempestas
  /etc/sudoers.d/tempestas-deploy
)
readonly DEPLOY_FOLDER_IN_HOME=tempestas
readonly LEFTOVERS_IN_HOME=(backups mosq-stage unit-backups-2026-11-20 tempestas.acl.new relay-check.py)
readonly UNIT_FOLDER=/etc/systemd/system
readonly BROKER_DROP_IN_FOLDER="$UNIT_FOLDER/mosquitto.service.d"
readonly BROKER_DROP_IN="$BROKER_DROP_IN_FOLDER/10-tempestas-retry.conf"
readonly NODE_LINKS=(/usr/local/bin/node /usr/local/bin/npm)
readonly SETTINGS_FOLDER=/etc/tempestas
readonly AGENT_SETTINGS_IN_HOME=tempestas/etc/agent.toml
readonly SERVER_UNIT=tempestas-server.service
readonly AGENT_UNIT=tempestas-agent.service
readonly CONTROL_UNITS=("$SERVER_UNIT" "$AGENT_UNIT")
# Every hand-deployed controller purge-machine.sh names has an active-low relay board, so a high pin is a relay that is off.
readonly RELAY_OFF_LEVEL=hi
readonly DATABASE_FOLDER=/var/lib/postgresql
readonly BACKUP_FOLDER=/var/backups/tempestas
readonly NEWEST_BACKUP_AGE_LIMIT_MINUTES=$((24 * 60))
readonly PURGED_DATABASES=(tempestas postgres template0 template1)

UNITS_TO_GIVE_BACK=()

main_hand_deployed() {
  local mode="${1:-}" expected_hostname="${2:-}" dump_checksum="${3:-}"
  cd /
  require_root
  require_hostname "$expected_hostname"
  case "$mode" in
    plan) show_hand_deployed_plan ;;
    purge) purge_hand_deployed "$expected_hostname" "$dump_checksum" ;;
    *) usage_error ;;
  esac
}

show_hand_deployed_plan() {
  show_what_purging_takes
  show_list "Unit files, drop-ins and enable links to delete" list_hand_deployed_units
  show_list "What the hand deploy put on the controller, to delete" list_deployed_paths
  show_list "In $(read_login_home)/$DEPLOY_FOLDER_IN_HOME, which goes whole" list_deploy_folder_contents
  show_list "Leftovers in $(read_login_home) to delete, with what is in them" list_leftovers_in_home
  show_list "Databases that are not tempestas's (any refuses the purge)" list_other_databases
  show_list "Relay lines the agent holds (any that is on refuses the purge)" list_relay_lines
  show_list "Kept in $(read_login_home)" list_kept_in_home
  echo "Kept: the OS, the network and its WiFi profiles, Tailscale, SSH and its keys, login users and their sudo, /boot/firmware/config.txt and the journal."
  show_list "Copy these off the controller first; the purge deletes them" list_settings_files
  echo "Remove the controller from the hub first, too."
  echo "Once the agent is gone nothing drives the relays: each holds its last level until the board restarts, then rests at its pin's power-on level."
}

purge_hand_deployed() {
  local expected_hostname="$1" dump_checksum="$2"
  show_hand_deployed_plan
  refuse_unlisted_casualties
  refuse_other_databases
  refuse_unless_relays_are_off
  refuse_unless_dump_is_the_newest_backup "$dump_checksum"
  confirm_by_name "$expected_hostname"
  # A dropped connection must not cut apt short.
  trap '' HUP
  trap give_control_back EXIT
  announce "Purging $expected_hostname"
  stop_control_with_relays_off
  stop_units
  trap - EXIT
  delete_hand_deployed_units
  purge_packages
  run_for_each list_present_paths_with_backups_last rm -rf --
  run_for_each_one_at_a_time list_present_users userdel
  run_for_each_one_at_a_time list_present_groups groupdel
  run_for_each list_download_folders rm -rf --
  run_for_each list_deployed_paths rm -rf --
  systemctl daemon-reload
  systemctl reset-failed
  announce "Checking that $expected_hostname is blank"
  check_nothing_hand_deployed_is_left
  check_blank
}

announce() {
  printf '\n==> %s\n' "$1"
}

refuse() {
  echo "refusing to purge: $1" >&2
  exit 1
}

list_hand_deployed_units() {
  find "$UNIT_FOLDER" -mindepth 1 -maxdepth 1 -name "$UNIT_PATTERN"
  find "$UNIT_FOLDER" -mindepth 2 -maxdepth 2 -path '*.wants/*' -name "$UNIT_PATTERN"
  if is_present "$BROKER_DROP_IN"; then echo "$BROKER_DROP_IN"; fi
}

delete_hand_deployed_units() {
  run_for_each list_hand_deployed_units rm -rf --
  if [[ -d $BROKER_DROP_IN_FOLDER ]]; then rmdir --ignore-fail-on-non-empty "$BROKER_DROP_IN_FOLDER"; fi
}

list_deployed_paths() {
  local home path name
  home="$(read_login_home)"
  for path in "${DEPLOY_FILES[@]}" "$home/$DEPLOY_FOLDER_IN_HOME"; do
    if is_present "$path"; then echo "$path"; fi
  done
  for path in "${NODE_LINKS[@]}"; do
    if is_link_into "$path" "$home/.nvm"; then echo "$path"; fi
  done
  for name in "${LEFTOVERS_IN_HOME[@]}"; do
    if is_present "$home/$name"; then echo "$home/$name"; fi
  done
}

# A dangling link counts too.
is_present() {
  [[ -e $1 || -L $1 ]]
}

is_link_into() {
  [[ -L $1 && $(readlink "$1") == "$2"/* ]]
}

list_deploy_folder_contents() {
  list_entries_in "$(read_login_home)/$DEPLOY_FOLDER_IN_HOME"
}

list_leftovers_in_home() {
  local home name
  home="$(read_login_home)"
  for name in "${LEFTOVERS_IN_HOME[@]}"; do
    if is_present "$home/$name"; then
      echo "$home/$name"
      list_entries_in "$home/$name"
    fi
  done
}

list_entries_in() {
  if [[ -d $1 && ! -L $1 ]]; then find "$1" -mindepth 1 -maxdepth 1 | sort; fi
}

list_kept_in_home() {
  local home entries entry deleted_paths
  home="$(read_login_home)"
  deleted_paths="$(
    list_deployed_paths
    list_download_folders
  )"
  entries="$(find "$home" -mindepth 1 -maxdepth 1 -printf '%f\n' | sort)"
  while read -r entry; do
    if [[ -n $entry ]] && ! grep --quiet --line-regexp --fixed-strings -- "$home/$entry" <<<"$deleted_paths"; then
      echo "$entry"
    fi
  done <<<"$entries"
}

list_settings_files() {
  if [[ -d $SETTINGS_FOLDER ]]; then find "$SETTINGS_FOLDER" -type f | sort; fi
}

# A purge cut short while the database still stands must find its backups on the next run.
list_present_paths_with_backups_last() {
  local present_paths
  present_paths="$(list_present_paths)"
  awk -v last="$BACKUP_FOLDER" '$0 == last { has_last = 1; next } NF { print } END { if (has_last) print last }' <<<"$present_paths"
}

has_database() {
  [[ -n $(find "$DATABASE_FOLDER" -mindepth 3 -maxdepth 3 -name PG_VERSION 2>/dev/null) ]]
}

list_other_databases() {
  has_database || return 0
  command -v pg_lsclusters >/dev/null || refuse "$DATABASE_FOLDER holds a database, but PostgreSQL's tools are gone, so its databases cannot be listed."
  local clusters port databases database
  clusters="$(pg_lsclusters --no-header | awk '{ print $3 }')"
  while read -r port; do
    databases="$(runuser --user postgres -- psql --port "$port" --no-psqlrc --tuples-only --no-align --command 'SELECT datname FROM pg_database')" ||
      refuse "PostgreSQL on port $port does not answer, so its databases cannot be listed."
    while read -r database; do
      is_purged_database "$database" || echo "$database"
    done <<<"$databases"
  done <<<"$clusters"
}

is_purged_database() {
  local purged_database
  for purged_database in "${PURGED_DATABASES[@]}"; do
    [[ $1 == "$purged_database" ]] && return 0
  done
  return 1
}

refuse_other_databases() {
  local other_databases
  other_databases="$(list_other_databases)"
  [[ -z $other_databases ]] || refuse "PostgreSQL also holds databases that are not tempestas's: $(paste --serial --delimiters=' ' <<<"$other_databases")."
}

list_relay_lines() {
  local pins pin level
  pins="$(list_agent_pins)"
  while read -r pin; do
    [[ -n $pin ]] || continue
    level="$(read_pin_level "$pin")"
    if [[ $level == "$RELAY_OFF_LEVEL" ]]; then echo "BCM $pin: off"; else echo "BCM $pin: ON"; fi
  done <<<"$pins"
}

list_agent_pins() {
  local settings_file
  settings_file="$(read_login_home)/$AGENT_SETTINGS_IN_HOME"
  if [[ ! -f $settings_file ]]; then
    ! has_unit_file "$AGENT_UNIT" || refuse "$settings_file is missing, so the relay lines the agent holds are unknown."
    return 0
  fi
  python3 -I -c 'import sys, tomllib
with open(sys.argv[1], "rb") as settings_file:
    settings = tomllib.load(settings_file)
for pin in settings.get("gpio", {}).get("lines", []):
    print(int(pin))' "$settings_file"
}

read_pin_level() {
  local reading
  reading="$(pinctrl get "$1")" || refuse "pinctrl cannot read BCM $1, so its relay may be on."
  [[ $reading =~ \|\ (hi|lo)\  ]] || refuse "pinctrl gave no level for BCM $1, so its relay may be on."
  echo "${BASH_REMATCH[1]}"
}

list_relays_that_are_on() {
  local relay_lines
  relay_lines="$(list_relay_lines)"
  sed --quiet 's/: ON$//p' <<<"$relay_lines"
}

refuse_unless_relays_are_off() {
  local relays_on
  relays_on="$(list_relays_that_are_on)"
  [[ -z $relays_on ]] || refuse "a relay is on ($(paste --serial --delimiters=' ' <<<"$relays_on")), and a stopped agent would leave it on. Turn its device and its rules off first."
}

refuse_unless_dump_is_the_newest_backup() {
  local dump_checksum="$1" newest_backup
  [[ -n $dump_checksum ]] || refuse "no checksum of the dump was given."
  newest_backup="$(find_newest_backup)"
  if [[ -z $newest_backup ]]; then
    ! has_database || refuse "the controller has no backup in $BACKUP_FOLDER to compare the dump with. Take one first."
    echo "The database and its backups are already gone from this controller, so the dump can no longer be compared with them; it was checked whole, here and in S3."
    return
  fi
  [[ $(sha256sum <"$newest_backup") == "$dump_checksum "* ]] ||
    refuse "the dump is not this controller's newest backup, $newest_backup."
  ! has_database || refuse_old_backup "$newest_backup"
  echo "The dump is this controller's newest backup, $newest_backup."
}

find_newest_backup() {
  [[ -d $BACKUP_FOLDER ]] || return 0
  find "$BACKUP_FOLDER" -maxdepth 1 -type f -name 'tempestas-*.dump' | sort | tail --lines 1
}

refuse_old_backup() {
  [[ -n $(find "$1" -mmin "-$NEWEST_BACKUP_AGE_LIMIT_MINUTES") ]] ||
    refuse "the newest backup, $1, is over a day old. Take a fresh one and copy it off the controller."
}

confirm_by_name() {
  local answer=""
  echo
  read -r -p "Type $1 to purge it: " answer || true
  [[ $answer == "$1" ]] || refuse "$1 was not typed, so nothing changed."
}

# The server goes first, so nothing can switch a relay on between a reading and the agent's stop.
stop_control_with_relays_off() {
  local unit
  remember_units_in_control
  for unit in "${CONTROL_UNITS[@]}"; do
    # Whatever its state, as a unit waiting to restart is not active but comes back.
    if has_unit_file "$unit"; then systemctl stop "$unit"; fi
    refuse_if_a_relay_came_on
  done
}

remember_units_in_control() {
  local unit
  for unit in "${CONTROL_UNITS[@]}"; do
    if is_running_or_waiting_to_restart "$unit"; then UNITS_TO_GIVE_BACK+=("$unit"); fi
  done
}

is_running_or_waiting_to_restart() {
  local state
  state="$(systemctl show --property ActiveState --value "$1")"
  [[ $state =~ ^(active|activating|reloading)$ ]]
}

has_unit_file() {
  [[ -e $UNIT_FOLDER/$1 ]]
}

refuse_if_a_relay_came_on() {
  local relays_on
  relays_on="$(list_relays_that_are_on)"
  [[ -z $relays_on ]] || refuse "a relay came on while the controller was being stopped ($(paste --serial --delimiters=' ' <<<"$relays_on"))."
}

give_control_back() {
  local unit running_units=() stopped_units=()
  trap '' INT TERM
  # Before anything is printed, as printing to a dropped terminal ends the script.
  for unit in "${UNITS_TO_GIVE_BACK[@]}"; do
    # Or a few purges abandoned in a row meet systemd's start limit, and the unit stays down.
    systemctl reset-failed "$unit" || true
    systemctl start --no-block "$unit" || true
  done
  for unit in "${UNITS_TO_GIVE_BACK[@]}"; do
    if systemctl start "$unit"; then running_units+=("$unit"); else stopped_units+=("$unit"); fi
  done
  echo "Nothing was deleted." >&2
  if ((${#running_units[@]} > 0)); then echo "Running again: ${running_units[*]}." >&2; fi
  if ((${#stopped_units[@]} > 0)); then
    echo "NOT running: ${stopped_units[*]}. A relay may be on with nothing in charge of it: see to the loads, then start them with systemctl." >&2
  fi
}

check_nothing_hand_deployed_is_left() {
  local leftovers
  leftovers="$(
    list_hand_deployed_units
    list_deployed_paths
  )"
  [[ -z $leftovers ]] || {
    echo "Not blank; still here:" >&2
    echo "$leftovers" >&2
    exit 1
  }
}

main_hand_deployed "$@"
