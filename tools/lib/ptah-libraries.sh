# Sourced by tempestas's own stack tools after the caller sets REPO_ROOT, so they share the ptah capture tools' stack locks and leftovers.

source "$REPO_ROOT/tools/lib/ptah-install.sh"
TOOLS_ROOT="$(find_ptah_install)" || exit 1
readonly TOOLS_ROOT
source "$TOOLS_ROOT/tools/lib/project.sh"
source "$TOOLS_ROOT/tools/lib/stack-lock.sh"
