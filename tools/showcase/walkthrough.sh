#!/usr/bin/env bash
# tools/showcase/walkthrough.sh <pr> [walkthrough...]
# tools/showcase/walkthrough.sh --local --box <address> <demo>...
# Records the paced walkthroughs on the e2e stack, uploads them with a player page, and posts them on the PR; or records demos on a dev box into dist/showcase/local/demos/, uploading nothing.
# When and how to use it: docs/Showcase.md.

set -euo pipefail

readonly USAGE="Usage: tools/showcase/walkthrough.sh <pr> [walkthrough...]   or   tools/showcase/walkthrough.sh --local --box <address> <demo>..."
readonly REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
readonly TOOL_NAME="walkthrough"
readonly COMMENT_MARKER="<!-- showcase-walkthrough -->"
readonly WALKTHROUGHS_SOURCE="apps/web-e2e/src/walkthroughs"
readonly WALKTHROUGH_SUFFIX=".walk.ts"
readonly WALKTHROUGH_CONFIG="apps/web-e2e/playwright.walkthrough.config.ts"
readonly DEMOS_SOURCE="apps/web-e2e/src/demos"
readonly DEMO_SUFFIX=".demo.ts"
readonly DEMO_CONFIG="apps/web-e2e/playwright.demo.config.ts"
readonly DEMO_RECORDINGS_FOLDER="$REPO_ROOT/dist/showcase/local/demos"
readonly CHECK_BOX_SCRIPT="$REPO_ROOT/tools/showcase/check-box.mjs"
readonly RECORDINGS_FOLDER="$REPO_ROOT/dist/showcase/walkthroughs"
readonly PLAYER_TEMPLATE="$REPO_ROOT/tools/pr-video/player.html"
readonly MEDIA_SCRIPT="$REPO_ROOT/tools/showcase/walkthrough-media.mjs"

source "$REPO_ROOT/tools/lib/console.sh"
source "$REPO_ROOT/tools/lib/failure.sh"
source "$REPO_ROOT/tools/lib/ffmpeg.sh"
source "$REPO_ROOT/tools/lib/pull-request-media.sh"
source "$REPO_ROOT/tools/lib/stack-lock.sh"

PULL_REQUEST=""
IS_LOCAL=false
BOX_ADDRESS=""
WALKTHROUGHS=()
WORK_DIR=""
PLAYER_FOLDER=""
FFMPEG_PATH=""

