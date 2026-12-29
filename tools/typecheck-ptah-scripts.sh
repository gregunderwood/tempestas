#!/usr/bin/env bash
# tools/typecheck-ptah-scripts.sh
# Typechecks the web-e2e scripts that import ptah, against this machine's ptah, since CI has no ptah to check them with.

set -euo pipefail

readonly REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
readonly WEB_E2E_TSCONFIG="$REPO_ROOT/apps/web-e2e/tsconfig.json"
readonly CHECK_FOLDER="$REPO_ROOT/dist/ptah-typecheck"
source "$REPO_ROOT/tools/lib/ptah-install.sh"

main() {
  local ptah_root
  ptah_root="$(find_ptah_install)"
  mkdir -p "$CHECK_FOLDER"
  write_tsconfig "$ptah_root" >"$CHECK_FOLDER/tsconfig.json"
  npx tsc --noEmit -p "$CHECK_FOLDER/tsconfig.json"
}

# Every web-e2e file, with ptah's typed entry points mapped to the installed copy.
write_tsconfig() {
  local ptah_root="$1"
  jq -n \
    --arg webE2eTsconfig "$WEB_E2E_TSCONFIG" \
    --arg webE2eFolder "$(dirname "$WEB_E2E_TSCONFIG")" \
    --arg ptahRoot "$ptah_root" \
    --argjson basePaths "$(jq '.compilerOptions.paths' "$REPO_ROOT/tsconfig.base.json")" \
    '{
      extends: $webE2eTsconfig,
      compilerOptions: {
        maxNodeModuleJsDepth: 1,
        paths: ($basePaths + {
          "ptah/walkthrough": [$ptahRoot + "/tools/walkthrough/walkthrough.d.mts"],
          "ptah/walkthrough/settings": [$ptahRoot + "/tools/walkthrough/recording-settings.d.mts"],
          "ptah/showcase/*": [$ptahRoot + "/tools/showcase/*"],
          "ptah/config": [$ptahRoot + "/tools/config/project-config.mjs"]
        })
      },
      include: [$webE2eFolder + "/**/*.ts"],
      exclude: []
    }'
}

main "$@"
