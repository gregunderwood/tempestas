# Sourced by the package checks that boot Debian under systemd in Docker; the image is shared by tag with the agent and
# server checks, so its Dockerfile must stay the same as theirs.

SYSTEMD_BOOT_WAIT_SECONDS=90

build_systemd_image() {
  local debian_release="$1"
  docker build --quiet --tag "tempestas-check-systemd:$debian_release" - >/dev/null <<DOCKERFILE
FROM debian:$debian_release
RUN apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq systemd systemd-sysv mosquitto-clients >/dev/null
CMD ["/lib/systemd/systemd"]
DOCKERFILE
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
