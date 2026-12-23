# shellcheck shell=bash
# Sourced by tools/build-hub-images.sh, tools/check-hub-container.sh and deploy/hub/run-locally.sh: builds tempestas.app's
# two images from a tempestas-hub package in an apt repository, never from source. See docs/Infrastructure/Hub.md.

# shellcheck disable=SC2034 # Read by the scripts that source this.
HUB_IMAGE_SERVICES=(hub caddy)
# Where the image keeps the key; an apt source line names it in signed-by=.
# shellcheck disable=SC2034
HUB_IMAGE_RELEASE_KEYRING=/usr/share/keyrings/tempestas-release-key.asc

hub_image_dockerfile() {
  local repository_root="$1" service="$2"
  echo "$repository_root/deploy/hub/$service-from-release.Dockerfile"
}

# One package as a flat repository, standing in for a release's apt source, so an image installs it by name and version.
lay_out_package_as_repository() {
  local repository_root="$1" package_file="$2" repository_folder="$3" pool_tag="$4"
  mkdir -p "$repository_folder/pool/$pool_tag"
  cp "$package_file" "$repository_folder/"
  "$repository_root/tools/mirror-tool.sh" write-index "$repository_folder" "$pool_tag" >/dev/null
  mv "$repository_folder"/*.deb "$repository_folder/pool/$pool_tag/"
}

# A flat repository on 127.0.0.1, which the builds reach over the host's network; prints the server's process id.
serve_apt_repository() {
  local repository_folder="$1" port="$2"
  python3 -m http.server --bind 127.0.0.1 --directory "$repository_folder" "$port" >/dev/null 2>&1 &
  echo "$!"
}

# The repository root is the context, which each Dockerfile's .dockerignore cuts down to the release key.
build_hub_image() {
  local repository_root="$1" service="$2" hub_version="$3" apt_source="$4" image="$5"
  shift 5
  docker build --quiet --network host --tag "$image" --file "$(hub_image_dockerfile "$repository_root" "$service")" \
    --build-arg "TEMPESTAS_HUB_VERSION=$hub_version" --build-arg "TEMPESTAS_APT_SOURCE=$apt_source" \
    "$@" "$repository_root" >/dev/null
}
