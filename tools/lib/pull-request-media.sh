# Sourced by tools/pr-screenshots.sh, tools/pr-video.sh, the showcase capture tools and tools/pr-media/deploy.sh: what the PR tools make goes to S3 and is posted on the PR.
# The PR tools set PULL_REQUEST, REPO_ROOT, TOOL_NAME and WORK_DIR, and define fail; deploy.sh reads only the constants.

readonly MEDIA_STACK_NAME="tempestas-pr-media"
readonly MEDIA_STACK_REGION="ca-central-1"
readonly MEDIA_PREFIX="pr"
readonly MEDIA_RETENTION_DAYS=180
# Each run uploads to a folder of its own, so no file is ever replaced and each can be cached for good.
readonly MEDIA_CACHE_CONTROL="public, max-age=31536000, immutable"
# A replaceable folder, such as a PR's deck, keeps its URL across reruns, so browsers must check it each time.
readonly REPLACEABLE_MEDIA_CACHE_CONTROL="no-cache"

HEAD_SHA=""
MEDIA_BUCKET=""
MEDIA_DOMAIN=""
MEDIA_FOLDER=""

require_pull_request_checked_out() {
  local pull_request_head
  pull_request_head="$(gh pr view "$PULL_REQUEST" --json headRefOid --jq .headRefOid)"
  HEAD_SHA="$(git -C "$REPO_ROOT" rev-parse HEAD)"
  if [[ "$HEAD_SHA" != "$pull_request_head" ]]; then
    fail "this checkout is at ${HEAD_SHA:0:7}, but PR #$PULL_REQUEST is at ${pull_request_head:0:7}. Check out and push the PR's branch first."
  fi
  if ! git -C "$REPO_ROOT" diff --quiet HEAD; then
    fail "this checkout has uncommitted changes, so what $TOOL_NAME posts would not show commit ${HEAD_SHA:0:7}."
  fi
}

# Checked before anything is recorded, since a recording can take minutes and an expired sign-in is the usual failure.
require_media_storage() {
  MEDIA_BUCKET="$(read_media_stack_output BucketName)" || fail_to_find_media_storage
  MEDIA_DOMAIN="$(read_media_stack_output MediaDomain)" || fail_to_find_media_storage
  if is_missing_output "$MEDIA_BUCKET" || is_missing_output "$MEDIA_DOMAIN"; then
    fail "the $MEDIA_STACK_NAME stack has no bucket or address in its outputs. Redeploy it with tools/pr-media/deploy.sh."
  fi
  MEDIA_FOLDER="$MEDIA_PREFIX/$PULL_REQUEST/${HEAD_SHA:0:7}-$(date -u +%Y%m%dT%H%M%SZ)"
}

use_replaceable_media_folder() {
  local folder_name=$1
  MEDIA_FOLDER="$MEDIA_PREFIX/$PULL_REQUEST/$folder_name"
}

# Read by a tool that reuses what another publishes in a replaceable folder, such as the reel reusing the deck's narration.
replaceable_media_url_base() {
  local folder_name=$1
  echo "https://$MEDIA_DOMAIN/$MEDIA_PREFIX/$PULL_REQUEST/$folder_name"
}

fail_to_find_media_storage() {
  fail "cannot read the $MEDIA_STACK_NAME stack, for the reason above. Sign in with aws login (with AWS_PROFILE set if needed), or deploy it with tools/pr-media/deploy.sh."
}

# The CLI prints None for an output the stack does not have.
is_missing_output() {
  [[ -z "$1" || "$1" == "None" ]]
}

read_media_stack_output() {
  local key=$1
  aws cloudformation describe-stacks \
    --region "$MEDIA_STACK_REGION" \
    --stack-name "$MEDIA_STACK_NAME" \
    --query "Stacks[0].Outputs[?OutputKey=='$key'].OutputValue" \
    --output text
}

publish_media() {
  say "Uploading to s3://$MEDIA_BUCKET/$MEDIA_FOLDER"
  local staging_folder="$WORK_DIR/upload"
  mkdir -p "$staging_folder"
  cp "$@" "$staging_folder/"
  upload_folder "$staging_folder" "$MEDIA_CACHE_CONTROL" --exclude '*.mp4'
  # An mp4 linked from a comment downloads, while the player's <video> still streams it.
  upload_folder "$staging_folder" "$MEDIA_CACHE_CONTROL" --exclude '*' --include '*.mp4' --content-disposition attachment
}

# The publisher may only put objects, so a file dropped since the last run stays until the bucket expires it.
publish_replaceable_folder() {
  local folder=$1
  shift
  say "Uploading to s3://$MEDIA_BUCKET/$MEDIA_FOLDER, replacing what is there"
  upload_folder "$folder" "$REPLACEABLE_MEDIA_CACHE_CONTROL" "$@"
}

upload_folder() {
  local folder=$1 cache_control=$2
  shift 2
  aws s3 cp --recursive --only-show-errors \
    --region "$MEDIA_STACK_REGION" \
    --cache-control "$cache_control" \
    "$@" \
    "$folder" "s3://$MEDIA_BUCKET/$MEDIA_FOLDER" ||
    fail "could not upload to s3://$MEDIA_BUCKET/$MEDIA_FOLDER"
}

media_url_base() {
  echo "https://$MEDIA_DOMAIN/$MEDIA_FOLDER"
}

post_marked_comment() {
  local marker=$1 body_file=$2
  local existing_comment
  existing_comment="$(find_marked_comment "$marker")"
  if [[ -n "$existing_comment" ]]; then
    gh api --silent -X PATCH "repos/{owner}/{repo}/issues/comments/$existing_comment" -F body=@"$body_file"
  else
    gh api --silent -X POST "repos/{owner}/{repo}/issues/$PULL_REQUEST/comments" -F body=@"$body_file"
  fi
  echo "  $(gh pr view "$PULL_REQUEST" --json url --jq .url)"
}

find_marked_comment() {
  local marker=$1
  gh api --paginate "repos/{owner}/{repo}/issues/$PULL_REQUEST/comments" \
    --jq ".[] | select(.body | startswith(\"$marker\")) | .id" | head -n 1
}
