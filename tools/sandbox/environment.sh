# Sourced by up.sh, down.sh and status.sh: everything a virtual environment owns, keyed by its name.
# The caller sets HERE to tools/sandbox.

DEFAULT_ENVIRONMENT_NAME=sandbox
ENVIRONMENT_NAME_PATTERN='^[a-z][a-z0-9-]{0,31}$'
# Absolute, because down.sh finds an environment's processes by this path in their command lines.
RUNS="$(realpath -ms -- "${TEMPESTAS_SANDBOX_RUNS:-$HERE/run}")"
STATE_FILE_NAME=environment.state
# Machine-wide like the ports it guards, so two checkouts starting at once never take the same slot.
SLOT_LOCK_FILE="${XDG_RUNTIME_DIR:-/tmp}/tempestas-sandbox-slots.lock"
DATABASE_CONTAINER_LABEL=tempestas.sandbox.run
# Slot 0 keeps the ports the sandbox has always had, so it is reserved for the default name.
DEFAULT_ENVIRONMENT_SLOT=0
HIGHEST_SLOT=8
# Each slot's ports sit this far above the last; it keeps every slot clear of 7000, 7030 and 4200-4230.
SLOT_PORT_STRIDE=100
BASE_BROKER_PORT=1883
BASE_SIM_PORT=7100
BASE_LEADER_PORT=7010
BASE_FOLLOWER_PORT=7011
BASE_LEADER_DATABASE_PORT=5442
BASE_FOLLOWER_DATABASE_PORT=5443

is_virtual_environment_name() {
  [[ "$1" =~ $ENVIRONMENT_NAME_PATTERN && "$1" != production ]]
}

refuse_unless_virtual_environment_name() {
  is_virtual_environment_name "$1" && return 0
  echo "\"$1\" cannot name a virtual environment: use lowercase letters, digits"
  echo "and hyphens, starting with a letter, at most 32 characters, and never production."
  exit 2
}

# --name wins, then TEMPESTAS_ENVIRONMENT, then sandbox.
read_environment_name() {
  ENVIRONMENT_NAME="${TEMPESTAS_ENVIRONMENT:-$DEFAULT_ENVIRONMENT_NAME}"
  REMAINING_ARGUMENTS=()
  while [[ $# -gt 0 ]]; do
    if [[ "$1" == --name && $# -ge 2 ]]; then
      ENVIRONMENT_NAME="$2"
      shift 2
    else
      REMAINING_ARGUMENTS+=("$1")
      shift
    fi
  done
  refuse_unless_virtual_environment_name "$ENVIRONMENT_NAME"
  RUN="$RUNS/$ENVIRONMENT_NAME"
}

state_file_of() { echo "$RUNS/$1/$STATE_FILE_NAME"; }

read_recorded_slot() {
  local state_file
  state_file="$(state_file_of "$1")"
  [[ -f "$state_file" ]] || return 1
  sed -n 's/^SLOT=//p' "$state_file"
}

list_environment_names() {
  local state_file
  for state_file in "$RUNS"/*/"$STATE_FILE_NAME"; do
    [[ -f "$state_file" ]] && basename "$(dirname "$state_file")"
  done
  return 0
}

is_slot_claimed_by_another() {
  local slot=$1 name=$2 other
  while read -r other; do
    [[ "$other" != "$name" && "$(read_recorded_slot "$other")" == "$slot" ]] && return 0
  done < <(list_environment_names)
  return 1
}

# Ports are machine-wide while slots are per checkout, so a slot another checkout is using is skipped.
is_slot_free() {
  local slot=$1 name=$2 port
  is_slot_claimed_by_another "$slot" "$name" && return 1
  for port in $(ports_of_slot "$slot"); do
    is_port_listening "$port" && return 1
  done
  return 0
}

candidate_slots() {
  [[ "$1" == "$DEFAULT_ENVIRONMENT_NAME" ]] && echo "$DEFAULT_ENVIRONMENT_SLOT"
  seq 1 "$HIGHEST_SLOT"
}

# A name keeps its slot, and so its ports, until it is taken down.
claim_slot() {
  local name=$1 slot
  if slot="$(read_recorded_slot "$name")" && [[ -n "$slot" ]]; then
    echo "$slot"
    return 0
  fi
  for slot in $(candidate_slots "$name"); do
    is_slot_free "$slot" "$name" && { echo "$slot"; return 0; }
  done
  return 1
}

# Under a lock, and recorded at once, so two up.sh runs started together never share a slot.
claim_and_record_slot() {
  local slot slot_lock
  mkdir -p "$RUN"
  exec {slot_lock}>>"$SLOT_LOCK_FILE"
  flock "$slot_lock"
  slot="$(claim_slot "$ENVIRONMENT_NAME")" || { exec {slot_lock}>&-; return 1; }
  assign_ports_for_slot "$slot"
  write_environment_state
  exec {slot_lock}>&-
}

assign_ports_for_slot() {
  local offset=$(( $1 * SLOT_PORT_STRIDE ))
  SLOT=$1
  BROKER_PORT=$(( BASE_BROKER_PORT + $1 ))
  SIM_PORT=$(( BASE_SIM_PORT + offset ))
  LEADER_PORT=$(( BASE_LEADER_PORT + offset ))
  FOLLOWER_PORT=$(( BASE_FOLLOWER_PORT + offset ))
  LEADER_DATABASE_PORT=$(( BASE_LEADER_DATABASE_PORT + offset ))
  FOLLOWER_DATABASE_PORT=$(( BASE_FOLLOWER_DATABASE_PORT + offset ))
}

ports_of_slot() {
  ( assign_ports_for_slot "$1"; own_ports )
}

write_environment_state() {
  mkdir -p "$RUN"
  cat > "$(state_file_of "$ENVIRONMENT_NAME")" <<EOF
SLOT=$SLOT
BROKER_PORT=$BROKER_PORT
SIM_PORT=$SIM_PORT
LEADER_PORT=$LEADER_PORT
FOLLOWER_PORT=$FOLLOWER_PORT
LEADER_DATABASE_PORT=$LEADER_DATABASE_PORT
FOLLOWER_DATABASE_PORT=$FOLLOWER_DATABASE_PORT
EOF
}

# The slot keeps the name unique on the machine; the label ties the container to this checkout's run directory.
database_container_of() { echo "tempestas-$ENVIRONMENT_NAME-$SLOT-$1"; }
database_container_label() { echo "$DATABASE_CONTAINER_LABEL=$RUN"; }

remove_own_database_containers() {
  local container
  while read -r container; do
    docker rm -f -v "$container" >/dev/null 2>&1 && echo "removed $container"
  done < <(docker ps -a --filter "label=$(database_container_label)" --format '{{.Names}}' 2>/dev/null)
  return 0
}

service_ports() { echo "$BROKER_PORT" "$SIM_PORT" "$LEADER_PORT" "$FOLLOWER_PORT"; }
database_ports() { echo "$LEADER_DATABASE_PORT" "$FOLLOWER_DATABASE_PORT"; }
own_ports() { echo "$(service_ports)" "$(database_ports)"; }

is_port_listening() { [[ -n "$(ss -ltnH "sport = :$1")" ]]; }
