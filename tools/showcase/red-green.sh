#!/usr/bin/env bash
# tools/showcase/red-green.sh [--plan <file>] <pr> [<spec>...]
# tools/showcase/red-green.sh --local <base-ref> (--plan <file> | <spec>...)
# Proves a PR's regression specs fail at its merge-base and pass at head, and posts the proof.
# When and how to use it: docs/Showcase.md.

set -euo pipefail

readonly USAGE="Usage: tools/showcase/red-green.sh [--plan <file>] <pr> [<spec>...]   or   tools/showcase/red-green.sh --local <base-ref> (--plan <file> | <spec>...)"
readonly REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
readonly COMMENT_MARKER="<!-- showcase-red-green -->"
readonly RED_GREEN="$REPO_ROOT/tools/showcase/red-green.mjs"
readonly SHOWCASE_MANIFEST="$REPO_ROOT/tools/showcase/showcase-manifest.mjs"
readonly LOCAL_OUTPUT_DIR="$REPO_ROOT/dist/showcase/local"
readonly EXIT_NOT_PROVEN=3

source "$REPO_ROOT/tools/lib/console.sh"
source "$REPO_ROOT/tools/lib/failure.sh"
source "$REPO_ROOT/tools/lib/pull-request-media.sh"
source "$REPO_ROOT/tools/lib/base-checkout.sh"

readonly TOOL_NAME="red-green"

PULL_REQUEST=""
PLAN_FILE=""
LOCAL_BASE_REFERENCE=""
IS_LOCAL=false
NAMED_SPECS=()
WORK_DIR=""
BASE_SHA=""
IS_PROVEN=true

main() {
  parse_arguments "$@"
  cd "$REPO_ROOT"
  WORK_DIR="$(mktemp -d -t red-green.XXXXXX)"
  trap tear_down EXIT

  find_head_and_base
  read_specs
  check_out_base_worktree "$BASE_SHA" red-green
  copy_specs_into_base
  run_specs "$BASE_CHECKOUT" base
  run_specs "$REPO_ROOT" head
  if $IS_LOCAL; then
    write_local_report
  else
    publish_report
  fi
  $IS_PROVEN || exit "$EXIT_NOT_PROVEN"
}

parse_arguments() {
  while [[ "${1:-}" == --* ]]; do
    case "$1" in
      --plan) PLAN_FILE="$(realpath "${2:?$USAGE}")" && shift ;;
      --local) LOCAL_BASE_REFERENCE="${2:?$USAGE}" && IS_LOCAL=true && shift ;;
      *) fail_with_usage ;;
    esac
    shift
  done
  if $IS_LOCAL; then
    PULL_REQUEST="local"
    NAMED_SPECS=("$@")
    [[ -n "$PLAN_FILE" || ${#NAMED_SPECS[@]} -gt 0 ]] || fail_with_usage
  else
    [[ $# -ge 1 && "$1" =~ ^[0-9]+$ ]] || fail_with_usage
    PULL_REQUEST="$1"
    NAMED_SPECS=("${@:2}")
  fi
}

fail_with_usage() {
  echo "$USAGE" >&2
  exit 2
}

find_head_and_base() {
  if $IS_LOCAL; then
    HEAD_SHA="$(git rev-parse HEAD)"
    BASE_SHA="$(find_local_merge_base "$LOCAL_BASE_REFERENCE")"
  else
    require_pull_request_checked_out
    require_media_storage
    BASE_SHA="$(find_pull_request_merge_base "$PULL_REQUEST")"
  fi
  say "The base is ${BASE_SHA:0:7}, head is ${HEAD_SHA:0:7}"
}

read_specs() {
  local spec_source=(--pull-request "$PULL_REQUEST")
  [[ -z "$PLAN_FILE" ]] || spec_source=(--plan "$PLAN_FILE")
  [[ ${#NAMED_SPECS[@]} -eq 0 ]] || spec_source=("${NAMED_SPECS[@]}")
  node "$RED_GREEN" items "${spec_source[@]}" --checkout "$REPO_ROOT" --out "$WORK_DIR/items.json" ||
    fail "could not find the specs to prove"
}

copy_specs_into_base() {
  local spec
  while read -r spec; do
    mkdir -p "$(dirname "$BASE_CHECKOUT/$spec")"
    cp "$REPO_ROOT/$spec" "$BASE_CHECKOUT/$spec"
  done < <(node -e 'for (const item of require(process.argv[1])) for (const spec of item.specs) console.log(spec)' "$WORK_DIR/items.json")
}

run_specs() {
  local checkout=$1 label=$2
  say "Running the specs at $label, $(git -C "$checkout" rev-parse --short HEAD)"
  node "$RED_GREEN" run --items "$WORK_DIR/items.json" --checkout "$checkout" \
    --out "$WORK_DIR/$label.json" --log "$WORK_DIR/$label-vitest.log" ||
    fail "the specs could not be run at $label"
}

write_report() {
  local data_url=$1
  local report_status=0
  node "$RED_GREEN" report --items "$WORK_DIR/items.json" \
    --base "$WORK_DIR/base.json" --head "$WORK_DIR/head.json" \
    --base-commit "$BASE_SHA" --head-commit "$HEAD_SHA" \
    --data-url "$data_url" --out-dir "$WORK_DIR" || report_status=$?
  [[ $report_status -eq 0 || $report_status -eq $EXIT_NOT_PROVEN ]] || fail "could not write the report"
  [[ $report_status -eq 0 ]] || IS_PROVEN=false
}

write_local_report() {
  write_report ""
  mkdir -p "$LOCAL_OUTPUT_DIR"
  cp "$WORK_DIR/red-green.json" "$WORK_DIR/comment.md" "$LOCAL_OUTPUT_DIR/"
  say "Nothing posted or uploaded. The comment it would post:"
  cat "$LOCAL_OUTPUT_DIR/comment.md"
  echo
  echo "  $LOCAL_OUTPUT_DIR/red-green.json"
  echo "  $LOCAL_OUTPUT_DIR/comment.md"
  $IS_PROVEN || echo "$TOOL_NAME: not every spec is red at the base and green at head." >&2
}

publish_report() {
  write_report "$(media_url_base)/red-green.json"
  if ! $IS_PROVEN; then
    cat "$WORK_DIR/comment.md"
    fail "not every spec is red at the base and green at head, so nothing was posted."
  fi
  publish_media "$WORK_DIR/red-green.json"
  say "Posting the red-green proof on PR #$PULL_REQUEST"
  post_marked_comment "$COMMENT_MARKER" "$WORK_DIR/comment.md"
  say "Recording it in the showcase manifest"
  node "$SHOWCASE_MANIFEST" merge "$PULL_REQUEST" "$WORK_DIR/manifest-items.json"
}

tear_down() {
  local exit_status=$?
  remove_worktree "$BASE_CHECKOUT"
  rm -rf "$WORK_DIR"
  exit "$exit_status"
}

main "$@"
