#!/usr/bin/env bash
# lay-out-machine.sh <login's public key> <login's password>
# Run as root in the rehearsal container, with this repository at /srv/tempestas: lays the machine out as a hand deploy left
# elantris, from the repository's own units and install scripts, with stand-ins for the server, the agent and the relays.

set -euo pipefail

readonly LOGIN_PUBLIC_KEY="$1" LOGIN_PASSWORD="$2"
readonly REPOSITORY=/srv/tempestas
readonly STAND_INS="$REPOSITORY/tools/demo-machine/rehearsal"
# The login the hand-deploy units name.
readonly LOGIN=gunderwood
readonly LOGIN_HOME="/home/$LOGIN"
readonly DEPLOY_ROOT="$LOGIN_HOME/tempestas"
readonly RELEASE=releases/20261223-210913-rehearsal
readonly AGENT_RELEASE=releases/1.5.9
readonly NODE_FOLDER="$LOGIN_HOME/.nvm/versions/node/v22.23.5/bin"
readonly SHIPPED_PAYLOAD="$DEPLOY_ROOT/install/deploy-privileges"
readonly UNIT_FOLDER=/etc/systemd/system
readonly RELAY_PINS="5, 6, 4"
readonly MADE_UP_SECRET=made-up-for-the-rehearsal

main() {
  make_login
  make_what_the_purge_keeps
  lay_out_deploy_folder
  lay_out_settings
  set_up_broker
  set_up_database
  install_units
  lay_out_leftovers
  chown --recursive --no-dereference "$LOGIN:$LOGIN" "$LOGIN_HOME"
  systemctl daemon-reload
  systemctl restart mosquitto
  systemctl enable --now tempestas-server.service tempestas-agent.service
  systemctl start tempestas-backup.service
}

make_login() {
  groupadd --system --force gpio
  groupadd --system --force i2c
  useradd --create-home --shell /bin/bash --groups sudo "$LOGIN"
  chmod 0700 "$LOGIN_HOME"
  echo "$LOGIN:$LOGIN_PASSWORD" | chpasswd
  install -d -m 0700 "$LOGIN_HOME/.ssh"
  echo "$LOGIN_PUBLIC_KEY" >"$LOGIN_HOME/.ssh/authorized_keys"
  echo 'Defaults lecture = never' >/etc/sudoers.d/010_no-lecture
}

make_what_the_purge_keeps() {
  install -d /boot/firmware /etc/NetworkManager/system-connections /var/lib/tailscale "$NODE_FOLDER" "$LOGIN_HOME/scd-venv"
  echo 'dtparam=i2c_arm=on' >/boot/firmware/config.txt
  echo '[connection]' >/etc/NetworkManager/system-connections/home.nmconnection
  echo '{}' >/var/lib/tailscale/tailscaled.state
  install -m 0755 "$STAND_INS/stand-in-pinctrl.sh" /usr/bin/pinctrl
  printf '#!/bin/sh\nexec python3 -m http.server 7000 --directory /var/empty\n' >"$NODE_FOLDER/node"
  printf '#!/bin/sh\n' >"$NODE_FOLDER/npm"
  chmod 0755 "$NODE_FOLDER/node" "$NODE_FOLDER/npm"
  install -d /var/empty
  install -d -o "$LOGIN" /dev/stand-in-pins
  touch "$LOGIN_HOME/scd4x_frc.py" "$LOGIN_HOME/scd4x_healthcheck.py" "$LOGIN_HOME/.sudo_as_admin_successful"
}

