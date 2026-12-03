#!/usr/bin/env bash
# tools/write-mirror-source.sh <mirror address> [--bench]
# Prints the apt source that points a box at the LAN mirror, for /etc/apt/sources.list.d/tempestas.sources.
# --bench prints the unsigned bench builds' source instead, for tempestas-bench.sources on a bench box only.

set -euo pipefail
shopt -s inherit_errexit

USAGE="Usage: tools/write-mirror-source.sh <mirror address, such as http://taldain:8642> [--bench]"
MIRROR_ADDRESS="${1:?$USAGE}"
MIRROR_ADDRESS="${MIRROR_ADDRESS%/}"
INSTALLED_KEYRING=/usr/share/keyrings/tempestas-archive-keyring.gpg

case "${2:-}" in
  "")
    cat <<SOURCE
Types: deb
URIs: $MIRROR_ADDRESS/release/
Suites: ./
Signed-By: $INSTALLED_KEYRING
SOURCE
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
