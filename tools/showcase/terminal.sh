#!/usr/bin/env bash
# tools/showcase/terminal.sh [--plan <file>] <pr> <id> -- <command>...
# tools/showcase/terminal.sh --local <id> -- <command>...
# Records a command's session with its timing, renders it to an mp4 and a GIF, uploads them with a player page, and posts one Terminal comment for the plan item <id>.
# When and how to use it: docs/Showcase.md.

set -euo pipefail

readonly USAGE="Usage: tools/showcase/terminal.sh [--plan <file>] <pr> <id> -- <command>...   or   tools/showcase/terminal.sh --local <id> -- <command>..."
readonly REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
readonly TOOL_NAME="terminal"
readonly SESSION_SCRIPT="$REPO_ROOT/tools/showcase/terminal-session.mjs"
readonly RENDER_SCRIPT="$REPO_ROOT/tools/showcase/terminal-render.mjs"
readonly SHOWCASE_MANIFEST="$REPO_ROOT/tools/showcase/showcase-manifest.mjs"
readonly PLAYER_TEMPLATE="$REPO_ROOT/tools/pr-video/player.html"
readonly LOCAL_OUTPUT_DIR="$REPO_ROOT/dist/showcase/local/terminal"
readonly TERMINAL_COLUMNS=100
readonly TERMINAL_ROWS=28
readonly TERMINAL_TYPE="xterm-256color"
readonly KEBAB_CASE='^[a-z0-9]+(-[a-z0-9]+)*$'
readonly UPLOADED_FILES=(terminal.json terminal.cast terminal.mp4 terminal.gif terminal.png index.html videos.json)

source "$REPO_ROOT/tools/lib/console.sh"
source "$REPO_ROOT/tools/lib/failure.sh"
source "$REPO_ROOT/tools/lib/ffmpeg.sh"
source "$REPO_ROOT/tools/lib/pull-request-media.sh"

PULL_REQUEST=""
ITEM_ID=""
PLAN_FILE=""
IS_LOCAL=false
COMMAND_WORDS=()
MASKED_COMMAND_LINE=""
WORK_DIR=""
SESSION_DIR=""
FFMPEG_PATH=""
COMMAND_STATUS=0

main() {
  parse_arguments "$@"
  cd "$REPO_ROOT"
  check_command
  if ! $IS_LOCAL; then
    require_pull_request_checked_out
    require_media_storage
  fi
  FFMPEG_PATH="$(find_ffmpeg)"
  WORK_DIR="$(mktemp -d -t terminal.XXXXXX)"
  SESSION_DIR="$WORK_DIR/session"
  mkdir -p "$SESSION_DIR"
  trap tear_down EXIT

  $IS_LOCAL || read_plan_item
  record_session
  convert_recording
  render_video
  if $IS_LOCAL; then
    keep_local_files
  else
    publish_session
  fi
  warn_of_failed_command
}

