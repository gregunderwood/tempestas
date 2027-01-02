#!/usr/bin/env bash
# tools/check-demo-names.sh
# Fails when a demo and any app's stack walkthrough share a name: ptah then refuses to record the demo on a machine, since a stack walkthrough clears data.

set -euo pipefail

readonly REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
readonly ADAPTER_FILE="ptah.config.json"

main() {
  cd "$REPO_ROOT"
  local demos_folder demo_suffix walkthrough_sources
  demos_folder="$(jq -er '.demos.folder' "$ADAPTER_FILE")"
  demo_suffix="$(jq -er '.demos.suffix' "$ADAPTER_FILE")"
  walkthrough_sources="$(list_walkthrough_sources)"
  require_folders "$demos_folder" "$walkthrough_sources"

  local has_clash=false demo_file
  for demo_file in "$demos_folder"/*"$demo_suffix"; do
    [[ -f "$demo_file" ]] || continue
    check_demo_name "$demo_file" "$(basename "$demo_file" "$demo_suffix")" "$walkthrough_sources" ||
      has_clash=true
  done
  [[ "$has_clash" == false ]] || {
    echo "check-demo-names: rename the walkthrough; a machine records only a demo whose name no stack walkthrough has" >&2
    exit 1
  }
  echo "check-demo-names: no demo shares its name with a walkthrough."
}

# One "<folder> <suffix>" line, tab-separated, per app that has walkthroughs.
list_walkthrough_sources() {
  jq -er '.apps[].walkthroughs | select(. != null) | [.folder, .suffix] | @tsv' "$ADAPTER_FILE"
}

# A folder that moved without the adapter would otherwise pass unchecked.
require_folders() {
  local demos_folder="$1" walkthrough_sources="$2"
  local folder
  while IFS= read -r folder; do
    [[ -d "$folder" ]] || {
      echo "check-demo-names: $ADAPTER_FILE names $folder, which does not exist" >&2
      exit 1
    }
  done < <(echo "$demos_folder" && cut -f 1 <<<"$walkthrough_sources")
}

check_demo_name() {
  local demo_file="$1" demo_name="$2" walkthrough_sources="$3"
  local folder suffix walkthrough_file is_shared=false
  while IFS=$'\t' read -r folder suffix; do
    walkthrough_file="$folder/$demo_name$suffix"
    [[ -f "$walkthrough_file" ]] || continue
    echo "check-demo-names: $demo_file and $walkthrough_file share the name $demo_name" >&2
    is_shared=true
  done <<<"$walkthrough_sources"
  [[ "$is_shared" == false ]]
}

main "$@"
