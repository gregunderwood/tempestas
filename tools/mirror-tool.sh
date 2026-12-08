#!/usr/bin/env bash
# tools/mirror-tool.sh <command> [arguments...]
# Runs the apt mirror's command line from this checkout, as the release workflow does; see apps/apt-mirror.

set -euo pipefail

HERE="$(cd "$(dirname "$0")/.." && pwd)"
PYTHONPATH="$HERE/apps/apt-mirror/src" exec python3 -m tempestas_mirror "$@"
