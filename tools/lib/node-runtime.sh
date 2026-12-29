# Sourced by the package builds that carry Node; the pinned Node release, and the production modules beside a bundle.

NODE_VERSION=22.23.5
declare -A NODE_PLATFORM_BY_ARCHITECTURE=([arm64]=linux-arm64 [amd64]=linux-x64)
declare -A NODE_SHA256_BY_PLATFORM=(
  [linux-arm64]=2babb9eb5264860d540849f4b064a6fbdebcdc323657d9d382ce23d313fd5e09
  [linux-x64]=cdeb8670a0c81f51b4dc4ac61919f9b1ad917b304bf8221eb939570663d240f8
)
NODE_CACHE_DIRECTORY="${XDG_CACHE_HOME:-$HOME/.cache}/tempestas/node"

require_known_architecture() {
  local architecture="$1"
  if [ -z "${NODE_PLATFORM_BY_ARCHITECTURE[$architecture]:-}" ]; then
    echo "Unknown architecture $architecture; use one of: ${!NODE_PLATFORM_BY_ARCHITECTURE[*]}" >&2
    exit 2
  fi
}

# Pinned by checksum, so a changed download fails the build rather than ships.
download_node() {
  local node_platform="$1"
  local archive="node-v$NODE_VERSION-$node_platform.tar.xz"
  local cached_archive="$NODE_CACHE_DIRECTORY/$archive"
  mkdir -p "$NODE_CACHE_DIRECTORY"
  if [ ! -f "$cached_archive" ]; then
    curl -fsSL --output "$cached_archive.partial" "https://nodejs.org/dist/v$NODE_VERSION/$archive"
    mv "$cached_archive.partial" "$cached_archive"
  fi
  if ! echo "${NODE_SHA256_BY_PLATFORM[$node_platform]}  $cached_archive" | sha256sum --check --quiet; then
    rm -f "$cached_archive"
    echo "$archive does not match its pinned checksum, so it was deleted." >&2
    exit 1
  fi
  echo "$cached_archive"
}

copy_node_runtime() {
  local node_directory="$1" node_archive="$2" node_platform="$3"
  local archive_root="node-v$NODE_VERSION-$node_platform"
  mkdir -p "$node_directory"
  tar -xJf "$node_archive" -C "$node_directory" --strip-components=1 "$archive_root/bin/node" "$archive_root/LICENSE"
}

# Optional and peer dependencies left out: they bring ts-node and a compiled swc no bundle runs.
install_production_modules() {
  local bundle_directory="$1"
  local omitted=(--omit=dev --omit=optional --omit=peer)
  (
    cd "$bundle_directory"
    npm ci "${omitted[@]}" --ignore-scripts --no-audit --no-fund --loglevel=error >&2
    npm prune "${omitted[@]}" --ignore-scripts --no-audit --no-fund --loglevel=error >&2
    find node_modules -type d -empty -delete
  )
  local compiled_files
  compiled_files="$(find "$bundle_directory/node_modules" -name '*.node' -o -name '*.so' -o -name '*.so.*')"
  if [ -n "$compiled_files" ]; then
    echo "A production dependency is compiled, so one build can no longer serve every architecture:" >&2
    echo "$compiled_files" >&2
    exit 1
  fi
}
