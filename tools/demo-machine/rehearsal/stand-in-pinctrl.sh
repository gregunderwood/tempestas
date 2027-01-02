#!/usr/bin/env bash
# stand-in-pinctrl.sh get <BCM pin>
# Prints a pin as elantris's pinctrl does. A pin nothing has driven since the machine started rests pulled up, as BCM 0-8 do.

set -euo pipefail

readonly PINS_FOLDER=/dev/stand-in-pins

[[ ${1:-} == get && ${2:-} =~ ^[0-9]+$ ]] || {
  echo "the stand-in pinctrl only answers: get <pin>" >&2
  exit 1
}
if [[ -f $PINS_FOLDER/$2 ]]; then
  printf '%2d: op -- pu | %s // GPIO%d = output\n' "$2" "$(<"$PINS_FOLDER/$2")" "$2"
else
  printf '%2d: ip    pu | hi // GPIO%d = input\n' "$2" "$2"
fi
