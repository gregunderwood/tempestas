#!/usr/bin/env bash
# stand-in-aws.sh s3 cp <from> <to>
# Keeps S3 objects as files under REHEARSAL_S3_FOLDER, for the two copies the purge's steps make: a file up, and an object to "-".

set -euo pipefail

readonly S3_SCHEME=s3://

find_object_file() {
  echo "${REHEARSAL_S3_FOLDER:?}/${1#"$S3_SCHEME"}"
}

[[ ${1:-} == s3 && ${2:-} == cp && $# -eq 4 ]] || {
  echo "the stand-in aws only answers: s3 cp <from> <to>" >&2
  exit 1
}
if [[ $3 == "$S3_SCHEME"* && $4 == - ]]; then
  object_file="$(find_object_file "$3")"
  [[ -f $object_file ]] || {
    echo "download failed: $3 to - An error occurred (404) when calling the HeadObject operation: Not Found" >&2
    exit 1
  }
  cat "$object_file"
elif [[ $4 == "$S3_SCHEME"* && -f $3 ]]; then
  object_file="$(find_object_file "$4")"
  mkdir -p "$(dirname "$object_file")"
  cp "$3" "$object_file"
  echo "upload: $3 to $4"
else
  echo "the stand-in aws copies a file up, or an object to -" >&2
  exit 1
fi
