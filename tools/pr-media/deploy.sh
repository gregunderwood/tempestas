#!/usr/bin/env bash
# tools/pr-media/deploy.sh
# Creates or updates the S3 bucket that holds PR media, then prints where it is.
# When and how to use it: docs/Testing.md.

set -euo pipefail

readonly REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
readonly TEMPLATE="$REPO_ROOT/tools/pr-media/stack.yml"

source "$REPO_ROOT/tools/lib/console.sh"
source "$REPO_ROOT/tools/lib/pull-request-media.sh"

main() {
  [[ $# -eq 0 ]] || {
    echo "Usage: tools/pr-media/deploy.sh   (signed in with aws login, AWS_PROFILE set if needed)" >&2
    exit 2
  }
  deploy_stack
  show_outputs
}

deploy_stack() {
  say "Deploying $MEDIA_STACK_NAME to $MEDIA_STACK_REGION"
  aws cloudformation deploy \
    --region "$MEDIA_STACK_REGION" \
    --stack-name "$MEDIA_STACK_NAME" \
    --template-file "$TEMPLATE" \
    --capabilities CAPABILITY_IAM \
    --parameter-overrides "RetentionDays=$MEDIA_RETENTION_DAYS" \
    --no-fail-on-empty-changeset
}

show_outputs() {
  say "Where the media goes"
  aws cloudformation describe-stacks \
    --region "$MEDIA_STACK_REGION" \
    --stack-name "$MEDIA_STACK_NAME" \
    --query "Stacks[0].Outputs[].[OutputKey, OutputValue]" \
    --output text | sed 's/^/  /'
}

main "$@"