lay_out_deploy_folder() {
  local agent_home="$DEPLOY_ROOT/agent-linux"
  install -d "$DEPLOY_ROOT"/{etc,soak,tools,agent-releases,"$RELEASE/server"} \
    "$agent_home"/{update-state,venv/bin,"$AGENT_RELEASE/src/tempestas_agent"}
  touch "$DEPLOY_ROOT/$RELEASE/server/main.js" "$DEPLOY_ROOT/soak/stage-b-soak.csv"
  ln -s "$RELEASE" "$DEPLOY_ROOT/current"
  ln -s "$RELEASE" "$DEPLOY_ROOT/migrator"
  ln -s "$AGENT_RELEASE" "$agent_home/current"
  ln -s /usr/bin/python3 "$agent_home/venv/bin/python"
  cp "$STAND_INS/stand-in-agent.py" "$agent_home/$AGENT_RELEASE/src/tempestas_agent/__main__.py"
  printf 'node_id = "rehearsal-machine"\n[gpio]\nlines = [%s]\n' "$RELAY_PINS" >"$DEPLOY_ROOT/etc/agent.toml"
  ln -s "$NODE_FOLDER/node" /usr/local/bin/node
  ln -s "$NODE_FOLDER/npm" /usr/local/bin/npm
}

lay_out_settings() {
  local settings_name
  install -d /etc/tempestas
  for settings_name in agent.env db.pass mqtt-credentials server.env second-node-agent.env third-node-mqtt.pass; do
    echo "MADE_UP=$MADE_UP_SECRET" >"/etc/tempestas/$settings_name"
    chmod 0600 "/etc/tempestas/$settings_name"
  done
}

set_up_broker() {
  local broker="$REPOSITORY/apps/broker"
  sed 's/^bind_interface .*/bind_interface eth0/' "$broker/mosquitto/tempestas.conf" >/etc/mosquitto/conf.d/tempestas.conf
  install -m 0640 -g mosquitto "$broker/mosquitto/tempestas.acl" /etc/mosquitto/tempestas.acl
  mosquitto_passwd -b -c /etc/mosquitto/tempestas.passwd tempestas-server "$MADE_UP_SECRET"
  chown mosquitto: /etc/mosquitto/tempestas.passwd
  install -D -m 0644 "$broker/systemd/mosquitto.service.d/10-tempestas-retry.conf" -t "$UNIT_FOLDER/mosquitto.service.d"
}

set_up_database() {
  systemctl start postgresql.service
  run_as_postgres createuser tempestas
  run_as_postgres createdb --owner tempestas tempestas
  run_as_postgres psql --quiet tempestas --command "
    CREATE TABLE readings AS
    SELECT number AS id, 18 + random() * 8 AS value FROM generate_series(1, 50000) AS number"
}

run_as_postgres() {
  runuser --user postgres -- "$@"
}

# The server's and the backup's units, the drop-ins and the sudo rule come from the deploy's own install script.
install_units() {
  local agent_units="$REPOSITORY/apps/agent-linux/systemd" server_units="$REPOSITORY/apps/server/systemd"
  install -m 0644 "$agent_units/tempestas-agent.service" "$agent_units/tempestas-agent-rollback.service" \
    "$server_units/tempestas-server.service" "$UNIT_FOLDER/"
  install -D -m 0644 "$agent_units/tempestas-agent-rollback.py" -t /usr/local/lib/tempestas
  install -d "$SHIPPED_PAYLOAD"
  cp "$REPOSITORY/tools/lib/console.sh" "$REPOSITORY"/tools/host/{install-deploy-privileges,backup-database}.sh \
    "$server_units"/* "$SHIPPED_PAYLOAD/"
  SUDO_USER="$LOGIN" bash "$SHIPPED_PAYLOAD/install-deploy-privileges.sh" "$SHIPPED_PAYLOAD"
}

lay_out_leftovers() {
  install -d "$LOGIN_HOME"/{backups,mosq-stage,unit-backups-2026-11-20}
  echo 'an old dump' | tee "$LOGIN_HOME"/backups/tempestas-2026-11-{17-pre-pumphouse,20-before-pico,21-before-agent-name}.dump >/dev/null
  touch "$LOGIN_HOME"/mosq-stage/tempestas.{acl,conf} "$LOGIN_HOME/unit-backups-2026-11-20/tempestas-agent.service" \
    "$LOGIN_HOME/tempestas.acl.new" "$LOGIN_HOME/relay-check.py"
}

main
