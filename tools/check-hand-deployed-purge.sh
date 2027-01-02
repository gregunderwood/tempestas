#!/usr/bin/env bash
# tools/check-hand-deployed-purge.sh
# Runs every rehearsal of the hand-deployed purge, each on a throwaway container of its own: the plain run changes nothing,
# each refusal changes nothing, a purge leaves the controller blank and reachable after a restart, and one cut short can be finished.

set -euo pipefail

readonly REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
readonly REHEARSALS=(plan refusals purge part-way)

source "$REPO_ROOT/tools/lib/console.sh"

for rehearsal in "${REHEARSALS[@]}"; do
  say "Rehearsal: $rehearsal"
  "$REPO_ROOT/tools/demo-machine/rehearse-hand-deployed-purge.sh" "$rehearsal"
done
say "The hand-deployed purge did as documented in every rehearsal"
