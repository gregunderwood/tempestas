#!/usr/bin/env bash
# Prints a log under a progress bar pinned to the last row, with the escape sequences apt uses, so a recording of it can be checked without installing anything.

set -euo pipefail

readonly STEPS=(fetching unpacking configuring migrating starting checking)
readonly BAR_WIDTH=40
readonly ESCAPE=$'\e'

rows="$(stty size | cut -d' ' -f1)"

pin_bar_below_the_log() {
  printf '\n%s7%s[0;%dr%s8%s[1A' "$ESCAPE" "$ESCAPE" "$((rows - 1))" "$ESCAPE" "$ESCAPE"
}

draw_bar() {
  local done_steps="$1"
  local filled=$((done_steps * BAR_WIDTH / ${#STEPS[@]}))
  local percent=$((done_steps * 100 / ${#STEPS[@]}))
  printf '%s7%s[%d;0f%s[42m%s[30mProgress: [%3d%%]%s[49m%s[39m [%s%s]%s8' \
    "$ESCAPE" "$ESCAPE" "$rows" "$ESCAPE" "$ESCAPE" "$percent" "$ESCAPE" "$ESCAPE" \
    "$(printf '#%.0s' $(seq 1 "$filled") 2>/dev/null)" "$(printf '.%.0s' $(seq 1 $((BAR_WIDTH - filled))) 2>/dev/null)" "$ESCAPE"
}

release_the_last_row() {
  printf '%s7%s[0;%dr%s8%s[J' "$ESCAPE" "$ESCAPE" "$rows" "$ESCAPE" "$ESCAPE"
}

pin_bar_below_the_log
for index in "${!STEPS[@]}"; do
  for line in 1 2 3 4 5 6; do
    printf '%s, line %d of 6 ...\r\n' "${STEPS[$index]}" "$line"
    sleep 0.05
  done
  draw_bar "$((index + 1))"
  sleep 0.3
done
release_the_last_row
printf '\r\nDone: %d steps.\r\n' "${#STEPS[@]}"
