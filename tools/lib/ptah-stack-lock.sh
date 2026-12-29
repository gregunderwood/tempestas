# Sourced by tools/e2e-stack.sh after the caller sets REPO_ROOT: takes ptah's stack locks when ptah is installed, and runs without them when it is not.

source "$REPO_ROOT/tools/lib/ptah-install.sh"

# Without ptah no ptah capture can hold a stack, and the port and database checks refuse a second e2e-stack run.
define_lockless_stack() {
  readonly PROCESS_GROUP_STOP_ATTEMPTS=20
  readonly PROCESS_GROUP_STOP_POLL_SECONDS=0.5
  take_stack_lock() { :; }
  forget_stack_leftovers() { :; }
  remember_stack_process_group() { :; }
  remember_stack_database() { :; }
  stop_process_group() {
    local process_group=$1
    [[ -n "$process_group" ]] || return 0
    kill -TERM -- "-$process_group" 2>/dev/null || return 0
    local attempt
    for attempt in $(seq 1 "$PROCESS_GROUP_STOP_ATTEMPTS"); do
      kill -0 -- "-$process_group" 2>/dev/null || return 0
      sleep "$PROCESS_GROUP_STOP_POLL_SECONDS"
    done
    kill -KILL -- "-$process_group" 2>/dev/null || true
  }
}

if is_ptah_installed; then
  source "$REPO_ROOT/tools/lib/ptah-libraries.sh"
else
  define_lockless_stack
fi
