#!/usr/bin/env bash
# tools/check-migration-order.sh
# Fails when a migration the latest release lacks is no newer than the newest one it has: an upgraded box applies it last, and its site snapshot no longer loads.

set -euo pipefail
shopt -s inherit_errexit

readonly REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
readonly MIGRATION_FOLDERS=(apps/server/src/migrations apps/hub/src/migrations)
readonly RELEASE_TAG_PATTERN='v[0-9]*'
# Without it git sorts a pre-release above the release it leads to.
readonly PRE_RELEASE_SORTS_FIRST='versionsort.suffix=-'

main() {
  cd "$REPO_ROOT"
  local release_tag late_migrations
  release_tag="$(find_latest_release_tag)"
  late_migrations="$(list_all_late_migrations "$release_tag")"
  [[ -z "$late_migrations" ]] || refuse "$late_migrations"
  echo "check-migration-order: every migration added since $release_tag is newer than the ones it released."
}

find_latest_release_tag() {
  local release_tag
  release_tag="$(find_latest_local_tag)"
  [[ -n "$release_tag" ]] || release_tag="$(fetch_latest_origin_tag)"
  [[ -n "$release_tag" ]] ||
    fail "found no release tag here or on origin, so the order cannot be checked: run git fetch --tags, then try again"
  echo "$release_tag"
}

find_latest_local_tag() {
  git -c "$PRE_RELEASE_SORTS_FIRST" tag --list --sort=-version:refname "$RELEASE_TAG_PATTERN" | sed -n 1p
}

fetch_latest_origin_tag() {
  local release_tag depth_option=()
  release_tag="$(git -c "$PRE_RELEASE_SORTS_FIRST" ls-remote --tags --refs --sort=-version:refname origin "$RELEASE_TAG_PATTERN" |
    sed -n '1s|.*refs/tags/||p')" || return 0
  [[ -n "$release_tag" ]] || return 0
  # A depth limit on a full clone would cut its history short.
  if [[ "$(git rev-parse --is-shallow-repository)" == true ]]; then
    depth_option=(--depth=1)
  fi
  git fetch --quiet --no-tags "${depth_option[@]}" origin "refs/tags/$release_tag:refs/tags/$release_tag" >&2
  echo "$release_tag"
}

list_all_late_migrations() {
  local release_tag="$1" folder
  for folder in "${MIGRATION_FOLDERS[@]}"; do
    list_late_migrations "$folder" "$release_tag"
  done
}

list_late_migrations() {
  local folder="$1" release_tag="$2"
  local released_migrations newest_released migration
  released_migrations="$(list_released_migrations "$folder" "$release_tag")"
  [[ -n "$released_migrations" ]] || return 0
  newest_released="$(find_newest_migration <<<"$released_migrations")"
  for migration in "$folder"/[0-9]*-*.ts; do
    [[ -f "$migration" ]] || continue
    if ! is_released "$migration" "$released_migrations" && ! is_newer_than "$migration" "$newest_released"; then
      echo "$migration must come after $newest_released, released in $release_tag"
    fi
  done
}

list_released_migrations() {
  local folder="$1" release_tag="$2"
  git ls-tree --name-only "refs/tags/$release_tag" "$folder/" | sed -n '/\/[0-9][0-9]*-[^\/]*\.ts$/p'
}

is_released() {
  grep -qxF "$1" <<<"$2"
}

find_newest_migration() {
  local migration newest=""
  while IFS= read -r migration; do
    if [[ -z "$newest" ]] || is_newer_than "$migration" "$newest"; then
      newest="$migration"
    fi
  done
  echo "$newest"
}

is_newer_than() {
  (($(read_timestamp "$1") > $(read_timestamp "$2")))
}

read_timestamp() {
  local file_name="${1##*/}"
  echo "${file_name%%-*}"
}

refuse() {
  local late_migrations="$1"
  sed 's/^/check-migration-order: /' <<<"$late_migrations" >&2
  fail "give each a later timestamp in its file name, its class name and its name property, and wherever else it is imported or keyed by that name"
}

fail() {
  echo "check-migration-order: $1" >&2
  exit 1
}

main "$@"
