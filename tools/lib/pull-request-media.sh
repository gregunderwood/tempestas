# Sourced by tools/pr-screenshots.sh, tools/pr-video.sh and tools/pr-media/deploy.sh: what the PR tools make goes to S3 and is posted on the PR.
# The caller sets PULL_REQUEST, REPO_ROOT and TOOL_NAME, and defines fail.

readonly MEDIA_STACK_NAME="tempestas-pr-media"
readonly MEDIA_STACK_REGION="ca-central-1"
readonly MEDIA_PREFIX="pr"
readonly MEDIA_RETENTION_DAYS=180
# Each run uploads to a folder of its own, so no file is ever replaced and each can be cached for good.
readonly MEDIA_CACHE_CONTROL="public, max-age=31536000, immutable"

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
  local bucket_lookup
  if ! bucket_lookup="$(media_stack_output BucketName 2>&1)"; then
    fail "cannot find the PR media storage: ${bucket_lookup##*: }. Sign in with aws login (with AWS_PROFILE set if needed), or deploy it with tools/pr-media/deploy.sh."
  fi
  MEDIA_BUCKET="$bucket_lookup"
  MEDIA_DOMAIN="$(media_stack_output MediaDomain)"
  MEDIA_FOLDER="$MEDIA_PREFIX/$PULL_REQUEST/${HEAD_SHA:0:7}-$(date -u +%Y%m%dT%H%M%SZ)"
}

media_stack_output() {
  local key=$1
  aws cloudformation describe-stacks \
    --region "$MEDIA_STACK_REGION" \
    --stack-name "$MEDIA_STACK_NAME" \
    --query "Stacks[0].Outputs[?OutputKey=='$key'].OutputValue" \
    --output text
}

publish_media() {
  say "Uploading to s3://$MEDIA_BUCKET/$MEDIA_FOLDER"
  local file
  for file in "$@"; do
    local download_options=()
    if is_download "$file"; then
      download_options=(--content-disposition attachment)
    fi
    aws s3 cp --only-show-errors \
      --region "$MEDIA_STACK_REGION" \
      --cache-control "$MEDIA_CACHE_CONTROL" \
      "${download_options[@]}" \
      "$file" "s3://$MEDIA_BUCKET/$MEDIA_FOLDER/$(basename "$file")" ||
      fail "could not upload $(basename "$file")"
  done
}

# An mp4 linked from a comment downloads, while the player's <video> still streams it.
is_download() {
  [[ "$1" == *.mp4 ]]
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

remove_worktree() {
  local worktree=$1
  [[ -n "$worktree" ]] || return 0
  git -C "$REPO_ROOT" worktree remove --force "$worktree" || true
  rm -rf "$worktree"
}
