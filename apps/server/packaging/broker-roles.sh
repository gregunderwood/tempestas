# Sourced by tempestas-server's postinst and its broker-login helper, which define fail_broker_step, so both make
# the system's broker logins and roles the same way; see docs/Safety.md.

MQTT_ROOT=tempestas/v1
BROKER_ADMIN_OPTIONS_FILE=/etc/tempestas/broker-admin.options
BROKER_ADMIN_USERNAME=tempestas-admin
SERVER_BROKER_USERNAME=tempestas-server
LEADER_SERVER_ROLE=tempestas-leader-server
FOLLOWER_SERVER_ROLE=tempestas-follower-server
NODE_ROLE_PREFIX=tempestas-node-
NODE_ID_PATTERN='^[a-z0-9][a-z0-9-]*$'

generate_password() {
  head -c 48 /dev/urandom | base64 | tr -dc 'A-Za-z0-9' | head -c 32
}

# mosquitto_ctrl exits 0 even when the broker refuses or never answers, so its output is what says whether it worked.
read_broker_answer() {
  mosquitto_ctrl -o "$BROKER_ADMIN_OPTIONS_FILE" dynsec "$@" 2>&1 || echo "Error: mosquitto_ctrl failed"
}

is_refusal() {
  case "$1" in
    *"Error:"* | *"Connection error"*) return 0 ;;
  esac
  return 1
}

run_broker_command() {
  broker_answer="$(read_broker_answer "$@")"
  if is_refusal "$broker_answer"; then
    fail_broker_step "The broker refused $1 $2: $(printf '%s\n' "$broker_answer" | grep -E 'Error:|Connection error')"
  fi
}

# Only an answer counts: a broker still on its defaults, without the plugin, says nothing at all.
does_broker_accept_admin() {
  read_broker_answer getDefaultACLAccess </dev/null | grep -q publishClientSend
}

has_broker_role() {
  ! is_refusal "$(read_broker_answer getRole "$1" </dev/null)"
}

has_broker_client() {
  ! is_refusal "$(read_broker_answer getClient "$1" </dev/null)"
}

does_client_hold_role() {
  read_broker_answer getClient "$1" </dev/null | grep -q "[[:space:]]$2 (priority"
}

# Only ever adds: a permission dropped from a role here must also be removed from the controllers that have it.
grant_permission() {
  broker_answer="$(read_broker_answer addRoleACL "$1" "$2" "$3" allow </dev/null)"
  case "$broker_answer" in
    *"already exists"*) return ;;
  esac
  if is_refusal "$broker_answer"; then
    fail_broker_step "The broker refused $2 $3 for $1: $(printf '%s\n' "$broker_answer" | grep -E 'Error:|Connection error')"
  fi
}

# Reads "<kind> <topic>" lines; Mosquitto 2.0's roles do not expand %u, so a node's role names its own topics.
define_role() {
  role="$1"
  if ! has_broker_role "$role"; then
    run_broker_command createRole "$role" </dev/null
  fi
  while read -r permission_kind topic; do
    grant_permission "$role" "$permission_kind" "$topic"
  done
}

# It reads every node topic, commands included, so it sees one published by anyone else.
list_leader_server_permissions() {
  cat <<PERMISSIONS
publishClientSend $MQTT_ROOT/server/status
publishClientSend $MQTT_ROOT/server/hello-request
publishClientSend $MQTT_ROOT/node/+/gpio/set
publishClientSend $MQTT_ROOT/node/+/control/heartbeat
publishClientSend $MQTT_ROOT/node/+/update
publishClientSend $MQTT_ROOT/node/+/config
publishClientSend $MQTT_ROOT/node/+/reboot
subscribePattern $MQTT_ROOT/node/+/#
PERMISSIONS
}

# A follower reads everything and asks only for hellos, so promoting one takes a new login as well as settings.
list_follower_server_permissions() {
  cat <<PERMISSIONS
publishClientSend $MQTT_ROOT/server/hello-request
subscribePattern $MQTT_ROOT/#
PERMISSIONS
}

# A node writes only its own subtree and never a command; server/status lets it fail safe on the server's will.
list_node_permissions() {
  node_root="$MQTT_ROOT/node/$1"
  cat <<PERMISSIONS
publishClientSend $node_root/hello
publishClientSend $node_root/status
publishClientSend $node_root/sensor/+/sample
publishClientSend $node_root/gpio/result
publishClientSend $node_root/gpio/state/+
publishClientSend $node_root/alarm
publishClientSend $node_root/update/status
publishClientSend $node_root/config/result
subscribeLiteral $node_root/gpio/set
subscribeLiteral $node_root/control/heartbeat
subscribeLiteral $node_root/update
subscribeLiteral $node_root/config
subscribeLiteral $node_root/reboot
subscribeLiteral $MQTT_ROOT/server/status
subscribeLiteral $MQTT_ROOT/server/hello-request
PERMISSIONS
}
