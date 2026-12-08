#!/usr/bin/env bash
# tools/showcase/reel.sh <pr>                       render the PR's storyboard into a reel narrated by its deck's clips, upload it with a player page, and post it on the PR
# tools/showcase/reel.sh --comment-on <other> <pr>  the same, posted on another PR, such as the one building the reel tool
# tools/showcase/reel.sh --local <pr>               render it only, into dist/showcase/<pr>/reel/player, leaving out a part whose media fails to download
# Run tools/showcase/present.sh <pr> first: the reel is made from its storyboard. When and how: docs/Showcase.md.

set -euo pipefail

readonly USAGE="Usage: tools/showcase/reel.sh [--local | --comment-on <pr>] <pr>"
readonly REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
readonly TOOL_NAME="reel"
readonly REEL_SCRIPT="$REPO_ROOT/tools/showcase/reel.mjs"
readonly NARRATION_AUDIO="$REPO_ROOT/tools/showcase/narration-audio.mjs"
readonly DECK_FOLDER_NAME="deck"

source "$REPO_ROOT/tools/lib/console.sh"
source "$REPO_ROOT/tools/lib/failure.sh"
source "$REPO_ROOT/tools/lib/ffmpeg.sh"
source "$REPO_ROOT/tools/lib/pull-request-media.sh"

PULL_REQUEST=""
COMMENT_ON=""
IS_LOCAL=false
WORK_DIR=""
FFMPEG_PATH=""
FFPROBE_PATH=""
COMMENT_MARKER=""

main() {
  parse_arguments "$@"
  cd "$REPO_ROOT"
  FFMPEG_PATH="$(find_ffmpeg)"
  FFPROBE_PATH="$(find_ffprobe "$FFMPEG_PATH")"
  require_storyboard_at_head
  if ! $IS_LOCAL; then
    require_storyboard_not_draft
    require_media_storage
  fi
  WORK_DIR="$(mktemp -d -t reel.XXXXXX)"
  trap tear_down EXIT

  voice_narration
  render_reel
  convert_reel_to_gif
  if $IS_LOCAL; then
    say "Nothing uploaded or posted. The reel is in $(player_folder)"
    return
  fi
  publish_media "$(player_folder)"/*
  post_reel_comment
  update_manifest
}

parse_arguments() {
  while [[ "${1:-}" == --* ]]; do
    case "$1" in
      --local) IS_LOCAL=true ;;
      --comment-on)
        [[ $# -ge 2 ]] || usage_error
        COMMENT_ON="$2" && shift
        ;;
      *) usage_error ;;
    esac
    shift
  done
  [[ $# -eq 1 && "$1" =~ ^[0-9]+$ ]] || usage_error
  PULL_REQUEST="$1"
  COMMENT_ON="${COMMENT_ON:-$PULL_REQUEST}"
  [[ "$COMMENT_ON" =~ ^[0-9]+$ ]] || usage_error
  # Named for the PR shown, so reels of two PRs posted on one never overwrite each other.
  COMMENT_MARKER="<!-- showcase-reel:$PULL_REQUEST -->"
}

usage_error() {
  echo "$USAGE" >&2
  exit 2
}

# The reel shows what the storyboard shows, so it is the storyboard, not this checkout, that must be at the PR's head.
require_storyboard_at_head() {
  local storyboard="$REPO_ROOT/dist/showcase/$PULL_REQUEST/storyboard.json"
  [[ -f "$storyboard" ]] || fail "there is no $storyboard. Run tools/showcase/present.sh $PULL_REQUEST first."
  local head_sha
  head_sha="$(node -e 'console.log(JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).head)' "$storyboard")"
  local pull_request_head
  pull_request_head="$(gh pr view "$PULL_REQUEST" --json headRefOid --jq .headRefOid)"
  if [[ "$head_sha" != "$pull_request_head" ]]; then
    fail "the storyboard was built at ${head_sha:0:7}, but PR #$PULL_REQUEST is at ${pull_request_head:0:7}. Run tools/showcase/present.sh $PULL_REQUEST again first."
  fi
  # pull-request-media.sh names the upload folder after HEAD_SHA, which here is the storyboard's head, not this checkout's.
  HEAD_SHA="$head_sha"
}

# A draft is built before review ends, so it can be rendered locally but never posted.
require_storyboard_not_draft() {
  local storyboard="$REPO_ROOT/dist/showcase/$PULL_REQUEST/storyboard.json"
  local is_draft
  is_draft="$(node -e 'console.log(Boolean(JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).isDraft))' "$storyboard")"
  [[ "$is_draft" == false ]] ||
    fail "the storyboard is a draft, built before review ended. Run tools/showcase/present.sh $PULL_REQUEST --fresh once it has, or render it with --local."
}

voice_narration() {
  if $IS_LOCAL; then
    node "$NARRATION_AUDIO" "$PULL_REQUEST" --local
  else
    node "$NARRATION_AUDIO" "$PULL_REQUEST" "$(replaceable_media_url_base "$DECK_FOLDER_NAME")"
  fi
}

render_reel() {
  say "Rendering the reel of PR #$PULL_REQUEST"
  local render_command=render
  if $IS_LOCAL; then render_command=preview; fi
  FFMPEG="$FFMPEG_PATH" FFPROBE="$FFPROBE_PATH" node "$REEL_SCRIPT" "$render_command" "$PULL_REQUEST"
}

convert_reel_to_gif() {
  say "Converting the reel to a GIF"
  "$FFMPEG_PATH" -v error -y -i "$(player_folder)/reel.mp4" -vf "$SHOWCASE_GIF_FILTER" "$(player_folder)/reel.gif"
}

player_folder() {
  echo "$REPO_ROOT/dist/showcase/$PULL_REQUEST/reel/player"
}

post_reel_comment() {
  say "Posting the reel on PR #$COMMENT_ON"
  node "$REEL_SCRIPT" comment "$PULL_REQUEST" "$(media_url_base)" "$COMMENT_MARKER" "$COMMENT_ON" >"$WORK_DIR/comment.md"
  PULL_REQUEST="$COMMENT_ON" post_marked_comment "$COMMENT_MARKER" "$WORK_DIR/comment.md"
}

update_manifest() {
  say "Recording it in the showcase manifest"
  node "$REEL_SCRIPT" manifest "$PULL_REQUEST" "$(media_url_base)" "$COMMENT_MARKER"
}

tear_down() {
  local exit_status=$?
  rm -rf "$WORK_DIR"
  exit "$exit_status"
}

main "$@"
