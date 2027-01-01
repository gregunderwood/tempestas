# Sourced by the server's and the mirror's install scripts, and by tools/write-mirror-source.sh: the apt source that
# points a machine at a tempestas mirror. See docs/Infrastructure/Apt Mirror.md.

TEMPESTAS_SOURCE_FILE=/etc/apt/sources.list.d/tempestas.sources
TEMPESTAS_ARCHIVE_KEYRING=/usr/share/keyrings/tempestas-archive-keyring.gpg
TEMPESTAS_SOURCE_HEADER="# Written by the tempestas install, which never rewrites it. See docs/Infrastructure/Apt Mirror.md."
DEFAULT_MIRROR_PORT=8642
MIRROR_SETTINGS_FILE=/etc/default/tempestas-mirror
MIRROR_HTTP_UNIT=tempestas-mirror-http.service
SERVER_SETTINGS_FILE=/etc/tempestas/server.env

print_release_source() {
  cat <<SOURCE
Types: deb
URIs: ${1%/}/release/
Suites: ./
Signed-By: $TEMPESTAS_ARCHIVE_KEYRING
SOURCE
}

# Any source naming the release key counts, so one written by hand under another name is never doubled.
has_tempestas_source() {
  [ -e "$TEMPESTAS_SOURCE_FILE" ] ||
    grep -qsF "$TEMPESTAS_ARCHIVE_KEYRING" /etc/apt/sources.list /etc/apt/sources.list.d/*.list /etc/apt/sources.list.d/*.sources
}

# Written beside the file and renamed, so apt never reads half a source.
write_release_source() {
  partial_source_file="$(mktemp /etc/apt/tempestas.sources.XXXXXX)"
  {
    echo "$TEMPESTAS_SOURCE_HEADER"
    print_release_source "$1"
  } >"$partial_source_file"
  chmod 0644 "$partial_source_file"
  mv "$partial_source_file" "$TEMPESTAS_SOURCE_FILE"
}

# As systemd reads it: spaces around the name and the = allowed, trailing ones and enclosing quotes dropped, the last one winning.
read_setting_from() {
  sed -n "s/^[[:space:]]*$2[[:space:]]*=[[:space:]]*//p" "$1" 2>/dev/null |
    sed -e 's/[[:space:]]*$//' -e 's/^"\(.*\)"$/\1/' -e "s/^'\(.*\)'$/\1/" | tail -n 1
}

read_mirror_port() {
  mirror_port="$(read_setting_from "$MIRROR_SETTINGS_FILE" TEMPESTAS_MIRROR_PORT)"
  case "$mirror_port" in
    "" | *[!0-9]*) echo "$DEFAULT_MIRROR_PORT" ;;
    *) echo "$mirror_port" ;;
  esac
}

does_this_machine_lead() {
  [ "$(read_setting_from "$SERVER_SETTINGS_FILE" CONTROLLER_ROLE)" = leader ]
}

# A mirror turned off by hand serves nothing, and a source pointed at it would fail every apt update.
does_this_machine_serve_a_mirror() {
  systemctl is-enabled --quiet "$MIRROR_HTTP_UNIT" 2>/dev/null
}

point_apt_at_this_machines_mirror() {
  write_release_source "http://127.0.0.1:$(read_mirror_port)"
  echo "apt now reads tempestas releases from this controller's own mirror, through $TEMPESTAS_SOURCE_FILE." >&2
}

# A leader reads releases from its own mirror, whichever of the server and the mirror is configured last.
point_a_leader_at_its_own_mirror() {
  if does_this_machine_lead && does_this_machine_serve_a_mirror && ! has_tempestas_source; then
    point_apt_at_this_machines_mirror
  fi
}
