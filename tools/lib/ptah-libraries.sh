# Sourced by tempestas's own stack tools after the caller sets REPO_ROOT, so they share the ptah capture tools' stack locks and leftovers.

readonly TOOLS_ROOT="$REPO_ROOT/node_modules/ptah"
if [[ ! -d "$TOOLS_ROOT" ]]; then
  echo "ptah is not installed in $REPO_ROOT. Run npm ci there first." >&2
  exit 1
fi
source "$TOOLS_ROOT/tools/lib/project.sh"
source "$TOOLS_ROOT/tools/lib/stack-lock.sh"
