# Sourced by tools/pr-screenshots.sh and the showcase capture tools, after tools/lib/console.sh; the caller sets REPO_ROOT.

BASE_CHECKOUT=""

# The merge-base, not the base branch's tip, so the base differs from head only by the PR.
# Callers run this in $(…), where set -e does not apply, so every step returns its failure.
find_pull_request_merge_base() {
  local pull_request=$1
  local base_branch
  base_branch="$(gh pr view "$pull_request" --json baseRefName --jq .baseRefName)" || return
  git -C "$REPO_ROOT" fetch --quiet origin "$base_branch" || return
  git -C "$REPO_ROOT" merge-base HEAD "origin/$base_branch"
}

find_local_merge_base() {
  local base_reference=$1
  git -C "$REPO_ROOT" merge-base HEAD "$base_reference"
}

# Beside the repo, not in /tmp: node_modules is hard-linked, which needs the same filesystem.
check_out_base_worktree() {
  local base_sha=$1 folder_prefix=$2
  BASE_CHECKOUT="$(mktemp -d "$(dirname "$REPO_ROOT")/.$folder_prefix-base.XXXXXX")"
  git -C "$REPO_ROOT" worktree add --quiet --detach "$BASE_CHECKOUT" "$base_sha"
  cp -al "$REPO_ROOT/node_modules" "$BASE_CHECKOUT/node_modules"
  # Caches are rewritten in place, which would change the main checkout's files through the hard links.
  rm -rf "$BASE_CHECKOUT/node_modules/.vite" "$BASE_CHECKOUT/node_modules/.cache"
}

remove_worktree() {
  local worktree=$1
  [[ -n "$worktree" ]] || return 0
  git -C "$REPO_ROOT" worktree remove --force "$worktree" || true
  rm -rf "$worktree"
}
