#!/usr/bin/env bash
# tools/build-hub-images.sh <tag> <image repository prefix, such as <registry>/tempestas-hub>
# For a published release: builds tempestas.app's hub and Caddy images for arm64 from that release's signed
# tempestas-hub package, and pushes each as <prefix>/<service>:<tag> unless ECR already holds it. Runs in the Release
# workflow on an arm64 runner, with ECR push credentials. See docs/Infrastructure/Hub.md.

set -euo pipefail
shopt -s inherit_errexit

HERE="$(cd "$(dirname "$0")/.." && pwd)"
USAGE="Usage: tools/build-hub-images.sh <tag> <image repository prefix>"
TAG="${1:?$USAGE}"
IMAGE_REPOSITORY_PREFIX="${2:?$USAGE}"
HUB_PACKAGE_NAME=tempestas-hub
ARCHITECTURE=arm64
PLATFORM="linux/$ARCHITECTURE"
REPOSITORY_PORT="${HUB_IMAGES_REPOSITORY_PORT:-8656}"

source "$HERE/tools/lib/release-files.sh"
source "$HERE/tools/lib/debian-version.sh"
source "$HERE/tools/lib/hub-images.sh"

clean_up() {
  if [ -n "${REPOSITORY_SERVER:-}" ]; then
    kill "$REPOSITORY_SERVER" 2>/dev/null || true
  fi
  rm -rf "${WORK:-}"
}

# The index, its signature and the hub's package, from the published release only: a draft is never built.
download_release() {
  local repository="$1"
  gh release download "$TAG" --repo "$GITHUB_REPOSITORY_NAME" --dir "$repository" \
    --pattern "$PACKAGES_INDEX_FILE" --pattern "$SIGNED_RELEASE_FILE" \
    --pattern "${HUB_PACKAGE_NAME}_*_$ARCHITECTURE.deb"
}

# Where Packages says the hub's package is, the layout the LAN mirror serves; apt then checks it against InRelease.
read_package_filename() {
  local repository="$1" hub_version="$2"
  awk -v package="$HUB_PACKAGE_NAME" -v version="$hub_version" -v architecture="$ARCHITECTURE" '
    /^$/ { if (name == package && found_version == version && arch == architecture) print filename; name = "" }
    /^Package: / { name = $2 } /^Version: / { found_version = $2 } /^Architecture: / { arch = $2 }
    /^Filename: / { filename = $2 }
    END { if (name == package && found_version == version && arch == architecture) print filename }
  ' "$repository/$PACKAGES_INDEX_FILE"
}

lay_out_release_as_repository() {
  local repository="$1" hub_version="$2" package_filename package_files
  package_filename="$(read_package_filename "$repository" "$hub_version")"
  if [ -z "$package_filename" ]; then
    echo "$TAG's apt index lists no $HUB_PACKAGE_NAME $hub_version for $ARCHITECTURE." >&2
    exit 1
  fi
  package_files=("$repository/${HUB_PACKAGE_NAME}"_*_"$ARCHITECTURE".deb)
  mkdir -p "$(dirname "$repository/$package_filename")"
  mv "${package_files[0]}" "$repository/$package_filename"
}

# Tags are immutable, so only "not found" means build; any other error stops rather than looking like a missing image.
is_in_ecr() {
  local service="$1" error
  if error="$(aws ecr describe-images --repository-name "${IMAGE_REPOSITORY_PREFIX#*/}/$service" \
    --image-ids "imageTag=$TAG" 2>&1 >/dev/null)"; then
    return 0
  fi
  grep -q ImageNotFoundException <<<"$error" && return 1
  echo "$error" >&2
  exit 1
}

build_and_push() {
  local service="$1" hub_version="$2"
  local image="$IMAGE_REPOSITORY_PREFIX/$service:$TAG"
  local apt_source="deb [signed-by=$HUB_IMAGE_RELEASE_KEYRING] http://127.0.0.1:$REPOSITORY_PORT ./"
  if is_in_ecr "$service"; then
    echo "The $service image for $TAG is already in ECR; skipping its build" >&2
    return
  fi
  echo "Building the $service image for $PLATFORM from $HUB_PACKAGE_NAME=$hub_version" >&2
  build_hub_image "$HERE" "$service" "$hub_version" "$apt_source" "$image" --platform "$PLATFORM"
  docker push --quiet "$image" >/dev/null
  echo "Pushed $image" >&2
}

trap clean_up EXIT
WORK="$(mktemp -d)"
HUB_VERSION="$(to_debian_version "${TAG#v}")"
download_release "$WORK/repository"
lay_out_release_as_repository "$WORK/repository" "$HUB_VERSION"
REPOSITORY_SERVER="$(serve_apt_repository "$WORK/repository" "$REPOSITORY_PORT")"
for service in "${HUB_IMAGE_SERVICES[@]}"; do
  build_and_push "$service" "$HUB_VERSION"
done
