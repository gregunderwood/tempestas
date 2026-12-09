# Sourced by tools/e2e-stack.sh after the caller sets REPO_ROOT: takes ptah's stack locks when ptah is installed, and runs without them when it is not.

source "$REPO_ROOT/tools/lib/ptah-install.sh"

readonly PROCESS_GROUP_STOP_SECONDS=10

# Without ptah no ptah capture can hold a stack, and the port and database checks refuse a second e2e-stack run.
define_lockless_stack() {
  take_stack_lock() { :; }
  forget_stack_leftovers() { :; }
  remember_stack_process_group() { :; }
  remember_stack_database() { :; }
  stop_process_group() {
    [[ -n "$1" ]] || return 0
    kill -TERM -- "-$1" 2>/dev/null || return 0
    timeout "$PROCESS_GROUP_STOP_SECONDS" tail --pid="$1" -f /dev/null || kill -KILL -- "-$1" 2>/dev/null || true
  }
}

if is_ptah_installed; then
  source "$REPO_ROOT/tools/lib/ptah-libraries.sh"
else
  define_lockless_stack
fi
