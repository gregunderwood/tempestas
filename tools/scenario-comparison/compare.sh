#!/usr/bin/env bash
# tools/scenario-comparison/compare.sh [--plan <file>] <pr> [<scenario>...]
# tools/scenario-comparison/compare.sh --local <base-ref> (--plan <file> | <scenario>...)
# Plays sandbox scenarios on a PR's merge-base and at head, each in its own virtual environment, and posts the comparison.
# ptah runs it for a plan's scenario-comparison items, as ptah.config.json's scenarios.capture says. When and how to use it: docs/Showcase.md.

set -euo pipefail

readonly USAGE="Usage: tools/scenario-comparison/compare.sh [--plan <file>] <pr> [<scenario>...]   or   tools/scenario-comparison/compare.sh --local <base-ref> (--plan <file> | <scenario>...)"
readonly REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
readonly COMMENT_MARKER="<!-- showcase-scenarios -->"
readonly SCENARIOS="$REPO_ROOT/tools/scenario-comparison/scenarios.mjs"
readonly HEAD_SCENARIOS_DIR="$REPO_ROOT/tools/sandbox/scenarios"
readonly STACK_NAME="scenarios"
readonly ENVIRONMENT_PREFIX="scenarios"
readonly SAMPLE_SITE="tools/sandbox/sample-site.jsonl.gz"
readonly DATA_FILE="scenarios.json"
readonly SIDE_FILES=(report.html run.json)
readonly EXIT_FAILS_AT_HEAD=4
# The safety set plays for about two and a quarter hours, so a queued run waits out a whole one.
readonly SCENARIOS_LOCK_WAIT_SECONDS=14400

source "$REPO_ROOT/tools/lib/console.sh"
source "$REPO_ROOT/tools/lib/failure.sh"
source "$REPO_ROOT/tools/lib/ptah-libraries.sh"
source "$TOOLS_ROOT/tools/lib/pull-request-media.sh"
source "$TOOLS_ROOT/tools/lib/base-checkout.sh"
source "$TOOLS_ROOT/tools/lib/showcase-capture.sh"

readonly TOOL_NAME="scenarios"

WORK_DIR=""
REPORT_STATUS=0
MEDIA_FILES=()

main() {
  parse_capture_arguments "$@"
  require_plan_or_scenarios
  cd "$REPO_ROOT"
  WORK_DIR="$(mktemp -d -t scenarios.XXXXXX)"
  mkdir -p "$WORK_DIR/sides" "$WORK_DIR/media"
  trap remove_work_dir EXIT

  find_head_and_base
  read_scenarios
  SHOWCASE_LOCK_WAIT="${SHOWCASE_LOCK_WAIT:-$SCENARIOS_LOCK_WAIT_SECONDS}" take_stack_lock "$STACK_NAME"
  trap tear_down EXIT
  check_out_base_worktree "$BASE_SHA" scenarios
  play_each_scenario_on_both_sides
  if $IS_LOCAL; then
    write_local_report "$DATA_FILE"
    copy_side_files_beside_local_report
  else
    publish_comparison
  fi
  exit_with_head_verdict
}

