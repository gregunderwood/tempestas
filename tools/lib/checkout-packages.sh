# Sourced by the package checks that install a whole leader: this checkout's packages, and an agent with no board under it.

build_checkout_packages() {
  local folder="$1" package
  for package in agent keyring mirror network-watchdog upgrade; do
    "$HERE/tools/build-$package-deb.sh" "$folder" >/dev/null
  done
  "$HERE/tools/build-server-deb.sh" amd64 "$folder" >/dev/null 2>&1
}

# Real boards have a GPIO chip and a sensor; a container has neither.
simulate_board_on() {
  docker exec "$1" bash -euo pipefail -c "mkdir -p /etc/systemd/system/tempestas-agent.service.d
    printf '[Service]\nExecStart=\nExecStart=/usr/bin/python3 -m tempestas_agent --simulated --config-if-present /etc/tempestas/agent.toml --saved-config /var/lib/tempestas/agent/node-config.json\n' \
      >/etc/systemd/system/tempestas-agent.service.d/simulated-board.conf
    systemctl daemon-reload"
}