main() {
  parse_arguments "$@"
  cd "$REPO_ROOT"
  if [[ -n "$BOX_ADDRESS" ]]; then
    record_demos_on_box
    return
  fi
  require_pull_request_checked_out
  require_media_storage
  FFMPEG_PATH="$(find_ffmpeg)"
  take_stack_lock e2e
  WORK_DIR="$(mktemp -d -t walkthrough.XXXXXX)"
  trap tear_down EXIT

  choose_walkthroughs
  record_walkthroughs
  write_player
  convert_videos_to_gifs
  publish_media "$PLAYER_FOLDER"/*
  post_walkthrough_comment
  update_manifest
}

parse_arguments() {
  while [[ "${1:-}" == --* ]]; do
    case "$1" in
      --local) IS_LOCAL=true ;;
      --box) BOX_ADDRESS="${2:?$USAGE}" && shift ;;
      *) usage_error ;;
    esac
    shift
  done
  if [[ -n "$BOX_ADDRESS" ]]; then
    $IS_LOCAL || fail "a box records only under --local, which uploads and posts nothing"
    [[ $# -ge 1 ]] || usage_error
    WALKTHROUGHS=("$@")
    return
  fi
  ! $IS_LOCAL || fail "--local records demos on a box: give it one with --box <address>"
  [[ $# -ge 1 && "$1" =~ ^[0-9]+$ ]] || usage_error
  PULL_REQUEST="$1"
  shift
  WALKTHROUGHS=("$@")
}

usage_error() {
  echo "$USAGE" >&2
  exit 2
}

choose_walkthroughs() {
  if [[ ${#WALKTHROUGHS[@]} -eq 0 ]]; then
    local script
    for script in "$WALKTHROUGHS_SOURCE"/*"$WALKTHROUGH_SUFFIX"; do
      WALKTHROUGHS+=("$(basename "$script" "$WALKTHROUGH_SUFFIX")")
    done
  fi
  local name
  for name in "${WALKTHROUGHS[@]}"; do
    [[ -f "$WALKTHROUGHS_SOURCE/$name$WALKTHROUGH_SUFFIX" ]] ||
      fail "there is no walkthrough $WALKTHROUGHS_SOURCE/$name$WALKTHROUGH_SUFFIX"
  done
}

# Cleared first, so a walkthrough left out of this run cannot be posted from an older one.
record_walkthroughs() {
  say "Recording ${WALKTHROUGHS[*]}"
  rm -rf "$RECORDINGS_FOLDER"
  local scripts=()
  local name
  for name in "${WALKTHROUGHS[@]}"; do
    scripts+=("$WALKTHROUGHS_SOURCE/$name$WALKTHROUGH_SUFFIX")
  done
  FFMPEG="$FFMPEG_PATH" E2E_STACK_PLAYWRIGHT_CONFIG="$WALKTHROUGH_CONFIG" \
    "$REPO_ROOT/tools/e2e-stack.sh" "${scripts[@]}" >"$WORK_DIR/stack.log" 2>&1 ||
    fail_with_log "a walkthrough failed, so there is nothing worth posting" stack.log
  grep -E " s at the (review|present) tempo|^  (scene|the walkthrough) " "$WORK_DIR/stack.log" || true
}

# Kept in dist, not the work folder, so the player can still be opened locally after this script ends.
write_player() {
  PLAYER_FOLDER="$REPO_ROOT/dist/showcase/$PULL_REQUEST/walkthrough-player"
  say "Writing the player page to $PLAYER_FOLDER"
  rm -rf "$PLAYER_FOLDER"
  mkdir -p "$PLAYER_FOLDER"
  cp "$PLAYER_TEMPLATE" "$PLAYER_FOLDER/index.html"
  node "$MEDIA_SCRIPT" player "$RECORDINGS_FOLDER" "$PLAYER_FOLDER" "$PULL_REQUEST" "${HEAD_SHA:0:7}" "${WALKTHROUGHS[@]}"
}

convert_videos_to_gifs() {
  say "Converting the walkthroughs to GIFs"
  local video
  for video in "$PLAYER_FOLDER"/*.mp4; do
    "$FFMPEG_PATH" -v error -y -i "$video" -vf "$SHOWCASE_GIF_FILTER" "${video%.mp4}.gif"
    echo "  $(basename "${video%.mp4}.gif")"
  done
}

post_walkthrough_comment() {
  say "Posting the walkthroughs on PR #$PULL_REQUEST"
  node "$MEDIA_SCRIPT" comment "$PLAYER_FOLDER" "$(media_url_base)" "$COMMENT_MARKER" >"$WORK_DIR/comment.md"
  post_marked_comment "$COMMENT_MARKER" "$WORK_DIR/comment.md"
}

update_manifest() {
  local manifest="$REPO_ROOT/dist/showcase/$PULL_REQUEST/manifest.json"
  node "$MEDIA_SCRIPT" manifest "$PLAYER_FOLDER" "$(media_url_base)" "$COMMENT_MARKER" "$manifest"
  say "Updated $manifest"
}

# No stack and no lock: the demos drive the box's own web app, and leave it set up as the viewer saw.
record_demos_on_box() {
  node "$CHECK_BOX_SCRIPT" "$BOX_ADDRESS" || exit 1
  local scripts=()
  local name
  for name in "${WALKTHROUGHS[@]}"; do
    [[ ! -f "$WALKTHROUGHS_SOURCE/$name$WALKTHROUGH_SUFFIX" ]] ||
      fail "$name is a stack walkthrough, which sets up and puts back simulated nodes; a box records only demos from $DEMOS_SOURCE"
    [[ -f "$DEMOS_SOURCE/$name$DEMO_SUFFIX" ]] || fail "there is no demo $DEMOS_SOURCE/$name$DEMO_SUFFIX"
    scripts+=("$DEMOS_SOURCE/$name$DEMO_SUFFIX")
  done
  FFMPEG_PATH="$(find_ffmpeg)"
  say "Recording ${WALKTHROUGHS[*]} on $BOX_ADDRESS"
  rm -rf "${DEMO_RECORDINGS_FOLDER:?}"
  FFMPEG="$FFMPEG_PATH" DEMO_BOX_URL="$BOX_ADDRESS" WALKTHROUGH_OUTPUT_FOLDER="$DEMO_RECORDINGS_FOLDER" \
    npx playwright test --config "$DEMO_CONFIG" "${scripts[@]}"
  say "Converting the demos to GIFs"
  local video
  for name in "${WALKTHROUGHS[@]}"; do
    video="$DEMO_RECORDINGS_FOLDER/$name/$name.mp4"
    "$FFMPEG_PATH" -v error -y -i "$video" -vf "$SHOWCASE_GIF_FILTER" "${video%.mp4}.gif"
  done
  say "Nothing posted or uploaded. The recordings:"
  for name in "${WALKTHROUGHS[@]}"; do
    echo "  $DEMO_RECORDINGS_FOLDER/$name/$name.mp4"
    echo "  $DEMO_RECORDINGS_FOLDER/$name/$name.gif"
  done
}

tear_down() {
  local exit_status=$?
  rm -rf "$WORK_DIR"
  exit "$exit_status"
}

main "$@"
