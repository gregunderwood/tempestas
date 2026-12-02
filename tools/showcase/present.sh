#!/usr/bin/env bash
# tools/showcase/present.sh <pr>                      check review has ended and head is pushed, then write the storyboard, the deck files and the media to upload
# tools/showcase/present.sh render <pr>               render the deck again, after editing the storyboard or listing the uploaded assets
# tools/showcase/present.sh comment <pr> <deck url>   post or update the Presentation comment
# Publishing the deck is the present skill's job: .claude/skills/present/SKILL.md. When and how: docs/Showcase.md.

set -euo pipefail

readonly USAGE="Usage: tools/showcase/present.sh <pr>   or   tools/showcase/present.sh render <pr>   or   tools/showcase/present.sh comment <pr> <deck url>"
readonly REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
readonly PRESENT="$REPO_ROOT/tools/showcase/present.mjs"

main() {
  [[ $# -ge 1 ]] || fail_with_usage
  if [[ "$1" =~ ^[0-9]+$ ]]; then
    [[ $# -eq 1 ]] || fail_with_usage
    exec node "$PRESENT" gather "$1"
  fi
  exec node "$PRESENT" "$@"
}

fail_with_usage() {
  echo "$USAGE" >&2
  exit 2
}

main "$@"
