# Sourced by the showcase tools that read a PR's storyboard; the caller sets REPO_ROOT, PULL_REQUEST and TOOL_NAME, and sources failure.sh.

# A draft is built before review ends, so it can be looked at locally but never posted.
require_storyboard_not_draft() {
  local what_to_do_instead=$1
  local storyboard="$REPO_ROOT/dist/showcase/$PULL_REQUEST/storyboard.json"
  local is_draft
  is_draft="$(node -e 'console.log(Boolean(JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).isDraft))' "$storyboard")"
  [[ "$is_draft" == false ]] ||
    fail "the storyboard is a draft, built before review ended. Run tools/showcase/present.sh $PULL_REQUEST --fresh once it has, or $what_to_do_instead."
}
