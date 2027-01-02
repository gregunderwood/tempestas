#!/usr/bin/env bash
# tools/check-migration-order.sh
# Fails when a migration the latest release lacks is no newer than the newest one it has: an upgraded machine applies it last, and its site snapshot no longer loads.

set -euo pipefail
shopt -s inherit_errexit

readonly REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
readonly MIGRATION_FOLDERS=(apps/server/src/migrations apps/hub/src/migrations)
readonly RELEASE_TAG_PATTERN='v[0-9]*'
# Without it git sorts a pre-release above the release it leads to.
readonly PRE_RELEASE_SORTS_FIRST='versionsort.suffix=-'

main() {
  cd "$REPO_ROOT"
  local newest_release earlier_release late_migrations
  newest_release="$(find_latest_release_tag)"
  [[ -n "$newest_release" ]] ||
    fail "found no release tag here or on origin, so the order cannot be checked: run git fetch --tags, then try again"
  # A release's own tag lists everything it adds, so those are also compared with the release before it.
  earlier_release="$(find_latest_release_tag "$(git rev-parse HEAD)")"
  late_migrations="$(list_all_late_migrations "$newest_release" "$earlier_release")"
  [[ -z "$late_migrations" ]] || refuse "$late_migrations"
  echo "check-migration-order: every migration added since ${earlier_release:-$newest_release} is newer than the ones it released."
}

find_latest_release_tag() {
  local skipped_commit="${1:-}" release_tag
  release_tag="$(find_latest_local_tag "$skipped_commit")"
  [[ -n "$release_tag" ]] || release_tag="$(fetch_latest_origin_tag "$skipped_commit")"
  echo "$release_tag"
}

find_latest_local_tag() {
  local skipped_commit="$1"
  git -c "$PRE_RELEASE_SORTS_FIRST" tag --list --sort=-version:refname "$RELEASE_TAG_PATTERN" |
    { grep -vxF -f <(list_tags_on "$skipped_commit") || true; } |
    sed -n 1p
}

list_tags_on() {
  [[ -z "$1" ]] || git tag --points-at "$1"
}

fetch_latest_origin_tag() {
  local skipped_commit="$1" origin_tags release_tag depth_option=()
  git remote get-url origin >/dev/null 2>&1 || return 0
  origin_tags="$(git -c "$PRE_RELEASE_SORTS_FIRST" ls-remote --tags --sort=-version:refname origin "$RELEASE_TAG_PATTERN")" ||
    fail "could not read the release tags on origin, so the order cannot be checked"
  release_tag="$(pick_newest_tag_not_on "$skipped_commit" <<<"$origin_tags")"
  [[ -n "$release_tag" ]] || return 0
  # A depth limit on a full clone would cut its history short.
  if [[ "$(git rev-parse --is-shallow-repository)" == true ]]; then
    depth_option=(--depth=1)
  fi
  git fetch --quiet --no-tags "${depth_option[@]}" origin "refs/tags/$release_tag:refs/tags/$release_tag" >&2
  echo "$release_tag"
}

# Reads ls-remote lines, where an annotated tag's commit is on its "^{}" line.
pick_newest_tag_not_on() {
  awk -v skipped_commit="$1" '
    NF == 2 {
      tag = $2
      sub(/^refs\/tags\//, "", tag)
      sub(/\^\{\}$/, "", tag)
      if (!(tag in is_listed)) { is_listed[tag] = 1; listed[++listed_count] = tag }
      if ($1 == skipped_commit) is_skipped[tag] = 1
    }
    END {
      for (position = 1; position <= listed_count; position++)
        if (!(listed[position] in is_skipped)) { print listed[position]; exit }
    }'
}

list_all_late_migrations() {
  local release_tag folder
  for release_tag in "$@"; do
    [[ -n "$release_tag" ]] || continue
    for folder in "${MIGRATION_FOLDERS[@]}"; do
      list_late_migrations "$folder" "$release_tag"
    done
  done | sort -u -k1,1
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
  fail "give each a later timestamp in its file name, its class name and its name property, move its line in index.ts to keep timestamp order, and rename it wherever else it is imported or keyed"
}

fail() {
  echo "check-migration-order: $1" >&2
  exit 1
}

main "$@"
