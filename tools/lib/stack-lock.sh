# Sourced by the capture tools, after console.sh and failure.sh: one run at a time on each throwaway stack.
# The caller sets REPO_ROOT and TOOL_NAME, and PULL_REQUEST when it captures for a PR.

readonly DEFAULT_STACK_LOCK_WAIT_SECONDS=2700
readonly STACK_LOCK_OWNER_POLL_SECONDS=0.2
readonly STACK_HOLDER_NAME_ATTEMPTS=10

take_stack_lock() {
  local stack=$1
  if is_stack_lock_held_by_caller "$stack"; then
    return 0
  fi
  local lock_file
  lock_file="$(stack_lock_dir)/$stack.lock"
  mkdir -p "$(dirname "$lock_file")"
  local lock_descriptor
  exec {lock_descriptor}>>"$lock_file"
  wait_for_stack_lock "$stack" "$lock_file" "$lock_descriptor"
  describe_this_run >"$lock_file"
  hand_stack_lock_to_watcher "$lock_file" "$lock_descriptor"
  export TEMPESTAS_HELD_STACK_LOCKS="${TEMPESTAS_HELD_STACK_LOCKS:-} $stack"
}

# A nested tool, such as tools/e2e-stack.sh under tools/pr-video.sh, runs inside its caller's turn.
is_stack_lock_held_by_caller() {
  [[ " ${TEMPESTAS_HELD_STACK_LOCKS:-} " == *" $1 "* ]]
}

stack_lock_dir() {
  if [[ -n "${XDG_RUNTIME_DIR:-}" && -d "$XDG_RUNTIME_DIR" ]]; then
    echo "$XDG_RUNTIME_DIR/tempestas"
  else
    echo "/tmp/tempestas"
  fi
}

wait_for_stack_lock() {
  local stack=$1 lock_file=$2 lock_descriptor=$3
  flock --nonblock "$lock_descriptor" && return 0
  local wait_seconds="${SHOWCASE_LOCK_WAIT:-$DEFAULT_STACK_LOCK_WAIT_SECONDS}"
  echo "$TOOL_NAME: waiting for the $stack stack: $(read_stack_holder "$lock_file")" >&2
  flock --wait "$wait_seconds" "$lock_descriptor" ||
    fail "the $stack stack is still held after ${wait_seconds} s (SHOWCASE_LOCK_WAIT), by $(read_stack_holder "$lock_file"). Try again once it finishes, or stop that run if it hung."
  echo "$TOOL_NAME: the $stack stack is free, starting" >&2
}

# A run that has just taken the stack may not have written its name yet.
read_stack_holder() {
  local lock_file=$1
  local attempt holder
  for attempt in $(seq 1 "$STACK_HOLDER_NAME_ATTEMPTS"); do
    holder="$(cat "$lock_file" 2>/dev/null)"
    [[ -z "$holder" ]] || break
    sleep "$STACK_LOCK_OWNER_POLL_SECONDS"
  done
  echo "${holder:-a run that has not said who it is}"
}

describe_this_run() {
  local worktree
  worktree="$(basename "$REPO_ROOT")"
  if [[ "${PULL_REQUEST:-}" =~ ^[0-9]+$ ]]; then
    echo "PR #$PULL_REQUEST in $worktree"
  else
    echo "$TOOL_NAME in $worktree"
  fi
}

# Only the watcher keeps the lock open, so the servers this run starts never inherit it,
# and the lock drops as soon as this run ends, however it ends.
hand_stack_lock_to_watcher() {
  local lock_file=$1 lock_descriptor=$2
  local owner=$$
  (
    while kill -0 "$owner" 2>/dev/null; do
      sleep "$STACK_LOCK_OWNER_POLL_SECONDS"
    done
    : >"$lock_file"
  ) </dev/null >/dev/null 2>&1 &
  exec {lock_descriptor}>&-
}
