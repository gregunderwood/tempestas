# Sourced by rehearse-hand-deployed-purge.sh: builds, reaches, fingerprints and removes a throwaway container laid out like
# elantris's hand deploy. Its folder's bin/ holds the ssh, scp and aws the purge finds first, so nothing else is reachable.

source "$REPO_ROOT/tools/lib/systemd-container.sh"

readonly MACHINE_NAME=rehearsal-machine
readonly MACHINE_LOGIN=gunderwood
readonly MACHINE_RELEASE=trixie
readonly MACHINE_IMAGE_VARIANT="$MACHINE_RELEASE-rehearsal"
readonly MACHINE_PASSWORD="${REHEARSAL_PASSWORD:-made-up-login-password}"
readonly CONTAINER_NAME_FILE=container-name
readonly STAND_INS_FOLDER="$REPO_ROOT/tools/demo-machine/rehearsal"
readonly SSH_WAIT_SECONDS=60
# Left out of a fingerprint: what a running Debian writes by itself. The database is fingerprinted by its rows.
readonly PATHS_THAT_CHANGE_ALONE=(/proc /sys /dev /run /tmp /srv /var/log /var/cache /var/tmp /var/lib/systemd /var/lib/postgresql)
readonly KEPT_PATHS=(/boot/firmware /etc/NetworkManager /var/lib/tailscale /etc/ssh /etc/sudoers /etc/sudoers.d/010_no-lecture
  /home/$MACHINE_LOGIN/.ssh /home/$MACHINE_LOGIN/.nvm /home/$MACHINE_LOGIN/scd-venv /home/$MACHINE_LOGIN/scd4x_frc.py
  /home/$MACHINE_LOGIN/scd4x_healthcheck.py /usr/bin/pinctrl)

build_rehearsal_machine() {
  local folder="$1" container="tempestas-rehearsal-machine-$$" port
  build_systemd_image "$MACHINE_RELEASE"
  build_rehearsal_image
  mkdir -p "$folder/bin" "$folder/s3"
  echo "$container" >"$folder/$CONTAINER_NAME_FILE"
  ssh-keygen -q -t ed25519 -N '' -C rehearsal -f "$folder/login-key"
  port="$(find_free_port)"
  boot_systemd_container "$container" "$MACHINE_IMAGE_VARIANT" "$REPO_ROOT" /srv/tempestas \
    --hostname "$MACHINE_NAME" --publish "127.0.0.1:$port:22" --restart unless-stopped
  docker exec "$container" /srv/tempestas/tools/demo-machine/rehearsal/lay-out-machine.sh \
    "$(<"$folder/login-key.pub")" "$MACHINE_PASSWORD" >"$folder/lay-out.log" 2>&1 || {
    tail --lines 30 "$folder/lay-out.log" >&2
    return 1
  }
  write_ssh_settings "$folder" "$port"
  write_commands_found_first "$folder"
}

# Without the image's policy-rc.d, which a Pi doesn't have and which stops apt from stopping services.
build_rehearsal_image() {
  docker build --quiet --tag "tempestas-check-systemd:$MACHINE_IMAGE_VARIANT" - >/dev/null <<DOCKERFILE
FROM tempestas-check-systemd:$MACHINE_RELEASE
RUN apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq postgresql mosquitto openssh-server sudo python3 iproute2 >/dev/null
RUN rm /usr/sbin/policy-rc.d
DOCKERFILE
}

# Fixed, as docker picks a published port of its own again at every restart.
find_free_port() {
  python3 -c 'import socket
with socket.socket() as listener:
    listener.bind(("127.0.0.1", 0))
    print(listener.getsockname()[1])'
}

write_ssh_settings() {
  local folder="$1" port="$2"
  cat >"$folder/ssh-config" <<CONFIG
Host $MACHINE_NAME
  HostName 127.0.0.1
  Port $port
  User $MACHINE_LOGIN
  IdentityFile $folder/login-key
  IdentitiesOnly yes
  UserKnownHostsFile $folder/known-hosts
  StrictHostKeyChecking accept-new
  LogLevel ERROR
Host * !$MACHINE_NAME
  ProxyCommand false
CONFIG
}

write_commands_found_first() {
  local folder="$1" command
  for command in ssh scp; do
    printf '#!/bin/sh\nexec %s -F "%s/ssh-config" "$@"\n' "$(PATH=/usr/bin command -v "$command")" "$folder" >"$folder/bin/$command"
  done
  printf '#!/bin/sh\nREHEARSAL_S3_FOLDER="%s/s3" exec "%s/stand-in-aws.sh" "$@"\n' "$folder" "$STAND_INS_FOLDER" >"$folder/bin/aws"
  chmod +x "$folder"/bin/*
}

remove_rehearsal_machine() {
  local folder="$1"
  [[ -f $folder/$CONTAINER_NAME_FILE ]] || return 0
  docker rm --force "$(<"$folder/$CONTAINER_NAME_FILE")" >/dev/null 2>&1 || true
  rm -rf -- "${folder:?}"
}

run_as_root_in_machine() {
  docker exec --interactive "$(<"$REHEARSAL_FOLDER/$CONTAINER_NAME_FILE")" bash -euo pipefail -c "$1"
}

wait_until_machine_answers() {
  local attempt
  for ((attempt = 0; attempt < SSH_WAIT_SECONDS; attempt++)); do
    ssh -o ConnectTimeout=2 "$MACHINE_NAME" true 2>/dev/null && return
    sleep 1
  done
  return 1
}

# Every file's path, owner, mode, link target and contents, the units running and the database's rows, as one checksum.
fingerprint_machine() {
  local left_out
  left_out="$(printf -- '-path %s -o ' "${PATHS_THAT_CHANGE_ALONE[@]}")"
  run_as_root_in_machine "
    list_files() { find / \\( ${left_out% -o } \\) -prune -o \"\$@\"; }
    {
      list_files -printf '%p %U:%G %m %l\n' | sort
      list_files -type f -print0 | sort --zero-terminated | xargs --null sha256sum
      systemctl list-units --plain --no-legend --state=active 'tempestas-*' 'mosquitto*' 'postgresql*' | awk '{ print \$1 }'
      cd / && runuser --user postgres -- psql --no-align --tuples-only tempestas --command 'SELECT * FROM readings ORDER BY id'
    } | sha256sum | cut --characters=1-16"
}

fingerprint_kept_paths() {
  run_as_root_in_machine "
    {
      find ${KEPT_PATHS[*]} -printf '%p %U:%G %m %l\n' | sort
      find ${KEPT_PATHS[*]} -type f -print0 | sort --zero-terminated | xargs --null sha256sum
      getent passwd $MACHINE_LOGIN root
      getent shadow $MACHINE_LOGIN root
      id $MACHINE_LOGIN
    } | sha256sum | cut --characters=1-16"
}
