#!/usr/bin/env bash
# tools/site-showcase-app.sh start
# The product site ptah screenshots captures: the built site, served as GitHub Pages serves it.
# ptah runs it in each side's checkout, as the site app in ptah.config.json says, and sets the PTAH_ variables it reads.

set -euo pipefail

readonly USAGE="Usage: tools/site-showcase-app.sh start, run by ptah with its PTAH_ variables set"
readonly WEB_PORT="${PTAH_WEB_PORT:?$USAGE}"
readonly CHECKOUT="${PTAH_CHECKOUT:?$USAGE}"

[[ "${1:-}" == start ]] || { echo "$USAGE" >&2; exit 2; }

cd "$CHECKOUT"
NX_WORKSPACE_ROOT_PATH="$CHECKOUT" NX_DAEMON=false npx nx build site
cd apps/site
# Without --ignore-lock, Astro detaches the server when an AI agent runs it, and ptah cannot stop it.
exec npx astro preview --port "$WEB_PORT" --ignore-lock
