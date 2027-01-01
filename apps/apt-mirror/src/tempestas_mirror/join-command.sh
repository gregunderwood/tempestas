# The body of the join command the mirror serves, after apt-source.sh and the leader's addresses; see join_command.py.

AGENT_SETTINGS_FOLDER=/etc/tempestas
SAVED_NODE_SETTINGS=/var/lib/tempestas/agent/node-config.json
AGENT_INSTALL_FOLDER=/usr/lib/tempestas/agent
START_OVER_GUIDE="'Start a machine over' in https://github.com/gregunderwood/tempestas/blob/main/docs/Infrastructure/Packages.md"
JOIN_CODE_CHARACTERS=12
DOWNLOAD_SECONDS=30
# A machine flashed minutes ago may still be running its own first apt update.
APT_LOCK_SECONDS=180
CODE_NOT_USED="The code was not used."
PASTE_AGAIN="Then paste the same command again."
RENEW_SERVED_KEY="Press Sync now on the leader's System page, which writes both afresh."
REPLACE_OLD_KEY="If you put that key there to check this leader, do not join it. If an older install left it, upgrade or remove tempestas-archive-keyring, or delete the file if no package owns it."

join_this_machine() {
  require_root
  require_join_code "$@"
  require_machine_may_join
  make_work_folder
  trust_archive_key
  add_release_source
  read_package_lists
  install_agent
  require_agent_can_join
  exchange_code
}

say() {
  echo "==> $1"
}

stop() {
  printf 'NOT JOINED: %s\n' "$1" >&2
  exit 1
}

require_root() {
  [ "$(id -u)" -eq 0 ] ||
    stop "this must run as root, and the command needs its sudo. Nothing was changed. $PASTE_AGAIN"
}

require_join_code() {
  [ "$#" -eq 1 ] || stop "the command ends in one join code, and got $#. Nothing was changed. Copy the whole line from the leader."
  join_code="$(printf '%s' "$1" | LC_ALL=C tr -d ' -' | LC_ALL=C tr 'a-z' 'A-Z')"
  is_join_code "$join_code" ||
    stop "that is not a join code, so it was mistyped or cut short. Nothing was changed. Copy the whole line from the leader."
}

is_join_code() {
  case "$1" in
    *[!0123456789ABCDEFGHJKMNPQRSTVWXYZ]*) return 1 ;;
  esac
  [ "${#1}" -eq "$JOIN_CODE_CHARACTERS" ]
}

require_machine_may_join() {
  if does_this_machine_lead; then
    refuse_machine "it leads a tempestas system"
  elif [ -e "$AGENT_SETTINGS_FOLDER/agent.toml" ]; then
    refuse_machine "its agent is set up by hand, in $AGENT_SETTINGS_FOLDER/agent.toml"
  elif [ -e "$SAVED_NODE_SETTINGS" ]; then
    refuse_machine "it already runs as a node, with the relays and sensors a leader gave it"
  fi
}

refuse_machine() {
  stop "this machine cannot join, because $1. Nothing was changed. $CODE_NOT_USED To give the machine up and join it afresh, see $START_OVER_GUIDE."
}

make_work_folder() {
  work_folder="$(mktemp -d)" || stop "this machine could not make a temporary folder. Nothing was changed. $CODE_NOT_USED $PASTE_AGAIN"
  trap 'rm -rf "$work_folder"' EXIT
}