require_plan_or_scenarios() {
  ! $IS_LOCAL || [[ -n "$PLAN_FILE" || ${#NAMED_ARGUMENTS[@]} -gt 0 ]] || fail_with_usage
}

read_scenarios() {
  local scenario_source=("${PLAN_SOURCE[@]}")
  [[ ${#NAMED_ARGUMENTS[@]} -eq 0 ]] || scenario_source=("${NAMED_ARGUMENTS[@]}")
  PTAH_TOOLS_ROOT="$TOOLS_ROOT" node "$SCENARIOS" items "${scenario_source[@]}" --out "$WORK_DIR/items.json" ||
    fail "could not find the scenarios to play"
}

play_each_scenario_on_both_sides() {
  local scenario
  while read -r scenario; do
    play_scenario "$scenario" "$BASE_CHECKOUT" base "$BASE_SHA"
    play_scenario "$scenario" "$REPO_ROOT" head "$HEAD_SHA"
  done < <(node "$SCENARIOS" names --items "$WORK_DIR/items.json")
}

# Head's scenario file on both sides, so both are judged by the same expectations.
play_scenario() {
  local scenario=$1 checkout=$2 label=$3 commit=$4
  local environment_name="$ENVIRONMENT_PREFIX-$label"
  local started_marker="$WORK_DIR/$scenario-$label.started"
  local log_file="$WORK_DIR/$scenario-$label.log"
  say "Playing $scenario on the $(describe_side "$label"), ${commit:0:7}, as the virtual environment $environment_name"
  touch "$started_marker"
  local started_at exit_code=0
  started_at="$(date +%s)"
  NX_WORKSPACE_ROOT_PATH="$checkout" NX_DAEMON=false \
    "$checkout/tools/sandbox/scenario.sh" "$HEAD_SCENARIOS_DIR/$scenario.toml" --name "$environment_name" \
    2>&1 | tee "$log_file" || exit_code=${PIPESTATUS[0]}
  local seconds=$(( $(date +%s) - started_at ))
  take_down_environment "$checkout" "$label"
  local report_dir
  report_dir="$(find_new_report_dir "$checkout" "$environment_name" "$scenario" "$started_marker")"
  echo "$TOOL_NAME: $scenario on the $(describe_side "$label") took ${seconds} s and exited $exit_code" >&2
  node "$SCENARIOS" side --scenario "$scenario" --label "$label" --commit "$commit" \
    --exit-code "$exit_code" --seconds "$seconds" --site "$checkout/$SAMPLE_SITE" \
    --report-dir "$report_dir" --out "$WORK_DIR/sides/$scenario-$label.json" ||
    fail "could not read the $label run of $scenario"
  stage_side_files "$report_dir" "$scenario" "$label"
}

describe_side() {
  if [[ "$1" == base ]]; then echo "merge-base"; else echo "head"; fi
}

# Only a report written since this side started, so an earlier run's report is never mistaken for this one.
find_new_report_dir() {
  local checkout=$1 environment_name=$2 scenario=$3 started_marker=$4
  find "$(runs_dir_of "$checkout")/$environment_name/scenarios" -mindepth 1 -maxdepth 1 -type d \
    -name "$scenario-*" -newer "$started_marker" 2>/dev/null | sort | tail -n 1
}

runs_dir_of() { echo "${TEMPESTAS_SANDBOX_RUNS:-$1/tools/sandbox/run}"; }

stage_side_files() {
  local report_dir=$1 scenario=$2 label=$3
  [[ -n "$report_dir" ]] || return 0
  local file_name staged
  for file_name in "${SIDE_FILES[@]}"; do
    [[ -f "$report_dir/$file_name" ]] || continue
    staged="$WORK_DIR/media/$scenario-$label-$file_name"
    cp "$report_dir/$file_name" "$staged"
    MEDIA_FILES+=("$staged")
  done
}

write_report() {
  local data_url=$1
  local media_url=""
  [[ -z "$data_url" ]] || media_url="$(dirname "$data_url")"
  REPORT_STATUS=0
  node "$SCENARIOS" report --items "$WORK_DIR/items.json" --sides-dir "$WORK_DIR/sides" \
    --base-commit "$BASE_SHA" --head-commit "$HEAD_SHA" \
    --data-url "$data_url" --media-url "$media_url" --out-dir "$WORK_DIR" || REPORT_STATUS=$?
  [[ $REPORT_STATUS -eq 0 || $REPORT_STATUS -eq $EXIT_FAILS_AT_HEAD || $REPORT_STATUS -eq $EXIT_NOT_EVIDENCE ]] ||
    fail "could not write the report"
}

# A side that failed an expectation is still evidence; a scenario head could not play is not.
is_report_postable() {
  [[ $REPORT_STATUS -ne $EXIT_NOT_EVIDENCE ]]
}

publish_comparison() {
  write_report "$(media_url_base)/$DATA_FILE"
  if ! is_report_postable; then
    cat "$WORK_DIR/comment.md"
    echo "$TOOL_NAME: a scenario did not play at head, so the report above is not evidence and nothing was posted." >&2
    exit "$EXIT_NOT_EVIDENCE"
  fi
  publish_media "$WORK_DIR/$DATA_FILE" "${MEDIA_FILES[@]}"
  say "Posting on PR #$PULL_REQUEST"
  post_marked_comment "$COMMENT_MARKER" "$WORK_DIR/comment.md"
  say "Recording it in the showcase manifest"
  node "$SHOWCASE_MANIFEST" merge "$PULL_REQUEST" "$WORK_DIR/manifest-items.json"
}

copy_side_files_beside_local_report() {
  [[ ${#MEDIA_FILES[@]} -eq 0 ]] || cp "${MEDIA_FILES[@]}" "$LOCAL_OUTPUT_DIR/"
  local media_file
  for media_file in "${MEDIA_FILES[@]}"; do
    echo "  $LOCAL_OUTPUT_DIR/$(basename "$media_file")"
  done
}

exit_with_head_verdict() {
  if [[ $REPORT_STATUS -eq $EXIT_NOT_EVIDENCE ]]; then
    echo "$TOOL_NAME: a scenario did not play at head." >&2
    exit "$EXIT_NOT_EVIDENCE"
  fi
  if [[ $REPORT_STATUS -eq $EXIT_FAILS_AT_HEAD ]]; then
    echo "$TOOL_NAME: an expectation fails at head." >&2
    exit 1
  fi
}

take_down_environments() {
  take_down_environment "$BASE_CHECKOUT" base
  take_down_environment "$REPO_ROOT" head
}

# Always this checkout's down.sh, on that side's runs: a base's own may leave a hung server holding its slot.
take_down_environment() {
  local checkout=$1 label=$2
  [[ -n "$checkout" ]] || return 0
  TEMPESTAS_SANDBOX_RUNS="$(runs_dir_of "$checkout")" \
    "$REPO_ROOT/tools/sandbox/down.sh" --name "$ENVIRONMENT_PREFIX-$label" >&2 || true
}

# Before the stack is held, the environments may be another run's in this checkout, so only the work dir goes.
remove_work_dir() {
  local exit_status=$?
  rm -rf "$WORK_DIR"
  exit "$exit_status"
}

tear_down() {
  local exit_status=$?
  take_down_environments
  remove_worktree "$BASE_WORKTREE"
  rm -rf "$WORK_DIR"
  forget_stack_leftovers
  exit "$exit_status"
}

main "$@"
