#!/usr/bin/env bash
# Prints a log under a progress bar pinned to the last row, with the escape sequences apt uses, so a recording of it can be checked without installing anything.

set -euo pipefail

readonly STEPS=(fetching unpacking configuring migrating starting checking)
readonly BAR_WIDTH=40
readonly LINES_PER_STEP=6
readonly ESCAPE=$'\e'

rows="$(stty size | cut -d' ' -f1)"

pin_bar_below_the_log() {
  printf '\n%s7%s[0;%dr%s8%s[1A' "$ESCAPE" "$ESCAPE" "$((rows - 1))" "$ESCAPE" "$ESCAPE"
}

repeat_character() {
  local character="$1" count="$2"
  local repeated=""
  while ((count > 0)); do
    repeated+="$character"
    count=$((count - 1))
  done
  printf '%s' "$repeated"
}

draw_bar() {
  local done_steps="$1"
  local filled=$((done_steps * BAR_WIDTH / ${#STEPS[@]}))
  local percent=$((done_steps * 100 / ${#STEPS[@]}))
  printf '%s7%s[%d;0f%s[42m%s[30mProgress: [%3d%%]%s[49m%s[39m [%s%s]%s8' \
    "$ESCAPE" "$ESCAPE" "$rows" "$ESCAPE" "$ESCAPE" "$percent" "$ESCAPE" "$ESCAPE" \
    "$(repeat_character '#' "$filled")" "$(repeat_character '.' $((BAR_WIDTH - filled)))" "$ESCAPE"
}

# apt ends as it began, with the region grown back to every row, then erases the bar.
release_the_last_row() {
  printf '\n%s7%s[0;%dr%s8%s[1A%s[J' "$ESCAPE" "$ESCAPE" "$rows" "$ESCAPE" "$ESCAPE" "$ESCAPE"
}

pin_bar_below_the_log
for index in "${!STEPS[@]}"; do
  for ((line = 1; line <= LINES_PER_STEP; line++)); do
    printf '%s, line %d of %d ...\r\n' "${STEPS[$index]}" "$line" "$LINES_PER_STEP"
    sleep 0.05
  done
  draw_bar "$((index + 1))"
  sleep 0.3
done
release_the_last_row
printf 'Done: %d steps.\r\n' "${#STEPS[@]}"