trust_archive_key() {
  say "Checking the leader's release key"
  downloaded_key="$work_folder/keyring.gpg"
  curl -fsS --max-time "$DOWNLOAD_SECONDS" -o "$downloaded_key" "$ARCHIVE_KEY_URL" ||
    stop "the leader's mirror did not hand over its release key from $ARCHIVE_KEY_URL. Nothing was changed. $CODE_NOT_USED Check that the leader is on. $PASTE_AGAIN"
  require_known_key "$downloaded_key" "the key the leader's mirror serves" "$RENEW_SERVED_KEY"
  if [ -e "$TEMPESTAS_ARCHIVE_KEYRING" ]; then
    require_known_key "$TEMPESTAS_ARCHIVE_KEYRING" "the key already on this machine, in $TEMPESTAS_ARCHIVE_KEYRING," "$REPLACE_OLD_KEY"
    return
  fi
  install -D -m 0644 "$downloaded_key" "$TEMPESTAS_ARCHIVE_KEYRING" ||
    stop "this machine could not save the release key in $TEMPESTAS_ARCHIVE_KEYRING. Nothing else was changed. $CODE_NOT_USED $PASTE_AGAIN"
}

require_known_key() {
  found_sha256="$(sha256sum <"$1" | cut -d ' ' -f 1)"
  [ "$found_sha256" = "$ARCHIVE_KEY_SHA256" ] ||
    stop "$2 is not the one this command expects, so nothing from it can be trusted. Nothing was changed. $CODE_NOT_USED Expected SHA-256 $ARCHIVE_KEY_SHA256, found $found_sha256. $3 $PASTE_AGAIN"
}

add_release_source() {
  if has_tempestas_source; then
    say "Keeping the tempestas apt source this machine already has"
    return
  fi
  write_release_source "$MIRROR_URL" ||
    stop "this machine could not write $TEMPESTAS_SOURCE_FILE. It has the release key and nothing else. $CODE_NOT_USED $PASTE_AGAIN"
}

# The leader's own list first and alone, so a problem with it is never lost among Debian's.
read_package_lists() {
  say "Reading the leader's package list"
  if [ -e "$TEMPESTAS_SOURCE_FILE" ]; then
    run_apt update -qq -o "Dir::Etc::sourcelist=$TEMPESTAS_SOURCE_FILE" -o Dir::Etc::sourceparts=- \
      -o APT::Get::List-Cleanup=0 -o APT::Update::Error-Mode=any ||
      stop "apt did not accept the leader's package list; its reason is above. This machine has the release key and $TEMPESTAS_SOURCE_FILE, and nothing is installed. $CODE_NOT_USED Look at the mirror on the leader's System page. $PASTE_AGAIN"
  fi
  run_apt update -qq ||
    echo "Some package lists could not be read; going on with those that could." >&2
}

install_agent() {
  say "Installing the agent, which can take a few minutes"
  install_log="$work_folder/install.log"
  run_apt install -y -q -o Dpkg::Use-Pty=0 -o Dpkg::Options::=--force-confdef -o Dpkg::Options::=--force-confold \
    tempestas-agent >"$install_log" 2>&1 ||
    {
      cat "$install_log" >&2
      stop "apt could not install tempestas-agent; its reason is above. This machine has the release key and the apt source. $CODE_NOT_USED Once that is put right, paste the same command again."
    }
}

# Nothing here may read stdin: it carries the rest of this script.
run_apt() {
  DEBIAN_FRONTEND=noninteractive apt-get -o "DPkg::Lock::Timeout=$APT_LOCK_SECONDS" "$@" </dev/null
}

# An apt source this machine already had can offer an agent from before the join command.
require_agent_can_join() {
  [ -e "$AGENT_INSTALL_FOLDER/tempestas_agent/join.py" ] ||
    stop "the agent this machine's apt source offers is too old to join with a code. This machine has the agent installed, but this command gave it no login. $CODE_NOT_USED Point its tempestas apt source at a newer release. $PASTE_AGAIN"
}

# On stdin: as an argument the process list would show the code a second time.
exchange_code() {
  say "Giving the leader the code"
  printf '%s\n' "$join_code" |
    PYTHONPATH="$AGENT_INSTALL_FOLDER:$AGENT_INSTALL_FOLDER/vendor" PYTHONSAFEPATH=1 PYTHONDONTWRITEBYTECODE=1 \
      python3 -m tempestas_agent join "$LEADER_URL" ||
    exit 1
}
