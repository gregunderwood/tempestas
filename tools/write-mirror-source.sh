#!/usr/bin/env bash
# tools/write-mirror-source.sh <mirror address> [--bench]
# Prints the apt source that points a machine at the LAN mirror, for /etc/apt/sources.list.d/tempestas.sources.
# --bench prints the unsigned bench builds' source instead, for tempestas-bench.sources on a bench machine only.

set -euo pipefail
shopt -s inherit_errexit

HERE="$(cd "$(dirname "$0")/.." && pwd)"
USAGE="Usage: tools/write-mirror-source.sh <mirror address, such as http://taldain:8642> [--bench]"
MIRROR_ADDRESS="${1:?$USAGE}"
MIRROR_ADDRESS="${MIRROR_ADDRESS%/}"

source "$HERE/packaging/apt-source/apt-source.sh"

case "${2:-}" in
  "")
    print_release_source "$MIRROR_ADDRESS"
    ;;
  --bench)
    cat <<SOURCE
Types: deb
URIs: $MIRROR_ADDRESS/bench/
Suites: ./
Trusted: yes
SOURCE
    ;;
  *)
    echo "$USAGE" >&2
    exit 1
    ;;
esac
