#!/usr/bin/env bash
# tools/check-hub-container.sh <tempestas-hub amd64 .deb>
# Builds tempestas.app's two images from the package alone, as a release does: the hub's by apt-get install
# tempestas-hub=<version>, with no systemd and no database, and Caddy's with hub-web's files out of the same package.
# Runs them against a PostgreSQL container of their own: the hub's entrypoint must migrate and start a hub that answers
# health, and Caddy must serve the hub's page and pass /api to it, under the production Caddyfile. The hub's image must
# also tell a published release's signature from a changed one, as the user and on the read-only root it runs with.

set -euo pipefail
shopt -s inherit_errexit

HERE="$(cd "$(dirname "$0")/.." && pwd)"
HUB_PACKAGE_FILE="$(realpath "${1:?Usage: tools/check-hub-container.sh <tempestas-hub .deb>}")"
CHECK_NAME="tempestas-hub-container-check-$$"
HUB_IMAGE="$CHECK_NAME-hub:latest"
CADDY_IMAGE="$CHECK_NAME-caddy:latest"
POSTGRES_IMAGE=postgres:17
REPOSITORY_TAG=check
REPOSITORY_PORT="${HUB_CONTAINER_CHECK_PORT:-8655}"
DATABASE_PASSWORD=container-check-password
HUB_URL=http://127.0.0.1:7100
# A .internal name, so Caddy signs it with its own local authority instead of asking Let's Encrypt.
SITE_DOMAIN=hub.tempestas.internal
PACKAGED_HUB_WEB=./usr/lib/tempestas-hub/hub-web
NUWA_ENV_FILE="$HERE/deploy/hub/nuwa.env"
WAIT_SECONDS=60
ARCHIVE_KEYRING=/usr/share/keyrings/tempestas-archive-keyring.gpg
# Any published release's index will do: the key that signed it signs every release.
PUBLISHED_INDEX_URL=https://github.com/gregunderwood/tempestas/releases/latest/download/InRelease

source "$HERE/tools/lib/hub-images.sh"

fail() {
  echo "FAILED: $1" >&2
  docker logs --tail 30 "$CHECK_NAME-hub" >&2 2>/dev/null || true
  docker logs --tail 30 "$CHECK_NAME-caddy" >&2 2>/dev/null || true
  exit 1
}

announce() {
  echo "  $1" >&2
}

clean_up() {
  docker ps -aq --filter "name=^$CHECK_NAME-" | xargs -r docker rm -f >/dev/null
  docker network rm "$CHECK_NAME" >/dev/null 2>&1 || true
  docker image rm "$HUB_IMAGE" "$CADDY_IMAGE" >/dev/null 2>&1 || true
  if [ -n "${REPOSITORY_SERVER:-}" ]; then
    kill "$REPOSITORY_SERVER" 2>/dev/null || true
  fi
  rm -rf "${WORK:-}"
}

read_release_requester_uid() {
  sed -n 's/^RELEASE_REQUESTER_UID=//p' "$NUWA_ENV_FILE"
}

build_images() {
  local version="$1" apt_source="deb [trusted=yes] http://127.0.0.1:$REPOSITORY_PORT ./"
  announce "Building the hub's image from debian:trixie with apt-get install tempestas-hub=$version"
  build_hub_image "$HERE" hub "$version" "$apt_source" "$HUB_IMAGE" || fail "the hub's image did not build"
  announce "Building Caddy's image with hub-web's files out of tempestas-hub=$version"
  build_hub_image "$HERE" caddy "$version" "$apt_source" "$CADDY_IMAGE" || fail "Caddy's image did not build"
}

require_hub_image_without_database_or_systemd() {
  docker run --rm --entrypoint sh "$HUB_IMAGE" -c '! command -v psql && ! command -v systemctl' >/dev/null ||
    fail "the image carries PostgreSQL or systemd, which a container's hub must do without"
}

# nuwa lets only that user write a release request, so the hub's image must run as it.
require_hub_runs_as_release_requester() {
  local image_uid expected_uid
  image_uid="$(docker run --rm --entrypoint id "$HUB_IMAGE" -u)"
  expected_uid="$(read_release_requester_uid)"
  if [ -z "$expected_uid" ] || [ "$image_uid" != "$expected_uid" ]; then
    fail "the hub's image runs as uid $image_uid, not RELEASE_REQUESTER_UID=${expected_uid:-unset} from nuwa.env"
  fi
}

verify_index_in_hub_image() {
  docker run --rm --interactive --user "$(read_release_requester_uid)" --read-only --tmpfs /tmp --entrypoint gpgv \
    "$HUB_IMAGE" --keyring "$ARCHIVE_KEYRING" --output /dev/null - <"$1" 2>/dev/null
}

require_hub_image_checks_release_signatures() {
  announce "Checking a published release's signature inside the hub's image, and a changed one"
  curl -fsSL --retry 3 -o "$WORK/InRelease" "$PUBLISHED_INDEX_URL" || fail "could not download $PUBLISHED_INDEX_URL"
  sed '0,/^Origin: .*/s//Origin: someone-else/' "$WORK/InRelease" >"$WORK/InRelease-changed"
  ! cmp -s "$WORK/InRelease" "$WORK/InRelease-changed" || fail "the changed index is not changed, so this proves nothing"
  verify_index_in_hub_image "$WORK/InRelease" || fail "the hub's image cannot verify a published release with $ARCHIVE_KEYRING"
  ! verify_index_in_hub_image "$WORK/InRelease-changed" || fail "the hub's image accepted a changed index"
}

require_hub_image_knows_its_release() {
  docker run --rm --entrypoint test "$HUB_IMAGE" -s /usr/lib/tempestas-hub/product-version ||
    fail "the hub's image holds no product-version, so the hub cannot say what it runs"
}

