#!/usr/bin/env bash
# run-virtual-node.sh <agent config> <broker password file> <node run dir>
# Runs a MicroPython node's real device code under the Unix port, powering it on again after every reset.

set -euo pipefail

AGENT_CONFIG="$1"
PASSWORD_FILE="$2"
NODE_RUN="$3"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP="$(cd "$HERE/.." && pwd)"
IMAGE="tempestas-micropython-unix:1.21.0"
NODE_ID="$(sed -n 's/^node_id = "\(.*\)"$/\1/p' "$AGENT_CONFIG")"
ENVIRONMENT_NAME="$(sed -n 's/^environment = "\(.*\)"$/\1/p' "$AGENT_CONFIG")"
CONTAINER="tempestas-$ENVIRONMENT_NAME-board-$NODE_ID"
CONTAINER_LABEL="tempestas.virtual-board"
# Must match RESET_EXIT_CODE in stand_ins/world_wiring.py.
RESET_EXIT_CODE=75
# The Pico W's heap is about 190 KB, doubled because every object on this 64-bit build is about twice the size.
HEAP_SIZE=384K
FLASH="$NODE_RUN/flash"
NODE_CONFIG="$NODE_RUN/node-config"
WIRING="$NODE_RUN/wiring"

is_image_built() { docker image inspect "$IMAGE" >/dev/null 2>&1; }

stop_the_board() {
  docker rm -f "$CONTAINER" >/dev/null 2>&1 || true
  exit 0
}

power_on() {
  docker run --rm --name "$CONTAINER" --label "$CONTAINER_LABEL=$ENVIRONMENT_NAME" \
    --network host --user "$(id -u):$(id -g)" \
    -v "$FLASH:/flash" -v "$HERE/stand_ins:/stand_ins:ro" -v "$WIRING:/wiring" \
    "$IMAGE" -X heapsize="$HEAP_SIZE" /stand_ins/power_on.py &
  wait $!
}

trap stop_the_board TERM INT

if ! is_image_built; then
  echo "==> building $IMAGE (once)"
  docker build -t "$IMAGE" "$HERE"
fi

mkdir -p "$NODE_RUN"
(cd "$APP" && uv run python virtual/write_virtual_node.py "$AGENT_CONFIG" \
  --password-file "$PASSWORD_FILE" --node-config "$NODE_CONFIG" --wiring "$WIRING")
"$HERE/stage-flash.sh" "$FLASH" "$NODE_CONFIG"
rm -f "$WIRING/wifi-dropped"

while true; do
  docker rm -f "$CONTAINER" >/dev/null 2>&1 || true
  EXIT_CODE=0
  power_on || EXIT_CODE=$?
  if [ "$EXIT_CODE" -ne "$RESET_EXIT_CODE" ]; then
    echo "$NODE_ID stopped with exit code $EXIT_CODE and no reset, so a board would now sit at its REPL"
    exit "$EXIT_CODE"
  fi
  echo "$NODE_ID reset; powering on again"
done
