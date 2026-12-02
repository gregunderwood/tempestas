# Sourced by the showcase capture tools, after console.sh, failure.sh, pull-request-media.sh and base-checkout.sh.
# The caller sets USAGE, REPO_ROOT, TOOL_NAME, COMMENT_MARKER and WORK_DIR, and defines write_report <data url>,
# which writes comment.md, manifest-items.json and the data file into WORK_DIR, and is_report_postable.

readonly SHOWCASE_MANIFEST="$REPO_ROOT/tools/showcase/showcase-manifest.mjs"
readonly LOCAL_OUTPUT_DIR="$REPO_ROOT/dist/showcase/local"
readonly EXIT_NOT_EVIDENCE=3

PULL_REQUEST=""
PLAN_FILE=""
LOCAL_BASE_REFERENCE=""
IS_LOCAL=false
BASE_SHA=""
NAMED_ARGUMENTS=()
PLAN_SOURCE=()

parse_capture_arguments() {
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
    NAMED_ARGUMENTS=("$@")
  else
    [[ $# -ge 1 && "$1" =~ ^[0-9]+$ ]] || fail_with_usage
    PULL_REQUEST="$1"
    NAMED_ARGUMENTS=("${@:2}")
  fi
  PLAN_SOURCE=(--pull-request "$PULL_REQUEST")
  [[ -z "$PLAN_FILE" ]] || PLAN_SOURCE=(--plan "$PLAN_FILE")
}

fail_with_usage() {
  echo "$USAGE" >&2
  exit 2
}

find_head_and_base() {
  if $IS_LOCAL; then
    HEAD_SHA="$(git -C "$REPO_ROOT" rev-parse HEAD)"
    BASE_SHA="$(find_local_merge_base "$LOCAL_BASE_REFERENCE")" ||
      fail "cannot find the merge-base of HEAD and $LOCAL_BASE_REFERENCE"
  else
    require_pull_request_checked_out
    require_media_storage
    BASE_SHA="$(find_pull_request_merge_base "$PULL_REQUEST")" ||
      fail "cannot find PR #$PULL_REQUEST's merge-base, for the reason above"
  fi
  say "The base is ${BASE_SHA:0:7}, head is ${HEAD_SHA:0:7}$(describe_uncommitted_changes)"
}

describe_uncommitted_changes() {
  [[ -z "$(git -C "$REPO_ROOT" status --porcelain)" ]] || echo " plus the uncommitted changes in this checkout"
}

write_local_report() {
  local data_file=$1
  write_report ""
  mkdir -p "$LOCAL_OUTPUT_DIR"
  cp "$WORK_DIR/$data_file" "$WORK_DIR/comment.md" "$LOCAL_OUTPUT_DIR/"
  say "Nothing posted or uploaded. The comment it would post:"
  cat "$LOCAL_OUTPUT_DIR/comment.md"
  echo
  echo "  $LOCAL_OUTPUT_DIR/$data_file"
  echo "  $LOCAL_OUTPUT_DIR/comment.md"
}

publish_report() {
  local data_file=$1
  write_report "$(media_url_base)/$data_file"
  if ! is_report_postable; then
    cat "$WORK_DIR/comment.md"
    echo "$TOOL_NAME: the report above is not evidence, so nothing was posted." >&2
    exit "$EXIT_NOT_EVIDENCE"
  fi
  publish_media "$WORK_DIR/$data_file"
  say "Posting on PR #$PULL_REQUEST"
  post_marked_comment "$COMMENT_MARKER" "$WORK_DIR/comment.md"
  say "Recording it in the showcase manifest"
  node "$SHOWCASE_MANIFEST" merge "$PULL_REQUEST" "$WORK_DIR/manifest-items.json"
}
