#!/usr/bin/env bash
# tools/pr-video.sh <pr> [spec...]
# Records the stack specs, uploads them with a player page to the PR media storage, and posts them on the PR.
# When and how to use it: docs/Testing.md.

set -euo pipefail

readonly USAGE="Usage: tools/pr-video.sh <pr> [spec...]"
readonly REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
readonly TOOL_NAME="pr-video"
readonly COMMENT_MARKER="<!-- pr-video -->"
readonly VIDEOS_FOLDER="$REPO_ROOT/dist/.playwright/apps/web-e2e/stack/videos"
readonly PLAYER_TEMPLATE="$REPO_ROOT/tools/pr-video/player.html"
readonly RECORDINGS_SCRIPT="$REPO_ROOT/tools/pr-video/recordings.mjs"
readonly JOIN_SCRIPT="$REPO_ROOT/tools/pr-video/join-test-videos.mjs"
readonly GIF_FILTER="fps=8,scale=960:-1:flags=lanczos,split[frames][copy];[frames]palettegen=max_colors=128[palette];[copy][palette]paletteuse=dither=bayer"

source "$REPO_ROOT/tools/lib/console.sh"
source "$REPO_ROOT/tools/lib/failure.sh"
source "$REPO_ROOT/tools/lib/pull-request-media.sh"

PULL_REQUEST=""
SPECS=()
WORK_DIR=""
PLAYER_FOLDER=""
FFMPEG_PATH=""

main() {
  parse_arguments "$@"
  cd "$REPO_ROOT"
  require_pull_request_checked_out
  require_media_storage
  FFMPEG_PATH="$(find_ffmpeg)"
  WORK_DIR="$(mktemp -d -t pr-video.XXXXXX)"
  trap tear_down EXIT

  install_playwright_video_encoder
  record_stack_specs
  join_test_videos
  convert_videos_to_gifs
  write_player
  publish_media "$PLAYER_FOLDER"/* "$VIDEOS_FOLDER"/*.gif
  post_video_comment
}

parse_arguments() {
  [[ $# -ge 1 && "$1" =~ ^[0-9]+$ ]] || usage_error
  PULL_REQUEST="$1"
  shift
  SPECS=("$@")
}

usage_error() {
  echo "$USAGE" >&2
  exit 2
}

# Playwright records with its own LGPL ffmpeg build, kept in its browser cache; this fetches it once.
install_playwright_video_encoder() {
  say "Checking Playwright's video encoder"
  npx playwright install ffmpeg >"$WORK_DIR/playwright-install.log" 2>&1 ||
    fail_with_log "Playwright could not install its video encoder" playwright-install.log
}

# Cleared first, so a spec left out of this run cannot be posted from an older one.
record_stack_specs() {
  say "Recording the stack specs"
  rm -rf "$VIDEOS_FOLDER"
  E2E_STACK_VIDEOS_FOLDER="$VIDEOS_FOLDER" "$REPO_ROOT/tools/e2e-stack.sh" "${SPECS[@]}" >"$WORK_DIR/stack.log" 2>&1 ||
    fail_with_log "the stack specs failed, so there is nothing worth posting" stack.log
}

# Playwright records each test on its own, so each spec's tests are joined into one video.
join_test_videos() {
  say "Joining each spec's test videos"
  node "$JOIN_SCRIPT" "$VIDEOS_FOLDER" "$FFMPEG_PATH"
}

convert_videos_to_gifs() {
  say "Converting the videos to GIFs"
  local video
  for video in "$VIDEOS_FOLDER"/*.mp4; do
    "$FFMPEG_PATH" -v error -y -i "$video" -vf "$GIF_FILTER" "${video%.mp4}.gif"
    echo "  $(basename "${video%.mp4}.gif")"
  done
}

find_ffmpeg() {
  if [[ -n "${FFMPEG:-}" ]]; then
    [[ -x "$FFMPEG" ]] || fail "FFMPEG is set to $FFMPEG, which is not an executable file"
    echo "$FFMPEG"
  elif command -v ffmpeg >/dev/null; then
    command -v ffmpeg
  else
    fail "found no ffmpeg on the PATH. Install it with: sudo apt install ffmpeg (or set FFMPEG to one)"
  fi
}

# Kept in dist, not the work folder, so the player can still be opened locally after this script ends.
write_player() {
  PLAYER_FOLDER="$REPO_ROOT/dist/pr-video/$PULL_REQUEST"
  say "Writing the player page to $PLAYER_FOLDER"
  rm -rf "$PLAYER_FOLDER"
  mkdir -p "$PLAYER_FOLDER"
  cp "$PLAYER_TEMPLATE" "$PLAYER_FOLDER/index.html"
  node "$RECORDINGS_SCRIPT" player "$VIDEOS_FOLDER" "$PLAYER_FOLDER" "$PULL_REQUEST" "${HEAD_SHA:0:7}"
}

post_video_comment() {
  say "Posting the video on PR #$PULL_REQUEST"
  node "$RECORDINGS_SCRIPT" comment "$PLAYER_FOLDER" "$(media_url_base)" "$COMMENT_MARKER" \
    >"$WORK_DIR/comment.md"
  post_marked_comment "$COMMENT_MARKER" "$WORK_DIR/comment.md"
}

tear_down() {
  local exit_status=$?
  rm -rf "$WORK_DIR"
  exit "$exit_status"
}

main "$@"