parse_arguments() {
  while [[ "${1:-}" == --* && "${1:-}" != -- ]]; do
    case "$1" in
      --plan) PLAN_FILE="$(realpath "${2:?$USAGE}")" && shift ;;
      --local) IS_LOCAL=true ;;
      *) fail_with_usage ;;
    esac
    shift
  done
  if $IS_LOCAL; then
    PULL_REQUEST="local"
  else
    [[ $# -ge 1 && "$1" =~ ^[0-9]+$ ]] || fail_with_usage
    PULL_REQUEST="$1"
    shift
  fi
  [[ $# -ge 3 && "$1" =~ $KEBAB_CASE && "$2" == -- ]] || fail_with_usage
  ITEM_ID="$1"
  COMMAND_WORDS=("${@:3}")
}

# Under --local a typed session may open on a dev box, since nothing it records leaves this machine.
check_command() {
  local check_options=()
  ! $IS_LOCAL || check_options=(--local)
  MASKED_COMMAND_LINE="$(node "$SESSION_SCRIPT" check "${check_options[@]}" -- "${COMMAND_WORDS[@]}")" || exit 1
}

fail_with_usage() {
  echo "$USAGE" >&2
  exit 2
}

read_plan_item() {
  local plan_source=(--pull-request "$PULL_REQUEST")
  [[ -z "$PLAN_FILE" ]] || plan_source=(--plan "$PLAN_FILE")
  node "$SESSION_SCRIPT" plan-item "${plan_source[@]}" --id "$ITEM_ID" --out "$WORK_DIR/item.json" ||
    fail "could not find the terminal item $ITEM_ID in the plan"
}

# SHOWCASE_TERMINAL_RECORDING tells a typed session whether its recording leaves this machine. The pty is sized before the command starts, so what it prints wraps as it does in the video; env runs any leading NAME=value words as a shell would.
record_session() {
  say "Recording: $MASKED_COMMAND_LINE"
  local sized_command
  sized_command="stty cols $TERMINAL_COLUMNS rows $TERMINAL_ROWS 2>/dev/null; exec env -- $(printf '%q ' "${COMMAND_WORDS[@]}")"
  local recording_mode="pull-request"
  ! $IS_LOCAL || recording_mode="local"
  SHOWCASE_TERMINAL_RECORDING="$recording_mode" TERM="$TERMINAL_TYPE" script --quiet --return \
    --log-io "$WORK_DIR/io.log" --log-timing "$WORK_DIR/timing.log" --logging-format advanced \
    --command "$sized_command" </dev/null >/dev/null || COMMAND_STATUS=$?
}

convert_recording() {
  say "What it printed, as recorded"
  node "$SESSION_SCRIPT" convert --timing "$WORK_DIR/timing.log" --io "$WORK_DIR/io.log" \
    --id "$ITEM_ID" --out-dir "$SESSION_DIR" -- "${COMMAND_WORDS[@]}"
  rm -f "$WORK_DIR/io.log" "$WORK_DIR/timing.log"
}

render_video() {
  say "Rendering the session to an mp4 and a GIF"
  FFMPEG="$FFMPEG_PATH" node "$RENDER_SCRIPT" "$SESSION_DIR"
  "$FFMPEG_PATH" -v error -y -i "$SESSION_DIR/terminal.mp4" -vf "$SHOWCASE_GIF_FILTER" "$SESSION_DIR/terminal.gif"
  cp "$PLAYER_TEMPLATE" "$SESSION_DIR/index.html"
}

keep_local_files() {
  local output_dir="$LOCAL_OUTPUT_DIR/$ITEM_ID"
  rm -rf "$output_dir"
  mkdir -p "$output_dir"
  cp "$SESSION_DIR"/terminal.* "$output_dir/"
  say "Nothing posted or uploaded. The recording:"
  ls -1 "$output_dir" | sed "s|^|  $output_dir/|"
}

publish_session() {
  node "$SESSION_SCRIPT" report --item "$WORK_DIR/item.json" --out-dir "$SESSION_DIR" \
    --pull-request "$PULL_REQUEST" --commit "$HEAD_SHA" --media-url "$(media_url_base)"
  publish_media "${UPLOADED_FILES[@]/#/$SESSION_DIR/}"
  say "Posting on PR #$PULL_REQUEST"
  post_marked_comment "<!-- showcase-terminal:$ITEM_ID -->" "$SESSION_DIR/comment.md"
  say "Recording it in the showcase manifest"
  node "$SHOWCASE_MANIFEST" merge "$PULL_REQUEST" "$SESSION_DIR/manifest-items.json"
}

# A command that fails is still evidence, such as a refusal the PR adds, so it is posted with its exit code.
warn_of_failed_command() {
  [[ $COMMAND_STATUS -eq 0 ]] || echo "$TOOL_NAME: the command exited $COMMAND_STATUS; the recording shows it." >&2
}

tear_down() {
  local exit_status=$?
  rm -rf "$WORK_DIR"
  exit "$exit_status"
}

main "$@"
