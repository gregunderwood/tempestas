#!/usr/bin/env bash
# tools/showcase/present.sh <pr> [--fresh] [--plan <file>]   with --fresh on either side of <pr>: check review has ended, the gate is green at head and head is pushed, then write the storyboard and render the deck page
# tools/showcase/present.sh <pr> --draft [--plan <file>]     the same before review, without the review and gate checks; publish refuses what it builds
# tools/showcase/present.sh publish <pr>            voice the narration, render the deck page from the storyboard and narration.json, upload it to the PR's deck folder and post the Presentation comment
# tools/showcase/present.sh publish --local <pr>    voice and render it only, into dist/showcase/<pr>/deck/, uploading and posting nothing
# tools/showcase/present.sh publish --draft <pr>    render a draft's deck page unvoiced and upload it to the PR's deck-draft folder, posting nothing
# tools/showcase/present.sh stale <pr> [--plan <file>]   list the evidence that changed since its capture, with the commands that capture it again, at any point in review
# The present skill runs these in order: .claude/skills/present/SKILL.md. When and how: docs/Showcase.md.

set -euo pipefail

readonly USAGE="Usage: tools/showcase/present.sh <pr> [--fresh | --draft] [--plan <file>]   or   tools/showcase/present.sh publish [--local | --draft] <pr>   or   tools/showcase/present.sh stale <pr> [--plan <file>]"
readonly REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
readonly TOOL_NAME="present"
readonly PRESENT="$REPO_ROOT/tools/showcase/present.mjs"
readonly NARRATION_AUDIO="$REPO_ROOT/tools/showcase/narration-audio.mjs"
readonly DECK_FOLDER_NAME="deck"
readonly DRAFT_DECK_FOLDER_NAME="deck-draft"
readonly DECK_PAGE_FILE="index.html"
readonly DECK_STYLESHEET_FILE="deck.css"
readonly DECK_CROPS_FOLDER_NAME="crops"
readonly DECK_NARRATION_FOLDER_NAME="narration"

source "$REPO_ROOT/tools/lib/console.sh"
source "$REPO_ROOT/tools/lib/failure.sh"
source "$REPO_ROOT/tools/lib/pull-request-media.sh"

# Only what the page loads goes up, so files an older deck flow left in the folder stay local.
readonly DECK_UPLOAD_FILTERS=(
  --exclude '*'
  --include "$DECK_PAGE_FILE"
  --include "$DECK_STYLESHEET_FILE"
  --include "$DECK_CROPS_FOLDER_NAME/*"
  --include "$DECK_NARRATION_FOLDER_NAME/*"
)

PULL_REQUEST=""
IS_LOCAL=false
IS_DRAFT=false

main() {
  [[ $# -ge 1 ]] || fail_with_usage
  if [[ "$1" == publish ]]; then
    shift
    publish_deck "$@"
    return
  fi
  exec node "$PRESENT" "$@"
}

publish_deck() {
  parse_publish_arguments "$@"
  cd "$REPO_ROOT"
  if $IS_LOCAL; then
    node "$NARRATION_AUDIO" "$PULL_REQUEST" --local
    node "$PRESENT" render "$PULL_REQUEST"
    say "Nothing uploaded or posted. Open $(deck_folder)/$DECK_PAGE_FILE in a browser."
    return
  fi
  require_storyboard_at_head
  if $IS_DRAFT; then
    publish_draft_deck
    return
  fi
  require_storyboard_not_draft
  require_media_storage
  use_replaceable_media_folder "$DECK_FOLDER_NAME"

  node "$NARRATION_AUDIO" "$PULL_REQUEST" "$(media_url_base)"
  node "$PRESENT" render "$PULL_REQUEST"
  publish_replaceable_folder "$(deck_folder)" "${DECK_UPLOAD_FILTERS[@]}"
  say "The deck: $(deck_url)"
  node "$PRESENT" comment "$PULL_REQUEST" "$(deck_url)"
}

# Unvoiced and never announced on the PR, since review has not ended and its words are still the drafted ones.
publish_draft_deck() {
  require_media_storage
  use_replaceable_media_folder "$DRAFT_DECK_FOLDER_NAME"
  node "$PRESENT" render "$PULL_REQUEST"
  publish_replaceable_folder "$(deck_folder)" "${DECK_UPLOAD_FILTERS[@]}"
  say "The draft deck, posted nowhere: $(deck_url)"
}

parse_publish_arguments() {
  case "${1:-}" in
    --local) IS_LOCAL=true && shift ;;
    --draft) IS_DRAFT=true && shift ;;
  esac
  [[ $# -eq 1 && "$1" =~ ^[0-9]+$ ]] || fail_with_usage
  PULL_REQUEST="$1"
}

fail_with_usage() {
  echo "$USAGE" >&2
  exit 2
}

# The deck shows what the storyboard shows, so it is the storyboard, not this checkout, that must be at the PR's head.
require_storyboard_at_head() {
  local storyboard="$REPO_ROOT/dist/showcase/$PULL_REQUEST/storyboard.json"
  [[ -f "$storyboard" ]] || fail "there is no $storyboard. Run tools/showcase/present.sh $PULL_REQUEST first."
  local head_sha
  head_sha="$(node -e 'console.log(JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).head)' "$storyboard")"
  local pull_request_head
  pull_request_head="$(gh pr view "$PULL_REQUEST" --json headRefOid --jq .headRefOid)"
  if [[ "$head_sha" != "$pull_request_head" ]]; then
    fail "the storyboard was built at ${head_sha:0:7}, but PR #$PULL_REQUEST is at ${pull_request_head:0:7}. Run tools/showcase/present.sh $PULL_REQUEST --fresh first."
  fi
  HEAD_SHA="$head_sha"
}

require_storyboard_not_draft() {
  local storyboard="$REPO_ROOT/dist/showcase/$PULL_REQUEST/storyboard.json"
  local is_draft
  is_draft="$(node -e 'console.log(Boolean(JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).isDraft))' "$storyboard")"
  [[ "$is_draft" == false ]] ||
    fail "the storyboard is a draft, built before review ended. Run tools/showcase/present.sh $PULL_REQUEST --fresh once it has, or publish --draft to look at it."
}

deck_folder() {
  echo "$REPO_ROOT/dist/showcase/$PULL_REQUEST/$DECK_FOLDER_NAME"
}

deck_url() {
  echo "$(media_url_base)/$DECK_PAGE_FILE"
}

main "$@"
