# Sourced by the package checks that boot Debian under systemd in Docker; the image is shared by tag with the server check,
# so its Dockerfile must stay the same as that check's.

SYSTEMD_BOOT_WAIT_SECONDS=90

build_systemd_image() {
  local debian_release="$1"
  docker build --quiet --tag "tempestas-check-systemd:$debian_release" - >/dev/null <<DOCKERFILE
FROM debian:$debian_release
RUN apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq systemd systemd-sysv mosquitto-clients >/dev/null
RUN systemctl mask getty@.service getty-static.service autovt@.service console-getty.service
CMD ["/lib/systemd/systemd"]
DOCKERFILE
}

# Without dbus, or with a getty to start, a privileged container's systemd takes over this machine's own terminals.
require_image_leaves_terminals_alone() {
  docker run --rm "tempestas-check-systemd:$1" bash -euo pipefail -c '
    test -x /usr/bin/dbus-daemon
    for unit in getty@ getty-static autovt@ console-getty; do
      test "$(readlink "/etc/systemd/system/$unit.service")" = /dev/null
    done'
}

# Its own cgroup namespace, not the host's: on GitHub's runners systemd never finishes booting in the host's.
# Any further arguments are docker's own, such as --hostname.
boot_systemd_container() {
  local container="$1" debian_release="$2" shared_folder="$3" mount_point="$4"
  shift 4
  docker run -d --name "$container" --privileged --cgroupns=private --tmpfs /run --tmpfs /run/lock \
    --volume "$shared_folder:$mount_point:ro" "$@" "tempestas-check-systemd:$debian_release" >/dev/null
  docker exec "$container" bash -c "for attempt in \$(seq $SYSTEMD_BOOT_WAIT_SECONDS); do
      case \$(systemctl is-system-running 2>/dev/null || true) in running | degraded) exit 0 ;; esac
      sleep 1
    done
    exit 1"
}

# Ubuntu hosts confine /usr/sbin/mosquitto by path, even inside a privileged container, and deny the logins file.
run_broker_outside_host_apparmor() {
  docker exec "$1" bash -euo pipefail -c "cp /usr/sbin/mosquitto /usr/local/sbin/mosquitto
    mkdir -p /etc/systemd/system/mosquitto.service.d
    printf '[Service]\nExecStart=\nExecStart=/usr/local/sbin/mosquitto -c /etc/mosquitto/mosquitto.conf\n' \
      >/etc/systemd/system/mosquitto.service.d/outside-host-apparmor.conf
    systemctl daemon-reload"
}
