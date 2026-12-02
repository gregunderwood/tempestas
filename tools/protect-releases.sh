#!/usr/bin/env bash
# tools/protect-releases.sh <private key backup file>
# Run by the owner: keeps the release key in an environment only v* tags may deploy to, lets only admins
# make or move those tags, and removes any repository-wide copy of the key; see docs/Infrastructure/Releases.md.

set -euo pipefail
shopt -s inherit_errexit

HERE="$(cd "$(dirname "$0")/.." && pwd)"
USAGE="Usage: tools/protect-releases.sh <private key backup file>"
BACKUP_FILE="${1:?$USAGE}"
SECRET_NAME=RELEASE_SIGNING_KEY
RELEASE_ENVIRONMENT=release
RELEASE_TAG_PATTERN='v*'
RULESET_NAME='Release tags'
REPOSITORY_ADMIN_ROLE_ID=5

source "$HERE/tools/lib/release-files.sh"

require_backup() {
  if [ ! -f "$BACKUP_FILE" ]; then
    echo "$BACKUP_FILE is missing; it is the file tools/create-release-key.sh wrote." >&2
    exit 1
  fi
}

# Any other policy on the environment is removed, so a run restores exactly this one.
restrict_environment_to_release_tags() {
  local policies_path="repos/$GITHUB_REPOSITORY_NAME/environments/$RELEASE_ENVIRONMENT/deployment-branch-policies"
  local policy_id
  gh api --silent -X PUT "repos/$GITHUB_REPOSITORY_NAME/environments/$RELEASE_ENVIRONMENT" \
    -F 'deployment_branch_policy[protected_branches]=false' \
    -F 'deployment_branch_policy[custom_branch_policies]=true'
  for policy_id in $(gh api "$policies_path" \
    --jq ".branch_policies[] | select(.type != \"tag\" or .name != \"$RELEASE_TAG_PATTERN\") | .id"); do
    gh api --silent -X DELETE "$policies_path/$policy_id"
  done
  if ! gh api "$policies_path" --jq '.branch_policies[] | .name' | grep -qxF -- "$RELEASE_TAG_PATTERN"; then
    gh api --silent -X POST "$policies_path" -f name="$RELEASE_TAG_PATTERN" -f type=tag
  fi
}

# An existing ruleset of this name is overwritten, so a run restores it even after it was weakened.
limit_release_tags_to_admins() {
  local ruleset_id
  ruleset_id="$(gh api "repos/$GITHUB_REPOSITORY_NAME/rulesets" --jq ".[] | select(.name == \"$RULESET_NAME\") | .id")"
  if [ -n "$ruleset_id" ]; then
    gh api --silent -X PUT "repos/$GITHUB_REPOSITORY_NAME/rulesets/$ruleset_id" --input - <<<"$(describe_ruleset)"
  else
    gh api --silent -X POST "repos/$GITHUB_REPOSITORY_NAME/rulesets" --input - <<<"$(describe_ruleset)"
  fi
}

describe_ruleset() {
  cat <<RULESET
{
  "name": "$RULESET_NAME",
  "target": "tag",
  "enforcement": "active",
  "conditions": { "ref_name": { "include": ["refs/tags/$RELEASE_TAG_PATTERN"], "exclude": [] } },
  "rules": [{ "type": "creation" }, { "type": "update" }, { "type": "deletion" }],
  "bypass_actors": [{ "actor_id": $REPOSITORY_ADMIN_ROLE_ID, "actor_type": "RepositoryRole", "bypass_mode": "always" }]
}
RULESET
}

move_key_into_environment() {
  gh secret set "$SECRET_NAME" --env "$RELEASE_ENVIRONMENT" --repo "$GITHUB_REPOSITORY_NAME" <"$BACKUP_FILE"
  if gh secret list --repo "$GITHUB_REPOSITORY_NAME" --json name --jq '.[].name' | grep -qxF -- "$SECRET_NAME"; then
    gh secret delete "$SECRET_NAME" --repo "$GITHUB_REPOSITORY_NAME"
  fi
}

require_backup
restrict_environment_to_release_tags
limit_release_tags_to_admins
move_key_into_environment
echo "$SECRET_NAME is now only in the $RELEASE_ENVIRONMENT environment, which only $RELEASE_TAG_PATTERN tags reach, and only admins make those tags."
