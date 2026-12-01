#!/usr/bin/env bash
# stage-flash.sh <flash dir> <node config dir>
# Lays a virtual board's flash out as tools/deploy-agent-micropython.sh copies onto a real one, from the same lists.

set -euo pipefail

FLASH="$1"
NODE_CONFIG="$2"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP="$(cd "$HERE/.." && pwd)"
REPOSITORY="$(cd "$APP/../.." && pwd)"
source "$APP/agent-files.sh"
DEVICE="$APP/device"
BOARD="$(sed -n 's/^BOARD = "\(.*\)"$/\1/p' "$NODE_CONFIG/settings.py")"
SLOT="$MICROPYTHON_USB_DEPLOY_SLOT"

if [ ! -f "$DEVICE/$MICROPYTHON_BOARDS_DIRECTORY/$BOARD.py" ]; then
  echo "settings.BOARD is \"$BOARD\", but there is no device/$MICROPYTHON_BOARDS_DIRECTORY/$BOARD.py." >&2
  exit 1
fi

rm -rf "$FLASH"
mkdir -p "$FLASH/$SLOT"
(cd "$DEVICE" && cp "${MICROPYTHON_AGENT_CODE[@]}" "$FLASH/$SLOT/")
cp "$DEVICE/$MICROPYTHON_BOARDS_DIRECTORY/$BOARD.py" "$FLASH/$SLOT/$MICROPYTHON_BOARD_FILE"
printf 'AGENT_VERSION = "%s"\n' "$("$REPOSITORY/tools/describe-agent-version.sh" "$APP")" \
  > "$FLASH/$SLOT/$MICROPYTHON_AGENT_VERSION_STAMP"
(cd "$DEVICE" && cp "${MICROPYTHON_BOOTLOADER[@]}" "$FLASH/")
(cd "$NODE_CONFIG" && cp "${MICROPYTHON_NODE_CONFIG[@]}" "$FLASH/")
printf '{"active": "%s", "pending": null, "outcome": null}\n' "$SLOT" > "$FLASH/$MICROPYTHON_SLOT_STATE"