require_caddy_serves_packaged_hub_web() {
  local packaged_page served_page
  packaged_page="$(dpkg-deb --fsys-tarfile "$HUB_PACKAGE_FILE" | tar -xO "$PACKAGED_HUB_WEB/index.html")"
  served_page="$(docker run --rm --entrypoint cat "$CADDY_IMAGE" /srv/index.html)"
  [ "$packaged_page" = "$served_page" ] || fail "Caddy's /srv/index.html is not the package's hub-web page"
}

start_database() {
  docker network create "$CHECK_NAME" >/dev/null
  docker run -d --name "$CHECK_NAME-postgres" --network "$CHECK_NAME" \
    -e POSTGRES_USER=tempestas_hub -e POSTGRES_DB=tempestas_hub -e "POSTGRES_PASSWORD=$DATABASE_PASSWORD" \
    "$POSTGRES_IMAGE" >/dev/null
  for _attempt in $(seq "$WAIT_SECONDS"); do
    if docker exec "$CHECK_NAME-postgres" pg_isready -q -U tempestas_hub -d tempestas_hub 2>/dev/null; then
      return
    fi
    sleep 1
  done
  fail "PostgreSQL did not start"
}

hub_database_settings() {
  printf '%s\n' -e "DATABASE_HOST=$CHECK_NAME-postgres" -e DATABASE_PORT=5432 -e DATABASE_NAME=tempestas_hub \
    -e DATABASE_USER=tempestas_hub -e "DATABASE_PASSWORD=$DATABASE_PASSWORD"
}

start_hub() {
  local database_settings
  mapfile -t database_settings < <(hub_database_settings)
  announce "Running the hub's image, whose entrypoint migrates and starts the hub against a separate PostgreSQL"
  docker run -d --name "$CHECK_NAME-hub" --network "$CHECK_NAME" --network-alias hub --read-only --tmpfs /tmp \
    "${database_settings[@]}" \
    -e "HUB_PUBLIC_ORIGIN=https://$SITE_DOMAIN" -e HUB_OWNER_EMAIL=owner@example.com \
    -e HUB_TRUSTED_PROXIES='loopback, uniquelocal' \
    -e HUB_SESSION_KEY=container-check-session-key-0123456789abcdef \
    -e OIDC_ISSUER_URL=https://accounts.google.com -e OIDC_CLIENT_ID=check-client -e OIDC_CLIENT_SECRET=check-secret \
    "$HUB_IMAGE" >/dev/null
}

require_healthy_hub() {
  local database_settings
  mapfile -t database_settings < <(hub_database_settings)
  docker exec "$CHECK_NAME-hub" node -e "
    const deadline = Date.now() + $WAIT_SECONDS * 1000;
    (async () => {
      while (Date.now() < deadline) {
        try {
          const health = await (await fetch('$HUB_URL/api/health')).json();
          const page = await (await fetch('$HUB_URL/')).text();
          if (health.isDatabaseReachable === true && page.includes('<hub-root')) process.exit(0);
        } catch {}
        await new Promise((resolve) => setTimeout(resolve, 1000));
      }
      process.exit(1);
    })();
  " || fail "the hub did not answer health with a reachable database and serve its page"
  docker run --rm --network "$CHECK_NAME" "${database_settings[@]}" "$HUB_IMAGE" node main.js migrate:show >/dev/null ||
    fail "the entrypoint left migrations pending, or did not run a release's 'node main.js migrate:show' in place of the server"
}

start_caddy() {
  announce "Running Caddy's image with the production Caddyfile for $SITE_DOMAIN"
  docker run -d --name "$CHECK_NAME-caddy" --network "$CHECK_NAME" -e "SITE_DOMAIN=$SITE_DOMAIN" \
    -v "$HERE/deploy/hub/caddy:/etc/caddy:ro" "$CADDY_IMAGE" >/dev/null
}

fetch_through_caddy() {
  local path="$1" caddy_address
  caddy_address="$(docker inspect --format '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' "$CHECK_NAME-caddy")"
  curl -sk --max-time 5 --resolve "$SITE_DOMAIN:443:$caddy_address" "https://$SITE_DOMAIN$path" || true
}

require_caddy_serves_hub() {
  for _attempt in $(seq "$WAIT_SECONDS"); do
    if [[ "$(fetch_through_caddy /)" == *'<hub-root'* ]] &&
      [[ "$(fetch_through_caddy /api/health)" == *'"isDatabaseReachable":true'* ]]; then
      return
    fi
    sleep 1
  done
  fail "Caddy did not serve the hub's page at / and pass /api/health to the hub"
}

trap clean_up EXIT
WORK="$(mktemp -d)"
VERSION="$(dpkg-deb --field "$HUB_PACKAGE_FILE" Version)"
echo "Checking tempestas.app's images built from $(basename "$HUB_PACKAGE_FILE")" >&2
lay_out_package_as_repository "$HERE" "$HUB_PACKAGE_FILE" "$WORK/repository" "$REPOSITORY_TAG"
REPOSITORY_SERVER="$(serve_apt_repository "$WORK/repository" "$REPOSITORY_PORT")"
build_images "$VERSION"
require_hub_image_without_database_or_systemd
require_hub_runs_as_release_requester
require_hub_image_knows_its_release
require_hub_image_checks_release_signatures
require_caddy_serves_packaged_hub_web
start_database
start_hub
require_healthy_hub
start_caddy
require_caddy_serves_hub
echo "The hub's image installs tempestas-hub=$VERSION with no systemd or database, then migrates and serves" >&2
echo "Caddy's image serves that package's hub-web page and passes /api to the hub" >&2
